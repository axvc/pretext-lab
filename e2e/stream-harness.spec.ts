import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

const PATH = "/bench/stream";

/**
 * Height parity across DOM / Canvas / Pretext for every streamed token.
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
    // Firefox / WebKit timers are often 1 ms, so a 20-token canvas (or even
    // DOM) cell can legitimately record every sample as 0 and sum to 0.
    expect(cell.cumulativeMs).not.toBeNull();
    expect(Number.isFinite(cell.cumulativeMs)).toBe(true);
    expect(cell.cumulativeMs!).toBeGreaterThanOrEqual(0);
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

test("per-token heights agree for BPE-like streams at 600px", async ({ page }) => {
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
  expect(result.perTokenSpreadPx).toHaveLength(40);
  expect(result.heightSeries.dom).toHaveLength(40);
  expect(result.heightSeries.canvas).toHaveLength(40);
  expect(result.heightSeries.pretext).toHaveLength(40);
  expect(result.heights.dom).toBeGreaterThan(0);
  expect(
    result.maxPerTokenSpreadPx,
    `maxPerTokenSpreadPx=${result.maxPerTokenSpreadPx} final=${JSON.stringify(result.heights)}`,
  ).toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
  expect(result.spreadPx).toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
});

test("per-token heights agree for fixed-chunk streams at 600px", async ({ page }) => {
  test.setTimeout(STREAM_SMOKE_TIMEOUT_MS);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const result = await page.evaluate(() =>
    window.__bench!.probeStreamHeights({
      tokenCount: 40,
      widthPx: 600,
      seed: 20261213,
      chunkMode: "fixed",
      fixedChunkSize: 4,
    }),
  );

  expect(result.tokenCount).toBe(40);
  expect(result.chunkMode).toBe("fixed");
  expect(
    result.maxPerTokenSpreadPx,
    `maxPerTokenSpreadPx=${result.maxPerTokenSpreadPx} final=${JSON.stringify(result.heights)}`,
  ).toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
});

test("per-token heights agree on narrow width with emergency word breaks", async ({ page }) => {
  test.setTimeout(STREAM_SMOKE_TIMEOUT_MS);
  await page.goto(PATH);
  await waitForBenchApi(page);

  // Explicit long-word BPE chunks at 50px force overflow-wrap:break-word cuts.
  const result = await page.evaluate(() =>
    window.__bench!.probeStreamHeights({
      widthPx: 50,
      seed: 20261213,
      chunkMode: "bpe-like",
      tokens: [
        "aaaa",
        "aaaa",
        "aaaa",
        "aaaa",
        "aaaa",
        " ",
        "bbbb",
        "bbbb",
        "bbbb",
        "bbbb",
        "\n",
        "cccc",
        "cccc",
        "cccc",
      ],
    }),
  );

  expect(result.tokenCount).toBe(14);
  expect(result.widthPx).toBe(50);
  // More than one line: emergency break / wrap actually fired.
  expect(result.heights.pretext).toBeGreaterThan(24);
  expect(
    result.maxPerTokenSpreadPx,
    `maxPerTokenSpreadPx=${result.maxPerTokenSpreadPx} series=${JSON.stringify(result.heightSeries)}`,
  ).toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
});
