import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  AtspiBridge,
  AtspiBridgeError,
  JsonLineDecoder,
  bridgeRestartDelay,
  type BridgeChildProcess,
  type BridgeSpawnFn,
} from "../src/core/atspiBridge";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeChild extends EventEmitter implements BridgeChildProcess {
  readonly written: string[] = [];
  readonly signals: Array<NodeJS.Signals | number> = [];
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin = {
    write: (chunk: string): boolean => {
      this.written.push(chunk);
      return true;
    },
    end: (): void => {
      this.closed = true;
    },
  };
  closed = false;
  exited = false;
  constructor(readonly pid = 1000) {
    super();
  }
  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    this.signals.push(signal);
    this.closed = true;
    return true;
  }
  emitData(message: unknown): void {
    this.stdout.emit("data", Buffer.from(JSON.stringify(message) + "\n"));
  }
  sendRaw(chunk: string): void {
    this.stdout.emit("data", Buffer.from(chunk));
  }
  exit(code = 0): void {
    if (this.exited) return;
    this.exited = true;
    this.emit("exit", code, null);
  }
}

function makeBridge(options: {
  timeoutMs?: number;
  restartBaseMs?: number;
  restartMaxMs?: number;
  stableMs?: number;
  killGraceMs?: number;
  spawnFn?: BridgeSpawnFn;
  onLog?: (line: string) => void;
} = {}) {
  const children: FakeChild[] = [];
  const spawnFn: BridgeSpawnFn =
    options.spawnFn ??
    (() => {
      const child = new FakeChild(2000 + children.length);
      children.push(child);
      return child as unknown as BridgeChildProcess;
    });
  const bridge = new AtspiBridge({
    scriptPath: "/fake/atspi_find.py",
    spawnFn,
    timeoutMs: options.timeoutMs ?? 150,
    restartBaseMs: options.restartBaseMs ?? 5,
    restartMaxMs: options.restartMaxMs ?? 40,
    stableMs: options.stableMs ?? 500,
    killGraceMs: options.killGraceMs ?? 20,
    onLog: options.onLog,
  });
  return { bridge, children };
}

test("atspi bridge: JSON line decoder handles splits, batches and malformed lines", () => {
  const decoder = new JsonLineDecoder();
  assert.deepEqual(decoder.push('{"id":1,"ok":true}\n{"id":2'), [
    { id: 1, ok: true },
  ]);
  assert.deepEqual(decoder.push(',"ok":false}\nnot json\n[1,2]\n'), [{ id: 2, ok: false }]);
  assert.deepEqual(decoder.push(""), []);
  assert.deepEqual(decoder.push('{"id":3,"ok":true}\n'), [{ id: 3, ok: true }]);
  decoder.reset();
  assert.deepEqual(decoder.push('{"id":4,"ok":true}\n'), [{ id: 4, ok: true }]);
});

test("atspi bridge: restart delay grows exponentially and caps", () => {
  assert.equal(bridgeRestartDelay(0, 100, 5000), 100);
  assert.equal(bridgeRestartDelay(1, 100, 5000), 200);
  assert.equal(bridgeRestartDelay(3, 100, 5000), 800);
  assert.equal(bridgeRestartDelay(9, 100, 5000), 5000);
  assert.equal(bridgeRestartDelay(-2, 100, 5000), 100);
});

test("atspi bridge: frames newline JSON requests and resolves replies by id", async () => {
  const { bridge, children } = makeBridge();
  const pending = bridge.request({ op: "find", target: "Open", pid: 42, wayland: true });
  assert.equal(children.length, 1);
  const child = children[0];
  assert.equal(child.written.length, 1);
  assert.ok(child.written[0].endsWith("\n"));
  const request = JSON.parse(child.written[0].trim());
  assert.deepEqual(request, { id: 1, op: "find", target: "Open", pid: 42, wayland: true });
  child.emitData({ id: request.id, ok: true, hits: [{ name: "Open" }] });
  const response = await pending;
  assert.equal(response.ok, true);
  assert.deepEqual(response.hits, [{ name: "Open" }]);
  assert.equal(bridge.pendingCount, 0);

  const second = bridge.request({ op: "apps" });
  const request2 = JSON.parse(children[0].written[1].trim());
  assert.equal(request2.id, 2);
  child.emitData({ id: 2, ok: true, apps: [{ pid: 1, name: "Chrome" }] });
  assert.deepEqual((await second).apps, [{ pid: 1, name: "Chrome" }]);

  // Responses for unknown ids are ignored without breaking the stream.
  child.emitData({ id: 99, ok: true });
  assert.equal(bridge.pendingCount, 0);
  bridge.shutdown();
});

test("atspi bridge: a per-request timeout rejects and restarts the helper", async () => {
  const { bridge, children } = makeBridge({ timeoutMs: 30, restartBaseMs: 5 });
  const pending = bridge.request({ op: "find", target: "slow" });
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof AtspiBridgeError);
    assert.equal(err.code, "timeout");
    return true;
  });
  assert.equal(bridge.pendingCount, 0);
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
  // The timed-out helper is replaced without a manual retry.
  await sleep(40);
  const retry = bridge.request({ op: "find", target: "fast" });
  assert.equal(children.length, 2);
  const request = JSON.parse(children[1].written[0].trim());
  children[1].emitData({ id: request.id, ok: true, hits: [] });
  assert.equal((await retry).ok, true);
  bridge.shutdown();
});

test("atspi bridge: aborted requests reject without killing the helper", async () => {
  const { bridge, children } = makeBridge();
  const controller = new AbortController();
  const pending = bridge.request({ op: "resolve", target: "Save" }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof AtspiBridgeError);
    assert.equal(err.code, "aborted");
    return true;
  });
  assert.equal(bridge.pendingCount, 0);
  assert.deepEqual(children[0].signals, []);
  // A later request still works on the same child.
  const next = bridge.request({ op: "matches", window: "w", control: "c" });
  const request = JSON.parse(children[0].written[1].trim());
  children[0].emitData({ id: request.id, ok: true, match: { ok: true, x: 1, y: 2, width: 3, height: 4 } });
  assert.equal((await next).ok, true);
  bridge.shutdown();
});

test("atspi bridge: an exit rejects pending work and restarts with backoff", async () => {
  const { bridge, children } = makeBridge({ restartBaseMs: 5 });
  const pending = bridge.request({ op: "find", target: "Open" });
  children[0].exit(1);
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof AtspiBridgeError);
    assert.equal(err.code, "exited");
    return true;
  });
  assert.equal(children.length, 1);
  await sleep(30);
  assert.equal(children.length, 2);
  const retry = bridge.request({ op: "list" });
  const request = JSON.parse(children[1].written[0].trim());
  children[1].emitData({ id: request.id, ok: true, hits: [] });
  assert.equal((await retry).ok, true);
  bridge.shutdown();
});

test("atspi bridge: spawn errors fall back to retries and shutdown stops them", async () => {
  let attempts = 0;
  const logs: string[] = [];
  const spawnFn: BridgeSpawnFn = () => {
    attempts += 1;
    throw new Error("python3 missing");
  };
  const { bridge } = makeBridge({ spawnFn, restartBaseMs: 5, restartMaxMs: 10, onLog: (line) => logs.push(line) });
  await assert.rejects(bridge.request({ op: "apps" }), (err: unknown) => {
    assert.ok(err instanceof AtspiBridgeError);
    assert.equal(err.code, "spawn");
    return true;
  });
  await sleep(40);
  assert.ok(attempts >= 2, "the bridge should retry after a spawn failure");
  bridge.shutdown();
  const before = attempts;
  await sleep(40);
  assert.equal(attempts, before, "shutdown must stop automatic restarts");
  assert.ok(logs.some((line) => line.includes("spawn failed")));
});

test("atspi bridge: shutdown rejects pending requests and terminates the child", async () => {
  const { bridge, children } = makeBridge();
  const pending = bridge.request({ op: "find", target: "Open" });
  assert.equal(bridge.running, true);
  bridge.shutdown();
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof AtspiBridgeError);
    assert.equal(err.code, "shutdown");
    return true;
  });
  assert.equal(children[0].closed, true);
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
  assert.equal(bridge.running, false);
  assert.equal(bridge.pendingCount, 0);
});
