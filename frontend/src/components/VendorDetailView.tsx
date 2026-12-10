"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Award,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import type { VendorDetailData } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";

interface Props {
  vendorId: number;
  backLabel?: string;
  onBack: () => void;
  onOpenStyle: (styleId: number) => void;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "Date TBD";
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

function cleanPhoneForWa(phone: string): string {
  return (phone || "").replace(/[^\d]/g, "");
}

export default function VendorDetailView({
  vendorId,
  backLabel = "Back to Vendors",
  onBack,
  onOpenStyle,
}: Props) {
  const [data, setData] = useState<VendorDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [jobFilter, setJobFilter] = useState<"all" | "overdue" | "on_time">("all");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api
      .getVendorDetail(vendorId)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((e) => {
        if (active) setError(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [vendorId]);

  const filteredActiveJobs = useMemo(() => {
    if (!data) return [];
    if (jobFilter === "overdue") return data.active_jobs.filter((j) => j.is_overdue);
    if (jobFilter === "on_time") return data.active_jobs.filter((j) => !j.is_overdue);
    return data.active_jobs;
  }, [data, jobFilter]);

  if (loading) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-[#161514] shadow-xs transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </button>
        <div className="wt-card p-12 text-center text-sm text-[#8C8880]">
          Loading vendor record and milestone history...
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-[#161514] shadow-xs transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </button>
        <div className="rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0] p-6 text-sm text-[#9E4742]">
          {error || "Could not load vendor record."}
        </div>
      </div>
    );
  }

  const { vendor, record, active_jobs, completed_history } = data;
  const waDigits = cleanPhoneForWa(vendor.whatsapp_number || vendor.phone);

  const impressionBadge =
    record.impression_tone === "good"
      ? {
          cls: "wt-status-active",
          icon: <ShieldCheck className="h-3.5 w-3.5 text-[#1F7A49]" />,
        }
      : record.impression_tone === "warn"
      ? {
          cls: "border border-[#F2D3B1] bg-[#FFF7EC]/90 text-[#A85A17]",
          icon: <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" />,
        }
      : {
          cls: "border border-[#E7C3C0] bg-[#FBF1F0]/90 text-[#9E4742]",
          icon: <ShieldAlert className="h-3.5 w-3.5 text-[#B55B56]" />,
        };

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white/85 px-3.5 py-1.5 text-xs font-semibold text-[#161514] shadow-xs backdrop-blur-md transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {backLabel}
          </button>
          <span className="text-xs text-[#C5C1B8]">/</span>
          <span className="text-xs font-medium text-[#8C8880]">Vendor Record · {vendor.name}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`tel:${vendor.phone}`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white/85 px-3.5 py-2 text-xs font-semibold text-[#161514] backdrop-blur-md transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
          >
            <Phone className="h-3.5 w-3.5 text-[#DC5F30]" />
            Call {vendor.contact_person || "Desk"}
          </a>
          {waDigits && (
            <a
              href={`https://wa.me/${waDigits}?text=${encodeURIComponent(
                `Hello ${vendor.contact_person || vendor.name}, following up from Wiintrack Exports regarding active merchandising jobs.`
              )}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CFE4D6] bg-[#EDF5F0] px-3.5 py-2 text-xs font-semibold text-[#235E3D] transition hover:bg-[#E1EFE6]"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              WhatsApp
            </a>
          )}
          <a
            href={vendor.google_maps_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-4 py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.28)] transition hover:brightness-105"
          >
            <Navigation className="h-3.5 w-3.5" />
            Navigate ({vendor.distance_km} km)
          </a>
        </div>
      </div>

      {/* Hero Vendor Profile Header */}
      <section className="wt-hero-glass p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFF3EC] px-3 py-1 text-[11px] font-semibold text-[#D45628]">
                <Building2 className="h-3 w-3" />
                {vendor.category}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${impressionBadge.cls}`}
              >
                {impressionBadge.icon}
                {record.impression_label}
              </span>
            </div>

            <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">
              {vendor.name}
            </h1>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#5B5852]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-[#DC5F30]" />
                {vendor.address}, {vendor.city} ({vendor.distance_km} km from factory)
              </span>
              <span>
                Contact: <strong className="font-semibold text-[#161514]">{vendor.contact_person || "Processing Desk"}</strong>
              </span>
              <span className="tabular-nums">{vendor.phone}</span>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Clock className="h-3.5 w-3.5 text-[#DC5F30]" />
                Avg turnaround: <strong className="font-semibold text-[#161514]">{vendor.avg_turnaround_days} days</strong>
              </span>
            </div>

            {vendor.notes && (
              <p className="max-w-3xl rounded-xl border border-white/80 bg-white/60 px-3.5 py-2 text-xs text-[#5B5852]">
                {vendor.notes}
              </p>
            )}
          </div>

          {/* Right Reliability Gauge Badge */}
          <div className="wt-glass-subcard flex shrink-0 flex-col items-center justify-center rounded-2xl px-6 py-4 text-center">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">
              Historical On-Time Rate
            </div>
            <div
              className={`mt-1 text-[34px] font-bold leading-none tracking-[-0.03em] tabular-nums ${
                record.on_time_rate_pct >= 85
                  ? "text-[#2A6F49]"
                  : record.on_time_rate_pct >= 72
                  ? "text-[#C25427]"
                  : "text-[#9E4742]"
              }`}
            >
              {record.on_time_rate_pct}%
            </div>
            <div className="mt-1.5 text-[11px] font-medium text-[#64615B] tabular-nums">
              {record.completed_on_time} of {record.completed_milestones_total} milestones on time
            </div>
          </div>
        </div>
      </section>

      {/* 4 Track-Record KPI Hero Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="wt-hero-glass p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#64615B]">
            <span>Active Jobs Holding</span>
            <Clock className="h-4 w-4 text-[#DC5F30]" />
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none text-[#161514] tabular-nums">
            {record.active_total}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
            <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[#3F6951] tabular-nums">
              {record.active_on_time} on time
            </span>
            {record.active_overdue > 0 ? (
              <span className="rounded-full bg-[#FBF1F0] px-2.5 py-0.5 text-[#9E4742] tabular-nums">
                {record.active_overdue} past due
              </span>
            ) : (
              <span className="rounded-full bg-[#F6F5F2] px-2.5 py-0.5 text-[#64615B]">0 past due</span>
            )}
          </div>
        </div>

        <div className="wt-hero-glass p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#64615B]">
            <span>Milestones Completed</span>
            <Award className="h-4 w-4 text-[#4B755D]" />
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none text-[#161514] tabular-nums">
            {record.completed_milestones_total}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
            <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[#3F6951] tabular-nums">
              {record.completed_on_time} on time
            </span>
            <span className="rounded-full bg-[#FFF4EE] px-2.5 py-0.5 text-[#C25427] tabular-nums">
              {record.completed_late} delayed
            </span>
          </div>
        </div>

        <div className="wt-hero-glass p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#64615B]">
            <span>Past Orders Handled</span>
            <TrendingUp className="h-4 w-4 text-[#DC5F30]" />
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none text-[#161514] tabular-nums">
            {vendor.past_orders_count}
          </div>
          <div className="mt-3 text-[11px] text-[#8C8880]">
            Avg delivery: <strong className="font-semibold text-[#161514]">{vendor.avg_turnaround_days} days</strong> · {vendor.distance_km} km away
          </div>
        </div>

        <div className="wt-hero-glass p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#64615B]">
            <span>Buyers Served</span>
            <CheckCircle2 className="h-4 w-4 text-[#4B755D]" />
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none text-[#161514] tabular-nums">
            {record.buyers_served.length}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-1">
            {record.buyers_served.length > 0 ? (
              record.buyers_served.slice(0, 3).map((b) => (
                <span
                  key={b}
                  className="max-w-full truncate rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-[#4A4742] ring-1 ring-[#ECEAE4]"
                >
                  {b}
                </span>
              ))
            ) : (
              <span className="text-[11px] text-[#8C8880]">Ready for assignment</span>
            )}
          </div>
        </div>
      </div>

      {/* Active Styles & POs Currently With This Vendor */}
      <section className="wt-calm-card p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-[#161514]">
              Active Styles &amp; POs With {vendor.name}
            </h2>
            <p className="mt-0.5 text-xs text-[#8C8880]">
              Live merchandising steps currently running or scheduled at this unit — click any style to open its full timeline
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-[#ECEAE4] bg-white p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setJobFilter("all")}
              className={`rounded-lg px-3 py-1 transition ${
                jobFilter === "all"
                  ? "bg-gradient-to-b from-[#EC7340] to-[#CE5224] font-semibold text-white"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              All ({active_jobs.length})
            </button>
            <button
              type="button"
              onClick={() => setJobFilter("overdue")}
              className={`rounded-lg px-3 py-1 transition ${
                jobFilter === "overdue"
                  ? "bg-[#B35752] font-semibold text-white"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              Past Due ({record.active_overdue})
            </button>
            <button
              type="button"
              onClick={() => setJobFilter("on_time")}
              className={`rounded-lg px-3 py-1 transition ${
                jobFilter === "on_time"
                  ? "bg-[#567E66] font-semibold text-white"
                  : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              On Time ({record.active_on_time})
            </button>
          </div>
        </div>

        {filteredActiveJobs.length === 0 ? (
          <div className="rounded-2xl border border-[#EFECE4] bg-[#FAF9F6] p-8 text-center text-xs text-[#8C8880]">
            {active_jobs.length === 0
              ? "No active styles are currently assigned to this vendor within your scope."
              : "No active jobs match this status filter."}
          </div>
        ) : (
          <div className="divide-y divide-[#F2F0EB] overflow-hidden rounded-2xl border border-[#ECEAE4] bg-white">
            {filteredActiveJobs.map((job) => (
              <button
                key={job.checkpoint_id}
                type="button"
                onClick={() => onOpenStyle(job.style_id)}
                className="group flex w-full flex-col gap-3 px-4 py-3.5 text-left transition hover:bg-[#FAF9F6] lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3.5">
                  <div className="wt-garment-frame flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl p-1">
                    {job.thumbnail_url ? (
                      <img
                        src={mediaUrl(job.thumbnail_url)}
                        alt={job.style_name}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <span className="text-[10px] font-bold text-[#DC5F30]">
                        {job.style_code.slice(0, 2)}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-bold uppercase tracking-wider text-[#DC5F30]">
                        {job.buyer_name}
                      </span>
                      <span className="text-[#D4D0C8]">·</span>
                      <span className="font-medium text-[#8C8880]">PO {job.po_number}</span>
                      <span className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-semibold text-[#4A4742]">
                        {job.stage_label}
                      </span>
                      {job.dc_number && (
                        <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                          DC / AWB: {job.dc_number}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-sm font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                      {job.style_name}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[11px] text-[#8C8880]">
                      <span>
                        Merchandiser: <strong className="font-medium text-[#4A4742]">{job.merchandiser_name}</strong>
                      </span>
                      <span>· Target: {formatDateShort(job.target_date)}</span>
                      {job.remarks && <span className="truncate">· {job.remarks}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${
                      job.is_overdue
                        ? "bg-[#FBF1F0] text-[#9E4742]"
                        : job.status === "waiting_external"
                        ? "bg-[#FBF6EC] text-[#8E642A]"
                        : "bg-[#EDF3EE] text-[#3F6951]"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        job.is_overdue
                          ? "bg-[#B55B56]"
                          : job.status === "waiting_external"
                          ? "bg-[#C28D47]"
                          : "bg-[#6E997E]"
                      }`}
                    />
                    {job.timing_label}
                  </span>
                  <ArrowUpRight className="h-4 w-4 text-[#B4B0A8] transition group-hover:text-[#DC5F30]" />
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Bottom 2-Column Record: Completed Milestones History + Past Orders Archive */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="wt-calm-card p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#161514]">
                Completed Milestones Track Record
              </h2>
              <p className="mt-0.5 text-xs text-[#8C8880]">
                Verified completed steps with planned vs actual completion timing
              </p>
            </div>
            <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#3F6951] tabular-nums">
              {completed_history.length} logged
            </span>
          </div>

          {completed_history.length === 0 ? (
            <div className="rounded-2xl border border-[#EFECE4] bg-[#FAF9F6] p-6 text-center text-xs text-[#8C8880]">
              No completed live milestones logged yet for this vendor — reliability is currently tracked from {vendor.past_orders_count} archived past orders.
            </div>
          ) : (
            <div className="space-y-2.5">
              {completed_history.map((item) => (
                <div
                  key={item.checkpoint_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EFECE4] bg-white px-4 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-bold uppercase tracking-wider text-[#DC5F30]">
                        {item.buyer_name}
                      </span>
                      <span className="text-[#D4D0C8]">·</span>
                      <span className="text-[#8C8880]">PO {item.po_number}</span>
                      <span className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-semibold text-[#4A4742]">
                        {item.stage_label}
                      </span>
                    </div>
                    {item.can_open_style && item.style_id ? (
                      <button
                        type="button"
                        onClick={() => onOpenStyle(item.style_id!)}
                        className="mt-0.5 block truncate text-left font-semibold text-[#161514] hover:text-[#DC5F30]"
                      >
                        {item.style_name}
                      </button>
                    ) : (
                      <div className="mt-0.5 truncate font-semibold text-[#161514]">{item.style_name}</div>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-[#8C8880]">
                      <span>Planned: {formatDateShort(item.target_date)}</span>
                      <span>Done: {formatDateShort(item.completed_at)}</span>
                      {item.photo_count > 0 && (
                        <span className="inline-flex items-center gap-1 text-[#4A4742]">
                          <Camera className="h-3 w-3 text-[#DC5F30]" />
                          {item.photo_count} proof{item.photo_count === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      item.was_late
                        ? "bg-[#FBF1F0] text-[#9E4742]"
                        : "bg-[#EDF3EE] text-[#3F6951]"
                    }`}
                  >
                    {item.timing_label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="wt-calm-card p-6 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#161514]">
                Past Order Archive
              </h2>
              <p className="mt-0.5 text-xs text-[#8C8880]">
                {vendor.past_orders_count} prior orders completed with Wiintrack Exports
              </p>
            </div>
          </div>

          {vendor.past_orders.length === 0 ? (
            <div className="rounded-2xl border border-[#EFECE4] bg-[#FAF9F6] p-6 text-center text-xs text-[#8C8880]">
              No archived order highlights listed.
            </div>
          ) : (
            <div className="space-y-2.5">
              {vendor.past_orders.map((po, idx) => {
                const poNum = po.po_number || po.po || "";
                const styleLabel = po.style_name || po.style || "Archived Style";
                return (
                  <div
                    key={`${poNum}-${idx}`}
                    className="rounded-2xl border border-[#EFECE4] bg-white px-4 py-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold uppercase tracking-wider text-[#DC5F30]">
                        {po.buyer || "Export Buyer"}
                      </span>
                      <span className="text-[11px] font-medium text-[#8C8880] tabular-nums">
                        {formatDateShort(po.date || null)}
                      </span>
                    </div>
                    <div className="mt-0.5 font-semibold text-[#161514]">{styleLabel}</div>
                    {poNum && <div className="mt-0.5 text-[11px] text-[#8C8880]">PO {poNum}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
