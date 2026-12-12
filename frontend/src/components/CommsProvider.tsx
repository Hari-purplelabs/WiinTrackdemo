"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Layers, Mic, MicOff, Phone, PhoneCall, PhoneIncoming, PhoneOff, Send, Volume2 } from "lucide-react";
import type { CommsBootstrapData, CommsCallItem, CommsChannel, CommsDirectoryUser, CommsMessage } from "@/lib/types";
import { api } from "@/lib/api";

export interface ActiveCallState {
  callId: number | null;
  channelId: number | null;
  direction: "outgoing" | "incoming";
  phase: "ringing" | "connecting" | "active";
  peerId: number;
  peerName: string;
  peerRole?: string;
  peerPhone?: string;
  peerOnline?: boolean;
  linkedStyleId?: number | null;
}

interface CommsContextValue {
  boot: CommsBootstrapData | null;
  onlineUserIds: number[];
  totalUnread: number;
  channels: CommsChannel[];
  directory: CommsDirectoryUser[];
  recentCalls: CommsCallItem[];
  activeCall: ActiveCallState | null;
  refreshBootstrap: () => Promise<void>;
  startCall: (peerId: number, peerName?: string, peerPhone?: string, linkedStyleId?: number | null) => Promise<void>;
  subscribeMessages: (fn: (channelId: number, msg: CommsMessage) => void) => () => void;
  sendTyping: (channelId: number, memberIds: number[]) => void;
}

const CommsContext = createContext<CommsContextValue>({
  boot: null,
  onlineUserIds: [],
  totalUnread: 0,
  channels: [],
  directory: [],
  recentCalls: [],
  activeCall: null,
  refreshBootstrap: async () => {},
  startCall: async () => {},
  subscribeMessages: () => () => {},
  sendTyping: () => {},
});

export function useComms() {
  return useContext(CommsContext);
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function fmtDur(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function CommsProvider({
  currentUserId,
  onOpenStyle,
  children,
}: {
  currentUserId: number;
  onOpenStyle?: (styleId: number) => void;
  children: React.ReactNode;
}) {
  const [boot, setBoot] = useState<CommsBootstrapData | null>(null);
  const [onlineUserIds, setOnlineUserIds] = useState<number[]>([]);
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [callSeconds, setCallSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [callError, setCallError] = useState("");
  const [callNote, setCallNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [noteSavedToast, setNoteSavedToast] = useState("");

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const activeCallRef = useRef<ActiveCallState | null>(null);
  const msgListenersRef = useRef<Set<(channelId: number, msg: CommsMessage) => void>>(new Set());

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const data = await api.commsBootstrap();
      setBoot(data);
      setOnlineUserIds(data.online_user_ids || []);
    } catch {
      // ignore if offline
    }
  }, []);

  const cleanupPeer = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    pendingIceRef.current = [];
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    setMuted(false);
    setCallSeconds(0);
  }, []);

  const sendWs = useCallback((obj: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }, []);

  const ensurePeerConnection = useCallback(
    async (peerId: number, callId: number): Promise<RTCPeerConnection> => {
      if (pcRef.current) return pcRef.current;
      const pc = new RTCPeerConnection(ICE_SERVERS);
      pcRef.current = pc;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStreamRef.current = stream;
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.ontrack = (ev) => {
        if (remoteAudioRef.current && ev.streams[0]) {
          remoteAudioRef.current.srcObject = ev.streams[0];
          remoteAudioRef.current.play().catch(() => {});
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          sendWs({
            type: "call.ice",
            call_id: callId,
            target_user_id: peerId,
            candidate: ev.candidate.toJSON(),
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setActiveCall((prev) => (prev ? { ...prev, phase: "active" } : prev));
        } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          setCallError("Audio link interrupted.");
        }
      };

      return pc;
    },
    [sendWs]
  );

  // Connect persistent authenticated WebSocket for live chat + presence + WebRTC signaling
  useEffect(() => {
    if (!currentUserId) return;
    refreshBootstrap();

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(api.commsWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
      };

      ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          switch (msg.type) {
            case "presence":
              setOnlineUserIds(Array.isArray(msg.online_user_ids) ? msg.online_user_ids : []);
              break;

            case "chat.message": {
              const chId = Number(msg.channel_id);
              const cm = msg.message as CommsMessage;
              msgListenersRef.current.forEach((fn) => fn(chId, cm));
              refreshBootstrap();
              break;
            }

            case "call.created":
              setActiveCall((prev) => ({
                callId: Number(msg.call_id),
                channelId: msg.channel_id ? Number(msg.channel_id) : null,
                direction: "outgoing",
                phase: "ringing",
                peerId: Number(msg.callee_id),
                peerName: String(msg.callee_name || prev?.peerName || "Team Member"),
                peerPhone: String(msg.callee_phone || prev?.peerPhone || ""),
                peerOnline: Boolean(msg.callee_online),
                linkedStyleId: msg.linked_style_id ? Number(msg.linked_style_id) : prev?.linkedStyleId,
              }));
              break;

            case "call.ring":
              setCallError("");
              setCallNote("");
              setActiveCall({
                callId: Number(msg.call_id),
                channelId: msg.channel_id ? Number(msg.channel_id) : null,
                direction: "incoming",
                phase: "ringing",
                peerId: Number(msg.caller_id),
                peerName: String(msg.caller_name || "Team Member"),
                peerRole: String(msg.caller_role || ""),
                peerOnline: true,
                linkedStyleId: msg.linked_style_id ? Number(msg.linked_style_id) : null,
              });
              break;

            case "call.accepted": {
              const cur = activeCallRef.current;
              const callId = Number(msg.call_id || cur?.callId || 0);
              const peerId = Number(msg.callee_id || cur?.peerId || 0);
              if (!callId || !peerId) break;
              setActiveCall((prev) => (prev ? { ...prev, phase: "connecting", callId } : prev));
              try {
                const pc = await ensurePeerConnection(peerId, callId);
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                sendWs({
                  type: "call.offer",
                  call_id: callId,
                  target_user_id: peerId,
                  sdp: offer,
                });
              } catch (e) {
                setCallError(
                  e instanceof Error ? `Microphone required: ${e.message}` : "Could not initialize audio."
                );
              }
              break;
            }

            case "call.offer": {
              const callId = Number(msg.call_id || activeCallRef.current?.callId || 0);
              const fromId = Number(msg.from_user_id || activeCallRef.current?.peerId || 0);
              if (!callId || !fromId || !msg.sdp) break;
              try {
                const pc = await ensurePeerConnection(fromId, callId);
                await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
                for (const c of pendingIceRef.current) {
                  await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
                }
                pendingIceRef.current = [];
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                sendWs({
                  type: "call.answer",
                  call_id: callId,
                  target_user_id: fromId,
                  sdp: answer,
                });
                setActiveCall((prev) => (prev ? { ...prev, phase: "active" } : prev));
              } catch (e) {
                setCallError(e instanceof Error ? e.message : "Could not answer audio stream.");
              }
              break;
            }

            case "call.answer": {
              const pc = pcRef.current;
              if (pc && msg.sdp) {
                await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
                for (const c of pendingIceRef.current) {
                  await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
                }
                pendingIceRef.current = [];
                setActiveCall((prev) => (prev ? { ...prev, phase: "active" } : prev));
              }
              break;
            }

            case "call.ice": {
              if (!msg.candidate) break;
              const pc = pcRef.current;
              if (pc && pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
              } else {
                pendingIceRef.current.push(msg.candidate);
              }
              break;
            }

            case "call.ended":
              cleanupPeer();
              setActiveCall(null);
              refreshBootstrap();
              break;
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      cleanupPeer();
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, [currentUserId, cleanupPeer, ensurePeerConnection, refreshBootstrap, sendWs]);

  // Active call duration timer
  useEffect(() => {
    if (activeCall?.phase !== "active") {
      setCallSeconds(0);
      return;
    }
    const id = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [activeCall?.phase]);

  const startCall = useCallback(
    async (peerId: number, peerName?: string, peerPhone?: string, linkedStyleId?: number | null) => {
      setCallError("");
      setCallNote("");
      setNoteSavedToast("");
      const dirPeer = boot?.directory.find((u) => u.id === peerId);
      const resolvedName = peerName || dirPeer?.name || "Team Member";
      const resolvedPhone = peerPhone || dirPeer?.phone || "";
      const isOnline = onlineUserIds.includes(peerId);

      setActiveCall({
        callId: null,
        channelId: null,
        direction: "outgoing",
        phase: "ringing",
        peerId,
        peerName: resolvedName,
        peerPhone: resolvedPhone,
        peerOnline: isOnline,
        linkedStyleId: linkedStyleId ?? null,
      });

      sendWs({
        type: "call.invite",
        callee_id: peerId,
        linked_style_id: linkedStyleId ?? null,
      });
    },
    [boot?.directory, onlineUserIds, sendWs]
  );

  const acceptIncomingCall = async () => {
    if (!activeCall?.callId) return;
    setCallError("");
    setActiveCall((prev) => (prev ? { ...prev, phase: "connecting" } : prev));
    try {
      await ensurePeerConnection(activeCall.peerId, activeCall.callId);
      sendWs({
        type: "call.accept",
        call_id: activeCall.callId,
        caller_id: activeCall.peerId,
      });
    } catch (e) {
      setCallError(e instanceof Error ? `Microphone required: ${e.message}` : "Mic permission denied.");
    }
  };

  const declineOrEndCall = (isDecline = false) => {
    if (activeCall?.callId) {
      sendWs({
        type: isDecline ? "call.decline" : "call.end",
        call_id: activeCall.callId,
        target_user_id: activeCall.peerId,
      });
    }
    cleanupPeer();
    setActiveCall(null);
    refreshBootstrap();
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
    }
  };

  const handleSaveCallNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCall?.callId || !callNote.trim() || savingNote) return;
    setSavingNote(true);
    try {
      await api.commsSaveCallNote(activeCall.callId, callNote.trim(), true);
      setCallNote("");
      setNoteSavedToast("Saved to call log & chat thread.");
      setTimeout(() => setNoteSavedToast(""), 3000);
    } finally {
      setSavingNote(false);
    }
  };

  const subscribeMessages = useCallback((fn: (channelId: number, msg: CommsMessage) => void) => {
    msgListenersRef.current.add(fn);
    return () => {
      msgListenersRef.current.delete(fn);
    };
  }, []);

  const sendTyping = useCallback(
    (channelId: number, memberIds: number[]) => {
      sendWs({ type: "chat.typing", channel_id: channelId, member_ids: memberIds });
    },
    [sendWs]
  );

  return (
    <CommsContext.Provider
      value={{
        boot,
        onlineUserIds,
        totalUnread: boot?.total_unread || 0,
        channels: boot?.channels || [],
        directory: boot?.directory || [],
        recentCalls: boot?.recent_calls || [],
        activeCall,
        refreshBootstrap,
        startCall,
        subscribeMessages,
        sendTyping,
      }}
    >
      {children}

      {/* Hidden WebRTC Remote Audio Player */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* GLOBAL FLOATING INCOMING / ACTIVE IN-APP VOICE CALL HUD */}
      {activeCall && (
        <div className="fixed left-1/2 top-4 z-[60] w-[calc(100%-24px)] max-w-[440px] -translate-x-1/2 rounded-3xl border border-white/25 bg-[#161514]/92 p-4 text-white shadow-[0_28px_72px_-12px_rgba(0,0,0,0.65)] backdrop-blur-2xl">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                  activeCall.phase === "active"
                    ? "bg-[#2A7F54]"
                    : activeCall.direction === "incoming"
                      ? "bg-[#DC5F30] animate-pulse"
                      : "bg-[#2D2A27]"
                }`}
              >
                {activeCall.direction === "incoming" && activeCall.phase === "ringing" ? (
                  <PhoneIncoming className="h-5 w-5 text-white" />
                ) : activeCall.phase === "active" ? (
                  <Volume2 className="h-5 w-5 text-white" />
                ) : (
                  <PhoneCall className="h-5 w-5 text-[#F6C27A] animate-pulse" />
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-white">{activeCall.peerName}</div>
                <div className="text-[11px] text-white/70">
                  {activeCall.phase === "active"
                    ? `In-App Voice Call · ${fmtDur(callSeconds)}`
                    : activeCall.phase === "connecting"
                      ? "Connecting encrypted audio…"
                      : activeCall.direction === "incoming"
                        ? "Incoming Wiintrack voice call…"
                        : activeCall.peerOnline
                          ? "Ringing in their Wiintrack app…"
                          : "Currently offline in app · waiting or use phone fallback"}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {activeCall.direction === "incoming" && activeCall.phase === "ringing" ? (
                <>
                  <button
                    type="button"
                    onClick={acceptIncomingCall}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#2A7F54] px-3 py-2 text-xs font-semibold text-white hover:brightness-110"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    Accept
                  </button>
                  <button
                    type="button"
                    onClick={() => declineOrEndCall(true)}
                    className="rounded-xl bg-[#C23B35] p-2 text-white hover:bg-[#A62D27]"
                  >
                    <PhoneOff className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <>
                  {activeCall.phase === "active" && (
                    <button
                      type="button"
                      onClick={toggleMute}
                      className={`rounded-xl border p-2 transition ${
                        muted
                          ? "border-[#E6A34B] bg-[#E6A34B]/20 text-[#F7CA82]"
                          : "border-white/20 bg-white/10 text-white hover:bg-white/20"
                      }`}
                    >
                      {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => declineOrEndCall(false)}
                    className="rounded-xl bg-[#C23B35] p-2 text-white hover:bg-[#A62D27]"
                  >
                    <PhoneOff className="h-4 w-4" />
                  </button>
                </>
              )}
            </div>
          </div>

          {callError && (
            <div className="mt-2.5 rounded-xl bg-[#C23B35]/25 px-3 py-1.5 text-[11px] text-[#FFD3D0]">
              {callError}
            </div>
          )}

          {/* Offline GSM Phone Fallback OR Mid-Call Linked Style + Call Note */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-[11px]">
            {activeCall.linkedStyleId && onOpenStyle && (
              <button
                type="button"
                onClick={() => onOpenStyle(activeCall.linkedStyleId!)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 font-semibold text-[#F7D7A8] hover:bg-white/20"
              >
                <Layers className="h-3 w-3" />
                Open Linked Style
              </button>
            )}
            {activeCall.direction === "outgoing" && activeCall.phase === "ringing" && !activeCall.peerOnline && activeCall.peerPhone && (
              <a
                href={`tel:${activeCall.peerPhone}`}
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 font-semibold text-white hover:bg-white/25"
              >
                <PhoneCall className="h-3 w-3" />
                Dial GSM ({activeCall.peerPhone})
              </a>
            )}
          </div>

          {activeCall.callId && activeCall.phase === "active" && (
            <form onSubmit={handleSaveCallNote} className="mt-2.5 flex items-center gap-1.5">
              <input
                value={callNote}
                onChange={(e) => setCallNote(e.target.value)}
                placeholder="Log quick call note straight to thread…"
                className="flex-1 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white placeholder:text-white/50 outline-none focus:border-[#F6C27A]"
              />
              <button
                type="submit"
                disabled={savingNote || !callNote.trim()}
                className="rounded-xl bg-[#DC5F30] px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          )}
          {noteSavedToast && (
            <div className="mt-1.5 text-[10.5px] font-medium text-[#6FE3A4]">{noteSavedToast}</div>
          )}
        </div>
      )}
    </CommsContext.Provider>
  );
}
