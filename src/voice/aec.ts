import { execFile } from "node:child_process";
import { sanitizedChildEnv } from "../core/scrub";

export interface EchoCancelSource {
  /** PulseAudio/PipeWire source name to capture from. */
  name: string;
  moduleId: string;
  cleanup(): Promise<void>;
}

function pactl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("pactl", args, { timeout: 3000, env: sanitizedChildEnv() }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout).trim());
    });
  });
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Linux only: load a transient PulseAudio/PipeWire echo-cancel source that
 * pairs the default microphone with the default speaker, so video or music
 * playing on this laptop is subtracted from the mic before it reaches the
 * model. Returns null when unavailable; callers then keep the normal input.
 * Disable with OPENDIVE_LIVE_AEC=0.
 */
export async function createEchoCancelSource(): Promise<EchoCancelSource | null> {
  if (process.platform !== "linux") return null;
  if ((process.env.OPENDIVE_LIVE_AEC || "").trim() === "0") return null;
  try {
    // Independent queries run in parallel so setup stays off the critical path.
    const [defaultSource, defaultSink, existing] = await Promise.all([
      pactl(["get-default-source"]),
      pactl(["get-default-sink"]),
      pactl(["list", "short", "modules"]).catch(() => ""),
    ]);
    if (!defaultSource || !defaultSink) return null;
    if (defaultSource.includes(".monitor")) return null;
    // Remove stale modules left by a previous crash or hard kill, in parallel.
    const stale = existing
      .split("\n")
      .filter((line) => /opendive_mic_|opendive_aec_sink_/.test(line))
      .map((line) => line.split(/\s+/)[0])
      .filter((id) => /^\d+$/.test(id));
    await Promise.all(stale.map((id) => pactl(["unload-module", id]).catch(() => "")));
    const name = `opendive_mic_${process.pid}`;
    const sinkName = `opendive_aec_sink_${process.pid}`;
    const moduleId = await pactl([
      "load-module",
      "module-echo-cancel",
      `source_name=${name}`,
      `sink_name=${sinkName}`,
      `source_master=${defaultSource}`,
      `sink_master=${defaultSink}`,
      "aec_method=webrtc",
    ]);
    if (!/^\d+$/.test(moduleId)) return null;
    let ready = false;
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const sources = await pactl(["list", "short", "sources"]).catch(() => "");
      if (sources.split("\n").some((line) => line.split(/\s+/)[1] === name)) {
        ready = true;
        break;
      }
      await sleepMs(80);
    }
    if (!ready) {
      await pactl(["unload-module", moduleId]).catch(() => "");
      return null;
    }
    // Only touch the defaults if loading the module actually moved them.
    const [nowSource, nowSink] = await Promise.all([
      pactl(["get-default-source"]).catch(() => defaultSource),
      pactl(["get-default-sink"]).catch(() => defaultSink),
    ]);
    const restores: Promise<string>[] = [];
    if (nowSource !== defaultSource) restores.push(pactl(["set-default-source", defaultSource]).catch(() => ""));
    if (nowSink !== defaultSink) restores.push(pactl(["set-default-sink", defaultSink]).catch(() => ""));
    if (restores.length) await Promise.all(restores);
    let unloaded: Promise<void> | null = null;
    return {
      name,
      moduleId,
      cleanup() {
        if (!unloaded) {
          unloaded = pactl(["unload-module", moduleId]).then(
            () => undefined,
            () => undefined,
          );
        }
        return unloaded;
      },
    };
  } catch {
    return null;
  }
}
