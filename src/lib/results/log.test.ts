import { describe, expect, it } from "vitest";
import { LOG_MARKER, formatEntry, formatMsk, insertEntry } from "./log";

const header = `# Experiment log\n\n${LOG_MARKER}\n`;

describe("experiment log", () => {
  it("formats times in Moscow time", () => {
    expect(formatMsk(new Date("2026-12-13T23:15:00Z"))).toBe("2026-12-14 02:15 MSK");
  });

  it("skips empty fields", () => {
    const text = formatEntry({ at: new Date("2026-12-13T23:15:00Z"), title: "Exp 01 addendum", goal: "Re-measure", next: "Firefox" });
    expect(text).toBe("## 2026-12-14 02:15 MSK - Exp 01 addendum\n- Goal: Re-measure\n- Next: Firefox");
  });

  it("puts new entries on top and leaves the old text untouched", () => {
    const first = insertEntry(header, { at: new Date("2026-12-10T10:00:00Z"), title: "First" });
    const second = insertEntry(first, { at: new Date("2026-12-11T10:00:00Z"), title: "Second" });
    expect(second.indexOf("Second")).toBeLessThan(second.indexOf("First"));
    expect(second.startsWith(header.slice(0, header.indexOf(LOG_MARKER) + LOG_MARKER.length))).toBe(true);
    expect(second.endsWith(first.slice(first.indexOf("## ")))).toBe(true);
  });

  it("refuses a log without the marker", () => {
    expect(() => insertEntry("# nothing", { at: new Date(), title: "x" })).toThrow(/marker/);
  });
});
