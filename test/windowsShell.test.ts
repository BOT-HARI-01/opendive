import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlatformSystemBackend } from "../src/platform/systemTools";

const skip = process.platform !== "win32" && "Windows cmd.exe quoting";

test("run_command passes quoted arguments to cmd.exe unchanged", { skip }, async () => {
  const backend = createPlatformSystemBackend();
  const res = await backend.runCommand(`node -e "console.log('a b', 1)" && echo "c d"`);
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.stdout.trim().split(/\r?\n/), ["a b 1", '"c d"']);
});
