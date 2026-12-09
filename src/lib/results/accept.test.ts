import { describe, expect, it } from "vitest";
import { INTER_FONT_SHA256 } from "../bench/font";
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

  it("warns, but does not fail, on DidNotConverge (AXV-758)", () => {
    const page = pageRecord([cell("dom", 100, 0.2, 1)]);
    page.cells[0]!.summary = null;
    page.cells[0]!.samples = [];
    page.cells[0]!.nSamples = 0;
    page.cells[0]!.error = {
      name: "DidNotConverge",
      message: "did not converge within timed 30 s / wall 60 s",
    };
    (page.cells[0] as { didNotConverge?: boolean }).didNotConverge = true;
    const result = evaluateAcceptance(runRecord({ page }));
    expect(result.ok).toBe(true);
    expect(result.reasons.join("\n")).not.toContain("failed");
    expect(result.warnings.join("\n")).toContain("did not converge within timed 30 s / wall 60 s");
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
      sha256: INTER_FONT_SHA256,
      widths: { inter: 200, serif: 180, sans: 190, mono: 170 },
    };
    expect(evaluateAcceptance(record)).toMatchObject({ ok: true, reasons: [] });
  });

  it("for kind=calibration, requires notes when font.resolved is not true", () => {
    const record = runRecord({ kind: "calibration" });
    record.host.font = { requested: "Inter", resolved: false };
    record.notes = "";
    expect(evaluateAcceptance(record).ok).toBe(false);
    expect(evaluateAcceptance(record).reasons).toContain(
      "font.resolved is not true and notes do not explain it",
    );
    record.notes = "Inter missing on this machine; fallback font used for all runs";
    const warned = evaluateAcceptance(record);
    expect(warned.ok).toBe(true);
    expect(warned.warnings.join("\n")).toContain("font did not resolve");
  });

  it("fails when font.sha256 is present but does not match the pinned Inter file", () => {
    const record = runRecord();
    record.host.font = {
      requested: "Inter",
      resolved: true,
      sha256: "0".repeat(64),
    };
    expect(evaluateAcceptance(record).reasons.join("\n")).toContain("font.sha256");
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
