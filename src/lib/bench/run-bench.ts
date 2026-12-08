import {
  assessCellBudget,
  estimateSampleMsFromWarmup,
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
  const { onProgress } = opts;

  let setupMs: number | null = null;
  let truncated = false;
  let budget: CellBudgetAssessment | undefined;
  if (spec.setup) {
    const t0 = performance.now();
    await spec.setup();
    setupMs = performance.now() - t0;
  }

  const timings: number[] = [];
  let sink = 0;
  const measuredWarmupOpMs: number[] = [];

  try {
    // Report warmup progress at each 10% milestone regardless of time,
    // so even sub-millisecond warmup phases show visible progress.
    let lastPct = 0;
    for (let i = 0; i < warmup; i++) {
      const w0 = performance.now();
      sink += Number(await spec.measure()) | 0;
      measuredWarmupOpMs.push(performance.now() - w0);
      if (onProgress) {
        const pct = Math.floor(((i + 1) / warmup) * 10);
        if (pct > lastPct) {
          lastPct = pct;
          onProgress(i + 1, warmup, "warmup");
        }
      }
    }

    const warmupOpMs = opts.warmupOpMs ?? measuredWarmupOpMs;
    let sampleMs: number | undefined = opts.sampleCostMs;
    if (sampleMs === undefined && warmupOpMs.length > 0) {
      sampleMs = estimateSampleMsFromWarmup(warmupOpMs, batchSize);
    }
    if (sampleMs !== undefined) {
      budget = assessCellBudget({
        key: opts.cellKey,
        requestedN: iterations,
        maxDurationMs,
        sampleMs,
      });
      if (budget.wouldTruncate && !allowTruncation) {
        throw new Error(
          budget.warning ??
            `cell budget cannot fit requested n=${iterations} inside maxDurationMs=${maxDurationMs}`,
        );
      }
    }

    const start = performance.now();
    let lastProgress = -Infinity;

    for (let i = 0; i < iterations; i++) {
      if (performance.now() - start > maxDurationMs) {
        truncated = true;
        break;
      }
      const t0 = performance.now();
      for (let j = 0; j < batchSize; j++) {
        sink += Number(await spec.measure()) | 0;
      }
      timings.push((performance.now() - t0) / batchSize);
      const now = performance.now();
      if (onProgress && now - lastProgress > 100) {
        lastProgress = now;
        onProgress(i + 1, iterations, "iter");
      }
    }
    if (sink === 0xDEADBEEF) console.log(sink);
  } finally {
    await spec.teardown?.();
  }

  return isLegacy ? timings : { setupMs, timings, truncated, ...(budget ? { budget } : {}) };
}
