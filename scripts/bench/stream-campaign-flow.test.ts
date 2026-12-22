/**
 * Stream Mac-runner orchestration unit tests (AXV-801).
 * Mirrors bulk canary bookends + idle-gate privacy without WebdriverIO.
 */
import { describe, expect, it } from "vitest";
import { buildStreamPageRunRecord } from "../../src/lib/bench/stream-session";
import { parseRunRecord } from "../../src/lib/results/schema";
import { wrapPageRecord } from "../../src/lib/results/store";
import { buildRunRecord } from "./assemble";
import {
  bulkCanaryBookendPhases,
  runBulkCanaryBookends,
} from "./bulk-canary-flow";
import type { HostSnapshot } from "./host-env";
import { formatOtherCpuProcesses, idleGateEvidence, type GateResult } from "./idle-gate";
import {
  STREAM_CANARY_PARAGRAPH_COUNT,
  buildBulkCanaryOpts,
  buildStreamMainOpts,
  streamPlanKeys,
} from "./run-config";

const snapshot: HostSnapshot = {
  os: { name: "macOS", version: "15.0", build: "24A335" },
  cpu: "Apple M4",
  model: "Mac16,10",
  cores: 10,
  memGB: 16,
  arch: "arm64",
  loadavg1: 0.5,
  power: "AC",
  thermal: { throttled: false, raw: "ok" },
  top: [],
  hidIdleSec: 200,
};

function streamPageRecord() {
  const samples = [1, 2, 3, 4];
  return buildStreamPageRunRecord({
    experiment: "04-streaming-harness",
    label: "unit-stream",
    startedAt: new Date("2026-12-21T00:00:00.000Z"),
    finishedAt: new Date("2026-12-21T00:01:00.000Z"),
    env: {
      userAgent: "test",
      browserName: "Chrome",
      timerPrecisionMs: 0.1,
      crossOriginIsolated: false,
      devicePixelRatio: 1,
      hardwareConcurrency: 8,
    },
    config: {
      tokenCounts: [4],
      strategies: ["pretext"],
      chunkMode: "bpe-like",
      seed: 20261213,
      allowTruncation: true,
    },
    cells: [
      {
        key: "pretext-stream-bpe-4",
        strategy: "pretext",
        chunkMode: "bpe-like",
        tokenCount: 4,
        setupMs: 0.5,
        batchSize: 1,
        samples: [...samples],
        nSamples: 4,
        tokenIndexes: [0, 1, 2, 3],
        truncated: false,
        summary: {
          p50: 2.5,
          mean: 2.5,
          stdDev: 0,
          min: 1,
          max: 4,
          n: 4,
        },
        cumulativeMs: 10,
        frameBudgetExceedances: 0,
        frameBudgetMs: 1000 / 60,
        error: null,
      },
    ],
  });
}

function gateWithProcesses(status: GateResult["status"] = "passed"): GateResult {
  return {
    status,
    rules: ["loadavg1<4", "otherCpuMachinePct<20"],
    failures: status === "failed" ? ["other CPU 25% >= 20%"] : [],
    otherCpuMachinePct: status === "failed" ? 25 : 3.5,
    otherCpuProcesses: [
      { name: "SecretEditor", cpu: 18 },
      { name: "WindowServer", cpu: 7 },
    ],
  };
}

describe("stream canary bookends", () => {
  it("reuses bulk bookend phases including Safari relaunch", () => {
    expect(bulkCanaryBookendPhases()).toEqual([
      "fresh-before-start",
      "canary-start",
      "fresh-before-main",
      "main",
      "fresh-before-end",
      "canary-end",
    ]);
    expect(bulkCanaryBookendPhases({ relaunchBeforeEnd: true })).toContain(
      "relaunch-before-end",
    );
  });

  it("runs start canary → stream main → end canary with fixed canary N", async () => {
    const order: string[] = [];
    const canaryOpts = buildBulkCanaryOpts({
      paragraphCount: STREAM_CANARY_PARAGRAPH_COUNT,
      warmup: 5,
      seed: 99,
      label: "canary-start",
    });
    expect(canaryOpts.paragraphCount).toBe(100);

    const mainOpts = buildStreamMainOpts({
      tokenCounts: [20],
      strategies: ["dom", "canvas", "pretext"],
      chunkMode: "bpe-like",
      warmup: 0,
      cooldownMs: 500,
      allowTruncation: true,
      seed: 99,
      label: "smoke:chrome:r1",
    });
    expect(streamPlanKeys(mainOpts.tokenCounts, mainOpts.strategies, mainOpts.chunkMode)).toHaveLength(
      3,
    );

    const bookends = await runBulkCanaryBookends({
      openFresh: async () => {
        order.push("fresh");
      },
      runStartCanary: async () => {
        order.push("canary-start");
        return { cell: "canvas-first-render-n100-canaryx1000", p50: 55, canaryBatchSize: 1000 };
      },
      runMain: async () => {
        order.push("main");
        return streamPageRecord();
      },
      runEndCanary: async () => {
        order.push("canary-end");
        return { cell: "canvas-first-render-n100-canaryx1000", p50: 56, canaryBatchSize: 1000 };
      },
    });

    expect(order).toEqual(["fresh", "canary-start", "fresh", "main", "fresh", "canary-end"]);
    expect(bookends.start.p50).toBe(55);
    expect(bookends.end.p50).toBe(56);
    expect(bookends.page.config.mode).toBe("stream");
  });

  it("Safari path replaces the end fresh page with relaunchBeforeEnd", async () => {
    const order: string[] = [];
    await runBulkCanaryBookends({
      openFresh: async () => {
        order.push("fresh");
      },
      relaunchBeforeEnd: async () => {
        order.push("relaunch");
      },
      runStartCanary: async () => {
        order.push("start");
        return { cell: "c", p50: 50 };
      },
      runMain: async () => {
        order.push("main");
        return { ok: true };
      },
      runEndCanary: async () => {
        order.push("end");
        return { cell: "c", p50: 51 };
      },
    });
    expect(order).toEqual(["fresh", "start", "fresh", "main", "relaunch", "end"]);
  });
});

describe("stream idle-gate privacy", () => {
  it("prints process inventory locally but strips it from assembled run JSON", () => {
    const gate = gateWithProcesses("failed");
    const local = formatOtherCpuProcesses(gate);
    expect(local).toMatch(/SecretEditor/);
    expect(local).toMatch(/WindowServer/);

    const evidence = idleGateEvidence(gate);
    expect(evidence).toMatchObject({
      status: "failed",
      otherCpuMachinePct: 25,
      failures: ["other CPU 25% >= 20%"],
    });
    expect(evidence).not.toHaveProperty("otherCpuProcesses");

    const record = buildRunRecord({
      page: streamPageRecord() as never,
      canary: {
        cell: "canvas-first-render-n100-canaryx1000",
        startP50: 55,
        endP50: 56,
      },
      host: {
        snapshot,
        machineLabel: "Mac mini M4",
        browser: {
          name: "Chrome",
          version: "131.0.0.0",
          channel: "stock",
          headless: false,
          driver: "chromedriver",
          driverVersion: "131.0.0.0",
        },
        devtools: "closed",
        idleGate: gate,
        font: {
          requested: "16px Inter",
          resolved: true,
          source: "self-hosted",
          version: "4.1",
          sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
          widths: { inter: 100, serif: 90, sans: 95, mono: 80 },
        },
        load: {
          before: { loadavg1: 0.5, power: "AC", thermal: { throttled: false } },
          after: { loadavg1: 0.6, power: "AC", thermal: { throttled: false } },
        },
      },
      build: {
        gitSha: "abc1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        gitDirty: false,
        branch: "main",
        flags: [],
        builtAt: "2026-12-21T00:00:00.000Z",
        outDir: "dist-bench",
        pretextVersion: "1.0.0",
        astroVersion: "5.0.0",
        nodeVersion: "v22.0.0",
        url: "http://127.0.0.1:4321/",
        prod: true,
      },
      kind: "smoke",
      campaignId: "smoke-stream-unit",
      notes: "mode=stream; allowTruncation=true",
    });

    expect(record.host.idleGate).not.toHaveProperty("otherCpuProcesses");
    expect(record.host.idleGate.otherCpuMachinePct).toBe(25);
    expect(record.page.config.mode).toBe("stream");
    expect(record.page.experiment).toBe("04-streaming-harness");

    const parsed = parseRunRecord(record);
    expect(parsed.ok).toBe(true);
  });

  it("wrapPageRecord + stream page still validates for results:add", () => {
    const page = streamPageRecord();
    const wrapped = wrapPageRecord({
      page: page as never,
      kind: "smoke",
      host: {
        machine: { label: "Mac mini M4" },
        os: { name: "macOS", version: "15.0" },
        browser: { name: "Chrome", version: "131.0.0.0", channel: "stock", headless: false },
        devtools: "closed",
        idleGate: { status: "passed", rules: ["loadavg1<4"], otherCpuMachinePct: 2 },
        font: {
          requested: "Inter",
          resolved: true,
          source: "self-hosted",
          version: "4.1",
          sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
          widths: { inter: 100, serif: 90, sans: 95, mono: 80 },
        },
      },
      build: {
        gitSha: "abc1234aaaaaaa",
        gitDirty: false,
        branch: "main",
        buildMode: "prod",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
      },
      canary: { cell: "canvas-first-render-n100-canaryx1000", startP50: 55, endP50: 55.5 },
      campaignId: "smoke-stream-unit",
      notes: "mode=stream",
    });
    const parsed = parseRunRecord(wrapped);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.page.config.mode).toBe("stream");
      expect(parsed.value.host.idleGate).not.toHaveProperty("otherCpuProcesses");
    }
  });

  it("still accepts legacy n10 canary cell ids from committed runs", () => {
    const page = streamPageRecord();
    const wrapped = wrapPageRecord({
      page: page as never,
      kind: "smoke",
      host: {
        machine: { label: "Mac mini M4" },
        os: { name: "macOS", version: "15.0" },
        browser: { name: "Chrome", version: "131.0.0.0", channel: "stock", headless: false },
        devtools: "closed",
        idleGate: { status: "passed", rules: ["loadavg1<4"], otherCpuMachinePct: 2 },
        font: {
          requested: "Inter",
          resolved: true,
          source: "self-hosted",
          version: "4.1",
          sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
          widths: { inter: 100, serif: 90, sans: 95, mono: 80 },
        },
      },
      build: {
        gitSha: "abc1234aaaaaaa",
        gitDirty: false,
        branch: "main",
        buildMode: "prod",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
      },
      canary: { cell: "canvas-first-render-n10-canaryx16000", startP50: 78, endP50: 59 },
      campaignId: "legacy-n10-canary",
      notes: "mode=stream; pre-AXV-811 canary N",
    });
    const parsed = parseRunRecord(wrapped);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.canary?.cell).toBe("canvas-first-render-n10-canaryx16000");
    }
  });
});

describe("stream plan vs canary opts", () => {
  it("keeps canary paragraph count fixed when tokenCounts change", () => {
    const optsA = buildBulkCanaryOpts({
      paragraphCount: STREAM_CANARY_PARAGRAPH_COUNT,
      warmup: 5,
      seed: 1,
      label: "a",
    });
    const optsB = buildBulkCanaryOpts({
      paragraphCount: STREAM_CANARY_PARAGRAPH_COUNT,
      warmup: 5,
      seed: 1,
      label: "b",
    });
    expect(optsA.paragraphCount).toBe(100);
    expect(optsA.paragraphCount).toBe(optsB.paragraphCount);
    expect(
      streamPlanKeys([20, 100, 500], ["dom", "canvas", "pretext"], "bpe-like"),
    ).toHaveLength(9);
  });
});
