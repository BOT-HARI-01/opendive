/**
 * Synthetic frame providers for virtual runs, UI dry-runs, and tests.
 */
import { execFileSync } from "node:child_process";
import { minimalChildEnv } from "./scrub";
import type { Frame } from "../types";
import type { FrameProvider } from "./session";

const TINY_FALLBACK_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

export function syntheticFrame(width = 1280, height = 800): Frame {
  let jpeg: Buffer;
  try {
    jpeg = execFileSync(
      "ffmpeg",
      [
        "-loglevel", "error", "-f", "lavfi", "-i", `color=c=0x10161f:s=${width}x${height}`,
        "-frames:v", "1", "-q:v", "8", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
      ],
      { timeout: 5000, maxBuffer: 8 * 1024 * 1024, env: minimalChildEnv() },
    );
  } catch {
    jpeg = TINY_FALLBACK_JPEG;
  }
  const fallback = jpeg === TINY_FALLBACK_JPEG;
  return {
    id: 0,
    jpeg,
    width: fallback ? 1 : width,
    height: fallback ? 1 : height,
    capturedAt: Date.now(),
    logicalWidth: width,
    logicalHeight: height,
  };
}

/** Repeats one frame, assigning a new id each time the loop asks for a fresh observation. */
export class StaticFrameProvider implements FrameProvider {
  private frame: Frame;
  constructor(frame: Frame) {
    this.frame = frame;
  }
  latest(): Frame {
    return this.frame;
  }
  async waitForNext(_afterId: number | null, _timeoutMs?: number): Promise<Frame> {
    this.frame = { ...this.frame, id: this.frame.id + 1, capturedAt: Date.now() };
    return this.frame;
  }
  refresh(frame: Frame): void {
    this.frame = frame;
  }
}
