import { describe, expect, it } from "vitest";
import {
  STREAM_CELL_WALL_CAP_MS,
  STREAM_FRAME_BUDGET_MS,
  countFrameBudgetExceedances,
  cumulativeStreamCost,
  resolveStreamDurationBudget,
  streamTokenIndexes,
} from "./stream-sampling";

describe("STREAM_FRAME_BUDGET_MS", () => {
  it("is the 60 Hz frame budget (~16.67 ms)", () => {
    expect(STREAM_FRAME_BUDGET_MS).toBeCloseTo(16.666666, 5);
    expect(STREAM_FRAME_BUDGET_MS).toBe(1000 / 60);
  });
});

describe("cumulativeStreamCost", () => {
  it("sums per-token walls", () => {
    expect(cumulativeStreamCost([])).toBe(0);
    expect(cumulativeStreamCost([1, 2, 3.5])).toBe(6.5);
  });
});

describe("countFrameBudgetExceedances", () => {
  it("counts only samples strictly above the frame budget", () => {
    expect(countFrameBudgetExceedances([STREAM_FRAME_BUDGET_MS])).toBe(0);
    expect(countFrameBudgetExceedances([STREAM_FRAME_BUDGET_MS + 0.001])).toBe(1);
    expect(countFrameBudgetExceedances([1, 2, 3, 20, 30])).toBe(2);
    expect(countFrameBudgetExceedances([1, 2, 3, 20, 30])).toBe(
      [1, 2, 3, 20, 30].filter((t) => t > STREAM_FRAME_BUDGET_MS).length,
    );
  });

  it("accepts a custom budget threshold", () => {
    expect(countFrameBudgetExceedances([8, 9, 10], 9)).toBe(1);
  });

  it("pairs with cumulativeStreamCost for a full stream summary", () => {
    const timings = [1, 2, 3, 20, 30];
    expect(cumulativeStreamCost(timings)).toBe(56);
    expect(countFrameBudgetExceedances(timings)).toBe(2);
  });
});

describe("streamTokenIndexes", () => {
  it("returns 0-based indexes matching sample positions", () => {
    expect(streamTokenIndexes(0)).toEqual([]);
    expect(streamTokenIndexes(3)).toEqual([0, 1, 2]);
  });

  it("rejects invalid n", () => {
    expect(() => streamTokenIndexes(-1)).toThrow(/nSamples/);
    expect(() => streamTokenIndexes(1.5)).toThrow(/nSamples/);
  });
});

describe("resolveStreamDurationBudget", () => {
  it("raises from estimated token cost and clamps to the wall cap", () => {
    const budget = resolveStreamDurationBudget({
      tokenCount: 100,
      estimatedTokenMs: 2,
    });
    expect(budget).toBeGreaterThanOrEqual(5_000);
    expect(budget).toBeLessThanOrEqual(STREAM_CELL_WALL_CAP_MS);
  });

  it("honors a lowering override and never exceeds the wall cap", () => {
    expect(
      resolveStreamDurationBudget({
        tokenCount: 100,
        estimatedTokenMs: 2,
        overrideMs: 3_000,
      }),
    ).toBe(3_000);
    expect(
      resolveStreamDurationBudget({
        tokenCount: 10_000,
        estimatedTokenMs: 20,
        overrideMs: 120_000,
      }),
    ).toBe(STREAM_CELL_WALL_CAP_MS);
  });

  it("rejects a non-positive override", () => {
    expect(() =>
      resolveStreamDurationBudget({
        tokenCount: 10,
        estimatedTokenMs: null,
        overrideMs: 0,
      }),
    ).toThrow(/overrideMs/);
  });
});
