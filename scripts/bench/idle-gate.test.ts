import { describe, expect, it } from "vitest";
import type { HostSnapshot } from "./host-env";
import {
  DEFAULT_IDLE_RULES,
  chooseStoredIdleGate,
  evaluateIdleGate,
  idleGateEvidence,
  isOnlyOtherCpuFailure,
} from "./idle-gate";

function snap(over: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    os: { name: "macOS", version: "27.0.1", build: "25A362" },
    cpu: "Apple M4",
    model: "Mac16,10",
    cores: 10,
    memGB: 16,
    arch: "arm64",
    loadavg1: 0.2,
    power: "AC",
    thermal: { throttled: false, raw: "CPU_Speed_Limit = 100" },
    top: [{ name: "WindowServer", cpu: 2 }],
    hidIdleSec: 300,
    ...over,
  };
}

const bench = ["node", "Google Chrome", "chromedriver", "caffeinate"];
const safariBench = ["node", "Safari", "safaridriver", "caffeinate"];

describe("evaluateIdleGate", () => {
  it("passes a quiet host", () => {
    const r = evaluateIdleGate(snap(), bench);
    expect(r.status).toBe("passed");
    expect(r.failures).toEqual([]);
    expect(r.otherCpuMachinePct).toBeCloseTo(0.2, 5);
    expect(r.otherCpuProcesses).toEqual([{ name: "WindowServer", cpu: 2 }]);
    expect(r.rules).toEqual([
      `loadavg1<${DEFAULT_IDLE_RULES.maxLoadAvg1}`,
      `power=${DEFAULT_IDLE_RULES.requirePower}`,
      `otherCpuMachinePct<${DEFAULT_IDLE_RULES.maxOtherCpuMachinePct}`,
      "thermal=nominal",
      `hidIdleSec>=${DEFAULT_IDLE_RULES.minHidIdleSec}`,
    ]);
  });

  it("fails when loadavg1 is at or above 4", () => {
    const atLimit = evaluateIdleGate(snap({ loadavg1: 4 }), bench);
    expect(atLimit.status).toBe("failed");
    expect(atLimit.failures.some((f) => f.includes("loadavg1"))).toBe(true);
    expect(atLimit.failures).toHaveLength(1);

    const above = evaluateIdleGate(snap({ loadavg1: 4.1 }), bench);
    expect(above.status).toBe("failed");
    expect(above.failures).toHaveLength(1);
  });

  it("allows loadavg1 below 4", () => {
    const r = evaluateIdleGate(snap({ loadavg1: 3.9 }), bench);
    expect(r.status).toBe("passed");
    expect(r.failures).toEqual([]);
  });

  it("fails power alone", () => {
    const r = evaluateIdleGate(snap({ power: "battery" }), bench);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("power");
  });

  it("fails when other CPU is at or above 20% of the machine", () => {
    // 10 cores: summed %cpu of 200 is exactly 20% of the machine and must fail.
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "WindowServer", cpu: 120 },
          { name: "Helper", cpu: 80 },
        ],
      }),
      bench,
    );
    expect(r.status).toBe("failed");
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("other CPU");
    expect(r.failures[0]).toContain("of machine");
    expect(r.otherCpuMachinePct).toBe(20);
    expect(r.otherCpuProcesses).toEqual([
      { name: "WindowServer", cpu: 120 },
      { name: "Helper", cpu: 80 },
    ]);
  });

  it("passes when other CPU is below 20% of the machine even if raw summed %cpu is above 10", () => {
    // Summed %cpu 90 on 10 cores is 9% of the machine; old absolute <10 rule would fail.
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "WindowServer", cpu: 42 },
          { name: "Grok Bot", cpu: 25 },
          { name: "Helper", cpu: 15 },
          { name: "V2Box", cpu: 8 },
        ],
      }),
      bench,
    );
    expect(r.status).toBe("passed");
    expect(r.failures).toEqual([]);
    expect(r.otherCpuMachinePct).toBe(9);
  });

  it("excludes bench processes from the other-CPU sum", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "node", cpu: 400 },
          { name: "Google Chrome", cpu: 300 },
          { name: "chromedriver", cpu: 50 },
          { name: "caffeinate", cpu: 5 },
          { name: "WindowServer", cpu: 12 },
        ],
      }),
      bench,
    );
    expect(r.status).toBe("passed");
    expect(r.failures).toEqual([]);
    expect(r.otherCpuProcesses).toEqual([{ name: "WindowServer", cpu: 12 }]);
  });

  it("excludes Google Chrome Helper when Google Chrome is a bench process", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "Google Chrome", cpu: 100 },
          { name: "Google Chrome Helper", cpu: 250 },
          { name: "Google Chrome Helper (Renderer)", cpu: 180 },
          { name: "WindowServer", cpu: 10 },
        ],
      }),
      bench,
    );
    expect(r.status).toBe("passed");
    expect(r.otherCpuProcesses).toEqual([{ name: "WindowServer", cpu: 10 }]);
  });

  it("excludes WebKit helpers when Safari is a bench process", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "Safari", cpu: 40 },
          { name: "com.apple.WebKit.WebContent", cpu: 35.4 },
          { name: "com.apple.WebKit.GPU", cpu: 20 },
          { name: "com.apple.WebKit.Networking", cpu: 17.7 },
          { name: "WindowServer", cpu: 38.6 },
          { name: "ReportCrashService", cpu: 58.3 },
        ],
      }),
      safariBench,
    );
    // Without WebKit: (38.6 + 58.3) / 10 = 9.69% of the machine.
    expect(r.status).toBe("passed");
    expect(r.otherCpuMachinePct).toBeCloseTo(9.69, 5);
    expect(r.otherCpuProcesses.map((p) => p.name).sort()).toEqual([
      "ReportCrashService",
      "WindowServer",
    ]);
  });

  it("keeps WindowServer and Grok Bot in the other-CPU sum", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "WindowServer", cpu: 120 },
          { name: "Grok Bot", cpu: 90 },
        ],
      }),
      safariBench,
    );
    expect(r.status).toBe("failed");
    expect(r.otherCpuMachinePct).toBe(21);
    expect(r.otherCpuProcesses).toEqual([
      { name: "WindowServer", cpu: 120 },
      { name: "Grok Bot", cpu: 90 },
    ]);
  });

  it("fails when host cores are missing or not positive", () => {
    const zero = evaluateIdleGate(snap({ cores: 0, top: [{ name: "WindowServer", cpu: 1 }] }), bench);
    expect(zero.status).toBe("failed");
    expect(zero.failures.some((f) => /cores/i.test(f))).toBe(true);
    expect(zero.otherCpuMachinePct).toBeNull();

    const negative = evaluateIdleGate(
      snap({ cores: -1, top: [{ name: "WindowServer", cpu: 1 }] }),
      bench,
    );
    expect(negative.status).toBe("failed");
    expect(negative.failures.some((f) => /cores/i.test(f))).toBe(true);

    const nan = evaluateIdleGate(
      snap({ cores: Number.NaN, top: [{ name: "WindowServer", cpu: 1 }] }),
      bench,
    );
    expect(nan.status).toBe("failed");
    expect(nan.failures.some((f) => /cores/i.test(f))).toBe(true);
  });

  it("fails thermal alone", () => {
    const r = evaluateIdleGate(snap({ thermal: { throttled: true, raw: "CPU_Speed_Limit = 50" } }), bench);
    expect(r.failures).toEqual(["thermal throttling detected"]);
  });

  it("fails hid idle alone", () => {
    const r = evaluateIdleGate(snap({ hidIdleSec: 30 }), bench);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("hidIdleSec");
  });

  it("fails when hid idle is unknown", () => {
    const r = evaluateIdleGate(snap({ hidIdleSec: null }), bench);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("hidIdleSec");
  });

  it("idleGateEvidence copies failure fields but omits otherCpuProcesses", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "WindowServer", cpu: 120 },
          { name: "Helper", cpu: 90 },
        ],
      }),
      bench,
    );
    expect(r.otherCpuProcesses).toEqual([
      { name: "WindowServer", cpu: 120 },
      { name: "Helper", cpu: 90 },
    ]);
    expect(idleGateEvidence(r)).toEqual({
      status: "failed",
      rules: r.rules,
      failures: r.failures,
      otherCpuMachinePct: 21,
    });
    expect(idleGateEvidence(r)).not.toHaveProperty("otherCpuProcesses");
  });
});

describe("chooseStoredIdleGate", () => {
  const quiet = evaluateIdleGate(snap(), safariBench);

  it("keeps a passing post-launch sample", () => {
    const decision = chooseStoredIdleGate([quiet]);
    expect(decision.source).toBe("post-launch");
    expect(decision.gate.status).toBe("passed");
  });

  it("uses a settled sample when the Safari launch other-CPU spike clears", () => {
    // 2026-12-09 Safari stored-gate window: 32% with WebKit helpers, 24.7% after
    // excluding them; two seconds later the host was 13.2%.
    const spikeOnly = evaluateIdleGate(
      snap({
        loadavg1: 3.19,
        top: [
          { name: "ReportCrashService", cpu: 58.3 },
          { name: "WindowServer", cpu: 38.6 },
          { name: "com.apple.WebKit.WebContent", cpu: 35.4 },
          { name: "com.apple.WebKit.GPU", cpu: 20 },
          { name: "com.apple.WebKit.Networking", cpu: 17.7 },
          { name: "Residual", cpu: 150 },
        ],
      }),
      safariBench,
    );
    expect(spikeOnly.status).toBe("failed");
    expect(isOnlyOtherCpuFailure(spikeOnly)).toBe(true);
    expect(spikeOnly.otherCpuMachinePct).toBeCloseTo(24.69, 1);
    expect(spikeOnly.otherCpuProcesses.some((p) => /WebKit/i.test(p.name))).toBe(false);

    const settled = evaluateIdleGate(
      snap({
        loadavg1: 2.93,
        top: [
          { name: "WindowServer", cpu: 38.6 },
          { name: "ReportCrashService", cpu: 20 },
          { name: "Residual", cpu: 73.4 },
        ],
      }),
      safariBench,
    );
    expect(settled.otherCpuMachinePct).toBeCloseTo(13.2, 1);
    expect(settled.status).toBe("passed");

    const decision = chooseStoredIdleGate([spikeOnly, settled]);
    expect(decision.source).toBe("settled");
    expect(decision.gate.status).toBe("passed");
  });

  it("stores a failed post-launch gate when settle samples stay other-CPU only", () => {
    // Quiet pre-launch is irrelevant: post-launch samples that never clear must
    // leave a failed stored gate with process evidence, not a pre-launch pass.
    const spikeFail = evaluateIdleGate(
      snap({
        loadavg1: 3.19,
        top: [
          { name: "ReportCrashService", cpu: 58.3 },
          { name: "WindowServer", cpu: 38.6 },
          { name: "com.apple.WebKit.WebContent", cpu: 35.4 },
          { name: "com.apple.WebKit.GPU", cpu: 20 },
          { name: "com.apple.WebKit.Networking", cpu: 17.7 },
          { name: "BusyOther", cpu: 120 },
        ],
      }),
      safariBench,
    );
    expect(spikeFail.status).toBe("failed");
    expect(isOnlyOtherCpuFailure(spikeFail)).toBe(true);
    expect(spikeFail.otherCpuMachinePct).toBeGreaterThanOrEqual(20);
    expect(spikeFail.otherCpuProcesses.some((p) => /WebKit/i.test(p.name))).toBe(false);

    const stillSpike = evaluateIdleGate(
      snap({
        loadavg1: 2.93,
        top: [
          { name: "ReportCrashService", cpu: 40 },
          { name: "WindowServer", cpu: 38.6 },
          { name: "BusyOther", cpu: 130 },
        ],
      }),
      safariBench,
    );
    expect(stillSpike.status).toBe("failed");
    expect(isOnlyOtherCpuFailure(stillSpike)).toBe(true);

    const decision = chooseStoredIdleGate([spikeFail, stillSpike]);
    expect(decision.source).toBe("settled");
    expect(decision.gate.status).toBe("failed");
    expect(decision.gate).toBe(stillSpike);
    expect(decision.gate.failures[0]).toContain("other CPU");
    expect(decision.gate.otherCpuMachinePct).toBe(stillSpike.otherCpuMachinePct);
    expect(decision.gate.otherCpuProcesses).toEqual(stillSpike.otherCpuProcesses);
    expect(quiet.status).toBe("passed");
  });

  it("still refuses a genuinely busy host after launch", () => {
    const busy = evaluateIdleGate(
      snap({
        top: [
          { name: "WindowServer", cpu: 42 },
          { name: "Grok Bot", cpu: 25 },
          { name: "CompileStorm", cpu: 200 },
        ],
      }),
      safariBench,
    );
    expect(busy.status).toBe("failed");
    expect(isOnlyOtherCpuFailure(busy)).toBe(true);

    const decision = chooseStoredIdleGate([busy]);
    expect(decision.source).toBe("post-launch");
    expect(decision.gate.status).toBe("failed");
    expect(decision.gate.failures[0]).toContain("other CPU");
    expect(decision.gate.otherCpuProcesses.map((p) => p.name)).toEqual([
      "WindowServer",
      "Grok Bot",
      "CompileStorm",
    ]);
  });

  it("keeps a non-other-CPU post-launch failure", () => {
    const battery = evaluateIdleGate(snap({ power: "battery" }), safariBench);
    expect(battery.status).toBe("failed");
    expect(isOnlyOtherCpuFailure(battery)).toBe(false);

    const decision = chooseStoredIdleGate([battery]);
    expect(decision.source).toBe("post-launch");
    expect(decision.gate.status).toBe("failed");
    expect(decision.gate.failures[0]).toContain("power");
  });
});
