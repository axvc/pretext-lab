import { describe, expect, it } from "vitest";
import {
  argvFlags,
  assertBulkSweepRejectsMaxDurationMs,
  benchPageUrl,
  buildBulkCanaryOpts,
  buildBulkMainOpts,
  buildBulkSweepMainOpts,
  buildSingleMainOpts,
  buildStreamMainOpts,
  bulkCanaryCellKey,
  bulkPlanKeys,
  bulkSampleCostsForRun,
  bulkSweepPlanKeys,
  cellCountForMode,
  defaultBulkSweepParagraphCounts,
  defaultBulkSweepTrials,
  defaultStreamTokenCounts,
  flagPresent,
  formatBenchRunStartLog,
  maxDurationForSlotDeadline,
  planKeysForMode,
  parseBenchMode,
  parseBrowsers,
  parseBulkCacheState,
  parseBulkScenarios,
  parseBulkStrategies,
  parseBulkSweepStrategies,
  parseNumberList,
  parseStreamChunkMode,
  parseStreamStrategies,
  resolveBulkCacheStateFlag,
  singlePlanKeys,
  slotDeadlineMs,
  CANARY_MIN_PARAGRAPH_COUNT,
  resolveBulkCanaryParagraphCount,
  STREAM_CANARY_PARAGRAPH_COUNT,
  streamPlanKeys,
} from "./run-config";

describe("parseBenchMode", () => {
  it("defaults to single", () => {
    expect(parseBenchMode(undefined)).toBe("single");
    expect(parseBenchMode("single")).toBe("single");
  });

  it("accepts bulk, stream, and bulk-sweep", () => {
    expect(parseBenchMode("bulk")).toBe("bulk");
    expect(parseBenchMode("stream")).toBe("stream");
    expect(parseBenchMode("bulk-sweep")).toBe("bulk-sweep");
  });

  it("rejects unknown modes", () => {
    expect(() => parseBenchMode("matrix")).toThrow(/unknown --mode/);
    expect(() => parseBenchMode("matrix")).toThrow(/single, bulk, stream, or bulk-sweep/);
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

  it("opens the stream harness at /bench/stream", () => {
    expect(benchPageUrl("http://127.0.0.1:4321", "stream", "ignored")).toBe(
      "http://127.0.0.1:4321/bench/stream",
    );
  });

  it("opens the bulk-sweep harness at /bench/bulk-sweep", () => {
    expect(benchPageUrl("http://127.0.0.1:4321", "bulk-sweep", "ignored")).toBe(
      "http://127.0.0.1:4321/bench/bulk-sweep",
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
      paragraphCount: CANARY_MIN_PARAGRAPH_COUNT,
      warmup: 5,
      seed: 7,
      label: "canary",
    });
    expect(opts).toMatchObject({
      paragraphCount: 100,
      canaryBatchSize: 1000,
      growBatchToFloor: true,
      iterations: 50,
      warmup: 5,
      seed: 7,
      label: "canary",
    });
    expect(bulkCanaryCellKey(100, 1000)).toBe("canvas-first-render-n100-canaryx1000");
    // Legacy n10 cell ids from committed runs remain valid strings.
    expect(bulkCanaryCellKey(10, 16000)).toBe("canvas-first-render-n10-canaryx16000");
  });

  it("bulkPlanKeys covers strategy × scenario × N", () => {
    expect(
      bulkPlanKeys([10], ["first-render"], ["dom-batched", "canvas"]),
    ).toEqual(["dom-batched-first-render-n10", "canvas-first-render-n10"]);
  });
});

describe("bulk-sweep plan helpers", () => {
  it("buildBulkSweepMainOpts carries cache, trials, and N", () => {
    const opts = buildBulkSweepMainOpts({
      paragraphCounts: [1000, 5000],
      strategies: ["canvas", "pretext"],
      cacheState: "warm",
      trials: 25,
      warmup: 5,
      cooldownMs: 500,
      seed: 20261213,
      identical: false,
      label: "c:chrome:r1",
    });
    expect(opts).toMatchObject({
      paragraphCounts: [1000, 5000],
      strategies: ["canvas", "pretext"],
      cacheState: "warm",
      trials: 25,
      seed: 20261213,
    });
  });

  it("bulkSweepPlanKeys covers strategy × cache × N", () => {
    expect(bulkSweepPlanKeys([1000], ["canvas", "pretext"], "cold")).toEqual([
      "canvas-sweep-cold-n1000",
      "pretext-sweep-cold-n1000",
    ]);
  });

  it("defaults differ for smoke vs benchmark", () => {
    expect(defaultBulkSweepParagraphCounts("smoke")).toEqual([100]);
    expect(defaultBulkSweepParagraphCounts("benchmark")).toEqual([1000, 5000]);
    expect(defaultBulkSweepTrials("smoke")).toBe(5);
    expect(defaultBulkSweepTrials("benchmark")).toBe(25);
  });

  it("parseBulkSweepStrategies rejects DOM series", () => {
    expect(parseBulkSweepStrategies(undefined)).toEqual(["canvas", "pretext"]);
    expect(() => parseBulkSweepStrategies("dom-batched")).toThrow(/unknown bulk-sweep strategy/);
  });

  it("slotDeadlineMs gives bulk-sweep a generous wall", () => {
    const ms = slotDeadlineMs({ mode: "bulk-sweep", cellCount: 4, maxDurationMs: undefined });
    expect(ms).toBeGreaterThan(30 * 60_000);
  });

  it("planKeysForMode and cellCountForMode cover bulk-sweep cells", () => {
    const keys = planKeysForMode({
      mode: "bulk-sweep",
      lengths: [],
      paragraphCounts: [1000, 5000],
      bulkScenarios: [],
      bulkStrategies: [],
      tokenCounts: [],
      streamStrategies: [],
      chunkMode: "bpe-like",
      bulkSweepStrategies: ["canvas", "pretext"],
      cacheState: "warm",
    });
    expect(keys).toEqual([
      "canvas-sweep-warm-n1000",
      "canvas-sweep-warm-n5000",
      "pretext-sweep-warm-n1000",
      "pretext-sweep-warm-n5000",
    ]);
    expect(
      cellCountForMode({
        mode: "bulk-sweep",
        lengths: [],
        paragraphCounts: [1000, 5000],
        bulkScenarios: [],
        bulkStrategies: [],
        tokenCounts: [],
        streamStrategies: [],
        bulkSweepStrategies: ["canvas", "pretext"],
      }),
    ).toBe(4);
    expect(
      maxDurationForSlotDeadline({
        mode: "bulk-sweep",
        maxDurationMs: 60_000,
      }),
    ).toBeUndefined();
  });

  it("formatBenchRunStartLog includes cache and trials for bulk-sweep", () => {
    expect(
      formatBenchRunStartLog({
        mode: "bulk-sweep",
        seed: 20261213,
        campaignId: "exp02-bulk-sweep-cold",
        kind: "benchmark",
        headless: false,
        allowTruncation: false,
        cacheState: "cold",
        paragraphCounts: [1000, 5000],
        tokenCounts: [],
        bulkSweepTrials: 25,
        bulkSweepStrategies: ["canvas", "pretext"],
        streamChunkMode: "bpe-like",
        streamStrategies: [],
      }),
    ).toContain("cache=cold n=1000,5000 trials=25");
  });
});

describe("stream plan helpers", () => {
  it("buildStreamMainOpts omits maxDurationMs when unset", () => {
    const opts = buildStreamMainOpts({
      tokenCounts: [20, 50],
      strategies: ["dom", "canvas", "pretext"],
      chunkMode: "bpe-like",
      warmup: 0,
      cooldownMs: 500,
      allowTruncation: false,
      seed: 42,
      label: "c:chrome:r1",
    });
    expect(opts.maxDurationMs).toBeUndefined();
    expect(opts.tokenCounts).toEqual([20, 50]);
    expect(opts.strategies).toEqual(["dom", "canvas", "pretext"]);
    expect(opts.chunkMode).toBe("bpe-like");
    expect(opts.fixedChunkSize).toBeUndefined();
  });

  it("buildStreamMainOpts passes fixed chunk size and duration override", () => {
    const opts = buildStreamMainOpts({
      tokenCounts: [20],
      strategies: ["pretext"],
      chunkMode: "fixed",
      fixedChunkSize: 4,
      warmup: 0,
      maxDurationMs: 30_000,
      cooldownMs: 0,
      allowTruncation: true,
      seed: 1,
      label: "smoke",
    });
    expect(opts.chunkMode).toBe("fixed");
    expect(opts.fixedChunkSize).toBe(4);
    expect(opts.maxDurationMs).toBe(30_000);
  });

  it("streamPlanKeys covers strategy × N for the campaign chunkMode", () => {
    expect(streamPlanKeys([20, 50], ["dom", "pretext"], "bpe-like")).toEqual([
      "dom-stream-bpe-20",
      "dom-stream-bpe-50",
      "pretext-stream-bpe-20",
      "pretext-stream-bpe-50",
    ]);
    expect(streamPlanKeys([40], ["canvas"], "fixed")).toEqual(["canvas-stream-fixed-40"]);
  });

  it("defaultStreamTokenCounts differs for smoke vs benchmark", () => {
    expect(defaultStreamTokenCounts("smoke")).toEqual([20]);
    expect(defaultStreamTokenCounts("exploratory")).toEqual([20]);
    expect(defaultStreamTokenCounts("benchmark")).toEqual([50, 100]);
    expect(defaultStreamTokenCounts("calibration")).toEqual([50, 100]);
  });

  it("STREAM_CANARY_PARAGRAPH_COUNT is independent of tokenCounts", () => {
    expect(STREAM_CANARY_PARAGRAPH_COUNT).toBe(CANARY_MIN_PARAGRAPH_COUNT);
    expect(STREAM_CANARY_PARAGRAPH_COUNT).toBe(100);
  });

  it("resolveBulkCanaryParagraphCount floors at CANARY_MIN_PARAGRAPH_COUNT", () => {
    expect(resolveBulkCanaryParagraphCount([10, 100])).toBe(100);
    expect(resolveBulkCanaryParagraphCount([10])).toBe(100);
    expect(resolveBulkCanaryParagraphCount([50, 200])).toBe(100);
    expect(resolveBulkCanaryParagraphCount([100, 1000])).toBe(100);
    expect(resolveBulkCanaryParagraphCount([1000])).toBe(1000);
    expect(resolveBulkCanaryParagraphCount([200, 500])).toBe(200);
    expect(() => resolveBulkCanaryParagraphCount([])).toThrow(/must not be empty/);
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

  it("parseStreamStrategies / parseStreamChunkMode", () => {
    expect(parseStreamStrategies(undefined)).toEqual(["dom", "canvas", "pretext"]);
    expect(parseStreamStrategies("pretext,dom")).toEqual(["pretext", "dom"]);
    expect(() => parseStreamStrategies("dom-batched")).toThrow(/unknown stream strategy/);
    expect(parseStreamChunkMode(undefined)).toBe("bpe-like");
    expect(parseStreamChunkMode("fixed")).toBe("fixed");
    expect(() => parseStreamChunkMode("bytes")).toThrow(/expected bpe-like or fixed/);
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

  it("rejects --max-duration-ms for bulk-sweep", () => {
    expect(() => assertBulkSweepRejectsMaxDurationMs(false)).not.toThrow();
    expect(() => assertBulkSweepRejectsMaxDurationMs(true)).toThrow(
      /bulk-sweep does not support --max-duration-ms/,
    );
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

  it("uses one stream pass against the 60 s stream wall cap", () => {
    const stream = slotDeadlineMs({ mode: "stream", cellCount: 3, maxDurationMs: undefined });
    expect(stream).toBe(3 * 1 * (60_000 + 15_000) + 120_000);
    const short = slotDeadlineMs({ mode: "stream", cellCount: 3, maxDurationMs: 5_000 });
    expect(short).toBe(3 * 1 * (60_000 + 15_000) + 120_000);
  });
});
