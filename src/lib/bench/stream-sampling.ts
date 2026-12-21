/**
 * Stream sampling policy (AXV-799).
 *
 * One cell is one pass over an N-token stream. One timed sample is the cost of
 * appending a single token and recomputing the bubble height (batchSize: 1).
 * samples[i] is the wall time of token index i; the cell is not re-run for
 * percentile depth the way bulk re-measures the same N paragraphs.
 *
 * Frame-budget exceedances count tokens slower than STREAM_FRAME_BUDGET_MS
 * (16.67 ms at 60 Hz). Cumulative stream cost is the sum of per-token samples.
 */

export const STREAM_BATCH_SIZE = 1 as const;

/** 60 Hz frame budget in milliseconds. */
export const STREAM_FRAME_BUDGET_MS = 1000 / 60;

/** Soft ceiling for a whole stream cell (timed samples + yields). */
export const STREAM_CELL_WALL_CAP_MS = 60_000;

/** Headroom over expected timed wall when sizing maxDurationMs. */
export const STREAM_BUDGET_SAFETY = 1.15;

/** Floor so tiny N never falls below the Exp 01 default. */
export const STREAM_BUDGET_FLOOR_MS = 5_000;

/** Per-token soft contribution to the budget floor (ms). */
export const STREAM_BUDGET_PER_TOKEN_MS = 5;

/** Inflate estimated token cost when sizing the timed budget. */
export const STREAM_TOKEN_PLANNING_MARGIN = 1.05;

export type ResolveStreamBudgetInput = {
  tokenCount: number;
  estimatedTokenMs: number | null;
  /** Explicit override (CLI / smoke). Skips automatic raise. */
  overrideMs?: number;
};

/**
 * Raise the timed-loop budget so an N-token stream is not clipped by the 5 s
 * Exp 01 default, then clamp to STREAM_CELL_WALL_CAP_MS. Overrides may lower
 * the budget for smoke; they cannot raise it past the wall cap.
 */
export function resolveStreamDurationBudget(input: ResolveStreamBudgetInput): number {
  if (input.overrideMs !== undefined) {
    if (!Number.isFinite(input.overrideMs) || input.overrideMs <= 0) {
      throw new Error(
        `resolveStreamDurationBudget: overrideMs must be positive, got ${input.overrideMs}`,
      );
    }
    return Math.min(input.overrideMs, STREAM_CELL_WALL_CAP_MS);
  }

  const nFloor = Math.max(
    STREAM_BUDGET_FLOOR_MS,
    Math.min(input.tokenCount * STREAM_BUDGET_PER_TOKEN_MS, STREAM_CELL_WALL_CAP_MS),
  );

  const token = input.estimatedTokenMs;
  let raised: number;
  if (token === null || token === undefined || !Number.isFinite(token) || token <= 0) {
    // Unknown cost: room for N tokens at a conservative 2 ms/token guess.
    raised = Math.max(
      nFloor,
      Math.ceil(input.tokenCount * 2 * STREAM_BUDGET_SAFETY),
    );
  } else {
    raised = Math.max(
      nFloor,
      Math.ceil(input.tokenCount * token * STREAM_TOKEN_PLANNING_MARGIN * STREAM_BUDGET_SAFETY),
    );
  }
  return Math.min(raised, STREAM_CELL_WALL_CAP_MS);
}

/** Sum of per-token sample walls (ms). */
export function cumulativeStreamCost(timings: readonly number[]): number {
  let sum = 0;
  for (const t of timings) sum += t;
  return sum;
}

/**
 * Count tokens whose append+layout wall exceeds the frame budget.
 * Strictly greater than: a sample of exactly 16.67 ms is still inside budget.
 */
export function countFrameBudgetExceedances(
  timings: readonly number[],
  budgetMs: number = STREAM_FRAME_BUDGET_MS,
): number {
  let count = 0;
  for (const t of timings) {
    if (t > budgetMs) count += 1;
  }
  return count;
}

/** Token indexes matching samples[i] (0-based). */
export function streamTokenIndexes(nSamples: number): number[] {
  if (!Number.isInteger(nSamples) || nSamples < 0) {
    throw new Error(`streamTokenIndexes: nSamples must be a non-negative integer, got ${nSamples}`);
  }
  return Array.from({ length: nSamples }, (_, i) => i);
}
