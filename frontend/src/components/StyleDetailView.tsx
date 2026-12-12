"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Edit3,
  ExternalLink,
  Eye,
  Factory,
  FileText,
  FileUp,
  Lock,
  MapPin,
  Maximize2,
  MessageCircle,
  MessageSquare,
  Mic,
  Navigation,
  Package,
  Palette,
  Phone,
  Pin,
  Plus,
  RotateCcw,
  Ruler,
  Send,
  Sparkles,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import type { AppSettingsData, CheckpointItem, ColorwayItem, StyleItem, VendorItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatMoney, formatUnitPrice } from "@/lib/currency";
import { startVoiceDictation } from "@/lib/native";
import { formatProofTypeLabel, getProofTypesForStage } from "@/lib/proofTypes";
import TimelineBar from "@/components/TimelineBar";
import EntityNotesPanel from "@/components/EntityNotesPanel";

interface Props {
  styleId: number;
  actorId: number;
  canManage?: boolean;
  isOwner?: boolean;
  vendors: VendorItem[];
  settings: AppSettingsData | null;
  backLabel?: string;
  onBack: () => void;
  onStartInAppCall?: (userId: number, styleId?: number | null) => void;
  onOpenInAppChat?: (userId: number, styleId?: number | null) => void;
  onRefreshParent: () => void;
}

const DELAY_REASONS = [
  "Yarn Mill Delay",
  "Dyeing Shade Re-dip",
  "Printing / Embroidery Backlog",
  "Testing Lab Queue",
  "Buyer Spec / Artwork Change",
  "Trims & Labels Delay",
  "Internal Backlog",
  "Other",
];

function formatDateNice(iso: string | null): string {
  if (!iso) return "Not set";
  try {
    return new Date(iso.slice(0, 10) + "T00:00:00").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

function formatCommentTime(iso: string | null): string {
  if (!iso) return "";
  try {
    const dt = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`);
    return (
      dt.toLocaleString("en-GB", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }) + " IST"
    );
  } catch {
    return iso;
  }
}

function cleanPhoneDigits(raw?: string): string {
  return (raw || "").replace(/[^0-9]/g, "");
}

function buildCourierTrackUrl(rawAwb?: string | null): { carrier: string; url: string } {
  const s = (rawAwb || "").trim();
  const up = s.toUpperCase();
  const code = encodeURIComponent(s.replace(/^(DHL|FEDEX|BLUEDART|BLUE DART|DTDC|ARAMEX|UPS)[\s:#-]*/i, "") || s);
  if (up.includes("DHL")) return { carrier: "DHL Express", url: `https://www.dhl.com/in-en/home/tracking.html?tracking-id=${code}` };
  if (up.includes("FEDEX") || up.includes("FDX")) return { carrier: "FedEx", url: `https://www.fedex.com/fedextrack/?trknbr=${code}` };
  if (up.includes("BLUE") || up.includes("BD")) return { carrier: "Blue Dart", url: `https://www.bluedart.com/tracking?trackFor=0&trackNo=${code}` };
  if (up.includes("DTDC")) return { carrier: "DTDC", url: `https://www.dtdc.in/tracking.asp?strCnno=${code}` };
  if (up.includes("ARAMEX")) return { carrier: "Aramex", url: `https://www.aramex.com/track/results?ShipmentNumber=${code}` };
  if (up.includes("1Z") || up.includes("UPS")) return { carrier: "UPS", url: `https://www.ups.com/track?tracknum=${code}` };
  return { carrier: "Track Parcel", url: `https://t.17track.net/en#nums=${code}` };
}

export default function StyleDetailView({
  styleId,
  actorId,
  canManage = true,
  isOwner = false,
  vendors,
  settings,
  backLabel = "Back to Styles",
  onBack,
  onStartInAppCall,
  onOpenInAppChat,
  onRefreshParent,
}: Props) {
  const [style, setStyle] = useState<StyleItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [confirmDeletePo, setConfirmDeletePo] = useState(false);
  const [deletingPo, setDeletingPo] = useState(false);
  const [completedSectionOpen, setCompletedSectionOpen] = useState(false);
  const [expandedDoneId, setExpandedDoneId] = useState<number | null>(null);
  const [activePanel, setActivePanel] = useState<{ cpId: number; kind: "photo" | "delay" | "reject" | "note" | "add_vendor" } | null>(null);
  const [showOrderDetails, setShowOrderDetails] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [uploadingTechPack, setUploadingTechPack] = useState(false);

  // Step 0.5 Planned Dates Gate / Batch Date Planner state
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [planDraft, setPlanDraft] = useState<Record<string, string>>({});
  const [planNaKeys, setPlanNaKeys] = useState<string[]>([]);
  const [suggestingPlan, setSuggestingPlan] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);

  // Floating Quick-Contact Message Popover
  const [msgPopoverOpen, setMsgPopoverOpen] = useState(false);
  const [directMsg, setDirectMsg] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);

  // Buyer Input Readiness quick-note editor
  const [editingInputKey, setEditingInputKey] = useState<string | null>(null);
  const [inputNoteDraft, setInputNoteDraft] = useState("");

  // Form states (proofType tracks stage-specific proof selection)
  const [photoType, setPhotoType] = useState("");
  const [photoCaption, setPhotoCaption] = useState("");
  const [photoAwb, setPhotoAwb] = useState("");
  const [delayCat, setDelayCat] = useState(DELAY_REASONS[0]);
  const [delayNote, setDelayNote] = useState("");
  const [delayEta, setDelayEta] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [rejectDate, setRejectDate] = useState("");
  const [remarkText, setRemarkText] = useState("");
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "ta-IN">("en-IN");

  // Extra vendor attach state
  const [extraVendorId, setExtraVendorId] = useState<string>("");
  const [extraProcessLabel, setExtraProcessLabel] = useState("");
  const [extraDcNumber, setExtraDcNumber] = useState("");

  // Add colorway state
  const [newColorName, setNewColorName] = useState("");
  const [newPantone, setNewPantone] = useState("");

  // Open collaborative comments per step (CEO / Manager / Merchandiser)
  const [commentDrafts, setCommentDrafts] = useState<Record<number, string>>({});
  const [postingCommentId, setPostingCommentId] = useState<number | null>(null);
  const [openCommentsIds, setOpenCommentsIds] = useState<Record<number, boolean>>({});
  const [visionScanning, setVisionScanning] = useState(false);

  // Interactive Original Tech Pack / Artwork PDF Page Verification Viewer
  const [pdfViewerPage, setPdfViewerPage] = useState<number | null>(null);

  // Multi-Table Measurement Spec Chart active tab (e.g. K005_T-shirt_Regular vs S003_shorts_Regular)
  const [selectedSpecChart, setSelectedSpecChart] = useState<string>("");

  // Packaging (Wiinvel Notes) / Shipment Extension inline editor
  const [editingMetaOpen, setEditingMetaOpen] = useState(false);
  const [packDraft, setPackDraft] = useState("");
  const [sharedFabDraft, setSharedFabDraft] = useState("");
  const [reqWinDraft, setReqWinDraft] = useState("");
  const [reqDaysDraft, setReqDaysDraft] = useState("");
  const [wgrDraft, setWgrDraft] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  // Optional Collapsible Factory Production Schedule (Cols V–AE from CEO's sheet: Fabric In-House -> PCD -> ETD)
  const [showFactorySchedule, setShowFactorySchedule] = useState(false);
  const [editingFactorySched, setEditingFactorySched] = useState(false);
  const [factorySchedDraft, setFactorySchedDraft] = useState<Record<string, string>>({});
  const [savingFactorySched, setSavingFactorySched] = useState(false);

  const openPdfPage = (pageNum?: number) => {
    if (!style?.has_stored_pdf) return;
    const defaultPage = (style.style_pdf_pages && style.style_pdf_pages[0]) || 1;
    const target = pageNum && pageNum >= 1 ? pageNum : defaultPage;
    setPdfViewerPage(Math.min(target, style.pdf_page_count || target));
  };

  const handleRunVisionOcr = async () => {
    if (!style) return;
    setVisionScanning(true);
    try {
      const res = await api.runVisionOcr(style.po_id);
      flash("ok", res.message);
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setVisionScanning(false);
    }
  };

  const load = async () => {
    setLoadError("");
    try {
      const data = await api.getStyle(styleId);
      setStyle(data);
      setPackDraft(data.packaging_notes || "");
      setSharedFabDraft(data.shared_fabric_ref || "");
      setReqWinDraft(data.requested_shipment_window || "");
      setReqDaysDraft(data.requested_extension_days != null ? String(data.requested_extension_days) : "");
      setWgrDraft(data.wgr || "");
      setFactorySchedDraft(data.factory_schedule || {});
      const chartNames = Array.from(
        new Set((data.size_spec_chart || []).map((r) => String(r.chart_name || "").trim()).filter(Boolean))
      );
      if (chartNames.length > 0) {
        setSelectedSpecChart((prev) => (prev && chartNames.includes(prev) ? prev : chartNames[0]));
      } else {
        setSelectedSpecChart("");
      }
      const initDraft: Record<string, string> = {};
      const initNa: string[] = [];
      for (const c of data.checkpoints || []) {
        if (!c.is_enabled || c.stage_key === "po_received") continue;
        initDraft[c.stage_key] = c.target_date ? c.target_date.slice(0, 10) : "";
        if (c.status === "not_applicable") initNa.push(c.stage_key);
      }
      setPlanDraft(initDraft);
      setPlanNaKeys(initNa);
    } catch (e) {
      setStyle(null);
      setLoadError(
        String(e).replace(/^ApiError:\s*|^Error:\s*/i, "").trim() ||
          "Could not load this style right now."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setStyle(null);
    setLoadError("");
    load();
  }, [styleId]);

  const flash = (kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
    setTimeout(() => setNotice(null), 5000);
  };

  if (loading && !style) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 py-8">
        <div className="wt-card animate-pulse p-6">
          <div className="h-4 w-32 rounded-full bg-[#EAE6DE]" />
          <div className="mt-3 h-7 w-72 rounded-xl bg-[#E6E1D7]" />
          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="h-16 rounded-2xl bg-[#EFECE5]" />
            <div className="h-16 rounded-2xl bg-[#EFECE5]" />
            <div className="h-16 rounded-2xl bg-[#EFECE5]" />
          </div>
          <div className="mt-4 text-xs text-[#8C8880]">Loading style details…</div>
        </div>
      </div>
    );
  }

  if (!style) {
    return (
      <div className="mx-auto max-w-xl py-14">
        <div className="wt-card space-y-4 border border-[#E8C8C5] p-6 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-[#B84A45]" />
          <div>
            <h2 className="text-base font-bold text-[#161514]">Could not open this style</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#64615B]">
              {loadError || "You may not have access to this style, or the connection was interrupted."}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-4 py-2 text-xs font-semibold text-[#161514] hover:border-[#DC5F30]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {backLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                load();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-4 py-2 text-xs font-semibold text-white hover:bg-[#DC5F30]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const enabledSteps = (style.checkpoints || []).filter((c) => c.is_enabled);
  const completedSteps = enabledSteps.filter((c) => c.step_state === "completed");
  const currentSteps = enabledSteps.filter((c) => c.step_state === "current");
  const lockedSteps = enabledSteps.filter((c) => c.step_state === "locked");
  const primaryCurrent = currentSteps[0] || null;

  const staffName = style.effective_merchandiser_name || "Unassigned";
  const staffPhone = style.effective_merchandiser_phone || "";
  const staffWaDigits = cleanPhoneDigits(style.effective_merchandiser_whatsapp || staffPhone);
  const waText = encodeURIComponent(
    `Hi ${staffName.split(" ")[0]}, quick check on ${style.buyer_name} — ${style.style_name} (PO ${style.po_number}), currently at ${
      primaryCurrent ? primaryCurrent.stage_label : "final review"
    }.`
  );

  const handleThumbReplace = async (file: File | null) => {
    if (!file) return;
    await api.uploadStyleThumbnail(style.id, file);
    flash("ok", "Style photo updated.");
    await load();
    onRefreshParent();
  };

  const handleTechPackUpload = async (file: File | null) => {
    if (!file) return;
    setUploadingTechPack(true);
    try {
      const res = await api.uploadStyleTechPack(style.id, file);
      flash("ok", `Tech Pack '${res.tech_pack_filename}' attached & specs merged.`);
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setUploadingTechPack(false);
    }
  };

  const handlePin = async () => {
    await api.updateStyle(style.id, { pinned: !style.pinned });
    await load();
    onRefreshParent();
  };

  const handlePermanentDeleteOrder = async () => {
    setDeletingPo(true);
    try {
      await api.deletePo(style.po_id, true);
      setConfirmDeletePo(false);
      onRefreshParent();
      onBack();
    } catch (e) {
      flash("err", `Could not delete order: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
      setConfirmDeletePo(false);
    } finally {
      setDeletingPo(false);
    }
  };

  const handleDateChange = async (cp: CheckpointItem, val: string) => {
    try {
      await api.updateCheckpoint(cp.id, { target_date: val || null, actor_id: actorId });
      flash("ok", `Updated planned date for ${cp.stage_label}.`);
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    }
  };

  const handleMarkSampleSent = async (cp: CheckpointItem) => {
    try {
      await api.updateCheckpoint(cp.id, {
        status: "waiting_external",
        clock_mode: "external",
        external_party: cp.stage_key === "testing_sample" ? cp.vendor?.name || "Testing Lab" : style.licensor || style.buyer_name,
        actor_id: actorId,
      });
      flash("ok", `${cp.stage_label} marked SENT — now waiting on buyer/lab approval.`);
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    }
  };

  const handleMarkAwDetails = async (cp: CheckpointItem) => {
    await api.updateCheckpoint(cp.id, {
      status: cp.status === "awaiting_details" ? "in_progress" : "awaiting_details",
      clock_mode: cp.status === "awaiting_details" ? "internal" : "external",
      external_party: cp.status === "awaiting_details" ? "" : `${style.licensor || style.buyer_name} (A/W Details)`,
      actor_id: actorId,
    });
    flash("ok", cp.status === "awaiting_details" ? "Resumed internal schedule." : `${cp.stage_label} marked A/W Details (internal clock paused).`);
    await load();
    onRefreshParent();
  };

  const handleMarkNotApplicable = async (cp: CheckpointItem) => {
    await api.updateCheckpoint(cp.id, {
      status: "not_applicable",
      remarks: cp.remarks || "Marked N/A for this style.",
      actor_id: actorId,
    });
    flash("ok", `${cp.stage_label} marked N/A (downstream gates unblocked).`);
    await load();
    onRefreshParent();
  };

  const handleCycleInputStatus = async (key: "po" | "pdm" | "artwork" | "layout" | "main_label" | "trims_details") => {
    const curr = style.inputs_readiness?.[key] || { status: "recd", note: "" };
    const order = key === "po" ? ["recd", "pending", "test_copy"] : ["recd", "pending", "na"];
    const nextStatus = order[(order.indexOf(curr.status) + 1) % order.length];
    await api.updateStyleInputs(style.id, { [key]: { status: nextStatus, note: curr.note } });
    flash("ok", `Updated ${key.replace("_", " ").toUpperCase()} status to ${nextStatus.replace("_", " ").toUpperCase()}.`);
    await load();
    onRefreshParent();
  };

  const handleSavePackagingMeta = async () => {
    setSavingMeta(true);
    try {
      const parsedDays = reqDaysDraft.trim() !== "" ? parseInt(reqDaysDraft.trim(), 10) : null;
      await api.updateStyle(style.id, {
        wgr: wgrDraft.trim(),
        packaging_notes: packDraft.trim(),
        shared_fabric_ref: sharedFabDraft.trim(),
        requested_shipment_window: reqWinDraft.trim(),
        requested_extension_days: Number.isFinite(parsedDays as number) ? parsedDays : null,
        actor_id: actorId,
      });
      setEditingMetaOpen(false);
      flash("ok", "Saved packaging, shared fabric & extension details.");
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveFactorySchedule = async () => {
    setSavingFactorySched(true);
    try {
      await api.updateStyle(style.id, {
        factory_schedule: factorySchedDraft,
        actor_id: actorId,
      });
      setEditingFactorySched(false);
      flash("ok", "Saved optional factory production schedule.");
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSavingFactorySched(false);
    }
  };

  const handleSaveInputNote = async (key: string) => {
    const curr = (style.inputs_readiness as Record<string, { status: string; note: string }> | undefined)?.[key] || { status: "pending", note: "" };
    await api.updateStyleInputs(style.id, { [key]: { status: curr.status, note: inputNoteDraft.trim() } });
    setEditingInputKey(null);
    setInputNoteDraft("");
    flash("ok", "Saved buyer input note.");
    await load();
  };

  const handleHandoffProduction = async () => {
    await api.updateStyle(style.id, { status: "cleared_for_mass_prod", actor_id: actorId, note: "Test sample sent — handed off to Mass Production." });
    flash("ok", "Style handed off to Mass Production!");
    await load();
    onRefreshParent();
  };

  const handleVendorChange = async (cp: CheckpointItem, vendorIdStr: string) => {
    const vid = vendorIdStr ? Number(vendorIdStr) : 0;
    await api.updateCheckpoint(cp.id, { vendor_id: vid, actor_id: actorId });
    flash("ok", vid ? `Assigned vendor to ${cp.stage_label}.` : `Cleared vendor for ${cp.stage_label}.`);
    await load();
    onRefreshParent();
  };

  const handleCompleteStep = async (cp: CheckpointItem) => {
    try {
      await api.updateCheckpoint(cp.id, { status: "approved", actor_id: actorId });
      setActivePanel(null);
      flash("ok", `${cp.stage_label} completed.`);
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
      setActivePanel({ cpId: cp.id, kind: "photo" });
    }
  };

  const handlePhotoUpload = async (cp: CheckpointItem, file: File | null, markStatus: "" | "waiting_external" | "approved") => {
    if (!file) return;
    try {
      const stageOpts = getProofTypesForStage(cp.stage_key, cp.stage_label);
      const chosenType =
        photoType && stageOpts.some((o) => o.value === photoType)
          ? photoType
          : markStatus === "waiting_external" && stageOpts.some((o) => o.value === "courier_slip")
          ? "courier_slip"
          : stageOpts[0].value;
      await api.uploadCheckpointPhoto(cp.id, file, {
        photo_type: chosenType,
        caption: photoCaption || `${cp.stage_label} — ${formatProofTypeLabel(chosenType)}`,
        courier_awb: photoAwb,
        capture_source: "live_camera",
        uploaded_by_id: actorId,
        mark_status: markStatus,
      });
      setPhotoCaption("");
      setPhotoAwb("");
      setActivePanel(null);
      flash(
        "ok",
        markStatus === "waiting_external"
          ? `Proof saved & ${cp.stage_label} marked SENT to buyer/lab.`
          : markStatus === "approved"
          ? `Proof photo saved and ${cp.stage_label} approved.`
          : `Proof photo saved to ${cp.stage_label}.`
      );
      await load();
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    }
  };

  const handleColorwayStatus = async (cw: ColorwayItem, status: "approved" | "rejected" | "submitted") => {
    await api.updateColorway(cw.id, { status });
    flash("ok", `${cw.color_name} marked ${status}${status === "rejected" ? ` (Round ${cw.round_number + 1})` : ""}.`);
    await load();
  };

  const handleToggleExternalWait = async (cp: CheckpointItem) => {
    const next = cp.clock_mode === "external" ? "internal" : "external";
    await api.updateCheckpoint(cp.id, {
      clock_mode: next,
      external_party: next === "external" ? cp.vendor?.name || style.buyer_name : "",
      status: next === "external" ? "waiting_external" : "in_progress",
      actor_id: actorId,
    });
    flash("ok", next === "external" ? "Marked as waiting on buyer / lab." : "Resumed internal schedule.");
    await load();
    onRefreshParent();
  };

  const handleSendDirectMessage = async () => {
    if (!primaryCurrent) return;
    setSendingMsg(true);
    try {
      const res = await api.askReasonNudge(
        primaryCurrent.id,
        actorId,
        directMsg.trim() || `Please share an immediate status update on ${style.buyer_name} — ${primaryCurrent.stage_label}.`
      );
      setDirectMsg("");
      setMsgPopoverOpen(false);
      flash("ok", `Message sent to ${res.recipient} via App Push & WhatsApp.`);
      await load();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSuggestPlanDates = async () => {
    setSuggestingPlan(true);
    try {
      const res = await api.suggestStylePlanDates(style.id);
      setPlanDraft((prev) => ({ ...prev, ...res.suggested_dates }));
      flash("ok", "Suggested chronological dates loaded from Handover — review and click Save to unlock Step 1.");
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSuggestingPlan(false);
    }
  };

  const handleSavePlanDates = async () => {
    const enabledPlanStages = enabledSteps.filter(
      (c) => c.stage_key !== "po_received" && c.status !== "approved" && c.status !== "awaiting_details"
    );
    const missing = enabledPlanStages.filter(
      (c) => !planNaKeys.includes(c.stage_key) && !(planDraft[c.stage_key] || "").trim()
    );
    if (missing.length > 0 && style.planning_complete === false) {
      flash("err", `Please set planned dates for all milestones (${missing.map((m) => m.stage_label).slice(0, 3).join(", ")}${missing.length > 3 ? "…" : ""}) or use Auto-Suggest.`);
      return;
    }
    setSavingPlan(true);
    try {
      const updated = await api.saveStylePlanDates(style.id, {
        dates: planDraft,
        na_stage_keys: planNaKeys,
      });
      setStyle(updated);
      setPlannerOpen(false);
      flash("ok", "Planned milestone dates saved — Step 1 parallel tracks unlocked!");
      onRefreshParent();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSavingPlan(false);
    }
  };

  const scrollToStep = (cpId: number) => {
    const clicked = enabledSteps.find((c) => c.id === cpId);
    if (clicked && clicked.step_state === "completed") {
      setCompletedSectionOpen(true);
      setExpandedDoneId(cpId);
      setTimeout(() => {
        const el = document.getElementById(`step-card-${cpId}`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
      return;
    }
    if (style.planning_complete === false && clicked && clicked.step_state === "locked") {
      const gate = document.getElementById("planned-dates-gate");
      if (gate) {
        gate.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    const el = document.getElementById(`step-card-${cpId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handlePostComment = async (cp: CheckpointItem) => {
    const text = (commentDrafts[cp.id] || "").trim();
    if (!text) return;
    setPostingCommentId(cp.id);
    try {
      await api.addCheckpointComment(cp.id, text);
      setCommentDrafts((p) => ({ ...p, [cp.id]: "" }));
      await load();
    } catch (e) {
      flash("err", String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setPostingCommentId(null);
    }
  };

  const renderStepComments = (cp: CheckpointItem, alwaysOpen = false) => {
    const comments = cp.comments || [];
    const isOpen = alwaysOpen || Boolean(openCommentsIds[cp.id]);
    if (!isOpen) return null;

    return (
      <div className="mt-4 rounded-2xl border border-[#ECEAE4] bg-[#FAF9F6]/85 p-3.5 text-xs">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#5B5852]">
            <MessageSquare className="h-3.5 w-3.5 text-[#D4673A]" />
            Step Comments ({comments.length})
          </span>
          <span className="text-[10px] text-[#8C8880]">Visible to CEO, Manager &amp; Merchandiser</span>
        </div>

        {comments.length > 0 ? (
          <div className="mb-3 space-y-2">
            {comments.map((cm) => {
              const roleBadge =
                cm.author_role === "owner"
                  ? "bg-[#FFF4EE] text-[#C25427]"
                  : cm.author_role === "manager"
                  ? "bg-[#EFECE6] text-[#4A4742]"
                  : "bg-[#EDF3EE] text-[#3F6951]";
              return (
                <div key={cm.id} className="rounded-xl border border-[#EFECE6] bg-white/95 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[#161514]">{cm.author_name}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${roleBadge}`}>
                        {cm.author_role_label}
                      </span>
                    </div>
                    <span className="text-[10px] text-[#8C8880] tabular-nums">{formatCommentTime(cm.created_at)}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-[#474540]">{cm.body}</p>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mb-2.5 text-[11px] text-[#8C8880]">No comments yet on {cp.stage_label}.</p>
        )}

        <div className="flex items-center gap-2">
          <input
            value={commentDrafts[cp.id] || ""}
            onChange={(e) => setCommentDrafts((p) => ({ ...p, [cp.id]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handlePostComment(cp);
              }
            }}
            placeholder={`Add a comment on ${cp.stage_label}...`}
            className="flex-1 rounded-xl border border-[#E5E2DA] bg-white px-3 py-2 text-xs text-[#161514] outline-none focus:border-[#D4673A]"
          />
          <button
            type="button"
            disabled={postingCommentId === cp.id || !(commentDrafts[cp.id] || "").trim()}
            onClick={() => handlePostComment(cp)}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#1E1D1B] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#32302D] disabled:opacity-40"
          >
            <Send className="h-3 w-3" />
            {postingCommentId === cp.id ? "Posting..." : "Post"}
          </button>
        </div>
      </div>
    );
  };

  const renderVendorPicker = (cp: CheckpointItem, compact = false) => {
    const matching = vendors.filter(
      (v) => cp.suggested_vendor_category && v.category.toLowerCase() === cp.suggested_vendor_category.toLowerCase()
    );
    const others = vendors.filter((v) => !matching.some((m) => m.id === v.id));
    const extras = cp.extra_vendors || [];

    return (
      <div className={compact ? "text-[11px]" : "space-y-2.5 rounded-xl bg-[#FAF9F5] px-4 py-3 text-xs"}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#C96442]" />
            {!compact && <span className="font-medium text-[#6B6860]">Primary Vendor:</span>}
            <select
              value={cp.vendor_id || ""}
              onChange={(e) => handleVendorChange(cp, e.target.value)}
              className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-xs font-medium text-[#141413] outline-none focus:border-[#C96442]"
            >
              <option value="">{compact ? "Plan vendor..." : "In-house / Pick vendor..."}</option>
              {matching.length > 0 && (
                <optgroup label={`Recommended (${cp.suggested_vendor_category})`}>
                  {matching.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.distance_km} km · {v.avg_turnaround_days}d)
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="All Vendors">
                {others.map((v) => (
                  <option key={v.id} value={v.id}>
                    [{v.category}] {v.name} ({v.distance_km} km)
                  </option>
                ))}
              </optgroup>
            </select>
            {!compact && cp.vendor && (
              <span className="text-[#6B6860]">
                {cp.vendor.address} · {cp.vendor.distance_km} km
              </span>
            )}
          </div>

          {!compact && (
            <div className="flex items-center gap-2">
              {cp.vendor && (
                <>
                  <a
                    href={cp.vendor.google_maps_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#C96442] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#B55333]"
                  >
                    <Navigation className="h-3.5 w-3.5" />
                    Navigate
                  </a>
                  {cp.vendor.phone && (
                    <a
                      href={`tel:${cp.vendor.phone}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#141413] hover:border-[#C96442]"
                    >
                      <Phone className="h-3.5 w-3.5 text-[#C96442]" />
                      Call
                    </a>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() =>
                  setActivePanel(
                    activePanel?.cpId === cp.id && activePanel.kind === "add_vendor"
                      ? null
                      : { cpId: cp.id, kind: "add_vendor" }
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#57534E] hover:border-[#C96442] hover:text-[#C96442]"
              >
                <Plus className="h-3.5 w-3.5" /> Add Process Vendor
              </button>
            </div>
          )}
        </div>

        {/* Multi-vendor rows (e.g. Print + Embroidery + Washing on same step!) */}
        {!compact && extras.length > 0 && (
          <div className="space-y-1.5 border-t border-[#ECE8DE] pt-2.5">
            {extras.map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E6E2D8] bg-white px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[#FBF1EC] px-2 py-0.5 text-[10px] font-semibold text-[#C96442]">
                    {ev.process_label}
                  </span>
                  <span className="font-semibold text-[#141413]">{ev.vendor?.name}</span>
                  {ev.dc_number && <span className="text-[#6B6860]">· DC {ev.dc_number}</span>}
                </div>
                <div className="flex items-center gap-2">
                  {ev.vendor && (
                    <a
                      href={ev.vendor.google_maps_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-semibold text-[#C96442] hover:underline"
                    >
                      Navigate
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      await api.removeCheckpointVendor(cp.id, ev.id);
                      await load();
                    }}
                    className="text-[#A39E95] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Inline Add Extra Vendor Form */}
        {!compact && activePanel?.cpId === cp.id && activePanel.kind === "add_vendor" && (
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-[#EAD4C8] bg-white p-3 sm:grid-cols-4">
            <select
              value={extraVendorId}
              onChange={(e) => setExtraVendorId(e.target.value)}
              className="rounded-lg border border-[#E6E2D8] px-2.5 py-1.5 text-xs font-medium"
            >
              <option value="">Select outside partner...</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  [{v.category}] {v.name}
                </option>
              ))}
            </select>
            <input
              value={extraProcessLabel}
              onChange={(e) => setExtraProcessLabel(e.target.value)}
              placeholder="Process (e.g. 3D Embroidery)"
              className="rounded-lg border border-[#E6E2D8] px-2.5 py-1.5 text-xs"
            />
            <input
              value={extraDcNumber}
              onChange={(e) => setExtraDcNumber(e.target.value)}
              placeholder="DC # (optional)"
              className="rounded-lg border border-[#E6E2D8] px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={async () => {
                if (!extraVendorId) return;
                await api.attachCheckpointVendor(cp.id, {
                  vendor_id: Number(extraVendorId),
                  process_label: extraProcessLabel || "Process Partner",
                  dc_number: extraDcNumber,
                });
                setExtraVendorId("");
                setExtraProcessLabel("");
                setExtraDcNumber("");
                setActivePanel(null);
                flash("ok", "Additional process vendor attached.");
                await load();
              }}
              className="rounded-lg bg-[#C96442] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B55333]"
            >
              Attach Partner
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-24">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#57534E] transition hover:text-[#C96442]"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPlannerOpen((p) => !p)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              style.planning_complete === false || plannerOpen
                ? "border-[#E9CFC2] bg-[#FFF4EE] text-[#C25427]"
                : "border-[#E6E2D8] bg-white/85 text-[#161514] hover:border-[#D4673A]"
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5 text-[#D4673A]" />
            {style.planning_complete === false ? "Setup Planned Dates" : plannerOpen ? "Hide Date Planner" : "Edit Planned Dates"}
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white/85 px-3 py-1.5 text-xs font-semibold text-[#161514] transition hover:border-[#D4673A]">
            <FileUp className="h-3.5 w-3.5 text-[#D4673A]" />
            {uploadingTechPack ? "Uploading..." : style.tech_pack_filename ? "Update Tech Pack" : "Attach Tech Pack"}
            <input type="file" accept=".pdf,image/*" className="hidden" onChange={(e) => handleTechPackUpload(e.target.files?.[0] || null)} />
          </label>
          {canManage && (
            <button
              type="button"
              onClick={handlePin}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                style.pinned
                  ? "border-[#EAD4C8] bg-[#FFF4EE] text-[#C25427]"
                  : "border-[#E6E2D8] bg-white/85 text-[#57534E] hover:border-[#141413]/30"
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
              {style.pinned ? "Pinned" : "Pin to top"}
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => setConfirmDeletePo(true)}
              title={`Permanently delete PO ${style.po_number}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white/85 px-3 py-1.5 text-xs font-semibold text-[#7A766E] transition hover:border-[#9E4742]/45 hover:bg-[#FBF1F0] hover:text-[#9E4742]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Order
            </button>
          )}
        </div>
      </div>

      {confirmDeletePo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/45 p-4 backdrop-blur-[2px]">
          <div className="wt-card w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF1F0] text-[#9E4742]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[#161514]">Delete Order Permanently?</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#64615B]">
                  This will permanently erase{" "}
                  <strong className="text-[#161514]">
                    {style.buyer_name} · PO {style.po_number}
                  </strong>{" "}
                  and every style, checkpoint, sub-PO, comment, and alert belonging to this Purchase Order.
                </p>
                <p className="mt-2 rounded-xl bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#5B5852]">
                  Re-uploading this PO PDF in New POs will then extract it fresh from Step 0 instead of flagging a revision.
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                type="button"
                disabled={deletingPo}
                onClick={() => setConfirmDeletePo(false)}
                className="rounded-xl border border-[#ECEAE4] bg-white px-4 py-2 font-semibold text-[#5B5852] transition hover:bg-[#FAF9F6]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingPo}
                onClick={handlePermanentDeleteOrder}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#9E4742] px-4 py-2 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingPo ? "Deleting..." : "Delete Permanently"}
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            notice.kind === "ok"
              ? "border-[#C6DBCC] bg-[#EDF3EE] text-[#3F6951]"
              : "border-[#E7C7C4] bg-[#FBF1F0] text-[#9E4742]"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Executive Style Header + Studio Garment Showcase + Calm Milestone Track */}
      <section className="wt-card p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="flex shrink-0 flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => style.thumbnail_url && setLightboxUrl(mediaUrl(style.thumbnail_url))}
              title="Click to zoom into garment flat"
              className="wt-garment-frame group relative flex h-28 w-28 items-center justify-center overflow-hidden rounded-2xl p-2 transition hover:border-[#E2BFA9] sm:h-32 sm:w-32"
            >
              {style.thumbnail_url ? (
                <img
                  src={mediaUrl(style.thumbnail_url)}
                  alt={style.style_name}
                  className="h-full w-full object-contain transition duration-200 group-hover:scale-[1.03]"
                />
              ) : (
                <span className="text-[11px] font-medium text-[#9A968E]">No flat</span>
              )}
              {style.thumbnail_url && (
                <span className="wt-glass-pill pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold text-[#161514] opacity-0 transition group-hover:opacity-100">
                  <Maximize2 className="h-2.5 w-2.5 text-[#D4673A]" /> Zoom
                </span>
              )}
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#8C8880] transition hover:text-[#D4673A]">
              <Camera className="h-3 w-3" /> Change photo
              <input type="file" accept="image/*" className="hidden" onChange={(e) => handleThumbReplace(e.target.files?.[0] || null)} />
            </label>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-bold uppercase tracking-wider text-[#DC5F30]">{style.buyer_name}</span>
              <span className="text-[#D4D0C8]">·</span>
              <span className="font-medium text-[#64615B]">PO {style.po_number}</span>
              <span className="text-[#D4D0C8]">·</span>
              <span className="font-medium text-[#64615B]">PDM {style.pdm_number || style.style_code}</span>
              {style.is_rfq && (
                <span className="rounded-full bg-[#F4F3EF] px-2.5 py-0.5 text-[11px] font-semibold text-[#5B5852]">
                  RfQ Inquiry
                </span>
              )}
              {style.spec_status === "sketch_only" && (
                <span className="rounded-full bg-[#FFF6EB] px-2.5 py-0.5 text-[11px] font-semibold text-[#B45309]">
                  Sketch Only · BOM Pending
                </span>
              )}
              {style.season && (
                <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[11px] font-semibold text-[#5B5852]">
                  {style.season}
                </span>
              )}
              {style.wgr && (
                <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[11px] font-medium text-[#5B5852]">
                  WGR {style.wgr}
                </span>
              )}
              {style.sample_size && (
                <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#D45628]">
                  Sample Size: {style.sample_size}
                </span>
              )}
              {style.photo_size && (
                <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[11px] font-semibold text-[#5B5852]">
                  Photo Size: {style.photo_size}
                </span>
              )}
              {(style.licensor || style.license_name) && (
                <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#DC5F30]">
                  {[style.licensor, style.license_name].filter(Boolean).join(" · ")}
                </span>
              )}
              {style.has_stored_pdf && (
                <button
                  type="button"
                  onClick={() => openPdfPage()}
                  className="inline-flex items-center gap-1 rounded-full bg-[#161514] px-2.5 py-0.5 text-[11px] font-semibold text-white transition hover:bg-[#DC5F30]"
                >
                  <Eye className="h-3 w-3" />
                  Verify Original PDF{style.pdf_page_count ? ` (${style.pdf_page_count}p)` : ""}
                </button>
              )}
              {style.tech_pack_url && (
                <a
                  href={mediaUrl(style.tech_pack_url)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#DC5F30] hover:underline"
                >
                  <FileText className="h-3 w-3" /> {style.tech_pack_filename}
                </a>
              )}
            </div>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#161514] sm:text-[28px]">
              {style.style_name}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-[#64615B] tabular-nums">
              <span><strong className="font-semibold text-[#161514]">{style.total_pieces.toLocaleString()}</strong> pcs</span>
              <span>
                <strong className="font-semibold text-[#161514]">{formatMoney(style.total_value, style.currency)}</strong>{" "}
                {style.currency}
                {style.fob_price ? <span className="text-xs text-[#8C8880]"> (FOB {formatUnitPrice(style.fob_price, style.currency)})</span> : null}
              </span>
              <span>Handover <strong className="font-semibold text-[#161514]">{formatDateNice(style.shipment_date)}</strong></span>
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>
                  Merchandiser: <strong className="font-semibold text-[#161514]">{staffName}</strong>
                </span>
                {style.effective_merchandiser_id && style.effective_merchandiser_id !== actorId && (
                  <span className="inline-flex items-center gap-1">
                    {onOpenInAppChat && (
                      <button
                        type="button"
                        onClick={() => onOpenInAppChat(style.effective_merchandiser_id!, style.id)}
                        title={`Message ${staffName} in-app`}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white/85 px-2 py-0.5 text-[11px] font-semibold text-[#161514] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        <MessageSquare className="h-3 w-3 text-[#DC5F30]" />
                        Chat
                      </button>
                    )}
                    {onStartInAppCall && (
                      <button
                        type="button"
                        onClick={() => onStartInAppCall(style.effective_merchandiser_id!, style.id)}
                        title={`Voice call ${staffName} in-app`}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#2A7F54] px-2 py-0.5 text-[11px] font-semibold text-white transition hover:brightness-110"
                      >
                        <Phone className="h-3 w-3" />
                        Call
                      </button>
                    )}
                  </span>
                )}
              </span>
              {style.assigned_manager_name && (
                <span>
                  Manager: <strong className="font-semibold text-[#4A4742]">{style.assigned_manager_name}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="shrink-0 sm:text-right">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                style.planning_complete === false
                  ? "bg-[#FFF4EE] text-[#C25427] ring-1 ring-[#F0D5C5]"
                  : style.schedule_state === "late"
                  ? "bg-[#FBF1F0] text-[#9E4742] ring-1 ring-[#E8C8C5]"
                  : style.schedule_state === "attention"
                  ? "bg-[#FFF4EE] text-[#C25427] ring-1 ring-[#F0D5C5]"
                  : style.schedule_state === "waiting"
                  ? "bg-[#FBF6EC] text-[#8E642A] ring-1 ring-[#E7D3AD]"
                  : "bg-[#EDF3EE] text-[#3F6951] ring-1 ring-[#CADCCB]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  style.planning_complete === false
                    ? "bg-[#D4673A]"
                    : style.schedule_state === "late"
                    ? "bg-[#B55B56]"
                    : style.schedule_state === "attention"
                    ? "bg-[#D4673A]"
                    : style.schedule_state === "waiting"
                    ? "bg-[#C28D47]"
                    : "bg-[#6E997E]"
                }`}
              />
              {style.schedule_summary}
            </span>
            <div className="mt-1.5 text-xs text-[#8C8880] tabular-nums">
              {completedSteps.length} of {enabledSteps.length} done ·{" "}
              {style.planning_complete === false
                ? "Plan dates to unlock Step 1"
                : `${currentSteps.length} active track${currentSteps.length === 1 ? "" : "s"}`}
            </div>
          </div>
        </div>

        <div className="mt-6 border-t border-[#F2F0EB] pt-5">
          <TimelineBar
            steps={style.timeline_steps}
            planningComplete={style.planning_complete !== false}
            onSelectStep={scrollToStep}
          />
        </div>
      </section>

      {/* Pinned Brand / PO / Style Meeting Summaries, Keep-in-Mind Directives & Style Comments */}
      <EntityNotesPanel
        scopeType="style"
        scopeKey={String(style.id)}
        scopeLabel={style.style_name}
        canPin={canManage}
        currentUserId={actorId}
        isOwner={isOwner}
      />

      {/* STEP 0.5 MANDATORY PLANNED DATES GATE / BATCH MILESTONE DATE PLANNER */}
      {(style.planning_complete === false || plannerOpen) && (
        <section
          id="planned-dates-gate"
          className="wt-card border border-[#EED8CC] bg-white/85 p-6 shadow-[0_12px_36px_rgba(200,90,46,0.06)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#C25427]">
                <CalendarClock className="h-3.5 w-3.5" />
                {style.planning_complete === false
                  ? "Step 0.5 · Required Before Step 1 Starts"
                  : "Milestone Date Schedule"}
              </span>
              <h2 className="mt-2 text-lg font-semibold tracking-[-0.015em] text-[#161514]">
                {style.planning_complete === false
                  ? "Setup Planned Milestone Dates"
                  : "Edit Planned Milestone Dates"}
              </h2>
              <p className="mt-0.5 text-xs text-[#64615B]">
                PO &amp; Tech Pack details are extracted. Confirm realistic target dates for each merchandising step (through Test Sample Sent, strictly before Handover {formatDateNice(style.shipment_date)}) before starting work on Step 1.
              </p>
            </div>

            <button
              type="button"
              disabled={suggestingPlan}
              onClick={handleSuggestPlanDates}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#EED6C9] bg-[#FFF4EE] px-3.5 py-2 text-xs font-semibold text-[#C25427] transition hover:bg-[#FFE9DC] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {suggestingPlan ? "Calculating..." : "Auto-Suggest Dates from Handover"}
            </button>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {enabledSteps
              .filter((c) => c.stage_key !== "po_received")
              .map((cp, idx) => {
                const isNa = planNaKeys.includes(cp.stage_key) || cp.status === "not_applicable";
                const isDone = cp.status === "approved";
                const isAw = cp.status === "awaiting_details";
                const canToggleNa = (cp.stage_key === "lab_dip" || cp.stage_key === "strike_off" || cp.is_optional) && !isDone;
                const trackName =
                  cp.track === "initial_sampling"
                    ? "Initial Sampling"
                    : cp.track === "fabric_prep"
                    ? "Bulk Fabric"
                    : cp.track === "pp_approval"
                    ? "Pre-Production"
                    : "Final Samples";
                return (
                  <div
                    key={cp.id}
                    className={`rounded-2xl border p-3.5 transition ${
                      isNa
                        ? "border-[#ECEAE4] bg-[#F7F6F3]/80 opacity-75"
                        : !(planDraft[cp.stage_key] || "").trim() && !isDone && !isAw
                        ? "border-[#EED5C7] bg-[#FFFCFA]"
                        : "border-[#ECEAE4] bg-white/90"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                        Step {idx + 1} · {trackName}
                      </span>
                      {canToggleNa && (
                        <button
                          type="button"
                          onClick={() =>
                            setPlanNaKeys((prev) =>
                              prev.includes(cp.stage_key)
                                ? prev.filter((k) => k !== cp.stage_key)
                                : [...prev, cp.stage_key]
                            )
                          }
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                            isNa
                              ? "bg-[#1E1D1B] text-white"
                              : "bg-[#F4F2EC] text-[#64615B] hover:bg-[#EAE7DF]"
                          }`}
                        >
                          {isNa ? "Marked N/A" : "Mark N/A"}
                        </button>
                      )}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-[#161514]">{cp.stage_label}</div>
                    <div className="mt-2">
                      {isNa ? (
                        <div className="rounded-lg bg-[#F2F0EB] px-2.5 py-1.5 text-[11px] font-medium text-[#8C8880]">
                          Not applicable for this style
                        </div>
                      ) : isAw ? (
                        <div className="rounded-lg bg-[#FBF6EC] px-2.5 py-1.5 text-[11px] font-medium text-[#8E642A]">
                          A/W Buyer Details (optional date)
                        </div>
                      ) : (
                        <input
                          type="date"
                          value={planDraft[cp.stage_key] || ""}
                          onChange={(e) => setPlanDraft((p) => ({ ...p, [cp.stage_key]: e.target.value }))}
                          className="w-full rounded-lg border border-[#E5E2DA] bg-[#FAF9F6] px-2.5 py-1.5 text-xs font-medium text-[#161514] outline-none focus:border-[#D4673A] focus:bg-white"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#F1EFEA] pt-4">
            <span className="text-[11px] text-[#8C8880]">
              Dates are validated automatically against PO date &amp; Handover date ({formatDateNice(style.shipment_date)}).
            </span>
            <div className="flex items-center gap-2">
              {style.planning_complete !== false && (
                <button
                  type="button"
                  onClick={() => setPlannerOpen(false)}
                  className="rounded-xl border border-[#ECEAE4] bg-white px-4 py-2 text-xs font-semibold text-[#64615B] hover:text-[#161514]"
                >
                  Close
                </button>
              )}
              <button
                type="button"
                disabled={savingPlan}
                onClick={handleSavePlanDates}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E1D1B] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#32302D] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {savingPlan
                  ? "Saving..."
                  : style.planning_complete === false
                  ? "Save Planned Dates & Unlock Step 1"
                  : "Save Updated Dates"}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Buyer PLM Revision Comments Alert Banner */}
      {(style.revision_comments || []).length > 0 && (
        <section className="rounded-2xl border border-[#F5D5C5] bg-[#FFF3EC] px-5 py-3.5 text-xs text-[#9A3412]">
          <div className="font-bold uppercase tracking-wider text-[#DC5F30]">Buyer Tech Pack Revision Note</div>
          {(style.revision_comments || []).map((rc, i) => (
            <p key={i} className="mt-1 font-medium text-[#161514]">{rc}</p>
          ))}
        </section>
      )}

      {/* Tech Pack Intelligence & Verification Hub (Fabrics, Measurements, Artwork & Pantone TCX, Trims BOM, Original PDF Pages) */}
      {((style.components || []).length > 0 ||
        (style.trims_bom || []).length > 0 ||
        (style.artwork_specs || []).length > 0 ||
        (style.compliance_checklist || []).length > 0 ||
        (style.size_spec_chart || []).length > 0 ||
        style.has_stored_pdf) && (
        <section className="wt-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-bold text-[#161514]">Tech Pack, Measurements &amp; Artwork Verification</h2>
              <p className="text-[11px] text-[#64615B]">
                Cross-check extracted fabrics, print measurements, Pantone TCX &amp; trims directly against the buyer&apos;s original PDF pages
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
              {style.has_stored_pdf && (
                <button
                  type="button"
                  onClick={() => openPdfPage()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#161514] px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-[#DC5F30]"
                >
                  <Eye className="h-3 w-3" />
                  View Original Artwork &amp; Spec Pages
                  {style.style_pdf_pages && style.style_pdf_pages.length > 0 && style.pdf_page_count && style.style_pdf_pages.length < style.pdf_page_count
                    ? ` (p.${style.style_pdf_pages[0]}–${style.style_pdf_pages[style.style_pdf_pages.length - 1]})`
                    : style.pdf_page_count
                    ? ` (${style.pdf_page_count}p)`
                    : ""}
                </button>
              )}
              {(style.components || []).length > 0 && (
                <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[#5B5852]">
                  {style.components?.length} components
                </span>
              )}
              {(style.size_spec_chart || []).length > 0 && (
                <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[#2F5941]">
                  {style.size_spec_chart?.length} measurement rows
                </span>
              )}
              {(style.trims_bom || []).length > 0 && (
                <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[#5B5852]">
                  {style.trims_bom?.length} trims/labels
                </span>
              )}
              {(style.compliance_checklist || []).length > 0 && (
                <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[#D45628]">
                  {style.compliance_checklist?.length} compliance rules
                </span>
              )}
              {canManage && style.has_stored_pdf && (
                <button
                  type="button"
                  disabled={visionScanning}
                  onClick={handleRunVisionOcr}
                  className="inline-flex items-center gap-1 rounded-full border border-[#DC5F30]/35 bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#C25427] transition hover:bg-[#DC5F30] hover:text-white disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" />
                  {visionScanning ? "Scanning Visual Pages..." : "Scan Visual Pages (Gemini Vision)"}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(style.components || []).length > 0 && (
              <div className="rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6] p-4">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">
                  Components &amp; Fabrics
                </div>
                <div className="space-y-2 text-xs">
                  {(style.components || []).map((c, idx) => (
                    <div key={idx} className="rounded-xl bg-white p-3 ring-1 ring-[#ECEAE4]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#161514]">{c.component_name}</span>
                        {c.pdm_key && <span className="text-[10px] text-[#8C8880]">PDM {c.pdm_key}</span>}
                      </div>
                      {c.fabric && <div className="mt-1 text-[#5B5852]">{c.fabric}</div>}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {(c.dye_methods || []).map((dm, i) => (
                          <span key={i} className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#D45628]">{dm}</span>
                        ))}
                        {c.wash && <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">{c.wash}</span>}
                        {c.color_spec && <span className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-medium text-[#5B5852]">{c.color_spec}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(style.compliance_checklist || []).length > 0 && (
              <div className="rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6] p-4">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">
                  Testing &amp; Safety Checklist
                </div>
                <div className="space-y-2 text-xs">
                  {(style.compliance_checklist || []).map((cc, idx) => (
                    <div key={idx} className="rounded-xl bg-white p-3 ring-1 ring-[#ECEAE4]">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            cc.severity === "critical"
                              ? "bg-[#FBF1F0] text-[#9E4742]"
                              : "bg-[#FFF4EE] text-[#C25427]"
                          }`}
                        >
                          {cc.code || "CHECK"}
                        </span>
                        <span className="font-semibold text-[#161514]">{cc.title}</span>
                      </div>
                      {cc.detail && <div className="mt-1 text-[11px] text-[#64615B]">{cc.detail}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(style.artwork_specs || []).length > 0 && (
              <div className="rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6] p-4">
                <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">
                  <span>Artwork, Print Measurements &amp; Pantone TCX</span>
                  {(style.artwork_specs || []).some((a) => a.source === "gemini_vision") && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] normal-case tracking-normal text-[#3F6951]">
                      <Sparkles className="h-2.5 w-2.5" /> Gemini Vision OCR
                    </span>
                  )}
                </div>
                <div className="space-y-2 text-xs">
                  {(style.artwork_specs || []).map((a, idx) => (
                    <div key={idx} className="rounded-xl bg-white p-3 ring-1 ring-[#ECEAE4]">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-[#161514]">
                          {a.placement || a.combo || `Combo ${idx + 1}`}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {a.source === "gemini_vision" && (
                            style.has_stored_pdf && a.page_number ? (
                              <button
                                type="button"
                                onClick={() => openPdfPage(a.page_number)}
                                title={`Open original buyer artwork PDF at page ${a.page_number}`}
                                className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427] transition hover:bg-[#DC5F30] hover:text-white"
                              >
                                <Eye className="h-2.5 w-2.5" />
                                View Page {a.page_number}
                              </button>
                            ) : (
                              <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                Vision OCR{a.page_number ? ` · p.${a.page_number}` : ""}
                              </span>
                            )
                          )}
                          {a.body_color && (
                            <span className="text-[11px] text-[#64615B]">
                              Body: <strong>{a.body_color}</strong> {a.body_pantone || ""}
                            </span>
                          )}
                        </div>
                      </div>
                      {a.print_type && <div className="mt-1 font-medium text-[#DC5F30]">{a.print_type}</div>}
                      {(a.dimensions || a.placement_measurements || a.artwork_ref) && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {a.dimensions && (
                            <span className="rounded-md bg-[#FFF3EC] px-2 py-0.5 text-[11px] font-semibold text-[#C25427]">
                              Size: {a.dimensions}
                            </span>
                          )}
                          {a.placement_measurements && (
                            <span className="rounded-md bg-[#EDF3EE] px-2 py-0.5 text-[11px] font-semibold text-[#2F5941]">
                              Placement: {a.placement_measurements}
                            </span>
                          )}
                          {a.artwork_ref && (
                            <span className="rounded-md bg-[#F6F5F2] px-2 py-0.5 font-mono text-[10px] font-medium text-[#5B5852]">
                              Ref: {a.artwork_ref}
                            </span>
                          )}
                        </div>
                      )}
                      {(a.print_colors || []).length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {(a.print_colors || []).map((pc, i) => (
                            <span key={i} className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-medium text-[#161514]">
                              {pc.color_name} {pc.pantone_code || ""}
                            </span>
                          ))}
                        </div>
                      )}
                      {a.notes && <div className="mt-1.5 text-[11px] text-[#64615B]">{a.notes}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(style.trims_bom || []).length > 0 && (
              <div className="rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6] p-4">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">
                  Trims, Labels &amp; Packaging BOM
                </div>
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1 text-xs">
                  {(style.trims_bom || []).map((t, idx) => (
                    <div key={idx} className="flex items-start justify-between gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-[#ECEAE4]">
                      <div className="min-w-0">
                        <span className="font-semibold text-[#161514]">{t.description}</span>
                        {t.notes && <span className="ml-1.5 text-[11px] text-[#8C8880]">· {t.notes}</span>}
                      </div>
                      {t.code && (
                        <span className="shrink-0 rounded-md bg-[#F6F5F2] px-1.5 py-0.5 font-mono text-[10px] text-[#5B5852]">
                          {t.code}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Extracted Garment Measurement Spec Chart (Supports Multiple Spec Tables e.g. Top + Shorts or Rib + S/J!) */}
          {(style.size_spec_chart || []).length > 0 && (() => {
            const allRows = style.size_spec_chart || [];
            const chartGroups = Array.from(
              new Set(allRows.map((r) => String(r.chart_name || "").trim()).filter(Boolean))
            );
            const activeChart =
              chartGroups.length > 1 && selectedSpecChart && chartGroups.includes(selectedSpecChart)
                ? selectedSpecChart
                : chartGroups[0] || "";
            const rows =
              chartGroups.length > 1 && activeChart
                ? allRows.filter((r) => String(r.chart_name || "").trim() === activeChart)
                : allRows;
            const reserved = new Set(["chart_name", "code", "measurement", "point", "tolerance"]);
            const sizeCols: string[] = [];
            for (const row of rows) {
              for (const k of Object.keys(row)) {
                if (!reserved.has(k) && !sizeCols.includes(k)) sizeCols.push(k);
              }
            }
            const hasCode = rows.some((r) => Boolean(r.code));
            const hasTol = rows.some((r) => Boolean(r.tolerance));
            return (
              <div className="mt-4 rounded-2xl border border-[#E6E2D8] bg-[#FAF9F6] p-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#2F2D2A]">
                    <Ruler className="h-3.5 w-3.5 text-[#DC5F30]" />
                    Garment Measurement Spec Chart ({rows.length} points
                    {chartGroups.length > 1 ? ` · ${chartGroups.length} tables` : ""})
                  </div>
                  {style.has_stored_pdf && (
                    <button
                      type="button"
                      onClick={() => openPdfPage()}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#DC5F30] hover:underline"
                    >
                      <Eye className="h-3 w-3" /> Verify against original PDF
                    </button>
                  )}
                </div>
                {chartGroups.length > 1 && (
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    {chartGroups.map((cn) => {
                      const cnt = allRows.filter((r) => String(r.chart_name || "").trim() === cn).length;
                      const isSel = cn === activeChart;
                      return (
                        <button
                          key={cn}
                          type="button"
                          onClick={() => setSelectedSpecChart(cn)}
                          className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                            isSel
                              ? "bg-[#161514] text-white shadow-sm"
                              : "border border-[#E4DFD5] bg-white text-[#57534E] hover:border-[#DC5F30]/60 hover:text-[#161514]"
                          }`}
                        >
                          {cn} <span className={isSel ? "text-white/75" : "text-[#8A857C]"}>({cnt})</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="overflow-x-auto rounded-xl border border-[#ECEAE4] bg-white">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#E5E0D7] bg-white/60 text-[10px] font-bold uppercase tracking-wider text-[#2A2825]">
                        {hasCode && <th className="px-3 py-2.5">Code</th>}
                        <th className="px-3 py-2.5">Measurement Point</th>
                        {hasTol && <th className="px-3 py-2.5">Tol</th>}
                        {sizeCols.map((sc) => (
                          <th key={sc} className="px-3 py-2.5 text-right tabular-nums">
                            {sc}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F2EFE8]">
                      {rows.map((r, idx) => (
                        <tr key={idx} className="hover:bg-[#FAF9F6]">
                          {hasCode && <td className="px-3 py-2 font-mono text-[11px] font-semibold text-[#DC5F30]">{r.code || "—"}</td>}
                          <td className="px-3 py-2 font-medium text-[#161514]">{r.measurement || r.point || "—"}</td>
                          {hasTol && <td className="px-3 py-2 tabular-nums text-[#64615B]">{r.tolerance || "—"}</td>}
                          {sizeCols.map((sc) => (
                            <td key={sc} className="px-3 py-2 text-right font-semibold tabular-nums text-[#161514]">
                              {r[sc] || "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Wiinvel Packaging Spec, WGR, Shared Fabric Ref & Buyer Shipment Extension Bar */}
      <section className="wt-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-[#DC5F30]" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534E]">
              Packaging (Wiinvel Notes), WGR &amp; Buyer Shipment Extension
            </h2>
            {style.requested_extension_days != null && style.requested_extension_days > 0 && (
              <span className="rounded-full bg-[#FBF1F0] px-2.5 py-0.5 text-[11px] font-semibold text-[#9E4742]">
                +{style.requested_extension_days}d Extension Requested
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditingMetaOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#57534E] hover:border-[#DC5F30]/60 hover:text-[#161514]"
          >
            <Edit3 className="h-3 w-3" /> {editingMetaOpen ? "Cancel" : "Edit Notes / Extension"}
          </button>
        </div>

        {editingMetaOpen ? (
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label className="font-semibold text-[#57534E]">WGR / Merch Group</label>
              <input
                value={wgrDraft}
                onChange={(e) => setWgrDraft(e.target.value)}
                placeholder="e.g. 756 / Intake 4"
                className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="font-semibold text-[#57534E]">Wiinvel / Packaging Notes</label>
              <input
                value={packDraft}
                onChange={(e) => setPackDraft(e.target.value)}
                placeholder="e.g. HEADER CARD 2 PCS PACK. EACH PACK HAS 1XAOP & 1XSOLID"
                className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="font-semibold text-[#57534E]">Shared Fabric / AOP Ref</label>
              <input
                value={sharedFabDraft}
                onChange={(e) => setSharedFabDraft(e.target.value)}
                placeholder="e.g. Same fabric & AOP as order 43914500"
                className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="font-semibold text-[#57534E]">Requested Shipment Window</label>
              <input
                value={reqWinDraft}
                onChange={(e) => setReqWinDraft(e.target.value)}
                placeholder="e.g. 29-10-26 TO 11-11-26"
                className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="font-semibold text-[#57534E]">Requested Days (+ vs PO Del)</label>
              <input
                type="number"
                value={reqDaysDraft}
                onChange={(e) => setReqDaysDraft(e.target.value)}
                placeholder="e.g. 59"
                className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 tabular-nums"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                disabled={savingMeta}
                onClick={handleSavePackagingMeta}
                className="w-full rounded-lg bg-[#161514] px-3 py-2 text-xs font-semibold text-white hover:bg-[#2F2D2A] disabled:opacity-50"
              >
                {savingMeta ? "Saving..." : "Save Packaging & Extension"}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] px-3 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A857C]">WGR / Intake</div>
              <div className="mt-0.5 font-semibold text-[#161514]">{style.wgr || "—"}</div>
            </div>
            <div className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] px-3 py-2.5 sm:col-span-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A857C]">Wiinvel / Packing Instructions</div>
              <div className="mt-0.5 font-medium text-[#161514]">
                {style.packaging_notes || style.packing_and_label_notes || "No packaging notes yet"}
              </div>
              {style.shared_fabric_ref && (
                <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-[#EEF2FF] px-2 py-0.5 text-[10px] font-semibold text-[#3730A3]">
                  Shared Fabric / AOP: {style.shared_fabric_ref}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] px-3 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A857C]">Requested Ship Window</div>
              <div className="mt-0.5 font-semibold text-[#161514]">
                {style.requested_shipment_window || "On PO schedule"}
              </div>
              {style.requested_extension_days != null && (
                <div className="mt-0.5 text-[11px] font-medium text-[#9E4742]">
                  {style.requested_extension_days > 0
                    ? `+${style.requested_extension_days} days past PO delivery`
                    : `${style.requested_extension_days} days vs PO delivery`}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Merchandising Handoff Banner when Test Sample is Sent -> Ready for Mass Production */}
      {style.merchandising_handoff_ready && style.status !== "cleared_for_mass_prod" && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C6DBCC] bg-[#EDF3EE] px-5 py-4">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-[#3F6951]">
              Test Sample Sent · Merchandising Milestone Reached
            </div>
            <p className="mt-0.5 text-sm text-[#2F4F3D]">
              All pre-production approvals through PP Sample &amp; Test Sample dispatch are complete. Ready to hand off to Mass Production.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={handleHandoffProduction}
              className="rounded-xl bg-[#1E1D1B] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#32302D]"
            >
              Hand Off to Mass Production
            </button>
          )}
        </section>
      )}

      {/* Pre-Start Buyer Input Readiness Checklist (PO · PDM · Artwork · Main Label · Trims Details) */}
      {style.inputs_readiness && (
        <section className="wt-card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534E]">
                Buyer Inputs Readiness
              </h2>
              <p className="text-[11px] text-[#8A857C]">
                Click any badge to update status (RECD / PENDING / TEST COPY) — work on Fit Sample & Yarn can start even while PO or Artwork is pending.
              </p>
            </div>
            {(style.pending_inputs_count || 0) > 0 ? (
              <span className="rounded-full bg-[#FBF6EC] px-2.5 py-0.5 text-xs font-semibold text-[#8E642A]">
                {style.pending_inputs_count} input{style.pending_inputs_count === 1 ? "" : "s"} pending from buyer
              </span>
            ) : (
              <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-xs font-semibold text-[#3F6951]">
                All 6 buyer inputs received
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            {(
              [
                ["po", "PO"],
                ["pdm", "PDM (Tech Pack)"],
                ["artwork", "Artwork"],
                ["layout", "Lay-out (Pack/Tag)"],
                ["main_label", "Main Label"],
                ["trims_details", "Trims Details"],
              ] as const
            ).map(([key, label]) => {
              const item = style.inputs_readiness?.[key] || { status: "recd", note: "" };
              const isRecd = item.status === "recd";
              const isTest = item.status === "test_copy";
              const isPending = item.status === "pending";
              const badgeLabel = isRecd ? "RECD" : isTest ? "TEST COPY" : isPending ? "PENDING" : "N/A";
              return (
                <div key={key} className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5]/80 p-3">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-semibold text-[#57534E]">{label}</span>
                    <button
                      type="button"
                      onClick={() => handleCycleInputStatus(key)}
                      title="Click to toggle status"
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                        isRecd
                          ? "bg-[#EDF3EE] text-[#3F6951]"
                          : isPending
                          ? "bg-[#FBF1F0] text-[#9E4742]"
                          : isTest
                          ? "bg-[#FBF6EC] text-[#8E642A]"
                          : "bg-[#F4F2EC] text-[#6B6860]"
                      }`}
                    >
                      {badgeLabel}
                    </button>
                  </div>
                  {editingInputKey === key ? (
                    <div className="mt-2 flex gap-1">
                      <input
                        value={inputNoteDraft}
                        onChange={(e) => setInputNoteDraft(e.target.value)}
                        placeholder="Add note..."
                        className="w-full rounded border border-[#E6E2D8] bg-white px-2 py-1 text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveInputNote(key)}
                        className="rounded bg-[#C96442] px-2 py-1 text-[10px] font-semibold text-white"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingInputKey(key);
                        setInputNoteDraft(item.note || "");
                      }}
                      className="mt-1.5 block w-full truncate text-left text-[11px] text-[#6B6860] hover:text-[#C96442]"
                      title={item.note || "Add note (e.g. WeTransfer expired)"}
                    >
                      {item.note || "+ Add note"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 1. ACTIVE / UNLOCKED PARALLEL TRACK STEPS */}
      {currentSteps.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#C96442]">
              Active Steps ({currentSteps.length}) — Parallel Tracks Unlocked
            </h2>
            <span className="text-xs text-[#6B6860]">
              Parallel factory tracks can run together; downstream gates unlock once dependencies pass.
            </span>
          </div>

          {currentSteps.map((cp) => {
            const stepIdx = enabledSteps.findIndex((c) => c.id === cp.id);
            const panelKind = activePanel?.cpId === cp.id ? activePanel.kind : null;
            const cws = cp.colorways || [];
            const isColorwayStep = cp.stage_key === "lab_dip" || cp.stage_key === "strike_off" || cws.length > 0;

            return (
              <div
                key={cp.id}
                id={`step-card-${cp.id}`}
                className="wt-card p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="rounded-md bg-[#F4F2EC] px-2 py-0.5 text-[11px] font-semibold text-[#57534E]">
                        Step {stepIdx}
                      </span>
                      <h3 className="font-serif text-2xl font-semibold text-[#141413]">{cp.stage_label}</h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          cp.timeline_color === "red"
                            ? "bg-[#FBF1F0] text-[#9E4742] ring-1 ring-[#E8C8C5]"
                            : cp.timeline_color === "orange" || cp.timeline_color === "amber"
                            ? "bg-[#FBF6EC] text-[#8E642A] ring-1 ring-[#E7D3AD]"
                            : "bg-[#EDF3EE] text-[#3F6951] ring-1 ring-[#CADCCB]"
                        }`}
                      >
                        {cp.timing_label}
                      </span>
                      {cp.revision_round > 1 && (
                        <span className="rounded-full bg-[#FBF1F0] px-2.5 py-0.5 text-xs font-semibold text-[#9E4742]">
                          Round {cp.revision_round}
                        </span>
                      )}
                      {cp.courier_awb && (() => {
                        const tk = buildCourierTrackUrl(cp.courier_awb);
                        return (
                          <a
                            href={tk.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-[#DCE6F5] bg-[#F2F7FD] px-2.5 py-0.5 text-[11px] font-semibold text-[#1E5AA8] hover:bg-[#E4EFFC]"
                          >
                            <Truck className="h-3 w-3" />
                            {tk.carrier}: {cp.courier_awb}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        );
                      })()}
                    </div>
                    {cp.remarks && <p className="mt-1.5 text-sm text-[#57534E]">{cp.remarks}</p>}
                    {(cp.round_log || []).length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {(cp.round_log || []).map((rl, rli) => (
                          <span
                            key={rli}
                            title={rl.note || `${rl.label} on ${rl.date}`}
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              rl.event === "approved"
                                ? "bg-[#EDF3EE] text-[#2E5E42]"
                                : rl.event === "commented"
                                ? "bg-[#FBF1F0] text-[#9E4742]"
                                : "bg-[#EEF2FF] text-[#3730A3]"
                            }`}
                          >
                            R{rl.round} · {rl.label} {rl.raw_date || (rl.date ? rl.date.slice(5) : "")}
                          </span>
                        ))}
                      </div>
                    )}
                    {cp.delay_reason_category && (
                      <p className="mt-2 rounded-lg bg-[#FBF1EC] px-3 py-2 text-xs text-[#9A3412]">
                        <strong>Delay reason ({cp.delay_reason_category}):</strong> {cp.delay_reason_note}
                        {cp.revised_eta ? ` · New target: ${formatDateNice(cp.revised_eta)}` : ""}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-[#6B6860]">Planned date:</span>
                    <input
                      type="date"
                      value={cp.target_date ? cp.target_date.slice(0, 10) : ""}
                      onChange={(e) => handleDateChange(cp, e.target.value)}
                      className="rounded-lg border border-[#E6E2D8] bg-[#FAF9F5] px-2.5 py-1.5 text-xs font-medium text-[#141413] outline-none focus:border-[#C96442]"
                    />
                  </div>
                </div>

                {/* Per-Colorway Shade Approval Matrix (fixes partial shade rejections!) */}
                {isColorwayStep && (
                  <div className="mt-4 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5]/80 p-4">
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#141413]">
                        <Palette className="h-3.5 w-3.5 text-[#C96442]" />
                        Colorway Shade Matrix ({cws.filter((x) => x.status === "approved").length}/{cws.length} approved)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          value={newColorName}
                          onChange={(e) => setNewColorName(e.target.value)}
                          placeholder="Add shade..."
                          className="w-28 rounded-lg border border-[#E6E2D8] bg-white px-2 py-1 text-[11px]"
                        />
                        <input
                          value={newPantone}
                          onChange={(e) => setNewPantone(e.target.value)}
                          placeholder="Pantone"
                          className="w-20 rounded-lg border border-[#E6E2D8] bg-white px-2 py-1 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            if (!newColorName.trim()) return;
                            await api.addColorway(cp.id, { color_name: newColorName, pantone_code: newPantone });
                            setNewColorName("");
                            setNewPantone("");
                            await load();
                          }}
                          className="rounded-lg bg-[#141413] px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          + Add
                        </button>
                      </div>
                    </div>

                    {cws.length > 0 && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {cws.map((cw) => (
                          <div
                            key={cw.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#E6E2D8] bg-white px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-[#141413]">{cw.color_name}</span>
                              {cw.pantone_code && <span className="ml-1.5 text-[11px] text-[#8A857C]">({cw.pantone_code})</span>}
                              <span className="ml-2 text-[10px] font-medium text-[#6B6860]">R{cw.round_number}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                                  cw.status === "approved"
                                    ? "bg-[#EDF3EE] text-[#3F6951]"
                                    : cw.status === "rejected"
                                    ? "bg-[#FBF1F0] text-[#9E4742]"
                                    : "bg-[#F4F2EC] text-[#57534E]"
                                }`}
                              >
                                {cw.status}
                              </span>
                              {cw.status !== "approved" && (
                                <button
                                  type="button"
                                  onClick={() => handleColorwayStatus(cw, "approved")}
                                  className="rounded bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951] hover:bg-[#DFECE2]"
                                >
                                  Approve
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleColorwayStatus(cw, "rejected")}
                                className="rounded bg-[#FBF1F0] px-2 py-0.5 text-[10px] font-semibold text-[#9E4742] hover:bg-[#F4DFDD]"
                              >
                                Reject
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Outside Vendor Selector + Multi-Vendor Process Partners */}
                <div className="mt-4">{renderVendorPicker(cp, false)}</div>

                {/* Proof Photos */}
                {cp.photos.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2.5">
                    {cp.photos.map((ph) => (
                      <button
                        key={ph.id}
                        type="button"
                        onClick={() => setLightboxUrl(mediaUrl(ph.public_url))}
                        className="flex items-center gap-2.5 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-1.5 pr-3 text-left hover:border-[#C96442]"
                      >
                        <img src={mediaUrl(ph.public_url)} alt={ph.caption} className="h-12 w-16 rounded-lg object-cover" />
                        <div className="text-[11px]">
                          <div className="font-semibold text-[#141413]">{(ph.photo_type || "proof").replace("_", " ").toUpperCase()}</div>
                          <div className="max-w-[160px] truncate text-[#6B6860]">{ph.caption || ph.original_filename}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Primary & Secondary Actions (Supports 2-step Sent -> Approved on sample stages!) */}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#EFECE4] pt-4">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {cp.is_sample_stage && cp.status !== "waiting_external" && (
                      <button
                        onClick={() => handleMarkSampleSent(cp)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#C96442] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#B55333]"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Mark Sent to Buyer / Lab
                      </button>
                    )}
                    <button
                      onClick={() => setActivePanel(panelKind === "photo" ? null : { cpId: cp.id, kind: "photo" })}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                        cp.is_sample_stage && cp.status !== "waiting_external"
                          ? "border border-[#E6E2D8] bg-white text-[#141413] hover:border-[#C96442]"
                          : "bg-[#C96442] text-white hover:bg-[#B55333]"
                      }`}
                    >
                      <Camera className="h-4 w-4" />
                      {cp.is_sample_stage
                        ? cp.status === "waiting_external"
                          ? "Add Proof & Record Approval"
                          : "Add Photo / Courier Slip"
                        : "Add Proof Photo & Complete Step"}
                    </button>
                    {cp.photo_count > 0 && (
                      <button
                        type="button"
                        onClick={() => handleCompleteStep(cp)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E1D1B] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#32302D]"
                      >
                        <Check className="h-4 w-4" />
                        {cp.is_sample_stage ? "Record Buyer Approval" : "Mark Step Complete"}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-[#6B6860]">
                    <button
                      onClick={() => {
                        setRemarkText(cp.remarks || "");
                        setActivePanel(panelKind === "note" ? null : { cpId: cp.id, kind: "note" });
                      }}
                      className="hover:text-[#C96442]"
                    >
                      Note / Voice
                    </button>
                    <button onClick={() => handleMarkAwDetails(cp)} className="hover:text-[#C96442]">
                      {cp.status === "awaiting_details" ? "Details received" : "A/W Details"}
                    </button>
                    {!cp.is_sample_stage && (
                      <button onClick={() => handleToggleExternalWait(cp)} className="hover:text-[#C96442]">
                        {cp.clock_mode === "external" ? "Resume internal clock" : "Waiting on vendor/buyer"}
                      </button>
                    )}
                    <button
                      onClick={() => setActivePanel(panelKind === "delay" ? null : { cpId: cp.id, kind: "delay" })}
                      className="hover:text-[#C96442]"
                    >
                      Log delay reason
                    </button>
                    {(cp.stage_key === "lab_dip" || cp.stage_key === "strike_off" || cp.is_optional) && (
                      <button onClick={() => handleMarkNotApplicable(cp)} className="hover:text-[#141413]">
                        Mark N/A
                      </button>
                    )}
                    {cp.supports_rejection_loop && (
                      <button
                        onClick={() => setActivePanel(panelKind === "reject" ? null : { cpId: cp.id, kind: "reject" })}
                        className="hover:text-[#B91C1C]"
                      >
                        Buyer rejected
                      </button>
                    )}
                  </div>
                </div>

                {/* Expandable Inline Panels */}
                {panelKind === "photo" && (
                  <div className="mt-4 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-4 text-xs">
                    <div className="mb-3 font-semibold text-[#141413]">
                      Upload proof photo (DC, fabric swatch, or courier slip) for {cp.stage_label}
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      {(() => {
                        const stageOpts = getProofTypesForStage(cp.stage_key, cp.stage_label);
                        const currentVal = stageOpts.some((o) => o.value === photoType) ? photoType : stageOpts[0].value;
                        return (
                          <select
                            value={currentVal}
                            onChange={(e) => setPhotoType(e.target.value)}
                            className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2 font-medium"
                          >
                            {stageOpts.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        );
                      })()}
                      <input value={photoAwb} onChange={(e) => setPhotoAwb(e.target.value)} placeholder="DC number or AWB" className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                      <input value={photoCaption} onChange={(e) => setPhotoCaption(e.target.value)} placeholder="Short note (optional)" className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2.5">
                      {cp.is_sample_stage && cp.status !== "waiting_external" && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#C96442] px-4 py-2 font-semibold text-white hover:bg-[#B55333]">
                          <Send className="h-3.5 w-3.5" />
                          Upload Proof & Mark Sent
                          <input
                            type="file"
                            accept="image/*,.pdf"
                            capture={settings?.live_camera_only ? "environment" : undefined}
                            className="hidden"
                            onChange={(e) => handlePhotoUpload(cp, e.target.files?.[0] || null, "waiting_external")}
                          />
                        </label>
                      )}
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#1E1D1B] px-4 py-2 font-semibold text-white transition hover:bg-[#32302D]">
                        <Camera className="h-3.5 w-3.5" />
                        {cp.is_sample_stage ? "Upload Proof & Record Approval" : "Upload Photo & Complete"}
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          capture={settings?.live_camera_only ? "environment" : undefined}
                          className="hidden"
                          onChange={(e) => handlePhotoUpload(cp, e.target.files?.[0] || null, "approved")}
                        />
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-4 py-2 font-semibold text-[#141413]">
                        Attach Photo Only
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          capture={settings?.live_camera_only ? "environment" : undefined}
                          className="hidden"
                          onChange={(e) => handlePhotoUpload(cp, e.target.files?.[0] || null, "")}
                        />
                      </label>
                      <button onClick={() => setActivePanel(null)} className="ml-auto text-[#6B6860]">Cancel</button>
                    </div>
                  </div>
                )}

                {panelKind === "note" && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-3 text-xs">
                    <input value={remarkText} onChange={(e) => setRemarkText(e.target.value)} placeholder="Type or dictate update..." className="min-w-[200px] flex-1 rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                    <select value={voiceLang} onChange={(e) => setVoiceLang(e.target.value as "en-IN" | "ta-IN")} className="rounded-lg border border-[#E6E2D8] bg-white px-2 py-2">
                      <option value="en-IN">English</option>
                      <option value="ta-IN">தமிழ்</option>
                    </select>
                    <button
                      onClick={() => startVoiceDictation(voiceLang, (t) => setRemarkText((p) => (p ? `${p} ${t}` : t)), (err) => flash("err", err))}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white px-3 py-2 font-semibold text-[#C96442]"
                    >
                      <Mic className="h-3.5 w-3.5" /> Speak
                    </button>
                    <button
                      onClick={async () => {
                        await api.updateCheckpoint(cp.id, { remarks: remarkText, actor_id: actorId });
                        setActivePanel(null);
                        flash("ok", "Note saved.");
                        await load();
                      }}
                      className="rounded-lg bg-[#C96442] px-4 py-2 font-semibold text-white"
                    >
                      Save
                    </button>
                  </div>
                )}

                {panelKind === "delay" && (
                  <div className="mt-4 space-y-2.5 rounded-xl border border-[#EAD4C8] bg-[#FBF1EC] p-4 text-xs">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <select value={delayCat} onChange={(e) => setDelayCat(e.target.value)} className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2 font-medium">
                        {DELAY_REASONS.map((r) => (<option key={r} value={r}>{r}</option>))}
                      </select>
                      <input value={delayNote} onChange={(e) => setDelayNote(e.target.value)} placeholder="Explain what caused the delay..." className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                      <input type="date" value={delayEta} onChange={(e) => setDelayEta(e.target.value)} className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setActivePanel(null)} className="px-3 py-1.5 text-[#6B6860]">Cancel</button>
                      <button
                        onClick={async () => {
                          if (!delayNote.trim()) return flash("err", "Please describe the delay.");
                          await api.submitDelayReason(cp.id, {
                            delay_reason_category: delayCat,
                            delay_reason_note: delayNote,
                            revised_eta: delayEta || undefined,
                            actor_id: actorId,
                          });
                          setDelayNote("");
                          setActivePanel(null);
                          flash("ok", "Delay reason logged.");
                          await load();
                        }}
                        className="rounded-lg bg-[#C96442] px-4 py-1.5 font-semibold text-white"
                      >
                        Save Reason
                      </button>
                    </div>
                  </div>
                )}

                {panelKind === "reject" && (
                  <div className="mt-4 space-y-2.5 rounded-xl border border-[#E7C7C4] bg-[#FBF2F1] p-4 text-xs">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Buyer rejection note..." className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2 sm:col-span-2" />
                      <input type="date" value={rejectDate} onChange={(e) => setRejectDate(e.target.value)} className="rounded-lg border border-[#E6E2D8] bg-white px-3 py-2" />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setActivePanel(null)} className="px-3 py-1.5 text-[#6B6860]">Cancel</button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!rejectReason.trim()) return flash("err", "Enter buyer feedback.");
                          await api.rejectCheckpoint(cp.id, { reason: rejectReason, new_target_date: rejectDate || undefined, actor_id: actorId });
                          setRejectReason("");
                          setActivePanel(null);
                          flash("ok", `Started Round ${cp.revision_round + 1}.`);
                          await load();
                        }}
                        className="rounded-lg bg-[#A64D48] px-4 py-1.5 font-semibold text-white hover:bg-[#8E3F3A]"
                      >
                        Reopen Step
                      </button>
                    </div>
                  </div>
                )}

                {/* Shared Step Comments Thread (CEO / Manager / Merchandiser) */}
                {renderStepComments(cp, true)}
              </div>
            );
          })}
        </section>
      )}

      {/* 2. MINIMIZABLE COMPLETED STEPS */}
      {completedSteps.length > 0 && (
        <section className="wt-card overflow-hidden">
          <button
            type="button"
            onClick={() => setCompletedSectionOpen((o) => !o)}
            className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-4 text-left transition hover:bg-white/60"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EDF3EE] text-[#3F6951]">
                  <Check className="h-3.5 w-3.5 stroke-[2.4]" />
                </span>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#5B5852]">
                  Completed Steps ({completedSteps.length})
                </h2>
              </div>
              {!completedSectionOpen && (
                <div className="flex flex-wrap gap-1.5 pl-8">
                  {completedSteps.map((cp) => (
                    <span
                      key={cp.id}
                      className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-medium text-[#3F6951]"
                    >
                      <Check className="h-2.5 w-2.5" />
                      {cp.stage_label}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[#ECEAE4] bg-white/90 px-3 py-1.5 text-xs font-semibold text-[#5B5852]">
              {completedSectionOpen ? "Minimize" : "Show details"}
              {completedSectionOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </span>
          </button>

          {completedSectionOpen && (
            <div className="divide-y divide-[#F1EFEA] border-t border-[#F1EFEA]">
              {completedSteps.map((cp) => {
                const stepIdx = enabledSteps.findIndex((x) => x.id === cp.id);
                const isExpanded = expandedDoneId === cp.id;
                return (
                  <div key={cp.id} id={`step-card-${cp.id}`} className="px-5 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setExpandedDoneId(isExpanded ? null : cp.id)}
                        className="flex flex-1 items-center gap-3 text-left"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EDF3EE] text-[#3F6951]">
                          <Check className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-xs text-[#8C8880]">Step {stepIdx}</span>
                            <span className="font-semibold text-[#161514]">{cp.stage_label}</span>
                            <span className="text-xs font-medium text-[#4B755D]">· {cp.timing_label}</span>
                            {cp.vendor && <span className="text-xs text-[#6B6860]">· {cp.vendor.name}</span>}
                          </div>
                          {cp.remarks && <p className="mt-0.5 truncate text-xs text-[#6B6860]">{cp.remarks}</p>}
                        </div>
                      </button>

                      <div className="flex items-center gap-2">
                        {cp.photos.map((ph) => (
                          <button
                            key={ph.id}
                            type="button"
                            onClick={() => setLightboxUrl(mediaUrl(ph.public_url))}
                            className="h-9 w-12 overflow-hidden rounded-lg border border-[#E6E2D8] hover:border-[#D4673A]"
                            title={ph.caption || ph.original_filename}
                          >
                            <img src={mediaUrl(ph.public_url)} alt={ph.caption} className="h-full w-full object-cover" />
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setOpenCommentsIds((p) => ({ ...p, [cp.id]: !p[cp.id] }))}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#ECEAE4] bg-white px-2.5 py-1 text-[11px] font-medium text-[#5B5852] transition hover:border-[#D4673A]/50 hover:text-[#D4673A]"
                        >
                          <MessageSquare className="h-3 w-3" />
                          {(cp.comments || []).length > 0 ? `Comments (${cp.comments?.length})` : "Comment"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedDoneId(isExpanded ? null : cp.id)}
                          className="p-1 text-[#8C8880] hover:text-[#161514]"
                        >
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    {renderStepComments(cp, false)}

                    {isExpanded && (
                      <div className="mt-3 space-y-2 border-t border-[#F1EFEA] pt-3 text-xs text-[#5B5852]">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>
                              Completed by <strong>{cp.completed_by_name || "Staff"}</strong>
                              {cp.completed_at && ` on ${formatDateNice(cp.completed_at)}`}
                            </span>
                            {cp.courier_awb && (() => {
                              const tk = buildCourierTrackUrl(cp.courier_awb);
                              return (
                                <a
                                  href={tk.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 rounded-full border border-[#DCE6F5] bg-[#F2F7FD] px-2 py-0.5 text-[11px] font-semibold text-[#1E5AA8] hover:bg-[#E4EFFC]"
                                >
                                  <Truck className="h-3 w-3" />
                                  Track AWB {cp.courier_awb}
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              );
                            })()}
                          </div>
                          {cp.supports_rejection_loop && (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.rejectCheckpoint(cp.id, { reason: "Reopened after buyer revision feedback", actor_id: actorId });
                                flash("ok", `Reopened ${cp.stage_label} for Round ${cp.revision_round + 1}.`);
                                await load();
                                onRefreshParent();
                              }}
                              className="inline-flex items-center gap-1 font-semibold text-[#9E4742] hover:underline"
                            >
                              <RotateCcw className="h-3 w-3" /> Buyer rejected — reopen step
                            </button>
                          )}
                        </div>
                        {(cp.round_log || []).length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {(cp.round_log || []).map((rl, rli) => (
                              <span
                                key={rli}
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  rl.event === "approved"
                                    ? "bg-[#EDF3EE] text-[#2E5E42]"
                                    : rl.event === "commented"
                                    ? "bg-[#FBF1F0] text-[#9E4742]"
                                    : "bg-[#EEF2FF] text-[#3730A3]"
                                }`}
                              >
                                R{rl.round} · {rl.label} {rl.raw_date || (rl.date ? rl.date.slice(5) : "")}
                              </span>
                            ))}
                          </div>
                        )}
                        {(cp.colorways || []).length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {(cp.colorways || []).map((cw) => (
                              <span key={cw.id} className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-medium text-[#3F6951]">
                                {cw.color_name} · {cw.status} (R{cw.round_number})
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 3. DOWNSTREAM LOCKED GATES */}
      {lockedSteps.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#8A857C]">
            Downstream Gates ({lockedSteps.length}) — Locked Until Dependencies Pass
          </h2>
          <div className="divide-y divide-[#EFECE4] overflow-hidden rounded-2xl border border-[#E6E2D8] bg-white/80">
            {lockedSteps.map((cp) => {
              const stepIdx = enabledSteps.findIndex((x) => x.id === cp.id);
              return (
                <div
                  key={cp.id}
                  id={`step-card-${cp.id}`}
                  className="px-5 py-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F4F2EC] text-[#8A857C]">
                        <Lock className="h-3 w-3" />
                      </span>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[#8A857C]">Step {stepIdx}</span>
                          <span className="text-sm font-medium text-[#57534E]">{cp.stage_label}</span>
                          <span className="text-[11px] text-[#A39E95]">· {cp.locked_reason || "Upcoming"}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      {renderVendorPicker(cp, true)}
                      <input
                        type="date"
                        value={cp.target_date ? cp.target_date.slice(0, 10) : ""}
                        onChange={(e) => handleDateChange(cp, e.target.value)}
                        title="Plan target date"
                        className="rounded-lg border border-[#E6E2D8] bg-white px-2 py-1 text-[11px] text-[#57534E]"
                      />
                      <button
                        type="button"
                        onClick={() => setOpenCommentsIds((p) => ({ ...p, [cp.id]: !p[cp.id] }))}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#ECEAE4] bg-white px-2.5 py-1 text-[11px] font-medium text-[#5B5852] transition hover:border-[#D4673A]/50 hover:text-[#D4673A]"
                      >
                        <MessageSquare className="h-3 w-3" />
                        {(cp.comments || []).length > 0 ? `Comments (${cp.comments?.length})` : "Comment"}
                      </button>
                    </div>
                  </div>
                  {renderStepComments(cp, false)}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Optional Collapsible Factory Production Schedule (Post-Merchandising Cols V–AE from CEO Sheet) */}
      <section className="rounded-2xl border border-[#DCE3EC] bg-white">
        <button
          type="button"
          onClick={() => setShowFactorySchedule(!showFactorySchedule)}
          className="flex w-full items-center justify-between px-6 py-4 text-left"
        >
          <div className="flex items-center gap-2.5">
            <Factory className="h-4 w-4 text-[#475569]" />
            <div>
              <h2 className="font-serif text-base font-semibold text-[#141413]">
                Factory Production Schedule <span className="font-sans text-xs font-normal text-[#64748B]">(Optional · Post-Merchandising Reference)</span>
              </h2>
              <p className="text-xs text-[#6B6860]">
                Fabric In-House Plan → Fabric Inspection → Size Set → PCD → Printing/Emb → Sewing → Finishing → Final Inspection → ETD
                {Object.keys(style.factory_schedule || {}).length > 0 && (
                  <span className="ml-2 font-semibold text-[#334155]">
                    · {Object.keys(style.factory_schedule || {}).length} milestone(s) filled
                  </span>
                )}
              </p>
            </div>
          </div>
          {showFactorySchedule ? <ChevronUp className="h-4 w-4 text-[#6B6860]" /> : <ChevronDown className="h-4 w-4 text-[#6B6860]" />}
        </button>

        {showFactorySchedule && (
          <div className="space-y-3 border-t border-[#E8EDF3] px-6 py-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#64748B]">
                Kept separate from your core Pre-Production Merchandising steps (PO → Test Sample) and synced directly with the CEO Master Excel Export.
              </span>
              <button
                type="button"
                onClick={() => setEditingFactorySched((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#334155] hover:bg-[#F8FAFC]"
              >
                <Edit3 className="h-3 w-3" /> {editingFactorySched ? "Cancel" : "Edit Dates"}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
              {(
                [
                  ["fabric_inhouse_plan", "Fabric In-House Plan"],
                  ["fabric_inspection", "Fabric Inspection"],
                  ["sizeset", "Size Set"],
                  ["pcd", "PCD (Cut Date)"],
                  ["printing_embroidery", "Printing / Embroidery"],
                  ["hand_emb_stone", "Hand Emb / Stone"],
                  ["sewing", "Sewing"],
                  ["finishing", "Finishing"],
                  ["final_inspection", "Final Inspection"],
                  ["etd", "ETD"],
                ] as const
              ).map(([k, lbl]) => {
                const val = (editingFactorySched ? factorySchedDraft[k] : style.factory_schedule?.[k]) || "";
                return (
                  <div key={k} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">{lbl}</div>
                    {editingFactorySched ? (
                      <input
                        value={val}
                        onChange={(e) => setFactorySchedDraft((prev) => ({ ...prev, [k]: e.target.value }))}
                        placeholder="YYYY-MM-DD or N/A"
                        className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-2 py-1 text-xs font-medium text-[#0F172A]"
                      />
                    ) : (
                      <div className={`mt-1 text-sm font-semibold tabular-nums ${val === "N/A" ? "text-[#94A3B8]" : "text-[#0F172A]"}`}>
                        {val || "—"}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {editingFactorySched && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={savingFactorySched}
                  onClick={handleSaveFactorySchedule}
                  className="rounded-xl bg-[#1E293B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#334155] disabled:opacity-50"
                >
                  {savingFactorySched ? "Saving..." : "Save Factory Schedule"}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Order Specs, Split Shipments & Buyer Rules */}
      <section className="rounded-2xl border border-[#E6E2D8] bg-white">
        <button
          type="button"
          onClick={() => setShowOrderDetails(!showOrderDetails)}
          className="flex w-full items-center justify-between px-6 py-4 text-left"
        >
          <div>
            <h2 className="font-serif text-lg font-semibold text-[#141413]">Order Details, Split Shipments & Buyer Rules</h2>
            <p className="text-xs text-[#6B6860]">
              Fabric, colors, sizes, {(style.sub_pos || []).length} shipment split(s), {(style.penalty_warnings || []).length} buyer rule(s)
            </p>
          </div>
          {showOrderDetails ? <ChevronUp className="h-4 w-4 text-[#6B6860]" /> : <ChevronDown className="h-4 w-4 text-[#6B6860]" />}
        </button>

        {showOrderDetails && (
          <div className="space-y-4 border-t border-[#EFECE4] px-6 py-5 text-xs">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5 rounded-xl bg-[#FAF9F5] p-4">
                <div className="font-semibold text-[#141413]">Technical Specifications</div>
                <div><strong>Fabric:</strong> {style.fabric_description || "—"}</div>
                <div><strong>Colors:</strong> {(style.colors || []).join(", ") || "—"}</div>
                <div><strong>Sizes:</strong> {(style.sizes || []).join(", ") || "—"}</div>
                <div><strong>Port / Incoterms:</strong> {style.port_of_loading || "—"} · {style.forwarder || "—"}</div>
                <div><strong>Payment:</strong> {style.payment_terms || "—"}</div>
                {style.testing_requirements && <div><strong>Testing:</strong> {style.testing_requirements}</div>}
                {style.packing_and_label_notes && <div><strong>Packing:</strong> {style.packing_and_label_notes}</div>}
              </div>

              <div className="space-y-2 rounded-xl border border-[#E8C8C5] bg-[#FBF2F1]/70 p-4">
                <div className="font-semibold text-[#9E4742]">Buyer Compliance &amp; Penalty Clauses</div>
                {(style.penalty_warnings || []).length === 0 ? (
                  <p className="text-[#6B6860]">No penalty clauses flagged.</p>
                ) : (
                  (style.penalty_warnings || []).map((w, i) => (
                    <div key={i}>
                      <div className="font-semibold text-[#141413]">{w.title}</div>
                      <div className="text-[#57534E]">{w.clause}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {(style.sub_pos || []).length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-[#E6E2D8]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF9F5] text-[#6B6860]">
                    <tr>
                      <th className="px-3 py-2">Sub-PO</th>
                      <th className="px-3 py-2">Destination</th>
                      <th className="px-3 py-2">Ship Date</th>
                      <th className="px-3 py-2 text-right">Pieces</th>
                      <th className="px-3 py-2 text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE4]">
                    {(style.sub_pos || []).map((sp) => (
                      <tr key={sp.id}>
                        <td className="px-3 py-2 font-semibold text-[#141413]">{sp.sub_po_number}</td>
                        <td className="px-3 py-2 text-[#57534E]">{sp.destination}</td>
                        <td className="px-3 py-2 tabular-nums">{sp.shipment_date || "—"}</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{sp.total_pieces.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatMoney(sp.net_value, style.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(style.revisions || []).length > 0 && (
              <div className="rounded-xl border border-[#EAD4C8] bg-[#FBF1EC]/70 p-4">
                <div className="mb-2 font-semibold text-[#C96442]">PO Revision History</div>
                {(style.revisions || []).map((r) => (
                  <div key={r.id} className="mb-2 last:mb-0">
                    <div className="font-semibold text-[#141413]">
                      Rev {r.from_revision} → {r.to_revision} ({r.source_filename})
                    </div>
                    <ul className="mt-1 list-disc pl-4 text-[#57534E]">
                      {r.diffs.map((d, i) => (
                        <li key={i}>
                          <strong>{d.label}:</strong> {String(d.old_value)} → {String(d.new_value)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* FLOATING BOTTOM-RIGHT QUICK CONTACT BAR (Call · WhatsApp · Message Responsible Staff) */}
      <div className="fixed bottom-12 right-5 z-40 flex flex-col items-end gap-2">
        {msgPopoverOpen && (
          <div className="w-80 rounded-2xl border border-[#E6E2D8] bg-white p-4 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-xs font-semibold text-[#141413]">Message {staffName}</div>
              <button onClick={() => setMsgPopoverOpen(false)} className="text-[#8A857C] hover:text-[#141413]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={3}
              value={directMsg}
              onChange={(e) => setDirectMsg(e.target.value)}
              placeholder={`Ask ${staffName.split(" ")[0]} for an update on ${primaryCurrent?.stage_label || "this style"}...`}
              className="w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-2.5 text-xs outline-none focus:border-[#C96442]"
            />
            <div className="mt-2 flex items-center justify-between">
              <span className="text-[10px] text-[#8A857C]">Sends App Push + WhatsApp</span>
              <button
                disabled={sendingMsg}
                onClick={handleSendDirectMessage}
                className="inline-flex items-center gap-1 rounded-lg bg-[#C96442] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B55333]"
              >
                <Send className="h-3 w-3" /> {sendingMsg ? "Sending..." : "Send"}
              </button>
            </div>
          </div>
        )}

        <div className="wt-glass-pill flex items-center gap-1.5 rounded-full px-2.5 py-1.5">
          <span className="hidden pl-2 pr-1 text-xs font-semibold text-[#161514] sm:inline">{staffName}</span>
          {staffPhone && (
            <a
              href={`tel:${staffPhone}`}
              title={`Call ${staffName}`}
              className="inline-flex items-center gap-1 rounded-full bg-[#1E1D1B] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#32302D]"
            >
              <Phone className="h-3.5 w-3.5" />
              Call
            </a>
          )}
          {staffWaDigits && (
            <a
              href={`https://wa.me/${staffWaDigits}?text=${waText}`}
              target="_blank"
              rel="noreferrer"
              title={`WhatsApp ${staffName}`}
              className="inline-flex items-center gap-1 rounded-full bg-[#4B755D] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#3D614D]"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              WhatsApp
            </a>
          )}
          {canManage && primaryCurrent && (
            <button
              type="button"
              onClick={() => setMsgPopoverOpen(!msgPopoverOpen)}
              title={`Send in-app message to ${staffName}`}
              className="inline-flex items-center gap-1 rounded-full bg-[#D4673A] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#BE552B]"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Message
            </button>
          )}
        </div>
      </div>

      {/* Side-by-Side Original Buyer Tech Pack / Artwork Page Verification Modal */}
      {pdfViewerPage !== null && style.has_stored_pdf && (
        <div
          onClick={() => setPdfViewerPage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/70 p-3 backdrop-blur-sm sm:p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-[#E6E2D8] bg-[#FAF9F6] shadow-2xl"
          >
            {/* Modal Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6E2D8] bg-white px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div>
                  <div className="text-sm font-bold text-[#161514]">
                    Verify Original Tech Pack &amp; Artwork — {style.style_code}
                  </div>
                  <div className="text-[11px] text-[#64615B]">
                    {style.buyer_name} · {style.source_filename || `PO ${style.po_number}`} · Page {pdfViewerPage} of {style.pdf_page_count || pdfViewerPage}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded-xl border border-[#E2DDD3] bg-[#FAF9F6] p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    disabled={pdfViewerPage <= 1}
                    onClick={() => setPdfViewerPage((p) => (p && p > 1 ? p - 1 : 1))}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[#161514] transition hover:bg-white disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Prev
                  </button>
                  <span className="px-2.5 tabular-nums text-[#5B5852]">
                    p.{pdfViewerPage} / {style.pdf_page_count || pdfViewerPage}
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(style.pdf_page_count && pdfViewerPage >= style.pdf_page_count)}
                    onClick={() =>
                      setPdfViewerPage((p) => {
                        const cur = p || 1;
                        return style.pdf_page_count ? Math.min(cur + 1, style.pdf_page_count) : cur + 1;
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[#161514] transition hover:bg-white disabled:opacity-40"
                  >
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <a
                  href={api.poPdfUrl(style.po_id)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#DC5F30] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#C25427]"
                >
                  Open Full PDF <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  onClick={() => setPdfViewerPage(null)}
                  className="rounded-xl border border-[#E2DDD3] bg-white p-1.5 text-[#5B5852] transition hover:text-[#161514]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Quick Page Jump Pills (This Style's Pages) */}
            {(style.style_pdf_pages || []).length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#EFECE4] bg-[#F5F2EC] px-5 py-2 text-[11px]">
                <span className="mr-1 font-bold text-[#3A3733]">This Style&apos;s Pages:</span>
                {(style.style_pdf_pages || []).map((pn) => (
                  <button
                    key={pn}
                    type="button"
                    onClick={() => setPdfViewerPage(pn)}
                    className={`rounded-lg px-2.5 py-0.5 font-semibold tabular-nums transition ${
                      pdfViewerPage === pn
                        ? "bg-[#DC5F30] text-white"
                        : "bg-white text-[#5B5852] ring-1 ring-[#E2DDD3] hover:text-[#DC5F30]"
                    }`}
                  >
                    p.{pn}
                  </button>
                ))}
              </div>
            )}

            {/* Split Body: Left = Original Rendered Buyer Page, Right = Extracted Details Checklist */}
            <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[1fr_340px]">
              <div className="flex items-start justify-center overflow-auto bg-[#ECE9E2] p-4">
                <img
                  key={`${style.po_id}-${pdfViewerPage}`}
                  src={api.poPdfPageUrl(style.po_id, pdfViewerPage)}
                  alt={`Original buyer PDF page ${pdfViewerPage}`}
                  className="max-w-full rounded-xl bg-white shadow-lg ring-1 ring-black/10"
                />
              </div>

              <div className="space-y-4 overflow-y-auto border-t border-[#E6E2D8] bg-white p-4 text-xs lg:border-l lg:border-t-0">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#2F2D2A]">
                    Extracted Summary ({style.style_code})
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#64615B]">
                    Compare directly with the original sheet on the left.
                  </p>
                </div>

                <div className="rounded-xl bg-[#FAF9F6] p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#64615B]">Fabric &amp; Sizes</div>
                  <div className="mt-1 font-medium text-[#161514]">{style.fabric_description || "—"}</div>
                  {style.sample_size && (
                    <div className="mt-1 text-[11px] text-[#DC5F30] font-semibold">Sample Size: {style.sample_size}</div>
                  )}
                </div>

                {(style.artwork_specs || []).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#64615B]">
                      Artwork, Print Sizes &amp; Pantone ({style.artwork_specs?.length})
                    </div>
                    {(style.artwork_specs || []).map((a, i) => (
                      <div key={i} className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] p-2.5">
                        <div className="flex items-center justify-between gap-1 font-semibold text-[#161514]">
                          <span>{a.placement || a.combo}</span>
                          {a.page_number && (
                            <button
                              type="button"
                              onClick={() => setPdfViewerPage(a.page_number!)}
                              className="rounded bg-[#FFF3EC] px-1.5 py-0.5 text-[10px] text-[#C25427] hover:bg-[#DC5F30] hover:text-white"
                            >
                              p.{a.page_number}
                            </button>
                          )}
                        </div>
                        {a.print_type && <div className="text-[11px] text-[#DC5F30]">{a.print_type}</div>}
                        {a.dimensions && <div className="mt-0.5 font-semibold text-[#161514]">Size: {a.dimensions}</div>}
                        {a.placement_measurements && (
                          <div className="text-[11px] text-[#2F5941]">Placement: {a.placement_measurements}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {(style.trims_bom || []).length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#64615B]">
                      Trims &amp; Labels ({style.trims_bom?.length})
                    </div>
                    {(style.trims_bom || []).slice(0, 10).map((t, i) => (
                      <div key={i} className="flex justify-between gap-2 rounded-lg bg-[#FAF9F6] px-2.5 py-1.5 text-[11px]">
                        <span className="font-medium text-[#161514]">{t.description}</span>
                        {t.code && <span className="font-mono text-[10px] text-[#64615B]">{t.code}</span>}
                      </div>
                    ))}
                  </div>
                )}

                {(style.compliance_checklist || []).length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#64615B]">
                      Safety &amp; Compliance ({style.compliance_checklist?.length})
                    </div>
                    {(style.compliance_checklist || []).slice(0, 8).map((c, i) => (
                      <div key={i} className="rounded-lg bg-[#FFF8F4] px-2.5 py-1.5 text-[11px]">
                        <div className="font-semibold text-[#161514]">{c.title}</div>
                        <div className="line-clamp-2 text-[10px] text-[#64615B]">{c.detail}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Garment Flat & Proof Photo Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/65 p-4 backdrop-blur-md"
        >
          <div className="relative max-w-3xl overflow-hidden rounded-3xl border border-white/60 bg-white/95 p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute right-5 top-5 rounded-full bg-[#161514]/80 p-1.5 text-white transition hover:bg-[#161514]"
            >
              <X className="h-4 w-4" />
            </button>
            <img src={lightboxUrl} alt="Garment flat or checkpoint proof" className="max-h-[82vh] w-full rounded-2xl bg-white object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}
