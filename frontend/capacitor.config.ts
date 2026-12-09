import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.wiintrackexports.ops",
  appName: "Wintrack Ops",
  webDir: "out",
  server: {
    // For local LAN testing on Android staff phones, set url to your HTTPS/LAN server;
    // for production VPS deployment, point to https://app.wiintrackexports.com
    androidScheme: "https",
    cleartext: true,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },
};

export default config;
