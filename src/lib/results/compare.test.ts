import { describe, expect, it } from "vitest";
import { campaignVerdict, cellSetStats, compareSets, cvPct, envDiff, median } from "./compare";
import { cell, pageRecord, runRecord } from "./testing";
import type { RunRecord } from "./schema";
import type { CellResult } from "../bench/session";

type RunOpts = {
  browser?: string;
  timerPrecisionMs?: number;
  cells?: CellResult[];
  tweak?: (r: RunRecord) => void;
};

function runWith(p50: number, opts: RunOpts | ((r: RunRecord) => void) = {}): RunRecord {
  const normalized: RunOpts = typeof opts === "function" ? { tweak: opts } : opts;
  const cells = normalized.cells ?? [cell("dom", 100, p50)];
  const page = pageRecord(cells);
  page.finishedAt = new Date(Date.parse(page.finishedAt) + Math.round(p50 * 1e6)).toISOString();
  // Default fixture timer is 1 ms (Safari-like). CV tests need p50 above 20×precision,
  // so use Chrome-like 0.1 ms unless the caller sets precision explicitly.
  page.env.timerPrecisionMs = normalized.timerPrecisionMs ?? 0.1;
  if (normalized.browser) {
    page.env.browserName = normalized.browser;
  }
  const record = runRecord({ page });
  if (normalized.browser) {
    record.host.browser.name = normalized.browser;
  }
  normalized.tweak?.(record);
  return record;
}

function didNotConvergeCell(): CellResult {
  return {
    key: "dom-100",
    strategy: "dom",
    length: 100,
    setupMs: null,
    batchSize: 1,
    samples: [],
    nSamples: 0,
    truncated: true,
    summary: null,
    error: { name: "DidNotConverge", message: "cell did not converge within 30 s" },
    didNotConverge: true,
  } as CellResult & { didNotConverge: boolean };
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
    expect(campaignVerdict([runWith(100), runWith(100)]).ok).toBe(false);
    expect(campaignVerdict([runWith(100), runWith(102), runWith(98)]).ok).toBe(true);
    const wide = campaignVerdict([runWith(100), runWith(150), runWith(60)]);
    expect(wide.ok).toBe(false);
    expect(wide.failing[0]?.key).toBe("dom-100");
    expect(wide.failing[0]?.browser).toBe("Safari");
  });

  it("groups CV per browser so stable engines pass even when pooled CV would fail", () => {
    const safari = [100, 102, 98].map((p50, i) =>
      runWith(p50, {
        browser: "Safari",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + i).toISOString();
        },
      }),
    );
    const chrome = [200, 204, 196].map((p50, i) =>
      runWith(p50, {
        browser: "Chrome",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + 100 + i).toISOString();
        },
      }),
    );
    const pooled = [...safari, ...chrome].flatMap((r) =>
      r.page.cells.filter((c) => c.summary).map((c) => c.summary!.p50),
    );
    expect(cvPct(pooled)).toBeGreaterThan(15);

    const verdict = campaignVerdict([...safari, ...chrome]);
    expect(verdict.ok).toBe(true);
    expect(verdict.failing).toEqual([]);
    const stats = cellSetStats([...safari, ...chrome]);
    expect(stats.map((s) => s.browser).sort()).toEqual(["Chrome", "Safari"]);
  });

  it("fails only the unstable browser when another browser is stable", () => {
    const safari = [100, 102, 98].map((p50, i) =>
      runWith(p50, {
        browser: "Safari",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + i).toISOString();
        },
      }),
    );
    const chrome = [100, 200, 50].map((p50, i) =>
      runWith(p50, {
        browser: "Chrome",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + 100 + i).toISOString();
        },
      }),
    );
    const verdict = campaignVerdict([...safari, ...chrome]);
    expect(verdict.ok).toBe(false);
    expect(verdict.failing).toEqual([
      expect.objectContaining({ key: "dom-100", browser: "Chrome" }),
    ]);
    expect(verdict.failing.some((f) => f.browser === "Safari")).toBe(false);
  });

  it("reports Safari sub-millisecond cells as below-resolution, not fail", () => {
    const runs = [0, 1, 2].map((p50, i) =>
      runWith(p50, {
        browser: "Safari",
        timerPrecisionMs: 1,
        cells: [cell("dom", 100, p50)],
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + i).toISOString();
        },
      }),
    );
    const verdict = campaignVerdict(runs);
    expect(verdict.ok).toBe(true);
    expect(verdict.failing).toEqual([]);
    expect(verdict.belowResolution).toEqual([
      expect.objectContaining({ key: "dom-100", browser: "Safari" }),
    ]);
    const stat = cellSetStats(runs)[0];
    expect(stat?.status).toBe("below-resolution");
    expect(stat?.median).toBe(1);
  });

  it("reports didNotConverge cells without summary as excluded", () => {
    const bad = didNotConvergeCell();
    const runs = [0, 1, 2].map((i) =>
      runWith(100, {
        timerPrecisionMs: 0.1,
        cells: [cell("pretext", 100, 100), bad],
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + i).toISOString();
        },
      }),
    );
    const verdict = campaignVerdict(runs);
    expect(verdict.ok).toBe(true);
    expect(verdict.excluded).toEqual([
      expect.objectContaining({
        key: "dom-100",
        browser: "Safari",
        reason: "didNotConverge with no summary",
      }),
    ]);
    expect(cellSetStats(runs).find((s) => s.key === "dom-100")?.status).toBe("excluded");
  });

  it("requires three runs per browser (existing semantics when one browser is short)", () => {
    const safari = [100, 102, 98].map((p50, i) =>
      runWith(p50, {
        browser: "Safari",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + i).toISOString();
        },
      }),
    );
    const chrome = [100, 102].map((p50, i) =>
      runWith(p50, {
        browser: "Chrome",
        timerPrecisionMs: 0.1,
        tweak: (r) => {
          r.page.finishedAt = new Date(Date.parse(r.page.finishedAt) + 100 + i).toISOString();
        },
      }),
    );
    const verdict = campaignVerdict([...safari, ...chrome]);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("Chrome has 2 runs, need at least 3");
    expect(verdict.failing.some((f) => f.browser === "Safari")).toBe(false);
  });
});

describe("compareSets", () => {
  it("refuses across environments unless allowed, and names the field", () => {
    const a = runWith(100);
    const b = runWith(50, (r) => { r.host.machine.label = "MacBook"; });
    expect(envDiff(a, b)).toEqual(["machine: Mac mini M4 vs MacBook"]);
    const sha = runWith(100, (r) => {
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
    const few = compareSets([runWith(100)], [runWith(50)]);
    expect(few.rows[0]?.verdict).toBe("inconclusive");
    const base = [runWith(100), runWith(110), runWith(90)];
    const overlap = compareSets(base, [runWith(100), runWith(95), runWith(105)]);
    expect(overlap.rows[0]?.verdict).toBe("inconclusive");
  });

  it("calls a clear difference faster or slower, with the ratio of medians", () => {
    const base = [runWith(100), runWith(110), runWith(90)];
    const fast = compareSets(base, [runWith(50), runWith(55), runWith(45)]);
    expect(fast.rows[0]?.verdict).toBe("faster");
    expect(fast.rows[0]?.ratio).toBeCloseTo(0.5);
    expect(fast.rows[0]?.browser).toBe("Safari");
    const slow = compareSets(base, [runWith(200), runWith(210), runWith(190)]);
    expect(slow.rows[0]?.verdict).toBe("slower");
  });
});
