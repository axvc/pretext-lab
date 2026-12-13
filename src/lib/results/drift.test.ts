import { describe, expect, it } from "vitest";
import {
  bulkDriftLogLines,
  classifyDriftPattern,
  compareRunsChronologically,
  consecutiveRunDrift,
  driftPublicationVerdict,
  formatBulkDriftLog,
  halfSampleDrift,
  missingMeasuredStrategies,
  pctChange,
  strategyGapOverlaps,
  type DriftCellLike,
  type ConsecutiveDriftRunLike,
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

function mkRun(opts: {
  label: string;
  startedAt?: string;
  runId?: string;
  status?: string;
  browser?: string;
  cells?: DriftCellLike[];
  p50?: number;
}): ConsecutiveDriftRunLike & { status?: string; runId?: string } {
  const p50 = opts.p50 ?? 4;
  return {
    runId: opts.runId ?? opts.label,
    status: opts.status ?? "accepted",
    host: { browser: { name: opts.browser ?? "Chrome" } },
    page: {
      label: opts.label,
      startedAt: opts.startedAt,
      env: { timerPrecisionMs: 0.1 },
      cells:
        opts.cells ??
        [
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

describe("chronological consecutiveRunDrift", () => {
  it("sorts by page.startedAt even when :rN labels disagree", () => {
    // Mirrors Firefox matrix: r1, r3, r2 in wall time; canvas 34, 34, 32.
    const runs = [
      mkRun({
        label: "exp02:firefox:r2",
        startedAt: "2026-12-10T03:36:53.000Z",
        runId: "late-r2",
        browser: "Firefox",
        cells: [
          cell({
            key: "canvas-re-layout-n10000",
            strategy: "canvas",
            scenario: "re-layout",
            summary: { p50: 32, n: 500 },
            nSamples: 500,
          }),
        ],
      }),
      mkRun({
        label: "exp02:firefox:r1",
        startedAt: "2026-12-10T02:31:55.000Z",
        runId: "early-r1",
        browser: "Firefox",
        cells: [
          cell({
            key: "canvas-re-layout-n10000",
            strategy: "canvas",
            scenario: "re-layout",
            summary: { p50: 34, n: 500 },
            nSamples: 500,
          }),
        ],
      }),
      mkRun({
        label: "exp02:firefox:r3",
        startedAt: "2026-12-10T02:44:02.000Z",
        runId: "mid-r3",
        browser: "Firefox",
        cells: [
          cell({
            key: "canvas-re-layout-n10000",
            strategy: "canvas",
            scenario: "re-layout",
            summary: { p50: 34, n: 500 },
            nSamples: 500,
          }),
        ],
      }),
    ];

    const sorted = [...runs].sort(compareRunsChronologically);
    expect(sorted.map((r) => r.page.label)).toEqual([
      "exp02:firefox:r1",
      "exp02:firefox:r3",
      "exp02:firefox:r2",
    ]);

    const rows = consecutiveRunDrift(runs, { paragraphCount: 10_000 });
    const canvas = rows.find((r) => r.key === "canvas-re-layout-n10000")!;
    expect(canvas.repeatLabels).toEqual(["r1", "r3", "r2"]);
    expect(canvas.p50s).toEqual([34, 34, 32]);
    expect(canvas.deltasPct[0]).toBeCloseTo(0);
    expect(canvas.deltasPct[1]).toBeCloseTo(((32 - 34) / 34) * 100);
    // Chronological series steps down once; it is not a 34->32->34 rebound.
    expect(canvas.pattern).toBe("jitter");
    expect(canvas.flagged).toBe(true);
  });

  it("falls back to :rN then runId when startedAt is missing", () => {
    const runs = [
      mkRun({ label: "c:r2", runId: "b", p50: 2 }),
      mkRun({ label: "c:r1", runId: "a", p50: 1 }),
      mkRun({ label: "c:r3", runId: "c", p50: 3 }),
    ];
    const rows = consecutiveRunDrift(runs, { paragraphCount: 10_000 });
    const pretext = rows.find((r) => r.strategy === "pretext")!;
    expect(pretext.repeatLabels).toEqual(["r1", "r2", "r3"]);
    expect(pretext.p50s).toEqual([1, 2, 3]);
  });

  it("tracks consecutive delta % and flags large above-resolution swings", () => {
    const rows = consecutiveRunDrift(
      [
        mkRun({ label: "c:r1", startedAt: "2026-12-10T01:00:00.000Z", p50: 4 }),
        mkRun({ label: "c:r2", startedAt: "2026-12-10T02:00:00.000Z", p50: 4 }),
        mkRun({ label: "c:r3", startedAt: "2026-12-10T03:00:00.000Z", p50: 4 }),
      ],
      { paragraphCount: 10_000 },
    );
    const pretext = rows.find((r) => r.strategy === "pretext")!;
    expect(pretext.pattern).toBe("stable");
    expect(pretext.flagged).toBe(false);

    const rising = consecutiveRunDrift(
      [
        mkRun({ label: "c:r1", startedAt: "2026-12-10T01:00:00.000Z", p50: 100 }),
        mkRun({ label: "c:r2", startedAt: "2026-12-10T02:00:00.000Z", p50: 110 }),
        mkRun({ label: "c:r3", startedAt: "2026-12-10T03:00:00.000Z", p50: 121 }),
      ],
      { paragraphCount: 10_000, flagPct: 5 },
    );
    const risingPretext = rising.find((r) => r.strategy === "pretext")!;
    expect(risingPretext.pattern).toBe("monotonic-increase");
    expect(risingPretext.flagged).toBe(true);
    expect(risingPretext.flagReason).toMatch(/exceeds 5/);
  });

  it("detects strategy-gap overlap from cross-run spans", () => {
    const mk = (label: string, startedAt: string, pretext: number, canvas: number) =>
      mkRun({
        label,
        startedAt,
        cells: [
          cell({
            key: "pretext-first-render-n10000",
            strategy: "pretext",
            scenario: "first-render",
            summary: { p50: pretext, n: 500 },
            nSamples: 500,
          }),
          cell({
            key: "canvas-first-render-n10000",
            strategy: "canvas",
            scenario: "first-render",
            summary: { p50: canvas, n: 500 },
            nSamples: 500,
          }),
        ],
      });

    const clear = strategyGapOverlaps(
      consecutiveRunDrift([
        mk("r1", "2026-12-10T01:00:00.000Z", 4, 13),
        mk("r2", "2026-12-10T02:00:00.000Z", 4, 13),
        mk("r3", "2026-12-10T03:00:00.000Z", 4, 13),
      ]),
    );
    expect(clear.some((g) => g.overlaps)).toBe(false);

    const overlap = strategyGapOverlaps(
      consecutiveRunDrift([
        mk("r1", "2026-12-10T01:00:00.000Z", 4, 10),
        mk("r2", "2026-12-10T02:00:00.000Z", 9, 10),
        mk("r3", "2026-12-10T03:00:00.000Z", 9.5, 10),
      ]),
    );
    expect(overlap.some((g) => g.faster === "pretext" && g.overlaps)).toBe(true);
  });

  it("reports missing measured strategies for gap notes", () => {
    const runs = [
      mkRun({
        label: "c:r1",
        startedAt: "2026-12-10T01:00:00.000Z",
        cells: [
          cell({
            key: "pretext-re-layout-n10000",
            strategy: "pretext",
            scenario: "re-layout",
            summary: { p50: 3, n: 500 },
            nSamples: 500,
          }),
          cell({
            key: "dom-thrashed-re-layout-n10000",
            strategy: "dom-thrashed",
            scenario: "re-layout",
            summary: null,
            nSamples: 0,
            didNotConverge: true,
            stopReason: "wall-cap",
          }),
        ],
      }),
      mkRun({
        label: "c:r2",
        startedAt: "2026-12-10T02:00:00.000Z",
        cells: [
          cell({
            key: "pretext-re-layout-n10000",
            strategy: "pretext",
            scenario: "re-layout",
            summary: { p50: 3, n: 500 },
            nSamples: 500,
          }),
          cell({
            key: "dom-thrashed-re-layout-n10000",
            strategy: "dom-thrashed",
            scenario: "re-layout",
            summary: null,
            nSamples: 0,
            didNotConverge: true,
            stopReason: "wall-cap",
          }),
        ],
      }),
    ];
    const rows = consecutiveRunDrift(runs, { paragraphCount: 10_000 });
    const missing = missingMeasuredStrategies(rows);
    expect(missing).toEqual([
      {
        browser: "Chrome",
        scenario: "re-layout",
        missing: ["dom-thrashed"],
        measured: ["pretext"],
      },
    ]);
  });
});

describe("driftPublicationVerdict", () => {
  const twoChrome = [
    mkRun({ label: "c:r1", startedAt: "2026-12-10T01:00:00.000Z", status: "accepted" }),
    mkRun({ label: "c:r2", startedAt: "2026-12-10T02:00:00.000Z", status: "accepted" }),
  ];

  it("refuses clearance for rejected-only selections", () => {
    const rejected = [
      mkRun({ label: "s:r1", status: "rejected", browser: "Safari" }),
      mkRun({ label: "s:r2", status: "rejected", browser: "Safari" }),
    ];
    const rows = consecutiveRunDrift(rejected, { paragraphCount: 10_000 });
    const verdict = driftPublicationVerdict({
      selectedRuns: rejected,
      analyzedRuns: rejected,
      paragraphCount: 10_000,
      rows,
      gaps: strategyGapOverlaps(rows),
    });
    expect(verdict.kind).toBe("insufficient");
    if (verdict.kind === "insufficient") {
      expect(verdict.reason).toBe("rejected-only");
    }
    expect(verdict.message).toMatch(/cannot clear publication checks/);
    expect(verdict.message).not.toMatch(/no publication blocker/);
  });

  it("refuses clearance when no cells match --n", () => {
    const verdict = driftPublicationVerdict({
      selectedRuns: twoChrome,
      analyzedRuns: twoChrome,
      paragraphCount: 10_000,
      rows: [],
      gaps: [],
    });
    expect(verdict.kind).toBe("insufficient");
    if (verdict.kind === "insufficient") {
      expect(verdict.reason).toBe("no-matching-cells");
    }
    expect(verdict.message).toMatch(/--n 10000/);
    expect(verdict.message).not.toMatch(/no publication blocker/);
  });

  it("refuses clearance when a browser has only one repeat", () => {
    const single = [
      mkRun({
        label: "c:r1",
        startedAt: "2026-12-10T01:00:00.000Z",
        status: "accepted",
        cells: [
          cell({
            key: "pretext-first-render-n1000",
            strategy: "pretext",
            scenario: "first-render",
            input: { paragraphCount: 1000 },
            summary: { p50: 1, n: 500 },
            nSamples: 500,
          }),
        ],
      }),
    ];
    const rows = consecutiveRunDrift(single, { paragraphCount: 1000 });
    expect(rows.length).toBeGreaterThan(0);
    const verdict = driftPublicationVerdict({
      selectedRuns: single,
      analyzedRuns: single,
      paragraphCount: 1000,
      rows,
      gaps: strategyGapOverlaps(rows),
    });
    expect(verdict.kind).toBe("insufficient");
    if (verdict.kind === "insufficient") {
      expect(verdict.reason).toBe("insufficient-repeats");
    }
    expect(verdict.message).toMatch(/at least 2 repeats/);
    expect(verdict.message).not.toMatch(/no publication blocker/);
  });

  it("clears only when accepted, matching cells, and enough repeats", () => {
    const rows = consecutiveRunDrift(twoChrome, { paragraphCount: 10_000 });
    const gaps = strategyGapOverlaps(rows);
    const verdict = driftPublicationVerdict({
      selectedRuns: twoChrome,
      analyzedRuns: twoChrome,
      paragraphCount: 10_000,
      rows,
      gaps,
    });
    expect(verdict.kind).toBe("cleared");
    expect(verdict.message).toMatch(/no publication blocker/);
  });
});
