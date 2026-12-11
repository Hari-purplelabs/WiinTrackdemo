"""
CEO & Merchandiser Master Excel Tracker (.xlsx / .xlsm) Importer for Wiintrack Exports.

Supports ALL real-world Tiruppur garment tracking workbook layouts:
1. Single-sheet Woolworth CEO Master Trackers (e.g. Wool_Worth_-_Kids_&_Infants.xlsx — 35 orders,
   embedded PNG photos, multi-line qty, Pantone TCX colorways, Wiinvel Notes, multi-round SENT/CMMTED/APPRD,
   Requested Shipment Window & Days, optional Factory Schedule Cols V–AE).
2. Multi-tab Monthly / Consolidated Merchandiser Trackers (e.g. Q2 LICENSE ORDERS - NIRMALA.xlsx —
   NOV / JAN / FEB / MARCH + ALL DEL consolidated tab, Season, DPTMT, WGR, LICENSOR, LICENSE,
   currency-formatted FOB '$ 1.30', PO/PDM/ARTWRK/MAIN LABEL/TRIMS DETAILS inputs incl. TEST COPY ONLY,
   FIT/STRIKE OFF/LABDIPS/PPS/SHIP SAM/TEST SAM with 'SENDING DD.MM.YY' & 'SENT ON ... - APPROVED',
   YARN/KNITTING/DYEING/FABRIC INHOUSE, and full factory cutting/print/emb/sewing/finishing/FI/HOD dates).
"""

from __future__ import annotations

import io
import re
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import load_workbook

from app.services.tech_pack_parsers import _frame_garment_studio_png


def _clean_text(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, (datetime, date)):
        return val.strftime("%Y-%m-%d")
    s = str(val).replace("\u00a0", " ").replace("\r\n", "\n").replace("\r", "\n").strip()
    return s


def _norm_header(val: Any) -> str:
    return re.sub(r"\s+", " ", _clean_text(val)).strip().upper()


def _parse_excel_date_iso(val: Any, fallback_year: Optional[int] = None) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, date):
        return val.strftime("%Y-%m-%d")
    s = _clean_text(val)
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%d-%m-%y", "%d/%m/%y", "%d.%m.%y"):
        try:
            return datetime.strptime(s[:10], fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    m_dm = re.match(r"^(\d{1,2})[./\-](\d{1,2})(?:[./\-](\d{2,4}))?$", s)
    if m_dm:
        dd = int(m_dm.group(1))
        mm = int(m_dm.group(2))
        yy_raw = m_dm.group(3)
        if yy_raw:
            yy = int(yy_raw)
            if yy < 100:
                yy += 2000
        else:
            yy = fallback_year or datetime.now().year
        if 1 <= mm <= 12 and 1 <= dd <= 31:
            try:
                return date(yy, mm, dd).strftime("%Y-%m-%d")
            except ValueError:
                return None
    return None


def _parse_fob_and_currency(val: Any) -> Tuple[float, Optional[str]]:
    """Parses numeric FOB or currency-formatted strings like ' $  1.30 ', '€ 2.45', '£ 3.10'."""
    if val is None:
        return 0.0, None
    if isinstance(val, (int, float)):
        return round(float(val), 2), None
    s = _clean_text(val)
    if not s:
        return 0.0, None
    curr: Optional[str] = None
    if "$" in s or "USD" in s.upper():
        curr = "USD"
    elif "€" in s or "EUR" in s.upper():
        curr = "EUR"
    elif "£" in s or "GBP" in s.upper():
        curr = "GBP"
    elif "₹" in s or "INR" in s.upper():
        curr = "INR"
    m = re.search(r"(\d+(?:[.,]\d+)?)", s.replace(",", ""))
    if not m:
        return 0.0, curr
    try:
        return round(float(m.group(1)), 2), curr
    except ValueError:
        return 0.0, curr


def _parse_multi_qty(val: Any) -> Tuple[int, str]:
    """Handles numeric qty (11000) or multi-line colorway split qty ('9000\\n6120' -> 15120, 'Split qty: 9,000 + 6,120 pcs')."""
    if val is None:
        return 0, ""
    if isinstance(val, (int, float)):
        return int(round(val)), ""
    s = _clean_text(val)
    nums = [int(round(float(n.replace(",", "")))) for n in re.findall(r"\b\d[\d,]*(?:\.\d+)?\b", s)]
    if not nums:
        return 0, ""
    if len(nums) == 1:
        return nums[0], ""
    total = sum(nums)
    note = "Split qty: " + " + ".join(f"{n:,}" for n in nums) + " pcs"
    return total, note


def _infer_buyer_and_division(
    filename: str,
    sample_descriptions: List[str],
    sample_order_codes: List[str],
) -> Tuple[str, str]:
    stem = re.sub(r"\.(xlsx|xlsm|xls)$", "", (filename or ""), flags=re.I)
    low = stem.lower()
    joined_desc = " ".join(sample_descriptions).lower()
    joined_codes = " ".join(sample_order_codes).upper()

    buyer = ""
    if "wool" in low and "worth" in low:
        buyer = "WOOLWORTH GmbH"
    elif "kik" in low:
        buyer = "KiK Textilien und Non-Food GmbH"
    elif "sinsay" in low or "lpp" in low:
        buyer = "LPP S.A."
    elif "golden" in low and "touch" in low:
        buyer = "Golden Touch"
    elif "h&m" in low or "hennes" in low:
        buyer = "H&M Hennes & Mauritz"
    elif "c&a" in low:
        buyer = "C&A Buying KG"
    elif "aldi" in low:
        buyer = "ALDI"
    elif "lidl" in low:
        buyer = "Lidl"

    # Content-based buyer detection (e.g. KiK POs 'P299xxx / P301xxx' + 'GK / KK / MG' in 'Q2 LICENSE ORDERS - NIRMALA.xlsx')
    if not buyer:
        kik_po_hits = len(re.findall(r"\bP(?:28|29|30|31)\d{4}\b", joined_codes))
        kik_desc_hits = sum(1 for d in sample_descriptions if re.search(r"\b(?:GK|KK|MG|BB)\b", d))
        if kik_po_hits >= 2 or (kik_po_hits >= 1 and kik_desc_hits >= 1):
            buyer = "KiK Textilien und Non-Food GmbH"

    parts = [p.strip(" _-") for p in re.split(r"[-–—]+", stem) if p.strip(" _-")]
    if not buyer:
        buyer = parts[0].replace("_", " ").strip() if parts else "Export Buyer"

    # Division / tracker title (e.g. 'Kids & Infants' or 'Q2 License Orders · Nirmala')
    if len(parts) >= 2 and buyer.lower().startswith(parts[0].replace("_", " ").strip().lower()[:4]):
        division = parts[1].replace("_", " ").strip()
    else:
        clean_parts = [p.replace("_", " ").strip() for p in parts if not re.match(r"^(?:copy|\d{2}[.\-/]\d{2}[.\-/]\d{2,4})$", p.strip(), re.I)]
        division = " · ".join(clean_parts[:2]) if clean_parts else ""
    if not division and ("baby" in joined_desc or "infant" in joined_desc):
        division = "Kids & Infants"
    return buyer, division


def _parse_input_readiness_cell(val: Any, fallback_year: Optional[int] = None) -> Dict[str, str]:
    """Maps PO / PDM / ARTWORK / LAY-OUT / MAIN LABEL / TRIMS cells cleanly."""
    if val is None:
        return {"status": "pending", "note": ""}
    if isinstance(val, (datetime, date)):
        return {"status": "recd", "note": f"Recd {val.strftime('%d-%m-%Y')}"}
    s = re.sub(r"\s+", " ", _clean_text(val)).strip()
    if not s:
        return {"status": "pending", "note": ""}
    up = s.upper()
    if up in ("N/A", "NA", "NOT APPLICABLE", "-"):
        return {"status": "na", "note": "N/A"}
    if "TEST COPY" in up:
        return {"status": "test_copy", "note": s}
    if "AWAIT" in up or "PENDING" in up or "TBC" in up or "TBD" in up or "A/W" in up:
        return {"status": "pending", "note": s}
    if "EXCEPT" in up or "PARTIAL" in up or "BALANCE" in up:
        return {"status": "pending", "note": s}
    if up == "RECD" or up == "RECEIVED" or up == "OK" or up == "YES":
        return {"status": "recd", "note": ""}
    iso = _parse_excel_date_iso(s, fallback_year=fallback_year)
    if iso:
        return {"status": "recd", "note": f"Recd {iso}"}
    return {"status": "recd", "note": s}


def parse_round_history_cell(raw_val: Any, fallback_year: Optional[int] = None) -> Dict[str, Any]:
    """
    Parses real Tiruppur Excel stage cells across BOTH CEO Woolworth & KiK/Wiinvel formats:
      - 'SENT - 01/07   APPRD - 09/07'
      - 'SENT - 01/07   CMMTED - 09/07,   REV SENT - 14/07   APPRD - 31/07'
      - 'SENT ON 03.10.26 - APPROVED - 12.10.26'
      - 'SENT ON 30.9.26 - APPROVED / ' (approved without explicit approval date!)
      - 'SENT ON 03.10.26'
      - 'SENDING 20.10.26' (planned target date!)
      - 'A/W ARTWORK' / 'A/W DETAILS'
      - 'N/A'
      - datetime(2026, 9, 22) or '05.10.26' (planned target date)
    """
    if raw_val is None:
        return {}
    if isinstance(raw_val, (datetime, date)):
        iso = raw_val.strftime("%Y-%m-%d")
        return {"target_date": iso, "status": "not_started", "round_log": []}

    txt = re.sub(r"\s+", " ", _clean_text(raw_val)).strip()
    if not txt:
        return {}
    up = txt.upper()
    if up in ("N/A", "NA", "NOT APPLICABLE", "NONE", "-"):
        return {"status": "not_applicable", "remarks": "N/A from Excel tracker", "round_log": []}
    if up.startswith(("A/W", "AWAIT", "PENDING")):
        return {"status": "awaiting_details", "remarks": txt, "round_log": []}

    # Planned dispatch date like 'SENDING 20.10.26' or 'PLAN 15.11.26'
    m_sending = re.match(r"^(?:SENDING|PLAN(?:NED)?|TARGET|DUE)\s*[:\-]?\s*(\d{1,2}[./\-]\d{1,2}(?:[./\-]\d{2,4})?)", txt, re.I)
    if m_sending:
        iso_s = _parse_excel_date_iso(m_sending.group(1), fallback_year=fallback_year)
        if iso_s:
            return {"target_date": iso_s, "status": "not_started", "remarks": txt, "round_log": []}

    # Pure single date string -> planned target_date
    single_iso = _parse_excel_date_iso(txt, fallback_year=fallback_year)
    if single_iso:
        return {"target_date": single_iso, "status": "not_started", "round_log": []}

    # Tokenize chronological events (including optional date on APPROVED e.g. 'SENT ON 30.9.26 - APPROVED /')
    pattern = re.compile(
        r"(REV\.?\s*SENT|RE[\-\s]?SENT|SENT(?:\s+ON)?|CMMTED|COMMENTED|CMTD|REJECTED|APPRD(?:\s+ON)?|APPROVED(?:\s+ON)?|APP\.)"
        r"(?:\s*[:\-–]?\s*(\d{1,2}[./\-]\d{1,2}(?:[./\-]\d{2,4})?))?",
        re.I,
    )
    matches = list(pattern.finditer(txt))
    if not matches:
        return {"remarks": txt, "round_log": []}

    round_log: List[Dict[str, Any]] = []
    cur_round = 1
    last_sent: Optional[str] = None
    last_approved: Optional[str] = None
    last_event = ""

    for m in matches:
        verb_u = re.sub(r"\s+", " ", m.group(1).upper()).strip()
        raw_d = (m.group(2) or "").strip()
        iso_d = (_parse_excel_date_iso(raw_d, fallback_year=fallback_year) or raw_d) if raw_d else ""
        if verb_u.startswith(("REV", "RE-", "RE ")):
            cur_round += 1
            ev = "rev_sent"
            lbl = "Rev Sent"
            if iso_d:
                last_sent = iso_d
        elif verb_u.startswith("SENT"):
            ev = "sent"
            lbl = "Sent"
            if iso_d:
                last_sent = iso_d
        elif verb_u.startswith(("CMM", "COM", "CMT", "REJ")):
            ev = "commented"
            lbl = "Commented"
        else:
            ev = "approved"
            lbl = "Approved"
            if iso_d:
                last_approved = iso_d
        last_event = ev
        round_log.append(
            {
                "round": cur_round,
                "event": ev,
                "label": lbl,
                "date": iso_d,
                "raw_date": raw_d,
                "note": "",
            }
        )

    if last_event == "approved":
        st = "approved"
    elif last_event == "commented":
        st = "rejected"
    elif last_event in ("sent", "rev_sent"):
        st = "waiting_external"
    else:
        st = "not_started"

    return {
        "status": st,
        "sent_date": last_sent,
        "completed_date": last_approved,
        "revision_round": max(1, cur_round),
        "round_log": round_log,
        "remarks": txt,
    }


def _extract_colors_and_pantones(color_raw: str) -> Tuple[List[str], List[Dict[str, str]], List[Dict[str, str]], bool]:
    """
    Extracts colorway display strings + Pantone TCX/TPG codes from Excel 'COLOURS'/'CLOUR' column.
    Handles both 'Name 14-2609 TCX' and bare '11-0605tcx\n19-4037tcx' or '14-2808 TCX SWEET LILAC'.
    """
    if not color_raw:
        return [], [], [], False
    lines = [ln.strip() for ln in color_raw.splitlines() if ln.strip()]
    colors_display: List[str] = []
    lab_dip_cws: List[Dict[str, str]] = []
    strike_off_cws: List[Dict[str, str]] = []
    seen_ld = set()

    # Join wrapped lines where a Pantone code split across newline (e.g. '13-\n2705 TCX')
    joined = re.sub(r"(\d{2}\s*-\s*)\n\s*(\d{4}\s*(?:TCX|TPG|TPX))", r"\1\2", color_raw, flags=re.I)

    # First try named + bare Pantone TCX/TPG matches
    for pm in re.finditer(r"(\d{2}\s*-\s*\d{4}\s*(?:TCX|TPG|TPX))", joined, re.I):
        pcode = re.sub(r"\s*-\s*", "-", pm.group(1).upper())
        pcode = re.sub(r"(?<=\d)(TCX|TPG|TPX)$", r" \1", pcode)
        pcode = re.sub(r"\s+", " ", pcode).strip()
        # Look backwards on the same line for a color name (e.g. 'Full Blooming Pink ' or 'TOP ')
        line_start = joined.rfind("\n", 0, pm.start()) + 1
        line_end = joined.find("\n", pm.end())
        if line_end == -1:
            line_end = len(joined)
        before = joined[line_start : pm.start()].strip(" /:-,()")
        after = joined[pm.end() : line_end].strip(" /:-,()")
        before = re.sub(r"^(?:solid|shirt|top|bottom|leggings?|shorts?|body|shell|knee print on|aop on)\s*[:\-]?\s*", "", before, flags=re.I).strip()
        # Prefer descriptive name before or after if alphabetical, else use pcode itself
        if before and re.search(r"[A-Za-z]{2,}", before) and not re.search(r"\d{2}-\d{4}", before):
            cname = re.sub(r"\s+", " ", before)[-36:].strip()
        elif after and re.search(r"[A-Za-z]{3,}", after) and not re.search(r"\d{2}-\d{4}", after) and not after.lower().startswith("("):
            cname = re.sub(r"\s+", " ", after)[:36].strip()
        else:
            cname = pcode
        key = (cname.lower(), pcode.lower())
        if key not in seen_ld:
            seen_ld.add(key)
            lab_dip_cws.append({"color_name": cname, "pantone_code": pcode, "notes": "From Excel tracker"})
            strike_off_cws.append({"color_name": cname, "pantone_code": pcode, "notes": f"Print/AOP ({cname})"})
            colors_display.append(f"{cname} ({pcode})" if cname.lower() != pcode.lower() else pcode)

    if not colors_display:
        for ln in lines[:4]:
            clean_ln = re.sub(r"\s+", " ", ln).strip()
            if clean_ln and clean_ln not in colors_display:
                colors_display.append(clean_ln[:90])

    low_all = joined.lower()
    is_real_white_only = (
        ("real white" in low_all or "optic white" in low_all or low_all.strip() == "white")
        and len(lab_dip_cws) == 0
        and not any(k in low_all for k in ("black", "navy", "pink", "blue", "green", "red", "yellow", "grey", "gray", "melange", "beige", "brown", "purple", "lilac", "olive", "a/w", "pending"))
    )
    return colors_display, lab_dip_cws, strike_off_cws, is_real_white_only


def _extract_embedded_images_by_row(ws) -> Dict[int, bytes]:
    """Extracts embedded garment images anchored to each 1-indexed row in an openpyxl worksheet."""
    candidates_by_row: Dict[int, List[Tuple[int, bytes]]] = {}
    for img in getattr(ws, "_images", []) or []:
        try:
            anchor = getattr(img, "anchor", None)
            if not anchor or not hasattr(anchor, "_from"):
                continue
            r_idx = int(anchor._from.row) + 1
            raw_bytes = img._data()
            if not raw_bytes or len(raw_bytes) < 500:
                continue
            area = int(getattr(img, "width", 0) or 0) * int(getattr(img, "height", 0) or 0)
            candidates_by_row.setdefault(r_idx, []).append((area or len(raw_bytes), raw_bytes))
        except Exception:
            continue

    out: Dict[int, bytes] = {}
    for r_idx, items in candidates_by_row.items():
        items.sort(key=lambda x: x[0], reverse=True)
        best_raw = items[0][1]
        try:
            out[r_idx] = _frame_garment_studio_png(best_raw)
        except Exception:
            out[r_idx] = best_raw
    return out


def _detect_tracker_header_and_map(ws) -> Tuple[Optional[int], Dict[str, int]]:
    """Detects the header row and canonical column map on a single worksheet, or (None, {})."""
    for r in range(1, min(ws.max_row, 15) + 1):
        row_hdrs = {c: _norm_header(ws.cell(r, c).value) for c in range(1, min(ws.max_column, 55) + 1)}
        vals = [v for v in row_hdrs.values() if v]
        joined = " | ".join(vals)
        has_order = any(k in joined for k in ("ORDER NO", "PO NO", "STYLE NO", "PDM"))
        has_desc = any(k in joined for k in ("DESCRIPTION", "STYLE NAME", "GARMENT"))
        has_tracker_cols = sum(
            1
            for kw in (
                "FABRIC",
                "DEL DATE",
                "HANDOVER",
                "FIT",
                "STRIKE OFF",
                "WIINVEL",
                "LAY-OUT",
                "LAYOUT",
                "PPS",
                "L/D",
                "LABDIP",
                "LAB DIP",
                "FABRIC IN-HOUSE",
                "FABRIC INHOUSE",
                "YARN",
            )
            if kw in joined
        )
        if not (has_order and has_desc and has_tracker_cols >= 3):
            continue

        col_map: Dict[str, int] = {}
        for col_i, h in row_hdrs.items():
            if not h:
                continue
            if ("ORDER NO" in h or "PO NO" in h or "ORDER #" in h or h == "PDM") and "order_no" not in col_map:
                col_map["order_no"] = col_i
            elif h == "PDM" and "order_no" in col_map and "pdm_recd" not in col_map:
                col_map["pdm_recd"] = col_i
            elif h == "SEASON" and "season" not in col_map:
                col_map["season"] = col_i
            elif ("DPTMT" in h or "DEPARTMENT" in h or h == "DEPT") and "department" not in col_map:
                col_map["department"] = col_i
            elif "WGR" in h and "wgr" not in col_map:
                col_map["wgr"] = col_i
            elif h == "LICENSOR" and "licensor" not in col_map:
                col_map["licensor"] = col_i
            elif h == "LICENSE" and "license_name" not in col_map:
                col_map["license_name"] = col_i
            elif ("DESCRIPTION" in h or "STYLE NAME" in h) and "description" not in col_map:
                col_map["description"] = col_i
            elif h == "SIZE" or "SIZE RANGE" in h:
                col_map.setdefault("size", col_i)
            elif h in ("QTY", "QUANTITY", "PCS", "ORDER QTY") or ("QTY" in h and "qty" not in col_map):
                col_map["qty"] = col_i
            elif "FOB" in h:
                col_map.setdefault("fob", col_i)
            elif ("DEL DATE" in h or "HANDOVER" in h or "SHIP DATE" in h) and "del_date" not in col_map:
                col_map["del_date"] = col_i
            elif ("CLOUR" in h or "COLOUR" in h or "COLOR" in h) and "color" not in col_map:
                col_map["color"] = col_i
            elif "FABRIC SPEC" in h or (h == "FABRIC" and "fabric" not in col_map):
                col_map["fabric"] = col_i
            elif "WIINVEL" in h or "PACKING" in h or "PACKAGING" in h:
                col_map.setdefault("packaging", col_i)
            elif h == "PO" or "PO RECD" in h:
                col_map.setdefault("po_recd", col_i)
            elif "ARTWORK RECD" in h or h in ("ARTWORK", "ARTWRK"):
                col_map.setdefault("artwork_recd", col_i)
            elif "LAY-OUT" in h or "LAYOUT" in h:
                col_map.setdefault("layout_recd", col_i)
            elif "MAIN LABEL" in h:
                col_map.setdefault("main_label_recd", col_i)
            elif "TRIMS DETAIL" in h or h == "TRIMS":
                col_map.setdefault("trims_recd", col_i)
            elif "FIT SAMPLE" in h or h == "FIT" or h.startswith("FIT "):
                col_map.setdefault("fit_sample", col_i)
            elif h == "L/D" or "LAB DIP" in h or "LABDIP" in h:
                col_map.setdefault("lab_dip", col_i)
            elif "ARTWORK CAD" in h or h == "CAD":
                col_map.setdefault("artwork_cad", col_i)
            elif "STRIKE OFF" in h or "STRIKE-OFF" in h:
                col_map.setdefault("strike_off", col_i)
            elif "YARN" in h:
                col_map.setdefault("yarn_buy", col_i)
            elif "KNITTING" in h:
                col_map.setdefault("knitting_complete", col_i)
            elif "DYEING" in h:
                col_map.setdefault("dyeing_complete", col_i)
            elif "FABRIC IN-HOUSE" in h or "FABRIC INHOUSE" in h:
                col_map.setdefault("fabric_inhouse", col_i)
            elif h == "PPS" or "PPS " in h or "PP SAMPLE" in h:
                col_map.setdefault("pp_sample", col_i)
            elif "PHOTO SAMPLE" in h:
                col_map.setdefault("photo_sample", col_i)
            elif "SHIP SAM" in h or "SHIPMENT SAMPLE" in h:
                col_map.setdefault("ship_sample", col_i)
            elif "TESTING" in h or "TEST SAM" in h or "TEST SAMPLE" in h:
                col_map.setdefault("testing_sample", col_i)
            elif "FABRIC INSPECTION" in h:
                col_map.setdefault("fabric_inspection", col_i)
            elif "SIZESET" in h or "SIZE SET" in h:
                col_map.setdefault("sizeset", col_i)
            elif h == "PCD" or "CUTTING START" in h:
                col_map.setdefault("pcd", col_i)
            elif ("PRINTING" in h and "EMBROIDERY" in h) or "PRINT START" in h:
                col_map.setdefault("printing_embroidery", col_i)
            elif "HAND EMB" in h or "STONE" in h or "EMB START" in h:
                col_map.setdefault("hand_emb_stone", col_i)
            elif h == "SEWING" or "SEWING START" in h:
                col_map.setdefault("sewing", col_i)
            elif h == "FINISHING" or "FINISHING START" in h:
                col_map.setdefault("finishing", col_i)
            elif "FINAL INSPECTION" in h or h == "FI DATE":
                col_map.setdefault("final_inspection", col_i)
            elif h == "ETD" or h == "HOD":
                col_map.setdefault("etd", col_i)
            elif "REQUESTED SHIPMENT" in h or "EXTENDED SHIP" in h:
                col_map.setdefault("requested_shipment_window", col_i)
            elif "REQUESTED DAYS" in h or "EXTENSION DAYS" in h:
                col_map.setdefault("requested_extension_days", col_i)
        return r, col_map
    return None, {}


def _count_order_rows(ws, header_row_idx: int, col_map: Dict[str, int]) -> int:
    ord_c = col_map.get("order_no")
    desc_c = col_map.get("description")
    cnt = 0
    for r_i in range(header_row_idx + 1, ws.max_row + 1):
        o = _clean_text(ws.cell(r_i, ord_c).value) if ord_c else ""
        d = _clean_text(ws.cell(r_i, desc_c).value) if desc_c else ""
        if (o or d) and not o.upper().startswith("TOTAL") and not d.upper().startswith("TOTAL"):
            cnt += 1
    return cnt


def parse_ceo_excel_tracker(raw_bytes: bytes, filename: str) -> Optional[Dict[str, Any]]:
    """
    Detects and parses BOTH single-sheet (Woolworth CEO) AND multi-tab (KiK/Nirmala NOV/JAN/FEB/MARCH/ALL DEL)
    garment tracking workbooks cleanly!
    - If a consolidated master tab (e.g. 'ALL DEL', 'ALL', 'MASTER', 'CONSOLIDATED') exists and covers the rows,
      reads that master tab (zero duplicate orders across monthly tabs + fullest column coverage!).
    - Otherwise merges all valid order tabs cleanly with deduplication by order/PDM number!
    """
    try:
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=True)
    except Exception:
        return None

    try:
        valid_sheets: List[Tuple[Any, int, Dict[str, int], int]] = []
        for ws in wb.worksheets:
            hdr_r, cmap = _detect_tracker_header_and_map(ws)
            if hdr_r is not None and cmap:
                rcnt = _count_order_rows(ws, hdr_r, cmap)
                if rcnt > 0:
                    valid_sheets.append((ws, hdr_r, cmap, rcnt))

        if not valid_sheets:
            return None

        # Smart Multi-Tab Selection:
        # Check if one sheet is an explicit consolidated master sheet ('ALL DEL', 'ALL', 'MASTER', 'SUMMARY', 'TOTAL')
        # whose row count is >= the largest other sheet (e.g. 'ALL DEL' has 12 rows = NOV 2 + JAN 4 + FEB 2 + MARCH 4!)
        consolidated_candidates = [
            item
            for item in valid_sheets
            if any(
                k in (item[0].title or "").strip().upper()
                for k in ("ALL DEL", "ALL ORDER", "ALL STYLE", "MASTER", "CONSOLIDATED", "COMBINED", "FULL BOOK")
            )
            or (item[0].title or "").strip().upper() == "ALL"
        ]
        if len(valid_sheets) > 1 and consolidated_candidates:
            best_master = max(consolidated_candidates, key=lambda x: (x[3], len(x[2])))
            sheets_to_parse = [best_master]
            sheets_note = f"Consolidated tab '{best_master[0].title}' (out of {len(wb.worksheets)} workbook tabs)"
        else:
            sheets_to_parse = valid_sheets
            sheets_note = (
                f"{len(valid_sheets)} tabs ({', '.join(s[0].title for s in valid_sheets[:6])})"
                if len(valid_sheets) > 1
                else f"Sheet '{valid_sheets[0][0].title}'"
            )

        styles_parsed: List[Dict[str, Any]] = []
        seen_order_keys: set[str] = set()
        all_ship_dates: List[str] = []
        all_order_dates: List[str] = []
        all_colors: List[str] = []
        all_sizes: List[str] = []
        all_seasons: List[str] = []
        all_triggered_po: Dict[str, Dict[str, str]] = {}
        total_pieces_all = 0
        images_matched = 0
        ext_delayed_count = 0
        sample_descs: List[str] = []
        sample_codes: List[str] = []
        detected_currencies: List[str] = []

        for target_ws, header_row_idx, col_map, _ in sheets_to_parse:
            images_by_row = _extract_embedded_images_by_row(target_ws)

            def _cell(r_i: int, key: str) -> Any:
                ci = col_map.get(key)
                return target_ws.cell(r_i, ci).value if ci else None

            for r_i in range(header_row_idx + 1, target_ws.max_row + 1):
                ord_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "order_no"))).strip()
                desc_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "description"))).strip()
                if not ord_raw and not desc_raw:
                    continue
                if ord_raw.upper().startswith("TOTAL") or desc_raw.upper().startswith("TOTAL"):
                    continue

                order_no = re.sub(r"\.0$", "", ord_raw).strip() or f"{target_ws.title}-{r_i}"
                # Deduplicate across multi-tab merges by normalized alphanumeric order/PDM key
                dedupe_key = re.sub(r"[^A-Z0-9]", "", order_no.upper()) or f"ROW{r_i}"
                if len(sheets_to_parse) > 1 and dedupe_key in seen_order_keys:
                    continue
                seen_order_keys.add(dedupe_key)

                wgr_val = re.sub(r"\.0$", "", _clean_text(_cell(r_i, "wgr"))).strip()
                season_val = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "season"))).strip()
                dept_val = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "department"))).strip()
                if season_val and season_val not in all_seasons:
                    all_seasons.append(season_val)

                sample_descs.append(desc_raw)
                sample_codes.append(order_no)

                del_date_iso = _parse_excel_date_iso(_cell(r_i, "del_date"))
                po_recd_iso = _parse_excel_date_iso(_cell(r_i, "po_recd"))
                ref_year = None
                if po_recd_iso:
                    ref_year = int(po_recd_iso[:4])
                    all_order_dates.append(po_recd_iso)
                elif del_date_iso:
                    ref_year = int(del_date_iso[:4])
                if del_date_iso:
                    all_ship_dates.append(del_date_iso)

                qty_val, qty_split_note = _parse_multi_qty(_cell(r_i, "qty"))
                total_pieces_all += qty_val

                fob_val, fob_curr = _parse_fob_and_currency(_cell(r_i, "fob"))
                if fob_curr:
                    detected_currencies.append(fob_curr)

                size_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "size"))).strip()
                sizes_list = [size_raw] if size_raw else []
                if size_raw and size_raw not in all_sizes:
                    all_sizes.append(size_raw)

                color_raw = _clean_text(_cell(r_i, "color"))
                colors_display, cw_ld, cw_so, is_real_white_only = _extract_colors_and_pantones(color_raw)
                for c in colors_display:
                    if c not in all_colors:
                        all_colors.append(c)

                fabric_raw = _clean_text(_cell(r_i, "fabric"))
                fabric_clean = " | ".join(ln.strip() for ln in fabric_raw.splitlines() if ln.strip())

                shared_fabric_ref = ""
                sf_m = re.search(r"(same\s+(?:fabric|aop|print|quality)[^\n.;]{0,80}(?:order\s*#?\s*\d{5,10}|style\s*[A-Z0-9\-]+))", fabric_raw, re.I)
                if not sf_m:
                    sf_m = re.search(r"(same\s+as\s+order\s*#?\s*\d{5,10})", fabric_raw, re.I)
                if sf_m:
                    shared_fabric_ref = re.sub(r"\s+", " ", sf_m.group(1)).strip()

                pack_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "packaging"))).strip()
                if qty_split_note:
                    pack_raw = f"{pack_raw} · {qty_split_note}".strip(" ·")

                # Licensor & License (explicit columns first, then regex from description)
                licensor = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "licensor"))).strip()
                if licensor.upper() in ("NON-LICENSE", "NON LICENSE", "NONE", "N/A", "-"):
                    licensor = ""
                license_name = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "license_name"))).strip()
                if not license_name:
                    lic_m = re.search(r"(?:Lizenz|License|Licence)\s*[:\-]?\s*([A-Za-z0-9 &'\-]+?(?:\s*#\d+)?)(?:[,;\n]|$)", desc_raw, re.I)
                    if lic_m:
                        license_name = lic_m.group(1).strip()
                        if not licensor:
                            licensor = re.sub(r"\s*#\d+.*$", "", license_name).strip()

                # Buyer inputs readiness (PO, PDM, Artwork, Lay-out, Main Label, Trims)
                po_in = _parse_input_readiness_cell(_cell(r_i, "po_recd"), fallback_year=ref_year)
                if _cell(r_i, "po_recd") is None:
                    po_in = {"status": "recd", "note": f"Order {order_no} in Excel tracker"}
                pdm_in = (
                    _parse_input_readiness_cell(_cell(r_i, "pdm_recd"), fallback_year=ref_year)
                    if "pdm_recd" in col_map
                    else {"status": "recd", "note": f"Specs imported from {target_ws.title}"}
                )
                art_in = _parse_input_readiness_cell(_cell(r_i, "artwork_recd"), fallback_year=ref_year)
                lay_in = (
                    _parse_input_readiness_cell(_cell(r_i, "layout_recd"), fallback_year=ref_year)
                    if "layout_recd" in col_map
                    else {"status": "recd", "note": ""}
                )
                ml_in = (
                    _parse_input_readiness_cell(_cell(r_i, "main_label_recd"), fallback_year=ref_year)
                    if "main_label_recd" in col_map
                    else {"status": lay_in["status"], "note": lay_in["note"] or "Confirm buyer hangtag/label layout"}
                )
                tr_in = (
                    _parse_input_readiness_cell(_cell(r_i, "trims_recd"), fallback_year=ref_year)
                    if "trims_recd" in col_map
                    else {"status": "recd" if pack_raw else "pending", "note": pack_raw[:90] if pack_raw else "Verify packing trims"}
                )
                inputs_readiness = {
                    "po": po_in,
                    "pdm": pdm_in,
                    "artwork": art_in,
                    "layout": lay_in,
                    "main_label": ml_in,
                    "trims_details": tr_in,
                }

                # Merchandising stage overrides (multi-round SENT/CMMTED/REV SENT/APPRD + SENDING + dates)
                checkpoint_overrides: Dict[str, Dict[str, Any]] = {}
                stage_col_keys = [
                    ("fit_sample", "fit_sample"),
                    ("lab_dip", "lab_dip"),
                    ("artwork_cad", "artwork_cad"),
                    ("strike_off", "strike_off"),
                    ("yarn_buy", "yarn_buy"),
                    ("knitting_complete", "knitting_complete"),
                    ("dyeing_complete", "dyeing_complete"),
                    ("fabric_inhouse", "fabric_inhouse"),
                    ("pp_sample", "pp_sample"),
                    ("sizeset", "sizeset"),
                    ("photo_sample", "photo_sample"),
                    ("ship_sample", "ship_sample"),
                    ("testing_sample", "testing_sample"),
                ]
                for st_key, c_key in stage_col_keys:
                    if c_key not in col_map:
                        continue
                    parsed_cp = parse_round_history_cell(_cell(r_i, c_key), fallback_year=ref_year)
                    if parsed_cp:
                        # Auto-correct obvious New-Year rollover typos (e.g. Jan 2026 typed for a March 2027 delivery when Yarn is Dec 2026!)
                        td = parsed_cp.get("target_date")
                        if td and del_date_iso and del_date_iso[:4] > td[:4]:
                            try:
                                td_dt = datetime.strptime(td[:10], "%Y-%m-%d")
                                del_dt = datetime.strptime(del_date_iso[:10], "%Y-%m-%d")
                                if td_dt.month <= 3 and del_dt.year == td_dt.year + 1 and (del_dt - td_dt).days > 280:
                                    parsed_cp["target_date"] = f"{del_dt.year}-{td_dt.month:02d}-{td_dt.day:02d}"
                            except ValueError:
                                pass
                        checkpoint_overrides[st_key] = parsed_cp

                # Optional Collapsible Factory Production Schedule
                factory_schedule: Dict[str, str] = {}
                for fs_key in (
                    "fabric_inhouse",
                    "fabric_inspection",
                    "sizeset",
                    "pcd",
                    "printing_embroidery",
                    "hand_emb_stone",
                    "sewing",
                    "finishing",
                    "final_inspection",
                    "etd",
                ):
                    if fs_key not in col_map:
                        continue
                    raw_fs = _cell(r_i, fs_key)
                    if raw_fs is not None and str(raw_fs).strip():
                        iso_fs = _parse_excel_date_iso(raw_fs, fallback_year=ref_year)
                        out_k = "fabric_inhouse_plan" if fs_key == "fabric_inhouse" else fs_key
                        factory_schedule[out_k] = iso_fs or re.sub(r"\s+", " ", _clean_text(raw_fs)).strip()

                # Requested shipment extension window & days
                req_win = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "requested_shipment_window"))).strip()
                req_days_raw = _cell(r_i, "requested_extension_days")
                req_days: Optional[int] = None
                if isinstance(req_days_raw, (int, float)):
                    req_days = int(round(req_days_raw))
                elif req_days_raw is not None:
                    m_rd = re.search(r"-?\d+", str(req_days_raw))
                    if m_rd:
                        req_days = int(m_rd.group(0))
                if req_days is not None and req_days > 0:
                    ext_delayed_count += 1

                # Triggered optional stages + auto-N/A rules
                st_triggered: List[Dict[str, str]] = []
                st_trig_keys = set()

                def _add_opt(k: str, lbl: str, rsn: str) -> None:
                    if k not in st_trig_keys:
                        st_trig_keys.add(k)
                        st_triggered.append({"key": k, "label": lbl, "reason": rsn})
                    all_triggered_po.setdefault(k, {"key": k, "label": lbl, "reason": rsn})

                combined_txt_l = f"{desc_raw} {color_raw} {fabric_clean} {license_name}".lower()
                if "artwork_cad" in checkpoint_overrides or any(
                    k in combined_txt_l for k in ("aop", "print", "motif", "graphic", "artwork", "lizenz", "license")
                ):
                    _add_opt("artwork_cad", "Artwork CAD", f"Print/AOP/Artwork CAD tracked for {order_no}.")
                if "sizeset" in checkpoint_overrides or "sizeset" in factory_schedule:
                    _add_opt("sizeset", "Size Set Sample", f"Size Set schedule tracked for {order_no}.")
                if "photo_sample" in checkpoint_overrides:
                    _add_opt("photo_sample", "Photo Sample (E-Com)", f"Photo Sample tracked for {order_no}.")
                if any(k in combined_txt_l for k in ("embroid", "emb ", "applique", "appliqué", "patch", "rhinestone", "stone", "sequin")):
                    _add_opt("embroidery_approval", "Embroidery / Rhinestone Strike-Off", f"Embroidery/rhinestone detected on {order_no}.")
                if any(k in combined_txt_l for k in ("acid wash", "garment wash", "enzyme wash", "pigment wash")):
                    _add_opt("washing_approval", "Garment Wash Approval", f"Special wash detected on {order_no}.")
                if licensor or license_name or "testauftrag" in combined_txt_l:
                    _add_opt("nominated_lab_docs", "Compliance & Lab Docs", f"Licensed / Test order compliance on {order_no}.")

                auto_na: List[str] = []
                if is_real_white_only and "lab_dip" not in checkpoint_overrides:
                    auto_na.append("lab_dip")
                if art_in["status"] == "na" and "strike_off" not in checkpoint_overrides and not any(k in combined_txt_l for k in ("aop", "print")):
                    auto_na.append("strike_off")

                components = []
                for fab_ln in [ln.strip() for ln in fabric_raw.splitlines() if ln.strip()]:
                    if shared_fabric_ref and shared_fabric_ref.lower() in fab_ln.lower() and len(fab_ln) < 90:
                        continue
                    comp_name = "Main Fabric"
                    if ":" in fab_ln[:24]:
                        comp_name, fab_body = fab_ln.split(":", 1)
                    else:
                        fab_body = fab_ln
                    components.append(
                        {
                            "component_name": comp_name.strip(),
                            "fabric": fab_body.strip(),
                            "color_spec": colors_display[0] if colors_display else "",
                        }
                    )

                compliance_rules: List[Dict[str, str]] = []
                if licensor or license_name:
                    compliance_rules.append(
                        {
                            "code": "LICENSE",
                            "title": f"{licensor or license_name} License Approval ({license_name or licensor})",
                            "detail": "Licensed artwork, hangtags, and trims require licensor approval before bulk.",
                            "severity": "high",
                        }
                    )
                if "testauftrag" in combined_txt_l:
                    compliance_rules.append(
                        {
                            "code": "TESTAUFTRAG",
                            "title": "Buyer Test Order (TESTAUFTRAG)",
                            "detail": "Flagged as a buyer test order in tracking sheet — strict QA & sample verification required.",
                            "severity": "high",
                        }
                    )
                if req_days is not None and req_days > 0:
                    compliance_rules.append(
                        {
                            "code": "SHIP-EXT",
                            "title": f"Shipment Extension Requested (+{req_days} days)",
                            "detail": f"PO Delivery {del_date_iso or 'TBD'} → Requested Window: {req_win or 'See tracker'}.",
                            "severity": "high",
                        }
                    )

                emb_img = images_by_row.get(r_i)
                if emb_img:
                    images_matched += 1

                styles_parsed.append(
                    {
                        "style_code": order_no,
                        "pdm_number": order_no,
                        "style_name": desc_raw or f"Order {order_no}",
                        "garment_category": "Baby / Kids Knitwear" if any(k in f"{dept_val} {combined_txt_l}".lower() for k in ("baby", "babies", "kids")) else "Knitted Garment",
                        "season": season_val,
                        "department": dept_val,
                        "wgr": wgr_val,
                        "licensor": licensor,
                        "license_name": license_name,
                        "fob_price": fob_val,
                        "sample_size": "",
                        "photo_size": "",
                        "document_type": "tracker_sheet",
                        "is_rfq": False,
                        "spec_status": "complete",
                        "fabric_description": fabric_clean,
                        "packaging_notes": pack_raw,
                        "shared_fabric_ref": shared_fabric_ref,
                        "requested_shipment_window": req_win,
                        "requested_extension_days": req_days,
                        "factory_schedule": factory_schedule,
                        "checkpoint_overrides": checkpoint_overrides,
                        "colors": colors_display,
                        "sizes": sizes_list,
                        "total_pieces": qty_val,
                        "total_value": round(qty_val * fob_val, 2) if fob_val > 0 else 0.0,
                        "shipment_date": del_date_iso,
                        "inputs_readiness": inputs_readiness,
                        "components": components,
                        "trims_bom": [],
                        "compliance_checklist": compliance_rules,
                        "artwork_specs": [
                            {"combo": c["color_name"], "body_pantone": c["pantone_code"], "print_type": c["notes"]}
                            for c in cw_so
                        ],
                        "revision_comments": (
                            [f"Shared Fabric / AOP: {shared_fabric_ref}"] if shared_fabric_ref else []
                        ),
                        "triggered_optional_checkpoints": st_triggered,
                        "auto_na_checkpoints": auto_na,
                        "colorways_lab_dip": cw_ld,
                        "colorways_strike_off": cw_so,
                        "embedded_image_bytes": emb_img,
                        "start_page": 0,
                    }
                )

        if not styles_parsed:
            return None

        buyer_name, division = _infer_buyer_and_division(filename, sample_descs, sample_codes)
        for st in styles_parsed:
            if not st["department"]:
                st["department"] = division or "Kids & Infants"

        earliest_ship = min(all_ship_dates) if all_ship_dates else None
        latest_ship = max(all_ship_dates) if all_ship_dates else None
        earliest_order = min(all_order_dates) if all_order_dates else None

        # Choose dominant currency from FOB cells, else infer from buyer
        if detected_currencies:
            currency = max(set(detected_currencies), key=detected_currencies.count)
        elif any(k in buyer_name.lower() for k in ("woolworth", "c&a")):
            currency = "EUR"
        else:
            currency = "USD"

        total_val_all = round(sum(s["total_value"] for s in styles_parsed), 2)
        slug = re.sub(r"[^A-Z0-9]+", "-", f"{buyer_name.split()[0]}-{division or 'TRACKER'}".upper()).strip("-")[:32]
        po_number = f"XLS-{slug}"

        warnings: List[Dict[str, str]] = [
            {
                "severity": "medium",
                "title": f"Excel Tracker Import ({len(styles_parsed)} Orders · {images_matched} Garment Photos · {sheets_note})",
                "clause": f"Imported {len(styles_parsed)} live {buyer_name} styles totaling {total_pieces_all:,} pcs from {sheets_note} with Pantone colorways, buyer inputs, merchandising dates & optional factory schedules.",
            }
        ]
        if ext_delayed_count > 0:
            warnings.append(
                {
                    "severity": "high",
                    "title": f"{ext_delayed_count} Order(s) Carry Buyer Shipment Extension Requests",
                    "clause": "Orders with Requested Shipment Window / Requested Days beyond PO Delivery Date are flagged on each style card.",
                }
            )

        return {
            "document_type": "tracker_sheet",
            "is_rfq": False,
            "order_phase": f"Excel Tracker · {len(styles_parsed)} orders ({all_seasons[0] if all_seasons else division or 'Master Book'})",
            "buyer_name": buyer_name,
            "brand_name": division or buyer_name,
            "po_number": po_number,
            "revision_number": "00",
            "order_date": earliest_order,
            "earliest_shipment_date": earliest_ship,
            "latest_shipment_date": latest_ship,
            "currency": currency,
            "payment_terms": "Imported from Merchandising Excel Tracker",
            "agent_name": "",
            "port_of_loading": "",
            "forwarder": "",
            "style_code": styles_parsed[0]["style_code"],
            "style_name": f"{buyer_name} — {division or 'Master Tracker'} ({len(styles_parsed)} Orders)",
            "season": all_seasons[0] if all_seasons else (division or "Master Book"),
            "hs_code": "",
            "fabric_description": styles_parsed[0]["fabric_description"],
            "colors": all_colors[:16],
            "sizes": all_sizes[:10],
            "total_pieces": total_pieces_all,
            "total_value": total_val_all,
            "styles": styles_parsed,
            "sub_pos": [],
            "sample_deadlines": {
                "po_received": earliest_order,
                "fit_sample": None,
                "lab_dip": None,
                "artwork_cad": None,
                "strike_off": None,
                "trims_labels": None,
                "yarn_buy": None,
                "knitting_complete": None,
                "dyeing_complete": None,
                "fabric_inhouse": None,
                "pp_sample": None,
                "sizeset": None,
                "photo_sample": None,
                "ship_sample": None,
                "testing_sample": None,
            },
            "triggered_optional_checkpoints": list(all_triggered_po.values()),
            "testing_requirements": "See individual imported orders (License / TESTAUFTRAG / Buyer QA requirements).",
            "packing_and_label_notes": f"Specs imported from {sheets_note} ({len(styles_parsed)} orders).",
            "size_spec_chart": [],
            "penalty_warnings": warnings,
            "visual_pages_detected": [],
            "vision_enrichment_status": "not_needed",
            "extraction_engine": "deterministic_ceo_excel_tracker_v1",
            "confidence": 0.98,
            "embedded_images_count": images_matched,
        }
    finally:
        wb.close()
