import { describe, expect, it } from "vitest";
import {
  findCrossings,
  formatCrossingN,
  notesForCrossingResult,
  roundCrossingN,
} from "./breakeven";

describe("findCrossings", () => {
  it("reports pretext lower everywhere when no sign change", () => {
    const result = findCrossings(
      [
        { n: 10, value: 10 },
        { n: 100, value: 5 },
        { n: 1000, value: 2 },
      ],
      [
        { n: 10, value: 20 },
        { n: 100, value: 15 },
        { n: 1000, value: 10 },
      ],
    );
    expect(result).toEqual({ kind: "pretext-lower-everywhere" });
  });

  it("reports pretext higher everywhere when no sign change", () => {
    const result = findCrossings(
      [
        { n: 10, value: 50 },
        { n: 100, value: 40 },
      ],
      [
        { n: 10, value: 10 },
        { n: 100, value: 20 },
      ],
    );
    expect(result).toEqual({ kind: "pretext-higher-everywhere" });
  });

  it("finds one crossing with log-linear N", () => {
    const result = findCrossings(
      [
        { n: 100, value: 120 },
        { n: 1000, value: 54 },
      ],
      [
        { n: 100, value: 100 },
        { n: 1000, value: 67 },
      ],
    );
    expect(result.kind).toBe("crossings");
    if (result.kind !== "crossings") return;
    expect(result.crossings).toHaveLength(1);
    const crossing = result.crossings[0]!;
    expect(crossing.direction).toBe("pretext-below");
    expect(crossing.n).toBeGreaterThan(100);
    expect(crossing.n).toBeLessThan(1000);
  });

  it("finds two crossings", () => {
    const result = findCrossings(
      [
        { n: 10, value: 600 },
        { n: 100, value: 40 },
        { n: 1000, value: 80 },
      ],
      [
        { n: 10, value: 100 },
        { n: 100, value: 50 },
        { n: 1000, value: 60 },
      ],
    );
    expect(result.kind).toBe("crossings");
    if (result.kind !== "crossings") return;
    expect(result.crossings).toHaveLength(2);
    expect(result.crossings[0]!.direction).toBe("pretext-below");
    expect(result.crossings[1]!.direction).toBe("pretext-above");
  });

  it("skips a segment that touches a gap and reports undefined when no comparable segment remains", () => {
    const withGap = findCrossings(
      [
        { n: 10, value: null },
        { n: 100, value: 40 },
      ],
      [
        { n: 10, value: 20 },
        { n: 100, value: 50 },
      ],
    );
    expect(withGap).toEqual({ kind: "undefined", reason: "gap" });

    const onlyGaps = findCrossings(
      [
        { n: 10, value: null },
        { n: 100, value: null },
      ],
      [
        { n: 10, value: 1 },
        { n: 100, value: 2 },
      ],
    );
    expect(onlyGaps).toEqual({ kind: "undefined", reason: "gap" });
  });

  it("does not invent a crossing across a gap between opposite signs", () => {
    const result = findCrossings(
      [
        { n: 10, value: 100 },
        { n: 100, value: null },
        { n: 1000, value: 10 },
      ],
      [
        { n: 10, value: 50 },
        { n: 100, value: 40 },
        { n: 1000, value: 20 },
      ],
    );
    // Gap in the middle: no adjacent comparable segment with a sign change.
    expect(result.kind).not.toBe("crossings");
  });
});

describe("formatCrossingN", () => {
  it("uses a tilde and coarse precision for chart labels", () => {
    expect(roundCrossingN(287.4)).toBe("290");
    expect(formatCrossingN(287.4)).toBe("~290");
    expect(formatCrossingN(7521)).toBe("~7500");
    expect(formatCrossingN(28.2)).toBe("~28");
  });
});

describe("notesForCrossingResult", () => {
  it("captions pretext-above crossings without requiring a chart marker", () => {
    const notes = notesForCrossingResult("Firefox", "canvas", {
      kind: "crossings",
      crossings: [{ n: 450.2, direction: "pretext-above" }],
    });
    expect(notes).toEqual([
      "Firefox: pretext crosses above canvas around 450 (log-linear between measured N).",
    ]);
    expect(notes[0]).not.toMatch(/~/);
  });

  it("captions both directions when a series crosses twice", () => {
    const notes = notesForCrossingResult("Firefox", "canvas", {
      kind: "crossings",
      crossings: [
        { n: 28.2, direction: "pretext-below" },
        { n: 450.2, direction: "pretext-above" },
      ],
    });
    expect(notes).toEqual([
      "Firefox: pretext crosses below canvas around 28 (log-linear between measured N).",
      "Firefox: pretext crosses above canvas around 450 (log-linear between measured N).",
    ]);
  });

  it("uses a single hedge word in captions", () => {
    const notes = notesForCrossingResult("Firefox", "dom-batched", {
      kind: "crossings",
      crossings: [{ n: 287.4, direction: "pretext-below" }],
    });
    expect(notes[0]).toBe(
      "Firefox: pretext crosses below dom-batched around 290 (log-linear between measured N).",
    );
  });
});

describe("equality without a sign change", () => {
  it("treats pretext at or below everywhere when series meet but do not cross", () => {
    const result = findCrossings(
      [
        { n: 10, value: 100 },
        { n: 100, value: 60 },
        { n: 1000, value: 34 },
        { n: 5000, value: 16.4 },
      ],
      [
        { n: 10, value: 200 },
        { n: 100, value: 60 },
        { n: 1000, value: 34 },
        { n: 5000, value: 29.8 },
      ],
    );
    expect(result).toEqual({ kind: "pretext-lower-everywhere" });
  });
});
