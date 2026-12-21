import { policySummary } from "../results/policy";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "./font";
import { fnv1a64 } from "./hash";
import { BENCH_DEFAULTS } from "./run-bench";
import { loremOfLength } from "./text-fixtures";
import type { CellResult, SessionConfig } from "./session";
import type { PageEnv } from "./env";
import type { StrategyName } from "./strategies/types";
import type { BenchSummary } from "./types";

/**
 * Browser-side part of a single-text (Exp 01) run record. A driver script adds
 * host facts (OS, hardware, load, browser and driver versions) and build facts
 * (git sha, versions) before storing it. The Zod schema and the storage layout
 * are AXV-628 and AXV-754, not defined here.
 *
 * Exp 02 bulk and Exp 04 stream use their own page record builders
 * (`buildBulkPageRunRecord`, `buildStreamPageRunRecord`) with `config.mode`
 * `"bulk"` / `"stream"`. Those shapes still parse under the shared loose
 * `PageRunRecordSchema`. Export helpers accept all three via
 * `ExportablePageRecord` in `export.ts`.
 */
export type PageRunRecord = {
  schemaVersion: 1;
  experiment: string;
  label: string | null;
  startedAt: string;
  finishedAt: string;
  env: PageEnv;
  config: {
    widthPx: number;
    font: string;
    lineHeightPx: number;
    warmup: number;
    iterations: number;
    batchSize: number;
    maxDurationMs: number;
    cooldownMs: number;
    lengths: number[];
    strategyOrder: StrategyName[];
    /** Absent on Exp 01; bulk writes `"bulk"`, stream writes `"stream"`. */
    mode?: "single" | "bulk" | "stream";
  };
  fixtures: Array<{
    id: string;
    generator: "loremOfLength";
    params: { chars: number };
    chars: number;
    hash: string;
  }>;
  cells: Array<{
    key: string;
    strategy: StrategyName;
    input: { fixtureId: string };
    scenario: "single";
    setupMs: number | null;
    batchSize: number;
    samples: number[];
    nSamples: number;
    truncated: boolean;
    summary: BenchSummary | null;
    error: { name: string; message: string } | null;
    budget?: CellResult["budget"];
  }>;
};

export function fixtureId(length: number): string {
  return `lorem-single@${length}`;
}

export function buildPageRunRecord(input: {
  experiment: string;
  label?: string | null;
  startedAt: Date;
  finishedAt: Date;
  env: PageEnv;
  config: SessionConfig;
  cells: CellResult[];
}): PageRunRecord {
  const { config } = input;
  return {
    schemaVersion: 1,
    experiment: input.experiment,
    label: input.label ?? null,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    env: input.env,
    config: {
      widthPx: config.containerWidthPx,
      font: config.font ?? BENCH_FONT,
      lineHeightPx: BENCH_LINE_HEIGHT_PX,
      warmup: config.warmup,
      iterations: config.iterations,
      batchSize: config.batchSize ?? BENCH_DEFAULTS.batchSize,
      maxDurationMs: config.maxDurationMs ?? BENCH_DEFAULTS.maxDurationMs,
      cooldownMs: config.cooldownMs ?? 0,
      lengths: [...config.lengths],
      strategyOrder: [...config.strategies],
    },
    fixtures: config.lengths.map((chars) => {
      const text = loremOfLength(chars);
      return {
        id: fixtureId(chars),
        generator: "loremOfLength" as const,
        params: { chars },
        chars: text.length,
        hash: fnv1a64(text),
      };
    }),
    cells: input.cells.map((cell) => ({
      key: cell.key,
      strategy: cell.strategy,
      input: { fixtureId: fixtureId(cell.length) },
      scenario: "single" as const,
      setupMs: cell.setupMs,
      batchSize: cell.batchSize,
      samples: cell.samples,
      nSamples: cell.nSamples,
      truncated: cell.truncated,
      summary: cell.summary ? policySummary(cell.summary, cell.truncated) : null,
      error: cell.error,
      ...(cell.budget ? { budget: cell.budget } : {}),
    })),
  };
}
