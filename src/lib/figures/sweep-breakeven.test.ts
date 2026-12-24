import { describe, expect, it } from "vitest";
import {
  checkpointMediansFromCell,
  findSweepBreakEven,
  notesForSweepBreakEven,
  roundSweepBreakEvenK,
} from "./sweep-breakeven";

describe("findSweepBreakEven", () => {
  it("reports pretext ahead at K=0", () => {
    const result = findSweepBreakEven(
      [
        { k: 0, value: 10 },
        { k: 5, value: 20 },
        { k: 60, value: 80 },
      ],
      [
        { k: 0, value: 50 },
        { k: 5, value: 70 },
        { k: 60, value: 200 },
      ],
    );
    expect(result).toEqual({ kind: "pretext-ahead-at-zero", k: 0 });
  });

  it("interpolates a crossing between checkpoints", () => {
    // At K=5 pretext is slower (100 > 80); at K=20 pretext is faster (120 < 160).
    const result = findSweepBreakEven(
      [
        { k: 0, value: 80 },
        { k: 5, value: 100 },
        { k: 20, value: 120 },
      ],
      [
        { k: 0, value: 40 },
        { k: 5, value: 80 },
        { k: 20, value: 160 },
      ],
    );
    expect(result.kind).toBe("crossing");
    if (result.kind !== "crossing") return;
    expect(result.direction).toBe("pretext-below");
    // d5=20, d20=-40 → t=20/60=1/3 → k=5+(20-5)/3=10
    expect(result.k).toBeCloseTo(10, 5);
  });

  it("reports no crossing when Pretext stays above through K_max", () => {
    const result = findSweepBreakEven(
      [
        { k: 0, value: 100 },
        { k: 60, value: 400 },
      ],
      [
        { k: 0, value: 20 },
        { k: 60, value: 100 },
      ],
    );
    expect(result).toEqual({
      kind: "no-crossing",
      reason: "pretext-higher-through-kmax",
      kMax: 60,
      sharedKs: [0, 60],
    });
  });

  it("returns gap when comparable series are missing", () => {
    const result = findSweepBreakEven(
      [
        { k: 0, value: null },
        { k: 60, value: null },
      ],
      [
        { k: 0, value: 10 },
        { k: 60, value: 20 },
      ],
    );
    expect(result.kind).toBe("no-crossing");
    if (result.kind !== "no-crossing") return;
    expect(result.reason).toBe("gap");
  });

  it("does not interpolate across a null gap between non-adjacent K values", () => {
    // +20 at K=0, missing at K=5, -40 at K=20 must not invent a crossing.
    const result = findSweepBreakEven(
      [
        { k: 0, value: 60 },
        { k: 5, value: null },
        { k: 20, value: 80 },
      ],
      [
        { k: 0, value: 40 },
        { k: 5, value: 70 },
        { k: 20, value: 120 },
      ],
    );
    expect(result.kind).toBe("no-crossing");
    if (result.kind !== "no-crossing") return;
    expect(result.reason).toBe("gap");
  });

  it("treats an exact zero delta as a crossing at that checkpoint K", () => {
    // d = +20, 0, -40 → crossing at K=5, not gap.
    const result = findSweepBreakEven(
      [
        { k: 0, value: 60 },
        { k: 5, value: 80 },
        { k: 20, value: 120 },
      ],
      [
        { k: 0, value: 40 },
        { k: 5, value: 80 },
        { k: 20, value: 160 },
      ],
    );
    expect(result).toEqual({
      kind: "crossing",
      k: 5,
      direction: "pretext-below",
    });
  });

  it("derives the reported K range from comparable checkpoints when the tail is missing", () => {
    const result = findSweepBreakEven(
      [
        { k: 0, value: 100 },
        { k: 60, value: null },
      ],
      [
        { k: 0, value: 20 },
        { k: 60, value: 100 },
      ],
    );
    expect(result).toEqual({
      kind: "no-crossing",
      reason: "pretext-higher-through-kmax",
      kMax: 0,
      sharedKs: [0],
    });
    expect(notesForSweepBreakEven("chrome", result)[0]).toMatch(/\(K=0\)/);
    expect(notesForSweepBreakEven("chrome", result)[0]).not.toMatch(/K=0\.\.60/);
  });
});

describe("roundSweepBreakEvenK", () => {
  it("keeps one decimal under 10", () => {
    expect(roundSweepBreakEvenK(3.333)).toBe("3.3");
    expect(roundSweepBreakEvenK(10.4)).toBe("10");
  });
});

describe("notesForSweepBreakEven", () => {
  it("describes ahead-at-zero and crossings", () => {
    expect(notesForSweepBreakEven("chrome", { kind: "pretext-ahead-at-zero", k: 0 })[0]).toMatch(
      /already at or below Canvas at K=0/,
    );
    expect(
      notesForSweepBreakEven("firefox", {
        kind: "crossing",
        k: 3.25,
        direction: "pretext-below",
      })[0],
    ).toMatch(/around K=3\.3/);
  });
});

describe("checkpointMediansFromCell", () => {
  it("maps p50 values and nulls gaps", () => {
    expect(
      checkpointMediansFromCell({
        checkpoints: [
          { k: 0, summary: { p50: 12 } },
          { k: 5, summary: null },
          { k: 60, summary: { p50: 0 } },
        ],
      }),
    ).toEqual([
      { k: 0, value: 12 },
      { k: 5, value: null },
      { k: 60, value: null },
    ]);
  });
});
