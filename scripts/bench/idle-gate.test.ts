import { describe, expect, it } from "vitest";
import type { HostSnapshot } from "./host-env";
import { DEFAULT_IDLE_RULES, evaluateIdleGate } from "./idle-gate";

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

describe("evaluateIdleGate", () => {
  it("passes a quiet host", () => {
    const r = evaluateIdleGate(snap(), bench);
    expect(r.status).toBe("passed");
    expect(r.failures).toEqual([]);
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
  });

  it("fails when host cores are missing or not positive", () => {
    const zero = evaluateIdleGate(snap({ cores: 0, top: [{ name: "WindowServer", cpu: 1 }] }), bench);
    expect(zero.status).toBe("failed");
    expect(zero.failures.some((f) => /cores/i.test(f))).toBe(true);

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
});
