import { describe, expect, it } from "vitest";
import { evaluateAcceptance } from "./accept";
import { cell, pageRecord, runRecord } from "./testing";

describe("evaluateAcceptance", () => {
  it("passes a clean benchmark run", () => {
    expect(evaluateAcceptance(runRecord())).toMatchObject({ ok: true, reasons: [] });
  });

  it("fails on a dirty tree", () => {
    const record = runRecord();
    record.build.gitDirty = true;
    expect(evaluateAcceptance(record).reasons).toContain("git tree was dirty");
  });

  it("fails when the canary drifted more than 10 percent, or is missing", () => {
    const drifted = runRecord({ canary: { cell: "pretext-100", startP50: 1, endP50: 1.2 } });
    expect(evaluateAcceptance(drifted).reasons.join()).toContain("canary drift 20.0 percent");
    const missing = runRecord();
    delete missing.canary;
    expect(evaluateAcceptance(missing).reasons).toContain("canary is missing");
  });

  it("fails on an errored cell", () => {
    const page = pageRecord([cell("dom", 100, 0.2)]);
    page.cells[0]!.summary = null;
    page.cells[0]!.error = { name: "RangeError", message: "Pretext rejected font" };
    expect(evaluateAcceptance(runRecord({ page })).reasons.join()).toContain("cell dom-100 failed");
  });

  it("warns, but does not fail, on a truncated cell or a small n", () => {
    const page = pageRecord([cell("dom", 100, 0.2, 21, true), cell("pretext", 100, 0.002, 30)]);
    const result = evaluateAcceptance(runRecord({ page }));
    expect(result.ok).toBe(true);
    expect(result.warnings.join("\n")).toContain("dom-100 was truncated at n=21");
    expect(result.warnings.join("\n")).toContain("pretext-100 has n=30");
  });

  it("hard-fails kind=benchmark when font.resolved is not true, even with notes", () => {
    const record = runRecord();
    record.host.font = { requested: "Inter", resolved: false };
    record.notes = "Inter missing on this machine; fallback font used for all runs";
    const failed = evaluateAcceptance(record);
    expect(failed.ok).toBe(false);
    expect(failed.reasons).toContain("font.resolved is not true");
  });

  it("passes kind=benchmark when font.resolved is true", () => {
    const record = runRecord();
    record.host.font = {
      requested: "Inter",
      resolved: true,
      source: "self-hosted",
      version: "4.1",
      sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
      widths: { inter: 200, serif: 180, sans: 190, mono: 170 },
    };
    expect(evaluateAcceptance(record)).toMatchObject({ ok: true, reasons: [] });
  });

  it("does not apply the benchmark font hard-fail to kind=calibration", () => {
    const record = runRecord({ kind: "calibration" });
    record.host.font = { requested: "Inter", resolved: false };
    expect(evaluateAcceptance(record).reasons).not.toContain("font.resolved is not true");
  });

  it("never accepts smoke or exploratory runs", () => {
    expect(evaluateAcceptance(runRecord({ kind: "calibration" })).ok).toBe(true);
    const smoke = runRecord({ kind: "smoke" });
    expect(evaluateAcceptance(smoke).reasons[0]).toContain("local only");
  });

  it("never accepts a headless benchmark; the same record headed passes", () => {
    const headed = runRecord();
    expect(evaluateAcceptance(headed).ok).toBe(true);
    const headless = runRecord({
      host: {
        ...headed.host,
        browser: { ...headed.host.browser, headless: true },
      },
    });
    expect(evaluateAcceptance(headless).ok).toBe(false);
    expect(evaluateAcceptance(headless).reasons).toContain(
      "headless runs are an internal proxy and are never accepted",
    );
  });
});
