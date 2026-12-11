"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Anchor,
  ArrowLeft,
  ArrowUpRight,
  Compass,
  Maximize2,
  Moon,
  Pause,
  Play,
  Ship,
  Sun,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { GlobalRouteItem } from "@/lib/types";
import { getCoastRings, getLandDots, getRouteWaypoints, type LatLon } from "@/lib/earthGeometry";

interface Props {
  mode: "compact" | "expanded" | "buyer_card";
  routes: GlobalRouteItem[];
  initialPoId?: number | null;
  initialBuyer?: string | null;
  onExpand?: (poId?: number | null, buyerName?: string | null) => void;
  onBack?: () => void;
  onOpenBuyer?: (buyerName: string, poId: number) => void;
}

const DEG = Math.PI / 180;

function latLonToVec3(lat: number, lon: number, r = 1): [number, number, number] {
  const phi = (90 - lat) * DEG;
  const theta = (lon + 180) * DEG;
  return [
    -r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta),
  ];
}

function projectPoint(
  lat: number,
  lon: number,
  rotLon: number,
  rotLat: number,
  cx: number,
  cy: number,
  radius: number,
  alt = 1
): { x: number; y: number; z: number } {
  const [vx, vy, vz] = latLonToVec3(lat, lon, alt);
  const cosY = Math.cos(rotLon);
  const sinY = Math.sin(rotLon);
  const x1 = vx * cosY - vz * sinY;
  const z1 = vx * sinY + vz * cosY;

  const cosX = Math.cos(rotLat);
  const sinX = Math.sin(rotLat);
  const y2 = vy * cosX - z1 * sinX;
  const z2 = vy * sinX + z1 * cosX;

  return {
    x: cx + x1 * radius,
    y: cy - y2 * radius,
    z: z2,
  };
}

function interpolateSeaLane(waypoints: LatLon[], stepsPerSeg = 14): LatLon[] {
  if (waypoints.length < 2) return waypoints;
  const out: LatLon[] = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [la1, lo1] = waypoints[i];
    const [la2, lo2] = waypoints[i + 1];
    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      out.push([la1 + (la2 - la1) * t, lo1 + (lo2 - lo1) * t]);
    }
  }
  out.push(waypoints[waypoints.length - 1]);
  return out;
}

function fmtInrCrore(v: number): string {
  if (!v) return "₹0";
  if (v >= 10_000_000) return `₹${(v / 10_000_000).toFixed(2)} Cr`;
  if (v >= 100_000) return `₹${(v / 100_000).toFixed(1)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

export default function ExportGlobe3D({
  mode,
  routes,
  initialPoId = null,
  initialBuyer = null,
  onExpand,
  onBack,
  onOpenBuyer,
}: Props) {
  const [theme, setTheme] = useState<"porcelain" | "obsidian">("porcelain");
  const [autoSpin, setAutoSpin] = useState(mode !== "buyer_card");
  const [selectedPoId, setSelectedPoId] = useState<number | null>(initialPoId);
  const [zoom, setZoom] = useState(mode === "buyer_card" ? 1.18 : 1.0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Focus initial route
  const filteredRoutes = useMemo(() => {
    if (mode === "buyer_card" && initialBuyer) {
      const needle = initialBuyer.toLowerCase();
      const matched = routes.filter((r) => r.buyer_name.toLowerCase().includes(needle));
      return matched.length > 0 ? matched : routes.slice(0, 3);
    }
    return routes;
  }, [routes, mode, initialBuyer]);

  const activeRoute = useMemo(() => {
    if (selectedPoId) {
      const found = filteredRoutes.find((r) => r.po_id === selectedPoId);
      if (found) return found;
    }
    if (initialBuyer) {
      const needle = initialBuyer.toLowerCase();
      const found = filteredRoutes.find((r) => r.buyer_name.toLowerCase().includes(needle));
      if (found) return found;
    }
    return filteredRoutes[0] || null;
  }, [filteredRoutes, selectedPoId, initialBuyer]);

  // Precompute dense interpolated sea lanes
  const preparedRoutes = useMemo(() => {
    return filteredRoutes.map((r) => {
      const wp = getRouteWaypoints(
        r.corridor,
        r.origin_lat,
        r.origin_lon,
        r.dest_lat,
        r.dest_lon
      );
      return {
        ...r,
        densePath: interpolateSeaLane(wp, 10),
      };
    });
  }, [filteredRoutes]);

  // Camera state in ref for 60fps Canvas loop
  const camRef = useRef({
    rotLon: -((42 + 180) * DEG) + Math.PI / 2, // Center on India -> Suez -> Europe corridor!
    rotLat: 24 * DEG,
    targetLon: null as number | null,
    targetLat: null as number | null,
    velLon: 0,
    velLat: 0,
    dragging: false,
    movedPx: 0,
    lastX: 0,
    lastY: 0,
    zoom: mode === "buyer_card" ? 1.18 : 1.0,
    autoSpin: mode !== "buyer_card",
    theme: "porcelain" as "porcelain" | "obsidian",
    selectedPoId: initialPoId as number | null,
  });

  useEffect(() => {
    camRef.current.zoom = zoom;
  }, [zoom]);

  useEffect(() => {
    camRef.current.autoSpin = autoSpin;
  }, [autoSpin]);

  useEffect(() => {
    camRef.current.theme = theme;
  }, [theme]);

  useEffect(() => {
    camRef.current.selectedPoId = activeRoute?.po_id ?? null;
    if (activeRoute) {
      // Smoothly pan toward midpoint between Tuticorin and buyer destination
      const midLon = (activeRoute.origin_lon + activeRoute.dest_lon) / 2;
      const midLat = Math.max(-35, Math.min(52, (activeRoute.origin_lat + activeRoute.dest_lat) / 2));
      camRef.current.targetLon = -((midLon + 180) * DEG) + Math.PI / 2;
      camRef.current.targetLat = midLat * DEG;
    }
  }, [activeRoute]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const landDots = getLandDots();
    const coastRings = getCoastRings();

    let rafId = 0;
    let width = 320;
    let height = 320;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(200, Math.floor(rect.width));
      height = Math.max(200, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const draw = (now: number) => {
      const cam = camRef.current;
      const isDark = cam.theme === "obsidian";

      // Smooth target easing or gentle spin
      if (!cam.dragging) {
        if (cam.targetLon !== null && cam.targetLat !== null) {
          let dLon = cam.targetLon - cam.rotLon;
          while (dLon > Math.PI) dLon -= Math.PI * 2;
          while (dLon < -Math.PI) dLon += Math.PI * 2;
          const dLat = cam.targetLat - cam.rotLat;
          cam.rotLon += dLon * 0.085;
          cam.rotLat += dLat * 0.085;
          if (Math.abs(dLon) < 0.005 && Math.abs(dLat) < 0.005) {
            cam.targetLon = null;
            cam.targetLat = null;
          }
        } else {
          cam.rotLon += cam.velLon;
          cam.rotLat = Math.max(-1.05, Math.min(1.05, cam.rotLat + cam.velLat));
          cam.velLon *= 0.94;
          cam.velLat *= 0.92;
          if (cam.autoSpin && Math.abs(cam.velLon) < 0.0012) {
            cam.rotLon -= 0.0018;
          }
        }
      }

      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;
      const baseR = Math.min(width, height) * (mode === "compact" ? 0.43 : 0.41);
      const R = baseR * cam.zoom;

      // 1. Atmospheric outer halo
      const halo = ctx.createRadialGradient(cx, cy, R * 0.85, cx, cy, R * 1.24);
      if (isDark) {
        halo.addColorStop(0, "rgba(220, 95, 48, 0.16)");
        halo.addColorStop(0.55, "rgba(182, 134, 48, 0.08)");
        halo.addColorStop(1, "rgba(20, 18, 16, 0)");
      } else {
        halo.addColorStop(0, "rgba(220, 95, 48, 0.12)");
        halo.addColorStop(0.6, "rgba(188, 178, 160, 0.14)");
        halo.addColorStop(1, "rgba(246, 245, 242, 0)");
      }
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.24, 0, Math.PI * 2);
      ctx.fill();

      // 2. Sphere ocean body with 3D porcelain or obsidian shading
      const ocean = ctx.createRadialGradient(
        cx - R * 0.34,
        cy - R * 0.34,
        R * 0.06,
        cx,
        cy,
        R * 1.04
      );
      if (isDark) {
        ocean.addColorStop(0, "#2E2B27");
        ocean.addColorStop(0.55, "#1B1917");
        ocean.addColorStop(1, "#0E0D0C");
      } else {
        ocean.addColorStop(0, "#FFFFFF");
        ocean.addColorStop(0.52, "#F3F0E9");
        ocean.addColorStop(0.86, "#E3DDD2");
        ocean.addColorStop(1, "#CFC7B9");
      }
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fillStyle = ocean;
      ctx.fill();

      // Clip interior for graticule + continents
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.clip();

      // 3. Subtle latitude/longitude graticule
      ctx.strokeStyle = isDark ? "rgba(255,255,255,0.055)" : "rgba(116,108,95,0.11)";
      ctx.lineWidth = 0.65;
      for (let lat = -60; lat <= 60; lat += 30) {
        ctx.beginPath();
        let started = false;
        let prevX = 0;
        let prevY = 0;
        for (let lon = -180; lon <= 180; lon += 6) {
          const p = projectPoint(lat, lon, cam.rotLon, cam.rotLat, cx, cy, R);
          if (p.z > 0.02) {
            if (!started || Math.hypot(p.x - prevX, p.y - prevY) > R * 0.32) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
            prevX = p.x;
            prevY = p.y;
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }
      for (let lon = -180; lon < 180; lon += 30) {
        ctx.beginPath();
        let started = false;
        let prevX = 0;
        let prevY = 0;
        for (let lat = -84; lat <= 84; lat += 6) {
          const p = projectPoint(lat, lon, cam.rotLon, cam.rotLat, cx, cy, R);
          if (p.z > 0.02) {
            if (!started || Math.hypot(p.x - prevX, p.y - prevY) > R * 0.32) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
            prevX = p.x;
            prevY = p.y;
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }

      // 4. Natural Earth 110m front-hemisphere coastlines (guarded against wrap jumps!)
      ctx.strokeStyle = isDark ? "rgba(244,218,162,0.22)" : "rgba(96,86,74,0.26)";
      ctx.lineWidth = 0.8;
      for (let r = 0; r < coastRings.length; r++) {
        const ring = coastRings[r];
        ctx.beginPath();
        let started = false;
        let prevX = 0;
        let prevY = 0;
        for (let i = 0; i < ring.length; i++) {
          const p = projectPoint(ring[i][0], ring[i][1], cam.rotLon, cam.rotLat, cx, cy, R);
          if (p.z > 0.03) {
            if (!started || Math.hypot(p.x - prevX, p.y - prevY) > R * 0.32) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
            prevX = p.x;
            prevY = p.y;
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }

      // 5. 2,785 Natural Earth Fibonacci land dots with 3D Lambertian illumination
      const dotR = Math.max(0.85, R * 0.0072);
      for (let i = 0; i < landDots.length; i++) {
        const [la, lo] = landDots[i];
        const p = projectPoint(la, lo, cam.rotLon, cam.rotLat, cx, cy, R);
        if (p.z <= 0.02) continue;
        const shade = Math.max(0.28, Math.min(1, 0.34 + p.z * 0.66));
        if (isDark) {
          ctx.fillStyle = `rgba(218, 198, 165, ${(0.22 + shade * 0.56).toFixed(2)})`;
        } else {
          ctx.fillStyle = `rgba(92, 84, 74, ${(0.22 + shade * 0.52).toFixed(2)})`;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotR * (0.75 + p.z * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      // 6. Specular rim highlight on sphere edge
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.strokeStyle = isDark ? "rgba(255,244,220,0.22)" : "rgba(255,255,255,0.92)";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // 7. Curved 3D Maritime Sea Routes + Animated Vessel Pulses
      const tPulse = (now * 0.00024) % 1;
      for (let idx = 0; idx < preparedRoutes.length; idx++) {
        const route = preparedRoutes[idx];
        const isSelected = cam.selectedPoId === route.po_id || preparedRoutes.length === 1;
        const path = route.densePath;
        const routeColor = route.color || "#DC5F30";

        // Draw curved 3D sea lane
        ctx.beginPath();
        let started = false;
        let prevX = 0;
        let prevY = 0;
        for (let i = 0; i < path.length; i++) {
          const frac = i / Math.max(1, path.length - 1);
          const lift = 1 + Math.sin(frac * Math.PI) * (isSelected ? 0.048 : 0.025);
          const p = projectPoint(path[i][0], path[i][1], cam.rotLon, cam.rotLat, cx, cy, R, lift);
          if (p.z > -0.04) {
            if (!started || Math.hypot(p.x - prevX, p.y - prevY) > R * 0.34) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
            prevX = p.x;
            prevY = p.y;
          } else {
            started = false;
          }
        }
        ctx.strokeStyle = isSelected
          ? routeColor
          : isDark
            ? "rgba(232,166,94,0.34)"
            : "rgba(220,95,48,0.34)";
        ctx.lineWidth = isSelected ? 2.5 : 1.15;
        ctx.stroke();

        // Moving vessel pulse along active route(s)
        const vIdx = Math.floor(((tPulse + idx * 0.19) % 1) * (path.length - 1));
        const vp = path[vIdx];
        if (vp) {
          const frac = vIdx / Math.max(1, path.length - 1);
          const lift = 1 + Math.sin(frac * Math.PI) * (isSelected ? 0.048 : 0.025);
          const pt = projectPoint(vp[0], vp[1], cam.rotLon, cam.rotLat, cx, cy, R, lift);
          if (pt.z > 0.02) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, isSelected ? 4.2 : 2.3, 0, Math.PI * 2);
            ctx.fillStyle = isSelected ? "#FFFFFF" : routeColor;
            ctx.fill();
            if (isSelected) {
              ctx.strokeStyle = routeColor;
              ctx.lineWidth = 2;
              ctx.stroke();
            }
          }
        }

        // Destination buyer port beacon + crisp label
        const destP = projectPoint(
          route.dest_lat,
          route.dest_lon,
          cam.rotLon,
          cam.rotLat,
          cx,
          cy,
          R,
          1.01
        );
        if (destP.z > 0.05) {
          const pulseR = isSelected ? 6 + Math.sin(now * 0.005) * 2.2 : 3.6;
          ctx.beginPath();
          ctx.arc(destP.x, destP.y, pulseR, 0, Math.PI * 2);
          ctx.fillStyle = isSelected
            ? "rgba(220, 95, 48, 0.24)"
            : "rgba(63, 105, 81, 0.18)";
          ctx.fill();

          ctx.beginPath();
          ctx.arc(destP.x, destP.y, isSelected ? 3.5 : 2.3, 0, Math.PI * 2);
          ctx.fillStyle = routeColor;
          ctx.fill();
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = 1.1;
          ctx.stroke();

          if ((isSelected || mode === "expanded") && destP.z > 0.22) {
            ctx.font = `${isSelected ? "600 10.5px" : "500 9.5px"} Inter, system-ui, sans-serif`;
            const lbl = `${route.dest_country} · ${route.dest_port.split(",")[0]}`;
            const tw = ctx.measureText(lbl).width;
            const bx = destP.x + 8;
            const by = destP.y - 9;
            ctx.fillStyle = isDark ? "rgba(22,21,20,0.84)" : "rgba(255,255,255,0.88)";
            ctx.beginPath();
            ctx.roundRect(bx - 5, by - 9, tw + 10, 16, 6);
            ctx.fill();
            ctx.strokeStyle = isDark ? "rgba(255,255,255,0.14)" : "rgba(22,21,20,0.1)";
            ctx.lineWidth = 0.7;
            ctx.stroke();
            ctx.fillStyle = isDark ? "#F7F4EE" : "#161514";
            ctx.fillText(lbl, bx, by + 2.5);
          }
        }
      }

      // 8. Origin Beacon: VOC Port Tuticorin, Tamil Nadu (8.76°N, 78.13°E)
      const originLat = activeRoute?.origin_lat ?? 8.76;
      const originLon = activeRoute?.origin_lon ?? 78.13;
      const originP = projectPoint(originLat, originLon, cam.rotLon, cam.rotLat, cx, cy, R, 1.01);
      if (originP.z > 0.04) {
        const ringR = 7 + ((now * 0.012) % 8);
        const alpha = Math.max(0, 0.45 - (ringR - 7) * 0.055);
        ctx.beginPath();
        ctx.arc(originP.x, originP.y, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(220, 95, 48, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(originP.x, originP.y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = "#DC5F30";
        ctx.fill();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (originP.z > 0.2) {
          ctx.font = "700 10px Inter, system-ui, sans-serif";
          const lbl = "Tuticorin, IN";
          const tw = ctx.measureText(lbl).width;
          ctx.fillStyle = "rgba(22,21,20,0.88)";
          ctx.beginPath();
          ctx.roundRect(originP.x + 8, originP.y - 10, tw + 10, 16, 6);
          ctx.fill();
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(lbl, originP.x + 13, originP.y + 1.5);
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [preparedRoutes, activeRoute, mode]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cam = camRef.current;
    cam.dragging = true;
    cam.movedPx = 0;
    cam.lastX = e.clientX;
    cam.lastY = e.clientY;
    cam.targetLon = null;
    cam.targetLat = null;
    (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cam = camRef.current;
    if (!cam.dragging) return;
    const dx = e.clientX - cam.lastX;
    const dy = e.clientY - cam.lastY;
    cam.movedPx += Math.hypot(dx, dy);
    cam.lastX = e.clientX;
    cam.lastY = e.clientY;
    cam.rotLon += dx * 0.0068;
    cam.rotLat = Math.max(-1.05, Math.min(1.05, cam.rotLat + dy * 0.0068));
    cam.velLon = dx * 0.0024;
    cam.velLat = dy * 0.002;
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cam = camRef.current;
    const wasTap = cam.movedPx < 6;
    cam.dragging = false;
    try {
      (e.currentTarget as HTMLCanvasElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (wasTap && mode === "compact" && onExpand) {
      onExpand(activeRoute?.po_id ?? null, activeRoute?.buyer_name ?? null);
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (mode !== "expanded" && !e.ctrlKey) return;
    e.preventDefault();
    setZoom((z) => Math.max(0.78, Math.min(1.85, Number((z - e.deltaY * 0.0012).toFixed(2)))));
  };

  const uniqueCountries = useMemo(
    () => Array.from(new Set(filteredRoutes.map((r) => r.dest_country))).filter(Boolean),
    [filteredRoutes]
  );

  // =========================================================================
  // COMPACT OVERVIEW TILE MODE (Live spinning globe inside Overview!)
  // =========================================================================
  if (mode === "compact") {
    return (
      <div className="wt-card overflow-hidden p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FFF3EC] text-[#DC5F30]">
                <Compass className="h-4 w-4" />
              </span>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[#161514]">
                Global Export Corridors
              </h2>
            </div>
            <p className="mt-1 text-xs text-[#7E7A72]">
              {filteredRoutes.length} active sea lane{filteredRoutes.length === 1 ? "" : "s"} across{" "}
              {uniqueCountries.length || 1} countr{uniqueCountries.length === 1 ? "y" : "ies"} · Tap globe to expand
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "porcelain" ? "obsidian" : "porcelain"))}
              title="Toggle Porcelain / Obsidian finish"
              className="rounded-xl border border-white/80 bg-white/70 p-1.5 text-[#5B5852] transition hover:bg-white hover:text-[#161514]"
            >
              {theme === "porcelain" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            </button>
            {onExpand && (
              <button
                type="button"
                onClick={() => onExpand(activeRoute?.po_id ?? null, activeRoute?.buyer_name ?? null)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3 py-1.5 text-[11px] font-semibold text-white shadow-xs transition hover:bg-[#2B2926]"
              >
                <Maximize2 className="h-3 w-3" />
                Expand Globe
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-12">
          {/* Live Interactive 3D Canvas — Tap to Expand, Drag to Spin */}
          <div
            ref={containerRef}
            className={`relative h-[265px] cursor-grab overflow-hidden rounded-2xl border active:cursor-grabbing md:col-span-7 ${
              theme === "obsidian"
                ? "border-[#2F2B27] bg-gradient-to-br from-[#1C1A18] to-[#100F0E]"
                : "border-white/85 bg-gradient-to-br from-white/55 to-[#EBE6DC]/45"
            }`}
          >
            <canvas
              ref={canvasRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onWheel={onWheel}
              className="block h-full w-full touch-none"
            />
            <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[10px]">
              <span
                className={`rounded-full px-2.5 py-0.5 font-medium backdrop-blur-md ${
                  theme === "obsidian"
                    ? "bg-black/45 text-white/80"
                    : "bg-white/80 text-[#5B5852]"
                }`}
              >
                Drag to spin · Tap to open full-screen map
              </span>
            </div>
          </div>

          {/* Active Sea Shipments Quick List */}
          <div className="flex flex-col justify-between gap-2 md:col-span-5">
            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8C8880]">
                Active Sea Corridors
              </div>
              <div className="max-h-[212px] space-y-1.5 overflow-y-auto pr-0.5">
                {filteredRoutes.slice(0, 6).map((r) => {
                  const isSel = activeRoute?.po_id === r.po_id;
                  return (
                    <button
                      key={r.po_id}
                      type="button"
                      onClick={() => setSelectedPoId(r.po_id)}
                      onDoubleClick={() => onExpand?.(r.po_id, r.buyer_name)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                        isSel
                          ? "border-[#DC5F30]/45 bg-[#FFF6F1]/90 shadow-xs"
                          : "border-white/80 bg-white/65 hover:bg-white/90"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: r.color || "#DC5F30" }}
                          />
                          <span className="truncate text-xs font-semibold text-[#161514]">
                            {r.buyer_name}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[#7E7A72]">
                          {r.origin_port.split(" ")[0]} → {r.dest_port} · {r.transit_days}d sea
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[11px] font-bold tabular-nums text-[#8A5A0A]">
                          {fmtInrCrore(r.value_inr)}
                        </div>
                        <div className="text-[10px] text-[#8C8880]">
                          {r.shipment_date ? r.shipment_date.slice(5) : "TBD"}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {filteredRoutes.length === 0 && (
                  <div className="rounded-xl border border-dashed border-[#DFDCD4] p-4 text-center text-xs text-[#8C8880]">
                    No active export sea routes yet.
                  </div>
                )}
              </div>
            </div>

            {activeRoute && onExpand && (
              <button
                type="button"
                onClick={() => onExpand(activeRoute.po_id, activeRoute.buyer_name)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#DC5F30]/35 bg-[#FFF5EF]/90 py-2 text-xs font-semibold text-[#B5471F] transition hover:bg-[#FFEBE0]"
              >
                <Ship className="h-3.5 w-3.5" />
                Trace {activeRoute.dest_country} Sea Route Full-Screen
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // BUYER DOSSIER EMBEDDED CARD MODE
  // =========================================================================
  if (mode === "buyer_card") {
    return (
      <div className="wt-card overflow-hidden p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Anchor className="h-4 w-4 text-[#DC5F30]" />
              <h3 className="text-sm font-semibold text-[#161514]">
                Buyer Location &amp; Maritime Corridor
              </h3>
            </div>
            {activeRoute && (
              <p className="mt-0.5 text-xs text-[#7E7A72]">
                {activeRoute.origin_port} → {activeRoute.dest_port} ({activeRoute.dest_country}) · Est.{" "}
                {activeRoute.transit_days} days ocean transit
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "porcelain" ? "obsidian" : "porcelain"))}
              className="rounded-xl border border-white/80 bg-white/75 p-1.5 text-[#5B5852] hover:bg-white"
            >
              {theme === "porcelain" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            </button>
            {onExpand && (
              <button
                type="button"
                onClick={() => onExpand(activeRoute?.po_id ?? null, initialBuyer)}
                className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2B2926]"
              >
                <Maximize2 className="h-3 w-3" />
                Full Globe
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 grid gap-4 md:grid-cols-12">
          <div
            ref={containerRef}
            className={`relative h-[225px] cursor-grab overflow-hidden rounded-2xl border active:cursor-grabbing md:col-span-7 ${
              theme === "obsidian"
                ? "border-[#2F2B27] bg-gradient-to-br from-[#1C1A18] to-[#100F0E]"
                : "border-white/85 bg-gradient-to-br from-white/55 to-[#EBE6DC]/45"
            }`}
          >
            <canvas
              ref={canvasRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onWheel={onWheel}
              className="block h-full w-full touch-none"
            />
          </div>

          <div className="flex flex-col justify-between gap-2 md:col-span-5">
            {activeRoute ? (
              <div className="space-y-2.5 rounded-2xl border border-white/85 bg-white/70 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8880]">
                    Sea Waybill Route
                  </span>
                  <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                    {activeRoute.transit_days}d Ocean
                  </span>
                </div>
                <div className="space-y-1.5">
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Port of Loading</div>
                    <div className="font-semibold text-[#161514]">{activeRoute.origin_port}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8C8880]">Destination Port</div>
                    <div className="font-semibold text-[#161514]">{activeRoute.dest_port}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 border-t border-[#ECEAE4] pt-2">
                    <div>
                      <div className="text-[10px] text-[#8C8880]">PO Volume</div>
                      <div className="font-bold tabular-nums text-[#161514]">
                        {activeRoute.total_pieces.toLocaleString()} pcs
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8C8880]">Ex-Factory</div>
                      <div className="font-bold tabular-nums text-[#8A5A0A]">
                        {activeRoute.shipment_date || "TBD"}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-[#DFDCD4] p-4 text-xs text-[#8C8880]">
                No sea corridor assigned yet.
              </div>
            )}

            {filteredRoutes.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {filteredRoutes.map((r) => (
                  <button
                    key={r.po_id}
                    type="button"
                    onClick={() => setSelectedPoId(r.po_id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      activeRoute?.po_id === r.po_id
                        ? "bg-[#161514] text-white"
                        : "border border-white/80 bg-white/75 text-[#5B5852] hover:bg-white"
                    }`}
                  >
                    PO {r.po_number}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // EXPANDED FULL-SCREEN 3D EXPORT GLOBE & MARITIME CORRIDORS VIEW
  // =========================================================================
  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/85 bg-white/80 px-3.5 py-2 text-xs font-semibold text-[#161514] shadow-xs backdrop-blur-md transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Overview
            </button>
          )}
          <div>
            <h1 className="text-xl font-bold tracking-[-0.02em] text-[#161514]">
              3D Export Globe &amp; Maritime Corridors
            </h1>
            <p className="text-xs text-[#7E7A72]">
              Interactive Natural Earth 110m globe · VOC Port Tuticorin to {uniqueCountries.length || 1} global buyer markets
            </p>
          </div>
        </div>

        {/* Globe Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded-xl border border-white/85 bg-white/75 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setTheme("porcelain")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                theme === "porcelain" ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              Porcelain
            </button>
            <button
              type="button"
              onClick={() => setTheme("obsidian")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                theme === "obsidian" ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              Obsidian
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAutoSpin((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-white/85 bg-white/75 px-3 py-1.5 text-xs font-semibold text-[#161514] backdrop-blur-md hover:bg-white"
          >
            {autoSpin ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {autoSpin ? "Pause" : "Spin"}
          </button>

          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.8, Number((z - 0.14).toFixed(2))))}
            title="Zoom Out"
            className="rounded-xl border border-white/85 bg-white/75 p-2 text-[#161514] backdrop-blur-md hover:bg-white"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.85, Number((z + 0.14).toFixed(2))))}
            title="Zoom In"
            className="rounded-xl border border-white/85 bg-white/75 p-2 text-[#161514] backdrop-blur-md hover:bg-white"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split Stage */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Large 3D Canvas */}
        <div
          ref={containerRef}
          className={`relative h-[440px] cursor-grab overflow-hidden rounded-[24px] border shadow-lg active:cursor-grabbing sm:h-[540px] lg:col-span-8 ${
            theme === "obsidian"
              ? "border-[#2F2B27] bg-gradient-to-br from-[#1C1A18] via-[#141311] to-[#0C0B0A]"
              : "border-white/90 bg-gradient-to-br from-white/70 via-[#F4F0E8]/60 to-[#E7E0D3]/55 backdrop-blur-2xl"
          }`}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onWheel={onWheel}
            className="block h-full w-full touch-none"
          />

          {/* Floating Selected Corridor HUD */}
          {activeRoute && (
            <div className="wt-glass-pill pointer-events-auto absolute bottom-4 left-4 right-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 sm:right-auto sm:min-w-[360px]">
              <div>
                <div className="flex items-center gap-2 text-xs font-bold text-[#161514]">
                  <Ship className="h-3.5 w-3.5 text-[#DC5F30]" />
                  {activeRoute.buyer_name} · PO {activeRoute.po_number}
                </div>
                <div className="mt-0.5 text-[11px] text-[#5B5852]">
                  {activeRoute.origin_port} → {activeRoute.dest_port} ({activeRoute.dest_country}) ·{" "}
                  <strong>{activeRoute.transit_days} days sea</strong>
                </div>
              </div>
              {onOpenBuyer && (
                <button
                  type="button"
                  onClick={() => onOpenBuyer(activeRoute.buyer_name, activeRoute.po_id)}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2B2926]"
                >
                  Open Buyer PO
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right Corridor Inspector Sidebar */}
        <div className="wt-card flex flex-col p-4 lg:col-span-4">
          <div className="flex items-center justify-between border-b border-[#ECEAE4] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#161514]">Export Shipments &amp; Ports</h2>
              <p className="text-[11px] text-[#7E7A72]">
                Select any PO to focus its port-to-port sea lane
              </p>
            </div>
            <span className="rounded-full bg-[#FFF3EC] px-2.5 py-0.5 text-[11px] font-bold text-[#C25427]">
              {filteredRoutes.length} POs
            </span>
          </div>

          <div className="mt-3 max-h-[450px] flex-1 space-y-2 overflow-y-auto pr-1">
            {filteredRoutes.map((r) => {
              const isSel = activeRoute?.po_id === r.po_id;
              return (
                <div
                  key={r.po_id}
                  onClick={() => setSelectedPoId(r.po_id)}
                  className={`cursor-pointer rounded-2xl border p-3 transition ${
                    isSel
                      ? "border-[#DC5F30]/55 bg-[#FFF6F1]/90 shadow-xs"
                      : "border-white/80 bg-white/65 hover:bg-white/95"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: r.color || "#DC5F30" }}
                        />
                        <span className="truncate text-xs font-bold text-[#161514]">
                          {r.buyer_name}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#6E6A63]">
                        PO {r.po_number} · {r.styles_count} style{r.styles_count === 1 ? "" : "s"} ·{" "}
                        {r.total_pieces.toLocaleString()} pcs
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-xs font-bold tabular-nums text-[#8A5A0A]">
                        {fmtInrCrore(r.value_inr)}
                      </div>
                      <div className="text-[10px] text-[#8C8880]">
                        Ship {r.shipment_date || "TBD"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center justify-between border-t border-[#F0ECE4] pt-2 text-[10.5px] text-[#5B5852]">
                    <span className="truncate">
                      {r.origin_port} → <strong>{r.dest_port}</strong>
                    </span>
                    {onOpenBuyer && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenBuyer(r.buyer_name, r.po_id);
                        }}
                        className="ml-2 shrink-0 font-semibold text-[#DC5F30] hover:underline"
                      >
                        Dossier →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
