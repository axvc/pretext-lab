/**
 * Crossover views for Exp 02 figures: total time (first-render) or layout p50
 * (re-layout) against DOM baselines. Reuses findCrossings; does not invent N
 * outside the measured grid.
 */

import {
  findCrossings,
  notesForCrossingResult,
  type CrossingResult,
  type CrossingSeriesPoint,
} from "./breakeven";
import {
  EXP02_BROWSERS,
  EXP02_STRATEGIES,
  pointsFor,
  type Exp02Browser,
  type Exp02Scenario,
  type Exp02Strategy,
  type MeasuredPoint,
} from "./exp02-measured";

export const CROSSOVER_BASELINES = ["dom-batched", "dom-thrashed"] as const;
export type CrossoverBaseline = (typeof CROSSOVER_BASELINES)[number];

/** Series drawn on the crossover figure (canvas optional but included). */
export const CROSSOVER_SERIES = [
  "pretext",
  "dom-batched",
  "dom-thrashed",
  "canvas",
] as const satisfies readonly Exp02Strategy[];

/**
 * Y metric for crossover charts: first-render total ms, or re-layout layout p50.
 * Null for gaps.
 */
export function crossoverMetric(point: MeasuredPoint): number | null {
  if (point.status !== "ok") return null;
  if (point.scenario === "first-render") return point.totalMs;
  return point.layoutP50Ms;
}

/**
 * Chart-ready point metadata for the crossover figure. Hollow markers and
 * titles surface didNotConvergeRuns without changing the plotted y value.
 */
export interface CrossoverChartPoint {
  x: number;
  y: number | null;
  didNotConvergeRuns: number;
  markerFill: "solid" | "hollow";
  title: string;
}

function formatMetricMs(ms: number): string {
  if (ms >= 100) return ms.toFixed(0);
  if (ms >= 10) return ms.toFixed(1);
  return ms.toPrecision(2);
}

/**
 * Derive series-point rendering metadata from a MeasuredPoint.
 * didNotConvergeRuns > 0 yields a hollow marker and an explicit title note.
 */
export function crossoverChartPoint(point: MeasuredPoint): CrossoverChartPoint {
  const y = crossoverMetric(point);
  const didNotConvergeRuns = point.didNotConvergeRuns;
  const markerFill = didNotConvergeRuns > 0 ? "hollow" : "solid";
  const strategy = point.strategy;
  const n = point.n;

  if (y === null) {
    const status =
      point.status === "below-resolution"
        ? "below timer resolution"
        : point.stopReason ?? point.status;
    return {
      x: n,
      y: null,
      didNotConvergeRuns,
      markerFill,
      title: `${strategy} at N=${n}: not plotted (${status})`,
    };
  }

  const base = `${strategy} at N=${n}: ${formatMetricMs(y)} ms`;
  const title =
    didNotConvergeRuns > 0
      ? `${base}; ${didNotConvergeRuns} run${didNotConvergeRuns === 1 ? "" : "s"} did not converge`
      : base;

  return {
    x: n,
    y,
    didNotConvergeRuns,
    markerFill,
    title,
  };
}

export function crossingSeriesFromPoints(
  points: readonly MeasuredPoint[],
): CrossingSeriesPoint[] {
  return points.map((point) => ({
    n: point.n,
    value: crossoverMetric(point),
  }));
}

export function findCrossoverAgainstBaseline(
  points: readonly MeasuredPoint[],
  browser: Exp02Browser,
  scenario: Exp02Scenario,
  baseline: CrossoverBaseline,
): CrossingResult {
  const pretext = pointsFor(points, {
    scenario,
    browser,
    strategy: "pretext",
  });
  const baselinePoints = pointsFor(points, {
    scenario,
    browser,
    strategy: baseline,
  });
  return findCrossings(
    crossingSeriesFromPoints(pretext),
    crossingSeriesFromPoints(baselinePoints),
  );
}

export interface CrossoverSummaryRow {
  browser: Exp02Browser;
  scenario: Exp02Scenario;
  baseline: CrossoverBaseline;
  result: CrossingResult;
  notes: string[];
}

/** All browser × scenario × baseline crossover results for captions and tests. */
export function summarizeCrossovers(
  points: readonly MeasuredPoint[],
  scenarios: readonly Exp02Scenario[] = ["first-render", "re-layout"],
): CrossoverSummaryRow[] {
  const rows: CrossoverSummaryRow[] = [];
  for (const scenario of scenarios) {
    for (const browser of EXP02_BROWSERS) {
      for (const baseline of CROSSOVER_BASELINES) {
        const result = findCrossoverAgainstBaseline(
          points,
          browser,
          scenario,
          baseline,
        );
        rows.push({
          browser,
          scenario,
          baseline,
          result,
          notes: notesForCrossingResult(browser, baseline, result),
        });
      }
    }
  }
  return rows;
}

/**
 * Interpolate the crossover Y (same metric as the chart) at an N between
 * measured Pretext points. Log-linear in N and in the metric.
 */
export function interpolateMetricAtN(
  points: readonly MeasuredPoint[],
  n: number,
): number | null {
  const ok = points
    .map((point) => ({ n: point.n, value: crossoverMetric(point) }))
    .filter((p): p is { n: number; value: number } => p.value !== null && p.value > 0)
    .sort((a, b) => a.n - b.n);

  if (ok.length === 0) return null;
  const first = ok[0]!;
  const last = ok[ok.length - 1]!;
  if (n <= first.n) return first.value;
  if (n >= last.n) return last.value;

  for (let i = 0; i < ok.length - 1; i++) {
    const left = ok[i]!;
    const right = ok[i + 1]!;
    if (n < left.n || n > right.n) continue;
    const t =
      (Math.log(n) - Math.log(left.n)) / (Math.log(right.n) - Math.log(left.n));
    const logY =
      Math.log(left.value) + t * (Math.log(right.value) - Math.log(left.value));
    return Math.exp(logY);
  }
  return null;
}

/** Strategies present in the aggregator (sanity for figure wiring). */
export function crossoverStrategies(): readonly Exp02Strategy[] {
  return CROSSOVER_SERIES.filter((s) =>
    (EXP02_STRATEGIES as readonly string[]).includes(s),
  );
}
