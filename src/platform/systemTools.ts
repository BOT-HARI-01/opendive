/**
 * Real system backend for the live `system` tool: files, terminal commands,
 * gsettings, desktop windows/apps and clipboard. The core layer validates
 * paths/arguments and applies mode + confirmation gates before calling here.
 */
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { minimalChildEnv } from "../core/scrub";
import type {
  SystemBackend,
  SystemCommandResult,
  SystemDirEntry,
  SystemWindow,
} from "../core/systemTools";
import { listInstalledApps, spawnLaunch } from "./injector";
import { closeWindowScript, focusWindowScript, LIST_WINDOWS_SCRIPT } from "./windowsWindows";

const MAX_READ_BYTES = 256 * 1024;
const MAX_LIST_ENTRIES = 400;
const MAX_SEARCH_RESULTS = 100;
const MAX_SEARCH_DEPTH = 8;
const MAX_SEARCH_VISITS = 6000;
const MAX_COMMAND_BUFFER = 512 * 1024;

function resolveUserPath(input: string): string {
  const home = os.homedir();
  const trimmed = input.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return path.join(home, trimmed.slice(2));
  return path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(home, trimmed);
}

interface HelperResult {
  stdout: string;
  stderr: string;
  code: number;
}

function runHelper(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; input?: string; env?: Record<string, string | undefined> } = {},
): Promise<HelperResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      env: minimalChildEnv(process.env, opts.env),
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      settled = true;
      reject(new Error(`${bin} timed out`));
    }, Math.max(200, opts.timeoutMs ?? 6000));
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString("utf8")).slice(-MAX_COMMAND_BUFFER);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-MAX_COMMAND_BUFFER);
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? 1 });
    });
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input, "utf8");
    }
  });
}

async function helperOutput(bin: string, args: string[], timeoutMs = 6000): Promise<string> {
  const res = await runHelper(bin, args, { timeoutMs });
  if (res.code !== 0) {
    throw new Error(`${bin} exited ${res.code}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 200)}` : ""}`);
  }
  return res.stdout;
}

function firstAvailable(candidates: string[]): string | null {
  const dirs = (process.env.PATH || "").split(":").filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes("/")) {
      try {
        fs.access(bin);
        return bin;
      } catch {
        continue;
      }
    }
    for (const dir of dirs) {
      try {
        require("node:fs").accessSync(path.join(dir, bin), require("node:fs").constants.X_OK);
        return bin;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

/** Windows PowerShell pipes use the OEM code page unless told otherwise. */
export function utf8PowerShell(script: string): string {
  return `[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${script}`;
}

function windowsPowerShell(script: string): Promise<string> {
  return helperOutput("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", utf8PowerShell(script)], 10_000);
}

function parseWmctrlList(stdout: string): SystemWindow[] {
  const out: SystemWindow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // wmctrl -lx: <id> <desktop> <class> <host> <title...>
    const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s*(.*)$/i.exec(trimmed);
    if (!m) continue;
    out.push({ id: m[1], app: m[3] === "N/A" ? undefined : m[3], title: m[5] || "" });
  }
  return out;
}

function quoteGvariantValue(value: string): string {
  const v = value.trim();
  if (/^(?:true|false|-?\d+(?:\.\d+)?)$/i.test(v)) return v;
  if (/^(?:'[\s\S]*'|"[\s\S]*"|\[[\s\S]*\]|\([\s\S]*\)|@[a-z]+ )/.test(v)) return v;
  return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export function createPlatformSystemBackend(): SystemBackend {
  const gio = () => firstAvailable(["gsettings"]);
  const wmctrl = () => firstAvailable(["wmctrl"]);
  const xdotool = () => firstAvailable(["xdotool"]);

  return {
    home: os.homedir(),

    async readFile(input) {
      const file = resolveUserPath(input);
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error(`${input} is not a file`);
      if (stat.size > MAX_READ_BYTES) {
        const handle = await fs.open(file, "r");
        try {
          const buf = Buffer.alloc(MAX_READ_BYTES);
          await handle.read(buf, 0, MAX_READ_BYTES, 0);
          return `${buf.toString("utf8")}\n[truncated: first ${MAX_READ_BYTES} of ${stat.size} bytes]`;
        } finally {
          await handle.close();
        }
      }
      return fs.readFile(file, "utf8");
    },

    async writeFile(input, content, opts) {
      const file = resolveUserPath(input);
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isDirectory()) throw new Error(`${input} is a directory`);
      if (opts?.append) await fs.appendFile(file, content, { encoding: "utf8", mode: 0o600 });
      else await fs.writeFile(file, content, { encoding: "utf8", mode: 0o600 });
    },

    async listDir(input) {
      const dir = resolveUserPath(input);
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const out: SystemDirEntry[] = [];
      for (const entry of entries.slice(0, MAX_LIST_ENTRIES)) {
        const full = path.join(dir, entry.name);
        const stat = await fs.stat(full).catch(() => null);
        out.push({
          name: entry.name,
          type: entry.isDirectory() ? "dir" : stat?.isFile() ? "file" : "other",
          ...(stat?.isFile() ? { size: stat.size } : {}),
        });
      }
      out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
      return out;
    },

    async searchFiles(query, root, maxResults) {
      const wanted = query.trim().toLowerCase();
      const limit = Math.min(MAX_SEARCH_RESULTS, Math.max(1, maxResults ?? 30));
      const start = resolveUserPath(root || os.homedir());
      const results: string[] = [];
      let visits = 0;
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (results.length >= limit || depth > MAX_SEARCH_DEPTH || visits >= MAX_SEARCH_VISITS) return;
        let entries: import("node:fs").Dirent[];
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (results.length >= limit || visits >= MAX_SEARCH_VISITS) return;
          visits += 1;
          if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".cache") continue;
          const full = path.join(dir, entry.name);
          if (entry.name.toLowerCase().includes(wanted)) results.push(full);
          if (entry.isDirectory() && !entry.isSymbolicLink()) await walk(full, depth + 1);
        }
      };
      await walk(start, 0);
      return results;
    },

    async mkdir(input) {
      await fs.mkdir(resolveUserPath(input), { recursive: true });
    },

    async movePath(from, to) {
      await fs.rename(resolveUserPath(from), resolveUserPath(to));
    },

    async copyPath(from, to) {
      const src = resolveUserPath(from);
      const dest = resolveUserPath(to);
      await fs.cp(src, dest, { recursive: true, errorOnExist: true, force: false });
    },

    async deletePath(input) {
      await fs.rm(resolveUserPath(input), { recursive: true, force: false });
    },

    async runCommand(command, cwd, timeoutMs): Promise<SystemCommandResult> {
      const workdir = resolveUserPath(cwd || "~");
      const timeout = timeoutMs ?? 30_000;
      const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
      // cmd.exe does not understand Node's \" escaping, so hand it the command verbatim.
      const args = process.platform === "win32" ? ["/d", "/s", "/c", `"${command}"`] : ["-lc", command];
      return new Promise((resolve) => {
        execFile(
          shell,
          args,
          {
            cwd: workdir,
            timeout,
            maxBuffer: MAX_COMMAND_BUFFER * 2,
            encoding: "utf8",
            windowsVerbatimArguments: true,
            windowsHide: true,
            env: minimalChildEnv(process.env, { OPENDIVE_SYSTEM_TOOL: "1" }),
          },
          (err, stdout, stderr) => {
            const cleanOut = String(stdout || "").slice(-MAX_COMMAND_BUFFER);
            let cleanErr = String(stderr || "").slice(-MAX_COMMAND_BUFFER);
            let code = 0;
            if (err) {
              const rawCode = (err as NodeJS.ErrnoException & { code?: number | string }).code;
              if (typeof rawCode === "number") code = rawCode;
              else if ((err as { killed?: boolean }).killed) {
                code = 124;
                cleanErr = `${cleanErr}${cleanErr ? "\n" : ""}timed out after ${timeout} ms`.trim();
              } else {
                code = 1;
                if (!cleanErr) cleanErr = err.message;
              }
            }
            resolve({ code, stdout: cleanOut, stderr: cleanErr });
          },
        );
      });
    },

    async getSetting(schema, key) {
      const bin = gio();
      if (!bin) throw new Error("gsettings is not available on this system");
      return (await helperOutput(bin, ["get", schema, key])).trim();
    },

    async setSetting(schema, key, value) {
      const bin = gio();
      if (!bin) throw new Error("gsettings is not available on this system");
      await helperOutput(bin, ["set", schema, key, quoteGvariantValue(value)]);
    },

    async listWindows() {
      if (process.platform === "win32") return JSON.parse(await windowsPowerShell(LIST_WINDOWS_SCRIPT)) as SystemWindow[];
      const wm = wmctrl();
      if (wm) {
        const out = await helperOutput(wm, ["-lx"]);
        return parseWmctrlList(out);
      }
      const xd = xdotool();
      if (xd) {
        const ids = (await helperOutput(xd, ["search", "--onlyvisible", "--name", ""])).split(/\s+/).filter(Boolean);
        const out: SystemWindow[] = [];
        for (const id of ids.slice(0, 80)) {
          const title = (await helperOutput(xd, ["getwindowname", id]).catch(() => "")).trim();
          out.push({ id, title });
        }
        return out;
      }
      throw new Error("wmctrl/xdotool are not installed; window listing is unavailable");
    },

    async focusWindow(window) {
      if (process.platform === "win32") {
        await windowsPowerShell(focusWindowScript(window));
        return;
      }
      const wm = wmctrl();
      if (wm) {
        await helperOutput(wm, ["-i", "-a", window]);
        return;
      }
      const xd = xdotool();
      if (xd) {
        await helperOutput(xd, ["windowactivate", "--sync", window]);
        return;
      }
      throw new Error("wmctrl/xdotool are not installed; window focus is unavailable");
    },

    async closeWindow(window) {
      if (process.platform === "win32") {
        await windowsPowerShell(closeWindowScript(window));
        return;
      }
      const wm = wmctrl();
      if (wm) {
        await helperOutput(wm, ["-i", "-c", window]);
        return;
      }
      const xd = xdotool();
      if (xd) {
        await helperOutput(xd, ["windowclose", window]);
        return;
      }
      throw new Error("wmctrl/xdotool are not installed; window close is unavailable");
    },

    async listApps(query) {
      return listInstalledApps(query || "")
        .slice(0, 40)
        .map((app) => ({ name: app.name, id: app.id, ...(app.running ? { running: true } : {}) }));
    },

    async launchApp(target) {
      const res = await spawnLaunch(target);
      if (!res.ok) throw new Error(res.error || `could not launch ${target}`);
    },

    async clipboardRead() {
      if (process.platform === "darwin") return helperOutput("pbpaste", []);
      if (process.platform === "win32") {
        return helperOutput("powershell.exe", ["-NoProfile", "-Command", utf8PowerShell("Get-Clipboard -Raw")], 8000);
      }
      const wl = firstAvailable(["wl-paste"]);
      if (wl) {
        try {
          return await helperOutput(wl, ["--no-newline"]);
        } catch {
          /* fall through to X11 */
        }
      }
      const xclip = firstAvailable(["xclip"]);
      if (xclip) return helperOutput(xclip, ["-selection", "clipboard", "-o"]);
      const xsel = firstAvailable(["xsel"]);
      if (xsel) return helperOutput(xsel, ["--clipboard", "--output"]);
      throw new Error("no clipboard helper available (install wl-clipboard or xclip)");
    },

    async clipboardWrite(text) {
      if (process.platform === "darwin") {
        const res = await runHelper("pbcopy", [], { input: text });
        if (res.code !== 0) throw new Error(res.stderr.trim() || "pbcopy failed");
        return;
      }
      if (process.platform === "win32") {
        const res = await runHelper(
          "powershell.exe",
          ["-NoProfile", "-Command", utf8PowerShell("[Console]::In.ReadToEnd() | Set-Clipboard")],
          { input: text, timeoutMs: 8000 },
        );
        if (res.code !== 0) throw new Error(res.stderr.trim() || "Set-Clipboard failed");
        return;
      }
      const wl = firstAvailable(["wl-copy"]);
      if (wl) {
        const res = await runHelper(wl, [], { input: text });
        if (res.code === 0) return;
      }
      const xclip = firstAvailable(["xclip"]);
      if (xclip) {
        const res = await runHelper(xclip, ["-selection", "clipboard"], { input: text });
        if (res.code === 0) return;
      }
      const xsel = firstAvailable(["xsel"]);
      if (xsel) {
        const res = await runHelper(xsel, ["--clipboard", "--input"], { input: text });
        if (res.code === 0) return;
      }
      throw new Error("no clipboard helper available (install wl-clipboard or xclip)");
    },
  };
}
