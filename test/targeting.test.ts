import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { parseLiveLine } from "../src/core/liveCommands";
import {
  atspiHitsToGrid,
  atspiRectToGrid,
  buildChromeRelaunchArgs,
  checkPointerTargetsStale,
  decideActionReview,
  decideCoordinateClickReview,
  detectChromeProcesses,
  evaluateChromeAccessibility,
  isChromeProcessName,
  isRawCoordinateClick,
  parseAtspiApps,
  parseAtspiHits,
  parseAtspiMatch,
  planChromeAccessibilityRelaunch,
  resolveScreenGeometry,
  shouldUseX11ActiveWindow,
  type AtspiHit,
} from "../src/core/targeting";
import { matchOcrWords, ocrTokens, ocrWordsToGrid, parseTesseractTsv } from "../src/core/ocr";
import type { ActionRecord } from "../src/types";

test("targeting: AT-SPI hit parsing and grid tokens", () => {
  const raw = JSON.stringify([
    { name: "Open", role: "push button", score: 20, x: 960, y: 540, width: 192, height: 108, window: "x11:1:2", control: "/org/a11y/atspi/accessible/7" },
    { name: "Bad", role: "link", score: 0, x: "no", y: 0, width: 10, height: 10 },
  ]);
  const hits = parseAtspiHits(raw);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].window, "x11:1:2");
  assert.equal(hits[0].control, "/org/a11y/atspi/accessible/7");
  // Older helper output without tokens is still accepted.
  const legacy = parseAtspiHits(JSON.stringify([{ name: "Legacy", role: "link", score: 0, x: 0, y: 0, width: 50, height: 20 }]));
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].window, "");
  assert.deepEqual(parseAtspiHits('{"ok":false}'), []);
  assert.deepEqual(parseAtspiHits("not json"), []);

  const grid = atspiHitsToGrid(hits, { width: 1920, height: 1080, offsetX: 0, offsetY: 0 });
  assert.equal(grid.length, 1);
  assert.equal(grid[0].n, 1);
  assert.equal(grid[0].window, "x11:1:2");
  assert.equal(grid[0].control, "/org/a11y/atspi/accessible/7");
  assert.deepEqual(grid[0].box, [500, 500, 600, 600]);
  assert.equal(grid[0].click_x, 550);
  assert.equal(grid[0].click_y, 550);

  const off = atspiRectToGrid({ x: 960, y: 540, width: 192, height: 108 }, { width: 1920, height: 1080, offsetX: 100, offsetY: 20 });
  assert.ok(off);
  assert.equal(off.click_x, 498);
  assert.equal(off.click_y, 531);
});

test("targeting: parse --matches and --apps responses", () => {
  const ok = parseAtspiMatch(JSON.stringify({ ok: true, x: 10, y: 20, width: 80, height: 30 }));
  assert.deepEqual(ok, { ok: true, x: 10, y: 20, width: 80, height: 30 });
  const missing = parseAtspiMatch(JSON.stringify({ ok: false, error: "active window changed" }));
  assert.equal(missing.ok, false);
  assert.match(missing.error || "", /active window changed/);
  assert.equal(parseAtspiMatch(JSON.stringify({ ok: true, x: 1, y: 2, width: 0, height: 3 })).ok, false);
  assert.equal(parseAtspiMatch("garbage").ok, false);
  const apps = parseAtspiApps(JSON.stringify([{ name: "Google Chrome", pid: 42, windows: 2, children: 5, active: true, token: "t" }]));
  assert.equal(apps.length, 1);
  assert.equal(apps[0].pid, 42);
  assert.equal(apps[0].windows, 2);
  assert.equal(apps[0].active, true);
});

test("targeting: click @ token syntax from find/show_numbers", () => {
  const plain = parseLiveLine('click @"Send"');
  assert.ok(plain && plain.kind === "action");
  assert.deepEqual(plain.action, { type: "click", target: "Send" });
  const pinned = parseLiveLine('click @"Send" window=x11:42:7 control=/org/a11y/atspi/accessible/9');
  assert.ok(pinned && pinned.kind === "action");
  assert.deepEqual(pinned.action, {
    type: "click",
    target: "Send",
    window: "x11:42:7",
    control: "/org/a11y/atspi/accessible/9",
  });
  const reversed = parseLiveLine('double @"Save file" control="/org/a11y/atspi/accessible/3" window=atspi:9:/org/a11y/atspi/accessible/1');
  assert.ok(reversed && reversed.kind === "action");
  assert.equal(reversed.action.type, "double_click");
  assert.equal(reversed.action.target, "Save file");
  assert.equal(reversed.action.control, "/org/a11y/atspi/accessible/3");
  assert.equal(reversed.action.window, "atspi:9:/org/a11y/atspi/accessible/1");
});

test("targeting: unlabelled coordinate click review heuristic stays usable", () => {
  const before: ActionRecord[] = [];
  const rawClick = { type: "click" as const, x: 500, y: 500 };
  assert.equal(isRawCoordinateClick(rawClick), true);
  assert.equal(isRawCoordinateClick({ type: "click", target: "Send" }), false);
  assert.equal(isRawCoordinateClick({ type: "click", x: 10, y: 10, window: "w", control: "c" }), false);

  // Near an accessible control in a benign task: no review.
  const near = decideCoordinateClickReview(rawClick, "open the page", before, [{ box: [460, 460, 540, 540] }]);
  assert.equal(near.review, false);
  // Far from any accessible control while AT-SPI exposes controls: review.
  const far = decideCoordinateClickReview(rawClick, "open the page", before, [{ box: [0, 0, 100, 100] }]);
  assert.equal(far.review, true);
  assert.equal(far.reason, "no-accessible-control");
  assert.match(far.question, /click at \(500, 500\)/);
  assert.match(far.question, /no accessible control/i);
  // No accessible controls at all (canvas app / no AT-SPI): benign click stays frictionless.
  assert.equal(decideCoordinateClickReview(rawClick, "open the page", before, []).review, false);
  // Risky task context still asks even without accessible info.
  const risky = decideCoordinateClickReview(rawClick, "delete the draft", before, []);
  assert.equal(risky.review, true);
  assert.equal(risky.reason, "risky");
  // Labelled/token clicks are verified elsewhere, never reviewed here.
  assert.equal(
    decideCoordinateClickReview({ type: "click", target: "Delete", x: 500, y: 500 }, "delete the draft", before, []).review,
    false,
  );
});

test("targeting: stale ROI guard uses the target patch", () => {
  const w = 160;
  const h = 90;
  const base = new Uint8Array(w * h).fill(60);
  const ref = { data: base, width: w, height: h };
  const cursor = new Uint8Array(base);
  for (let y = 2; y < 5; y += 1) for (let x = 4; x < 7; x += 1) cursor[y * w + x] = 230;
  assert.equal(checkPointerTargetsStale(ref, { data: cursor, width: w, height: h }, [{ x: 32, y: 64 }]).stale, false);
  const replaced = new Uint8Array(base);
  for (let y = 0; y < 10; y += 1) for (let x = 2; x < 12; x += 1) replaced[y * w + x] = 220;
  const stale = checkPointerTargetsStale(ref, { data: replaced, width: w, height: h }, [{ x: 500, y: 500 }, { x: 32, y: 64 }]);
  assert.equal(stale.stale, true);
  assert.equal(stale.nx, 32);
  assert.equal(stale.ny, 64);
  // Mismatched thumbnail sizes are not compared rather than falsely rejecting.
  assert.equal(checkPointerTargetsStale(ref, { data: replaced, width: 80, height: 45 }, [{ x: 32, y: 64 }]).stale, false);
});

test("targeting: Chrome accessibility detection", () => {
  const closed = evaluateChromeAccessibility(false, [], 10);
  assert.equal(closed.running, false);
  assert.equal(closed.exposed, true);
  assert.equal(closed.warning, "");
  // A window node with zero accessible children is not exposed.
  const emptyWindow = evaluateChromeAccessibility(true, [{ name: "Google Chrome", windows: 1, children: 0 }], 10);
  assert.equal(emptyWindow.exposed, false);
  assert.match(emptyWindow.warning, /--force-renderer-accessibility/);
  const exposed = evaluateChromeAccessibility(true, [{ name: "Google Chrome", windows: 1, children: 4 }], 10);
  assert.equal(exposed.exposed, true);
  assert.equal(exposed.warning, "");
  const missing = evaluateChromeAccessibility(true, [{ name: "Firefox", windows: 2, children: 3 }], 10);
  assert.equal(missing.running, true);
  assert.equal(missing.exposed, false);
  assert.match(missing.warning, /--force-renderer-accessibility/);
  assert.match(missing.warning, /chrome:\/\/accessibility/);
  const noWindows = evaluateChromeAccessibility(true, [{ name: "Chromium", windows: 0, children: 0 }], 10);
  assert.equal(noWindows.exposed, false);
  // Missing/broken helper is reported distinctly instead of blaming Chrome.
  const helperMissing = evaluateChromeAccessibility(true, [], 10, false);
  assert.equal(helperMissing.running, true);
  assert.equal(helperMissing.exposed, false);
  assert.match(helperMissing.warning, /helper/i);
  assert.doesNotMatch(helperMissing.warning, /force-renderer-accessibility/);
  assert.equal(isChromeProcessName("google-chrome-stable"), true);
  assert.equal(isChromeProcessName("/opt/google/chrome/chrome"), true);
  assert.equal(isChromeProcessName("chromium-browser"), true);
  assert.equal(isChromeProcessName("chrome_crashpad_handler"), false);
  assert.equal(isChromeProcessName("electron"), false);
});

test("targeting: Chrome process detection, relaunch args and decision", () => {
  const processes = detectChromeProcesses([
    {
      pid: 500,
      exe: "/opt/google/chrome/chrome",
      argv: ["/opt/google/chrome/chrome", "--user-data-dir=/home/u/.config/google-chrome", "--profile-directory=Default"],
    },
    { pid: 501, exe: "/opt/google/chrome/chrome", argv: ["/opt/google/chrome/chrome", "--type=renderer"] },
    { pid: 502, exe: "/opt/google/chrome/chrome", argv: ["/opt/google/chrome/chrome", "--type=crashpad-handler"] },
    // comm/cmdline fallback when /proc/<pid>/exe is unreadable
    { pid: 503, argv: ["/usr/bin/google-chrome-stable", "--user-data-dir=/tmp/chrome", "--profile-directory=Work", "--force-renderer-accessibility"] },
    { pid: 504, exe: "/usr/lib/chromium-browser/chromium-browser", argv: "chromium-browser --type=gpu-process" },
    { pid: 505, exe: "/usr/bin/firefox", argv: ["firefox"] },
  ]);
  assert.equal(processes.length, 2);
  assert.deepEqual(
    processes.map((p) => p.pid),
    [500, 503],
  );
  assert.equal(processes[0].forceRendererAccessibility, false);
  assert.deepEqual(processes[0].userDataDirArgs, ["--user-data-dir=/home/u/.config/google-chrome"]);
  assert.equal(processes[1].forceRendererAccessibility, true);
  assert.deepEqual(processes[1].profileArgs, ["--profile-directory=Work"]);

  assert.deepEqual(
    buildChromeRelaunchArgs([
      "/usr/bin/google-chrome",
      "--user-data-dir=/tmp/chrome",
      "--profile-directory=Work",
      "--no-first-run",
    ]),
    ["--user-data-dir=/tmp/chrome", "--profile-directory=Work", "--force-renderer-accessibility", "--restore-last-session"],
  );
  // Existing accessibility and restore flags are not duplicated.
  assert.deepEqual(
    buildChromeRelaunchArgs(["--force-renderer-accessibility", "--restore-last-session", "--user-data-dir=/tmp/c"]),
    ["--user-data-dir=/tmp/c", "--force-renderer-accessibility", "--restore-last-session"],
  );
  assert.deepEqual(buildChromeRelaunchArgs([]), ["--force-renderer-accessibility", "--restore-last-session"]);

  assert.deepEqual(planChromeAccessibilityRelaunch([], false), {
    needed: false,
    reason: "not-running",
    message: "Chrome is not running.",
  });
  assert.deepEqual(planChromeAccessibilityRelaunch(processes, true), {
    needed: false,
    reason: "already-exposed",
    message: "Chrome already exposes accessibility.",
  });
  const plan = planChromeAccessibilityRelaunch(processes, false);
  assert.equal(plan.needed, true);
  if (plan.needed) {
    assert.equal(plan.pid, 500);
    assert.equal(plan.binary, "/opt/google/chrome/chrome");
    assert.deepEqual(plan.args, [
      "--user-data-dir=/home/u/.config/google-chrome",
      "--profile-directory=Default",
      "--force-renderer-accessibility",
      "--restore-last-session",
    ]);
  }

  // A force flag that has not produced AT-SPI controls yet uses its own warning.
  const flagPending = evaluateChromeAccessibility(true, [], 10, true, true);
  assert.equal(flagPending.forceRendererAccessibility, true);
  assert.match(flagPending.warning, /Enable Chrome accessibility in Settings/);
  assert.doesNotMatch(flagPending.warning, /will not restart/);
});


test("ocr: parse tesseract TSV, match query, convert to grid", () => {
  const tsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "5\t1\t1\t1\t1\t1\t192\t108\t144\t54\t91\tSave",
    "5\t1\t1\t1\t1\t2\t350\t108\t100\t54\t88\tchanges",
    "5\t1\t1\t1\t2\t1\t192\t200\t80\t30\t12\tnoise",
    "5\t1\t1\t1\t2\t2\t300\t200\t80\t30\t70\tCancel",
  ].join("\n");
  const words = parseTesseractTsv(tsv);
  assert.equal(words.length, 3);
  assert.equal(words[0].text, "Save");
  assert.equal(words[0].conf, 91);
  const matched = matchOcrWords(words, "save");
  assert.equal(matched.length, 1);
  assert.equal(matched[0].text, "Save");
  const grid = ocrWordsToGrid(matched, { width: 1920, height: 1080, offsetX: 0, offsetY: 0 });
  assert.equal(grid.length, 1);
  assert.equal(grid[0].source, "ocr");
  assert.deepEqual(grid[0].box, [100, 100, 175, 150]);
  assert.equal(grid[0].click_x, 138);
  assert.equal(grid[0].click_y, 125);
  assert.deepEqual(matchOcrWords(words, ""), []);

  // Multi-word query groups TSV words into a combined line box.
  const phrase = matchOcrWords(words, "Save changes");
  assert.equal(phrase.length, 1);
  assert.equal(phrase[0].text, "Save changes");
  assert.equal(phrase[0].x, 192);
  assert.equal(phrase[0].y, 108);
  assert.equal(phrase[0].width, 258);
  assert.equal(phrase[0].height, 54);

  // Unicode-aware tokenization and diacritic/case-insensitive matching.
  const unicodeTsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "5\t1\t1\t1\t1\t1\t10\t10\t80\t20\t90\tCafé",
    "5\t1\t1\t1\t1\t2\t100\t10\t80\t20\t90\t保存",
  ].join("\n");
  const unicodeWords = parseTesseractTsv(unicodeTsv);
  assert.equal(unicodeWords.length, 2);
  assert.deepEqual(ocrTokens("  Café,  保存!  "), ["cafe", "保存"]);
  const accented = matchOcrWords(unicodeWords, "CAFE");
  assert.equal(accented.length, 1);
  assert.equal(accented[0].text, "Café");
  const cjk = matchOcrWords(unicodeWords, "保存");
  assert.equal(cjk.length, 1);
  assert.equal(cjk[0].text, "保存");
});

test("targeting: geometry keeps zero portal offsets and scoping preference", () => {
  const geom = resolveScreenGeometry(
    { x: 1920, y: 0, width: 1920, height: 1080 },
    { positionX: 0, positionY: 0, width: 1280, height: 800 },
  );
  assert.deepEqual(geom, { width: 1280, height: 800, offsetX: 0, offsetY: 0 });
  const fallback = resolveScreenGeometry({ x: 1920, y: 40, width: 1920, height: 1080 }, null);
  assert.deepEqual(fallback, { width: 1920, height: 1080, offsetX: 1920, offsetY: 40 });
  // X11 active-window path only on real X11.
  assert.equal(shouldUseX11ActiveWindow({ DISPLAY: ":0", XDG_SESSION_TYPE: "x11" }), true);
  assert.equal(shouldUseX11ActiveWindow({ DISPLAY: ":0" }), true);
  assert.equal(shouldUseX11ActiveWindow({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "x11" }), false);
  assert.equal(shouldUseX11ActiveWindow({ DISPLAY: ":0", XDG_SESSION_TYPE: "wayland" }), false);
  assert.equal(shouldUseX11ActiveWindow({ DISPLAY: ":0", OPENDIVE_ATSPI_NO_X11: "1" }), false);
  assert.equal(shouldUseX11ActiveWindow({ XDG_SESSION_TYPE: "x11" }), false);
});

test("targeting: sibling window tokens survive grid conversion and action review", () => {
  const hits = parseAtspiHits(
    JSON.stringify([
      { name: "Open", role: "push button", score: 10, x: 10, y: 20, width: 80, height: 30, window: "atspi:111:/win/1", control: "c1" },
      { name: "Save", role: "push button", score: 10, x: 120, y: 180, width: 80, height: 30, window: "atspi:111:/win/3", control: "c3" },
    ]),
  );
  const grid = atspiHitsToGrid(hits, { width: 1000, height: 1000, offsetX: 0, offsetY: 0 });
  assert.equal(grid.length, 2);
  assert.equal(grid[0].window, "atspi:111:/win/1");
  assert.equal(grid[1].window, "atspi:111:/win/3");
  assert.notEqual(grid[0].window, grid[1].window);
  const match = parseAtspiMatch(JSON.stringify({ ok: true, x: 1, y: 2, width: 3, height: 4, window: "atspi:111:/win/3", control: "c3", name: "Save" }));
  assert.equal(match.window, "atspi:111:/win/3");
  assert.equal(match.control, "c3");

  const raw = { type: "click" as const, x: 900, y: 900 };
  const before: ActionRecord[] = [];
  const far = decideActionReview(raw, "open the page", before, [{ box: [0, 0, 100, 100] }]);
  assert.equal(far.review, true);
  assert.equal(far.reason, "no-accessible-control");
  const near = decideActionReview(raw, "open the page", before, [{ box: [850, 850, 950, 950] }]);
  assert.equal(near.review, false);
  const risky = decideActionReview(raw, "delete the draft", before, []);
  assert.equal(risky.review, true);
  assert.equal(risky.reason, "risky");
  assert.equal(decideActionReview({ type: "click", target: "Save", x: 1, y: 1 }, "delete the draft", before, []).review, false);
});

function writeMockGi(root: string): void {
  fs.mkdirSync(path.join(root, "gi", "repository"), { recursive: true });
  fs.writeFileSync(path.join(root, "gi", "__init__.py"), "def require_version(name, version):\n    return None\n");
  fs.writeFileSync(path.join(root, "gi", "repository", "__init__.py"), "from . import Atspi\n");
  fs.writeFileSync(
    path.join(root, "gi", "repository", "Atspi.py"),
    `import os

class CoordType:
    SCREEN = 0

class StateType:
    SHOWING = 0
    VISIBLE = 1
    ENABLED = 2
    ACTIVE = 3

class StateSet:
    def __init__(self, names):
        self.names = set(names)
    def contains(self, state):
        return state in self.names

class Ext:
    def __init__(self, x, y, w, h):
        self.x = x
        self.y = y
        self.width = w
        self.height = h

class Node:
    def __init__(self, name, role, path, states=None, children=None, ext=(0, 0, 10, 10), pid=0):
        self._name = name
        self._role = role
        self._path = path
        self._states = states if states is not None else StateSet([0, 1, 2])
        self._children = children or []
        self._ext = ext
        self._pid = pid
    def get_name(self):
        return self._name
    def get_role_name(self):
        return self._role
    def get_child_count(self):
        return len(self._children)
    def get_child_at_index(self, i):
        if 0 <= i < len(self._children):
            return self._children[i]
        return None
    def get_state_set(self):
        return self._states
    def get_extents(self, coord):
        return Ext(*self._ext)
    def get_process_id(self):
        return self._pid
    @property
    def path(self):
        return self._path

def get_desktop(index):
    active = os.environ.get("FAKE_ACTIVE", "1")
    sibling = os.environ.get("FAKE_SIBLING", "") == "1"
    open_btn = Node("Open", "push button", "/fake/win1/open", StateSet([0, 1, 2]), ext=(10, 20, 80, 30), pid=111)
    secret = Node("Password field", "entry", "/fake/win1/secret", StateSet([0, 1, 2]), ext=(10, 60, 80, 30), pid=111)
    hidden = Node("Hidden", "push button", "/fake/win1/hidden", StateSet([0, 1]), ext=(10, 100, 80, 30), pid=111)
    huge = Node("Huge", "push button", "/fake/win1/huge", StateSet([0, 1, 2]), ext=(0, 0, 4000, 20), pid=111)
    frame1_states = StateSet([0, 1, 2, 3] if active == "1" else [0, 1, 2])
    frame1_children = [] if sibling else [open_btn, secret, hidden, huge]
    frame1 = Node("App One", "frame", "/org/a11y/atspi/accessible/1", frame1_states, frame1_children, (0, 0, 800, 600), 111)
    app1_children = [frame1]
    if sibling:
        save_btn = Node("Save changes", "push button", "/fake/win3/save", StateSet([0, 1, 2]), ext=(120, 180, 140, 34), pid=111)
        frame3 = Node("Dialog", "dialog", "/org/a11y/atspi/accessible/3", StateSet([0, 1, 2]), [save_btn], (100, 140, 400, 300), 111)
        app1_children = [frame1, frame3]
    app1 = Node("App One", "application", "/org/a11y/atspi/accessible/root1", StateSet([]), app1_children, (0, 0, 1, 1), 111)
    close_btn = Node("Close", "push button", "/fake/win2/close", StateSet([0, 1, 2]), ext=(300, 40, 60, 30), pid=222)
    frame2_states = StateSet([0, 1, 2, 3] if active == "2" else [0, 1, 2])
    frame2 = Node("App Two", "frame", "/org/a11y/atspi/accessible/2", frame2_states, [close_btn], (200, 20, 500, 400), 222)
    app2 = Node("App Two", "application", "/org/a11y/atspi/accessible/root2", StateSet([]), [frame2], (0, 0, 1, 1), 222)
    return Node("desktop", "desktop", "/root", StateSet([]), [app1, app2], (0, 0, 1920, 1080), 0)
`,
  );
}

test("atspi helper: active-window scoping, tokens, --list, --matches, --apps with mock gi", (t) => {
  const script = path.resolve(__dirname, "../../native/linux/atspi_find.py");
  assert.ok(fs.existsSync(script), "atspi_find.py should exist");
  const probe = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip("python3 is not available");
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opendive-atspi-"));
  try {
    writeMockGi(tmp);
    const run = (args: string[], env: Record<string, string> = {}) => {
      const res = spawnSync("python3", [script, ...args], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, PYTHONPATH: tmp, OPENDIVE_ATSPI_NO_X11: "1", ...env },
      });
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };
    const list = run(["--list", "10"]);
    assert.ok(Array.isArray(list));
    const names = list.map((h: AtspiHit) => h.name);
    assert.deepEqual(names, ["Open"]);
    assert.equal(list[0].window, "atspi:111:/org/a11y/atspi/accessible/1");
    assert.equal(list[0].control, "/fake/win1/open");
    assert.equal(list[0].x, 10);
    assert.equal(list[0].y, 20);
    assert.equal(list[0].width, 80);
    assert.equal(list[0].height, 30);

    const query = run(["open"]);
    assert.equal(query.length, 1);
    assert.equal(query[0].name, "Open");

    const ok = run(["--matches", list[0].window, list[0].control, list[0].name]);
    assert.equal(ok.ok, true);
    assert.deepEqual([ok.x, ok.y, ok.width, ok.height], [10, 20, 80, 30]);
    // Token-first matching allows case/word drift in the model name.
    const fuzzyLower = run(["--matches", list[0].window, list[0].control, "open"]);
    assert.equal(fuzzyLower.ok, true);
    const fuzzyExtra = run(["--matches", list[0].window, list[0].control, "Open the button"]);
    assert.equal(fuzzyExtra.ok, true);
    const tokenOnly = run(["--matches", list[0].window, list[0].control]);
    assert.equal(tokenOnly.ok, true);
    const wrongName = run(["--matches", list[0].window, list[0].control, "Cancel"]);
    assert.equal(wrongName.ok, false);
    assert.match(String(wrongName.error), /name/i);

    // Combined fresh find + verify in one helper invocation.
    const resolved = run(["--resolve", "open"]);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.control, list[0].control);
    assert.equal(resolved.window, list[0].window);
    assert.deepEqual([resolved.x, resolved.y, resolved.width, resolved.height], [10, 20, 80, 30]);

    // Sibling-window fallback tags hits with the sibling's own window token
    // and --matches resolves that exact window node.
    const siblingHits = run(["save changes"], { FAKE_SIBLING: "1" });
    assert.equal(siblingHits.length, 1);
    assert.equal(siblingHits[0].name, "Save changes");
    assert.equal(siblingHits[0].window, "atspi:111:/org/a11y/atspi/accessible/3");
    const siblingMatch = run(["--matches", siblingHits[0].window, siblingHits[0].control, "save changes"], { FAKE_SIBLING: "1" });
    assert.equal(siblingMatch.ok, true);
    assert.deepEqual([siblingMatch.x, siblingMatch.y, siblingMatch.width, siblingMatch.height], [120, 180, 140, 34]);
    const siblingResolve = run(["--resolve", "save changes", "--window", siblingHits[0].window], { FAKE_SIBLING: "1" });
    assert.equal(siblingResolve.ok, true);
    assert.equal(siblingResolve.window, siblingHits[0].window);
    // The active frame token that previously owned the fallback hits cannot
    // verify the sibling control.
    const wrongSiblingWindow = run(
      ["--matches", "atspi:111:/org/a11y/atspi/accessible/1", siblingHits[0].control, "Save changes"],
      { FAKE_SIBLING: "1" },
    );
    assert.equal(wrongSiblingWindow.ok, false);

    // Opendive's own pid is excluded from active-window scoping.
    const ignored = run(["--list", "10"], { OPENDIVE_PID: "111" });
    assert.ok(!ignored.some((h: AtspiHit) => (h.window || "").startsWith("atspi:111:")));
    const appsIgnored = run(["--apps"], { OPENDIVE_PID: "111" });
    assert.ok(!appsIgnored.some((a: { pid: number }) => a.pid === 111));

    const wrongControl = run(["--matches", list[0].window, "/fake/win1/nope", "Open"]);
    assert.equal(wrongControl.ok, false);
    const wrongWindow = run(["--matches", "atspi:111:/wrong", list[0].control, "Open"]);
    assert.equal(wrongWindow.ok, false);

    // Switching the active window invalidates the old window token.
    const switched = run(["--matches", list[0].window, list[0].control, "Open"], { FAKE_ACTIVE: "2" });
    assert.equal(switched.ok, false);
    const list2 = run(["--list", "10"], { FAKE_ACTIVE: "2" });
    assert.deepEqual(list2.map((h: AtspiHit) => h.name), ["Close"]);
    assert.equal(list2[0].window, "atspi:222:/org/a11y/atspi/accessible/2");

    const apps = run(["--apps"], { FAKE_ACTIVE: "2" });
    assert.equal(apps.length, 2);
    const activeApps = apps.filter((a: { active: boolean }) => a.active);
    assert.equal(activeApps.length, 1);
    assert.equal(activeApps[0].name, "App Two");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("atspi helper: --serve line-delimited JSON bridge with mock gi", async (t) => {
  const script = path.resolve(__dirname, "../../native/linux/atspi_find.py");
  const probe = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip("python3 is not available");
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opendive-atspi-serve-"));
  writeMockGi(tmp);
  const child = spawn("python3", [script, "--serve"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PYTHONPATH: tmp, OPENDIVE_ATSPI_NO_X11: "1" },
  });
  let buffer = "";
  const queued: Array<Record<string, unknown>> = [];
  const waiters: Array<(line: Record<string, unknown>) => void> = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line) continue;
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(parsed);
      else queued.push(parsed);
    }
  });
  const nextLine = (timeoutMs = 5000): Promise<Record<string, unknown>> => {
    const ready = queued.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("AT-SPI serve response timed out")), timeoutMs);
      waiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  };
  const send = (request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    child.stdin.write(`${JSON.stringify(request)}\n`);
    return nextLine();
  };
  try {
    const apps = await send({ id: 1, op: "apps" });
    assert.equal(apps.id, 1);
    assert.equal(apps.ok, true);
    assert.deepEqual(
      (apps.apps as Array<{ name: string }>).map((a) => a.name),
      ["App One", "App Two"],
    );

    const list = await send({ id: 2, op: "list", limit: 10 });
    assert.equal(list.ok, true);
    const hits = list.hits as AtspiHit[];
    assert.deepEqual(
      hits.map((h) => h.name),
      ["Open"],
    );
    assert.equal(hits[0].window, "atspi:111:/org/a11y/atspi/accessible/1");

    const find = await send({ id: 3, op: "find", target: "open" });
    assert.equal(find.ok, true);
    assert.equal((find.hits as AtspiHit[]).length, 1);

    const matches = await send({
      id: 4,
      op: "matches",
      window: hits[0].window,
      control: hits[0].control,
      name: "Open",
    });
    assert.equal(matches.ok, true);
    const match = matches.match as Record<string, unknown>;
    assert.equal(match.ok, true);
    assert.deepEqual([match.x, match.y, match.width, match.height], [10, 20, 80, 30]);

    const wrong = await send({
      id: 5,
      op: "matches",
      window: hits[0].window,
      control: "/fake/win1/nope",
      name: "Open",
    });
    assert.equal(wrong.ok, false);
    assert.equal(typeof wrong.error, "string");

    const resolved = await send({ id: 6, op: "resolve", target: "open" });
    assert.equal(resolved.ok, true);
    assert.equal((resolved.match as Record<string, unknown>).control, hits[0].control);

    // Requests still scope to the active window and honor the excluded pid.
    const ignored = await send({ id: 7, op: "list", limit: 10, pid: 111 });
    assert.equal(ignored.ok, true);
    assert.ok(!(ignored.hits as AtspiHit[]).some((h) => (h.window || "").startsWith("atspi:111:")));

    const unknown = await send({ id: 8, op: "bogus" });
    assert.equal(unknown.ok, false);
    assert.match(String(unknown.error), /unknown op/);

    // Malformed input does not kill the serve loop.
    child.stdin.write("not json\n");
    const malformed = await nextLine();
    assert.equal(malformed.ok, false);
    assert.equal(malformed.id, null);

    const stillAlive = await send({ id: 9, op: "find", target: "close" });
    assert.equal(stillAlive.ok, true);
    assert.deepEqual(
      (stillAlive.hits as AtspiHit[]).map((h) => h.name),
      [],
    );
  } finally {
    child.stdin.end();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      setTimeout(() => resolve(), 1500);
    });
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
