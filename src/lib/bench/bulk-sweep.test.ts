import { describe, expect, it } from "vitest";
import {
  accumulateSweepCheckpoints,
  bulkSweepCellKey,
  bulkSweepCheckpointsForKMax,
  bulkSweepWidths,
  BULK_SWEEP_CELL_WALL_CAP_MS,
  BULK_SWEEP_CHECKPOINTS,
  BULK_SWEEP_K_MAX,
  BULK_SWEEP_WIDTH_MAX_PX,
  BULK_SWEEP_WIDTH_MIN_PX,
  buildBulkSweepPageRunRecord,
  runBulkSweepSession,
  type BulkSweepSessionDeps,
} from "./bulk-sweep";
import type { BulkStrategy } from "./strategies/bulk-types";
import { parsePageRunRecord, parseRunRecord } from "../results/schema";
import { wrapPageRecord } from "../results/store";

describe("bulkSweepWidths", () => {
  it("is deterministic for a seed", () => {
    const a = bulkSweepWidths({ seed: 20261213 });
    const b = bulkSweepWidths({ seed: 20261213 });
    expect(a).toEqual(b);
    expect(a).toHaveLength(BULK_SWEEP_K_MAX);
  });

  it("stays inside the pane range and avoids flat stretches", () => {
    const widths = bulkSweepWidths({ seed: 42, count: 60 });
    for (const w of widths) {
      expect(w).toBeGreaterThanOrEqual(BULK_SWEEP_WIDTH_MIN_PX);
      expect(w).toBeLessThanOrEqual(BULK_SWEEP_WIDTH_MAX_PX);
    }
    // Not the banned 600/480 alternation.
    let alternating = true;
    for (let i = 0; i < widths.length; i++) {
      const expected = i % 2 === 0 ? 600 : 480;
      if (widths[i] !== expected) {
        alternating = false;
        break;
      }
    }
    expect(alternating).toBe(false);
  });

  it("changes seed changes the sequence", () => {
    const a = bulkSweepWidths({ seed: 1 });
    const b = bulkSweepWidths({ seed: 2 });
    expect(a).not.toEqual(b);
  });
});

describe("accumulateSweepCheckpoints", () => {
  it("records prepare-only at K=0 and cumulative layouts", () => {
    const points = accumulateSweepCheckpoints({
      prepareMs: 10,
      layoutMs: [1, 2, 3, 4, 5],
      checkpoints: [0, 1, 3, 5],
    });
    expect(points).toEqual([
      { k: 0, cumulativeMs: 10 },
      { k: 1, cumulativeMs: 11 },
      { k: 3, cumulativeMs: 16 },
      { k: 5, cumulativeMs: 25 },
    ]);
  });

  it("uses the default checkpoint list", () => {
    const layoutMs = Array.from({ length: BULK_SWEEP_K_MAX }, () => 1);
    const points = accumulateSweepCheckpoints({ prepareMs: 5, layoutMs });
    expect(points.map((p) => p.k)).toEqual([...BULK_SWEEP_CHECKPOINTS]);
    expect(points[0]).toEqual({ k: 0, cumulativeMs: 5 });
    expect(points[points.length - 1]).toEqual({
      k: 60,
      cumulativeMs: 5 + 60,
    });
  });

  it("rejects short layout arrays", () => {
    expect(() =>
      accumulateSweepCheckpoints({
        prepareMs: 1,
        layoutMs: [1, 2],
        checkpoints: [0, 5],
      }),
    ).toThrow(/need 5 layout samples/);
  });
});

describe("bulkSweepCellKey", () => {
  it("encodes strategy, cache, and N", () => {
    expect(bulkSweepCellKey("pretext", 1000, "cold")).toBe("pretext-sweep-cold-n1000");
    expect(bulkSweepCellKey("canvas", 5000, "warm")).toBe("canvas-sweep-warm-n5000");
  });
});

describe("bulkSweepCheckpointsForKMax", () => {
  it("matches the default list at K_max=60", () => {
    expect(bulkSweepCheckpointsForKMax(60)).toEqual([...BULK_SWEEP_CHECKPOINTS]);
  });

  it("keeps 0 and K_max with interior defaults below K_max", () => {
    expect(bulkSweepCheckpointsForKMax(10)).toEqual([0, 1, 2, 3, 5, 8, 10]);
    expect(bulkSweepCheckpointsForKMax(5)).toEqual([0, 1, 2, 3, 5]);
    expect(bulkSweepCheckpointsForKMax(3)).toEqual([0, 1, 2, 3]);
  });
});

function fakeStrategy(name: "canvas" | "pretext", prepareMs: number, layoutMs: number): BulkStrategy {
  return {
    name,
    prepareForTexts: async () => ({
      prepareMs,
      measureAll: () => {
        return [layoutMs];
      },
      teardown: () => {},
    }),
  };
}

function countingStrategy(name: "canvas" | "pretext"): BulkStrategy & { prepareCount: number } {
  const strategy = {
    name,
    prepareCount: 0,
    prepareForTexts: async () => {
      strategy.prepareCount += 1;
      return {
        prepareMs: 10,
        measureAll: () => [1],
        teardown: () => {},
      };
    },
  };
  return strategy;
}

describe("runBulkSweepSession", () => {
  const deps: BulkSweepSessionDeps = {
    now: (() => {
      let t = 0;
      return () => {
        t += 1;
        return t;
      };
    })(),
    waitForFonts: async () => {},
    waitForIdle: async () => {},
    clearCache: () => {},
    strategies: {
      canvas: fakeStrategy("canvas", 20, 0),
      pretext: fakeStrategy("pretext", 40, 0),
    },
  };

  it("runs cold trials and fills every checkpoint", async () => {
    // measureAll walls come from injected now() (+1 per call).
    const cells = await runBulkSweepSession(
      {
        paragraphCounts: [2],
        strategies: ["canvas"],
        cacheState: "cold",
        trials: 3,
        kMax: 5,
        checkpoints: [0, 1, 2, 5],
        seed: 20261213,
        vocabularySize: 50,
        cooldownMs: 0,
      },
      {},
      deps,
    );
    expect(cells).toHaveLength(1);
    const cell = cells[0]!;
    expect(cell.error).toBeNull();
    expect(cell.key).toBe("canvas-sweep-cold-n2");
    expect(cell.prepareSamples).toHaveLength(3);
    expect(cell.checkpoints.map((c) => c.k)).toEqual([0, 1, 2, 5]);
    for (const cp of cell.checkpoints) {
      expect(cp.nSamples).toBe(3);
      expect(cp.summary?.n).toBe(3);
      expect(cp.summary?.p50).toBeGreaterThan(0);
    }
    // K=0 samples are prepareMs from the strategy (not the layout clock).
    expect(cell.checkpoints[0]!.samples).toEqual([20, 20, 20]);
  });

  it("warm path still produces checkpoint medians", async () => {
    const cells = await runBulkSweepSession(
      {
        paragraphCounts: [2],
        strategies: ["pretext"],
        cacheState: "warm",
        trials: 2,
        kMax: 3,
        checkpoints: [0, 1, 3],
        seed: 7,
        vocabularySize: 40,
      },
      {},
      deps,
    );
    expect(cells[0]!.error).toBeNull();
    expect(cells[0]!.cacheState).toBe("warm");
    expect(cells[0]!.checkpoints).toHaveLength(3);
  });

  it("runs warmup prepare passes without recording their samples", async () => {
    const canvas = countingStrategy("canvas");
    const cells = await runBulkSweepSession(
      {
        paragraphCounts: [2],
        strategies: ["canvas"],
        cacheState: "cold",
        warmup: 2,
        trials: 3,
        kMax: 3,
        checkpoints: [0, 1, 3],
        seed: 1,
        vocabularySize: 40,
        cooldownMs: 0,
      },
      {},
      {
        ...deps,
        strategies: { canvas, pretext: fakeStrategy("pretext", 40, 0) },
      },
    );
    expect(canvas.prepareCount).toBe(5);
    expect(cells[0]!.prepareSamples).toHaveLength(3);
    expect(cells[0]!.checkpoints.every((cp) => cp.nSamples === 3)).toBe(true);
  });

  it("preserves partial checkpoint samples on mid-cell failure with policySummary", async () => {
    let prepares = 0;
    const failing: BulkStrategy = {
      name: "canvas",
      prepareForTexts: async () => {
        prepares += 1;
        if (prepares > 1) {
          throw new Error("forced mid-cell failure");
        }
        return {
          prepareMs: 12,
          measureAll: () => [1],
          teardown: () => {},
        };
      },
    };
    const cells = await runBulkSweepSession(
      {
        paragraphCounts: [2],
        strategies: ["canvas"],
        cacheState: "cold",
        trials: 3,
        kMax: 3,
        checkpoints: [0, 1, 3],
        seed: 3,
        vocabularySize: 40,
        cooldownMs: 0,
      },
      {},
      {
        ...deps,
        strategies: { canvas: failing, pretext: fakeStrategy("pretext", 40, 0) },
      },
    );
    const cell = cells[0]!;
    expect(cell.error).not.toBeNull();
    expect(cell.prepareSamples).toEqual([12]);
    expect(cell.prepareSummary).not.toBeNull();
    expect(cell.prepareSummary).not.toHaveProperty("p95");
    expect(cell.prepareSummary).not.toHaveProperty("p99");
    expect(cell.checkpoints[0]!.samples).toEqual([12]);
    expect(cell.checkpoints[0]!.summary).not.toBeNull();
    expect(cell.checkpoints[0]!.summary).not.toHaveProperty("p95");

    const record = buildBulkSweepPageRunRecord({
      experiment: "02-bulk-sweep",
      startedAt: new Date("2026-12-24T00:00:00.000Z"),
      finishedAt: new Date("2026-12-24T00:01:00.000Z"),
      env: {
        userAgent: "test",
        browserName: "chrome",
        timerPrecisionMs: 0.1,
        crossOriginIsolated: true,
        devicePixelRatio: 2,
        hardwareConcurrency: 8,
      },
      config: {
        paragraphCounts: [2],
        strategies: ["canvas"],
        cacheState: "cold",
        trials: 3,
        kMax: 3,
        checkpoints: [0, 1, 3],
        seed: 3,
        vocabularySize: 40,
      },
      cells,
    });
    expect(record.config.maxDurationMs).toBe(BULK_SWEEP_CELL_WALL_CAP_MS);
    const parsed = parsePageRunRecord(record);
    expect(parsed.ok).toBe(true);
  });
});

describe("buildBulkSweepPageRunRecord", () => {
  it("writes mode bulk-sweep and schema-compatible cells", async () => {
    const deps: BulkSweepSessionDeps = {
      now: (() => {
        let t = 100;
        return () => {
          t += 2;
          return t;
        };
      })(),
      waitForFonts: async () => {},
      waitForIdle: async () => {},
      clearCache: () => {},
      strategies: {
        canvas: fakeStrategy("canvas", 10, 0),
        pretext: fakeStrategy("pretext", 30, 0),
      },
    };
    const config = {
      paragraphCounts: [2],
      strategies: ["canvas", "pretext"] as const,
      cacheState: "cold" as const,
      trials: 2,
      kMax: 3,
      checkpoints: [0, 1, 3],
      seed: 20261213,
      vocabularySize: 40,
    };
    const cells = await runBulkSweepSession({ ...config, strategies: [...config.strategies] }, {}, deps);
    const record = buildBulkSweepPageRunRecord({
      experiment: "02-bulk-sweep",
      label: "test",
      startedAt: new Date("2026-12-24T00:00:00.000Z"),
      finishedAt: new Date("2026-12-24T00:01:00.000Z"),
      env: {
        userAgent: "test",
        browserName: "chrome",
        timerPrecisionMs: 0.1,
        crossOriginIsolated: true,
        devicePixelRatio: 2,
        hardwareConcurrency: 8,
      },
      config: { ...config, strategies: [...config.strategies] },
      cells,
    });

    expect(record.config.mode).toBe("bulk-sweep");
    expect(record.config.seed).toBe(20261213);
    expect(record.config.checkpoints).toEqual([0, 1, 3]);
    expect(record.cells).toHaveLength(2);
    for (const cell of record.cells) {
      expect(cell.scenario).toBe("re-layout");
      expect(cell.nSamples).toBe(cell.samples.length);
      expect(cell.error === null).toBe(cell.summary !== null);
      expect(cell.checkpoints.map((c) => c.k)).toEqual([0, 1, 3]);
    }

    const wrapped = wrapPageRecord({
      page: record as never,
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
        gitSha: "abc1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        gitDirty: false,
        branch: "main",
        buildMode: "prod",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/bench/bulk-sweep",
      },
      campaignId: "smoke-bulk-sweep-test",
      canary: { cell: "canvas-first-render-n100-canaryx1000", startP50: 20, endP50: 21 },
      notes: "mode=bulk-sweep",
    });
    const parsed = parseRunRecord(wrapped);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.page.config.mode).toBe("bulk-sweep");
      expect(parsed.value.page.experiment).toBe("02-bulk-sweep");
      expect(parsed.value.host.idleGate).not.toHaveProperty("otherCpuProcesses");
    }
  });
});
