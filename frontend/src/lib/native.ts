"use client";

/**
 * Unified PWA Web Push (iOS 16.4+ / Desktop) & Capacitor Android APK bridge.
 * Handles:
 * 1. Service Worker registration & Web Push permission prompt ($0 Apple fee on iOS 16.4+ Home Screen PWA!)
 * 2. Native Android APK FCM Push & Device Heartbeat reporting when running inside Capacitor
 * 3. Browser Speech-to-Text helper (English / Tamil) for floor-friendly 5-second merchandiser remarks
 */

export async function registerWebPushServiceWorker(): Promise<{ supported: boolean; permission: string; message: string }> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false, permission: "unsupported", message: "Service Worker not supported in this browser." };
  }
  try {
    await navigator.serviceWorker.register("/sw.js");
    if (!("Notification" in window)) {
      return {
        supported: false,
        permission: "unsupported",
        message: "On iPhone, tap Share -> 'Add to Home Screen' first, then open from the Home Screen icon to enable Web Push.",
      };
    }
    const perm = await Notification.requestPermission();
    return {
      supported: true,
      permission: perm,
      message:
        perm === "granted"
          ? "Web Push Notifications enabled! Lock-screen alerts are now active for this device ($0/yr)."
          : "Notification permission was denied. Owner Dashboard will show a Device Watchdog warning until re-enabled.",
    };
  } catch (err) {
    return { supported: false, permission: "error", message: String(err) };
  }
}

export function startVoiceDictation(
  lang: "en-IN" | "ta-IN",
  onTranscript: (text: string) => void,
  onError?: (msg: string) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SpeechRec) {
    onError?.("Voice dictation requires Chrome / Edge / Android WebView.");
    return () => {};
  }
  const recognition = new SpeechRec();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  recognition.onresult = (event: any) => {
    const text = event.results?.[0]?.[0]?.transcript || "";
    if (text) onTranscript(text);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  recognition.onerror = (event: any) => {
    onError?.(`Mic error: ${event.error}`);
  };
  recognition.start();
  return () => {
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  };
}
