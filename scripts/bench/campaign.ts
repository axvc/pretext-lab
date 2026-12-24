import type { BulkSweepStrategyName } from "../../src/lib/bench/bulk-sweep";
import { mulberry32 } from "../../src/lib/bench/random";
import type { StreamChunkMode } from "../../src/lib/bench/stream-fixtures";
import type { BulkCacheState, BulkScenario, BulkStrategyName } from "../../src/lib/bench/strategies/bulk-types";
import type { StreamStrategyName } from "../../src/lib/bench/strategies/stream-types";
import type { RunKind } from "../../src/lib/results/schema";
import type { BrowserName } from "./types";

type CampaignMode = "single" | "bulk" | "stream" | "bulk-sweep";

export type Slot = { browser: BrowserName; repeat: number };

export type ManifestSlot = Slot & {
  status: "pending" | "done" | "failed";
  runId?: string;
  error?: string;
};

export type Manifest = {
  campaignId: string;
  seed: number;
  startedAt: string;
  kind: RunKind;
  config: Record<string, unknown>;
  slots: ManifestSlot[];
};

/** One in-page stream cell: strategy × token count (chunkMode is campaign-wide). */
export type StreamWorkCell = {
  strategy: StreamStrategyName;
  tokenCount: number;
};

/**
 * Exp 04 stream work axes inside one browser slot (AXV-801).
 * Campaign slots remain browser × repeat; each slot runs this N × strategy grid
 * under one chunkMode via window.__bench.runStream.
 */
export function planStreamWorkCells(
  tokenCounts: readonly number[],
  strategies: readonly StreamStrategyName[],
): StreamWorkCell[] {
  if (tokenCounts.length < 1) throw new Error("tokenCounts must be non-empty");
  if (strategies.length < 1) throw new Error("strategies must be non-empty");
  const cells: StreamWorkCell[] = [];
  for (const strategy of strategies) {
    for (const tokenCount of tokenCounts) {
      cells.push({ strategy, tokenCount });
    }
  }
  return cells;
}

/** Manifest config fragment for a stream campaign (browser axis lives in slots). */
export function streamCampaignConfig(input: {
  tokenCounts: number[];
  strategies: StreamStrategyName[];
  chunkMode: StreamChunkMode;
  fixedChunkSize?: number | null;
  warmup: number;
  maxDurationMs: number | null;
  cooldownMs: number;
  betweenRunsMs: number;
  headless: boolean;
  browsers: BrowserName[];
  repeats: number;
}): Record<string, unknown> {
  return {
    mode: "stream",
    experiment: "04-streaming-harness",
    browsers: input.browsers,
    repeats: input.repeats,
    tokenCounts: input.tokenCounts,
    strategies: input.strategies,
    chunkMode: input.chunkMode,
    fixedChunkSize: input.fixedChunkSize ?? null,
    workCells: planStreamWorkCells(input.tokenCounts, input.strategies).length,
    warmup: input.warmup,
    maxDurationMs: input.maxDurationMs,
    cooldownMs: input.cooldownMs,
    betweenRunsMs: input.betweenRunsMs,
    headless: input.headless,
  };
}

/** Manifest config fragment for a bulk-sweep campaign (AXV-813). */
export function bulkSweepCampaignConfig(input: {
  paragraphCounts: number[];
  strategies: BulkSweepStrategyName[];
  cacheState: BulkCacheState;
  trials: number;
  warmup: number;
  cooldownMs: number;
  betweenRunsMs: number;
  headless: boolean;
  browsers: BrowserName[];
  repeats: number;
  seed: number;
  identical: boolean;
}): Record<string, unknown> {
  return {
    mode: "bulk-sweep",
    experiment: "02-bulk-sweep",
    browsers: input.browsers,
    repeats: input.repeats,
    paragraphCounts: input.paragraphCounts,
    strategies: input.strategies,
    identical: input.identical,
    cacheState: input.cacheState,
    trials: input.trials,
    workCells: input.paragraphCounts.length * input.strategies.length,
    warmup: input.warmup,
    cooldownMs: input.cooldownMs,
    betweenRunsMs: input.betweenRunsMs,
    headless: input.headless,
    seed: input.seed,
  };
}

export type CampaignManifestInput = {
  mode: CampaignMode;
  experiment: string;
  browsers: BrowserName[];
  repeats: number;
  warmup: number;
  cooldownMs: number;
  betweenRunsMs: number;
  headless: boolean;
  lengths: number[];
  iterations: number;
  maxDurationMs: number;
  batchSize?: number;
  paragraphCounts: number[];
  scenarios: BulkScenario[];
  bulkStrategies: BulkStrategyName[];
  identical: boolean;
  cacheState: BulkCacheState;
  bulkIterations?: number;
  bulkMaxDurationMs?: number;
  tokenCounts: number[];
  streamStrategies: StreamStrategyName[];
  chunkMode: StreamChunkMode;
  fixedChunkSize?: number;
  streamMaxDurationMs?: number;
  bulkSweepStrategies: BulkSweepStrategyName[];
  bulkSweepTrials: number;
  seed: number;
};

/**
 * Build the campaign manifest `config` for one bench mode.
 * Each mode owns its axes; this avoids a nested mode ternary in the runner.
 */
export function campaignManifestConfig(input: CampaignManifestInput): Record<string, unknown> {
  const shared = {
    browsers: input.browsers,
    repeats: input.repeats,
    warmup: input.warmup,
    cooldownMs: input.cooldownMs,
    betweenRunsMs: input.betweenRunsMs,
    headless: input.headless,
  };

  switch (input.mode) {
    case "stream":
      return streamCampaignConfig({
        tokenCounts: input.tokenCounts,
        strategies: input.streamStrategies,
        chunkMode: input.chunkMode,
        fixedChunkSize: input.fixedChunkSize,
        warmup: input.warmup,
        maxDurationMs: input.streamMaxDurationMs ?? null,
        cooldownMs: input.cooldownMs,
        betweenRunsMs: input.betweenRunsMs,
        headless: input.headless,
        browsers: input.browsers,
        repeats: input.repeats,
      });
    case "bulk-sweep":
      return bulkSweepCampaignConfig({
        paragraphCounts: input.paragraphCounts,
        strategies: input.bulkSweepStrategies,
        cacheState: input.cacheState,
        trials: input.bulkSweepTrials,
        warmup: input.warmup,
        cooldownMs: input.cooldownMs,
        betweenRunsMs: input.betweenRunsMs,
        headless: input.headless,
        browsers: input.browsers,
        repeats: input.repeats,
        seed: input.seed,
        identical: input.identical,
      });
    case "bulk":
      return {
        mode: "bulk",
        experiment: "02-bulk-harness",
        ...shared,
        paragraphCounts: input.paragraphCounts,
        scenarios: input.scenarios,
        strategies: input.bulkStrategies,
        identical: input.identical,
        cacheState: input.cacheState,
        iterations: input.bulkIterations ?? null,
        maxDurationMs: input.bulkMaxDurationMs ?? null,
      };
    case "single":
      return {
        mode: "single",
        experiment: input.experiment,
        ...shared,
        lengths: input.lengths,
        iterations: input.iterations,
        maxDurationMs: input.maxDurationMs,
        batchSize: input.batchSize ?? null,
      };
  }
}

/** Every (browser, repeat) pair, shuffled with mulberry32(seed) via Fisher–Yates. */
export function planCampaign(browsers: BrowserName[], repeats: number, seed: number): Slot[] {
  if (repeats < 1) throw new Error("repeats must be >= 1");
  const slots: Slot[] = [];
  for (const browser of browsers) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      slots.push({ browser, repeat });
    }
  }
  const rand = mulberry32(seed);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = slots[i]!;
    slots[i] = slots[j]!;
    slots[j] = tmp;
  }
  return slots;
}

export function createManifest(input: {
  campaignId: string;
  seed: number;
  kind: RunKind;
  config: Record<string, unknown>;
  slots: Slot[];
  startedAt?: string;
}): Manifest {
  return {
    campaignId: input.campaignId,
    seed: input.seed,
    startedAt: input.startedAt ?? new Date().toISOString(),
    kind: input.kind,
    config: input.config,
    slots: input.slots.map((s) => ({ ...s, status: "pending" as const })),
  };
}
