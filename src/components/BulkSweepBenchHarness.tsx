import { useEffect, useRef, useState } from "react";
import {
  bulkSweepRunOptsToConfig,
  installBenchApi,
  parseBulkSweepAutoParams,
  type BenchApi,
  type BulkSweepRunOpts,
} from "@/lib/bench/automation";
import { runBulkCanary } from "@/lib/bench/bulk-session";
import {
  buildBulkSweepPageRunRecord,
  BULK_SWEEP_STRATEGY_NAMES,
  runBulkSweepSession,
  type BulkSweepPageRunRecord,
} from "@/lib/bench/bulk-sweep";
import { collectPageEnv } from "@/lib/bench/env";
import { probeDomCanvasParity } from "@/lib/bench/font";
import { errorMessage } from "@/lib/bench/session";
import { RunExport } from "@/components/RunExport";

const EXPERIMENT = "02-bulk-sweep";

const defaultOpts: Required<
  Pick<BulkSweepRunOpts, "paragraphCounts" | "strategies" | "trials">
> = {
  paragraphCounts: [100],
  strategies: [...BULK_SWEEP_STRATEGY_NAMES],
  trials: 5,
};

/**
 * Minimal bench-only entry for the bulk-sweep harness (AXV-813).
 * Not a public article: exposes window.__bench.runBulkSweep for Mac / e2e,
 * and runBulkCanary so the Mac runner can reuse Exp 02 bookends on the same page.
 */
export function BulkSweepBenchHarness() {
  const apiRef = useRef<BenchApi | null>(null);
  const autoStartedRef = useRef(false);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [lastError, setLastError] = useState<string | null>(null);
  const [cellCount, setCellCount] = useState(0);
  const [record, setRecord] = useState<BulkSweepPageRunRecord | null>(null);

  useEffect(() => {
    const api = installBenchApi({
      experiment: EXPERIMENT,
      run: async () => {
        throw new Error("bench: use runBulkSweep on the bulk-sweep harness page");
      },
      estimateBudgets: async () => {
        throw new Error("bench: estimateBudgets is not available on the bulk-sweep harness");
      },
      probeTextWidths: (sample) => probeDomCanvasParity(sample),
      runBulkCanary: async (opts = {}) => runBulkCanary(opts),
      runBulkSweep: async (opts, signals) => {
        setStatus("running");
        setLastError(null);
        setRecord(null);
        const config = bulkSweepRunOptsToConfig({
          paragraphCounts: opts.paragraphCounts ?? defaultOpts.paragraphCounts,
          strategies: opts.strategies ?? defaultOpts.strategies,
          trials: opts.trials ?? opts.iterations ?? defaultOpts.trials,
          cacheState: opts.cacheState,
          warmup: opts.warmup,
          cooldownMs: opts.cooldownMs,
          font: opts.font,
          seed: opts.seed,
          vocabularySize: opts.vocabularySize,
          identical: opts.identical,
          kMax: opts.kMax,
        });
        const paragraphCounts = config.paragraphCounts ?? defaultOpts.paragraphCounts;
        const strategies = config.strategies ?? defaultOpts.strategies;
        const total = paragraphCounts.length * strategies.length;
        let done = 0;
        signals.onProgress({ done: 0, total, current: null });
        const startedAt = new Date();
        try {
          const cells = await runBulkSweepSession(config, {
            onCellStart: (key) => signals.onProgress({ done, total, current: key }),
            onCellDone: () => {
              done += 1;
              signals.onProgress({ done, total, current: null });
            },
          });
          const next = buildBulkSweepPageRunRecord({
            experiment: EXPERIMENT,
            label: opts.label,
            startedAt,
            finishedAt: new Date(),
            env: collectPageEnv(),
            config,
            cells,
          });
          setCellCount(next.cells.length);
          setRecord(next);
          setStatus("done");
          return next;
        } catch (error) {
          setLastError(errorMessage(error));
          setStatus("error");
          throw error;
        }
      },
    });
    apiRef.current = api;

    const auto = parseBulkSweepAutoParams(window.location.search);
    if (auto && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void api.runBulkSweep(auto).catch((error) => {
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
      data-testid="bulk-sweep-bench"
      data-bench-status={status}
      data-cell-count={cellCount}
      className="font-mono text-[13px] text-[var(--color-muted)]"
    >
      <p>Bulk-sweep harness (internal). Drive via window.__bench.runBulkSweep().</p>
      <p data-testid="bulk-sweep-bench-status">status: {status}</p>
      {lastError ? (
        <p data-testid="bulk-sweep-bench-error" className="text-red-700">
          {lastError}
        </p>
      ) : null}
      <RunExport record={record} />
    </div>
  );
}

export type { BulkSweepPageRunRecord, BulkSweepRunOpts };
