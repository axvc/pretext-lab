import { describe, expect, it } from "vitest";
import {
  EXP02_CACHE_STUDY_N,
  compareColdWarmAtN,
  pretextVsDomBatchedGap,
} from "./exp02-cache-compare";
import type { Exp02RunLike } from "./exp02-measured";

function run(input: {
  browser: string;
  cacheState: "cold" | "warm";
  prepareMs: number;
  layoutP50: number;
  strategy?: string;
  scenario?: string;
  n?: number;
}): Exp02RunLike {
  const n = input.n ?? EXP02_CACHE_STUDY_N;
  const strategy = input.strategy ?? "pretext";
  const scenario = input.scenario ?? "first-render";
  return {
    status: "accepted",
    host: { browser: { name: input.browser } },
    page: {
      config: { cacheState: input.cacheState },
      cells: [
        {
          strategy,
          scenario,
          input: { paragraphCount: n },
          nSamples: 100,
          truncated: false,
          prepareMs: input.prepareMs,
          summary: { p50: input.layoutP50, n: 100 },
        },
      ],
    },
  } as Exp02RunLike;
}

describe("compareColdWarmAtN", () => {
  it("reports warm/cold ratios at N=1000 for matching cells", () => {
    const cold = [
      run({ browser: "Chrome", cacheState: "cold", prepareMs: 20, layoutP50: 5 }),
      run({
        browser: "Chrome",
        cacheState: "cold",
        prepareMs: 40,
        layoutP50: 10,
        strategy: "dom-batched",
      }),
    ];
    const warm = [
      run({ browser: "Chrome", cacheState: "warm", prepareMs: 10, layoutP50: 5 }),
      run({
        browser: "Chrome",
        cacheState: "warm",
        prepareMs: 40,
        layoutP50: 10,
        strategy: "dom-batched",
      }),
    ];
    const rows = compareColdWarmAtN(cold, warm);
    const pretext = rows.find(
      (r) =>
        r.browser === "Chrome" &&
        r.scenario === "first-render" &&
        r.strategy === "pretext",
    );
    expect(pretext?.cold.totalMs).toBe(25);
    expect(pretext?.warm.totalMs).toBe(15);
    expect(pretext?.warmOverColdTotal).toBeCloseTo(15 / 25, 5);
    expect(pretext?.warmOverColdPrepare).toBeCloseTo(0.5, 5);

    const gap = pretextVsDomBatchedGap(rows, "Chrome");
    expect(gap.coldRatio).toBeCloseTo(25 / 50, 5);
    expect(gap.warmRatio).toBeCloseTo(15 / 50, 5);
    expect(gap.warmRelativeToCold).toBeCloseTo((15 / 50) / (25 / 50), 5);
  });

  it("leaves ratios null when a side is missing", () => {
    const rows = compareColdWarmAtN(
      [run({ browser: "Safari", cacheState: "cold", prepareMs: 8, layoutP50: 2 })],
      [],
    );
    const pretext = rows.find(
      (r) => r.browser === "Safari" && r.strategy === "pretext",
    );
    expect(pretext?.cold.status).toBe("ok");
    expect(pretext?.warm.status).toBe("no-samples");
    expect(pretext?.warmOverColdTotal).toBeNull();
  });
});
