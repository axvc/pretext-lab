import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

const PATH = "/bench/stream";

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

/** Smoke: N=20, pretext only. Far smaller than the bulk matrix. */
const STREAM_SMOKE_TIMEOUT_MS = 60_000;

test("stream harness runStream completes a small-N exportable run", async ({ page }) => {
  test.setTimeout(STREAM_SMOKE_TIMEOUT_MS);
  const errors = collectConsoleErrors(page);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const record = await page.evaluate(() =>
    window.__bench!.runStream({
      tokenCounts: [20],
      strategies: ["pretext"],
      chunkMode: "bpe-like",
      warmup: 0,
      maxDurationMs: 30_000,
      label: "e2e-stream",
      seed: 20261213,
    }),
  );

  expect(record.schemaVersion).toBe(1);
  expect(record.experiment).toBe("04-streaming-harness");
  expect(record.label).toBe("e2e-stream");
  expect(record.config.mode).toBe("stream");
  expect(record.config.batchSize).toBe(1);
  expect(record.config.tokenCounts).toEqual([20]);
  expect(record.config.chunkMode).toBe("bpe-like");
  expect(record.config.seed).toBe(20261213);
  expect(record.config.frameBudgetMs).toBeCloseTo(1000 / 60, 5);

  expect(record.fixtures).toHaveLength(1);
  expect(record.fixtures[0]?.generator).toBe("streamFixture");
  expect(record.fixtures[0]?.hash.length).toBeGreaterThan(0);
  expect(record.fixtures[0]?.tokenCount).toBe(20);

  expect(record.cells).toHaveLength(1);
  const cell = record.cells[0]!;
  expect(cell.error).toBeNull();
  expect(cell.batchSize).toBe(1);
  expect(cell.nSamples).toBe(20);
  expect(cell.samples).toHaveLength(20);
  expect(cell.tokenIndexes).toEqual([...Array(20).keys()]);
  expect(cell.cumulativeMs).toBeGreaterThan(0);
  expect(cell.frameBudgetExceedances).toBeGreaterThanOrEqual(0);
  expect(cell.frameBudgetMs).toBeCloseTo(1000 / 60, 5);
  expect(cell.summary?.n).toBe(20);
  expect(cell.input.tokenCount).toBe(20);

  expect(await page.evaluate(() => window.__bench!.status)).toBe("done");
  await expect(page.getByTestId("stream-bench")).toHaveAttribute("data-bench-status", "done");
  await expect(page.getByTestId("run-export")).toBeVisible();
  expect(errors).toEqual([]);
});
