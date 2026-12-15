import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import {
  DeepSeekTranscriber,
  NimTranscriber,
  TRANSCRIBE_PROMPT,
  VoiceActivityCollector,
  VoiceError,
  VoiceRecorder,
  cleanTranscript,
  clippingRatio,
  createTranscriber,
  encodeWav,
  rms16le,
} from "../src/voice";
import { encodeWav as encodeWavFromRecorder } from "../src/voice/recorder";

const FRAME_SAMPLES = 480; // 30 ms at 16 kHz

function silenceFrame(samples = FRAME_SAMPLES): Buffer {
  return Buffer.alloc(samples * 2);
}

function toneFrame(amplitude = 3000, samples = FRAME_SAMPLES): Buffer {
  const b = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const v = i % 2 === 0 ? amplitude : -amplitude;
    b.writeInt16LE(v, i * 2);
  }
  return b;
}

function repeated(frame: Buffer, count: number): Buffer {
  return Buffer.concat(Array.from({ length: count }, () => frame));
}

test("voice: encodeWav header and rms16le", () => {
  const pcm = toneFrame(1000, 160);
  const wav = encodeWav(pcm, 16000, 1);
  assert.equal(encodeWavFromRecorder, encodeWav);
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(28), 32000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.readUInt32LE(4), 36 + pcm.length);
  assert.equal(wav.length, 44 + pcm.length);
  assert.deepEqual(wav.subarray(44), pcm);
  assert.equal(rms16le(silenceFrame()), 0);
  assert.ok(Math.abs(rms16le(pcm) - 1000) < 1e-6);
  assert.equal(rms16le(Buffer.alloc(0)), 0);
});

test("voice: clippingRatio reports saturated audio only", () => {
  assert.equal(clippingRatio(silenceFrame()), 0);
  assert.equal(clippingRatio(toneFrame(3000)), 0);
  const clipped = Buffer.alloc(FRAME_SAMPLES * 2);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) clipped.writeInt16LE(i % 2 === 0 ? 32767 : -32768, i * 2);
  assert.equal(clippingRatio(clipped), 1);
  const half = Buffer.concat([clipped.subarray(0, FRAME_SAMPLES * 2), silenceFrame()]);
  assert.ok(Math.abs(clippingRatio(half) - 0.5) < 1e-9);
});

test("voice VAD: pre-roll, speech start, silence stop, chunk splits", () => {
  const v = new VoiceActivityCollector({
    sampleRate: 16000,
    frameMs: 30,
    speechThreshold: 500,
    speechFramesNeeded: 2,
    silenceMs: 600,
    maxMs: 5000,
    startTimeoutMs: 1500,
    preRollMs: 90, // 3 frames
  });
  const audio = Buffer.concat([repeated(silenceFrame(), 10), repeated(toneFrame(3000), 15), repeated(silenceFrame(), 40)]);
  let started = 0;
  let done = false;
  let reason = "";
  // Feed in awkward chunk sizes to exercise frame reassembly.
  for (let off = 0; off < audio.length; off += 777) {
    const ev = v.push(audio.subarray(off, Math.min(audio.length, off + 777)));
    if (ev.speechStarted) started += 1;
    if (ev.done) {
      done = true;
      reason = ev.reason || "";
    }
  }
  assert.equal(started, 1);
  assert.equal(done, true);
  assert.equal(reason, "silence");
  assert.equal(v.speechDetected, true);
  // 3 pre-roll frames (1 silent + the 2 onset frames) + remaining 13 loud + 20 silence-limit frames.
  assert.equal(v.pcm().length, (3 + 13 + 20) * FRAME_SAMPLES * 2);
});

test("voice VAD: a single click does not start speech; pure silence ends with no-speech", () => {
  const v = new VoiceActivityCollector({
    speechThreshold: 500,
    speechFramesNeeded: 2,
    startTimeoutMs: 3000,
    silenceMs: 300,
    preRollMs: 60,
  });
  const ev1 = v.push(toneFrame(3000, 480));
  assert.equal(ev1.speechStarted, false);
  const ev2 = v.push(Buffer.concat([repeated(silenceFrame(), 30), repeated(toneFrame(3000, 480), 10), repeated(silenceFrame(), 30)]));
  // The first loud frame above was isolated (a click) and did not start speech;
  // the later sustained tone does.
  assert.equal(v.speechDetected, true);
  assert.equal(v.done, true);
  assert.equal(ev2.done, true);
  assert.equal(ev2.reason, "silence");

  const silent = new VoiceActivityCollector({ startTimeoutMs: 300, speechThreshold: 500 });
  const ev = silent.push(repeated(silenceFrame(), 20));
  assert.equal(ev.done, true);
  assert.equal(ev.reason, "no-speech");
  assert.equal(silent.speechDetected, false);
  assert.equal(silent.pcm().length, 0);
});

test("voice VAD: max duration cuts a continuous utterance", () => {
  const v = new VoiceActivityCollector({
    speechThreshold: 500,
    speechFramesNeeded: 2,
    silenceMs: 1000,
    maxMs: 300, // 10 frames
    preRollMs: 0,
    startTimeoutMs: 3000,
  });
  const ev = v.push(repeated(toneFrame(2500), 30));
  assert.equal(ev.done, true);
  assert.equal(ev.reason, "max-duration");
  assert.ok(v.pcm().length <= 10 * FRAME_SAMPLES * 2);
  assert.ok(v.pcm().length >= 7 * FRAME_SAMPLES * 2);
});

test("voice: cleanTranscript normalizes ASR output", () => {
  assert.equal(cleanTranscript("  Open Chrome and search for OpenDive.  "), "Open Chrome and search for OpenDive.");
  assert.equal(cleanTranscript('"open chrome"'), "open chrome");
  assert.equal(cleanTranscript("Opendive, type hello"), "type hello");
  assert.equal(cleanTranscript("Hey Opendive, open chrome"), "open chrome");
  assert.equal(cleanTranscript("Transcript: open files"), "open files");
  assert.equal(cleanTranscript("```\nopen chrome\n```"), "open chrome");
  assert.equal(cleanTranscript("EMPTY"), "");
  assert.equal(cleanTranscript("empty."), "");
  assert.equal(cleanTranscript("[silence]"), "");
  assert.equal(cleanTranscript("   "), "");
});

interface Captured {
  url: string;
  auth: string;
  body: any;
}

async function withServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: any) => void): Promise<{
  baseURL: string;
  captured: Captured[];
  close: () => Promise<void>;
}> {
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      captured.push({ url: req.url || "", auth: String(req.headers.authorization || ""), body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    captured,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("voice ASR: NimTranscriber sends WAV data URL and cleans transcript", async () => {
  const srv = await withServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: " Opendive, open chrome. " } }] }));
  });
  try {
    const wav = encodeWav(toneFrame(1000, 160), 16000, 1);
    const asr = new NimTranscriber({ apiKey: "nim-test-key", baseURL: srv.baseURL, model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" });
    const out = await asr.transcribe(wav);
    assert.equal(out.text, "open chrome.");
    assert.ok(out.latencyMs >= 0);
    assert.equal(out.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.equal(srv.captured.length, 1);
    const req = srv.captured[0];
    assert.match(req.url, /\/v1\/chat\/completions$/);
    assert.equal(req.auth, "Bearer nim-test-key");
    assert.equal(req.body.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.equal(req.body.stream, false);
    assert.equal(req.body.chat_template_kwargs.enable_thinking, false);
    const content = req.body.messages[0].content;
    assert.equal(content[0].type, "audio_url");
    const prefix = "data:audio/wav;base64,";
    assert.ok(content[0].audio_url.url.startsWith(prefix));
    const decoded = Buffer.from(content[0].audio_url.url.slice(prefix.length), "base64");
    assert.deepEqual(decoded, wav);
    assert.equal(content[1].type, "text");
    assert.equal(content[1].text, TRANSCRIBE_PROMPT);
  } finally {
    await srv.close();
  }
});

test("voice ASR: EMPTY maps to empty, HTTP error is typed, key is not leaked, missing key throws", async () => {
  assert.throws(() => new NimTranscriber({ apiKey: "" }), (err: unknown) => err instanceof VoiceError && err.code === "missing_key");

  const srv = await withServer((req, res, body) => {
    if (body?.messages?.[0]?.content?.[1]?.text === "EMPTY_CASE") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "EMPTY" } }] }));
    } else {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unauthorized access" } }));
    }
  });
  try {
    const asr = new NimTranscriber({ apiKey: "secret-test-key", baseURL: srv.baseURL });
    const empty = await asr.transcribe(encodeWav(toneFrame(100, 80)), { prompt: "EMPTY_CASE" });
    assert.equal(empty.text, "");
    await assert.rejects(
      () => asr.transcribe(encodeWav(toneFrame(100, 80))),
      (err: unknown) => {
        assert.ok(err instanceof VoiceError);
        assert.equal(err.code, "http_error");
        assert.match(err.message, /401/);
        assert.ok(!err.message.includes("secret-test-key"));
        return true;
      },
    );
  } finally {
    await srv.close();
  }
});

test("voice ASR: DeepSeekTranscriber uploads multipart WAV and cleans transcript", async () => {
  const captured: { url: string; auth: string; contentType: string; raw: Buffer }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      captured.push({
        url: req.url || "",
        auth: String(req.headers.authorization || ""),
        contentType: String(req.headers["content-type"] || ""),
        raw: Buffer.concat(chunks),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: " Open WhatsApp. " }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const wav = encodeWav(toneFrame(1000, 160), 16000, 1);
    const asr = new DeepSeekTranscriber({ apiKey: "ds-test-key", baseURL: `http://127.0.0.1:${port}/v1` });
    const out = await asr.transcribe(wav);
    assert.equal(out.text, "Open WhatsApp.");
    assert.equal(out.model, "deepseek-asr");
    assert.equal(captured.length, 1);
    const req = captured[0];
    assert.equal(req.url, "/v1/tools/asr");
    assert.equal(req.auth, "Bearer ds-test-key");
    assert.match(req.contentType, /^multipart\/form-data/);
    assert.ok(req.raw.includes(Buffer.from("RIFF")));
    assert.ok(req.raw.includes(Buffer.from("voice.wav")));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("voice ASR: createTranscriber prefers DeepSeek when a key exists and honors explicit choices", () => {
  const ds = createTranscriber({ provider: "auto", deepseekApiKey: "d", nvidiaApiKey: "n" });
  assert.equal((ds as DeepSeekTranscriber).model, "deepseek-asr");
  const nim = createTranscriber({ provider: "auto", nvidiaApiKey: "n" });
  assert.ok(nim instanceof NimTranscriber);
  const forcedNim = createTranscriber({ provider: "nim", deepseekApiKey: "d", nvidiaApiKey: "n" });
  assert.ok(forcedNim instanceof NimTranscriber);
  assert.throws(
    () => createTranscriber({ provider: "deepseek", nvidiaApiKey: "n" }),
    (err: unknown) => err instanceof VoiceError && err.code === "missing_key",
  );
  assert.throws(
    () => createTranscriber({ provider: "auto" }),
    (err: unknown) => err instanceof VoiceError && err.code === "missing_key",
  );
});

test("voice ASR: abort rejects with AbortError without a request", async () => {
  const asr = new NimTranscriber({ apiKey: "k", baseURL: "http://127.0.0.1:9/v1", timeoutMs: 50 });
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    () => asr.transcribe(Buffer.from("RIFF"), { signal: abort.signal }),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );
});

test("voice recorder: missing ffmpeg binary fails cleanly", async () => {
  const rec = new VoiceRecorder({ ffmpegBinary: "/nonexistent/opendive-ffmpeg" });
  await assert.rejects(
    () => rec.record(),
    (err: unknown) => err instanceof VoiceError && (err.code === "spawn" || err.code === "capture"),
  );
});
