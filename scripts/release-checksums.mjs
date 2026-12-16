#!/usr/bin/env node
/**
 * Generate and verify SHA256SUMS for release artifacts.
 *
 * Usage:
 *   node scripts/release-checksums.mjs generate <dir>
 *   node scripts/release-checksums.mjs verify <dir>
 *
 * Checksums cover release artifacts (installers, archives, blockmaps, update
 * metadata) and intentionally exclude SHA256SUMS itself, Sigstore bundles
 * (*.sigstore.json), and attestation bundles so the manifest stays stable when
 * signatures and provenance are attached later.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CHECKSUM_FILE = "SHA256SUMS";
const EXCLUDED = /^(?:SHA256SUMS(?:\.sigstore\.json)?|.*\.sigstore\.json|.*\.attestation\.json)$/;

export function sha256File(file) {
  const hash = createHash("sha256");
  hash.update(readFileSync(file));
  return hash.digest("hex");
}

export function listChecksumTargets(dir) {
  const root = resolve(dir);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => !EXCLUDED.test(name))
    .filter((name) => {
      try {
        return statSync(join(root, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

export function formatChecksums(entries) {
  return (
    entries
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => `${entry.sha256}  ${entry.name}`)
      .join("\n") + "\n"
  );
}

export function parseChecksumManifest(text) {
  const entries = [];
  const errors = [];
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const match = /^([a-f0-9]{64})\s{2}(.+)$/.exec(line);
    if (!match) {
      errors.push(`line ${i + 1}: malformed checksum entry`);
      continue;
    }
    const name = match[2];
    if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
      errors.push(`line ${i + 1}: unsafe file name`);
      continue;
    }
    entries.push({ sha256: match[1], name });
  }
  return { entries, errors };
}

export function generateChecksums(dir) {
  const root = resolve(dir);
  const entries = listChecksumTargets(root).map((name) => ({
    name,
    sha256: sha256File(join(root, name)),
  }));
  const text = formatChecksums(entries);
  writeFileSync(join(root, CHECKSUM_FILE), text, { encoding: "utf8" });
  return { file: join(root, CHECKSUM_FILE), entries };
}

export function verifyChecksums(dir) {
  const root = resolve(dir);
  const manifest = join(root, CHECKSUM_FILE);
  if (!existsSync(manifest)) return { ok: false, checked: 0, errors: [`${CHECKSUM_FILE} not found`] };
  const parsed = parseChecksumManifest(readFileSync(manifest, "utf8"));
  const errors = [...parsed.errors];
  let checked = 0;
  for (const entry of parsed.entries) {
    const file = join(root, entry.name);
    if (!existsSync(file)) {
      errors.push(`${entry.name}: missing file`);
      continue;
    }
    const actual = sha256File(file);
    checked += 1;
    if (actual !== entry.sha256) errors.push(`${entry.name}: checksum mismatch`);
  }
  if (!parsed.entries.length && !errors.length) errors.push("checksum manifest is empty");
  return { ok: errors.length === 0, checked, errors };
}

function usage() {
  console.log("Usage: node scripts/release-checksums.mjs <generate|verify> <dir>");
}

function main(argv) {
  const [cmd, dir] = argv;
  if (!cmd || !dir || !["generate", "verify"].includes(cmd)) {
    usage();
    process.exit(2);
  }
  if (cmd === "generate") {
    const result = generateChecksums(dir);
    console.log(`wrote ${CHECKSUM_FILE} with ${result.entries.length} entries in ${dir}`);
    return;
  }
  const result = verifyChecksums(dir);
  if (!result.ok) {
    for (const error of result.errors) console.error(`checksum error: ${error}`);
    process.exit(1);
  }
  console.log(`verified ${result.checked} artifact checksums in ${dir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
