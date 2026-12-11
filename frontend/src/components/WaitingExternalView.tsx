"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Mail,
  MessageCircle,
  PackageSearch,
  RefreshCw,
  Search,
  Truck,
} from "lucide-react";
import type { CourierDispatchMatch, WaitingExternalItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";

interface Props {
  onOpenStyle: (styleId: number) => void;
  compact?: boolean;
}

export default function WaitingExternalView({ onOpenStyle, compact = false }: Props) {
  const [items, setItems] = useState<WaitingExternalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  // Built-in Courier Consignment AWB Quick-Tracker
  const [awbQuery, setAwbQuery] = useState("");
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [directTrack, setDirectTrack] = useState<{ awb: string; carrier: string; tracking_url: string } | null>(null);
  const [trackMatches, setTrackMatches] = useState<CourierDispatchMatch[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWaitingExternal();
      setItems(res.items || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCopyDraft = async (item: WaitingExternalItem) => {
    try {
      await navigator.clipboard.writeText(item.whatsapp_draft);
      setCopiedId(item.checkpoint_id);
      setTimeout(() => setCopiedId(null), 2200);
    } catch {
      // ignore
    }
  };

  const runAwbTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!awbQuery.trim()) return;
    setTrackingLoading(true);
    try {
      const res = await api.trackCourier(awbQuery.trim());
      setDirectTrack(res.direct_lookup);
      setTrackMatches(res.matched_dispatches || []);
    } finally {
      setTrackingLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">
              Waiting on Buyer & Testing Lab
            </h1>
            <p className="mt-0.5 text-xs text-[#8C8880]">
              Samples dispatched & aging on external buyer/lab review — track AWBs and send 1-click follow-up drafts.
            </p>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 text-xs font-semibold text-[#161514] hover:bg-[#FAF8F4]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      )}

      {/* Courier Consignment / AWB Quick-Tracker */}
      <div className="wt-card p-4">
        <form onSubmit={runAwbTrack} className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-[#161514]">
            <Truck className="h-4 w-4 text-[#DC5F30]" />
            Track Courier AWB
          </div>
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9A958C]" />
            <input
              type="text"
              value={awbQuery}
              onChange={(e) => setAwbQuery(e.target.value)}
              placeholder="Enter AWB (e.g. DHL-9921, FedEx, Blue Dart) or buyer name…"
              className="w-full rounded-xl border border-[#E5E0D6] bg-white py-2 pl-9 pr-3 text-xs focus:border-[#DC5F30] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={trackingLoading || !awbQuery.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#DC5F30] disabled:opacity-40"
          >
            <PackageSearch className="h-3.5 w-3.5" />
            {trackingLoading ? "Searching…" : "Track Parcel"}
          </button>
        </form>

        {(directTrack || trackMatches.length > 0) && (
          <div className="mt-3 space-y-2 border-t border-[#EFECE4] pt-3 text-xs">
            {directTrack?.tracking_url && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#EEF4FA] px-3.5 py-2.5">
                <div>
                  <span className="font-bold text-[#1E5AA8]">{directTrack.carrier}</span>{" "}
                  <span className="font-mono text-[#161514]">{directTrack.awb}</span>
                </div>
                <a
                  href={directTrack.tracking_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1E5AA8] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#174A8C]"
                >
                  Open Live Carrier Tracking
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
            {trackMatches.map((m) => (
              <div
                key={m.checkpoint_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE5DB] bg-white px-3.5 py-2.5"
              >
                <div>
                  <button
                    type="button"
                    onClick={() => onOpenStyle(m.style_id)}
                    className="font-bold text-[#161514] hover:text-[#DC5F30]"
                  >
                    {m.buyer_name} · {m.style_name}
                  </button>
                  <div className="text-[11px] text-[#7A756D]">
                    {m.stage_label} · {m.carrier} <span className="font-mono">{m.courier_awb}</span> · {m.days_in_transit_or_wait}d since dispatch · {m.merchandiser_name}
                  </div>
                </div>
                {m.tracking_url && (
                  <a
                    href={m.tracking_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#D4E2F4] bg-[#EEF4FA] px-2.5 py-1 text-[11px] font-semibold text-[#1E5AA8]"
                  >
                    Track
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Aging List */}
      {loading ? (
        <div className="wt-card p-8 text-center text-xs text-[#8C8880]">Loading external buyer & lab approvals…</div>
      ) : items.length === 0 ? (
        <div className="wt-card p-8 text-center">
          <Clock className="mx-auto h-7 w-7 text-[#9A958C]" />
          <div className="mt-2 text-sm font-semibold text-[#161514]">Nothing Aging With Buyers or Labs</div>
          <p className="mt-1 text-xs text-[#7A756D]">
            Whenever a merchandiser marks Fit Sample, Strike-Off, Lab Dips, PP Sample, or Test Sample as Sent, it appears here with aging days & follow-up drafts.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const urgCls =
              item.urgency === "critical"
                ? "bg-[#FBF1F0] text-[#9E4742] border-[#EDCECB]"
                : item.urgency === "high"
                  ? "bg-[#FEF9EC] text-[#B45309] border-[#EFE0B5]"
                  : "bg-[#EDF3EE] text-[#3F6951] border-[#CBE4D5]";
            return (
              <div key={item.checkpoint_id} className="wt-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div
                      onClick={() => onOpenStyle(item.style_id)}
                      className="wt-garment-frame flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-2xl p-1"
                    >
                      {item.thumbnail_url ? (
                        <img src={mediaUrl(item.thumbnail_url)} alt={item.style_name} className="h-full w-full object-contain" />
                      ) : (
                        <Truck className="h-5 w-5 text-[#9A958C]" />
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[#C96442]">
                          {item.buyer_name} · PO {item.po_number}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${urgCls}`}>
                          {item.days_waiting}d waiting on {item.external_party}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenStyle(item.style_id)}
                        className="mt-0.5 text-left text-[15px] font-bold text-[#161514] hover:text-[#DC5F30]"
                      >
                        {item.style_name} — {item.stage_label}
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#7A756D]">
                        <span>Sent: {item.sent_label}</span>
                        <span>Merchandiser: {item.merchandiser_name}</span>
                        {item.shipment_date && <span>Ship: {item.shipment_date}</span>}
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons: Track AWB + 1-Click Follow-Up Drafts */}
                  <div className="flex flex-wrap items-center gap-2">
                    {item.courier_awb && item.tracking_url && (
                      <a
                        href={item.tracking_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl border border-[#D4E2F4] bg-[#EEF4FA] px-3 py-1.5 text-[11.5px] font-semibold text-[#1E5AA8] hover:bg-[#E1ECF9]"
                      >
                        <Truck className="h-3.5 w-3.5" />
                        {item.carrier}: {item.courier_awb}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyDraft(item)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#161514] hover:bg-[#FAF8F4]"
                    >
                      {copiedId === item.checkpoint_id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#2F6B4B]" />
                          Copied Draft
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy Follow-Up
                        </>
                      )}
                    </button>
                    <a
                      href={item.whatsapp_share_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-xl bg-[#258B52] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1E7544]"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      WhatsApp
                    </a>
                    <a
                      href={item.mailto_url}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#DC5F30]"
                    >
                      <Mail className="h-3.5 w-3.5" />
                      Email
                    </a>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
