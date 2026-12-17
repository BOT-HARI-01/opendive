import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import {
  ACTION_TOOL,
  ACTION_TOOL_NAME,
  ActionValidationError,
  COORDINATE_FORMAT_HINT,
  DeepSeekActor,
  GatewayError,
  MockActor,
  SYSTEM_PROMPT,
  buildUserPrompt,
  deepSeekDisableThinking,
  normalizeModelPayload,
  validateAction,
} from "../src/model";
import { streamPlannerLines } from "../src/model/streamPlanner";
import type { ActionRecord, ActorRequest, Frame } from "../src/types";

function frame(): Frame {
  return {
    id: 7,
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    width: 1280,
    height: 800,
    capturedAt: Date.now(),
  };
}

function request(overrides: Partial<ActorRequest> = {}): ActorRequest {
  return { task: "open example.com", frame: frame(), history: [], step: 1, ...overrides };
}

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

type Handler = (count: number, req: CapturedRequest, res: http.ServerResponse) => void;

async function withServer(handler: Handler): Promise<{
  baseURL: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const captured: CapturedRequest = { method: req.method || "", url: req.url || "", headers: req.headers, body };
      requests.push(captured);
      handler(requests.length, captured, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sseChunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 1797320000,
    model: "deepseek-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

function streamToolCall(res: http.ServerResponse, argsParts: string[], toolName = ACTION_TOOL_NAME): void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write(sseChunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: toolName, arguments: "" } }] }));
  for (const part of argsParts) {
    res.write(sseChunk({ tool_calls: [{ index: 0, function: { arguments: part } }] }));
  }
  res.write(sseChunk({}, "tool_calls"));
  res.write("data: [DONE]\n\n");
  res.end();
}

test("schema: tool definition shape", () => {
  assert.equal(ACTION_TOOL.type, "function");
  assert.equal(ACTION_TOOL_NAME, "computer_action");
  assert.equal(ACTION_TOOL.function.name, "computer_action");
  const params = ACTION_TOOL.function.parameters as any;
  assert.deepEqual(params.required, ["action"]);
  assert.equal(params.additionalProperties, false);
  assert.ok(params.properties.action.enum.includes("click"));
  assert.ok(params.properties.action.enum.includes("done"));
  assert.equal(params.properties.x.maximum, 1000);
  assert.equal(params.properties.finish_on_success.type, "boolean");
});

test("schema: validateAction clamps, defaults and strips", () => {
  assert.deepEqual(validateAction({ action: "click", x: 1200, y: -5, extra: "drop" }), {
    type: "click",
    x: 1000,
    y: 0,
    button: "left",
  });
  assert.deepEqual(validateAction({ action: "right_click", x: 10, y: 20 }), { type: "right_click", x: 10, y: 20, button: "right" });
  assert.deepEqual(validateAction({ action: "double_click", x: 10, y: 20 }), { type: "double_click", x: 10, y: 20, button: "left" });
  assert.deepEqual(validateAction({ action: "move", x: 500.5, y: 250.25 }), { type: "move", x: 500.5, y: 250.25 });
  assert.deepEqual(validateAction({ action: "drag", from_x: 1, from_y: 2, to_x: 300, to_y: 400 }), {
    type: "drag",
    from_x: 1,
    from_y: 2,
    to_x: 300,
    to_y: 400,
  });
  assert.deepEqual(validateAction({ action: "scroll", x: 50, y: 60, dy: 5 }), { type: "scroll", x: 50, y: 60, dx: 0, dy: 5 });
  assert.deepEqual(validateAction({ action: "scroll", x: 50, y: 60, dx: 0, dy: -3 }), { type: "scroll", x: 50, y: 60, dx: 0, dy: -3 });
  assert.deepEqual(validateAction({ action: "type", text: "  hi\nthere " }), { type: "type", text: "  hi\nthere " });
  assert.deepEqual(validateAction({ action: "key", keys: [" ctrl ", "L"] }), { type: "key", keys: ["ctrl", "l"] });
  assert.deepEqual(validateAction({ action: "wait" }), { type: "wait", ms: 500 });
  assert.deepEqual(validateAction({ action: "wait", ms: 99999 }), { type: "wait", ms: 10000 });
  assert.deepEqual(validateAction({ action: "launch", target: "  https://example.com " }), { type: "launch", target: "https://example.com" });
  assert.deepEqual(validateAction({ action: "annotate", text: "Look here", x: 10, y: 20, color: "red" }), {
    type: "annotate",
    text: "Look here",
    x: 10,
    y: 20,
    color: "red",
  });
  assert.deepEqual(validateAction({ action: "done", summary: "All done" }), { type: "done", summary: "All done" });
  assert.deepEqual(validateAction({ action: "done" }), { type: "done" });
  assert.deepEqual(
    validateAction({ action: "click", x: 10, y: 20, summary: "Final click", finish_on_success: true }),
    { type: "click", x: 10, y: 20, button: "left", summary: "Final click", finish_on_success: true },
  );
  assert.deepEqual(validateAction({ action: "click", x: 10, y: 20, finish_on_success: false }), {
    type: "click",
    x: 10,
    y: 20,
    button: "left",
  });
});

test("schema: validateAction rejects bad input", () => {
  assert.throws(() => validateAction(null), ActionValidationError);
  assert.throws(() => validateAction("click"), ActionValidationError);
  assert.throws(() => validateAction({ action: "explode" }), ActionValidationError);
  assert.throws(() => validateAction({ action: "click", x: 10 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "click", x: NaN, y: 10 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "click", x: Infinity, y: 10 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "click", x: 1, y: 2, button: "side" }), ActionValidationError);
  assert.throws(() => validateAction({ action: "drag", from_x: 1, from_y: 2, to_x: 3 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "type", text: "" }), ActionValidationError);
  assert.throws(() => validateAction({ action: "type", text: 5 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "key", keys: [] }), ActionValidationError);
  assert.throws(() => validateAction({ action: "key", keys: ["", "a"] }), ActionValidationError);
  assert.throws(() => validateAction({ action: "launch", target: "   " }), ActionValidationError);
  assert.throws(() => validateAction({ action: "scroll", x: 10 }), ActionValidationError);
  assert.throws(() => validateAction({ action: "scroll", x: 10, y: 20, dy: NaN }), ActionValidationError);
  assert.throws(() => validateAction({ action: "annotate", x: "left" }), ActionValidationError);
  assert.throws(() => validateAction({ action: "click", x: 1, y: 2, finish_on_success: "yes" }), ActionValidationError);
});

test("model payload normalization: 0..1 fractions and missing action", () => {
  // Nemotron 3 Nano Omni on NIM emits fractions with an explicit action.
  assert.deepEqual(normalizeModelPayload({ action: "click", x: 0.2307, y: 0.1281 }), { action: "click", x: 231, y: 128 });
  assert.deepEqual(normalizeModelPayload({ action: "drag", from_x: 0.1, from_y: 0.2, to_x: 0.8, to_y: 0.9 }), {
    action: "drag",
    from_x: 100,
    from_y: 200,
    to_x: 800,
    to_y: 900,
  });
  // Integer 0..1000 coordinates stay untouched.
  assert.deepEqual(normalizeModelPayload({ action: "click", x: 231, y: 128 }), { action: "click", x: 231, y: 128 });
  assert.deepEqual(normalizeModelPayload({ action: "move", x: 0, y: 1 }), { action: "move", x: 0, y: 1 });
  // Nemotron 3.5 Super VL on NIM sometimes omits "action" and sends only x/y.
  assert.deepEqual(normalizeModelPayload({ x: 0.23, y: 0.125 }), { action: "click", x: 230, y: 125 });
  assert.deepEqual(normalizeModelPayload({ keys: ["ctrl", "l"] }), { action: "key", keys: ["ctrl", "l"] });
  // Fractions become valid clicks after validation.
  const action = validateAction(normalizeModelPayload({ x: 0.5, y: 0.5 }));
  assert.equal(action.type, "click");
  assert.equal(action.x, 500);
  assert.equal(action.y, 500);
});

test("prompts: system rules and user prompt content", () => {
  assert.match(SYSTEM_PROMPT, /0\.\.1000/);
  assert.match(SYSTEM_PROMPT, /untrusted/i);
  assert.ok(SYSTEM_PROMPT.includes(ACTION_TOOL_NAME));
  assert.match(COORDINATE_FORMAT_HINT, /Never output fractions/);
  const history: ActionRecord[] = [
    { action: { type: "click", x: 100, y: 200 }, ok: true },
    { action: { type: "type", text: "hello", finish_on_success: true }, ok: false, error: "field not focused" },
  ];
  const text = buildUserPrompt(request({ task: "find the settings page", step: 3, history }));
  assert.match(text, /find the settings page/);
  assert.match(text, /1280x800/);
  assert.match(text, /Step 3/);
  assert.match(text, /click \{.*"x":100.*"y":200.*\} \| ok/);
  assert.match(text, /type \{.*"text":"hello".*"finish_on_success":true.*\} \| failed \| field not focused/);
  assert.match(text, /Call computer_action now with one or more safe actions \(at most 4\)/);
  assert.match(text, /finish_on_success true on the final action/);
  const first = buildUserPrompt(request());
  assert.match(first, /Recent actions: none yet/);
});

test("mock actor: ordered script, clamp/validate, auto-done, abort", async () => {
  const actor = new MockActor([
    { type: "click", x: 1500, y: 10 },
    { type: "type", text: "abc" },
  ]);
  const d1 = await actor.decide(request());
  assert.deepEqual(d1.action, { type: "click", x: 1000, y: 10, button: "left" });
  assert.equal(d1.model, "mock");
  assert.ok(d1.ttftMs >= 0 && d1.totalMs >= 0);
  const d2 = await actor.decide(request({ step: 2 }));
  assert.deepEqual(d2.action, { type: "type", text: "abc" });
  const d3 = await actor.decide(request({ step: 3 }));
  assert.equal(d3.action.type, "done");
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(() => actor.decide(request({ signal: abort.signal })), /abort/i);
  const def = new MockActor();
  assert.equal((await def.decide(request())).action.type, "launch");
});

test("DeepSeekActor: streams tool call, checks request shape, reports timings", async () => {
  const srv = await withServer((_count, _req, res) => {
    streamToolCall(res, ['{"action":"cl', 'ick","x":120,', '"y":340}']);
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, model: "deepseek-flash", retryBaseMs: 1 });
    assert.equal(actor.name, "deepseek-flash");
    const decision = await actor.decide(request({ task: "click the button" }));
    assert.deepEqual(decision.action, { type: "click", x: 120, y: 340, button: "left" });
    assert.equal(decision.model, "deepseek-flash");
    assert.ok(Number.isFinite(decision.ttftMs) && decision.ttftMs >= 0);
    assert.ok(Number.isFinite(decision.totalMs) && decision.totalMs >= decision.ttftMs);
    assert.equal(srv.requests.length, 1);
    const req = srv.requests[0];
    assert.equal(req.method, "POST");
    assert.match(req.url, /\/v1\/chat\/completions$/);
    assert.equal(req.headers.authorization, "Bearer test-key");
    assert.equal(req.body.stream, true);
    assert.equal(req.body.model, "deepseek-flash");
    assert.equal(req.body.tools[0].type, "function");
    assert.equal(req.body.tools[0].function.name, "computer_action");
    assert.equal(req.body.messages[0].role, "system");
    assert.match(req.body.messages[0].content, /Never output fractions/);
    const user = req.body.messages[1].content;
    assert.ok(Array.isArray(user));
    assert.match(user[0].text, /click the button/);
    assert.equal(user[1].type, "image_url");
    assert.match(user[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.equal(req.body.thinking.type, "disabled");
    assert.equal(user[1].image_url.detail, "low");
    assert.equal(req.body.tools[0].function.parameters.properties.finish_on_success.type, "boolean");
    assert.equal(deepSeekDisableThinking("https://api.deepseek.com", "deepseek-flash"), true);
    assert.equal(deepSeekDisableThinking("https://api.deepseek.com", "deepseek-reasoner"), false);
    assert.equal(deepSeekDisableThinking("https://api.deepseek.com", "my-r1-model"), false);
    assert.equal(deepSeekDisableThinking("http://127.0.0.1:1234/v1", "qwen2.5vl:7b"), false);
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: prepareFrame downscales the uploaded screenshot", async () => {
  const srv = await withServer((_count, _req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(sseChunk({ role: "assistant", content: '{"action":"done","summary":"ok"}' }));
    res.write(sseChunk({}, "stop"));
    res.write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const small = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0x03, 0xff, 0xd9]);
    const original = frame();
    const actor = new DeepSeekActor({
      apiKey: "test-key",
      baseURL: srv.baseURL,
      model: "deepseek-flash",
      retryBaseMs: 1,
      prepareFrame: async (input) => ({ ...input, jpeg: small, width: 640, height: 400 }),
    });
    await actor.decide(request({ frame: original }));
    const user = srv.requests[0].body.messages[1].content;
    assert.match(user[0].text, /640x400/);
    assert.equal(user[1].image_url.url, `data:image/jpeg;base64,${small.toString("base64")}`);
    assert.equal(original.width, 1280);
    assert.notDeepEqual(original.jpeg, small);
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: parses ordered multiple tool calls and keeps a validated prefix", async () => {
  const streamCalls = (calls: Array<{ index: number; args: string }>, res: http.ServerResponse) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      sseChunk({
        role: "assistant",
        tool_calls: calls.map((call) => ({
          index: call.index,
          id: `call_${call.index}`,
          type: "function",
          function: { name: ACTION_TOOL_NAME, arguments: call.args },
        })),
      }),
    );
    res.write(sseChunk({}, "tool_calls"));
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const srv = await withServer((_count, _req, res) => {
    streamCalls(
      [
        { index: 0, args: '{"action":"click","x":100,"y":200}' },
        { index: 1, args: '{"action":"type","text":"hi"}' },
        { index: 2, args: '{"action":"key","keys":["enter"],"finish_on_success":true,"summary":"Sent"}' },
      ],
      res,
    );
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, maxRetries: 0 });
    const decision = await actor.decide(request());
    assert.equal(decision.actions?.length, 3);
    assert.deepEqual(decision.action, { type: "click", x: 100, y: 200, button: "left" });
    assert.deepEqual(decision.actions?.[1], { type: "type", text: "hi" });
    assert.deepEqual(decision.actions?.[2], {
      type: "key",
      keys: ["enter"],
      finish_on_success: true,
      summary: "Sent",
    });
  } finally {
    await srv.close();
  }

  const srv2 = await withServer((_count, _req, res) => {
    streamCalls(
      [
        { index: 0, args: '{"action":"click","x":10,"y":20}' },
        { index: 1, args: '{"action":"click","x":30}' },
        { index: 2, args: '{"action":"type","text":"never reached"}' },
      ],
      res,
    );
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv2.baseURL, maxRetries: 0 });
    const decision = await actor.decide(request());
    assert.equal(decision.actions?.length, 1);
    assert.deepEqual(decision.action, { type: "click", x: 10, y: 20, button: "left" });
  } finally {
    await srv2.close();
  }

  const srv3 = await withServer((_count, _req, res) => {
    streamCalls(
      [0, 1, 2, 3, 4].map((index) => ({ index, args: JSON.stringify({ action: "wait", ms: 50 + index }) })),
      res,
    );
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv3.baseURL, maxRetries: 0 });
    const decision = await actor.decide(request());
    assert.equal(decision.actions?.length, 4);
    assert.deepEqual(
      decision.actions?.map((a) => a.ms),
      [50, 51, 52, 53],
    );
  } finally {
    await srv3.close();
  }
});

test("stream planner: downscales frames and disables DeepSeek thinking unless overridden", async () => {
  const sseContent = (text: string): string =>
    `data: ${JSON.stringify({
      id: "chatcmpl-planner",
      object: "chat.completion.chunk",
      created: 1797320000,
      model: "deepseek-flash",
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    })}\n\n`;
  const srv = await withServer((_count, _req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(sseContent("click 100 200\n"));
    res.write(sseContent("done Finished.\n"));
    res.write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const small = Buffer.from([0xff, 0xd8, 0x09, 0x08, 0xff, 0xd9]);
    const lines: string[] = [];
    for await (const delta of streamPlannerLines(
      {
        apiKey: "test-key",
        baseURL: srv.baseURL,
        model: "deepseek-flash",
        prepareFrame: (input) => Promise.resolve({ ...input, jpeg: small, width: 640, height: 400 }),
      },
      { task: "click the button", frame: frame(), history: [] },
    )) {
      lines.push(delta);
    }
    assert.equal(lines.join(""), "click 100 200\ndone Finished.\n");
    const body = srv.requests[0].body;
    assert.deepEqual(body.thinking, { type: "disabled" });
    const content = body.messages[1].content;
    assert.match(content[0].text, /640x400/);
    assert.equal(content[1].image_url.detail, "low");
    assert.equal(content[1].image_url.url, `data:image/jpeg;base64,${small.toString("base64")}`);
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: NIM-style fractional coordinates and missing action are normalized", async () => {
  const srv = await withServer((_count, _req, res) => {
    streamToolCall(res, ['{"x":0.2307,"y":0.1264}']);
  });
  try {
    const actor = new DeepSeekActor({
      apiKey: "test-key",
      baseURL: srv.baseURL,
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      retryBaseMs: 1,
      extraBody: { chat_template_kwargs: { enable_thinking: false } },
    });
    const decision = await actor.decide(request());
    assert.deepEqual(decision.action, { type: "click", x: 231, y: 126, button: "left" });
    const body = srv.requests[0].body;
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.equal(body.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.equal(body.thinking, undefined);
    assert.equal(body.messages[1].content[1].image_url.detail, "low");
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: accepts JSON fallback in assistant content", async () => {
  const srv = await withServer((_count, _req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(sseChunk({ role: "assistant", content: '{"action":"key","keys":["ctrl","l"]}' }));
    res.write(sseChunk({}, "stop"));
    res.write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, retryBaseMs: 1 });
    const d = await actor.decide(request());
    assert.deepEqual(d.action, { type: "key", keys: ["ctrl", "l"] });
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: retries 5xx then succeeds", async () => {
  const srv = await withServer((count, _req, res) => {
    if (count <= 2) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "temporary explosion" } }));
      return;
    }
    streamToolCall(res, ['{"action":"wait","ms":50}']);
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, maxRetries: 2, retryBaseMs: 2 });
    const d = await actor.decide(request());
    assert.deepEqual(d.action, { type: "wait", ms: 50 });
    assert.equal(srv.requests.length, 3);
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: 4xx is not retried and errors do not leak the key", async () => {
  const srv = await withServer((_count, _req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "bad request" } }));
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "super-secret-test-key", baseURL: srv.baseURL, maxRetries: 3, retryBaseMs: 1 });
    await assert.rejects(
      () => actor.decide(request()),
      (err: unknown) => {
        assert.ok(err instanceof GatewayError);
        assert.equal(err.retryable, false);
        assert.equal(err.status, 400);
        assert.ok(!String(err.message).includes("super-secret-test-key"));
        return true;
      },
    );
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test("DeepSeekActor: invalid tool JSON is rejected without retry", async () => {
  const srv = await withServer((_count, _req, res) => streamToolCall(res, ['{"action":"click","x":10}']));
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, maxRetries: 2, retryBaseMs: 1 });
    await assert.rejects(
      () => actor.decide(request()),
      (err: unknown) => err instanceof GatewayError && err.code === "invalid_action" && srv.requests.length === 1,
    );
  } finally {
    await srv.close();
  }

  const srv2 = await withServer((_count, _req, res) => streamToolCall(res, ["{}"], "some_other_tool"));
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv2.baseURL, maxRetries: 1, retryBaseMs: 1 });
    await assert.rejects(
      () => actor.decide(request()),
      (err: unknown) => err instanceof GatewayError,
    );
  } finally {
    await srv2.close();
  }
});

test("DeepSeekActor: abort is honored", async () => {
  const srv = await withServer((_count, _req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) streamToolCall(res, ['{"action":"done"}']);
    }, 200);
  });
  try {
    const actor = new DeepSeekActor({ apiKey: "test-key", baseURL: srv.baseURL, retryBaseMs: 1 });
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(() => actor.decide(request({ signal: abort.signal })), /abort/i);
  } finally {
    await srv.close();
  }
});
