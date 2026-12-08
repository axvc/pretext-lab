import {
  assessCellBudget,
  estimateSampleMsFromBatchWalls,
  type CellBudgetAssessment,
} from "./budget";
import type { BenchOpts, BenchResult, BenchSpec } from "./types";

// performance.now() has reduced precision (~100µs in Chrome) due to Spectre mitigations:
// https://developer.mozilla.org/en-US/docs/Web/API/Performance/now#reduced_time_precision
// Batching amortises the overhead: time batchSize calls together and divide by batchSize.
export const BENCH_DEFAULTS = {
  warmup: 50,
  iterations: 1000,
  batchSize: 1000,
  maxDurationMs: 5000,
} as const;

export async function runBench(
  fn: () => void | Promise<void>,
  opts?: BenchOpts,
): Promise<number[]>;
export async function runBench(
  spec: BenchSpec,
  opts?: BenchOpts,
): Promise<BenchResult>;
export async function runBench(
  arg: (() => void | Promise<void>) | BenchSpec,
  opts: BenchOpts = {},
): Promise<number[] | BenchResult> {
  const isLegacy = typeof arg === "function";
  const spec: BenchSpec = isLegacy ? { measure: arg } : arg;

  const warmup = opts.warmup ?? BENCH_DEFAULTS.warmup;
  const iterations = opts.iterations ?? BENCH_DEFAULTS.iterations;
  const batchSize = opts.batchSize ?? BENCH_DEFAULTS.batchSize;
  const maxDurationMs = opts.maxDurationMs ?? BENCH_DEFAULTS.maxDurationMs;
  const allowTruncation = opts.allowTruncation !== false;
  const now = opts.now ?? (() => performance.now());
  const yieldBetweenSamples = opts.yieldBetweenSamples === true;
  const { onProgress, onBudget } = opts;

  const yieldMacrotask = async (): Promise<void> => {
    if (!yieldBetweenSamples) return;
    // setTimeout(0), not queueMicrotask: WebDriver / BiDi need a macrotask gap.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  let setupMs: number | null = null;
  let truncated = false;
  let budget: CellBudgetAssessment | undefined;
  if (spec.setup) {
    const t0 = now();
    await spec.setup();
    setupMs = now() - t0;
  }

  const timings: number[] = [];
  let sink = 0;
  const measuredBatchWallMs: number[] = [];

  try {
    // Warmup in whole batches so wall times survive coarse timers (1 ms Firefox/Safari).
    let warmed = 0;
    let lastPct = 0;
    while (warmed < warmup) {
      const n = Math.min(batchSize, warmup - warmed);
      const w0 = now();
      for (let j = 0; j < n; j++) {
        sink += Number(await spec.measure()) | 0;
      }
      const elapsed = now() - w0;
      // afterSample is outside the wall sample (e.g. bulk re-layout width restore).
      await spec.afterSample?.();
      await yieldMacrotask();
      if (n === batchSize) measuredBatchWallMs.push(elapsed);
      warmed += n;
      if (onProgress) {
        const pct = Math.floor((warmed / warmup) * 10);
        if (pct > lastPct) {
          lastPct = pct;
          onProgress(warmed, warmup, "warmup");
        }
      }
    }

    // Guarantee at least one full-batch wall sample for the estimate when cost is not explicit.
    // Covers warmup=0 and warmup < batchSize (common smoke: warmup 50, batchSize 1000).
    if (opts.sampleCostMs === undefined && opts.estimateBatchWallMs === undefined) {
      if (measuredBatchWallMs.length === 0) {
        const w0 = now();
        for (let j = 0; j < batchSize; j++) {
          sink += Number(await spec.measure()) | 0;
        }
        measuredBatchWallMs.push(now() - w0);
        await spec.afterSample?.();
        await yieldMacrotask();
      }
    }

    const batchWallMs = opts.estimateBatchWallMs ?? measuredBatchWallMs;
    let sampleMs: number | null;
    if (opts.sampleCostMs !== undefined) {
      sampleMs = opts.sampleCostMs;
    } else if (batchWallMs.length > 0) {
      sampleMs = estimateSampleMsFromBatchWalls(batchWallMs);
    } else {
      sampleMs = null;
    }

    const budgetRequestedN = opts.budgetRequestedN ?? iterations;
    budget = assessCellBudget({
      key: opts.cellKey,
      requestedN: budgetRequestedN,
      maxDurationMs,
      sampleMs,
    });
    onBudget?.(budget);
    if (budget.requiresAllowTruncation && !allowTruncation) {
      throw new Error(
        budget.warning ??
          `cell budget cannot proceed for n=${budgetRequestedN} inside maxDurationMs=${maxDurationMs}`,
      );
    }

    let lastProgress = -Infinity;
    // Ordinary duration budget counts timed sample work only. afterSample restore
    // and yieldBetweenSamples advance wall clock but must not truncate a cell
    // whose timed samples still fit maxDurationMs (bulk N=100 / AXV-758).
    let timedAccumMs = 0;
    const shouldStopWall = opts.shouldStopWall;

    for (let i = 0; i < iterations; i++) {
      if (timedAccumMs > maxDurationMs) {
        truncated = true;
        break;
      }
      if (shouldStopWall?.()) {
        truncated = true;
        break;
      }
      const t0 = now();
      for (let j = 0; j < batchSize; j++) {
        sink += Number(await spec.measure()) | 0;
      }
      const batchElapsed = now() - t0;
      timings.push(batchElapsed / batchSize);
      timedAccumMs += batchElapsed;
      // Restore / cleanup after the sample timer stops.
      await spec.afterSample?.();
      await yieldMacrotask();
      const tNow = now();
      if (onProgress && tNow - lastProgress > 100) {
        lastProgress = tNow;
        onProgress(i + 1, iterations, "iter");
      }
    }
    if (sink === 0xDEADBEEF) console.log(sink);
  } finally {
    await spec.teardown?.();
  }

  return isLegacy ? timings : { setupMs, timings, truncated, ...(budget ? { budget } : {}) };
}
