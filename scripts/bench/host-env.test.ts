import { describe, expect, it } from "vitest";
import {
  parseHidIdleSeconds,
  parseLoadAvg,
  parsePlistVersion,
  parsePowerSource,
  parseSwVers,
  parseThermal,
  parseTopProcesses,
} from "./host-env";

describe("parseSwVers", () => {
  it("parses realistic sw_vers output", () => {
    const out = [
      "ProductName:		macOS",
      "ProductVersion:		27.0.1",
      "BuildVersion:		25A362",
    ].join("\n");
    expect(parseSwVers(out)).toEqual({ name: "macOS", version: "27.0.1", build: "25A362" });
  });
});

describe("parseLoadAvg", () => {
  it("reads the first sample from sysctl vm.loadavg", () => {
    expect(parseLoadAvg("{ 0.31 0.35 0.40 }")).toBe(0.31);
  });
});

describe("parsePowerSource", () => {
  it("detects AC and battery", () => {
    expect(parsePowerSource("Now drawing from 'AC Power'\n")).toBe("AC");
    expect(
      parsePowerSource(
        "Now drawing from 'Battery Power'\n -InternalBattery-0\t80%; discharging; 3:20 remaining present: true\n",
      ),
    ).toBe("battery");
    expect(parsePowerSource("")).toBe("unknown");
  });
});

describe("parseThermal", () => {
  it("treats CPU_Speed_Limit below 100 as throttled", () => {
    const nominal = parseThermal("Note: No thermal warning level has been recorded\n CPU_Speed_Limit = 100\n");
    expect(nominal.throttled).toBe(false);
    const throttled = parseThermal("CPU_Speed_Limit = 75\nCPU_Scheduler_Limit = 100\n");
    expect(throttled.throttled).toBe(true);
  });
});

describe("parseTopProcesses", () => {
  it("parses ps -Aro %cpu,comm rows", () => {
    const out = ["%CPU COMM", " 12.5 Google Chrome", "  3.0 WindowServer", "  0.5 node"].join("\n");
    expect(parseTopProcesses(out)).toEqual([
      { name: "Google Chrome", cpu: 12.5 },
      { name: "WindowServer", cpu: 3.0 },
      { name: "node", cpu: 0.5 },
    ]);
  });
});

describe("parseHidIdleSeconds", () => {
  it("converts HIDIdleTime nanoseconds to seconds", () => {
    const out = `"HIDIdleTime" = 180000000000`;
    expect(parseHidIdleSeconds(out)).toBe(180);
    expect(parseHidIdleSeconds("no idle field")).toBeNull();
  });
});

describe("parsePlistVersion", () => {
  it("trims the defaults read output", () => {
    expect(parsePlistVersion("158.0.1\n")).toBe("158.0.1");
  });
});
