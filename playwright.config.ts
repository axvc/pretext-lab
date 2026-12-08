import { defineConfig, devices } from "@playwright/test";

/** Dedicated local preview port for the e2e webServer (override with PORT). */
const PORT = Number(process.env.PORT ?? 4398);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

/** One worker: timing-sensitive pages must not run in parallel. */
const WORKERS = 1;
/** One retry in CI only; local runs fail fast. */
const CI_RETRIES = 1;
/** 2 min per test: a full __bench run in Firefox can take ~60 s. */
const TEST_TIMEOUT_MS = 120_000;
/** 15 s for assertions (hydration and attribute waits). */
const EXPECT_TIMEOUT_MS = 15_000;
/** 3 min to build the site and start the preview server. */
const WEBSERVER_TIMEOUT_MS = 180_000;

export default defineConfig({
  testDir: "./e2e",
  // Timing-sensitive pages: one worker, one page at a time.
  fullyParallel: false,
  workers: WORKERS,
  retries: process.env.CI ? CI_RETRIES : 0,
  timeout: TEST_TIMEOUT_MS,
  expect: { timeout: EXPECT_TIMEOUT_MS },
  forbidOnly: !!process.env.CI,
  reporter: [
    ["list"],
    ["json", { outputFile: "results/local/playwright-report.json" }],
    // HTML report for CI failure artifacts (open: "never" keeps local runs quiet).
    ["html", { open: "never", outputFolder: "playwright-report" }],
  ],
  use: { baseURL: BASE_URL, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    // Engine smoke only. Playwright WebKit is not Safari. Needs system libraries (CI installs them).
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    // Optional, for machines with Google Chrome installed. Not part of the e2e scripts.
    { name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome" } },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `pnpm build && pnpm preview --port ${PORT}`,
        url: `http://localhost:${PORT}`,
        reuseExistingServer: !process.env.CI,
        timeout: WEBSERVER_TIMEOUT_MS,
      },
});
