"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Bell, Calendar, CheckCheck, Sparkles } from "lucide-react";
import type { JarvisMeetingItem, JarvisRadarData, NotificationLogItem } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  isOwner: boolean;
  onOpenStyle: (styleId: number) => void;
  onOpenAlertHistory: () => void;
}

export default function NotificationBellPopover({ isOwner, onOpenStyle, onOpenAlertHistory }: Props) {
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<NotificationLogItem[]>([]);
  const [radar, setRadar] = useState<JarvisRadarData | null>(null);
  const [meetings, setMeetings] = useState<JarvisMeetingItem[]>([]);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listNotifications();
      setLogs((res.logs || []).slice(0, 12));
      if (isOwner) {
        const [r, m] = await Promise.all([api.getJarvisRadar(), api.listJarvisMeetings()]);
        setRadar(r);
        setMeetings((m.meetings || []).filter((x) => x.status === "scheduled").slice(0, 3));
      }
    } catch {
      // ignore
    }
  }, [isOwner]);

  useEffect(() => {
    load();
    const id = setInterval(load, 90_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const unreadCount = logs.filter((l) => l.delivery_status !== "acknowledged").length;
  const riskCount = radar?.risk_count || 0;
  const badgeCount = unreadCount + riskCount;

  const handleAck = async (id: number) => {
    await api.acknowledgeNotification(id);
    load();
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Notifications, Jarvis Proactive Alerts & Upcoming Meetings"
        className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-[#ECEAE4] bg-white/85 text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#161514]"
      >
        <Bell className="h-[17px] w-[17px]" />
        {badgeCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#DC5F30] px-1 text-[9.5px] font-bold text-white ring-2 ring-white">
            {badgeCount > 9 ? "9+" : badgeCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-11 z-50 w-[370px] max-w-[92vw] overflow-hidden rounded-2xl border border-[#E5E0D6] bg-white/96 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-[#EFECE4] px-4 py-3">
            <div className="text-[13px] font-bold text-[#161514]">Live Command Feed</div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenAlertHistory();
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#DC5F30] hover:underline"
            >
              All Alerts
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="max-h-[440px] divide-y divide-[#F2EFE8] overflow-y-auto">
            {/* CEO Jarvis Proactive Risks */}
            {isOwner && radar && radar.alerts.length > 0 && (
              <div className="bg-[#FFF9F6] p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#B84A45]">
                  <Sparkles className="h-3 w-3" />
                  Jarvis Proactive Radar ({radar.alerts.length})
                </div>
                <div className="space-y-1.5">
                  {radar.alerts.slice(0, 2).map((a) => (
                    <div key={a.id} className="rounded-xl border border-[#F2DCD6] bg-white px-3 py-2 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-[#161514]">
                        <AlertTriangle className="h-3 w-3 shrink-0 text-[#B84A45]" />
                        <span className="truncate">{a.title}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-[#6E6A63]">{a.recommendation}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Upcoming CEO Meetings */}
            {isOwner && meetings.length > 0 && (
              <div className="bg-[#F6FAFE] p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#1E5AA8]">
                  <Calendar className="h-3 w-3" />
                  Upcoming CEO Meetings ({meetings.length})
                </div>
                <div className="space-y-1.5">
                  {meetings.map((m) => (
                    <div key={m.id} className="rounded-xl border border-[#DCE6F5] bg-white px-3 py-2 text-xs">
                      <div className="font-semibold text-[#161514]">{m.title}</div>
                      <div className="text-[10.5px] text-[#5B5852]">
                        {m.scheduled_for_ist} · {m.location}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Recent Notifications */}
            {logs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#8C8880]">No alerts logged yet.</div>
            ) : (
              logs.slice(0, 8).map((lg) => (
                <div key={lg.id} className="flex items-start justify-between gap-2 px-4 py-3 text-xs hover:bg-[#FAF9F6]">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#161514]">{lg.title}</div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-[#6E6A63]">{lg.message_body}</p>
                    <div className="mt-1 flex items-center gap-2 text-[10px] text-[#8C8880]">
                      <span>{lg.recipient_name}</span>
                      <span>·</span>
                      <span className="uppercase">{lg.channel}</span>
                      {lg.style_id && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenStyle(lg.style_id!);
                            setOpen(false);
                          }}
                          className="font-semibold text-[#DC5F30] hover:underline"
                        >
                          Open Style →
                        </button>
                      )}
                    </div>
                  </div>
                  {lg.delivery_status !== "acknowledged" && (
                    <button
                      type="button"
                      onClick={() => handleAck(lg.id)}
                      title="Acknowledge"
                      className="shrink-0 rounded-lg border border-[#E5E0D6] bg-white p-1.5 text-[#5B5852] hover:border-[#2F6B4B] hover:text-[#2F6B4B]"
                    >
                      <CheckCheck className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
