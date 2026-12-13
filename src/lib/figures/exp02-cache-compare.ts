/**
 * AXV-629 cold vs warm comparison at a single N (default 1000).
 *
 * Pure helpers: pass already-parsed RunRecords (or minimal run shapes) from a
 * cold campaign and a warm campaign. Does not invent timings; returns null
 * ratios when either side lacks an ok cell.
 *
 * After Mac mini M4 runs land under results/runs/, call these from a script or
 * figure loader to attribute how much of the Pretext vs DOM gap at N=1000 is
 * cache warming versus the algorithm.
 */

import {
  EXP02_BROWSERS,
  EXP02_SCENARIOS,
  EXP02_STRATEGIES,
  classifyCell,
  type Exp02Browser,
  type Exp02RunLike,
  type Exp02Scenario,
  type Exp02Strategy,
  type PointStatus,
} from "./exp02-measured";

export const EXP02_CACHE_STUDY_N = 1000 as const;

export type CacheCompareSide = "cold" | "warm";

export type CacheCompareCell = {
  browser: Exp02Browser;
  scenario: Exp02Scenario;
  strategy: Exp02Strategy;
  n: number;
  cold: {
    prepareMs: number | null;
    layoutP50Ms: number | null;
    totalMs: number | null;
    status: PointStatus;
    runsUsed: number;
  };
  warm: {
    prepareMs: number | null;
    layoutP50Ms: number | null;
    totalMs: number | null;
    status: PointStatus;
    runsUsed: number;
  };
  /**
   * warm/cold ratio on first-render total (prepare+layout) or re-layout layout.
   * Null when either side is not ok or a value is missing/zero.
   */
  warmOverColdTotal: number | null;
  /** warm/cold ratio on prepareMs only (first-render). Null for re-layout / gaps. */
  warmOverColdPrepare: number | null;
  /** warm/cold ratio on layout p50. Null when either side lacks layout. */
  warmOverColdLayout: number | null;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function ratio(warm: number | null, cold: number | null): number | null {
  if (warm === null || cold === null) return null;
  if (!(cold > 0) || !Number.isFinite(warm) || !Number.isFinite(cold)) return null;
  return warm / cold;
}

function pageCacheState(run: Exp02RunLike): CacheCompareSide | undefined {
  const config = (run.page as { config?: { cacheState?: unknown } }).config;
  const raw = config?.cacheState;
  if (raw === "cold" || raw === "warm") return raw;
  return undefined;
}

function normalizeBrowser(name: string): Exp02Browser | null {
  const lower = name.toLowerCase();
  if (lower.includes("chrome")) return "Chrome";
  if (lower.includes("firefox")) return "Firefox";
  if (lower.includes("safari")) return "Safari";
  return null;
}

type AggBucket = {
  prepare: number[];
  layout: number[];
  total: number[];
  statuses: PointStatus[];
};

function emptyBucket(): AggBucket {
  return { prepare: [], layout: [], total: [], statuses: [] };
}

function collectSide(
  runs: Exp02RunLike[],
  opts: {
    n: number;
    expectCacheState?: CacheCompareSide;
  },
): Map<string, AggBucket> {
  const out = new Map<string, AggBucket>();
  for (const run of runs) {
    if (run.status !== "accepted") continue;
    const browser = normalizeBrowser(run.host.browser.name);
    if (!browser) continue;
    if (opts.expectCacheState) {
      const labeled = pageCacheState(run);
      // Prefer config.cacheState when present; unlabeled runs are still usable
      // when the caller already partitioned cold vs warm file sets.
      if (labeled !== undefined && labeled !== opts.expectCacheState) continue;
    }
    for (const cell of run.page.cells) {
      const paragraphCount =
        typeof cell.input.paragraphCount === "number" ? cell.input.paragraphCount : undefined;
      if (paragraphCount !== opts.n) continue;
      if (!(EXP02_STRATEGIES as readonly string[]).includes(cell.strategy)) continue;
      if (!(EXP02_SCENARIOS as readonly string[]).includes(cell.scenario)) continue;
      const classified = classifyCell(cell);
      const key = `${browser}|${cell.scenario}|${cell.strategy}`;
      const bucket = out.get(key) ?? emptyBucket();
      bucket.statuses.push(classified.status);
      if (classified.status === "ok") {
        if (classified.prepareMs !== null) bucket.prepare.push(classified.prepareMs);
        if (classified.layoutP50Ms !== null) bucket.layout.push(classified.layoutP50Ms);
        if (classified.totalMs !== null) bucket.total.push(classified.totalMs);
      }
      out.set(key, bucket);
    }
  }
  return out;
}

function summarizeBucket(bucket: AggBucket | undefined): CacheCompareCell["cold"] {
  if (!bucket || bucket.statuses.length === 0) {
    return {
      prepareMs: null,
      layoutP50Ms: null,
      totalMs: null,
      status: "no-samples",
      runsUsed: 0,
    };
  }
  const okCount = bucket.statuses.filter((s) => s === "ok").length;
  if (okCount === 0) {
    const status = bucket.statuses.includes("below-resolution")
      ? "below-resolution"
      : "no-samples";
    return {
      prepareMs: null,
      layoutP50Ms: null,
      totalMs: null,
      status,
      runsUsed: bucket.statuses.length,
    };
  }
  return {
    prepareMs: median(bucket.prepare),
    layoutP50Ms: median(bucket.layout),
    totalMs: median(bucket.total),
    status: "ok",
    runsUsed: okCount,
  };
}

/**
 * Compare cold vs warm accepted runs at a fixed N (default 1000).
 * Pass runs already split by campaign, or mixed runs that carry config.cacheState.
 */
export function compareColdWarmAtN(
  coldRuns: Exp02RunLike[],
  warmRuns: Exp02RunLike[],
  opts: { n?: number } = {},
): CacheCompareCell[] {
  const n = opts.n ?? EXP02_CACHE_STUDY_N;
  const coldMap = collectSide(coldRuns, { n, expectCacheState: "cold" });
  const warmMap = collectSide(warmRuns, { n, expectCacheState: "warm" });
  const rows: CacheCompareCell[] = [];

  for (const browser of EXP02_BROWSERS) {
    for (const scenario of EXP02_SCENARIOS) {
      for (const strategy of EXP02_STRATEGIES) {
        const key = `${browser}|${scenario}|${strategy}`;
        const cold = summarizeBucket(coldMap.get(key));
        const warm = summarizeBucket(warmMap.get(key));
        // First-render compares prepare+layout totals; re-layout compares layout only.
        const coldHead =
          scenario === "first-render" ? cold.totalMs : cold.layoutP50Ms;
        const warmHead =
          scenario === "first-render" ? warm.totalMs : warm.layoutP50Ms;
        rows.push({
          browser,
          scenario,
          strategy,
          n,
          cold,
          warm,
          warmOverColdTotal: ratio(warmHead, coldHead),
          warmOverColdPrepare: ratio(warm.prepareMs, cold.prepareMs),
          warmOverColdLayout: ratio(warm.layoutP50Ms, cold.layoutP50Ms),
        });
      }
    }
  }
  return rows;
}

function headMs(
  side: CacheCompareCell["cold"],
  scenario: Exp02Scenario,
): number | null {
  return scenario === "first-render" ? side.totalMs : side.layoutP50Ms;
}

/**
 * Pretext vs DOM gap attribution helper: for one browser/scenario at N,
 * report (pretext head) / (dom-batched head) on each cache side.
 */
export function pretextVsDomBatchedGap(
  rows: CacheCompareCell[],
  browser: Exp02Browser,
  scenario: Exp02Scenario = "first-render",
): {
  coldRatio: number | null;
  warmRatio: number | null;
  /** warmRatio / coldRatio when both are defined (how warm changes the gap). */
  warmRelativeToCold: number | null;
} {
  const empty = summarizeBucket(undefined);
  const pretext = rows.find(
    (r) => r.browser === browser && r.scenario === scenario && r.strategy === "pretext",
  );
  const dom = rows.find(
    (r) => r.browser === browser && r.scenario === scenario && r.strategy === "dom-batched",
  );
  const coldRatio = ratio(
    headMs(pretext?.cold ?? empty, scenario),
    headMs(dom?.cold ?? empty, scenario),
  );
  const warmRatio = ratio(
    headMs(pretext?.warm ?? empty, scenario),
    headMs(dom?.warm ?? empty, scenario),
  );
  const warmRelativeToCold =
    coldRatio !== null && warmRatio !== null && coldRatio > 0
      ? warmRatio / coldRatio
      : null;
  return {
    coldRatio,
    warmRatio,
    warmRelativeToCold,
  };
}
