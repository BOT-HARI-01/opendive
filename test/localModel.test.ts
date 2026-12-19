import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  defaultModelSearchRoots,
  evaluateLocalModelFit,
  inspectLocalModels,
} from "../src/core/localModel";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("local model: VRAM fit estimate reports weights, KV cache, overhead, and headroom", () => {
  const modelBytes = 1_049_623_488;
  const mmprojBytes = 270_584_832;
  const fit = evaluateLocalModelFit({
    modelBytes,
    mmprojBytes,
    totalVramMb: 4096,
    contextTokens: 4096,
    kvMbPer1024Tokens: 12,
    overheadMb: 256,
  });
  const expectedWeights = (modelBytes + mmprojBytes) / (1024 * 1024);
  assert.ok(Math.abs(fit.weightsMb - expectedWeights) < 0.001);
  assert.equal(fit.kvCacheMb, 48);
  assert.equal(fit.overheadMb, 256);
  assert.ok(Math.abs(fit.estimatedTotalMb - (expectedWeights + 48 + 256)) < 0.001);
  assert.equal(fit.fits, true);
  assert.ok(fit.headroomMb > 2000);
  assert.match(fit.note, /Rough estimate/);

  const tight = evaluateLocalModelFit({ modelBytes, mmprojBytes, totalVramMb: 1024 });
  assert.equal(tight.fits, false);
  assert.ok(tight.headroomMb < 0);

  const unknown = evaluateLocalModelFit({ modelBytes, mmprojBytes, totalVramMb: 0 });
  assert.equal(unknown.fits, false);
});

test("local model: inventory finds LFM3 pairs, explicit paths, and Qwen3-VL files", () => {
  const root = tempDir("opendive-models-");
  try {
    const bench = path.join(root, "bench");
    const original = path.join(root, "LFM3-Omni-2B-GGUF");
    const qwenDir = path.join(root, "qwen3-vl");
    fs.mkdirSync(bench, { recursive: true });
    fs.mkdirSync(original, { recursive: true });
    fs.mkdirSync(qwenDir, { recursive: true });
    fs.writeFileSync(path.join(bench, "LFM3-Omni-2B-requant-Q4_0.gguf"), Buffer.alloc(120));
    fs.writeFileSync(path.join(bench, "mmproj-requant-Q4_0.gguf"), Buffer.alloc(30));
    fs.writeFileSync(path.join(original, "LFM3-Omni-2B-Q4_K_M.gguf"), Buffer.alloc(10));
    fs.writeFileSync(path.join(qwenDir, "Qwen3-VL-2B-Instruct-Q4_K_M.gguf"), Buffer.alloc(40));

    const inventory = inspectLocalModels({ searchRoots: [root] });
    assert.equal(inventory.pairs.length, 2);
    assert.ok(inventory.available);
    assert.equal(inventory.available?.label, "LFM3-Omni-2B requant Q4_0");
    assert.equal(inventory.available?.model.bytes, 120);
    assert.equal(inventory.available?.mmproj.bytes, 30);
    const incomplete = inventory.pairs.find((p) => p.label.includes("original"));
    assert.ok(incomplete);
    assert.equal(incomplete?.model.exists, true);
    assert.equal(incomplete?.mmproj.exists, false);
    assert.equal(inventory.qwen3Vl2bFiles.length, 1);
    assert.equal(inventory.qwen3Vl2bFiles[0].bytes, 40);

    // Explicit paths take precedence as a pair entry.
    const explicit = inspectLocalModels({
      searchRoots: [],
      explicitModel: path.join(bench, "LFM3-Omni-2B-requant-Q4_0.gguf"),
      explicitMmproj: path.join(bench, "mmproj-requant-Q4_0.gguf"),
    });
    assert.equal(explicit.pairs[0].label, "explicit local live model");
    assert.equal(explicit.available?.model.bytes, 120);
    assert.equal(explicit.qwen3Vl2bFiles.length, 0);

    const empty = inspectLocalModels({ searchRoots: [path.join(root, "missing")] });
    assert.equal(empty.available, null);
    assert.equal(empty.pairs.length, 0);
    assert.equal(empty.qwen3Vl2bFiles.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("local model: search roots include OPENDIVE_MODELS_DIR and ~/Code/models", () => {
  const previous = process.env.OPENDIVE_MODELS_DIR;
  const dir = tempDir("opendive-models-env-");
  try {
    process.env.OPENDIVE_MODELS_DIR = dir;
    const roots = defaultModelSearchRoots("/tmp/fake-repo");
    assert.ok(roots.includes(path.resolve(dir)));
    assert.ok(roots.includes(path.resolve("/tmp/fake-repo", "..", "models")));
    assert.ok(roots.includes(path.join(os.homedir(), "Code", "models")));
  } finally {
    if (previous === undefined) delete process.env.OPENDIVE_MODELS_DIR;
    else process.env.OPENDIVE_MODELS_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
