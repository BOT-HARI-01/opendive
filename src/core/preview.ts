/**
 * Approval preview helpers: crop the latest live frame around the target
 * point/box, scale it to a compact patch for the bar, and project the target
 * highlight rectangle into preview coordinates. Pure geometry lives here;
 * Electron supplies the image codec (nativeImage) through `PreviewImageOps`.
 */
import type { Action } from "../types";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PreviewTarget {
  /** Normalized 0..1000 target point. */
  x?: number | null;
  y?: number | null;
  /** Normalized 0..1000 target box [x1, y1, x2, y2]. */
  box?: number[] | null;
  /** Optional short label shown under the preview. */
  label?: string;
}

export interface PreviewPlan {
  crop: Rect;
  /** Highlight rectangle in preview pixels. */
  highlight: Rect;
  width: number;
  height: number;
}

export interface PreviewImageOps {
  size(jpeg: Buffer): { width: number; height: number } | null;
  /** Crop in source pixel coordinates. */
  crop(jpeg: Buffer, rect: Rect): Buffer | null;
  resize(jpeg: Buffer, width: number, height: number): Buffer | null;
  /** Encode as a JPEG data URL. */
  encodeJpeg(jpeg: Buffer, quality: number): string | null;
}

export interface ApprovalPreview {
  dataUrl: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  crop: Rect;
  highlight: Rect;
  label?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizedBox(target: PreviewTarget): { x1: number; y1: number; x2: number; y2: number } | null {
  const box = target.box;
  if (Array.isArray(box) && box.length >= 4) {
    const nums = box.slice(0, 4).map(Number);
    if (nums.every((n) => Number.isFinite(n))) {
      const x1 = clamp(Math.min(nums[0], nums[2]), 0, 1000);
      const x2 = clamp(Math.max(nums[0], nums[2]), 0, 1000);
      const y1 = clamp(Math.min(nums[1], nums[3]), 0, 1000);
      const y2 = clamp(Math.max(nums[1], nums[3]), 0, 1000);
      if (x2 - x1 >= 1 && y2 - y1 >= 1) return { x1, y1, x2, y2 };
    }
  }
  if (typeof target.x === "number" && typeof target.y === "number" && Number.isFinite(target.x) && Number.isFinite(target.y)) {
    const x = clamp(target.x, 0, 1000);
    const y = clamp(target.y, 0, 1000);
    return { x1: x, y1: y, x2: x, y2: y };
  }
  return null;
}

/**
 * Plan the crop and highlight for a compact 16:9 preview patch.
 * The crop is centered on the target with padding so the control's context
 * stays visible; both the crop and highlight are clamped to the frame.
 */
export function planApprovalPreview(
  frame: { width: number; height: number },
  target: PreviewTarget,
  patchWidth = 320,
): PreviewPlan | null {
  const sourceW = Math.round(Number(frame.width));
  const sourceH = Math.round(Number(frame.height));
  const outW = Math.round(patchWidth);
  if (!(sourceW >= 16) || !(sourceH >= 16) || !(outW >= 64)) return null;
  const outH = Math.max(36, Math.round((outW * sourceH) / sourceW));
  const norm = normalizedBox(target);
  if (!norm) return null;
  const isBox = norm.x2 > norm.x1 && norm.y2 > norm.y1;
  const fx1 = (norm.x1 / 1000) * sourceW;
  const fy1 = (norm.y1 / 1000) * sourceH;
  const fx2 = (norm.x2 / 1000) * sourceW;
  const fy2 = (norm.y2 / 1000) * sourceH;
  const focusW = Math.max(1, fx2 - fx1);
  const focusH = Math.max(1, fy2 - fy1);
  const focusCx = (fx1 + fx2) / 2;
  const focusCy = (fy1 + fy2) / 2;

  // Keep the preview compact: enough context around the target, not the
  // whole screen. For point targets use a fixed fraction of the frame.
  const aspect = outW / outH;
  let cropW = isBox ? Math.max(focusW * 2.6, sourceW * 0.24) : Math.max(sourceW * 0.28, 160);
  cropW = Math.min(cropW, sourceW, sourceH * aspect);
  let cropH = cropW / aspect;
  if (cropH > sourceH) {
    cropH = sourceH;
    cropW = cropH * aspect;
  }
  cropW = Math.max(8, Math.min(sourceW, Math.round(cropW)));
  cropH = Math.max(8, Math.min(sourceH, Math.round(cropH)));
  const cropX = Math.round(clamp(focusCx - cropW / 2, 0, sourceW - cropW));
  const cropY = Math.round(clamp(focusCy - cropH / 2, 0, sourceH - cropH));
  const crop: Rect = { x: cropX, y: cropY, w: cropW, h: cropH };

  const scaleX = outW / cropW;
  const scaleY = outH / cropH;
  let highlight: Rect;
  if (isBox) {
    const ix1 = clamp(fx1, crop.x, crop.x + crop.w);
    const iy1 = clamp(fy1, crop.y, crop.y + crop.h);
    const ix2 = clamp(fx2, crop.x, crop.x + crop.w);
    const iy2 = clamp(fy2, crop.y, crop.y + crop.h);
    let hx = Math.round((ix1 - crop.x) * scaleX) - 2;
    let hy = Math.round((iy1 - crop.y) * scaleY) - 2;
    let hw = Math.round((ix2 - ix1) * scaleX) + 4;
    let hh = Math.round((iy2 - iy1) * scaleY) + 4;
    hw = Math.max(8, Math.min(outW, hw));
    hh = Math.max(8, Math.min(outH, hh));
    hx = Math.round(clamp(hx, 0, outW - hw));
    hy = Math.round(clamp(hy, 0, outH - hh));
    highlight = { x: hx, y: hy, w: hw, h: hh };
  } else {
    const size = 18;
    const px = Math.round((fx1 - crop.x) * scaleX);
    const py = Math.round((fy1 - crop.y) * scaleY);
    const hx = Math.round(clamp(px - size / 2, 0, outW - size));
    const hy = Math.round(clamp(py - size / 2, 0, outH - size));
    highlight = { x: hx, y: hy, w: size, h: size };
  }
  return { crop, highlight, width: outW, height: outH };
}

export interface BuildPreviewOptions {
  patchWidth?: number;
  quality?: number;
  maxDataUrlLength?: number;
}

/** Build a compact data-URL preview using an injected image codec. */
export function buildApprovalPreview(
  ops: PreviewImageOps,
  jpeg: Buffer,
  target: PreviewTarget,
  opts: BuildPreviewOptions = {},
): ApprovalPreview | null {
  if (!Buffer.isBuffer(jpeg) || jpeg.length === 0) return null;
  let size: { width: number; height: number } | null = null;
  try {
    size = ops.size(jpeg);
  } catch {
    return null;
  }
  if (!size) return null;
  const plan = planApprovalPreview(size, target, opts.patchWidth ?? 320);
  if (!plan) return null;
  try {
    const cropped = ops.crop(jpeg, plan.crop);
    if (!cropped || cropped.length === 0) return null;
    const resized = ops.resize(cropped, plan.width, plan.height);
    if (!resized || resized.length === 0) return null;
    const dataUrl = ops.encodeJpeg(resized, opts.quality ?? 60);
    if (!dataUrl || !/^data:image\/jpeg;base64,/.test(dataUrl)) return null;
    const maxLen = opts.maxDataUrlLength ?? 300_000;
    if (dataUrl.length > maxLen) return null;
    const label = target.label ? String(target.label).replace(/\s+/g, " ").trim().slice(0, 48) : "";
    return {
      dataUrl,
      width: plan.width,
      height: plan.height,
      sourceWidth: size.width,
      sourceHeight: size.height,
      crop: plan.crop,
      highlight: plan.highlight,
      ...(label ? { label } : {}),
    };
  } catch {
    return null;
  }
}

/** Extract preview target coordinates/label from an action. */
export function previewTargetForAction(action: Action, label?: string): PreviewTarget | null {
  if (action.type === "click" || action.type === "double_click" || action.type === "right_click") {
    const box = Array.isArray(action.box) && action.box.length >= 4 ? action.box : null;
    if (box || (typeof action.x === "number" && typeof action.y === "number")) {
      return {
        x: action.x,
        y: action.y,
        box,
        label: label || action.target || action.summary || undefined,
      };
    }
  }
  if (action.type === "drag" && typeof action.from_x === "number" && typeof action.from_y === "number") {
    return { x: action.from_x, y: action.from_y, label: label || "drag" };
  }
  return null;
}
