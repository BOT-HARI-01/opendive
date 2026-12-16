import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import { pathToFileURL } from "node:url";
import {
  decodeKeysText,
  encodeKeysEnvelope,
  isKeysEnvelope,
  isSafeStorageAvailable,
  normalizeKeys,
  readKeysFile,
  writeKeysFile,
  type SafeStorageLike,
} from "../src/core/keyVault";
import {
  isSecretEnvName,
  sanitizedChildEnv,
  scrubSecrets,
  scrubValue,
  secretValuesFromEnv,
} from "../src/core/scrub";
import { EventLogger } from "../src/core/logger";
import {
  codexAvailability,
  collectOnboardingChecks,
  isOfflineDemoSupported,
  isOfflineShowNumbersCommand,
  PROVIDER_PRESETS,
  parseOfflineCommand,
  presetById,
  shouldShowOnboarding,
  summarizeOnboardingChecks,
  validateApiKey,
  validateBaseUrl,
  validateModelName,
  validatePresetInput,
  type EnvironmentFacts,
} from "../src/core/onboarding";

const SECRET = "sk-or-v1-supersecretvalue1234567890";
const GEMINI = "AIzaSyA1234567890abcdefghijklmnop";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from("enc:" + Buffer.from(plain, "utf8").toString("base64"), "utf8"),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad ciphertext");
      return Buffer.from(text.slice(4), "base64").toString("utf8");
    },
  };
}

const unavailableStorage: SafeStorageLike = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error("safeStorage unavailable");
  },
  decryptString: () => {
    throw new Error("safeStorage unavailable");
  },
};

test("keyVault: encrypts, decrypts, and enforces the envelope shape", () => {
  const storage = mockSafeStorage();
  assert.equal(isSafeStorageAvailable(storage), true);
  assert.equal(isSafeStorageAvailable(unavailableStorage), false);
  assert.equal(isSafeStorageAvailable(null), false);

  const text = encodeKeysEnvelope({ geminiApiKey: GEMINI, bad: 42 as unknown as string, "bad-key": "x" }, storage);
  assert.ok(!text.includes(GEMINI), "envelope must not contain plaintext key");
  const parsed = JSON.parse(text);
  assert.equal(isKeysEnvelope(parsed), true);
  assert.equal(parsed.format, "opendive-keys");
  assert.equal(parsed.encrypted, true);

  const decoded = decodeKeysText(text, storage);
  assert.equal(decoded.encrypted, true);
  assert.equal(decoded.legacyPlaintext, false);
  assert.deepEqual(decoded.keys, { geminiApiKey: GEMINI });

  const noStorage = decodeKeysText(text, unavailableStorage);
  assert.equal(noStorage.encrypted, true);
  assert.deepEqual(noStorage.keys, {});
  assert.match(noStorage.error || "", /safeStorage/);

  const broken = decodeKeysText(JSON.stringify({ format: "opendive-keys", version: 1, encrypted: true, ciphertext: "bm90LWVuYw==" }), storage);
  assert.deepEqual(broken.keys, {});
  assert.match(broken.error || "", /decrypt/);

  assert.deepEqual(decodeKeysText("not json", storage).error, "keys file is not valid JSON");
  assert.equal(decodeKeysText("[]", storage).error, "keys file has an unexpected shape");
  assert.deepEqual(normalizeKeys({ a: "  x  ", b: 1, "no spaces": "y", c: "" }), { a: "x" });
});

test("keyVault: migrates legacy plaintext keys.json to safeStorage encryption safely", () => {
  const dir = tempDir("opendive-vault-");
  try {
    const file = path.join(dir, "keys.json");
    fs.writeFileSync(file, JSON.stringify({ geminiApiKey: GEMINI, openrouterApiKey: SECRET }, null, 2), { mode: 0o644 });
    const storage = mockSafeStorage();

    const first = readKeysFile(file, storage);
    assert.equal(first.encrypted, true);
    assert.equal(first.migrated, true);
    assert.equal(first.wrote, true);
    assert.equal(first.error, undefined);
    assert.deepEqual(first.keys, { geminiApiKey: GEMINI, openrouterApiKey: SECRET });

    const onDisk = fs.readFileSync(file, "utf8");
    assert.ok(!onDisk.includes(GEMINI));
    assert.ok(!onDisk.includes(SECRET));
    assert.equal(isKeysEnvelope(JSON.parse(onDisk)), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }

    const second = readKeysFile(file, storage);
    assert.equal(second.encrypted, true);
    assert.equal(second.migrated, false);
    assert.deepEqual(second.keys, { geminiApiKey: GEMINI, openrouterApiKey: SECRET });

    // Missing file is not an error and does not write.
    const missing = readKeysFile(path.join(dir, "absent.json"), storage);
    assert.deepEqual(missing.keys, {});
    assert.equal(missing.wrote, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("keyVault: plaintext fallback uses mode 0600 only when safeStorage is unavailable", () => {
  const dir = tempDir("opendive-vault-fallback-");
  try {
    const file = path.join(dir, "keys.json");
    const written = writeKeysFile(file, { openaiApiKey: "sk-proj-abcdefghijklmnopqrstuv" }, unavailableStorage);
    assert.equal(written.encrypted, false);
    assert.equal(written.plaintextFallback, true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(isKeysEnvelope(raw), false);
    assert.equal(raw.openaiApiKey, "sk-proj-abcdefghijklmnopqrstuv");

    const read = readKeysFile(file, unavailableStorage);
    assert.equal(read.encrypted, false);
    assert.equal(read.migrated, false);
    assert.match(read.warning || "", /mode 0600/);
    assert.equal(read.keys.openaiApiKey, "sk-proj-abcdefghijklmnopqrstuv");

    const encrypted = writeKeysFile(file, { openaiApiKey: "sk-proj-abcdefghijklmnopqrstuv" }, mockSafeStorage());
    assert.equal(encrypted.encrypted, true);
    assert.equal(encrypted.plaintextFallback, false);
    assert.ok(!fs.readFileSync(file, "utf8").includes("sk-proj-"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scrub: redacts API keys, tokens, query credentials and literal secrets", () => {
  const samples = [
    `Gemini request failed with key ${GEMINI}`,
    `Authorization: Bearer abcdefghijklmnop123456`,
    `failed url https://gateway.example/v1?api_key=${SECRET}&model=x`,
    `OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuv`,
    `token ghp_abcdefghijklmnopqrstuvwxyz0123`,
    `x-api-key: plainsecretvalue`,
  ];
  for (const sample of samples) {
    const out = scrubSecrets(sample, [SECRET, GEMINI]);
    assert.ok(out.includes("[REDACTED]"), sample);
    for (const secret of [SECRET, GEMINI, "abcdefghijklmnop123456", "sk-proj-abcdefghijklmnopqrstuv", "ghp_abcdefghijklmnopqrstuvwxyz0123", "plainsecretvalue"]) {
      assert.ok(!out.includes(secret), `leaked ${secret} in ${out}`);
    }
  }
  const custom = scrubSecrets(`upstream rejected ${"my-custom-gateway-key-999"}`, ["my-custom-gateway-key-999"]);
  assert.equal(custom, "upstream rejected [REDACTED]");
  assert.equal(scrubSecrets("plain text", ["not-needed", "ollama", ""]), "plain text");

  const value = scrubValue({
    message: `key ${SECRET}`,
    nested: { list: [`${GEMINI}`], GEMINI_API_KEY: GEMINI },
  });
  assert.ok(!JSON.stringify(value).includes(SECRET));
  assert.ok(!JSON.stringify(value).includes(GEMINI));
  assert.equal((value.nested as any).GEMINI_API_KEY, "[REDACTED]");
});

test("scrub: child env strips credentials while keeping normal variables", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/tester",
    GEMINI_API_KEY: GEMINI,
    OPENROUTER_API_KEY: SECRET,
    GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz0123",
    MY_PASSWORD: "hunter2hunter2",
    TYPESAFE_API_KEY: "ts-key-value",
    PLAIN: "value",
  };
  assert.equal(isSecretEnvName("GEMINI_API_KEY"), true);
  assert.equal(isSecretEnvName("GITHUB_TOKEN"), true);
  assert.equal(isSecretEnvName("PATH"), false);
  assert.equal(isSecretEnvName("PLAIN"), false);
  assert.ok(secretValuesFromEnv(env).includes(GEMINI));
  assert.ok(secretValuesFromEnv(env).includes(SECRET));
  const child = sanitizedChildEnv(env, { OPENDIVE_PID: "123" });
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(child.HOME, "/home/tester");
  assert.equal(child.PLAIN, "value");
  assert.equal(child.OPENDIVE_PID, "123");
  for (const name of ["GEMINI_API_KEY", "OPENROUTER_API_KEY", "GITHUB_TOKEN", "MY_PASSWORD", "TYPESAFE_API_KEY"]) {
    assert.equal(child[name], undefined, `${name} should be stripped`);
  }
});

test("logger: event log JSONL scrubs secrets from strings and env values", () => {
  const dir = tempDir("opendive-log-");
  const previous = process.env.OPENDIVE_TEST_API_KEY;
  process.env.OPENDIVE_TEST_API_KEY = SECRET;
  try {
    const logger = new EventLogger("scrub-test", dir);
    logger.write("error", { message: `provider error with ${SECRET}`, nested: { gemini: `key ${GEMINI}` }, OPENDIVE_TEST_API_KEY: SECRET });
    const lines = fs.readFileSync(logger.file, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.type, "error");
    assert.ok(!lines[0].includes(SECRET));
    assert.ok(!lines[0].includes(GEMINI));
    assert.equal(parsed.nested.gemini, "key [REDACTED]");
  } finally {
    if (previous === undefined) delete process.env.OPENDIVE_TEST_API_KEY;
    else process.env.OPENDIVE_TEST_API_KEY = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function facts(overrides: Partial<EnvironmentFacts> = {}): EnvironmentFacts {
  return {
    platform: "linux",
    pythonAtspi: true,
    gstreamer: true,
    ffmpeg: true,
    whisper: true,
    tesseract: true,
    portal: { available: true, detail: "ScreenCast v5, RemoteDesktop v2" },
    chrome: { running: false, exposed: true, helperAvailable: true },
    ...overrides,
  };
}

test("onboarding checks: status indicators and summary decisions", () => {
  const ok = collectOnboardingChecks(facts());
  assert.equal(ok.length, 7);
  assert.ok(ok.every((c) => c.status === "ok"));
  const okSummary = summarizeOnboardingChecks(ok);
  assert.deepEqual(okSummary, { ok: 7, warn: 0, fail: 0, ready: true, label: "All checks passed" });

  const optionalMissing = collectOnboardingChecks(facts({ pythonAtspi: false, whisper: false, tesseract: false }));
  assert.equal(optionalMissing.find((c) => c.id === "atspi")?.status, "warn");
  const optSummary = summarizeOnboardingChecks(optionalMissing);
  assert.equal(optSummary.ready, true);
  assert.equal(optSummary.fail, 0);
  assert.match(optSummary.label, /^Ready \(4 ok, 3 optional missing\)$/);

  const broken = collectOnboardingChecks(
    facts({
      gstreamer: false,
      ffmpeg: false,
      portal: { available: false, detail: "portal unreachable" },
      chrome: { running: true, exposed: false, helperAvailable: true, warning: "Chrome is running without AT-SPI" },
    }),
  );
  assert.equal(broken.find((c) => c.id === "gstreamer")?.status, "fail");
  assert.equal(broken.find((c) => c.id === "ffmpeg")?.status, "fail");
  assert.equal(broken.find((c) => c.id === "portal")?.status, "fail");
  const chromeCheck = broken.find((c) => c.id === "chrome");
  assert.equal(chromeCheck?.status, "warn");
  assert.match(chromeCheck?.detail || "", /without AT-SPI/);
  const brokenSummary = summarizeOnboardingChecks(broken);
  assert.equal(brokenSummary.ready, false);
  assert.equal(brokenSummary.fail, 3);
  assert.match(brokenSummary.label, /3 required items missing/);

  const mac = collectOnboardingChecks(facts({ platform: "darwin", gstreamer: false, ffmpeg: false, portal: { available: false } }));
  assert.equal(mac.find((c) => c.id === "gstreamer")?.status, "warn");
  assert.equal(mac.find((c) => c.id === "portal")?.status, "warn");
  assert.equal(summarizeOnboardingChecks(mac).ready, true);
});

test("onboarding decision: first-run visibility and env skip", () => {
  assert.equal(shouldShowOnboarding({}, {}), true);
  assert.equal(shouldShowOnboarding({ firstRunCompleted: false }, {}), true);
  assert.equal(shouldShowOnboarding({ firstRunCompleted: true }, {}), false);
  assert.equal(shouldShowOnboarding({ firstRunCompleted: true }, { OPENDIVE_SKIP_ONBOARDING: "1" }), false);
});

test("offline demo: allows safe local commands and show numbers, rejects launches", () => {
  assert.deepEqual(parseOfflineCommand("label hello there")?.type, "annotate");
  assert.deepEqual(parseOfflineCommand("scroll down"), { type: "scroll", dy: 3 });
  assert.deepEqual(parseOfflineCommand("type hello"), { type: "type", text: "hello" });
  assert.deepEqual(parseOfflineCommand("press ctrl+l"), { type: "key", keys: ["ctrl", "l"] });
  assert.deepEqual(parseOfflineCommand("next tab"), { type: "key", keys: ["ctrl", "tab"] });
  assert.equal(parseOfflineCommand("open firefox"), null);
  assert.equal(parseOfflineCommand("open https://example.com"), null);
  assert.equal(parseOfflineCommand("click 100 200"), null);
  assert.equal(isOfflineShowNumbersCommand("show numbers"), true);
  assert.equal(isOfflineShowNumbersCommand("Opendive, show the numbers please."), true);
  assert.equal(isOfflineShowNumbersCommand("show me a picture"), false);
  assert.equal(isOfflineDemoSupported("show numbers"), true);
  assert.equal(isOfflineDemoSupported("label hi"), true);
  assert.equal(isOfflineDemoSupported("open firefox"), false);
});

test("codex detection: honest availability with install hint and no fake route", () => {
  const missing = codexAvailability(null, null);
  assert.equal(missing.installed, false);
  assert.equal(missing.routeSupported, false);
  assert.match(missing.hint, /@openai\/codex/);
  assert.match(missing.hint, /not implemented/);
  const installed = codexAvailability("/usr/bin/codex", "codex 1.2.3");
  assert.equal(installed.installed, true);
  assert.equal(installed.path, "/usr/bin/codex");
  assert.equal(installed.routeSupported, false);
  assert.match(installed.hint, /\/usr\/bin\/codex/);
  assert.match(installed.hint, /not implemented/);
  const codexPreset = validatePresetInput("codex", {}, "/usr/bin/codex");
  assert.equal(codexPreset.ok, false);
  assert.equal(codexPreset.patch, undefined);
  assert.match(codexPreset.error || "", /not implemented/);
});

test("provider preset validation: keys, base URLs, model names and saved defaults", () => {
  assert.ok(presetById("openrouter"));
  assert.ok(presetById("ollama"));
  assert.ok(presetById("compatible"));
  assert.ok(presetById("skip"));
  assert.equal(presetById("nope"), null);

  assert.equal(validateApiKey("").ok, false);
  assert.equal(validateApiKey("abc").ok, false);
  assert.equal(validateApiKey("has space here").ok, false);
  assert.equal(validateApiKey(`line\nbreak${SECRET}`).ok, false);
  assert.deepEqual(validateApiKey(`  ${SECRET}  `), { ok: true, value: SECRET });
  assert.equal(validateBaseUrl("ftp://example.com").ok, false);
  assert.equal(validateBaseUrl("https://user:pass@example.com/v1").ok, false);
  assert.equal(validateBaseUrl("not a url").ok, false);
  assert.equal(validateBaseUrl("http://127.0.0.1:11434/v1/?x=1#frag").ok, true);
  const localBase = validateBaseUrl("http://localhost:11434/v1/");
  assert.equal(localBase.ok && localBase.value, "http://localhost:11434/v1");
  assert.equal(validateBaseUrl("http://192.168.1.5:11434/v1", { loopbackOnly: true }).ok, false);
  assert.equal(validateBaseUrl("https://gateway.example/v1", { required: false }).ok, true);
  const emptyOptional = validateBaseUrl("", { required: false });
  assert.equal(emptyOptional.ok && emptyOptional.value, "");
  assert.equal(validateModelName("", "").ok, false);
  assert.equal(validateModelName("bad model").ok, false);
  assert.deepEqual(validateModelName("  qwen2.5vl:7b  "), { ok: true, value: "qwen2.5vl:7b" });

  const gemini = validatePresetInput("gemini", { apiKey: GEMINI });
  assert.equal(gemini.ok, true);
  assert.deepEqual(gemini.patch, { geminiApiKey: GEMINI, liveProvider: "gemini", offlineDemo: false });
  assert.equal(validatePresetInput("gemini", { apiKey: "" }).ok, false);
  assert.deepEqual(validatePresetInput("openai", { hasExistingKey: true }), {
    ok: true,
    patch: { liveProvider: "openai", offlineDemo: false },
  });

  const openrouter = validatePresetInput("openrouter", { apiKey: SECRET });
  assert.equal(openrouter.ok, true);
  assert.equal(openrouter.patch?.openrouterApiKey, SECRET);
  assert.equal(openrouter.patch?.liveProvider, "openrouter");
  assert.equal(openrouter.patch?.actorProvider, "openrouter");
  assert.equal(openrouter.patch?.actorBaseURL, "https://openrouter.ai/api/v1");
  assert.equal(validatePresetInput("openrouter", { apiKey: "" }).ok, false);
  assert.equal(validatePresetInput("openrouter", { hasExistingKey: true }).ok, true);

  const ollamaDefault = validatePresetInput("ollama", {});
  assert.equal(ollamaDefault.ok, true);
  assert.equal(ollamaDefault.patch?.actorProvider, "ollama");
  assert.equal(ollamaDefault.patch?.actorBaseURL, "http://127.0.0.1:11434/v1");
  assert.equal(ollamaDefault.patch?.actorModel, "qwen2.5vl:7b");
  assert.equal(validatePresetInput("ollama", { baseURL: "https://remote.example/v1" }).ok, false);
  const ollamaCustom = validatePresetInput("ollama", { baseURL: "http://localhost:11434/v1/", model: "llava:13b" });
  assert.equal(ollamaCustom.patch?.actorBaseURL, "http://localhost:11434/v1");
  assert.equal(ollamaCustom.patch?.actorModel, "llava:13b");

  assert.equal(validatePresetInput("compatible", { baseURL: "", model: "m" }).ok, false);
  const missingGatewayKey = validatePresetInput("compatible", { baseURL: "https://gw.example/v1", model: "" });
  assert.equal(missingGatewayKey.ok, false);
  assert.match(missingGatewayKey.error || "", /API key/);
  assert.equal(validatePresetInput("compatible", { baseURL: "https://gw.example/v1", model: "m" }).ok, false);
  const loopbackDefaultModel = validatePresetInput("compatible", { baseURL: "http://127.0.0.1:8080/v1", model: "" });
  assert.equal(loopbackDefaultModel.ok, true);
  assert.equal(loopbackDefaultModel.patch?.actorModel, "gpt-4o-mini");
  const remote = validatePresetInput("compatible", { baseURL: "https://gw.example/v1", model: "m", apiKey: "gateway-key-1234" });
  assert.equal(remote.ok, true);
  assert.equal(remote.patch?.compatibleApiKey, "gateway-key-1234");
  assert.equal(remote.patch?.actorBaseURL, "https://gw.example/v1");
  const local = validatePresetInput("compatible", { baseURL: "http://127.0.0.1:8080/v1", model: "local-vl" });
  assert.equal(local.ok, true);
  assert.equal(local.patch?.compatibleApiKey, undefined);

  const skip = validatePresetInput("skip", {});
  assert.deepEqual(skip, { ok: true, patch: { offlineDemo: true, firstRunCompleted: true } });
  assert.equal(validatePresetInput("unknown", {}).ok, false);
  assert.equal((validatePresetInput as any)("gemini", { apiKey: "key with spaces" }).ok, false);
  assert.equal(PROVIDER_PRESETS.length, 7);
});

test("renderer: onboarding script parses and contains the skip and chrome paths", () => {
  const file = path.resolve(__dirname, "../../src/electron/renderer/onboarding.js");
  const source = fs.readFileSync(file, "utf8");
  assert.doesNotThrow(() => new vm.Script(source, { filename: file }));
  assert.match(source, /preset: "skip"/);
  assert.match(source, /enableChromeAccessibility/);
  assert.match(source, /onboardingChecks/);
  const html = fs.readFileSync(path.resolve(__dirname, "../../src/electron/renderer/onboarding.html"), "utf8");
  assert.match(html, /settings\.css/);
  assert.match(html, /Skip for now/);
});

test("release checksums: generate and verify SHA256SUMS excluding signature bundles", async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, "../../scripts/release-checksums.mjs")).href);
  const dir = tempDir("opendive-sums-");
  try {
    fs.writeFileSync(path.join(dir, "Opendive-Linux-0.3.0-x86_64.AppImage"), "appimage-bytes");
    fs.writeFileSync(path.join(dir, "Opendive-Windows-0.3.0-x64.exe"), "exe-bytes");
    fs.writeFileSync(path.join(dir, "Opendive-Linux-0.3.0-x86_64.AppImage.sigstore.json"), "{}");

    assert.deepEqual(mod.listChecksumTargets(dir), [
      "Opendive-Linux-0.3.0-x86_64.AppImage",
      "Opendive-Windows-0.3.0-x64.exe",
    ]);
    const generated = mod.generateChecksums(dir);
    assert.equal(generated.entries.length, 2);
    const manifest = fs.readFileSync(path.join(dir, "SHA256SUMS"), "utf8");
    assert.match(manifest, /^[a-f0-9]{64}  Opendive-Linux-0\.3\.0-x86_64\.AppImage$/m);
    assert.ok(!manifest.includes("sigstore"));
    assert.ok(!manifest.includes("SHA256SUMS"));

    const verified = mod.verifyChecksums(dir);
    assert.equal(verified.ok, true);
    assert.equal(verified.checked, 2);
    assert.deepEqual(verified.errors, []);

    fs.writeFileSync(path.join(dir, "Opendive-Windows-0.3.0-x64.exe"), "tampered");
    const tampered = mod.verifyChecksums(dir);
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e: string) => /checksum mismatch/.test(e)));

    fs.rmSync(path.join(dir, "Opendive-Windows-0.3.0-x64.exe"));
    assert.ok(mod.verifyChecksums(dir).errors.some((e: string) => /missing file/.test(e)));

    const parsed = mod.parseChecksumManifest("bad line\n" + "a".repeat(64) + "  ../escape\n");
    assert.equal(parsed.entries.length, 0);
    assert.equal(parsed.errors.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
