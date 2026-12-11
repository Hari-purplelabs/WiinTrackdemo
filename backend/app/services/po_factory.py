"""
PO & Multi-Style Persistence Factory (v2).

Upgrades:
- Real Tiruppur DAG (Dependency Graph) parallel tracks instead of rigid linear locking:
  Yarn Buy, Lab Dip, Artwork Check, and Care Labels run in parallel after PO Received,
  while converging gates (PP Sample, Lab Testing, Production Sample) strictly wait on their
  true upstream approvals.
- Auto-seeds Per-Colorway Shade Matrix (ColorwayApproval) on Lab Dip & Strike-Off steps.
- Auto-creates N distinct Style records whenever multi-style POs are extracted.
- Fixes PO Revision Cascade: updates PurchaseOrder AND child Style + SubPurchaseOrder rows
  and alerts every affected style merchandiser/manager.
- Editorial warm terracotta flat-sketch thumbnails (matching Claude warm palette).
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import fitz
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import (
    AppSettings,
    Checkpoint,
    CheckpointHistory,
    ColorwayApproval,
    PORevision,
    PurchaseOrder,
    Style,
    SubPurchaseOrder,
)
from app.services.escalation_engine import get_owner, notify_buyer_input_received, record_notification, resolve_effective_assignee
from app.services.po_extractor import compute_revision_diff
from app.services.storage import save_checkpoint_photo
from app.services.tech_pack_parsers import extract_style_thumbnail_from_pdf_page, release_pdf_memory


DEFAULT_INPUTS_READINESS: Dict[str, Dict[str, str]] = {
    "po": {"status": "recd", "note": ""},
    "pdm": {"status": "recd", "note": ""},
    "artwork": {"status": "recd", "note": ""},
    "layout": {"status": "recd", "note": ""},
    "main_label": {"status": "recd", "note": ""},
    "trims_details": {"status": "recd", "note": ""},
}


def default_inputs_readiness(overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Dict[str, str]]:
    base = {k: dict(v) for k, v in DEFAULT_INPUTS_READINESS.items()}
    if overrides and isinstance(overrides, dict):
        for k, v in overrides.items():
            if k in base and isinstance(v, dict):
                base[k] = {
                    "status": str(v.get("status") or base[k]["status"]),
                    "note": str(v.get("note") or ""),
                }
            elif k in base and isinstance(v, str):
                base[k] = {"status": v, "note": ""}
    return base


# Real-world Tiruppur garment MERCHANDISING pre-production DAG (runs through Test Sample Sent -> Mass Production Handoff!)
# Verified directly against Wiinvel Exports' real staff tracking sheet:
# - Fit Sample (stitched base-fabric garment), Strike Off (print on fabric swatch), Lab Dips (dyed shade swatches),
#   Main Label & Trims, and Yarn Complete ALL start in parallel on Day 1 — Fit Sample does NOT wait for bulk dyeing!
# - Bulk fabric prep (Yarn -> Knitting -> Dyeing [needs Lab Dip] -> Fabric In-House) runs alongside initial sampling.
# - PP Sample (PPS) unlocks once Fit, Strike Off, Lab Dips, Trims, and Fabric In-House are approved.
# - Shipment Sample & Test Sample unlock after PP Sample; Test Sample Sent hands off cleanly to Mass Production!
STAGE_CATALOG: List[Dict[str, Any]] = [
    {"key": "po_received", "label": "Order & PDM Intake", "track": "intake", "depends_on": [], "optional": False, "loop": False, "photo": False, "sample": False, "vendor_cat": ""},
    {"key": "sales_confirmation", "label": "Sales Confirmation", "track": "intake", "depends_on": ["po_received"], "optional": True, "loop": False, "photo": True, "sample": False, "vendor_cat": ""},
    # Phase 2 · Track A: Early Sampling & Approvals (Day 1 parallel)
    {"key": "sample_fabric_yarn", "label": "Sample Fabric / Yarn", "track": "initial_sampling", "depends_on": ["po_received"], "optional": True, "loop": False, "photo": True, "sample": False, "vendor_cat": "Knitting"},
    {"key": "fit_sample", "label": "Fit Sample", "track": "initial_sampling", "depends_on": ["po_received"], "optional": False, "loop": True, "photo": True, "sample": True, "vendor_cat": "Courier"},
    {"key": "lab_dip", "label": "Lab Dips", "track": "initial_sampling", "depends_on": ["po_received"], "optional": False, "loop": True, "photo": True, "sample": True, "vendor_cat": "Dyeing"},
    {"key": "artwork_cad", "label": "Artwork CAD", "track": "initial_sampling", "depends_on": ["po_received"], "optional": True, "loop": True, "photo": True, "sample": True, "vendor_cat": "Printing"},
    {"key": "strike_off", "label": "Strike Off", "track": "initial_sampling", "depends_on": ["po_received"], "optional": False, "loop": True, "photo": True, "sample": True, "vendor_cat": "Printing"},
    {"key": "trims_labels", "label": "Main Label & Trims", "track": "initial_sampling", "depends_on": ["po_received"], "optional": False, "loop": True, "photo": True, "sample": False, "vendor_cat": "Trims & Labels"},
    {"key": "embroidery_approval", "label": "Embroidery / Rhinestone Strike-Off", "track": "initial_sampling", "depends_on": ["po_received"], "optional": True, "loop": True, "photo": True, "sample": True, "vendor_cat": "Embroidery"},
    {"key": "washing_approval", "label": "Garment Wash Approval", "track": "initial_sampling", "depends_on": ["po_received"], "optional": True, "loop": True, "photo": True, "sample": True, "vendor_cat": "Washing"},
    # Phase 2 · Track B: Bulk Fabric Readiness (runs alongside sampling — needed before PPS!)
    {"key": "yarn_buy", "label": "Bulk Yarn Booked", "track": "fabric_prep", "depends_on": ["po_received"], "optional": False, "loop": False, "photo": True, "sample": False, "vendor_cat": "Knitting"},
    {"key": "knitting_complete", "label": "Bulk Knitting Complete", "track": "fabric_prep", "depends_on": ["yarn_buy"], "optional": False, "loop": False, "photo": True, "sample": False, "vendor_cat": "Knitting"},
    {"key": "dyeing_complete", "label": "Bulk Dyeing Complete", "track": "fabric_prep", "depends_on": ["knitting_complete", "lab_dip"], "optional": False, "loop": False, "photo": True, "sample": False, "vendor_cat": "Dyeing"},
    {"key": "fabric_inhouse", "label": "Bulk Fabric In-House", "track": "fabric_prep", "depends_on": ["dyeing_complete"], "optional": False, "loop": False, "photo": True, "sample": False, "vendor_cat": "Compacting/Finishing"},
    # Phase 3: Pre-Production Approval (converging gate)
    {
        "key": "pp_sample",
        "label": "PP Sample (PPS)",
        "track": "pp_approval",
        "depends_on": ["fit_sample", "artwork_cad", "strike_off", "lab_dip", "trims_labels", "embroidery_approval", "washing_approval", "fabric_inhouse"],
        "optional": False,
        "loop": True,
        "photo": True,
        "sample": True,
        "vendor_cat": "Courier",
    },
    # Phase 4: Final Merchandising Samples (ends at Test Sample Sent -> Mass Production Handoff)
    {"key": "sizeset", "label": "Size Set Sample", "track": "final_samples", "depends_on": ["pp_sample"], "optional": True, "loop": True, "photo": True, "sample": True, "vendor_cat": "Courier"},
    {"key": "photo_sample", "label": "Photo Sample (E-Com)", "track": "final_samples", "depends_on": ["pp_sample"], "optional": True, "loop": True, "photo": True, "sample": True, "vendor_cat": "Courier"},
    {"key": "ship_sample", "label": "Shipment Sample", "track": "final_samples", "depends_on": ["pp_sample"], "optional": False, "loop": True, "photo": True, "sample": True, "vendor_cat": "Courier"},
    {"key": "testing_sample", "label": "Test Sample", "track": "final_samples", "depends_on": ["pp_sample"], "optional": False, "loop": True, "photo": True, "sample": True, "vendor_cat": "Testing Labs"},
    {"key": "nominated_lab_docs", "label": "Compliance & Lab Docs", "track": "final_samples", "depends_on": ["pp_sample"], "optional": True, "loop": False, "photo": True, "sample": False, "vendor_cat": "Testing Labs"},
]


# Standard chronological Tiruppur merchandising milestone fractions across the pre-production window
# (from Order & PDM Intake to Test Sample Sent, leaving ~25 days before Handover for mass production).
STAGE_PLAN_FRACTIONS: Dict[str, float] = {
    "sales_confirmation": 0.08,
    "sample_fabric_yarn": 0.12,
    "yarn_buy": 0.16,
    "fit_sample": 0.20,
    "lab_dip": 0.22,
    "artwork_cad": 0.24,
    "strike_off": 0.26,
    "embroidery_approval": 0.28,
    "trims_labels": 0.30,
    "washing_approval": 0.34,
    "knitting_complete": 0.38,
    "dyeing_complete": 0.54,
    "fabric_inhouse": 0.66,
    "pp_sample": 0.78,
    "sizeset": 0.85,
    "photo_sample": 0.90,
    "ship_sample": 0.94,
    "testing_sample": 0.98,
    "nominated_lab_docs": 0.98,
}


def compute_suggested_plan_dates(
    order_date: Optional[str],
    shipment_date: Optional[str],
    stage_keys: List[str],
    existing_dates: Optional[Dict[str, Optional[str]]] = None,
    now: Optional[datetime] = None,
) -> Dict[str, str]:
    """
    Computes realistic chronological Tiruppur merchandising milestone target dates
    between Order/PDM Intake and Test Sample Sent (strictly before Handover so mass production
    has buffer). Never writes to DB — used both for editable UI suggestions and realistic demo seeding.
    """
    ref_now = now or datetime.now(timezone.utc)

    def _parse_iso(raw: Optional[str]) -> Optional[datetime]:
        if not raw:
            return None
        try:
            return datetime.strptime(raw.strip()[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            return None

    parsed_order = _parse_iso(order_date)
    # Always plan unstarted milestones starting from max(order_date, today) so newly planned styles never start already overdue!
    start_dt = max(parsed_order, ref_now) if parsed_order else ref_now
    ship_dt = _parse_iso(shipment_date) or (start_dt + timedelta(days=75))
    if ship_dt <= start_dt + timedelta(days=14):
        ship_dt = start_dt + timedelta(days=60)

    # Reserve mass production buffer (~25 days, or 30% of window if tight)
    total_span = (ship_dt - start_dt).days
    mass_prod_buffer = min(28, max(10, int(round(total_span * 0.32))))
    merch_window = max(14, total_span - mass_prod_buffer)

    existing = existing_dates or {}
    suggested: Dict[str, str] = {}
    for key in stage_keys:
        if key == "po_received":
            continue
        # Keep valid existing buyer-mandated date if already present
        if existing.get(key):
            suggested[key] = str(existing[key])[:10]
            continue
        frac = STAGE_PLAN_FRACTIONS.get(key, 0.50)
        offset_days = max(3, int(round(merch_window * frac)))
        target_dt = min(start_dt + timedelta(days=offset_days), ship_dt - timedelta(days=5))
        suggested[key] = target_dt.strftime("%Y-%m-%d")
    return suggested


def generate_style_thumbnail_png(style_name: str, buyer_name: str, garment_hint: str = "") -> str:
    """
    Generates a clean PLM-style technical garment CAD flat-sketch thumbnail PNG on pure white
    with crisp charcoal seam lines & subtle warm stone fill (used only when no tech pack image exists).
    """
    doc = fitz.open()
    page = doc.new_page(width=280, height=280)
    page.draw_rect(fitz.Rect(0, 0, 280, 280), color=(1.0, 1.0, 1.0), fill=(1.0, 1.0, 1.0))
    ink = (0.19, 0.18, 0.17)
    stitch = (0.56, 0.54, 0.51)
    fill_tint = (0.965, 0.955, 0.942)
    accent = (0.80, 0.42, 0.27)
    hint = f"{style_name} {garment_hint}".lower()

    if "boxer" in hint or "short" in hint:
        pts = [(68, 72), (212, 72), (222, 206), (154, 206), (140, 152), (126, 206), (58, 206), (68, 72)]
        page.draw_polyline(pts, color=ink, fill=fill_tint, width=1.8)
        page.draw_rect(fitz.Rect(68, 72, 212, 94), color=ink, fill=(0.91, 0.89, 0.86), width=1.6)
        page.draw_line((68, 83), (212, 83), color=stitch, width=0.9, dashes="[2 2]")
        page.draw_line((61, 198), (128, 198), color=stitch, width=0.8, dashes="[2 2]")
        page.draw_line((152, 198), (219, 198), color=stitch, width=0.8, dashes="[2 2]")
    elif "legging" in hint or "pant" in hint or "trouser" in hint or "jogger" in hint:
        pts = [(86, 46), (194, 46), (206, 234), (164, 234), (140, 122), (116, 234), (74, 234), (86, 46)]
        page.draw_polyline(pts, color=ink, fill=fill_tint, width=1.8)
        page.draw_rect(fitz.Rect(86, 46, 194, 68), color=ink, fill=(0.91, 0.89, 0.86), width=1.6)
        page.draw_line((86, 57), (194, 57), color=stitch, width=0.9, dashes="[2 2]")
        page.draw_line((140, 68), (140, 122), color=stitch, width=0.9)
    elif "hoodie" in hint or "jacket" in hint or "bomber" in hint or "sweat" in hint:
        pts = [
            (98, 62), (118, 44), (162, 44), (182, 62),
            (234, 108), (216, 148), (190, 128), (190, 224),
            (90, 224), (90, 128), (64, 148), (46, 108), (98, 62),
        ]
        page.draw_polyline(pts, color=ink, fill=fill_tint, width=1.8)
        page.draw_line((140, 66), (140, 224), color=ink, width=1.4)
        page.draw_rect(fitz.Rect(90, 210, 190, 224), color=ink, fill=(0.91, 0.89, 0.86), width=1.2)
        page.draw_rect(fitz.Rect(104, 162, 176, 196), color=stitch, width=1.1)
        page.draw_line((124, 66), (124, 104), color=accent, width=1.3)
        page.draw_line((156, 66), (156, 104), color=accent, width=1.3)
    elif "body" in hint or "romper" in hint or "baby" in hint or "bib" in hint or "beanie" in hint:
        pts = [
            (96, 52), (120, 66), (160, 66), (184, 52),
            (226, 82), (208, 116), (186, 102), (186, 174),
            (156, 226), (124, 226), (94, 174), (94, 102),
            (72, 116), (54, 82), (96, 52),
        ]
        page.draw_polyline(pts, color=ink, fill=fill_tint, width=1.8)
        page.draw_circle((130, 215), 2.8, color=ink, fill=(1, 1, 1))
        page.draw_circle((140, 215), 2.8, color=ink, fill=(1, 1, 1))
        page.draw_circle((150, 215), 2.8, color=ink, fill=(1, 1, 1))
    else:
        pts = [
            (96, 56), (120, 70), (160, 70), (184, 56),
            (230, 90), (212, 126), (188, 112), (188, 222),
            (92, 222), (92, 112), (68, 126), (50, 90), (96, 56),
        ]
        page.draw_polyline(pts, color=ink, fill=fill_tint, width=1.8)
        page.draw_line((92, 212), (188, 212), color=stitch, width=0.9, dashes="[2 2]")
        page.draw_line((116, 70), (164, 70), color=stitch, width=0.9)

    pix = page.get_pixmap(dpi=160)
    png_bytes = pix.tobytes("png")
    doc.close()

    _, url = save_checkpoint_photo(png_bytes, f"style_thumb_{uuid.uuid4().hex[:8]}.png", "image/png")
    return url


def extract_thumbnail_from_pdf(
    pdf_bytes: Optional[bytes],
    style_name: str,
    buyer_name: str,
    page_index: int = 0,
    doc: Optional[fitz.Document] = None,
) -> str:
    """Extracts the real garment photo or sketch from the style's PDF page; falls back to flat sketch."""
    has_pdf = doc is not None or bool(pdf_bytes and pdf_bytes[:5] == b"%PDF-")
    if has_pdf:
        extracted_img = extract_style_thumbnail_from_pdf_page(
            pdf_bytes, page_index=page_index, buyer_hint=buyer_name, doc=doc
        )
        if extracted_img:
            img_bytes, ext = extracted_img
            _, url = save_checkpoint_photo(img_bytes, f"po_garment_{uuid.uuid4().hex[:8]}.{ext}", f"image/{ext}")
            return url
        owns_doc = False
        fallback_doc = doc
        try:
            if fallback_doc is None and pdf_bytes:
                fallback_doc = fitz.open(stream=pdf_bytes, filetype="pdf")
                owns_doc = True
            if fallback_doc is not None:
                for page in fallback_doc[:4]:
                    for img_info in page.get_images(full=True):
                        xref = img_info[0]
                        base = fallback_doc.extract_image(xref)
                        w, h = base.get("width", 0), base.get("height", 0)
                        if w >= 140 and h >= 140 and max(w / max(h, 1), h / max(w, 1)) <= 2.2:
                            ext = base.get("ext", "png")
                            _, url = save_checkpoint_photo(base["image"], f"po_garment_{uuid.uuid4().hex[:8]}.{ext}", f"image/{ext}")
                            return url
        except Exception:
            pass
        finally:
            if owns_doc and fallback_doc is not None:
                fallback_doc.close()
    return generate_style_thumbnail_png(style_name, buyer_name)


def _estimate_complexity(extracted: Dict[str, Any]) -> float:
    weight = 1.0
    colors = extracted.get("colors") or []
    if len(colors) >= 3:
        weight += 0.5
    if "AOP" in (extracted.get("style_name") or "").upper() or "PRINT" in (extracted.get("fabric_description") or "").upper():
        weight += 0.5
    if len(extracted.get("sub_pos") or []) >= 2:
        weight += 0.3
    if len(extracted.get("triggered_optional_checkpoints") or []) >= 2:
        weight += 0.4
    return round(min(weight, 3.0), 1)


def create_checkpoints_for_style(
    db: Session,
    po: PurchaseOrder,
    style: Style,
    sample_deadlines: Dict[str, Optional[str]],
    triggered_map: Dict[str, str],
    auto_na_keys: Optional[List[str]] = None,
    spec_status: str = "complete",
    colorways_lab_dip: Optional[List[Dict[str, str]]] = None,
    colorways_strike_off: Optional[List[Dict[str, str]]] = None,
    checkpoint_overrides: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[Checkpoint]:
    cfg = db.query(AppSettings).first()
    custom_stages = json.loads(cfg.custom_checkpoints_json or "[]") if cfg else []

    full_catalog = list(STAGE_CATALOG)
    for idx, cs in enumerate(custom_stages):
        full_catalog.append(
            {
                "key": cs.get("key", f"custom_{idx}"),
                "label": cs.get("label", f"Custom Stage {idx + 1}"),
                "track": cs.get("track", "sampling"),
                "depends_on": cs.get("depends_on", ["po_received"]),
                "optional": True,
                "loop": bool(cs.get("supports_rejection_loop", True)),
                "photo": bool(cs.get("requires_photo", True)),
                "vendor_cat": cs.get("vendor_cat", ""),
                "custom_enabled": bool(cs.get("default_enabled", False)),
            }
        )

    style_colors: List[str] = json.loads(style.colors_json or "[]")
    na_set = set(auto_na_keys or [])
    overrides = checkpoint_overrides or {}

    def _iso_to_utc(raw_d: Optional[str]) -> Optional[datetime]:
        if not raw_d:
            return None
        try:
            return datetime.strptime(str(raw_d).strip()[:10], "%Y-%m-%d").replace(hour=12, tzinfo=timezone.utc)
        except ValueError:
            return None

    created: List[Checkpoint] = []
    for order_idx, stage in enumerate(full_catalog):
        key = stage["key"]
        ov = overrides.get(key) or {}
        is_opt = stage["optional"]
        is_enabled = (not is_opt) or (key in triggered_map) or bool(ov) or bool(stage.get("custom_enabled", False))
        due_date = ov.get("target_date") or sample_deadlines.get(key)
        remarks = str(ov.get("remarks") or "")
        sent_dt = _iso_to_utc(ov.get("sent_date"))
        done_dt = _iso_to_utc(ov.get("completed_date"))
        rev_round = int(ov.get("revision_round") or 1)
        round_log = ov.get("round_log") or []

        if key == "po_received":
            cp_status = "approved"
            done_dt = done_dt or datetime.now(timezone.utc)
        elif ov.get("status"):
            cp_status = str(ov["status"])
            if cp_status == "approved" and not done_dt:
                done_dt = datetime.now(timezone.utc)
        elif key in na_set:
            cp_status = "not_applicable"
            remarks = "Auto N/A: Real White body fabric (no body dyeing required)" if key == "lab_dip" else "Auto-marked N/A from tech pack"
        elif spec_status == "sketch_only" and key in ("fit_sample", "strike_off", "trims_labels"):
            cp_status = "awaiting_details"
            remarks = "Sketch-only preview (Page 1 of 1) — awaiting full BOM & construction details"
        else:
            cp_status = "not_started"

        # Annotate required sample/photo size right into checkpoint remarks when available
        if key in ("fit_sample", "pp_sample") and getattr(style, "sample_size", "") and not remarks:
            remarks = f"Buyer sample size: {style.sample_size}"
        elif key == "photo_sample" and (getattr(style, "photo_size", "") or getattr(style, "sample_size", "")) and not remarks:
            remarks = f"Buyer photo size: {style.photo_size or style.sample_size}"

        clock_mode = "external" if cp_status in ("waiting_external", "awaiting_details") else "internal"
        ext_party = (
            ("Testing Lab" if key == "testing_sample" else (style.licensor or po.buyer_name))
            if clock_mode == "external"
            else ""
        )
        ext_since = (sent_dt or datetime.now(timezone.utc)) if clock_mode == "external" else None

        cp = Checkpoint(
            po_id=po.id,
            style_id=style.id,
            stage_key=key,
            stage_label=stage["label"],
            sort_order=order_idx,
            track=stage.get("track", "intake"),
            depends_on_json=json.dumps(stage.get("depends_on", [])),
            is_optional=is_opt,
            is_enabled=is_enabled,
            trigger_reason=triggered_map.get(key, "Core step" if not is_opt else ("Imported from CEO Excel tracker" if ov else "")),
            supports_rejection_loop=stage["loop"],
            requires_photo=stage["photo"],
            is_sample_stage=bool(stage.get("sample", False)),
            suggested_vendor_category=stage.get("vendor_cat", ""),
            status=cp_status,
            clock_mode=clock_mode,
            external_party=ext_party,
            external_wait_since=ext_since,
            target_date=due_date,
            sent_at=sent_dt,
            revision_round=rev_round,
            round_log_json=json.dumps(round_log),
            remarks=remarks,
            completed_at=done_dt,
        )
        db.add(cp)
        db.flush()

        # Auto-seed per-colorway shade matrix rows for Lab Dip (with Pantone TCX when available!)
        if key == "lab_dip" and cp_status != "not_applicable":
            if colorways_lab_dip:
                for cw in colorways_lab_dip:
                    db.add(
                        ColorwayApproval(
                            style_id=style.id,
                            checkpoint_id=cp.id,
                            color_name=cw.get("color_name", ""),
                            pantone_code=cw.get("pantone_code", ""),
                            notes=cw.get("notes", ""),
                            round_number=1,
                            status="pending",
                        )
                    )
            elif style_colors:
                for col in style_colors:
                    db.add(
                        ColorwayApproval(
                            style_id=style.id,
                            checkpoint_id=cp.id,
                            color_name=col,
                            round_number=1,
                            status="pending",
                        )
                    )

        # Auto-seed Strike-Off colorway/artwork combos with Pantone TCX codes!
        if key == "strike_off" and colorways_strike_off:
            for cw in colorways_strike_off:
                db.add(
                    ColorwayApproval(
                        style_id=style.id,
                        checkpoint_id=cp.id,
                        color_name=cw.get("color_name", ""),
                        pantone_code=cw.get("pantone_code", ""),
                        notes=cw.get("notes", ""),
                        round_number=1,
                        status="pending",
                    )
                )

        if key == "po_received":
            db.add(
                CheckpointHistory(
                    checkpoint_id=cp.id,
                    po_id=po.id,
                    action_type="created",
                    old_status="",
                    new_status="approved",
                    note=f"Received & extracted from {po.source_filename} ({po.document_type})",
                )
            )
        created.append(cp)
    return created


def create_or_revise_po_from_extraction(
    db: Session,
    extracted: Dict[str, Any],
    stored_pdf_path: str,
    email_subject: str = "",
    email_body: str = "",
    status: str = "pending_verification",
    assigned_manager_id: Optional[int] = None,
    assigned_merchandiser_id: Optional[int] = None,
    clean_pdf_bytes: Optional[bytes] = None,
    extra_styles: Optional[List[Dict[str, Any]]] = None,
    import_dates: bool = True,
) -> tuple[PurchaseOrder, Optional[PORevision]]:
    base_po = (extracted.get("link_order_number") or extracted.get("po_number") or "").split("/")[0].strip()
    existing = None
    if base_po and extracted.get("buyer_name") and extracted.get("buyer_name") != "Unknown Buyer":
        existing = (
            db.query(PurchaseOrder)
            .filter(
                func.lower(PurchaseOrder.buyer_name) == extracted.get("buyer_name", "").lower(),
                PurchaseOrder.po_number.like(f"{base_po}%"),
                PurchaseOrder.deleted_at.is_(None),
            )
            .first()
        )
        # Fallback for artwork packs: match by exact order number prefix on PO OR on Style.style_code (e.g. inside CEO Excel tracker!)
        matched_style_only: Optional[Style] = None
        if not existing and extracted.get("document_type") == "artwork_pack" and len(base_po) >= 6:
            existing = (
                db.query(PurchaseOrder)
                .filter(
                    PurchaseOrder.po_number.like(f"{base_po}%"),
                    PurchaseOrder.deleted_at.is_(None),
                )
                .first()
            )
            if not existing:
                matched_style_only = (
                    db.query(Style)
                    .filter(
                        Style.style_code.like(f"{base_po}%"),
                        Style.deleted_at.is_(None),
                    )
                    .first()
                )
                if matched_style_only and matched_style_only.po and matched_style_only.po.deleted_at is None:
                    existing = matched_style_only.po

    # SMART ARTWORK PACK AUTO-LINKING:
    # When a standalone Artwork PDF (e.g., Woolworth order-no. 43127800 / 44392700) is uploaded,
    # enrich the existing matching PO's styles (or specific matching tracker style!) instead of creating a duplicate PO!
    if existing and extracted.get("document_type") == "artwork_pack":
        art_style = (extracted.get("styles") or [{}])[0]
        art_specs = art_style.get("artwork_specs") or []
        art_compliance = art_style.get("compliance_checklist") or []
        art_trims = art_style.get("trims_bom") or []
        auto_na = set(art_style.get("auto_na_checkpoints") or extracted.get("auto_na_checkpoints") or [])
        art_trig = {t["key"]: t.get("reason", "") for t in (art_style.get("triggered_optional_checkpoints") or extracted.get("triggered_optional_checkpoints") or [])}
        cw_ld = art_style.get("colorways_lab_dip") or []
        cw_so = art_style.get("colorways_strike_off") or []
        fname = extracted.get("source_filename", "artwork.pdf")

        existing.tech_pack_linked = True
        existing.tech_pack_filename = fname
        if extracted.get("penalty_warnings"):
            prev_pw = json.loads(existing.penalty_warnings_json or "[]")
            seen_t = {w.get("title") for w in prev_pw}
            for w in extracted["penalty_warnings"]:
                if w.get("title") not in seen_t:
                    prev_pw.append(w)
            existing.penalty_warnings_json = json.dumps(prev_pw)

        target_styles = (
            [matched_style_only]
            if ("matched_style_only" in locals() and matched_style_only is not None)
            else [s for s in existing.styles if s.deleted_at is None]
        )
        for st in target_styles:
            st.tech_pack_filename = fname
            if art_specs:
                st.artwork_specs_json = json.dumps(art_specs)
            if art_compliance:
                prev_comp = json.loads(st.compliance_checklist_json or "[]")
                st.compliance_checklist_json = json.dumps(prev_comp + art_compliance)
            if art_trims:
                prev_tr = json.loads(st.trims_bom_json or "[]")
                st.trims_bom_json = json.dumps(prev_tr + art_trims)
            if art_style.get("colors"):
                prev_c = json.loads(st.colors_json or "[]")
                st.colors_json = json.dumps(list(dict.fromkeys(prev_c + art_style["colors"])))
            # Flip Buyer Input 'artwork' -> 'recd'!
            try:
                ir = default_inputs_readiness(json.loads(st.inputs_readiness_json or "{}"))
            except Exception:
                ir = default_inputs_readiness()
            ir["artwork"] = {"status": "recd", "note": f"Auto-linked from {fname} ({len(art_specs)} combos)"}
            st.inputs_readiness_json = json.dumps(ir)

            # Update checkpoints (auto-enable embroidery, auto-N/A lab_dip on Real White, seed Pantone TCX colorways)
            for cp in st.checkpoints:
                if cp.stage_key in art_trig and not cp.is_enabled:
                    cp.is_enabled = True
                    cp.trigger_reason = art_trig[cp.stage_key]
                if cp.stage_key in auto_na and cp.status == "not_started":
                    cp.status = "not_applicable"
                    cp.remarks = "Auto N/A: Real White body fabric from Woolworth artwork"
                if cp.stage_key == "lab_dip" and cw_ld and cp.status != "not_applicable":
                    existing_names = {(c.color_name.lower(), c.pantone_code.lower()) for c in cp.colorways}
                    for cw in cw_ld:
                        k = (cw.get("color_name", "").lower(), cw.get("pantone_code", "").lower())
                        if k not in existing_names:
                            db.add(ColorwayApproval(style_id=st.id, checkpoint_id=cp.id, color_name=cw.get("color_name", ""), pantone_code=cw.get("pantone_code", ""), notes=cw.get("notes", ""), round_number=1, status="pending"))
                if cp.stage_key == "strike_off" and cw_so:
                    existing_names = {(c.color_name.lower(), c.pantone_code.lower()) for c in cp.colorways}
                    for cw in cw_so:
                        k = (cw.get("color_name", "").lower(), cw.get("pantone_code", "").lower())
                        if k not in existing_names:
                            db.add(ColorwayApproval(style_id=st.id, checkpoint_id=cp.id, color_name=cw.get("color_name", ""), pantone_code=cw.get("pantone_code", ""), notes=cw.get("notes", ""), round_number=1, status="pending"))
            notify_buyer_input_received(db, st, "Artwork", f"Auto-linked {fname} ({len(art_specs)} combos)")

        db.commit()
        db.refresh(existing)
        return existing, None

    # Strip binary embedded images before any JSON serialization (covers both revision & new PO branches!)
    extracted_for_json = dict(extracted)
    if extracted_for_json.get("styles"):
        extracted_for_json["styles"] = [
            {k: v for k, v in s.items() if k != "embedded_image_bytes"}
            for s in extracted_for_json["styles"]
        ]

    # If an unapproved pending Tech Pack or Excel Tracker is re-uploaded and now extracts MORE styles
    # (e.g. 2-Pack split 1 -> 2, or multi-tab Excel 2 -> 12), replace the unapproved pending draft cleanly!
    if (
        existing
        and existing.status == "pending_verification"
        and extracted.get("document_type") in ("tech_pack", "tracker_sheet")
        and len(extracted.get("styles") or []) > len([s for s in existing.styles if s.deleted_at is None])
    ):
        db.delete(existing)
        db.flush()
        existing = None

    if existing:
        old_raw = json.loads(existing.raw_extracted_json or "{}")
        diffs = compute_revision_diff(old_raw, extracted_for_json)
        old_rev = existing.revision_number or "00"
        new_rev = extracted.get("revision_number") or (f"{int(old_rev) + 1:02d}" if old_rev.isdigit() else f"{old_rev}R")
        if new_rev == old_rev:
            new_rev = f"{int(old_rev) + 1:02d}" if old_rev.isdigit() else f"{old_rev}R"

        rev = PORevision(
            po_id=existing.id,
            from_revision=old_rev,
            to_revision=new_rev,
            diffs_json=json.dumps(diffs),
            source_filename=extracted.get("source_filename", ""),
        )
        db.add(rev)

        existing.revision_number = new_rev
        existing.po_number = extracted.get("po_number") or existing.po_number
        existing.earliest_shipment_date = extracted.get("earliest_shipment_date") or existing.earliest_shipment_date
        existing.latest_shipment_date = extracted.get("latest_shipment_date") or existing.latest_shipment_date
        existing.total_pieces = int(extracted.get("total_pieces") or existing.total_pieces or 0)
        existing.total_value = float(extracted.get("total_value") or existing.total_value or 0.0)
        existing.currency = extracted.get("currency") or existing.currency
        existing.fabric_description = extracted.get("fabric_description") or existing.fabric_description
        if extracted.get("colors"):
            existing.colors_json = json.dumps(extracted["colors"])
        if extracted.get("sizes"):
            existing.sizes_json = json.dumps(extracted["sizes"])
        existing.stored_pdf_path = stored_pdf_path
        existing.raw_extracted_json = json.dumps(extracted_for_json)

        # FIX #1: Cascade revision updates to child Styles!
        parsed_styles = extracted.get("styles") or []
        if len(existing.styles) == 1 and not parsed_styles:
            st = existing.styles[0]
            st.total_pieces = existing.total_pieces
            st.total_value = existing.total_value
            st.shipment_date = existing.earliest_shipment_date or st.shipment_date
            st.fabric_description = existing.fabric_description or st.fabric_description
            if extracted.get("colors"):
                st.colors_json = json.dumps(extracted["colors"])
            if extracted.get("sizes"):
                st.sizes_json = json.dumps(extracted["sizes"])
        elif parsed_styles:
            by_code = {s.style_code: s for s in existing.styles}
            for ps in parsed_styles:
                match_st = by_code.get(ps.get("style_code"))
                if match_st:
                    if ps.get("total_pieces"):
                        match_st.total_pieces = int(ps["total_pieces"])
                    if ps.get("total_value"):
                        match_st.total_value = float(ps["total_value"])
                    if ps.get("shipment_date") or existing.earliest_shipment_date:
                        match_st.shipment_date = ps.get("shipment_date") or existing.earliest_shipment_date
                    if ps.get("fabric_description"):
                        match_st.fabric_description = ps["fabric_description"]
        else:
            # Multi-style PO revised without per-style split -> at least sync earliest shipment date if pulled earlier
            for st in existing.styles:
                if existing.earliest_shipment_date:
                    st.shipment_date = existing.earliest_shipment_date

        # FIX #2: Refresh SubPurchaseOrders cleanly when revised sub-POs are provided
        if extracted.get("sub_pos"):
            for old_sp in list(existing.sub_pos):
                db.delete(old_sp)
            db.flush()
            for sp in extracted["sub_pos"]:
                db.add(
                    SubPurchaseOrder(
                        po_id=existing.id,
                        sub_po_number=sp.get("sub_po_number", existing.po_number),
                        destination=sp.get("destination", ""),
                        shipment_date=sp.get("shipment_date"),
                        incoterms=sp.get("incoterms", ""),
                        forwarder=sp.get("forwarder", ""),
                        article_no=sp.get("article_no", ""),
                        cartons=int(sp.get("cartons") or 0),
                        pcs_per_carton=int(sp.get("pcs_per_carton") or 0),
                        total_pieces=int(sp.get("total_pieces") or 0),
                        gross_value=float(sp.get("gross_value") or 0.0),
                        net_value=float(sp.get("net_value") or 0.0),
                        unit_price=float(sp.get("unit_price") or 0.0),
                        size_breakup_json=json.dumps(sp.get("size_breakup") or {}),
                        notes=sp.get("notes", ""),
                    )
                )

        db.flush()

        # Notify EVERY affected style merchandiser + manager + owner (not just PO header owner!)
        diff_summary = "; ".join(f"{d['label']}: {d['old_value']} -> {d['new_value']}" for d in diffs[:4]) or "Updated order details"
        recipient_ids_set = {existing.assigned_merchandiser_id, existing.assigned_manager_id}
        for st in existing.styles:
            recipient_ids_set.add(st.assigned_merchandiser_id)
            recipient_ids_set.add(st.assigned_manager_id)
        recipients = []
        seen = set()
        for uid in recipient_ids_set:
            eff_u, _ = resolve_effective_assignee(db, uid)
            if eff_u and eff_u.id not in seen:
                seen.add(eff_u.id)
                recipients.append(eff_u)
        owner = get_owner(db)
        if owner and owner.id not in seen:
            recipients.append(owner)

        for rec in recipients:
            record_notification(
                db,
                recipient=rec,
                channel="whatsapp" if rec.role != "owner" else "app_push",
                escalation_level=99,
                event_type="revision_diff_alert",
                title=f"PO Revision {old_rev} → {new_rev} · {existing.buyer_name} (PO {existing.po_number})",
                message_body=(
                    f"Buyer issued Revision {new_rev} for {existing.buyer_name} — {existing.style_name} (PO {existing.po_number}). "
                    f"Changes: {diff_summary}. Please review and confirm acknowledgement in Wintrack."
                ),
                po_id=existing.id,
            )
        db.commit()
        db.refresh(existing)
        return existing, rev

    po = PurchaseOrder(
        buyer_name=extracted.get("buyer_name", "Unknown Buyer"),
        brand_name=extracted.get("brand_name", ""),
        po_number=extracted.get("po_number", "PO-UNKNOWN"),
        revision_number=extracted.get("revision_number", "00"),
        status=status,
        document_type=extracted.get("document_type", "commercial_po"),
        is_rfq=bool(extracted.get("is_rfq", False)),
        order_phase=extracted.get("order_phase", ""),
        order_date=extracted.get("order_date"),
        earliest_shipment_date=extracted.get("earliest_shipment_date"),
        latest_shipment_date=extracted.get("latest_shipment_date"),
        currency=extracted.get("currency", "USD"),
        payment_terms=extracted.get("payment_terms", ""),
        agent_name=extracted.get("agent_name", ""),
        port_of_loading=extracted.get("port_of_loading", ""),
        forwarder=extracted.get("forwarder", ""),
        style_code=extracted.get("style_code", ""),
        style_name=extracted.get("style_name", ""),
        season=extracted.get("season", ""),
        hs_code=extracted.get("hs_code", ""),
        fabric_description=extracted.get("fabric_description", ""),
        colors_json=json.dumps(extracted.get("colors") or []),
        sizes_json=json.dumps(extracted.get("sizes") or []),
        total_pieces=int(extracted.get("total_pieces") or 0),
        total_value=float(extracted.get("total_value") or 0.0),
        complexity_weight=_estimate_complexity(extracted),
        testing_requirements=extracted.get("testing_requirements", ""),
        packing_and_label_notes=extracted.get("packing_and_label_notes", ""),
        size_spec_chart_json=json.dumps(extracted.get("size_spec_chart") or []),
        penalty_warnings_json=json.dumps(extracted.get("penalty_warnings") or []),
        pdf_repair_json=json.dumps(extracted.get("pdf_repair") or {}),
        is_scanned_pdf=bool(extracted.get("is_scanned_pdf", False)),
        needs_ocr=bool(extracted.get("needs_ocr", False)),
        math_checks_json=json.dumps(extracted.get("math_checks") or []),
        all_math_passed=bool(extracted.get("all_math_passed", True)),
        extraction_engine=extracted.get("extraction_engine", ""),
        confidence=float(extracted.get("confidence", 0.95)),
        source_filename=extracted.get("source_filename", ""),
        stored_pdf_path=stored_pdf_path,
        email_subject=email_subject,
        email_body_excerpt=email_body[:600],
        raw_extracted_json=json.dumps(extracted_for_json),
        assigned_manager_id=assigned_manager_id,
        assigned_merchandiser_id=assigned_merchandiser_id,
    )
    db.add(po)
    db.flush()

    for sp in extracted.get("sub_pos") or []:
        db.add(
            SubPurchaseOrder(
                po_id=po.id,
                sub_po_number=sp.get("sub_po_number", po.po_number),
                destination=sp.get("destination", ""),
                shipment_date=sp.get("shipment_date"),
                incoterms=sp.get("incoterms", ""),
                forwarder=sp.get("forwarder", ""),
                article_no=sp.get("article_no", ""),
                cartons=int(sp.get("cartons") or 0),
                pcs_per_carton=int(sp.get("pcs_per_carton") or 0),
                total_pieces=int(sp.get("total_pieces") or 0),
                gross_value=float(sp.get("gross_value") or 0.0),
                net_value=float(sp.get("net_value") or 0.0),
                unit_price=float(sp.get("unit_price") or 0.0),
                size_breakup_json=json.dumps(sp.get("size_breakup") or {}),
                notes=sp.get("notes", ""),
            )
        )

    triggered_map = {t["key"]: t.get("reason", "") for t in (extracted.get("triggered_optional_checkpoints") or [])}
    raw_deadlines = extracted.get("sample_deadlines") or {}
    sample_deadlines = (
        raw_deadlines
        if import_dates
        else {"po_received": raw_deadlines.get("po_received")}
    )

    # Automatically create N distinct Style records when multi-style POs are parsed!
    parsed_styles = extracted.get("styles") or []
    style_defs = extra_styles or (
        parsed_styles
        if len(parsed_styles) >= 1
        else [
            {
                "style_code": po.style_code,
                "style_name": po.style_name,
                "fabric_description": po.fabric_description,
                "colors": extracted.get("colors") or [],
                "sizes": extracted.get("sizes") or [],
                "total_pieces": po.total_pieces,
                "total_value": po.total_value,
                "shipment_date": po.earliest_shipment_date,
                "assigned_manager_id": assigned_manager_id,
                "assigned_merchandiser_id": assigned_merchandiser_id,
            }
        ]
    )

    # Open multi-style PDF ONCE instead of reopening N times (crucial for 19-style WavePLM bundles on 512MB RAM!)
    shared_pdf_doc: Optional[fitz.Document] = None
    if clean_pdf_bytes and clean_pdf_bytes[:5] == b"%PDF-":
        try:
            shared_pdf_doc = fitz.open(stream=clean_pdf_bytes, filetype="pdf")
        except Exception:
            shared_pdf_doc = None

    try:
        for sdef in style_defs:
            page_idx = int(sdef.get("start_page") or 0)
            emb_img = sdef.get("embedded_image_bytes")
            if emb_img:
                _, thumb = save_checkpoint_photo(emb_img, f"xls_garment_{uuid.uuid4().hex[:8]}.png", "image/png")
            else:
                thumb = (
                    extract_thumbnail_from_pdf(
                        clean_pdf_bytes,
                        sdef["style_name"],
                        po.buyer_name,
                        page_index=page_idx,
                        doc=shared_pdf_doc,
                    )
                    if (shared_pdf_doc is not None or clean_pdf_bytes)
                    else generate_style_thumbnail_png(sdef["style_name"], po.buyer_name, sdef.get("garment_category", ""))
                )
            unit_fob = float(sdef.get("fob_price") or 0.0)
            if not unit_fob and int(sdef.get("total_pieces") or 0) > 0:
                unit_fob = round(float(sdef.get("total_value") or 0.0) / max(int(sdef.get("total_pieces") or 1), 1), 2)
            st_spec_status = sdef.get("spec_status") or ("rfq" if bool(sdef.get("is_rfq", po.is_rfq)) else "complete")
            style = Style(
                po_id=po.id,
                style_code=sdef.get("style_code", po.style_code),
                style_name=sdef.get("style_name", po.style_name),
                garment_category=sdef.get("garment_category", ""),
                season=sdef.get("season") or po.season or "",
                pdm_number=sdef.get("pdm_number") or sdef.get("style_code", po.style_code),
                department=sdef.get("department") or "",
                wgr=sdef.get("wgr") or "",
                licensor=sdef.get("licensor") or "",
                license_name=sdef.get("license_name") or "",
                fob_price=unit_fob,
                document_type=sdef.get("document_type") or po.document_type,
                is_rfq=bool(sdef.get("is_rfq", po.is_rfq)),
                spec_status=st_spec_status,
                sample_size=sdef.get("sample_size") or "",
                photo_size=sdef.get("photo_size") or "",
                components_json=json.dumps(sdef.get("components") or []),
                trims_bom_json=json.dumps(sdef.get("trims_bom") or []),
                compliance_checklist_json=json.dumps(sdef.get("compliance_checklist") or []),
                artwork_specs_json=json.dumps(sdef.get("artwork_specs") or []),
                revision_comments_json=json.dumps(sdef.get("revision_comments") or []),
                size_spec_chart_json=json.dumps(sdef.get("size_spec_chart") or []),
                packaging_notes=sdef.get("packaging_notes") or "",
                shared_fabric_ref=sdef.get("shared_fabric_ref") or "",
                requested_shipment_window=sdef.get("requested_shipment_window") or "",
                requested_extension_days=sdef.get("requested_extension_days"),
                factory_schedule_json=json.dumps((sdef.get("factory_schedule") or {}) if import_dates else {}),
                inputs_readiness_json=json.dumps(default_inputs_readiness(sdef.get("inputs_readiness"))),
                fabric_description=sdef.get("fabric_description") or po.fabric_description,
                colors_json=json.dumps(sdef.get("colors") or extracted.get("colors") or []),
                sizes_json=json.dumps(sdef.get("sizes") or extracted.get("sizes") or []),
                total_pieces=int(sdef.get("total_pieces") or 0),
                total_value=float(sdef.get("total_value") or 0.0),
                shipment_date=sdef.get("shipment_date") or po.earliest_shipment_date,
                status=status,
                pinned=bool(sdef.get("pinned", False)),
                thumbnail_url=thumb,
                assigned_manager_id=sdef.get("assigned_manager_id", assigned_manager_id),
                assigned_merchandiser_id=sdef.get("assigned_merchandiser_id", assigned_merchandiser_id),
                complexity_weight=po.complexity_weight,
            )
            db.add(style)
            db.flush()
            # Per-style triggered checkpoints take precedence over PO-wide triggers when present!
            st_triggered = (
                {t["key"]: t.get("reason", "") for t in sdef["triggered_optional_checkpoints"]}
                if "triggered_optional_checkpoints" in sdef
                else triggered_map
            )
            raw_ov = sdef.get("checkpoint_overrides") or {}
            if import_dates:
                eff_overrides = raw_ov
            else:
                # Preserve only N/A / Awaiting Details flags when user opts NOT to import sheet dates!
                eff_overrides = {
                    k: {"status": v.get("status"), "remarks": v.get("remarks", "")}
                    for k, v in raw_ov.items()
                    if isinstance(v, dict) and v.get("status") in ("not_applicable", "awaiting_details")
                }
            create_checkpoints_for_style(
                db,
                po,
                style,
                sample_deadlines,
                st_triggered,
                auto_na_keys=sdef.get("auto_na_checkpoints") or extracted.get("auto_na_checkpoints") or [],
                spec_status=st_spec_status,
                colorways_lab_dip=sdef.get("colorways_lab_dip"),
                colorways_strike_off=sdef.get("colorways_strike_off"),
                checkpoint_overrides=eff_overrides,
            )
    finally:
        if shared_pdf_doc is not None:
            shared_pdf_doc.close()
        release_pdf_memory()

    db.commit()
    db.refresh(po)
    return po, None
