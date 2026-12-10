import {
  assessCellBudget,
  budgetRequiresAllowTruncation,
  type CellBudgetAssessment,
} from "./budget";
import { ensureBenchFont } from "./font";
import { BENCH_DEFAULTS, runBench } from "./run-bench";
import { summarize } from "./summarize";
import { loremOfLength } from "./text-fixtures";
import { canvasStrategy } from "./strategies/canvas";
import { domStrategy } from "./strategies/dom";
import { pretextStrategy } from "./strategies/pretext";
import type { Strategy, StrategyName } from "./strategies/types";
import type { BenchSummary } from "./types";

export const strategyMap: Record<StrategyName, Strategy> = {
  dom: domStrategy,
  canvas: canvasStrategy,
  pretext: pretextStrategy,
};

export type CellKey = `${StrategyName}-${number}`;

export function cellKey(strategy: StrategyName, length: number): CellKey {
  return `${strategy}-${length}`;
}

export type CellState =
  | { kind: "pending" }
  | { kind: "running"; phase: "warmup" | "iter"; progress?: { current: number; total: number } }
  | { kind: "done"; summary: BenchSummary; setupMs: number; nSamples: number; truncated: boolean }
  | { kind: "error"; message: string };

/** One finished cell, with raw samples. Becomes `cells[]` in the page run record. */
export type CellResult = {
  key: CellKey;
  strategy: StrategyName;
  length: number;
  setupMs: number | null;
  batchSize: number;
  /** ms per call, one value per batch (each is the mean of `batchSize` calls). */
  samples: number[];
  nSamples: number;
  /** True when the timed loop stopped on maxDurationMs before reaching `iterations`. */
  truncated: boolean;
  summary: BenchSummary | null;
  error: { name: string; message: string } | null;
  /** Budget assessment from warmup or an explicit sample cost, when known. */
  budget?: CellBudgetAssessment;
};

export type SessionConfig = {
  lengths: number[];
  /** Executed in this order, one strategy at a time, all lengths per strategy. */
  strategies: StrategyName[];
  containerWidthPx: number;
  warmup: number;
  iterations: number;
  /** Omit to use the runBench default (1000). */
  batchSize?: number;
  /** Omit to use the runBench default (5000). */
  maxDurationMs?: number;
  /** Extra pause after each cell, on top of the idle wait. Default 0. */
  cooldownMs?: number;
  /** CSS font shorthand. Default BENCH_FONT. */
  font?: string;
  /**
   * When false, refuse before any timed samples if a cell cannot fit or the cost
   * cannot be verified. Default true for UI / smoke.
   */
  allowTruncation?: boolean;
  /** Explicit per-sample costs (ms) keyed by cell key, e.g. { "dom-5000": 270 }. */
  sampleCostMsByKey?: Record<string, number>;
  /**
   * When true, estimate every cell before timing any and refuse the whole session
   * if budget policy blocks. When false/omit, estimate per cell just before its
   * timed loop (still via onBudget before samples).
   */
  upfrontBudget?: boolean;
};

export type SessionHooks = {
  onCellState?: (key: CellKey, state: CellState) => void;
  onCellStart?: (key: CellKey) => void;
  onCellDone?: (result: CellResult) => void;
  /** Fired when a cell's budget is known, before that cell's timed samples. */
  onBudget?: (assessment: CellBudgetAssessment) => void;
};

export type SessionDeps = {
  strategies?: Record<StrategyName, Strategy>;
  waitForFonts?: () => Promise<void>;
  waitForIdle?: () => Promise<void>;
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Cap for requestIdleCallback so a page that never goes "idle" (Safari after a
 * long sync burst, locked screen, background tab) cannot hang the bench forever.
 * AXV-767: Safari 27 hung in estimateBulkBudgets with WebContent at ~0% CPU and
 * the main thread in mach_msg when rIC was scheduled with no timeout after the
 * heavier primed start canary on the same page.
 */
export const WAIT_FOR_IDLE_TIMEOUT_MS = 500;

export function waitForIdle(timeoutMs: number = WAIT_FOR_IDLE_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      setTimeout(resolve, 0);
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        opts?: { timeout: number },
      ) => number;
    };
    if (idleWindow.requestIdleCallback) {
      const timeout = Math.max(0, timeoutMs);
      idleWindow.requestIdleCallback(() => done(), { timeout });
      // Some WebKit builds have delayed or flaky rIC timeout delivery; keep a
      // hard timer so the session always progresses.
      window.setTimeout(done, timeout + 50);
      return;
    }
    window.setTimeout(done, 0);
  });
}

/**
 * Gate before timing: load Inter explicitly and verify it resolved.
 * `document.fonts.ready` alone is not enough (a hidden bench node can trigger
 * the fetch only after insertion; Safari may keep fallback widths until load).
 */
export async function waitForFonts(): Promise<void> {
  await ensureBenchFont();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Estimate each cell's sample cost (warmup + full-batch probe) without collecting
 * timed samples. Used for up-front budget preflight before any timing.
 */
export async function estimateSessionBudgets(
  config: SessionConfig,
  hooks: SessionHooks = {},
  deps: SessionDeps = {},
): Promise<CellBudgetAssessment[]> {
  const strategies = deps.strategies ?? strategyMap;
  const fonts = deps.waitForFonts ?? waitForFonts;
  const idle = deps.waitForIdle ?? waitForIdle;
  const batchSize = config.batchSize ?? BENCH_DEFAULTS.batchSize;
  const maxDurationMs = config.maxDurationMs ?? BENCH_DEFAULTS.maxDurationMs;
  const assessments: CellBudgetAssessment[] = [];

  await fonts();
  for (const strategyName of config.strategies) {
    for (const length of config.lengths) {
      const key = cellKey(strategyName, length);
      const explicit = config.sampleCostMsByKey?.[key];
      if (explicit !== undefined) {
        const a = assessCellBudget({
          key,
          requestedN: config.iterations,
          maxDurationMs,
          sampleMs: explicit,
        });
        hooks.onBudget?.(a);
        assessments.push(a);
        continue;
      }

      hooks.onCellState?.(key, { kind: "running", phase: "warmup" });
      try {
        const text = loremOfLength(length);
        const strategy = strategies[strategyName];
        const { measurer } = await strategy.prepareForText(text, { font: config.font });
        try {
          const { budget } = await runBench(
            {
              measure: () => {
                measurer.measure(config.containerWidthPx);
              },
              teardown: () => {
                measurer.teardown?.();
              },
            },
            {
              warmup: config.warmup,
              iterations: 0,
              budgetRequestedN: config.iterations,
              batchSize,
              maxDurationMs,
              allowTruncation: true,
              cellKey: key,
              onBudget: (a) => {
                hooks.onBudget?.(a);
              },
              onProgress: (current, total, phase) => {
                hooks.onCellState?.(key, { kind: "running", phase, progress: { current, total } });
              },
            },
          );
          assessments.push(
            budget ??
              assessCellBudget({
                key,
                requestedN: config.iterations,
                maxDurationMs,
                sampleMs: null,
              }),
          );
        } finally {
          measurer.teardown?.();
        }
      } catch (error) {
        const a = assessCellBudget({
          key,
          requestedN: config.iterations,
          maxDurationMs,
          sampleMs: null,
        });
        a.warning = `${a.warning ?? `cell ${key} budget: cannot verify`}; estimate failed: ${errorMessage(error)}`;
        hooks.onBudget?.(a);
        assessments.push(a);
      }
      hooks.onCellState?.(key, { kind: "pending" });
      await idle();
    }
  }
  return assessments;
}

/**
 * Runs one strategy over `lengths`. This is the loop that used to live in BenchRunner
 * (`runStrategyForLengths`), with the same per-cell try/catch, so one failing cell
 * never stops the others.
 */
export async function runStrategyCells(
  strategyName: StrategyName,
  lengths: number[],
  config: SessionConfig,
  hooks: SessionHooks = {},
  deps: SessionDeps = {},
): Promise<CellResult[]> {
  const strategies = deps.strategies ?? strategyMap;
  const fonts = deps.waitForFonts ?? waitForFonts;
  const idle = deps.waitForIdle ?? waitForIdle;
  const results: CellResult[] = [];
  const batchSize = config.batchSize ?? BENCH_DEFAULTS.batchSize;

  await fonts();
  for (const length of lengths) {
    const key = cellKey(strategyName, length);
    hooks.onCellStart?.(key);
    let result: CellResult;
    try {
      const text = loremOfLength(length);
      const strategy = strategies[strategyName];

      hooks.onCellState?.(key, { kind: "running", phase: "warmup" });
      const { setupMs, measurer } = await strategy.prepareForText(text, { font: config.font });
      hooks.onCellState?.(key, { kind: "running", phase: "iter" });

      const { timings, truncated, budget } = await runBench(
        {
          measure: () => {
            measurer.measure(config.containerWidthPx);
          },
          teardown: () => {
            measurer.teardown?.();
          },
        },
        {
          warmup: config.warmup,
          iterations: config.iterations,
          batchSize: config.batchSize,
          maxDurationMs: config.maxDurationMs,
          allowTruncation: config.allowTruncation,
          sampleCostMs: config.sampleCostMsByKey?.[key],
          cellKey: key,
          onBudget: (a) => {
            hooks.onBudget?.(a);
          },
          onProgress: (current, total, phase) => {
            hooks.onCellState?.(key, { kind: "running", phase, progress: { current, total } });
          },
        },
      );

      // Full percentiles for the live UI; buildPageRunRecord applies policySummary for storage.
      const summary = summarize(timings);
      result = {
        key,
        strategy: strategyName,
        length,
        setupMs,
        batchSize,
        samples: timings,
        nSamples: timings.length,
        truncated,
        summary,
        error: null,
        ...(budget ? { budget } : {}),
      };
      hooks.onCellState?.(key, { kind: "done", summary, setupMs, nSamples: timings.length, truncated });
    } catch (error) {
      result = {
        key,
        strategy: strategyName,
        length,
        setupMs: null,
        batchSize,
        samples: [],
        nSamples: 0,
        truncated: false,
        summary: null,
        error: {
          name: error instanceof Error ? error.name : "Error",
          message: errorMessage(error),
        },
      };
      hooks.onCellState?.(key, { kind: "error", message: errorMessage(error) });
    }
    results.push(result);
    hooks.onCellDone?.(result);
    await idle();
    if (config.cooldownMs) await sleep(config.cooldownMs);
  }
  return results;
}

/**
 * Strategy-major session. When `upfrontBudget` is true, estimates every cell
 * before any timed samples and refuses the whole session if budget policy blocks.
 * Otherwise each cell is assessed inside runBench immediately before its timed loop.
 */
export async function runSession(
  config: SessionConfig,
  hooks: SessionHooks = {},
  deps: SessionDeps = {},
): Promise<CellResult[]> {
  let timedConfig = config;

  if (config.upfrontBudget) {
    const assessments = await estimateSessionBudgets(config, hooks, deps);
    if (budgetRequiresAllowTruncation(assessments) && config.allowTruncation === false) {
      const detail = assessments
        .filter((a) => a.requiresAllowTruncation)
        .map((a) => a.warning ?? a.key ?? "cell")
        .join("; ");
      throw new Error(`budget preflight refused before timing: ${detail}`);
    }
    const fromEstimate: Record<string, number> = { ...(config.sampleCostMsByKey ?? {}) };
    for (const a of assessments) {
      if (a.key && a.sampleMs !== null && a.sampleMs > 0 && fromEstimate[a.key] === undefined) {
        fromEstimate[a.key] = a.sampleMs;
      }
    }
    timedConfig = { ...config, sampleCostMsByKey: fromEstimate, upfrontBudget: false };
  }

  const all: CellResult[] = [];
  for (const strategyName of timedConfig.strategies) {
    all.push(...(await runStrategyCells(strategyName, timedConfig.lengths, timedConfig, hooks, deps)));
  }
  return all;
}
