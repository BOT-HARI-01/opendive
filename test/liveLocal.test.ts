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

  assert.equal(parseLiveLocalCommand("open chrome"), null);
  assert.equal(parseLiveLocalCommand("open https://example.com"), null);
  assert.equal(parseLiveLocalCommand("type hello world"), null);
  assert.equal(parseLiveLocalCommand("label ship it"), null);
  assert.equal(parseLiveLocalCommand("scroll left"), null);
  assert.equal(parseLiveLocalCommand("scroll right"), null);
  // Arbitrary key chords and generic press phrases are model-owned in live mode.
  assert.equal(parseLiveLocalCommand("press ctrl+t"), null);
  assert.equal(parseLiveLocalCommand("press ctrl+tab"), null);
  // Commands added to the legacy planner local lane stay model-owned in live mode.
  for (const phrase of [
    "wait 500",
    "copy",
    "paste",
    "undo",
    "select all",
    "save",
    "find in page",
    "reload the page",
    "address bar",
    "new tab",
    "close tab",
    "reopen closed tab",
    "full screen",
    "go back",
    "go forward",
  ]) {
    assert.equal(parseLiveLocalCommand(phrase), null, phrase);
  }
  assert.equal(parseLiveLocalCommand(""), null);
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
