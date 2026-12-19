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

test("local model: inventory finds Qwen3-VL pairs and explicit paths", () => {
  const root = tempDir("opendive-models-");
  try {
    const qwenDir = path.join(root, "Qwen3-VL-4B-Instruct-GGUF");
    fs.mkdirSync(qwenDir, { recursive: true });
    fs.writeFileSync(path.join(qwenDir, "Qwen3VL-4B-Instruct-Q4_K_M.gguf"), Buffer.alloc(120));
    fs.writeFileSync(path.join(qwenDir, "mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf"), Buffer.alloc(30));

    const inventory = inspectLocalModels({ searchRoots: [root] });
    assert.equal(inventory.pairs.length, 1);
    assert.ok(inventory.available);
    assert.equal(inventory.available?.label, "Qwen3-VL-4B-Instruct Q4_K_M");
    assert.equal(inventory.available?.model.bytes, 120);
    assert.equal(inventory.available?.mmproj.bytes, 30);

    // An incomplete pair is listed but never selected.
    const incompleteRoot = path.join(root, "incomplete");
    const incompleteDir = path.join(incompleteRoot, "Qwen3-VL-4B-Instruct-GGUF");
    fs.mkdirSync(incompleteDir, { recursive: true });
    fs.writeFileSync(path.join(incompleteDir, "Qwen3VL-4B-Instruct-Q4_K_M.gguf"), Buffer.alloc(10));
    const incomplete = inspectLocalModels({ searchRoots: [incompleteRoot] });
    assert.equal(incomplete.pairs.length, 1);
    assert.equal(incomplete.pairs[0].model.exists, true);
    assert.equal(incomplete.pairs[0].mmproj.exists, false);
    assert.equal(incomplete.available, null);

    // Explicit paths take precedence as a pair entry.
    const explicit = inspectLocalModels({
      searchRoots: [],
      explicitModel: path.join(qwenDir, "Qwen3VL-4B-Instruct-Q4_K_M.gguf"),
      explicitMmproj: path.join(qwenDir, "mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf"),
    });
    assert.equal(explicit.pairs[0].label, "explicit local live model");
    assert.equal(explicit.available?.model.bytes, 120);

    const empty = inspectLocalModels({ searchRoots: [path.join(root, "missing")] });
    assert.equal(empty.available, null);
    assert.equal(empty.pairs.length, 0);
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
