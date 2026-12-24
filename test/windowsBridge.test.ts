import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { findRepoRoot } from "../src/config";
import { MODIFIER_KEYSYMS, SPECIAL_KEYSYMS } from "../src/platform/keys";

const script = path.join(findRepoRoot(), "native", "windows", "opendive-input.ps1");
const skip = process.platform !== "win32" && "needs Windows PowerShell";

/** Load the bridge functions (empty stdin, so no input is ever sent) and run a snippet. */
function runBridge(snippet: string): string {
  const command = `. '${script.replace(/'/g, "''")}' -Stream; ${snippet}`;
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
}

test("Windows bridge accepts every key name the key parser accepts", { skip }, () => {
  const names = [...Object.keys(SPECIAL_KEYSYMS), ...Object.keys(MODIFIER_KEYSYMS), "`", "\\"];
  const list = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(",");
  const unsupported = runBridge(`foreach ($n in @(${list})) { try { [void](Key-Vk $n) } catch { $n } }`);
  assert.equal(unsupported, "");
});
