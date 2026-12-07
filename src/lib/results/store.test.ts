import { describe, expect, it } from "vitest";
import { RUN_ID_RE, parseIndexLine } from "./schema";
import { compactUtc, makeRunId, runPath, slug, toIndexLine } from "./store";
import { pageRecord, runRecord } from "./testing";

describe("store helpers", () => {
  it("slugs labels and converts to compact UTC", () => {
    expect(slug("Mac mini M4")).toBe("mac-mini-m4");
    expect(compactUtc("2026-12-14T02:17:41+03:00")).toBe("20261213T231741Z");
  });

  it("makes a stable, valid run id", () => {
    const record = runRecord();
    expect(record.runId).toMatch(RUN_ID_RE);
    expect(record.runId.startsWith("20261214T231741Z_mac-mini-m4_safari-26.3_")).toBe(true);
    expect(makeRunId(record.page, record.host)).toBe(record.runId);
  });

  it("builds a valid index line and a repo-relative path", () => {
    const record = runRecord();
    const line = toIndexLine(record, "");
    expect(parseIndexLine(line).ok).toBe(true);
    expect(line.path).toBe(`results/runs/01-single-measurement/${record.runId}.json`);
    expect(line.path).toBe(runPath(record));
    expect(line.gitSha).toBe("ca09ce5");
    expect(line.n).toEqual({ min: 1000, max: 1000 });
    expect(line.canaryDriftPct).toBeCloseTo(1.5);
  });

  it("refuses to wrap an invalid page record", () => {
    const page = pageRecord();
    page.cells[0]!.nSamples = 3;
    expect(() => runRecord({ page })).toThrow(/invalid run record[\s\S]*nSamples/);
  });
});
