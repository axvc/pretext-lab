import { describe, expect, it } from "vitest";
import { campaignVerdict, compareSets, cvPct, envDiff, median } from "./compare";
import { cell, pageRecord, runRecord } from "./testing";
import type { RunRecord } from "./schema";

function runWith(p50: number, tweak: (r: RunRecord) => void = () => {}): RunRecord {
  const page = pageRecord([cell("dom", 100, p50)]);
  // distinct finishedAt so run ids differ
  page.finishedAt = new Date(Date.parse(page.finishedAt) + Math.round(p50 * 1e6)).toISOString();
  const record = runRecord({ page });
  tweak(record);
  return record;
}

describe("stats", () => {
  it("median and cv", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(cvPct([10, 10, 10])).toBe(0);
    expect(cvPct([9, 11])).toBeCloseTo(10);
  });
});

describe("campaignVerdict", () => {
  it("needs three runs and CV within 15 percent", () => {
    expect(campaignVerdict([runWith(1), runWith(1)]).ok).toBe(false);
    expect(campaignVerdict([runWith(1), runWith(1.02), runWith(0.98)]).ok).toBe(true);
    const wide = campaignVerdict([runWith(1), runWith(1.5), runWith(0.6)]);
    expect(wide.ok).toBe(false);
    expect(wide.failing[0]?.key).toBe("dom-100");
  });
});

describe("compareSets", () => {
  it("refuses across environments unless allowed, and names the field", () => {
    const a = runWith(1);
    const b = runWith(0.5, (r) => { r.host.machine.label = "MacBook"; });
    expect(envDiff(a, b)).toEqual(["machine: Mac mini M4 vs MacBook"]);
    const sha = runWith(1, (r) => {
      r.host.font = { ...(r.host.font ?? { requested: "Inter", resolved: true }), sha256: "deadbeef" };
    });
    expect(envDiff(a, sha).some((line) => line.startsWith("fontSha256:"))).toBe(true);
    const refused = compareSets([a], [b]);
    expect(refused.refused).toBe(true);
    expect(refused.rows).toEqual([]);
    const allowed = compareSets([a], [b], { allowEnvDiff: true });
    expect(allowed.refused).toBe(false);
    expect(allowed.envDiffs).toHaveLength(1);
  });

  it("is inconclusive with fewer than 3 runs per side or overlapping ranges", () => {
    const few = compareSets([runWith(1)], [runWith(0.5)]);
    expect(few.rows[0]?.verdict).toBe("inconclusive");
    const base = [runWith(1), runWith(1.1), runWith(0.9)];
    const overlap = compareSets(base, [runWith(1), runWith(0.95), runWith(1.05)]);
    expect(overlap.rows[0]?.verdict).toBe("inconclusive");
  });

  it("calls a clear difference faster or slower, with the ratio of medians", () => {
    const base = [runWith(1), runWith(1.1), runWith(0.9)];
    const fast = compareSets(base, [runWith(0.5), runWith(0.55), runWith(0.45)]);
    expect(fast.rows[0]?.verdict).toBe("faster");
    expect(fast.rows[0]?.ratio).toBeCloseTo(0.5);
    const slow = compareSets(base, [runWith(2), runWith(2.1), runWith(1.9)]);
    expect(slow.rows[0]?.verdict).toBe("slower");
  });
});
