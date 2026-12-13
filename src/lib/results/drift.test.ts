import { describe, expect, it } from "vitest";
import {
  bulkDriftLogLines,
  classifyDriftPattern,
  consecutiveRunDrift,
  formatBulkDriftLog,
  halfSampleDrift,
  pctChange,
  strategyGapOverlaps,
  type DriftCellLike,
} from "./drift";

function cell(partial: Partial<DriftCellLike> & Pick<DriftCellLike, "key" | "strategy">): DriftCellLike {
  return {
    nSamples: partial.nSamples ?? (partial.summary?.n ?? 0),
    drift: partial.drift ?? null,
    summary: partial.summary ?? null,
    scenario: partial.scenario ?? "first-render",
    input: partial.input ?? { paragraphCount: 10_000 },
    samples: partial.samples,
    didNotConverge: partial.didNotConverge,
    stopReason: partial.stopReason,
    truncated: partial.truncated,
    key: partial.key,
    strategy: partial.strategy,
  };
}

describe("pctChange / halfSampleDrift / classifyDriftPattern", () => {
  it("computes relative percent change", () => {
    expect(pctChange(100, 110)).toBeCloseTo(10);
    expect(pctChange(0, 1)).toBeNull();
    expect(pctChange(null, 1)).toBeNull();
  });

  it("splits samples into half medians", () => {
    const half = halfSampleDrift([1, 1, 1, 1, 2, 2, 2, 2]);
    expect(half?.firstMedian).toBe(1);
    expect(half?.secondMedian).toBe(2);
    expect(half?.pctChange).toBeCloseTo(100);
    expect(halfSampleDrift([1, 2, 3])).toBeNull();
  });

  it("classifies patterns", () => {
    expect(classifyDriftPattern([10, 10.1, 10.05])).toBe("stable");
    expect(classifyDriftPattern([10, 12, 14])).toBe("monotonic-increase");
    expect(classifyDriftPattern([14, 12, 10])).toBe("monotonic-decrease");
    expect(classifyDriftPattern([10, 14, 11])).toBe("jitter");
    expect(classifyDriftPattern([null, null])).toBe("did-not-converge");
    expect(classifyDriftPattern([10])).toBe("n/a");
  });
});

describe("formatBulkDriftLog", () => {
  it("logs all four strategies with drift columns", () => {
    const cells = [
      cell({
        key: "pretext-first-render-n10000",
        strategy: "pretext",
        drift: 0,
        summary: { p50: 4, min: 4, max: 4, n: 500 },
        nSamples: 500,
      }),
      cell({
        key: "dom-batched-first-render-n10000",
        strategy: "dom-batched",
        drift: 0.06,
        summary: { p50: 440, min: 430, max: 456.4, n: 67 },
        nSamples: 67,
        didNotConverge: true,
        stopReason: "timed-budget",
      }),
      cell({
        key: "canvas-first-render-n10000",
        strategy: "canvas",
        drift: 0.1,
        summary: { p50: 13, min: 12, max: 13.3, n: 500 },
        nSamples: 500,
      }),
      cell({
        key: "dom-thrashed-re-layout-n10000",
        strategy: "dom-thrashed",
        drift: null,
        summary: null,
        nSamples: 0,
        didNotConverge: true,
        stopReason: "wall-cap",
        scenario: "re-layout",
      }),
    ];

    const lines = bulkDriftLogLines(cells);
    expect(lines.map((l) => l.strategy).sort()).toEqual([
      "canvas",
      "dom-batched",
      "dom-thrashed",
      "pretext",
    ]);

    const text = formatBulkDriftLog(cells);
    expect(text).toContain("key\tn\tp50_ms\tdrift\tdnc\tstop");
    expect(text).toContain("pretext-first-render-n10000\t500\t4.000\t0.000\tfalse\t-");
    expect(text).toContain(
      "dom-batched-first-render-n10000\t67\t440.000\t0.060\ttrue\ttimed-budget",
    );
    expect(text).toContain("dom-thrashed-re-layout-n10000\t0\t-\t-\ttrue\twall-cap");
  });
});

describe("consecutiveRunDrift / strategyGapOverlaps", () => {
  it("tracks consecutive Δ% and flags large above-resolution swings", () => {
    const mkRun = (label: string, p50: number) => ({
      host: { browser: { name: "Chrome" } },
      page: {
        label,
        env: { timerPrecisionMs: 0.1 },
        cells: [
          cell({
            key: "pretext-first-render-n10000",
            strategy: "pretext",
            scenario: "first-render",
            drift: 0,
            summary: { p50, min: p50, max: p50, n: 500 },
            nSamples: 500,
            samples: Array.from({ length: 8 }, () => p50),
          }),
          cell({
            key: "canvas-first-render-n10000",
            strategy: "canvas",
            scenario: "first-render",
            drift: 0,
            summary: { p50: 13, min: 13, max: 13, n: 500 },
            nSamples: 500,
            samples: Array.from({ length: 8 }, () => 13),
          }),
        ],
      },
    });

    const rows = consecutiveRunDrift(
      [mkRun("c:r1", 4), mkRun("c:r2", 4), mkRun("c:r3", 4)],
      { paragraphCount: 10_000 },
    );
    const pretext = rows.find((r) => r.strategy === "pretext")!;
    expect(pretext.pattern).toBe("stable");
    expect(pretext.deltasPct.every((d) => d === 0)).toBe(true);
    expect(pretext.flagged).toBe(false);

    const rising = consecutiveRunDrift(
      [mkRun("c:r1", 100), mkRun("c:r2", 110), mkRun("c:r3", 121)],
      { paragraphCount: 10_000, flagPct: 5 },
    );
    const risingPretext = rising.find((r) => r.strategy === "pretext")!;
    expect(risingPretext.pattern).toBe("monotonic-increase");
    expect(risingPretext.flagged).toBe(true);
    expect(risingPretext.flagReason).toMatch(/exceeds 5/);
  });

  it("detects strategy-gap overlap from cross-run spans", () => {
    const mk = (label: string, pretext: number, canvas: number) => ({
      host: { browser: { name: "Chrome" } },
      page: {
        label,
        env: { timerPrecisionMs: 0.1 },
        cells: [
          cell({
            key: "pretext-first-render-n10000",
            strategy: "pretext",
            scenario: "first-render",
            drift: 0,
            summary: { p50: pretext, min: pretext, max: pretext, n: 500 },
            nSamples: 500,
          }),
          cell({
            key: "canvas-first-render-n10000",
            strategy: "canvas",
            scenario: "first-render",
            drift: 0,
            summary: { p50: canvas, min: canvas, max: canvas, n: 500 },
            nSamples: 500,
          }),
        ],
      },
    });

    const clear = strategyGapOverlaps(
      consecutiveRunDrift([mk("r1", 4, 13), mk("r2", 4, 13), mk("r3", 4, 13)]),
    );
    expect(clear.some((g) => g.overlaps)).toBe(false);

    const overlap = strategyGapOverlaps(
      consecutiveRunDrift([mk("r1", 4, 10), mk("r2", 9, 10), mk("r3", 9.5, 10)]),
    );
    expect(overlap.some((g) => g.faster === "pretext" && g.overlaps)).toBe(true);
  });
});
