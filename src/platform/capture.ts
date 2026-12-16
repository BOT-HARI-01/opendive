/**
 * Screen capture for the portal PipeWire stream.
 *
 * GStreamer (gst-launch-1.0) connects to the portal's PipeWire node, scales
 * the live desktop to a small JPEG stream, and writes frames to stdout as
 * concatenated JPEGs (SOI..EOI). We parse them into a FrameBus ring buffer.
 *
 * Capture is free-running: the model always reads the latest frame, and the
 * session loop can await the first frame captured *after* an action.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { sanitizedChildEnv } from "../core/scrub";
import type { Frame } from "../types";

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * Pull complete JPEGs out of an arbitrary byte stream. Returns the unconsumed
 * tail (a partial JPEG). Pure, exported for tests.
 */
export function extractJpegs(input: Buffer, onJpeg: (jpeg: Buffer) => void): Buffer {
  let buf = input;
  for (;;) {
    const start = buf.indexOf(SOI);
    if (start === -1) {
      // Keep a possible trailing 0xFF that may begin the next SOI.
      return buf.length > 0 && buf[buf.length - 1] === 0xff ? buf.subarray(buf.length - 1) : Buffer.alloc(0);
    }
    if (start > 0) buf = buf.subarray(start);
    const end = buf.indexOf(EOI, 2);
    if (end === -1) return buf;
    onJpeg(Buffer.from(buf.subarray(0, end + 2)));
    buf = buf.subarray(end + 2);
    if (buf.length === 0) return buf;
  }
}

interface FrameWaiter {
  afterId: number | null;
  resolve: (frame: Frame | null) => void;
  timer: NodeJS.Timeout;
}

export class FrameBus {
  private frames: Frame[] = [];
  private nextId = 1;
  private waiters: FrameWaiter[] = [];
  private pushed = 0;
  private bytes = 0;
  private lastPushAt = 0;
  lastCaptureStartedAt = 0;

  constructor(private readonly retain = 3) {}

  push(jpeg: Buffer, width: number, height: number, logical?: { width: number; height: number }): Frame {
    const now = Date.now();
    const frame: Frame = {
      id: this.nextId++,
      jpeg,
      width,
      height,
      capturedAt: now,
      logicalWidth: logical?.width ?? width,
      logicalHeight: logical?.height ?? height,
    };
    this.frames.push(frame);
    if (this.frames.length > this.retain) this.frames.shift();
    this.pushed += 1;
    this.bytes += jpeg.length;
    this.lastPushAt = now;

    const remaining: FrameWaiter[] = [];
    for (const w of this.waiters) {
      if (w.afterId === null || frame.id > w.afterId) {
        clearTimeout(w.timer);
        w.resolve(frame);
      } else {
        remaining.push(w);
      }
    }
    this.waiters = remaining;
    return frame;
  }

  latest(): Frame | null {
    return this.frames.length ? this.frames[this.frames.length - 1] : null;
  }

  /** Wait until a frame newer than afterId exists (or null: any frame). */
  waitForNext(afterId: number | null, timeoutMs = 10_000): Promise<Frame | null> {
    const latest = this.latest();
    if (latest && (afterId === null || latest.id > afterId)) return Promise.resolve(latest);
    return new Promise((resolve) => {
      const waiter: FrameWaiter = {
        afterId,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Wait for the next captured frame strictly after `afterCreatedAt` ms (or any newer than afterId). */
  stats(): { frames: number; bytes: number; lastPushAt: number; latestId: number } {
    return {
      frames: this.pushed,
      bytes: this.bytes,
      lastPushAt: this.lastPushAt,
      latestId: this.nextId - 1,
    };
  }

  clear(): void {
    this.frames = [];
  }
}

export interface GstCaptureOptions {
  nodeId: number;
  width?: number;
  height?: number;
  fps?: number;
  jpegQuality?: number;
  gstBinary?: string;
  bus: FrameBus;
  /** Logical compositor size used for normalized-coordinate mapping. */
  logicalWidth?: number;
  logicalHeight?: number;
  onLog?: (line: string) => void;
  onExit?: (code: number | null, stderrTail: string) => void;
  /** Optional tap for every captured frame (used by the demo recorder). */
  onFrame?: (jpeg: Buffer) => void;
}

export interface CaptureStats {
  running: boolean;
  frames: number;
  bytes: number;
  startedAt: number;
  lastFrameAt: number;
  fps: number;
  stderrTail: string;
}

export class GstPipeWireCapture {
  private child: ChildProcess | null = null;
  private running = false;
  private frames = 0;
  private bytes = 0;
  private startedAt = 0;
  private lastFrameAt = 0;
  private stderrTail = "";
  private stdbuf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  readonly bus: FrameBus;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly nodeId: number;

  constructor(private readonly opts: GstCaptureOptions) {
    this.bus = opts.bus;
    this.nodeId = opts.nodeId;
    this.width = opts.width ?? 1280;
    this.height = opts.height ?? 800;
    this.fps = opts.fps ?? 4;
  }

  pipelineArgs(): string[] {
    return [
      "-q",
      "pipewiresrc",
      `path=${this.nodeId}`,
      "always-copy=true",
      "!",
      "videoconvert",
      "!",
      "videoscale",
      "!",
      "videorate",
      "!",
      `video/x-raw,width=${this.width},height=${this.height},framerate=${this.fps}/1`,
      "!",
      "jpegenc",
      `quality=${this.opts.jpegQuality ?? 75}`,
      "!",
      "fdsink",
      "fd=1",
    ];
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.bus.lastCaptureStartedAt = this.startedAt;
    const binary = this.opts.gstBinary ?? "gst-launch-1.0";
    const child = spawn(binary, this.pipelineArgs(), { stdio: ["ignore", "pipe", "pipe"], env: sanitizedChildEnv() });
    this.child = child;

    child.stdout?.on("data", (chunk: Buffer) => {
      const combined = this.stdbuf.length ? Buffer.concat([this.stdbuf, chunk]) : chunk;
      this.stdbuf = extractJpegs(combined, (jpeg) => {
        this.frames += 1;
        this.bytes += jpeg.length;
        this.lastFrameAt = Date.now();
        this.bus.push(jpeg, this.width, this.height, {
          width: this.opts.logicalWidth ?? this.width,
          height: this.opts.logicalHeight ?? this.height,
        });
        try {
          this.opts.onFrame?.(jpeg);
        } catch {
          /* recorder errors must never stop capture */
        }
      });
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-3000);
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line.trim()) this.opts.onLog?.(line.trim());
      }
    });

    child.on("error", (err) => {
      this.running = false;
      this.stderrTail = (this.stderrTail + `\nspawn error: ${err.message}`).slice(-3000);
      this.opts.onExit?.(null, this.stderrTail);
    });

    child.on("exit", (code) => {
      this.running = false;
      this.child = null;
      this.opts.onExit?.(code, this.stderrTail);
    });
  }

  stats(): CaptureStats {
    const elapsed = Math.max(1, (this.lastFrameAt || this.startedAt) - this.startedAt) / 1000;
    return {
      running: this.running,
      frames: this.frames,
      bytes: this.bytes,
      startedAt: this.startedAt,
      lastFrameAt: this.lastFrameAt,
      fps: this.frames / elapsed,
      stderrTail: this.stderrTail,
    };
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.running = false;
    this.child = null;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(killTimer);
        resolve();
      };
      child.once("exit", done);
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        resolve();
      }, 700);
    });
  }
}
