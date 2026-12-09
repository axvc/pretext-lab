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
import { CAMPAIGN_ID_RE, RUN_KINDS, type RunKind } from "../../src/lib/results/schema";
import { evaluateAcceptance } from "../../src/lib/results/accept";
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
  type DevtoolsProbe,
} from "./browsers";
import { createManifest, planCampaign, type Manifest } from "./campaign";
import { sleep, withDeadline } from "./deadline";
import { realExec } from "./exec";
import { collectHostEnv, type HostSnapshot } from "./host-env";
import {
  chooseStoredIdleGate,
  evaluateIdleGate,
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
import type { BrowserName } from "./types";

const require = createRequire(import.meta.url);
const SITE_URL = `${BENCH_PREVIEW_ORIGIN}/`;

type RunOptsPage = {
  lengths: number[];
  strategies?: string[];
  warmup: number;
  iterations: number;
  batchSize?: number;
  maxDurationMs: number;
  cooldownMs: number;
  label?: string;
  allowTruncation?: boolean;
  sampleCostMsByKey?: Record<string, number>;
};

const DEFAULT_STRATEGIES = ["dom", "canvas", "pretext"] as const;

const ALL_BROWSERS: BrowserName[] = ["chrome", "firefox", "safari"];

function parseBrowsers(raw: string | undefined): BrowserName[] {
  if (!raw) return [...ALL_BROWSERS];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!ALL_BROWSERS.includes(p as BrowserName)) {
      throw new Error(`unknown browser ${p}`);
    }
  }
  return parts as BrowserName[];
}

function parseNumberList(raw: string | undefined, fallback: number[]): number[] {
  if (!raw) return fallback;
  return raw.split(",").map((s) => {
    const n = Number(s.trim());
    if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid number list entry: ${s}`);
    return n;
  });
}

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

/** pnpm passes a literal `--` before script flags; strip it so parseArgs sees options. */
function argvFlags(): string[] {
  const args = process.argv.slice(2);
  return args[0] === "--" ? args.slice(1) : args;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: argvFlags(),
    options: {
      experiment: { type: "string", default: "01-single-measurement" },
      browsers: { type: "string" },
      repeats: { type: "string", default: "5" },
      lengths: { type: "string", default: "10,100,1000,5000" },
      warmup: { type: "string", default: "500" },
      iterations: { type: "string", default: "1000" },
      "max-duration-ms": { type: "string", default: "60000" },
      "cooldown-ms": { type: "string", default: "500" },
      "between-runs-ms": { type: "string", default: "30000" },
      "batch-size": { type: "string" },
      "sample-cost-ms": { type: "string" },
      "allow-truncation": { type: "boolean", default: false },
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
    console.log(`Usage: pnpm bench:run -- --experiment 01-single-measurement --browsers safari,chrome,firefox --campaign <id> ...

Duration budget:
  --max-duration-ms <n>     Per-cell timed-loop budget (default 60000)
  --sample-cost-ms k=ms,... Explicit per-sample costs for planning
                            (e.g. dom-5000=270,canvas-5000=40). Without this,
                            the runner estimates in-browser (full-batch warmup)
                            and logs warnings BEFORE any timed samples.
  --allow-truncation        Proceed when requested n cannot fit, or when the
                            sample cost cannot be verified (coarse timer / no
                            warmup). Required for kind=benchmark/calibration;
                            smoke/exploratory allow truncation by default.
                            Benchmark/calibration abort the slot before timing
                            if any planned cell would truncate or is unverified.

Short Mac mini smoke (expect DOM-5000 truncation at a 5 s cell budget):
  pnpm bench:run -- --kind smoke --browsers chrome,firefox,safari \\
    --repeats 1 --lengths 1000,5000 --warmup 50 --iterations 50 \\
    --max-duration-ms 5000 --allow-truncation --campaign smoke-<id>`);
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

  const browsers = parseBrowsers(values.browsers);
  const repeats = Number(values.repeats);
  const seed = values.seed !== undefined ? Number(values.seed) : Date.now();
  const lengths = parseNumberList(values.lengths, [10, 100, 1000, 5000]);
  const warmup = Number(values.warmup);
  const iterations = Number(values.iterations);
  const maxDurationMs = Number(values["max-duration-ms"]);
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

  console.log(
    `seed=${seed} campaign=${campaignId} kind=${kind} headless=${headless} allowTruncation=${allowTruncation}`,
  );

  // Static budget preflight when --sample-cost-ms covers planned cells.
  const planKeys = lengths.flatMap((len) =>
    DEFAULT_STRATEGIES.map((strategy) => `${strategy}-${len}`),
  );
  const planWithCosts = planKeys
    .filter((key) => sampleCostMsByKey[key] !== undefined)
    .map((key) => ({ key, sampleMs: sampleCostMsByKey[key]! }));
  if (planWithCosts.length > 0) {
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

  // caffeinate tied to this process (macOS only)
  let caffeinate: ChildProcess | undefined;
  if (process.platform === "darwin") {
    caffeinate = spawn("caffeinate", ["-dimsu", "-w", String(process.pid)], { stdio: "ignore" });
    trackPid(caffeinate.pid);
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
    const experimentUrl = `${BENCH_PREVIEW_ORIGIN}/experiments/${experiment}`;
    await Promise.race([
      waitHttpOk(experimentUrl, 30_000, () => preview!.alive()),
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

    const slots = planCampaign(browsers, repeats, seed);
    const manifest: Manifest = createManifest({
      campaignId,
      seed,
      kind,
      config: {
        experiment,
        browsers,
        repeats,
        lengths,
        warmup,
        iterations,
        maxDurationMs,
        cooldownMs,
        betweenRunsMs,
        batchSize: batchSize ?? null,
        headless,
      },
      slots,
    });
    const campaignPath = path.join(paths(root).local, "campaigns", `${campaignId}.json`);
    writeJson(campaignPath, manifest);

    const cellsEstimate = lengths.length * 3; // dom, canvas, pretext
    const deadlineMs = cellsEstimate * (maxDurationMs + 15_000) + 120_000;

    const summaryRows: Array<{
      browser: string;
      runId: string;
      dom5000?: number;
      canvas5000?: number;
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
      const slotPreLaunchHost = preLaunchHost;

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

            await handle.browser.url(experimentUrl);
            await waitForBenchApi(handle.browser, 30_000);
            await handle.browser.setTimeout({ script: deadlineMs });

            // Stored idle gate: sample after the page is ready. If the host was quiet
            // before launch and this sample fails only on other CPU, settle briefly
            // then keep the pre-launch pass (Safari launch spike).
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
            const stored = chooseStoredIdleGate(slotPreLaunchGate, postLaunchSamples);
            const beforeGate = stored.gate;
            if (stored.source === "pre-launch") {
              beforeHost = slotPreLaunchHost;
              console.warn(
                "idle gate: post-launch other-CPU spike after a quiet pre-launch; " +
                  "storing the pre-launch pass",
              );
            } else if (stored.source === "settled") {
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
            const startP50 = cellP50(canaryStartPage as never, "canvas-5000");
            if (startP50 === null) throw new Error("canary start missing canvas-5000 p50");

            const mainOpts: RunOptsPage = {
              lengths,
              warmup,
              iterations,
              ...(batchSize !== undefined ? { batchSize } : {}),
              maxDurationMs,
              cooldownMs,
              allowTruncation,
              ...(hasExplicitSampleCosts ? { sampleCostMsByKey } : {}),
              label: `${campaignId}:${slot.browser}:r${slot.repeat}`,
            };

            // Estimate before any timed samples so the Node run log warns first.
            console.log("budget: estimating cells before timing...");
            const estimates = await estimatePageBudgets(handle.browser, mainOpts);
            const budgetWarnings: string[] = [];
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
              if (a.key && a.sampleMs !== null && a.sampleMs > 0 && costsForRun[a.key] === undefined) {
                costsForRun[a.key] = a.sampleMs;
              }
            }

            const page = await runPage(handle.browser, {
              ...mainOpts,
              sampleCostMsByKey: costsForRun,
            });

            const canaryEndPage = await runPage(handle.browser, {
              ...canaryOpts,
              label: `${campaignId}:canary-end`,
            });
            const endP50 = cellP50(canaryEndPage as never, "canvas-5000");
            if (endP50 === null) throw new Error("canary end missing canvas-5000 p50");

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
            const canaryBatchMs = startP50 * batch;
            if (canaryBatchMs < 20 * timerPrecision) {
              console.warn(
                `warn: canary batch duration ${canaryBatchMs.toFixed(2)}ms < 20 * timerPrecision (${timerPrecision}ms)`,
              );
            }

            const browserPreexisted = false; // preflight refused if it did
            const devtools = evaluateDevtools(beforeDev, afterDev, browserPreexisted);

            const notesParts = [
              `windowSize=1280x900`,
              `devtoolsHeuristic=outer-inner delta; closed only when stable and no pre-existing browser`,
              `slot=${slot.browser}#${slot.repeat}`,
              `seed=${seed}`,
              `interFont=${INTER_FONT_SOURCE}@${INTER_FONT_VERSION}`,
              `allowTruncation=${allowTruncation}`,
              ...budgetWarnings.map((w) => `budget:${w}`),
            ];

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
            }

            const record = buildRunRecord({
              page: page as never,
              canary: { cell: "canvas-5000", startP50, endP50 },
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
