import { describe, expect, it } from "vitest";
import { installBenchApi, parseAutoParams, type BenchAdapter, type BenchApi } from "./automation";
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
