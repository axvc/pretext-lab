import { describe, expect, it } from "vitest";
import {
  assessCellBudget,
  assessPlanBudgets,
  budgetRequiresAllowTruncation,
  estimateSampleMsFromBatchWalls,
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

describe("estimateSampleMsFromBatchWalls", () => {
  it("returns the median full-batch wall time", () => {
    expect(estimateSampleMsFromBatchWalls([250, 270, 290])).toBe(270);
  });

  it("rejects empty input", () => {
    expect(() => estimateSampleMsFromBatchWalls([])).toThrow(/no batch/);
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
    expect(a.status).toBe("ok");
    expect(a.wouldTruncate).toBe(false);
    expect(a.requiresAllowTruncation).toBe(false);
    expect(a.fitN).toBe(125);
    expect(a.warning).toBeNull();
  });

  it("flags truncation when DOM-5000 samples cannot fit a 5 s budget", () => {
    const a = assessCellBudget({
      key: "dom-5000",
      requestedN: 50,
      maxDurationMs: 5000,
      sampleMs: 270,
    });
    expect(a.status).toBe("would_truncate");
    expect(a.wouldTruncate).toBe(true);
    expect(a.requiresAllowTruncation).toBe(true);
    expect(a.fitN).toBe(18);
    expect(a.expectedTimedMs).toBe(13500);
    expect(a.warning).toMatch(/dom-5000/);
    expect(a.warning).toMatch(/fits only n=18/);
  });

  it("uses injected batch walls without depending on real clocks", () => {
    const sampleMs = estimateSampleMsFromBatchWalls([300, 310, 320]);
    const a = assessCellBudget({
      requestedN: 1000,
      maxDurationMs: 5000,
      sampleMs,
    });
    expect(a.sampleMs).toBe(310);
    expect(a.fitN).toBe(16);
    expect(a.wouldTruncate).toBe(true);
  });

  it("treats sampleMs<=0, null, or non-finite as cannot verify", () => {
    for (const sampleMs of [0, -1, null, Number.NaN] as const) {
      const a = assessCellBudget({
        key: "dom-5000",
        requestedN: 50,
        maxDurationMs: 5000,
        sampleMs,
      });
      expect(a.status).toBe("unknown");
      expect(a.unknown).toBe(true);
      expect(a.requiresAllowTruncation).toBe(true);
      expect(a.fitN).toBeNull();
      expect(a.warning).toMatch(/cannot verify/);
    }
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
    expect(budgetRequiresAllowTruncation(results)).toBe(true);
  });
});
