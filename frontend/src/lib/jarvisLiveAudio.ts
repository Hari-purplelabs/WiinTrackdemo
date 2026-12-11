/**
 * Real-time Web Audio PCM streaming engine for Jarvis Live Voice Call (Gemini 3.8 Live).
 * - Mic Capture: downsamples browser microphone cleanly to 16kHz 16-bit mono PCM + live RMS meter.
 * - Speaker Playback: gapless jitter-buffered 24kHz 16-bit mono PCM playback with <10ms barge-in interrupt().
 */

function floatToInt16Pcm(float32: Float32Array): Int16Array {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

function downsampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export class LiveMicStreamer {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private bufferQueue: Float32Array[] = [];
  private queuedSamples = 0;
  private muted = false;

  async start(
    onPcm16Base64: (b64: string) => void,
    onLevel?: (level01: number) => void
  ): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access is not available in this browser.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const AudioCtxCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioCtx = new AudioCtxCtor();
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
    }
    const nativeRate = this.audioCtx.sampleRate;
    this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);

    const handleFloatChunk = (chunk: Float32Array) => {
      if (this.muted) {
        onLevel?.(0);
        return;
      }
      // Compute live volume meter
      let sumSq = 0;
      for (let i = 0; i < chunk.length; i++) sumSq += chunk[i] * chunk[i];
      const rms = Math.sqrt(sumSq / Math.max(1, chunk.length));
      onLevel?.(Math.min(1, rms * 4.5));

      const ds = downsampleLinear(chunk, nativeRate, 16000);
      this.bufferQueue.push(ds);
      this.queuedSamples += ds.length;

      // Flush ~100ms chunks (1600 samples @ 16kHz = 3200 bytes) for snappy real-time VAD
      if (this.queuedSamples >= 1600) {
        const merged = new Float32Array(this.queuedSamples);
        let offset = 0;
        for (const b of this.bufferQueue) {
          merged.set(b, offset);
          offset += b.length;
        }
        this.bufferQueue = [];
        this.queuedSamples = 0;
        const int16 = floatToInt16Pcm(merged);
        onPcm16Base64(bytesToBase64(new Uint8Array(int16.buffer)));
      }
    };

    // Prefer modern AudioWorkletNode via inline Blob URL; fallback cleanly to ScriptProcessorNode
    let usedWorklet = false;
    if (this.audioCtx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        const code = `
          class JarvisMicProcessor extends AudioWorkletProcessor {
            process(inputs) {
              const ch = inputs[0] && inputs[0][0];
              if (ch && ch.length) {
                this.port.postMessage(new Float32Array(ch));
              }
              return true;
            }
          }
          registerProcessor("jarvis-mic-processor", JarvisMicProcessor);
        `;
        const blob = new Blob([code], { type: "application/javascript" });
        this.workletBlobUrl = URL.createObjectURL(blob);
        await this.audioCtx.audioWorklet.addModule(this.workletBlobUrl);
        this.workletNode = new AudioWorkletNode(this.audioCtx, "jarvis-mic-processor");
        this.workletNode.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) handleFloatChunk(ev.data);
        };
        this.sourceNode.connect(this.workletNode);
        usedWorklet = true;
      } catch {
        usedWorklet = false;
      }
    }

    if (!usedWorklet) {
      this.processorNode = this.audioCtx.createScriptProcessor(2048, 1, 1);
      this.processorNode.onaudioprocess = (ev) => {
        const data = ev.inputBuffer.getChannelData(0);
        handleFloatChunk(new Float32Array(data));
      };
      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.audioCtx.destination);
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  stop() {
    this.bufferQueue = [];
    this.queuedSamples = 0;
    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.processorNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    this.workletNode = null;
    this.processorNode = null;
    this.sourceNode = null;
  }
}

export class LivePcmPlayer {
  private audioCtx: AudioContext | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private onSpeakingChange?: (speaking: boolean) => void;

  constructor(onSpeakingChange?: (speaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange;
  }

  private ensureCtx(): AudioContext {
    if (!this.audioCtx) {
      const AudioCtxCtor =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtxCtor({ sampleRate: 24000 });
    }
    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  enqueueBase64Pcm24k(b64: string) {
    if (!b64) return;
    const ctx = this.ensureCtx();
    const bytes = base64ToBytes(b64);
    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount <= 0) return;

    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    const float32 = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768.0;
    }

    const buffer = ctx.createBuffer(1, sampleCount, 24000);
    buffer.copyToChannel(float32, 0);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;

    const wasEmpty = this.activeSources.size === 0;
    this.activeSources.add(src);
    if (wasEmpty) this.onSpeakingChange?.(true);

    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0) {
        this.onSpeakingChange?.(false);
      }
    };
    src.start(startAt);
  }

  /** Instant barge-in flush when the CEO interrupts Jarvis mid-sentence */
  interrupt() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    this.nextStartTime = 0;
    this.onSpeakingChange?.(false);
  }

  close() {
    this.interrupt();
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
