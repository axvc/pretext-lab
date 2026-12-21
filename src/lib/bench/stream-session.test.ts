import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { serializeRecord } from "./export";
import { STREAM_FRAME_BUDGET_MS, cumulativeStreamCost } from "./stream-sampling";
import { streamFixture } from "./stream-fixtures";
import {
  buildStreamPageRunRecord,
  runStreamSession,
  streamCellKey,
  type StreamCellResult,
  type StreamSessionDeps,
} from "./stream-session";
import type { StreamHandle, StreamStrategy } from "./strategies/stream-types";

function fakeStrategy(name: "pretext"): StreamStrategy {
  return {
    name,
    createStream: async () => {
      let height = 0;
      const handle: StreamHandle = {
        appendToken: () => {
          height += 12;
          return height;
        },
      };
      return handle;
    },
  };
}

/** Every now() call advances by `stepMs` after returning the current value. */
function steppingClock(stepMs: number): () => number {
  let t = 0;
  return () => {
    const current = t;
    t += stepMs;
    return current;
  };
}

describe("streamCellKey", () => {
  it("encodes strategy, chunk mode, and N", () => {
    expect(streamCellKey("pretext", "bpe-like", 100)).toBe("pretext-stream-bpe-100");
    expect(streamCellKey("pretext", "fixed", 50)).toBe("pretext-stream-fixed-50");
    expect(streamCellKey("dom", "bpe-like", 20)).toBe("dom-stream-bpe-20");
    expect(streamCellKey("canvas", "fixed", 40)).toBe("canvas-stream-fixed-40");
  });
});

describe("runStreamSession", () => {
  it("records one sample per token with indexes and cumulative cost", async () => {
    const tokenCount = 8;
    // Each sample wall is one clock step (t0 then t1 around measure).
    const stepMs = 2;
    const cells = await runStreamSession(
      {
        tokenCounts: [tokenCount],
        strategies: ["pretext"],
        chunkMode: "bpe-like",
        seed: 20261213,
        warmup: 0,
        maxDurationMs: 60_000,
        sampleCostMsByKey: { "pretext-stream-bpe-8": stepMs },
      },
      {},
      {
        strategies: { pretext: fakeStrategy("pretext") },
        now: steppingClock(stepMs),
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        clearCache: () => {},
      },
    );

    expect(cells).toHaveLength(1);
    const cell = cells[0]!;
    expect(cell.error).toBeNull();
    expect(cell.nSamples).toBe(tokenCount);
    expect(cell.samples).toHaveLength(tokenCount);
    expect(cell.tokenIndexes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(cell.cumulativeMs).toBe(cumulativeStreamCost(cell.samples));
    expect(cell.cumulativeMs).toBe(tokenCount * stepMs);
    expect(cell.frameBudgetExceedances).toBe(0);
    expect(cell.frameBudgetMs).toBe(STREAM_FRAME_BUDGET_MS);
    expect(cell.summary?.n).toBe(tokenCount);
    expect(cell.batchSize).toBe(1);
  });

  it("does not shift tokens when estimateTokenMs is null (zero clock)", async () => {
    const tokenCount = 6;
    const expected = streamFixture({
      tokenCount,
      seed: 20261213,
      mode: "bpe-like",
    }).tokens;
    expect(expected).toHaveLength(tokenCount);

    // First createStream is the untimed probe; second is the timed pass.
    let streamGeneration = 0;
    const measuredTokens: string[] = [];
    const strategy: StreamStrategy = {
      name: "pretext",
      createStream: async () => {
        const generation = streamGeneration;
        streamGeneration += 1;
        const handle: StreamHandle = {
          appendToken: (token: string) => {
            if (generation === 1) measuredTokens.push(token);
            return 12;
          },
        };
        return handle;
      },
    };

    const cells = await runStreamSession(
      {
        tokenCounts: [tokenCount],
        strategies: ["pretext"],
        chunkMode: "bpe-like",
        seed: 20261213,
        warmup: 0,
        maxDurationMs: 60_000,
        // No sampleCostMsByKey: zero clock makes probe median 0 → null estimate.
      },
      {},
      {
        strategies: { pretext: strategy },
        now: () => 0,
        waitForFonts: async () => {},
        waitForIdle: async () => {},
        clearCache: () => {},
      },
    );

    expect(cells).toHaveLength(1);
    const cell = cells[0]!;
    expect(cell.error).toBeNull();
    expect(cell.truncated).toBe(false);
    expect(cell.nSamples).toBe(tokenCount);
    expect(cell.samples).toHaveLength(tokenCount);
    expect(measuredTokens).toEqual(expected);
    expect(measuredTokens).not.toContain(undefined);
    expect(measuredTokens.every((t) => typeof t === "string")).toBe(true);
  });

  it("marks unavailable strategies instead of throwing the whole session", async () => {
    const cells = await runStreamSession(
      {
        tokenCounts: [10],
        strategies: ["dom"],
        maxDurationMs: 5_000,
      },
      {},
      {
        strategies: {},
        waitForFonts: async () => {},
        waitForIdle: async () => {},
      },
    );
    expect(cells).toHaveLength(1);
    expect(cells[0]!.error?.name).toBe("StrategyUnavailable");
  });
});

describe("buildStreamPageRunRecord", () => {
  const baseCell: StreamCellResult = {
    key: "pretext-stream-bpe-4",
    strategy: "pretext",
    chunkMode: "bpe-like",
    tokenCount: 4,
    setupMs: 0.5,
    batchSize: 1,
    samples: [1, 2, 20, 3],
    nSamples: 4,
    tokenIndexes: [0, 1, 2, 3],
    truncated: false,
    summary: {
      p50: 2.5,
      mean: 6.5,
      stdDev: 0,
      min: 1,
      max: 20,
      n: 4,
    },
    cumulativeMs: 26,
    frameBudgetExceedances: 1,
    frameBudgetMs: STREAM_FRAME_BUDGET_MS,
    error: null,
  };

  it("exports mode stream with fixture hash and schema-valid cells", () => {
    const record = buildStreamPageRunRecord({
      experiment: "04-streaming-harness",
      label: "unit",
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
      },
      cells: [baseCell],
    });

    expect(record.config.mode).toBe("stream");
    expect(record.config.tokenCounts).toEqual([4]);
    expect(record.config.frameBudgetMs).toBe(STREAM_FRAME_BUDGET_MS);
    expect(record.fixtures).toHaveLength(1);
    expect(record.fixtures[0]!.generator).toBe("streamFixture");
    expect(record.fixtures[0]!.hash.length).toBeGreaterThan(0);
    expect(record.cells[0]!.tokenIndexes).toEqual([0, 1, 2, 3]);
    expect(record.cells[0]!.cumulativeMs).toBe(26);
    expect(record.cells[0]!.frameBudgetExceedances).toBe(1);

    const parsed = parsePageRunRecord(record);
    expect(parsed.ok).toBe(true);
    expect(JSON.parse(serializeRecord(record)).config.mode).toBe("stream");
  });

  it("rejects a stream export missing tokenIndexes under the schema", () => {
    const record = buildStreamPageRunRecord({
      experiment: "04-streaming-harness",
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
      config: { tokenCounts: [4], strategies: ["pretext"], seed: 20261213 },
      cells: [baseCell],
    });
    const broken = {
      ...record,
      cells: record.cells.map(({ tokenIndexes: _drop, ...rest }) => rest),
    };
    const parsed = parsePageRunRecord(broken);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.join("\n")).toMatch(/tokenIndexes/);
  });
});

describe("stream session deps typing", () => {
  it("accepts a partial strategy map", () => {
    const deps: StreamSessionDeps = {
      strategies: { pretext: fakeStrategy("pretext") },
    };
    expect(deps.strategies?.pretext?.name).toBe("pretext");
  });
});
