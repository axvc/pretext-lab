import type { StrategyName } from "./types";

/**
 * Stream series for Experiment 04 (AXV-800). Same labels as the single-text
 * strategies (`dom` | `canvas` | `pretext`). Each implements "append one token,
 * return the bubble height".
 */
export type StreamStrategyName = StrategyName;

export const STREAM_STRATEGY_NAMES: readonly StreamStrategyName[] = [
  "dom",
  "canvas",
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
