/**
 * Cell duration budget: one timed sample is a batch, so maxDurationMs must cover
 * requestedN × sampleMs. Used before the timed loop (warmup estimate or explicit CLI).
 */

export type BudgetStatus = "ok" | "would_truncate" | "unknown";

export type CellBudgetInput = {
  /** Requested timed samples (iterations). */
  requestedN: number;
  /** Per-cell wall-time budget for the timed loop. */
  maxDurationMs: number;
  /**
   * Expected wall time of one timed sample (one batch), in ms.
   * Null / non-positive / non-finite means the cost could not be verified
   * (coarse timer, missing warmup, etc.).
   */
  sampleMs: number | null;
  /** Optional cell key for messages (e.g. dom-5000). */
  key?: string;
};

export type CellBudgetAssessment = {
  key?: string;
  requestedN: number;
  maxDurationMs: number;
  /** Null when status is unknown. */
  sampleMs: number | null;
  /** How many samples fit in the budget (floor). Null when unknown. */
  fitN: number | null;
  /** requestedN × sampleMs. Null when unknown. */
  expectedTimedMs: number | null;
  status: BudgetStatus;
  wouldTruncate: boolean;
  unknown: boolean;
  /** True when continuing requires --allow-truncation (truncate or unverified). */
  requiresAllowTruncation: boolean;
  /** Non-null when wouldTruncate or unknown. */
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
 * Estimate one sample's wall time from full-batch warmup/estimate timings.
 * Each entry is the wall time of `batchSize` ops (not a single op).
 */
export function estimateSampleMsFromBatchWalls(batchWallMs: readonly number[]): number {
  if (batchWallMs.length === 0) {
    throw new Error("estimateSampleMsFromBatchWalls: no batch timings");
  }
  return median(batchWallMs);
}

function cellLabel(key?: string): string {
  return key ? `cell ${key}` : "cell";
}

/** Assess whether requestedN can fit inside maxDurationMs at the given sample cost. */
export function assessCellBudget(input: CellBudgetInput): CellBudgetAssessment {
  const label = cellLabel(input.key);
  const requestedN = input.requestedN;
  const maxDurationMs = input.maxDurationMs;
  const raw = input.sampleMs;

  if (raw === null || raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    const warning =
      `${label} budget: cannot verify sample cost ` +
      `(coarse timer, missing warmup, or non-positive estimate); ` +
      `pass --sample-cost-ms or --allow-truncation`;
    return {
      ...(input.key ? { key: input.key } : {}),
      requestedN,
      maxDurationMs,
      sampleMs: null,
      fitN: null,
      expectedTimedMs: null,
      status: "unknown",
      wouldTruncate: false,
      unknown: true,
      requiresAllowTruncation: true,
      warning,
    };
  }

  const sampleMs = raw;
  const fitN = Math.max(0, Math.floor(maxDurationMs / sampleMs));
  const expectedTimedMs = requestedN * sampleMs;
  const wouldTruncate = fitN < requestedN;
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
    status: wouldTruncate ? "would_truncate" : "ok",
    wouldTruncate,
    unknown: false,
    requiresAllowTruncation: wouldTruncate,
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

export type PlanCell = { key: string; sampleMs: number | null };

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

/** True when any assessment needs --allow-truncation to proceed. */
export function budgetRequiresAllowTruncation(
  assessments: readonly CellBudgetAssessment[],
): boolean {
  return assessments.some((a) => a.requiresAllowTruncation);
}
