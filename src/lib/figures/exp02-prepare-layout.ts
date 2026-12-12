/**
 * First-render vs re-layout breakdown at a representative N for Exp 02 figures.
 * Pretext exposes prepare + layout; other strategies expose a single total segment.
 */

import {
  EXP02_BROWSERS,
  EXP02_STRATEGIES,
  pointsFor,
  type Exp02Browser,
  type Exp02Strategy,
  type MeasuredPoint,
} from "./exp02-measured";

/**
 * Smallest measured N where every strategy has ok samples for both scenarios
 * on every browser in the committed matrix. Documented in notes/exp02-analysis.md.
 */
export const EXP02_REPRESENTATIVE_N = 1000 as const;

export const EXP02_RELAYOUT_WIDTH_NOTE =
  "re-layout is a single width change 600px -> 480px" as const;

export interface BarSegment {
  id: "prepare" | "layout" | "total";
  label: string;
  ms: number;
}

export interface ScenarioBar {
  scenario: "first-render" | "re-layout";
  status: "ok" | "no-samples" | "below-resolution";
  /** Stacked segments; empty when the bar is a gap. */
  segments: BarSegment[];
  /** Sum of segment ms; null for gaps. */
  totalMs: number | null;
}

export interface StrategyBreakdown {
  strategy: Exp02Strategy;
  firstRender: ScenarioBar;
  reLayout: ScenarioBar;
}

export interface BrowserBreakdown {
  browser: Exp02Browser;
  n: number;
  strategies: StrategyBreakdown[];
}

function gapBar(
  scenario: "first-render" | "re-layout",
  status: "no-samples" | "below-resolution",
): ScenarioBar {
  return { scenario, status, segments: [], totalMs: null };
}

function firstRenderBar(
  strategy: Exp02Strategy,
  point: MeasuredPoint | undefined,
): ScenarioBar {
  if (!point || point.status !== "ok") {
    return gapBar(
      "first-render",
      point?.status === "below-resolution" ? "below-resolution" : "no-samples",
    );
  }

  if (strategy === "pretext") {
    const prepareMs = point.prepareMs;
    const layoutMs = point.layoutP50Ms;
    if (prepareMs === null || layoutMs === null) {
      return gapBar("first-render", "no-samples");
    }
    return {
      scenario: "first-render",
      status: "ok",
      segments: [
        { id: "prepare", label: "prepare", ms: prepareMs },
        { id: "layout", label: "layout", ms: layoutMs },
      ],
      totalMs: prepareMs + layoutMs,
    };
  }

  if (point.totalMs === null) {
    return gapBar("first-render", "no-samples");
  }
  return {
    scenario: "first-render",
    status: "ok",
    segments: [{ id: "total", label: "total", ms: point.totalMs }],
    totalMs: point.totalMs,
  };
}

function reLayoutBar(
  strategy: Exp02Strategy,
  point: MeasuredPoint | undefined,
): ScenarioBar {
  if (!point || point.status !== "ok" || point.layoutP50Ms === null) {
    return gapBar(
      "re-layout",
      point?.status === "below-resolution" ? "below-resolution" : "no-samples",
    );
  }

  if (strategy === "pretext") {
    return {
      scenario: "re-layout",
      status: "ok",
      segments: [
        { id: "layout", label: "layout", ms: point.layoutP50Ms },
      ],
      totalMs: point.layoutP50Ms,
    };
  }

  return {
    scenario: "re-layout",
    status: "ok",
    segments: [{ id: "total", label: "total", ms: point.layoutP50Ms }],
    totalMs: point.layoutP50Ms,
  };
}

/**
 * Build per-browser stacked/paired bar data at one N. Returns null for a
 * strategy cell only via gap bars; never invents timings.
 */
export function buildPrepareLayoutBreakdown(
  points: readonly MeasuredPoint[],
  n: number = EXP02_REPRESENTATIVE_N,
): BrowserBreakdown[] {
  return EXP02_BROWSERS.map((browser) => {
    const strategies: StrategyBreakdown[] = EXP02_STRATEGIES.map((strategy) => {
      const first = pointsFor(points, {
        scenario: "first-render",
        browser,
        strategy,
      }).find((p) => p.n === n);
      const re = pointsFor(points, {
        scenario: "re-layout",
        browser,
        strategy,
      }).find((p) => p.n === n);

      return {
        strategy,
        firstRender: firstRenderBar(strategy, first),
        reLayout: reLayoutBar(strategy, re),
      };
    });

    return { browser, n, strategies };
  });
}

/**
 * True when every browser×strategy has ok first-render and re-layout at n.
 * Used to justify the representative N in tests.
 */
export function isCompleteRepresentativeN(
  points: readonly MeasuredPoint[],
  n: number,
): boolean {
  for (const browser of EXP02_BROWSERS) {
    for (const strategy of EXP02_STRATEGIES) {
      const first = pointsFor(points, {
        scenario: "first-render",
        browser,
        strategy,
      }).find((p) => p.n === n);
      const re = pointsFor(points, {
        scenario: "re-layout",
        browser,
        strategy,
      }).find((p) => p.n === n);
      if (!first || first.status !== "ok") return false;
      if (!re || re.status !== "ok") return false;
      if (strategy === "pretext") {
        if (first.prepareMs === null || first.layoutP50Ms === null) return false;
      } else if (first.totalMs === null) {
        return false;
      }
      if (re.layoutP50Ms === null) return false;
    }
  }
  return true;
}

/** Caption line for Pretext prepare vs later layout at the representative N. */
export function pretextPrepareLayoutCaption(
  breakdown: readonly BrowserBreakdown[],
): string[] {
  const lines: string[] = [];
  for (const panel of breakdown) {
    const pretext = panel.strategies.find((s) => s.strategy === "pretext");
    if (!pretext) continue;
    const prep = pretext.firstRender.segments.find((s) => s.id === "prepare");
    const layout = pretext.reLayout.segments.find((s) => s.id === "layout");
    if (!prep || !layout) continue;
    lines.push(
      `${panel.browser}: Pretext prepare once costs ${formatMs(prep.ms)} ms at N = ${panel.n}; each re-layout layout pass then costs ${formatMs(layout.ms)} ms.`,
    );
  }
  return lines;
}

function formatMs(ms: number): string {
  if (ms >= 10) return ms.toFixed(0);
  if (ms >= 1) return ms.toFixed(1);
  return ms.toFixed(2);
}
