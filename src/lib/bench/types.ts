import type { CellBudgetAssessment } from "./budget";

export type BenchOpts = {
  warmup?: number;
  iterations?: number;
  batchSize?: number;
  maxDurationMs?: number;
  onProgress?: (current: number, total: number, phase: "warmup" | "iter") => void;
  /**
   * Called after the budget assessment and BEFORE the timed loop starts.
   * Use this to log warnings ahead of that cell's samples.
   */
  onBudget?: (assessment: CellBudgetAssessment) => void;
  /**
   * When false, refuse to start the timed loop if the estimated sample cost cannot
   * fit `iterations` inside `maxDurationMs`, or if the cost cannot be verified.
   * Default true (UI / smoke keep truncating).
   */
  allowTruncation?: boolean;
  /** Explicit per-sample wall cost in ms; skips the warmup-based estimate when set. */
  sampleCostMs?: number;
  /**
   * Requested n for the budget check. Defaults to `iterations`. Use when running an
   * estimate-only pass with iterations=0 but the real campaign still wants N samples.
   */
  budgetRequestedN?: number;
  /**
   * Injected full-batch wall timings (ms) for unit tests. Each value is the wall
   * time of one batchSize-sized batch. When set, used instead of measuring batches
   * for the budget estimate (warmup/estimate calls still run unless sampleCostMs is set).
   */
  estimateBatchWallMs?: number[];
  /** Optional cell key for budget warning messages. */
  cellKey?: string;
  /** Injectable clock for coarse-timer tests. Defaults to performance.now. */
  now?: () => number;
  /**
   * After each sample (outside the sample timer), wait one macrotask so the
   * host event loop can run (WebDriver polling, UI). Bulk sets this so a
   * wall-cap stop can resolve the page script before the driver times out.
   */
  yieldBetweenSamples?: boolean;
  /**
   * Absolute wall-clock stop checked before each timed sample (bulk AXV-764
   * 60 s wall cap). Includes time spent in afterSample / yield. Ordinary
   * maxDurationMs (timed 30 s budget) does not.
   */
  shouldStopWall?: () => boolean;
};

export type BenchSpec = {
  setup?: () => void | Promise<void>;
  /**
   * Timed work for one op. May return a number folded into the DCE sink
   * (e.g. sum of measured heights) so the engine cannot eliminate the work.
   */
  measure: () => number | void | Promise<number | void>;
  /**
   * Runs after each timed sample (and after each warmup/estimate batch),
   * outside the sample timer. Used by bulk re-layout to restore width to 600
   * without charging the 480→600 reset to the sample.
   */
  afterSample?: () => void | Promise<void>;
  teardown?: () => void | Promise<void>;
};

export type BenchResult = {
  setupMs: number | null;
  timings: number[];
  /** True when the timed loop stopped on maxDurationMs before reaching `iterations`. */
  truncated: boolean;
  /** Present after the pre-timing budget assessment. */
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
