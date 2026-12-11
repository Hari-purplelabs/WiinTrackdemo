"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Bookmark,
  Brain,
  Building2,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  ExternalLink,
  GraduationCap,
  History,
  Layers,
  MapPin,
  MessageCircle,
  MessageSquarePlus,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Truck,
  UserCheck,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type {
  JarvisActionCard,
  JarvisMeetingItem,
  JarvisMemoryItem,
  JarvisMessageItem,
  JarvisRadarData,
  JarvisReference,
  JarvisSessionSummary,
} from "@/lib/types";
import { api, API_BASE } from "@/lib/api";
import { LiveMicStreamer, LivePcmPlayer } from "@/lib/jarvisLiveAudio";

interface Props {
  ownerName: string;
  hasBottomFloatingBar?: boolean;
  onOpenStyle: (styleId: number) => void;
  onOpenBuyer: (buyerName: string, poId?: number | null) => void;
  onOpenVendor: (vendorId: number) => void;
  onOpenPerson: (userId: number) => void;
  onRefreshParent: () => void;
}

type DrawerTab = "chat" | "radar" | "meetings" | "memory";
type LiveCallState = "idle" | "connecting" | "active";

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
}

const DEFAULT_VOICES = [
  { id: "Algieba", label: "Algieba · Smooth & Executive" },
  { id: "Sulafat", label: "Sulafat · Warm & Natural" },
  { id: "Umbriel", label: "Umbriel · Relaxed & Easy-going" },
  { id: "Charon", label: "Charon · Calm & Informative" },
  { id: "Orus", label: "Orus · Firm & Decisive" },
  { id: "Aoede", label: "Aoede · Breezy & Conversational" },
  { id: "Kore", label: "Kore · Crisp & Clear" },
];

const QUICK_PROMPTS = [
  {
    label: "30-Sec Executive Brief",
    prompt: "Give me a crisp 30-second executive brief: order book value, urgent delays, shipment threats, and top priority action right now.",
  },
  {
    label: "Shipment Risks + Meeting",
    prompt: "Which delayed styles threaten their shipment or handover dates? Analyze them and recommend a CEO review meeting with the right managers and merchandisers.",
  },
  {
    label: "Team Workload & Rebalance",
    prompt: "Check who is overloaded or has push notifications off, and suggest concrete style reassignments to improve on-time delivery.",
  },
  {
    label: "Delayed Tiruppur Vendors",
    prompt: "Which outside dyeing, printing, or knitting vendors are currently holding up our styles, and who should I call first?",
  },
  {
    label: "Money at Risk",
    prompt: "Break down our confirmed order book by buyer and show how much money in INR and foreign currency is tied up in delayed styles.",
  },
];

const TOOL_FRIENDLY_NAMES: Record<string, string> = {
  get_factory_summary: "Checking live factory summary…",
  search_styles: "Inspecting active styles…",
  get_style_details: "Reading style timeline & proofs…",
  get_order_book: "Checking confirmed order book…",
  get_team_workload: "Reviewing merchandiser workload…",
  get_vendor_performance: "Checking Tiruppur vendor records…",
  get_recent_alerts: "Reviewing alert history…",
  get_shipment_risks_and_ideas: "Scanning shipment-date threats…",
  list_scheduled_meetings: "Checking scheduled meetings…",
  propose_call: "Preparing 1-tap Call Bridge card…",
  propose_meeting: "Preparing Meeting Invite card…",
  propose_ask_reason_nudge: "Preparing CEO Follow-Up card…",
  propose_step_comment: "Preparing CEO Step Comment…",
  propose_reassign_style: "Preparing Reassignment card…",
  propose_pin_style: "Preparing Pin Style action…",
  propose_escalation_sweep: "Preparing Escalation Check…",
  track_courier_consignment: "Tracking courier AWB / consignment…",
  get_waiting_on_buyer_lab: "Checking aging buyer & lab approvals…",
  propose_pin_entity_note: "Preparing Pinned Meeting Summary…",
  propose_ceo_quick_task: "Preparing CEO Quick Task…",
  propose_merchandiser_handover: "Preparing Merchandiser Handover & Classroom…",
  save_executive_memory: "Saving to Executive Memory…",
};

function fmtCallDuration(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-[#161514]">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`")) {
      return (
        <code key={i} className="rounded bg-[#F2EFE8] px-1 py-0.5 font-mono text-[11px] text-[#9E4220]">
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function FormattedJarvisText({ content }: { content: string }) {
  const lines = (content || "").split("\n");
  return (
    <div className="space-y-1.5 text-[13px] leading-[1.55] text-[#2B2926]">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        if (trimmed.startsWith("### ")) {
          return (
            <div key={idx} className="pt-1 text-[12px] font-bold uppercase tracking-[0.04em] text-[#8A5A0A]">
              {renderInlineMarkdown(trimmed.slice(4))}
            </div>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <div key={idx} className="pt-1 text-[13.5px] font-bold text-[#161514]">
              {renderInlineMarkdown(trimmed.slice(3))}
            </div>
          );
        }
        if (/^[-•*]\s+/.test(trimmed)) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#DC5F30]" />
              <span className="flex-1">{renderInlineMarkdown(trimmed.replace(/^[-•*]\s+/, ""))}</span>
            </div>
          );
        }
        if (/^\d+\.\s+/.test(trimmed)) {
          const m = trimmed.match(/^(\d+\.)\s+(.*)$/);
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="shrink-0 font-semibold text-[#C96442]">{m?.[1]}</span>
              <span className="flex-1">{renderInlineMarkdown(m?.[2] || trimmed)}</span>
            </div>
          );
        }
        return <p key={idx}>{renderInlineMarkdown(trimmed)}</p>;
      })}
    </div>
  );
}

export default function JarvisDrawer({
  ownerName,
  hasBottomFloatingBar = false,
  onOpenStyle,
  onOpenBuyer,
  onOpenVendor,
  onOpenPerson,
  onRefreshParent,
}: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DrawerTab>("chat");

  const [radar, setRadar] = useState<JarvisRadarData | null>(null);
  const [sessions, setSessions] = useState<JarvisSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<JarvisMessageItem[]>([]);
  const [showSessionsMenu, setShowSessionsMenu] = useState(false);

  const [meetings, setMeetings] = useState<JarvisMeetingItem[]>([]);
  const [memories, setMemories] = useState<JarvisMemoryItem[]>([]);
  const [newMemoryText, setNewMemoryText] = useState("");
  const [newMemoryCat, setNewMemoryCat] = useState<"standing_rule" | "preference" | "watchlist" | "decision">("standing_rule");
  const [savingMemory, setSavingMemory] = useState(false);

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [executingActionId, setExecutingActionId] = useState<string | null>(null);

  // Voice Persona + Turn-by-Turn Studio Voice (Gemini 3.8 Flash TTS)
  const [voices, setVoices] = useState(DEFAULT_VOICES);
  const [selectedVoice, setSelectedVoice] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("wiintrack_jarvis_voice") || "Algieba";
    }
    return "Algieba";
  });
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<number | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<number | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  // True Real-Time Bidirectional Live Voice Call (Gemini 3.8 Live)
  const [liveState, setLiveState] = useState<LiveCallState>("idle");
  const [liveMuted, setLiveMuted] = useState(false);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [micStreamingVoice, setMicStreamingVoice] = useState(false);
  const [idleRemaining, setIdleRemaining] = useState<number | null>(null);
  const [jarvisSpeaking, setJarvisSpeaking] = useState(false);
  const [liveToolLabel, setLiveToolLabel] = useState<string | null>(null);
  const [liveUserTranscript, setLiveUserTranscript] = useState("");
  const [liveAsstTranscript, setLiveAsstTranscript] = useState("");
  const [liveActions, setLiveActions] = useState<JarvisActionCard[]>([]);
  const [liveRefs, setLiveRefs] = useState<JarvisReference[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const transcriptRef = useRef<string>("");
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamerRef = useRef<LiveMicStreamer | null>(null);
  const pcmPlayerRef = useRef<LivePcmPlayer | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const activeVoiceBusyRef = useRef<boolean>(false);

  const touchLiveActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
    setIdleRemaining(null);
  }, []);

  const loadRadar = useCallback(async () => {
    try {
      const r = await api.getJarvisRadar();
      setRadar(r);
    } catch {
      // ignore
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const res = await api.listJarvisSessions();
      setSessions(res.sessions || []);
    } catch {
      // ignore
    }
  }, []);

  const loadMeetings = useCallback(async () => {
    try {
      const res = await api.listJarvisMeetings();
      setMeetings(res.meetings || []);
    } catch {
      // ignore
    }
  }, []);

  const loadMemories = useCallback(async () => {
    try {
      const res = await api.listJarvisMemories();
      setMemories(res.memories || []);
    } catch {
      // ignore
    }
  }, []);

  const loadVoices = useCallback(async () => {
    try {
      const res = await api.listJarvisVoices();
      if (res.voices?.length) setVoices(res.voices);
    } catch {
      // keep defaults
    }
  }, []);

  useEffect(() => {
    loadRadar();
    const timer = setInterval(loadRadar, 90_000);
    return () => clearInterval(timer);
  }, [loadRadar]);

  useEffect(() => {
    if (open) {
      loadRadar();
      loadSessions();
      loadMeetings();
      loadMemories();
      loadVoices();
      setTimeout(() => inputRef.current?.focus(), 180);
    }
  }, [open, loadRadar, loadSessions, loadMeetings, loadMemories, loadVoices]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.setItem("wiintrack_jarvis_voice", selectedVoice);
    }
  }, [selectedVoice]);

  // Track active voice/tool state so idle timer only counts true silence
  useEffect(() => {
    activeVoiceBusyRef.current = jarvisSpeaking || micStreamingVoice || Boolean(liveToolLabel);
    if (activeVoiceBusyRef.current) {
      lastActivityRef.current = Date.now();
      setIdleRemaining(null);
    }
  }, [jarvisSpeaking, micStreamingVoice, liveToolLabel]);

  // End Live Voice Call cleanly (releases mic, speaker, wake lock, and WebSocket)
  const endLiveCall = useCallback(
    (notice?: string) => {
      if (wsRef.current) {
        try {
          if (wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: "end" }));
          }
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      if (micStreamerRef.current) {
        micStreamerRef.current.stop();
        micStreamerRef.current = null;
      }
      if (pcmPlayerRef.current) {
        pcmPlayerRef.current.close();
        pcmPlayerRef.current = null;
      }
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      setLiveState("idle");
      setLiveMuted(false);
      setMicLevel(0);
      setMicStreamingVoice(false);
      setIdleRemaining(null);
      setJarvisSpeaking(false);
      setLiveToolLabel(null);
      setLiveUserTranscript("");
      setLiveAsstTranscript("");
      setLiveActions([]);
      setLiveRefs([]);
      if (notice) {
        setVoiceStatus(notice);
        setTimeout(() => setVoiceStatus(null), 5500);
      }
      loadSessions();
      loadRadar();
    },
    [loadRadar, loadSessions]
  );

  // Call duration timer + 60-second idle auto-end to save API tokens
  useEffect(() => {
    if (liveState !== "active") {
      setLiveSeconds(0);
      setIdleRemaining(null);
      return;
    }
    lastActivityRef.current = Date.now();
    const id = setInterval(() => {
      setLiveSeconds((s) => s + 1);
      if (activeVoiceBusyRef.current) {
        lastActivityRef.current = Date.now();
        setIdleRemaining(null);
        return;
      }
      const idleSecs = Math.floor((Date.now() - lastActivityRef.current) / 1000);
      if (idleSecs >= 60) {
        endLiveCall("Live Call auto-ended after 60s of silence to save API tokens.");
      } else if (idleSecs >= 45) {
        setIdleRemaining(60 - idleSecs);
      } else {
        setIdleRemaining(null);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [liveState, endLiveCall]);

  // Cmd+J / Ctrl+J global shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape" && open && liveState === "idle") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, liveState]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending, liveAsstTranscript, liveUserTranscript, liveActions]);

  // Stop turn-by-turn TTS audio cleanly
  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setSpeakingMsgId(null);
    setLoadingTtsId(null);
  }, []);

  useEffect(() => {
    return () => {
      stopSpeaking();
      endLiveCall();
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, [stopSpeaking, endLiveCall]);

  // Start Real-Time Bidirectional Live Voice Call (Gemini 3.8 Live)
  const startLiveCall = useCallback(async () => {
    if (liveState !== "idle") return;
    stopSpeaking();
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    setListening(false);
    setChatError(null);
    setVoiceStatus(null);
    setTab("chat");
    setLiveState("connecting");
    setLiveMuted(false);
    setLiveUserTranscript("");
    setLiveAsstTranscript("");
    setLiveActions([]);
    setLiveRefs([]);
    setLiveToolLabel(null);

    const mic = new LiveMicStreamer();
    micStreamerRef.current = mic;

    const player = new LivePcmPlayer((sp) => {
      setJarvisSpeaking(sp);
      mic.setAssistantSpeaking(sp);
      if (sp) touchLiveActivity();
    });
    pcmPlayerRef.current = player;

    // Request Screen Wake Lock so mobile phones don't auto-lock during a hands-free driving call
    if (typeof navigator !== "undefined" && "wakeLock" in navigator) {
      (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } })
        .wakeLock?.request("screen")
        .then((wl) => {
          wakeLockRef.current = wl;
        })
        .catch(() => {});
    }

    try {
      // Request microphone with RMS Silence Gating + 200ms pre-roll + automatic audio_stream_end
      await mic.start({
        onPcm16Base64: (b64Pcm16) => {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            touchLiveActivity();
            ws.send(JSON.stringify({ type: "audio", data: b64Pcm16 }));
          }
        },
        onSpeechEnd: () => {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "audio_end" }));
          }
        },
        onGateChange: (streaming) => {
          setMicStreamingVoice(streaming);
          if (streaming) touchLiveActivity();
        },
        onLevel: (lvl) => setMicLevel(lvl),
      });
    } catch (err) {
      endLiveCall();
      setChatError(
        err instanceof Error
          ? `Microphone required for Live Voice Call: ${err.message}`
          : "Could not access microphone for Live Voice Call."
      );
      return;
    }

    const url = api.jarvisLiveWsUrl(selectedVoice, activeSessionId);
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        switch (msg.type) {
          case "ready":
            touchLiveActivity();
            setLiveState("active");
            if (msg.session_id) setActiveSessionId(Number(msg.session_id));
            break;
          case "audio":
            touchLiveActivity();
            if (msg.data) pcmPlayerRef.current?.enqueueBase64Pcm24k(msg.data);
            break;
          case "interrupted":
            touchLiveActivity();
            pcmPlayerRef.current?.interrupt();
            break;
          case "input_transcript":
            touchLiveActivity();
            if (msg.text) setLiveUserTranscript((prev) => `${prev}${msg.text}`);
            break;
          case "output_transcript":
            touchLiveActivity();
            if (msg.text) setLiveAsstTranscript((prev) => `${prev}${msg.text}`);
            break;
          case "tool_activity":
            touchLiveActivity();
            if (msg.status === "running") {
              setLiveToolLabel(TOOL_FRIENDLY_NAMES[msg.tool] || `Checking ${msg.tool}…`);
            } else {
              setLiveToolLabel(null);
            }
            break;
          case "action_cards":
            touchLiveActivity();
            if (Array.isArray(msg.actions) && msg.actions.length > 0) {
              setLiveActions((prev) => [...prev, ...msg.actions]);
            }
            if (Array.isArray(msg.references) && msg.references.length > 0) {
              setLiveRefs((prev) => {
                const next = [...prev];
                for (const r of msg.references) {
                  if (!next.some((x) => x.kind === r.kind && String(x.id) === String(r.id))) {
                    next.push(r);
                  }
                }
                return next;
              });
            }
            break;
          case "turn_complete": {
            touchLiveActivity();
            const appended: JarvisMessageItem[] = [];
            if (msg.user_message) appended.push(msg.user_message);
            if (msg.assistant_message) appended.push(msg.assistant_message);
            if (appended.length > 0) {
              setMessages((prev) => [...prev, ...appended]);
            }
            setLiveUserTranscript("");
            if (msg.assistant_message) {
              setLiveAsstTranscript("");
              setLiveActions([]);
              setLiveRefs([]);
              setLiveToolLabel(null);
            }
            loadSessions();
            loadRadar();
            loadMemories();
            break;
          }
          case "idle_timeout":
            endLiveCall(msg.message || "Live Call auto-ended after inactivity to save API tokens.");
            break;
          case "error":
            setChatError(msg.message || "Live Voice Call error.");
            endLiveCall();
            break;
        }
      } catch {
        // ignore malformed packet
      }
    };

    ws.onerror = () => {
      setChatError("Could not reach Jarvis Live Voice server. Verify your Gemini API key in Settings and retry.");
      endLiveCall();
    };

    ws.onclose = (ev) => {
      if (wsRef.current === ws) {
        if (ev.code === 4403) {
          setChatError("Live Voice Call is restricted to the CEO account.");
        } else if (ev.code === 4401) {
          setChatError("Session expired — please sign in again.");
        }
        endLiveCall();
      }
    };
  }, [activeSessionId, endLiveCall, liveState, loadMemories, loadRadar, loadSessions, selectedVoice, stopSpeaking, touchLiveActivity]);

  const toggleLiveMute = () => {
    const next = !liveMuted;
    setLiveMuted(next);
    micStreamerRef.current?.setMuted(next);
    if (next && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "audio_end" }));
    }
  };

  // Studio-Grade Human Spoken Reply via Flagship Gemini 3.8 Flash TTS (NEVER silent Windows robot!)
  const speakMessage = useCallback(
    async (msgId: number, rawText: string) => {
      if (speakingMsgId === msgId || loadingTtsId === msgId) {
        stopSpeaking();
        return;
      }
      stopSpeaking();
      if (!rawText?.trim()) return;

      setLoadingTtsId(msgId);
      setVoiceStatus(null);
      try {
        const blob = await api.jarvisSpeakBlob(rawText, selectedVoice);
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        setLoadingTtsId(null);
        setSpeakingMsgId(msgId);
        audio.onended = () => {
          setSpeakingMsgId(null);
          if (audioUrlRef.current) {
            URL.revokeObjectURL(audioUrlRef.current);
            audioUrlRef.current = null;
          }
        };
        audio.onerror = () => {
          setSpeakingMsgId(null);
        };
        await audio.play();
      } catch (err) {
        setLoadingTtsId(null);
        setSpeakingMsgId(null);
        const detail = err instanceof Error ? err.message : "Studio Voice unavailable";
        setVoiceStatus(
          detail.toLowerCase().includes("api key")
            ? "Studio Voice needs your Gemini API key saved in Settings → FX, Email & APIs."
            : `Studio Voice unavailable right now (${detail}).`
        );
        setTimeout(() => setVoiceStatus(null), 5500);
      }
    },
    [loadingTtsId, selectedVoice, speakingMsgId, stopSpeaking]
  );

  const sendMessage = useCallback(
    async (textOverride?: string) => {
      const text = (textOverride !== undefined ? textOverride : input).trim();
      if (!text || sending) return;
      if (textOverride === undefined) setInput("");

      // If CEO is currently inside an active Live Voice Call, inject text directly into the live call!
      if (liveState === "active" && wsRef.current?.readyState === WebSocket.OPEN) {
        touchLiveActivity();
        setLiveUserTranscript((prev) => (prev ? `${prev} ${text}` : text));
        wsRef.current.send(JSON.stringify({ type: "text", text }));
        return;
      }

      stopSpeaking();
      setChatError(null);
      setTab("chat");

      const tempUserMsg: JarvisMessageItem = {
        id: -Date.now(),
        role: "user",
        content: text,
        proposed_actions: [],
        references: [],
        tools_used: [],
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, tempUserMsg]);
      setSending(true);
      try {
        const res = await api.jarvisChat(text, activeSessionId);
        setActiveSessionId(res.session_id);
        setMessages((prev) => [...prev, res.message]);
        loadSessions();
        loadRadar();
        if (res.message.tools_used?.includes("save_executive_memory")) {
          loadMemories();
        }
        if (autoSpeak && res.message.content && res.model_used !== "offline_fallback") {
          speakMessage(res.message.id, res.message.content);
        }
      } catch (err) {
        setChatError(err instanceof Error ? err.message : "Could not reach Jarvis right now.");
      } finally {
        setSending(false);
      }
    },
    [activeSessionId, autoSpeak, input, liveState, loadMemories, loadRadar, loadSessions, sending, speakMessage, stopSpeaking]
  );

  // Quick single-turn Voice Dictation (for typing mode when Live Call is off)
  const toggleVoiceDictation = () => {
    if (liveState !== "idle") return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

    stopSpeaking();
    const w = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceStatus("Voice dictation requires Chrome, Edge, or Safari — or tap Live Call above!");
      setTimeout(() => setVoiceStatus(null), 4000);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = true;
    rec.continuous = false;
    transcriptRef.current = "";
    setVoiceStatus("Dictating… speak your message (or tap Live Call above for real-time voice)");
    setListening(true);

    rec.onresult = (ev) => {
      let combined = "";
      for (let i = 0; i < ev.results.length; i++) {
        combined += ev.results[i][0].transcript;
      }
      transcriptRef.current = combined.trim();
      setInput(transcriptRef.current);
    };
    rec.onerror = (ev) => {
      setListening(false);
      if (ev.error !== "aborted") {
        setVoiceStatus(ev.error === "not-allowed" ? "Microphone permission blocked in browser." : `Voice input stopped (${ev.error}).`);
        setTimeout(() => setVoiceStatus(null), 3500);
      } else {
        setVoiceStatus(null);
      }
    };
    rec.onend = () => {
      setListening(false);
      setVoiceStatus(null);
      const spoken = transcriptRef.current.trim();
      transcriptRef.current = "";
      if (spoken) {
        sendMessage(spoken);
        setInput("");
      }
    };
    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      setListening(false);
      setVoiceStatus(null);
    }
  };

  const openSession = async (sessId: number) => {
    setShowSessionsMenu(false);
    setChatError(null);
    try {
      const res = await api.getJarvisSession(sessId);
      setActiveSessionId(res.id);
      setMessages(res.messages || []);
      setTab("chat");
    } catch {
      // ignore
    }
  };

  const startNewChat = () => {
    stopSpeaking();
    if (liveState !== "idle") endLiveCall();
    setActiveSessionId(null);
    setMessages([]);
    setChatError(null);
    setShowSessionsMenu(false);
    setTab("chat");
    setTimeout(() => inputRef.current?.focus(), 60);
  };

  const handleDeleteSession = async (sessId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    await api.deleteJarvisSession(sessId);
    if (activeSessionId === sessId) {
      setActiveSessionId(null);
      setMessages([]);
    }
    loadSessions();
  };

  const handleExecuteAction = async (msgId: number | null, action: JarvisActionCard) => {
    setExecutingActionId(action.id);
    try {
      const res = await api.executeJarvisAction({
        message_id: msgId && msgId > 0 ? msgId : undefined,
        action_id: action.id,
        action_type: action.type,
        payload: action.payload || {},
      });
      if (msgId === null) {
        setLiveActions((prev) =>
          prev.map((a) => (a.id === action.id ? { ...a, status: res.ok ? "executed" : "failed", result: res } : a))
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id !== msgId
              ? m
              : {
                  ...m,
                  proposed_actions: m.proposed_actions.map((a) =>
                    a.id === action.id ? { ...a, status: res.ok ? "executed" : "failed", result: res } : a
                  ),
                }
          )
        );
      }
      loadRadar();
      loadMeetings();
      onRefreshParent();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "Action execution failed.");
    } finally {
      setExecutingActionId(null);
    }
  };

  const handleDismissAction = (msgId: number | null, actionId: string) => {
    if (msgId === null) {
      setLiveActions((prev) => prev.map((a) => (a.id === actionId ? { ...a, status: "dismissed" } : a)));
      return;
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== msgId
          ? m
          : {
              ...m,
              proposed_actions: m.proposed_actions.map((a) => (a.id === actionId ? { ...a, status: "dismissed" } : a)),
            }
      )
    );
  };

  const handleJumpReference = (ref: JarvisReference) => {
    if (ref.kind === "style" && ref.id) {
      onOpenStyle(Number(ref.id));
      if (liveState === "idle") setOpen(false);
    } else if (ref.kind === "buyer") {
      onOpenBuyer(String(ref.id || ref.label), null);
      if (liveState === "idle") setOpen(false);
    } else if (ref.kind === "vendor" && ref.id) {
      onOpenVendor(Number(ref.id));
      if (liveState === "idle") setOpen(false);
    } else if ((ref.kind === "user" || ref.kind === "person") && ref.id) {
      onOpenPerson(Number(ref.id));
      if (liveState === "idle") setOpen(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemoryText.trim() || savingMemory) return;
    setSavingMemory(true);
    try {
      await api.createJarvisMemory(newMemoryText.trim(), newMemoryCat);
      setNewMemoryText("");
      await loadMemories();
      await loadRadar();
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDeleteMemory = async (id: number) => {
    await api.deleteJarvisMemory(id);
    loadMemories();
    loadRadar();
  };

  const handleCancelMeeting = async (id: number) => {
    await api.cancelJarvisMeeting(id);
    loadMeetings();
    loadRadar();
    onRefreshParent();
  };

  const riskCount = radar?.risk_count ?? 0;
  const meetingsCount = radar?.upcoming_meetings_count ?? meetings.filter((m) => m.status === "scheduled").length;
  const memoriesCount = radar?.memories_count ?? memories.length;
  const firstName = (ownerName || "CEO").replace(/\s*\(Owner\)/i, "").split(" ")[0];

  return (
    <>
      {/* Floating Apple-Glass / Stark Executive Jarvis Orb (CEO ONLY) */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Open Jarvis CEO Chief of Staff (⌘J / Ctrl+J)"
          className={`wt-jarvis-orb fixed right-5 z-40 flex items-center gap-2.5 rounded-full py-2.5 pl-3 pr-4 text-white cursor-pointer ${
            hasBottomFloatingBar ? "bottom-20" : "bottom-6"
          }`}
        >
          <span className="relative flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[#F3A85A] via-[#DC5F30] to-[#8C2F12] shadow-inner">
            {liveState === "active" ? (
              <Radio className="h-4 w-4 animate-pulse text-white" />
            ) : (
              <Sparkles className="h-4 w-4 text-white" />
            )}
            {riskCount > 0 && liveState === "idle" && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#E11D48] px-1 text-[9.5px] font-bold text-white ring-2 ring-[#1A1816]">
                {riskCount}
              </span>
            )}
          </span>
          <div className="text-left leading-tight">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold tracking-[-0.01em] text-white">
              Jarvis
              <span className="rounded bg-white/15 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-[#F7D7A8]">
                {liveState === "active" ? "LIVE" : "CEO AI"}
              </span>
            </div>
            <div className="text-[10px] text-white/70">
              {liveState === "active"
                ? `Voice call · ${fmtCallDuration(liveSeconds)}`
                : riskCount > 0
                  ? `${riskCount} priority risk${riskCount > 1 ? "s" : ""} · ⌘J`
                  : "Chief of Staff · ⌘J"}
            </div>
          </div>
        </button>
      )}

      {/* Subtle Glass Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-50 bg-[#161514]/22 backdrop-blur-[3px] transition-opacity"
          onClick={() => setOpen(false)}
        />
      )}

      {/* Slide-Over Apple Liquid Glass Jarvis Drawer */}
      <aside
        aria-label="Jarvis CEO Assistant"
        className={`wt-jarvis-drawer fixed bottom-0 right-0 top-0 z-50 flex w-full max-w-[530px] flex-col transition-transform duration-300 ease-out ${
          open ? "translate-x-0" : "translate-x-full pointer-events-none"
        }`}
      >
        {/* Top Executive Header */}
        <div className="shrink-0 border-b border-[#E5E0D6]/80 px-5 pb-3 pt-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#262320] via-[#171615] to-[#3B2114] text-[#F5B971] shadow-md ring-1 ring-[#F5C989]/30">
                <Sparkles className="h-5 w-5" />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                    liveState === "active" ? "bg-[#E11D48] animate-pulse" : "bg-[#34B772]"
                  }`}
                />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-bold tracking-[-0.02em] text-[#161514]">JARVIS</h2>
                  <span className="wt-gold-pill rounded-full px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.04em]">
                    CEO Private
                  </span>
                </div>
                <p className="truncate text-[11px] text-[#7A756D]">
                  {radar
                    ? `${radar.quick_stats.active_styles} styles · ${radar.quick_stats.total_value_inr_label} · ${
                        radar.quick_stats.gemini_ready ? radar.quick_stats.gemini_model : "Key not set"
                      }`
                    : "Wiintrack Exports Live Intelligence"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Real-Time Live Voice Call Toggle (Gemini 3.8 Live) */}
              {liveState === "idle" ? (
                <button
                  type="button"
                  onClick={startLiveCall}
                  title="Start a real-time hands-free voice call with Jarvis (Gemini 3.8 Live)"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#2A7F54] to-[#1E6340] px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-sm transition hover:brightness-110"
                >
                  <Radio className="h-3.5 w-3.5" />
                  Live Call
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => endLiveCall()}
                  title="End Live Voice Call"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#C23B35] px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-sm transition hover:bg-[#A72F2A]"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  End {liveState === "active" ? fmtCallDuration(liveSeconds) : "…"}
                </button>
              )}

              {/* New Chat */}
              <button
                type="button"
                onClick={startNewChat}
                title="New Jarvis conversation"
                className="rounded-xl border border-[#E5E0D6] bg-white/75 p-1.5 text-[#57534E] hover:bg-white hover:text-[#161514]"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>

              {/* Close (keeps Live Call running if active!) */}
              <button
                type="button"
                onClick={() => {
                  stopSpeaking();
                  setOpen(false);
                }}
                title="Minimize Jarvis (Esc)"
                className="rounded-xl border border-[#E5E0D6] bg-white/75 p-1.5 text-[#57534E] hover:bg-white hover:text-[#161514]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* 4-Tab Executive Bar */}
          <div className="mt-3 grid grid-cols-4 gap-1 rounded-2xl bg-[#ECE8DF]/75 p-1 text-[11.5px] font-semibold">
            <button
              type="button"
              onClick={() => setTab("chat")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 transition ${
                tab === "chat" ? "bg-white text-[#161514] shadow-xs" : "text-[#6E6A63] hover:text-[#161514]"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[#DC5F30]" />
              Chat
            </button>
            <button
              type="button"
              onClick={() => setTab("radar")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 transition ${
                tab === "radar" ? "bg-white text-[#161514] shadow-xs" : "text-[#6E6A63] hover:text-[#161514]"
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-[#B84A45]" />
              Radar
              {riskCount > 0 && (
                <span className="rounded-full bg-[#B84A45] px-1.5 text-[10px] font-bold text-white">{riskCount}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab("meetings")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 transition ${
                tab === "meetings" ? "bg-white text-[#161514] shadow-xs" : "text-[#6E6A63] hover:text-[#161514]"
              }`}
            >
              <Calendar className="h-3.5 w-3.5 text-[#1E5AA8]" />
              Meetings
              {meetingsCount > 0 && (
                <span className="rounded-full bg-[#1E5AA8] px-1.5 text-[10px] font-bold text-white">{meetingsCount}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab("memory")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 transition ${
                tab === "memory" ? "bg-white text-[#161514] shadow-xs" : "text-[#6E6A63] hover:text-[#161514]"
              }`}
            >
              <Brain className="h-3.5 w-3.5 text-[#8E5D0C]" />
              Memory
              {memoriesCount > 0 && (
                <span className="rounded-full bg-[#8E5D0C]/15 px-1.5 text-[10px] font-bold text-[#8E5D0C]">
                  {memoriesCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* ================================================================ */}
        {/* TAB 1: EXECUTIVE CHAT + LIVE VOICE CALL + 1-TAP ACTION CARDS     */}
        {/* ================================================================ */}
        {tab === "chat" && (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Compact Voice Persona + Session History Strip */}
            <div className="relative flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE8DF] bg-white/50 px-5 py-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setShowSessionsMenu((v) => !v)}
                  className="inline-flex items-center gap-1.5 font-medium text-[#5B5852] hover:text-[#161514]"
                >
                  <History className="h-3.5 w-3.5 text-[#8C8880]" />
                  <span className="max-w-[140px] truncate">
                    {activeSessionId
                      ? sessions.find((s) => s.id === activeSessionId)?.title || "Active chat"
                      : sessions.length > 0
                        ? `History (${sessions.length})`
                        : "New chat"}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  value={selectedVoice}
                  disabled={liveState !== "idle"}
                  onChange={(e) => setSelectedVoice(e.target.value)}
                  title="Choose Jarvis Studio Human Voice (used for both Live Call & Listen)"
                  className="rounded-lg border border-[#E5E0D6] bg-white/90 px-2 py-1 text-[10.5px] font-medium text-[#2B2926] disabled:opacity-50"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (autoSpeak) stopSpeaking();
                    setAutoSpeak((v) => !v);
                  }}
                  title={autoSpeak ? "Auto-read text replies with Gemini Studio Voice ON" : "Auto-read text replies OFF"}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-semibold transition ${
                    autoSpeak
                      ? "border-[#E9C99E] bg-[#FFF8EB] text-[#8E5D0C]"
                      : "border-[#E5E0D6] bg-white/80 text-[#7A756D] hover:text-[#161514]"
                  }`}
                >
                  {autoSpeak ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                  {autoSpeak ? "Auto" : "Manual"}
                </button>
              </div>

              {showSessionsMenu && sessions.length > 0 && (
                <div className="absolute left-4 right-4 top-9 z-20 max-h-56 overflow-y-auto rounded-2xl border border-[#E6E2D8] bg-white/96 p-1.5 shadow-xl backdrop-blur-xl">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => openSession(s.id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs transition ${
                        activeSessionId === s.id ? "bg-[#FFF3EC] font-semibold text-[#B5471F]" : "hover:bg-[#F6F5F1]"
                      }`}
                    >
                      <span className="truncate">{s.title}</span>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteSession(s.id, e)}
                        className="shrink-0 rounded p-1 text-[#A29D94] hover:bg-[#FBF1F0] hover:text-[#B84A45]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ============================================================ */}
            {/* ACTIVE LIVE VOICE CALL STAGE (GEMINI 3.8 LIVE)               */}
            {/* ============================================================ */}
            {liveState !== "idle" && (
              <div className="shrink-0 border-b border-[#E5DEC9] bg-gradient-to-br from-[#1C1A18] via-[#171615] to-[#2B1B12] px-5 py-4 text-white shadow-inner">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3.5">
                    {/* Animated Stark Voice Core */}
                    <div className="relative flex h-12 w-12 items-center justify-center">
                      <span
                        className="absolute inset-0 rounded-full transition-transform duration-150"
                        style={{
                          transform: `scale(${jarvisSpeaking ? 1.24 : 1 + micLevel * 0.45})`,
                          background: jarvisSpeaking
                            ? "radial-gradient(circle, rgba(245,185,113,0.45) 0%, rgba(220,95,48,0.12) 70%)"
                            : "radial-gradient(circle, rgba(52,183,114,0.42) 0%, rgba(52,183,114,0.08) 70%)",
                        }}
                      />
                      <span
                        className={`relative flex h-9 w-9 items-center justify-center rounded-full shadow-lg ${
                          jarvisSpeaking
                            ? "bg-gradient-to-br from-[#F6C27A] via-[#DC5F30] to-[#983415]"
                            : liveMuted
                              ? "bg-[#3A3734]"
                              : "bg-gradient-to-br from-[#4FD48D] to-[#238350]"
                        }`}
                      >
                        {liveMuted ? <MicOff className="h-4 w-4 text-white/80" /> : <Radio className="h-4 w-4 text-white" />}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-2 text-[13px] font-bold tracking-[-0.01em]">
                        {liveState === "connecting"
                          ? "Connecting Live Voice…"
                          : jarvisSpeaking
                            ? "Jarvis is speaking"
                            : liveMuted
                              ? "Microphone muted"
                              : "Listening — speak naturally"}
                        <span className="rounded-full bg-white/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F7D7A8]">
                          {fmtCallDuration(liveSeconds)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-white/70">
                        <span>
                          {liveToolLabel
                            ? liveToolLabel
                            : jarvisSpeaking
                              ? "Interrupt anytime · Gemini 3.8 Live"
                              : micStreamingVoice
                                ? "Voice active · streaming audio"
                                : "Silence gated · saving audio tokens"}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Live Call Controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={toggleLiveMute}
                      title={liveMuted ? "Unmute microphone" : "Mute microphone"}
                      className={`flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                        liveMuted
                          ? "border-[#E6A34B]/60 bg-[#E6A34B]/20 text-[#F7CA82]"
                          : "border-white/15 bg-white/10 text-white hover:bg-white/20"
                      }`}
                    >
                      {liveMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => endLiveCall()}
                      title="End Live Voice Call"
                      className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#C23B35] text-white hover:bg-[#A62D27]"
                    >
                      <PhoneOff className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* 60-Second Idle Auto-End Countdown Warning */}
                {idleRemaining !== null && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#E6A34B]/40 bg-[#E6A34B]/15 px-3 py-1.5 text-[11px] text-[#FADBA2]">
                    <span>Auto-ending idle call in {idleRemaining}s to save tokens…</span>
                    <button
                      type="button"
                      onClick={() => {
                        touchLiveActivity();
                        if (wsRef.current?.readyState === WebSocket.OPEN) {
                          wsRef.current.send(JSON.stringify({ type: "keepalive" }));
                        }
                      }}
                      className="rounded-lg bg-white/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-white hover:bg-white/25"
                    >
                      Keep Open
                    </button>
                  </div>
                )}

                {/* Live Rolling Transcript Strip */}
                {(liveUserTranscript || liveAsstTranscript) && (
                  <div className="mt-3 space-y-1 rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[11.5px] leading-relaxed">
                    {liveUserTranscript && (
                      <div className="text-white/75">
                        <span className="font-semibold text-[#6FE3A4]">You: </span>
                        {liveUserTranscript}
                      </div>
                    )}
                    {liveAsstTranscript && (
                      <div className="text-white">
                        <span className="font-semibold text-[#F6C27A]">Jarvis: </span>
                        {liveAsstTranscript}
                      </div>
                    )}
                  </div>
                )}

                {/* Instant 1-Tap Action Cards & Chips Triggered Mid-Call */}
                {(liveActions.length > 0 || liveRefs.length > 0) && (
                  <div className="mt-3 space-y-2 text-[#161514]">
                    {liveRefs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {liveRefs.slice(0, 5).map((r, idx) => (
                          <button
                            key={`live-ref-${idx}`}
                            type="button"
                            onClick={() => handleJumpReference(r)}
                            className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/12 px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-white/22"
                          >
                            <span className="max-w-[155px] truncate">{r.label}</span>
                            <ArrowRight className="h-2.5 w-2.5" />
                          </button>
                        ))}
                      </div>
                    )}
                    {liveActions.map((act) => (
                      <ActionConfirmationCard
                        key={act.id}
                        action={act}
                        busy={executingActionId === act.id}
                        onConfirm={() => handleExecuteAction(null, act)}
                        onDismiss={() => handleDismissAction(null, act.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Chat Messages Scroll Region */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {messages.length === 0 && liveState === "idle" ? (
                <div className="space-y-4">
                  {/* Executive Greeting Hero with Direct Live Voice Call CTA */}
                  <div className="wt-gold-glass rounded-2xl p-4">
                    <div className="flex items-start gap-3">
                      <div className="wt-gold-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
                        <Sparkles className="h-4.5 w-4.5" />
                      </div>
                      <div className="space-y-2">
                        <div className="text-[13.5px] font-bold text-[#161514]">
                          At your service, {firstName}.
                        </div>
                        <p className="text-[12px] leading-relaxed text-[#5B5852]">
                          Start a real-time hands-free voice call with Jarvis (native human voice, instant interruption)
                          or type any business command below.
                        </p>
                        <button
                          type="button"
                          onClick={startLiveCall}
                          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-b from-[#2A7F54] to-[#1E6340] px-3.5 py-2 text-[12px] font-semibold text-white shadow-sm transition hover:brightness-110"
                        >
                          <Radio className="h-3.5 w-3.5" />
                          Start Live Voice Call ({selectedVoice})
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Top Proactive Shipment Threat Banner */}
                  {radar && radar.alerts.length > 0 && (
                    <div className="rounded-2xl border border-[#F0D4CF] bg-[#FFF8F7]/90 p-3.5 shadow-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#B84A45]">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Proactive Radar · {radar.alerts[0].category}
                        </span>
                        <button
                          type="button"
                          onClick={() => setTab("radar")}
                          className="text-[11px] font-semibold text-[#C96442] hover:underline"
                        >
                          All {radar.alerts.length} →
                        </button>
                      </div>
                      <p className="mt-1 text-[12.5px] font-semibold text-[#161514]">{radar.alerts[0].title}</p>
                      <p className="mt-0.5 text-[11.5px] text-[#5B5852]">{radar.alerts[0].detail}</p>
                      <button
                        type="button"
                        onClick={() => sendMessage(radar.alerts[0].suggested_prompt)}
                        className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#2C2A27]"
                      >
                        Handle this with Jarvis
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Quick Executive Commands */}
                  <div>
                    <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8C8880]">
                      Executive Commands
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {QUICK_PROMPTS.map((q) => (
                        <button
                          key={q.label}
                          type="button"
                          onClick={() => sendMessage(q.prompt)}
                          className="rounded-xl border border-[#E5E0D6] bg-white/80 px-3 py-2 text-left text-[11.5px] font-medium text-[#2B2926] shadow-2xs transition hover:border-[#DC5F30]/50 hover:bg-white hover:text-[#B5471F]"
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div key={msg.id} className={`flex flex-col ${msg.role === "user" ? "items-end" : "items-start"}`}>
                    {msg.role === "user" ? (
                      <div className="max-w-[86%] rounded-2xl rounded-br-md bg-[#161514] px-3.5 py-2.5 text-[13px] leading-relaxed text-white shadow-sm">
                        {msg.content}
                      </div>
                    ) : (
                      <div className="w-full space-y-2.5">
                        <div className="rounded-2xl rounded-bl-md border border-white/90 bg-white/85 p-3.5 shadow-[0_6px_22px_-10px_rgba(22,21,20,0.12)] backdrop-blur-md">
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.05em] text-[#B5542C]">
                              <Sparkles className="h-3 w-3" />
                              Jarvis
                              {msg.tools_used && msg.tools_used.length > 0 && msg.tools_used[0] !== "radar_fallback" && (
                                <span className="rounded-full bg-[#F5F2EB] px-1.5 py-0.5 text-[9.5px] font-medium normal-case tracking-normal text-[#7A756D]">
                                  Live DB ({msg.tools_used.length})
                                </span>
                              )}
                            </span>

                            {/* Studio Human Voice Listen / Stop Button */}
                            <button
                              type="button"
                              onClick={() => speakMessage(msg.id, msg.content)}
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold transition ${
                                speakingMsgId === msg.id
                                  ? "bg-[#DC5F30] text-white"
                                  : loadingTtsId === msg.id
                                    ? "bg-[#FFF3EC] text-[#B5471F]"
                                    : "bg-[#F5F2EB] text-[#5B5852] hover:bg-[#ECE7DD] hover:text-[#161514]"
                              }`}
                            >
                              {loadingTtsId === msg.id ? (
                                <>
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                  Voice…
                                </>
                              ) : speakingMsgId === msg.id ? (
                                <>
                                  <Square className="h-2.5 w-2.5 fill-current" />
                                  Stop
                                </>
                              ) : (
                                <>
                                  <Volume2 className="h-3 w-3" />
                                  Listen
                                </>
                              )}
                            </button>
                          </div>

                          <FormattedJarvisText content={msg.content} />

                          {/* Clickable Deep-Link Chips */}
                          {msg.references && msg.references.length > 0 && (
                            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#F0ECE4] pt-2.5">
                              {msg.references.slice(0, 6).map((r, idx) => (
                                <button
                                  key={`${r.kind}-${r.id}-${idx}`}
                                  type="button"
                                  onClick={() => handleJumpReference(r)}
                                  className="inline-flex items-center gap-1 rounded-full border border-[#E6E0D5] bg-[#FAF8F4] px-2.5 py-1 text-[11px] font-medium text-[#2B2926] transition hover:border-[#DC5F30]/60 hover:bg-[#FFF5EF] hover:text-[#B5471F]"
                                >
                                  {r.kind === "style" && <Layers className="h-3 w-3 text-[#DC5F30]" />}
                                  {r.kind === "vendor" && <Building2 className="h-3 w-3 text-[#8E5D0C]" />}
                                  {(r.kind === "user" || r.kind === "person") && <Users className="h-3 w-3 text-[#1E5AA8]" />}
                                  {r.kind === "buyer" && <Bookmark className="h-3 w-3 text-[#3F6951]" />}
                                  <span className="max-w-[165px] truncate">{r.label}</span>
                                  <ArrowRight className="h-2.5 w-2.5 opacity-60" />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* 1-Tap Executive Action Confirmation Cards */}
                        {msg.proposed_actions && msg.proposed_actions.length > 0 && (
                          <div className="space-y-2">
                            {msg.proposed_actions.map((act) => (
                              <ActionConfirmationCard
                                key={act.id}
                                action={act}
                                busy={executingActionId === act.id}
                                onConfirm={() => handleExecuteAction(msg.id, act)}
                                onDismiss={() => handleDismissAction(msg.id, act.id)}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}

              {sending && (
                <div className="flex items-center gap-2.5 rounded-2xl border border-white/80 bg-white/75 px-4 py-3 text-xs text-[#6E6A63] shadow-xs">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#DC5F30]" />
                  <span>Jarvis is inspecting live Wiintrack orders & metrics…</span>
                </div>
              )}

              {chatError && (
                <div className="rounded-xl border border-[#EABAB6] bg-[#FBF1F0] px-3.5 py-2.5 text-xs text-[#9E4742]">
                  {chatError}
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Bottom Voice + Text Command Composer */}
            <div className="shrink-0 border-t border-[#E5E0D6]/85 bg-white/75 px-4 py-3 backdrop-blur-md">
              {voiceStatus && (
                <div className="mb-2 flex items-center gap-2 rounded-xl bg-[#FFF3EC] px-3 py-1.5 text-[11px] font-medium text-[#B5471F]">
                  <span className={`h-2 w-2 rounded-full bg-[#DC5F30] ${listening ? "animate-ping" : ""}`} />
                  {voiceStatus}
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMessage();
                }}
                className="flex items-center gap-2"
              >
                <button
                  type="button"
                  onClick={liveState === "idle" ? toggleVoiceDictation : toggleLiveMute}
                  title={
                    liveState !== "idle"
                      ? liveMuted
                        ? "Unmute Live Call"
                        : "Mute Live Call"
                      : listening
                        ? "Stop dictation"
                        : "Quick voice dictate (or use Live Call button above for full voice chat)"
                  }
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition ${
                    listening || (liveState === "active" && !liveMuted)
                      ? "border-[#2A7F54] bg-[#2A7F54] text-white shadow-md"
                      : liveMuted
                        ? "border-[#E6A34B] bg-[#FFF8EB] text-[#9B630B]"
                        : "border-[#E4DFD5] bg-[#FAF8F4] text-[#5B5852] hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
                  }`}
                >
                  {listening || liveMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    liveState === "active"
                      ? "Speak aloud or type a message into the live call…"
                      : "Ask Jarvis, call staff, or schedule a meeting…"
                  }
                  className="h-10 flex-1 rounded-xl border border-[#E4DFD5] bg-white px-3.5 text-[13px] text-[#161514] placeholder:text-[#9A958C] focus:border-[#DC5F30] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-b from-[#EC7340] to-[#CE5224] text-white shadow-sm transition hover:brightness-105 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 2: PROACTIVE SHIPMENT-RISK & OPTIMIZATION RADAR              */}
        {/* ================================================================ */}
        {tab === "radar" && (
          <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[13.5px] font-bold text-[#161514]">Proactive Executive Radar</h3>
                <p className="text-[11px] text-[#7A756D]">Zero-token live scan of shipment threats, team load & vendors</p>
              </div>
              <button
                type="button"
                onClick={loadRadar}
                className="inline-flex items-center gap-1 rounded-xl border border-[#E5E0D6] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#5B5852] hover:text-[#161514]"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>

            {radar && (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="wt-gold-glass rounded-2xl p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A5A0A]">Confirmed Book</div>
                  <div className="wt-gold-text mt-0.5 text-[18px] font-bold tabular-nums">
                    {radar.quick_stats.total_value_inr_label}
                  </div>
                  <div className="text-[10.5px] text-[#7A6B4A]">{radar.quick_stats.active_styles} active styles</div>
                </div>
                <div className="rounded-2xl border border-[#F0D6D2] bg-[#FFF8F7]/90 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#9E4742]">Value in Delayed</div>
                  <div className="mt-0.5 text-[18px] font-bold tabular-nums text-[#9E4742]">
                    {radar.quick_stats.delayed_value_inr_label}
                  </div>
                  <div className="text-[10.5px] text-[#8E6562]">
                    {radar.shipment_threats.length} shipment-risk style{radar.shipment_threats.length === 1 ? "" : "s"}
                  </div>
                </div>
              </div>
            )}

            {!radar || radar.alerts.length === 0 ? (
              <div className="rounded-2xl border border-[#D4E6DB] bg-[#F2F9F5] p-5 text-center">
                <CheckCircle2 className="mx-auto h-7 w-7 text-[#3F6951]" />
                <div className="mt-2 text-[13px] font-semibold text-[#1F5B3B]">All Merchandising Tracks Healthy</div>
                <p className="mt-0.5 text-[11.5px] text-[#5B5852]">No critical shipment threats or bottlenecks detected.</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {radar.alerts.map((a) => {
                  const badgeCls =
                    a.severity === "critical"
                      ? "bg-[#FBF1F0] text-[#9E4742] border-[#EDCECB]"
                      : a.severity === "high"
                        ? "bg-[#FFF4EB] text-[#B85224] border-[#F2D5BE]"
                        : a.severity === "medium"
                          ? "bg-[#FEF9EC] text-[#9B630B] border-[#EFE0B5]"
                          : "bg-[#F3F1EC] text-[#5B5852] border-[#E4E0D6]";
                  return (
                    <div key={a.id} className="rounded-2xl border border-white/90 bg-white/85 p-3.5 shadow-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${badgeCls}`}>
                          {a.category}
                        </span>
                        {a.style_id && (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenStyle(a.style_id!);
                              setOpen(false);
                            }}
                            className="text-[11px] font-medium text-[#7A756D] hover:text-[#161514]"
                          >
                            View Style →
                          </button>
                        )}
                      </div>
                      <div className="mt-1.5 text-[13px] font-semibold text-[#161514]">{a.title}</div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-[#5B5852]">{a.detail}</p>
                      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#F2EFE8] pt-2.5">
                        <span className="text-[11px] font-medium text-[#7A756D]">{a.recommendation}</span>
                        <button
                          type="button"
                          onClick={() => sendMessage(a.suggested_prompt)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#DC5F30] transition"
                        >
                          Act with Jarvis
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 3: SCHEDULED CEO MEETINGS & CALENDAR INVITES                 */}
        {/* ================================================================ */}
        {tab === "meetings" && (
          <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-bold text-[#161514]">Scheduled CEO Meetings</h3>
                <p className="text-[11px] text-[#7A756D]">Auto-notifies managers & merchandisers + pre-meeting reminders</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  sendMessage(
                    "Recommend an urgent review meeting for our most delayed styles with the right managers and merchandisers in 2 hours at CEO Conference Room."
                  )
                }
                className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-b from-[#EC7340] to-[#CE5224] px-3 py-1.5 text-[11px] font-semibold text-white shadow-xs hover:brightness-105"
              >
                <CalendarPlus className="h-3.5 w-3.5" />
                Arrange via Jarvis
              </button>
            </div>

            {meetings.length === 0 ? (
              <div className="rounded-2xl border border-[#E6E2D8] bg-white/75 p-6 text-center">
                <Calendar className="mx-auto h-7 w-7 text-[#9A958C]" />
                <div className="mt-2 text-[13px] font-semibold text-[#161514]">No meetings scheduled yet</div>
                <p className="mt-1 text-[11.5px] text-[#7A756D]">
                  Tell Jarvis e.g. &ldquo;Schedule a meeting with Karthik, Priya, and Ravi today at 4:30 PM at CEO Conference Room&rdquo;
                  — Jarvis books it, notifies everyone, generates `.ics` invites, and arms the 2-hour reminder.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {meetings.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl border bg-white/85 p-3.5 shadow-xs ${
                      m.status === "cancelled" ? "border-[#E6E2D8] opacity-60" : "border-white/95"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[13px] font-bold text-[#161514]">{m.title}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#5B5852]">
                          <span className="inline-flex items-center gap-1 font-medium text-[#1E5AA8]">
                            <Clock className="h-3.5 w-3.5" />
                            {m.scheduled_for_ist} ({m.duration_minutes}m)
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3.5 w-3.5 text-[#DC5F30]" />
                            {m.location}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          m.status === "cancelled"
                            ? "bg-[#F4F2EC] text-[#7A756D]"
                            : "bg-[#EDF5F0] text-[#2F6B4B]"
                        }`}
                      >
                        {m.status}
                      </span>
                    </div>

                    {m.agenda && <p className="mt-2 text-[11.5px] text-[#5B5852]">{m.agenda}</p>}

                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {m.attendees.map((att) => (
                        <span
                          key={att.id}
                          className="inline-flex items-center gap-1 rounded-full border border-[#E6E1D7] bg-[#FAF8F4] px-2 py-0.5 text-[10.5px] font-medium text-[#2B2926]"
                        >
                          <Users className="h-2.5 w-2.5 text-[#8C8880]" />
                          {att.name}
                          <span className="text-[9.5px] text-[#8C8880]">({att.role})</span>
                        </span>
                      ))}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F0ECE4] pt-2.5">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#7A756D]">
                        <Bell className="h-3 w-3 text-[#C96442]" />
                        {m.reminder_sent
                          ? "Pre-meeting reminder sent"
                          : `Auto-reminder armed (${m.reminder_hours_before}h ahead)`}
                      </span>

                      {m.status === "scheduled" && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              sendMessage(
                                `Draft and pin a concise meeting summary & key keep-in-mind takeaways from our meeting "${m.title}" (${m.agenda || "review"}) on the relevant Brand, PO, or Style.`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#F0D5C5] bg-[#FFF8F4] px-2.5 py-1 text-[11px] font-semibold text-[#C25427] hover:bg-[#FFF0E6]"
                          >
                            <Pin className="h-3 w-3" />
                            Pin Summary
                          </button>
                          <a
                            href={api.meetingIcsUrl(m.id)}
                            download={`wiintrack-meeting-${m.id}.ics`}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#161514] hover:bg-[#FAF8F4]"
                          >
                            <Download className="h-3 w-3" />
                            .ics
                          </a>
                          <a
                            href={m.google_calendar_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#D4E2F4] bg-[#EEF4FC] px-2.5 py-1 text-[11px] font-semibold text-[#1E5AA8] hover:bg-[#E1ECF9]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Google Cal
                          </a>
                          <button
                            type="button"
                            onClick={() => handleCancelMeeting(m.id)}
                            className="rounded-lg border border-[#F0D4CF] bg-[#FFF7F6] px-2 py-1 text-[11px] font-semibold text-[#9E4742] hover:bg-[#FBECEB]"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 4: LONG-TERM CEO EXECUTIVE MEMORY                            */}
        {/* ================================================================ */}
        {tab === "memory" && (
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <div>
              <h3 className="text-[13.5px] font-bold text-[#161514]">Jarvis Executive Memory</h3>
              <p className="text-[11px] text-[#7A756D]">
                Standing CEO rules, buyer watchlists & escalation preferences Jarvis always remembers (live order data is
                fetched fresh via tools to keep token usage tiny).
              </p>
            </div>

            <form onSubmit={handleAddMemory} className="rounded-2xl border border-white/90 bg-white/85 p-3.5 shadow-xs space-y-2.5">
              <div className="flex items-center gap-2">
                <select
                  value={newMemoryCat}
                  onChange={(e) => setNewMemoryCat(e.target.value as typeof newMemoryCat)}
                  className="rounded-xl border border-[#E5E0D6] bg-[#FAF8F4] px-2.5 py-1.5 text-[11.5px] font-medium text-[#161514]"
                >
                  <option value="standing_rule">Standing Rule</option>
                  <option value="watchlist">Buyer / Vendor Watchlist</option>
                  <option value="preference">CEO Preference</option>
                  <option value="decision">Executive Decision</option>
                </select>
                <span className="text-[10.5px] text-[#8C8880]">Or tell Jarvis &ldquo;Remember that…&rdquo; in Chat</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newMemoryText}
                  onChange={(e) => setNewMemoryText(e.target.value)}
                  placeholder="e.g. Always flag Woolworth or KiK delays over 24h for immediate meeting"
                  className="flex-1 rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[12px] focus:border-[#DC5F30] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingMemory || !newMemoryText.trim()}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#161514] px-3 py-2 text-[11.5px] font-semibold text-white hover:bg-[#DC5F30] disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Save
                </button>
              </div>
            </form>

            {memories.length === 0 ? (
              <div className="rounded-2xl border border-[#E6E2D8] bg-white/70 p-6 text-center">
                <Brain className="mx-auto h-7 w-7 text-[#A29D94]" />
                <div className="mt-2 text-[13px] font-semibold text-[#161514]">No custom standing rules yet</div>
                <p className="mt-1 text-[11.5px] text-[#7A756D]">
                  Save rules here or tell Jarvis in chat to remember buyer priorities, meeting preferences, or escalation habits.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {memories.map((mem) => (
                  <div
                    key={mem.id}
                    className="flex items-start justify-between gap-2.5 rounded-2xl border border-white/90 bg-white/85 px-3.5 py-3 shadow-xs"
                  >
                    <div className="min-w-0">
                      <span className="inline-block rounded-full bg-[#FAF3E3] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-[#8E5D0C]">
                        {mem.category.replace("_", " ")}
                      </span>
                      <p className="mt-1 text-[12.5px] text-[#161514]">{mem.content}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteMemory(mem.id)}
                      title="Remove memory"
                      className="shrink-0 rounded-lg p-1.5 text-[#9A958C] hover:bg-[#FBF1F0] hover:text-[#9E4742]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
    </>
  );
}

/* ========================================================================= */
/* 1-TAP EXECUTIVE ACTION CONFIRMATION CARD                                  */
/* ========================================================================= */

function ActionConfirmationCard({
  action,
  busy,
  onConfirm,
  onDismiss,
}: {
  action: JarvisActionCard;
  busy: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const icon =
    action.type === "initiate_call" ? (
      <PhoneCall className="h-4 w-4 text-[#DC5F30]" />
    ) : action.type === "schedule_meeting" ? (
      <CalendarPlus className="h-4 w-4 text-[#1E5AA8]" />
    ) : action.type === "reassign_style" ? (
      <UserCheck className="h-4 w-4 text-[#3F6951]" />
    ) : action.type === "pin_style" || action.type === "pin_entity_note" ? (
      <Pin className="h-4 w-4 text-[#8E5D0C]" />
    ) : action.type === "create_ceo_task" ? (
      <ClipboardCheck className="h-4 w-4 text-[#DC5F30]" />
    ) : action.type === "execute_handover" ? (
      <GraduationCap className="h-4 w-4 text-[#1E5AA8]" />
    ) : (
      <Bell className="h-4 w-4 text-[#DC5F30]" />
    );

  const confirmLabel =
    action.type === "initiate_call"
      ? "Connect Call"
      : action.type === "schedule_meeting"
        ? "Confirm & Send Invites"
        : action.type === "nudge_ask_reason"
          ? "Send Follow-Up"
          : action.type === "add_step_comment"
            ? "Post CEO Comment"
            : action.type === "reassign_style"
              ? "Confirm Reassignment"
              : action.type === "pin_entity_note"
                ? "Pin Meeting Note"
                : action.type === "create_ceo_task"
                  ? "Assign CEO Task"
                  : action.type === "execute_handover"
                    ? "Execute Handover & Classroom"
                    : "Confirm & Execute";

  const isDone = action.status === "executed";
  const isDismissed = action.status === "dismissed";
  const isFailed = action.status === "failed";
  const payload = action.payload || {};
  const attendeeNames = Array.isArray(payload.attendee_names) ? (payload.attendee_names as string[]) : [];

  return (
    <div
      className={`rounded-2xl border p-3.5 shadow-xs transition ${
        isDone
          ? "border-[#CBE4D5] bg-[#F2FAF5]/95"
          : isDismissed
            ? "border-[#E6E2D8] bg-[#F8F7F4]/70 opacity-65"
            : isFailed
              ? "border-[#EABAB6] bg-[#FFF6F5]"
              : "border-[#EED5C4] bg-gradient-to-br from-[#FFFDF9] to-[#FFF6EF]"
      }`}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white shadow-2xs ring-1 ring-[#EAE5DB]">
          {isDone ? <CheckCircle2 className="h-4 w-4 text-[#2F6B4B]" /> : icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-bold text-[#161514]">{action.title}</div>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#5B5852]">{action.summary}</p>

          {action.type === "schedule_meeting" && attendeeNames.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {attendeeNames.map((nm) => (
                <span
                  key={nm}
                  className="rounded-full border border-[#DCE6F5] bg-[#F2F7FD] px-2 py-0.5 text-[10px] font-semibold text-[#1E5AA8]"
                >
                  {nm}
                </span>
              ))}
            </div>
          )}

          {action.status === "pending" && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onConfirm}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EC7340] to-[#CE5224] px-3.5 py-1.5 text-[11.5px] font-semibold text-white shadow-xs hover:brightness-105 disabled:opacity-50"
              >
                {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : null}
                {busy ? "Executing…" : confirmLabel}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onDismiss}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#6E6A63] hover:text-[#161514]"
              >
                Dismiss
              </button>
            </div>
          )}

          {isDone && action.result && (
            <div className="mt-2.5 space-y-2">
              <div className="text-[11.5px] font-semibold text-[#1F5B3B]">{action.result.message}</div>
              <div className="flex flex-wrap items-center gap-2">
                {action.result.tel_url && (
                  <a
                    href={action.result.tel_url}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#161514] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#DC5F30]"
                  >
                    <PhoneCall className="h-3.5 w-3.5" />
                    Dial Now ({action.result.phone})
                  </a>
                )}
                {action.result.whatsapp_url && (
                  <a
                    href={action.result.whatsapp_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#258B52] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1E7544]"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    WhatsApp
                  </a>
                )}
                {action.result.ics_url && (
                  <a
                    href={`${API_BASE}${action.result.ics_url}`}
                    download
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#D4DDD7] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#161514] hover:bg-[#F7F9F8]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Calendar (.ics)
                  </a>
                )}
                {action.result.google_calendar_url && (
                  <a
                    href={action.result.google_calendar_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E5AA8] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#174A8C]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Add to Google Calendar
                  </a>
                )}
              </div>
            </div>
          )}

          {isDismissed && <div className="mt-1.5 text-[11px] font-medium text-[#8C8880]">Dismissed</div>}
          {isFailed && (
            <div className="mt-1.5 text-[11px] font-medium text-[#9E4742]">
              {action.result?.message || "Action failed — please retry."}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
