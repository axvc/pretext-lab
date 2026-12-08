import { describe, expect, it } from "vitest";
import {
  assessCellBudget,
  assessPlanBudgets,
  estimateSampleMsFromWarmup,
  median,
  parseSampleCostMs,
} from "./budget";

describe("median", () => {
  it("returns the middle value for odd length", () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it("averages the two middle values for even length", () => {
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it("throws on empty input", () => {
    expect(() => median([])).toThrow(/empty/);
  });
});

describe("estimateSampleMsFromWarmup", () => {
  it("multiplies median op time by batchSize", () => {
    // ops at 0.27 ms → sample of 1000 ops ≈ 270 ms
    expect(estimateSampleMsFromWarmup([0.25, 0.27, 0.29], 1000)).toBeCloseTo(270, 5);
  });

  it("rejects empty warmup or invalid batchSize", () => {
    expect(() => estimateSampleMsFromWarmup([], 1000)).toThrow(/no warmup/);
    expect(() => estimateSampleMsFromWarmup([0.1], 0)).toThrow(/batchSize/);
  });
});

describe("assessCellBudget", () => {
  it("fits when requested n × sampleMs is within the budget", () => {
    const a = assessCellBudget({
      key: "canvas-5000",
      requestedN: 50,
      maxDurationMs: 5000,
      sampleMs: 40,
    });
    expect(a.wouldTruncate).toBe(false);
    expect(a.fitN).toBe(125);
    expect(a.warning).toBeNull();
  });

  it("flags truncation when DOM-5000 samples cannot fit a 5 s budget", () => {
    // Post-Inter smoke: ~270 ms/sample → 50 samples need ~13.5 s
    const a = assessCellBudget({
      key: "dom-5000",
      requestedN: 50,
      maxDurationMs: 5000,
      sampleMs: 270,
    });
    expect(a.wouldTruncate).toBe(true);
    expect(a.fitN).toBe(18);
    expect(a.expectedTimedMs).toBe(13500);
    expect(a.warning).toMatch(/dom-5000/);
    expect(a.warning).toMatch(/fits only n=18/);
  });

  it("uses injected timings without depending on real clocks", () => {
    const sampleMs = estimateSampleMsFromWarmup([0.3, 0.32, 0.31], 1000);
    const a = assessCellBudget({
      requestedN: 1000,
      maxDurationMs: 5000,
      sampleMs,
    });
    expect(a.sampleMs).toBeCloseTo(310, 5);
    expect(a.fitN).toBe(16);
    expect(a.wouldTruncate).toBe(true);
  });

  it("treats zero sample cost as always fitting", () => {
    const a = assessCellBudget({ requestedN: 1000, maxDurationMs: 1, sampleMs: 0 });
    expect(a.wouldTruncate).toBe(false);
    expect(a.fitN).toBe(1000);
  });
});

describe("parseSampleCostMs", () => {
  it("parses key=ms pairs", () => {
    const map = parseSampleCostMs("dom-5000=270, canvas-5000=40");
    expect(map.get("dom-5000")).toBe(270);
    expect(map.get("canvas-5000")).toBe(40);
  });

  it("returns an empty map for undefined or blank", () => {
    expect(parseSampleCostMs(undefined).size).toBe(0);
    expect(parseSampleCostMs("  ").size).toBe(0);
  });

  it("rejects malformed entries", () => {
    expect(() => parseSampleCostMs("dom-5000")).toThrow(/key=ms/);
    expect(() => parseSampleCostMs("dom-5000=-1")).toThrow(/non-negative/);
  });
});

describe("assessPlanBudgets", () => {
  it("reports every cell that cannot fit", () => {
    const results = assessPlanBudgets(
      [
        { key: "dom-5000", sampleMs: 270 },
        { key: "canvas-5000", sampleMs: 40 },
      ],
      50,
      5000,
    );
    expect(results.filter((r) => r.wouldTruncate).map((r) => r.key)).toEqual(["dom-5000"]);
  });
});
