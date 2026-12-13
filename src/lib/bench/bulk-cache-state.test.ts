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

import {
  applyBulkCacheState,
  bulkPrepareOpts,
  preWarmBulkStrategy,
  runBulkSession,
} from "./bulk-session";
import { bulkCanvasStrategy } from "./strategies/bulk-canvas";
import { bulkPretextStrategy } from "./strategies/bulk-pretext";
import type { BulkStrategy, BulkStrategyName } from "./strategies/bulk-types";
import { BULK_STRATEGY_NAMES } from "./strategies/bulk-types";

function installCanvas2dStub(onMeasure?: (text: string) => void) {
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => {
        onMeasure?.(text);
        return { width: text.length * 8 };
      },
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

function fakeBulk(
  name: BulkStrategyName,
  hooks?: {
    onPrepare?: () => void;
    onMeasureAll?: (widthPx: number) => void;
    onTeardown?: () => void;
  },
): BulkStrategy {
  return {
    name,
    prepareForTexts: async (texts) => {
      hooks?.onPrepare?.();
      return {
        prepareMs: 1,
        measureAll: (widthPx) => {
          hooks?.onMeasureAll?.(widthPx);
          return texts.map((_, i) => widthPx + i);
        },
        teardown: () => hooks?.onTeardown?.(),
      };
    },
  };
}

beforeEach(() => {
  clearCacheMock.mockClear();
  installCanvas2dStub();
});

describe("applyBulkCacheState / bulkPrepareOpts", () => {
  it("clears only for cold pretext", () => {
    const spy = vi.fn();
    applyBulkCacheState("pretext", "cold", { clearCache: spy });
    applyBulkCacheState("pretext", "warm", { clearCache: spy });
    applyBulkCacheState("canvas", "cold", { clearCache: spy });
    applyBulkCacheState("dom-batched", "cold", { clearCache: spy });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("passes wordWidths only for warm canvas", () => {
    const map = new Map<string, number>([["a", 1]]);
    expect(
      bulkPrepareOpts({
        strategyName: "canvas",
        cacheState: "warm",
        font: "16px x",
        scenario: "first-render",
        warmCanvasWordWidths: map,
      }).wordWidths,
    ).toBe(map);
    expect(
      bulkPrepareOpts({
        strategyName: "canvas",
        cacheState: "cold",
        font: "16px x",
        scenario: "first-render",
        warmCanvasWordWidths: map,
      }).wordWidths,
    ).toBeUndefined();
    expect(
      bulkPrepareOpts({
        strategyName: "pretext",
        cacheState: "warm",
        font: "16px x",
        scenario: "first-render",
        warmCanvasWordWidths: map,
      }).wordWidths,
    ).toBeUndefined();
  });
});

describe("preWarmBulkStrategy (AXV-629)", () => {
  it("is a no-op for cold (no prepare)", async () => {
    const onPrepare = vi.fn();
    await preWarmBulkStrategy({
      strategyName: "pretext",
      cacheState: "cold",
      texts: ["hello"],
      font: "16px sans-serif",
      scenario: "first-render",
      widthPx: 600,
      strategy: fakeBulk("pretext", { onPrepare }),
    });
    expect(onPrepare).not.toHaveBeenCalled();
  });

  it("warms pretext with prepare+teardown and does not clearCache", async () => {
    const onPrepare = vi.fn();
    const onTeardown = vi.fn();
    clearCacheMock.mockClear();
    await preWarmBulkStrategy({
      strategyName: "pretext",
      cacheState: "warm",
      texts: ["hello world"],
      font: "16px sans-serif",
      scenario: "first-render",
      widthPx: 600,
      strategy: fakeBulk("pretext", { onPrepare, onTeardown }),
    });
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onTeardown).toHaveBeenCalledTimes(1);
    expect(clearCacheMock).not.toHaveBeenCalled();
  });

  it("warms canvas into a reusable Map and keeps it after teardown", async () => {
    const measureCalls: string[] = [];
    installCanvas2dStub((text) => measureCalls.push(text));
    const map = await preWarmBulkStrategy({
      strategyName: "canvas",
      cacheState: "warm",
      texts: ["alpha beta"],
      font: "16px sans-serif",
      scenario: "first-render",
      widthPx: 600,
      strategy: bulkCanvasStrategy,
    });
    expect(map).toBeInstanceOf(Map);
    expect(map!.has("alpha")).toBe(true);
    expect(map!.has("beta")).toBe(true);
    const afterWarm = measureCalls.filter((t) => t === "alpha" || t === "beta").length;
    expect(afterWarm).toBe(2);

    // Timed prepare with shared Map must not re-measure those words.
    measureCalls.length = 0;
    const prepared = await bulkCanvasStrategy.prepareForTexts(["alpha beta"], {
      font: "16px sans-serif",
      wordWidths: map,
    });
    const timedWordCalls = measureCalls.filter((t) => t === "alpha" || t === "beta");
    expect(timedWordCalls).toEqual([]);
    prepared.teardown?.();
    // Shared map survives teardown.
    expect(map!.has("alpha")).toBe(true);
  });

  it("warms DOM with prepare + measureAll(600) + teardown", async () => {
    const onPrepare = vi.fn();
    const onMeasureAll = vi.fn();
    const onTeardown = vi.fn();
    await preWarmBulkStrategy({
      strategyName: "dom-batched",
      cacheState: "warm",
      texts: ["a", "b"],
      font: "16px sans-serif",
      scenario: "first-render",
      widthPx: 600,
      strategy: fakeBulk("dom-batched", { onPrepare, onMeasureAll, onTeardown }),
    });
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onMeasureAll).toHaveBeenCalledWith(600);
    expect(onTeardown).toHaveBeenCalledTimes(1);
  });
});

describe("runBulkSession cold vs warm (AXV-629)", () => {
  it("cold clears Pretext before each timed prepare; warm never clears and pre-warms", async () => {
    const prepareCounts = { pretext: 0 };
    const strategies = Object.fromEntries(
      BULK_STRATEGY_NAMES.map((name) => [
        name,
        fakeBulk(name, {
          onPrepare: () => {
            if (name === "pretext") prepareCounts.pretext += 1;
          },
        }),
      ]),
    ) as Record<BulkStrategyName, BulkStrategy>;

    const deps = {
      strategies,
      waitForFonts: async () => {},
      waitForIdle: async () => {},
    };

    clearCacheMock.mockClear();
    prepareCounts.pretext = 0;
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["pretext"],
        warmup: 0,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "cold",
        sampleCostMsByKey: { "pretext-first-render-n2": 0.5 },
      },
      {},
      deps,
    );
    expect(clearCacheMock).toHaveBeenCalledTimes(1);
    expect(prepareCounts.pretext).toBe(1); // timed only; no warm pass

    clearCacheMock.mockClear();
    prepareCounts.pretext = 0;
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
    expect(prepareCounts.pretext).toBe(2); // untimed warm + timed prepare
  });

  it("warm canvas reuses pre-warmed Map so timed prepare skips measureText for cached words", async () => {
    const measureCalls: string[] = [];
    installCanvas2dStub((text) => measureCalls.push(text));
    const wordMeasures = () => measureCalls.filter((t) => t !== " ");

    const canvasDeps = {
      strategies: {
        ...Object.fromEntries(BULK_STRATEGY_NAMES.map((n) => [n, fakeBulk(n)])),
        canvas: bulkCanvasStrategy,
      } as Record<BulkStrategyName, BulkStrategy>,
      waitForFonts: async () => {},
      waitForIdle: async () => {},
    };
    const base = {
      paragraphCounts: [1] as number[],
      scenarios: ["first-render" as const],
      strategies: ["canvas" as const],
      warmup: 0,
      iterations: 1,
      maxDurationMs: 30_000,
      sampleCostMsByKey: { "canvas-first-render-n1": 0.5 },
      seed: 1,
      vocabularySize: 8,
      identical: true,
    };

    measureCalls.length = 0;
    await runBulkSession({ ...base, cacheState: "cold" }, {}, canvasDeps);
    const coldWords = wordMeasures();
    expect(coldWords.length).toBeGreaterThan(0);

    measureCalls.length = 0;
    await runBulkSession({ ...base, cacheState: "warm" }, {}, canvasDeps);
    const warmWords = wordMeasures();
    // Warm: words measured only in the untimed pre-warm; timed prepare hits the Map.
    // Same distinct-word fill as cold, not a second full fill.
    expect(warmWords.length).toBe(coldWords.length);
    expect(new Set(warmWords)).toEqual(new Set(coldWords));
  });

  it("warm DOM runs an untimed warming measureAll; cold does not", async () => {
    const measureAllCalls: number[] = [];
    const strategies = {
      ...Object.fromEntries(BULK_STRATEGY_NAMES.map((n) => [n, fakeBulk(n)])),
      "dom-batched": fakeBulk("dom-batched", {
        onMeasureAll: (w) => measureAllCalls.push(w),
      }),
    } as Record<BulkStrategyName, BulkStrategy>;

    const deps = {
      strategies,
      waitForFonts: async () => {},
      waitForIdle: async () => {},
    };

    measureAllCalls.length = 0;
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["dom-batched"],
        warmup: 0,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "cold",
        sampleCostMsByKey: { "dom-batched-first-render-n2": 0.5 },
      },
      {},
      deps,
    );
    // Cold: only timed samples (2 iterations), no pre-warm measureAll.
    expect(measureAllCalls.filter((w) => w === 600).length).toBe(2);

    measureAllCalls.length = 0;
    await runBulkSession(
      {
        paragraphCounts: [2],
        scenarios: ["first-render"],
        strategies: ["dom-batched"],
        warmup: 0,
        iterations: 2,
        maxDurationMs: 30_000,
        cacheState: "warm",
        sampleCostMsByKey: { "dom-batched-first-render-n2": 0.5 },
      },
      {},
      deps,
    );
    // Warm: 1 untimed pre-warm measureAll(600) + 2 timed samples.
    expect(measureAllCalls.filter((w) => w === 600).length).toBe(3);
  });

  it("cold canvas allocate independent Maps; shared Map is not used", async () => {
    const a = await bulkCanvasStrategy.prepareForTexts(["alpha beta"], {
      font: "16px sans-serif",
    });
    const b = await bulkCanvasStrategy.prepareForTexts(["alpha beta"], {
      font: "16px sans-serif",
    });
    const heightsA = a.measureAll(200);
    a.teardown?.();
    expect(b.measureAll(200)).toEqual(heightsA);
    expect(a.measureAll(200)).toEqual([]);
    b.teardown?.();
  });
});

describe("warm pretext integration with real clearCache mock", () => {
  it("warm session pre-warms real pretext strategy without clearCache", async () => {
    installCanvas2dStub();
    clearCacheMock.mockClear();
    const cells = await runBulkSession(
      {
        paragraphCounts: [1],
        scenarios: ["first-render"],
        strategies: ["pretext"],
        warmup: 0,
        iterations: 1,
        maxDurationMs: 30_000,
        cacheState: "warm",
        sampleCostMsByKey: { "pretext-first-render-n1": 0.5 },
        seed: 1,
        vocabularySize: 8,
      },
      {},
      {
        strategies: {
          ...Object.fromEntries(
            BULK_STRATEGY_NAMES.map((n) => [n, fakeBulk(n)]),
          ),
          pretext: bulkPretextStrategy,
        } as Record<BulkStrategyName, BulkStrategy>,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
      },
    );
    expect(cells[0]!.error).toBeNull();
    expect(cells[0]!.cacheState).toBe("warm");
    expect(clearCacheMock).not.toHaveBeenCalled();
  });
});
