import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { VoiceError, abortError } from "./recorder";
import { cleanTranscript } from "./asr";

// sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28
export const GIGAAM_FILES = {
  "encoder.int8.onnx": "fb46dc31e87e4984dae9a2505dceb2cb9bf7b45dc12992dd09425dc0a773ce9d",
  "decoder.onnx": "af4b2b18119edd8886f7f1707e425fdf6d33b04fecee10694946c097b75073d2",
  "joiner.onnx": "5dd00da87105cefba92ee239a04d6e1fdb8b22c3e8240223aa435da732828aee",
  "tokens.txt": "4af4f59269ff664ea6a55838b12fa0cb5e07bd5e019202b4d38b3fbc9275e923",
};

/** Why the GigaAM v4 directory is unusable, or "" when all required files exist. */
export function gigaamSetupProblem(dir: string): string {
  const root = (dir || "").trim();
  if (!root) return "OPENDIVE_GIGAAM_DIR is not set";
  if (!existsSync(root)) return `OPENDIVE_GIGAAM_DIR not found: ${root}`;
  const missing = Object.keys(GIGAAM_FILES).filter((file) => !existsSync(join(root, file)));
  return missing.length ? `GigaAM v4 files missing in ${root}: ${missing.join(", ")}` : "";
}

interface Stream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void;
}
interface Recognizer {
  createStream(): Stream;
  decodeAsync(stream: Stream): Promise<{text: string}>;
}

async function load(dir: string): Promise<Recognizer> {
  if (!dir) throw new VoiceError("Set OPENDIVE_GIGAAM_DIR to the extracted GigaAM v4 directory", "config");
  for (const [file, expected] of Object.entries(GIGAAM_FILES)) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(dir, file))) hash.update(chunk);
    if (hash.digest("hex") !== expected) throw new VoiceError("Unexpected GigaAM v4 file: " + file, "config");
  }
  // Optional native binding, loaded only when explicitly selected.
  const sherpa = require("sherpa-onnx-node");
  return sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 64 },
    modelConfig: {
      transducer: {
        encoder: join(dir, "encoder.int8.onnx"),
        decoder: join(dir, "decoder.onnx"),
        joiner: join(dir, "joiner.onnx"),
      },
      tokens: join(dir, "tokens.txt"), modelType: "nemo_transducer", numThreads: 4, provider: "cpu",
    },
  });
}

// The recorder produces canonical PCM16 WAV. Reject other containers before native decoding.
export function monoPcm(wav: Buffer) {
  const fmtSize = wav.length >= 20 ? wav.readUInt32LE(16) : 0;
  const offset = fmtSize === 18 ? 46 : 44;
  const size = wav.length - offset;
  if (size <= 0 || size % 2 || wav.toString("latin1", 0, 4) !== "RIFF" ||
      wav.readUInt32LE(4) !== wav.length - 8 || wav.toString("latin1", 8, 16) !== "WAVEfmt " ||
      (fmtSize !== 16 && !(fmtSize === 18 && wav.readUInt16LE(36) === 0)) || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt16LE(34) !== 16 || wav.toString("latin1", offset - 8, offset - 4) !== "data" || wav.readUInt32LE(offset - 4) !== size) {
    throw new VoiceError("GigaAM requires a mono PCM16 WAV from the recorder", "audio");
  }
  const sampleRate = wav.readUInt32LE(24);
  if (sampleRate < 8000 || sampleRate > 48000 || size > 2 * sampleRate * 120) {
    throw new VoiceError("Expected 8–48 kHz audio up to two minutes", "audio");
  }
  const samples = new Float32Array(size / 2);
  for (let i = 0; i < samples.length; ++i) samples[i] = wav.readInt16LE(offset + 2 * i) / 32768;
  return { samples, sampleRate };
}

export class GigaAM {
  private ready?: Promise<Recognizer>;
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly dir = process.env.OPENDIVE_GIGAAM_DIR || "", private readonly open = load) {}

  async transcribe(wav: Buffer, opts: { signal?: AbortSignal } = {}) {
    const start = Date.now();
    const check = () => { if (opts.signal?.aborted) throw abortError(opts.signal.reason); };
    const run = this.tail.then(async () => {
      check();
      const audio = monoPcm(wav);
      const recognizer = await (this.ready ??= this.open(this.dir).catch((err) => {
        this.ready = undefined;
        if (err instanceof VoiceError) throw err;
        throw new VoiceError("Check OPENDIVE_GIGAAM_DIR and sherpa-onnx-node installation", "config");
      }));
      check();
      const stream = recognizer.createStream();
      stream.acceptWaveform(audio);
      const result = await recognizer.decodeAsync(stream);
      check();
      return {text: cleanTranscript(result.text), latencyMs: Date.now() - start, model: "gigaam-v4"};
    });
    this.tail = run.then(() => {}, () => {});
    return run;
  }
}
