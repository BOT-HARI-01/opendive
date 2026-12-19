import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOCAL_SUPPRESS_WINDOW_MS,
  findDuplicateLocalExecution,
  localActionSignature,
  localCommandNote,
  parseLiveLocalCommand,
  recordLocalExecution,
  resolveLiveLocalTranscript,
  type LocalExecutionRecord,
} from "../src/core/localLane";
import { parseLiveLine } from "../src/core/liveCommands";

test("live local lane: vertical scroll and safe chords parse", () => {
  const down = parseLiveLocalCommand("scroll down");
  assert.ok(down);
  assert.equal(down.kind, "scroll");
  assert.deepEqual(down.action, { type: "scroll", dx: 0, dy: 3 });
  assert.equal(down.signature, "scroll:0:3");

  const up = parseLiveLocalCommand("Opendive, scroll up 5 please.");
  assert.ok(up);
  assert.equal(up.kind, "scroll");
  assert.deepEqual(up.action, { type: "scroll", dx: 0, dy: -5 });

  for (const [phrase, chord] of [
    ["next tab", "ctrl+tab"],
    ["previous tab", "ctrl+shift+tab"],
    ["zoom in", "ctrl+plus"],
    ["zoom out", "ctrl+minus"],
    ["reset zoom", "ctrl+0"],
  ] as const) {
    const command = parseLiveLocalCommand(phrase);
    assert.ok(command, phrase);
    assert.equal(command.kind, "key");
    assert.deepEqual(command.action, { type: "key", keys: chord.split("+") });
  }
});

test("live local lane: stop phrases are local, other commands stay with the model", () => {
  const stop = parseLiveLocalCommand("Stop!");
  assert.ok(stop);
  assert.equal(stop.kind, "stop");
  assert.equal(stop.signature, "stop");
  const politeStop = parseLiveLocalCommand("please stop it");
  assert.ok(politeStop);
  assert.equal(politeStop.kind, "stop");
  assert.equal(parseLiveLocalCommand("stop the music"), null);
  assert.equal(parseLiveLocalCommand(""), null);
});

test("live local lane: expanded local shortcuts parse before the model", () => {
  const openApp = parseLiveLocalCommand("open chrome");
  assert.ok(openApp && openApp.kind === "action");
  assert.deepEqual(openApp.action, { type: "launch", target: "chrome" });

  const openUrl = parseLiveLocalCommand("open https://example.com");
  assert.ok(openUrl && openUrl.kind === "action");
  assert.deepEqual(openUrl.action, { type: "launch", target: "https://example.com" });

  const typed = parseLiveLocalCommand("type hello world");
  assert.ok(typed && typed.kind === "action");
  assert.deepEqual(typed.action, { type: "type", text: "hello world" });

  const label = parseLiveLocalCommand("label ship it");
  assert.ok(label && label.kind === "action");
  assert.deepEqual(label.action, { type: "annotate", text: "ship it", x: 500, y: 400, color: "#c8ff4d" });

  const wait = parseLiveLocalCommand("wait 500");
  assert.ok(wait && wait.kind === "action");
  assert.deepEqual(wait.action, { type: "wait", ms: 500 });

  const clicked = parseLiveLocalCommand("click 120 340");
  assert.ok(clicked && clicked.kind === "action");
  assert.deepEqual(clicked.action, { type: "click", x: 120, y: 340 });

  const clickedName = parseLiveLocalCommand('click @"Save changes"');
  assert.ok(clickedName && clickedName.kind === "action");
  assert.deepEqual(clickedName.action, { type: "click", target: "Save changes" });

  const double = parseLiveLocalCommand("double click 10 20");
  assert.ok(double && double.kind === "action");
  assert.deepEqual(double.action, { type: "double_click", x: 10, y: 20 });

  const right = parseLiveLocalCommand("right click 30 40");
  assert.ok(right && right.kind === "action");
  assert.deepEqual(right.action, { type: "right_click", x: 30, y: 40 });

  const left = parseLiveLocalCommand("scroll left");
  assert.ok(left && left.kind === "scroll");
  assert.deepEqual(left.action, { type: "scroll", dx: -3, dy: 0 });

  const rightScroll = parseLiveLocalCommand("scroll right 2");
  assert.ok(rightScroll && rightScroll.kind === "scroll");
  assert.deepEqual(rightScroll.action, { type: "scroll", dx: 2, dy: 0 });

  const press = parseLiveLocalCommand("press ctrl+t");
  assert.ok(press && press.kind === "key");
  assert.deepEqual(press.action, { type: "key", keys: ["ctrl", "t"] });

  const copy = parseLiveLocalCommand("copy");
  assert.ok(copy && copy.kind === "key");
  assert.deepEqual(copy.action, { type: "key", keys: ["ctrl", "c"] });

  // Compound phrasing still belongs to the model.
  assert.equal(parseLiveLocalCommand("open chrome and play a video"), null);
  assert.equal(parseLiveLocalCommand("type"), null);
  // Large tick counts clamp to the legacy parser's 20-tick ceiling.
  const bigScroll = parseLiveLocalCommand("scroll 5000");
  assert.ok(bigScroll && bigScroll.kind === "scroll");
  assert.deepEqual(bigScroll.action, { type: "scroll", dx: 0, dy: 20 });
});

test("live local lane: numbered picks and workflows use the local context", () => {
  const numbered = parseLiveLocalCommand("click number 3", {
    numbered: [{ n: 3, click_x: 120, click_y: 340, name: "Save" }],
  });
  assert.ok(numbered && numbered.kind === "click-number");
  assert.deepEqual(numbered.action, { type: "click", x: 120, y: 340 });
  assert.equal(numbered.n, 3);

  const saved = parseLiveLocalCommand("workflow save scroll test: scroll down 2; press ctrl+plus");
  assert.ok(saved && saved.kind === "workflow-save");
  assert.equal(saved.workflow, "scroll test");
  assert.deepEqual(saved.lines, ["scroll down 2", "press ctrl+plus"]);

  const invalidSave = parseLiveLocalCommand("workflow save bad: open chrome");
  assert.equal(invalidSave, null);

  const workflow = { name: "scroll test", lines: ["scroll down 2", "press ctrl+plus"] };
  const listed = parseLiveLocalCommand("list workflows", { workflows: [workflow] });
  assert.ok(listed && listed.kind === "workflow-list");
  assert.match(listed.summary, /scroll test/);

  const run = parseLiveLocalCommand("run workflow scroll test", { workflows: [workflow] });
  assert.ok(run && run.kind === "workflow-run");
  assert.deepEqual(run.lines, ["scroll down 2", "press ctrl+plus"]);

  assert.equal(parseLiveLocalCommand("run workflow missing", { workflows: [workflow] }), null);

  const deleted = parseLiveLocalCommand("delete workflow scroll test");
  assert.ok(deleted && deleted.kind === "workflow-delete");
  assert.equal(deleted.workflow, "scroll test");
});

test("live local lane: signatures normalize keys and scroll ticks", () => {
  assert.equal(localActionSignature({ type: "key", keys: ["Ctrl", " TAB "] }), "key:ctrl+tab");
  assert.equal(localActionSignature({ type: "scroll", dx: 0.4, dy: -2.6 }), "scroll:0:-3");
  assert.equal(localActionSignature({ type: "click", target: "Open" }), "click:Open:::");
  // A live model batch using the same chord maps to the same signature.
  const parsed = parseLiveLine("press ctrl+tab");
  assert.ok(parsed && parsed.kind === "action");
  assert.equal(localActionSignature(parsed.action), "key:ctrl+tab");
});

test("live local lane: duplicate suppression only covers fresh identical actions", () => {
  const now = 10_000;
  let records: LocalExecutionRecord[] = [];
  records = recordLocalExecution(records, "scroll:0:3", "Scrolled down 3 ticks.", now - 1000);
  records = recordLocalExecution(records, "key:ctrl+tab", "Switched to the next tab.", now - 100);

  const hit = findDuplicateLocalExecution(["scroll:0:3"], records, now);
  assert.ok(hit);
  assert.equal(hit.summary, "Scrolled down 3 ticks.");
  assert.equal(LOCAL_SUPPRESS_WINDOW_MS, 2500);

  // Expired local executions no longer suppress.
  assert.equal(findDuplicateLocalExecution(["scroll:0:3"], records, now + 4000), null);
  // A mixed batch with any unhandled action still runs.
  assert.equal(findDuplicateLocalExecution(["key:ctrl+tab", "click:Save:::"], records, now), null);
  assert.equal(findDuplicateLocalExecution([], records, now), null);
  assert.equal(findDuplicateLocalExecution(["key:ctrl+tab"], [], now), null);
  // Old records are dropped when new ones are appended.
  const trimmed = recordLocalExecution(records, "key:ctrl+0", "Reset zoom.", now, 500);
  assert.deepEqual(
    trimmed.map((r) => r.signature),
    ["key:ctrl+tab", "key:ctrl+0"],
  );
  assert.match(localCommandNote(parseLiveLocalCommand("scroll down")!), /Already handled locally/);
  assert.match(localCommandNote(parseLiveLocalCommand("scroll down")!), /Do not repeat/);
});

test("live local lane: early Whisper text is reused before falling back", async () => {
  const early = await resolveLiveLocalTranscript(Promise.resolve({ text: " scroll down " }));
  assert.deepEqual(early, { text: "scroll down", source: "early" });

  let fallbackCalls = 0;
  const fallback = await resolveLiveLocalTranscript(Promise.resolve({ text: "" }), async () => {
    fallbackCalls += 1;
    return { text: "next tab" };
  });
  assert.deepEqual(fallback, { text: "next tab", source: "fallback" });
  assert.equal(fallbackCalls, 1);

  const failedEarly = await resolveLiveLocalTranscript(Promise.reject(new Error("asr down")), async () => ({
    text: "zoom in",
  }));
  assert.deepEqual(failedEarly, { text: "zoom in", source: "fallback" });

  const controller = new AbortController();
  controller.abort();
  const aborted = await resolveLiveLocalTranscript(undefined, async () => ({ text: "late" }), controller.signal);
  assert.deepEqual(aborted, { text: "", source: "none" });

  const empty = await resolveLiveLocalTranscript(undefined, null);
  assert.deepEqual(empty, { text: "", source: "none" });
});
