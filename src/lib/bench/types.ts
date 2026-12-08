import type { CellBudgetAssessment } from "./budget";

export type BenchOpts = {
  warmup?: number;
  iterations?: number;
  batchSize?: number;
  maxDurationMs?: number;
  onProgress?: (current: number, total: number, phase: "warmup" | "iter") => void;
  /**
   * When false, refuse to start the timed loop if the estimated sample cost cannot
   * fit `iterations` inside `maxDurationMs`. Default true (UI / smoke keep truncating).
   */
  allowTruncation?: boolean;
  /** Explicit per-sample wall cost in ms; skips the warmup-based estimate when set. */
  sampleCostMs?: number;
  /**
   * Injected per-op warmup timings (ms) for unit tests. When set, used instead of
   * measuring warmup for the budget estimate (warmup calls still run).
   */
  warmupOpMs?: number[];
  /** Optional cell key for budget warning messages. */
  cellKey?: string;
};

export type BenchSpec = {
  setup?: () => void | Promise<void>;
  measure: () => void | Promise<void>;
  teardown?: () => void | Promise<void>;
};

export type BenchResult = {
  setupMs: number | null;
  timings: number[];
  /** True when the timed loop stopped on maxDurationMs before reaching `iterations`. */
  truncated: boolean;
  /** Present when a sample cost was known before timing (warmup or explicit). */
  budget?: CellBudgetAssessment;
};

export type BenchSummary = {
  p50: number;
  /** Omitted in stored records when not reportable (see results/policy). */
  p95?: number;
  /** Omitted in stored records when not reportable (see results/policy). */
  p99?: number;
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  n: number;
};

export type CompareMetric = "p50" | "p95" | "p99" | "mean";

export type CompareOpts = {
  metric?: CompareMetric;
};

export type CompareResult<K extends string> = {
  baseline: K;
  metric: CompareMetric;
  ratios: Record<K, number>;
};
