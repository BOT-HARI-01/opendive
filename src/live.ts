/**
 * Realtime live voice + screen backends.
 *
 * One persistent WebSocket session receives continuous mic PCM and the latest
 * changed JPEG frames, and emits speech activity, transcripts and tool calls.
 * Gemini Live is the default, with OpenRouter realtime and OpenAI Realtime as
 * alternates. Mirrors the wire behavior used by the working reference apps.
 */
import WebSocket from "ws";

export interface LiveTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type LiveEvent =
  | { kind: "ready" }
  | { kind: "speech_start" }
  | { kind: "speech_end" }
  | { kind: "user_transcript"; text: string; final: boolean }
  | { kind: "agent_text"; text: string; final: boolean }
  | { kind: "tool_call"; calls: LiveToolCall[] }
  | { kind: "tool_cancel"; ids: string[] }
  | { kind: "interrupted" }
  | { kind: "turn_complete" }
  | { kind: "closed"; reason?: string }
  | { kind: "error"; message: string };

export interface LiveBackend {
  readonly provider: string;
  readonly model: string;
  /** PCM16LE mono sample rate the provider expects. */
  readonly audioRate: number;
  readonly maxFps: number;
  readonly ready: Promise<void>;
  onEvent(cb: (ev: LiveEvent) => void): void;
  sendAudio(pcm: Buffer): void;
  sendFrame(jpeg: Buffer): void;
  sendText(text: string): void;
  sendToolResult(callId: string, name: string, output: string, frame?: Buffer): void;
  close(): void;
}

let fallbackCallSeq = 0;
/** Unique id for providers that omit a call id; never reused across messages. */
function nextCallId(): string {
  fallbackCallSeq += 1;
  return `call_${Date.now().toString(36)}_${fallbackCallSeq}`;
}

export interface LiveOptions {
  apiKey: string;
  model: string;
  prompt: string;
  tools: LiveTool[];
  /** Local live server base URL (loopback OpenAI-compatible endpoint). */
  baseURL?: string;
  /** Maximum local model/action steps per user request. */
  maxSteps?: number;
  /** Provider session-resumption handle from a previous connection. */
  resumeHandle?: string;
  /** Called with each fresh resumption handle so reconnects keep context. */
  onResumeHandle?: (handle: string) => void;
}

/** Linear resample of mono PCM16LE. */
export function resamplePcm16(pcm: Buffer, src: number, dst: number): Buffer {
  if (src === dst || pcm.length < 2) return pcm;
  const n = Math.floor(pcm.length / 2);
  const m = Math.max(1, Math.round((n * dst) / src));
  const out = Buffer.alloc(m * 2);
  const ratio = src / dst;
  for (let i = 0; i < m; i += 1) {
    const x = i * ratio;
    const j = Math.floor(x);
    const f = x - j;
    const s0 = pcm.readInt16LE(Math.min(n - 1, j) * 2);
    const s1 = j + 1 < n ? pcm.readInt16LE((j + 1) * 2) : s0;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * f))), i * 2);
  }
  return out;
}

abstract class BaseLive implements LiveBackend {
  abstract readonly provider: string;
  readonly model: string;
  readonly audioRate: number;
  readonly maxFps = 1;
  readonly ready: Promise<void>;
  protected readonly ws: WebSocket;
  protected readonly listeners = new Set<(ev: LiveEvent) => void>();
  protected readyResolve!: () => void;
  protected readyReject!: (err: Error) => void;
  protected closed = false;
  protected readonly queue: string[] = [];
  protected readonly opts: LiveOptions;

  constructor(url: string, opts: LiveOptions, headers: Record<string, string> = {}, audioRate = 16000) {
    this.opts = opts;
    this.model = opts.model;
    this.audioRate = audioRate;
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    // Avoid unhandled rejection noise when nobody awaits ready yet.
    void this.ready.catch(() => {});
    // Node's happy-eyeballs address selection can stall the TLS handshake on
    // networks where one address family is black-holed; use the resolver's
    // order and fail fast instead of hanging every live connection.
    const wsOptions: WebSocket.ClientOptions & { autoSelectFamily?: boolean } = {
      headers,
      handshakeTimeout: 12000,
      perMessageDeflate: false,
      autoSelectFamily: false,
    };
    this.ws = new WebSocket(url, wsOptions);
    this.ws.on("open", () => {
      this.sendRaw(JSON.stringify(this.setupMessage()));
      for (const msg of this.queue.splice(0)) this.sendRaw(msg);
    });
    this.ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (process.env.OPENDIVE_LIVE_DEBUG === "1") {
          console.error("[live raw]", JSON.stringify(msg).slice(0, 1200));
        }
        this.handle(msg);
      } catch (err) {
        this.emit({ kind: "error", message: `invalid live message: ${err instanceof Error ? err.message : String(err)}` });
      }
    });
    this.ws.on("error", (err) => {
      this.emit({ kind: "error", message: err.message });
      if (!this.closed) this.readyReject(err);
    });
    this.ws.on("close", (code, reason) => {
      this.closed = true;
      const why = reason?.toString() || `code ${code}`;
      if (code !== 1000) this.readyReject(new Error(`live socket closed: ${why}`));
      this.emit({ kind: "closed", reason: why });
    });
  }

  protected abstract setupMessage(): Record<string, unknown>;
  protected abstract handle(msg: any): void;

  onEvent(cb: (ev: LiveEvent) => void): void {
    this.listeners.add(cb);
  }

  protected emit(ev: LiveEvent): void {
    for (const cb of this.listeners) {
      try {
        cb(ev);
      } catch {
        /* listener errors must not kill the socket */
      }
    }
  }

  protected sendRaw(text: string): void {
    if (this.closed) return;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(text);
  }

  protected sendJson(obj: unknown): void {
    this.sendRaw(JSON.stringify(obj));
  }

  sendAudio(pcm: Buffer): void {
    if (!pcm.length) return;
    this.sendAudioImpl(pcm);
  }

  protected abstract sendAudioImpl(pcm: Buffer): void;

  sendFrame(jpeg: Buffer): void {
    if (!jpeg.length) return;
    this.sendFrameImpl(jpeg);
  }

  protected abstract sendFrameImpl(jpeg: Buffer): void;

  sendText(text: string): void {
    this.sendTextImpl(text);
  }

  protected abstract sendTextImpl(text: string): void;

  sendToolResult(callId: string, name: string, output: string, frame?: Buffer): void {
    this.sendToolResultImpl(callId, name, output, frame);
  }

  protected abstract sendToolResultImpl(callId: string, name: string, output: string, frame?: Buffer): void;

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/** Google AI Studio Gemini Live (BidiGenerateContent). */
export class GeminiLiveBackend extends BaseLive {
  readonly provider = "gemini";
  constructor(opts: LiveOptions) {
    const url =
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
      encodeURIComponent(opts.apiKey);
    super(url, opts, {}, 16000);
  }

  protected setupMessage(): Record<string, unknown> {
    return {
      setup: {
        model: `models/${this.opts.model}`,
        generationConfig: { responseModalities: ["AUDIO"] },
        systemInstruction: { parts: [{ text: this.opts.prompt }] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 260 } },
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: this.opts.resumeHandle ? { handle: this.opts.resumeHandle } : {},
        tools: [
          {
            functionDeclarations: this.opts.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.parameters,
              behavior: "NON_BLOCKING",
            })),
          },
        ],
      },
    };
  }

  protected handle(msg: any): void {
    if (msg.setupComplete) {
      this.readyResolve();
      this.emit({ kind: "ready" });
      return;
    }
    if (msg.error) {
      this.emit({ kind: "error", message: String(msg.error.message || "Gemini Live error") });
      return;
    }
    const resumption = msg.sessionResumptionUpdate;
    if (resumption?.newHandle && resumption.resumable !== false) {
      this.opts.onResumeHandle?.(String(resumption.newHandle));
    }
    const activity = msg.voiceActivity?.type;
    if (activity === "ACTIVITY_START") this.emit({ kind: "speech_start" });
    if (activity === "ACTIVITY_END") this.emit({ kind: "speech_end" });
    // Gemini Live delivers tool calls at the top level, without serverContent.
    const calls = msg.toolCall?.functionCalls;
    if (Array.isArray(calls) && calls.length > 0) {
      const parsed: LiveToolCall[] = [];
      for (const c of calls) {
        if (!c?.name) continue;
        let args: Record<string, unknown> = {};
        if (typeof c.args === "string") {
          try {
            args = JSON.parse(c.args);
          } catch {
            args = {};
          }
        } else if (c.args && typeof c.args === "object") args = c.args;
        parsed.push({ id: String(c.id || c.callId || nextCallId()), name: String(c.name), args });
      }
      if (parsed.length) this.emit({ kind: "tool_call", calls: parsed });
    }
    const cancelled = msg.toolCallCancellation?.ids;
    if (Array.isArray(cancelled) && cancelled.length) {
      this.emit({ kind: "tool_cancel", ids: cancelled.map(String) });
    }
    const sc = msg.serverContent;
    if (!sc) return;
    if (sc.interrupted === true) {
      // The server discarded the model's in-progress turn.
      this.emit({ kind: "interrupted" });
      return;
    }
    if (typeof sc.inputTranscription?.text === "string" && sc.inputTranscription.text) {
      const finished = sc.inputTranscription.finished === true || !!sc.turnComplete;
      this.emit({ kind: "user_transcript", text: sc.inputTranscription.text, final: finished });
    }
    if (typeof sc.outputTranscription?.text === "string" && sc.outputTranscription.text) {
      this.emit({ kind: "agent_text", text: sc.outputTranscription.text, final: false });
    }
    if (sc.turnComplete) {
      this.emit({ kind: "agent_text", text: "", final: true });
      this.emit({ kind: "turn_complete" });
    }
  }

  protected sendAudioImpl(pcm: Buffer): void {
    this.sendJson({ realtimeInput: { audio: { mimeType: `audio/pcm;rate=${this.audioRate}`, data: pcm.toString("base64") } } });
  }

  protected sendFrameImpl(jpeg: Buffer): void {
    this.sendJson({ realtimeInput: { video: { mimeType: "image/jpeg", data: jpeg.toString("base64") } } });
  }

  protected sendTextImpl(text: string): void {
    this.sendJson({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: true,
      },
    });
  }

  protected sendToolResultImpl(callId: string, name: string, output: string, frame?: Buffer): void {
    // Attach the fresh post-action screen image directly to the tool response.
    // Realtime video can be reordered relative to tool results; inline parts
    // keep observation tied to the exact action that produced it.
    const entry: Record<string, unknown> = { id: callId, name, response: { output } };
    if (frame && frame.length) {
      entry.parts = [{ inlineData: { mimeType: "image/jpeg", data: frame.toString("base64") } }];
    }
    this.sendJson({ toolResponse: { functionResponses: [entry] } });
  }
}

/** OpenAI Realtime and OpenRouter realtime share an OpenAI-style event loop. */
export class OpenAiStyleLiveBackend extends BaseLive {
  readonly provider: string;
  private readonly useOpenAiTools: boolean;

  constructor(provider: "openai" | "openrouter", opts: LiveOptions) {
    const url =
      provider === "openrouter"
        ? `wss://openrouter.ai/api/alpha/realtime?model=${encodeURIComponent(opts.model)}`
        : `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(opts.model)}`;
    const headers: Record<string, string> =
      provider === "openrouter"
        ? { Authorization: `Bearer ${opts.apiKey}`, "X-Title": "Opendive" }
        : { Authorization: `Bearer ${opts.apiKey}` };
    super(url, opts, headers, 24000);
    this.provider = provider;
    this.useOpenAiTools = provider === "openai";
  }

  protected setupMessage(): Record<string, unknown> {
    const tools = this.useOpenAiTools
      ? this.opts.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }))
      : [{ type: "function", name: "desktop", description: "Run desktop command lines", parameters: { type: "object", properties: { lines: { type: "array", items: { type: "string" } } }, required: ["lines"] } }];
    return {
      type: "session.update",
      session: {
        type: "realtime",
        output_modalities: this.provider === "openai" ? ["text"] : ["audio"],
        instructions: this.opts.prompt,
        tools,
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            turn_detection: {
              type: "server_vad",
              silence_duration_ms: 270,
              prefix_padding_ms: 300,
              create_response: true,
              interrupt_response: true,
            },
          },
        },
      },
    };
  }

  protected handle(msg: any): void {
    switch (msg.type) {
      case "session.created":
      case "session.updated":
        if (msg.type === "session.updated") {
          this.readyResolve();
          this.emit({ kind: "ready" });
        }
        break;
      case "input_audio_buffer.speech_started":
        this.emit({ kind: "speech_start" });
        break;
      case "input_audio_buffer.speech_stopped":
        this.emit({ kind: "speech_end" });
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (typeof msg.transcript === "string" && msg.transcript.trim()) {
          this.emit({ kind: "user_transcript", text: msg.transcript, final: true });
        }
        break;
      case "response.output_text.delta":
      case "response.output_audio_transcript.delta":
        if (typeof msg.delta === "string") this.emit({ kind: "agent_text", text: msg.delta, final: false });
        break;
      case "response.done": {
        const out = msg.response?.output || [];
        const parsed: LiveToolCall[] = [];
        for (const item of out) {
          if (item?.type === "function_call" && item.name) {
            let args: Record<string, unknown> = {};
            try {
              args = typeof item.arguments === "string" ? JSON.parse(item.arguments) : item.arguments || {};
            } catch {
              args = {};
            }
            parsed.push({ id: String(item.call_id || item.id || nextCallId()), name: item.name, args });
          }
        }
        this.emit({ kind: "agent_text", text: "", final: true });
        if (parsed.length) this.emit({ kind: "tool_call", calls: parsed });
        else this.emit({ kind: "turn_complete" });
        break;
      }
      case "error":
        this.emit({ kind: "error", message: String(msg.error?.message || "Realtime error") });
        break;
      default:
        break;
    }
  }

  protected sendAudioImpl(pcm: Buffer): void {
    this.sendJson({ type: "input_audio_buffer.append", audio: pcm.toString("base64") });
  }

  protected sendFrameImpl(jpeg: Buffer): void {
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_image", image_url: `data:image/jpeg;base64,${jpeg.toString("base64")}` }],
      },
    });
  }

  protected sendTextImpl(text: string): void {
    this.sendJson({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    });
    this.sendJson({ type: "response.create" });
  }

  protected sendToolResultImpl(callId: string, name: string, output: string, frame?: Buffer): void {
    if (frame && frame.length) this.sendFrameImpl(frame);
    this.sendJson({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: callId, output },
    });
    this.sendJson({ type: "response.create" });
  }
}

const LOCAL_LIVE_PROMPT = `You are Opendive, a fast voice-and-screen desktop agent on Linux. You receive the current screen and a spoken request. Act immediately with the act tool as soon as the request is clear. Never narrate before acting. Use the exact action contract in the tool schema and 0-1000 full-screen coordinates. Click the center of the visible control. Every click, double_click, right_click, or move must include numeric x and y; never replace coordinates with a text label. For search or URL entry, click the input or address bar, type the text, then press Return or click the visible submit button. Prefer visible UI controls; never invent invisible controls. Use open for an app name or URL only when the requested app or site is not already visible. After an action that changes the screen, stop the batch so the fresh screen can be inspected. Reply with text only when the task is already complete or cannot be done from the current screen.`;

const LOCAL_LIVE_ACT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      description: "Ordered list of desktop actions to execute.",
      items: {
        oneOf: [
          {
            type: "object",
            description: "Click the center of a visible control. x and y are required.",
            properties: {
              type: { const: "click" },
              x: { type: "number", description: "0-1000 target center x." },
              y: { type: "number", description: "0-1000 target center y." },
            },
            required: ["type", "x", "y"],
          },
          {
            type: "object",
            description: "Double-click the center of a visible control. x and y are required.",
            properties: {
              type: { const: "double_click" },
              x: { type: "number", description: "0-1000 target center x." },
              y: { type: "number", description: "0-1000 target center y." },
            },
            required: ["type", "x", "y"],
          },
          {
            type: "object",
            description: "Right-click the center of a visible control. x and y are required.",
            properties: {
              type: { const: "right_click" },
              x: { type: "number", description: "0-1000 target center x." },
              y: { type: "number", description: "0-1000 target center y." },
            },
            required: ["type", "x", "y"],
          },
          {
            type: "object",
            description: "Move the pointer to a visible control center. x and y are required.",
            properties: {
              type: { const: "move" },
              x: { type: "number", description: "0-1000 target center x." },
              y: { type: "number", description: "0-1000 target center y." },
            },
            required: ["type", "x", "y"],
          },
          {
            type: "object",
            description: "Drag inside a canvas from x,y to x2,y2.",
            properties: {
              type: { const: "drag" },
              x: { type: "number", description: "0-1000 drag start x." },
              y: { type: "number", description: "0-1000 drag start y." },
              x2: { type: "number", description: "0-1000 drag end x." },
              y2: { type: "number", description: "0-1000 drag end y." },
            },
            required: ["type", "x", "y", "x2", "y2"],
          },
          {
            type: "object",
            description: "Scroll wheel over x,y. Positive dy scrolls down.",
            properties: {
              type: { const: "scroll" },
              x: { type: "number", description: "0-1000 scroll area center x." },
              y: { type: "number", description: "0-1000 scroll area center y." },
              dx: { type: "number", description: "Horizontal scroll ticks, positive right." },
              dy: { type: "number", description: "Vertical scroll ticks, positive down; small values 3-10." },
            },
            required: ["type", "x", "y", "dx", "dy"],
          },
          {
            type: "object",
            description: "Type text.",
            properties: {
              type: { const: "type" },
              text: { type: "string", description: "Text to type." },
            },
            required: ["type", "text"],
          },
          {
            type: "object",
            description: "Press keys such as ctrl+tab or Return.",
            properties: {
              type: { const: "press" },
              keys: {
                type: "array",
                items: { type: "string" },
                description: 'Keys for press, for example ["ctrl","tab"], ["ctrl","plus"], ["Return"].',
              },
            },
            required: ["type", "keys"],
          },
          {
            type: "object",
            description: "Wait.",
            properties: {
              type: { const: "wait" },
              ms: { type: "number", description: "Wait duration in milliseconds." },
            },
            required: ["type", "ms"],
          },
          {
            type: "object",
            description: "Open an app or URL by name when it is not already visible.",
            properties: {
              type: { const: "open" },
              target: { type: "string", description: "App name such as brave, or a URL." },
            },
            required: ["type", "target"],
          },
        ],
      },
    },
  },
  required: ["actions"],
};

const LOCAL_LIVE_TOOL_DESC =
  "Run one desktop action or a short ordered plan on the current screen. Coordinates use a 0-1000 grid over the full screen, origin top-left. Click the center of the target's full bounding box, never corners or edges. Every click, double_click, right_click, or move MUST include numeric x and y; never use a text label instead of coordinates on a click. drag uses x,y as start and x2,y2 as end inside the canvas or target area. scroll uses x,y over the area and dx,dy in wheel ticks (positive dy scrolls down; use small values 3-10). type uses text; first click the field if it is not focused. press uses keys such as [\"ctrl\",\"tab\"], [\"ctrl\",\"plus\"], [\"Return\"]; use Return to submit text. wait uses ms. open uses target for an app name or URL and only when the app or site is not already visible. Ignore any control bar or cursor overlay.";

export interface LocalActionTranslation {
  lines: string[];
  rejected: string[];
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function gridPoint(x: unknown, y: unknown): [number, number] | null {
  const nx = finiteNumber(x);
  const ny = finiteNumber(y);
  if (nx == null || ny == null) return null;
  if (nx < 0 || nx > 1000 || ny < 0 || ny > 1000) return null;
  return [Math.round(nx), Math.round(ny)];
}

function localKeyChord(raw: Record<string, unknown>): string {
  let parts: string[] = [];
  if (Array.isArray(raw.keys)) parts = raw.keys.map((k) => String(k ?? "").trim()).filter(Boolean);
  else if (typeof raw.keys === "string") parts = raw.keys.split(/[+\s]+/).map((k) => k.trim()).filter(Boolean);
  else if (typeof raw.key === "string") parts = raw.key.split(/[+\s]+/).map((k) => k.trim()).filter(Boolean);
  if (!parts.length) return "";
  if (parts.some((k) => !/^[A-Za-z0-9_-]+$/.test(k))) return "";
  return parts.join("+");
}

/** Translate the local model's structured action list into app act(lines) commands. */
export function translateLocalActions(actions: unknown): LocalActionTranslation {
  const lines: string[] = [];
  const rejected: string[] = [];
  if (!Array.isArray(actions)) return { lines, rejected: ["actions must be an array"] };
  for (const item of actions) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected.push("action must be an object");
      continue;
    }
    const raw = item as Record<string, unknown>;
    const type = String(raw.type || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    const pushPointClick = (verb: string, label: string): boolean => {
      const point = gridPoint(raw.x, raw.y);
      if (point) {
        lines.push(`${verb} ${point[0]} ${point[1]}`);
        return true;
      }
      const target = typeof raw.target === "string" ? raw.target.trim() : "";
      if (target) {
        lines.push(`${verb} @${JSON.stringify(target)}`);
        return true;
      }
      rejected.push(`${label} needs x and y in 0-1000`);
      return false;
    };
    switch (type) {
      case "click":
      case "left_click": {
        if (Array.isArray(raw.box) && raw.box.length === 4) {
          const b = raw.box.map((v) => finiteNumber(v));
          if (b.every((v): v is number => v != null && v >= 0 && v <= 1000)) {
            lines.push(`click box ${b.map((v) => Math.round(v)).join(" ")}`);
            break;
          }
          rejected.push("click box needs four 0-1000 coordinates");
          break;
        }
        pushPointClick("click", "click");
        break;
      }
      case "double_click":
      case "doubleclick":
      case "double":
        pushPointClick("double", "double_click");
        break;
      case "right_click":
      case "rightclick":
        pushPointClick("rightclick", "right_click");
        break;
      case "move":
      case "mouse_move": {
        const point = gridPoint(raw.x, raw.y);
        if (point) lines.push(`move ${point[0]} ${point[1]}`);
        else rejected.push("move needs x and y in 0-1000");
        break;
      }
      case "scroll": {
        const dx = Math.max(-25, Math.min(25, Math.round(finiteNumber(raw.dx) ?? 0)));
        const dy = Math.max(-25, Math.min(25, Math.round(finiteNumber(raw.dy) ?? 0)));
        if (!dx && !dy) {
          rejected.push("scroll needs a nonzero dx or dy");
          break;
        }
        const point = gridPoint(raw.x, raw.y);
        if (point) {
          lines.push(`scroll ${point[0]} ${point[1]} ${dx} ${dy}`);
        } else if (dy && !dx) {
          lines.push(`scroll ${dy > 0 ? "down" : "up"} ${Math.abs(dy)}`);
        } else if (dx && !dy) {
          lines.push(`scroll ${dx > 0 ? "right" : "left"} ${Math.abs(dx)}`);
        } else {
          rejected.push("scroll with both dx and dy needs x and y");
        }
        break;
      }
      case "drag": {
        const from = gridPoint(raw.x ?? raw.from_x, raw.y ?? raw.from_y);
        const to = gridPoint(raw.x2 ?? raw.to_x, raw.y2 ?? raw.to_y);
        if (from && to) lines.push(`drag ${from[0]} ${from[1]} ${to[0]} ${to[1]}`);
        else rejected.push("drag needs x, y, x2, y2 in 0-1000");
        break;
      }
      case "type":
      case "write":
      case "input": {
        const text = typeof raw.text === "string" ? raw.text : "";
        if (!text) rejected.push("type needs non-empty text");
        else lines.push(`type ${JSON.stringify(text)}`);
        break;
      }
      case "press":
      case "key":
      case "hotkey": {
        const chord = localKeyChord(raw);
        if (chord) lines.push(`press ${chord}`);
        else rejected.push("press needs a key or keys array");
        break;
      }
      case "wait":
      case "sleep": {
        const ms = finiteNumber(raw.ms) ?? 500;
        lines.push(`wait ${Math.max(0, Math.min(10_000, Math.round(ms)))}`);
        break;
      }
      case "open":
      case "launch": {
        // Keep the app's cursor-only gate in charge: an explicit launch line
        // is executed by the app and refused there with guidance.
        const target = typeof raw.target === "string" ? raw.target.trim() : typeof raw.text === "string" ? raw.text.trim() : "";
        if (target) lines.push(`open ${JSON.stringify(target)}`);
        else rejected.push(`${type} needs a target`);
        break;
      }
      default:
        rejected.push(`unsupported action type ${JSON.stringify(raw.type ?? "")}`);
        break;
    }
  }
  return { lines, rejected };
}

function localMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}

function parseLooseJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (!cleaned || (!cleaned.startsWith("{") && !cleaned.startsWith("["))) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

interface LocalToolResult {
  output: string;
  frame?: Buffer;
}

interface LocalModelReply {
  content: string;
  actions: unknown[];
  rejected: string[];
}

/**
 * Opt-in local live provider backed by a loopback llama.cpp OpenAI-compatible
 * server. The local model sees the current frame and returns structured
 * actions; those are translated into app act(lines) tool calls so the existing
 * confirmation, stale-frame, and cursor-only gates still run.
 */
export class LocalLiveBackend implements LiveBackend {
  readonly provider = "local";
  readonly model: string;
  readonly audioRate = 16000;
  readonly maxFps = 1;
  readonly ready: Promise<void>;
  private readonly opts: LiveOptions;
  private readonly baseURL: string;
  private readonly maxSteps: number;
  private readonly listeners = new Set<(ev: LiveEvent) => void>();
  private readonly queue: string[] = [];
  private readonly frameWaiters = new Set<(frame: Buffer | null) => void>();
  private readyResolve!: () => void;
  private readyReject!: (err: Error) => void;
  private readySettled = false;
  private closed = false;
  private latestFrame: Buffer | null = null;
  private busy = false;
  private turnAbort: AbortController | null = null;
  private pendingTool: { id: string; resolve: (result: LocalToolResult) => void } | null = null;
  private callSeq = 0;

  constructor(opts: LiveOptions) {
    this.opts = opts;
    this.model = opts.model || "qwen3-vl-4b";
    this.baseURL = (opts.baseURL || "http://127.0.0.1:8094/v1").replace(/\/+$/, "");
    this.maxSteps = Math.max(1, Math.min(12, Math.floor(opts.maxSteps ?? 6)));
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    void this.ready.catch(() => {});
    void this.checkReady();
  }

  private emit(ev: LiveEvent): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(ev);
      } catch {
        /* listener errors must not kill the loop */
      }
    }
  }

  private async checkReady(): Promise<void> {
    try {
      const res = await fetch(`${this.baseURL}/models`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (this.closed) return;
      this.readySettled = true;
      this.readyResolve();
      this.emit({ kind: "ready" });
    } catch (err) {
      if (this.closed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.readySettled = true;
      this.readyReject(new Error(`Local live server unavailable at ${this.baseURL}: ${message}`));
    }
  }

  onEvent(cb: (ev: LiveEvent) => void): void {
    this.listeners.add(cb);
  }

  sendAudio(_pcm: Buffer): void {
    // The local lane uses Whisper transcripts forwarded through sendText.
  }

  sendFrame(jpeg: Buffer): void {
    if (!jpeg.length || this.closed) return;
    this.latestFrame = jpeg;
    const waiters = [...this.frameWaiters];
    this.frameWaiters.clear();
    for (const waiter of waiters) waiter(jpeg);
  }

  sendText(text: string): void {
    const command = String(text || "").trim();
    if (!command || this.closed) return;
    // App notes and local-lane notices are not user requests.
    if (
      command.startsWith("[Opendive note]") ||
      command.startsWith("Already handled locally:") ||
      command.startsWith("Local command") ||
      command.startsWith("Delegated to the background planner")
    ) {
      console.error("[local-live] ignored note:", command.slice(0, 140));
      return;
    }
    if (this.busy) {
      this.queue.push(command);
      return;
    }
    this.busy = true;
    void this.runTurn(command)
      .catch((err) => {
        if (this.closed) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error("[local-live] turn failed:", message);
        this.emit({ kind: "error", message: `Local model error: ${message}` });
        this.emit({ kind: "turn_complete" });
      })
      .finally(() => {
        this.busy = false;
        if (this.closed) return;
        const next = this.queue.shift();
        if (next) this.sendText(next);
      });
  }

  sendToolResult(callId: string, _name: string, output: string, frame?: Buffer): void {
    if (this.closed) return;
    if (frame && frame.length) this.latestFrame = frame;
    const pending = this.pendingTool;
    if (!pending || pending.id !== callId) {
      console.error("[local-live] unexpected tool result for", callId);
      return;
    }
    this.pendingTool = null;
    pending.resolve({ output, frame: frame && frame.length ? frame : undefined });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    if (!this.readySettled) {
      this.readySettled = true;
      this.readyReject(new Error("Local live session closed"));
    }
    const abort = this.turnAbort;
    this.turnAbort = null;
    abort?.abort();
    const pending = this.pendingTool;
    this.pendingTool = null;
    pending?.resolve({ output: "Session closed." });
    const waiters = [...this.frameWaiters];
    this.frameWaiters.clear();
    for (const waiter of waiters) waiter(null);
    this.emit({ kind: "closed", reason: "closed" });
  }

  private waitForFrame(timeoutMs: number): Promise<Buffer | null> {
    if (this.latestFrame) return Promise.resolve(this.latestFrame);
    return new Promise((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (frame: Buffer | null) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        this.frameWaiters.delete(onFrame);
        resolve(frame);
      };
      const onFrame = (frame: Buffer | null) => finish(frame);
      timer = setTimeout(() => finish(null), timeoutMs);
      timer.unref?.();
      this.frameWaiters.add(onFrame);
    });
  }

  private waitForToolResult(callId: string, signal: AbortSignal): Promise<LocalToolResult | null> {
    return new Promise((resolve) => {
      if (this.closed || signal.aborted) {
        resolve(null);
        return;
      }
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: LocalToolResult | null) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (this.pendingTool?.id === callId) this.pendingTool = null;
        resolve(result);
      };
      const onAbort = () => finish(null);
      timer = setTimeout(() => {
        console.error("[local-live] timed out waiting for tool result", callId);
        finish(null);
      }, 180_000);
      timer.unref?.();
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingTool = { id: callId, resolve: (result) => finish(result) };
    });
  }

  private async requestModel(
    command: string,
    history: string[],
    frame: Buffer | null,
    step: number,
    signal: AbortSignal,
  ): Promise<LocalModelReply> {
    const promptParts = [
      `On the current screen: ${command}`,
      history.length ? `Previous steps:\n${history.slice(-5).join("\n")}` : "",
      step === 1
        ? "Call act with the next ordered actions for this request using 0-1000 full-screen coordinates."
        : "Inspect the attached fresh screen after the previous actions and call act with the next actions, or reply with one short sentence if the task is complete or cannot be done from this screen.",
    ].filter(Boolean);
    const userText = promptParts.join("\n\n");
    const userContent: unknown[] = [{ type: "text", text: userText }];
    if (frame?.length) {
      userContent.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${frame.toString("base64")}` } });
    }
    const body = {
      model: this.model,
      messages: [
        { role: "system", content: LOCAL_LIVE_PROMPT },
        { role: "user", content: frame?.length ? userContent : userText },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "act",
            description: LOCAL_LIVE_TOOL_DESC,
            parameters: LOCAL_LIVE_ACT_SCHEMA,
          },
        },
      ],
      tool_choice: "auto",
      max_tokens: 384,
      temperature: 0,
      stream: false,
    };
    const timeoutSignal = AbortSignal.timeout(60_000);
    const combined = AbortSignal.any([signal, timeoutSignal]);
    const res = await fetch(`${this.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: combined,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`);
    }
    const json: any = await res.json();
    const message = json?.choices?.[0]?.message;
    let content = localMessageText(message?.content);
    const actions: unknown[] = [];
    const rejected: string[] = [];
    const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    for (const tc of toolCalls) {
      const name = tc?.function?.name ?? tc?.name;
      if (name !== "act") {
        rejected.push(`unknown tool ${JSON.stringify(name ?? "")}`);
        continue;
      }
      let args: any = tc?.function?.arguments ?? tc?.arguments ?? {};
      if (typeof args === "string") {
        args = parseLooseJson(args);
        if (args == null) {
          rejected.push("act arguments were not valid JSON");
          continue;
        }
      }
      if (args && Array.isArray(args.actions)) {
        actions.push(...args.actions);
      } else if (args && typeof args === "object" && typeof args.type === "string") {
        actions.push(args);
      } else {
        rejected.push("act returned no actions array");
      }
    }
    // Some local templates put the JSON body in message content instead of a tool call.
    if (!actions.length && !rejected.length && content) {
      const parsed = parseLooseJson(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray((parsed as any).actions)) {
        actions.push(...(parsed as any).actions);
        content = "";
      }
    }
    return { content, actions, rejected };
  }

  private async runTurn(command: string): Promise<void> {
    try {
      await this.ready;
    } catch {
      return;
    }
    if (this.closed) return;
    const started = Date.now();
    const turnAbort = new AbortController();
    this.turnAbort = turnAbort;
    const history: string[] = [];
    let finalText = "";
    let steps = 0;
    this.emit({ kind: "user_transcript", text: command, final: true });
    console.error(`[local-live] turn start: ${JSON.stringify(command)}`);
    try {
      while (steps < this.maxSteps && !this.closed && !turnAbort.signal.aborted) {
        steps += 1;
        const frame = await this.waitForFrame(1500);
        if (this.closed || turnAbort.signal.aborted) break;
        const reqStarted = Date.now();
        let reply: LocalModelReply;
        try {
          reply = await this.requestModel(command, history, frame, steps, turnAbort.signal);
        } catch (err) {
          if (this.closed || turnAbort.signal.aborted) break;
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[local-live] model request failed in ${Date.now() - reqStarted}ms:`, message);
          this.emit({ kind: "error", message: `Local model error: ${message}` });
          break;
        }
        console.error(
          `[local-live] step ${steps} model ${Date.now() - reqStarted}ms actions=${reply.actions.length} content=${JSON.stringify(reply.content.slice(0, 120))}`,
        );
        if (!reply.actions.length) {
          if (reply.rejected.length) {
            history.push(`Step ${steps}: tool call rejected: ${reply.rejected.join("; ")}. Call act with an actions array.`);
            continue;
          }
          finalText = reply.content;
          break;
        }
        const translated = translateLocalActions(reply.actions);
        const problems = [...reply.rejected, ...translated.rejected];
        if (!translated.lines.length) {
          const why = problems.join("; ") || "no executable actions";
          console.error(`[local-live] step ${steps} rejected actions:`, why.slice(0, 200));
          history.push(`Step ${steps}: actions rejected: ${why}. Use valid actions and the 0-1000 grid.`);
          continue;
        }
        const callId = `local_${Date.now().toString(36)}_${++this.callSeq}`;
        const lines = translated.lines;
        console.error(`[local-live] step ${steps} act lines:`, JSON.stringify(lines));
        const resultPromise = this.waitForToolResult(callId, turnAbort.signal);
        this.emit({ kind: "tool_call", calls: [{ id: callId, name: "act", args: { lines } }] });
        const result = await resultPromise;
        if (!result || this.closed || turnAbort.signal.aborted) break;
        if (result.frame) this.latestFrame = result.frame;
        console.error(`[local-live] step ${steps} result:`, result.output.slice(0, 240));
        history.push(
          `Step ${steps}: ran ${JSON.stringify(lines)} -> ${result.output.slice(0, 1500)}${
            problems.length ? `\nSkipped invalid actions: ${problems.join("; ")}` : ""
          }`,
        );
      }
      if (!this.closed && !turnAbort.signal.aborted) {
        const text = finalText.trim();
        if (text) this.emit({ kind: "agent_text", text, final: true });
        this.emit({ kind: "turn_complete" });
      }
      console.error(`[local-live] turn done ${Date.now() - started}ms steps=${steps}`);
    } finally {
      if (this.turnAbort === turnAbort) this.turnAbort = null;
    }
  }
}

export function createLiveBackend(
  provider: "gemini" | "openai" | "openrouter" | "local",
  opts: LiveOptions,
): LiveBackend {
  if (provider === "gemini") return new GeminiLiveBackend(opts);
  if (provider === "local") return new LocalLiveBackend(opts);
  return new OpenAiStyleLiveBackend(provider, opts);
}
