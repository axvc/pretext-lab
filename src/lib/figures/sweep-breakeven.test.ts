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
