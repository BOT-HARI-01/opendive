// Cross-platform post-build step: copy renderer assets into dist/.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const from = resolve(root, "src/electron/renderer");
const to = resolve(root, "dist/src/electron/renderer");

mkdirSync(dirname(to), { recursive: true });
cpSync(from, to, { recursive: true });
console.log("copied renderer assets to dist/src/electron/renderer");
