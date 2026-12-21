import type { StrategyName } from "./types";

/**
 * Stream series for Experiment 04 (AXV-799). Same labels as the single-text
 * strategies (`dom` | `canvas` | `pretext`). Each implements "append one token,
 * return the bubble height". DOM and canvas land in AXV-800; the harness ships
 * with pretext so small-N runs and e2e smoke can complete.
 */
export type StreamStrategyName = StrategyName;

export const STREAM_STRATEGY_NAMES: readonly StreamStrategyName[] = [
  "pretext",
] as const;

/**
 * Live growing-bubble handle. The session times each `appendToken` call as one
 * sample (batchSize: 1). Cache cold/warm policy is owned by the session.
 */
export type StreamHandle = {
  /**
   * Append `token` to the accumulated bubble text and return the laid-out
   * height in CSS pixels. The return value is folded into the runBench DCE sink.
   */
  appendToken: (token: string) => number;
  teardown?: () => void;
};

export type StreamCreateOpts = {
  font?: string;
  widthPx?: number;
};

/**
 * Stream strategy contract. Not a bulk prepare-once / measureAll shape:
 * the handle grows token by token inside the timed loop.
 */
export type StreamStrategy = {
  name: StreamStrategyName;
  createStream: (opts?: StreamCreateOpts) => Promise<StreamHandle>;
};
