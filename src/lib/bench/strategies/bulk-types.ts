import type { PrepareOpts } from "./types";

/**
 * Bulk series names for Exp 02. Separate from the single-text StrategyName
 * (`dom` | `canvas` | `pretext`). `canvas` / `pretext` reuse the same labels;
 * `dom-batched` and `dom-thrashed` are bulk-only.
 */
export type BulkStrategyName = "dom-batched" | "dom-thrashed" | "canvas" | "pretext";

export const BULK_STRATEGY_NAMES: readonly BulkStrategyName[] = [
  "dom-batched",
  "dom-thrashed",
  "canvas",
  "pretext",
] as const;

export type BulkPreparedMeasurer = {
  /** Wall time of prepareForTexts (ms). Reported as prepareMs / setupMs. */
  prepareMs: number;
  /**
   * Lay out every prepared paragraph at `widthPx` and return heights in order.
   * One call is one bulk sample (batchSize: 1).
   */
  measureAll: (widthPx: number) => number[];
  teardown?: () => void;
};

export type BulkScenario = "first-render" | "re-layout";

export const BULK_SCENARIOS: readonly BulkScenario[] = ["first-render", "re-layout"] as const;

/**
 * Options for prepareForTexts. Extends the single-text PrepareOpts with the
 * bulk scenario so DOM strategies can attach differently for first-render
 * (attach / read / detach each sample) versus re-layout (attach once, then
 * width-change + read while attached).
 *
 * Keep this contract small: font + scenario only. Cache cold/warm is owned by
 * the session (clearCache before prepare), not by individual strategies.
 */
export type BulkPrepareOpts = PrepareOpts & {
  scenario?: BulkScenario;
};

/**
 * Bulk strategy contract. Not a parameter on the single-text Strategy:
 * prepareForTexts takes N paragraphs at once.
 */
export type BulkStrategy = {
  name: BulkStrategyName;
  prepareForTexts: (
    texts: string[],
    opts?: BulkPrepareOpts,
  ) => Promise<BulkPreparedMeasurer>;
};

/**
 * Cache mode for Exp 02 bulk cells (AXV-629). Default cold.
 *
 * Recorded on page config and each cell as `cacheState`. CLI / query may also
 * say `cache` / `--cache`; both resolve to this value.
 *
 * Cold vs warm invariants (session-owned; strategies do not take a cache opt):
 *
 * - **cold / pretext:** `clearCache()` runs immediately before that cell's
 *   `prepareForTexts`, so `segmentMetricCaches` starts empty. `prepareMs` is
 *   the cold-prepare cost. Timed layout samples reuse those prepared handles
 *   (handles keep widths after a later `clearCache`). Estimate/warmup after
 *   prepare must not call `clearCache` again in a way that forces a second
 *   cold prepare for the timed path when prepared state is handed off.
 * - **cold / canvas:** every `prepareForTexts` builds a fresh
 *   `Map<string, number>` (no module-level width cache).
 * - **cold / DOM:** Mac runner opens a fresh page before main bulk work so
 *   layout/style/font caches for the page start cold; in-page session does
 *   not reload between cells.
 * - **warm:** leave Pretext global caches, canvas Maps from prior work, and
 *   the browser tab as they are (matches `exp02-matrix-20261210`).
 */
export type BulkCacheState = "cold" | "warm";

export const BULK_CACHE_STATES: readonly BulkCacheState[] = ["cold", "warm"] as const;
