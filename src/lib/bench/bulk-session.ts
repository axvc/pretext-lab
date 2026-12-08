import {
  assessCellBudget,
  budgetRequiresAllowTruncation,
  type CellBudgetAssessment,
} from "./budget";
import {
  BULK_BATCH_SIZE,
  BULK_DEEP_TARGET_N,
  planBulkSampling,
  resolveBulkDurationBudget,
} from "./bulk-sampling";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "./font";
import { fnv1a64 } from "./hash";
import { BENCH_DEFAULTS, runBench } from "./run-bench";
import { waitForFonts, waitForIdle, errorMessage } from "./session";
import { summarize } from "./summarize";
import { bulkFixture, BULK_FIXTURE_DEFAULTS } from "./text-fixtures";
import { bulkCanvasStrategy } from "./strategies/bulk-canvas";
import { bulkDomBatchedStrategy, bulkDomThrashedStrategy } from "./strategies/bulk-dom";
import { bulkPretextStrategy } from "./strategies/bulk-pretext";
import type {
  BulkScenario,
  BulkStrategy,
  BulkStrategyName,
} from "./strategies/bulk-types";
import { BULK_SCENARIOS, BULK_STRATEGY_NAMES } from "./strategies/bulk-types";
import type { BenchSummary } from "./types";
import type { PageEnv } from "./env";
import { policySummary } from "../results/policy";

export const bulkStrategyMap: Record<BulkStrategyName, BulkStrategy> = {
  "dom-batched": bulkDomBatchedStrategy,
  "dom-thrashed": bulkDomThrashedStrategy,
  canvas: bulkCanvasStrategy,
  pretext: bulkPretextStrategy,
};

export type BulkCellKey = string;

export function bulkCellKey(
  strategy: BulkStrategyName,
  scenario: BulkScenario,
  paragraphCount: number,
): BulkCellKey {
  return `${strategy}-${scenario}-n${paragraphCount}`;
}

export function bulkFixtureId(paragraphCount: number, seed: number): string {
  return `bulk-distinct@${paragraphCount}@${seed}`;
}

/** Drift within a cell: relative range of timed samples, (max-min)/p50. */
export function cellDrift(summary: BenchSummary): number {
  if (summary.p50 <= 0) return 0;
  return (summary.max - summary.min) / summary.p50;
}

export type BulkCellResult = {
  key: BulkCellKey;
  strategy: BulkStrategyName;
  scenario: BulkScenario;
  paragraphCount: number;
  prepareMs: number | null;
  /** Alias of prepareMs for Article 1 field compatibility. */
  setupMs: number | null;
  batchSize: typeof BULK_BATCH_SIZE;
  samples: number[];
  nSamples: number;
  truncated: boolean;
  summary: BenchSummary | null;
  /** Wall time of all timed samples (ms), sum of per-pass timings. */
  totalTimedMs: number | null;
  /** p50 / paragraphCount when summary is present. */
  perParagraphMs: number | null;
  /** (max-min)/p50 when summary is present. */
  drift: number | null;
  error: { name: string; message: string } | null;
  budget?: CellBudgetAssessment;
  samplingTier?: string;
};

export type BulkSessionConfig = {
  paragraphCounts: number[];
  scenarios: BulkScenario[];
  strategies: BulkStrategyName[];
  /** first-render measure width. Default 600. */
  widthPx?: number;
  /** re-layout target width after establishing at widthPx. Default 480. */
  reLayoutWidthPx?: number;
  warmup?: number;
  /** Override iterations; when omitted, tier planning chooses. */
  iterations?: number;
  /** Override maxDurationMs; when omitted, resolveBulkDurationBudget chooses. */
  maxDurationMs?: number;
  cooldownMs?: number;
  font?: string;
  seed?: number;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
  upfrontBudget?: boolean;
};

export type BulkSessionHooks = {
  onCellState?: (
    key: BulkCellKey,
    state:
      | { kind: "pending" }
      | { kind: "running"; phase: "warmup" | "iter"; progress?: { current: number; total: number } }
      | { kind: "done"; summary: BenchSummary; prepareMs: number; nSamples: number; truncated: boolean }
      | { kind: "error"; message: string },
  ) => void;
  onCellStart?: (key: BulkCellKey) => void;
  onCellDone?: (result: BulkCellResult) => void;
  onBudget?: (assessment: CellBudgetAssessment) => void;
};

export type BulkSessionDeps = {
  strategies?: Record<BulkStrategyName, BulkStrategy>;
  waitForFonts?: () => Promise<void>;
  waitForIdle?: () => Promise<void>;
  now?: () => number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultConfig(partial: BulkSessionConfig): Required<
  Pick<
    BulkSessionConfig,
    | "paragraphCounts"
    | "scenarios"
    | "strategies"
    | "widthPx"
    | "reLayoutWidthPx"
    | "warmup"
    | "cooldownMs"
    | "font"
    | "seed"
  >
> &
  BulkSessionConfig {
  return {
    paragraphCounts: partial.paragraphCounts,
    scenarios: partial.scenarios,
    strategies: partial.strategies,
    widthPx: partial.widthPx ?? 600,
    reLayoutWidthPx: partial.reLayoutWidthPx ?? 480,
    warmup: partial.warmup ?? BENCH_DEFAULTS.warmup,
    cooldownMs: partial.cooldownMs ?? 0,
    font: partial.font ?? BENCH_FONT,
    seed: partial.seed ?? BULK_FIXTURE_DEFAULTS.seed,
    iterations: partial.iterations,
    maxDurationMs: partial.maxDurationMs,
    allowTruncation: partial.allowTruncation,
    sampleCostMsByKey: partial.sampleCostMsByKey,
    upfrontBudget: partial.upfrontBudget,
  };
}

/**
 * Estimate one measureAll pass for budgeting (full-batch wall with batchSize 1).
 */
async function estimatePassMs(
  measure: () => void,
  opts: { warmup: number; explicit?: number; now: () => number },
): Promise<number | null> {
  if (opts.explicit !== undefined) return opts.explicit;
  const walls: number[] = [];
  const warm = Math.max(1, opts.warmup);
  for (let i = 0; i < warm; i++) {
    const t0 = opts.now();
    measure();
    walls.push(opts.now() - t0);
  }
  // One dedicated full pass for the estimate (matches runBench full-batch probe).
  const t0 = opts.now();
  measure();
  walls.push(opts.now() - t0);
  const positive = walls.filter((w) => Number.isFinite(w) && w > 0);
  if (positive.length === 0) return null;
  const sorted = [...positive].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function runOneBulkCell(
  strategyName: BulkStrategyName,
  scenario: BulkScenario,
  paragraphCount: number,
  config: ReturnType<typeof defaultConfig>,
  hooks: BulkSessionHooks,
  deps: BulkSessionDeps,
): Promise<BulkCellResult> {
  const strategies = deps.strategies ?? bulkStrategyMap;
  const now = deps.now ?? (() => performance.now());
  const key = bulkCellKey(strategyName, scenario, paragraphCount);
  const widthPx = config.widthPx!;
  const reLayoutWidthPx = config.reLayoutWidthPx!;
  const texts = bulkFixture(paragraphCount, { seed: config.seed });

  hooks.onCellStart?.(key);
  hooks.onCellState?.(key, { kind: "running", phase: "warmup" });

  try {
    const strategy = strategies[strategyName];
    const prepared = await strategy.prepareForTexts(texts, { font: config.font });
    const prepareMs = prepared.prepareMs;

    const measurePass = (): void => {
      if (scenario === "first-render") {
        prepared.measureAll(widthPx);
        return;
      }
      // re-layout: one width change 600 → 480, then read all heights.
      prepared.measureAll(widthPx);
      prepared.measureAll(reLayoutWidthPx);
    };

    // Establish layout at widthPx once for re-layout before timing.
    if (scenario === "re-layout") {
      prepared.measureAll(widthPx);
    }

    const estimatedPassMs = await estimatePassMs(measurePass, {
      warmup: config.warmup!,
      explicit: config.sampleCostMsByKey?.[key],
      now,
    });

    const plan = planBulkSampling({
      paragraphCount,
      estimatedPassMs,
      overrideMaxDurationMs: config.maxDurationMs,
    });
    const targetN = config.iterations ?? plan.targetN;
    const maxDurationMs = plan.maxDurationMs;

    const budget = assessCellBudget({
      key,
      requestedN: targetN,
      maxDurationMs,
      sampleMs: estimatedPassMs,
    });
    hooks.onBudget?.(budget);

    if (budget.requiresAllowTruncation && config.allowTruncation === false) {
      throw new Error(
        budget.warning ??
          `cell budget cannot proceed for n=${targetN} inside maxDurationMs=${maxDurationMs}`,
      );
    }

    hooks.onCellState?.(key, { kind: "running", phase: "iter" });

    const { timings, truncated, budget: loopBudget } = await runBench(
      {
        measure: () => {
          if (scenario === "first-render") {
            prepared.measureAll(widthPx);
            return;
          }
          // Timed op: change to re-layout width and read heights (already at widthPx from prior op / setup).
          // Re-establish widthPx then change to reLayoutWidthPx so each sample is one 600→480 change.
          prepared.measureAll(widthPx);
          prepared.measureAll(reLayoutWidthPx);
        },
        teardown: () => {
          prepared.teardown?.();
        },
      },
      {
        warmup: 0, // already warmed during estimate
        iterations: targetN,
        batchSize: BULK_BATCH_SIZE,
        maxDurationMs,
        allowTruncation: true, // already assessed above
        sampleCostMs: estimatedPassMs ?? undefined,
        cellKey: key,
        now,
        onProgress: (current, total, phase) => {
          hooks.onCellState?.(key, {
            kind: "running",
            phase,
            progress: { current, total },
          });
        },
      },
    );

    const summary = summarize(timings);
    const totalTimedMs = timings.reduce((acc, x) => acc + x, 0);
    const perParagraphMs = summary.p50 / paragraphCount;
    const drift = cellDrift(summary);
    const result: BulkCellResult = {
      key,
      strategy: strategyName,
      scenario,
      paragraphCount,
      prepareMs,
      setupMs: prepareMs,
      batchSize: BULK_BATCH_SIZE,
      samples: timings,
      nSamples: timings.length,
      truncated,
      summary,
      totalTimedMs,
      perParagraphMs,
      drift,
      error: null,
      budget: loopBudget ?? budget,
      samplingTier: plan.tier,
    };
    hooks.onCellState?.(key, {
      kind: "done",
      summary,
      prepareMs,
      nSamples: timings.length,
      truncated,
    });
    return result;
  } catch (error) {
    const result: BulkCellResult = {
      key,
      strategy: strategyName,
      scenario,
      paragraphCount,
      prepareMs: null,
      setupMs: null,
      batchSize: BULK_BATCH_SIZE,
      samples: [],
      nSamples: 0,
      truncated: false,
      summary: null,
      totalTimedMs: null,
      perParagraphMs: null,
      drift: null,
      error: {
        name: error instanceof Error ? error.name : "Error",
        message: errorMessage(error),
      },
    };
    hooks.onCellState?.(key, { kind: "error", message: errorMessage(error) });
    return result;
  }
}

/**
 * Strategy-major × scenario × N bulk session. batchSize is always 1.
 */
export async function runBulkSession(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<BulkCellResult[]> {
  const cfg = defaultConfig(config);
  const fonts = deps.waitForFonts ?? waitForFonts;
  const idle = deps.waitForIdle ?? waitForIdle;

  await fonts();

  if (cfg.upfrontBudget) {
    const assessments: CellBudgetAssessment[] = [];
    for (const strategyName of cfg.strategies) {
      for (const scenario of cfg.scenarios) {
        for (const n of cfg.paragraphCounts) {
          const key = bulkCellKey(strategyName, scenario, n);
          const explicit = cfg.sampleCostMsByKey?.[key] ?? null;
          const plan = planBulkSampling({
            paragraphCount: n,
            estimatedPassMs: explicit,
            overrideMaxDurationMs: cfg.maxDurationMs,
          });
          const a = assessCellBudget({
            key,
            requestedN: cfg.iterations ?? plan.targetN,
            maxDurationMs: plan.maxDurationMs,
            sampleMs: explicit,
          });
          hooks.onBudget?.(a);
          assessments.push(a);
        }
      }
    }
    if (budgetRequiresAllowTruncation(assessments) && cfg.allowTruncation === false) {
      const detail = assessments
        .filter((a) => a.requiresAllowTruncation)
        .map((a) => a.warning ?? a.key ?? "cell")
        .join("; ");
      throw new Error(`budget preflight refused before timing: ${detail}`);
    }
  }

  const all: BulkCellResult[] = [];
  for (const strategyName of cfg.strategies) {
    for (const scenario of cfg.scenarios) {
      for (const paragraphCount of cfg.paragraphCounts) {
        const result = await runOneBulkCell(
          strategyName,
          scenario,
          paragraphCount,
          cfg,
          hooks,
          deps,
        );
        all.push(result);
        hooks.onCellDone?.(result);
        await idle();
        if (cfg.cooldownMs) await sleep(cfg.cooldownMs);
      }
    }
  }
  return all;
}

export type BulkPageRunRecord = {
  schemaVersion: 1;
  experiment: string;
  label: string | null;
  startedAt: string;
  finishedAt: string;
  env: PageEnv;
  config: {
    widthPx: number;
    reLayoutWidthPx: number;
    font: string;
    lineHeightPx: number;
    warmup: number;
    /** Policy target or override; per-cell nSamples is the earned n. */
    iterations: number;
    batchSize: typeof BULK_BATCH_SIZE;
    maxDurationMs: number;
    cooldownMs: number;
    /** Kept for Article 1 compatibility; empty for pure bulk records. */
    lengths: number[];
    paragraphCounts: number[];
    scenarios: BulkScenario[];
    strategyOrder: BulkStrategyName[];
    seed: number;
    mode: "bulk";
  };
  fixtures: Array<{
    id: string;
    generator: "bulkFixture";
    params: { n: number; seed: number; identical: false };
    chars: number;
    hash: string;
    paragraphCount: number;
  }>;
  cells: Array<{
    key: string;
    strategy: BulkStrategyName;
    input: { fixtureId: string; paragraphCount: number };
    scenario: BulkScenario;
    setupMs: number | null;
    prepareMs: number | null;
    batchSize: typeof BULK_BATCH_SIZE;
    samples: number[];
    nSamples: number;
    truncated: boolean;
    summary: BenchSummary | null;
    totalTimedMs: number | null;
    perParagraphMs: number | null;
    drift: number | null;
    error: { name: string; message: string } | null;
    budget?: CellBudgetAssessment;
    samplingTier?: string;
  }>;
};

export function buildBulkPageRunRecord(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  env: PageEnv;
  config: BulkSessionConfig;
  cells: BulkCellResult[];
}): BulkPageRunRecord {
  const cfg = defaultConfig(input.config);
  const seed = cfg.seed!;

  return {
    schemaVersion: 1,
    experiment: input.experiment,
    label: input.label ?? null,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    env: input.env,
    config: {
      widthPx: cfg.widthPx!,
      reLayoutWidthPx: cfg.reLayoutWidthPx!,
      font: cfg.font!,
      lineHeightPx: BENCH_LINE_HEIGHT_PX,
      warmup: cfg.warmup!,
      // Config stores the policy target (or override). Per-cell nSamples is the earned n.
      iterations: cfg.iterations ?? BULK_DEEP_TARGET_N,
      batchSize: BULK_BATCH_SIZE,
      maxDurationMs:
        cfg.maxDurationMs ??
        resolveBulkDurationBudget({
          paragraphCount: Math.max(1, ...cfg.paragraphCounts),
          estimatedPassMs: null,
        }),
      cooldownMs: cfg.cooldownMs!,
      lengths: [],
      paragraphCounts: [...cfg.paragraphCounts],
      scenarios: [...cfg.scenarios],
      strategyOrder: [...cfg.strategies],
      seed,
      mode: "bulk",
    },
    fixtures: cfg.paragraphCounts.map((n) => {
      const texts = bulkFixture(n, { seed });
      const joined = texts.join("\n");
      return {
        id: bulkFixtureId(n, seed),
        generator: "bulkFixture" as const,
        params: { n, seed, identical: false as const },
        chars: joined.length,
        hash: fnv1a64(joined),
        paragraphCount: n,
      };
    }),
    cells: input.cells.map((cell) => ({
      key: cell.key,
      strategy: cell.strategy,
      input: {
        fixtureId: bulkFixtureId(cell.paragraphCount, seed),
        paragraphCount: cell.paragraphCount,
      },
      scenario: cell.scenario,
      setupMs: cell.setupMs,
      prepareMs: cell.prepareMs,
      batchSize: BULK_BATCH_SIZE,
      samples: cell.samples,
      nSamples: cell.nSamples,
      truncated: cell.truncated,
      summary: cell.summary ? policySummary(cell.summary, cell.truncated) : null,
      totalTimedMs: cell.totalTimedMs,
      perParagraphMs: cell.perParagraphMs,
      drift: cell.drift,
      error: cell.error,
      ...(cell.budget ? { budget: cell.budget } : {}),
      ...(cell.samplingTier ? { samplingTier: cell.samplingTier } : {}),
    })),
  };
}

export { BULK_STRATEGY_NAMES, BULK_SCENARIOS };
