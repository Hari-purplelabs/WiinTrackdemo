"""
Dual-Mode Sheet Export & Live Sync Service (v3 — CEO Master Tracker Layout + Embedded Garment Photos).

Upgrades:
- Tab 1: CEO Master Tracker (1 row per Style — mirrors Wiintrack CEO's exact familiar sheet layout:
  Order No, WGR, Buyer & Description, Embedded Garment Image, Size, Qty, Del Date - PO,
  Colour / Pantone TCX, Fabric Specification, Wiinvel / Packaging Notes, PO / Artwork / Lay-out Recd,
  Merchandising Stages with multi-round SENT / CMMTED / REV SENT / APPRD history, Optional Factory
  Schedule group PCD -> ETD, Requested Shipment Window & Requested Days, Merchandiser, Manager, Remarks)
- Tab 2: Purchase Orders Summary (1 row per PO with native currency + pieces + value)
- Tab 3: Sub-PO Split Shipments
- Runs safely in FastAPI BackgroundTasks via export_excel_in_background() with a thread lock.
"""

from __future__ import annotations

import csv
import io
import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import Workbook
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Alignment, Font, PatternFill
from PIL import Image as PILImage
from sqlalchemy.orm import Session, selectinload

from app.config import EXPORTS_DIR
from app.database import SessionLocal
from app.models import AppSettings, Checkpoint, PurchaseOrder, Style, User
from app.services.storage import read_media_url_bytes

_EXPORT_LOCK = threading.Lock()

# Core Pre-Production Merchandising Stages (mirroring CEO's sheet + Tiruppur workflow)
MERCH_STAGE_COLUMNS = [
    ("fit_sample", "FIT SAMPLE"),
    ("lab_dip", "L/D"),
    ("artwork_cad", "ARTWORK CAD"),
    ("strike_off", "STRIKE OFF"),
    ("trims_labels", "MAIN LABEL & TRIMS"),
    ("embroidery_approval", "EMBROIDERY"),
    ("fabric_inhouse", "FABRIC IN-HOUSE"),
    ("pp_sample", "PPS"),
    ("photo_sample", "PHOTO SAMPLE"),
    ("testing_sample", "TESTING"),
    ("ship_sample", "SHIP SAMPLE"),
]

# Optional Post-Merchandising Factory Schedule Columns (Cols V–AE from CEO's sheet)
FACTORY_SCHEDULE_COLUMNS = [
    ("fabric_inhouse_plan", "FABRIC IN-HOUSE PLAN"),
    ("fabric_inspection", "FABRIC INSPECTION"),
    ("sizeset", "SIZESET"),
    ("pcd", "PCD"),
    ("printing_embroidery", "PRINTING / EMBROIDERY"),
    ("hand_emb_stone", "HAND EMB / STONE"),
    ("sewing", "SEWING"),
    ("finishing", "FINISHING"),
    ("final_inspection", "FINAL INSPECTION"),
    ("etd", "ETD"),
]


def _fmt_dmy(val: datetime | str | None, short_dm: bool = False) -> str:
    if not val:
        return ""
    if isinstance(val, datetime):
        return val.strftime("%d/%m") if short_dm else val.strftime("%d.%m.%y")
    s = str(val).strip()
    if len(s) >= 10:
        try:
            dt = datetime.strptime(s[:10], "%Y-%m-%d")
            return dt.strftime("%d/%m") if short_dm else dt.strftime("%d.%m.%y")
        except ValueError:
            return s
    return s


def _format_round_log(cp: Checkpoint) -> str:
    """Formats multi-round stage trail exactly like CEO's sheet: 'SENT - 01/07 · CMMTED - 09/07 · REV SENT - 14/07 · APPRD - 31/07'."""
    try:
        entries = json.loads(getattr(cp, "round_log_json", "[]") or "[]")
    except Exception:
        entries = []
    if not entries or not isinstance(entries, list):
        return ""
    ev_map = {
        "sent": "SENT",
        "commented": "CMMTED",
        "rev_sent": "REV SENT",
        "approved": "APPRD",
    }
    parts: List[str] = []
    for item in entries:
        ev = ev_map.get(str(item.get("event") or "").lower(), str(item.get("label") or "").upper())
        d_str = str(item.get("raw_date") or "").strip() or _fmt_dmy(item.get("date"), short_dm=True)
        if ev and d_str:
            parts.append(f"{ev} - {d_str}")
        elif ev:
            parts.append(ev)
    return " · ".join(parts)


def _format_checkpoint_cell(cp: Checkpoint | None) -> str:
    if not cp or not cp.is_enabled:
        return "N/A"
    if cp.status == "not_applicable":
        return "N/A"
    if cp.status == "awaiting_details":
        return "A/W DETAILS"

    rl_str = _format_round_log(cp)
    if rl_str:
        if cp.status == "waiting_external":
            return f"{rl_str} (Waiting {cp.external_party or 'Buyer'})"
        if cp.status == "rejected":
            return f"{rl_str} · Redo: {_fmt_dmy(cp.target_date) or 'TBD'}"
        return rl_str

    if cp.is_sample_stage:
        if cp.status == "approved":
            s_txt = _fmt_dmy(cp.sent_at, short_dm=True)
            a_txt = _fmt_dmy(cp.completed_at, short_dm=True)
            if s_txt and a_txt:
                return f"SENT - {s_txt} · APPRD - {a_txt}"
            return f"APPRD - {a_txt}" if a_txt else "APPROVED"
        if cp.status == "waiting_external":
            s_txt = _fmt_dmy(cp.sent_at or cp.external_wait_since, short_dm=True)
            return f"SENT - {s_txt} (Waiting {cp.external_party or 'Buyer'})" if s_txt else f"Waiting ({cp.external_party or 'Buyer'})"
        if cp.status == "rejected":
            return f"CMMTED / REJECTED (R{cp.revision_round}) · Redo: {_fmt_dmy(cp.target_date) or 'TBD'}"
        return _fmt_dmy(cp.target_date) if cp.target_date else "Pending Date"

    if cp.status == "approved":
        return f"DONE {_fmt_dmy(cp.completed_at)}" if cp.completed_at else "DONE"
    if cp.status == "rejected":
        return f"REJECTED (R{cp.revision_round})"
    if cp.status == "waiting_external":
        return f"Waiting ({cp.external_party or 'External'})"
    return _fmt_dmy(cp.target_date) if cp.target_date else "Pending Date"


def _fmt_input_cell(inputs: Dict[str, Any], key: str) -> str:
    item = inputs.get(key) or {}
    st = str(item.get("status") or "recd").lower()
    note = str(item.get("note") or "").strip()
    if st == "na":
        return "N/A"
    if st == "pending":
        return note if note else "AWAITS"
    if st == "test_copy":
        return f"TEST COPY ({note})" if note else "TEST COPY"
    return note if note else "RECD"


def build_style_tracker_rows(db: Session, include_image_urls: bool = False) -> Tuple[List[str], List[List[Any]], List[Optional[str]]]:
    """
    1 row per Style — matches CEO's Master Excel Tracker layout (Order/Spec Master -> Buyer Inputs ->
    Pre-Production Merchandising Stages -> Optional Factory Schedule -> Buyer Extension -> Ownership).
    """
    headers = (
        [
            "S.NO",
            "ORDER NO / STYLE",
            "WGR",
            "BUYER",
            "DESCRIPTION",
            "IMAGE",
            "SIZE",
            "QTY",
            "DEL DATE - PO",
            "COLOUR / PANTONE",
            "FABRIC SPECIFICATION",
            "WIINVEL / PACKING NOTES",
            "PO RECD",
            "ARTWORK RECD",
            "LAY-OUT RECD",
        ]
        + [lbl for _, lbl in MERCH_STAGE_COLUMNS]
        + [lbl for _, lbl in FACTORY_SCHEDULE_COLUMNS]
        + [
            "REQUESTED SHIPMENT WINDOW",
            "REQUESTED DAYS",
            "FOB",
            "ORDER VALUE",
            "CURRENCY",
            "MERCHANDISER",
            "MANAGER",
            "STATUS",
            "REMARKS & DELAYS",
            "LAST UPDATED (UTC)",
        ]
    )

    users_by_id = {u.id: u.name for u in db.query(User).all()}
    styles = (
        db.query(Style)
        .options(
            selectinload(Style.po),
            selectinload(Style.checkpoints).selectinload(Checkpoint.photos),
        )
        .filter(Style.deleted_at.is_(None))
        .order_by(Style.shipment_date.asc(), Style.id.desc())
        .all()
    )

    rows: List[List[Any]] = []
    thumb_urls: List[Optional[str]] = []
    sno = 0
    for st in styles:
        po = st.po
        if not po or po.deleted_at is not None:
            continue
        sno += 1
        cps_by_key = {cp.stage_key: cp for cp in st.checkpoints}
        colors = "\n".join(json.loads(st.colors_json or po.colors_json or "[]"))
        sizes = ", ".join(json.loads(st.sizes_json or po.sizes_json or "[]"))
        try:
            inputs = json.loads(st.inputs_readiness_json or "{}")
        except Exception:
            inputs = {}
        try:
            factory_sched = json.loads(getattr(st, "factory_schedule_json", "{}") or "{}")
            if not isinstance(factory_sched, dict):
                factory_sched = {}
        except Exception:
            factory_sched = {}

        remarks_parts = []
        if getattr(st, "shared_fabric_ref", ""):
            remarks_parts.append(f"[Shared Fabric] {st.shared_fabric_ref}")
        for cp in st.checkpoints:
            if cp.delay_reason_note:
                remarks_parts.append(f"[{cp.stage_label} Delay: {cp.delay_reason_category}] {cp.delay_reason_note}")
            elif cp.remarks and not _format_round_log(cp):
                remarks_parts.append(f"[{cp.stage_label}] {cp.remarks}")

        pack_txt = (getattr(st, "packaging_notes", "") or "").strip() or (po.packing_and_label_notes or "").strip()
        fab_txt = st.fabric_description or po.fabric_description or ""
        if getattr(st, "shared_fabric_ref", "") and st.shared_fabric_ref.lower() not in fab_txt.lower():
            fab_txt = f"{fab_txt}\n({st.shared_fabric_ref})".strip()

        row: List[Any] = [
            sno,
            st.pdm_number or st.style_code or po.po_number,
            st.wgr or "",
            po.buyer_name,
            st.style_name,
            "",  # IMAGE cell (embedded PNG inserted by export_excel_workbook when available)
            sizes,
            st.total_pieces,
            _fmt_dmy(st.shipment_date or po.earliest_shipment_date),
            colors,
            fab_txt,
            pack_txt,
            _fmt_input_cell(inputs, "po"),
            _fmt_input_cell(inputs, "artwork"),
            _fmt_input_cell(inputs, "layout"),
        ]
        for key, _ in MERCH_STAGE_COLUMNS:
            row.append(_format_checkpoint_cell(cps_by_key.get(key)))
        for fs_key, _ in FACTORY_SCHEDULE_COLUMNS:
            fs_val = factory_sched.get(fs_key)
            if not fs_val and fs_key == "fabric_inhouse_plan" and "fabric_inhouse" in cps_by_key:
                fs_val = cps_by_key["fabric_inhouse"].target_date
            elif not fs_val and fs_key == "sizeset" and "sizeset" in cps_by_key:
                fs_val = cps_by_key["sizeset"].target_date
            row.append(_fmt_dmy(fs_val) if fs_val else "")

        row.extend(
            [
                getattr(st, "requested_shipment_window", "") or "",
                getattr(st, "requested_extension_days", None) if getattr(st, "requested_extension_days", None) is not None else "",
                round(float(st.fob_price or 0.0), 2),
                round(st.total_value or 0.0, 2),
                po.currency,
                users_by_id.get(st.assigned_merchandiser_id or po.assigned_merchandiser_id, "Unassigned"),
                users_by_id.get(st.assigned_manager_id or po.assigned_manager_id, "Unassigned"),
                st.status.replace("_", " ").title(),
                " ; ".join(remarks_parts),
                (st.updated_at or datetime.now(timezone.utc)).strftime("%Y-%m-%d %H:%M"),
            ]
        )
        rows.append(row)
        thumb_urls.append(st.thumbnail_url if include_image_urls else None)

    return headers, rows, thumb_urls


def export_excel_workbook(db: Session) -> Path:
    with _EXPORT_LOCK:
        headers, rows, thumb_urls = build_style_tracker_rows(db, include_image_urls=True)
        wb = Workbook()
        ws = wb.active
        ws.title = "CEO Master Tracker"

        # Distinct header color groups: Master/Specs (charcoal), Merchandising Core (warm slate), Optional Factory Schedule (steel blue)
        master_fill = PatternFill(start_color="1C1917", end_color="1C1917", fill_type="solid")
        merch_fill = PatternFill(start_color="9A3412", end_color="9A3412", fill_type="solid")
        factory_fill = PatternFill(start_color="334155", end_color="334155", fill_type="solid")
        header_font = Font(color="FFFFFF", bold=True, size=10)
        pending_fill = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
        approved_fill = PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid")
        rejected_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")

        merch_start_col = 16
        merch_end_col = merch_start_col + len(MERCH_STAGE_COLUMNS) - 1
        factory_start_col = merch_end_col + 1
        factory_end_col = factory_start_col + len(FACTORY_SCHEDULE_COLUMNS) + 1  # incl. Requested Window & Days

        ws.append(headers)
        ws.row_dimensions[1].height = 30
        for col_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=1, column=col_idx)
            if merch_start_col <= col_idx <= merch_end_col:
                cell.fill = merch_fill
            elif factory_start_col <= col_idx <= factory_end_col:
                cell.fill = factory_fill
            else:
                cell.fill = master_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

        # Freeze top header + first 5 identity columns (just like CEO's sheet!)
        ws.freeze_panes = "G2"

        embedded_count = 0
        for r_idx, row in enumerate(rows, start=2):
            ws.append(row)
            thumb_url = thumb_urls[r_idx - 2] if (r_idx - 2) < len(thumb_urls) else None
            has_embedded = False
            if thumb_url and embedded_count < 80:
                img_bytes = read_media_url_bytes(thumb_url)
                if img_bytes:
                    try:
                        pil_img = PILImage.open(io.BytesIO(img_bytes)).convert("RGBA")
                        pil_img.thumbnail((64, 64))
                        buf = io.BytesIO()
                        pil_img.save(buf, format="PNG")
                        buf.seek(0)
                        xl_img = XLImage(buf)
                        xl_img.width = 54
                        xl_img.height = 54
                        ws.add_image(xl_img, f"F{r_idx}")
                        has_embedded = True
                        embedded_count += 1
                    except Exception:
                        pass
            if has_embedded:
                ws.row_dimensions[r_idx].height = 48

            for c_idx, val in enumerate(row, start=1):
                cell = ws.cell(row=r_idx, column=c_idx)
                cell.alignment = Alignment(vertical="top", wrap_text=True)
                s = str(val)
                if "APPRD" in s or "APPROVED" in s or s.startswith("DONE "):
                    cell.fill = approved_fill
                elif "CMMTED" in s and "APPRD" not in s or "REJECTED" in s:
                    cell.fill = rejected_fill
                elif "Pending Date" in s or s == "AWAITS":
                    cell.fill = pending_fill

        for col in ws.columns:
            letter = col[0].column_letter
            if letter == "F":
                ws.column_dimensions[letter].width = 11
                continue
            max_len = min(max(len(str(c.value or "").splitlines()[0] if str(c.value or "") else "") for c in col), 34)
            ws.column_dimensions[letter].width = max(max_len + 3, 12)

        # Sheet 2: Purchase Orders Summary
        ws2 = wb.create_sheet("Purchase Orders Summary")
        ws2.append(["PO ID", "Status", "Doc Type", "Buyer", "PO Number", "Rev", "Styles", "Total Pcs", "Total Value", "Currency", "Order Date", "Earliest Ship", "Port / Incoterms"])
        for cell in ws2[1]:
            cell.fill = master_fill
            cell.font = header_font
        pos = (
            db.query(PurchaseOrder)
            .options(selectinload(PurchaseOrder.styles), selectinload(PurchaseOrder.sub_pos))
            .filter(PurchaseOrder.deleted_at.is_(None))
            .all()
        )
        for po in pos:
            ws2.append([po.id, po.status, po.document_type, po.buyer_name, po.po_number, po.revision_number, len([s for s in po.styles if s.deleted_at is None]), po.total_pieces, round(po.total_value or 0.0, 2), po.currency, po.order_date or "", po.earliest_shipment_date or "", po.port_of_loading])

        # Sheet 3: Sub-PO / Split Shipment Breakdown
        ws3 = wb.create_sheet("Sub-PO Split Shipments")
        ws3.append(["Master PO", "Buyer", "Style", "Sub-PO / Entity", "Destination", "Ship Date", "Incoterms", "Cartons", "Total Pcs", "Net Value", "Currency", "Notes"])
        for cell in ws3[1]:
            cell.fill = master_fill
            cell.font = header_font
        for po in pos:
            for sp in po.sub_pos:
                ws3.append([po.po_number, po.buyer_name, po.style_name, sp.sub_po_number, sp.destination, sp.shipment_date or "", sp.incoterms, sp.cartons, sp.total_pieces, sp.net_value, po.currency, sp.notes])

        out_path = EXPORTS_DIR / "Wintrack_Master_Tracker.xlsx"
        wb.save(out_path)
        return out_path


def export_excel_in_background() -> None:
    """Safe non-blocking background task wrapper (creates its own DB session)."""
    db = SessionLocal()
    try:
        export_excel_workbook(db)
    except Exception:
        pass
    finally:
        db.close()


def export_csv_bytes(db: Session) -> bytes:
    headers, rows, _ = build_style_tracker_rows(db, include_image_urls=False)
    # Omit blank IMAGE column in plain CSV
    img_idx = headers.index("IMAGE") if "IMAGE" in headers else -1
    if img_idx >= 0:
        headers = headers[:img_idx] + headers[img_idx + 1 :]
        rows = [r[:img_idx] + r[img_idx + 1 :] for r in rows]
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(headers)
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8-sig")


def sync_google_sheets(db: Session) -> Dict[str, Any]:
    excel_path = export_excel_workbook(db)
    headers, rows, _ = build_style_tracker_rows(db, include_image_urls=False)

    app_cfg = db.query(AppSettings).first()
    integrations = json.loads(app_cfg.integrations_json or "{}") if app_cfg else {}
    sheet_id = integrations.get("google_sheets_id") or os.getenv("GOOGLE_SHEETS_SPREADSHEET_ID", "")
    sa_path = integrations.get("google_service_account_json") or os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "")

    if not sheet_id or not sa_path or not Path(sa_path).exists():
        return {
            "excel_synced": True,
            "excel_path": str(excel_path),
            "google_sheets_synced": False,
            "rows_exported": len(rows),
            "message": f"CEO Master Tracker Excel workbook updated cleanly ({len(rows)} style rows with garment thumbnails). Add Google Sheets ID + Service Account JSON in Settings to enable live cloud sync.",
        }

    try:
        from google.oauth2.service_account import Credentials  # type: ignore
        from googleapiclient.discovery import build  # type: ignore

        creds = Credentials.from_service_account_file(sa_path, scopes=["https://www.googleapis.com/auth/spreadsheets"])
        service = build("sheets", "v4", credentials=creds)
        body = {"values": [headers] + rows}
        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range="A1",
            valueInputOption="USER_ENTERED",
            body=body,
        ).execute()
        return {
            "excel_synced": True,
            "excel_path": str(excel_path),
            "google_sheets_synced": True,
            "spreadsheet_id": sheet_id,
            "rows_exported": len(rows),
            "message": f"Synced {len(rows)} style rows live to Google Sheets and local Excel.",
        }
    except Exception as exc:
        return {
            "excel_synced": True,
            "excel_path": str(excel_path),
            "google_sheets_synced": False,
            "rows_exported": len(rows),
            "message": f"Excel updated; Google Sheets push skipped ({exc}).",
        }
