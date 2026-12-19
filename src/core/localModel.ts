/**
 * Local live model file inspection and a rough VRAM footprint check for the
 * 4 GB laptop target. These helpers only read file sizes; they never load the
 * model or contact a server.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface ModelFileInfo {
  path: string;
  exists: boolean;
  bytes: number;
}

export interface LocalModelPair {
  label: string;
  model: ModelFileInfo;
  mmproj: ModelFileInfo;
}

export interface LocalModelInventory {
  pairs: LocalModelPair[];
  available: LocalModelPair | null;
}

const LOCAL_MODEL_CANDIDATES: Array<{ label: string; dir: string; model: string; mmproj: string }> = [
  {
    label: "Qwen3-VL-4B-Instruct Q4_K_M",
    dir: path.join("Qwen3-VL-4B-Instruct-GGUF"),
    model: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
    mmproj: "mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf",
  },
];

function fileInfo(file: string): ModelFileInfo {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { path: file, exists: false, bytes: 0 };
    return { path: file, exists: true, bytes: stat.size };
  } catch {
    return { path: file, exists: false, bytes: 0 };
  }
}

/** Default model root directories next to the repo or under ~/Code/models. */
export function defaultModelSearchRoots(repoRoot?: string): string[] {
  const roots = new Set<string>();
  const envRoot = (process.env.OPENDIVE_MODELS_DIR || "").trim();
  if (envRoot) roots.add(path.resolve(envRoot));
  if (repoRoot) roots.add(path.resolve(repoRoot, "..", "models"));
  roots.add(path.resolve(process.cwd(), "..", "models"));
  roots.add(path.join(os.homedir(), "Code", "models"));
  return [...roots];
}

/**
 * Check explicit paths and known candidate directories for a Qwen3-VL-4B
 * model + mmproj pair.
 */
export function inspectLocalModels(opts: {
  searchRoots?: string[];
  explicitModel?: string;
  explicitMmproj?: string;
} = {}): LocalModelInventory {
  const pairs: LocalModelPair[] = [];
  if (opts.explicitModel && opts.explicitMmproj) {
    pairs.push({
      label: "explicit local live model",
      model: fileInfo(path.resolve(opts.explicitModel)),
      mmproj: fileInfo(path.resolve(opts.explicitMmproj)),
    });
  }
  const roots = (opts.searchRoots?.length ? opts.searchRoots : defaultModelSearchRoots()).map((root) =>
    path.resolve(root),
  );
  for (const root of roots) {
    for (const candidate of LOCAL_MODEL_CANDIDATES) {
      const dir = path.join(root, candidate.dir);
      if (!fs.existsSync(dir)) continue;
      const pair: LocalModelPair = {
        label: candidate.label,
        model: fileInfo(path.join(dir, candidate.model)),
        mmproj: fileInfo(path.join(dir, candidate.mmproj)),
      };
      if (pair.model.exists || pair.mmproj.exists) pairs.push(pair);
    }
  }
  const available = pairs.find((pair) => pair.model.exists && pair.mmproj.exists) ?? null;
  return { pairs, available };
}

export interface VramFitInput {
  modelBytes: number;
  mmprojBytes: number;
  totalVramMb: number;
  contextTokens?: number;
  /** Approximate KV cache megabytes per 1024 tokens (default 12 MB). */
  kvMbPer1024Tokens?: number;
  overheadMb?: number;
}

export interface VramFitResult {
  fits: boolean;
  weightsMb: number;
  kvCacheMb: number;
  overheadMb: number;
  estimatedTotalMb: number;
  headroomMb: number;
  note: string;
}

/** Rough estimate: weights + mmproj + KV cache + runtime overhead vs VRAM. */
export function evaluateLocalModelFit(input: VramFitInput): VramFitResult {
  const weightsMb = Math.max(0, input.modelBytes + input.mmprojBytes) / (1024 * 1024);
  const contextTokens = Math.max(0, input.contextTokens ?? 4096);
  const kvPer1024 = Math.max(0, input.kvMbPer1024Tokens ?? 12);
  const kvCacheMb = (contextTokens / 1024) * kvPer1024;
  const overheadMb = Math.max(0, input.overheadMb ?? 256);
  const estimatedTotalMb = weightsMb + kvCacheMb + overheadMb;
  const headroomMb = input.totalVramMb - estimatedTotalMb;
  const total = Math.max(0, input.totalVramMb);
  return {
    fits: total > 0 && estimatedTotalMb <= total,
    weightsMb,
    kvCacheMb,
    overheadMb,
    estimatedTotalMb,
    headroomMb,
    note: "Rough estimate only; measure actual VRAM with nvidia-smi or llama.cpp logs.",
  };
}
