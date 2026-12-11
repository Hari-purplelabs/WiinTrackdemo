"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Factory,
  Gauge,
  GitBranch,
  Inbox,
  Layers,
  Palette,
  Pencil,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Upload,
  Wallet,
} from "lucide-react";
import type { AnalyticsData, StyleItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatInrCompact, formatMoney } from "@/lib/currency";
import ExportGlobe3D from "@/components/ExportGlobe3D";

interface Props {
  data: AnalyticsData;
  styles: StyleItem[];
  ownerId: number;
  isOwner?: boolean;
  onOpenStyle: (styleId: number) => void;
  onOpenPerson: (userId: number) => void;
  onOpenVendor: (vendorId: number) => void;
  onOpenStage: (stageKey: string, stageLabel: string) => void;
  onOpenGlobe?: (poId?: number | null, buyerName?: string | null) => void;
  onGoToTab: (tab: string, stylesFilter?: "all" | "late" | "on_time") => void;
  onRefresh: () => void;
}

function MiniSparkline({ points, color }: { points: number[]; color: string }) {
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const span = Math.max(max - min, 1);
  const w = 66;
  const h = 24;
  const coords = points.map((v, i) => ({
    x: (i / Math.max(points.length - 1, 1)) * (w - 4) + 2,
    y: h - 3 - ((v - min) / span) * (h - 6),
  }));
  let d = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const cx = (prev.x + curr.x) / 2;
    d += ` C ${cx} ${prev.y}, ${cx} ${curr.y}, ${curr.x} ${curr.y}`;
  }
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-6 w-[66px] overflow-visible">
      <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function SegmentedGauge({ pct, onClick }: { pct: number; onClick: () => void }) {
  const totalTicks = 24;
  const filledTicks = Math.round((Math.max(0, Math.min(100, pct)) / 100) * totalTicks);
  const activeColor = pct >= 80 ? "#5D896F" : pct >= 65 ? "#D4673A" : "#B35752";
  const cx = 100;
  const cy = 94;
  const rInner = 58;
  const rOuter = 74;

  return (
    <div className="flex flex-col items-center">
      <div className="relative h-[116px] w-[200px]">
        <svg viewBox="0 0 200 112" className="h-full w-full">
          {Array.from({ length: totalTicks }).map((_, idx) => {
            const angleDeg = 180 + (idx / (totalTicks - 1)) * 180;
            const rad = (angleDeg * Math.PI) / 180;
            const x1 = cx + rInner * Math.cos(rad);
            const y1 = cy + rInner * Math.sin(rad);
            const x2 = cx + rOuter * Math.cos(rad);
            const y2 = cy + rOuter * Math.sin(rad);
            const filled = idx < filledTicks;
            return (
              <line
                key={idx}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={filled ? activeColor : "#EAE7E0"}
                strokeWidth="4.5"
                strokeLinecap="round"
              />
            );
          })}
        </svg>
        <div className="absolute inset-x-0 bottom-2 flex flex-col items-center">
          <span className="text-[28px] font-bold leading-none tracking-tight text-[#161514] tabular-nums">
            {pct}%
          </span>
          <span className="mt-1 text-[11px] text-[#8C8880]">
            {pct >= 85 ? "Above 85% target" : "Target: 85% on-time"}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={onClick}
        className="mt-3 w-full rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] py-2 text-xs font-semibold text-[#5B5852] transition hover:border-[#DC5F30]/40 hover:bg-[#FFF3EC] hover:text-[#D45628]"
      >
        View team insights
      </button>
    </div>
  );
}

function buildSmoothPath(pts: Array<{ x: number; y: number }>): string {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const cpX = (p0.x + p1.x) / 2;
    d += ` C ${cpX.toFixed(1)} ${p0.y.toFixed(1)}, ${cpX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

export default function DashboardAnalyticsView({
  data,
  styles,
  ownerId,
  isOwner = true,
  onOpenStyle,
  onOpenPerson,
  onOpenVendor,
  onOpenStage,
  onOpenGlobe,
  onGoToTab,
  onRefresh,
}: Props) {
  const [notice, setNotice] = useState("");
  const [activeMonthIdx, setActiveMonthIdx] = useState<number | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [revPeriod, setRevPeriod] = useState<"month" | "week" | "fy">("month");
  const [revChartMode, setRevChartMode] = useState<"monthly" | "weekly">("monthly");
  const [selectedCapIdx, setSelectedCapIdx] = useState<number>(0);
  const [editingCap, setEditingCap] = useState(false);
  const [capInput, setCapInput] = useState<string>(
    String(data.executive_kpis?.monthly_capacity_pcs || data.summary.monthly_capacity_pcs || 500000)
  );
  const [savingCap, setSavingCap] = useState(false);

  const {
    summary,
    schedule_health,
    upcoming_deadlines = [],
    stage_bottlenecks = [],
    vendor_workload = [],
    by_buyer,
    monthly_shipments,
    team_performance,
    top_delays,
    push_off_users,
    scheduler,
    executive_kpis,
    capacity_runway = [],
    revenue_metrics,
    global_routes = [],
  } = data;

  const monthlyCapPcs = executive_kpis?.monthly_capacity_pcs || summary.monthly_capacity_pcs || 500000;
  const activeCapMonth = capacity_runway[selectedCapIdx] || capacity_runway[0] || null;
  const revTileValue =
    revPeriod === "month"
      ? revenue_metrics?.this_month_inr ?? summary.total_value_inr
      : revPeriod === "week"
        ? revenue_metrics?.this_week_inr ?? 0
        : revenue_metrics?.fy_total_inr ?? summary.total_value_inr;
  const revTileSub =
    revPeriod === "month"
      ? `${(revenue_metrics?.this_month_pcs || 0).toLocaleString()} pcs this month`
      : revPeriod === "week"
        ? `${(revenue_metrics?.this_week_pcs || 0).toLocaleString()} pcs this week`
        : `${summary.total_orders} active FY POs`;
  const revSeries =
    revChartMode === "monthly"
      ? revenue_metrics?.monthly_series || []
      : revenue_metrics?.weekly_series || [];
  const maxRevBar = Math.max(...revSeries.map((r) => r.value_inr), 1);

  const handleSaveCapacity = async () => {
    const val = Math.max(10000, Math.round(Number(capInput) || 500000));
    setSavingCap(true);
    try {
      await api.updateSettings({ integrations: { monthly_capacity_pcs: val } });
      setEditingCap(false);
      setNotice(`Monthly factory capacity updated to ${val.toLocaleString()} pcs/month (${(val / 100000).toFixed(2)} Lakh).`);
      onRefresh();
    } catch (e) {
      setNotice(`Could not update capacity: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
    } finally {
      setSavingCap(false);
    }
  };

  const totalHealth = Math.max(
    schedule_health.on_time + schedule_health.late + schedule_health.attention + schedule_health.waiting,
    1
  );
  const onTrackPct = Math.round(((schedule_health.on_time + schedule_health.waiting) / totalHealth) * 100);
  const teamAvgOnTime = useMemo(() => {
    if (!team_performance.length) return onTrackPct;
    return Math.round(
      team_performance.reduce((acc, u) => acc + u.on_time_rate_pct, 0) / team_performance.length
    );
  }, [team_performance, onTrackPct]);

  // Smooth Bezier Runway Curve Geometry (moved to compact bottom overview row)
  const runwaySeries = useMemo(() => {
    if (monthly_shipments.length >= 2) return monthly_shipments;
    if (monthly_shipments.length === 1) {
      const m = monthly_shipments[0];
      return [
        { ...m, month_key: "prev", label: "Prior", pieces: Math.round(m.pieces * 0.72), value_inr: m.value_inr * 0.7 },
        m,
      ];
    }
    return [
      { month_key: "m1", label: "Dec", pieces: 18000, value_inr: 12000000, by_currency: {} },
      { month_key: "m2", label: "Jan", pieces: 32000, value_inr: 24000000, by_currency: {} },
    ];
  }, [monthly_shipments]);

  const chartW = 620;
  const chartH = 178;
  const padL = 16;
  const padR = 16;
  const padT = 20;
  const padB = 26;
  const maxVal = Math.max(...runwaySeries.map((m) => m.value_inr), 1);
  const maxPcs = Math.max(...runwaySeries.map((m) => m.pieces), 1);

  const valuePts = runwaySeries.map((m, i) => ({
    x: padL + (i / Math.max(runwaySeries.length - 1, 1)) * (chartW - padL - padR),
    y: padT + (1 - m.value_inr / (maxVal * 1.12)) * (chartH - padT - padB),
  }));
  const pcsPts = runwaySeries.map((m, i) => ({
    x: padL + (i / Math.max(runwaySeries.length - 1, 1)) * (chartW - padL - padR),
    y: padT + (1 - m.pieces / (maxPcs * 1.28)) * (chartH - padT - padB),
  }));
  const valuePath = buildSmoothPath(valuePts);
  const pcsPath = buildSmoothPath(pcsPts);
  const areaPath =
    valuePts.length > 0
      ? `${valuePath} L ${valuePts[valuePts.length - 1].x.toFixed(1)} ${chartH - padB} L ${valuePts[0].x.toFixed(1)} ${chartH - padB} Z`
      : "";

  const peakMonthIdx = runwaySeries.reduce(
    (best, curr, idx) => (curr.value_inr > runwaySeries[best].value_inr ? idx : best),
    0
  );
  const focusedMonthIdx = activeMonthIdx !== null ? activeMonthIdx : peakMonthIdx;
  const focusedMonth = runwaySeries[focusedMonthIdx];
  const focusedPt = valuePts[focusedMonthIdx] || { x: 100, y: 60 };

  const currencyEntries = Object.entries(summary.totals_by_currency || {});
  const featuredDeadline = upcoming_deadlines[0] || null;
  const secondaryDeadlines = upcoming_deadlines.slice(1, 4);
  const needsAttentionCount = summary.needs_attention_styles ?? summary.late_styles + summary.attention_styles;

  const maxBottleneckCount = Math.max(...stage_bottlenecks.map((b) => b.active_count), 1);
  const maxVendorCount = Math.max(...vendor_workload.map((v) => v.active_steps), 1);

  const todayDisplay = new Date().toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const hourNow = new Date().getHours();
  const timeGreeting = hourNow < 12 ? "Good morning" : hourNow < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="space-y-6">
      {/* Top Executive Title & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">
              {data.scope?.title || "Merchandising Overview"}
            </h1>
            {data.scope?.role === "manager" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F2D5C5] bg-[#FFF4EE]/90 px-3 py-0.5 text-[11px] font-semibold text-[#C25427]">
                Team Manager Scope
              </span>
            ) : (
              <span className="wt-gold-pill inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[11px] font-semibold">
                <Sparkles className="h-3 w-3 text-[#B88214]" />
                {timeGreeting} · {onTrackPct}% on schedule
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            {data.scope?.subtitle || "Pre-production tracking from PO & PDM intake through Test Sample sent"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-2 rounded-xl border border-[#ECEAE4] bg-white/80 px-3.5 py-2 text-xs font-medium text-[#5B5852] backdrop-blur-md">
            <Calendar className="h-3.5 w-3.5 text-[#DC5F30]" />
            {todayDisplay}
            {scheduler && (
              <>
                <span className="text-[#DAD6CE]">·</span>
                <span className="inline-flex items-center gap-1 text-[11px] text-[#3F6951]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#6E997E]" />
                  Live
                </span>
              </>
            )}
          </span>

          <a
            href={api.excelDownloadUrl()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white/85 px-3.5 py-2 text-xs font-semibold text-[#161514] backdrop-blur-md transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <Download className="h-3.5 w-3.5" />
            Export Report
          </a>

          {isOwner && (
            <button
              type="button"
              onClick={() => onGoToTab("new_pos")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-4 py-2 text-xs font-semibold text-white shadow-[0_4px_14px_rgba(220,95,48,0.28)] transition hover:brightness-105"
            >
              <Upload className="h-3.5 w-3.5" />
              {summary.pending_pos > 0 ? `Verify ${summary.pending_pos} New POs` : "Upload PO / PDM"}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-2xl border border-[#F5D5C5] bg-[#FFF3EC] px-4 py-3 text-xs font-semibold text-[#C84E21]">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} className="text-[11px] underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Quiet Watchdog Strip (only if Push Off or Rejected Shades) */}
      {(push_off_users.length > 0 || (summary.rejected_shades_count || 0) > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E7CBC8] bg-[#FBF2F1] px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[#8D3E39]">
            {push_off_users.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5 shrink-0" />
                <strong>Push off:</strong> {push_off_users.map((u) => u.name).join(", ")} (WhatsApp &amp; IVR active)
              </span>
            )}
            {(summary.rejected_shades_count || 0) > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 shrink-0" />
                <strong>{summary.rejected_shades_count} colorway shade(s)</strong> in Round 2 re-dip
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onGoToTab("alert_history")}
            className="font-semibold text-[#9E4742] hover:underline"
          >
            Alert History →
          </button>
        </div>
      )}

      {/* ROW 1: 4 Merchandising-First Sparkline KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiSparkCard
          testId="kpi-active-styles"
          label="Active Styles"
          value={String(summary.active_styles)}
          badge={`${onTrackPct}% on track`}
          badgeTone="green"
          sub={`${summary.cleared_styles || 0} handoff ready`}
          icon={<Layers className="h-4 w-4 text-[#DC5F30]" />}
          iconBg="bg-[#FFF3EC]"
          sparkPoints={[11, 14, 13, 16, 15, 18, summary.active_styles]}
          sparkColor="#DC5F30"
          onClick={() => onGoToTab("styles", "all")}
        />

        <KpiSparkCard
          testId="kpi-needs-attention"
          label="Needs Attention"
          value={String(needsAttentionCount)}
          badge={`${summary.late_styles} overdue`}
          badgeTone={needsAttentionCount > 0 ? "red" : "green"}
          sub={`${summary.attention_styles} due / plan`}
          icon={<AlertCircle className="h-4 w-4 text-[#A64D48]" />}
          iconBg="bg-[#FBF1F0]"
          sparkPoints={[7, 6, 8, 5, 6, 4, Math.max(needsAttentionCount, 1)]}
          sparkColor={needsAttentionCount > 0 ? "#B55B56" : "#6E997E"}
          onClick={() => onGoToTab("styles", "late")}
        />

        {isOwner ? (
          <KpiSparkCard
            testId="kpi-pos-to-verify"
            label="POs & PDMs to Verify"
            value={String(summary.pending_pos)}
            badge={summary.pending_pos > 0 ? "Action needed" : "All clear"}
            badgeTone={summary.pending_pos > 0 ? "orange" : "green"}
            sub={summary.pending_pieces ? `${summary.pending_pieces.toLocaleString()} pcs waiting` : "Queue empty"}
            icon={<Inbox className="h-4 w-4 text-[#B45309]" />}
            iconBg="bg-[#FFF6EB]"
            sparkPoints={[2, 4, 3, 5, 4, 3, Math.max(summary.pending_pos, 1)]}
            sparkColor="#D97706"
            onClick={() => onGoToTab("new_pos")}
          />
        ) : (
          <KpiSparkCard
            testId="kpi-styles-on-track"
            label="Styles On Track"
            value={String(summary.on_time_styles + summary.waiting_styles)}
            badge={`${onTrackPct}% healthy`}
            badgeTone="green"
            sub={`${team_performance.length} team merchandisers`}
            icon={<CheckCircle2 className="h-4 w-4 text-[#3F6951]" />}
            iconBg="bg-[#EDF3EE]"
            sparkPoints={[4, 5, 5, 6, 7, 7, Math.max(summary.on_time_styles + summary.waiting_styles, 1)]}
            sparkColor="#5D896F"
            onClick={() => onGoToTab("styles", "on_time")}
          />
        )}

        <KpiSparkCard
          testId="kpi-order-book"
          label={isOwner ? "Confirmed Order Book" : "My Team Order Book"}
          value={formatInrCompact(summary.total_value_inr)}
          badge={`${summary.total_orders} POs`}
          badgeTone="gold"
          sub={`${summary.total_pieces.toLocaleString()} pcs${summary.rfq_inquiries_count ? ` · ${summary.rfq_inquiries_count} RfQ` : ""}`}
          icon={<Wallet className="h-4 w-4 text-[#8D5F08]" />}
          iconBg="wt-gold-icon"
          sparkPoints={[42, 48, 45, 58, 62, 71, 78]}
          sparkColor="#4F7E63"
          gold
          onClick={() => onGoToTab("order_book")}
        />
      </div>

      {/* ROW 1B: Executive Revenue (Month/Week/FY), 5L Capacity Utilization, FOB & 1st-Pass, At-Risk Value */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Export Revenue Tile with Month / Week / FY Switcher */}
        <div className="wt-gold-glass flex flex-col justify-between p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[#7A5410]">Export Revenue</span>
            <div className="inline-flex rounded-lg border border-[#E7D4A8] bg-white/75 p-0.5 text-[10px] font-semibold">
              {(["month", "week", "fy"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setRevPeriod(p)}
                  className={`rounded-md px-1.5 py-0.5 uppercase transition ${
                    revPeriod === p ? "bg-[#94640A] text-white" : "text-[#7A6338] hover:text-[#161514]"
                  }`}
                >
                  {p === "month" ? "Mo" : p === "week" ? "Wk" : "FY"}
                </button>
              ))}
            </div>
          </div>
          <div className="wt-gold-text mt-2.5 text-[28px] font-bold leading-none tracking-[-0.03em] tabular-nums">
            {formatInrCompact(revTileValue)}
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-[#7D6C4A]">
            <span className="truncate">{revTileSub}</span>
            <TrendingUp className="h-3.5 w-3.5 shrink-0 text-[#94640A]" />
          </div>
        </div>

        {/* Monthly Factory Capacity Utilization Tile */}
        <div className="wt-hero-glass flex flex-col justify-between p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[#64615B]">Factory Capacity</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
              <Factory className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-[28px] font-bold leading-none tracking-[-0.03em] text-[#161514] tabular-nums">
              {activeCapMonth ? `${activeCapMonth.utilization_pct}%` : "0%"}
            </span>
            <span className="text-xs font-semibold text-[#7E7A72]">
              of {(monthlyCapPcs / 100000).toFixed(1)}L pcs/mo
            </span>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#ECE8DF]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#3F6951] via-[#DC5F30] to-[#B83A34] transition-all"
                style={{ width: `${Math.min(100, Math.max(4, activeCapMonth?.utilization_pct || 0))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-[#7E7A72] tabular-nums">
              <span>{((activeCapMonth?.booked_pcs || 0) / 100000).toFixed(2)}L booked</span>
              <span className="font-semibold text-[#3F6951]">
                {((activeCapMonth?.open_pcs || monthlyCapPcs) / 100000).toFixed(2)}L open
              </span>
            </div>
          </div>
        </div>

        {/* Avg FOB Realization & 1st-Pass Sample Approval */}
        <div className="wt-hero-glass flex flex-col justify-between p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[#64615B]">Avg FOB &amp; 1st-Pass</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#EDF5F0] text-[#2F6B4B]">
              <Gauge className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="wt-gold-text text-[26px] font-bold leading-none tracking-[-0.03em] tabular-nums">
              ${(executive_kpis?.avg_fob_usd || 0).toFixed(2)}
            </span>
            <span className="rounded-full bg-[#EDF5F0] px-2 py-0.5 text-[11px] font-semibold text-[#2F6B4B] tabular-nums">
              {executive_kpis?.first_pass_approval_pct ?? 100}% 1st-pass
            </span>
          </div>
          <div className="mt-3 text-[11px] text-[#7E7A72]">
            Weighted FOB/pc · Lab dip &amp; sample approval rate
          </div>
        </div>

        {/* At-Risk Order Value & Buyer Approval Aging (>48h) */}
        <button
          type="button"
          onClick={() => onGoToTab("waiting_external")}
          className="wt-hero-glass wt-hero-glass-hover flex flex-col justify-between p-5 text-left"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[#64615B]">At-Risk &amp; Buyer Aging</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FBF1F0] text-[#9E4742]">
              <ShieldAlert className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 text-[26px] font-bold leading-none tracking-[-0.03em] text-[#9E4742] tabular-nums">
            {formatInrCompact(executive_kpis?.at_risk_value_inr || 0)}
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px]">
            <span className="rounded-full bg-[#FFF4EE] px-2 py-0.5 font-semibold text-[#C25427]">
              {executive_kpis?.buyer_aging_48h_count || 0} waiting &gt;48h
            </span>
            <span className="font-semibold text-[#DC5F30]">Follow up →</span>
          </div>
        </button>
      </div>

      {/* ROW 1C: 5 Lakh/Month Capacity Planner (6 cols) + Revenue Over Time Chart (6 cols) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Capacity vs. Booked Orders (5 Lakh pcs/mo editable!) */}
        <section className="wt-card flex flex-col justify-between p-5 lg:col-span-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[#161514]">
                Production Capacity Utilization
              </h2>
              <p className="mt-0.5 text-xs text-[#7E7A72]">
                Booked orders vs. {(monthlyCapPcs / 100000).toFixed(2)} Lakh pcs/month target · Click any month
              </p>
            </div>
            {isOwner && !editingCap && (
              <button
                type="button"
                onClick={() => {
                  setCapInput(String(monthlyCapPcs));
                  setEditingCap(true);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-white/85 bg-white/75 px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
              >
                <Pencil className="h-3 w-3" />
                Edit Target
              </button>
            )}
          </div>

          {editingCap && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#EAD4C8] bg-[#FFF8F4] p-2.5 text-xs">
              <label className="font-semibold text-[#5B5852]">Monthly Target (pcs):</label>
              <input
                type="number"
                min={10000}
                step={25000}
                value={capInput}
                onChange={(e) => setCapInput(e.target.value)}
                className="w-32 rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 font-semibold tabular-nums outline-none focus:border-[#DC5F30]"
              />
              <button
                type="button"
                disabled={savingCap}
                onClick={handleSaveCapacity}
                className="rounded-lg bg-[#DC5F30] px-3 py-1 font-semibold text-white hover:bg-[#B84C22] disabled:opacity-50"
              >
                {savingCap ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={() => setEditingCap(false)}
                className="rounded-lg px-2 py-1 text-[#7E7A72] hover:text-[#161514]"
              >
                Cancel
              </button>
            </div>
          )}

          {/* 6-Month Capacity Bar Chart */}
          <div className="mt-4 grid grid-cols-6 gap-2.5">
            {capacity_runway.map((cm, idx) => {
              const isSel = idx === selectedCapIdx;
              const fillPct = Math.min(100, Math.max(4, cm.utilization_pct));
              return (
                <button
                  key={cm.month_key}
                  type="button"
                  onClick={() => setSelectedCapIdx(idx)}
                  className={`flex flex-col items-center rounded-2xl border p-2 transition ${
                    isSel
                      ? "border-[#DC5F30]/50 bg-[#FFF6F1]/90 shadow-xs"
                      : "border-white/80 bg-white/50 hover:bg-white/80"
                  }`}
                >
                  <span className="text-[10px] font-bold tabular-nums text-[#5B5852]">
                    {cm.utilization_pct}%
                  </span>
                  <div className="relative mt-1.5 flex h-24 w-6 items-end overflow-hidden rounded-full bg-[#ECE8DF]/85 p-0.5">
                    <div
                      className={`w-full rounded-full transition-all ${
                        cm.utilization_pct >= 90
                          ? "bg-gradient-to-t from-[#B83A34] to-[#E0644B]"
                          : cm.utilization_pct >= 65
                            ? "bg-gradient-to-t from-[#CE5224] to-[#EE8651]"
                            : "bg-gradient-to-t from-[#3F6951] to-[#6FA083]"
                      }`}
                      style={{ height: `${fillPct}%` }}
                    />
                  </div>
                  <span className="mt-1.5 text-[10.5px] font-semibold text-[#161514]">
                    {cm.label.split(" ")[0]}
                  </span>
                </button>
              );
            })}
          </div>

          {activeCapMonth && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/85 bg-white/65 px-3.5 py-2.5 text-xs">
              <div>
                <span className="font-bold text-[#161514]">{activeCapMonth.label}: </span>
                <span className="tabular-nums text-[#5B5852]">
                  {activeCapMonth.booked_pcs.toLocaleString()} / {activeCapMonth.capacity_pcs.toLocaleString()} pcs booked
                </span>
              </div>
              <div className="font-semibold text-[#3F6951] tabular-nums">
                Open headroom: {activeCapMonth.open_pcs.toLocaleString()} pcs
                {activeCapMonth.est_open_revenue_inr > 0
                  ? ` (≈ +${formatInrCompact(activeCapMonth.est_open_revenue_inr)} revenue potential)`
                  : ""}
              </div>
            </div>
          )}
        </section>

        {/* Export Revenue Over Months / Weeks Interactive Chart */}
        <section className="wt-gold-glass flex flex-col justify-between p-5 lg:col-span-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[#7A5410]">
                Revenue Over Time
              </h2>
              <p className="mt-0.5 text-xs text-[#7D6C4A]">
                Confirmed export order book value grouped by shipment schedule
              </p>
            </div>
            <div className="inline-flex rounded-xl border border-[#E7D4A8] bg-white/75 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setRevChartMode("monthly")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  revChartMode === "monthly" ? "bg-[#94640A] text-white" : "text-[#7A6338]"
                }`}
              >
                12 Months
              </button>
              <button
                type="button"
                onClick={() => setRevChartMode("weekly")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  revChartMode === "weekly" ? "bg-[#94640A] text-white" : "text-[#7A6338]"
                }`}
              >
                8 Weeks
              </button>
            </div>
          </div>

          <div className="mt-4 flex h-[142px] items-end gap-1.5 px-1">
            {revSeries.map((pt, ptIdx) => {
              const ptKey = "month_key" in pt ? pt.month_key : "week_key" in pt ? pt.week_key : String(ptIdx);
              const hPct = pt.value_inr > 0 ? Math.max(8, Math.round((pt.value_inr / maxRevBar) * 100)) : 3;
              return (
                <div
                  key={ptKey}
                  title={`${pt.label}: ${formatInrCompact(pt.value_inr)} (${pt.pieces.toLocaleString()} pcs)`}
                  className="group flex flex-1 flex-col items-center gap-1.5"
                >
                  <div className="text-[9px] font-bold tabular-nums text-[#8A5A0A] opacity-0 transition group-hover:opacity-100">
                    {pt.value_inr > 0 ? formatInrCompact(pt.value_inr) : ""}
                  </div>
                  <div className="flex h-[104px] w-full items-end justify-center">
                    <div
                      style={{ height: `${hPct}%` }}
                      className={`w-full max-w-[26px] rounded-t-lg transition-all ${
                        pt.value_inr > 0
                          ? "bg-gradient-to-t from-[#94640A] via-[#C68A1E] to-[#E6B856] group-hover:brightness-110"
                          : "bg-[#E7DEC9]/65"
                      }`}
                    />
                  </div>
                  <span className="truncate text-[9.5px] font-medium text-[#7D6C4A]">{pt.label}</span>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EEDCB0]/70 pt-3 text-xs">
            <span className="text-[#7D6C4A]">
              This Month: <strong className="wt-gold-text tabular-nums">{formatInrCompact(revenue_metrics?.this_month_inr || 0)}</strong>
            </span>
            <span className="text-[#7D6C4A]">
              FY Booked: <strong className="wt-gold-text tabular-nums">{formatInrCompact(revenue_metrics?.fy_total_inr || summary.total_value_inr)}</strong>
            </span>
          </div>
        </section>
      </div>

      {/* ROW 1D: Live Embedded 3D Natural Earth Export Globe Tile (Tap to Expand Full-Screen!) */}
      <ExportGlobe3D
        mode="compact"
        routes={global_routes}
        onExpand={onOpenGlobe}
      />

      {/* ROW 2 (TOP CENTERPIECE): Active Styles Merchandising Table (8 cols) + Urgent Deadlines & On-Time Gauge (4 cols) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left 8 cols: Active Styles — Calm Minimal Surface for Easy Reading */}
        <section className="wt-calm-card flex flex-col justify-between overflow-hidden p-6 lg:col-span-8">
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#161514]">Active Styles</h2>
                <p className="text-xs text-[#8C8880]">
                  Priority-sorted merchandising styles running right now — click any row for steps, proof photos &amp; comments
                </p>
              </div>
              <button
                type="button"
                onClick={() => onGoToTab("styles", "all")}
                className="inline-flex items-center gap-1 rounded-xl border border-[#ECEAE4] bg-white/85 px-3 py-1.5 text-xs font-semibold text-[#DC5F30] transition hover:border-[#DC5F30]/50"
              >
                View all ({summary.active_styles}) <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-xs">
                <colgroup>
                  <col className="w-[39%]" />
                  <col className="w-[19%]" />
                  <col className="w-[15%]" />
                  <col className="w-[12%]" />
                  <col className="w-[15%]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-[#F2F0EB] text-[10px] font-semibold uppercase tracking-wider text-[#9A968E]">
                    <th className="pb-3 pr-2">Style &amp; Merchandiser</th>
                    <th className="pb-3 px-2">Buyer</th>
                    <th className="pb-3 px-2">Progress</th>
                    <th className="pb-3 px-2 text-right">Pieces</th>
                    <th className="pb-3 pl-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F4F2ED]">
                  {styles.slice(0, 8).map((st) => {
                    const pct = st.progress_percent || 0;
                    const barColor =
                      st.schedule_state === "late"
                        ? "bg-[#B8635E]"
                        : st.merchandising_handoff_ready
                        ? "bg-[#6E997E]"
                        : "bg-gradient-to-r from-[#E68A5E] to-[#D4673A]";
                    const shortState = st.schedule_summary
                      .replace(/\bdays?\s+late\b/i, "d late")
                      .replace(/\bhours?\s+late\b/i, "h late");
                    const badge =
                      st.planning_complete === false
                        ? { label: "Plan Dates", cls: "bg-[#FFF4EE] text-[#C25427]", dot: "bg-[#D4673A]" }
                        : st.merchandising_handoff_ready
                        ? { label: "Handoff", cls: "bg-[#EDF3EE] text-[#3F6951]", dot: "bg-[#6E997E]" }
                        : st.schedule_state === "late"
                        ? { label: shortState, cls: "bg-[#FBF1F0] text-[#9E4742]", dot: "bg-[#B55B56]" }
                        : st.schedule_state === "attention"
                        ? { label: "Due <24h", cls: "bg-[#FFF4EE] text-[#C25427]", dot: "bg-[#D4673A]" }
                        : st.schedule_state === "waiting"
                        ? { label: "Waiting", cls: "bg-[#FBF6EC] text-[#8E642A]", dot: "bg-[#C28D47]" }
                        : { label: "On Track", cls: "bg-[#EDF3EE] text-[#3F6951]", dot: "bg-[#6E997E]" };

                    return (
                      <tr
                        key={st.id}
                        onClick={() => onOpenStyle(st.id)}
                        className="group cursor-pointer transition hover:bg-white/75"
                      >
                        <td className="py-3 pr-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {st.thumbnail_url ? (
                              <div className="wt-garment-frame flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl p-1">
                                <img
                                  src={mediaUrl(st.thumbnail_url)}
                                  alt={st.style_name}
                                  className="h-full w-full object-contain"
                                />
                              </div>
                            ) : (
                              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FFF3EC] text-[11px] font-bold text-[#DC5F30]">
                                {st.style_code.slice(0, 2)}
                              </span>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                                {st.style_name}
                              </div>
                              <div className="truncate text-[11px] text-[#8C8880]">
                                {st.current_step_label} · {st.effective_merchandiser_name || "Unassigned"}
                                {st.assigned_manager_name ? ` (${st.assigned_manager_name.split(" ")[0]})` : ""}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="truncate px-2 font-medium text-[#5B5852]" title={st.buyer_name}>
                          {st.buyer_name}
                        </td>
                        <td className="px-2">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EFECE6]">
                              <div className={`h-full rounded-full ${barColor}`} style={{ width: `${Math.max(8, pct)}%` }} />
                            </div>
                            <span className="shrink-0 text-[11px] font-semibold text-[#5B5852] tabular-nums">{pct}%</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2 text-right font-semibold text-[#161514] tabular-nums">
                          {st.total_pieces > 0 ? st.total_pieces.toLocaleString() : "TBD"}
                        </td>
                        <td className="whitespace-nowrap py-3 pl-2 text-right">
                          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${badge.cls}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                            {badge.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Right 4 cols: Upcoming & Overdue Deadlines (calm) + Team On-Time Rate (rich glassmorphism) */}
        <div className="flex flex-col gap-5 lg:col-span-4">
          <section className="wt-calm-card p-5">
            <div className="mb-3.5 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#161514]">Actionable Deadlines</h2>
              <button
                type="button"
                onClick={() => onGoToTab("styles", "late")}
                className="text-xs font-medium text-[#8C8880] hover:text-[#DC5F30]"
              >
                View all ↗
              </button>
            </div>

            {!featuredDeadline ? (
              <div className="flex items-center gap-2 rounded-2xl bg-[#EDF3EE] p-4 text-xs font-medium text-[#3F6951]">
                <CheckCircle2 className="h-4 w-4" /> All active milestones are comfortably on schedule.
              </div>
            ) : (
              <div className="space-y-2.5">
                {/* Featured Urgent Action Card */}
                <div className="rounded-[18px] bg-gradient-to-br from-[#E29C79] via-[#D4835E] to-[#C2653E] p-4 text-white shadow-[0_8px_22px_rgba(194,101,62,0.22)]">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenStyle(featuredDeadline.style_id)}
                      className="min-w-0 text-left"
                    >
                      <div className="truncate text-[13px] font-semibold text-white">
                        {featuredDeadline.stage_label} · {featuredDeadline.buyer_name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-white/85">
                        {featuredDeadline.style_name} · {featuredDeadline.person_name}
                      </div>
                    </button>
                    <span className="shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold backdrop-blur-xs">
                      {featuredDeadline.timing_label}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-black/15 px-2.5 py-1 text-[10px] font-medium">
                      <Clock className="h-3 w-3" /> Planned {featuredDeadline.target_date}
                    </span>
                    {featuredDeadline.is_late ? (
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.askReasonNudge(featuredDeadline.checkpoint_id, ownerId);
                          setNotice(`Asked ${res.recipient} for the delay reason on ${featuredDeadline.stage_label}.`);
                          onRefresh();
                        }}
                        className="rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-[#C25427] shadow-xs transition hover:bg-[#FFF3EC]"
                      >
                        Ask Reason
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenStyle(featuredDeadline.style_id)}
                        className="rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#161514]"
                      >
                        Open →
                      </button>
                    )}
                  </div>
                </div>

                {secondaryDeadlines.map((dl) => (
                  <button
                    key={dl.checkpoint_id}
                    type="button"
                    onClick={() => onOpenStyle(dl.style_id)}
                    className="flex w-full items-center justify-between gap-2 rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6]/85 px-3.5 py-2.5 text-left transition hover:border-[#DC5F30]/40 hover:bg-white"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#161514]">
                        {dl.stage_label} · {dl.buyer_name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#8C8880]">
                        {dl.person_name} · Planned {dl.target_date}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                        dl.is_late ? "bg-[#FBF1F0] text-[#9E4742]" : "bg-[#FFF4EE] text-[#C25427]"
                      }`}
                    >
                      {dl.timing_label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="wt-hero-glass p-5" data-testid="kpi-on-track">
            <div className="mb-1 flex items-center justify-between">
              <div className="text-[13px] font-semibold text-[#161514]">Team On-Time Rate</div>
              <span className="text-[11px] font-medium text-[#3F6951]">
                {summary.on_time_styles + summary.waiting_styles} on track
              </span>
            </div>
            <SegmentedGauge pct={teamAvgOnTime} onClick={() => onGoToTab("team")} />
          </section>
        </div>
      </div>

      {/* ROW 3: Stage Bottlenecks (calm) + Outside Vendor Workload (calm) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left 6 cols: Merchandising Stage Bottlenecks */}
        <section className="wt-calm-card p-6 lg:col-span-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.015em] text-[#161514]">
                <GitBranch className="h-4 w-4 text-[#DC5F30]" />
                Merchandising Stage Bottlenecks
              </h2>
              <p className="mt-0.5 text-xs text-[#8C8880]">
                Where active styles are currently waiting across sampling, fabric prep &amp; lab testing
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToTab("styles", "late")}
              className="text-xs font-semibold text-[#DC5F30] hover:underline"
            >
              Inspect →
            </button>
          </div>

          {stage_bottlenecks.length === 0 ? (
            <div className="rounded-2xl bg-[#FAF9F6] p-6 text-center text-xs text-[#8C8880]">
              No active stage bottlenecks right now.
            </div>
          ) : (
            <div className="space-y-3">
              {stage_bottlenecks.slice(0, 6).map((sb) => {
                const widthPct = Math.max(12, Math.round((sb.active_count / maxBottleneckCount) * 100));
                const latePct = sb.active_count > 0 ? Math.round((sb.late_count / sb.active_count) * 100) : 0;
                return (
                  <button
                    key={sb.stage_key}
                    type="button"
                    onClick={() => onOpenStage(sb.stage_key, sb.stage_label)}
                    className="group block w-full rounded-2xl border border-[#F2F0EB] bg-[#FCFBF8] p-3.5 text-left transition hover:border-[#E5CFC2] hover:bg-white"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                        {sb.stage_label}
                      </span>
                      <div className="flex items-center gap-2 tabular-nums">
                        <span className="text-[11px] font-medium text-[#5B5852]">
                          {sb.active_count} active
                        </span>
                        {sb.late_count > 0 ? (
                          <span className="rounded-full bg-[#FBF1F0] px-2 py-0.5 text-[10px] font-semibold text-[#9E4742]">
                            {sb.late_count} overdue
                          </span>
                        ) : (
                          <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                            On track
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EFECE6]">
                      <div
                        className="flex h-full overflow-hidden rounded-full"
                        style={{ width: `${widthPct}%` }}
                      >
                        {sb.late_count > 0 && (
                          <div className="h-full bg-[#B8635E]" style={{ width: `${latePct}%` }} />
                        )}
                        <div
                          className="h-full flex-1 bg-[#7FA48D]"
                          style={{ width: `${100 - latePct}%` }}
                        />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 6 cols: Outside Vendor Workload (Tiruppur Job-Work Units) */}
        <section className="wt-calm-card p-6 lg:col-span-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.015em] text-[#161514]">
                <Building2 className="h-4 w-4 text-[#DC5F30]" />
                Tiruppur Outside Vendor Load
              </h2>
              <p className="mt-0.5 text-xs text-[#8C8880]">
                Click any vendor to inspect their active styles, past-due load &amp; on-time track record
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToTab("vendors")}
              className="text-xs font-semibold text-[#DC5F30] hover:underline"
            >
              Vendors →
            </button>
          </div>

          {vendor_workload.length === 0 ? (
            <div className="rounded-2xl bg-[#FAF9F6] p-6 text-center text-xs text-[#8C8880]">
              No active outside vendor jobs currently assigned.
            </div>
          ) : (
            <div className="space-y-3">
              {vendor_workload.slice(0, 6).map((vw) => {
                const widthPct = Math.max(14, Math.round((vw.active_steps / maxVendorCount) * 100));
                return (
                  <button
                    key={vw.vendor_id ?? vw.vendor_name}
                    type="button"
                    onClick={() => (vw.vendor_id ? onOpenVendor(vw.vendor_id) : onGoToTab("vendors"))}
                    className="group block w-full rounded-2xl border border-[#F2F0EB] bg-[#FCFBF8] p-3.5 text-left transition hover:border-[#E5CFC2] hover:bg-white"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                        {vw.vendor_name}
                      </span>
                      <div className="flex shrink-0 items-center gap-2 tabular-nums">
                        <span className="text-[11px] font-medium text-[#5B5852]">
                          {vw.active_steps} {vw.active_steps === 1 ? "job" : "jobs"}
                        </span>
                        {vw.late_steps > 0 ? (
                          <span className="rounded-full bg-[#FBF1F0] px-2 py-0.5 text-[10px] font-semibold text-[#9E4742]">
                            {vw.late_steps} late
                          </span>
                        ) : (
                          <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                            Clear
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EFECE6]">
                      <div
                        className={`h-full rounded-full ${
                          vw.late_steps > 0 ? "bg-[#C77E5C]" : "bg-[#7FA48D]"
                        }`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* ROW 4 (VISUALIZATIONS — Champagne Gold Money Runway + Apple Glass Merchandisers) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="wt-gold-glass flex flex-col justify-between p-6 lg:col-span-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#7A5410]">
                <Wallet className="h-3.5 w-3.5 text-[#B88214]" />
                Shipment Runway &amp; Export Value
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2.5">
                <span className="wt-gold-text text-[30px] font-bold leading-none tracking-[-0.03em] tabular-nums">
                  {formatInrCompact(summary.total_value_inr)}
                </span>
                <span className="wt-gold-pill inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold">
                  <TrendingUp className="h-3 w-3 text-[#9F6F10]" />
                  {summary.on_time_styles + summary.waiting_styles} of {summary.active_styles} healthy
                </span>
                <span className="text-xs text-[#7D6C4A]">across {by_buyer.length} active buyers</span>
              </div>
            </div>

            <div className="flex items-center gap-4 text-[11px] font-medium text-[#7D6C4A]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#DC5F30]" />
                INR Value
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#B9B2A3]" />
                Piece Volume
              </span>
            </div>
          </div>

          <div className="relative mt-4">
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-[185px] w-full overflow-visible">
              <defs>
                <linearGradient id="wtRunwayFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#DC5F30" stopOpacity="0.22" />
                  <stop offset="72%" stopColor="#F0804B" stopOpacity="0.05" />
                  <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
                </linearGradient>
              </defs>

              {[0.2, 0.5, 0.8].map((frac, idx) => {
                const y = padT + frac * (chartH - padT - padB);
                return (
                  <line
                    key={idx}
                    x1={padL}
                    x2={chartW - padR}
                    y1={y}
                    y2={y}
                    stroke="#ECE4D4"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                  />
                );
              })}

              <path
                d={pcsPath}
                fill="none"
                stroke="#BEB6A4"
                strokeWidth="1.8"
                strokeDasharray="3 4"
                strokeLinecap="round"
              />
              <path d={areaPath} fill="url(#wtRunwayFill)" />
              <path d={valuePath} fill="none" stroke="#DC5F30" strokeWidth="2.5" strokeLinecap="round" />

              <line
                x1={focusedPt.x}
                x2={focusedPt.x}
                y1={focusedPt.y}
                y2={chartH - padB}
                stroke="#DC5F30"
                strokeOpacity="0.4"
                strokeDasharray="3 3"
              />

              {valuePts.map((pt, idx) => {
                const isFocused = idx === focusedMonthIdx;
                return (
                  <g
                    key={runwaySeries[idx].month_key}
                    className="cursor-pointer"
                    onMouseEnter={() => setActiveMonthIdx(idx)}
                    onClick={() => setActiveMonthIdx(idx)}
                  >
                    <circle cx={pt.x} cy={pt.y} r="14" fill="transparent" />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isFocused ? 5.5 : 3.2}
                      fill={isFocused ? "#DC5F30" : "#FFFFFF"}
                      stroke="#DC5F30"
                      strokeWidth={isFocused ? 3 : 2}
                    />
                    <text
                      x={pt.x}
                      y={chartH - 6}
                      textAnchor="middle"
                      className={`text-[11px] ${isFocused ? "fill-[#161514] font-semibold" : "fill-[#8C8880]"}`}
                    >
                      {runwaySeries[idx].label}
                    </text>
                  </g>
                );
              })}
            </svg>

            {focusedMonth && (
              <div
                className="wt-glass-pill pointer-events-none absolute top-1 rounded-2xl border-[#ECEAE4] px-3.5 py-2 transition-all"
                style={{
                  left: `clamp(8px, calc(${(focusedPt.x / chartW) * 100}% - 68px), calc(100% - 175px))`,
                }}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                  {focusedMonth.label} Shipments
                </div>
                <div className="mt-1 flex items-center gap-2 text-xs font-bold text-[#8A5D08] tabular-nums">
                  <span className="h-2 w-2 rounded-full bg-[#DC5F30]" />
                  {formatInrCompact(focusedMonth.value_inr)}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#5B5852] tabular-nums">
                  <span className="h-2 w-2 rounded-full bg-[#BEB6A4]" />
                  {focusedMonth.pieces.toLocaleString()} pcs
                </div>
              </div>
            )}
          </div>

          <div className="mt-4 grid grid-cols-3 gap-4 border-t border-[#EEDCB0]/70 pt-4">
            {currencyEntries.slice(0, 3).map(([curr, amt], idx) => {
              const dotColors = ["bg-[#DC5F30]", "bg-[#568468]", "bg-[#64748B]"];
              return (
                <button
                  key={curr}
                  type="button"
                  onClick={() => onGoToTab("order_book")}
                  className="group rounded-xl p-1.5 text-left transition hover:bg-white/55"
                >
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#7D6C4A]">
                    <span className={`h-2 w-2 rounded-full ${dotColors[idx % dotColors.length]}`} />
                    {curr} Confirmed
                  </div>
                  <div className="wt-gold-text mt-1 text-base font-bold tracking-tight tabular-nums sm:text-lg">
                    {formatMoney(amt, curr)}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right 4 cols: Merchandisers 2x2 Grid + Escalation Engine (Elevated Glassmorphism) */}
        <section className="wt-hero-glass flex flex-col justify-between p-5 lg:col-span-4">
          <div>
            <div className="mb-3.5 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#161514]">Merchandisers</h2>
              <button
                type="button"
                onClick={() => onGoToTab("team")}
                className="text-xs font-medium text-[#8C8880] hover:text-[#DC5F30]"
              >
                All ({team_performance.length}) ↗
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {team_performance.slice(0, 4).map((p) => (
                <button
                  key={p.user_id}
                  type="button"
                  onClick={() => onOpenPerson(p.user_id)}
                  className="flex flex-col items-center rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6]/85 p-3 text-center transition hover:border-[#DC5F30]/45 hover:bg-white"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#F3C8B0] to-[#DC5F30] text-xs font-bold text-white shadow-xs">
                    {initials(p.name)}
                  </div>
                  <div className="mt-2 w-full truncate text-xs font-semibold text-[#161514]">{p.name}</div>
                  <div className="text-[10px] text-[#8C8880]">{p.active_styles} active styles</div>
                  <span
                    className={`mt-2 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      p.on_time_rate_pct < 80
                        ? "bg-[#FBF1F0] text-[#9E4742]"
                        : "bg-[#EDF3EE] text-[#3F6951]"
                    }`}
                  >
                    {p.on_time_rate_pct}% on time
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[#F1EFEA] bg-[#FAF9F6]/85 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="wt-warm-orb h-7 w-7 shrink-0 rounded-full" />
              <div className="text-[11px] leading-tight">
                <div className="font-semibold text-[#161514]">Escalation Engine</div>
                <div className="text-[#8C8880]">{top_delays.length} delayed steps watched</div>
              </div>
            </div>
            <button
              type="button"
              disabled={sweeping}
              onClick={async () => {
                setSweeping(true);
                try {
                  const res = await api.runEscalationSweep();
                  setNotice(`Escalation sweep completed — ${res.triggered} timely alert(s) triggered.`);
                  onRefresh();
                } finally {
                  setSweeping(false);
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#161514] shadow-xs ring-1 ring-[#ECEAE4] transition hover:text-[#DC5F30]"
            >
              <RefreshCw className={`h-3 w-3 text-[#DC5F30] ${sweeping ? "animate-spin" : ""}`} />
              Check now
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function KpiSparkCard({
  testId,
  label,
  value,
  badge,
  badgeTone,
  sub,
  icon,
  iconBg,
  sparkPoints,
  sparkColor,
  gold = false,
  onClick,
}: {
  testId: string;
  label: string;
  value: string;
  badge: string;
  badgeTone: "green" | "red" | "orange" | "gold";
  sub: string;
  icon: React.ReactNode;
  iconBg: string;
  sparkPoints: number[];
  sparkColor: string;
  gold?: boolean;
  onClick: () => void;
}) {
  const badgeCls =
    badgeTone === "gold"
      ? "wt-gold-pill"
      : badgeTone === "red"
      ? "bg-[#FBF1F0] text-[#9E4742]"
      : badgeTone === "orange"
      ? "bg-[#FFF4EE] text-[#C25427]"
      : "bg-[#EDF3EE] text-[#3F6951]";

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`${
        gold ? "wt-gold-glass wt-gold-glass-hover" : "wt-hero-glass wt-hero-glass-hover"
      } group flex w-full flex-col justify-between p-5 text-left`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`text-[13px] font-medium ${gold ? "text-[#7A5410]" : "text-[#64615B] group-hover:text-[#161514]"}`}>
          {label}
        </span>
        <span className={`flex h-9 w-9 items-center justify-center rounded-xl transition group-hover:scale-105 ${iconBg}`}>
          {icon}
        </span>
      </div>

      <div
        className={`mt-3 text-[30px] font-bold leading-none tracking-[-0.03em] tabular-nums ${
          gold ? "wt-gold-text" : "text-[#161514]"
        }`}
      >
        {value}
      </div>

      <div className="mt-4 flex items-end justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${badgeCls}`}>{badge}</span>
          <span className={gold ? "text-[#7D6C4A]" : "text-[#8C8880]"}>{sub}</span>
        </div>
        <MiniSparkline points={sparkPoints} color={sparkColor} />
      </div>
    </button>
  );
}
