/**
 * Pure aggregation of Exp 04 stream RunRecords into figure-ready points.
 * No Astro imports. Vitest can call these directly.
 *
 * Primary publishable bpe-like campaign is exp04-stream-bpe2-20261222 (9/9
 * accepted). Per-token series take the median across k repeats at each token
 * index. Cumulative cost is the median of cell cumulativeMs. Headroom p99/max
 * pool every sample from the contributing repeats (same rule as AXV-803).
 */

import { summarize } from "@/lib/bench/summarize";
import { STREAM_FRAME_BUDGET_MS } from "@/lib/bench/stream-sampling";

export const EXP04_PRIMARY_CAMPAIGN_ID = "exp04-stream-bpe2-20261222" as const;
export const EXP04_FIXED_CAMPAIGN_ID = "exp04-stream-fixed-20261222" as const;
export const EXP04_MORNING_BPE_CAMPAIGN_ID = "exp04-stream-bpe-20261222" as const;

export const EXP04_EXPECTED_RUNS = 9 as const;
export const EXP04_RUNS_PER_BROWSER = 3 as const;

/** 60 fps frame budget (ms). */
export const EXP04_FRAME_BUDGET_MS = STREAM_FRAME_BUDGET_MS;

/** 120 fps soft reference (ms). */
export const EXP04_HALF_FRAME_BUDGET_MS = 1000 / 120;

export const EXP04_BROWSERS = ["Chrome", "Firefox", "Safari"] as const;
export const EXP04_STRATEGIES = ["canvas", "dom", "pretext"] as const;
export const EXP04_TOKEN_COUNTS = [250, 1000, 2000] as const;

export type Exp04Browser = (typeof EXP04_BROWSERS)[number];
export type Exp04Strategy = (typeof EXP04_STRATEGIES)[number];
export type Exp04TokenCount = (typeof EXP04_TOKEN_COUNTS)[number];

export type PointStatus = "ok" | "no-samples";

/** One cell's per-token wall times after schema validation. */
export interface Exp04CellLike {
  strategy: string;
  input: { tokenCount?: number; [key: string]: unknown };
  samples: number[];
  nSamples: number;
  summary: { p50: number; p95?: number; p99?: number; max: number; n: number } | null;
  cumulativeMs?: number | null;
  frameBudgetExceedances?: number | null;
  frameBudgetMs?: number | null;
  error?: { name: string; message: string } | null;
}

export interface Exp04RunLike {
  campaignId?: string;
  status: string;
  host: { browser: { name: string } };
  page: {
    env?: { timerPrecisionMs?: number; [key: string]: unknown };
    /** Loose config so RunRecord page.config (index signature) assigns cleanly. */
    config?: Record<string, unknown>;
    fixtures?: Array<{ tokenCount?: number; chars?: number; [key: string]: unknown }>;
    cells: Exp04CellLike[];
  };
}

/** Median per-token cost at one stream position (null = no samples). */
export interface PerTokenPoint {
  browser: Exp04Browser;
  strategy: Exp04Strategy;
  tokenCount: number;
  /** 0-based token index in the stream. */
  tokenIndex: number;
  /** Median wall ms across contributing repeats. Null when no samples. */
  latencyMs: number | null;
  runsUsed: number;
  status: PointStatus;
}

/** Aggregate stream cost and frame-budget stats for one (browser, strategy, N). */
export interface FrameBudgetPoint {
  browser: Exp04Browser;
  strategy: Exp04Strategy;
  tokenCount: number;
  /** Median of per-run cumulativeMs. Null when no samples. */
  cumulativeMs: number | null;
  /** p99 over pooled samples from contributing repeats. */
  p99Ms: number | null;
  /** Max over pooled samples from contributing repeats. */
  maxMs: number | null;
  /** Tokens strictly above frameBudgetMs, summed across repeats. */
  exceedances: number;
  /** Total token samples across repeats (denominator for exceedance rate). */
  tokenSamples: number;
  /** Exceedance rate in [0, 1]. Null when tokenSamples is 0. */
  exceedanceRate: number | null;
  runsUsed: number;
  status: PointStatus;
  /** Browser timerPrecisionMs from the first contributing run (ms). */
  timerPrecisionMs: number | null;
}

export interface AggregateExp04Options {
  campaignId?: string;
  /** Fail when accepted run count is not exactly 9. Default true. */
  expectExactCount?: boolean;
  /** Restrict aggregation to one N. Default: all token counts present. */
  tokenCount?: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const even = sorted.length % 2 === 0;
  if (even) {
    const lo = sorted[mid - 1];
    const hi = sorted[mid];
    if (lo === undefined || hi === undefined) {
      throw new Error("median: empty slice");
    }
    return (lo + hi) / 2;
  }
  const value = sorted[mid];
  if (value === undefined) {
    throw new Error("median: empty slice");
  }
  return value;
}

function isBrowser(name: string): name is Exp04Browser {
  return (EXP04_BROWSERS as readonly string[]).includes(name);
}

function isStrategy(name: string): name is Exp04Strategy {
  return (EXP04_STRATEGIES as readonly string[]).includes(name);
}

function cellTokenCount(cell: Exp04CellLike): number | null {
  const n = cell.input.tokenCount;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function cellKey(browser: Exp04Browser, strategy: Exp04Strategy, tokenCount: number): string {
  return `${browser}|${strategy}|${tokenCount}`;
}

/**
 * Build median-across-repeats per-token latency series for accepted stream runs.
 */
export function aggregateExp04PerToken(
  runs: readonly Exp04RunLike[],
  options: AggregateExp04Options = {},
): PerTokenPoint[] {
  const campaignId = options.campaignId ?? EXP04_PRIMARY_CAMPAIGN_ID;
  const expectExactCount = options.expectExactCount ?? true;
  const accepted = runs.filter(
    (run) => run.status === "accepted" && (!run.campaignId || run.campaignId === campaignId),
  );

  if (expectExactCount && accepted.length !== EXP04_EXPECTED_RUNS) {
    throw new Error(
      `aggregateExp04PerToken: expected ${EXP04_EXPECTED_RUNS} accepted runs for ${campaignId}, got ${accepted.length}`,
    );
  }

  type Bucket = {
    browser: Exp04Browser;
    strategy: Exp04Strategy;
    tokenCount: number;
    sampleSeries: number[][];
  };
  const buckets = new Map<string, Bucket>();

  for (const run of accepted) {
    const browserName = run.host.browser.name;
    if (!isBrowser(browserName)) continue;

    for (const cell of run.page.cells) {
      if (!isStrategy(cell.strategy)) continue;
      const tokenCount = cellTokenCount(cell);
      if (tokenCount === null) continue;
      if (options.tokenCount !== undefined && tokenCount !== options.tokenCount) continue;

      const key = cellKey(browserName, cell.strategy, tokenCount);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          browser: browserName,
          strategy: cell.strategy,
          tokenCount,
          sampleSeries: [],
        };
        buckets.set(key, bucket);
      }

      if (
        cell.summary === null ||
        cell.nSamples === 0 ||
        cell.samples.length === 0 ||
        cell.error
      ) {
        continue;
      }
      bucket.sampleSeries.push(cell.samples);
    }
  }

  const points: PerTokenPoint[] = [];
  for (const bucket of buckets.values()) {
    const runsUsed = bucket.sampleSeries.length;
    if (runsUsed === 0) {
      points.push({
        browser: bucket.browser,
        strategy: bucket.strategy,
        tokenCount: bucket.tokenCount,
        tokenIndex: 0,
        latencyMs: null,
        runsUsed: 0,
        status: "no-samples",
      });
      continue;
    }

    const length = Math.min(...bucket.sampleSeries.map((s) => s.length));
    for (let i = 0; i < length; i++) {
      const atIndex: number[] = [];
      for (const series of bucket.sampleSeries) {
        const value = series[i];
        if (value === undefined) continue;
        atIndex.push(value);
      }
      points.push({
        browser: bucket.browser,
        strategy: bucket.strategy,
        tokenCount: bucket.tokenCount,
        tokenIndex: i,
        latencyMs: atIndex.length > 0 ? median(atIndex) : null,
        runsUsed,
        status: atIndex.length > 0 ? "ok" : "no-samples",
      });
    }
  }

  return points.sort((a, b) => {
    if (a.browser !== b.browser) return a.browser.localeCompare(b.browser);
    if (a.strategy !== b.strategy) return a.strategy.localeCompare(b.strategy);
    if (a.tokenCount !== b.tokenCount) return a.tokenCount - b.tokenCount;
    return a.tokenIndex - b.tokenIndex;
  });
}

/**
 * Aggregate cumulative cost and per-token headroom for frame-budget figures.
 */
export function aggregateExp04FrameBudget(
  runs: readonly Exp04RunLike[],
  options: AggregateExp04Options = {},
): FrameBudgetPoint[] {
  const campaignId = options.campaignId ?? EXP04_PRIMARY_CAMPAIGN_ID;
  const expectExactCount = options.expectExactCount ?? true;
  const accepted = runs.filter(
    (run) => run.status === "accepted" && (!run.campaignId || run.campaignId === campaignId),
  );

  if (expectExactCount && accepted.length !== EXP04_EXPECTED_RUNS) {
    throw new Error(
      `aggregateExp04FrameBudget: expected ${EXP04_EXPECTED_RUNS} accepted runs for ${campaignId}, got ${accepted.length}`,
    );
  }

  type Bucket = {
    browser: Exp04Browser;
    strategy: Exp04Strategy;
    tokenCount: number;
    cumulative: number[];
    pooledSamples: number[];
    exceedances: number;
    tokenSamples: number;
    timerPrecisionMs: number | null;
    runsUsed: number;
  };
  const buckets = new Map<string, Bucket>();

  for (const run of accepted) {
    const browserName = run.host.browser.name;
    if (!isBrowser(browserName)) continue;
    const timerPrecisionMs = run.page.env?.timerPrecisionMs ?? null;

    for (const cell of run.page.cells) {
      if (!isStrategy(cell.strategy)) continue;
      const tokenCount = cellTokenCount(cell);
      if (tokenCount === null) continue;
      if (options.tokenCount !== undefined && tokenCount !== options.tokenCount) continue;

      const key = cellKey(browserName, cell.strategy, tokenCount);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          browser: browserName,
          strategy: cell.strategy,
          tokenCount,
          cumulative: [],
          pooledSamples: [],
          exceedances: 0,
          tokenSamples: 0,
          timerPrecisionMs,
          runsUsed: 0,
        };
        buckets.set(key, bucket);
      }

      if (
        cell.summary === null ||
        cell.nSamples === 0 ||
        cell.samples.length === 0 ||
        cell.error ||
        typeof cell.cumulativeMs !== "number"
      ) {
        continue;
      }

      bucket.runsUsed += 1;
      bucket.cumulative.push(cell.cumulativeMs);
      bucket.pooledSamples.push(...cell.samples);
      bucket.tokenSamples += cell.samples.length;
      if (typeof cell.frameBudgetExceedances === "number") {
        bucket.exceedances += cell.frameBudgetExceedances;
      }
      if (bucket.timerPrecisionMs === null && timerPrecisionMs !== null) {
        bucket.timerPrecisionMs = timerPrecisionMs;
      }
    }
  }

  const points: FrameBudgetPoint[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.runsUsed === 0 || bucket.pooledSamples.length === 0) {
      points.push({
        browser: bucket.browser,
        strategy: bucket.strategy,
        tokenCount: bucket.tokenCount,
        cumulativeMs: null,
        p99Ms: null,
        maxMs: null,
        exceedances: 0,
        tokenSamples: 0,
        exceedanceRate: null,
        runsUsed: 0,
        status: "no-samples",
        timerPrecisionMs: bucket.timerPrecisionMs,
      });
      continue;
    }

    const summary = summarize(bucket.pooledSamples);
    points.push({
      browser: bucket.browser,
      strategy: bucket.strategy,
      tokenCount: bucket.tokenCount,
      cumulativeMs: median(bucket.cumulative),
      p99Ms: summary.p99 ?? null,
      maxMs: summary.max,
      exceedances: bucket.exceedances,
      tokenSamples: bucket.tokenSamples,
      exceedanceRate: bucket.tokenSamples > 0 ? bucket.exceedances / bucket.tokenSamples : null,
      runsUsed: bucket.runsUsed,
      status: "ok",
      timerPrecisionMs: bucket.timerPrecisionMs,
    });
  }

  return points.sort((a, b) => {
    if (a.browser !== b.browser) return a.browser.localeCompare(b.browser);
    if (a.strategy !== b.strategy) return a.strategy.localeCompare(b.strategy);
    return a.tokenCount - b.tokenCount;
  });
}

export function pointsForPerToken(
  points: readonly PerTokenPoint[],
  filter: {
    browser?: Exp04Browser;
    strategy?: Exp04Strategy;
    tokenCount?: number;
  },
): PerTokenPoint[] {
  return points.filter((point) => {
    if (filter.browser !== undefined && point.browser !== filter.browser) return false;
    if (filter.strategy !== undefined && point.strategy !== filter.strategy) return false;
    if (filter.tokenCount !== undefined && point.tokenCount !== filter.tokenCount) return false;
    return true;
  });
}

export function pointsForFrameBudget(
  points: readonly FrameBudgetPoint[],
  filter: {
    browser?: Exp04Browser;
    strategy?: Exp04Strategy;
    tokenCount?: number;
  },
): FrameBudgetPoint[] {
  return points.filter((point) => {
    if (filter.browser !== undefined && point.browser !== filter.browser) return false;
    if (filter.strategy !== undefined && point.strategy !== filter.strategy) return false;
    if (filter.tokenCount !== undefined && point.tokenCount !== filter.tokenCount) return false;
    return true;
  });
}

/** Fixture character count for a tokenCount, or null when missing. */
export function fixtureCharsFor(
  runs: readonly Exp04RunLike[],
  tokenCount: number,
): number | null {
  for (const run of runs) {
    for (const fixture of run.page.fixtures ?? []) {
      if (fixture.tokenCount === tokenCount && typeof fixture.chars === "number") {
        return fixture.chars;
      }
    }
  }
  return null;
}
