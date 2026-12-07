import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

const PATH = "/experiments/01-single-measurement";

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

test("__bench.run returns finite numbers and raw samples for every strategy", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto(PATH);
  await waitForBenchApi(page);

  const record = await page.evaluate(() =>
    window.__bench!.run({ lengths: [10, 100], warmup: 20, iterations: 20, label: "e2e" }),
  );

  expect(record.schemaVersion).toBe(1);
  expect(record.label).toBe("e2e");
  expect(record.cells).toHaveLength(6);
  expect(record.config.strategyOrder).toEqual(["dom", "canvas", "pretext"]);
  expect(record.fixtures.map((f) => f.id)).toEqual(["lorem-single@10", "lorem-single@100"]);
  for (const cell of record.cells) {
    expect(cell.error).toBeNull();
    expect(cell.samples).toHaveLength(20);
    expect(cell.nSamples).toBe(20);
    expect(cell.truncated).toBe(false);
    // 0 is legal for very fast cells in browsers with coarse timers (Firefox, Safari).
    expect(Number.isFinite(cell.summary!.p50) && cell.summary!.p50 >= 0).toBe(true);
  }
  for (const cell of record.cells.filter((c) => c.strategy === "dom")) {
    expect(cell.summary!.p50).toBeGreaterThan(0);
  }
  expect(await page.evaluate(() => window.__bench!.status)).toBe("done");
  expect(errors).toEqual([]);
});

test("UI table shows the same p50 as the record", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  const record = await page.evaluate(() =>
    window.__bench!.run({ lengths: [100], warmup: 20, iterations: 20 }),
  );
  await page.getByRole("button", { name: "100", exact: true }).click();
  for (const cell of record.cells) {
    const row = page.getByTestId(`cell-${cell.strategy}-100`);
    await expect(row).toHaveAttribute("data-state", "done");
    await expect(row).toContainText(`${(cell.summary!.p50 * 1000).toFixed(2)} µs`);
  }
});

test("Pretext rejects an unusable font with RangeError and other cells survive", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  const record = await page.evaluate(() =>
    window.__bench!.run({ lengths: [10], font: "16px", warmup: 1, iterations: 1, batchSize: 1 }),
  );
  const byStrategy = Object.fromEntries(record.cells.map((c) => [c.strategy, c]));
  expect(byStrategy.pretext!.summary).toBeNull();
  expect(byStrategy.pretext!.error?.name).toBe("RangeError");
  expect(byStrategy.pretext!.error?.message).toContain("Pretext rejected font");
  expect(byStrategy.dom!.error).toBeNull();
  expect(byStrategy.canvas!.error).toBeNull();
});

test("a time-capped cell reports truncated and a smaller nSamples", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  const record = await page.evaluate(() =>
    window.__bench!.run({
      lengths: [5000],
      strategies: ["dom"],
      warmup: 1,
      iterations: 1000,
      batchSize: 1000,
      maxDurationMs: 100,
    }),
  );
  const cell = record.cells[0]!;
  expect(cell.truncated).toBe(true);
  expect(cell.nSamples).toBeLessThan(1000);
  expect(cell.samples).toHaveLength(cell.nSamples);
});

test("?auto=1 runs the configured cells in the given order and resolves whenDone", async ({ page }) => {
  await page.goto(`${PATH}?auto=1&lengths=10&strategies=pretext,dom&warmup=10&iterations=10&label=auto`);
  await waitForBenchApi(page);
  const record = await page.evaluate(() => window.__bench!.whenDone());
  expect(record.cells.map((c) => c.key)).toEqual(["pretext-10", "dom-10"]);
  expect(record.label).toBe("auto");
  await expect(page.getByTestId("bench")).toHaveAttribute("data-bench-status", "done");
});

/** 1.5 s grace: without ?auto=1 the runner must stay idle. */
const NO_AUTO_RUN_WAIT_MS = 1500;

test("without ?auto=1 nothing runs by itself", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  await page.waitForTimeout(NO_AUTO_RUN_WAIT_MS);
  expect(await page.evaluate(() => window.__bench!.status)).toBe("idle");
});

test("a second run is rejected while one is in progress", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  const message = await page.evaluate(async () => {
    const api = window.__bench!;
    const first = api.run({ lengths: [1000], strategies: ["dom"], warmup: 5, iterations: 50, batchSize: 100 });
    let text = "";
    try {
      await api.run();
    } catch (error) {
      text = (error as Error).message;
    }
    await first;
    return text;
  });
  expect(message).toMatch(/already in progress/);
});
