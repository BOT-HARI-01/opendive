/**
 * Microphone capture + voice activity detection using ffmpeg (PulseAudio /
 * PipeWire) and pure TypeScript PCM analysis. No native modules, no Python.
 */
import { spawn, spawnSync } from "node:child_process";
import { minimalChildEnv } from "../core/scrub";

export class VoiceError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
  }
}

export function abortError(reason?: unknown): Error {
  const err = new Error(reason instanceof Error ? reason.message : "voice capture aborted");
  err.name = "AbortError";
  return err;
}

/** Audio device names from `ffmpeg -list_devices true -f dshow -i dummy` (new and old output). */
export function parseDshowAudioDevices(stderr: string): string[] {
  const devices: string[] = [];
  let inAudioSection = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (/DirectShow (audio|video) devices/.test(line)) inAudioSection = line.includes("audio devices");
    const match = /\]\s+"([^"]+)"(?:\s+\((audio|video|none)[^)]*\))?\s*$/.exec(line);
    if (match && (match[2] ? match[2] === "audio" : inAudioSection)) devices.push(match[1]);
  }
  return devices;
}

const dshowCache = new Map<string, string[]>();

function listDshowAudioDevices(binary: string): string[] {
  const cached = dshowCache.get(binary);
  if (cached) return cached;
  const result = spawnSync(binary, ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    env: minimalChildEnv(),
  });
  const devices = parseDshowAudioDevices(result.stderr ?? "");
  if (devices.length) dshowCache.set(binary, devices);
  return devices;
}

/** ffmpeg input flags for the microphone: PulseAudio by default, DirectShow on Windows. */
export function micInputArgs(
  opts: { input?: string; inputFormat?: string; ffmpegBinary?: string },
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  listDevices: (binary: string) => string[] = listDshowAudioDevices,
): string[] {
  const input = opts.input ?? env.OPENDIVE_AUDIO_INPUT ?? "default";
  const format = opts.inputFormat ?? env.OPENDIVE_AUDIO_FORMAT ?? (platform === "win32" ? "dshow" : "pulse");
  if (format !== "dshow") return ["-f", format, "-i", input];
  // dshow has no "default" device and needs "audio=<name>"; its 500 ms default buffer delays the VAD.
  let device = input;
  if (input === "default") {
    const first = listDevices(opts.ffmpegBinary ?? env.OPENDIVE_FFMPEG ?? "ffmpeg")[0];
    if (!first) throw new VoiceError("no DirectShow microphone found (check ffmpeg, or set OPENDIVE_AUDIO_INPUT)", "capture");
    device = first;
  }
  return ["-f", format, "-audio_buffer_size", "50", "-i", device.startsWith("audio=") ? device : `audio=${device}`];
}

/** Build a PCM16 little-endian WAV file from raw mono PCM bytes. */
export function encodeWav(pcm: Buffer, sampleRate = 16000, channels = 1): Buffer {
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Root-mean-square amplitude of mono PCM16 samples starting at a byte offset. */
export function rms16le(pcm: Buffer, byteOffset = 0, sampleCount?: number): number {
  const available = Math.floor((pcm.length - byteOffset) / 2);
  const count = Math.max(0, Math.min(sampleCount ?? available, available));
  if (count === 0) return 0;
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    const v = pcm.readInt16LE(byteOffset + i * 2);
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

/** Fraction of samples pinned at the int16 rails (clipping/distortion). */
export function clippingRatio(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples <= 0) return 0;
  let clipped = 0;
  for (let i = 0; i < samples; i += 1) {
    if (Math.abs(pcm.readInt16LE(i * 2)) >= 32760) clipped += 1;
  }
  return clipped / samples;
}

export interface VoiceActivityOptions {
  sampleRate?: number;
  frameMs?: number;
  /** RMS threshold (int16 scale) above which a frame counts as speech. */
  speechThreshold?: number;
  /** Consecutive loud frames required to start speech (rejects clicks). */
  speechFramesNeeded?: number;
  /** Trailing silence that ends the utterance. */
  silenceMs?: number;
  /** Maximum utterance length after speech starts. */
  maxMs?: number;
  /** Give up if no speech starts within this many ms of audio. */
  startTimeoutMs?: number;
  /** Audio kept from just before speech onset so the first syllable is not cut. */
  preRollMs?: number;
}

export interface VoiceActivityEvent {
  speechStarted: boolean;
  done: boolean;
  reason?: "silence" | "max-duration" | "no-speech";
}

/**
 * Pure PCM voice activity collector. Feed it raw 16 kHz mono PCM16 chunks; it
 * returns events and, once speech ends, the collected utterance PCM including
 * a short pre-roll and trailing silence.
 */
export class VoiceActivityCollector {
  readonly sampleRate: number;
  readonly frameSamples: number;
  private readonly frameBytes: number;
  private readonly preRollFrames: number;
  private readonly silenceSamplesLimit: number;
  private readonly maxSamples: number;
  private readonly startSamples: number;
  private threshold: number;
  private loudNeeded: number;

  private remainder: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private preRoll: Buffer[] = [];
  private collected: Buffer[] = [];
  private allFrames: Buffer[] = [];
  private noiseFloor = 0;
  private speaking = false;
  private loudRun = 0;
  private silentSamples = 0;
  private totalSamples = 0;
  private stopped = false;
  private stopReason?: "silence" | "max-duration" | "no-speech";
  private speechStarted = false;
  private recentRms: number[] = [];
  private resumes = 0;

  constructor(opts: VoiceActivityOptions = {}) {
    this.sampleRate = opts.sampleRate ?? 16000;
    const frameMs = opts.frameMs ?? 30;
    this.frameSamples = Math.round((this.sampleRate * frameMs) / 1000);
    this.frameBytes = this.frameSamples * 2;
    // -45 dBFS (RMS ~185 on int16) like Freefall's EnergyVAD, so quiet speech
    // still reaches the model; the adaptive noise floor raises it when needed.
    this.threshold = opts.speechThreshold ?? 185;
    this.loudNeeded = Math.max(1, opts.speechFramesNeeded ?? 3);
    this.silenceSamplesLimit = Math.round(((opts.silenceMs ?? 400) * this.sampleRate) / 1000);
    this.maxSamples = Math.round(((opts.maxMs ?? 15000) * this.sampleRate) / 1000);
    this.startSamples = Math.round(((opts.startTimeoutMs ?? 8000) * this.sampleRate) / 1000);
    this.preRollFrames = Math.max(0, Math.ceil((opts.preRollMs ?? 200) / frameMs));
  }

  push(chunk: Buffer): VoiceActivityEvent {
    const event: VoiceActivityEvent = { speechStarted: false, done: false };
    if (this.stopped) {
      event.done = true;
      event.reason = this.stopReason;
      return event;
    }
    const data = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;
    let offset = 0;
    while (offset + this.frameBytes <= data.length && !this.stopped) {
      const frame = Buffer.from(data.subarray(offset, offset + this.frameBytes));
      offset += this.frameBytes;
      const ev = this.processFrame(frame, event);
      if (ev.done) break;
    }
    this.remainder = Buffer.from(data.subarray(offset));
    return event;
  }

  private processFrame(frame: Buffer, event: VoiceActivityEvent): VoiceActivityEvent {
    this.totalSamples += this.frameSamples;
    this.allFrames.push(frame);
    const rms = rms16le(frame);
    // Adaptive noise floor from the quiet part of the last ~750 ms. It handles
    // both a quiet mic and a loud/noisy capture path without touching the
    // user's system volume. Frozen while speaking so silence detection works.
    if (!this.speaking) {
      this.recentRms.push(rms);
      if (this.recentRms.length > 25) this.recentRms.shift();
      if (this.recentRms.length >= 5) {
        const sorted = [...this.recentRms].sort((a, b) => a - b);
        this.noiseFloor = sorted[Math.floor(sorted.length * 0.2)];
      }
    }
    const effectiveThreshold = Math.max(this.threshold, this.noiseFloor * 1.7);
    const loud = rms >= effectiveThreshold;

    if (!this.speaking) {
      this.preRoll.push(frame);
      if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
      this.loudRun = loud ? this.loudRun + 1 : 0;
      if (this.loudRun >= this.loudNeeded) {
        this.speaking = true;
        this.speechStarted = true;
        event.speechStarted = true;
        this.collected = [...this.preRoll];
        this.preRoll = [];
        this.silentSamples = 0;
      } else if (this.totalSamples >= this.startSamples) {
        this.stopped = true;
        this.stopReason = "no-speech";
        event.done = true;
        event.reason = "no-speech";
        return event;
      }
    } else {
      this.collected.push(frame);
      if (loud) {
        if (this.silentSamples > 0) this.resumes += 1;
        this.silentSamples = 0;
      } else {
        this.silentSamples += this.frameSamples;
      }
      if (this.silentSamples >= this.silenceSamplesLimit) {
        this.stopped = true;
        this.stopReason = "silence";
        event.done = true;
        event.reason = "silence";
        return event;
      }
    }

    if (this.totalSamples >= this.maxSamples) {
      this.stopped = true;
      this.stopReason = this.speaking ? "max-duration" : "no-speech";
      event.done = true;
      event.reason = this.stopReason;
    }
    return event;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  get speechDetected(): boolean {
    return this.speechStarted;
  }

  get done(): boolean {
    return this.stopped;
  }

  get reason(): string | undefined {
    return this.stopReason;
  }

  /** How many times speech resumed after a pause in the current utterance. */
  get speechResumes(): number {
    return this.resumes;
  }

  /** Trailing silence duration in the current utterance, in milliseconds. */
  get trailingSilenceMs(): number {
    return (this.silentSamples / this.sampleRate) * 1000;
  }

  /** Duration of the collected utterance PCM so far, in milliseconds. */
  get utteranceMs(): number {
    return (this.collected.length * this.frameSamples * 1000) / this.sampleRate;
  }

  /** Collected utterance PCM (empty until speech starts). */
  pcm(): Buffer {
    if (!this.speaking) return Buffer.alloc(0);
    return Buffer.concat(this.collected);
  }

  /** Every frame received so far, including ambient audio before speech. */
  allPcm(): Buffer {
    return Buffer.concat(this.allFrames);
  }

  /**
   * Unconsumed bytes after a stop event in the middle of a chunk. A continuous
   * listener hands these to the next collector so no audio is dropped.
   */
  drainRemainder(): Buffer {
    const rest = this.remainder;
    this.remainder = Buffer.alloc(0);
    return rest;
  }
}

export interface RawMicOptions {
  input?: string;
  inputFormat?: string;
  ffmpegBinary?: string;
  onPcm: (pcm: Buffer) => void;
  onFatal?: (err: VoiceError) => void;
}

/** Continuous raw PCM16 mono 16 kHz mic stream for realtime live sessions. */
export class RawMicStream {
  private child: ReturnType<typeof spawn> | null = null;
  private stopped = false;
  private stderrTail = "";
  constructor(private readonly opts: RawMicOptions) {}

  start(): void {
    if (this.stopped) return;
    const binary = this.opts.ffmpegBinary ?? process.env.OPENDIVE_FFMPEG ?? "ffmpeg";
    let child: ReturnType<typeof spawn>;
    try {
      const args = ["-hide_banner", "-loglevel", "error", ...micInputArgs(this.opts), "-ac", "1", "-ar", "16000", "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"];
      child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: minimalChildEnv() });
    } catch (err) {
      this.stopped = true;
      this.opts.onFatal?.(new VoiceError(`could not start microphone stream: ${err instanceof Error ? err.message : String(err)}`, "spawn"));
      return;
    }
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (!this.stopped) this.opts.onPcm(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-600);
    });
    child.on("error", (err) => {
      if (this.stopped) return;
      this.stopped = true;
      this.child = null;
      this.opts.onFatal?.(new VoiceError(`microphone stream failed: ${err.message}`, "spawn"));
    });
    child.on("exit", (code) => {
      if (this.stopped) return;
      this.stopped = true;
      this.child = null;
      const detail = this.stderrTail.trim().slice(0, 200);
      this.opts.onFatal?.(new VoiceError(`microphone stream stopped (ffmpeg exit ${code ?? "?"})${detail ? `: ${detail}` : ""}`, "capture"));
    });
  }

  stop(): void {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.removeAllListeners();
      if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

export interface EarlyTranscriptResult {
  text: string;
  latencyMs?: number;
  model?: string;
}

/** Fast transcript call started during the silence hangover. */
export type EarlyTranscriber = (
  wav: Buffer,
  opts?: { signal?: AbortSignal },
) => Promise<EarlyTranscriptResult>;

export interface ContinuousVoiceOptions extends VoiceRecorderOptions {
  /** Called with a WAV clip whenever one utterance ends, plus an optional early transcript promise. */
  onUtterance: (wav: Buffer, early?: Promise<EarlyTranscriptResult | null>) => void;
  /** Called when speech starts so the UI can show "Hearing you...". */
  onSpeech?: () => void;
  /** Called when the capture process exits or fails unexpectedly. */
  onFatal?: (err: VoiceError) => void;
  /** Called when input is heavily clipped so gain can be lowered. */
  onClipping?: (ratio: number) => void;
  /**
   * Optional fast transcriber (local Whisper) started once trailing silence is
   * close to the end threshold. Discarded attempts are aborted if the user
   * keeps speaking; at most two attempts run per utterance.
   */
  earlyTranscribe?: EarlyTranscriber;
  /** Start early transcription this many ms before the silence stop threshold. */
  earlyTranscribeLeadMs?: number;
  /** Only early-transcribe utterances up to this duration. */
  earlyTranscribeMaxMs?: number;
  /** Test seam: override child_process.spawn (defaults to Node's spawn). */
  spawnProcess?: typeof spawn;
}

/**
 * Always-on microphone capture. Keeps a single ffmpeg stream open and feeds it
 * to a rolling VAD collector, emitting one WAV per utterance and immediately
 * listening again. This is the default voice path in the Electron app.
 */
export class ContinuousVoiceListener {
  private readonly opts: ContinuousVoiceOptions;
  private readonly sampleRate: number;
  private collector: VoiceActivityCollector;
  private child: ReturnType<typeof spawn> | null = null;
  private stopped = false;
  private stderrTail = "";
  private lastClipNotify = 0;
  private earlyAttempts = 0;
  private earlyCurrent: {
    controller: AbortController;
    promise: Promise<EarlyTranscriptResult | null>;
    resumeCountAtStart: number;
  } | null = null;

  constructor(opts: ContinuousVoiceOptions) {
    this.opts = opts;
    this.sampleRate = opts.sampleRate ?? 16000;
    this.collector = this.makeCollector();
  }

  /** Start the next early attempt while quiet, or discard it if speech resumed. */
  private maybeStartEarlyTranscription(): void {
    const o = this.opts;
    if (!o.earlyTranscribe) return;
    const collector = this.collector;
    if (!collector.isSpeaking || collector.done || !collector.speechDetected) return;
    if (this.earlyCurrent && collector.speechResumes !== this.earlyCurrent.resumeCountAtStart) {
      this.discardEarly();
    }
    if (this.earlyCurrent || this.earlyAttempts >= 2) return;
    const silenceMs = o.silenceMs ?? 400;
    const leadMs = Math.max(0, o.earlyTranscribeLeadMs ?? 140);
    const frameMs = (collector.frameSamples * 1000) / this.sampleRate;
    // About six quiet blocks or 140 ms before the silence stop, whichever is earlier.
    const triggerMs = Math.max(frameMs, Math.min(silenceMs - leadMs, frameMs * 6));
    if (collector.trailingSilenceMs < triggerMs) return;
    if (collector.utteranceMs > (o.earlyTranscribeMaxMs ?? 3000)) return;
    const wav = encodeWav(collector.pcm(), this.sampleRate, 1);
    const controller = new AbortController();
    const resumeCountAtStart = collector.speechResumes;
    this.earlyAttempts += 1;
    const transcribe = o.earlyTranscribe;
    const promise = Promise.resolve()
      .then(() => transcribe(wav, { signal: controller.signal }))
      .then((res): EarlyTranscriptResult | null => {
        if (controller.signal.aborted) return null;
        return { text: String(res?.text ?? ""), latencyMs: res?.latencyMs, model: res?.model };
      })
      .catch(() => null);
    this.earlyCurrent = { controller, promise, resumeCountAtStart };
  }

  private discardEarly(): void {
    const current = this.earlyCurrent;
    this.earlyCurrent = null;
    if (!current) return;
    try {
      current.controller.abort();
    } catch {
      /* ignore */
    }
  }

  private earlyForUtteranceEnd(): Promise<EarlyTranscriptResult | null> | undefined {
    const current = this.earlyCurrent;
    if (!current) return undefined;
    if (this.collector.speechResumes !== current.resumeCountAtStart) {
      this.discardEarly();
      return undefined;
    }
    // Detach without aborting: the handler may await the in-flight transcript.
    this.earlyCurrent = null;
    return current.promise;
  }

  private resetEarly(): void {
    this.discardEarly();
    this.earlyAttempts = 0;
  }

  private makeCollector(): VoiceActivityCollector {
    return new VoiceActivityCollector({ ...this.opts, sampleRate: this.sampleRate });
  }

  get running(): boolean {
    return this.child !== null && !this.stopped;
  }

  start(): void {
    if (this.stopped) return;
    const o = this.opts;
    const binary = o.ffmpegBinary ?? process.env.OPENDIVE_FFMPEG ?? "ffmpeg";
    let child: ReturnType<typeof spawn>;
    try {
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        ...micInputArgs(o),
        "-ac",
        "1",
        "-ar",
        String(this.sampleRate),
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "pipe:1",
      ];
      const spawnFn = o.spawnProcess ?? spawn;
      child = spawnFn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: minimalChildEnv() });
    } catch (err) {
      this.stopped = true;
      o.onFatal?.(new VoiceError(`could not start microphone capture: ${err instanceof Error ? err.message : String(err)}`, "spawn"));
      return;
    }
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.stopped) return;
      const ratio = clippingRatio(chunk);
      if (ratio > 0.2) {
        const now = Date.now();
        if (now - this.lastClipNotify > 5000) {
          this.lastClipNotify = now;
          this.opts.onClipping?.(ratio);
        }
      }
      let pending: Buffer = chunk;
      while (pending.length > 0 && !this.stopped) {
        const ev = this.collector.push(pending);
        if (ev.speechStarted) this.opts.onSpeech?.();
        if (!ev.done) {
          this.maybeStartEarlyTranscription();
          break;
        }
        const hadSpeech = this.collector.speechDetected;
        const pcm = this.collector.pcm();
        const early = hadSpeech ? this.earlyForUtteranceEnd() : undefined;
        this.resetEarly();
        pending = this.collector.drainRemainder();
        this.collector = this.makeCollector();
        if (hadSpeech) {
          this.opts.onUtterance(encodeWav(pcm, this.sampleRate, 1), early);
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-1200);
    });
    child.on("error", (err) => {
      if (this.stopped) return;
      this.stopped = true;
      this.child = null;
      o.onFatal?.(new VoiceError(`microphone capture failed: ${err.message}`, "spawn"));
    });
    child.on("exit", (code) => {
      if (this.stopped) return;
      this.stopped = true;
      this.child = null;
      const detail = this.stderrTail.trim().slice(0, 300);
      o.onFatal?.(new VoiceError(`microphone capture stopped (ffmpeg exit ${code ?? "?"})${detail ? `: ${detail}` : ""}`, "capture"));
    });
  }

  stop(): void {
    this.stopped = true;
    this.resetEarly();
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.removeAllListeners();
      if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, 500);
    killTimer.unref?.();
  }
}

export interface VoiceRecorderOptions extends VoiceActivityOptions {
  /** PulseAudio source or DirectShow device name; "default" is the system default (Windows: first dshow mic). */
  input?: string;
  /** ffmpeg input format: pulse (default), dshow (Windows default) or alsa. */
  inputFormat?: string;
  ffmpegBinary?: string;
}

export type RecorderState = "listening" | "speech" | "processing";

export interface RecordOptions {
  signal?: AbortSignal;
  onState?: (state: RecorderState) => void;
}

/**
 * Spawns ffmpeg to capture mono 16 kHz PCM from the mic, applies VAD, and
 * resolves with a WAV clip once the utterance ends or the limit is reached.
 */
export class VoiceRecorder {
  readonly options: VoiceRecorderOptions;
  constructor(options: VoiceRecorderOptions = {}) {
    this.options = options;
  }

  record(opts: RecordOptions = {}): Promise<Buffer> {
    const o = this.options;
    const sampleRate = o.sampleRate ?? 16000;
    const binary = o.ffmpegBinary ?? process.env.OPENDIVE_FFMPEG ?? "ffmpeg";
    const maxMs = o.maxMs ?? 15000;
    const startTimeoutMs = o.startTimeoutMs ?? 8000;
    const wallTimeoutMs = startTimeoutMs + maxMs + 6000;
    // One-shot capture uses the same VAD/stop defaults as the continuous listener.

    if (opts.signal?.aborted) return Promise.reject(abortError(opts.signal.reason));

    return new Promise<Buffer>((resolve, reject) => {
      const collector = new VoiceActivityCollector({ ...o, sampleRate });
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        ...micInputArgs(o),
        "-ac",
        "1",
        "-ar",
        String(sampleRate),
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "pipe:1",
      ];
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: minimalChildEnv() });
      } catch (err) {
        reject(new VoiceError(`could not start microphone capture: ${err instanceof Error ? err.message : String(err)}`, "spawn"));
        return;
      }

      let settled = false;
      let stderrTail = "";
      let wallTimer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (wallTimer) clearTimeout(wallTimer);
        opts.signal?.removeEventListener("abort", onAbort);
        try {
          child.stdout?.removeAllListeners();
          child.stderr?.removeAllListeners();
          child.removeAllListeners();
        } catch {
          /* ignore */
        }
        try {
          if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        const killTimer = setTimeout(() => {
          try {
            if (child.exitCode === null) child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }, 500);
        killTimer.unref?.();
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const succeed = (wav: Buffer) => {
        if (settled) return;
        settled = true;
        opts.onState?.("processing");
        cleanup();
        resolve(wav);
      };

      const onAbort = () => fail(abortError(opts.signal?.reason));
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      opts.onState?.("listening");

      child.stdout?.on("data", (chunk: Buffer) => {
        if (settled) return;
        const ev = collector.push(chunk);
        if (ev.speechStarted) opts.onState?.("speech");
        if (ev.done) {
          if (!collector.speechDetected) {
            // Do not throw the audio away when the VAD misses quiet speech.
            // Send what was captured to ASR; it can still transcribe, and it
            // returns EMPTY for pure noise or silence.
            const fallback = collector.allPcm();
            if (fallback.length === 0) {
              fail(new VoiceError("I did not hear any speech. Tap the mic and try again.", "no-speech"));
            } else {
              succeed(encodeWav(fallback, sampleRate, 1));
            }
          } else {
            succeed(encodeWav(collector.pcm(), sampleRate, 1));
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1200);
      });

      child.on("error", (err) => {
        fail(new VoiceError(`microphone capture failed: ${err.message}`, "spawn"));
      });

      child.on("exit", (code) => {
        if (!settled) {
          const detail = stderrTail.trim().slice(0, 300);
          fail(new VoiceError(`microphone capture stopped (ffmpeg exit ${code ?? "?"})${detail ? `: ${detail}` : ""}`, "capture"));
        }
      });

      wallTimer = setTimeout(() => {
        fail(new VoiceError("microphone capture timed out", "timeout"));
      }, wallTimeoutMs);
    });
  }
}

export interface LiveAudioGateOptions {
  sampleRate?: number;
  frameMs?: number;
  /** Minimum RMS (int16 scale) for a frame to count as speech. Default ~-45 dBFS. */
  speechThreshold?: number;
  /** Consecutive loud frames required to open the gate. */
  openFrames?: number;
  /** Trailing silence forwarded before the gate closes. */
  closeSilenceMs?: number;
  /** Audio kept from just before speech onset. */
  preRollMs?: number;
}

/**
 * Streaming speech gate for realtime sessions. Feed it continuous 16 kHz mono
 * PCM16; it returns only the frames around speech (pre-roll, speech, and a
 * short trailing silence) and drops idle or steady background audio instead of
 * streaming it to the model. An adaptive noise floor raises the threshold when
 * music or a video is playing nearby, so constant sound stays gated.
 */
export class LiveAudioGate {
  private readonly sampleRate: number;
  private readonly frameBytes: number;
  private readonly preRollFrames: number;
  private readonly openFrames: number;
  private readonly warmupFrames: number;
  private readonly closeSilenceFrames: number;
  private readonly threshold: number;
  private readonly recentRms: number[] = [];
  private preRoll: Buffer[] = [];
  private remainder: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private gateOpen = false;
  private loudRun = 0;
  private silentFrames = 0;
  private noiseFloor = 0;
  private effectiveThreshold = 650;
  private totalFrames = 0;

  constructor(opts: LiveAudioGateOptions = {}) {
    this.sampleRate = opts.sampleRate ?? 16000;
    const frameMs = opts.frameMs ?? 20;
    this.frameBytes = Math.round((this.sampleRate * frameMs) / 1000) * 2;
    const frameMsActual = (this.frameBytes / 2 / this.sampleRate) * 1000;
    this.preRollFrames = Math.max(1, Math.ceil((opts.preRollMs ?? 300) / frameMsActual));
    this.openFrames = Math.max(1, opts.openFrames ?? 2);
    this.closeSilenceFrames = Math.max(1, Math.ceil((opts.closeSilenceMs ?? 500) / frameMsActual));
    // ~200 ms of audio to estimate the idle noise floor before opening.
    this.warmupFrames = Math.max(1, Math.ceil(200 / frameMsActual));
    // -45 dBFS (RMS ~185 on int16) like Freefall's EnergyVAD, so quiet speech
    // still reaches the model; the adaptive noise floor raises it when needed.
    this.threshold = opts.speechThreshold ?? 185;
  }

  /** True while speech is being forwarded. */
  get speaking(): boolean {
    return this.gateOpen;
  }

  push(chunk: Buffer): Buffer {
    if (!chunk.length) return Buffer.alloc(0);
    const data = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;
    const out: Buffer[] = [];
    let offset = 0;
    while (offset + this.frameBytes <= data.length) {
      const frame = Buffer.from(data.subarray(offset, offset + this.frameBytes));
      offset += this.frameBytes;
      this.totalFrames += 1;
      const rms = rms16le(frame);
      if (!this.gateOpen) {
        this.recentRms.push(rms);
        if (this.recentRms.length > 50) this.recentRms.shift();
        if (this.recentRms.length >= 5) {
          const sorted = [...this.recentRms].sort((a, b) => a - b);
          this.noiseFloor = sorted[Math.floor(sorted.length * 0.2)];
        }
        this.effectiveThreshold = Math.max(this.threshold, this.noiseFloor * 2.0);
        const loud = rms >= this.effectiveThreshold;
        this.loudRun = loud ? this.loudRun + 1 : 0;
        this.preRoll.push(frame);
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
        // Do not open while the noise floor is still being measured; the
        // pre-roll keeps any speech from that window.
        if (this.totalFrames >= this.warmupFrames && this.loudRun >= this.openFrames) {
          this.gateOpen = true;
          this.silentFrames = 0;
          for (const buffered of this.preRoll) out.push(buffered);
          this.preRoll = [];
        }
      } else {
        out.push(frame);
        if (rms >= this.effectiveThreshold) this.silentFrames = 0;
        else this.silentFrames += 1;
        if (this.silentFrames >= this.closeSilenceFrames) {
          this.gateOpen = false;
          this.loudRun = 0;
          this.silentFrames = 0;
          // Reset the rolling window so the first idle frames after speech
          // adapt the noise floor again.
          this.recentRms.length = 0;
        }
      }
    }
    this.remainder = Buffer.from(data.subarray(offset));
    return out.length ? Buffer.concat(out) : Buffer.alloc(0);
  }
}
