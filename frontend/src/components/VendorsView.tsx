"use client";

import React, { useEffect, useState } from "react";
import { ArrowDownUp, ArrowUpRight, ChevronDown, ChevronUp, Clock, MapPin, Navigation, Phone, Plus } from "lucide-react";
import type { VendorItem } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  categories: string[];
  canAdd?: boolean;
  onOpenStyle: (styleId: number) => void;
  onOpenVendor?: (vendorId: number) => void;
  onRefreshParent: () => void;
}

export default function VendorsView({ categories, canAdd = true, onOpenStyle, onOpenVendor, onRefreshParent }: Props) {
  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [selectedCat, setSelectedCat] = useState("All");
  const [sortBy, setSortBy] = useState<"distance" | "orders" | "turnaround" | "name">("distance");
  const [q, setQ] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addingCat, setAddingCat] = useState(false);
  const [newCatInput, setNewCatInput] = useState("");
  const [catSaving, setCatSaving] = useState(false);
  const [localCats, setLocalCats] = useState<string[]>(categories);

  useEffect(() => {
    setLocalCats(categories);
  }, [categories]);

  const handleAddInlineCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newCatInput.trim();
    if (!cleaned || catSaving) return;
    setCatSaving(true);
    try {
      const res = await api.addVendorCategoryInline(cleaned);
      setLocalCats(res.vendor_categories);
      setSelectedCat(cleaned);
      setForm((prev) => ({ ...prev, category: cleaned }));
      setNewCatInput("");
      setAddingCat(false);
      onRefreshParent();
    } finally {
      setCatSaving(false);
    }
  };

  const [form, setForm] = useState({
    name: "",
    category: categories[0] || "Dyeing",
    contact_person: "",
    phone: "+91 ",
    address: "",
    city: "Tiruppur, Tamil Nadu",
    distance_km: 5.0,
    avg_turnaround_days: 2.0,
    google_maps_url: "",
    notes: "",
  });

  const load = async () => {
    const res = await api.listVendors(selectedCat, q, sortBy, "asc");
    setVendors(res.vendors);
  };

  useEffect(() => {
    load();
  }, [selectedCat, sortBy, q]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    await api.createVendor(form);
    setShowAdd(false);
    setForm({
      name: "",
      category: categories[0] || "Dyeing",
      contact_person: "",
      phone: "+91 ",
      address: "",
      city: "Tiruppur, Tamil Nadu",
      distance_km: 5.0,
      avg_turnaround_days: 2.0,
      google_maps_url: "",
      notes: "",
    });
    await load();
    onRefreshParent();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Vendors</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Tiruppur outside processing partners — sort by distance from factory, past orders, delivery time, or name.
          </p>
        </div>
        {canAdd && (
          <button
            type="button"
            onClick={() => setShowAdd(!showAdd)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-4 py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.26)] transition hover:brightness-105"
          >
            <Plus className="h-4 w-4" />
            Add Vendor
          </button>
        )}
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="space-y-3 rounded-2xl border border-[#EAD4C8] bg-white p-5">
          <h2 className="font-serif text-lg font-semibold text-[#141413]">Add Outside Partner</h2>
          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-4">
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Vendor name" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="rounded-xl border border-[#E6E2D8] px-3 py-2 font-semibold">
              {localCats.map((c) => (<option key={c} value={c}>{c}</option>))}
            </select>
            <input value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} placeholder="Contact person" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Phone number" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Road / Area (Tiruppur)" className="rounded-xl border border-[#E6E2D8] px-3 py-2 sm:col-span-2" />
            <input type="number" step="0.1" value={form.distance_km} onChange={(e) => setForm({ ...form, distance_km: parseFloat(e.target.value) || 0 })} placeholder="Distance (km)" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <input type="number" step="0.5" value={form.avg_turnaround_days} onChange={(e) => setForm({ ...form, avg_turnaround_days: parseFloat(e.target.value) || 1 })} placeholder="Avg delivery (days)" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
          </div>
          <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Notes (e.g. Oeko-Tex certified, turnaround details)..." className="w-full rounded-xl border border-[#E6E2D8] px-3 py-2 text-xs" />
          <div className="flex justify-end gap-2 text-xs">
            <button type="button" onClick={() => setShowAdd(false)} className="px-3 py-1.5 text-[#6B6860]">Cancel</button>
            <button type="submit" className="rounded-xl bg-[#C96442] px-4 py-2 font-semibold text-white">Save Vendor</button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="mr-1 inline-flex items-center gap-1 text-[#6B6860]">
              <ArrowDownUp className="h-3.5 w-3.5" /> Sort:
            </span>
            {(
              [
                ["distance", "Distance (Nearest)"],
                ["orders", "Most Orders"],
                ["turnaround", "Delivery Time"],
                ["name", "Name (A–Z)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setSortBy(key)}
                className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                  sortBy === key
                    ? "bg-[#141413] text-white"
                    : "border border-[#E6E2D8] bg-white text-[#57534E] hover:text-[#141413]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search vendor, area or contact..."
            className="w-60 rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-1.5 text-xs outline-none focus:border-[#C96442]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {["All", ...localCats].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCat(cat)}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                selectedCat === cat
                  ? "bg-[#C96442] text-white"
                  : "border border-[#E6E2D8] bg-white text-[#57534E] hover:text-[#141413]"
              }`}
            >
              {cat}
            </button>
          ))}
          {canAdd && !addingCat && (
            <button
              type="button"
              onClick={() => setAddingCat(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#D6CEBE] bg-[#FAF9F5] px-3 py-1.5 font-semibold text-[#C96442] transition hover:border-[#C96442] hover:bg-[#FFF5EE]"
            >
              <Plus className="h-3.5 w-3.5" /> Add Category
            </button>
          )}
          {canAdd && addingCat && (
            <form onSubmit={handleAddInlineCategory} className="inline-flex items-center gap-1.5">
              <input
                autoFocus
                value={newCatInput}
                onChange={(e) => setNewCatInput(e.target.value)}
                placeholder="e.g. Mercerizing, Yarn Mill..."
                className="w-44 rounded-lg border border-[#C96442] bg-white px-2.5 py-1 text-xs outline-none"
              />
              <button
                type="submit"
                disabled={catSaving || !newCatInput.trim()}
                className="rounded-lg bg-[#161514] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#C96442] disabled:opacity-40"
              >
                {catSaving ? "..." : "Add"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingCat(false);
                  setNewCatInput("");
                }}
                className="rounded-lg px-2 py-1 text-xs text-[#6B6860] hover:text-[#141413]"
              >
                Cancel
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Single-Column Clean List */}
      <div className="wt-card divide-y divide-[#F4F2ED] overflow-hidden">
        {vendors.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#6B6860]">No vendors match this filter.</div>
        ) : (
          vendors.map((v) => {
            const isOpen = expandedId === v.id;
            return (
              <div key={v.id} className="transition hover:bg-[#FAF9F5]/60">
                <div className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                  <button
                    type="button"
                    onClick={() => (onOpenVendor ? onOpenVendor(v.id) : setExpandedId(isOpen ? null : v.id))}
                    className="group min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#D45628]">
                        {v.category}
                      </span>
                      <span className="text-[16px] font-semibold tracking-[-0.015em] text-[#161514] transition group-hover:text-[#DC5F30]">
                        {v.name}
                      </span>
                      {v.active_styles.length > 0 && (
                        <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                          {v.active_styles.length} active
                        </span>
                      )}
                      {onOpenVendor && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#DC5F30] opacity-0 transition group-hover:opacity-100">
                          View Record <ArrowUpRight className="h-3 w-3" />
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#6B6860]">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-[#C96442]" />
                        {v.address}, {v.city}
                      </span>
                      <span>· Contact: <strong className="font-medium text-[#141413]">{v.contact_person || "Desk"}</strong></span>
                      <span className="tabular-nums">· {v.phone}</span>
                    </div>
                  </button>

                  <div className="flex items-center gap-6 text-xs tabular-nums">
                    <div>
                      <div className="font-semibold text-[#141413]">{v.distance_km} km</div>
                      <div className="text-[11px] text-[#8A857C]">distance</div>
                    </div>
                    <div>
                      <div className="inline-flex items-center gap-1 font-semibold text-[#141413]">
                        <Clock className="h-3 w-3 text-[#C96442]" />
                        {v.avg_turnaround_days}d
                      </div>
                      <div className="text-[11px] text-[#8A857C]">avg delivery</div>
                    </div>
                    <div>
                      <div className="font-semibold text-[#141413]">{v.past_orders_count}</div>
                      <div className="text-[11px] text-[#8A857C]">past orders</div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <a
                      href={`tel:${v.phone}`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#141413] hover:border-[#C96442]"
                    >
                      <Phone className="h-3.5 w-3.5 text-[#C96442]" />
                      Call
                    </a>
                    <a
                      href={v.google_maps_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#C96442] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#B55333]"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      Navigate
                    </a>
                    <button type="button" onClick={() => setExpandedId(isOpen ? null : v.id)} className="rounded-lg p-2 text-[#8A857C] hover:text-[#141413]">
                      {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="space-y-3 border-t border-[#EFECE4] bg-[#FAF9F5] px-5 py-4 text-xs">
                    {v.notes && <p className="text-[#57534E]">{v.notes}</p>}
                    {v.active_styles.length > 0 && (
                      <div>
                        <span className="font-semibold text-[#141413]">Currently assigned styles: </span>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {v.active_styles.map((as) => (
                            <button
                              key={as.style_id}
                              onClick={() => onOpenStyle(as.style_id)}
                              className="rounded-lg border border-[#EAD4C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C96442] hover:bg-[#FBF1EC]"
                            >
                              {as.buyer_name} · {as.style_name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {v.past_orders.length > 0 && (
                      <div className="text-[#57534E]">
                        <span className="font-semibold text-[#141413]">Recent past orders: </span>
                        {v.past_orders.map((po, i) => (
                          <span key={i}>
                            {i > 0 ? " · " : ""}
                            {po.buyer} {po.po_number} ({po.style_name}, {po.date})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
