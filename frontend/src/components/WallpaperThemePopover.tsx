"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Image as ImageIcon, Moon, Palette, RotateCcw, Sun, Upload, Wand2, X } from "lucide-react";
import { api, mediaUrl } from "@/lib/api";
import {
  applyWallpaperTheme,
  DEFAULT_WALLPAPER_THEME,
  extractThemeFromImage,
  WALLPAPER_PRESETS,
  type WallpaperThemeConfig,
} from "@/lib/wallpaperTheme";

interface Props {
  theme: WallpaperThemeConfig;
  canPersistGlobal: boolean;
  onChangeTheme: (next: WallpaperThemeConfig) => void;
  variant?: "popover" | "inline";
}

export default function WallpaperThemePopover({
  theme,
  canPersistGlobal,
  onChangeTheme,
  variant = "popover",
}: Props) {
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || variant === "inline") return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open, variant]);

  const commitTheme = async (next: WallpaperThemeConfig) => {
    applyWallpaperTheme(next, mediaUrl);
    onChangeTheme(next);
    if (canPersistGlobal) {
      try {
        await api.updateSettings({
          integrations: { theme_wallpaper: next },
        });
      } catch {
        // local persistence already applied cleanly
      }
    }
  };

  const selectPreset = (presetId: string) => {
    const p = WALLPAPER_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    const next: WallpaperThemeConfig = {
      preset_id: p.id,
      custom_url: "",
      mode: "auto",
      resolved_mode: p.defaultMode,
      tint_rgb: p.tint_rgb,
      accent_rgb: p.accent_rgb,
      frost: theme.frost ?? 22,
    };
    setStatus(`Applied ${p.label} globally.`);
    commitTheme(next);
  };

  const handleUploadWallpaper = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setStatus("");
    try {
      const localPreview = URL.createObjectURL(file);
      const extracted = await extractThemeFromImage(localPreview);
      URL.revokeObjectURL(localPreview);

      let storedUrl = "";
      if (canPersistGlobal) {
        const uploaded = await api.uploadWallpaper(file);
        storedUrl = uploaded.url;
      } else {
        // Fallback data URL for non-owner preview
        storedUrl = await new Promise<string>((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result || ""));
          fr.readAsDataURL(file);
        });
      }

      const next: WallpaperThemeConfig = {
        preset_id: "custom",
        custom_url: storedUrl,
        mode: "auto",
        resolved_mode: extracted.resolved_mode,
        tint_rgb: extracted.tint_rgb,
        accent_rgb: extracted.accent_rgb,
        frost: theme.frost ?? 24,
      };
      await commitTheme(next);
      setStatus(
        `Wallpaper applied & theme auto-adapted to ${
          extracted.resolved_mode === "dark" ? "Dark Smoked Glass" : "Luminous Light Glass"
        }.`
      );
    } catch (e) {
      setStatus(`Upload failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`);
    } finally {
      setUploading(false);
    }
  };

  const panelBody = (
    <div className="space-y-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-bold text-[#161514]">
            <Wand2 className="h-3.5 w-3.5 text-[#DC5F30]" />
            Workspace Wallpaper &amp; Adaptive Glass
          </div>
          <p className="mt-0.5 text-[11px] text-[#7A766E]">
            Adapts glass tint, contrast &amp; chrome across every menu, tab, and page automatically.
          </p>
        </div>
        {variant === "popover" && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1 text-[#8C8880] hover:text-[#161514]"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Custom Wallpaper Upload */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:brightness-105">
          <Upload className="h-3.5 w-3.5" />
          {uploading ? "Analyzing & Uploading…" : "Upload Custom Wallpaper"}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={uploading}
            className="hidden"
            onChange={(e) => {
              handleUploadWallpaper(e.target.files?.[0] || null);
              e.target.value = "";
            }}
          />
        </label>
        <button
          type="button"
          onClick={() => commitTheme(DEFAULT_WALLPAPER_THEME)}
          title="Reset to default Sculpted Alabaster"
          className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white/80 px-3 py-2 text-xs font-semibold text-[#5B5852] hover:text-[#161514]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      </div>

      {/* Curated Studio Presets */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {WALLPAPER_PRESETS.map((p) => {
          const active = theme.preset_id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p.id)}
              className={`group relative overflow-hidden rounded-xl border p-2 text-left transition ${
                active
                  ? "border-[#DC5F30] ring-2 ring-[#DC5F30]/35"
                  : "border-[#E6E2D8] hover:border-[#DC5F30]/50"
              }`}
            >
              <div
                className="h-10 w-full rounded-lg border border-black/5 shadow-inner"
                style={{ background: p.previewCss }}
              />
              <div className="mt-1.5 flex items-center justify-between gap-1">
                <span className="truncate text-[11px] font-semibold text-[#161514]">{p.label}</span>
                {active && <Check className="h-3 w-3 shrink-0 text-[#DC5F30]" />}
              </div>
              <div className="truncate text-[9.5px] text-[#8C8880]">{p.subtitle}</div>
            </button>
          );
        })}
        {theme.preset_id === "custom" && theme.custom_url && (
          <div className="relative overflow-hidden rounded-xl border border-[#DC5F30] p-2 text-left ring-2 ring-[#DC5F30]/35">
            <div
              className="h-10 w-full rounded-lg bg-cover bg-center"
              style={{ backgroundImage: `url("${mediaUrl(theme.custom_url)}")` }}
            />
            <div className="mt-1.5 flex items-center justify-between gap-1">
              <span className="truncate text-[11px] font-semibold text-[#161514]">Custom Photo</span>
              <Check className="h-3 w-3 shrink-0 text-[#DC5F30]" />
            </div>
            <div className="truncate text-[9.5px] text-[#8C8880]">Auto-adapted</div>
          </div>
        )}
      </div>

      {/* Glass Contrast Mode + Backdrop Softness Slider */}
      <div className="grid grid-cols-1 gap-3 border-t border-[#ECEAE4] pt-3 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8880]">
            Glass Adaptation Mode
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#E6E2D8] bg-white/70 p-0.5 text-[11px] font-semibold">
            {(
              [
                ["auto", "Auto", <Wand2 key="a" className="h-3 w-3" />],
                ["light", "Light", <Sun key="l" className="h-3 w-3" />],
                ["dark", "Dark", <Moon key="d" className="h-3 w-3" />],
              ] as const
            ).map(([m, lbl, icon]) => (
              <button
                key={m}
                type="button"
                onClick={() =>
                  commitTheme({
                    ...theme,
                    mode: m,
                    resolved_mode: m === "auto" ? theme.resolved_mode : m,
                  })
                }
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 transition ${
                  theme.mode === m ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
                }`}
              >
                {icon}
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8880]">
            <span>Backdrop Softness</span>
            <span className="tabular-nums text-[#161514]">{theme.frost}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={60}
            step={2}
            value={theme.frost}
            onChange={(e) => commitTheme({ ...theme, frost: Number(e.target.value) })}
            className="mt-1.5 w-full accent-[#DC5F30]"
          />
        </div>
      </div>

      {status && (
        <div className="rounded-xl border border-[#C6DBCC] bg-[#EDF3EE] px-3 py-2 text-[11px] font-medium text-[#2E5E42]">
          {status}
        </div>
      )}
    </div>
  );

  if (variant === "inline") {
    return <div className="rounded-2xl border border-[#E6E2D8] bg-white/75 p-5">{panelBody}</div>;
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Wallpaper & Adaptive Glass Theme"
        className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#ECEAE4] bg-white/80 text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
      >
        {theme.preset_id === "custom" ? <ImageIcon className="h-4 w-4" /> : <Palette className="h-4 w-4" />}
      </button>

      {open && (
        <div className="wt-card absolute right-0 top-11 z-50 w-[340px] p-4 shadow-2xl sm:w-[440px]">
          {panelBody}
        </div>
      )}
    </div>
  );
}
