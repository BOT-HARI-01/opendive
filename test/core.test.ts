import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { extractJpegs, FrameBus, GstPipeWireCapture } from "../src/platform/capture";
import { PortalExecutor, VirtualExecutor, launchCommand } from "../src/platform/injector";
import { nativeLaunchCommand, resolveNativePoint } from "../src/platform/native";
import { charToKeysym, parseChord, textToKeysyms, KeyError } from "../src/platform/keys";
import { parseLocalCommand, requiresConfirmation } from "../src/core/policy";
import { AgentSession, type FrameProvider } from "../src/core/session";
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
  assert.equal(launchCommand("chrome").cmd, "google-chrome");
  assert.deepEqual(launchCommand("https://example.com").args, ["--new-window", "https://example.com"]);
  assert.deepEqual(launchCommand("example.com").args, ["--new-window", "https://example.com"]);
  assert.equal(launchCommand("gnome-calculator").cmd, "gtk-launch");
  assert.throws(() => launchCommand("rm -rf /"));
  const fakePortal = { stream: { width: 1920, height: 1080 } } as any;
  const exec = new PortalExecutor(fakePortal);
  assert.deepEqual(exec.resolve(500, 500), { x: 960, y: 540 });
  assert.deepEqual(exec.resolve(2000, -50), { x: 1920, y: 0 });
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
  assert.deepEqual(parseLocalCommand("press ctrl + l")?.action, { type: "key", keys: ["ctrl", "l"] });
  assert.deepEqual(parseLocalCommand("scroll down 5")?.action, { type: "scroll", dy: 5 });
  assert.equal(parseLocalCommand("find the settings page and enable dark mode"), null);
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
