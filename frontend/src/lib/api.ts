import type {
  AnalyticsData,
  AppSettingsData,
  AuthUser,
  BuyerDossierData,
  CalendarFeedData,
  CeoQuickTaskItem,
  CheckpointCommentItem,
  CheckpointItem,
  ColorwayItem,
  CommsBootstrapData,
  CommsCallItem,
  CommsChannel,
  CommsMessage,
  CourierDispatchMatch,
  EntityNoteItem,
  EntityNotesBundle,
  JarvisMeetingItem,
  JarvisMemoryItem,
  JarvisMessageItem,
  JarvisRadarData,
  JarvisSessionSummary,
  MerchandiserHandoverItem,
  NotificationLogItem,
  OrderBookRow,
  PersonPerformanceData,
  PurchaseOrderItem,
  StaffWorkspaceData,
  StyleItem,
  UserItem,
  VendorDetailData,
  VendorItem,
  WaitingExternalItem,
} from "./types";

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";

const TOKEN_KEY = "wintrack_auth_token_v3";

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function mediaUrl(path: string): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${API_BASE}${path}`;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const method = (init?.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };

  const maxAttempts = method === "GET" ? 2 : 1;
  let res: Response | null = null;
  let lastNetworkErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(`${API_BASE}${path}`, { ...init, headers });
      if (method === "GET" && (res.status === 502 || res.status === 503) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      break;
    } catch (err) {
      lastNetworkErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
    }
  }

  if (!res) {
    const rawMsg = lastNetworkErr instanceof Error ? lastNetworkErr.message : String(lastNetworkErr || "Network error");
    const friendly = rawMsg.toLowerCase().includes("failed to fetch") || rawMsg.toLowerCase().includes("network")
      ? "Could not reach the Wiintrack API server — if the cloud backend was waking up or restarting, please wait 15 seconds and try again."
      : rawMsg;
    throw new ApiError(friendly, 0, "NETWORK_UNREACHABLE");
  }

  if (!res.ok) {
    let message = res.status === 502 || res.status === 503
      ? "The Wiintrack API server is warming up or busy — please retry in 15 seconds."
      : `HTTP ${res.status}`;
    let code: string | undefined;
    try {
      const err = await res.json();
      if (err && typeof err.detail === "object" && err.detail !== null) {
        message = err.detail.message || JSON.stringify(err.detail);
        code = err.detail.code;
      } else if (err?.detail) {
        message = String(err.detail);
      }
    } catch {
      // ignore non-JSON proxy error bodies
    }
    if (res.status === 401 && !path.startsWith("/api/auth/login")) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    throw new ApiError(message, res.status, code);
  }
  return res.json();
}

function downloadWithToken(path: string): string {
  const tok = getAuthToken();
  return `${API_BASE}${path}${tok ? `?token=${encodeURIComponent(tok)}` : ""}`;
}

export const api = {
  // Auth & RBAC
  login: (email: string, password: string) =>
    req<{ access_token: string; token_type: string; user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  getMe: () => req<{ user: AuthUser }>("/api/auth/me"),
  getAccountsHint: () =>
    req<{ accounts: Array<{ id: number; name: string; email: string; role: "owner" | "manager" | "merchandiser" }> }>(
      "/api/auth/accounts-hint"
    ),

  // Styles (Paginated!)
  listStyles: (params?: { sort_by?: string; sort_dir?: string; status?: string; q?: string; stage_key?: string; page?: number; page_size?: number }) => {
    const sp = new URLSearchParams();
    if (params?.sort_by) sp.set("sort_by", params.sort_by);
    if (params?.sort_dir) sp.set("sort_dir", params.sort_dir);
    if (params?.status) sp.set("status", params.status);
    if (params?.q) sp.set("q", params.q);
    if (params?.stage_key) sp.set("stage_key", params.stage_key);
    if (params?.page) sp.set("page", String(params.page));
    if (params?.page_size) sp.set("page_size", String(params.page_size));
    return req<{ styles: StyleItem[]; total: number; page: number; page_size: number; total_pages: number }>(
      `/api/styles?${sp.toString()}`
    );
  },
  getStyle: (styleId: number) => req<StyleItem>(`/api/styles/${styleId}`),
  updateStyle: (
    styleId: number,
    payload: {
      pinned?: boolean;
      status?: string;
      assigned_manager_id?: number | null;
      assigned_merchandiser_id?: number | null;
      fabric_description?: string;
      shipment_date?: string;
      wgr?: string;
      packaging_notes?: string;
      shared_fabric_ref?: string;
      requested_shipment_window?: string;
      requested_extension_days?: number | null;
      factory_schedule?: Record<string, string>;
      actor_id?: number;
      note?: string;
    }
  ) => req<StyleItem>(`/api/styles/${styleId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  updateStyleInputs: (styleId: number, inputs_readiness: Record<string, { status: string; note: string }>) =>
    req<StyleItem>(`/api/styles/${styleId}/inputs`, { method: "PATCH", body: JSON.stringify({ inputs_readiness }) }),
  suggestStylePlanDates: (styleId: number) =>
    req<{
      style_id: number;
      order_date: string | null;
      shipment_date: string | null;
      suggested_dates: Record<string, string>;
      note: string;
    }>(`/api/styles/${styleId}/suggest-dates`),
  saveStylePlanDates: (
    styleId: number,
    payload: { dates: Record<string, string | null>; na_stage_keys?: string[]; note?: string }
  ) =>
    req<StyleItem>(`/api/styles/${styleId}/plan-dates`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  uploadStyleThumbnail: (styleId: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ thumbnail_url: string }>(`/api/styles/${styleId}/thumbnail`, { method: "POST", body: fd });
  },
  uploadStyleTechPack: (styleId: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ ok: boolean; tech_pack_filename: string; tech_pack_url: string; extracted: { fabric_description: string; colors: string[]; notes: string } }>(
      `/api/styles/${styleId}/tech-pack`,
      { method: "POST", body: fd }
    );
  },
  bulkStylesAction: (payload: {
    style_ids: number[];
    action: "reassign" | "pin" | "unpin" | "delete";
    assigned_manager_id?: number | null;
    assigned_merchandiser_id?: number | null;
    note?: string;
  }) =>
    req<{ affected: number; action: string }>("/api/styles/bulk-action", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Analytics, Calendar, Staff Workspace & Order Book
  getAnalytics: () => req<AnalyticsData>("/api/dashboard/analytics"),
  getCalendarFeed: (year?: number) => req<CalendarFeedData>(`/api/dashboard/calendar${year ? `?year=${year}` : ""}`),
  getStaffWorkspace: (userId: number) => req<StaffWorkspaceData>(`/api/dashboard/staff/${userId}`),
  getOrderBook: (sortBy = "delivery_date", sortDir = "asc", q = "") => {
    const sp = new URLSearchParams({ sort_by: sortBy, sort_dir: sortDir });
    if (q) sp.set("q", q);
    return req<{
      orders: OrderBookRow[];
      totals: { orders: number; styles: number; pieces: number; by_currency: Record<string, number>; total_inr: number; fx_rates: Record<string, number> };
    }>(`/api/orders/book?${sp.toString()}`);
  },
  getBuyerDossier: (buyerName: string) =>
    req<BuyerDossierData>(`/api/orders/buyer-dossier?buyer_name=${encodeURIComponent(buyerName)}`),

  // New POs, Verification, Encrypted PDF, Excel PO, Soft-Delete & Restore
  listOrders: (status?: string) => req<{ orders: PurchaseOrderItem[] }>(`/api/orders${status ? `?status=${status}` : ""}`),
  uploadPo: (file: File, emailSubject = "", emailBody = "", pdfPassword = "", importDates = true) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("email_subject", emailSubject);
    fd.append("email_body", emailBody);
    fd.append("import_dates", importDates ? "true" : "false");
    if (pdfPassword) fd.append("pdf_password", pdfPassword);
    return req<{ order: PurchaseOrderItem; is_revision: boolean; pdf_repaired: boolean; is_scanned_pdf: boolean; needs_ocr: boolean }>(
      "/api/orders/upload",
      { method: "POST", body: fd }
    );
  },
  verifyPo: (
    poId: number,
    payload: {
      assigned_manager_id?: number | null;
      assigned_merchandiser_id?: number | null;
      style_assignments?: Record<number, { assigned_merchandiser_id?: number | null; assigned_manager_id?: number | null }>;
      fabric_description?: string;
      earliest_shipment_date?: string | null;
      total_pieces?: number;
      total_value?: number;
      currency?: string;
      enabled_checkpoint_keys?: string[];
      checkpoint_target_dates?: Record<string, string | null>;
      preserve_per_style_dates?: boolean;
      clear_imported_dates?: boolean;
      require_dates_mode?: "strict" | "merchandiser_plan_24h" | "legacy";
      verified_by_id?: number;
    }
  ) => req<PurchaseOrderItem>(`/api/orders/${poId}/verify`, { method: "POST", body: JSON.stringify(payload) }),
  suggestPoDates: (poId: number) =>
    req<{
      po_id: number;
      order_date: string | null;
      earliest_shipment_date: string | null;
      suggested_dates: Record<string, string>;
    }>(`/api/orders/${poId}/suggest-dates`, { method: "POST" }),
  linkTechPackToPo: (poId: number, file: File, pdfPassword = "") => {
    const fd = new FormData();
    fd.append("file", file);
    if (pdfPassword) fd.append("pdf_password", pdfPassword);
    return req<{ linked: boolean; styles_updated: number; filename: string; order: PurchaseOrderItem }>(
      `/api/orders/${poId}/link-tech-pack`,
      { method: "POST", body: fd }
    );
  },
  linkCommercialPoToTechPack: (poId: number, file: File, pdfPassword = "") => {
    const fd = new FormData();
    fd.append("file", file);
    if (pdfPassword) fd.append("pdf_password", pdfPassword);
    return req<{ converted: boolean; po_number: string; total_pieces: number; total_value: number; order: PurchaseOrderItem }>(
      `/api/orders/${poId}/link-commercial-po`,
      { method: "POST", body: fd }
    );
  },
  bulkOrdersAction: (payload: {
    po_ids: number[];
    action: "delete" | "archive" | "reassign";
    permanent?: boolean;
    assigned_manager_id?: number | null;
    assigned_merchandiser_id?: number | null;
    note?: string;
  }) =>
    req<{ affected: number; action: string }>("/api/orders/bulk-action", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  splitPoAssignments: (
    poId: number,
    payload: {
      style_assignments: Record<number, { assigned_merchandiser_id?: number | null; assigned_manager_id?: number | null }>;
      note?: string;
    }
  ) =>
    req<{ updated_styles: number; merchandisers_notified: number; order: PurchaseOrderItem }>(
      `/api/orders/${poId}/split-assignments`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  runVisionOcr: (poId: number) =>
    req<{
      enriched: boolean;
      model_used: string;
      pages_analyzed: number[];
      counts: { prints: number; stitch: number; trims: number; compliance: number };
      message: string;
      order: PurchaseOrderItem;
    }>(`/api/orders/${poId}/vision-enrich`, { method: "POST" }),
  deletePo: (poId: number, permanent = false) =>
    req<{ deleted: boolean; permanent?: boolean; po_id: number; can_restore: boolean }>(
      `/api/orders/${poId}${permanent ? "?permanent=true" : ""}`,
      { method: "DELETE" }
    ),
  addCustomPoStage: (
    poId: number,
    payload: {
      stage_label: string;
      after_stage_key: string;
      target_date?: string | null;
      requires_photo?: boolean;
      is_sample_stage?: boolean;
    }
  ) =>
    req<{ stage_key: string; order: PurchaseOrderItem }>(`/api/orders/${poId}/custom-stage`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  removeCustomPoStage: (poId: number, stageKey: string) =>
    req<{ removed: boolean; order: PurchaseOrderItem }>(`/api/orders/${poId}/custom-stage/${encodeURIComponent(stageKey)}`, {
      method: "DELETE",
    }),
  restorePo: (poId: number) => req<{ restored: boolean; po_id: number }>(`/api/orders/${poId}/restore`, { method: "POST" }),
  acknowledgeRevision: (poId: number, revId: number, role: "merchandiser" | "manager") =>
    req<{ acknowledged: boolean }>(`/api/orders/${poId}/revisions/${revId}/acknowledge?role=${role}`, { method: "POST" }),

  // Checkpoints, Multi-Vendor & Per-Colorway Shade Matrix
  updateCheckpoint: (
    cpId: number,
    payload: {
      status?: string;
      target_date?: string | null;
      sent_date?: string | null;
      is_enabled?: boolean;
      vendor_id?: number | null;
      clock_mode?: "internal" | "external";
      external_party?: string;
      courier_awb?: string;
      remarks?: string;
      actor_id?: number;
    }
  ) => req<CheckpointItem>(`/api/checkpoints/${cpId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  uploadCheckpointPhoto: (
    cpId: number,
    file: File,
    opts: {
      caption?: string;
      photo_type?: string;
      courier_awb?: string;
      capture_source?: string;
      uploaded_by_id?: number;
      mark_status?: string;
    }
  ) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("caption", opts.caption || "");
    fd.append("photo_type", opts.photo_type || "dc_photo");
    fd.append("courier_awb", opts.courier_awb || "");
    fd.append("capture_source", opts.capture_source || "live_camera");
    fd.append("uploaded_by_id", String(opts.uploaded_by_id || 0));
    fd.append("mark_status", opts.mark_status || "");
    return req<CheckpointItem>(`/api/checkpoints/${cpId}/photos`, { method: "POST", body: fd });
  },
  attachCheckpointVendor: (cpId: number, payload: { vendor_id: number; process_label: string; dc_number?: string; notes?: string }) =>
    req<CheckpointItem>(`/api/checkpoints/${cpId}/vendors`, { method: "POST", body: JSON.stringify(payload) }),
  removeCheckpointVendor: (cpId: number, cvId: number) =>
    req<{ removed: boolean }>(`/api/checkpoints/${cpId}/vendors/${cvId}`, { method: "DELETE" }),
  addColorway: (cpId: number, payload: { color_name: string; pantone_code?: string; notes?: string }) =>
    req<ColorwayItem>(`/api/checkpoints/${cpId}/colorways`, { method: "POST", body: JSON.stringify(payload) }),
  updateColorway: (colorwayId: number, payload: { status?: "pending" | "submitted" | "approved" | "rejected"; pantone_code?: string; notes?: string }) =>
    req<ColorwayItem>(`/api/checkpoints/colorways/${colorwayId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  submitDelayReason: (cpId: number, payload: { delay_reason_category: string; delay_reason_note: string; revised_eta?: string; actor_id?: number }) =>
    req<CheckpointItem>(`/api/checkpoints/${cpId}/delay-reason`, { method: "POST", body: JSON.stringify(payload) }),
  rejectCheckpoint: (cpId: number, payload: { reason: string; new_target_date?: string; actor_id?: number }) =>
    req<CheckpointItem>(`/api/checkpoints/${cpId}/reject`, { method: "POST", body: JSON.stringify(payload) }),
  listCheckpointComments: (cpId: number) =>
    req<{ comments: CheckpointCommentItem[] }>(`/api/checkpoints/${cpId}/comments`),
  addCheckpointComment: (cpId: number, body: string) =>
    req<CheckpointCommentItem>(`/api/checkpoints/${cpId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),

  // Team & Person Performance
  listTeam: (includeInactive = false) => req<{ users: UserItem[] }>(`/api/team?include_inactive=${includeInactive}`),
  getPersonPerformance: (userId: number) => req<PersonPerformanceData>(`/api/team/${userId}/performance`),
  hireMember: (payload: { name: string; email: string; password?: string; phone: string; whatsapp_number: string; role: string; manager_id?: number | null; platform: string }) =>
    req<UserItem>("/api/team", { method: "POST", body: JSON.stringify(payload) }),
  updateMember: (userId: number, payload: Partial<UserItem>) =>
    req<UserItem>(`/api/team/${userId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  setLeaveCover: (userId: number, payload: { on_leave_until?: string | null; cover_user_id?: number | null }) =>
    req<UserItem>(`/api/team/${userId}/leave-cover`, { method: "POST", body: JSON.stringify(payload) }),

  // Outside Vendors
  listVendors: (category?: string, q?: string, sortBy = "distance", sortDir = "asc") => {
    const sp = new URLSearchParams({ sort_by: sortBy, sort_dir: sortDir });
    if (category && category !== "All") sp.set("category", category);
    if (q) sp.set("q", q);
    return req<{ vendors: VendorItem[] }>(`/api/vendors?${sp.toString()}`);
  },
  createVendor: (payload: {
    name: string;
    category: string;
    contact_person: string;
    phone: string;
    address: string;
    city: string;
    distance_km?: number;
    avg_turnaround_days?: number;
    google_maps_url?: string;
    notes?: string;
  }) => req<VendorItem>("/api/vendors", { method: "POST", body: JSON.stringify(payload) }),
  updateVendor: (vendorId: number, payload: Partial<VendorItem>) =>
    req<VendorItem>(`/api/vendors/${vendorId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  getVendorDetail: (vendorId: number) => req<VendorDetailData>(`/api/vendors/${vendorId}/detail`),

  // Alert History
  listNotifications: (channel?: string, recipientId?: number) => {
    const sp = new URLSearchParams();
    if (channel) sp.set("channel", channel);
    if (recipientId) sp.set("recipient_id", String(recipientId));
    return req<{ logs: NotificationLogItem[] }>(`/api/notifications?${sp.toString()}`);
  },
  askReasonNudge: (cpId: number, ownerId?: number, customMessage = "") =>
    req<{ sent: boolean; recipient: string }>(`/api/notifications/ask-reason/${cpId}`, {
      method: "POST",
      body: JSON.stringify({ owner_id: ownerId, custom_message: customMessage }),
    }),
  acknowledgeNotification: (logId: number) =>
    req<{ acknowledged: boolean }>(`/api/notifications/${logId}/acknowledge`, { method: "POST" }),
  runEscalationSweep: () => req<{ triggered: number; events: unknown[] }>("/api/notifications/run-sweep", { method: "POST" }),

  // Settings & Exports
  getSettings: () => req<AppSettingsData>("/api/settings"),
  updateSettings: (payload: Partial<AppSettingsData>) =>
    req<AppSettingsData>("/api/settings", { method: "PATCH", body: JSON.stringify(payload) }),
  testImap: (payload: { imap_host: string; imap_port: number; email_username: string; email_password: string }) =>
    req<{ connected: boolean; message: string }>("/api/settings/test-imap", { method: "POST", body: JSON.stringify(payload) }),
  testGemini: (payload: { api_key?: string; model?: string }) =>
    req<{ ok: boolean; model: string; reply?: string; message: string }>("/api/settings/test-gemini", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  pollInbox: () => req<{ polled: boolean; message: string }>("/api/settings/poll-inbox", { method: "POST" }),
  syncSheets: () =>
    req<{ excel_synced: boolean; google_sheets_synced: boolean; rows_exported: number; message: string }>("/api/exports/sync-sheets", {
      method: "POST",
    }),
  excelDownloadUrl: () => downloadWithToken("/api/exports/excel"),
  csvDownloadUrl: () => downloadWithToken("/api/exports/csv"),
  poPdfUrl: (poId: number) => downloadWithToken(`/api/orders/${poId}/pdf`),
  poPdfPageUrl: (poId: number, pageNum: number) => downloadWithToken(`/api/orders/${poId}/pdf-page/${pageNum}`),
  alertHistoryCsvUrl: () => downloadWithToken("/api/exports/alert-history.csv"),
  staffScorecardCsvUrl: (userId: number) => downloadWithToken(`/api/exports/staff-report/${userId}.csv`),

  // Jarvis CEO-Only Executive Assistant
  getJarvisRadar: () => req<JarvisRadarData>("/api/jarvis/radar"),
  listJarvisSessions: () => req<{ retention_days?: number; sessions: JarvisSessionSummary[] }>("/api/jarvis/sessions"),
  getJarvisSession: (sessionId: number) =>
    req<{ id: number; title: string; model_used: string; messages: JarvisMessageItem[] }>(`/api/jarvis/sessions/${sessionId}`),
  closeJarvisSession: (sessionId: number) =>
    req<{ id: number; title: string; message_count: number; updated_at: string | null }>(
      `/api/jarvis/sessions/${sessionId}/close`,
      { method: "POST" }
    ),
  deleteJarvisSession: (sessionId: number) => req<{ deleted: boolean; id: number }>(`/api/jarvis/sessions/${sessionId}`, { method: "DELETE" }),
  jarvisChat: (message: string, sessionId?: number | null) =>
    req<{ session_id: number; session_title: string; model_used: string; message: JarvisMessageItem }>("/api/jarvis/chat", {
      method: "POST",
      body: JSON.stringify({ message, session_id: sessionId || null }),
    }),
  executeJarvisAction: (payload: {
    message_id?: number;
    action_id?: string;
    action_type: string;
    payload: Record<string, unknown>;
  }) =>
    req<{
      ok: boolean;
      message: string;
      mode?: string;
      tel_url?: string;
      whatsapp_url?: string;
      phone?: string;
      ics_url?: string;
      google_calendar_url?: string;
      meeting?: JarvisMeetingItem;
    }>("/api/jarvis/actions/execute", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listJarvisVoices: () => req<{ default: string; voices: Array<{ id: string; label: string }> }>("/api/jarvis/voices"),
  jarvisSpeakBlob: async (text: string, voice?: string): Promise<Blob> => {
    const token = getAuthToken();
    const res = await fetch(`${API_BASE}/api/jarvis/speak`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ text, voice: voice || undefined }),
    });
    if (!res.ok) {
      let detail = "Studio Voice unavailable";
      try {
        const j = await res.json();
        if (j?.detail) detail = String(j.detail);
      } catch {
        // ignore
      }
      throw new ApiError(detail, res.status);
    }
    return res.blob();
  },
  jarvisLiveWsUrl: (voice: string, sessionId?: number | null): string => {
    const token = getAuthToken() || "";
    const wsBase = API_BASE.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    const sp = new URLSearchParams({ token, voice });
    if (sessionId) sp.set("session_id", String(sessionId));
    return `${wsBase}/api/jarvis/live?${sp.toString()}`;
  },
  listJarvisMemories: () => req<{ memories: JarvisMemoryItem[] }>("/api/jarvis/memories"),
  createJarvisMemory: (content: string, category = "standing_rule") =>
    req<JarvisMemoryItem>("/api/jarvis/memories", {
      method: "POST",
      body: JSON.stringify({ content, category }),
    }),
  deleteJarvisMemory: (memoryId: number) =>
    req<{ deleted: boolean; id: number }>(`/api/jarvis/memories/${memoryId}`, { method: "DELETE" }),
  listJarvisMeetings: () => req<{ meetings: JarvisMeetingItem[] }>("/api/jarvis/meetings"),
  cancelJarvisMeeting: (meetingId: number) =>
    req<{ cancelled: boolean; id: number }>(`/api/jarvis/meetings/${meetingId}/cancel`, { method: "POST" }),
  meetingIcsUrl: (meetingId: number) => `${API_BASE}/api/jarvis/meetings/${meetingId}/ics`,

  // Staff & Manager Text-Only Wiintrack Assistant (Strictly Role-Scoped, ZERO Voice!)
  getStaffAssistantSummary: () =>
    req<{
      role: string;
      user_name: string;
      assigned_styles: number;
      overdue_steps: number;
      due_soon_steps: number;
      waiting_external: number;
      gemini_ready: boolean;
    }>("/api/assistant/summary"),
  listStaffAssistantSessions: () =>
    req<{ retention_days?: number; sessions: JarvisSessionSummary[] }>("/api/assistant/sessions"),
  getStaffAssistantSession: (sessionId: number) =>
    req<{ id: number; title: string; model_used: string; messages: JarvisMessageItem[] }>(
      `/api/assistant/sessions/${sessionId}`
    ),
  closeStaffAssistantSession: (sessionId: number) =>
    req<{ id: number; title: string; message_count: number; updated_at: string | null }>(
      `/api/assistant/sessions/${sessionId}/close`,
      { method: "POST" }
    ),
  deleteStaffAssistantSession: (sessionId: number) =>
    req<{ deleted: boolean; id: number }>(`/api/assistant/sessions/${sessionId}`, { method: "DELETE" }),
  staffAssistantChat: (message: string, sessionId?: number | null) =>
    req<{
      session_id: number;
      session_title: string;
      model_used: string;
      message: JarvisMessageItem;
    }>("/api/assistant/chat", {
      method: "POST",
      body: JSON.stringify({ message, session_id: sessionId || null }),
    }),

  // Workspace Ops: 4-Level Notes, CEO Quick Tasks, Waiting External, Courier Tracker, Handover Classroom & Production Controls
  getEntityNotes: (scopeType: "brand" | "po" | "style", scopeKey: string, includeInherited = true) =>
    req<EntityNotesBundle>(
      `/api/ops/notes?scope_type=${encodeURIComponent(scopeType)}&scope_key=${encodeURIComponent(scopeKey)}&include_inherited=${includeInherited}`
    ),
  createEntityNote: (payload: {
    scope_type: "brand" | "po" | "style";
    scope_key: string;
    body: string;
    note_kind?: "comment" | "meeting_summary" | "directive";
    title?: string;
    pinned?: boolean;
    meeting_id?: number | null;
  }) => req<EntityNoteItem>("/api/ops/notes", { method: "POST", body: JSON.stringify(payload) }),
  togglePinEntityNote: (noteId: number, pinned: boolean) =>
    req<EntityNoteItem>(`/api/ops/notes/${noteId}/pin`, { method: "PATCH", body: JSON.stringify({ pinned }) }),
  deleteEntityNote: (noteId: number) =>
    req<{ deleted: boolean; id: number }>(`/api/ops/notes/${noteId}`, { method: "DELETE" }),

  listQuickTasks: (assignedToId?: number, includeDone = true) => {
    const sp = new URLSearchParams({ include_done: String(includeDone) });
    if (assignedToId) sp.set("assigned_to_id", String(assignedToId));
    return req<{ tasks: CeoQuickTaskItem[] }>(`/api/ops/tasks?${sp.toString()}`);
  },
  createQuickTask: (payload: {
    assigned_to_id: number;
    title: string;
    instructions?: string;
    due_in_hours?: number;
    priority?: "normal" | "urgent";
    style_id?: number | null;
    po_id?: number | null;
  }) => req<CeoQuickTaskItem>("/api/ops/tasks", { method: "POST", body: JSON.stringify(payload) }),
  updateQuickTask: (taskId: number, payload: { status: "open" | "in_progress" | "done"; completion_note?: string }) =>
    req<CeoQuickTaskItem>(`/api/ops/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  uploadQuickTaskPhoto: (taskId: number, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ completion_photo_url: string }>(`/api/ops/tasks/${taskId}/photo`, { method: "POST", body: fd });
  },

  listWaitingExternal: () =>
    req<{ total: number; critical_count: number; items: WaitingExternalItem[] }>("/api/ops/waiting-external"),
  trackCourier: (q = "") =>
    req<{
      query: string;
      direct_lookup: { awb: string; clean_code: string; carrier: string; tracking_url: string } | null;
      matched_dispatches: CourierDispatchMatch[];
    }>(`/api/ops/track-courier?q=${encodeURIComponent(q)}`),
  logCourierTrackingUpdate: (cpId: number, payload: { courier_awb?: string; tracking_note: string }) =>
    req<{ ok: boolean; checkpoint_id: number; remarks: string }>(`/api/ops/checkpoints/${cpId}/tracking-update`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listHandovers: () => req<{ handovers: MerchandiserHandoverItem[] }>("/api/ops/handovers"),
  createHandover: (payload: {
    from_user_id: number;
    to_user_id: number;
    style_ids?: number[];
    reason?: string;
    custom_steps?: string[];
  }) => req<MerchandiserHandoverItem>("/api/ops/handovers", { method: "POST", body: JSON.stringify(payload) }),
  acknowledgeHandoverStyle: (handoverId: number, styleId: number) =>
    req<MerchandiserHandoverItem>(`/api/ops/handovers/${handoverId}/acknowledge/${styleId}`, { method: "POST" }),

  addVendorCategoryInline: (category: string) =>
    req<{ vendor_categories: string[] }>("/api/ops/vendor-categories", {
      method: "POST",
      body: JSON.stringify({ category }),
    }),
  changeOwnPassword: (currentPassword: string, newPassword: string) =>
    req<{ ok: boolean; message: string }>("/api/ops/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    }),
  resetStaffPassword: (userId: number, newPassword: string) =>
    req<{ ok: boolean; message: string }>(`/api/ops/reset-password/${userId}`, {
      method: "POST",
      body: JSON.stringify({ new_password: newPassword }),
    }),
  clearDemoData: (confirmPhrase: string, keepVendors = false) =>
    req<{ ok: boolean; message: string; cleared: { orders: number; styles: number; vendors: number } }>(
      "/api/ops/clear-demo-data",
      {
        method: "POST",
        body: JSON.stringify({ confirm_phrase: confirmPhrase, keep_vendors: keepVendors }),
      }
    ),

  // Adaptive Wallpaper Upload (Cloudflare R2 / Media)
  uploadWallpaper: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ url: string; filename: string }>("/api/settings/wallpaper", {
      method: "POST",
      body: fd,
    });
  },

  // In-App Team Messaging & Real-Time WebRTC Audio Calls
  commsBootstrap: () => req<CommsBootstrapData>("/api/comms/bootstrap"),
  commsOpenDm: (targetUserId: number, linkedStyleId?: number | null) =>
    req<CommsChannel>("/api/comms/dm", {
      method: "POST",
      body: JSON.stringify({ target_user_id: targetUserId, linked_style_id: linkedStyleId || null }),
    }),
  commsCreateChannel: (name: string, memberIds: number[], linkedStyleId?: number | null) =>
    req<CommsChannel>("/api/comms/channels", {
      method: "POST",
      body: JSON.stringify({ name, member_ids: memberIds, linked_style_id: linkedStyleId || null }),
    }),
  commsListMessages: (channelId: number) =>
    req<{ channel: CommsChannel; messages: CommsMessage[] }>(`/api/comms/channels/${channelId}/messages`),
  commsSendMessage: (
    channelId: number,
    payload: { body: string; linked_style_id?: number | null; linked_checkpoint_id?: number | null }
  ) =>
    req<CommsMessage>(`/api/comms/channels/${channelId}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  commsUploadAttachment: (channelId: number, file: File, caption = "", linkedStyleId?: number | null) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("caption", caption);
    if (linkedStyleId) fd.append("linked_style_id", String(linkedStyleId));
    return req<CommsMessage>(`/api/comms/channels/${channelId}/upload`, {
      method: "POST",
      body: fd,
    });
  },
  commsQuickCheckpoint: (
    channelId: number,
    payload: { checkpoint_id: number; action: "start" | "mark_sent" | "approve" | "log_reason"; note?: string }
  ) =>
    req<{ updated_status: string; message: CommsMessage }>(
      `/api/comms/channels/${channelId}/quick-checkpoint`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  commsSaveCallNote: (callId: number, notes: string, postToChat = true) =>
    req<{ saved: boolean; call_id: number; notes: string; message: CommsMessage | null }>(
      `/api/comms/calls/${callId}/note`,
      { method: "POST", body: JSON.stringify({ notes, post_to_chat: postToChat }) }
    ),
  commsWsUrl: (): string => {
    const token = getAuthToken() || "";
    const wsBase = API_BASE.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    return `${wsBase}/ws/comms?token=${encodeURIComponent(token)}`;
  },
};
