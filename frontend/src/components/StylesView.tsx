"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, ChevronLeft, ChevronRight, FileText, GitBranch, Pin, SlidersHorizontal, Trash2, Users, X } from "lucide-react";
import type { StyleItem, UserItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatMoney } from "@/lib/currency";
import TimelineBar from "@/components/TimelineBar";

interface Props {
  styles: StyleItem[];
  users?: UserItem[];
  total: number;
  page: number;
  totalPages: number;
  sortBy: string;
  initialFilter?: "all" | "late" | "on_time";
  stageFilter?: { key: string; label: string } | null;
  riskRowTints?: boolean;
  canPin?: boolean;
  isOwner?: boolean;
  onClearStageFilter?: () => void;
  onChangePage: (page: number) => void;
  onChangeSort: (sort: string) => void;
  onOpenStyle: (styleId: number) => void;
  onRefresh: () => void;
}

function getStyleRiskRowClass(st: StyleItem): string {
  const steps = st.timeline_steps || [];
  let reds = 0;
  let oranges = 0;
  for (const s of steps) {
    if (s.color === "red") reds += 1;
    else if (s.color === "orange" || s.color === "amber") oranges += 1;
  }
  if (reds > 1 || oranges > 3) return "wt-risk-red";
  if (reds === 1 || oranges >= 2) return "wt-risk-dark-orange";
  if (oranges === 1 || st.schedule_state === "attention") return "wt-risk-light-orange";
  return "wt-risk-green";
}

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

export default function StylesView({
  styles,
  users = [],
  total,
  page,
  totalPages,
  sortBy,
  initialFilter = "all",
  stageFilter = null,
  riskRowTints = false,
  canPin = true,
  isOwner = false,
  onClearStageFilter,
  onChangePage,
  onChangeSort,
  onOpenStyle,
  onRefresh,
}: Props) {
  const [filter, setFilter] = useState<"all" | "late" | "on_time">(initialFilter);
  const [pinningId, setPinningId] = useState<number | null>(null);
  const [selectedStyleIds, setSelectedStyleIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState("");
  const [bulkMerchId, setBulkMerchId] = useState<number | "">("");
  const [bulkMgrId, setBulkMgrId] = useState<number | "">("");
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  const managers = useMemo(() => users.filter((u) => u.role === "manager" && u.active), [users]);
  const merchandisers = useMemo(() => users.filter((u) => u.role === "merchandiser" && u.active), [users]);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    setSelectedStyleIds((prev) => prev.filter((id) => styles.some((s) => s.id === id)));
  }, [styles]);

  const handleBulkStyles = async (action: "reassign" | "pin" | "unpin" | "delete") => {
    if (selectedStyleIds.length === 0) return;
    if (action === "reassign" && !bulkMerchId && !bulkMgrId) {
      setBulkMsg("Pick a Merchandiser or Manager to reassign the selected styles.");
      return;
    }
    setBulkBusy(true);
    setBulkMsg("");
    try {
      const res = await api.bulkStylesAction({
        style_ids: selectedStyleIds,
        action,
        assigned_merchandiser_id: action === "reassign" && bulkMerchId ? Number(bulkMerchId) : undefined,
        assigned_manager_id: action === "reassign" && bulkMgrId ? Number(bulkMgrId) : undefined,
      });
      setConfirmBulkDelete(false);
      setSelectedStyleIds([]);
      setBulkMsg(
        action === "delete"
          ? `Removed ${res.affected} selected style${res.affected === 1 ? "" : "s"}.`
          : action === "pin"
          ? `Pinned ${res.affected} style${res.affected === 1 ? "" : "s"} to top.`
          : action === "unpin"
          ? `Unpinned ${res.affected} style${res.affected === 1 ? "" : "s"}.`
          : `Reassigned ${res.affected} style${res.affected === 1 ? "" : "s"} and notified staff.`
      );
      onRefresh();
    } catch (e) {
      setBulkMsg(`Bulk action failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
      setConfirmBulkDelete(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const stageScoped = useMemo(() => {
    if (!stageFilter) return styles;
    const sk = stageFilter.key.trim().toLowerCase();
    return styles.filter((s) =>
      (s.timeline_steps || []).some(
        (cp) => cp.stage_key.toLowerCase() === sk && cp.step_state === "current"
      )
    );
  }, [styles, stageFilter]);

  const filtered = useMemo(() => {
    if (filter === "late") return stageScoped.filter((s) => s.schedule_state === "late" || s.schedule_state === "attention");
    if (filter === "on_time") return stageScoped.filter((s) => s.schedule_state === "on_time" || s.schedule_state === "waiting");
    return stageScoped;
  }, [stageScoped, filter]);

  const lateCount = stageScoped.filter((s) => s.schedule_state === "late" || s.schedule_state === "attention").length;
  const onTimeCount = stageScoped.filter((s) => s.schedule_state === "on_time" || s.schedule_state === "waiting").length;

  const handleTogglePin = async (e: React.MouseEvent, st: StyleItem) => {
    e.stopPropagation();
    if (!canPin) return;
    setPinningId(st.id);
    try {
      await api.updateStyle(st.id, { pinned: !st.pinned });
      onRefresh();
    } finally {
      setPinningId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">
            {stageFilter ? `${stageFilter.label} — Active Styles` : "Styles"}
          </h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            {stageFilter
              ? `${stageScoped.length} active merchandising ${stageScoped.length === 1 ? "style" : "styles"} currently on ${stageFilter.label} — click any card for steps, colorways & proof photos.`
              : `${total} active merchandising styles — click any card for parallel sampling, Pantone colorways, tech packs, and proof photos.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-xl border border-[#ECEAE4] bg-white p-1 text-xs font-medium shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`rounded-lg px-3 py-1.5 transition ${
                filter === "all"
                  ? "bg-gradient-to-b from-[#EC7340] to-[#CE5224] font-semibold text-white shadow-xs"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              All ({stageScoped.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("late")}
              className={`rounded-lg px-3 py-1.5 transition ${
                filter === "late"
                  ? "bg-[#B35752] font-semibold text-white shadow-xs"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              Needs attention ({lateCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter("on_time")}
              className={`rounded-lg px-3 py-1.5 transition ${
                filter === "on_time"
                  ? "bg-[#567E66] font-semibold text-white shadow-xs"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              On time ({onTimeCount})
            </button>
          </div>

          <div className="inline-flex items-center gap-2 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-2 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#8C8880]" />
            <span className="text-[#8C8880]">Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => onChangeSort(e.target.value)}
              className="bg-transparent font-semibold text-[#161514] outline-none"
            >
              <option value="priority">Priority (Late first)</option>
              <option value="delivery_date">Delivery date</option>
              <option value="pieces">Number of pieces</option>
              <option value="value">Order value</option>
              <option value="buyer">Buyer name</option>
              <option value="person">Assigned person</option>
              <option value="inward_date">Inward date</option>
            </select>
          </div>

          {canPin && filtered.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const allVis = filtered.every((s) => selectedStyleIds.includes(s.id));
                setSelectedStyleIds(allVis ? [] : filtered.map((s) => s.id));
              }}
              className="rounded-xl border border-[#ECEAE4] bg-white px-3 py-2 text-xs font-semibold text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
            >
              {filtered.every((s) => selectedStyleIds.includes(s.id))
                ? "Clear Selection"
                : `Select All (${filtered.length})`}
            </button>
          )}
        </div>
      </div>

      {bulkMsg && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#F5D5C5] bg-[#FFF3EC] px-4 py-2.5 text-xs font-semibold text-[#C84E21]">
          <span>{bulkMsg}</span>
          <button type="button" onClick={() => setBulkMsg("")} className="text-[#9A421A] hover:text-[#161514]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {canPin && selectedStyleIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAC5B2] bg-[#FFF6F0] px-4 py-3 text-xs shadow-xs">
          <div className="flex items-center gap-2.5">
            <span className="font-bold text-[#161514]">
              {selectedStyleIds.length} style{selectedStyleIds.length === 1 ? "" : "s"} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedStyleIds([])}
              className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:text-[#161514]"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(merchandisers.length > 0 || managers.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-2.5 py-1">
                <Users className="h-3.5 w-3.5 text-[#DC5F30]" />
                {merchandisers.length > 0 && (
                  <select
                    value={bulkMerchId}
                    onChange={(e) => setBulkMerchId(e.target.value ? Number(e.target.value) : "")}
                    className="bg-transparent text-[11px] font-semibold text-[#161514] outline-none"
                  >
                    <option value="">Merchandiser…</option>
                    {merchandisers.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                )}
                {managers.length > 0 && (
                  <select
                    value={bulkMgrId}
                    onChange={(e) => setBulkMgrId(e.target.value ? Number(e.target.value) : "")}
                    className="bg-transparent text-[11px] font-semibold text-[#161514] outline-none"
                  >
                    <option value="">Manager…</option>
                    {managers.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={bulkBusy || (!bulkMerchId && !bulkMgrId)}
                  onClick={() => handleBulkStyles("reassign")}
                  className="rounded-lg bg-[#161514] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#32302D] disabled:opacity-40"
                >
                  Reassign
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => handleBulkStyles("pin")}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 font-semibold text-[#5B5852] transition hover:border-[#DC5F30] hover:text-[#DC5F30] disabled:opacity-50"
            >
              <Pin className="h-3.5 w-3.5" /> Pin
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => handleBulkStyles("unpin")}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 font-semibold text-[#5B5852] transition hover:text-[#161514] disabled:opacity-50"
            >
              Unpin
            </button>
            {isOwner && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setConfirmBulkDelete(true)}
                className="inline-flex items-center gap-1 rounded-xl bg-[#9E4742] px-3 py-1.5 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete ({selectedStyleIds.length})
              </button>
            )}
          </div>
        </div>
      )}

      {stageFilter && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2D3C2] bg-[#FFF6F0]/90 px-4 py-2.5 text-xs backdrop-blur-md">
          <div className="flex items-center gap-2 text-[#A84820]">
            <GitBranch className="h-3.5 w-3.5 text-[#DC5F30]" />
            <span>
              Filtered by bottleneck stage:{" "}
              <strong className="font-semibold text-[#161514]">{stageFilter.label}</strong> ({stageScoped.length}{" "}
              {stageScoped.length === 1 ? "style" : "styles"} currently on this step)
            </span>
          </div>
          {onClearStageFilter && (
            <button
              type="button"
              onClick={onClearStageFilter}
              className="inline-flex items-center gap-1 rounded-full border border-[#EAC5B2] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C25427] transition hover:bg-[#FFF3EC]"
            >
              Clear stage filter <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {riskRowTints && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-2xl border border-white/80 bg-white/65 px-4 py-2 text-[11px] text-[#5B5852] backdrop-blur-md">
          <span className="font-semibold text-[#161514]">Row Highlight Mode ON:</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#649979]" /> All green
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#E59B5C]" /> 1 orange (light orange)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#D45E2A]" /> 2–3 oranges or 1 red (dark orange)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#B84A45]" /> &gt;3 oranges or &gt;1 red (red)
          </span>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="wt-card p-12 text-center text-sm text-[#8C8880]">
          No styles match this filter right now.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((st) => {
            const isLate = st.schedule_state === "late";
            const isAttention = st.schedule_state === "attention";
            const isOnTime = st.schedule_state === "on_time";
            const statusPill = isLate
              ? { cls: "bg-[#FBF1F0] text-[#9E4742]", dot: "bg-[#B55B56]" }
              : isAttention
              ? { cls: "bg-[#FFF4EE] text-[#C25427]", dot: "bg-[#D4673A]" }
              : isOnTime
              ? { cls: "bg-[#EDF3EE] text-[#3F6951]", dot: "bg-[#6E997E]" }
              : { cls: "bg-[#FBF6EC] text-[#8E642A]", dot: "bg-[#C28D47]" };

            const riskTintCls = riskRowTints ? getStyleRiskRowClass(st) : "";
            const isCardSelected = selectedStyleIds.includes(st.id);

            return (
              <div
                key={st.id}
                onClick={() => onOpenStyle(st.id)}
                className={`wt-card wt-card-hover group cursor-pointer p-5 ${riskTintCls} ${
                  isCardSelected ? "ring-2 ring-[#DC5F30]/60 bg-[#FFF8F4]/75" : ""
                }`}
              >
                <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    {canPin && (
                      <div
                        className="pt-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isCardSelected}
                          title="Select style for bulk action"
                          onChange={() =>
                            setSelectedStyleIds((prev) =>
                              prev.includes(st.id) ? prev.filter((id) => id !== st.id) : [...prev, st.id]
                            )
                          }
                          className="h-4 w-4 cursor-pointer accent-[#DC5F30]"
                        />
                      </div>
                    )}
                    <div className="wt-garment-frame relative flex h-[86px] w-[86px] shrink-0 items-center justify-center overflow-hidden rounded-2xl p-1.5 transition group-hover:scale-[1.02]">
                      {st.thumbnail_url ? (
                        <img
                          src={mediaUrl(st.thumbnail_url)}
                          alt={st.style_name}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[11px] font-medium text-[#9A968E]">
                          No flat
                        </div>
                      )}
                      {st.tech_pack_filename && (
                        <span className="absolute bottom-1 right-1 rounded-md bg-white/90 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-[#5B5852] shadow-xs ring-1 ring-[#ECEAE4]">
                          TP
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[#DC5F30]">
                          {st.buyer_name}
                        </span>
                        <span className="text-[#D4D0C8]">·</span>
                        <span className="text-xs font-medium text-[#8C8880]">PO {st.po_number}</span>
                        {st.is_rfq && (
                          <span className="rounded-full bg-[#F4F3EF] px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                            RfQ Inquiry
                          </span>
                        )}
                        {st.spec_status === "sketch_only" && (
                          <span className="rounded-full bg-[#FFF6EB] px-2 py-0.5 text-[10px] font-semibold text-[#B45309]">
                            Sketch Only
                          </span>
                        )}
                        {(st.licensor || st.license_name) && (
                          <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#D45628]">
                            {[st.licensor, st.license_name].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        {(st.pending_inputs_count || 0) > 0 && (
                          <span className="rounded-full bg-[#FFF6EB] px-2 py-0.5 text-[10px] font-semibold text-[#B45309]">
                            {st.pending_inputs_count} input{st.pending_inputs_count === 1 ? "" : "s"} pending
                          </span>
                        )}
                        {st.merchandising_handoff_ready && (
                          <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                            Test Sample Sent · Handoff Ready
                          </span>
                        )}
                        {st.tech_pack_filename && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                            <FileText className="h-2.5 w-2.5 text-[#DC5F30]" /> Tech Pack
                          </span>
                        )}
                        {canPin && (
                          <button
                            type="button"
                            title={st.pinned ? "Unpin from top" : "Pin to top"}
                            disabled={pinningId === st.id}
                            onClick={(e) => handleTogglePin(e, st)}
                            className={`ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] transition ${
                              st.pinned
                                ? "bg-[#FFF3EC] font-semibold text-[#DC5F30]"
                                : "text-[#A7A39A] opacity-0 hover:bg-[#F6F5F2] hover:text-[#161514] group-hover:opacity-100"
                            }`}
                          >
                            <Pin className="h-3 w-3" />
                            {st.pinned ? "Pinned" : "Pin"}
                          </button>
                        )}
                      </div>

                      <h2 className="mt-1 text-[17px] font-semibold tracking-[-0.015em] text-[#161514] group-hover:text-[#DC5F30]">
                        {st.style_name}
                      </h2>

                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#64615B] tabular-nums">
                        <span className="font-semibold text-[#161514]">
                          {st.total_pieces > 0 ? `${st.total_pieces.toLocaleString()} pcs` : "Qty TBD"}
                        </span>
                        {st.total_value > 0 && (
                          <span>
                            {formatMoney(st.total_value, st.currency)}{" "}
                            <span className="text-[#9A968E]">{st.currency}</span>
                          </span>
                        )}
                        {st.sample_size && (
                          <span className="rounded-md bg-[#F6F5F2] px-1.5 py-0.5 text-[11px] font-medium text-[#5B5852]">
                            Sample: {st.sample_size}
                          </span>
                        )}
                        <span>Ship {formatDateShort(st.shipment_date)}</span>
                        <span>
                          Merchandiser:{" "}
                          <strong className="font-semibold text-[#161514]">
                            {st.effective_merchandiser_name || "Unassigned"}
                          </strong>
                          {st.is_covered_on_leave ? " (Cover)" : ""}
                        </span>
                        {st.assigned_manager_name && (
                          <span>
                            Manager:{" "}
                            <strong className="font-medium text-[#4A4742]">
                              {st.assigned_manager_name}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="w-full shrink-0 lg:w-[400px] xl:w-[450px]">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusPill.cls}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${statusPill.dot}`} />
                        {st.schedule_summary}
                      </span>
                      <div className="flex items-center gap-2 text-xs text-[#8C8880] tabular-nums">
                        <span>
                          {st.completed_steps} of {st.total_steps} steps
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-[#B4B0A8] transition group-hover:translate-x-0.5 group-hover:text-[#DC5F30]" />
                      </div>
                    </div>

                    <TimelineBar
                      steps={st.timeline_steps}
                      compact
                      planningComplete={st.planning_complete !== false}
                      onSelectStep={() => onOpenStyle(st.id)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 text-xs text-[#64615B]">
          <span>
            Page <strong className="text-[#161514]">{page}</strong> of{" "}
            <strong className="text-[#161514]">{totalPages}</strong> ({total} styles)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onChangePage(page - 1)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-1.5 font-semibold text-[#161514] hover:border-[#DC5F30]/50 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onChangePage(page + 1)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-1.5 font-semibold text-[#161514] hover:border-[#DC5F30]/50 disabled:opacity-40"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
      {confirmBulkDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/45 p-4 backdrop-blur-[2px]">
          <div className="wt-card w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF1F0] text-[#9E4742]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[#161514]">
                  Remove {selectedStyleIds.length} Selected Style{selectedStyleIds.length === 1 ? "" : "s"}?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#64615B]">
                  These {selectedStyleIds.length} style{selectedStyleIds.length === 1 ? "" : "s"} will be removed from active tracking and Excel exports.
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setConfirmBulkDelete(false)}
                className="rounded-xl border border-[#ECEAE4] bg-white px-4 py-2 font-semibold text-[#5B5852] transition hover:bg-[#FAF9F6]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => handleBulkStyles("delete")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#9E4742] px-4 py-2 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {bulkBusy ? "Removing..." : `Remove ${selectedStyleIds.length}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
