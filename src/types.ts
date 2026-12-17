/**
 * Shared contracts for opendive.
 *
 * The model layer (`src/model/`) consumes `ActorRequest` and returns an
 * `ActorDecision`. The platform layer (`src/platform/`) produces `Frame`s and
 * executes validated `Action`s. Keep this file dependency-free.
 */

export type ActionType =
  | "move"
  | "click"
  | "double_click"
  | "right_click"
  | "drag"
  | "scroll"
  | "type"
  | "key"
  | "wait"
  | "launch"
  | "annotate"
  | "done";

export type MouseButton = "left" | "right" | "middle";

export interface Action {
  type: ActionType;
  /** Normalized 0..1000 coordinates relative to the captured frame. */
  x?: number;
  y?: number;
  /** Drag start/end (normalized 0..1000). */
  from_x?: number;
  from_y?: number;
  to_x?: number;
  to_y?: number;
  button?: MouseButton;
  /** For type/annotate/done. */
  text?: string;
  /** Key chord parts, e.g. ["ctrl", "l"] or ["enter"]. */
  keys?: string[];
  /** Scroll wheel ticks; positive dy scrolls down, positive dx scrolls right. */
  dx?: number;
  dy?: number;
  /** Launch target: URL or well-known app name. */
  target?: string;
  /** Optional AT-SPI window/control tokens from find/show_numbers. */
  window?: string;
  control?: string;
  /** Optional target rectangle [x1, y1, x2, y2] in 0..1000 grid cells. */
  box?: number[];
  /** Wait duration; defaults to 500ms. */
  ms?: number;
  /** Annotation colour (CSS hex or name) or text colour. */
  color?: string;
  /** Optional free-form note used by annotate or done. */
  summary?: string;
  /** When true, a successful low-risk action finishes the task without another model turn. */
  finish_on_success?: boolean;
}

/** Maximum actions a single assistant message may batch. */
export const MAX_ACTIONS_PER_TURN = 4;

export interface Frame {
  id: number;
  /** Latest frame as JPEG bytes. */
  jpeg: Buffer;
  /** Width/height in pixels of the JPEG. */
  width: number;
  height: number;
  /** Monotonic capture time in milliseconds. */
  capturedAt: number;
  /** Optional logical screen size (Wayland stream logical coordinates). */
  logicalWidth?: number;
  logicalHeight?: number;
}

export interface ActionRecord {
  action: Action;
  ok: boolean;
  /** Stage timings in ms (0 when unknown). */
  capturedAt?: number;
  sentAt?: number;
  ttftMs?: number;
  totalMs?: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
}

export interface ActorRequest {
  task: string;
  frame: Frame;
  history: ActionRecord[];
  step: number;
  signal?: AbortSignal;
}

export interface ActorDecision {
  action: Action;
  /** All validated actions from this model turn; action is the first entry. */
  actions?: Action[];
  /** Raw assistant text, if any (for debugging). */
  rawText?: string;
  /** Time to first streamed token/tool-call delta, ms. */
  ttftMs: number;
  /** Total wall time of the model call, ms. */
  totalMs: number;
  model: string;
}

export interface Actor {
  readonly name: string;
  decide(req: ActorRequest): Promise<ActorDecision>;
}

export interface GatewayConfig {
  apiKey: string;
  baseURL?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Base backoff for retries in ms (default 400; tests use small values). */
  retryBaseMs?: number;
  /** Extra OpenAI-compatible request fields, e.g. NIM chat_template_kwargs. */
  extraBody?: Record<string, unknown>;
  /** Optional screenshot preprocessor (for example downscaling before upload). */
  prepareFrame?: (frame: Frame) => Frame | Promise<Frame>;
  /** Vision detail hint sent with the screenshot (default low). */
  imageDetail?: "low" | "high" | "auto";
  /** Explicitly enable/disable DeepSeek thinking; auto-disabled for DeepSeek chat models. */
  disableThinking?: boolean;
}

export interface ExecResult {
  ok: boolean;
  error?: string;
  /** Optional human-readable outcome for history. */
  detail?: string;
}

/** Platform executor used by the session loop. */
export interface Executor {
  /** True when the executor reports every real pointer position as it moves. */
  reportsPointer?: boolean;
  move(x: number, y: number, signal?: AbortSignal): Promise<ExecResult>;
  click(x: number, y: number, button?: MouseButton, count?: number, signal?: AbortSignal): Promise<ExecResult>;
  drag(fromX: number, fromY: number, toX: number, toY: number, signal?: AbortSignal): Promise<ExecResult>;
  scroll(x: number | undefined, y: number | undefined, dx: number, dy: number, signal?: AbortSignal): Promise<ExecResult>;
  type(text: string, signal?: AbortSignal): Promise<ExecResult>;
  key(keys: string[], signal?: AbortSignal): Promise<ExecResult>;
  launch(target: string): Promise<ExecResult>;
}

/** Concise approval preview for the bar confirmation card. */
export interface ApprovalPreviewPayload {
  dataUrl: string;
  width: number;
  height: number;
  highlight: { x: number; y: number; w: number; h: number };
  label?: string;
}

/** UI callbacks used by the controller/loop. */
export interface UiHooks {
  status?(state: AgentUiState): void;
  annotate?(action: Action): void;
  confirm?(question: string, signal?: AbortSignal, meta?: { action: Action; preview?: ApprovalPreviewPayload }): Promise<boolean>;
  done?(summary: string): void;
}

export type AgentUiState =
  | "idle"
  | "listening"
  | "working"
  | "waiting_for_user"
  | "stopped"
  | "error";

export interface SessionOptions {
  task: string;
  maxSteps?: number;
  /** Start virtual: do not touch the real desktop. */
  virtual?: boolean;
  /** When false, skip human confirmation gates (tests only). */
  confirm?: boolean;
  /** Frames to wait after an acting step before the next observation. */
  settleMs?: number;
}
