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

/**
 * Bulk strategy contract. Not a parameter on the single-text Strategy —
 * prepareForTexts takes N paragraphs at once.
 */
export type BulkStrategy = {
  name: BulkStrategyName;
  prepareForTexts: (texts: string[], opts?: PrepareOpts) => Promise<BulkPreparedMeasurer>;
};

export type BulkScenario = "first-render" | "re-layout";

export const BULK_SCENARIOS: readonly BulkScenario[] = ["first-render", "re-layout"] as const;
