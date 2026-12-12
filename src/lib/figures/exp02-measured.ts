/**
 * Pure aggregation of Exp 02 RunRecords into per-(scenario, browser, strategy, N)
 * points for figures. No Astro imports. Vitest can call these directly.
 *
 * First-render amortized cost is computed here, not stored in records:
 * (prepareMs + summary.p50) / N. Re-layout does not use that formula; it exposes
 * layout p50 only. See docs/agents/benchmarking.md.
 */

export const EXP02_CAMPAIGN_ID = "exp02-matrix-20261210" as const;
export const EXP02_EXPECTED_RUNS = 9 as const;
export const EXP02_RUNS_PER_BROWSER = 3 as const;

/** Convert amortized ms/paragraph to the figure unit (microseconds). */
export const US_PER_MS = 1000;

export const EXP02_BROWSERS = ["Chrome", "Firefox", "Safari"] as const;
export const EXP02_STRATEGIES = [
  "dom-batched",
  "dom-thrashed",
  "canvas",
  "pretext",
] as const;
export const EXP02_SCENARIOS = ["first-render", "re-layout"] as const;

export type Exp02Browser = (typeof EXP02_BROWSERS)[number];
export type Exp02Strategy = (typeof EXP02_STRATEGIES)[number];
export type Exp02Scenario = (typeof EXP02_SCENARIOS)[number];

export type PointStatus = "ok" | "no-samples" | "below-resolution";

export interface MeasuredPoint {
  scenario: Exp02Scenario;
  browser: Exp02Browser;
  strategy: Exp02Strategy;
  n: number;
  /**
   * Median first-render amortized cost across contributing ok runs, in microseconds.
   * Null for gaps and for re-layout (amortization is undefined there).
   */
  amortizedUs: number | null;
  /** Median prepare+layout p50 in ms for first-render. Null for gaps and re-layout. */
  totalMs: number | null;
  /**
   * Median prepareMs across ok first-render runs. Null for gaps and for re-layout
   * (re-layout figures use layout p50 only; prepare is a first-render sunk cost).
   */
  prepareMs: number | null;
  /** Median layout-only p50 in ms across ok runs. Null when gap. */
  layoutP50Ms: number | null;
  /** How many of the contributing runs set didNotConverge on this cell. */
  didNotConvergeRuns: number;
  runsUsed: number;
  status: PointStatus;
  stopReason?: "timed-budget" | "wall-cap";
}

/** Minimal cell shape the aggregator needs (matches bulk cells on RunRecord). */
export interface Exp02CellLike {
  strategy: string;
  scenario: string;
  /**
   * Bulk cells carry paragraphCount; Zod looseObject typing may hide it, so
   * callers may pass a wider input record.
   */
  input: { paragraphCount?: number; [key: string]: unknown };
  nSamples: number;
  truncated: boolean;
  stopReason?: "timed-budget" | "wall-cap";
  didNotConverge?: boolean;
  prepareMs?: number | null;
  summary: { p50: number; n: number } | null;
}

/** Minimal run shape: accepted Exp 02 records after Zod parse. */
export interface Exp02RunLike {
  campaignId?: string;
  status: string;
  host: { browser: { name: string } };
  page: { cells: Exp02CellLike[] };
}

export interface PerRunCellValue {
  amortizedMs: number | null;
  totalMs: number | null;
  prepareMs: number | null;
  layoutP50Ms: number | null;
  status: PointStatus;
  stopReason?: "timed-budget" | "wall-cap";
}

export function amortizedPerParagraphMs(
  prepareMs: number,
  p50: number,
  n: number,
): number {
  return (prepareMs + p50) / n;
}

export function classifyCell(cell: Exp02CellLike): PerRunCellValue {
  const n = cell.input.paragraphCount;
  const stopReason = cell.stopReason;
  const prepareMs = cell.prepareMs ?? 0;

  if (cell.summary === null || cell.nSamples === 0 || n === undefined || n <= 0) {
    return {
      amortizedMs: null,
      totalMs: null,
      prepareMs: null,
      layoutP50Ms: null,
      status: "no-samples",
      stopReason,
    };
  }

  const layoutP50Ms = cell.summary.p50;

  // Re-layout: prepare is not amortized into the per-paragraph figure value.
  // Later figures use layout p50 (and derived views) instead.
  if (cell.scenario === "re-layout") {
    if (layoutP50Ms === 0) {
      return {
        amortizedMs: null,
        totalMs: null,
        prepareMs: null,
        layoutP50Ms: null,
        status: "below-resolution",
        stopReason,
      };
    }
    return {
      amortizedMs: null,
      totalMs: null,
      prepareMs: null,
      layoutP50Ms,
      status: "ok",
      stopReason,
    };
  }

  const totalMs = prepareMs + layoutP50Ms;
  const amortizedMs = amortizedPerParagraphMs(prepareMs, layoutP50Ms, n);

  if (totalMs === 0 || amortizedMs === 0) {
    return {
      amortizedMs: null,
      totalMs: null,
      prepareMs: null,
      layoutP50Ms: null,
      status: "below-resolution",
      stopReason,
    };
  }

  return {
    amortizedMs,
    totalMs,
    prepareMs,
    layoutP50Ms,
    status: "ok",
    stopReason,
  };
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

function isBrowser(name: string): name is Exp02Browser {
  return (EXP02_BROWSERS as readonly string[]).includes(name);
}

function isStrategy(name: string): name is Exp02Strategy {
  return (EXP02_STRATEGIES as readonly string[]).includes(name);
}

function isScenario(name: string): name is Exp02Scenario {
  return (EXP02_SCENARIOS as readonly string[]).includes(name);
}

function pointKey(
  scenario: Exp02Scenario,
  browser: Exp02Browser,
  strategy: Exp02Strategy,
  n: number,
): string {
  return `${scenario}|${browser}|${strategy}|${n}`;
}

/**
 * Turn accepted Exp 02 runs for one campaign into aggregated MeasuredPoints.
 * Expects exactly 9 accepted runs (3 per browser) unless expectExactCount is false.
 */
export function aggregateExp02Measured(
  runs: readonly Exp02RunLike[],
  options: {
    campaignId?: string;
    expectExactCount?: boolean;
  } = {},
): MeasuredPoint[] {
  const campaignId = options.campaignId ?? EXP02_CAMPAIGN_ID;
  const expectExactCount = options.expectExactCount ?? true;

  const selected = runs.filter(
    (run) => run.campaignId === campaignId && run.status === "accepted",
  );

  if (expectExactCount && selected.length !== EXP02_EXPECTED_RUNS) {
    throw new Error(
      `Exp 02 figure expected ${EXP02_EXPECTED_RUNS} accepted runs for campaign ${campaignId}, found ${selected.length}`,
    );
  }

  const byBrowser = new Map<Exp02Browser, Exp02RunLike[]>();
  for (const run of selected) {
    const name = run.host.browser.name;
    if (!isBrowser(name)) {
      throw new Error(`Unexpected browser name in Exp 02 run: ${name}`);
    }
    const list = byBrowser.get(name) ?? [];
    list.push(run);
    byBrowser.set(name, list);
  }

  if (expectExactCount) {
    for (const browser of EXP02_BROWSERS) {
      const count = byBrowser.get(browser)?.length ?? 0;
      if (count !== EXP02_RUNS_PER_BROWSER) {
        throw new Error(
          `Exp 02 figure expected ${EXP02_RUNS_PER_BROWSER} accepted ${browser} runs for ${campaignId}, found ${count}`,
        );
      }
    }
  }

  type Bucket = {
    scenario: Exp02Scenario;
    browser: Exp02Browser;
    strategy: Exp02Strategy;
    n: number;
    okAmortizedMs: number[];
    okTotalMs: number[];
    okPrepareMs: number[];
    okLayoutP50Ms: number[];
    didNotConvergeRuns: number;
    gapStatuses: PointStatus[];
    stopReasons: Array<"timed-budget" | "wall-cap">;
  };

  const buckets = new Map<string, Bucket>();

  for (const [browser, browserRuns] of byBrowser) {
    for (const run of browserRuns) {
      for (const cell of run.page.cells) {
        if (!isStrategy(cell.strategy) || !isScenario(cell.scenario)) continue;
        const n = cell.input.paragraphCount;
        if (n === undefined || n <= 0) continue;

        const key = pointKey(cell.scenario, browser, cell.strategy, n);
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            scenario: cell.scenario,
            browser,
            strategy: cell.strategy,
            n,
            okAmortizedMs: [],
            okTotalMs: [],
            okPrepareMs: [],
            okLayoutP50Ms: [],
            didNotConvergeRuns: 0,
            gapStatuses: [],
            stopReasons: [],
          };
          buckets.set(key, bucket);
        }

        if (cell.didNotConverge) {
          bucket.didNotConvergeRuns += 1;
        }

        const classified = classifyCell(cell);
        if (classified.status === "ok") {
          if (classified.layoutP50Ms === null) {
            throw new Error("ok cell missing layoutP50Ms");
          }
          bucket.okLayoutP50Ms.push(classified.layoutP50Ms);
          if (
            classified.amortizedMs !== null &&
            classified.totalMs !== null &&
            classified.prepareMs !== null
          ) {
            bucket.okAmortizedMs.push(classified.amortizedMs);
            bucket.okTotalMs.push(classified.totalMs);
            bucket.okPrepareMs.push(classified.prepareMs);
          }
        } else {
          bucket.gapStatuses.push(classified.status);
          if (classified.stopReason) {
            bucket.stopReasons.push(classified.stopReason);
          }
        }
      }
    }
  }

  const points: MeasuredPoint[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.okLayoutP50Ms.length > 0) {
      points.push({
        scenario: bucket.scenario,
        browser: bucket.browser,
        strategy: bucket.strategy,
        n: bucket.n,
        amortizedUs:
          bucket.okAmortizedMs.length > 0
            ? median(bucket.okAmortizedMs) * US_PER_MS
            : null,
        totalMs:
          bucket.okTotalMs.length > 0 ? median(bucket.okTotalMs) : null,
        prepareMs:
          bucket.okPrepareMs.length > 0 ? median(bucket.okPrepareMs) : null,
        layoutP50Ms: median(bucket.okLayoutP50Ms),
        didNotConvergeRuns: bucket.didNotConvergeRuns,
        runsUsed: bucket.okLayoutP50Ms.length,
        status: "ok",
      });
      continue;
    }

    const status: PointStatus = bucket.gapStatuses.includes("below-resolution")
      ? "below-resolution"
      : "no-samples";
    const stopReason = bucket.stopReasons[0];
    points.push({
      scenario: bucket.scenario,
      browser: bucket.browser,
      strategy: bucket.strategy,
      n: bucket.n,
      amortizedUs: null,
      totalMs: null,
      prepareMs: null,
      layoutP50Ms: null,
      didNotConvergeRuns: bucket.didNotConvergeRuns,
      runsUsed: 0,
      status,
      ...(stopReason ? { stopReason } : {}),
    });
  }

  points.sort((a, b) => {
    if (a.scenario !== b.scenario) return a.scenario.localeCompare(b.scenario);
    if (a.browser !== b.browser) return a.browser.localeCompare(b.browser);
    if (a.strategy !== b.strategy) return a.strategy.localeCompare(b.strategy);
    return a.n - b.n;
  });

  return points;
}

export function pointsFor(
  points: readonly MeasuredPoint[],
  filter: {
    scenario: Exp02Scenario;
    browser?: Exp02Browser;
    strategy?: Exp02Strategy;
  },
): MeasuredPoint[] {
  return points.filter((point) => {
    if (point.scenario !== filter.scenario) return false;
    if (filter.browser && point.browser !== filter.browser) return false;
    if (filter.strategy && point.strategy !== filter.strategy) return false;
    return true;
  });
}
