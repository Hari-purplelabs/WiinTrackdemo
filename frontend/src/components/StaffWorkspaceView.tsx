"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  BookOpen,
  CalendarClock,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  CloudOff,
  ExternalLink,
  FileText,
  GraduationCap,
  Layers,
  MapPin,
  MessageSquare,
  Mic,
  Navigation,
  Package,
  Phone,
  RefreshCw,
  Ruler,
  Send,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trophy,
} from "lucide-react";
import type {
  AppSettingsData,
  CeoQuickTaskItem,
  MerchandiserHandoverItem,
  StaffTaskCard,
  StaffWorkspaceData,
  StyleItem,
  UserItem,
} from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { registerWebPushServiceWorker, startVoiceDictation } from "@/lib/native";
import { formatProofTypeLabel, getProofTypesForStage } from "@/lib/proofTypes";
import TimelineBar from "@/components/TimelineBar";
import BuyerLogoBadge from "@/components/BuyerLogoBadge";
import HandoverClassroomModal from "@/components/HandoverClassroomModal";
import WaitingExternalView from "@/components/WaitingExternalView";
import TeamCommsView from "@/components/TeamCommsView";
import { useComms } from "@/components/CommsProvider";
import {
  dataUrlToFile,
  enqueueOfflinePhoto,
  getOfflineQueue,
  removeQueuedItem,
  type QueuedPhotoUpload,
} from "@/lib/offlineQueue";

interface Props {
  users: UserItem[];
  styles?: StyleItem[];
  selectedStaffId: number;
  canSwitchStaff?: boolean;
  onSelectStaff: (id: number) => void;
  settings: AppSettingsData | null;
  onOpenStyle: (styleId: number) => void;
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
];

const TRACK_LABELS: Record<string, string> = {
  intake: "Intake",
  initial_sampling: "Initial Sampling",
  fabric_prep: "Bulk Fabric",
  pp_approval: "Pre-Production",
  final_samples: "Final Samples",
};

function formatDateShort(iso: string | null): string {
  if (!iso) return "Ship TBD";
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

export default function StaffWorkspaceView({
  users,
  styles = [],
  selectedStaffId,
  canSwitchStaff = true,
  onSelectStaff,
  settings,
  onOpenStyle,
  onRefreshParent,
}: Props) {
  const { totalUnread: commsUnread } = useComms();
  const [data, setData] = useState<StaffWorkspaceData | null>(null);
  const [loadingStaff, setLoadingStaff] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const reqSeqRef = useRef(0);
  const [subTab, setSubTab] = useState<"tasks" | "orders" | "comms" | "waiting" | "alerts" | "record">("tasks");
  const [handovers, setHandovers] = useState<MerchandiserHandoverItem[]>([]);
  const [openClassroom, setOpenClassroom] = useState<MerchandiserHandoverItem | null>(null);
  const [quickTasks, setQuickTasks] = useState<CeoQuickTaskItem[]>([]);
  const [qtNotes, setQtNotes] = useState<Record<number, string>>({});
  const [qtBusyId, setQtBusyId] = useState<number | null>(null);
  const [buyerFilter, setBuyerFilter] = useState<string>("All");
  const [expandedSpecStyleIds, setExpandedSpecStyleIds] = useState<Record<number, boolean>>({});
  const [msg, setMsg] = useState("");
  const [photoTypeByCp, setPhotoTypeByCp] = useState<Record<number, string>>({});
  const [remarkDraft, setRemarkDraft] = useState<Record<number, string>>({});
  const [delayOpenId, setDelayOpenId] = useState<number | null>(null);
  const [delayCat, setDelayCat] = useState(DELAY_REASONS[0]);
  const [delayNote, setDelayNote] = useState("");
  const [delayEta, setDelayEta] = useState("");
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "ta-IN">("en-IN");
  const [offlineQueue, setOfflineQueue] = useState<QueuedPhotoUpload[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [recentCompletedOpen, setRecentCompletedOpen] = useState(false);
  const [commentOpenMap, setCommentOpenMap] = useState<Record<number, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<number, string>>({});
  const [postingCommentId, setPostingCommentId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoadingStaff(true);
    setLoadErr("");
    try {
      const [res, hoRes, qtRes] = await Promise.all([
        api.getStaffWorkspace(selectedStaffId),
        api.listHandovers().catch(() => ({ handovers: [] as MerchandiserHandoverItem[] })),
        api.listQuickTasks(selectedStaffId, false).catch(() => ({ tasks: [] as CeoQuickTaskItem[] })),
      ]);
      if (seq !== reqSeqRef.current) return;
      setData(res);
      setHandovers((hoRes.handovers || []).filter((h) => h.to_user_id === selectedStaffId));
      setQuickTasks((qtRes.tasks || []).filter((t) => t.status !== "done"));
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      setLoadErr(String(e).replace(/^ApiError:\s*|^Error:\s*/i, "").trim() || "Could not load staff workspace.");
    } finally {
      if (seq === reqSeqRef.current) setLoadingStaff(false);
    }
  }, [selectedStaffId]);

  useEffect(() => {
    // Clear previous staff member's numbers immediately so switching staff NEVER flashes stale/zero figures!
    setData(null);
    setHandovers([]);
    setQuickTasks([]);
    setBuyerFilter("All");
    load();
    setOfflineQueue(getOfflineQueue());
  }, [load]);

  const flash = (t: string) => {
    setMsg(t);
    setTimeout(() => setMsg(""), 5000);
  };

  const flushOfflineQueue = useCallback(async () => {
    const items = getOfflineQueue();
    if (!items.length) return;
    setSyncingQueue(true);
    let synced = 0;
    for (const item of items) {
      try {
        const f = dataUrlToFile(item.dataUrl, item.filename, item.mimeType);
        await api.uploadCheckpointPhoto(item.checkpointId, f, {
          photo_type: item.photoType,
          caption: item.caption,
          courier_awb: item.courierAwb,
          capture_source: "live_camera",
          uploaded_by_id: item.uploadedById,
          mark_status: item.markStatus,
        });
        removeQueuedItem(item.id);
        synced += 1;
      } catch {
        // Still offline or server unreachable — keep in queue cleanly
      }
    }
    setOfflineQueue(getOfflineQueue());
    setSyncingQueue(false);
    if (synced > 0) {
      flash(`Synced ${synced} queued offline proof photo(s) to server.`);
      await load();
      onRefreshParent();
    }
  }, [load, onRefreshParent]);

  useEffect(() => {
    const onOnline = () => flushOfflineQueue();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flushOfflineQueue]);

  const staffUsers = users.filter((u) => u.active && u.role !== "owner");
  const selectedUserObj = users.find((u) => u.id === selectedStaffId) || null;
  const isInitialLoading = loadingStaff && !data;
  const unreadAlerts = (data?.my_alerts || []).filter((a) => !a.acknowledged_at).length;
  const planningTasks = data?.planning_tasks || [];
  const myBuyersPos = data?.my_buyers_pos || [];
  const uniqueBuyers = Array.from(new Set(myBuyersPos.map((p) => p.buyer_name))).sort();
  const totalActionTasks =
    quickTasks.length + planningTasks.length + (data?.behind_tasks.length || 0) + (data?.active_tasks.length || 0);
  const activeHandover = handovers.find((h) => h.status !== "completed") || null;

  const getSelectedProofType = (cpId: number, stageKey?: string, stageLabel?: string) => {
    const opts = getProofTypesForStage(stageKey, stageLabel);
    const chosen = photoTypeByCp[cpId];
    if (chosen && opts.some((o) => o.value === chosen)) return chosen;
    return opts[0].value;
  };

  const handlePhotoComplete = async (
    card: StaffTaskCard,
    file: File | null,
    targetStatus: "approved" | "waiting_external" = "approved"
  ) => {
    if (!file) return;
    const chosenProof = getSelectedProofType(card.checkpoint.id, card.checkpoint.stage_key, card.checkpoint.stage_label);
    const caption =
      remarkDraft[card.checkpoint.id] ||
      (targetStatus === "waiting_external"
        ? `Sent ${card.checkpoint.stage_label} (${formatProofTypeLabel(chosenProof)})`
        : `${card.checkpoint.stage_label} — ${formatProofTypeLabel(chosenProof)}`);
    try {
      await api.uploadCheckpointPhoto(card.checkpoint.id, file, {
        photo_type: chosenProof,
        caption,
        capture_source: "live_camera",
        uploaded_by_id: selectedStaffId,
        mark_status: targetStatus,
      });
      flash(
        targetStatus === "waiting_external"
          ? `${formatProofTypeLabel(chosenProof)} uploaded & '${card.checkpoint.stage_label}' marked SENT (waiting on buyer/lab approval).`
          : `${formatProofTypeLabel(chosenProof)} uploaded & '${card.checkpoint.stage_label}' completed. Owner notified.`
      );
      await load();
      onRefreshParent();
    } catch (e) {
      const isNetworkErr =
        !navigator.onLine ||
        String(e).toLowerCase().includes("fetch") ||
        String(e).toLowerCase().includes("network");
      if (isNetworkErr) {
        await enqueueOfflinePhoto(file, {
          checkpointId: card.checkpoint.id,
          styleName: card.style_name,
          stageLabel: card.checkpoint.stage_label,
          photoType: chosenProof,
          caption,
          courierAwb: "",
          uploadedById: selectedStaffId,
          markStatus: targetStatus,
        });
        setOfflineQueue(getOfflineQueue());
        flash("No signal detected — photo saved to Offline Queue and will auto-upload when 4G/Wi-Fi returns.");
      } else {
        flash(`Could not update: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
      }
    }
  };

  const renderTaskCard = (card: StaffTaskCard, tone: "late" | "active" | "waiting") => {
    const cp = card.checkpoint;
    const cws = cp.colorways || [];
    const trackLabel = TRACK_LABELS[cp.track || ""] || "Active Step";
    const statusPillCls =
      tone === "late"
        ? "bg-[#FBF1F0] text-[#9E4742] ring-1 ring-[#E8C8C5]"
        : tone === "waiting"
        ? "bg-[#FBF6EC] text-[#8E642A] ring-1 ring-[#E7D3AD]"
        : "bg-[#EDF3EE] text-[#3F6951] ring-1 ring-[#CADCCB]";
    const statusDotCls =
      tone === "late" ? "bg-[#B55B56]" : tone === "waiting" ? "bg-[#C28D47]" : "bg-[#6E997E]";

    return (
      <div key={cp.id} className="wt-card wt-card-hover p-5">
        <div className="flex items-start gap-3.5">
          {card.thumbnail_url && (
            <button
              type="button"
              onClick={() => onOpenStyle(card.style_id)}
              className="wt-garment-frame flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl p-1 transition hover:scale-[1.03]"
              title={`Open ${card.style_name}`}
            >
              <img src={mediaUrl(card.thumbnail_url)} alt={card.style_name} className="h-full w-full object-contain" />
            </button>
          )}

          <div className="min-w-0 flex-1">
            {/* Top Meta Row: Track pill + timing badge */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-md bg-[#F4F2EC] px-2 py-0.5 font-semibold text-[#5B5852]">
                  {trackLabel}
                </span>
                <span className="font-semibold uppercase tracking-wider text-[#C85A2E]">{card.buyer_name}</span>
                <span className="text-[#D4D0C8]">·</span>
                <span className="text-[#8C8880]">PO {card.po_number}</span>
                {card.is_covered_on_leave && (
                  <span className="rounded-full bg-[#FFF4EE] px-2 py-0.5 text-[10px] font-semibold text-[#C85A2E]">
                    Covering for {card.original_merchandiser_name}
                  </span>
                )}
              </div>

              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusPillCls}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${statusDotCls}`} />
                {cp.timing_label}
              </span>
            </div>

            {/* PRIMARY HERO HEADING = THE ACTUAL STEP / TASK NAME */}
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[19px] font-semibold leading-snug tracking-[-0.015em] text-[#161514]">
                {cp.stage_label}
              </h3>
              {cp.target_date && (
                <span className="text-[11px] font-medium text-[#8C8880] tabular-nums">
                  Target {formatDateShort(cp.target_date)}
                </span>
              )}
            </div>

            {/* SECONDARY CLICKABLE SUBTITLE = STYLE & ORDER CONTEXT */}
            <button
              type="button"
              onClick={() => onOpenStyle(card.style_id)}
              className="group mt-0.5 inline-flex max-w-full items-center gap-1 text-left text-xs font-medium text-[#5B5852] transition hover:text-[#DC5F30]"
            >
              <span className="truncate">{card.style_name}</span>
              <ArrowRight className="h-3 w-3 shrink-0 text-[#B4B0A8] transition group-hover:translate-x-0.5 group-hover:text-[#DC5F30]" />
            </button>
            <div className="mt-0.5 text-[11px] text-[#8C8880] tabular-nums">
              {card.total_pieces.toLocaleString()} pcs · Handover {formatDateShort(card.shipment_date)}
            </div>

            {cws.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {cws.map((cw) => (
                  <span
                    key={cw.id}
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      cw.status === "approved"
                        ? "bg-[#EDF3EE] text-[#3F6951]"
                        : cw.status === "rejected"
                        ? "bg-[#FBF1F0] text-[#9E4742]"
                        : "bg-[#F4F2EC] text-[#5B5852]"
                    }`}
                  >
                    {cw.color_name} ({cw.status} R{cw.round_number})
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Compact Style Step Progress & Mini Timeline right inside the Task Card */}
        {(card.timeline_steps || []).length > 0 && (
          <div className="mt-3.5 rounded-xl border border-[#ECEAE4]/80 bg-white/65 px-3.5 py-2.5">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[#2F2D2A]">Style Timeline Progress</span>
              <div className="flex flex-wrap items-center gap-2 font-medium tabular-nums">
                <span className="text-[#2F5941]">{card.completed_steps ?? 0} done</span>
                <span className="text-[#D4D0C8]">·</span>
                <span className="text-[#C25427]">{card.active_steps_count ?? 0} active</span>
                <span className="text-[#D4D0C8]">·</span>
                <span className="text-[#64615B]">{card.pending_steps_count ?? 0} pending</span>
                <span className="rounded-full bg-[#F4F2EC] px-2 py-0.5 text-[10px] font-bold text-[#161514]">
                  {card.completed_steps ?? 0}/{card.total_steps} ({card.progress_percent ?? 0}%)
                </span>
              </div>
            </div>
            <TimelineBar
              steps={card.timeline_steps || []}
              compact
              onSelectStep={() => onOpenStyle(card.style_id)}
            />
          </div>
        )}

        {cp.owner_asked_reason_at && !cp.delay_reason_category && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#E8C8C5] bg-[#FBF2F1] px-3.5 py-2.5 text-xs font-medium text-[#9E4742]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            Owner asked for a delay reason &amp; revised date on this step.
          </div>
        )}

        {cp.vendor && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F1EFEA] bg-[#FAF9F6] px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-[#5B5852]">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4673A]" />
              <span>
                <strong className="text-[#161514]">{cp.vendor.name}</strong> · {cp.vendor.address} ({cp.vendor.distance_km} km)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <a
                href={cp.vendor.google_maps_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg bg-[#D4673A] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#BE552B]"
              >
                <Navigation className="h-3.5 w-3.5" /> Navigate
              </a>
              <a
                href={`tel:${cp.vendor.phone}`}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#161514] hover:border-[#D4673A]/50"
              >
                <Phone className="h-3.5 w-3.5 text-[#D4673A]" /> Call
              </a>
            </div>
          </div>
        )}

        <div className="mt-3.5 space-y-2.5">
          <div className="flex gap-1.5">
            <input
              value={remarkDraft[cp.id] ?? cp.remarks ?? ""}
              onChange={(e) => setRemarkDraft((p) => ({ ...p, [cp.id]: e.target.value }))}
              placeholder="Type or speak floor update..."
              className="flex-1 rounded-xl border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 text-xs outline-none focus:border-[#D4673A]"
            />
            <button
              type="button"
              onClick={() =>
                startVoiceDictation(
                  voiceLang,
                  (t) => setRemarkDraft((p) => ({ ...p, [cp.id]: p[cp.id] ? `${p[cp.id]} ${t}` : t })),
                  (err) => flash(err)
                )
              }
              title="Voice note"
              className="rounded-xl border border-[#E6E2D8] bg-white px-3 text-[#D4673A] hover:border-[#D4673A]"
            >
              <Mic className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(() => {
              const stageOpts = getProofTypesForStage(cp.stage_key, cp.stage_label);
              const val = getSelectedProofType(cp.id, cp.stage_key, cp.stage_label);
              return (
                <select
                  value={val}
                  onChange={(e) => setPhotoTypeByCp((p) => ({ ...p, [cp.id]: e.target.value }))}
                  className="max-w-[230px] rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-2 text-xs font-medium text-[#161514]"
                >
                  {stageOpts.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              );
            })()}

            {cp.is_sample_stage && cp.status !== "waiting_external" ? (
              <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-[#E57543] to-[#C85629] px-4 py-2 text-xs font-semibold text-white shadow-[0_2px_8px_rgba(200,86,41,0.2)] transition hover:brightness-105">
                <Camera className="h-4 w-4" />
                Add Proof Photo &amp; Mark Sent
                <input
                  type="file"
                  accept="image/*,.pdf"
                  capture={settings?.live_camera_only ? "environment" : undefined}
                  className="hidden"
                  onChange={(e) => handlePhotoComplete(card, e.target.files?.[0] || null, "waiting_external")}
                />
              </label>
            ) : (
              <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#1E1D1B] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#32302D]">
                <Camera className="h-4 w-4" />
                {cp.is_sample_stage ? "Add Proof & Record Approval" : "Add Proof Photo & Finish Step"}
                <input
                  type="file"
                  accept="image/*,.pdf"
                  capture={settings?.live_camera_only ? "environment" : undefined}
                  className="hidden"
                  onChange={(e) => handlePhotoComplete(card, e.target.files?.[0] || null, "approved")}
                />
              </label>
            )}

            {tone === "late" && (
              <button
                type="button"
                onClick={() => setDelayOpenId(delayOpenId === cp.id ? null : cp.id)}
                className="rounded-xl border border-[#E6C5C2] bg-[#FBF2F1] px-3.5 py-2 text-xs font-semibold text-[#9E4742] transition hover:bg-[#F5E4E2]"
              >
                Give Delay Reason
              </button>
            )}
          </div>
        </div>

        {delayOpenId === cp.id && (
          <div className="mt-3 space-y-2 rounded-xl border border-[#ECD8CD] bg-[#FCF7F4] p-3 text-xs">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                value={delayCat}
                onChange={(e) => setDelayCat(e.target.value)}
                className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 font-medium"
              >
                {DELAY_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <input
                value={delayNote}
                onChange={(e) => setDelayNote(e.target.value)}
                placeholder="Explain reason..."
                className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
              <input
                type="date"
                value={delayEta}
                onChange={(e) => setDelayEta(e.target.value)}
                className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDelayOpenId(null)} className="px-2.5 py-1 text-[#6B6860]">
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!delayNote.trim()) return flash("Please enter a short reason.");
                  await api.submitDelayReason(cp.id, {
                    delay_reason_category: delayCat,
                    delay_reason_note: delayNote,
                    revised_eta: delayEta || undefined,
                    actor_id: selectedStaffId,
                  });
                  setDelayOpenId(null);
                  setDelayNote("");
                  flash("Delay reason sent to Owner.");
                  await load();
                  onRefreshParent();
                }}
                className="rounded-lg bg-[#D4673A] px-3.5 py-1.5 font-semibold text-white hover:bg-[#BE552B]"
              >
                Send to Owner
              </button>
            </div>
          </div>
        )}

        {/* Shared Step Comments Thread (CEO / Manager / Merchandiser) */}
        <div className="mt-3 border-t border-[#F2F0EB] pt-2.5 text-xs">
          <button
            type="button"
            onClick={() => {
              const currentlyVisible =
                commentOpenMap[cp.id] !== undefined ? commentOpenMap[cp.id] : (cp.comments || []).length > 0;
              setCommentOpenMap((p) => ({ ...p, [cp.id]: !currentlyVisible }));
            }}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#5B5852] hover:text-[#D4673A]"
          >
            <MessageSquare className="h-3.5 w-3.5 text-[#D4673A]" />
            Step Comments ({(cp.comments || []).length})
            {(commentOpenMap[cp.id] !== undefined ? commentOpenMap[cp.id] : (cp.comments || []).length > 0) ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>

          {(commentOpenMap[cp.id] !== undefined ? commentOpenMap[cp.id] : (cp.comments || []).length > 0) && (
            <div className="mt-2 space-y-2 rounded-xl border border-[#EFECE6] bg-[#FAF9F6] p-3">
              {(cp.comments || []).length === 0 ? (
                <div className="text-[11px] text-[#8C8880]">No comments yet — add an update visible to Manager &amp; CEO.</div>
              ) : (
                (cp.comments || []).map((cm) => {
                  const cmIst = cm.created_at
                    ? new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(cm.created_at) ? cm.created_at : `${cm.created_at}Z`).toLocaleString("en-GB", {
                        timeZone: "Asia/Kolkata",
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      }) + " IST"
                    : "";
                  return (
                    <div key={cm.id} className="rounded-lg border border-[#EFECE6] bg-white px-2.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[#161514]">{cm.author_name}</span>
                          <span className="rounded-full bg-[#F4F2EC] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#5B5852]">
                            {cm.author_role_label}
                          </span>
                        </div>
                        <span className="text-[10px] text-[#8C8880]">{cmIst}</span>
                      </div>
                      <p className="mt-1 text-[11.5px] text-[#474540]">{cm.body}</p>
                    </div>
                  );
                })
              )}

              <div className="flex gap-1.5">
                <input
                  value={commentDrafts[cp.id] || ""}
                  onChange={(e) => setCommentDrafts((p) => ({ ...p, [cp.id]: e.target.value }))}
                  placeholder="Write a comment..."
                  className="flex-1 rounded-lg border border-[#E5E2DA] bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#D4673A]"
                />
                <button
                  type="button"
                  disabled={postingCommentId === cp.id || !(commentDrafts[cp.id] || "").trim()}
                  onClick={async () => {
                    const body = (commentDrafts[cp.id] || "").trim();
                    if (!body) return;
                    setPostingCommentId(cp.id);
                    try {
                      await api.addCheckpointComment(cp.id, body);
                      setCommentDrafts((p) => ({ ...p, [cp.id]: "" }));
                      await load();
                    } finally {
                      setPostingCommentId(null);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1E1D1B] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#32302D] disabled:opacity-40"
                >
                  <Send className="h-3 w-3" /> Post
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={`mx-auto space-y-5 pb-24 lg:pb-6 ${subTab === "orders" || subTab === "comms" ? "max-w-5xl" : "max-w-3xl"}`}>
      {/* Editorial Dark-Warm Ambient Hero Card */}
      <section className="wt-dark-glow relative overflow-hidden rounded-[26px] p-6 text-white shadow-[0_18px_48px_rgba(20,18,15,0.16)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#F7B99D] backdrop-blur-md">
              <Smartphone className="h-3 w-3" /> Floor Merchandiser App
            </span>
            <h1 className="mt-3 font-serif text-[32px] font-normal leading-tight tracking-[-0.02em] text-white">
              {data?.user?.name || selectedUserObj?.name || "Staff Workspace"}
            </h1>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-white/65">
              Unlocked parallel sampling &amp; fabric steps. Proof photos auto-queue safely offline inside dyeing &amp; knitting units.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canSwitchStaff && (
              <select
                value={selectedStaffId}
                onChange={(e) => onSelectStaff(Number(e.target.value))}
                className="rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white outline-none backdrop-blur-md"
              >
                {staffUsers.map((u) => (
                  <option key={u.id} value={u.id} className="bg-[#161514] text-white">
                    {u.name} ({u.role})
                  </option>
                ))}
              </select>
            )}
            <select
              value={voiceLang}
              onChange={(e) => setVoiceLang(e.target.value as "en-IN" | "ta-IN")}
              className="rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white/90 backdrop-blur-md"
            >
              <option value="en-IN" className="bg-[#161514] text-white">
                EN
              </option>
              <option value="ta-IN" className="bg-[#161514] text-white">
                தமிழ்
              </option>
            </select>
          </div>
        </div>

        {/* Frosted Glass Metric Strip */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {[
            {
              label: "Assigned POs",
              val: isInitialLoading ? "—" : myBuyersPos.length,
              tone: "text-white",
            },
            {
              label: "Overdue",
              val: isInitialLoading ? "—" : data?.behind_tasks.length ?? 0,
              tone: isInitialLoading
                ? "text-white/60"
                : (data?.behind_tasks.length ?? 0) > 0
                  ? "text-[#F4B4B0]"
                  : "text-[#B6D7C1]",
            },
            {
              label: "Active",
              val: isInitialLoading ? "—" : (data?.active_tasks.length ?? 0) + planningTasks.length,
              tone: "text-white",
            },
            {
              label: "Waiting",
              val: isInitialLoading ? "—" : data?.waiting_tasks.length ?? 0,
              tone: "text-[#F2D399]",
            },
            {
              label: "On-Time",
              val: isInitialLoading ? "—" : `${data?.user?.on_time_rate_pct ?? 100}%`,
              tone: "text-[#F7B99D]",
            },
          ].map((stat) => (
            <div key={stat.label} className="rounded-2xl border border-white/10 bg-white/[0.07] px-3 py-2.5 backdrop-blur-md">
              <div className="text-[10px] font-medium text-white/55">{stat.label}</div>
              <div className={`mt-1 text-lg font-bold leading-none tabular-nums ${stat.tone} ${isInitialLoading ? "animate-pulse" : ""}`}>
                {stat.val}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Incoming Emergency Handover Classroom Banner */}
      {activeHandover && (
        <div className="wt-card flex flex-wrap items-center justify-between gap-4 border border-[#F0C8AE] bg-gradient-to-r from-[#FFF8F3] via-[#FFFDF9] to-[#F3F8F5] p-5 shadow-sm">
          <div className="flex min-w-0 flex-1 items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#161514] text-[#F5B971] shadow-sm">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[#DC5F30] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                  Visual Handover Classroom
                </span>
                <span className="text-[11px] font-semibold text-[#5B5852]">
                  {activeHandover.acknowledged_count} of {activeHandover.total_styles} styles briefed
                </span>
              </div>
              <h2 className="mt-1 text-[16px] font-bold text-[#161514]">
                Takeover from {activeHandover.from_user_name} ({activeHandover.total_styles} style
                {activeHandover.total_styles === 1 ? "" : "s"})
              </h2>
              <p className="mt-0.5 text-xs text-[#64615B]">
                Open your guided visual briefing pack — buyer penalty traps, pinned meeting directives, proof photos, courier AWBs &amp; Tiruppur vendor phone numbers.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpenClassroom(activeHandover)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:brightness-105"
          >
            <GraduationCap className="h-4 w-4" />
            Start Handover Classroom
          </button>
        </div>
      )}

      {/* Offline Queue Banner */}
      {offlineQueue.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAD4C8] bg-[#FCF6F2] px-4 py-3 text-xs text-[#9A4220]">
          <div className="flex items-center gap-2">
            <CloudOff className="h-4 w-4 shrink-0 text-[#D4673A]" />
            <span>
              <strong>{offlineQueue.length} proof photo(s) waiting in Offline Queue</strong> (saved safely on your phone).
            </span>
          </div>
          <button
            type="button"
            disabled={syncingQueue}
            onClick={flushOfflineQueue}
            className="inline-flex items-center gap-1 rounded-lg bg-[#D4673A] px-3 py-1.5 font-semibold text-white hover:bg-[#BE552B]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncingQueue ? "animate-spin" : ""}`} />
            {syncingQueue ? "Syncing..." : "Sync Now"}
          </button>
        </div>
      )}

      {data?.user?.push_permission_status === "denied" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8C8C5] bg-[#FBF2F1] px-4 py-3 text-xs text-[#9E4742]">
          <span>
            <strong>Notifications are turned off on your phone.</strong> The Owner Dashboard shows a warning until you turn them back on.
          </span>
          <button
            type="button"
            onClick={async () => {
              const res = await registerWebPushServiceWorker();
              flash(res.message);
            }}
            className="rounded-lg bg-[#A64D48] px-3 py-1.5 font-semibold text-white hover:bg-[#8E3F3A]"
          >
            Enable Now
          </button>
        </div>
      )}

      {msg && (
        <div className="rounded-xl border border-[#EAD4C8] bg-[#FCF6F2] px-4 py-3 text-xs font-semibold text-[#C25427]">
          {msg}
        </div>
      )}

      <div className="inline-flex flex-wrap rounded-2xl border border-[#ECEAE4] bg-white/80 p-1 text-xs font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.02)] backdrop-blur-md">
        <button
          type="button"
          onClick={() => setSubTab("tasks")}
          className={`rounded-xl px-4 py-2 transition ${
            subTab === "tasks"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          My Tasks ({isInitialLoading ? "…" : totalActionTasks})
        </button>
        <button
          type="button"
          onClick={() => setSubTab("orders")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 transition ${
            subTab === "orders"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          My Buyers &amp; POs ({isInitialLoading ? "…" : myBuyersPos.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab("comms")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 transition ${
            subTab === "comms"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Chat &amp; Calls {commsUnread > 0 ? `(${commsUnread})` : ""}
        </button>
        <button
          type="button"
          onClick={() => setSubTab("waiting")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 transition ${
            subTab === "waiting"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          Waiting on Buyer ({isInitialLoading ? "…" : data?.waiting_tasks.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubTab("alerts")}
          className={`rounded-xl px-4 py-2 transition ${
            subTab === "alerts"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          My Alerts {unreadAlerts > 0 ? `(${unreadAlerts})` : ""}
        </button>
        <button
          type="button"
          onClick={() => setSubTab("record")}
          className={`rounded-xl px-4 py-2 transition ${
            subTab === "record"
              ? "bg-gradient-to-b from-[#E57543] to-[#C85629] text-white shadow-xs"
              : "text-[#64615B] hover:text-[#161514]"
          }`}
        >
          My Record
        </button>
      </div>

      {/* Smooth Frosted-Glass Loading Skeleton while switching/fetching staff data (never flashes 0s!) */}
      {isInitialLoading && subTab !== "comms" && subTab !== "waiting" && (
        <div className="space-y-3">
          <div className="wt-card flex items-center gap-3 p-5">
            <RefreshCw className="h-4 w-4 animate-spin text-[#DC5F30]" />
            <div className="text-xs font-semibold text-[#5B5852]">
              Loading {selectedUserObj?.name || "merchandiser"}&apos;s tasks, POs &amp; deadlines…
            </div>
          </div>
          {[1, 2].map((k) => (
            <div key={k} className="wt-card animate-pulse space-y-3 p-5">
              <div className="flex items-center gap-3">
                <div className="h-12 w-12 rounded-xl bg-[#EAE5DC]" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-28 rounded-full bg-[#EAE5DC]" />
                  <div className="h-4 w-56 rounded-lg bg-[#E4DFD4]" />
                </div>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[#EFECE5]" />
            </div>
          ))}
        </div>
      )}

      {loadErr && !isInitialLoading && (
        <div className="wt-card flex flex-wrap items-center justify-between gap-3 border border-[#E8C8C5] p-4 text-xs text-[#9E4742]">
          <span>{loadErr}</span>
          <button
            type="button"
            onClick={load}
            className="rounded-lg bg-[#161514] px-3 py-1.5 font-semibold text-white hover:bg-[#DC5F30]"
          >
            Retry
          </button>
        </div>
      )}

      {/* NEW: MY BUYERS, POs & TECH PACK SPECS SECTION FOR MERCHANDISERS */}
      {subTab === "orders" && data && (
        <div className="space-y-5">
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="wt-card p-4">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
                <span>Total POs Assigned</span>
                <BookOpen className="h-4 w-4 text-[#DC5F30]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-[#161514]">{myBuyersPos.length}</div>
            </div>
            <div className="wt-card p-4">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
                <span>Buyers Handled</span>
                <ShieldAlert className="h-4 w-4 text-[#5B5852]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-[#161514]">{uniqueBuyers.length}</div>
            </div>
            <div className="wt-card p-4">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
                <span>Assigned Styles</span>
                <Layers className="h-4 w-4 text-[#5B5852]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-[#161514]">
                {myBuyersPos.reduce((acc, p) => acc + p.styles.length, 0)}
              </div>
            </div>
            <div className="wt-card p-4">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
                <span>Total Pieces</span>
                <Package className="h-4 w-4 text-[#3F6951]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-[#161514]">
                {myBuyersPos.reduce((acc, p) => acc + p.total_pieces, 0).toLocaleString()}
              </div>
            </div>
          </div>

          {/* Buyer Filter Pills */}
          {uniqueBuyers.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mr-1 font-semibold text-[#5B5852]">Filter by Buyer:</span>
              {["All", ...uniqueBuyers].map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setBuyerFilter(b)}
                  className={`rounded-xl px-3 py-1.5 font-semibold transition ${
                    buyerFilter === b
                      ? "bg-[#161514] text-white"
                      : "border border-[#E6E2D8] bg-white/80 text-[#5B5852] hover:border-[#DC5F30]/50 hover:text-[#161514]"
                  }`}
                >
                  {b === "All" ? `All Buyers (${myBuyersPos.length} POs)` : b}
                </button>
              ))}
            </div>
          )}

          {myBuyersPos.length === 0 ? (
            <div className="wt-card p-10 text-center text-sm text-[#8C8880]">
              No active POs or styles assigned to {data.user?.name}.
            </div>
          ) : (
            <div className="space-y-4">
              {myBuyersPos
                .filter((po) => buyerFilter === "All" || po.buyer_name === buyerFilter)
                .map((po) => (
                  <section key={po.po_id} className="wt-card space-y-4 p-5">
                    {/* PO Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#ECEAE4]/80 pb-3.5">
                      <div className="flex items-start gap-3">
                        <BuyerLogoBadge buyerName={po.buyer_name} size="md" />
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-[#161514]">{po.buyer_name}</h3>
                            <span className="rounded-md bg-[#FFF3EC] px-2 py-0.5 font-mono text-[11px] font-bold text-[#C25427]">
                              PO {po.po_number}
                            </span>
                            <span className="rounded-full bg-[#F4F2EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#4A4742]">
                              {po.styles.length} assigned {po.styles.length === 1 ? "style" : "styles"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64615B] tabular-nums">
                            {po.total_pieces > 0 && <span><strong>{po.total_pieces.toLocaleString()}</strong> pcs</span>}
                            <span>Handover: <strong className="text-[#161514]">{formatDateShort(po.shipment_date)}</strong></span>
                            {po.payment_terms && <span>Terms: {po.payment_terms}</span>}
                            {po.port_of_loading && <span>Port: {po.port_of_loading}</span>}
                          </div>
                        </div>
                      </div>

                      {po.has_stored_pdf && (
                        <a
                          href={api.poPdfUrl(po.po_id)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#DC5F30]"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Original PDF{po.pdf_page_count ? ` (${po.pdf_page_count}p)` : ""}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>

                    {/* PO-Level Compliance, Testing & Label Notes */}
                    {(po.testing_requirements || po.packing_and_label_notes || po.penalty_warnings.length > 0) && (
                      <div className="grid grid-cols-1 gap-2.5 text-xs md:grid-cols-2">
                        {(po.testing_requirements || po.packing_and_label_notes) && (
                          <div className="wt-glass-subcard space-y-1.5 rounded-xl p-3">
                            {po.testing_requirements && (
                              <div>
                                <span className="font-bold text-[#2F2D2A]">Testing &amp; Lab: </span>
                                <span className="text-[#5B5852]">{po.testing_requirements}</span>
                              </div>
                            )}
                            {po.packing_and_label_notes && (
                              <div>
                                <span className="font-bold text-[#2F2D2A]">Packing &amp; Labels: </span>
                                <span className="text-[#5B5852]">{po.packing_and_label_notes}</span>
                              </div>
                            )}
                          </div>
                        )}
                        {po.penalty_warnings.length > 0 && (
                          <div className="rounded-xl border border-[#E8C8C5]/75 bg-[#FBF2F1]/60 p-3">
                            <div className="font-bold text-[#9E4742]">
                              Buyer Clauses ({po.penalty_warnings.length})
                            </div>
                            <ul className="mt-1 space-y-1 text-[11px] text-[#57534E]">
                              {po.penalty_warnings.slice(0, 3).map((pw, idx) => (
                                <li key={idx}>
                                  <strong className="text-[#161514]">{pw.title}:</strong> {pw.clause}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Styles Inside This PO with Inline Tech Pack, Measurements & Prints Drawer */}
                    <div className="space-y-3">
                      {po.styles.map((st) => {
                        const specOpen = Boolean(expandedSpecStyleIds[st.id]);
                        const hasSpecs =
                          st.components.length > 0 ||
                          st.size_spec_chart.length > 0 ||
                          st.artwork_specs.length > 0 ||
                          st.trims_bom.length > 0 ||
                          st.compliance_checklist.length > 0;
                        return (
                          <div key={st.id} className="wt-glass-subcard rounded-2xl p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                {st.thumbnail_url && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenStyle(st.id)}
                                    className="wt-garment-frame h-16 w-16 shrink-0 overflow-hidden rounded-xl p-1"
                                  >
                                    <img src={mediaUrl(st.thumbnail_url)} alt={st.style_name} className="h-full w-full object-contain" />
                                  </button>
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                    <span className="font-mono font-bold text-[#DC5F30]">{st.style_code}</span>
                                    {st.sample_size && (
                                      <span className="rounded bg-[#FFF3EC] px-1.5 py-0.5 font-semibold text-[#C25427]">
                                        Sample: {st.sample_size}
                                      </span>
                                    )}
                                    {st.is_covered_on_leave && (
                                      <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                        Covering for {st.original_merchandiser_name}
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onOpenStyle(st.id)}
                                    className="mt-0.5 block truncate text-left text-sm font-bold text-[#161514] hover:text-[#DC5F30]"
                                  >
                                    {st.style_name}
                                  </button>
                                  <div className="mt-0.5 line-clamp-1 text-xs text-[#64615B]">
                                    {st.fabric_description || "Verify fabric from tech pack"}
                                  </div>
                                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#5B5852]">
                                    <span className="text-[#2F5941] font-semibold">{st.completed_steps}/{st.total_steps} done</span>
                                    <span>· {st.active_steps_count} active · {st.pending_steps_count} pending</span>
                                    {st.size_spec_chart.length > 0 && (
                                      <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#2F5941]">
                                        {st.size_spec_chart.length} measurements
                                      </span>
                                    )}
                                    {st.artwork_specs.length > 0 && (
                                      <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                        {st.artwork_specs.length} prints/artwork
                                      </span>
                                    )}
                                    {st.trims_bom.length > 0 && (
                                      <span className="rounded-full bg-[#F4F2EC] px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                                        {st.trims_bom.length} trims
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {hasSpecs && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedSpecStyleIds((p) => ({ ...p, [st.id]: !p[st.id] }))
                                    }
                                    className="inline-flex items-center gap-1 rounded-xl border border-[#E2DDD3] bg-white px-3 py-1.5 text-xs font-semibold text-[#161514] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                                  >
                                    <Ruler className="h-3.5 w-3.5 text-[#DC5F30]" />
                                    {specOpen ? "Hide Specs" : "Tech Pack, Prints & Measurements"}
                                    {specOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onOpenStyle(st.id)}
                                  className="inline-flex items-center gap-1 rounded-xl bg-[#DC5F30] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#C25427]"
                                >
                                  Open Style <ArrowRight className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Compact Timeline Strip right on each style */}
                            {st.timeline_steps.length > 0 && (
                              <div className="mt-3 border-t border-[#ECEAE4]/70 pt-2">
                                <TimelineBar
                                  steps={st.timeline_steps}
                                  compact
                                  onSelectStep={() => onOpenStyle(st.id)}
                                />
                              </div>
                            )}

                            {/* Inline Tech Pack, Measurement Chart, Prints & Trims Drawer */}
                            {specOpen && (
                              <div className="mt-3.5 space-y-3 border-t border-[#E6E2D8] pt-3.5 text-xs">
                                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                  {st.components.length > 0 && (
                                    <div className="rounded-xl bg-white/85 p-3 ring-1 ring-[#ECEAE4]">
                                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                                        Fabrics &amp; Components ({st.components.length})
                                      </div>
                                      <div className="space-y-1.5">
                                        {st.components.map((c, i) => (
                                          <div key={i} className="rounded-lg bg-[#FAF9F6] px-2.5 py-1.5">
                                            <div className="font-semibold text-[#161514]">{c.name || `Component ${i + 1}`}</div>
                                            <div className="text-[11px] text-[#5B5852]">{c.fabric} {c.gsm || ""}</div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  {st.artwork_specs.length > 0 && (
                                    <div className="rounded-xl bg-white/85 p-3 ring-1 ring-[#ECEAE4]">
                                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                                        <span>Prints, Dimensions &amp; Pantone TCX</span>
                                        {st.artwork_specs.some((a) => a.source === "gemini_vision") && (
                                          <span className="inline-flex items-center gap-0.5 text-[#3F6951]">
                                            <Sparkles className="h-2.5 w-2.5" /> Vision OCR
                                          </span>
                                        )}
                                      </div>
                                      <div className="space-y-1.5">
                                        {st.artwork_specs.map((a, i) => (
                                          <div key={i} className="rounded-lg bg-[#FAF9F6] px-2.5 py-2">
                                            <div className="font-semibold text-[#161514]">
                                              {a.placement || a.combo || `Print ${i + 1}`}
                                            </div>
                                            {a.print_type && <div className="font-medium text-[#DC5F30]">{a.print_type}</div>}
                                            <div className="mt-1 flex flex-wrap gap-1.5">
                                              {a.dimensions && (
                                                <span className="rounded bg-[#FFF3EC] px-1.5 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                                  Size: {a.dimensions}
                                                </span>
                                              )}
                                              {a.placement_measurements && (
                                                <span className="rounded bg-[#EDF3EE] px-1.5 py-0.5 text-[10px] font-semibold text-[#2F5941]">
                                                  Placement: {a.placement_measurements}
                                                </span>
                                              )}
                                            </div>
                                            {(a.print_colors || []).length > 0 && (
                                              <div className="mt-1 flex flex-wrap gap-1">
                                                {(a.print_colors || []).map((pc, k) => (
                                                  <span key={k} className="rounded-full bg-white px-2 py-0.5 text-[10px] ring-1 ring-[#ECEAE4]">
                                                    {pc.color_name} {pc.pantone_code || ""}
                                                  </span>
                                                ))}
                                              </div>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  {st.trims_bom.length > 0 && (
                                    <div className="rounded-xl bg-white/85 p-3 ring-1 ring-[#ECEAE4]">
                                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                                        Trims &amp; Labels BOM ({st.trims_bom.length})
                                      </div>
                                      <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
                                        {st.trims_bom.map((t, i) => (
                                          <div key={i} className="flex justify-between gap-2 rounded-lg bg-[#FAF9F6] px-2.5 py-1.5">
                                            <span className="font-medium text-[#161514]">{t.description}</span>
                                            {t.code && <span className="shrink-0 font-mono text-[10px] text-[#64615B]">{t.code}</span>}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  {st.compliance_checklist.length > 0 && (
                                    <div className="rounded-xl bg-white/85 p-3 ring-1 ring-[#ECEAE4]">
                                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                                        Safety, Stitch &amp; Lab Rules ({st.compliance_checklist.length})
                                      </div>
                                      <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                                        {st.compliance_checklist.map((c, i) => (
                                          <div key={i} className="rounded-lg bg-[#FFF9F5] px-2.5 py-1.5">
                                            <div className="font-semibold text-[#161514]">{c.title}</div>
                                            <div className="text-[11px] text-[#5B5852]">{c.detail}</div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>

                                {/* Inline Garment Measurement Chart */}
                                {st.size_spec_chart.length > 0 && (() => {
                                  const reserved = new Set(["code", "measurement", "point", "tolerance"]);
                                  const cols: string[] = [];
                                  for (const r of st.size_spec_chart) {
                                    for (const k of Object.keys(r)) {
                                      if (!reserved.has(k) && !cols.includes(k)) cols.push(k);
                                    }
                                  }
                                  const hasCode = st.size_spec_chart.some((r) => Boolean(r.code));
                                  const hasTol = st.size_spec_chart.some((r) => Boolean(r.tolerance));
                                  return (
                                    <div className="overflow-x-auto rounded-xl border border-[#ECEAE4] bg-white">
                                      <div className="border-b border-[#EFECE4] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#2A2825]">
                                        Garment Measurement Spec Chart ({st.size_spec_chart.length} points)
                                      </div>
                                      <table className="w-full text-left text-[11px]">
                                        <thead>
                                          <tr className="border-b border-[#E5E1D8] bg-white/70 font-bold text-[#2A2825]">
                                            {hasCode && <th className="px-2.5 py-2">Code</th>}
                                            <th className="px-2.5 py-2">Measurement Point</th>
                                            {hasTol && <th className="px-2.5 py-2">Tol</th>}
                                            {cols.map((c) => (
                                              <th key={c} className="px-2.5 py-2 text-right tabular-nums">
                                                {c}
                                              </th>
                                            ))}
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-[#F3F0EA]">
                                          {st.size_spec_chart.map((r, idx) => (
                                            <tr key={idx}>
                                              {hasCode && <td className="px-2.5 py-1.5 font-mono font-semibold text-[#DC5F30]">{r.code || "—"}</td>}
                                              <td className="px-2.5 py-1.5 font-medium text-[#161514]">{r.measurement || r.point || "—"}</td>
                                              {hasTol && <td className="px-2.5 py-1.5 tabular-nums text-[#64615B]">{r.tolerance || "—"}</td>}
                                              {cols.map((c) => (
                                                <td key={c} className="px-2.5 py-1.5 text-right font-semibold tabular-nums text-[#161514]">
                                                  {r[c] || "—"}
                                                </td>
                                              ))}
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  );
                                })()}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
            </div>
          )}
        </div>
      )}

      {subTab === "comms" && (
        <TeamCommsView
          currentUserId={selectedStaffId}
          styles={styles}
          onOpenStyle={onOpenStyle}
          onRefreshParent={onRefreshParent}
        />
      )}

      {subTab === "waiting" && (
        <WaitingExternalView onOpenStyle={onOpenStyle} compact />
      )}

      {subTab === "tasks" && data && (
        <div className="space-y-6">
          {/* Pinned CEO / Manager Quick Tasks */}
          {quickTasks.length > 0 && (
            <section className="space-y-3">
              <h2 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#9E4742]">
                <ClipboardCheck className="h-3.5 w-3.5" />
                Direct CEO / Manager Tasks ({quickTasks.length})
              </h2>
              {quickTasks.map((qt) => (
                <div
                  key={qt.id}
                  className="wt-card space-y-3 border border-[#EED2C2] bg-gradient-to-br from-[#FFFDF9] to-[#FFF6EF]/80 p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            qt.priority === "urgent"
                              ? "bg-[#FBF1F0] text-[#9E4742] ring-1 ring-[#E8C8C5]"
                              : "bg-[#FFF3EC] text-[#C25427]"
                          }`}
                        >
                          {qt.priority === "urgent" ? "Urgent CEO Task" : "Direct Task"}
                        </span>
                        <span className="text-[#8C8880]">From {qt.assigned_by_name}</span>
                        {qt.style_id && (
                          <button
                            type="button"
                            onClick={() => onOpenStyle(qt.style_id!)}
                            className="font-semibold text-[#DC5F30] hover:underline"
                          >
                            · {qt.style_name || `Style #${qt.style_id}`}
                          </button>
                        )}
                      </div>
                      <h3 className="mt-1 text-[17px] font-semibold text-[#161514]">{qt.title}</h3>
                      {qt.instructions && (
                        <p className="mt-1 text-xs leading-relaxed text-[#5B5852]">{qt.instructions}</p>
                      )}
                    </div>
                    {qt.due_at && (
                      <span className={`text-[11px] font-semibold ${qt.is_overdue ? "text-[#9E4742]" : "text-[#8C8880]"}`}>
                        Due {formatDateShort(qt.due_at)}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={qtNotes[qt.id] || ""}
                      onChange={(e) => setQtNotes((p) => ({ ...p, [qt.id]: e.target.value }))}
                      placeholder="Quick completion note for CEO (optional)..."
                      className="min-w-[200px] flex-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs outline-none focus:border-[#DC5F30]"
                    />
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]">
                      <Camera className="h-3.5 w-3.5" />
                      Photo
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          setQtBusyId(qt.id);
                          try {
                            await api.uploadQuickTaskPhoto(qt.id, f);
                            flash("Proof photo attached to CEO task.");
                            await load();
                          } finally {
                            setQtBusyId(null);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={qtBusyId === qt.id}
                      onClick={async () => {
                        setQtBusyId(qt.id);
                        try {
                          await api.updateQuickTask(qt.id, {
                            status: "done",
                            completion_note: (qtNotes[qt.id] || "").trim(),
                          });
                          flash(`Completed '${qt.title}' — CEO notified immediately.`);
                          await load();
                          onRefreshParent();
                        } finally {
                          setQtBusyId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#2F6B4B] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#25573C] disabled:opacity-40"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {qtBusyId === qt.id ? "Saving..." : "Mark Done"}
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          {/* Step 0.5 Mandatory Date Planning Cards */}
          {planningTasks.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#C25427]">
                Action Required · Setup Planned Dates ({planningTasks.length})
              </h2>
              {planningTasks.map((pt) => (
                <div
                  key={pt.style_id}
                  className="wt-card wt-card-hover flex flex-wrap items-center justify-between gap-4 border border-[#F0DDD3] bg-[#FFFCFA] p-5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {pt.thumbnail_url && (
                      <div className="wt-garment-frame flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl p-1">
                        <img
                          src={mediaUrl(pt.thumbnail_url)}
                          alt={pt.style_name}
                          className="h-full w-full object-contain"
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#FFF3EC] px-2 py-0.5 font-semibold text-[#C25427]">
                          <CalendarClock className="h-3 w-3" /> Step 0.5 · Planning Gate
                        </span>
                        <span className="font-semibold uppercase tracking-wider text-[#C85A2E]">{pt.buyer_name}</span>
                        <span className="text-[#D4D0C8]">·</span>
                        <span className="text-[#8C8880]">PO {pt.po_number}</span>
                      </div>
                      <h3 className="mt-1.5 text-[18px] font-semibold tracking-[-0.015em] text-[#161514]">
                        Setup Planned Milestone Dates
                      </h3>
                      <div className="mt-0.5 text-xs text-[#5B5852]">
                        {pt.style_name} · {pt.missing_count} milestone{pt.missing_count === 1 ? "" : "s"} need dates before Step 1 unlocks
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#8C8880] tabular-nums">
                        {pt.total_pieces.toLocaleString()} pcs · Handover {formatDateShort(pt.shipment_date)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenStyle(pt.style_id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E1D1B] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#32302D]"
                  >
                    Set Planned Dates <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </section>
          )}

          {data.behind_tasks.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#9E4742]">
                Behind Schedule ({data.behind_tasks.length})
              </h2>
              {data.behind_tasks.map((c) => renderTaskCard(c, "late"))}
            </section>
          )}

          {data.active_tasks.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#4B755D]">
                Active Parallel Steps On Track ({data.active_tasks.length})
              </h2>
              {data.active_tasks.map((c) => renderTaskCard(c, "active"))}
            </section>
          )}

          {data.waiting_tasks.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#8E642A]">
                Waiting on Buyer / Lab ({data.waiting_tasks.length})
              </h2>
              {data.waiting_tasks.map((c) => renderTaskCard(c, "waiting"))}
            </section>
          )}

          {planningTasks.length === 0 &&
            data.behind_tasks.length === 0 &&
            data.active_tasks.length === 0 &&
            data.waiting_tasks.length === 0 && (
              <div className="wt-card p-10 text-center text-sm text-[#8C8880]">
                No active styles currently assigned to {data.user?.name}.
              </div>
            )}

          {data.recent_completed.length > 0 && (
            <section className="wt-card overflow-hidden">
              <button
                type="button"
                onClick={() => setRecentCompletedOpen(!recentCompletedOpen)}
                className="flex w-full items-center justify-between px-5 py-3.5 text-left transition hover:bg-[#FAF9F6]"
              >
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#EDF3EE] text-[#3F6951]">
                    <Check className="h-3 w-3" />
                  </span>
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#5B5852]">
                    Recently Completed ({data.recent_completed.length})
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[#8C8880]">
                  {recentCompletedOpen ? "Minimize" : "Show"}
                  {recentCompletedOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </span>
              </button>

              {recentCompletedOpen && (
                <div className="divide-y divide-[#F2F0EB] border-t border-[#F2F0EB]">
                  {data.recent_completed.map((rc) => (
                    <div key={rc.checkpoint.id} className="flex items-center justify-between px-5 py-3 text-xs">
                      <div className="flex items-center gap-2.5">
                        <Check className="h-3.5 w-3.5 text-[#5D896F]" />
                        <span>
                          <strong className="text-[#161514]">{rc.checkpoint.stage_label}</strong> · {rc.buyer_name} — {rc.style_name}
                        </span>
                      </div>
                      <span
                        className={`font-medium ${
                          rc.checkpoint.timeline_color === "red" ? "text-[#9E4742]" : "text-[#3F6951]"
                        }`}
                      >
                        {rc.checkpoint.timing_label}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {subTab === "alerts" && data && (
        <div className="space-y-3">
          {data.my_alerts.length === 0 ? (
            <div className="wt-card p-10 text-center text-sm text-[#8C8880]">No alerts received yet.</div>
          ) : (
            data.my_alerts.map((a) => {
              const isUrgent = [
                "stage_lagging",
                "silent_risk_24h",
                "sample_rejected",
                "shade_rejected",
                "owner_ask_reason",
                "push_off_watchdog",
                "revision_diff_alert",
              ].includes(a.event_type);
              const sentIst = a.sent_at
                ? new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(a.sent_at) ? a.sent_at : `${a.sent_at}Z`).toLocaleString("en-GB", {
                    timeZone: "Asia/Kolkata",
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  }) + " IST"
                : "";
              return (
                <div key={a.id} className="wt-card flex flex-wrap items-start justify-between gap-3 p-4 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Bell className={`h-3.5 w-3.5 ${isUrgent ? "text-[#A64D48]" : "text-[#D4673A]"}`} />
                      <span className="font-semibold text-[#161514]">{a.title}</span>
                      <span className="rounded-full bg-[#F4F2EC] px-2 py-0.5 text-[10px] font-medium uppercase text-[#6B6860]">
                        {a.channel.replace("_", " ")}
                      </span>
                      {sentIst && <span className="text-[11px] text-[#8C8880]">{sentIst}</span>}
                    </div>
                    <p className="leading-relaxed text-[#5B5852]">{a.message_body}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {a.style_id && (
                      <button
                        type="button"
                        onClick={() => onOpenStyle(a.style_id!)}
                        className="rounded-xl border border-[#ECEAE4] bg-white px-3 py-1.5 font-semibold text-[#161514] hover:border-[#D4673A] hover:text-[#D4673A]"
                      >
                        Open Style
                      </button>
                    )}
                    {a.acknowledged_at ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-[#3F6951]">
                        <CheckCheck className="h-3.5 w-3.5" /> Seen
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.acknowledgeNotification(a.id);
                          flash("Marked alert as seen.");
                          await load();
                        }}
                        className="rounded-xl bg-[#D4673A] px-3 py-1.5 font-semibold text-white hover:bg-[#BE552B]"
                      >
                        Mark Seen
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {subTab === "record" && data?.user && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="wt-card p-5">
            <div className="text-xs text-[#8C8880]">On-Time Rate</div>
            <div
              className={`mt-1 font-serif text-3xl font-bold ${
                data.user.on_time_rate_pct < 80 ? "text-[#9E4742]" : "text-[#3F6951]"
              }`}
            >
              {data.user.on_time_rate_pct}%
            </div>
          </div>
          <div className="wt-card p-5">
            <div className="text-xs text-[#8C8880]">Completed Early</div>
            <div className="mt-1 font-serif text-3xl font-bold text-[#3F6951]">{data.user.completed_early}</div>
          </div>
          <div className="wt-card p-5">
            <div className="text-xs text-[#8C8880]">On Time</div>
            <div className="mt-1 font-serif text-3xl font-bold text-[#161514]">{data.user.completed_on_time}</div>
          </div>
          <div className="wt-card p-5">
            <div className="text-xs text-[#8C8880]">Late in Past</div>
            <div className="mt-1 font-serif text-3xl font-bold text-[#C85A2E]">{data.user.completed_late_past}</div>
          </div>
        </div>
      )}

      {/* Visual Handover Classroom Modal for Incoming Merchandiser */}
      {openClassroom && (
        <HandoverClassroomModal
          handover={openClassroom}
          canAcknowledge={true}
          onUpdated={(next) => {
            setOpenClassroom(next);
            setHandovers((prev) => prev.map((h) => (h.id === next.id ? next : h)));
            if (next.status === "completed") {
              flash(`Handover complete! You have reviewed and taken charge of all ${next.total_styles} style(s).`);
              onRefreshParent();
            }
          }}
          onOpenStyle={(sid) => {
            setOpenClassroom(null);
            onOpenStyle(sid);
          }}
          onClose={() => setOpenClassroom(null)}
        />
      )}

      {/* True Mobile-First Thumb-Friendly Bottom Tab Bar (phones & tablets) */}
      <nav
        aria-label="Mobile Staff Navigation"
        className="wt-mobile-bottom-nav fixed bottom-0 left-0 right-0 z-30 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-6 gap-1">
          {(
            [
              { key: "tasks", label: "Tasks", icon: ClipboardCheck, count: totalActionTasks },
              { key: "orders", label: "POs", icon: BookOpen, count: myBuyersPos.length },
              { key: "comms", label: "Chat", icon: MessageSquare, count: commsUnread },
              { key: "waiting", label: "Waiting", icon: Clock, count: data?.waiting_tasks.length ?? 0 },
              { key: "alerts", label: "Alerts", icon: Bell, count: unreadAlerts },
              { key: "record", label: "Record", icon: Trophy, count: 0 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setSubTab(item.key);
                  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className={`relative flex flex-col items-center justify-center rounded-xl py-1.5 text-[10px] font-semibold transition ${
                  active ? "bg-[#FFF3EC] text-[#DC5F30]" : "text-[#7A756D]"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="mt-0.5">{item.label}</span>
                {item.count > 0 && (
                  <span className="absolute right-2 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#DC5F30] px-1 text-[9px] font-bold text-white">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
