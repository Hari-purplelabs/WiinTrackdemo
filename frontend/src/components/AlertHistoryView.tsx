"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Bell, CheckCheck, Download, Mail, MessageCircle, PhoneCall, RefreshCw } from "lucide-react";
import type { NotificationLogItem, UserItem } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  users: UserItem[];
  onOpenStyle?: (styleId: number) => void;
  onRefreshParent: () => void;
}

const EVENT_BADGES: Record<string, { label: string; cls: string }> = {
  stage_lagging: { label: "Overdue Alarm", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  silent_risk_24h: { label: "Not Started · Due <24h", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  due_soon_reminder: { label: "Due Soon", cls: "bg-[#FEF9EC] text-[#B45309]" },
  owner_ask_reason: { label: "Owner Follow-Up", cls: "bg-[#FBF1EC] text-[#C96442]" },
  delay_reason_received: { label: "Delay Reason", cls: "bg-[#FEF9EC] text-[#B45309]" },
  sample_rejected: { label: "Buyer Rejected", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  shade_rejected: { label: "Shade Rejected", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  sample_sent: { label: "Sample Sent", cls: "bg-[#FBF1EC] text-[#C96442]" },
  test_sample_sent: { label: "Test Sample Sent", cls: "bg-[#EDF3EE] text-[#3F6951]" },
  stage_completed: { label: "Approved / Done", cls: "bg-[#EDF3EE] text-[#3F6951]" },
  production_handoff: { label: "Production Handoff", cls: "bg-[#EDF3EE] text-[#3F6951]" },
  external_followup: { label: "Buyer/Lab Follow-Up", cls: "bg-[#FEF9EC] text-[#B45309]" },
  order_assigned: { label: "New Order", cls: "bg-[#F4F2EC] text-[#141413]" },
  style_reassigned: { label: "Reassigned", cls: "bg-[#F4F2EC] text-[#141413]" },
  buyer_input_received: { label: "Buyer Input Recd", cls: "bg-[#EDF3EE] text-[#3F6951]" },
  revision_diff_alert: { label: "PO Revision", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  push_off_watchdog: { label: "Phone Alerts Off", cls: "bg-[#FBF1F0] text-[#9E4742]" },
  morning_brief: { label: "Morning Brief", cls: "bg-[#F4F2EC] text-[#57534E]" },
  meeting_scheduled: { label: "Meeting Scheduled", cls: "bg-[#EEF4FA] text-[#1E5AA8]" },
  meeting_reminder: { label: "Meeting Reminder", cls: "bg-[#FEF9EC] text-[#B45309]" },
  meeting_cancelled: { label: "Meeting Cancelled", cls: "bg-[#F4F2EC] text-[#7A756D]" },
  jarvis_ceo_call: { label: "CEO Call Bridge", cls: "bg-[#FBF1EC] text-[#C96442]" },
  ceo_quick_task: { label: "CEO Quick Task", cls: "bg-[#FEF9EC] text-[#B45309]" },
  ceo_quick_task_done: { label: "Task Completed", cls: "bg-[#EDF3EE] text-[#3F6951]" },
  handover_assigned: { label: "Handover Classroom", cls: "bg-[#EEF4FA] text-[#1E5AA8]" },
  handover_completed: { label: "Handover Signed Off", cls: "bg-[#EDF3EE] text-[#3F6951]" },
};

function fmtIst(iso: string | null): string {
  if (!iso) return "—";
  try {
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
    return (
      new Date(normalized).toLocaleString("en-GB", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }) + " IST"
    );
  } catch {
    return iso;
  }
}

export default function AlertHistoryView({ users, onOpenStyle, onRefreshParent }: Props) {
  const [logs, setLogs] = useState<NotificationLogItem[]>([]);
  const [channel, setChannel] = useState("");
  const [recipientId, setRecipientId] = useState<number | "">("");
  const [eventFilter, setEventFilter] = useState("");
  const [running, setRunning] = useState(false);

  const load = async () => {
    const res = await api.listNotifications(channel || undefined, recipientId ? Number(recipientId) : undefined);
    setLogs(res.logs);
  };

  useEffect(() => {
    load();
  }, [channel, recipientId]);

  const filteredLogs = useMemo(() => {
    if (!eventFilter) return logs;
    if (eventFilter === "overdue") return logs.filter((l) => ["stage_lagging", "owner_ask_reason", "push_off_watchdog", "jarvis_ceo_call"].includes(l.event_type));
    if (eventFilter === "due_soon") return logs.filter((l) => ["silent_risk_24h", "due_soon_reminder", "external_followup", "meeting_reminder"].includes(l.event_type));
    if (eventFilter === "samples") return logs.filter((l) => ["sample_sent", "test_sample_sent", "stage_completed", "production_handoff"].includes(l.event_type));
    if (eventFilter === "rejections") return logs.filter((l) => ["sample_rejected", "shade_rejected", "revision_diff_alert", "delay_reason_received"].includes(l.event_type));
    if (eventFilter === "briefs") return logs.filter((l) => ["morning_brief", "order_assigned", "style_reassigned", "buyer_input_received", "meeting_scheduled", "meeting_cancelled", "ceo_quick_task", "ceo_quick_task_done", "handover_assigned", "handover_completed"].includes(l.event_type));
    return logs;
  }, [logs, eventFilter]);

  const icon = (ch: string) => {
    if (ch === "whatsapp") return <MessageCircle className="h-3.5 w-3.5 text-[#3F6951]" />;
    if (ch === "voice_call") return <PhoneCall className="h-3.5 w-3.5 text-[#C96442]" />;
    if (ch === "email") return <Mail className="h-3.5 w-3.5 text-[#141413]" />;
    return <Bell className="h-3.5 w-3.5 text-[#C96442]" />;
  };

  const unackCount = logs.filter((l) => l.delivery_status !== "acknowledged").length;
  const overdueAlertCount = logs.filter((l) => ["stage_lagging", "owner_ask_reason", "silent_risk_24h"].includes(l.event_type)).length;
  const blockedPushCount = logs.filter((l) => l.delivery_status === "failed").length;
  const liveDeliveredCount = logs.filter((l) => l.delivery_mode === "live").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Alert History</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Timely alarms, sample updates, morning briefs, and delivery proof across App Push, WhatsApp, Email, and IVR.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} className="rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-medium">
            <option value="">All alert types</option>
            <option value="overdue">Overdue & Escalations</option>
            <option value="due_soon">Due Soon & Buyer Follow-Up</option>
            <option value="samples">Samples Sent & Approved</option>
            <option value="rejections">Rejections, Delays & Revisions</option>
            <option value="briefs">Morning Briefs & Assignments</option>
          </select>
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className="rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-medium">
            <option value="">All channels</option>
            <option value="app_push">App push</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="email">Email</option>
            <option value="voice_call">Voice call</option>
          </select>
          <select
            value={recipientId}
            onChange={(e) => setRecipientId(e.target.value ? Number(e.target.value) : "")}
            className="rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-medium"
          >
            <option value="">All people</option>
            {users.map((u) => (<option key={u.id} value={u.id}>{u.name}</option>))}
          </select>
          <a
            href={api.alertHistoryCsvUrl()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2 font-semibold text-[#141413] hover:border-[#C96442]"
          >
            <Download className="h-3.5 w-3.5 text-[#C96442]" />
            Export CSV
          </a>
          <button
            disabled={running}
            onClick={async () => {
              setRunning(true);
              await api.runEscalationSweep();
              await load();
              onRefreshParent();
              setRunning(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#C96442] px-3.5 py-2 font-semibold text-white hover:bg-[#B55333]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
            Run Check Now
          </button>
        </div>
      </div>

      {/* Live Alert Health & Delivery Summary Strip */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="wt-hero-glass p-4">
          <div className="text-[11px] font-medium text-[#64615B]">Alerts Logged (Recent)</div>
          <div className="mt-1.5 text-2xl font-bold text-[#161514] tabular-nums">{logs.length}</div>
          <div className="mt-1 text-[11px] text-[#8C8880]">{unackCount} awaiting acknowledgment</div>
        </div>
        <div className="wt-hero-glass p-4">
          <div className="text-[11px] font-medium text-[#64615B]">Overdue &amp; Due-Soon Alarms</div>
          <div className="mt-1.5 text-2xl font-bold text-[#C25427] tabular-nums">{overdueAlertCount}</div>
          <div className="mt-1 text-[11px] text-[#8C8880]">1h Push → 2h WA → 6h Mgr → 7h IVR</div>
        </div>
        <div className="wt-hero-glass p-4">
          <div className="text-[11px] font-medium text-[#64615B]">Blocked Push Devices</div>
          <div className="mt-1.5 text-2xl font-bold text-[#9E4742] tabular-nums">{blockedPushCount}</div>
          <div className="mt-1 text-[11px] text-[#8C8880]">Auto-routed via WhatsApp &amp; IVR</div>
        </div>
        <div className="wt-hero-glass p-4">
          <div className="text-[11px] font-medium text-[#64615B]">Dispatch Mode</div>
          <div className="mt-1.5 text-lg font-bold text-[#2F5941]">
            {liveDeliveredCount > 0 ? `${liveDeliveredCount} Live Sent` : "In-App + Sandbox"}
          </div>
          <div className="mt-1 text-[11px] text-[#8C8880]">
            {liveDeliveredCount > 0 ? "External WhatsApp/SMTP/IVR active" : "Add WhatsApp/SMTP keys in Settings for live push"}
          </div>
        </div>
      </div>

      <div className="wt-card overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#F2F0EB] text-[10px] font-semibold uppercase tracking-wider text-[#9A968E]">
              <th className="px-5 py-3.5">Time (IST)</th>
              <th className="px-4 py-3.5">Channel</th>
              <th className="px-4 py-3.5">Recipient</th>
              <th className="px-4 py-3.5">Alert & Status</th>
              <th className="px-4 py-3.5">Proof of Delivery</th>
              <th className="px-4 py-3.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFECE4]">
            {filteredLogs.map((n) => {
              const badge = EVENT_BADGES[n.event_type] || { label: n.event_type.replace(/_/g, " "), cls: "bg-[#F4F2EC] text-[#57534E]" };
              return (
                <tr key={n.id} className="hover:bg-[#FAF9F5]/60">
                  <td className="whitespace-nowrap px-5 py-3.5 tabular-nums text-[#6B6860]">{fmtIst(n.sent_at)}</td>
                  <td className="px-4 py-3.5">
                    <span className="inline-flex items-center gap-1.5 font-semibold capitalize text-[#141413]">
                      {icon(n.channel)}
                      {n.channel.replace("_", " ")}
                    </span>
                    {n.delivery_mode === "simulated_no_credentials" && (
                      <div className="mt-0.5 text-[10px] text-[#8A857C]">Sandbox mode (add API key)</div>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="font-semibold text-[#141413]">{n.recipient_name}</div>
                    <div className="text-[11px] capitalize text-[#6B6860]">{n.recipient_role}</div>
                  </td>
                  <td className="max-w-lg px-4 py-3.5">
                    <div className="mb-1 flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {n.style_id && onOpenStyle && (
                        <button
                          type="button"
                          onClick={() => onOpenStyle(n.style_id!)}
                          className="text-[11px] font-semibold text-[#C96442] hover:underline"
                        >
                          Open style →
                        </button>
                      )}
                    </div>
                    <div className="font-semibold text-[#141413]">{n.title}</div>
                    <div className="mt-0.5 leading-relaxed text-[#57534E]">{n.message_body}</div>
                  </td>
                  <td className="px-4 py-3.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                        n.delivery_status === "failed"
                          ? "bg-[#FBF1F0] text-[#9E4742]"
                          : n.delivery_status === "read" || n.delivery_status === "acknowledged" || n.delivery_status === "answered"
                          ? "bg-[#EDF3EE] text-[#3F6951]"
                          : "bg-[#FBF1EC] text-[#C96442]"
                      }`}
                    >
                      <CheckCheck className="h-3 w-3" />
                      {n.delivery_status === "failed" ? "Blocked (push off)" : n.delivery_status}
                    </span>
                    {n.call_duration_seconds != null && (
                      <div className="mt-1 text-[11px] text-[#57534E]">
                        {n.call_duration_seconds}s call · Keypad 1: {n.keypad_confirmed ? "Confirmed" : "No"}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {n.delivery_status !== "acknowledged" && (
                      <button
                        onClick={async () => {
                          await api.acknowledgeNotification(n.id);
                          await load();
                        }}
                        className="rounded-lg border border-[#E6E2D8] px-2.5 py-1 text-[11px] font-semibold text-[#141413] hover:border-[#C96442]"
                      >
                        Mark seen
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
