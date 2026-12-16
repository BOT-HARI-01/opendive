import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";
import {
  buildApprovalPreview,
  planApprovalPreview,
  previewTargetForAction,
  type PreviewImageOps,
} from "../src/core/preview";
import {
  assessRisk,
  assessSemanticRisk,
  DANGEROUS_CHORDS,
  isSemanticRiskyLabel,
  requiresConfirmation,
  semanticLabelFor,
} from "../src/core/policy";
import {
  actionNeedsReview,
  nearestGridControl,
  needsDecider,
  resolveSemanticContext,
  reviewAction,
} from "../src/core/review";
import {
  createDecider,
  JevDecider,
  JEV_OPENROUTER_MODEL,
  LocalHeuristicDecider,
  OPENROUTER_DEFAULT_BASE_URL,
  StructuredLlmDecider,
  TYPESAFE_DEFAULT_BASE_URL,
  type Decider,
  type DeciderQuestion,
} from "../src/core/decider";
import {
  classifyClaim,
  evaluateCompletion,
  isMutatingAction,
  questionIsSimpleDiff,
  verifyDoneClaim,
} from "../src/core/verifier";
import {
  createStreamLineParser,
  dispatchStreamingPlan,
  isMajorPlanChange,
  parseStreamedPlannerText,
} from "../src/core/streamPlanner";
import { STREAM_PLANNER_SYSTEM_PROMPT, buildPlannerUserPrompt } from "../src/model/streamPlanner";
import { AgentSession, type FrameProvider } from "../src/core/session";
import { parseLiveLine } from "../src/core/liveCommands";
import { ocrLabelAt, type OcrWord } from "../src/core/ocr";
import type {
  Action,
  ActionRecord,
  Actor,
  ActorDecision,
  ActorRequest,
  Executor,
  Frame,
} from "../src/types";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function makeFrame(id = 1): Frame {
  return { id, jpeg: JPEG, width: 1280, height: 800, capturedAt: Date.now() };
}

class ScriptedActor implements Actor {
  readonly name = "scripted";
  calls: ActorRequest[] = [];
  private index = 0;
  constructor(private readonly script: Action[]) {}
  async decide(req: ActorRequest): Promise<ActorDecision> {
    this.calls.push(req);
    const action = this.script[Math.min(this.index, this.script.length - 1)] ?? { type: "done" as const };
    this.index += 1;
    return { action, ttftMs: 3, totalMs: 7, model: "scripted" };
  }
}

class StaticFrames implements FrameProvider {
  private id = 0;
  latest(): Frame | null {
    return makeFrame(this.id);
  }
  async waitForNext(_afterId: number | null): Promise<Frame | null> {
    this.id += 1;
    return makeFrame(this.id);
  }
}

function makeExecutor(): Executor {
  const ok = async () => ({ ok: true });
  return {
    move: ok,
    click: ok,
    drag: ok,
    scroll: ok,
    type: ok,
    key: ok,
    launch: ok,
  };
}

async function* chunks(list: string[]): AsyncGenerator<string> {
  for (const item of list) yield item;
}

// ---------------------------------------------------------------------------
// Approval preview: geometry, builder, action targets
// ---------------------------------------------------------------------------

test("preview: plan crops around points and boxes with clamped highlights", () => {
  const point = planApprovalPreview({ width: 1280, height: 800 }, { x: 500, y: 500 }, 320);
  assert.ok(point);
  assert.equal(point.width, 320);
  assert.equal(point.height, 200);
  assert.ok(Math.abs(point.crop.w / point.crop.h - 1.6) < 0.05);
  assert.ok(point.crop.x >= 0 && point.crop.y >= 0);
  assert.ok(point.crop.x + point.crop.w <= 1280 && point.crop.y + point.crop.h <= 800);
  assert.equal(point.highlight.w, 18);
  assert.equal(point.highlight.h, 18);
  assert.ok(Math.abs(point.highlight.x + 9 - 160) <= 1);
  assert.ok(Math.abs(point.highlight.y + 9 - 100) <= 1);

  const corner = planApprovalPreview({ width: 1280, height: 800 }, { x: 0, y: 0 }, 320);
  assert.ok(corner);
  assert.equal(corner.crop.x, 0);
  assert.equal(corner.crop.y, 0);
  assert.ok(corner.highlight.x >= 0 && corner.highlight.y >= 0);
  assert.ok(corner.highlight.x + corner.highlight.w <= corner.width);
  assert.ok(corner.highlight.y + corner.highlight.h <= corner.height);

  const box = planApprovalPreview({ width: 1280, height: 800 }, { box: [400, 300, 600, 500] }, 320);
  assert.ok(box);
  assert.ok(box.highlight.w > detailExpectedBoxW(box), "box highlight should span the target");
  assert.ok(box.highlight.h >= 80);
  assert.ok(box.highlight.x >= 0 && box.highlight.x + box.highlight.w <= 320);
  assert.ok(box.highlight.y >= 0 && box.highlight.y + box.highlight.h <= 200);
  assert.ok(Math.abs(box.highlight.x + box.highlight.w / 2 - 160) <= 2);
  assert.ok(Math.abs(box.highlight.y + box.highlight.h / 2 - 100) <= 2);

  assert.equal(planApprovalPreview({ width: 8, height: 8 }, { x: 500, y: 500 }), null);
  assert.equal(planApprovalPreview({ width: 1280, height: 800 }, {}), null);
});

function detailExpectedBoxW(plan: { crop: { w: number }; width: number }): number {
  // The 200 wide grid box is about 31 percent of the crop; at least 80 px wide.
  return plan.crop.w > 0 ? 80 : 0;
}

function fakePreviewOps(dataUrl = "data:image/jpeg;base64,AAAA"): PreviewImageOps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    size: () => ({ width: 1280, height: 800 }),
    crop: (_jpeg, rect) => {
      calls.push(`crop:${rect.x},${rect.y},${rect.w},${rect.h}`);
      return Buffer.from("cropped");
    },
    resize: (_jpeg, width, height) => {
      calls.push(`resize:${width}x${height}`);
      return Buffer.from("resized");
    },
    encodeJpeg: (_jpeg, quality) => {
      calls.push(`encode:${quality}`);
      return dataUrl;
    },
  };
}

test("preview: builder uses injected image ops, labels, and rejects bad output", () => {
  const ops = fakePreviewOps();
  const built = buildApprovalPreview(ops, JPEG, { x: 500, y: 500, label: "  Send   message  " }, { patchWidth: 320, quality: 60 });
  assert.ok(built);
  assert.equal(built.dataUrl, "data:image/jpeg;base64,AAAA");
  assert.equal(built.width, 320);
  assert.equal(built.height, 200);
  assert.equal(built.sourceWidth, 1280);
  assert.equal(built.sourceHeight, 800);
  assert.equal(built.label, "Send message");
  assert.deepEqual(ops.calls, ["crop:461,288,358,224", "resize:320x200", "encode:60"]);

  const longLabel = buildApprovalPreview(fakePreviewOps(), JPEG, { x: 500, y: 500, label: "x".repeat(80) });
  assert.ok(longLabel);
  assert.equal(longLabel.label?.length, 48);

  assert.equal(buildApprovalPreview(fakePreviewOps("data:image/png;base64,AAAA"), JPEG, { x: 1, y: 1 }), null);
  assert.equal(buildApprovalPreview(fakePreviewOps(), JPEG, { x: 1, y: 1 }, { maxDataUrlLength: 8 }), null);
  assert.equal(buildApprovalPreview(fakePreviewOps(), Buffer.alloc(0), { x: 1, y: 1 }), null);

  const broken: PreviewImageOps = {
    size: () => ({ width: 1280, height: 800 }),
    crop: () => {
      throw new Error("decode failed");
    },
    resize: () => Buffer.from("x"),
    encodeJpeg: () => "data:image/jpeg;base64,AAAA",
  };
  assert.equal(buildApprovalPreview(broken, JPEG, { x: 1, y: 1 }), null);
});

test("preview: action target extraction covers clicks boxes and drags", () => {
  assert.deepEqual(previewTargetForAction({ type: "click", x: 500, y: 250 }, "Send"), {
    x: 500,
    y: 250,
    box: null,
    label: "Send",
  });
  const boxed = previewTargetForAction({ type: "click", x: 200, y: 300, box: [100, 200, 300, 400] });
  assert.ok(boxed);
  assert.deepEqual(boxed.box, [100, 200, 300, 400]);
  assert.equal(boxed.label, undefined);
  const targetOnly = previewTargetForAction({ type: "click", target: "Continue" });
  assert.equal(targetOnly, null);
  const drag = previewTargetForAction({ type: "drag", from_x: 100, from_y: 200, to_x: 900, to_y: 700 });
  assert.ok(drag);
  assert.equal(drag.x, 100);
  assert.equal(drag.label, "drag");
  assert.equal(previewTargetForAction({ type: "type", text: "hello" }), null);
  const parsed = parseLiveLine("click box 100 200 300 400");
  assert.ok(parsed && parsed.kind === "action");
  assert.deepEqual(previewTargetForAction(parsed.action)?.box, [100, 200, 300, 400]);
});

// ---------------------------------------------------------------------------
// Semantic risk and shared review
// ---------------------------------------------------------------------------

test("policy: semantic labels and dangerous chords require review", () => {
  assert.equal(isSemanticRiskyLabel("Send"), true);
  assert.equal(isSemanticRiskyLabel("Delete account"), true);
  assert.equal(isSemanticRiskyLabel("Reset"), true);
  assert.equal(isSemanticRiskyLabel("Reset all"), true);
  assert.equal(isSemanticRiskyLabel("Open settings"), false);
  assert.equal(isSemanticRiskyLabel("Continue"), false);
  assert.equal(DANGEROUS_CHORDS.has("shift+delete"), true);
  assert.equal(DANGEROUS_CHORDS.has("alt+f4"), true);

  const sendClick = assessRisk({ type: "click", x: 500, y: 500 }, "open settings", [], { label: "Send" });
  assert.equal(sendClick.risky, true);
  assert.equal(sendClick.kind, "semantic-click");
  assert.match(sendClick.question, /Send/);
  assert.equal(requiresConfirmation({ type: "click", x: 500, y: 500 }, "open settings", [], { label: "Send" }), true);

  const ocrClick = assessRisk({ type: "click", x: 120, y: 110 }, "open settings", [], { ocrLabel: "Delete" });
  assert.equal(ocrClick.risky, true);
  assert.equal(ocrClick.kind, "semantic-click");
  assert.equal(semanticLabelFor({ type: "click", x: 1, y: 1 }, { ocrLabel: "Delete" }), "Delete");

  const deleteChord = assessRisk({ type: "key", keys: ["Shift", "Delete"] }, "open settings", []);
  assert.equal(deleteChord.risky, true);
  assert.equal(deleteChord.kind, "dangerous-chord");
  assert.equal(assessRisk({ type: "key", keys: ["Alt", "F4"] }, "open settings", []).risky, true);
  assert.equal(assessRisk({ type: "key", keys: ["ctrl", "c"] }, "open settings", []).risky, false);

  // Existing click-after-typing heuristic stays first and keeps its kind.
  const typed: ActionRecord[] = [{ action: { type: "type", text: "draft" }, ok: true }];
  const afterTyping = assessRisk({ type: "click", target: "Save", x: 1, y: 1 }, "delete the draft", typed);
  assert.equal(afterTyping.risky, true);
  assert.equal(afterTyping.kind, "risky-click");
  assert.equal(assessSemanticRisk({ type: "click", x: 1, y: 1 }, { label: "Cancel" }), null);
});

test("ocr: nearest label lookup supplies semantic context for a grid point", () => {
  const words: OcrWord[] = [
    { text: "Delete", x: 100, y: 50, width: 60, height: 20, conf: 92, block: 1, par: 1, line: 1 },
  ];
  const geom = { width: 1000, height: 500, offsetX: 0, offsetY: 0 };
  const hit = ocrLabelAt(words, 120, 110, geom, 30);
  assert.ok(hit);
  assert.equal(hit.text, "Delete");
  assert.deepEqual(hit.box, [100, 100, 160, 140]);
  assert.equal(ocrLabelAt(words, 800, 800, geom, 30), null);
  assert.equal(ocrLabelAt([], 120, 110, geom, 30), null);
});

test("review: semantic labels, coordinate boxes, and decider gating", async () => {
  const boxes = [
    { box: [450, 450, 550, 550], name: "Send", role: "push button", window: "w1", control: "c1" },
    { box: [50, 50, 90, 90], name: "Cancel", role: "push button", window: "w1", control: "c2" },
  ];
  const nearest = nearestGridControl({ type: "click", x: 500, y: 500 }, boxes, 18);
  assert.ok(nearest);
  assert.equal(nearest.name, "Send");
  assert.equal(nearestGridControl({ type: "click", x: 900, y: 900 }, boxes, 18), null);
  assert.equal(nearestGridControl({ type: "type", text: "x" }, boxes, 18), null);

  const resolved = resolveSemanticContext({ type: "click", x: 500, y: 500 }, boxes, {});
  assert.equal(resolved.meta.label, "Send");
  assert.equal(resolved.meta.role, "push button");
  assert.equal(boxes[0].control, "c1");

  const semanticReview = await reviewAction({
    action: { type: "click", x: 500, y: 500 },
    task: "open settings",
    history: [],
    gridBoxes: boxes,
  });
  assert.equal(semanticReview.review, true);
  assert.equal(semanticReview.kind, "semantic");
  assert.equal(semanticReview.label, "Send");
  assert.match(semanticReview.question, /Send/);

  const raw: Action = { type: "click", x: 500, y: 500 };
  const far = await reviewAction({
    action: raw,
    task: "open settings",
    history: [],
    gridBoxes: [{ box: [0, 0, 100, 100], name: "Far" }],
  });
  assert.equal(far.review, true);
  assert.equal(far.kind, "coordinate");
  assert.equal(far.reason, "no-accessible-control");

  // Labelled/target clicks are not coordinate-reviewed, still allowing decider escalation later.
  assert.equal(
    (
      await reviewAction({
        action: { type: "click", target: "Save", x: 500, y: 500 },
        task: "open settings",
        history: [],
        gridBoxes: [{ box: [0, 0, 100, 100] }],
      })
    ).review,
    false,
  );

  const typed: ActionRecord[] = [{ action: { type: "type", text: "hello" }, ok: true }];
  assert.equal(needsDecider({ type: "click", target: "Continue" }, typed, { label: "Continue" }), true);
  assert.equal(needsDecider({ type: "click", target: "Continue" }, [], { label: "Continue" }), false);
  assert.equal(needsDecider({ type: "click", target: "Settings" }, typed, { label: "Settings" }), false);
  assert.equal(needsDecider({ type: "type", text: "x" }, typed, { label: "Continue" }), false);

  let calls = 0;
  const high: Decider = {
    name: "stub",
    backend: "stub",
    async answer(_q: DeciderQuestion) {
      calls += 1;
      return { answer: true, confidence: 0.9, backend: "stub", latencyMs: 0 };
    },
  };
  const escalated = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: high,
  });
  assert.equal(calls, 1);
  assert.equal(escalated.review, true);
  assert.equal(escalated.kind, "decider");
  assert.equal(escalated.label, "Continue");

  let benignCalls = 0;
  const benignDecider: Decider = {
    name: "stub",
    backend: "stub",
    async answer() {
      benignCalls += 1;
      return { answer: true, confidence: 0.99, backend: "stub", latencyMs: 0 };
    },
  };
  const benign = await actionNeedsReview({
    action: { type: "click", target: "Settings", x: 10, y: 10 },
    task: "open settings",
    history: [],
    decider: benignDecider,
  });
  assert.equal(benign, false);
  assert.equal(benignCalls, 0);

  const lowConfidence = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: {
      name: "stub",
      backend: "stub",
      async answer() {
        return { answer: true, confidence: 0.3, backend: "stub", latencyMs: 0 };
      },
    },
  });
  assert.equal(lowConfidence.review, true);
  assert.equal(lowConfidence.kind, "decider");
  assert.match(lowConfidence.reason, /not confident|confidence/);

  const failing = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: {
      name: "stub",
      backend: "stub",
      async answer() {
        throw new Error("decider offline");
      },
    },
  });
  assert.equal(failing.review, true);
  assert.equal(failing.kind, "decider");
  assert.match(failing.reason, /decider unavailable/);

  const errorAnswer = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: {
      name: "stub",
      backend: "stub",
      async answer() {
        return { answer: true, confidence: 0.99, backend: "stub", latencyMs: 0, error: "timeout" };
      },
    },
  });
  assert.equal(errorAnswer.review, true);
  assert.equal(errorAnswer.kind, "decider");

  const confidentBenign = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: {
      name: "stub",
      backend: "stub",
      async answer() {
        return { answer: false, confidence: 0.95, backend: "stub", latencyMs: 0 };
      },
    },
  });
  assert.equal(confidentBenign.review, false);

  // Confident local heuristics allow benign clicks while ambiguous typed clicks escalate.
  const localDecider = new LocalHeuristicDecider();
  const localBenign = await reviewAction({
    action: { type: "click", target: "Settings", x: 10, y: 10 },
    task: "open settings",
    history: typed,
    decider: localDecider,
  });
  assert.equal(localBenign.review, false);
  const localAmbiguous = await reviewAction({
    action: { type: "click", target: "Continue", x: 500, y: 500 },
    task: "open settings",
    history: typed,
    decider: localDecider,
  });
  assert.equal(localAmbiguous.review, true);
  assert.equal(localAmbiguous.kind, "decider");
});

// ---------------------------------------------------------------------------
// Typed decider backends and fallback
// ---------------------------------------------------------------------------

test("decider: local heuristics answer risk, completion, and addressing questions", async () => {
  const local = new LocalHeuristicDecider();
  const risk = await local.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Send" } });
  assert.equal(risk.answer, true);
  assert.equal(risk.backend, "local");
  assert.ok(risk.confidence > 0.5);
  assert.equal(
    (await local.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Continue", typedRecently: true } }))
      .answer,
    true,
  );
  assert.equal(
    (await local.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Settings" } })).answer,
    false,
  );

  assert.equal(
    (await local.answer({ name: "completion", kind: "predicate", instructions: "done?", facts: { changed: true } })).answer,
    true,
  );
  assert.equal(
    (await local.answer({ name: "completion", kind: "predicate", instructions: "done?", facts: { actionFailed: true } }))
      .answer,
    false,
  );
  assert.equal(
    (await local.answer({ name: "completion", kind: "choice", instructions: "done?", options: ["yes", "no"], facts: { changed: true } }))
      .answer,
    "yes",
  );

  assert.equal(
    (await local.answer({ name: "addressing", kind: "predicate", instructions: "for me?", facts: { transcript: "Opendive open settings" } }))
      .answer,
    true,
  );
  assert.equal(
    (
      await local.answer({
        name: "addressing",
        kind: "predicate",
        instructions: "for me?",
        facts: { transcript: "Opendive open settings", background: true },
      })
    ).answer,
    false,
  );

  const choice = await local.answer({
    name: "pick",
    kind: "choice",
    instructions: "pick",
    options: ["alpha", "beta"],
    facts: { choice: "beta" },
  });
  assert.equal(choice.answer, "beta");
});

test("decider: structured LLM asks strict JSON and falls back on errors", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown> });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"answer":true,"confidence":0.91}' } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const structured = new StructuredLlmDecider({
    apiKey: "llm-key",
    baseURL: "https://llm.example/v1/",
    model: "worker",
    timeoutMs: 500,
    fetchImpl,
  });
  const answer = await structured.answer({
    name: "risk",
    kind: "predicate",
    instructions: "is this risky?",
    facts: { label: "Send" },
  });
  assert.equal(answer.answer, true);
  assert.equal(answer.confidence, 0.91);
  assert.equal(answer.backend, "structured");
  const request = requests[0];
  assert.equal(request.url, "https://llm.example/v1/chat/completions");
  assert.equal(request.body.model, "worker");
  assert.equal((request.body.response_format as { type?: string })?.type, "json_object");
  assert.equal((request.body.messages as unknown[])?.length, 2);

  const badJson = new StructuredLlmDecider({
    apiKey: "llm-key",
    baseURL: "https://llm.example/v1",
    model: "worker",
    timeoutMs: 500,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 })) as unknown as typeof fetch,
  });
  const fallback = await badJson.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Send" } });
  assert.equal(fallback.answer, true);
  assert.equal(fallback.backend, "fallback:local");
  assert.match(String(fallback.error), /non-JSON/);

  const httpError = new StructuredLlmDecider({
    apiKey: "llm-key",
    baseURL: "https://llm.example/v1",
    model: "worker",
    timeoutMs: 500,
    fetchImpl: (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
  });
  const fallbackHttp = await httpError.answer({
    name: "completion",
    kind: "predicate",
    instructions: "done?",
    facts: { changed: true },
  });
  assert.equal(fallbackHttp.answer, true);
  assert.equal(fallbackHttp.backend, "fallback:local");
  assert.match(String(fallbackHttp.error), /HTTP 500/);

  const choiceRejected = new StructuredLlmDecider({
    apiKey: "llm-key",
    baseURL: "https://llm.example/v1",
    model: "worker",
    timeoutMs: 500,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"answer":"gamma","confidence":0.9}' } }] }), {
        status: 200,
      })) as unknown as typeof fetch,
  });
  const choiceFallback = await choiceRejected.answer({
    name: "pick",
    kind: "choice",
    instructions: "pick",
    options: ["alpha", "beta"],
  });
  assert.equal(choiceFallback.answer, "alpha");
  assert.equal(choiceFallback.backend, "fallback:local");
});

test("decider: timeouts fall back locally and unconfigured backends never hit the network", async () => {
  let calls = 0;
  const hangingFetch = (async () => {
    calls += 1;
    return await new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  const slow = new StructuredLlmDecider({
    apiKey: "llm-key",
    baseURL: "https://llm.example/v1",
    model: "worker",
    timeoutMs: 60,
    fetchImpl: hangingFetch,
  });
  const started = Date.now();
  const timedOut = await slow.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Send" } });
  assert.equal(calls, 1);
  assert.ok(Date.now() - started >= 45);
  assert.equal(timedOut.backend, "fallback:local");
  assert.match(String(timedOut.error), /timeout/);
  assert.equal(timedOut.answer, true);

  let unconfiguredFetch = 0;
  const noKey = new JevDecider({
    mode: "systemone",
    apiKey: "",
    fetchImpl: (async () => {
      unconfiguredFetch += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch,
  });
  const unconfigured = await noKey.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Send" } });
  assert.equal(unconfiguredFetch, 0);
  assert.equal(unconfigured.answer, true);
  assert.equal(unconfigured.backend, "fallback:local");
  assert.match(String(unconfigured.error), /not configured/);

  const created = createDecider({ backend: "local" });
  assert.equal(created.backend, "local");
  const structuredMissing = createDecider({ backend: "structured", timeoutMs: 500 });
  assert.equal(structuredMissing.backend, "local");
});

test("decider: Jev System One and OpenRouter modes use their documented endpoints", async () => {
  const requests: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
  const jevFetch = (async (url: unknown, init?: RequestInit) => {
    requests.push({
      url: String(url),
      auth: String((init?.headers as Record<string, string>)?.authorization || ""),
      body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ answer: true, confidence: 0.84 }), { status: 200 });
  }) as unknown as typeof fetch;

  const systemone = new JevDecider({
    mode: "systemone",
    apiKey: "ts-key",
    baseURL: "https://api.typesafe.example/v1/",
    fetchImpl: jevFetch,
  });
  const answer = await systemone.answer({
    name: "risk",
    kind: "predicate",
    instructions: "is this consequential?",
    input: "Send",
    facts: { label: "Send" },
  });
  assert.equal(answer.answer, true);
  assert.equal(answer.confidence, 0.84);
  assert.equal(answer.backend, "jev");
  assert.equal(requests[0].url, "https://api.typesafe.example/v1/systemone");
  assert.equal(requests[0].auth, "Bearer ts-key");
  assert.equal(requests[0].body.question, "is this consequential?");
  assert.equal(requests[0].body.kind, "predicate");
  assert.equal(requests[0].body.input, "Send");

  const openrouter = new JevDecider({
    mode: "openrouter",
    apiKey: "or-key",
    fetchImpl: (async (url: unknown, init?: RequestInit) => {
      requests.push({
        url: String(url),
        auth: String((init?.headers as Record<string, string>)?.authorization || ""),
        body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"answer":false,"confidence":0.77}' } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch,
  });
  const orAnswer = await openrouter.answer({ name: "risk", kind: "predicate", instructions: "risky?", facts: { label: "Cancel" } });
  assert.equal(orAnswer.answer, false);
  assert.equal(orAnswer.backend, "openrouter-jev");
  assert.equal(requests[1].url, `${OPENROUTER_DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(requests[1].body.model, JEV_OPENROUTER_MODEL);
  assert.equal(requests[1].auth, "Bearer or-key");

  const created = createDecider({
    backend: "openrouter-jev",
    openrouterApiKey: "or-key",
    timeoutMs: 200,
    fetchImpl: jevFetch,
  });
  assert.equal(created.backend, "openrouter-jev");
  const createdJev = createDecider({
    backend: "jev",
    typesafeApiKey: "ts-key",
    timeoutMs: 200,
    fetchImpl: jevFetch,
  });
  assert.equal(createdJev.backend, "jev");
  assert.equal(TYPESAFE_DEFAULT_BASE_URL, "https://api.typesafe.ai/v1");
});

// ---------------------------------------------------------------------------
// Done verifier and completion facts
// ---------------------------------------------------------------------------

function gray(width = 20, height = 20, fill = 100): { data: Uint8Array; width: number; height: number } {
  return { data: new Uint8Array(width * height).fill(fill), width, height };
}

function paint(img: { data: Uint8Array; width: number; height: number }, pixels: number, value = 200) {
  for (let i = 0; i < pixels; i += 1) img.data[i] = value;
  return img;
}

test("verifier: completion evaluation compares frames and accessible controls", () => {
  assert.equal(isMutatingAction("click"), true);
  assert.equal(isMutatingAction("type"), true);
  assert.equal(isMutatingAction("key"), true);
  assert.equal(isMutatingAction("launch"), true);
  assert.equal(isMutatingAction("scroll"), false);
  assert.equal(isMutatingAction("move"), false);
  assert.equal(isMutatingAction("annotate"), false);
  assert.equal(isMutatingAction("done"), false);

  const same = evaluateCompletion({
    before: gray(),
    after: gray(),
    sinceActionMs: 1200,
    checkedSinceAction: true,
    lastAction: { type: "click", ok: true },
  });
  assert.equal(same.changed, false);
  assert.equal(same.verdict, "unchanged");
  assert.equal(same.hasEvidence, false);
  assert.equal(same.verified, true);
  assert.ok(same.facts.some((f) => /Frame unchanged/.test(f)));
  assert.ok(same.facts.some((f) => /check\(\) ran/.test(f)));

  const changed = evaluateCompletion({
    before: gray(),
    after: paint(gray(), 10),
    sinceActionMs: 450,
    checkedSinceAction: true,
    lastAction: { type: "click", ok: true, summary: "click at (500, 500)" },
  });
  assert.equal(changed.changed, true);
  assert.equal(changed.verdict, "changed");
  assert.equal(changed.hasEvidence, true);
  assert.ok(changed.diff);
  assert.ok(changed.diff.mean > 0);
  assert.ok(changed.diff.fraction > 0);
  assert.ok(changed.diff.box);
  assert.ok(changed.facts.some((f) => /Frame changed/.test(f)));

  const beforeControls = [
    { name: "Open", role: "push button", window: "w", control: "c1" },
    { name: "Old", role: "push button", window: "w", control: "c2" },
  ];
  const afterControls = [
    { name: "Open", role: "push button", window: "w", control: "c1" },
    { name: "Save", role: "push button", window: "w", control: "c3" },
  ];
  const added = evaluateCompletion({
    before: gray(),
    after: gray(),
    beforeControls,
    afterControls,
    sinceActionMs: 500,
    checkedSinceAction: true,
    lastAction: { type: "click", ok: true },
  });
  assert.equal(added.changed, false);
  assert.equal(added.verdict, "controls-added");
  assert.deepEqual(added.controls.added, ["Save"]);
  assert.deepEqual(added.controls.removed, ["Old"]);
  assert.deepEqual(added.controls.kept, ["Open"]);
  assert.equal(added.hasEvidence, true);
  assert.ok(added.facts.some((f) => /Accessible controls 2 before, 2 after/.test(f)));

  const removedOnly = evaluateCompletion({
    before: gray(),
    after: gray(),
    beforeControls,
    afterControls: [beforeControls[0]],
    sinceActionMs: 100,
    checkedSinceAction: true,
    lastAction: { type: "type", ok: true },
  });
  assert.equal(removedOnly.verdict, "controls-removed");
  assert.deepEqual(removedOnly.controls.removed, ["Old"]);

  const resized = evaluateCompletion({
    before: gray(20, 20),
    after: gray(21, 20),
    sinceActionMs: 100,
    checkedSinceAction: true,
    lastAction: { type: "click", ok: true },
  });
  assert.equal(resized.changed, true);
  assert.equal(resized.verdict, "changed");
  assert.ok(resized.facts.some((f) => /size changed/.test(f)));

  const failed = evaluateCompletion({
    before: gray(),
    after: gray(),
    sinceActionMs: 100,
    checkedSinceAction: false,
    lastAction: { type: "click", ok: false },
  });
  assert.equal(failed.verdict, "action-failed");

  const noAction = evaluateCompletion({
    before: null,
    after: null,
    sinceActionMs: null,
    checkedSinceAction: false,
    lastAction: null,
  });
  assert.equal(noAction.verdict, "no-action");
  assert.ok(noAction.facts.some((f) => /No mutating action/.test(f)));
});

test("verifier: done claims are gated until evidence or an honest failure report", () => {
  assert.equal(classifyClaim("Task done"), "success");
  assert.equal(classifyClaim("Could not find the target"), "failure");
  assert.equal(classifyClaim("Opening the menu"), "neutral");

  const last = { type: "click" as const, ok: true };
  assert.equal(verifyDoneClaim({ claim: "Done", lastAction: null, hasEvidence: false, checkedSinceAction: false }).allowed, true);

  const failedNoEvidence = verifyDoneClaim({
    claim: "Done",
    lastAction: { type: "click", ok: false },
    hasEvidence: false,
    checkedSinceAction: false,
  });
  assert.equal(failedNoEvidence.allowed, false);
  assert.match(failedNoEvidence.result, /last action failed/);

  const unchecked = verifyDoneClaim({ claim: "Submitted", lastAction: last, hasEvidence: false, checkedSinceAction: false });
  assert.equal(unchecked.allowed, false);
  assert.match(unchecked.result, /Call check\(question\) first/);

  const checkedNoChange = verifyDoneClaim({ claim: "Submitted", lastAction: last, hasEvidence: false, checkedSinceAction: true });
  assert.equal(checkedNoChange.allowed, false);
  assert.match(checkedNoChange.result, /changed=false/);

  const verified = verifyDoneClaim({ claim: "Submitted", lastAction: last, hasEvidence: true, checkedSinceAction: false });
  assert.equal(verified.allowed, true);
  assert.equal(verified.warning, "");

  const honestFailure = verifyDoneClaim({
    claim: "The click failed, nothing changed",
    lastAction: last,
    hasEvidence: false,
    checkedSinceAction: false,
  });
  assert.equal(honestFailure.allowed, true);
  assert.match(honestFailure.warning, /no visible change/);

  const honestFailureWithChange = verifyDoneClaim({
    claim: "That failed",
    lastAction: last,
    hasEvidence: true,
    checkedSinceAction: true,
  });
  assert.equal(honestFailureWithChange.allowed, true);
  assert.equal(honestFailureWithChange.warning, "");

  const neutral = verifyDoneClaim({
    claim: "Looking at the screen",
    lastAction: last,
    hasEvidence: false,
    checkedSinceAction: false,
  });
  assert.equal(neutral.allowed, true);
  assert.match(neutral.result, /Shown with warning/);

  assert.equal(questionIsSimpleDiff("did the click change the screen?"), true);
  assert.equal(questionIsSimpleDiff("anything changed"), true);
  assert.equal(questionIsSimpleDiff("is the window open?"), false);
  assert.equal(questionIsSimpleDiff(""), true);
});

// ---------------------------------------------------------------------------
// Streaming line parser, dispatcher, stale plan detection
// ---------------------------------------------------------------------------

test("stream parser: handles split deltas, fences, JSON lines, CRLF, and rejects", () => {
  const parser = createStreamLineParser();
  let out = parser.push("click 10 20\n");
  assert.equal(out.lines.length, 1);
  assert.equal(parser.pending(), "");
  out = parser.push("```json\n");
  assert.equal(out.lines.length + out.rejected.length, 0);
  out = parser.push('["wait 100","press ctrl+l"]\n');
  assert.equal(out.lines.length, 2);
  assert.equal(out.lines[0].kind, "wait");
  out = parser.push('{"line":"click box 10 20 50 60"}\r\n');
  assert.equal(out.lines.length, 1);
  assert.equal(out.lines[0].kind, "action");
  if (out.lines[0].kind === "action") {
    assert.equal(out.lines[0].action.x, 30);
    assert.equal(out.lines[0].action.y, 40);
    assert.deepEqual(out.lines[0].action.box, [10, 20, 50, 60]);
  }
  out = parser.push('{"lines":["scroll down 3"]}\n');
  assert.equal(out.lines.length, 1);
  out = parser.push("# comment\nnot a command\n{not json}\n");
  assert.equal(out.rejected.length, 2);
  out = parser.push("click 1 2");
  assert.equal(out.lines.length, 0);
  assert.equal(parser.pending(), "click 1 2");
  const tail = parser.flush();
  assert.equal(tail.lines.length, 1);
  assert.equal(parser.pending(), "");

  const whole = parseStreamedPlannerText("click 1 2\ndone All set");
  assert.equal(whole.lines.length, 2);
  assert.equal(whole.lines[1].kind, "done");
});

test("stream dispatcher: executes lines in order and stops at done", async () => {
  const executed: string[] = [];
  const seen: string[] = [];
  const result = await dispatchStreamingPlan(chunks(["click 10", " 20\nclick box 100 200 300 400\n", "press ctrl+l\n", "done Opened settings\nclick 900 900\n"]), {
    frameThumb: () => gray(),
    signal: new AbortController().signal,
    maxLines: 10,
    execute: async (_line, raw) => {
      executed.push(raw);
      return { ok: true, changed: true, note: `ran ${raw}` };
    },
    onLine: (_line, raw) => seen.push(raw),
  });
  assert.equal(result.status, "done");
  assert.equal(result.executed, 3);
  assert.deepEqual(executed, ["click 10 20", "click box 100 200 300 400", "press ctrl+l"]);
  assert.deepEqual(seen, executed);
  assert.equal(result.doneSummary, "Opened settings");
  assert.deepEqual(result.notes, ["ran click 10 20", "ran click box 100 200 300 400", "ran press ctrl+l"]);
  assert.equal(result.lastChanged, true);
  assert.equal(result.lastOk, true);
  assert.deepEqual(result.executedLines, executed);
  assert.equal(result.rejected.length, 0);
});

test("stream dispatcher: stops at max lines, abort, and reports rejects/errors", async () => {
  const capped: string[] = [];
  const maxResult = await dispatchStreamingPlan(chunks(["click 1 1\nclick 2 2\nclick 3 3\ndone x\n"]), {
    frameThumb: () => gray(),
    signal: new AbortController().signal,
    maxLines: 2,
    execute: async (_line, raw) => {
      capped.push(raw);
      return { ok: true };
    },
  });
  assert.equal(maxResult.status, "max_lines");
  assert.equal(maxResult.executed, 2);
  assert.deepEqual(capped, ["click 1 1", "click 2 2"]);

  const aborted = new AbortController();
  const abortExecuted: string[] = [];
  const abortResult = await dispatchStreamingPlan(chunks(["click 1 1\nclick 2 2\ndone x\n"]), {
    frameThumb: () => gray(),
    signal: aborted.signal,
    execute: async (_line, raw) => {
      abortExecuted.push(raw);
      aborted.abort();
      return { ok: true };
    },
  });
  assert.equal(abortResult.status, "aborted");
  assert.equal(abortResult.executed, 1);
  assert.deepEqual(abortExecuted, ["click 1 1"]);

  const preAborted = new AbortController();
  preAborted.abort();
  const preResult = await dispatchStreamingPlan(chunks(["click 1 1\n"]), {
    frameThumb: () => gray(),
    signal: preAborted.signal,
    execute: async () => ({ ok: true }),
  });
  assert.equal(preResult.status, "aborted");
  assert.equal(preResult.executed, 0);

  const rejected: string[] = [];
  const rejectResult = await dispatchStreamingPlan(chunks(["bogus line\nclick 1 1\ndone ok\n"]), {
    frameThumb: () => gray(),
    signal: new AbortController().signal,
    execute: async () => ({ ok: true }),
    onRejected: (line) => rejected.push(line),
  });
  assert.equal(rejectResult.status, "done");
  assert.equal(rejectResult.executed, 1);
  assert.deepEqual(rejectResult.rejected, ["bogus line"]);
  assert.deepEqual(rejected, ["bogus line"]);

  async function* brokenStream() {
    yield "click 1 1\n";
    throw new Error("socket closed");
  }
  const streamError = await dispatchStreamingPlan(brokenStream(), {
    frameThumb: () => gray(),
    signal: new AbortController().signal,
    execute: async () => ({ ok: true, note: "first" }),
  });
  assert.equal(streamError.status, "error");
  assert.equal(streamError.executed, 1);
  assert.match(String(streamError.error), /socket closed/);
  assert.deepEqual(streamError.notes, ["first"]);

  let count = 0;
  const executeError = await dispatchStreamingPlan(chunks(["click 1 1\nclick 2 2\n"]), {
    frameThumb: () => gray(),
    signal: new AbortController().signal,
    execute: async () => {
      count += 1;
      if (count === 2) throw new Error("executor exploded");
      return { ok: true };
    },
  });
  assert.equal(executeError.status, "error");
  assert.equal(executeError.executed, 1);
  assert.match(String(executeError.error), /executor exploded/);
});

test("stream dispatcher: stale plans drop the queue while own actions rebase", async () => {
  const base = gray();
  const changed = paint(gray(), 10);
  assert.equal(isMajorPlanChange(base, base).stale, false);
  const minor = paint(gray(), 1);
  assert.equal(isMajorPlanChange(base, minor).stale, false);
  assert.equal(isMajorPlanChange(base, changed).stale, true);
  assert.equal(isMajorPlanChange(base, changed, { mean: 5, fraction: 0.5 }).stale, false);
  assert.equal(isMajorPlanChange(base, changed, { fraction: 0.5 }).stale, true);
  assert.equal(isMajorPlanChange(base, { data: changed.data, width: 21, height: 20 }).stale, true);
  assert.equal(isMajorPlanChange(null, base).stale, false);
  assert.equal(isMajorPlanChange(base, null).stale, false);

  let current = base;
  const executed: string[] = [];
  const staleLines: string[] = [];
  async function* externalChange() {
    yield "click 10 10\n";
    current = changed;
    yield "click 20 20\n";
  }
  const stale = await dispatchStreamingPlan(externalChange(), {
    frameThumb: () => current,
    signal: new AbortController().signal,
    execute: async (_line, raw) => {
      executed.push(raw);
      return { ok: true };
    },
    onStale: (line) => staleLines.push(line),
  });
  assert.equal(stale.status, "stale");
  assert.equal(stale.executed, 1);
  assert.equal(stale.staleAtLine, "click 20 20");
  assert.deepEqual(executed, ["click 10 10"]);
  assert.deepEqual(staleLines, ["click 20 20"]);
  assert.ok(stale.staleDiff && stale.staleDiff.mean > 1);

  // Our own action changes the frame: baseline rebases, so the next line is not stale.
  let ownCurrent = base;
  const ownExecuted: string[] = [];
  let ownStale = 0;
  const own = await dispatchStreamingPlan(chunks(["click 1 1\nclick 2 2\ndone ok\n"]), {
    frameThumb: () => ownCurrent,
    signal: new AbortController().signal,
    execute: async (_line, raw) => {
      ownExecuted.push(raw);
      if (raw === "click 1 1") ownCurrent = changed;
      return { ok: true, changed: raw === "click 1 1" };
    },
    onStale: () => {
      ownStale += 1;
    },
  });
  assert.equal(own.status, "done");
  assert.equal(own.executed, 2);
  assert.deepEqual(ownExecuted, ["click 1 1", "click 2 2"]);
  assert.equal(ownStale, 0);
});

test("stream planner prompts keep task, history, and no em dashes", () => {
  const frame = makeFrame(4);
  const prompt = buildPlannerUserPrompt({
    task: "Open settings",
    frame,
    history: ["click 1 1 -> ok, screen changed"],
    step: 2,
  });
  assert.match(prompt, /Task: Open settings/);
  assert.match(prompt, /Screenshot: 1280x800/);
  assert.match(prompt, /Round 2/);
  assert.match(prompt, /click 1 1 -> ok, screen changed/);
  assert.match(prompt, /Output command lines only/);
  assert.match(STREAM_PLANNER_SYSTEM_PROMPT, /done One-line factual summary/);
  assert.ok(!/—/.test(STREAM_PLANNER_SYSTEM_PROMPT));
});

// ---------------------------------------------------------------------------
// AgentSession integration: shared review decider, done verifier hook
// ---------------------------------------------------------------------------

test("session: decider escalates ambiguous clicks and receives preview metadata", async () => {
  const actor = new ScriptedActor([
    { type: "type", text: "hello" },
    { type: "click", target: "Continue", x: 500, y: 500 },
    { type: "done", summary: "Finished" },
  ]);
  const questions: DeciderQuestion[] = [];
  const confirms: string[] = [];
  const metaActions: Action[] = [];
  const dones: string[] = [];
  const session = new AgentSession({
    actor,
    executor: makeExecutor(),
    frames: new StaticFrames(),
    settleMs: 0,
    localCommands: false,
    confirm: true,
    decider: {
      name: "stub",
      backend: "stub",
      async answer(question) {
        questions.push(question);
        return { answer: true, confidence: 0.93, backend: "stub", latencyMs: 1 };
      },
    },
    ui: {
      confirm: async (question, _signal, meta) => {
        confirms.push(question);
        if (meta?.action) metaActions.push(meta.action);
        return true;
      },
      done: (summary) => dones.push(summary),
    },
  });
  const result = await session.run("open settings");
  assert.equal(result.ok, true);
  assert.equal(result.decision, "done");
  assert.equal(questions.length, 1);
  assert.equal(questions[0].name, "risk");
  assert.equal(questions[0].input, "Continue");
  assert.equal(confirms.length, 1);
  assert.match(confirms[0], /Continue/);
  assert.equal(metaActions[0]?.target, "Continue");
  assert.deepEqual(dones, ["Finished"]);
});

test("session: refused done pushes a failure record and continues to the next decision", async () => {
  const actor = new ScriptedActor([
    { type: "click", target: "Open", x: 100, y: 100 },
    { type: "done", summary: "Opened" },
    { type: "done", summary: "Verified" },
  ]);
  let verifyCalls = 0;
  const dones: string[] = [];
  const eventTypes: string[] = [];
  const session = new AgentSession({
    actor,
    executor: makeExecutor(),
    frames: new StaticFrames(),
    settleMs: 0,
    localCommands: false,
    confirm: false,
    verifyDone: (_action, history) => {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        assert.equal(history.length, 1);
        return { allowed: false, result: "Not verified: call check first." };
      }
      assert.ok(history.length >= 2);
      return { allowed: true };
    },
    ui: { done: (summary) => dones.push(summary) },
    onEvent: (type) => eventTypes.push(type),
  });
  const result = await session.run("open the panel");
  assert.equal(result.ok, true);
  assert.equal(verifyCalls, 2);
  assert.deepEqual(dones, ["Verified"]);
  assert.ok(eventTypes.includes("action.done_refused"));
  assert.ok(actor.calls.length >= 3);
  const secondDoneCall = actor.calls[2];
  assert.ok(secondDoneCall.history.some((record) => record.ok === false && /Not verified/.test(record.error || "")));
});

// ---------------------------------------------------------------------------
// Config env flags
// ---------------------------------------------------------------------------

test("config: decider and streaming planner env flags", () => {
  const keys = [
    "OPENDIVE_PROVIDER",
    "DEEPSEEK_API_KEY",
    "OPENDIVE_API_KEY",
    "OPENROUTER_API_KEY",
    "OPENDIVE_DECIDER",
    "OPENDIVE_DECIDER_TIMEOUT_MS",
    "TYPESAFE_API_KEY",
    "TYPESAFE_BASE_URL",
    "OPENDIVE_STREAM_PLANNER",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    process.env.OPENDIVE_PROVIDER = "deepseek";
    process.env.DEEPSEEK_API_KEY = "ds-test-key";
    delete process.env.OPENDIVE_API_KEY;
    delete process.env.OPENDIVE_DECIDER;
    delete process.env.OPENDIVE_DECIDER_TIMEOUT_MS;
    delete process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_BASE_URL;
    delete process.env.OPENDIVE_STREAM_PLANNER;
    let cfg = loadConfig();
    assert.equal(cfg.deciderBackend, "local");
    assert.equal(cfg.deciderTimeoutMs, 1500);
    assert.equal(cfg.typesafeApiKey, "");
    assert.equal(cfg.typesafeBaseUrl, "https://api.typesafe.ai/v1");
    assert.equal(cfg.streamPlanner, true);

    process.env.OPENDIVE_DECIDER = "openrouter-jev";
    process.env.OPENDIVE_DECIDER_TIMEOUT_MS = "1200";
    process.env.TYPESAFE_API_KEY = "ts-key";
    process.env.TYPESAFE_BASE_URL = "https://typesafe.example/v1/";
    process.env.OPENDIVE_STREAM_PLANNER = "0";
    cfg = loadConfig();
    assert.equal(cfg.deciderBackend, "openrouter-jev");
    assert.equal(cfg.deciderTimeoutMs, 1200);
    assert.equal(cfg.typesafeApiKey, "ts-key");
    assert.equal(cfg.typesafeBaseUrl, "https://typesafe.example/v1");
    assert.equal(cfg.streamPlanner, false);

    process.env.OPENDIVE_DECIDER = "jev";
    process.env.OPENDIVE_DECIDER_TIMEOUT_MS = "99999";
    cfg = loadConfig();
    assert.equal(cfg.deciderBackend, "jev");
    assert.equal(cfg.deciderTimeoutMs, 10000);

    process.env.OPENDIVE_DECIDER = "bogus";
    cfg = loadConfig();
    assert.equal(cfg.deciderBackend, "local");

    process.env.OPENDIVE_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "or-test-key";
    delete process.env.OPENDIVE_STREAM_PLANNER;
    cfg = loadConfig();
    assert.equal(cfg.provider, "openrouter");
    assert.equal(cfg.streamPlanner, false);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});
