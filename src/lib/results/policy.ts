/**
 * Publication and acceptance thresholds. One place, so a policy change is one diff.
 * PROVISIONAL: p95/p99 minimums follow the design-doc proposal and are not yet approved
 * (AXV-526 says "hundreds of passes for p99, about 30 passes for p50/p95"). The maintainer decides.
 */
export const PERCENTILE_POLICY = { p95MinN: 100, p99MinN: 500 } as const;
/** Canary cell p50 may move at most this much between session start and end. */
export const CANARY_MAX_DRIFT_PCT = 10;
/** Between-run coefficient of variation of p50, campaign level (AXV-526: within 15 percent). */
export const CAMPAIGN_MAX_CV_PCT = 15;
/**
 * Campaign CV skip: a cell (per browser) whose median of per-run p50s is below
 * `BELOW_RESOLUTION_FACTOR * timerPrecisionMs` is reported as `below-resolution`
 * and is not held to the 15 percent CV gate (AXV-763). Same factor idea as
 * canary / timer-floor reasoning in calibration notes; no separate canary helper existed.
 */
export const BELOW_RESOLUTION_FACTOR = 20;

/** Threshold in ms: median per-run p50 below this is below timer resolution for campaign CV. */
export function belowResolutionThresholdMs(timerPrecisionMs: number): number {
  return BELOW_RESOLUTION_FACTOR * timerPrecisionMs;
}

export type Reportable = { p50: boolean; p95: boolean; p99: boolean };

/** Which percentiles of a cell may be published. Truncated cells publish p50 only. */
export function reportable(summary: { n: number } | null, truncated: boolean): Reportable {
  if (!summary || summary.n < 1) return { p50: false, p95: false, p99: false };
  return {
    p50: true,
    p95: !truncated && summary.n >= PERCENTILE_POLICY.p95MinN,
    p99: !truncated && summary.n >= PERCENTILE_POLICY.p99MinN,
  };
}

type SummaryLike = {
  p50: number;
  p95?: number;
  p99?: number;
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  n: number;
};

/**
 * Strip p95/p99 that the percentile policy does not allow into storage.
 * Truncated cells keep p50 only; otherwise p95 at n>=100, p99 at n>=500.
 * Key order matches SummarySchema so JSON hashes (run ids) stay stable across parse.
 */
export function policySummary<T extends SummaryLike>(summary: T, truncated: boolean): T {
  const r = reportable(summary, truncated);
  const next = {
    p50: summary.p50,
    ...(r.p95 && summary.p95 !== undefined ? { p95: summary.p95 } : {}),
    ...(r.p99 && summary.p99 !== undefined ? { p99: summary.p99 } : {}),
    mean: summary.mean,
    stdDev: summary.stdDev,
    min: summary.min,
    max: summary.max,
    n: summary.n,
  };
  return next as T;
}

export function canaryDriftPct(canary: { startP50: number; endP50: number }): number {
  return (Math.abs(canary.endP50 - canary.startP50) / canary.startP50) * 100;
}
