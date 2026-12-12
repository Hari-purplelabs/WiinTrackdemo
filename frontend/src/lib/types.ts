export interface AuthUser {
  id: number;
  name: string;
  email: string;
  phone: string;
  role: "owner" | "manager" | "merchandiser";
  manager_id: number | null;
  platform: string;
  push_permission_status: string;
}

export interface VendorBrief {
  id: number;
  name: string;
  category: string;
  contact_person: string;
  phone: string;
  address: string;
  city: string;
  distance_km?: number;
  avg_turnaround_days?: number;
  google_maps_url: string;
}

export interface VendorItem extends VendorBrief {
  whatsapp_number: string;
  distance_km: number;
  avg_turnaround_days: number;
  past_orders_count: number;
  past_orders: Array<{ buyer: string; po_number: string; style_name: string; date: string }>;
  active_styles: Array<{ style_id: number; buyer_name: string; style_name: string; po_number: string }>;
  notes: string;
  active: boolean;
}

export interface UserItem {
  id: number;
  name: string;
  email: string;
  phone: string;
  whatsapp_number: string;
  role: "owner" | "manager" | "merchandiser";
  manager_id: number | null;
  manager_name: string | null;
  active: boolean;
  platform: string;
  push_permission_status: string;
  battery_saver_warning: boolean;
  last_heartbeat_at: string | null;
  on_leave: boolean;
  on_leave_until: string | null;
  cover_user_id: number | null;
  cover_user_name: string | null;
  active_orders_count: number;
  active_styles_count: number;
  overdue_count: number;
  weighted_load: number;
  on_time_rate_pct: number;
}

export interface TimelineStepMini {
  id: number;
  step_no: number;
  stage_key: string;
  stage_label: string;
  track?: string;
  step_state?: "completed" | "current" | "locked";
  status: string;
  target_date: string | null;
  completed_at?: string | null;
  lag_hours?: number;
  timing_label: string;
  color: "green" | "red" | "orange" | "amber" | "neutral";
  is_current: boolean;
  photo_count: number;
  vendor_name: string | null;
}

export interface ExtraVendorItem {
  id: number;
  vendor_id: number;
  process_label: string;
  dc_number: string;
  notes: string;
  vendor: VendorBrief | null;
}

export interface ColorwayItem {
  id: number;
  color_name: string;
  pantone_code: string;
  round_number: number;
  status: "pending" | "submitted" | "approved" | "rejected";
  notes: string;
  photo_url?: string;
  updated_at?: string | null;
}

export interface CheckpointPhotoItem {
  id: number;
  public_url: string;
  original_filename: string;
  capture_source: string;
  photo_type?: string;
  caption: string;
  courier_awb: string;
  revision_round: number;
  uploaded_by_name: string;
  uploaded_at: string | null;
}

export interface CheckpointHistoryItem {
  id: number;
  action_type: string;
  old_status: string;
  new_status: string;
  revision_round: number;
  note: string;
  actor_name: string;
  cover_for_name: string | null;
  created_at: string | null;
}

export interface CheckpointCommentItem {
  id: number;
  checkpoint_id: number;
  body: string;
  author_id: number;
  author_name: string;
  author_role: "owner" | "manager" | "merchandiser" | string;
  author_role_label: string;
  created_at: string | null;
}

export interface InputReadinessItem {
  status: "recd" | "pending" | "test_copy" | "na" | string;
  note: string;
}

export interface StyleInputsReadiness {
  po: InputReadinessItem;
  pdm: InputReadinessItem;
  artwork: InputReadinessItem;
  layout?: InputReadinessItem;
  main_label: InputReadinessItem;
  trims_details: InputReadinessItem;
}

export interface CheckpointRoundLogItem {
  round: number;
  event: "sent" | "commented" | "rev_sent" | "approved" | string;
  label: string;
  date: string;
  raw_date?: string;
  note?: string;
}

export interface CheckpointItem {
  id: number;
  po_id: number;
  style_id?: number | null;
  stage_key: string;
  stage_label: string;
  sort_order: number;
  track?: string;
  depends_on?: string[];
  is_optional: boolean;
  is_enabled: boolean;
  trigger_reason: string;
  supports_rejection_loop: boolean;
  requires_photo: boolean;
  is_sample_stage?: boolean;
  suggested_vendor_category?: string;
  vendor_id?: number | null;
  vendor?: VendorBrief | null;
  extra_vendors?: ExtraVendorItem[];
  colorways?: ColorwayItem[];
  status: string;
  clock_mode: "internal" | "external";
  external_party: string;
  target_date: string | null;
  sent_at?: string | null;
  missing_date: boolean;
  lag_hours: number;
  timing_label: string;
  timeline_color: "green" | "red" | "orange" | "amber" | "neutral";
  step_state?: "completed" | "current" | "locked";
  locked_reason?: string;
  blocking_stages?: string[];
  is_overdue: boolean;
  is_silent_risk: boolean;
  started_at: string | null;
  completed_at: string | null;
  completed_by_name: string | null;
  revision_round: number;
  round_log?: CheckpointRoundLogItem[];
  courier_awb: string;
  remarks: string;
  delay_reason_category: string;
  delay_reason_note: string;
  revised_eta: string | null;
  owner_asked_reason_at: string | null;
  photo_count: number;
  comment_count?: number;
  photos: CheckpointPhotoItem[];
  history: CheckpointHistoryItem[];
  comments?: CheckpointCommentItem[];
}

export interface StyleItem {
  id: number;
  po_id: number;
  buyer_name: string;
  brand_name: string;
  po_number: string;
  revision_number: string;
  order_date: string | null;
  shipment_date: string | null;
  days_to_ship: number | null;
  currency: string;
  style_code: string;
  style_name: string;
  season?: string;
  pdm_number?: string;
  department?: string;
  wgr?: string;
  licensor?: string;
  license_name?: string;
  fob_price?: number;
  document_type?: string;
  is_rfq?: boolean;
  spec_status?: "complete" | "sketch_only" | "artwork_only" | "rfq" | string;
  sample_size?: string;
  photo_size?: string;
  components?: Array<{
    component_name: string;
    sap_article_no?: string;
    pdm_key?: string;
    tech_code?: string;
    fabric?: string;
    secondary_fabrics?: string[];
    dye_methods?: string[];
    wash?: string;
    prints_and_art?: string[];
    trims_and_labels?: string[];
    color_spec?: string;
    is_aop?: boolean;
  }>;
  trims_bom?: Array<{
    code?: string;
    category?: string;
    description: string;
    position?: string;
    notes?: string;
  }>;
  compliance_checklist?: Array<{
    code?: string;
    title: string;
    detail?: string;
    severity?: string;
  }>;
  artwork_specs?: Array<{
    combo?: string;
    placement?: string;
    body_color?: string;
    body_pantone?: string;
    print_type?: string;
    dimensions?: string;
    placement_measurements?: string;
    artwork_ref?: string;
    page_number?: number;
    source?: string;
    print_colors?: Array<{ color_name: string; pantone_code?: string; role?: string }>;
    embellishment?: string;
    notes?: string;
  }>;
  revision_comments?: string[];
  packaging_notes?: string;
  shared_fabric_ref?: string;
  requested_shipment_window?: string;
  requested_extension_days?: number | null;
  factory_schedule?: Record<string, string>;
  inputs_readiness?: StyleInputsReadiness;
  pending_inputs_count?: number;
  merchandising_handoff_ready?: boolean;
  fabric_description: string;
  colors: string[];
  sizes: string[];
  total_pieces: number;
  total_value: number;
  status: string;
  pinned: boolean;
  thumbnail_url: string;
  tech_pack_filename?: string;
  tech_pack_url?: string;
  tech_pack_notes?: string;
  assigned_manager_id: number | null;
  assigned_manager_name: string | null;
  assigned_merchandiser_id: number | null;
  assigned_merchandiser_name: string | null;
  effective_merchandiser_id: number | null;
  effective_merchandiser_name: string | null;
  effective_merchandiser_phone?: string;
  effective_merchandiser_whatsapp?: string;
  effective_merchandiser_email?: string;
  is_covered_on_leave: boolean;
  progress_percent: number;
  completed_steps: number;
  total_steps: number;
  active_parallel_count?: number;
  current_step_index: number;
  current_step_label: string;
  current_step_id: number | null;
  planning_complete?: boolean;
  needs_planning?: boolean;
  missing_plan_stages?: Array<{ id: number; stage_key: string; stage_label: string; track: string }>;
  schedule_state: "on_time" | "late" | "attention" | "waiting";
  schedule_summary: string;
  max_lag_hours: number;
  overdue_count: number;
  missing_dates_count: number;
  timeline_steps: TimelineStepMini[];
  checkpoints?: CheckpointItem[];
  has_stored_pdf?: boolean;
  source_filename?: string;
  pdf_page_count?: number;
  style_pdf_pages?: number[];
  payment_terms?: string;
  agent_name?: string;
  port_of_loading?: string;
  forwarder?: string;
  hs_code?: string;
  testing_requirements?: string;
  packing_and_label_notes?: string;
  size_spec_chart?: Record<string, string>[];
  penalty_warnings?: { severity: string; title: string; clause: string }[];
  pdf_repair?: { was_repaired?: boolean; actions_taken?: string[] };
  sub_pos?: Array<{
    id: number;
    sub_po_number: string;
    destination: string;
    shipment_date: string | null;
    incoterms: string;
    forwarder: string;
    cartons: number;
    total_pieces: number;
    net_value: number;
    notes: string;
  }>;
  revisions?: Array<{
    id: number;
    from_revision: string;
    to_revision: string;
    diffs: { field: string; label: string; old_value: unknown; new_value: unknown; severity: string }[];
    source_filename: string;
    acknowledged_by_merchandiser: boolean;
    created_at: string | null;
  }>;
}

export interface PurchaseOrderItem {
  id: number;
  buyer_name: string;
  brand_name: string;
  po_number: string;
  revision_number: string;
  status: string;
  document_type?: string;
  is_rfq?: boolean;
  order_phase?: string;
  visual_pages_detected?: Array<{ page_number: number; reason: string }>;
  vision_enrichment_status?: string;
  vision_model_used?: string;
  order_date: string | null;
  earliest_shipment_date: string | null;
  latest_shipment_date: string | null;
  currency: string;
  style_code: string;
  style_name: string;
  styles_count: number;
  style_ids: number[];
  styles_preview?: Array<{
    id: number;
    style_code: string;
    style_name: string;
    pdm_number?: string;
    wgr?: string;
    shipment_date?: string | null;
    packaging_notes?: string;
    shared_fabric_ref?: string;
    requested_shipment_window?: string;
    requested_extension_days?: number | null;
    inputs_readiness?: StyleInputsReadiness;
    factory_schedule?: Record<string, string>;
    stage_dates_preview?: Array<{
      stage_key: string;
      stage_label: string;
      status: string;
      target_date: string | null;
      sent_at?: string | null;
      completed_at?: string | null;
      timing_label?: string;
      round_log?: CheckpointRoundLogItem[];
    }>;
    licensor?: string;
    license_name?: string;
    fob_price?: number;
    thumbnail_url: string;
    fabric_description: string;
    colors?: string[];
    sizes?: string[];
    total_pieces: number;
    total_value: number;
    spec_status: string;
    sample_size: string;
    photo_size?: string;
    status?: string;
    merchandiser_name?: string;
    manager_name?: string;
    components_count: number;
    trims_count: number;
    compliance_count: number;
    artwork_count: number;
    components?: Array<{ name?: string; fabric?: string; gsm?: string; notes?: string }>;
    trims_bom?: Array<{ code?: string; category?: string; description: string; position?: string; notes?: string }>;
    compliance_checklist?: Array<{ code?: string; title: string; detail: string; severity?: string }>;
    artwork_specs?: Array<{
      combo?: string;
      placement?: string;
      body_color?: string;
      body_pantone?: string;
      print_type?: string;
      dimensions?: string;
      placement_measurements?: string;
      artwork_ref?: string;
      page_number?: number;
      source?: string;
      print_colors?: Array<{ color_name: string; pantone_code?: string }>;
      notes?: string;
    }>;
    revision_comments?: string[];
    linked_pages?: number[];
  }>;
  fabric_description: string;
  colors: string[];
  sizes: string[];
  total_pieces: number;
  total_value: number;
  size_spec_chart?: Record<string, string>[];
  is_scanned_pdf?: boolean;
  needs_ocr?: boolean;
  penalty_warnings: { severity: string; title: string; clause: string }[];
  pdf_repair: { was_repaired?: boolean; actions_taken?: string[] };
  math_checks: { name: string; passed: boolean; detail: string }[];
  all_math_passed: boolean;
  extraction_engine: string;
  has_stored_pdf?: boolean;
  vision_specs_preview?: Array<{
    style_id?: number;
    style_code?: string;
    style_name?: string;
    combo?: string;
    placement?: string;
    print_type?: string;
    dimensions?: string;
    placement_measurements?: string;
    artwork_ref?: string;
    page_number?: number;
    print_colors?: Array<{ color_name: string; pantone_code?: string }>;
    notes?: string;
  }>;
  source_filename: string;
  assigned_manager_id: number | null;
  assigned_manager_name: string | null;
  assigned_merchandiser_id: number | null;
  assigned_merchandiser_name: string | null;
  merchandisers_list?: string[];
  verified_by_name?: string | null;
  verified_at?: string | null;
  value_inr?: number;
  payment_terms?: string;
  agent_name?: string;
  port_of_loading?: string;
  forwarder?: string;
  season?: string;
  hs_code?: string;
  testing_requirements?: string;
  packing_and_label_notes?: string;
  email_subject?: string;
  email_body_excerpt?: string;
  revisions?: Array<{
    id: number;
    from_revision: string;
    to_revision: string;
    diffs: { field: string; label: string; old_value: unknown; new_value: unknown; severity: string }[];
    source_filename: string;
    acknowledged_by_merchandiser: boolean;
    acknowledged_by_manager: boolean;
    created_at: string | null;
  }>;
  sub_pos: Array<{
    id: number;
    sub_po_number: string;
    destination: string;
    shipment_date: string | null;
    incoterms?: string;
    forwarder?: string;
    cartons?: number;
    total_pieces: number;
    gross_value?: number;
    net_value: number;
    notes: string;
  }>;
  checkpoints: CheckpointItem[];
}

export interface BuyerDossierData {
  buyer_name: string;
  summary: {
    total_pos: number;
    confirmed_pos: number;
    rfq_pos: number;
    total_styles: number;
    total_pieces: number;
    by_currency: Record<string, number>;
    total_inr: number;
    total_compliance_clauses: number;
    active_merchandisers: string[];
  };
  orders: PurchaseOrderItem[];
}

export interface OrderBookRow {
  id: number;
  buyer_name: string;
  brand_name: string;
  po_number: string;
  status: string;
  document_type?: string;
  is_rfq?: boolean;
  order_phase?: string;
  inward_date: string | null;
  delivery_date: string | null;
  latest_delivery_date: string | null;
  styles_count: number;
  styles: Array<{
    id: number;
    style_code: string;
    style_name: string;
    pieces: number;
    thumbnail_url?: string;
    merchandiser_name?: string;
    spec_status?: string;
    sample_size?: string;
    fabric_description?: string;
    artwork_count?: number;
    trims_count?: number;
    compliance_count?: number;
    status?: string;
  }>;
  sub_pos_count: number;
  total_pieces: number;
  total_value: number;
  currency: string;
  value_inr: number;
  port_of_loading: string;
  payment_terms: string;
  has_stored_pdf?: boolean;
  source_filename?: string;
  manager_name: string;
  merchandiser_name: string;
  merchandisers_list?: string[];
}

export interface SchedulerStatus {
  running: boolean;
  interval_seconds: number;
  ticks_completed: number;
  last_tick_at: string | null;
  last_sweep_triggered: number;
  last_inbox_checked_at: string | null;
  last_morning_brief_date: string | null;
  last_error: string | null;
}

export interface UpcomingDeadlineItem {
  style_id: number;
  checkpoint_id: number;
  buyer_name: string;
  style_name: string;
  stage_label: string;
  target_date: string;
  timing_label: string;
  urgency: "overdue" | "today" | "next_3_days" | "this_week";
  hours_until: number;
  person_name: string;
  vendor_name?: string | null;
  is_late: boolean;
}

export interface AnalyticsData {
  scope?: {
    role: "owner" | "manager" | "merchandiser";
    user_name: string;
    title: string;
    subtitle: string;
  };
  summary: {
    active_styles: number;
    cleared_styles?: number;
    total_orders: number;
    rfq_inquiries_count?: number;
    rfq_pieces?: number;
    pending_pos: number;
    pending_pieces?: number;
    total_pieces: number;
    totals_by_currency: Record<string, number>;
    total_value_inr: number;
    at_risk_by_currency: Record<string, number>;
    at_risk_value_inr: number;
    fx_rates: Record<string, number>;
    on_time_styles: number;
    late_styles: number;
    attention_styles: number;
    waiting_styles: number;
    needs_attention_styles?: number;
    rejected_shades_count?: number;
    missing_dates_styles?: number;
    vendors_count: number;
    monthly_capacity_pcs?: number;
  };
  executive_kpis?: {
    avg_fob_usd: number;
    first_pass_approval_pct: number;
    buyer_aging_48h_count: number;
    at_risk_value_inr: number;
    monthly_capacity_pcs: number;
  };
  capacity_runway?: Array<{
    month_key: string;
    short_label: string;
    label: string;
    booked_pcs: number;
    capacity_pcs: number;
    utilization_pct: number;
    open_pcs: number;
    est_open_revenue_inr: number;
    buyers: string[];
  }>;
  revenue_metrics?: {
    focus_month_label: string;
    this_month_inr: number;
    this_month_pcs: number;
    this_month_by_currency: Record<string, number>;
    this_week_inr: number;
    this_week_pcs: number;
    fy_total_inr: number;
    fy_total_pcs: number;
    fy_by_currency: Record<string, number>;
    mom_growth_pct: number;
    monthly_series: Array<{
      month_key: string;
      label: string;
      pieces: number;
      value_inr: number;
      by_currency: Record<string, number>;
    }>;
    weekly_series: Array<{
      week_key: string;
      label: string;
      pieces: number;
      value_inr: number;
      top_buyer: string;
    }>;
  };
  global_routes?: GlobalRouteItem[];
  schedule_health: { on_time: number; late: number; attention: number; waiting: number };
  upcoming_deadlines?: UpcomingDeadlineItem[];
  stage_bottlenecks?: Array<{ stage_key: string; stage_label: string; active_count: number; late_count: number }>;
  vendor_workload?: Array<{ vendor_id?: number | null; vendor_name: string; active_steps: number; late_steps: number }>;
  by_buyer: Array<{
    buyer_name: string;
    orders: number;
    styles: number;
    pieces: number;
    value_inr: number;
    by_currency: Record<string, number>;
  }>;
  monthly_shipments: Array<{
    month_key: string;
    label: string;
    pieces: number;
    value_inr: number;
    by_currency: Record<string, number>;
  }>;
  team_performance: Array<{
    user_id: number;
    name: string;
    active_styles: number;
    timely_count: number;
    late_past: number;
    overdue_now: number;
    on_time_rate_pct: number;
    push_ok: boolean;
  }>;
  top_delays: Array<{
    style_id: number;
    po_id: number;
    checkpoint_id: number;
    buyer_name: string;
    style_name: string;
    stage_label: string;
    timing_label: string;
    person_name: string;
    value: number;
    currency: string;
  }>;
  push_off_users: Array<{ user_id: number; name: string; role: string; platform: string }>;
  scheduler?: SchedulerStatus;
}

export interface PersonPerformanceData {
  user: {
    id: number;
    name: string;
    email: string;
    phone: string;
    role: string;
    manager_name: string | null;
    platform: string;
    push_permission_status: string;
    on_leave: boolean;
    cover_user_name: string | null;
  };
  summary: {
    orders_count: number;
    active_orders_count: number;
    styles_count: number;
    active_styles_count: number;
    completed_early: number;
    completed_on_time: number;
    timely_actions: number;
    completed_late_past: number;
    currently_overdue: number;
    on_time_rate_pct: number;
  };
  trend: Array<{ month: string; early: number; on_time: number; late: number }>;
  buyers: Array<{
    buyer_name: string;
    styles_count: number;
    total_pieces: number;
    total_value: number;
    currency?: string;
    styles: StyleItem[];
  }>;
  styles: StyleItem[];
  direct_reports: Array<{ id: number; name: string; push_permission_status: string }>;
}

export interface NotificationLogItem {
  id: number;
  po_id: number | null;
  style_id?: number | null;
  style_name?: string | null;
  po_number: string | null;
  buyer_name: string | null;
  checkpoint_id: number | null;
  recipient_id: number;
  recipient_name: string;
  recipient_role: string;
  channel: "app_push" | "whatsapp" | "email" | "voice_call";
  escalation_level: number;
  event_type: string;
  title: string;
  message_body: string;
  delivery_status: string;
  delivery_mode?: string;
  provider_message_id: string;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  acknowledged_at: string | null;
  call_duration_seconds: number | null;
  keypad_confirmed: boolean;
  device_info: string;
}

export interface AppSettingsData {
  company_name: string;
  company_domain: string;
  app_push_hours: number;
  whatsapp_reminder_hours: number;
  overdue_wa_email_hours: number;
  voice_call_hours: number;
  silent_risk_warning_hours: number;
  external_followup_hours: number;
  owner_instant_critical: boolean;
  owner_notify_on_completion: boolean;
  owner_digest_times: string;
  morning_brief_time: string;
  mandatory_photo_checkpoints: boolean;
  live_camera_only: boolean;
  scheduler_enabled?: boolean;
  fx_usd_inr?: number;
  fx_eur_inr?: number;
  fx_gbp_inr?: number;
  custom_checkpoints: Array<{ key: string; label: string; supports_rejection_loop: boolean; requires_photo: boolean; default_enabled: boolean }>;
  vendor_categories: string[];
  integrations: Record<string, unknown>;
  gemini_models?: Array<{ id: string; label: string; description: string }>;
  scheduler?: SchedulerStatus;
}

export interface VendorDetailData {
  vendor: {
    id: number;
    name: string;
    category: string;
    contact_person: string;
    phone: string;
    whatsapp_number: string;
    address: string;
    city: string;
    google_maps_url: string;
    distance_km: number;
    avg_turnaround_days: number;
    past_orders_count: number;
    past_orders: Array<{ po?: string; po_number?: string; buyer?: string; style?: string; style_name?: string; date?: string; result?: string }>;
    notes: string;
  };
  record: {
    on_time_rate_pct: number;
    impression_label: string;
    impression_tone: "good" | "warn" | "risk";
    active_total: number;
    active_on_time: number;
    active_overdue: number;
    completed_milestones_total: number;
    completed_on_time: number;
    completed_late: number;
    live_completed_count: number;
    buyers_served: string[];
  };
  active_jobs: Array<{
    checkpoint_id: number;
    style_id: number;
    buyer_name: string;
    po_number: string;
    style_code: string;
    style_name: string;
    thumbnail_url: string;
    stage_label: string;
    status: string;
    is_unlocked: boolean;
    target_date: string | null;
    is_overdue: boolean;
    lag_hours: number;
    timing_label: string;
    merchandiser_name: string;
    dc_number: string;
    remarks: string;
  }>;
  completed_history: Array<{
    checkpoint_id: number;
    style_id: number | null;
    can_open_style: boolean;
    buyer_name: string;
    po_number: string;
    style_code: string;
    style_name: string;
    stage_label: string;
    target_date: string | null;
    completed_at: string | null;
    was_late: boolean;
    timing_label: string;
    photo_count: number;
    dc_number: string;
    remarks: string;
  }>;
}

export interface StaffTaskCard {
  style_id: number;
  po_id: number;
  buyer_name: string;
  po_number: string;
  style_name: string;
  thumbnail_url: string;
  total_pieces: number;
  shipment_date: string | null;
  is_covered_on_leave: boolean;
  original_merchandiser_name: string | null;
  step_index: number;
  total_steps: number;
  completed_steps?: number;
  active_steps_count?: number;
  pending_steps_count?: number;
  progress_percent?: number;
  timeline_steps?: TimelineStepMini[];
  checkpoint: CheckpointItem;
}

export interface StaffPlanningTask {
  style_id: number;
  po_id: number;
  buyer_name: string;
  po_number: string;
  style_name: string;
  thumbnail_url: string;
  total_pieces: number;
  shipment_date: string | null;
  is_covered_on_leave: boolean;
  original_merchandiser_name: string | null;
  missing_count: number;
  total_steps: number;
  completed_steps?: number;
  active_steps_count?: number;
  pending_steps_count?: number;
  progress_percent?: number;
  timeline_steps?: TimelineStepMini[];
}

export interface StaffBuyerPoStyle {
  id: number;
  po_id: number;
  style_code: string;
  style_name: string;
  thumbnail_url: string;
  fabric_description: string;
  sample_size: string;
  spec_status: string;
  total_pieces: number;
  shipment_date: string | null;
  schedule_state: "on_time" | "late" | "attention" | "waiting";
  schedule_summary: string;
  completed_steps: number;
  active_steps_count: number;
  pending_steps_count: number;
  total_steps: number;
  progress_percent: number;
  timeline_steps: TimelineStepMini[];
  components: Array<{ name?: string; fabric?: string; gsm?: string; notes?: string }>;
  trims_bom: Array<{ code?: string; category?: string; description: string; position?: string; notes?: string }>;
  artwork_specs: Array<{
    combo?: string;
    placement?: string;
    body_color?: string;
    body_pantone?: string;
    print_type?: string;
    dimensions?: string;
    placement_measurements?: string;
    artwork_ref?: string;
    page_number?: number;
    source?: string;
    print_colors?: Array<{ color_name: string; pantone_code?: string }>;
    notes?: string;
  }>;
  compliance_checklist: Array<{ code?: string; title: string; detail: string; severity?: string }>;
  size_spec_chart: Record<string, string>[];
  has_stored_pdf: boolean;
  style_pdf_pages: number[];
  pdf_page_count: number;
  is_covered_on_leave: boolean;
  original_merchandiser_name: string | null;
}

export interface StaffBuyerPoGroup {
  po_id: number;
  buyer_name: string;
  brand_name: string;
  po_number: string;
  order_date: string | null;
  shipment_date: string | null;
  currency: string;
  payment_terms: string;
  port_of_loading: string;
  forwarder: string;
  testing_requirements: string;
  packing_and_label_notes: string;
  penalty_warnings: Array<{ severity?: string; title: string; clause: string }>;
  has_stored_pdf: boolean;
  source_filename: string;
  pdf_page_count: number;
  total_pieces: number;
  total_value: number;
  styles: StaffBuyerPoStyle[];
}

export interface StaffWorkspaceData {
  user: {
    id: number;
    name: string;
    role: string;
    email: string;
    phone: string;
    platform: string;
    push_permission_status: string;
    on_time_rate_pct: number;
    completed_early: number;
    completed_on_time: number;
    completed_late_past: number;
  } | null;
  planning_tasks?: StaffPlanningTask[];
  behind_tasks: StaffTaskCard[];
  active_tasks: StaffTaskCard[];
  waiting_tasks: StaffTaskCard[];
  recent_completed: StaffTaskCard[];
  my_styles: StyleItem[];
  my_buyers_pos?: StaffBuyerPoGroup[];
  my_alerts: Array<{
    id: number;
    po_id: number | null;
    style_id?: number | null;
    checkpoint_id: number | null;
    channel: string;
    event_type: string;
    title: string;
    message_body: string;
    delivery_status: string;
    delivery_mode?: string;
    sent_at: string | null;
    acknowledged_at: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// JARVIS CEO-ONLY EXECUTIVE ASSISTANT
// ---------------------------------------------------------------------------

export interface JarvisRadarAlert {
  id: string;
  severity: "critical" | "high" | "medium" | "info";
  category: string;
  title: string;
  detail: string;
  recommendation: string;
  suggested_prompt: string;
  style_id?: number;
}

export interface JarvisShipmentThreat {
  style_id: number;
  buyer_name: string;
  po_number: string;
  style_name: string;
  stage_label: string;
  lag_hours: number;
  lag_human: string;
  days_to_ship: number | null;
  shipment_date: string | null;
  value_inr: number;
  merchandiser: string;
  manager: string;
}

export interface JarvisRadarData {
  risk_count: number;
  total_alerts: number;
  alerts: JarvisRadarAlert[];
  shipment_threats: JarvisShipmentThreat[];
  upcoming_meetings_count: number;
  memories_count: number;
  quick_stats: {
    active_styles: number;
    pending_pos: number;
    total_value_inr_label: string;
    delayed_value_inr_label: string;
    gemini_ready: boolean;
    gemini_model: string;
  };
}

export interface JarvisActionCard {
  id: string;
  type:
    | "initiate_call"
    | "schedule_meeting"
    | "nudge_ask_reason"
    | "add_step_comment"
    | "reassign_style"
    | "pin_style"
    | "run_escalation_sweep"
    | string;
  title: string;
  summary: string;
  status: "pending" | "executed" | "dismissed" | "failed";
  payload: Record<string, unknown>;
  result?: {
    ok?: boolean;
    message?: string;
    mode?: string;
    tel_url?: string;
    whatsapp_url?: string;
    phone?: string;
    ics_url?: string;
    google_calendar_url?: string;
    meeting?: JarvisMeetingItem;
  };
}

export interface JarvisReference {
  kind: "style" | "buyer" | "vendor" | "user" | string;
  id: number | string;
  label: string;
  sub?: string;
}

export interface JarvisMessageItem {
  id: number;
  role: "user" | "assistant";
  content: string;
  proposed_actions: JarvisActionCard[];
  references: JarvisReference[];
  tools_used: string[];
  created_at: string | null;
}

export interface JarvisSessionSummary {
  id: number;
  title: string;
  model_used: string;
  message_count?: number;
  preview?: string;
  created_at?: string | null;
  updated_at: string | null;
}

export interface JarvisMemoryItem {
  id: number;
  category: "preference" | "standing_rule" | "watchlist" | "decision" | string;
  content: string;
  created_at: string | null;
}

export interface JarvisMeetingItem {
  id: number;
  title: string;
  agenda: string;
  scheduled_for: string;
  scheduled_for_ist: string;
  duration_minutes: number;
  location: string;
  attendees: Array<{ id: number; name: string; role: string; email: string; phone: string }>;
  related_style_ids: number[];
  reminder_hours_before: number;
  reminder_sent: boolean;
  status: "scheduled" | "cancelled" | "completed" | string;
  ics_url: string;
  google_calendar_url: string;
  created_at: string | null;
}

// ---------------------------------------------------------------------------
// WORKSPACE OPS: 4-LEVEL NOTES, CEO TASKS, WAITING EXTERNAL, COURIER & HANDOVER
// ---------------------------------------------------------------------------

export interface EntityNoteItem {
  id: number;
  scope_type: "brand" | "po" | "style" | string;
  scope_key: string;
  note_kind: "comment" | "meeting_summary" | "directive" | string;
  title: string;
  body: string;
  pinned: boolean;
  meeting_id: number | null;
  author_id: number;
  author_name: string;
  author_role: string;
  inherited_from: string;
  created_at: string | null;
}

export interface EntityNotesBundle {
  scope_type: string;
  scope_key: string;
  pinned_directives: EntityNoteItem[];
  comments: EntityNoteItem[];
}

export interface CeoQuickTaskItem {
  id: number;
  title: string;
  instructions: string;
  assigned_to_id: number;
  assigned_to_name: string;
  assigned_to_phone: string;
  assigned_by_id: number;
  assigned_by_name: string;
  style_id: number | null;
  style_name: string;
  po_id: number | null;
  due_at: string | null;
  is_overdue: boolean;
  priority: "normal" | "urgent" | string;
  status: "open" | "in_progress" | "done" | string;
  completion_note: string;
  completion_photo_url: string;
  completed_at: string | null;
  created_at: string | null;
}

export interface GlobalRouteItem {
  po_id: number;
  po_number: string;
  buyer_name: string;
  style_name: string;
  styles_count: number;
  total_pieces: number;
  total_value: number;
  currency: string;
  value_inr: number;
  shipment_date: string | null;
  status: string;
  forwarder: string;
  origin_port: string;
  origin_lat: number;
  origin_lon: number;
  dest_country: string;
  dest_port: string;
  dest_lat: number;
  dest_lon: number;
  transit_days: number;
  corridor: string;
  color: string;
}

export interface CalendarMilestoneItem {
  date: string;
  kind: "fit" | "lab" | "fabric" | "ship" | "delay" | string;
  label: string;
  stage_key: string;
  style_id: number | null;
  style_name: string;
}

export interface CalendarOrderEvent {
  po_id: number;
  po_number: string;
  buyer_name: string;
  style_name: string;
  first_style_id: number | null;
  styles_count: number;
  total_pieces: number;
  total_value: number;
  currency: string;
  status: string;
  start_date: string;
  end_date: string;
  health: "green" | "orange" | "red" | "upcoming" | string;
  late_stages: number;
  completed_steps: number;
  total_steps: number;
  progress_pct: number;
  buyer_color: string;
  origin_port: string;
  dest_port: string;
  dest_country: string;
  milestones: CalendarMilestoneItem[];
}

export interface CalendarFeedData {
  today: string;
  year: number;
  orders: CalendarOrderEvent[];
}

// ---------------------------------------------------------------------------
// IN-APP TEAM CHAT & REAL-TIME WEBRTC AUDIO CALLING
// ---------------------------------------------------------------------------

export interface CommsDirectoryUser {
  id: number;
  name: string;
  role: string;
  phone: string;
  email: string;
  online: boolean;
}

export interface CommsChannel {
  id: number;
  kind: "dm" | "group" | "style" | string;
  name: string;
  member_ids: number[];
  peer_user: {
    id: number;
    name: string;
    role: string;
    phone: string;
    online: boolean;
  } | null;
  linked_style_id: number | null;
  unread_count: number;
  last_message: {
    body: string;
    sender_name: string;
    message_type: string;
    created_at: string | null;
  } | null;
  last_message_at: string | null;
}

export interface CommsMessage {
  id: number;
  channel_id: number;
  sender_id: number;
  sender_name: string;
  sender_role: string;
  body: string;
  message_type: "text" | "attachment" | "call_event" | "status_action" | string;
  attachment_url: string;
  attachment_name: string;
  linked_style: {
    id: number;
    style_name: string;
    style_code: string;
    buyer_name: string;
    po_number: string;
  } | null;
  linked_checkpoint: {
    id: number;
    stage_key: string;
    stage_label: string;
    status: string;
    target_date: string | null;
  } | null;
  meta: Record<string, unknown>;
  read_by: number[];
  created_at: string | null;
}

export interface CommsCallItem {
  id: number;
  channel_id: number | null;
  caller_id: number;
  caller_name: string;
  callee_id: number;
  callee_name: string;
  linked_style_id: number | null;
  status: "ringing" | "active" | "ended" | "missed" | "declined" | string;
  duration_sec: number;
  notes: string;
  started_at: string | null;
  ended_at: string | null;
}

export interface CommsBootstrapData {
  me_id: number;
  online_user_ids: number[];
  total_unread: number;
  directory: CommsDirectoryUser[];
  channels: CommsChannel[];
  recent_calls: CommsCallItem[];
}

export interface WaitingExternalItem {
  checkpoint_id: number;
  style_id: number;
  po_id: number;
  buyer_name: string;
  po_number: string;
  style_code: string;
  style_name: string;
  thumbnail_url: string;
  stage_key: string;
  stage_label: string;
  status: string;
  external_party: string;
  merchandiser_id: number | null;
  merchandiser_name: string;
  shipment_date: string | null;
  sent_at: string | null;
  sent_label: string;
  days_waiting: number;
  hours_waiting: number;
  urgency: "critical" | "high" | "normal" | string;
  courier_awb: string;
  carrier: string;
  tracking_url: string;
  whatsapp_draft: string;
  email_subject: string;
  email_body: string;
  mailto_url: string;
  whatsapp_share_url: string;
}

export interface CourierDispatchMatch {
  checkpoint_id: number;
  style_id: number;
  po_id: number;
  buyer_name: string;
  po_number: string;
  style_name: string;
  stage_label: string;
  status: string;
  merchandiser_name: string;
  courier_awb: string;
  carrier: string;
  tracking_url: string;
  sent_at: string | null;
  days_in_transit_or_wait: number;
  external_party: string;
  remarks: string;
}

export interface HandoverStyleBriefing {
  style_id: number;
  po_id: number;
  buyer_name: string;
  po_number: string;
  style_code: string;
  style_name: string;
  thumbnail_url: string;
  total_pieces: number;
  shipment_date: string | null;
  days_to_ship: number | null;
  fabric_description: string;
  pinned_directives: Array<{ scope: string; title: string; body: string; author: string }>;
  penalty_flags: string[];
  completed_count: number;
  total_steps: number;
  completed_steps: Array<{ stage_label: string; proof_url: string; remarks: string }>;
  active_steps: Array<{ checkpoint_id: number; stage_label: string; target_date: string | null; lag_hours: number; lag_human: string; delay_reason: string }>;
  waiting_external: Array<{ stage_label: string; external_party: string; courier_awb: string; tracking_url: string }>;
  rejections: string[];
  vendors: Array<{ id: number; name: string; category: string; contact_person: string; phone: string; stage_label: string }>;
  recent_comments: string[];
  first_24h_checklist: string[];
}

export interface MerchandiserHandoverItem {
  id: number;
  from_user_id: number;
  from_user_name: string;
  to_user_id: number;
  to_user_name: string;
  initiated_by_name: string;
  reason: string;
  status: "in_progress" | "completed" | string;
  total_styles: number;
  acknowledged_count: number;
  acknowledged_style_ids: number[];
  style_ids: number[];
  briefings: HandoverStyleBriefing[];
  completed_at: string | null;
  created_at: string | null;
}

export interface GlobalRouteItem {
  po_id: number;
  po_number: string;
  buyer_name: string;
  style_name: string;
  styles_count: number;
  total_pieces: number;
  total_value: number;
  currency: string;
  value_inr: number;
  shipment_date: string | null;
  status: string;
  forwarder: string;
  origin_port: string;
  origin_lat: number;
  origin_lon: number;
  dest_country: string;
  dest_port: string;
  dest_lat: number;
  dest_lon: number;
  transit_days: number;
  corridor: string;
  color: string;
}

export interface CalendarMilestoneItem {
  date: string;
  kind: "fit" | "lab" | "fabric" | "ship" | "delay" | string;
  label: string;
  stage_key: string;
  style_id: number | null;
  style_name: string;
}

export interface CalendarOrderEvent {
  po_id: number;
  po_number: string;
  buyer_name: string;
  style_name: string;
  first_style_id: number | null;
  styles_count: number;
  total_pieces: number;
  total_value: number;
  currency: string;
  status: string;
  start_date: string;
  end_date: string;
  health: "green" | "orange" | "red" | "upcoming" | string;
  late_stages: number;
  completed_steps: number;
  total_steps: number;
  progress_pct: number;
  buyer_color: string;
  origin_port: string;
  dest_port: string;
  dest_country: string;
  milestones: CalendarMilestoneItem[];
}

export interface CalendarFeedData {
  today: string;
  year: number;
  orders: CalendarOrderEvent[];
}

// ---------------------------------------------------------------------------
// IN-APP TEAM CHAT & REAL-TIME WEBRTC AUDIO CALLING
// ---------------------------------------------------------------------------

export interface CommsDirectoryUser {
  id: number;
  name: string;
  role: string;
  phone: string;
  email: string;
  online: boolean;
}

export interface CommsChannel {
  id: number;
  kind: "dm" | "group" | "style" | string;
  name: string;
  member_ids: number[];
  peer_user: {
    id: number;
    name: string;
    role: string;
    phone: string;
    online: boolean;
  } | null;
  linked_style_id: number | null;
  unread_count: number;
  last_message: {
    body: string;
    sender_name: string;
    message_type: string;
    created_at: string | null;
  } | null;
  last_message_at: string | null;
}

export interface CommsMessage {
  id: number;
  channel_id: number;
  sender_id: number;
  sender_name: string;
  sender_role: string;
  body: string;
  message_type: "text" | "attachment" | "call_event" | "status_action" | string;
  attachment_url: string;
  attachment_name: string;
  linked_style: {
    id: number;
    style_name: string;
    style_code: string;
    buyer_name: string;
    po_number: string;
  } | null;
  linked_checkpoint: {
    id: number;
    stage_key: string;
    stage_label: string;
    status: string;
    target_date: string | null;
  } | null;
  meta: Record<string, unknown>;
  read_by: number[];
  created_at: string | null;
}

export interface CommsCallItem {
  id: number;
  channel_id: number | null;
  caller_id: number;
  caller_name: string;
  callee_id: number;
  callee_name: string;
  linked_style_id: number | null;
  status: "ringing" | "active" | "ended" | "missed" | "declined" | string;
  duration_sec: number;
  notes: string;
  started_at: string | null;
  ended_at: string | null;
}

export interface CommsBootstrapData {
  me_id: number;
  online_user_ids: number[];
  total_unread: number;
  directory: CommsDirectoryUser[];
  channels: CommsChannel[];
  recent_calls: CommsCallItem[];
}
