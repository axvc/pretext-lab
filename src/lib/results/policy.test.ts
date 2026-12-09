import { describe, expect, it } from "vitest";
import {
  BELOW_RESOLUTION_FACTOR,
  belowResolutionThresholdMs,
  canaryDriftPct,
  policySummary,
  reportable,
} from "./policy";

describe("reportable", () => {
  const n = (value: number) => ({ n: value });
  it("gates p95 and p99 on n", () => {
    expect(reportable(n(30), false)).toEqual({ p50: true, p95: false, p99: false });
    expect(reportable(n(100), false)).toEqual({ p50: true, p95: true, p99: false });
    expect(reportable(n(500), false)).toEqual({ p50: true, p95: true, p99: true });
  });
  it("publishes p50 only for a truncated cell, and nothing for a failed cell", () => {
    expect(reportable(n(1000), true)).toEqual({ p50: true, p95: false, p99: false });
    expect(reportable(null, false)).toEqual({ p50: false, p95: false, p99: false });
  });
});

describe("policySummary", () => {
  const full = {
    p50: 1,
    p95: 2,
    p99: 3,
    mean: 1,
    stdDev: 0.1,
    min: 0.5,
    max: 3,
    n: 1000,
  };

  it("keeps p95 at n=100 and drops p99 until n=500", () => {
    expect(policySummary({ ...full, n: 99 }, false)).not.toHaveProperty("p95");
    expect(policySummary({ ...full, n: 99 }, false)).not.toHaveProperty("p99");
    expect(policySummary({ ...full, n: 100 }, false)).toMatchObject({ p95: 2 });
    expect(policySummary({ ...full, n: 100 }, false)).not.toHaveProperty("p99");
    expect(policySummary({ ...full, n: 499 }, false)).toMatchObject({ p95: 2 });
    expect(policySummary({ ...full, n: 499 }, false)).not.toHaveProperty("p99");
    expect(policySummary({ ...full, n: 500 }, false)).toMatchObject({ p95: 2, p99: 3 });
  });

  it("keeps only p50 for truncated cells even at large n", () => {
    const out = policySummary({ ...full, n: 1000 }, true);
    expect(out.p50).toBe(1);
    expect(out).not.toHaveProperty("p95");
    expect(out).not.toHaveProperty("p99");
  });
});

describe("canaryDriftPct", () => {
  it("is symmetric in direction", () => {
    expect(canaryDriftPct({ startP50: 1, endP50: 1.1 })).toBeCloseTo(10);
    expect(canaryDriftPct({ startP50: 1, endP50: 0.9 })).toBeCloseTo(10);
  });
});

describe("belowResolutionThresholdMs", () => {
  it("is BELOW_RESOLUTION_FACTOR times timer precision", () => {
    expect(BELOW_RESOLUTION_FACTOR).toBe(20);
    expect(belowResolutionThresholdMs(1)).toBe(20);
    expect(belowResolutionThresholdMs(0.1)).toBeCloseTo(2);
  });
});
