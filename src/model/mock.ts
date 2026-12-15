/**
 * Deterministic actor for tests and the virtual demo loop: replays a script of
 * actions and finishes with `done` once the script is exhausted.
 */

import { validateAction } from "./schema";
import type { Action, Actor, ActorDecision, ActorRequest } from "../types";

/** Default script: launch a page, settle, interact, finish. */
export const DEFAULT_MOCK_SCRIPT: readonly Action[] = [
  { type: "launch", target: "https://example.com" },
  { type: "wait", ms: 400 },
  { type: "click", x: 500, y: 300 },
  { type: "type", text: "hello from opendive" },
  { type: "done", summary: "Mock task complete." },
];

export class MockActor implements Actor {
  readonly name = "mock";

  private readonly script: Action[];
  private cursor = 0;

  constructor(script?: Action[]) {
    this.script = (script ?? [...DEFAULT_MOCK_SCRIPT]).map((action) => validateAction(action));
  }

  async decide(req: ActorRequest): Promise<ActorDecision> {
    if (req.signal?.aborted) {
      const error = new Error("the request was aborted");
      error.name = "AbortError";
      throw error;
    }

    const action = this.script[this.cursor] ?? {
      type: "done" as const,
      summary: "Mock script exhausted.",
    };
    this.cursor += 1;

    return {
      action,
      rawText: JSON.stringify(action),
      ttftMs: 1,
      totalMs: 2,
      model: this.name,
    };
  }
}