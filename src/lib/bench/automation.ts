import type { CellBudgetAssessment } from "./budget";
import type { PageRunRecord } from "./record";
import type { StrategyName } from "./strategies/types";

declare global {
  interface Window {
    __bench?: BenchApi;
  }
}

export type RunOpts = {
  lengths?: number[];
  /** Executed in the given order. */
  strategies?: StrategyName[];
  warmup?: number;
  iterations?: number;
  batchSize?: number;
  maxDurationMs?: number;
  cooldownMs?: number;
  /** CSS font shorthand. Only settable through run(), never through the query string. */
  font?: string;
  label?: string;
  /**
   * When false, refuse to time a cell whose requested n cannot fit maxDurationMs,
   * or whose sample cost cannot be verified.
   * Only settable through run() / the Mac runner, never through the query string.
   */
  allowTruncation?: boolean;
  /** Explicit per-sample costs (ms) keyed by cell key. Runner / tests only. */
  sampleCostMsByKey?: Record<string, number>;
  /** When true, estimate every cell before any timed samples. */
  upfrontBudget?: boolean;
};

export type BenchStatus = "idle" | "running" | "done" | "error";

export type BenchProgress = { done: number; total: number; current: string | null };

export type TextWidthParity = {
  dom: number;
  canvas: number;
  serif: number;
  sans: number;
  delta: number;
};

export type BenchApi = {
  schemaVersion: 1;
  experiment: string;
  readonly status: BenchStatus;
  readonly progress: BenchProgress;
  readonly result: PageRunRecord | null;
  /** Starts a run through the same code path as the UI button. Throws if a run is in progress. */
  run(opts?: RunOpts): Promise<PageRunRecord>;
  /**
   * Estimate every planned cell's sample cost without timed samples.
   * Used by the Mac runner so Node can log budget warnings before any timing.
   */
  estimateBudgets(opts?: RunOpts): Promise<CellBudgetAssessment[]>;
  /** Resolves with the next finished record (or the last one if already done). Rejects on a failed run. */
  whenDone(): Promise<PageRunRecord>;
  /**
   * After the font gate, measure a sample via the real DOM and canvas bench paths.
   * Used by e2e parity checks. Throws `font-unresolved` when the face did not resolve.
   */
  probeTextWidths(sample?: string): Promise<TextWidthParity>;
};

export type BenchAdapter = {
  experiment: string;
  run(opts: RunOpts, signals: { onProgress: (progress: BenchProgress) => void }): Promise<PageRunRecord>;
  estimateBudgets(opts?: RunOpts): Promise<CellBudgetAssessment[]>;
  probeTextWidths(sample?: string): Promise<TextWidthParity>;
};

export function installBenchApi(
  adapter: BenchAdapter,
  target: { __bench?: BenchApi } = window,
): BenchApi {
  let status: BenchStatus = "idle";
  let progress: BenchProgress = { done: 0, total: 0, current: null };
  let result: PageRunRecord | null = null;
  let lastError: unknown = null;
  let waiters: Array<{ resolve: (r: PageRunRecord) => void; reject: (e: unknown) => void }> = [];

  const api: BenchApi = {
    schemaVersion: 1,
    experiment: adapter.experiment,
    get status() { return status; },
    get progress() { return progress; },
    get result() { return result; },
    async run(opts = {}) {
      if (status === "running") throw new Error("bench: a run is already in progress");
      status = "running";
      progress = { done: 0, total: 0, current: null };
      lastError = null;
      try {
        const record = await adapter.run(opts, { onProgress: (p) => { progress = p; } });
        result = record;
        status = "done";
        const pending = waiters;
        waiters = [];
        for (const w of pending) w.resolve(record);
        return record;
      } catch (error) {
        status = "error";
        lastError = error;
        const pending = waiters;
        waiters = [];
        for (const w of pending) w.reject(error);
        throw error;
      }
    },
    whenDone() {
      if (status === "done" && result) return Promise.resolve(result);
      if (status === "error") return Promise.reject(lastError);
      return new Promise<PageRunRecord>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    estimateBudgets(opts = {}) {
      return adapter.estimateBudgets(opts);
    },
    probeTextWidths(sample) {
      return adapter.probeTextWidths(sample);
    },
  };

  target.__bench = api;
  return api;
}

const STRATEGY_NAMES: readonly StrategyName[] = ["dom", "canvas", "pretext"];

function positiveInt(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * Parses `?auto=1&lengths=10,100&strategies=canvas,pretext,dom&warmup=500&iterations=1000
 * &batchSize=1000&maxDurationMs=60000&cooldownMs=500&label=x`.
 * Returns null unless `auto=1`. Invalid or unknown tokens are ignored, not fatal.
 * `font` is deliberately not read here.
 */
export function parseAutoParams(search: string): RunOpts | null {
  const params = new URLSearchParams(search);
  if (params.get("auto") !== "1") return null;

  const opts: RunOpts = {};

  const lengths = (params.get("lengths") ?? "")
    .split(",")
    .map((token) => positiveInt(token.trim()))
    .filter((n): n is number => n !== undefined);
  if (lengths.length > 0) opts.lengths = lengths;

  const strategies = (params.get("strategies") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token): token is StrategyName => (STRATEGY_NAMES as readonly string[]).includes(token));
  if (strategies.length > 0) opts.strategies = [...new Set(strategies)];

  for (const name of ["warmup", "iterations", "batchSize", "maxDurationMs", "cooldownMs"] as const) {
    const value = positiveInt(params.get(name));
    if (value !== undefined) opts[name] = value;
  }

  const label = params.get("label");
  if (label) opts.label = label.slice(0, 120);

  return opts;
}
