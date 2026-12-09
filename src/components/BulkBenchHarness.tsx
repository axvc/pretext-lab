import { useEffect, useRef, useState } from "react";
import {
  installBenchApi,
  parseBulkAutoParams,
  type BenchApi,
  type BulkRunOpts,
} from "@/lib/bench/automation";
import {
  buildBulkPageRunRecord,
  estimateBulkSessionBudgets,
  probeBulkHeights,
  runBulkCanary,
  runBulkSession,
  BULK_SCENARIOS,
  BULK_STRATEGY_NAMES,
  type BulkPageRunRecord,
  type BulkSessionConfig,
} from "@/lib/bench/bulk-session";
import { collectPageEnv } from "@/lib/bench/env";
import { probeDomCanvasParity } from "@/lib/bench/font";
import { errorMessage } from "@/lib/bench/session";
import type { BulkScenario, BulkStrategyName } from "@/lib/bench/strategies/bulk-types";

const EXPERIMENT = "02-bulk-harness";

const defaultOpts: Required<
  Pick<BulkRunOpts, "paragraphCounts" | "scenarios" | "strategies" | "warmup">
> = {
  paragraphCounts: [10],
  scenarios: [...BULK_SCENARIOS],
  strategies: [...BULK_STRATEGY_NAMES],
  warmup: 5,
};

function toBulkConfig(opts: BulkRunOpts): BulkSessionConfig {
  return {
    paragraphCounts: opts.paragraphCounts ?? defaultOpts.paragraphCounts,
    scenarios: (opts.scenarios ?? defaultOpts.scenarios) as BulkScenario[],
    strategies: (opts.strategies ?? defaultOpts.strategies) as BulkStrategyName[],
    widthPx: opts.widthPx,
    reLayoutWidthPx: opts.reLayoutWidthPx,
    warmup: opts.warmup ?? defaultOpts.warmup,
    // Leave undefined unless the caller sets them so planBulkSampling decides.
    iterations: opts.iterations,
    maxDurationMs: opts.maxDurationMs,
    cooldownMs: opts.cooldownMs,
    font: opts.font,
    seed: opts.seed,
    vocabularySize: opts.vocabularySize,
    identical: opts.identical,
    cacheState: opts.cacheState,
    // Smoke keeps truncating by default; Mac benchmark campaigns pass false.
    allowTruncation: opts.allowTruncation ?? true,
    sampleCostMsByKey: opts.sampleCostMsByKey,
    upfrontBudget: opts.upfrontBudget,
  };
}

/**
 * Minimal bench-only entry for the bulk harness (AXV-522).
 * Not a public Exp 02 article: exposes window.__bench.runBulk for Mac / e2e.
 */
export function BulkBenchHarness() {
  const apiRef = useRef<BenchApi | null>(null);
  const autoStartedRef = useRef(false);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [lastError, setLastError] = useState<string | null>(null);
  const [cellCount, setCellCount] = useState(0);

  useEffect(() => {
    const api = installBenchApi({
      experiment: EXPERIMENT,
      // Single-text run is not supported on this page.
      run: async () => {
        throw new Error("bench: use runBulk on the bulk harness page");
      },
      estimateBudgets: async (opts = {}) => {
        // Map overlapping RunOpts fields onto bulk defaults for the Mac runner.
        return estimateBulkSessionBudgets(
          toBulkConfig({
            warmup: opts.warmup,
            iterations: opts.iterations,
            maxDurationMs: opts.maxDurationMs,
            cooldownMs: opts.cooldownMs,
            font: opts.font,
            allowTruncation: opts.allowTruncation,
            sampleCostMsByKey: opts.sampleCostMsByKey,
            upfrontBudget: opts.upfrontBudget,
          }),
        );
      },
      estimateBulkBudgets: async (opts = {}) => estimateBulkSessionBudgets(toBulkConfig(opts)),
      probeTextWidths: (sample) => probeDomCanvasParity(sample),
      probeBulkHeights: (opts) => probeBulkHeights(opts),
      runBulkCanary: async (opts = {}) => runBulkCanary(opts),
      runBulk: async (opts, signals) => {
        setStatus("running");
        setLastError(null);
        const config = toBulkConfig(opts);
        const total =
          config.paragraphCounts.length * config.scenarios.length * config.strategies.length;
        let done = 0;
        signals.onProgress({ done: 0, total, current: null });
        const startedAt = new Date();
        try {
          const cells = await runBulkSession(config, {
            onCellStart: (key) => signals.onProgress({ done, total, current: key }),
            onCellDone: () => {
              done += 1;
              signals.onProgress({ done, total, current: null });
            },
            onBudget: (a) => {
              if (a.warning) console.warn(a.warning);
            },
          });
          const record = buildBulkPageRunRecord({
            experiment: EXPERIMENT,
            label: opts.label,
            startedAt,
            finishedAt: new Date(),
            env: collectPageEnv(),
            config,
            cells,
          });
          setCellCount(record.cells.length);
          setStatus("done");
          return record;
        } catch (error) {
          setLastError(errorMessage(error));
          setStatus("error");
          throw error;
        }
      },
    });
    apiRef.current = api;

    const auto = parseBulkAutoParams(window.location.search);
    if (auto && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void api.runBulk(auto).catch((error) => {
        setLastError(errorMessage(error));
        setStatus("error");
      });
    }

    return () => {
      if (window.__bench === api) delete window.__bench;
    };
  }, []);

  return (
    <div
      id="bench"
      data-testid="bulk-bench"
      data-bench-status={status}
      data-cell-count={cellCount}
      className="font-mono text-[13px] text-[var(--color-muted)]"
    >
      <p>Bulk harness (internal). Drive via window.__bench.runBulk().</p>
      <p data-testid="bulk-bench-status">status: {status}</p>
      {lastError ? (
        <p data-testid="bulk-bench-error" className="text-red-700">
          {lastError}
        </p>
      ) : null}
    </div>
  );
}

export type { BulkPageRunRecord, BulkRunOpts };
