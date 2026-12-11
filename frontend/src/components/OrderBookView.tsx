"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDownUp,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Layers,
  Package,
  RefreshCw,
  Search,
  Trash2,
  User,
  Users,
  Wallet,
} from "lucide-react";
import type { OrderBookRow, UserItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { formatCurrencyBuckets, formatInrCompact, formatMoney } from "@/lib/currency";
import BuyerLogoBadge from "@/components/BuyerLogoBadge";

interface Props {
  isOwner?: boolean;
  users?: UserItem[];
  onOpenStyle: (styleId: number) => void;
  onOpenBuyer: (buyerName: string, poId: number) => void;
  onRefresh?: () => void;
}

function fmtDate(iso: string | null) {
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

export default function OrderBookView({ isOwner = false, users = [], onOpenStyle, onOpenBuyer, onRefresh }: Props) {
  const [rows, setRows] = useState<OrderBookRow[]>([]);
  const [totals, setTotals] = useState<{
    orders: number;
    styles: number;
    pieces: number;
    rfq_orders?: number;
    rfq_pieces?: number;
    by_currency: Record<string, number>;
    total_inr: number;
  }>({ orders: 0, styles: 0, pieces: 0, by_currency: {}, total_inr: 0 });
  const [sortBy, setSortBy] = useState("delivery_date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [q, setQ] = useState("");
  const [syncMsg, setSyncMsg] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<OrderBookRow | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [expandedPoIds, setExpandedPoIds] = useState<Record<number, boolean>>({});
  const [selectedPoIds, setSelectedPoIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMgrId, setBulkMgrId] = useState<number | "">("");
  const [bulkMerchId, setBulkMerchId] = useState<number | "">("");
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  const managers = users.filter((u) => u.role === "manager" && u.active);
  const merchandisers = users.filter((u) => u.role === "merchandiser" && u.active);

  const toggleExpandPo = (poId: number) => {
    setExpandedPoIds((prev) => ({ ...prev, [poId]: !prev[poId] }));
  };

  const load = async () => {
    const res = await api.getOrderBook(sortBy, sortDir, q);
    setRows(res.orders);
    setTotals(res.totals);
    setSelectedPoIds((prev) => prev.filter((id) => res.orders.some((r) => r.id === id)));
  };

  const handleBulkAction = async (action: "delete" | "archive" | "reassign") => {
    if (selectedPoIds.length === 0) return;
    if (action === "reassign" && !bulkMgrId && !bulkMerchId) {
      setSyncMsg("Pick a Manager or Merchandiser to reassign the selected orders.");
      return;
    }
    setBulkBusy(true);
    try {
      const res = await api.bulkOrdersAction({
        po_ids: selectedPoIds,
        action,
        permanent: action === "delete",
        assigned_manager_id: action === "reassign" && bulkMgrId ? Number(bulkMgrId) : undefined,
        assigned_merchandiser_id: action === "reassign" && bulkMerchId ? Number(bulkMerchId) : undefined,
      });
      setConfirmBulkDelete(false);
      setSelectedPoIds([]);
      setSyncMsg(
        action === "delete"
          ? `Permanently deleted ${res.affected} selected order${res.affected === 1 ? "" : "s"}.`
          : action === "archive"
          ? `Archived ${res.affected} selected order${res.affected === 1 ? "" : "s"}.`
          : `Reassigned ${res.affected} selected order${res.affected === 1 ? "" : "s"} and their styles.`
      );
      await load();
      onRefresh?.();
    } catch (e) {
      setSyncMsg(`Bulk action failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
      setConfirmBulkDelete(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setDeletingId(confirmDelete.id);
    try {
      await api.deletePo(confirmDelete.id, true);
      const deletedLabel = `${confirmDelete.buyer_name} (PO ${confirmDelete.po_number})`;
      setConfirmDelete(null);
      setSyncMsg(`Permanently deleted ${deletedLabel} along with all its styles, milestones, and alerts — you can now upload its PDF fresh in New POs.`);
      await load();
      onRefresh?.();
    } catch (e) {
      setSyncMsg(`Could not delete order: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
      setConfirmDelete(null);
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    load();
  }, [sortBy, sortDir, q]);

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir(col === "pieces" || col === "value" || col === "styles_count" ? "desc" : "asc");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Order Book</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Confirmed export commitments in native currencies (USD / EUR / GBP) — RfQ inquiries tracked separately without inflating revenue.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncing}
            onClick={async () => {
              setSyncing(true);
              try {
                const res = await api.syncSheets();
                setSyncMsg(res.message);
              } finally {
                setSyncing(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-2 text-xs font-semibold text-[#161514] shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#DC5F30] ${syncing ? "animate-spin" : ""}`} />
            Sync Sheets
          </button>
          <a
            href={api.excelDownloadUrl()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-3.5 py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.26)] transition hover:brightness-105"
          >
            <Download className="h-3.5 w-3.5" />
            Excel Tracker
          </a>
          <a
            href={api.csvDownloadUrl()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#161514]"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </a>
        </div>
      </div>

      {syncMsg && (
        <div className="rounded-2xl border border-[#F5D5C5] bg-[#FFF3EC] px-4 py-3 text-xs font-semibold text-[#C84E21]">
          {syncMsg}
        </div>
      )}

      {/* 4 Clean KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="wt-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#8C8880]">
            <span>Confirmed Orders</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
              <BookOpen className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none tracking-tight text-[#161514] tabular-nums">
            {totals.orders}
          </div>
          {(totals.rfq_orders || 0) > 0 && (
            <div className="mt-2 text-[11px] text-[#8C8880]">
              + {totals.rfq_orders} RfQ ({(totals.rfq_pieces || 0).toLocaleString()} pcs)
            </div>
          )}
        </div>

        <div className="wt-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#8C8880]">
            <span>Confirmed Styles</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#F6F5F2] text-[#5B5852]">
              <Layers className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none tracking-tight text-[#161514] tabular-nums">
            {totals.styles}
          </div>
        </div>

        <div className="wt-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#8C8880]">
            <span>Total Export Pieces</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#EDF3EE] text-[#3F6951]">
              <Package className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none tracking-tight text-[#161514] tabular-nums">
            {totals.pieces.toLocaleString()}
          </div>
        </div>

        <div className="wt-gold-glass p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7A5410]">
            <span>Confirmed Value (INR Eq.)</span>
            <span className="wt-gold-icon flex h-9 w-9 items-center justify-center rounded-xl">
              <Wallet className="h-4 w-4" />
            </span>
          </div>
          <div className="wt-gold-text mt-2.5 text-[28px] font-bold leading-none tracking-tight tabular-nums">
            {formatInrCompact(totals.total_inr)}
          </div>
          <div className="mt-2 text-[11px] font-medium text-[#7D6C4A] tabular-nums">
            {formatCurrencyBuckets(totals.by_currency)}
          </div>
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="mr-1 text-[#8C8880]">Sort:</span>
          {[
            ["delivery_date", "Delivery date"],
            ["inward_date", "Inward date"],
            ["pieces", "Pieces"],
            ["value", "Value"],
            ["styles_count", "Styles"],
            ["buyer", "Buyer"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => toggleSort(key)}
              className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 font-semibold transition ${
                sortBy === key
                  ? "bg-[#161514] text-white"
                  : "border border-[#ECEAE4] bg-white text-[#64615B] hover:border-[#DC5F30]/40 hover:text-[#161514]"
              }`}
            >
              {label}
              {sortBy === key && <ArrowDownUp className="h-3 w-3" />}
            </button>
          ))}
        </div>

        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9A968E]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter buyer, PO or style..."
            className="w-full rounded-xl border border-[#ECEAE4] bg-white py-2 pl-9 pr-3 text-xs outline-none focus:border-[#DC5F30]"
          />
        </div>
      </div>

      {/* Bulk Selection Action Bar */}
      {selectedPoIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAC5B2] bg-[#FFF6F0] px-4 py-3 text-xs shadow-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-bold text-[#161514]">
              {selectedPoIds.length} order{selectedPoIds.length === 1 ? "" : "s"} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedPoIds([])}
              className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:text-[#161514]"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(managers.length > 0 || merchandisers.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-2.5 py-1">
                <Users className="h-3.5 w-3.5 text-[#DC5F30]" />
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
                <button
                  type="button"
                  disabled={bulkBusy || (!bulkMgrId && !bulkMerchId)}
                  onClick={() => handleBulkAction("reassign")}
                  className="rounded-lg bg-[#161514] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#32302D] disabled:opacity-40"
                >
                  Reassign
                </button>
              </div>
            )}

            {isOwner && (
              <>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => handleBulkAction("archive")}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 font-semibold text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#161514] disabled:opacity-50"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setConfirmBulkDelete(true)}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#9E4742] px-3 py-1.5 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Selected ({selectedPoIds.length})
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* True Mobile-First Order Cards (Zero Horizontal Table Scrolling on Phones!) */}
      <div className="space-y-3 md:hidden">
        {rows.map((r) => {
          const isRowSelected = selectedPoIds.includes(r.id);
          const isExpanded = Boolean(expandedPoIds[r.id]);
          return (
            <div
              key={`mob-${r.id}`}
              className={`wt-card p-4 transition ${isRowSelected ? "ring-2 ring-[#DC5F30]/55 bg-[#FFF6F0]/75" : ""}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={isRowSelected}
                    onChange={() =>
                      setSelectedPoIds((prev) =>
                        prev.includes(r.id) ? prev.filter((id) => id !== r.id) : [...prev, r.id]
                      )
                    }
                    className="mt-1.5 h-4 w-4 shrink-0 cursor-pointer accent-[#DC5F30]"
                  />
                  <button
                    type="button"
                    onClick={() => onOpenBuyer(r.buyer_name, r.id)}
                    className="flex min-w-0 items-center gap-2 text-left"
                  >
                    <BuyerLogoBadge buyerName={r.buyer_name} size="sm" />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-[#161514]">{r.buyer_name}</div>
                      <div className="truncate text-[11px] text-[#7A766E]">
                        PO {r.po_number} · {r.port_of_loading || "FOB"}
                      </div>
                    </div>
                  </button>
                </div>
                {r.status === "pending_verification" ? (
                  <span className="shrink-0 rounded-full bg-[#FFF4EE] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                    Review
                  </span>
                ) : (
                  <span className="wt-status-active inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                    <span className="wt-status-active-dot h-1.5 w-1.5 rounded-full" />
                    Active
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-white/50 p-2.5 text-[11px] tabular-nums">
                <div>
                  <div className="text-[10px] text-[#8C8880]">Order Value</div>
                  <div className="font-bold text-[#94640A]">
                    {r.total_value > 0 ? formatMoney(r.total_value, r.currency) : "PO pending"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8C8880]">Pieces</div>
                  <div className="font-semibold text-[#161514]">
                    {r.total_pieces > 0 ? r.total_pieces.toLocaleString() : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8C8880]">Handover</div>
                  <div className="font-semibold text-[#161514]">{fmtDate(r.delivery_date)}</div>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-[#64615B]">
                  {r.styles_count} {r.styles_count === 1 ? "style" : "styles"} ·{" "}
                  <strong className="text-[#161514]">{r.merchandiser_name}</strong>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => (r.styles.length > 1 ? toggleExpandPo(r.id) : r.styles[0] && onOpenStyle(r.styles[0].id))}
                    className="rounded-lg bg-[#FFF3EC] px-2.5 py-1 font-semibold text-[#C84E21]"
                  >
                    {r.styles.length > 1 ? (isExpanded ? "Hide Styles" : `Styles (${r.styles.length})`) : "Open Style"}
                  </button>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(r)}
                      className="rounded-lg border border-[#E6E2D8] bg-white px-2 py-1 text-[#9E4742]"
                      title="Delete order"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && r.styles.length > 0 && (
                <div className="mt-3 space-y-1.5 border-t border-black/[0.06] pt-2.5">
                  {r.styles.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onOpenStyle(s.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl bg-white/75 px-3 py-2 text-left text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#161514]">{s.style_name}</div>
                        <div className="text-[10px] text-[#7A766E]">{s.style_code} · {s.merchandiser_name}</div>
                      </div>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#DC5F30]" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop Expandable Order Book Table with Modern Frosted Headers & Buyer Logo Thumbnails */}
      <div className="wt-card hidden overflow-x-auto md:block">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#E5E1D8] bg-white/55 text-[11px] font-bold uppercase tracking-[0.06em] text-[#2A2825]">
              <th className="w-10 py-4 pl-4 pr-1">
                <input
                  type="checkbox"
                  title="Select all visible orders"
                  checked={rows.length > 0 && rows.every((r) => selectedPoIds.includes(r.id))}
                  onChange={() => {
                    const allSelected = rows.length > 0 && rows.every((r) => selectedPoIds.includes(r.id));
                    setSelectedPoIds(allSelected ? [] : rows.map((r) => r.id));
                  }}
                  className="h-3.5 w-3.5 cursor-pointer accent-[#DC5F30]"
                />
              </th>
              <th className="px-4 py-4">Buyer &amp; PO</th>
              <th className="px-4 py-4">Styles</th>
              <th className="px-4 py-4 text-right">Pieces</th>
              <th className="px-4 py-4 text-right">Order Value</th>
              <th className="px-4 py-4">Inward</th>
              <th className="px-4 py-4">Handover</th>
              <th className="px-4 py-4">Followed By</th>
              <th className="px-5 py-4 text-right">Status</th>
              {isOwner && <th className="px-4 py-4 text-right">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFECE5]/80">
            {rows.map((r) => {
              const isExpanded = Boolean(expandedPoIds[r.id]);
              const isRowSelected = selectedPoIds.includes(r.id);
              const colSpan = isOwner ? 10 : 9;
              return (
                <React.Fragment key={r.id}>
                  <tr
                    className={`transition ${
                      isRowSelected
                        ? "bg-[#FFF3EC]/70"
                        : isExpanded
                        ? "bg-[#FFF9F5]/65"
                        : "hover:bg-white/55"
                    }`}
                  >
                    <td className="py-4 pl-4 pr-1 align-top">
                      <input
                        type="checkbox"
                        checked={isRowSelected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() =>
                          setSelectedPoIds((prev) =>
                            prev.includes(r.id) ? prev.filter((id) => id !== r.id) : [...prev, r.id]
                          )
                        }
                        className="mt-2 h-3.5 w-3.5 cursor-pointer accent-[#DC5F30]"
                      />
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-start gap-2.5">
                        {r.styles.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => toggleExpandPo(r.id)}
                            title={isExpanded ? "Collapse styles list" : `Expand ${r.styles.length} styles below`}
                            className="mt-1.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[#E6E2D8] bg-white/80 text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                        ) : (
                          <span className="w-6 shrink-0" />
                        )}

                        <button
                          type="button"
                          onClick={() => onOpenBuyer(r.buyer_name, r.id)}
                          title={`Open ${r.buyer_name} Buyer & PO Dossier (PO terms, compliance & all styles)`}
                          className="group flex min-w-0 items-start gap-2.5 text-left"
                        >
                          <BuyerLogoBadge buyerName={r.buyer_name} size="md" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-semibold text-[#161514] underline-offset-2 transition group-hover:text-[#DC5F30] group-hover:underline">
                                {r.buyer_name}
                              </span>
                              <ExternalLink className="h-3 w-3 text-[#9A968E] opacity-0 transition group-hover:text-[#DC5F30] group-hover:opacity-100" />
                              {r.is_rfq && (
                                <span className="rounded-full bg-[#F4F3EF] px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                                  RfQ
                                </span>
                              )}
                              {r.document_type === "tech_pack" && (
                                <span className="rounded-full bg-[#FFF6EB] px-2 py-0.5 text-[10px] font-semibold text-[#B45309]">
                                  Tech Pack
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#7A766E]">
                              PO {r.po_number} · {r.port_of_loading || "FOB"}
                            </div>
                          </div>
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      <button
                        type="button"
                        onClick={() => (r.styles.length > 1 ? toggleExpandPo(r.id) : r.styles[0] && onOpenStyle(r.styles[0].id))}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3A3733] transition hover:text-[#DC5F30]"
                      >
                        {r.styles_count} {r.styles_count === 1 ? "style" : "styles"}
                        {r.styles.length > 1 && (
                          <span className="text-[10px] font-medium text-[#DC5F30]">
                            ({isExpanded ? "Hide all" : "View all"})
                          </span>
                        )}
                      </button>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {r.styles.slice(0, 4).map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => onOpenStyle(s.id)}
                            className="rounded-lg bg-[#FFF3EC] px-2 py-0.5 text-[11px] font-medium text-[#D45628] transition hover:bg-[#FFE4D5]"
                          >
                            {s.style_code ? `${s.style_code} · ` : ""}
                            {s.style_name.length > 28 ? `${s.style_name.slice(0, 28)}…` : s.style_name}
                          </button>
                        ))}
                        {r.styles.length > 4 && (
                          <button
                            type="button"
                            onClick={() => toggleExpandPo(r.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#DC5F30]/30 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#DC5F30] transition hover:bg-[#FFF3EC]"
                          >
                            {isExpanded ? "Hide list" : `+${r.styles.length - 4} more`}
                            {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-4 text-right font-semibold tabular-nums text-[#161514]">
                      {r.total_pieces > 0 ? r.total_pieces.toLocaleString() : "—"}
                    </td>
                    <td className="px-4 py-4 text-right tabular-nums">
                      {r.total_value > 0 ? (
                        <>
                          <div className="font-bold text-[#94640A]">
                            {formatMoney(r.total_value, r.currency)}{" "}
                            <span className="text-[11px] font-medium text-[#A68A4B]">{r.currency}</span>
                          </div>
                          <div className="text-[10px] font-medium text-[#7D6C4A]">≈ {formatInrCompact(r.value_inr)}</div>
                        </>
                      ) : (
                        <span className="text-[#8C8880]">{r.is_rfq ? "Quote pending" : "PO pending"}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 tabular-nums text-[#5B5852]">{fmtDate(r.inward_date)}</td>
                    <td className="whitespace-nowrap px-4 py-4 font-semibold tabular-nums text-[#161514]">
                      {fmtDate(r.delivery_date)}
                    </td>
                    <td className="px-4 py-4">
                      <div className="font-semibold text-[#161514]">
                        {(r.merchandisers_list?.length || 0) > 2
                          ? `${r.merchandisers_list!.slice(0, 2).join(", ")} +${r.merchandisers_list!.length - 2}`
                          : r.merchandiser_name}
                      </div>
                      <div className="text-[11px] text-[#7A766E]">
                        {(r.merchandisers_list?.length || 0) > 1
                          ? `Split across ${r.merchandisers_list!.length} merchandisers`
                          : r.manager_name}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-5 py-4 text-right">
                      {r.status === "pending_verification" ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F3CEBA] bg-[#FFF4EE]/85 px-2.5 py-1 text-[11px] font-semibold text-[#C25427] backdrop-blur-sm">
                          <span className="h-2 w-2 rounded-full bg-[#DC5F30] shadow-[0_0_0_3px_rgba(220,95,48,0.18)]" />
                          Needs review
                        </span>
                      ) : r.status === "cleared_for_mass_prod" ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#B8D7C4] bg-[#EAF5EE]/85 px-2.5 py-1 text-[11px] font-semibold text-[#2E5E42] backdrop-blur-sm">
                          <span className="h-2 w-2 rounded-full bg-[#3F825C] shadow-[0_0_0_3px_rgba(63,130,92,0.18)]" />
                          Handed off
                        </span>
                      ) : (
                        <span className="wt-status-active inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold">
                          <span className="wt-status-active-dot h-2 w-2 rounded-full" />
                          Active
                        </span>
                      )}
                    </td>
                    {isOwner && (
                      <td className="whitespace-nowrap px-4 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(r)}
                          title={`Permanently delete PO ${r.po_number}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#ECEAE4] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#7A766E] transition hover:border-[#9E4742]/40 hover:bg-[#FBF1F0] hover:text-[#9E4742]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </td>
                    )}
                  </tr>

                  {/* Expanded Multi-Style Drill-Down Panel (Click any of the 19 styles directly!) */}
                  {isExpanded && (
                    <tr className="bg-white/45">
                      <td colSpan={colSpan} className="px-5 py-4">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[#161514]">
                              All {r.styles.length} Styles in {r.buyer_name} ({r.po_number})
                            </span>
                            <span className="text-[11px] text-[#7A766E]">
                              — Click any style to inspect it, or open the full Buyer &amp; PO Dossier for terms &amp; compliance
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onOpenBuyer(r.buyer_name, r.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#DC5F30] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#C25427]"
                            >
                              Buyer &amp; PO Dossier
                              <ExternalLink className="h-2.5 w-2.5" />
                            </button>
                            {r.has_stored_pdf && (
                              <a
                                href={api.poPdfUrl(r.id)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E2DDD3] bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-[#161514] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                              >
                                <FileText className="h-3 w-3 text-[#DC5F30]" />
                                Open Original PDF
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleExpandPo(r.id)}
                              className="rounded-lg border border-[#E2DDD3] bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:text-[#161514]"
                            >
                              Collapse
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                          {r.styles.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => onOpenStyle(s.id)}
                              className="group flex items-start gap-3 rounded-xl border border-[#E8E4DC] bg-white p-3 text-left transition hover:border-[#DC5F30]/60 hover:shadow-[0_4px_14px_rgba(220,95,48,0.08)]"
                            >
                              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[#EFECE5] bg-[#FAF9F6]">
                                {s.thumbnail_url ? (
                                  <img
                                    src={mediaUrl(s.thumbnail_url)}
                                    alt={s.style_name}
                                    className="h-full w-full object-contain p-0.5"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-[#9A968E]">
                                    TP
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="truncate font-mono text-[10px] font-bold text-[#DC5F30]">
                                    {s.style_code || `Style #${s.id}`}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                                      s.spec_status === "sketch_only"
                                        ? "bg-[#FBF6EC] text-[#8E642A]"
                                        : s.spec_status === "artwork_only"
                                        ? "bg-[#FFF3EC] text-[#C25427]"
                                        : "bg-[#EDF3EE] text-[#3F6951]"
                                    }`}
                                  >
                                    {s.spec_status === "sketch_only"
                                      ? "Sketch Only"
                                      : s.spec_status === "artwork_only"
                                      ? "Artwork"
                                      : "Full Spec"}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate text-xs font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                                  {s.style_name}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#64615B]">
                                  <span className="inline-flex items-center gap-1 rounded bg-[#F5F2EC] px-1.5 py-0.5 font-semibold text-[#2F2D2A]">
                                    <User className="h-2.5 w-2.5 text-[#DC5F30]" />
                                    {s.merchandiser_name || "Unassigned"}
                                  </span>
                                  {(s.artwork_count || 0) > 0 && <span>{s.artwork_count} art</span>}
                                  {(s.trims_count || 0) > 0 && <span>· {s.trims_count} trims</span>}
                                  {(s.compliance_count || 0) > 0 && <span>· {s.compliance_count} rules</span>}
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Owner Confirmation Modal for Bulk Order Deletion */}
      {confirmBulkDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/45 p-4 backdrop-blur-[2px]">
          <div className="wt-card w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF1F0] text-[#9E4742]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[#161514]">
                  Permanently Delete {selectedPoIds.length} Selected Order{selectedPoIds.length === 1 ? "" : "s"}?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#64615B]">
                  This will completely erase all {selectedPoIds.length} selected POs along with their styles, checkpoints, sub-POs, comments, and alerts. You can re-upload their files fresh anytime.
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
                onClick={() => handleBulkAction("delete")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#9E4742] px-4 py-2 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {bulkBusy ? "Deleting..." : `Delete ${selectedPoIds.length} Permanently`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Owner Confirmation Modal for Permanent Order Deletion */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/45 p-4 backdrop-blur-[2px]">
          <div className="wt-card w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF1F0] text-[#9E4742]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[#161514]">Delete Order Permanently?</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#64615B]">
                  This will completely erase{" "}
                  <strong className="text-[#161514]">
                    {confirmDelete.buyer_name} · PO {confirmDelete.po_number}
                  </strong>{" "}
                  ({confirmDelete.styles_count} {confirmDelete.styles_count === 1 ? "style" : "styles"}
                  {confirmDelete.total_pieces > 0 ? `, ${confirmDelete.total_pieces.toLocaleString()} pcs` : ""}) along with all its checkpoints, sub-POs, comments, and alerts.
                </p>
                <p className="mt-2 rounded-xl bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#5B5852]">
                  After deleting, uploading this buyer&apos;s PDF again will import it completely fresh from Step 0 (not as a revision).
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={() => setConfirmDelete(null)}
                className="rounded-xl border border-[#ECEAE4] bg-white px-4 py-2 font-semibold text-[#5B5852] transition hover:bg-[#FAF9F6]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#9E4742] px-4 py-2 font-semibold text-white transition hover:bg-[#883934] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingId !== null ? "Deleting..." : "Delete Permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
