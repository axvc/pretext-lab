import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { cell, pageRecord } from "../results/testing";
import { exportFileName, pageRecordForCell, serializeRecord } from "./export";

describe("export", () => {
  const record = pageRecord([cell("dom", 100, 0.2), cell("pretext", 100, 0.002)]);

  it("a single-cell export is still a valid page record", () => {
    const one = pageRecordForCell(record, "pretext-100");
    expect(one.cells.map((c) => c.key)).toEqual(["pretext-100"]);
    expect(one.fixtures).toHaveLength(1);
    expect(parsePageRunRecord(one).ok).toBe(true);
    expect(record.cells).toHaveLength(2);
  });

  it("round-trips through JSON", () => {
    expect(JSON.parse(serializeRecord(record))).toEqual(record);
    expect(parsePageRunRecord(JSON.parse(serializeRecord(record))).ok).toBe(true);
  });

  it("names files by experiment, browser, cell and time", () => {
    expect(exportFileName(record)).toBe("01-single-measurement_safari_20261214T231741Z.json");
    expect(exportFileName(record, "dom-100")).toBe("01-single-measurement_safari_dom-100_20261214T231741Z.json");
  });

  it("throws on an unknown cell", () => {
    expect(() => pageRecordForCell(record, "nope")).toThrow(/no cell nope/);
  });
});
