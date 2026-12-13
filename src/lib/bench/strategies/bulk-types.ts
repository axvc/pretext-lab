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
 * Cache cold/warm policy is owned by the session. The optional `wordWidths`
 * map is only for AXV-629 warm canvas reuse; cold must omit it.
 */
export type BulkPrepareOpts = PrepareOpts & {
  scenario?: BulkScenario;
  /**
   * AXV-629 warm canvas only: reuse this Map instead of allocating empty.
   * Cold prepares must omit this so each prepare gets a brand-new empty Map.
   * Teardown must not clear a shared map.
   */
  wordWidths?: Map<string, number>;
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
 * Cold vs warm invariants (session-owned):
 *
 * - **cold / pretext:** `clearCache()` immediately before that cell's timed
 *   `prepareForTexts`. No warming pass. `prepareMs` is true cold prepare.
 * - **cold / canvas:** every `prepareForTexts` allocates a brand-new empty
 *   `Map<string, number>`. No warming pass; never reuse a shared Map.
 * - **cold / DOM:** no warming pass; Mac runner fresh page before main work.
 * - **warm (all series):** run an **untimed** warming pass on this cell's
 *   texts/font **before** the timed `prepareForTexts`, so caches are populated
 *   when `prepareMs` is measured. Required for single-N fresh-page runs
 *   (`--n 1000`): leave-alone is not enough when there is no prior cell.
 *   - pretext: untimed prepare + teardown (no `clearCache`)
 *   - canvas: untimed prepare into a session Map, then timed prepare reuses it
 *   - DOM: untimed prepare + `measureAll(600)` + teardown
 *
 * Note: `exp02-matrix-20261210` is labeled `cacheState: "warm"` with the older
 * leave-alone semantics across a multi-N sweep on one page (later N cells
 * inherited Pretext/DOM warmth from earlier cells). The mini-study warm path
 * is explicit pre-warm so a lone N=1000 cell on a fresh page is actually warm.
 */
export type BulkCacheState = "cold" | "warm";

export const BULK_CACHE_STATES: readonly BulkCacheState[] = ["cold", "warm"] as const;
