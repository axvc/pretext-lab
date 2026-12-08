import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { pageRecord } from "../results/testing";
import {
  buildBulkPageRunRecord,
  bulkCellKey,
  cellDrift,
  runBulkSession,
  type BulkCellResult,
} from "./bulk-session";
import { BULK_BATCH_SIZE } from "./bulk-sampling";
import type { BulkStrategy, BulkStrategyName } from "./strategies/bulk-types";
import { BULK_STRATEGY_NAMES } from "./strategies/bulk-types";

function fakeBulk(name: BulkStrategyName, passMs = 1): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts) => ({
      prepareMs: 2,
      measureAll: (widthPx) => {
        // Burn a little wall time so budget estimates stay finite in node.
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
      expect(r.perParagraphMs).toBeCloseTo(r.summary!.p50 / 10, 5);
      expect(r.totalTimedMs).toBeGreaterThan(0);
      expect(r.drift).toBeGreaterThanOrEqual(0);
      expect(r.key).toBe(bulkCellKey(r.strategy, r.scenario, 10));
    }
    const keys = results.map((r) => r.key);
    expect(keys).toContain("dom-batched-first-render-n10");
    expect(keys).toContain("pretext-re-layout-n10");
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

  it("refuses when allowTruncation is false and the budget cannot fit", async () => {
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
          upfrontBudget: true,
        },
        {},
        deps,
      ),
    ).rejects.toThrow(/budget preflight refused/);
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
      },
      cells,
    });

    expect(record.config.batchSize).toBe(1);
    expect(record.config.mode).toBe("bulk");
    expect(record.cells[0]?.nSamples).toBe(3);
    expect(record.cells[0]?.prepareMs).toBe(1);
    expect(record.cells[0]?.perParagraphMs).toBe(0.2);
    expect(parsePageRunRecord(record).ok).toBe(true);

    // Exp 01 / old records still validate after the schema extension.
    expect(parsePageRunRecord(pageRecord()).ok).toBe(true);
  });
});
