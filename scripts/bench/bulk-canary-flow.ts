/**
 * Bulk canary bookends for the Mac runner (AXV-764).
 *
 * Start and end canaries must share the same clean page context so drift
 * measures the machine, not leftover DOM / GC pressure from the matrix.
 */

export type BulkCanaryBookendPhase =
  | "fresh-before-start"
  | "canary-start"
  | "main"
  | "fresh-before-end"
  | "canary-end";

/**
 * Ordered phases for one bulk slot's canary bookends.
 * Both canaries are preceded by an identical fresh-page prep.
 */
export function bulkCanaryBookendPhases(): readonly BulkCanaryBookendPhase[] {
  return [
    "fresh-before-start",
    "canary-start",
    "main",
    "fresh-before-end",
    "canary-end",
  ] as const;
}

export type FreshBenchPageBrowser = {
  url: (pageUrl: string) => Promise<unknown>;
};

export type OpenFreshBenchPageDeps<TBrowser extends FreshBenchPageBrowser, TFont> = {
  waitForBenchApi: (browser: TBrowser, deadlineMs: number) => Promise<void>;
  probeFont: (browser: TBrowser) => Promise<TFont>;
  apiDeadlineMs?: number;
};

/**
 * Navigate to the bench page, wait for window.__bench, then probe fonts.
 * Used before start and end bulk canaries so both see a clean document.
 */
export async function openFreshBenchPage<TBrowser extends FreshBenchPageBrowser, TFont>(
  browser: TBrowser,
  pageUrl: string,
  deps: OpenFreshBenchPageDeps<TBrowser, TFont>,
): Promise<TFont> {
  await browser.url(pageUrl);
  await deps.waitForBenchApi(browser, deps.apiDeadlineMs ?? 30_000);
  return deps.probeFont(browser);
}

/**
 * Run bulk work between identical fresh-page canary bookends.
 * Callers supply the real WebDriver / canary / main operations.
 */
export async function runBulkCanaryBookends<TStart, TPage, TEnd>(ops: {
  openFresh: () => Promise<void>;
  runStartCanary: () => Promise<TStart>;
  runMain: () => Promise<TPage>;
  runEndCanary: () => Promise<TEnd>;
}): Promise<{ start: TStart; page: TPage; end: TEnd }> {
  await ops.openFresh();
  const start = await ops.runStartCanary();
  const page = await ops.runMain();
  await ops.openFresh();
  const end = await ops.runEndCanary();
  return { start, page, end };
}
