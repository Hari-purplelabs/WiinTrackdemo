"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  FileUp,
  Layers,
  Mail,
  Package,
  ShieldAlert,
  Ship,
  Sparkles,
  User,
  Wallet,
  Wrench,
} from "lucide-react";
import type { BuyerDossierData, GlobalRouteItem, PurchaseOrderItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatCurrencyBuckets, formatInrCompact, formatMoney } from "@/lib/currency";
import BuyerLogoBadge from "@/components/BuyerLogoBadge";
import EntityNotesPanel from "@/components/EntityNotesPanel";
import ExportGlobe3D from "@/components/ExportGlobe3D";

interface Props {
  buyerName: string;
  initialPoId?: number | null;
  canPin?: boolean;
  currentUserId?: number;
  isOwner?: boolean;
  globalRoutes?: GlobalRouteItem[];
  backLabel?: string;
  onBack: () => void;
  onOpenStyle: (styleId: number) => void;
  onOpenGlobe?: (poId?: number | null, buyerName?: string | null) => void;
  onRefreshParent?: () => void;
}

function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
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

function fmtTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function StatusPill({ status }: { status: string }) {
  if (status === "pending_verification") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F3CEBA] bg-[#FFF4EE]/85 px-2.5 py-1 text-[11px] font-semibold text-[#C25427] backdrop-blur-sm">
        <span className="h-2 w-2 rounded-full bg-[#DC5F30] shadow-[0_0_0_3px_rgba(220,95,48,0.18)]" />
        Needs review
      </span>
    );
  }
  if (status === "cleared_for_mass_prod") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#B8D7C4] bg-[#EAF5EE]/85 px-2.5 py-1 text-[11px] font-semibold text-[#2E5E42] backdrop-blur-sm">
        <span className="h-2 w-2 rounded-full bg-[#3F825C] shadow-[0_0_0_3px_rgba(63,130,92,0.18)]" />
        Handed off
      </span>
    );
  }
  return (
    <span className="wt-status-active inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold">
      <span className="wt-status-active-dot h-2 w-2 rounded-full" />
      Active
    </span>
  );
}

export default function BuyerPoDetailView({
  buyerName,
  initialPoId = null,
  canPin = false,
  currentUserId,
  isOwner = false,
  globalRoutes = [],
  backLabel = "Back to Order Book",
  onBack,
  onOpenStyle,
  onOpenGlobe,
  onRefreshParent,
}: Props) {
  const [dossier, setDossier] = useState<BuyerDossierData | null>(null);
  const [selectedPoId, setSelectedPoId] = useState<number | null>(initialPoId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [linkingPo, setLinkingPo] = useState(false);
  const [linkNotice, setLinkNotice] = useState("");

  const reloadDossier = async () => {
    const res = await api.getBuyerDossier(buyerName);
    setDossier(res);
  };

  const handleLinkCommercialPo = async (poId: number, file: File | null) => {
    if (!file) return;
    setLinkingPo(true);
    setLinkNotice("");
    try {
      const res = await api.linkCommercialPoToTechPack(poId, file);
      setLinkNotice(
        `Linked Commercial PO ${res.po_number} (${res.total_pieces.toLocaleString()} pcs) onto this Tech Pack cleanly.`
      );
      await reloadDossier();
      onRefreshParent?.();
    } catch (e) {
      setLinkNotice(`Link failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
    } finally {
      setLinkingPo(false);
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api
      .getBuyerDossier(buyerName)
      .then((res) => {
        if (!active) return;
        setDossier(res);
        if (initialPoId && res.orders.some((o) => o.id === initialPoId)) {
          setSelectedPoId(initialPoId);
        } else if (res.orders.length > 0) {
          setSelectedPoId(res.orders[0].id);
        }
      })
      .catch((e) => {
        if (!active) return;
        setError(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [buyerName, initialPoId]);

  if (loading) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/80 bg-white/75 px-3.5 py-1.5 text-xs font-semibold text-[#161514] backdrop-blur-md transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </button>
        <div className="wt-card py-20 text-center text-sm text-[#8C8880]">
          Loading buyer dossier &amp; commercial PO terms for {buyerName}...
        </div>
      </div>
    );
  }

  if (error || !dossier) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/80 bg-white/75 px-3.5 py-1.5 text-xs font-semibold text-[#161514] backdrop-blur-md"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </button>
        <div className="rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0]/80 p-5 text-sm text-[#9E4742]">
          {error || `Could not load dossier for ${buyerName}.`}
        </div>
      </div>
    );
  }

  const activePo: PurchaseOrderItem | undefined =
    dossier.orders.find((o) => o.id === selectedPoId) || dossier.orders[0];
  const sum = dossier.summary;
  const stylesPreview = activePo?.styles_preview || [];

  return (
    <div className="space-y-6">
      {/* Top Buyer Executive Header */}
      <section className="wt-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <BuyerLogoBadge buyerName={dossier.buyer_name} size="md" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[#161514] sm:text-[28px]">
                  {dossier.buyer_name}
                </h1>
                <span className="rounded-full border border-[#ECEAE4] bg-white/80 px-2.5 py-0.5 text-[11px] font-semibold text-[#5B5852]">
                  Buyer &amp; PO Dossier
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[#64615B]">
                Confirmed commercial PO terms, buyer compliance clauses, approval cross-checks, shipment splits &amp; active styles.
              </p>
              {sum.active_merchandisers.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-medium text-[#8C8880]">Assigned Merchandisers:</span>
                  {sum.active_merchandisers.map((m) => (
                    <span
                      key={m}
                      className="inline-flex items-center gap-1 rounded-full bg-white/85 px-2.5 py-0.5 font-semibold text-[#2A2825] ring-1 ring-[#E6E2D8]"
                    >
                      <User className="h-2.5 w-2.5 text-[#DC5F30]" />
                      {m}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white/80 px-3.5 py-2 text-xs font-semibold text-[#161514] backdrop-blur-sm transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {backLabel}
          </button>
        </div>

        {/* 4 Buyer-Level KPI Cards */}
        <div className="mt-5 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <div className="wt-gold-glass rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#7A5410]">
              <span>Buyer Order Value</span>
              <span className="wt-gold-icon flex h-7 w-7 items-center justify-center rounded-lg">
                <Wallet className="h-3.5 w-3.5" />
              </span>
            </div>
            <div className="wt-gold-text mt-2 text-2xl font-bold tracking-tight tabular-nums">
              {sum.total_inr > 0 ? formatInrCompact(sum.total_inr) : "PO Pending"}
            </div>
            <div className="mt-1 text-[11px] font-medium text-[#7D6C4A] tabular-nums">
              {sum.total_inr > 0 ? formatCurrencyBuckets(sum.by_currency) : "Standalone Tech Pack / RfQ"}
            </div>
          </div>

          <div className="wt-glass-subcard rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
              <span>Purchase Orders</span>
              <BookOpen className="h-4 w-4 text-[#5B5852]" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-[#161514] tabular-nums">
              {sum.total_pos}
            </div>
            <div className="mt-1 text-[11px] text-[#64615B]">
              {sum.confirmed_pos} order{sum.confirmed_pos === 1 ? "" : "s"}
              {sum.rfq_pos > 0 ? ` · ${sum.rfq_pos} RfQ` : ""}
            </div>
          </div>

          <div className="wt-glass-subcard rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
              <span>Total Styles</span>
              <Layers className="h-4 w-4 text-[#5B5852]" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-[#161514] tabular-nums">
              {sum.total_styles}
            </div>
            <div className="mt-1 text-[11px] text-[#64615B]">
              {sum.total_pieces > 0 ? `${sum.total_pieces.toLocaleString()} total pcs` : "Quantities pending PO"}
            </div>
          </div>

          <div className="wt-glass-subcard rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#64615B]">
              <span>Buyer Compliance Clauses</span>
              <ShieldAlert className="h-4 w-4 text-[#9E4742]" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-[#161514] tabular-nums">
              {sum.total_compliance_clauses}
            </div>
            <div className="mt-1 text-[11px] text-[#64615B]">
              Flagged &amp; confirmed across POs
            </div>
          </div>
        </div>
      </section>

      {/* Brand-Level Pinned Meeting Summaries, Keep-in-Mind Directives & Comments */}
      <EntityNotesPanel
        scopeType="brand"
        scopeKey={dossier.buyer_name}
        scopeLabel={dossier.buyer_name}
        canPin={canPin}
        currentUserId={currentUserId}
        isOwner={isOwner}
      />

      {/* Interactive Buyer Location & Tuticorin -> Buyer Sea Corridor 3D Globe */}
      {globalRoutes.length > 0 && (
        <ExportGlobe3D
          mode="buyer_card"
          routes={globalRoutes}
          initialBuyer={dossier.buyer_name}
          initialPoId={activePo?.id ?? null}
          onExpand={onOpenGlobe}
        />
      )}

      {linkNotice && (
        <div className="rounded-2xl border border-[#C6DBCC] bg-[#EDF3EE] px-4 py-3 text-xs font-semibold text-[#2E5E42]">
          {linkNotice}
        </div>
      )}

      {/* PO Selector Strip (when buyer has multiple POs, or shows active PO card cleanly) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-[0.06em] text-[#35322E]">
            Purchase Orders &amp; Tech Packs Under {dossier.buyer_name} ({dossier.orders.length})
          </h2>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {dossier.orders.map((po) => {
            const isSel = activePo?.id === po.id;
            return (
              <button
                key={po.id}
                type="button"
                onClick={() => setSelectedPoId(po.id)}
                className={`rounded-2xl p-4 text-left transition ${
                  isSel
                    ? "border border-[#DC5F30]/60 bg-white/95 shadow-[0_8px_24px_rgba(220,95,48,0.10)] ring-1 ring-[#DC5F30]/20 backdrop-blur-md"
                    : "wt-card wt-card-hover"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-[#DC5F30]">
                    PO {po.po_number}
                    {po.revision_number && po.revision_number !== "00" ? ` · Rev ${po.revision_number}` : ""}
                  </span>
                  <StatusPill status={po.status} />
                </div>
                <div className="mt-1.5 truncate text-sm font-semibold text-[#161514]">{po.style_name}</div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64615B] tabular-nums">
                  <span>
                    <strong className="text-[#161514]">{po.styles_count}</strong>{" "}
                    {po.styles_count === 1 ? "style" : "styles"}
                    {po.total_pieces > 0 ? ` · ${po.total_pieces.toLocaleString()} pcs` : ""}
                  </span>
                  <span className="font-semibold text-[#161514]">
                    {po.total_value > 0 ? `${formatMoney(po.total_value, po.currency)} ${po.currency}` : po.document_type === "tech_pack" ? "Tech Pack" : "Quote / TBD"}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Selected PO Full Commercial, Approval & Compliance Dossier */}
      {activePo && (
        <div className="space-y-6">
          {/* PO-Level Pinned Meeting Summaries, Keep-in-Mind Directives & Comments */}
          <EntityNotesPanel
            scopeType="po"
            scopeKey={String(activePo.id)}
            scopeLabel={`PO ${activePo.po_number}`}
            canPin={canPin}
            currentUserId={currentUserId}
            isOwner={isOwner}
          />

          {/* Commercial Terms & Approval Confirmation Card */}
          <section className="wt-card p-6">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#ECEAE4]/80 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill status={activePo.status} />
                  <span className="font-mono text-xs font-bold text-[#DC5F30]">
                    PO {activePo.po_number} · Rev {activePo.revision_number || "00"}
                  </span>
                  {activePo.order_phase && (
                    <span className="rounded-full bg-[#F5F3EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#4A4742]">
                      {activePo.order_phase}
                    </span>
                  )}
                  {activePo.pdf_repair?.was_repaired && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#2F5941]">
                      <Wrench className="h-3 w-3" /> Auto-repaired PDF
                    </span>
                  )}
                </div>
                <h2 className="mt-2 font-serif text-xl font-semibold text-[#161514] sm:text-2xl">
                  {activePo.style_name}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#64615B]">
                  {activePo.verified_at ? (
                    <span className="inline-flex items-center gap-1 text-[#2F5941]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Confirmed &amp; Activated
                      {activePo.verified_by_name ? ` by ${activePo.verified_by_name}` : ""} on {fmtTimestamp(activePo.verified_at)}
                    </span>
                  ) : (
                    <span>Status: Waiting for Owner Approval in New POs</span>
                  )}
                  {activePo.source_filename && (
                    <span className="text-[#8C8880]">Source: {activePo.source_filename}</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isOwner && (activePo.document_type === "tech_pack" || activePo.total_pieces === 0) && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:brightness-105">
                    <FileUp className="h-3.5 w-3.5" />
                    {linkingPo ? "Linking PO…" : "Link Commercial PO (PDF)"}
                    <input
                      type="file"
                      accept=".pdf"
                      disabled={linkingPo}
                      className="hidden"
                      onChange={(e) => {
                        handleLinkCommercialPo(activePo.id, e.target.files?.[0] || null);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
                {activePo.has_stored_pdf && (
                  <a
                    href={api.poPdfUrl(activePo.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#DC5F30]"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Open Original Buyer PDF
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {/* Commercial & Logistics Key-Value Grid */}
            <div className="mt-5 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-4">
              <InfoTile
                label="Order Value"
                value={
                  activePo.total_value > 0
                    ? `${formatMoney(activePo.total_value, activePo.currency)} ${activePo.currency}`
                    : "PO Value Pending"
                }
                sub={activePo.value_inr && activePo.value_inr > 0 ? `≈ ${formatInrCompact(activePo.value_inr)}` : undefined}
                accent
              />
              <InfoTile
                label="Quantity & Splits"
                value={activePo.total_pieces > 0 ? `${activePo.total_pieces.toLocaleString()} pcs` : "TBD"}
                sub={`${activePo.styles_count} ${activePo.styles_count === 1 ? "style" : "styles"}${
                  (activePo.sub_pos || []).length > 0 ? ` · ${activePo.sub_pos.length} sub-PO splits` : ""
                }`}
              />
              <InfoTile
                label="Inward / PO Date"
                value={fmtDate(activePo.order_date)}
                sub={activePo.season ? `Season: ${activePo.season}` : undefined}
              />
              <InfoTile
                label="Handover Window"
                value={fmtDate(activePo.earliest_shipment_date)}
                sub={
                  activePo.latest_shipment_date && activePo.latest_shipment_date !== activePo.earliest_shipment_date
                    ? `Latest: ${fmtDate(activePo.latest_shipment_date)}`
                    : undefined
                }
              />
              <InfoTile
                label="Payment Terms"
                value={activePo.payment_terms || "Per buyer contract"}
              />
              <InfoTile
                label="Port & Forwarder"
                value={activePo.port_of_loading || "FOB / TBD"}
                sub={activePo.forwarder ? `Forwarder: ${activePo.forwarder}` : undefined}
              />
              <InfoTile
                label="Buyer Agent / HS Code"
                value={activePo.agent_name || "Direct Buyer"}
                sub={activePo.hs_code ? `HS: ${activePo.hs_code}` : undefined}
              />
              <InfoTile
                label="Responsible Team"
                value={
                  (activePo.merchandisers_list || []).length > 0
                    ? activePo.merchandisers_list!.join(", ")
                    : activePo.assigned_merchandiser_name || "Unassigned"
                }
                sub={activePo.assigned_manager_name ? `Manager: ${activePo.assigned_manager_name}` : undefined}
              />
            </div>

            {activePo.fabric_description && (
              <div className="mt-4 rounded-xl border border-[#ECEAE4]/80 bg-white/70 px-4 py-3 text-xs">
                <span className="font-bold uppercase tracking-wider text-[10px] text-[#5B5852]">Confirmed Fabric &amp; Spec Summary</span>
                <div className="mt-0.5 font-medium text-[#161514]">{activePo.fabric_description}</div>
              </div>
            )}

            {/* Buyer Terms, Penalty Clauses, Testing Rules & Approval Cross-Checks */}
            <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Left: Buyer Terms, Compliance & Penalty Clauses */}
              <div className="space-y-3 rounded-2xl border border-[#E8C8C5]/75 bg-[#FBF2F1]/55 p-4 text-xs backdrop-blur-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold text-[#9E4742]">
                    <AlertCircle className="h-4 w-4" />
                    Buyer Terms, Penalty &amp; Compliance Clauses ({(activePo.penalty_warnings || []).length})
                  </span>
                </div>

                {(activePo.penalty_warnings || []).length === 0 ? (
                  <div className="rounded-xl bg-white/75 p-3 text-[#64615B]">
                    No special penalty clauses flagged on this PO.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(activePo.penalty_warnings || []).map((w, i) => (
                      <div key={i} className="rounded-xl border border-[#EED6D3] bg-white/85 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#161514]">{w.title}</span>
                          {w.severity && (
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                w.severity === "critical" || w.severity === "high"
                                  ? "bg-[#FBF1F0] text-[#9E4742]"
                                  : "bg-[#FFF3EC] text-[#C25427]"
                              }`}
                            >
                              {w.severity}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 leading-relaxed text-[#57534E]">{w.clause}</p>
                      </div>
                    ))}
                  </div>
                )}

                {(activePo.testing_requirements || activePo.packing_and_label_notes) && (
                  <div className="space-y-2 border-t border-[#EED6D3] pt-3">
                    {activePo.testing_requirements && (
                      <div className="rounded-xl bg-white/80 p-3">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                          Lab Testing &amp; Quality Requirements
                        </div>
                        <p className="mt-1 leading-relaxed text-[#161514]">{activePo.testing_requirements}</p>
                      </div>
                    )}
                    {activePo.packing_and_label_notes && (
                      <div className="rounded-xl bg-white/80 p-3">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                          Packing, Hangtag &amp; Label Instructions
                        </div>
                        <p className="mt-1 leading-relaxed text-[#161514]">{activePo.packing_and_label_notes}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Approval Cross-Checks, Vision Summary & Email Context */}
              <div className="space-y-3 rounded-2xl border border-[#E6E2D8]/80 bg-white/65 p-4 text-xs backdrop-blur-sm">
                <div className="font-bold text-[#161514]">
                  Confirmed Approval Checks ({(activePo.math_checks || []).length})
                </div>
                {(activePo.math_checks || []).length === 0 ? (
                  <div className="text-[#64615B]">Standard PO verification completed.</div>
                ) : (
                  <div className="space-y-2">
                    {(activePo.math_checks || []).map((c, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-2 rounded-xl border border-[#ECEAE4] bg-white/85 px-3 py-2.5"
                      >
                        <Check
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            c.passed ? "text-[#2F7D54]" : "text-[#9E4742]"
                          }`}
                        />
                        <span className="text-[#4A4742]">
                          <strong className="text-[#161514]">{c.name}:</strong> {c.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {(activePo.vision_specs_preview || []).length > 0 && (
                  <div className="rounded-xl border border-[#E8D8CE] bg-[#FFF8F4]/80 p-3">
                    <div className="inline-flex items-center gap-1.5 font-semibold text-[#C25427]">
                      <Sparkles className="h-3.5 w-3.5" />
                      Gemini Vision Extracted {activePo.vision_specs_preview!.length} Visual Artwork/Print Spec(s)
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {activePo.vision_specs_preview!.slice(0, 6).map((vp, i) => (
                        <span
                          key={i}
                          className="rounded-lg bg-white px-2 py-0.5 text-[11px] font-medium text-[#161514] ring-1 ring-[#EFECE4]"
                        >
                          {vp.print_type || vp.placement || vp.combo}
                          {vp.dimensions ? ` · ${vp.dimensions}` : ""}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {(activePo.email_subject || activePo.email_body_excerpt) && (
                  <div className="rounded-xl border border-[#ECEAE4] bg-white/80 p-3">
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5B5852]">
                      <Mail className="h-3 w-3 text-[#DC5F30]" /> Buyer Email Intake Notes
                    </div>
                    {activePo.email_subject && (
                      <div className="mt-1 font-semibold text-[#161514]">{activePo.email_subject}</div>
                    )}
                    {activePo.email_body_excerpt && (
                      <p className="mt-1 whitespace-pre-line text-[11px] text-[#64615B]">{activePo.email_body_excerpt}</p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Sub-POs / Destination Splits Table */}
            {(activePo.sub_pos || []).length > 0 && (
              <div className="mt-5">
                <div className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.06em] text-[#2F2D2A]">
                  <Ship className="h-3.5 w-3.5 text-[#DC5F30]" />
                  Sub-POs &amp; Destination Shipment Splits ({activePo.sub_pos.length})
                </div>
                <div className="overflow-x-auto rounded-2xl border border-[#E6E2D8]/85 bg-white/80">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#E5E1D8] bg-white/70 text-[11px] font-bold uppercase tracking-[0.05em] text-[#2A2825]">
                        <th className="px-4 py-3">Sub-PO / Item</th>
                        <th className="px-4 py-3">Destination</th>
                        <th className="px-4 py-3">Handover</th>
                        <th className="px-4 py-3">Incoterms / Forwarder</th>
                        <th className="px-4 py-3 text-right">Cartons</th>
                        <th className="px-4 py-3 text-right">Pieces</th>
                        <th className="px-4 py-3 text-right">Net Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EDE6]">
                      {activePo.sub_pos.map((sp) => (
                        <tr key={sp.id} className="hover:bg-[#FAF9F6]/70">
                          <td className="px-4 py-2.5 font-mono font-semibold text-[#161514]">{sp.sub_po_number}</td>
                          <td className="px-4 py-2.5 text-[#4A4742]">
                            <div>{sp.destination || "—"}</div>
                            {sp.notes && <div className="text-[10px] text-[#8C8880]">{sp.notes}</div>}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-[#4A4742]">
                            {fmtDate(sp.shipment_date)}
                          </td>
                          <td className="px-4 py-2.5 text-[#5B5852]">
                            {[sp.incoterms, sp.forwarder].filter(Boolean).join(" · ") || "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums text-[#5B5852]">
                            {sp.cartons ? sp.cartons.toLocaleString() : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-[#161514]">
                            {sp.total_pieces.toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-[#161514]">
                            {sp.net_value > 0 ? `${formatMoney(sp.net_value, activePo.currency)} ${activePo.currency}` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* PO Revision History */}
            {(activePo.revisions || []).length > 0 && (
              <div className="mt-5 rounded-2xl border border-[#EAD4C8] bg-[#FFF6F0]/75 p-4 text-xs">
                <div className="mb-2 flex items-center gap-1.5 font-bold text-[#C25427]">
                  <Calendar className="h-3.5 w-3.5" />
                  Buyer PO Revision History ({activePo.revisions!.length})
                </div>
                <div className="space-y-2.5">
                  {activePo.revisions!.map((rev) => (
                    <div key={rev.id} className="rounded-xl bg-white/85 p-3 ring-1 ring-[#F0DCD0]">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#161514]">
                        <span>
                          Rev {rev.from_revision} → Rev {rev.to_revision} ({rev.source_filename})
                        </span>
                        <span className="text-[11px] font-normal text-[#8C8880]">{fmtTimestamp(rev.created_at)}</span>
                      </div>
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[#57534E]">
                        {rev.diffs.map((d, i) => (
                          <li key={i}>
                            <strong className="text-[#161514]">{d.label}:</strong> {String(d.old_value)} → {String(d.new_value)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* All Styles Under This PO */}
          <section className="wt-card p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[#161514]">
                  Styles Under PO {activePo.po_number} ({stylesPreview.length})
                </h2>
                <p className="text-xs text-[#64615B]">
                  Click any style to inspect its merchandising timeline, proof photos, measurements &amp; original PDF pages.
                </p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-[#5B5852] ring-1 ring-[#E6E2D8]">
                <Package className="h-3.5 w-3.5 text-[#DC5F30]" />
                {stylesPreview.length} {stylesPreview.length === 1 ? "Style" : "Styles"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {stylesPreview.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => onOpenStyle(st.id)}
                  className="wt-glass-subcard group flex items-start gap-3.5 rounded-2xl p-3.5 text-left transition hover:border-[#DC5F30]/55 hover:bg-white/95 hover:shadow-[0_8px_22px_rgba(220,95,48,0.08)]"
                >
                  <div className="wt-garment-frame h-16 w-16 shrink-0 overflow-hidden rounded-xl p-1">
                    {st.thumbnail_url ? (
                      <img
                        src={mediaUrl(st.thumbnail_url)}
                        alt={st.style_name}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-[#9A968E]">
                        TP
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-mono text-[11px] font-bold text-[#DC5F30]">
                        {st.style_code || `Style #${st.id}`}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          st.spec_status === "sketch_only"
                            ? "bg-[#FBF6EC] text-[#8E642A]"
                            : st.spec_status === "artwork_only"
                            ? "bg-[#FFF3EC] text-[#C25427]"
                            : "bg-[#EDF3EE] text-[#2F5941]"
                        }`}
                      >
                        {st.spec_status === "sketch_only"
                          ? "Sketch Only"
                          : st.spec_status === "artwork_only"
                          ? "Artwork"
                          : "Full Spec"}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[13px] font-semibold text-[#161514] transition group-hover:text-[#DC5F30]">
                      {st.style_name}
                    </div>
                    <div className="mt-1 line-clamp-1 text-[11px] text-[#64615B]">
                      {st.fabric_description || "Verify fabric from tech pack"}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <span className="inline-flex items-center gap-1 rounded-md bg-white/90 px-2 py-0.5 font-semibold text-[#2A2825] ring-1 ring-[#E8E4DC]">
                        <User className="h-2.5 w-2.5 text-[#DC5F30]" />
                        {st.merchandiser_name || "Unassigned"}
                      </span>
                      <span className="inline-flex items-center gap-0.5 font-semibold text-[#DC5F30] opacity-80 transition group-hover:translate-x-0.5 group-hover:opacity-100">
                        Open <ArrowRight className="h-3 w-3" />
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function InfoTile({
  label,
  value,
  sub,
  accent = false,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div className="wt-glass-subcard rounded-xl p-3">
      <div className="text-[10px] font-bold uppercase tracking-wider text-[#6B6860]">{label}</div>
      <div className={`mt-1 text-sm font-semibold ${accent ? "text-[#DC5F30]" : "text-[#161514]"}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-[#64615B]">{sub}</div>}
    </div>
  );
}
