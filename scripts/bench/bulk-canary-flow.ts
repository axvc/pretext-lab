/**
 * Bulk canary bookends for the Mac runner (AXV-764).
 *
 * Start and end canaries must share the same clean page context so drift
 * measures the machine, not leftover DOM / GC pressure from the matrix.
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
 * Both canaries are preceded by an identical fresh-page prep.
 * AXV-767: main also gets a fresh page so budget estimate / timed cells do not
 * inherit leftover state from the (now heavier, primed) start canary.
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
  // Fresh page before main: start canary (primer + calibration) must not leave
  // the document in a state where estimateBulkBudgets awaits forever (AXV-767).
  await ops.openFresh();
  const page = await ops.runMain();
  await ops.openFresh();
  const end = await ops.runEndCanary();
  return { start, page, end };
}

/** Validate a bulk canary page result after WebDriver round-trip (AXV-767). */
export function assertBulkCanaryPageResult(canary: {
  cell?: unknown;
  p50?: unknown;
  canaryBatchSize?: unknown;
  primerCalls?: unknown;
  primerP50?: unknown;
}): asserts canary is {
  cell: string;
  p50: number;
  canaryBatchSize: number;
  primerCalls: number;
  primerP50: number;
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
  const primerCalls = canary.primerCalls;
  const primerP50 = canary.primerP50;
  if (!(typeof primerCalls === "number" && primerCalls >= 1) || !(typeof primerP50 === "number" && primerP50 > 0)) {
    throw new Error(
      `bulk canary primer missing or invalid ` +
        `(primerCalls=${String(primerCalls)}, primerP50=${String(primerP50)}); cell=${cell}`,
    );
  }
}
