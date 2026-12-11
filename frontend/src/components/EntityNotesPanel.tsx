"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bookmark, MessageSquare, Pin, PinOff, Plus, Send, Sparkles, Trash2 } from "lucide-react";
import type { EntityNoteItem, EntityNotesBundle } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  scopeType: "brand" | "po" | "style";
  scopeKey: string;
  scopeLabel: string;
  canPin: boolean;
  currentUserId?: number;
  isOwner?: boolean;
  compact?: boolean;
}

function fmtTime(iso: string | null): string {
  if (!iso) return "";
  try {
    const norm = /(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
    return new Date(norm).toLocaleString("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function EntityNotesPanel({
  scopeType,
  scopeKey,
  scopeLabel,
  canPin,
  currentUserId,
  isOwner = false,
  compact = false,
}: Props) {
  const [bundle, setBundle] = useState<EntityNotesBundle | null>(null);
  const [showAddDirective, setShowAddDirective] = useState(false);
  const [dirKind, setDirKind] = useState<"meeting_summary" | "directive">("meeting_summary");
  const [dirTitle, setDirTitle] = useState("");
  const [dirBody, setDirBody] = useState("");
  const [commentText, setCommentText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!scopeKey) return;
    try {
      const res = await api.getEntityNotes(scopeType, scopeKey, true);
      setBundle(res);
    } catch {
      // ignore
    }
  }, [scopeType, scopeKey]);

  useEffect(() => {
    load();
  }, [load]);

  const submitDirective = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirBody.trim() || submitting) return;
    setSubmitting(true);
    try {
      await api.createEntityNote({
        scope_type: scopeType,
        scope_key: scopeKey,
        note_kind: dirKind,
        title: dirTitle.trim() || (dirKind === "meeting_summary" ? "Meeting Summary & Key Points" : "Keep in Mind"),
        body: dirBody.trim(),
        pinned: true,
      });
      setDirTitle("");
      setDirBody("");
      setShowAddDirective(false);
      await load();
    } finally {
      setSubmitting(false);
    }
  };

  const submitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim() || submitting) return;
    setSubmitting(true);
    try {
      await api.createEntityNote({
        scope_type: scopeType,
        scope_key: scopeKey,
        note_kind: "comment",
        body: commentText.trim(),
        pinned: false,
      });
      setCommentText("");
      await load();
    } finally {
      setSubmitting(false);
    }
  };

  const togglePin = async (n: EntityNoteItem) => {
    await api.togglePinEntityNote(n.id, !n.pinned);
    load();
  };

  const removeNote = async (id: number) => {
    await api.deleteEntityNote(id);
    load();
  };

  const pinned = bundle?.pinned_directives || [];
  const comments = bundle?.comments || [];

  return (
    <div className={`space-y-3 ${compact ? "" : ""}`}>
      {/* PINNED MEETING SUMMARIES & 'KEEP IN MIND' DIRECTIVES AT THE TOP */}
      {(pinned.length > 0 || canPin) && (
        <div className="rounded-2xl border border-[#EFE0C2] bg-gradient-to-br from-[#FFFDF7] to-[#FFF7E8] p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#FDF0D5] text-[#8E5D0C]">
                <Pin className="h-3.5 w-3.5" />
              </span>
              <div>
                <div className="text-[12.5px] font-bold text-[#161514]">
                  Pinned Meeting Notes & Keep-in-Mind · {scopeLabel}
                </div>
                <div className="text-[10.5px] text-[#7D6E52]">
                  Important decisions & buyer rules visible on top for all Managers & Merchandisers
                </div>
              </div>
            </div>
            {canPin && (
              <button
                type="button"
                onClick={() => setShowAddDirective((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#DC5F30] transition"
              >
                <Plus className="h-3.5 w-3.5" />
                {showAddDirective ? "Close" : "Pin Meeting Note"}
              </button>
            )}
          </div>

          {showAddDirective && (
            <form onSubmit={submitDirective} className="mt-3 space-y-2 rounded-xl border border-[#EADBC0] bg-white/90 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={dirKind}
                  onChange={(e) => setDirKind(e.target.value as "meeting_summary" | "directive")}
                  className="rounded-lg border border-[#E5E0D6] bg-[#FAF8F4] px-2.5 py-1.5 text-[11.5px] font-medium"
                >
                  <option value="meeting_summary">Meeting Summary & Takeaways</option>
                  <option value="directive">Keep in Mind Directive</option>
                </select>
                <input
                  type="text"
                  value={dirTitle}
                  onChange={(e) => setDirTitle(e.target.value)}
                  placeholder="Title (e.g. Woolworth Review — Trims & Lab Test Rule)"
                  className="min-w-[200px] flex-1 rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1.5 text-xs focus:border-[#DC5F30] focus:outline-none"
                />
              </div>
              <textarea
                rows={2}
                value={dirBody}
                onChange={(e) => setDirBody(e.target.value)}
                placeholder="What was discussed and what must merchandisers & managers keep in mind?"
                className="w-full rounded-lg border border-[#E5E0D6] bg-white px-3 py-2 text-xs focus:border-[#DC5F30] focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submitting || !dirBody.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EC7340] to-[#CE5224] px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                >
                  <Pin className="h-3.5 w-3.5" />
                  Pin to Top
                </button>
              </div>
            </form>
          )}

          {pinned.length === 0 ? (
            <p className="mt-2.5 text-[11.5px] text-[#8B7D63]">
              No pinned meeting summaries yet — click <strong>Pin Meeting Note</strong> above or ask Jarvis to pin a meeting summary here.
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {pinned.map((n) => (
                <div
                  key={`${n.id}-${n.inherited_from}`}
                  className="rounded-xl border border-[#EFE2C6] bg-white/90 px-3.5 py-2.5 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#FDF0D5] px-2 py-0.5 text-[10px] font-bold uppercase text-[#8E5D0C]">
                        {n.note_kind === "meeting_summary" ? <Sparkles className="h-2.5 w-2.5" /> : <Bookmark className="h-2.5 w-2.5" />}
                        {n.note_kind === "meeting_summary" ? "Meeting Summary" : "Keep in Mind"}
                      </span>
                      {n.inherited_from && (
                        <span className="rounded-full bg-[#EEF4FA] px-2 py-0.5 text-[10px] font-semibold text-[#1E5AA8]">
                          From {n.inherited_from}
                        </span>
                      )}
                      {n.title && <span className="text-[12.5px] font-bold text-[#161514]">{n.title}</span>}
                    </div>
                    {!n.inherited_from && canPin && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => togglePin(n)}
                          title="Unpin"
                          className="rounded p-1 text-[#8C8880] hover:bg-[#F5F2EB] hover:text-[#161514]"
                        >
                          <PinOff className="h-3 w-3" />
                        </button>
                        {(isOwner || currentUserId === n.author_id) && (
                          <button
                            type="button"
                            onClick={() => removeNote(n.id)}
                            title="Delete"
                            className="rounded p-1 text-[#8C8880] hover:bg-[#FBF1F0] hover:text-[#9E4742]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-[#2B2926]">{n.body}</p>
                  <div className="mt-1.5 text-[10.5px] text-[#8C8880]">
                    Pinned by <strong className="font-semibold text-[#5B5852]">{n.author_name}</strong> ({n.author_role}) · {fmtTime(n.created_at)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* COLLABORATIVE COMMENTS FOR THIS BRAND / PO / STYLE */}
      <div className="rounded-2xl border border-[#EAE6DD] bg-white/80 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[#161514]">
            <MessageSquare className="h-3.5 w-3.5 text-[#DC5F30]" />
            {scopeType === "brand" ? "Brand" : scopeType === "po" ? "PO" : "Style"} Comments ({comments.length})
          </div>
          <span className="text-[10.5px] text-[#8C8880]">Visible to CEO, Manager & Merchandiser</span>
        </div>

        {comments.length > 0 && (
          <div className="mt-2.5 max-h-52 space-y-2 overflow-y-auto pr-1">
            {comments.map((c) => (
              <div key={c.id} className="rounded-xl border border-[#F0ECE4] bg-[#FAF9F6] px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#161514]">
                    {c.author_name}{" "}
                    <span className="ml-1 rounded bg-[#ECE8DF] px-1.5 py-0.5 text-[9.5px] font-medium uppercase text-[#6E6A63]">
                      {c.author_role}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5 text-[10px] text-[#8C8880]">
                    <span>{fmtTime(c.created_at)}</span>
                    {canPin && (
                      <button
                        type="button"
                        onClick={() => togglePin(c)}
                        title="Pin to top"
                        className="rounded p-0.5 hover:bg-white hover:text-[#8E5D0C]"
                      >
                        <Pin className="h-3 w-3" />
                      </button>
                    )}
                    {(isOwner || currentUserId === c.author_id) && (
                      <button
                        type="button"
                        onClick={() => removeNote(c.id)}
                        title="Delete"
                        className="rounded p-0.5 hover:bg-white hover:text-[#9E4742]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-[#2B2926]">{c.body}</p>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={submitComment} className="mt-2.5 flex items-center gap-2">
          <input
            type="text"
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            placeholder={`Add a comment on this ${scopeType}…`}
            className="flex-1 rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-xs focus:border-[#DC5F30] focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting || !commentText.trim()}
            className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-2 text-xs font-semibold text-white hover:bg-[#DC5F30] disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            Post
          </button>
        </form>
      </div>
    </div>
  );
}
