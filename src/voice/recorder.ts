/**
 * Microphone capture + voice activity detection using ffmpeg (PulseAudio /
 * PipeWire) and pure TypeScript PCM analysis. No native modules, no Python.
 */
import { spawn } from "node:child_process";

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
  private speaking = false;
  private loudRun = 0;
  private silentSamples = 0;
  private totalSamples = 0;
  private stopped = false;
  private stopReason?: "silence" | "max-duration" | "no-speech";
  private speechStarted = false;

  constructor(opts: VoiceActivityOptions = {}) {
    this.sampleRate = opts.sampleRate ?? 16000;
    const frameMs = opts.frameMs ?? 30;
    this.frameSamples = Math.round((this.sampleRate * frameMs) / 1000);
    this.frameBytes = this.frameSamples * 2;
    this.threshold = opts.speechThreshold ?? 500;
    this.loudNeeded = Math.max(1, opts.speechFramesNeeded ?? 2);
    this.silenceSamplesLimit = Math.round(((opts.silenceMs ?? 900) * this.sampleRate) / 1000);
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
    const loud = rms16le(frame) >= this.threshold;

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
      if (loud) this.silentSamples = 0;
      else this.silentSamples += this.frameSamples;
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

  /** Collected utterance PCM (empty until speech starts). */
  pcm(): Buffer {
    if (!this.speaking) return Buffer.alloc(0);
    return Buffer.concat(this.collected);
  }
}

export interface VoiceRecorderOptions extends VoiceActivityOptions {
  /** PulseAudio source name; "default" follows the system default microphone. */
  input?: string;
  /** ffmpeg input format: pulse (default) or alsa. */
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
    const input = o.input ?? process.env.OPENDIVE_AUDIO_INPUT ?? "default";
    const inputFormat = o.inputFormat ?? process.env.OPENDIVE_AUDIO_FORMAT ?? "pulse";
    const binary = o.ffmpegBinary ?? process.env.OPENDIVE_FFMPEG ?? "ffmpeg";
    const maxMs = o.maxMs ?? 15000;
    const startTimeoutMs = o.startTimeoutMs ?? 8000;
    const wallTimeoutMs = startTimeoutMs + maxMs + 6000;

    if (opts.signal?.aborted) return Promise.reject(abortError(opts.signal.reason));

    return new Promise<Buffer>((resolve, reject) => {
      const collector = new VoiceActivityCollector({ ...o, sampleRate });
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        inputFormat,
        "-i",
        input,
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
        child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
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
            fail(new VoiceError("I did not hear any speech. Tap the mic and try again.", "no-speech"));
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
