import { clearCache } from "@chenglou/pretext";
import {
  assessCellBudget,
  type CellBudgetAssessment,
} from "./budget";
import {
  BULK_BATCH_SIZE,
  BULK_CELL_WALL_CAP_MS,
  BULK_DEEP_TARGET_N,
  BULK_DID_NOT_CONVERGE_ERROR,
  BULK_DID_NOT_CONVERGE_MESSAGE,
  BULK_NON_CONVERGENCE_MS,
  BULK_SHALLOW_TARGET_N,
  planBulkSampling,
  resolveBulkDurationBudget,
  type BulkCellStopReason,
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
  BulkPrepareOpts,
  BulkPreparedMeasurer,
  BulkScenario,
  BulkStrategy,
  BulkStrategyName,
} from "./strategies/bulk-types";
import { BULK_SCENARIOS, BULK_STRATEGY_NAMES } from "./strategies/bulk-types";
import type { BenchSummary } from "./types";
import { measureTimerPrecisionMs, type PageEnv } from "./env";
import {
  BELOW_RESOLUTION_FACTOR,
  belowResolutionThresholdMs,
  policySummary,
} from "../results/policy";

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
 * Apply cold-only cache reset before prepareForTexts (AXV-629).
 *
 * Cold / pretext: clearCache() so segmentMetricCaches is empty when prepare
 * starts. Cold / canvas and DOM: no-op here (fresh Map / no warming pass).
 *
 * Warm does not clear; see `preWarmBulkStrategy` for the untimed warming pass
 * that must run before timed prepare on a fresh page.
 *
 * Called before each cell's prepare (including budget preflight). When a
 * per-cell preflight hands off its prepared measurer, the timed pass skips
 * prepare and does not clear again. Without a handoff, a cold timed prepare
 * clears so a prior estimate cannot warm pretext before a fresh timed prepare.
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
 * Untimed warming pass before a warm cell's timed prepare (AXV-629).
 *
 * On a fresh page with only `--n 1000`, leave-alone warm would still measure
 * cold caches on the first cell. This pass populates strategy caches outside
 * prepareMs and outside timed samples, then tears down local handles/DOM.
 *
 * - pretext: prepare + teardown (no clearCache) fills segmentMetricCaches
 * - canvas: prepare into `warmCanvasWordWidths` (created if missing), teardown
 *   keeps the shared Map
 * - DOM: prepare + measureAll(widthPx) + teardown warms font/layout on the tab
 *
 * Returns the session canvas Map (warm canvas only) for the timed prepare to reuse.
 */
export async function preWarmBulkStrategy(input: {
  strategyName: BulkStrategyName;
  cacheState: BulkCacheState;
  texts: string[];
  font: string;
  scenario: BulkScenario;
  widthPx: number;
  strategy: BulkStrategy;
  warmCanvasWordWidths?: Map<string, number>;
}): Promise<Map<string, number> | undefined> {
  if (input.cacheState !== "warm") return input.warmCanvasWordWidths;

  if (input.strategyName === "canvas") {
    const wordWidths = input.warmCanvasWordWidths ?? new Map<string, number>();
    const warmed = await input.strategy.prepareForTexts(input.texts, {
      font: input.font,
      scenario: input.scenario,
      wordWidths,
    });
    warmed.teardown?.();
    return wordWidths;
  }

  const warmed = await input.strategy.prepareForTexts(input.texts, {
    font: input.font,
    scenario: input.scenario,
  });
  try {
    if (
      input.strategyName === "dom-batched" ||
      input.strategyName === "dom-thrashed"
    ) {
      warmed.measureAll(input.widthPx);
    }
  } finally {
    warmed.teardown?.();
  }
  return input.warmCanvasWordWidths;
}

/** Build prepare opts; pass shared wordWidths only for warm canvas. */
export function bulkPrepareOpts(input: {
  strategyName: BulkStrategyName;
  cacheState: BulkCacheState;
  font: string;
  scenario: BulkScenario;
  warmCanvasWordWidths?: Map<string, number>;
}): BulkPrepareOpts {
  const opts: BulkPrepareOpts = {
    font: input.font,
    scenario: input.scenario,
  };
  if (
    input.cacheState === "warm" &&
    input.strategyName === "canvas" &&
    input.warmCanvasWordWidths
  ) {
    opts.wordWidths = input.warmCanvasWordWidths;
  }
  return opts;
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
   * True when the cell stopped under the AXV-758 / AXV-764 cell limits without
   * finishing its target n (or overshot the timed 30 s budget on the last
   * sample). Distinct from ordinary short-budget truncation (smoke).
   */
  didNotConverge: boolean;
  /**
   * Which AXV-764 limit stopped the cell. Absent on older records and when the
   * cell finished inside both limits (or failed for an unrelated error).
   */
  stopReason?: BulkCellStopReason;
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
   * cold (default) or warm (AXV-629). See BulkCacheState, applyBulkCacheState,
   * and preWarmBulkStrategy. Cold clears Pretext before prepare; warm runs an
   * untimed warming pass before timed prepare. When preflight hands off
   * prepared state, the timed pass does not clear or re-warm.
   */
  cacheState?: BulkCacheState;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
  upfrontBudget?: boolean;
  /**
   * Wall ms spent measuring each cell during budget preflight (establish +
   * estimate/warmup + restore). Filled by runBulkSession; not a public opt.
   * Absent for keys whose cost came from a caller-supplied sampleCostMsByKey.
   */
  preflightMeasuredWallMsByKey?: Record<string, number>;
  /**
   * Cell keys whose preflight measurement wall already reached the wall cap
   * (including establish-only with no pass cost). Soft-pathed when
   * allowTruncation is false. Not set for would-truncate-only budgets.
   */
  preflightNonConvergenceKeys?: ReadonlySet<string>;
  /**
   * At most one prepared measurer handed off from that cell's just-finished
   * preflight so re-layout does not establish 600px again. Session-owned;
   * never holds another cell's prepared state while a different cell runs.
   */
  preflightPreparedByKey?: Record<string, BulkPreparedHandoff>;
  /**
   * AXV-629 warm-only session Map for canvas word widths. Filled by
   * preWarmBulkStrategy and reused by timed canvas prepareForTexts. Never set
   * or used when cacheState is cold.
   */
  warmCanvasWordWidths?: Map<string, number>;
};

/** Preflight → timed-cell handoff for a measured cell. */
export type BulkPreparedHandoff = {
  prepared: BulkPreparedMeasurer;
  /** True when re-layout establish already left state at widthPx. */
  establishedAtWidth: boolean;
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

export type EstimatePassResult = {
  estimatedPassMs: number | null;
  /**
   * True when estimate stopped early because a single timed pass already met
   * the 30 s timed budget, or the cell wall (including afterSample) already
   * met the 60 s wall cap.
   */
  abortedForNonConvergence: boolean;
};

function medianPositive(walls: readonly number[]): number | null {
  const positive = walls.filter((w) => Number.isFinite(w) && w > 0);
  if (positive.length === 0) return null;
  const sorted = [...positive].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * True when a budget refusal is the AXV-758 / AXV-764 cell-limit rule (record
 * didNotConverge and continue), not an unrelated AXV-757 refuse (unknown cost,
 * or a short smoke budget that cannot fit the requested n).
 */
export function isBulkNonConvergenceBudget(a: CellBudgetAssessment): boolean {
  if (a.sampleMs !== null && a.sampleMs >= BULK_NON_CONVERGENCE_MS) return true;
  if (a.wouldTruncate && a.maxDurationMs >= BULK_NON_CONVERGENCE_MS) return true;
  return false;
}

/**
 * Classify which AXV-764 limit stopped a cell (prefer wall-cap when both).
 *
 * Timed-budget non-convergence is only when the cell stopped with fewer
 * samples than planned. Finishing the planned n is convergence even if
 * `totalTimedMs` slightly exceeds the 30 s budget (mean pass time can sit
 * above the p50 used to plan; AXV-766).
 */
export function classifyBulkStopReason(input: {
  wallElapsedMs: number;
  totalTimedMs: number;
  truncated: boolean;
  plannedMaxDurationMs: number;
  nSamples: number;
  targetN: number;
}): BulkCellStopReason | undefined {
  const hitWallCap = input.wallElapsedMs >= BULK_CELL_WALL_CAP_MS;
  if (hitWallCap) return "wall-cap";

  const usingFullTimedBudget = input.plannedMaxDurationMs >= BULK_NON_CONVERGENCE_MS;
  if (!usingFullTimedBudget) return undefined;

  // totalTimedMs alone must not flag DNC when every planned sample ran.
  if (input.nSamples < input.targetN) return "timed-budget";
  return undefined;
}

/**
 * When every single-pass wall rounds to 0 (Firefox/Safari 1 ms timers at small N),
 * time a burst of measureAll calls and amortize. Estimate-only; timed samples stay
 * batchSize 1. Mirrors Exp 01 full-batch warmup for coarse timers (AXV-760).
 */
export const BULK_COARSE_ESTIMATE_BURST_MAX = 1024;

/**
 * Estimate one measureAll pass for budgeting (full-batch wall with batchSize 1).
 * `after` runs outside each timed wall sample (re-layout width restore).
 *
 * Aborts further warmup when:
 * - a single measure (not including after) is already >= abortIfPassExceedsMs, or
 * - the cell wall from `cellWallStart` (including afterSample) meets cellWallLimitMs.
 * Does not start another pass once the cell wall is already gone.
 *
 * When every single-pass wall is non-positive (coarse timer), runs an adaptive
 * multi-pass burst and returns elapsed/count so allowTruncation:false campaigns
 * at small N are not refused as "cannot verify sample cost".
 */
async function estimatePassMs(
  measure: () => void,
  opts: {
    warmup: number;
    explicit?: number;
    now: () => number;
    after?: () => void;
    abortIfPassExceedsMs?: number;
    cellWallStart?: number;
    cellWallLimitMs?: number;
  },
): Promise<EstimatePassResult> {
  if (opts.explicit !== undefined) {
    const pass = opts.explicit;
    const aborted =
      (Number.isFinite(pass) && pass > 0 && opts.abortIfPassExceedsMs !== undefined
        ? pass >= opts.abortIfPassExceedsMs
        : false) ||
      (opts.cellWallStart !== undefined &&
        opts.cellWallLimitMs !== undefined &&
        opts.now() - opts.cellWallStart >= opts.cellWallLimitMs);
    return { estimatedPassMs: pass, abortedForNonConvergence: aborted };
  }

  const walls: number[] = [];
  const warm = Math.max(1, opts.warmup);
  const abortAt = opts.abortIfPassExceedsMs;
  const cellStart = opts.cellWallStart;
  const cellLimit = opts.cellWallLimitMs;
  const cellExceeded = (): boolean =>
    cellStart !== undefined &&
    cellLimit !== undefined &&
    opts.now() - cellStart >= cellLimit;

  const runOne = (): { passElapsed: number; aborted: boolean } => {
    if (cellExceeded()) {
      return { passElapsed: 0, aborted: true };
    }
    const t0 = opts.now();
    measure();
    const passElapsed = opts.now() - t0;
    walls.push(passElapsed);
    opts.after?.();
    if (abortAt !== undefined && passElapsed >= abortAt) {
      return { passElapsed, aborted: true };
    }
    if (cellExceeded()) {
      return { passElapsed, aborted: true };
    }
    return { passElapsed, aborted: false };
  };

  for (let i = 0; i < warm; i++) {
    const step = runOne();
    if (step.aborted) {
      return {
        estimatedPassMs: medianPositive(walls) ?? (step.passElapsed > 0 ? step.passElapsed : null),
        abortedForNonConvergence: true,
      };
    }
  }

  // One dedicated full pass for the estimate (matches runBench full-batch probe).
  const last = runOne();
  if (last.aborted) {
    return {
      estimatedPassMs: medianPositive(walls) ?? (last.passElapsed > 0 ? last.passElapsed : null),
      abortedForNonConvergence: true,
    };
  }

  const single = medianPositive(walls);
  if (single !== null) {
    return { estimatedPassMs: single, abortedForNonConvergence: false };
  }

  // Coarse-timer rescue: single passes rounded to 0. Run a growing burst of the
  // same (measure; after) shape as runOne so re-layout restores 600px before the
  // next 600→480 pass. Prefer the mean of positive per-pass measure walls; if
  // every measure still rounds to 0, amort the full burst wall (measure +
  // between-pass restore) as a slight overestimate. Timed samples stay batchSize 1.
  let burst = 16;
  while (burst <= BULK_COARSE_ESTIMATE_BURST_MAX) {
    if (cellExceeded()) {
      return { estimatedPassMs: null, abortedForNonConvergence: true };
    }
    const t0 = opts.now();
    let completed = 0;
    let positiveMeasureSum = 0;
    let positiveMeasureCount = 0;
    let aborted = false;
    for (let i = 0; i < burst; i++) {
      if (cellExceeded()) {
        aborted = true;
        break;
      }
      const m0 = opts.now();
      measure();
      const measureElapsed = opts.now() - m0;
      completed += 1;
      if (measureElapsed > 0) {
        positiveMeasureSum += measureElapsed;
        positiveMeasureCount += 1;
      }
      // Restore outside this pass's measure wall, before the next pass (re-layout).
      opts.after?.();
      if (abortAt !== undefined && measureElapsed >= abortAt) {
        aborted = true;
        break;
      }
      if (cellExceeded()) {
        aborted = true;
        break;
      }
    }
    const wallElapsed = opts.now() - t0;
    if (completed === 0) {
      return { estimatedPassMs: null, abortedForNonConvergence: true };
    }
    if (positiveMeasureCount > 0) {
      const amortized = positiveMeasureSum / positiveMeasureCount;
      return {
        estimatedPassMs: amortized,
        abortedForNonConvergence: aborted || cellExceeded(),
      };
    }
    if (wallElapsed > 0) {
      const amortized = wallElapsed / completed;
      return {
        estimatedPassMs: amortized,
        abortedForNonConvergence: aborted || cellExceeded(),
      };
    }
    burst *= 2;
  }

  return { estimatedPassMs: null, abortedForNonConvergence: false };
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
  stopReason?: BulkCellStopReason;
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
    ...(input.stopReason ? { stopReason: input.stopReason } : {}),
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

export type BulkBudgetPreflight = {
  assessments: CellBudgetAssessment[];
  /**
   * Wall ms spent measuring each cell in this preflight. Only keys that were
   * actually measured (not caller-supplied sampleCostMsByKey).
   */
  measuredWallMsByKey: Record<string, number>;
  /**
   * Keys whose preflight measurement wall already reached the wall cap (or one
   * timed pass was already ≥ 30 s). Not keys that merely would truncate a
   * requested n.
   */
  nonConvergenceKeys: Set<string>;
};

type MeasureOneBulkCellBudgetResult = {
  assessment: CellBudgetAssessment;
  /** Null when cost came from sampleCostMsByKey (no measurement wall). */
  measuredWallMs: number | null;
  nonConvergence: boolean;
  /** Present only when handoffPrepared and the cell still has wall left. */
  handoff: BulkPreparedHandoff | null;
  prepareMs: number | null;
};

function isHardBudgetRefuse(
  a: CellBudgetAssessment,
  nonConvergence: boolean,
): boolean {
  if (!a.requiresAllowTruncation) return false;
  if (nonConvergence) return false;
  if (isBulkNonConvergenceBudget(a)) return false;
  return true;
}

function teardownPreparedHandoffs(handoffs: Record<string, BulkPreparedHandoff>): void {
  for (const key of Object.keys(handoffs)) {
    handoffs[key]?.prepared.teardown?.();
    delete handoffs[key];
  }
}

/**
 * Estimate one cell's sample cost. When handoffPrepared is true and the cell
 * still has wall left, returns the prepared measurer for immediate timed use
 * (re-layout already at widthPx). Otherwise always tears down.
 */
async function measureOneBulkCellBudget(
  strategyName: BulkStrategyName,
  scenario: BulkScenario,
  paragraphCount: number,
  config: ReturnType<typeof defaultConfig>,
  hooks: BulkSessionHooks,
  deps: BulkSessionDeps,
  opts: { handoffPrepared?: boolean } = {},
): Promise<MeasureOneBulkCellBudgetResult> {
  const strategies = deps.strategies ?? bulkStrategyMap;
  const now = deps.now ?? (() => performance.now());
  const handoffPrepared = opts.handoffPrepared === true;
  const key = bulkCellKey(strategyName, scenario, paragraphCount);
  const explicit = config.sampleCostMsByKey?.[key];

  if (explicit !== undefined) {
    const plan = planBulkSampling({
      paragraphCount,
      estimatedPassMs: explicit,
      overrideMaxDurationMs: config.maxDurationMs,
    });
    const a = assessCellBudget({
      key,
      requestedN: config.iterations ?? plan.targetN,
      maxDurationMs: plan.maxDurationMs,
      sampleMs: explicit,
    });
    const nonConvergence = explicit >= BULK_NON_CONVERGENCE_MS;
    hooks.onBudget?.(a);
    return {
      assessment: a,
      measuredWallMs: null,
      nonConvergence,
      handoff: null,
      prepareMs: null,
    };
  }

  hooks.onCellState?.(key, { kind: "running", phase: "warmup" });
  let prepared: BulkPreparedMeasurer | null = null;
  let handoff: BulkPreparedHandoff | null = null;
  try {
    const texts = bulkFixture(paragraphCount, {
      seed: config.seed,
      vocabularySize: config.vocabularySize,
      identical: config.identical,
    });
    const cacheState = config.cacheState!;
    applyBulkCacheState(strategyName, cacheState);
    // Warm: untimed pass so prepareMs below measures a populated cache.
    config.warmCanvasWordWidths = await preWarmBulkStrategy({
      strategyName,
      cacheState,
      texts,
      font: config.font!,
      scenario,
      widthPx: config.widthPx!,
      strategy: strategies[strategyName],
      warmCanvasWordWidths: config.warmCanvasWordWidths,
    });
    prepared = await strategies[strategyName].prepareForTexts(
      texts,
      bulkPrepareOpts({
        strategyName,
        cacheState,
        font: config.font!,
        scenario,
        warmCanvasWordWidths: config.warmCanvasWordWidths,
      }),
    );
    const prepareMs = prepared.prepareMs;
    const pass = makeTimedPass(prepared, scenario, config.widthPx!, config.reLayoutWidthPx!);
    const cellWallStart = now();
    if (scenario === "re-layout") {
      prepared.measureAll(config.widthPx!);
    }
    const estimate = await estimatePassMs(pass.measureTimed, {
      warmup: config.warmup!,
      now,
      after: pass.afterSample,
      abortIfPassExceedsMs: BULK_NON_CONVERGENCE_MS,
      cellWallStart,
      cellWallLimitMs: BULK_CELL_WALL_CAP_MS,
    });
    const measuredWallMs = now() - cellWallStart;
    const estimatedPassMs = estimate.estimatedPassMs;
    const plan = planBulkSampling({
      paragraphCount,
      estimatedPassMs,
      overrideMaxDurationMs: config.maxDurationMs,
    });
    const a = assessCellBudget({
      key,
      requestedN: config.iterations ?? plan.targetN,
      maxDurationMs: plan.maxDurationMs,
      sampleMs: estimatedPassMs,
    });
    let nonConvergence = false;
    if (estimate.abortedForNonConvergence || measuredWallMs >= BULK_CELL_WALL_CAP_MS) {
      nonConvergence = true;
      a.warning =
        (a.warning ? `${a.warning}; ` : "") +
        `${BULK_DID_NOT_CONVERGE_MESSAGE} during estimate`;
      a.requiresAllowTruncation = true;
      if (a.sampleMs === null) {
        a.status = "would_truncate";
        a.wouldTruncate = true;
        a.unknown = false;
      } else if (a.sampleMs < BULK_NON_CONVERGENCE_MS) {
        a.wouldTruncate = true;
        a.status = "would_truncate";
      }
    } else if (handoffPrepared) {
      handoff = {
        prepared,
        establishedAtWidth: scenario === "re-layout",
      };
      prepared = null;
    }
    hooks.onBudget?.(a);
    return {
      assessment: a,
      measuredWallMs,
      nonConvergence,
      handoff,
      prepareMs,
    };
  } catch (error) {
    const a = assessCellBudget({
      key,
      requestedN: config.iterations ?? BULK_DEEP_TARGET_N,
      maxDurationMs:
        config.maxDurationMs ??
        resolveBulkDurationBudget({
          paragraphCount,
          estimatedPassMs: null,
        }),
      sampleMs: null,
    });
    a.warning = `${a.warning ?? `cell ${key} budget: cannot verify`}; estimate failed: ${errorMessage(error)}`;
    hooks.onBudget?.(a);
    return {
      assessment: a,
      measuredWallMs: null,
      nonConvergence: false,
      handoff: null,
      prepareMs: prepared?.prepareMs ?? null,
    };
  } finally {
    if (!handoff) prepared?.teardown?.();
  }
}

/**
 * Estimate every planned cell's sample cost without timed samples.
 * Always tears down after each cell (max one prepared live). Used by
 * estimateBulkSessionBudgets (Mac runner / page API).
 */
async function runBulkBudgetPreflight(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<BulkBudgetPreflight> {
  const cfg = defaultConfig(config);
  const fonts = deps.waitForFonts ?? waitForFonts;
  const idle = deps.waitForIdle ?? waitForIdle;
  const assessments: CellBudgetAssessment[] = [];
  const measuredWallMsByKey: Record<string, number> = {};
  const nonConvergenceKeys = new Set<string>();

  await fonts();

  for (const strategyName of cfg.strategies) {
    for (const scenario of cfg.scenarios) {
      for (const paragraphCount of cfg.paragraphCounts) {
        const key = bulkCellKey(strategyName, scenario, paragraphCount);
        const one = await measureOneBulkCellBudget(
          strategyName,
          scenario,
          paragraphCount,
          cfg,
          hooks,
          deps,
          { handoffPrepared: false },
        );
        assessments.push(one.assessment);
        if (one.measuredWallMs !== null) {
          measuredWallMsByKey[key] = one.measuredWallMs;
        }
        if (one.nonConvergence) nonConvergenceKeys.add(key);
        hooks.onCellState?.(key, { kind: "pending" });
        await idle();
      }
    }
  }
  return { assessments, measuredWallMsByKey, nonConvergenceKeys };
}

/** Public budget preflight: assessments only (Mac runner / page API). Always tears down. */
export async function estimateBulkSessionBudgets(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<CellBudgetAssessment[]> {
  const { assessments } = await runBulkBudgetPreflight(config, hooks, deps);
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

  let prepared: BulkPreparedMeasurer | null = null;
  try {
    const strategy = strategies[strategyName];
    // Preflight measurement wall (allowTruncation false / upfrontBudget) counts
    // toward this cell's 30 s stop. Caller-supplied sampleCostMsByKey has no entry.
    const priorWallMs = config.preflightMeasuredWallMsByKey?.[key] ?? 0;
    const preflightNonConvergence =
      config.preflightNonConvergenceKeys?.has(key) === true;

    // Reuse preflight prepared state when present so re-layout does not establish
    // 600px a second time inside the cell wall. Cold clear already ran before
    // that preflight prepare; do not clear again (would invalidate handed-off state).
    const handoff = config.preflightPreparedByKey?.[key];
    let establishedAtWidth = false;
    if (handoff) {
      prepared = handoff.prepared;
      establishedAtWidth = handoff.establishedAtWidth;
      delete config.preflightPreparedByKey?.[key];
    } else {
      // Clear again before the timed prepare when cold, so a prior preflight
      // estimate cannot warm pretext before this cell's timed samples.
      applyBulkCacheState(strategyName, cacheState);
      // Warm: untimed pass so the timed prepareMs below sees populated caches.
      config.warmCanvasWordWidths = await preWarmBulkStrategy({
        strategyName,
        cacheState,
        texts,
        font: config.font!,
        scenario,
        widthPx,
        strategy,
        warmCanvasWordWidths: config.warmCanvasWordWidths,
      });
      prepared = await strategy.prepareForTexts(
        texts,
        bulkPrepareOpts({
          strategyName,
          cacheState,
          font: config.font!,
          scenario,
          warmCanvasWordWidths: config.warmCanvasWordWidths,
        }),
      );
    }
    const prepareMs = prepared.prepareMs;
    const pass = makeTimedPass(prepared, scenario, widthPx, reLayoutWidthPx);

    const emitNonConvergenceEarly = (
      tierLabel: string,
      budget?: CellBudgetAssessment,
      stopReason: BulkCellStopReason = "wall-cap",
    ): BulkCellResult => {
      const result = didNotConvergeResult({
        key,
        strategy: strategyName,
        scenario,
        paragraphCount,
        prepareMs,
        cacheState,
        budget,
        samplingTier: tierLabel,
        stopReason,
      });
      hooks.onCellState?.(key, {
        kind: "error",
        message: BULK_DID_NOT_CONVERGE_MESSAGE,
      });
      return result;
    };

    // Already spent the wall cap in preflight: do not establish or time again.
    if (priorWallMs >= BULK_CELL_WALL_CAP_MS || preflightNonConvergence) {
      const plan = planBulkSampling({
        paragraphCount,
        estimatedPassMs: config.sampleCostMsByKey?.[key] ?? null,
        overrideMaxDurationMs: config.maxDurationMs,
      });
      const tierLabel = samplingTierLabel({
        targetN: config.iterations ?? plan.targetN,
        planTier: plan.tier,
        iterationsOverride: config.iterations,
      });
      const sampleMs = config.sampleCostMsByKey?.[key] ?? null;
      const budget = assessCellBudget({
        key,
        requestedN: config.iterations ?? plan.targetN,
        maxDurationMs: plan.maxDurationMs,
        sampleMs,
      });
      hooks.onBudget?.(budget);
      const stopReason: BulkCellStopReason =
        sampleMs !== null && sampleMs >= BULK_NON_CONVERGENCE_MS
          ? "timed-budget"
          : "wall-cap";
      return emitNonConvergenceEarly(tierLabel, budget, stopReason);
    }

    // Cell wall for AXV-764: prior preflight measure + establish + estimate + timed loop.
    const localWallStart = now();
    const cellWallElapsed = () => priorWallMs + (now() - localWallStart);

    // Establish layout at widthPx once for re-layout before timing / estimate.
    // Skip when preflight already established and handed off state at widthPx.
    if (scenario === "re-layout" && !establishedAtWidth) {
      prepared.measureAll(widthPx);
    }

    const estimate = await estimatePassMs(pass.measureTimed, {
      warmup: config.warmup!,
      explicit: config.sampleCostMsByKey?.[key],
      now,
      after: pass.afterSample,
      abortIfPassExceedsMs: BULK_NON_CONVERGENCE_MS,
      // Limit remaining cell wall, not a fresh 60 s, when priorWallMs > 0.
      cellWallStart: localWallStart - priorWallMs,
      cellWallLimitMs: BULK_CELL_WALL_CAP_MS,
    });
    const estimatedPassMs = estimate.estimatedPassMs;

    const plan = planBulkSampling({
      paragraphCount,
      estimatedPassMs,
      overrideMaxDurationMs: config.maxDurationMs,
    });
    const targetN = config.iterations ?? plan.targetN;
    const plannedMaxDurationMs = plan.maxDurationMs;
    const tierLabel = samplingTierLabel({
      targetN,
      planTier: plan.tier,
      iterationsOverride: config.iterations,
    });

    const budget = assessCellBudget({
      key,
      requestedN: targetN,
      maxDurationMs: plannedMaxDurationMs,
      sampleMs: estimatedPassMs,
    });
    hooks.onBudget?.(budget);

    const emitNonConvergence = (input: {
      samples?: number[];
      truncated?: boolean;
      budget?: CellBudgetAssessment;
      stopReason?: BulkCellStopReason;
    }): BulkCellResult => {
      const samples = input.samples ?? [];
      const totalTimedMs = samples.reduce((acc, x) => acc + x, 0);
      const stopReason =
        input.stopReason ??
        classifyBulkStopReason({
          wallElapsedMs: cellWallElapsed(),
          totalTimedMs,
          truncated: input.truncated ?? true,
          plannedMaxDurationMs,
          nSamples: samples.length,
          targetN,
        }) ??
        (estimatedPassMs !== null && estimatedPassMs >= BULK_NON_CONVERGENCE_MS
          ? "timed-budget"
          : cellWallElapsed() >= BULK_CELL_WALL_CAP_MS
            ? "wall-cap"
            : "timed-budget");
      const result = didNotConvergeResult({
        key,
        strategy: strategyName,
        scenario,
        paragraphCount,
        prepareMs,
        cacheState,
        budget: input.budget ?? budget,
        samplingTier: tierLabel,
        samples: input.samples,
        truncated: input.truncated,
        stopReason,
      });
      if (result.summary) {
        hooks.onCellState?.(key, {
          kind: "done",
          summary: result.summary,
          prepareMs,
          nSamples: result.nSamples,
          truncated: result.truncated,
        });
      } else {
        hooks.onCellState?.(key, {
          kind: "error",
          message: BULK_DID_NOT_CONVERGE_MESSAGE,
        });
      }
      return result;
    };

    // AXV-758 / AXV-764: cell-limit rule records didNotConverge and continues.
    // Other AXV-757 refusals (unknown cost, short smoke budget) still throw.
    if (budget.requiresAllowTruncation && config.allowTruncation === false) {
      if (
        isBulkNonConvergenceBudget(budget) ||
        estimate.abortedForNonConvergence ||
        preflightNonConvergence
      ) {
        return emitNonConvergence({});
      }
      throw new BudgetRefusalError(
        budget.warning ??
          `cell budget cannot proceed for n=${targetN} inside maxDurationMs=${plannedMaxDurationMs}`,
      );
    }

    // Estimate already used the wall cap, or one timed pass cannot finish inside 30 s.
    if (
      estimate.abortedForNonConvergence ||
      (estimatedPassMs !== null && estimatedPassMs >= BULK_NON_CONVERGENCE_MS) ||
      cellWallElapsed() >= BULK_CELL_WALL_CAP_MS
    ) {
      return emitNonConvergence({});
    }

    // Ordinary timed-loop budget stays the planned duration (e.g. 5 s floor).
    // Yield and afterSample restore must not spend that budget; the 60 s wall
    // stop below still includes them so new samples are not started after the cap.
    if (cellWallElapsed() >= BULK_CELL_WALL_CAP_MS) {
      return emitNonConvergence({ stopReason: "wall-cap" });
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
        maxDurationMs: plannedMaxDurationMs,
        allowTruncation: true, // already assessed above / in preflight
        sampleCostMs: estimatedPassMs ?? undefined,
        cellKey: key,
        now,
        // Macrotask yield so a wall-cap stop can resolve before WebDriver times out.
        yieldBetweenSamples: true,
        shouldStopWall: () => cellWallElapsed() >= BULK_CELL_WALL_CAP_MS,
        onProgress: (current, total, phase) => {
          hooks.onCellState?.(key, {
            kind: "running",
            phase,
            progress: { current, total },
          });
        },
      },
    );

    const totalTimedMs = timings.reduce((acc, x) => acc + x, 0);
    const stopReason = classifyBulkStopReason({
      wallElapsedMs: cellWallElapsed(),
      totalTimedMs,
      truncated,
      plannedMaxDurationMs,
      nSamples: timings.length,
      targetN,
    });
    const didNotConverge = stopReason !== undefined;

    if (didNotConverge) {
      return emitNonConvergence({
        samples: timings,
        truncated: truncated || timings.length < targetN,
        budget: loopBudget ?? budget,
        stopReason,
      });
    }

    const summary = summarize(timings);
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
 *
 * When allowTruncation === false or upfrontBudget === true, each cell is
 * estimated immediately before it is timed. The prepared measurer is handed
 * to that cell's timed pass only (re-layout establishes 600px once), then
 * torn down before the next cell. Hard AXV-757 refusals (unknown cost, short
 * smoke budget) abort before that cell's timed samples; caller-supplied costs
 * that hard-refuse are scanned before any cell runs. AXV-758 / AXV-764
 * cell-limit refusals do not abort: those cells record didNotConverge
 * and other cells continue.
 */
export async function runBulkSession(
  config: BulkSessionConfig,
  hooks: BulkSessionHooks = {},
  deps: BulkSessionDeps = {},
): Promise<BulkCellResult[]> {
  const cfg = defaultConfig(config);
  const idle = deps.waitForIdle ?? waitForIdle;
  const fonts = deps.waitForFonts ?? waitForFonts;
  const needsPreflight = cfg.allowTruncation === false || cfg.upfrontBudget === true;

  await fonts();

  // Caller-supplied costs: refuse hard AXV-757 budgets before any cell work.
  if (cfg.allowTruncation === false && cfg.sampleCostMsByKey) {
    const hardExplicit: CellBudgetAssessment[] = [];
    for (const strategyName of cfg.strategies) {
      for (const scenario of cfg.scenarios) {
        for (const paragraphCount of cfg.paragraphCounts) {
          const key = bulkCellKey(strategyName, scenario, paragraphCount);
          const explicit = cfg.sampleCostMsByKey[key];
          if (explicit === undefined) continue;
          const one = await measureOneBulkCellBudget(
            strategyName,
            scenario,
            paragraphCount,
            cfg,
            hooks,
            deps,
          );
          if (isHardBudgetRefuse(one.assessment, one.nonConvergence)) {
            hardExplicit.push(one.assessment);
          }
        }
      }
    }
    if (hardExplicit.length > 0) {
      const detail = hardExplicit.map((a) => a.warning ?? a.key ?? "cell").join("; ");
      throw new Error(`budget preflight refused before timing: ${detail}`);
    }
  }

  const all: BulkCellResult[] = [];
  const handoffSlot: Record<string, BulkPreparedHandoff> = {};
  const measuredWallMsByKey: Record<string, number> = {
    ...(cfg.preflightMeasuredWallMsByKey ?? {}),
  };
  const nonConvergenceKeys = new Set<string>(cfg.preflightNonConvergenceKeys ?? []);
  const sampleCostMsByKey: Record<string, number> = { ...(cfg.sampleCostMsByKey ?? {}) };
  cfg.preflightPreparedByKey = handoffSlot;
  cfg.preflightMeasuredWallMsByKey = measuredWallMsByKey;
  cfg.preflightNonConvergenceKeys = nonConvergenceKeys;
  cfg.sampleCostMsByKey = sampleCostMsByKey;

  try {
    for (const strategyName of cfg.strategies) {
      for (const scenario of cfg.scenarios) {
        for (const paragraphCount of cfg.paragraphCounts) {
          const key = bulkCellKey(strategyName, scenario, paragraphCount);
          // Never leave a prior cell's prepared DOM attached into this cell.
          teardownPreparedHandoffs(handoffSlot);

          if (needsPreflight && sampleCostMsByKey[key] === undefined) {
            const one = await measureOneBulkCellBudget(
              strategyName,
              scenario,
              paragraphCount,
              cfg,
              hooks,
              deps,
              { handoffPrepared: true },
            );
            if (one.measuredWallMs !== null) {
              measuredWallMsByKey[key] = one.measuredWallMs;
            }
            if (
              one.assessment.sampleMs !== null &&
              one.assessment.sampleMs > 0 &&
              sampleCostMsByKey[key] === undefined
            ) {
              sampleCostMsByKey[key] = one.assessment.sampleMs;
            }
            if (one.nonConvergence) {
              nonConvergenceKeys.add(key);
            }

            if (
              cfg.allowTruncation === false &&
              isHardBudgetRefuse(one.assessment, one.nonConvergence)
            ) {
              one.handoff?.prepared.teardown?.();
              const detail = one.assessment.warning ?? key;
              throw new Error(`budget preflight refused before timing: ${detail}`);
            }

            if (one.nonConvergence) {
              // Wall already spent in this cell's estimate; record and continue.
              hooks.onCellStart?.(key);
              const plan = planBulkSampling({
                paragraphCount,
                estimatedPassMs: one.assessment.sampleMs,
                overrideMaxDurationMs: cfg.maxDurationMs,
              });
              const tierLabel = samplingTierLabel({
                targetN: cfg.iterations ?? plan.targetN,
                planTier: plan.tier,
                iterationsOverride: cfg.iterations,
              });
              const sampleMs = one.assessment.sampleMs;
              const stopReason: BulkCellStopReason =
                sampleMs !== null && sampleMs >= BULK_NON_CONVERGENCE_MS
                  ? "timed-budget"
                  : "wall-cap";
              const result = didNotConvergeResult({
                key,
                strategy: strategyName,
                scenario,
                paragraphCount,
                prepareMs: one.prepareMs,
                cacheState: cfg.cacheState!,
                budget: one.assessment,
                samplingTier: tierLabel,
                stopReason,
              });
              hooks.onCellState?.(key, {
                kind: "error",
                message: BULK_DID_NOT_CONVERGE_MESSAGE,
              });
              all.push(result);
              hooks.onCellDone?.(result);
              await idle();
              if (cfg.cooldownMs) await sleep(cfg.cooldownMs);
              continue;
            }

            if (one.handoff) {
              handoffSlot[key] = one.handoff;
            }
          } else if (
            needsPreflight &&
            sampleCostMsByKey[key] !== undefined &&
            sampleCostMsByKey[key]! >= BULK_NON_CONVERGENCE_MS
          ) {
            nonConvergenceKeys.add(key);
          }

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
  } finally {
    teardownPreparedHandoffs(handoffSlot);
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
    /** AXV-758 / AXV-764: stopped under timed 30 s / wall 60 s without finishing target n. */
    didNotConverge: boolean;
    /** Which limit stopped the cell (absent on older records / clean finish). */
    stopReason?: BulkCellStopReason;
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
      ...(cell.stopReason ? { stopReason: cell.stopReason } : {}),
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

/**
 * Bulk canary only (Mac runner). Timed bulk cells stay batchSize 1 (AXV-522).
 * The canary times a wall of many measureAll calls so start/end p50 stay well
 * above browser timer resolution on Firefox/Safari 1 ms timers and Chrome
 * ~0.1 ms timers, where a single canvas-first-render-n10 sample rounds to 0.
 *
 * AXV-765: grow the batch until p50 >= bulkCanaryP50FloorMs(timerPrecision),
 * then reuse that batch for the end canary. A sub-resolution wall (e.g. 3 ms
 * on a 1 ms Safari timer) makes a 2 ms tick look like 67% drift.
 */
export const BULK_CANARY_DEFAULT_BATCH_SIZE = 1000;
export const BULK_CANARY_DEFAULT_ITERATIONS = 50;
export const BULK_CANARY_DEFAULT_WARMUP = 5;
/**
 * Upper bound while doubling toward the resolution floor. 262144 covers the
 * Safari n10 case from exp02-matrix-20261209 (~3 ms at batch 1000 → ~50 ms
 * near batch 17k) with room to spare, without multi-minute canary walls.
 */
export const BULK_CANARY_MAX_BATCH_SIZE = 262_144;
/**
 * Absolute headroom above the 20× timer-precision floor (AXV-765).
 * On a 1 ms Safari timer, 20× is only 20 ms: one tick is 5% of p50, and the
 * failed matrix swings (3→5 ms) are a 2 ms change. At 50 ms one tick is 2%
 * and a 2 ms swing is 4%, under the 10% drift gate without a huge canary.
 */
export const BULK_CANARY_TARGET_P50_MS = 50;

/** p50 floor for bulk canary: max(target headroom, 20 × timerPrecisionMs). */
export function bulkCanaryP50FloorMs(timerPrecisionMs: number): number {
  const precision = Number.isFinite(timerPrecisionMs) && timerPrecisionMs > 0 ? timerPrecisionMs : 1;
  return Math.max(BULK_CANARY_TARGET_P50_MS, belowResolutionThresholdMs(precision));
}

export type BulkCanaryOpts = {
  paragraphCount?: number;
  /** measureAll calls per canary sample. Default 1000. Not used for timed bulk cells. */
  canaryBatchSize?: number;
  /**
   * When true (default), double canaryBatchSize until p50 meets the resolution
   * floor. Set false for the end canary so it reuses the start batch exactly.
   */
  growBatchToFloor?: boolean;
  /** Override measured performance.now() step (ms). Tests inject a 1 ms floor. */
  timerPrecisionMs?: number;
  /** Override BULK_CANARY_MAX_BATCH_SIZE (tests). */
  maxCanaryBatchSize?: number;
  iterations?: number;
  warmup?: number;
  seed?: number;
  vocabularySize?: number;
  font?: string;
  widthPx?: number;
  label?: string;
};

export type BulkCanaryResult = {
  /** e.g. canvas-first-render-n10-canaryx1000 */
  cell: string;
  /**
   * Median wall ms of one canary batch (canaryBatchSize × measureAll).
   * Not amortized; must be >0 for CanarySchema.
   */
  p50: number;
  canaryBatchSize: number;
  paragraphCount: number;
  samples: number[];
  nSamples: number;
  label: string | null;
};

export function bulkCanaryCellKey(paragraphCount: number, canaryBatchSize: number): string {
  return `canvas-first-render-n${paragraphCount}-canaryx${canaryBatchSize}`;
}

/**
 * Measure a canary p50 for bulk campaigns. Uses canvas first-render only.
 * By default grows canaryBatchSize (doubling) until p50 meets
 * bulkCanaryP50FloorMs(timerPrecision). Pass growBatchToFloor: false to reuse
 * a settled start-canary batch for the end bookend (AXV-765).
 */
export async function runBulkCanary(
  opts: BulkCanaryOpts = {},
  deps: BulkSessionDeps = {},
): Promise<BulkCanaryResult> {
  const strategies = deps.strategies ?? bulkStrategyMap;
  const fonts = deps.waitForFonts ?? waitForFonts;
  const now = deps.now ?? (() => performance.now());
  const paragraphCount = opts.paragraphCount ?? 10;
  const iterations = opts.iterations ?? BULK_CANARY_DEFAULT_ITERATIONS;
  const warmup = opts.warmup ?? BULK_CANARY_DEFAULT_WARMUP;
  const seed = opts.seed ?? BULK_FIXTURE_DEFAULTS.seed;
  const font = opts.font ?? BENCH_FONT;
  const widthPx = opts.widthPx ?? 600;
  const vocabularySize =
    opts.vocabularySize ?? heapsVocabularySize(paragraphCount, BULK_FIXTURE_DEFAULTS.meanChars);
  const growBatchToFloor = opts.growBatchToFloor !== false;
  const maxBatch = Math.max(
    1,
    opts.maxCanaryBatchSize ?? BULK_CANARY_MAX_BATCH_SIZE,
  );
  // Injected now() (unit tests) skips the busy-wait probe; browsers measure.
  const timerPrecisionMs =
    opts.timerPrecisionMs ?? (deps.now ? 1 : measureTimerPrecisionMs());
  const p50FloorMs = bulkCanaryP50FloorMs(timerPrecisionMs);

  await fonts();
  applyBulkCacheState("canvas", "cold");
  const texts = bulkFixture(paragraphCount, {
    seed,
    vocabularySize,
    identical: false,
  });
  const prepared = await strategies.canvas.prepareForTexts(texts, {
    font,
    scenario: "first-render",
  });

  try {
    let canaryBatchSize = Math.max(1, opts.canaryBatchSize ?? BULK_CANARY_DEFAULT_BATCH_SIZE);
    if (canaryBatchSize > maxBatch) {
      throw new Error(
        `bulk canary: canaryBatchSize ${canaryBatchSize} exceeds max ${maxBatch}`,
      );
    }

    const timeOneBatch = (batch: number): number => {
      const t0 = now();
      for (let j = 0; j < batch; j++) {
        prepared.measureAll(widthPx);
      }
      return now() - t0;
    };

    const warm = (batch: number) => {
      for (let i = 0; i < Math.max(1, warmup); i++) {
        timeOneBatch(batch);
      }
    };

    const measureAtBatch = (batch: number) => {
      const samples: number[] = [];
      for (let i = 0; i < iterations; i++) {
        samples.push(timeOneBatch(batch));
      }
      return { samples, summary: summarize(samples) };
    };

    // Warmup (discarded).
    warm(canaryBatchSize);

    if (!growBatchToFloor) {
      const { samples, summary } = measureAtBatch(canaryBatchSize);
      if (!(summary.p50 > 0)) {
        throw new Error(
          `bulk canary: locked batch ${canaryBatchSize} still measured p50=${summary.p50} ` +
            `for canvas-first-render-n${paragraphCount} (timerPrecisionMs=${timerPrecisionMs})`,
        );
      }
      return {
        cell: bulkCanaryCellKey(paragraphCount, canaryBatchSize),
        p50: summary.p50,
        canaryBatchSize,
        paragraphCount,
        samples,
        nSamples: samples.length,
        label: opts.label ?? null,
      };
    }

    let lastP50 = 0;
    while (canaryBatchSize <= maxBatch) {
      const { samples, summary } = measureAtBatch(canaryBatchSize);
      lastP50 = summary.p50;
      if (summary.p50 >= p50FloorMs) {
        return {
          cell: bulkCanaryCellKey(paragraphCount, canaryBatchSize),
          p50: summary.p50,
          canaryBatchSize,
          paragraphCount,
          samples,
          nSamples: samples.length,
          label: opts.label ?? null,
        };
      }
      const next = canaryBatchSize * 2;
      if (next > maxBatch || next <= canaryBatchSize) {
        break;
      }
      canaryBatchSize = next;
      // Re-warm at the larger batch so the next loop is not cold.
      warm(canaryBatchSize);
    }

    throw new Error(
      `bulk canary: p50 ${lastP50}ms below floor ${p50FloorMs}ms ` +
        `(${BELOW_RESOLUTION_FACTOR}×timerPrecisionMs=${timerPrecisionMs}, ` +
        `target=${BULK_CANARY_TARGET_P50_MS}ms) for canvas-first-render-n${paragraphCount} ` +
        `at max canaryBatchSize ${maxBatch}`,
    );
  } finally {
    prepared.teardown?.();
  }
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
