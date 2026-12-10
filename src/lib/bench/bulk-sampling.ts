import { PERCENTILE_POLICY } from "../results/policy";

/**
 * Bulk sampling policy (AXV-522 / AXV-526 / AXV-758 / AXV-764).
 *
 * One timed sample is one pass over N paragraphs (batchSize: 1). Depth is a
 * function of estimated pass cost and the cell budget, not of N alone:
 *
 * - deep (≥500): earns p50 / p95 / p99
 * - shallow (≥100): earns p50 / p95
 * - capped: whatever fits the budget (may earn only p50)
 *
 * The Exp 01 default maxDurationMs (5 s) truncates large-N cells; bulk raises
 * the budget from N and the estimated pass cost, then still applies AXV-757
 * warn / refuse via assessCellBudget.
 *
 * AXV-523 / AXV-758 / AXV-764 / AXV-766: a cell that cannot collect its planned
 * n inside BULK_NON_CONVERGENCE_MS (30 s of totalTimedMs) records
 * didNotConverge. Completing the planned n is convergence even if totalTimedMs
 * slightly overshoots. Untimed restore / establish / yield are capped
 * separately by BULK_CELL_WALL_CAP_MS (60 s). resolveBulkDurationBudget never
 * returns more than the timed ceiling (overrides may only lower it).
 */

export const BULK_BATCH_SIZE = 1 as const;

/** Target n that earns p99 under PERCENTILE_POLICY. */
export const BULK_DEEP_TARGET_N = PERCENTILE_POLICY.p99MinN;

/** Target n that earns p95 under PERCENTILE_POLICY. */
export const BULK_SHALLOW_TARGET_N = PERCENTILE_POLICY.p95MinN;

/**
 * Timed sample budget for a bulk cell (AXV-523 DoD / AXV-758 / AXV-764).
 * Applies to accumulated timed sample time (`totalTimedMs` / runBench
 * `maxDurationMs`), not to untimed restore / yield / establish wall.
 *
 * A cell that stops with fewer than its planned samples inside this timed
 * budget records `didNotConverge` with `stopReason: "timed-budget"`.
 */
export const BULK_NON_CONVERGENCE_MS = 30_000;

/**
 * Inflate estimated pass cost when sizing target n (AXV-766).
 * Planner p50 underestimates mean pass time slightly, so floor(budget / p50)
 * can plan an n whose sum overshoots the timed budget by a fraction of a
 * percent. Sizing from p50 * this margin keeps planned samples inside budget
 * without changing deep (≥500) / shallow (≥100) preference when those still fit.
 */
export const BULK_PASS_PLANNING_MARGIN = 1.05;

/**
 * Hard cell wall-clock cap (AXV-764). Covers pre-timing measurement work
 * (re-layout establish + estimate/warmup, including afterSample restore) and
 * the timed sampling loop. Restore is outside each sample timer (not charged
 * to `totalTimedMs`) but still advances this wall. Named next to the timed
 * budget so the two limits stay obvious at the call site.
 *
 * Hitting this cap records `didNotConverge` with `stopReason: "wall-cap"`.
 */
export const BULK_CELL_WALL_CAP_MS = 60_000;

/** Soft ceiling: prefer deep only when deep work finishes within this window. */
export const BULK_DEEP_COMFORT_MS = 60_000;

/** Headroom over expected timed wall time when raising the budget. */
export const BULK_BUDGET_SAFETY = 1.15;

/** Floor so tiny N never falls below the Exp 01 default. */
export const BULK_BUDGET_FLOOR_MS = 5_000;

/** Per-paragraph soft contribution to the budget floor (ms). */
export const BULK_BUDGET_PER_PARAGRAPH_MS = 50;

/** Explicit cell error name when a cell records non-convergence with no summary. */
export const BULK_DID_NOT_CONVERGE_ERROR = "DidNotConverge" as const;

export const BULK_DID_NOT_CONVERGE_MESSAGE =
  `did not converge within timed ${BULK_NON_CONVERGENCE_MS / 1000} s / wall ${BULK_CELL_WALL_CAP_MS / 1000} s`;

export type BulkCellStopReason = "timed-budget" | "wall-cap";

export type BulkSamplingTier = "deep" | "shallow" | "capped" | "unknown";

export type BulkSamplingChoice = {
  /** Requested timed passes (iterations). */
  targetN: number;
  tier: BulkSamplingTier;
  /** True when targetN is deep or shallow and fits the given budget. */
  fitsBudget: boolean;
};

export type ChooseBulkSamplingInput = {
  /** Estimated wall time of one measureAll pass (ms). Null = cannot verify. */
  estimatedPassMs: number | null;
  /** Cell timed-loop budget (ms). */
  budgetMs: number;
};

/**
 * Choose sampling depth from estimated pass cost and budget.
 * Prefer deep when it fits; else shallow; else floor(budget / (passMs * margin)).
 */
export function chooseBulkSamplingTier(input: ChooseBulkSamplingInput): BulkSamplingChoice {
  const { estimatedPassMs, budgetMs } = input;

  if (
    estimatedPassMs === null ||
    estimatedPassMs === undefined ||
    !Number.isFinite(estimatedPassMs) ||
    estimatedPassMs <= 0
  ) {
    return {
      targetN: BULK_DEEP_TARGET_N,
      tier: "unknown",
      fitsBudget: false,
    };
  }

  // Plan against a slightly pessimistic pass cost so mean-above-p50 runs still
  // finish the planned n inside the timed budget (AXV-766).
  const planningPassMs = estimatedPassMs * BULK_PASS_PLANNING_MARGIN;

  if (BULK_DEEP_TARGET_N * planningPassMs <= budgetMs) {
    return { targetN: BULK_DEEP_TARGET_N, tier: "deep", fitsBudget: true };
  }
  if (BULK_SHALLOW_TARGET_N * planningPassMs <= budgetMs) {
    return { targetN: BULK_SHALLOW_TARGET_N, tier: "shallow", fitsBudget: true };
  }

  const fitN = Math.max(1, Math.floor(budgetMs / planningPassMs));
  return { targetN: fitN, tier: "capped", fitsBudget: fitN >= 1 };
}

export type ResolveBulkBudgetInput = {
  paragraphCount: number;
  estimatedPassMs: number | null;
  /** Explicit override (CLI / smoke). Skips automatic raise. */
  overrideMs?: number;
};

/**
 * Raise the timed-loop budget for bulk so large N is not clipped by the 5 s
 * Exp 01 default, then clamp to BULK_NON_CONVERGENCE_MS (AXV-758 / AXV-764).
 * Overrides may lower the budget for smoke; they cannot raise it past the 30 s
 * timed stop. Untimed restore uses BULK_CELL_WALL_CAP_MS separately.
 * Still returns a finite budget that AXV-757 can assess.
 */
export function resolveBulkDurationBudget(input: ResolveBulkBudgetInput): number {
  if (input.overrideMs !== undefined) {
    if (!Number.isFinite(input.overrideMs) || input.overrideMs <= 0) {
      throw new Error(`resolveBulkDurationBudget: overrideMs must be positive, got ${input.overrideMs}`);
    }
    return Math.min(input.overrideMs, BULK_NON_CONVERGENCE_MS);
  }

  // Soft N floor, capped so paragraph count alone cannot demand multi-minute budgets.
  const nFloor = Math.max(
    BULK_BUDGET_FLOOR_MS,
    Math.min(input.paragraphCount * BULK_BUDGET_PER_PARAGRAPH_MS, BULK_DEEP_COMFORT_MS),
  );

  const pass = input.estimatedPassMs;
  let raised: number;
  if (pass === null || pass === undefined || !Number.isFinite(pass) || pass <= 0) {
    // Unknown cost: room for a deep attempt at a conservative 20 ms/pass guess.
    raised = Math.max(nFloor, Math.ceil(BULK_DEEP_TARGET_N * 20 * BULK_BUDGET_SAFETY));
  } else {
    const deepNeed = Math.ceil(BULK_DEEP_TARGET_N * pass * BULK_BUDGET_SAFETY);
    const shallowNeed = Math.ceil(BULK_SHALLOW_TARGET_N * pass * BULK_BUDGET_SAFETY);

    if (deepNeed <= BULK_DEEP_COMFORT_MS) {
      raised = Math.max(nFloor, deepNeed);
    } else {
      raised = Math.max(nFloor, shallowNeed);
    }
  }
  return Math.min(raised, BULK_NON_CONVERGENCE_MS);
}

/**
 * Resolve budget then pick the tier. Unit-tested together so callers share one path.
 */
export function planBulkSampling(input: {
  paragraphCount: number;
  estimatedPassMs: number | null;
  overrideMaxDurationMs?: number;
}): {
  maxDurationMs: number;
  targetN: number;
  tier: BulkSamplingTier;
  fitsBudget: boolean;
} {
  const maxDurationMs = resolveBulkDurationBudget({
    paragraphCount: input.paragraphCount,
    estimatedPassMs: input.estimatedPassMs,
    overrideMs: input.overrideMaxDurationMs,
  });
  const choice = chooseBulkSamplingTier({
    estimatedPassMs: input.estimatedPassMs,
    budgetMs: maxDurationMs,
  });
  return {
    maxDurationMs,
    targetN: choice.targetN,
    tier: choice.tier,
    fitsBudget: choice.fitsBudget,
  };
}
