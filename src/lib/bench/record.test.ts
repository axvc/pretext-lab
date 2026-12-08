import { describe, expect, it } from "vitest";
import { buildPageRunRecord, fixtureId } from "./record";
import { BENCH_FONT } from "./font";
import { BENCH_DEFAULTS } from "./run-bench";
import type { CellResult } from "./session";

const env = {
  userAgent: "test",
  browserName: "Chrome",
  timerPrecisionMs: 0.1,
  crossOriginIsolated: false,
  devicePixelRatio: 1,
  hardwareConcurrency: 8,
};

const cell: CellResult = {
  key: "dom-10", strategy: "dom", length: 10, setupMs: 0, batchSize: 1000,
  samples: [0.01, 0.02], nSamples: 2, truncated: true,
  // Truncated: storage keeps p50 only (policy applied again in buildPageRunRecord).
  summary: { p50: 0.015, mean: 0.015, stdDev: 0.005, min: 0.01, max: 0.02, n: 2 },
  error: null,
};

describe("buildPageRunRecord", () => {
  it("fills resolved defaults and keeps samples, nSamples and truncated", () => {
    const record = buildPageRunRecord({
      experiment: "01-single-measurement",
      startedAt: new Date("2026-12-07T00:00:00Z"),
      finishedAt: new Date("2026-12-07T00:01:00Z"),
      env,
      config: { lengths: [10], strategies: ["dom"], containerWidthPx: 600, warmup: 500, iterations: 1000 },
      cells: [cell],
    });
    expect(record.schemaVersion).toBe(1);
    expect(record.label).toBeNull();
    expect(record.startedAt).toBe("2026-12-07T00:00:00.000Z");
    expect(record.config.font).toBe(BENCH_FONT);
    expect(record.config.batchSize).toBe(BENCH_DEFAULTS.batchSize);
    expect(record.config.maxDurationMs).toBe(BENCH_DEFAULTS.maxDurationMs);
    expect(record.config.strategyOrder).toEqual(["dom"]);
    expect(record.fixtures).toHaveLength(1);
    expect(record.fixtures[0]?.id).toBe(fixtureId(10));
    expect(record.fixtures[0]?.hash).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(record.cells[0]).toMatchObject({
      key: "dom-10", scenario: "single", nSamples: 2, truncated: true,
      input: { fixtureId: "lorem-single@10" }, error: null,
    });
    expect(record.cells[0]?.samples).toEqual([0.01, 0.02]);
  });

  it("is JSON-serialisable", () => {
    const record = buildPageRunRecord({
      experiment: "x", startedAt: new Date(), finishedAt: new Date(), env,
      config: { lengths: [10], strategies: ["dom"], containerWidthPx: 600, warmup: 1, iterations: 1 },
      cells: [cell],
    });
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });
});
