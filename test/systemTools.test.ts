import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessSystemRisk,
  describeSystemCall,
  executeSystemCall,
  parseSystemCall,
  systemResultNotice,
  type SystemBackend,
  type SystemCall,
  type SystemCommandResult,
  type SystemDirEntry,
  type SystemWindow,
} from "../src/core/systemTools";

class FakeBackend implements SystemBackend {
  readonly home = "/home/tester";
  calls: string[] = [];
  clipboard = "clip";
  failRead = false;

  async readFile(p: string): Promise<string> {
    this.calls.push(`read ${p}`);
    if (this.failRead) throw new Error("nope");
    return "content";
  }
  async writeFile(p: string, content: string, opts?: { append?: boolean }): Promise<void> {
    this.calls.push(`${opts?.append ? "append" : "write"} ${p} ${content.length}`);
  }
  async listDir(_p: string): Promise<SystemDirEntry[]> {
    this.calls.push("list");
    return [{ name: "a.txt", type: "file", size: 1 }];
  }
  async searchFiles(): Promise<string[]> {
    this.calls.push("search");
    return ["/home/tester/a.txt"];
  }
  async mkdir(p: string): Promise<void> {
    this.calls.push(`mkdir ${p}`);
  }
  async movePath(from: string, to: string): Promise<void> {
    this.calls.push(`move ${from} ${to}`);
  }
  async copyPath(from: string, to: string): Promise<void> {
    this.calls.push(`copy ${from} ${to}`);
  }
  async deletePath(p: string): Promise<void> {
    this.calls.push(`delete ${p}`);
  }
  async runCommand(command: string): Promise<SystemCommandResult> {
    this.calls.push(`run ${command}`);
    return { code: 0, stdout: "ok", stderr: "" };
  }
  async getSetting(schema: string, key: string): Promise<string> {
    this.calls.push(`get ${schema} ${key}`);
    return "value";
  }
  async setSetting(schema: string, key: string, value: string): Promise<void> {
    this.calls.push(`set ${schema} ${key} ${value}`);
  }
  async listWindows(): Promise<SystemWindow[]> {
    this.calls.push("windows");
    return [{ id: "1", title: "Terminal" }];
  }
  async focusWindow(w: string): Promise<void> {
    this.calls.push(`focus ${w}`);
  }
  async closeWindow(w: string): Promise<void> {
    this.calls.push(`close ${w}`);
  }
  async listApps(): Promise<Array<{ name: string; id: string; running?: boolean }>> {
    this.calls.push("apps");
    return [{ name: "Brave", id: "brave.desktop", running: false }];
  }
  async launchApp(target: string): Promise<void> {
    this.calls.push(`launch ${target}`);
  }
  async clipboardRead(): Promise<string> {
    this.calls.push("clipboard read");
    return this.clipboard;
  }
  async clipboardWrite(text: string): Promise<void> {
    this.calls.push("clipboard write");
    this.clipboard = text;
  }
}

test("system tools: parse validation and normalization", () => {
  const home = "/home/tester";
  const read = parseSystemCall({ op: "read_file", path: "  notes.txt  " }, { home });
  assert.ok(read.ok);
  assert.deepEqual(read.call, { op: "read_file", path: "notes.txt" });

  assert.equal(parseSystemCall({ op: "bogus" }, { home }).ok, false);
  assert.equal(parseSystemCall({ op: "read_file" }, { home }).ok, false);
  assert.equal(parseSystemCall({ op: "read_file", path: "a\0b" }, { home }).ok, false);
  assert.match(parseSystemCall({ op: "delete_path", path: "/" }, { home }).error || "", /protected/);
  assert.match(parseSystemCall({ op: "delete_path", path: "/home/tester" }, { home }).error || "", /protected/);
  assert.match(parseSystemCall({ op: "move_path", from: "/home/tester", to: "/tmp/x" }, { home }).error || "", /protected/);
  assert.equal(parseSystemCall({ op: "delete_path", path: "/home/tester/file.txt" }, { home }).ok, true);

  const write = parseSystemCall({ op: "write_file", path: "x.txt", content: "  hi\n", append: true }, { home });
  const writeCall = write.call;
  assert.ok(write.ok && writeCall && writeCall.op === "write_file");
  assert.equal(writeCall.content, "  hi\n");
  assert.equal(writeCall.append, true);
  assert.equal(parseSystemCall({ op: "write_file", path: "x.txt" }, { home }).ok, false);
  assert.equal(parseSystemCall({ op: "write_file", path: "x.txt", content: "a\0b" }, { home }).ok, false);

  assert.equal(parseSystemCall({ op: "move_path", from: "a", to: "a" }, { home }).ok, false);
  const search = parseSystemCall({ op: "search_files", query: "foo", maxResults: 500 }, { home });
  const searchCall = search.call;
  assert.ok(search.ok && searchCall && searchCall.op === "search_files");
  assert.equal(searchCall.maxResults, 100);

  const cmd = parseSystemCall({ op: "run_command", command: "echo hi", timeoutMs: 999_999 }, { home });
  const cmdCall = cmd.call;
  assert.ok(cmd.ok && cmdCall && cmdCall.op === "run_command");
  assert.equal(cmdCall.timeoutMs, 120_000);

  assert.equal(parseSystemCall({ op: "set_setting", schema: "org.gnome.desktop", key: "theme", value: "a\nb" }, { home }).ok, false);
  assert.equal(parseSystemCall({ op: "set_setting", schema: "org.gnome.desktop", key: "bad key", value: "x" }, { home }).ok, false);
  assert.equal(parseSystemCall({ op: "get_setting", schema: "s", key: "k" }, { home }).ok, true);
});

test("system tools: workflow parsing validates steps and rejects nesting", () => {
  const parsed = parseSystemCall(
    {
      op: "workflow_run",
      description: "open notes",
      steps: [
        { op: "read_file", path: "a.txt" },
        { act: ['click 100 200', 'type "hello"'] },
      ],
    },
    { home: "/home/tester" },
  );
  assert.ok(parsed.ok && parsed.call && parsed.call.op === "workflow_run");
  assert.equal(parsed.call.steps.length, 2);
  assert.equal(parsed.call.steps[1].kind, "act");

  assert.equal(parseSystemCall({ op: "workflow_run", steps: [] }, {}).ok, false);
  assert.equal(parseSystemCall({ op: "workflow_run", steps: [{ act: [] }] }, {}).ok, false);
  assert.equal(parseSystemCall({ op: "workflow_run", steps: [{ act: ["not a command"] }] }, {}).ok, false);
  assert.equal(
    parseSystemCall({ op: "workflow_run", steps: [{ op: "workflow_run", steps: [{ op: "list_windows" }] }] }, {}).ok,
    false,
  );
  assert.equal(
    parseSystemCall({ op: "workflow_run", steps: Array.from({ length: 21 }, () => ({ op: "list_windows" })) }, {}).ok,
    false,
  );
});

test("system tools: risk classification and descriptions", () => {
  const read = assessSystemRisk({ op: "read_file", path: "a.txt" });
  assert.equal(read.level, "read");
  assert.equal(read.confirm, false);

  const write = assessSystemRisk({ op: "write_file", path: "a.txt", content: "hi" });
  assert.equal(write.level, "mutate");
  assert.equal(write.confirm, true);
  assert.match(write.question, /Approve system action/);

  assert.equal(assessSystemRisk({ op: "mkdir", path: "dir" }).confirm, false);
  assert.equal(assessSystemRisk({ op: "focus_window", window: "Terminal" }).confirm, false);
  assert.equal(assessSystemRisk({ op: "launch_app", target: "brave" }).confirm, false);
  assert.equal(assessSystemRisk({ op: "clipboard_write", text: "x" }).confirm, false);

  const del = assessSystemRisk({ op: "delete_path", path: "x.txt" });
  assert.equal(del.level, "dangerous");
  assert.equal(del.confirm, true);
  assert.match(del.question, /permanently deleting/);

  assert.equal(assessSystemRisk({ op: "run_command", command: "ls" }).level, "mutate");
  const dangerous = assessSystemRisk({ op: "run_command", command: "sudo rm -rf /tmp/x" });
  assert.equal(dangerous.level, "dangerous");
  assert.equal(dangerous.confirm, true);

  const workflow: SystemCall = {
    op: "workflow_run",
    steps: [
      { kind: "call", call: { op: "read_file", path: "a" } },
      { kind: "call", call: { op: "write_file", path: "b", content: "x" } },
    ],
  };
  const workflowRisk = assessSystemRisk(workflow);
  assert.equal(workflowRisk.level, "mutate");
  assert.equal(workflowRisk.confirm, true);

  const actWorkflow: SystemCall = {
    op: "workflow_run",
    steps: [{ kind: "act", lines: ["click 1 2"] }],
  };
  assert.equal(assessSystemRisk(actWorkflow).confirm, true);

  assert.equal(describeSystemCall({ op: "clipboard_read" }), "read clipboard");
  assert.equal(describeSystemCall({ op: "list_windows" }), "list open windows");
  assert.equal(describeSystemCall({ op: "set_setting", schema: "s", key: "k", value: "v" }), 'set s k to "v"');
  assert.match(describeSystemCall({ op: "run_command", command: "echo hi" }), /run command "echo hi"/);
  assert.equal(describeSystemCall({ op: "workflow_run", steps: actWorkflow.steps }), "run workflow (1 steps)");
});

test("system tools: dry-run and guide gate everything before execution", async () => {
  for (const mode of ["dry-run", "guide"] as const) {
    const backend = new FakeBackend();
    let asked = 0;
    const res = await executeSystemCall(
      { op: "read_file", path: "a.txt" },
      {
        mode,
        backend,
        requestConfirmation: async () => {
          asked += 1;
          return true;
        },
      },
    );
    assert.equal(res.ok, false);
    assert.equal(res.gated, true);
    assert.equal(res.dryRun, true);
    assert.equal(backend.calls.length, 0);
    assert.equal(asked, 0);
  }
});

test("system tools: background blocks act steps but runs files after confirmation", async () => {
  const backend = new FakeBackend();
  let questions: string[] = [];
  const writeRes = await executeSystemCall(
    { op: "write_file", path: "notes.txt", content: "hello" },
    {
      mode: "background",
      backend,
      requestConfirmation: async (q) => {
        questions.push(q);
        return true;
      },
    },
  );
  assert.equal(writeRes.ok, true);
  assert.equal(backend.calls[0], "write notes.txt 5");
  assert.equal(questions.length, 1);

  const backend2 = new FakeBackend();
  const blocked = await executeSystemCall(
    { op: "workflow_run", steps: [{ op: "list_windows" }, { act: ["click 10 10"] }] },
    { mode: "background", backend: backend2, confirmActions: false },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.gated, true);
  assert.equal(backend2.calls.length, 0);

  const backend3 = new FakeBackend();
  const readRes = await executeSystemCall({ op: "read_file", path: "a.txt" }, { mode: "background", backend: backend3 });
  assert.equal(readRes.ok, true);
  assert.equal(readRes.output, "content");
});

test("system tools: confirmation denial, abort, and error paths never execute", async () => {
  const backend = new FakeBackend();
  const denied = await executeSystemCall(
    { op: "delete_path", path: "/home/tester/old.txt" },
    { mode: "drive", backend, requestConfirmation: async () => false },
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.denied, true);
  assert.equal(backend.calls.length, 0);
  assert.match(systemResultNotice(denied), /Not approved/);

  const unavailable = await executeSystemCall(
    { op: "write_file", path: "x.txt", content: "y" },
    { mode: "drive", backend },
  );
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.error || "", /confirmation unavailable/);
  assert.equal(backend.calls.length, 0);

  const controller = new AbortController();
  controller.abort();
  const aborted = await executeSystemCall(
    { op: "read_file", path: "x.txt" },
    { mode: "drive", backend, signal: controller.signal },
  );
  assert.equal(aborted.ok, false);
  assert.match(aborted.error || "", /aborted/);
  assert.equal(backend.calls.length, 0);

  const failing = new FakeBackend();
  failing.failRead = true;
  const failed = await executeSystemCall({ op: "read_file", path: "x.txt" }, { mode: "drive", backend: failing });
  assert.equal(failed.ok, false);
  assert.match(failed.output, /Failed read x.txt: nope/);
  assert.match(systemResultNotice(failed), /System failed/);
});

test("system tools: workflow execution runs calls and act steps in order", async () => {
  const backend = new FakeBackend();
  const actCalls: string[][] = [];
  const questions: string[] = [];
  const res = await executeSystemCall(
    {
      op: "workflow_run",
      description: "type in terminal",
      steps: [
        { op: "clipboard_write", text: "hello" },
        { act: ['press ctrl+v', "press Return"] },
        { op: "clipboard_read" },
      ],
    },
    {
      mode: "drive",
      backend,
      requestConfirmation: async (q) => {
        questions.push(q);
        return true;
      },
      act: async (lines) => {
        actCalls.push(lines);
        return "press ctrl+v: ok\npress Return: ok";
      },
    },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(backend.calls, ["clipboard write", "clipboard read"]);
  assert.deepEqual(actCalls, [['press ctrl+v', "press Return"]]);
  assert.equal(questions.length, 1);
  assert.match(questions[0], /workflow step 2/);
  assert.match(res.output, /step 1:/);
  assert.match(res.output, /step 2 act:/);
  assert.match(res.output, /step 3:/);
  assert.match(systemResultNotice(res), /^System: /);

  // A failing act callback stops the workflow.
  const backend2 = new FakeBackend();
  const failedAct = await executeSystemCall(
    { op: "workflow_run", steps: [{ act: ["click 1 2"] }, { op: "list_windows" }] },
    {
      mode: "drive",
      backend: backend2,
      confirmActions: false,
      act: async () => "click 1 2: failed stale target",
    },
  );
  assert.equal(failedAct.ok, false);
  assert.equal(backend2.calls.length, 0);

  const missingAct = await executeSystemCall(
    { op: "workflow_run", steps: [{ act: ["click 1 2"] }] },
    { mode: "drive", backend: backend2, confirmActions: false },
  );
  assert.equal(missingAct.ok, false);
  assert.match(missingAct.error || "", /act unavailable/);
});
