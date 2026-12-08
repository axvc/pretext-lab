import { clearCache } from "@chenglou/pretext";
import {
  assessCellBudget,
  budgetRequiresAllowTruncation,
  type CellBudgetAssessment,
} from "./budget";
import {
  BULK_BATCH_SIZE,
  BULK_DEEP_TARGET_N,
  BULK_DID_NOT_CONVERGE_ERROR,
  BULK_DID_NOT_CONVERGE_MESSAGE,
  BULK_NON_CONVERGENCE_MS,
  BULK_SHALLOW_TARGET_N,
  planBulkSampling,
  resolveBulkDurationBudget,
  type BulkSamplingTier,
} from "./bulk-sampling";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "./font";
import { fnv1a64 } from "./hash";
import { BENCH_DEFAULTS, runBench } from "./run-bench";
import { waitForFonts, waitForIdle, errorMessage } from "./session";
import { summarize } from "./summarize";
import {
  bulkFixture,
  BULK_FIXTURE_DEFAULTS,
  heapsVocabularySize,
} from "./text-fixtures";
import { bulkCanvasStrategy } from "./strategies/bulk-canvas";
import { bulkDomBatchedStrategy, bulkDomThrashedStrategy } from "./strategies/bulk-dom";
import { bulkPretextStrategy } from "./strategies/bulk-pretext";
import type {
  BulkCacheState,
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

export function bulkFixtureId(
  paragraphCount: number,
  seed: number,
  identical = false,
): string {
  return `bulk-${identical ? "identical" : "distinct"}@${paragraphCount}@${seed}`;
}

/**
 * Apply cacheState before prepareForTexts for a cell.
 * cold + pretext: clearCache() so prepare starts empty.
 * cold + canvas: prepareForTexts already builds a fresh Map (no module cache).
 * warm: leave caches as they are.
 *
 * Called for every cell in preflight and again for every timed cell. After a
 * cold preflight estimate, the timed cell clears again so the estimate's
 * prepare does not warm the timed run.
 */
export function applyBulkCacheState(
  strategyName: BulkStrategyName,
  cacheState: BulkCacheState,
  deps: { clearCache?: () => void } = {},
): void {
  if (cacheState === "cold" && strategyName === "pretext") {
    (deps.clearCache ?? clearCache)();
  }
}

/**
 * Within-cell drift: (max - min) / p50.
 * Not Exp 01 canary drift, and not the cross-run CV used for ±15% acceptance (AXV-526).
 */
export function cellDrift(summary: BenchSummary): number {
  if (summary.p50 <= 0) return 0;
  return (summary.max - summary.min) / summary.p50;
}

/** Map a requested n to the sampling tier label it would earn. */
export function tierLabelForN(n: number): BulkSamplingTier | "capped" {
  if (n >= BULK_DEEP_TARGET_N) return "deep";
  if (n >= BULK_SHALLOW_TARGET_N) return "shallow";
  return "capped";
}

export function samplingTierLabel(input: {
  targetN: number;
  planTier: BulkSamplingTier;
  iterationsOverride?: number;
}): string {
  if (input.iterationsOverride !== undefined) {
    return `overridden:${tierLabelForN(input.targetN)}`;
  }
  return input.planTier;
}

export type BulkCellResult = {
  key: BulkCellKey;
  strategy: BulkStrategyName;
  scenario: BulkScenario;
  paragraphCount: number;
  prepareMs: number | null;
  /** Alias of prepareMs for Article 1 field compatibility. */
  setupMs: number | null;
  /**
   * Timed layout statistic only (summary.p50). Never summed with prepareMs
   * in data or tables; prepare and layout stay separate.
   */
  layoutMs: number | null;
  batchSize: typeof BULK_BATCH_SIZE;
  samples: number[];
  nSamples: number;
  truncated: boolean;
  /**
   * True when the cell stopped under the AXV-758 30 s rule without finishing
   * its target n. Distinct from ordinary short-budget truncation (smoke).
   */
  didNotConverge: boolean;
  summary: BenchSummary | null;
  /** Wall time of all timed samples (ms), sum of per-pass timings. */
  totalTimedMs: number | null;
  /** p50 / paragraphCount when summary is present. */
  perParagraphMs: number | null;
  /**
   * Within-cell drift = (max - min) / p50.
   * Not Exp 01 canary drift; not the cross-run CV for ±15% acceptance (AXV-526).
   */
  drift: number | null;
  /** Cache mode applied before this cell's prepare. */
  cacheState: BulkCacheState;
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
  /**
   * Pin vocabulary across an N-sweep so bulkFixture(smallN) is a prefix of
   * bulkFixture(largeN). Default: heapsVocabularySize(max N, meanChars).
   */
  vocabularySize?: number;
  /**
   * Control corpus: every paragraph is a copy of the first. Default false
   * (distinct). Passed through to bulkFixture and recorded in fixture params.
   */
  identical?: boolean;
  /**
   * cold (default): clearCache before pretext prepare; canvas starts a fresh Map.
   * warm: leave caches as they are. Applied per cell before prepare, including
   * budget preflight; cold clears again before the timed cell prepare.
   */
  cacheState?: BulkCacheState;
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

class BudgetRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetRefusalError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sumHeights(heights: number[]): number {
  let s = 0;
  for (const h of heights) s += h;
  return s;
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
    | "vocabularySize"
    | "identical"
    | "cacheState"
  >
> &
  BulkSessionConfig {
  const maxN = Math.max(1, ...partial.paragraphCounts);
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
    vocabularySize:
      partial.vocabularySize ??
      heapsVocabularySize(maxN, BULK_FIXTURE_DEFAULTS.meanChars),
    identical: partial.identical ?? false,
    cacheState: partial.cacheState ?? "cold",
    iterations: partial.iterations,
    maxDurationMs: partial.maxDurationMs,
    allowTruncation: partial.allowTruncation,
    sampleCostMsByKey: partial.sampleCostMsByKey,
    upfrontBudget: partial.upfrontBudget,
  };
}

/**
 * Estimate one measureAll pass for budgeting (full-batch wall with batchSize 1).
 * `after` runs outside each timed wall sample (re-layout width restore).
 * When a single pass already meets `abortIfPassExceedsMs`, stop further warmup
 * so a hopeless N=10000 cell does not burn minutes before recording non-convergence.
 */
async function estimatePassMs(
  measure: () => void,
  opts: {
    warmup: number;
    explicit?: number;
    now: () => number;
    after?: () => void;
    abortIfPassExceedsMs?: number;
  },
): Promise<number | null> {
  if (opts.explicit !== undefined) return opts.explicit;
  const walls: number[] = [];
  const warm = Math.max(1, opts.warmup);
  const abortAt = opts.abortIfPassExceedsMs;
  for (let i = 0; i < warm; i++) {
    const t0 = opts.now();
    measure();
    const elapsed = opts.now() - t0;
    walls.push(elapsed);
    opts.after?.();
    if (abortAt !== undefined && elapsed >= abortAt) {
      return elapsed;
    }
  }
  // One dedicated full pass for the estimate (matches runBench full-batch probe).
  const t0 = opts.now();
  measure();
  const elapsed = opts.now() - t0;
  walls.push(elapsed);
  opts.after?.();
  if (abortAt !== undefined && elapsed >= abortAt) {
    return elapsed;
  }
  const positive = walls.filter((w) => Number.isFinite(w) && w > 0);
  if (positive.length === 0) return null;
  const sorted = [...positive].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function didNotConvergeResult(input: {
  key: BulkCellKey;
  strategy: BulkStrategyName;
  scenario: BulkScenario;
  paragraphCount: number;
  prepareMs: number | null;
  cacheState: BulkCacheState;
  budget?: CellBudgetAssessment;
  samplingTier?: string;
  samples?: number[];
  summary?: BenchSummary | null;
  truncated?: boolean;
}): BulkCellResult {
  const samples = input.samples ?? [];
  const truncated = input.truncated ?? true;
  const summary =
    input.summary === undefined
      ? samples.length > 0
        ? summarize(samples)
        : null
      : input.summary;
  const totalTimedMs = samples.length > 0 ? samples.reduce((acc, x) => acc + x, 0) : null;
  return {
    key: input.key,
    strategy: input.strategy,
    scenario: input.scenario,
    paragraphCount: input.paragraphCount,
    prepareMs: input.prepareMs,
    setupMs: input.prepareMs,
    layoutMs: summary?.p50 ?? null,
    batchSize: BULK_BATCH_SIZE,
    samples,
    nSamples: samples.length,
    truncated,
    didNotConverge: true,
    summary,
    totalTimedMs,
    perParagraphMs: summary ? summary.p50 / input.paragraphCount : null,
    drift: summary ? cellDrift(summary) : null,
    cacheState: input.cacheState,
    error:
      summary === null
        ? { name: BULK_DID_NOT_CONVERGE_ERROR, message: BULK_DID_NOT_CONVERGE_MESSAGE }
        : null,
    budget: input.budget,
    samplingTier: input.samplingTier,
  };
}

type TimedPass = {
  /** Timed work only (first-render: measureAll(600); re-layout: measureAll(480)). */
  measureTimed: () => number;
  /** Untimed restore after each sample (re-layout: measureAll(600)). */
  afterSample?: () => void;
};

function makeTimedPass(
  prepared: { measureAll: (widthPx: number) => number[] },
  scenario: BulkScenario,
  widthPx: number,
  reLayoutWidthPx: number,
): TimedPass {
  if (scenario === "first-render") {
    return {
      measureTimed: () => sumHeights(prepared.measureAll(widthPx)),
    };
  }
  // re-layout: state is already at widthPx; timed op is only the 600→480 change + reads.
  // Restore to widthPx outside the timer via afterSample.
  return {
    measureTimed: () => sumHeights(prepared.measureAll(reLayoutWidthPx)),
    afterSample: () => {
      prepared.measureAll(widthPx);
    },
  };
}

/**
 * Estimate every planned cell's sample cost (warmup + full pass) without timed samples.
 * Used for Mac-runner preflight and when allowTruncation === false.
 */
export async function estimateBulkSessionBudgets(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<CellBudgetAssessment[]> {
  const cfg = defaultConfig(config);
  const strategies = deps.strategies ?? bulkStrategyMap;
  const fonts = deps.waitForFonts ?? waitForFonts;
  const idle = deps.waitForIdle ?? waitForIdle;
  const now = deps.now ?? (() => performance.now());
  const assessments: CellBudgetAssessment[] = [];

  await fonts();

  for (const strategyName of cfg.strategies) {
    for (const scenario of cfg.scenarios) {
      for (const paragraphCount of cfg.paragraphCounts) {
        const key = bulkCellKey(strategyName, scenario, paragraphCount);
        const explicit = cfg.sampleCostMsByKey?.[key];
        if (explicit !== undefined) {
          const plan = planBulkSampling({
            paragraphCount,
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
          continue;
        }

        hooks.onCellState?.(key, { kind: "running", phase: "warmup" });
        let prepared: Awaited<ReturnType<BulkStrategy["prepareForTexts"]>> | null = null;
        try {
          const texts = bulkFixture(paragraphCount, {
            seed: cfg.seed,
            vocabularySize: cfg.vocabularySize,
            identical: cfg.identical,
          });
          applyBulkCacheState(strategyName, cfg.cacheState!);
          prepared = await strategies[strategyName].prepareForTexts(texts, {
            font: cfg.font,
            scenario,
          });
          const pass = makeTimedPass(prepared, scenario, cfg.widthPx!, cfg.reLayoutWidthPx!);
          if (scenario === "re-layout") {
            prepared.measureAll(cfg.widthPx!);
          }
          const estimatedPassMs = await estimatePassMs(pass.measureTimed, {
            warmup: cfg.warmup!,
            now,
            after: pass.afterSample,
            abortIfPassExceedsMs: BULK_NON_CONVERGENCE_MS,
          });
          const plan = planBulkSampling({
            paragraphCount,
            estimatedPassMs,
            overrideMaxDurationMs: cfg.maxDurationMs,
          });
          const a = assessCellBudget({
            key,
            requestedN: cfg.iterations ?? plan.targetN,
            maxDurationMs: plan.maxDurationMs,
            sampleMs: estimatedPassMs,
          });
          hooks.onBudget?.(a);
          assessments.push(a);
        } catch (error) {
          const a = assessCellBudget({
            key,
            requestedN: cfg.iterations ?? BULK_DEEP_TARGET_N,
            maxDurationMs:
              cfg.maxDurationMs ??
              resolveBulkDurationBudget({
                paragraphCount,
                estimatedPassMs: null,
              }),
            sampleMs: null,
          });
          a.warning = `${a.warning ?? `cell ${key} budget: cannot verify`}; estimate failed: ${errorMessage(error)}`;
          hooks.onBudget?.(a);
          assessments.push(a);
        } finally {
          prepared?.teardown?.();
        }
        hooks.onCellState?.(key, { kind: "pending" });
        await idle();
      }
    }
  }
  return assessments;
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
  const texts = bulkFixture(paragraphCount, {
    seed: config.seed,
    vocabularySize: config.vocabularySize,
    identical: config.identical,
  });
  const cacheState = config.cacheState!;

  hooks.onCellStart?.(key);
  hooks.onCellState?.(key, { kind: "running", phase: "warmup" });

  let prepared: Awaited<ReturnType<BulkStrategy["prepareForTexts"]>> | null = null;
  try {
    const strategy = strategies[strategyName];
    // Clear again before the timed prepare when cold, so a prior preflight
    // estimate cannot warm pretext before this cell's timed samples.
    applyBulkCacheState(strategyName, cacheState);
    prepared = await strategy.prepareForTexts(texts, {
      font: config.font,
      scenario,
    });
    const prepareMs = prepared.prepareMs;
    const pass = makeTimedPass(prepared, scenario, widthPx, reLayoutWidthPx);

    // Establish layout at widthPx once for re-layout before timing / estimate.
    if (scenario === "re-layout") {
      prepared.measureAll(widthPx);
    }

    const estimatedPassMs = await estimatePassMs(pass.measureTimed, {
      warmup: config.warmup!,
      explicit: config.sampleCostMsByKey?.[key],
      now,
      after: pass.afterSample,
      abortIfPassExceedsMs: BULK_NON_CONVERGENCE_MS,
    });

    const plan = planBulkSampling({
      paragraphCount,
      estimatedPassMs,
      overrideMaxDurationMs: config.maxDurationMs,
    });
    const targetN = config.iterations ?? plan.targetN;
    const maxDurationMs = plan.maxDurationMs;
    const tierLabel = samplingTierLabel({
      targetN,
      planTier: plan.tier,
      iterationsOverride: config.iterations,
    });

    const budget = assessCellBudget({
      key,
      requestedN: targetN,
      maxDurationMs,
      sampleMs: estimatedPassMs,
    });
    hooks.onBudget?.(budget);

    if (budget.requiresAllowTruncation && config.allowTruncation === false) {
      throw new BudgetRefusalError(
        budget.warning ??
          `cell budget cannot proceed for n=${targetN} inside maxDurationMs=${maxDurationMs}`,
      );
    }

    // One pass already exceeds the 30 s stop: do not start a timed sample that
    // would block the driver for longer than the convergence window.
    if (estimatedPassMs !== null && estimatedPassMs >= BULK_NON_CONVERGENCE_MS) {
      const result = didNotConvergeResult({
        key,
        strategy: strategyName,
        scenario,
        paragraphCount,
        prepareMs,
        cacheState,
        budget,
        samplingTier: tierLabel,
      });
      hooks.onCellState?.(key, {
        kind: "error",
        message: BULK_DID_NOT_CONVERGE_MESSAGE,
      });
      return result;
    }

    hooks.onCellState?.(key, { kind: "running", phase: "iter" });

    const { timings, truncated, budget: loopBudget } = await runBench(
      {
        measure: () => pass.measureTimed(),
        afterSample: pass.afterSample,
        // Teardown is owned by the outer finally so refusal paths also clean up.
      },
      {
        warmup: 0, // already warmed during estimate
        iterations: targetN,
        batchSize: BULK_BATCH_SIZE,
        maxDurationMs,
        allowTruncation: true, // already assessed above / in preflight
        sampleCostMs: estimatedPassMs ?? undefined,
        cellKey: key,
        now,
        // Macrotask yield so a 30 s stop can resolve before WebDriver times out.
        yieldBetweenSamples: true,
        onProgress: (current, total, phase) => {
          hooks.onCellState?.(key, {
            kind: "running",
            phase,
            progress: { current, total },
          });
        },
      },
    );

    // Hitting the 30 s ceiling without finishing target n is non-convergence,
    // not ordinary short-budget smoke truncation.
    const didNotConverge =
      truncated && maxDurationMs >= BULK_NON_CONVERGENCE_MS;

    if (didNotConverge && timings.length === 0) {
      const result = didNotConvergeResult({
        key,
        strategy: strategyName,
        scenario,
        paragraphCount,
        prepareMs,
        cacheState,
        budget: loopBudget ?? budget,
        samplingTier: tierLabel,
      });
      hooks.onCellState?.(key, {
        kind: "error",
        message: BULK_DID_NOT_CONVERGE_MESSAGE,
      });
      return result;
    }

    if (didNotConverge) {
      const result = didNotConvergeResult({
        key,
        strategy: strategyName,
        scenario,
        paragraphCount,
        prepareMs,
        cacheState,
        budget: loopBudget ?? budget,
        samplingTier: tierLabel,
        samples: timings,
        truncated: true,
      });
      hooks.onCellState?.(key, {
        kind: "done",
        summary: result.summary!,
        prepareMs,
        nSamples: timings.length,
        truncated: true,
      });
      return result;
    }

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
      // Timed layout p50 only; never summed with prepareMs.
      layoutMs: summary.p50,
      batchSize: BULK_BATCH_SIZE,
      samples: timings,
      nSamples: timings.length,
      truncated,
      didNotConverge: false,
      summary,
      totalTimedMs,
      perParagraphMs,
      drift,
      cacheState,
      error: null,
      budget: loopBudget ?? budget,
      samplingTier: tierLabel,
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
    if (error instanceof BudgetRefusalError) throw error;
    const result: BulkCellResult = {
      key,
      strategy: strategyName,
      scenario,
      paragraphCount,
      prepareMs: null,
      setupMs: null,
      layoutMs: null,
      batchSize: BULK_BATCH_SIZE,
      samples: [],
      nSamples: 0,
      truncated: false,
      didNotConverge: false,
      summary: null,
      totalTimedMs: null,
      perParagraphMs: null,
      drift: null,
      cacheState,
      error: {
        name: error instanceof Error ? error.name : "Error",
        message: errorMessage(error),
      },
    };
    hooks.onCellState?.(key, { kind: "error", message: errorMessage(error) });
    return result;
  } finally {
    prepared?.teardown?.();
  }
}

/**
 * Strategy-major × scenario × N bulk session. batchSize is always 1.
 * When allowTruncation === false, estimates every cell first and refuses
 * before any timed sample (same contract as Exp 01 estimateSessionBudgets).
 */
export async function runBulkSession(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<BulkCellResult[]> {
  const cfg = defaultConfig(config);
  const idle = deps.waitForIdle ?? waitForIdle;

  const needsPreflight = cfg.allowTruncation === false || cfg.upfrontBudget === true;
  if (needsPreflight) {
    const assessments = await estimateBulkSessionBudgets(cfg, hooks, deps);
    if (budgetRequiresAllowTruncation(assessments) && cfg.allowTruncation === false) {
      const detail = assessments
        .filter((a) => a.requiresAllowTruncation)
        .map((a) => a.warning ?? a.key ?? "cell")
        .join("; ");
      throw new Error(`budget preflight refused before timing: ${detail}`);
    }
    // Carry verified sample costs into the timed pass so cells do not re-guess.
    const fromEstimate: Record<string, number> = { ...(cfg.sampleCostMsByKey ?? {}) };
    for (const a of assessments) {
      if (a.key && a.sampleMs !== null && a.sampleMs > 0 && fromEstimate[a.key] === undefined) {
        fromEstimate[a.key] = a.sampleMs;
      }
    }
    cfg.sampleCostMsByKey = fromEstimate;
  } else {
    const fonts = deps.waitForFonts ?? waitForFonts;
    await fonts();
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
    vocabularySize: number;
    identical: boolean;
    cacheState: BulkCacheState;
    mode: "bulk";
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
    strategy: BulkStrategyName;
    input: { fixtureId: string; paragraphCount: number };
    scenario: BulkScenario;
    setupMs: number | null;
    prepareMs: number | null;
    /** Timed layout p50 only; never summed with prepareMs. */
    layoutMs: number | null;
    batchSize: typeof BULK_BATCH_SIZE;
    samples: number[];
    nSamples: number;
    truncated: boolean;
    /** AXV-758: stopped under the 30 s rule without finishing target n. */
    didNotConverge: boolean;
    summary: BenchSummary | null;
    totalTimedMs: number | null;
    perParagraphMs: number | null;
    /**
     * Within-cell drift = (max - min) / p50.
     * Not Exp 01 canary drift; not the cross-run CV for ±15% acceptance (AXV-526).
     */
    drift: number | null;
    cacheState: BulkCacheState;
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
  const vocabularySize = cfg.vocabularySize!;
  const identical = cfg.identical!;
  const cacheState = cfg.cacheState!;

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
      maxDurationMs: resolveBulkDurationBudget({
        paragraphCount: Math.max(1, ...cfg.paragraphCounts),
        estimatedPassMs: null,
        overrideMs: cfg.maxDurationMs,
      }),
      cooldownMs: cfg.cooldownMs!,
      lengths: [],
      paragraphCounts: [...cfg.paragraphCounts],
      scenarios: [...cfg.scenarios],
      strategyOrder: [...cfg.strategies],
      seed,
      vocabularySize,
      identical,
      cacheState,
      mode: "bulk",
    },
    fixtures: cfg.paragraphCounts.map((n) => {
      const texts = bulkFixture(n, { seed, vocabularySize, identical });
      const joined = texts.join("\n");
      return {
        id: bulkFixtureId(n, seed, identical),
        generator: "bulkFixture" as const,
        params: { n, seed, identical, vocabularySize },
        chars: joined.length,
        hash: fnv1a64(joined),
        paragraphCount: n,
      };
    }),
    cells: input.cells.map((cell) => ({
      key: cell.key,
      strategy: cell.strategy,
      input: {
        fixtureId: bulkFixtureId(cell.paragraphCount, seed, identical),
        paragraphCount: cell.paragraphCount,
      },
      scenario: cell.scenario,
      setupMs: cell.setupMs,
      prepareMs: cell.prepareMs,
      layoutMs: cell.layoutMs,
      batchSize: BULK_BATCH_SIZE,
      samples: cell.samples,
      nSamples: cell.nSamples,
      truncated: cell.truncated,
      didNotConverge: cell.didNotConverge,
      summary: cell.summary
        ? policySummary(cell.summary, cell.truncated || cell.didNotConverge)
        : null,
      totalTimedMs: cell.totalTimedMs,
      perParagraphMs: cell.perParagraphMs,
      drift: cell.drift,
      cacheState: cell.cacheState,
      error: cell.error,
      ...(cell.budget ? { budget: cell.budget } : {}),
      ...(cell.samplingTier ? { samplingTier: cell.samplingTier } : {}),
    })),
  };
}

export { BULK_STRATEGY_NAMES, BULK_SCENARIOS };

export type BulkHeightProbeRow = {
  width: number;
  domBatched: number[];
  domThrashed: number[];
  canvas: number[];
  pretext: number[];
  /** Max |batched - thrashed| across paragraphs. */
  domMaxAbsDiff: number;
  canvasVsDom: number[];
  pretextVsDom: number[];
  canvasVsPretext: number[];
};

/**
 * Correctness probe for e2e: measure the same N paragraphs with all four
 * series at the given widths. Callers assert DOM modes agree; canvas / pretext
 * deltas are informational (different wrap algorithms than the browser).
 */
export async function probeBulkHeights(opts?: {
  paragraphCount?: number;
  widths?: number[];
  seed?: number;
  vocabularySize?: number;
  font?: string;
}): Promise<BulkHeightProbeRow[]> {
  const paragraphCount = opts?.paragraphCount ?? 10;
  const widths = opts?.widths ?? [600, 480];
  const seed = opts?.seed ?? BULK_FIXTURE_DEFAULTS.seed;
  const vocabularySize =
    opts?.vocabularySize ??
    heapsVocabularySize(paragraphCount, BULK_FIXTURE_DEFAULTS.meanChars);
  const font = opts?.font ?? BENCH_FONT;
  const texts = bulkFixture(paragraphCount, { seed, vocabularySize, identical: false });
  const rows: BulkHeightProbeRow[] = [];

  for (const width of widths) {
    const batched = await bulkDomBatchedStrategy.prepareForTexts(texts, {
      font,
      scenario: "first-render",
    });
    const thrashed = await bulkDomThrashedStrategy.prepareForTexts(texts, {
      font,
      scenario: "first-render",
    });
    const canvas = await bulkCanvasStrategy.prepareForTexts(texts, { font });
    const pretext = await bulkPretextStrategy.prepareForTexts(texts, { font });

    try {
      const domBatched = batched.measureAll(width);
      const domThrashed = thrashed.measureAll(width);
      const canvasH = canvas.measureAll(width);
      const pretextH = pretext.measureAll(width);
      const domMaxAbsDiff = Math.max(
        0,
        ...domBatched.map((h, i) => Math.abs(h - (domThrashed[i] ?? 0))),
      );
      rows.push({
        width,
        domBatched,
        domThrashed,
        canvas: canvasH,
        pretext: pretextH,
        domMaxAbsDiff,
        canvasVsDom: canvasH.map((h, i) => h - (domBatched[i] ?? 0)),
        pretextVsDom: pretextH.map((h, i) => h - (domBatched[i] ?? 0)),
        canvasVsPretext: canvasH.map((h, i) => h - (pretextH[i] ?? 0)),
      });
    } finally {
      batched.teardown?.();
      thrashed.teardown?.();
      canvas.teardown?.();
      pretext.teardown?.();
    }
  }

  return rows;
}
