"""
CEO Master Excel Tracker (.xlsx / .xlsm) Importer for Wiintrack Exports.

Parses real buyer tracking spreadsheets (e.g. Wool_Worth_-_Kids_&_Infants.xlsx) containing:
- Order/Spec Master (Order No, WGR, Description, Size, Multi-line Qty, Del Date - PO,
  Pantone Colourways, Multi-line Fabric Specs, Cross-order shared fabric/AOP refs, Wiinvel Packing Notes)
- Embedded Garment Thumbnails anchored inside the IMAGE column (via openpyxl ws._images + studio framing)
- Buyer Inputs Readiness (PO Recd Date, Artwork Recd Date, Lay-out Recd Date incl. partial notes)
- Pre-Production Merchandising Stages & Multi-Round History (Fit Sample, Lab Dip, Artwork CAD,
  Strike Off, PPS, Photo Sample, Testing — parsing SENT / CMMTED / REV SENT / APPRD rounds)
- Optional Collapsible Factory Production Schedule (Fabric In-House Plan -> Fabric Inspection ->
  Size Set -> PCD -> Printing/Emb -> Hand Emb/Stone -> Sewing -> Finishing -> Final Inspection -> ETD)
- Buyer Shipment Extension Tracking (Requested Shipment Window & Requested Days)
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
    s = str(val).replace("\r\n", "\n").replace("\r", "\n").strip()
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


def _infer_buyer_and_division(filename: str, sample_descriptions: List[str]) -> Tuple[str, str]:
    stem = re.sub(r"\.(xlsx|xlsm|xls)$", "", (filename or ""), flags=re.I)
    low = stem.lower()
    joined_desc = " ".join(sample_descriptions).lower()

    buyer = "Export Buyer"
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
    else:
        # Clean first chunk before '-' or '_'
        parts = [p.strip(" _-") for p in re.split(r"[-–—]+", stem) if p.strip(" _-")]
        if parts:
            buyer = parts[0].replace("_", " ").strip()

    # Division / collection (e.g. 'Kids & Infants')
    div_parts = [p.strip(" _-") for p in re.split(r"[-–—]+", stem) if p.strip(" _-")]
    division = div_parts[1].replace("_", " ").strip() if len(div_parts) >= 2 else ""
    if not division:
        if "baby" in joined_desc or "infant" in joined_desc:
            division = "Kids & Infants"
    return buyer, division


def _parse_input_readiness_cell(val: Any, fallback_year: Optional[int] = None) -> Dict[str, str]:
    """Maps PO RECD / ARTWORK RECD / LAY-OUT RECD cells ('AWAITS', 'N/A', 'EXCEPT TAG - 30-06-2026', date) cleanly."""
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
    if "AWAIT" in up or "PENDING" in up or "TBC" in up or "TBD" in up:
        return {"status": "pending", "note": s}
    if "EXCEPT" in up or "PARTIAL" in up or "BALANCE" in up:
        return {"status": "pending", "note": s}
    iso = _parse_excel_date_iso(s, fallback_year=fallback_year)
    if iso:
        return {"status": "recd", "note": f"Recd {iso}"}
    return {"status": "recd", "note": s}


def parse_round_history_cell(raw_val: Any, fallback_year: Optional[int] = None) -> Dict[str, Any]:
    """
    Parses CEO multi-round stage text like:
      - 'SENT - 01/07   APPRD - 09/07'
      - 'SENT - 17/06   APPRD ON - 20/06'
      - 'SENT - 01/07   CMMTED - 09/07,   REV SENT - 14/07   APPRD - 31/07'
      - 'SENT - 14/07'
      - 'N/A'
      - datetime(2026, 9, 22) (planned date)
    Returns structured status, sent_date, completed_date, target_date, revision_round, round_log, remarks.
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
        return {"status": "not_applicable", "remarks": "N/A from CEO Excel tracker", "round_log": []}

    # Pure single date string -> treat as planned target_date
    single_iso = _parse_excel_date_iso(txt, fallback_year=fallback_year)
    if single_iso:
        return {"target_date": single_iso, "status": "not_started", "round_log": []}

    # Tokenize chronological events: REV SENT, RE-SENT, SENT, CMMTED/COMMENTED/REJECTED, APPRD/APPROVED
    pattern = re.compile(
        r"(REV\.?\s*SENT|RE[\-\s]?SENT|SENT(?:\s+ON)?|CMMTED|COMMENTED|CMTD|REJECTED|APPRD(?:\s+ON)?|APPROVED(?:\s+ON)?|APP\.?)\s*[:\-–]?\s*(\d{1,2}[./\-]\d{1,2}(?:[./\-]\d{2,4})?)",
        re.I,
    )
    matches = list(pattern.finditer(txt))
    if not matches:
        # Unstructured remark (e.g. 'AWAITS' or custom text)
        if "AWAIT" in up:
            return {"status": "awaiting_details", "remarks": txt, "round_log": []}
        return {"remarks": txt, "round_log": []}

    round_log: List[Dict[str, Any]] = []
    cur_round = 1
    last_sent: Optional[str] = None
    last_approved: Optional[str] = None
    last_event = ""

    for m in matches:
        verb_u = re.sub(r"\s+", " ", m.group(1).upper()).strip()
        raw_d = m.group(2).strip()
        iso_d = _parse_excel_date_iso(raw_d, fallback_year=fallback_year) or raw_d
        if verb_u.startswith(("REV", "RE-", "RE ")):
            cur_round += 1
            ev = "rev_sent"
            lbl = "Rev Sent"
            last_sent = iso_d
        elif verb_u.startswith("SENT"):
            ev = "sent"
            lbl = "Sent"
            last_sent = iso_d
        elif verb_u.startswith(("CMM", "COM", "CMT", "REJ")):
            ev = "commented"
            lbl = "Commented"
        else:
            ev = "approved"
            lbl = "Approved"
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
    Extracts colorway display strings + Pantone TCX/TPG codes from CEO Excel 'CLOUR' column.
    Detects whether ALL body colors are Real White (auto-N/A Lab Dip).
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

    pantone_matches = list(re.finditer(r"([A-Za-z][A-Za-z0-9 /\-']{1,36}?)\s*[:\-]?\s*(\d{2}\s*-\s*\d{4}\s*(?:TCX|TPG|TPX))", joined, re.I))
    for pm in pantone_matches:
        cname = re.sub(r"\s+", " ", pm.group(1)).strip(" /:-,()")
        # Trim leading connectors like 'Solid:', 'Knee Print on', 'Shirt:'
        cname = re.sub(r"^(?:solid|shirt|top|bottom|leggings?|shorts?|body|shell|knee print on|aop on)\s*[:\-]?\s*", "", cname, flags=re.I).strip() or pm.group(1).strip()
        pcode = re.sub(r"\s*-\s*", "-", pm.group(2).upper())
        pcode = re.sub(r"\s+", " ", pcode).strip()
        key = (cname.lower(), pcode.lower())
        if key not in seen_ld:
            seen_ld.add(key)
            lab_dip_cws.append({"color_name": cname, "pantone_code": pcode, "notes": "From CEO Excel tracker"})
            strike_off_cws.append({"color_name": cname, "pantone_code": pcode, "notes": f"Print/AOP combo ({cname})"})
            colors_display.append(f"{cname} ({pcode})")

    if not colors_display:
        for ln in lines[:4]:
            clean_ln = re.sub(r"\s+", " ", ln).strip()
            if clean_ln and clean_ln not in colors_display:
                colors_display.append(clean_ln[:90])

    # Check if purely Real White / White with ZERO Pantone dyed body shades
    low_all = joined.lower()
    is_real_white_only = (
        ("real white" in low_all or "optic white" in low_all)
        and len(lab_dip_cws) == 0
        and not any(k in low_all for k in ("black", "navy", "pink", "blue", "green", "red", "yellow", "grey", "gray", "melange", "beige", "brown", "purple", "lilac", "olive"))
    )
    return colors_display, lab_dip_cws, strike_off_cws, is_real_white_only


def _extract_embedded_images_by_row(ws) -> Dict[int, bytes]:
    """
    Extracts embedded garment images anchored to each 1-indexed row in an openpyxl worksheet.
    When a row has multiple images, selects the largest clean image and studio-frames it as PNG.
    """
    candidates_by_row: Dict[int, List[Tuple[int, bytes]]] = {}
    for img in getattr(ws, "_images", []) or []:
        try:
            anchor = getattr(img, "anchor", None)
            if not anchor or not hasattr(anchor, "_from"):
                continue
            r_idx = int(anchor._from.row) + 1  # 1-indexed Excel row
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


def parse_ceo_excel_tracker(raw_bytes: bytes, filename: str) -> Optional[Dict[str, Any]]:
    """
    Detects and parses a CEO/Merchandising Master Excel Tracker workbook (e.g. Woolworth Kids & Infants)
    complete with embedded garment photos, Pantone TCX colorways, multi-round stage history,
    Wiinvel packaging notes, buyer extension windows, and optional factory production schedules.
    Returns None if the workbook is not a merchandising tracker sheet (falls back to commercial PO Excel parser).
    """
    try:
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=True)
    except Exception:
        return None

    try:
        target_ws = None
        header_row_idx = None
        col_map: Dict[str, int] = {}

        # Find the worksheet and header row matching a merchandising tracker
        for ws in wb.worksheets:
            for r in range(1, min(ws.max_row, 15) + 1):
                row_hdrs = {c: _norm_header(ws.cell(r, c).value) for c in range(1, min(ws.max_column, 50) + 1)}
                vals = [v for v in row_hdrs.values() if v]
                joined = " | ".join(vals)
                has_order = any(k in joined for k in ("ORDER NO", "PO NO", "STYLE NO", "PDM"))
                has_desc = any(k in joined for k in ("DESCRIPTION", "STYLE NAME", "GARMENT"))
                has_tracker_cols = sum(
                    1
                    for kw in (
                        "FABRIC",
                        "DEL DATE",
                        "FIT SAMPLE",
                        "STRIKE OFF",
                        "WIINVEL",
                        "LAY-OUT",
                        "LAYOUT",
                        "PPS",
                        "L/D",
                        "LAB DIP",
                        "FABRIC IN-HOUSE",
                    )
                    if kw in joined
                )
                if has_order and has_desc and has_tracker_cols >= 3:
                    target_ws = ws
                    header_row_idx = r
                    # Map canonical logical keys -> 1-indexed column number
                    for col_i, h in row_hdrs.items():
                        if not h:
                            continue
                        if ("ORDER NO" in h or "PO NO" in h or "ORDER #" in h) and "order_no" not in col_map:
                            col_map["order_no"] = col_i
                        elif "WGR" in h and "wgr" not in col_map:
                            col_map["wgr"] = col_i
                        elif ("DESCRIPTION" in h or "STYLE NAME" in h) and "description" not in col_map:
                            col_map["description"] = col_i
                        elif h == "SIZE" or "SIZE RANGE" in h:
                            col_map.setdefault("size", col_i)
                        elif h in ("QTY", "QUANTITY", "PCS", "ORDER QTY") or ("QTY" in h and "qty" not in col_map):
                            col_map["qty"] = col_i
                        elif ("DEL DATE" in h or "HANDOVER" in h or "SHIP DATE" in h) and "del_date" not in col_map:
                            col_map["del_date"] = col_i
                        elif ("CLOUR" in h or "COLOUR" in h or "COLOR" in h) and "color" not in col_map:
                            col_map["color"] = col_i
                        elif "FABRIC SPEC" in h or (h == "FABRIC" and "fabric" not in col_map):
                            col_map["fabric"] = col_i
                        elif "WIINVEL" in h or "PACKING" in h or "PACKAGING" in h:
                            col_map.setdefault("packaging", col_i)
                        elif "PO RECD" in h:
                            col_map["po_recd"] = col_i
                        elif "ARTWORK RECD" in h:
                            col_map["artwork_recd"] = col_i
                        elif "LAY-OUT" in h or "LAYOUT" in h:
                            col_map["layout_recd"] = col_i
                        elif "FIT SAMPLE" in h or h == "FIT":
                            col_map["fit_sample"] = col_i
                        elif h == "L/D" or "LAB DIP" in h or "LABDIP" in h:
                            col_map["lab_dip"] = col_i
                        elif "ARTWORK CAD" in h or "CAD" == h:
                            col_map["artwork_cad"] = col_i
                        elif "STRIKE OFF" in h or "STRIKE-OFF" in h:
                            col_map["strike_off"] = col_i
                        elif h == "PPS" or "PP SAMPLE" in h:
                            col_map["pp_sample"] = col_i
                        elif "PHOTO SAMPLE" in h:
                            col_map["photo_sample"] = col_i
                        elif "TESTING" in h or "TEST SAMPLE" in h:
                            col_map["testing_sample"] = col_i
                        elif "FABRIC IN-HOUSE" in h or "FABRIC INHOUSE" in h:
                            col_map["fabric_inhouse"] = col_i
                        elif "FABRIC INSPECTION" in h:
                            col_map["fabric_inspection"] = col_i
                        elif "SIZESET" in h or "SIZE SET" in h:
                            col_map["sizeset"] = col_i
                        elif h == "PCD":
                            col_map["pcd"] = col_i
                        elif "PRINTING" in h and "EMBROIDERY" in h:
                            col_map["printing_embroidery"] = col_i
                        elif "HAND EMB" in h or "STONE" in h:
                            col_map["hand_emb_stone"] = col_i
                        elif "SEWING" in h:
                            col_map["sewing"] = col_i
                        elif "FINISHING" in h:
                            col_map["finishing"] = col_i
                        elif "FINAL INSPECTION" in h:
                            col_map["final_inspection"] = col_i
                        elif h == "ETD":
                            col_map["etd"] = col_i
                        elif "REQUESTED SHIPMENT" in h or "EXTENDED SHIP" in h:
                            col_map["requested_shipment_window"] = col_i
                        elif "REQUESTED DAYS" in h or "EXTENSION DAYS" in h:
                            col_map["requested_extension_days"] = col_i
                        elif "FOB" in h:
                            col_map.setdefault("fob", col_i)
                    break
            if target_ws is not None:
                break

        if target_ws is None or header_row_idx is None:
            return None

        images_by_row = _extract_embedded_images_by_row(target_ws)

        def _cell(r_i: int, key: str) -> Any:
            ci = col_map.get(key)
            return target_ws.cell(r_i, ci).value if ci else None

        styles_parsed: List[Dict[str, Any]] = []
        all_ship_dates: List[str] = []
        all_order_dates: List[str] = []
        all_colors: List[str] = []
        all_sizes: List[str] = []
        all_triggered_po: Dict[str, Dict[str, str]] = {}
        total_pieces_all = 0
        images_matched = 0
        ext_delayed_count = 0
        sample_descs: List[str] = []

        for r_i in range(header_row_idx + 1, target_ws.max_row + 1):
            ord_raw = _clean_text(_cell(r_i, "order_no"))
            desc_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "description"))).strip()
            if not ord_raw and not desc_raw:
                continue
            if ord_raw.upper().startswith("TOTAL") or desc_raw.upper().startswith("TOTAL"):
                continue

            # Clean numeric float order IDs like '40921300.0' -> '40921300'
            order_no = re.sub(r"\.0$", "", ord_raw).strip() or f"ROW-{r_i}"
            wgr_val = re.sub(r"\.0$", "", _clean_text(_cell(r_i, "wgr"))).strip()
            sample_descs.append(desc_raw)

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

            # Detect cross-order shared fabric/AOP reference (e.g. "same fabric and AOP as order 43914500")
            shared_fabric_ref = ""
            sf_m = re.search(r"(same\s+(?:fabric|aop|print|quality)[^\n.;]{0,80}(?:order\s*#?\s*\d{5,10}|style\s*[A-Z0-9\-]+))", fabric_raw, re.I)
            if not sf_m:
                sf_m = re.search(r"(same\s+as\s+order\s*#?\s*\d{5,10})", fabric_raw, re.I)
            if sf_m:
                shared_fabric_ref = re.sub(r"\s+", " ", sf_m.group(1)).strip()

            # Packaging / Wiinvel notes
            pack_raw = re.sub(r"\s+", " ", _clean_text(_cell(r_i, "packaging"))).strip()
            if qty_split_note:
                pack_raw = f"{pack_raw} · {qty_split_note}".strip(" ·")

            # License / special flags from Description (e.g. 'Lizenz Peanuts #252213', 'TESTAUFTRAG', 'ADVERTISEMENT WP10')
            licensor = ""
            license_name = ""
            lic_m = re.search(r"(?:Lizenz|License|Licence)\s+([A-Za-z0-9 &'\-]+?(?:\s*#\d+)?)(?:[,;\n]|$)", desc_raw, re.I)
            if lic_m:
                license_name = lic_m.group(1).strip()
                licensor = re.sub(r"\s*#\d+.*$", "", license_name).strip()

            # Buyer inputs readiness (PO, PDM, Artwork, Lay-out, Main Label, Trims)
            po_in = _parse_input_readiness_cell(_cell(r_i, "po_recd"), fallback_year=ref_year)
            if not _cell(r_i, "po_recd"):
                po_in = {"status": "recd", "note": f"Order {order_no} in CEO tracker"}
            art_in = _parse_input_readiness_cell(_cell(r_i, "artwork_recd"), fallback_year=ref_year)
            lay_in = _parse_input_readiness_cell(_cell(r_i, "layout_recd"), fallback_year=ref_year)
            inputs_readiness = {
                "po": po_in,
                "pdm": {"status": "recd", "note": "Specs imported from CEO Excel tracker"},
                "artwork": art_in,
                "layout": lay_in,
                "main_label": {"status": lay_in["status"], "note": lay_in["note"] or "Confirm buyer hangtag/label layout"},
                "trims_details": {"status": "recd" if pack_raw else "pending", "note": pack_raw[:90] if pack_raw else "Verify packing trims"},
            }

            # Merchandising stage overrides (multi-round SENT/CMMTED/REV SENT/APPRD + dates)
            checkpoint_overrides: Dict[str, Dict[str, Any]] = {}
            stage_col_keys = [
                ("fit_sample", "fit_sample"),
                ("lab_dip", "lab_dip"),
                ("artwork_cad", "artwork_cad"),
                ("strike_off", "strike_off"),
                ("fabric_inhouse", "fabric_inhouse"),
                ("pp_sample", "pp_sample"),
                ("sizeset", "sizeset"),
                ("photo_sample", "photo_sample"),
                ("testing_sample", "testing_sample"),
            ]
            for st_key, c_key in stage_col_keys:
                parsed_cp = parse_round_history_cell(_cell(r_i, c_key), fallback_year=ref_year)
                if parsed_cp:
                    checkpoint_overrides[st_key] = parsed_cp

            # Optional Collapsible Factory Production Schedule (Cols V–AE)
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

            combined_txt_l = f"{desc_raw} {color_raw} {fabric_clean}".lower()
            if (
                "artwork_cad" in checkpoint_overrides
                or any(k in combined_txt_l for k in ("aop", "print", "motif", "graphic", "artwork", "lizenz", "license"))
            ):
                _add_opt("artwork_cad", "Artwork CAD", f"Print/AOP/Artwork CAD tracked for order {order_no}.")
            if "sizeset" in checkpoint_overrides or "sizeset" in factory_schedule:
                _add_opt("sizeset", "Size Set Sample", f"Size Set schedule tracked for order {order_no}.")
            if "photo_sample" in checkpoint_overrides:
                _add_opt("photo_sample", "Photo Sample (E-Com)", f"Photo Sample tracked for order {order_no}.")
            if any(k in combined_txt_l for k in ("embroid", "emb ", "applique", "appliqué", "patch", "rhinestone", "stone", "sequin")):
                _add_opt("embroidery_approval", "Embroidery / Rhinestone Strike-Off", f"Embroidery/embellishment detected on order {order_no}.")
            if licensor or "testauftrag" in combined_txt_l:
                _add_opt("nominated_lab_docs", "Compliance & Lab Docs", f"Licensed / Test order compliance on {order_no}.")

            auto_na: List[str] = []
            if is_real_white_only and "lab_dip" not in checkpoint_overrides:
                auto_na.append("lab_dip")
            if art_in["status"] == "na" and "strike_off" not in checkpoint_overrides and not any(k in combined_txt_l for k in ("aop", "print")):
                auto_na.append("strike_off")

            # Components & Compliance preview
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
            if licensor:
                compliance_rules.append(
                    {
                        "code": "LICENSE",
                        "title": f"{licensor} License Approval ({license_name})",
                        "detail": "Licensed artwork, hangtags, and trims require licensor approval before bulk.",
                        "severity": "high",
                    }
                )
            if "testauftrag" in combined_txt_l:
                compliance_rules.append(
                    {
                        "code": "TESTAUFTRAG",
                        "title": "Buyer Test Order (TESTAUFTRAG)",
                        "detail": "Flagged as a buyer test order in CEO tracking sheet — strict QA & sample verification required.",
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

            fob_val = 0.0
            raw_fob = _cell(r_i, "fob")
            if isinstance(raw_fob, (int, float)):
                fob_val = round(float(raw_fob), 2)

            styles_parsed.append(
                {
                    "style_code": order_no,
                    "pdm_number": order_no,
                    "style_name": desc_raw or f"Order {order_no}",
                    "garment_category": "Baby / Kids Knitwear" if "baby" in combined_txt_l else "Knitted Garment",
                    "season": "",
                    "department": "",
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

        buyer_name, division = _infer_buyer_and_division(filename, sample_descs)
        for st in styles_parsed:
            st["department"] = division or "Kids & Infants"

        earliest_ship = min(all_ship_dates) if all_ship_dates else None
        latest_ship = max(all_ship_dates) if all_ship_dates else None
        earliest_order = min(all_order_dates) if all_order_dates else None

        slug = re.sub(r"[^A-Z0-9]+", "-", f"{buyer_name.split()[0]}-{division or 'TRACKER'}".upper()).strip("-")[:32]
        po_number = f"XLS-{slug}"

        warnings: List[Dict[str, str]] = [
            {
                "severity": "medium",
                "title": f"CEO Excel Tracker Import ({len(styles_parsed)} Orders · {images_matched} Garment Photos Extracted)",
                "clause": f"Imported {len(styles_parsed)} live {buyer_name} styles totaling {total_pieces_all:,} pcs with Pantone colorways, Wiinvel packaging notes, buyer inputs (PO / Artwork / Lay-out), multi-round stage history, and optional factory production dates.",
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
            "order_phase": f"CEO Master Tracker ({len(styles_parsed)} orders)",
            "buyer_name": buyer_name,
            "brand_name": division or buyer_name,
            "po_number": po_number,
            "revision_number": "00",
            "order_date": earliest_order,
            "earliest_shipment_date": earliest_ship,
            "latest_shipment_date": latest_ship,
            "currency": "EUR" if "woolworth" in buyer_name.lower() or "kik" in buyer_name.lower() or "c&a" in buyer_name.lower() else "USD",
            "payment_terms": "Imported from CEO Master Excel Tracker (FOB prices editable per style)",
            "agent_name": "",
            "port_of_loading": "",
            "forwarder": "",
            "style_code": styles_parsed[0]["style_code"],
            "style_name": f"{buyer_name} — {division or 'Master Tracker'} ({len(styles_parsed)} Orders)",
            "season": division or "Master Book",
            "hs_code": "",
            "fabric_description": styles_parsed[0]["fabric_description"],
            "colors": all_colors[:16],
            "sizes": all_sizes[:10],
            "total_pieces": total_pieces_all,
            "total_value": round(sum(s["total_value"] for s in styles_parsed), 2),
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
            "testing_requirements": "See individual imported orders (TESTAUFTRAG / License / Woolworth QA requirements).",
            "packing_and_label_notes": f"Wiinvel packaging specs imported per style ({sum(1 for s in styles_parsed if s['packaging_notes'])}/{len(styles_parsed)} styles populated).",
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
