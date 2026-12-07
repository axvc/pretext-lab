import { describe, expect, it } from "vitest";
import { canaryDriftPct, reportable } from "./policy";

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

describe("canaryDriftPct", () => {
  it("is symmetric in direction", () => {
    expect(canaryDriftPct({ startP50: 1, endP50: 1.1 })).toBeCloseTo(10);
    expect(canaryDriftPct({ startP50: 1, endP50: 0.9 })).toBeCloseTo(10);
  });
});
