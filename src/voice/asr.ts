/**
 * Speech-to-text through NVIDIA NIM Nemotron 3 Nano Omni.
 *
 * The hosted NIM endpoint accepts audio as a base64 WAV data URL in an
 * `audio_url` content part. No extra ASR provider is required: the same NIM
 * key used for the actor also transcribes spoken commands.
 */
import { VoiceError, abortError } from "./recorder";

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

export class NimTranscriber {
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
