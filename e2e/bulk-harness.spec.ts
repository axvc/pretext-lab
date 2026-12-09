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
      identical: false,
      cacheState: "cold",
    }),
  );

  expect(record.schemaVersion).toBe(1);
  expect(record.experiment).toBe("02-bulk-harness");
  expect(record.label).toBe("e2e-bulk");
  expect(record.config.batchSize).toBe(1);
  expect(record.config.mode).toBe("bulk");
  expect(record.config.paragraphCounts).toEqual([10]);
  expect(record.config.identical).toBe(false);
  expect(record.config.cacheState).toBe("cold");
  expect(record.fixtures[0]?.params.identical).toBe(false);
  expect(record.fixtures[0]?.id).toContain("distinct");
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
    expect(cell.didNotConverge).toBe(false);
    expect(cell.prepareMs).toBeGreaterThanOrEqual(0);
    expect(cell.layoutMs).toBe(cell.summary?.p50 ?? null);
    expect(cell.cacheState).toBe("cold");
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

test("bulk harness records identical mode and warm cacheState", async ({ page }) => {
  test.setTimeout(BULK_SMOKE_TIMEOUT_MS);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const record = await page.evaluate(() =>
    window.__bench!.runBulk({
      paragraphCounts: [10],
      scenarios: ["first-render"],
      strategies: ["canvas", "pretext"],
      warmup: 1,
      iterations: 3,
      maxDurationMs: 20_000,
      identical: true,
      cacheState: "warm",
      label: "e2e-bulk-identical-warm",
    }),
  );

  expect(record.config.identical).toBe(true);
  expect(record.config.cacheState).toBe("warm");
  expect(record.fixtures[0]?.params.identical).toBe(true);
  expect(record.fixtures[0]?.id).toContain("identical");
  expect(record.cells).toHaveLength(2);
  for (const cell of record.cells) {
    expect(cell.error).toBeNull();
    expect(cell.cacheState).toBe("warm");
  }
});

/**
 * Height cross-check at N=10 for widths 600 and 480.
 *
 * Asserts: dom-batched and dom-thrashed agree per paragraph (same DOM engine,
 * different attach patterns). Canvas and pretext use different wrap algorithms
 * than the browser, so mismatches vs DOM are recorded in the test output and
 * do not fail the suite.
 */
test("bulk series height cross-check at N=10", async ({ page }) => {
  test.setTimeout(BULK_SMOKE_TIMEOUT_MS);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const comparison = await page.evaluate(() =>
    window.__bench!.probeBulkHeights({
      paragraphCount: 10,
      widths: [600, 480],
      seed: 1,
    }),
  );

  for (const row of comparison) {
    expect(row.domBatched).toEqual(row.domThrashed);
    expect(row.domMaxAbsDiff).toBe(0);
    // Soft record: canvas / pretext vs DOM (and each other) are expected to
    // differ in places; log deltas without failing on known algorithm gaps.
    // eslint-disable-next-line no-console
    console.log(
      `height cross-check width=${row.width}: canvasVsDom=${JSON.stringify(row.canvasVsDom)} pretextVsDom=${JSON.stringify(row.pretextVsDom)} canvasVsPretext=${JSON.stringify(row.canvasVsPretext)}`,
    );
  }
});
