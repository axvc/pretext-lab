import { describe, expect, it } from "vitest";
import type { BulkPreparedMeasurer, BulkStrategy } from "./bulk-types";
import { BULK_SCENARIOS, BULK_STRATEGY_NAMES } from "./bulk-types";

function fakeBulkStrategy(name: BulkStrategy["name"]): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts) => {
      const prepareMs = 1.5;
      const measurer: BulkPreparedMeasurer = {
        prepareMs,
        measureAll: (widthPx) => texts.map((_, i) => widthPx + i),
      };
      return measurer;
    },
  };
}

describe("BulkStrategy interface", () => {
  it("lists the four series", () => {
    expect(BULK_STRATEGY_NAMES).toEqual([
      "dom-batched",
      "dom-thrashed",
      "canvas",
      "pretext",
    ]);
  });

  it("lists both scenarios", () => {
    expect(BULK_SCENARIOS).toEqual(["first-render", "re-layout"]);
  });

  it("prepareForTexts returns prepareMs and measureAll heights", async () => {
    for (const name of BULK_STRATEGY_NAMES) {
      const strategy = fakeBulkStrategy(name);
      expect(strategy.name).toBe(name);
      const prepared = await strategy.prepareForTexts(["a", "b", "c"]);
      expect(prepared.prepareMs).toBe(1.5);
      expect(prepared.measureAll(600)).toEqual([600, 601, 602]);
      expect(prepared.measureAll(480)).toHaveLength(3);
    }
  });
});
