from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import fitz
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, selectinload

from app.config import get_effective_gemini_api_key, get_effective_gemini_model
from app.database import get_db
from app.models import (
    AppSettings,
    Checkpoint,
    CheckpointHistory,
    NotificationLog,
    PORevision,
    PurchaseOrder,
    Style,
    SubPurchaseOrder,
    User,
    Vendor,
)
from app.routers.styles import serialize_style_checkpoint
from app.schemas import AddCustomStageRequest, BulkPOActionRequest, ReassignPORequest, SplitPOAssignmentsRequest, VerifyPORequest
from app.services.auth import (
    get_accessible_style_ids,
    get_current_user,
    get_manager_subordinate_ids,
    require_manager_or_owner,
    require_owner,
)
from app.services.currency import aggregate_currencies, get_fx_rates, to_inr
from app.services.escalation_engine import (
    notify_order_assigned,
    notify_style_reassigned,
    resolve_effective_assignee_from_map,
)
from app.services.pdf_repair import (
    InvalidPdfDocumentError,
    PdfPasswordInvalidError,
    PdfPasswordRequiredError,
)
from app.services.po_extractor import UnsupportedDocumentError, extract_po_document
from app.services.po_factory import (
    compute_suggested_plan_dates,
    create_or_revise_po_from_extraction,
    default_inputs_readiness,
)
from app.services.sheet_sync import export_excel_in_background
from app.services.storage import has_stored_file, read_stored_file_bytes, save_uploaded_pdf
from app.services.tech_pack_parsers import (
    detect_visual_pages_needing_vision,
    enrich_visual_pages_with_gemini,
    merge_vision_data_into_style_entry,
    release_pdf_memory,
)

router = APIRouter(prefix="/api/orders", tags=["orders"])


def serialize_po(
    po: PurchaseOrder,
    db: Session,
    users_map: Optional[Dict[int, User]] = None,
    vendors_map: Optional[Dict[int, Vendor]] = None,
) -> Dict[str, Any]:
    if users_map is None:
        users_map = {u.id: u for u in db.query(User).all()}
    if vendors_map is None:
        vendors_map = {v.id: v for v in db.query(Vendor).all()}

    now = datetime.now(timezone.utc)
    eff_merch, orig_merch = resolve_effective_assignee_from_map(users_map, po.assigned_merchandiser_id, now)
    cps = [serialize_style_checkpoint(c, users_map, vendors_map, include_details=True, now=now) for c in po.checkpoints]
    enabled_cps = [c for c in cps if c["is_enabled"]]
    completed_cnt = sum(1 for c in enabled_cps if c["status"] == "approved")
    overdue_cps = [c for c in enabled_cps if c["is_overdue"]]
    missing_date_cnt = sum(1 for c in enabled_cps if c["missing_date"])
    silent_risk_cnt = sum(1 for c in enabled_cps if c["is_silent_risk"])
    max_lag = max((c["lag_hours"] for c in overdue_cps), default=0.0)

    days_to_ship = None
    if po.earliest_shipment_date:
        try:
            ship_dt = datetime.strptime(po.earliest_shipment_date[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            days_to_ship = (ship_dt - now).days
        except ValueError:
            pass

    active_styles = [s for s in po.styles if s.deleted_at is None]
    try:
        raw_ext = json.loads(po.raw_extracted_json or "{}")
    except Exception:
        raw_ext = {}

    has_pdf = has_stored_file(po.stored_pdf_path)
    vision_model_used = (
        raw_ext.get("vision_model_used")
        or (raw_ext.get("vision_data") or {}).get("model_used")
        or ""
    )

    styles_preview_items = []
    vision_specs_all = []
    seen_vision_keys: set[tuple] = set()
    for s in active_styles:
        comps = json.loads(s.components_json or "[]")
        trims = json.loads(s.trims_bom_json or "[]")
        comp_rules = json.loads(s.compliance_checklist_json or "[]")
        art_specs = json.loads(s.artwork_specs_json or "[]")
        rev_comments = json.loads(s.revision_comments_json or "[]")
        colors_l = json.loads(s.colors_json or "[]")
        sizes_l = json.loads(s.sizes_json or "[]")

        # Collect linked page numbers for this style from artwork_specs / vision pages
        linked_pages = sorted(
            {
                int(a["page_number"])
                for a in art_specs
                if isinstance(a, dict) and isinstance(a.get("page_number"), int) and a["page_number"] >= 1
            }
        )

        try:
            st_inputs = json.loads(s.inputs_readiness_json or "{}")
        except Exception:
            st_inputs = {}
        try:
            st_fsched = json.loads(getattr(s, "factory_schedule_json", "{}") or "{}")
        except Exception:
            st_fsched = {}
        st_stage_dates = [
            {
                "stage_key": c["stage_key"],
                "stage_label": c["stage_label"],
                "status": c["status"],
                "target_date": c["target_date"],
                "sent_at": c["sent_at"],
                "completed_at": c["completed_at"],
                "timing_label": c["timing_label"],
                "round_log": c.get("round_log") or [],
            }
            for c in cps
            if c.get("style_id") == s.id and c.get("is_enabled") and c.get("stage_key") != "po_received"
        ]

        styles_preview_items.append(
            {
                "id": s.id,
                "style_code": s.style_code,
                "style_name": s.style_name,
                "pdm_number": s.pdm_number or "",
                "wgr": s.wgr or "",
                "shipment_date": s.shipment_date or po.earliest_shipment_date,
                "packaging_notes": getattr(s, "packaging_notes", "") or "",
                "shared_fabric_ref": getattr(s, "shared_fabric_ref", "") or "",
                "requested_shipment_window": getattr(s, "requested_shipment_window", "") or "",
                "requested_extension_days": getattr(s, "requested_extension_days", None),
                "inputs_readiness": st_inputs,
                "factory_schedule": st_fsched,
                "stage_dates_preview": st_stage_dates,
                "licensor": s.licensor or "",
                "license_name": s.license_name or "",
                "fob_price": round(float(s.fob_price or 0.0), 2),
                "thumbnail_url": s.thumbnail_url,
                "fabric_description": s.fabric_description,
                "colors": colors_l,
                "sizes": sizes_l,
                "total_pieces": s.total_pieces,
                "total_value": s.total_value,
                "spec_status": getattr(s, "spec_status", "complete") or "complete",
                "sample_size": getattr(s, "sample_size", "") or "",
                "photo_size": getattr(s, "photo_size", "") or "",
                "status": s.status,
                "merchandiser_name": (
                    users_map[s.assigned_merchandiser_id].name
                    if s.assigned_merchandiser_id in users_map
                    else (users_map[po.assigned_merchandiser_id].name if po.assigned_merchandiser_id in users_map else "Unassigned")
                ),
                "manager_name": (
                    users_map[s.assigned_manager_id].name
                    if s.assigned_manager_id in users_map
                    else (users_map[po.assigned_manager_id].name if po.assigned_manager_id in users_map else "Unassigned")
                ),
                "components_count": len(comps),
                "trims_count": len(trims),
                "compliance_count": len(comp_rules),
                "artwork_count": len(art_specs),
                "components": comps,
                "trims_bom": trims,
                "compliance_checklist": comp_rules,
                "artwork_specs": art_specs,
                "revision_comments": rev_comments,
                "linked_pages": linked_pages,
            }
        )
        for a in art_specs:
            if isinstance(a, dict) and a.get("source") == "gemini_vision":
                vkey = (
                    a.get("page_number"),
                    str(a.get("placement") or a.get("combo") or "").strip().lower(),
                    str(a.get("print_type") or "").strip().lower(),
                    str(a.get("dimensions") or "").strip().lower(),
                )
                if vkey in seen_vision_keys:
                    continue
                seen_vision_keys.add(vkey)
                vision_specs_all.append(
                    {
                        **a,
                        "style_id": s.id,
                        "style_code": s.style_code,
                        "style_name": s.style_name,
                    }
                )

    return {
        "id": po.id,
        "buyer_name": po.buyer_name,
        "brand_name": po.brand_name,
        "po_number": po.po_number,
        "revision_number": po.revision_number,
        "status": po.status,
        "document_type": getattr(po, "document_type", "commercial_po") or "commercial_po",
        "is_rfq": bool(getattr(po, "is_rfq", False)),
        "order_phase": getattr(po, "order_phase", "") or "",
        "visual_pages_detected": raw_ext.get("visual_pages_detected") or [],
        "vision_enrichment_status": raw_ext.get("vision_enrichment_status", "not_needed"),
        "vision_model_used": vision_model_used,
        "deleted_at": po.deleted_at.isoformat() if po.deleted_at else None,
        "order_date": po.order_date,
        "earliest_shipment_date": po.earliest_shipment_date,
        "latest_shipment_date": po.latest_shipment_date,
        "days_to_ship": days_to_ship,
        "currency": po.currency,
        "payment_terms": po.payment_terms,
        "agent_name": po.agent_name,
        "port_of_loading": po.port_of_loading,
        "forwarder": po.forwarder,
        "style_code": po.style_code,
        "style_name": po.style_name,
        "styles_count": len(active_styles) or 1,
        "style_ids": [s.id for s in active_styles],
        "styles_preview": styles_preview_items,
        "season": po.season,
        "hs_code": po.hs_code,
        "fabric_description": po.fabric_description,
        "colors": json.loads(po.colors_json or "[]"),
        "sizes": json.loads(po.sizes_json or "[]"),
        "total_pieces": po.total_pieces,
        "total_value": po.total_value,
        "complexity_weight": po.complexity_weight,
        "testing_requirements": po.testing_requirements,
        "packing_and_label_notes": po.packing_and_label_notes,
        "size_spec_chart": json.loads(po.size_spec_chart_json or "[]"),
        "penalty_warnings": json.loads(po.penalty_warnings_json or "[]"),
        "pdf_repair": json.loads(po.pdf_repair_json or "{}"),
        "is_scanned_pdf": bool(po.is_scanned_pdf),
        "needs_ocr": bool(po.needs_ocr),
        "math_checks": json.loads(po.math_checks_json or "[]"),
        "all_math_passed": po.all_math_passed,
        "extraction_engine": po.extraction_engine,
        "confidence": po.confidence,
        "has_stored_pdf": has_pdf,
        "vision_specs_preview": vision_specs_all[:40],
        "source_filename": po.source_filename,
        "email_subject": po.email_subject,
        "email_body_excerpt": po.email_body_excerpt,
        "assigned_manager_id": po.assigned_manager_id,
        "assigned_manager_name": users_map[po.assigned_manager_id].name if po.assigned_manager_id in users_map else None,
        "assigned_merchandiser_id": po.assigned_merchandiser_id,
        "assigned_merchandiser_name": users_map[po.assigned_merchandiser_id].name if po.assigned_merchandiser_id in users_map else None,
        "merchandisers_list": list(
            dict.fromkeys(
                users_map[s.assigned_merchandiser_id].name
                for s in active_styles
                if s.assigned_merchandiser_id in users_map
            )
        ),
        "effective_merchandiser_id": eff_merch.id if eff_merch else None,
        "effective_merchandiser_name": eff_merch.name if eff_merch else None,
        "is_covered_on_leave": orig_merch is not None,
        "verified_by_name": users_map[po.verified_by_id].name if po.verified_by_id in users_map else None,
        "verified_at": po.verified_at.isoformat() if po.verified_at else None,
        "progress_percent": round((completed_cnt / len(enabled_cps)) * 100) if enabled_cps else 0,
        "completed_checkpoints": completed_cnt,
        "total_enabled_checkpoints": len(enabled_cps),
        "overdue_count": len(overdue_cps),
        "max_lag_hours": max_lag,
        "missing_date_count": missing_date_cnt,
        "silent_risk_count": silent_risk_cnt,
        "sub_pos": [
            {
                "id": sp.id,
                "sub_po_number": sp.sub_po_number,
                "destination": sp.destination,
                "shipment_date": sp.shipment_date,
                "incoterms": sp.incoterms,
                "forwarder": sp.forwarder,
                "article_no": sp.article_no,
                "cartons": sp.cartons,
                "pcs_per_carton": sp.pcs_per_carton,
                "total_pieces": sp.total_pieces,
                "gross_value": sp.gross_value,
                "net_value": sp.net_value,
                "unit_price": sp.unit_price,
                "size_breakup": json.loads(sp.size_breakup_json or "{}"),
                "notes": sp.notes,
            }
            for sp in po.sub_pos
        ],
        "checkpoints": cps,
        "revisions": [
            {
                "id": r.id,
                "from_revision": r.from_revision,
                "to_revision": r.to_revision,
                "diffs": json.loads(r.diffs_json or "[]"),
                "source_filename": r.source_filename,
                "acknowledged_by_merchandiser": r.acknowledged_by_merchandiser,
                "acknowledged_by_manager": r.acknowledged_by_manager,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in po.revisions
        ],
    }


@router.get("/book")
def order_book(
    sort_by: str = "delivery_date",
    sort_dir: str = "asc",
    q: Optional[str] = None,
    include_deleted: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Order Book with honest multi-currency breakdown (USD / EUR / GBP + INR normalized equivalent)."""
    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)
    users_map = {u.id: u for u in db.query(User).all()}
    allowed_style_ids = get_accessible_style_ids(db, current_user)

    po_q = db.query(PurchaseOrder).options(selectinload(PurchaseOrder.styles), selectinload(PurchaseOrder.sub_pos))
    if not include_deleted:
        po_q = po_q.filter(PurchaseOrder.deleted_at.is_(None))
    if current_user.role != "owner":
        po_q = po_q.filter(PurchaseOrder.status != "pending_verification")
    orders = po_q.all()

    rows = []
    for po in orders:
        active_po_styles = [
            s
            for s in po.styles
            if s.deleted_at is None and (allowed_style_ids is None or s.id in allowed_style_ids)
        ]
        if allowed_style_ids is not None and len(active_po_styles) == 0:
            continue
        styles_list = []
        unique_merch_names: List[str] = []
        for s in active_po_styles:
            m_id = s.assigned_merchandiser_id or po.assigned_merchandiser_id
            m_name = users_map[m_id].name if (m_id and m_id in users_map) else "Unassigned"
            if m_name != "Unassigned" and m_name not in unique_merch_names:
                unique_merch_names.append(m_name)
            styles_list.append(
                {
                    "id": s.id,
                    "style_code": s.style_code,
                    "style_name": s.style_name,
                    "pieces": s.total_pieces,
                    "thumbnail_url": s.thumbnail_url,
                    "merchandiser_name": m_name,
                    "spec_status": getattr(s, "spec_status", "complete") or "complete",
                    "sample_size": getattr(s, "sample_size", "") or "",
                    "fabric_description": s.fabric_description or po.fabric_description or "",
                    "artwork_count": len(json.loads(s.artwork_specs_json or "[]")),
                    "trims_count": len(json.loads(s.trims_bom_json or "[]")),
                    "compliance_count": len(json.loads(s.compliance_checklist_json or "[]")),
                    "status": s.status,
                }
            )
        all_non_deleted_count = len([s for s in po.styles if s.deleted_at is None])
        is_partial_po = allowed_style_ids is not None and all_non_deleted_count > len(active_po_styles)
        scoped_pieces = sum(s.total_pieces or 0 for s in active_po_styles) if is_partial_po else (po.total_pieces or 0)
        scoped_value = round(sum(s.total_value or 0.0 for s in active_po_styles), 2) if is_partial_po else round(po.total_value or 0.0, 2)
        val_inr = to_inr(scoped_value, po.currency, rates)
        po_merch_label = (
            ", ".join(unique_merch_names)
            if unique_merch_names
            else (users_map[po.assigned_merchandiser_id].name if po.assigned_merchandiser_id in users_map else "Unassigned")
        )
        rows.append(
            {
                "id": po.id,
                "buyer_name": po.buyer_name,
                "brand_name": po.brand_name,
                "po_number": po.po_number,
                "status": po.status,
                "document_type": getattr(po, "document_type", "commercial_po") or "commercial_po",
                "is_rfq": bool(getattr(po, "is_rfq", False)),
                "order_phase": getattr(po, "order_phase", "") or "",
                "deleted_at": po.deleted_at.isoformat() if po.deleted_at else None,
                "inward_date": po.order_date,
                "delivery_date": po.earliest_shipment_date,
                "latest_delivery_date": po.latest_shipment_date,
                "styles_count": len(styles_list) or 1,
                "styles": styles_list,
                "sub_pos_count": len(po.sub_pos),
                "total_pieces": scoped_pieces,
                "total_value": scoped_value,
                "currency": po.currency or "USD",
                "value_inr": val_inr,
                "port_of_loading": po.port_of_loading,
                "payment_terms": po.payment_terms,
                "has_stored_pdf": has_stored_file(po.stored_pdf_path),
                "source_filename": po.source_filename or "",
                "manager_name": users_map[po.assigned_manager_id].name if po.assigned_manager_id in users_map else "Unassigned",
                "merchandiser_name": po_merch_label,
                "merchandisers_list": unique_merch_names,
            }
        )

    if q:
        ql = q.strip().lower()
        rows = [
            r
            for r in rows
            if ql in r["buyer_name"].lower()
            or ql in r["po_number"].lower()
            or ql in r["merchandiser_name"].lower()
            or any(ql in s["style_name"].lower() for s in r["styles"])
        ]

    rev = sort_dir.lower() == "desc"
    key_map = {
        "pieces": lambda r: r["total_pieces"],
        "value": lambda r: r["value_inr"],  # Compare normalized INR accurately across currencies!
        "delivery_date": lambda r: r["delivery_date"] or "9999-12-31",
        "inward_date": lambda r: r["inward_date"] or "0000-01-01",
        "styles_count": lambda r: r["styles_count"],
        "buyer": lambda r: r["buyer_name"].lower(),
    }
    rows.sort(key=key_map.get(sort_by, key_map["delivery_date"]), reverse=rev)

    confirmed_rows = [r for r in rows if not r.get("is_rfq")]
    rfq_rows = [r for r in rows if r.get("is_rfq")]
    curr_agg = aggregate_currencies(((r["currency"], r["total_value"]) for r in confirmed_rows), rates)

    return {
        "orders": rows,
        "totals": {
            "orders": len(confirmed_rows),
            "styles": sum(r["styles_count"] for r in confirmed_rows),
            "pieces": sum(r["total_pieces"] for r in confirmed_rows),
            "rfq_orders": len(rfq_rows),
            "rfq_pieces": sum(r["total_pieces"] for r in rfq_rows),
            "by_currency": curr_agg["by_currency"],
            "total_inr": curr_agg["total_inr"],
            "fx_rates": curr_agg["fx_rates"],
        },
    }


@router.get("/buyer-dossier")
def get_buyer_dossier(
    buyer_name: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Full Buyer & PO Dossier page payload:
    Returns aggregated Buyer metrics (order value in native currencies + INR, POs, styles, pieces,
    compliance count, active merchandisers) plus every active/pending PO for that buyer with
    all commercial terms, payment terms, shipping/forwarder info, penalty/compliance clauses,
    testing/label rules, approval math checks, sub-PO splits, revisions, and child styles.
    """
    target = (buyer_name or "").strip().lower()
    if not target:
        raise HTTPException(status_code=400, detail="buyer_name is required")

    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    allowed_style_ids = get_accessible_style_ids(db, current_user)

    po_query = (
        db.query(PurchaseOrder)
        .options(
            selectinload(PurchaseOrder.styles),
            selectinload(PurchaseOrder.sub_pos),
            selectinload(PurchaseOrder.revisions),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.photos),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.history),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.extra_vendors),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.colorways),
        )
        .filter(PurchaseOrder.deleted_at.is_(None))
    )
    if current_user.role != "owner":
        po_query = po_query.filter(PurchaseOrder.status != "pending_verification")
    all_pos = po_query.order_by(PurchaseOrder.earliest_shipment_date.asc(), PurchaseOrder.id.desc()).all()

    matched = [po for po in all_pos if (po.buyer_name or "").strip().lower() == target]
    if not matched:
        # Fallback substring match if buyer name casing/punctuation slightly differs
        matched = [po for po in all_pos if target in (po.buyer_name or "").strip().lower()]
    if allowed_style_ids is not None:
        matched = [
            po
            for po in matched
            if any(s.deleted_at is None and s.id in allowed_style_ids for s in po.styles)
        ]
    if not matched:
        raise HTTPException(status_code=404, detail=f"No orders assigned to your team found for buyer '{buyer_name}'")

    canonical_name = matched[0].buyer_name
    serialized_orders = []
    confirmed_value_buckets = []
    total_styles = 0
    total_pieces = 0
    confirmed_pos = 0
    rfq_pos = 0
    total_clauses = 0
    active_merchs: List[str] = []

    for po in matched:
        s_po = serialize_po(po, db, users_map, vendors_map)
        if allowed_style_ids is not None:
            orig_cnt = len(s_po.get("styles_preview") or [])
            scoped_preview = [sp for sp in (s_po.get("styles_preview") or []) if sp["id"] in allowed_style_ids]
            s_po["styles_preview"] = scoped_preview
            s_po["style_ids"] = [sp["id"] for sp in scoped_preview]
            s_po["styles_count"] = len(scoped_preview)
            s_po["merchandisers_list"] = list(
                dict.fromkeys(sp.get("merchandiser_name") for sp in scoped_preview if sp.get("merchandiser_name") and sp.get("merchandiser_name") != "Unassigned")
            )
            if orig_cnt > len(scoped_preview):
                s_po["total_pieces"] = sum(int(sp.get("total_pieces") or 0) for sp in scoped_preview)
                s_po["total_value"] = round(sum(float(sp.get("total_value") or 0.0) for sp in scoped_preview), 2)
        s_po["value_inr"] = to_inr(s_po.get("total_value") or 0.0, po.currency or "USD", rates)
        serialized_orders.append(s_po)

        is_rfq = bool(s_po.get("is_rfq"))
        if is_rfq:
            rfq_pos += 1
        else:
            confirmed_pos += 1
            confirmed_value_buckets.append((s_po.get("currency") or "USD", float(s_po.get("total_value") or 0.0)))
            total_pieces += int(s_po.get("total_pieces") or 0)

        total_styles += int(s_po.get("styles_count") or 0)
        total_clauses += len(s_po.get("penalty_warnings") or [])
        for mn in s_po.get("merchandisers_list") or []:
            if mn and mn not in active_merchs:
                active_merchs.append(mn)
        if not s_po.get("merchandisers_list") and s_po.get("assigned_merchandiser_name"):
            mn = s_po["assigned_merchandiser_name"]
            if mn not in active_merchs:
                active_merchs.append(mn)

    curr_agg = aggregate_currencies(confirmed_value_buckets, rates)
    return {
        "buyer_name": canonical_name,
        "summary": {
            "total_pos": len(serialized_orders),
            "confirmed_pos": confirmed_pos,
            "rfq_pos": rfq_pos,
            "total_styles": total_styles,
            "total_pieces": total_pieces,
            "by_currency": curr_agg["by_currency"],
            "total_inr": curr_agg["total_inr"],
            "total_compliance_clauses": total_clauses,
            "active_merchandisers": active_merchs,
        },
        "orders": serialized_orders,
    }


@router.get("")
def list_orders(
    status: Optional[str] = None,
    q: Optional[str] = None,
    merchandiser_id: Optional[int] = None,
    manager_id: Optional[int] = None,
    include_deleted: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Pending New PO approval queue is strictly CEO/Owner only
    if status == "pending_verification" and current_user.role != "owner":
        return {"orders": []}

    allowed_style_ids = get_accessible_style_ids(db, current_user)
    query = db.query(PurchaseOrder).options(
        selectinload(PurchaseOrder.styles),
        selectinload(PurchaseOrder.sub_pos),
        selectinload(PurchaseOrder.revisions),
        selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.photos),
        selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.history),
        selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.extra_vendors),
        selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.colorways),
    )
    if not include_deleted:
        query = query.filter(PurchaseOrder.deleted_at.is_(None))
    if status:
        query = query.filter(PurchaseOrder.status == status)
    elif current_user.role != "owner":
        query = query.filter(PurchaseOrder.status != "pending_verification")
    if merchandiser_id:
        query = query.filter(PurchaseOrder.assigned_merchandiser_id == merchandiser_id)
    if manager_id:
        query = query.filter(PurchaseOrder.assigned_manager_id == manager_id)
    orders = query.order_by(PurchaseOrder.earliest_shipment_date.asc(), PurchaseOrder.id.desc()).all()
    if allowed_style_ids is not None:
        orders = [
            po
            for po in orders
            if any(s.deleted_at is None and s.id in allowed_style_ids for s in po.styles)
        ]
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    serialized = [serialize_po(po, db, users_map, vendors_map) for po in orders]

    if q:
        ql = q.strip().lower()
        serialized = [
            o
            for o in serialized
            if ql in o["buyer_name"].lower()
            or ql in o["po_number"].lower()
            or ql in o["style_name"].lower()
            or ql in o["style_code"].lower()
            or ql in (o["assigned_merchandiser_name"] or "").lower()
        ]
    return {"orders": serialized}


@router.post("/bulk-action")
def bulk_orders_action(
    payload: BulkPOActionRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """Bulk Delete, Archive, or Reassign multiple selected POs / Tech Packs / Trackers in one tap."""
    if payload.action in ("delete", "archive") and current_user.role != "owner":
        raise HTTPException(status_code=403, detail="Only the Owner/CEO can bulk delete or archive orders.")
    pos = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles), selectinload(PurchaseOrder.checkpoints))
        .filter(PurchaseOrder.id.in_(payload.po_ids), PurchaseOrder.deleted_at.is_(None))
        .all()
    )
    if not pos:
        return {"affected": 0, "action": payload.action}

    allowed_style_ids = get_accessible_style_ids(db, current_user)
    now = datetime.now(timezone.utc)
    affected = 0
    for po in pos:
        if payload.action == "delete":
            if payload.permanent:
                style_ids = [s.id for s in po.styles]
                cp_ids = [c.id for c in po.checkpoints]
                db.query(NotificationLog).filter(NotificationLog.po_id == po.id).delete(synchronize_session=False)
                if style_ids:
                    db.query(NotificationLog).filter(NotificationLog.style_id.in_(style_ids)).delete(synchronize_session=False)
                if cp_ids:
                    db.query(NotificationLog).filter(NotificationLog.checkpoint_id.in_(cp_ids)).delete(synchronize_session=False)
                db.delete(po)
            else:
                po.deleted_at = now
                po.status = "archived"
                for st in po.styles:
                    st.deleted_at = now
            affected += 1
        elif payload.action == "archive":
            po.status = "archived"
            po.deleted_at = now
            for st in po.styles:
                st.deleted_at = now
            affected += 1
        elif payload.action == "reassign":
            po_styles = [
                st for st in po.styles
                if st.deleted_at is None and (allowed_style_ids is None or st.id in allowed_style_ids)
            ]
            if allowed_style_ids is not None and not po_styles:
                continue
            if allowed_style_ids is None:
                if payload.assigned_manager_id is not None:
                    po.assigned_manager_id = payload.assigned_manager_id
                if payload.assigned_merchandiser_id is not None:
                    po.assigned_merchandiser_id = payload.assigned_merchandiser_id
            for st in po_styles:
                if payload.assigned_manager_id is not None:
                    st.assigned_manager_id = payload.assigned_manager_id
                if payload.assigned_merchandiser_id is not None:
                    st.assigned_merchandiser_id = payload.assigned_merchandiser_id
            affected += 1

    db.commit()
    background_tasks.add_task(export_excel_in_background)
    return {"affected": affected, "action": payload.action}


@router.get("/{po_id}")
def get_order(
    po_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    po = db.query(PurchaseOrder).options(selectinload(PurchaseOrder.styles)).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")
    allowed_style_ids = get_accessible_style_ids(db, current_user)
    if allowed_style_ids is not None:
        if po.status == "pending_verification" or not any(s.deleted_at is None and s.id in allowed_style_ids for s in po.styles):
            raise HTTPException(status_code=403, detail="You do not have access to this Purchase Order.")
    return serialize_po(po, db)


@router.post("/upload")
def upload_and_extract_po(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    email_subject: str = Form(""),
    email_body: str = Form(""),
    pdf_password: Optional[str] = Form(None),
    import_dates: bool = Form(True),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """
    Runs synchronously inside FastAPI's AnyIO worker threadpool so CPU-bound PDF extraction
    never blocks uvicorn's asyncio event loop (keeping /api/health responsive on 0.1 vCPU hosts).
    """
    raw_bytes = file.file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    try:
        clean_bytes, extracted = extract_po_document(
            raw_bytes,
            file.filename or "po.pdf",
            email_subject,
            email_body,
            pdf_password=pdf_password,
        )
    except PdfPasswordRequiredError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "PDF_PASSWORD_REQUIRED", "message": str(exc)},
        )
    except PdfPasswordInvalidError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "PDF_PASSWORD_INVALID", "message": str(exc)},
        )
    except (InvalidPdfDocumentError, UnsupportedDocumentError) as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "UNSUPPORTED_DOCUMENT", "message": str(exc)},
        )
    finally:
        del raw_bytes

    stored_path, _ = save_uploaded_pdf(clean_bytes, file.filename or "po.pdf")
    prev_ids = {p.id for p in db.query(PurchaseOrder.id).all()}
    try:
        po, revision = create_or_revise_po_from_extraction(
            db,
            extracted,
            stored_path,
            email_subject=email_subject,
            email_body=email_body,
            clean_pdf_bytes=clean_bytes,
            import_dates=import_dates,
        )
    finally:
        del clean_bytes
        release_pdf_memory()
    linked_existing = (po.id in prev_ids) and (revision is None)
    background_tasks.add_task(export_excel_in_background)
    return {
        "order": serialize_po(po, db),
        "is_revision": revision is not None,
        "linked_existing_order": linked_existing,
        "revision_id": revision.id if revision else None,
        "document_type": extracted.get("document_type", "commercial_po"),
        "is_rfq": bool(extracted.get("is_rfq", False)),
        "styles_extracted": len(extracted.get("styles") or []) or 1,
        "visual_pages_detected": extracted.get("visual_pages_detected") or [],
        "vision_enrichment_status": extracted.get("vision_enrichment_status", "not_needed"),
        "pdf_repaired": extracted["pdf_repair"]["was_repaired"],
        "is_scanned_pdf": extracted.get("is_scanned_pdf", False),
        "needs_ocr": extracted.get("needs_ocr", False),
    }


@router.get("/{po_id}/pdf")
def view_po_pdf(
    po_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Streams the original uploaded buyer PO / Tech Pack PDF inline for visual verification."""
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")
    pdf_bytes = read_stored_file_bytes(po.stored_pdf_path)
    if not pdf_bytes:
        raise HTTPException(status_code=404, detail="Original PDF not stored for this order")
    safe_name = (po.source_filename or f"order_{po_id}.pdf").replace('"', "")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{safe_name}"'},
    )


@router.get("/{po_id}/pdf-page/{page_num}")
def render_po_pdf_page(
    po_id: int,
    page_num: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Renders a specific 1-indexed page of the buyer PO / Tech Pack PDF as a crisp PNG
    so CEO and merchandisers can visually verify artwork, print dimensions, Pantone TCX,
    and measurement sheets side-by-side inside the app.
    """
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")
    pdf_bytes = read_stored_file_bytes(po.stored_pdf_path)
    if not pdf_bytes:
        raise HTTPException(status_code=404, detail="Original PDF not stored for this order")

    doc = None
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        total_pages = len(doc)
        if page_num < 1 or page_num > total_pages:
            raise HTTPException(status_code=404, detail=f"Page {page_num} out of range (1..{total_pages})")
        pix = doc[page_num - 1].get_pixmap(dpi=144)
        png_bytes = pix.tobytes("png")
        del pix
        return Response(
            content=png_bytes,
            media_type="image/png",
            headers={
                "Cache-Control": "private, max-age=3600",
                "X-Total-Pages": str(total_pages),
            },
        )
    finally:
        if doc is not None:
            doc.close()
        release_pdf_memory()


@router.post("/{po_id}/vision-enrich")
def run_vision_ocr_on_po(
    po_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """
    Runs Gemini Vision OCR on image-locked visual pages of an already-uploaded PO / Tech Pack
    (e.g., after configuring Gemini API key in Settings) to extract print dimensions, placement
    distances, Pantone codes, stitch/construction callouts, and compliance rules.
    Runs synchronously inside FastAPI's worker threadpool.
    """
    if not get_effective_gemini_api_key():
        raise HTTPException(
            status_code=400,
            detail="Gemini API key is not configured yet. Add it in Settings → FX, Email & APIs first.",
        )

    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    pdf_bytes = read_stored_file_bytes(po.stored_pdf_path)
    if not pdf_bytes:
        raise HTTPException(
            status_code=400,
            detail="Original PDF file is not stored for this order (seeded demo or missing upload). Re-upload the PDF to scan visual pages.",
        )
    doc = None
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        page_texts = [p.get_text("text") or "" for p in doc]
        visual_pages = detect_visual_pages_needing_vision(pdf_bytes, page_texts, doc=doc)
        if not visual_pages and len(page_texts) > 0:
            visual_pages = [
                {"page_number": i + 1, "reason": "Visual artwork / spec sheet", "image_count": 1}
                for i in range(min(len(page_texts), 6))
            ]
    finally:
        if doc is not None:
            doc.close()
        release_pdf_memory()

    buyer_hint = f"{po.buyer_name} ({po.po_number})"
    vision_data = enrich_visual_pages_with_gemini(pdf_bytes, visual_pages, buyer_hint)
    del pdf_bytes
    if not vision_data:
        raise HTTPException(
            status_code=502,
            detail=f"Gemini Vision ({get_effective_gemini_model()}) did not return visual specs. Verify your API key & quota in Settings → Test Gemini Connection.",
        )

    total_counts = {"prints": 0, "stitch": 0, "trims": 0, "compliance": 0}
    active_styles = [s for s in po.styles if s.deleted_at is None]
    page_texts_upper = [t.upper() for t in page_texts]
    for st in active_styles:
        st_page_range = None
        if len(active_styles) > 1 and st.style_code and len(st.style_code.strip()) >= 4:
            needle = st.style_code.strip().upper()
            matched_p = [idx + 1 for idx, txt in enumerate(page_texts_upper) if needle in txt]
            if matched_p:
                lo, hi = min(matched_p), max(matched_p)
                if hi - lo <= 12:
                    st_page_range = (lo, hi)
        entry = {
            "artwork_specs": json.loads(st.artwork_specs_json or "[]"),
            "trims_bom": json.loads(st.trims_bom_json or "[]"),
            "compliance_checklist": json.loads(st.compliance_checklist_json or "[]"),
        }
        c = merge_vision_data_into_style_entry(entry, vision_data, page_range=st_page_range)
        for k in total_counts:
            total_counts[k] += c[k]
        st.artwork_specs_json = json.dumps(entry["artwork_specs"])
        st.trims_bom_json = json.dumps(entry["trims_bom"])
        st.compliance_checklist_json = json.dumps(entry["compliance_checklist"])
        if vision_data.get("licensor") and not st.licensor:
            st.licensor = str(vision_data["licensor"])[:120]

    if vision_data.get("testing_requirements"):
        tr = str(vision_data["testing_requirements"]).strip()
        if tr and tr not in (po.testing_requirements or ""):
            po.testing_requirements = f"{po.testing_requirements} | {tr}".strip(" |") if po.testing_requirements else tr
    if vision_data.get("packing_and_label_notes"):
        pl = str(vision_data["packing_and_label_notes"]).strip()
        if pl and pl not in (po.packing_and_label_notes or ""):
            po.packing_and_label_notes = f"{po.packing_and_label_notes} | {pl}".strip(" |") if po.packing_and_label_notes else pl

    # Update math_checks & remove "configure GEMINI_API_KEY" warnings now that Vision OCR succeeded!
    checks = json.loads(po.math_checks_json or "[]")
    found_vis_check = False
    pages_analyzed = vision_data.get("pages_analyzed") or [v["page_number"] for v in visual_pages[:8]]
    detail_str = (
        f"Gemini Vision ({vision_data.get('model_used', get_effective_gemini_model())}) extracted "
        f"{total_counts['prints']} print/placement spec(s), {total_counts['stitch']} stitch callout(s), "
        f"and {total_counts['trims']} trim/label detail(s) across {len(pages_analyzed)} visual page(s)"
    )
    for chk in checks:
        if isinstance(chk, dict) and chk.get("name") == "Image-Locked Spec Pages":
            chk["passed"] = True
            chk["detail"] = detail_str
            found_vis_check = True
    if not found_vis_check:
        checks.append({"name": "Image-Locked Spec Pages", "passed": True, "detail": detail_str})
    po.math_checks_json = json.dumps(checks)
    po.all_math_passed = all(bool(c.get("passed", True)) for c in checks if isinstance(c, dict))

    warnings = json.loads(po.penalty_warnings_json or "[]")
    cleaned_warnings = [
        w for w in warnings
        if not (
            isinstance(w, dict)
            and ("GEMINI_API_KEY" in str(w.get("clause", "")) or "Visual Artwork / Trim Sheets Detected" in str(w.get("title", "")))
        )
    ]
    po.penalty_warnings_json = json.dumps(cleaned_warnings)

    raw_meta = json.loads(po.raw_extracted_json or "{}")
    if isinstance(raw_meta, dict):
        raw_meta["vision_enrichment_status"] = "completed"
        raw_meta["vision_model_used"] = vision_data.get("model_used", get_effective_gemini_model())
        raw_meta["visual_pages_detected"] = visual_pages
        raw_meta["vision_pages_analyzed"] = pages_analyzed
        po.raw_extracted_json = json.dumps(raw_meta)

    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return {
        "enriched": True,
        "model_used": vision_data.get("model_used", get_effective_gemini_model()),
        "pages_analyzed": pages_analyzed,
        "counts": total_counts,
        "message": detail_str,
        "order": serialize_po(po, db),
    }


@router.post("/{po_id}/verify")
def verify_and_activate_po(
    po_id: int,
    payload: VerifyPORequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    if payload.assigned_manager_id is not None:
        po.assigned_manager_id = payload.assigned_manager_id
    if payload.assigned_merchandiser_id is not None:
        po.assigned_merchandiser_id = payload.assigned_merchandiser_id
    if payload.fabric_description is not None:
        po.fabric_description = payload.fabric_description
    if payload.earliest_shipment_date is not None:
        po.earliest_shipment_date = payload.earliest_shipment_date
    if payload.total_pieces is not None:
        po.total_pieces = payload.total_pieces
    if payload.total_value is not None:
        po.total_value = payload.total_value
    if payload.currency is not None:
        po.currency = payload.currency.upper()

    users_by_id = {u.id: u for u in db.query(User).all()}
    per_style_map = payload.style_assignments or {}

    for st in po.styles:
        st.status = "active"
        sa = per_style_map.get(st.id)
        if sa is not None and sa.assigned_merchandiser_id is not None:
            st.assigned_merchandiser_id = sa.assigned_merchandiser_id
            merch_user = users_by_id.get(sa.assigned_merchandiser_id)
            if sa.assigned_manager_id is not None:
                st.assigned_manager_id = sa.assigned_manager_id
            elif merch_user and merch_user.manager_id:
                st.assigned_manager_id = merch_user.manager_id
            elif payload.assigned_manager_id is not None:
                st.assigned_manager_id = payload.assigned_manager_id
        else:
            if payload.assigned_manager_id is not None:
                st.assigned_manager_id = payload.assigned_manager_id
            if payload.assigned_merchandiser_id is not None:
                st.assigned_merchandiser_id = payload.assigned_merchandiser_id
        # CRITICAL MULTI-STYLE GUARD: Never overwrite 35 distinct styles' individual fabrics with Style #1's fabric!
        if len(po.styles) == 1 and payload.fabric_description is not None:
            st.fabric_description = payload.fabric_description
        if payload.clear_imported_dates:
            st.factory_schedule_json = "{}"
        if payload.earliest_shipment_date is not None and not st.shipment_date:
            st.shipment_date = payload.earliest_shipment_date
        if len(po.styles) == 1:
            if payload.total_pieces is not None:
                st.total_pieces = payload.total_pieces
            if payload.total_value is not None:
                st.total_value = payload.total_value

    is_multi_style = len([s for s in po.styles if s.deleted_at is None]) > 1
    for cp in po.checkpoints:
        if payload.enabled_checkpoint_keys is not None and cp.is_optional:
            cp.is_enabled = cp.stage_key in payload.enabled_checkpoint_keys
        if payload.clear_imported_dates and cp.stage_key != "po_received":
            cp.target_date = None
            if cp.status not in ("not_applicable", "awaiting_details"):
                cp.status = "not_started"
                cp.sent_at = None
                cp.completed_at = None
                cp.clock_mode = "internal"
                cp.external_wait_since = None
                cp.round_log_json = "[]"
        elif cp.stage_key in payload.checkpoint_target_dates:
            val = payload.checkpoint_target_dates[cp.stage_key]
            cleaned = val.strip() if isinstance(val, str) and val.strip() else None
            # CRITICAL MULTI-STYLE GUARD: Preserve each style's individual Excel/PDM dates instead of clobbering all 35 rows with Row #1!
            if is_multi_style and payload.preserve_per_style_dates:
                if cleaned and not cp.target_date:
                    cp.target_date = cleaned
            else:
                cp.target_date = cleaned

    # Enforce Mandatory Stage Deadlines Gate (Strict mode blocks activation if enabled stages lack dates;
    # Option 2 'merchandiser_plan_24h' explicitly allows blank dates and locks execution behind the 24h planning gate!)
    if payload.require_dates_mode == "strict" and not payload.clear_imported_dates:
        missing_stage_labels: List[str] = []
        seen_missing = set()
        for cp in po.checkpoints:
            if cp.stage_key == "po_received" or not cp.is_enabled:
                continue
            if cp.status in ("not_applicable", "awaiting_details", "approved"):
                continue
            if not (cp.target_date and str(cp.target_date).strip()):
                if cp.stage_label not in seen_missing:
                    seen_missing.add(cp.stage_label)
                    missing_stage_labels.append(cp.stage_label)
        if missing_stage_labels:
            db.rollback()
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "MISSING_STAGE_DATES",
                    "message": f"Cannot activate PO until deadline dates are set for {len(missing_stage_labels)} stage(s): {', '.join(missing_stage_labels[:6])}{'...' if len(missing_stage_labels) > 6 else ''}. Click Auto-Fill Recommended Dates or switch to Merchandiser 24h Date Plan.",
                    "missing_stages": missing_stage_labels,
                },
            )

    po.status = "active"
    po.needs_ocr = False
    po.verified_by_id = current_user.id
    po.verified_at = datetime.now(timezone.utc)
    db.flush()
    notify_order_assigned(db, po, current_user)
    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return serialize_po(po, db)


@router.post("/{po_id}/suggest-dates")
def suggest_po_stage_dates(
    po_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """Computes realistic Tiruppur backward-scheduled dates across all enabled merchandising stages of a PO."""
    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.checkpoints))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")
    stage_keys = list(dict.fromkeys(c.stage_key for c in po.checkpoints if c.stage_key != "po_received"))
    suggested = compute_suggested_plan_dates(po.order_date, po.earliest_shipment_date, stage_keys)
    return {
        "po_id": po.id,
        "order_date": po.order_date,
        "earliest_shipment_date": po.earliest_shipment_date,
        "suggested_dates": suggested,
    }


@router.post("/{po_id}/link-tech-pack")
def link_tech_pack_to_po(
    po_id: int,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    pdf_password: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Explicitly attaches a Tech Pack / Artwork PDF to an existing Commercial PO and merges specs across its styles."""
    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    raw_bytes = file.file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    try:
        clean_bytes, extracted = extract_po_document(
            raw_bytes,
            file.filename or "techpack.pdf",
            pdf_password=pdf_password,
        )
    except (PdfPasswordRequiredError, PdfPasswordInvalidError, InvalidPdfDocumentError, UnsupportedDocumentError) as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    finally:
        del raw_bytes

    stored_path, _ = save_uploaded_pdf(clean_bytes, file.filename or "techpack.pdf")
    ext_styles = extracted.get("styles") or []
    fname = file.filename or "techpack.pdf"
    po.tech_pack_linked = True
    po.tech_pack_filename = fname
    if not po.stored_pdf_path:
        po.stored_pdf_path = stored_path
    if extracted.get("size_spec_chart") and not json.loads(po.size_spec_chart_json or "[]"):
        po.size_spec_chart_json = json.dumps(extracted["size_spec_chart"])

    active_styles = [s for s in po.styles if s.deleted_at is None]
    merged_count = 0
    for idx, st in enumerate(active_styles):
        src = ext_styles[idx] if idx < len(ext_styles) else (ext_styles[0] if ext_styles else {})
        st.tech_pack_filename = fname
        if src.get("fabric_description") and (not st.fabric_description or "pending" in st.fabric_description.lower()):
            st.fabric_description = src["fabric_description"]
        if src.get("components"):
            st.components_json = json.dumps(src["components"])
        if src.get("trims_bom"):
            st.trims_bom_json = json.dumps(src["trims_bom"])
        if src.get("compliance_checklist"):
            st.compliance_checklist_json = json.dumps(src["compliance_checklist"])
        if src.get("artwork_specs"):
            st.artwork_specs_json = json.dumps(src["artwork_specs"])
        if src.get("size_spec_chart"):
            st.size_spec_chart_json = json.dumps(src["size_spec_chart"])
        try:
            ir = default_inputs_readiness(json.loads(st.inputs_readiness_json or "{}"))
        except Exception:
            ir = default_inputs_readiness()
        ir["pdm"] = {"status": "recd", "note": f"Linked from {fname}"}
        if src.get("artwork_specs"):
            ir["artwork"] = {"status": "recd", "note": f"Linked from {fname}"}
        st.inputs_readiness_json = json.dumps(ir)
        merged_count += 1

    db.commit()
    db.refresh(po)
    del clean_bytes
    release_pdf_memory()
    background_tasks.add_task(export_excel_in_background)
    return {
        "linked": True,
        "styles_updated": merged_count,
        "filename": fname,
        "order": serialize_po(po, db),
    }


@router.post("/{po_id}/link-commercial-po")
def link_commercial_po_to_techpack(
    po_id: int,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    pdf_password: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Converts a Pre-PO Tech Pack order into a Confirmed Commercial PO by merging PO #, quantities, FOB prices, shipment date & sub-POs."""
    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles), selectinload(PurchaseOrder.sub_pos))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Order not found")

    raw_bytes = file.file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    try:
        clean_bytes, extracted = extract_po_document(
            raw_bytes,
            file.filename or "commercial_po.pdf",
            pdf_password=pdf_password,
        )
    except (PdfPasswordRequiredError, PdfPasswordInvalidError, InvalidPdfDocumentError, UnsupportedDocumentError) as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    finally:
        del raw_bytes

    stored_path, _ = save_uploaded_pdf(clean_bytes, file.filename or "commercial_po.pdf")
    po.po_number = extracted.get("po_number") or po.po_number
    po.document_type = "commercial_po"
    po.is_rfq = False
    po.order_phase = "Confirmed PO"
    po.order_date = extracted.get("order_date") or po.order_date
    po.earliest_shipment_date = extracted.get("earliest_shipment_date") or po.earliest_shipment_date
    po.latest_shipment_date = extracted.get("latest_shipment_date") or po.latest_shipment_date
    po.total_pieces = int(extracted.get("total_pieces") or po.total_pieces or 0)
    po.total_value = float(extracted.get("total_value") or po.total_value or 0.0)
    po.currency = (extracted.get("currency") or po.currency or "USD").upper()
    po.payment_terms = extracted.get("payment_terms") or po.payment_terms
    po.port_of_loading = extracted.get("port_of_loading") or po.port_of_loading
    po.forwarder = extracted.get("forwarder") or po.forwarder
    po.stored_pdf_path = stored_path

    active_styles = [s for s in po.styles if s.deleted_at is None]
    per_style_pcs = po.total_pieces // max(len(active_styles), 1)
    per_style_val = round(po.total_value / max(len(active_styles), 1), 2)
    for st in active_styles:
        st.is_rfq = False
        if not st.total_pieces and per_style_pcs:
            st.total_pieces = per_style_pcs
        if not st.total_value and per_style_val:
            st.total_value = per_style_val
        if po.earliest_shipment_date and not st.shipment_date:
            st.shipment_date = po.earliest_shipment_date
        try:
            ir = default_inputs_readiness(json.loads(st.inputs_readiness_json or "{}"))
        except Exception:
            ir = default_inputs_readiness()
        ir["po"] = {"status": "recd", "note": f"Linked Commercial PO {po.po_number}"}
        st.inputs_readiness_json = json.dumps(ir)

    if extracted.get("sub_pos") and not po.sub_pos:
        for sp in extracted["sub_pos"]:
            db.add(
                SubPurchaseOrder(
                    po_id=po.id,
                    sub_po_number=sp.get("sub_po_number", ""),
                    destination=sp.get("destination", ""),
                    shipment_date=sp.get("shipment_date") or po.earliest_shipment_date,
                    incoterms=sp.get("incoterms", ""),
                    forwarder=sp.get("forwarder", ""),
                    cartons=int(sp.get("cartons") or 0),
                    total_pieces=int(sp.get("total_pieces") or 0),
                    net_value=float(sp.get("net_value") or 0.0),
                    notes=sp.get("notes", ""),
                )
            )

    db.commit()
    db.refresh(po)
    del clean_bytes
    release_pdf_memory()
    background_tasks.add_task(export_excel_in_background)
    return {
        "converted": True,
        "po_number": po.po_number,
        "total_pieces": po.total_pieces,
        "total_value": po.total_value,
        "order": serialize_po(po, db),
    }


@router.post("/{po_id}/split-assignments")
def split_po_style_assignments(
    po_id: int,
    payload: SplitPOAssignmentsRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """
    Allows Manager or Owner to split/reassign individual styles of a multi-style PO across
    multiple merchandisers (e.g., 19 styles split 6 · 6 · 7 across 3 merchandisers) in one atomic call.
    """
    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    users_by_id = {u.id: u for u in db.query(User).all()}
    allowed_style_ids = get_accessible_style_ids(db, current_user)
    sub_ids = get_manager_subordinate_ids(db, current_user.id) if current_user.role == "manager" else None
    updated_styles = 0
    newly_assigned_by_merch: Dict[int, List[Style]] = {}

    for st in po.styles:
        if st.deleted_at is not None:
            continue
        sa = payload.style_assignments.get(st.id)
        if not sa:
            continue
        if allowed_style_ids is not None and st.id not in allowed_style_ids:
            raise HTTPException(status_code=403, detail=f"Style {st.style_code} belongs to another manager's team.")
        if sub_ids is not None and sa.assigned_merchandiser_id is not None and sa.assigned_merchandiser_id not in sub_ids:
            raise HTTPException(status_code=403, detail="Managers can only assign styles to merchandisers reporting to them.")
        old_merch = st.assigned_merchandiser_id
        if sa.assigned_merchandiser_id is not None:
            st.assigned_merchandiser_id = sa.assigned_merchandiser_id
            merch_user = users_by_id.get(sa.assigned_merchandiser_id)
            if sa.assigned_manager_id is not None:
                st.assigned_manager_id = sa.assigned_manager_id
            elif merch_user and merch_user.manager_id:
                st.assigned_manager_id = merch_user.manager_id
        elif sa.assigned_manager_id is not None:
            st.assigned_manager_id = sa.assigned_manager_id

        if st.assigned_merchandiser_id != old_merch:
            updated_styles += 1
            if st.assigned_merchandiser_id is not None:
                newly_assigned_by_merch.setdefault(st.assigned_merchandiser_id, []).append(st)

    # Notify each newly assigned merchandiser ONCE with their grouped styles (no 19x notification spam!)
    for merch_id, assigned_list in newly_assigned_by_merch.items():
        if len(assigned_list) == 1:
            notify_style_reassigned(db, assigned_list[0], merch_id, current_user, payload.note or "")
        else:
            codes_preview = ", ".join(s.style_code or s.style_name[:16] for s in assigned_list[:5])
            if len(assigned_list) > 5:
                codes_preview += f" +{len(assigned_list) - 5} more"
            summary_note = f"{len(assigned_list)} styles assigned ({codes_preview}). {payload.note}".strip()
            notify_style_reassigned(db, assigned_list[0], merch_id, current_user, summary_note)

    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return {
        "updated_styles": updated_styles,
        "merchandisers_notified": len(newly_assigned_by_merch),
        "order": serialize_po(po, db),
    }


@router.post("/{po_id}/custom-stage")
def add_custom_stage_to_po(
    po_id: int,
    payload: AddCustomStageRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    """
    Inserts a custom merchandising stage (with optional planned date) at a chosen position
    (e.g. right after Step 7 -> becomes Step 8!) across the PO and every child Style.
    """
    po = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles).selectinload(Style.checkpoints), selectinload(PurchaseOrder.checkpoints))
        .filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None))
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    label = payload.stage_label.strip()
    if not label:
        raise HTTPException(status_code=422, detail="Custom stage name is required.")

    cleaned_date = (payload.target_date or "").strip()[:10] or None
    if cleaned_date:
        try:
            td = datetime.strptime(cleaned_date, "%Y-%m-%d")
        except ValueError:
            raise HTTPException(status_code=422, detail="Planned date must be in YYYY-MM-DD format.")
        if po.earliest_shipment_date:
            try:
                sd = datetime.strptime(po.earliest_shipment_date[:10], "%Y-%m-%d")
                if td > sd:
                    raise HTTPException(
                        status_code=422,
                        detail=f"Planned date ({cleaned_date}) is after the Handover date ({po.earliest_shipment_date[:10]}).",
                    )
            except ValueError:
                pass

    slug = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:28] or "stage"
    stage_key = f"custom_{slug}_{uuid.uuid4().hex[:4]}"
    after_key = (payload.after_stage_key or "po_received").strip()

    # Insert into every child Style's checkpoint chain (and PO-level checkpoints if any style_id is None)
    style_groups: list[tuple[Optional[int], list[Checkpoint]]] = []
    for st in po.styles:
        style_groups.append((st.id, sorted(st.checkpoints, key=lambda c: c.sort_order)))
    po_only = [c for c in po.checkpoints if c.style_id is None]
    if po_only:
        style_groups.append((None, sorted(po_only, key=lambda c: c.sort_order)))

    for style_id, cps in style_groups:
        anchor = next((c for c in cps if c.stage_key == after_key), None)
        if not anchor and cps:
            anchor = cps[0]
        insert_order = (anchor.sort_order + 1) if anchor else len(cps)
        track = (anchor.track if anchor and anchor.track != "intake" else "initial_sampling")
        dep_key = anchor.stage_key if anchor else "po_received"

        # Shift all subsequent checkpoints forward by +1 so the custom stage occupies the exact chosen slot!
        for c in cps:
            if c.sort_order >= insert_order:
                c.sort_order += 1

        new_cp = Checkpoint(
            po_id=po.id,
            style_id=style_id,
            stage_key=stage_key,
            stage_label=label,
            sort_order=insert_order,
            track=track,
            depends_on_json=json.dumps([dep_key]),
            is_optional=True,
            is_enabled=True,
            trigger_reason=f"Custom stage added after {anchor.stage_label if anchor else 'PO Intake'}",
            supports_rejection_loop=payload.supports_rejection_loop,
            requires_photo=payload.requires_photo,
            is_sample_stage=payload.is_sample_stage,
            suggested_vendor_category="",
            status="not_started",
            target_date=cleaned_date,
        )
        db.add(new_cp)

        # If inserted before PP Sample (inside Phase 2), let PP Sample also depend on this custom stage!
        if track in ("initial_sampling", "fabric_prep"):
            pp = next((c for c in cps if c.stage_key == "pp_sample"), None)
            if pp:
                try:
                    deps = json.loads(pp.depends_on_json or "[]")
                except Exception:
                    deps = []
                if stage_key not in deps:
                    deps.append(stage_key)
                    pp.depends_on_json = json.dumps(deps)

    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return {"stage_key": stage_key, "order": serialize_po(po, db)}


@router.delete("/{po_id}/custom-stage/{stage_key}")
def remove_custom_stage_from_po(
    po_id: int,
    stage_key: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    if not stage_key.startswith("custom_"):
        raise HTTPException(status_code=400, detail="Only custom stages can be deleted.")
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")
    # Clean dependency references on sibling checkpoints before deleting
    for cp in db.query(Checkpoint).filter(Checkpoint.po_id == po.id).all():
        if cp.stage_key == stage_key:
            db.delete(cp)
        else:
            try:
                deps = json.loads(cp.depends_on_json or "[]")
            except Exception:
                deps = []
            if stage_key in deps:
                cp.depends_on_json = json.dumps([d for d in deps if d != stage_key])
    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return {"removed": True, "order": serialize_po(po, db)}


@router.delete("/{po_id}")
def delete_po(
    po_id: int,
    background_tasks: BackgroundTasks,
    permanent: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """
    Owner-only order deletion:
    - permanent=False (default): soft-delete with clean undo/restore capability.
    - permanent=True: permanently erases the PO and all child styles, sub-POs, checkpoints,
      comments, revisions, photos, and notification logs so re-uploading the same PDF imports fresh.
    """
    query = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id)
    if not permanent:
        query = query.filter(PurchaseOrder.deleted_at.is_(None))
    po = query.first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    if permanent:
        style_ids = [s.id for s in po.styles]
        cp_ids = [c.id for c in po.checkpoints]
        # Clear NotificationLog foreign keys referencing this PO, its styles, or its checkpoints
        db.query(NotificationLog).filter(NotificationLog.po_id == po.id).delete(synchronize_session=False)
        if style_ids:
            db.query(NotificationLog).filter(NotificationLog.style_id.in_(style_ids)).delete(synchronize_session=False)
        if cp_ids:
            db.query(NotificationLog).filter(NotificationLog.checkpoint_id.in_(cp_ids)).delete(synchronize_session=False)
        db.delete(po)
        db.commit()
        background_tasks.add_task(export_excel_in_background)
        return {"deleted": True, "permanent": True, "po_id": po_id, "can_restore": False}

    now = datetime.now(timezone.utc)
    po.deleted_at = now
    for st in po.styles:
        st.deleted_at = now
    db.commit()
    background_tasks.add_task(export_excel_in_background)
    return {"deleted": True, "permanent": False, "po_id": po.id, "can_restore": True}


@router.post("/{po_id}/restore")
def restore_po(
    po_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_not(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Deleted Purchase Order not found")
    po.deleted_at = None
    for st in po.styles:
        st.deleted_at = None
    db.commit()
    background_tasks.add_task(export_excel_in_background)
    return {"restored": True, "po_id": po.id}


@router.post("/{po_id}/reassign")
def reassign_po(
    po_id: int,
    payload: ReassignPORequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.deleted_at.is_(None)).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase Order not found")

    old_merch = po.assigned_merchandiser_id
    if payload.assigned_manager_id is not None:
        po.assigned_manager_id = payload.assigned_manager_id
    if payload.assigned_merchandiser_id is not None:
        po.assigned_merchandiser_id = payload.assigned_merchandiser_id

    for st in po.styles:
        if payload.assigned_manager_id is not None:
            st.assigned_manager_id = payload.assigned_manager_id
        if payload.assigned_merchandiser_id is not None:
            st.assigned_merchandiser_id = payload.assigned_merchandiser_id

    first_cp = po.checkpoints[0] if po.checkpoints else None
    if first_cp:
        db.add(
            CheckpointHistory(
                checkpoint_id=first_cp.id,
                po_id=po.id,
                actor_id=current_user.id,
                action_type="reassigned",
                note=payload.note or f"Reassigned merchandiser #{old_merch} -> #{po.assigned_merchandiser_id}",
            )
        )
    if payload.assigned_merchandiser_id is not None and payload.assigned_merchandiser_id != old_merch:
        for st in po.styles:
            if st.deleted_at is None:
                notify_style_reassigned(db, st, payload.assigned_merchandiser_id, current_user, payload.note or "")
    db.commit()
    db.refresh(po)
    background_tasks.add_task(export_excel_in_background)
    return serialize_po(po, db)


@router.post("/{po_id}/revisions/{rev_id}/acknowledge")
def acknowledge_revision(
    po_id: int,
    rev_id: int,
    role: str = "merchandiser",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    rev = db.query(PORevision).filter(PORevision.id == rev_id, PORevision.po_id == po_id).first()
    if not rev:
        raise HTTPException(status_code=404, detail="Revision not found")
    if role == "manager" or current_user.role in ("manager", "owner"):
        rev.acknowledged_by_manager = True
    else:
        rev.acknowledged_by_merchandiser = True
    rev.acknowledged_at = datetime.now(timezone.utc)
    db.commit()
    return {"acknowledged": True, "revision_id": rev.id}
