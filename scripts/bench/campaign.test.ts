import { describe, expect, it } from "vitest";
import {
  campaignManifestConfig,
  createManifest,
  planCampaign,
  planStreamWorkCells,
  streamCampaignConfig,
} from "./campaign";

describe("planCampaign", () => {
  it("includes every (browser, repeat) pair", () => {
    const slots = planCampaign(["chrome", "firefox", "safari"], 2, 1);
    expect(slots).toHaveLength(6);
    for (const browser of ["chrome", "firefox", "safari"] as const) {
      expect(slots.filter((s) => s.browser === browser).map((s) => s.repeat).sort()).toEqual([1, 2]);
    }
  });

  it("is deterministic for the same seed and differs across seeds", () => {
    const a = planCampaign(["chrome", "firefox", "safari"], 3, 42);
    const b = planCampaign(["chrome", "firefox", "safari"], 3, 42);
    const c = planCampaign(["chrome", "firefox", "safari"], 3, 43);
    expect(a).toEqual(b);
    expect(a.map((s) => `${s.browser}:${s.repeat}`).join(",")).not.toEqual(
      c.map((s) => `${s.browser}:${s.repeat}`).join(","),
    );
  });
});

describe("stream campaign axes (AXV-801)", () => {
  it("planStreamWorkCells covers strategy × N", () => {
    expect(planStreamWorkCells([20, 50], ["dom", "pretext"])).toEqual([
      { strategy: "dom", tokenCount: 20 },
      { strategy: "dom", tokenCount: 50 },
      { strategy: "pretext", tokenCount: 20 },
      { strategy: "pretext", tokenCount: 50 },
    ]);
  });

  it("rejects empty axes", () => {
    expect(() => planStreamWorkCells([], ["pretext"])).toThrow(/tokenCounts/);
    expect(() => planStreamWorkCells([20], [])).toThrow(/strategies/);
  });

  it("streamCampaignConfig stores N × strategy × browser product metadata", () => {
    const slots = planCampaign(["chrome", "firefox", "safari"], 1, 7);
    const config = streamCampaignConfig({
      tokenCounts: [20],
      strategies: ["dom", "canvas", "pretext"],
      chunkMode: "bpe-like",
      warmup: 0,
      maxDurationMs: null,
      cooldownMs: 500,
      betweenRunsMs: 30_000,
      headless: false,
      browsers: ["chrome", "firefox", "safari"],
      repeats: 1,
    });
    const manifest = createManifest({
      campaignId: "smoke-stream-test",
      seed: 7,
      kind: "smoke",
      config,
      slots,
    });
    expect(manifest.slots).toHaveLength(3);
    expect(manifest.config).toMatchObject({
      mode: "stream",
      experiment: "04-streaming-harness",
      tokenCounts: [20],
      strategies: ["dom", "canvas", "pretext"],
      chunkMode: "bpe-like",
      workCells: 3,
      browsers: ["chrome", "firefox", "safari"],
      repeats: 1,
    });
    // Full campaign product: 3 browsers × 1 repeat × 3 work cells = 9 timed cells.
    expect(manifest.slots.length * (manifest.config.workCells as number)).toBe(9);
  });
});

describe("campaignManifestConfig", () => {
  const shared = {
    experiment: "01-single-measurement",
    browsers: ["chrome"] as const,
    repeats: 1,
    warmup: 5,
    cooldownMs: 500,
    betweenRunsMs: 30_000,
    headless: false,
    lengths: [1000],
    iterations: 1000,
    maxDurationMs: 60_000,
    paragraphCounts: [1000, 5000],
    scenarios: ["first-render"] as const,
    bulkStrategies: ["canvas", "pretext"] as const,
    identical: false,
    cacheState: "cold" as const,
    tokenCounts: [50],
    streamStrategies: ["pretext"] as const,
    chunkMode: "bpe-like" as const,
    bulkSweepStrategies: ["canvas", "pretext"] as const,
    bulkSweepTrials: 25,
    seed: 20261213,
  };

  it("emits bulk-sweep axes without nested mode ternaries", () => {
    expect(
      campaignManifestConfig({
        ...shared,
        mode: "bulk-sweep",
        browsers: [...shared.browsers],
        scenarios: [...shared.scenarios],
        bulkStrategies: [...shared.bulkStrategies],
        tokenCounts: [...shared.tokenCounts],
        streamStrategies: [...shared.streamStrategies],
        bulkSweepStrategies: [...shared.bulkSweepStrategies],
      }),
    ).toMatchObject({
      mode: "bulk-sweep",
      experiment: "02-bulk-sweep",
      paragraphCounts: [1000, 5000],
      identical: false,
      cacheState: "cold",
      trials: 25,
      seed: 20261213,
      workCells: 4,
    });
  });

  it("includes identical in the bulk-sweep campaign manifest", () => {
    expect(
      campaignManifestConfig({
        ...shared,
        mode: "bulk-sweep",
        identical: true,
        browsers: [...shared.browsers],
        scenarios: [...shared.scenarios],
        bulkStrategies: [...shared.bulkStrategies],
        tokenCounts: [...shared.tokenCounts],
        streamStrategies: [...shared.streamStrategies],
        bulkSweepStrategies: [...shared.bulkSweepStrategies],
      }),
    ).toMatchObject({
      mode: "bulk-sweep",
      identical: true,
    });
  });
});
