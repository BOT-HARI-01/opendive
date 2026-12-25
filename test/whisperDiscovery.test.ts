import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { whisperServerCandidates } from "../src/config";

test("whisper discovery looks for whisper-server.exe on Windows only", () => {
  const win = whisperServerCandidates("data", "repo", "", "win32");
  assert.deepEqual(win, [path.join("data", "whisper-server.exe"), path.join("repo", "whisper", "whisper-server.exe")]);
  const linux = whisperServerCandidates("data", "repo", "/opt/ws", "linux");
  assert.deepEqual(linux, ["/opt/ws", path.join("data", "whisper-server"), path.join("repo", "whisper", "whisper-server")]);
});
