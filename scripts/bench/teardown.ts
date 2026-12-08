/**
 * Pure / injectable teardown helpers for Firefox profile kills, Safari quit,
 * and post-campaign leftover detection. Kept free of webdriverio imports.
 */
import { readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Exec, ExecResult } from "./exec";
import { sleep } from "./deadline";

export const FIREFOX_PROFILE_PREFIX = "pretext-bench-ff-";
export const CHROME_PROFILE_PREFIX = "pretext-bench-chrome-";

/** pgrep args that keep `-profile …` from being parsed as options on macOS. */
export function firefoxPgrepArgs(profileDir: string): string[] {
  return ["-f", "--", `-profile ${profileDir}`];
}

/** Match any Firefox still holding a runner-created profile. */
export function firefoxBenchProfilePgrepArgs(tmpdir = os.tmpdir()): string[] {
  const prefix = path.join(tmpdir, FIREFOX_PROFILE_PREFIX);
  return ["-f", "--", `-profile ${prefix}`];
}

/** Match Chrome sessions launched with a runner user-data-dir. */
export function chromeBenchProfilePgrepArgs(tmpdir = os.tmpdir()): string[] {
  const prefix = path.join(tmpdir, CHROME_PROFILE_PREFIX);
  return ["-f", "--", `--user-data-dir=${prefix}`];
}

export function safariAutomationPgrepArgs(): string[] {
  return ["-f", "--", "--automation"];
}

export type PgrepFindResult = {
  pids: number[];
  /** Non-1 failures (e.g. illegal option) — callers should warn. */
  warning?: string;
};

/**
 * Interpret a pgrep result. Exit 0 → pids; exit 1 → no match; anything else → warning.
 */
export function parsePgrepResult(result: ExecResult): PgrepFindResult {
  if (result.code === 0) {
    const pids = result.stdout
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    return { pids };
  }
  if (result.code === 1) {
    return { pids: [] };
  }
  const detail = (result.stderr || result.stdout || `exit ${result.code}`).trim();
  return { pids: [], warning: `pgrep failed (code ${result.code}): ${detail}` };
}

export async function findPidsWithPgrep(
  exec: Exec,
  args: string[],
): Promise<PgrepFindResult> {
  const result = await exec("pgrep", args, { timeoutMs: 5_000 });
  return parsePgrepResult(result);
}

export type KillSignals = {
  signal: (pid: number, sig: NodeJS.Signals | 0) => void;
};

const defaultSignals: KillSignals = {
  signal: (pid, sig) => {
    process.kill(pid, sig);
  },
};

/** SIGTERM, wait up to timeoutMs, then SIGKILL any survivors. */
export async function terminatePids(
  pids: number[],
  opts: { timeoutMs?: number; signals?: KillSignals; sleepMs?: number } = {},
): Promise<number[]> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const signals = opts.signals ?? defaultSignals;
  const sleepMs = opts.sleepMs ?? 200;
  const remaining = [...pids];

  for (const pid of remaining) {
    try {
      signals.signal(pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }

  const deadline = Date.now() + timeoutMs;
  let alive = [...remaining];
  while (Date.now() < deadline && alive.length > 0) {
    const next: number[] = [];
    for (const pid of alive) {
      try {
        signals.signal(pid, 0);
        next.push(pid);
      } catch {
        /* gone */
      }
    }
    alive = next;
    if (alive.length === 0) return [];
    await sleep(sleepMs);
  }

  for (const pid of alive) {
    try {
      signals.signal(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  const still: number[] = [];
  for (const pid of alive) {
    try {
      signals.signal(pid, 0);
      still.push(pid);
    } catch {
      /* gone */
    }
  }
  return still;
}

export type SafariQuitDeps = {
  exec: Exec;
  findAutomationPids: () => Promise<PgrepFindResult>;
  terminate: (pids: number[]) => Promise<number[]>;
  warn?: (message: string) => void;
};

/**
 * After deleteSession, quit Safari if an automation instance we started is still alive.
 * Preflight already refused a pre-running Safari, so any leftover is ours.
 */
export async function quitLeftoverSafari(deps: SafariQuitDeps): Promise<void> {
  const found = await deps.findAutomationPids();
  if (found.warning) deps.warn?.(found.warning);
  if (found.pids.length === 0) return;

  const quit = await deps.exec(
    "osascript",
    ["-e", 'tell application "Safari" to quit'],
    { timeoutMs: 10_000 },
  );
  if (quit.code !== 0) {
    deps.warn?.(
      `Safari quit via osascript failed: ${(quit.stderr || quit.stdout || `exit ${quit.code}`).trim()}`,
    );
  }
  await deps.terminate(found.pids);
}

export type LeftoverProbe = {
  /** Return pids still matching each label (browser/driver). */
  listProcesses: () => Promise<Array<{ label: string; pids: number[] }>>;
  /** Absolute paths of leftover Firefox profile dirs. */
  listProfileDirs: () => Promise<string[]>;
};

/** Snapshot of probe results at campaign start (or any earlier moment). */
export type CleanupBaseline = {
  pidsByLabel: Record<string, number[]>;
  profileDirs: string[];
};

export type CleanupReport = {
  ok: boolean;
  leftovers: string[];
};

export function formatCleanupLeftovers(report: CleanupReport): string[] {
  return report.leftovers.map((l) => `leftover: ${l}`);
}

/** PIDs present in `current` but not in `baseline`. */
export function newPids(current: readonly number[], baseline: readonly number[]): number[] {
  const prior = new Set(baseline);
  return current.filter((pid) => !prior.has(pid));
}

/** Paths present in `current` but not in `baseline`. */
export function newPaths(current: readonly string[], baseline: readonly string[]): string[] {
  const prior = new Set(baseline);
  return current.filter((p) => !prior.has(p));
}

/** Capture current leftover-probe state for later diffing. */
export async function snapshotCleanupBaseline(probe: LeftoverProbe): Promise<CleanupBaseline> {
  const groups = await probe.listProcesses();
  const pidsByLabel: Record<string, number[]> = {};
  for (const group of groups) {
    pidsByLabel[group.label] = [...group.pids];
  }
  return {
    pidsByLabel,
    profileDirs: await probe.listProfileDirs(),
  };
}

export type CleanupCheckOpts = {
  /** Ignore PIDs / profile dirs already present in this snapshot. */
  baseline?: CleanupBaseline;
  /**
   * When set, only report process leftovers whose PIDs appear here
   * (runner-tracked drivers / children). Profile dirs still use the baseline diff.
   */
  trackedPids?: readonly number[];
};

/**
 * Build a report from injectable process/fs probes (unit-testable on Linux).
 * With a baseline, only new PIDs and new profile dirs count. With trackedPids,
 * process leftovers are further restricted to that set.
 */
export async function checkCampaignCleanup(
  probe: LeftoverProbe,
  opts: CleanupCheckOpts = {},
): Promise<CleanupReport> {
  const leftovers: string[] = [];
  const baseline = opts.baseline;
  const tracked = opts.trackedPids ? new Set(opts.trackedPids) : null;
  const groups = await probe.listProcesses();
  for (const group of groups) {
    const prior = baseline?.pidsByLabel[group.label] ?? [];
    let pids = newPids(group.pids, prior);
    if (tracked) {
      pids = pids.filter((pid) => tracked.has(pid));
    }
    if (pids.length > 0) {
      leftovers.push(`${group.label} pids ${pids.join(",")}`);
    }
  }
  const dirs = newPaths(await probe.listProfileDirs(), baseline?.profileDirs ?? []);
  for (const dir of dirs) {
    leftovers.push(`profile dir ${dir}`);
  }
  return { ok: leftovers.length === 0, leftovers };
}

export function firefoxProfileTmpPrefix(tmpdir = os.tmpdir()): string {
  return path.join(tmpdir, FIREFOX_PROFILE_PREFIX);
}

/** Real fs listing of `$TMPDIR/pretext-bench-ff-*` directories. */
export function listFirefoxProfileDirs(tmpdir = os.tmpdir()): string[] {
  const prefix = FIREFOX_PROFILE_PREFIX;
  try {
    return readdirSync(tmpdir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => path.join(tmpdir, name));
  } catch {
    return [];
  }
}

/**
 * Default leftover probe used by bench:run after the last slot.
 *
 * Does not use bare `pgrep -x` for Chrome / Firefox / Safari (those catch any
 * browser opened on the machine). Instead it looks for runner-spawned markers:
 * chromedriver / geckodriver / safaridriver, Safari --automation, Firefox or
 * Chrome holding a pretext-bench-* profile, plus leftover Firefox profile dirs.
 */
export function defaultLeftoverProbe(exec: Exec, tmpdir = os.tmpdir()): LeftoverProbe {
  const names: Array<{ label: string; args: string[] }> = [
    { label: "chromedriver", args: ["-x", "chromedriver"] },
    { label: "geckodriver", args: ["-x", "geckodriver"] },
    { label: "safaridriver", args: ["-x", "safaridriver"] },
    { label: "Safari --automation", args: safariAutomationPgrepArgs() },
    { label: "Firefox (bench profile)", args: firefoxBenchProfilePgrepArgs(tmpdir) },
    { label: "Chrome (bench profile)", args: chromeBenchProfilePgrepArgs(tmpdir) },
  ];
  return {
    async listProcesses() {
      const out: Array<{ label: string; pids: number[] }> = [];
      for (const entry of names) {
        const found = await findPidsWithPgrep(exec, entry.args);
        if (found.pids.length > 0) out.push({ label: entry.label, pids: found.pids });
      }
      return out;
    },
    async listProfileDirs() {
      return listFirefoxProfileDirs(tmpdir);
    },
  };
}
