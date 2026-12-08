import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

const PATH = "/bench/bulk";

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

/** Smoke: N=10, four series, both scenarios, small n. Can be slow in Firefox. */
const BULK_SMOKE_TIMEOUT_MS = 90_000;

test("bulk harness runBulk covers four series × two scenarios at N=10", async ({ page }) => {
  test.setTimeout(BULK_SMOKE_TIMEOUT_MS);
  const errors = collectConsoleErrors(page);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const record = await page.evaluate(() =>
    window.__bench!.runBulk({
      paragraphCounts: [10],
      scenarios: ["first-render", "re-layout"],
      strategies: ["dom-batched", "dom-thrashed", "canvas", "pretext"],
      warmup: 2,
      iterations: 5,
      maxDurationMs: 20_000,
      label: "e2e-bulk",
    }),
  );

  expect(record.schemaVersion).toBe(1);
  expect(record.experiment).toBe("02-bulk-harness");
  expect(record.label).toBe("e2e-bulk");
  expect(record.config.batchSize).toBe(1);
  expect(record.config.mode).toBe("bulk");
  expect(record.config.paragraphCounts).toEqual([10]);
  expect(record.cells).toHaveLength(8);

  const byScenario = {
    "first-render": record.cells.filter((c) => c.scenario === "first-render"),
    "re-layout": record.cells.filter((c) => c.scenario === "re-layout"),
  };
  expect(byScenario["first-render"]).toHaveLength(4);
  expect(byScenario["re-layout"]).toHaveLength(4);

  for (const cell of record.cells) {
    expect(cell.error).toBeNull();
    expect(cell.batchSize).toBe(1);
    expect(cell.nSamples).toBe(5);
    expect(cell.summary?.n).toBe(5);
    expect(cell.prepareMs).toBeGreaterThanOrEqual(0);
    expect(cell.perParagraphMs).toBeGreaterThanOrEqual(0);
    expect(cell.totalTimedMs).toBeGreaterThanOrEqual(0);
    expect(typeof cell.drift).toBe("number");
    expect(["first-render", "re-layout"]).toContain(cell.scenario);
  }

  for (const scenario of ["first-render", "re-layout"] as const) {
    const strategies = [...new Set(byScenario[scenario].map((c) => c.strategy))].sort();
    expect(strategies).toEqual(["canvas", "dom-batched", "dom-thrashed", "pretext"]);
  }

  expect(await page.evaluate(() => window.__bench!.status)).toBe("done");
  await expect(page.getByTestId("bulk-bench")).toHaveAttribute("data-bench-status", "done");
  expect(errors).toEqual([]);
});
