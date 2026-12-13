import { describe, expect, it } from "vitest";
import {
  argvFlags,
  benchPageUrl,
  buildBulkCanaryOpts,
  buildBulkMainOpts,
  buildSingleMainOpts,
  bulkCanaryCellKey,
  bulkPlanKeys,
  bulkSampleCostsForRun,
  flagPresent,
  parseBenchMode,
  parseBrowsers,
  parseBulkCacheState,
  parseBulkScenarios,
  parseBulkStrategies,
  parseNumberList,
  resolveBulkCacheStateFlag,
  singlePlanKeys,
  slotDeadlineMs,
} from "./run-config";

describe("parseBenchMode", () => {
  it("defaults to single", () => {
    expect(parseBenchMode(undefined)).toBe("single");
    expect(parseBenchMode("single")).toBe("single");
  });

  it("accepts bulk", () => {
    expect(parseBenchMode("bulk")).toBe("bulk");
  });

  it("rejects unknown modes", () => {
    expect(() => parseBenchMode("matrix")).toThrow(/unknown --mode/);
  });
});

describe("benchPageUrl", () => {
  it("keeps Exp 01 on /experiments/<id>", () => {
    expect(benchPageUrl("http://127.0.0.1:4321", "single", "01-single-measurement")).toBe(
      "http://127.0.0.1:4321/experiments/01-single-measurement",
    );
  });

  it("opens the bulk harness at /bench/bulk", () => {
    expect(benchPageUrl("http://127.0.0.1:4321", "bulk", "ignored")).toBe(
      "http://127.0.0.1:4321/bench/bulk",
    );
  });
});

describe("Exp 01 plan helpers", () => {
  it("buildSingleMainOpts keeps historical shape and flags", () => {
    const opts = buildSingleMainOpts({
      lengths: [1000, 5000],
      warmup: 500,
      iterations: 1000,
      maxDurationMs: 60_000,
      cooldownMs: 500,
      allowTruncation: false,
      label: "c:chrome:r1",
    });
    expect(opts).toEqual({
      lengths: [1000, 5000],
      warmup: 500,
      iterations: 1000,
      maxDurationMs: 60_000,
      cooldownMs: 500,
      allowTruncation: false,
      label: "c:chrome:r1",
    });
  });

  it("singlePlanKeys matches dom/canvas/pretext × lengths", () => {
    expect(singlePlanKeys([10, 100])).toEqual([
      "dom-10",
      "canvas-10",
      "pretext-10",
      "dom-100",
      "canvas-100",
      "pretext-100",
    ]);
  });
});

describe("bulk plan helpers", () => {
  it("buildBulkMainOpts omits iterations and maxDurationMs when unset", () => {
    const opts = buildBulkMainOpts({
      paragraphCounts: [10, 100],
      scenarios: ["first-render", "re-layout"],
      strategies: ["canvas", "pretext"],
      warmup: 5,
      cooldownMs: 500,
      allowTruncation: false,
      seed: 42,
      identical: false,
      cacheState: "cold",
      label: "c:safari:r1",
    });
    expect(opts.iterations).toBeUndefined();
    expect(opts.maxDurationMs).toBeUndefined();
    expect(opts.paragraphCounts).toEqual([10, 100]);
    expect(opts.allowTruncation).toBe(false);
    expect(opts.strategies).toEqual(["canvas", "pretext"]);
  });

  it("buildBulkMainOpts passes explicit overrides when set", () => {
    const opts = buildBulkMainOpts({
      paragraphCounts: [10],
      scenarios: ["first-render"],
      strategies: ["canvas"],
      warmup: 5,
      iterations: 20,
      maxDurationMs: 5_000,
      cooldownMs: 0,
      allowTruncation: true,
      seed: 1,
      identical: true,
      cacheState: "warm",
      label: "smoke",
    });
    expect(opts.iterations).toBe(20);
    expect(opts.maxDurationMs).toBe(5_000);
    expect(opts.identical).toBe(true);
    expect(opts.cacheState).toBe("warm");
  });

  it("buildBulkCanaryOpts targets runBulkCanary (batched walls)", () => {
    const opts = buildBulkCanaryOpts({
      paragraphCount: 10,
      warmup: 5,
      seed: 7,
      label: "canary",
    });
    expect(opts).toMatchObject({
      paragraphCount: 10,
      canaryBatchSize: 1000,
      growBatchToFloor: true,
      iterations: 50,
      warmup: 5,
      seed: 7,
      label: "canary",
    });
    expect(bulkCanaryCellKey(10, 1000)).toBe("canvas-first-render-n10-canaryx1000");
  });

  it("bulkPlanKeys covers strategy × scenario × N", () => {
    expect(
      bulkPlanKeys([10], ["first-render"], ["dom-batched", "canvas"]),
    ).toEqual(["dom-batched-first-render-n10", "canvas-first-render-n10"]);
  });
});

describe("parsers", () => {
  it("parseBrowsers / parseNumberList / bulk enums", () => {
    expect(parseBrowsers("safari,chrome")).toEqual(["safari", "chrome"]);
    expect(parseNumberList("10,100", [1])).toEqual([10, 100]);
    expect(parseNumberList("1000", [10, 100])).toEqual([1000]);
    expect(parseBulkScenarios("re-layout")).toEqual(["re-layout"]);
    expect(parseBulkStrategies("pretext,canvas")).toEqual(["pretext", "canvas"]);
    expect(parseBulkCacheState("warm")).toBe("warm");
    expect(() => parseBulkStrategies("dom")).toThrow(/unknown bulk strategy/);
  });

  it("resolveBulkCacheStateFlag accepts --cache and --cache-state", () => {
    expect(resolveBulkCacheStateFlag({})).toBe("cold");
    expect(resolveBulkCacheStateFlag({ cache: "warm" })).toBe("warm");
    expect(resolveBulkCacheStateFlag({ cacheState: "cold" })).toBe("cold");
    expect(resolveBulkCacheStateFlag({ cache: "warm", cacheState: "warm" })).toBe("warm");
    expect(() => resolveBulkCacheStateFlag({ cache: "cold", cacheState: "warm" })).toThrow(
      /conflicts/,
    );
    expect(() => resolveBulkCacheStateFlag({ cache: "hot" })).toThrow(/expected cold or warm/);
  });

  it("argvFlags strips pnpm -- and flagPresent detects options", () => {
    expect(argvFlags(["--", "--mode", "bulk"])).toEqual(["--mode", "bulk"]);
    expect(flagPresent(["--mode", "bulk", "--iterations", "20"], "iterations")).toBe(true);
    expect(flagPresent(["--mode", "bulk"], "iterations")).toBe(false);
    expect(flagPresent(["--max-duration-ms=5000"], "max-duration-ms")).toBe(true);
    expect(flagPresent(["--cache", "cold"], "cache")).toBe(true);
    expect(flagPresent(["--n", "1000"], "n")).toBe(true);
  });
});

describe("bulkSampleCostsForRun", () => {
  it("passes only CLI overrides and never merges runner estimates", () => {
    expect(bulkSampleCostsForRun({})).toBeUndefined();
    expect(bulkSampleCostsForRun({ "canvas-first-render-n10": 0.5 })).toEqual({
      "canvas-first-render-n10": 0.5,
    });
    // Simulate what the runner must not do: copy estimate sampleMs into the map.
    const cliOnly = bulkSampleCostsForRun({});
    const estimates = [
      { key: "canvas-first-render-n10", sampleMs: 0.4 },
      { key: "canvas-re-layout-n10", sampleMs: 0.5 },
    ];
    const wronglyMerged: Record<string, number> = { ...(cliOnly ?? {}) };
    for (const a of estimates) {
      if (a.sampleMs > 0 && wronglyMerged[a.key] === undefined) {
        wronglyMerged[a.key] = a.sampleMs;
      }
    }
    // Correct path leaves runBulk without sampleCostMsByKey so per-cell preflight runs.
    expect(cliOnly).toBeUndefined();
    expect(Object.keys(wronglyMerged).length).toBe(2);
  });

  it("buildBulkMainOpts omits sampleCostMsByKey when runner has estimates but no CLI costs", () => {
    const opts = buildBulkMainOpts({
      paragraphCounts: [10],
      scenarios: ["first-render", "re-layout"],
      strategies: ["canvas"],
      warmup: 5,
      cooldownMs: 500,
      allowTruncation: false,
      sampleCostMsByKey: bulkSampleCostsForRun({}),
      seed: 1,
      identical: false,
      cacheState: "cold",
      label: "bulk",
    });
    expect(opts.sampleCostMsByKey).toBeUndefined();
  });
});

describe("slotDeadlineMs", () => {
  it("counts two bulk passes (Node estimate + runBulk) against the 60 s wall cap", () => {
    const bulk = slotDeadlineMs({ mode: "bulk", cellCount: 8, maxDurationMs: undefined });
    const single = slotDeadlineMs({ mode: "single", cellCount: 12, maxDurationMs: 60_000 });
    expect(bulk).toBe(8 * 2 * (60_000 + 15_000) + 120_000);
    expect(single).toBe(12 * (60_000 + 15_000) + 120_000);
  });

  it("does not shrink the bulk deadline below the wall cap when maxDurationMs is short", () => {
    const bulk = slotDeadlineMs({ mode: "bulk", cellCount: 2, maxDurationMs: 5_000 });
    expect(bulk).toBe(2 * 2 * (60_000 + 15_000) + 120_000);
  });
});
