import type { CellBudgetAssessment } from "./budget";
import type {
  BulkCanaryOpts,
  BulkCanaryResult,
  BulkHeightProbeRow,
  BulkPageRunRecord,
} from "./bulk-session";
import type {
  BulkSweepPageRunRecord,
  BulkSweepSessionConfig,
  BulkSweepStrategyName,
} from "./bulk-sweep";
import {
  BULK_SWEEP_DEFAULT_SEED,
  BULK_SWEEP_STRATEGY_NAMES,
  bulkSweepCheckpointsForKMax,
} from "./bulk-sweep";
import type { PageRunRecord } from "./record";
import type {
  StreamChunkMode,
  StreamHeightProbeResult,
  StreamPageRunRecord,
  StreamSessionConfig,
} from "./stream-session";
import type {
  BulkCacheState,
  BulkScenario,
  BulkStrategyName,
} from "./strategies/bulk-types";
import {
  BULK_CACHE_STATES,
  BULK_SCENARIOS,
  BULK_STRATEGY_NAMES,
} from "./strategies/bulk-types";
import {
  STREAM_STRATEGY_NAMES,
  type StreamStrategyName,
} from "./strategies/stream-types";
import type { StrategyName } from "./strategies/types";
import { STREAM_FIXTURE_DEFAULTS } from "./stream-fixtures";

type AnyPageRecord =
  | PageRunRecord
  | BulkPageRunRecord
  | StreamPageRunRecord
  | BulkSweepPageRunRecord;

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

/** Bulk harness opts (Exp 02). Exposed on the same window.__bench API. */
export type BulkRunOpts = {
  /** Paragraph counts N. Default [10]. */
  paragraphCounts?: number[];
  scenarios?: BulkScenario[];
  strategies?: BulkStrategyName[];
  widthPx?: number;
  reLayoutWidthPx?: number;
  warmup?: number;
  /** Override tier-chosen iterations. Omit to let planBulkSampling decide. */
  iterations?: number;
  /** Override duration budget. Omit to let resolveBulkDurationBudget decide. */
  maxDurationMs?: number;
  cooldownMs?: number;
  font?: string;
  label?: string;
  seed?: number;
  /** Pin vocabulary across an N-sweep. Default: sized for max N in the run. */
  vocabularySize?: number;
  /** Control corpus: N copies of one paragraph. Default false (distinct). */
  identical?: boolean;
  /**
   * cold (default) clears pretext cache before prepare; warm leaves it (AXV-629).
   * Query string may use `cacheState` or `cache`.
   */
  cacheState?: BulkCacheState;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
  upfrontBudget?: boolean;
};

/** Stream harness opts (Exp 04 / AXV-799). Exposed on the same window.__bench API. */
export type StreamRunOpts = {
  /** Stream lengths N (token counts). Default [100]. */
  tokenCounts?: number[];
  strategies?: StreamStrategyName[];
  /** BPE-like or fixed-chunk control. Default bpe-like. */
  chunkMode?: StreamChunkMode;
  fixedChunkSize?: number;
  widthPx?: number;
  warmup?: number;
  maxDurationMs?: number;
  cooldownMs?: number;
  font?: string;
  label?: string;
  seed?: number;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
};

/** Bulk-sweep harness opts (AXV-813). Exposed on the same window.__bench API. */
export type BulkSweepRunOpts = {
  /** Paragraph counts N. Default [1000, 5000] in the session. */
  paragraphCounts?: number[];
  strategies?: BulkSweepStrategyName[];
  cacheState?: BulkCacheState;
  /** Outer timed trials per cell. Also accepted as `iterations` from the CLI. */
  trials?: number;
  /** Alias for trials (Mac runner / query string). */
  iterations?: number;
  warmup?: number;
  cooldownMs?: number;
  font?: string;
  label?: string;
  seed?: number;
  vocabularySize?: number;
  identical?: boolean;
  kMax?: number;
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
  readonly result: AnyPageRecord | null;
  /** Starts a run through the same code path as the UI button. Throws if a run is in progress. */
  run(opts?: RunOpts): Promise<PageRunRecord>;
  /**
   * Bulk harness run (Exp 02). Throws if this page did not install a bulk adapter.
   * Mac runner can drive bulk without a public Exp 02 article page.
   */
  runBulk(opts?: BulkRunOpts): Promise<BulkPageRunRecord>;
  /**
   * Stream harness run (Exp 04 / AXV-799). Throws if this page did not install a stream adapter.
   */
  runStream(opts?: StreamRunOpts): Promise<StreamPageRunRecord>;
  /**
   * Bulk-sweep harness run (AXV-813). Throws if this page did not install a sweep adapter.
   */
  runBulkSweep(opts?: BulkSweepRunOpts): Promise<BulkSweepPageRunRecord>;
  /**
   * Bulk canary only (Mac runner). Batches measureAll walls so p50 stays >0 on
   * coarse timers. Timed bulk cells stay batchSize 1. Throws if unavailable.
   */
  runBulkCanary(opts?: BulkCanaryOpts): Promise<BulkCanaryResult>;
  /**
   * Estimate every planned cell's sample cost without timed samples.
   * Used by the Mac runner so Node can log budget warnings before any timing.
   * On `/bench/bulk` this runs the bulk estimator (bulk cell keys).
   */
  estimateBudgets(opts?: RunOpts): Promise<CellBudgetAssessment[]>;
  /**
   * Bulk budget estimate with BulkRunOpts. Throws if this page did not install a bulk adapter.
   */
  estimateBulkBudgets(opts?: BulkRunOpts): Promise<CellBudgetAssessment[]>;
  /** Resolves with the next finished record (or the last one if already done). Rejects on a failed run. */
  whenDone(): Promise<AnyPageRecord>;
  /**
   * After the font gate, measure a sample via the real DOM and canvas bench paths.
   * Used by e2e parity checks. Throws `font-unresolved` when the face did not resolve.
   */
  probeTextWidths(sample?: string): Promise<TextWidthParity>;
  /**
   * Bulk height cross-check for e2e (N paragraphs × widths across four series).
   * Throws if this page did not install a bulk height probe.
   */
  probeBulkHeights(opts?: {
    paragraphCount?: number;
    widths?: number[];
    seed?: number;
    vocabularySize?: number;
  }): Promise<BulkHeightProbeRow[]>;
  /**
   * Stream height cross-check for e2e (same tokens through DOM / Canvas /
   * Pretext, including per-token series). Throws if this page did not install
   * a stream height probe.
   */
  probeStreamHeights(opts?: {
    tokenCount?: number;
    widthPx?: number;
    seed?: number;
    chunkMode?: StreamChunkMode;
    fixedChunkSize?: number;
    tokens?: readonly string[];
  }): Promise<StreamHeightProbeResult>;
};

export type BenchAdapter = {
  experiment: string;
  run(opts: RunOpts, signals: { onProgress: (progress: BenchProgress) => void }): Promise<PageRunRecord>;
  estimateBudgets(opts?: RunOpts): Promise<CellBudgetAssessment[]>;
  probeTextWidths(sample?: string): Promise<TextWidthParity>;
  runBulk?: (
    opts: BulkRunOpts,
    signals: { onProgress: (progress: BenchProgress) => void },
  ) => Promise<BulkPageRunRecord>;
  runStream?: (
    opts: StreamRunOpts,
    signals: { onProgress: (progress: BenchProgress) => void },
  ) => Promise<StreamPageRunRecord>;
  runBulkSweep?: (
    opts: BulkSweepRunOpts,
    signals: { onProgress: (progress: BenchProgress) => void },
  ) => Promise<BulkSweepPageRunRecord>;
  runBulkCanary?: (opts?: BulkCanaryOpts) => Promise<BulkCanaryResult>;
  estimateBulkBudgets?: (opts?: BulkRunOpts) => Promise<CellBudgetAssessment[]>;
  probeBulkHeights?: (opts?: {
    paragraphCount?: number;
    widths?: number[];
    seed?: number;
    vocabularySize?: number;
  }) => Promise<BulkHeightProbeRow[]>;
  probeStreamHeights?: (opts?: {
    tokenCount?: number;
    widthPx?: number;
    seed?: number;
    chunkMode?: StreamChunkMode;
    fixedChunkSize?: number;
    tokens?: readonly string[];
  }) => Promise<StreamHeightProbeResult>;
};

export function installBenchApi(
  adapter: BenchAdapter,
  target: { __bench?: BenchApi } = window,
): BenchApi {
  let status: BenchStatus = "idle";
  let progress: BenchProgress = { done: 0, total: 0, current: null };
  let result: AnyPageRecord | null = null;
  let lastError: unknown = null;
  let waiters: Array<{
    resolve: (r: AnyPageRecord) => void;
    reject: (e: unknown) => void;
  }> = [];

  async function runExclusive<T extends AnyPageRecord>(work: () => Promise<T>): Promise<T> {
    if (status === "running") throw new Error("bench: a run is already in progress");
    status = "running";
    progress = { done: 0, total: 0, current: null };
    lastError = null;
    try {
      const record = await work();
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
  }

  const api: BenchApi = {
    schemaVersion: 1,
    experiment: adapter.experiment,
    get status() { return status; },
    get progress() { return progress; },
    get result() { return result; },
    async run(opts = {}) {
      return runExclusive(() => adapter.run(opts, { onProgress: (p) => { progress = p; } }));
    },
    async runBulk(opts = {}) {
      if (!adapter.runBulk) {
        throw new Error("bench: runBulk is not available on this page");
      }
      const runBulk = adapter.runBulk;
      return runExclusive(() => runBulk(opts, { onProgress: (p) => { progress = p; } }));
    },
    async runStream(opts = {}) {
      if (!adapter.runStream) {
        throw new Error("bench: runStream is not available on this page");
      }
      const runStream = adapter.runStream;
      return runExclusive(() => runStream(opts, { onProgress: (p) => { progress = p; } }));
    },
    async runBulkSweep(opts = {}) {
      if (!adapter.runBulkSweep) {
        throw new Error("bench: runBulkSweep is not available on this page");
      }
      const runBulkSweep = adapter.runBulkSweep;
      return runExclusive(() => runBulkSweep(opts, { onProgress: (p) => { progress = p; } }));
    },
    runBulkCanary(opts = {}) {
      if (!adapter.runBulkCanary) {
        throw new Error("bench: runBulkCanary is not available on this page");
      }
      // Outside runExclusive: does not replace the main bulk result.
      return adapter.runBulkCanary(opts);
    },
    whenDone() {
      if (status === "done" && result) return Promise.resolve(result);
      if (status === "error") return Promise.reject(lastError);
      return new Promise<AnyPageRecord>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    estimateBudgets(opts = {}) {
      return adapter.estimateBudgets(opts);
    },
    estimateBulkBudgets(opts = {}) {
      if (!adapter.estimateBulkBudgets) {
        throw new Error("bench: estimateBulkBudgets is not available on this page");
      }
      return adapter.estimateBulkBudgets(opts);
    },
    probeTextWidths(sample) {
      return adapter.probeTextWidths(sample);
    },
    probeBulkHeights(opts) {
      if (!adapter.probeBulkHeights) {
        throw new Error("bench: probeBulkHeights is not available on this page");
      }
      return adapter.probeBulkHeights(opts);
    },
    probeStreamHeights(opts) {
      if (!adapter.probeStreamHeights) {
        throw new Error("bench: probeStreamHeights is not available on this page");
      }
      return adapter.probeStreamHeights(opts);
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

/**
 * Parses bulk auto params: `?auto=1&mode=bulk&n=10&scenarios=first-render,re-layout
 * &strategies=dom-batched,dom-thrashed,canvas,pretext&warmup=5&iterations=20
 * &identical=1&cacheState=cold&label=x` (or `cache=cold`).
 * Returns null unless `auto=1` and `mode=bulk`.
 */
export function parseBulkAutoParams(search: string): BulkRunOpts | null {
  const params = new URLSearchParams(search);
  if (params.get("auto") !== "1") return null;
  if (params.get("mode") !== "bulk") return null;

  const opts: BulkRunOpts = {};

  const paragraphCounts = (params.get("n") ?? params.get("paragraphCounts") ?? "")
    .split(",")
    .map((token) => positiveInt(token.trim()))
    .filter((n): n is number => n !== undefined);
  if (paragraphCounts.length > 0) opts.paragraphCounts = paragraphCounts;

  const scenarios = (params.get("scenarios") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token): token is BulkScenario =>
      (BULK_SCENARIOS as readonly string[]).includes(token),
    );
  if (scenarios.length > 0) opts.scenarios = [...new Set(scenarios)];

  const strategies = (params.get("strategies") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token): token is BulkStrategyName =>
      (BULK_STRATEGY_NAMES as readonly string[]).includes(token),
    );
  if (strategies.length > 0) opts.strategies = [...new Set(strategies)];

  for (const name of [
    "warmup",
    "iterations",
    "maxDurationMs",
    "cooldownMs",
    "widthPx",
    "reLayoutWidthPx",
    "seed",
    "vocabularySize",
  ] as const) {
    const value = positiveInt(params.get(name));
    if (value !== undefined) opts[name] = value;
  }

  const identicalRaw = params.get("identical");
  if (identicalRaw === "1" || identicalRaw === "true") opts.identical = true;
  else if (identicalRaw === "0" || identicalRaw === "false") opts.identical = false;

  // Prefer cacheState when both are present and valid; else accept cache=.
  const cacheRaw = params.get("cacheState") ?? params.get("cache");
  if (cacheRaw && (BULK_CACHE_STATES as readonly string[]).includes(cacheRaw)) {
    opts.cacheState = cacheRaw as BulkCacheState;
  }

  const label = params.get("label");
  if (label) opts.label = label.slice(0, 120);

  return opts;
}

const STREAM_CHUNK_MODES: readonly StreamChunkMode[] = ["bpe-like", "fixed"];

/**
 * Parses stream auto params: `?auto=1&mode=stream&n=50&strategies=dom,canvas,pretext
 * &chunkMode=bpe-like&warmup=0&label=x`.
 * Returns null unless `auto=1` and `mode=stream`.
 * When `strategies` is omitted, the harness defaults to all three stream series.
 */
export function parseStreamAutoParams(search: string): StreamRunOpts | null {
  const params = new URLSearchParams(search);
  if (params.get("auto") !== "1") return null;
  if (params.get("mode") !== "stream") return null;

  const opts: StreamRunOpts = {};

  const tokenCounts = (params.get("n") ?? params.get("tokenCounts") ?? "")
    .split(",")
    .map((token) => positiveInt(token.trim()))
    .filter((n): n is number => n !== undefined);
  if (tokenCounts.length > 0) opts.tokenCounts = tokenCounts;

  const strategies = (params.get("strategies") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token): token is StreamStrategyName =>
      (STREAM_STRATEGY_NAMES as readonly string[]).includes(token),
    );
  if (strategies.length > 0) opts.strategies = [...new Set(strategies)];

  const chunkMode = params.get("chunkMode") ?? params.get("chunk");
  if (chunkMode && (STREAM_CHUNK_MODES as readonly string[]).includes(chunkMode)) {
    opts.chunkMode = chunkMode as StreamChunkMode;
  }

  for (const name of [
    "warmup",
    "maxDurationMs",
    "cooldownMs",
    "widthPx",
    "seed",
    "fixedChunkSize",
  ] as const) {
    const value = positiveInt(params.get(name));
    if (value !== undefined) opts[name] = value;
  }

  const label = params.get("label");
  if (label) opts.label = label.slice(0, 120);

  return opts;
}

/** Map StreamRunOpts onto StreamSessionConfig (label stays on the harness). */
export function streamRunOptsToConfig(opts: StreamRunOpts): StreamSessionConfig {
  return {
    tokenCounts: opts.tokenCounts,
    strategies: opts.strategies,
    chunkMode: opts.chunkMode ?? STREAM_FIXTURE_DEFAULTS.mode,
    fixedChunkSize: opts.fixedChunkSize,
    widthPx: opts.widthPx,
    warmup: opts.warmup,
    maxDurationMs: opts.maxDurationMs,
    cooldownMs: opts.cooldownMs,
    font: opts.font,
    seed: opts.seed,
    allowTruncation: opts.allowTruncation,
    sampleCostMsByKey: opts.sampleCostMsByKey,
  };
}

/**
 * Parses bulk-sweep auto params: `?auto=1&mode=bulk-sweep&n=1000,5000
 * &strategies=canvas,pretext&cache=cold&trials=25&seed=20261213&label=x`.
 * Returns null unless `auto=1` and `mode=bulk-sweep`.
 */
export function parseBulkSweepAutoParams(search: string): BulkSweepRunOpts | null {
  const params = new URLSearchParams(search);
  if (params.get("auto") !== "1") return null;
  if (params.get("mode") !== "bulk-sweep") return null;

  const opts: BulkSweepRunOpts = {};

  const paragraphCounts = (params.get("n") ?? params.get("paragraphCounts") ?? "")
    .split(",")
    .map((token) => positiveInt(token.trim()))
    .filter((n): n is number => n !== undefined);
  if (paragraphCounts.length > 0) opts.paragraphCounts = paragraphCounts;

  const strategies = (params.get("strategies") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token): token is BulkSweepStrategyName =>
      (BULK_SWEEP_STRATEGY_NAMES as readonly string[]).includes(token),
    );
  if (strategies.length > 0) opts.strategies = [...new Set(strategies)];

  for (const name of ["warmup", "cooldownMs", "seed", "vocabularySize", "kMax", "trials", "iterations"] as const) {
    const value = positiveInt(params.get(name));
    if (value !== undefined) opts[name] = value;
  }

  const identicalRaw = params.get("identical");
  if (identicalRaw === "1" || identicalRaw === "true") opts.identical = true;
  else if (identicalRaw === "0" || identicalRaw === "false") opts.identical = false;

  const cacheRaw = params.get("cacheState") ?? params.get("cache");
  if (cacheRaw && (BULK_CACHE_STATES as readonly string[]).includes(cacheRaw)) {
    opts.cacheState = cacheRaw as BulkCacheState;
  }

  const label = params.get("label");
  if (label) opts.label = label.slice(0, 120);

  return opts;
}

/** Map BulkSweepRunOpts onto BulkSweepSessionConfig (label stays on the harness). */
export function bulkSweepRunOptsToConfig(opts: BulkSweepRunOpts): BulkSweepSessionConfig {
  const trials = opts.trials ?? opts.iterations;
  return {
    paragraphCounts: opts.paragraphCounts,
    strategies: opts.strategies,
    cacheState: opts.cacheState,
    ...(trials !== undefined ? { trials } : {}),
    warmup: opts.warmup,
    cooldownMs: opts.cooldownMs,
    font: opts.font,
    seed: opts.seed ?? BULK_SWEEP_DEFAULT_SEED,
    vocabularySize: opts.vocabularySize,
    identical: opts.identical,
    ...(opts.kMax !== undefined
      ? { kMax: opts.kMax, checkpoints: bulkSweepCheckpointsForKMax(opts.kMax) }
      : {}),
  };
}
