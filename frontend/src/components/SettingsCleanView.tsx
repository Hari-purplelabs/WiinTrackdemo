"use client";

import React, { useEffect, useState } from "react";
import { Activity, AlertTriangle, Bell, CheckCircle2, ExternalLink, KeyRound, Lock, Palette, Plus, Save, ShieldAlert, Sparkles, Trash2, X } from "lucide-react";
import type { AppSettingsData } from "@/lib/types";
import { api } from "@/lib/api";
import { registerWebPushServiceWorker } from "@/lib/native";
import WallpaperThemePopover from "@/components/WallpaperThemePopover";
import { normalizeWallpaperConfig, type WallpaperThemeConfig } from "@/lib/wallpaperTheme";

interface Props {
  settings: AppSettingsData;
  wallpaperTheme?: WallpaperThemeConfig;
  onChangeWallpaperTheme?: (next: WallpaperThemeConfig) => void;
  onUpdated: (next: AppSettingsData) => void;
  onRefreshParent?: () => void;
}

export default function SettingsCleanView({
  settings,
  wallpaperTheme,
  onChangeWallpaperTheme,
  onUpdated,
  onRefreshParent,
}: Props) {
  const [form, setForm] = useState<AppSettingsData>(settings);
  const [section, setSection] = useState<"alerts" | "display" | "photos" | "vendors" | "integrations" | "security">("alerts");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [imapMsg, setImapMsg] = useState("");
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [replacingKey, setReplacingKey] = useState(false);
  const [geminiTesting, setGeminiTesting] = useState(false);
  const [geminiSaving, setGeminiSaving] = useState(false);
  const [geminiStatus, setGeminiStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [newVendorCat, setNewVendorCat] = useState("");
  const [newStageLabel, setNewStageLabel] = useState("");

  // Production Go-Live & Security controls
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwNotice, setPwNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [clearPhrase, setClearPhrase] = useState("");
  const [keepVendors, setKeepVendors] = useState(true);
  const [clearingDemo, setClearingDemo] = useState(false);
  const [clearNotice, setClearNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const integrations = form.integrations || {};
  const setInteg = (k: string, v: string | number | boolean) =>
    setForm((p) => ({ ...p, integrations: { ...p.integrations, [k]: v } }));

  const geminiConfigured = Boolean(integrations.gemini_configured);
  const geminiKeyMasked = String(integrations.gemini_key_masked || "");
  const geminiModel = String(integrations.gemini_model || "gemini-4-hydrogen");
  const geminiSource = String(integrations.gemini_source || "none");
  const styleRiskRowTints = Boolean(integrations.style_risk_row_tints);
  const availableGeminiModels = form.gemini_models || [
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Recommended)", description: "Fast multimodal Vision OCR for print dimensions & placements." },
    { id: "gemini-4-neon", label: "Gemini 4 Neon (Frontier Intelligence)", description: "Frontier intelligence for complex multi-style tech packs & stitch callouts." },
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Most Intelligent Flash)", description: "Most intelligent Flash model — sharp technical measurements at Flash speed." },
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Lowest Cost)", description: "Lowest-cost Vision OCR for high daily volume." },
  ];

  const handleToggleRiskRowTints = async (enabled: boolean) => {
    setInteg("style_risk_row_tints", enabled);
    try {
      const next = await api.updateSettings({
        integrations: { style_risk_row_tints: enabled },
      });
      setForm(next);
      onUpdated(next);
      setMsg(
        enabled
          ? "Color-coded Style row backgrounds enabled — open Styles to preview."
          : "Color-coded Style row backgrounds disabled — Styles returned to clean neutral cards."
      );
      setTimeout(() => setMsg(""), 4000);
    } catch (e) {
      setMsg(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: Partial<AppSettingsData> = {
        ...form,
        integrations: {
          ...form.integrations,
          ...(geminiKeyInput.trim() ? { gemini_api_key: geminiKeyInput.trim() } : {}),
        },
      };
      const next = await api.updateSettings(payload);
      setForm(next);
      onUpdated(next);
      if (geminiKeyInput.trim()) setGeminiKeyInput("");
      setMsg("Settings saved.");
    } catch (e) {
      setMsg(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setSaving(false);
      setTimeout(() => setMsg(""), 4000);
    }
  };

  const handleTestGemini = async () => {
    setGeminiTesting(true);
    setGeminiStatus(null);
    try {
      const res = await api.testGemini({
        api_key: geminiKeyInput.trim() || undefined,
        model: geminiModel,
      });
      setGeminiStatus({ ok: res.ok, text: res.message });
    } catch (e) {
      setGeminiStatus({ ok: false, text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    } finally {
      setGeminiTesting(false);
    }
  };

  const handleSaveGeminiKey = async () => {
    setGeminiSaving(true);
    setGeminiStatus(null);
    try {
      const next = await api.updateSettings({
        integrations: {
          gemini_model: geminiModel,
          ...(geminiKeyInput.trim() ? { gemini_api_key: geminiKeyInput.trim() } : {}),
        },
      });
      setForm(next);
      onUpdated(next);
      setGeminiKeyInput("");
      setReplacingKey(false);
      setGeminiStatus({
        ok: Boolean(next.integrations?.gemini_configured),
        text: next.integrations?.gemini_configured
          ? `Saved! Gemini Vision OCR (${String(next.integrations.gemini_model || geminiModel)}) is now active for all Tech Pack uploads and 1-click re-scans.`
          : "Model saved. Enter a Gemini API key to activate Vision OCR.",
      });
    } catch (e) {
      setGeminiStatus({ ok: false, text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    } finally {
      setGeminiSaving(false);
    }
  };

  const handleClearGeminiKey = async () => {
    setGeminiSaving(true);
    try {
      const next = await api.updateSettings({
        integrations: { clear_gemini_api_key: true },
      });
      setForm(next);
      onUpdated(next);
      setGeminiKeyInput("");
      setReplacingKey(false);
      setGeminiStatus({ ok: true, text: "Saved Gemini API key removed from Settings." });
    } catch (e) {
      setGeminiStatus({ ok: false, text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    } finally {
      setGeminiSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Settings</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Owner-only controls for alert timings, FX exchange rates, proof photo rules, vendor types, and live integrations.
          </p>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-5 py-2.5 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.26)] transition hover:brightness-105"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? "Saving..." : "Save Changes"}
        </button>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#3F6951]/30 bg-[#EDF3EE] px-4 py-3 text-xs font-semibold text-[#3F6951]">
          {msg}
        </div>
      )}

      <div className="inline-flex flex-wrap rounded-xl border border-[#E6E2D8] bg-white/85 p-1 text-xs font-semibold backdrop-blur-md">
        {(
          [
            ["alerts", "Alerts & Scheduler"],
            ["display", "Display & Visuals"],
            ["photos", "Photos"],
            ["vendors", "Vendor Types & Steps"],
            ["integrations", "FX, Email & APIs"],
            ["security", "Go-Live & Security"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setSection(key)}
            className={`rounded-lg px-4 py-2 transition ${
              section === key ? "bg-[#C96442] text-white" : "text-[#57534E] hover:text-[#141413]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {section === "alerts" && (
        <section className="wt-card space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-xl font-semibold text-[#141413]">Escalation Timings & Automation</h2>
              <p className="text-xs text-[#6B6860]">Choose how many hours after a missed deadline each alert fires automatically.</p>
            </div>
            <button
              onClick={async () => {
                const res = await registerWebPushServiceWorker();
                setMsg(res.message);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3.5 py-2 text-xs font-semibold text-[#C96442] hover:border-[#C96442]"
            >
              <Bell className="h-3.5 w-3.5" /> Enable Push on This Device ($0/yr)
            </button>
          </div>

          {form.scheduler && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-4 py-3 text-xs">
              <span className="inline-flex items-center gap-2 font-medium text-[#141413]">
                <Activity className={`h-4 w-4 ${form.scheduler.running ? "text-[#3F6951]" : "text-[#9E4742]"}`} />
                Background worker: <strong>{form.scheduler.running ? "Running" : "Stopped"}</strong> · {form.scheduler.ticks_completed} sweep(s) completed
              </span>
              <label className="inline-flex items-center gap-2 font-semibold text-[#57534E]">
                <input
                  type="checkbox"
                  checked={form.scheduler_enabled ?? true}
                  onChange={(e) => setForm({ ...form, scheduler_enabled: e.target.checked })}
                />
                Enable automatic 5-min background checks
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <Field label="App push notification (hours)" value={form.app_push_hours} onChange={(v) => setForm({ ...form, app_push_hours: v })} />
            <Field label="WhatsApp reminder (hours)" value={form.whatsapp_reminder_hours} onChange={(v) => setForm({ ...form, whatsapp_reminder_hours: v })} />
            <Field label="WhatsApp + Email to manager (hours)" value={form.overdue_wa_email_hours} onChange={(v) => setForm({ ...form, overdue_wa_email_hours: v })} />
            <Field label="Automated voice call (hours)" value={form.voice_call_hours} onChange={(v) => setForm({ ...form, voice_call_hours: v })} />
            <Field label="Early warning if not started (hours before due)" value={form.silent_risk_warning_hours} onChange={(v) => setForm({ ...form, silent_risk_warning_hours: v })} />
            <Field label="Buyer / lab follow-up reminder (hours)" value={form.external_followup_hours} onChange={(v) => setForm({ ...form, external_followup_hours: v })} />
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-[#EFECE4] pt-4 text-xs sm:grid-cols-2">
            <label className="flex items-start gap-2.5 rounded-xl bg-[#FAF9F5] p-3.5">
              <input type="checkbox" checked={form.owner_instant_critical} onChange={(e) => setForm({ ...form, owner_instant_critical: e.target.checked })} className="mt-0.5" />
              <span><strong className="block text-[#141413]">Instant Owner alerts on delays & rejections</strong>Push and WhatsApp immediately when a step is late.</span>
            </label>
            <label className="flex items-start gap-2.5 rounded-xl bg-[#FAF9F5] p-3.5">
              <input type="checkbox" checked={form.owner_notify_on_completion} onChange={(e) => setForm({ ...form, owner_notify_on_completion: e.target.checked })} className="mt-0.5" />
              <span><strong className="block text-[#141413]">Notify Owner when steps finish</strong>Sends step status and attached proof photo.</span>
            </label>
          </div>
        </section>
      )}

      {section === "display" && (
        <section className="wt-card space-y-5 p-6 text-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 font-serif text-xl font-semibold text-[#141413]">
                <Palette className="h-4 w-4 text-[#DC5F30]" />
                CEO Display &amp; Visual Modes
              </h2>
              <p className="mt-1 text-[#6B6860]">
                Toggle optional visual highlights for quick floor scanning without changing underlying schedules.
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-[#E6E2D8] bg-white/80 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="max-w-xl">
                <div className="text-sm font-semibold text-[#161514]">
                  Color-Coded Style Row Backgrounds (Styles List)
                </div>
                <p className="mt-1 leading-relaxed text-[#5B5852]">
                  Tints each style card&apos;s background in <strong>Styles</strong> based on how many orange/amber or overdue red checkpoints it has — making delayed styles stand out instantly. Turn off anytime to return to clean neutral glass cards.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={styleRiskRowTints}
                onClick={() => handleToggleRiskRowTints(!styleRiskRowTints)}
                className={`relative inline-flex h-7 w-13 shrink-0 items-center rounded-full p-1 transition ${
                  styleRiskRowTints ? "bg-[#DC5F30]" : "bg-[#D5D1C8]"
                }`}
              >
                <span
                  className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                    styleRiskRowTints ? "translate-x-6" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="wt-risk-green rounded-xl px-3.5 py-2.5">
                <div className="font-semibold text-[#2E5E42]">All Green / On Track</div>
                <div className="mt-0.5 text-[11px] text-[#5B5852]">0 red · 0 orange → Neutral / soft green</div>
              </div>
              <div className="wt-risk-light-orange rounded-xl px-3.5 py-2.5">
                <div className="font-semibold text-[#A85A17]">Single Item Attention</div>
                <div className="mt-0.5 text-[11px] text-[#5B5852]">1 orange · 0 red → Light orange</div>
              </div>
              <div className="wt-risk-dark-orange rounded-xl px-3.5 py-2.5">
                <div className="font-semibold text-[#B84517]">Elevated Delay Risk</div>
                <div className="mt-0.5 text-[11px] text-[#5B5852]">2–3 oranges or 1 red → Dark orange</div>
              </div>
              <div className="wt-risk-red rounded-xl px-3.5 py-2.5">
                <div className="font-semibold text-[#9E3530]">Critical Delay</div>
                <div className="mt-0.5 text-[11px] text-[#5B5852]">&gt;3 oranges or &gt;1 red → Soft red</div>
              </div>
            </div>
          </div>

          {/* Global Adaptive Wallpaper & Glass Theme Engine */}
          <WallpaperThemePopover
            variant="inline"
            theme={wallpaperTheme || normalizeWallpaperConfig(integrations.theme_wallpaper)}
            canPersistGlobal={true}
            onChangeTheme={(next) => {
              onChangeWallpaperTheme?.(next);
            }}
          />

          {/* Jarvis Session Auto-Cleanup Retention */}
          <div className="rounded-2xl border border-[#E6E2D8] bg-white/80 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="max-w-xl">
                <div className="text-sm font-semibold text-[#161514]">
                  Jarvis Conversation History Retention
                </div>
                <p className="mt-1 leading-relaxed text-[#5B5852]">
                  Automatically clears old closed Jarvis transcripts after your chosen window to stay tidy. Standing rules in <strong>Executive Memory</strong> are always kept permanently.
                </p>
              </div>
              <select
                value={Number(integrations.jarvis_retention_days ?? 30)}
                onChange={async (e) => {
                  const days = Number(e.target.value);
                  setInteg("jarvis_retention_days", days);
                  try {
                    const next = await api.updateSettings({
                      integrations: { jarvis_retention_days: days },
                    });
                    setForm(next);
                    onUpdated(next);
                    setMsg(
                      days === 0
                        ? "Jarvis session history set to Keep Forever."
                        : `Jarvis old sessions will auto-clear after ${days} days.`
                    );
                    setTimeout(() => setMsg(""), 4000);
                  } catch {
                    // ignore
                  }
                }}
                className="rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2 font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
              >
                <option value={7}>Auto-delete after 7 days</option>
                <option value={30}>Auto-delete after 30 days (Recommended)</option>
                <option value={90}>Auto-delete after 90 days</option>
                <option value={0}>Keep forever</option>
              </select>
            </div>
          </div>
        </section>
      )}

      {section === "photos" && (
        <section className="wt-card space-y-4 p-6 text-xs">
          <h2 className="font-serif text-xl font-semibold text-[#141413]">Checkpoint Photo Proof</h2>
          <label className="flex items-start gap-3 rounded-xl bg-[#FAF9F5] p-4">
            <input type="checkbox" checked={form.mandatory_photo_checkpoints} onChange={(e) => setForm({ ...form, mandatory_photo_checkpoints: e.target.checked })} className="mt-0.5" />
            <span>
              <strong className="block text-sm text-[#141413]">Require a photo before completing a step</strong>
              Staff must attach a DC photo, fabric photo, or process photo before marking a physical step done.
            </span>
          </label>
          <label className="flex items-start gap-3 rounded-xl border border-[#EAD4C8] bg-[#FBF1EC] p-4">
            <input type="checkbox" checked={form.live_camera_only} onChange={(e) => setForm({ ...form, live_camera_only: e.target.checked })} className="mt-0.5" />
            <span>
              <strong className="block text-sm text-[#141413]">Live Camera Only mode</strong>
              Blocks gallery uploads so executives must snap a real-time photo on the spot.
            </span>
          </label>
        </section>
      )}

      {section === "vendors" && (
        <section className="wt-card space-y-6 p-6 text-xs">
          <div>
            <h2 className="font-serif text-xl font-semibold text-[#141413]">Outside Vendor Types</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {(form.vendor_categories || []).map((cat) => (
                <span key={cat} className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-1 font-medium text-[#141413]">
                  {cat}
                  <button onClick={() => setForm({ ...form, vendor_categories: form.vendor_categories.filter((c) => c !== cat) })} className="text-[#A39E95] hover:text-[#9E4742]">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-3 flex max-w-md gap-2">
              <input value={newVendorCat} onChange={(e) => setNewVendorCat(e.target.value)} placeholder="Add vendor type (e.g. Packaging)" className="flex-1 rounded-xl border border-[#E6E2D8] px-3 py-2" />
              <button
                onClick={() => {
                  if (!newVendorCat.trim()) return;
                  setForm({ ...form, vendor_categories: [...(form.vendor_categories || []), newVendorCat.trim()] });
                  setNewVendorCat("");
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-[#C96442] px-3.5 py-2 font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          </div>

          <div className="border-t border-[#EFECE4] pt-5">
            <h2 className="font-serif text-xl font-semibold text-[#141413]">Custom Pre-Production Steps</h2>
            <div className="mt-3 flex max-w-md gap-2">
              <input value={newStageLabel} onChange={(e) => setNewStageLabel(e.target.value)} placeholder="e.g. Shrinkage Wash Test" className="flex-1 rounded-xl border border-[#E6E2D8] px-3 py-2" />
              <button
                onClick={() => {
                  if (!newStageLabel.trim()) return;
                  const key = newStageLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
                  setForm({
                    ...form,
                    custom_checkpoints: [
                      ...(form.custom_checkpoints || []),
                      { key, label: newStageLabel.trim(), supports_rejection_loop: true, requires_photo: true, default_enabled: false },
                    ],
                  });
                  setNewStageLabel("");
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-[#C96442] px-3.5 py-2 font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" /> Add Step
              </button>
            </div>
          </div>
        </section>
      )}

      {section === "integrations" && (
        <section className="wt-card space-y-6 p-6 text-xs">
          {/* Gemini Vision OCR Card — Primary AI Visual Spec Extractor */}
          <div className="rounded-2xl border border-[#EAD4C8] bg-gradient-to-br from-[#FFF9F5] to-[#FAF7F2] p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#DC5F30]" />
                  <h2 className="font-serif text-xl font-semibold text-[#141413]">
                    Gemini Vision OCR (Print Measurements &amp; Visual Spec Pages)
                  </h2>
                  {geminiConfigured ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#3F6951]">
                      <CheckCircle2 className="h-3 w-3" /> Active · {geminiModel}
                    </span>
                  ) : (
                    <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-semibold text-[#C25427]">
                      Not Configured
                    </span>
                  )}
                </div>
                <p className="mt-1 max-w-2xl text-[#5B5852]">
                  Reads image-locked Tech Pack &amp; Artwork pages automatically to extract <strong>numerical print dimensions (W × H)</strong>,{" "}
                  <strong>placement distances (cm from HPS/hem)</strong>, <strong>Pantone TCX shades</strong>,{" "}
                  <strong>stitch callout measurements</strong>, hangtags, and lab testing rules that plain PDF text extraction cannot read.
                </p>
              </div>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#DC5F30] transition hover:border-[#DC5F30]"
              >
                Get Gemini API Key <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label className="flex items-center justify-between font-semibold text-[#57534E]">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-[#DC5F30]" /> Gemini API Key
                  </span>
                  {geminiConfigured && (
                    <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#2F5941]">
                      {geminiSource === "env" ? "Permanent (Server Env)" : "Saved in DB"}
                    </span>
                  )}
                </label>

                {geminiConfigured && !replacingKey ? (
                  <div className="mt-1 flex items-center justify-between gap-2 rounded-xl border border-[#BBD9C6] bg-[#EDF5F0]/85 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E7A4F]" />
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-[#1D4E33]">
                          {geminiKeyMasked || "AIza••••••••••••"}
                        </div>
                        <div className="text-[10px] text-[#3F6951]">
                          {geminiSource === "env"
                            ? "Active from Render Environment Variable (persists across restarts)"
                            : "Active & saved — add GEMINI_API_KEY in Render Environment to persist across Free-tier sleep/redeploys"}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplacingKey(true)}
                      className="shrink-0 rounded-lg border border-[#BBD9C6] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#2F5941] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                    >
                      Replace Key
                    </button>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      type="password"
                      value={geminiKeyInput}
                      onChange={(e) => setGeminiKeyInput(e.target.value)}
                      placeholder={geminiConfigured ? "Paste new AIza... key to replace saved key" : "Paste AIza... key from Google AI Studio"}
                      className="w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-mono text-xs text-[#161514] outline-none focus:border-[#DC5F30]"
                    />
                    {geminiConfigured && (
                      <button
                        type="button"
                        onClick={() => {
                          setReplacingKey(false);
                          setGeminiKeyInput("");
                        }}
                        className="shrink-0 rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-[11px] font-medium text-[#64615B] hover:text-[#161514]"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="font-semibold text-[#57534E]">Gemini Vision Model</label>
                <select
                  value={geminiModel}
                  onChange={(e) => setInteg("gemini_model", e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
                >
                  {availableGeminiModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[#8C8880]">
                  {availableGeminiModels.find((m) => m.id === geminiModel)?.description ||
                    "High-resolution multimodal Vision OCR via Google GenAI Interactions API."}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={geminiSaving}
                onClick={handleSaveGeminiKey}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#DC5F30] px-4 py-2 font-semibold text-white transition hover:bg-[#C25427] disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {geminiSaving ? "Saving..." : "Save Gemini Settings"}
              </button>
              <button
                type="button"
                disabled={geminiTesting}
                onClick={handleTestGemini}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6E2D8] bg-white px-4 py-2 font-semibold text-[#161514] transition hover:border-[#DC5F30] hover:text-[#DC5F30] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#DC5F30]" />
                {geminiTesting ? "Testing connection..." : "Test Gemini Connection"}
              </button>
              {geminiConfigured && geminiSource === "settings" && (
                <button
                  type="button"
                  disabled={geminiSaving}
                  onClick={handleClearGeminiKey}
                  className="rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-medium text-[#8C8880] hover:border-[#9E4742]/40 hover:text-[#9E4742]"
                >
                  Remove Saved Key
                </button>
              )}
            </div>

            {geminiStatus && (
              <div
                className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                  geminiStatus.ok
                    ? "border border-[#3F6951]/30 bg-[#EDF3EE] text-[#2F5941]"
                    : "border border-[#9E4742]/30 bg-[#FBF1F0] text-[#9E4742]"
                }`}
              >
                {geminiStatus.text}
              </div>
            )}
          </div>

          <div className="border-t border-[#EFECE4] pt-5">
            <h2 className="font-serif text-xl font-semibold text-[#141413]">Factory Monthly Production Capacity</h2>
            <p className="text-[#6B6860]">
              Sets your monthly pieces capacity target (default 5,00,000 pcs = 5 Lakh/month) used in the Overview Capacity Utilization planner &amp; open revenue opportunity chart.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="font-semibold text-[#57534E]">Monthly Capacity Target (pieces/month)</label>
                <input
                  type="number"
                  min={10000}
                  step={25000}
                  value={Number(integrations.monthly_capacity_pcs ?? 500000)}
                  onChange={(e) => setInteg("monthly_capacity_pcs", Math.max(10000, Number(e.target.value) || 500000))}
                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 font-semibold tabular-nums text-[#161514] outline-none focus:border-[#DC5F30]"
                />
                <div className="mt-1 text-[11px] text-[#8C8880]">
                  = {(Number(integrations.monthly_capacity_pcs ?? 500000) / 100000).toFixed(2)} Lakh pcs / month
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-[#EFECE4] pt-5">
            <h2 className="font-serif text-xl font-semibold text-[#141413]">Multi-Currency Exchange Rates (to INR ₹)</h2>
            <p className="text-[#6B6860]">Used to normalize USD, EUR, and GBP orders honestly in Dashboard & Order Book.</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="1 USD = ₹" value={form.fx_usd_inr ?? 84.5} onChange={(v) => setForm({ ...form, fx_usd_inr: v })} />
              <Field label="1 EUR = ₹" value={form.fx_eur_inr ?? 91.5} onChange={(v) => setForm({ ...form, fx_eur_inr: v })} />
              <Field label="1 GBP = ₹" value={form.fx_gbp_inr ?? 107.0} onChange={(v) => setForm({ ...form, fx_gbp_inr: v })} />
            </div>
          </div>

          <div className="border-t border-[#EFECE4] pt-5">
            <h2 className="font-serif text-xl font-semibold text-[#141413]">Email (@wiintrackexports.com), Sheets & Live Messaging APIs</h2>
            <div className="mt-3 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="font-semibold text-[#57534E]">Netcore IMAP Host</label>
                <input value={String(integrations.imap_host || "imap.netcorecloud.com")} onChange={(e) => setInteg("imap_host", e.target.value)} className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">PO & Tech-Pack Email</label>
                <input value={String(integrations.email_username || "po@wiintrackexports.com")} onChange={(e) => setInteg("email_username", e.target.value)} className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">IMAP / SMTP Password</label>
                <input type="password" value={String(integrations.email_password || "")} onChange={(e) => setInteg("email_password", e.target.value)} placeholder="App password" className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">WhatsApp Phone Number ID (Meta Cloud)</label>
                <input value={String(integrations.whatsapp_phone_number_id || "")} onChange={(e) => setInteg("whatsapp_phone_number_id", e.target.value)} placeholder="Optional live Meta ID" className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">WhatsApp Access Token</label>
                <input type="password" value={String(integrations.whatsapp_access_token || "")} onChange={(e) => setInteg("whatsapp_access_token", e.target.value)} placeholder="Optional Bearer token" className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
              <div>
                <label className="font-semibold text-[#57534E]">Google Sheets ID</label>
                <input value={String(integrations.google_sheets_id || "")} onChange={(e) => setInteg("google_sheets_id", e.target.value)} placeholder="Optional spreadsheet ID" className="mt-1 w-full rounded-xl border border-[#E6E2D8] px-3 py-2" />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                onClick={async () => {
                  const res = await api.testImap({
                    imap_host: String(integrations.imap_host || "imap.netcorecloud.com"),
                    imap_port: 993,
                    email_username: String(integrations.email_username || "po@wiintrackexports.com"),
                    email_password: String(integrations.email_password || ""),
                  });
                  setImapMsg(res.message);
                }}
                className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3.5 py-2 font-semibold text-[#C96442] hover:border-[#C96442]"
              >
                Test IMAP Connection
              </button>
              <button
                onClick={async () => {
                  const res = await api.pollInbox();
                  setImapMsg(res.message);
                }}
                className="rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2 font-semibold text-[#141413]"
              >
                Check Inbox Now
              </button>
              {imapMsg && <span className="text-[#57534E]">{imapMsg}</span>}
            </div>
          </div>
        </section>
      )}

      {section === "security" && (
        <div className="space-y-5">
          {/* Change Own Password */}
          <section className="wt-card space-y-4 p-6 text-xs">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#FFF3EC] text-[#DC5F30]">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-serif text-xl font-semibold text-[#141413]">Change CEO Account Password</h2>
                <p className="mt-0.5 text-[#6B6860]">
                  Replace the initial password before going live with your Tiruppur factory team. You can also reset any manager or merchandiser&apos;s password from <strong>Assignments</strong>.
                </p>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!curPw || !newPw) return;
                setPwSaving(true);
                setPwNotice(null);
                try {
                  const res = await api.changeOwnPassword(curPw, newPw);
                  setPwNotice({ ok: true, text: res.message });
                  setCurPw("");
                  setNewPw("");
                } catch (err) {
                  setPwNotice({ ok: false, text: String(err).replace(/^ApiError:\s*|^Error:\s*/i, "") });
                } finally {
                  setPwSaving(false);
                }
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
            >
              <input
                type="password"
                required
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
                placeholder="Current password"
                className="rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2.5 outline-none focus:border-[#DC5F30]"
              />
              <input
                type="password"
                required
                minLength={6}
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                placeholder="New password (min 6 chars)"
                className="rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2.5 outline-none focus:border-[#DC5F30]"
              />
              <button
                type="submit"
                disabled={pwSaving || !curPw || newPw.length < 6}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#161514] px-4 py-2.5 font-semibold text-white hover:bg-[#DC5F30] disabled:opacity-40"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {pwSaving ? "Updating..." : "Update Password"}
              </button>
            </form>
            {pwNotice && (
              <div
                className={`rounded-xl px-3.5 py-2.5 font-semibold ${
                  pwNotice.ok ? "bg-[#EDF3EE] text-[#2F5941]" : "bg-[#FBF1F0] text-[#9E4742]"
                }`}
              >
                {pwNotice.text}
              </div>
            )}
          </section>

          {/* Production Handover: Clear Demo Data */}
          <section className="wt-card space-y-4 border border-[#F0D4CF] bg-[#FFFDFC] p-6 text-xs">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#FBF1F0] text-[#9E4742]">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-serif text-xl font-semibold text-[#141413]">
                  Production Handover · Clear Demo Orders &amp; Start Clean
                </h2>
                <p className="mt-1 leading-relaxed text-[#5B5852]">
                  When you are ready to hand Wiintrack Exports to your real Tiruppur team, use this 1-click production reset to clear all sample/demo POs, styles, checkpoints, proof photos, alerts, and handovers.
                  <strong> Your Team accounts, Settings, Gemini API key, and Jarvis Executive Memory are preserved safely.</strong>
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 rounded-xl border border-[#EFECE4] bg-[#FAF9F5] px-3.5 py-2.5 font-semibold text-[#161514]">
              <input
                type="checkbox"
                checked={keepVendors}
                onChange={(e) => setKeepVendors(e.target.checked)}
              />
              Keep existing Tiruppur outside vendors directory (recommended)
            </label>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <input
                value={clearPhrase}
                onChange={(e) => setClearPhrase(e.target.value)}
                placeholder='Type CLEAR DEMO to unlock reset'
                className="w-64 rounded-xl border border-[#E8C8C5] bg-white px-3.5 py-2.5 font-mono text-xs uppercase outline-none focus:border-[#9E4742]"
              />
              <button
                type="button"
                disabled={clearingDemo || clearPhrase.trim().toUpperCase() !== "CLEAR DEMO"}
                onClick={async () => {
                  setClearingDemo(true);
                  setClearNotice(null);
                  try {
                    const res = await api.clearDemoData(clearPhrase.trim().toUpperCase(), keepVendors);
                    setClearNotice({ ok: true, text: res.message });
                    setClearPhrase("");
                    onRefreshParent?.();
                  } catch (err) {
                    setClearNotice({ ok: false, text: String(err).replace(/^ApiError:\s*|^Error:\s*/i, "") });
                  } finally {
                    setClearingDemo(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#A63A35] px-4 py-2.5 font-semibold text-white transition hover:bg-[#8A2E2A] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {clearingDemo ? "Clearing Demo Data..." : "Clear Demo Data & Go Live"}
              </button>
            </div>
            {clearNotice && (
              <div
                className={`rounded-xl px-3.5 py-2.5 font-semibold ${
                  clearNotice.ok ? "bg-[#EDF3EE] text-[#2F5941]" : "bg-[#FBF1F0] text-[#9E4742]"
                }`}
              >
                {clearNotice.text}
              </div>
            )}
            <div className="flex items-center gap-1.5 text-[11px] text-[#8C8880]">
              <AlertTriangle className="h-3.5 w-3.5 text-[#C25427]" />
              This permanently clears orders and styles from the Neon PostgreSQL database. Only run when transitioning to live production.
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-3.5">
      <label className="block font-medium text-[#57534E]">{label}</label>
      <input
        type="number"
        step="0.5"
        min="0.5"
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        className="mt-1.5 w-full rounded-lg border border-[#E6E2D8] bg-white px-3 py-1.5 text-sm font-semibold tabular-nums text-[#141413]"
      />
    </div>
  );
}
