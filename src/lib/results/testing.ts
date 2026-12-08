import { buildPageRunRecord, type PageRunRecord } from "../bench/record";
import type { CellResult } from "../bench/session";
import { policySummary } from "./policy";
import { wrapPageRecord } from "./store";
import type { RunRecord } from "./schema";

const rawSummary = (p50: number, n: number) => ({
  p50,
  p95: p50 * 1.1,
  p99: p50 * 1.2,
  mean: p50,
  stdDev: p50 * 0.05,
  min: p50 * 0.9,
  max: p50 * 1.3,
  n,
});

export function cell(
  strategy: CellResult["strategy"],
  length: number,
  p50: number,
  n = 1000,
  truncated = false,
): CellResult {
  return {
    key: `${strategy}-${length}`,
    strategy,
    length,
    setupMs: 0,
    batchSize: 1000,
    samples: Array.from({ length: n }, () => p50),
    nSamples: n,
    truncated,
    summary: policySummary(rawSummary(p50, n), truncated),
    error: null,
  };
}

export function pageRecord(
  cells: CellResult[] = [cell("dom", 100, 0.2), cell("pretext", 100, 0.002)],
): PageRunRecord {
  return buildPageRunRecord({
    experiment: "01-single-measurement",
    startedAt: new Date("2026-12-14T23:15:08Z"),
    finishedAt: new Date("2026-12-14T23:17:41Z"),
    env: {
      userAgent: "UA",
      browserName: "Safari",
      timerPrecisionMs: 1,
      crossOriginIsolated: false,
      devicePixelRatio: 2,
      hardwareConcurrency: 10,
    },
    config: {
      lengths: [100],
      strategies: ["dom", "pretext"],
      containerWidthPx: 600,
      warmup: 500,
      iterations: 1000,
    },
    cells,
  });
}

export function runRecord(
  over: Partial<Parameters<typeof wrapPageRecord>[0]> & { page?: PageRunRecord } = {},
): RunRecord {
  return wrapPageRecord({
    page: over.page ?? pageRecord(),
    kind: over.kind ?? "benchmark",
    host: over.host ?? {
      machine: { label: "Mac mini M4" },
      os: { name: "macOS", version: "26.3" },
      browser: { name: "Safari", version: "26.3", channel: "stock", headless: false },
      devtools: "closed",
      idleGate: { status: "passed", rules: ["loadavg1<1.0"] },
      font: {
        requested: "Inter",
        resolved: true,
        source: "self-hosted",
        version: "4.1",
        sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
        widths: { inter: 201.7, serif: 185.9, sans: 193.7, mono: 173.4 },
      },
    },
    build: over.build ?? {
      gitSha: "ca09ce5aaaaaaa",
      gitDirty: false,
      branch: "main",
      buildMode: "prod",
      pretextVersion: "1.0.0",
      url: "http://localhost:4321/",
    },
    canary: over.canary ?? { cell: "pretext-100", startP50: 0.002, endP50: 0.00203 },
    campaignId: over.campaignId ?? "exp01-addendum-2026-12",
    notes: over.notes ?? "",
  });
}
