import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Source_Serif_4 } from "next/font/google";
import "./globals.css";

const sans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const serif = Source_Serif_4({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Wiintrack Exports — Merchandising Ops",
  description: "Pre-production merchandising, sample approvals, and buyer tech pack control for Wiintrack Exports.",
  manifest: "/manifest.json",
  icons: {
    icon: "/wiintrack-logo.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Wiintrack",
  },
};

export const viewport: Viewport = {
  themeColor: "#F6F5F2",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`}>
      <body className="font-sans antialiased selection:bg-[#FFF3EC] selection:text-[#DC5F30]">
        <div className="wt-ambient-stage" aria-hidden="true">
          <div className="wt-arch-dome" />
          <div className="wt-arch-sphere-l" />
          <div className="wt-arch-sphere-r" />
          <div className="wt-arch-rays" />
          <div className="wt-wallpaper-layer" />
          <div className="wt-wallpaper-scrim" />
        </div>
        <div className="relative z-10 min-h-screen">{children}</div>
      </body>
    </html>
  );
}
