/**
 * Speech-to-text through NVIDIA NIM Nemotron 3 Nano Omni.
 *
 * The hosted NIM endpoint accepts audio as a base64 WAV data URL in an
 * `audio_url` content part. No extra ASR provider is required: the same NIM
 * key used for the actor also transcribes spoken commands.
 */
import { GigaAM } from "./gigaam";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { VoiceError, abortError } from "./recorder";
import { minimalChildEnv } from "../core/scrub";

export const DEFAULT_ASR_MODEL = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";
export const DEFAULT_NIM_BASE_URL = "https://integrate.api.nvidia.com/v1";

export const TRANSCRIBE_PROMPT = [
  "You are the speech input for Opendive, a Linux desktop-control agent.",
  "Transcribe the user's spoken command verbatim, in English.",
  "Return only the command text with no quotes, labels, or explanation.",
  "Do not answer the command or perform it. Do not add punctuation that was not spoken unless needed for clarity.",
  "If the audio contains no intelligible speech (only noise, silence, or far-away chatter), return exactly EMPTY.",
].join(" ");

export interface TranscriberOptions {
  apiKey: string;
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
}

export interface TranscriptionResult {
  text: string;
  latencyMs: number;
  model: string;
}

export interface SpeechTranscriber {
  transcribe(wav: Buffer, opts?: { signal?: AbortSignal; prompt?: string }): Promise<TranscriptionResult>;
}

/** Normalize raw ASR output into a voice command or an empty string. */
export function cleanTranscript(raw: string): string {
  let text = String(raw || "").trim();
  // Strip code fences or surrounding quotes some models add.
  text = text.replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/i, "").trim();
  text = text.replace(/^(?:transcript|command|user)\s*:\s*/i, "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    text = text.slice(1, -1).trim();
  }
  // Push-to-talk already establishes that the user is addressing Opendive.
  // Strip an optional wake prefix when the model keeps it.
  text = text.replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "").trim();
  if (!text || /^empty[.!]?$/i.test(text) || /^\[(?:empty|silence|no speech)\]/i.test(text)) return "";
  return text;
}

export class NimTranscriber implements SpeechTranscriber {
  readonly model: string;
  private readonly baseURL: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(opts: TranscriberOptions) {
    if (!opts.apiKey) {
      throw new VoiceError("NVIDIA_API_KEY is required for voice transcription through NIM", "missing_key");
    }
    this.apiKey = opts.apiKey;
    this.baseURL = (opts.baseURL || process.env.NVIDIA_BASE_URL || DEFAULT_NIM_BASE_URL).replace(/\/$/, "");
    this.model = opts.model || process.env.OPENDIVE_VOICE_ASR_MODEL || DEFAULT_ASR_MODEL;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async transcribe(wav: Buffer, opts: { signal?: AbortSignal; prompt?: string } = {}): Promise<TranscriptionResult> {
    if (opts.signal?.aborted) throw abortError(opts.signal.reason);
    const started = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const response = await fetch(`${this.baseURL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          messages: [
            {
              role: "user",
              content: [
                { type: "audio_url", audio_url: { url: `data:audio/wav;base64,${wav.toString("base64")}` } },
                { type: "text", text: opts.prompt || TRANSCRIBE_PROMPT },
              ],
            },
          ],
          max_tokens: 128,
          temperature: 0.1,
          stream: false,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });

      const raw = await response.text();
      if (!response.ok) {
        let detail = raw.slice(0, 240);
        try {
          const parsed = JSON.parse(raw);
          detail = String(parsed?.error?.message || parsed?.detail || parsed?.title || detail).slice(0, 240);
        } catch {
          /* keep raw snippet */
        }
        throw new VoiceError(`transcription failed (HTTP ${response.status}): ${detail}`, "http_error");
      }

      let payload: any;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new VoiceError("transcription returned invalid JSON", "bad_response");
      }
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new VoiceError("transcription response had no text", "bad_response");
      }
      return { text: cleanTranscript(content), latencyMs: Date.now() - started, model: this.model };
    } catch (err) {
      if (err instanceof VoiceError) throw err;
      if (opts.signal?.aborted) throw abortError(opts.signal.reason);
      if (timedOut) throw new VoiceError(`transcription timed out after ${this.timeoutMs} ms`, "timeout");
      const message = err instanceof Error ? err.message : String(err);
      throw new VoiceError(`transcription request failed: ${message.slice(0, 240)}`, "network");
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
}

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

/**
 * DeepSeek batch speech-to-text. Measured at about 1.0-1.2 s for a 2.7 s clip,
 * faster than NIM Omni transcription, and billed per second of audio.
 */
export class DeepSeekTranscriber implements SpeechTranscriber {
  readonly model = "deepseek-asr";
  private readonly apiKey: string;
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(opts: TranscriberOptions) {
    if (!opts.apiKey) {
      throw new VoiceError("DEEPSEEK_API_KEY is required for DeepSeek speech-to-text", "missing_key");
    }
    this.apiKey = opts.apiKey;
    const base = (opts.baseURL || process.env.DEEPSEEK_BASE_URL || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, "");
    this.url = base.endsWith("/v1") ? `${base}/tools/asr` : `${base}/v1/tools/asr`;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async transcribe(wav: Buffer, opts: { signal?: AbortSignal } = {}): Promise<TranscriptionResult> {
    if (opts.signal?.aborted) throw abortError(opts.signal.reason);
    const started = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "voice.wav");
      const response = await fetch(this.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: controller.signal,
      });
      const raw = await response.text();
      if (!response.ok) {
        let detail = raw.slice(0, 240);
        try {
          const parsed = JSON.parse(raw);
          detail = String(parsed?.error?.message || parsed?.detail || parsed?.title || detail).slice(0, 240);
        } catch {
          /* keep raw */
        }
        throw new VoiceError(`transcription failed (HTTP ${response.status}): ${detail}`, "http_error");
      }
      let payload: any;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new VoiceError("transcription returned invalid JSON", "bad_response");
      }
      if (typeof payload?.text !== "string") {
        throw new VoiceError("transcription response had no text", "bad_response");
      }
      return { text: cleanTranscript(payload.text), latencyMs: Date.now() - started, model: this.model };
    } catch (err) {
      if (err instanceof VoiceError) throw err;
      if (opts.signal?.aborted) throw abortError(opts.signal.reason);
      if (timedOut) throw new VoiceError(`transcription timed out after ${this.timeoutMs} ms`, "timeout");
      const message = err instanceof Error ? err.message : String(err);
      throw new VoiceError(`transcription request failed: ${message.slice(0, 240)}`, "network");
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
}

export interface WhisperTranscriberOptions extends TranscriberOptions {
  serverBin?: string;
  modelPath?: string;
  port?: number;
  threads?: number;
  /** Test seam: override child_process.spawn. */
  spawnProcess?: typeof spawn;
}

/**
 * Local whisper.cpp server client. The server keeps the model resident, so a
 * short command is transcribed in roughly 0.3-0.5 s with no network round trip.
 * The server is started on demand on loopback only and reused by later calls.
 */
export class WhisperTranscriber implements SpeechTranscriber {
  readonly model: string;
  private readonly serverBin: string;
  private readonly modelPath: string;
  private readonly baseURL: string;
  private readonly threads: number;
  private readonly spawnProcess: typeof spawn;
  private startPromise: Promise<void> | null = null;

  constructor(opts: WhisperTranscriberOptions) {
    const bin = (opts.serverBin || process.env.OPENDIVE_WHISPER_SERVER || "").trim();
    const modelPath = (opts.modelPath || process.env.OPENDIVE_WHISPER_MODEL || "").trim();
    if (!bin || !modelPath) {
      throw new VoiceError("Local Whisper is not installed (whisper-server and model missing)", "missing_key");
    }
    this.serverBin = bin;
    this.spawnProcess = opts.spawnProcess ?? spawn;
    this.modelPath = modelPath;
    const port = opts.port ?? Number(process.env.OPENDIVE_WHISPER_PORT || 8178);
    this.baseURL = `http://127.0.0.1:${port}`;
    this.threads = opts.threads ?? Math.min(12, Math.max(2, os.cpus().length));
    this.model = `whisper-${path.basename(modelPath).replace(/^ggml-/, "").replace(/\.bin$/, "")}`;
  }

  private async healthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseURL}/health`, { signal: AbortSignal.timeout(400) });
      if (!res.ok) return false;
      const json: any = await res.json().catch(() => null);
      return !json || json.status === "ok" || json.status === "no_state" || res.ok;
    } catch {
      return false;
    }
  }

  private async ensureServer(): Promise<void> {
    if (await this.healthy()) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      try {
        const child = this.spawnProcess(
          this.serverBin,
          ["-m", this.modelPath, "--host", "127.0.0.1", "--port", this.baseURL.split(":").pop()!, "-t", String(this.threads)],
          { stdio: "ignore", detached: true, windowsHide: true, env: minimalChildEnv() },
        );
        child.once("error", () => {
          /* surfaced by the health timeout below */
        });
        child.unref();
      } catch {
        /* health loop reports the failure */
      }
      for (let i = 0; i < 120; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        if (await this.healthy()) return;
      }
      throw new VoiceError("whisper-server did not become ready on loopback", "server");
    })().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async transcribe(wav: Buffer, opts: { signal?: AbortSignal } = {}): Promise<TranscriptionResult> {
    if (opts.signal?.aborted) throw abortError(opts.signal.reason);
    const started = Date.now();
    try {
      await this.ensureServer();
      if (opts.signal?.aborted) throw abortError(opts.signal.reason);
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "command.wav");
      form.append("response_format", "json");
      form.append("temperature", "0");
      form.append("language", "en");
      form.append("translate", "false");
      const res = await fetch(`${this.baseURL}/inference`, {
        method: "POST",
        body: form,
        signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      });
      const raw = await res.text();
      if (!res.ok) throw new VoiceError(`local transcription failed (HTTP ${res.status})`, "http_error");
      let payload: any;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new VoiceError("local transcription returned invalid JSON", "bad_response");
      }
      if (typeof payload?.text !== "string") throw new VoiceError("local transcription response had no text", "bad_response");
      return { text: cleanTranscript(payload.text), latencyMs: Date.now() - started, model: this.model };
    } catch (err) {
      if (err instanceof VoiceError) throw err;
      if (opts.signal?.aborted) throw abortError(opts.signal.reason);
      const message = err instanceof Error ? err.message : String(err);
      throw new VoiceError(`local transcription failed: ${message.slice(0, 200)}`, "network");
    }
  }
}

export interface CreateTranscriberOptions {
  /** auto | whisper | gigaam | deepseek | nim. */
  provider?: string;
  deepseekApiKey?: string;
  deepseekBaseURL?: string;
  nvidiaApiKey?: string;
  nvidiaBaseURL?: string;
  nvidiaModel?: string;
  whisperServerBin?: string;
  whisperModel?: string;
  whisperPort?: number;
}

// Both the speculative pause and final path share one serialized local decoder.
let gigaam: { dir: string; backend: GigaAM } | undefined;

/** Select the requested ASR, keeping auto-selection unchanged. */
export function createTranscriber(opts: CreateTranscriberOptions): SpeechTranscriber {
  const pref = String(opts.provider || "auto").toLowerCase();
  if (pref === "gigaam") {
    const dir = process.env.OPENDIVE_GIGAAM_DIR?.trim();
    if (!dir) throw new VoiceError("Set OPENDIVE_GIGAAM_DIR for GigaAM v4", "config");
    if (gigaam?.dir !== dir) gigaam = { dir, backend: new GigaAM(dir) };
    return gigaam.backend;
  }
  const ds = (opts.deepseekApiKey || "").trim();
  const nv = (opts.nvidiaApiKey || "").trim();
  const whisperBin = (opts.whisperServerBin || "").trim();
  const whisperModel = (opts.whisperModel || "").trim();
  if (pref === "whisper" || pref === "local") {
    return new WhisperTranscriber({ apiKey: "", serverBin: whisperBin, modelPath: whisperModel, port: opts.whisperPort });
  }
  if (pref === "auto" && whisperBin && whisperModel) {
    return new WhisperTranscriber({ apiKey: "", serverBin: whisperBin, modelPath: whisperModel, port: opts.whisperPort });
  }
  if (pref === "deepseek" || (pref !== "nim" && ds.length > 0)) {
    if (!ds) throw new VoiceError("DEEPSEEK_API_KEY is required for DeepSeek speech-to-text", "missing_key");
    return new DeepSeekTranscriber({ apiKey: ds, baseURL: opts.deepseekBaseURL });
  }
  if (!nv) {
    throw new VoiceError("Voice input needs local Whisper, DEEPSEEK_API_KEY, or NVIDIA_API_KEY for speech-to-text", "missing_key");
  }
  return new NimTranscriber({ apiKey: nv, baseURL: opts.nvidiaBaseURL, model: opts.nvidiaModel });
}
