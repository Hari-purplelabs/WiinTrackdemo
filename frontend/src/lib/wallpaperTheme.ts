"use client";

export interface WallpaperThemeConfig {
  preset_id: string;
  custom_url?: string;
  mode: "auto" | "light" | "dark";
  resolved_mode: "light" | "dark";
  tint_rgb: string;
  accent_rgb: string;
  frost: number; // 0..65
}

export interface WallpaperPreset {
  id: string;
  label: string;
  subtitle: string;
  defaultMode: "light" | "dark";
  tint_rgb: string;
  accent_rgb: string;
  previewCss: string;
  stageCss: string;
}

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: "alabaster",
    label: "Sculpted Alabaster",
    subtitle: "Default Wiintrack Studio",
    defaultMode: "light",
    tint_rgb: "255, 254, 251",
    accent_rgb: "220, 95, 48",
    previewCss: "linear-gradient(145deg, #F6F4EF 0%, #E7E2D8 100%)",
    stageCss: "",
  },
  {
    id: "warm_linen",
    label: "Tiruppur Linen",
    subtitle: "Warm Champagne & Sand",
    defaultMode: "light",
    tint_rgb: "252, 241, 224",
    accent_rgb: "184, 122, 24",
    previewCss: "linear-gradient(140deg, #FBF3E4 0%, #ECD7B9 55%, #DFC29B 100%)",
    stageCss:
      "radial-gradient(ellipse 75% 60% at 15% 10%, rgba(255,248,232,0.95) 0%, transparent 65%), radial-gradient(ellipse 65% 60% at 88% 18%, rgba(226,184,126,0.68) 0%, transparent 62%), radial-gradient(ellipse 65% 58% at 72% 90%, rgba(214,166,108,0.58) 0%, transparent 65%), linear-gradient(155deg, #F8EFE0 0%, #EBDCBF 52%, #DFC8A2 100%)",
  },
  {
    id: "coastal_mist",
    label: "Coastal Mist",
    subtitle: "Cool Ocean Glass",
    defaultMode: "light",
    tint_rgb: "234, 244, 250",
    accent_rgb: "38, 108, 156",
    previewCss: "linear-gradient(140deg, #E8F3F8 0%, #C4DCE8 55%, #9FC3D8 100%)",
    stageCss:
      "radial-gradient(ellipse 72% 58% at 14% 8%, rgba(244,250,255,0.95) 0%, transparent 64%), radial-gradient(ellipse 64% 58% at 86% 14%, rgba(132,184,218,0.58) 0%, transparent 62%), radial-gradient(ellipse 62% 54% at 22% 88%, rgba(146,198,196,0.52) 0%, transparent 64%), linear-gradient(155deg, #EBF4F8 0%, #CFE2EE 52%, #B5D0E2 100%)",
  },
  {
    id: "sage_botanical",
    label: "Botanical Sage",
    subtitle: "Tranquil Eucalyptus",
    defaultMode: "light",
    tint_rgb: "236, 246, 238",
    accent_rgb: "54, 114, 82",
    previewCss: "linear-gradient(140deg, #EAF4EC 0%, #C7DFCE 55%, #A3C6AF 100%)",
    stageCss:
      "radial-gradient(ellipse 70% 56% at 16% 10%, rgba(246,252,247,0.94) 0%, transparent 64%), radial-gradient(ellipse 64% 56% at 86% 18%, rgba(142,186,158,0.58) 0%, transparent 62%), radial-gradient(ellipse 58% 55% at 74% 86%, rgba(176,198,162,0.52) 0%, transparent 64%), linear-gradient(155deg, #ECF5EE 0%, #D3E6D8 52%, #BAD4C2 100%)",
  },
  {
    id: "sunset_terracotta",
    label: "Terracotta Dawn",
    subtitle: "Warm Sunset Clay",
    defaultMode: "light",
    tint_rgb: "252, 236, 226",
    accent_rgb: "204, 82, 42",
    previewCss: "linear-gradient(140deg, #FCECE2 0%, #F1C4AC 55%, #DF9E82 100%)",
    stageCss:
      "radial-gradient(ellipse 70% 58% at 16% 8%, rgba(255,244,236,0.95) 0%, transparent 64%), radial-gradient(ellipse 66% 58% at 85% 15%, rgba(232,146,104,0.56) 0%, transparent 62%), radial-gradient(ellipse 62% 56% at 24% 88%, rgba(226,174,118,0.52) 0%, transparent 64%), linear-gradient(155deg, #FBF0E8 0%, #F0D4C2 52%, #E2B8A0 100%)",
  },
  {
    id: "obsidian_slate",
    label: "Obsidian Studio",
    subtitle: "Dark Smoked Glass",
    defaultMode: "dark",
    tint_rgb: "32, 30, 28",
    accent_rgb: "238, 126, 72",
    previewCss: "linear-gradient(145deg, #272420 0%, #161412 58%, #0E0D0C 100%)",
    stageCss:
      "radial-gradient(ellipse 65% 54% at 14% 12%, rgba(224,116,60,0.24) 0%, transparent 62%), radial-gradient(ellipse 62% 52% at 86% 18%, rgba(196,144,54,0.18) 0%, transparent 62%), radial-gradient(ellipse 58% 52% at 76% 86%, rgba(84,124,104,0.18) 0%, transparent 64%), linear-gradient(155deg, #1E1C1A 0%, #141311 54%, #0B0A09 100%)",
  },
  {
    id: "midnight_sapphire",
    label: "Midnight Sapphire",
    subtitle: "Deep Royal Obsidian",
    defaultMode: "dark",
    tint_rgb: "20, 30, 48",
    accent_rgb: "234, 178, 76",
    previewCss: "linear-gradient(145deg, #1B2C4A 0%, #0F1A2E 58%, #080E1A 100%)",
    stageCss:
      "radial-gradient(ellipse 68% 54% at 18% 12%, rgba(56,118,204,0.28) 0%, transparent 62%), radial-gradient(ellipse 60% 52% at 85% 20%, rgba(218,162,56,0.20) 0%, transparent 60%), radial-gradient(ellipse 58% 50% at 72% 88%, rgba(44,128,154,0.22) 0%, transparent 64%), linear-gradient(155deg, #16233B 0%, #0E1729 54%, #070C17 100%)",
  },
];

export const DEFAULT_WALLPAPER_THEME: WallpaperThemeConfig = {
  preset_id: "alabaster",
  custom_url: "",
  mode: "auto",
  resolved_mode: "light",
  tint_rgb: "255, 254, 251",
  accent_rgb: "220, 95, 48",
  frost: 22,
};

const STORAGE_KEY = "wiintrack_wallpaper_theme_v1";

export function loadCachedWallpaperTheme(): WallpaperThemeConfig {
  if (typeof window === "undefined") return DEFAULT_WALLPAPER_THEME;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WALLPAPER_THEME;
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_WALLPAPER_THEME, ...parsed };
  } catch {
    return DEFAULT_WALLPAPER_THEME;
  }
}

export function normalizeWallpaperConfig(raw: unknown): WallpaperThemeConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_WALLPAPER_THEME;
  const obj = raw as Partial<WallpaperThemeConfig>;
  const preset = WALLPAPER_PRESETS.find((p) => p.id === obj.preset_id);
  const resolved: "light" | "dark" =
    obj.mode === "dark"
      ? "dark"
      : obj.mode === "light"
        ? "light"
        : obj.resolved_mode === "dark" || preset?.defaultMode === "dark"
          ? "dark"
          : "light";
  return {
    preset_id: obj.preset_id || "alabaster",
    custom_url: obj.custom_url || "",
    mode: obj.mode || "auto",
    resolved_mode: resolved,
    tint_rgb: obj.tint_rgb || preset?.tint_rgb || DEFAULT_WALLPAPER_THEME.tint_rgb,
    accent_rgb: obj.accent_rgb || preset?.accent_rgb || DEFAULT_WALLPAPER_THEME.accent_rgb,
    frost: typeof obj.frost === "number" ? Math.max(0, Math.min(65, obj.frost)) : 22,
  };
}

/**
 * Samples an uploaded wallpaper image via an offscreen 64x64 Canvas to automatically compute:
 * - Perceived luminance (determines Light Glass vs. Dark Smoked Glass)
 * - Dominant ambient tint RGB (harmonizes every sidebar, topbar, card & modal)
 * - Most vibrant accent RGB (subtle accent reflection)
 */
export function extractThemeFromImage(imageSrc: string): Promise<{
  resolved_mode: "light" | "dark";
  tint_rgb: string;
  accent_rgb: string;
}> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve({ resolved_mode: "light", tint_rgb: "245, 242, 236", accent_rgb: "220, 95, 48" });
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = 64;
        c.height = 64;
        const ctx = c.getContext("2d");
        if (!ctx) {
          resolve({ resolved_mode: "light", tint_rgb: "245, 242, 236", accent_rgb: "220, 95, 48" });
          return;
        }
        ctx.drawImage(img, 0, 0, 64, 64);
        const pixels = ctx.getImageData(0, 0, 64, 64).data;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;
        let bestSat = -1;
        let accR = 220;
        let accG = 95;
        let accB = 48;

        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i];
          const g = pixels[i + 1];
          const b = pixels[i + 2];
          const a = pixels[i + 3];
          if (a < 120) continue;
          rSum += r;
          gSum += g;
          bSum += b;
          count += 1;

          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const lum = (maxC + minC) / 510;
          const sat = maxC === minC ? 0 : (maxC - minC) / (1 - Math.abs(2 * lum - 1)) / 255;
          if (lum > 0.24 && lum < 0.78 && sat > bestSat) {
            bestSat = sat;
            accR = r;
            accG = g;
            accB = b;
          }
        }
        const avgR = count ? Math.round(rSum / count) : 235;
        const avgG = count ? Math.round(gSum / count) : 232;
        const avgB = count ? Math.round(bSum / count) : 226;
        const luma = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB;
        const resolved_mode: "light" | "dark" = luma < 128 ? "dark" : "light";

        // Soften tint toward glass base so text contrast always stays executive-grade
        const tintR = resolved_mode === "dark" ? Math.round(avgR * 0.35 + 14) : Math.round(avgR * 0.28 + 184);
        const tintG = resolved_mode === "dark" ? Math.round(avgG * 0.35 + 14) : Math.round(avgG * 0.28 + 184);
        const tintB = resolved_mode === "dark" ? Math.round(avgB * 0.35 + 14) : Math.round(avgB * 0.28 + 184);

        resolve({
          resolved_mode,
          tint_rgb: `${tintR}, ${tintG}, ${tintB}`,
          accent_rgb: `${accR}, ${accG}, ${accB}`,
        });
      } catch {
        resolve({ resolved_mode: "light", tint_rgb: "245, 242, 236", accent_rgb: "220, 95, 48" });
      }
    };
    img.onerror = () => {
      resolve({ resolved_mode: "light", tint_rgb: "245, 242, 236", accent_rgb: "220, 95, 48" });
    };
    img.src = imageSrc;
  });
}

/**
 * Applies the selected wallpaper & adaptive color palette globally across `:root`
 * so EVERY menu, sidebar, topbar, tab, page, modal & mobile bar updates together instantly.
 */
export function applyWallpaperTheme(
  cfg: WallpaperThemeConfig,
  resolveMediaUrl?: (path: string) => string
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const norm = normalizeWallpaperConfig(cfg);
  const preset = WALLPAPER_PRESETS.find((p) => p.id === norm.preset_id);

  const isCustom = norm.preset_id === "custom" && Boolean(norm.custom_url);
  const isDefault = norm.preset_id === "alabaster" && !isCustom;
  const mode = norm.mode === "auto" ? norm.resolved_mode : norm.mode;

  root.dataset.wtThemeMode = mode;
  root.dataset.wtWallpaper = isDefault ? "default" : isCustom ? "custom" : "preset";

  root.style.setProperty("--wt-tint-rgb", norm.tint_rgb);
  root.style.setProperty("--wt-accent-rgb", norm.accent_rgb);
  root.style.setProperty("--wt-frost-alpha", (norm.frost / 100).toFixed(2));

  if (isCustom && norm.custom_url) {
    const resolvedUrl = resolveMediaUrl ? resolveMediaUrl(norm.custom_url) : norm.custom_url;
    root.style.setProperty("--wt-wallpaper-image", `url("${resolvedUrl}")`);
    root.style.setProperty("--wt-wallpaper-gradient", "none");
  } else if (preset && preset.stageCss) {
    root.style.setProperty("--wt-wallpaper-image", "none");
    root.style.setProperty("--wt-wallpaper-gradient", preset.stageCss);
  } else {
    root.style.setProperty("--wt-wallpaper-image", "none");
    root.style.setProperty("--wt-wallpaper-gradient", "none");
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...norm, resolved_mode: mode }));
  } catch {
    // ignore storage quota
  }
}
