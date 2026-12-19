import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import { AddressInfo } from "node:net";
import { LOCAL_LIVE_DEFAULT_URL, normalizeLocalLiveUrl, selectLiveProvider } from "../src/config";
import { LocalLiveBackend, translateLocalActions, type LiveEvent } from "../src/live";
import { parseLiveLines } from "../src/core/liveCommands";

test("local live config: loopback-only URLs and explicit opt-in", () => {
  assert.equal(normalizeLocalLiveUrl(LOCAL_LIVE_DEFAULT_URL), LOCAL_LIVE_DEFAULT_URL);
  assert.equal(normalizeLocalLiveUrl("http://127.0.0.1:8094/v1/"), "http://127.0.0.1:8094/v1");
  assert.equal(normalizeLocalLiveUrl("http://localhost:8094/v1"), "http://localhost:8094/v1");
  assert.equal(normalizeLocalLiveUrl("http://[::1]:8094/v1"), "http://[::1]:8094/v1");
  assert.equal(normalizeLocalLiveUrl("http://10.0.0.5:8094/v1"), "");
  assert.equal(normalizeLocalLiveUrl("https://127.0.0.1:8094/v1"), "");
  assert.equal(normalizeLocalLiveUrl("http://user:pass@127.0.0.1:8094/v1"), "");
  assert.equal(normalizeLocalLiveUrl("not a url"), "");

  const allOn = { gemini: true, openrouter: true, openai: true, local: true };
  assert.equal(selectLiveProvider("auto", allOn), "gemini");
  assert.equal(selectLiveProvider("auto", { gemini: false, openrouter: false, openai: false, local: true }), "none");
  assert.equal(selectLiveProvider("local", { gemini: true, openrouter: true, openai: true, local: true }), "local");
  assert.equal(selectLiveProvider("local", { gemini: false, openrouter: false, openai: false, local: false }), "none");
  assert.equal(selectLiveProvider("gemini", { gemini: false, openrouter: true, openai: true, local: true }), "none");
});

test("local live translator: structured actions become valid app act lines", () => {
  const translated = translateLocalActions([
    { type: "click", x: 100.4, y: 200.6 },
    { type: "double_click", x: 10, y: 20 },
    { type: "right_click", x: 30, y: 40 },
    { type: "move", x: 50, y: 60 },
    { type: "scroll", x: 500, y: 500, dx: 0, dy: 5 },
    { type: "scroll", dy: -3 },
    { type: "drag", x: 1, y: 2, x2: 300, y2: 400 },
    { type: "type", text: 'hello "world"' },
    { type: "press", keys: ["ctrl", "l"] },
    { type: "press", keys: "ctrl+shift+tab" },
    { type: "wait", ms: 250 },
    { type: "click", target: "Brave" },
    { type: "click", box: [100, 200, 300, 260] },
  ]);
  assert.deepEqual(translated.rejected, []);
  assert.deepEqual(translated.lines, [
    "click 100 201",
    "double 10 20",
    "rightclick 30 40",
    "move 50 60",
    "scroll 500 500 0 5",
    "scroll up 3",
    "drag 1 2 300 400",
    'type "hello \\"world\\""',
    "press ctrl+l",
    "press ctrl+shift+tab",
    "wait 250",
    'click @"Brave"',
    "click box 100 200 300 260",
  ]);
  const parsed = parseLiveLines(translated.lines);
  assert.equal(parsed.rejected.length, 0);
  assert.equal(parsed.commands.length, translated.lines.length);

  const launch = translateLocalActions([{ type: "open", target: "brave" }]);
  assert.deepEqual(launch.lines, ['open "brave"']);
  assert.equal(parseLiveLines(launch.lines).rejected.length, 0);

  const invalid = translateLocalActions([
    { type: "click", x: 1500, y: 10 },
    { type: "type", text: "" },
    { type: "press", keys: [] },
    { type: "bogus" },
  ]);
  assert.equal(invalid.lines.length, 0);
  assert.equal(invalid.rejected.length, 4);
});

async function waitForEvent(
  events: LiveEvent[],
  fromIndex: number,
  predicate: (ev: LiveEvent) => boolean,
  timeoutMs = 5000,
): Promise<{ ev: LiveEvent; index: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (let i = fromIndex; i < events.length; i += 1) {
      if (predicate(events[i])) return { ev: events[i], index: i };
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for event; got ${JSON.stringify(events.map((e) => e.kind))}`);
}

test("local live backend: health check, frame loop turns, and tool results", async () => {
  const requests: any[] = [];
  let calls = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen3-vl-4b" }] }));
      return;
    }
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        const body = JSON.parse(raw);
        requests.push(body);
        calls += 1;
        let message: Record<string, unknown>;
        if (calls === 1) {
          message = {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "act", arguments: JSON.stringify({ actions: [{ type: "click", x: 120, y: 340 }] }) },
              },
            ],
          };
        } else if (calls === 2) {
          message = {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_2",
                type: "function",
                function: { name: "act", arguments: JSON.stringify({ actions: [{ type: "type", text: "hello" }] }) },
              },
            ],
          };
        } else {
          message = { role: "assistant", content: "Done on the fresh screen." };
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message }] }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const backend = new LocalLiveBackend({
    apiKey: "",
    model: "qwen3-vl-4b",
    prompt: "ignored by local provider",
    tools: [],
    baseURL: `http://127.0.0.1:${port}/v1`,
    maxSteps: 6,
  });
  const events: LiveEvent[] = [];
  backend.onEvent((ev) => events.push(ev));
  try {
    await backend.ready;
    await waitForEvent(events, 0, (ev) => ev.kind === "ready");

    backend.sendFrame(Buffer.from("fake-jpeg"));
    backend.sendText("open brave");

    let seen = 0;
    const first = await waitForEvent(events, seen, (ev) => ev.kind === "tool_call");
    seen = first.index + 1;
    assert.equal(first.ev.kind, "tool_call");
    if (first.ev.kind !== "tool_call") throw new Error("expected tool call");
    assert.equal(first.ev.calls[0].name, "act");
    assert.deepEqual(first.ev.calls[0].args, { lines: ["click 120 340"] });
    const userEvent = events.find((ev) => ev.kind === "user_transcript");
    assert.ok(userEvent && userEvent.kind === "user_transcript" && userEvent.text === "open brave" && userEvent.final);

    // Notes and local-lane notices must never start a model turn.
    backend.sendText("[Opendive note] Delegated task ended");
    backend.sendText("Already handled locally: Scrolled down 3 ticks. Do not repeat this action.");

    backend.sendToolResult(first.ev.calls[0].id, "act", "click 120 340: ok (changed)", Buffer.from("fresh-frame-1"));

    const second = await waitForEvent(events, seen, (ev) => ev.kind === "tool_call");
    seen = second.index + 1;
    if (second.ev.kind !== "tool_call") throw new Error("expected second tool call");
    assert.deepEqual(second.ev.calls[0].args, { lines: ['type "hello"'] });

    backend.sendToolResult(second.ev.calls[0].id, "act", "type hello: ok", Buffer.from("fresh-frame-2"));
    const done = await waitForEvent(events, seen, (ev) => ev.kind === "turn_complete");
    seen = done.index + 1;
    const agent = events.find((ev) => ev.kind === "agent_text");
    assert.ok(agent && agent.kind === "agent_text" && agent.text === "Done on the fresh screen." && agent.final);

    assert.equal(requests.length, 3);
    const firstUser = requests[0].messages[1].content;
    assert.ok(Array.isArray(firstUser));
    assert.match(firstUser[0].text, /open brave/);
    assert.match(firstUser[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.equal(requests[0].tools[0].function.name, "act");
    assert.equal(requests[0].model, "qwen3-vl-4b");
    const actionItems = requests[0].tools[0].function.parameters.properties.actions.items;
    assert.ok(Array.isArray(actionItems.oneOf));
    const clickVariant = actionItems.oneOf.find((v: any) => v.properties?.type?.const === "click");
    assert.ok(clickVariant);
    assert.deepEqual(clickVariant.required, ["type", "x", "y"]);
    const secondUser = requests[1].messages[1].content;
    assert.match(secondUser[0].text, /Previous steps/);
    assert.match(secondUser[0].text, /click 120 340: ok/);
    assert.ok(secondUser[1].image_url.url.includes(Buffer.from("fresh-frame-1").toString("base64")));
    assert.equal(requests[2].messages[1].content[1].image_url.url.includes(Buffer.from("fresh-frame-2").toString("base64")), true);
  } finally {
    backend.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("local live backend: invalid model actions are fed back and do not emit tool calls", async () => {
  let calls = 0;
  const texts: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      calls += 1;
      const body = JSON.parse(raw);
      texts.push(JSON.stringify(body.messages[1].content));
      const message =
        calls === 1
          ? {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "call_bad",
                  type: "function",
                  function: { name: "act", arguments: JSON.stringify({ actions: [{ type: "click", x: 5000, y: 10 }] }) },
                },
              ],
            }
          : { role: "assistant", content: "I cannot click that; it is off screen." };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const backend = new LocalLiveBackend({
    apiKey: "",
    model: "qwen3-vl-4b",
    prompt: "",
    tools: [],
    baseURL: `http://127.0.0.1:${port}/v1`,
  });
  const events: LiveEvent[] = [];
  backend.onEvent((ev) => events.push(ev));
  try {
    await backend.ready;
    backend.sendText("click off screen");
    const done = await waitForEvent(events, 0, (ev) => ev.kind === "turn_complete");
    assert.ok(done);
    assert.equal(events.some((ev) => ev.kind === "tool_call"), false);
    const agent = events.find((ev) => ev.kind === "agent_text");
    assert.ok(agent && agent.kind === "agent_text" && /off screen/.test(agent.text));
    assert.equal(calls, 2);
    assert.match(texts[1], /actions rejected/);
    assert.match(texts[1], /0-1000/);
  } finally {
    backend.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
