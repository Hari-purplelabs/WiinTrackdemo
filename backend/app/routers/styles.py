from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import fitz
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import (
    Checkpoint,
    CheckpointHistory,
    CheckpointVendor,
    ColorwayApproval,
    PurchaseOrder,
    Style,
    User,
    Vendor,
)
from app.schemas import BulkStyleActionRequest, StyleCreate, StylePlanDatesRequest, StyleUpdate
from app.services.auth import (
    ensure_style_access,
    get_accessible_style_ids,
    get_current_user,
    get_manager_subordinate_ids,
    require_manager_or_owner,
)
from app.services.escalation_engine import (
    compute_lag_hours,
    is_checkpoint_unlocked_dag,
    notify_buyer_input_received,
    notify_handoff_to_production,
    notify_style_reassigned,
    parse_target_datetime,
    resolve_effective_assignee_from_map,
)
from app.services.po_extractor import extract_tech_pack_document
from app.services.po_factory import (
    compute_suggested_plan_dates,
    create_checkpoints_for_style,
    default_inputs_readiness,
    extract_thumbnail_from_pdf,
    generate_style_thumbnail_png,
)
from app.services.sheet_sync import export_excel_in_background
from app.services.storage import has_stored_file, read_stored_file_bytes, save_checkpoint_photo, save_tech_pack
from app.services.tech_pack_parsers import release_pdf_memory

router = APIRouter(prefix="/api/styles", tags=["styles"])


def _fmt_short_date(dt: Optional[datetime]) -> str:
    if not dt:
        return ""
    return dt.strftime("%d %b")


def human_timing_label(cp: Checkpoint, lag_hours: float) -> str:
    """Plain-English timing description: 'Sent 03 Oct · Approved 12 Oct', 'A/W Details', 'N/A', '4 days late'."""
    if cp.status == "not_applicable":
        return "N/A"
    if cp.status == "awaiting_details":
        return "A/W Details"
    if cp.status == "approved":
        if cp.stage_key == "po_received":
            return "Received"
        if cp.is_sample_stage and cp.sent_at and cp.completed_at:
            return f"Sent {_fmt_short_date(cp.sent_at)} · Approved {_fmt_short_date(cp.completed_at)}"
        due = parse_target_datetime(cp.target_date)
        done = cp.completed_at
        if due and done:
            if done.tzinfo is None:
                done = done.replace(tzinfo=timezone.utc)
            diff_h = (done - due).total_seconds() / 3600.0
            if diff_h <= -24:
                return f"{int(abs(diff_h) // 24)}d early"
            if diff_h <= 0:
                return "On time"
            if diff_h < 24:
                return f"{int(round(diff_h))}h late"
            return f"{int(round(diff_h / 24))}d late"
        return "Done"

    if cp.clock_mode == "external" or cp.status == "waiting_external":
        if cp.is_sample_stage and cp.sent_at:
            return f"Sent {_fmt_short_date(cp.sent_at)} · Waiting on {cp.external_party or 'buyer'}"
        return f"Waiting on {cp.external_party or 'buyer'}"
    if cp.status == "rejected":
        return f"Revision needed (Round {cp.revision_round})"
    if not cp.target_date:
        return "Date not set"

    if lag_hours > 0:
        if lag_hours >= 24:
            days = round(lag_hours / 24)
            return f"{days} {'day' if days == 1 else 'days'} late"
        hrs = max(1, round(lag_hours))
        return f"{hrs} {'hour' if hrs == 1 else 'hours'} late"

    rem_h = abs(lag_hours)
    if rem_h < 24:
        hrs = max(1, round(rem_h))
        return f"Due in {hrs} {'hour' if hrs == 1 else 'hours'}"
    days = round(rem_h / 24)
    return f"Due in {days} {'day' if days == 1 else 'days'}"


def serialize_vendor_brief(v: Optional[Vendor]) -> Optional[Dict[str, Any]]:
    if not v:
        return None
    maps_url = v.google_maps_url or (
        f"https://www.google.com/maps/search/?api=1&query={v.name.replace(' ', '+')}+{v.address.replace(' ', '+')}+{v.city.replace(' ', '+')}"
    )
    return {
        "id": v.id,
        "name": v.name,
        "category": v.category,
        "contact_person": v.contact_person,
        "phone": v.phone,
        "address": v.address,
        "city": v.city,
        "distance_km": round(float(v.distance_km or 0.0), 1),
        "avg_turnaround_days": round(float(v.avg_turnaround_days or 0.0), 1),
        "google_maps_url": maps_url,
    }


def serialize_style_checkpoint(
    cp: Checkpoint,
    users_map: Dict[int, User],
    vendors_map: Dict[int, Vendor],
    *,
    include_details: bool = True,
    include_history: bool = True,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    lag_h = compute_lag_hours(cp, now)
    is_overdue = cp.is_enabled and lag_h > 0 and cp.clock_mode == "internal" and cp.status not in ("approved", "not_applicable", "awaiting_details")
    is_silent_risk = cp.status == "not_started" and cp.target_date is not None and -24.0 <= lag_h < 0 and cp.clock_mode == "internal"

    # Visual timeline state: green (on time/ahead), red (late/rejected), orange (waiting/due soon), neutral (upcoming/NA)
    if cp.status == "not_applicable":
        timeline_color = "neutral"
    elif cp.status == "approved":
        if cp.stage_key == "po_received":
            timeline_color = "green"
        else:
            due = parse_target_datetime(cp.target_date)
            done = cp.completed_at
            if due and done:
                if done.tzinfo is None:
                    done = done.replace(tzinfo=timezone.utc)
                timeline_color = "red" if (done - due).total_seconds() > 3600 else "green"
            else:
                timeline_color = "green"
    elif is_overdue or cp.status == "rejected":
        timeline_color = "red"
    elif cp.status == "awaiting_details" or cp.clock_mode == "external" or cp.status == "waiting_external":
        timeline_color = "amber"
    elif cp.status in ("in_progress", "submitted"):
        timeline_color = "green"
    elif is_silent_risk:
        timeline_color = "orange"
    else:
        timeline_color = "neutral"

    try:
        depends_on = json.loads(cp.depends_on_json or "[]")
    except Exception:
        depends_on = []

    base: Dict[str, Any] = {
        "id": cp.id,
        "po_id": cp.po_id,
        "style_id": cp.style_id,
        "stage_key": cp.stage_key,
        "stage_label": cp.stage_label,
        "sort_order": cp.sort_order,
        "track": cp.track or "intake",
        "depends_on": depends_on,
        "is_optional": cp.is_optional,
        "is_enabled": cp.is_enabled,
        "trigger_reason": cp.trigger_reason,
        "supports_rejection_loop": cp.supports_rejection_loop,
        "requires_photo": cp.requires_photo,
        "is_sample_stage": bool(cp.is_sample_stage),
        "suggested_vendor_category": cp.suggested_vendor_category,
        "vendor_id": cp.vendor_id,
        "vendor": serialize_vendor_brief(vendors_map.get(cp.vendor_id)) if cp.vendor_id else None,
        "status": cp.status,
        "clock_mode": cp.clock_mode,
        "external_party": cp.external_party,
        "target_date": cp.target_date,
        "sent_at": cp.sent_at.isoformat() if cp.sent_at else None,
        "missing_date": cp.is_enabled and not cp.target_date and cp.status not in ("approved", "not_applicable", "awaiting_details"),
        "lag_hours": lag_h,
        "timing_label": human_timing_label(cp, lag_h),
        "timeline_color": timeline_color,
        "is_overdue": is_overdue,
        "is_silent_risk": is_silent_risk,
        "started_at": cp.started_at.isoformat() if cp.started_at else None,
        "completed_at": cp.completed_at.isoformat() if cp.completed_at else None,
        "completed_by_name": users_map[cp.completed_by_id].name if cp.completed_by_id in users_map else None,
        "revision_round": cp.revision_round,
        "round_log": json.loads(getattr(cp, "round_log_json", "[]") or "[]"),
        "courier_awb": cp.courier_awb,
        "remarks": cp.remarks,
        "delay_reason_category": cp.delay_reason_category,
        "delay_reason_note": cp.delay_reason_note,
        "revised_eta": cp.revised_eta,
        "owner_asked_reason_at": cp.owner_asked_reason_at.isoformat() if cp.owner_asked_reason_at else None,
        "photo_count": len(cp.photos) if include_details else 0,
        "comment_count": len(cp.comments) if include_details else 0,
    }

    if include_details:
        base["extra_vendors"] = [
            {
                "id": cv.id,
                "vendor_id": cv.vendor_id,
                "process_label": cv.process_label,
                "dc_number": cv.dc_number,
                "notes": cv.notes,
                "vendor": serialize_vendor_brief(vendors_map.get(cv.vendor_id)),
            }
            for cv in (cp.extra_vendors or [])
        ]
        base["colorways"] = [
            {
                "id": cw.id,
                "color_name": cw.color_name,
                "pantone_code": cw.pantone_code,
                "round_number": cw.round_number,
                "status": cw.status,
                "notes": cw.notes,
                "photo_url": cw.photo_url,
                "updated_at": cw.updated_at.isoformat() if cw.updated_at else None,
            }
            for cw in (cp.colorways or [])
        ]
        base["photos"] = [
            {
                "id": p.id,
                "public_url": p.public_url,
                "original_filename": p.original_filename,
                "capture_source": p.capture_source,
                "photo_type": p.photo_type,
                "caption": p.caption,
                "courier_awb": p.courier_awb,
                "revision_round": p.revision_round,
                "uploaded_by_name": users_map[p.uploaded_by_id].name if p.uploaded_by_id in users_map else "Staff",
                "uploaded_at": p.uploaded_at.isoformat() if p.uploaded_at else None,
            }
            for p in sorted(cp.photos, key=lambda x: x.uploaded_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
        ]
        base["history"] = (
            [
                {
                    "id": h.id,
                    "action_type": h.action_type,
                    "old_status": h.old_status,
                    "new_status": h.new_status,
                    "revision_round": h.revision_round,
                    "note": h.note,
                    "actor_name": users_map[h.actor_id].name if h.actor_id in users_map else "System",
                    "cover_for_name": users_map[h.acting_as_cover_for_id].name if h.acting_as_cover_for_id in users_map else None,
                    "created_at": h.created_at.isoformat() if h.created_at else None,
                }
                for h in cp.history[:20]
            ]
            if include_history
            else []
        )
        base["comments"] = [
            {
                "id": cm.id,
                "checkpoint_id": cm.checkpoint_id,
                "body": cm.body,
                "author_id": cm.author_id,
                "author_name": users_map[cm.author_id].name if cm.author_id in users_map else "Team Member",
                "author_role": users_map[cm.author_id].role if cm.author_id in users_map else "merchandiser",
                "author_role_label": (
                    "CEO / Owner"
                    if (cm.author_id in users_map and users_map[cm.author_id].role == "owner")
                    else "Manager"
                    if (cm.author_id in users_map and users_map[cm.author_id].role == "manager")
                    else "Merchandiser"
                ),
                "created_at": (
                    cm.created_at.replace(tzinfo=timezone.utc) if cm.created_at and cm.created_at.tzinfo is None else cm.created_at
                ).isoformat()
                if cm.created_at
                else None,
            }
            for cm in (cp.comments or [])
        ]
    return base


def serialize_style(
    style: Style,
    db: Session,
    users_map: Optional[Dict[int, User]] = None,
    vendors_map: Optional[Dict[int, Vendor]] = None,
    include_full_po: bool = False,
    photo_counts_by_cp: Optional[Dict[int, int]] = None,
    now: Optional[datetime] = None,
    include_pdf_scan: bool = True,
    include_history: bool = True,
) -> Dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    if users_map is None:
        users_map = {u.id: u for u in db.query(User).all()}
    if vendors_map is None:
        vendors_map = {v.id: v for v in db.query(Vendor).all()}

    po = style.po
    merch_id = style.assigned_merchandiser_id or po.assigned_merchandiser_id
    mgr_id = style.assigned_manager_id or po.assigned_manager_id
    eff_merch, orig_merch = resolve_effective_assignee_from_map(users_map, merch_id, now)

    raw_cps = style.checkpoints if style.checkpoints else po.checkpoints
    cps = [
        serialize_style_checkpoint(
            c,
            users_map,
            vendors_map,
            include_details=include_full_po,
            include_history=include_history,
            now=now,
        )
        for c in raw_cps
    ]
    if not include_full_po and photo_counts_by_cp is not None:
        for c in cps:
            c["photo_count"] = photo_counts_by_cp.get(c["id"], 0)

    enabled_cps = [c for c in cps if c["is_enabled"]]
    raw_by_id = {c.id: c for c in raw_cps}

    # Mandatory Planning Gate: Step 0 (PO + Tech Pack intake) -> Setup Planned Milestone Dates -> Step 1+ unlocks!
    # A style is planning-complete once every enabled Phase 2–4 milestone (not approved/N/A/A/W Details) has a planned target_date.
    missing_plan_cps = [
        c
        for c in enabled_cps
        if c["stage_key"] != "po_received"
        and c["status"] not in ("approved", "not_applicable", "awaiting_details")
        and not c["target_date"]
    ]
    planning_complete = len(missing_plan_cps) == 0
    has_execution_started = any(
        c["status"] in ("approved", "submitted", "waiting_external", "in_progress", "rejected")
        for c in enabled_cps
        if c["stage_key"] != "po_received"
    )
    planning_gate_blocking = (not planning_complete) and (not has_execution_started)

    # DAG-based step_state: completed | current (ALL unlocked active parallel tracks!) | locked (blocked by planning gate or upstream DAG deps!)
    active_steps: List[Dict[str, Any]] = []
    for c in enabled_cps:
        if c["status"] in ("approved", "not_applicable"):
            c["step_state"] = "completed"
            c["locked_reason"] = ""
            c["blocking_stages"] = []
        elif planning_gate_blocking:
            c["step_state"] = "locked"
            c["blocking_stages"] = ["Setup Planned Dates"]
            c["locked_reason"] = "Setup planned milestone dates first"
            c["timeline_color"] = "neutral"
            c["is_overdue"] = False
            c["is_silent_risk"] = False
            if not c["target_date"] and c["status"] != "awaiting_details":
                c["timing_label"] = "Plan date"
        else:
            raw_cp = raw_by_id[c["id"]]
            unlocked, blockers = is_checkpoint_unlocked_dag(raw_cp, raw_cps)
            if unlocked:
                if not c["target_date"] and c["status"] not in ("awaiting_details", "waiting_external"):
                    c["step_state"] = "locked"
                    c["blocking_stages"] = ["Setup Planned Dates"]
                    c["locked_reason"] = "Set planned date for this milestone first"
                    c["timeline_color"] = "neutral"
                    c["is_overdue"] = False
                    c["is_silent_risk"] = False
                    c["timing_label"] = "Plan date"
                else:
                    c["step_state"] = "current"
                    c["locked_reason"] = ""
                    c["blocking_stages"] = []
                    active_steps.append(c)
            else:
                c["step_state"] = "locked"
                c["blocking_stages"] = blockers
                c["locked_reason"] = f"Waiting on: {', '.join(blockers[:3])}"
                # Locked future steps should NOT trigger overdue/red noise prematurely
                c["timeline_color"] = "neutral"
                c["is_overdue"] = False
                c["is_silent_risk"] = False
                if not c["target_date"]:
                    c["timing_label"] = "Upcoming"

    for c in cps:
        c.setdefault("step_state", "locked")
        c.setdefault("locked_reason", "")
        c.setdefault("blocking_stages", [])

    # Primary current step for summary pill (prioritize overdue/rejected active step, then first active step)
    primary_current = None
    if planning_gate_blocking:
        primary_current = None
    elif active_steps:
        primary_current = sorted(
            active_steps,
            key=lambda x: (0 if x["is_overdue"] or x["status"] == "rejected" else 1, -x["lag_hours"], x["sort_order"]),
        )[0]
    elif enabled_cps:
        primary_current = enabled_cps[-1]

    current_idx = enabled_cps.index(primary_current) if (primary_current and primary_current in enabled_cps) else 0 if planning_gate_blocking else max(len(enabled_cps) - 1, 0)
    completed_cnt = sum(1 for c in enabled_cps if c["status"] in ("approved", "not_applicable"))
    overdue_cps = [c for c in enabled_cps if c["is_overdue"]]
    max_lag = max((c["lag_hours"] for c in overdue_cps), default=0.0)

    # Check if Test Sample has been SENT (or approved) and all pre-PP steps are clear -> ready for Mass Production Handoff!
    test_cp = next((c for c in enabled_cps if c["stage_key"] == "testing_sample"), None)
    pp_cp = next((c for c in enabled_cps if c["stage_key"] == "pp_sample"), None)
    merchandising_handoff_ready = bool(
        test_cp
        and test_cp["status"] in ("waiting_external", "submitted", "approved")
        and (not pp_cp or pp_cp["status"] in ("approved", "not_applicable"))
    )

    try:
        inputs_readiness = default_inputs_readiness(json.loads(style.inputs_readiness_json or "{}"))
    except Exception:
        inputs_readiness = default_inputs_readiness()
    pending_inputs_count = sum(1 for v in inputs_readiness.values() if v.get("status") in ("pending", "test_copy"))

    days_to_ship = None
    ship_date = style.shipment_date or po.earliest_shipment_date
    if ship_date:
        try:
            sdt = datetime.strptime(ship_date[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            days_to_ship = (sdt - now).days
        except ValueError:
            pass

    if planning_gate_blocking:
        schedule_state = "attention"
        schedule_summary = "Setup planned dates"
    elif len(overdue_cps) > 0:
        schedule_state = "late"
        if max_lag >= 24:
            days = round(max_lag / 24)
            schedule_summary = f"{days} {'day' if days == 1 else 'days'} late"
        else:
            schedule_summary = f"{max(1, round(max_lag))}h late"
    elif any(c["is_silent_risk"] for c in active_steps):
        schedule_state = "attention"
        sr = next(c for c in active_steps if c["is_silent_risk"])
        schedule_summary = sr["timing_label"]
    elif active_steps and all(c["clock_mode"] == "external" for c in active_steps):
        schedule_state = "waiting"
        schedule_summary = active_steps[0]["timing_label"]
    else:
        schedule_state = "on_time"
        schedule_summary = "Ahead of schedule" if completed_cnt >= 3 else "On time"

    result: Dict[str, Any] = {
        "id": style.id,
        "po_id": po.id,
        "buyer_name": po.buyer_name,
        "brand_name": po.brand_name,
        "po_number": po.po_number,
        "revision_number": po.revision_number,
        "order_date": po.order_date,
        "shipment_date": ship_date,
        "days_to_ship": days_to_ship,
        "currency": po.currency,
        "style_code": style.style_code,
        "style_name": style.style_name,
        "season": style.season or po.season or "",
        "pdm_number": style.pdm_number or style.style_code or "",
        "department": style.department or "",
        "wgr": style.wgr or "",
        "licensor": style.licensor or "",
        "license_name": style.license_name or "",
        "fob_price": round(float(style.fob_price or 0.0), 2),
        "document_type": getattr(style, "document_type", None) or getattr(po, "document_type", "commercial_po"),
        "is_rfq": bool(getattr(style, "is_rfq", False) or getattr(po, "is_rfq", False)),
        "spec_status": getattr(style, "spec_status", "complete") or "complete",
        "sample_size": getattr(style, "sample_size", "") or "",
        "photo_size": getattr(style, "photo_size", "") or "",
        "components": json.loads(getattr(style, "components_json", "[]") or "[]"),
        "trims_bom": json.loads(getattr(style, "trims_bom_json", "[]") or "[]"),
        "compliance_checklist": json.loads(getattr(style, "compliance_checklist_json", "[]") or "[]"),
        "artwork_specs": json.loads(getattr(style, "artwork_specs_json", "[]") or "[]"),
        "revision_comments": json.loads(getattr(style, "revision_comments_json", "[]") or "[]"),
        "packaging_notes": getattr(style, "packaging_notes", "") or "",
        "shared_fabric_ref": getattr(style, "shared_fabric_ref", "") or "",
        "requested_shipment_window": getattr(style, "requested_shipment_window", "") or "",
        "requested_extension_days": getattr(style, "requested_extension_days", None),
        "factory_schedule": json.loads(getattr(style, "factory_schedule_json", "{}") or "{}"),
        "inputs_readiness": inputs_readiness,
        "pending_inputs_count": pending_inputs_count,
        "merchandising_handoff_ready": merchandising_handoff_ready,
        "fabric_description": style.fabric_description or po.fabric_description,
        "colors": json.loads(style.colors_json or po.colors_json or "[]"),
        "sizes": json.loads(style.sizes_json or po.sizes_json or "[]"),
        "total_pieces": style.total_pieces,
        "total_value": round(style.total_value or 0.0, 2),
        "status": style.status,
        "pinned": style.pinned,
        "thumbnail_url": style.thumbnail_url,
        "tech_pack_filename": style.tech_pack_filename or "",
        "tech_pack_url": style.tech_pack_url or "",
        "tech_pack_notes": style.tech_pack_notes or "",
        "assigned_manager_id": mgr_id,
        "assigned_manager_name": users_map[mgr_id].name if mgr_id in users_map else None,
        "assigned_merchandiser_id": merch_id,
        "assigned_merchandiser_name": users_map[merch_id].name if merch_id in users_map else None,
        "effective_merchandiser_id": eff_merch.id if eff_merch else None,
        "effective_merchandiser_name": eff_merch.name if eff_merch else None,
        "effective_merchandiser_phone": eff_merch.phone if eff_merch else "",
        "effective_merchandiser_whatsapp": (eff_merch.whatsapp_number or eff_merch.phone) if eff_merch else "",
        "effective_merchandiser_email": eff_merch.email if eff_merch else "",
        "is_covered_on_leave": orig_merch is not None,
        "progress_percent": round((completed_cnt / len(enabled_cps)) * 100) if enabled_cps else 0,
        "completed_steps": completed_cnt,
        "total_steps": len(enabled_cps),
        "active_parallel_count": len(active_steps),
        "current_step_index": current_idx,
        "current_step_label": "Setup Planned Dates" if planning_gate_blocking else (primary_current["stage_label"] if primary_current else "Complete"),
        "current_step_id": primary_current["id"] if primary_current else None,
        "planning_complete": planning_complete,
        "needs_planning": not planning_complete,
        "missing_plan_stages": [
            {
                "id": c["id"],
                "stage_key": c["stage_key"],
                "stage_label": c["stage_label"],
                "track": c["track"],
            }
            for c in missing_plan_cps
        ],
        "schedule_state": schedule_state,
        "schedule_summary": schedule_summary,
        "max_lag_hours": max_lag,
        "overdue_count": len(overdue_cps),
        "missing_dates_count": len(missing_plan_cps),
        "timeline_steps": [
            {
                "id": c["id"],
                "step_no": idx,
                "stage_key": c["stage_key"],
                "stage_label": c["stage_label"],
                "track": c["track"],
                "step_state": c["step_state"],
                "status": c["status"],
                "target_date": c["target_date"],
                "completed_at": c["completed_at"],
                "lag_hours": c["lag_hours"],
                "timing_label": c["timing_label"],
                "color": c["timeline_color"],
                "is_current": c["step_state"] == "current",
                "photo_count": c["photo_count"],
                "vendor_id": c["vendor"]["id"] if c["vendor"] else None,
                "vendor_name": c["vendor"]["name"] if c["vendor"] else None,
            }
            for idx, c in enumerate(enabled_cps)
        ],
    }

    if include_full_po:
        has_pdf = bool(po.stored_pdf_path)
        pdf_page_count = 0
        style_pdf_pages: List[int] = []
        if include_pdf_scan:
            pdf_bytes = read_stored_file_bytes(po.stored_pdf_path) if has_stored_file(po.stored_pdf_path) else None
            has_pdf = bool(pdf_bytes)
            if has_pdf and pdf_bytes:
                doc = None
                try:
                    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
                    pdf_page_count = len(doc)
                    # Find pages specifically belonging to this style_code (crucial for 19-style WavePLM bundles!)
                    code_needle = (style.style_code or "").strip().upper()
                    if code_needle and len(code_needle) >= 4 and pdf_page_count > 1:
                        for idx, pg in enumerate(doc):
                            if code_needle in (pg.get_text("text") or "").upper():
                                style_pdf_pages.append(idx + 1)
                    # Fill interior artwork/sketch pages (e.g. WavePLM pages 26 & 29) that omit text headers
                    if len(style_pdf_pages) >= 2 and (max(style_pdf_pages) - min(style_pdf_pages)) <= 12:
                        style_pdf_pages = list(range(min(style_pdf_pages), max(style_pdf_pages) + 1))
                    if not style_pdf_pages:
                        style_pdf_pages = list(range(1, min(pdf_page_count, 16) + 1))
                except Exception:
                    pass
                finally:
                    if doc is not None:
                        doc.close()
                    release_pdf_memory()
            # Also include any Vision-referenced artwork page numbers (e.g. p.29)
            for art in result.get("artwork_specs") or []:
                pn = art.get("page_number")
                if isinstance(pn, int) and 1 <= pn <= pdf_page_count and pn not in style_pdf_pages:
                    style_pdf_pages.append(pn)
            style_pdf_pages = sorted(set(style_pdf_pages))

        result.update(
            {
                "checkpoints": cps,
                "has_stored_pdf": has_pdf,
                "source_filename": po.source_filename or "",
                "pdf_page_count": pdf_page_count,
                "style_pdf_pages": style_pdf_pages,
                "payment_terms": po.payment_terms,
                "agent_name": po.agent_name,
                "port_of_loading": po.port_of_loading,
                "forwarder": po.forwarder,
                "season": po.season,
                "hs_code": po.hs_code,
                "testing_requirements": po.testing_requirements,
                "packing_and_label_notes": po.packing_and_label_notes,
                "size_spec_chart": (
                    json.loads(getattr(style, "size_spec_chart_json", "[]") or "[]")
                    or json.loads(po.size_spec_chart_json or "[]")
                ),
                "penalty_warnings": json.loads(po.penalty_warnings_json or "[]"),
                "pdf_repair": json.loads(po.pdf_repair_json or "{}"),
                "sub_pos": (
                    [
                        {
                            "id": sp.id,
                            "sub_po_number": sp.sub_po_number,
                            "destination": sp.destination,
                            "shipment_date": sp.shipment_date,
                            "incoterms": sp.incoterms,
                            "forwarder": sp.forwarder,
                            "cartons": sp.cartons,
                            "total_pieces": sp.total_pieces,
                            "net_value": sp.net_value,
                            "notes": sp.notes,
                        }
                        for sp in po.sub_pos
                    ]
                    if include_history
                    else []
                ),
                "revisions": (
                    [
                        {
                            "id": r.id,
                            "from_revision": r.from_revision,
                            "to_revision": r.to_revision,
                            "diffs": json.loads(r.diffs_json or "[]"),
                            "source_filename": r.source_filename,
                            "acknowledged_by_merchandiser": r.acknowledged_by_merchandiser,
                            "created_at": r.created_at.isoformat() if r.created_at else None,
                        }
                        for r in po.revisions
                    ]
                    if include_history
                    else []
                ),
            }
        )
    return result


@router.post("/bulk-action")
def bulk_styles_action(
    payload: BulkStyleActionRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """Bulk Reassign, Pin/Unpin, or Delete multiple selected Styles at once."""
    if payload.action == "delete" and current_user.role != "owner":
        raise HTTPException(status_code=403, detail="Only the Owner/CEO can bulk delete styles.")
    allowed_ids = get_accessible_style_ids(db, current_user)
    styles = db.query(Style).filter(Style.id.in_(payload.style_ids), Style.deleted_at.is_(None)).all()
    if allowed_ids is not None:
        styles = [s for s in styles if s.id in allowed_ids]
    if not styles:
        return {"affected": 0, "action": payload.action}

    now = datetime.now(timezone.utc)
    users_by_id = {u.id: u for u in db.query(User).all()}
    affected = 0
    for st in styles:
        if payload.action == "pin":
            st.pinned = True
            affected += 1
        elif payload.action == "unpin":
            st.pinned = False
            affected += 1
        elif payload.action == "delete":
            st.deleted_at = now
            affected += 1
        elif payload.action == "reassign":
            old_m = st.assigned_merchandiser_id
            if payload.assigned_merchandiser_id is not None:
                st.assigned_merchandiser_id = payload.assigned_merchandiser_id
                mu = users_by_id.get(payload.assigned_merchandiser_id)
                if payload.assigned_manager_id is not None:
                    st.assigned_manager_id = payload.assigned_manager_id
                elif mu and mu.manager_id:
                    st.assigned_manager_id = mu.manager_id
            elif payload.assigned_manager_id is not None:
                st.assigned_manager_id = payload.assigned_manager_id
            if payload.assigned_merchandiser_id is not None and payload.assigned_merchandiser_id != old_m:
                notify_style_reassigned(db, st, payload.assigned_merchandiser_id, current_user, payload.note or "")
            affected += 1

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    return {"affected": affected, "action": payload.action}


@router.get("")
def list_styles(
    sort_by: str = "priority",
    sort_dir: str = "asc",
    status: Optional[str] = "active",
    q: Optional[str] = None,
    buyer: Optional[str] = None,
    stage_key: Optional[str] = None,
    merchandiser_id: Optional[int] = None,
    page: int = 1,
    page_size: int = 50,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from sqlalchemy import func
    from app.models import CheckpointPhoto

    page = max(1, page)
    page_size = max(1, min(page_size, 200))

    allowed_style_ids = get_accessible_style_ids(db, current_user)
    if allowed_style_ids is not None and len(allowed_style_ids) == 0:
        return {"styles": [], "total": 0, "page": page, "page_size": page_size, "total_pages": 1}

    # Eager-load po + checkpoints in just 2 SQL queries (eliminates 4,000+ N+1 queries at 250+ styles!)
    query = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
    )
    if allowed_style_ids is not None:
        query = query.filter(Style.id.in_(allowed_style_ids))
    if status and status != "all":
        query = query.filter(Style.status == status)
    if merchandiser_id:
        query = query.filter(Style.assigned_merchandiser_id == merchandiser_id)

    styles = [s for s in query.all() if s.po and s.po.deleted_at is None]
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}

    # Single aggregate query for photo counts across all checkpoints
    photo_rows = db.query(CheckpointPhoto.checkpoint_id, func.count(CheckpointPhoto.id)).group_by(CheckpointPhoto.checkpoint_id).all()
    photo_counts = {cid: cnt for cid, cnt in photo_rows}
    now = datetime.now(timezone.utc)

    items = [
        serialize_style(s, db, users_map, vendors_map, include_full_po=False, photo_counts_by_cp=photo_counts, now=now)
        for s in styles
    ]

    if buyer:
        items = [i for i in items if i["buyer_name"].lower() == buyer.lower()]
    if stage_key:
        sk = stage_key.strip().lower()
        items = [
            i
            for i in items
            if any(
                t.get("stage_key", "").lower() == sk and t.get("step_state") == "current"
                for t in (i.get("timeline_steps") or [])
            )
        ]
    if q:
        ql = q.strip().lower()
        items = [
            i
            for i in items
            if ql in i["buyer_name"].lower()
            or ql in i["style_name"].lower()
            or ql in i["style_code"].lower()
            or ql in i["po_number"].lower()
            or ql in (i["effective_merchandiser_name"] or "").lower()
        ]

    reverse = sort_dir.lower() == "desc"
    if sort_by == "priority":
        items.sort(
            key=lambda x: (
                0 if x["pinned"] else 1,
                0 if x["overdue_count"] > 0 else 1,
                -x["max_lag_hours"],
                x["days_to_ship"] if x["days_to_ship"] is not None else 9999,
            )
        )
    elif sort_by == "pieces":
        items.sort(key=lambda x: x["total_pieces"], reverse=True if sort_dir == "asc" else False)
    elif sort_by == "value":
        items.sort(key=lambda x: x["total_value"], reverse=True if sort_dir == "asc" else False)
    elif sort_by == "delivery_date":
        items.sort(key=lambda x: x["shipment_date"] or "9999-12-31", reverse=reverse)
    elif sort_by == "inward_date":
        items.sort(key=lambda x: x["order_date"] or "0000-01-01", reverse=not reverse)
    elif sort_by == "buyer":
        items.sort(key=lambda x: x["buyer_name"].lower(), reverse=reverse)
    elif sort_by == "person":
        items.sort(key=lambda x: (x["effective_merchandiser_name"] or "zzz").lower(), reverse=reverse)

    total = len(items)
    total_pages = max(1, math.ceil(total / page_size))
    start = (page - 1) * page_size
    page_items = items[start : start + page_size]

    return {
        "styles": page_items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }


@router.get("/{style_id}")
def get_style_detail(
    style_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    style = (
        db.query(Style)
        .options(
            selectinload(Style.po).selectinload(PurchaseOrder.sub_pos),
            selectinload(Style.po).selectinload(PurchaseOrder.revisions),
            selectinload(Style.checkpoints).selectinload(Checkpoint.photos),
            selectinload(Style.checkpoints).selectinload(Checkpoint.history),
            selectinload(Style.checkpoints).selectinload(Checkpoint.comments),
            selectinload(Style.checkpoints).selectinload(Checkpoint.extra_vendors),
            selectinload(Style.checkpoints).selectinload(Checkpoint.colorways),
        )
        .filter(Style.id == style_id, Style.deleted_at.is_(None))
        .first()
    )
    if not style:
        raise HTTPException(status_code=404, detail="Style not found")
    try:
        ensure_style_access(db, current_user, style.id)
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        # Allow read access when this style was explicitly shared/tagged in an in-app chat channel the user belongs to!
        from app.models import ChatChannel, ChatMessage

        shared_ok = False
        user_channels = db.query(ChatChannel).all()
        member_ch_ids = []
        for ch in user_channels:
            try:
                mids = json.loads(ch.member_ids_json or "[]")
            except Exception:
                mids = []
            if current_user.id in mids:
                member_ch_ids.append(ch.id)
                if ch.linked_style_id == style.id:
                    shared_ok = True
                    break
        if not shared_ok and member_ch_ids:
            tagged = (
                db.query(ChatMessage.id)
                .filter(
                    ChatMessage.channel_id.in_(member_ch_ids),
                    ChatMessage.linked_style_id == style.id,
                )
                .first()
            )
            if tagged:
                shared_ok = True
        if not shared_ok:
            raise
    return serialize_style(style, db, include_full_po=True)


@router.patch("/{style_id}")
def update_style(
    style_id: int,
    payload: StyleUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    style = db.query(Style).filter(Style.id == style_id, Style.deleted_at.is_(None)).first()
    if not style:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)
    if current_user.role == "manager" and payload.assigned_merchandiser_id is not None:
        sub_ids = get_manager_subordinate_ids(db, current_user.id)
        if payload.assigned_merchandiser_id not in sub_ids:
            raise HTTPException(
                status_code=403,
                detail="Managers can only assign styles to merchandisers within their own team.",
            )
    old_status = style.status
    if payload.pinned is not None:
        style.pinned = payload.pinned
    if payload.status in ("active", "cleared_for_mass_prod"):
        style.status = payload.status
        if payload.status == "cleared_for_mass_prod" and old_status != "cleared_for_mass_prod":
            notify_handoff_to_production(db, style, current_user)
    if payload.assigned_manager_id is not None:
        style.assigned_manager_id = payload.assigned_manager_id
    if payload.assigned_merchandiser_id is not None:
        old = style.assigned_merchandiser_id
        style.assigned_merchandiser_id = payload.assigned_merchandiser_id
        # Only update PO header merchandiser if this is a single-style PO
        if len(style.po.styles) <= 1:
            style.po.assigned_merchandiser_id = payload.assigned_merchandiser_id
        if style.checkpoints:
            db.add(
                CheckpointHistory(
                    checkpoint_id=style.checkpoints[0].id,
                    po_id=style.po_id,
                    actor_id=current_user.id,
                    action_type="reassigned",
                    note=payload.note or f"Reassigned style from user #{old} to #{payload.assigned_merchandiser_id}",
                )
            )
        if old != payload.assigned_merchandiser_id:
            notify_style_reassigned(db, style, payload.assigned_merchandiser_id, current_user, payload.note or "")
    if payload.fabric_description is not None:
        style.fabric_description = payload.fabric_description
    if payload.shipment_date is not None:
        style.shipment_date = payload.shipment_date
    if payload.season is not None:
        style.season = payload.season
    if payload.pdm_number is not None:
        style.pdm_number = payload.pdm_number
    if payload.department is not None:
        style.department = payload.department
    if payload.wgr is not None:
        style.wgr = payload.wgr
    if payload.licensor is not None:
        style.licensor = payload.licensor
    if payload.license_name is not None:
        style.license_name = payload.license_name
    if payload.fob_price is not None:
        style.fob_price = payload.fob_price
    if payload.sample_size is not None:
        style.sample_size = payload.sample_size
    if payload.photo_size is not None:
        style.photo_size = payload.photo_size
    if payload.is_rfq is not None:
        style.is_rfq = payload.is_rfq
    if payload.spec_status is not None:
        style.spec_status = payload.spec_status
    if payload.inputs_readiness is not None:
        style.inputs_readiness_json = json.dumps(default_inputs_readiness(payload.inputs_readiness))
    if payload.packaging_notes is not None:
        style.packaging_notes = payload.packaging_notes.strip()
    if payload.shared_fabric_ref is not None:
        style.shared_fabric_ref = payload.shared_fabric_ref.strip()
    if payload.requested_shipment_window is not None:
        style.requested_shipment_window = payload.requested_shipment_window.strip()
    if payload.requested_extension_days is not None:
        style.requested_extension_days = payload.requested_extension_days
    if payload.factory_schedule is not None:
        clean_fs = {str(k): str(v).strip() for k, v in payload.factory_schedule.items() if str(v).strip()}
        style.factory_schedule_json = json.dumps(clean_fs)
        # Auto-compute requested_extension_days (= Final Inspection - PO Delivery Date) if not explicitly overridden
        fi_raw = clean_fs.get("final_inspection", "")
        ship_raw = style.shipment_date or (style.po.earliest_shipment_date if style.po else "")
        if payload.requested_extension_days is None and fi_raw and ship_raw:
            try:
                fi_dt = datetime.strptime(fi_raw[:10], "%Y-%m-%d")
                sh_dt = datetime.strptime(ship_raw[:10], "%Y-%m-%d")
                style.requested_extension_days = (fi_dt - sh_dt).days
            except ValueError:
                pass
    db.commit()
    db.refresh(style)
    background_tasks.add_task(export_excel_in_background)
    return serialize_style(style, db, include_full_po=True)


@router.patch("/{style_id}/inputs")
def update_style_inputs_readiness(
    style_id: int,
    payload: Dict[str, Any],
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Allows merchandisers, managers, or owner to update the 5 Pre-Start Buyer Inputs (PO, PDM, Artwork, Main Label, Trims Details)."""
    style = db.query(Style).filter(Style.id == style_id, Style.deleted_at.is_(None)).first()
    if not style:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)
    try:
        current = default_inputs_readiness(json.loads(style.inputs_readiness_json or "{}"))
    except Exception:
        current = default_inputs_readiness()
    INPUT_LABELS = {
        "po": "Official PO",
        "pdm": "PDM (Tech Pack)",
        "artwork": "Artwork",
        "layout": "Lay-out (Hangtag / Pack)",
        "main_label": "Main Label",
        "trims_details": "Trims Details",
    }
    newly_received: list[tuple[str, str]] = []
    incoming = payload.get("inputs_readiness", payload)
    if isinstance(incoming, dict):
        for k, v in incoming.items():
            if k in current and isinstance(v, dict):
                prev_st = current[k].get("status")
                next_st = str(v.get("status") or prev_st)
                next_note = str(v.get("note") or "")
                current[k] = {"status": next_st, "note": next_note}
                if prev_st in ("pending", "test_copy") and next_st == "recd":
                    newly_received.append((INPUT_LABELS.get(k, k), next_note))
    style.inputs_readiness_json = json.dumps(current)
    for lbl, note_val in newly_received:
        notify_buyer_input_received(db, style, lbl, note_val, current_user)
    db.commit()
    db.refresh(style)
    background_tasks.add_task(export_excel_in_background)
    return serialize_style(style, db, include_full_po=True)


@router.post("/{style_id}/thumbnail")
async def upload_style_thumbnail(
    style_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    style = db.query(Style).filter(Style.id == style_id, Style.deleted_at.is_(None)).first()
    if not style:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty image")
    _, url = save_checkpoint_photo(data, file.filename or "style.jpg", file.content_type or "image/jpeg")
    style.thumbnail_url = url
    db.commit()
    return {"thumbnail_url": url}


@router.post("/{style_id}/tech-pack")
def upload_style_tech_pack(
    style_id: int,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Attach a Buyer Tech Pack, KiK PDM, or Woolworth Artwork PDF to an existing style &
    auto-merge components, trims BOM, Pantone TCX swatches, compliance rules, sample sizes,
    measurement specs, and triggered optional checkpoints.
    """
    style = db.query(Style).filter(Style.id == style_id, Style.deleted_at.is_(None)).first()
    if not style:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)
    data = file.file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty Tech Pack file")

    fname = file.filename or "tech_pack.pdf"
    _, url = save_tech_pack(data, fname, file.content_type or "application/pdf")
    parsed = extract_tech_pack_document(data, fname)

    style.tech_pack_filename = fname
    style.tech_pack_url = url
    style.tech_pack_notes = parsed.get("notes", "")
    if parsed.get("fabric_description"):
        if not style.fabric_description or "Verify from attached PO" in style.fabric_description or "Not specified in SAP PO" in style.fabric_description:
            style.fabric_description = parsed["fabric_description"]
        elif parsed["fabric_description"] not in style.fabric_description:
            style.fabric_description = f"{style.fabric_description} | Tech Pack: {parsed['fabric_description']}"
    if parsed.get("colors"):
        existing_colors = json.loads(style.colors_json or "[]")
        merged = list(dict.fromkeys(existing_colors + parsed["colors"]))
        style.colors_json = json.dumps(merged)
    if parsed.get("sizes") and not json.loads(style.sizes_json or "[]"):
        style.sizes_json = json.dumps(parsed["sizes"])
    if parsed.get("sample_size"):
        style.sample_size = parsed["sample_size"]
    if parsed.get("photo_size"):
        style.photo_size = parsed["photo_size"]
    if parsed.get("pdm_number") and not style.pdm_number:
        style.pdm_number = parsed["pdm_number"]
    if parsed.get("licensor") and not style.licensor:
        style.licensor = parsed["licensor"]
    if parsed.get("license_name") and not style.license_name:
        style.license_name = parsed["license_name"]
    if parsed.get("components"):
        style.components_json = json.dumps(parsed["components"])
    if parsed.get("trims_bom"):
        style.trims_bom_json = json.dumps(parsed["trims_bom"])
    if parsed.get("compliance_checklist"):
        prev_c = json.loads(style.compliance_checklist_json or "[]")
        seen_codes = {x.get("code") for x in prev_c}
        for item in parsed["compliance_checklist"]:
            if item.get("code") not in seen_codes:
                prev_c.append(item)
        style.compliance_checklist_json = json.dumps(prev_c)
    if parsed.get("artwork_specs"):
        style.artwork_specs_json = json.dumps(parsed["artwork_specs"])
    if parsed.get("revision_comments"):
        style.revision_comments_json = json.dumps(parsed["revision_comments"])
    if parsed.get("size_spec_chart"):
        style.size_spec_chart_json = json.dumps(parsed["size_spec_chart"])
        if not json.loads(style.po.size_spec_chart_json or "[]"):
            style.po.size_spec_chart_json = json.dumps(parsed["size_spec_chart"])
    if parsed.get("testing_requirements") and not style.po.testing_requirements:
        style.po.testing_requirements = parsed["testing_requirements"]
    if parsed.get("packing_and_label_notes") and not style.po.packing_and_label_notes:
        style.po.packing_and_label_notes = parsed["packing_and_label_notes"]

    # Update Buyer Inputs Readiness automatically
    try:
        ir = default_inputs_readiness(json.loads(style.inputs_readiness_json or "{}"))
    except Exception:
        ir = default_inputs_readiness()
    doc_type = parsed.get("document_type", "tech_pack")
    if doc_type == "artwork_pack":
        ir["artwork"] = {"status": "recd", "note": f"Attached {fname}"}
        notify_buyer_input_received(db, style, "Artwork", f"Attached {fname}", current_user)
    else:
        ir["pdm"] = {"status": "recd", "note": f"Attached {fname}"}
        if parsed.get("trims_bom"):
            ir["trims_details"] = {"status": "recd", "note": f"{len(parsed['trims_bom'])} BOM trim items"}
        notify_buyer_input_received(db, style, "PDM (Tech Pack)", f"Attached {fname}", current_user)
    style.inputs_readiness_json = json.dumps(ir)

    # Auto-enable triggered optional checkpoints, auto-N/A lab_dip on Real White, and seed Pantone TCX colorways
    trig_map = {t["key"]: t.get("reason", "") for t in (parsed.get("triggered_optional_checkpoints") or [])}
    auto_na = set(parsed.get("auto_na_checkpoints") or [])
    cw_ld = parsed.get("colorways_lab_dip") or []
    cw_so = parsed.get("colorways_strike_off") or []
    sample_deadlines = parsed.get("sample_deadlines") or {}

    for cp in style.checkpoints:
        if cp.stage_key in trig_map and not cp.is_enabled:
            cp.is_enabled = True
            cp.trigger_reason = trig_map[cp.stage_key]
        if cp.stage_key in sample_deadlines and sample_deadlines[cp.stage_key] and not cp.target_date:
            cp.target_date = sample_deadlines[cp.stage_key]
        if cp.stage_key in auto_na and cp.status == "not_started":
            cp.status = "not_applicable"
            cp.remarks = "Auto N/A: Real White body fabric (no body dyeing required)"
        if cp.stage_key == "lab_dip" and cw_ld and cp.status != "not_applicable":
            existing_k = {(c.color_name.lower(), c.pantone_code.lower()) for c in cp.colorways}
            for cw in cw_ld:
                k = (cw.get("color_name", "").lower(), cw.get("pantone_code", "").lower())
                if k not in existing_k:
                    db.add(ColorwayApproval(style_id=style.id, checkpoint_id=cp.id, color_name=cw.get("color_name", ""), pantone_code=cw.get("pantone_code", ""), notes=cw.get("notes", ""), round_number=1, status="pending"))
        if cp.stage_key == "strike_off" and cw_so:
            existing_k = {(c.color_name.lower(), c.pantone_code.lower()) for c in cp.colorways}
            for cw in cw_so:
                k = (cw.get("color_name", "").lower(), cw.get("pantone_code", "").lower())
                if k not in existing_k:
                    db.add(ColorwayApproval(style_id=style.id, checkpoint_id=cp.id, color_name=cw.get("color_name", ""), pantone_code=cw.get("pantone_code", ""), notes=cw.get("notes", ""), round_number=1, status="pending"))

    # Upgrade flat placeholder thumbnail to real garment sketch/photo from the tech pack PDF if available
    try:
        if data[:5] == b"%PDF-":
            new_thumb = extract_thumbnail_from_pdf(data, style.style_name, style.po.buyer_name, page_index=0)
            if new_thumb and "po_garment_" in new_thumb:
                style.thumbnail_url = new_thumb
    finally:
        del data
        release_pdf_memory()

    style.po.tech_pack_linked = True
    style.po.tech_pack_filename = fname
    db.commit()
    background_tasks.add_task(export_excel_in_background)
    return {
        "ok": True,
        "tech_pack_filename": fname,
        "tech_pack_url": url,
        "extracted": parsed,
    }


@router.post("/for-order/{po_id}")
def add_style_to_order(
    po_id: int,
    payload: StyleCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Order not found")
    thumb = generate_style_thumbnail_png(payload.style_name, po.buyer_name, payload.garment_category)
    style = Style(
        po_id=po.id,
        style_code=payload.style_code,
        style_name=payload.style_name,
        garment_category=payload.garment_category,
        fabric_description=payload.fabric_description or po.fabric_description,
        colors_json=json.dumps(payload.colors),
        sizes_json=json.dumps(payload.sizes),
        total_pieces=payload.total_pieces,
        total_value=payload.total_value,
        shipment_date=payload.shipment_date or po.earliest_shipment_date,
        status=po.status,
        thumbnail_url=thumb,
        assigned_manager_id=payload.assigned_manager_id or po.assigned_manager_id,
        assigned_merchandiser_id=payload.assigned_merchandiser_id or po.assigned_merchandiser_id,
    )
    db.add(style)
    db.flush()
    create_checkpoints_for_style(db, po, style, {"po_received": po.order_date}, {})
    db.commit()
    db.refresh(style)
    background_tasks.add_task(export_excel_in_background)
    return serialize_style(style, db, include_full_po=True)


def _validate_plan_date_sanity(target_date: Optional[str], style: Style, po: PurchaseOrder) -> None:
    if not target_date:
        return
    td = target_date.strip()[:10]
    try:
        t_dt = datetime.strptime(td, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid date format: '{target_date}'. Expected YYYY-MM-DD.")

    ship_raw = style.shipment_date or (po.earliest_shipment_date if po else None)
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


@router.get("/{style_id}/suggest-dates")
def suggest_style_plan_dates(
    style_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Returns editable chronological Tiruppur merchandising milestone date suggestions (does NOT auto-save)."""
    style = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.id == style_id, Style.deleted_at.is_(None))
        .first()
    )
    if not style or not style.po:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)

    enabled = [c for c in style.checkpoints if c.is_enabled and c.stage_key != "po_received"]
    existing = {c.stage_key: c.target_date for c in enabled if c.target_date}
    suggested = compute_suggested_plan_dates(
        order_date=style.po.order_date,
        shipment_date=style.shipment_date or style.po.earliest_shipment_date,
        stage_keys=[c.stage_key for c in enabled],
        existing_dates=existing,
    )
    return {
        "style_id": style.id,
        "order_date": style.po.order_date,
        "shipment_date": style.shipment_date or style.po.earliest_shipment_date,
        "suggested_dates": suggested,
        "note": "Suggested from PO intake to Test Sample Sent with mass-production buffer before Handover. Review and confirm to unlock Step 1.",
    }


@router.post("/{style_id}/plan-dates")
def save_style_plan_dates(
    style_id: int,
    payload: StylePlanDatesRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Batch-saves planned milestone dates for a style (Step 0.5 gate) and unlocks Step 1 parallel tracks."""
    style = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.id == style_id, Style.deleted_at.is_(None))
        .first()
    )
    if not style or not style.po:
        raise HTTPException(status_code=404, detail="Style not found")
    ensure_style_access(db, current_user, style.id)

    now = datetime.now(timezone.utc)
    by_key = {c.stage_key: c for c in style.checkpoints}
    by_id = {str(c.id): c for c in style.checkpoints}
    na_set = set(payload.na_stage_keys or [])

    # Validate all dates first so the batch is atomic
    updates: List[tuple[Checkpoint, Optional[str]]] = []
    for k, raw_val in (payload.dates or {}).items():
        cp = by_key.get(k) or by_id.get(str(k))
        if not cp or cp.stage_key == "po_received":
            continue
        cleaned = (raw_val or "").strip() or None
        if cleaned and cp.stage_key not in na_set:
            _validate_plan_date_sanity(cleaned, style, style.po)
        updates.append((cp, cleaned))

    updated_count = 0
    for cp, cleaned in updates:
        if cp.stage_key in na_set and cp.status == "not_started":
            cp.status = "not_applicable"
            cp.completed_at = now
            cp.completed_by_id = current_user.id
            cp.remarks = cp.remarks or "Marked N/A during milestone date planning."
            updated_count += 1
        elif cleaned is not None:
            cp.target_date = cleaned
            updated_count += 1

    for k in na_set:
        cp = by_key.get(k)
        if cp and cp.status == "not_started":
            cp.status = "not_applicable"
            cp.completed_at = now
            cp.completed_by_id = current_user.id
            cp.remarks = cp.remarks or "Marked N/A during milestone date planning."
            updated_count += 1

    # Log audit entry on Step 0 (po_received) so planning confirmation is permanently tracked
    po_cp = by_key.get("po_received")
    if po_cp:
        db.add(
            CheckpointHistory(
                checkpoint_id=po_cp.id,
                po_id=style.po_id,
                actor_id=current_user.id,
                action_type="planned_dates_set",
                old_status=po_cp.status,
                new_status=po_cp.status,
                revision_round=po_cp.revision_round,
                note=payload.note.strip() or f"Planned milestone dates confirmed for {updated_count} stage(s) — Step 1 unlocked.",
            )
        )

    db.commit()
    db.refresh(style)
    background_tasks.add_task(export_excel_in_background)
    return serialize_style(style, db, include_full_po=True)
