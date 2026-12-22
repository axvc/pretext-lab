import { useEffect, useRef, useState } from "react";
import {
  installBenchApi,
  parseStreamAutoParams,
  streamRunOptsToConfig,
  type BenchApi,
  type StreamRunOpts,
} from "@/lib/bench/automation";
import { runBulkCanary } from "@/lib/bench/bulk-session";
import { collectPageEnv } from "@/lib/bench/env";
import { probeDomCanvasParity } from "@/lib/bench/font";
import { errorMessage } from "@/lib/bench/session";
import {
  buildStreamPageRunRecord,
  probeStreamHeights,
  runStreamSession,
  type StreamPageRunRecord,
} from "@/lib/bench/stream-session";
import { RunExport } from "@/components/RunExport";

const EXPERIMENT = "04-streaming-harness";

const defaultOpts: Required<Pick<StreamRunOpts, "tokenCounts" | "strategies" | "warmup">> = {
  tokenCounts: [50],
  strategies: ["dom", "canvas", "pretext"],
  warmup: 0,
};

/**
 * Minimal bench-only entry for the streaming harness (AXV-799 / AXV-800 / AXV-801).
 * Not a public Exp 04 article: exposes window.__bench.runStream for Mac / e2e,
 * and RunExport so a small-N Chrome run can download schema-valid JSON.
 * Also exposes runBulkCanary so the Mac runner can reuse Exp 02 bookends on
 * the same /bench/stream page without dual-URL navigation.
 */
export function StreamBenchHarness() {
  const apiRef = useRef<BenchApi | null>(null);
  const autoStartedRef = useRef(false);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [lastError, setLastError] = useState<string | null>(null);
  const [cellCount, setCellCount] = useState(0);
  const [record, setRecord] = useState<StreamPageRunRecord | null>(null);

  useEffect(() => {
    const api = installBenchApi({
      experiment: EXPERIMENT,
      run: async () => {
        throw new Error("bench: use runStream on the streaming harness page");
      },
      estimateBudgets: async () => {
        throw new Error("bench: estimateBudgets is not available on the streaming harness");
      },
      probeTextWidths: (sample) => probeDomCanvasParity(sample),
      probeStreamHeights: (opts) => probeStreamHeights(opts),
      // Same bulk canary as /bench/bulk: machine bookends for Mac stream campaigns.
      runBulkCanary: async (opts = {}) => runBulkCanary(opts),
      runStream: async (opts, signals) => {
        setStatus("running");
        setLastError(null);
        setRecord(null);
        const config = streamRunOptsToConfig({
          tokenCounts: opts.tokenCounts ?? defaultOpts.tokenCounts,
          strategies: opts.strategies ?? defaultOpts.strategies,
          warmup: opts.warmup ?? defaultOpts.warmup,
          chunkMode: opts.chunkMode,
          fixedChunkSize: opts.fixedChunkSize,
          widthPx: opts.widthPx,
          maxDurationMs: opts.maxDurationMs,
          cooldownMs: opts.cooldownMs,
          font: opts.font,
          seed: opts.seed,
          allowTruncation: opts.allowTruncation ?? true,
          sampleCostMsByKey: opts.sampleCostMsByKey,
        });
        const tokenCounts = config.tokenCounts ?? defaultOpts.tokenCounts;
        const strategies = config.strategies ?? defaultOpts.strategies;
        const total = tokenCounts.length * strategies.length;
        let done = 0;
        signals.onProgress({ done: 0, total, current: null });
        const startedAt = new Date();
        try {
          const cells = await runStreamSession(config, {
            onCellStart: (key) => signals.onProgress({ done, total, current: key }),
            onCellDone: () => {
              done += 1;
              signals.onProgress({ done, total, current: null });
            },
            onBudget: (a) => {
              if (a.warning) console.warn(a.warning);
            },
          });
          const next = buildStreamPageRunRecord({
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

    const auto = parseStreamAutoParams(window.location.search);
    if (auto && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void api.runStream(auto).catch((error) => {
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
      data-testid="stream-bench"
      data-bench-status={status}
      data-cell-count={cellCount}
      className="font-mono text-[13px] text-[var(--color-muted)]"
    >
      <p>Streaming harness (internal). Drive via window.__bench.runStream().</p>
      <p data-testid="stream-bench-status">status: {status}</p>
      {lastError ? (
        <p data-testid="stream-bench-error" className="text-red-700">
          {lastError}
        </p>
      ) : null}
      <RunExport record={record} />
    </div>
  );
}

export type { StreamPageRunRecord, StreamRunOpts };
