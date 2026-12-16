/**
 * Encrypted key storage using Electron safeStorage when available.
 *
 * On-disk format (encrypted):
 *   { "format": "opendive-keys", "version": 1, "encrypted": true, "ciphertext": "<base64>" }
 * where ciphertext is safeStorage.encryptString(JSON.stringify(keys)).
 *
 * Legacy plaintext keys.json files (a flat object of key fields) are migrated
 * in place on read when safeStorage is available. When it is not available
 * (for example a headless Linux session without a keyring), keys stay in a
 * plaintext file written with mode 0600 inside a 0700 directory.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Electron Linux backend selector, e.g. "gnome_libsecret", "kwallet6", "basic_text". */
  getSelectedStorageBackend?(): string;
}

/**
 * Linux safeStorage can fall back to `basic_text`, a hardcoded obfuscation
 * that is not real encryption. Treat it as unavailable so keys are never
 * reported as encrypted at rest with that backend.
 */
export function isWeakSafeStorageBackend(backend: unknown): boolean {
  return typeof backend === "string" && backend.trim().toLowerCase() === "basic_text";
}

/** Read the selected backend defensively; null when the platform has none. */
export function selectedSafeStorageBackend(storage: SafeStorageLike | null | undefined): string | null {
  if (!storage) return null;
  try {
    if (typeof storage.getSelectedStorageBackend !== "function") return null;
    const backend = storage.getSelectedStorageBackend();
    return typeof backend === "string" && backend.trim() ? backend.trim() : null;
  } catch {
    return null;
  }
}

export interface KeyStorageInfo {
  encrypted: boolean;
  backend: string;
  weakBackend: boolean;
}

/** Status shown in Settings without exposing any key material. */
export function keyStorageInfo(
  storage: SafeStorageLike | null | undefined,
  encryptedAtRest: boolean,
): KeyStorageInfo {
  const backend = selectedSafeStorageBackend(storage) || "none";
  const weakBackend = isWeakSafeStorageBackend(backend);
  return {
    encrypted: Boolean(encryptedAtRest) && !weakBackend,
    backend,
    weakBackend,
  };
}

export interface KeysEnvelope {
  format: "opendive-keys";
  version: 1;
  encrypted: true;
  ciphertext: string;
}

export type StoredKeys = Record<string, string>;

export interface ReadKeysResult {
  keys: StoredKeys;
  /** True when the file on disk is in encrypted envelope format. */
  encrypted: boolean;
  /** True when a legacy plaintext file was rewritten as encrypted. */
  migrated: boolean;
  /** True when the file had to be rewritten (migration, permission tightening or creation). */
  wrote: boolean;
  /** Non-fatal explanation shown to the caller; contains no key values. */
  warning?: string;
  error?: string;
}

export interface VaultFs {
  existsSync(p: string): boolean;
  readFileSync(p: string, encoding: "utf8"): string;
  mkdirSync(p: string, options: { recursive: true; mode?: number }): void;
  writeFileSync(p: string, data: string, options: { encoding: "utf8"; mode?: number }): void;
  renameSync(from: string, to: string): void;
  chmodSync(p: string, mode: number): void;
  rmSync(p: string, options: { force?: boolean }): void;
}

const defaultFs: VaultFs = fs;

function safeIsAvailable(storage: SafeStorageLike | null | undefined): boolean {
  if (!storage) return false;
  try {
    if (storage.isEncryptionAvailable() !== true) return false;
    return !isWeakSafeStorageBackend(selectedSafeStorageBackend(storage));
  } catch {
    return false;
  }
}

/** Decrypting an existing envelope is allowed even on the weak backend so it can be migrated. */
function canDecrypt(storage: SafeStorageLike | null | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.isEncryptionAvailable() === true;
  } catch {
    return false;
  }
}

/** True when parsed JSON is in our encrypted envelope format. */
export function isKeysEnvelope(value: unknown): value is KeysEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.format === "opendive-keys" && v.version === 1 && v.encrypted === true && typeof v.ciphertext === "string";
}

/** Keep only string-valued entries so stored settings never smuggle other types. */
export function normalizeKeys(value: unknown): StoredKeys {
  const out: StoredKeys = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) continue;
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (clean) out[key] = clean;
  }
  return out;
}

/** Encrypt keys into the versioned envelope text. */
export function encodeKeysEnvelope(keys: StoredKeys, storage: SafeStorageLike): string {
  if (!safeIsAvailable(storage)) throw new Error("safeStorage is not available");
  const plain = JSON.stringify(normalizeKeys(keys));
  const ciphertext = storage.encryptString(plain).toString("base64");
  const envelope: KeysEnvelope = { format: "opendive-keys", version: 1, encrypted: true, ciphertext };
  return JSON.stringify(envelope, null, 2);
}

export interface DecodedKeys {
  keys: StoredKeys;
  encrypted: boolean;
  /** True when the input was a legacy plaintext object that should be migrated. */
  legacyPlaintext: boolean;
  error?: string;
}

/**
 * Decode keys file content without touching disk. Encrypted envelopes require
 * an available safeStorage implementation; if decryption fails, returns no
 * keys plus an error instead of silently dropping the file.
 */
export function decodeKeysText(text: string, storage: SafeStorageLike | null | undefined): DecodedKeys {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { keys: {}, encrypted: false, legacyPlaintext: false, error: "keys file is not valid JSON" };
  }
  if (isKeysEnvelope(parsed)) {
    if (!canDecrypt(storage)) {
      return { keys: {}, encrypted: true, legacyPlaintext: false, error: "encrypted keys file needs safeStorage, which is unavailable" };
    }
    try {
      const decrypted = storage!.decryptString(Buffer.from(parsed.ciphertext, "base64"));
      const keys = normalizeKeys(JSON.parse(decrypted));
      return { keys, encrypted: true, legacyPlaintext: false };
    } catch {
      return { keys: {}, encrypted: true, legacyPlaintext: false, error: "could not decrypt keys file with safeStorage" };
    }
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return { keys: normalizeKeys(parsed), encrypted: false, legacyPlaintext: true };
  }
  return { keys: {}, encrypted: false, legacyPlaintext: false, error: "keys file has an unexpected shape" };
}

function writePrivateFile(file: string, data: string, fops: VaultFs): void {
  const dir = path.dirname(file);
  fops.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fops.writeFileSync(tmp, data, { encoding: "utf8", mode: 0o600 });
    try {
      fops.chmodSync(tmp, 0o600);
    } catch {
      /* chmod can fail on filesystems that do not support modes */
    }
    fops.renameSync(tmp, file);
  } catch (err) {
    try {
      fops.rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    throw err;
  }
  try {
    fops.chmodSync(file, 0o600);
  } catch {
    /* non-fatal */
  }
  try {
    fops.chmodSync(dir, 0o700);
  } catch {
    /* non-fatal */
  }
}

/**
 * Read keys from disk, migrating legacy plaintext files to encrypted storage
 * when safeStorage is available and tightening permissions when it is not.
 */
export function readKeysFile(
  file: string,
  storage: SafeStorageLike | null | undefined,
  fops: VaultFs = defaultFs,
): ReadKeysResult {
  if (!fops.existsSync(file)) {
    return { keys: {}, encrypted: false, migrated: false, wrote: false };
  }
  let text = "";
  try {
    text = fops.readFileSync(file, "utf8");
  } catch {
    return { keys: {}, encrypted: false, migrated: false, wrote: false, error: "could not read keys file" };
  }
  const decoded = decodeKeysText(text, storage);
  if (decoded.error) {
    return { keys: {}, encrypted: decoded.encrypted, migrated: false, wrote: false, error: decoded.error };
  }
  if (decoded.encrypted) {
    if (isWeakSafeStorageBackend(selectedSafeStorageBackend(storage))) {
      // An envelope written under the weak basic_text backend is readable but
      // must not stay marked as encrypted at rest; rewrite it as a warned 0600 file.
      try {
        writePrivateFile(file, JSON.stringify(decoded.keys, null, 2), fops);
        return {
          keys: decoded.keys,
          encrypted: false,
          migrated: true,
          wrote: true,
          warning: "safeStorage selected the weak basic_text backend; rewrote keys as a mode 0600 plaintext file instead",
        };
      } catch {
        return {
          keys: decoded.keys,
          encrypted: false,
          migrated: false,
          wrote: false,
          warning: "safeStorage selected the weak basic_text backend; keys are not encrypted at rest",
        };
      }
    }
    return { keys: decoded.keys, encrypted: true, migrated: false, wrote: false };
  }
  if (!decoded.legacyPlaintext) {
    return { keys: {}, encrypted: false, migrated: false, wrote: false };
  }
  // Legacy plaintext file: migrate to encrypted when possible, otherwise
  // rewrite with restrictive permissions only.
  let encrypted = false;
  try {
    if (safeIsAvailable(storage)) {
      const envelopeText = encodeKeysEnvelope(decoded.keys, storage!);
      writePrivateFile(file, envelopeText, fops);
      encrypted = true;
      return { keys: decoded.keys, encrypted: true, migrated: true, wrote: true };
    }
    writePrivateFile(file, JSON.stringify(decoded.keys, null, 2), fops);
    return {
      keys: decoded.keys,
      encrypted: false,
      migrated: false,
      wrote: true,
      warning: isWeakSafeStorageBackend(selectedSafeStorageBackend(storage))
        ? "safeStorage selected the weak basic_text backend; keys stay in a mode 0600 plaintext file instead"
        : "safeStorage is unavailable; keys stay in a mode 0600 plaintext file on this system",
    };
  } catch {
    return {
      keys: decoded.keys,
      encrypted: false,
      migrated: false,
      wrote: false,
      warning: "could not persist keys file migration; using keys from memory",
    };
  }
}

/** Write keys encrypted with safeStorage when available, else plaintext mode 0600. */
export function writeKeysFile(
  file: string,
  keys: StoredKeys,
  storage: SafeStorageLike | null | undefined,
  fops: VaultFs = defaultFs,
): { encrypted: boolean; plaintextFallback: boolean } {
  const normalized = normalizeKeys(keys);
  if (safeIsAvailable(storage)) {
    writePrivateFile(file, encodeKeysEnvelope(normalized, storage!), fops);
    return { encrypted: true, plaintextFallback: false };
  }
  writePrivateFile(file, JSON.stringify(normalized, null, 2), fops);
  return { encrypted: false, plaintextFallback: true };
}

export { safeIsAvailable as isSafeStorageAvailable };
