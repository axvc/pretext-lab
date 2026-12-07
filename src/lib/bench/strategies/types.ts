export type StrategyName = "dom" | "canvas" | "pretext";

export type PreparedMeasurer = {
  measure: (widthPx: number) => number;
  teardown?: () => void;
};

export type PrepareOpts = {
  /** CSS font shorthand. Defaults to BENCH_FONT. */
  font?: string;
};

export type Strategy = {
  name: StrategyName;
  prepareForText: (text: string, opts?: PrepareOpts) => Promise<{
    setupMs: number;
    measurer: PreparedMeasurer;
  }>;
};
