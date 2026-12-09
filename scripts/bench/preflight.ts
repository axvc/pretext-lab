#!/usr/bin/env node
/**
 * Preflight for Mac bench runs: platform, clean tree, build marker, no colliding
 * browser processes, stock browser versions, drivers, idle gate.
 *
 * CLI: `pnpm bench:preflight -- --kind benchmark --browsers chrome,firefox,safari`
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { RunKind } from "../../src/lib/results/schema";
import { RUN_KINDS } from "../../src/lib/results/schema";
import type { BuildMarker } from "./assemble";
import { BROWSER_APP_PATHS, BROWSER_PGREP_NAMES } from "./browser-paths";
import {
  cachedChromedriverPath,
  cachedGeckodriverPath,
  parseDriverMajorFromOutput,
  parseMajorVersion,
} from "./driver-cache";
import { realExec, type Exec } from "./exec";
import { collectHostEnv, machineLabelFrom, parsePlistVersion, type HostSnapshot } from "./host-env";
import { evaluateIdleGate, type GateResult } from "./idle-gate";
import {
  BENCH_PREVIEW_HOST,
  BENCH_PREVIEW_PORT,
  defaultPortInUse,
  type PortProbe,
} from "./preview";
import type { BrowserName } from "./types";

export type DriverInfo = { version: string; path: string };

export type PreflightResult = {
  ok: boolean;
  failures: string[];
  warnings: string[];
  host: HostSnapshot;
  gate: GateResult;
  build: BuildMarker | null;
  drivers: Partial<Record<BrowserName, DriverInfo>>;
  browserVersions: Partial<Record<BrowserName, string>>;
  machineLabel: string;
};

export type ExistsFn = (p: string) => boolean;
export type ReadFileFn = (p: string, encoding: "utf8") => string;

export type PreflightOpts = {
  kind: RunKind;
  browsers: BrowserName[];
  exec: Exec;
  root: string;
  allowNonMac?: boolean;
  machineLabel?: string;
  chromedriver?: string;
  geckodriver?: string;
  /** Bench process names excluded from the other-CPU machine-percent rule. */
  benchProcessNames?: string[];
  /** When true, require BENCH_INCLUDE_DRAFTS in the marker (default true). */
  requireDraftsFlag?: boolean;
  /** Injected for tests. Defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Injected for tests. Defaults to fs.existsSync. */
  exists?: ExistsFn;
  /** Injected for tests. Defaults to fs.readFileSync utf8. */
  readFile?: ReadFileFn;
  /** Injected for tests. Defaults to os.homedir(). */
  homedir?: () => string;
  /** Injected host snapshot (skips collectHostEnv when set). */
  hostSnapshot?: HostSnapshot;
  /**
   * Injected TCP probe: returns true when host:port is already accepting connections.
   * Defaults to a real connect attempt.
   */
  portInUse?: PortProbe;
  /** Preview port that must be free (default 4321). */
  previewPort?: number;
  previewHost?: string;
};

export type CheckOutcome<T = Record<string, never>> = {
  failures: string[];
  warnings: string[];
  data: T;
};

export type PreflightContext = {
  opts: Required<
    Pick<PreflightOpts, "kind" | "browsers" | "exec" | "root" | "platform" | "exists" | "readFile" | "homedir">
  > &
    PreflightOpts;
  refuseHard: boolean;
  host: HostSnapshot;
  machineLabel: string;
  build: BuildMarker | null;
  drivers: Partial<Record<BrowserName, DriverInfo>>;
  browserVersions: Partial<Record<BrowserName, string>>;
  gate: GateResult;
};

const ALL_BROWSERS: BrowserName[] = ["chrome", "firefox", "safari"];
const DRIVERS_HINT = "run pnpm bench:drivers";

export async function checkPlatform(ctx: PreflightContext): Promise<CheckOutcome> {
  const failures: string[] = [];
  const warnings: string[] = [];
  if (ctx.opts.platform !== "darwin") {
    if (ctx.opts.kind === "smoke" && ctx.opts.allowNonMac) {
      warnings.push(
        `platform is ${ctx.opts.platform}, not darwin; continuing with --allow-non-mac`,
      );
    } else {
      failures.push(
        `platform is ${ctx.opts.platform}, not darwin (use --kind smoke --allow-non-mac only for dry checks)`,
      );
    }
  }
  return { failures, warnings, data: {} };
}

export async function checkGitClean(ctx: PreflightContext): Promise<CheckOutcome> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const porcelain = await ctx.opts.exec("git", ["status", "--porcelain"], { timeoutMs: 10_000 });
  const gitDirty = porcelain.code === 0 && porcelain.stdout.trim().length > 0;
  if (gitDirty && ctx.refuseHard) {
    failures.push(
      "git status --porcelain is not empty; kind=benchmark/calibration requires a clean tree",
    );
  } else if (gitDirty) {
    warnings.push("git tree is dirty");
  }
  return { failures, warnings, data: {} };
}

export async function checkBuildMarker(
  ctx: PreflightContext,
): Promise<CheckOutcome<{ build: BuildMarker | null }>> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const markerPath = path.join(ctx.opts.root, "dist-bench", "bench-build.json");
  let build: BuildMarker | null = null;
  const head = await ctx.opts.exec("git", ["rev-parse", "HEAD"], { timeoutMs: 10_000 });
  const headSha = head.stdout.trim();

  if (!ctx.opts.exists(markerPath)) {
    failures.push(`missing ${path.relative(ctx.opts.root, markerPath)}; run pnpm bench:build`);
    return { failures, warnings, data: { build } };
  }

  try {
    build = JSON.parse(ctx.opts.readFile(markerPath, "utf8")) as BuildMarker;
    if (build.gitSha !== headSha) {
      failures.push(
        `build marker gitSha ${build.gitSha.slice(0, 7)} != HEAD ${headSha.slice(0, 7)}; rebuild with pnpm bench:build`,
      );
    }
    if (build.gitDirty) {
      failures.push("build marker records gitDirty=true; rebuild on a clean tree");
    }
    const requireDrafts = ctx.opts.requireDraftsFlag !== false;
    if (requireDrafts && !(build.flags ?? []).includes("BENCH_INCLUDE_DRAFTS")) {
      failures.push("build marker flags must include BENCH_INCLUDE_DRAFTS");
    }
  } catch (error) {
    failures.push(
      `unreadable build marker: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { failures, warnings, data: { build } };
}

export async function checkNoRunningBrowsers(ctx: PreflightContext): Promise<CheckOutcome> {
  const failures: string[] = [];
  const warnings: string[] = [];
  if (ctx.opts.platform !== "darwin") return { failures, warnings, data: {} };

  for (const browser of ctx.opts.browsers) {
    const procName = BROWSER_PGREP_NAMES[browser];
    const pg = await ctx.opts.exec("pgrep", ["-x", procName], { timeoutMs: 5_000 });
    if (pg.code === 0 && pg.stdout.trim() !== "") {
      failures.push(
        `${procName} is already running (pids ${pg.stdout.trim().replace(/\n/g, ",")}); quit it before a bench run`,
      );
    }
  }
  return { failures, warnings, data: {} };
}

export async function checkBrowserVersions(
  ctx: PreflightContext,
): Promise<CheckOutcome<{ browserVersions: Partial<Record<BrowserName, string>> }>> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const browserVersions: Partial<Record<BrowserName, string>> = {};

  for (const browser of ctx.opts.browsers) {
    if (ctx.opts.platform !== "darwin") {
      warnings.push(`skipping ${browser} Info.plist version check on ${ctx.opts.platform}`);
      continue;
    }
    const app = BROWSER_APP_PATHS[browser];
    const info = path.join(app, "Contents", "Info");
    if (!ctx.opts.exists(app)) {
      failures.push(`${browser}: app not found at ${app}`);
      continue;
    }
    const ver = await ctx.opts.exec("defaults", ["read", info, "CFBundleShortVersionString"], {
      timeoutMs: 5_000,
    });
    if (ver.code !== 0) {
      failures.push(`${browser}: could not read CFBundleShortVersionString (${ver.stderr.trim()})`);
    } else {
      browserVersions[browser] = parsePlistVersion(ver.stdout);
    }
  }
  return { failures, warnings, data: { browserVersions } };
}

async function resolveDriverBinary(
  ctx: PreflightContext,
  opts: { flag?: string; cachePath: string; name: string },
): Promise<string | null> {
  if (opts.flag) return opts.flag;
  if (ctx.opts.exists(opts.cachePath)) return opts.cachePath;
  const which = await ctx.opts.exec("which", [opts.name], { timeoutMs: 5_000 });
  const found = which.stdout.trim();
  return found || null;
}

export async function checkDrivers(
  ctx: PreflightContext,
): Promise<CheckOutcome<{ drivers: Partial<Record<BrowserName, DriverInfo>> }>> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const drivers: Partial<Record<BrowserName, DriverInfo>> = {};
  const home = ctx.opts.homedir();

  for (const browser of ctx.opts.browsers) {
    if (browser === "chrome") {
      const bin = await resolveDriverBinary(ctx, {
        flag: ctx.opts.chromedriver,
        cachePath: cachedChromedriverPath(home),
        name: "chromedriver",
      });
      if (!bin) {
        failures.push(`chromedriver not found. ${DRIVERS_HINT}`);
        continue;
      }
      const ver = await ctx.opts.exec(bin, ["--version"], { timeoutMs: 5_000 });
      if (ver.code !== 0) {
        failures.push(`chromedriver --version failed. ${DRIVERS_HINT}`);
        continue;
      }
      const version = (ver.stdout || ver.stderr).trim();
      drivers.chrome = { version, path: bin };
      const chromeVer = ctx.browserVersions.chrome;
      if (chromeVer) {
        const chromeMajor = parseMajorVersion(chromeVer);
        const driverMajor = parseDriverMajorFromOutput(version);
        if (chromeMajor && driverMajor && chromeMajor !== driverMajor) {
          failures.push(
            `chromedriver major ${driverMajor} != Chrome major ${chromeMajor}. ${DRIVERS_HINT}`,
          );
        }
      }
    }

    if (browser === "firefox") {
      const bin = await resolveDriverBinary(ctx, {
        flag: ctx.opts.geckodriver,
        cachePath: cachedGeckodriverPath(home),
        name: "geckodriver",
      });
      if (!bin) {
        failures.push(`geckodriver not found. ${DRIVERS_HINT}`);
        continue;
      }
      const ver = await ctx.opts.exec(bin, ["--version"], { timeoutMs: 5_000 });
      if (ver.code !== 0) {
        failures.push(`geckodriver --version failed. ${DRIVERS_HINT}`);
        continue;
      }
      drivers.firefox = { version: (ver.stdout || ver.stderr).trim(), path: bin };
    }

    if (browser === "safari") {
      const hint = "Enable with `safaridriver --enable` (once). Binary is /usr/bin/safaridriver.";
      const bin = "/usr/bin/safaridriver";
      if (ctx.opts.platform !== "darwin") {
        warnings.push(`safaridriver skipped on ${ctx.opts.platform}`);
        continue;
      }
      if (!ctx.opts.exists(bin)) {
        failures.push(`safaridriver missing at ${bin}. ${hint}`);
        continue;
      }
      const ver = await ctx.opts.exec(bin, ["--version"], { timeoutMs: 5_000 });
      if (ver.code !== 0) {
        failures.push(`safaridriver --version failed. ${hint}`);
        continue;
      }
      drivers.safari = { version: (ver.stdout || ver.stderr).trim(), path: bin };
    }
  }

  return { failures, warnings, data: { drivers } };
}

export async function checkIdleGate(
  ctx: PreflightContext,
): Promise<CheckOutcome<{ gate: GateResult }>> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const benchNames = ctx.opts.benchProcessNames ?? [
    "node",
    "caffeinate",
    "chromedriver",
    "geckodriver",
    "safaridriver",
    ...ctx.opts.browsers.map((b) => BROWSER_PGREP_NAMES[b]),
    "Google Chrome Helper",
    "firefox",
    "Safari",
  ];
  const gate = evaluateIdleGate(ctx.host, benchNames);
  if (gate.status === "failed") {
    const msg = `idle gate failed: ${gate.failures.join("; ")}`;
    if (ctx.refuseHard) failures.push(msg);
    else warnings.push(msg);
  }
  return { failures, warnings, data: { gate } };
}

export async function checkPreviewPortFree(ctx: PreflightContext): Promise<CheckOutcome> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const host = ctx.opts.previewHost ?? BENCH_PREVIEW_HOST;
  const port = ctx.opts.previewPort ?? BENCH_PREVIEW_PORT;
  const probe = ctx.opts.portInUse ?? defaultPortInUse;
  const inUse = await probe(host, port);
  if (inUse) {
    failures.push(
      `preview port ${host}:${port} is already in use; stop the other process (e.g. \`astro preview stop\`) before bench:run`,
    );
  }
  return { failures, warnings, data: {} };
}

type CheckFn = (ctx: PreflightContext) => Promise<CheckOutcome<Record<string, unknown>>>;

const CHECKS: Array<{ name: string; run: CheckFn }> = [
  { name: "platform", run: checkPlatform },
  { name: "git", run: checkGitClean },
  { name: "build-marker", run: checkBuildMarker as CheckFn },
  { name: "preview-port", run: checkPreviewPortFree },
  { name: "no-running-browsers", run: checkNoRunningBrowsers },
  { name: "browser-versions", run: checkBrowserVersions as CheckFn },
  { name: "drivers", run: checkDrivers as CheckFn },
  { name: "idle-gate", run: checkIdleGate as CheckFn },
];

function stubHostSnapshot(platform: NodeJS.Platform): HostSnapshot {
  return {
    os: { name: "macOS", version: "0", build: "0" },
    cpu: "unknown",
    model: "unknown",
    cores: 1,
    memGB: 1,
    arch: process.arch,
    loadavg1: platform === "darwin" ? 0 : (os.loadavg()[0] ?? 0),
    power: "unknown",
    thermal: { throttled: false, raw: "" },
    top: [],
    hidIdleSec: null,
  };
}

export async function runPreflight(opts: PreflightOpts): Promise<PreflightResult> {
  const platform = opts.platform ?? process.platform;
  const exists = opts.exists ?? existsSync;
  const readFile: ReadFileFn =
    opts.readFile ?? ((p, enc) => readFileSync(p, enc));
  const homedir = opts.homedir ?? (() => os.homedir());
  const refuseHard = opts.kind === "benchmark" || opts.kind === "calibration";

  const host =
    opts.hostSnapshot ??
    (platform === "darwin" ? await collectHostEnv(opts.exec) : stubHostSnapshot(platform));

  const machineLabel =
    opts.machineLabel ??
    (host.model || host.cpu ? machineLabelFrom(host.model, host.cpu) : "unknown-machine");

  const ctx: PreflightContext = {
    opts: {
      ...opts,
      platform,
      exists,
      readFile,
      homedir,
    },
    refuseHard,
    host,
    machineLabel,
    build: null,
    drivers: {},
    browserVersions: {},
    gate: {
      status: "passed",
      rules: [],
      failures: [],
      otherCpuMachinePct: null,
      otherCpuProcesses: [],
    },
  };

  const failures: string[] = [];
  const warnings: string[] = [];

  for (const check of CHECKS) {
    const outcome = await check.run(ctx);
    failures.push(...outcome.failures);
    warnings.push(...outcome.warnings);
    if ("build" in outcome.data) ctx.build = outcome.data.build as BuildMarker | null;
    if ("browserVersions" in outcome.data) {
      ctx.browserVersions = outcome.data.browserVersions as Partial<Record<BrowserName, string>>;
    }
    if ("drivers" in outcome.data) {
      ctx.drivers = outcome.data.drivers as Partial<Record<BrowserName, DriverInfo>>;
    }
    if ("gate" in outcome.data) ctx.gate = outcome.data.gate as GateResult;
  }

  return {
    ok: failures.length === 0,
    failures,
    warnings,
    host: ctx.host,
    gate: ctx.gate,
    build: ctx.build,
    drivers: ctx.drivers,
    browserVersions: ctx.browserVersions,
    machineLabel: ctx.machineLabel,
  };
}

function parseBrowsers(raw: string | undefined): BrowserName[] {
  if (!raw) return [...ALL_BROWSERS];
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!ALL_BROWSERS.includes(p as BrowserName)) {
      throw new Error(`unknown browser ${p}; expected chrome, firefox, safari`);
    }
  }
  return parts as BrowserName[];
}

/** pnpm passes a literal `--` before script flags; strip it so parseArgs sees options. */
function argvFlags(): string[] {
  const args = process.argv.slice(2);
  return args[0] === "--" ? args.slice(1) : args;
}

async function cli(): Promise<void> {
  const { values } = parseArgs({
    args: argvFlags(),
    options: {
      kind: { type: "string", default: "benchmark" },
      browsers: { type: "string" },
      "allow-non-mac": { type: "boolean", default: false },
      machine: { type: "string" },
      chromedriver: { type: "string" },
      geckodriver: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    console.log(
      "Usage: pnpm bench:preflight -- --kind benchmark|smoke|calibration|exploratory --browsers chrome,firefox,safari [--allow-non-mac]",
    );
    process.exit(0);
  }

  const kind = values.kind as RunKind;
  if (!RUN_KINDS.includes(kind)) {
    console.error(`invalid --kind ${values.kind}`);
    process.exit(2);
  }

  const result = await runPreflight({
    kind,
    browsers: parseBrowsers(values.browsers),
    exec: realExec,
    root: process.cwd(),
    allowNonMac: values["allow-non-mac"],
    machineLabel: values.machine,
    chromedriver: values.chromedriver,
    geckodriver: values.geckodriver,
  });

  for (const w of result.warnings) console.warn(`warn: ${w}`);
  for (const f of result.failures) console.error(`fail: ${f}`);
  if (result.ok) {
    console.log(
      `preflight ok (kind=${kind}, machine=${result.machineLabel}, gate=${result.gate.status})`,
    );
    process.exit(0);
  }
  console.error(`preflight refused (${result.failures.length} failure(s))`);
  process.exit(1);
}

const isMain = process.argv[1]?.endsWith("preflight.ts") || process.argv[1]?.endsWith("preflight.js");
if (isMain) {
  cli().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
