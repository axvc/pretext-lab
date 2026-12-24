import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "@/lib/results/schema";
import {
  EXP02_SWEEP_CAMPAIGN_IDS,
  EXP02_SWEEP_EXPECTED_RUNS,
  aggregateExp02Sweep,
  formatProjectedK,
  formatSweepBreakEvenK,
  perRelayoutSlopeMs,
  projectLinearBreakEvenK,
  seriesFromPairedCells,
  sweepSeriesFor,
  type SweepCellLike,
  type SweepRunLike,
} from "./exp02-sweep-measured";
import { loadExp02SweepMeasured } from "./load-exp02-sweep";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const runsDir = path.join(repoRoot, "results/runs/02-bulk-sweep");

function checkpoint(
  k: number,
  p50: number,
): SweepCellLike["checkpoints"][number] {
  return { k, summary: { p50, mean: p50, stdDev: 0, n: 25 } };
}

function cell(
  strategy: "canvas" | "pretext",
  cacheState: "cold" | "warm",
  n: 1000 | 5000,
  prepareP50: number,
  cumulative: Array<[number, number]>,
): SweepCellLike {
  return {
    key: `${strategy}-sweep-${cacheState}-n${n}`,
    strategy,
    cacheState,
    paragraphCount: n,
    input: { paragraphCount: n },
    prepareSummary: { p50: prepareP50, mean: prepareP50, stdDev: 1 },
    prepareSamples: Array.from({ length: 25 }, () => prepareP50),
    checkpoints: cumulative.map(([k, p50]) => checkpoint(k, p50)),
  };
}

function run(
  browser: string,
  campaignId: string,
  cacheState: "cold" | "warm",
  cells: SweepCellLike[],
  runId = `run-${browser}-${cacheState}`,
): SweepRunLike {
  return {
    runId,
    campaignId,
    status: "accepted",
    host: { browser: { name: browser } },
    page: {
      config: { cacheState, paragraphCounts: [1000, 5000] },
      cells,
    },
  };
}

function fourCells(
  cacheState: "cold" | "warm",
  opts: {
    canvasPrepare: number;
    pretextPrepare: number;
    canvasSlope: number;
    pretextSlope: number;
  },
): SweepCellLike[] {
  const ks = [0, 1, 2, 3, 5, 8, 13, 20, 35, 60] as const;
  const series = (prepare: number, slope: number) =>
    ks.map((k) => [k, prepare + k * slope] as [number, number]);
  const out: SweepCellLike[] = [];
  for (const n of [1000, 5000] as const) {
    out.push(
      cell("canvas", cacheState, n, opts.canvasPrepare, series(opts.canvasPrepare, opts.canvasSlope)),
      cell(
        "pretext",
        cacheState,
        n,
        opts.pretextPrepare,
        series(opts.pretextPrepare, opts.pretextSlope),
      ),
    );
  }
  return out;
}

describe("projectLinearBreakEvenK", () => {
  it("returns the prepare gap over the per-relayout gap", () => {
    // (76.2 - 28.4) / (8.1 - 1.2) = 47.8 / 6.9 ≈ 6.93
    expect(projectLinearBreakEvenK(76.2, 28.4, 1.2, 8.1)).toBeCloseTo(
      47.8 / 6.9,
      5,
    );
  });

  it("returns 0 when Pretext prepare is already at or below Canvas", () => {
    expect(projectLinearBreakEvenK(80, 87.5, 2.2, 7.5)).toBe(0);
  });

  it("returns null when the layout gap is non-positive", () => {
    expect(projectLinearBreakEvenK(50, 10, 5, 5)).toBeNull();
    expect(projectLinearBreakEvenK(50, 10, 6, 5)).toBeNull();
  });
});

describe("formatSweepBreakEvenK / formatProjectedK", () => {
  it("formats crossing and ahead-at-zero results", () => {
    expect(
      formatSweepBreakEvenK({
        kind: "crossing",
        k: 7.044,
        direction: "pretext-below",
      }),
    ).toBe("7.04");
    expect(
      formatSweepBreakEvenK({
        kind: "crossing",
        k: 6.73,
        direction: "pretext-below",
      }),
    ).toBe("6.73");
    expect(formatSweepBreakEvenK({ kind: "pretext-ahead-at-zero", k: 0 })).toBe(
      "0",
    );
    expect(formatProjectedK(0)).toBe("0");
    expect(formatProjectedK(null)).toBe("n/a");
    expect(formatProjectedK(7.04)).toBe("7.04");
  });
});

describe("perRelayoutSlopeMs", () => {
  it("divides cumulative delta by the K span", () => {
    const points = [
      { k: 0, value: 28.4 },
      { k: 1, value: 36.5 },
      { k: 5, value: 68.9 },
    ];
    expect(perRelayoutSlopeMs(points, 0, 1)).toBeCloseTo(8.1, 5);
    expect(perRelayoutSlopeMs(points, 0, 5)).toBeCloseTo(8.1, 5);
  });

  it("returns null on gaps", () => {
    expect(perRelayoutSlopeMs([{ k: 0, value: null }], 0, 1)).toBeNull();
  });
});

describe("seriesFromPairedCells", () => {
  it("uses findSweepBreakEven on checkpoint medians", () => {
    const series = seriesFromPairedCells({
      browser: "Chrome",
      cacheState: "warm",
      n: 5000,
      campaignId: "exp02-bulk-sweep-warm-chrome-20261213",
      runId: "chrome-warm",
      canvas: cell("canvas", "warm", 5000, 28.4, [
        [0, 28.4],
        [5, 68.9],
        [8, 93.2],
        [60, 514],
      ]),
      pretext: cell("pretext", "warm", 5000, 76.2, [
        [0, 76.2],
        [5, 82.2],
        [8, 85.8],
        [60, 148.2],
      ]),
    });
    expect(series.breakEven.kind).toBe("crossing");
    if (series.breakEven.kind === "crossing") {
      expect(series.breakEven.k).toBeGreaterThan(5);
      expect(series.breakEven.k).toBeLessThan(8);
    }
    expect(series.prepareP50.canvas).toBeCloseTo(28.4);
    expect(series.prepareP50.pretext).toBeCloseTo(76.2);
  });
});

describe("aggregateExp02Sweep", () => {
  it("builds 12 series from six synthetic runs", () => {
    const runs: SweepRunLike[] = [
      run(
        "Chrome",
        "exp02-bulk-sweep-cold-20261213",
        "cold",
        fourCells("cold", {
          canvasPrepare: 20,
          pretextPrepare: 40,
          canvasSlope: 2,
          pretextSlope: 0.5,
        }),
      ),
      run(
        "Firefox",
        "exp02-bulk-sweep-cold-20261213",
        "cold",
        fourCells("cold", {
          canvasPrepare: 12,
          pretextPrepare: 50,
          canvasSlope: 3,
          pretextSlope: 1,
        }),
      ),
      run(
        "Safari",
        "exp02-bulk-sweep-cold-20261213",
        "cold",
        fourCells("cold", {
          canvasPrepare: 45,
          pretextPrepare: 29,
          canvasSlope: 2,
          pretextSlope: 1,
        }),
      ),
      run(
        "Chrome",
        "exp02-bulk-sweep-warm-chrome-20261213",
        "warm",
        fourCells("warm", {
          canvasPrepare: 28.4,
          pretextPrepare: 76.2,
          canvasSlope: 8.1,
          pretextSlope: 1.2,
        }),
      ),
      run(
        "Firefox",
        "exp02-bulk-sweep-warm-20261213",
        "warm",
        fourCells("warm", {
          canvasPrepare: 5,
          pretextPrepare: 25,
          canvasSlope: 3,
          pretextSlope: 0.5,
        }),
      ),
      run(
        "Safari",
        "exp02-bulk-sweep-warm-20261213",
        "warm",
        fourCells("warm", {
          canvasPrepare: 4,
          pretextPrepare: 13,
          canvasSlope: 1.5,
          pretextSlope: 0.5,
        }),
      ),
    ];

    const series = aggregateExp02Sweep(runs);
    expect(series).toHaveLength(12);
    expect(sweepSeriesFor(series, { cacheState: "warm", n: 5000 })).toHaveLength(
      3,
    );

    const chromeWarm5k = sweepSeriesFor(series, {
      browser: "Chrome",
      cacheState: "warm",
      n: 5000,
    })[0]!;
    expect(chromeWarm5k.breakEven.kind).toBe("crossing");
    if (chromeWarm5k.breakEven.kind === "crossing") {
      // Linear series cross at K≈7.04; interpolation between K=5 and K=8.
      expect(chromeWarm5k.breakEven.k).toBeGreaterThan(6.5);
      expect(chromeWarm5k.breakEven.k).toBeLessThan(7.5);
      expect(projectLinearBreakEvenK(76.2, 28.4, 1.2, 8.1)).toBeCloseTo(
        47.8 / 6.9,
        5,
      );
    }

    const safariCold1k = sweepSeriesFor(series, {
      browser: "Safari",
      cacheState: "cold",
      n: 1000,
    })[0]!;
    expect(safariCold1k.breakEven).toEqual({ kind: "pretext-ahead-at-zero", k: 0 });
  });

  it("fails loudly on the wrong accepted-run count", () => {
    expect(() =>
      aggregateExp02Sweep([
        run(
          "Chrome",
          "exp02-bulk-sweep-cold-20261213",
          "cold",
          fourCells("cold", {
            canvasPrepare: 20,
            pretextPrepare: 40,
            canvasSlope: 2,
            pretextSlope: 0.5,
          }),
        ),
      ]),
    ).toThrow(/expected 6 accepted runs/);
  });
});

describe("committed Exp 02 bulk-sweep matrix", () => {
  it("parses six accepted runs and covers all 12 cells", () => {
    const files = readdirSync(runsDir).filter((name) => name.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(EXP02_SWEEP_EXPECTED_RUNS);

    const runs = files.map((file) => {
      const parsed = parseRunRecord(
        JSON.parse(readFileSync(path.join(runsDir, file), "utf8")),
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return parsed.value;
    });

    const accepted = runs.filter(
      (r) =>
        r.status === "accepted" &&
        r.campaignId &&
        (EXP02_SWEEP_CAMPAIGN_IDS as readonly string[]).includes(r.campaignId),
    );
    expect(accepted).toHaveLength(EXP02_SWEEP_EXPECTED_RUNS);

    const series = loadExp02SweepMeasured();
    expect(series).toHaveLength(12);

    const warm = sweepSeriesFor(series, { cacheState: "warm" });
    expect(warm).toHaveLength(6);
    for (const cell of warm) {
      expect(cell.breakEven.kind).toBe("crossing");
      if (cell.breakEven.kind === "crossing") {
        expect(cell.breakEven.k).toBeGreaterThanOrEqual(6.7);
        expect(cell.breakEven.k).toBeLessThanOrEqual(8.7);
      }
    }

    const chromeWarm5k = sweepSeriesFor(series, {
      browser: "Chrome",
      cacheState: "warm",
      n: 5000,
    })[0]!;
    expect(chromeWarm5k.prepareP50.canvas).toBeCloseTo(28.4, 1);
    expect(chromeWarm5k.prepareP50.pretext).toBeCloseTo(76.2, 1);
    expect(chromeWarm5k.breakEven.kind).toBe("crossing");
    if (chromeWarm5k.breakEven.kind === "crossing") {
      expect(chromeWarm5k.breakEven.k).toBeCloseTo(7.04, 1);
    }

    const safariCold1k = sweepSeriesFor(series, {
      browser: "Safari",
      cacheState: "cold",
      n: 1000,
    })[0]!;
    expect(safariCold1k.breakEven).toEqual({ kind: "pretext-ahead-at-zero", k: 0 });
    expect(safariCold1k.canvasPrepare.mean).toBeCloseTo(31.36, 1);
    expect(safariCold1k.canvasPrepare.stdDev).toBeCloseTo(19.03, 1);

    const safariCold5k = sweepSeriesFor(series, {
      browser: "Safari",
      cacheState: "cold",
      n: 5000,
    })[0]!;
    expect(safariCold5k.canvasPrepare.stdDev).toBeCloseTo(1.16, 1);
    expect(safariCold5k.breakEven.kind).toBe("crossing");
    if (safariCold5k.breakEven.kind === "crossing") {
      expect(safariCold5k.breakEven.k).toBeCloseTo(14.4, 1);
    }
  });
});
