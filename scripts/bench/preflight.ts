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
import type { BrowserName } from "./types";
import { realExec, type Exec } from "./exec";
import { collectHostEnv, parsePlistVersion, type HostSnapshot } from "./host-env";
import { evaluateIdleGate, type GateResult } from "./idle-gate";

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

export type PreflightOpts = {
  kind: RunKind;
  browsers: BrowserName[];
  exec: Exec;
  root: string;
  allowNonMac?: boolean;
  machineLabel?: string;
  chromedriver?: string;
  geckodriver?: string;
  /** Bench process names excluded from maxOtherCpuPct. */
  benchProcessNames?: string[];
  /** When true, require BENCH_INCLUDE_DRAFTS in the marker (default true). */
  requireDraftsFlag?: boolean;
};

const ALL_BROWSERS: BrowserName[] = ["chrome", "firefox", "safari"];

export async function runPreflight(opts: PreflightOpts): Promise<PreflightResult> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const drivers: Partial<Record<BrowserName, DriverInfo>> = {};
  const browserVersions: Partial<Record<BrowserName, string>> = {};
  const refuseHard = opts.kind === "benchmark" || opts.kind === "calibration";

  // 1. Platform
  if (process.platform !== "darwin") {
    if (opts.kind === "smoke" && opts.allowNonMac) {
      warnings.push(`platform is ${process.platform}, not darwin; continuing with --allow-non-mac`);
    } else {
      failures.push(
        `platform is ${process.platform}, not darwin (use --kind smoke --allow-non-mac only for dry checks)`,
      );
    }
  }

  // Collect host env when on macOS; on Linux with allow-non-mac use a stub snapshot.
  let host: HostSnapshot;
  if (process.platform === "darwin") {
    host = await collectHostEnv(opts.exec);
  } else {
    host = stubHostSnapshot();
  }

  const machineLabel =
    opts.machineLabel ??
    (host.model || host.cpu
      ? (await import("./host-env")).machineLabelFrom(host.model, host.cpu)
      : "unknown-machine");

  // 2. Clean git tree for benchmark/calibration
  const porcelain = await opts.exec("git", ["status", "--porcelain"], { timeoutMs: 10_000 });
  const gitDirty = porcelain.code === 0 && porcelain.stdout.trim().length > 0;
  if (gitDirty && refuseHard) {
    failures.push("git status --porcelain is not empty; kind=benchmark/calibration requires a clean tree");
  } else if (gitDirty) {
    warnings.push("git tree is dirty");
  }

  // 3. Build marker
  const markerPath = path.join(opts.root, "dist-bench", "bench-build.json");
  let build: BuildMarker | null = null;
  const head = await opts.exec("git", ["rev-parse", "HEAD"], { timeoutMs: 10_000 });
  const headSha = head.stdout.trim();
  if (!existsSync(markerPath)) {
    failures.push(`missing ${path.relative(opts.root, markerPath)}; run pnpm bench:build`);
  } else {
    try {
      build = JSON.parse(readFileSync(markerPath, "utf8")) as BuildMarker;
      if (build.gitSha !== headSha) {
        failures.push(
          `build marker gitSha ${build.gitSha.slice(0, 7)} != HEAD ${headSha.slice(0, 7)}; rebuild with pnpm bench:build`,
        );
      }
      if (build.gitDirty) {
        failures.push("build marker records gitDirty=true; rebuild on a clean tree");
      }
      const requireDrafts = opts.requireDraftsFlag !== false;
      if (requireDrafts && !(build.flags ?? []).includes("BENCH_INCLUDE_DRAFTS")) {
        failures.push("build marker flags must include BENCH_INCLUDE_DRAFTS");
      }
    } catch (error) {
      failures.push(`unreadable build marker: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 4. No running target browsers
  for (const browser of opts.browsers) {
    if (process.platform !== "darwin") continue;
    const procName = BROWSER_PGREP_NAMES[browser];
    const pg = await opts.exec("pgrep", ["-x", procName], { timeoutMs: 5_000 });
    if (pg.code === 0 && pg.stdout.trim() !== "") {
      failures.push(
        `${procName} is already running (pids ${pg.stdout.trim().replace(/\n/g, ",")}); quit it before a bench run`,
      );
    }
  }

  // 5. Browser versions from Info.plist
  for (const browser of opts.browsers) {
    if (process.platform !== "darwin") {
      warnings.push(`skipping ${browser} Info.plist version check on ${process.platform}`);
      continue;
    }
    const app = BROWSER_APP_PATHS[browser];
    const info = path.join(app, "Contents", "Info");
    if (!existsSync(app)) {
      failures.push(`${browser}: app not found at ${app}`);
      continue;
    }
    const ver = await opts.exec("defaults", ["read", info, "CFBundleShortVersionString"], {
      timeoutMs: 5_000,
    });
    if (ver.code !== 0) {
      failures.push(`${browser}: could not read CFBundleShortVersionString (${ver.stderr.trim()})`);
    } else {
      browserVersions[browser] = parsePlistVersion(ver.stdout);
    }
  }

  // 6. Drivers
  for (const browser of opts.browsers) {
    if (browser === "chrome") {
      const hint =
        "Install a chromedriver whose major matches stock Chrome into ~/.cache/pretext-lab/drivers/chromedriver or pass --chromedriver. Preflight never auto-downloads.";
      const candidate =
        opts.chromedriver ??
        path.join(os.homedir(), ".cache", "pretext-lab", "drivers", "chromedriver");
      const which = existsSync(candidate)
        ? candidate
        : (await opts.exec("which", ["chromedriver"], { timeoutMs: 5_000 })).stdout.trim();
      if (!which) {
        failures.push(`chromedriver not found. ${hint}`);
      } else {
        const ver = await opts.exec(which, ["--version"], { timeoutMs: 5_000 });
        const version = (ver.stdout || ver.stderr).trim();
        drivers.chrome = { version, path: which };
        const chromeVer = browserVersions.chrome;
        if (chromeVer && ver.code === 0) {
          const chromeMajor = chromeVer.split(".")[0];
          const driverMajor = version.match(/(\d+)\./)?.[1];
          if (chromeMajor && driverMajor && chromeMajor !== driverMajor) {
            failures.push(
              `chromedriver major ${driverMajor} != Chrome major ${chromeMajor}. ${hint}`,
            );
          }
        }
        if (ver.code !== 0) failures.push(`chromedriver --version failed. ${hint}`);
      }
    }
    if (browser === "firefox") {
      const hint =
        "Install geckodriver on PATH or pass --geckodriver. Preflight never auto-downloads.";
      const candidate = opts.geckodriver ?? "geckodriver";
      const which = opts.geckodriver
        ? opts.geckodriver
        : (await opts.exec("which", ["geckodriver"], { timeoutMs: 5_000 })).stdout.trim();
      if (!which && !opts.geckodriver) {
        failures.push(`geckodriver not found. ${hint}`);
      } else {
        const bin = which || candidate;
        const ver = await opts.exec(bin, ["--version"], { timeoutMs: 5_000 });
        if (ver.code !== 0) {
          failures.push(`geckodriver --version failed. ${hint}`);
        } else {
          drivers.firefox = { version: (ver.stdout || ver.stderr).trim(), path: bin };
        }
      }
    }
    if (browser === "safari") {
      const hint = "Enable with `safaridriver --enable` (once). Binary is /usr/bin/safaridriver.";
      const bin = "/usr/bin/safaridriver";
      if (process.platform !== "darwin") {
        warnings.push(`safaridriver skipped on ${process.platform}`);
      } else if (!existsSync(bin)) {
        failures.push(`safaridriver missing at ${bin}. ${hint}`);
      } else {
        const ver = await opts.exec(bin, ["--version"], { timeoutMs: 5_000 });
        if (ver.code !== 0) {
          failures.push(`safaridriver --version failed. ${hint}`);
        } else {
          drivers.safari = { version: (ver.stdout || ver.stderr).trim(), path: bin };
        }
      }
    }
  }

  // 7. Idle gate
  const benchNames = opts.benchProcessNames ?? [
    "node",
    "caffeinate",
    "chromedriver",
    "geckodriver",
    "safaridriver",
    ...opts.browsers.map((b) => BROWSER_PGREP_NAMES[b]),
    "Google Chrome Helper",
    "firefox",
    "Safari",
  ];
  const gate = evaluateIdleGate(host, benchNames);
  if (gate.status === "failed") {
    const msg = `idle gate failed: ${gate.failures.join("; ")}`;
    if (refuseHard) failures.push(msg);
    else warnings.push(msg);
  }

  // 8. DevTools: runner-launched sessions only; refuse benchmark when a target
  //    browser already exists (covered by step 4). Documented as a heuristic.
  if (refuseHard) {
    for (const f of failures) {
      if (/is already running/.test(f)) {
        // already recorded; implies we cannot confirm closed DevTools
        if (!failures.some((x) => /devtools/i.test(x))) {
          failures.push(
            "devtools cannot be confirmed closed while a target browser process already exists",
          );
        }
        break;
      }
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    warnings,
    host,
    gate,
    build,
    drivers,
    browserVersions,
    machineLabel,
  };
}

function stubHostSnapshot(): HostSnapshot {
  return {
    os: { name: "macOS", version: "0", build: "0" },
    cpu: "unknown",
    model: "unknown",
    cores: 1,
    memGB: 1,
    arch: process.arch,
    loadavg1: os.loadavg()[0] ?? 0,
    power: "unknown",
    thermal: { throttled: false, raw: "" },
    top: [],
    hidIdleSec: null,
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
