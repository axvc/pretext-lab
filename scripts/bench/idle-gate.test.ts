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
    expect(r.rules).toContain(`loadavg1<${DEFAULT_IDLE_RULES.maxLoadAvg1}`);
  });

  it("fails loadavg alone", () => {
    const r = evaluateIdleGate(snap({ loadavg1: 1.5 }), bench);
    expect(r.status).toBe("failed");
    expect(r.failures.some((f) => f.includes("loadavg1"))).toBe(true);
    expect(r.failures).toHaveLength(1);
  });

  it("fails power alone", () => {
    const r = evaluateIdleGate(snap({ power: "battery" }), bench);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("power");
  });

  it("fails other CPU alone, excluding bench processes", () => {
    const r = evaluateIdleGate(
      snap({
        top: [
          { name: "node", cpu: 40 },
          { name: "Google Chrome", cpu: 30 },
          { name: "WindowServer", cpu: 12 },
        ],
      }),
      bench,
    );
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("other CPU");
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
});
