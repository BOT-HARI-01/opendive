import { test } from "node:test";
import assert from "node:assert/strict";
import {
  InputArbiter,
  KILL_SWITCH_WINDOW_MS,
  isEscapeKey,
  pointerMovedByUser,
  stepKillSwitch,
} from "../src/core/killSwitch";

test("kill switch: double Esc within the window kills, non-Esc clears", () => {
  assert.equal(KILL_SWITCH_WINDOW_MS, 1000);
  assert.equal(isEscapeKey("Escape"), true);
  assert.equal(isEscapeKey("Esc"), true);
  assert.equal(isEscapeKey(" escape "), true);
  assert.equal(isEscapeKey("Enter"), false);

  let state = { armedAt: null as number | null };
  let step = stepKillSwitch(state, "a", 1000);
  assert.equal(step.outcome, "ignored");
  assert.deepEqual(step.state, { armedAt: null });

  step = stepKillSwitch(state, "Escape", 2000);
  assert.equal(step.outcome, "armed");
  assert.deepEqual(step.state, { armedAt: 2000 });
  state = step.state;

  // A non-Esc key clears the armed first press.
  step = stepKillSwitch(state, "a", 2300);
  assert.equal(step.outcome, "cleared");
  assert.deepEqual(step.state, { armedAt: null });

  step = stepKillSwitch(step.state, "Escape", 3000);
  assert.equal(step.outcome, "armed");
  step = stepKillSwitch(step.state, "Escape", 4000);
  assert.equal(step.outcome, "killed");
  assert.deepEqual(step.state, { armedAt: null });

  // Beyond the 1 s window the second press re-arms instead of killing.
  step = stepKillSwitch({ armedAt: 5000 }, "Escape", 6001);
  assert.equal(step.outcome, "armed");
  assert.deepEqual(step.state, { armedAt: 6001 });

  // A backwards clock cannot kill.
  step = stepKillSwitch({ armedAt: 5000 }, "Escape", 4500);
  assert.equal(step.outcome, "armed");
});

test("input arbiter: idle input never interrupts", () => {
  const arbiter = new InputArbiter();
  assert.equal(arbiter.isBusy, false);
  assert.equal(arbiter.noteUserInput("key", 100).interrupt, false);
  assert.equal(arbiter.noteUserInput("scroll", 100).interrupt, false);
  assert.equal(arbiter.noteUserInput("click", 100, { x: 0, y: 0 }).interrupt, false);
  assert.equal(arbiter.noteUserInput("move", 100, { x: 0, y: 0 }).interrupt, false);
});

test("input arbiter: user keys, scroll, clicks, and pointer movement interrupt active batches", () => {
  const arbiter = new InputArbiter({ tolerancePx: 20, moveWindowMs: 250, moveLimit: 3 });
  arbiter.beginAgentInput();
  assert.equal(arbiter.isBusy, true);
  assert.equal(arbiter.noteUserInput("key", 100).reason, "user-key");
  assert.equal(arbiter.noteUserInput("scroll", 100).reason, "user-scroll");
  assert.equal(arbiter.noteUserInput("click", 100).reason, "user-click");

  // No expected pointer means move bursts still interrupt after the limit.
  assert.equal(arbiter.noteUserInput("move", 100, { x: 10, y: 10 }).interrupt, false);
  assert.equal(arbiter.noteUserInput("move", 200, { x: 11, y: 10 }).interrupt, false);
  assert.equal(arbiter.noteUserInput("move", 300, { x: 12, y: 10 }).reason, "user-pointer-burst");

  // Old moves age out of the burst window.
  assert.equal(arbiter.noteUserInput("move", 1000, { x: 12, y: 10 }).interrupt, false);
  assert.equal(arbiter.noteUserInput("move", 1250, { x: 12, y: 10 }).interrupt, false);
  // The move at 1000 is now more than 250 ms old, so 1400 is only the second move.
  assert.equal(arbiter.noteUserInput("move", 1400, { x: 12, y: 10 }).interrupt, false);
  // 1250, 1400, and 1500 are three moves inside the window.
  assert.equal(arbiter.noteUserInput("move", 1500, { x: 12, y: 10 }).reason, "user-pointer-burst");

  // With an expected pointer, a jump away interrupts immediately.
  arbiter.noteAgentPointer(500, 500);
  assert.deepEqual(arbiter.agentPointer, { x: 500, y: 500 });
  assert.equal(arbiter.noteUserInput("move", 2000, { x: 510, y: 500 }).interrupt, false);
  assert.equal(arbiter.noteUserInput("move", 2001, { x: 600, y: 500 }).reason, "user-pointer-move");

  arbiter.noteAgentPointer(NaN, 10);
  assert.deepEqual(arbiter.agentPointer, { x: 500, y: 500 });

  arbiter.endAgentInput();
  assert.equal(arbiter.isBusy, false);
  assert.equal(arbiter.agentPointer, null);
  assert.equal(arbiter.noteUserInput("key", 3000).interrupt, false);
});

test("input arbiter: pointer tolerance helper", () => {
  assert.equal(pointerMovedByUser(null, { x: 1, y: 2 }), false);
  assert.equal(pointerMovedByUser({ x: 100, y: 100 }, { x: 110, y: 100 }, 20), false);
  assert.equal(pointerMovedByUser({ x: 100, y: 100 }, { x: 130, y: 100 }, 20), true);
});
