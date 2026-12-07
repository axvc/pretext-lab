import type { Page } from "@playwright/test";

// Google Fonts is blocked in tests, so runs do not depend on the network.
const BLOCKED = /fonts\.(googleapis|gstatic)\.com/;

export async function blockFonts(page: Page): Promise<void> {
  await page.route(BLOCKED, (route) => route.abort());
}

/** Console errors and uncaught page errors. Aborted font requests are filtered by URL, not by text. */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !BLOCKED.test(message.location().url)) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

/** The island hydrates after `load`. Always wait for the API before calling it. */
export async function waitForBenchApi(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__bench !== undefined);
}
