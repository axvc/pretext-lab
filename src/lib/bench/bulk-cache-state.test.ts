/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from "vitest";

const clearCacheMock = vi.fn();

vi.mock("@chenglou/pretext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chenglou/pretext")>();
  return {
    ...actual,
    clearCache: () => {
      clearCacheMock();
      actual.clearCache();
    },
  };
});

import { applyBulkCacheState, runBulkSession } from "./bulk-session";
import { bulkCanvasStrategy } from "./strategies/bulk-canvas";
import type { BulkStrategy, BulkStrategyName } from "./strategies/bulk-types";
import { BULK_STRATEGY_NAMES } from "./strategies/bulk-types";

function installCanvas2dStub() {
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }) as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => makeCtx());
  (
    globalThis as {
      OffscreenCanvas: new (w: number, h: number) => { getContext: (id: string) => unknown };
    }
  ).OffscreenCanvas = class {
    constructor(_w: number, _h: number) {}
    getContext(_id: string) {
      return makeCtx();
    }
  };
}

function fakeBulk(name: BulkStrategyName, prepareSpy?: () => void): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts) => {
      prepareSpy?.();
      return {
        prepareMs: 1,
        measureAll: (widthPx) => texts.map((_, i) => widthPx + i),
      };
    },
  };
}

beforeEach(() => {
  clearCacheMock.mockClear();
  installCanvas2dStub();
});

describe("cold cacheMode / cacheState (AXV-629)", () => {
  it("applyBulkCacheState clears only for cold pretext", () => {
    const spy = vi.fn();
    applyBulkCacheState("pretext", "cold", { clearCache: spy });
    applyBulkCacheState("pretext", "warm", { clearCache: spy });
    applyBulkCacheState("canvas", "cold", { clearCache: spy });
    applyBulkCacheState("dom-batched", "cold", { clearCache: spy });
    applyBulkCacheState("dom-thrashed", "cold", { clearCache: spy });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("cold session clears Pretext before each cell prepare, warm does not", async () => {
    const strategies = Object.fromEntries(
      BULK_STRATEGY_NAMES.map((name) => [name, fakeBulk(name)]),
    ) as Record<BulkStrategyName, BulkStrategy>;
    // Real clearCache path: use actual pretext strategy name with mocked clearCache.
    strategies.pretext = fakeBulk("pretext");

    const deps = {
      strategies,
      waitForFonts: async () => {},
      waitForIdle: async () => {},
    };

    clearCacheMock.mockClear();
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render", "re-layout"],
        strategies: ["pretext"],
        warmup: 0,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "cold",
        sampleCostMsByKey: {
          "pretext-first-render-n2": 0.5,
          "pretext-re-layout-n2": 0.5,
        },
      },
      {},
      deps,
    );
    // One clear per cell prepare (two scenarios). Explicit sample costs skip
    // preflight measurement, so each timed prepare clears once.
    expect(clearCacheMock).toHaveBeenCalledTimes(2);

    clearCacheMock.mockClear();
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["pretext"],
        warmup: 0,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "warm",
        sampleCostMsByKey: { "pretext-first-render-n2": 0.5 },
      },
      {},
      deps,
    );
    expect(clearCacheMock).not.toHaveBeenCalled();
  });

  it("cold canvas prepareForTexts always allocates a fresh word-width Map", async () => {
    const a = await bulkCanvasStrategy.prepareForTexts(["alpha beta"], {
      font: "16px sans-serif",
    });
    const b = await bulkCanvasStrategy.prepareForTexts(["alpha beta"], {
      font: "16px sans-serif",
    });
    const heightsA = a.measureAll(200);
    const heightsB = b.measureAll(200);
    expect(heightsA).toEqual(heightsB);
    expect(heightsA.length).toBe(1);
    // Teardown of one instance must not break the other (separate Map / paragraphs).
    a.teardown?.();
    expect(b.measureAll(200)).toEqual(heightsB);
    expect(a.measureAll(200)).toEqual([]);
    b.teardown?.();
  });
});

