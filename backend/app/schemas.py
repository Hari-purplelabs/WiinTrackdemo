from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class LoginRequest(BaseModel):
    email: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=6)


class UserCreate(BaseModel):
    name: str
    email: str
    password: str = "wintrack2026"
    phone: str = ""
    whatsapp_number: str = ""
    role: str = Field(..., pattern="^(owner|manager|merchandiser)$")
    manager_id: Optional[int] = None
    platform: str = "android_apk"


class UserUpdate(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    whatsapp_number: Optional[str] = None
    role: Optional[str] = None
    manager_id: Optional[int] = None
    active: Optional[bool] = None
    platform: Optional[str] = None
    push_permission_status: Optional[str] = None
    battery_saver_warning: Optional[bool] = None
    password: Optional[str] = None


class LeaveCoverRequest(BaseModel):
    on_leave_until: Optional[str] = None
    cover_user_id: Optional[int] = None


class VendorCreate(BaseModel):
    name: str
    category: str
    contact_person: str = ""
    phone: str = ""
    whatsapp_number: str = ""
    address: str = ""
    city: str = "Tiruppur, Tamil Nadu"
    google_maps_url: str = ""
    distance_km: float = 5.0
    avg_turnaround_days: float = 3.0
    notes: str = ""


class VendorUpdate(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    contact_person: Optional[str] = None
    phone: Optional[str] = None
    whatsapp_number: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    google_maps_url: Optional[str] = None
    distance_km: Optional[float] = None
    avg_turnaround_days: Optional[float] = None
    notes: Optional[str] = None
    active: Optional[bool] = None


class StyleCreate(BaseModel):
    style_code: str
    style_name: str
    garment_category: str = ""
    season: str = ""
    pdm_number: str = ""
    department: str = ""
    wgr: str = ""
    licensor: str = ""
    license_name: str = ""
    fob_price: float = 0.0
    sample_size: str = ""
    photo_size: str = ""
    is_rfq: bool = False
    spec_status: str = "complete"
    inputs_readiness: Optional[Dict[str, Any]] = None
    fabric_description: str = ""
    packaging_notes: str = ""
    shared_fabric_ref: str = ""
    requested_shipment_window: str = ""
    requested_extension_days: Optional[int] = None
    factory_schedule: Optional[Dict[str, str]] = None
    colors: List[str] = Field(default_factory=list)
    sizes: List[str] = Field(default_factory=list)
    total_pieces: int = 0
    total_value: float = 0.0
    shipment_date: Optional[str] = None
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None


class StyleUpdate(BaseModel):
    pinned: Optional[bool] = None
    status: Optional[str] = None
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None
    fabric_description: Optional[str] = None
    shipment_date: Optional[str] = None
    season: Optional[str] = None
    pdm_number: Optional[str] = None
    department: Optional[str] = None
    wgr: Optional[str] = None
    licensor: Optional[str] = None
    license_name: Optional[str] = None
    fob_price: Optional[float] = None
    sample_size: Optional[str] = None
    photo_size: Optional[str] = None
    is_rfq: Optional[bool] = None
    spec_status: Optional[str] = None
    inputs_readiness: Optional[Dict[str, Any]] = None
    packaging_notes: Optional[str] = None
    shared_fabric_ref: Optional[str] = None
    requested_shipment_window: Optional[str] = None
    requested_extension_days: Optional[int] = None
    factory_schedule: Optional[Dict[str, str]] = None
    actor_id: Optional[int] = None
    note: str = ""


class StylePlanDatesRequest(BaseModel):
    dates: Dict[str, Optional[str]] = Field(default_factory=dict)
    na_stage_keys: List[str] = Field(default_factory=list)
    note: str = ""


class StyleAssignmentItem(BaseModel):
    assigned_merchandiser_id: Optional[int] = None
    assigned_manager_id: Optional[int] = None


class VerifyPORequest(BaseModel):
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None
    style_assignments: Dict[int, StyleAssignmentItem] = Field(default_factory=dict)
    fabric_description: Optional[str] = None
    earliest_shipment_date: Optional[str] = None
    total_pieces: Optional[int] = None
    total_value: Optional[float] = None
    currency: Optional[str] = None
    enabled_checkpoint_keys: Optional[List[str]] = None
    checkpoint_target_dates: Dict[str, Optional[str]] = Field(default_factory=dict)
    preserve_per_style_dates: bool = True
    clear_imported_dates: bool = False
    require_dates_mode: str = "strict"  # "strict" | "merchandiser_plan_24h" | "legacy"
    verified_by_id: Optional[int] = None


class BulkPOActionRequest(BaseModel):
    po_ids: List[int] = Field(..., min_length=1)
    action: str = Field(..., pattern="^(delete|archive|reassign)$")
    permanent: bool = True
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None
    note: str = ""


class BulkStyleActionRequest(BaseModel):
    style_ids: List[int] = Field(..., min_length=1)
    action: str = Field(..., pattern="^(reassign|pin|unpin|delete)$")
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None
    note: str = ""


class SplitPOAssignmentsRequest(BaseModel):
    style_assignments: Dict[int, StyleAssignmentItem] = Field(default_factory=dict)
    note: str = ""


class AddCustomStageRequest(BaseModel):
    stage_label: str = Field(..., min_length=2, max_length=100)
    after_stage_key: str = "po_received"
    target_date: Optional[str] = None
    requires_photo: bool = True
    is_sample_stage: bool = False
    supports_rejection_loop: bool = True


class ReassignPORequest(BaseModel):
    assigned_manager_id: Optional[int] = None
    assigned_merchandiser_id: Optional[int] = None
    actor_id: Optional[int] = None
    note: str = ""


class CheckpointUpdateRequest(BaseModel):
    status: Optional[str] = None
    target_date: Optional[str] = None
    sent_date: Optional[str] = None
    is_enabled: Optional[bool] = None
    vendor_id: Optional[int] = None
    clock_mode: Optional[str] = None  # internal | external
    external_party: Optional[str] = None
    courier_awb: Optional[str] = None
    remarks: Optional[str] = None
    actor_id: Optional[int] = None


class CheckpointVendorAttachRequest(BaseModel):
    vendor_id: int
    process_label: str = ""
    dc_number: str = ""
    notes: str = ""


class ColorwayCreateRequest(BaseModel):
    color_name: str
    pantone_code: str = ""
    notes: str = ""


class ColorwayUpdateRequest(BaseModel):
    status: Optional[str] = Field(None, pattern="^(pending|submitted|approved|rejected)$")
    pantone_code: Optional[str] = None
    notes: Optional[str] = None


class DelayReasonRequest(BaseModel):
    delay_reason_category: str
    delay_reason_note: str
    revised_eta: Optional[str] = None
    actor_id: Optional[int] = None


class RejectLoopRequest(BaseModel):
    reason: str
    new_target_date: Optional[str] = None
    actor_id: Optional[int] = None


class CheckpointCommentCreate(BaseModel):
    body: str = Field(..., min_length=1, max_length=2000)


class OwnerAskReasonRequest(BaseModel):
    owner_id: Optional[int] = None
    custom_message: str = ""


class SettingsUpdateRequest(BaseModel):
    company_name: Optional[str] = None
    company_domain: Optional[str] = None
    app_push_hours: Optional[float] = None
    whatsapp_reminder_hours: Optional[float] = None
    overdue_wa_email_hours: Optional[float] = None
    voice_call_hours: Optional[float] = None
    silent_risk_warning_hours: Optional[float] = None
    external_followup_hours: Optional[float] = None
    owner_instant_critical: Optional[bool] = None
    owner_notify_on_completion: Optional[bool] = None
    owner_digest_times: Optional[str] = None
    morning_brief_time: Optional[str] = None
    mandatory_photo_checkpoints: Optional[bool] = None
    live_camera_only: Optional[bool] = None
    scheduler_enabled: Optional[bool] = None
    fx_usd_inr: Optional[float] = None
    fx_eur_inr: Optional[float] = None
    fx_gbp_inr: Optional[float] = None
    custom_checkpoints: Optional[List[Dict[str, Any]]] = None
    vendor_categories: Optional[List[str]] = None
    integrations: Optional[Dict[str, Any]] = None


class ImapTestRequest(BaseModel):
    imap_host: str
    imap_port: int = 993
    email_username: str
    email_password: str


class GeminiTestRequest(BaseModel):
    api_key: Optional[str] = None
    model: Optional[str] = None
