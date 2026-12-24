/**
 * Exp 02 bulk-sweep (AXV-813): one timed prepare() per cell, then a
 * deterministic sequence of re-layout widths. Cumulative cost
 * prepareMs + sum(layout_1..K) is recorded at fixed K checkpoints so a
 * break-even solver can find where Pretext overtakes word-width-cached Canvas.
 *
 * Strategies reuse bulk-pretext and bulk-canvas (no new Canvas strategy).
 * Cold / warm follows the Exp 02 session contract (clear vs explicit pre-warm).
 */
import { clearCache } from "@chenglou/pretext";
import { collectPageEnv, type PageEnv } from "./env";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "./font";
import { fnv1a64 } from "./hash";
import { mulberry32, randInt } from "./random";
import { waitForFonts, waitForIdle, errorMessage } from "./session";
import { summarize } from "./summarize";
import {
  bulkFixture,
  BULK_FIXTURE_DEFAULTS,
  heapsVocabularySize,
} from "./text-fixtures";
import { bulkCanvasStrategy } from "./strategies/bulk-canvas";
import { bulkPretextStrategy } from "./strategies/bulk-pretext";
import type {
  BulkCacheState,
  BulkStrategy,
  BulkStrategyName,
} from "./strategies/bulk-types";
import {
  applyBulkCacheState,
  bulkFixtureId,
  bulkPrepareOpts,
  preWarmBulkStrategy,
} from "./bulk-session";
import { policySummary } from "../results/policy";
import type { BenchSummary } from "./types";

/** Strategies compared in the re-layout break-even sweep. */
export type BulkSweepStrategyName = "canvas" | "pretext";

export const BULK_SWEEP_STRATEGY_NAMES: readonly BulkSweepStrategyName[] = [
  "canvas",
  "pretext",
] as const;

/** Max re-layouts after one prepare (inclusive). */
export const BULK_SWEEP_K_MAX = 60;

/** Cumulative checkpoints: K=0 is prepareMs only. */
export const BULK_SWEEP_CHECKPOINTS: readonly number[] = [
  0, 1, 2, 3, 5, 8, 13, 20, 35, 60,
] as const;

/**
 * Soft per-cell wall used for planning and honest page-record config.
 * Bulk-sweep runs fixed trials × K_max (no timed-loop maxDurationMs).
 */
export const BULK_SWEEP_CELL_WALL_CAP_MS = 10 * 60_000;

export const BULK_SWEEP_WIDTH_MIN_PX = 360;
export const BULK_SWEEP_WIDTH_MAX_PX = 640;

/**
 * Checkpoint list for a given K_max: prepare-only (0), default interior
 * checkpoints strictly below K_max, then K_max itself. Sorted and deduplicated.
 */
export function bulkSweepCheckpointsForKMax(kMax: number): number[] {
  if (!Number.isInteger(kMax) || kMax < 1) {
    throw new Error(`bulkSweepCheckpointsForKMax: kMax must be a positive integer, got ${kMax}`);
  }
  const set = new Set<number>([0, kMax]);
  for (const k of BULK_SWEEP_CHECKPOINTS) {
    if (k > 0 && k < kMax) set.add(k);
  }
  return [...set].sort((a, b) => a - b);
}

/** Default corpus seed for the Mac mini sweep matrix (AXV-813). */
export const BULK_SWEEP_DEFAULT_SEED = 20261213;

/** Outer trials: smoke / exploratory keep short; benchmark needs a stable p50. */
export const BULK_SWEEP_SMOKE_TRIALS = 5;
export const BULK_SWEEP_BENCHMARK_TRIALS = 25;

export const BULK_SWEEP_SMOKE_PARAGRAPH_COUNTS = [100] as const;
export const BULK_SWEEP_BENCHMARK_PARAGRAPH_COUNTS = [1000, 5000] as const;

export const bulkSweepStrategyMap: Record<BulkSweepStrategyName, BulkStrategy> = {
  canvas: bulkCanvasStrategy,
  pretext: bulkPretextStrategy,
};

export type BulkSweepCellKey = string;

export function bulkSweepCellKey(
  strategy: BulkSweepStrategyName,
  paragraphCount: number,
  cacheState: BulkCacheState,
): BulkSweepCellKey {
  return `${strategy}-sweep-${cacheState}-n${paragraphCount}`;
}

/**
 * Deterministic pane-like width sequence in [minPx, maxPx].
 * Random walk (not a 600/480 alternation) so consecutive widths vary.
 */
export function bulkSweepWidths(input: {
  seed: number;
  count?: number;
  minPx?: number;
  maxPx?: number;
}): number[] {
  const count = input.count ?? BULK_SWEEP_K_MAX;
  const minPx = input.minPx ?? BULK_SWEEP_WIDTH_MIN_PX;
  const maxPx = input.maxPx ?? BULK_SWEEP_WIDTH_MAX_PX;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`bulkSweepWidths: count must be a positive integer, got ${count}`);
  }
  if (!Number.isFinite(minPx) || !Number.isFinite(maxPx) || maxPx < minPx) {
    throw new Error(`bulkSweepWidths: invalid range [${minPx}, ${maxPx}]`);
  }

  const rand = mulberry32(input.seed);
  const mid = Math.round((minPx + maxPx) / 2);
  const stepSpan = Math.max(1, Math.floor((maxPx - minPx) / 4));
  const widths: number[] = [];
  let w = mid;

  for (let i = 0; i < count; i++) {
    const delta = randInt(rand, -stepSpan, stepSpan);
    let next = w + delta;
    if (next < minPx) next = minPx;
    if (next > maxPx) next = maxPx;
    // Avoid a flat stretch: nudge when the walk stalls on the same px.
    if (next === w && maxPx > minPx) {
      next = w >= maxPx ? w - 1 : w + 1;
      if (next < minPx) next = minPx;
      if (next > maxPx) next = maxPx;
    }
    widths.push(next);
    w = next;
  }
  return widths;
}

export type SweepCheckpointSample = {
  k: number;
  cumulativeMs: number;
};

/**
 * Build cumulative prepare + layout_1..K samples at the requested checkpoints.
 * `layoutMs[i]` is the wall of layout i+1 (1-based K).
 */
export function accumulateSweepCheckpoints(input: {
  prepareMs: number;
  layoutMs: readonly number[];
  checkpoints?: readonly number[];
}): SweepCheckpointSample[] {
  const checkpoints = input.checkpoints ?? BULK_SWEEP_CHECKPOINTS;
  const maxK = Math.max(0, ...checkpoints);
  if (input.layoutMs.length < maxK) {
    throw new Error(
      `accumulateSweepCheckpoints: need ${maxK} layout samples, got ${input.layoutMs.length}`,
    );
  }
  for (const k of checkpoints) {
    if (!Number.isInteger(k) || k < 0) {
      throw new Error(`accumulateSweepCheckpoints: invalid checkpoint K=${k}`);
    }
  }

  const wanted = new Set(checkpoints);
  const out: SweepCheckpointSample[] = [];
  let cumulative = input.prepareMs;
  if (wanted.has(0)) {
    out.push({ k: 0, cumulativeMs: cumulative });
  }
  for (let k = 1; k <= maxK; k++) {
    cumulative += input.layoutMs[k - 1]!;
    if (wanted.has(k)) {
      out.push({ k, cumulativeMs: cumulative });
    }
  }
  // Preserve checkpoint order from the input list.
  const byK = new Map(out.map((s) => [s.k, s]));
  return checkpoints.map((k) => {
    const sample = byK.get(k);
    if (!sample) throw new Error(`accumulateSweepCheckpoints: missing K=${k}`);
    return sample;
  });
}

export type BulkSweepCheckpointResult = {
  k: number;
  samples: number[];
  nSamples: number;
  summary: BenchSummary | null;
};

export type BulkSweepCellResult = {
  key: BulkSweepCellKey;
  strategy: BulkSweepStrategyName;
  paragraphCount: number;
  cacheState: BulkCacheState;
  /** Width sequence used for layouts 1..K_max (length K_max). */
  widths: number[];
  /** Per-trial prepare walls (ms). */
  prepareSamples: number[];
  prepareSummary: BenchSummary | null;
  checkpoints: BulkSweepCheckpointResult[];
  trials: number;
  truncated: boolean;
  error: { name: string; message: string } | null;
};

export type BulkSweepSessionConfig = {
  paragraphCounts?: number[];
  strategies?: BulkSweepStrategyName[];
  cacheState?: BulkCacheState;
  /** Outer timed trials per cell. */
  trials?: number;
  warmup?: number;
  cooldownMs?: number;
  font?: string;
  seed?: number;
  vocabularySize?: number;
  identical?: boolean;
  kMax?: number;
  checkpoints?: readonly number[];
  widthMinPx?: number;
  widthMaxPx?: number;
};

export type BulkSweepSessionHooks = {
  onCellStart?: (key: string) => void;
  onCellDone?: (key: string) => void;
};

export type BulkSweepSessionDeps = {
  strategies?: Partial<Record<BulkSweepStrategyName, BulkStrategy>>;
  now?: () => number;
  waitForFonts?: () => Promise<void>;
  waitForIdle?: () => Promise<void>;
  clearCache?: () => void;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultConfig(partial: BulkSweepSessionConfig): Required<
  Pick<
    BulkSweepSessionConfig,
    | "paragraphCounts"
    | "strategies"
    | "cacheState"
    | "trials"
    | "warmup"
    | "cooldownMs"
    | "font"
    | "seed"
    | "vocabularySize"
    | "identical"
    | "kMax"
    | "widthMinPx"
    | "widthMaxPx"
  >
> & { checkpoints: readonly number[] } {
  const paragraphCounts = partial.paragraphCounts?.length
    ? [...partial.paragraphCounts]
    : [...BULK_SWEEP_BENCHMARK_PARAGRAPH_COUNTS];
  for (const n of paragraphCounts) {
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`bulk sweep: paragraphCounts must be positive integers, got ${n}`);
    }
  }
  const strategies = partial.strategies?.length
    ? [...partial.strategies]
    : [...BULK_SWEEP_STRATEGY_NAMES];
  for (const s of strategies) {
    if (!(BULK_SWEEP_STRATEGY_NAMES as readonly string[]).includes(s)) {
      throw new Error(`bulk sweep: unsupported strategy ${s}`);
    }
  }
  const kMax = partial.kMax ?? BULK_SWEEP_K_MAX;
  const checkpoints = partial.checkpoints ?? bulkSweepCheckpointsForKMax(kMax);
  if (!checkpoints.includes(0)) {
    throw new Error("bulk sweep: checkpoints must include K=0 (prepare only)");
  }
  if (!checkpoints.includes(kMax)) {
    throw new Error(`bulk sweep: checkpoints must include K_max=${kMax}`);
  }
  const maxN = Math.max(1, ...paragraphCounts);
  return {
    paragraphCounts,
    strategies,
    cacheState: partial.cacheState ?? "cold",
    trials: partial.trials ?? BULK_SWEEP_BENCHMARK_TRIALS,
    warmup: partial.warmup ?? 0,
    cooldownMs: partial.cooldownMs ?? 0,
    font: partial.font ?? BENCH_FONT,
    seed: partial.seed ?? BULK_SWEEP_DEFAULT_SEED,
    vocabularySize:
      partial.vocabularySize ??
      heapsVocabularySize(maxN, BULK_FIXTURE_DEFAULTS.meanChars),
    identical: partial.identical ?? false,
    kMax,
    checkpoints,
    widthMinPx: partial.widthMinPx ?? BULK_SWEEP_WIDTH_MIN_PX,
    widthMaxPx: partial.widthMaxPx ?? BULK_SWEEP_WIDTH_MAX_PX,
  };
}

function emptyCheckpointResults(
  checkpoints: readonly number[],
): BulkSweepCheckpointResult[] {
  return checkpoints.map((k) => ({
    k,
    samples: [],
    nSamples: 0,
    summary: null,
  }));
}

async function runOneSweepCell(
  strategyName: BulkSweepStrategyName,
  paragraphCount: number,
  config: ReturnType<typeof defaultConfig>,
  hooks: BulkSweepSessionHooks,
  deps: BulkSweepSessionDeps,
): Promise<BulkSweepCellResult> {
  const cacheState = config.cacheState;
  const key = bulkSweepCellKey(strategyName, paragraphCount, cacheState);
  hooks.onCellStart?.(key);

  const strategies = deps.strategies ?? bulkSweepStrategyMap;
  const strategy = strategies[strategyName];
  const now = deps.now ?? (() => performance.now());
  const clear = deps.clearCache ?? clearCache;
  const widths = bulkSweepWidths({
    seed: config.seed,
    count: config.kMax,
    minPx: config.widthMinPx,
    maxPx: config.widthMaxPx,
  });

  if (!strategy) {
    return {
      key,
      strategy: strategyName,
      paragraphCount,
      cacheState,
      widths,
      prepareSamples: [],
      prepareSummary: null,
      checkpoints: emptyCheckpointResults(config.checkpoints),
      trials: config.trials,
      truncated: false,
      error: { name: "Error", message: `bulk sweep strategy "${strategyName}" is not installed` },
    };
  }

  const texts = bulkFixture(paragraphCount, {
    seed: config.seed,
    vocabularySize: config.vocabularySize,
    identical: config.identical,
  });

  const prepareSamples: number[] = [];
  const checkpointSamples = new Map<number, number[]>();
  for (const k of config.checkpoints) {
    checkpointSamples.set(k, []);
  }

  let warmCanvasWordWidths: Map<string, number> | undefined;
  let truncated = false;

  const runOnePass = async (): Promise<{ prepareMs: number; layoutMs: number[] }> => {
    applyBulkCacheState(strategyName as BulkStrategyName, cacheState, {
      clearCache: clear,
    });
    warmCanvasWordWidths = await preWarmBulkStrategy({
      strategyName: strategyName as BulkStrategyName,
      cacheState,
      texts,
      font: config.font,
      scenario: "re-layout",
      widthPx: widths[0] ?? 600,
      strategy,
      warmCanvasWordWidths,
    });

    // Cold canvas must not reuse a Map across trials.
    if (cacheState === "cold") {
      warmCanvasWordWidths = undefined;
    }

    const prepareOpts = bulkPrepareOpts({
      strategyName: strategyName as BulkStrategyName,
      cacheState,
      font: config.font,
      scenario: "re-layout",
      warmCanvasWordWidths,
    });

    const prepared = await strategy.prepareForTexts(texts, prepareOpts);
    try {
      const prepareMs = prepared.prepareMs;
      const layoutMs: number[] = [];
      for (let i = 0; i < config.kMax; i++) {
        const widthPx = widths[i]!;
        const t0 = now();
        const heights = prepared.measureAll(widthPx);
        const elapsed = now() - t0;
        // Fold heights so the engine cannot DCE the layout work.
        let sink = 0;
        for (const h of heights) sink += h;
        void sink;
        layoutMs.push(elapsed);
      }
      return { prepareMs, layoutMs };
    } finally {
      prepared.teardown?.();
    }
  };

  const summarizeCheckpoints = (): BulkSweepCheckpointResult[] =>
    config.checkpoints.map((k) => {
      const samples = checkpointSamples.get(k) ?? [];
      return {
        k,
        samples,
        nSamples: samples.length,
        summary: samples.length > 0 ? policySummary(summarize(samples), truncated) : null,
      };
    });

  try {
    // Discarded warmup passes: same prepare + K_max flow and cache-reset as measured trials.
    for (let w = 0; w < config.warmup; w++) {
      await runOnePass();
    }
    for (let trial = 0; trial < config.trials; trial++) {
      const { prepareMs, layoutMs } = await runOnePass();
      prepareSamples.push(prepareMs);
      const points = accumulateSweepCheckpoints({
        prepareMs,
        layoutMs,
        checkpoints: config.checkpoints,
      });
      for (const point of points) {
        checkpointSamples.get(point.k)!.push(point.cumulativeMs);
      }
    }
  } catch (error) {
    return {
      key,
      strategy: strategyName,
      paragraphCount,
      cacheState,
      widths,
      prepareSamples,
      prepareSummary:
        prepareSamples.length > 0 ? policySummary(summarize(prepareSamples), truncated) : null,
      checkpoints: summarizeCheckpoints(),
      trials: config.trials,
      truncated,
      error: { name: error instanceof Error ? error.name : "Error", message: errorMessage(error) },
    };
  }

  return {
    key,
    strategy: strategyName,
    paragraphCount,
    cacheState,
    widths,
    prepareSamples,
    prepareSummary:
      prepareSamples.length > 0 ? policySummary(summarize(prepareSamples), truncated) : null,
    checkpoints: summarizeCheckpoints(),
    trials: config.trials,
    truncated,
    error: null,
  };
}

/**
 * Strategy × N sweep session. One cell = prepare once × K_max layouts × trials.
 */
export async function runBulkSweepSession(
  partial: BulkSweepSessionConfig = {},
  hooks: BulkSweepSessionHooks = {},
  deps: BulkSweepSessionDeps = {},
): Promise<BulkSweepCellResult[]> {
  const config = defaultConfig(partial);
  if (config.trials < 1) {
    throw new Error(`bulk sweep: trials must be >= 1, got ${config.trials}`);
  }

  await (deps.waitForFonts ?? waitForFonts)();
  await (deps.waitForIdle ?? waitForIdle)();

  const cells: BulkSweepCellResult[] = [];
  for (const strategyName of config.strategies) {
    for (const paragraphCount of config.paragraphCounts) {
      const cell = await runOneSweepCell(strategyName, paragraphCount, config, hooks, deps);
      cells.push(cell);
      hooks.onCellDone?.(cell.key);
      if (config.cooldownMs > 0) await sleep(config.cooldownMs);
    }
  }
  return cells;
}

export type BulkSweepPageRunRecord = {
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
    iterations: number;
    batchSize: 1;
    maxDurationMs: number;
    cooldownMs: number;
    lengths: number[];
    paragraphCounts: number[];
    strategyOrder: BulkSweepStrategyName[];
    seed: number;
    cacheState: BulkCacheState;
    kMax: number;
    checkpoints: number[];
    widthMinPx: number;
    widthMaxPx: number;
    trials: number;
    mode: "bulk-sweep";
  };
  fixtures: Array<{
    id: string;
    generator: "bulkFixture";
    params: { n: number; seed: number; identical: boolean; vocabularySize: number };
    chars: number;
    hash: string;
    paragraphCount: number;
  }>;
  cells: Array<{
    key: string;
    strategy: BulkSweepStrategyName;
    input: { fixtureId: string; paragraphCount: number };
    scenario: "re-layout";
    setupMs: number | null;
    batchSize: 1;
    samples: number[];
    nSamples: number;
    truncated: boolean;
    summary: BenchSummary | null;
    cacheState: BulkCacheState;
    paragraphCount: number;
    prepareSamples: number[];
    prepareSummary: BenchSummary | null;
    widths: number[];
    checkpoints: BulkSweepCheckpointResult[];
    trials: number;
    error: { name: string; message: string } | null;
  }>;
};

export function buildBulkSweepPageRunRecord(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  env: PageEnv;
  config: BulkSweepSessionConfig;
  cells: BulkSweepCellResult[];
}): BulkSweepPageRunRecord {
  const cfg = defaultConfig(input.config);
  const fixtures = cfg.paragraphCounts.map((paragraphCount) => {
    const texts = bulkFixture(paragraphCount, {
      seed: cfg.seed,
      vocabularySize: cfg.vocabularySize,
      identical: cfg.identical,
    });
    const joined = texts.join("\n");
    return {
      id: bulkFixtureId(paragraphCount, cfg.seed, cfg.identical),
      generator: "bulkFixture" as const,
      params: {
        n: paragraphCount,
        seed: cfg.seed,
        identical: cfg.identical,
        vocabularySize: cfg.vocabularySize,
      },
      chars: joined.length,
      hash: fnv1a64(joined),
      paragraphCount,
    };
  });

  return {
    schemaVersion: 1,
    experiment: input.experiment,
    label: input.label ?? null,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    env: input.env,
    config: {
      // Representative first-layout width for Article 1 field compatibility.
      widthPx: cfg.widthMinPx,
      font: cfg.font,
      lineHeightPx: BENCH_LINE_HEIGHT_PX,
      warmup: cfg.warmup,
      iterations: cfg.trials,
      batchSize: 1,
      maxDurationMs: BULK_SWEEP_CELL_WALL_CAP_MS,
      cooldownMs: cfg.cooldownMs,
      lengths: [],
      paragraphCounts: [...cfg.paragraphCounts],
      strategyOrder: [...cfg.strategies],
      seed: cfg.seed,
      cacheState: cfg.cacheState,
      kMax: cfg.kMax,
      checkpoints: [...cfg.checkpoints],
      widthMinPx: cfg.widthMinPx,
      widthMaxPx: cfg.widthMaxPx,
      trials: cfg.trials,
      mode: "bulk-sweep",
    },
    fixtures,
    cells: input.cells.map((cell) => {
      const fixture = fixtures.find((f) => f.paragraphCount === cell.paragraphCount);
      const finalCp =
        cell.checkpoints.find((c) => c.k === cfg.kMax) ??
        cell.checkpoints[cell.checkpoints.length - 1];
      const samples = finalCp?.samples ?? [];
      const summary =
        cell.error !== null
          ? null
          : finalCp?.summary ??
            (samples.length > 0 ? policySummary(summarize(samples), cell.truncated) : null);
      return {
        key: cell.key,
        strategy: cell.strategy,
        input: {
          fixtureId: fixture?.id ?? bulkFixtureId(cell.paragraphCount, cfg.seed, cfg.identical),
          paragraphCount: cell.paragraphCount,
        },
        scenario: "re-layout" as const,
        setupMs: cell.prepareSummary?.p50 ?? null,
        batchSize: 1 as const,
        samples,
        nSamples: samples.length,
        truncated: cell.truncated,
        summary,
        cacheState: cell.cacheState,
        paragraphCount: cell.paragraphCount,
        prepareSamples: cell.prepareSamples,
        prepareSummary: cell.prepareSummary,
        widths: cell.widths,
        checkpoints: cell.checkpoints,
        trials: cell.trials,
        error: cell.error,
      };
    }),
  };
}

export function buildBulkSweepPageRunRecordFromEnv(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  config: BulkSweepSessionConfig;
  cells: BulkSweepCellResult[];
}): BulkSweepPageRunRecord {
  return buildBulkSweepPageRunRecord({
    ...input,
    env: collectPageEnv(),
  });
}

export { collectPageEnv };
