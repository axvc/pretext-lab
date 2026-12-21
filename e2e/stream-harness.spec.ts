import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

const PATH = "/bench/stream";

/**
 * Height parity across DOM / Canvas / Pretext for a finished stream bubble.
 * One CSS pixel of slack covers subpixel DOM rounding against integer line heights.
 */
const HEIGHT_TOLERANCE_PX = 1;

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

/** Smoke + parity: N=20, all three strategies. */
const STREAM_SMOKE_TIMEOUT_MS = 90_000;

test("stream harness runStream completes a small-N three-strategy exportable run", async ({
  page,
}) => {
  test.setTimeout(STREAM_SMOKE_TIMEOUT_MS);
  const errors = collectConsoleErrors(page);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const record = await page.evaluate(() =>
    window.__bench!.runStream({
      tokenCounts: [20],
      strategies: ["dom", "canvas", "pretext"],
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
  expect(record.config.strategyOrder).toEqual(["dom", "canvas", "pretext"]);
  expect(record.config.frameBudgetMs).toBeCloseTo(1000 / 60, 5);

  expect(record.fixtures).toHaveLength(1);
  expect(record.fixtures[0]?.generator).toBe("streamFixture");
  expect(record.fixtures[0]?.hash.length).toBeGreaterThan(0);
  expect(record.fixtures[0]?.tokenCount).toBe(20);

  expect(record.cells).toHaveLength(3);
  for (const cell of record.cells) {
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
  }
  expect(record.cells.map((c) => c.strategy).sort()).toEqual(["canvas", "dom", "pretext"]);

  expect(await page.evaluate(() => window.__bench!.status)).toBe("done");
  await expect(page.getByTestId("stream-bench")).toHaveAttribute("data-bench-status", "done");
  await expect(page.getByTestId("run-export")).toBeVisible();
  expect(errors).toEqual([]);
});

test("DOM, Canvas, and Pretext stream heights agree within tolerance", async ({ page }) => {
  test.setTimeout(STREAM_SMOKE_TIMEOUT_MS);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const result = await page.evaluate(() =>
    window.__bench!.probeStreamHeights({
      tokenCount: 40,
      widthPx: 600,
      seed: 20261213,
      chunkMode: "bpe-like",
    }),
  );

  expect(result.tokenCount).toBe(40);
  expect(result.heights.dom).toBeGreaterThan(0);
  expect(result.heights.canvas).toBeGreaterThan(0);
  expect(result.heights.pretext).toBeGreaterThan(0);
  expect(
    result.spreadPx,
    `heights=${JSON.stringify(result.heights)} spreadPx=${result.spreadPx}`,
  ).toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
});
