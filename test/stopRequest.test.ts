import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { requestStop, watchStopRequests } from "../src/core/stopRequest";

test("stop requests reach the app on Windows, which has no SIGUSR1", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opendive-stop-"));
  let close = () => {};
  const stopped = new Promise<void>((resolve) => {
    close = watchStopRequests(dir, resolve, 20);
  });
  requestStop(dir, process.pid, "win32");
  await stopped;
  close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a stop request for a process that is not running is an error", () => {
  assert.throws(() => requestStop(os.tmpdir(), 2 ** 30, "win32"));
});
