import { describe, expect, it } from "vitest";
import type { PageRunRecord } from "../bench/record";
import { PageRunRecordSchema, parsePageRunRecord, parseRunRecord, type PageRunRecordInput } from "./schema";
import { cell, pageRecord, runRecord } from "./testing";

// Compile-time tripwire: if PageRunRecord changes shape, this stops type-checking
// and the schema must be updated in the same PR.
export const assignable = (record: PageRunRecord): PageRunRecordInput => record;
void PageRunRecordSchema;

describe("PageRunRecord schema", () => {
  it("accepts what buildPageRunRecord produces", () => {
    expect(parsePageRunRecord(pageRecord()).ok).toBe(true);
  });

  it("accepts bulk series names and first-render / re-layout scenarios", () => {
    const page = pageRecord();
    page.cells[0] = {
      ...page.cells[0]!,
      key: "dom-batched-first-render-n10",
      strategy: "dom-batched" as never,
      scenario: "first-render",
      batchSize: 1,
      input: { fixtureId: page.fixtures[0]!.id },
      setupMs: 1,
      samples: page.cells[0]!.samples,
      nSamples: page.cells[0]!.nSamples,
      prepareMs: 1,
      perParagraphMs: 0.01,
      totalTimedMs: 10,
      drift: 0.1,
    } as never;
    page.config.strategyOrder = ["dom-batched"] as never;
    expect(parsePageRunRecord(page).ok).toBe(true);
  });

  it("rejects nSamples that disagrees with samples", () => {
    const page = pageRecord();
    page.cells[0]!.nSamples = 3;
    const result = parsePageRunRecord(page);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("nSamples must equal samples.length");
  });

  it("rejects a cell with both error and summary, and one with neither", () => {
    const both = pageRecord();
    both.cells[0]!.error = { name: "RangeError", message: "x" };
    expect(parsePageRunRecord(both).ok).toBe(false);
    const neither = pageRecord();
    neither.cells[0]!.summary = null;
    expect(parsePageRunRecord(neither).ok).toBe(false);
  });

  it("rejects a cell that points at a missing fixture", () => {
    const page = pageRecord();
    page.fixtures = [];
    expect(parsePageRunRecord(page).ok).toBe(false);
  });

  it("keeps unknown additive fields instead of dropping them", () => {
    const page = { ...pageRecord(), futureField: { a: 1 } };
    const result = parsePageRunRecord(page);
    expect(result.ok && (result.value as Record<string, unknown>).futureField).toEqual({ a: 1 });
  });

  it("accepts optional cacheState cold|warm and still parses records without it (AXV-629)", () => {
    const without = pageRecord();
    expect(without.config).not.toHaveProperty("cacheState");
    expect(without.cells[0]).not.toHaveProperty("cacheState");
    expect(parsePageRunRecord(without).ok).toBe(true);

    const withCache = pageRecord();
    (withCache.config as { cacheState?: string }).cacheState = "warm";
    (withCache.cells[0] as { cacheState?: string }).cacheState = "cold";
    expect(parsePageRunRecord(withCache).ok).toBe(true);

    const bad = pageRecord();
    (bad.config as { cacheState?: string }).cacheState = "tepid";
    const result = parsePageRunRecord(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/cacheState/);
  });

  it("still accepts committed Exp 02 matrix shape with cacheState warm", () => {
    const page = pageRecord();
    page.experiment = "02-bulk-harness";
    (page.config as { cacheState?: string; mode?: string; paragraphCounts?: number[] }).cacheState =
      "warm";
    (page.config as { mode?: string }).mode = "bulk";
    (page.config as { paragraphCounts?: number[] }).paragraphCounts = [1000];
    page.cells[0] = {
      ...page.cells[0]!,
      key: "pretext-first-render-n1000",
      strategy: "pretext" as never,
      scenario: "first-render",
      batchSize: 1,
      cacheState: "warm",
      prepareMs: 12,
      layoutMs: 3,
    } as never;
    page.config.strategyOrder = ["pretext"] as never;
    expect(parsePageRunRecord(page).ok).toBe(true);
  });
});

describe("percentile policy in summary storage", () => {
  it("accepts n=99 without p95/p99 and rejects when they are present", () => {
    const okPage = pageRecord([cell("dom", 100, 0.2, 99)]);
    expect(okPage.cells[0]!.summary).not.toHaveProperty("p95");
    expect(parsePageRunRecord(okPage).ok).toBe(true);

    const bad = pageRecord([cell("dom", 100, 0.2, 99)]);
    bad.cells[0]!.summary = {
      ...bad.cells[0]!.summary!,
      p95: 0.3,
      p99: 0.4,
    };
    const result = parsePageRunRecord(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/p95 must be omitted/);
  });

  it("requires p95 at n=100 and still omits p99 until n=500", () => {
    const at100 = pageRecord([cell("dom", 100, 0.2, 100)]);
    expect(at100.cells[0]!.summary).toMatchObject({ p95: expect.any(Number) });
    expect(at100.cells[0]!.summary).not.toHaveProperty("p99");
    expect(parsePageRunRecord(at100).ok).toBe(true);

    const missingP95 = pageRecord([cell("dom", 100, 0.2, 100)]);
    const { p95: _drop, ...rest } = missingP95.cells[0]!.summary!;
    missingP95.cells[0]!.summary = rest;
    expect(parsePageRunRecord(missingP95).ok).toBe(false);

    const at499 = pageRecord([cell("dom", 100, 0.2, 499)]);
    expect(at499.cells[0]!.summary).not.toHaveProperty("p99");
    expect(parsePageRunRecord(at499).ok).toBe(true);

    const at500 = pageRecord([cell("dom", 100, 0.2, 500)]);
    expect(at500.cells[0]!.summary).toMatchObject({ p95: expect.any(Number), p99: expect.any(Number) });
    expect(parsePageRunRecord(at500).ok).toBe(true);
  });

  it("allows only p50 on truncated cells", () => {
    const truncated = pageRecord([cell("dom", 100, 0.2, 1000, true)]);
    expect(truncated.cells[0]!.summary).not.toHaveProperty("p95");
    expect(truncated.cells[0]!.summary).not.toHaveProperty("p99");
    expect(parsePageRunRecord(truncated).ok).toBe(true);

    truncated.cells[0]!.summary = {
      ...truncated.cells[0]!.summary!,
      p95: 0.3,
    };
    expect(parsePageRunRecord(truncated).ok).toBe(false);
  });
});

describe("RunRecord schema", () => {
  it("accepts a complete benchmark record", () => {
    expect(parseRunRecord(runRecord()).ok).toBe(true);
  });

  it("still parses schemaVersion 1 records with only requested/resolved font fields", () => {
    const record = runRecord();
    record.host.font = { requested: "Inter", resolved: true };
    expect(parseRunRecord(record).ok).toBe(true);
  });

  it("accepts structured self-hosted font fields including probe widths", () => {
    const record = runRecord();
    expect(record.host.font?.source).toBe("self-hosted");
    expect(record.host.font?.widths?.inter).toBeGreaterThan(record.host.font!.widths!.serif);
    expect(parseRunRecord(record).ok).toBe(true);
  });

  it("rejects kind=benchmark in a dev build, with devtools open, or without the idle gate", () => {
    const dev = runRecord();
    dev.build.buildMode = "dev";
    expect(parseRunRecord(dev).ok).toBe(false);
    const devtools = runRecord();
    devtools.host.devtools = "unknown";
    expect(parseRunRecord(devtools).ok).toBe(false);
    const idle = runRecord();
    idle.host.idleGate.status = "failed";
    expect(parseRunRecord(idle).ok).toBe(false);
  });

  it("accepts idle gate failure evidence fields on non-benchmark records", () => {
    const record = runRecord({ kind: "smoke" });
    record.host.idleGate = {
      status: "failed",
      rules: ["otherCpuMachinePct<20"],
      failures: ["other CPU 32.0% of machine >= 20%"],
      otherCpuMachinePct: 32,
    };
    expect(parseRunRecord(record).ok).toBe(true);
  });

  it("rejects host.idleGate.otherCpuProcesses in run JSON", () => {
    const record = runRecord();
    (record.host.idleGate as Record<string, unknown>).otherCpuProcesses = [
      { name: "WindowServer", cpu: 12 },
    ];
    const result = parseRunRecord(record);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => /otherCpuProcesses/i.test(e))).toBe(true);
    }
  });

  it("allows kind=smoke in a dev build", () => {
    const smoke = runRecord({ kind: "smoke", build: { gitSha: "ca09ce5", gitDirty: true, branch: "x", buildMode: "dev", pretextVersion: "1.0.0", url: "http://localhost:4321/" } });
    expect(smoke.kind).toBe("smoke");
  });

  it("rejects a build url that is not public-safe", () => {
    const record = runRecord();
    record.build.url = "http://192.168.1.20:4321/";
    expect(parseRunRecord(record).ok).toBe(false);
  });

  it("reports the path of each problem", () => {
    const record = runRecord() as unknown as Record<string, unknown>;
    delete record.host;
    const result = parseRunRecord(record);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.startsWith("host"))).toBe(true);
  });
});
