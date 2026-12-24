import { test } from "node:test";
import assert from "node:assert/strict";
import type { spawn } from "node:child_process";
import { WhisperTranscriber } from "../src/voice/asr";

test("whisper-server starts without a console window", async () => {
  const realFetch = globalThis.fetch;
  let started = false;
  let options: { windowsHide?: boolean; detached?: boolean } = {};
  // Unhealthy until "spawned", then healthy; transcription itself is irrelevant here.
  globalThis.fetch = (async () => {
    if (!started) throw new Error("down");
    return new Response(JSON.stringify({ status: "ok", text: "hi" }));
  }) as typeof fetch;
  try {
    const whisper = new WhisperTranscriber({
      apiKey: "",
      serverBin: "whisper-server",
      modelPath: "ggml-tiny.en.bin",
      spawnProcess: ((_bin: string, _args: string[], opts: typeof options) => {
        options = opts;
        started = true;
        return { once: () => {}, unref: () => {} };
      }) as unknown as typeof spawn,
    });
    await whisper.transcribe(Buffer.alloc(64)).catch(() => {});
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(options.windowsHide, true);
  assert.equal(options.detached, true);
});
