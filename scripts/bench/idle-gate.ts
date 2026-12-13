import type { HostSnapshot, TopProcess } from "./host-env";

export const DEFAULT_IDLE_RULES = {
  maxLoadAvg1: 4,
  requirePower: "AC",
  /** Max other-process CPU as a percent of the whole machine (sum of ps %cpu / cores). */
  maxOtherCpuMachinePct: 20,
  requireThermalNominal: true,
  minHidIdleSec: 120,
} as const;

export type IdleRules = typeof DEFAULT_IDLE_RULES;

export type OtherCpuProcess = { name: string; cpu: number };

export type GateResult = {
  status: "passed" | "failed";
  /** Human-readable rule list copied onto host.idleGate.rules. */
  rules: string[];
  failures: string[];
  /** Other CPU as a percent of the whole machine, or null when cores are unusable. */
  otherCpuMachinePct: number | null;
  /** Processes counted toward other CPU (bench names already excluded). */
  otherCpuProcesses: OtherCpuProcess[];
};

function basename(name: string): string {
  const parts = name.split("/");
  return (parts[parts.length - 1] ?? name).toLowerCase();
}

/** True when every failure is an other-CPU rule breach (launch-spike candidate). */
export function isOnlyOtherCpuFailure(gate: Pick<GateResult, "failures">): boolean {
  return gate.failures.length > 0 && gate.failures.every((f) => /other CPU/i.test(f));
}

export type StoredIdleSource = "post-launch" | "settled";

export type StoredIdleDecision = {
  gate: GateResult;
  /** Which sample became host.idleGate. */
  source: StoredIdleSource;
};

/**
 * Pick the stored idle gate from post-launch samples only.
 * Prefer a passing sample (including one that passed after settle). If every
 * sample fails only on other CPU, store the last failed post-launch result with
 * its evidence. Never substitute a pre-launch pass.
 */
export function chooseStoredIdleGate(postLaunchSamples: GateResult[]): StoredIdleDecision {
  if (postLaunchSamples.length === 0) {
    throw new Error("chooseStoredIdleGate requires at least one post-launch sample");
  }

  for (let i = 0; i < postLaunchSamples.length; i++) {
    const sample = postLaunchSamples[i]!;
    const source: StoredIdleSource = i === 0 ? "post-launch" : "settled";
    if (sample.status === "passed") {
      return { gate: sample, source };
    }
    if (!isOnlyOtherCpuFailure(sample)) {
      return { gate: sample, source };
    }
  }

  const last = postLaunchSamples[postLaunchSamples.length - 1]!;
  return {
    gate: last,
    source: postLaunchSamples.length === 1 ? "post-launch" : "settled",
  };
}

/**
 * Serializable idle-gate evidence for run JSON / local evidence files.
 * Omits `otherCpuProcesses`: process inventories stay in-memory on `GateResult`
 * for console diagnosis only and must never land in public run records.
 */
export function idleGateEvidence(gate: GateResult): {
  status: GateResult["status"];
  rules: string[];
  failures: string[];
  otherCpuMachinePct: number | null;
} {
  return {
    status: gate.status,
    rules: gate.rules,
    failures: gate.failures,
    otherCpuMachinePct: gate.otherCpuMachinePct,
  };
}

/** Compact console line of other-CPU processes (local diagnosis only). */
export function formatOtherCpuProcesses(gate: Pick<GateResult, "otherCpuProcesses">, limit = 8): string {
  const top = [...gate.otherCpuProcesses].sort((a, b) => b.cpu - a.cpu).slice(0, limit);
  if (top.length === 0) return "(none)";
  return top.map((p) => `${p.name}=${p.cpu.toFixed(1)}%`).join(", ");
}

function isExcluded(name: string, excluded: Set<string>): boolean {
  const base = basename(name);
  if (excluded.has(base)) return true;
  // Safari's multi-process model uses WebKit helper basenames, not "Safari".
  if (excluded.has("safari") && /^com\.apple\.webkit\./i.test(base)) return true;
  // Match preflight: Chrome helpers are not the "Google Chrome" basename.
  if (excluded.has("google chrome") && /^google chrome helper/i.test(base)) return true;
  return false;
}

/**
 * Evaluate whether the host is quiet enough for a publishable run.
 * Processes whose name is in `benchProcessNames` (node, the browser under test, driver,
 * caffeinate) are excluded from the other-CPU rule. Other CPU is the sum of remaining
 * `ps` %cpu values divided by core count, compared to maxOtherCpuMachinePct.
 * When Safari is excluded, WebKit helper processes are excluded the same way.
 * WindowServer and Grok Bot stay in the sum.
 */
export function evaluateIdleGate(
  s: HostSnapshot,
  benchProcessNames: string[],
  rules: IdleRules = DEFAULT_IDLE_RULES,
): GateResult {
  const ruleList = [
    `loadavg1<${rules.maxLoadAvg1}`,
    `power=${rules.requirePower}`,
    `otherCpuMachinePct<${rules.maxOtherCpuMachinePct}`,
    "thermal=nominal",
    `hidIdleSec>=${rules.minHidIdleSec}`,
  ];
  const failures: string[] = [];
  const excluded = new Set(benchProcessNames.map((n) => basename(n)));

  if (!(s.loadavg1 < rules.maxLoadAvg1)) {
    failures.push(`loadavg1 ${s.loadavg1} >= ${rules.maxLoadAvg1}`);
  }
  if (s.power !== rules.requirePower) {
    failures.push(`power is ${s.power}, require ${rules.requirePower}`);
  }

  const otherCpuProcesses: OtherCpuProcess[] = s.top
    .filter((p: TopProcess) => !isExcluded(p.name, excluded))
    .map((p) => ({ name: p.name, cpu: p.cpu }));
  const otherCpuSum = otherCpuProcesses.reduce((sum, p) => sum + p.cpu, 0);

  let otherCpuMachinePct: number | null = null;
  if (!Number.isFinite(s.cores) || s.cores <= 0) {
    failures.push("host cores missing or not positive; cannot normalize other CPU");
  } else {
    otherCpuMachinePct = otherCpuSum / s.cores;
    if (!(otherCpuMachinePct < rules.maxOtherCpuMachinePct)) {
      failures.push(
        `other CPU ${otherCpuMachinePct.toFixed(1)}% of machine >= ${rules.maxOtherCpuMachinePct}%`,
      );
    }
  }

  if (rules.requireThermalNominal && s.thermal.throttled) {
    failures.push("thermal throttling detected");
  }

  if (s.hidIdleSec === null || !(s.hidIdleSec >= rules.minHidIdleSec)) {
    failures.push(
      `hidIdleSec ${s.hidIdleSec === null ? "unknown" : s.hidIdleSec.toFixed(1)} < ${rules.minHidIdleSec}`,
    );
  }

  return {
    status: failures.length === 0 ? "passed" : "failed",
    rules: ruleList,
    failures,
    otherCpuMachinePct,
    otherCpuProcesses,
  };
}
