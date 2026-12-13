import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "@/lib/results/schema";
import { roundCrossingN } from "./breakeven";
import {
  CROSSOVER_BASELINES,
  crossoverChartPoint,
  crossoverMetric,
  findCrossoverAgainstBaseline,
  interpolateMetricAtN,
  summarizeCrossovers,
} from "./exp02-crossover";
import {
  EXP02_CAMPAIGN_ID,
  aggregateExp02Measured,
  pointsFor,
  type Exp02CellLike,
  type Exp02RunLike,
  type MeasuredPoint,
} from "./exp02-measured";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const runsDir = path.join(repoRoot, "results/runs/02-bulk-harness");

function cell(
  partial: Partial<Exp02CellLike> & Pick<Exp02CellLike, "strategy" | "scenario">,
): Exp02CellLike {
  return {
    input: { paragraphCount: 100 },
    nSamples: 10,
    truncated: false,
    prepareMs: 1,
    summary: { p50: 9, n: 10 },
    ...partial,
  };
}

function run(
  browser: string,
  cells: Exp02CellLike[],
  overrides: Partial<Exp02RunLike> = {},
): Exp02RunLike {
  return {
    campaignId: EXP02_CAMPAIGN_ID,
    status: "accepted",
    host: { browser: { name: browser } },
    page: { cells },
    ...overrides,
  };
}

function nineRuns(cellsFor: (browser: string) => Exp02CellLike[]): Exp02RunLike[] {
  const browsers = ["Chrome", "Firefox", "Safari"] as const;
  return browsers.flatMap((browser) =>
    [0, 1, 2].map(() => run(browser, cellsFor(browser))),
  );
}

describe("crossoverMetric", () => {
  it("uses totalMs for first-render and layoutP50Ms for re-layout", () => {
    const points = aggregateExp02Measured(
      nineRuns(() => [
        cell({
          strategy: "pretext",
          scenario: "first-render",
          input: { paragraphCount: 100 },
          prepareMs: 10,
          summary: { p50: 5, n: 10 },
        }),
        cell({
          strategy: "pretext",
          scenario: "re-layout",
          input: { paragraphCount: 100 },
          prepareMs: 10,
          summary: { p50: 3, n: 10 },
        }),
      ]),
    );
    const fr = pointsFor(points, {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "pretext",
    })[0]!;
    const rl = pointsFor(points, {
      scenario: "re-layout",
      browser: "Chrome",
      strategy: "pretext",
    })[0]!;
    expect(crossoverMetric(fr)).toBeCloseTo(15);
    expect(crossoverMetric(rl)).toBeCloseTo(3);
  });

  it("returns null for gap points", () => {
    const points = aggregateExp02Measured(
      nineRuns(() => [
        cell({
          strategy: "canvas",
          scenario: "first-render",
          input: { paragraphCount: 10 },
          prepareMs: 0,
          summary: { p50: 0, n: 10 },
          nSamples: 10,
        }),
      ]),
    );
    const gap = pointsFor(points, {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "canvas",
    })[0]!;
    expect(gap.status).toBe("below-resolution");
    expect(crossoverMetric(gap)).toBeNull();
  });
});

describe("findCrossoverAgainstBaseline", () => {
  it("reports already-lower without inventing a crossing N", () => {
    const points = aggregateExp02Measured(
      nineRuns(() =>
        [10, 100, 1000].flatMap((n) => [
          cell({
            strategy: "pretext",
            scenario: "first-render",
            input: { paragraphCount: n },
            prepareMs: 1,
            summary: { p50: 1, n: 10 },
          }),
          cell({
            strategy: "dom-batched",
            scenario: "first-render",
            input: { paragraphCount: n },
            prepareMs: 2,
            summary: { p50: 2, n: 10 },
          }),
        ]),
      ),
    );
    const result = findCrossoverAgainstBaseline(
      points,
      "Chrome",
      "first-render",
      "dom-batched",
    );
    expect(result.kind).toBe("pretext-lower-everywhere");
    if (result.kind !== "pretext-lower-everywhere") return;
    expect(result.sharedNs).toEqual([10, 100, 1000]);
    expect(result.excludedNs).toEqual([]);
  });

  it("reports never-lower without extrapolating past the grid", () => {
    const points = aggregateExp02Measured(
      nineRuns(() =>
        [10, 100, 1000].flatMap((n) => [
          cell({
            strategy: "pretext",
            scenario: "first-render",
            input: { paragraphCount: n },
            prepareMs: 20,
            summary: { p50: 5, n: 10 },
          }),
          cell({
            strategy: "dom-thrashed",
            scenario: "first-render",
            input: { paragraphCount: n },
            prepareMs: 2,
            summary: { p50: 2, n: 10 },
          }),
        ]),
      ),
    );
    const result = findCrossoverAgainstBaseline(
      points,
      "Firefox",
      "first-render",
      "dom-thrashed",
    );
    expect(result.kind).toBe("pretext-higher-everywhere");
    if (result.kind !== "pretext-higher-everywhere") return;
    expect(result.sharedNs).toEqual([10, 100, 1000]);
    expect(result.excludedNs).toEqual([]);
  });

  it("finds a crossing between measured N values", () => {
    const points = aggregateExp02Measured(
      nineRuns(() => [
        cell({
          strategy: "pretext",
          scenario: "first-render",
          input: { paragraphCount: 100 },
          prepareMs: 12,
          summary: { p50: 0, n: 10 },
        }),
        cell({
          strategy: "pretext",
          scenario: "first-render",
          input: { paragraphCount: 1000 },
          prepareMs: 50,
          summary: { p50: 4, n: 10 },
        }),
        cell({
          strategy: "dom-batched",
          scenario: "first-render",
          input: { paragraphCount: 100 },
          prepareMs: 8,
          summary: { p50: 2, n: 10 },
        }),
        cell({
          strategy: "dom-batched",
          scenario: "first-render",
          input: { paragraphCount: 1000 },
          prepareMs: 60,
          summary: { p50: 7, n: 10 },
        }),
      ]),
    );
    const result = findCrossoverAgainstBaseline(
      points,
      "Safari",
      "first-render",
      "dom-batched",
    );
    expect(result.kind).toBe("crossings");
    if (result.kind !== "crossings") return;
    expect(result.crossings[0]!.direction).toBe("pretext-below");
    expect(result.crossings[0]!.n).toBeGreaterThan(100);
    expect(result.crossings[0]!.n).toBeLessThan(1000);
  });
});

describe("crossoverChartPoint", () => {
  it("exposes didNotConvergeRuns as hollow marker metadata with a title note", () => {
    const point: MeasuredPoint = {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "dom-batched",
      n: 10000,
      amortizedUs: 48.5,
      totalMs: 485,
      prepareMs: 480,
      layoutP50Ms: 5,
      didNotConvergeRuns: 3,
      runsUsed: 3,
      status: "ok",
      stopReason: "timed-budget",
    };
    const chart = crossoverChartPoint(point);
    expect(chart.y).toBeCloseTo(485);
    expect(chart.didNotConvergeRuns).toBe(3);
    expect(chart.markerFill).toBe("hollow");
    expect(chart.title).toMatch(/did not converge/);
    expect(chart.title).toMatch(/3 runs/);
  });

  it("keeps solid markers when every run converged", () => {
    const point: MeasuredPoint = {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "pretext",
      n: 1000,
      amortizedUs: 31.7,
      totalMs: 31.7,
      prepareMs: 31,
      layoutP50Ms: 0.7,
      didNotConvergeRuns: 0,
      runsUsed: 3,
      status: "ok",
    };
    const chart = crossoverChartPoint(point);
    expect(chart.markerFill).toBe("solid");
    expect(chart.didNotConvergeRuns).toBe(0);
    expect(chart.title).not.toMatch(/did not converge/);
  });
});

describe("interpolateMetricAtN", () => {
  it("log-interpolates total ms between adjacent points", () => {
    const points = [
      {
        scenario: "first-render" as const,
        browser: "Chrome" as const,
        strategy: "pretext" as const,
        n: 100,
        amortizedUs: 120,
        totalMs: 12,
        prepareMs: 12,
        layoutP50Ms: 0,
        didNotConvergeRuns: 0,
        runsUsed: 3,
        status: "ok" as const,
      },
      {
        scenario: "first-render" as const,
        browser: "Chrome" as const,
        strategy: "pretext" as const,
        n: 1000,
        amortizedUs: 54,
        totalMs: 54,
        prepareMs: 53,
        layoutP50Ms: 1,
        didNotConvergeRuns: 0,
        runsUsed: 3,
        status: "ok" as const,
      },
    ];
    const mid = interpolateMetricAtN(points, 316.2);
    expect(mid).not.toBeNull();
    expect(mid!).toBeGreaterThan(12);
    expect(mid!).toBeLessThan(54);
  });
});

describe("committed campaign crossovers", () => {
  function loadAccepted(): Exp02RunLike[] {
    const files = readdirSync(runsDir).filter((name) => name.endsWith(".json"));
    const runs: Exp02RunLike[] = [];
    for (const file of files) {
      const raw = JSON.parse(readFileSync(path.join(runsDir, file), "utf8"));
      const parsed = parseRunRecord(raw);
      if (!parsed.ok) throw new Error(`${file}: ${parsed.errors.join("; ")}`);
      if (
        parsed.value.campaignId === EXP02_CAMPAIGN_ID &&
        parsed.value.status === "accepted"
      ) {
        runs.push(parsed.value);
      }
    }
    return runs;
  }

  it("matches first-render total-time crossover kinds from the analysis note", () => {
    const points = aggregateExp02Measured(loadAccepted());
    const expected: Record<
      string,
      Record<(typeof CROSSOVER_BASELINES)[number], "lower" | "higher" | number>
    > = {
      Chrome: { "dom-batched": "lower", "dom-thrashed": "lower" },
      Firefox: { "dom-batched": 290, "dom-thrashed": 410 },
      Safari: { "dom-batched": 3600, "dom-thrashed": "lower" },
    };

    for (const browser of ["Chrome", "Firefox", "Safari"] as const) {
      for (const baseline of CROSSOVER_BASELINES) {
        const result = findCrossoverAgainstBaseline(
          points,
          browser,
          "first-render",
          baseline,
        );
        const want = expected[browser]![baseline]!;
        if (want === "lower") {
          expect(result.kind, `${browser} vs ${baseline}`).toBe(
            "pretext-lower-everywhere",
          );
        } else if (want === "higher") {
          expect(result.kind, `${browser} vs ${baseline}`).toBe(
            "pretext-higher-everywhere",
          );
        } else {
          expect(result.kind, `${browser} vs ${baseline}`).toBe("crossings");
          if (result.kind !== "crossings") continue;
          const below = result.crossings.find((c) => c.direction === "pretext-below");
          expect(below).toBeDefined();
          expect(Number(roundCrossingN(below!.n))).toBe(want);
        }
      }
    }
  });

  it("reports re-layout as already-lower where both series have samples", () => {
    const points = aggregateExp02Measured(loadAccepted());
    const rows = summarizeCrossovers(points, ["re-layout"]);
    for (const row of rows) {
      expect(
        row.result.kind === "pretext-lower-everywhere" ||
          row.result.kind === "undefined",
        `${row.browser} vs ${row.baseline}: ${row.result.kind}`,
      ).toBe(true);
      expect(row.result.kind).not.toBe("crossings");
    }
  });
});

describe("CrossoverPoint.astro guard", () => {
  it("reads measured data and avoids hardcoded measurement numbers", () => {
    const source = readFileSync(
      path.join(
        repoRoot,
        "src/content/experiments/02-bulk/figures/CrossoverPoint.astro",
      ),
      "utf8",
    );
    expect(source).toMatch(/loadExp02Measured/);
    expect(source).toMatch(/total time/);
    expect(source).toMatch(/warm-cache/);
    expect(source).toMatch(/crossoverChartPoint/);
    expect(source).toMatch(/did not converge/);
    expect(source).not.toMatch(/—/);
    expect(source).not.toMatch(/COST_MODEL/);
    expect(source).not.toMatch(/totalMs:\s*\d/);
    expect(source).not.toMatch(/BREAKEVEN_N\s*=/);
  });
});
