/**
 * AgentSession: the pipelined observe -> decide -> gate -> execute loop.
 *
 * - Capture is free-running (FrameProvider); each model call reads the latest
 *   frame, then after acting we wait for a newer frame before deciding again.
 * - The safety gate runs outside the model; consequential actions need UI
 *   confirmation unless explicitly disabled (tests only).
 * - The session is abortable between every action and inside long actions.
 */
import type {
  Action,
  ActionRecord,
  Actor,
  AgentUiState,
  ExecResult,
  Executor,
  Frame,
  UiHooks,
} from "../types";
import { EventLogger } from "./logger";
import { parseLocalCommand, type ActionSemanticContext } from "./policy";
import { reviewAction, type ActionReviewResult, type GridControl } from "./review";
import { isRawCoordinateClick } from "./targeting";
import type { Decider } from "./decider";

export interface FrameProvider {
  latest(): Frame | null;
  waitForNext(afterId: number | null, timeoutMs?: number): Promise<Frame | null>;
}

export interface SessionResult {
  ok: boolean;
  reason: string;
  steps: number;
  history: ActionRecord[];
  decision: "done" | "stopped" | "error" | "max_steps";
}

export interface AgentSessionOptions {
  actor: Actor;
  executor: Executor;
  frames: FrameProvider;
  ui?: UiHooks;
  logger?: EventLogger;
  maxSteps?: number;
  /** Wait this long after an action before taking the next observation. */
  settleMs?: number;
  /** Require human approval for consequential actions. Default true. */
  confirm?: boolean;
  /** Match exact local commands (type/open/scroll/press/label) before calling the model. */
  localCommands?: boolean;
  /** How long to wait for the first captured frame. */
  frameTimeoutMs?: number;
  /** Optional hook called for every recorded event (for tests / CLI output). */
  onEvent?: (type: string, data: Record<string, unknown>) => void;
  /** Fresh accessible-control boxes used for unlabelled coordinate-click review. */
  coordinateReview?: (
    action: Action,
    signal: AbortSignal,
  ) => Promise<Array<{ box: number[]; name?: string; role?: string; window?: string; control?: string }>>;
  /** Optional typed decider for ambiguous mutating clicks. */
  decider?: Decider;
  /** Optional done verifier; refusing done feeds a failure record back to the actor. */
  verifyDone?: (action: Action, history: ActionRecord[]) => { allowed: boolean; result?: string };
  /** Optional semantic metadata for a click target (resolved labels). */
  semanticContext?: (action: Action) => ActionSemanticContext | undefined;
  /** Optional fail-closed check for sensitive actions such as Return in password fields. */
  sensitiveActionReview?: (
    action: Action,
    history: ActionRecord[],
    signal: AbortSignal,
  ) => Promise<{ review: boolean; question?: string }>;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export class AgentSession {
  private readonly controller = new AbortController();
  private readonly history: ActionRecord[] = [];
  private readonly logger?: EventLogger;
  private externalAbort?: () => void;

  constructor(private readonly opts: AgentSessionOptions) {
    this.logger = opts.logger;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  stop(): void {
    if (!this.controller.signal.aborted) this.controller.abort();
  }

  private setStatus(state: AgentUiState, detail?: string): void {
    this.logger?.write("ui.status", { state, detail });
    this.opts.onEvent?.("status", { state, detail });
    this.opts.ui?.status?.(state);
  }

  private log(type: string, data: Record<string, unknown> = {}): void {
    this.logger?.write(type, data);
    this.opts.onEvent?.(type, data);
  }

  /** Shared deterministic + semantic + optional decider review. */
  private async reviewFor(action: Action, task: string, signal: AbortSignal): Promise<ActionReviewResult> {
    let boxes: GridControl[] = [];
    if (isRawCoordinateClick(action) && this.opts.coordinateReview) {
      try {
        boxes = await this.opts.coordinateReview(action, signal);
      } catch {
        boxes = [];
      }
    }
    return reviewAction({
      action,
      task,
      history: this.history,
      gridBoxes: boxes,
      meta: this.opts.semanticContext?.(action),
      decider: this.opts.decider,
      signal,
    });
  }

  async run(task: string, externalSignal?: AbortSignal): Promise<SessionResult> {
    const signal = this.controller.signal;
    if (externalSignal) {
      if (externalSignal.aborted) this.controller.abort();
      else {
        this.externalAbort = () => this.controller.abort();
        externalSignal.addEventListener("abort", this.externalAbort, { once: true });
      }
    }

    const maxSteps = Math.max(1, this.opts.maxSteps ?? 25);
    const confirmEnabled = this.opts.confirm !== false;
    const settleMs = Math.max(0, this.opts.settleMs ?? 250);
    const frameTimeoutMs = this.opts.frameTimeoutMs ?? 20_000;

    this.log("session.started", {
      task,
      actor: this.opts.actor.name,
      confirm: confirmEnabled,
      localCommands: this.opts.localCommands !== false,
    });
    this.setStatus("working");

    try {
      // Instant local commands skip the model entirely.
      if (this.opts.localCommands !== false) {
        const local = parseLocalCommand(task);
        if (local) {
          this.log("local.matched", { action: local.action });
          const result = await this.runSingleAction(local.action, task, confirmEnabled, signal, 1);
          if (result.status === "stopped") {
            this.setStatus("stopped");
            return { ok: false, reason: "stopped", steps: 1, history: this.history, decision: "stopped" };
          }
          if (result.status === "error") {
            this.setStatus("error");
            const reason = result.error || "local command failed";
            this.opts.ui?.done?.(`Could not complete local command: ${reason}`);
            this.log("session.finished", { ok: false, reason, steps: 1 });
            return { ok: false, reason, steps: 1, history: this.history, decision: "error" };
          }
          this.setStatus("idle");
          this.opts.ui?.done?.(local.summary);
          this.log("session.finished", { ok: true, reason: "local", steps: 1 });
          return { ok: true, reason: "local", steps: 1, history: this.history, decision: "done" };
        }
      }

      let lastFrameId: number | null = null;
      let denials = 0;
      let lastClickKey = "";
      let clickRepeats = 0;
      for (let step = 1; step <= maxSteps; step += 1) {
        if (signal.aborted) return this.finishStopped(step - 1);

        // ---------- observe ----------
        let frame = this.opts.frames.latest();
        if (!frame) {
          this.log("frame.waiting", { timeoutMs: frameTimeoutMs });
          frame = await this.opts.frames.waitForNext(null, frameTimeoutMs);
          if (!frame) {
            this.setStatus("error");
            this.log("session.finished", { ok: false, reason: "no-frame", steps: step - 1 });
            return { ok: false, reason: "no frame captured", steps: step - 1, history: this.history, decision: "error" };
          }
        }
        lastFrameId = frame.id;
        this.log("frame.observe", { step, frameId: frame.id, width: frame.width, height: frame.height, ageMs: Date.now() - frame.capturedAt });

        // ---------- decide ----------
        const sentAt = Date.now();
        let decision;
        try {
          decision = await this.opts.actor.decide({
            task,
            frame,
            history: [...this.history],
            step,
            signal,
          });
        } catch (err) {
          if (signal.aborted) return this.finishStopped(step - 1);
          const message = err instanceof Error ? err.message : String(err);
          this.log("model.error", { step, error: message });
          this.setStatus("error");
          this.opts.ui?.done?.(`Model error: ${message}`);
          return { ok: false, reason: `model error: ${message}`, steps: step - 1, history: this.history, decision: "error" };
        }
        const action = decision.action;
        this.log("model.decision", {
          step,
          action,
          ttftMs: Math.round(decision.ttftMs),
          totalMs: Math.round(decision.totalMs),
          sendToDecisionMs: Date.now() - sentAt,
        });

        // ---------- done ----------
        if (action.type === "done") {
          if (this.opts.verifyDone) {
            let verdict: { allowed: boolean; result?: string } = { allowed: true };
            try {
              verdict = this.opts.verifyDone(action, [...this.history]);
            } catch {
              verdict = { allowed: true };
            }
            if (!verdict.allowed) {
              const note = verdict.result || "Not verified: call check first.";
              this.log("action.done_refused", { step, summary: action.summary || "", reason: note });
              this.history.push({
                action,
                ok: false,
                error: note,
                sentAt,
                ttftMs: Math.round(decision.ttftMs),
                totalMs: Math.round(decision.totalMs),
                startedAt: Date.now(),
                finishedAt: Date.now(),
              });
              this.setStatus("working");
              continue;
            }
          }
          const record: ActionRecord = {
            action,
            ok: true,
            sentAt,
            ttftMs: Math.round(decision.ttftMs),
            totalMs: Math.round(decision.totalMs),
            startedAt: Date.now(),
            finishedAt: Date.now(),
          };
          this.history.push(record);
          this.log("action.done", { step, summary: action.summary || "" });
          this.setStatus("idle");
          this.opts.ui?.done?.(action.summary || "Task complete.");
          this.log("session.finished", { ok: true, reason: "done", steps: step });
          return { ok: true, reason: "done", steps: step, history: this.history, decision: "done" };
        }

        // ---------- non-executing actions ----------
        if (action.type === "annotate") {
          this.opts.ui?.annotate?.(action);
          this.history.push({ action, ok: true, sentAt, ttftMs: Math.round(decision.ttftMs), totalMs: Math.round(decision.totalMs), startedAt: Date.now(), finishedAt: Date.now() });
          this.log("action.annotate", { step, action });
          continue;
        }
        if (action.type === "wait") {
          const ms = Math.min(10_000, Math.max(0, action.ms ?? 500));
          await abortableSleep(ms, signal);
          this.history.push({ action, ok: true, sentAt, ttftMs: Math.round(decision.ttftMs), totalMs: Math.round(decision.totalMs), startedAt: Date.now() - ms, finishedAt: Date.now() });
          this.log("action.wait", { step, ms });
          if (signal.aborted) return this.finishStopped(step);
          continue;
        }

        // ---------- stuck-loop guard: stop three identical clicks in a row ----------
        const isClickLike = action.type === "click" || action.type === "double_click" || action.type === "right_click";
        if (isClickLike) {
          const key = JSON.stringify([action.type, action.x, action.y, action.button]);
          if (key === lastClickKey) clickRepeats += 1;
          else {
            lastClickKey = key;
            clickRepeats = 1;
          }
          if (clickRepeats >= 3) {
            this.log("loop.stuck", { step, action, repeats: clickRepeats });
            this.setStatus("error");
            const summary = "Stopped: the same click was repeated with no visible progress.";
            this.opts.ui?.done?.(summary);
            this.log("session.finished", { ok: false, reason: "repeated", steps: step });
            return { ok: false, reason: "repeated action without progress", steps: step, history: this.history, decision: "error" };
          }
        } else if (action.type !== "move") {
          lastClickKey = "";
          clickRepeats = 0;
        }

        // ---------- safety gate ----------
        let question = "";
        if (confirmEnabled) {
          const review = await this.reviewFor(action, task, signal);
          if (signal.aborted) return this.finishStopped(step);
          if (review.review) question = review.question;
        }
        if (!question && this.opts.sensitiveActionReview) {
          try {
            const sensitive = await this.opts.sensitiveActionReview(action, [...this.history], signal);
            if (signal.aborted) return this.finishStopped(step);
            if (sensitive.review) question = sensitive.question || "Approve this sensitive action?";
          } catch {
            /* non-fatal: the deterministic gate still applies */
          }
        }
        if (question) {
          this.setStatus("waiting_for_user", question);
          this.log("confirmation.requested", { step, action, question });
          let approved = false;
          try {
            approved = (await this.opts.ui?.confirm?.(question, signal, { action })) === true;
          } catch {
            approved = false;
          }
          this.log("confirmation.result", { step, approved });
          if (signal.aborted) return this.finishStopped(step);
          if (!approved) {
            denials += 1;
            this.history.push({ action, ok: false, error: "denied by user", sentAt, ttftMs: Math.round(decision.ttftMs), totalMs: Math.round(decision.totalMs), startedAt: Date.now(), finishedAt: Date.now() });
            this.setStatus("working");
            if (denials >= 3) {
              this.setStatus("stopped");
              this.opts.ui?.done?.("Stopped after repeated confirmation denials.");
              this.log("session.finished", { ok: false, reason: "denied", steps: step });
              return { ok: false, reason: "denied by user", steps: step, history: this.history, decision: "stopped" };
            }
            continue;
          }
          this.setStatus("working");
        }

        // ---------- execute ----------
        const result = await this.execute(action, signal);
        const finishedAt = Date.now();
        const record: ActionRecord = {
          action,
          ok: result.ok,
          error: result.error,
          capturedAt: frame.capturedAt,
          sentAt,
          ttftMs: Math.round(decision.ttftMs),
          totalMs: Math.round(decision.totalMs),
          startedAt: sentAt,
          finishedAt,
        };
        this.history.push(record);
        this.log("action.executed", {
          step,
          action,
          ok: result.ok,
          error: result.error,
          detail: result.detail,
          execMs: finishedAt - sentAt,
          totalStepMs: finishedAt - frame.capturedAt,
        });
        if (signal.aborted || result.error === "aborted") return this.finishStopped(step);

        // ---------- settle + fetch a post-action observation ----------
        await abortableSleep(settleMs, signal);
        let next = this.opts.frames.latest();
        if (!next || next.id <= (lastFrameId ?? 0)) {
          next = await this.opts.frames.waitForNext(lastFrameId, 3000);
        }
        const newest = this.opts.frames.latest();
        if (newest) lastFrameId = newest.id;
      }

      // Max steps exhausted.
      this.setStatus("stopped");
      this.opts.ui?.done?.("Stopped: step limit reached.");
      this.log("session.finished", { ok: false, reason: "max_steps", steps: maxSteps });
      return { ok: false, reason: "max steps reached", steps: maxSteps, history: this.history, decision: "max_steps" };
    } finally {
      if (externalSignal && this.externalAbort) {
        externalSignal.removeEventListener("abort", this.externalAbort);
      }
    }
  }

  /** Execute one action through a confirmation gate (used by the local fast path). */
  private async runSingleAction(
    action: Action,
    task: string,
    confirmEnabled: boolean,
    signal: AbortSignal,
    step: number,
  ): Promise<{ status: "ok" | "stopped" | "error"; error?: string }> {
    let question = "";
    if (confirmEnabled) {
      const review = await this.reviewFor(action, task, signal);
      if (signal.aborted) return { status: "stopped" };
      if (review.review) question = review.question;
    }
    if (!question && this.opts.sensitiveActionReview) {
      try {
        const sensitive = await this.opts.sensitiveActionReview(action, [...this.history], signal);
        if (signal.aborted) return { status: "stopped" };
        if (sensitive.review) question = sensitive.question || "Approve this sensitive action?";
      } catch {
        /* non-fatal */
      }
    }
    if (question) {
      this.setStatus("waiting_for_user", question);
      const approved = (await this.opts.ui?.confirm?.(question, signal, { action })) === true;
      if (signal.aborted) return { status: "stopped" };
      if (!approved) {
        this.history.push({ action, ok: false, error: "denied by user", startedAt: Date.now(), finishedAt: Date.now() });
        this.setStatus("stopped");
        return { status: "stopped" };
      }
      this.setStatus("working");
    }
    if (action.type === "annotate") {
      this.opts.ui?.annotate?.(action);
      this.history.push({ action, ok: true, startedAt: Date.now(), finishedAt: Date.now() });
      return { status: "ok" };
    }
    const startedAt = Date.now();
    const result = await this.execute(action, signal);
    const finishedAt = Date.now();
    this.history.push({ action, ok: result.ok, error: result.error, startedAt, finishedAt });
    this.log("action.executed", { step, action, ok: result.ok, error: result.error, detail: result.detail, execMs: finishedAt - startedAt, local: true });
    if (signal.aborted || result.error === "aborted") return { status: "stopped" };
    if (!result.ok) return { status: "error", error: result.error || "action failed" };
    return { status: "ok" };
  }

  private async execute(action: Action, signal: AbortSignal): Promise<ExecResult> {
    const x = action.x ?? 0;
    const y = action.y ?? 0;
    try {
      switch (action.type) {
        case "move":
          return await this.opts.executor.move(x, y, signal);
        case "click":
          return await this.opts.executor.click(x, y, action.button ?? "left", 1, signal);
        case "double_click":
          return await this.opts.executor.click(x, y, "left", 2, signal);
        case "right_click":
          return await this.opts.executor.click(x, y, "right", 1, signal);
        case "drag":
          return await this.opts.executor.drag(action.from_x ?? 0, action.from_y ?? 0, action.to_x ?? 0, action.to_y ?? 0, signal);
        case "scroll":
          return await this.opts.executor.scroll(action.x, action.y, action.dx ?? 0, action.dy ?? 0, signal);
        case "type":
          return await this.opts.executor.type(action.text ?? "", signal);
        case "key":
          return await this.opts.executor.key(action.keys ?? [], signal);
        case "launch":
          return await this.opts.executor.launch(action.target ?? "");
        default:
          return { ok: false, error: `unsupported action ${(action as Action).type}` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private finishStopped(steps: number): SessionResult {
    this.setStatus("stopped");
    this.log("session.finished", { ok: false, reason: "stopped", steps });
    return { ok: false, reason: "stopped", steps, history: this.history, decision: "stopped" };
  }
}
