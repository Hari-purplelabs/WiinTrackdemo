"""
Escalation Ladder & Immutable 'No-Excuse' Notification Proof Engine.

FIXED:
- Evaluates escalations at the STYLE level (Style.assigned_merchandiser_id / Style.assigned_manager_id),
  so multi-style POs (like KiK Style 1 = Kavitha M, Style 2 = Prakash R) ALWAYS alert the exact
  merchandiser who owns that specific style!
- Respects DAG readiness + active leave cover + external buyer/lab wait clocks.
- Routes outbound sends through real provider dispatchers (Meta WhatsApp, Exotel, SMTP, FCM)
  while honestly marking simulated_no_credentials when provider keys aren't set yet.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session, selectinload

from app.models import AppSettings, Checkpoint, NotificationLog, PurchaseOrder, Style, User
from app.services.dispatchers import dispatch_outbound


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def resolve_effective_assignee_from_map(
    users_map: Dict[int, User],
    user_id: Optional[int],
    now: Optional[datetime] = None,
) -> tuple[Optional[User], Optional[User]]:
    """Zero-SQL in-memory assignee + leave-cover resolver for fast list/dashboard endpoints."""
    if not user_id or user_id not in users_map:
        return None, None
    user = users_map[user_id]
    now = now or _utcnow()
    if user.on_leave_until:
        leave_end = user.on_leave_until if user.on_leave_until.tzinfo else user.on_leave_until.replace(tzinfo=timezone.utc)
        if leave_end > now and user.cover_user_id and user.cover_user_id in users_map:
            cover = users_map[user.cover_user_id]
            if cover.active:
                return cover, user
    return user, None


def resolve_effective_assignee(db: Session, user_id: Optional[int]) -> tuple[Optional[User], Optional[User]]:
    if not user_id:
        return None, None
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        return None, None
    now = _utcnow()
    if user.on_leave_until:
        leave_end = user.on_leave_until if user.on_leave_until.tzinfo else user.on_leave_until.replace(tzinfo=timezone.utc)
        if leave_end > now and user.cover_user_id:
            cover = db.query(User).filter(User.id == user.cover_user_id, User.active == True).first()
            if cover:
                return cover, user
    return user, None


def get_owner(db: Session) -> Optional[User]:
    return db.query(User).filter(User.role == "owner", User.active == True).first()


def record_notification(
    db: Session,
    *,
    recipient: User,
    channel: str,
    escalation_level: int,
    event_type: str,
    title: str,
    message_body: str,
    po_id: Optional[int] = None,
    style_id: Optional[int] = None,
    checkpoint_id: Optional[int] = None,
    triggered_by_id: Optional[int] = None,
    delivery_status: Optional[str] = None,
    call_duration_seconds: Optional[int] = None,
    keypad_confirmed: bool = False,
    skip_live_dispatch: bool = False,
) -> NotificationLog:
    now = _utcnow()
    cfg = db.query(AppSettings).first()

    if skip_live_dispatch:
        actual_status = delivery_status or "delivered"
        delivery_mode = "simulated_no_credentials"
        provider_id = f"{channel}_{uuid.uuid4().hex[:12]}"
    else:
        disp_status, delivery_mode, provider_id = dispatch_outbound(
            channel=channel,
            recipient_phone=recipient.whatsapp_number or recipient.phone or "",
            recipient_email=recipient.email or "",
            push_token=recipient.push_token or "",
            push_permission_status=recipient.push_permission_status or "granted",
            title=title,
            body=message_body,
            integrations_json=cfg.integrations_json if cfg else "{}",
        )
        actual_status = delivery_status or disp_status

    if channel == "app_push" and recipient.push_permission_status == "denied":
        actual_status = "failed"
        delivered_at = None
    else:
        delivered_at = now if actual_status in ("delivered", "read", "acknowledged", "answered") else None

    log = NotificationLog(
        po_id=po_id,
        style_id=style_id,
        checkpoint_id=checkpoint_id,
        recipient_id=recipient.id,
        triggered_by_id=triggered_by_id,
        channel=channel,
        escalation_level=escalation_level,
        event_type=event_type,
        title=title,
        message_body=message_body,
        delivery_status=actual_status,
        delivery_mode=delivery_mode,
        provider_message_id=provider_id,
        sent_at=now,
        delivered_at=delivered_at,
        call_duration_seconds=call_duration_seconds,
        keypad_confirmed=keypad_confirmed,
        device_info=f"{recipient.platform} (push={recipient.push_permission_status})",
    )
    db.add(log)
    db.flush()
    return log


def parse_target_datetime(target_date: Optional[str]) -> Optional[datetime]:
    if not target_date:
        return None
    s = target_date.strip()
    try:
        if "T" in s:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        dt = datetime.strptime(s[:10], "%Y-%m-%d").replace(hour=12, minute=30, tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def compute_lag_hours(cp: Checkpoint, now: Optional[datetime] = None) -> float:
    """Positive = overdue by X hours. Negative = X hours remaining until due."""
    now = now or _utcnow()
    if cp.status in ("approved", "not_applicable", "awaiting_details"):
        return 0.0
    due_dt = parse_target_datetime(cp.target_date)
    if not due_dt:
        return 0.0
    return round((now - due_dt).total_seconds() / 3600.0, 1)


def is_checkpoint_unlocked_dag(cp: Checkpoint, style_checkpoints: List[Checkpoint]) -> tuple[bool, List[str]]:
    """
    Real-world Tiruppur DAG readiness check:
    Returns (is_unlocked, list_of_blocking_stage_labels).
    Parallel tracks (Yarn Buy, Lab Dip, Artwork Check, Care Labels) unlock immediately once PO Received is done,
    while converging downstream gates (PP Sample, Lab Testing, Production Sample) strictly wait for their true upstream dependencies!
    """
    try:
        deps = json.loads(cp.depends_on_json or "[]")
    except Exception:
        deps = []

    if not deps:
        return True, []

    by_key = {c.stage_key: c for c in style_checkpoints if c.is_enabled}
    blockers: List[str] = []
    for dep_key in deps:
        dep_cp = by_key.get(dep_key)
        if dep_cp and dep_cp.status not in ("approved", "not_applicable"):
            blockers.append(dep_cp.stage_label)
    return len(blockers) == 0, blockers


def format_duration_human(hours: float) -> str:
    """Formats hours into crisp human wording ('14 hours', '4 days', '2 days 4 hours') — never raw decimals like '94.3h'."""
    h = abs(float(hours or 0.0))
    if h < 1.0:
        return "less than 1 hour"
    total_h = int(round(h))
    if total_h < 24:
        return f"{total_h} {'hour' if total_h == 1 else 'hours'}"
    days = total_h // 24
    rem_h = total_h % 24
    if days >= 3 or rem_h == 0:
        return f"{days} {'day' if days == 1 else 'days'}"
    return f"{days} {'day' if days == 1 else 'days'} {rem_h}h"


def format_short_date_str(iso_str: Optional[str]) -> str:
    if not iso_str:
        return "TBD"
    try:
        return datetime.strptime(iso_str.strip()[:10], "%Y-%m-%d").strftime("%d %b")
    except ValueError:
        return iso_str[:10]


def _get_manager(db: Session, style: Optional[Style], po: Optional[PurchaseOrder]) -> Optional[User]:
    mgr_id = (style.assigned_manager_id if style else None) or (po.assigned_manager_id if po else None)
    if not mgr_id:
        return None
    mgr, _ = resolve_effective_assignee(db, mgr_id)
    return mgr


def notify_owner_sample_sent(
    db: Session,
    po: PurchaseOrder,
    cp: Checkpoint,
    actor: User,
    cover_for: Optional[User] = None,
    photo_count: int = 0,
    style: Optional[Style] = None,
) -> List[NotificationLog]:
    """Accurately notifies Owner & Manager when a sample is DISPATCHED (Sent — awaiting buyer/lab approval, NOT yet approved)."""
    cfg = db.query(AppSettings).first()
    owner = get_owner(db)
    mgr = _get_manager(db, style, po)
    if not owner and not mgr:
        return []

    actor_label = f"{actor.name} (covering for {cover_for.name})" if cover_for else actor.name
    style_title = style.style_name if style else po.style_name
    party = cp.external_party or ("Testing Lab" if cp.stage_key == "testing_sample" else po.buyer_name)
    awb_note = f" · AWB {cp.courier_awb}" if cp.courier_awb else ""
    photo_note = f" · {photo_count} proof photo(s)" if photo_count > 0 else ""

    is_test_sample = cp.stage_key == "testing_sample"
    if is_test_sample:
        title = f"Test Sample Sent · Ready for Mass Production Handoff · {po.buyer_name}"
        body = (
            f"{actor_label} sent Test Sample for {style_title} (PO {po.po_number}) to {party}{awb_note}{photo_note}. "
            f"Merchandising pre-production milestone reached — ready to hand off to Mass Production."
        )
        event_type = "test_sample_sent"
    else:
        title = f"Sample Sent · {po.buyer_name} · {cp.stage_label}"
        body = (
            f"{actor_label} sent '{cp.stage_label}' for {style_title} (PO {po.po_number}) to {party}{awb_note}{photo_note}. "
            f"Internal clock paused — awaiting approval."
        )
        event_type = "sample_sent"

    logs: List[NotificationLog] = []
    if owner and (not cfg or cfg.owner_notify_on_completion):
        logs.append(
            record_notification(
                db,
                recipient=owner,
                channel="app_push",
                escalation_level=0,
                event_type=event_type,
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=style.id if style else cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=actor.id,
            )
        )
        if is_test_sample or (cfg and cfg.owner_instant_critical and cp.stage_key in ("pp_sample", "fit_sample", "strike_off", "lab_dip")):
            logs.append(
                record_notification(
                    db,
                    recipient=owner,
                    channel="whatsapp",
                    escalation_level=0,
                    event_type=event_type,
                    title=title,
                    message_body=body,
                    po_id=po.id,
                    style_id=style.id if style else cp.style_id,
                    checkpoint_id=cp.id,
                    triggered_by_id=actor.id,
                )
            )
    if mgr and mgr.id != actor.id:
        logs.append(
            record_notification(
                db,
                recipient=mgr,
                channel="app_push",
                escalation_level=0,
                event_type=event_type,
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=style.id if style else cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=actor.id,
            )
        )
    return logs


def notify_owner_stage_completed(
    db: Session,
    po: PurchaseOrder,
    cp: Checkpoint,
    actor: User,
    cover_for: Optional[User] = None,
    photo_count: int = 0,
    style: Optional[Style] = None,
) -> List[NotificationLog]:
    """Notifies Owner & Manager when a merchandising stage is completed or buyer/lab approval is recorded."""
    cfg = db.query(AppSettings).first()
    owner = get_owner(db)
    mgr = _get_manager(db, style, po)
    if not owner or (cfg and not cfg.owner_notify_on_completion):
        return []

    actor_label = f"{actor.name} (covering for {cover_for.name})" if cover_for else actor.name
    style_title = style.style_name if style else po.style_name
    due = parse_target_datetime(cp.target_date)
    done = cp.completed_at or _utcnow()
    if due:
        if done.tzinfo is None:
            done = done.replace(tzinfo=timezone.utc)
        diff_h = (done - due).total_seconds() / 3600.0
        if diff_h <= -24:
            timing = f"{format_duration_human(diff_h)} early"
        elif diff_h <= 1:
            timing = "On time"
        else:
            timing = f"{format_duration_human(diff_h)} late"
    else:
        timing = "On time"

    photo_tag = f" · {photo_count} proof photo(s)" if photo_count > 0 else ""
    if cp.is_sample_stage:
        title = f"Sample Approved · {po.buyer_name} · {cp.stage_label}"
        body = (
            f"{actor_label} recorded buyer/lab approval for '{cp.stage_label}' on {style_title} "
            f"(PO {po.po_number}) — {timing}{photo_tag}."
        )
    else:
        title = f"Stage Completed · {po.buyer_name} · {cp.stage_label}"
        body = (
            f"{actor_label} completed '{cp.stage_label}' for {style_title} "
            f"(PO {po.po_number}) — {timing}{photo_tag}."
        )

    logs = [
        record_notification(
            db,
            recipient=owner,
            channel="app_push",
            escalation_level=0,
            event_type="stage_completed",
            title=title,
            message_body=body,
            po_id=po.id,
            style_id=style.id if style else cp.style_id,
            checkpoint_id=cp.id,
            triggered_by_id=actor.id,
        )
    ]
    if cfg and cfg.owner_instant_critical and cp.stage_key in ("fit_sample", "strike_off", "lab_dip", "pp_sample", "ship_sample", "testing_sample", "sales_confirmation"):
        logs.append(
            record_notification(
                db,
                recipient=owner,
                channel="whatsapp",
                escalation_level=0,
                event_type="stage_completed",
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=style.id if style else cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=actor.id,
            )
        )
    if mgr and mgr.id != actor.id:
        logs.append(
            record_notification(
                db,
                recipient=mgr,
                channel="app_push",
                escalation_level=0,
                event_type="stage_completed",
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=style.id if style else cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=actor.id,
            )
        )
    return logs


def notify_order_assigned(db: Session, po: PurchaseOrder, actor: User) -> List[NotificationLog]:
    """
    Notifies each assigned Merchandiser & supervising Manager when a New PO / Tech Pack is approved.
    Groups styles per merchandiser so multi-merchandiser splits (e.g. 19 styles split 6 / 6 / 7)
    send 1 crisp summary alert per person listing their exact assigned count and style codes!
    """
    logs: List[NotificationLog] = []
    ship_lbl = format_short_date_str(po.earliest_shipment_date)
    active_styles = [s for s in po.styles if s.deleted_at is None]
    total_styles_cnt = len(active_styles) or 1

    styles_by_merch: dict[int, tuple[User, Optional[User], list[Style]]] = {}
    styles_by_mgr: dict[int, tuple[User, list[Style]]] = {}

    for st in active_styles:
        merch, orig = resolve_effective_assignee(db, st.assigned_merchandiser_id or po.assigned_merchandiser_id)
        if merch:
            entry = styles_by_merch.get(merch.id)
            if entry:
                entry[2].append(st)
            else:
                styles_by_merch[merch.id] = (merch, orig, [st])
        mgr = _get_manager(db, st, po)
        if mgr and mgr.id != actor.id:
            mentry = styles_by_mgr.get(mgr.id)
            if mentry:
                mentry[1].append(st)
            else:
                styles_by_mgr[mgr.id] = (mgr, [st])

    for merch, orig, st_list in styles_by_merch.values():
        cover = f" (covering for {orig.name})" if orig else ""
        my_cnt = len(st_list)
        first_st = st_list[0]
        codes_str = ", ".join(s.style_code or s.style_name[:18] for s in st_list[:4])
        if my_cnt > 4:
            codes_str += f" +{my_cnt - 4} more"
        if my_cnt == 1 and total_styles_cnt == 1:
            title = f"New Order Assigned · {po.buyer_name} · {first_st.style_name}"
            scope_txt = f"{po.total_pieces:,} pcs · 1 style"
        else:
            title = f"New Styles Assigned ({my_cnt} of {total_styles_cnt}) · {po.buyer_name}"
            scope_txt = f"{my_cnt} of {total_styles_cnt} style(s) assigned to you ({codes_str})"
        body = (
            f"Hi {merch.name.split()[0]}{cover}, {actor.name} approved PO {po.po_number} "
            f"({scope_txt} · Handover {ship_lbl}). "
            f"Confirm planned milestone dates and start Fit Sample, Strike Off, Lab Dips, and Yarn prep in your tasks."
        )
        for ch in ("app_push", "whatsapp"):
            logs.append(
                record_notification(
                    db,
                    recipient=merch,
                    channel=ch,
                    escalation_level=0,
                    event_type="order_assigned",
                    title=title,
                    message_body=body,
                    po_id=po.id,
                    style_id=first_st.id,
                    triggered_by_id=actor.id,
                )
            )

    for mgr, st_list in styles_by_mgr.values():
        logs.append(
            record_notification(
                db,
                recipient=mgr,
                channel="app_push",
                escalation_level=0,
                event_type="order_assigned",
                title=f"New Team Order Active · {po.buyer_name} (PO {po.po_number})",
                message_body=(
                    f"{actor.name} approved {po.buyer_name} — {po.style_name} "
                    f"({len(st_list)} of {total_styles_cnt} style(s) under your team · Handover {ship_lbl})."
                ),
                po_id=po.id,
                style_id=st_list[0].id,
                triggered_by_id=actor.id,
            )
        )
    return logs


def notify_style_reassigned(db: Session, style: Style, new_merch_id: Optional[int], actor: User, note: str = "") -> List[NotificationLog]:
    """Notifies the newly assigned merchandiser when a style is transferred to them."""
    if not new_merch_id or not style.po:
        return []
    merch, orig = resolve_effective_assignee(db, new_merch_id)
    if not merch or merch.id == actor.id:
        return []
    cover = f" (covering for {orig.name})" if orig else ""
    ship_lbl = format_short_date_str(style.shipment_date or style.po.earliest_shipment_date)
    note_suffix = f" Note: {note}" if note else ""
    title = f"Style Assigned to You · {style.po.buyer_name} · {style.style_name}"
    body = (
        f"Hi {merch.name.split()[0]}{cover}, {actor.name} assigned {style.po.buyer_name} — {style.style_name} "
        f"(PO {style.po.po_number} · {style.total_pieces:,} pcs · Handover {ship_lbl}) to you.{note_suffix}"
    )
    return [
        record_notification(
            db,
            recipient=merch,
            channel=ch,
            escalation_level=0,
            event_type="style_reassigned",
            title=title,
            message_body=body,
            po_id=style.po_id,
            style_id=style.id,
            triggered_by_id=actor.id,
        )
        for ch in ("app_push", "whatsapp")
    ]


def notify_handoff_to_production(db: Session, style: Style, actor: User) -> List[NotificationLog]:
    """Notifies Owner, Manager, and Merchandiser when merchandising hands a style off to Mass Production."""
    if not style.po:
        return []
    po = style.po
    title = f"Handed Off to Mass Production · {po.buyer_name} · {style.style_name}"
    body = (
        f"{actor.name} completed merchandising handoff for {style.style_name} (PO {po.po_number} · {style.total_pieces:,} pcs). "
        f"All pre-production approvals through Test Sample are complete — cleared for bulk cutting."
    )
    recipients: List[User] = []
    owner = get_owner(db)
    mgr = _get_manager(db, style, po)
    merch, _ = resolve_effective_assignee(db, style.assigned_merchandiser_id or po.assigned_merchandiser_id)
    for u in (owner, mgr, merch):
        if u and all(r.id != u.id for r in recipients):
            recipients.append(u)
    logs: List[NotificationLog] = []
    for rec in recipients:
        logs.append(
            record_notification(
                db,
                recipient=rec,
                channel="whatsapp" if rec.role == "owner" else "app_push",
                escalation_level=0,
                event_type="production_handoff",
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=style.id,
                triggered_by_id=actor.id,
            )
        )
    return logs


def notify_buyer_input_received(db: Session, style: Style, input_label: str, note: str, actor: Optional[User] = None) -> List[NotificationLog]:
    """Notifies the assigned merchandiser when a pending buyer input (PO/PDM/Artwork/Main Label/Trims) arrives."""
    if not style.po:
        return []
    merch, orig = resolve_effective_assignee(db, style.assigned_merchandiser_id or style.po.assigned_merchandiser_id)
    if not merch or (actor and merch.id == actor.id):
        return []
    cover = f" (covering for {orig.name})" if orig else ""
    note_txt = f" ({note})" if note else ""
    actor_name = actor.name if actor else "Wiintrack Auto-Link"
    title = f"Buyer Input Received · {input_label} · {style.po.buyer_name}"
    body = (
        f"Hi {merch.name.split()[0]}{cover}, {actor_name} marked '{input_label}' as RECEIVED{note_txt} for "
        f"{style.style_name} (PO {style.po.po_number}). You can now resume any A/W Details steps."
    )
    return [
        record_notification(
            db,
            recipient=merch,
            channel="app_push",
            escalation_level=0,
            event_type="buyer_input_received",
            title=title,
            message_body=body,
            po_id=style.po_id,
            style_id=style.id,
            triggered_by_id=actor.id if actor else None,
        )
    ]


def notify_colorway_rejected(db: Session, cp: Checkpoint, color_name: str, round_number: int, note: str, actor: User) -> List[NotificationLog]:
    """Notifies Merchandiser, Manager & Owner when a specific colorway shade is rejected for re-dipping."""
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
    if not po:
        return []
    style_title = style.style_name if style else po.style_name
    merch, orig = resolve_effective_assignee(db, (style.assigned_merchandiser_id if style else None) or po.assigned_merchandiser_id)
    owner = get_owner(db)
    mgr = _get_manager(db, style, po)
    feedback = f" Feedback: {note}." if note else ""
    title = f"Shade Rejected (Round {round_number}) · {po.buyer_name} · {color_name}"
    body = (
        f"Buyer rejected '{color_name}' on {style_title} (PO {po.po_number} · {cp.stage_label}).{feedback} "
        f"Previously approved shades remain locked — arrange Round {round_number} re-dip for '{color_name}' only."
    )
    logs: List[NotificationLog] = []
    if merch:
        for ch in ("app_push", "whatsapp"):
            logs.append(
                record_notification(
                    db,
                    recipient=merch,
                    channel=ch,
                    escalation_level=99,
                    event_type="shade_rejected",
                    title=title,
                    message_body=body,
                    po_id=po.id,
                    style_id=cp.style_id,
                    checkpoint_id=cp.id,
                    triggered_by_id=actor.id,
                )
            )
    for rec in [u for u in (mgr, owner) if u and u.id != actor.id]:
        logs.append(
            record_notification(
                db,
                recipient=rec,
                channel="app_push",
                escalation_level=0,
                event_type="shade_rejected",
                title=title,
                message_body=body,
                po_id=po.id,
                style_id=cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=actor.id,
            )
        )
    return logs


def notify_daily_briefs(db: Session, now_ist: datetime) -> int:
    """
    Sends DB-deduplicated 08:30 IST Morning Briefs (once per IST calendar day — never duplicates on restart):
    1. Owner Executive Morning Brief (active styles, on track, overdue, due within 24h, pending POs, handoff ready)
    2. Each Active Merchandiser's Daily Task Summary (overdue, due in 48h, waiting on buyer/lab)
    """
    today_str = now_ist.strftime("%Y-%m-%d")
    today_label = now_ist.strftime("%d %b %Y")
    day_start_utc = now_ist.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)

    already_sent = (
        db.query(NotificationLog)
        .filter(NotificationLog.event_type == "morning_brief", NotificationLog.sent_at >= day_start_utc)
        .first()
    )
    if already_sent:
        return 0

    now = _utcnow()
    users = db.query(User).filter(User.active == True).all()
    users_map = {u.id: u for u in users}
    owner = next((u for u in users if u.role == "owner"), None)

    active_styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.status == "active", Style.deleted_at.is_(None))
        .all()
    )
    active_styles = [s for s in active_styles if s.po and s.po.deleted_at is None and s.po.status == "active"]
    pending_pos = db.query(PurchaseOrder).filter(PurchaseOrder.status == "pending_verification", PurchaseOrder.deleted_at.is_(None)).count()

    late_styles = 0
    due_24h_styles = 0
    handoff_ready_cnt = 0
    top_delay_line = ""
    worst_lag = 0.0

    # Track per-merchandiser and per-manager daily counts
    merch_buckets: Dict[int, Dict[str, Any]] = {}
    mgr_buckets: Dict[int, Dict[str, Any]] = {}

    for st in active_styles:
        enabled = [c for c in st.checkpoints if c.is_enabled]
        test_cp = next((c for c in enabled if c.stage_key == "testing_sample"), None)
        pp_cp = next((c for c in enabled if c.stage_key == "pp_sample"), None)
        if test_cp and test_cp.status in ("waiting_external", "submitted", "approved") and (not pp_cp or pp_cp.status in ("approved", "not_applicable")):
            handoff_ready_cnt += 1

        st_late = False
        st_due24 = False
        eff_merch, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or st.po.assigned_merchandiser_id, now)
        mb = merch_buckets.setdefault(eff_merch.id, {"overdue": 0, "due48": 0, "waiting": 0, "top": ""}) if eff_merch else None
        mgr_id = st.assigned_manager_id or st.po.assigned_manager_id or (eff_merch.manager_id if eff_merch else None)
        mgb = mgr_buckets.setdefault(mgr_id, {"styles": 0, "overdue": 0, "due24": 0, "top": ""}) if mgr_id else None
        if mgb is not None:
            mgb["styles"] += 1

        for cp in enabled:
            if cp.status in ("approved", "not_applicable"):
                continue
            unlocked, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
            if not unlocked:
                continue
            if cp.clock_mode == "external" or cp.status in ("waiting_external", "awaiting_details"):
                if mb is not None:
                    mb["waiting"] += 1
                continue
            lag_h = compute_lag_hours(cp, now)
            if lag_h > 0:
                st_late = True
                if mb is not None:
                    mb["overdue"] += 1
                    if not mb["top"]:
                        mb["top"] = f" Priority: {st.po.buyer_name} — {cp.stage_label} ({format_duration_human(lag_h)} overdue)."
                if mgb is not None and not mgb["top"]:
                    mname = eff_merch.name if eff_merch else "Unassigned"
                    mgb["top"] = f" Top delay: {st.po.buyer_name} — {cp.stage_label} ({format_duration_human(lag_h)} overdue, {mname})."
                if lag_h > worst_lag:
                    worst_lag = lag_h
                    mname = eff_merch.name if eff_merch else "Unassigned"
                    top_delay_line = f" Biggest delay: {st.po.buyer_name} — {cp.stage_label} ({format_duration_human(lag_h)} overdue, {mname})."
            elif cp.target_date and -24 <= lag_h <= 0:
                st_due24 = True
                if mb is not None:
                    mb["due48"] += 1
            elif cp.target_date and -48 <= lag_h < -24 and mb is not None:
                mb["due48"] += 1

        if st_late:
            late_styles += 1
            if mgb is not None:
                mgb["overdue"] += 1
        elif st_due24:
            due_24h_styles += 1
            if mgb is not None:
                mgb["due24"] += 1

    on_track_cnt = max(len(active_styles) - late_styles - due_24h_styles, 0)
    sent_count = 0

    if owner:
        owner_title = f"Morning Brief · {today_label} · {len(active_styles)} Active Styles"
        owner_body = (
            f"Good morning! Today at Wiintrack Exports: {len(active_styles)} active styles "
            f"({on_track_cnt} on track, {late_styles} overdue, {due_24h_styles} due within 24 hours), "
            f"{pending_pos} new PO(s) waiting for your approval, and {handoff_ready_cnt} style(s) ready for Mass Production handoff."
            f"{top_delay_line}"
        )
        record_notification(
            db,
            recipient=owner,
            channel="whatsapp",
            escalation_level=0,
            event_type="morning_brief",
            title=owner_title,
            message_body=owner_body,
        )
        sent_count += 1

    # Scoped Team Morning Brief for each active Manager
    for m in [x for x in users if x.role == "manager"]:
        mb_mgr = mgr_buckets.get(m.id)
        if not mb_mgr or mb_mgr["styles"] == 0:
            continue
        on_track_m = max(mb_mgr["styles"] - mb_mgr["overdue"] - mb_mgr["due24"], 0)
        record_notification(
            db,
            recipient=m,
            channel="app_push",
            escalation_level=0,
            event_type="morning_brief",
            title=f"Team Morning Brief · {today_label} · {mb_mgr['styles']} Active Styles",
            message_body=(
                f"Good morning {m.name.split()[0]}! Your team today: {mb_mgr['styles']} active styles "
                f"({on_track_m} on track, {mb_mgr['overdue']} overdue, {mb_mgr['due24']} due within 24 hours).{mb_mgr['top']}"
            ),
        )
        sent_count += 1

    # Polite daily queue summary for each active merchandiser with assigned tasks
    for u in [x for x in users if x.role == "merchandiser"]:
        b = merch_buckets.get(u.id)
        if not b or (b["overdue"] == 0 and b["due48"] == 0 and b["waiting"] == 0):
            continue
        ch = "whatsapp" if u.push_permission_status == "denied" else "app_push"
        record_notification(
            db,
            recipient=u,
            channel=ch,
            escalation_level=0,
            event_type="morning_brief",
            title=f"Today's Merchandising Queue · {today_label}",
            message_body=(
                f"Good morning {u.name.split()[0]}! Your tasks today: {b['overdue']} overdue, "
                f"{b['due48']} due within 48 hours, and {b['waiting']} waiting on buyer/lab approval.{b['top']}"
            ),
        )
        sent_count += 1

    db.commit()
    return sent_count


def run_escalation_sweep(db: Session) -> Dict[str, Any]:
    """
    Evaluates all active STYLE checkpoints against the Owner's configured thresholds.
    - Respects DAG readiness, active leave cover, A/W Details, N/A, and external buyer/lab wait clocks
    - Sends timely pre-deadline reminders (24h before due), 4-step escalation alarms (1h/2h/6h/7h),
      buyer/lab follow-ups (48h), and push-off watchdog reminders — all with clear human phrasing!
    """
    cfg = db.query(AppSettings).first()
    if not cfg:
        return {"triggered": 0, "events": []}

    now = _utcnow()
    users_map = {u.id: u for u in db.query(User).all()}
    owner = next((u for u in users_map.values() if u.role == "owner" and u.active), None)
    triggered_events: List[Dict[str, Any]] = []

    # 0. Device Push-Off Watchdog (max once per 24 hours per staff member)
    for u in users_map.values():
        if u.active and u.role != "owner" and u.push_permission_status == "denied":
            already_wd = (
                db.query(NotificationLog)
                .filter(
                    NotificationLog.recipient_id == u.id,
                    NotificationLog.event_type == "push_off_watchdog",
                    NotificationLog.sent_at >= now - timedelta(hours=24),
                )
                .first()
            )
            if not already_wd:
                record_notification(
                    db,
                    recipient=u,
                    channel="whatsapp",
                    escalation_level=0,
                    event_type="push_off_watchdog",
                    title="Phone Alerts Turned Off · Action Needed",
                    message_body=(
                        f"Hi {u.name.split()[0]}, app notifications are turned off on your phone. "
                        f"Please enable notifications in Wiintrack so you receive sample deadlines and buyer feedback on time."
                    ),
                )
                if owner:
                    record_notification(
                        db,
                        recipient=owner,
                        channel="app_push",
                        escalation_level=0,
                        event_type="push_off_watchdog",
                        title=f"Phone Alerts Off · {u.name}",
                        message_body=f"{u.name}'s phone has push notifications turned off. WhatsApp and automated voice call backup remain active.",
                    )
                triggered_events.append({"event": "push_off_watchdog", "recipient_id": u.id})

    active_styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.status == "active", Style.deleted_at.is_(None))
        .all()
    )

    for style in active_styles:
        po = style.po
        if not po or po.deleted_at is not None or po.status != "active":
            continue

        merch_id = style.assigned_merchandiser_id or po.assigned_merchandiser_id
        mgr_id = style.assigned_manager_id or po.assigned_manager_id
        merch, orig_merch = resolve_effective_assignee_from_map(users_map, merch_id, now)
        mgr, _ = resolve_effective_assignee_from_map(users_map, mgr_id, now)
        if not merch:
            continue

        style_cps = style.checkpoints
        for cp in style_cps:
            if not cp.is_enabled or cp.status in ("approved", "not_applicable", "awaiting_details"):
                continue

            unlocked, _ = is_checkpoint_unlocked_dag(cp, style_cps)

            # External Wait Clock (Sent to Buyer / Lab): pause overdue alarms, send polite follow-up reminder after configured hours!
            if cp.clock_mode == "external" or cp.status == "waiting_external":
                wait_since = cp.sent_at or cp.external_wait_since or cp.updated_at or now
                if wait_since.tzinfo is None:
                    wait_since = wait_since.replace(tzinfo=timezone.utc)
                waited_h = (now - wait_since).total_seconds() / 3600.0
                if waited_h >= cfg.external_followup_hours:
                    already = (
                        db.query(NotificationLog)
                        .filter(
                            NotificationLog.checkpoint_id == cp.id,
                            NotificationLog.event_type == "external_followup",
                            NotificationLog.sent_at >= now - timedelta(hours=cfg.external_followup_hours),
                        )
                        .first()
                    )
                    if not already:
                        party = cp.external_party or po.buyer_name
                        sent_lbl = wait_since.strftime("%d %b")
                        dur_lbl = format_duration_human(waited_h)
                        msg = (
                            f"'{cp.stage_label}' for {style.style_name} (PO {po.po_number}) was sent to {party} "
                            f"{dur_lbl} ago (on {sent_lbl}). Please follow up for approval comments."
                        )
                        record_notification(
                            db,
                            recipient=merch,
                            channel="whatsapp",
                            escalation_level=0,
                            event_type="external_followup",
                            title=f"Buyer / Lab Follow-Up · {po.buyer_name} · {cp.stage_label}",
                            message_body=msg,
                            po_id=po.id,
                            style_id=style.id,
                            checkpoint_id=cp.id,
                        )
                        triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "event": "external_followup", "recipient_id": merch.id})
                continue

            if not cp.target_date:
                continue

            lag_h = compute_lag_hours(cp, now)

            # Skip locked downstream steps (only alert actionable unlocked checkpoints — matches UI DAG gate!)
            if not unlocked:
                continue

            due_lbl = format_short_date_str(cp.target_date)
            cover_note = f" (covering for {orig_merch.name})" if orig_merch else ""

            # Pre-Deadline Timely Alerts (due within configured silent_risk_warning_hours, default 24h)
            if -cfg.silent_risk_warning_hours <= lag_h < 0:
                rem_lbl = format_duration_human(abs(lag_h))
                if cp.status == "not_started":
                    already_sr = (
                        db.query(NotificationLog)
                        .filter(
                            NotificationLog.checkpoint_id == cp.id,
                            NotificationLog.event_type == "silent_risk_24h",
                            NotificationLog.sent_at >= now - timedelta(hours=24),
                        )
                        .first()
                    )
                    if not already_sr:
                        staff_msg = (
                            f"{po.buyer_name} — {style.style_name} (PO {po.po_number}): '{cp.stage_label}' is due in {rem_lbl} "
                            f"({due_lbl}) and has not been started yet. Start now or update the target date."
                        )
                        record_notification(
                            db,
                            recipient=merch,
                            channel="whatsapp" if merch.push_permission_status == "denied" else "app_push",
                            escalation_level=99,
                            event_type="silent_risk_24h",
                            title=f"Action Needed · {cp.stage_label} Not Started (Due in {rem_lbl})",
                            message_body=staff_msg,
                            po_id=po.id,
                            style_id=style.id,
                            checkpoint_id=cp.id,
                        )
                        if owner:
                            record_notification(
                                db,
                                recipient=owner,
                                channel="app_push",
                                escalation_level=99,
                                event_type="silent_risk_24h",
                                title=f"At-Risk Deadline · {merch.name} · {po.buyer_name}",
                                message_body=(
                                    f"{merch.name}{cover_note} has not started '{cp.stage_label}' for {style.style_name} "
                                    f"(PO {po.po_number}) — due in {rem_lbl} ({due_lbl})."
                                ),
                                po_id=po.id,
                                style_id=style.id,
                                checkpoint_id=cp.id,
                            )
                        triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "event": "silent_risk_24h", "recipient_id": merch.id})
                elif cp.status == "in_progress":
                    already_rem = (
                        db.query(NotificationLog)
                        .filter(
                            NotificationLog.checkpoint_id == cp.id,
                            NotificationLog.event_type == "due_soon_reminder",
                            NotificationLog.sent_at >= now - timedelta(hours=24),
                        )
                        .first()
                    )
                    if not already_rem:
                        action_hint = (
                            "mark Sent with courier slip once dispatched"
                            if cp.is_sample_stage
                            else "upload DC/fabric proof photo once complete"
                        )
                        record_notification(
                            db,
                            recipient=merch,
                            channel="app_push",
                            escalation_level=0,
                            event_type="due_soon_reminder",
                            title=f"Due in {rem_lbl} · {po.buyer_name} · {cp.stage_label}",
                            message_body=(
                                f"Heads up {merch.name.split()[0]}{cover_note}: '{cp.stage_label}' for {style.style_name} "
                                f"(PO {po.po_number}) is due on {due_lbl} ({rem_lbl} left). Remember to {action_hint}."
                            ),
                            po_id=po.id,
                            style_id=style.id,
                            checkpoint_id=cp.id,
                        )
                        triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "event": "due_soon_reminder", "recipient_id": merch.id})
                continue

            if lag_h <= 0:
                continue

            lag_lbl = format_duration_human(lag_h)
            reason_summary = (
                f"Reason logged: {cp.delay_reason_category} ({cp.delay_reason_note})"
                + (f", revised target {format_short_date_str(cp.revised_eta)}." if cp.revised_eta else ".")
                if cp.delay_reason_category
                else "No delay reason logged yet."
            )
            action_phrase = (
                "mark Sent with courier slip, record approval, or log a delay reason"
                if cp.is_sample_stage
                else "upload DC/process proof photo to finish, or log a delay reason"
            )

            # Deduplicate per checkpoint + escalation level within the last 24h (so multi-day stalls & Round 2 re-alert cleanly!)
            def _has_level(lvl: int) -> bool:
                return (
                    db.query(NotificationLog)
                    .filter(
                        NotificationLog.checkpoint_id == cp.id,
                        NotificationLog.escalation_level == lvl,
                        NotificationLog.event_type == "stage_lagging",
                        NotificationLog.sent_at >= now - timedelta(hours=24),
                    )
                    .first()
                    is not None
                )

            # Level 1: App Push (default 1h overdue)
            if lag_h >= cfg.app_push_hours and not _has_level(1):
                record_notification(
                    db,
                    recipient=merch,
                    channel="app_push",
                    escalation_level=1,
                    event_type="stage_lagging",
                    title=f"Overdue by {lag_lbl} · {po.buyer_name} · {cp.stage_label}",
                    message_body=(
                        f"{style.style_name} (PO {po.po_number}): '{cp.stage_label}' missed its {due_lbl} target by {lag_lbl}. "
                        f"Please {action_phrase}."
                    ),
                    po_id=po.id,
                    style_id=style.id,
                    checkpoint_id=cp.id,
                )
                triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "level": 1, "channel": "app_push", "recipient_id": merch.id})

            # Level 2: WhatsApp Reminder (default 2h overdue)
            if lag_h >= cfg.whatsapp_reminder_hours and not _has_level(2):
                record_notification(
                    db,
                    recipient=merch,
                    channel="whatsapp",
                    escalation_level=2,
                    event_type="stage_lagging",
                    title=f"WhatsApp Reminder · {cp.stage_label} ({lag_lbl} overdue)",
                    message_body=(
                        f"Hi {merch.name.split()[0]}{cover_note}, '{cp.stage_label}' for {po.buyer_name} — {style.style_name} "
                        f"(PO {po.po_number}) is now {lag_lbl} past its {due_lbl} target. Please {action_phrase} in Wiintrack."
                    ),
                    po_id=po.id,
                    style_id=style.id,
                    checkpoint_id=cp.id,
                )
                if owner and cfg.owner_instant_critical:
                    record_notification(
                        db,
                        recipient=owner,
                        channel="app_push",
                        escalation_level=2,
                        event_type="stage_lagging",
                        title=f"Delay Alert · {merch.name} · {po.buyer_name} ({lag_lbl} overdue)",
                        message_body=(
                            f"{merch.name}{cover_note} is {lag_lbl} overdue on '{cp.stage_label}' for {style.style_name} "
                            f"(PO {po.po_number}, target {due_lbl}). {reason_summary}"
                        ),
                        po_id=po.id,
                        style_id=style.id,
                        checkpoint_id=cp.id,
                    )
                triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "level": 2, "channel": "whatsapp", "recipient_id": merch.id})

            # Level 3: Overdue WhatsApp + Email -> Merchandiser + Manager (default 6h overdue)
            if lag_h >= cfg.overdue_wa_email_hours and not _has_level(3):
                for target_user in [u for u in (merch, mgr) if u]:
                    for ch in ("whatsapp", "email"):
                        record_notification(
                            db,
                            recipient=target_user,
                            channel=ch,
                            escalation_level=3,
                            event_type="stage_lagging",
                            title=f"Manager Escalation · {po.buyer_name} · {cp.stage_label} ({lag_lbl} overdue)",
                            message_body=(
                                f"Escalation for {style.style_name} (PO {po.po_number}): '{cp.stage_label}' handled by "
                                f"{merch.name}{cover_note} is {lag_lbl} past its {due_lbl} target. {reason_summary} Manager review required."
                            ),
                            po_id=po.id,
                            style_id=style.id,
                            checkpoint_id=cp.id,
                        )
                triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "level": 3, "channel": "whatsapp+email", "recipient_id": merch.id})

            # Level 4: Automated Voice Call + Owner Urgent WhatsApp (default 7h overdue)
            if lag_h >= cfg.voice_call_hours and not _has_level(4):
                record_notification(
                    db,
                    recipient=merch,
                    channel="voice_call",
                    escalation_level=4,
                    event_type="stage_lagging",
                    title=f"Automated Call · {po.buyer_name} · {cp.stage_label} ({lag_lbl} overdue)",
                    message_body=(
                        f"Automated voice call to {merch.phone}: Urgent update required for {po.buyer_name} — {style.style_name} "
                        f"(PO {po.po_number}). '{cp.stage_label}' is {lag_lbl} overdue. Press 1 to confirm and submit status in Wiintrack."
                    ),
                    po_id=po.id,
                    style_id=style.id,
                    checkpoint_id=cp.id,
                    call_duration_seconds=28,
                    keypad_confirmed=False,
                )
                if owner:
                    record_notification(
                        db,
                        recipient=owner,
                        channel="whatsapp",
                        escalation_level=4,
                        event_type="stage_lagging",
                        title=f"Urgent Escalation · {merch.name} Called · {po.buyer_name} ({lag_lbl} overdue)",
                        message_body=(
                            f"Automated call placed to {merch.name}{cover_note} for '{cp.stage_label}' on {po.buyer_name} — "
                            f"{style.style_name} (PO {po.po_number}, target {due_lbl}), now {lag_lbl} overdue. {reason_summary}"
                        ),
                        po_id=po.id,
                        style_id=style.id,
                        checkpoint_id=cp.id,
                    )
                triggered_events.append({"po": po.po_number, "style": style.style_code, "stage": cp.stage_label, "level": 4, "channel": "voice_call", "recipient_id": merch.id})

    db.commit()
    return {"triggered": len(triggered_events), "events": triggered_events}
