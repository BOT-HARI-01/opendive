/**
 * Small fail-closed cache for AT-SPI coordinate-review boxes.
 *
 * The legacy planner calls coordinate review for every raw coordinate click.
 * The boxes are fetched once ahead of time (while the model is thinking) and
 * reused for the next review, so the click path does not wait for a fresh
 * AT-SPI query. Any loader failure, invalid payload, or abort returns an empty
 * list, which makes the review gate fall back to requiring confirmation.
 */
import type { Action } from "../types";

export interface CoordinateReviewBox {
  box: number[];
  name?: string;
  role?: string;
  window?: string;
  control?: string;
}

export type CoordinateReviewLoader = (signal: AbortSignal) => Promise<CoordinateReviewBox[]>;

export interface CoordinateReviewCacheOptions {
  /** How long a loaded box list stays fresh, ms. */
  ttlMs?: number;
  /** Maximum age after which an entry is discarded even between refreshes, ms. */
  staleMs?: number;
  /** Clock override for tests. */
  now?: () => number;
  /** Optional error reporter (never receives secrets beyond the loader error). */
  onError?: (error: unknown) => void;
}

export interface CoordinateReviewCache {
  /** Return cached boxes, or await a single shared load. Never rejects. */
  get(action: Action, signal?: AbortSignal): Promise<CoordinateReviewBox[]>;
  /** Start a background load when the cache is not fresh. Never rejects. */
  prefetch(): Promise<void>;
  /** Drop cached boxes and abort any in-flight load (call after a screen change). */
  invalidate(): void;
  /** Freshly cached boxes without starting a load, else null. */
  peek(): CoordinateReviewBox[] | null;
}

interface ReviewFlight {
  promise: Promise<CoordinateReviewBox[]>;
  controller: AbortController;
  generation: number;
  cancelled: boolean;
}

interface ReviewEntry {
  boxes: CoordinateReviewBox[];
  at: number;
  generation: number;
}

const DEFAULT_TTL_MS = 5000;
const DEFAULT_STALE_MS = 20_000;

function normalizeBoxes(input: unknown): CoordinateReviewBox[] {
  if (!Array.isArray(input)) throw new Error("coordinate review loader returned a non-array");
  const out: CoordinateReviewBox[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (!Array.isArray(item.box) || item.box.length !== 4) continue;
    const nums = item.box.map((value) => Number(value));
    if (nums.some((value) => !Number.isFinite(value))) continue;
    const clean: CoordinateReviewBox = { box: nums };
    for (const key of ["name", "role", "window", "control"] as const) {
      if (typeof item[key] === "string") clean[key] = item[key] as string;
    }
    out.push(clean);
  }
  return out;
}

export function createCoordinateReviewCache(
  loader: CoordinateReviewLoader,
  options: CoordinateReviewCacheOptions = {},
): CoordinateReviewCache {
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_TTL_MS);
  const staleMs = Math.max(ttlMs, options.staleMs ?? DEFAULT_STALE_MS);
  const now = options.now ?? Date.now;
  let generation = 0;
  let entry: ReviewEntry | null = null;
  let flight: ReviewFlight | null = null;

  function freshness(): number {
    if (!entry || entry.generation !== generation) return Number.POSITIVE_INFINITY;
    return now() - entry.at;
  }

  function startFlight(signal?: AbortSignal): ReviewFlight {
    const controller = new AbortController();
    const ownerGeneration = generation;
    const current: ReviewFlight = {
      controller,
      generation: ownerGeneration,
      cancelled: false,
      promise: Promise.resolve([]),
    };
    const onOwnerAbort = (): void => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener("abort", onOwnerAbort, { once: true });
    }
    current.promise = (async () => {
      try {
        if (controller.signal.aborted) return [];
        const boxes = normalizeBoxes(await loader(controller.signal));
        if (current.cancelled || current.generation !== generation || controller.signal.aborted) return [];
        entry = { boxes, at: now(), generation };
        return boxes;
      } catch (error) {
        if (!current.cancelled && !controller.signal.aborted && current.generation === generation) {
          try {
            options.onError?.(error);
          } catch {
            /* diagnostics must never break the gate */
          }
        }
        return [];
      } finally {
        signal?.removeEventListener("abort", onOwnerAbort);
        if (flight === current) flight = null;
      }
    })();
    flight = current;
    return current;
  }

  function waitForFlight(f: ReviewFlight, signal?: AbortSignal): Promise<CoordinateReviewBox[]> {
    if (!signal) return f.promise;
    if (signal.aborted) {
      f.controller.abort(signal.reason);
      return Promise.resolve([]);
    }
    return new Promise((resolve) => {
      let settled = false;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        f.controller.abort(signal.reason);
        resolve([]);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      f.promise.then((boxes) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(signal.aborted ? [] : boxes);
      });
    });
  }

  return {
    async get(_action: Action, signal?: AbortSignal): Promise<CoordinateReviewBox[]> {
      if (signal?.aborted) return [];
      const age = freshness();
      if (entry && age <= ttlMs && age <= staleMs) return [...entry.boxes];
      if (entry && age > staleMs) entry = null;
      const current = flight && !flight.cancelled && flight.generation === generation ? flight : startFlight(signal);
      return waitForFlight(current, signal);
    },

    async prefetch(): Promise<void> {
      if (freshness() <= ttlMs) return;
      const current = flight && !flight.cancelled && flight.generation === generation ? flight : startFlight();
      await current.promise;
    },

    invalidate(): void {
      generation += 1;
      entry = null;
      if (flight) {
        flight.cancelled = true;
        flight.controller.abort();
        flight = null;
      }
    },

    peek(): CoordinateReviewBox[] | null {
      const age = freshness();
      if (!entry || age > ttlMs || age > staleMs) return null;
      return [...entry.boxes];
    },
  };
}
