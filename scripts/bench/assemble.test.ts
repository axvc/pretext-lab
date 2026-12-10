import { describe, expect, it } from "vitest";
import { parseRunRecord } from "../../src/lib/results/schema";
import { pageRecord } from "../../src/lib/results/testing";
import { buildRunRecord } from "./assemble";
import type { HostSnapshot } from "./host-env";

const snapshot: HostSnapshot = {
  os: { name: "macOS", version: "27.0.1", build: "25A362" },
  cpu: "Apple M4",
  model: "Mac16,10",
  cores: 10,
  memGB: 16,
  arch: "arm64",
  loadavg1: 0.2,
  power: "AC",
  thermal: { throttled: false, raw: "ok" },
  top: [],
  hidIdleSec: 400,
};

describe("buildRunRecord", () => {
  it("produces a record that parseRunRecord accepts", () => {
    const page = pageRecord();
    const record = buildRunRecord({
      page,
      canary: { cell: "canvas-5000", startP50: 1.2, endP50: 1.21 },
      host: {
        snapshot,
        machineLabel: "Mac mini M4",
        browser: {
          name: "Safari",
          version: "27.0.1",
          channel: "stock",
          headless: false,
          driver: "safaridriver",
          driverVersion: "27.0.1",
        },
        devtools: "closed",
        idleGate: {
          status: "passed",
          rules: ["loadavg1<1.0"],
          failures: [],
          otherCpuMachinePct: 1.2,
          otherCpuProcesses: [{ name: "WindowServer", cpu: 12 }],
        },
        font: {
          requested: "Inter",
          resolved: true,
          source: "self-hosted",
          version: "4.1",
          sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
          widths: { inter: 201.7, serif: 185.9, sans: 193.7, mono: 173.4 },
        },
        load: {
          before: { loadavg1: 0.2, power: "AC", thermal: { throttled: false } },
          after: { loadavg1: 0.3, power: "AC", thermal: { throttled: false } },
        },
      },
      build: {
        gitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        gitDirty: false,
        branch: "main",
        flags: ["BENCH_INCLUDE_DRAFTS"],
        builtAt: new Date().toISOString(),
        outDir: "dist-bench",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
        prod: true,
      },
      kind: "benchmark",
      campaignId: "axv-753-test",
      notes: "windowSize=1280x900",
    });
    const parsed = parseRunRecord(record);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.host.load).toBeDefined();
      expect(parsed.value.canary?.cell).toBe("canvas-5000");
      expect(parsed.value.host.idleGate).toMatchObject({
        status: "passed",
        failures: [],
        otherCpuMachinePct: 1.2,
        otherCpuProcesses: [{ name: "WindowServer", cpu: 12 }],
      });
      expect(parsed.value.host.font).toMatchObject({
        resolved: true,
        source: "self-hosted",
        version: "4.1",
        widths: { inter: 201.7, serif: 185.9, sans: 193.7, mono: 173.4 },
      });
    }
  });

  it("keeps optional canary primer fields (AXV-767)", () => {
    const record = buildRunRecord({
      page: pageRecord(),
      canary: {
        cell: "canvas-first-render-n10-canaryx32000",
        startP50: 102,
        endP50: 103,
        primerCalls: 1,
        startPrimerP50: 128,
        endPrimerP50: 130,
      },
      host: {
        snapshot,
        machineLabel: "Mac mini M4",
        browser: {
          name: "Safari",
          version: "27.0.1",
          channel: "stock",
          headless: false,
        },
        devtools: "closed",
        idleGate: {
          status: "passed",
          rules: ["loadavg1<1.0"],
          failures: [],
          otherCpuMachinePct: 1.2,
          otherCpuProcesses: [],
        },
        font: { requested: "Inter", resolved: true },
        load: {
          before: { loadavg1: 0.2, power: "AC", thermal: { throttled: false } },
          after: { loadavg1: 0.3, power: "AC", thermal: { throttled: false } },
        },
      },
      build: {
        gitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        gitDirty: false,
        branch: "main",
        flags: [],
        builtAt: new Date().toISOString(),
        outDir: "dist-bench",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
        prod: true,
      },
      kind: "exploratory",
    });
    const parsed = parseRunRecord(record);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.canary).toMatchObject({
        primerCalls: 1,
        startPrimerP50: 128,
        endPrimerP50: 130,
      });
    }
  });

  it("rejects kind=benchmark when the idle gate failed", () => {
    expect(() =>
      buildRunRecord({
        page: pageRecord(),
        host: {
          snapshot,
          machineLabel: "Mac mini M4",
          browser: { name: "Chrome", version: "158.0.0", channel: "stock", headless: false },
          devtools: "closed",
          idleGate: {
            status: "failed",
            rules: ["loadavg1<1.0"],
            failures: ["loadavg1 2 >= 1"],
            otherCpuMachinePct: 5,
            otherCpuProcesses: [{ name: "Helper", cpu: 50 }],
          },
          font: { requested: "Inter", resolved: true },
          load: {
            before: { loadavg1: 2, power: "AC", thermal: { throttled: false } },
            after: { loadavg1: 2, power: "AC", thermal: { throttled: false } },
          },
        },
        build: {
          gitSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          gitDirty: false,
          branch: "main",
          flags: ["BENCH_INCLUDE_DRAFTS"],
          builtAt: new Date().toISOString(),
          outDir: "dist-bench",
          pretextVersion: "1.0.0",
          url: "http://127.0.0.1:4321/",
          prod: true,
        },
        kind: "benchmark",
        notes: "gate failed",
      }),
    ).toThrow(/idle gate/i);
  });

  it("keeps idle gate failure evidence on kind=smoke records", () => {
    const record = buildRunRecord({
      page: pageRecord(),
      host: {
        snapshot,
        machineLabel: "Mac mini M4",
        browser: { name: "Safari", version: "27.0.1", channel: "stock", headless: false },
        devtools: "closed",
        idleGate: {
          status: "failed",
          rules: ["otherCpuMachinePct<20"],
          failures: ["other CPU 32.0% of machine >= 20%"],
          otherCpuMachinePct: 32,
          otherCpuProcesses: [
            { name: "ReportCrashService", cpu: 58.3 },
            { name: "WindowServer", cpu: 38.6 },
            { name: "BusyOther", cpu: 120 },
          ],
        },
        font: { requested: "Inter", resolved: true },
        load: {
          before: { loadavg1: 3.19, power: "AC", thermal: { throttled: false } },
          after: { loadavg1: 2.93, power: "AC", thermal: { throttled: false } },
        },
      },
      build: {
        gitSha: "cccccccccccccccccccccccccccccccccccccccc",
        gitDirty: false,
        branch: "main",
        flags: ["BENCH_INCLUDE_DRAFTS"],
        builtAt: new Date().toISOString(),
        outDir: "dist-bench",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
        prod: true,
      },
      kind: "smoke",
      notes: "gate failed evidence",
    });
    const parsed = parseRunRecord(record);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.host.idleGate).toMatchObject({
        status: "failed",
        failures: ["other CPU 32.0% of machine >= 20%"],
        otherCpuMachinePct: 32,
        otherCpuProcesses: [
          { name: "ReportCrashService", cpu: 58.3 },
          { name: "WindowServer", cpu: 38.6 },
          { name: "BusyOther", cpu: 120 },
        ],
      });
    }
  });
});
