import { describe, expect, it, vi } from "vitest";
import {
  bulkCanaryBookendPhases,
  openFreshBenchPage,
  runBulkCanaryBookends,
} from "./bulk-canary-flow";

describe("bulkCanaryBookendPhases", () => {
  it("puts a fresh page before both start and end canaries", () => {
    expect(bulkCanaryBookendPhases()).toEqual([
      "fresh-before-start",
      "canary-start",
      "main",
      "fresh-before-end",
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
  it("runs end canary only after a second fresh-page prep (mocked driver)", async () => {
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
    expect(calls).toEqual(["fresh", "start", "main", "fresh", "end"]);
    expect(start).toEqual({ p50: 100 });
    expect(page).toEqual({ cells: 16 });
    expect(end).toEqual({ p50: 101 });
  });
});
