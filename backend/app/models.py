from __future__ import annotations

from datetime import datetime, timezone
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(120), nullable=False)
    email = Column(String(180), unique=True, nullable=False, index=True)
    password_hash = Column(String(256), default="")
    phone = Column(String(40), default="")
    whatsapp_number = Column(String(40), default="")
    role = Column(String(32), nullable=False, index=True)  # owner | manager | merchandiser
    manager_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    active = Column(Boolean, default=True, nullable=False)

    # Device & Notification Health Watchdog
    platform = Column(String(32), default="android_apk")  # web | ios_pwa | android_apk
    push_permission_status = Column(String(32), default="granted")  # granted | denied | unknown
    battery_saver_warning = Column(Boolean, default=False)
    push_token = Column(Text, default="")
    last_heartbeat_at = Column(DateTime(timezone=True), default=utcnow)

    # Temporary Leave / Cover mode
    on_leave_until = Column(DateTime(timezone=True), nullable=True)
    cover_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)

    # Historical performance seed/aggregate support (JSON monthly trend)
    historical_metrics_json = Column(Text, default="{}")

    created_at = Column(DateTime(timezone=True), default=utcnow)

    manager = relationship("User", remote_side=[id], foreign_keys=[manager_id])
    cover_user = relationship("User", remote_side=[id], foreign_keys=[cover_user_id])


class Vendor(Base):
    """Outside manufacturing/processing partners (Dyeing, Printing, Embroidery, Knitting, Labs, Courier, etc.)."""
    __tablename__ = "vendors"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(180), nullable=False, index=True)
    category = Column(String(80), nullable=False, index=True)
    contact_person = Column(String(120), default="")
    phone = Column(String(40), default="")
    whatsapp_number = Column(String(40), default="")
    address = Column(Text, default="")
    city = Column(String(100), default="Tiruppur, Tamil Nadu")
    google_maps_url = Column(Text, default="")
    distance_km = Column(Float, default=5.0)
    avg_turnaround_days = Column(Float, default=3.0)
    past_orders_count = Column(Integer, default=0)
    past_orders_json = Column(Text, default="[]")
    notes = Column(Text, default="")
    active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    id = Column(Integer, primary_key=True, index=True)
    buyer_name = Column(String(180), nullable=False, index=True)
    brand_name = Column(String(120), default="")
    po_number = Column(String(120), nullable=False, index=True)
    revision_number = Column(String(20), default="00")
    status = Column(String(40), default="pending_verification", index=True)
    # pending_verification | active | cleared_for_mass_prod | archived
    document_type = Column(String(40), default="commercial_po", index=True)
    # commercial_po | confirmed_pdm | rfq_inquiry | tech_pack | artwork_pack
    is_rfq = Column(Boolean, default=False, nullable=False, index=True)
    order_phase = Column(String(80), default="")

    order_date = Column(String(20), nullable=True)
    earliest_shipment_date = Column(String(20), nullable=True, index=True)
    latest_shipment_date = Column(String(20), nullable=True)
    currency = Column(String(12), default="USD")
    payment_terms = Column(Text, default="")
    agent_name = Column(String(180), default="")
    port_of_loading = Column(String(120), default="")
    forwarder = Column(String(120), default="")

    style_code = Column(String(120), default="", index=True)
    style_name = Column(Text, nullable=False)
    season = Column(String(80), default="")
    hs_code = Column(String(60), default="")
    fabric_description = Column(Text, default="")

    colors_json = Column(Text, default="[]")
    sizes_json = Column(Text, default="[]")
    total_pieces = Column(Integer, default=0)
    total_value = Column(Float, default=0.0)
    complexity_weight = Column(Float, default=1.0)

    testing_requirements = Column(Text, default="")
    packing_and_label_notes = Column(Text, default="")
    size_spec_chart_json = Column(Text, default="[]")
    penalty_warnings_json = Column(Text, default="[]")

    pdf_repair_json = Column(Text, default="{}")
    is_scanned_pdf = Column(Boolean, default=False)
    needs_ocr = Column(Boolean, default=False)
    math_checks_json = Column(Text, default="[]")
    all_math_passed = Column(Boolean, default=True)
    extraction_engine = Column(String(80), default="")
    confidence = Column(Float, default=0.95)

    source_filename = Column(Text, default="")
    stored_pdf_path = Column(Text, default="")
    email_subject = Column(Text, default="")
    email_body_excerpt = Column(Text, default="")
    tech_pack_linked = Column(Boolean, default=False)
    tech_pack_filename = Column(Text, default="")
    raw_extracted_json = Column(Text, default="{}")

    assigned_manager_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    assigned_merchandiser_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    verified_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    verified_at = Column(DateTime(timezone=True), nullable=True)

    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    styles = relationship("Style", back_populates="po", cascade="all, delete-orphan")
    sub_pos = relationship("SubPurchaseOrder", back_populates="po", cascade="all, delete-orphan")
    checkpoints = relationship("Checkpoint", back_populates="po", cascade="all, delete-orphan", order_by="Checkpoint.sort_order")
    revisions = relationship("PORevision", back_populates="po", cascade="all, delete-orphan")
    assigned_manager = relationship("User", foreign_keys=[assigned_manager_id])
    assigned_merchandiser = relationship("User", foreign_keys=[assigned_merchandiser_id])


class Style(Base):
    """First-class Style tracked independently inside a Purchase Order (1 PO -> 1..N Styles)."""
    __tablename__ = "styles"

    id = Column(Integer, primary_key=True, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    style_code = Column(String(120), default="", index=True)
    style_name = Column(Text, nullable=False)
    garment_category = Column(String(120), default="")
    season = Column(String(40), default="")
    pdm_number = Column(String(120), default="")
    department = Column(String(60), default="")
    wgr = Column(String(40), default="")
    licensor = Column(String(120), default="")
    license_name = Column(String(120), default="")
    fob_price = Column(Float, default=0.0)
    inputs_readiness_json = Column(Text, default="")
    fabric_description = Column(Text, default="")
    colors_json = Column(Text, default="[]")
    sizes_json = Column(Text, default="[]")
    total_pieces = Column(Integer, default=0)
    total_value = Column(Float, default=0.0)
    shipment_date = Column(String(20), nullable=True, index=True)
    status = Column(String(40), default="active", index=True)  # pending_verification | active | cleared_for_mass_prod
    pinned = Column(Boolean, default=False, nullable=False)
    thumbnail_url = Column(Text, default="")

    # Tech Pack attachment metadata
    tech_pack_filename = Column(Text, default="")
    tech_pack_url = Column(Text, default="")
    tech_pack_notes = Column(Text, default="")

    # Real-world tech pack & multi-component merchandising specs
    document_type = Column(String(40), default="commercial_po")
    is_rfq = Column(Boolean, default=False, nullable=False)
    spec_status = Column(String(40), default="complete")  # complete | sketch_only | artwork_only | rfq
    sample_size = Column(String(80), default="")
    photo_size = Column(String(60), default="")
    components_json = Column(Text, default="[]")
    trims_bom_json = Column(Text, default="[]")
    compliance_checklist_json = Column(Text, default="[]")
    artwork_specs_json = Column(Text, default="[]")
    revision_comments_json = Column(Text, default="[]")
    size_spec_chart_json = Column(Text, default="[]")

    # CEO Master Tracker merchandising & optional post-merchandising schedule fields
    packaging_notes = Column(Text, default="")
    shared_fabric_ref = Column(String(180), default="")
    requested_shipment_window = Column(String(100), default="")
    requested_extension_days = Column(Integer, nullable=True)
    factory_schedule_json = Column(Text, default="{}")

    assigned_manager_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    assigned_merchandiser_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    complexity_weight = Column(Float, default=1.0)

    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    po = relationship("PurchaseOrder", back_populates="styles")
    checkpoints = relationship("Checkpoint", back_populates="style", cascade="all, delete-orphan", order_by="Checkpoint.sort_order")
    colorway_approvals = relationship("ColorwayApproval", back_populates="style", cascade="all, delete-orphan")
    assigned_manager = relationship("User", foreign_keys=[assigned_manager_id])
    assigned_merchandiser = relationship("User", foreign_keys=[assigned_merchandiser_id])


class SubPurchaseOrder(Base):
    __tablename__ = "sub_purchase_orders"

    id = Column(Integer, primary_key=True, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    sub_po_number = Column(String(160), nullable=False)
    destination = Column(String(180), default="")
    shipment_date = Column(String(20), nullable=True)
    incoterms = Column(String(120), default="")
    forwarder = Column(String(120), default="")
    article_no = Column(String(120), default="")
    cartons = Column(Integer, default=0)
    pcs_per_carton = Column(Integer, default=0)
    total_pieces = Column(Integer, default=0)
    gross_value = Column(Float, default=0.0)
    net_value = Column(Float, default=0.0)
    unit_price = Column(Float, default=0.0)
    size_breakup_json = Column(Text, default="{}")
    notes = Column(Text, default="")

    po = relationship("PurchaseOrder", back_populates="sub_pos")


class PORevision(Base):
    __tablename__ = "po_revisions"

    id = Column(Integer, primary_key=True, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    from_revision = Column(String(20), default="00")
    to_revision = Column(String(20), default="01")
    diffs_json = Column(Text, default="[]")
    source_filename = Column(Text, default="")
    acknowledged_by_merchandiser = Column(Boolean, default=False)
    acknowledged_by_manager = Column(Boolean, default=False)
    acknowledged_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    po = relationship("PurchaseOrder", back_populates="revisions")


class Checkpoint(Base):
    __tablename__ = "checkpoints"

    id = Column(Integer, primary_key=True, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    style_id = Column(Integer, ForeignKey("styles.id"), nullable=True, index=True)
    vendor_id = Column(Integer, ForeignKey("vendors.id"), nullable=True, index=True)

    stage_key = Column(String(64), nullable=False, index=True)
    stage_label = Column(String(120), nullable=False)
    sort_order = Column(Integer, default=0)
    track = Column(String(40), default="intake")  # intake | fabric_lab | artwork_trims | sampling | testing_clearance
    depends_on_json = Column(Text, default="[]")  # DAG upstream stage_keys required before this step can complete
    is_optional = Column(Boolean, default=False)
    is_enabled = Column(Boolean, default=True)
    trigger_reason = Column(Text, default="")
    supports_rejection_loop = Column(Boolean, default=False)
    requires_photo = Column(Boolean, default=True)
    is_sample_stage = Column(Boolean, default=False)
    suggested_vendor_category = Column(String(80), default="")

    status = Column(String(32), default="not_started", index=True)
    # not_started | awaiting_details | in_progress | waiting_external | submitted | approved | rejected | not_applicable

    clock_mode = Column(String(24), default="internal")  # internal | external
    external_party = Column(String(120), default="")
    external_wait_since = Column(DateTime(timezone=True), nullable=True)

    target_date = Column(String(32), nullable=True)  # Strictly NULL if not printed in PO
    sent_at = Column(DateTime(timezone=True), nullable=True)  # Date/time sample was dispatched (SENT ON)
    started_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)
    completed_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)

    revision_round = Column(Integer, default=1)
    round_log_json = Column(Text, default="[]")
    courier_awb = Column(String(120), default="")
    remarks = Column(Text, default="")

    delay_reason_category = Column(String(80), default="")
    delay_reason_note = Column(Text, default="")
    revised_eta = Column(String(32), nullable=True)
    delay_reason_submitted_at = Column(DateTime(timezone=True), nullable=True)
    owner_asked_reason_at = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    po = relationship("PurchaseOrder", back_populates="checkpoints")
    style = relationship("Style", back_populates="checkpoints")
    vendor = relationship("Vendor", foreign_keys=[vendor_id])
    extra_vendors = relationship("CheckpointVendor", back_populates="checkpoint", cascade="all, delete-orphan")
    colorways = relationship("ColorwayApproval", back_populates="checkpoint", cascade="all, delete-orphan")
    photos = relationship("CheckpointPhoto", back_populates="checkpoint", cascade="all, delete-orphan")
    history = relationship("CheckpointHistory", back_populates="checkpoint", cascade="all, delete-orphan", order_by="CheckpointHistory.created_at.desc()")
    comments = relationship("CheckpointComment", back_populates="checkpoint", cascade="all, delete-orphan", order_by="CheckpointComment.created_at.asc()")
    completed_by = relationship("User", foreign_keys=[completed_by_id])


class CheckpointVendor(Base):
    """Allows assigning multiple Tiruppur outside vendors (e.g. Print + Embroidery + Washing) to one checkpoint."""
    __tablename__ = "checkpoint_vendors"

    id = Column(Integer, primary_key=True, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=False, index=True)
    vendor_id = Column(Integer, ForeignKey("vendors.id"), nullable=False, index=True)
    process_label = Column(String(120), default="")  # e.g. "3D Chest Embroidery", "Sleeve Screen Print", "Silicon Wash"
    dc_number = Column(String(80), default="")
    notes = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=utcnow)

    checkpoint = relationship("Checkpoint", back_populates="extra_vendors")
    vendor = relationship("Vendor", foreign_keys=[vendor_id])


class ColorwayApproval(Base):
    """Per-colorway shade approval matrix for Lab Dip & Strike-Off (partial approval/rejection without wiping other shades)."""
    __tablename__ = "colorway_approvals"

    id = Column(Integer, primary_key=True, index=True)
    style_id = Column(Integer, ForeignKey("styles.id"), nullable=False, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=False, index=True)
    color_name = Column(String(120), nullable=False)
    pantone_code = Column(String(64), default="")
    round_number = Column(Integer, default=1)
    status = Column(String(32), default="pending")  # pending | submitted | approved | rejected
    notes = Column(Text, default="")
    photo_url = Column(Text, default="")
    updated_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    style = relationship("Style", back_populates="colorway_approvals")
    checkpoint = relationship("Checkpoint", back_populates="colorways")


class CheckpointPhoto(Base):
    __tablename__ = "checkpoint_photos"

    id = Column(Integer, primary_key=True, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=False, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    file_path = Column(Text, nullable=False)
    public_url = Column(Text, nullable=False)
    original_filename = Column(Text, default="")
    mime_type = Column(String(80), default="image/jpeg")
    file_size_bytes = Column(Integer, default=0)
    capture_source = Column(String(32), default="live_camera")
    photo_type = Column(String(48), default="process_photo")  # dc_photo | fabric_photo | process_photo | courier_slip
    caption = Column(Text, default="")
    courier_awb = Column(String(120), default="")
    revision_round = Column(Integer, default=1)
    uploaded_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    uploaded_at = Column(DateTime(timezone=True), default=utcnow)

    checkpoint = relationship("Checkpoint", back_populates="photos")
    uploaded_by = relationship("User", foreign_keys=[uploaded_by_id])


class CheckpointHistory(Base):
    __tablename__ = "checkpoint_history"

    id = Column(Integer, primary_key=True, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=False, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    actor_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    acting_as_cover_for_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    action_type = Column(String(48), nullable=False)
    old_status = Column(String(32), default="")
    new_status = Column(String(32), default="")
    revision_round = Column(Integer, default=1)
    note = Column(Text, default="")
    metadata_json = Column(Text, default="{}")
    created_at = Column(DateTime(timezone=True), default=utcnow)

    checkpoint = relationship("Checkpoint", back_populates="history")
    actor = relationship("User", foreign_keys=[actor_id])
    cover_for = relationship("User", foreign_keys=[acting_as_cover_for_id])


class CheckpointComment(Base):
    """Shared collaborative step comments — freely added & viewed by CEO/Owner, Manager, and Merchandiser."""
    __tablename__ = "checkpoint_comments"

    id = Column(Integer, primary_key=True, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=False, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    author_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    body = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    checkpoint = relationship("Checkpoint", back_populates="comments")
    author = relationship("User", foreign_keys=[author_id])


class NotificationLog(Base):
    __tablename__ = "notification_logs"

    id = Column(Integer, primary_key=True, index=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=True, index=True)
    style_id = Column(Integer, ForeignKey("styles.id"), nullable=True, index=True)
    checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=True, index=True)
    recipient_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    triggered_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)

    channel = Column(String(24), nullable=False, index=True)
    escalation_level = Column(Integer, default=1)
    event_type = Column(String(48), nullable=False)
    title = Column(Text, nullable=False)
    message_body = Column(Text, nullable=False)

    delivery_status = Column(String(40), default="sent", index=True)
    delivery_mode = Column(String(32), default="simulated_no_credentials")  # live | simulated_no_credentials
    provider_message_id = Column(String(180), default="")
    sent_at = Column(DateTime(timezone=True), default=utcnow)
    delivered_at = Column(DateTime(timezone=True), nullable=True)
    read_at = Column(DateTime(timezone=True), nullable=True)
    acknowledged_at = Column(DateTime(timezone=True), nullable=True)
    call_duration_seconds = Column(Integer, nullable=True)
    keypad_confirmed = Column(Boolean, default=False)
    device_info = Column(String(180), default="")

    recipient = relationship("User", foreign_keys=[recipient_id])
    triggered_by = relationship("User", foreign_keys=[triggered_by_id])


class AppSettings(Base):
    __tablename__ = "app_settings"

    id = Column(Integer, primary_key=True, default=1)
    company_name = Column(String(160), default="Wiintrack Exports")
    company_domain = Column(String(160), default="wiintrackexports.com")

    app_push_hours = Column(Float, default=1.0)
    whatsapp_reminder_hours = Column(Float, default=2.0)
    overdue_wa_email_hours = Column(Float, default=6.0)
    voice_call_hours = Column(Float, default=7.0)
    silent_risk_warning_hours = Column(Float, default=24.0)
    external_followup_hours = Column(Float, default=48.0)

    owner_instant_critical = Column(Boolean, default=True)
    owner_notify_on_completion = Column(Boolean, default=True)
    owner_digest_times = Column(String(80), default="08:30,13:00,18:00")
    morning_brief_time = Column(String(16), default="08:30")

    mandatory_photo_checkpoints = Column(Boolean, default=True)
    live_camera_only = Column(Boolean, default=False)
    scheduler_enabled = Column(Boolean, default=True)

    # FX rates for honest multi-currency reporting (INR normalization)
    fx_usd_inr = Column(Float, default=84.5)
    fx_eur_inr = Column(Float, default=91.5)
    fx_gbp_inr = Column(Float, default=107.0)

    custom_checkpoints_json = Column(Text, default="[]")
    vendor_categories_json = Column(
        Text,
        default='["Knitting","Dyeing","Printing","Embroidery","Compacting/Finishing","Washing","Trims & Labels","Testing Labs","Courier"]',
    )
    integrations_json = Column(Text, default="{}")

    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class JarvisSession(Base):
    """CEO-only Jarvis AI executive assistant conversation thread (backed by Gemini Interactions previous_interaction_id)."""
    __tablename__ = "jarvis_sessions"

    id = Column(Integer, primary_key=True, index=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    title = Column(String(200), default="Executive Brief")
    last_interaction_id = Column(String(180), default="")
    model_used = Column(String(80), default="gemini-4-hydrogen")
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    owner = relationship("User", foreign_keys=[owner_id])
    messages = relationship("JarvisMessage", back_populates="session", cascade="all, delete-orphan", order_by="JarvisMessage.created_at.asc()")


class JarvisMessage(Base):
    """Persisted Jarvis conversation turns, clickable entity links & 1-tap executable action cards."""
    __tablename__ = "jarvis_messages"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("jarvis_sessions.id"), nullable=False, index=True)
    role = Column(String(20), nullable=False)  # user | assistant
    content = Column(Text, nullable=False)
    proposed_actions_json = Column(Text, default="[]")
    references_json = Column(Text, default="[]")
    tools_used_json = Column(Text, default="[]")
    created_at = Column(DateTime(timezone=True), default=utcnow)

    session = relationship("JarvisSession", back_populates="messages")


class JarvisMemory(Base):
    """Long-term CEO Executive Memory — standing rules, preferences, watchlists & past directives (never stale live numbers!)."""
    __tablename__ = "jarvis_memories"

    id = Column(Integer, primary_key=True, index=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    category = Column(String(40), default="standing_rule")  # preference | standing_rule | watchlist | decision
    content = Column(Text, nullable=False)
    active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    owner = relationship("User", foreign_keys=[owner_id])


class ScheduledMeeting(Base):
    """CEO review meetings arranged via Jarvis — notifies attendees, generates .ics invites & fires automatic pre-meeting reminders."""
    __tablename__ = "scheduled_meetings"

    id = Column(Integer, primary_key=True, index=True)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    title = Column(String(240), nullable=False)
    agenda = Column(Text, default="")
    scheduled_for = Column(DateTime(timezone=True), nullable=False, index=True)
    duration_minutes = Column(Integer, default=30)
    location = Column(String(200), default="CEO Office / Conference Room")
    attendee_ids_json = Column(Text, default="[]")
    related_style_ids_json = Column(Text, default="[]")
    reminder_hours_before = Column(Float, default=2.0)
    reminder_sent_at = Column(DateTime(timezone=True), nullable=True)
    status = Column(String(32), default="scheduled")  # scheduled | completed | cancelled
    created_at = Column(DateTime(timezone=True), default=utcnow)

    creator = relationship("User", foreign_keys=[created_by_id])


class EntityNote(Base):
    """
    4-level collaborative comments & pinned Meeting Summaries / 'Keep in Mind' directives
    attached at Brand/Buyer, PO, or Style level (Stage-level uses CheckpointComment).
    """
    __tablename__ = "entity_notes"

    id = Column(Integer, primary_key=True, index=True)
    scope_type = Column(String(24), nullable=False, index=True)  # brand | po | style
    scope_key = Column(String(200), nullable=False, index=True)  # buyer_name | str(po_id) | str(style_id)
    note_kind = Column(String(32), default="comment", index=True)  # comment | meeting_summary | directive
    title = Column(Text, default="")
    body = Column(Text, nullable=False)
    pinned = Column(Boolean, default=False, nullable=False, index=True)
    meeting_id = Column(Integer, ForeignKey("scheduled_meetings.id"), nullable=True)
    author_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    author = relationship("User", foreign_keys=[author_id])
    meeting = relationship("ScheduledMeeting", foreign_keys=[meeting_id])


class CeoQuickTask(Base):
    """Ad-hoc CEO/Manager quick task delegated via Jarvis or UI straight onto a merchandiser's My Tasks."""
    __tablename__ = "ceo_quick_tasks"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(Text, nullable=False)
    instructions = Column(Text, default="")
    assigned_to_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    assigned_by_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    style_id = Column(Integer, ForeignKey("styles.id"), nullable=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=True)
    due_at = Column(DateTime(timezone=True), nullable=True, index=True)
    priority = Column(String(24), default="normal")  # normal | urgent
    status = Column(String(24), default="open", index=True)  # open | in_progress | done
    completion_note = Column(Text, default="")
    completion_photo_url = Column(Text, default="")
    completed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    assigned_to = relationship("User", foreign_keys=[assigned_to_id])
    assigned_by = relationship("User", foreign_keys=[assigned_by_id])
    style = relationship("Style", foreign_keys=[style_id])
    po = relationship("PurchaseOrder", foreign_keys=[po_id])


class MerchandiserHandover(Base):
    """
    Emergency or planned merchandiser handover with structured Visual Classroom briefing pack
    and per-style 'Reviewed & Taken Charge' sign-off tracking for incoming replacement staff.
    """
    __tablename__ = "merchandiser_handovers"

    id = Column(Integer, primary_key=True, index=True)
    from_user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    to_user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    initiated_by_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    reason = Column(Text, default="Immediate merchandiser replacement")
    status = Column(String(24), default="in_progress", index=True)  # in_progress | completed
    style_ids_json = Column(Text, default="[]")
    briefing_json = Column(Text, default="[]")
    acknowledged_style_ids_json = Column(Text, default="[]")
    completed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    from_user = relationship("User", foreign_keys=[from_user_id])
    to_user = relationship("User", foreign_keys=[to_user_id])
    initiated_by = relationship("User", foreign_keys=[initiated_by_id])


class ChatChannel(Base):
    """
    In-app team communication channel: Direct Messages (dm), Team Groups (group),
    or Style/PO context threads (style/po) so CEO, managers & merchandisers never switch apps.
    """
    __tablename__ = "chat_channels"

    id = Column(Integer, primary_key=True, index=True)
    kind = Column(String(24), default="dm", nullable=False, index=True)  # dm | group | style
    name = Column(String(160), default="")
    dm_key = Column(String(64), default="", index=True)  # deterministic "minId:maxId" for DMs
    member_ids_json = Column(Text, default="[]")
    linked_style_id = Column(Integer, ForeignKey("styles.id"), nullable=True)
    linked_po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=True)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    last_message_at = Column(DateTime(timezone=True), default=utcnow, index=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    messages = relationship(
        "ChatMessage",
        back_populates="channel",
        cascade="all, delete-orphan",
        order_by="ChatMessage.created_at.asc()",
    )


class ChatMessage(Base):
    """Individual in-app message, proof/attachment share, call log event, or inline status action."""
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(Integer, ForeignKey("chat_channels.id"), nullable=False, index=True)
    sender_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    body = Column(Text, default="")
    message_type = Column(String(24), default="text")  # text | attachment | call_event | status_action
    attachment_url = Column(Text, default="")
    attachment_name = Column(String(220), default="")
    linked_style_id = Column(Integer, ForeignKey("styles.id"), nullable=True)
    linked_checkpoint_id = Column(Integer, ForeignKey("checkpoints.id"), nullable=True)
    meta_json = Column(Text, default="{}")
    read_by_json = Column(Text, default="[]")
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)

    channel = relationship("ChatChannel", back_populates="messages")
    sender = relationship("User", foreign_keys=[sender_id])


class CallSession(Base):
    """Persisted in-app WebRTC voice call log between Wiintrack staff (with linked style & call notes)."""
    __tablename__ = "call_sessions"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(Integer, ForeignKey("chat_channels.id"), nullable=True, index=True)
    caller_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    callee_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    linked_style_id = Column(Integer, ForeignKey("styles.id"), nullable=True)
    status = Column(String(24), default="ringing", index=True)  # ringing | active | ended | missed | declined
    started_at = Column(DateTime(timezone=True), default=utcnow)
    answered_at = Column(DateTime(timezone=True), nullable=True)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    duration_sec = Column(Integer, default=0)
    notes = Column(Text, default="")

    caller = relationship("User", foreign_keys=[caller_id])
    callee = relationship("User", foreign_keys=[callee_id])
