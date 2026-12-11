"""
Real-World Multi-Buyer Tech Pack, PDM, Artwork Pack & Multimodal Vision Engine.

Handles the 4 real buyer document families encountered by Tiruppur knitted garment exporters:
1. KiK PLM / PDM (assyst GmbH): both RfQ (pre-order inquiry) and Sampling Preproduction
   (confirmed ERP order + Page 4 buyer sampling schedule + multi-component child PDMs).
2. Woolworth Artwork / Print-Instruction Sheets (linked by order-no., header-aware colour
   combos, Pantone TCX swatches, real-white auto-N/A Lab Dip, embroidery/appliqué detection).
3. Golden Touch / WavePLM Multi-Style Tech Packs (splits 60+ page bundles into N distinct
   styles, separates full 8-page tech packs from 1-page sketch-only previews, captures
   per-style BOM/trims/revision comments, and flags image-only Production Notes pages).
4. LPP / Sinsay Tech Packs (BOM fabrics + Pantone TCX + trim/hangtag/sticker codes +
   full metric measurement chart + requested sample size + visual trim/print pages).
5. Multimodal Vision Page Enricher (Gemini 4 Hydrogen via google-genai Interactions API)
   for image-only Production Notes, Branding/Print sheets, and unknown buyer tech packs.
"""

from __future__ import annotations

import base64
import bisect
import gc
import hashlib
import io
import json
import re
import unicodedata
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
from PIL import Image, ImageChops

from app.config import get_effective_gemini_api_key, get_effective_gemini_model, settings


def release_pdf_memory() -> None:
    """Flushes PyMuPDF's global C pixmap/object store and runs Python GC (essential for 512 MB cloud containers)."""
    try:
        fitz.TOOLS.store_shrink(100)
    except Exception:
        pass
    gc.collect()


def _cluster_coords(vals: List[float], tol: float = 3.5) -> List[float]:
    if not vals:
        return []
    vals_sorted = sorted(vals)
    clusters: List[List[float]] = [[vals_sorted[0]]]
    for v in vals_sorted[1:]:
        if v - clusters[-1][-1] <= tol:
            clusters[-1].append(v)
        else:
            clusters.append([v])
    return [sum(c) / len(c) for c in clusters]


def _extract_grid_table_fast(
    page: fitz.Page,
    clip: Optional[fitz.Rect] = None,
    col_tol: float = 4.0,
    row_tol: float = 3.0,
    min_h_len: float = 12.0,
    min_v_len: float = 8.0,
    min_row_w: Optional[float] = None,
) -> List[List[str]]:
    """
    Ultra-fast O(N log N) rotation-aware grid table extractor (~40x faster than page.find_tables()).
    Transforms both drawings and words via page.rotation_matrix when page.rotation != 0 so rotated
    landscape sheets (e.g. LPP/Sinsay rot=90) align cleanly in upright display coordinates without
    PyMuPDF's heavy O(N^2) vector-edge TableFinder memory overhead.
    """
    target_clip = clip if clip is not None else page.rect
    rot_m = page.rotation_matrix if page.rotation else None
    row_w_thresh = min_row_w if min_row_w is not None else min_h_len

    if rot_m is not None:
        raw_words = page.get_text("words")
        words: List[Tuple[float, float, float, float, str]] = []
        for wx0, wy0, wx1, wy1, text, *_ in raw_words:
            wr = fitz.Rect(wx0, wy0, wx1, wy1) * rot_m
            if wr.intersects(target_clip):
                words.append((wr.x0, wr.y0, wr.x1, wr.y1, text))
    else:
        raw_words = page.get_text("words", clip=target_clip)
        words = [(w[0], w[1], w[2], w[3], w[4]) for w in raw_words]

    if not words:
        return []

    xs: List[float] = []
    ys: List[float] = []
    for d in page.get_drawings():
        r = d.get("rect")
        if not r:
            continue
        dr = (r * rot_m) if rot_m is not None else r
        # Ignore giant frames from outside the clip region (e.g. sketch border boxes bleeding into table clip)
        if dr.y0 < target_clip.y0 - 2.0 or dr.y1 > target_clip.y1 + 2.0:
            continue
        if not dr.intersects(target_clip):
            continue
        x0 = max(dr.x0, target_clip.x0)
        y0 = max(dr.y0, target_clip.y0)
        x1 = min(dr.x1, target_clip.x1)
        y1 = min(dr.y1, target_clip.y1)
        w, h = x1 - x0, y1 - y0
        if w >= row_w_thresh and h <= 3.0:
            ys.append((y0 + y1) * 0.5)
        elif h >= min_v_len and w <= 3.0:
            xs.append((x0 + x1) * 0.5)
        elif w >= min_h_len and h >= min_v_len and (d.get("color") is not None or d.get("fill") is not None):
            xs.append(x0)
            xs.append(x1)
            if w >= row_w_thresh:
                ys.append(y0)
                ys.append(y1)

    col_xs = _cluster_coords(xs, tol=col_tol)
    row_ys = _cluster_coords(ys, tol=row_tol)
    if len(col_xs) < 2 or len(row_ys) < 2:
        return []

    nrows = len(row_ys) - 1
    ncols = len(col_xs) - 1
    grid: List[List[List[Tuple[float, float, str]]]] = [[[] for _ in range(ncols)] for _ in range(nrows)]

    for wx0, wy0, wx1, wy1, text in words:
        cx = (wx0 + wx1) * 0.5
        cy = (wy0 + wy1) * 0.5
        ci = bisect.bisect_right(col_xs, cx) - 1
        ri = bisect.bisect_right(row_ys, cy) - 1
        if 0 <= ri < nrows and 0 <= ci < ncols:
            grid[ri][ci].append((wy0, wx0, text))

    out: List[List[str]] = []
    for r in grid:
        row_cells: List[str] = []
        has_any = False
        for cell in r:
            if cell:
                has_any = True
                cell.sort(key=lambda t: (round(t[0] / 4.0), t[1]))
                row_cells.append(" ".join(t[2] for t in cell))
            else:
                row_cells.append("")
        if has_any:
            out.append(row_cells)
    return out


def _header_col_spans(headers: List[str]) -> List[Tuple[int, int, str]]:
    """Maps each non-empty header cell to its (start_col, end_col_exclusive, lower_text) span."""
    non_empty_indices = [i for i, h in enumerate(headers) if h.strip()]
    spans: List[Tuple[int, int, str]] = []
    for idx, start in enumerate(non_empty_indices):
        end = non_empty_indices[idx + 1] if idx + 1 < len(non_empty_indices) else len(headers)
        spans.append((start, end, headers[start].strip().lower()))
    return spans


def _get_span_cell(row: List[str], spans: List[Tuple[int, int, str]], *keywords: str) -> str:
    """Reads all sub-columns under the matching header span so stacked sub-tables never split text."""
    for kw in keywords:
        for start, end, hval in spans:
            if kw in hval:
                parts = [_clean_cell(row[c]) for c in range(start, min(end, len(row))) if _clean_cell(row[c])]
                return " ".join(parts)
    return ""


def normalize_pdf_text(text: str) -> str:
    """Repairs Unicode ligatures (ﬁ -> fi, ﬂ -> fl) and odd spacing from PDFs."""
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", text)
    norm = norm.replace("\u00a0", " ").replace("\r\n", "\n").replace("\r", "\n")
    return norm


def _parse_eu_float(raw: str) -> float:
    s = re.sub(r"[^\d,\.]", "", (raw or "").strip())
    if not s:
        return 0.0
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        parts = s.split(",")
        if len(parts[-1]) in (1, 2, 4) or (len(parts) == 2 and len(parts[-1]) != 3):
            s = s.replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "." in s:
        parts = s.split(".")
        if len(parts) == 2 and len(parts[-1]) == 3 and parts[0].isdigit():
            s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return 0.0


def _parse_date_dmy(raw: str) -> Optional[str]:
    s = (raw or "").strip()
    for fmt in ("%d.%m.%Y", "%d.%m.%y", "%m/%d/%Y", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def _clean_cell(val: Any) -> str:
    if val is None:
        return ""
    s = normalize_pdf_text(str(val))
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _dedupe_list(items: List[str]) -> List[str]:
    seen = set()
    out = []
    for item in items:
        clean = item.strip()
        key = clean.lower()
        if clean and key not in seen:
            seen.add(key)
            out.append(clean)
    return out


# ---------------------------------------------------------------------------
# Visual Page Detection & Multimodal Gemini 4 Hydrogen Vision Enrichment
# ---------------------------------------------------------------------------

def detect_visual_pages_needing_vision(
    pdf_bytes: bytes,
    page_texts: List[str],
    doc: Optional[fitz.Document] = None,
) -> List[Dict[str, Any]]:
    """
    Identifies pages where critical specs are embedded as raster images with sparse
    selectable body text (e.g., Golden Touch 'PRODUCTION NOTES' page 8, Sinsay print/trim
    artwork sheets pages 2/3/8/9/10). Deduplicates identical repeated template pages by hashing
    compressed raw xref streams directly (zero image decompression RAM overhead).
    """
    owns_doc = False
    if doc is None:
        if not pdf_bytes or b"%PDF-" not in pdf_bytes[:1024]:
            return []
        try:
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
            owns_doc = True
        except Exception:
            return []

    visual_pages: List[Dict[str, Any]] = []
    seen_digests = set()

    try:
        full_doc_upper = "\n".join(normalize_pdf_text(t) for t in page_texts).upper() if page_texts else ""
        is_lpp_plm_doc = (
            ("LPP STYLE - FILES" in full_doc_upper)
            or ("STYLE - FILES" in full_doc_upper and "COLOR VERSION" in full_doc_upper and "SELECTED SIZES" in full_doc_upper)
            or ("MEASUREMENT SPECIFICATION - METRIC MS" in full_doc_upper and "SELECTED SIZES" in full_doc_upper)
        )
        # Locate BOM and first Measurement Specification page indexes for LPP PLM docs so print/trim pages are cleanly flagged
        lpp_bom_idx = None
        lpp_first_ms_idx = None
        if is_lpp_plm_doc:
            for pi_scan, pt_scan in enumerate(page_texts):
                pu_scan = normalize_pdf_text(pt_scan).upper()
                if lpp_bom_idx is None and "BOM:" in pu_scan and "FABRICS" in pu_scan:
                    lpp_bom_idx = pi_scan
                if lpp_first_ms_idx is None and "MEASUREMENT SPECIFICATION" in pu_scan:
                    lpp_first_ms_idx = pi_scan

        for idx, page in enumerate(doc):
            raw_txt = normalize_pdf_text(page_texts[idx] if idx < len(page_texts) else page.get_text("text"))
            upper = raw_txt.upper()
            imgs = page.get_images(full=True)
            if not imgs:
                continue

            # Determine if this page holds image-locked specs
            reason = ""
            non_ws_len = len(re.sub(r"\s+", "", raw_txt))
            if "CONSTRUCTION DETAILS" in upper:
                continue  # Thumbnail index table only; actual full-size sheets follow on pages 6–8
            if "TECH. CODE" in upper and "POSITION" in upper and "QTY" in upper:
                continue  # WavePLM DESIGN DETAILS continuation table (already parsed cleanly)
            if "PRODUCTION NOTES" in upper and non_ws_len < 300:
                reason = "Image-only Production Notes (testing labs, lead/pull tests, label placement)"
            elif "CONSTRUCTION IMAGES" in upper and non_ws_len < 300:
                reason = "Visual construction & stitch callouts"
            elif "BOM - TRIMMINGS" in upper:
                reason = "Image-only print, branding, hangtag & trim artwork specs"
            elif is_lpp_plm_doc and idx >= 1 and non_ws_len < 360 and (
                (lpp_bom_idx is not None and idx < lpp_bom_idx)
                or (lpp_bom_idx is not None and lpp_first_ms_idx is not None and lpp_bom_idx < idx < lpp_first_ms_idx)
                or (lpp_bom_idx is None and idx in (1, 2, 7, 8, 9))
            ):
                reason = "Image-only print, branding, hangtag & trim artwork specs"
            elif "SKIZZEN" in upper:
                continue  # Photo page only, not text compliance
            elif non_ws_len < 160 and len(imgs) >= 1:
                reason = "Low-text visual specification sheet"

            if not reason:
                continue

            # Deduplicate identical image-locked pages using raw compressed stream (0 MB decompression!)
            img_sig_parts = []
            for info in page.get_image_info(xrefs=True):
                if info.get("width", 0) >= 200 and info.get("height", 0) >= 200:
                    xref = info.get("xref", 0)
                    if xref:
                        try:
                            raw_stream = doc.xref_stream_raw(xref)
                            sig_bytes = (
                                raw_stream[:4096]
                                if raw_stream
                                else f"{info.get('width')}x{info.get('height')}x{xref}".encode()
                            )
                            img_sig_parts.append(hashlib.md5(sig_bytes).hexdigest())
                        except Exception:
                            img_sig_parts.append(f"{info.get('width')}x{info.get('height')}x{xref}")
            digest = "|".join(sorted(img_sig_parts)) if img_sig_parts else f"p{idx}"
            if img_sig_parts and digest in seen_digests:
                continue
            if img_sig_parts:
                seen_digests.add(digest)

            visual_pages.append(
                {
                    "page_number": idx + 1,
                    "reason": reason,
                    "image_count": len(imgs),
                    "selectable_chars": non_ws_len,
                    "digest": digest,
                }
            )
    finally:
        if owns_doc and doc is not None:
            doc.close()

    return visual_pages


def enrich_visual_pages_with_gemini(
    pdf_bytes: bytes,
    visual_pages: List[Dict[str, Any]],
    buyer_hint: str = "",
) -> Optional[Dict[str, Any]]:
    """
    Renders detected image-only spec pages to PNG and runs Gemini 4 Hydrogen
    via the current google-genai Interactions API (high media resolution) to extract
    numerical print measurements, placement distances, Pantone codes, stitch/construction
    measurements, trim/hangtag specs, testing labs, and compliance rules.
    """
    api_key = get_effective_gemini_api_key()
    model_name = get_effective_gemini_model()
    if not api_key or not visual_pages or not pdf_bytes:
        return None
    doc = None
    try:
        from google import genai  # type: ignore

        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        content_items: List[Dict[str, Any]] = []
        # Cap at 8 distinct visual pages per pass (covers Sinsay's 7 visual sheets + WavePLM bundles)
        selected = visual_pages[:8]
        page_hints: List[str] = []
        for vp in selected:
            p_num = int(vp["page_number"])
            p_idx = p_num - 1
            if 0 <= p_idx < len(doc):
                pix = doc[p_idx].get_pixmap(dpi=150)
                png_bytes = pix.tobytes("png")
                del pix
                b64 = base64.b64encode(png_bytes).decode("utf-8")
                del png_bytes
                content_items.append(
                    {
                        "type": "text",
                        "text": f"[PDF Page {p_num} — {vp.get('reason', 'Visual spec sheet')}]",
                    }
                )
                content_items.append(
                    {
                        "type": "image",
                        "data": b64,
                        "mime_type": "image/png",
                        "resolution": "high",
                    }
                )
                page_hints.append(f"p.{p_num}")
        doc.close()
        doc = None
        release_pdf_memory()
        if not content_items:
            return None

        schema = {
            "type": "object",
            "properties": {
                "artwork_and_prints": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "page_number": {"type": "integer"},
                            "placement": {"type": "string"},
                            "print_type": {"type": "string"},
                            "dimensions": {"type": "string"},
                            "placement_measurements": {"type": "string"},
                            "pantone_colors": {"type": "array", "items": {"type": "string"}},
                            "artwork_ref": {"type": "string"},
                            "notes": {"type": "string"},
                        },
                    },
                },
                "construction_and_stitch_notes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "page_number": {"type": "integer"},
                            "area": {"type": "string"},
                            "measurement": {"type": "string"},
                            "stitch_detail": {"type": "string"},
                        },
                    },
                },
                "trim_and_label_specs": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "page_number": {"type": "integer"},
                            "code": {"type": "string"},
                            "item_type": {"type": "string"},
                            "dimensions_or_placement": {"type": "string"},
                            "notes": {"type": "string"},
                        },
                    },
                },
                "testing_labs": {"type": "array", "items": {"type": "string"}},
                "testing_requirements": {"type": "string"},
                "compliance_rules": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "code": {"type": "string"},
                            "title": {"type": "string"},
                            "detail": {"type": "string"},
                            "severity": {"type": "string"},
                        },
                    },
                },
                "packing_and_label_notes": {"type": "string"},
                "print_and_artwork_notes": {"type": "array", "items": {"type": "string"}},
                "pantone_codes": {"type": "array", "items": {"type": "string"}},
                "licensor": {"type": "string"},
                "trim_notes": {"type": "array", "items": {"type": "string"}},
            },
        }

        prompt = (
            f"You are an expert Tiruppur knitted garment merchandising engineer reading image-locked tech pack pages ({', '.join(page_hints)}) for {buyer_hint or 'an export buyer'}.\n"
            "Extract ALL visible numerical and technical specs from these images into the JSON schema:\n"
            "1. artwork_and_prints: Every print, graphic, appliqué, embroidery, or AOP shown. Capture EXACT numerical print dimensions (width x height in cm/mm/inches, motif size, repeat size), EXACT placement distances (e.g. '3.5 cm below HPS', '2 cm from neck seam', 'centered on front chest'), print technique (rubber, puff, waterprint, pigment, embroidery, chenille, AOP), all Pantone TCX/C codes, and .AI / artwork codes.\n"
            "2. construction_and_stitch_notes: Every stitch/construction callout drawn on diagrams with exact numbers (e.g. '1.0 cm neckline binding', '1.5 cm double-needle hem', '19° shoulder slant', elastic width, seam allowance, SPI).\n"
            "3. trim_and_label_specs: Hangtags, care/main labels, neck prints, snaps, buttons, hangers with their codes, dimensions, and exact placement measurements.\n"
            "4. testing_labs & testing_requirements & compliance_rules: Approved labs (BV, SGS, Intertek, TÜV, Oeko-Tex), lead/nickel/phthalate limits, pull-test lbs/seconds, fusible backing, metal detection, hot-knife ribbon sealing.\n"
            "5. pantone_codes, licensor, packing_and_label_notes.\n"
            "STRICT RULE: Only report numbers, measurements, codes, and rules literally visible in the images. Never invent or guess numbers."
        )
        content_items.append({"type": "text", "text": prompt})

        client = genai.Client(api_key=api_key)
        interaction = client.interactions.create(
            model=model_name,
            input=content_items,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": schema,
            },
            store=False,
        )
        raw_out = (interaction.output_text or "").strip()
        if not raw_out:
            return None
        parsed = json.loads(raw_out)
        parsed["pages_analyzed"] = [int(vp["page_number"]) for vp in selected]
        parsed["model_used"] = model_name
        return parsed
    except Exception as exc:
        print(f"[Gemini Vision OCR] enrichment skipped/failed: {type(exc).__name__}: {exc}")
        return None
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception:
                pass
        release_pdf_memory()


def merge_vision_data_into_style_entry(
    style_entry: Dict[str, Any],
    vision_data: Optional[Dict[str, Any]],
    page_range: Optional[Tuple[int, int]] = None,
) -> Dict[str, int]:
    """
    Merges structured Gemini Vision OCR outputs (print dimensions, placement distances,
    Pantone colors, stitch/construction measurements, trims & compliance rules) cleanly
    into a style's artwork_specs, trims_bom, and compliance_checklist without duplicates.
    Returns counts of merged items.
    """
    counts = {"prints": 0, "stitch": 0, "trims": 0, "compliance": 0}
    if not vision_data:
        return counts

    def _page_in_scope(p_num: Any) -> bool:
        if page_range is None or not p_num:
            return True
        try:
            pn = int(p_num)
        except Exception:
            return True
        return page_range[0] <= pn <= page_range[1]

    artwork_specs: List[Dict[str, Any]] = list(style_entry.get("artwork_specs") or [])
    existing_art_keys = {
        (
            str(a.get("combo", "")).strip().lower(),
            str(a.get("print_type", "")).strip().lower(),
            str(a.get("dimensions", "")).strip().lower(),
            str(a.get("placement_measurements", "")).strip().lower(),
        )
        for a in artwork_specs
    }

    for item in vision_data.get("artwork_and_prints") or []:
        if not isinstance(item, dict) or not _page_in_scope(item.get("page_number")):
            continue
        placement = str(item.get("placement") or "").strip()
        print_type = str(item.get("print_type") or "").strip()
        dims = str(item.get("dimensions") or "").strip()
        place_meas = str(item.get("placement_measurements") or "").strip()
        art_ref = str(item.get("artwork_ref") or "").strip()
        notes = str(item.get("notes") or "").strip()
        p_num = item.get("page_number")
        if not (placement or print_type or dims or place_meas or art_ref or notes):
            continue
        combo_label = placement or art_ref or (f"Visual Print (p.{p_num})" if p_num else "Visual Print Spec")
        dedupe_k = (combo_label.lower(), print_type.lower(), dims.lower(), place_meas.lower())
        if dedupe_k in existing_art_keys:
            continue
        existing_art_keys.add(dedupe_k)
        pantones_raw = item.get("pantone_colors") or []
        print_colors = []
        for pc in pantones_raw:
            s = str(pc).strip()
            if s:
                print_colors.append({"color_name": s, "pantone_code": ""})
        artwork_specs.append(
            {
                "combo": combo_label,
                "placement": placement,
                "print_type": print_type or "Graphic / Print Artwork",
                "dimensions": dims,
                "placement_measurements": place_meas,
                "artwork_ref": art_ref,
                "notes": notes,
                "print_colors": print_colors,
                "page_number": p_num,
                "source": "gemini_vision",
            }
        )
        counts["prints"] += 1

    # Also capture free-text print_and_artwork_notes if artwork_and_prints was empty
    if counts["prints"] == 0:
        for note_txt in vision_data.get("print_and_artwork_notes") or []:
            nt = str(note_txt).strip()
            if not nt:
                continue
            dedupe_k = ("vision artwork note", nt.lower(), "", "")
            if dedupe_k in existing_art_keys:
                continue
            existing_art_keys.add(dedupe_k)
            artwork_specs.append(
                {
                    "combo": "Visual Artwork Note",
                    "print_type": nt,
                    "source": "gemini_vision",
                }
            )
            counts["prints"] += 1

    style_entry["artwork_specs"] = artwork_specs

    # Merge stitch & construction callouts + compliance rules into compliance_checklist
    comp_list: List[Dict[str, Any]] = list(style_entry.get("compliance_checklist") or [])
    existing_comp_titles = {str(c.get("title", "")).strip().lower() for c in comp_list}

    for st_note in vision_data.get("construction_and_stitch_notes") or []:
        if not isinstance(st_note, dict) or not _page_in_scope(st_note.get("page_number")):
            continue
        area = str(st_note.get("area") or "").strip()
        meas = str(st_note.get("measurement") or "").strip()
        detail = str(st_note.get("stitch_detail") or "").strip()
        p_num = st_note.get("page_number")
        if not (area or meas or detail):
            continue
        title = f"{area}: {meas}" if (area and meas) else (area or meas or "Stitch Callout")
        if title.lower() in existing_comp_titles:
            continue
        existing_comp_titles.add(title.lower())
        comp_list.append(
            {
                "code": f"STITCH-p{p_num}" if p_num else "STITCH-OCR",
                "title": title,
                "detail": detail or title,
                "severity": "medium",
                "source": "gemini_vision",
            }
        )
        counts["stitch"] += 1

    for rule in vision_data.get("compliance_rules") or []:
        if not isinstance(rule, dict):
            continue
        title = str(rule.get("title") or "").strip()
        detail = str(rule.get("detail") or "").strip()
        if not (title or detail) or title.lower() in existing_comp_titles:
            continue
        existing_comp_titles.add(title.lower())
        comp_list.append(
            {
                "code": str(rule.get("code") or "VISION-RULE").strip(),
                "title": title or "Visual Compliance Rule",
                "detail": detail or title,
                "severity": str(rule.get("severity") or "high").strip().lower(),
                "source": "gemini_vision",
            }
        )
        counts["compliance"] += 1

    style_entry["compliance_checklist"] = comp_list

    # Merge trim/hangtag/label visual specs into trims_bom
    trims_list: List[Dict[str, Any]] = list(style_entry.get("trims_bom") or [])
    existing_trim_keys = {
        (str(t.get("code", "")).strip().lower(), str(t.get("description", "")).strip().lower())
        for t in trims_list
    }
    for tr in vision_data.get("trim_and_label_specs") or []:
        if not isinstance(tr, dict) or not _page_in_scope(tr.get("page_number")):
            continue
        code = str(tr.get("code") or "").strip()
        item_type = str(tr.get("item_type") or "").strip()
        dim_place = str(tr.get("dimensions_or_placement") or "").strip()
        notes = str(tr.get("notes") or "").strip()
        p_num = tr.get("page_number")
        desc = f"{item_type} — {dim_place}" if (item_type and dim_place) else (item_type or dim_place or code)
        if not desc:
            continue
        tk = (code.lower(), desc.lower())
        if tk in existing_trim_keys:
            continue
        existing_trim_keys.add(tk)
        trims_list.append(
            {
                "code": code or (f"VIS-p{p_num}" if p_num else "VIS-TRIM"),
                "category": item_type or "Visual Trim/Label",
                "description": desc,
                "position": dim_place,
                "notes": (f"{notes} · Gemini Vision p.{p_num}" if (notes and p_num) else (notes or f"Gemini Vision p.{p_num}" if p_num else "Gemini Vision")),
            }
        )
        counts["trims"] += 1

    style_entry["trims_bom"] = trims_list
    return counts


# ---------------------------------------------------------------------------
# Real Garment Thumbnail Extraction (Format-Aware!)
# ---------------------------------------------------------------------------

def _frame_garment_studio_png(raw_bytes: bytes, canvas_size: int = 384, pad_ratio: float = 0.08) -> bytes:
    """
    Auto-trims excess white borders around a garment illustration and centers it cleanly
    on a pure-white studio square canvas with balanced margins so thumbnails never crop sleeves/hems.
    Closes every intermediate Pillow image explicitly to stay lean inside 512 MB containers.
    """
    to_close: List[Image.Image] = []
    try:
        src = Image.open(io.BytesIO(raw_bytes))
        to_close.append(src)
        if src.mode in ("RGBA", "LA") or (src.mode == "P" and "transparency" in src.info):
            rgba = src.convert("RGBA")
            to_close.append(rgba)
            bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            to_close.append(bg)
            comp = Image.alpha_composite(bg, rgba)
            to_close.append(comp)
            im = comp.convert("RGB")
            to_close.append(im)
        else:
            im = src.convert("RGB")
            to_close.append(im)

        # Trim near-white whitespace margins cleanly
        white_bg = Image.new("RGB", im.size, (255, 255, 255))
        to_close.append(white_bg)
        diff = ImageChops.difference(im, white_bg).convert("L")
        to_close.append(diff)
        mask = diff.point(lambda p: 255 if p > 12 else 0)
        to_close.append(mask)
        bbox = mask.getbbox()
        if bbox:
            bx0, by0, bx1, by1 = bbox
            if (bx1 - bx0) >= 24 and (by1 - by0) >= 24:
                cropped = im.crop((bx0, by0, bx1, by1))
                to_close.append(cropped)
                im = cropped

        # Fit proportionally into studio canvas with generous breathing room
        inner = int(round(canvas_size * (1.0 - 2.0 * pad_ratio)))
        w, h = im.size
        scale = min(inner / max(w, 1), inner / max(h, 1))
        nw = max(1, int(round(w * scale)))
        nh = max(1, int(round(h * scale)))
        resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
        to_close.append(resized)

        canvas = Image.new("RGB", (canvas_size, canvas_size), (255, 255, 255))
        to_close.append(canvas)
        ox = (canvas_size - nw) // 2
        oy = (canvas_size - nh) // 2
        canvas.paste(resized, (ox, oy))

        out = io.BytesIO()
        canvas.save(out, format="PNG", optimize=True)
        return out.getvalue()
    except Exception:
        return raw_bytes
    finally:
        for img in to_close:
            try:
                img.close()
            except Exception:
                pass


def extract_style_thumbnail_from_pdf_page(
    pdf_bytes: Optional[bytes],
    page_index: int = 0,
    buyer_hint: str = "",
    doc: Optional[fitz.Document] = None,
) -> Optional[Tuple[bytes, str]]:
    """
    Extracts and studio-frames the real garment photo or flat sketch from a specific PDF page,
    handling PDF page rotation (e.g. Sinsay 90°), vector artwork sheets (Woolworth),
    and Style Description renders (KiK PDM), while skipping buyer header logos.
    Accepts an already-open `doc` so multi-style PDFs open once instead of N times.
    Returns (studio_png_bytes, 'png') or None.
    """
    owns_doc = False
    if doc is None:
        if not pdf_bytes or b"%PDF-" not in pdf_bytes[:1024]:
            return None
        try:
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
            owns_doc = True
        except Exception:
            return None

    try:
        if page_index < 0 or page_index >= len(doc):
            return None
        page = doc[page_index]
        pw, ph = page.rect.width, page.rect.height
        hint_u = (buyer_hint or "").upper()
        page_text_u = (page.get_text("text") or "").upper()

        # 1. Woolworth artwork sheets draw the garment + graphic artwork as crisp PDF vectors on Page 1
        if ("WOOLWORTH" in hint_u or "PRINT-INSTRUCTION" in page_text_u or "ARTWORK -INSTRUCTION" in page_text_u) and page_index == 0:
            if page_text_u.count("FOR BODYCOLOUR") >= 2:
                clip = fitz.Rect(pw * 0.34, ph * 0.085, pw * 0.96, ph * 0.39)
            else:
                clip = fitz.Rect(pw * 0.25, ph * 0.12, pw * 0.96, ph * 0.72)
            pix = page.get_pixmap(clip=clip, dpi=144)
            png_raw = pix.tobytes("png")
            pix = None
            return _frame_garment_studio_png(png_raw), "png"

        # Helper: pick best garment image on a given page (transforms bbox via page.rotation_matrix so rot=90 pages crop accurately!)
        def _best_image_on_page(pg: fitz.Page, skip_top_px: float = 68.0) -> Optional[Tuple[float, fitz.Rect, int]]:
            best_cand: Optional[Tuple[float, fitz.Rect, int]] = None
            pg_w, pg_h = pg.rect.width, pg.rect.height
            rot_m = pg.rotation_matrix
            for info in pg.get_image_info(xrefs=True):
                xref = info.get("xref", 0)
                if not xref:
                    continue
                w, h = info.get("width", 0), info.get("height", 0)
                if w < 120 or h < 120:
                    continue
                ratio = max(w / max(h, 1), h / max(w, 1))
                if ratio > 2.4:
                    continue
                raw_bbox = fitz.Rect(info.get("bbox", [0, 0, 0, 0]))
                disp = raw_bbox * rot_m if pg.rotation else raw_bbox
                x0, y0, x1, y1 = disp.x0, disp.y0, disp.x1, disp.y1
                if x1 <= 0 or y1 <= 0 or x0 >= pg_w or y0 >= pg_h:
                    continue
                bw, bh = max(0.0, x1 - x0), max(0.0, y1 - y0)
                if bw < 35 or bh < 35:
                    continue
                if y1 < skip_top_px or (x1 < 95 and y1 < 95):
                    continue
                if "GOLDEN TOUCH" in hint_u and x1 < 130 and y1 < 130:
                    continue
                if max(bw / max(bh, 1), bh / max(bw, 1)) > 2.5:
                    continue
                rect = fitz.Rect(max(0, x0), max(0, y0), min(pg_w, x1), min(pg_h, y1))
                score = (bw * bh) + (w * h * 0.04)
                if best_cand is None or score > best_cand[0]:
                    best_cand = (score, rect, xref)
            return best_cand

        # 2. For KiK PLM/PDM exports, prefer main upper garment photo (Page 7/8 Style Description)
        if ("KIK" in hint_u or "SAP ARTICLE NO." in page_text_u) and page_index == 0 and len(doc) > 1:
            best_kik: Optional[Tuple[float, int, fitz.Rect, int]] = None
            for pi in range(min(len(doc), 10)):
                cand = _best_image_on_page(doc[pi], skip_top_px=72.0)
                if cand:
                    sc, rect, xref = cand
                    if best_kik is None or sc > best_kik[0]:
                        best_kik = (sc, pi, rect, xref)
            if best_kik is not None:
                _, best_pi, rect, _ = best_kik
                pix = doc[best_pi].get_pixmap(clip=rect, dpi=144)
                png_raw = pix.tobytes("png")
                pix = None
                return _frame_garment_studio_png(png_raw), "png"

        # 2.5. LPP / Sinsay Tech Packs ('2 images per page' put full-color garment drawing on LEFT and B&W sketch on RIGHT!)
        if (
            ("LPP" in hint_u or "SINSAY" in hint_u or "LPP STYLE - FILES" in page_text_u or "COLOR VERSION" in page_text_u)
            and page_index == 0
        ):
            lpp_cands: List[Tuple[float, fitz.Rect]] = []
            rot_m = page.rotation_matrix
            for info in page.get_image_info(xrefs=True):
                w, h = info.get("width", 0), info.get("height", 0)
                if w < 120 or h < 120 or max(w / max(h, 1), h / max(w, 1)) > 2.4:
                    continue
                raw_bbox = fitz.Rect(info.get("bbox", [0, 0, 0, 0]))
                disp = raw_bbox * rot_m if page.rotation else raw_bbox
                if disp.y1 < 65 or (disp.x1 - disp.x0) < 60 or (disp.y1 - disp.y0) < 60:
                    continue
                lpp_cands.append((disp.x0, fitz.Rect(max(0, disp.x0), max(0, disp.y0), min(pw, disp.x1), min(ph, disp.y1))))
            if lpp_cands:
                lpp_cands.sort(key=lambda t: t[0])
                pix = page.get_pixmap(clip=lpp_cands[0][1], dpi=144)
                png_raw = pix.tobytes("png")
                pix = None
                return _frame_garment_studio_png(png_raw), "png"

        # 3. General format-aware extraction on requested page (respecting page rotation via pixmap clip!)
        cand = _best_image_on_page(page, skip_top_px=65.0)
        if cand is not None:
            _, rect, _ = cand
            pix = page.get_pixmap(clip=rect, dpi=144)
            png_raw = pix.tobytes("png")
            pix = None
            return _frame_garment_studio_png(png_raw), "png"

        # 4. Fallback: scan next few pages if page 0 was a text-only cover/commercial PO (e.g. LPP PO page 7!)
        if page_index == 0 and len(doc) > 1:
            for pi in range(1, min(len(doc), 10)):
                cand2 = _best_image_on_page(doc[pi], skip_top_px=65.0)
                if cand2 is not None:
                    _, rect, _ = cand2
                    pix = doc[pi].get_pixmap(clip=rect, dpi=144)
                    png_raw = pix.tobytes("png")
                    pix = None
                    return _frame_garment_studio_png(png_raw), "png"
    except Exception:
        return None
    finally:
        if owns_doc and doc is not None:
            doc.close()
    return None


# ---------------------------------------------------------------------------
# Document Family Detection
# ---------------------------------------------------------------------------

def detect_tech_pack_family(full_text: str, page_texts: List[str]) -> Optional[str]:
    """
    Returns one of:
      - 'kik_pdm'        : KiK assyst GmbH PLM/PDM export (RfQ or Sampling preproduction)
      - 'woolworth_art'  : Woolworth Artwork / Print-Instruction Sheet (order-no. + Pantone TCX)
      - 'waveplm'        : Golden Touch / WavePLM single- or multi-style Tech Pack
      - 'lpp_sinsay_tp'  : LPP / Sinsay Tech Pack (LPP Style - files / BOM / Measurement Spec)
      - None             : Not one of the known tech pack / artwork formats
    """
    norm = normalize_pdf_text(full_text)
    upper = norm.upper()

    # 1. KiK PLM/PDM (assyst GmbH) — distinct from KiK SAP commercial POs!
    if "SAP ARTICLE NO." in upper and "PDM KEY" in upper:
        return "kik_pdm"

    # 2. Woolworth Artwork / Print-Instruction Sheet — distinct from Woolworth GmbH commercial PO!
    if (
        "ORDER-NO." in upper
        and ("PANTONE" in upper or "TCX" in upper)
        and any(k in upper for k in ("PRINT-INSTRUCTION", "ARTWORK -INSTRUCTION", "FOR BODYCOLOUR", "COLOUR COMBO"))
    ):
        return "woolworth_art"

    # 3. Golden Touch / WavePLM Tech Pack
    if "TECH PACK" in upper and "STYLE:" in upper and ("SIZE RANGE:" in upper or "BASE SIZE:" in upper or "DESIGN DETAILS" in upper):
        return "waveplm"

    # 4. LPP / Sinsay Tech Pack — must check BEFORE commercial LPP PO parser!
    # Note: Some LPP PLM exports (e.g. 421KY Men's Pyjamas) use 'Style - files (1 image per page)'
    # without selectable 'LPP' or 'SINSAY' text in the header, while keeping Color Version / Selected Sizes / Metric MS.
    if "PURCHASE ORDER" not in upper and (
        ("LPP STYLE - FILES" in upper)
        or ("SINSAY" in upper and "COLOR VERSION" in upper and "SELECTED SIZES" in upper)
        or ("STYLE - FILES" in upper and "COLOR VERSION" in upper and "SELECTED SIZES" in upper)
        or ("MEASUREMENT SPECIFICATION - METRIC MS" in upper and "SELECTED SIZES" in upper)
    ):
        return "lpp_sinsay_tp"

    return None


# ---------------------------------------------------------------------------
# Parser 1: KiK PLM / PDM (assyst GmbH — RfQ & Sampling Preproduction)
# ---------------------------------------------------------------------------

def _kik_value_before_label(lines: List[str], label: str, forbidden_values: Optional[set] = None) -> str:
    forbidden = {f.lower() for f in (forbidden_values or set())} | {
        "program", "collection", "season", "phase", "product group", "pdm key",
        "submi", "name", "sap article no.", "master data", "bom technical",
        "schedule", "active sizes", "sample size", "photo size(s)", "pattern name",
        "number", "agent", "business partner", "requested quantity", "combined order",
        "order reference", "handover date", "requested handover date", "buyingprice",
        "contract product", "month",
    }
    target = label.strip().lower()
    for idx, ln in enumerate(lines):
        if ln.strip().lower() == target and idx > 0:
            prev = lines[idx - 1].strip()
            if prev.lower() not in forbidden and prev not in ("q", "", "a"):
                return prev
    return ""


def _extract_kik_header(page_text: str) -> Dict[str, str]:
    lines = [ln.strip() for ln in normalize_pdf_text(page_text).splitlines() if ln.strip()]
    return {
        "program": _kik_value_before_label(lines, "Program"),
        "collection": _kik_value_before_label(lines, "Collection"),
        "season": _kik_value_before_label(lines, "Season"),
        "phase": _kik_value_before_label(lines, "Phase"),
        "product_group": _kik_value_before_label(lines, "Product group"),
        "pdm_key": _kik_value_before_label(lines, "PDM Key"),
        "submi": _kik_value_before_label(lines, "SUBMI"),
        "name": _kik_value_before_label(lines, "Name"),
        "sap_article_no": _kik_value_before_label(lines, "SAP Article No."),
    }


def parse_kik_pdm(
    page_texts: List[str],
    pdf_bytes: bytes,
    filename: str,
    use_gemini: bool = True,
) -> Dict[str, Any]:
    norm_pages = [normalize_pdf_text(p) for p in page_texts]
    full_text = "\n".join(norm_pages)
    p1_lines = [ln.strip() for ln in norm_pages[0].splitlines() if ln.strip()] if norm_pages else []
    hdr = _extract_kik_header(norm_pages[0] if norm_pages else "")

    parent_sap = hdr["sap_article_no"]
    parent_pdm = hdr["pdm_key"]
    submi = hdr["submi"]
    style_name = hdr["name"] or f"KiK Style {parent_sap}"
    season = hdr["season"]
    phase = hdr["phase"] or "PDM"
    product_group = hdr["product_group"]

    # Split WGR + Department from Product group (e.g. "875 Baby licenses" -> wgr="875", dept="Baby licenses")
    wgr = ""
    dept = product_group
    pg_m = re.match(r"^(\d{2,4})\s+(.+)$", product_group)
    if pg_m:
        wgr = pg_m.group(1)
        dept = pg_m.group(2).strip()

    # Sample size, Photo size, Active sizes, Net weight, Buying price
    sample_size = _kik_value_before_label(p1_lines, "Sample size")
    photo_size = _kik_value_before_label(p1_lines, "Photo size(s)")
    active_sizes_raw = _kik_value_before_label(p1_lines, "Active sizes")
    net_weight = _kik_value_before_label(p1_lines, "Net.-weight")

    # Buying price on Page 1 (e.g. "US$\n1,9600" or "USD" blank)
    fob_price = 0.0
    currency = "USD"
    bp_m = re.search(r"Buyingprice.*?(US\$|USD|EUR|GBP|€|£)\s*\n\s*([\d,\.]+)", norm_pages[0], re.S | re.I)
    if not bp_m:
        bp_m = re.search(r"(US\$|USD|EUR|GBP)\s*\n\s*([\d,\.]+)\s*\n\s*Page 1", norm_pages[0], re.S | re.I)
    if bp_m:
        c_tok = bp_m.group(1).upper()
        currency = "EUR" if ("EUR" in c_tok or "€" in c_tok) else ("GBP" if ("GBP" in c_tok or "£" in c_tok) else "USD")
        fob_price = round(_parse_eu_float(bp_m.group(2)), 4)

    # Document date from footer (e.g., "31.08.2026")
    doc_date = None
    dm = re.search(r"\b(\d{2}\.\d{2}\.\d{4})\b", norm_pages[0][-120:] if norm_pages else "")
    if dm:
        doc_date = _parse_date_dmy(dm.group(1))

    # License / Licensor extraction
    licensor = ""
    license_name = ""
    lic_m = re.search(r"LICENSE\s+([^\n]+)", norm_pages[0], re.I)
    if lic_m:
        license_name = lic_m.group(1).strip()
        if any(k in (license_name + " " + style_name).lower() for k in ("mickey", "minnie", "disney", "stitch", "frozen", "marvel")):
            licensor = "Disney"
        elif "paw patrol" in (license_name + " " + style_name).lower():
            licensor = "Paramount / Nickelodeon"
        else:
            licensor = license_name

    # Page 3: Order / Lot breakdown (HandOver date, Business partner, Stationary + KiK 24 lots, Size ratio)
    handover_date = None
    business_partner = ""
    order_ref = submi
    requested_qty = 0
    sub_pos: List[Dict[str, Any]] = []
    sizes_found: List[str] = []

    for pt in norm_pages:
        if "Exp. ctn. amount" in pt or "HandOver date" in pt or "Request for quote - Lot" in pt:
            lines = [ln.strip() for ln in pt.splitlines() if ln.strip()]
            ho_raw = _kik_value_before_label(lines, "HandOver date") or _kik_value_before_label(lines, "Requested HandOver date")
            if ho_raw:
                handover_date = _parse_date_dmy(ho_raw)
            bp = _kik_value_before_label(lines, "Business partner")
            if bp:
                business_partner = bp
            rq = _kik_value_before_label(lines, "Requested quantity")
            if rq and rq.isdigit():
                requested_qty = int(rq)

            # Parse each Exp. ctn. block (Stationary / KiK 24)
            lot_blocks = re.split(r"(?=\b\d+\s*\n\s*Exp\. ctn\. amount)", pt)
            for b_idx, blk in enumerate(lot_blocks):
                if "Exp. ctn. amount" not in blk:
                    continue
                blines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
                amt_s = _kik_value_before_label(blines, "Exp. ctn. amount")
                ctype = _kik_value_before_label(blines, "Exp. ctn. type") or f"Lot {b_idx}"
                pcs_per_ctn_s = _kik_value_before_label(blines, "Exp. ctn. summary")
                num_ctns_s = _kik_value_before_label(blines, "Number of exp. ctns.")
                ord_r = _kik_value_before_label(blines, "Order reference")
                if ord_r and not order_ref:
                    order_ref = ord_r

                amt = int(_parse_eu_float(amt_s)) if amt_s else 0
                ppc = int(_parse_eu_float(pcs_per_ctn_s)) if pcs_per_ctn_s else 0
                n_ctns = int(_parse_eu_float(num_ctns_s)) if num_ctns_s else 0

                # Size breakup per carton ("EU: 74\n1\n1") * n_ctns
                sb: Dict[str, int] = {}
                for sm in re.finditer(r"EU:\s*([0-9/]+)\s*\n\s*(\d+)", blk):
                    sz = sm.group(1).strip()
                    ratio_val = int(sm.group(2))
                    if sz not in sizes_found:
                        sizes_found.append(sz)
                    sb[sz] = ratio_val * (n_ctns if n_ctns > 0 else 1)

                val = round(amt * fob_price, 2) if fob_price > 0 else 0.0
                if amt > 0:
                    sub_pos.append(
                        {
                            "sub_po_number": f"{ord_r or parent_sap} ({ctype})",
                            "destination": f"KiK Germany — {ctype}",
                            "shipment_date": handover_date,
                            "incoterms": "FOB",
                            "forwarder": "",
                            "article_no": parent_sap,
                            "cartons": n_ctns,
                            "pcs_per_carton": ppc,
                            "total_pieces": amt,
                            "gross_value": val,
                            "net_value": val,
                            "unit_price": round(fob_price, 4),
                            "size_breakup": sb,
                            "notes": "KiK24 Onlineshop e-com packing" if "24" in ctype else "Standard Stationary retail lot",
                        }
                    )

    total_pieces = sum(s["total_pieces"] for s in sub_pos) or requested_qty
    total_value = round(sum(s["net_value"] for s in sub_pos), 2)
    if total_value == 0 and fob_price > 0 and total_pieces > 0:
        total_value = round(total_pieces * fob_price, 2)

    is_rfq = (
        phase.lower() == "rfq"
        or "request for quote" in full_text.lower()
        or "dummy agent" in business_partner.lower()
        or (fob_price == 0.0 and not order_ref)
    )
    doc_type = "rfq_inquiry" if is_rfq else "confirmed_pdm"
    po_number = order_ref or f"RFQ-{parent_sap}" if is_rfq else (order_ref or parent_sap)

    # Page 4: Buyer Sampling Schedule (9000–9150 strictly merchandising; note FRI/incoming as info only)
    sample_deadlines: Dict[str, Optional[str]] = {
        "po_received": doc_date,
        "fit_sample": None,
        "strike_off": None,
        "lab_dip": None,
        "trims_labels": None,
        "yarn_buy": None,
        "knitting_complete": None,
        "dyeing_complete": None,
        "fabric_inhouse": None,
        "pp_sample": None,
        "ship_sample": None,
        "testing_sample": None,
    }
    triggered_opt: List[Dict[str, str]] = []
    triggered_keys = set()

    def _add_opt(key: str, label: str, reason: str) -> None:
        if key not in triggered_keys:
            triggered_keys.add(key)
            triggered_opt.append({"key": key, "label": label, "reason": reason})

    for pt in norm_pages:
        if "Schedule sampling" in pt or "Approval / fit sample" in pt:
            # Pattern in raw PyMuPDF text: "<DD.MM.YYYY>\nComplete\na\n<Task>\n<Code>"
            for m in re.finditer(r"(\d{2}\.\d{2}\.\d{4})\s*\n\s*Complete\s*\n\s*a\s*\n([^\n]+)\s*\n\s*(\d{4})", pt):
                dt_iso = _parse_date_dmy(m.group(1))
                task_name = m.group(2).strip().lower()
                code = m.group(3).strip()
                if not dt_iso:
                    continue
                if code == "9000" or "fit sample" in task_name:
                    sample_deadlines["fit_sample"] = dt_iso
                elif code == "9010" or "lab dip" in task_name:
                    sample_deadlines["lab_dip"] = dt_iso
                elif code == "9020" or "strike off" in task_name:
                    sample_deadlines["strike_off"] = dt_iso
                elif code == "9030" or "accessory" in task_name:
                    sample_deadlines["trims_labels"] = dt_iso
                elif code == "9080" or "pre-production" in task_name:
                    sample_deadlines["pp_sample"] = dt_iso
                elif code == "9100" or "photo sample" in task_name:
                    sample_deadlines["photo_sample"] = dt_iso
                    _add_opt("photo_sample", "Photo Sample (E-Com)", f"KiK Schedule 9100 — Photo Sample due {dt_iso} (size {photo_size or sample_size})")
                elif code == "9110" or "shipment sample" in task_name:
                    sample_deadlines["ship_sample"] = dt_iso
                elif code == "9150" or "external documentation" in task_name:
                    sample_deadlines["nominated_lab_docs"] = dt_iso
                    sample_deadlines["testing_sample"] = dt_iso
                    _add_opt("nominated_lab_docs", "Compliance & Lab Docs", f"KiK Schedule 9150 — External test documentation due {dt_iso}")

    if photo_size and "photo_sample" not in triggered_keys:
        _add_opt("photo_sample", "Photo Sample (E-Com)", f"Photo size {photo_size} specified on KiK Master Data.")

    # Multi-Component BOM & Measurement Charts via PyMuPDF find_tables()
    components_by_sap: Dict[str, Dict[str, Any]] = {}
    trims_bom: List[Dict[str, str]] = []
    compliance_checklist: List[Dict[str, str]] = []
    size_spec_chart: List[Dict[str, Any]] = []
    packing_notes_parts: List[str] = []
    testing_parts: List[str] = []

    visual_pages: List[Dict[str, Any]] = []
    if pdf_bytes:
        doc = None
        try:
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
            for p_idx, page in enumerate(doc):
                pt = norm_pages[p_idx] if p_idx < len(norm_pages) else normalize_pdf_text(page.get_text("text"))
                phdr = _extract_kik_header(pt)
                c_sap = phdr["sap_article_no"] or parent_sap
                c_pdm = phdr["pdm_key"] or parent_pdm
                c_name = phdr["name"] or style_name

                if "BoM Technical" in pt:
                    body_clip = fitz.Rect(0, 70, page.rect.width, page.rect.height - 25)
                    ext = _extract_grid_table_fast(page, clip=body_clip)
                    bom_rows: List[List[str]] = []
                    for ri, r in enumerate(ext[:3]):
                        if any(_clean_cell(c) == "#" for c in r[:2]):
                            bom_rows = ext[ri:]
                            break
                    if bom_rows and len(bom_rows) >= 2:
                        headers = [_clean_cell(h).lower() for h in bom_rows[0]]
                        spans = _header_col_spans(headers)

                        def _col(row: List[Any], *names: str) -> str:
                            return _get_span_cell(row, spans, *names)

                        is_parent_bom = (c_sap == parent_sap)
                        comp = None
                        if not is_parent_bom:
                            comp = components_by_sap.setdefault(
                                c_sap,
                                {
                                    "component_name": c_name,
                                    "sap_article_no": c_sap,
                                    "pdm_key": c_pdm,
                                    "fabric": "",
                                    "secondary_fabrics": [],
                                    "dye_methods": [],
                                    "wash": "",
                                    "prints_and_art": [],
                                    "trims_and_labels": [],
                                },
                            )

                        for row in bom_rows[1:]:
                            pg_cat = _col(row, "pg")
                            mat = _col(row, "material")
                            descr = _col(row, "mat. descr")
                            wt = _col(row, "weight")
                            wu = _col(row, "wu")
                            qty = _col(row, "quantity")
                            blend = _col(row, "fibre blend", "me fibre")
                            comment = _col(row, "comment", "colour dummy")
                            pg_l = pg_cat.lower()
                            mat_l = mat.lower()
                            joined_l = f"{pg_cat} {mat} {descr} {comment}".lower()

                            if "test" in pg_l:
                                code = mat or descr
                                detail = " · ".join(x for x in [descr, comment] if x)
                                compliance_checklist.append(
                                    {
                                        "code": code,
                                        "title": f"{pg_cat}: {code}" if pg_cat else code,
                                        "detail": detail or pg_cat,
                                        "severity": "critical" if any(k in joined_l for k in ("tex_a1", "size 98", "c4", "metal")) else "high",
                                    }
                                )
                                testing_parts.append(f"{code} ({detail})" if detail else code)
                            elif "knitted fabric" in pg_l:
                                gsm_str = f"{int(round(_parse_eu_float(wt)))} GSM" if wt and _parse_eu_float(wt) > 0 else ""
                                fab_line = " · ".join(x for x in [mat, gsm_str, blend, descr] if x)
                                if comp is not None:
                                    if "shell" in comment.lower() or not comp["fabric"]:
                                        comp["fabric"] = fab_line
                                    else:
                                        comp["secondary_fabrics"].append(f"{fab_line} ({comment})" if comment else fab_line)
                                else:
                                    parent_comp = components_by_sap.setdefault(
                                        parent_sap,
                                        {
                                            "component_name": style_name,
                                            "sap_article_no": parent_sap,
                                            "pdm_key": parent_pdm,
                                            "fabric": "",
                                            "secondary_fabrics": [],
                                            "dye_methods": [],
                                            "wash": "",
                                            "prints_and_art": [],
                                            "trims_and_labels": [],
                                        },
                                    )
                                    if not parent_comp["fabric"]:
                                        parent_comp["fabric"] = fab_line
                                    else:
                                        parent_comp["secondary_fabrics"].append(fab_line)
                            elif "dyeing" in pg_l:
                                if comp is not None and mat:
                                    comp["dye_methods"].append(mat)
                            elif "washing" in pg_l:
                                if comp is not None and mat:
                                    comp["wash"] = mat
                                _add_opt("washing_approval", "Garment Wash Approval", f"{mat} specified on {c_name} BoM Technical.")
                            elif "print" in pg_l or "application" in pg_l:
                                art_item = " · ".join(x for x in [mat, comment] if x)
                                if comp is not None and art_item:
                                    comp["prints_and_art"].append(art_item)
                                if any(k in joined_l for k in ("crochet", "embroid", "applique", "application", "patch")):
                                    _add_opt("embroidery_approval", "Embroidery / Appliqué Approval", f"{art_item} detected on {c_name} BoM Technical.")
                            elif pg_l in ("labeling", "packaging", "tapes", "buttons", "") and (mat or descr):
                                item_str = " · ".join(x for x in [mat, descr, comment] if x)
                                trims_bom.append(
                                    {
                                        "code": f"{c_name[:12]}",
                                        "category": pg_cat or "Trim / Material",
                                        "description": " · ".join(x for x in [mat, descr] if x),
                                        "position": c_name,
                                        "notes": comment or (f"Qty: {qty}" if qty and qty != "0,00" else ""),
                                    }
                                )
                                if comp is not None:
                                    comp["trims_and_labels"].append(item_str)
                                if pg_l in ("labeling", "packaging") and is_parent_bom:
                                    packing_notes_parts.append(item_str)
                                if "oekotex" in joined_l or "ökotex" in joined_l:
                                    compliance_checklist.append(
                                        {
                                            "code": "OEKO-TEX",
                                            "title": "Oeko-Tex Certification & Hangtag",
                                            "detail": item_str,
                                            "severity": "high",
                                        }
                                    )

                elif "Measurement chart" in pt:
                    body_clip = fitz.Rect(0, 70, page.rect.width, page.rect.height - 25)
                    ext = _extract_grid_table_fast(page, clip=body_clip)
                    header_row_idx = None
                    for ri, r in enumerate(ext[:4]):
                        if any(_clean_cell(c).lower() == "abbr." for c in r):
                            header_row_idx = ri
                            break
                    if header_row_idx is not None:
                        hrow = [_clean_cell(c) for c in ext[header_row_idx]]
                        # Recombine split header tokens like ['Tol', '+'] or ['146/', '152']
                        for hi in range(len(hrow) - 1):
                            if hrow[hi].lower() == "tol" and hrow[hi + 1] in ("+", "-"):
                                hrow[hi] = f"Tol {hrow[hi + 1]}"
                                hrow[hi + 1] = ""
                            elif hrow[hi].endswith("/") and hrow[hi + 1] and hrow[hi + 1][0].isdigit():
                                hrow[hi] = f"{hrow[hi]}{hrow[hi + 1]}"
                                hrow[hi + 1] = ""
                        spans = _header_col_spans(hrow)
                        ci_abbr = next((s for s, e, h in spans if h == "abbr."), -1)
                        ci_meas = next((s for s, e, h in spans if h == "measurement"), -1)
                        if ci_abbr >= 0 and ci_meas >= 0:
                            tol_span_end = max(
                                [e for s, e, h in spans if h in ("tol -", "tol +", "measurement")] or [ci_meas + 1]
                            )
                            size_spans = [(s, e, hrow[s]) for s, e, h in spans if s >= tol_span_end and h != "comment"]
                            for r in ext[header_row_idx + 1 :]:
                                abbr = _get_span_cell(r, spans, "abbr.")
                                meas = _get_span_cell(r, spans, "measurement")
                                if (
                                    not meas
                                    or abbr in ("#", "1", "2")
                                    or not any(ch.isalpha() for ch in abbr)
                                    or meas.lower() == "comment"
                                ):
                                    continue
                                tol_m = _get_span_cell(r, spans, "tol -")
                                tol_p = _get_span_cell(r, spans, "tol +")
                                entry: Dict[str, Any] = {
                                    "component": c_name,
                                    "code": abbr,
                                    "measurement": meas,
                                    "tolerance": f"{tol_m}/{tol_p}".strip("/"),
                                }
                                for s_i, e_i, raw_lbl in size_spans:
                                    col_lbl = re.sub(r"/(\d)\s+(\d)", r"/\1\2", raw_lbl)
                                    val = " ".join(_clean_cell(r[c]) for c in range(s_i, min(e_i, len(r))) if _clean_cell(r[c]))
                                    if col_lbl and col_lbl.lower() != "comment" and val:
                                        entry[col_lbl] = val
                                size_spec_chart.append(entry)
            visual_pages = detect_visual_pages_needing_vision(pdf_bytes, norm_pages, doc=doc)
            # Determine if this LPP Tech Pack contains 2+ separate garment pieces (2-Pack or 2-Piece Top+Bottom set)
            # and pre-crop individual studio-framed garment thumbnails from Page 1's color illustration!
            trim_part_words = {"necktape", "neckline", "collar", "cuff", "binding", "waistband", "leg opening", "pocket", "placket", "hood", "lining"}
            body_recs_preview = [
                r
                for r in bom_fabric_records
                if r["ftype"].lower() == "main fabric" and r["fnotes"].lower().strip() not in trim_part_words
            ]
            if len(body_recs_preview) >= 2:
                notes_set = {r["fnotes"].lower().strip() for r in body_recs_preview}
                detected_pack_split_axis = "vertical" if ("top" in notes_set and "bottom" in notes_set) else "horizontal"
                pack_thumbs = _extract_lpp_pack_thumbnails(doc, len(body_recs_preview), split_axis=detected_pack_split_axis)
            else:
                pack_thumbs = _extract_lpp_pack_thumbnails(doc, 1, split_axis="horizontal")
        except Exception:
            pass
        finally:
            if doc is not None:
                doc.close()
            fitz.TOOLS.store_shrink(100)

    # If child components exist, drop parent fabric placeholder if it duplicated child
    components = list(components_by_sap.values())
    if len(components) > 1:
        child_comps = [c for c in components if c["sap_article_no"] != parent_sap]
        if child_comps:
            components = child_comps

    # Safety rules from Style Description pages (drawstring <=14cm, fusing behind snaps, NO PLASTIC HANGER)
    full_l = full_text.lower()
    if "14cm" in full_l or "14 cm" in full_l:
        compliance_checklist.append(
            {
                "code": "EN-14682",
                "title": "Child Safety — Drawstring Max 14 cm + Center-Back Bartack",
                "detail": "Functional drawstrings must be fixed at center back with a bartack and not exceed 14 cm in relaxed condition.",
                "severity": "critical",
            }
        )
    if "fusing behind" in full_l or "under snap button" in full_l:
        compliance_checklist.append(
            {
                "code": "SNAP-FUSING",
                "title": "Baby Ring Snap Buttons — Fusing / Interlining Required",
                "detail": "5-spike ring snap buttons require fusing/interlining behind fabric; check spike length for baby safety.",
                "severity": "critical",
            }
        )
    if "no plastic hanger" in full_l:
        compliance_checklist.append(
            {
                "code": "PACK-HANGER",
                "title": "Stable Cardboard Hanger Only (NO Plastic Hanger)",
                "detail": "2000 GSM white cardboard hanger with license sticker required.",
                "severity": "high",
            }
        )
    if "crochet" in full_l or "embroid" in full_l:
        _add_opt("embroidery_approval", "Embroidery / Appliqué Approval", "Special crochet / embroidery application specified in KiK PDM.")
    if "enzyme wash" in full_l or "silicon wash" in full_l or "silicone washed" in full_l:
        _add_opt("washing_approval", "Garment Wash Approval", "Enzyme / Silicon garment wash specified in KiK PDM.")
    if compliance_checklist:
        _add_opt("nominated_lab_docs", "Compliance & Lab Docs", f"KiK test packages required: {', '.join(c['code'] for c in compliance_checklist[:4])}")

    # Compose multi-component fabric summary
    if components:
        fabric_summary = " + ".join(
            f"{c['component_name']}: {c['fabric']}" + (f" [{', '.join(c['dye_methods'])}]" if c.get("dye_methods") else "")
            for c in components
            if c.get("fabric")
        )
    else:
        fabric_summary = "Verify from attached KiK PDM BoM Technical"

    # Colors (flag Colour Dummy 1 honestly!)
    colors: List[str] = []
    penalty_warnings: List[Dict[str, str]] = []
    if "colour dummy" in full_l:
        colors = ["Colour Dummy 1 (Buyer Shade Pending)"]
        penalty_warnings.append(
            {
                "severity": "medium",
                "title": "Placeholder Colorway ('Colour Dummy 1') in KiK PDM",
                "clause": "KiK PLM still lists 'Colour Dummy 1'. Confirm final Pantone / colour chip from buyer artwork email before bulk dyeing.",
            }
        )
    if is_rfq:
        penalty_warnings.insert(
            0,
            {
                "severity": "high",
                "title": "RfQ / Pre-Order Inquiry (Not Yet Confirmed ERP PO)",
                "clause": f"KiK Phase is '{phase}' with blank buying price and placeholder partner ('{business_partner or 'Dummy AGENT'}'). Excluded from Confirmed Order Book value until confirmed PO arrives.",
            },
        )

    inputs_readiness = {
        "po": {"status": "pending" if is_rfq else "recd", "note": "RfQ Inquiry — Official PO pending" if is_rfq else f"KiK ERP Order {po_number}"},
        "pdm": {"status": "recd", "note": f"KiK PDM {parent_pdm} / SAP {parent_sap}"},
        "artwork": {"status": "pending" if "colour dummy" in full_l else "recd", "note": "Confirm final Pantone/artwork files (Colour Dummy 1 on PDM)" if "colour dummy" in full_l else "Reference in PDM"},
        "main_label": {"status": "recd", "note": "Label spec on KiK Style Description"},
        "trims_details": {"status": "recd", "note": f"{len(trims_bom)} BOM trim/label items extracted"},
    }

    vision_data = enrich_visual_pages_with_gemini(pdf_bytes, visual_pages, "KiK PDM") if (use_gemini and visual_pages) else None

    style_entry = {
        "style_code": parent_sap,
        "pdm_number": parent_pdm,
        "style_name": style_name,
        "garment_category": dept,
        "season": season,
        "department": dept,
        "wgr": wgr,
        "licensor": licensor,
        "license_name": license_name,
        "fob_price": round(fob_price, 2),
        "sample_size": sample_size,
        "photo_size": photo_size,
        "document_type": doc_type,
        "is_rfq": is_rfq,
        "spec_status": "rfq" if is_rfq else "complete",
        "fabric_description": fabric_summary,
        "colors": colors,
        "sizes": sizes_found,
        "total_pieces": total_pieces,
        "total_value": total_value,
        "shipment_date": handover_date,
        "inputs_readiness": inputs_readiness,
        "components": components,
        "trims_bom": trims_bom,
        "compliance_checklist": compliance_checklist,
        "artwork_specs": [],
        "revision_comments": [],
        "triggered_optional_checkpoints": triggered_opt,
        "auto_na_checkpoints": [],
        "start_page": 0,
    }
    if vision_data:
        merge_vision_data_into_style_entry(style_entry, vision_data)
        if vision_data.get("testing_requirements"):
            testing_parts.append(vision_data["testing_requirements"])
        if vision_data.get("packing_and_label_notes"):
            packing_notes_parts.append(vision_data["packing_and_label_notes"])

    return {
        "document_type": doc_type,
        "is_rfq": is_rfq,
        "order_phase": phase,
        "buyer_name": "KiK Textilien und Non-Food GmbH",
        "brand_name": license_name or hdr["collection"] or "KiK",
        "po_number": po_number,
        "revision_number": "00",
        "order_date": doc_date,
        "earliest_shipment_date": handover_date,
        "latest_shipment_date": handover_date,
        "currency": currency,
        "payment_terms": "RfQ — Pending PO confirmation" if is_rfq else "Per KiK ERP Contract",
        "agent_name": business_partner,
        "port_of_loading": "",
        "forwarder": "",
        "style_code": parent_sap,
        "style_name": style_name,
        "season": season,
        "hs_code": "",
        "fabric_description": fabric_summary,
        "colors": colors,
        "sizes": sizes_found,
        "total_pieces": total_pieces,
        "total_value": total_value,
        "styles": [style_entry],
        "sub_pos": sub_pos,
        "sample_deadlines": sample_deadlines,
        "triggered_optional_checkpoints": triggered_opt,
        "testing_requirements": "; ".join(_dedupe_list(testing_parts)),
        "packing_and_label_notes": "; ".join(_dedupe_list(packing_notes_parts)) + (f" | Net weight: {net_weight}g" if net_weight else ""),
        "size_spec_chart": size_spec_chart,
        "penalty_warnings": penalty_warnings,
        "visual_pages_detected": visual_pages,
        "vision_enrichment_status": "completed" if vision_data else ("ready_needs_api_key" if visual_pages else "not_needed"),
        "vision_model_used": (vision_data or {}).get("model_used", ""),
        "extraction_engine": "deterministic_kik_pdm_v1",
        "confidence": 0.97,
    }


# ---------------------------------------------------------------------------
# Parser 2: Woolworth Artwork / Print-Instruction Sheet (order-no. linked!)
# ---------------------------------------------------------------------------

def parse_woolworth_artwork(
    page_texts: List[str],
    pdf_bytes: bytes,
    filename: str,
    use_gemini: bool = True,
) -> Dict[str, Any]:
    norm_pages = [normalize_pdf_text(p) for p in page_texts]
    full_text = "\n".join(norm_pages)

    ord_m = re.search(r"order-no\.\s*([0-9A-Z\-/]+)", full_text, re.I)
    order_no = ord_m.group(1).strip() if ord_m else filename.rsplit(".", 1)[0]

    ref_m = re.search(r"\b([A-Z]{2}\s+\d{2}-\d{2}-\d{2})/(?:sketch|print-instruction|artwork)", full_text, re.I)
    sketch_ref = ref_m.group(1).strip() if ref_m else ""

    urgent_strikeoff = "STRIKE OFF FOR APPROVAL" in full_text.upper()

    # Detect layout variant:
    # Variant A (43127800): explicit 'colour combo 1/2/3' alternating sketch + print-instruction pages
    #   NOTE: PDF has a hidden/duplicated 'colour combo 1' layer on pages 3-6, so ALWAYS take the LAST match on each page!
    # Variant B (44392700): Page 1 lists all 3 'for bodycolour:' swatches; Pages 2..N are artwork-instruction per combo!
    has_combo_headers = bool(re.search(r"colour\s+combo\s+[23456]", full_text, re.I))

    body_colors: List[Tuple[str, str]] = []  # (color_name, pantone_code)
    artwork_specs: List[Dict[str, Any]] = []
    all_pantones: List[str] = []
    has_embroidery = False
    has_loop_app = False
    has_print = False

    def _split_pantone(line: str) -> Tuple[str, str]:
        cleaned = re.sub(r"\s+", " ", line).strip()
        pm = re.search(r"\b(\d{2}-\d{4}\s*(?:TCX|TPX|TPG)|\d{3,4}\s*C)\b", cleaned, re.I)
        if pm:
            pcode = re.sub(r"\s+", " ", pm.group(1).upper())
            cname = cleaned[: pm.start()].strip(" -:,")
            return cname or pcode, pcode
        return cleaned, ""

    if has_combo_headers:
        combos_map: Dict[str, Dict[str, Any]] = {}
        for p_idx, pt in enumerate(norm_pages):
            # Take LAST 'colour combo N' on the page to ignore the hidden duplicate 'colour combo 1'
            cm_all = re.findall(r"colour\s+combo\s*(\d+)", pt, re.I)
            combo_no = cm_all[-1] if cm_all else str((p_idx // 2) + 1)
            entry = combos_map.setdefault(
                combo_no,
                {
                    "combo": f"Colour Combo {combo_no}",
                    "body_color": "",
                    "body_pantone": "",
                    "print_type": "",
                    "print_colors": [],
                    "embellishment": "",
                    "notes": "",
                },
            )
            if "/sketch" in pt.lower():
                bm = re.search(r"for\s+bodycolour\s*:\s*\n\s*([^\n]+)", pt, re.I)
                if bm:
                    cn, pc = _split_pantone(bm.group(1))
                    entry["body_color"] = cn
                    entry["body_pantone"] = pc
                    body_colors.append((cn, pc))
                if "rings snap buttons" in pt.lower():
                    entry["notes"] = "Ring snap buttons & rib matching to body colour"
            if "print-instruction" in pt.lower() or "artwork" in pt.lower():
                pm = re.search(r"(\d+\s*col\.[^\n]+)", pt, re.I)
                if pm:
                    entry["print_type"] = pm.group(1).strip()
                    has_print = True
                ci_m = re.search(r"Colour\s+Instruction\s*:\s*\n(.*?)(?:\norder-no\.|\ncolour\s+combo|\Z)", pt, re.I | re.S)
                if ci_m:
                    for raw_ln in ci_m.group(1).splitlines():
                        ln = raw_ln.strip()
                        if not ln or ln.lower().startswith(("height", "for width", "papersize")):
                            continue
                        cn, pc = _split_pantone(ln)
                        if pc:
                            all_pantones.append(f"{cn} ({pc})" if cn != pc else pc)
                        entry["print_colors"].append({"color_name": cn, "pantone_code": pc})
        artwork_specs = [combos_map[k] for k in sorted(combos_map.keys(), key=lambda x: int(x) if x.isdigit() else 99)]
    else:
        # Variant B (e.g. 44392700): Page 1 has multiple 'for bodycolour:' entries; Pages 2..N are artwork-instruction
        if norm_pages:
            for bm in re.finditer(r"for\s+bodycolour\s*:\s*\n\s*([^\n]+)", norm_pages[0], re.I):
                cn, pc = _split_pantone(bm.group(1))
                body_colors.append((cn, pc))

        art_idx = 0
        for pt in norm_pages[1:]:
            if "artwork" not in pt.lower() and "print-instruction" not in pt.lower():
                continue
            bc_name, bc_pantone = body_colors[art_idx] if art_idx < len(body_colors) else ("", "")
            art_idx += 1
            tech_m = re.search(r"(\d+\s*col\.[^\n:]+)", pt, re.I)
            tech = tech_m.group(1).strip() if tech_m else "Artwork / Print"
            if "embroid" in tech.lower():
                has_embroidery = True
            if "loop application" in tech.lower():
                has_loop_app = True
            if "print" in pt.lower():
                has_print = True

            print_colors: List[Dict[str, str]] = []
            ci_m = re.search(r"colour\s+instruction\s*:\s*\n(.*?)(?:\Z)", pt, re.I | re.S)
            if ci_m:
                for raw_ln in ci_m.group(1).splitlines():
                    ln = raw_ln.strip()
                    if not ln or "papersize" in ln.lower():
                        continue
                    is_loop = "loop application" in ln.lower()
                    ln_clean = re.sub(r"\bloop\s+application\b", "", ln, flags=re.I).strip()
                    cn, pc = _split_pantone(ln_clean)
                    if pc:
                        all_pantones.append(f"{cn} ({pc})" if cn != pc else pc)
                    print_colors.append(
                        {
                            "color_name": cn,
                            "pantone_code": pc,
                            "role": "loop_application" if is_loop else "embroidery_or_print",
                        }
                    )
            artwork_specs.append(
                {
                    "combo": f"Colourway {art_idx}: {bc_name}" if bc_name else f"Colourway {art_idx}",
                    "body_color": bc_name,
                    "body_pantone": bc_pantone,
                    "print_type": tech,
                    "print_colors": print_colors,
                    "embellishment": "Loop application + Embroidery" if (has_loop_app or has_embroidery) else "",
                    "notes": "Match exact Pantone TCX chips — artwork RGB is indicator only.",
                }
            )

    # Deduplicate body colors while preserving order
    unique_body_colors: List[Tuple[str, str]] = []
    seen_bc = set()
    for cn, pc in body_colors:
        k = (cn.lower(), pc.lower())
        if cn and k not in seen_bc:
            seen_bc.add(k)
            unique_body_colors.append((cn, pc))

    all_white_body = bool(unique_body_colors) and all(
        any(w in cn.lower() for w in ("real white", "optic white", "white")) and not pc
        for cn, pc in unique_body_colors
    )

    auto_na_checkpoints: List[str] = []
    triggered_opt: List[Dict[str, str]] = []
    colorways_lab_dip: List[Dict[str, str]] = []
    colorways_strike_off: List[Dict[str, str]] = []

    if all_white_body:
        auto_na_checkpoints.append("lab_dip")
    else:
        for cn, pc in unique_body_colors:
            colorways_lab_dip.append({"color_name": cn, "pantone_code": pc, "notes": "Body fabric shade from Woolworth artwork"})

    for spec in artwork_specs:
        first_p = spec["print_colors"][0]["pantone_code"] if spec["print_colors"] else ""
        summary_p = ", ".join(
            f"{c['color_name']} {c['pantone_code']}".strip() for c in spec["print_colors"][:3]
        )
        colorways_strike_off.append(
            {
                "color_name": spec["combo"],
                "pantone_code": first_p,
                "notes": f"{spec['print_type']}: {summary_p}".strip(": "),
            }
        )

    if has_embroidery or has_loop_app:
        triggered_opt.append(
            {
                "key": "embroidery_approval",
                "label": "Embroidery / Appliqué Approval",
                "reason": "Woolworth artwork specifies loop application with embroidery across colourways.",
            }
        )

    penalty_warnings: List[Dict[str, str]] = [
        {
            "severity": "high",
            "title": "Pantone TCX Match Mandatory (Ignore Screen Artwork Colours)",
            "clause": "Woolworth warns: Artwork colours are NOT equivalent to Pantone colours. Match exact Pantone-bits; do not print background/register marks/arrows.",
        },
        {
            "severity": "medium",
            "title": "Standalone Artwork Pack — Refer to Style Sheet / Order Description",
            "clause": f"Linked to Woolworth Order No. {order_no}. Verify garment measurements, fabric GSM, and print widths from the matching Order / Style Sheet.",
        },
    ]
    if urgent_strikeoff:
        penalty_warnings.insert(
            0,
            {
                "severity": "critical",
                "title": "Buyer Demands Urgent Strike-Off Submission",
                "clause": "Woolworth banner: 'PLS SEND US AS SOON AS POSSIBLE STRIKE OFF FOR APPROVAL!!!'",
            },
        )
    if all_white_body:
        penalty_warnings.append(
            {
                "severity": "low",
                "title": "Real White Body — Lab Dips Auto-Marked N/A",
                "clause": "All 3 combos use 'real white' body fabric. Only print Strike-Off approvals (Pantone TCX) are required.",
            }
        )

    colors_display = [f"{cn} ({pc})" if pc else cn for cn, pc in unique_body_colors]
    if all_white_body and artwork_specs:
        colors_display = [
            f"Real White / {s['print_colors'][0]['color_name']} ({s['print_colors'][0]['pantone_code']})"
            if s["print_colors"] else s["combo"]
            for s in artwork_specs
        ]

    style_title = (
        f"Woolworth Bodysuit Artwork ({sketch_ref or order_no}) — "
        + ("3x Loop Appliqué & Embroidery" if (has_loop_app or has_embroidery) else f"{len(artwork_specs)} Print Combos")
    )

    inputs_readiness = {
        "po": {"status": "pending", "note": f"Awaiting Woolworth commercial PO for order {order_no}"},
        "pdm": {"status": "pending", "note": "Style sheet / order description awaited"},
        "artwork": {"status": "recd", "note": f"Artwork PDF ({filename}) · {len(artwork_specs)} combos"},
        "main_label": {"status": "pending", "note": "Verify from order sheet"},
        "trims_details": {"status": "recd" if "snap buttons" in full_text.lower() else "pending", "note": "Ring snap buttons & rib DTM" if "snap buttons" in full_text.lower() else ""},
    }

    compliance_checklist = [
        {
            "code": "PANTONE-TCX",
            "title": "Exact Pantone TCX Swatch Matching",
            "detail": f"Required TCX codes: {', '.join(_dedupe_list(all_pantones)[:8])}",
            "severity": "high",
        }
    ]
    if "snap buttons" in full_text.lower():
        compliance_checklist.append(
            {
                "code": "DTM-SNAPS",
                "title": "Ring Snap Buttons & Rib Matching to Body Colour",
                "detail": "DTM ring snap buttons and rib binding per Woolworth sketch.",
                "severity": "medium",
            }
        )

    visual_pages = detect_visual_pages_needing_vision(pdf_bytes, page_texts) if pdf_bytes else []
    if not visual_pages and pdf_bytes and len(page_texts) > 0:
        # Artwork packs often contain visual print dimension/placement drawings on every page
        visual_pages = [
            {
                "page_number": i + 1,
                "reason": "Artwork & print dimension/placement sketch",
                "image_count": 1,
            }
            for i in range(min(len(page_texts), 4))
        ]
    vision_data = (
        enrich_visual_pages_with_gemini(pdf_bytes, visual_pages, "Woolworth Artwork Sheet")
        if (use_gemini and visual_pages)
        else None
    )

    style_entry = {
        "style_code": order_no,
        "pdm_number": sketch_ref or order_no,
        "style_name": style_title,
        "garment_category": "Baby Bodysuit",
        "season": "",
        "department": "Baby",
        "wgr": "",
        "licensor": "",
        "license_name": "",
        "fob_price": 0.0,
        "sample_size": "",
        "photo_size": "",
        "document_type": "artwork_pack",
        "is_rfq": False,
        "spec_status": "artwork_only",
        "fabric_description": "Verify fabric GSM/blend from Woolworth Order Description / Style Sheet",
        "colors": colors_display,
        "sizes": [],
        "total_pieces": 0,
        "total_value": 0.0,
        "shipment_date": None,
        "inputs_readiness": inputs_readiness,
        "components": [],
        "trims_bom": [{"code": "SNAP-DTM", "category": "Buttons", "description": "Ring snap buttons matching to body colour", "position": "Crotch / Shoulder", "notes": "DTM"}] if "snap buttons" in full_text.lower() else [],
        "compliance_checklist": compliance_checklist,
        "artwork_specs": artwork_specs,
        "revision_comments": [],
        "triggered_optional_checkpoints": triggered_opt,
        "auto_na_checkpoints": auto_na_checkpoints,
        "colorways_lab_dip": colorways_lab_dip,
        "colorways_strike_off": colorways_strike_off,
        "start_page": 0,
    }
    if vision_data:
        merge_vision_data_into_style_entry(style_entry, vision_data)

    return {
        "document_type": "artwork_pack",
        "is_rfq": False,
        "order_phase": "Artwork Pack",
        "link_order_number": order_no,
        "buyer_name": "WOOLWORTH GmbH",
        "brand_name": "Woolworth Baby",
        "po_number": order_no,
        "revision_number": "00",
        "order_date": None,
        "earliest_shipment_date": None,
        "latest_shipment_date": None,
        "currency": "USD",
        "payment_terms": "",
        "agent_name": "",
        "port_of_loading": "",
        "forwarder": "",
        "style_code": order_no,
        "style_name": style_title,
        "season": "",
        "hs_code": "",
        "fabric_description": style_entry["fabric_description"],
        "colors": colors_display,
        "sizes": [],
        "total_pieces": 0,
        "total_value": 0.0,
        "styles": [style_entry],
        "sub_pos": [],
        "sample_deadlines": {
            "po_received": None,
            "fit_sample": None,
            "strike_off": None,
            "lab_dip": None,
            "trims_labels": None,
            "yarn_buy": None,
            "knitting_complete": None,
            "dyeing_complete": None,
            "fabric_inhouse": None,
            "pp_sample": None,
            "ship_sample": None,
            "testing_sample": None,
        },
        "triggered_optional_checkpoints": triggered_opt,
        "auto_na_checkpoints": auto_na_checkpoints,
        "testing_requirements": (vision_data.get("testing_requirements", "") if vision_data else ""),
        "packing_and_label_notes": (
            f"Artwork ref {sketch_ref}; Pantone TCX exact match required."
            + (f" | {vision_data['packing_and_label_notes']}" if (vision_data and vision_data.get("packing_and_label_notes")) else "")
        ),
        "size_spec_chart": [],
        "penalty_warnings": penalty_warnings,
        "visual_pages_detected": visual_pages,
        "vision_enrichment_status": "completed" if vision_data else ("ready_needs_api_key" if visual_pages else "not_needed"),
        "vision_model_used": (vision_data or {}).get("model_used", ""),
        "extraction_engine": "deterministic_woolworth_artwork_v1",
        "confidence": 0.96,
    }


# ---------------------------------------------------------------------------
# Parser 3: Golden Touch / WavePLM Multi-Style Tech Pack Bundle
# ---------------------------------------------------------------------------

def parse_waveplm_tech_pack(
    page_texts: List[str],
    pdf_bytes: bytes,
    filename: str,
    use_gemini: bool = True,
) -> Dict[str, Any]:
    norm_pages = [normalize_pdf_text(p) for p in page_texts]
    full_text = "\n".join(norm_pages)

    # Group consecutive pages by Style Code ("Style: WQ0Z045Y")
    # Note: Page 2 / Page 5 of each style omit the "Style:" header and belong to the active style!
    style_groups: List[Dict[str, Any]] = []
    current_group: Optional[Dict[str, Any]] = None

    for p_idx, pt in enumerate(norm_pages):
        sm = re.search(r"Style:\s*([A-Z0-9\-]+)", pt)
        is_page_1 = bool(re.search(r"Page\s+1\s+of\s+\d+", pt, re.I))
        if sm and (current_group is None or sm.group(1).strip() != current_group["style_code"] or is_page_1):
            code = sm.group(1).strip()
            current_group = {"style_code": code, "start_page": p_idx, "pages": [p_idx]}
            style_groups.append(current_group)
        elif current_group is not None:
            current_group["pages"].append(p_idx)

    # Open PDF once for both visual page scan and fast DESIGN DETAILS table extraction
    doc = fitz.open(stream=pdf_bytes, filetype="pdf") if (pdf_bytes and b"%PDF-" in pdf_bytes[:1024]) else None
    visual_pages = detect_visual_pages_needing_vision(pdf_bytes, norm_pages, doc=doc) if doc is not None else []
    vision_data = enrich_visual_pages_with_gemini(pdf_bytes, visual_pages, "Golden Touch WavePLM") if (use_gemini and visual_pages) else None

    styles_parsed: List[Dict[str, Any]] = []
    buyer_name = "Golden Touch"
    brand_ref = ""
    season_global = ""
    all_sizes: List[str] = []
    all_triggered: Dict[str, Dict[str, str]] = {}
    all_warnings: List[Dict[str, str]] = []
    has_prod_notes_image = False

    try:
        for grp in style_groups:
            code = grp["style_code"]
            p_indices = grp["pages"]
            grp_text = "\n".join(norm_pages[i] for i in p_indices)
            p0_text = norm_pages[p_indices[0]]

            ref_m = re.search(r"Ref:\s*([^\n]+)", p0_text)
            desc_m = re.search(r"Description:\s*([^\n]+)", p0_text)
            sr_m = re.search(r"Size Range:\s*([^\n]+)", p0_text)
            bs_m = re.search(r"Base Size:\s*([^\n]+)", p0_text)
            seas_m = re.search(r"Season:\s*([^\n]+)", p0_text)
            cust_m = re.search(r"Customer:\s*([^\n]+)", p0_text)
            merch_m = re.search(r"Merchandiser:\s*([^\n]+)", p0_text)
            des_m = re.search(r"Designer:\s*([^\n]+)", p0_text)
            mod_m = re.search(r"Modify Date:\s*([^\n]+)", p0_text)

            ref_val = ref_m.group(1).strip() if ref_m else ""
            if ref_val and not brand_ref:
                brand_ref = ref_val
            desc_val = desc_m.group(1).strip() if desc_m else "Baby Garment"
            season_val = seas_m.group(1).strip() if seas_m else ""
            if season_val and not season_global:
                season_global = season_val
            base_size = bs_m.group(1).strip() if bs_m else ""
            size_range_raw = sr_m.group(1).strip() if sr_m else ""
            sizes = [s.strip() for s in re.split(r"[_,]+", size_range_raw) if s.strip()]
            for sz in sizes:
                if sz not in all_sizes:
                    all_sizes.append(sz)

            # Check if 1-page sketch-only preview vs full multi-page tech pack
            is_sketch_only = (len(p_indices) == 1 and "DESIGN DETAILS" not in grp_text.upper())
            if "PRODUCTION NOTES" in grp_text.upper():
                has_prod_notes_image = True

            # Parse DESIGN DETAILS table cleanly using PyMuPDF find_tables() on pages 1 & 2 of this style!
            components: List[Dict[str, Any]] = []
            trims_bom: List[Dict[str, str]] = []
            art_highlights: List[str] = []
            st_triggered: List[Dict[str, str]] = []
            st_trig_keys = set()

            def _add_st_opt(k: str, lbl: str, rsn: str) -> None:
                if k not in st_trig_keys:
                    st_trig_keys.add(k)
                    st_triggered.append({"key": k, "label": lbl, "reason": rsn})
                all_triggered.setdefault(k, {"key": k, "label": lbl, "reason": rsn})

            if doc is not None and not is_sketch_only:
                for pi_pos, pi in enumerate(p_indices[:2]):
                    pg = doc[pi]
                    # Page 1 has garment sketch ending around y=420; Page 2 continuation table starts near top
                    table_clip = (
                        fitz.Rect(0, pg.rect.height * 0.535, pg.rect.width, pg.rect.height)
                        if pi_pos == 0 and "DESIGN DETAILS" in norm_pages[pi].upper()
                        else fitz.Rect(0, 0, pg.rect.width, pg.rect.height * 0.65)
                    )
                    ext = _extract_grid_table_fast(pg, clip=table_clip, min_h_len=12.0, min_row_w=120.0)
                    if not ext or len(ext) < 2:
                        continue
                    h_idx = None
                    for ri, row in enumerate(ext[:4]):
                        joined = " ".join(_clean_cell(c).lower() for c in row)
                        if "description" in joined and "position" in joined:
                            h_idx = ri
                            break
                    if h_idx is None:
                        continue
                    hrow = [_clean_cell(c).lower() for c in ext[h_idx]]
                    spans = _header_col_spans(hrow)

                    for row in ext[h_idx + 1 :]:
                        tcode = _get_span_cell(row, spans, "tech", "code")
                        tdesc = _get_span_cell(row, spans, "desc")
                        tpos = _get_span_cell(row, spans, "pos")
                        if not tdesc:
                            continue
                        dl = tdesc.lower()
                        if "gsm" in dl or "knit" in dl or "interlock" in dl or "jersey" in dl or "cotton" in dl:
                            is_aop = "all over print" in dl or "aop" in dl
                            components.append(
                                {
                                    "component_name": tpos or "Garment Component",
                                    "tech_code": tcode,
                                    "fabric": tdesc,
                                    "is_aop": is_aop,
                                    "prints_and_art": ["All-Over Print (AOP)"] if is_aop else [],
                                }
                            )
                        else:
                            trims_bom.append(
                                {
                                    "code": tcode,
                                    "category": "Artwork / Appliqué" if any(k in dl for k in ("screenprint", "print", "applique", "chenille", "patch", "crochet", "daisy", "bow")) else "Trim",
                                    "description": tdesc,
                                    "position": tpos,
                                    "notes": "",
                                }
                            )
                            if any(k in dl for k in ("screenprint", "print", "applique", "chenille", "patch", "crochet", "daisy", "ribbon", "lettuce")):
                                art_highlights.append(tdesc)
                            if any(k in dl for k in ("embroid", "applique", "chenille", "patch", "crochet", "daisy tack")):
                                _add_st_opt("embroidery_approval", "Embroidery / Appliqué Approval", f"{tdesc} at {tpos} ({code})")

            # Revision COMMENTS box (e.g. WQ0Z049Y p.35: "Product Colorways were updated...")
            rev_comments: List[str] = []
            cm_m = re.search(r"COMMENTS\s*\n\s*Text\s*\n\s*User\s*\n\s*Date\s*\n(.*?)(?:\nPage\s+\d+\s+of|\Z)", grp_text, re.S | re.I)
            if cm_m:
                raw_block = cm_m.group(1).strip()
                comment_lines = [
                    ln.strip()
                    for ln in raw_block.splitlines()
                    if ln.strip() and ln.strip() != "---" and not re.match(r"^\d{2}/\d{2}/\d{4}$", ln.strip())
                ]
                if comment_lines:
                    txt = " ".join(comment_lines)
                    rev_comments.append(txt)
                    all_warnings.append(
                        {
                            "severity": "high",
                            "title": f"PLM Revision Comment on {code}",
                            "clause": txt,
                        }
                    )

            # Compliance checklist (combine Vision extraction + baby-wear safety flags)
            compliance: List[Dict[str, str]] = []
            if vision_data and vision_data.get("compliance_rules"):
                compliance.extend(vision_data["compliance_rules"])
            elif not is_sketch_only and "PRODUCTION NOTES" in grp_text.upper():
                compliance.append(
                    {
                        "code": "PROD-NOTES-IMG",
                        "title": "Image-Only Production Notes Page (Page 8) — Lab Testing & Baby Pull Tests",
                        "detail": "Page 8 contains buyer Production Notes as an image (approved labs BV/SGS/Intertek, lead/pull tests, fusible backing, care label approval). Enable GEMINI_API_KEY for automatic Vision OCR or review Page 8 directly.",
                        "severity": "high",
                    }
                )
            if any("snap" in (t["description"]).lower() for t in trims_bom):
                compliance.append(
                    {
                        "code": "BABY-SNAPS",
                        "title": "14L Enamel Ring Snaps — Lead & Pull Test Check",
                        "detail": "Metal snap buttons on infant wear (0–24M) require pull-test strength and lead-free compliance.",
                        "severity": "high",
                    }
                )
            if any("hot knife" in (t["description"]).lower() for t in trims_bom):
                compliance.append(
                    {
                        "code": "RIBBON-SEAL",
                        "title": "Satin Ribbon Hot-Knife Sealed Ends",
                        "detail": "1/4\" satin ribbon bow ends must be hot-knife sealed to prevent fraying on baby garment.",
                        "severity": "medium",
                    }
                )
            if compliance and not is_sketch_only:
                _add_st_opt("nominated_lab_docs", "Compliance & Lab Docs", f"Infant safety & lab compliance checks on {code}.")

            # Distinct fabric description per style
            fab_unique = _dedupe_list([c["fabric"] for c in components if c.get("fabric")])
            fabric_desc = " + ".join(fab_unique) if fab_unique else (
                "Sketch-only preview — fabric & BOM details pending from buyer" if is_sketch_only else "Verify from WavePLM Design Details"
            )

            art_tag = art_highlights[0].title()[:42] if art_highlights else ("Sketch Only" if is_sketch_only else "")
            display_name = f"{desc_val} — {art_tag}" if art_tag else desc_val

            inputs_readiness = {
                "po": {"status": "pending", "note": "WavePLM Tech Pack only — Official PO pending"},
                "pdm": {
                    "status": "pending" if is_sketch_only else "recd",
                    "note": "Page 1 of 1 sketch preview — full BOM & construction sheets awaited" if is_sketch_only else f"WavePLM 8-page Tech Pack (mod. {mod_m.group(1).strip() if mod_m else ''})",
                },
                "artwork": {
                    "status": "pending" if is_sketch_only else "recd",
                    "note": "Placement/AOP artwork files pending" if is_sketch_only else ("; ".join(art_highlights[:2]) or "See tech pack art"),
                },
                "main_label": {"status": "pending" if is_sketch_only else "recd", "note": "See Page 8 Label/Hangtag Info" if not is_sketch_only else "Awaited"},
                "trims_details": {"status": "pending" if is_sketch_only else "recd", "note": f"{len(trims_bom)} trims/snaps/art items" if trims_bom else "Awaited"},
            }

            style_dict = {
                "style_code": code,
                "pdm_number": code,
                "style_name": display_name,
                "garment_category": desc_val,
                "season": season_val,
                "department": ref_val or (cust_m.group(1).strip() if cust_m else "Baby"),
                "wgr": "",
                "licensor": "",
                "license_name": ref_val,
                "fob_price": 0.0,
                "sample_size": base_size,
                "photo_size": "",
                "document_type": "tech_pack",
                "is_rfq": is_sketch_only,
                "spec_status": "sketch_only" if is_sketch_only else "complete",
                "fabric_description": fabric_desc,
                "colors": [],
                "sizes": sizes,
                "total_pieces": 0,
                "total_value": 0.0,
                "shipment_date": None,
                "inputs_readiness": inputs_readiness,
                "components": components,
                "trims_bom": trims_bom,
                "compliance_checklist": compliance,
                "artwork_specs": [{"combo": code, "print_type": h} for h in art_highlights],
                "revision_comments": rev_comments,
                "triggered_optional_checkpoints": st_triggered,
                "auto_na_checkpoints": [],
                "start_page": grp["start_page"],
                "buyer_merchandiser": merch_m.group(1).strip() if merch_m else "",
                "buyer_designer": des_m.group(1).strip() if des_m else "",
            }
            if vision_data:
                p_start = int(grp["start_page"]) + 1
                p_end = p_start + max(1, len(grp.get("pages") or [])) - 1
                merge_vision_data_into_style_entry(style_dict, vision_data, page_range=(p_start, p_end))
            styles_parsed.append(style_dict)
    finally:
        if doc is not None:
            doc.close()
        fitz.TOOLS.store_shrink(100)

    full_count = sum(1 for s in styles_parsed if s["spec_status"] == "complete")
    sketch_count = sum(1 for s in styles_parsed if s["spec_status"] == "sketch_only")
    if sketch_count > 0:
        all_warnings.append(
            {
                "severity": "medium",
                "title": f"{sketch_count} of {len(styles_parsed)} Styles Are Sketch-Only Previews (BOM Pending)",
                "clause": f"Styles {', '.join(s['style_code'] for s in styles_parsed if s['spec_status'] == 'sketch_only')[:120]} only include Page 1 sketches without BOM or construction details; their initial steps are marked A/W Details.",
            }
        )
    if has_prod_notes_image and not vision_data:
        all_warnings.append(
            {
                "severity": "high",
                "title": "Image-Only Production Notes Detected (Page 8)",
                "clause": "Golden Touch embeds Lab Testing (BV/SGS/Intertek), Lead/Pull tests, and Hangtag/Label rules as raster images. Configure GEMINI_API_KEY for automatic Vision extraction.",
            }
        )

    po_ref = f"TP-{styles_parsed[0]['style_code']}-{styles_parsed[-1]['style_code']}" if len(styles_parsed) > 1 else (styles_parsed[0]["style_code"] if styles_parsed else filename.rsplit(".", 1)[0])

    return {
        "document_type": "tech_pack",
        "is_rfq": False,
        "order_phase": f"Tech Pack Bundle ({full_count} Full + {sketch_count} Sketch-Only)" if sketch_count else f"Tech Pack ({len(styles_parsed)} styles)",
        "buyer_name": buyer_name,
        "brand_name": brand_ref or "Little Lass Baby",
        "po_number": po_ref,
        "revision_number": "00",
        "order_date": _parse_date_dmy(re.search(r"Modify Date:\s*([^\n]+)", full_text).group(1)) if re.search(r"Modify Date:\s*([^\n]+)", full_text) else None,
        "earliest_shipment_date": None,
        "latest_shipment_date": None,
        "currency": "USD",
        "payment_terms": "Tech Pack Only — Official PO Pending",
        "agent_name": "",
        "port_of_loading": "",
        "forwarder": "",
        "style_code": styles_parsed[0]["style_code"] if styles_parsed else "",
        "style_name": f"{brand_ref or buyer_name} — {len(styles_parsed)} Styles ({full_count} Full, {sketch_count} Sketch)" if len(styles_parsed) > 1 else (styles_parsed[0]["style_name"] if styles_parsed else filename),
        "season": season_global,
        "hs_code": "",
        "fabric_description": styles_parsed[0]["fabric_description"] if styles_parsed else "",
        "colors": [],
        "sizes": all_sizes,
        "total_pieces": 0,
        "total_value": 0.0,
        "styles": styles_parsed,
        "sub_pos": [],
        "sample_deadlines": {
            "po_received": None,
            "fit_sample": None,
            "strike_off": None,
            "lab_dip": None,
            "trims_labels": None,
            "yarn_buy": None,
            "knitting_complete": None,
            "dyeing_complete": None,
            "fabric_inhouse": None,
            "pp_sample": None,
            "ship_sample": None,
            "testing_sample": None,
        },
        "triggered_optional_checkpoints": list(all_triggered.values()),
        "testing_requirements": (vision_data.get("testing_requirements", "") if vision_data else "See Page 8 Production Notes (approved labs BV/SGS/Intertek, lead & 15 lb pull tests)."),
        "packing_and_label_notes": (vision_data.get("packing_and_label_notes", "") if vision_data else "See Page 8 Label/Hangtag Info (3PK hanger & accessory header card)."),
        "size_spec_chart": [],
        "penalty_warnings": all_warnings,
        "visual_pages_detected": visual_pages,
        "vision_enrichment_status": "completed" if vision_data else ("ready_needs_api_key" if visual_pages else "not_needed"),
        "vision_model_used": (vision_data or {}).get("model_used", ""),
        "extraction_engine": "deterministic_waveplm_multistyle_v1",
        "confidence": 0.96,
    }


# ---------------------------------------------------------------------------
# Parser 4: LPP / Sinsay Tech Pack
# ---------------------------------------------------------------------------

def _extract_lpp_pack_thumbnails(
    doc: fitz.Document,
    piece_count: int,
    split_axis: str = "horizontal",
) -> List[Optional[bytes]]:
    """
    Crops individual studio-framed garment thumbnails from Page 1's full-color LPP/Sinsay pack illustration:
    - Always selects the leftmost color illustration (`img0`), ignoring the right-side B&W tech sketch (`img1`).
    - For horizontal 2-Packs (e.g. 176LH, 176OJ, 175LH): strips top title ('176LH / 2-pack') & bottom shade codes
      ('12x / 08x') via vertical row-density segmentation, then splits cleanly along the cleanest seam near center.
    - For vertical 2-Piece Sets (e.g. 421KY Top + Bottom Shorts): skips top header banner and isolates the 2
      tallest vertical garment segments cleanly.
    """
    if piece_count < 1 or len(doc) == 0:
        return []
    try:
        page = doc[0]
        pw, ph = page.rect.width, page.rect.height
        rot_m = page.rotation_matrix
        cands: List[Tuple[float, fitz.Rect]] = []
        for info in page.get_image_info(xrefs=True):
            w, h = info.get("width", 0), info.get("height", 0)
            if w < 120 or h < 120 or max(w / max(h, 1), h / max(w, 1)) > 2.4:
                continue
            raw_bbox = fitz.Rect(info.get("bbox", [0, 0, 0, 0]))
            disp = raw_bbox * rot_m if page.rotation else raw_bbox
            if disp.y1 < 65 or (disp.x1 - disp.x0) < 60 or (disp.y1 - disp.y0) < 60:
                continue
            cands.append((disp.x0, fitz.Rect(max(0, disp.x0), max(0, disp.y0), min(pw, disp.x1), min(ph, disp.y1))))
        if not cands:
            return [None] * piece_count
        cands.sort(key=lambda t: t[0])
        pix = page.get_pixmap(clip=cands[0][1], dpi=160)
        raw_png = pix.tobytes("png")
        pix = None

        if piece_count == 1:
            return [_frame_garment_studio_png(raw_png)]

        im = Image.open(io.BytesIO(raw_png)).convert("RGB")
        try:
            W, H = im.size
            gray = im.convert("L")
            px = gray.load()
            # Compute non-white pixel count per row
            row_counts = [0] * H
            for y in range(H):
                cnt = 0
                for x in range(0, W, 2):
                    if px[x, y] < 245:
                        cnt += 1
                row_counts[y] = cnt

            # Segment vertical bands separated by >= 6 pure-white rows
            v_bands: List[Tuple[int, int]] = []
            in_b = False
            b_start = 0
            gap = 0
            for y in range(H):
                if row_counts[y] >= 3:
                    if not in_b:
                        in_b = True
                        b_start = y
                    gap = 0
                else:
                    if in_b:
                        gap += 1
                        if gap >= 6:
                            v_bands.append((b_start, y - gap))
                            in_b = False
            if in_b:
                v_bands.append((b_start, H - 1))

            out_bytes: List[Optional[bytes]] = []
            if split_axis == "vertical":
                # Filter out small header banners / caption text (< 14% of image height)
                garment_bands = [(y0, y1) for (y0, y1) in v_bands if (y1 - y0) >= int(H * 0.14)]
                if len(garment_bands) >= piece_count:
                    # Pick top N tallest garment bands in top-to-bottom order
                    top_n = sorted(
                        sorted(garment_bands, key=lambda b: (b[1] - b[0]), reverse=True)[:piece_count],
                        key=lambda b: b[0],
                    )
                    for y0, y1 in top_n:
                        pad = 6
                        crop = im.crop((0, max(0, y0 - pad), W, min(H, y1 + pad)))
                        buf = io.BytesIO()
                        crop.save(buf, format="PNG")
                        out_bytes.append(_frame_garment_studio_png(buf.getvalue()))
                    return out_bytes
                # Fallback equal vertical split of main body
                y_start = int(H * 0.18)
                y_end = int(H * 0.92)
                step = max(1, (y_end - y_start) // piece_count)
                for i in range(piece_count):
                    crop = im.crop((0, y_start + i * step, W, min(H, y_start + (i + 1) * step)))
                    buf = io.BytesIO()
                    crop.save(buf, format="PNG")
                    out_bytes.append(_frame_garment_studio_png(buf.getvalue()))
                return out_bytes

            # Horizontal 2-Pack split: pick the tallest vertical band (= the garments, skipping title & bottom labels!)
            if v_bands:
                gy0, gy1 = max(v_bands, key=lambda b: b[1] - b[0])
            else:
                gy0, gy1 = int(H * 0.18), int(H * 0.86)

            # Trim sparse top/bottom label rows (e.g. '2-pack' or 'rib' sitting within 2-5px of garments!)
            max_row_density = max(row_counts[gy0 : gy1 + 1] or [1])
            min_body_density = max(6, int(max_row_density * 0.28))
            while gy0 < gy1 - 20 and row_counts[gy0] < min_body_density:
                gy0 += 1
            while gy1 > gy0 + 20 and row_counts[gy1] < min_body_density:
                gy1 -= 1

            # Find tight horizontal extent within the garment vertical band
            col_counts = [0] * W
            for x in range(W):
                cnt = 0
                for y in range(gy0, gy1 + 1, 2):
                    if px[x, y] < 245:
                        cnt += 1
                col_counts[x] = cnt
            non_empty_cols = [x for x in range(W) if col_counts[x] >= 2]
            gx0 = non_empty_cols[0] if non_empty_cols else 0
            gx1 = non_empty_cols[-1] if non_empty_cols else (W - 1)
            gw = max(1, gx1 - gx0)

            # Find cleanest low-density vertical cut(s) tightly centered near 1/N boundary (47%-53%)
            cuts = [gx0]
            for i in range(1, piece_count):
                approx = gx0 + int(round(gw * i / piece_count))
                lo = max(gx0 + 10, approx - int(gw * 0.035))
                hi = min(gx1 - 10, approx + int(gw * 0.035))
                best_x = min(range(lo, hi + 1), key=lambda cx: col_counts[cx]) if hi > lo else approx
                cuts.append(best_x)
            cuts.append(gx1)

            pad = 4
            for i in range(piece_count):
                # Never pad across an interior cut seam so adjacent garments don't bleed in!
                cx0 = max(0, cuts[i] - (pad if i == 0 else 0))
                cx1 = min(W, cuts[i + 1] + (pad if i == piece_count - 1 else 0))
                crop = im.crop((cx0, max(0, gy0 - pad), cx1, min(H, gy1 + pad)))
                buf = io.BytesIO()
                crop.save(buf, format="PNG")
                out_bytes.append(_frame_garment_studio_png(buf.getvalue()))
            return out_bytes
        finally:
            im.close()
    except Exception:
        return [None] * piece_count


def _humanize_lpp_subclass(subclass: str) -> str:
    raw = (subclass or "").strip()
    if not raw:
        return ""
    mapping = {
        "baby_bodysuits_l_s": "Baby Bodysuits L/S",
        "baby_bodysuits_s_s": "Baby Bodysuits S/S",
        "baby_leggins": "Baby Leggings",
        "baby_leggings": "Baby Leggings",
        "m_pyjamas": "Men's Pyjamas",
        "k_bodysuits": "Kids Bodysuits",
        "k_t-shirts": "Kids T-Shirts",
        "k_shorts": "Kids Shorts",
        "m_t-shirts": "Men's T-Shirts",
        "m_shorts": "Men's Shorts",
        "l_pyjamas": "Ladies Pyjamas",
    }
    low = raw.lower()
    if low in mapping:
        return mapping[low]
    cleaned = re.sub(r"^[mklb]_", "", low)
    cleaned = cleaned.replace("_l_s", " L/S").replace("_s_s", " S/S").replace("_", " ").strip()
    return cleaned.title()


def parse_lpp_sinsay_tech_pack(
    page_texts: List[str],
    pdf_bytes: bytes,
    filename: str,
    use_gemini: bool = True,
) -> Dict[str, Any]:
    norm_pages = [normalize_pdf_text(p) for p in page_texts]
    full_text = "\n".join(norm_pages)
    full_l = full_text.lower()
    p0 = norm_pages[0] if norm_pages else ""

    # Header fields from Page 1
    seas_m = re.search(r"\b((?:SS|AW|FW)\s*20\d{2})\b", p0)
    season = seas_m.group(1).strip() if seas_m else ""

    title_m = re.search(r"(?:SS|AW|FW)\s*20\d{2}\s*\n\s*([A-Z0-9]{4,8}\s+[^\n]+)", p0)
    full_title = title_m.group(1).strip() if title_m else filename.rsplit(".", 1)[0]
    style_code = full_title.split()[0] if full_title else ""

    def _kv(label: str) -> str:
        # Supports both stacked ('Dept\nmen's acc') and inline ('Selected Sizes S, M, L, XL, 2XL') formats
        m = re.search(rf"^{re.escape(label)}(?:\s*\n\s*|\s+)([^\n]+)", p0, re.M | re.I)
        if m:
            val = m.group(1).strip()
            if val.lower() not in ("shape", "class", "subclass", "intake", "line", "color version", "selected sizes", "dept", "collection", "composition"):
                return val
        return ""

    dept = _kv("Dept")
    collection = _kv("Collection")
    composition = _kv("Composition")
    garment_class = _kv("Class")
    line_name = _kv("Line")
    color_version = _kv("Color Version")
    subclass = _kv("Subclass")
    intake = _kv("Intake")
    sizes_raw = _kv("Selected Sizes")
    sizes = [s.strip() for s in sizes_raw.split(",") if s.strip()]

    # Requested sample size from Measurement Specification page ("Requested Samples: 68" or "L")
    req_samp_m = re.search(r"Requested\s+Samples\s*:\s*([^\n]+)", full_text, re.I)
    sample_size = req_samp_m.group(1).strip() if req_samp_m else ""

    # Printed date
    printed_m = re.search(r"Printed:\s*(\d{4}-\d{2}-\d{2})", full_text)
    doc_date = printed_m.group(1) if printed_m else None

    # Dynamic Licensor detection (Disney, Universal, Warner, Marvel, Peanuts, or generic Polish 'licencja')
    licensor = ""
    license_name = ""
    has_license_signal = (
        any(k in collection.lower() for k in ("licence", "license", "licencja"))
        or "licencja" in full_l
        or "licencyjny" in full_l
        or bool(re.search(r"\b(?:HG|SP|LB)-LC\d+", full_text))
    )
    if has_license_signal:
        license_name = collection if any(k in collection.lower() for k in ("licence", "license", "licencja")) else "Licensed Style (LPP)"
        if " dy " in f" {collection.lower()} " or "disney" in full_l or "winnie" in full_l or "dalmatian" in full_l or "mickey" in full_l:
            licensor = "Disney"
        elif "universal" in full_l or "lebowski" in full_l or "minions" in full_l or "jurassic" in full_l:
            licensor = "Universal Studios"
        elif "warner" in full_l or "looney" in full_l or "batman" in full_l or "harry potter" in full_l:
            licensor = "Warner Bros."
        elif "marvel" in full_l or "spider" in full_l or "avengers" in full_l:
            licensor = "Marvel"
        elif "peanuts" in full_l or "snoopy" in full_l:
            licensor = "Peanuts"
        elif "sanrio" in full_l or "hello kitty" in full_l:
            licensor = "Sanrio"
        else:
            licensor = "Licensed (Verify Artwork)"

    # Parse BOM (Fabrics + Trimmings), ALL distinct Metric MS Measurement Spec tables, & Comment for Supplier pages
    components: List[Dict[str, Any]] = []
    bom_fabric_records: List[Dict[str, Any]] = []
    trims_bom: List[Dict[str, str]] = []
    size_spec_chart: List[Dict[str, Any]] = []
    seen_spec_charts: List[str] = []
    seen_spec_row_keys: set[Tuple[str, str]] = set()
    colorways_lab_dip: List[Dict[str, str]] = []
    colorways_strike_off: List[Dict[str, str]] = []
    colors_display: List[str] = []
    seen_color_keys: set[Tuple[str, str]] = set()
    supplier_comments: List[str] = []
    seen_supplier_comments: set[str] = set()
    pack_thumbs: List[Optional[bytes]] = []
    detected_pack_split_axis: str = "horizontal"

    def _add_colorway(tag: str, pcode: str, fab_str: str) -> None:
        clean_tag = re.sub(r"\s+", " ", (tag or "Main")).strip(" ,;:-") or "Main"
        clean_pcode = re.sub(r"\s*-\s*", "-", (pcode or "").upper())
        clean_pcode = re.sub(r"\s+", " ", clean_pcode).strip()
        k = (clean_tag.lower(), clean_pcode.lower())
        if k in seen_color_keys:
            return
        seen_color_keys.add(k)
        colorways_lab_dip.append({"color_name": clean_tag, "pantone_code": clean_pcode, "notes": fab_str})
        colorways_strike_off.append({"color_name": clean_tag, "pantone_code": clean_pcode, "notes": f"Print/AOP on {clean_tag}"})
        colors_display.append(f"{clean_tag} ({clean_pcode})" if clean_pcode else clean_tag)

    visual_pages: List[Dict[str, Any]] = []
    if pdf_bytes and b"%PDF-" in pdf_bytes[:1024]:
        doc = None
        try:
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
            for p_idx, page in enumerate(doc):
                pt = norm_pages[p_idx] if p_idx < len(norm_pages) else normalize_pdf_text(page.get_text("text"))

                # Comment for Supplier pages (e.g. 175LH p.18 / p.20)
                if "Comment for Supplier" in pt:
                    for ln in pt.splitlines():
                        cln = ln.strip()
                        if not cln or cln.lower() == "comment for supplier":
                            continue
                        if len(cln) >= 28 and any(
                            w in cln.lower() for w in ("please ", "pattern", "documentation", "measurement", "neckline", "fasten", "stitch", "fabric", "warning", "note")
                        ):
                            norm_c = re.sub(r"\s+", " ", cln).strip()
                            norm_l = norm_c.lower()
                            if not any(norm_l in existing or existing in norm_l for existing in seen_supplier_comments):
                                seen_supplier_comments.add(norm_l)
                                supplier_comments.append(norm_c)

                # BOM Page (Fabrics + Trimmings)
                if "BOM:" in pt and "Fabrics" in pt:
                    body_clip = fitz.Rect(0, 120, page.rect.width, page.rect.height - 15)
                    ext = _extract_grid_table_fast(page, clip=body_clip)
                    if ext and len(ext) >= 3:
                        mode = ""
                        headers: List[str] = []
                        spans: List[Tuple[int, int, str]] = []
                        for row in ext:
                            cells = [_clean_cell(c) for c in row]
                            non_empty = [c for c in cells if c]
                            if not non_empty:
                                continue
                            first = non_empty[0].lower()
                            joined_row_l = " ".join(non_empty).lower()
                            if first == "fabrics":
                                mode = "fabrics_hdr"
                                continue
                            if first == "trimmings":
                                mode = "trims_hdr"
                                continue
                            if "additional" in first and "comments" in joined_row_l:
                                mode = ""
                                continue
                            if mode == "fabrics_hdr" and "fabric type" in first:
                                headers = [c.lower() for c in cells]
                                spans = _header_col_spans(headers)
                                mode = "fabrics"
                                continue
                            if mode == "trims_hdr" and "category" in first:
                                headers = [c.lower() for c in cells]
                                spans = _header_col_spans(headers)
                                mode = "trims"
                                continue

                            if mode == "fabrics" and non_empty:
                                ftype = _get_span_cell(cells, spans, "fabric type")
                                fcode = _get_span_cell(cells, spans, "code")
                                fdesc = _get_span_cell(cells, spans, "description")
                                fcomp = _get_span_cell(cells, spans, "composition")
                                fnotes = _get_span_cell(cells, spans, "notes")
                                fconst = _get_span_cell(cells, spans, "construction")
                                ffin = _get_span_cell(cells, spans, "finishing")
                                fswatch = _get_span_cell(cells, spans, "swatch reason")
                                fcol = _get_span_cell(cells, spans, color_version.lower()) if color_version else ""
                                # LPP PDFs often split 'Pantone 13-0003' and 'tcx' across Swatch Reason + Color Version columns!
                                if fswatch and fswatch.lower() in ("tcx", "tpg", "tpx", "c") and fcol and fswatch.lower() not in fcol.lower():
                                    fcol = f"{fcol} {fswatch}".strip()
                                elif not fcol:
                                    # Fallback to rightmost color/Pantone cell(s)
                                    tail_color_parts = [c for c in non_empty[-2:] if any(k in c.lower() for k in ("tcx", "tpg", "pantone", "dtm", "black", "white", "navy", "grey", "beige", "blue", "pink", "green"))]
                                    fcol = " ".join(tail_color_parts)
                                # Normalize 'tcx Pantone 13-0003' -> 'Pantone 13-0003 TCX'
                                fcol = re.sub(r"\b(tcx|tpg|tpx)\s+(pantone\s+\d{2}\s*-\s*\d{4})\b", r"\2 \1", fcol, flags=re.I)
                                fab_str = " · ".join(x for x in [fcode, fdesc, fcomp, fconst, ffin] if x)
                                comp_obj = {
                                    "component_name": f"{ftype} ({fnotes})" if fnotes else ftype,
                                    "fabric": fab_str,
                                    "color_spec": fcol,
                                }
                                components.append(comp_obj)
                                row_colorways: List[Tuple[str, str]] = []
                                # Extract ALL Pantone codes in cell (e.g., '12x, 12-0806 tcx y/d stripes 01x, 11-0601 tcx')
                                p_matches = list(re.finditer(r"(\d{2}\s*-\s*\d{4}\s*(?:TCX|TPG|TPX))", fcol, re.I))
                                if p_matches:
                                    for mi, pm in enumerate(p_matches):
                                        prev_end = p_matches[mi - 1].end() if mi > 0 else 0
                                        prefix = fcol[prev_end : pm.start()]
                                        code_tag_m = re.search(r"\b(\d{2}[xX])\b", prefix)
                                        if code_tag_m:
                                            tag = code_tag_m.group(1).lower()
                                            if "stripe" in prefix.lower():
                                                tag = f"{tag} stripes"
                                        elif fnotes:
                                            tag = fnotes
                                        else:
                                            tag = ftype
                                        _add_colorway(tag, pm.group(1), fab_str)
                                        row_colorways.append((tag, re.sub(r"\s+", " ", re.sub(r"\s*-\s*", "-", pm.group(1).upper())).strip()))
                                else:
                                    # Capture solid non-Pantone shades (e.g. 'Black' on 421KY bottom shorts)
                                    fcol_clean = fcol.strip()
                                    if fcol_clean and fcol_clean.lower() not in ("dtm", "x", "+", "no", "yes") and len(fcol_clean) <= 40:
                                        solid_tag = f"{fnotes}: {fcol_clean}" if fnotes else fcol_clean
                                        _add_colorway(solid_tag, "", fab_str)
                                        row_colorways.append((solid_tag, ""))
                                bom_fabric_records.append(
                                    {
                                        "ftype": ftype,
                                        "fcode": fcode,
                                        "fdesc": fdesc,
                                        "fnotes": fnotes,
                                        "fcol": fcol,
                                        "fab_str": fab_str,
                                        "comp_obj": comp_obj,
                                        "colorways": row_colorways,
                                    }
                                )

                            elif mode == "trims" and non_empty:
                                cat = _get_span_cell(cells, spans, "category")
                                tid = _get_span_cell(cells, spans, "trimming id")
                                tdesc = _get_span_cell(cells, spans, "description")
                                qty = _get_span_cell(cells, spans, "quantity")
                                tnotes = _get_span_cell(cells, spans, "notes")
                                ver = _get_span_cell(cells, spans, "version")
                                opt_col = _get_span_cell(cells, spans, color_version.lower()) if color_version else ""
                                if not cat or "additional" in cat.lower():
                                    continue
                                # Keep only genuine trim codes (e.g. HG-SI1663, SP-LC1477, LB-NC213, IS-SI535G, LAP-SI1) in `code`
                                code_pat = re.compile(r"^[A-Z]{2,4}\s*-\s*[A-Z0-9]+(?:\s*\d+)?$")
                                raw_code_cand = (tid or "").strip()
                                raw_desc_cand = (tdesc or "").strip()
                                if code_pat.match(raw_code_cand):
                                    clean_code = raw_code_cand
                                    clean_desc = raw_desc_cand if (raw_desc_cand and raw_desc_cand != clean_code) else clean_code
                                elif code_pat.match(raw_desc_cand):
                                    clean_code = raw_desc_cand
                                    clean_desc = raw_desc_cand
                                else:
                                    clean_code = ""
                                    desc_parts = [p for p in (tid, tdesc) if p]
                                    clean_desc = " ".join(dict.fromkeys(desc_parts)) or cat
                                trims_bom.append(
                                    {
                                        "code": clean_code,
                                        "category": cat,
                                        "description": clean_desc,
                                        "position": tnotes,
                                        "notes": " · ".join(x for x in [f"Qty {qty}" if qty else "", ver, opt_col] if x),
                                    }
                                )

                # Measurement Specification Pages — capture EVERY distinct Metric MS chart (e.g. Top + Shorts, Rib + S/J)
                # while skipping duplicate '(no tolerance)', 'Grade Rules', '3 files + chart', and image-only pages!
                elif (
                    "Measurement Specification" in pt
                    and "Metric MS" in pt
                    and "(no tolerance)" not in pt.lower()
                    and "grade rules" not in pt.lower()
                    and "3 files + chart" not in pt.lower()
                    and "files (1 image per page)" not in pt.lower()
                ):
                    chart_m = re.search(r"Metric\s+MS\s*:\s*([^\n]+)", pt, re.I)
                    chart_title = re.sub(r"\s+", " ", chart_m.group(1)).strip() if chart_m else f"Spec Table p.{p_idx + 1}"
                    body_clip = fitz.Rect(0, 120, page.rect.width, page.rect.height - 15)
                    ext = _extract_grid_table_fast(page, clip=body_clip)
                    if ext and len(ext) >= 3:
                        hrow = [_clean_cell(c) for c in ext[0]]
                        spans = _header_col_spans(hrow)
                        if spans and spans[0][2] == "pom":
                            added_any = False
                            for row in ext[1:]:
                                pom = _get_span_cell(row, spans, "pom")
                                desc = _get_span_cell(row, spans, "description")
                                if not pom or not desc:
                                    continue
                                rkey = (chart_title.lower(), pom.lower())
                                if rkey in seen_spec_row_keys:
                                    continue
                                seen_spec_row_keys.add(rkey)
                                tp_v = _get_span_cell(row, spans, "+tol")
                                tm_v = _get_span_cell(row, spans, "-tol")
                                item: Dict[str, Any] = {
                                    "chart_name": chart_title,
                                    "code": pom,
                                    "measurement": desc,
                                    "tolerance": f"+{tp_v}/{tm_v}" if (tp_v or tm_v) else "",
                                }
                                for s_i, e_i, hval in spans[4:]:
                                    lbl = hrow[s_i]
                                    val = " ".join(_clean_cell(row[c]) for c in range(s_i, min(e_i, len(row))) if _clean_cell(row[c]))
                                    if lbl and val:
                                        item[lbl] = val
                                size_spec_chart.append(item)
                                added_any = True
                            if added_any and chart_title not in seen_spec_charts:
                                seen_spec_charts.append(chart_title)

            visual_pages = detect_visual_pages_needing_vision(pdf_bytes, norm_pages, doc=doc)
            # Determine if this LPP Tech Pack contains 2+ separate garment pieces (2-Pack or 2-Piece Top+Bottom set)
            # and pre-crop individual studio-framed garment thumbnails from Page 1's color illustration!
            trim_part_words = {"necktape", "neckline", "collar", "cuff", "binding", "waistband", "leg opening", "pocket", "placket", "hood", "lining"}
            body_recs_preview = [
                r
                for r in bom_fabric_records
                if r["ftype"].lower() == "main fabric" and r["fnotes"].lower().strip() not in trim_part_words
            ]
            if len(body_recs_preview) >= 2:
                notes_set = {r["fnotes"].lower().strip() for r in body_recs_preview}
                detected_pack_split_axis = "vertical" if ("top" in notes_set and "bottom" in notes_set) else "horizontal"
                pack_thumbs = _extract_lpp_pack_thumbnails(doc, len(body_recs_preview), split_axis=detected_pack_split_axis)
            else:
                pack_thumbs = _extract_lpp_pack_thumbnails(doc, 1, split_axis="horizontal")
        except Exception:
            pass
        finally:
            if doc is not None:
                doc.close()
            fitz.TOOLS.store_shrink(100)

    # Dynamic Compliance & Construction Checklist (ZERO hardcoded bodysuit/Disney leakage!)
    compliance_checklist: List[Dict[str, str]] = []
    has_snaps = any("snap" in f"{t.get('category', '')} {t.get('description', '')}".lower() for t in trims_bom)
    if "interlining inside" in full_l and has_snaps:
        compliance_checklist.append(
            {
                "code": "SNAP-INTERLINING",
                "title": "Shoulder Snap Fastening — Interlining Inside Required",
                "detail": "Enamel metal snap buttons require interlining reinforcement inside placket (infant pull-test safety).",
                "severity": "critical",
            }
        )
    elif has_snaps and ("baby" in f"{subclass} {line_name}".lower() or "newborn" in line_name.lower()):
        compliance_checklist.append(
            {
                "code": "BABY-SNAPS",
                "title": "Infant Metal Snap Buttons — Pull-Test & Nickel/Lead Compliance",
                "detail": "Metal snap buttons on newborn/baby wear require pull-test & heavy-metal safety compliance.",
                "severity": "high",
            }
        )
    if "shoulder slant" in full_l:
        compliance_checklist.append(
            {
                "code": "CONSTR-SLANT",
                "title": "Shoulder Slant · Binding & Double Stitching Construction",
                "detail": "Follow LPP/Sinsay construction callouts (neckline binding, shoulder slant & double stitching).",
                "severity": "medium",
            }
        )
    if any("3d" in f"{t.get('category', '')} {t.get('position', '')}".lower() for t in trims_bom):
        compliance_checklist.append(
            {
                "code": "BABY-3D-EARS",
                "title": "3D Garment Elements — Attachment Pull-Test Check",
                "detail": "3D shell-fabric ears/elements on baby garments must pass seam & attachment strength tests.",
                "severity": "high",
            }
        )
    if licensor:
        lic_codes = [t["code"] for t in trims_bom if t.get("code") and "-LC" in t["code"].upper()]
        lic_codes_note = f" ({', '.join(lic_codes)})" if lic_codes else ""
        compliance_checklist.append(
            {
                "code": f"LICENSE-{re.sub(r'[^A-Z0-9]', '', licensor.upper())[:10] or 'BRAND'}",
                "title": f"{licensor} License Branding & Artwork Approval",
                "detail": f"Collection {collection or style_code} — licensed branding & trims{lic_codes_note} require licensor approval prior to bulk.",
                "severity": "high",
            }
        )

    vision_data = enrich_visual_pages_with_gemini(pdf_bytes, visual_pages, "LPP Sinsay Tech Pack") if (use_gemini and visual_pages) else None
    if vision_data:
        if vision_data.get("licensor") and (not licensor or licensor.startswith("Licensed")):
            licensor = vision_data["licensor"]
        if vision_data.get("compliance_rules"):
            compliance_checklist.extend(vision_data["compliance_rules"])

    fabric_summary = " + ".join(_dedupe_list([c["fabric"] for c in components if c.get("fabric")])) or composition
    trim_codes_list = [t["code"] for t in trims_bom if t.get("code")]
    trim_codes_str = ", ".join(dict.fromkeys(trim_codes_list))

    # Build dynamic label note directly from actual BOM label/size-print rows
    label_rows = [
        f"{t['category']} {t['code'] or t['description']}".strip()
        for t in trims_bom
        if any(k in (t.get("category") or "").lower() for k in ("label", "size print", "wcl"))
    ]
    main_label_note = ", ".join(dict.fromkeys(label_rows))[:120] if label_rows else "Verify main/care labels from BOM"

    charts_note = (
        f"{len(size_spec_chart)} POMs across {len(seen_spec_charts)} spec tables ({', '.join(seen_spec_charts)})"
        if len(seen_spec_charts) > 1
        else f"{len(size_spec_chart)}-row measurement chart"
    )
    penalty_warnings: List[Dict[str, str]] = [
        {
            "severity": "medium",
            "title": "Standalone LPP / Sinsay Tech Pack (Commercial PO Pending)",
            "clause": f"Extracted specs, BOM ({len(trims_bom)} trims), and {charts_note} (Requested Sample Size: {sample_size or 'TBD'}). Quantities, prices, and shipment dates will merge when LPP PO arrives.",
        }
    ]
    for sc in supplier_comments[:2]:
        penalty_warnings.append(
            {
                "severity": "medium",
                "title": "Buyer Comment for Supplier",
                "clause": sc,
            }
        )
    if visual_pages and not vision_data:
        penalty_warnings.append(
            {
                "severity": "medium",
                "title": f"{len(visual_pages)} Visual Artwork / Trim Sheets Detected",
                "clause": f"Pages {', '.join(str(v['page_number']) for v in visual_pages[:8])} hold print dimensions, Pantone print shades, and hangtag/sticker artwork as images. Run Gemini Vision OCR or open the attached Tech Pack.",
            }
        )

    inputs_readiness = {
        "po": {"status": "pending", "note": "LPP/Sinsay Tech Pack only — Official LPP PO pending"},
        "pdm": {"status": "recd", "note": f"LPP Tech Pack {style_code} ({len(norm_pages)} pp · {intake or season})"},
        "artwork": {"status": "recd", "note": "Print & artwork sheets inside Tech Pack (request .AI vector files if needed)"},
        "layout": {"status": "recd" if trim_codes_list else "pending", "note": f"Trim/Hangtag sheets: {trim_codes_str[:80]}" if trim_codes_list else "Packaging layout pending"},
        "main_label": {"status": "recd" if label_rows else "pending", "note": main_label_note},
        "trims_details": {"status": "recd", "note": f"{len(trims_bom)} trims ({trim_codes_str[:80]})" if trim_codes_str else f"{len(trims_bom)} trim items"},
    }

    triggered_opt: List[Dict[str, str]] = []
    if licensor:
        triggered_opt.append(
            {
                "key": "nominated_lab_docs",
                "label": "Compliance & Lab Docs",
                "reason": f"{licensor} licensed garment ({line_name or subclass or 'LPP'}, sizes {', '.join(sizes)}) — compliance & license testing required.",
            }
        )
    if any(k in full_l for k in ("print", "aop", "pr-lc", "screenprint", "waterprint")):
        triggered_opt.append(
            {
                "key": "artwork_cad",
                "label": "Artwork CAD",
                "reason": f"Print/AOP artwork detected on {style_code} — CAD placement & grading sign-off before Strike-Off.",
            }
        )

    # Human-readable English style title so Polish headers like 'SZORTY CH SI' on a bodysuit/leggings never confuse staff
    eng_sub = _humanize_lpp_subclass(subclass)
    if eng_sub and eng_sub.lower() not in full_title.lower():
        display_style_name = f"{full_title} — {eng_sub}" + (f" ({line_name})" if line_name else "")
    else:
        display_style_name = f"{full_title} ({line_name or garment_class})" if (line_name or garment_class) else full_title

    # Dynamic testing summary
    test_parts: List[str] = []
    if line_name or sizes:
        test_parts.append(f"{line_name or eng_sub or 'LPP'} (sizes {', '.join(sizes)})")
    if has_snaps:
        test_parts.append("snap button pull-test & interlining")
    if licensor:
        test_parts.append(f"{licensor} license compliance testing")
    else:
        test_parts.append("LPP quality & safety testing")
    dynamic_testing_req = " · ".join(test_parts)

    # Split 2-Pack / Multi-Garment LPP Tech Packs (e.g. 176LH 12x + 08x, 176OJ 02x + 01x, 175LH 12x + 08x,
    # 421KY Top + Bottom) into distinct tracked Style entries, each with its own cropped garment thumbnail,
    # own fabric, own Pantone colorways, own trims, and matching measurement spec chart!
    trim_part_words = {"necktape", "neckline", "collar", "cuff", "binding", "waistband", "leg opening", "pocket", "placket", "hood", "lining"}
    body_recs = [
        r
        for r in bom_fabric_records
        if r["ftype"].lower() == "main fabric" and r["fnotes"].lower().strip() not in trim_part_words
    ]
    shared_secondary_comps = [
        r["comp_obj"]
        for r in bom_fabric_records
        if r not in body_recs and r["fnotes"].lower().strip() not in ("necktape", "neckline")
    ]
    top_trim_comps = [
        r["comp_obj"]
        for r in bom_fabric_records
        if r not in body_recs and r["fnotes"].lower().strip() in ("necktape", "neckline")
    ]

    styles_out: List[Dict[str, Any]] = []
    if len(body_recs) >= 2:
        notes_set = {r["fnotes"].lower().strip() for r in body_recs}
        is_top_bottom_set = "top" in notes_set and "bottom" in notes_set
        pack_label_noun = f"{len(body_recs)}-Piece Set" if is_top_bottom_set else f"{len(body_recs)}-Pack"

        # Identify all piece shade codes across body records (e.g. {'12x', '08x'} or {'02x', '01x'})
        all_piece_codes: List[str] = []
        for idx_r, br in enumerate(body_recs):
            if is_top_bottom_set:
                pc = "TOP" if br["fnotes"].lower().strip() == "top" else ("BTM" if br["fnotes"].lower().strip() == "bottom" else f"P{idx_r + 1}")
            else:
                cm_p = re.search(r"\b(\d{2}[xX])\b", br["fcol"])
                pc = cm_p.group(1).upper() if cm_p else f"P{idx_r + 1}"
            all_piece_codes.append(pc)
        all_piece_codes_lower = {c.lower() for c in all_piece_codes}

        for idx_r, br in enumerate(body_recs):
            pc = all_piece_codes[idx_r]
            pc_l = pc.lower()
            other_codes = all_piece_codes_lower - {pc_l}

            # Filter trims: include shared trims + trims explicitly tagged for THIS piece (exclude trims solely for sibling piece!)
            piece_trims: List[Dict[str, str]] = []
            piece_art_tags: List[str] = []
            for t in trims_bom:
                t_blob = f"{t.get('category', '')} {t.get('description', '')} {t.get('position', '')} {t.get('notes', '')}".lower()
                mentions_self = (pc_l in t_blob) if not is_top_bottom_set else (
                    ("top" in t_blob if pc == "TOP" else "bottom" in t_blob)
                )
                mentions_other = (
                    any(oc in t_blob for oc in other_codes)
                    if not is_top_bottom_set
                    else (("bottom" in t_blob and "top" not in t_blob) if pc == "TOP" else ("top" in t_blob and "bottom" not in t_blob))
                )
                if mentions_other and not mentions_self:
                    continue
                piece_trims.append(t)
                if mentions_self:
                    cat_l = (t.get("category") or "").lower()
                    if "pattern" in cat_l:
                        piece_art_tags.append("AOP")
                    elif "print" in cat_l:
                        piece_art_tags.append("Placement Print")
                    elif "3d" in cat_l:
                        piece_art_tags.append("3D Ears")

            if "stripe" in br["fcol"].lower() and "Stripes" not in piece_art_tags:
                piece_art_tags.insert(0, "Y/D Stripes")

            # Filter measurement spec charts matching this garment piece
            fab_blob_l = f"{br['fcode']} {br['fdesc']} {br['fnotes']}".lower()
            piece_spec_rows: List[Dict[str, Any]] = []
            if len(seen_spec_charts) >= 2:
                for row_s in size_spec_chart:
                    cn_l = str(row_s.get("chart_name") or "").lower()
                    if is_top_bottom_set:
                        if pc == "TOP" and any(k in cn_l for k in ("t-shirt", "shirt", "top", "hoodie", "sweat")):
                            piece_spec_rows.append(row_s)
                        elif pc == "BTM" and any(k in cn_l for k in ("short", "bottom", "pant", "trouser", "leggin")):
                            piece_spec_rows.append(row_s)
                    else:
                        is_rib_piece = "rib" in fab_blob_l
                        is_sj_piece = any(k in fab_blob_l for k in ("s/j", "single", "jersey"))
                        if is_rib_piece and "rib" in cn_l:
                            piece_spec_rows.append(row_s)
                        elif is_sj_piece and any(k in cn_l for k in ("s/j", "single", "jersey")):
                            piece_spec_rows.append(row_s)
            if not piece_spec_rows:
                piece_spec_rows = list(size_spec_chart)

            # Build per-piece colorways & components
            piece_ld: List[Dict[str, str]] = []
            piece_so: List[Dict[str, str]] = []
            piece_colors: List[str] = []
            for tag, pcode in br["colorways"]:
                piece_ld.append({"color_name": tag, "pantone_code": pcode, "notes": br["fab_str"]})
                piece_so.append({"color_name": tag, "pantone_code": pcode, "notes": f"{' · '.join(piece_art_tags) or 'Print/AOP'} on {tag}"})
                piece_colors.append(f"{tag} ({pcode})" if pcode else tag)

            piece_comps = [br["comp_obj"]] + (top_trim_comps if (is_top_bottom_set and pc == "TOP") else []) + shared_secondary_comps
            piece_fab_summary = " + ".join(_dedupe_list([c["fabric"] for c in piece_comps if c.get("fabric")])) or br["fab_str"]

            # Clean human-readable garment label for this piece
            fab_short = "Rib 2x2" if "rib 2x2" in fab_blob_l else ("Rib" if "rib" in fab_blob_l else ("Interlock" if "inter" in fab_blob_l else ("Single Jersey" if any(k in fab_blob_l for k in ("s/j", "single", "jersey")) else (br["fdesc"] or br["fcode"]))))
            art_suffix = f" ({' + '.join(piece_art_tags)})" if piece_art_tags else ""
            if is_top_bottom_set:
                part_title = "Top T-Shirt" if pc == "TOP" else "Bottom Shorts"
                piece_style_name = f"{style_code} · {part_title} — {eng_sub or full_title}"
                piece_cat = part_title
            else:
                piece_style_name = f"{style_code}-{pc} · {eng_sub or full_title} — {pc_l} {fab_short}{art_suffix}"
                piece_cat = eng_sub or subclass or garment_class or "Garment"

            # Per-piece optional checkpoints (only enable Artwork CAD if piece has print/AOP!)
            piece_opt = [t for t in triggered_opt if t["key"] != "artwork_cad"]
            if not is_top_bottom_set or pc == "TOP" or piece_art_tags:
                if any(t["key"] == "artwork_cad" for t in triggered_opt):
                    piece_opt.append(
                        {
                            "key": "artwork_cad",
                            "label": "Artwork CAD",
                            "reason": f"{' + '.join(piece_art_tags) or 'Print/AOP'} artwork on {style_code}-{pc}.",
                        }
                    )

            piece_entry: Dict[str, Any] = {
                "style_code": f"{style_code}-{pc}",
                "pdm_number": f"{style_code}-{pc}",
                "style_name": piece_style_name,
                "garment_category": piece_cat,
                "season": season,
                "department": dept or "LPP SINSAY",
                "wgr": intake,
                "licensor": licensor,
                "license_name": license_name,
                "fob_price": 0.0,
                "sample_size": sample_size,
                "photo_size": "",
                "document_type": "tech_pack",
                "is_rfq": False,
                "spec_status": "complete",
                "fabric_description": piece_fab_summary,
                "packaging_notes": f"Part {idx_r + 1} of {len(body_recs)} ({pack_label_noun} · LPP Master {style_code}-{color_version or 'PACK'}). Trims: {trim_codes_str[:120]}",
                "colors": piece_colors,
                "sizes": sizes,
                "total_pieces": 0,
                "total_value": 0.0,
                "shipment_date": None,
                "inputs_readiness": inputs_readiness,
                "components": piece_comps,
                "trims_bom": piece_trims,
                "compliance_checklist": compliance_checklist,
                "artwork_specs": [{"combo": c["color_name"], "body_pantone": c["pantone_code"], "print_type": c["notes"]} for c in piece_so],
                "revision_comments": supplier_comments,
                "size_spec_chart": piece_spec_rows,
                "triggered_optional_checkpoints": piece_opt,
                "auto_na_checkpoints": [],
                "colorways_lab_dip": piece_ld,
                "colorways_strike_off": piece_so,
                "start_page": 0,
            }
            if idx_r < len(pack_thumbs) and pack_thumbs[idx_r]:
                piece_entry["embedded_image_bytes"] = pack_thumbs[idx_r]
            if vision_data:
                merge_vision_data_into_style_entry(piece_entry, vision_data)
            styles_out.append(piece_entry)

        po_order_phase = f"Tech Pack · {pack_label_noun} ({intake or season})"
        po_display_title = f"{full_title} — {eng_sub} ({pack_label_noun})" if eng_sub else f"{display_style_name} ({pack_label_noun})"
    else:
        style_entry: Dict[str, Any] = {
            "style_code": style_code,
            "pdm_number": f"{style_code}-{color_version}" if color_version else style_code,
            "style_name": display_style_name,
            "garment_category": eng_sub or subclass or garment_class or "Garment",
            "season": season,
            "department": dept or "LPP SINSAY",
            "wgr": intake,
            "licensor": licensor,
            "license_name": license_name,
            "fob_price": 0.0,
            "sample_size": sample_size,
            "photo_size": "",
            "document_type": "tech_pack",
            "is_rfq": False,
            "spec_status": "complete",
            "fabric_description": fabric_summary,
            "colors": colors_display,
            "sizes": sizes,
            "total_pieces": 0,
            "total_value": 0.0,
            "shipment_date": None,
            "inputs_readiness": inputs_readiness,
            "components": components,
            "trims_bom": trims_bom,
            "compliance_checklist": compliance_checklist,
            "artwork_specs": [{"combo": c["color_name"], "body_pantone": c["pantone_code"], "print_type": c["notes"]} for c in colorways_strike_off],
            "revision_comments": supplier_comments,
            "size_spec_chart": size_spec_chart,
            "triggered_optional_checkpoints": triggered_opt,
            "auto_na_checkpoints": [],
            "colorways_lab_dip": colorways_lab_dip,
            "colorways_strike_off": colorways_strike_off,
            "start_page": 0,
        }
        if pack_thumbs and pack_thumbs[0]:
            style_entry["embedded_image_bytes"] = pack_thumbs[0]
        if vision_data:
            merge_vision_data_into_style_entry(style_entry, vision_data)
        styles_out = [style_entry]
        po_order_phase = f"Tech Pack ({intake or season})"
        po_display_title = style_entry["style_name"]

    return {
        "document_type": "tech_pack",
        "is_rfq": False,
        "order_phase": po_order_phase,
        "buyer_name": "LPP S.A.",
        "brand_name": "Sinsay",
        "po_number": f"TP-{style_code}-{color_version}" if color_version else f"TP-{style_code}",
        "revision_number": "00",
        "order_date": doc_date,
        "earliest_shipment_date": None,
        "latest_shipment_date": None,
        "currency": "USD",
        "payment_terms": "Tech Pack Only — Official LPP PO Pending",
        "agent_name": "",
        "port_of_loading": "",
        "forwarder": "",
        "style_code": style_code,
        "style_name": po_display_title,
        "season": season,
        "hs_code": "",
        "fabric_description": fabric_summary,
        "colors": colors_display,
        "sizes": sizes,
        "total_pieces": 0,
        "total_value": 0.0,
        "styles": styles_out,
        "sub_pos": [],
        "sample_deadlines": {
            "po_received": doc_date,
            "fit_sample": None,
            "strike_off": None,
            "lab_dip": None,
            "artwork_cad": None,
            "trims_labels": None,
            "yarn_buy": None,
            "knitting_complete": None,
            "dyeing_complete": None,
            "fabric_inhouse": None,
            "pp_sample": None,
            "sizeset": None,
            "ship_sample": None,
            "testing_sample": None,
        },
        "triggered_optional_checkpoints": triggered_opt,
        "testing_requirements": (vision_data.get("testing_requirements", "") if vision_data else dynamic_testing_req),
        "packing_and_label_notes": f"Trims/Labels: {trim_codes_str}" if trim_codes_str else f"{len(trims_bom)} trim items",
        "size_spec_chart": size_spec_chart,
        "penalty_warnings": penalty_warnings,
        "visual_pages_detected": visual_pages,
        "vision_enrichment_status": "completed" if vision_data else ("ready_needs_api_key" if visual_pages else "not_needed"),
        "vision_model_used": (vision_data or {}).get("model_used", ""),
        "extraction_engine": "deterministic_lpp_sinsay_techpack_v1",
        "confidence": 0.97,
    }


def extract_known_tech_pack(
    full_text: str,
    page_texts: List[str],
    pdf_bytes: bytes,
    filename: str,
    use_gemini: bool = True,
) -> Optional[Dict[str, Any]]:
    """Dispatcher for all recognized real-world Tech Pack, PDM, and Artwork Pack formats."""
    family = detect_tech_pack_family(full_text, page_texts)
    if family == "kik_pdm":
        return parse_kik_pdm(page_texts, pdf_bytes, filename, use_gemini=use_gemini)
    if family == "woolworth_art":
        return parse_woolworth_artwork(page_texts, pdf_bytes, filename, use_gemini=use_gemini)
    if family == "waveplm":
        return parse_waveplm_tech_pack(page_texts, pdf_bytes, filename, use_gemini=use_gemini)
    if family == "lpp_sinsay_tp":
        return parse_lpp_sinsay_tech_pack(page_texts, pdf_bytes, filename, use_gemini=use_gemini)
    return None
