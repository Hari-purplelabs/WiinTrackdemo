"use client";

import React, { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, BellOff, Download, Phone } from "lucide-react";
import type { PersonPerformanceData, UserItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatMoney } from "@/lib/currency";
import TimelineBar from "@/components/TimelineBar";

interface Props {
  users: UserItem[];
  selectedPersonId: number | null;
  backLabel?: string;
  onSelectPerson: (userId: number | null) => void;
  onOpenStyle: (styleId: number) => void;
}

export default function TeamPerformanceView({
  users,
  selectedPersonId,
  backLabel = "Back to Team",
  onSelectPerson,
  onOpenStyle,
}: Props) {
  const [perf, setPerf] = useState<PersonPerformanceData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!selectedPersonId) {
      setPerf(null);
      return;
    }
    setLoading(true);
    api
      .getPersonPerformance(selectedPersonId)
      .then(setPerf)
      .finally(() => setLoading(false));
  }, [selectedPersonId]);

  const managers = users.filter((u) => u.role === "manager" && u.active);
  const merchandisers = users.filter((u) => u.role === "merchandiser" && u.active);

  if (selectedPersonId) {
    if (loading || !perf) {
      return <div className="py-16 text-center text-sm text-[#6B6860]">Loading performance profile...</div>;
    }

    const { user, summary, trend, buyers, direct_reports } = perf;
    const maxTrend = Math.max(...trend.map((t) => t.early + t.on_time + t.late), 1);

    return (
      <div className="space-y-6">
        <button
          onClick={() => onSelectPerson(null)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#141413] shadow-[0_1px_2px_rgba(20,20,19,0.03)] transition hover:border-[#C96442] hover:text-[#C96442]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </button>

        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#E6E2D8] bg-white p-6">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-[#C96442]">{user.role}</span>
            <h1 className="mt-1 font-serif text-3xl font-semibold text-[#141413]">{user.name}</h1>
            <p className="mt-1 text-xs text-[#6B6860]">
              {user.email} · {user.phone}
              {user.manager_name ? ` · Reports to ${user.manager_name}` : ""}
              {user.on_leave ? ` · On leave (covered by ${user.cover_user_name || "none"})` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {user.push_permission_status === "denied" && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FBF1F0] px-3 py-1.5 text-xs font-semibold text-[#9E4742]">
                <BellOff className="h-3.5 w-3.5" /> Phone alerts off
              </span>
            )}
            <a
              href={api.staffScorecardCsvUrl(user.id)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C96442] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#B55333]"
            >
              <Download className="h-3.5 w-3.5" /> Export Scorecard
            </a>
            <a
              href={`tel:${user.phone}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3.5 py-2 text-xs font-semibold text-[#141413] hover:border-[#C96442]"
            >
              <Phone className="h-3.5 w-3.5 text-[#C96442]" /> Call
            </a>
          </div>
        </section>

        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="On-Time Rate" value={`${summary.on_time_rate_pct}%`} tone={summary.on_time_rate_pct < 80 ? "red" : "green"} />
          <StatCard label="Completed Early" value={String(summary.completed_early)} tone="green" sub="Ahead of plan" />
          <StatCard label="Completed On Time" value={String(summary.completed_on_time)} tone="green" sub="Per timeline" />
          <StatCard label="Late in the Past" value={String(summary.completed_late_past)} tone="orange" sub="Finished late" />
          <StatCard label="Overdue Now" value={String(summary.currently_overdue)} tone={summary.currently_overdue > 0 ? "red" : "green"} sub="Active delays" />
          <StatCard label="Orders / Styles" value={`${summary.orders_count} / ${summary.styles_count}`} sub={`${summary.active_styles_count} active now`} />
        </div>

        {trend.length > 0 && (
          <section className="rounded-2xl border border-[#E6E2D8] bg-white p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-lg font-semibold text-[#141413]">6-Month Timeliness Trend</h2>
                <p className="text-xs text-[#6B6860]">Completed steps compared against their planned timeline</p>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-[#6B6860]">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#3F6951]" /> Early</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#C96442]" /> On time</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#9E4742]" /> Late</span>
              </div>
            </div>
            <div className="flex h-40 items-end gap-4 pt-2">
              {trend.map((t) => {
                const total = t.early + t.on_time + t.late;
                const hPct = Math.max(12, Math.round((total / maxTrend) * 100));
                const ePct = (t.early / Math.max(total, 1)) * 100;
                const oPct = (t.on_time / Math.max(total, 1)) * 100;
                const lPct = (t.late / Math.max(total, 1)) * 100;
                return (
                  <div key={t.month} className="flex flex-1 flex-col items-center">
                    <div className="mb-1 text-[11px] text-[#6B6860] tabular-nums">{total}</div>
                    <div className="flex h-28 w-full items-end justify-center">
                      <div className="flex w-full max-w-[48px] flex-col-reverse overflow-hidden rounded-t-lg" style={{ height: `${hPct}%` }}>
                        <div style={{ height: `${ePct}%` }} className="bg-[#3F6951]" title={`Early: ${t.early}`} />
                        <div style={{ height: `${oPct}%` }} className="bg-[#C96442]" title={`On time: ${t.on_time}`} />
                        <div style={{ height: `${lPct}%` }} className="bg-[#9E4742]" title={`Late: ${t.late}`} />
                      </div>
                    </div>
                    <div className="mt-2 text-xs font-semibold text-[#141413]">{t.month}</div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {direct_reports.length > 0 && (
          <section className="rounded-2xl border border-[#E6E2D8] bg-white p-5">
            <h2 className="mb-3 font-serif text-lg font-semibold text-[#141413]">Merchandisers Under {user.name}</h2>
            <div className="flex flex-wrap gap-2">
              {direct_reports.map((dr) => (
                <button
                  key={dr.id}
                  onClick={() => onSelectPerson(dr.id)}
                  className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3.5 py-2 text-xs font-semibold text-[#141413] hover:border-[#C96442]"
                >
                  {dr.name}
                  {dr.push_permission_status === "denied" && <span className="ml-1.5 text-[#9E4742]">(Push off)</span>}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-4">
          <h2 className="font-serif text-xl font-semibold text-[#141413]">Buyers & Styles Followed by {user.name}</h2>
          {buyers.length === 0 ? (
            <div className="rounded-2xl border border-[#E6E2D8] bg-white p-8 text-center text-sm text-[#6B6860]">
              No styles currently assigned. Use Assignments to drag styles to {user.name}.
            </div>
          ) : (
            buyers.map((b) => (
              <div key={b.buyer_name} className="rounded-2xl border border-[#E6E2D8] bg-white p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE4] pb-3">
                  <div>
                    <h3 className="font-serif text-lg font-semibold text-[#C96442]">{b.buyer_name}</h3>
                    <p className="text-xs text-[#6B6860] tabular-nums">
                      {b.styles_count} {b.styles_count === 1 ? "style" : "styles"} · {b.total_pieces.toLocaleString()} pcs ·{" "}
                      {formatMoney(b.total_value, b.currency)}
                    </p>
                  </div>
                </div>
                <div className="space-y-3">
                  {b.styles.map((st) => (
                    <div
                      key={st.id}
                      onClick={() => onOpenStyle(st.id)}
                      className="group flex cursor-pointer flex-col gap-4 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5]/60 p-4 transition hover:border-[#C96442] hover:bg-white lg:flex-row lg:items-center"
                    >
                      <div className="flex flex-1 items-center gap-3.5">
                        {st.thumbnail_url && (
                          <img src={mediaUrl(st.thumbnail_url)} alt={st.style_name} className="h-14 w-14 shrink-0 rounded-xl border border-[#E6E2D8] object-cover" />
                        )}
                        <div>
                          <div className="font-serif text-base font-semibold text-[#141413] group-hover:text-[#C96442]">{st.style_name}</div>
                          <div className="text-xs text-[#6B6860] tabular-nums">
                            PO {st.po_number} · {st.total_pieces.toLocaleString()} pcs · Ship {st.shipment_date || "TBD"}
                          </div>
                        </div>
                      </div>
                      <div className="w-full lg:w-[340px]">
                        <div className="mb-1 flex justify-between text-xs">
                          <span className={st.schedule_state === "late" ? "font-semibold text-[#9E4742]" : "font-semibold text-[#3F6951]"}>
                            {st.schedule_summary}
                          </span>
                          <span className="text-[#6B6860]">{st.completed_steps}/{st.total_steps} steps</span>
                        </div>
                        <TimelineBar steps={st.timeline_steps} compact />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Team</h1>
        <p className="mt-0.5 text-xs text-[#8C8880]">
          Click any manager or merchandiser to inspect their assigned buyers, active styles, 6-month timeliness trend, and downloadable scorecard.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">Team Managers ({managers.length})</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {managers.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onSelectPerson(m.id)}
              className="wt-card wt-card-hover group p-5 text-left"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#F0804B] to-[#CE5224] text-xs font-bold text-white">
                    {m.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase()}
                  </span>
                  <div>
                    <div className="text-[15px] font-semibold text-[#161514] group-hover:text-[#DC5F30]">{m.name}</div>
                    <div className="text-xs text-[#8C8880]">
                      {merchandisers.filter((x) => x.manager_id === m.id).length} merchandisers · {m.active_styles_count} styles
                    </div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[#B4B0A8] transition group-hover:translate-x-0.5 group-hover:text-[#DC5F30]" />
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-[#F2F0EB] pt-3 text-xs">
                <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 font-semibold text-[#3F6951]">{m.on_time_rate_pct}% on-time</span>
                {m.overdue_count > 0 ? (
                  <span className="font-semibold text-[#A64D48]">{m.overdue_count} late in team</span>
                ) : (
                  <span className="text-[#8C8880]">All on schedule</span>
                )}
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#8C8880]">Merchandisers ({merchandisers.length})</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {merchandisers.map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => onSelectPerson(u.id)}
              className="wt-card wt-card-hover group p-5 text-left"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#F4CAB4] to-[#DC5F30] text-xs font-bold text-white">
                    {u.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase()}
                  </span>
                  <div>
                    <div className="text-[15px] font-semibold text-[#161514] group-hover:text-[#DC5F30]">{u.name}</div>
                    <div className="text-xs text-[#8C8880]">Manager: {u.manager_name || "—"}</div>
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                    u.on_time_rate_pct < 80 ? "bg-[#FBF1F0] text-[#A64D48]" : "bg-[#EDF3EE] text-[#3F6951]"
                  }`}
                >
                  {u.on_time_rate_pct}%
                </span>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#F2F0EB] pt-3 text-xs text-[#64615B]">
                <span>{u.active_styles_count} active {u.active_styles_count === 1 ? "style" : "styles"}</span>
                <div className="flex items-center gap-2">
                  {u.overdue_count > 0 && <span className="font-semibold text-[#A64D48]">{u.overdue_count} late</span>}
                  {u.push_permission_status === "denied" && (
                    <span className="rounded-full bg-[#FBF1F0] px-2 py-0.5 text-[10px] font-semibold text-[#A64D48]">Push off</span>
                  )}
                  {u.on_leave && (
                    <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#D45628]">
                      Leave → {u.cover_user_name}
                    </span>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function StatCard({ label, value, sub, tone = "default" }: { label: string; value: string; sub?: string; tone?: "default" | "green" | "red" | "orange" }) {
  return (
    <div className="rounded-2xl border border-[#E6E2D8] bg-white p-4">
      <div className="text-[11px] font-medium text-[#6B6860]">{label}</div>
      <div
        className={`mt-1.5 font-serif text-2xl font-bold tabular-nums ${
          tone === "green" ? "text-[#3F6951]" : tone === "red" ? "text-[#9E4742]" : tone === "orange" ? "text-[#C96442]" : "text-[#141413]"
        }`}
      >
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[11px] text-[#8A857C]">{sub}</div>}
    </div>
  );
}
