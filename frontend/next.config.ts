import type { NextConfig } from "next";

const isStaticExport =
  process.env.CAPACITOR_BUILD === "1" ||
  process.env.STATIC_EXPORT === "1" ||
  process.env.NETLIFY === "true";

const nextConfig: NextConfig = {
  images: {
    unoptimized: true,
  },
  ...(isStaticExport ? { output: "export" } : {}),
};

export default nextConfig;
