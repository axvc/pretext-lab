/**
 * Bulk canary bookends for the Mac runner (AXV-764 / AXV-767).
 *
 * Start and end canaries must share the same clean page context so drift
 * measures the machine, not leftover DOM / GC pressure from the matrix.
 * Main work also gets a fresh page after the start canary so budget estimate
 * and timed cells do not inherit canary page state (AXV-767 hang fix).
 */

export type BulkCanaryBookendPhase =
  | "fresh-before-start"
  | "canary-start"
  | "fresh-before-main"
  | "main"
  | "fresh-before-end"
  | "canary-end";

/**
 * Ordered phases for one bulk slot's canary bookends.
 * Start canary, main, and end canary are each preceded by a fresh-page prep.
 */
export function bulkCanaryBookendPhases(): readonly BulkCanaryBookendPhase[] {
  return [
    "fresh-before-start",
    "canary-start",
    "fresh-before-main",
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
 * Used before start canary, main, and end canary so each sees a clean document.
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
  // Fresh page before main: start canary must not leave the document in a state
  // where estimateBulkBudgets awaits forever (AXV-767 Safari hang).
  await ops.openFresh();
  const page = await ops.runMain();
  await ops.openFresh();
  const end = await ops.runEndCanary();
  return { start, page, end };
}

/** Validate a bulk canary page result after WebDriver round-trip. */
export function assertBulkCanaryPageResult(canary: {
  cell?: unknown;
  p50?: unknown;
  canaryBatchSize?: unknown;
}): asserts canary is {
  cell: string;
  p50: number;
  canaryBatchSize: number;
} {
  const cell = canary.cell;
  const p50 = canary.p50;
  const batch = canary.canaryBatchSize;
  if (typeof cell !== "string" || cell.length < 1) {
    throw new Error(`bulk canary cell missing or invalid (cell=${String(cell)})`);
  }
  if (!(typeof p50 === "number" && p50 > 0)) {
    throw new Error(
      `bulk canary p50 must be >0 (got ${String(p50)}); cell=${cell} batch=${String(batch)}`,
    );
  }
}
