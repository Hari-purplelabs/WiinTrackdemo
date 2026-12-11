from __future__ import annotations

import json
from datetime import datetime, timezone
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import (
    AppSettings,
    Checkpoint,
    CheckpointComment,
    CheckpointHistory,
    CheckpointPhoto,
    CheckpointVendor,
    ColorwayApproval,
    PurchaseOrder,
    Style,
    User,
    Vendor,
)
from app.routers.styles import serialize_style_checkpoint
from app.schemas import (
    CheckpointCommentCreate,
    CheckpointUpdateRequest,
    CheckpointVendorAttachRequest,
    ColorwayCreateRequest,
    ColorwayUpdateRequest,
    DelayReasonRequest,
    RejectLoopRequest,
)
from app.services.auth import ensure_style_access, get_current_user
from app.services.escalation_engine import (
    format_short_date_str,
    get_owner,
    is_checkpoint_unlocked_dag,
    notify_colorway_rejected,
    notify_owner_sample_sent,
    notify_owner_stage_completed,
    record_notification,
    resolve_effective_assignee,
)
from app.services.sheet_sync import export_excel_in_background
from app.services.storage import save_checkpoint_photo

router = APIRouter(prefix="/api/checkpoints", tags=["checkpoints"])


def _append_round_log(cp: Checkpoint, event: str, label: str, dt: datetime, note: str = "") -> None:
    """Appends a structured chronological round entry (Sent / Commented / Rev Sent / Approved) for CEO tracker fidelity."""
    try:
        entries = json.loads(getattr(cp, "round_log_json", "[]") or "[]")
        if not isinstance(entries, list):
            entries = []
    except Exception:
        entries = []
    entries.append(
        {
            "round": int(cp.revision_round or 1),
            "event": event,
            "label": label,
            "date": dt.strftime("%Y-%m-%d"),
            "raw_date": dt.strftime("%d/%m"),
            "note": (note or "").strip()[:160],
        }
    )
    cp.round_log_json = json.dumps(entries[-20:])


def _validate_target_date_sanity(target_date: str | None, style: Style | None, po: PurchaseOrder | None) -> None:
    """Catches real-world Excel date mistakes: dates after Handover or New-Year rollover typos (e.g. Jan 2026 after Dec 2026)."""
    if not target_date:
        return
    td = target_date.strip()[:10]
    try:
        t_dt = datetime.strptime(td, "%Y-%m-%d")
    except ValueError:
        return

    ship_raw = (style.shipment_date if style else None) or (po.earliest_shipment_date if po else None)
    if ship_raw:
        try:
            s_dt = datetime.strptime(ship_raw.strip()[:10], "%Y-%m-%d")
            if t_dt > s_dt:
                raise HTTPException(
                    status_code=422,
                    detail=f"Planned date ({td}) is after the Handover date ({ship_raw[:10]}). Check the date or year.",
                )
        except ValueError:
            pass

    order_raw = po.order_date if po else None
    if order_raw:
        try:
            o_dt = datetime.strptime(order_raw.strip()[:10], "%Y-%m-%d")
            if (o_dt - t_dt).days > 45:
                suggested = f"{t_dt.year + 1}-{t_dt.month:02d}-{t_dt.day:02d}"
                raise HTTPException(
                    status_code=422,
                    detail=f"Planned date ({td}) is before PO date ({order_raw[:10]}) — likely a year typo. Did you mean {suggested}?",
                )
        except ValueError:
            pass


def _check_planning_gate(db: Session, cp: Checkpoint, incoming_target_date: str | None = None) -> None:
    """Enforces Step 0.5 (Setup Planned Milestone Dates) before any Phase 2–4 execution can start."""
    if not cp.style_id or cp.stage_key == "po_received":
        return
    sibling_cps = [c for c in db.query(Checkpoint).filter(Checkpoint.style_id == cp.style_id).all() if c.is_enabled]
    effective_td = (incoming_target_date or "").strip() or cp.target_date
    has_execution_started = any(
        c.status in ("approved", "submitted", "waiting_external", "in_progress", "rejected")
        for c in sibling_cps
        if c.stage_key != "po_received"
    )
    missing_siblings = [
        c
        for c in sibling_cps
        if c.stage_key != "po_received"
        and c.status not in ("approved", "not_applicable", "awaiting_details")
        and (c.id != cp.id and not c.target_date or c.id == cp.id and not effective_td)
    ]
    if not has_execution_started and missing_siblings:
        raise HTTPException(
            status_code=409,
            detail="Setup planned milestone dates first before starting execution on Step 1.",
        )
    if not effective_td:
        raise HTTPException(
            status_code=409,
            detail=f"Set a planned target date for '{cp.stage_label}' first before starting or completing it.",
        )


def _check_dag_gate(db: Session, cp: Checkpoint) -> None:
    """Enforces real Tiruppur DAG dependencies (allows parallel tracks, blocks downstream gates)."""
    if not cp.style_id:
        return
    sibling_cps = db.query(Checkpoint).filter(Checkpoint.style_id == cp.style_id).all()
    unlocked, blockers = is_checkpoint_unlocked_dag(cp, sibling_cps)
    if not unlocked:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot complete '{cp.stage_label}' yet — finish {', '.join(blockers)} first.",
        )


def _load_cp_full(db: Session, checkpoint_id: int) -> Checkpoint:
    cp = (
        db.query(Checkpoint)
        .options(
            selectinload(Checkpoint.photos),
            selectinload(Checkpoint.history),
            selectinload(Checkpoint.comments),
            selectinload(Checkpoint.extra_vendors),
            selectinload(Checkpoint.colorways),
        )
        .filter(Checkpoint.id == checkpoint_id)
        .first()
    )
    if not cp:
        raise HTTPException(status_code=404, detail="Checkpoint not found")
    return cp


@router.patch("/{checkpoint_id}")
def update_checkpoint(
    checkpoint_id: int,
    payload: CheckpointUpdateRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
    cfg = db.query(AppSettings).first()
    old_status = cp.status

    if payload.status in ("submitted", "approved"):
        _check_planning_gate(db, cp, payload.target_date)
        _check_dag_gate(db, cp)
        enforce_photo = (cfg.mandatory_photo_checkpoints if cfg else True) and cp.requires_photo
        if enforce_photo and len(cp.photos) == 0:
            raise HTTPException(
                status_code=422,
                detail=f"Add a proof photo (DC, fabric, or process photo) before completing '{cp.stage_label}'.",
            )
    elif payload.status == "waiting_external" and cp.is_sample_stage:
        _check_planning_gate(db, cp, payload.target_date)
        _check_dag_gate(db, cp)
    elif payload.status == "in_progress":
        _check_planning_gate(db, cp, payload.target_date)

    now = datetime.now(timezone.utc)
    if payload.is_enabled is not None:
        cp.is_enabled = payload.is_enabled
    if payload.target_date is not None:
        cleaned_td = payload.target_date.strip() or None
        _validate_target_date_sanity(cleaned_td, style, po)
        cp.target_date = cleaned_td
    if payload.sent_date is not None:
        sd = payload.sent_date.strip()
        if sd:
            try:
                cp.sent_at = datetime.strptime(sd[:10], "%Y-%m-%d").replace(hour=12, tzinfo=timezone.utc)
            except ValueError:
                cp.sent_at = now
        else:
            cp.sent_at = None
    if payload.vendor_id is not None:
        cp.vendor_id = payload.vendor_id if payload.vendor_id > 0 else None
    if payload.courier_awb is not None:
        cp.courier_awb = payload.courier_awb.strip()
    if payload.remarks is not None:
        cp.remarks = payload.remarks.strip()

    if payload.clock_mode in ("internal", "external"):
        cp.clock_mode = payload.clock_mode
        if payload.clock_mode == "external":
            cp.external_wait_since = now
            if payload.external_party:
                cp.external_party = payload.external_party.strip()
            if not payload.status:
                cp.status = "waiting_external"
        else:
            cp.external_wait_since = None

    if payload.external_party is not None:
        cp.external_party = payload.external_party.strip()

    actor_id = current_user.id
    if payload.status:
        cp.status = payload.status
        if payload.status == "in_progress" and not cp.started_at:
            cp.started_at = now
            cp.clock_mode = "internal"
        elif payload.status == "awaiting_details":
            cp.clock_mode = "external"
            cp.external_wait_since = cp.external_wait_since or now
            if not cp.external_party:
                cp.external_party = "Buyer / Licensor (A/W Details)"
        elif payload.status == "waiting_external":
            cp.clock_mode = "external"
            cp.external_wait_since = cp.external_wait_since or now
            if cp.is_sample_stage:
                if not cp.sent_at or old_status == "rejected":
                    cp.sent_at = now
                if old_status != "waiting_external":
                    ev_key = "rev_sent" if (cp.revision_round or 1) > 1 else "sent"
                    ev_lbl = "Rev Sent" if ev_key == "rev_sent" else "Sent"
                    _append_round_log(cp, ev_key, ev_lbl, cp.sent_at or now, cp.remarks)
            if not cp.external_party:
                cp.external_party = "Testing Lab" if cp.stage_key == "testing_sample" else (po.buyer_name if po else "Buyer")
        elif payload.status == "not_applicable":
            cp.clock_mode = "internal"
            cp.completed_at = now
            cp.completed_by_id = actor_id
        elif payload.status in ("submitted", "approved"):
            if cp.is_sample_stage and not cp.sent_at:
                cp.sent_at = now
            cp.completed_at = now
            cp.completed_by_id = actor_id
            cp.clock_mode = "internal"
            if cp.is_sample_stage and old_status != "approved":
                _append_round_log(cp, "approved", "Approved", now, cp.remarks)

    assignee_id = (style.assigned_merchandiser_id if style else None) or (po.assigned_merchandiser_id if po else None)
    _, orig_merch = resolve_effective_assignee(db, assignee_id)
    cover_for_id = orig_merch.id if (orig_merch and current_user.id != orig_merch.id) else None

    note_text = payload.remarks or (
        f"Assigned vendor #{cp.vendor_id}" if payload.vendor_id is not None and not payload.status else f"Updated {cp.stage_label} ({old_status} → {cp.status})"
    )
    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=actor_id,
            acting_as_cover_for_id=cover_for_id,
            action_type="status_updated" if payload.status else "updated",
            old_status=old_status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=note_text,
        )
    )

    if po and old_status != cp.status:
        if cp.status == "waiting_external" and cp.is_sample_stage:
            notify_owner_sample_sent(db, po, cp, current_user, orig_merch, photo_count=len(cp.photos), style=style)
        elif cp.status in ("submitted", "approved"):
            notify_owner_stage_completed(db, po, cp, current_user, orig_merch, photo_count=len(cp.photos), style=style)

    if style:
        enabled = [c for c in style.checkpoints if c.is_enabled]
        if enabled and all(c.status in ("approved", "not_applicable") for c in enabled):
            style.status = "cleared_for_mass_prod"

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    cp = _load_cp_full(db, checkpoint_id)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    return serialize_style_checkpoint(cp, users_map, vendors_map)



@router.post("/{checkpoint_id}/photos")
async def upload_checkpoint_photo(
    checkpoint_id: int,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    caption: str = Form(""),
    photo_type: str = Form("process_photo"),
    courier_awb: str = Form(""),
    capture_source: str = Form("live_camera"),
    uploaded_by_id: int = Form(0),
    mark_status: str = Form(""),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    cfg = db.query(AppSettings).first()
    if cfg and cfg.live_camera_only and capture_source != "live_camera":
        raise HTTPException(
            status_code=403,
            detail="Live Camera Only is enabled in Settings — please take a fresh photo with the camera.",
        )

    if mark_status in ("submitted", "approved", "waiting_external", "in_progress"):
        _check_planning_gate(db, cp)
    if mark_status in ("submitted", "approved", "waiting_external"):
        _check_dag_gate(db, cp)

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty photo file")

    file_path, public_url = save_checkpoint_photo(data, file.filename or "proof.jpg", file.content_type or "image/jpeg")
    actor_id = current_user.id

    photo = CheckpointPhoto(
        checkpoint_id=cp.id,
        po_id=cp.po_id,
        file_path=file_path,
        public_url=public_url,
        original_filename=file.filename or "proof.jpg",
        mime_type=file.content_type or "image/jpeg",
        file_size_bytes=len(data),
        capture_source=capture_source,
        photo_type=photo_type,
        caption=caption.strip(),
        courier_awb=courier_awb.strip(),
        revision_round=cp.revision_round,
        uploaded_by_id=actor_id,
    )
    db.add(photo)
    if courier_awb.strip():
        cp.courier_awb = courier_awb.strip()

    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
    now = datetime.now(timezone.utc)
    old_status = cp.status
    if mark_status in ("submitted", "approved", "in_progress", "waiting_external"):
        cp.status = mark_status
        if mark_status == "waiting_external":
            cp.clock_mode = "external"
            cp.external_wait_since = now
            if cp.is_sample_stage:
                cp.sent_at = now
                if old_status != "waiting_external":
                    ev_key = "rev_sent" if (cp.revision_round or 1) > 1 else "sent"
                    ev_lbl = "Rev Sent" if ev_key == "rev_sent" else "Sent"
                    _append_round_log(cp, ev_key, ev_lbl, now, caption)
            if not cp.external_party:
                cp.external_party = "Testing Lab" if cp.stage_key == "testing_sample" else (po.buyer_name if po else "Buyer")
        elif mark_status in ("submitted", "approved"):
            if cp.is_sample_stage and not cp.sent_at:
                cp.sent_at = now
            cp.completed_at = now
            cp.completed_by_id = actor_id
            cp.clock_mode = "internal"
            if cp.is_sample_stage and old_status != "approved":
                _append_round_log(cp, "approved", "Approved", now, caption)

    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=actor_id,
            action_type="photo_uploaded",
            old_status=old_status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=f"Added {photo_type.replace('_', ' ')}: {caption or file.filename}",
        )
    )
    db.flush()

    if po and mark_status in ("submitted", "approved", "waiting_external"):
        assignee_id = (style.assigned_merchandiser_id if style else None) or po.assigned_merchandiser_id
        _, orig_merch = resolve_effective_assignee(db, assignee_id)
        if mark_status == "waiting_external" and cp.is_sample_stage:
            notify_owner_sample_sent(db, po, cp, current_user, orig_merch, photo_count=len(cp.photos) + 1, style=style)
        elif mark_status in ("submitted", "approved"):
            notify_owner_stage_completed(db, po, cp, current_user, orig_merch, photo_count=len(cp.photos) + 1, style=style)
    if style:
        enabled = [c for c in style.checkpoints if c.is_enabled]
        if enabled and all(c.status in ("approved", "not_applicable") for c in enabled):
            style.status = "cleared_for_mass_prod"

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    cp = _load_cp_full(db, checkpoint_id)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    return serialize_style_checkpoint(cp, users_map, vendors_map)



@router.post("/{checkpoint_id}/vendors")
def attach_extra_vendor(
    checkpoint_id: int,
    payload: CheckpointVendorAttachRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Attach multiple outside Tiruppur job-work vendors (e.g. Print + Embroidery + Washing) to a checkpoint."""
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    vendor = db.query(Vendor).filter(Vendor.id == payload.vendor_id, Vendor.active == True).first()
    if not vendor:
        raise HTTPException(status_code=404, detail="Vendor not found")
    cv = CheckpointVendor(
        checkpoint_id=cp.id,
        vendor_id=vendor.id,
        process_label=payload.process_label.strip() or vendor.category,
        dc_number=payload.dc_number.strip(),
        notes=payload.notes.strip(),
    )
    db.add(cv)
    if not cp.vendor_id:
        cp.vendor_id = vendor.id
    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=current_user.id,
            action_type="vendor_attached",
            old_status=cp.status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=f"Attached {vendor.name} ({cv.process_label})",
        )
    )
    db.commit()
    cp = _load_cp_full(db, checkpoint_id)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    return serialize_style_checkpoint(cp, users_map, vendors_map)


@router.delete("/{checkpoint_id}/vendors/{cv_id}")
def remove_extra_vendor(
    checkpoint_id: int,
    cv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cv = db.query(CheckpointVendor).filter(CheckpointVendor.id == cv_id, CheckpointVendor.checkpoint_id == checkpoint_id).first()
    if not cv:
        raise HTTPException(status_code=404, detail="Vendor attachment not found")
    db.delete(cv)
    db.commit()
    return {"removed": True, "id": cv_id}


@router.post("/{checkpoint_id}/colorways")
def add_colorway_row(
    checkpoint_id: int,
    payload: ColorwayCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    if not cp.style_id:
        raise HTTPException(status_code=400, detail="Checkpoint is not linked to a style")
    cw = ColorwayApproval(
        style_id=cp.style_id,
        checkpoint_id=cp.id,
        color_name=payload.color_name.strip(),
        pantone_code=payload.pantone_code.strip(),
        round_number=1,
        status="pending",
        notes=payload.notes.strip(),
        updated_by_id=current_user.id,
    )
    db.add(cw)
    db.commit()
    db.refresh(cw)
    return {
        "id": cw.id,
        "color_name": cw.color_name,
        "pantone_code": cw.pantone_code,
        "round_number": cw.round_number,
        "status": cw.status,
        "notes": cw.notes,
    }


@router.patch("/colorways/{colorway_id}")
def update_colorway_status(
    colorway_id: int,
    payload: ColorwayUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Per-colorway approval / partial rejection — rejecting 1 shade bumps ONLY that shade to Round N+1 without wiping approved shades!"""
    cw = db.query(ColorwayApproval).filter(ColorwayApproval.id == colorway_id).first()
    if not cw:
        raise HTTPException(status_code=404, detail="Colorway record not found")

    if payload.pantone_code is not None:
        cw.pantone_code = payload.pantone_code.strip()
    if payload.notes is not None:
        cw.notes = payload.notes.strip()
    if payload.status:
        if payload.status == "rejected" and cw.status != "rejected":
            cw.round_number += 1
        cw.status = payload.status
    cw.updated_by_id = current_user.id
    cw.updated_at = datetime.now(timezone.utc)

    # Record clean history entry on parent checkpoint & notify team when a shade is rejected!
    cp = db.query(Checkpoint).filter(Checkpoint.id == cw.checkpoint_id).first()
    if cp:
        db.add(
            CheckpointHistory(
                checkpoint_id=cp.id,
                po_id=cp.po_id,
                actor_id=current_user.id,
                action_type="colorway_updated",
                old_status=cp.status,
                new_status=cp.status,
                revision_round=cw.round_number,
                note=f"Shade '{cw.color_name}' -> {cw.status.upper()} (Round {cw.round_number}) {cw.notes}".strip(),
            )
        )
        if payload.status == "rejected":
            notify_colorway_rejected(db, cp, cw.color_name, cw.round_number, cw.notes, current_user)
    db.commit()
    db.refresh(cw)
    return {
        "id": cw.id,
        "checkpoint_id": cw.checkpoint_id,
        "color_name": cw.color_name,
        "pantone_code": cw.pantone_code,
        "round_number": cw.round_number,
        "status": cw.status,
        "notes": cw.notes,
        "updated_at": cw.updated_at.isoformat() if cw.updated_at else None,
    }


@router.post("/{checkpoint_id}/delay-reason")
def submit_delay_reason(
    checkpoint_id: int,
    payload: DelayReasonRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    cp.delay_reason_category = payload.delay_reason_category.strip()
    cp.delay_reason_note = payload.delay_reason_note.strip()
    cp.revised_eta = payload.revised_eta.strip() if payload.revised_eta else None
    cp.delay_reason_submitted_at = datetime.now(timezone.utc)

    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=current_user.id,
            action_type="delay_reason_logged",
            old_status=cp.status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=f"[{cp.delay_reason_category}] {cp.delay_reason_note} (New ETA: {cp.revised_eta or 'Not set'})",
        )
    )

    owner = get_owner(db)
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
    if po:
        mgr_id = (style.assigned_manager_id if style else None) or po.assigned_manager_id
        mgr, _ = resolve_effective_assignee(db, mgr_id)
        style_title = style.style_name if style else po.style_name
        eta_lbl = format_short_date_str(cp.revised_eta) if cp.revised_eta else "not set"
        dr_title = f"Delay Reason Logged · {po.buyer_name} · {cp.stage_label}"
        dr_body = (
            f"{current_user.name} logged a delay reason for '{cp.stage_label}' on {style_title} (PO {po.po_number}): "
            f"{cp.delay_reason_category} — {cp.delay_reason_note}. Revised target: {eta_lbl}."
        )
        for rec in [u for u in (owner, mgr) if u and u.id != current_user.id]:
            record_notification(
                db,
                recipient=rec,
                channel="app_push",
                escalation_level=0,
                event_type="delay_reason_received",
                title=dr_title,
                message_body=dr_body,
                po_id=po.id,
                style_id=cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=current_user.id,
            )

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    cp = _load_cp_full(db, checkpoint_id)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    return serialize_style_checkpoint(cp, users_map, vendors_map)



@router.post("/{checkpoint_id}/reject")
def reject_and_loop_checkpoint(
    checkpoint_id: int,
    payload: RejectLoopRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    old_status = cp.status
    now_rej = datetime.now(timezone.utc)
    _append_round_log(cp, "commented", "Commented", now_rej, payload.reason)
    cp.status = "rejected"
    cp.revision_round += 1
    cp.clock_mode = "internal"
    cp.external_wait_since = None
    if payload.new_target_date:
        cp.target_date = payload.new_target_date.strip()
    cp.remarks = f"Round {cp.revision_round - 1} rejected: {payload.reason.strip()}"

    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=current_user.id,
            action_type="rejected_loop",
            old_status=old_status,
            new_status="rejected",
            revision_round=cp.revision_round,
            note=f"Buyer rejected — started Round {cp.revision_round}: {payload.reason}",
        )
    )

    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
    style = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
    if po:
        assignee_id = (style.assigned_merchandiser_id if style else None) or po.assigned_merchandiser_id
        merch, orig = resolve_effective_assignee(db, assignee_id)
        mgr_id = (style.assigned_manager_id if style else None) or po.assigned_manager_id
        mgr, _ = resolve_effective_assignee(db, mgr_id)
        owner = get_owner(db)
        style_title = style.style_name if style else po.style_name
        due_txt = format_short_date_str(cp.target_date) if cp.target_date else "please set target date"
        rej_title = f"Buyer Rejected (Round {cp.revision_round}) · {po.buyer_name} · {cp.stage_label}"
        rej_body = (
            f"Buyer rejected '{cp.stage_label}' on {style_title} (PO {po.po_number}). "
            f"Feedback: {payload.reason.strip()}. Round {cp.revision_round} target: {due_txt}."
        )
        if merch:
            cover = f" (covering for {orig.name})" if orig else ""
            for ch in ("app_push", "whatsapp"):
                record_notification(
                    db,
                    recipient=merch,
                    channel=ch,
                    escalation_level=99,
                    event_type="sample_rejected",
                    title=rej_title,
                    message_body=f"Hi {merch.name.split()[0]}{cover}, {rej_body}",
                    po_id=po.id,
                    style_id=cp.style_id,
                    checkpoint_id=cp.id,
                    triggered_by_id=current_user.id,
                )
        for rec in [u for u in (mgr, owner) if u and u.id != current_user.id]:
            record_notification(
                db,
                recipient=rec,
                channel="app_push",
                escalation_level=0,
                event_type="sample_rejected",
                title=rej_title,
                message_body=rej_body,
                po_id=po.id,
                style_id=cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=current_user.id,
            )

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    cp = _load_cp_full(db, checkpoint_id)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    return serialize_style_checkpoint(cp, users_map, vendors_map)


def _serialize_comment(cm: CheckpointComment, users_map: dict[int, User]) -> dict:
    author = users_map.get(cm.author_id)
    role_raw = author.role if author else "merchandiser"
    role_label = "CEO / Owner" if role_raw == "owner" else "Manager" if role_raw == "manager" else "Merchandiser"
    created_iso = None
    if cm.created_at:
        dt = cm.created_at if cm.created_at.tzinfo else cm.created_at.replace(tzinfo=timezone.utc)
        created_iso = dt.isoformat()
    return {
        "id": cm.id,
        "checkpoint_id": cm.checkpoint_id,
        "body": cm.body,
        "author_id": cm.author_id,
        "author_name": author.name if author else "Team Member",
        "author_role": role_raw,
        "author_role_label": role_label,
        "created_at": created_iso,
    }


@router.get("/{checkpoint_id}/comments")
def list_checkpoint_comments(
    checkpoint_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    users_map = {u.id: u for u in db.query(User).all()}
    return {"comments": [_serialize_comment(cm, users_map) for cm in (cp.comments or [])]}


@router.post("/{checkpoint_id}/comments")
def add_checkpoint_comment(
    checkpoint_id: int,
    payload: CheckpointCommentCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Open collaborative comment thread on any step — freely added & seen by CEO, Manager, and Merchandiser."""
    cp = _load_cp_full(db, checkpoint_id)
    if cp.style_id:
        ensure_style_access(db, current_user, cp.style_id)
    text = payload.body.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Comment cannot be empty.")

    cm = CheckpointComment(
        checkpoint_id=cp.id,
        po_id=cp.po_id,
        author_id=current_user.id,
        body=text,
    )
    db.add(cm)
    db.add(
        CheckpointHistory(
            checkpoint_id=cp.id,
            po_id=cp.po_id,
            actor_id=current_user.id,
            action_type="comment_added",
            old_status=cp.status,
            new_status=cp.status,
            revision_round=cp.revision_round,
            note=f"Commented: {text[:180]}",
        )
    )
    db.commit()
    db.refresh(cm)
    users_map = {u.id: u for u in db.query(User).all()}
    return _serialize_comment(cm, users_map)
