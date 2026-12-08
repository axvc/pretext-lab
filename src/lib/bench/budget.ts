/**
 * Cell duration budget: one timed sample is a batch, so maxDurationMs must cover
 * requestedN × sampleMs. Used before the timed loop (warmup estimate or explicit CLI).
 */

export type CellBudgetInput = {
  /** Requested timed samples (iterations). */
  requestedN: number;
  /** Per-cell wall-time budget for the timed loop. */
  maxDurationMs: number;
  /** Expected wall time of one timed sample (one batch), in ms. */
  sampleMs: number;
  /** Optional cell key for messages (e.g. dom-5000). */
  key?: string;
};

export type CellBudgetAssessment = {
  key?: string;
  requestedN: number;
  maxDurationMs: number;
  sampleMs: number;
  /** How many samples fit in the budget (floor). */
  fitN: number;
  /** requestedN × sampleMs */
  expectedTimedMs: number;
  wouldTruncate: boolean;
  /** Non-null when wouldTruncate. */
  warning: string | null;
};

/** Median of a non-empty numeric list. */
export function median(values: readonly number[]): number {
  if (values.length === 0) {
    throw new Error("median: empty input");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Estimate one sample's wall time from per-op warmup timings.
 * Warmup measures single ops; a timed sample runs `batchSize` ops.
 */
export function estimateSampleMsFromWarmup(
  warmupOpMs: readonly number[],
  batchSize: number,
): number {
  if (warmupOpMs.length === 0) {
    throw new Error("estimateSampleMsFromWarmup: no warmup timings");
  }
  if (!Number.isFinite(batchSize) || batchSize < 1) {
    throw new Error(`estimateSampleMsFromWarmup: invalid batchSize ${batchSize}`);
  }
  return median(warmupOpMs) * batchSize;
}

/** Assess whether requestedN can fit inside maxDurationMs at the given sample cost. */
export function assessCellBudget(input: CellBudgetInput): CellBudgetAssessment {
  const sampleMs = Number.isFinite(input.sampleMs) ? Math.max(0, input.sampleMs) : 0;
  const requestedN = input.requestedN;
  const maxDurationMs = input.maxDurationMs;
  const fitN =
    sampleMs <= 0
      ? requestedN
      : Math.max(0, Math.floor(maxDurationMs / sampleMs));
  const expectedTimedMs = requestedN * sampleMs;
  const wouldTruncate = fitN < requestedN;
  const label = input.key ? `cell ${input.key}` : "cell";
  const warning = wouldTruncate
    ? `${label} budget: requested n=${requestedN} needs ~${expectedTimedMs.toFixed(0)}ms ` +
      `at ${sampleMs.toFixed(2)}ms/sample, but maxDurationMs=${maxDurationMs} fits only n=${fitN}`
    : null;
  return {
    ...(input.key ? { key: input.key } : {}),
    requestedN,
    maxDurationMs,
    sampleMs,
    fitN,
    expectedTimedMs,
    wouldTruncate,
    warning,
  };
}

/**
 * Parse `--sample-cost-ms` CLI value: `dom-5000=270,canvas-5000=40`
 * (milliseconds per timed sample / batch).
 */
export function parseSampleCostMs(raw: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!raw || raw.trim() === "") return out;
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const eq = token.indexOf("=");
    if (eq <= 0) {
      throw new Error(
        `invalid --sample-cost-ms entry "${token}"; expected key=ms (e.g. dom-5000=270)`,
      );
    }
    const key = token.slice(0, eq).trim();
    const ms = Number(token.slice(eq + 1).trim());
    if (!key || !Number.isFinite(ms) || ms < 0) {
      throw new Error(`invalid --sample-cost-ms entry "${token}"; ms must be a non-negative number`);
    }
    out.set(key, ms);
  }
  return out;
}

export type PlanCell = { key: string; sampleMs: number };

/** Assess a campaign plan against explicit per-cell sample costs. */
export function assessPlanBudgets(
  cells: readonly PlanCell[],
  requestedN: number,
  maxDurationMs: number,
): CellBudgetAssessment[] {
  return cells.map((cell) =>
    assessCellBudget({
      key: cell.key,
      requestedN,
      maxDurationMs,
      sampleMs: cell.sampleMs,
    }),
  );
}
