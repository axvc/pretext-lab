import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WAIT_FOR_IDLE_TIMEOUT_MS,
  runSession,
  waitForIdle,
  type CellResult,
  type CellState,
} from "./session";
import type { Strategy, StrategyName } from "./strategies/types";

function fakeStrategy(name: StrategyName, impl?: () => void): Strategy {
  return {
    name,
    prepareForText: async (_text, opts) => {
      impl?.();
      if (opts?.font === "boom") throw new RangeError(`Pretext rejected font "${opts.font}": bad`);
      return { setupMs: 1, measurer: { measure: () => 24 } };
    },
  };
}

const deps = {
  strategies: {
    dom: fakeStrategy("dom"),
    canvas: fakeStrategy("canvas"),
    pretext: fakeStrategy("pretext"),
  },
  waitForFonts: async () => {},
  waitForIdle: async () => {},
};

const base = {
  lengths: [10, 100],
  strategies: ["canvas", "dom"] as StrategyName[],
  containerWidthPx: 600,
  warmup: 2,
  iterations: 4,
  batchSize: 5,
  maxDurationMs: 5000,
};

describe("waitForIdle (AXV-767)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("passes a timeout to requestIdleCallback and still resolves if rIC never fires", async () => {
    vi.useFakeTimers();
    const requestIdleCallback = vi.fn((_cb: () => void, _opts?: { timeout: number }) => 1);
    vi.stubGlobal("window", {
      requestIdleCallback,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    });
    const pending = waitForIdle(100);
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 100 });
    // Hard fallback is timeoutMs + 50.
    await vi.advanceTimersByTimeAsync(150);
    await expect(pending).resolves.toBeUndefined();
  });

  it("defaults to WAIT_FOR_IDLE_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    const requestIdleCallback = vi.fn((_cb: () => void, _opts?: { timeout: number }) => 1);
    vi.stubGlobal("window", {
      requestIdleCallback,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    });
    const pending = waitForIdle();
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
      timeout: WAIT_FOR_IDLE_TIMEOUT_MS,
    });
    await vi.advanceTimersByTimeAsync(WAIT_FOR_IDLE_TIMEOUT_MS + 50);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("runSession", () => {
  it("runs strategy-major in the configured order and records raw samples", async () => {
    const results = await runSession(base, {}, deps);
    expect(results.map((r) => r.key)).toEqual(["canvas-10", "canvas-100", "dom-10", "dom-100"]);
    for (const r of results) {
      expect(r.error).toBeNull();
      expect(r.nSamples).toBe(4);
      expect(r.samples).toHaveLength(4);
      expect(r.batchSize).toBe(5);
      expect(r.truncated).toBe(false);
      expect(r.summary?.n).toBe(4);
    }
  });

  it("isolates a failing cell and keeps the error name", async () => {
    const results = await runSession(
      { ...base, strategies: ["pretext", "dom"], font: "boom" },
      {},
      {
        ...deps,
        strategies: {
          ...deps.strategies,
          // dom ignores the font option in this fake, so it succeeds
          dom: { name: "dom", prepareForText: async () => ({ setupMs: 0, measurer: { measure: () => 24 } }) },
        },
      },
    );
    const pretext = results.filter((r) => r.strategy === "pretext");
    const dom = results.filter((r) => r.strategy === "dom");
    expect(pretext).toHaveLength(2);
    for (const r of pretext) {
      expect(r.summary).toBeNull();
      expect(r.error?.name).toBe("RangeError");
      expect(r.error?.message).toContain("Pretext rejected font");
    }
    for (const r of dom) expect(r.error).toBeNull();
  });

  it("reports states and results through hooks", async () => {
    const states: Array<[string, CellState["kind"]]> = [];
    const done: CellResult[] = [];
    await runSession(
      { ...base, lengths: [10], strategies: ["dom"] },
      { onCellState: (key, s) => states.push([key, s.kind]), onCellDone: (r) => done.push(r) },
      deps,
    );
    const kinds = states.map(([, k]) => k);
    expect(kinds[0]).toBe("running");
    expect(kinds[kinds.length - 1]).toBe("done");
    expect(done).toHaveLength(1);
  });

  it("surfaces font-unresolved from waitForFonts before any cell runs", async () => {
    await expect(
      runSession(
        { ...base, lengths: [10], strategies: ["dom"] },
        {},
        {
          ...deps,
          waitForFonts: async () => {
            throw new Error("font-unresolved: document.fonts.check failed");
          },
        },
      ),
    ).rejects.toThrow(/font-unresolved/);
  });

  it("flags truncated cells", async () => {
    const slow: Strategy = {
      name: "dom",
      prepareForText: async () => ({
        setupMs: 0,
        measurer: { measure: () => { const t = performance.now(); while (performance.now() - t < 3); return 0; } },
      }),
    };
    const results = await runSession(
      { ...base, lengths: [10], strategies: ["dom"], iterations: 1000, batchSize: 1, maxDurationMs: 20, warmup: 0 },
      {},
      { ...deps, strategies: { ...deps.strategies, dom: slow } },
    );
    expect(results[0]?.truncated).toBe(true);
    expect(results[0]?.nSamples).toBeLessThan(1000);
  });
});
