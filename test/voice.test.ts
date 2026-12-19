import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import {
  ContinuousVoiceListener,
  DeepSeekTranscriber,
  LiveAudioGate,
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
  type EarlyTranscriptResult,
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

test("voice: LiveAudioGate drops steady background and forwards speech only", () => {
  const frame = (amp: number) => toneFrame(amp, 320); // 20 ms at 16 kHz
  // Steady loud playback from the start (for example a video on speakers).
  const background = new LiveAudioGate();
  const outBg = background.push(repeated(frame(3000), 40));
  assert.equal(outBg.length, 0);
  assert.equal(background.speaking, false);

  // Quiet room, then a louder spoken burst, then silence.
  const gate = new LiveAudioGate();
  gate.push(repeated(silenceFrame(320), 15)); // 300 ms pre-roll window
  const speech = gate.push(repeated(frame(8000), 10)); // 200 ms of speech
  assert.ok(speech.length >= 10 * 640);
  assert.equal(gate.speaking, true);
  const tail = gate.push(repeated(silenceFrame(320), 30)); // 600 ms silence
  // Trailing silence is forwarded just long enough for the server VAD, then dropped.
  assert.ok(tail.length > 0 && tail.length <= 26 * 640);
  assert.equal(gate.speaking, false);
  assert.equal(gate.push(repeated(silenceFrame(320), 10)).length, 0);
});

function fakeListenerChild(): { child: any; spawnFn: any } {
  const child = new EventEmitter() as any;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    return true;
  };
  return { child, spawnFn: ((..._args: unknown[]) => child) as any };
}

const flushMicrotasks = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

test("voice early: starts during silence hangover and reuses the transcript", async () => {
  const { child, spawnFn } = fakeListenerChild();
  const earlyCalls: { wav: Buffer; signal?: AbortSignal }[] = [];
  const utterances: { wav: Buffer; early?: Promise<EarlyTranscriptResult | null> }[] = [];
  const listener = new ContinuousVoiceListener({
    spawnProcess: spawnFn,
    sampleRate: 16000,
    frameMs: 30,
    speechThreshold: 500,
    speechFramesNeeded: 2,
    silenceMs: 600,
    maxMs: 5000,
    startTimeoutMs: 3000,
    preRollMs: 60,
    earlyTranscribe: async (wav, opts) => {
      earlyCalls.push({ wav, signal: opts?.signal });
      return { text: "open mail", latencyMs: 5, model: "whisper-tiny" };
    },
    onUtterance: (wav, early) => {
      utterances.push({ wav, early });
    },
  });
  try {
    listener.start();
    const feed = (chunk: Buffer) => child.stdout.emit("data", chunk);
    for (let i = 0; i < 4; i += 1) {
      feed(toneFrame(3000));
      await flushMicrotasks();
    }
    assert.equal(earlyCalls.length, 0);
    // Six quiet frames (180 ms) cross the early threshold for a 600 ms stop.
    for (let i = 0; i < 6; i += 1) {
      feed(silenceFrame());
      await flushMicrotasks();
    }
    assert.equal(earlyCalls.length, 1);
    assert.ok(earlyCalls[0].wav.length <= 44 + 3 * 16000 * 2);
    assert.equal(earlyCalls[0].signal?.aborted, false);
    for (let i = 6; i < 20; i += 1) feed(silenceFrame());
    assert.equal(utterances.length, 1);
    assert.ok(utterances[0].early);
    const early = await utterances[0].early;
    assert.equal(early?.text, "open mail");
    assert.equal(early?.model, "whisper-tiny");
  } finally {
    listener.stop();
  }
});

test("voice early: discards resumed attempts, caps at two, and resets per utterance", async () => {
  const { child, spawnFn } = fakeListenerChild();
  const signals: AbortSignal[] = [];
  const utterances: { early?: Promise<EarlyTranscriptResult | null> }[] = [];
  const listener = new ContinuousVoiceListener({
    spawnProcess: spawnFn,
    sampleRate: 16000,
    frameMs: 30,
    speechThreshold: 500,
    speechFramesNeeded: 2,
    silenceMs: 600,
    maxMs: 8000,
    startTimeoutMs: 4000,
    preRollMs: 60,
    earlyTranscribe: (_wav, opts) => {
      const signal = opts?.signal;
      if (signal) signals.push(signal);
      return new Promise<EarlyTranscriptResult>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
    onUtterance: (_wav, early) => {
      utterances.push({ early });
    },
  });
  try {
    listener.start();
    const feed = (chunk: Buffer) => child.stdout.emit("data", chunk);
    const speech = async (frames: number) => {
      for (let i = 0; i < frames; i += 1) {
        feed(toneFrame(3000));
        await flushMicrotasks();
      }
    };
    const quiet = async (frames: number) => {
      for (let i = 0; i < frames; i += 1) {
        feed(silenceFrame());
        await flushMicrotasks();
      }
    };
    await speech(4);
    await quiet(6);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    await speech(3);
    assert.equal(signals[0].aborted, true);
    await quiet(6);
    assert.equal(signals.length, 2);
    await speech(3);
    assert.equal(signals[1].aborted, true);
    await quiet(6);
    assert.equal(signals.length, 2);
    await quiet(20);
    assert.equal(utterances.length, 1);
    assert.equal(utterances[0].early, undefined);
    // The next utterance starts with a fresh attempt budget.
    await speech(4);
    await quiet(6);
    assert.equal(signals.length, 3);
  } finally {
    listener.stop();
  }
});

test("voice early: skips early transcription for clips longer than 3 seconds", async () => {
  const { child, spawnFn } = fakeListenerChild();
  let earlyCalls = 0;
  const utterances: { early?: Promise<EarlyTranscriptResult | null> }[] = [];
  const listener = new ContinuousVoiceListener({
    spawnProcess: spawnFn,
    sampleRate: 16000,
    frameMs: 30,
    speechThreshold: 500,
    speechFramesNeeded: 2,
    silenceMs: 600,
    maxMs: 10000,
    startTimeoutMs: 3000,
    preRollMs: 60,
    earlyTranscribe: async () => {
      earlyCalls += 1;
      return { text: "should not run" };
    },
    onUtterance: (_wav, early) => {
      utterances.push({ early });
    },
  });
  try {
    listener.start();
    const feed = (chunk: Buffer) => child.stdout.emit("data", chunk);
    feed(toneFrame(3000));
    feed(toneFrame(3000));
    feed(repeated(toneFrame(3000), 105));
    for (let i = 0; i < 6; i += 1) {
      feed(silenceFrame());
      await flushMicrotasks();
    }
    assert.equal(earlyCalls, 0);
    for (let i = 6; i < 20; i += 1) feed(silenceFrame());
    assert.equal(utterances.length, 1);
    assert.equal(utterances[0].early, undefined);
    assert.equal(earlyCalls, 0);
  } finally {
    listener.stop();
  }
});

test("voice: LiveAudioGate forwards quiet speech and rejects sub-floor noise", () => {
  const frame = (amp: number) => toneFrame(amp, 320); // 20 ms at 16 kHz
  const gate = new LiveAudioGate();
  gate.push(repeated(silenceFrame(320), 15));
  // RMS 300 is about -41 dBFS: quiet speech must still open the gate.
  const quiet = gate.push(repeated(frame(300), 8));
  assert.ok(quiet.length >= 8 * 640);
  assert.equal(gate.speaking, true);
  // A steady tone at 1200 already playing sets the adaptive floor (~2400);
  // a 300-amplitude voice under it must stay gated and not stream.
  const noisy = new LiveAudioGate();
  assert.equal(noisy.push(repeated(frame(1200), 40)).length, 0);
  const out = noisy.push(repeated(frame(300), 10));
  assert.equal(out.length, 0);
  assert.equal(noisy.speaking, false);
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GIGAAM_FILES, GigaAM, gigaamSetupProblem, monoPcm } from "../src/voice/gigaam";
import { createTranscriber as selectSpeech } from "../src/voice/asr";
import { loadConfig as speechConfig } from "../src/config";

test("GigaAM converts PCM16 and rejects malformed or multichannel recordings", () => {
  const pcm = Buffer.from([0,128,0,0,0,64]);
  assert.deepEqual([...monoPcm(encodeWavFromRecorder(pcm)).samples], [-1,0,0.5]);
  assert.throws(() => monoPcm(Buffer.alloc(2)));
  assert.throws(() => monoPcm(encodeWavFromRecorder(pcm, 16000, 2)));
  assert.throws(() => monoPcm(encodeWavFromRecorder(pcm, 0)));
});

test("GigaAM cannot fall through to hosted ASR or live audio", () => {
  const saved = { ...process.env };
  try {
    process.env.OPENDIVE_VOICE_ASR_PROVIDER = "gigaam";
    process.env.GEMINI_API_KEY = "fixture";
    process.env.OPENDIVE_LIVE_PROVIDER = "gemini";
    delete process.env.OPENDIVE_GIGAAM_DIR;
    const cfg = speechConfig();
    assert.equal(cfg.voiceAsrProvider,"gigaam");
    assert.equal(cfg.liveProvider,"none");
    const options = {provider: cfg.voiceAsrProvider, deepseekApiKey:"fixture"};
    assert.throws(() => selectSpeech(options), /OPENDIVE_GIGAAM_DIR/);
    process.env.OPENDIVE_GIGAAM_DIR = "fixture";
    assert.equal(selectSpeech(options), selectSpeech(options));
  } finally {
    process.env = saved;
  }
});

test("GigaAM drops a cancelled decode and reuses the loaded recognizer", async () => {
  const controller = new AbortController();
  let loads = 0;
  const stt = new GigaAM("fixture", async () => {
    loads++;
    return {
      createStream: () => ({ acceptWaveform() {} }),
      decodeAsync: async () => { controller.abort(); return { text: " Прокрути вниз. " }; },
    };
  });
  const wav = encodeWavFromRecorder(Buffer.alloc(3200));
  await assert.rejects(stt.transcribe(wav, {signal: controller.signal}), {name:"AbortError"});
  assert.equal((await stt.transcribe(wav)).text,"Прокрути вниз.");
  assert.equal(loads,1);
});

test("GigaAM normalizes output through cleanTranscript", async () => {
  let reply: { text: string } = { text: " Opendive, open chrome. " };
  const stt = new GigaAM("fixture", async () => ({
    createStream: () => ({ acceptWaveform() {} }),
    decodeAsync: async () => reply,
  }));
  const wav = encodeWavFromRecorder(Buffer.alloc(3200));
  assert.equal((await stt.transcribe(wav)).text, "open chrome.");
  reply = { text: "EMPTY" };
  assert.equal((await stt.transcribe(wav)).text, "");
  reply = { text: "  ```\nopen files\n```  " };
  assert.equal((await stt.transcribe(wav)).text, "open files");
});

test("GigaAM setup check reports missing directory and files", () => {
  assert.match(gigaamSetupProblem(""), /OPENDIVE_GIGAAM_DIR/);
  assert.match(gigaamSetupProblem(path.join(os.tmpdir(), "opendive-missing-gigaam-dir")), /not found/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opendive-gigaam-"));
  try {
    for (const name of Object.keys(GIGAAM_FILES)) fs.writeFileSync(path.join(dir, name), "fixture");
    assert.equal(gigaamSetupProblem(dir), "");
    fs.rmSync(path.join(dir, "tokens.txt"));
    assert.match(gigaamSetupProblem(dir), /tokens\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
