/**
 * Lightweight OCR fallback helpers for the `find` tool when AT-SPI has no
 * match and the optional `tesseract` binary is installed. Pure parsing/matching
 * functions are exported for tests; the Electron main process only spawns
 * tesseract when it exists on PATH.
 */
export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  conf: number;
}

export interface OcrGridHit {
  n: number;
  name: string;
  role: string;
  source: "ocr";
  click_x: number;
  click_y: number;
  box: number[];
}

function num(v: string): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Parse `tesseract ... tsv` output into word boxes with confidence >= 25. */
export function parseTesseractTsv(tsv: string): OcrWord[] {
  const lines = String(tsv || "").split(/\r?\n/);
  const out: OcrWord[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 12) continue;
    if (num(cols[0]) !== 5) continue;
    const text = cols.slice(11).join("\t").trim();
    if (!text) continue;
    const conf = num(cols[10]);
    if (conf < 25) continue;
    const width = num(cols[8]);
    const height = num(cols[9]);
    if (width < 3 || height < 3) continue;
    out.push({ text, x: num(cols[6]), y: num(cols[7]), width, height, conf });
  }
  return out;
}

function queryTokens(query: string): string[] {
  return (String(query || "").toLowerCase().match(/[a-z0-9]+/g) || []).filter(Boolean);
}

/** Rank OCR words against a fuzzy name query. */
export function matchOcrWords(words: OcrWord[], query: string, limit = 6): Array<OcrWord & { score: number }> {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const scored: Array<OcrWord & { score: number }> = [];
  for (const w of words) {
    const ww = (w.text.toLowerCase().match(/[a-z0-9]+/g) || []).filter(Boolean);
    if (!ww.length) continue;
    let hit = 0;
    for (const t of tokens) {
      if (ww.some((x) => x === t || (t.length > 2 && (x.startsWith(t) || t.startsWith(x))))) hit += 1;
    }
    const phrase = ww.join(" ");
    const queryPhrase = tokens.join(" ");
    const exact = phrase === queryPhrase || ww.some((x) => x === queryPhrase);
    if (!hit && !exact) continue;
    const score = hit * 10 + (exact ? 20 : 0) + Math.min(5, Math.max(0, Math.round(w.conf / 25)));
    scored.push({ ...w, score });
  }
  scored.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x);
  return scored.slice(0, limit);
}

function clampGrid(v: number): number {
  return Math.max(0, Math.min(1000, Math.round(v * 1000)));
}

/** Convert OCR words into 0..1000 grid boxes/click points like AT-SPI hits. */
export function ocrWordsToGrid(
  words: Array<OcrWord & { score?: number }>,
  geom: { width: number; height: number; offsetX: number; offsetY: number },
): OcrGridHit[] {
  if (geom.width <= 0 || geom.height <= 0) return [];
  const out: OcrGridHit[] = [];
  for (const w of words) {
    const box = [
      clampGrid((w.x - geom.offsetX) / geom.width),
      clampGrid((w.y - geom.offsetY) / geom.height),
      clampGrid((w.x - geom.offsetX + w.width) / geom.width),
      clampGrid((w.y - geom.offsetY + w.height) / geom.height),
    ];
    if (box[2] <= box[0] || box[3] <= box[1]) continue;
    out.push({
      n: out.length + 1,
      name: w.text.slice(0, 80),
      role: "ocr text",
      source: "ocr",
      click_x: clampGrid((w.x - geom.offsetX + w.width / 2) / geom.width),
      click_y: clampGrid((w.y - geom.offsetY + w.height / 2) / geom.height),
      box,
    });
  }
  return out;
}
