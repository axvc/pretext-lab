/**
 * CLI config for `pnpm bench:run` (Exp 01 single-text and Exp 02 bulk).
 * Pure helpers so unit tests can cover both modes without WebdriverIO.
 */
import { BULK_CELL_WALL_CAP_MS } from "../../src/lib/bench/bulk-sampling";
import type { BulkCacheState, BulkScenario, BulkStrategyName } from "../../src/lib/bench/strategies/bulk-types";
import {
  BULK_CACHE_STATES,
  BULK_SCENARIOS,
  BULK_STRATEGY_NAMES,
} from "../../src/lib/bench/strategies/bulk-types";
import type { BrowserName } from "./types";

export type BenchMode = "single" | "bulk";

export const DEFAULT_SINGLE_STRATEGIES = ["dom", "canvas", "pretext"] as const;
export const DEFAULT_BULK_STRATEGIES: readonly BulkStrategyName[] = [...BULK_STRATEGY_NAMES];
export const DEFAULT_BULK_SCENARIOS: readonly BulkScenario[] = [...BULK_SCENARIOS];
export const DEFAULT_BULK_PARAGRAPH_COUNTS = [10, 100] as const;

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
  throw new Error(`unknown --mode ${raw}; expected single or bulk`);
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
 */
export function slotDeadlineMs(input: {
  mode: BenchMode;
  cellCount: number;
  maxDurationMs: number | undefined;
}): number {
  const perCell =
    input.mode === "bulk"
      ? Math.max(input.maxDurationMs ?? BULK_CELL_WALL_CAP_MS, BULK_CELL_WALL_CAP_MS)
      : (input.maxDurationMs ?? 60_000);
  const estimatePasses = input.mode === "bulk" ? 2 : 1;
  return input.cellCount * estimatePasses * (perCell + 15_000) + 120_000;
}
