import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  isTrustedSender,
  isTrustedSenderId,
  senderIdOf,
  senderIs,
} from "../src/core/ipcTrust";
import { isSecretEnvName, minimalChildEnv } from "../src/core/scrub";
import {
  isSafeStorageAvailable,
  isWeakSafeStorageBackend,
  keyStorageInfo,
  readKeysFile,
  selectedSafeStorageBackend,
  writeKeysFile,
  type SafeStorageLike,
} from "../src/core/keyVault";
import {
  blackoutBitmap,
  mergeRects,
  parseFocusedSnapshot,
  planFrameRedaction,
  returnNeedsConfirmation,
  scaleFieldBox,
} from "../src/core/frameGuard";
import {
  LIVE_ACTIVE_WINDOW_MS,
  LIVE_IDLE_FRAME_GAP_MS,
  LIVE_POINTER_WAIT_MS,
  LIVE_SETTLE_LAUNCH,
  LIVE_SETTLE_NORMAL,
  liveLineWaitMs,
  liveSettleOptions,
} from "../src/core/latency";
import { parseLiveLocalCommand, parseNumberedSelection, NUMBERED_SELECTION_TTL_MS } from "../src/core/localLane";
import {
  deleteWorkflow,
  findWorkflow,
  loadWorkflows,
  normalizeWorkflowName,
  parseWorkflowCommand,
  validateWorkflowLines,
  workflowLiveLines,
  upsertWorkflow,
} from "../src/core/workflows";
import {
  detectEnvProviderHints,
  detectOllama,
  ollamaBaseUrl,
  ollamaCandidates,
  parseOllamaTags,
  pickOllamaModel,
} from "../src/core/discovery";
import {
  AtspiBridge,
  type BridgeChildProcess,
  type BridgeSpawnFn,
} from "../src/core/atspiBridge";

const SECRET = "sk-or-v1-supersecretvalue1234567890";
const GEMINI = "AIzaSyA1234567890abcdefghijklmnop";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("ipcTrust: sender validation accepts trusted windows and rejects others", () => {
  const settings = { id: 10, isDestroyed: () => false };
  const onboarding = { id: 11, isDestroyed: () => false };
  const bar = { id: 12, isDestroyed: () => false };
  const overlay = { id: 13, isDestroyed: () => false };
  const destroyed = { id: 10, isDestroyed: () => true };

  assert.equal(senderIs(settings, settings), true);
  assert.equal(senderIs({ id: 10 }, { id: 10 }), true);
  assert.equal(senderIs({ id: 10 }, { id: 11 }), false);
  assert.equal(senderIs(null, settings), false);
  assert.equal(senderIs(destroyed, { id: 10 }), false);

  assert.equal(isTrustedSender(settings, [settings, onboarding]), true);
  assert.equal(isTrustedSender(overlay, [settings, onboarding]), false);
  assert.equal(isTrustedSender({ id: 12 }, [settings, onboarding, bar]), true);
  assert.equal(isTrustedSender({ id: 10, isDestroyed: () => true }, [settings]), false);
  assert.equal(isTrustedSender(undefined, [settings]), false);

  assert.equal(isTrustedSenderId(10, [10, 11]), true);
  assert.equal(isTrustedSenderId(13, [10, 11]), false);
  assert.equal(isTrustedSenderId(null, [10]), false);
  assert.equal(senderIdOf({ sender: { id: 42 } }), 42);
  assert.equal(senderIdOf({ sender: { id: "x" } }), null);
  assert.equal(senderIdOf(null), null);
});

test("scrub: minimal child env keeps only session variables and strips API keys", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/tester",
    USER: "tester",
    LOGNAME: "tester",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
    XDG_RUNTIME_DIR: "/run/user/1000",
    XAUTHORITY: "/home/tester/.Xauthority",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    TMPDIR: "/tmp",
    PULSE_SERVER: "unix:/run/user/1000/pulse/native",
    GEMINI_API_KEY: GEMINI,
    DEEPSEEK_API_KEY: SECRET,
    OPENROUTER_API_KEY: SECRET,
    GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz0123",
    HF_TOKEN: "hf_abcdefghijklmnop",
    MY_CUSTOM_VALUE: "not-allowed",
    OPENDIVE_API_KEY: SECRET,
    OPENDIVE_PID: "999",
  };
  assert.equal(isSecretEnvName("GEMINI_API_KEY"), true);
  const child = minimalChildEnv(env, { OPENDIVE_PID: "123", EXTRA_SECRET_TOKEN: "nope", EXTRA: "x" });
  for (const kept of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "TMPDIR",
    "PULSE_SERVER",
  ]) {
    assert.equal(child[kept], (env as Record<string, string>)[kept], `${kept} should survive`);
  }
  for (const stripped of [
    "GEMINI_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENROUTER_API_KEY",
    "GITHUB_TOKEN",
    "HF_TOKEN",
    "MY_CUSTOM_VALUE",
    "OPENDIVE_API_KEY",
    "EXTRA_SECRET_TOKEN",
  ]) {
    assert.equal(child[stripped], undefined, `${stripped} should be stripped`);
  }
  assert.equal(child.OPENDIVE_PID, "123");
  assert.equal(child.EXTRA, "x");
});

class FakeChild extends EventEmitter implements BridgeChildProcess {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly written: string[] = [];
  readonly stdin = {
    write: (chunk: string): boolean => {
      this.written.push(chunk);
      return true;
    },
    end: () => {},
  };
  constructor(readonly pid = 1001) {
    super();
  }
  kill(): boolean {
    return true;
  }
}

test("atspi bridge: spawned helper receives sanitized environment without API keys", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  const previousOpenRouter = process.env.OPENROUTER_API_KEY;
  process.env.GEMINI_API_KEY = GEMINI;
  process.env.OPENROUTER_API_KEY = SECRET;
  let capturedEnv: NodeJS.ProcessEnv | undefined;
  let child: FakeChild | null = null;
  const spawnFn: BridgeSpawnFn = (_cmd, _args, options) => {
    capturedEnv = options.env;
    child = new FakeChild();
    return child as unknown as BridgeChildProcess;
  };
  const bridge = new AtspiBridge({
    scriptPath: "/fake/atspi_find.py",
    timeoutMs: 200,
    spawnFn,
  });
  try {
    const pendingPromise = bridge.request({ op: "apps" });
    const childRef = child as unknown as FakeChild;
    assert.ok(childRef, "bridge should spawn the helper");
    assert.ok(capturedEnv, "spawn options should include env");
    assert.equal(capturedEnv.GEMINI_API_KEY, undefined);
    assert.equal(capturedEnv.OPENROUTER_API_KEY, undefined);
    assert.equal(capturedEnv.OPENDIVE_PID, String(process.pid));
    const request = JSON.parse(childRef.written[0].trim());
    childRef.emitDataForTest?.({ id: request.id, ok: true, apps: [] });
    const response = await pendingPromise;
    assert.equal(response.ok, true);
  } finally {
    bridge.shutdown();
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
    if (previousOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousOpenRouter;
  }
});

// Attach a helper for the fake child above without changing the shared interface.
declare module "node:events" {
  interface EventEmitter {
    emitDataForTest?(message: unknown): void;
  }
}
FakeChild.prototype.emitDataForTest = function emitDataForTest(this: FakeChild, message: unknown) {
  this.stdout.emit("data", Buffer.from(JSON.stringify(message) + "\n"));
};

function mockStorage(backend?: string): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from("enc:" + Buffer.from(plain, "utf8").toString("base64"), "utf8"),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad ciphertext");
      return Buffer.from(text.slice(4), "base64").toString("utf8");
    },
    ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
  };
}

test("keyVault: Linux basic_text backend is treated as weak and reported honestly", () => {
  const dir = tempDir("opendive-basic-text-");
  try {
    const weak = mockStorage("basic_text");
    const strong = mockStorage("gnome_libsecret");
    assert.equal(isWeakSafeStorageBackend("basic_text"), true);
    assert.equal(isWeakSafeStorageBackend("gnome_libsecret"), false);
    assert.equal(selectedSafeStorageBackend(weak), "basic_text");
    assert.equal(selectedSafeStorageBackend(null), null);
    assert.equal(isSafeStorageAvailable(weak), false);
    assert.equal(isSafeStorageAvailable(strong), true);
    assert.deepEqual(keyStorageInfo(weak, true), { encrypted: false, backend: "basic_text", weakBackend: true });
    assert.deepEqual(keyStorageInfo(strong, true), { encrypted: true, backend: "gnome_libsecret", weakBackend: false });
    assert.deepEqual(keyStorageInfo(null, true), { encrypted: true, backend: "none", weakBackend: false });

    const file = path.join(dir, "keys.json");
    const written = writeKeysFile(file, { geminiApiKey: GEMINI }, weak);
    assert.equal(written.encrypted, false);
    assert.equal(written.plaintextFallback, true);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(raw.geminiApiKey, GEMINI);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    const read = readKeysFile(file, weak);
    assert.equal(read.encrypted, false);
    assert.match(read.warning || "", /basic_text/);
    assert.equal(read.keys.geminiApiKey, GEMINI);

    // An envelope written by a strong backend must not stay marked encrypted
    // when the backend degrades to basic_text: it is rewritten as warned 0600 plaintext.
    const envelopeFile = path.join(dir, "envelope.json");
    const strongWrite = writeKeysFile(envelopeFile, { geminiApiKey: GEMINI }, strong);
    assert.equal(strongWrite.encrypted, true);
    assert.ok(!fs.readFileSync(envelopeFile, "utf8").includes(GEMINI));
    const degraded = readKeysFile(envelopeFile, weak);
    assert.equal(degraded.encrypted, false);
    assert.match(degraded.warning || "", /basic_text/);
    assert.equal(degraded.keys.geminiApiKey, GEMINI);
    assert.ok(fs.readFileSync(envelopeFile, "utf8").includes(GEMINI));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("frameGuard: scale, merge, redact and withhold plans", () => {
  const geometry = { frameWidth: 1280, frameHeight: 800, screenWidth: 1920, screenHeight: 1200, offsetX: 0, offsetY: 0 };
  assert.deepEqual(scaleFieldBox([150, 300, 300, 150], geometry), { x: 100, y: 200, width: 200, height: 100 });
  assert.deepEqual(
    scaleFieldBox([100, 200, 200, 100], { ...geometry, frameWidth: 1000, frameHeight: 500, screenWidth: 1920, screenHeight: 1080, offsetX: 80, offsetY: 20 }),
    { x: 11, y: 84, width: 104, height: 46 },
  );
  assert.equal(scaleFieldBox([5000, 5000, 10, 10], geometry), null);
  assert.equal(scaleFieldBox(null, geometry), null);
  assert.equal(scaleFieldBox([1, 1, 0, 10], geometry), null);

  const merged = mergeRects(
    [
      { x: 10, y: 10, width: 20, height: 20 },
      { x: 25, y: 25, width: 20, height: 20 },
      { x: 100, y: 100, width: 10, height: 10 },
    ],
    0,
  );
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], { x: 10, y: 10, width: 35, height: 35 });

  assert.equal(planFrameRedaction(null, geometry).action, "send");
  assert.equal(planFrameRedaction({ available: false, focused: null, sensitiveFields: [] }, geometry).action, "send");
  assert.equal(
    planFrameRedaction({ available: true, focused: { role: "push button", name: "Save", box: [0, 0, 10, 10] }, sensitiveFields: [] }, geometry)
      .action,
    "send",
  );

  const focusedPassword = {
    available: true,
    focused: { role: "password text", name: "Password", password: true, sensitive: true, box: [150, 300, 300, 150] },
    sensitiveFields: [],
  };
  const redacted = planFrameRedaction(focusedPassword, geometry);
  assert.equal(redacted.action, "redact");
  assert.equal(redacted.focusedPassword, true);
  assert.equal(redacted.rects.length, 1);
  assert.ok(redacted.rects[0].x <= 100 && redacted.rects[0].y <= 200);
  assert.ok(redacted.rects[0].x + redacted.rects[0].width >= 300);
  assert.ok(redacted.rects[0].y + redacted.rects[0].height >= 300);

  const unknownExtents = planFrameRedaction(
    { available: true, focused: { role: "password text", name: "Password", password: true, box: null }, sensitiveFields: [] },
    geometry,
  );
  assert.equal(unknownExtents.action, "withhold");
  assert.equal(unknownExtents.reason, "focused-password-extents-unknown");

  const outside = planFrameRedaction(
    { available: true, focused: { role: "password text", name: "Password", password: true, box: [5000, 5000, 100, 30] }, sensitiveFields: [] },
    geometry,
  );
  assert.equal(outside.action, "withhold");

  const unfocusedField = planFrameRedaction(
    {
      available: true,
      focused: { role: "entry", name: "Search", box: [10, 10, 100, 30] },
      sensitiveFields: [{ role: "password text", name: "PIN", box: [150, 300, 300, 150] }],
    },
    geometry,
  );
  assert.equal(unfocusedField.action, "redact");
  assert.equal(unfocusedField.focusedPassword, false);

  const badGeometry = planFrameRedaction(focusedPassword, { ...geometry, frameWidth: 0 });
  assert.equal(badGeometry.action, "withhold");
  assert.equal(badGeometry.reason, "geometry-unknown");

  const parsed = parseFocusedSnapshot({
    ok: true,
    focused: { role: "entry", name: "Password", password: true, sensitive: true, box: [10, 20, 100, 30] },
    sensitive_fields: [{ role: "password text", name: "Password", box: [10, 20, 100, 30] }],
  });
  assert.equal(parsed.available, true);
  assert.equal(parsed.focused?.box?.[2], 100);
  assert.equal(parsed.sensitiveFields.length, 1);
  assert.equal(parseFocusedSnapshot({ ok: false }).available, false);
  assert.equal(parseFocusedSnapshot([]).available, false);

  const bitmap = Buffer.alloc(4 * 4 * 4, 200);
  const pixels = blackoutBitmap(bitmap, 4, 4, [{ x: 1, y: 1, width: 2, height: 2 }]);
  assert.equal(pixels, 4);
  const at = (x: number, y: number) => bitmap[(y * 4 + x) * 4];
  assert.deepEqual([at(1, 1), at(1, 1) + 1, at(1, 1) + 2, at(1, 1) + 3].map((_, i) => bitmap[(1 * 4 + 1) * 4 + i]), [0, 0, 0, 255]);
  assert.equal(at(0, 0), 200);
  assert.equal(at(3, 3), 200);
  assert.equal(blackoutBitmap(Buffer.alloc(1), 4, 4, [{ x: 0, y: 0, width: 4, height: 4 }]), 0);
});

test("frameGuard: Return in a password field or ambiguous context requires confirmation", () => {
  const passwordField = { role: "password text", name: "Password", password: true, sensitive: true, box: [0, 0, 10, 10] };
  const normalField = { role: "entry", name: "Search", password: false, sensitive: false, box: [0, 0, 10, 10] };
  assert.deepEqual(
    returnNeedsConfirmation({ actionType: "key", keys: ["Return"], focusedField: passwordField, focusedAvailable: true }),
    { review: true, reason: "return-in-password-field" },
  );
  assert.deepEqual(
    returnNeedsConfirmation({ actionType: "key", keys: ["Enter"], focusedField: passwordField, focusedAvailable: true, allowSecretReturn: true }),
    { review: false, reason: "explicitly-allowed" },
  );
  assert.equal(
    returnNeedsConfirmation({ actionType: "key", keys: ["Return"], focusedField: normalField, focusedAvailable: true }).review,
    false,
  );
  assert.equal(
    returnNeedsConfirmation({ actionType: "key", keys: ["Return"], focusedField: null, focusedAvailable: false, sensitiveContext: true })
      .review,
    true,
  );
  assert.equal(
    returnNeedsConfirmation({ actionType: "key", keys: ["Return"], focusedField: null, focusedAvailable: true, sensitiveContext: true })
      .review,
    false,
  );
  assert.equal(returnNeedsConfirmation({ actionType: "key", keys: ["escape"] }).review, false);
  assert.equal(returnNeedsConfirmation({ actionType: "click", keys: ["Return"] }).review, false);
});

test("latency: normal settle, launch settle, and per-line waits stay within budgets", () => {
  assert.equal(LIVE_SETTLE_NORMAL.minMs, 80);
  assert.equal(LIVE_SETTLE_NORMAL.settleMs, 120);
  assert.equal(LIVE_SETTLE_NORMAL.timeoutMs, 450);
  assert.deepEqual(liveSettleOptions(false), { ...LIVE_SETTLE_NORMAL });
  assert.deepEqual(liveSettleOptions(true), { ...LIVE_SETTLE_LAUNCH });
  assert.equal(LIVE_SETTLE_LAUNCH.minMs, 150);
  assert.ok(LIVE_SETTLE_LAUNCH.timeoutMs >= 2000);
  assert.equal(LIVE_POINTER_WAIT_MS, 50);
  assert.equal(liveLineWaitMs("click"), 50);
  assert.equal(liveLineWaitMs("scroll"), 50);
  assert.equal(liveLineWaitMs("drag"), 50);
  const keyboardWait = liveLineWaitMs("key");
  assert.ok(keyboardWait >= 15 && keyboardWait <= 20, `keyboard wait ${keyboardWait} in 15-20ms`);
  assert.equal(liveLineWaitMs("type"), keyboardWait);
  assert.equal(liveLineWaitMs("launch"), keyboardWait);
  assert.equal(LIVE_ACTIVE_WINDOW_MS, 8000);
  assert.equal(LIVE_IDLE_FRAME_GAP_MS, 2000);
});

test("local lane: numbered selection resolves saved show_numbers controls", () => {
  const numbered = [
    { n: 1, click_x: 100, click_y: 200, name: "Open", box: [80, 180, 120, 220] },
    { n: 2, click_x: 500, click_y: 600, name: "Save" },
  ];
  assert.equal(NUMBERED_SELECTION_TTL_MS, 60_000);
  const picked = parseNumberedSelection("click number 2", numbered);
  assert.ok(picked);
  assert.equal(picked.n, 2);
  assert.equal(picked.control.click_x, 500);
  assert.equal(parseNumberedSelection("Opendive, click 1 please", numbered)?.n, 1);
  assert.equal(parseNumberedSelection("click 9", numbered), null);
  assert.equal(parseNumberedSelection("click 2", undefined), null);

  const command = parseLiveLocalCommand("click number 1", { numbered });
  assert.ok(command && command.kind === "click-number");
  assert.deepEqual(command.action, { type: "click", x: 100, y: 200 });
  assert.equal(command.signature, "click-number:1");
  assert.equal(parseLiveLocalCommand("click 1", { numbered: [] }), null);
});

test("workflows: parser, cursor-only validation, and temp-dir store", () => {
  const dir = tempDir("opendive-workflows-");
  try {
    const file = path.join(dir, "workflows.json");
    assert.equal(normalizeWorkflowName("  Scroll Test!! "), "scroll test");

    const save = parseWorkflowCommand("workflow save Scroll Test: scroll down 2; click box 10 10 20 20");
    assert.ok(save && save.kind === "save");
    assert.equal(save.error, undefined);
    assert.equal(save.name, "scroll test");
    assert.deepEqual(save.lines, ["scroll down 2", "click box 10 10 20 20"]);

    const launch = parseWorkflowCommand("workflow save Bad: open chrome");
    assert.ok(launch && launch.kind === "save");
    assert.match(launch.error || "", /Launch lines are not allowed/);
    assert.equal(validateWorkflowLines("scroll down 1\nlaunch calculator").ok, false);
    assert.equal(validateWorkflowLines("say hello").ok, false);
    assert.equal(validateWorkflowLines("").ok, false);

    const run = parseWorkflowCommand("run workflow Scroll Test");
    assert.deepEqual(run, { kind: "run", name: "scroll test" });
    assert.deepEqual(parseWorkflowCommand("list workflows"), { kind: "list" });
    assert.deepEqual(parseWorkflowCommand("delete workflow Scroll Test"), { kind: "delete", name: "scroll test" });

    const saved = upsertWorkflow(file, "Scroll Test", ["scroll down 2", "press ctrl+0"]);
    assert.equal(saved.ok, true);
    assert.equal(saved.workflow?.name, "scroll test");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    const loaded = loadWorkflows(file);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].name, "scroll test");
    assert.equal(findWorkflow(loaded, "scroll test")?.lines[1], "press ctrl+0");
    const liveLines = workflowLiveLines(loaded[0]);
    assert.equal(liveLines.commands.length, 2);
    assert.deepEqual(liveLines.rejected, []);

    const replaced = upsertWorkflow(file, "scroll test", ["click box 1 1 5 5"]);
    assert.equal(replaced.workflows.length, 1);
    assert.deepEqual(loadWorkflows(file)[0].lines, ["click box 1 1 5 5"]);

    const local = parseLiveLocalCommand("run workflow scroll test", { workflows: loadWorkflows(file) });
    assert.ok(local && local.kind === "workflow-run");
    assert.deepEqual(local.lines, ["click box 1 1 5 5"]);
    const listed = parseLiveLocalCommand("list workflows", { workflows: loadWorkflows(file) });
    assert.ok(listed && listed.kind === "workflow-list");
    assert.match(listed.summary, /scroll test/);
    const denied = parseLiveLocalCommand("workflow save Bad: open chrome", { workflows: [] });
    assert.equal(denied, null);

    const removed = deleteWorkflow(file, "scroll test");
    assert.equal(removed.removed, true);
    assert.deepEqual(loadWorkflows(file), []);
    assert.equal(deleteWorkflow(file, "scroll test").removed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("discovery: Ollama loopback detection and local provider env hints are injectable", async () => {
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: "localhost:9999" }), "http://localhost:9999");
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: "http://127.0.0.1:11434/api" }), "http://127.0.0.1:11434");
  assert.equal(ollamaBaseUrl({}), "http://127.0.0.1:11434");
  assert.ok(ollamaCandidates({ OLLAMA_HOST: "localhost:9999" }).includes("http://localhost:9999"));
  assert.deepEqual(parseOllamaTags({ models: [{ name: "llava:latest" }, { name: "llava:latest" }, { model: "qwen2.5vl:7b" }] }), [
    "llava:latest",
    "qwen2.5vl:7b",
  ]);
  assert.equal(pickOllamaModel(["llama3:8b", "qwen2.5vl:7b"]), "qwen2.5vl:7b");
  assert.equal(pickOllamaModel([]), null);

  let requested = "";
  const fetched = await detectOllama({
    env: { OLLAMA_HOST: "127.0.0.1:11434" },
    timeoutMs: 50,
    fetchFn: (async (url: string | URL | Request) => {
      requested = String(url);
      return new Response(JSON.stringify({ models: [{ name: "gemma3:4b" }] }), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(requested, "http://127.0.0.1:11434/api/tags");
  assert.equal(fetched.detected, true);
  assert.equal(fetched.baseURL, "http://127.0.0.1:11434/v1");
  assert.deepEqual(fetched.models, ["gemma3:4b"]);

  let fetchCalls = 0;
  const disabled = await detectOllama({
    env: { OLLAMA_HOST: "127.0.0.1:11434" },
    enabled: false,
    fetchFn: (async () => {
      fetchCalls += 1;
      return new Response("{}");
    }) as typeof fetch,
  });
  assert.equal(disabled.skipped, true);
  assert.equal(fetchCalls, 0);

  const unreachable = await detectOllama({
    env: { OLLAMA_HOST: "127.0.0.1:11434" },
    timeoutMs: 50,
    fetchFn: (async () => {
      throw new TypeError("connection refused");
    }) as typeof fetch,
  });
  assert.equal(unreachable.detected, false);
  assert.deepEqual(unreachable.models, []);
  assert.equal(unreachable.error, "not reachable");

  const hints = detectEnvProviderHints({
    DEEPSEEK_API_KEY: SECRET,
    DEEPSEEK_BASE_URL: "http://127.0.0.1:8000/v1",
    OPENDIVE_BASE_URL: "http://localhost:1234/v1",
    OPENDIVE_MODEL: "local-model",
    OPENDIVE_API_KEY: GEMINI,
    OPENROUTER_API_KEY: SECRET,
  });
  const deepseek = hints.find((h) => h.id === "deepseek");
  assert.ok(deepseek);
  assert.equal(deepseek.configured, true);
  assert.equal(deepseek.baseURL, "http://127.0.0.1:8000/v1");
  const compatible = hints.find((h) => h.id === "compatible");
  assert.ok(compatible);
  assert.equal(compatible.configured, true);
  assert.equal(compatible.baseURL, "http://localhost:1234/v1");
  assert.equal(compatible.model, "local-model");
  assert.ok(!JSON.stringify(hints).includes(SECRET));
  assert.ok(!JSON.stringify(hints).includes(GEMINI));
  const ollamaHint = hints.find((h) => h.id === "ollama");
  assert.equal(ollamaHint?.baseURL, "http://127.0.0.1:11434/v1");
});
