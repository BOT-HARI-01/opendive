/**
 * Typed decider layer: a small Question API with a fast offline heuristic
 * default and optional structured-LLM or Jev (TypeSafe System One / OpenRouter
 * Decisions) backends. Never on the audio hot path; questions are only asked
 * for ambiguous mutating actions and non-trivial verification judgments.
 */
import { SEMANTIC_RISK_WORD_RE } from "./policy";

export type DeciderQuestionKind = "predicate" | "choice";

export interface DeciderQuestion {
  /** Stable question name, e.g. "risk", "completion", "addressing". */
  name: string;
  kind: DeciderQuestionKind;
  instructions: string;
  /** Allowed answers for choice questions. */
  options?: string[];
  /** Structured facts the decider can use (diff, labels, controls...). */
  facts?: Record<string, unknown>;
  /** Optional free-form input such as a transcript or label. */
  input?: string;
}

export interface DeciderAnswer {
  answer: boolean | string;
  confidence: number;
  backend: string;
  latencyMs: number;
  error?: string;
}

export interface Decider {
  readonly name: string;
  readonly backend: string;
  answer(question: DeciderQuestion, signal?: AbortSignal): Promise<DeciderAnswer>;
}

const RISK_LABEL_RE = new RegExp(SEMANTIC_RISK_WORD_RE.source, "i");
const GENERIC_COMMIT_RE = /\b(ok|okay|continue|apply|confirm|yes|done|next|go|proceed|submit|save|accept|agree)\b/i;
const ERROR_WORD_RE = /\b(failed|error|could not|couldn't|did not|didn't|unable|cannot|can't|not found|nothing changed|denied|blocked)\b/i;

function fold(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function clampConfidence(value: unknown, fallback = 0.5): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function localRisk(question: DeciderQuestion): { answer: boolean; confidence: number } {
  const facts = question.facts ?? {};
  if (typeof facts.risky === "boolean") return { answer: facts.risky, confidence: 0.85 };
  const label = fold(facts.label ?? facts.ocrLabel ?? facts.target ?? question.input);
  if (label && RISK_LABEL_RE.test(label)) return { answer: true, confidence: 0.85 };
  const typedRecently = facts.typedRecently === true;
  if (typedRecently && label && GENERIC_COMMIT_RE.test(label)) return { answer: true, confidence: 0.7 };
  if (facts.actionType === "key" && facts.dangerousChord === true) return { answer: true, confidence: 0.9 };
  return { answer: false, confidence: 0.6 };
}

function localCompletion(question: DeciderQuestion): { answer: boolean; confidence: number } {
  const facts = question.facts ?? {};
  if (facts.actionFailed === true) return { answer: false, confidence: 0.85 };
  const changed = facts.changed === true;
  const added = Number(facts.controlsAdded ?? facts.added ?? 0) > 0;
  const removed = Number(facts.controlsRemoved ?? facts.removed ?? 0) > 0;
  const evidence = changed || added || removed;
  const checked = facts.checkedSinceAction === true || facts.checked === true;
  if (evidence) return { answer: true, confidence: changed ? 0.85 : 0.65 };
  if (!checked) return { answer: false, confidence: 0.55 };
  // With a check called and no visible change, control names can still answer
  // a question like "is the Send button visible?". Local rules stay simple.
  return { answer: false, confidence: 0.65 };
}

function localAddressing(question: DeciderQuestion): { answer: boolean; confidence: number } {
  const facts = question.facts ?? {};
  if (typeof facts.addressed === "boolean") return { answer: facts.addressed, confidence: 0.8 };
  if (typeof facts.directlyAddressed === "boolean") return { answer: facts.directlyAddressed, confidence: 0.8 };
  const transcript = fold(facts.transcript ?? facts.text ?? question.input);
  if (!transcript) return { answer: false, confidence: 0.5 };
  const wake = fold(facts.wakeWord ?? "opendive");
  const agentName = fold(facts.agentName ?? "");
  const hasWake = Boolean(wake && transcript.includes(wake));
  const hasName = Boolean(agentName && transcript.includes(agentName));
  const background = facts.background === true || facts.speaker === "tv" || facts.speaker === "music";
  if (background) return { answer: false, confidence: 0.8 };
  if (hasWake || hasName) return { answer: true, confidence: 0.75 };
  // Short direct commands without a wake word are still for the agent unless
  // the transcript looks like an error/question about another speaker.
  if (transcript.length <= 80 && !ERROR_WORD_RE.test(transcript)) {
    return { answer: facts.requiresWakeWord === true ? false : true, confidence: 0.55 };
  }
  return { answer: false, confidence: 0.5 };
}

/** Offline heuristic decider: no network, sub-millisecond. */
export class LocalHeuristicDecider implements Decider {
  readonly name = "local-heuristic";
  readonly backend = "local";

  async answer(question: DeciderQuestion, signal?: AbortSignal): Promise<DeciderAnswer> {
    const started = Date.now();
    if (signal?.aborted) throw new Error("decider aborted");
    const name = fold(question.name);
    let result: { answer: boolean | string; confidence: number };
    if (name.includes("risk") || name.includes("safety")) {
      result = localRisk(question);
    } else if (name.includes("done") || name.includes("verif") || name.includes("complet") || name.includes("success")) {
      const r = localCompletion(question);
      result = question.kind === "choice" ? { answer: r.answer ? "yes" : "no", confidence: r.confidence } : r;
    } else if (name.includes("address")) {
      const r = localAddressing(question);
      result = question.kind === "choice" ? { answer: r.answer ? "yes" : "no", confidence: r.confidence } : r;
    } else if (question.kind === "choice") {
      const facts = question.facts ?? {};
      const options = question.options ?? [];
      const wanted = typeof facts.choice === "string" ? facts.choice : typeof facts.answer === "string" ? facts.answer : "";
      if (wanted && options.includes(wanted)) result = { answer: wanted, confidence: 0.7 };
      else if (options.length) result = { answer: options[0], confidence: 0.2 };
      else result = { answer: "", confidence: 0.2 };
    } else if (typeof question.facts?.answer === "boolean") {
      result = { answer: question.facts.answer as boolean, confidence: 0.7 };
    } else {
      result = { answer: false, confidence: 0.3 };
    }
    return {
      answer: result.answer,
      confidence: clampConfidence(result.confidence),
      backend: this.backend,
      latencyMs: Date.now() - started,
    };
  }
}

function extractStrictJson(content: unknown): Record<string, unknown> | null {
  if (typeof content !== "string") return null;
  const text = content.trim();
  // Strict JSON only: no prose, no markdown fences.
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseAnswerPayload(
  payload: Record<string, unknown>,
  question: DeciderQuestion,
): { answer: boolean | string; confidence: number } {
  const raw = payload.answer;
  let answer: boolean | string;
  if (question.kind === "predicate") {
    answer = typeof raw === "boolean" ? raw : null as unknown as boolean;
    if (typeof raw !== "boolean") throw new Error("decider answer must be boolean");
  } else {
    if (typeof raw !== "string" || !raw.trim()) throw new Error("decider answer must be a string");
    answer = raw.trim();
    if (question.options?.length && !question.options.includes(answer)) {
      throw new Error("decider answer is not one of the offered options");
    }
  }
  return { answer, confidence: clampConfidence(payload.confidence, 0.7) };
}

type FetchLike = typeof fetch;

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  if (signal?.aborted) throw new Error("decider aborted");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let abortReject: ((err: Error) => void) | null = null;
  const abortRace = new Promise<never>((_, reject) => {
    abortReject = reject;
  });
  const onControllerAbort = () => {
    abortReject?.(new Error(timedOut ? "decider timeout" : signal?.aborted ? "decider aborted" : "decider aborted"));
  };
  controller.signal.addEventListener("abort", onControllerAbort, { once: true });
  try {
    return await Promise.race([
      fetchImpl(url, { ...init, signal: controller.signal }),
      abortRace,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    controller.signal.removeEventListener("abort", onControllerAbort);
  }
}

async function readJsonWithRace(res: Response, timeoutMs: number): Promise<unknown> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let timer: NodeJS.Timeout | null = null;
  try {
    const text = await Promise.race([
      res.text(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("decider response timeout")), Math.max(1, timeoutMs));
      }),
    ]);
    return JSON.parse(text);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function questionPrompt(question: DeciderQuestion): string {
  const facts = question.facts ? JSON.stringify(question.facts).slice(0, 2000) : "{}";
  return [
    `Question: ${question.instructions}`,
    `Kind: ${question.kind}`,
    question.options?.length ? `Options: ${question.options.join(", ")}` : "",
    question.input ? `Input: ${String(question.input).slice(0, 800)}` : "",
    `Facts: ${facts}`,
    'Reply with strict JSON only: {"answer": true|false|"option", "confidence": 0.0..1.0}',
  ]
    .filter(Boolean)
    .join("\n");
}

export interface StructuredLlmDeciderConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  fallback?: Decider;
}

/** Any OpenAI-compatible actor/gateway used as a strict-JSON decider. */
export class StructuredLlmDecider implements Decider {
  readonly name = "structured-llm";
  readonly backend = "structured";
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly fallback: Decider;

  constructor(private readonly cfg: StructuredLlmDeciderConfig) {
    this.timeoutMs = Math.max(50, cfg.timeoutMs ?? 1500);
    this.fetchImpl = cfg.fetchImpl ?? ((...args) => fetch(...args));
    this.fallback = cfg.fallback ?? new LocalHeuristicDecider();
  }

  async answer(question: DeciderQuestion, signal?: AbortSignal): Promise<DeciderAnswer> {
    const started = Date.now();
    try {
      if (!this.cfg.apiKey || !this.cfg.baseURL || !this.cfg.model) throw new Error("decider model not configured");
      const url = `${this.cfg.baseURL.replace(/\/+$/, "")}/chat/completions`;
      const res = await fetchWithTimeout(
        this.fetchImpl,
        url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: this.cfg.model,
            temperature: 0,
            max_tokens: 60,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: "You answer short classification questions. Output strict JSON only." },
              { role: "user", content: questionPrompt(question) },
            ],
          }),
        },
        this.timeoutMs,
        signal,
      );
      const data = (await readJsonWithRace(res, this.timeoutMs)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = data?.choices?.[0]?.message?.content;
      const payload = extractStrictJson(content);
      if (!payload) throw new Error("decider returned non-JSON content");
      const parsed = parseAnswerPayload(payload, question);
      return {
        answer: parsed.answer,
        confidence: parsed.confidence,
        backend: this.backend,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const fb = await this.fallback.answer(question, signal).catch(
        (): DeciderAnswer => ({ answer: question.kind === "predicate" ? false : question.options?.[0] ?? "", confidence: 0.2, backend: "local", latencyMs: 0 }),
      );
      return {
        ...fb,
        backend: `fallback:${fb.backend}`,
        latencyMs: Date.now() - started,
        error: message.slice(0, 160),
      };
    }
  }
}

export type JevMode = "systemone" | "openrouter";

export interface JevDeciderConfig {
  mode?: JevMode;
  apiKey: string;
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  fallback?: Decider;
}

export const TYPESAFE_DEFAULT_BASE_URL = "https://api.typesafe.ai/v1";
export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const JEV_OPENROUTER_MODEL = "typesafe/jev-1.14";

/**
 * Jev decider: TypeSafe System One API (`POST <base>/systemone`) or the
 * OpenRouter Decisions model when configured. Never calls the network unless
 * credentials are present; errors and timeouts fall back to local heuristics.
 */
export class JevDecider implements Decider {
  readonly name: string;
  readonly backend: string;
  private readonly mode: JevMode;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly fallback: Decider;

  constructor(private readonly cfg: JevDeciderConfig) {
    this.mode = cfg.mode ?? "systemone";
    this.name = this.mode === "openrouter" ? "openrouter-jev" : "jev";
    this.backend = this.name;
    this.timeoutMs = Math.max(50, cfg.timeoutMs ?? 1500);
    this.fetchImpl = cfg.fetchImpl ?? ((...args) => fetch(...args));
    this.fallback = cfg.fallback ?? new LocalHeuristicDecider();
  }

  private buildRequest(question: DeciderQuestion): { url: string; body: Record<string, unknown>; apiKey: string } {
    if (this.mode === "openrouter") {
      const base = (this.cfg.baseURL || OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, "");
      return {
        url: `${base}/chat/completions`,
        apiKey: this.cfg.apiKey,
        body: {
          model: this.cfg.model || JEV_OPENROUTER_MODEL,
          temperature: 0,
          max_tokens: 80,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "You answer short classification questions. Output strict JSON only." },
            { role: "user", content: questionPrompt(question) },
          ],
        },
      };
    }
    const base = (this.cfg.baseURL || TYPESAFE_DEFAULT_BASE_URL).replace(/\/+$/, "");
    return {
      url: `${base}/systemone`,
      apiKey: this.cfg.apiKey,
      body: {
        question: question.instructions,
        kind: question.kind,
        options: question.options ?? [],
        input: question.input ?? "",
        context: question.facts ?? {},
      },
    };
  }

  async answer(question: DeciderQuestion, signal?: AbortSignal): Promise<DeciderAnswer> {
    const started = Date.now();
    try {
      if (!this.cfg.apiKey) throw new Error("jev decider not configured");
      const req = this.buildRequest(question);
      const res = await fetchWithTimeout(
        this.fetchImpl,
        req.url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${req.apiKey}`,
          },
          body: JSON.stringify(req.body),
        },
        this.timeoutMs,
        signal,
      );
      const data = (await readJsonWithRace(res, this.timeoutMs)) as Record<string, unknown>;
      let payload: Record<string, unknown> | null = null;
      if (this.mode === "openrouter") {
        const choices = data?.choices as Array<{ message?: { content?: unknown } }> | undefined;
        payload = extractStrictJson(choices?.[0]?.message?.content);
      } else {
        if (typeof data?.output === "string") payload = extractStrictJson(data.output);
        if (!payload && typeof data?.answer === "boolean") payload = { answer: data.answer, confidence: data.confidence };
        if (!payload && typeof data?.answer === "string") payload = { answer: data.answer, confidence: data.confidence };
        if (!payload && typeof data?.decision === "boolean") payload = { answer: data.decision, confidence: data.confidence };
        if (!payload && typeof data?.decision === "string") payload = { answer: data.decision, confidence: data.confidence };
      }
      if (!payload) throw new Error("jev decider returned no usable answer");
      const parsed = parseAnswerPayload(payload, question);
      return {
        answer: parsed.answer,
        confidence: parsed.confidence,
        backend: this.backend,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const fb = await this.fallback.answer(question, signal).catch(
        (): DeciderAnswer => ({ answer: question.kind === "predicate" ? false : question.options?.[0] ?? "", confidence: 0.2, backend: "local", latencyMs: 0 }),
      );
      return {
        ...fb,
        backend: `fallback:${fb.backend}`,
        latencyMs: Date.now() - started,
        error: message.slice(0, 160),
      };
    }
  }
}

export type DeciderBackend = "local" | "structured" | "jev" | "openrouter-jev";

export interface DeciderFactoryConfig {
  backend: DeciderBackend;
  timeoutMs?: number;
  typesafeApiKey?: string;
  typesafeBaseUrl?: string;
  openrouterApiKey?: string;
  llm?: { apiKey: string; baseURL: string; model: string } | null;
  fetchImpl?: FetchLike;
}

/** Build the configured decider; unknown or unconfigured backends use local. */
export function createDecider(config: DeciderFactoryConfig): Decider {
  const timeoutMs = Math.max(50, config.timeoutMs ?? 1500);
  const backend = config.backend;
  if (backend === "structured") {
    if (!config.llm || !config.llm.apiKey || !config.llm.baseURL || !config.llm.model) {
      return new LocalHeuristicDecider();
    }
    return new StructuredLlmDecider({
      apiKey: config.llm.apiKey,
      baseURL: config.llm.baseURL,
      model: config.llm.model,
      timeoutMs,
      fetchImpl: config.fetchImpl,
    });
  }
  if (backend === "jev") {
    return new JevDecider({
      mode: "systemone",
      apiKey: config.typesafeApiKey || "",
      baseURL: config.typesafeBaseUrl || TYPESAFE_DEFAULT_BASE_URL,
      timeoutMs,
      fetchImpl: config.fetchImpl,
    });
  }
  if (backend === "openrouter-jev") {
    return new JevDecider({
      mode: "openrouter",
      apiKey: config.openrouterApiKey || "",
      baseURL: OPENROUTER_DEFAULT_BASE_URL,
      model: JEV_OPENROUTER_MODEL,
      timeoutMs,
      fetchImpl: config.fetchImpl,
    });
  }
  return new LocalHeuristicDecider();
}
