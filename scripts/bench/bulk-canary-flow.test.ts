import { describe, expect, it, vi } from "vitest";
import {
  assertBulkCanaryPageResult,
  bulkCanaryBookendPhases,
  openFreshBenchPage,
  runBulkCanaryBookends,
} from "./bulk-canary-flow";

describe("bulkCanaryBookendPhases", () => {
  it("puts a fresh page before start canary, main, and end canary", () => {
    expect(bulkCanaryBookendPhases()).toEqual([
      "fresh-before-start",
      "canary-start",
      "fresh-before-main",
      "main",
      "fresh-before-end",
      "canary-end",
    ]);
  });

  it("emits relaunch-before-end when relaunchBeforeEnd is requested", () => {
    expect(bulkCanaryBookendPhases({ relaunchBeforeEnd: true })).toEqual([
      "fresh-before-start",
      "canary-start",
      "fresh-before-main",
      "main",
      "relaunch-before-end",
      "canary-end",
    ]);
  });
});

describe("openFreshBenchPage", () => {
  it("navigates, waits for the bench API, then probes fonts", async () => {
    const calls: string[] = [];
    const browser = {
      url: vi.fn(async (pageUrl: string) => {
        calls.push(`url:${pageUrl}`);
      }),
    };
    const font = { resolved: true, widths: { inter: 1, serif: 2, sans: 3, mono: 4 } };
    const result = await openFreshBenchPage(browser, "http://127.0.0.1:4321/bench/bulk", {
      waitForBenchApi: async () => {
        calls.push("waitApi");
      },
      probeFont: async () => {
        calls.push("probeFont");
        return font;
      },
      apiDeadlineMs: 1_000,
    });
    expect(calls).toEqual([
      "url:http://127.0.0.1:4321/bench/bulk",
      "waitApi",
      "probeFont",
    ]);
    expect(result).toEqual(font);
    expect(browser.url).toHaveBeenCalledOnce();
  });
});

describe("runBulkCanaryBookends", () => {
  it("runs main only after a fresh page following the start canary (mocked driver)", async () => {
    const calls: string[] = [];
    const { start, page, end } = await runBulkCanaryBookends({
      openFresh: async () => {
        calls.push("fresh");
      },
      runStartCanary: async () => {
        calls.push("start");
        return { p50: 100 };
      },
      runMain: async () => {
        calls.push("main");
        return { cells: 16 };
      },
      runEndCanary: async () => {
        calls.push("end");
        return { p50: 101 };
      },
    });
    expect(calls).toEqual(["fresh", "start", "fresh", "main", "fresh", "end"]);
    expect(start).toEqual({ p50: 100 });
    expect(page).toEqual({ cells: 16 });
    expect(end).toEqual({ p50: 101 });
  });

  it("calls relaunchBeforeEnd instead of openFresh before the end canary", async () => {
    const calls: string[] = [];
    const { start, page, end } = await runBulkCanaryBookends({
      openFresh: async () => {
        calls.push("fresh");
      },
      relaunchBeforeEnd: async () => {
        calls.push("relaunch");
      },
      runStartCanary: async () => {
        calls.push("start");
        return { p50: 100 };
      },
      runMain: async () => {
        calls.push("main");
        return { cells: 16 };
      },
      runEndCanary: async () => {
        calls.push("end");
        return { p50: 101 };
      },
    });
    expect(calls).toEqual(["fresh", "start", "fresh", "main", "relaunch", "end"]);
    expect(start).toEqual({ p50: 100 });
    expect(page).toEqual({ cells: 16 });
    expect(end).toEqual({ p50: 101 });
  });
});

describe("assertBulkCanaryPageResult", () => {
  const ok = {
    cell: "canvas-first-render-n10-canaryx16000",
    p50: 65,
    canaryBatchSize: 16000,
  };

  it("accepts a canary result with positive p50", () => {
    expect(() => assertBulkCanaryPageResult(ok)).not.toThrow();
  });

  it("rejects non-positive measured p50", () => {
    expect(() => assertBulkCanaryPageResult({ ...ok, p50: 0 })).toThrow(/p50 must be >0/);
  });

  it("rejects a missing cell id", () => {
    expect(() =>
      assertBulkCanaryPageResult({ p50: 65, canaryBatchSize: 16000 }),
    ).toThrow(/cell missing or invalid/);
  });
});
