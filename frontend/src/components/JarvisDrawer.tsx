"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  AudioWaveform,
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
  PanelLeft,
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
import WeJarvisOrb from "@/components/WeJarvisOrb";

interface Props {
  mode?: "ceo" | "staff";
  ownerName: string;
  hasBottomFloatingBar?: boolean;
  onOpenStyle: (styleId: number) => void;
  onOpenBuyer: (buyerName: string, poId?: number | null) => void;
  onOpenVendor: (vendorId: number) => void;
  onOpenPerson: (userId: number) => void;
  onStartInAppCall?: (userId: number, styleId?: number | null) => void;
  onOpenInAppChat?: (userId: number, styleId?: number | null) => void;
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

const STAFF_QUICK_PROMPTS = [
  {
    label: "What's urgent today?",
    prompt: "What are my most urgent overdue or due-soon milestones right now, and which style should I chase first?",
  },
  {
    label: "My Overdue Steps",
    prompt: "Summarize every overdue step across my assigned styles with exact buyer, PO, stage, and Tiruppur vendor contacts.",
  },
  {
    label: "Draft Buyer Follow-Up",
    prompt: "Draft a concise, polite buyer follow-up email for my pending approvals currently waiting on buyer or lab.",
  },
  {
    label: "Deadlines & Fabric Notes",
    prompt: "List my upcoming shipment deadlines, fabric specs, and any colorway approvals I need to track closely.",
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
  mode = "ceo",
  ownerName,
  hasBottomFloatingBar = false,
  onOpenStyle,
  onOpenBuyer,
  onOpenVendor,
  onOpenPerson,
  onStartInAppCall,
  onOpenInAppChat,
  onRefreshParent,
}: Props) {
  const isStaffMode = mode === "staff";
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DrawerTab>("chat");

  const [radar, setRadar] = useState<JarvisRadarData | null>(null);
  const [staffSummary, setStaffSummary] = useState<{
    role: string;
    user_name: string;
    assigned_styles: number;
    overdue_steps: number;
    due_soon_steps: number;
    waiting_external: number;
    gemini_ready: boolean;
  } | null>(null);
  const [sessions, setSessions] = useState<JarvisSessionSummary[]>([]);
  const [retentionDays, setRetentionDays] = useState<number>(30);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<JarvisMessageItem[]>([]);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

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
      if (isStaffMode) {
        const s = await api.getStaffAssistantSummary();
        setStaffSummary(s);
      } else {
        const r = await api.getJarvisRadar();
        setRadar(r);
      }
    } catch {
      // ignore
    }
  }, [isStaffMode]);

  const loadSessions = useCallback(async () => {
    try {
      const res = isStaffMode ? await api.listStaffAssistantSessions() : await api.listJarvisSessions();
      setSessions(res.sessions || []);
      if (typeof res.retention_days === "number") {
        setRetentionDays(res.retention_days);
      }
    } catch {
      // ignore
    }
  }, [isStaffMode]);

  const loadMeetings = useCallback(async () => {
    if (isStaffMode) return;
    try {
      const res = await api.listJarvisMeetings();
      setMeetings(res.meetings || []);
    } catch {
      // ignore
    }
  }, [isStaffMode]);

  const loadMemories = useCallback(async () => {
    if (isStaffMode) return;
    try {
      const res = await api.listJarvisMemories();
      setMemories(res.memories || []);
    } catch {
      // ignore
    }
  }, [isStaffMode]);

  const loadVoices = useCallback(async () => {
    if (isStaffMode) return;
    try {
      const res = await api.listJarvisVoices();
      if (res.voices?.length) setVoices(res.voices);
    } catch {
      // keep defaults
    }
  }, [isStaffMode]);

  useEffect(() => {
    // Reset active chat view cleanly whenever role/mode or signed-in user changes
    setActiveSessionId(null);
    setMessages([]);
    setSessions([]);
    setTab("chat");
    setChatError(null);
    if (isStaffMode) {
      setAutoSpeak(false);
    }
  }, [isStaffMode, ownerName]);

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

  // Start Real-Time Bidirectional Live Voice Call (Gemini 3.8 Live — CEO Only)
  const startLiveCall = useCallback(async () => {
    if (isStaffMode || liveState !== "idle") return;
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

  // Studio-Grade Human Spoken Reply via Flagship Gemini 3.8 Flash TTS (CEO Only)
  const speakMessage = useCallback(
    async (msgId: number, rawText: string) => {
      if (isStaffMode) return;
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
        const res = isStaffMode
          ? await api.staffAssistantChat(text, activeSessionId)
          : await api.jarvisChat(text, activeSessionId);
        setActiveSessionId(res.session_id);
        setMessages((prev) => [...prev, res.message]);
        loadSessions();
        loadRadar();
        if (!isStaffMode && res.message.tools_used?.includes("save_executive_memory")) {
          loadMemories();
        }
        if (!isStaffMode && autoSpeak && res.message.content && res.model_used !== "offline_fallback") {
          speakMessage(res.message.id, res.message.content);
        }
      } catch (err) {
        setChatError(
          err instanceof Error
            ? err.message
            : isStaffMode
              ? "Could not reach Wiintrack Assistant right now."
              : "Could not reach Jarvis right now."
        );
      } finally {
        setSending(false);
      }
    },
    [activeSessionId, autoSpeak, input, isStaffMode, liveState, loadMemories, loadRadar, loadSessions, sending, speakMessage, stopSpeaking, touchLiveActivity]
  );

  // Quick single-turn Voice Dictation (CEO Only)
  const toggleVoiceDictation = () => {
    if (isStaffMode || liveState !== "idle") return;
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
    setMobileRailOpen(false);
    setChatError(null);
    try {
      const res = isStaffMode ? await api.getStaffAssistantSession(sessId) : await api.getJarvisSession(sessId);
      setActiveSessionId(res.id);
      setMessages(res.messages || []);
      setTab("chat");
    } catch {
      // ignore
    }
  };

  const startNewChat = async () => {
    stopSpeaking();
    if (liveState !== "idle") endLiveCall();
    if (activeSessionId && messages.length > 0) {
      try {
        if (isStaffMode) {
          await api.closeStaffAssistantSession(activeSessionId);
        } else {
          await api.closeJarvisSession(activeSessionId);
        }
      } catch {
        // ignore if already archived
      }
    }
    setActiveSessionId(null);
    setMessages([]);
    setChatError(null);
    setMobileRailOpen(false);
    setTab("chat");
    loadSessions();
    setTimeout(() => inputRef.current?.focus(), 60);
  };

  const handleChangeRetention = async (days: number) => {
    if (isStaffMode) return;
    setRetentionDays(days);
    try {
      await api.updateSettings({ integrations: { jarvis_retention_days: days } });
      await loadSessions();
    } catch {
      // ignore
    }
  };

  const handleDeleteSession = async (sessId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (isStaffMode) {
      await api.deleteStaffAssistantSession(sessId);
    } else {
      await api.deleteJarvisSession(sessId);
    }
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
  const orbMode: "idle" | "listening" | "speaking" =
    jarvisSpeaking || speakingMsgId !== null || sending
      ? "speaking"
      : liveState === "active" || liveState === "connecting" || listening
        ? "listening"
        : "idle";

  const hourGreeting =
    new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  const formatSessionTime = (iso?: string | null) => {
    if (!iso) return "";
    try {
      const dt = new Date(iso);
      const diffDays = Math.floor((Date.now() - dt.getTime()) / 86_400_000);
      if (diffDays === 0) return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      if (diffDays === 1) return "Yesterday";
      return dt.toLocaleDateString([], { day: "numeric", month: "short" });
    } catch {
      return "";
    }
  };

  return (
    <>
      {/* Pure Minimal Circular 3D Gyroscopic WE Orb Launcher (Zero Pill / Zero Text!) */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={isStaffMode ? "Open Wiintrack Assistant" : "Open Jarvis"}
          title={isStaffMode ? "Wiintrack Assistant (⌘J)" : "Jarvis (⌘J)"}
          className={`fixed right-5 z-40 flex h-[62px] w-[62px] cursor-pointer items-center justify-center rounded-full transition duration-300 hover:scale-108 active:scale-95 ${
            hasBottomFloatingBar ? "bottom-24 lg:bottom-20" : "bottom-[84px] lg:bottom-6"
          }`}
          style={{
            background: "radial-gradient(circle at 32% 30%, rgba(36,30,22,0.88), rgba(14,13,12,0.94))",
            boxShadow:
              liveState === "active"
                ? "0 0 0 3px rgba(79,212,141,0.55), 0 18px 36px -8px rgba(0,0,0,0.48)"
                : "0 18px 38px -10px rgba(22,18,12,0.46), 0 0 24px -4px rgba(212,158,42,0.34), inset 0 1px 0 rgba(255,238,194,0.35)",
          }}
        >
          <WeJarvisOrb size={56} mode={orbMode} />
        </button>
      )}

      {/* Futuristic Centered Spatial Liquid-Glass Assistant Overlay */}
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D0C0B]/42 p-0 backdrop-blur-[10px] transition-opacity sm:p-4 md:p-6"
          onClick={() => {
            stopSpeaking();
            setOpen(false);
          }}
        >
          <section
            aria-label="Jarvis Executive OS Assistant"
            onClick={(e) => e.stopPropagation()}
            className="wt-jarvis-hud relative flex h-full w-full overflow-hidden sm:h-[min(86vh,760px)] sm:max-w-[980px] sm:rounded-[28px]"
          >
            {/* LEFT PERSISTENT SESSIONS & CONTEXT RAIL (Always Visible on Desktop, Slide-In on Mobile) */}
            <aside
              className={`${
                mobileRailOpen ? "fixed inset-y-0 left-0 z-30 flex w-[270px] shadow-2xl" : "hidden"
              } shrink-0 flex-col border-r border-[#E6E2D8]/65 bg-white/40 backdrop-blur-xl md:static md:flex md:w-[258px]`}
            >
              {/* Top New Session Button */}
              <div className="flex items-center justify-between gap-2 border-b border-[#E6E2D8]/55 px-3.5 py-3.5">
                <button
                  type="button"
                  onClick={startNewChat}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#161514] px-3 py-2 text-[12px] font-semibold text-white shadow-xs transition hover:bg-[#DC5F30]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Session
                </button>
                <button
                  type="button"
                  onClick={() => setMobileRailOpen(false)}
                  className="rounded-lg p-1.5 text-[#7A756D] md:hidden"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Saved Previous Conversations List */}
              <div className="flex-1 overflow-y-auto px-2.5 py-3">
                <div className="mb-2 px-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#8C8880]">
                  Conversations ({sessions.length})
                </div>
                {sessions.length === 0 ? (
                  <div className="rounded-xl px-2.5 py-4 text-[11px] leading-relaxed text-[#8C8880]">
                    Conversations are automatically named and saved here whenever you start a new session.
                  </div>
                ) : (
                  <div className="space-y-1">
                    {sessions.map((s) => {
                      const active = activeSessionId === s.id && tab === "chat";
                      return (
                        <div
                          key={s.id}
                          onClick={() => openSession(s.id)}
                          className={`group flex cursor-pointer items-start justify-between gap-2 rounded-xl px-2.5 py-2 transition ${
                            active
                              ? "bg-[#FFF3EC] text-[#B5471F] ring-1 ring-[#DC5F30]/25"
                              : "text-[#3D3A36] hover:bg-white/60"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-semibold leading-snug">{s.title}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#8C8880]">
                              <span>{formatSessionTime(s.updated_at)}</span>
                              {typeof s.message_count === "number" && s.message_count > 0 && (
                                <>
                                  <span>·</span>
                                  <span>{s.message_count} msgs</span>
                                </>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteSession(s.id, e)}
                            title="Delete conversation"
                            className="shrink-0 rounded-lg p-1 text-[#A29D94] opacity-0 transition group-hover:opacity-100 hover:bg-[#FBF1F0] hover:text-[#B84A45]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Quiet Bottom Utility Switchers + Auto-Retention Control (CEO Only; Staff sees scoped text badge) */}
              {!isStaffMode ? (
                <div className="space-y-2 border-t border-[#E6E2D8]/55 p-3">
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setTab(tab === "radar" ? "chat" : "radar");
                        setMobileRailOpen(false);
                      }}
                      className={`relative flex flex-col items-center gap-1 rounded-xl py-2 text-[10px] font-semibold transition ${
                        tab === "radar"
                          ? "bg-[#161514] text-white"
                          : "text-[#6E6A63] hover:bg-white/65 hover:text-[#161514]"
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Radar
                      {riskCount > 0 && (
                        <span className="absolute right-2 top-1.5 h-1.5 w-1.5 rounded-full bg-[#C8423A]" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab(tab === "meetings" ? "chat" : "meetings");
                        setMobileRailOpen(false);
                      }}
                      className={`relative flex flex-col items-center gap-1 rounded-xl py-2 text-[10px] font-semibold transition ${
                        tab === "meetings"
                          ? "bg-[#161514] text-white"
                          : "text-[#6E6A63] hover:bg-white/65 hover:text-[#161514]"
                      }`}
                    >
                      <Calendar className="h-3.5 w-3.5" />
                      Meetings
                      {meetingsCount > 0 && (
                        <span className="absolute right-2 top-1.5 h-1.5 w-1.5 rounded-full bg-[#1E5AA8]" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab(tab === "memory" ? "chat" : "memory");
                        setMobileRailOpen(false);
                      }}
                      className={`relative flex flex-col items-center gap-1 rounded-xl py-2 text-[10px] font-semibold transition ${
                        tab === "memory"
                          ? "bg-[#161514] text-white"
                          : "text-[#6E6A63] hover:bg-white/65 hover:text-[#161514]"
                      }`}
                    >
                      <Brain className="h-3.5 w-3.5" />
                      Memory
                      {memoriesCount > 0 && (
                        <span className="absolute right-2 top-1.5 h-1.5 w-1.5 rounded-full bg-[#B88214]" />
                      )}
                    </button>
                  </div>

                  {/* Auto-Prune Retention Selector */}
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E6E2D8]/60 bg-white/45 px-2.5 py-1.5 text-[10px]">
                    <span className="text-[#7A756D]">Auto-clear:</span>
                    <select
                      value={retentionDays}
                      onChange={(e) => handleChangeRetention(Number(e.target.value))}
                      className="bg-transparent font-semibold text-[#161514] outline-none"
                    >
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                      <option value={0}>Forever</option>
                    </select>
                  </div>
                </div>
              ) : (
                <div className="border-t border-[#E6E2D8]/55 p-3">
                  <div className="rounded-xl border border-[#E6E2D8]/65 bg-white/50 px-3 py-2 text-[10.5px] leading-relaxed text-[#6E6A63]">
                    <div className="font-semibold text-[#161514]">Text Assistant</div>
                    <div>Scoped strictly to your assigned styles, specs &amp; deadlines.</div>
                  </div>
                </div>
              )}
            </aside>

            {/* RIGHT MAIN FUTURISTIC STAGE */}
            <div className="flex min-w-0 flex-1 flex-col">
              {/* Ultra-Minimal Ambient Top Strip */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E6E2D8]/55 px-4 py-3 sm:px-6">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMobileRailOpen((v) => !v)}
                    className="rounded-xl border border-[#E6E2D8]/70 bg-white/60 p-1.5 text-[#5B5852] md:hidden"
                  >
                    <PanelLeft className="h-4 w-4" />
                  </button>
                  <WeJarvisOrb size={30} mode={orbMode} />
                  <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-bold tracking-[-0.015em] text-[#161514]">
                      {!isStaffMode && tab === "radar"
                        ? "Executive Radar"
                        : !isStaffMode && tab === "meetings"
                          ? "Scheduled Meetings"
                          : !isStaffMode && tab === "memory"
                            ? "Executive Memory"
                            : activeSessionId
                              ? sessions.find((s) => s.id === activeSessionId)?.title || "Active Session"
                              : isStaffMode
                                ? "Wiintrack Assistant"
                                : "Jarvis"}
                    </div>
                    <div className="truncate text-[10.5px] text-[#8C8880]">
                      {isStaffMode
                        ? staffSummary
                          ? `${staffSummary.assigned_styles} assigned style${staffSummary.assigned_styles === 1 ? "" : "s"} · ${staffSummary.overdue_steps} overdue · Text only`
                          : "Text Assistant · Your assigned styles"
                        : radar
                          ? `${radar.quick_stats.active_styles} styles · ${radar.quick_stats.total_value_inr_label}`
                          : "Live Wiintrack Intelligence"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {!isStaffMode && (
                    <>
                      <select
                        value={selectedVoice}
                        disabled={liveState !== "idle"}
                        onChange={(e) => setSelectedVoice(e.target.value)}
                        title="Voice Persona"
                        className="hidden rounded-xl border border-[#E5E0D6]/80 bg-white/65 px-2.5 py-1 text-[11px] font-medium text-[#2B2926] sm:block disabled:opacity-50"
                      >
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label.split("·")[0].trim()}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (autoSpeak) stopSpeaking();
                          setAutoSpeak((v) => !v);
                        }}
                        title={autoSpeak ? "Spoken replies ON" : "Spoken replies OFF"}
                        className={`rounded-xl border p-1.5 transition ${
                          autoSpeak
                            ? "border-[#E9C99E] bg-[#FFF8EB] text-[#8E5D0C]"
                            : "border-[#E5E0D6]/80 bg-white/65 text-[#7A756D] hover:text-[#161514]"
                        }`}
                      >
                        {autoSpeak ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      stopSpeaking();
                      setOpen(false);
                    }}
                    title="Minimize (Esc)"
                    className="rounded-xl border border-[#E5E0D6]/80 bg-white/65 p-1.5 text-[#57534E] hover:bg-white hover:text-[#161514]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* ================================================================ */}
              {/* STAGE 1: EXECUTIVE CONVERSATION + HOLOGRAPHIC VOICE MORPH        */}
              {/* ================================================================ */}
              {tab === "chat" && (
                <div className="flex min-h-0 flex-1 flex-col">
                  {/* HOLOGRAPHIC LIVE VOICE HUD (Morphs cleanly when Voice Wave is tapped!) */}
                  {liveState !== "idle" && (
                    <div className="shrink-0 border-b border-[#E5DEC9]/50 bg-gradient-to-br from-[#161412] via-[#1C1814] to-[#261910] px-6 py-5 text-white">
                      <div className="flex flex-col items-center text-center">
                        <div
                          className="transition-transform duration-150"
                          style={{
                            transform: `scale(${jarvisSpeaking ? 1.07 : 1 + Math.min(micLevel, 0.4) * 0.28})`,
                          }}
                        >
                          <WeJarvisOrb
                            size={86}
                            mode={jarvisSpeaking ? "speaking" : liveMuted ? "idle" : "listening"}
                          />
                        </div>
                        <div className="mt-2.5 flex items-center gap-2 text-sm font-semibold">
                          <span>
                            {liveState === "connecting"
                              ? "Connecting voice link…"
                              : jarvisSpeaking
                                ? "Speaking"
                                : liveMuted
                                  ? "Muted"
                                  : "Listening"}
                          </span>
                          <span className="rounded-full bg-white/12 px-2 py-0.5 font-mono text-[10.5px] text-[#F7D7A8]">
                            {fmtCallDuration(liveSeconds)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-white/65">
                          {liveToolLabel
                            ? liveToolLabel
                            : micStreamingVoice
                              ? "Voice detected"
                              : "Silence-gated · speaks only when you speak"}
                        </div>

                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={toggleLiveMute}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                              liveMuted
                                ? "border-[#E6A34B]/60 bg-[#E6A34B]/20 text-[#F7CA82]"
                                : "border-white/20 bg-white/10 text-white hover:bg-white/20"
                            }`}
                          >
                            {liveMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                            {liveMuted ? "Unmute" : "Mute"}
                          </button>
                          <button
                            type="button"
                            onClick={() => endLiveCall()}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[#C23B35] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#A62D27]"
                          >
                            <PhoneOff className="h-3.5 w-3.5" />
                            End Voice
                          </button>
                        </div>
                      </div>

                      {idleRemaining !== null && (
                        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#E6A34B]/40 bg-[#E6A34B]/15 px-3 py-1.5 text-[11px] text-[#FADBA2]">
                          <span>Closing idle voice session in {idleRemaining}s to conserve tokens…</span>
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

                      {(liveUserTranscript || liveAsstTranscript) && (
                        <div className="mt-3 space-y-1 rounded-xl border border-white/10 bg-white/6 px-3.5 py-2 text-[12px] leading-relaxed">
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
                              onStartInAppCall={onStartInAppCall}
                              onOpenInAppChat={onOpenInAppChat}
                              onMinimize={() => setOpen(false)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Chat Scroll Stage */}
                  <div className="flex-1 space-y-4 overflow-y-auto px-5 py-6 sm:px-8">
                    {messages.length === 0 && liveState === "idle" ? (
                      <div className="mx-auto flex max-w-xl flex-col items-center justify-center py-6 text-center">
                        <WeJarvisOrb size={96} mode={orbMode} />
                        <h3 className="mt-4 text-xl font-semibold tracking-[-0.02em] text-[#161514]">
                          {hourGreeting}, {firstName}.
                        </h3>
                        <p className="mt-1 text-xs text-[#7A756D]">
                          {isStaffMode
                            ? staffSummary
                              ? `${staffSummary.assigned_styles} assigned style${staffSummary.assigned_styles === 1 ? "" : "s"} · ${staffSummary.overdue_steps} overdue · ${staffSummary.waiting_external} waiting on buyer/lab.`
                              : "Ask about your assigned styles, deadlines, Pantone shades, or buyer follow-ups."
                            : radar
                              ? riskCount > 0
                                ? `${radar.quick_stats.active_styles} active styles live · ${riskCount} item${riskCount === 1 ? "" : "s"} awaiting your attention.`
                                : `${radar.quick_stats.active_styles} active styles running cleanly across ${radar.quick_stats.total_value_inr_label}.`
                              : "Connected to live Wiintrack orders, styles, team workload, and vendors."}
                        </p>

                        {/* Subtle inline suggestions (zero promo boxes!) */}
                        <div className="mt-6 flex flex-wrap justify-center gap-2">
                          {(isStaffMode ? STAFF_QUICK_PROMPTS : QUICK_PROMPTS).map((q) => (
                            <button
                              key={q.label}
                              type="button"
                              onClick={() => sendMessage(q.prompt)}
                              className="rounded-full border border-[#E5E0D6]/90 bg-white/70 px-3.5 py-1.5 text-[11.5px] font-medium text-[#3D3A36] backdrop-blur-md transition hover:border-[#DC5F30]/55 hover:bg-white hover:text-[#B5471F]"
                            >
                              {q.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      messages.map((msg) => (
                        <div key={msg.id} className={`flex flex-col ${msg.role === "user" ? "items-end" : "items-start"}`}>
                          {msg.role === "user" ? (
                            <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[#161514] px-4 py-2.5 text-[13px] leading-relaxed text-white shadow-sm">
                              {msg.content}
                            </div>
                          ) : (
                            <div className="w-full max-w-[92%] space-y-2.5">
                              <div className="rounded-2xl rounded-bl-md border border-white/85 bg-white/75 p-4 shadow-[0_6px_22px_-10px_rgba(22,21,20,0.10)] backdrop-blur-md">
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#94640A]">
                                    {isStaffMode ? "Wiintrack Assistant" : "Jarvis"}
                                    {msg.tools_used && msg.tools_used.length > 0 && msg.tools_used[0] !== "radar_fallback" && (
                                      <span className="rounded-full bg-[#F5F2EB] px-1.5 py-0.5 text-[9.5px] font-medium normal-case tracking-normal text-[#7A756D]">
                                        {isStaffMode ? "My Styles" : `Live DB (${msg.tools_used.length})`}
                                      </span>
                                    )}
                                  </span>

                                  {!isStaffMode && (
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
                                  )}
                                </div>

                                <FormattedJarvisText content={msg.content} />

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

                              {msg.proposed_actions && msg.proposed_actions.length > 0 && (
                                <div className="space-y-2">
                                  {msg.proposed_actions.map((act) => (
                                    <ActionConfirmationCard
                                      key={act.id}
                                      action={act}
                                      busy={executingActionId === act.id}
                                      onConfirm={() => handleExecuteAction(msg.id, act)}
                                      onDismiss={() => handleDismissAction(msg.id, act.id)}
                                      onStartInAppCall={onStartInAppCall}
                                      onOpenInAppChat={onOpenInAppChat}
                                      onMinimize={() => setOpen(false)}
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
                      <div className="flex items-center gap-2.5 rounded-2xl border border-white/80 bg-white/70 px-4 py-3 text-xs text-[#6E6A63]">
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#DC5F30]" />
                        <span>Querying live Wiintrack data…</span>
                      </div>
                    )}

                    {chatError && (
                      <div className="rounded-xl border border-[#EABAB6] bg-[#FBF1F0] px-3.5 py-2.5 text-xs text-[#9E4742]">
                        {chatError}
                      </div>
                    )}
                    <div ref={chatEndRef} />
                  </div>

                  {/* Unified Futuristic Command Bar (Type · Dictate · Morph to Live Voice HUD) */}
                  <div className="shrink-0 border-t border-[#E5E0D6]/60 bg-white/45 px-4 py-3.5 backdrop-blur-md sm:px-6">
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
                      className="flex items-center gap-2 rounded-2xl border border-[#E4DFD5]/90 bg-white/85 p-1.5 shadow-sm focus-within:border-[#DC5F30]/65"
                    >
                      {!isStaffMode && (
                        <button
                          type="button"
                          onClick={liveState === "idle" ? toggleVoiceDictation : toggleLiveMute}
                          title={
                            liveState !== "idle"
                              ? liveMuted
                                ? "Unmute mic"
                                : "Mute mic"
                              : listening
                                ? "Stop dictation"
                                : "Dictate message"
                          }
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition ${
                            listening
                              ? "bg-[#DC5F30] text-white"
                              : "text-[#64615B] hover:bg-[#F5F2EB] hover:text-[#161514]"
                          }`}
                        >
                          {listening || liveMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                        </button>
                      )}

                      <input
                        ref={inputRef}
                        type="text"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        placeholder={
                          isStaffMode
                            ? "Ask about your assigned styles, deadlines, Pantone shades, or draft a buyer email…"
                            : liveState === "active"
                              ? "Speak naturally or type into the active voice link…"
                              : "Ask anything about orders, styles, staff, or say 'call Ravi'…"
                        }
                        className={`h-9 flex-1 bg-transparent text-[13px] text-[#161514] placeholder:text-[#9A958C] focus:outline-none ${
                          isStaffMode ? "px-3" : "px-1.5"
                        }`}
                      />

                      {/* Seamless Holographic Voice Toggle inside Command Bar (CEO Only!) */}
                      {!isStaffMode && (
                        <button
                          type="button"
                          onClick={() => (liveState === "idle" ? startLiveCall() : endLiveCall())}
                          title={liveState === "idle" ? "Switch to Live Hands-Free Voice" : "End Live Voice"}
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition ${
                            liveState !== "idle"
                              ? "bg-[#C23B35] text-white"
                              : "bg-[#F5F2EB] text-[#8E5D0C] hover:bg-[#FAF0D6]"
                          }`}
                        >
                          {liveState !== "idle" ? (
                            <PhoneOff className="h-4 w-4" />
                          ) : (
                            <AudioWaveform className="h-4 w-4" />
                          )}
                        </button>
                      )}

                      <button
                        type="submit"
                        disabled={sending || !input.trim()}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#161514] text-white transition hover:bg-[#DC5F30] disabled:opacity-35"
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
        {!isStaffMode && tab === "radar" && (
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
        {!isStaffMode && tab === "meetings" && (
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
        {!isStaffMode && tab === "memory" && (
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
            </div>
          </section>
        </div>
      )}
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
  onStartInAppCall,
  onOpenInAppChat,
  onMinimize,
}: {
  action: JarvisActionCard;
  busy: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
  onStartInAppCall?: (userId: number, styleId?: number | null) => void;
  onOpenInAppChat?: (userId: number, styleId?: number | null) => void;
  onMinimize?: () => void;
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
              {action.type === "initiate_call" && Boolean(payload.user_id) && onStartInAppCall && (
                <button
                  type="button"
                  onClick={() => {
                    onStartInAppCall(Number(payload.user_id), payload.style_id ? Number(payload.style_id) : null);
                    onMinimize?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#2A7F54] px-3.5 py-1.5 text-[11.5px] font-semibold text-white shadow-xs hover:brightness-110"
                >
                  <PhoneCall className="h-3.5 w-3.5" />
                  In-App Voice Call
                </button>
              )}
              {action.type === "initiate_call" && Boolean(payload.user_id) && onOpenInAppChat && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenInAppChat(Number(payload.user_id), payload.style_id ? Number(payload.style_id) : null);
                    onMinimize?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#161514] hover:border-[#DC5F30]"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-[#DC5F30]" />
                  Message In-App
                </button>
              )}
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
