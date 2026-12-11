"""
Workspace Operations Router (/api/ops/*):
- 4-Level Collaborative Notes & Pinned Meeting Summaries (Brand, PO, Style + inherited Brand/PO directives)
- CEO Quick-Task Delegation (with proof photo & completion notification back to CEO)
- Waiting on Buyer / Lab Aging Tracker + 1-Click Follow-Up Drafts
- Courier Consignment / AWB Tracker (DHL, FedEx, Blue Dart, DTDC, Aramex, UPS)
- Emergency Merchandiser Handover + Interactive 'Visual Classroom' Briefing & Sign-off
- Production Handover Controls (Inline Vendor Category, Change/Reset Password, Clear Demo Data)
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import (
    AppSettings,
    CeoQuickTask,
    Checkpoint,
    CheckpointComment,
    CheckpointHistory,
    CheckpointPhoto,
    CheckpointVendor,
    ColorwayApproval,
    EntityNote,
    MerchandiserHandover,
    NotificationLog,
    PORevision,
    PurchaseOrder,
    ScheduledMeeting,
    Style,
    SubPurchaseOrder,
    User,
    Vendor,
)
from app.services.auth import (
    get_current_user,
    get_manager_subordinate_ids,
    hash_password,
    require_manager_or_owner,
    require_owner,
    verify_password,
)
from app.services.escalation_engine import record_notification
from app.services.ops_service import (
    build_waiting_external_items,
    create_ceo_quick_task,
    create_entity_note,
    detect_courier_and_url,
    execute_merchandiser_handover,
    list_entity_notes_scoped,
    lookup_courier_consignments,
    serialize_entity_note,
    serialize_handover,
    serialize_quick_task,
)
from app.services.storage import save_checkpoint_photo

router = APIRouter(prefix="/api/ops", tags=["ops"])


# ---------------------------------------------------------------------------
# 1. 4-LEVEL NOTES & PINNED MEETING SUMMARIES / DIRECTIVES
# ---------------------------------------------------------------------------

class EntityNoteCreateRequest(BaseModel):
    scope_type: str  # brand | po | style
    scope_key: str
    body: str = Field(..., min_length=1, max_length=3000)
    note_kind: str = "comment"  # comment | meeting_summary | directive
    title: str = ""
    pinned: bool = False
    meeting_id: Optional[int] = None


class EntityNotePinRequest(BaseModel):
    pinned: bool


@router.get("/notes")
def get_entity_notes(
    scope_type: str,
    scope_key: str,
    include_inherited: bool = True,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return list_entity_notes_scoped(db, scope_type, scope_key, include_inherited=include_inherited)


@router.post("/notes")
def post_entity_note(
    payload: EntityNoteCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        n = create_entity_note(
            db,
            author=current_user,
            scope_type=payload.scope_type,
            scope_key=payload.scope_key,
            body=payload.body,
            note_kind=payload.note_kind,
            title=payload.title,
            pinned=payload.pinned,
            meeting_id=payload.meeting_id,
        )
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    users_map = {u.id: u for u in db.query(User).all()}
    return serialize_entity_note(n, users_map)


@router.patch("/notes/{note_id}/pin")
def toggle_pin_entity_note(
    note_id: int,
    payload: EntityNotePinRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    n = db.query(EntityNote).filter(EntityNote.id == note_id).first()
    if not n:
        raise HTTPException(status_code=404, detail="Note not found")
    n.pinned = bool(payload.pinned)
    db.commit()
    users_map = {u.id: u for u in db.query(User).all()}
    return serialize_entity_note(n, users_map)


@router.delete("/notes/{note_id}")
def delete_entity_note(
    note_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    n = db.query(EntityNote).filter(EntityNote.id == note_id).first()
    if not n:
        raise HTTPException(status_code=404, detail="Note not found")
    if current_user.role != "owner" and n.author_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the CEO or the note author can delete this note.")
    db.delete(n)
    db.commit()
    return {"deleted": True, "id": note_id}


# ---------------------------------------------------------------------------
# 2. CEO QUICK-TASK DELEGATION
# ---------------------------------------------------------------------------

class QuickTaskCreateRequest(BaseModel):
    assigned_to_id: int
    title: str = Field(..., min_length=2, max_length=240)
    instructions: str = ""
    due_in_hours: float = 4.0
    priority: str = "normal"  # normal | urgent
    style_id: Optional[int] = None
    po_id: Optional[int] = None


class QuickTaskUpdateRequest(BaseModel):
    status: str  # open | in_progress | done
    completion_note: str = ""


@router.get("/tasks")
def list_quick_tasks(
    assigned_to_id: Optional[int] = None,
    include_done: bool = True,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = db.query(CeoQuickTask)
    if current_user.role == "merchandiser":
        q = q.filter(CeoQuickTask.assigned_to_id == current_user.id)
    elif current_user.role == "manager":
        team_ids = get_manager_subordinate_ids(db, current_user.id) | {current_user.id}
        q = q.filter(CeoQuickTask.assigned_to_id.in_(list(team_ids)))
    elif assigned_to_id:
        q = q.filter(CeoQuickTask.assigned_to_id == assigned_to_id)

    if not include_done:
        q = q.filter(CeoQuickTask.status != "done")

    tasks = q.order_by(CeoQuickTask.status.asc(), CeoQuickTask.created_at.desc()).limit(60).all()
    users_map = {u.id: u for u in db.query(User).all()}
    style_ids = [t.style_id for t in tasks if t.style_id]
    styles_map = {s.id: s for s in db.query(Style).filter(Style.id.in_(style_ids)).all()} if style_ids else {}
    return {"tasks": [serialize_quick_task(t, users_map, styles_map) for t in tasks]}


@router.post("/tasks")
def create_quick_task_endpoint(
    payload: QuickTaskCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    due = datetime.now(timezone.utc) + timedelta(hours=max(0.5, float(payload.due_in_hours or 4.0)))
    try:
        t = create_ceo_quick_task(
            db,
            actor=current_user,
            assigned_to_id=payload.assigned_to_id,
            title=payload.title,
            instructions=payload.instructions,
            due_at=due,
            priority=payload.priority,
            style_id=payload.style_id,
            po_id=payload.po_id,
        )
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    users_map = {u.id: u for u in db.query(User).all()}
    styles_map = {t.style_id: db.query(Style).filter(Style.id == t.style_id).first()} if t.style_id else {}
    return serialize_quick_task(t, users_map, styles_map)


@router.patch("/tasks/{task_id}")
def update_quick_task(
    task_id: int,
    payload: QuickTaskUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    t = db.query(CeoQuickTask).filter(CeoQuickTask.id == task_id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    if current_user.role == "merchandiser" and t.assigned_to_id != current_user.id:
        raise HTTPException(status_code=403, detail="You can only update tasks assigned to you.")
    st = payload.status if payload.status in ("open", "in_progress", "done") else t.status
    was_done = t.status == "done"
    t.status = st
    if payload.completion_note:
        t.completion_note = payload.completion_note.strip()
    if st == "done" and not was_done:
        t.completed_at = datetime.now(timezone.utc)
        assigner = db.query(User).filter(User.id == t.assigned_by_id).first()
        if assigner:
            record_notification(
                db,
                recipient=assigner,
                channel="app_push",
                escalation_level=0,
                event_type="ceo_quick_task_done",
                title=f"Task Completed · {current_user.name} · {t.title[:80]}",
                message_body=(
                    f"{current_user.name} marked '{t.title}' as Done."
                    + (f" Note: {t.completion_note}" if t.completion_note else "")
                ),
                style_id=t.style_id,
                po_id=t.po_id,
                triggered_by_id=current_user.id,
            )
    db.commit()
    db.refresh(t)
    users_map = {u.id: u for u in db.query(User).all()}
    styles_map = {t.style_id: db.query(Style).filter(Style.id == t.style_id).first()} if t.style_id else {}
    return serialize_quick_task(t, users_map, styles_map)


@router.post("/tasks/{task_id}/photo")
async def upload_quick_task_photo(
    task_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    t = db.query(CeoQuickTask).filter(CeoQuickTask.id == task_id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    if current_user.role == "merchandiser" and t.assigned_to_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not allowed")
    data = await file.read()
    _, url = save_checkpoint_photo(data, file.filename or f"task_{task_id}.jpg", file.content_type or "image/jpeg")
    t.completion_photo_url = url
    db.commit()
    return {"completion_photo_url": url}


# ---------------------------------------------------------------------------
# 3. WAITING ON BUYER / LAB AGING VIEW + COURIER CONSIGNMENT TRACKER
# ---------------------------------------------------------------------------

@router.get("/waiting-external")
def list_waiting_external(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    items = build_waiting_external_items(db, current_user)
    return {
        "total": len(items),
        "critical_count": sum(1 for x in items if x["urgency"] == "critical"),
        "items": items,
    }


@router.get("/track-courier")
def track_courier(
    q: str = "",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    matches = lookup_courier_consignments(db, q)
    direct = detect_courier_and_url(q) if q.strip() else None
    return {
        "query": q,
        "direct_lookup": direct,
        "matched_dispatches": matches,
    }


class CourierTrackingUpdateRequest(BaseModel):
    courier_awb: Optional[str] = None
    tracking_note: str = Field(..., min_length=2, max_length=500)


@router.post("/checkpoints/{cp_id}/tracking-update")
def log_courier_tracking_update(
    cp_id: int,
    payload: CourierTrackingUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = db.query(Checkpoint).filter(Checkpoint.id == cp_id).first()
    if not cp:
        raise HTTPException(status_code=404, detail="Checkpoint not found")
    if payload.courier_awb is not None and payload.courier_awb.strip():
        cp.courier_awb = payload.courier_awb.strip()
    note_txt = payload.tracking_note.strip()
    cp.remarks = f"{cp.remarks} | Courier: {note_txt}".strip(" |") if cp.remarks else f"Courier: {note_txt}"
    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=current_user.id,
            action_type="courier_tracking_update",
            old_status=cp.status,
            new_status=cp.status,
            note=f"[{cp.courier_awb or 'AWB'}] {note_txt}",
        )
    )
    db.commit()
    return {
        "ok": True,
        "checkpoint_id": cp.id,
        "courier": detect_courier_and_url(cp.courier_awb or ""),
        "remarks": cp.remarks,
    }


# ---------------------------------------------------------------------------
# 4. EMERGENCY MERCHANDISER HANDOVER + VISUAL CLASSROOM BRIEFING
# ---------------------------------------------------------------------------

class HandoverCreateRequest(BaseModel):
    from_user_id: int
    to_user_id: int
    style_ids: Optional[List[int]] = None
    reason: str = "Immediate merchandiser replacement"
    custom_steps: Optional[List[str]] = None


@router.get("/handovers")
def list_handovers(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = db.query(MerchandiserHandover)
    if current_user.role == "merchandiser":
        q = q.filter(MerchandiserHandover.to_user_id == current_user.id)
    elif current_user.role == "manager":
        team_ids = get_manager_subordinate_ids(db, current_user.id) | {current_user.id}
        q = q.filter(
            (MerchandiserHandover.from_user_id.in_(list(team_ids)))
            | (MerchandiserHandover.to_user_id.in_(list(team_ids)))
        )
    rows = q.order_by(MerchandiserHandover.created_at.desc()).limit(25).all()
    users_map = {u.id: u for u in db.query(User).all()}
    return {"handovers": [serialize_handover(h, users_map) for h in rows]}


@router.post("/handovers")
def create_handover_endpoint(
    payload: HandoverCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    try:
        h = execute_merchandiser_handover(
            db,
            actor=current_user,
            from_user_id=payload.from_user_id,
            to_user_id=payload.to_user_id,
            style_ids=payload.style_ids,
            reason=payload.reason,
            custom_steps=payload.custom_steps,
        )
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    users_map = {u.id: u for u in db.query(User).all()}
    return serialize_handover(h, users_map)


@router.post("/handovers/{handover_id}/acknowledge/{style_id}")
def acknowledge_handover_style(
    handover_id: int,
    style_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    h = db.query(MerchandiserHandover).filter(MerchandiserHandover.id == handover_id).first()
    if not h:
        raise HTTPException(status_code=404, detail="Handover not found")
    if current_user.role == "merchandiser" and h.to_user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the incoming merchandiser can sign off this handover.")

    style_ids = json.loads(h.style_ids_json or "[]")
    ack_ids = json.loads(h.acknowledged_style_ids_json or "[]")
    if style_id in style_ids and style_id not in ack_ids:
        ack_ids.append(style_id)
        h.acknowledged_style_ids_json = json.dumps(ack_ids)

    if style_ids and len(ack_ids) >= len(style_ids) and h.status != "completed":
        h.status = "completed"
        h.completed_at = datetime.now(timezone.utc)
        initiator = db.query(User).filter(User.id == h.initiated_by_id).first()
        if initiator:
            record_notification(
                db,
                recipient=initiator,
                channel="app_push",
                escalation_level=0,
                event_type="handover_completed",
                title=f"Handover Classroom Complete · {current_user.name}",
                message_body=(
                    f"{current_user.name} reviewed and signed off all {len(style_ids)} transferred style(s) "
                    f"in the Visual Handover Classroom."
                ),
                triggered_by_id=current_user.id,
            )
    db.commit()
    db.refresh(h)
    users_map = {u.id: u for u in db.query(User).all()}
    return serialize_handover(h, users_map)


# ---------------------------------------------------------------------------
# 5. PRODUCTION HANDOVER CONTROLS (VENDOR CATEGORY, PASSWORDS, CLEAR DEMO DATA)
# ---------------------------------------------------------------------------

class AddVendorCategoryRequest(BaseModel):
    category: str = Field(..., min_length=2, max_length=60)


@router.post("/vendor-categories")
def add_vendor_category_inline(
    payload: AddVendorCategoryRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    cfg = db.query(AppSettings).first()
    if not cfg:
        raise HTTPException(status_code=404, detail="Settings not initialized")
    cats = json.loads(cfg.vendor_categories_json or "[]")
    clean = payload.category.strip()
    if clean and not any(c.lower() == clean.lower() for c in cats):
        cats.append(clean)
        cfg.vendor_categories_json = json.dumps(cats)
        db.commit()
    return {"vendor_categories": cats}


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=6, max_length=120)


@router.post("/change-password")
def change_own_password(
    payload: ChangePasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.password_hash and not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    current_user.password_hash = hash_password(payload.new_password)
    db.commit()
    return {"ok": True, "message": "Password updated successfully."}


class ResetStaffPasswordRequest(BaseModel):
    new_password: str = Field(..., min_length=6, max_length=120)


@router.post("/reset-password/{user_id}")
def reset_staff_password(
    user_id: int,
    payload: ResetStaffPasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    u = db.query(User).filter(User.id == user_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="User not found")
    u.password_hash = hash_password(payload.new_password)
    db.commit()
    return {"ok": True, "message": f"Password reset for {u.name}."}


class ClearDemoDataRequest(BaseModel):
    confirm_phrase: str
    keep_vendors: bool = False


@router.post("/clear-demo-data")
def clear_demo_data(
    payload: ClearDemoDataRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """
    Production Go-Live Reset (CEO-only): wipes all demo POs, styles, checkpoints, alerts, tasks,
    handovers, entity notes, meetings (and optionally dummy vendors) while PRESERVING all Team/User
    accounts, AppSettings (Gemini/R2/Email config), and Jarvis Executive Memories!
    """
    if (payload.confirm_phrase or "").strip().upper() != "CLEAR DEMO":
        raise HTTPException(status_code=422, detail='Type "CLEAR DEMO" to confirm clearing demo orders and starting fresh.')

    counts = {
        "orders": db.query(PurchaseOrder).count(),
        "styles": db.query(Style).count(),
        "vendors": 0 if payload.keep_vendors else db.query(Vendor).count(),
    }

    # Delete child tables in FK-safe order
    db.query(CheckpointComment).delete(synchronize_session=False)
    db.query(CheckpointHistory).delete(synchronize_session=False)
    db.query(CheckpointPhoto).delete(synchronize_session=False)
    db.query(CheckpointVendor).delete(synchronize_session=False)
    db.query(ColorwayApproval).delete(synchronize_session=False)
    db.query(NotificationLog).delete(synchronize_session=False)
    db.query(CeoQuickTask).delete(synchronize_session=False)
    db.query(MerchandiserHandover).delete(synchronize_session=False)
    db.query(EntityNote).delete(synchronize_session=False)
    db.query(ScheduledMeeting).delete(synchronize_session=False)
    db.query(Checkpoint).delete(synchronize_session=False)
    db.query(Style).delete(synchronize_session=False)
    db.query(SubPurchaseOrder).delete(synchronize_session=False)
    db.query(PORevision).delete(synchronize_session=False)
    db.query(PurchaseOrder).delete(synchronize_session=False)
    if not payload.keep_vendors:
        db.query(Vendor).delete(synchronize_session=False)
    db.commit()
    return {
        "ok": True,
        "cleared": counts,
        "message": (
            f"Cleared {counts['orders']} demo PO(s), {counts['styles']} style(s)"
            + (f", and {counts['vendors']} dummy vendor(s)" if not payload.keep_vendors else " (kept vendors)")
            + ". Your Team accounts, Settings, and Jarvis Executive Memory are untouched."
        ),
    }
