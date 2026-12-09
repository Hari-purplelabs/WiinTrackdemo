"use client";

import React, { useMemo, useState } from "react";
import { CalendarOff, Check, GripVertical, Split, UserMinus, UserPlus, X } from "lucide-react";
import type { StyleItem, UserItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";

interface Props {
  users: UserItem[];
  styles: StyleItem[];
  ownerId: number;
  isOwner?: boolean;
  onOpenStyle: (styleId: number) => void;
  onRefresh: () => void;
}

export default function AssignmentsView({ users, styles, ownerId, isOwner = true, onOpenStyle, onRefresh }: Props) {
  const [dragItem, setDragItem] = useState<{ kind: "style" | "merch"; id: number } | null>(null);
  const [banner, setBanner] = useState("");
  const [showHire, setShowHire] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("+91 ");
  const [newRole, setNewRole] = useState<"merchandiser" | "manager">("merchandiser");
  const [newMgrId, setNewMgrId] = useState<number | "">("");

  const [leaveTarget, setLeaveTarget] = useState<UserItem | null>(null);
  const [leaveUntil, setLeaveUntil] = useState("");
  const [coverId, setCoverId] = useState<number | "">("");

  // Multi-Style PO Bulk Split Modal (for both Managers & CEO!)
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [splitPoId, setSplitPoId] = useState<number | null>(null);
  const [splitMerchIds, setSplitMerchIds] = useState<number[]>([]);
  const [splitCounts, setSplitCounts] = useState<Record<number, number>>({});
  const [splitStyleMap, setSplitStyleMap] = useState<Record<number, number>>({});
  const [savingSplit, setSavingSplit] = useState(false);

  const managers = users.filter((u) => u.role === "manager" && u.active);
  const merchandisers = users.filter((u) => u.role === "merchandiser" && u.active);

  // Group active styles by po_id to find all multi-style POs (2+ styles)
  const multiStylePos = useMemo(() => {
    const groups = new Map<number, { po_id: number; buyer_name: string; po_number: string; styles: StyleItem[] }>();
    for (const s of styles) {
      const g = groups.get(s.po_id);
      if (g) {
        g.styles.push(s);
      } else {
        groups.set(s.po_id, { po_id: s.po_id, buyer_name: s.buyer_name, po_number: s.po_number, styles: [s] });
      }
    }
    return Array.from(groups.values())
      .filter((g) => g.styles.length >= 2)
      .sort((a, b) => b.styles.length - a.styles.length);
  }, [styles]);

  const computeBalanced = (total: number, ids: number[]): Record<number, number> => {
    const counts: Record<number, number> = {};
    if (ids.length === 0) return counts;
    const base = Math.floor(total / ids.length);
    const rem = total % ids.length;
    ids.forEach((id, idx) => {
      counts[id] = base + (idx >= ids.length - rem ? 1 : 0);
    });
    return counts;
  };

  const applyCountsToStyles = (poStyles: StyleItem[], ids: number[], counts: Record<number, number>): Record<number, number> => {
    const out: Record<number, number> = {};
    let cursor = 0;
    for (const mid of ids) {
      const c = Math.max(0, Number(counts[mid] || 0));
      for (let i = 0; i < c && cursor < poStyles.length; i += 1) {
        out[poStyles[cursor].id] = mid;
        cursor += 1;
      }
    }
    while (cursor < poStyles.length) {
      out[poStyles[cursor].id] = ids[ids.length - 1] || poStyles[cursor].assigned_merchandiser_id || 0;
      cursor += 1;
    }
    return out;
  };

  const openSplitModal = (targetPoId?: number) => {
    const chosen = multiStylePos.find((p) => p.po_id === targetPoId) || multiStylePos[0];
    if (!chosen) return;
    setSplitPoId(chosen.po_id);
    const existingIds = Array.from(
      new Set(chosen.styles.map((s) => s.assigned_merchandiser_id).filter((id): id is number => Boolean(id)))
    );
    const initIds = existingIds.length >= 2
      ? existingIds
      : merchandisers.slice(0, Math.min(3, merchandisers.length)).map((m) => m.id);
    const initCounts = computeBalanced(chosen.styles.length, initIds);
    const initMap: Record<number, number> = {};
    if (existingIds.length >= 2) {
      for (const s of chosen.styles) initMap[s.id] = s.assigned_merchandiser_id || initIds[0];
      const exactCounts: Record<number, number> = {};
      for (const s of chosen.styles) {
        const m = initMap[s.id];
        exactCounts[m] = (exactCounts[m] || 0) + 1;
      }
      setSplitMerchIds(initIds);
      setSplitCounts(exactCounts);
      setSplitStyleMap(initMap);
    } else {
      setSplitMerchIds(initIds);
      setSplitCounts(initCounts);
      setSplitStyleMap(applyCountsToStyles(chosen.styles, initIds, initCounts));
    }
    setSplitModalOpen(true);
  };

  const handleSaveSplit = async () => {
    const chosen = multiStylePos.find((p) => p.po_id === splitPoId);
    if (!chosen) return;
    setSavingSplit(true);
    try {
      const payloadMap: Record<number, { assigned_merchandiser_id?: number | null; assigned_manager_id?: number | null }> = {};
      for (const s of chosen.styles) {
        const mid = splitStyleMap[s.id];
        const mObj = merchandisers.find((m) => m.id === mid);
        payloadMap[s.id] = {
          assigned_merchandiser_id: mid || null,
          assigned_manager_id: mObj?.manager_id ?? s.assigned_manager_id ?? null,
        };
      }
      const res = await api.splitPoAssignments(chosen.po_id, {
        style_assignments: payloadMap,
        note: `Split across ${splitMerchIds.length} merchandisers from Assignments`,
      });
      setSplitModalOpen(false);
      flash(
        `Updated ${res.updated_styles} style(s) on ${chosen.buyer_name} (${chosen.po_number}) and notified ${res.merchandisers_notified} merchandiser(s).`
      );
      onRefresh();
    } catch (e) {
      flash(`Split failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
    } finally {
      setSavingSplit(false);
    }
  };

  const flash = (t: string) => {
    setBanner(t);
    setTimeout(() => setBanner(""), 4500);
  };

  const dropOnMerch = async (target: UserItem) => {
    if (!dragItem || dragItem.kind !== "style") return;
    await api.updateStyle(dragItem.id, {
      assigned_merchandiser_id: target.id,
      assigned_manager_id: target.manager_id,
      actor_id: ownerId,
      note: `Assigned to ${target.name} via drag-and-drop`,
    });
    flash(`Moved style to ${target.name}.`);
    setDragItem(null);
    onRefresh();
  };

  const dropOnManager = async (targetMgr: UserItem) => {
    if (!dragItem) return;
    if (dragItem.kind === "merch") {
      if (!isOwner) return flash("Only Owner can reorganize manager reporting hierarchy.");
      await api.updateMember(dragItem.id, { manager_id: targetMgr.id });
      flash(`Moved merchandiser under ${targetMgr.name}.`);
    } else {
      await api.updateStyle(dragItem.id, {
        assigned_manager_id: targetMgr.id,
        actor_id: ownerId,
        note: `Moved supervising manager to ${targetMgr.name}`,
      });
      flash(`Updated style manager to ${targetMgr.name}.`);
    }
    setDragItem(null);
    onRefresh();
  };

  const handleHire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    await api.hireMember({
      name: newName,
      email: newEmail,
      phone: newPhone,
      whatsapp_number: newPhone,
      role: newRole,
      manager_id: newRole === "merchandiser" && newMgrId ? Number(newMgrId) : ownerId,
      platform: "android_apk",
    });
    setShowHire(false);
    setNewName("");
    setNewEmail("");
    flash(`Added ${newName} (${newRole}) to the team.`);
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Assignments</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Drag any style onto another merchandiser to rebalance workload, drag staff between managers, or configure leave cover.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {multiStylePos.length > 0 && (
            <button
              type="button"
              onClick={() => openSplitModal()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-4 py-2 text-xs font-semibold text-[#161514] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
            >
              <Split className="h-4 w-4 text-[#DC5F30]" />
              Split Multi-Style PO ({multiStylePos.length})
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => setShowHire(!showHire)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-4 py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.26)] transition hover:brightness-105"
            >
              <UserPlus className="h-4 w-4" />
              Add Person
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div className="rounded-xl border border-[#EAD4C8] bg-[#FBF1EC] px-4 py-3 text-xs font-semibold text-[#C96442]">
          {banner}
        </div>
      )}

      {showHire && isOwner && (
        <form onSubmit={handleHire} className="space-y-3 rounded-2xl border border-[#EAD4C8] bg-white p-5 text-xs">
          <h2 className="font-serif text-lg font-semibold text-[#141413]">Add Manager or Merchandiser</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Full name" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <input required type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="name@wiintrackexports.com" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="+91 Phone" className="rounded-xl border border-[#E6E2D8] px-3 py-2" />
            <select value={newRole} onChange={(e) => setNewRole(e.target.value as "merchandiser" | "manager")} className="rounded-xl border border-[#E6E2D8] px-3 py-2 font-semibold">
              <option value="merchandiser">Merchandiser</option>
              <option value="manager">Manager</option>
            </select>
            {newRole === "merchandiser" && (
              <select value={newMgrId} onChange={(e) => setNewMgrId(e.target.value ? Number(e.target.value) : "")} className="rounded-xl border border-[#E6E2D8] px-3 py-2">
                <option value="">Select manager...</option>
                {managers.map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
              </select>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowHire(false)} className="px-3 py-1.5 text-[#6B6860]">Cancel</button>
            <button type="submit" className="rounded-xl bg-[#C96442] px-4 py-2 font-semibold text-white">Add</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {managers.map((mgr) => {
          const team = merchandisers.filter((m) => m.manager_id === mgr.id);
          return (
            <div
              key={mgr.id}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => dropOnManager(mgr)}
              className="rounded-2xl border border-[#E6E2D8] bg-[#F4F2EC]/70 p-4"
            >
              <div className="mb-3 border-b border-[#E6E2D8] pb-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#C96442]">Team Manager</div>
                <h2 className="font-serif text-lg font-semibold text-[#141413]">{mgr.name}</h2>
                <p className="text-xs text-[#6B6860]">{team.length} merchandisers</p>
              </div>

              <div className="space-y-3">
                {team.map((merch) => {
                  const assigned = styles.filter((s) => s.assigned_merchandiser_id === merch.id);
                  return (
                    <div
                      key={merch.id}
                      draggable={isOwner}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        setDragItem({ kind: "merch", id: merch.id });
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.stopPropagation();
                        dropOnMerch(merch);
                      }}
                      className="rounded-xl border border-[#E6E2D8] bg-white p-3.5 transition hover:border-[#C96442]/60"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          <GripVertical className="mt-0.5 h-4 w-4 cursor-grab text-[#A39E95]" />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-[#141413]">{merch.name}</span>
                              {merch.on_leave && (
                                <span className="rounded bg-[#FBF1EC] px-1.5 py-0.5 text-[10px] font-semibold text-[#C96442]">
                                  Leave → {merch.cover_user_name}
                                </span>
                              )}
                              {merch.push_permission_status === "denied" && (
                                <span className="rounded bg-[#FBF1F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#9E4742]">
                                  Push off
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#6B6860]">
                              {assigned.length} {assigned.length === 1 ? "style" : "styles"} · {merch.on_time_rate_pct}% on-time
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            title="Set temporary leave cover"
                            onClick={() => {
                              setLeaveTarget(merch);
                              setLeaveUntil(merch.on_leave_until ? merch.on_leave_until.slice(0, 10) : "");
                              setCoverId(merch.cover_user_id || "");
                            }}
                            className="rounded-lg p-1.5 text-[#6B6860] hover:bg-[#FBF1EC] hover:text-[#C96442]"
                          >
                            <CalendarOff className="h-3.5 w-3.5" />
                          </button>
                          {isOwner && (
                            <button
                              title="Remove staff member"
                              onClick={async () => {
                                await api.updateMember(merch.id, { active: false });
                                flash(`Removed ${merch.name} from active team.`);
                                onRefresh();
                              }}
                              className="rounded-lg p-1.5 text-[#A39E95] hover:bg-[#FBF1F0] hover:text-[#9E4742]"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 space-y-1.5">
                        {assigned.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-[#E6E2D8] py-2 text-center text-[11px] text-[#A39E95]">
                            Drop a style here
                          </div>
                        ) : (
                          assigned.map((st) => (
                            <div
                              key={st.id}
                              draggable
                              onDragStart={(e) => {
                                e.stopPropagation();
                                setDragItem({ kind: "style", id: st.id });
                              }}
                              onClick={() => onOpenStyle(st.id)}
                              className={`cursor-grab rounded-lg border px-3 py-2 text-xs transition ${
                                st.schedule_state === "late"
                                  ? "border-[#9E4742]/30 bg-[#FBF1F0]/60"
                                  : "border-[#E6E2D8] bg-[#FAF9F5] hover:border-[#C96442]"
                              }`}
                            >
                              <div className="flex items-center justify-between font-semibold text-[#141413]">
                                <span>{st.buyer_name}</span>
                                <span className={st.schedule_state === "late" ? "text-[#9E4742]" : "text-[#3F6951]"}>
                                  {st.schedule_summary}
                                </span>
                              </div>
                              <div className="truncate text-[11px] text-[#57534E]">{st.style_name}</div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Split Multi-Style PO Modal (e.g. split 19 styles -> 6 · 6 · 7 across 3 merchandisers!) */}
      {splitModalOpen && (() => {
        const chosen = multiStylePos.find((p) => p.po_id === splitPoId) || multiStylePos[0];
        if (!chosen) return null;
        const liveCounts: Record<number, number> = {};
        for (const s of chosen.styles) {
          const mid = splitStyleMap[s.id];
          if (mid) liveCounts[mid] = (liveCounts[mid] || 0) + 1;
        }
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#161514]/50 p-4 backdrop-blur-[2px]">
            <div className="wt-card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-[#EFECE4] pb-4">
                <div>
                  <h3 className="text-lg font-semibold text-[#161514]">Split Multi-Style PO Across Merchandisers</h3>
                  <p className="mt-0.5 text-xs text-[#64615B]">
                    Distribute styles evenly (e.g. 6 · 6 · 7) or pick exact counts and fine-tune individual styles.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSplitModalOpen(false)}
                  className="rounded-lg p-1.5 text-[#8C8880] hover:bg-[#FAF9F6] hover:text-[#161514]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
                <div>
                  <label className="font-semibold text-[#5B5852]">Select Multi-Style PO</label>
                  <select
                    value={chosen.po_id}
                    onChange={(e) => openSplitModal(Number(e.target.value))}
                    className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 font-semibold text-[#161514]"
                  >
                    {multiStylePos.map((p) => (
                      <option key={p.po_id} value={p.po_id}>
                        {p.buyer_name} · PO {p.po_number} ({p.styles.length} styles)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="font-semibold text-[#5B5852]">1. Pick Merchandisers</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {merchandisers.map((m) => {
                      const active = splitMerchIds.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            const nextIds = active
                              ? splitMerchIds.filter((id) => id !== m.id)
                              : [...splitMerchIds, m.id];
                            if (nextIds.length === 0) return;
                            const nextCounts = computeBalanced(chosen.styles.length, nextIds);
                            setSplitMerchIds(nextIds);
                            setSplitCounts(nextCounts);
                            setSplitStyleMap(applyCountsToStyles(chosen.styles, nextIds, nextCounts));
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-semibold transition ${
                            active
                              ? "border-[#DC5F30] bg-[#DC5F30] text-white"
                              : "border-[#E6E2D8] bg-white text-[#5B5852] hover:border-[#DC5F30]/50"
                          }`}
                        >
                          {active && <Check className="h-3 w-3" />}
                          {m.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#161514]">
                      2. Style Counts ({chosen.styles.length} total styles)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const balanced = computeBalanced(chosen.styles.length, splitMerchIds);
                        setSplitCounts(balanced);
                        setSplitStyleMap(applyCountsToStyles(chosen.styles, splitMerchIds, balanced));
                      }}
                      className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#DC5F30] hover:bg-[#FFF3EC]"
                    >
                      Auto-Split Evenly ({Object.values(computeBalanced(chosen.styles.length, splitMerchIds)).join(" · ")})
                    </button>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-2.5">
                    {splitMerchIds.map((mid) => {
                      const m = merchandisers.find((u) => u.id === mid);
                      if (!m) return null;
                      return (
                        <div key={mid} className="flex items-center gap-2 rounded-xl border border-[#E6E2D8] bg-white px-3 py-2">
                          <div>
                            <div className="font-semibold text-[#161514]">{m.name}</div>
                            <div className="text-[10px] text-[#8C8880]">Assigned: {liveCounts[mid] || 0}</div>
                          </div>
                          <input
                            type="number"
                            min={0}
                            max={chosen.styles.length}
                            value={splitCounts[mid] ?? 0}
                            onChange={(e) => {
                              const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                              const nextCounts = { ...splitCounts, [mid]: val };
                              setSplitCounts(nextCounts);
                              setSplitStyleMap(applyCountsToStyles(chosen.styles, splitMerchIds, nextCounts));
                            }}
                            className="w-14 rounded-lg border border-[#DAD5CA] px-2 py-1 text-center font-bold tabular-nums"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-2 font-semibold text-[#5B5852]">3. Per-Style Assignment ({chosen.styles.length})</div>
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                    {chosen.styles.map((s, idx) => (
                      <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#EFECE4] bg-white px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="w-5 text-[10px] font-bold text-[#9A968E]">{idx + 1}.</span>
                          {s.thumbnail_url && (
                            <img src={mediaUrl(s.thumbnail_url)} alt={s.style_code} className="h-7 w-7 rounded object-contain bg-[#FAF9F6] p-0.5" />
                          )}
                          <span className="font-semibold text-[#161514]">{s.style_code}</span>
                          <span className="truncate text-[#64615B]">{s.style_name}</span>
                        </div>
                        <select
                          value={splitStyleMap[s.id] || ""}
                          onChange={(e) => {
                            const mid = Number(e.target.value);
                            const nextMap = { ...splitStyleMap, [s.id]: mid };
                            setSplitStyleMap(nextMap);
                            const nextIds = splitMerchIds.includes(mid) ? splitMerchIds : [...splitMerchIds, mid];
                            const nextCounts: Record<number, number> = {};
                            for (const st of chosen.styles) {
                              const mm = nextMap[st.id];
                              if (mm) nextCounts[mm] = (nextCounts[mm] || 0) + 1;
                            }
                            setSplitMerchIds(nextIds);
                            setSplitCounts(nextCounts);
                          }}
                          className="rounded-lg border border-[#E6E2D8] bg-[#FAF9F6] px-2 py-1 text-xs font-semibold text-[#161514]"
                        >
                          {merchandisers.map((m) => (
                            <option key={m.id} value={m.id}>{m.name}</option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2 border-t border-[#EFECE4] pt-4 text-xs">
                <button
                  type="button"
                  onClick={() => setSplitModalOpen(false)}
                  className="rounded-xl border border-[#ECEAE4] bg-white px-4 py-2 font-semibold text-[#5B5852]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingSplit}
                  onClick={handleSaveSplit}
                  className="rounded-xl bg-[#DC5F30] px-5 py-2 font-semibold text-white hover:bg-[#C24F24] disabled:opacity-50"
                >
                  {savingSplit ? "Saving Split..." : "Apply Split & Notify Staff"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {leaveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#E6E2D8] bg-white p-6 shadow-xl">
            <h3 className="font-serif text-xl font-semibold text-[#141413]">Leave Cover — {leaveTarget.name}</h3>
            <p className="mt-1 text-xs text-[#6B6860]">
              Alerts and styles route to the cover person until the return date, then snap back automatically.
            </p>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="font-semibold text-[#57534E]">On leave until (blank to clear)</label>
                <input
                  type="date"
                  value={leaveUntil}
                  onChange={(e) => setLeaveUntil(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2"
                />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">Covering person</label>
                <select
                  value={coverId}
                  onChange={(e) => setCoverId(e.target.value ? Number(e.target.value) : "")}
                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2 font-semibold"
                >
                  <option value="">Choose person...</option>
                  {merchandisers
                    .filter((m) => m.id !== leaveTarget.id)
                    .map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
                </select>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button onClick={() => setLeaveTarget(null)} className="px-3 py-1.5 text-[#6B6860]">Cancel</button>
              <button
                onClick={async () => {
                  await api.setLeaveCover(leaveTarget.id, {
                    on_leave_until: leaveUntil ? `${leaveUntil}T18:00:00Z` : null,
                    cover_user_id: leaveUntil && coverId ? Number(coverId) : null,
                  });
                  setLeaveTarget(null);
                  flash(`Updated leave cover for ${leaveTarget.name}.`);
                  onRefresh();
                }}
                className="rounded-xl bg-[#C96442] px-4 py-2 font-semibold text-white hover:bg-[#B55333]"
              >
                Save Cover
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
