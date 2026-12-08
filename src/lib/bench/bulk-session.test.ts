import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { pageRecord } from "../results/testing";
import {
  BULK_BATCH_SIZE,
  BULK_DEEP_TARGET_N,
  BULK_DID_NOT_CONVERGE_ERROR,
  BULK_DID_NOT_CONVERGE_MESSAGE,
} from "./bulk-sampling";
import {
  buildBulkPageRunRecord,
  bulkCellKey,
  cellDrift,
  estimateBulkSessionBudgets,
  runBulkSession,
  samplingTierLabel,
  type BulkCellResult,
} from "./bulk-session";
import type { BulkStrategy, BulkStrategyName } from "./strategies/bulk-types";
import { BULK_STRATEGY_NAMES } from "./strategies/bulk-types";
import { heapsVocabularySize, BULK_FIXTURE_DEFAULTS, bulkFixture } from "./text-fixtures";

function fakeBulk(
  name: BulkStrategyName,
  passMs = 1,
  onWidth?: (widthPx: number) => void,
): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts) => ({
      prepareMs: 2,
      measureAll: (widthPx) => {
        onWidth?.(widthPx);
        const until = performance.now() + passMs;
        while (performance.now() < until) {
          /* spin */
        }
        return texts.map((_, i) => widthPx + i);
      },
    }),
  };
}

const fakeMap = Object.fromEntries(
  BULK_STRATEGY_NAMES.map((name) => [name, fakeBulk(name, 0.05)]),
) as Record<BulkStrategyName, BulkStrategy>;

const deps = {
  strategies: fakeMap,
  waitForFonts: async () => {},
  waitForIdle: async () => {},
};

const env = {
  userAgent: "test",
  browserName: "Chrome",
  timerPrecisionMs: 0.1,
  crossOriginIsolated: false,
  devicePixelRatio: 1,
  hardwareConcurrency: 8,
};

describe("runBulkSession", () => {
  it("runs N=10 for all four series and both scenarios with batchSize 1", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render", "re-layout"],
        strategies: [...BULK_STRATEGY_NAMES],
        warmup: 2,
        iterations: 8,
        maxDurationMs: 30_000,
      },
      {},
      deps,
    );

    expect(results).toHaveLength(8); // 4 strategies × 2 scenarios
    for (const r of results) {
      expect(r.error).toBeNull();
      expect(r.batchSize).toBe(BULK_BATCH_SIZE);
      expect(r.batchSize).toBe(1);
      expect(r.nSamples).toBe(8);
      expect(r.summary?.n).toBe(8);
      expect(r.prepareMs).toBe(2);
      expect(r.layoutMs).toBe(r.summary!.p50);
      expect(r.cacheState).toBe("cold");
      expect(r.perParagraphMs).toBeCloseTo(r.summary!.p50 / 10, 5);
      expect(r.totalTimedMs).toBeGreaterThan(0);
      expect(r.drift).toBeGreaterThanOrEqual(0);
      expect(r.key).toBe(bulkCellKey(r.strategy, r.scenario, 10));
    }
    const keys = results.map((r) => r.key);
    expect(keys).toContain("dom-batched-first-render-n10");
    expect(keys).toContain("pretext-re-layout-n10");
  });

  it("without iterations uses the tier target (500 for a cheap pass)", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 2,
        // iterations omitted on purpose
        maxDurationMs: 60_000, // clamped to 30 s; cheap pass still fits deep
        sampleCostMsByKey: { "canvas-first-render-n10": 2 },
      },
      {},
      deps,
    );
    expect(results).toHaveLength(1);
    expect(results[0]!.error).toBeNull();
    expect(results[0]!.didNotConverge).toBe(false);
    expect(results[0]!.nSamples).toBe(BULK_DEEP_TARGET_N);
    expect(results[0]!.samplingTier).toBe("deep");
  });

  it("stops at 30 s and records didNotConverge (AXV-758)", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 1,
          measureAll: () => {
            clock += 12_000;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 10,
        // Omit override so the cell uses the 30 s convergence ceiling.
        sampleCostMsByKey: { "canvas-first-render-n10": 12_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    expect(results).toHaveLength(1);
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.truncated).toBe(true);
    expect(cell.error).toBeNull();
    expect(cell.nSamples).toBeGreaterThan(0);
    expect(cell.nSamples).toBeLessThan(10);
    expect(cell.summary).not.toBeNull();
    const record = buildBulkPageRunRecord({
      experiment: "02-bulk-harness",
      startedAt: new Date("2026-12-08T00:00:00Z"),
      finishedAt: new Date("2026-12-08T00:01:00Z"),
      env,
      config: {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
      },
      cells: results,
    });
    expect(record.cells[0]!.didNotConverge).toBe(true);
    // Non-convergence keeps the truncated percentile policy: p50 only.
    expect(record.cells[0]!.summary).not.toHaveProperty("p95");
    expect(record.cells[0]!.summary).not.toHaveProperty("p99");
    expect(parsePageRunRecord(record).ok).toBe(true);
  });

  it("records DidNotConverge when one pass already exceeds 30 s", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [10_000],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 10,
        sampleCostMsByKey: { "canvas-first-render-n10000": 33_799 },
      },
      {},
      deps,
    );
    expect(results).toHaveLength(1);
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.nSamples).toBe(0);
    expect(cell.summary).toBeNull();
    expect(cell.error).toEqual({
      name: BULK_DID_NOT_CONVERGE_ERROR,
      message: BULK_DID_NOT_CONVERGE_MESSAGE,
    });
  });

  it("counts afterSample restore toward the 30 s stop", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            // Timed sample and afterSample restore each advance the wall clock.
            clock += 10_000;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [3],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 10,
        sampleCostMsByKey: { "canvas-re-layout-n3": 10_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    // Per iteration: 10 s measure + 10 s restore. Second sample starts at 20 s,
    // finishes at 40 s; third is refused. afterSample is what pushes past 30 s.
    expect(cell.didNotConverge).toBe(true);
    expect(cell.nSamples).toBe(2);
  });

  it("short-budget smoke truncation is not didNotConverge", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            clock += 20;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 100,
        maxDurationMs: 50,
        sampleCostMsByKey: { "canvas-first-render-n10": 20 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    expect(cell.truncated).toBe(true);
    expect(cell.didNotConverge).toBe(false);
    expect(cell.nSamples).toBeGreaterThan(0);
    expect(cell.nSamples).toBeLessThan(100);
  });

  it("re-layout timed ops are exactly one 600→480 change (restore outside timer)", async () => {
    const widths: number[] = [];
    const strategies = {
      ...fakeMap,
      canvas: fakeBulk("canvas", 0.05, (w) => widths.push(w)),
    };
    await runBulkSession(
      {
        paragraphCounts: [3],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 1,
        iterations: 3,
        maxDurationMs: 30_000,
        widthPx: 600,
        reLayoutWidthPx: 480,
      },
      {},
      { ...deps, strategies },
    );

    // Drop establish + estimate/warmup traffic; look at trailing timed+restore pairs.
    // Each timed sample: 480 then restore 600. Last three timed ops → [480,600] × 3.
    const trailing = widths.slice(-6);
    expect(trailing).toEqual([480, 600, 480, 600, 480, 600]);

    // Across the whole cell, every 480 is preceded by a 600 (state was at 600).
    for (let i = 0; i < widths.length; i++) {
      if (widths[i] === 480 && i > 0) {
        expect(widths[i - 1]).toBe(600);
      }
    }
  });

  it("isolates a failing strategy without stopping others", async () => {
    const strategies = {
      ...fakeMap,
      pretext: {
        name: "pretext" as const,
        prepareForTexts: async () => {
          throw new RangeError('Pretext rejected font "boom": bad');
        },
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["dom-batched", "pretext"],
        warmup: 1,
        iterations: 3,
        maxDurationMs: 10_000,
      },
      {},
      { ...deps, strategies },
    );
    expect(results.find((r) => r.strategy === "pretext")?.error?.name).toBe("RangeError");
    expect(results.find((r) => r.strategy === "dom-batched")?.error).toBeNull();
  });

  it("refuses before any timing when allowTruncation is false", async () => {
    let timedCalls = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: (widthPx: number) => {
            timedCalls += 1;
            return texts.map(() => widthPx);
          },
        }),
      },
    };
    await expect(
      runBulkSession(
        {
          paragraphCounts: [10],
          scenarios: ["first-render"],
          strategies: ["canvas"],
          warmup: 1,
          iterations: 500,
          maxDurationMs: 1,
          allowTruncation: false,
          sampleCostMsByKey: { "canvas-first-render-n10": 50 },
        },
        {},
        { ...deps, strategies },
      ),
    ).rejects.toThrow(/budget preflight refused before timing/);
    // Preflight may call measureAll for estimates; the session must not enter the timed loop.
    // With explicit sampleCostMsByKey, estimateBulkSessionBudgets skips measureAll entirely.
    expect(timedCalls).toBe(0);
  });

  it("tears down prepared measurers during refusing preflight and after success", async () => {
    let tornDown = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: (widthPx: number) => {
            const until = performance.now() + 15;
            while (performance.now() < until) {
              /* expensive enough that 500 samples will not fit in 5ms */
            }
            return texts.map(() => widthPx);
          },
          teardown: () => {
            tornDown += 1;
          },
        }),
      },
    };
    await expect(
      runBulkSession(
        {
          paragraphCounts: [10],
          scenarios: ["first-render"],
          strategies: ["canvas"],
          warmup: 1,
          iterations: 500,
          maxDurationMs: 5,
          allowTruncation: false,
        },
        {},
        { ...deps, strategies },
      ),
    ).rejects.toThrow(/budget preflight refused/);
    expect(tornDown).toBeGreaterThanOrEqual(1);

    tornDown = 0;
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 1,
        iterations: 2,
        maxDurationMs: 30_000,
      },
      {},
      { ...deps, strategies },
    );
    expect(tornDown).toBe(1);
  });

  it("pins vocabulary so small N is a prefix of large N", async () => {
    const vocabularySize = heapsVocabularySize(1000, BULK_FIXTURE_DEFAULTS.meanChars);
    const record = buildBulkPageRunRecord({
      experiment: "02-bulk-harness",
      startedAt: new Date("2026-12-08T00:00:00Z"),
      finishedAt: new Date("2026-12-08T00:01:00Z"),
      env,
      config: {
        paragraphCounts: [10, 100],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 1,
        iterations: 1,
        vocabularySize,
      },
      cells: [],
    });
    expect(record.config.vocabularySize).toBe(vocabularySize);
    expect(record.fixtures[0]!.params.vocabularySize).toBe(vocabularySize);
    const small = bulkFixture(10, { vocabularySize });
    const large = bulkFixture(100, { vocabularySize });
    expect(large.slice(0, 10)).toEqual(small);
  });
});

describe("samplingTierLabel", () => {
  it("marks overridden iterations", () => {
    expect(
      samplingTierLabel({ targetN: 20, planTier: "deep", iterationsOverride: 20 }),
    ).toBe("overridden:capped");
    expect(
      samplingTierLabel({ targetN: 500, planTier: "shallow", iterationsOverride: 500 }),
    ).toBe("overridden:deep");
  });
});

describe("estimateBulkSessionBudgets", () => {
  it("returns assessments with bulk cell keys", async () => {
    const assessments = await estimateBulkSessionBudgets(
      {
        paragraphCounts: [10],
        scenarios: ["first-render", "re-layout"],
        strategies: ["canvas", "pretext"],
        warmup: 1,
        sampleCostMsByKey: {
          "canvas-first-render-n10": 2,
          "canvas-re-layout-n10": 3,
          "pretext-first-render-n10": 1,
          "pretext-re-layout-n10": 1.5,
        },
      },
      {},
      deps,
    );
    expect(assessments.map((a) => a.key).sort()).toEqual([
      "canvas-first-render-n10",
      "canvas-re-layout-n10",
      "pretext-first-render-n10",
      "pretext-re-layout-n10",
    ]);
  });
});

describe("identical and cacheState", () => {
  it("records warm cacheState on cells and config", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 1,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "warm",
        identical: true,
      },
      {},
      deps,
    );
    expect(results[0]!.cacheState).toBe("warm");
    const record = buildBulkPageRunRecord({
      experiment: "02-bulk-harness",
      startedAt: new Date("2026-12-08T00:00:00Z"),
      finishedAt: new Date("2026-12-08T00:01:00Z"),
      env,
      config: {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        identical: true,
        cacheState: "warm",
      },
      cells: results,
    });
    expect(record.config.identical).toBe(true);
    expect(record.config.cacheState).toBe("warm");
    expect(record.fixtures[0]!.params.identical).toBe(true);
    expect(record.cells[0]!.cacheState).toBe("warm");
  });
});

describe("buildBulkPageRunRecord", () => {
  it("validates and keeps Exp 01 records valid", () => {
    const cells: BulkCellResult[] = [
      {
        key: "canvas-first-render-n10",
        strategy: "canvas",
        scenario: "first-render",
        paragraphCount: 10,
        prepareMs: 1,
        setupMs: 1,
        layoutMs: 2,
        batchSize: 1,
        samples: [1, 2, 3],
        nSamples: 3,
        truncated: false,
        didNotConverge: false,
        summary: {
          p50: 2,
          p95: 3,
          p99: 3,
          mean: 2,
          stdDev: 0.5,
          min: 1,
          max: 3,
          n: 3,
        },
        totalTimedMs: 6,
        perParagraphMs: 0.2,
        drift: cellDrift({
          p50: 2,
          mean: 2,
          stdDev: 0.5,
          min: 1,
          max: 3,
          n: 3,
        }),
        cacheState: "cold",
        error: null,
      },
    ];

    const record = buildBulkPageRunRecord({
      experiment: "02-bulk-harness",
      startedAt: new Date("2026-12-08T00:00:00Z"),
      finishedAt: new Date("2026-12-08T00:01:00Z"),
      env,
      config: {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 5,
        iterations: 3,
        maxDurationMs: 30_000,
        identical: true,
        cacheState: "warm",
      },
      cells,
    });

    expect(record.config.batchSize).toBe(1);
    expect(record.config.mode).toBe("bulk");
    expect(record.config.identical).toBe(true);
    expect(record.config.cacheState).toBe("warm");
    expect(record.fixtures[0]?.params.identical).toBe(true);
    expect(record.fixtures[0]?.id).toContain("identical");
    expect(record.cells[0]?.nSamples).toBe(3);
    expect(record.cells[0]?.prepareMs).toBe(1);
    expect(record.cells[0]?.layoutMs).toBe(2);
    expect(record.cells[0]?.perParagraphMs).toBe(0.2);
    expect(parsePageRunRecord(record).ok).toBe(true);
    expect(parsePageRunRecord(pageRecord()).ok).toBe(true);
  });
});
