import type { HostSnapshot } from "./host-env";

export const DEFAULT_IDLE_RULES = {
  maxLoadAvg1: 4,
  requirePower: "AC",
  /** Max other-process CPU as a percent of the whole machine (sum of ps %cpu / cores). */
  maxOtherCpuMachinePct: 20,
  requireThermalNominal: true,
  minHidIdleSec: 120,
} as const;

export type IdleRules = typeof DEFAULT_IDLE_RULES;

export type GateResult = {
  status: "passed" | "failed";
  /** Human-readable rule list copied onto host.idleGate.rules. */
  rules: string[];
  failures: string[];
};

function basename(name: string): string {
  const parts = name.split("/");
  return (parts[parts.length - 1] ?? name).toLowerCase();
}

/**
 * Evaluate whether the host is quiet enough for a publishable run.
 * Processes whose name is in `benchProcessNames` (node, the browser under test, driver,
 * caffeinate) are excluded from the other-CPU rule. Other CPU is the sum of remaining
 * `ps` %cpu values divided by core count, compared to maxOtherCpuMachinePct.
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

  const otherCpuSum = s.top
    .filter((p) => !excluded.has(basename(p.name)))
    .reduce((sum, p) => sum + p.cpu, 0);

  if (!Number.isFinite(s.cores) || s.cores <= 0) {
    failures.push("host cores missing or not positive; cannot normalize other CPU");
  } else {
    const otherCpuMachinePct = otherCpuSum / s.cores;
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
  };
}
