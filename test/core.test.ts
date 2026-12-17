import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import { extractJpegs, FrameBus, GstPipeWireCapture } from "../src/platform/capture";
import { PortalExecutor, VirtualExecutor, launchCommand } from "../src/platform/injector";
import { nativeLaunchCommand, resolveNativePoint } from "../src/platform/native";
import { charToKeysym, parseChord, textToKeysyms, KeyError } from "../src/platform/keys";
import { assessRisk, confirmationQuestion, parseLocalCommand, requiresConfirmation } from "../src/core/policy";
import { createInstallContext, installHintFor, parseOsRelease } from "../src/core/installHints";
import { diffGray, roiDiff } from "../src/core/frameDiff";
import { parseLiveLine, parseLiveLines } from "../src/core/liveCommands";
import { AgentSession, type FrameProvider } from "../src/core/session";
import { loadConfig } from "../src/config";
import type { Action, ActionRecord, Actor, ActorDecision, ActorRequest, Frame, Executor, UiHooks } from "../src/types";

function makeFrame(id = 1): Frame {
  return { id, jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 200, height: 100, capturedAt: Date.now() };
}

class CountingFrames implements FrameProvider {
  private id = 0;
  private current: Frame | null = makeFrame(0);
  latest(): Frame | null {
    return this.current;
  }
  async waitForNext(_afterId: number | null): Promise<Frame | null> {
    this.id += 1;
    this.current = makeFrame(this.id);
    return this.current;
  }
  set(frame: Frame | null) {
    this.current = frame;
  }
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
    return { action, ttftMs: 12, totalMs: 34, model: "scripted" };
  }
}

type TestUi = UiHooks & { states: string[]; confirms: string[]; annotated: Action[]; dones: string[] };

function baseUi(approved = true): TestUi {
  const states: string[] = [];
  const confirms: string[] = [];
  const annotated: Action[] = [];
  const dones: string[] = [];
  return {
    states,
    confirms,
    annotated,
    dones,
    status: (s: string) => states.push(s),
    confirm: async (q: string) => {
      confirms.push(q);
      return approved;
    },
    annotate: (a: Action) => annotated.push(a),
    done: (s: string) => dones.push(s),
  };
}

test("keys: chars, chords, errors", () => {
  assert.equal(charToKeysym("a"), 0x61);
  assert.equal(charToKeysym("A"), 0x41);
  assert.equal(charToKeysym("!"), 0x21);
  assert.equal(charToKeysym("\n"), 0xff0d);
  assert.deepEqual(textToKeysyms("Hi!"), [0x48, 0x69, 0x21]);
  assert.throws(() => charToKeysym("é"), KeyError);
  const chord = parseChord(["ctrl", "shift", "t"]);
  assert.deepEqual(chord.modifiers, [0xffe3, 0xffe1]);
  assert.deepEqual(chord.keys, [0x74]);
  assert.equal(chord.label, "ctrl+shift+t");
  assert.deepEqual(parseChord(["ctrl+l"]).keys, [0x6c]);
  assert.throws(() => parseChord([]), KeyError);
  assert.throws(() => parseChord(["ctrl"]), KeyError);
  assert.throws(() => parseChord(["hyper", "x"]), KeyError);
});

test("capture: extractJpegs handles split and concatenated frames", () => {
  const a = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
  const b = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xcc, 0xff, 0xd9]);
  const out: Buffer[] = [];
  let carry = extractJpegs(Buffer.concat([a, b.subarray(0, 3)]), (j) => out.push(j));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], a);
  carry = extractJpegs(Buffer.concat([carry, b.subarray(3)]), (j) => out.push(j));
  assert.equal(out.length, 2);
  assert.deepEqual(out[1], b);
  assert.equal(carry.length, 0);
  const junk: Buffer[] = [];
  const rest = extractJpegs(Buffer.from([0x00, 0x11, 0xff]), (j) => junk.push(j));
  assert.equal(junk.length, 0);
  assert.deepEqual([...rest], [0xff]);
});

test("capture: FrameBus latest + waitForNext", async () => {
  const bus = new FrameBus(2);
  assert.equal(bus.latest(), null);
  const waiter = bus.waitForNext(null, 500);
  const f1 = bus.push(Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]), 200, 100, { width: 400, height: 200 });
  assert.equal((await waiter)?.id, f1.id);
  assert.equal(bus.latest()?.logicalWidth, 400);
  assert.equal(await bus.waitForNext(999, 30), null);
  const bus2 = new FrameBus(2);
  bus2.push(Buffer.from("a"), 1, 1);
  bus2.push(Buffer.from("b"), 1, 1);
  bus2.push(Buffer.from("c"), 1, 1);
  bus2.push(Buffer.from("d"), 1, 1);
  assert.equal(bus2.latest()?.id, 4);
  assert.equal(bus2.stats().frames, 4);
});

test("capture: GstPipeWireCapture pipeline args", () => {
  const bus = new FrameBus();
  const cap = new GstPipeWireCapture({ nodeId: 42, bus, width: 1280, height: 800, fps: 4, jpegQuality: 75 });
  const args = cap.pipelineArgs();
  assert.equal(args[0], "-q");
  assert.equal(args[1], "pipewiresrc");
  assert.ok(args.includes("path=42"));
  assert.ok(args.includes("video/x-raw,width=1280,height=800,framerate=4/1"));
  assert.ok(args.includes("jpeg quality=75") || args.includes("quality=75"));
  assert.equal(args[args.length - 1], "fd=1");
});

test("injector: launch mapping + coordinate resolution", () => {
  // URLs use the desktop's default handler instead of a hardcoded browser.
  assert.deepEqual(launchCommand("https://example.com"), { cmd: "xdg-open", args: ["https://example.com"] });
  assert.deepEqual(launchCommand("example.com"), { cmd: "xdg-open", args: ["https://example.com"] });
  assert.equal(launchCommand("some-uninstalled-app-id").cmd, "gtk-launch");
  assert.throws(() => launchCommand("rm -rf /"));
  const fakePortal = { stream: { width: 1920, height: 1080 } } as any;
  const exec = new PortalExecutor(fakePortal);
  assert.deepEqual(exec.resolve(500, 500), { x: 960, y: 540 });
  assert.deepEqual(exec.resolve(2000, -50), { x: 1920, y: 0 });
});

test("injector: portal executor reports exact pointer steps for clicks and drags", async () => {
  const log: Array<Record<string, unknown>> = [];
  const fakePortal = {
    stream: { width: 1920, height: 1080, positionX: 0, positionY: 0 },
    async moveAbsolute(x: number, y: number) {
      log.push({ kind: "move", x, y });
    },
    async pointerButton(code: number, state: number) {
      log.push({ kind: "button", code, state });
    },
  } as any;
  const fast = {
    moveSteps: 3,
    moveStepMs: 1,
    clickHoldMs: 2,
    clickSettleMs: 0,
    dragSteps: 3,
    dragStepMs: 1,
    dragHoldMs: 0,
    releaseDelayMs: 0,
  };
  const exec = new PortalExecutor(fakePortal, {
    ...fast,
    onPointer: (x, y, info) => log.push({ kind: "pointer", x, y, click: Boolean(info?.click) }),
  });
  assert.equal(exec.reportsPointer, true);

  // 113,857 on the 0..1000 grid maps to 216.96,925.56 -> rounded 217,926.
  const click = await exec.click(113, 857);
  assert.equal(click.ok, true);
  assert.match(click.detail || "", /217,926/);
  const clickEvents = log.splice(0);
  const clickPointer = clickEvents.filter((e) => e.kind === "pointer" && e.click);
  assert.equal(clickPointer.length, 1);
  assert.deepEqual(
    { x: clickPointer[0].x, y: clickPointer[0].y },
    { x: 217, y: 926 },
  );
  const clickIdx = clickEvents.findIndex((e) => e.kind === "pointer" && e.click);
  const downIdx = clickEvents.findIndex((e) => e.kind === "button" && e.state === 1);
  assert.equal(clickEvents[clickIdx + 1].kind, "button");
  assert.equal(clickEvents[clickIdx + 1].state, 1);
  assert.ok(clickIdx < downIdx);
  const lastMove = clickEvents.filter((e) => e.kind === "move").pop();
  assert.deepEqual({ x: lastMove?.x, y: lastMove?.y }, { x: 217, y: 926 });

  // Drag: press, stepped motion to the rounded end, hold, release.
  const drag = await exec.drag(113, 857, 350, 700);
  assert.equal(drag.ok, true);
  const dragEvents = log.splice(0);
  const down = dragEvents.findIndex((e) => e.kind === "button" && e.code === 272 && e.state === 1);
  const up = dragEvents.findIndex((e) => e.kind === "button" && e.code === 272 && e.state === 0);
  assert.ok(down >= 0 && up > down);
  const movesDuringDrag = dragEvents.slice(down + 1, up).filter((e) => e.kind === "move");
  assert.equal(movesDuringDrag.length, 3);
  assert.deepEqual(
    movesDuringDrag.map((e) => [e.x, e.y]),
    [
      [369, 869],
      [520, 813],
      [672, 756],
    ],
  );
  const pointersDuringDrag = dragEvents.slice(down + 1, up).filter((e) => e.kind === "pointer");
  assert.equal(pointersDuringDrag.length, 3);
  assert.deepEqual(
    pointersDuringDrag.map((e) => [e.x, e.y]),
    [
      [369, 869],
      [520, 813],
      [672, 756],
    ],
  );
  assert.equal(dragEvents.slice(up).filter((e) => e.kind === "move").length, 0);
  assert.equal(dragEvents.filter((e) => e.kind === "pointer" && e.click).length, 0);

  // A throwing overlay callback must never break input injection.
  const resilient = new PortalExecutor(fakePortal, {
    ...fast,
    onPointer: () => {
      throw new Error("renderer crashed");
    },
  });
  const res = await resilient.click(113, 857);
  assert.equal(res.ok, true);
});

test("renderer: overlay CSS stays balanced and the pointer has no wobble or trail", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../../src/electron/renderer/overlay.css"), "utf8");
  const html = fs.readFileSync(path.resolve(__dirname, "../../src/electron/renderer/overlay.html"), "utf8");
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  assert.doesNotMatch(css, /cursorIdle|cursorSkid|trailFade|cursor-trail/);
  assert.match(css, /\.halo\s*\{[^}]*box-sizing:\s*border-box/);
  assert.match(css, /\.cursor-arrow\s*\{[^}]*left:\s*-2px;[^}]*top:\s*-2px/);
  assert.match(html, /<svg class="cursor-arrow" viewBox="0 0 32 40"/);
  assert.match(html, /d="M2 2\b/);
});

test("renderer scripts: bar, overlay, and landing page parse without syntax errors", () => {
  const files = [
    "../../src/electron/renderer/bar.js",
    "../../src/electron/renderer/overlay.js",
    "../../src/electron/renderer/settings.js",
    "../../site/assets/main.js",
  ];
  for (const rel of files) {
    const file = path.resolve(__dirname, rel);
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotThrow(() => new vm.Script(source, { filename: file }), `${rel} should parse`);
  }
});

test("native: coordinate mapping and cross-platform launch commands", () => {
  assert.deepEqual(resolveNativePoint(500, 500, 1920, 1080), { x: 960, y: 540 });
  assert.deepEqual(resolveNativePoint(2000, -50, 1920, 1080), { x: 1920, y: 0 });
  assert.deepEqual(resolveNativePoint(Number.NaN, 10, 1000, 500), { x: 0, y: 5 });
  assert.deepEqual(nativeLaunchCommand("darwin", "https://example.com"), { bin: "open", args: ["https://example.com"] });
  assert.deepEqual(nativeLaunchCommand("darwin", "chrome"), { bin: "open", args: ["-a", "Google Chrome"] });
  assert.deepEqual(nativeLaunchCommand("win32", "example.com"), { bin: "rundll32", args: ["url.dll,FileProtocolHandler", "https://example.com"] });
  assert.deepEqual(nativeLaunchCommand("win32", "text editor"), { bin: "cmd", args: ["/c", "start", "", "notepad"] });
  assert.throws(() => nativeLaunchCommand("win32", "rm -rf /"));
  assert.throws(() => nativeLaunchCommand("freebsd", "chrome"));
});

test("policy: confirmation rules + local commands", () => {
  const typed: ActionRecord[] = [
    { action: { type: "launch", target: "https://mail.google.com" }, ok: true },
    { action: { type: "type", text: "Hello Andrew" }, ok: true },
  ];
  assert.equal(requiresConfirmation({ type: "key", keys: ["enter"] }, "send an email to Andrew", typed), true);
  assert.equal(requiresConfirmation({ type: "key", keys: ["enter"] }, "open example.com and search", typed), false);
  assert.equal(requiresConfirmation({ type: "click", x: 10, y: 10 }, "delete the draft", typed), true);
  assert.equal(requiresConfirmation({ type: "click", x: 10, y: 10 }, "open the page", typed), false);
  assert.equal(requiresConfirmation({ type: "type", text: "rm -rf /tmp/x" }, "anything", []), true);
  assert.equal(requiresConfirmation({ type: "type", text: "hello" }, "anything", []), false);

  assert.deepEqual(parseLocalCommand("type Hello, world!")?.action, { type: "type", text: "Hello, world!" });
  assert.deepEqual(parseLocalCommand("label Ship it")?.action, { type: "annotate", text: "Ship it", x: 500, y: 400, color: "#c8ff4d" });
  assert.deepEqual(parseLocalCommand("open chrome")?.action, { type: "launch", target: "chrome" });
  assert.deepEqual(parseLocalCommand("open https://example.com")?.action, { type: "launch", target: "https://example.com" });
  assert.deepEqual(parseLocalCommand("open example.com")?.action, { type: "launch", target: "example.com" });
  // Voice transcripts often include punctuation, filler words, or mixed case.
  assert.deepEqual(parseLocalCommand("Open Calculator.")?.action, { type: "launch", target: "calculator" });
  assert.deepEqual(parseLocalCommand("Hey Opendive, can you open Calculator please?")?.action, { type: "launch", target: "calculator" });
  assert.deepEqual(parseLocalCommand("open the calculator")?.action, { type: "launch", target: "calculator" });
  // Unknown app names still resolve locally against installed desktop entries.
  assert.deepEqual(parseLocalCommand("open spotify")?.action, { type: "launch", target: "spotify" });
  assert.equal(parseLocalCommand("open calculator and press 2"), null);
  const calc = launchCommand("calculator");
  assert.ok(calc.cmd.length > 0);
  assert.deepEqual(parseLocalCommand("press ctrl + l")?.action, { type: "key", keys: ["ctrl", "l"] });
  assert.deepEqual(parseLocalCommand("scroll down 5")?.action, { type: "scroll", dy: 5 });
  assert.equal(parseLocalCommand("find the settings page and enable dark mode"), null);
});

test("policy: assessRisk heuristic catches consequential actions without one exact keyword", () => {
  const typed: ActionRecord[] = [
    { action: { type: "launch", target: "https://mail.example" }, ok: true },
    { action: { type: "type", text: "Running late, see you soon" }, ok: true },
  ];
  // "reply" is messaging intent even without send/submit wording.
  const replyEnter = assessRisk({ type: "key", keys: ["enter"] }, "reply to Sam", typed);
  assert.equal(replyEnter.risky, true);
  assert.equal(replyEnter.kind, "risky-enter");
  assert.match(replyEnter.question, /press enter/i);
  assert.match(replyEnter.question, /Running late/i);
  assert.equal(requiresConfirmation({ type: "key", keys: ["enter"] }, "reply to Sam", typed), true);
  // Typed content itself can carry the risky intent.
  const typedRisk: ActionRecord[] = [{ action: { type: "type", text: "delete all items" }, ok: true }];
  assert.equal(assessRisk({ type: "key", keys: ["return"] }, "finish the form", typedRisk).risky, true);
  // Clicking a Send target after typing is consequential even if the task is neutral.
  const sendClick = assessRisk({ type: "click", x: 820, y: 760, target: "Send" }, "finish the form", typed);
  assert.equal(sendClick.risky, true);
  assert.equal(sendClick.kind, "risky-click");
  assert.match(sendClick.question, /Send/i);
  // Destructive shell commands still gate typing.
  assert.equal(assessRisk({ type: "type", text: "sudo rm -rf /" }, "anything", []).kind, "dangerous-command");
  assert.match(confirmationQuestion({ type: "type", text: "sudo rm -rf /" }, "anything", []), /sudo rm -rf/);
  // Closing chords are gated when the task is about closing or otherwise risky.
  assert.equal(assessRisk({ type: "key", keys: ["ctrl", "w"] }, "close the tab", []).risky, true);
  assert.equal(assessRisk({ type: "key", keys: ["alt", "F4"] }, "delete the draft", []).risky, true);
  assert.equal(assessRisk({ type: "key", keys: ["ctrl", "w"] }, "open example.com and search", []).risky, false);
  // Existing neutral paths stay unguarded, and questions stay concise.
  assert.equal(assessRisk({ type: "key", keys: ["enter"] }, "open example.com and search", typed).risky, false);
  assert.equal(assessRisk({ type: "click", x: 10, y: 10 }, "open the page", typed).risky, false);
  const question = confirmationQuestion({ type: "click", x: 10, y: 10 }, "delete the draft", typed);
  assert.ok(question.includes("click at (10, 10)"));
  assert.ok(!question.includes("\u2014"));
});

test("policy: built-in local voice commands for tabs, zoom, scroll, press and type", () => {
  assert.deepEqual(parseLocalCommand("next tab")?.action, { type: "key", keys: ["ctrl", "tab"] });
  assert.deepEqual(parseLocalCommand("Hey Opendive, switch to the previous tab please.")?.action, {
    type: "key",
    keys: ["ctrl", "shift", "tab"],
  });
  assert.deepEqual(parseLocalCommand("prev tab")?.action, { type: "key", keys: ["ctrl", "shift", "tab"] });
  assert.deepEqual(parseLocalCommand("zoom in")?.action, { type: "key", keys: ["ctrl", "plus"] });
  assert.deepEqual(parseLocalCommand("zoom out.")?.action, { type: "key", keys: ["ctrl", "minus"] });
  assert.deepEqual(parseLocalCommand("reset zoom")?.action, { type: "key", keys: ["ctrl", "0"] });
  assert.deepEqual(parseLocalCommand("scroll up")?.action, { type: "scroll", dy: -3 });
  assert.deepEqual(parseLocalCommand("scroll down 8")?.action, { type: "scroll", dy: 8 });
  assert.deepEqual(parseLocalCommand("press enter")?.action, { type: "key", keys: ["enter"] });
  assert.equal(parseLocalCommand("next tab and open mail"), null);
});

test("session: execute scripted actions, annotate, wait, done", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "click", x: 100, y: 200 },
    { type: "type", text: "hello" },
    { type: "annotate", text: "here", x: 10, y: 20 },
    { type: "wait", ms: 5 },
    { type: "done", summary: "All set" },
  ]);
  const executor = new VirtualExecutor();
  const ui = baseUi();
  const session = new AgentSession({
    actor,
    executor,
    frames,
    ui,
    confirm: false,
    localCommands: false,
    settleMs: 0,
  });
  const result = await session.run("do the thing");
  assert.equal(result.ok, true);
  assert.equal(result.decision, "done");
  assert.equal(result.steps, 5);
  assert.equal(actor.calls.length, 5);
  assert.equal(executor.actions.length, 2);
  assert.equal(ui.annotated.length, 1);
  assert.equal(ui.dones.at(-1), "All set");
  assert.ok(ui.states.includes("working"));
  // Frames passed to later model calls are newer than the initial one.
  const ids = actor.calls.map((c) => c.frame.id);
  assert.ok(ids[ids.length - 1] >= ids[0]);
});

test("session: local commands skip the model", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([{ type: "done" }]);
  const executor = new VirtualExecutor();
  const ui = baseUi();
  const session = new AgentSession({
    actor,
    executor,
    frames,
    ui,
    confirm: false,
    localCommands: true,
    settleMs: 0,
  });
  const result = await session.run("type hello from local");
  assert.equal(result.ok, true);
  assert.equal(result.reason, "local");
  assert.equal(actor.calls.length, 0);
  assert.deepEqual(executor.actions, [{ type: "type", text: "hello from local" }]);
  assert.equal(ui.dones.at(-1), "Typed 16 characters.");
});

test("session: delegate/legacy coordinate review runs through AgentSession confirm", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "click", x: 900, y: 900 },
    { type: "click", x: 500, y: 500 },
    { type: "done", summary: "ok" },
  ]);
  const executor = new VirtualExecutor();
  const ui = baseUi(true);
  let reviews = 0;
  const session = new AgentSession({
    actor,
    executor,
    frames,
    ui,
    confirm: true,
    localCommands: false,
    settleMs: 0,
    maxSteps: 6,
    coordinateReview: async () => {
      reviews += 1;
      return [{ box: [460, 460, 540, 540] }];
    },
  });
  const res = await session.run("open the page");
  assert.equal(res.decision, "done");
  assert.equal(reviews, 2);
  assert.equal(ui.confirms.length, 1);
  assert.match(ui.confirms[0], /no accessible control/i);
  assert.equal(executor.actions.filter((a) => a.type === "click").length, 2);

  // Risky context still gates even when AT-SPI exposes no controls.
  const frames2 = new CountingFrames();
  const actor2 = new ScriptedActor([
    { type: "click", x: 300, y: 300 },
    { type: "done", summary: "done" },
  ]);
  const ui2 = baseUi(true);
  const session2 = new AgentSession({
    actor: actor2,
    executor: new VirtualExecutor(),
    frames: frames2,
    ui: ui2,
    confirm: true,
    localCommands: false,
    settleMs: 0,
    maxSteps: 4,
    coordinateReview: async () => [],
  });
  const res2 = await session2.run("delete the draft");
  assert.equal(res2.decision, "done");
  assert.equal(ui2.confirms.length, 1);
  assert.match(ui2.confirms[0], /consequential context/i);
});

test("session: confirmation denial feeds back and stops after 3 denials", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "type", text: "Hello" },
    { type: "key", keys: ["enter"] },
    { type: "key", keys: ["enter"] },
    { type: "key", keys: ["enter"] },
  ]);
  const executor = new VirtualExecutor();
  const ui = baseUi(false);
  const session = new AgentSession({ actor, executor, frames, ui, confirm: true, localCommands: false, settleMs: 0, maxSteps: 10 });
  const result = await session.run("send the email");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "denied by user");
  assert.equal(ui.confirms.length, 3);
  assert.equal(executor.actions.length, 1); // only the type action ran
  assert.ok(result.history.some((h) => h.error === "denied by user"));
});

test("session: three identical clicks in a row stop as stuck", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "click", x: 10, y: 20 },
    { type: "click", x: 10, y: 20 },
    { type: "click", x: 10, y: 20 },
    { type: "done" },
  ]);
  const executor = new VirtualExecutor();
  const ui = baseUi();
  const session = new AgentSession({ actor, executor, frames, ui, confirm: false, localCommands: false, settleMs: 0 });
  const result = await session.run("click the button");
  assert.equal(result.ok, false);
  assert.equal(result.decision, "error");
  assert.match(result.reason, /repeated/);
  assert.equal(executor.actions.length, 2);
  assert.match(ui.dones.at(-1) || "", /same click was repeated/);
});

test("session: approval allows the gated action", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "type", text: "Hello" },
    { type: "key", keys: ["enter"] },
    { type: "done", summary: "Sent" },
  ]);
  const executor = new VirtualExecutor();
  const ui = baseUi(true);
  const session = new AgentSession({ actor, executor, frames, ui, confirm: true, localCommands: false, settleMs: 0 });
  const result = await session.run("send the email");
  assert.equal(result.ok, true);
  assert.equal(ui.confirms.length, 1);
  assert.equal(executor.actions.length, 2);
});

test("session: external abort stops before/inside execution", async () => {
  const frames = new CountingFrames();
  const actor = new ScriptedActor([
    { type: "move", x: 1, y: 2 },
    { type: "move", x: 3, y: 4 },
    { type: "done" },
  ]);
  const executor = new VirtualExecutor({ latencyMs: 30 });
  const abort = new AbortController();
  const ui = baseUi();
  ui.status = (s) => {
    if (s === "working" && abort.signal && !abort.signal.aborted) setTimeout(() => abort.abort(), 10);
  };
  const session = new AgentSession({ actor, executor, frames, ui, confirm: false, localCommands: false, settleMs: 0 });
  const result = await session.run("move somewhere", abort.signal);
  assert.equal(result.decision, "stopped");
  assert.ok(executor.actions.length <= 1);
});

test("session: model error returns error result", async () => {
  const frames = new CountingFrames();
  const failing: Actor = {
    name: "failing",
    async decide() {
      throw new Error("boom");
    },
  };
  const ui = baseUi();
  const session = new AgentSession({ actor: failing, executor: new VirtualExecutor(), frames, ui, confirm: false, localCommands: false, settleMs: 0 });
  const result = await session.run("do something");
  assert.equal(result.ok, false);
  assert.equal(result.decision, "error");
  assert.match(result.reason, /boom/);
  assert.ok(ui.states.includes("error"));
});

test("session: no frame -> error", async () => {
  const frames = new CountingFrames();
  frames.set(null);
  (frames as any).waitForNext = async () => null;
  const session = new AgentSession({
    actor: new ScriptedActor([{ type: "done" }]),
    executor: new VirtualExecutor(),
    frames,
    confirm: false,
    localCommands: false,
    frameTimeoutMs: 5,
  });
  const result = await session.run("do something");
  assert.equal(result.decision, "error");
  assert.match(result.reason, /no frame/);
});

test("frameDiff: ignores cursor-sized noise and detects real screen changes", () => {
  const w = 160;
  const h = 90;
  const base = new Uint8Array(w * h).fill(40);
  const same = new Uint8Array(base);
  const idle = diffGray(base, same, w, h);
  assert.equal(idle.changed, false);
  assert.equal(idle.box, null);
  // A moved cursor overlay touches a handful of pixels only.
  const cursor = new Uint8Array(base);
  for (let i = 0; i < 12; i += 1) cursor[10 * w + 20 + i] = 240;
  assert.equal(diffGray(base, cursor, w, h).changed, false);
  // A new dialog or tab strip changes a real region.
  const dialog = new Uint8Array(base);
  for (let y = 20; y < 50; y += 1) for (let x = 40; x < 100; x += 1) dialog[y * w + x] = 220;
  const d = diffGray(base, dialog, w, h);
  assert.equal(d.changed, true);
  assert.deepEqual(d.box, { x: 40, y: 20, w: 60, h: 30 });
});

test("live commands: click box aims at the box center and lines accept strings", () => {
  const parsed = parseLiveLine("click box 100 200 300 400");
  assert.ok(parsed && parsed.kind === "action");
  assert.deepEqual(parsed.action, { type: "click", x: 200, y: 300, button: "left", box: [100, 200, 300, 400] });
  const right = parseLiveLine("rightclick box 400 400 100 200");
  assert.ok(right && right.kind === "action");
  assert.deepEqual(right.action, { type: "right_click", x: 250, y: 300, box: [100, 200, 400, 400] });
  const { commands } = parseLiveLines('["click box 10 20 50 60", "wait 300"]');
  assert.equal(commands.length, 2);
  assert.equal(commands[0].kind, "action");
});

test("live commands: @target syntax emits a target action for AT-SPI resolution", () => {
  const click = parseLiveLine('click @"Send"');
  assert.ok(click && click.kind === "action");
  assert.deepEqual(click.action, { type: "click", target: "Send" });
  const double = parseLiveLine("double @'Submit button'");
  assert.ok(double && double.kind === "action");
  assert.deepEqual(double.action, { type: "double_click", target: "Submit button" });
  const right = parseLiveLine("rightclick @\"File\"");
  assert.ok(right && right.kind === "action");
  assert.deepEqual(right.action, { type: "right_click", target: "File" });
  const smart = parseLiveLine("click @\u201cClose dialog\u201d");
  assert.ok(smart && smart.kind === "action");
  assert.deepEqual(smart.action, { type: "click", target: "Close dialog" });
  const bare = parseLiveLine("click @Search");
  assert.ok(bare && bare.kind === "action");
  assert.deepEqual(bare.action, { type: "click", target: "Search" });
  assert.equal(parseLiveLine("click @"), null);
  assert.equal(parseLiveLine("click @   "), null);
  // Coordinate parsing still works beside the target syntax.
  const coord = parseLiveLine("click 100 200 left x2");
  assert.ok(coord && coord.kind === "action");
  assert.deepEqual(coord.action, { type: "double_click", x: 100, y: 200 });
});

test("config: provider routes for OpenRouter, Ollama, and compatible gateways", () => {
  const managedKeys = [
    "OPENDIVE_PROVIDER",
    "OPENDIVE_BASE_URL",
    "OPENDIVE_API_KEY",
    "OPENDIVE_MODEL",
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_BASE_URL",
    "NVIDIA_API_KEY",
    "NVIDIA_BASE_URL",
    "OPENDIVE_NIM_MODEL",
    "OPENROUTER_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENDIVE_LIVE_PROVIDER",
    "OPENDIVE_VOICE_ASR_PROVIDER",
    "XDG_CONFIG_HOME",
  ];
  const saved = new Map<string, string | undefined>();
  for (const key of managedKeys) {
    saved.set(key, process.env[key]);
    // Empty strings block the repo's .env from filling test values.
    process.env[key] = "";
  }
  const restore = () => {
    for (const key of managedKeys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    process.env.OPENDIVE_PROVIDER = "openrouter";
    process.env.OPENDIVE_API_KEY = "or-test-key";
    process.env.OPENDIVE_MODEL = "test/model-vision";
    let cfg = loadConfig();
    assert.equal(cfg.provider, "openrouter");
    assert.equal(cfg.baseURL, "https://openrouter.ai/api/v1");
    assert.equal(cfg.model, "test/model-vision");
    assert.equal(cfg.apiKey, "or-test-key");
    assert.equal(cfg.actorConfigured, true);

    process.env.OPENDIVE_PROVIDER = "openrouter";
    delete process.env.OPENDIVE_API_KEY;
    process.env.OPENROUTER_API_KEY = "openrouter-fallback-key";
    process.env.OPENDIVE_BASE_URL = "https://gateway.example/v1/";
    cfg = loadConfig();
    assert.equal(cfg.baseURL, "https://gateway.example/v1");
    assert.equal(cfg.apiKey, "openrouter-fallback-key");
    assert.equal(cfg.actorConfigured, true);

    for (const key of managedKeys) process.env[key] = "";
    process.env.OPENDIVE_PROVIDER = "ollama";
    process.env.OPENDIVE_MODEL = "qwen3-vl:8b";
    cfg = loadConfig();
    assert.equal(cfg.provider, "ollama");
    assert.equal(cfg.baseURL, "http://127.0.0.1:11434/v1");
    assert.equal(cfg.model, "qwen3-vl:8b");
    assert.equal(cfg.actorConfigured, true);
    assert.ok(cfg.apiKey.length > 0);

    for (const key of managedKeys) process.env[key] = "";
    process.env.OPENDIVE_PROVIDER = "compatible";
    process.env.OPENDIVE_BASE_URL = "https://gateway.example/v1/";
    process.env.OPENDIVE_API_KEY = "gw-test-key";
    process.env.OPENDIVE_MODEL = "vision-tools";
    cfg = loadConfig();
    assert.equal(cfg.provider, "compatible");
    assert.equal(cfg.baseURL, "https://gateway.example/v1");
    assert.equal(cfg.model, "vision-tools");
    assert.equal(cfg.apiKey, "gw-test-key");
    assert.equal(cfg.actorConfigured, true);

    process.env.OPENDIVE_BASE_URL = "";
    cfg = loadConfig();
    assert.equal(cfg.provider, "compatible");
    assert.equal(cfg.actorConfigured, false);
  } finally {
    restore();
  }
});

test("roiDiff: ignores a small cursor near the target but catches a changed control", () => {
  const w = 160;
  const h = 90;
  const base = new Uint8Array(w * h).fill(60);
  const cursor = new Uint8Array(base);
  // 32x64 normalized point is (5,3) in this thumbnail; change 2x2 pixels there.
  for (let y = 2; y < 5; y += 1) for (let x = 4; x < 7; x += 1) cursor[y * w + x] = 230;
  assert.equal(roiDiff(base, cursor, w, h, 32, 64).changed, false);
  const replaced = new Uint8Array(base);
  for (let y = 0; y < 8; y += 1) for (let x = 2; x < 10; x += 1) replaced[y * w + x] = 220;
  assert.equal(roiDiff(base, replaced, w, h, 32, 64).changed, true);
});

test("scroll commands: natural live lines and local scroll parsing", () => {
  const a = parseLiveLine("scroll down a bit");
  assert.ok(a && a.kind === "action");
  assert.deepEqual(a.action, { type: "scroll", dx: 0, dy: 3 });
  const b = parseLiveLine("scroll up 8");
  assert.ok(b && b.kind === "action");
  assert.deepEqual(b.action, { type: "scroll", dx: 0, dy: -8 });
  assert.deepEqual(parseLocalCommand("scroll down a bit")?.action, { type: "scroll", dy: 3 });
  assert.deepEqual(parseLocalCommand("scroll the page")?.action, { type: "scroll", dy: 3 });
  assert.deepEqual(parseLocalCommand("scroll more")?.action, { type: "scroll", dy: 8 });
});

test("installHints: OS-specific package manager commands for dependencies", () => {
  const ubuntu = createInstallContext("linux", 'ID=ubuntu\nID_LIKE=debian\n', ["apt", "dnf"], true);
  const aptTess = installHintFor("tesseract", ubuntu);
  assert.ok(aptTess);
  assert.equal(aptTess.manager, "apt");
  assert.match(aptTess.command, /apt-get install -y tesseract-ocr/);
  assert.equal(aptTess.canAutoInstall, true);
  const aptAtspi = installHintFor("atspi", ubuntu);
  assert.match(aptAtspi?.command || "", /python3-gi gir1\.2-atspi-2\.0/);
  const arch = createInstallContext("linux", 'ID=arch\n', ["pacman"], true);
  assert.match(installHintFor("tesseract", arch)?.command || "", /pacman -S --needed --noconfirm tesseract/);
  const fedora = createInstallContext("linux", 'ID=fedora\n', ["apt", "dnf"], true);
  assert.equal(installHintFor("tesseract", fedora)?.manager, "dnf");
  const mac = createInstallContext("darwin", "", ["brew"], false);
  assert.match(installHintFor("tesseract", mac)?.command || "", /brew install tesseract/);
  const win = createInstallContext("win32", "", ["winget"], false);
  assert.match(installHintFor("tesseract", win)?.command || "", /winget install --id UB-Mannheim\.TesseractOCR -e/);
  const noPkexec = createInstallContext("linux", 'ID=ubuntu\n', ["apt"], false);
  assert.equal(installHintFor("tesseract", noPkexec)?.canAutoInstall, false);
  assert.deepEqual(parseOsRelease('ID="linuxmint"\nID_LIKE="ubuntu debian"\n'), { id: "linuxmint", like: ["ubuntu", "debian"] });
});
