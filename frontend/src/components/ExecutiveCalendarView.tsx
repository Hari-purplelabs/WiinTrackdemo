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

type ZoomLevel = 0 | 1 | 2; // 0 = All 365 Days, 1 = Quarter (3 Months), 2 = Month View
type EventFilter = "all" | "ship" | "delay" | "approvals";

interface CalendarEventChip {
  id: string;
  date: string;
  kind: "ship" | "delay" | "lab" | "fit" | "fabric";
  label: string;
  buyer_name: string;
  po_id: number;
  po_number: string;
  style_id: number | null;
  style_name: string;
  order: CalendarOrderEvent;
}

interface WeekCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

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

function buildMonthWeeks(year: number, month0: number): WeekCell[][] {
  const firstOfMonth = new Date(year, month0, 1);
  const firstDowMon0 = (firstOfMonth.getDay() + 6) % 7;
  const startDt = new Date(year, month0, 1 - firstDowMon0);
  const lastOfMonth = new Date(year, month0 + 1, 0);
  const numWeeks = Math.ceil((firstDowMon0 + lastOfMonth.getDate()) / 7);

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

function EventIcon({ kind, className = "h-3 w-3" }: { kind: string; className?: string }) {
  if (kind === "ship") return <Flag className={className} />;
  if (kind === "delay") return <AlertTriangle className={className} />;
  if (kind === "lab") return <FlaskConical className={className} />;
  return <Scissors className={className} />;
}

/**
 * Clean, calm, hue-free Executive Calendar focused strictly on Handover Deadlines
 * and Important Milestones across 3 zoom levels (Month <-> Quarter <-> All 365 Days).
 */
export default function ExecutiveCalendarView({ onOpenStyle, onOpenBuyer, onOpenGlobe }: Props) {
  const [feed, setFeed] = useState<CalendarFeedData | null>(null);
  const [loading, setLoading] = useState(true);
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>(2);
  const [filterKind, setFilterKind] = useState<EventFilter>("all");

  const [viewYear, setViewYear] = useState<number>(2026);
  const [viewMonth0, setViewMonth0] = useState<number>(11);
  const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null);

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

  // Build crisp deduplicated milestone & shipment deadline chips (ZERO rainbow hues!)
  const allEvents = useMemo<CalendarEventChip[]>(() => {
    const list: CalendarEventChip[] = [];
    const seen = new Set<string>();
    for (const o of feed?.orders || []) {
      const shipKey = `ship:${o.po_id}:${o.end_date}`;
      if (o.end_date && !seen.has(shipKey)) {
        seen.add(shipKey);
        list.push({
          id: shipKey,
          date: o.end_date,
          kind: "ship",
          label: `${o.buyer_name} · Handover`,
          buyer_name: o.buyer_name,
          po_id: o.po_id,
          po_number: o.po_number,
          style_id: o.first_style_id,
          style_name: o.style_name,
          order: o,
        });
      }
      for (const ms of o.milestones || []) {
        if (ms.kind === "ship") continue;
        const mKey = `${ms.kind}:${o.po_id}:${ms.date}:${ms.stage_key}`;
        if (seen.has(mKey)) continue;
        seen.add(mKey);
        list.push({
          id: mKey,
          date: ms.date,
          kind: (ms.kind === "delay" || ms.kind === "lab" || ms.kind === "fabric" ? ms.kind : "fit") as CalendarEventChip["kind"],
          label: `${o.buyer_name} · ${ms.label}`,
          buyer_name: o.buyer_name,
          po_id: o.po_id,
          po_number: o.po_number,
          style_id: ms.style_id,
          style_name: ms.style_name || o.style_name,
          order: o,
        });
      }
    }
    return list;
  }, [feed]);

  const filteredEvents = useMemo(() => {
    if (filterKind === "all") return allEvents;
    if (filterKind === "ship") return allEvents.filter((e) => e.kind === "ship");
    if (filterKind === "delay") return allEvents.filter((e) => e.kind === "delay");
    return allEvents.filter((e) => e.kind === "lab" || e.kind === "fit" || e.kind === "fabric");
  }, [allEvents, filterKind]);

  const eventsByDate = useMemo(() => {
    const m = new Map<string, CalendarEventChip[]>();
    for (const ev of filteredEvents) {
      const arr = m.get(ev.date) || [];
      arr.push(ev);
      m.set(ev.date, arr);
    }
    // Sort: Overdue -> Ship Handover -> Milestones
    const rank = { delay: 0, ship: 1, lab: 2, fit: 3, fabric: 4 };
    for (const [, arr] of m) {
      arr.sort((a, b) => rank[a.kind] - rank[b.kind]);
    }
    return m;
  }, [filteredEvents]);

  // Pinch-to-Zoom & Ctrl+Wheel
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      pinchStartDistRef.current = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    }
  };
  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current !== null) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const delta = dist - pinchStartDistRef.current;
      if (Math.abs(delta) > 42) {
        setZoomLevel((prev) => (delta > 0 ? Math.min(2, prev + 1) : Math.max(0, prev - 1)) as ZoomLevel);
        pinchStartDistRef.current = dist;
      }
    }
  };
  const handleWheelZoom = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelCooldownRef.current < 240) return;
    wheelCooldownRef.current = now;
    setZoomLevel((z) => (e.deltaY < 0 ? Math.min(2, z + 1) : Math.max(0, z - 1)) as ZoomLevel);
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

  const selectedDayEvents = useMemo(
    () => (selectedDateIso ? eventsByDate.get(selectedDateIso) || [] : []),
    [eventsByDate, selectedDateIso]
  );

  // Next upcoming deadlines for quick reference when a quiet day is selected
  const upcomingDeadlines = useMemo(
    () =>
      filteredEvents
        .filter((e) => e.date >= todayIso)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 8),
    [filteredEvents, todayIso]
  );

  const chipStyle = (kind: CalendarEventChip["kind"]) => {
    if (kind === "delay") {
      return "border-[#E8C5C2] bg-[#FBF1F0] text-[#9E4742]";
    }
    if (kind === "ship") {
      return "border-[#161514]/15 bg-[#161514] text-white";
    }
    return "border-[#E6E2D8] bg-white/85 text-[#2B2926]";
  };

  return (
    <div
      className="space-y-5"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={() => {
        pinchStartDistRef.current = null;
      }}
      onWheel={handleWheelZoom}
    >
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
              <CalendarIcon className="h-4.5 w-4.5" />
            </span>
            <h1 className="text-[24px] font-bold tracking-[-0.025em] text-[#161514]">
              Deadlines &amp; Milestones Calendar
            </h1>
          </div>
          <p className="mt-1 text-xs text-[#7E7A72]">
            Clean view of shipment handover deadlines and key merchandising checkpoints · Pinch or Ctrl+Scroll to zoom
          </p>
        </div>

        {/* 3-Level Zoom Control */}
        <div className="flex items-center gap-1 rounded-xl border border-white/85 bg-white/75 p-1 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setZoomLevel((z) => Math.max(0, z - 1) as ZoomLevel)}
            disabled={zoomLevel === 0}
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
                zoomLevel === lvl ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setZoomLevel((z) => Math.min(2, z + 1) as ZoomLevel)}
            disabled={zoomLevel === 2}
            className="rounded-lg p-1.5 text-[#5B5852] hover:bg-white disabled:opacity-35"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Period Navigation + Clean Monochrome Filters */}
      <div className="wt-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftPeriod(-1)}
            className="rounded-xl border border-white/85 bg-white/80 p-1.5 text-[#161514] hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="min-w-[180px] text-center text-sm font-bold tracking-[-0.015em] text-[#161514]">
            {periodHeading}
          </div>
          <button
            type="button"
            onClick={() => shiftPeriod(1)}
            className="rounded-xl border border-white/85 bg-white/80 p-1.5 text-[#161514] hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={jumpToday}
            className="ml-1 rounded-xl border border-[#E6E2D8] bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-[#161514] hover:border-[#DC5F30]"
          >
            Today
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["all", "All Deadlines"],
              ["ship", "Shipments Only"],
              ["delay", "Overdue"],
              ["approvals", "Key Approvals"],
            ] as Array<[EventFilter, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilterKind(k)}
              className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                filterKind === k
                  ? "bg-[#161514] text-white"
                  : "border border-[#E6E2D8] bg-white/70 text-[#5B5852] hover:bg-white"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {loading && !feed ? (
        <div className="wt-card py-20 text-center text-sm text-[#8C8880]">Loading calendar…</div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-12">
          {/* MAIN CALENDAR GRID */}
          <div className="xl:col-span-9">
            {/* MONTH VIEW — Neat, Spacious, Hue-Free Deadlines & Milestones */}
            {zoomLevel === 2 && (
              <div className="wt-card overflow-hidden">
                <div className="grid grid-cols-7 border-b border-[#E7E3DA]/80 bg-white/40 text-center text-[11px] font-semibold uppercase tracking-[0.06em] text-[#7A766E]">
                  {WEEKDAYS.map((d) => (
                    <div key={d} className="py-2.5">
                      {d}
                    </div>
                  ))}
                </div>

                <div className="divide-y divide-[#E7E3DA]/65">
                  {monthWeeks.map((week, wIdx) => (
                    <div key={wIdx} className="grid grid-cols-7 divide-x divide-[#ECE8DF]/65">
                      {week.map((cell) => {
                        const isToday = cell.iso === todayIso;
                        const isSel = cell.iso === selectedDateIso;
                        const dayEvents = eventsByDate.get(cell.iso) || [];

                        return (
                          <div
                            key={cell.iso}
                            onClick={() => setSelectedDateIso(cell.iso)}
                            className={`min-h-[104px] cursor-pointer p-2 transition ${
                              !cell.inMonth
                                ? "bg-[#F4F1EA]/35 text-[#B4AFA5]"
                                : isSel
                                  ? "bg-[#FFF5EE]/65"
                                  : "bg-transparent hover:bg-white/45"
                            }`}
                          >
                            <div className="mb-1.5 flex items-center justify-between">
                              <span
                                className={`inline-flex h-6 min-w-[24px] items-center justify-center rounded-full px-1 text-[11.5px] font-semibold tabular-nums ${
                                  isToday
                                    ? "bg-[#DC5F30] text-white"
                                    : cell.inMonth
                                      ? "text-[#161514]"
                                      : "text-[#B6B1A8]"
                                }`}
                              >
                                {cell.day}
                              </span>
                              {dayEvents.length > 0 && (
                                <span className="text-[10px] font-semibold tabular-nums text-[#8C8880]">
                                  {dayEvents.length}
                                </span>
                              )}
                            </div>

                            <div className="space-y-1">
                              {dayEvents.slice(0, 3).map((ev) => (
                                <button
                                  key={ev.id}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedDateIso(cell.iso);
                                  }}
                                  title={`${ev.label} · PO ${ev.po_number}`}
                                  className={`flex w-full items-center gap-1 truncate rounded-lg border px-1.5 py-0.5 text-left text-[10px] font-medium transition hover:opacity-90 ${chipStyle(
                                    ev.kind
                                  )}`}
                                >
                                  <EventIcon kind={ev.kind} className="h-2.5 w-2.5 shrink-0" />
                                  <span className="truncate">{ev.label}</span>
                                </button>
                              ))}
                              {dayEvents.length > 3 && (
                                <div className="px-1 text-[9.5px] font-semibold text-[#7A756D]">
                                  +{dayEvents.length - 3} more
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* QUARTER VIEW (3 MONTHS) */}
            {zoomLevel === 1 && (
              <div className="grid gap-4 md:grid-cols-3">
                {quarterMonths.map(({ year, month0 }) => {
                  const weeks = buildMonthWeeks(year, month0);
                  const monthPrefix = `${year}-${pad2(month0 + 1)}`;
                  const shipCount = filteredEvents.filter(
                    (e) => e.kind === "ship" && e.date.startsWith(monthPrefix)
                  ).length;

                  return (
                    <div key={`${year}-${month0}`} className="wt-card p-3.5">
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
                        <span className="rounded-full border border-[#E6E2D8] bg-white/75 px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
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

                      <div className="space-y-1">
                        {weeks.map((week, wIdx) => (
                          <div key={wIdx} className="grid grid-cols-7 gap-0.5 text-center">
                            {week.map((cell) => {
                              const evs = eventsByDate.get(cell.iso) || [];
                              const isToday = cell.iso === todayIso;
                              const hasShip = evs.some((x) => x.kind === "ship");
                              const hasDelay = evs.some((x) => x.kind === "delay");

                              return (
                                <button
                                  key={cell.iso}
                                  type="button"
                                  onClick={() => {
                                    setSelectedDateIso(cell.iso);
                                    setViewYear(year);
                                    setViewMonth0(month0);
                                  }}
                                  className={`relative flex h-7 flex-col items-center justify-center rounded-lg text-[10.5px] font-medium tabular-nums transition ${
                                    !cell.inMonth
                                      ? "text-[#CBC6BC]"
                                      : isToday
                                        ? "bg-[#DC5F30] font-bold text-white"
                                        : hasShip
                                          ? "bg-[#161514] font-bold text-white"
                                          : hasDelay
                                            ? "bg-[#FBF1F0] font-bold text-[#9E4742]"
                                            : evs.length > 0
                                              ? "border border-[#E6E2D8] bg-white/80 font-semibold text-[#161514]"
                                              : "text-[#3D3A36] hover:bg-white/60"
                                  }`}
                                >
                                  <span>{cell.day}</span>
                                  {evs.length > 0 && !isToday && !hasShip && (
                                    <span
                                      className={`h-1 w-1 rounded-full ${
                                        hasDelay ? "bg-[#B83A34]" : "bg-[#8C8880]"
                                      }`}
                                    />
                                  )}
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

            {/* ALL 365 DAYS FULL-YEAR OVERVIEW */}
            {zoomLevel === 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 12 }, (_, m0) => {
                  const weeks = buildMonthWeeks(viewYear, m0);
                  const monthPrefix = `${viewYear}-${pad2(m0 + 1)}`;
                  const monthShips = filteredEvents.filter(
                    (e) => e.kind === "ship" && e.date.startsWith(monthPrefix)
                  ).length;

                  return (
                    <div key={m0} className="wt-card p-3 transition hover:border-[#DC5F30]/40">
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
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#E6E2D8] bg-white/75 px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                          <Flag className="h-2.5 w-2.5 text-[#DC5F30]" />
                          {monthShips}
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
                              if (!cell.inMonth) return <div key={cell.iso} className="h-5" />;
                              const evs = eventsByDate.get(cell.iso) || [];
                              const isToday = cell.iso === todayIso;
                              const hasShip = evs.some((x) => x.kind === "ship");
                              const hasDelay = evs.some((x) => x.kind === "delay");

                              return (
                                <button
                                  key={cell.iso}
                                  type="button"
                                  onClick={() => setSelectedDateIso(cell.iso)}
                                  onDoubleClick={() => {
                                    setViewMonth0(m0);
                                    setZoomLevel(2);
                                  }}
                                  title={
                                    evs.length > 0
                                      ? `${cell.iso}: ${evs.map((e) => e.label).join(" · ")}`
                                      : cell.iso
                                  }
                                  className={`flex h-5 items-center justify-center rounded text-[9.5px] font-medium tabular-nums transition ${
                                    isToday
                                      ? "bg-[#DC5F30] font-bold text-white"
                                      : hasShip
                                        ? "bg-[#161514] font-bold text-white"
                                        : hasDelay
                                          ? "bg-[#FBF1F0] font-bold text-[#9E4742]"
                                          : evs.length > 0
                                            ? "border border-[#D8D3C8] bg-white/80 font-semibold text-[#161514]"
                                            : "text-[#5B5852] hover:bg-white/60"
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

            {/* Minimal Key */}
            <div className="mt-3 flex flex-wrap items-center gap-4 px-1 text-[11px] text-[#7A766E]">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-[#161514] text-white">
                  <Flag className="h-2.5 w-2.5" />
                </span>
                Shipment Handover
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded border border-[#E8C5C2] bg-[#FBF1F0] text-[#9E4742]">
                  <AlertTriangle className="h-2.5 w-2.5" />
                </span>
                Overdue Checkpoint
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded border border-[#E6E2D8] bg-white text-[#2B2926]">
                  <FlaskConical className="h-2.5 w-2.5" />
                </span>
                Key Milestone / Approval
              </span>
            </div>
          </div>

          {/* RIGHT SIDE INSPECTOR */}
          <div className="space-y-4 xl:col-span-3">
            <div className="wt-card space-y-3 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                    Selected Date
                  </div>
                  <h3 className="text-sm font-bold text-[#161514]">{selectedDateIso || todayIso}</h3>
                </div>
                <span className="rounded-full border border-[#E6E2D8] bg-white/75 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#5B5852]">
                  {selectedDayEvents.length} item{selectedDayEvents.length === 1 ? "" : "s"}
                </span>
              </div>

              {selectedDayEvents.length > 0 ? (
                <div className="space-y-2">
                  {selectedDayEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-2xl border border-[#E6E2D8] bg-white/75 p-3 text-xs space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-bold text-[#161514]">
                            <EventIcon
                              kind={ev.kind}
                              className={`h-3.5 w-3.5 shrink-0 ${
                                ev.kind === "delay"
                                  ? "text-[#9E4742]"
                                  : ev.kind === "ship"
                                    ? "text-[#DC5F30]"
                                    : "text-[#5B5852]"
                              }`}
                            />
                            <span className="truncate">{ev.label}</span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[#7A756D]">
                            PO {ev.po_number} · {ev.order.total_pieces.toLocaleString()} pcs
                            {ev.order.total_value > 0
                              ? ` · ${formatMoney(ev.order.total_value, ev.order.currency)}`
                              : ""}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {ev.style_id && (
                          <button
                            type="button"
                            onClick={() => onOpenStyle(ev.style_id!)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#161514] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#DC5F30]"
                          >
                            <Layers className="h-3 w-3" />
                            Style
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenBuyer(ev.buyer_name, ev.po_id)}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#161514] hover:border-[#DC5F30]"
                        >
                          Buyer PO
                        </button>
                        {ev.kind === "ship" && (
                          <button
                            type="button"
                            onClick={() => onOpenGlobe(ev.po_id, ev.buyer_name)}
                            title="Trace sea route on 3D Globe"
                            className="rounded-xl border border-[#E6E2D8] bg-white p-1.5 text-[#DC5F30] hover:border-[#DC5F30]"
                          >
                            <Compass className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[#DFDCD4] p-4 text-center text-xs text-[#8C8880]">
                  No deadlines on this date.
                </div>
              )}

              {/* Upcoming Deadlines List */}
              {upcomingDeadlines.length > 0 && (
                <div className="border-t border-[#ECEAE4] pt-3">
                  <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                    Next Upcoming Deadlines
                  </div>
                  <div className="max-h-[240px] space-y-1.5 overflow-y-auto">
                    {upcomingDeadlines.map((ev) => (
                      <button
                        key={`up-${ev.id}`}
                        type="button"
                        onClick={() => setSelectedDateIso(ev.date)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#ECEAE4] bg-white/65 px-2.5 py-1.5 text-left text-[11px] transition hover:bg-white"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 truncate font-medium text-[#161514]">
                          <EventIcon kind={ev.kind} className="h-3 w-3 shrink-0 text-[#DC5F30]" />
                          <span className="truncate">{ev.label}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[#7A756D]">
                          {ev.date.slice(5)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
