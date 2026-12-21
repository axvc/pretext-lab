import { clearCache } from "@chenglou/pretext";
import {
  assessCellBudget,
  type CellBudgetAssessment,
} from "./budget";
import { collectPageEnv, type PageEnv } from "./env";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX, ensureBenchFont } from "./font";
import { runBench } from "./run-bench";
import { waitForFonts, waitForIdle, errorMessage } from "./session";
import {
  STREAM_BATCH_SIZE,
  STREAM_CELL_WALL_CAP_MS,
  STREAM_FRAME_BUDGET_MS,
  countFrameBudgetExceedances,
  cumulativeStreamCost,
  resolveStreamDurationBudget,
  streamTokenIndexes,
} from "./stream-sampling";
import {
  STREAM_FIXTURE_DEFAULTS,
  streamFixture,
  type StreamChunkMode,
  type StreamFixtureExport,
} from "./stream-fixtures";
import { summarize } from "./summarize";
import { streamCanvasStrategy } from "./strategies/stream-canvas";
import { streamDomStrategy } from "./strategies/stream-dom";
import { clearStreamPretextCache, streamPretextStrategy } from "./strategies/stream-pretext";
import type {
  StreamHandle,
  StreamStrategy,
  StreamStrategyName,
} from "./strategies/stream-types";
import { STREAM_STRATEGY_NAMES } from "./strategies/stream-types";
import type { BenchSummary } from "./types";
import { policySummary } from "../results/policy";

export const streamStrategyMap: Partial<Record<StreamStrategyName, StreamStrategy>> = {
  dom: streamDomStrategy,
  canvas: streamCanvasStrategy,
  pretext: streamPretextStrategy,
};

export type StreamCellKey = string;

export function streamCellKey(
  strategy: StreamStrategyName,
  chunkMode: StreamChunkMode,
  tokenCount: number,
): StreamCellKey {
  const modeTag = chunkMode === "fixed" ? "fixed" : "bpe";
  return `${strategy}-stream-${modeTag}-${tokenCount}`;
}

export type StreamCellResult = {
  key: StreamCellKey;
  strategy: StreamStrategyName;
  chunkMode: StreamChunkMode;
  tokenCount: number;
  setupMs: number | null;
  batchSize: typeof STREAM_BATCH_SIZE;
  /** Per-token append+layout walls; samples[i] is token index i. */
  samples: number[];
  nSamples: number;
  /** 0-based token indexes parallel to samples. */
  tokenIndexes: number[];
  truncated: boolean;
  summary: BenchSummary | null;
  /** Sum of per-token samples (ms). */
  cumulativeMs: number | null;
  /** Tokens slower than STREAM_FRAME_BUDGET_MS. */
  frameBudgetExceedances: number | null;
  frameBudgetMs: number;
  error: { name: string; message: string } | null;
  budget?: CellBudgetAssessment;
};

export type StreamSessionConfig = {
  /** Stream lengths N (token counts). Default [100]. */
  tokenCounts?: number[];
  strategies?: StreamStrategyName[];
  /** BPE-like or fixed-chunk control. Default bpe-like. */
  chunkMode?: StreamChunkMode;
  /** Fixed-mode slice length. Ignored for bpe-like. Default 4. */
  fixedChunkSize?: number;
  widthPx?: number;
  warmup?: number;
  /** Override timed-loop budget. Omit to let resolveStreamDurationBudget decide. */
  maxDurationMs?: number;
  cooldownMs?: number;
  font?: string;
  seed?: number;
  allowTruncation?: boolean;
  /** Explicit per-token costs (ms) keyed by cell key. Tests / runner only. */
  sampleCostMsByKey?: Record<string, number>;
};

export type StreamSessionHooks = {
  onCellStart?: (key: string) => void;
  onCellDone?: (key: string) => void;
  onBudget?: (assessment: CellBudgetAssessment) => void;
};

export type StreamSessionDeps = {
  strategies?: Partial<Record<StreamStrategyName, StreamStrategy>>;
  now?: () => number;
  waitForFonts?: () => Promise<void>;
  waitForIdle?: () => Promise<void>;
  clearCache?: () => void;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultConfig(partial: StreamSessionConfig): Required<
  Pick<
    StreamSessionConfig,
    | "tokenCounts"
    | "strategies"
    | "chunkMode"
    | "fixedChunkSize"
    | "widthPx"
    | "warmup"
    | "cooldownMs"
    | "font"
    | "seed"
    | "allowTruncation"
  >
> &
  Pick<StreamSessionConfig, "maxDurationMs" | "sampleCostMsByKey"> {
  const tokenCounts = partial.tokenCounts?.length
    ? [...partial.tokenCounts]
    : [100];
  for (const n of tokenCounts) {
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`stream session: tokenCounts must be positive integers, got ${n}`);
    }
  }
  const strategies = partial.strategies?.length
    ? [...partial.strategies]
    : [...STREAM_STRATEGY_NAMES];
  return {
    tokenCounts,
    strategies,
    chunkMode: partial.chunkMode ?? STREAM_FIXTURE_DEFAULTS.mode,
    fixedChunkSize: partial.fixedChunkSize ?? STREAM_FIXTURE_DEFAULTS.fixedChunkSize,
    widthPx: partial.widthPx ?? 600,
    warmup: partial.warmup ?? 0,
    maxDurationMs: partial.maxDurationMs,
    cooldownMs: partial.cooldownMs ?? 0,
    font: partial.font ?? BENCH_FONT,
    seed: partial.seed ?? STREAM_FIXTURE_DEFAULTS.seed,
    allowTruncation: partial.allowTruncation ?? true,
    sampleCostMsByKey: partial.sampleCostMsByKey,
  };
}

function applyColdCache(
  strategyName: StreamStrategyName,
  clear: () => void,
): void {
  if (strategyName === "pretext") {
    clearStreamPretextCache(clear);
  }
}

/**
 * Estimate one token's wall cost from a short untimed probe on a fresh stream.
 * Returns null when the cost cannot be verified.
 */
async function estimateTokenMs(input: {
  strategy: StreamStrategy;
  strategyName: StreamStrategyName;
  tokens: readonly string[];
  font: string;
  widthPx: number;
  warmup: number;
  explicit?: number;
  now: () => number;
  clearCache: () => void;
}): Promise<number | null> {
  if (input.explicit !== undefined) {
    if (!Number.isFinite(input.explicit) || input.explicit <= 0) return null;
    return input.explicit;
  }

  const probeCount = Math.min(
    Math.max(input.warmup, 8),
    Math.max(1, input.tokens.length),
  );
  applyColdCache(input.strategyName, input.clearCache);
  const handle = await input.strategy.createStream({
    font: input.font,
    widthPx: input.widthPx,
  });
  try {
    const walls: number[] = [];
    for (let i = 0; i < probeCount; i++) {
      const token = input.tokens[i]!;
      const t0 = input.now();
      handle.appendToken(token);
      walls.push(input.now() - t0);
    }
    const sorted = [...walls].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 1
        ? sorted[mid]!
        : (sorted[mid - 1]! + sorted[mid]!) / 2;
    return Number.isFinite(median) && median > 0 ? median : null;
  } finally {
    handle.teardown?.();
  }
}

async function runOneStreamCell(
  strategyName: StreamStrategyName,
  tokenCount: number,
  config: ReturnType<typeof defaultConfig>,
  hooks: StreamSessionHooks,
  deps: StreamSessionDeps,
): Promise<StreamCellResult> {
  const strategies = deps.strategies ?? streamStrategyMap;
  const now = deps.now ?? (() => performance.now());
  const clear = deps.clearCache ?? clearCache;
  const chunkMode = config.chunkMode;
  const key = streamCellKey(strategyName, chunkMode, tokenCount);

  hooks.onCellStart?.(key);

  const fixture = streamFixture({
    seed: config.seed,
    mode: chunkMode,
    fixedChunkSize: config.fixedChunkSize,
    tokenCount,
  });
  const tokens = fixture.tokens;

  const strategy = strategies[strategyName];
  if (!strategy) {
    return {
      key,
      strategy: strategyName,
      chunkMode,
      tokenCount,
      setupMs: null,
      batchSize: STREAM_BATCH_SIZE,
      samples: [],
      nSamples: 0,
      tokenIndexes: [],
      truncated: false,
      summary: null,
      cumulativeMs: null,
      frameBudgetExceedances: null,
      frameBudgetMs: STREAM_FRAME_BUDGET_MS,
      error: {
        name: "StrategyUnavailable",
        message: `stream strategy "${strategyName}" is not installed (see AXV-800)`,
      },
    };
  }

  let handle: StreamHandle | null = null;
  try {
    const estimatedTokenMs = await estimateTokenMs({
      strategy,
      strategyName,
      tokens,
      font: config.font,
      widthPx: config.widthPx,
      warmup: config.warmup,
      explicit: config.sampleCostMsByKey?.[key],
      now,
      clearCache: clear,
    });

    const plannedMaxDurationMs = resolveStreamDurationBudget({
      tokenCount,
      estimatedTokenMs,
      overrideMs: config.maxDurationMs,
    });

    const budget = assessCellBudget({
      key,
      requestedN: tokenCount,
      maxDurationMs: plannedMaxDurationMs,
      sampleMs: estimatedTokenMs,
    });
    hooks.onBudget?.(budget);

    if (budget.requiresAllowTruncation && config.allowTruncation === false) {
      throw new Error(
        budget.warning ??
          `cell budget cannot proceed for n=${tokenCount} inside maxDurationMs=${plannedMaxDurationMs}`,
      );
    }

    // Fresh stream for the timed pass (estimate used its own handle).
    applyColdCache(strategyName, clear);
    const setupT0 = now();
    handle = await strategy.createStream({
      font: config.font,
      widthPx: config.widthPx,
    });
    const setupMs = now() - setupT0;

    let tokenIndex = 0;
    const wallStart = now();

    // When the probe cost is unknown (coarse timer → median 0), do not let
    // runBench call measure() for its internal estimate: that would append
    // tokens[0] before the timed loop and shift every sample by one.
    // An empty estimateBatchWallMs skips that path and leaves sampleMs null.
    const runBenchCostOpts =
      estimatedTokenMs != null
        ? { sampleCostMs: estimatedTokenMs }
        : { estimateBatchWallMs: [] as number[] };

    const { timings, truncated, budget: loopBudget } = await runBench(
      {
        measure: () => {
          if (tokenIndex >= tokens.length) {
            throw new Error(
              `stream cell ${key}: measure called past end of stream ` +
                `(tokenIndex=${tokenIndex}, tokenCount=${tokens.length})`,
            );
          }
          const token = tokens[tokenIndex]!;
          tokenIndex += 1;
          return handle!.appendToken(token);
        },
        teardown: () => {
          handle?.teardown?.();
          handle = null;
        },
      },
      {
        warmup: 0,
        iterations: tokenCount,
        batchSize: STREAM_BATCH_SIZE,
        maxDurationMs: plannedMaxDurationMs,
        allowTruncation: true,
        ...runBenchCostOpts,
        cellKey: key,
        now,
        yieldBetweenSamples: true,
        shouldStopWall: () => now() - wallStart >= STREAM_CELL_WALL_CAP_MS,
      },
    );

    const cumulativeMs = cumulativeStreamCost(timings);
    const frameBudgetExceedances = countFrameBudgetExceedances(timings);
    const summary =
      timings.length > 0
        ? policySummary(summarize(timings), truncated)
        : null;

    return {
      key,
      strategy: strategyName,
      chunkMode,
      tokenCount,
      setupMs,
      batchSize: STREAM_BATCH_SIZE,
      samples: timings,
      nSamples: timings.length,
      tokenIndexes: streamTokenIndexes(timings.length),
      truncated,
      summary,
      cumulativeMs,
      frameBudgetExceedances,
      frameBudgetMs: STREAM_FRAME_BUDGET_MS,
      error: null,
      budget: loopBudget ?? budget,
    };
  } catch (error) {
    return {
      key,
      strategy: strategyName,
      chunkMode,
      tokenCount,
      setupMs: null,
      batchSize: STREAM_BATCH_SIZE,
      samples: [],
      nSamples: 0,
      tokenIndexes: [],
      truncated: false,
      summary: null,
      cumulativeMs: null,
      frameBudgetExceedances: null,
      frameBudgetMs: STREAM_FRAME_BUDGET_MS,
      error: { name: error instanceof Error ? error.name : "Error", message: errorMessage(error) },
    };
  } finally {
    handle?.teardown?.();
  }
}

/**
 * Strategy × tokenCount stream session. batchSize is always 1.
 * One sample = append one token + recompute bubble height.
 */
export async function runStreamSession(
  partial: StreamSessionConfig = {},
  hooks: StreamSessionHooks = {},
  deps: StreamSessionDeps = {},
): Promise<StreamCellResult[]> {
  const config = defaultConfig(partial);
  await (deps.waitForFonts ?? waitForFonts)();
  await (deps.waitForIdle ?? waitForIdle)();

  const cells: StreamCellResult[] = [];
  for (const strategyName of config.strategies) {
    for (const tokenCount of config.tokenCounts) {
      const cell = await runOneStreamCell(strategyName, tokenCount, config, hooks, deps);
      cells.push(cell);
      hooks.onCellDone?.(cell.key);
      if (config.cooldownMs > 0) await sleep(config.cooldownMs);
    }
  }
  return cells;
}

export type StreamPageRunRecord = {
  schemaVersion: 1;
  experiment: string;
  label: string | null;
  startedAt: string;
  finishedAt: string;
  env: PageEnv;
  config: {
    widthPx: number;
    font: string;
    lineHeightPx: number;
    warmup: number;
    /** Token count used as iterations for the largest cell in the plan. */
    iterations: number;
    batchSize: typeof STREAM_BATCH_SIZE;
    maxDurationMs: number;
    cooldownMs: number;
    /** Kept for Article 1 compatibility; empty for pure stream records. */
    lengths: number[];
    tokenCounts: number[];
    chunkMode: StreamChunkMode;
    fixedChunkSize: number | null;
    strategyOrder: StreamStrategyName[];
    seed: number;
    frameBudgetMs: number;
    mode: "stream";
  };
  fixtures: StreamFixtureExport[];
  cells: Array<{
    key: string;
    strategy: StreamStrategyName;
    input: { fixtureId: string; tokenCount: number };
    scenario: "single";
    setupMs: number | null;
    batchSize: typeof STREAM_BATCH_SIZE;
    samples: number[];
    nSamples: number;
    /** 0-based token position for each sample. */
    tokenIndexes: number[];
    truncated: boolean;
    summary: BenchSummary | null;
    cumulativeMs: number | null;
    frameBudgetExceedances: number | null;
    frameBudgetMs: number;
    error: { name: string; message: string } | null;
    budget?: CellBudgetAssessment;
  }>;
};

export function buildStreamPageRunRecord(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  env: PageEnv;
  config: StreamSessionConfig;
  cells: StreamCellResult[];
}): StreamPageRunRecord {
  const cfg = defaultConfig(input.config);
  const maxTokens = Math.max(...cfg.tokenCounts);

  const fixtures = cfg.tokenCounts.map((tokenCount) =>
    streamFixture({
      seed: cfg.seed,
      mode: cfg.chunkMode,
      fixedChunkSize: cfg.fixedChunkSize,
      tokenCount,
    }).exportMeta,
  );

  return {
    schemaVersion: 1,
    experiment: input.experiment,
    label: input.label ?? null,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    env: input.env,
    config: {
      widthPx: cfg.widthPx,
      font: cfg.font,
      lineHeightPx: BENCH_LINE_HEIGHT_PX,
      warmup: cfg.warmup,
      iterations: maxTokens,
      batchSize: STREAM_BATCH_SIZE,
      maxDurationMs: resolveStreamDurationBudget({
        tokenCount: maxTokens,
        estimatedTokenMs: null,
        overrideMs: cfg.maxDurationMs,
      }),
      cooldownMs: cfg.cooldownMs,
      lengths: [],
      tokenCounts: [...cfg.tokenCounts],
      chunkMode: cfg.chunkMode,
      fixedChunkSize: cfg.chunkMode === "fixed" ? cfg.fixedChunkSize : null,
      strategyOrder: [...cfg.strategies],
      seed: cfg.seed,
      frameBudgetMs: STREAM_FRAME_BUDGET_MS,
      mode: "stream",
    },
    fixtures,
    cells: input.cells.map((cell) => {
      const fixture = fixtures.find((f) => f.params.tokenCount === cell.tokenCount);
      return {
        key: cell.key,
        strategy: cell.strategy,
        input: {
          fixtureId: fixture?.id ?? streamCellKey(cell.strategy, cell.chunkMode, cell.tokenCount),
          tokenCount: cell.tokenCount,
        },
        scenario: "single" as const,
        setupMs: cell.setupMs,
        batchSize: STREAM_BATCH_SIZE,
        samples: cell.samples,
        nSamples: cell.nSamples,
        tokenIndexes: cell.tokenIndexes,
        truncated: cell.truncated,
        summary: cell.summary,
        cumulativeMs: cell.cumulativeMs,
        frameBudgetExceedances: cell.frameBudgetExceedances,
        frameBudgetMs: cell.frameBudgetMs,
        error: cell.error,
        ...(cell.budget ? { budget: cell.budget } : {}),
      };
    }),
  };
}

/** Convenience for harness pages that already collected env. */
export function buildStreamPageRunRecordFromEnv(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  config: StreamSessionConfig;
  cells: StreamCellResult[];
}): StreamPageRunRecord {
  return buildStreamPageRunRecord({
    ...input,
    env: collectPageEnv(),
  });
}

export type StreamHeightProbeResult = {
  tokenCount: number;
  widthPx: number;
  seed: number;
  chunkMode: StreamChunkMode;
  /** Final bubble height after the last token, per strategy. */
  heights: Record<StreamStrategyName, number>;
  /** max(heights) - min(heights) after the last token. */
  spreadPx: number;
  /**
   * Height after every token `0..N-1`, per strategy. Same length as
   * `perTokenSpreadPx`. Lets callers catch mid-stream divergences that later
   * converge at the final height.
   */
  heightSeries: Record<StreamStrategyName, number[]>;
  /** Per-token max-min across the three strategies. */
  perTokenSpreadPx: number[];
  /** max(perTokenSpreadPx). */
  maxPerTokenSpreadPx: number;
};

export type StreamHeightProbeOpts = {
  tokenCount?: number;
  widthPx?: number;
  seed?: number;
  chunkMode?: StreamChunkMode;
  fixedChunkSize?: number;
  font?: string;
  /**
   * When set, stream these tokens instead of generating a fixture. Useful for
   * narrow-width emergency-break cases with explicit long words.
   */
  tokens?: readonly string[];
};

/**
 * Correctness probe for e2e: stream the same tokens through DOM, Canvas, and
 * Pretext and return both final and per-token bubble heights. Callers assert
 * the three series agree within a small tolerance under Inter 4.1.
 */
export async function probeStreamHeights(
  opts?: StreamHeightProbeOpts,
): Promise<StreamHeightProbeResult> {
  const widthPx = opts?.widthPx ?? 600;
  const seed = opts?.seed ?? STREAM_FIXTURE_DEFAULTS.seed;
  const chunkMode = opts?.chunkMode ?? STREAM_FIXTURE_DEFAULTS.mode;
  const fixedChunkSize = opts?.fixedChunkSize ?? STREAM_FIXTURE_DEFAULTS.fixedChunkSize;
  const font = opts?.font ?? BENCH_FONT;

  const tokens = opts?.tokens
    ? [...opts.tokens]
    : streamFixture({
        seed,
        mode: chunkMode,
        fixedChunkSize,
        tokenCount: opts?.tokenCount ?? 40,
      }).tokens;
  const tokenCount = tokens.length;

  await ensureBenchFont(font);

  const heightSeries = {} as Record<StreamStrategyName, number[]>;
  const heights = {} as Record<StreamStrategyName, number>;

  for (const name of STREAM_STRATEGY_NAMES) {
    const strategy = streamStrategyMap[name];
    if (!strategy) {
      throw new Error(`stream strategy "${name}" is not installed`);
    }
    applyColdCache(name, clearCache);
    const handle = await strategy.createStream({ font, widthPx });
    const series = new Array<number>(tokenCount);
    let height = 0;
    try {
      for (let i = 0; i < tokenCount; i++) {
        height = handle.appendToken(tokens[i]!);
        series[i] = height;
      }
    } finally {
      handle.teardown?.();
    }
    heightSeries[name] = series;
    heights[name] = height;
  }

  const perTokenSpreadPx = new Array<number>(tokenCount);
  let maxPerTokenSpreadPx = 0;
  for (let i = 0; i < tokenCount; i++) {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const name of STREAM_STRATEGY_NAMES) {
      const h = heightSeries[name]![i]!;
      if (h < min) min = h;
      if (h > max) max = h;
    }
    const spread = max - min;
    perTokenSpreadPx[i] = spread;
    if (spread > maxPerTokenSpreadPx) maxPerTokenSpreadPx = spread;
  }

  const values = STREAM_STRATEGY_NAMES.map((name) => heights[name]!);
  const spreadPx = Math.max(...values) - Math.min(...values);

  return {
    tokenCount,
    widthPx,
    seed,
    chunkMode,
    heights,
    spreadPx,
    heightSeries,
    perTokenSpreadPx,
    maxPerTokenSpreadPx,
  };
}

export { STREAM_STRATEGY_NAMES, STREAM_FRAME_BUDGET_MS, STREAM_BATCH_SIZE };
export type { StreamChunkMode, StreamStrategyName };
