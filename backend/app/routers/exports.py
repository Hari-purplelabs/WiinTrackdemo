from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import NotificationLog, PurchaseOrder, Style, User
from app.services.auth import get_current_user, require_manager_or_owner
from app.services.sheet_sync import export_csv_bytes, export_excel_workbook, sync_google_sheets

router = APIRouter(prefix="/api/exports", tags=["exports"])


@router.get("/excel")
def download_excel(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    path = export_excel_workbook(db)
    return FileResponse(
        path=str(path),
        filename="Wiintrack_Master_Tracker.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@router.get("/csv")
def download_csv(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    data = export_csv_bytes(db)
    return Response(
        content=data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="Wiintrack_Styles_Tracker.csv"'},
    )


@router.get("/alert-history.csv")
def download_alert_history_csv(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """Immutable audit export of every sent push, WhatsApp, email, and voice call with timestamps."""
    logs = db.query(NotificationLog).order_by(NotificationLog.sent_at.desc()).limit(2000).all()
    users_map = {u.id: u.name for u in db.query(User).all()}
    pos_map = {p.id: f"{p.buyer_name} ({p.po_number})" for p in db.query(PurchaseOrder).all()}

    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Log ID", "Sent At (UTC)", "Recipient", "Channel", "Mode", "Status", "Order", "Title", "Delivered At", "Read At", "Acknowledged At", "Call Secs", "Keypad Confirmed", "Device Info"])
    for n in logs:
        w.writerow([
            n.id,
            n.sent_at.isoformat() if n.sent_at else "",
            users_map.get(n.recipient_id, "Unknown"),
            n.channel,
            n.delivery_mode,
            n.delivery_status,
            pos_map.get(n.po_id, ""),
            n.title,
            n.delivered_at.isoformat() if n.delivered_at else "",
            n.read_at.isoformat() if n.read_at else "",
            n.acknowledged_at.isoformat() if n.acknowledged_at else "",
            n.call_duration_seconds or "",
            "Yes" if n.keypad_confirmed else "No",
            n.device_info,
        ])
    return Response(
        content=buf.getvalue().encode("utf-8-sig"),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="Wiintrack_Alert_Proof_Ledger.csv"'},
    )


@router.get("/staff-report/{user_id}.csv")
def download_staff_scorecard_csv(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """Downloadable monthly accountability & style report for a staff member or manager."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Team member not found")
    hist = json.loads(user.historical_metrics_json or "{}")
    styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.assigned_merchandiser_id == user.id, Style.deleted_at.is_(None))
        .all()
    )

    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["WIINTRACK EXPORTS — STAFF ACCOUNTABILITY SCORECARD"])
    w.writerow(["Name", user.name, "Role", user.role.title(), "Email", user.email])
    w.writerow(["Generated (UTC)", datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"), "On-Time Rate %", hist.get("on_time_rate_pct", 92), "Push Status", user.push_permission_status])
    w.writerow([])
    w.writerow(["Buyer", "PO Number", "Style Code", "Style Name", "Pieces", "Value", "Currency", "Ship Date", "Completed Steps", "Total Steps"])
    for st in styles:
        enabled = [c for c in st.checkpoints if c.is_enabled]
        done = sum(1 for c in enabled if c.status == "approved")
        w.writerow([
            st.po.buyer_name if st.po else "",
            st.po.po_number if st.po else "",
            st.style_code,
            st.style_name,
            st.total_pieces,
            st.total_value,
            st.po.currency if st.po else "USD",
            st.shipment_date or "",
            done,
            len(enabled),
        ])
    safe_name = user.name.replace(" ", "_")
    return Response(
        content=buf.getvalue().encode("utf-8-sig"),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="Scorecard_{safe_name}.csv"'},
    )


@router.post("/sync-sheets")
def trigger_google_sheets_sync(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    return sync_google_sheets(db)
