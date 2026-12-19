import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractElementRef,
  freshRefFromMatch,
  verifyElementRef,
} from "../src/core/elementRef";
import type { Action } from "../src/types";

test("element ref: extracts and normalizes action tokens", () => {
  const action: Action = {
    type: "click",
    target: "  Save   changes ",
    window: " win-1 ",
    control: " ctl-2 ",
    x: 120,
    y: 340,
  };
  const ref = extractElementRef(action);
  assert.deepEqual(ref, {
    window: "win-1",
    control: "ctl-2",
    name: "Save changes",
    x: 120,
    y: 340,
  });
  assert.equal(extractElementRef({ type: "click", x: NaN, y: 5 }).x, undefined);
});

test("element ref: verifies identity, tokens, and geometry", () => {
  const pinned = { window: "w1", control: "c1", name: "Save", x: 100, y: 200, width: 40, height: 20 };
  const fresh = { window: "w1", control: "c1", name: "Save", x: 100, y: 200, width: 40, height: 20 };
  assert.deepEqual(verifyElementRef(pinned, fresh), { ok: true, window: "w1", control: "c1" });

  assert.match(verifyElementRef(pinned, { ...fresh, window: "w2" }).error || "", /active window changed/);
  assert.match(verifyElementRef(pinned, { ...fresh, control: "c2" }).error || "", /control changed/);
  assert.match(verifyElementRef(pinned, { ...fresh, name: "Cancel" }).error || "", /control name changed/);
  assert.equal(verifyElementRef(pinned, { ...fresh, name: "Cancel" }, { matchName: false }).ok, true);

  // Fresh tokens are optional unless requireFreshTokens is set.
  assert.equal(verifyElementRef(pinned, { name: "Save" }).ok, true);
  const missing = verifyElementRef(pinned, { name: "Save" }, { requireFreshTokens: true });
  assert.equal(missing.ok, false);
  assert.match(missing.error || "", /token missing/);
  assert.equal(verifyElementRef(pinned, fresh, { requireFreshTokens: true }).ok, true);

  // Process identity changes fail.
  const withProcess = { ...pinned, pid: 42, startTime: 1000 };
  assert.match(verifyElementRef(withProcess, { ...fresh, pid: 43, startTime: 1000 }).error || "", /process changed/);
  assert.match(verifyElementRef(withProcess, { ...fresh, pid: 42, startTime: 1001 }).error || "", /process was replaced/);
  assert.equal(verifyElementRef(withProcess, { ...fresh, pid: 42, startTime: 1000 }).ok, true);

  // Geometry tolerance is 1 px by default.
  assert.equal(verifyElementRef(pinned, { ...fresh, x: 101, y: 201 }).ok, true);
  assert.match(verifyElementRef(pinned, { ...fresh, x: 102 }).error || "", /control moved/);
  assert.match(verifyElementRef(pinned, { ...fresh, y: 203 }).error || "", /control moved/);
  assert.match(verifyElementRef(pinned, { ...fresh, width: 43 }).error || "", /control resized/);
  assert.match(verifyElementRef(pinned, { ...fresh, height: 23 }).error || "", /control resized/);
  assert.equal(verifyElementRef(pinned, { ...fresh, x: 105 }, { rectTolerancePx: 5 }).ok, true);

  // Pinned-only refs fall back to the pinned tokens in the result.
  assert.deepEqual(verifyElementRef(pinned, {}, { matchName: false }), { ok: true, window: "w1", control: "c1" });
});

test("element ref: fresh ref builder drops non-finite geometry", () => {
  const ref = freshRefFromMatch({
    window: " w ",
    control: " c ",
    name: "  Open   file ",
    x: 10,
    y: NaN,
    width: 30,
    height: undefined,
    pid: 99,
  });
  assert.deepEqual(ref, {
    window: "w",
    control: "c",
    name: "Open file",
    x: 10,
    y: undefined,
    width: 30,
    height: undefined,
    pid: 99,
    startTime: undefined,
  });
});
