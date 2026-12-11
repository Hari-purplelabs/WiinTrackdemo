"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  GraduationCap,
  MessageCircle,
  Package,
  PhoneCall,
  Pin,
  ShieldAlert,
  X,
} from "lucide-react";
import type { MerchandiserHandoverItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";

interface Props {
  handover: MerchandiserHandoverItem;
  canAcknowledge: boolean;
  onUpdated: (next: MerchandiserHandoverItem) => void;
  onOpenStyle: (styleId: number) => void;
  onClose: () => void;
}

export default function HandoverClassroomModal({
  handover,
  canAcknowledge,
  onUpdated,
  onOpenStyle,
  onClose,
}: Props) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [acking, setAcking] = useState(false);

  const briefings = handover.briefings || [];
  const active = briefings[selectedIdx] || briefings[0];
  const ackSet = new Set(handover.acknowledged_style_ids || []);
  const pct = handover.total_styles > 0 ? Math.round((handover.acknowledged_count / handover.total_styles) * 100) : 100;

  const handleAck = async (styleId: number) => {
    setAcking(true);
    try {
      const updated = await api.acknowledgeHandoverStyle(handover.id, styleId);
      onUpdated(updated);
      // Auto-advance to the next unreviewed style card like a guided classroom!
      const nextIdx = briefings.findIndex((b, idx) => idx > selectedIdx && !updated.acknowledged_style_ids.includes(b.style_id));
      if (nextIdx >= 0) setSelectedIdx(nextIdx);
    } finally {
      setAcking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/45 p-3 backdrop-blur-sm sm:p-5">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/80 bg-[#FAF9F6] shadow-2xl">
        {/* Top Classroom Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E8E3D9] bg-gradient-to-r from-[#191817] via-[#221F1D] to-[#2F1D14] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#F5B971] to-[#DC5F30] text-white shadow-md">
              <GraduationCap className="h-5 w-5" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[16px] font-bold tracking-[-0.015em]">Visual Handover Classroom</h2>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#F7D7A8]">
                  {handover.from_user_name} → {handover.to_user_name}
                </span>
              </div>
              <p className="mt-0.5 text-[11.5px] text-white/75">
                {handover.reason} · {handover.acknowledged_count} of {handover.total_styles} style(s) reviewed & signed off ({pct}%)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/15 bg-white/10 p-2 text-white hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Progress Strip */}
        <div className="h-1.5 w-full bg-[#EAE5DB]">
          <div className="h-full bg-gradient-to-r from-[#DC5F30] to-[#34B772] transition-all duration-300" style={{ width: `${pct}%` }} />
        </div>

        {/* Body: Style Lesson Rail + Visual Briefing Classroom */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Style Lessons Sidebar / Top Strip */}
          <div className="shrink-0 overflow-x-auto border-b border-[#EAE5DB] bg-white/75 p-3 lg:w-64 lg:overflow-y-auto lg:border-b-0 lg:border-r">
            <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-[0.06em] text-[#8C8880]">
              Transferred Styles ({briefings.length})
            </div>
            <div className="flex gap-2 lg:flex-col">
              {briefings.map((b, idx) => {
                const done = ackSet.has(b.style_id);
                const isSel = idx === selectedIdx;
                return (
                  <button
                    key={b.style_id}
                    type="button"
                    onClick={() => setSelectedIdx(idx)}
                    className={`flex min-w-[200px] items-center gap-2.5 rounded-2xl border p-2.5 text-left transition lg:min-w-0 lg:w-full ${
                      isSel
                        ? "border-[#DC5F30] bg-[#FFF5EF] shadow-2xs"
                        : "border-[#ECE7DD] bg-white hover:border-[#DFD8CA]"
                    }`}
                  >
                    <div className="wt-garment-frame flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl p-1">
                      {b.thumbnail_url ? (
                        <img src={mediaUrl(b.thumbnail_url)} alt={b.style_name} className="h-full w-full object-contain" />
                      ) : (
                        <BookOpen className="h-4 w-4 text-[#A29D94]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11.5px] font-bold text-[#161514]">{b.style_name}</div>
                      <div className="truncate text-[10px] text-[#7A756D]">
                        {b.buyer_name} · {b.completed_count}/{b.total_steps} steps
                      </div>
                    </div>
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2F6B4B]" />
                    ) : (
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#DC5F30]" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Style Visual Classroom Canvas */}
          {active ? (
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {/* Lesson 1: Garment & Commercial Snapshot */}
              <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#EAE5DB] bg-white p-4 shadow-2xs">
                <div className="flex items-start gap-3.5">
                  <div className="wt-garment-frame flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl p-1.5">
                    {active.thumbnail_url ? (
                      <img src={mediaUrl(active.thumbnail_url)} alt={active.style_name} className="h-full w-full object-contain" />
                    ) : (
                      <Package className="h-7 w-7 text-[#9A958C]" />
                    )}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#C96442]">
                      <span>{active.buyer_name}</span>
                      <span>·</span>
                      <span>PO {active.po_number}</span>
                    </div>
                    <h3 className="mt-0.5 text-[17px] font-bold text-[#161514]">{active.style_name}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[#5B5852]">
                      <span>{active.total_pieces.toLocaleString()} pcs</span>
                      {active.shipment_date && (
                        <span className="inline-flex items-center gap-1 font-semibold text-[#161514]">
                          <Clock className="h-3.5 w-3.5 text-[#DC5F30]" />
                          Ship: {active.shipment_date}
                          {active.days_to_ship !== null ? ` (${active.days_to_ship}d left)` : ""}
                        </span>
                      )}
                    </div>
                    {active.fabric_description && (
                      <p className="mt-1 text-[11.5px] text-[#7A756D]">{active.fabric_description}</p>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onOpenStyle(active.style_id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-[#FAF8F4] px-3 py-2 text-xs font-semibold text-[#161514] hover:border-[#DC5F30]"
                >
                  Open Full Style
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Lesson 2: First 24 Hours Action Plan */}
              <div className="rounded-2xl border border-[#F0D5C5] bg-gradient-to-br from-[#FFF9F5] to-[#FFF2EA] p-4">
                <div className="text-[12px] font-bold uppercase tracking-wider text-[#B5471F]">
                  Step 1 · Your First 24 Hours Action Checklist
                </div>
                <ul className="mt-2 space-y-1.5">
                  {active.first_24h_checklist.map((item, i) => (
                    <li key={i} className="flex items-start gap-2 text-[12.5px] text-[#161514]">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#DC5F30] text-[10px] font-bold text-white">
                        {i + 1}
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Lesson 3: Pinned Meeting Directives & Buyer Penalty Clauses */}
              {(active.pinned_directives.length > 0 || active.penalty_flags.length > 0) && (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-2xl border border-[#EFE0C2] bg-[#FFFDF7] p-4">
                    <div className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wider text-[#8E5D0C]">
                      <Pin className="h-3.5 w-3.5" />
                      Meeting Notes & Keep-in-Mind ({active.pinned_directives.length})
                    </div>
                    {active.pinned_directives.length === 0 ? (
                      <p className="mt-2 text-xs text-[#8C8880]">No pinned Brand/PO/Style directives yet.</p>
                    ) : (
                      <div className="mt-2 space-y-2">
                        {active.pinned_directives.map((d, i) => (
                          <div key={i} className="rounded-xl border border-[#EFE2C6] bg-white p-2.5 text-xs">
                            <div className="font-bold text-[#161514]">
                              <span className="mr-1.5 rounded bg-[#FDF0D5] px-1.5 py-0.5 text-[9.5px] text-[#8E5D0C]">
                                {d.scope}
                              </span>
                              {d.title}
                            </div>
                            <p className="mt-1 text-[#5B5852]">{d.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-[#F0D4CF] bg-[#FFF8F7] p-4">
                    <div className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wider text-[#9E4742]">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Buyer Penalty Traps & Rejections
                    </div>
                    <div className="mt-2 space-y-1.5 text-xs">
                      {active.penalty_flags.map((pf, i) => (
                        <div key={`pf-${i}`} className="flex items-start gap-1.5 text-[#7A3531]">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{pf}</span>
                        </div>
                      ))}
                      {active.rejections.map((rj, i) => (
                        <div key={`rj-${i}`} className="rounded-lg bg-[#FBEAE8] px-2.5 py-1.5 font-medium text-[#9E4742]">
                          {rj}
                        </div>
                      ))}
                      {active.penalty_flags.length === 0 && active.rejections.length === 0 && (
                        <p className="text-[#8C8880]">No penalty traps or colorway rejections logged.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Lesson 4: Active Steps, Waiting on Buyer/Lab AWBs & Proof Gallery */}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-2xl border border-[#EAE5DB] bg-white p-4">
                  <div className="text-[11.5px] font-bold uppercase tracking-wider text-[#5B5852]">
                    Active Steps & Sent Samples ({active.active_steps.length + active.waiting_external.length})
                  </div>
                  <div className="mt-2 space-y-2 text-xs">
                    {active.active_steps.map((s) => (
                      <div key={s.checkpoint_id} className="rounded-xl border border-[#F0ECE4] bg-[#FAF9F6] p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#161514]">{s.stage_label}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              s.lag_hours > 0 ? "bg-[#FBF1F0] text-[#9E4742]" : "bg-[#EDF3EE] text-[#3F6951]"
                            }`}
                          >
                            {s.lag_hours > 0 ? `${s.lag_human} late` : "On track"}
                          </span>
                        </div>
                        {s.target_date && <div className="mt-0.5 text-[10.5px] text-[#7A756D]">Planned: {s.target_date}</div>}
                        {s.delay_reason && <div className="mt-1 text-[11px] text-[#9E4742]">Reason: {s.delay_reason}</div>}
                      </div>
                    ))}
                    {active.waiting_external.map((w, i) => (
                      <div key={`we-${i}`} className="rounded-xl border border-[#DCE6F5] bg-[#F4F8FD] p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#1E5AA8]">{w.stage_label} · Waiting on {w.external_party}</span>
                          {w.tracking_url && (
                            <a
                              href={w.tracking_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#1E5AA8] shadow-2xs"
                            >
                              Track {w.courier_awb}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Lesson 5: Outside Tiruppur Vendors + Completed Proof Snapshots */}
                <div className="rounded-2xl border border-[#EAE5DB] bg-white p-4">
                  <div className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wider text-[#5B5852]">
                    <Building2 className="h-3.5 w-3.5 text-[#8E5D0C]" />
                    Outside Vendors & Recent Context
                  </div>
                  <div className="mt-2 space-y-2 text-xs">
                    {active.vendors.map((v) => {
                      const digits = (v.phone || "").replace(/\D/g, "");
                      return (
                        <div key={v.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#F0ECE4] bg-[#FAF9F6] px-3 py-2">
                          <div className="min-w-0">
                            <div className="truncate font-bold text-[#161514]">{v.name}</div>
                            <div className="truncate text-[10.5px] text-[#7A756D]">
                              {v.stage_label} · {v.contact_person}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <a
                              href={`tel:${v.phone}`}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#161514] px-2 py-1 text-[10.5px] font-semibold text-white"
                            >
                              <PhoneCall className="h-3 w-3" />
                              Call
                            </a>
                            {digits && (
                              <a
                                href={`https://wa.me/${digits}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg bg-[#258B52] px-2 py-1 text-[10.5px] font-semibold text-white"
                              >
                                <MessageCircle className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {active.recent_comments.map((cm, i) => (
                      <div key={`cm-${i}`} className="rounded-lg bg-[#F7F5F0] px-2.5 py-1.5 text-[11px] text-[#5B5852]">
                        {cm}
                      </div>
                    ))}
                    {active.completed_steps.some((c) => c.proof_url) && (
                      <div className="pt-1">
                        <div className="mb-1 text-[10px] font-semibold uppercase text-[#8C8880]">Completed Proof Archive</div>
                        <div className="flex flex-wrap gap-2">
                          {active.completed_steps
                            .filter((c) => c.proof_url)
                            .slice(0, 4)
                            .map((c, i) => (
                              <a
                                key={i}
                                href={mediaUrl(c.proof_url)}
                                target="_blank"
                                rel="noreferrer"
                                className="group relative h-14 w-14 overflow-hidden rounded-xl border border-[#E5E0D6]"
                                title={c.stage_label}
                              >
                                <img src={mediaUrl(c.proof_url)} alt={c.stage_label} className="h-full w-full object-cover" />
                              </a>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Bottom Classroom Sign-Off Bar */}
        {active && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E8E3D9] bg-white px-6 py-3.5">
            <div className="text-xs text-[#5B5852]">
              Lesson <strong>{selectedIdx + 1}</strong> of <strong>{briefings.length}</strong> ·{" "}
              {ackSet.has(active.style_id)
                ? "Reviewed & signed off"
                : "Review every risk, vendor & 24h step above, then sign off"}
            </div>
            <div className="flex items-center gap-2">
              {canAcknowledge && !ackSet.has(active.style_id) ? (
                <button
                  type="button"
                  disabled={acking}
                  onClick={() => handleAck(active.style_id)}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-b from-[#2A7F54] to-[#1E6340] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:brightness-110 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {acking ? "Signing off…" : "I've Reviewed & Taken Charge"}
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-[#EDF5F0] px-3.5 py-2 text-xs font-semibold text-[#2F6B4B]">
                  <CheckCircle2 className="h-4 w-4" />
                  {ackSet.has(active.style_id) ? "Signed Off" : "Waiting for Incoming Merchandiser"}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
