import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONTROL_MODE,
  checkControlMode,
  classifyAction,
  controlModeInfo,
  modeAllowsSystemTools,
  modeAllowsVisibleInput,
  normalizeControlMode,
  parseControlModeEnv,
} from "../src/core/controlMode";
import type { Action } from "../src/types";

test("control mode: normalization accepts env and UI spellings", () => {
  assert.equal(normalizeControlMode("dry-run"), "dry-run");
  assert.equal(normalizeControlMode(" DRY RUN "), "dry-run");
  assert.equal(normalizeControlMode("preview"), "dry-run");
  assert.equal(normalizeControlMode("guide"), "guide");
  assert.equal(normalizeControlMode("explain"), "guide");
  assert.equal(normalizeControlMode("BG"), "background");
  assert.equal(normalizeControlMode("Drive"), "drive");
  assert.equal(normalizeControlMode("live"), "drive");
  assert.equal(normalizeControlMode(""), null);
  assert.equal(normalizeControlMode("turbo"), null);
  assert.equal(normalizeControlMode(42), null);
  assert.equal(DEFAULT_CONTROL_MODE, "drive");
});

test("control mode: environment parsing defaults to drive and supports dry-run aliases", () => {
  assert.equal(parseControlModeEnv({}), "drive");
  assert.equal(parseControlModeEnv({ OPENDIVE_CONTROL_MODE: "background" }), "background");
  assert.equal(parseControlModeEnv({ OPENDIVE_CONTROL_MODE: "guide" }), "guide");
  assert.equal(parseControlModeEnv({ OPENDIVE_CONTROL_MODE: "nonsense" }), "drive");
  assert.equal(parseControlModeEnv({ OPENDIVE_DRY_RUN: "1" }), "dry-run");
  assert.equal(parseControlModeEnv({ OPENDIVE_DRY_RUN: "true" }), "dry-run");
  assert.equal(parseControlModeEnv({ OPENDIVE_DRY_RUN: "0" }), "drive");
  assert.equal(parseControlModeEnv({ OPENDIVE_DRY_RUN: "on", OPENDIVE_CONTROL_MODE: "drive" }), "dry-run");
});

test("control mode: action classification and mode matrix", () => {
  const click: Action = { type: "click", x: 100, y: 200 };
  const type: Action = { type: "type", text: "hello" };
  const wait: Action = { type: "wait", ms: 100 };
  const label: Action = { type: "annotate", text: "here", x: 500, y: 400 };
  const launch: Action = { type: "launch", target: "brave" };
  const done: Action = { type: "done", summary: "ok" };

  assert.equal(classifyAction(wait), "passive");
  assert.equal(classifyAction(done), "passive");
  assert.equal(classifyAction(label), "overlay");
  assert.equal(classifyAction(launch), "background");
  assert.equal(classifyAction(click), "visible");
  assert.equal(classifyAction(type), "visible");

  for (const mode of ["dry-run", "guide", "background", "drive"] as const) {
    const waitDecision = checkControlMode(mode, wait);
    assert.equal(waitDecision.allowed, true, `${mode} wait`);
    assert.equal(waitDecision.dryRun, false);
  }

  const dryClick = checkControlMode("dry-run", click);
  assert.equal(dryClick.allowed, false);
  assert.equal(dryClick.dryRun, true);
  assert.equal(dryClick.reason, "dry-run");
  assert.match(dryClick.note || "", /Dry run: would/);
  assert.equal(checkControlMode("dry-run", label).allowed, false);
  assert.equal(checkControlMode("dry-run", launch).allowed, false);

  assert.equal(checkControlMode("guide", label).allowed, true);
  const guideClick = checkControlMode("guide", click);
  assert.equal(guideClick.allowed, false);
  assert.equal(guideClick.reason, "guide-only");
  assert.equal(checkControlMode("guide", launch).allowed, false);
  assert.equal(checkControlMode("guide", type).allowed, false);

  assert.equal(checkControlMode("background", label).allowed, true);
  assert.equal(checkControlMode("background", launch).allowed, true);
  const blockedInput = checkControlMode("background", click);
  assert.equal(blockedInput.allowed, false);
  assert.equal(blockedInput.reason, "background-input-blocked");
  assert.equal(checkControlMode("background", type).allowed, false);

  for (const action of [click, type, wait, label, launch, done]) {
    assert.equal(checkControlMode("drive", action).allowed, true);
  }

  assert.equal(modeAllowsSystemTools("dry-run"), false);
  assert.equal(modeAllowsSystemTools("guide"), false);
  assert.equal(modeAllowsSystemTools("background"), true);
  assert.equal(modeAllowsSystemTools("drive"), true);
  assert.equal(modeAllowsVisibleInput("background"), false);
  assert.equal(modeAllowsVisibleInput("drive"), true);

  assert.equal(controlModeInfo("guide").label, "Guide");
  assert.equal(controlModeInfo("dry-run").id, "dry-run");
});
