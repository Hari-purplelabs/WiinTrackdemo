"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Compass,
  Flag,
  FlaskConical,
  Layers,
  Scissors,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { CalendarFeedData, CalendarMilestoneItem, CalendarOrderEvent } from "@/lib/types";
import { api } from "@/lib/api";
import { formatMoney } from "@/lib/currency";

interface Props {
  onOpenStyle: (styleId: number) => void;
  onOpenBuyer: (buyerName: string, poId: number | null) => void;
  onOpenGlobe: (poId?: number | null, buyerName?: string | null) => void;
}

type ZoomLevel = 0 | 1 | 2; // 0 = 365-Day Full Year, 1 = Quarter (3 Months), 2 = Month View

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoDate(y: number, m0: number, d: number): string {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

function parseIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDaysIso(s: string, delta: number): string {
  const dt = parseIso(s);
  dt.setDate(dt.getDate() + delta);
  return isoDate(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function daysBetween(a: string, b: string): number {
  const da = parseIso(a).getTime();
  const db = parseIso(b).getTime();
  return Math.round((db - da) / 86_400_000);
}

function fmtInr(v: number): string {
  if (!v) return "₹0";
  if (v >= 10_000_000) return `₹${(v / 10_000_000).toFixed(2)} Cr`;
  if (v >= 100_000) return `₹${(v / 100_000).toFixed(1)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || "#DC5F30").replace("#", "");
  if (clean.length !== 6) return `rgba(220,95,48,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function healthColors(health: CalendarOrderEvent["health"]): {
  start: string;
  end: string;
  dot: string;
  label: string;
  badgeCls: string;
} {
  if (health === "red") {
    return {
      start: "rgba(184, 58, 52, 0.88)",
      end: "rgba(214, 72, 64, 0.94)",
      dot: "#B83A34",
      label: "Many stages lagging",
      badgeCls: "bg-[#FBF1F0] text-[#9E4742] border-[#E7C7C4]",
    };
  }
  if (health === "orange") {
    return {
      start: "rgba(214, 102, 40, 0.86)",
      end: "rgba(232, 126, 52, 0.94)",
      dot: "#DC5F30",
      label: "Few stages lagging",
      badgeCls: "bg-[#FFF4EC] text-[#B85021] border-[#F0D3BE]",
    };
  }
  return {
    start: "rgba(50, 126, 86, 0.84)",
    end: "rgba(63, 148, 102, 0.92)",
    dot: "#2F7E54",
    label: "On plan",
    badgeCls: "bg-[#EDF5F0] text-[#2F6B4B] border-[#C9E2D4]",
  };
}

interface WeekCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

interface WeekSegment {
  order: CalendarOrderEvent;
  startCol: number; // 0..6
  endCol: number; // 0..6
  span: number;
  lane: number;
  isStartOfOrder: boolean;
  isEndOfOrder: boolean;
  segStartIso: string;
  segEndIso: string;
}

function buildMonthWeeks(year: number, month0: number): WeekCell[][] {
  const firstOfMonth = new Date(year, month0, 1);
  const firstDowMon0 = (firstOfMonth.getDay() + 6) % 7; // Mon=0..Sun=6
  const startDt = new Date(year, month0, 1 - firstDowMon0);

  const lastOfMonth = new Date(year, month0 + 1, 0);
  const totalDaysNeeded = firstDowMon0 + lastOfMonth.getDate();
  const numWeeks = Math.ceil(totalDaysNeeded / 7);

  const weeks: WeekCell[][] = [];
  for (let w = 0; w < numWeeks; w++) {
    const row: WeekCell[] = [];
    for (let c = 0; c < 7; c++) {
      const dt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + w * 7 + c);
      row.push({
        iso: isoDate(dt.getFullYear(), dt.getMonth(), dt.getDate()),
        day: dt.getDate(),
        inMonth: dt.getMonth() === month0,
      });
    }
    weeks.push(row);
  }
  return weeks;
}

function packWeekSegments(week: WeekCell[], orders: CalendarOrderEvent[]): {
  segments: WeekSegment[];
  laneCount: number;
} {
  const wStart = week[0].iso;
  const wEnd = week[6].iso;

  const overlapping: Array<{
    order: CalendarOrderEvent;
    startCol: number;
    endCol: number;
    segStartIso: string;
    segEndIso: string;
  }> = [];

  for (const o of orders) {
    if (o.end_date < wStart || o.start_date > wEnd) continue;
    const segStartIso = o.start_date > wStart ? o.start_date : wStart;
    const segEndIso = o.end_date < wEnd ? o.end_date : wEnd;
    const startCol = Math.max(0, Math.min(6, daysBetween(wStart, segStartIso)));
    const endCol = Math.max(startCol, Math.min(6, daysBetween(wStart, segEndIso)));
    overlapping.push({ order: o, startCol, endCol, segStartIso, segEndIso });
  }

  // Sort longer earlier-starting bars first for super tidy horizontal packing
  overlapping.sort((a, b) => {
    if (a.startCol !== b.startCol) return a.startCol - b.startCol;
    const spanDiff = b.endCol - b.startCol - (a.endCol - a.startCol);
    if (spanDiff !== 0) return spanDiff;
    return a.order.po_id - b.order.po_id;
  });

  const laneEnds: number[] = [];
  const segments: WeekSegment[] = [];

  for (const item of overlapping) {
    let assignedLane = -1;
    for (let l = 0; l < laneEnds.length; l++) {
      if (laneEnds[l] < item.startCol) {
        assignedLane = l;
        laneEnds[l] = item.endCol;
        break;
      }
    }
    if (assignedLane === -1) {
      assignedLane = laneEnds.length;
      laneEnds.push(item.endCol);
    }
    segments.push({
      order: item.order,
      startCol: item.startCol,
      endCol: item.endCol,
      span: item.endCol - item.startCol + 1,
      lane: assignedLane,
      isStartOfOrder: item.order.start_date >= wStart,
      isEndOfOrder: item.order.end_date <= wEnd,
      segStartIso: item.segStartIso,
      segEndIso: item.segEndIso,
    });
  }

  return { segments, laneCount: laneEnds.length };
}

function MilestoneIcon({ kind, className = "h-3 w-3" }: { kind: string; className?: string }) {
  if (kind === "ship") return <Flag className={className} />;
  if (kind === "lab") return <FlaskConical className={className} />;
  if (kind === "delay") return <AlertTriangle className={className} />;
  return <Scissors className={className} />;
}

export default function ExecutiveCalendarView({ onOpenStyle, onOpenBuyer, onOpenGlobe }: Props) {
  const [feed, setFeed] = useState<CalendarFeedData | null>(null);
  const [loading, setLoading] = useState(true);
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>(2); // Default crisp Month View with continuous bars
  const [showHealthGradient, setShowHealthGradient] = useState(true);

  const [viewYear, setViewYear] = useState<number>(2026);
  const [viewMonth0, setViewMonth0] = useState<number>(11); // Will auto-sync to feed.today
  const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [buyerFilter, setBuyerFilter] = useState<string>("all");

  const pinchStartDistRef = useRef<number | null>(null);
  const wheelCooldownRef = useRef<number>(0);

  const loadCalendar = useCallback(async (yr?: number) => {
    setLoading(true);
    try {
      const data = await api.getCalendarFeed(yr);
      setFeed(data);
      if (!yr && data.today) {
        const dt = parseIso(data.today);
        setViewYear(dt.getFullYear());
        setViewMonth0(dt.getMonth());
        setSelectedDateIso(data.today);
      }
    } catch {
      // handled cleanly by empty state
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  const todayIso = feed?.today || isoDate(viewYear, viewMonth0, 1);

  const buyersList = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of feed?.orders || []) {
      if (!map.has(o.buyer_name)) map.set(o.buyer_name, o.buyer_color);
    }
    return Array.from(map.entries());
  }, [feed]);

  const orders = useMemo(() => {
    const all = feed?.orders || [];
    if (buyerFilter === "all") return all;
    return all.filter((o) => o.buyer_name === buyerFilter);
  }, [feed, buyerFilter]);

  // Index milestones by date ISO for fast badge lookup
  const milestonesByDate = useMemo(() => {
    const m = new Map<string, Array<CalendarMilestoneItem & { po_id: number; buyer_name: string; po_number: string }>>();
    for (const o of orders) {
      for (const ms of o.milestones || []) {
        const list = m.get(ms.date) || [];
        list.push({ ...ms, po_id: o.po_id, buyer_name: o.buyer_name, po_number: o.po_number });
        m.set(ms.date, list);
      }
    }
    return m;
  }, [orders]);

  // Handover dates map for 365-day year grid
  const handoversByDate = useMemo(() => {
    const m = new Map<string, CalendarOrderEvent[]>();
    for (const o of orders) {
      const list = m.get(o.end_date) || [];
      list.push(o);
      m.set(o.end_date, list);
    }
    return m;
  }, [orders]);

  // Pinch-to-Zoom (Two-finger touch) & Ctrl+Wheel Zoom
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current !== null) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const delta = dist - pinchStartDistRef.current;
      if (Math.abs(delta) > 42) {
        setZoomLevel((prev) => {
          if (delta > 0) return Math.min(2, prev + 1) as ZoomLevel;
          return Math.max(0, prev - 1) as ZoomLevel;
        });
        pinchStartDistRef.current = dist;
      }
    }
  };

  const handleTouchEnd = () => {
    pinchStartDistRef.current = null;
  };

  const handleWheelZoom = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelCooldownRef.current < 240) return;
    wheelCooldownRef.current = now;
    if (e.deltaY < 0) {
      setZoomLevel((z) => Math.min(2, z + 1) as ZoomLevel);
    } else if (e.deltaY > 0) {
      setZoomLevel((z) => Math.max(0, z - 1) as ZoomLevel);
    }
  };

  const shiftPeriod = (dir: -1 | 1) => {
    if (zoomLevel === 0) {
      const nextY = viewYear + dir;
      setViewYear(nextY);
      loadCalendar(nextY);
    } else if (zoomLevel === 1) {
      const d = new Date(viewYear, viewMonth0 + dir * 3, 1);
      setViewYear(d.getFullYear());
      setViewMonth0(d.getMonth());
    } else {
      const d = new Date(viewYear, viewMonth0 + dir, 1);
      setViewYear(d.getFullYear());
      setViewMonth0(d.getMonth());
    }
  };

  const jumpToday = () => {
    const dt = parseIso(todayIso);
    setViewYear(dt.getFullYear());
    setViewMonth0(dt.getMonth());
    setSelectedDateIso(todayIso);
  };

  const selectedOrder = useMemo(
    () => orders.find((o) => o.po_id === selectedOrderId) || null,
    [orders, selectedOrderId]
  );

  const ordersOnSelectedDate = useMemo(() => {
    if (!selectedDateIso) return [];
    return orders.filter((o) => o.start_date <= selectedDateIso && o.end_date >= selectedDateIso);
  }, [orders, selectedDateIso]);

  const milestonesOnSelectedDate = useMemo(() => {
    if (!selectedDateIso) return [];
    return milestonesByDate.get(selectedDateIso) || [];
  }, [milestonesByDate, selectedDateIso]);

  // Continuous bar background computation (Dual-Layer Health Gradient up to Today OR Buyer Gradient)
  const computeSegmentStyle = (seg: WeekSegment): {
    background: string;
    todayMarkerPct: number | null;
    textDark: boolean;
  } => {
    const buyer = seg.order.buyer_color || "#DC5F30";
    const hc = healthColors(seg.order.health);

    if (!showHealthGradient) {
      return {
        background: `linear-gradient(90deg, ${hexToRgba(buyer, 0.88)} 0%, ${hexToRgba(buyer, 0.62)} 100%)`,
        todayMarkerPct: null,
        textDark: false,
      };
    }

    // Entire segment is on or before today -> continuous health gradient
    if (seg.segEndIso < todayIso) {
      return {
        background: `linear-gradient(90deg, ${hc.start} 0%, ${hc.end} 100%)`,
        todayMarkerPct: null,
        textDark: false,
      };
    }

    // Entire segment is after today -> clean translucent buyer gradient
    if (seg.segStartIso > todayIso) {
      return {
        background: `linear-gradient(90deg, ${hexToRgba(buyer, 0.24)} 0%, ${hexToRgba(buyer, 0.42)} 100%)`,
        todayMarkerPct: null,
        textDark: true,
      };
    }

    // Today falls RIGHT INSIDE this continuous segment!
    const offsetDays = daysBetween(seg.segStartIso, todayIso);
    const pct = Math.max(8, Math.min(94, ((offsetDays + 0.55) / seg.span) * 100));
    const fadeStop = Math.min(100, pct + 2.2);
    return {
      background: `linear-gradient(90deg, ${hc.start} 0%, ${hc.end} ${pct.toFixed(1)}%, ${hexToRgba(
        buyer,
        0.26
      )} ${fadeStop.toFixed(1)}%, ${hexToRgba(buyer, 0.44)} 100%)`,
      todayMarkerPct: pct,
      textDark: pct < 34,
    };
  };

  const monthWeeks = useMemo(() => buildMonthWeeks(viewYear, viewMonth0), [viewYear, viewMonth0]);

  const quarterMonths = useMemo(() => {
    const qStart = Math.floor(viewMonth0 / 3) * 3;
    return [0, 1, 2].map((offset) => {
      const dt = new Date(viewYear, qStart + offset, 1);
      return { year: dt.getFullYear(), month0: dt.getMonth() };
    });
  }, [viewYear, viewMonth0]);

  const periodHeading =
    zoomLevel === 0
      ? `${viewYear} · All 365 Days`
      : zoomLevel === 1
        ? `Q${Math.floor(viewMonth0 / 3) + 1} ${viewYear} (${MONTH_SHORT[quarterMonths[0].month0]} – ${
            MONTH_SHORT[quarterMonths[2].month0]
          })`
        : `${MONTH_NAMES[viewMonth0]} ${viewYear}`;

  return (
    <div
      className="space-y-5"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onWheel={handleWheelZoom}
    >
      {/* Top Executive Calendar Header + Pinch/Slider Zoom + Health Gradient Toggle */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
              <CalendarIcon className="h-4.5 w-4.5" />
            </span>
            <h1 className="text-[24px] font-bold tracking-[-0.025em] text-[#161514]">
              Shipment &amp; Milestone Calendar
            </h1>
          </div>
          <p className="mt-1 text-xs text-[#7E7A72]">
            Continuous buyer order spans · Pinch or use Ctrl+Scroll to zoom smoothly between Month, Quarter &amp; all 365 days
          </p>
        </div>

        {/* Zoom + Health Gradient Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Health Gradient ON/OFF Toggle */}
          <button
            type="button"
            onClick={() => setShowHealthGradient((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold backdrop-blur-md transition ${
              showHealthGradient
                ? "border-[#2F7E54]/35 bg-[#EDF5F0]/90 text-[#265E40]"
                : "border-white/85 bg-white/75 text-[#64615B] hover:bg-white"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Health Gradient: {showHealthGradient ? "ON" : "OFF"}
          </button>

          {/* 3-Level Zoom Switcher + Slider */}
          <div className="flex items-center gap-1 rounded-xl border border-white/85 bg-white/75 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.max(0, z - 1) as ZoomLevel)}
              disabled={zoomLevel === 0}
              title="Zoom out toward 365-Day Year"
              className="rounded-lg p-1.5 text-[#5B5852] hover:bg-white disabled:opacity-35"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            {(
              [
                [0, "365 Days"],
                [1, "Quarter"],
                [2, "Month"],
              ] as Array<[ZoomLevel, string]>
            ).map(([lvl, label]) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setZoomLevel(lvl)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition ${
                  zoomLevel === lvl
                    ? "bg-[#161514] text-white shadow-xs"
                    : "text-[#64615B] hover:text-[#161514]"
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.min(2, z + 1) as ZoomLevel)}
              disabled={zoomLevel === 2}
              title="Zoom in toward Month View"
              className="rounded-lg p-1.5 text-[#5B5852] hover:bg-white disabled:opacity-35"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Period Navigation + Buyer Color Legend + Health Legend */}
      <div className="wt-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftPeriod(-1)}
            className="rounded-xl border border-white/85 bg-white/80 p-1.5 text-[#161514] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="min-w-[180px] text-center text-sm font-bold tracking-[-0.015em] text-[#161514]">
            {periodHeading}
          </div>
          <button
            type="button"
            onClick={() => shiftPeriod(1)}
            className="rounded-xl border border-white/85 bg-white/80 p-1.5 text-[#161514] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={jumpToday}
            className="ml-1 rounded-xl border border-[#DC5F30]/35 bg-[#FFF4EC] px-2.5 py-1 text-[11px] font-semibold text-[#C25427] hover:bg-[#FFE8DA]"
          >
            Today
          </button>
        </div>

        {/* Buyer Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setBuyerFilter("all")}
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
              buyerFilter === "all"
                ? "bg-[#161514] text-white"
                : "border border-white/85 bg-white/70 text-[#5B5852] hover:bg-white"
            }`}
          >
            All Buyers ({feed?.orders.length || 0})
          </button>
          {buyersList.slice(0, 7).map(([name, color]) => (
            <button
              key={name}
              type="button"
              onClick={() => setBuyerFilter((prev) => (prev === name ? "all" : name))}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                buyerFilter === name
                  ? "border-[#161514] bg-[#161514] text-white"
                  : "border-white/85 bg-white/75 text-[#3D3A36] hover:bg-white"
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
              <span className="max-w-[110px] truncate">{name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Calendar Canvas + Side Inspector */}
      {loading && !feed ? (
        <div className="wt-card py-20 text-center text-sm text-[#8C8880]">
          Loading executive shipment calendar…
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-12">
          {/* LEFT / MAIN CALENDAR STAGE */}
          <div className="xl:col-span-9">
            {/* =============================================================== */}
            {/* ZOOM LEVEL 2: MONTH VIEW WITH CONTINUOUS WEEK-ROW GRADIENT BARS */}
            {/* =============================================================== */}
            {zoomLevel === 2 && (
              <div className="wt-card overflow-hidden">
                {/* Weekday Header Strip */}
                <div className="grid grid-cols-7 border-b border-[#E7E3DA]/80 bg-white/50 text-center text-[11px] font-semibold uppercase tracking-[0.06em] text-[#7A766E]">
                  {WEEKDAYS.map((d) => (
                    <div key={d} className="py-2.5">
                      {d}
                    </div>
                  ))}
                </div>

                {/* Week Rows — Each Week Has 7 Day Cells + ONE Continuous Spanning Bar Layer */}
                <div className="divide-y divide-[#E7E3DA]/70">
                  {monthWeeks.map((week, wIdx) => {
                    const { segments, laneCount } = packWeekSegments(week, orders);
                    const visibleLanes = Math.min(laneCount, 5);
                    const hiddenCount = segments.filter((s) => s.lane >= 5).length;
                    const barAreaHeight = Math.max(54, visibleLanes * 26 + (hiddenCount > 0 ? 18 : 8));

                    return (
                      <div key={wIdx} className="relative">
                        {/* Background 7-Column Day Grid */}
                        <div className="grid grid-cols-7 divide-x divide-[#ECE8DF]/75">
                          {week.map((cell) => {
                            const isToday = cell.iso === todayIso;
                            const isSel = cell.iso === selectedDateIso;
                            const dayMs = milestonesByDate.get(cell.iso) || [];
                            const hasShip = dayMs.some((x) => x.kind === "ship");
                            const hasDelay = dayMs.some((x) => x.kind === "delay");
                            const hasLab = dayMs.some((x) => x.kind === "lab");

                            return (
                              <div
                                key={cell.iso}
                                onClick={() => {
                                  setSelectedDateIso(cell.iso);
                                  setSelectedOrderId(null);
                                }}
                                style={{ minHeight: `${barAreaHeight + 36}px` }}
                                className={`cursor-pointer p-1.5 transition ${
                                  !cell.inMonth
                                    ? "bg-[#F4F1EA]/45 text-[#B4AFA5]"
                                    : isSel
                                      ? "bg-[#FFF5EE]/75"
                                      : "bg-white/25 hover:bg-white/55"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span
                                    className={`inline-flex h-6 min-w-[24px] items-center justify-center rounded-full px-1 text-[11.5px] font-semibold tabular-nums ${
                                      isToday
                                        ? "bg-[#DC5F30] text-white shadow-xs"
                                        : cell.inMonth
                                          ? "text-[#2B2926]"
                                          : "text-[#B6B1A8]"
                                    }`}
                                  >
                                    {cell.day}
                                  </span>

                                  {/* Crisp Hairline SVG Milestone Markers (Zero Emojis) */}
                                  <div className="flex items-center gap-0.5">
                                    {hasShip && (
                                      <span
                                        title="Shipment Handover Date"
                                        className="rounded-md bg-[#FFF3EC] p-0.5 text-[#DC5F30]"
                                      >
                                        <Flag className="h-2.5 w-2.5" />
                                      </span>
                                    )}
                                    {hasDelay && (
                                      <span
                                        title="Overdue Milestone"
                                        className="rounded-md bg-[#FBF1F0] p-0.5 text-[#B83A34]"
                                      >
                                        <AlertTriangle className="h-2.5 w-2.5" />
                                      </span>
                                    )}
                                    {hasLab && !hasShip && (
                                      <span
                                        title="Lab / Test Sample Milestone"
                                        className="rounded-md bg-[#EDF5F0] p-0.5 text-[#2F6B4B]"
                                      >
                                        <FlaskConical className="h-2.5 w-2.5" />
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* CONTINUOUS SPANNING GRADIENT BARS OVERLAY (Text ONCE per unbroken segment!) */}
                        <div
                          className="pointer-events-none absolute inset-x-0 top-[32px] px-[2px]"
                          style={{ height: `${barAreaHeight}px` }}
                        >
                          {segments
                            .filter((seg) => seg.lane < 5)
                            .map((seg) => {
                              const leftPct = (seg.startCol / 7) * 100;
                              const widthPct = (seg.span / 7) * 100;
                              const topPx = seg.lane * 25;
                              const styled = computeSegmentStyle(seg);
                              const isSelected = selectedOrderId === seg.order.po_id;

                              return (
                                <button
                                  key={`${seg.order.po_id}-w${wIdx}`}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedOrderId(seg.order.po_id);
                                    setSelectedDateIso(seg.order.end_date);
                                  }}
                                  title={`${seg.order.buyer_name} · PO ${seg.order.po_number} (${seg.order.start_date} → ${seg.order.end_date})`}
                                  style={{
                                    left: `calc(${leftPct}% + ${seg.isStartOfOrder ? 3 : 0}px)`,
                                    width: `calc(${widthPct}% - ${
                                      (seg.isStartOfOrder ? 3 : 0) + (seg.isEndOfOrder ? 3 : 0)
                                    }px)`,
                                    top: `${topPx}px`,
                                    background: styled.background,
                                  }}
                                  className={`pointer-events-auto absolute flex h-[21px] items-center justify-between overflow-hidden px-2 text-left text-[10.5px] font-semibold transition hover:brightness-105 ${
                                    seg.isStartOfOrder ? "rounded-l-full" : "rounded-l-none"
                                  } ${seg.isEndOfOrder ? "rounded-r-full" : "rounded-r-none"} ${
                                    isSelected ? "ring-2 ring-[#161514] ring-offset-1 z-20" : "z-10"
                                  } ${styled.textDark ? "text-[#161514]" : "text-white"}`}
                                >
                                  {/* Buyer/PO label rendered ONCE per continuous bar (never repeated per day!) */}
                                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                                    <span
                                      className="h-1.5 w-1.5 shrink-0 rounded-full ring-1 ring-white/70"
                                      style={{ backgroundColor: seg.order.buyer_color }}
                                    />
                                    <span className="truncate">
                                      {seg.span >= 3
                                        ? `${seg.order.buyer_name} · PO ${seg.order.po_number}`
                                        : seg.order.buyer_name}
                                    </span>
                                  </span>

                                  {/* Delivery Flag on final day of continuous span */}
                                  {seg.isEndOfOrder && (
                                    <Flag className="ml-1 h-2.5 w-2.5 shrink-0 opacity-90" />
                                  )}

                                  {/* Live Today pulse line inside bar */}
                                  {styled.todayMarkerPct !== null && (
                                    <span
                                      style={{ left: `${styled.todayMarkerPct}%` }}
                                      className="pointer-events-none absolute bottom-0 top-0 w-[2px] bg-white shadow-[0_0_6px_rgba(255,255,255,0.95)]"
                                    />
                                  )}
                                </button>
                              );
                            })}

                          {hiddenCount > 0 && (
                            <div
                              style={{ top: `${5 * 25}px` }}
                              className="pointer-events-auto absolute right-2 text-[10px] font-semibold text-[#7A756D]"
                            >
                              +{hiddenCount} more order{hiddenCount > 1 ? "s" : ""} this week
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* =============================================================== */}
            {/* ZOOM LEVEL 1: QUARTER VIEW (3 MONTHS SIDE-BY-SIDE)              */}
            {/* =============================================================== */}
            {zoomLevel === 1 && (
              <div className="grid gap-4 md:grid-cols-3">
                {quarterMonths.map(({ year, month0 }) => {
                  const weeks = buildMonthWeeks(year, month0);
                  const monthPrefix = `${year}-${pad2(month0 + 1)}`;
                  const shipCount = orders.filter((o) => o.end_date.startsWith(monthPrefix)).length;

                  return (
                    <div key={`${year}-${month0}`} className="wt-card overflow-hidden p-3.5">
                      <div className="mb-2.5 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => {
                            setViewYear(year);
                            setViewMonth0(month0);
                            setZoomLevel(2);
                          }}
                          className="text-sm font-bold text-[#161514] hover:text-[#DC5F30]"
                        >
                          {MONTH_NAMES[month0]} {year}
                        </button>
                        <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                          {shipCount} ship{shipCount === 1 ? "" : "s"}
                        </span>
                      </div>

                      <div className="grid grid-cols-7 text-center text-[9.5px] font-semibold uppercase text-[#9A968E]">
                        {WEEKDAYS.map((w) => (
                          <div key={w} className="pb-1">
                            {w[0]}
                          </div>
                        ))}
                      </div>

                      <div className="space-y-1.5">
                        {weeks.map((week, wIdx) => {
                          const { segments } = packWeekSegments(week, orders);
                          return (
                            <div key={wIdx} className="space-y-0.5">
                              <div className="grid grid-cols-7 gap-0.5 text-center">
                                {week.map((cell) => {
                                  const isToday = cell.iso === todayIso;
                                  const isShip = (handoversByDate.get(cell.iso) || []).length > 0;
                                  return (
                                    <button
                                      key={cell.iso}
                                      type="button"
                                      onClick={() => {
                                        setSelectedDateIso(cell.iso);
                                        setViewYear(year);
                                        setViewMonth0(month0);
                                      }}
                                      className={`relative flex h-6 items-center justify-center rounded-md text-[10.5px] font-medium tabular-nums transition ${
                                        !cell.inMonth
                                          ? "text-[#CBC6BC]"
                                          : isToday
                                            ? "bg-[#DC5F30] font-bold text-white"
                                            : isShip
                                              ? "bg-[#FFF1E8] font-bold text-[#B5471F]"
                                              : "text-[#2B2926] hover:bg-white/80"
                                      }`}
                                    >
                                      {cell.day}
                                      {isShip && !isToday && (
                                        <span className="absolute bottom-0.5 h-1 w-1 rounded-full bg-[#DC5F30]" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                              {/* Continuous mini gradient ribbons per week */}
                              {segments.slice(0, 3).map((seg) => {
                                const leftPct = (seg.startCol / 7) * 100;
                                const widthPct = (seg.span / 7) * 100;
                                const styled = computeSegmentStyle(seg);
                                return (
                                  <div key={`${seg.order.po_id}-${wIdx}`} className="relative h-1.5 w-full">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedOrderId(seg.order.po_id);
                                        setSelectedDateIso(seg.order.end_date);
                                      }}
                                      title={`${seg.order.buyer_name} · PO ${seg.order.po_number}`}
                                      style={{
                                        left: `${leftPct}%`,
                                        width: `${widthPct}%`,
                                        background: styled.background,
                                      }}
                                      className="absolute inset-y-0 rounded-full"
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* =============================================================== */}
            {/* ZOOM LEVEL 0: ALL 365 DAYS FULL-YEAR OVERVIEW                   */}
            {/* =============================================================== */}
            {zoomLevel === 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 12 }, (_, m0) => {
                  const weeks = buildMonthWeeks(viewYear, m0);
                  const monthPrefix = `${viewYear}-${pad2(m0 + 1)}`;
                  const monthShipOrders = orders.filter((o) => o.end_date.startsWith(monthPrefix));

                  return (
                    <div
                      key={m0}
                      className="wt-card p-3 transition hover:border-[#DC5F30]/40"
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => {
                            setViewMonth0(m0);
                            setZoomLevel(2);
                          }}
                          className="text-xs font-bold text-[#161514] hover:text-[#DC5F30]"
                        >
                          {MONTH_NAMES[m0]}
                        </button>
                        <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                          <Flag className="h-2.5 w-2.5 text-[#DC5F30]" />
                          {monthShipOrders.length}
                        </span>
                      </div>

                      <div className="grid grid-cols-7 gap-0.5 text-center text-[8.5px] font-semibold uppercase text-[#A4A097]">
                        {WEEKDAYS.map((w) => (
                          <div key={w}>{w[0]}</div>
                        ))}
                      </div>

                      <div className="mt-1 space-y-0.5">
                        {weeks.map((week, wIdx) => (
                          <div key={wIdx} className="grid grid-cols-7 gap-0.5">
                            {week.map((cell) => {
                              if (!cell.inMonth) {
                                return <div key={cell.iso} className="h-5" />;
                              }
                              const isToday = cell.iso === todayIso;
                              const ships = handoversByDate.get(cell.iso) || [];
                              const activeOnDay = orders.filter(
                                (o) => o.start_date <= cell.iso && o.end_date >= cell.iso
                              );
                              const lead = ships[0] || activeOnDay[0];
                              const bg = isToday
                                ? "#DC5F30"
                                : ships.length > 0
                                  ? lead.buyer_color
                                  : activeOnDay.length > 0
                                    ? hexToRgba(lead.buyer_color, 0.16)
                                    : "transparent";

                              return (
                                <button
                                  key={cell.iso}
                                  type="button"
                                  onClick={() => {
                                    setSelectedDateIso(cell.iso);
                                    if (ships[0]) setSelectedOrderId(ships[0].po_id);
                                  }}
                                  onDoubleClick={() => {
                                    setViewMonth0(m0);
                                    setZoomLevel(2);
                                  }}
                                  style={{ backgroundColor: bg }}
                                  title={
                                    ships.length > 0
                                      ? `${cell.iso}: ${ships.map((s) => s.buyer_name).join(", ")} shipment`
                                      : `${cell.iso} (${activeOnDay.length} active POs)`
                                  }
                                  className={`flex h-5 items-center justify-center rounded text-[9.5px] font-medium tabular-nums transition hover:ring-1 hover:ring-[#161514]/40 ${
                                    isToday || ships.length > 0
                                      ? "font-bold text-white"
                                      : "text-[#3D3A36]"
                                  }`}
                                >
                                  {cell.day}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Health Gradient Key Strip */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[#7A766E]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-5 rounded-full bg-[#2F7E54]" />
                  On Plan (to Today)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-5 rounded-full bg-[#DC5F30]" />
                  Few Lagging
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-5 rounded-full bg-[#B83A34]" />
                  Many Lagging
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-5 rounded-full bg-[#3A6898]/35" />
                  Remaining Runway (Buyer Tint)
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Flag className="h-3 w-3 text-[#DC5F30]" /> Handover
                </span>
                <span className="inline-flex items-center gap-1">
                  <FlaskConical className="h-3 w-3 text-[#2F6B4B]" /> Lab Test
                </span>
                <span className="inline-flex items-center gap-1">
                  <Scissors className="h-3 w-3 text-[#5B5852]" /> Fit / PP
                </span>
              </div>
            </div>
          </div>

          {/* RIGHT SIDE INSPECTOR: Selected Order or Selected Day */}
          <div className="space-y-4 xl:col-span-3">
            {selectedOrder ? (
              <div className="wt-card space-y-3.5 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: selectedOrder.buyer_color }}
                      />
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#7A766E]">
                        PO {selectedOrder.po_number}
                      </span>
                    </div>
                    <h3 className="mt-0.5 text-base font-bold text-[#161514]">
                      {selectedOrder.buyer_name}
                    </h3>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      healthColors(selectedOrder.health).badgeCls
                    }`}
                  >
                    {healthColors(selectedOrder.health).label}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/85 bg-white/65 p-2.5 text-xs">
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Order Window</div>
                    <div className="font-semibold tabular-nums text-[#161514]">
                      {selectedOrder.start_date.slice(5)} → {selectedOrder.end_date.slice(5)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Order Value</div>
                    <div className="font-bold tabular-nums text-[#8A5A0A]">
                      {selectedOrder.total_value > 0
                        ? `${formatMoney(selectedOrder.total_value, selectedOrder.currency)} ${selectedOrder.currency}`
                        : "PO Pending"}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Volume</div>
                    <div className="font-semibold tabular-nums text-[#161514]">
                      {selectedOrder.total_pieces.toLocaleString()} pcs · {selectedOrder.styles_count} styles
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Checkpoints</div>
                    <div className="font-semibold tabular-nums text-[#161514]">
                      {selectedOrder.completed_steps}/{selectedOrder.total_steps} ({selectedOrder.progress_pct}%)
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8880]">
                    Key Milestones ({selectedOrder.milestones.length})
                  </div>
                  <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
                    {selectedOrder.milestones.slice(0, 12).map((ms, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => ms.style_id && onOpenStyle(ms.style_id)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/85 bg-white/70 px-2.5 py-2 text-left text-[11px] transition hover:bg-white"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <MilestoneIcon
                            kind={ms.kind}
                            className={`h-3.5 w-3.5 shrink-0 ${
                              ms.kind === "delay"
                                ? "text-[#B83A34]"
                                : ms.kind === "ship"
                                  ? "text-[#DC5F30]"
                                  : "text-[#2F6B4B]"
                            }`}
                          />
                          <span className="truncate font-medium text-[#161514]">{ms.label}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-[#7A766E]">
                          {ms.date.slice(5)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenBuyer(selectedOrder.buyer_name, selectedOrder.po_id)}
                    className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#161514] px-3 py-2 text-[11.5px] font-semibold text-white hover:bg-[#2B2926]"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Buyer PO
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenGlobe(selectedOrder.po_id, selectedOrder.buyer_name)}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-[#DC5F30]/40 bg-[#FFF4EC] px-3 py-2 text-[11.5px] font-semibold text-[#B5471F] hover:bg-[#FFE6D7]"
                  >
                    <Compass className="h-3.5 w-3.5" />
                    Sea Route
                  </button>
                </div>
              </div>
            ) : (
              <div className="wt-card space-y-3 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8880]">
                      Day Inspector
                    </div>
                    <h3 className="text-sm font-bold text-[#161514]">{selectedDateIso || todayIso}</h3>
                  </div>
                  <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#C25427]">
                    {ordersOnSelectedDate.length} active
                  </span>
                </div>

                {milestonesOnSelectedDate.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                      Milestones on this date
                    </div>
                    {milestonesOnSelectedDate.map((ms, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() =>
                          ms.style_id
                            ? onOpenStyle(ms.style_id)
                            : onOpenBuyer(ms.buyer_name, ms.po_id)
                        }
                        className="flex w-full items-center gap-2 rounded-xl border border-white/85 bg-white/75 px-2.5 py-2 text-left text-xs hover:bg-white"
                      >
                        <MilestoneIcon kind={ms.kind} className="h-3.5 w-3.5 shrink-0 text-[#DC5F30]" />
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[#161514]">{ms.label}</div>
                          <div className="truncate text-[10.5px] text-[#7A766E]">
                            {ms.buyer_name} · PO {ms.po_number}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                    Running Orders
                  </div>
                  <div className="max-h-[260px] space-y-1.5 overflow-y-auto">
                    {ordersOnSelectedDate.map((o) => (
                      <button
                        key={o.po_id}
                        type="button"
                        onClick={() => setSelectedOrderId(o.po_id)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/85 bg-white/70 px-3 py-2 text-left transition hover:bg-white"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: o.buyer_color }}
                            />
                            <span className="truncate text-xs font-semibold text-[#161514]">
                              {o.buyer_name}
                            </span>
                          </div>
                          <div className="truncate text-[10.5px] text-[#7A766E]">
                            PO {o.po_number} · Ship {o.end_date}
                          </div>
                        </div>
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: healthColors(o.health).dot }}
                        />
                      </button>
                    ))}
                    {ordersOnSelectedDate.length === 0 && (
                      <div className="rounded-xl border border-dashed border-[#DFDCD4] p-4 text-center text-xs text-[#8C8880]">
                        Click any continuous gradient bar to inspect milestones &amp; sea route.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
