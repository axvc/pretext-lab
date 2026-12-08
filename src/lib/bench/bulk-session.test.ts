import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { pageRecord } from "../results/testing";
import { BULK_DEEP_TARGET_N } from "./bulk-sampling";
import {
  buildBulkPageRunRecord,
  bulkCellKey,
  cellDrift,
  estimateBulkSessionBudgets,
  runBulkSession,
  samplingTierLabel,
  type BulkCellResult,
} from "./bulk-session";
import { BULK_BATCH_SIZE } from "./bulk-sampling";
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
        maxDurationMs: 60_000,
        sampleCostMsByKey: { "canvas-first-render-n10": 2 },
      },
      {},
      deps,
    );
    expect(results).toHaveLength(1);
    expect(results[0]!.error).toBeNull();
    expect(results[0]!.nSamples).toBe(BULK_DEEP_TARGET_N);
    expect(results[0]!.samplingTier).toBe("deep");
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
