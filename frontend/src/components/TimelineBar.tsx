"use client";

import React, { useState } from "react";
import { CalendarClock, Check, Lock } from "lucide-react";
import type { TimelineStepMini } from "@/lib/types";

interface Props {
  steps: TimelineStepMini[];
  compact?: boolean;
  planningComplete?: boolean;
  onSelectStep?: (stepId: number) => void;
}

const SHORT_STEP_TAG: Record<string, string> = {
  po_received: "Intake",
  sales_confirmation: "Sales Conf",
  fit_sample: "Fit",
  strike_off: "Strike Off",
  lab_dip: "Lab Dip",
  trims_labels: "Trims",
  embroidery_approval: "Embroid",
  washing_approval: "Wash",
  yarn_buy: "Yarn",
  knitting_complete: "Knit",
  dyeing_complete: "Dyeing",
  fabric_inhouse: "Fabric",
  pp_sample: "PP",
  photo_sample: "Photo",
  ship_sample: "Ship",
  testing_sample: "Test",
  nominated_lab_docs: "Lab Docs",
};

function fmtDateShort(iso: string | null | undefined): string {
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

function getOverdueDetail(st: TimelineStepMini): string {
  const isDone = st.status === "approved";
  if (isDone && st.target_date && st.completed_at) {
    const dueMs = new Date(st.target_date.slice(0, 10) + "T23:59:59Z").getTime();
    const doneMs = new Date(
      /(?:Z|[+-]\d{2}:?\d{2})$/.test(st.completed_at) ? st.completed_at : `${st.completed_at}Z`
    ).getTime();
    const diffH = (doneMs - dueMs) / 3600000;
    if (diffH > 1) {
      if (diffH >= 24) {
        const d = Math.round(diffH / 24);
        return `Completed ${d} ${d === 1 ? "day" : "days"} past planned date`;
      }
      const h = Math.max(1, Math.round(diffH));
      return `Completed ${h} ${h === 1 ? "hour" : "hours"} past planned date`;
    }
  }
  const lag = st.lag_hours ?? 0;
  if (lag > 0) {
    if (lag >= 24) {
      const d = Math.round(lag / 24);
      return `${d} ${d === 1 ? "day" : "days"} past planned date`;
    }
    const h = Math.max(1, Math.round(lag));
    return `${h} ${h === 1 ? "hour" : "hours"} past planned date`;
  }
  if (st.status === "rejected") {
    return st.timing_label || "Buyer rejected — revision needed";
  }
  return st.timing_label;
}

export default function TimelineBar({
  steps,
  compact = false,
  planningComplete = true,
  onSelectStep,
}: Props) {
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  if (!steps.length) return null;

  const activeIndices = steps.map((s, idx) => (s.is_current ? idx : -1)).filter((i) => i >= 0);
  const completedCount = steps.filter((s) => s.status === "approved" || s.status === "not_applicable").length;
  const lastDoneOrActive = Math.max(
    activeIndices.length ? Math.max(...activeIndices) : 0,
    steps.every((s) => s.status === "approved" || s.status === "not_applicable") ? steps.length - 1 : 0
  );
  const firstActiveIdx = activeIndices.length ? activeIndices[0] : lastDoneOrActive;
  const hasLate = steps.some((s) => s.color === "red" && s.step_state !== "locked");
  const fillPct = steps.length > 1 ? Math.min(100, (completedCount / Math.max(steps.length - 1, 1)) * 100) : 100;

  if (compact) {
    const activeLabels = steps.filter((s) => s.is_current).map((s) => s.stage_label);
    const hasRedMark = steps.some((s) => s.color === "red" && s.step_state !== "locked");

    return (
      <div className="w-full" onClick={(e) => e.stopPropagation()}>
        <div className={`relative flex items-center justify-between ${hasRedMark ? "pb-2 pt-6" : "py-2"}`}>
          {/* Calm stone base rail */}
          <div
            className="absolute left-1 right-1 h-[3px] -translate-y-1/2 rounded-full bg-[#EEECE6]"
            style={{ top: hasRedMark ? "calc(100% - 14px)" : "50%" }}
          />
          {/* Muted sage progress rail */}
          <div
            className={`absolute left-1 h-[3px] -translate-y-1/2 rounded-full transition-all ${
              !planningComplete
                ? "bg-[#D9A78C]"
                : hasLate
                ? "bg-[#CFA28D]"
                : "bg-[#88AE95]"
            }`}
            style={{
              top: hasRedMark ? "calc(100% - 14px)" : "50%",
              width: `calc(${fillPct}% - 4px)`,
            }}
          />

          {steps.map((st, idx) => {
            const done = st.status === "approved" || st.status === "not_applicable";
            const late = st.color === "red" && st.step_state !== "locked";
            const waiting = (st.color === "amber" || st.color === "orange") && st.step_state !== "locked";
            const curr = st.is_current;
            const isHovered = hoveredId === st.id;
            const shortTag = SHORT_STEP_TAG[st.stage_key] || st.stage_label.split(" ").slice(0, 2).join(" ");
            const tipAlign =
              idx <= 1
                ? "left-0"
                : idx >= steps.length - 2
                ? "right-0"
                : "left-1/2 -translate-x-1/2";

            return (
              <div
                key={st.id}
                onMouseEnter={() => setHoveredId(st.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === st.id ? null : prev))}
                className={`relative flex items-center justify-center ${isHovered ? "z-50" : "z-10"}`}
              >
                {/* Tiny micro-label ONLY above red/late marks (dims softly behind active neighbor tooltip!) */}
                {late && (
                  <span
                    className={`pointer-events-none absolute -top-[21px] left-1/2 z-0 -translate-x-1/2 whitespace-nowrap rounded bg-[#FBF1F0] px-1 py-0.5 text-[8.5px] font-semibold leading-none text-[#9E4742] ring-1 ring-[#E8C8C5] transition-opacity ${
                      hoveredId !== null && hoveredId !== st.id ? "opacity-35" : "opacity-100"
                    }`}
                  >
                    {shortTag}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => onSelectStep?.(st.id)}
                  aria-label={`Step ${st.step_no}: ${st.stage_label}`}
                  className="flex h-5 w-5 items-center justify-center rounded-full focus:outline-none"
                >
                  {curr ? (
                    <span
                      className={`flex h-3.5 w-3.5 items-center justify-center rounded-full ring-4 transition-transform ${
                        isHovered ? "scale-125" : ""
                      } ${
                        late
                          ? "bg-[#B55B56] ring-[#B55B56]/16"
                          : waiting
                          ? "bg-[#C28D47] ring-[#C28D47]/16"
                          : "bg-[#D4673A] ring-[#D4673A]/16"
                      }`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    </span>
                  ) : done ? (
                    <span
                      className={`h-2.5 w-2.5 rounded-full ring-2 ring-white transition-transform ${
                        isHovered ? "scale-125" : ""
                      } ${late ? "bg-[#B55B56]" : "bg-[#6E997E]"}`}
                    />
                  ) : (
                    <span
                      className={`h-2.5 w-2.5 rounded-full border border-[#DCD8CE] bg-white transition-transform ${
                        isHovered ? "scale-125 border-[#D4673A]" : ""
                      }`}
                    />
                  )}
                </button>

                {/* Instant Frosted-Glass Hover Tooltip Card (elevated stacking layer z-50) */}
                {isHovered && (
                  <div
                    className={`pointer-events-none absolute bottom-full mb-2.5 z-50 w-60 rounded-2xl border border-white/90 bg-white/95 p-3 text-left shadow-[0_14px_36px_rgba(22,21,20,0.16)] ring-1 ring-[#E2DDD3] backdrop-blur-xl ${tipAlign}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
                        Step {st.step_no}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[9.5px] font-semibold ${
                          late
                            ? "bg-[#FBF1F0] text-[#9E4742]"
                            : done
                            ? "bg-[#EDF3EE] text-[#3F6951]"
                            : waiting
                            ? "bg-[#FBF6EC] text-[#8E642A]"
                            : curr
                            ? "bg-[#FFF4EE] text-[#C25427]"
                            : "bg-[#F4F2EC] text-[#64615B]"
                        }`}
                      >
                        {late
                          ? done
                            ? "Completed Late"
                            : st.status === "rejected"
                            ? "Rejected"
                            : "Overdue"
                          : done
                          ? "Completed"
                          : waiting
                          ? "Waiting"
                          : curr
                          ? "Active"
                          : "Upcoming"}
                      </span>
                    </div>

                    <div className="mt-1 text-xs font-semibold text-[#161514]">{st.stage_label}</div>

                    <div className="mt-1.5 space-y-1 border-t border-[#F1EFEA] pt-1.5 text-[11px]">
                      <div className="flex items-center justify-between text-[#64615B]">
                        <span>Planned date:</span>
                        <strong className="font-semibold text-[#161514] tabular-nums">
                          {fmtDateShort(st.target_date)}
                        </strong>
                      </div>
                      {late ? (
                        <div className="rounded-lg bg-[#FBF1F0] px-2 py-1 text-[10.5px] font-semibold text-[#9E4742]">
                          {getOverdueDetail(st)}
                        </div>
                      ) : (
                        <div className={done ? "font-medium text-[#3F6951]" : "text-[#64615B]"}>
                          {st.timing_label}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-0.5 flex items-center justify-between text-[11px] text-[#8C8880]">
          <span className="truncate font-medium text-[#161514]">
            {!planningComplete && activeLabels.length === 0
              ? "Next: Setup Planned Dates"
              : activeLabels.length > 1
              ? `${activeLabels[0]} + ${activeLabels.length - 1} parallel`
              : `Step ${firstActiveIdx}: ${steps[firstActiveIdx]?.stage_label}`}
          </span>
          <span className="shrink-0 pl-2 font-medium tabular-nums text-[#64615B]">
            {completedCount}/{steps.length}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full overflow-x-auto pb-2 pt-1">
      <div className="relative flex min-w-[780px] items-start justify-between">
        <div className="pointer-events-none absolute left-6 right-6 top-[16px] h-[2px] rounded-full bg-[#EAE7DF]" />
        <div
          className={`pointer-events-none absolute left-6 top-[16px] h-[2px] rounded-full transition-all ${
            !planningComplete
              ? "bg-[#D8B49E]"
              : hasLate
              ? "bg-[#CFA794]"
              : "bg-[#8EB39A]"
          }`}
          style={{ width: `calc(${fillPct}% - 24px)` }}
        />

        {steps.map((st) => {
          const done = st.status === "approved" || st.status === "not_applicable";
          const late = st.color === "red" && st.step_state !== "locked";
          const waiting = (st.color === "amber" || st.color === "orange") && st.step_state !== "locked";
          const curr = st.is_current;
          const locked = st.step_state === "locked";
          const needsDatePlan = locked && !planningComplete && st.step_no > 0;

          return (
            <button
              key={st.id}
              type="button"
              onClick={() => onSelectStep?.(st.id)}
              title={`Step ${st.step_no}: ${st.stage_label} · Planned: ${fmtDateShort(st.target_date)} · ${late ? getOverdueDetail(st) : st.timing_label}`}
              className="group relative z-10 flex flex-1 flex-col items-center px-1 text-center focus:outline-none"
            >
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-full border text-[11px] font-semibold transition ${
                  done && !late
                    ? "border-[#B4CEBC] bg-[#EDF4EF] text-[#3F6951]"
                    : done && late
                    ? "border-[#D6A5A2] bg-[#FBF0EF] text-[#9E4742]"
                    : curr && late
                    ? "border-[#D6A5A2] bg-[#FBF0EF] text-[#9E4742] ring-4 ring-[#B55B56]/10"
                    : curr && waiting
                    ? "border-[#DFC293] bg-[#FBF6EC] text-[#8E642A] ring-4 ring-[#C28D47]/10"
                    : curr
                    ? "border-[#DF9170] bg-[#FFF4EE] text-[#C85426] ring-4 ring-[#DC5F30]/12"
                    : needsDatePlan
                    ? "border-[#E8D5C7] bg-[#FCF9F6] text-[#B07A5B]"
                    : "border-[#E4E1D9] bg-white text-[#9F9B93] group-hover:border-[#CFCAC0]"
                }`}
              >
                {done ? (
                  <Check className="h-3.5 w-3.5 stroke-[2.4]" />
                ) : needsDatePlan ? (
                  <CalendarClock className="h-3.5 w-3.5" />
                ) : locked ? (
                  <Lock className="h-3 w-3" />
                ) : (
                  st.step_no
                )}
              </div>

              <span
                className={`mt-2 line-clamp-2 max-w-[90px] text-[11px] leading-snug ${
                  curr ? "font-semibold text-[#161514]" : done ? "font-medium text-[#474540]" : "text-[#9A968E]"
                }`}
              >
                {st.stage_label}
              </span>

              <span
                className={`mt-0.5 text-[10px] ${
                  late
                    ? "font-semibold text-[#9E4742]"
                    : waiting
                    ? "font-medium text-[#8E642A]"
                    : done
                    ? "text-[#4D755E]"
                    : curr
                    ? "font-semibold text-[#C85426]"
                    : needsDatePlan
                    ? "text-[#B07A5B]"
                    : "text-[#ABA79F]"
                }`}
              >
                {curr
                  ? st.timing_label
                  : done
                  ? st.timing_label
                  : needsDatePlan
                  ? "Set date"
                  : st.target_date
                  ? "Scheduled"
                  : "Locked"}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
