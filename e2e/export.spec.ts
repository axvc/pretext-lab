import { readFile } from "node:fs/promises";
import { expect, test, type Download } from "@playwright/test";
import { parsePageRunRecord } from "../src/lib/results/schema";
import { blockFonts, waitForBenchApi } from "./helpers";

const PATH = "/experiments/01-single-measurement";

async function readDownload(download: Download) {
  return JSON.parse(await readFile((await download.path())!, "utf8"));
}

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

test("export controls are absent by default", async ({ page }) => {
  await page.goto(PATH);
  await waitForBenchApi(page);
  await page.evaluate(() => window.__bench!.run({ lengths: [10], warmup: 5, iterations: 5 }));
  await expect(page.getByTestId("run-export")).toHaveCount(0);
});

test("?export=1 downloads one valid page record for the run and for one cell", async ({ page }) => {
  await page.goto(`${PATH}?export=1`);
  await waitForBenchApi(page);
  await page.evaluate(() => window.__bench!.run({ lengths: [10], warmup: 5, iterations: 5 }));

  const wholeDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "[ Download JSON ]" }).click();
  const run = await readDownload(await wholeDownload);
  // The real browser output must satisfy the store schema.
  expect(parsePageRunRecord(run)).toMatchObject({ ok: true });
  expect(run.schemaVersion).toBe(1);
  expect(run.cells).toHaveLength(3);
  expect(run.env.userAgent).toBeTruthy();

  await page.getByLabel("Export").selectOption("pretext-10");
  const cellDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "[ Download JSON ]" }).click();
  const cell = await readDownload(await cellDownload);
  expect(cell.cells.map((c: { key: string }) => c.key)).toEqual(["pretext-10"]);
  expect(cell.fixtures).toHaveLength(1);
  expect(parsePageRunRecord(cell)).toMatchObject({ ok: true });
});
