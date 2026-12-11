from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Checkpoint, CheckpointHistory, NotificationLog, PurchaseOrder, Style, User
from app.schemas import OwnerAskReasonRequest
from app.services.auth import ensure_style_access, get_accessible_style_ids, get_accessible_user_ids, get_current_user, require_manager_or_owner
from app.services.escalation_engine import (
    compute_lag_hours,
    format_duration_human,
    record_notification,
    resolve_effective_assignee,
    run_escalation_sweep,
)

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


def _iso_utc(dt: Optional[datetime]) -> Optional[str]:
    if not dt:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


@router.get("")
def list_notification_proof_ledger(
    channel: Optional[str] = None,
    recipient_id: Optional[int] = None,
    po_id: Optional[int] = None,
    limit: int = 100,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = db.query(NotificationLog)
    allowed_uids = get_accessible_user_ids(db, current_user)
    allowed_sids = get_accessible_style_ids(db, current_user)
    if allowed_uids is not None:
        if allowed_sids:
            q = q.filter(
                (NotificationLog.recipient_id.in_(allowed_uids))
                | (NotificationLog.style_id.in_(allowed_sids))
            )
        else:
            q = q.filter(NotificationLog.recipient_id.in_(allowed_uids))
    if channel:
        q = q.filter(NotificationLog.channel == channel)
    if recipient_id:
        q = q.filter(NotificationLog.recipient_id == recipient_id)
    if po_id:
        q = q.filter(NotificationLog.po_id == po_id)

    logs = q.order_by(NotificationLog.sent_at.desc()).limit(limit).all()
    users_map = {u.id: u for u in db.query(User).all()}
    pos_map = {p.id: p for p in db.query(PurchaseOrder).all()}
    styles_map = {s.id: s for s in db.query(Style).all()}

    return {
        "logs": [
            {
                "id": n.id,
                "po_id": n.po_id,
                "style_id": n.style_id,
                "style_name": styles_map[n.style_id].style_name if n.style_id in styles_map else None,
                "po_number": pos_map[n.po_id].po_number if n.po_id in pos_map else None,
                "buyer_name": pos_map[n.po_id].buyer_name if n.po_id in pos_map else None,
                "checkpoint_id": n.checkpoint_id,
                "recipient_id": n.recipient_id,
                "recipient_name": users_map[n.recipient_id].name if n.recipient_id in users_map else "Unknown",
                "recipient_role": users_map[n.recipient_id].role if n.recipient_id in users_map else "",
                "channel": n.channel,
                "escalation_level": n.escalation_level,
                "event_type": n.event_type,
                "title": n.title,
                "message_body": n.message_body,
                "delivery_status": n.delivery_status,
                "delivery_mode": n.delivery_mode,
                "provider_message_id": n.provider_message_id,
                "sent_at": _iso_utc(n.sent_at),
                "delivered_at": _iso_utc(n.delivered_at),
                "read_at": _iso_utc(n.read_at),
                "acknowledged_at": _iso_utc(n.acknowledged_at),
                "call_duration_seconds": n.call_duration_seconds,
                "keypad_confirmed": n.keypad_confirmed,
                "device_info": n.device_info,
            }
            for n in logs
        ]
    }


@router.post("/ask-reason/{checkpoint_id}")
def owner_ask_reason_nudge(
    checkpoint_id: int,
    payload: OwnerAskReasonRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """One-tap Owner/Manager 'Ask Reason Now' -> alerts the EXACT style's assigned merchandiser."""
    cp = db.query(Checkpoint).filter(Checkpoint.id == checkpoint_id).first()
    if not cp:
        raise HTTPException(status_code=404, detail="Checkpoint not found")
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    if not po:
        raise HTTPException(status_code=404, detail="Order not found")
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None

    target_uid = (style.assigned_merchandiser_id if style else None) or po.assigned_merchandiser_id
    target, orig = resolve_effective_assignee(db, target_uid)
    if not target:
        raise HTTPException(status_code=400, detail="No merchandiser assigned to this style yet")

    lag_h = compute_lag_hours(cp)
    now = datetime.now(timezone.utc)
    cp.owner_asked_reason_at = now
    cover_note = f" (covering for {orig.name})" if orig else ""
    style_title = style.style_name if style else po.style_name
    status_phrase = (
        f"overdue by {format_duration_human(lag_h)}"
        if lag_h > 0
        else (f"in Round {cp.revision_round} revision" if cp.status == "rejected" else "needs an immediate update")
    )
    msg = (
        payload.custom_message.strip()
        or f"{current_user.name} is asking for an immediate status update, delay reason, and revised target date on {po.buyer_name} — {style_title} (PO {po.po_number}) for '{cp.stage_label}' ({status_phrase})."
    )

    sender_role_title = "CEO Follow-Up" if current_user.role == "owner" else "Manager Follow-Up"
    created = []
    for ch in ("app_push", "whatsapp"):
        log = record_notification(
            db,
            recipient=target,
            channel=ch,
            escalation_level=99,
            event_type="owner_ask_reason",
            title=f"{sender_role_title} · {po.buyer_name} · {cp.stage_label}",
            message_body=f"Hi {target.name.split()[0]}{cover_note}, {msg}",
            po_id=po.id,
            style_id=style.id if style else None,
            checkpoint_id=cp.id,
            triggered_by_id=current_user.id,
        )
        created.append({"id": log.id, "channel": ch, "delivery_status": log.delivery_status, "delivery_mode": log.delivery_mode})

    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=po.id,
            actor_id=current_user.id,
            action_type="owner_nudge",
            old_status=cp.status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=f"{current_user.name} sent 'Ask Reason' nudge to {target.name}{cover_note}: {msg}",
        )
    )
    db.commit()
    return {"sent": True, "recipient": target.name, "notifications": created}


@router.post("/{log_id}/acknowledge")
def acknowledge_notification(
    log_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    log = db.query(NotificationLog).filter(NotificationLog.id == log_id).first()
    if not log:
        raise HTTPException(status_code=404, detail="Notification log not found")
    allowed_uids = get_accessible_user_ids(db, current_user)
    allowed_sids = get_accessible_style_ids(db, current_user)
    if allowed_uids is not None:
        can_ack = (log.recipient_id in allowed_uids) or (log.style_id is not None and allowed_sids is not None and log.style_id in allowed_sids)
        if not can_ack:
            raise HTTPException(status_code=403, detail="You do not have permission to acknowledge this alert.")
    now = datetime.now(timezone.utc)
    log.delivery_status = "acknowledged"
    log.delivered_at = log.delivered_at or now
    log.read_at = log.read_at or now
    log.acknowledged_at = now
    db.commit()
    return {"acknowledged": True, "id": log.id, "acknowledged_at": now.isoformat()}


@router.post("/run-sweep")
def trigger_escalation_sweep(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    return run_escalation_sweep(db)


@router.post("/webhooks/whatsapp")
def whatsapp_delivery_webhook(payload: dict, db: Session = Depends(get_db)):
    """Meta WhatsApp Business Cloud API status webhook (sent -> delivered -> read)."""
    msg_id = payload.get("provider_message_id")
    status = payload.get("status")
    if msg_id and status:
        log = db.query(NotificationLog).filter(NotificationLog.provider_message_id == msg_id).first()
        if log:
            now = datetime.now(timezone.utc)
            log.delivery_status = status
            if status == "delivered":
                log.delivered_at = now
            elif status == "read":
                log.delivered_at = log.delivered_at or now
                log.read_at = now
            db.commit()
            return {"updated": True}
    return {"updated": False}


@router.post("/webhooks/voice")
def voice_call_webhook(payload: dict, db: Session = Depends(get_db)):
    """Exotel / Twilio IVR callback (answered/no_answer, call duration, DTMF digit '1' confirmed)."""
    msg_id = payload.get("provider_message_id")
    if msg_id:
        log = db.query(NotificationLog).filter(NotificationLog.provider_message_id == msg_id).first()
        if log:
            log.delivery_status = payload.get("status", "answered")
            log.call_duration_seconds = payload.get("duration_seconds")
            log.keypad_confirmed = str(payload.get("digits", "")) == "1"
            if log.keypad_confirmed:
                log.acknowledged_at = datetime.now(timezone.utc)
            db.commit()
            return {"updated": True}
    return {"updated": False}
