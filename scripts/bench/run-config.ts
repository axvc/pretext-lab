/**
 * CLI config for `pnpm bench:run` (Exp 01 single-text, Exp 02 bulk / bulk-sweep,
 * Exp 04 stream). Pure helpers so unit tests can cover each mode without WebdriverIO.
 */
import { BULK_CELL_WALL_CAP_MS } from "../../src/lib/bench/bulk-sampling";
import {
  BULK_SWEEP_BENCHMARK_PARAGRAPH_COUNTS,
  BULK_SWEEP_BENCHMARK_TRIALS,
  BULK_SWEEP_CELL_WALL_CAP_MS,
  BULK_SWEEP_DEFAULT_SEED,
  BULK_SWEEP_K_MAX,
  BULK_SWEEP_SMOKE_PARAGRAPH_COUNTS,
  BULK_SWEEP_SMOKE_TRIALS,
  BULK_SWEEP_STRATEGY_NAMES,
  bulkSweepCellKey,
  type BulkSweepStrategyName,
} from "../../src/lib/bench/bulk-sweep";
import type { BulkCacheState, BulkScenario, BulkStrategyName } from "../../src/lib/bench/strategies/bulk-types";
import {
  BULK_CACHE_STATES,
  BULK_SCENARIOS,
  BULK_STRATEGY_NAMES,
} from "../../src/lib/bench/strategies/bulk-types";
import type { StreamChunkMode } from "../../src/lib/bench/stream-fixtures";
import { STREAM_CELL_WALL_CAP_MS } from "../../src/lib/bench/stream-sampling";
import { streamCellKey } from "../../src/lib/bench/stream-session";
import {
  STREAM_STRATEGY_NAMES,
  type StreamStrategyName,
} from "../../src/lib/bench/strategies/stream-types";
import type { BrowserName } from "./types";

export type BenchMode = "single" | "bulk" | "stream" | "bulk-sweep";

export const DEFAULT_SINGLE_STRATEGIES = ["dom", "canvas", "pretext"] as const;
export const DEFAULT_BULK_STRATEGIES: readonly BulkStrategyName[] = [...BULK_STRATEGY_NAMES];
export const DEFAULT_BULK_SCENARIOS: readonly BulkScenario[] = [...BULK_SCENARIOS];
export const DEFAULT_BULK_PARAGRAPH_COUNTS = [10, 100] as const;
export const DEFAULT_BULK_SWEEP_STRATEGIES: readonly BulkSweepStrategyName[] = [
  ...BULK_SWEEP_STRATEGY_NAMES,
];

/** Smoke / small Mac stream campaigns (matches e2e stream harness N). */
export const DEFAULT_STREAM_SMOKE_TOKEN_COUNTS = [20] as const;
/** Benchmark stream campaigns when `--n` is omitted. */
export const DEFAULT_STREAM_TOKEN_COUNTS = [50, 100] as const;
export const DEFAULT_STREAM_STRATEGIES: readonly StreamStrategyName[] = [...STREAM_STRATEGY_NAMES];
export const STREAM_CHUNK_MODES: readonly StreamChunkMode[] = ["bpe-like", "fixed"];
/**
 * Floor for bulk and stream canary paragraph count (AXV-811).
 * At N=10 with a large canary batch, Safari can show a mid-run batch-time
 * step that makes start vs end canary look like false drift after a fresh
 * end-canary session. At N=100 that step was not observed. Canary p50 values
 * are not comparable across this floor change; older committed runs may still
 * record n10 canary cells.
 */
export const CANARY_MIN_PARAGRAPH_COUNT = 100;

/** Bulk canary paragraph count used as the stream-mode machine bookend. */
export const STREAM_CANARY_PARAGRAPH_COUNT = CANARY_MIN_PARAGRAPH_COUNT;

/**
 * Bulk canary N: max(CANARY_MIN_PARAGRAPH_COUNT, min(paragraphCounts)).
 * Stream mode uses STREAM_CANARY_PARAGRAPH_COUNT instead (fixed bookend).
 */
export function resolveBulkCanaryParagraphCount(
  paragraphCounts: readonly number[],
): number {
  if (paragraphCounts.length === 0) {
    throw new Error("resolveBulkCanaryParagraphCount: paragraphCounts must not be empty");
  }
  return Math.max(CANARY_MIN_PARAGRAPH_COUNT, Math.min(...paragraphCounts));
}

export const ALL_BROWSERS: BrowserName[] = ["chrome", "firefox", "safari"];

export type SinglePageOpts = {
  lengths: number[];
  strategies?: string[];
  warmup: number;
  iterations: number;
  batchSize?: number;
  maxDurationMs: number;
  cooldownMs: number;
  label?: string;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
};

export type BulkPageOpts = {
  paragraphCounts: number[];
  scenarios: BulkScenario[];
  strategies: BulkStrategyName[];
  widthPx?: number;
  reLayoutWidthPx?: number;
  warmup: number;
  /** Omit so planBulkSampling decides. */
  iterations?: number;
  /** Omit so resolveBulkDurationBudget decides. */
  maxDurationMs?: number;
  cooldownMs: number;
  font?: string;
  label?: string;
  seed?: number;
  vocabularySize?: number;
  identical?: boolean;
  cacheState?: BulkCacheState;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
  upfrontBudget?: boolean;
};

/** Opts for window.__bench.runStream (Exp 04). */
export type StreamPageOpts = {
  tokenCounts: number[];
  strategies: StreamStrategyName[];
  chunkMode: StreamChunkMode;
  fixedChunkSize?: number;
  widthPx?: number;
  warmup: number;
  /** Omit so resolveStreamDurationBudget decides. */
  maxDurationMs?: number;
  cooldownMs: number;
  font?: string;
  label?: string;
  seed?: number;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
};

/** Opts for window.__bench.runBulkSweep (AXV-813). */
export type BulkSweepPageOpts = {
  paragraphCounts: number[];
  strategies: BulkSweepStrategyName[];
  cacheState: BulkCacheState;
  trials: number;
  warmup: number;
  cooldownMs: number;
  font?: string;
  label?: string;
  seed?: number;
  vocabularySize?: number;
  identical?: boolean;
  kMax?: number;
};

export function parseBrowsers(raw: string | undefined): BrowserName[] {
  if (!raw) return [...ALL_BROWSERS];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!ALL_BROWSERS.includes(p as BrowserName)) {
      throw new Error(`unknown browser ${p}`);
    }
  }
  return parts as BrowserName[];
}

export function parseNumberList(raw: string | undefined, fallback: number[]): number[] {
  if (!raw) return fallback;
  return raw.split(",").map((s) => {
    const n = Number(s.trim());
    if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid number list entry: ${s}`);
    return n;
  });
}

export function parseBenchMode(raw: string | undefined): BenchMode {
  if (raw === undefined || raw === "" || raw === "single") return "single";
  if (raw === "bulk") return "bulk";
  if (raw === "stream") return "stream";
  if (raw === "bulk-sweep") return "bulk-sweep";
  throw new Error(`unknown --mode ${raw}; expected single, bulk, stream, or bulk-sweep`);
}

export function parseBulkScenarios(raw: string | undefined): BulkScenario[] {
  if (!raw) return [...DEFAULT_BULK_SCENARIOS];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!(BULK_SCENARIOS as readonly string[]).includes(p)) {
      throw new Error(`unknown bulk scenario ${p}`);
    }
  }
  return [...new Set(parts)] as BulkScenario[];
}

export function parseBulkStrategies(raw: string | undefined): BulkStrategyName[] {
  if (!raw) return [...DEFAULT_BULK_STRATEGIES];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!(BULK_STRATEGY_NAMES as readonly string[]).includes(p)) {
      throw new Error(`unknown bulk strategy ${p}`);
    }
  }
  return [...new Set(parts)] as BulkStrategyName[];
}

export function parseBulkCacheState(raw: string | undefined): BulkCacheState {
  if (raw === undefined || raw === "") return "cold";
  if ((BULK_CACHE_STATES as readonly string[]).includes(raw)) {
    return raw as BulkCacheState;
  }
  throw new Error(`unknown cache mode ${raw}; expected cold or warm`);
}

export function parseStreamStrategies(raw: string | undefined): StreamStrategyName[] {
  if (!raw) return [...DEFAULT_STREAM_STRATEGIES];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!(STREAM_STRATEGY_NAMES as readonly string[]).includes(p)) {
      throw new Error(`unknown stream strategy ${p}`);
    }
  }
  return [...new Set(parts)] as StreamStrategyName[];
}

export function parseBulkSweepStrategies(raw: string | undefined): BulkSweepStrategyName[] {
  if (!raw) return [...DEFAULT_BULK_SWEEP_STRATEGIES];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!(BULK_SWEEP_STRATEGY_NAMES as readonly string[]).includes(p)) {
      throw new Error(`unknown bulk-sweep strategy ${p}; expected canvas or pretext`);
    }
  }
  return [...new Set(parts)] as BulkSweepStrategyName[];
}

/** Default `--n` paragraph counts for bulk-sweep smoke vs benchmark. */
export function defaultBulkSweepParagraphCounts(
  kind: "smoke" | "exploratory" | "benchmark" | "calibration",
): number[] {
  if (kind === "smoke" || kind === "exploratory") {
    return [...BULK_SWEEP_SMOKE_PARAGRAPH_COUNTS];
  }
  return [...BULK_SWEEP_BENCHMARK_PARAGRAPH_COUNTS];
}

/** Default outer trials for bulk-sweep smoke vs benchmark. */
export function defaultBulkSweepTrials(
  kind: "smoke" | "exploratory" | "benchmark" | "calibration",
): number {
  if (kind === "smoke" || kind === "exploratory") {
    return BULK_SWEEP_SMOKE_TRIALS;
  }
  return BULK_SWEEP_BENCHMARK_TRIALS;
}

export function parseStreamChunkMode(raw: string | undefined): StreamChunkMode {
  if (raw === undefined || raw === "") return "bpe-like";
  if ((STREAM_CHUNK_MODES as readonly string[]).includes(raw)) {
    return raw as StreamChunkMode;
  }
  throw new Error(`unknown --chunk-mode ${raw}; expected bpe-like or fixed`);
}

/** Default `--n` token counts for stream smoke vs benchmark. */
export function defaultStreamTokenCounts(
  kind: "smoke" | "exploratory" | "benchmark" | "calibration",
): number[] {
  if (kind === "smoke" || kind === "exploratory") {
    return [...DEFAULT_STREAM_SMOKE_TOKEN_COUNTS];
  }
  return [...DEFAULT_STREAM_TOKEN_COUNTS];
}

/**
 * Resolve `--cache` / `--cache-state` (AXV-629). Prefer `--cache` when both are
 * set and agree; throw when they disagree. Omit both → cold (existing default).
 */
export function resolveBulkCacheStateFlag(input: {
  cache?: string;
  cacheState?: string;
}): BulkCacheState {
  const fromCache = input.cache !== undefined && input.cache !== "" ? input.cache : undefined;
  const fromState =
    input.cacheState !== undefined && input.cacheState !== "" ? input.cacheState : undefined;
  if (fromCache !== undefined && fromState !== undefined && fromCache !== fromState) {
    throw new Error(
      `--cache ${fromCache} conflicts with --cache-state ${fromState}; pass only one`,
    );
  }
  return parseBulkCacheState(fromCache ?? fromState);
}

/** pnpm passes a literal `--` before script flags; strip it so parseArgs sees options. */
export function argvFlags(argv: string[] = process.argv.slice(2)): string[] {
  return argv[0] === "--" ? argv.slice(1) : argv;
}

/** True when `--name` or `--name=value` appears in argv (after stripping pnpm `--`). */
export function flagPresent(argv: string[], name: string): boolean {
  const long = `--${name}`;
  return argv.some((a) => a === long || a.startsWith(`${long}=`));
}

export function benchPageUrl(origin: string, mode: BenchMode, experiment: string): string {
  if (mode === "bulk") return `${origin}/bench/bulk`;
  if (mode === "stream") return `${origin}/bench/stream`;
  if (mode === "bulk-sweep") return `${origin}/bench/bulk-sweep`;
  return `${origin}/experiments/${experiment}`;
}

/** @deprecated Prefer bulk-session bulkCanaryCellKey(n, canaryBatchSize). */
export function bulkCanaryCellKey(paragraphCount: number, canaryBatchSize = 1000): string {
  return `canvas-first-render-n${paragraphCount}-canaryx${canaryBatchSize}`;
}

export function buildSingleMainOpts(input: {
  lengths: number[];
  warmup: number;
  iterations: number;
  batchSize?: number;
  maxDurationMs: number;
  cooldownMs: number;
  allowTruncation: boolean;
  sampleCostMsByKey?: Record<string, number>;
  label: string;
}): SinglePageOpts {
  return {
    lengths: input.lengths,
    warmup: input.warmup,
    iterations: input.iterations,
    ...(input.batchSize !== undefined ? { batchSize: input.batchSize } : {}),
    maxDurationMs: input.maxDurationMs,
    cooldownMs: input.cooldownMs,
    allowTruncation: input.allowTruncation,
    ...(input.sampleCostMsByKey && Object.keys(input.sampleCostMsByKey).length > 0
      ? { sampleCostMsByKey: input.sampleCostMsByKey }
      : {}),
    label: input.label,
  };
}

export function buildBulkMainOpts(input: {
  paragraphCounts: number[];
  scenarios: BulkScenario[];
  strategies: BulkStrategyName[];
  warmup: number;
  iterations?: number;
  maxDurationMs?: number;
  cooldownMs: number;
  allowTruncation: boolean;
  sampleCostMsByKey?: Record<string, number>;
  seed: number;
  identical: boolean;
  cacheState: BulkCacheState;
  label: string;
}): BulkPageOpts {
  return {
    paragraphCounts: input.paragraphCounts,
    scenarios: input.scenarios,
    strategies: input.strategies,
    warmup: input.warmup,
    ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
    ...(input.maxDurationMs !== undefined ? { maxDurationMs: input.maxDurationMs } : {}),
    cooldownMs: input.cooldownMs,
    allowTruncation: input.allowTruncation,
    ...(input.sampleCostMsByKey && Object.keys(input.sampleCostMsByKey).length > 0
      ? { sampleCostMsByKey: input.sampleCostMsByKey }
      : {}),
    seed: input.seed,
    identical: input.identical,
    cacheState: input.cacheState,
    label: input.label,
  };
}

/** Opts for window.__bench.runBulkCanary (batched walls; not runBulk). */
export function buildBulkCanaryOpts(input: {
  paragraphCount: number;
  warmup: number;
  seed: number;
  label: string;
  canaryBatchSize?: number;
  /** Default true. End canary passes false with the settled start batch (AXV-765). */
  growBatchToFloor?: boolean;
  iterations?: number;
}): {
  paragraphCount: number;
  canaryBatchSize: number;
  growBatchToFloor: boolean;
  iterations: number;
  warmup: number;
  seed: number;
  label: string;
} {
  return {
    paragraphCount: input.paragraphCount,
    canaryBatchSize: input.canaryBatchSize ?? 1000,
    growBatchToFloor: input.growBatchToFloor !== false,
    iterations: input.iterations ?? 50,
    warmup: Math.min(input.warmup, 200),
    seed: input.seed,
    label: input.label,
  };
}

/** Opts for window.__bench.runStream (Exp 04 Mac runner). */
export function buildStreamMainOpts(input: {
  tokenCounts: number[];
  strategies: StreamStrategyName[];
  chunkMode: StreamChunkMode;
  fixedChunkSize?: number;
  warmup: number;
  maxDurationMs?: number;
  cooldownMs: number;
  allowTruncation: boolean;
  sampleCostMsByKey?: Record<string, number>;
  seed: number;
  label: string;
}): StreamPageOpts {
  return {
    tokenCounts: input.tokenCounts,
    strategies: input.strategies,
    chunkMode: input.chunkMode,
    ...(input.fixedChunkSize !== undefined ? { fixedChunkSize: input.fixedChunkSize } : {}),
    warmup: input.warmup,
    ...(input.maxDurationMs !== undefined ? { maxDurationMs: input.maxDurationMs } : {}),
    cooldownMs: input.cooldownMs,
    allowTruncation: input.allowTruncation,
    ...(input.sampleCostMsByKey && Object.keys(input.sampleCostMsByKey).length > 0
      ? { sampleCostMsByKey: input.sampleCostMsByKey }
      : {}),
    seed: input.seed,
    label: input.label,
  };
}

/** Opts for window.__bench.runBulkSweep (AXV-813 Mac runner). */
export function buildBulkSweepMainOpts(input: {
  paragraphCounts: number[];
  strategies: BulkSweepStrategyName[];
  cacheState: BulkCacheState;
  trials: number;
  warmup: number;
  cooldownMs: number;
  seed: number;
  identical: boolean;
  label: string;
  kMax?: number;
}): BulkSweepPageOpts {
  return {
    paragraphCounts: input.paragraphCounts,
    strategies: input.strategies,
    cacheState: input.cacheState,
    trials: input.trials,
    warmup: input.warmup,
    cooldownMs: input.cooldownMs,
    seed: input.seed,
    identical: input.identical,
    label: input.label,
    ...(input.kMax !== undefined ? { kMax: input.kMax } : {}),
  };
}

/** Static plan keys for Exp 01 when --sample-cost-ms is set. */
export function singlePlanKeys(lengths: number[]): string[] {
  return lengths.flatMap((len) => DEFAULT_SINGLE_STRATEGIES.map((strategy) => `${strategy}-${len}`));
}

/** Static plan keys for bulk when --sample-cost-ms is set. */
export function bulkPlanKeys(
  paragraphCounts: number[],
  scenarios: readonly BulkScenario[],
  strategies: readonly BulkStrategyName[],
): string[] {
  const keys: string[] = [];
  for (const strategy of strategies) {
    for (const scenario of scenarios) {
      for (const n of paragraphCounts) {
        keys.push(`${strategy}-${scenario}-n${n}`);
      }
    }
  }
  return keys;
}

/** Static plan keys for stream when --sample-cost-ms is set (strategy × N × chunkMode). */
export function streamPlanKeys(
  tokenCounts: number[],
  strategies: readonly StreamStrategyName[],
  chunkMode: StreamChunkMode,
): string[] {
  const keys: string[] = [];
  for (const strategy of strategies) {
    for (const n of tokenCounts) {
      keys.push(streamCellKey(strategy, chunkMode, n));
    }
  }
  return keys;
}

/** Static plan keys for bulk-sweep (strategy × cache × N). */
export function bulkSweepPlanKeys(
  paragraphCounts: number[],
  strategies: readonly BulkSweepStrategyName[],
  cacheState: BulkCacheState,
): string[] {
  const keys: string[] = [];
  for (const strategy of strategies) {
    for (const n of paragraphCounts) {
      keys.push(bulkSweepCellKey(strategy, n, cacheState));
    }
  }
  return keys;
}

export function warmupDefaultForMode(mode: BenchMode): number {
  switch (mode) {
    case "bulk":
    case "bulk-sweep":
      return 5;
    case "stream":
      return 0;
    case "single":
      return 500;
  }
}

/** Bulk, stream, and bulk-sweep omit historical Exp 01 iteration/duration defaults. */
export function modeOmitsExp01DurationDefaults(mode: BenchMode): boolean {
  return mode === "bulk" || mode === "stream" || mode === "bulk-sweep";
}

export function planKeysForMode(input: {
  mode: BenchMode;
  lengths: number[];
  paragraphCounts: number[];
  bulkScenarios: readonly BulkScenario[];
  bulkStrategies: readonly BulkStrategyName[];
  tokenCounts: number[];
  streamStrategies: readonly StreamStrategyName[];
  chunkMode: StreamChunkMode;
  bulkSweepStrategies: readonly BulkSweepStrategyName[];
  cacheState: BulkCacheState;
}): string[] {
  switch (input.mode) {
    case "bulk":
      return bulkPlanKeys(input.paragraphCounts, input.bulkScenarios, input.bulkStrategies);
    case "bulk-sweep":
      return bulkSweepPlanKeys(input.paragraphCounts, input.bulkSweepStrategies, input.cacheState);
    case "stream":
      return streamPlanKeys(input.tokenCounts, input.streamStrategies, input.chunkMode);
    case "single":
      return singlePlanKeys(input.lengths);
  }
}

export function cellCountForMode(input: {
  mode: BenchMode;
  lengths: number[];
  paragraphCounts: number[];
  bulkScenarios: readonly BulkScenario[];
  bulkStrategies: readonly BulkStrategyName[];
  tokenCounts: number[];
  streamStrategies: readonly StreamStrategyName[];
  bulkSweepStrategies: readonly BulkSweepStrategyName[];
}): number {
  switch (input.mode) {
    case "bulk":
      return input.paragraphCounts.length * input.bulkScenarios.length * input.bulkStrategies.length;
    case "bulk-sweep":
      return input.paragraphCounts.length * input.bulkSweepStrategies.length;
    case "stream":
      return input.tokenCounts.length * input.streamStrategies.length;
    case "single":
      return input.lengths.length * 3;
  }
}

export function maxDurationForSlotDeadline(input: {
  mode: BenchMode;
  maxDurationMs: number;
  bulkMaxDurationMs?: number;
  streamMaxDurationMs?: number;
}): number | undefined {
  switch (input.mode) {
    case "bulk":
      return input.bulkMaxDurationMs;
    case "stream":
      return input.streamMaxDurationMs;
    case "bulk-sweep":
      return undefined;
    case "single":
      return input.maxDurationMs;
  }
}

export function formatBenchRunStartLog(input: {
  mode: BenchMode;
  seed: number;
  campaignId: string;
  kind: string;
  headless: boolean;
  allowTruncation: boolean;
  cacheState: BulkCacheState;
  paragraphCounts: number[];
  tokenCounts: number[];
  bulkSweepTrials: number;
  bulkSweepStrategies: readonly BulkSweepStrategyName[];
  streamChunkMode: StreamChunkMode;
  streamStrategies: readonly StreamStrategyName[];
}): string {
  const base =
    `mode=${input.mode} seed=${input.seed} campaign=${input.campaignId} ` +
    `kind=${input.kind} headless=${input.headless} allowTruncation=${input.allowTruncation}`;
  switch (input.mode) {
    case "bulk":
      return `${base} cache=${input.cacheState} n=${input.paragraphCounts.join(",")}`;
    case "bulk-sweep":
      return (
        `${base} cache=${input.cacheState} n=${input.paragraphCounts.join(",")} ` +
        `trials=${input.bulkSweepTrials} strategies=${input.bulkSweepStrategies.join(",")}`
      );
    case "stream":
      return (
        `${base} n=${input.tokenCounts.join(",")} chunkMode=${input.streamChunkMode} ` +
        `strategies=${input.streamStrategies.join(",")}`
      );
    case "single":
      return base;
  }
}

/**
 * Sample costs passed into `runBulk`. Only intentional CLI `--sample-cost-ms`
 * overrides. Runner estimate results must not be merged in: a present key makes
 * `runBulkSession` skip per-cell preflight, which drops the re-layout prepared
 * handoff and the carried wall cap.
 */
export function bulkSampleCostsForRun(
  explicitFromCli: Record<string, number>,
): Record<string, number> | undefined {
  return Object.keys(explicitFromCli).length > 0 ? { ...explicitFromCli } : undefined;
}

/**
 * Per-slot script deadline. Bulk cells use the 60 s wall cap (AXV-764) when
 * maxDurationMs was omitted; an explicit override still cannot shrink the
 * deadline below that wall because restore work may use it.
 *
 * Bulk mode estimates every cell once in Node before `runBulk`, then
 * `runBulkSession` estimates again per cell (handoff / wall cap). Count both
 * passes so the WebdriverIO script deadline cannot cut off a legitimate run.
 *
 * Stream mode estimates inside each cell (no separate Node estimate pass), so
 * one pass against STREAM_CELL_WALL_CAP_MS is enough. Canary bookends add
 * overhead covered by the fixed 120 s slack.
 */
export { BULK_SWEEP_CELL_WALL_CAP_MS };

/**
 * Bulk-sweep ignores timed-loop budgets: each cell is fixed trials × K_max.
 * Reject an explicit --max-duration-ms so callers do not think it is enforced.
 */
export function assertBulkSweepRejectsMaxDurationMs(maxDurationPresent: boolean): void {
  if (maxDurationPresent) {
    throw new Error(
      "bulk-sweep does not support --max-duration-ms; each cell runs a fixed trials × K_max layout budget",
    );
  }
}

export function slotDeadlineMs(input: {
  mode: BenchMode;
  cellCount: number;
  maxDurationMs: number | undefined;
}): number {
  let perCell: number;
  switch (input.mode) {
    case "bulk":
      perCell = Math.max(input.maxDurationMs ?? BULK_CELL_WALL_CAP_MS, BULK_CELL_WALL_CAP_MS);
      break;
    case "stream":
      perCell = Math.max(input.maxDurationMs ?? STREAM_CELL_WALL_CAP_MS, STREAM_CELL_WALL_CAP_MS);
      break;
    case "bulk-sweep":
      perCell = Math.max(
        input.maxDurationMs ?? BULK_SWEEP_CELL_WALL_CAP_MS,
        BULK_SWEEP_CELL_WALL_CAP_MS,
      );
      break;
    case "single":
      perCell = input.maxDurationMs ?? 60_000;
      break;
  }
  const estimatePasses = input.mode === "bulk" ? 2 : 1;
  return input.cellCount * estimatePasses * (perCell + 15_000) + 120_000;
}

export {
  BULK_SWEEP_DEFAULT_SEED,
  BULK_SWEEP_K_MAX,
  BULK_SWEEP_BENCHMARK_TRIALS,
  BULK_SWEEP_SMOKE_TRIALS,
};
