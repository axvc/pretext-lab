import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { blockFonts, collectConsoleErrors, waitForBenchApi } from "./helpers";

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
});

const PAGES = ["/", "/experiments/01-single-measurement", "/methodology", "/probes/pretext-feasibility"];

for (const path of PAGES) {
  test(`${path} loads without console errors`, async ({ page }) => {
    const errors = collectConsoleErrors(page);
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
  });
}

test("Exp 01 page shows the runner and it is ready", async ({ page }) => {
  await page.goto("/experiments/01-single-measurement");
  await expect(page.getByTestId("bench")).toBeVisible();
  await waitForBenchApi(page);
  await expect(page.getByTestId("bench")).toHaveAttribute("data-bench-status", "idle");
  await expect(page.getByRole("button", { name: "[ Run benchmark ]" })).toBeEnabled();
});

test("production build hides the probe and follows the draft status of Exp 02", async ({ page, request }) => {
  await page.goto("/probes/pretext-feasibility");
  await expect(page.getByText("Probe unavailable in production builds.")).toBeVisible();
  await expect(page.locator("#probe-run")).toHaveCount(0);

  // Expected status comes from frontmatter, so publishing Exp 02 later does not break this test.
  const mdx = readFileSync("src/content/experiments/02-bulk/index.mdx", "utf8");
  // ^        start of a line (with /m), so we hit the YAML frontmatter field, not body text
  // status:  literal key
  // \s*      optional spaces after the colon
  // (\w+)    capture the value (draft, published, ...)
  // /m       multiline so ^ matches each line; first match is the frontmatter field
  const FRONTMATTER_STATUS_RE = /^status:\s*(\w+)/m;
  const status = FRONTMATTER_STATUS_RE.exec(mdx)?.[1];
  expect(status).toBeDefined();
  const response = await request.get("/experiments/02-bulk");
  expect(response.status()).toBe(status === "draft" ? 404 : 200);
});

/** 90 s: UI run of three strategies at length 10 can be slow in Firefox. */
const UI_RUN_DONE_TIMEOUT_MS = 90_000;

test("Exp 01 UI produces finite numbers for dom, canvas and pretext (10 chars)", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto("/experiments/01-single-measurement");
  await waitForBenchApi(page);
  await page.getByRole("button", { name: "10", exact: true }).click();
  await page.getByRole("button", { name: "[ Run benchmark ]" }).click();
  await expect(page.getByTestId("bench")).toHaveAttribute("data-bench-status", "done", {
    timeout: UI_RUN_DONE_TIMEOUT_MS,
  });

  for (const strategy of ["dom", "canvas", "pretext"]) {
    const row = page.getByTestId(`cell-${strategy}-10`);
    await expect(row).toHaveAttribute("data-state", "done");
    const values = [...(await row.innerText()).matchAll(/(\d+\.\d+) µs/g)].map((m) => Number(m[1]));
    expect(values).toHaveLength(3); // p50, p95, p99
    for (const value of values) expect(Number.isFinite(value) && value >= 0).toBe(true);
  }
  await expect(page.getByTestId("bench-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});
