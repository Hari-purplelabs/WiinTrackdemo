"use client";

import React, { useId } from "react";

interface Props {
  size?: number;
  mode?: "idle" | "listening" | "speaking";
  className?: string;
}

/**
 * 3D Gyroscopic "WE" Gold Jarvis AI Orb — modeled directly after Wiintrack Exports'
 * concentric brushed-gold HUD emblem with counter-rotating rings, 72 chronometer ticks,
 * cardinal crosshairs, and speed-reactive listening/speaking states.
 */
export default function WeJarvisOrb({ size = 44, mode = "idle", className = "" }: Props) {
  const uid = useId().replace(/:/g, "");
  const modeClass =
    mode === "speaking" ? "we-mode-speaking" : mode === "listening" ? "we-mode-listening" : "";

  // 72 chronometer ticks around radius 76
  const ticks = Array.from({ length: 72 }, (_, i) => {
    const angle = (i * 5 * Math.PI) / 180;
    const major = i % 6 === 0;
    const r1 = major ? 71.5 : 73.5;
    const r2 = major ? 79.5 : 77.5;
    return {
      x1: 100 + Math.cos(angle) * r1,
      y1: 100 + Math.sin(angle) * r1,
      x2: 100 + Math.cos(angle) * r2,
      y2: 100 + Math.sin(angle) * r2,
      major,
    };
  });

  return (
    <div
      className={`we-orb-stage relative inline-flex shrink-0 select-none items-center justify-center ${modeClass} ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* Ambient gold energy aura */}
      <span
        className="pointer-events-none absolute inset-[-10%] rounded-full transition-all duration-300"
        style={{
          background:
            mode === "speaking"
              ? "radial-gradient(circle, rgba(244,208,118,0.52) 0%, rgba(196,138,31,0.18) 54%, transparent 74%)"
              : mode === "listening"
                ? "radial-gradient(circle, rgba(84,214,148,0.42) 0%, rgba(212,158,48,0.18) 56%, transparent 74%)"
                : "radial-gradient(circle, rgba(226,178,74,0.28) 0%, rgba(184,126,22,0.08) 58%, transparent 74%)",
        }}
      />

      <svg
        viewBox="0 0 200 200"
        width={size}
        height={size}
        className="we-gyro-tilt relative z-10 overflow-visible"
      >
        <defs>
          <linearGradient id={`we-gold-ring-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFF0B8" />
            <stop offset="32%" stopColor="#DFAD42" />
            <stop offset="68%" stopColor="#A97014" />
            <stop offset="100%" stopColor="#F6D884" />
          </linearGradient>
          <radialGradient id={`we-medallion-${uid}`} cx="36%" cy="30%" r="72%">
            <stop offset="0%" stopColor="#FCE7A2" />
            <stop offset="38%" stopColor="#D7A132" />
            <stop offset="78%" stopColor="#9B660E" />
            <stop offset="100%" stopColor="#724808" />
          </radialGradient>
          <linearGradient id={`we-sheen-${uid}`} x1="15%" y1="5%" x2="85%" y2="95%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
            <stop offset="45%" stopColor="#FFF5D4" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#3B2303" stopOpacity="0.28" />
          </linearGradient>
        </defs>

        {/* Outer Cardinal Crosshairs + Broken Technical Arcs (Clockwise) */}
        <g className="we-spin-outer" style={{ transformOrigin: "100px 100px" }}>
          <circle
            cx="100"
            cy="100"
            r="92"
            fill="none"
            stroke={`url(#we-gold-ring-${uid})`}
            strokeWidth="1.6"
            strokeDasharray="62 18 24 14 48 20"
            opacity="0.88"
          />
          <circle
            cx="100"
            cy="100"
            r="86"
            fill="none"
            stroke={`url(#we-gold-ring-${uid})`}
            strokeWidth="2.8"
            strokeDasharray="44 28 18 22 52 24"
            strokeLinecap="round"
            opacity="0.92"
          />
          {/* 4 Cardinal HUD Ticks */}
          <line x1="100" y1="2" x2="100" y2="17" stroke="#E5B64C" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="100" y1="183" x2="100" y2="198" stroke="#E5B64C" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="2" y1="100" x2="17" y2="100" stroke="#E5B64C" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="183" y1="100" x2="198" y2="100" stroke="#E5B64C" strokeWidth="2.4" strokeLinecap="round" />
          {/* 4 Diagonal Micro-nodes */}
          <circle cx="35" cy="35" r="2.2" fill="#F8DC88" />
          <circle cx="165" cy="35" r="2.2" fill="#F8DC88" />
          <circle cx="35" cy="165" r="2.2" fill="#F8DC88" />
          <circle cx="165" cy="165" r="2.2" fill="#F8DC88" />
        </g>

        {/* 72 Chronometer Ticks Ring (Counter-Clockwise) */}
        <g className="we-spin-ticks" style={{ transformOrigin: "100px 100px" }}>
          {ticks.map((t, idx) => (
            <line
              key={idx}
              x1={t.x1}
              y1={t.y1}
              x2={t.x2}
              y2={t.y2}
              stroke={t.major ? "#F3CD73" : "#C9932B"}
              strokeWidth={t.major ? "1.9" : "1.1"}
              strokeLinecap="round"
              opacity={t.major ? 0.95 : 0.7}
            />
          ))}
        </g>

        {/* Middle Tech Segment Ring (Reverse Spin) */}
        <g className="we-spin-mid" style={{ transformOrigin: "100px 100px" }}>
          <circle
            cx="100"
            cy="100"
            r="65"
            fill="none"
            stroke={`url(#we-gold-ring-${uid})`}
            strokeWidth="3.4"
            strokeDasharray="34 16 14 14 48 22"
            strokeLinecap="round"
          />
          <circle
            cx="100"
            cy="100"
            r="59"
            fill="none"
            stroke="#F6D98B"
            strokeWidth="1.2"
            strokeDasharray="16 10"
            opacity="0.75"
          />
        </g>

        {/* Central Brushed-Gold Metallic Medallion + Crisp "WE" Typography */}
        <g className="we-core-float" style={{ transformOrigin: "100px 100px" }}>
          <circle
            cx="100"
            cy="100"
            r="50"
            fill={`url(#we-medallion-${uid})`}
            stroke="#FCE5A2"
            strokeWidth="2.2"
          />
          <circle cx="100" cy="100" r="48.5" fill={`url(#we-sheen-${uid})`} />
          <circle cx="100" cy="100" r="44.5" fill="none" stroke="#FFF4CE" strokeWidth="0.8" opacity="0.45" />
          <text
            x="100"
            y="114.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="Inter, system-ui, -apple-system, sans-serif"
            fontWeight="800"
            fontSize="41"
            letterSpacing="-1.5"
            style={{ filter: "drop-shadow(0 2px 3px rgba(66,38,2,0.45))" }}
          >
            WE
          </text>
        </g>
      </svg>
    </div>
  );
}
