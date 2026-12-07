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

export function canaryDriftPct(canary: { startP50: number; endP50: number }): number {
  return (Math.abs(canary.endP50 - canary.startP50) / canary.startP50) * 100;
}
