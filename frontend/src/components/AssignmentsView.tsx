"use client";

import React, { useState } from "react";
import { CalendarOff, GripVertical, UserMinus, UserPlus } from "lucide-react";
import type { StyleItem, UserItem } from "@/lib/types";
import { api } from "@/lib/api";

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

  const managers = users.filter((u) => u.role === "manager" && u.active);
  const merchandisers = users.filter((u) => u.role === "merchandiser" && u.active);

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
