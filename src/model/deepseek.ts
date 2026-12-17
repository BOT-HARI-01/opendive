/**
 * DeepSeek actor: one screenshot in, one validated `Action` out.
 *
 * Talks to any OpenAI-compatible chat-completions endpoint (DeepSeek, a local
 * mock server, ...), streams the response, and parses the first
 * `computer_action` tool call. Retries are handled here so the underlying
 * client stays at `maxRetries: 0`.
 */

import OpenAI from "openai";

import { ACTION_TOOL, ACTION_TOOL_NAME, validateAction } from "./schema";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompts";
import {
  MAX_ACTIONS_PER_TURN,
  type Action,
  type Actor,
  type ActorDecision,
  type ActorRequest,
  type Frame,
  type GatewayConfig,
} from "../types";

/** Defaults; every value can be overridden through `GatewayConfig`/env. */
export const DEFAULT_BASE_URL = "https://api.deepseek.com";
export const DEFAULT_MODEL = "deepseek-flash";
export const DEFAULT_MAX_TOKENS = 512;
export const DEFAULT_TEMPERATURE = 0.1;
export const DEFAULT_TIMEOUT_MS = 45_000;
export const DEFAULT_MAX_RETRIES = 2;

/** Bounded exponential backoff for retryable gateway failures. */
export const BACKOFF_BASE_MS = 400;
export const BACKOFF_MAX_MS = 5_000;

/** How much of a malformed tool payload we echo back in errors. */
const ARGS_PREVIEW_LIMIT = 200;

/**
 * Appended to the shared system prompt. Nemotron 3 Nano Omni and Nemotron 3.5
 * Super VL on NVIDIA NIM sometimes emit 0..1 fractions; this hint plus the
 * normalizer below protect against mis-scaled clicks.
 */
export const COORDINATE_FORMAT_HINT = [
  "Coordinate format: always output integers from 0 to 1000, for example x=231, y=126.",
  "Never output fractions between 0 and 1: the screenshot center is x=500, y=500, not 0.5, 0.5.",
  "For scroll, include the pointer anchor x and y plus dx, dy wheel ticks.",
  "For annotate, include x and y (and optional text and color).",
  "Always include the action field in every computer_action call.",
  "The Opendive control bar is hidden while you work, so never target the top-center edge unless an app control is visibly there. If your previous click did not change the screen, do not repeat the same click; choose a different target or finish.",
].join(" ");

function scalePair(a: unknown, b: unknown): [unknown, unknown] {
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) {
    return [a, b];
  }
  const inUnit = a >= 0 && a <= 1 && b >= 0 && b <= 1;
  if (!inUnit) return [a, b];
  const fractional = !Number.isInteger(a) || !Number.isInteger(b);
  const bothOne = a === 1 && b === 1;
  // Scale only when the pair clearly looks like 0..1 fractions. Integer 0..1000
  // targets such as x=0, y=1 stay untouched.
  if (fractional || bothOne) return [Math.round(a * 1000), Math.round(b * 1000)];
  return [a, b];
}

/**
 * Normalize a model action whose coordinate pairs are 0..1 fractions into the
 * 0..1000 space used by the schema. Exported for tests.
 */
export function normalizeCoordinateFractions(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const copy: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  const scale = (ak: string, bk: string) => {
    if (copy[ak] === undefined && copy[bk] === undefined) return;
    const [a, b] = scalePair(copy[ak], copy[bk]);
    if (a !== copy[ak]) copy[ak] = a;
    if (b !== copy[bk]) copy[bk] = b;
  };
  scale("x", "y");
  scale("from_x", "from_y");
  scale("to_x", "to_y");
  return copy;
}

/**
 * Tolerate small schema variations seen from NIM models:
 * - Nemotron 3.5 Super VL sometimes omits `action` and sends only x/y (click).
 * - DeepSeek/Omni occasionally wrap the action in `type` instead of `action`.
 */
export function normalizeModelPayload(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const copy: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  if (copy.action === undefined && copy.type !== undefined) copy.action = copy.type;
  if (copy.action === undefined) {
    if (Array.isArray(copy.keys)) copy.action = "key";
    else if (typeof copy.target === "string") copy.action = "launch";
    else if (copy.from_x !== undefined || copy.to_x !== undefined) copy.action = "drag";
    else if (copy.x !== undefined || copy.y !== undefined) copy.action = "click";
    else if (typeof copy.text === "string") copy.action = "type";
  }
  return normalizeCoordinateFractions(copy);
}

/** An error raised by the model gateway, safe to log (never contains the key). */
export class GatewayError extends Error {
  readonly status?: number;
  readonly retryable: boolean;
  readonly code?: string;

  constructor(
    message: string,
    options: { status?: number; retryable?: boolean; code?: string } = {},
  ) {
    super(message);
    this.name = "GatewayError";
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.code = options.code;
  }
}

/** Node-style abort error so callers can treat abort and gateway errors alike. */
export function abortError(reason?: unknown): Error {
  const message = reason instanceof Error ? reason.message : "the request was aborted";
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "APIUserAbortError" || error.name === "TimeoutError")
  );
}

function shortMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

/** Statuses worth another attempt (429/5xx plus the gateway's own timeouts). */
function isRetryableStatus(status: number | undefined): boolean {
  if (status === undefined) return false;
  return status === 408 || status === 429 || status >= 500;
}

/** Turns an OpenAI SDK error into a `GatewayError` with a retry hint. */
function toGatewayError(error: unknown): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof OpenAI.APIError) {
    return new GatewayError(
      `gateway request failed (HTTP ${error.status ?? "?"}): ${shortMessage(error)}`,
      {
        status: error.status,
        retryable: isRetryableStatus(error.status),
        code: (error as { code?: string }).code ?? error.name,
      },
    );
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new GatewayError(`gateway connection error: ${shortMessage(error)}`, {
      retryable: true,
      code: error.name,
    });
  }
  if (error instanceof OpenAI.APIUserAbortError) {
    return new GatewayError("gateway request aborted", { retryable: false, code: error.name });
  }
  return new GatewayError(`gateway request failed: ${shortMessage(error)}`, {
    retryable: false,
    code: error instanceof Error ? error.name : undefined,
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal.reason);
}

/**
 * DeepSeek chat/flash models can spend a turn emitting hidden reasoning
 * tokens before the tool call. Thinking is useful for hard problems but slows
 * the desktop control loop, so it is explicitly disabled for DeepSeek chat
 * models (reasoning-specific models such as r1/reasoner are left alone).
 */
export function deepSeekDisableThinking(baseURL: string | undefined, model: string): boolean {
  const lower = String(model || "").toLowerCase();
  if (/reasoner|\br1\b|reasoning/.test(lower)) return false;
  if (lower.includes("deepseek")) return true;
  try {
    const host = new URL(baseURL || DEFAULT_BASE_URL).hostname.toLowerCase();
    return host === "deepseek.com" || host.endsWith(".deepseek.com");
  } catch {
    return false;
  }
}

/** Abortable sleep used between retries. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal.reason));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal?.reason));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One streamed tool-call fragment accumulator. */
interface ToolCallBuffer {
  name: string;
  args: string;
}

export class DeepSeekActor implements Actor {
  readonly name: string;

  private readonly client: OpenAI;
  private readonly model: string;
  private readonly maxTokens: number;
  private readonly temperature: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly extraBody: Record<string, unknown>;
  private readonly prepareFrame?: (frame: Frame) => Frame | Promise<Frame>;
  private readonly imageDetail: "low" | "high" | "auto";
  private readonly disableThinking: boolean;

  constructor(config: GatewayConfig) {
    const baseURL = config.baseURL || process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL;
    this.model = config.model || process.env.OPENDIVE_MODEL || DEFAULT_MODEL;
    this.name = this.model;
    this.maxTokens = config.maxTokens ?? DEFAULT_MAX_TOKENS;
    this.temperature = config.temperature ?? DEFAULT_TEMPERATURE;
    this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryBaseMs = config.retryBaseMs ?? BACKOFF_BASE_MS;
    this.extraBody = config.extraBody ?? {};
    this.prepareFrame = config.prepareFrame;
    this.imageDetail = config.imageDetail ?? "low";
    this.disableThinking = config.disableThinking ?? deepSeekDisableThinking(baseURL, this.model);
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL,
      timeout: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRetries: 0,
    });
  }

  async decide(req: ActorRequest): Promise<ActorDecision> {
    throwIfAborted(req.signal);
    const startedAt = performance.now();

    let attempt = 0;
    for (;;) {
      try {
        return await this.streamOnce(req, startedAt);
      } catch (error) {
        // An aborted request is never retried, whatever the failure looked like.
        if (isAbortError(error) || req.signal?.aborted) throw abortError(req.signal?.reason);

        const gatewayError = toGatewayError(error);
        if (!gatewayError.retryable || attempt >= this.maxRetries) throw gatewayError;

        const backoff = Math.min(this.retryBaseMs * 2 ** attempt, BACKOFF_MAX_MS);
        attempt += 1;
        if (req.signal?.aborted) throw abortError(req.signal.reason);
        await sleep(backoff, req.signal);
      }
    }
  }

  /** Single attempt: stream the completion, then parse every validated tool call. */
  private async streamOnce(req: ActorRequest, startedAt: number): Promise<ActorDecision> {
    const requestOptions: OpenAI.RequestOptions = { signal: req.signal ?? undefined };
    const frame = this.prepareFrame ? await this.prepareFrame(req.frame) : req.frame;
    const stream = await this.client.chat.completions.create(this.buildBody(req, frame), requestOptions);

    let ttftMs: number | undefined;
    let text = "";
    const calls = new Map<number, ToolCallBuffer>();

    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;

      if (ttftMs === undefined) {
        const hasText = typeof delta.content === "string" && delta.content.length > 0;
        const hasToolCall = Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0;
        const hasReasoning =
          typeof (delta as { reasoning_content?: unknown }).reasoning_content === "string" &&
          ((delta as { reasoning_content?: string }).reasoning_content?.length ?? 0) > 0;
        if (hasText || hasToolCall || hasReasoning) ttftMs = performance.now() - startedAt;
      }

      if (typeof delta.content === "string") text += delta.content;

      for (const fragment of delta.tool_calls ?? []) {
        const index = fragment.index ?? 0;
        let buffer = calls.get(index);
        if (!buffer) {
          buffer = { name: "", args: "" };
          calls.set(index, buffer);
        }
        if (fragment.function?.name) buffer.name += fragment.function.name;
        if (fragment.function?.arguments) buffer.args += fragment.function.arguments;
      }
    }

    const totalMs = performance.now() - startedAt;
    const actions = this.parseActions(calls, text);
    const trimmed = text.trim();

    return {
      action: actions[0],
      actions,
      rawText: trimmed.length > 0 ? trimmed : undefined,
      ttftMs: ttftMs ?? totalMs,
      totalMs,
      model: this.model,
    };
  }

  private buildBody(req: ActorRequest, frame: Frame): OpenAI.ChatCompletionCreateParamsStreaming {
    const image = frame.jpeg.toString("base64");
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: "system", content: `${SYSTEM_PROMPT}\n\n${COORDINATE_FORMAT_HINT}` },
      {
        role: "user",
        content: [
          { type: "text", text: buildUserPrompt({ ...req, frame }) },
          {
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${image}`,
              ...(this.imageDetail ? { detail: this.imageDetail } : {}),
            },
          },
        ],
      },
    ];
    const body: Record<string, unknown> = {
      ...this.extraBody,
      model: this.model,
      messages,
      tools: [ACTION_TOOL],
      tool_choice: "auto",
      stream: true,
      temperature: this.temperature,
      max_tokens: this.maxTokens,
    };
    if (this.disableThinking && body.thinking === undefined) {
      body.thinking = { type: "disabled" };
    }
    return body as unknown as OpenAI.ChatCompletionCreateParamsStreaming;
  }

  /** Resolves up to MAX_ACTIONS_PER_TURN `computer_action` calls into validated actions. */
  private parseActions(calls: Map<number, ToolCallBuffer>, text: string): Action[] {
    const actions: Action[] = [];
    const ordered = [...calls.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, buffer] of ordered) {
      if (actions.length >= MAX_ACTIONS_PER_TURN) break;
      if (buffer.name && buffer.name !== ACTION_TOOL_NAME) continue;
      if (buffer.args.length === 0) continue;
      try {
        actions.push(this.parseArguments(buffer.args));
      } catch (error) {
        if (actions.length === 0) throw error;
        // Keep the already validated prefix and stop at the malformed call.
        break;
      }
    }
    if (actions.length > 0) return actions;

    // Some models answer with plain JSON instead of a tool call.
    const fallback = text.trim();
    if (fallback.length > 0) {
      const start = fallback.indexOf("{");
      const end = fallback.lastIndexOf("}");
      if (start >= 0 && end > start) {
        return [this.parseArguments(fallback.slice(start, end + 1))];
      }
    }

    throw new GatewayError("actor returned no usable computer_action tool call", {
      code: "no_tool_call",
    });
  }

  private parseArguments(args: string): Action {
    let payload: unknown;
    try {
      payload = JSON.parse(args);
    } catch {
      throw new GatewayError(
        `tool arguments were not valid JSON: ${args.slice(0, ARGS_PREVIEW_LIMIT)}`,
        { code: "invalid_json" },
      );
    }
    try {
      return validateAction(normalizeModelPayload(payload));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GatewayError(`tool arguments failed validation: ${reason}`, {
        code: "invalid_action",
      });
    }
  }
}