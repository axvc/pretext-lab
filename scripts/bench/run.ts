#!/usr/bin/env node
/**
 * CLI: `pnpm bench:run`
 * Drives headed stock browsers via WebdriverIO, writes RunRecords to results/local/.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import {
  BENCH_FONT,
  BENCH_FONT_SAMPLE,
  INTER_FONT_SOURCE,
  INTER_FONT_VERSION,
  benchFontHostFields,
} from "../../src/lib/bench/font";
import {
  assessPlanBudgets,
  budgetRequiresAllowTruncation,
  parseSampleCostMs,
  type CellBudgetAssessment,
} from "../../src/lib/bench/budget";
import { isBulkNonConvergenceBudget } from "../../src/lib/bench/bulk-session";
import { CAMPAIGN_ID_RE, RUN_KINDS, type RunKind } from "../../src/lib/results/schema";
import { evaluateAcceptance } from "../../src/lib/results/accept";
import { formatBulkDriftLog } from "../../src/lib/results/drift";
import { canaryDriftPct } from "../../src/lib/results/policy";
import { paths, writeJson } from "../results/io";
import { buildRunRecord, cellP50, type BuildMarker } from "./assemble";
import { BROWSER_PGREP_NAMES } from "./browser-paths";
import {
  DEVTOOLS_PROBE_FN,
  evaluateDevtools,
  killTrackedProcesses,
  launchBrowser,
  trackPid,
  type BrowserHandle,
  type BrowserName,
  type DevtoolsProbe,
} from "./browsers";
import {
  bulkSweepCampaignConfig,
  createManifest,
  planCampaign,
  streamCampaignConfig,
  type Manifest,
} from "./campaign";
import { sleep, withDeadline } from "./deadline";
import { realExec } from "./exec";
import { collectHostEnv, type HostSnapshot } from "./host-env";
import {
  chooseStoredIdleGate,
  evaluateIdleGate,
  formatOtherCpuProcesses,
  idleGateEvidence,
  isOnlyOtherCpuFailure,
  type GateResult,
} from "./idle-gate";
import {
  BENCH_PREVIEW_HOST,
  BENCH_PREVIEW_ORIGIN,
  BENCH_PREVIEW_PORT,
  verifyServedBuildMarker,
} from "./preview";
import { runPreflight } from "./preflight";
import {
  checkCampaignCleanup,
  defaultLeftoverProbe,
  formatCleanupLeftovers,
  snapshotCleanupBaseline,
} from "./teardown";
import {
  assertBulkCanaryPageResult,
  openFreshBenchPage,
  runBulkCanaryBookends,
} from "./bulk-canary-flow";
import { BULK_CELL_WALL_CAP_MS } from "../../src/lib/bench/bulk-sampling";
import type { BulkSweepStrategyName } from "../../src/lib/bench/bulk-sweep";
import { STREAM_CELL_WALL_CAP_MS } from "../../src/lib/bench/stream-sampling";
import type { StreamChunkMode } from "../../src/lib/bench/stream-fixtures";
import type { StreamStrategyName } from "../../src/lib/bench/strategies/stream-types";
import {
  argvFlags,
  benchPageUrl,
  buildBulkCanaryOpts,
  buildBulkMainOpts,
  buildBulkSweepMainOpts,
  buildSingleMainOpts,
  buildStreamMainOpts,
  bulkPlanKeys,
  bulkSampleCostsForRun,
  bulkSweepPlanKeys,
  defaultBulkSweepParagraphCounts,
  defaultBulkSweepTrials,
  defaultStreamTokenCounts,
  flagPresent,
  parseBenchMode,
  parseBrowsers,
  parseBulkScenarios,
  parseBulkStrategies,
  parseBulkSweepStrategies,
  parseNumberList,
  parseStreamChunkMode,
  parseStreamStrategies,
  resolveBulkCacheStateFlag,
  resolveBulkCanaryParagraphCount,
  singlePlanKeys,
  slotDeadlineMs,
  STREAM_CANARY_PARAGRAPH_COUNT,
  streamPlanKeys,
  type BulkPageOpts,
  type BulkSweepPageOpts,
  type SinglePageOpts,
  type StreamPageOpts,
} from "./run-config";

const require = createRequire(import.meta.url);
const SITE_URL = `${BENCH_PREVIEW_ORIGIN}/`;

type RunOptsPage = SinglePageOpts;

async function waitHttpOk(
  url: string,
  deadlineMs: number,
  isAlive: () => boolean,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    if (!isAlive()) {
      throw new Error("preview server exited (port busy?)");
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error(`HTTP ${url} not ready within ${deadlineMs}ms`);
}

type PreviewHandle = {
  child: ChildProcess;
  /** False once the child has exited. */
  alive: () => boolean;
  /** Rejects if/when the child exits (with a clear message). */
  exited: Promise<never>;
};

async function startPreview(root: string): Promise<PreviewHandle> {
  const child = spawn(
    "pnpm",
    [
      "exec",
      "astro",
      "preview",
      "--host",
      BENCH_PREVIEW_HOST,
      "--port",
      String(BENCH_PREVIEW_PORT),
      "--strictPort",
    ],
    {
      cwd: root,
      env: { ...process.env, BENCH_BUILD: "1" },
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
    },
  );
  trackPid(child.pid);

  let alive = true;
  let exitDetail = "preview server exited (port busy?)";
  const stderrChunks: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrChunks.push(chunk);
    // Surface startup diagnostics immediately.
    process.stderr.write(chunk);
  });

  const exited: Promise<never> = new Promise((_, reject) => {
    child.on("error", (error) => {
      alive = false;
      exitDetail = `preview server failed to start: ${error.message}`;
      reject(new Error(exitDetail));
    });
    child.on("exit", (code, signal) => {
      alive = false;
      const tail = stderrChunks.join("").trim();
      const why =
        code !== null
          ? `exit code ${code}`
          : signal
            ? `signal ${signal}`
            : "unknown reason";
      exitDetail = tail
        ? `preview server exited (${why}): ${tail.split("\n").slice(-5).join(" | ")}`
        : `preview server exited (port busy?) (${why})`;
      reject(new Error(exitDetail));
    });
  });
  // Avoid unhandled rejection if nobody awaits exited yet.
  exited.catch(() => undefined);

  return {
    child,
    alive: () => alive,
    exited,
  };
}

function stopChild(child: ChildProcess | undefined): void {
  if (!child?.pid) return;
  try {
    child.kill("SIGTERM");
  } catch {
    /* gone */
  }
}

async function waitForBenchApi(browser: WebdriverIO.Browser, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    const ready = await browser.execute(() => Boolean(window.__bench));
    if (ready) return;
    await sleep(250);
  }
  throw new Error("window.__bench not ready within deadline");
}

async function probeFont(browser: WebdriverIO.Browser): Promise<{
  resolved: boolean;
  widths: { inter: number; serif: number; sans: number; mono: number };
}> {
  return browser.execute(
    async (requested: string, sample: string) => {
      try {
        await document.fonts.load(requested, sample);
      } catch {
        /* fall through to check + width probe */
      }
      const checkOk = document.fonts.check(requested, sample);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return { resolved: false, widths: { inter: 0, serif: 0, sans: 0, mono: 0 } };
      const measure = (font: string) => {
        ctx.font = font;
        return ctx.measureText(sample).width;
      };
      const inter = measure(requested);
      const serif = measure("16px serif");
      const sans = measure("16px sans-serif");
      const mono = measure("16px monospace");
      const resolved = checkOk && inter !== serif && inter !== sans && inter !== mono;
      return { resolved, widths: { inter, serif, sans, mono } };
    },
    BENCH_FONT,
    BENCH_FONT_SAMPLE,
  );
}

/**
 * Close the current WebDriver session, launch a fresh one for the same browser,
 * navigate to the bench page, and re-probe Inter. Used for Safari bulk end canary
 * so WebContent state after Canvas pre-warm does not inflate end-canary p50 (AXV-767).
 * Removes `previous` from `handles` before close so teardown does not double-close.
 */
async function relaunchBrowserForEndCanary(args: {
  previous: BrowserHandle;
  handles: BrowserHandle[];
  browserName: BrowserName;
  headless: boolean;
  chromedriver?: string;
  geckodriver?: string;
  deadlineMs: number;
  pageUrl: string;
}): Promise<BrowserHandle> {
  const {
    previous,
    handles,
    browserName,
    headless,
    chromedriver,
    geckodriver,
    deadlineMs,
    pageUrl,
  } = args;
  const idx = handles.indexOf(previous);
  if (idx >= 0) handles.splice(idx, 1);

  const totalStart = Date.now();
  const closeStart = Date.now();
  await previous.close();
  const closeMs = Date.now() - closeStart;

  const launchStart = Date.now();
  const next = await launchBrowser(browserName, {
    headless,
    chromedriver,
    geckodriver,
    windowSize: { width: 1280, height: 900 },
    connectionRetryTimeout: deadlineMs,
  });
  const launchMs = Date.now() - launchStart;
  handles.push(next);

  const navigateStart = Date.now();
  await next.browser.url(pageUrl);
  await waitForBenchApi(next.browser, 30_000);
  await next.browser.setTimeout({ script: deadlineMs });
  const font = await probeFont(next.browser);
  if (!font.resolved) {
    throw new Error(
      `font-unresolved after Safari relaunch before end canary ` +
        `(widths=${JSON.stringify(font.widths)})`,
    );
  }
  const navigateFontMs = Date.now() - navigateStart;
  const totalMs = Date.now() - totalStart;
  console.log(
    `safari end-canary relaunch: close_ms=${closeMs} launch_ms=${launchMs} ` +
      `navigate_font_ms=${navigateFontMs} total_ms=${totalMs}`,
  );
  return next;
}

async function runPage(
  browser: WebdriverIO.Browser,
  opts: RunOptsPage,
): Promise<Record<string, unknown>> {
  // WebdriverIO v10 removed executeAsync; pass an async function to execute instead.
  // Retries stay off (connectionRetryCount: 0) so a timed-out HTTP call cannot re-run the bench.
  const result = await browser.execute(async (runOpts: RunOptsPage) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    try {
      return await api.run(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as Record<string, unknown>;
}

async function runBulkPage(
  browser: WebdriverIO.Browser,
  opts: BulkPageOpts,
): Promise<Record<string, unknown>> {
  const result = await browser.execute(async (runOpts: BulkPageOpts) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.runBulk !== "function") {
      return { __error: "window.__bench.runBulk missing" };
    }
    try {
      return await api.runBulk(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as Record<string, unknown>;
}

async function runStreamPage(
  browser: WebdriverIO.Browser,
  opts: StreamPageOpts,
): Promise<Record<string, unknown>> {
  const result = await browser.execute(async (runOpts: StreamPageOpts) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.runStream !== "function") {
      return { __error: "window.__bench.runStream missing" };
    }
    try {
      return await api.runStream(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as Record<string, unknown>;
}

/** Soft cap for one stream runStream call: wall per cell + slack. */
function streamRunStepTimeoutMs(cellCount: number): number {
  return Math.max(1, cellCount) * (STREAM_CELL_WALL_CAP_MS + 15_000) + 60_000;
}

async function runBulkSweepPage(
  browser: WebdriverIO.Browser,
  opts: BulkSweepPageOpts,
): Promise<Record<string, unknown>> {
  const result = await browser.execute(async (runOpts: BulkSweepPageOpts) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.runBulkSweep !== "function") {
      return { __error: "window.__bench.runBulkSweep missing" };
    }
    try {
      return await api.runBulkSweep(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as Record<string, unknown>;
}

/** Soft cap for one bulk-sweep runBulkSweep call: wall per cell + slack. */
function bulkSweepRunStepTimeoutMs(cellCount: number): number {
  return slotDeadlineMs({
    mode: "bulk-sweep",
    cellCount: Math.max(1, cellCount),
    maxDurationMs: undefined,
  });
}

type BulkCanaryPageResult = {
  cell: string;
  p50: number;
  canaryBatchSize: number;
  paragraphCount: number;
  nSamples: number;
};

async function runBulkCanaryPage(
  browser: WebdriverIO.Browser,
  opts: ReturnType<typeof buildBulkCanaryOpts>,
): Promise<BulkCanaryPageResult> {
  const result = await browser.execute(async (runOpts: typeof opts) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.runBulkCanary !== "function") {
      return { __error: "window.__bench.runBulkCanary missing" };
    }
    try {
      return await api.runBulkCanary(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  const canary = result as BulkCanaryPageResult;
  assertBulkCanaryPageResult(canary);
  return canary;
}

/**
 * Finite watchdog for one in-page bench step. The slot-level deadline can be
 * hours on a full grid; a stuck estimate (e.g. requestIdleCallback never
 * firing) must fail with a clear step label instead of hanging until then.
 */
async function withPageStepTimeout<T>(
  label: string,
  timeoutMs: number,
  run: () => Promise<T>,
  onTimeout: () => Promise<void>,
): Promise<T> {
  try {
    return await withDeadline(run(), timeoutMs, onTimeout);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/deadline exceeded/i.test(message)) {
      throw new Error(
        `page step timed out after ${timeoutMs}ms (${label}). ` +
          `The page may be stuck awaiting idle time or a promise that never resolves.`,
      );
    }
    throw error;
  }
}

/** Generous cap for one bulk estimate pass: one wall-cap budget per cell + slack. */
function bulkEstimateStepTimeoutMs(cellCount: number): number {
  return Math.max(1, cellCount) * (BULK_CELL_WALL_CAP_MS + 15_000) + 60_000;
}

/** Estimate every planned cell before any timed samples; results are logged in Node. */
async function estimatePageBudgets(
  browser: WebdriverIO.Browser,
  opts: RunOptsPage,
): Promise<CellBudgetAssessment[]> {
  const result = await browser.execute(async (runOpts: RunOptsPage) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.estimateBudgets !== "function") {
      return { __error: "window.__bench.estimateBudgets missing" };
    }
    try {
      return await api.estimateBudgets(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as CellBudgetAssessment[];
}

async function estimateBulkPageBudgets(
  browser: WebdriverIO.Browser,
  opts: BulkPageOpts,
): Promise<CellBudgetAssessment[]> {
  const result = await browser.execute(async (runOpts: BulkPageOpts) => {
    const api = window.__bench;
    if (!api) return { __error: "window.__bench missing" };
    if (typeof api.estimateBulkBudgets !== "function") {
      return { __error: "window.__bench.estimateBulkBudgets missing" };
    }
    try {
      return await api.estimateBulkBudgets(runOpts as never);
    } catch (e: unknown) {
      return { __error: String(e) };
    }
  }, opts);
  if (result && typeof result === "object" && "__error" in (result as object)) {
    throw new Error(String((result as { __error: string }).__error));
  }
  return result as CellBudgetAssessment[];
}

function packageVersion(name: string, root: string): string {
  try {
    const pkg = require(path.join(root, "node_modules", name, "package.json")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    try {
      const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name] ?? "unknown";
    } catch {
      return "unknown";
    }
  }
}

function loadSnapshot(s: HostSnapshot) {
  return {
    loadavg1: s.loadavg1,
    power: s.power,
    thermal: { throttled: s.thermal.throttled },
  };
}

async function main(): Promise<void> {
  const flags = argvFlags();
  const { values } = parseArgs({
    args: flags,
    options: {
      mode: { type: "string", default: "single" },
      experiment: { type: "string", default: "01-single-measurement" },
      browsers: { type: "string" },
      repeats: { type: "string", default: "5" },
      lengths: { type: "string", default: "10,100,1000,5000" },
      n: { type: "string" },
      "paragraph-counts": { type: "string" },
      scenarios: { type: "string" },
      strategies: { type: "string" },
      identical: { type: "boolean", default: false },
      /** AXV-629 short form; same as --cache-state. */
      cache: { type: "string" },
      "cache-state": { type: "string" },
      warmup: { type: "string" },
      iterations: { type: "string" },
      "max-duration-ms": { type: "string" },
      "cooldown-ms": { type: "string", default: "500" },
      "between-runs-ms": { type: "string", default: "30000" },
      "batch-size": { type: "string" },
      "sample-cost-ms": { type: "string" },
      "allow-truncation": { type: "boolean", default: false },
      "chunk-mode": { type: "string" },
      "fixed-chunk-size": { type: "string" },
      seed: { type: "string" },
      campaign: { type: "string" },
      kind: { type: "string", default: "benchmark" },
      headless: { type: "boolean", default: false },
      machine: { type: "string" },
      chromedriver: { type: "string" },
      geckodriver: { type: "string" },
      "allow-non-mac": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });

  if (values.help) {
    console.log(`Usage:
  Exp 01 (default):
    pnpm bench:run -- --experiment 01-single-measurement --browsers safari,chrome,firefox --campaign <id> ...

  Bulk (Exp 02 harness at /bench/bulk):
    pnpm bench:run -- --mode bulk --browsers safari,chrome,firefox \\
      --n 10,100 --scenarios first-render,re-layout --campaign <id> --kind benchmark --seed <n>

  Stream (Exp 04 harness at /bench/stream):
    pnpm bench:run -- --mode stream --browsers safari,chrome,firefox \\
      --n 50,100 --strategies dom,canvas,pretext --chunk-mode bpe-like \\
      --campaign <id> --kind benchmark --seed <n>

  Bulk-sweep re-layout break-even (AXV-813 harness at /bench/bulk-sweep):
    pnpm bench:run -- --mode bulk-sweep --browsers chrome,firefox,safari \\
      --n 1000,5000 --strategies canvas,pretext --cache cold \\
      --campaign exp02-bulk-sweep-cold-<id> --kind benchmark --seed 20261213
    pnpm bench:run -- --mode bulk-sweep --browsers chrome,firefox,safari \\
      --n 1000,5000 --strategies canvas,pretext --cache warm \\
      --campaign exp02-bulk-sweep-warm-<id> --kind benchmark --seed 20261213

  Cold vs warm mini-study at N=1000 (AXV-629), six runs (3 browsers × cold/warm):
    pnpm bench:run -- --mode bulk --browsers chrome,firefox,safari \\
      --n 1000 --scenarios first-render,re-layout --cache cold \\
      --campaign exp02-cache-cold-YYYYMMDD --kind benchmark --seed <n>
    pnpm bench:run -- --mode bulk --browsers chrome,firefox,safari \\
      --n 1000 --scenarios first-render,re-layout --cache warm \\
      --campaign exp02-cache-warm-YYYYMMDD --kind benchmark --seed <n>

Duration budget:
  --max-duration-ms <n>     Per-cell timed-loop budget (Exp 01 default 60000;
                            bulk omits this so planBulkSampling decides, capped at 30 s;
                            stream omits this so resolveStreamDurationBudget decides,
                            capped at 60 s)
  --sample-cost-ms k=ms,... Explicit per-sample costs for planning
                            (e.g. dom-5000=270 or canvas-first-render-n10=0.5
                            or pretext-stream-bpe-50=0.4).
                            Without this, the runner estimates in-browser and
                            logs warnings BEFORE any timed samples.
  --allow-truncation        Proceed when requested n cannot fit, or when the
                            sample cost cannot be verified (coarse timer / no
                            warmup). Required for kind=benchmark/calibration;
                            smoke/exploratory allow truncation by default.
                            Benchmark/calibration abort the slot before timing
                            if any planned cell would truncate or is unverified.
                            Bulk 30 s non-convergence records didNotConverge
                            and continues; unknown cost still refuses.

Short Mac mini smoke (expect DOM-5000 truncation at a 5 s cell budget):
  pnpm bench:run -- --kind smoke --browsers chrome,firefox,safari \\
    --repeats 1 --lengths 1000,5000 --warmup 50 --iterations 50 \\
    --max-duration-ms 5000 --allow-truncation --campaign smoke-<id>

Bulk smoke:
  pnpm bench:run -- --mode bulk --kind smoke --browsers chrome \\
    --n 10 --scenarios first-render --strategies canvas,pretext \\
    --repeats 1 --allow-truncation --campaign smoke-bulk-<id>

Stream smoke (3 browsers, N=20, all stream strategies):
  pnpm bench:run -- --mode stream --kind smoke --browsers chrome,firefox,safari \\
    --n 20 --strategies dom,canvas,pretext --chunk-mode bpe-like \\
    --repeats 1 --allow-truncation --campaign smoke-stream-<id>

Bulk-sweep smoke (small N, few outer trials):
  pnpm bench:run -- --mode bulk-sweep --kind smoke --browsers chrome \\
    --n 100 --strategies canvas,pretext --cache cold --repeats 1 \\
    --allow-truncation --campaign smoke-bulk-sweep-<id> --seed 20261213

Cache mode (bulk and bulk-sweep):
  --cache cold|warm           AXV-629; default cold when omitted.
                              warm runs an untimed pre-warm before timed prepare
                              (required for single-N fresh-page mini-study runs).
  --cache-state cold|warm     Same as --cache (legacy name)

Stream chunking:
  --chunk-mode bpe-like|fixed   Default bpe-like. Fixed is the equal-slice control.
  --fixed-chunk-size <n>        Fixed-mode slice length (characters); ignored for bpe-like.`);
    process.exit(0);
  }

  const kind = values.kind as RunKind;
  if (!RUN_KINDS.includes(kind)) {
    console.error(`invalid --kind ${values.kind}`);
    process.exit(2);
  }

  const campaignId = values.campaign ?? `bench-${Date.now()}`;
  if (!CAMPAIGN_ID_RE.test(campaignId)) {
    console.error(`invalid --campaign ${campaignId}; must match ${CAMPAIGN_ID_RE}`);
    process.exit(2);
  }

  let mode: ReturnType<typeof parseBenchMode>;
  try {
    mode = parseBenchMode(values.mode);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  const browsers = parseBrowsers(values.browsers);
  const repeats = Number(values.repeats);
  const seed = values.seed !== undefined ? Number(values.seed) : Date.now();
  const cooldownMs = Number(values["cooldown-ms"]);
  const betweenRunsMs = Number(values["between-runs-ms"]);
  const batchSize = values["batch-size"] !== undefined ? Number(values["batch-size"]) : undefined;
  const headless = Boolean(values.headless);
  const experiment = values.experiment!;
  const root = process.cwd();
  let sampleCostMsByKey: Record<string, number> = {};
  try {
    sampleCostMsByKey = Object.fromEntries(parseSampleCostMs(values["sample-cost-ms"]));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const allowTruncation =
    Boolean(values["allow-truncation"]) || kind === "smoke" || kind === "exploratory";
  const hasExplicitSampleCosts = Object.keys(sampleCostMsByKey).length > 0;

  // Mode-specific defaults. Exp 01 keeps historical CLI defaults. Bulk/stream/sweep
  // omit maxDurationMs unless the caller sets them so in-page planners decide.
  const warmupDefault =
    mode === "bulk" || mode === "bulk-sweep" ? 5 : mode === "stream" ? 0 : 500;
  const warmup = Number(values.warmup ?? String(warmupDefault));
  const iterationsExplicit = flagPresent(flags, "iterations");
  const maxDurationExplicit = flagPresent(flags, "max-duration-ms");
  const iterations = Number(
    values.iterations ??
      (mode === "bulk" || mode === "stream" || mode === "bulk-sweep" ? "0" : "1000"),
  );
  const maxDurationMs = Number(
    values["max-duration-ms"] ??
      (mode === "bulk" || mode === "stream" || mode === "bulk-sweep" ? "0" : "60000"),
  );
  const bulkIterations = mode === "bulk" && iterationsExplicit ? iterations : undefined;
  const bulkMaxDurationMs = mode === "bulk" && maxDurationExplicit ? maxDurationMs : undefined;
  const streamMaxDurationMs = mode === "stream" && maxDurationExplicit ? maxDurationMs : undefined;

  let lengths: number[] = [];
  let paragraphCounts: number[] = [];
  let tokenCounts: number[] = [];
  let bulkScenarios = parseBulkScenarios(undefined);
  let bulkStrategies = parseBulkStrategies(undefined);
  let streamStrategies: StreamStrategyName[] = parseStreamStrategies(undefined);
  let bulkSweepStrategies: BulkSweepStrategyName[] = parseBulkSweepStrategies(undefined);
  let bulkSweepTrials = defaultBulkSweepTrials(kind);
  let streamChunkMode: StreamChunkMode = "bpe-like";
  let streamFixedChunkSize: number | undefined;
  let identical = false;
  let cacheState = resolveBulkCacheStateFlag({});

  try {
    if (mode === "bulk") {
      paragraphCounts = parseNumberList(
        values.n ?? values["paragraph-counts"],
        [10, 100],
      );
      bulkScenarios = parseBulkScenarios(values.scenarios);
      bulkStrategies = parseBulkStrategies(values.strategies);
      identical = Boolean(values.identical);
      cacheState = resolveBulkCacheStateFlag({
        cache: values.cache,
        cacheState: values["cache-state"],
      });
    } else if (mode === "bulk-sweep") {
      paragraphCounts = parseNumberList(
        values.n ?? values["paragraph-counts"],
        defaultBulkSweepParagraphCounts(kind),
      );
      bulkSweepStrategies = parseBulkSweepStrategies(values.strategies);
      identical = Boolean(values.identical);
      cacheState = resolveBulkCacheStateFlag({
        cache: values.cache,
        cacheState: values["cache-state"],
      });
      bulkSweepTrials = iterationsExplicit
        ? iterations
        : defaultBulkSweepTrials(kind);
      if (!Number.isFinite(bulkSweepTrials) || bulkSweepTrials < 1) {
        throw new Error(`bulk-sweep trials must be >= 1, got ${bulkSweepTrials}`);
      }
    } else if (mode === "stream") {
      tokenCounts = parseNumberList(
        values.n,
        defaultStreamTokenCounts(kind),
      );
      streamStrategies = parseStreamStrategies(values.strategies);
      streamChunkMode = parseStreamChunkMode(values["chunk-mode"]);
      if (values["fixed-chunk-size"] !== undefined) {
        const n = Number(values["fixed-chunk-size"]);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`invalid --fixed-chunk-size ${values["fixed-chunk-size"]}`);
        }
        streamFixedChunkSize = n;
      }
    } else {
      lengths = parseNumberList(values.lengths, [10, 100, 1000, 5000]);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  console.log(
    mode === "bulk"
      ? `mode=${mode} seed=${seed} campaign=${campaignId} kind=${kind} headless=${headless} allowTruncation=${allowTruncation} cache=${cacheState} n=${paragraphCounts.join(",")}`
      : mode === "bulk-sweep"
        ? `mode=${mode} seed=${seed} campaign=${campaignId} kind=${kind} headless=${headless} allowTruncation=${allowTruncation} cache=${cacheState} n=${paragraphCounts.join(",")} trials=${bulkSweepTrials} strategies=${bulkSweepStrategies.join(",")}`
        : mode === "stream"
          ? `mode=${mode} seed=${seed} campaign=${campaignId} kind=${kind} headless=${headless} allowTruncation=${allowTruncation} n=${tokenCounts.join(",")} chunkMode=${streamChunkMode} strategies=${streamStrategies.join(",")}`
          : `mode=${mode} seed=${seed} campaign=${campaignId} kind=${kind} headless=${headless} allowTruncation=${allowTruncation}`,
  );

  // Static budget preflight when --sample-cost-ms covers planned cells.
  const planKeys =
    mode === "bulk"
      ? bulkPlanKeys(paragraphCounts, bulkScenarios, bulkStrategies)
      : mode === "bulk-sweep"
        ? bulkSweepPlanKeys(paragraphCounts, bulkSweepStrategies, cacheState)
        : mode === "stream"
          ? streamPlanKeys(tokenCounts, streamStrategies, streamChunkMode)
          : singlePlanKeys(lengths);
  const planWithCosts = planKeys
    .filter((key) => sampleCostMsByKey[key] !== undefined)
    .map((key) => ({ key, sampleMs: sampleCostMsByKey[key]! }));
  if (planWithCosts.length > 0 && mode === "single") {
    const assessments = assessPlanBudgets(planWithCosts, iterations, maxDurationMs);
    for (const a of assessments) {
      if (!a.warning) continue;
      console.warn(`warn: ${a.warning}`);
      if (!allowTruncation && a.requiresAllowTruncation) {
        console.error(
          `fail: ${a.warning}; pass --allow-truncation, raise --max-duration-ms, or fix --sample-cost-ms`,
        );
        process.exit(2);
      }
    }
  } else if (
    planWithCosts.length > 0 &&
    (mode === "bulk" || mode === "stream" || mode === "bulk-sweep")
  ) {
    // Planned n depends on pass/token cost; log covered keys only. In-page estimate still runs.
    console.log(
      `budget: explicit sample costs for ${planWithCosts.length}/${planKeys.length} ${mode} cells`,
    );
  } else {
    console.log(
      allowTruncation
        ? "budget: will estimate in-browser (full-batch warmup) and warn before timing"
        : "budget: will estimate in-browser before timing; abort the slot if any cell cannot fit or cannot be verified",
    );
  }

  const preflight = await runPreflight({
    kind,
    browsers,
    exec: realExec,
    root,
    allowNonMac: values["allow-non-mac"],
    machineLabel: values.machine,
    chromedriver: values.chromedriver,
    geckodriver: values.geckodriver,
  });
  for (const w of preflight.warnings) console.warn(`warn: ${w}`);
  if (!preflight.ok) {
    for (const f of preflight.failures) console.error(`fail: ${f}`);
    console.error("preflight refused");
    process.exit(2);
  }

  const buildMarker = preflight.build as BuildMarker;
  const machineLabel = preflight.machineLabel;

  const leftoverProbe = defaultLeftoverProbe(realExec);
  const cleanupBaseline = await snapshotCleanupBaseline(leftoverProbe);
  console.log(
    `cleanup baseline: ${Object.values(cleanupBaseline.pidsByLabel).flat().length} pids, ` +
      `${cleanupBaseline.profileDirs.length} profile dirs`,
  );

  // caffeinate tied to this process (macOS only). -dimsu -w <pid>: -d/-i/-m/-s last until
  // the watched pid exits; -u can turn an off display on but without -t uses a 5s
  // UserIsActive timeout (caffeinate(8)). HID idle reset from -u is not verified here.
  let caffeinate: ChildProcess | undefined;
  let caffeinateStopping = false;
  if (process.platform === "darwin") {
    caffeinate = spawn("caffeinate", ["-dimsu", "-w", String(process.pid)], { stdio: "ignore" });
    trackPid(caffeinate.pid);
    caffeinate.on("error", (err) => {
      console.warn(`warn: caffeinate failed to start (${err.message})`);
    });
    caffeinate.on("exit", (code, signal) => {
      if (caffeinateStopping) return;
      const detail = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      console.warn(
        `warn: caffeinate exited early (${detail}); display/system sleep assertions may be gone`,
      );
    });
  }

  let preview: PreviewHandle | undefined;
  let exitCode = 0;
  const handles: BrowserHandle[] = [];

  const shutdown = async () => {
    for (const h of handles) {
      try {
        await h.close();
      } catch {
        /* ignore */
      }
    }
    stopChild(preview?.child);
    caffeinateStopping = true;
    stopChild(caffeinate);
    await killTrackedProcesses();
  };

  const onSignal = () => {
    void shutdown().finally(() => process.exit(130));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("uncaughtException", (err) => {
    console.error(err);
    void shutdown().finally(() => process.exit(1));
  });

  try {
    preview = await startPreview(root);
    const pageUrl = benchPageUrl(BENCH_PREVIEW_ORIGIN, mode, experiment);
    await Promise.race([
      waitHttpOk(pageUrl, 30_000, () => preview!.alive()),
      preview.exited,
    ]);

    const markerCheck = await verifyServedBuildMarker({
      origin: BENCH_PREVIEW_ORIGIN,
      local: buildMarker,
    });
    if (!markerCheck.ok) {
      throw new Error(`preview build marker mismatch: ${markerCheck.reason}`);
    }
    console.log(`preview ok on ${BENCH_PREVIEW_ORIGIN} (gitSha ${buildMarker.gitSha.slice(0, 7)})`);
    console.log(`page ${pageUrl}`);

    const slots = planCampaign(browsers, repeats, seed);
    const manifest: Manifest = createManifest({
      campaignId,
      seed,
      kind,
      config:
        mode === "stream"
          ? streamCampaignConfig({
              tokenCounts,
              strategies: streamStrategies,
              chunkMode: streamChunkMode,
              fixedChunkSize: streamFixedChunkSize,
              warmup,
              maxDurationMs: streamMaxDurationMs ?? null,
              cooldownMs,
              betweenRunsMs,
              headless,
              browsers,
              repeats,
            })
          : mode === "bulk-sweep"
            ? bulkSweepCampaignConfig({
                paragraphCounts,
                strategies: bulkSweepStrategies,
                cacheState,
                trials: bulkSweepTrials,
                warmup,
                cooldownMs,
                betweenRunsMs,
                headless,
                browsers,
                repeats,
                seed,
              })
            : {
                mode,
                experiment: mode === "bulk" ? "02-bulk-harness" : experiment,
                browsers,
                repeats,
                ...(mode === "bulk"
                  ? {
                      paragraphCounts,
                      scenarios: bulkScenarios,
                      strategies: bulkStrategies,
                      identical,
                      cacheState,
                      iterations: bulkIterations ?? null,
                      maxDurationMs: bulkMaxDurationMs ?? null,
                    }
                  : {
                      lengths,
                      iterations,
                      maxDurationMs,
                      batchSize: batchSize ?? null,
                    }),
                warmup,
                cooldownMs,
                betweenRunsMs,
                headless,
              },
      slots,
    });
    const campaignPath = path.join(paths(root).local, "campaigns", `${campaignId}.json`);
    writeJson(campaignPath, manifest);

    const cellsEstimate =
      mode === "bulk"
        ? paragraphCounts.length * bulkScenarios.length * bulkStrategies.length
        : mode === "bulk-sweep"
          ? paragraphCounts.length * bulkSweepStrategies.length
          : mode === "stream"
            ? tokenCounts.length * streamStrategies.length
            : lengths.length * 3; // dom, canvas, pretext
    const deadlineMs = slotDeadlineMs({
      mode,
      cellCount: cellsEstimate,
      maxDurationMs:
        mode === "bulk"
          ? bulkMaxDurationMs
          : mode === "stream"
            ? streamMaxDurationMs
            : mode === "bulk-sweep"
              ? undefined
              : maxDurationMs,
    });

    const summaryRows: Array<{
      browser: string;
      runId: string;
      dom5000?: number;
      canvas5000?: number;
      bulkHighlight?: number;
      streamHighlight?: number;
      bulkSweepHighlight?: number;
      n: number;
      truncated: boolean;
      canaryDrift?: number;
      status: string;
    }> = [];

    const runSlots = async () => {
    for (let i = 0; i < manifest.slots.length; i++) {
      if (!preview!.alive()) {
        throw new Error("preview server exited (port busy?)");
      }
      const slot = manifest.slots[i]!;
      console.log(`\n--- slot ${i + 1}/${manifest.slots.length}: ${slot.browser} repeat ${slot.repeat} ---`);

      // Re-check idle gate; wait up to 10 minutes polling every 15 s
      const gateNames = [
        "node",
        "caffeinate",
        "chromedriver",
        "geckodriver",
        "safaridriver",
        BROWSER_PGREP_NAMES[slot.browser],
      ];
      let gateOk = false;
      let preLaunchGate: GateResult | undefined;
      let preLaunchHost: HostSnapshot | undefined;
      const gateDeadline = Date.now() + 10 * 60_000;
      while (Date.now() < gateDeadline) {
        const snap = process.platform === "darwin" ? await collectHostEnv(realExec) : preflight.host;
        const gate = evaluateIdleGate(snap, gateNames);
        preLaunchGate = gate;
        preLaunchHost = snap;
        if (gate.status === "passed" || kind === "smoke" || kind === "exploratory") {
          gateOk = true;
          break;
        }
        console.warn(`idle gate failed (${gate.failures.join("; ")}); waiting 15s...`);
        console.warn(`  other CPU processes: ${formatOtherCpuProcesses(gate)}`);
        await sleep(15_000);
      }
      if (!gateOk && (kind === "benchmark" || kind === "calibration")) {
        if (preLaunchGate) {
          const evidencePath = path.join(
            paths(root).local,
            "idle-gate-failed",
            `${campaignId}_${slot.browser}_r${slot.repeat}_prelaunch.json`,
          );
          writeJson(evidencePath, {
            phase: "pre-launch",
            campaignId,
            browser: slot.browser,
            repeat: slot.repeat,
            kind,
            idleGate: idleGateEvidence(preLaunchGate),
          });
          console.error(`idle gate evidence: ${evidencePath}`);
        }
        console.error("idle gate still failing after 10 minutes; aborting campaign");
        exitCode = 1;
        break;
      }
      if (!preLaunchGate || !preLaunchHost) {
        preLaunchHost = process.platform === "darwin" ? await collectHostEnv(realExec) : preflight.host;
        preLaunchGate = evaluateIdleGate(preLaunchHost, gateNames);
      }
      const slotPreLaunchGate = preLaunchGate;

      let handle: BrowserHandle | undefined;
      try {
        await withDeadline(
          (async () => {
            handle = await launchBrowser(slot.browser, {
              headless,
              chromedriver: values.chromedriver ?? preflight.drivers.chrome?.path,
              geckodriver: values.geckodriver ?? preflight.drivers.firefox?.path,
              windowSize: { width: 1280, height: 900 },
              connectionRetryTimeout: deadlineMs,
            });
            handles.push(handle);

            // Version check vs preflight
            const expected = preflight.browserVersions[slot.browser];
            if (expected) {
              const expectedMajor = expected.split(".")[0];
              const actualMajor = handle.version.split(".")[0];
              if (expectedMajor && actualMajor && expectedMajor !== actualMajor) {
                throw new Error(
                  `browser version major mismatch: preflight ${expected} vs session ${handle.version}`,
                );
              }
            }

            await handle.browser.url(pageUrl);
            await waitForBenchApi(handle.browser, 30_000);
            await handle.browser.setTimeout({ script: deadlineMs });

            // Stored idle gate: sample after the page is ready. If the host was quiet
            // before launch and this sample fails only on other CPU, settle briefly for
            // a later post-launch pass (Safari launch spike). Never store pre-launch.
            let beforeHost =
              process.platform === "darwin" ? await collectHostEnv(realExec) : preflight.host;
            const postLaunchSamples: GateResult[] = [evaluateIdleGate(beforeHost, gateNames)];
            if (
              slotPreLaunchGate.status === "passed" &&
              isOnlyOtherCpuFailure(postLaunchSamples[0]!)
            ) {
              const settleDeadline = Date.now() + 10_000;
              while (Date.now() < settleDeadline) {
                await sleep(2_000);
                beforeHost =
                  process.platform === "darwin" ? await collectHostEnv(realExec) : preflight.host;
                const settled = evaluateIdleGate(beforeHost, gateNames);
                postLaunchSamples.push(settled);
                if (settled.status === "passed" || !isOnlyOtherCpuFailure(settled)) break;
              }
            }
            const stored = chooseStoredIdleGate(postLaunchSamples);
            const beforeGate = stored.gate;
            if (stored.source === "settled" && beforeGate.status === "passed") {
              console.log("idle gate: post-launch sample settled after launch spike");
            }
            if (beforeGate.status === "failed") {
              console.warn(
                `stored idle gate failed (${beforeGate.failures.join("; ")}); ` +
                  `otherCpuMachinePct=${beforeGate.otherCpuMachinePct ?? "n/a"}`,
              );
            }
            const font = await probeFont(handle.browser);
            console.log(
              `font probe: resolved=${font.resolved} widths=${JSON.stringify(font.widths)} ` +
                `(${INTER_FONT_SOURCE}@${INTER_FONT_VERSION})`,
            );
            if (!font.resolved) {
              throw new Error(
                `font-unresolved: Inter did not resolve after document.fonts.load ` +
                  `(widths=${JSON.stringify(font.widths)})`,
              );
            }
            const beforeDev = (await handle.browser.execute(DEVTOOLS_PROBE_FN)) as DevtoolsProbe;

            let canaryCell = "canvas-5000";
            let startP50: number;
            let endP50: number;
            let page: Record<string, unknown>;
            const budgetWarnings: string[] = [];
            /** Bulk/stream canary p50 is already a batch wall; Exp 01 multiplies p50 × batchSize. */
            let canaryBatchWallMs: number | null = null;
            /** Safari bulk/stream: end canary ran after a fresh WebDriver session (AXV-767). */
            let endCanaryFreshSession = false;

            if (mode === "bulk" || mode === "stream" || mode === "bulk-sweep") {
              // Bulk, stream, and bulk-sweep reuse the same canary bookends
              // (AXV-764 / AXV-767 / AXV-801 / AXV-811 / AXV-813).
              // Bulk and bulk-sweep floor canary N at CANARY_MIN_PARAGRAPH_COUNT;
              // stream keeps a fixed bulk canary N so tokenCounts do not change
              // the machine bookend. Main work calls runBulk / runStream /
              // runBulkSweep on the matching /bench/* page.
              const canaryN =
                mode === "bulk" || mode === "bulk-sweep"
                  ? resolveBulkCanaryParagraphCount(paragraphCounts)
                  : STREAM_CANARY_PARAGRAPH_COUNT;
              const canaryOpts = buildBulkCanaryOpts({
                paragraphCount: canaryN,
                warmup: mode === "stream" ? Math.max(warmup, 5) : warmup,
                seed,
                label: `${campaignId}:canary-start`,
              });

              // Only CLI --sample-cost-ms overrides go to runBulk / runStream.
              const costsForRun = bulkSampleCostsForRun(
                hasExplicitSampleCosts ? sampleCostMsByKey : {},
              );
              const bulkMainOpts =
                mode === "bulk"
                  ? buildBulkMainOpts({
                      paragraphCounts,
                      scenarios: bulkScenarios,
                      strategies: bulkStrategies,
                      warmup,
                      iterations: bulkIterations,
                      maxDurationMs: bulkMaxDurationMs,
                      cooldownMs,
                      allowTruncation,
                      sampleCostMsByKey: costsForRun,
                      seed,
                      identical,
                      cacheState,
                      label: `${campaignId}:${slot.browser}:r${slot.repeat}`,
                    })
                  : null;
              const streamMainOpts =
                mode === "stream"
                  ? buildStreamMainOpts({
                      tokenCounts,
                      strategies: streamStrategies,
                      chunkMode: streamChunkMode,
                      fixedChunkSize: streamFixedChunkSize,
                      warmup,
                      maxDurationMs: streamMaxDurationMs,
                      cooldownMs,
                      allowTruncation,
                      sampleCostMsByKey: costsForRun,
                      seed,
                      label: `${campaignId}:${slot.browser}:r${slot.repeat}`,
                    })
                  : null;
              const bulkSweepMainOpts =
                mode === "bulk-sweep"
                  ? buildBulkSweepMainOpts({
                      paragraphCounts,
                      strategies: bulkSweepStrategies,
                      cacheState,
                      trials: bulkSweepTrials,
                      warmup,
                      cooldownMs,
                      seed,
                      identical,
                      label: `${campaignId}:${slot.browser}:r${slot.repeat}`,
                    })
                  : null;

              // AXV-764 / AXV-767: start canary, main, and end canary each get a
              // fresh page so drift measures the machine and estimate/timed cells
              // do not inherit canary page state. Safari also relaunches a
              // fresh WebDriver session before the end canary (AXV-767).
              let settledCanaryBatchSize = canaryOpts.canaryBatchSize;
              const safariRelaunchBeforeEnd =
                slot.browser === "safari"
                  ? async () => {
                      handle = await relaunchBrowserForEndCanary({
                        previous: handle!,
                        handles,
                        browserName: slot.browser,
                        headless,
                        chromedriver: values.chromedriver ?? preflight.drivers.chrome?.path,
                        geckodriver: values.geckodriver ?? preflight.drivers.firefox?.path,
                        deadlineMs,
                        pageUrl,
                      });
                      endCanaryFreshSession = true;
                    }
                  : undefined;
              const bookends = await runBulkCanaryBookends({
                openFresh: async () => {
                  const freshFont = await openFreshBenchPage(handle!.browser, pageUrl, {
                    waitForBenchApi,
                    probeFont,
                  });
                  if (!freshFont.resolved) {
                    throw new Error(
                      `font-unresolved after fresh canary page load ` +
                        `(widths=${JSON.stringify(freshFont.widths)})`,
                    );
                  }
                },
                ...(safariRelaunchBeforeEnd
                  ? { relaunchBeforeEnd: safariRelaunchBeforeEnd }
                  : {}),
                runStartCanary: async () => {
                  const canaryStart = await runBulkCanaryPage(handle!.browser, canaryOpts);
                  settledCanaryBatchSize = canaryStart.canaryBatchSize;
                  console.log(
                    `${mode} canary start: cell=${canaryStart.cell} p50=${canaryStart.p50.toFixed(3)}ms ` +
                      `batch=${canaryStart.canaryBatchSize} n=${canaryStart.nSamples}`,
                  );
                  return canaryStart;
                },
                runMain: async () => {
                  if (mode === "bulk" && bulkMainOpts) {
                    // Estimate before any timed samples so the Node run log warns first.
                    // Do not copy these sampleMs values into runBulk.
                    const bulkCellCount = bulkPlanKeys(
                      bulkMainOpts.paragraphCounts,
                      bulkMainOpts.scenarios,
                      bulkMainOpts.strategies,
                    ).length;
                    const estimateTimeoutMs = bulkEstimateStepTimeoutMs(bulkCellCount);
                    console.log(
                      `budget: estimating bulk cells before timing... ` +
                        `(step timeout ${Math.round(estimateTimeoutMs / 1000)}s)`,
                    );
                    const estimates = await withPageStepTimeout(
                      "estimateBulkBudgets",
                      estimateTimeoutMs,
                      () => estimateBulkPageBudgets(handle!.browser, bulkMainOpts),
                      async () => undefined,
                    );
                    for (const a of estimates) {
                      if (!a.warning) continue;
                      budgetWarnings.push(a.warning);
                      console.warn(`warn: ${a.warning}`);
                    }
                    // AXV-758 / AXV-764: cell-limit non-convergence is soft
                    // (didNotConverge + continue). Unknown cost / short-budget
                    // truncate still refuse like Exp 01 (AXV-757).
                    const hardBulkRefusals = estimates.filter(
                      (a) => a.requiresAllowTruncation && !isBulkNonConvergenceBudget(a),
                    );
                    if (!allowTruncation && hardBulkRefusals.length > 0) {
                      const detail = hardBulkRefusals
                        .map((a) => a.warning ?? a.key ?? "cell")
                        .join("; ");
                      throw new Error(`budget preflight refused before timing: ${detail}`);
                    }
                    const runTimeoutMs = bulkEstimateStepTimeoutMs(bulkCellCount);
                    return withPageStepTimeout(
                      "runBulk",
                      runTimeoutMs,
                      () => runBulkPage(handle!.browser, bulkMainOpts),
                      async () => undefined,
                    );
                  }

                  if (mode === "bulk-sweep" && bulkSweepMainOpts) {
                    const sweepCellCount = bulkSweepPlanKeys(
                      bulkSweepMainOpts.paragraphCounts,
                      bulkSweepMainOpts.strategies,
                      bulkSweepMainOpts.cacheState,
                    ).length;
                    const runTimeoutMs = bulkSweepRunStepTimeoutMs(sweepCellCount);
                    console.log(
                      `budget: bulk-sweep runBulkSweep (${sweepCellCount} cells, ` +
                        `${bulkSweepMainOpts.trials} trials, ` +
                        `step timeout ${Math.round(runTimeoutMs / 1000)}s)`,
                    );
                    return withPageStepTimeout(
                      "runBulkSweep",
                      runTimeoutMs,
                      () => runBulkSweepPage(handle!.browser, bulkSweepMainOpts),
                      async () => undefined,
                    );
                  }

                  // Stream: estimation lives inside runStreamSession per cell.
                  const streamCellCount = streamPlanKeys(
                    streamMainOpts!.tokenCounts,
                    streamMainOpts!.strategies,
                    streamMainOpts!.chunkMode,
                  ).length;
                  const runTimeoutMs = streamRunStepTimeoutMs(streamCellCount);
                  console.log(
                    `budget: stream runStream (${streamCellCount} cells, ` +
                      `step timeout ${Math.round(runTimeoutMs / 1000)}s)`,
                  );
                  return withPageStepTimeout(
                    "runStream",
                    runTimeoutMs,
                    () => runStreamPage(handle!.browser, streamMainOpts!),
                    async () => undefined,
                  );
                },
                runEndCanary: async () => {
                  const canaryEnd = await runBulkCanaryPage(handle!.browser, {
                    ...canaryOpts,
                    // Reuse the start canary batch exactly (AXV-765).
                    canaryBatchSize: settledCanaryBatchSize,
                    growBatchToFloor: false,
                    label: `${campaignId}:canary-end`,
                  });
                  console.log(
                    `${mode} canary end: cell=${canaryEnd.cell} p50=${canaryEnd.p50.toFixed(3)}ms ` +
                      `batch=${canaryEnd.canaryBatchSize}`,
                  );
                  return canaryEnd;
                },
              });

              canaryCell = bookends.start.cell;
              startP50 = bookends.start.p50;
              canaryBatchWallMs = bookends.start.p50;
              if (bookends.end.cell !== canaryCell) {
                throw new Error(
                  `${mode} canary cell mismatch: start ${canaryCell} vs end ${bookends.end.cell}`,
                );
              }
              endP50 = bookends.end.p50;
              page = bookends.page;
            } else {
              const canaryOpts: RunOptsPage = {
                strategies: ["canvas"],
                lengths: [5000],
                warmup: 200,
                iterations: 50,
                ...(batchSize !== undefined ? { batchSize } : {}),
                maxDurationMs,
                cooldownMs,
                allowTruncation: true,
                label: `${campaignId}:canary-start`,
              };
              const canaryStartPage = await runPage(handle.browser, canaryOpts);
              const start = cellP50(canaryStartPage as never, "canvas-5000");
              if (start === null) throw new Error("canary start missing canvas-5000 p50");
              startP50 = start;

              const mainOpts = buildSingleMainOpts({
                lengths,
                warmup,
                iterations,
                batchSize,
                maxDurationMs,
                cooldownMs,
                allowTruncation,
                sampleCostMsByKey: hasExplicitSampleCosts ? sampleCostMsByKey : undefined,
                label: `${campaignId}:${slot.browser}:r${slot.repeat}`,
              });

              // Estimate before any timed samples so the Node run log warns first.
              console.log("budget: estimating cells before timing...");
              const estimates = await estimatePageBudgets(handle.browser, mainOpts);
              for (const a of estimates) {
                if (!a.warning) continue;
                budgetWarnings.push(a.warning);
                console.warn(`warn: ${a.warning}`);
              }
              if (!allowTruncation && budgetRequiresAllowTruncation(estimates)) {
                throw new Error(
                  `budget preflight refused before timing: ${budgetWarnings.join("; ") || "one or more cells cannot fit or cannot be verified"}`,
                );
              }
              const costsForRun: Record<string, number> = { ...sampleCostMsByKey };
              for (const a of estimates) {
                if (
                  a.key &&
                  a.sampleMs !== null &&
                  a.sampleMs > 0 &&
                  costsForRun[a.key] === undefined
                ) {
                  costsForRun[a.key] = a.sampleMs;
                }
              }

              page = await runPage(handle.browser, {
                ...mainOpts,
                sampleCostMsByKey: costsForRun,
              });

              const canaryEndPage = await runPage(handle.browser, {
                ...canaryOpts,
                label: `${campaignId}:canary-end`,
              });
              const end = cellP50(canaryEndPage as never, "canvas-5000");
              if (end === null) throw new Error("canary end missing canvas-5000 p50");
              endP50 = end;
            }

            const afterDev = (await handle.browser.execute(DEVTOOLS_PROBE_FN)) as DevtoolsProbe;
            const afterHost =
              process.platform === "darwin" ? await collectHostEnv(realExec) : beforeHost;

            const timerPrecision =
              typeof (page as { env?: { timerPrecisionMs?: number } }).env?.timerPrecisionMs ===
              "number"
                ? (page as { env: { timerPrecisionMs: number } }).env.timerPrecisionMs
                : 1;
            const batch =
              typeof (page as { config?: { batchSize?: number } }).config?.batchSize === "number"
                ? (page as { config: { batchSize: number } }).config.batchSize
                : 1;
            // Bulk/stream canary p50 is already the batch wall; Exp 01 stores amortized p50.
            // AXV-765: runBulkCanary grows to the resolution floor (or fails).
            // Exp 01 still only warns when the canary wall is sub-resolution.
            const canaryBatchMs = canaryBatchWallMs ?? startP50 * batch;
            if (canaryBatchMs < 20 * timerPrecision) {
              const msg =
                `canary batch duration ${canaryBatchMs.toFixed(2)}ms < 20 * timerPrecision (${timerPrecision}ms)`;
              if (mode === "bulk" || mode === "stream" || mode === "bulk-sweep") {
                throw new Error(`${mode} ${msg}`);
              }
              console.warn(`warn: ${msg}`);
            }

            const browserPreexisted = false; // preflight refused if it did
            const devtools = evaluateDevtools(beforeDev, afterDev, browserPreexisted);

            const notesParts = [
              `mode=${mode}`,
              `windowSize=1280x900`,
              `devtoolsHeuristic=outer-inner delta; closed only when stable and no pre-existing browser`,
              `slot=${slot.browser}#${slot.repeat}`,
              `seed=${seed}`,
              `interFont=${INTER_FONT_SOURCE}@${INTER_FONT_VERSION}`,
              `allowTruncation=${allowTruncation}`,
              ...budgetWarnings.map((w) => `budget:${w}`),
            ];
            if (endCanaryFreshSession) {
              notesParts.push("endCanary=fresh-session");
            }

            if (beforeGate.status === "failed") {
              const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
              const evidencePath = path.join(
                paths(root).local,
                "idle-gate-failed",
                `${campaignId}_${slot.browser}_r${slot.repeat}_${stamp}.json`,
              );
              writeJson(evidencePath, {
                phase: "stored",
                campaignId,
                browser: slot.browser,
                repeat: slot.repeat,
                kind,
                source: stored.source,
                idleGate: idleGateEvidence(beforeGate),
              });
              console.error(`idle gate evidence: ${evidencePath}`);
              console.error(`  other CPU processes: ${formatOtherCpuProcesses(beforeGate)}`);
            }

            const record = buildRunRecord({
              page: page as never,
              canary: { cell: canaryCell, startP50, endP50 },
              host: {
                snapshot: beforeHost,
                machineLabel,
                browser: {
                  name: slot.browser === "chrome" ? "Chrome" : slot.browser === "firefox" ? "Firefox" : "Safari",
                  version: handle.version,
                  channel: "stock",
                  headless: handle.headless,
                  driver: handle.driver.name,
                  driverVersion: handle.driver.version,
                },
                devtools,
                idleGate: beforeGate,
                font: benchFontHostFields(font.resolved, font.widths),
                load: { before: loadSnapshot(beforeHost), after: loadSnapshot(afterHost) },
              },
              build: {
                ...buildMarker,
                pretextVersion: packageVersion("@chenglou/pretext", root),
                astroVersion: packageVersion("astro", root),
                nodeVersion: process.version,
                url: SITE_URL,
                prod: true,
              },
              kind,
              campaignId,
              notes: notesParts.join("; "),
            });

            const outFile = path.join(paths(root).local, `${record.runId}.json`);
            writeJson(outFile, record);
            const acceptance = evaluateAcceptance(record);
            console.log(
              acceptance.ok
                ? `PASS ${record.runId}`
                : `FAIL ${record.runId}: ${acceptance.reasons.join("; ")}`,
            );
            if (acceptance.warnings.length) {
              console.warn(`warnings: ${acceptance.warnings.join("; ")}`);
            }
            // AXV-527: log within-cell drift for every bulk strategy/cell in this run.
            if (mode === "bulk") {
              console.log(formatBulkDriftLog(record.page.cells));
            }

            slot.status = "done";
            slot.runId = record.runId;
            writeJson(campaignPath, manifest);

            const pageCells = record.page.cells;
            const n = pageCells.reduce((m, c) => Math.max(m, c.nSamples), 0);
            const truncated = pageCells.some((c) => c.truncated);
            summaryRows.push({
              browser: slot.browser,
              runId: record.runId,
              dom5000: cellP50(record.page, "dom-5000") ?? undefined,
              canvas5000: cellP50(record.page, "canvas-5000") ?? undefined,
              // Bulk/stream/sweep summary uses canary batch-wall p50 (not a page cell).
              bulkHighlight: mode === "bulk" ? startP50 : undefined,
              streamHighlight: mode === "stream" ? startP50 : undefined,
              bulkSweepHighlight: mode === "bulk-sweep" ? startP50 : undefined,
              n,
              truncated,
              canaryDrift: Number(canaryDriftPct(record.canary!).toFixed(2)),
              status: acceptance.ok ? "PASS" : "FAIL",
            });
          })(),
          deadlineMs + 180_000,
          async () => {
            if (handle) await handle.close();
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`slot failed: ${message}`);
        slot.status = "failed";
        slot.error = message;
        writeJson(campaignPath, manifest);
        exitCode = 1;
        if (handle) {
          try {
            await handle.close();
          } catch {
            /* ignore */
          }
        }
        // Version mismatch or mixed env: abort campaign
        if (/version major mismatch|mixed/i.test(message)) {
          console.error("aborting campaign due to environment mismatch");
          break;
        }
      } finally {
        if (handle) {
          try {
            await handle.close();
          } catch {
            /* ignore */
          }
          const idx = handles.indexOf(handle);
          if (idx >= 0) handles.splice(idx, 1);
        }
      }

      if (i < manifest.slots.length - 1) {
        console.log(`sleeping ${betweenRunsMs}ms between runs...`);
        await sleep(betweenRunsMs);
      }
    }
    };

    await Promise.race([runSlots(), preview.exited]);

    console.log("\n=== campaign summary ===");
    if (mode === "bulk") {
      console.log(
        "browser\trunId\tbulk_canary_p50\tn\ttruncated\tcanaryDrift%\tstatus",
      );
      for (const row of summaryRows) {
        console.log(
          [
            row.browser,
            row.runId,
            row.bulkHighlight?.toFixed(3) ?? "-",
            row.n,
            row.truncated,
            row.canaryDrift ?? "-",
            row.status,
          ].join("\t"),
        );
      }
    } else if (mode === "bulk-sweep") {
      console.log(
        "browser\trunId\tbulk_sweep_canary_p50\tn\ttruncated\tcanaryDrift%\tstatus",
      );
      for (const row of summaryRows) {
        console.log(
          [
            row.browser,
            row.runId,
            row.bulkSweepHighlight?.toFixed(3) ?? "-",
            row.n,
            row.truncated,
            row.canaryDrift ?? "-",
            row.status,
          ].join("\t"),
        );
      }
    } else if (mode === "stream") {
      console.log(
        "browser\trunId\tstream_canary_p50\tn\ttruncated\tcanaryDrift%\tstatus",
      );
      for (const row of summaryRows) {
        console.log(
          [
            row.browser,
            row.runId,
            row.streamHighlight?.toFixed(3) ?? "-",
            row.n,
            row.truncated,
            row.canaryDrift ?? "-",
            row.status,
          ].join("\t"),
        );
      }
    } else {
      console.log(
        "browser\trunId\tdom5000_p50\tcanvas5000_p50\tn\ttruncated\tcanaryDrift%\tstatus",
      );
      for (const row of summaryRows) {
        console.log(
          [
            row.browser,
            row.runId,
            row.dom5000?.toFixed(3) ?? "-",
            row.canvas5000?.toFixed(3) ?? "-",
            row.n,
            row.truncated,
            row.canaryDrift ?? "-",
            row.status,
          ].join("\t"),
        );
      }
    }

    // Baseline ignores processes that were already running; the probe itself only
    // matches runner markers (drivers, Safari --automation, pretext-bench-* profiles).
    const cleanup = await checkCampaignCleanup(leftoverProbe, {
      baseline: cleanupBaseline,
    });
    if (!cleanup.ok) {
      console.warn("warn: post-campaign leftovers detected:");
      for (const line of formatCleanupLeftovers(cleanup)) {
        console.warn(`warn: ${line}`);
      }
      exitCode = exitCode === 0 ? 1 : exitCode;
    } else {
      console.log(
        "cleanup: no leftover runner-spawned drivers, bench-profile browsers, or pretext-bench-ff-* dirs",
      );
    }

    console.log("Next: pnpm results:check <file>, then results:add.");
  } finally {
    await shutdown();
  }

  process.exit(exitCode);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
