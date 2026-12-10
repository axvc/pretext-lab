import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { pageRecord } from "../results/testing";
import {
  BULK_BATCH_SIZE,
  BULK_CELL_WALL_CAP_MS,
  BULK_DEEP_TARGET_N,
  BULK_DID_NOT_CONVERGE_ERROR,
  BULK_DID_NOT_CONVERGE_MESSAGE,
  BULK_NON_CONVERGENCE_MS,
} from "./bulk-sampling";
import {
  BULK_CANARY_PREFERRED_P50_MS,
  BULK_CANARY_PRIMER_CALLS,
  BULK_CANARY_TARGET_P50_MS,
  buildBulkPageRunRecord,
  bulkCanaryCalibrateUntilMs,
  bulkCanaryCellKey,
  bulkCanaryP50FloorMs,
  bulkCellKey,
  cellDrift,
  classifyBulkStopReason,
  estimateBulkSessionBudgets,
  isBulkNonConvergenceBudget,
  runBulkCanary,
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

  it("stops at timed 30 s and records didNotConverge with stopReason (AXV-758/764)", async () => {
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
        // Omit override so the cell uses the 30 s timed ceiling.
        sampleCostMsByKey: { "canvas-first-render-n10": 12_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    expect(results).toHaveLength(1);
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.stopReason).toBe("timed-budget");
    expect(cell.truncated).toBe(true);
    expect(cell.error).toBeNull();
    expect(cell.nSamples).toBeGreaterThan(0);
    expect(cell.nSamples).toBeLessThan(10);
    expect(cell.totalTimedMs!).toBeGreaterThan(BULK_NON_CONVERGENCE_MS);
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
    expect(record.cells[0]!.stopReason).toBe("timed-budget");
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

  it("does not stop re-layout on restore when timed samples are still under 30 s (AXV-764)", async () => {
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
    // Establish 10 s, then sample+restore pairs. At wall 30 s timed is only ~10–20 s,
    // so the old 30 s wall stop must not truncate early (pilot re-layout bug).
    expect(cell.nSamples).toBeGreaterThan(1);
    expect((cell.totalTimedMs ?? 0)).toBeLessThanOrEqual(BULK_NON_CONVERGENCE_MS + 10_000);
    // Eventually hits timed 30 s or wall 60 s.
    expect(cell.didNotConverge).toBe(true);
    expect(cell.stopReason === "timed-budget" || cell.stopReason === "wall-cap").toBe(true);
  });

  it("stops on the 60 s wall cap when restore dominates timed work", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: (widthPx: number) => {
            // Cheap timed 480; expensive restore/establish 600 burns the wall.
            clock += widthPx === 480 ? 1_000 : 14_000;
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
        iterations: 50,
        sampleCostMsByKey: { "canvas-re-layout-n3": 1_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.stopReason).toBe("wall-cap");
    expect(cell.totalTimedMs!).toBeLessThan(BULK_NON_CONVERGENCE_MS);
    expect(clock).toBeGreaterThanOrEqual(BULK_CELL_WALL_CAP_MS);
  });

  it("does not truncate on yield/restore when timed samples fit the duration budget", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: (widthPx: number) => {
            // Timed 480 sample: 2 ms. Restore / establish 600: 20 ms wall, not timed budget.
            clock += widthPx === 480 ? 2 : 20;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [100],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 50,
        maxDurationMs: 200,
        sampleCostMsByKey: { "canvas-re-layout-n100": 2 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    // 50 × 2 ms timed = 100 ms fits the 200 ms budget. Restore wall is much larger
    // and would have truncated if maxDurationMs still used wall-including-restore.
    expect(cell.truncated).toBe(false);
    expect(cell.didNotConverge).toBe(false);
    expect(cell.nSamples).toBe(50);
    expect(cell.totalTimedMs).toBe(100);
    expect(clock).toBeGreaterThan(200);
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

  it("aborts estimate warmup when the cell wall (incl. restore) reaches the 60 s cap", async () => {
    let clock = 0;
    let measureCalls = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            measureCalls += 1;
            // 20 s measure; re-layout restore is another 20 s via afterSample.
            clock += 20_000;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [5],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 5,
        iterations: 10,
        // No sampleCostMsByKey: force real estimate with default-like warmup depth.
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.nSamples).toBe(0);
    // establish (1) + estimate passes with restore must stop before burning all warmups
    // against the 60 s wall (or a single timed pass ≥ 30 s).
    expect(measureCalls).toBeLessThan(5 + 1 + 1 + 2);
    expect(clock).toBeGreaterThanOrEqual(BULK_NON_CONVERGENCE_MS);
  });

  it("capped tier that finishes inside 30 s is not didNotConverge", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            clock += 8_000;
            return texts.map(() => 1);
          },
        }),
      },
    };
    const results = await runBulkSession(
      {
        paragraphCounts: [100],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 0,
        // iterations omitted: plan caps to floor(30000/8000)=3
        sampleCostMsByKey: { "canvas-first-render-n100": 8_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    expect(cell.error).toBeNull();
    expect(cell.didNotConverge).toBe(false);
    expect(cell.truncated).toBe(false);
    expect(cell.nSamples).toBe(3);
    expect(cell.samplingTier).toBe("capped");
    expect(clock).toBeLessThan(30_000);
  });

  it("completing planned samples is converged even when totalTimedMs slightly overshoots (AXV-766)", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            clock += 20_000;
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
        iterations: 2,
        sampleCostMsByKey: { "canvas-first-render-n10": 20_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    // Both target samples ran; totalTimedMs overshoots the 30 s timed budget.
    expect(cell.nSamples).toBe(2);
    expect(cell.truncated).toBe(false);
    expect(cell.didNotConverge).toBe(false);
    expect(cell.stopReason).toBeUndefined();
    expect(cell.totalTimedMs!).toBeGreaterThan(BULK_NON_CONVERGENCE_MS);
  });

  it("allowTruncation false records DidNotConverge for the 30 s rule and continues", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas", "pretext"],
        warmup: 0,
        iterations: 10,
        allowTruncation: false,
        sampleCostMsByKey: {
          "canvas-first-render-n10": 33_799,
          "pretext-first-render-n10": 1,
        },
      },
      {},
      deps,
    );
    expect(results).toHaveLength(2);
    const slow = results.find((r) => r.strategy === "canvas")!;
    const fast = results.find((r) => r.strategy === "pretext")!;
    expect(slow.didNotConverge).toBe(true);
    expect(slow.error?.name).toBe(BULK_DID_NOT_CONVERGE_ERROR);
    expect(fast.didNotConverge).toBe(false);
    expect(fast.error).toBeNull();
    expect(fast.nSamples).toBe(10);
  });

  it("counts preflight measurement wall toward the 60 s wall cap (8 s passes)", async () => {
    const run = async (allowTruncation: boolean) => {
      let clock = 0;
      const strategies = {
        ...fakeMap,
        canvas: {
          name: "canvas" as const,
          prepareForTexts: async (texts: string[]) => ({
            prepareMs: 0,
            measureAll: () => {
              clock += 8_000;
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
          warmup: 5,
          // iterations omitted: capped from pass cost
          allowTruncation,
        },
        {},
        { ...deps, strategies, now: () => clock },
      );
      return { cell: results[0]!, clock };
    };

    const falsy = await run(false);
    const truthy = await run(true);
    expect(falsy.cell.didNotConverge).toBe(true);
    expect(truthy.cell.didNotConverge).toBe(true);
    // Preflight ~48 s; remaining wall still allows a couple of timed samples.
    expect(falsy.cell.stopReason).toBe("wall-cap");
    expect(truthy.cell.stopReason).toBe("wall-cap");
    expect(falsy.cell.nSamples).toBeGreaterThan(0);
    expect(truthy.cell.nSamples).toBeGreaterThan(0);
    expect(falsy.clock).toBeGreaterThanOrEqual(BULK_CELL_WALL_CAP_MS);
    expect(truthy.clock).toBeGreaterThanOrEqual(BULK_CELL_WALL_CAP_MS);
  });

  it("carries preflight wall without false DNC when capped n finishes under both limits", async () => {
    const run = async (allowTruncation: boolean) => {
      let clock = 0;
      const strategies = {
        ...fakeMap,
        canvas: {
          name: "canvas" as const,
          prepareForTexts: async (texts: string[]) => ({
            prepareMs: 0,
            measureAll: () => {
              clock += 4_000;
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
          warmup: 5,
          allowTruncation,
        },
        {},
        { ...deps, strategies, now: () => clock },
      );
      return { cell: results[0]!, clock };
    };

    const falsy = await run(false);
    const truthy = await run(true);
    // Preflight ~24 s + capped timed n=7 (~28 s) finishes under timed 30 s and wall 60 s.
    // Old 30 s wall would have marked DNC; AXV-764 must not.
    expect(falsy.cell.didNotConverge).toBe(false);
    expect(truthy.cell.didNotConverge).toBe(false);
    expect(falsy.cell.nSamples).toBe(7);
    expect(truthy.cell.nSamples).toBe(7);
    expect(falsy.cell.totalTimedMs).toBe(28_000);
    expect(falsy.clock).toBeGreaterThan(28_000); // includes carried preflight wall
    expect(falsy.clock).toBeLessThan(BULK_CELL_WALL_CAP_MS);
  });

  it("upfrontBudget also carries preflight wall into the 60 s wall cap", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            clock += 8_000;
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
        warmup: 5,
        allowTruncation: true,
        upfrontBudget: true,
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    expect(results[0]!.didNotConverge).toBe(true);
    expect(results[0]!.stopReason).toBe("wall-cap");
    expect(results[0]!.nSamples).toBeGreaterThan(0);
  });

  it("caller-supplied sampleCostMsByKey does not invent preflight wall", async () => {
    let clock = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            clock += 8_000;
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
        warmup: 5,
        allowTruncation: false,
        sampleCostMsByKey: { "canvas-first-render-n10": 8_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    // No preflight measure; capped n=3 finishes in 24 s.
    expect(cell.didNotConverge).toBe(false);
    expect(cell.nSamples).toBe(3);
    expect(clock).toBe(24_000);
  });

  it("upfrontBudget with allowTruncation true keeps samples until timed 30 s or wall 60 s", async () => {
    let clock = 0;
    let measureCalls = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            measureCalls += 1;
            clock += 8_000;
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
        warmup: 1,
        iterations: 10,
        allowTruncation: true,
        upfrontBudget: true,
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    // Preflight 16 s; remaining budget still collects timed samples.
    expect(cell.didNotConverge).toBe(true);
    expect(cell.stopReason).toBe("timed-budget");
    expect(cell.nSamples).toBeGreaterThan(0);
    expect(cell.error).toBeNull();
    expect(cell.totalTimedMs!).toBeGreaterThan(BULK_NON_CONVERGENCE_MS);
    expect(measureCalls).toBeGreaterThan(2);
  });

  it("upfrontBudget with caller sampleCostMsByKey still times until the timed budget", async () => {
    let clock = 0;
    let measureCalls = 0;
    const strategies = {
      ...fakeMap,
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0,
          measureAll: () => {
            measureCalls += 1;
            clock += 8_000;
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
        warmup: 1,
        iterations: 10,
        allowTruncation: true,
        upfrontBudget: true,
        sampleCostMsByKey: { "canvas-first-render-n10": 8_000 },
      },
      {},
      { ...deps, strategies, now: () => clock },
    );
    const cell = results[0]!;
    expect(cell.didNotConverge).toBe(true);
    expect(cell.stopReason).toBe("timed-budget");
    expect(cell.nSamples).toBe(4);
    expect(cell.error).toBeNull();
    expect(clock).toBe(32_000);
    expect(measureCalls).toBe(4);
  });

  it("allowTruncation false still soft-paths would-truncate under the 30 s budget", async () => {
    const results = await runBulkSession(
      {
        paragraphCounts: [10],
        scenarios: ["first-render"],
        strategies: ["canvas"],
        warmup: 0,
        iterations: 10,
        allowTruncation: false,
        sampleCostMsByKey: { "canvas-first-render-n10": 8_000 },
      },
      {},
      deps,
    );
    expect(results[0]!.didNotConverge).toBe(true);
    expect(results[0]!.nSamples).toBe(0);
    expect(results[0]!.error?.name).toBe(BULK_DID_NOT_CONVERGE_ERROR);
  });

  it("re-layout establish over 30 s records DidNotConverge when allowTruncation is false", async () => {
    const run = async (allowTruncation: boolean) => {
      let clock = 0;
      const strategies = {
        ...fakeMap,
        canvas: {
          name: "canvas" as const,
          prepareForTexts: async (texts: string[]) => ({
            prepareMs: 0,
            measureAll: () => {
              clock += 34_000;
              return texts.map(() => 1);
            },
          }),
        },
      };
      const results = await runBulkSession(
        {
          paragraphCounts: [10_000],
          scenarios: ["re-layout"],
          strategies: ["canvas"],
          warmup: 5,
          allowTruncation,
        },
        {},
        { ...deps, strategies, now: () => clock },
      );
      return results[0]!;
    };

    await expect(run(false)).resolves.toMatchObject({
      didNotConverge: true,
      nSamples: 0,
      error: { name: BULK_DID_NOT_CONVERGE_ERROR },
    });
    await expect(run(true)).resolves.toMatchObject({
      didNotConverge: true,
      nSamples: 0,
      error: { name: BULK_DID_NOT_CONVERGE_ERROR },
    });
  });

  it("re-layout establishes 600px once when preflight measured the cell", async () => {
    const run = async (allowTruncation: boolean) => {
      let clock = 0;
      const widths: number[] = [];
      const strategies = {
        ...fakeMap,
        canvas: {
          name: "canvas" as const,
          prepareForTexts: async (texts: string[]) => ({
            prepareMs: 0,
            measureAll: (widthPx: number) => {
              clock += 5_000;
              widths.push(widthPx);
              return texts.map(() => 1);
            },
          }),
        },
      };
      const results = await runBulkSession(
        {
          paragraphCounts: [10],
          scenarios: ["re-layout"],
          strategies: ["canvas"],
          warmup: 0,
          iterations: 1,
          allowTruncation,
          widthPx: 600,
          reLayoutWidthPx: 480,
        },
        {},
        { ...deps, strategies, now: () => clock },
      );
      return { cell: results[0]!, widths, clock };
    };

    const falsy = await run(false);
    const truthy = await run(true);

    // One establish (600), then estimate passes and one timed 480; no second establish.
    expect(falsy.widths).toEqual([600, 480, 600, 480, 600, 480, 600]);
    expect(truthy.widths).toEqual(falsy.widths);
    expect(falsy.cell.nSamples).toBe(1);
    expect(truthy.cell.nSamples).toBe(1);
    // Wall 35 s is under the 60 s cap; timed work finished the requested n=1.
    expect(falsy.cell.didNotConverge).toBe(false);
    expect(truthy.cell.didNotConverge).toBe(false);
    expect(falsy.cell.error).toBeNull();
    expect(truthy.cell.error).toBeNull();
    expect(falsy.clock).toBe(35_000);
    expect(truthy.clock).toBe(35_000);
  });

  it("keeps at most one prepared cell live and one re-layout attached", async () => {
    let livePrepared = 0;
    let maxLivePrepared = 0;
    let attachedRelayout = 0;
    let maxAttachedRelayout = 0;
    let prepares = 0;
    let teardowns = 0;

    const probeStrategy = (name: "dom-batched" | "canvas"): BulkStrategy => ({
      name,
      prepareForTexts: async (texts, opts) => {
        prepares += 1;
        livePrepared += 1;
        maxLivePrepared = Math.max(maxLivePrepared, livePrepared);
        const scenario = opts?.scenario ?? "first-render";
        let attached = false;
        return {
          prepareMs: 0,
          measureAll: (widthPx: number) => {
            if (scenario === "re-layout") {
              if (!attached) {
                attached = true;
                attachedRelayout += 1;
                maxAttachedRelayout = Math.max(maxAttachedRelayout, attachedRelayout);
              }
            }
            return texts.map(() => widthPx);
          },
          teardown: () => {
            teardowns += 1;
            if (attached) {
              attached = false;
              attachedRelayout -= 1;
            }
            livePrepared -= 1;
          },
        };
      },
    });

    const strategies = {
      ...fakeMap,
      "dom-batched": probeStrategy("dom-batched"),
      canvas: probeStrategy("canvas"),
    };

    await runBulkSession(
      {
        paragraphCounts: [10, 100],
        scenarios: ["re-layout", "first-render"],
        strategies: ["dom-batched", "canvas"],
        warmup: 1,
        iterations: 2,
        allowTruncation: false,
        maxDurationMs: 30_000,
      },
      {},
      { ...deps, strategies },
    );

    // 2 strategies × 2 scenarios × 2 N = 8 cells; each estimated then timed via handoff.
    expect(prepares).toBe(8);
    expect(teardowns).toBe(8);
    expect(maxLivePrepared).toBe(1);
    expect(maxAttachedRelayout).toBe(1);
    expect(livePrepared).toBe(0);
    expect(attachedRelayout).toBe(0);

    prepares = 0;
    teardowns = 0;
    livePrepared = 0;
    maxLivePrepared = 0;
    attachedRelayout = 0;
    maxAttachedRelayout = 0;
    await estimateBulkSessionBudgets(
      {
        paragraphCounts: [10, 100],
        scenarios: ["re-layout", "first-render"],
        strategies: ["dom-batched", "canvas"],
        warmup: 1,
      },
      {},
      { ...deps, strategies },
    );
    expect(prepares).toBe(8);
    expect(teardowns).toBe(8);
    expect(maxLivePrepared).toBe(1);
    expect(maxAttachedRelayout).toBe(1);
    expect(livePrepared).toBe(0);
    expect(attachedRelayout).toBe(0);
  });

  it("classifyBulkStopReason prefers wall-cap over timed-budget", () => {
    expect(
      classifyBulkStopReason({
        wallElapsedMs: BULK_CELL_WALL_CAP_MS,
        totalTimedMs: BULK_NON_CONVERGENCE_MS + 1,
        truncated: true,
        plannedMaxDurationMs: BULK_NON_CONVERGENCE_MS,
        nSamples: 10,
        targetN: 500,
      }),
    ).toBe("wall-cap");
    expect(
      classifyBulkStopReason({
        wallElapsedMs: 40_000,
        totalTimedMs: BULK_NON_CONVERGENCE_MS + 1,
        truncated: true,
        plannedMaxDurationMs: BULK_NON_CONVERGENCE_MS,
        nSamples: 100,
        targetN: 500,
      }),
    ).toBe("timed-budget");
    expect(
      classifyBulkStopReason({
        wallElapsedMs: 10_000,
        totalTimedMs: 50,
        truncated: true,
        plannedMaxDurationMs: 100,
        nSamples: 2,
        targetN: 100,
      }),
    ).toBeUndefined();
  });

  it("classifyBulkStopReason: all planned samples with slight timed overshoot is converged (AXV-766)", () => {
    expect(
      classifyBulkStopReason({
        wallElapsedMs: 40_000,
        totalTimedMs: BULK_NON_CONVERGENCE_MS + 165,
        truncated: false,
        plannedMaxDurationMs: BULK_NON_CONVERGENCE_MS,
        nSamples: 67,
        targetN: 67,
      }),
    ).toBeUndefined();
  });

  it("classifyBulkStopReason: fewer samples than planned is timed-budget (AXV-766)", () => {
    expect(
      classifyBulkStopReason({
        wallElapsedMs: 40_000,
        totalTimedMs: BULK_NON_CONVERGENCE_MS + 1,
        truncated: true,
        plannedMaxDurationMs: BULK_NON_CONVERGENCE_MS,
        nSamples: 66,
        targetN: 67,
      }),
    ).toBe("timed-budget");
  });

  it("classifyBulkStopReason: wall-cap still wins when n is short (AXV-766)", () => {
    expect(
      classifyBulkStopReason({
        wallElapsedMs: BULK_CELL_WALL_CAP_MS,
        totalTimedMs: 0,
        truncated: true,
        plannedMaxDurationMs: BULK_NON_CONVERGENCE_MS,
        nSamples: 0,
        targetN: 67,
      }),
    ).toBe("wall-cap");
  });

  it("isBulkNonConvergenceBudget separates 30 s rule from short-budget refuse", () => {
    expect(
      isBulkNonConvergenceBudget({
        requestedN: 500,
        maxDurationMs: 30_000,
        sampleMs: 40_000,
        fitN: 0,
        expectedTimedMs: 20_000_000,
        status: "would_truncate",
        wouldTruncate: true,
        unknown: false,
        requiresAllowTruncation: true,
        warning: "x",
      }),
    ).toBe(true);
    expect(
      isBulkNonConvergenceBudget({
        requestedN: 500,
        maxDurationMs: 1,
        sampleMs: 50,
        fitN: 0,
        expectedTimedMs: 25_000,
        status: "would_truncate",
        wouldTruncate: true,
        unknown: false,
        requiresAllowTruncation: true,
        warning: "x",
      }),
    ).toBe(false);
    expect(
      isBulkNonConvergenceBudget({
        requestedN: 500,
        maxDurationMs: 30_000,
        sampleMs: null,
        fitN: null,
        expectedTimedMs: null,
        status: "unknown",
        wouldTruncate: false,
        unknown: true,
        requiresAllowTruncation: true,
        warning: "x",
      }),
    ).toBe(false);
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

function idleBulkStrategy(name: BulkStrategyName): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts: string[]) => ({
      prepareMs: 0,
      measureAll: () => texts.map(() => 1),
    }),
  };
}

function stubBulkStrategies(
  canvasMeasure: (texts: string[]) => number[],
): Record<BulkStrategyName, BulkStrategy> {
  return {
    canvas: {
      name: "canvas",
      prepareForTexts: async (texts: string[]) => ({
        prepareMs: 0,
        measureAll: () => canvasMeasure(texts),
        teardown: () => {},
      }),
    },
    "dom-batched": idleBulkStrategy("dom-batched"),
    "dom-thrashed": idleBulkStrategy("dom-thrashed"),
    pretext: idleBulkStrategy("pretext"),
  };
}

describe("runBulkCanary (AXV-760 / AXV-765 / AXV-767)", () => {
  it("bulkCanaryP50FloorMs uses target headroom above 20× timer precision", () => {
    expect(bulkCanaryP50FloorMs(1)).toBe(BULK_CANARY_TARGET_P50_MS);
    expect(bulkCanaryP50FloorMs(0.1)).toBe(BULK_CANARY_TARGET_P50_MS);
    expect(bulkCanaryP50FloorMs(5)).toBe(100);
  });

  it("bulkCanaryCalibrateUntilMs prefers 75 ms on the primed call", () => {
    expect(bulkCanaryCalibrateUntilMs(1)).toBe(BULK_CANARY_PREFERRED_P50_MS);
    expect(bulkCanaryCalibrateUntilMs(0.1)).toBe(BULK_CANARY_PREFERRED_P50_MS);
    expect(bulkCanaryCalibrateUntilMs(5)).toBe(100);
  });

  it("yields p50 at the preferred headroom under a 1 ms quantized timer", async () => {
    let t = 1_000;
    let measureCalls = 0;
    // 0.05 ms/op × batch 1000 = 50 ms (hard floor). Primed calibration prefers
    // 75 ms, so the batch doubles once more to 2000 (100 ms).
    const strategies = stubBulkStrategies((texts) => {
      measureCalls += 1;
      t += 0.05;
      return texts.map(() => 1);
    });

    const result = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: 1000,
        iterations: 20,
        warmup: 2,
        seed: 22,
        timerPrecisionMs: 1,
      },
      {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => Math.floor(t),
      },
    );

    expect(result.p50).toBeGreaterThanOrEqual(bulkCanaryCalibrateUntilMs(1));
    expect(result.cell).toBe(bulkCanaryCellKey(10, result.canaryBatchSize));
    expect(result.canaryBatchSize).toBe(2000);
    expect(result.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
    expect(result.primerP50).toBeGreaterThan(0);
    expect(measureCalls).toBeGreaterThan(1000);
  });

  it("grows canaryBatchSize until primed p50 meets preferred headroom", async () => {
    let t = 1_000;
    // 0.01 ms/op: batch 4000 → 40 ms (< 50 floor); batch 8000 → 80 ms (>= 75 preferred).
    const strategies = stubBulkStrategies((texts) => {
      t += 0.01;
      return texts.map(() => 1);
    });

    const result = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: 1000,
        iterations: 5,
        warmup: 1,
        timerPrecisionMs: 1,
      },
      {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => Math.floor(t),
      },
    );

    expect(result.p50).toBeGreaterThanOrEqual(bulkCanaryCalibrateUntilMs(1));
    expect(result.canaryBatchSize).toBeGreaterThan(1000);
    expect(result.canaryBatchSize).toBe(8000);
    expect(result.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
  });

  it("discards one primer call then reports the second measure (locked end path)", async () => {
    let t = 1_000;
    const iterations = 5;
    const batch = 4000;
    // 0.02 ms/op × 4000 = 80 ms. Primer walls get +25 ms so primerP50 > p50.
    let opsSinceStart = 0;
    let wallStarts = 0;
    let wallsAtBatch = 0;

    const end = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: batch,
        iterations,
        warmup: 1,
        timerPrecisionMs: 1,
        growBatchToFloor: false,
      },
      {
        strategies: {
          canvas: {
            name: "canvas",
            prepareForTexts: async (texts) => ({
              prepareMs: 0,
              measureAll: () => {
                opsSinceStart += 1;
                return texts.map(() => 1);
              },
              teardown: () => {},
            }),
          },
          "dom-batched": idleBulkStrategy("dom-batched"),
          "dom-thrashed": idleBulkStrategy("dom-thrashed"),
          pretext: idleBulkStrategy("pretext"),
        },
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => {
          wallStarts += 1;
          if (wallStarts % 2 === 1) {
            opsSinceStart = 0;
            return t;
          }
          const ops = opsSinceStart;
          opsSinceStart = 0;
          wallsAtBatch += 1;
          const steady = ops * 0.02;
          // warm=1, then primer iterations, then measured iterations.
          const primerPenalty = wallsAtBatch > 1 && wallsAtBatch <= 1 + iterations ? 25 : 0;
          t += steady + primerPenalty;
          return t;
        },
      },
    );

    expect(end.canaryBatchSize).toBe(batch);
    expect(end.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
    expect(end.nSamples).toBe(iterations);
    expect(end.samples).toHaveLength(iterations);
    expect(end.primerP50).toBeGreaterThan(end.p50);
    expect(end.p50).toBeGreaterThanOrEqual(bulkCanaryP50FloorMs(1));
  });

  it("calibrates growth on the primed call so a slow first call does not settle early", async () => {
    let t = 1_000;
    // Steady 0.0035 ms/op: batch 16000 → 56 ms (>= 50 floor, < 75 preferred);
    // batch 32000 → 112 ms. Primer walls add +40 ms (Safari-like first call),
    // which would wrongly settle at 16000 if calibration used the discarded primer.
    const iterations = 5;
    const warmup = 1;
    let opsSinceStart = 0;
    let wallStarts = 0;
    let wallsAtSize = 0;
    let sizeKey = -1;

    const result = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: 16000,
        iterations,
        warmup,
        timerPrecisionMs: 1,
        growBatchToFloor: true,
        maxCanaryBatchSize: 64_000,
      },
      {
        strategies: {
          canvas: {
            name: "canvas",
            prepareForTexts: async (texts) => ({
              prepareMs: 0,
              measureAll: () => {
                opsSinceStart += 1;
                return texts.map(() => 1);
              },
              teardown: () => {},
            }),
          },
          "dom-batched": idleBulkStrategy("dom-batched"),
          "dom-thrashed": idleBulkStrategy("dom-thrashed"),
          pretext: idleBulkStrategy("pretext"),
        },
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => {
          wallStarts += 1;
          if (wallStarts % 2 === 1) {
            opsSinceStart = 0;
            return t;
          }
          const ops = opsSinceStart;
          opsSinceStart = 0;
          if (ops !== sizeKey) {
            sizeKey = ops;
            wallsAtSize = 0;
          }
          wallsAtSize += 1;
          const steady = ops * 0.0035;
          const isPrimerWall =
            wallsAtSize > warmup && wallsAtSize <= warmup + iterations;
          t += steady + (isPrimerWall ? 40 : 0);
          return t;
        },
      },
    );

    expect(result.canaryBatchSize).toBe(32000);
    expect(result.p50).toBeGreaterThanOrEqual(BULK_CANARY_PREFERRED_P50_MS);
    expect(result.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
    expect(result.primerP50).toBeGreaterThan(result.p50);
  });

  it("accepts primed p50 above the hard floor but below preferred when at max batch", async () => {
    let t = 1_000;
    // 1 ms/op: batch 32 → 32 ms (< 50); batch 64 → 64 ms (>= 50 floor, < 75 preferred).
    // At the cap, accept rather than failing for missing preferred headroom.
    const strategies = stubBulkStrategies((texts) => {
      t += 1;
      return texts.map(() => 1);
    });

    const result = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: 32,
        iterations: 5,
        warmup: 1,
        timerPrecisionMs: 1,
        maxCanaryBatchSize: 64,
      },
      {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => Math.floor(t),
      },
    );

    expect(result.canaryBatchSize).toBe(64);
    expect(result.p50).toBeGreaterThanOrEqual(bulkCanaryP50FloorMs(1));
    expect(result.p50).toBeLessThan(BULK_CANARY_PREFERRED_P50_MS);
    expect(result.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
  });

  it("reuses the settled start batch for the end canary without growing", async () => {
    let t = 1_000;
    const strategies = stubBulkStrategies((texts) => {
      t += 0.01;
      return texts.map(() => 1);
    });
    const deps = {
      strategies,
      waitForFonts: async () => {},
      waitForIdle: async () => {},
      now: () => Math.floor(t),
    };

    const start = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: 1000,
        iterations: 5,
        warmup: 1,
        timerPrecisionMs: 1,
        growBatchToFloor: true,
      },
      deps,
    );
    expect(start.canaryBatchSize).toBe(8000);
    expect(start.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);

    const end = await runBulkCanary(
      {
        paragraphCount: 10,
        canaryBatchSize: start.canaryBatchSize,
        iterations: 5,
        warmup: 1,
        timerPrecisionMs: 1,
        growBatchToFloor: false,
      },
      deps,
    );

    expect(end.canaryBatchSize).toBe(start.canaryBatchSize);
    expect(end.cell).toBe(start.cell);
    expect(end.p50).toBeGreaterThan(0);
    expect(end.primerCalls).toBe(BULK_CANARY_PRIMER_CALLS);
    expect(end.primerP50).toBeGreaterThan(0);
  });

  it("fails clearly when max batch still cannot reach the resolution floor", async () => {
    let t = 1_000;
    // Even batch 64 × 0.05 ms = 3.2 ms stays under the 50 ms floor.
    const strategies = stubBulkStrategies((texts) => {
      t += 0.05;
      return texts.map(() => 1);
    });

    await expect(
      runBulkCanary(
        {
          paragraphCount: 10,
          canaryBatchSize: 16,
          iterations: 3,
          warmup: 1,
          timerPrecisionMs: 1,
          maxCanaryBatchSize: 64,
        },
        {
          strategies,
          waitForFonts: async () => {},
          waitForIdle: async () => {},
          now: () => Math.floor(t),
        },
      ),
    ).rejects.toThrow(/below floor/);
  });
});

describe("coarse-timer bulk budget estimate (AXV-760)", () => {
  function fastStrategy(name: BulkStrategyName = "canvas"): BulkStrategy {
    return {
      name,
      prepareForTexts: async (texts) => ({
        prepareMs: 0.01,
        measureAll: () => texts.map(() => 1),
        teardown: () => {},
      }),
    };
  }

  it("N=10 and N=100 with allowTruncation false survive a 1 ms floor timer", async () => {
    for (const n of [10, 100]) {
      let t = 1_000;
      // Each measure advances 0.05 ms of "real" work; floor(now) stays flat until a burst.
      const strategies = {
        canvas: {
          name: "canvas" as const,
          prepareForTexts: async (texts: string[]) => ({
            prepareMs: 0.01,
            measureAll: () => {
              t += 0.05;
              return texts.map(() => 1);
            },
            teardown: () => {},
          }),
        },
        "dom-batched": fastStrategy("dom-batched"),
        "dom-thrashed": fastStrategy("dom-thrashed"),
        pretext: fastStrategy("pretext"),
      } as Record<BulkStrategyName, BulkStrategy>;

      const coarseDeps = {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => Math.floor(t),
      };

      const assessments = await estimateBulkSessionBudgets(
        {
          paragraphCounts: [n],
          scenarios: ["first-render"],
          strategies: ["canvas"],
          warmup: 5,
          allowTruncation: false,
        },
        {},
        coarseDeps,
      );
      expect(assessments).toHaveLength(1);
      expect(assessments[0]!.unknown).toBe(false);
      expect(assessments[0]!.sampleMs).toBeGreaterThan(0);

      t = 1_000;
      const cells = await runBulkSession(
        {
          paragraphCounts: [n],
          scenarios: ["first-render"],
          strategies: ["canvas"],
          warmup: 5,
          iterations: 5,
          maxDurationMs: 5_000,
          allowTruncation: false,
        },
        {},
        coarseDeps,
      );
      expect(cells).toHaveLength(1);
      expect(cells[0]!.error).toBeNull();
      expect(cells[0]!.nSamples).toBeGreaterThan(0);
    }
  });

  it("re-layout coarse-timer burst restores 600px before each next 480 pass", async () => {
    let t = 1_000;
    const widths: number[] = [];
    let attached = 0;
    const strategies = {
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => ({
          prepareMs: 0.01,
          measureAll: (widthPx: number) => {
            widths.push(widthPx);
            // Real re-layout cost only when narrowing from an established 600.
            // Skipping restore between burst passes makes later 480 calls cheap
            // and would under-amortize if the burst timed measure-only without after.
            if (attached === 600 && widthPx === 480) t += 0.05;
            else if (widthPx === 600) t += 0.01;
            else t += 0.001;
            attached = widthPx;
            return texts.map(() => widthPx);
          },
          teardown: () => {
            attached = 0;
          },
        }),
      },
      "dom-batched": fastStrategy("dom-batched"),
      "dom-thrashed": fastStrategy("dom-thrashed"),
      pretext: fastStrategy("pretext"),
    } as Record<BulkStrategyName, BulkStrategy>;

    const assessments = await estimateBulkSessionBudgets(
      {
        paragraphCounts: [10],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 2,
        allowTruncation: false,
      },
      {},
      {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        now: () => Math.floor(t),
      },
    );
    expect(assessments[0]!.unknown).toBe(false);
    expect(assessments[0]!.sampleMs).toBeGreaterThan(0);

    // Drop the initial establish (600). Remaining traffic is estimate passes:
    // each timed 480 must be followed by a restore 600 (including the last).
    const afterEstablish = widths.slice(1);
    expect(afterEstablish.length).toBeGreaterThan(2);
    for (let i = 0; i < afterEstablish.length; i++) {
      if (afterEstablish[i] === 480) {
        expect(afterEstablish[i + 1]).toBe(600);
      }
    }
    const timed480 = afterEstablish.filter((w) => w === 480).length;
    const restore600 = afterEstablish.filter((w) => w === 600).length;
    expect(restore600).toBeGreaterThanOrEqual(timed480);
  });

  it("without CLI sampleCostMsByKey, allowTruncation false still handoffs re-layout prepare", async () => {
    // Mirrors the Mac runner after the fix: estimate may run separately, but
    // runBulk must not receive those costs, so per-cell preflight + handoff run.
    let prepares = 0;
    let establish600 = 0;
    const strategies = {
      canvas: {
        name: "canvas" as const,
        prepareForTexts: async (texts: string[]) => {
          prepares += 1;
          let width = 0;
          return {
            prepareMs: 1,
            measureAll: (widthPx: number) => {
              if (width === 0 && widthPx === 600) establish600 += 1;
              width = widthPx;
              return texts.map(() => widthPx);
            },
            teardown: () => {
              width = 0;
            },
          };
        },
      },
      "dom-batched": fastStrategy("dom-batched"),
      "dom-thrashed": fastStrategy("dom-thrashed"),
      pretext: fastStrategy("pretext"),
    } as Record<BulkStrategyName, BulkStrategy>;

    const cells = await runBulkSession(
      {
        paragraphCounts: [4],
        scenarios: ["re-layout"],
        strategies: ["canvas"],
        warmup: 1,
        iterations: 3,
        maxDurationMs: 5_000,
        allowTruncation: false,
        // No sampleCostMsByKey: per-cell preflight must measure and hand off.
      },
      {},
      {
        strategies,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
      },
    );
    expect(cells).toHaveLength(1);
    expect(cells[0]!.error).toBeNull();
    // One prepare for the cell (handoff reuses it for timed pass).
    expect(prepares).toBe(1);
    // One establish at 600 for the cell (not a second establish on the timed pass).
    expect(establish600).toBe(1);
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
