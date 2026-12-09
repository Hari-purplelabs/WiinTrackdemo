"""
PDF Auto-Repair, Encryption Handling & Scanned-PDF Detection Service.

Handles real-world broken buyer POs such as legacy Oracle Reports / Developer 2000
PDFs (e.g., Woolworth GmbH) whose CRLF line endings were converted to LF in transit,
password-protected PDFs (e.g., Lidl / confidential EU buyers), and scanned image-only PDFs.
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import fitz  # PyMuPDF
from pypdf import PdfReader


class PdfPasswordRequiredError(ValueError):
    """Raised when a PDF is encrypted and no password was provided."""


class PdfPasswordInvalidError(ValueError):
    """Raised when a PDF password was provided but did not unlock the document."""


class InvalidPdfDocumentError(ValueError):
    """Raised when the uploaded bytes are not a valid/recoverable PDF."""


@dataclass
class PdfRepairReport:
    was_repaired: bool = False
    original_valid: bool = True
    repaired_valid: bool = True
    is_scanned_pdf: bool = False
    was_encrypted: bool = False
    original_error: Optional[str] = None
    actions_taken: List[str] = field(default_factory=list)
    page_count: int = 0
    original_size_bytes: int = 0
    repaired_size_bytes: int = 0


def _check_strict_pypdf(data: bytes) -> Tuple[bool, Optional[str], int, bool]:
    try:
        reader = PdfReader(io.BytesIO(data), strict=True)
        if reader.is_encrypted:
            return True, None, 0, True
        return True, None, len(reader.pages), False
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}", 0, False


def _repair_oracle_stream_and_xref(raw: bytes) -> Tuple[bytes, List[str]]:
    actions: List[str] = []
    fixed = raw

    if b"/CreatorDate (\n" in fixed or b"/CreatorDate (\r\n" in fixed:
        fixed = fixed.replace(b"/CreatorDate (\r\n", b"/CreatorDate ()\r\n")
        fixed = fixed.replace(b"/CreatorDate (\n", b"/CreatorDate ()\n")
        actions.append("Closed malformed /CreatorDate ( string in Info dictionary")

    fixed_stream_count = 0
    out = bytearray()
    last = 0
    pattern = re.compile(
        rb"(\d+ 0 obj\r?\n<<[^>]*?/Length (\d+) 0 R\s*>>\r?\nstream\r?\n)(.*?)(\r?\nendstream\r?\nendobj\r?\n)(\d+) 0 obj\r?\n(\d+)\r?\nendobj",
        re.S,
    )
    for match in pattern.finditer(fixed):
        if match.group(2) == match.group(5):
            body = match.group(3)
            old_len = int(match.group(6))
            new_len = len(body)
            out.extend(fixed[last : match.start()])
            out.extend(match.group(1))
            out.extend(body)
            out.extend(match.group(4))
            out.extend(match.group(5) + b" 0 obj\n" + str(new_len).encode() + b"\nendobj")
            if old_len != new_len:
                fixed_stream_count += 1
            last = match.end()
    out.extend(fixed[last:])
    if fixed_stream_count > 0:
        fixed = bytes(out)
        actions.append(f"Recalculated {fixed_stream_count} mismatched stream /Length objects")

    xref_pos = fixed.rfind(b"\nxref\n")
    if xref_pos == -1:
        xref_pos = fixed.rfind(b"\r\nxref\r\n")
    if xref_pos != -1:
        trailer_match = re.search(rb"trailer\s*<<.*?>>", fixed[xref_pos:], re.S)
        if trailer_match:
            body_only = fixed[: xref_pos + 1]
            offsets = {}
            for m in re.finditer(rb"(?:^|\n)(\d+) 0 obj\r?\n", body_only):
                obj_num = int(m.group(1))
                off = m.start() + (1 if body_only[m.start() : m.start() + 1] == b"\n" else 0)
                offsets[obj_num] = off
            if offsets:
                max_obj = max(offsets.keys())
                xref_lines = [b"xref", f"0 {max_obj + 1}".encode(), b"0000000000 65535 f "]
                for i in range(1, max_obj + 1):
                    if i in offsets:
                        xref_lines.append(f"{offsets[i]:010d} 00000 n ".encode())
                    else:
                        xref_lines.append(b"0000000000 65535 f ")
                startxref = len(body_only)
                fixed = (
                    body_only
                    + b"\n".join(xref_lines)
                    + b"\n"
                    + trailer_match.group(0)
                    + b"\nstartxref\n"
                    + str(startxref).encode()
                    + b"\n%%EOF\n"
                )
                actions.append(f"Rebuilt broken xref table ({len(offsets)} objects, startxref={startxref})")

    return fixed, actions


def validate_and_repair_pdf(
    raw_bytes: bytes,
    password: Optional[str] = None,
) -> Tuple[bytes, PdfRepairReport, List[str]]:
    """
    Validates a PDF strictly, unlocks password-protected PDFs (or raises clean
    PdfPasswordRequiredError / PdfPasswordInvalidError), repairs broken Oracle
    Reports PDFs, detects scanned image-only PDFs, and returns (clean_bytes, report, page_texts).
    """
    report = PdfRepairReport(
        original_size_bytes=len(raw_bytes),
        repaired_size_bytes=len(raw_bytes),
    )

    # First check via PyMuPDF for encryption or completely invalid binary
    try:
        probe = fitz.open(stream=raw_bytes, filetype="pdf")
    except Exception as exc:
        # Could be broken Oracle PDF that still opens after stream/xref repair
        probe = None
        if b"%PDF-" not in raw_bytes[:1024]:
            raise InvalidPdfDocumentError(f"Uploaded file is not a valid PDF document ({exc}).") from exc

    working_bytes = raw_bytes

    is_clean_large_pdf = False
    if probe is not None:
        if probe.needs_pass:
            report.was_encrypted = True
            if not password:
                probe.close()
                raise PdfPasswordRequiredError(
                    "This PDF is password-protected. Please provide the PDF password to unlock and import it."
                )
            ok = probe.authenticate(password)
            if not ok:
                probe.close()
                raise PdfPasswordInvalidError("Incorrect PDF password. Please check and try again.")
            out_buf = io.BytesIO()
            probe.save(out_buf, garbage=4, deflate=True, clean=True)
            working_bytes = out_buf.getvalue()
            del out_buf
            report.was_repaired = True
            report.repaired_size_bytes = len(working_bytes)
            report.actions_taken.append("Unlocked encrypted PDF using provided password and saved clean copy")
        else:
            # Skip heavy pure-Python pypdf tree allocation on clean >2MB modern PLM PDFs (saves ~50MB RAM on 512MB hosts)
            has_oracle_marker = (b"/CreatorDate (" in working_bytes[:4096]) or (b"Oracle" in working_bytes[:4096])
            is_clean_large_pdf = (
                len(working_bytes) > 2 * 1024 * 1024
                and not getattr(probe, "is_repaired", False)
                and not has_oracle_marker
            )
            if is_clean_large_pdf:
                page_texts = [page.get_text("text") for page in probe]
                report.page_count = len(probe)
        probe.close()

    if is_clean_large_pdf:
        report.original_valid = True
        report.repaired_valid = True
        alpha_chars = sum(len(re.sub(r"\s+", "", t)) for t in page_texts)
        report.is_scanned_pdf = report.page_count > 0 and alpha_chars < 40
        if report.is_scanned_pdf:
            report.actions_taken.append("Detected scanned / image-only PDF (0 selectable text)")
        fitz.TOOLS.store_shrink(100)
        return working_bytes, report, page_texts

    is_valid, err, pages, is_enc = _check_strict_pypdf(working_bytes)
    if is_enc and not password:
        raise PdfPasswordRequiredError(
            "This PDF is password-protected. Please provide the PDF password to unlock and import it."
        )
    report.original_valid = is_valid
    report.original_error = err

    if not is_valid:
        rebuilt_bytes, actions = _repair_oracle_stream_and_xref(working_bytes)
        report.actions_taken.extend(actions)
        try:
            doc = fitz.open(stream=rebuilt_bytes, filetype="pdf")
        except Exception as exc:
            raise InvalidPdfDocumentError(f"PDF is severely damaged and could not be repaired ({exc}).") from exc
        out_buf = io.BytesIO()
        doc.save(out_buf, garbage=4, deflate=True, clean=True)
        doc.close()
        working_bytes = out_buf.getvalue()
        report.actions_taken.append("Normalized & re-serialized clean PDF via PyMuPDF")
        report.was_repaired = True
        report.repaired_size_bytes = len(working_bytes)

        repaired_ok, repaired_err, pages, _ = _check_strict_pypdf(working_bytes)
        report.repaired_valid = repaired_ok
        if not repaired_ok:
            report.actions_taken.append(f"Post-repair warning: {repaired_err}")

    try:
        doc = fitz.open(stream=working_bytes, filetype="pdf")
    except Exception as exc:
        raise InvalidPdfDocumentError(f"Could not open PDF for text extraction ({exc}).") from exc

    page_texts = [page.get_text("text") for page in doc]
    report.page_count = len(doc)
    doc.close()
    fitz.TOOLS.store_shrink(100)

    alpha_chars = sum(len(re.sub(r"\s+", "", t)) for t in page_texts)
    report.is_scanned_pdf = report.page_count > 0 and alpha_chars < 40
    if report.is_scanned_pdf:
        report.actions_taken.append("Detected scanned / image-only PDF (0 selectable text)")

    return working_bytes, report, page_texts
