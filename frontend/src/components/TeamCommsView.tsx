"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Hash,
  Layers,
  MessageSquare,
  Paperclip,
  Phone,
  PhoneCall,
  Plus,
  Search,
  Send,
  Users,
  X,
} from "lucide-react";
import type { CommsChannel, CommsMessage, StyleItem } from "@/lib/types";
import { api, mediaUrl } from "@/lib/api";
import { useComms } from "@/components/CommsProvider";

interface Props {
  currentUserId: number;
  styles: StyleItem[];
  initialTargetUserId?: number | null;
  initialStyleId?: number | null;
  onOpenStyle: (styleId: number) => void;
  onRefreshParent?: () => void;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

function fmtTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    const sameDay = new Date().toDateString() === dt.toDateString();
    return sameDay
      ? dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : dt.toLocaleDateString([], { day: "numeric", month: "short" });
  } catch {
    return "";
  }
}

export default function TeamCommsView({
  currentUserId,
  styles,
  initialTargetUserId = null,
  initialStyleId = null,
  onOpenStyle,
  onRefreshParent,
}: Props) {
  const {
    channels,
    directory,
    recentCalls,
    onlineUserIds,
    refreshBootstrap,
    startCall,
    subscribeMessages,
  } = useComms();

  const [railTab, setRailTab] = useState<"chats" | "people" | "calls">("chats");
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(null);
  const [activeChannelOverride, setActiveChannelOverride] = useState<CommsChannel | null>(null);
  const [openingUserId, setOpeningUserId] = useState<number | null>(null);
  const [commsError, setCommsError] = useState("");
  const [mobileView, setMobileView] = useState<"list" | "thread">("list");
  const [messages, setMessages] = useState<CommsMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [searchQ, setSearchQ] = useState("");

  // Optional Style & Checkpoint context tagger (update status right from inside chat!)
  const [tagStyleId, setTagStyleId] = useState<number | "">(initialStyleId || "");
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [quickUpdatingId, setQuickUpdatingId] = useState<number | null>(null);

  // Create team group channel modal
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupMembers, setGroupMembers] = useState<number[]>([]);

  const endRef = useRef<HTMLDivElement | null>(null);

  const activeChannel: CommsChannel | null = useMemo(() => {
    if (selectedChannelId) {
      const fromList = channels.find((c) => c.id === selectedChannelId);
      if (fromList) return fromList;
      if (activeChannelOverride && activeChannelOverride.id === selectedChannelId) {
        return activeChannelOverride;
      }
    }
    return channels[0] || null;
  }, [channels, selectedChannelId, activeChannelOverride]);

  // Open direct DM automatically if launched from Style Detail / Jarvis / Team
  useEffect(() => {
    if (!initialTargetUserId || initialTargetUserId === currentUserId) return;
    api
      .commsOpenDm(initialTargetUserId, initialStyleId || null)
      .then((ch) => {
        setActiveChannelOverride(ch);
        setSelectedChannelId(ch.id);
        setMobileView("thread");
        setRailTab("chats");
        if (initialStyleId) setTagStyleId(initialStyleId);
        refreshBootstrap();
      })
      .catch(() => {});
  }, [initialTargetUserId, initialStyleId, currentUserId, refreshBootstrap]);

  // Select first channel once bootstrap loads
  useEffect(() => {
    if (!selectedChannelId && channels.length > 0) {
      setSelectedChannelId(channels[0].id);
    }
  }, [channels, selectedChannelId]);

  const loadMessages = useCallback(async (chId: number) => {
    setLoadingMsgs(true);
    try {
      const res = await api.commsListMessages(chId);
      setMessages(res.messages || []);
      if (res.channel) setActiveChannelOverride(res.channel);
      refreshBootstrap();
    } catch {
      // ignore transient error
    } finally {
      setLoadingMsgs(false);
    }
  }, [refreshBootstrap]);

  useEffect(() => {
    if (activeChannel?.id) {
      loadMessages(activeChannel.id);
    }
  }, [activeChannel?.id, loadMessages]);

  // Subscribe to real-time incoming messages over WebSocket
  useEffect(() => {
    return subscribeMessages((chId, msg) => {
      if (chId === activeChannel?.id) {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      }
    });
  }, [activeChannel?.id, subscribeMessages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSelectChannel = (ch: CommsChannel) => {
    setCommsError("");
    setActiveChannelOverride(ch);
    setSelectedChannelId(ch.id);
    setMobileView("thread");
  };

  const handleOpenDm = async (userId: number) => {
    if (openingUserId === userId) return;
    setCommsError("");
    setOpeningUserId(userId);
    try {
      // If DM already exists in channels, switch immediately for zero perceived latency
      const existing = channels.find((c) => c.kind === "dm" && c.peer_user?.id === userId);
      if (existing) {
        setActiveChannelOverride(existing);
        setSelectedChannelId(existing.id);
        setMobileView("thread");
        setRailTab("chats");
        setSearchQ("");
        return;
      }
      const ch = await api.commsOpenDm(userId);
      setActiveChannelOverride(ch);
      setSelectedChannelId(ch.id);
      setMobileView("thread");
      setRailTab("chats");
      setSearchQ("");
      refreshBootstrap();
    } catch (e) {
      setCommsError(
        `Could not open conversation (${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")})`
      );
    } finally {
      setOpeningUserId(null);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel || !draft.trim() || sending) return;
    setSending(true);
    try {
      const sent = await api.commsSendMessage(activeChannel.id, {
        body: draft.trim(),
        linked_style_id: tagStyleId ? Number(tagStyleId) : null,
      });
      setMessages((prev) => (prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]));
      setDraft("");
      setTagMenuOpen(false);
      refreshBootstrap();
    } finally {
      setSending(false);
    }
  };

  const handleUploadAttachment = async (file: File | null) => {
    if (!file || !activeChannel) return;
    setUploading(true);
    try {
      const sent = await api.commsUploadAttachment(
        activeChannel.id,
        file,
        draft.trim(),
        tagStyleId ? Number(tagStyleId) : null
      );
      setMessages((prev) => (prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]));
      setDraft("");
      refreshBootstrap();
    } finally {
      setUploading(false);
    }
  };

  const handleQuickCheckpoint = async (
    checkpointId: number,
    action: "start" | "mark_sent" | "approve" | "log_reason"
  ) => {
    if (!activeChannel) return;
    setQuickUpdatingId(checkpointId);
    try {
      const res = await api.commsQuickCheckpoint(activeChannel.id, { checkpoint_id: checkpointId, action });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      onRefreshParent?.();
    } finally {
      setQuickUpdatingId(null);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    const ch = await api.commsCreateChannel(groupName.trim(), groupMembers);
    setGroupName("");
    setGroupMembers([]);
    setNewGroupOpen(false);
    await refreshBootstrap();
    setSelectedChannelId(ch.id);
    setRailTab("chats");
  };

  const filteredChannels = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter((c) => c.name.toLowerCase().includes(q));
  }, [channels, searchQ]);

  const filteredDirectory = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return directory;
    return directory.filter(
      (u) => u.name.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
    );
  }, [directory, searchQ]);

  // People in directory who do NOT already have an open DM channel (shown right inside Chats tab too!)
  const remainingDirectory = useMemo(() => {
    const dmPeerIds = new Set(
      channels.filter((c) => c.kind === "dm" && c.peer_user).map((c) => c.peer_user!.id)
    );
    return filteredDirectory.filter((u) => !dmPeerIds.has(u.id));
  }, [channels, filteredDirectory]);

  const peerIsOnline =
    activeChannel?.peer_user ? onlineUserIds.includes(activeChannel.peer_user.id) : false;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold tracking-[-0.025em] text-[#161514]">
            Team Messages &amp; Voice Calls
          </h1>
          <p className="mt-0.5 text-xs text-[#7E7A72]">
            Chat, voice-call your team live in-app, share proofs, and update style checkpoints without switching apps.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setNewGroupOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#DC5F30]"
        >
          <Plus className="h-3.5 w-3.5" />
          New Team Channel
        </button>
      </div>

      {commsError && (
        <div className="rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0] px-4 py-2.5 text-xs font-medium text-[#9E4742]">
          {commsError}
        </div>
      )}

      {/* Main Split Glass Workspace — Strict min-h-0 & Full-Height Scrolling on Desktop + Clean Mobile View Switch */}
      <div className="wt-card flex h-[min(76vh,700px)] flex-col overflow-hidden lg:grid lg:grid-cols-12 lg:grid-rows-1">
        {/* LEFT RAIL: Channels / People / Call Log */}
        <div
          className={`${
            mobileView === "list" ? "flex" : "hidden lg:flex"
          } h-full min-h-0 flex-1 flex-col overflow-hidden border-[#E6E2D8]/70 lg:col-span-4 lg:border-r`}
        >
          <div className="shrink-0 space-y-2.5 border-b border-[#E6E2D8]/65 p-3">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#F4F2EC]/80 p-1 text-[11px] font-semibold">
              {(
                [
                  ["chats", "Chats"],
                  ["people", `People (${directory.length})`],
                  ["calls", "Calls"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRailTab(k)}
                  className={`rounded-lg py-1.5 transition ${
                    railTab === k ? "bg-white text-[#161514] shadow-2xs" : "text-[#6E6A63]"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9A968E]" />
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search any person or channel…"
                className="w-full rounded-xl border border-[#E6E2D8] bg-white/75 py-1.5 pl-8 pr-7 text-xs outline-none focus:border-[#DC5F30]"
              />
              {searchQ && (
                <button
                  type="button"
                  onClick={() => setSearchQ("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8C8880] hover:text-[#161514]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2">
            {railTab === "chats" && (
              <>
                {filteredChannels.map((ch) => {
                  const isSel = activeChannel?.id === ch.id;
                  const isOnline = ch.peer_user ? onlineUserIds.includes(ch.peer_user.id) : false;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => handleSelectChannel(ch)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl px-3 py-2.5 text-left transition ${
                        isSel ? "bg-[#FFF3EC] ring-1 ring-[#DC5F30]/30" : "hover:bg-white/65"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#161514] text-xs font-bold text-white">
                          {ch.kind === "group" ? <Hash className="h-4 w-4" /> : initials(ch.name)}
                          {ch.kind === "dm" && (
                            <span
                              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                                isOnline ? "bg-[#34B772]" : "bg-[#B8B4AC]"
                              }`}
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-[#161514]">{ch.name}</div>
                          <div className="truncate text-[11px] text-[#7A756D]">
                            {ch.last_message
                              ? ch.last_message.body
                              : ch.kind === "group"
                                ? "Team broadcast channel"
                                : "Start a conversation"}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="text-[10px] text-[#8C8880]">
                          {fmtTime(ch.last_message_at)}
                        </span>
                        {ch.unread_count > 0 && (
                          <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#DC5F30] px-1 text-[9.5px] font-bold text-white">
                            {ch.unread_count}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}

                {/* Team Directory right inside Chats tab so every staff member (e.g. Ravi) is 1 click away! */}
                {remainingDirectory.length > 0 && (
                  <div className="pt-2">
                    <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8C8880]">
                      Team Members ({remainingDirectory.length})
                    </div>
                    <div className="space-y-1">
                      {remainingDirectory.map((u) => {
                        const isOnline = onlineUserIds.includes(u.id);
                        const isOpening = openingUserId === u.id;
                        return (
                          <div
                            key={`dir-${u.id}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => handleOpenDm(u.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handleOpenDm(u.id);
                              }
                            }}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl px-3 py-2 transition hover:bg-white/75 ${
                              isOpening ? "bg-[#FFF3EC] opacity-80" : ""
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#F0804B] to-[#C84E21] text-[11px] font-bold text-white">
                                {initials(u.name)}
                                <span
                                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                                    isOnline ? "bg-[#34B772]" : "bg-[#B8B4AC]"
                                  }`}
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-[#161514]">
                                  {u.name}
                                </div>
                                <div className="text-[10px] capitalize text-[#7A756D]">
                                  {isOpening ? "Opening chat…" : `${u.role} · ${isOnline ? "Online" : "Offline"}`}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                startCall(u.id, u.name, u.phone);
                              }}
                              title={`Voice call ${u.name}`}
                              className="shrink-0 rounded-xl bg-[#EDF5F0] p-1.5 text-[#2A7F54] transition hover:bg-[#2A7F54] hover:text-white"
                            >
                              <PhoneCall className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {filteredChannels.length === 0 && remainingDirectory.length === 0 && (
                  <div className="p-6 text-center text-xs text-[#8C8880]">
                    No team member or channel matches &ldquo;{searchQ}&rdquo;.
                  </div>
                )}
              </>
            )}

            {railTab === "people" && (
              <>
                {filteredDirectory.map((u) => {
                  const isOnline = onlineUserIds.includes(u.id);
                  const isOpening = openingUserId === u.id;
                  const isActivePeer = activeChannel?.peer_user?.id === u.id;
                  return (
                    <div
                      key={u.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpenDm(u.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleOpenDm(u.id);
                        }
                      }}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl px-3 py-2.5 transition ${
                        isActivePeer
                          ? "bg-[#FFF3EC] ring-1 ring-[#DC5F30]/30"
                          : "hover:bg-white/75"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#F0804B] to-[#C84E21] text-xs font-bold text-white">
                          {initials(u.name)}
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                              isOnline ? "bg-[#34B772]" : "bg-[#B8B4AC]"
                            }`}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-[#161514]">{u.name}</div>
                          <div className="text-[10.5px] capitalize text-[#7A756D]">
                            {isOpening ? "Opening chat…" : `${u.role} · ${isOnline ? "Online now" : "Offline"}`}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenDm(u.id);
                          }}
                          title={`Message ${u.name}`}
                          className="rounded-xl border border-[#E6E2D8] bg-white p-1.5 text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startCall(u.id, u.name, u.phone);
                          }}
                          title={`Start In-App Voice Call with ${u.name}`}
                          className="rounded-xl bg-[#2A7F54] p-1.5 text-white hover:brightness-110"
                        >
                          <PhoneCall className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {filteredDirectory.length === 0 && (
                  <div className="p-6 text-center text-xs text-[#8C8880]">
                    No person found matching &ldquo;{searchQ}&rdquo;.
                  </div>
                )}
              </>
            )}

            {railTab === "calls" && (
              <div className="space-y-1.5 p-1">
                {recentCalls.length === 0 ? (
                  <div className="rounded-xl p-6 text-center text-xs text-[#8C8880]">
                    No in-app calls yet. Tap the green call button next to any team member.
                  </div>
                ) : (
                  recentCalls.map((c) => {
                    const isOut = c.caller_id === currentUserId;
                    const peerId = isOut ? c.callee_id : c.caller_id;
                    const peerName = isOut ? c.callee_name : c.caller_name;
                    return (
                      <div
                        key={c.id}
                        className="flex items-start justify-between gap-2 rounded-2xl border border-[#ECEAE4] bg-white/70 p-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[#161514]">{peerName}</div>
                          <div className="text-[10.5px] text-[#7A756D]">
                            {isOut ? "Outgoing" : "Incoming"} · {c.status}
                            {c.duration_sec > 0 ? ` · ${Math.floor(c.duration_sec / 60)}m ${c.duration_sec % 60}s` : ""}
                          </div>
                          {c.notes && (
                            <div className="mt-1 rounded-lg bg-[#FAF9F6] px-2 py-1 text-[10.5px] text-[#3D3A36]">
                              {c.notes}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => startCall(peerId, peerName)}
                          className="shrink-0 rounded-xl bg-[#EDF5F0] p-1.5 text-[#2A7F54] hover:bg-[#2A7F54] hover:text-white"
                        >
                          <Phone className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT PANE: Active Conversation & Inline Checkpoint Actions */}
        <div
          className={`${
            mobileView === "thread" ? "flex" : "hidden lg:flex"
          } h-full min-h-0 flex-1 flex-col overflow-hidden lg:col-span-8`}
        >
          {activeChannel ? (
            <>
              {/* Channel Header */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E6E2D8]/65 px-4 py-3.5 sm:px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMobileView("list")}
                    className="rounded-xl border border-[#E6E2D8] bg-white/80 p-1.5 text-[#161514] lg:hidden"
                    title="Back to chats"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#161514] text-xs font-bold text-white">
                    {activeChannel.kind === "group" ? <Users className="h-4 w-4" /> : initials(activeChannel.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-[#161514]">{activeChannel.name}</div>
                    <div className="text-[11px] text-[#7A756D]">
                      {activeChannel.kind === "dm" && activeChannel.peer_user
                        ? `${activeChannel.peer_user.role} · ${peerIsOnline ? "Online in Wiintrack" : "Offline"}`
                        : `${activeChannel.member_ids.length} members`}
                    </div>
                  </div>
                </div>

                {activeChannel.peer_user && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        startCall(
                          activeChannel.peer_user!.id,
                          activeChannel.peer_user!.name,
                          activeChannel.peer_user!.phone,
                          tagStyleId ? Number(tagStyleId) : activeChannel.linked_style_id
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#2A7F54] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:brightness-110"
                    >
                      <PhoneCall className="h-3.5 w-3.5" />
                      Voice Call
                    </button>
                    {activeChannel.peer_user.phone && (
                      <a
                        href={`tel:${activeChannel.peer_user.phone}`}
                        title="GSM Phone Fallback"
                        className="rounded-xl border border-[#E6E2D8] bg-white/80 p-2 text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        <Phone className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* Messages Feed */}
              <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                {loadingMsgs && messages.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#8C8880]">Loading conversation…</div>
                ) : messages.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#8C8880]">
                    No messages yet — send a message, link a style, or tap Voice Call above.
                  </div>
                ) : (
                  messages.map((m) => {
                    const isMine = m.sender_id === currentUserId;
                    if (m.message_type === "call_event") {
                      return (
                        <div key={m.id} className="flex justify-center">
                          <div className="inline-flex items-center gap-2 rounded-full border border-[#E6E2D8] bg-white/75 px-3.5 py-1 text-[11px] font-medium text-[#5B5852]">
                            <PhoneCall className="h-3 w-3 text-[#2A7F54]" />
                            <span>
                              <strong>{m.sender_name}:</strong> {m.body}
                            </span>
                            <span className="text-[10px] text-[#9A968E]">{fmtTime(m.created_at)}</span>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={m.id} className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}>
                        {!isMine && (
                          <div className="mb-0.5 px-1 text-[10px] font-semibold text-[#7A756D]">
                            {m.sender_name}
                          </div>
                        )}
                        <div
                          className={`max-w-[82%] space-y-2 rounded-2xl px-3.5 py-2.5 text-[13px] ${
                            m.message_type === "status_action"
                              ? "border border-[#C6DBCC] bg-[#EDF5F0] text-[#1F5B3B]"
                              : isMine
                                ? "rounded-br-md bg-[#161514] text-white"
                                : "rounded-bl-md border border-[#E6E2D8] bg-white/85 text-[#161514]"
                          }`}
                        >
                          {m.body && <div className="leading-relaxed whitespace-pre-wrap">{m.body}</div>}

                          {m.attachment_url && (
                            <a
                              href={mediaUrl(m.attachment_url)}
                              target="_blank"
                              rel="noreferrer"
                              className="block overflow-hidden rounded-xl border border-black/10"
                            >
                              {/\.(png|jpe?g|webp|gif)$/i.test(m.attachment_name || m.attachment_url) ? (
                                <img
                                  src={mediaUrl(m.attachment_url)}
                                  alt={m.attachment_name}
                                  className="max-h-52 w-auto object-contain"
                                />
                              ) : (
                                <div className="flex items-center gap-2 bg-white/90 px-3 py-2 text-xs font-semibold text-[#161514]">
                                  <Paperclip className="h-3.5 w-3.5 text-[#DC5F30]" />
                                  {m.attachment_name || "View Attachment"}
                                </div>
                              )}
                            </a>
                          )}

                          {/* Linked Style Context + Inline 1-Click Checkpoint Status Update */}
                          {m.linked_style && (
                            <div
                              className={`rounded-xl border p-2.5 text-xs ${
                                isMine
                                  ? "border-white/15 bg-white/10 text-white"
                                  : "border-[#E6E2D8] bg-[#FAF9F6] text-[#161514]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 font-semibold truncate">
                                  <Layers className="h-3.5 w-3.5 shrink-0 text-[#DC5F30]" />
                                  <span className="truncate">
                                    {m.linked_style.buyer_name} · {m.linked_style.style_name}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onOpenStyle(m.linked_style!.id)}
                                  className="shrink-0 text-[10.5px] font-semibold text-[#DC5F30] hover:underline"
                                >
                                  Open →
                                </button>
                              </div>
                              {m.linked_checkpoint && (
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-black/10 pt-2">
                                  <span className="text-[11px] opacity-85">
                                    Stage: <strong>{m.linked_checkpoint.stage_label}</strong> ({m.linked_checkpoint.status})
                                  </span>
                                  {m.linked_checkpoint.status !== "approved" && (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={quickUpdatingId === m.linked_checkpoint.id}
                                        onClick={() => handleQuickCheckpoint(m.linked_checkpoint!.id, "mark_sent")}
                                        className="rounded-lg bg-[#DC5F30] px-2 py-0.5 text-[10px] font-semibold text-white"
                                      >
                                        Mark Sent
                                      </button>
                                      <button
                                        type="button"
                                        disabled={quickUpdatingId === m.linked_checkpoint.id}
                                        onClick={() => handleQuickCheckpoint(m.linked_checkpoint!.id, "approve")}
                                        className="inline-flex items-center gap-0.5 rounded-lg bg-[#2A7F54] px-2 py-0.5 text-[10px] font-semibold text-white"
                                      >
                                        <CheckCircle2 className="h-2.5 w-2.5" />
                                        Approve
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          <div
                            className={`text-right text-[9.5px] ${
                              isMine ? "text-white/55" : "text-[#8C8880]"
                            }`}
                          >
                            {fmtTime(m.created_at)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={endRef} />
              </div>

              {/* Composer with Style Tagging & File Attachment */}
              <div className="shrink-0 border-t border-[#E6E2D8]/65 bg-white/45 p-3">
                {tagMenuOpen && (
                  <div className="mb-2 flex items-center gap-2 rounded-xl border border-[#E6E2D8] bg-white/90 px-3 py-2 text-xs">
                    <Layers className="h-3.5 w-3.5 text-[#DC5F30]" />
                    <select
                      value={tagStyleId}
                      onChange={(e) => setTagStyleId(e.target.value ? Number(e.target.value) : "")}
                      className="flex-1 bg-transparent font-medium outline-none"
                    >
                      <option value="">No style tagged</option>
                      {styles.slice(0, 60).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.buyer_name} · {s.style_name} (PO {s.po_number})
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => setTagMenuOpen(false)} className="text-[#8C8880]">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <form onSubmit={handleSend} className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTagMenuOpen((v) => !v)}
                    title="Tag a Style in this message"
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
                      tagStyleId
                        ? "border-[#DC5F30] bg-[#FFF3EC] text-[#DC5F30]"
                        : "border-[#E6E2D8] bg-white/80 text-[#5B5852] hover:text-[#161514]"
                    }`}
                  >
                    <Layers className="h-4 w-4" />
                  </button>
                  <label
                    title="Attach photo or PDF proof"
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E6E2D8] bg-white/80 text-[#5B5852] hover:text-[#161514]"
                  >
                    <Paperclip className="h-4 w-4" />
                    <input
                      type="file"
                      disabled={uploading}
                      className="hidden"
                      onChange={(e) => {
                        handleUploadAttachment(e.target.files?.[0] || null);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={`Message ${activeChannel.name}…`}
                    className="h-9 flex-1 rounded-xl border border-[#E6E2D8] bg-white/90 px-3 text-xs outline-none focus:border-[#DC5F30]"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#161514] text-white transition hover:bg-[#DC5F30] disabled:opacity-35"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-[#8C8880]">
              <Clock className="h-7 w-7 text-[#C4BFB5]" />
              <div className="mt-2 font-semibold text-[#161514]">Select a conversation or team member</div>
            </div>
          )}
        </div>
      </div>

      {/* New Group Channel Modal */}
      {newGroupOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
          onClick={() => setNewGroupOpen(false)}
        >
          <form
            onSubmit={handleCreateGroup}
            onClick={(e) => e.stopPropagation()}
            className="wt-card w-full max-w-md space-y-4 p-5 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#161514]">Create Team Channel</h3>
              <button type="button" onClick={() => setNewGroupOpen(false)}>
                <X className="h-4 w-4 text-[#8C8880]" />
              </button>
            </div>
            <input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="e.g. Managers Sync, Woolworth Urgent…"
              className="w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs outline-none focus:border-[#DC5F30]"
              required
            />
            <div className="max-h-48 space-y-1.5 overflow-y-auto">
              {directory.map((u) => (
                <label
                  key={u.id}
                  className="flex cursor-pointer items-center gap-2 rounded-xl border border-[#ECEAE4] bg-white/75 px-3 py-2"
                >
                  <input
                    type="checkbox"
                    checked={groupMembers.includes(u.id)}
                    onChange={(e) =>
                      setGroupMembers((prev) =>
                        e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                      )
                    }
                    className="accent-[#DC5F30]"
                  />
                  <span className="font-semibold text-[#161514]">{u.name}</span>
                  <span className="text-[10.5px] capitalize text-[#8C8880]">({u.role})</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewGroupOpen(false)}
                className="rounded-xl border border-[#E6E2D8] bg-white px-4 py-2 font-semibold text-[#5B5852]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#161514] px-4 py-2 font-semibold text-white hover:bg-[#DC5F30]"
              >
                Create Channel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
