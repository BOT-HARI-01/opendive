#!/usr/bin/env node
/**
 * opendive CLI: doctor, virtual/live task runs, and a portal capture probe.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import {
  loadConfig,
  loadPortalState,
  savePortalState,
} from "./config";
import { EventLogger } from "./core/logger";
import { controlModeInfo } from "./core/controlMode";
import { evaluateLocalModelFit, inspectLocalModels } from "./core/localModel";
import { minimalChildEnv, scrubSecrets, secretValuesFromEnv } from "./core/scrub";
import { StaticFrameProvider, syntheticFrame } from "./core/frames";
import { AgentSession, type FrameProvider } from "./core/session";
import { DeepSeekActor, MockActor } from "./model";
import { GstPipeWireCapture, FrameBus } from "./platform/capture";
import { LocalLaunchExecutor, PortalExecutor, VirtualExecutor } from "./platform/injector";
import { PortalError, PortalSession, portalCapabilities } from "./platform/portal";
import { createTranscriber, VoiceError, VoiceRecorder } from "./voice";
import { gigaamSetupProblem } from "./voice/gigaam";
import { parseLocalCommand } from "./core/policy";
import type { Action, Actor, Frame } from "./types";

const VERSION = "0.3.0";

function safeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return scrubSecrets(message, secretValuesFromEnv());
}

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | boolean> } {
  const [cmd = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (!tok.startsWith("--")) continue;
    const eq = tok.indexOf("=");
    const key = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
    if (eq >= 0) {
      flags[key] = tok.slice(eq + 1);
    } else if (i + 1 < rest.length && !rest[i + 1].startsWith("--")) {
      flags[key] = rest[i + 1];
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { cmd, flags };
}

function which(bin: string): string | null {
  if (bin.includes("/")) return fs.existsSync(bin) ? bin : null;
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function runCmd(bin: string, args: string[], timeoutMs = 4000): Promise<{ ok: boolean; code: number | null; out: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, encoding: "utf8", env: minimalChildEnv() }, (err, stdout, stderr) => {
      const code = err && typeof (err as any).code === "number" ? (err as any).code : err ? 1 : 0;
      resolve({ ok: !err, code, out: `${stdout || ""}${stderr || ""}`.trim() });
    });
  });
}

function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY) return Promise.resolve("");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function cmdDoctor(): Promise<number> {
  const cfg = loadConfig();
  let failures = 0;
  const line = (level: "OK" | "WARN" | "FAIL", label: string, detail: string) => {
    console.log(`[${level.padEnd(4)}] ${label.padEnd(24)} ${detail}`);
    if (level === "FAIL") failures += 1;
  };

  line(process.versions.node.startsWith("2") ? "OK" : "WARN", "node", `${process.versions.node} (${process.platform}/${process.arch})`);
  line("OK", "session", `type=${process.env.XDG_SESSION_TYPE || "?"} wayland=${process.env.WAYLAND_DISPLAY || "-"} x11=${process.env.DISPLAY || "-"} desktop=${process.env.XDG_CURRENT_DESKTOP || "?"}`);
  const envForcesMode =
    Boolean((process.env.OPENDIVE_CONTROL_MODE || "").trim()) ||
    ["1", "true", "yes", "on"].includes(String(process.env.OPENDIVE_DRY_RUN ?? "").trim().toLowerCase());
  const modeInfo = controlModeInfo(cfg.controlMode);
  line(
    "OK",
    "control mode",
    `${modeInfo.id}${envForcesMode ? " (from environment)" : ""} - ${modeInfo.description}`,
  );

  const localModels = inspectLocalModels();
  const nvidiaSmi = which("nvidia-smi");
  let totalVramMb = 0;
  if (nvidiaSmi) {
    const gpu = await runCmd(nvidiaSmi, ["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
    const first = Number.parseFloat(String(gpu.out || "").split("\n")[0]);
    if (gpu.ok && Number.isFinite(first) && first > 0) totalVramMb = Math.round(first);
  }
  if (localModels.available) {
    const available = localModels.available;
    const modelMb = Math.round(available.model.bytes / (1024 * 1024));
    const mmprojMb = Math.round(available.mmproj.bytes / (1024 * 1024));
    const fit = evaluateLocalModelFit({
      modelBytes: available.model.bytes,
      mmprojBytes: available.mmproj.bytes,
      totalVramMb,
    });
    line(
      "OK",
      "local live models",
      `${available.label}: model ${modelMb} MB (${available.model.bytes} bytes), mmproj ${mmprojMb} MB (${available.mmproj.bytes} bytes); ` +
        `estimated ${Math.round(fit.estimatedTotalMb)} MB at 4k context (weights ${Math.round(fit.weightsMb)} + KV ${Math.round(fit.kvCacheMb)} + overhead ${Math.round(fit.overheadMb)})` +
        (totalVramMb > 0
          ? ` on ${totalVramMb} MB VRAM (${fit.fits ? `fits, ${Math.round(fit.headroomMb)} MB headroom` : `exceeds by ${Math.round(-fit.headroomMb)} MB`})`
          : " (nvidia-smi VRAM unavailable)") +
        " - opt-in via OPENDIVE_LIVE_PROVIDER=local",
    );
  } else {
    line("WARN", "local live models", "no complete LFM3-Omni-2B GGUF + mmproj pair found; opt-in local live provider unavailable");
  }
  if (localModels.qwen3Vl2bFiles.length) {
    line(
      "OK",
      "qwen3-vl-2b",
      `${localModels.qwen3Vl2bFiles.length} GGUF file(s) found: ${localModels.qwen3Vl2bFiles.map((f) => `${path.basename(f.path)} (${f.bytes} bytes)`).join(", ")}`,
    );
  } else {
    line("WARN", "qwen3-vl-2b", "not installed under checked model directories; local Qwen3-VL 2B verification unavailable");
  }
  line(
    cfg.actorConfigured ? "OK" : "WARN",
    "actor",
    cfg.actorConfigured
      ? `provider=${cfg.provider} model=${cfg.model} base=${cfg.baseURL}${cfg.provider === "ollama" || (cfg.provider === "compatible" && cfg.apiKey === "not-needed") ? "" : " (key present)"}`
      : "no actor provider configured (DEEPSEEK_API_KEY, NVIDIA_API_KEY, or OPENDIVE_PROVIDER=openrouter|ollama|compatible) - mock/virtual still work",
  );
  line(
    cfg.nvidiaConfigured ? "OK" : "WARN",
    "nvidia nim",
    cfg.nvidiaConfigured ? `key present, actor=${process.env.OPENDIVE_NIM_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"}, verifier=${cfg.verifierModel}` : "NVIDIA_API_KEY missing (optional NIM actor/verifier disabled)",
  );
  line(cfg.deepseekConfigured ? "OK" : "WARN", "deepseek", cfg.deepseekConfigured ? "key present" : "DEEPSEEK_API_KEY missing (optional; auto falls back to NIM when NVIDIA_API_KEY exists)");
  const ffmpeg = which("ffmpeg");
  const asrLabel =
    cfg.voiceAsrProvider === "gigaam" ? "GigaAM v4 local" : cfg.voiceAsrProvider === "whisper"
      ? `Whisper local (${path.basename(cfg.whisperModel)})`
      : cfg.voiceAsrProvider === "deepseek"
        ? "DeepSeek ASR"
        : cfg.voiceAsrProvider === "nim"
          ? `NIM ASR ${cfg.voiceAsrModel}`
          : "no ASR key";
  const gigaamProblem = cfg.voiceAsrProvider === "gigaam" ? gigaamSetupProblem(process.env.OPENDIVE_GIGAAM_DIR || "") : "";
  const voiceReady = cfg.voiceConfigured && Boolean(ffmpeg) && !gigaamProblem;
  line(
    voiceReady ? "OK" : "WARN",
    "voice",
    voiceReady
      ? `${asrLabel}, auto-submit=${cfg.voiceAutoSubmit}, auto-listen=${cfg.alwaysListen}, mic=${cfg.voiceInput}, silence=${cfg.voiceSilenceMs}ms`
      : `${!cfg.voiceConfigured ? "DEEPSEEK_API_KEY and NVIDIA_API_KEY missing" : gigaamProblem || "ffmpeg missing"} (voice input disabled)`,
  );

  const gst = which("gst-launch-1.0");
  const gstInspect = which("gst-inspect-1.0");
  if (process.platform !== "linux") {
    line("WARN", "gstreamer pipewiresrc", `not used on ${process.platform} (Electron desktopCapturer backend is experimental)`);
  } else if (gst && gstInspect) {
    const r = await runCmd(gstInspect, ["pipewiresrc"]);
    line(r.ok && r.out.includes("PipeWire source") ? "OK" : "FAIL", "gstreamer pipewiresrc", r.ok ? gst! : r.out.split("\n")[0] || "missing element");
  } else {
    line("FAIL", "gstreamer", "gst-launch-1.0 / gst-inspect-1.0 not found");
  }

  const chrome = which("google-chrome") || which("chromium") || which("chromium-browser");
  line(chrome ? "OK" : "WARN", "chrome", chrome || "google-chrome not found in PATH");
  line(which("gdbus") ? "OK" : "WARN", "gdbus", which("gdbus") || "gdbus not found (only used diagnostics)");

  if (process.platform === "linux") {
    try {
      const caps = await portalCapabilities();
      const ok = caps.screenCastVersion >= 4 && caps.remoteDesktopVersion >= 1;
      line(ok ? "OK" : "FAIL", "xdg portals", `ScreenCast v${caps.screenCastVersion}, RemoteDesktop v${caps.remoteDesktopVersion}, sources=${caps.availableSourceTypes}, cursors=${caps.availableCursorModes}, devices=${caps.availableDeviceTypes}`);
    } catch (err) {
      line("FAIL", "xdg portals", err instanceof Error ? err.message : String(err));
    }
  } else {
    line("WARN", "native backend", `${process.platform} uses Electron desktopCapturer + native input bridge (experimental). Use npm start for live runs.`);
  }

  const saved = loadPortalState(cfg.configDir);
  line(saved.restoreToken ? "OK" : "WARN", "portal restore token", saved.restoreToken ? `saved in ${cfg.configDir}` : "none yet (first live run will prompt once)");
  line("OK", "capture config", `${cfg.captureWidth}x${cfg.captureHeight} @ ${cfg.captureFps} fps, quality ${cfg.jpegQuality}, settle ${cfg.settleMs}ms`);
  console.log(`\nVerdict: ${failures === 0 ? "ready (warnings are optional)" : `${failures} blocker(s)`}`);
  return failures === 0 ? 0 : 1;
}

async function openLivePortal(
  cfg: ReturnType<typeof loadConfig>,
  opts: { cursorMode?: "hidden" | "embedded"; requireInput?: boolean } = {},
): Promise<PortalSession> {
  const saved = loadPortalState(cfg.configDir);
  const requireInput = opts.requireInput !== false;
  const session = await PortalSession.open({
    persist: true,
    restoreToken: saved.restoreToken,
    cursorMode: opts.cursorMode ?? "embedded",
    requireInput,
    onStage: (stage) => console.error(`[portal] ${stage}`),
  });
  // Save only a grant that includes pointer + keyboard, so a screen-only
  // token never silently breaks live input on the next run.
  if (session.restoreToken && (session.devices & 3) === 3) {
    savePortalState(cfg.configDir, { restoreToken: session.restoreToken });
  }
  return session;
}

async function cmdPortalCapture(flags: Record<string, string | boolean>): Promise<number> {
  const cfg = loadConfig();
  const seconds = Math.max(1, Number(flags.seconds || 6) || 6);
  let portal: PortalSession | null = null;
  let capture: GstPipeWireCapture | null = null;
  try {
    portal = await openLivePortal(cfg, { requireInput: false });
    console.log(`portal ready: node=${portal.stream.nodeId} logical=${portal.stream.width}x${portal.stream.height} pos=${portal.stream.positionX},${portal.stream.positionY} devices=${portal.devices} (${(portal.devices & 3) === 3 ? "pointer+keyboard granted" : "screen only, remote control not enabled"}) restoreToken=${portal.restoreToken ? "yes" : "no"}`);
    const bus = new FrameBus(3);
    const logicalWidth = portal.stream.width || cfg.captureWidth;
    const logicalHeight = portal.stream.height || cfg.captureHeight;
    capture = new GstPipeWireCapture({
      nodeId: portal.stream.nodeId,
      bus,
      width: logicalWidth,
      height: logicalHeight,
      fps: cfg.captureFps,
      jpegQuality: cfg.jpegQuality,
      logicalWidth,
      logicalHeight,
      onLog: (l) => console.error(`[gst] ${l}`),
      onExit: (code, tail) => console.error(`[gst] exit code=${code} tail=${tail.slice(-400)}`),
    });
    capture.start();
    const first = await bus.waitForNext(null, 10_000);
    if (!first) {
      console.error("no frame captured within 10s");
      console.error(capture.stats().stderrTail);
      return 1;
    }
    console.log(`first frame: id=${first.id} bytes=${first.jpeg.length} ${first.width}x${first.height} after ${Date.now() - capture.stats().startedAt}ms`);
    for (let i = 0; i < seconds; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const s = capture.stats();
      console.log(`t+${i + 1}s frames=${s.frames} fps=${s.fps.toFixed(2)} bytes=${s.bytes} lastFrameAge=${s.lastFrameAt ? Date.now() - s.lastFrameAt : -1}ms`);
    }
    const st = capture.stats();
    const outDir = path.join(cfg.repoRoot, "runs", "portal-capture");
    fs.mkdirSync(outDir, { recursive: true });
    const latest = bus.latest();
    if (latest) {
      const sample = path.join(outDir, "sample.jpg");
      fs.writeFileSync(sample, latest.jpeg);
      console.log(`saved ${sample} (${latest.jpeg.length} bytes)`);
    }
    console.log(`capture done: ${st.frames} frames, ${st.fps.toFixed(2)} fps avg, ${st.bytes} bytes`);
    return st.frames > 0 ? 0 : 1;
  } catch (err) {
    console.error(safeError(err));
    return 1;
  } finally {
    if (capture) await capture.stop();
    if (portal) await portal.close();
  }
}

async function cmdRun(flags: Record<string, string | boolean>): Promise<number> {
  const cfg = loadConfig();
  const task = typeof flags.task === "string" ? flags.task.trim() : "";
  if (!task) {
    console.error('usage: opendive run --task "..." [--virtual] [--model mock|deepseek] [--image frame.jpg]');
    return 2;
  }
  const virtual = flags.virtual === true || cfg.virtual;
  const modelChoice = (typeof flags.model === "string" ? flags.model : flags.provider ? String(flags.provider) : cfg.actorConfigured ? "auto" : "mock").toLowerCase();
  const maxSteps = typeof flags.steps === "string" ? Math.max(1, Number(flags.steps) || cfg.maxSteps) : cfg.maxSteps;
  const confirm = flags["no-confirm"] === true ? false : cfg.confirm;
  const localCommands = flags["no-local"] !== true;

  // Instant local launch commands (for example "open whatsapp") never touch
  // the model or the desktop portal, so they work without any API key.
  const localFast = localCommands ? parseLocalCommand(task) : null;
  if (!virtual && localFast && localFast.action.type === "launch") {
    const logger = new EventLogger("cli");
    const session = new AgentSession({
      actor: new MockActor(),
      executor: new LocalLaunchExecutor(),
      frames: new StaticFrameProvider(syntheticFrame(cfg.captureWidth, cfg.captureHeight)),
      logger,
      maxSteps: 1,
      settleMs: 0,
      confirm: false,
      localCommands: true,
      ui: {
        status: (state) => console.log(`[status] ${state}`),
        done: (summary) => console.log(`[done] ${summary}`),
      },
      onEvent: (type, data) => {
        if (type === "local.matched") console.log(`[local] ${JSON.stringify(data.action)}`);
        if (type === "action.executed" && data.error) console.log(`[exec] failed: ${data.error}`);
      },
    });
    const result = await session.run(task);
    console.log(`\nResult: ${result.decision} - ${result.reason} (steps=${result.steps}, local)`);
    console.log(`Events: ${logger.file}`);
    return result.ok ? 0 : 1;
  }

  let actor: Actor;
  let actorLabel = "mock";
  const providerChoices = ["auto", "deepseek", "nim", "nvidia", "openrouter", "ollama", "compatible", "custom", "openai", "openai-compatible"];
  if (modelChoice === "mock") {
    actor = new MockActor();
  } else if (providerChoices.includes(modelChoice)) {
    // Resolve provider: explicit CLI choice overrides OPENDIVE_PROVIDER / auto.
    const explicitBase = (process.env.OPENDIVE_BASE_URL || "").trim().replace(/\/+$/, "");
    const explicitModel = (process.env.OPENDIVE_MODEL || "").trim();
    let provider = cfg.provider;
    let apiKey = cfg.apiKey;
    let baseURL = cfg.baseURL;
    let model = cfg.model;
    if (modelChoice !== "auto") {
      provider =
        modelChoice === "openrouter"
          ? "openrouter"
          : modelChoice === "ollama"
            ? "ollama"
            : modelChoice === "compatible" || modelChoice === "custom" || modelChoice === "openai" || modelChoice === "openai-compatible"
              ? "compatible"
              : modelChoice === "nim" || modelChoice === "nvidia"
                ? "nim"
                : "deepseek";
      if (provider === "deepseek") {
        apiKey = (process.env.DEEPSEEK_API_KEY || "").trim();
        baseURL = explicitBase || (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim();
        model = explicitModel || "deepseek-flash";
      } else if (provider === "nim") {
        apiKey = (process.env.NVIDIA_API_KEY || "").trim();
        baseURL = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").trim();
        model = (process.env.OPENDIVE_NIM_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning").trim();
      } else if (provider === "openrouter") {
        apiKey = ((process.env.OPENDIVE_API_KEY || process.env.OPENROUTER_API_KEY) || "").trim();
        baseURL = explicitBase || "https://openrouter.ai/api/v1";
        model = explicitModel || "deepseek/deepseek-chat";
      } else if (provider === "ollama") {
        apiKey = (process.env.OPENDIVE_API_KEY || "ollama").trim();
        baseURL = explicitBase || "http://127.0.0.1:11434/v1";
        model = explicitModel || "qwen2.5vl:7b";
      } else if (provider === "compatible") {
        const loopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(explicitBase);
        apiKey = (process.env.OPENDIVE_API_KEY || (loopback ? "not-needed" : "")).trim();
        baseURL = explicitBase;
        model = explicitModel || "gpt-4o-mini";
      }
    }
    const configured =
      provider === "ollama"
        ? Boolean(baseURL && model)
        : provider === "none"
          ? false
          : Boolean(apiKey && baseURL && model);
    if (!configured) {
      console.error(
        `No configured provider for '${modelChoice === "auto" ? provider : modelChoice}'. Set DEEPSEEK_API_KEY, NVIDIA_API_KEY, or OPENDIVE_PROVIDER=openrouter|ollama|compatible with OPENDIVE_API_KEY / OPENDIVE_BASE_URL / OPENDIVE_MODEL, or use --model mock.`,
      );
      return 2;
    }
    actorLabel = `${provider}:${model}`;
    actor = new DeepSeekActor({
      apiKey,
      baseURL,
      model,
      maxTokens: 512,
      temperature: 0.1,
      timeoutMs: 60_000,
      maxRetries: 2,
      extraBody: provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
      imageDetail: cfg.modelImageDetail,
    });
    console.log(`[actor] ${actorLabel} via ${baseURL}`);
  } else {
    console.error(`unknown model '${modelChoice}' (use mock, auto, deepseek, nim, openrouter, ollama, or compatible)`);
    return 2;
  }

  if (!virtual && flags.image) {
    console.error("--image is only supported with --virtual (no live desktop injection)");
    return 2;
  }
  if (!virtual && process.platform !== "linux") {
    console.error(`Live CLI runs use the Linux GNOME portal backend. On ${process.platform}, launch the Electron app with "npm start" for live tasks, or use --virtual.`);
    return 2;
  }

  let portal: PortalSession | null = null;
  let capture: GstPipeWireCapture | null = null;
  let virtualExecutor: VirtualExecutor | null = null;
  try {
    let frames: FrameProvider;
    let executor;
    if (virtual) {
      const imgPath = typeof flags.image === "string" ? flags.image : "";
      let frame: Frame;
      if (imgPath) {
        const jpeg = fs.readFileSync(imgPath);
        frame = { ...syntheticFrame(cfg.captureWidth, cfg.captureHeight), jpeg, id: 0, capturedAt: Date.now() };
      } else {
        frame = syntheticFrame(cfg.captureWidth, cfg.captureHeight);
      }
      frames = new StaticFrameProvider(frame);
      virtualExecutor = new VirtualExecutor({ onAction: (a) => console.log(`[virtual] ${JSON.stringify(a)}`) });
      executor = virtualExecutor;
    } else {
      portal = await openLivePortal(cfg);
      console.log(`[portal] stream node=${portal.stream.nodeId} logical=${portal.stream.width}x${portal.stream.height} devices=${portal.devices}`);
      const bus = new FrameBus(3);
      const liveLogicalWidth = portal.stream.width || cfg.captureWidth;
      const liveLogicalHeight = portal.stream.height || cfg.captureHeight;
      capture = new GstPipeWireCapture({
        nodeId: portal.stream.nodeId,
        bus,
        width: liveLogicalWidth,
        height: liveLogicalHeight,
        fps: cfg.captureFps,
        jpegQuality: cfg.jpegQuality,
        logicalWidth: liveLogicalWidth,
        logicalHeight: liveLogicalHeight,
        onLog: (l) => console.error(`[gst] ${l}`),
      });
      capture.start();
      const first = await bus.waitForNext(null, 10_000);
      if (!first) throw new Error("no screen frame captured - check the portal stream and GStreamer output");
      frames = bus;
      executor = new PortalExecutor(portal, {
        logicalWidth: portal.stream.width || cfg.captureWidth,
        logicalHeight: portal.stream.height || cfg.captureHeight,
      });
    }

    const logger = new EventLogger("cli");
    const session = new AgentSession({
      actor,
      executor,
      frames,
      logger,
      maxSteps,
      settleMs: cfg.settleMs,
      adaptiveSettle: cfg.adaptiveSettle,
      confirm,
      localCommands,
      ui: {
        status: (state) => console.log(`[status] ${state}`),
        annotate: (action: Action) => console.log(`[annotate] ${JSON.stringify(action)}`),
        confirm: async (question) => {
          const answer = await ask(`\n[CONFIRM] ${question} [y/N] `);
          return /^y(es)?$/i.test(answer.trim());
        },
        done: (summary) => console.log(`[done] ${summary}`),
      },
      onEvent: (type, data) => {
        if (type === "model.decision") {
          const a = data.action as Action;
          console.log(`[step] ${a.type} ${JSON.stringify(a)} (ttft=${data.ttftMs}ms total=${data.totalMs}ms)`);
        } else if (type === "action.executed" && data.error) {
          console.log(`[exec] failed: ${data.error}`);
        }
      },
    });
    const result = await session.run(task);
    console.log(`\nResult: ${result.decision} - ${result.reason} (steps=${result.steps}, actor=${actorLabel})`);
    console.log(`Events: ${logger.file}`);
    if (virtualExecutor) console.log(`Virtual actions: ${virtualExecutor.actions.length}`);
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(safeError(err));
    return 1;
  } finally {
    if (capture) await capture.stop();
    if (portal) await portal.close();
  }
}

async function cmdTranscribe(flags: Record<string, string | boolean>): Promise<number> {
  const cfg = loadConfig();
  const file = typeof flags.file === "string" ? flags.file : "";
  if (!file) {
    console.error('usage: opendive transcribe --file voice.wav');
    return 2;
  }
  if (!cfg.voiceConfigured) {
    console.error("Speech-to-text needs local Whisper, DEEPSEEK_API_KEY, or NVIDIA_API_KEY.");
    return 2;
  }
  try {
    const wav = fs.readFileSync(file);
    const asr = createTranscriber({
      provider: cfg.voiceAsrProvider,
      deepseekApiKey: cfg.deepseekApiKey,
      deepseekBaseURL: cfg.deepseekBaseURL,
      nvidiaApiKey: cfg.nvidiaApiKey,
      nvidiaBaseURL: cfg.nvidiaBaseURL,
      nvidiaModel: cfg.voiceAsrModel,
      whisperServerBin: cfg.whisperServerBin,
      whisperModel: cfg.whisperModel,
      whisperPort: cfg.whisperPort,
    });
    const res = await asr.transcribe(wav);
    console.log(JSON.stringify({ text: res.text, latencyMs: res.latencyMs, model: res.model }, null, 2));
    return 0;
  } catch (err) {
    console.error(safeError(err));
    return 1;
  }
}

async function cmdListen(flags: Record<string, string | boolean>): Promise<number> {
  const cfg = loadConfig();
  if (!cfg.voiceConfigured) {
    console.error("Speech-to-text needs local Whisper, DEEPSEEK_API_KEY, or NVIDIA_API_KEY.");
    return 2;
  }
  try {
    const maxMs = typeof flags["max-ms"] === "string" ? Math.max(1000, Number(flags["max-ms"]) || cfg.voiceMaxMs) : cfg.voiceMaxMs;
    const recorder = new VoiceRecorder({
      input: cfg.voiceInput,
      maxMs,
      silenceMs: cfg.voiceSilenceMs,
      startTimeoutMs: cfg.voiceStartTimeoutMs,
    });
    console.error("Listening... speak your command.");
    const wav = await recorder.record({
      onState: (s) => console.error(`[voice] ${s}`),
    });
    if (typeof flags.save === "string") {
      fs.writeFileSync(flags.save, wav);
      console.error(`[voice] saved ${flags.save} (${wav.length} bytes WAV)`);
    }
    const asr = createTranscriber({
      provider: cfg.voiceAsrProvider,
      deepseekApiKey: cfg.deepseekApiKey,
      deepseekBaseURL: cfg.deepseekBaseURL,
      nvidiaApiKey: cfg.nvidiaApiKey,
      nvidiaBaseURL: cfg.nvidiaBaseURL,
      nvidiaModel: cfg.voiceAsrModel,
      whisperServerBin: cfg.whisperServerBin,
      whisperModel: cfg.whisperModel,
      whisperPort: cfg.whisperPort,
    });
    const res = await asr.transcribe(wav);
    console.log(JSON.stringify({ text: res.text, latencyMs: res.latencyMs, model: res.model }, null, 2));
    if (flags.run === true && res.text) {
      const { run: _run, ...taskFlags } = flags;
      return await cmdRun({ ...taskFlags, task: res.text });
    }
    return 0;
  } catch (err) {
    if (err instanceof VoiceError || err instanceof Error) console.error(safeError(err));
    else console.error(safeError(err));
    return 1;
  }
}

function cmdStop(): number {
  const cfg = loadConfig();
  const pidFile = path.join(cfg.configDir, "opendive.pid");
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    if (!Number.isFinite(pid) || pid <= 1) throw new Error("bad pid file");
    process.kill(pid, "SIGUSR1");
    console.log(`sent stop signal to pid ${pid}`);
    return 0;
  } catch (err) {
    console.error(`no running Opendive Electron process found (${safeError(err)})`);
    return 1;
  }
}

function usage(): void {
  console.log(`opendive ${VERSION} - TypeScript/Node Skydive-style desktop agent for Linux

Usage:
  opendive doctor                         Check portals, GStreamer, Chrome, keys
  opendive run --task "..." [options]     Run a task
      --virtual                           Do not touch the desktop (dry-run)
      --model mock|auto|deepseek|nim|openrouter|ollama|compatible
                                          Actor (default: auto; DeepSeek Flash if key present, else NIM Nemotron Omni)
      --provider deepseek|nim|openrouter|ollama|compatible
                                          Same as --model for the actor provider
      --image path.jpg                    Screenshot for --virtual tests
      --no-confirm                        Skip human confirmation gates (tests only)
      --no-local                          Disable instant local commands
      --steps N                           Max steps
  opendive portal-capture [--seconds 6]   Open portal + capture live frames (consent dialog)
  opendive transcribe --file voice.wav    Transcribe a WAV with DeepSeek ASR (or NIM fallback)
  opendive listen [--max-ms N] [--run]    Record mic with VAD, transcribe, print transcript; --run starts the task
  opendive stop                           Ask running Electron app to stop
  opendive version
`);
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  let code = 0;
  switch (cmd) {
    case "doctor":
      code = await cmdDoctor();
      break;
    case "run":
      code = await cmdRun(flags);
      break;
    case "portal-capture":
      code = await cmdPortalCapture(flags);
      break;
    case "transcribe":
      code = await cmdTranscribe(flags);
      break;
    case "listen":
      code = await cmdListen(flags);
      break;
    case "stop":
      code = cmdStop();
      break;
    case "version":
    case "--version":
    case "-v":
      console.log(VERSION);
      break;
    default:
      usage();
      code = cmd === "help" || cmd === "--help" ? 0 : 2;
  }
  process.exitCode = code;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(safeError(err));
    process.exitCode = 1;
  });
}

export { PortalError };
