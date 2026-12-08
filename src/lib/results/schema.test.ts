import { describe, expect, it } from "vitest";
import type { PageRunRecord } from "../bench/record";
import { PageRunRecordSchema, parsePageRunRecord, parseRunRecord, type PageRunRecordInput } from "./schema";
import { pageRecord, runRecord } from "./testing";

// Compile-time tripwire: if PageRunRecord changes shape, this stops type-checking
// and the schema must be updated in the same PR.
export const assignable = (record: PageRunRecord): PageRunRecordInput => record;
void PageRunRecordSchema;

describe("PageRunRecord schema", () => {
  it("accepts what buildPageRunRecord produces", () => {
    expect(parsePageRunRecord(pageRecord()).ok).toBe(true);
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
