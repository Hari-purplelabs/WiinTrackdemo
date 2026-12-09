"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ArrowDownUp, BookOpen, Download, Layers, Package, RefreshCw, Search, Trash2, Wallet } from "lucide-react";
import type { OrderBookRow } from "@/lib/types";
import { api } from "@/lib/api";
import { formatCurrencyBuckets, formatInrCompact, formatMoney } from "@/lib/currency";

interface Props {
  isOwner?: boolean;
  onOpenStyle: (styleId: number) => void;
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

export default function OrderBookView({ isOwner = false, onOpenStyle, onRefresh }: Props) {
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

  const load = async () => {
    const res = await api.getOrderBook(sortBy, sortDir, q);
    setRows(res.orders);
    setTotals(res.totals);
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

        <div className="wt-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#8C8880]">
            <span>Confirmed Value (INR Eq.)</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
              <Wallet className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2.5 text-[28px] font-bold leading-none tracking-tight text-[#DC5F30] tabular-nums">
            {formatInrCompact(totals.total_inr)}
          </div>
          <div className="mt-2 text-[11px] text-[#64615B] tabular-nums">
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

      {/* Clean Borderless Table (Ref 1 aesthetic) */}
      <div className="wt-card overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#F2F0EB] text-[10px] font-semibold uppercase tracking-wider text-[#9A968E]">
              <th className="px-5 py-4">Buyer &amp; PO</th>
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
          <tbody className="divide-y divide-[#F4F2ED]">
            {rows.map((r) => (
              <tr key={r.id} className="transition hover:bg-[#FAF9F6]">
                <td className="px-5 py-4">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[#161514]">{r.buyer_name}</span>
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
                  <div className="mt-0.5 text-[11px] text-[#8C8880]">
                    PO {r.po_number} · {r.port_of_loading || "FOB"}
                  </div>
                </td>
                <td className="px-4 py-4">
                  <div className="text-[11px] font-semibold text-[#5B5852]">
                    {r.styles_count} {r.styles_count === 1 ? "style" : "styles"}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {r.styles.slice(0, 4).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onOpenStyle(s.id)}
                        className="rounded-lg bg-[#FFF3EC] px-2 py-0.5 text-[11px] font-medium text-[#D45628] transition hover:bg-[#FFE4D5]"
                      >
                        {s.style_name}
                      </button>
                    ))}
                    {r.styles.length > 4 && (
                      <span className="rounded-lg bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-medium text-[#8C8880]">
                        +{r.styles.length - 4} more
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-4 text-right font-semibold tabular-nums text-[#161514]">
                  {r.total_pieces > 0 ? r.total_pieces.toLocaleString() : "—"}
                </td>
                <td className="px-4 py-4 text-right tabular-nums">
                  {r.total_value > 0 ? (
                    <>
                      <div className="font-semibold text-[#161514]">
                        {formatMoney(r.total_value, r.currency)}{" "}
                        <span className="text-[11px] font-normal text-[#8C8880]">{r.currency}</span>
                      </div>
                      <div className="text-[10px] text-[#9A968E]">≈ {formatInrCompact(r.value_inr)}</div>
                    </>
                  ) : (
                    <span className="text-[#9A968E]">{r.is_rfq ? "Quote pending" : "PO pending"}</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-4 tabular-nums text-[#64615B]">{fmtDate(r.inward_date)}</td>
                <td className="whitespace-nowrap px-4 py-4 font-semibold tabular-nums text-[#161514]">
                  {fmtDate(r.delivery_date)}
                </td>
                <td className="px-4 py-4">
                  <div className="font-semibold text-[#161514]">{r.merchandiser_name}</div>
                  <div className="text-[11px] text-[#8C8880]">{r.manager_name}</div>
                </td>
                <td className="whitespace-nowrap px-5 py-4 text-right">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                      r.status === "pending_verification"
                        ? "bg-[#FFF3EC] text-[#D45628]"
                        : r.status === "cleared_for_mass_prod"
                        ? "bg-[#EDF3EE] text-[#3F6951]"
                        : "bg-[#F6F5F2] text-[#161514]"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        r.status === "pending_verification"
                          ? "bg-[#DC5F30]"
                          : r.status === "cleared_for_mass_prod"
                          ? "bg-[#6E997E]"
                          : "bg-[#5B5852]"
                      }`}
                    />
                    {r.status === "pending_verification"
                      ? "Needs review"
                      : r.status === "cleared_for_mass_prod"
                      ? "Handed off"
                      : "Active"}
                  </span>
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
            ))}
          </tbody>
        </table>
      </div>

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
