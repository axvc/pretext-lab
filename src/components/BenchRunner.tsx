import { useEffect, useMemo, useRef, useState } from "react";
import { runBench } from "@/lib/bench/run-bench";
import { loremOfLength } from "@/lib/bench/text-fixtures";
import {
  installBenchApi,
  parseAutoParams,
  type BenchApi,
  type RunOpts,
} from "@/lib/bench/automation";
import { collectPageEnv, detectBrowserName, measureTimerPrecisionMs } from "@/lib/bench/env";
import { probeDomCanvasParity } from "@/lib/bench/font";
import { buildPageRunRecord, type PageRunRecord } from "@/lib/bench/record";
import {
  cellKey,
  errorMessage,
  estimateSessionBudgets,
  runSession,
  runStrategyCells,
  strategyMap,
  waitForFonts,
  waitForIdle,
  type CellState,
  type SessionConfig,
} from "@/lib/bench/session";
import type { StrategyName } from "@/lib/bench/strategies/types";
import { BenchResultsSingle, type BenchCellKey } from "@/components/BenchResultsTable";
import { RunExport } from "@/components/RunExport";

type Props = {
  textLengths?: number[];
  strategies?: StrategyName[];
  containerWidthPx?: number;
  warmup?: number;
  iterations?: number;
  /** Recorded in run records as `experiment`. */
  experiment?: string;
};

const defaultTextLengths = [10, 100, 1000, 5000];
const defaultStrategies: StrategyName[] = ["dom", "canvas", "pretext"];

const strategyLabels: Record<StrategyName, string> = {
  dom: "DOM",
  canvas: "Canvas",
  pretext: "Pretext",
};

function createInitialCells(
  strategies: StrategyName[],
  textLengths: number[],
): Record<BenchCellKey, CellState> {
  const cells = {} as Record<BenchCellKey, CellState>;
  for (const strategy of strategies) {
    for (const length of textLengths) {
      cells[cellKey(strategy, length)] = { kind: "pending" };
    }
  }
  return cells;
}

export function BenchRunner({
  textLengths = defaultTextLengths,
  strategies = defaultStrategies,
  containerWidthPx = 600,
  warmup = 500,
  iterations = 1000,
  experiment = "01-single-measurement",
}: Props) {
  const [cells, setCells] = useState<Record<BenchCellKey, CellState>>(() =>
    createInitialCells(strategies, textLengths),
  );
  const [running, setRunning] = useState(false);
  const [selectedLength, setSelectedLength] = useState(textLengths[2] ?? textLengths[0]!);
  const [activeStrategies, setActiveStrategies] = useState<Set<StrategyName>>(
    new Set(strategies),
  );
  const [preWarmState, setPreWarmState] = useState<"idle" | "running" | "done">("idle");
  const [browserWarning, setBrowserWarning] = useState<{
    browserName: string;
    precisionMs: number;
  } | null>(null);

  useEffect(() => {
    const precisionMs = measureTimerPrecisionMs();
    if (precisionMs >= 2) {
      setBrowserWarning({ browserName: detectBrowserName(), precisionMs });
    }
  }, []);

  function hasDataFor(length: number): boolean {
    return [...activeStrategies].some((s) => cells[cellKey(s, length)]?.kind === "done");
  }

  function hasResultsFor(length: number): boolean {
    return [...activeStrategies].some(
      (s) => cells[cellKey(s, length)]?.kind === "done" || cells[cellKey(s, length)]?.kind === "running",
    );
  }

  const runningLength = useMemo(() => {
    for (const length of textLengths) {
      for (const s of activeStrategies) {
        if (cells[cellKey(s, length)]?.kind === "running") return length;
      }
    }
    return null;
  }, [cells, textLengths, activeStrategies]);

  const doneCells = useMemo(
    () => Object.values(cells).filter((c) => c.kind === "done").length,
    [cells],
  );

  const totalRunningCells = useMemo(
    () => [...activeStrategies].length * textLengths.length,
    [activeStrategies, textLengths],
  );

  const errorCells = useMemo(
    () => Object.values(cells).filter((c) => c.kind === "error").length,
    [cells],
  );

  function toggleStrategy(s: StrategyName) {
    setActiveStrategies((prev) => {
      const next = new Set(prev);
      if (next.has(s)) {
        if (next.size > 1) next.delete(s);
      } else {
        next.add(s);
      }
      return next;
    });
  }

  const busyRef = useRef(false);
  const apiRef = useRef<BenchApi | null>(null);
  const autoStartedRef = useRef(false);
  const [benchStatus, setBenchStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  // Export controls are opt-in (?export=1) so the published page does not change.
  const [exportEnabled, setExportEnabled] = useState(false);
  const [lastRecord, setLastRecord] = useState<PageRunRecord | null>(null);
  const [fontGateError, setFontGateError] = useState<string | null>(null);

  function baseConfig(): SessionConfig {
    return { lengths: textLengths, strategies, containerWidthPx, warmup, iterations };
  }

  function applyCellState(key: BenchCellKey, state: CellState) {
    setCells((current) => ({ ...current, [key]: state }));
  }

  // The single run path. The UI buttons and window.__bench.run() both end up here.
  async function execute(
    opts: RunOpts,
    signals: { onProgress: (progress: { done: number; total: number; current: string | null }) => void },
  ) {
    if (busyRef.current) throw new Error("bench: a run is already in progress");
    busyRef.current = true;
    const config: SessionConfig = {
      ...baseConfig(),
      lengths: opts.lengths ?? textLengths,
      strategies: opts.strategies ?? strategies,
      warmup: opts.warmup ?? warmup,
      iterations: opts.iterations ?? iterations,
      batchSize: opts.batchSize,
      maxDurationMs: opts.maxDurationMs,
      cooldownMs: opts.cooldownMs,
      font: opts.font,
      allowTruncation: opts.allowTruncation,
      sampleCostMsByKey: opts.sampleCostMsByKey,
      upfrontBudget: opts.upfrontBudget,
    };
    const total = config.lengths.length * config.strategies.length;
    let done = 0;
    setBenchStatus("running");
    setRunning(true);
    setPreWarmState("idle");
    setCells(createInitialCells(strategies, textLengths));
    const startedAt = new Date();
    setFontGateError(null);
    try {
      const results = await runSession(config, {
        onCellState: applyCellState,
        onCellStart: (key) => signals.onProgress({ done, total, current: key }),
        onCellDone: () => {
          done += 1;
          signals.onProgress({ done, total, current: null });
        },
        onBudget: (a) => {
          if (a.warning) console.warn(a.warning);
        },
      });
      const record = buildPageRunRecord({
        experiment,
        label: opts.label,
        startedAt,
        finishedAt: new Date(),
        env: collectPageEnv(),
        config,
        cells: results,
      });
      setLastRecord(record);
      setBenchStatus("done");
      return record;
    } catch (error) {
      setBenchStatus("error");
      setFontGateError(errorMessage(error));
      throw error;
    } finally {
      busyRef.current = false;
      setRunning(false);
    }
  }

  // Always points at the latest render's execute(), so the registered adapter never goes stale.
  const executeRef = useRef(execute);
  executeRef.current = execute;

  useEffect(() => {
    const api = installBenchApi({
      experiment,
      run: (opts, signals) => executeRef.current(opts, signals),
      estimateBudgets: async (opts = {}) => {
        const config: SessionConfig = {
          ...baseConfig(),
          lengths: opts.lengths ?? textLengths,
          strategies: opts.strategies ?? strategies,
          warmup: opts.warmup ?? warmup,
          iterations: opts.iterations ?? iterations,
          batchSize: opts.batchSize,
          maxDurationMs: opts.maxDurationMs,
          cooldownMs: opts.cooldownMs,
          font: opts.font,
          allowTruncation: opts.allowTruncation,
          sampleCostMsByKey: opts.sampleCostMsByKey,
        };
        return estimateSessionBudgets(config, {
          onBudget: (a) => {
            if (a.warning) console.warn(a.warning);
          },
        });
      },
      // Real DOM/canvas paths (same helpers as the strategies) after ensureBenchFont.
      probeTextWidths: (sample) => probeDomCanvasParity(sample),
    });
    apiRef.current = api;

    setExportEnabled(new URLSearchParams(window.location.search).get("export") === "1");
    const auto = parseAutoParams(window.location.search);
    if (auto && !autoStartedRef.current) {
      autoStartedRef.current = true;
      // Route through api.run so font-unresolved sets status=error and rejects whenDone
      // (a separate waitForFonts().catch(() => {}) left the driver hanging on idle).
      void api.run(auto).catch((error) => {
        setFontGateError(errorMessage(error));
      });
    }
    return () => {
      if (window.__bench === api) delete window.__bench;
    };
  }, []);

  function runBenchmark(lengths: number[]) {
    const active = strategies.filter((s) => activeStrategies.has(s));
    void apiRef.current?.run({ lengths, strategies: active }).catch(() => {});
  }

  async function retryStrategy(strategyName: StrategyName) {
    if (running || busyRef.current) return;
    busyRef.current = true;
    setCells((prev) => {
      const next = { ...prev };
      for (const length of textLengths) {
        next[cellKey(strategyName, length)] = { kind: "pending" };
      }
      return next;
    });
    setRunning(true);
    try {
      await runStrategyCells(strategyName, textLengths, baseConfig(), { onCellState: applyCellState });
    } finally {
      busyRef.current = false;
      setRunning(false);
    }
  }

  async function preWarm() {
    busyRef.current = true;
    setRunning(true);
    setPreWarmState("running");
    setFontGateError(null);
    try {
      await waitForFonts();
      for (const strategyName of strategies) {
        if (!activeStrategies.has(strategyName)) continue;
        const text = loremOfLength(selectedLength);
        const strategy = strategyMap[strategyName];
        try {
          for (let i = 0; i < 4; i++) {
            const { measurer } = await strategy.prepareForText(text);
            measurer.teardown?.();
            await waitForIdle();
          }
          const { measurer } = await strategy.prepareForText(text);
          await runBench(
            { measure: () => { measurer.measure(containerWidthPx); }, teardown: () => { measurer.teardown?.(); } },
            { warmup: 100, iterations: 1 },
          );
        } catch {}
        await waitForIdle();
      }
      setPreWarmState("done");
    } catch (error) {
      const message = errorMessage(error);
      setFontGateError(message);
      setBenchStatus("error");
      setPreWarmState("idle");
    } finally {
      busyRef.current = false;
      setRunning(false);
    }
  }

  // Reads live progress from the first running cell for selectedLength.
  function runBenchmarkBtnLabel(): string {
    if (!running) return "[ Run benchmark ]";
    for (const s of strategies) {
      const cell = cells[cellKey(s, selectedLength)];
      if (cell?.kind === "running" && cell.progress) {
        return cell.phase === "warmup"
          ? `Warming up… ${cell.progress.current} / ${cell.progress.total}`
          : `Running… ${cell.progress.current} / ${cell.progress.total}`;
      }
    }
    return "Running…";
  }

  const statusText = running
    ? `${doneCells}/${totalRunningCells} done${errorCells > 0 ? `, ${errorCells} failed` : ""}…`
    : errorCells > 0
      ? `${errorCells} failed`
      : "";

  return (
    <div
      id="bench"
      data-testid="bench"
      data-bench-status={benchStatus}
      className="not-prose my-10"
    >
      <div
        className="rounded-lg p-8 max-w-[700px]"
        style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}
      >
        {fontGateError && (
          <p
            data-testid="bench-font-error"
            className="font-mono text-[12px] leading-[1.5] mb-6"
            style={{ color: "var(--color-error)" }}
          >
            {fontGateError}
          </p>
        )}

        {/* Unsupported browser warning */}
        {browserWarning && (
          <div
            className="rounded-lg mb-6"
            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}
          >
            <div className="p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <p
                  className="font-mono text-[10px] uppercase tracking-[1.6px]"
                  style={{ color: "var(--color-muted)" }}
                >
                  Bench · Detected: {browserWarning.browserName}
                </p>
                <p className="font-mono text-[10px]" style={{ color: "var(--color-muted)" }}>?</p>
              </div>
              <hr style={{ border: "none", borderTop: "1px solid var(--color-border)", margin: 0 }} />
              <p
                className="font-mono text-[12px] leading-[1.5]"
                style={{ color: "var(--color-error)" }}
              >
                Browser timer precision insufficient (~{Math.round(browserWarning.precisionMs)} ms).
                Results may be unreliable. Run in Chrome / Firefox / Safari for best precision.
              </p>
              <hr style={{ border: "none", borderTop: "1px solid var(--color-border)", margin: 0 }} />
              <p className="font-mono text-[10px]" style={{ color: "var(--color-dim)" }}>
                Run controls remain enabled below.
              </p>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <p
            className="font-mono text-[11px] uppercase tracking-[1.6px]"
            style={{ color: "var(--color-muted)" }}
          >
            Bench · {iterations.toLocaleString()} iterations
          </p>
          {statusText && (
            <p className="font-mono text-[11px]" style={{ color: "var(--color-dim)" }}>
              {statusText}
            </p>
          )}
        </div>

        {/* Size selector */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex gap-2">
            {textLengths.map((length) => {
              const isSelected = length === selectedLength;
              const isRunningThis = runningLength === length;
              const hasDone = hasDataFor(length);
              return (
                <button
                  key={length}
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedLength(length)}
                  className={`btn-size w-16 h-8 font-mono text-[13px] transition-colors${isSelected ? " is-selected" : hasDone ? " has-data" : ""}`}
                >
                  {isRunningThis && running ? "…" : length}
                </button>
              );
            })}
          </div>

          {/* Strategy toggles */}
          <div className="flex gap-5">
            {strategies.map((s) => {
              const checked = activeStrategies.has(s);
              return (
                <button
                  key={s}
                  type="button"
                  disabled={running}
                  onClick={() => toggleStrategy(s)}
                  className="btn-checkbox flex items-center gap-2 font-mono text-[13px]"
                >
                  <span
                    className="checkbox-box inline-block w-3 h-3 shrink-0"
                    style={{
                      background: checked ? "var(--color-accent)" : "transparent",
                      border: `1px solid ${checked ? "var(--color-accent)" : "var(--color-border)"}`,
                    }}
                  />
                  <span
                    className="checkbox-label"
                    style={{ color: checked ? "var(--color-fg)" : "var(--color-muted)" }}
                  >
                    {strategyLabels[s]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex gap-4 mb-4">
          <div className="flex flex-col gap-2 flex-1">
            <button
              type="button"
              disabled={running}
              onClick={() => void preWarm()}
              className={`btn-secondary h-12 w-full font-mono text-[14px]${preWarmState === "running" ? " is-loading" : ""}`}
            >
              {preWarmState === "running" ? "Pre-warming…" : "[ Pre-warm ]"}
            </button>
            <p className="font-mono text-[11px]" style={{ color: "var(--color-dim)" }}>
              {preWarmState === "done"
                ? <span style={{ color: "var(--color-accent)" }}>✓ Warmed — run benchmark now</span>
                : "Recommended before first run"}
            </p>
          </div>

          <div className="flex flex-col gap-2 flex-1">
            <button
              type="button"
              disabled={running}
              onClick={() => void runBenchmark([selectedLength])}
              className={`btn-primary h-12 w-full font-mono text-[14px]${running ? " is-loading" : ""}`}
            >
              {runBenchmarkBtnLabel()}
            </button>
            <p className="font-mono text-[11px]" style={{ color: "var(--color-dim)" }}>
              First run includes cold-start cost
            </p>
          </div>
        </div>

        {/* Run all sizes */}
        <div className="mb-6">
          <button
            type="button"
            disabled={running}
            onClick={() => void runBenchmark(textLengths)}
            className="btn-tertiary font-mono text-[11px]"
          >
            {running ? "Running…" : "[ Run all sizes ]"}
          </button>
        </div>

        {exportEnabled && <RunExport record={lastRecord} />}

        {/* Results — always inside panel, for selectedLength */}
        {hasResultsFor(selectedLength) && (
          <BenchResultsSingle
            length={selectedLength}
            strategies={[...activeStrategies]}
            cells={cells}
            iterations={iterations}
            onRetry={retryStrategy}
          />
        )}
      </div>
    </div>
  );
}
