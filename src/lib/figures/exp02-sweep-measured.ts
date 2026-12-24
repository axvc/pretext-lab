/**
 * Exp 02 bulk-sweep (AXV-813): aggregate accepted sweep runs into per-cell
 * Canvas vs Pretext checkpoint series and measured break-even K.
 *
 * Pure helpers (no fs). The filesystem loader lives in load-exp02-sweep.ts.
 */

import {
  checkpointMediansFromCell,
  findSweepBreakEven,
  roundSweepBreakEvenK,
  type SweepBreakEven,
  type SweepCheckpointMedian,
} from "./sweep-breakeven";
import { EXP02_BROWSERS, type Exp02Browser } from "./exp02-measured";

export const EXP02_SWEEP_CAMPAIGN_IDS = [
  "exp02-bulk-sweep-cold-20261213",
  "exp02-bulk-sweep-warm-20261213",
  "exp02-bulk-sweep-warm-chrome-20261213",
] as const;

export type Exp02SweepCampaignId = (typeof EXP02_SWEEP_CAMPAIGN_IDS)[number];

/** Accepted sweep runs that cover the published 12-cell matrix. */
export const EXP02_SWEEP_EXPECTED_RUNS = 6 as const;

export const EXP02_SWEEP_NS = [1000, 5000] as const;
export type Exp02SweepN = (typeof EXP02_SWEEP_NS)[number];

export const EXP02_SWEEP_CACHE_STATES = ["cold", "warm"] as const;
export type Exp02SweepCacheState = (typeof EXP02_SWEEP_CACHE_STATES)[number];

export const EXP02_SWEEP_CHECKPOINTS = [
  0, 1, 2, 3, 5, 8, 13, 20, 35, 60,
] as const;

/** Projection map key: cache:N:browser. */
export type SweepProjectionKey =
  `${Exp02SweepCacheState}:${Exp02SweepN}:${Exp02Browser}`;

/** Minimal checkpoint shape from a bulk-sweep cell. */
export type SweepCheckpointLike = {
  k: number;
  summary: { p50: number; mean?: number; stdDev?: number; n?: number } | null;
  samples?: number[];
};

/** Minimal bulk-sweep cell shape. */
export type SweepCellLike = {
  key: string;
  strategy: string;
  cacheState?: string;
  paragraphCount?: number;
  input?: { paragraphCount?: number };
  prepareSummary?: { p50: number; mean?: number; stdDev?: number } | null;
  prepareSamples?: number[];
  checkpoints: SweepCheckpointLike[];
};

/** Minimal accepted sweep run after Zod parse. */
export type SweepRunLike = {
  runId: string;
  campaignId?: string;
  status: string;
  host: { browser: { name: string } };
  page: {
    config?: { cacheState?: string; paragraphCounts?: number[] };
    cells: SweepCellLike[];
  };
};

export type SweepCellSeries = {
  browser: Exp02Browser;
  cacheState: Exp02SweepCacheState;
  n: Exp02SweepN;
  campaignId: string;
  runId: string;
  pretext: SweepCheckpointMedian[];
  canvas: SweepCheckpointMedian[];
  breakEven: SweepBreakEven;
  /** Prepare-only p50 (K=0) from prepareSummary when present. */
  prepareP50: { pretext: number | null; canvas: number | null };
  /** Canvas prepare sample stats (for cold-start notes). */
  canvasPrepare: {
    mean: number | null;
    stdDev: number | null;
    samples: number[] | null;
  };
};

export type AggregateExp02SweepOptions = {
  campaignIds?: readonly string[];
  expectExactCount?: boolean;
};

function normalizeBrowser(name: string): Exp02Browser | null {
  const lower = name.toLowerCase();
  if (lower.includes("chrome")) return "Chrome";
  if (lower.includes("firefox")) return "Firefox";
  if (lower.includes("safari")) return "Safari";
  return null;
}

function cellN(cell: SweepCellLike): number | null {
  const n = cell.paragraphCount ?? cell.input?.paragraphCount;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function cellCacheState(
  cell: SweepCellLike,
  run: SweepRunLike,
): Exp02SweepCacheState | null {
  const raw = cell.cacheState ?? run.page.config?.cacheState;
  if (raw === "cold" || raw === "warm") return raw;
  return null;
}

/**
 * Two-point linear break-even from prepare p50 and per-relayout layout p50:
 * K = (preparePretext - prepareCanvas) / (layoutCanvas - layoutPretext).
 * Returns null when the layout gap is non-positive or inputs are missing.
 * Returns 0 when Pretext prepare is already at or below Canvas prepare.
 */
export function projectLinearBreakEvenK(
  preparePretext: number,
  prepareCanvas: number,
  layoutPretext: number,
  layoutCanvas: number,
): number | null {
  if (
    ![preparePretext, prepareCanvas, layoutPretext, layoutCanvas].every(
      (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
    )
  ) {
    return null;
  }
  const layoutGap = layoutCanvas - layoutPretext;
  if (!(layoutGap > 0)) return null;
  if (preparePretext <= prepareCanvas) return 0;
  return (preparePretext - prepareCanvas) / layoutGap;
}

/**
 * Format a measured break-even K for the summary table.
 * Crossings keep two decimals so values like 6.73 and 7.04 stay distinct.
 */
export function formatSweepBreakEvenK(result: SweepBreakEven): string {
  if (result.kind === "pretext-ahead-at-zero") return "0";
  if (result.kind === "crossing") {
    if (!Number.isFinite(result.k) || result.k < 0) return String(result.k);
    return (Math.round(result.k * 100) / 100).toFixed(2);
  }
  return "n/a";
}

/** Caption-friendly K (one decimal under 10 via roundSweepBreakEvenK). */
export function formatSweepBreakEvenKShort(result: SweepBreakEven): string {
  if (result.kind === "pretext-ahead-at-zero") return "0";
  if (result.kind === "crossing") return roundSweepBreakEvenK(result.k);
  return "n/a";
}

export function formatProjectedK(k: number | null): string {
  if (k === null) return "n/a";
  if (k === 0) return "0";
  if (!Number.isFinite(k) || k < 0) return String(k);
  return (Math.round(k * 100) / 100).toFixed(2);
}

/**
 * Pair canvas and pretext cells for one (browser, cache, N) and compute
 * break-even. Throws when a required strategy cell is missing.
 */
export function seriesFromPairedCells(input: {
  browser: Exp02Browser;
  cacheState: Exp02SweepCacheState;
  n: Exp02SweepN;
  campaignId: string;
  runId: string;
  pretext: SweepCellLike;
  canvas: SweepCellLike;
}): SweepCellSeries {
  const pretext = checkpointMediansFromCell(input.pretext);
  const canvas = checkpointMediansFromCell(input.canvas);
  const breakEven = findSweepBreakEven(pretext, canvas);
  const canvasPrepareSamples = input.canvas.prepareSamples ?? null;
  return {
    browser: input.browser,
    cacheState: input.cacheState,
    n: input.n,
    campaignId: input.campaignId,
    runId: input.runId,
    pretext,
    canvas,
    breakEven,
    prepareP50: {
      pretext: input.pretext.prepareSummary?.p50 ?? null,
      canvas: input.canvas.prepareSummary?.p50 ?? null,
    },
    canvasPrepare: {
      mean: input.canvas.prepareSummary?.mean ?? null,
      stdDev: input.canvas.prepareSummary?.stdDev ?? null,
      samples: canvasPrepareSamples,
    },
  };
}

/**
 * Aggregate accepted bulk-sweep runs into one series per
 * (browser × cacheState × N). Expects one accepted run per browser×cache
 * covering both N values (four cells: canvas/pretext × N).
 */
export function aggregateExp02Sweep(
  runs: readonly SweepRunLike[],
  options: AggregateExp02SweepOptions = {},
): SweepCellSeries[] {
  const campaignIds = new Set(
    options.campaignIds ?? [...EXP02_SWEEP_CAMPAIGN_IDS],
  );
  const expectExact = options.expectExactCount !== false;

  const accepted = runs.filter(
    (r) =>
      r.status === "accepted" &&
      typeof r.campaignId === "string" &&
      campaignIds.has(r.campaignId),
  );

  if (expectExact && accepted.length !== EXP02_SWEEP_EXPECTED_RUNS) {
    throw new Error(
      `Exp 02 sweep: expected ${EXP02_SWEEP_EXPECTED_RUNS} accepted runs, got ${accepted.length}`,
    );
  }

  const out: SweepCellSeries[] = [];
  const seen = new Set<string>();

  for (const run of accepted) {
    const browser = normalizeBrowser(run.host.browser.name);
    if (!browser) {
      throw new Error(
        `Exp 02 sweep: unknown browser ${run.host.browser.name} in ${run.runId}`,
      );
    }
    if (!run.campaignId) {
      throw new Error(`Exp 02 sweep: missing campaignId on ${run.runId}`);
    }

    const byKey = new Map<string, SweepCellLike>();
    for (const cell of run.page.cells) {
      const n = cellN(cell);
      const cache = cellCacheState(cell, run);
      if (n === null || cache === null) continue;
      if (cell.strategy !== "canvas" && cell.strategy !== "pretext") continue;
      if (!EXP02_SWEEP_NS.includes(n as Exp02SweepN)) continue;
      byKey.set(`${cell.strategy}:${cache}:${n}`, cell);
    }

    for (const cache of EXP02_SWEEP_CACHE_STATES) {
      for (const n of EXP02_SWEEP_NS) {
        const canvas = byKey.get(`canvas:${cache}:${n}`);
        const pretext = byKey.get(`pretext:${cache}:${n}`);
        if (!canvas && !pretext) continue;
        if (!canvas || !pretext) {
          throw new Error(
            `Exp 02 sweep: ${run.runId} missing paired cells for ${cache} N=${n}`,
          );
        }
        const key = `${browser}:${cache}:${n}`;
        if (seen.has(key)) {
          throw new Error(`Exp 02 sweep: duplicate series ${key}`);
        }
        seen.add(key);
        out.push(
          seriesFromPairedCells({
            browser,
            cacheState: cache,
            n,
            campaignId: run.campaignId,
            runId: run.runId,
            pretext,
            canvas,
          }),
        );
      }
    }
  }

  if (expectExact && out.length !== 12) {
    throw new Error(
      `Exp 02 sweep: expected 12 series (3 browsers × 2 cache × 2 N), got ${out.length}`,
    );
  }

  const browserOrder = new Map(EXP02_BROWSERS.map((b, i) => [b, i]));
  return out.sort((a, b) => {
    const cacheCmp = a.cacheState.localeCompare(b.cacheState);
    if (cacheCmp !== 0) return cacheCmp;
    const nCmp = a.n - b.n;
    if (nCmp !== 0) return nCmp;
    return (browserOrder.get(a.browser) ?? 0) - (browserOrder.get(b.browser) ?? 0);
  });
}

/** Filter aggregated series by cache and N. */
export function sweepSeriesFor(
  series: readonly SweepCellSeries[],
  filter: { cacheState?: Exp02SweepCacheState; n?: Exp02SweepN; browser?: Exp02Browser },
): SweepCellSeries[] {
  return series.filter((s) => {
    if (filter.cacheState !== undefined && s.cacheState !== filter.cacheState) {
      return false;
    }
    if (filter.n !== undefined && s.n !== filter.n) return false;
    if (filter.browser !== undefined && s.browser !== filter.browser) {
      return false;
    }
    return true;
  });
}

/** Mean per-relayout cost between two cumulative checkpoints (ms per K). */
export function perRelayoutSlopeMs(
  points: readonly SweepCheckpointMedian[],
  fromK: number,
  toK: number,
): number | null {
  if (!(toK > fromK)) return null;
  const a = points.find((p) => p.k === fromK)?.value ?? null;
  const b = points.find((p) => p.k === toK)?.value ?? null;
  if (a === null || b === null || !(a > 0) || !(b > 0)) return null;
  return (b - a) / (toK - fromK);
}
