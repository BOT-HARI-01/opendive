export interface FrameDiff {
  /** Mean absolute luminance difference 0..255. */
  mean: number;
  /** Fraction of pixels whose luminance changed by more than the threshold. */
  fraction: number;
  /** True when the change is real screen activity, not just a cursor or caret. */
  changed: boolean;
  /** Bounding box of changed pixels in thumbnail coordinates. */
  box: { x: number; y: number; w: number; h: number } | null;
}

/**
 * Compare two grayscale thumbnails (row-major, 0..255). Mirrors the idea used
 * by Freefall's capture gate: a moved cursor, a blinking caret or JPEG noise
 * changes a few pixels and must not count as "the screen changed", while a new
 * window, tab strip, page or dialog changes a meaningful area.
 */
export function diffGray(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
  threshold = 24,
): FrameDiff {
  const pixels = Math.min(width * height, a.length, b.length);
  if (pixels <= 0 || a.length !== b.length) {
    return { mean: 255, fraction: 1, changed: true, box: { x: 0, y: 0, w: width, h: height } };
  }
  let sum = 0;
  let changedPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < pixels; i += 1) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > threshold) {
      changedPixels += 1;
      const x = i % width;
      const y = (i / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const mean = sum / pixels;
  const fraction = changedPixels / pixels;
  // Same scale as Freefall's change gate (~1.5 mean on a 96x60 thumbnail is
  // too strict for small regions; accept either a compact real region or a
  // broad low-contrast change).
  const changed = mean >= 0.5 || fraction >= 0.0025;
  const box = maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
  return { mean, fraction, changed, box };
}

/**
 * Compare only the region around a normalized (0..1000) target point, used to
 * reject a click whose target changed since the frame the model saw. A cursor
 * overlay moving a few pixels does not count; a vanished/replaced control does.
 */
export function roiDiff(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
  nx: number,
  ny: number,
  radius = 40,
  threshold = 24,
): FrameDiff {
  if (a.length !== b.length || width <= 0 || height <= 0) {
    return { mean: 255, fraction: 1, changed: true, box: { x: 0, y: 0, w: width, h: height } };
  }
  const halfW = Math.max(1, Math.round((width * radius) / 1000));
  const halfH = Math.max(1, Math.round((height * radius) / 1000));
  const cx = Math.round((Math.min(1000, Math.max(0, nx)) / 1000) * width);
  const cy = Math.round((Math.min(1000, Math.max(0, ny)) / 1000) * height);
  const x0 = Math.max(0, cx - halfW);
  const x1 = Math.min(width - 1, cx + halfW);
  const y0 = Math.max(0, cy - halfH);
  const y1 = Math.min(height - 1, cy + halfH);
  let sum = 0;
  let changed = 0;
  let pixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const i = y * width + x;
      const d = Math.abs(a[i] - b[i]);
      sum += d;
      pixels += 1;
      if (d > threshold) {
        changed += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!pixels) return { mean: 0, fraction: 0, changed: false, box: null };
  const mean = sum / pixels;
  const fraction = changed / pixels;
  return {
    mean,
    fraction,
    changed: mean >= 20 || fraction >= 0.35,
    box: maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null,
  };
}
