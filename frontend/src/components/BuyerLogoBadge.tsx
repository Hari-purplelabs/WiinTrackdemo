"use client";

import React from "react";

interface Props {
  buyerName: string;
  size?: "sm" | "md";
}

interface BrandSpec {
  mark: string;
  bg: string;
  fg: string;
  ring: string;
  fontClass?: string;
}

function resolveBrandSpec(name: string): BrandSpec {
  const u = (name || "").toUpperCase();
  if (u.includes("KIK")) {
    return {
      mark: "KiK",
      bg: "bg-[#D91E2A]",
      fg: "text-white",
      ring: "ring-[#B81620]/30",
      fontClass: "font-black tracking-tight text-[10px]",
    };
  }
  if (u.includes("WOOLWORTH")) {
    return {
      mark: "W",
      bg: "bg-[#C4161C]",
      fg: "text-white",
      ring: "ring-[#A31217]/30",
      fontClass: "font-serif font-extrabold text-[13px]",
    };
  }
  if (u.includes("LPP") || u.includes("SINSAY")) {
    return {
      mark: "sinsay",
      bg: "bg-[#181716]",
      fg: "text-white",
      ring: "ring-[#181716]/20",
      fontClass: "font-bold tracking-tighter text-[7.5px]",
    };
  }
  if (u.includes("GOLDEN TOUCH") || u.includes("LITTLE LASS")) {
    return {
      mark: "GT",
      bg: "bg-gradient-to-br from-[#C8943E] to-[#966820]",
      fg: "text-white",
      ring: "ring-[#C8943E]/35",
      fontClass: "font-serif font-bold tracking-tight text-[11px]",
    };
  }
  if (u.includes("MARKS") || u.includes("M&S")) {
    return {
      mark: "M&S",
      bg: "bg-[#1C1B1A]",
      fg: "text-[#F8F6F1]",
      ring: "ring-[#1C1B1A]/20",
      fontClass: "font-semibold tracking-tight text-[9px]",
    };
  }
  if (u.includes("CARREFOUR")) {
    return {
      mark: "C",
      bg: "bg-[#1D4F91]",
      fg: "text-white",
      ring: "ring-[#1D4F91]/30",
      fontClass: "font-extrabold italic text-[13px]",
    };
  }
  if (u.includes("C&A")) {
    return {
      mark: "C&A",
      bg: "bg-[#E21D24]",
      fg: "text-white",
      ring: "ring-[#E21D24]/30",
      fontClass: "font-black tracking-tight text-[9.5px]",
    };
  }
  if (u.includes("NEXT")) {
    return {
      mark: "NEXT",
      bg: "bg-[#141413]",
      fg: "text-white",
      ring: "ring-[#141413]/20",
      fontClass: "font-semibold tracking-[0.12em] text-[7.5px]",
    };
  }
  if (u.includes("PRIMARK")) {
    return {
      mark: "PMK",
      bg: "bg-[#0076B6]",
      fg: "text-white",
      ring: "ring-[#0076B6]/30",
      fontClass: "font-extrabold tracking-tight text-[8.5px]",
    };
  }
  if (u.includes("H&M")) {
    return {
      mark: "H&M",
      bg: "bg-[#CD2026]",
      fg: "text-white",
      ring: "ring-[#CD2026]/30",
      fontClass: "font-serif italic font-bold text-[9.5px]",
    };
  }
  if (u.includes("ZARA") || u.includes("INDITEX")) {
    return {
      mark: "ZARA",
      bg: "bg-[#161514]",
      fg: "text-white",
      ring: "ring-[#161514]/25",
      fontClass: "font-serif tracking-widest text-[7.5px]",
    };
  }

  // Deterministic warm editorial monogram for any new buyer
  const words = (name || "B").trim().split(/\s+/).filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`.toUpperCase()
      : (words[0] || "B").slice(0, 2).toUpperCase();
  const palettes = [
    { bg: "bg-[#4B6B58]", fg: "text-white", ring: "ring-[#4B6B58]/25" },
    { bg: "bg-[#C25427]", fg: "text-white", ring: "ring-[#C25427]/25" },
    { bg: "bg-[#4A5568]", fg: "text-white", ring: "ring-[#4A5568]/25" },
    { bg: "bg-[#7C5A46]", fg: "text-white", ring: "ring-[#7C5A46]/25" },
  ];
  let hash = 0;
  for (let i = 0; i < u.length; i += 1) hash = (hash * 31 + u.charCodeAt(i)) % 997;
  const p = palettes[hash % palettes.length];
  return {
    mark: initials,
    ...p,
    fontClass: "font-bold tracking-tight text-[10.5px]",
  };
}

export default function BuyerLogoBadge({ buyerName, size = "md" }: Props) {
  const spec = resolveBrandSpec(buyerName);
  const dims = size === "sm" ? "h-7 w-7 rounded-lg" : "h-9 w-9 rounded-xl";

  return (
    <span
      title={buyerName}
      aria-hidden="true"
      className={`inline-flex shrink-0 select-none items-center justify-center shadow-[0_1px_3px_rgba(20,18,15,0.12)] ring-1 ${dims} ${spec.bg} ${spec.fg} ${spec.ring} ${spec.fontClass || "font-bold text-[10px]"}`}
    >
      {spec.mark}
    </span>
  );
}
