import { describe, expect, it } from "vitest";
import {
  bulkSweepRunOptsToConfig,
  installBenchApi,
  parseAutoParams,
  parseBulkAutoParams,
  parseBulkSweepAutoParams,
  parseStreamAutoParams,
  type BenchAdapter,
  type BenchApi,
} from "./automation";
import type { PageRunRecord } from "./record";

const fakeRecord = { schemaVersion: 1, experiment: "t", cells: [] } as unknown as PageRunRecord;

function setup(run?: BenchAdapter["run"]) {
  const target: { __bench?: BenchApi } = {};
  const api = installBenchApi(
    {
      experiment: "t",
      run: run ?? (async () => fakeRecord),
      estimateBudgets: async () => [],
      probeTextWidths: async () => ({ dom: 100, canvas: 100, serif: 80, sans: 90, delta: 0 }),
    },
    target,
  );
  return { target, api };
}

describe("installBenchApi", () => {
  it("installs on the target and starts idle", () => {
    const { target, api } = setup();
    expect(target.__bench).toBe(api);
    expect(api.status).toBe("idle");
    expect(api.result).toBeNull();
    expect(api.schemaVersion).toBe(1);
  });

  it("run() resolves with the record and sets done", async () => {
    const { api } = setup();
    const record = await api.run({ lengths: [10] });
    expect(record).toBe(fakeRecord);
    expect(api.status).toBe("done");
    expect(api.result).toBe(fakeRecord);
  });

  it("forwards opts and progress signals", async () => {
    const seen: unknown[] = [];
    const { api } = setup(async (opts, signals) => {
      seen.push(opts);
      signals.onProgress({ done: 1, total: 2, current: "dom-10" });
      return fakeRecord;
    });
    const promise = api.run({ lengths: [10], font: "16px" });
    expect(api.status).toBe("running");
    await promise;
    expect(seen).toEqual([{ lengths: [10], font: "16px" }]);
    expect(api.progress).toEqual({ done: 1, total: 2, current: "dom-10" });
  });

  it("rejects a second run while one is in progress", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { api } = setup(async () => { await gate; return fakeRecord; });
    const first = api.run();
    await expect(api.run()).rejects.toThrow(/already in progress/);
    release();
    await first;
  });

  it("whenDone() waits for the next run, then resolves immediately once done", async () => {
    const { api } = setup();
    const waiting = api.whenDone();
    await api.run();
    await expect(waiting).resolves.toBe(fakeRecord);
    await expect(api.whenDone()).resolves.toBe(fakeRecord);
  });

  it("whenDone() rejects when the run fails", async () => {
    const { api } = setup(async () => { throw new Error("boom"); });
    const waiting = api.whenDone();
    await expect(api.run()).rejects.toThrow("boom");
    await expect(waiting).rejects.toThrow("boom");
    expect(api.status).toBe("error");
  });
});

describe("parseAutoParams", () => {
  it("returns null unless auto=1", () => {
    expect(parseAutoParams("")).toBeNull();
    expect(parseAutoParams("?lengths=10")).toBeNull();
    expect(parseAutoParams("?auto=0")).toBeNull();
  });

  it("returns empty opts for a bare auto=1", () => {
    expect(parseAutoParams("?auto=1")).toEqual({});
  });

  it("parses lengths, strategies (order kept) and numeric options", () => {
    expect(
      parseAutoParams(
        "?auto=1&lengths=10,100,5000&strategies=canvas,pretext,dom&warmup=500&iterations=1000&batchSize=1000&maxDurationMs=60000&cooldownMs=250&label=mac-chrome",
      ),
    ).toEqual({
      lengths: [10, 100, 5000],
      strategies: ["canvas", "pretext", "dom"],
      warmup: 500,
      iterations: 1000,
      batchSize: 1000,
      maxDurationMs: 60000,
      cooldownMs: 250,
      label: "mac-chrome",
    });
  });

  it("ignores invalid tokens and never reads font", () => {
    expect(
      parseAutoParams("?auto=1&lengths=10,abc,-5,0&strategies=dom,webkit,dom&warmup=x&font=16px"),
    ).toEqual({ lengths: [10], strategies: ["dom"] });
  });
});

describe("runBulk on installBenchApi", () => {
  it("throws when the adapter did not provide runBulk", async () => {
    const { api } = setup();
    await expect(api.runBulk({ paragraphCounts: [10] })).rejects.toThrow(/runBulk is not available/);
  });

  it("forwards bulk opts when the adapter implements runBulk", async () => {
    const bulkRecord = { schemaVersion: 1, experiment: "02-bulk-harness", cells: [] } as never;
    const target: { __bench?: BenchApi } = {};
    const seen: unknown[] = [];
    const api = installBenchApi(
      {
        experiment: "02-bulk-harness",
        run: async () => fakeRecord,
        estimateBudgets: async () => [],
        estimateBulkBudgets: async () => [{ key: "canvas-first-render-n10" } as never],
        probeTextWidths: async () => ({ dom: 1, canvas: 1, serif: 1, sans: 1, delta: 0 }),
        runBulk: async (opts) => {
          seen.push(opts);
          return bulkRecord;
        },
      },
      target,
    );
    const record = await api.runBulk({ paragraphCounts: [10], scenarios: ["first-render"] });
    expect(record).toBe(bulkRecord);
    expect(seen).toEqual([{ paragraphCounts: [10], scenarios: ["first-render"] }]);
    expect(api.status).toBe("done");
    const budgets = await api.estimateBulkBudgets({ paragraphCounts: [10] });
    expect(budgets[0]?.key).toBe("canvas-first-render-n10");
  });
});

describe("parseStreamAutoParams", () => {
  it("returns null unless auto=1 and mode=stream", () => {
    expect(parseStreamAutoParams("?auto=1")).toBeNull();
    expect(parseStreamAutoParams("?auto=1&mode=bulk")).toBeNull();
  });

  it("parses n, strategies, and chunkMode", () => {
    expect(
      parseStreamAutoParams(
        "?auto=1&mode=stream&n=50,100&strategies=dom,canvas,pretext&chunkMode=fixed&fixedChunkSize=4&warmup=1&label=stream",
      ),
    ).toEqual({
      tokenCounts: [50, 100],
      strategies: ["dom", "canvas", "pretext"],
      chunkMode: "fixed",
      fixedChunkSize: 4,
      warmup: 1,
      label: "stream",
    });
  });
});

describe("parseBulkSweepAutoParams", () => {
  it("returns null unless auto=1 and mode=bulk-sweep", () => {
    expect(parseBulkSweepAutoParams("?auto=1")).toBeNull();
    expect(parseBulkSweepAutoParams("?auto=1&mode=bulk")).toBeNull();
  });

  it("parses n, strategies, cache, and trials", () => {
    expect(
      parseBulkSweepAutoParams(
        "?auto=1&mode=bulk-sweep&n=1000,5000&strategies=canvas,pretext&cache=warm&trials=25&seed=20261213&label=sweep",
      ),
    ).toEqual({
      paragraphCounts: [1000, 5000],
      strategies: ["canvas", "pretext"],
      cacheState: "warm",
      trials: 25,
      seed: 20261213,
      label: "sweep",
    });
  });

  it("maps iterations onto trials in the session config", () => {
    expect(
      bulkSweepRunOptsToConfig({
        paragraphCounts: [100],
        iterations: 7,
        cacheState: "cold",
      }),
    ).toMatchObject({
      paragraphCounts: [100],
      trials: 7,
      cacheState: "cold",
      seed: 20261213,
    });
  });

  it("derives checkpoints from kMax when checkpoints are omitted", () => {
    expect(bulkSweepRunOptsToConfig({ kMax: 3 })).toMatchObject({
      kMax: 3,
      checkpoints: [0, 1, 2, 3],
    });
    expect(bulkSweepRunOptsToConfig({ kMax: 5 })).toMatchObject({
      kMax: 5,
      checkpoints: [0, 1, 2, 3, 5],
    });
    expect(bulkSweepRunOptsToConfig({ kMax: 10 })).toMatchObject({
      kMax: 10,
      checkpoints: [0, 1, 2, 3, 5, 8, 10],
    });
    expect(bulkSweepRunOptsToConfig({ kMax: 60 })).toMatchObject({
      kMax: 60,
      checkpoints: [0, 1, 2, 3, 5, 8, 13, 20, 35, 60],
    });
  });
});

describe("parseBulkAutoParams", () => {
  it("returns null unless auto=1 and mode=bulk", () => {
    expect(parseBulkAutoParams("?auto=1")).toBeNull();
    expect(parseBulkAutoParams("?auto=1&mode=single")).toBeNull();
  });

  it("parses n, scenarios and bulk strategies", () => {
    expect(
      parseBulkAutoParams(
        "?auto=1&mode=bulk&n=10,100&scenarios=first-render,re-layout&strategies=dom-batched,canvas,pretext,dom-thrashed&warmup=5&iterations=20&label=bulk",
      ),
    ).toEqual({
      paragraphCounts: [10, 100],
      scenarios: ["first-render", "re-layout"],
      strategies: ["dom-batched", "canvas", "pretext", "dom-thrashed"],
      warmup: 5,
      iterations: 20,
      label: "bulk",
    });
  });

  it("parses identical and cacheState", () => {
    expect(
      parseBulkAutoParams("?auto=1&mode=bulk&n=10&identical=1&cacheState=warm"),
    ).toEqual({
      paragraphCounts: [10],
      identical: true,
      cacheState: "warm",
    });
    expect(
      parseBulkAutoParams("?auto=1&mode=bulk&identical=0&cacheState=cold"),
    ).toEqual({
      identical: false,
      cacheState: "cold",
    });
    expect(parseBulkAutoParams("?auto=1&mode=bulk&cacheState=bogus")).toEqual({});
  });

  it("parses cache= as an alias for cacheState (AXV-629)", () => {
    expect(parseBulkAutoParams("?auto=1&mode=bulk&n=1000&cache=cold")).toEqual({
      paragraphCounts: [1000],
      cacheState: "cold",
    });
    expect(parseBulkAutoParams("?auto=1&mode=bulk&cache=warm")).toEqual({
      cacheState: "warm",
    });
  });
});
