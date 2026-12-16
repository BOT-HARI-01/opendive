/**
 * JSONL event + timing logger. Every run gets runs/<timestamp>-<label>/events.jsonl.
 * No secrets are ever written here; only action metadata and timings.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { scrubSecrets, scrubValue, secretValuesFromEnv } from "./scrub";

export class EventLogger {
  readonly dir: string;
  readonly file: string;
  private readonly runId: string;
  private readonly startedAt = Date.now();
  private seq = 0;

  constructor(label: string, root = process.env.OPENDIVE_RUNS_DIR || path.resolve(process.cwd(), "runs")) {
    this.runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${label.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 32) || "run"}`;
    this.dir = path.join(root, this.runId);
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, "events.jsonl");
  }

  write(type: string, data: Record<string, unknown> = {}): void {
    this.seq += 1;
    const secrets = secretValuesFromEnv();
    const event = {
      seq: this.seq,
      ts: Date.now(),
      relMs: Date.now() - this.startedAt,
      type: scrubSecrets(type, secrets),
      ...scrubValue(data, secrets),
    };
    try {
      fs.appendFileSync(this.file, scrubSecrets(JSON.stringify(event), secrets) + "\n", "utf8");
    } catch {
      // Logging must never take down the agent loop.
    }
  }

  close(): void {
    this.write("log.closed", {});
  }
}
