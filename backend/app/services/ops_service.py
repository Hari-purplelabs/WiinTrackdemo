"""
Shared Merchandising Operations Service (used by both /api/ops/* REST endpoints & Jarvis In-App Control):
- 4-Level Collaborative Notes & Pinned Meeting Summaries / Directives (Brand -> PO -> Style -> Stage)
- Waiting on Buyer / Lab Aging Tracker + 1-Click Follow-Up Drafts
- Courier Consignment / AWB Carrier Detection & Tracking
- CEO Quick-Task Delegation (into Staff My Tasks + completion alerts back to CEO)
- Emergency Merchandiser Handover + Interactive 'Visual Classroom' Knowledge Transfer Pack
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

from sqlalchemy.orm import Session, selectinload

from app.models import (
    CeoQuickTask,
    Checkpoint,
    CheckpointHistory,
    EntityNote,
    MerchandiserHandover,
    PurchaseOrder,
    Style,
    User,
    Vendor,
)
from app.services.auth import get_accessible_style_ids
from app.services.escalation_engine import (
    compute_lag_hours,
    format_duration_human,
    format_short_date_str,
    is_checkpoint_unlocked_dag,
    notify_style_reassigned,
    record_notification,
    resolve_effective_assignee_from_map,
)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# COURIER CONSIGNMENT / AWB AUTO-DETECTION & TRACKING
# ---------------------------------------------------------------------------

def detect_courier_and_url(raw_awb: str) -> Dict[str, str]:
    """Auto-detects international & Indian courier carrier from AWB / tracking string and returns official tracking URL."""
    s = (raw_awb or "").strip()
    if not s:
        return {"awb": "", "carrier": "", "tracking_url": "", "clean_code": ""}

    up = s.upper()
    # Extract clean tracking token after prefix like "DHL-9921" or "FedEx 784512345678"
    cleaned = re.sub(r"^(DHL|FEDEX|FDX|UPS|ARAMEX|ARX|BLUEDART|BLUE\s*DART|BD|DTDC|TNT|SKYNEX)\s*[-:#/\s]*", "", up).strip()
    code_for_url = cleaned or up

    if "DHL" in up:
        carrier = "DHL Express"
        url = f"https://www.dhl.com/in-en/home/tracking.html?tracking-id={quote(code_for_url)}"
    elif "FEDEX" in up or up.startswith("FDX"):
        carrier = "FedEx"
        url = f"https://www.fedex.com/fedextrack/?trknbr={quote(code_for_url)}"
    elif "BLUEDART" in up or "BLUE DART" in up or up.startswith("BD-"):
        carrier = "Blue Dart"
        url = f"https://www.bluedart.com/tracking?trackno={quote(code_for_url)}"
    elif "DTDC" in up:
        carrier = "DTDC"
        url = f"https://www.dtdc.in/tracking.asp?strCnno={quote(code_for_url)}"
    elif "ARAMEX" in up or up.startswith("ARX"):
        carrier = "Aramex"
        url = f"https://www.aramex.com/us/en/track/results?ShipmentNumber={quote(code_for_url)}"
    elif "UPS" in up or up.startswith("1Z"):
        carrier = "UPS"
        url = f"https://www.ups.com/track?tracknum={quote(code_for_url)}"
    else:
        digits = re.sub(r"\D", "", code_for_url)
        if len(digits) == 10:
            carrier = "DHL Express"
            url = f"https://www.dhl.com/in-en/home/tracking.html?tracking-id={quote(digits)}"
        elif len(digits) in (12, 15):
            carrier = "FedEx"
            url = f"https://www.fedex.com/fedextrack/?trknbr={quote(digits)}"
        elif len(digits) == 11:
            carrier = "Blue Dart"
            url = f"https://www.bluedart.com/tracking?trackno={quote(digits)}"
        else:
            carrier = "Express Courier"
            url = f"https://t.17track.net/en#nums={quote(code_for_url)}"

    return {"awb": s, "clean_code": code_for_url, "carrier": carrier, "tracking_url": url}


def lookup_courier_consignments(db: Session, query: str = "") -> List[Dict[str, Any]]:
    """Finds checkpoints with courier AWBs matching a tracking ID, buyer, or style query (or lists all active dispatches)."""
    now = _utcnow()
    q = (query or "").strip().lower()
    cps = (
        db.query(Checkpoint)
        .options(selectinload(Checkpoint.style).selectinload(Style.po), selectinload(Checkpoint.vendor))
        .filter(Checkpoint.courier_awb != "", Checkpoint.courier_awb.isnot(None))
        .order_by(Checkpoint.updated_at.desc())
        .all()
    )
    users_map = {u.id: u for u in db.query(User).all()}
    matches: List[Dict[str, Any]] = []
    for cp in cps:
        st = cp.style
        if not st or st.deleted_at is not None or not st.po or st.po.deleted_at is not None:
            continue
        po = st.po
        hay = f"{cp.courier_awb} {po.buyer_name} {po.po_number} {st.style_code} {st.style_name} {cp.stage_label}".lower()
        if q and q not in hay and re.sub(r"\W+", "", q) not in re.sub(r"\W+", "", hay):
            continue
        tr = detect_courier_and_url(cp.courier_awb)
        sent_dt = _ensure_utc(cp.sent_at or cp.external_wait_since or cp.updated_at)
        days_since = max(0, round((now - sent_dt).total_seconds() / 86400.0, 1)) if sent_dt else 0.0
        eff_m, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or po.assigned_merchandiser_id, now)
        matches.append(
            {
                "checkpoint_id": cp.id,
                "style_id": st.id,
                "po_id": po.id,
                "buyer_name": po.buyer_name,
                "po_number": po.po_number,
                "style_name": st.style_name,
                "stage_label": cp.stage_label,
                "status": cp.status,
                "merchandiser_name": eff_m.name if eff_m else "Unassigned",
                "courier_awb": cp.courier_awb,
                "carrier": tr["carrier"],
                "tracking_url": tr["tracking_url"],
                "sent_at": sent_dt.isoformat() if sent_dt else None,
                "days_in_transit_or_wait": days_since,
                "external_party": cp.external_party or po.buyer_name,
                "remarks": cp.remarks or "",
            }
        )
    return matches[:25]


# ---------------------------------------------------------------------------
# 4-LEVEL COLLABORATIVE NOTES & PINNED MEETING SUMMARIES / DIRECTIVES
# ---------------------------------------------------------------------------

def serialize_entity_note(n: EntityNote, users_map: Dict[int, User], inherited_from: str = "") -> Dict[str, Any]:
    au = users_map.get(n.author_id)
    return {
        "id": n.id,
        "scope_type": n.scope_type,
        "scope_key": n.scope_key,
        "note_kind": n.note_kind,
        "title": n.title or "",
        "body": n.body,
        "pinned": bool(n.pinned),
        "meeting_id": n.meeting_id,
        "author_id": n.author_id,
        "author_name": au.name.replace(" (Owner)", "") if au else "Team",
        "author_role": au.role if au else "staff",
        "inherited_from": inherited_from,
        "created_at": n.created_at.isoformat() if n.created_at else None,
    }


def list_entity_notes_scoped(
    db: Session,
    scope_type: str,
    scope_key: str,
    include_inherited: bool = True,
) -> Dict[str, Any]:
    """
    Returns pinned directives/meeting summaries + comments for a Brand, PO, or Style.
    When viewing a Style (or PO), also surfaces inherited PINNED directives from parent PO & Brand
    so merchandisers & managers always see critical buyer/meeting rules right at the top!
    """
    st_type = (scope_type or "").strip().lower()
    key_clean = (scope_key or "").strip()
    users_map = {u.id: u for u in db.query(User).all()}

    direct_rows = (
        db.query(EntityNote)
        .filter(EntityNote.scope_type == st_type, EntityNote.scope_key == key_clean)
        .order_by(EntityNote.pinned.desc(), EntityNote.created_at.desc())
        .all()
    )

    pinned_list: List[Dict[str, Any]] = []
    comments_list: List[Dict[str, Any]] = []
    for n in direct_rows:
        ser = serialize_entity_note(n, users_map)
        if n.pinned:
            pinned_list.append(ser)
        else:
            comments_list.append(ser)

    # Inherit pinned Brand & PO meeting directives automatically when viewing a PO or Style!
    if include_inherited and st_type in ("po", "style"):
        po_obj: Optional[PurchaseOrder] = None
        if st_type == "style" and key_clean.isdigit():
            st_obj = db.query(Style).options(selectinload(Style.po)).filter(Style.id == int(key_clean)).first()
            po_obj = st_obj.po if st_obj else None
        elif st_type == "po" and key_clean.isdigit():
            po_obj = db.query(PurchaseOrder).filter(PurchaseOrder.id == int(key_clean)).first()

        if po_obj:
            if st_type == "style":
                po_pinned = (
                    db.query(EntityNote)
                    .filter(EntityNote.scope_type == "po", EntityNote.scope_key == str(po_obj.id), EntityNote.pinned == True)
                    .order_by(EntityNote.created_at.desc())
                    .all()
                )
                for n in po_pinned:
                    pinned_list.append(serialize_entity_note(n, users_map, inherited_from=f"PO {po_obj.po_number}"))

            brand_pinned = (
                db.query(EntityNote)
                .filter(EntityNote.scope_type == "brand", EntityNote.scope_key == po_obj.buyer_name, EntityNote.pinned == True)
                .order_by(EntityNote.created_at.desc())
                .all()
            )
            for n in brand_pinned:
                pinned_list.append(serialize_entity_note(n, users_map, inherited_from=f"Brand · {po_obj.buyer_name}"))

    return {
        "scope_type": st_type,
        "scope_key": key_clean,
        "pinned_directives": pinned_list,
        "comments": comments_list,
    }


def create_entity_note(
    db: Session,
    author: User,
    scope_type: str,
    scope_key: str,
    body: str,
    note_kind: str = "comment",
    title: str = "",
    pinned: bool = False,
    meeting_id: Optional[int] = None,
) -> EntityNote:
    st_type = (scope_type or "style").strip().lower()
    if st_type not in ("brand", "po", "style"):
        raise ValueError("scope_type must be 'brand', 'po', or 'style'")
    nk = (note_kind or "comment").strip().lower()
    if nk not in ("comment", "meeting_summary", "directive"):
        nk = "comment"
    # Only owner or manager can pin executive directives / meeting summaries
    eff_pinned = bool(pinned) if author.role in ("owner", "manager") else False
    if nk in ("meeting_summary", "directive") and author.role in ("owner", "manager") and not pinned:
        eff_pinned = True

    n = EntityNote(
        scope_type=st_type,
        scope_key=scope_key.strip(),
        note_kind=nk,
        title=(title or "").strip(),
        body=body.strip(),
        pinned=eff_pinned,
        meeting_id=meeting_id,
        author_id=author.id,
    )
    db.add(n)
    db.commit()
    db.refresh(n)
    return n


# ---------------------------------------------------------------------------
# WAITING ON BUYER / LAB AGING TRACKER + 1-CLICK FOLLOW-UP DRAFTS
# ---------------------------------------------------------------------------

def build_waiting_external_items(db: Session, current_user: User) -> List[Dict[str, Any]]:
    now = _utcnow()
    styles = (
        db.query(Style)
        .options(
            selectinload(Style.po),
            selectinload(Style.checkpoints).selectinload(Checkpoint.vendor),
        )
        .filter(Style.status == "active", Style.deleted_at.is_(None))
        .all()
    )
    styles = [s for s in styles if s.po and s.po.deleted_at is None and s.po.status == "active"]
    allowed_ids = get_accessible_style_ids(db, current_user)
    if allowed_ids is not None:
        styles = [s for s in styles if s.id in allowed_ids]
    users_map = {u.id: u for u in db.query(User).all()}

    items: List[Dict[str, Any]] = []
    for st in styles:
        po = st.po
        eff_m, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or po.assigned_merchandiser_id, now)
        for cp in st.checkpoints:
            if not cp.is_enabled:
                continue
            if cp.status not in ("waiting_external", "submitted") and cp.clock_mode != "external":
                continue
            if cp.status in ("approved", "not_applicable"):
                continue

            wait_since = _ensure_utc(cp.sent_at or cp.external_wait_since or cp.updated_at or now)
            hours_waiting = max(0.0, (now - wait_since).total_seconds() / 3600.0)
            days_waiting = round(hours_waiting / 24.0, 1)
            party = cp.external_party or ("Testing Lab" if cp.stage_key == "testing_sample" else po.buyer_name)
            tr = detect_courier_and_url(cp.courier_awb or "")
            sent_label = wait_since.strftime("%d %b %Y")

            awb_part = f" (AWB: {cp.courier_awb} via {tr['carrier']})" if cp.courier_awb else ""
            wa_draft = (
                f"Hi {party} team, gentle follow-up from Wiintrack Exports on {po.buyer_name} PO {po.po_number} — "
                f"{st.style_name}. We dispatched the {cp.stage_label} on {sent_label}{awb_part} "
                f"({int(days_waiting)} day(s) ago). Could you please share approval/comments so we protect our "
                f"{format_short_date_str(st.shipment_date or po.earliest_shipment_date)} shipment schedule? Thank you!"
            )
            email_subject = f"Follow-Up: {cp.stage_label} Approval · {po.buyer_name} PO {po.po_number} · {st.style_name}"
            email_body = (
                f"Dear {party} Team,\n\n"
                f"Following up on our {cp.stage_label} submitted on {sent_label}{awb_part} for:\n"
                f"- Buyer / PO: {po.buyer_name} · PO {po.po_number}\n"
                f"- Style: {st.style_name} ({st.style_code})\n"
                f"- Target Shipment: {format_short_date_str(st.shipment_date or po.earliest_shipment_date)}\n\n"
                f"It has been {days_waiting:g} day(s) since dispatch. Please share your feedback or approval at the earliest so we stay on track.\n\n"
                f"Best regards,\n{eff_m.name if eff_m else 'Merchandising Team'}\nWiintrack Exports, Tiruppur"
            )
            items.append(
                {
                    "checkpoint_id": cp.id,
                    "style_id": st.id,
                    "po_id": po.id,
                    "buyer_name": po.buyer_name,
                    "po_number": po.po_number,
                    "style_code": st.style_code,
                    "style_name": st.style_name,
                    "thumbnail_url": st.thumbnail_url or "",
                    "stage_key": cp.stage_key,
                    "stage_label": cp.stage_label,
                    "status": cp.status,
                    "external_party": party,
                    "merchandiser_id": eff_m.id if eff_m else None,
                    "merchandiser_name": eff_m.name if eff_m else "Unassigned",
                    "shipment_date": st.shipment_date or po.earliest_shipment_date,
                    "sent_at": wait_since.isoformat(),
                    "sent_label": sent_label,
                    "days_waiting": days_waiting,
                    "hours_waiting": round(hours_waiting, 1),
                    "urgency": "critical" if days_waiting >= 5 else ("high" if days_waiting >= 2 else "normal"),
                    "courier_awb": cp.courier_awb or "",
                    "carrier": tr["carrier"],
                    "tracking_url": tr["tracking_url"],
                    "whatsapp_draft": wa_draft,
                    "email_subject": email_subject,
                    "email_body": email_body,
                    "mailto_url": f"mailto:?subject={quote(email_subject)}&body={quote(email_body)}",
                    "whatsapp_share_url": f"https://wa.me/?text={quote(wa_draft)}",
                }
            )
    items.sort(key=lambda x: (-x["hours_waiting"], x["buyer_name"]))
    return items


# ---------------------------------------------------------------------------
# CEO QUICK-TASK DELEGATION
# ---------------------------------------------------------------------------

def serialize_quick_task(
    t: CeoQuickTask,
    users_map: Dict[int, User],
    styles_map: Dict[int, Style],
) -> Dict[str, Any]:
    to_u = users_map.get(t.assigned_to_id)
    by_u = users_map.get(t.assigned_by_id)
    st = styles_map.get(t.style_id) if t.style_id else None
    due_utc = _ensure_utc(t.due_at)
    now = _utcnow()
    is_overdue = bool(due_utc and t.status != "done" and due_utc < now)
    return {
        "id": t.id,
        "title": t.title,
        "instructions": t.instructions or "",
        "assigned_to_id": t.assigned_to_id,
        "assigned_to_name": to_u.name if to_u else "Staff",
        "assigned_to_phone": to_u.phone if to_u else "",
        "assigned_by_id": t.assigned_by_id,
        "assigned_by_name": by_u.name.replace(" (Owner)", "") if by_u else "CEO",
        "style_id": t.style_id,
        "style_name": st.style_name if st else "",
        "po_id": t.po_id,
        "due_at": due_utc.isoformat() if due_utc else None,
        "is_overdue": is_overdue,
        "priority": t.priority,
        "status": t.status,
        "completion_note": t.completion_note or "",
        "completion_photo_url": t.completion_photo_url or "",
        "completed_at": t.completed_at.isoformat() if t.completed_at else None,
        "created_at": t.created_at.isoformat() if t.created_at else None,
    }


def create_ceo_quick_task(
    db: Session,
    actor: User,
    assigned_to_id: int,
    title: str,
    instructions: str = "",
    due_at: Optional[datetime] = None,
    priority: str = "normal",
    style_id: Optional[int] = None,
    po_id: Optional[int] = None,
) -> CeoQuickTask:
    target = db.query(User).filter(User.id == assigned_to_id, User.active == True).first()
    if not target:
        raise ValueError("Assigned staff member not found")
    prio = "urgent" if (priority or "").lower() == "urgent" else "normal"
    t = CeoQuickTask(
        title=title.strip(),
        instructions=(instructions or "").strip(),
        assigned_to_id=target.id,
        assigned_by_id=actor.id,
        style_id=style_id,
        po_id=po_id,
        due_at=due_at or (_utcnow() + timedelta(hours=4)),
        priority=prio,
        status="open",
    )
    db.add(t)
    db.flush()
    for ch in ("app_push", "whatsapp"):
        record_notification(
            db,
            recipient=target,
            channel=ch,
            escalation_level=99 if prio == "urgent" else 0,
            event_type="ceo_quick_task",
            title=f"{'URGENT ' if prio == 'urgent' else ''}CEO Task · {title.strip()[:90]}",
            message_body=(
                f"Hi {target.name.split()[0]}, {actor.name.replace(' (Owner)', '')} assigned you a quick task: "
                f"'{title.strip()}'. {instructions.strip() or 'Please complete and mark Done in My Tasks.'}"
            ),
            style_id=style_id,
            po_id=po_id,
            triggered_by_id=actor.id,
        )
    db.commit()
    db.refresh(t)
    return t


# ---------------------------------------------------------------------------
# EMERGENCY MERCHANDISER HANDOVER + VISUAL CLASSROOM BRIEFING GENERATOR
# ---------------------------------------------------------------------------

def serialize_handover(h: MerchandiserHandover, users_map: Dict[int, User]) -> Dict[str, Any]:
    fu = users_map.get(h.from_user_id)
    tu = users_map.get(h.to_user_id)
    iu = users_map.get(h.initiated_by_id)
    style_ids = json.loads(h.style_ids_json or "[]")
    ack_ids = json.loads(h.acknowledged_style_ids_json or "[]")
    briefings = json.loads(h.briefing_json or "[]")
    return {
        "id": h.id,
        "from_user_id": h.from_user_id,
        "from_user_name": fu.name if fu else "Outgoing",
        "to_user_id": h.to_user_id,
        "to_user_name": tu.name if tu else "Incoming",
        "initiated_by_name": iu.name.replace(" (Owner)", "") if iu else "CEO",
        "reason": h.reason or "",
        "status": h.status,
        "total_styles": len(style_ids),
        "acknowledged_count": len(ack_ids),
        "acknowledged_style_ids": ack_ids,
        "style_ids": style_ids,
        "briefings": briefings,
        "completed_at": h.completed_at.isoformat() if h.completed_at else None,
        "created_at": h.created_at.isoformat() if h.created_at else None,
    }


def execute_merchandiser_handover(
    db: Session,
    actor: User,
    from_user_id: int,
    to_user_id: int,
    style_ids: Optional[List[int]] = None,
    reason: str = "Immediate merchandiser replacement",
    custom_steps: Optional[List[str]] = None,
) -> MerchandiserHandover:
    """
    Atomically transfers styles & open quick tasks from outgoing -> incoming merchandiser AND builds
    an interactive 'Visual Classroom' briefing pack per style (garment flat, shipment countdown,
    buyer penalty traps, pinned Brand/PO/Style meeting directives, visual step & proof walkthrough,
    active courier AWBs, Round-2 rejections, Tiruppur vendor contacts, and First-24h Action Plan).
    """
    if from_user_id == to_user_id:
        raise ValueError("Outgoing and incoming merchandiser must be different people.")

    now = _utcnow()
    users_map = {u.id: u for u in db.query(User).all()}
    from_u = users_map.get(from_user_id)
    to_u = users_map.get(to_user_id)
    if not from_u or not to_u:
        raise ValueError("Outgoing or incoming merchandiser not found.")

    q = (
        db.query(Style)
        .options(
            selectinload(Style.po),
            selectinload(Style.checkpoints).selectinload(Checkpoint.vendor),
            selectinload(Style.checkpoints).selectinload(Checkpoint.photos),
            selectinload(Style.checkpoints).selectinload(Checkpoint.colorways),
            selectinload(Style.checkpoints).selectinload(Checkpoint.comments),
        )
        .filter(
            Style.deleted_at.is_(None),
            Style.status.in_(["active", "pending_verification"]),
            Style.assigned_merchandiser_id == from_user_id,
        )
    )
    if style_ids:
        q = q.filter(Style.id.in_(style_ids))
    styles = [s for s in q.all() if s.po and s.po.deleted_at is None]
    if not styles:
        raise ValueError(f"{from_u.name} has no matching active styles to hand over.")

    briefings: List[Dict[str, Any]] = []
    transferred_ids: List[int] = []

    for st in styles:
        po = st.po
        transferred_ids.append(st.id)

        # 1. Reassign style (and single-style PO pointer) to incoming merchandiser
        st.assigned_merchandiser_id = to_u.id
        if to_u.manager_id:
            st.assigned_manager_id = to_u.manager_id
        if len([s for s in po.styles if s.deleted_at is None]) <= 1:
            po.assigned_merchandiser_id = to_u.id
            if to_u.manager_id:
                po.assigned_manager_id = to_u.manager_id

        # 2. Gather pinned directives across Style + PO + Brand
        notes_bundle = list_entity_notes_scoped(db, "style", str(st.id), include_inherited=True)
        pinned_rules = [
            {
                "scope": p.get("inherited_from") or p.get("scope_type", "style").title(),
                "title": p.get("title") or p.get("note_kind", "directive").replace("_", " ").title(),
                "body": p.get("body", ""),
                "author": p.get("author_name", ""),
            }
            for p in notes_bundle["pinned_directives"]
        ]

        # 3. Compile visual timeline walkthrough, proofs, AWBs, rejections, vendors, comments & 24h checklist
        enabled_cps = [c for c in st.checkpoints if c.is_enabled]
        completed_steps = []
        active_or_late_steps = []
        waiting_external_steps = []
        active_vendors: List[Dict[str, Any]] = []
        seen_vids = set()
        rejections = []
        recent_comments = []
        first_24h_steps: List[str] = list(custom_steps or [])

        for cp in enabled_cps:
            lag_h = compute_lag_hours(cp, now)
            tr = detect_courier_and_url(cp.courier_awb or "")
            if cp.vendor and cp.vendor.id not in seen_vids:
                seen_vids.add(cp.vendor.id)
                active_vendors.append(
                    {
                        "id": cp.vendor.id,
                        "name": cp.vendor.name,
                        "category": cp.vendor.category,
                        "contact_person": cp.vendor.contact_person,
                        "phone": cp.vendor.phone,
                        "stage_label": cp.stage_label,
                    }
                )
            for cw in cp.colorways:
                if cw.status == "rejected" or cw.round_number > 1:
                    rejections.append(
                        f"{cp.stage_label}: {cw.color_name} ({cw.pantone_code or 'Shade'}) — Round {cw.round_number} ({cw.status})"
                    )
            for cm in cp.comments[-2:]:
                au = users_map.get(cm.author_id)
                recent_comments.append(
                    f"[{cp.stage_label}] {(au.name.replace(' (Owner)', '') if au else 'Team')}: {cm.body}"
                )

            if cp.status == "approved":
                completed_steps.append(
                    {
                        "stage_label": cp.stage_label,
                        "proof_url": cp.photos[-1].public_url if cp.photos else "",
                        "remarks": cp.remarks or "",
                    }
                )
            elif cp.status in ("waiting_external", "submitted"):
                waiting_external_steps.append(
                    {
                        "stage_label": cp.stage_label,
                        "external_party": cp.external_party or po.buyer_name,
                        "courier_awb": cp.courier_awb or "",
                        "tracking_url": tr["tracking_url"],
                    }
                )
                first_24h_steps.append(
                    f"Follow up with {cp.external_party or po.buyer_name} on sent {cp.stage_label}"
                    + (f" (AWB {cp.courier_awb})" if cp.courier_awb else "")
                )
            elif cp.status not in ("not_applicable",):
                unlocked, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
                if unlocked:
                    active_or_late_steps.append(
                        {
                            "checkpoint_id": cp.id,
                            "stage_label": cp.stage_label,
                            "target_date": cp.target_date,
                            "lag_hours": lag_h,
                            "lag_human": format_duration_human(lag_h) if lag_h > 0 else "On track",
                            "delay_reason": cp.delay_reason_note or "",
                        }
                    )
                    if lag_h > 0:
                        first_24h_steps.insert(
                            0,
                            f"URGENT: Unblock {cp.stage_label} ({format_duration_human(lag_h)} overdue)"
                            + (f" with {cp.vendor.name} ({cp.vendor.phone})" if cp.vendor else ""),
                        )

        if not first_24h_steps:
            first_24h_steps.append(f"Review planned milestone dates for {st.style_name} and confirm Day-1 parallel sampling tracks.")

        ship_raw = st.shipment_date or po.earliest_shipment_date
        days_to_ship = None
        if ship_raw:
            try:
                days_to_ship = (datetime.strptime(ship_raw[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc) - now).days
            except ValueError:
                pass

        penalties = [p.get("title", "") for p in json.loads(po.penalty_warnings_json or "[]") if p.get("title")]

        briefings.append(
            {
                "style_id": st.id,
                "po_id": po.id,
                "buyer_name": po.buyer_name,
                "po_number": po.po_number,
                "style_code": st.style_code,
                "style_name": st.style_name,
                "thumbnail_url": st.thumbnail_url or "",
                "total_pieces": st.total_pieces,
                "shipment_date": ship_raw,
                "days_to_ship": days_to_ship,
                "fabric_description": st.fabric_description or po.fabric_description or "",
                "pinned_directives": pinned_rules[:6],
                "penalty_flags": penalties[:4],
                "completed_count": len(completed_steps),
                "total_steps": len(enabled_cps),
                "completed_steps": completed_steps[:6],
                "active_steps": active_or_late_steps[:6],
                "waiting_external": waiting_external_steps[:4],
                "rejections": rejections[:5],
                "vendors": active_vendors[:5],
                "recent_comments": recent_comments[-5:],
                "first_24h_checklist": list(dict.fromkeys(first_24h_steps))[:6],
            }
        )

        # Log audit trail on first checkpoint
        if st.checkpoints:
            db.add(
                CheckpointHistory(
                    checkpoint_id=st.checkpoints[0].id,
                    po_id=po.id,
                    actor_id=actor.id,
                    action_type="emergency_handover",
                    note=f"Handed over from {from_u.name} to {to_u.name}: {reason}",
                )
            )
        notify_style_reassigned(db, st, to_u.id, actor, f"Handover from {from_u.name}: {reason}")

    # Transfer open CEO quick tasks too!
    open_tasks = (
        db.query(CeoQuickTask)
        .filter(CeoQuickTask.assigned_to_id == from_user_id, CeoQuickTask.status != "done")
        .all()
    )
    for t in open_tasks:
        t.assigned_to_id = to_u.id

    handover = MerchandiserHandover(
        from_user_id=from_u.id,
        to_user_id=to_u.id,
        initiated_by_id=actor.id,
        reason=(reason or "Immediate merchandiser replacement").strip(),
        status="in_progress",
        style_ids_json=json.dumps(transferred_ids),
        briefing_json=json.dumps(briefings),
        acknowledged_style_ids_json="[]",
    )
    db.add(handover)
    db.flush()

    for ch in ("app_push", "whatsapp"):
        record_notification(
            db,
            recipient=to_u,
            channel=ch,
            escalation_level=99,
            event_type="handover_assigned",
            title=f"Handover Classroom Ready · {len(transferred_ids)} Style(s) from {from_u.name}",
            message_body=(
                f"Hi {to_u.name.split()[0]}, {actor.name.replace(' (Owner)', '')} transferred {len(transferred_ids)} active style(s) "
                f"from {from_u.name} to you ({reason}). Open your Handover Classroom inside My Tasks to review timelines, vendor contacts, and urgent 24h priorities."
            ),
            triggered_by_id=actor.id,
        )
    db.commit()
    db.refresh(handover)
    return handover
