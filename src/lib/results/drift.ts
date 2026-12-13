/**
 * GC / within-cell drift helpers for Exp 02 (AXV-527).
 *
 * Within-cell drift is already stored on each bulk cell as
 * `(summary.max - summary.min) / summary.p50` (see `cellDrift` in bulk-session).
 * This module formats that field for harness CLI output and analyzes
 * consecutive-run p50 drift across a campaign.
 *
 * Not Exp 01 canary drift, and not the cross-run CV used for the ±15% gate.
 */

import { median } from "./compare";
import { belowResolutionThresholdMs } from "./policy";

export type DriftCellLike = {
  key: string;
  strategy: string;
  scenario?: string;
  /**
   * Matches Zod looseObject page cells: `fixtureId` is required on stored
   * records; `paragraphCount` is bulk-only and may only appear via the index.
   */
  input?: { fixtureId?: string; paragraphCount?: number; [key: string]: unknown };
  nSamples: number;
  truncated?: boolean;
  didNotConverge?: boolean;
  stopReason?: "timed-budget" | "wall-cap";
  /** Absent on Exp 01 / older records; bulk cells store (max-min)/p50. */
  drift?: number | null;
  summary: { p50: number; min?: number; max?: number; n: number } | null;
  samples?: number[];
};

/** Flag consecutive-run abs delta % above this when the cell is above timer resolution. */
export const CONSECUTIVE_DRIFT_FLAG_PCT = 5;

/** Classify consecutive p50 values. */
export type DriftPattern =
  | "stable"
  | "monotonic-increase"
  | "monotonic-decrease"
  | "jitter"
  | "did-not-converge"
  | "n/a";

/** Relative change percent from a to b; null when a is 0 or either side is null. */
export function pctChange(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from === 0) return null;
  return ((to - from) / from) * 100;
}

/**
 * First-half vs second-half median of a sample array.
 * Returns null when there are fewer than 4 samples.
 */
export function halfSampleDrift(samples: number[]): {
  firstMedian: number;
  secondMedian: number;
  pctChange: number | null;
} | null {
  if (samples.length < 4) return null;
  const mid = Math.floor(samples.length / 2);
  const firstMedian = median(samples.slice(0, mid));
  const secondMedian = median(samples.slice(mid));
  return {
    firstMedian,
    secondMedian,
    pctChange: pctChange(firstMedian, secondMedian),
  };
}

/**
 * Classify consecutive p50 values. "stable" when the span is under 2% of the
 * median. Empty input is did-not-converge; a single value is n/a.
 */
export function classifyDriftPattern(p50s: Array<number | null>): DriftPattern {
  const valid = p50s.filter((v): v is number => v !== null && Number.isFinite(v));
  if (p50s.length > 0 && valid.length === 0) return "did-not-converge";
  if (valid.length < 2) return "n/a";

  const med = median(valid);
  const span = Math.max(...valid) - Math.min(...valid);
  const spanPct = med === 0 ? (span === 0 ? 0 : Infinity) : (span / med) * 100;
  if (spanPct < 2) return "stable";

  if (valid.length >= 3) {
    let rising = true;
    let falling = true;
    for (let i = 1; i < valid.length; i++) {
      if (!(valid[i]! > valid[i - 1]!)) rising = false;
      if (!(valid[i]! < valid[i - 1]!)) falling = false;
    }
    if (rising) return "monotonic-increase";
    if (falling) return "monotonic-decrease";
  }
  return "jitter";
}

export type BulkDriftLogLine = {
  key: string;
  strategy: string;
  nSamples: number;
  p50Ms: number | null;
  drift: number | null;
  didNotConverge: boolean;
  stopReason: string;
};

/** One log line per bulk cell, sorted by key. */
export function bulkDriftLogLines(cells: DriftCellLike[]): BulkDriftLogLine[] {
  return [...cells]
    .map((cell) => ({
      key: cell.key,
      strategy: cell.strategy,
      nSamples: cell.nSamples,
      p50Ms: cell.summary?.p50 ?? null,
      drift: cell.drift ?? null,
      didNotConverge: cell.didNotConverge === true,
      stopReason: cell.stopReason ?? "-",
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Tab-separated within-cell drift table for harness CLI output (AXV-527).
 * Covers every cell in the run (all four strategies when present).
 */
export function formatBulkDriftLog(
  cells: DriftCellLike[],
  header = "=== bulk cell drift (within-cell (max-min)/p50) ===",
): string {
  const lines = bulkDriftLogLines(cells);
  const rows = [
    header,
    "key\tn\tp50_ms\tdrift\tdnc\tstop",
    ...lines.map((line) =>
      [
        line.key,
        String(line.nSamples),
        line.p50Ms === null ? "-" : line.p50Ms.toFixed(3),
        line.drift === null ? "-" : line.drift.toFixed(3),
        String(line.didNotConverge),
        line.stopReason,
      ].join("\t"),
    ),
  ];
  return rows.join("\n");
}

export type ConsecutiveDriftRow = {
  browser: string;
  key: string;
  strategy: string;
  scenario: string;
  paragraphCount: number;
  /** Repeat labels in chronological order (e.g. r3, r1, r2). */
  repeatLabels: string[];
  /** Per-run p50 in ms, chronological by page.startedAt. */
  p50s: Array<number | null>;
  /** Delta % from run i-1 to run i in chronological order. */
  deltasPct: Array<number | null>;
  nSamples: number[];
  didNotConverge: boolean[];
  stopReasons: Array<string | null>;
  /** Stored within-cell drift per run. */
  withinCellDrift: Array<number | null>;
  /** First-half vs second-half median delta % per run (null when too few samples). */
  halfPct: Array<number | null>;
  pattern: DriftPattern;
  /** True when any consecutive abs delta % exceeds the flag threshold on an above-resolution cell. */
  flagged: boolean;
  flagReason?: string;
};

export type ConsecutiveDriftRunLike = {
  runId?: string;
  status?: string;
  host: { browser: { name: string } };
  page: {
    label?: string | null;
    startedAt?: string;
    env: { timerPrecisionMs: number };
    cells: DriftCellLike[];
  };
};

/** Numeric `:rN` suffix from a page label, or +Infinity when absent. */
export function repeatIndex(label: string | null | undefined): number {
  const match = label?.match(/:r(\d+)\b/);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

/** Display label `rN` from a page label, or `-` when absent. */
export function repeatLabel(label: string | null | undefined): string {
  const match = label?.match(/:r(\d+)\b/);
  return match ? `r${match[1]}` : "-";
}

function startedAtMs(startedAt: string | null | undefined): number | null {
  if (!startedAt) return null;
  const ms = Date.parse(startedAt);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Sort key for consecutive-run analysis: prefer page.startedAt ascending,
 * then `:rN` label, then runId. Label order alone is not execution order
 * (exp02-matrix-20261210 ran Chrome r3 before r1 before r2).
 */
export function compareRunsChronologically(
  a: ConsecutiveDriftRunLike,
  b: ConsecutiveDriftRunLike,
): number {
  const aMs = startedAtMs(a.page.startedAt);
  const bMs = startedAtMs(b.page.startedAt);
  if (aMs !== null && bMs !== null && aMs !== bMs) return aMs - bMs;
  if (aMs !== null && bMs === null) return -1;
  if (aMs === null && bMs !== null) return 1;

  const byRepeat = repeatIndex(a.page.label) - repeatIndex(b.page.label);
  if (byRepeat !== 0) return byRepeat;

  return (a.runId ?? "").localeCompare(b.runId ?? "");
}

function cellParagraphCount(cell: DriftCellLike): number | null {
  if (typeof cell.input?.paragraphCount === "number") return cell.input.paragraphCount;
  const match = cell.key.match(/-n(\d+)$/);
  return match ? Number(match[1]) : null;
}

/**
 * Consecutive-run p50 drift for one paragraph count across all strategies /
 * scenarios present in the campaign runs. Order is chronological by
 * `page.startedAt` (not by `:rN` label alone).
 */
export function consecutiveRunDrift(
  runs: ConsecutiveDriftRunLike[],
  opts: {
    paragraphCount?: number;
    flagPct?: number;
  } = {},
): ConsecutiveDriftRow[] {
  const paragraphCount = opts.paragraphCount ?? 10_000;
  const flagPct = opts.flagPct ?? CONSECUTIVE_DRIFT_FLAG_PCT;

  const byBrowser = new Map<string, ConsecutiveDriftRunLike[]>();
  for (const run of runs) {
    const name = run.host.browser.name;
    const list = byBrowser.get(name) ?? [];
    list.push(run);
    byBrowser.set(name, list);
  }
  for (const list of byBrowser.values()) {
    list.sort(compareRunsChronologically);
  }

  const keys = new Set<string>();
  for (const run of runs) {
    for (const cell of run.page.cells) {
      if (cellParagraphCount(cell) === paragraphCount) keys.add(cell.key);
    }
  }

  const rows: ConsecutiveDriftRow[] = [];
  for (const [browser, browserRuns] of [...byBrowser.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const timerPrecisionMs = Math.max(
      ...browserRuns.map((r) => r.page.env.timerPrecisionMs),
      0,
    );
    const threshold = belowResolutionThresholdMs(timerPrecisionMs);

    for (const key of [...keys].sort()) {
      const cells = browserRuns.map((run) => run.page.cells.find((c) => c.key === key) ?? null);
      const sample = cells.find((c) => c !== null);
      if (!sample) continue;

      const p50s = cells.map((c) => c?.summary?.p50 ?? null);
      const deltasPct: Array<number | null> = [];
      for (let i = 1; i < p50s.length; i++) {
        deltasPct.push(pctChange(p50s[i - 1]!, p50s[i]!));
      }

      const med = median(p50s.filter((v): v is number => v !== null));
      const aboveResolution = Number.isFinite(med) && med >= threshold;
      let flagged = false;
      let flagReason: string | undefined;
      for (const delta of deltasPct) {
        if (delta === null) continue;
        if (aboveResolution && Math.abs(delta) > flagPct) {
          flagged = true;
          flagReason = `consecutive abs delta % ${Math.abs(delta).toFixed(1)} exceeds ${flagPct}`;
          break;
        }
      }

      const pattern = classifyDriftPattern(p50s);
      rows.push({
        browser,
        key,
        strategy: sample.strategy,
        scenario: sample.scenario ?? "unknown",
        paragraphCount,
        repeatLabels: browserRuns.map((run) => repeatLabel(run.page.label)),
        p50s,
        deltasPct,
        nSamples: cells.map((c) => c?.nSamples ?? 0),
        didNotConverge: cells.map((c) => c?.didNotConverge === true),
        stopReasons: cells.map((c) => c?.stopReason ?? null),
        withinCellDrift: cells.map((c) => c?.drift ?? null),
        halfPct: cells.map((c) => {
          if (!c?.samples) return null;
          return halfSampleDrift(c.samples)?.pctChange ?? null;
        }),
        pattern,
        flagged,
        flagReason,
      });
    }
  }

  return rows;
}

export type StrategyGapRow = {
  browser: string;
  scenario: string;
  slower: string;
  faster: string;
  gapMs: number;
  slowerSpanMs: number;
  fasterSpanMs: number;
  /** True when the sum of cross-run spans meets or exceeds the strategy gap. */
  overlaps: boolean;
};

/**
 * Whether cross-run p50 span at a fixed N overlaps the gap between neighboring
 * strategies (publication blocker when true). Only strategies with at least
 * one measured p50 participate.
 */
export function strategyGapOverlaps(rows: ConsecutiveDriftRow[]): StrategyGapRow[] {
  const out: StrategyGapRow[] = [];
  const byGroup = new Map<string, ConsecutiveDriftRow[]>();
  for (const row of rows) {
    const id = `${row.browser}\0${row.scenario}`;
    const list = byGroup.get(id) ?? [];
    list.push(row);
    byGroup.set(id, list);
  }

  for (const group of byGroup.values()) {
    const withMedian = group
      .map((row) => {
        const vals = row.p50s.filter((v): v is number => v !== null);
        if (vals.length === 0) return null;
        return {
          row,
          median: median(vals),
          span: Math.max(...vals) - Math.min(...vals),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.median - b.median);

    for (let i = 0; i < withMedian.length - 1; i++) {
      const faster = withMedian[i]!;
      const slower = withMedian[i + 1]!;
      const gapMs = slower.median - faster.median;
      const overlaps = faster.span + slower.span >= gapMs;
      out.push({
        browser: faster.row.browser,
        scenario: faster.row.scenario,
        faster: faster.row.strategy,
        slower: slower.row.strategy,
        gapMs,
        fasterSpanMs: faster.span,
        slowerSpanMs: slower.span,
        overlaps,
      });
    }
  }
  return out;
}

/** Strategies present in a browser/scenario group that have no measured p50. */
export function missingMeasuredStrategies(rows: ConsecutiveDriftRow[]): Array<{
  browser: string;
  scenario: string;
  missing: string[];
  measured: string[];
}> {
  const byGroup = new Map<string, ConsecutiveDriftRow[]>();
  for (const row of rows) {
    const id = `${row.browser}\0${row.scenario}`;
    const list = byGroup.get(id) ?? [];
    list.push(row);
    byGroup.set(id, list);
  }

  const out: Array<{
    browser: string;
    scenario: string;
    missing: string[];
    measured: string[];
  }> = [];
  for (const group of byGroup.values()) {
    const measured = group
      .filter((r) => r.p50s.some((v) => v !== null))
      .map((r) => r.strategy);
    const missing = group
      .filter((r) => r.p50s.every((v) => v === null))
      .map((r) => r.strategy);
    if (missing.length === 0) continue;
    out.push({
      browser: group[0]!.browser,
      scenario: group[0]!.scenario,
      missing,
      measured,
    });
  }
  return out;
}

export type DriftPublicationVerdict =
  | {
      kind: "cleared";
      overlaps: number;
      message: string;
    }
  | {
      kind: "blocked";
      overlaps: number;
      message: string;
    }
  | {
      kind: "insufficient";
      reason:
        | "rejected-only"
        | "no-matching-cells"
        | "insufficient-repeats";
      message: string;
    };

export type DriftPublicationInput = {
  /** All selected run records (accepted and/or rejected). */
  selectedRuns: Array<{ status?: string; host: { browser: { name: string } } }>;
  /** Runs actually analyzed for consecutive drift. */
  analyzedRuns: Array<{ status?: string; host: { browser: { name: string } } }>;
  paragraphCount: number;
  rows: ConsecutiveDriftRow[];
  gaps: StrategyGapRow[];
};

/**
 * Gate publication-clearance wording for `pnpm results:drift`.
 * Never reports "no publication blocker" without accepted runs, matching
 * cells at `--n`, and at least two repeats per browser that contributes rows.
 */
export function driftPublicationVerdict(input: DriftPublicationInput): DriftPublicationVerdict {
  const { selectedRuns, analyzedRuns, paragraphCount, rows, gaps } = input;

  const selectedAccepted = selectedRuns.filter((r) => r.status === "accepted");
  const selectedRejected = selectedRuns.filter((r) => r.status === "rejected");
  const analyzedAllRejected =
    analyzedRuns.length > 0 && analyzedRuns.every((r) => r.status === "rejected");

  if (analyzedAllRejected || (selectedAccepted.length === 0 && selectedRejected.length > 0)) {
    return {
      kind: "insufficient",
      reason: "rejected-only",
      message:
        `Diagnostic only: selection has ${selectedRejected.length} rejected run(s) and ` +
        `no accepted runs. Rejected runs cannot clear publication checks.`,
    };
  }

  if (rows.length === 0) {
    return {
      kind: "insufficient",
      reason: "no-matching-cells",
      message:
        `Insufficient data: no cells match --n ${paragraphCount} in the analyzed runs. ` +
        `Cannot evaluate strategy-gap overlap or clear publication checks.`,
    };
  }

  const repeatsByBrowser = new Map<string, number>();
  for (const run of analyzedRuns) {
    const name = run.host.browser.name;
    repeatsByBrowser.set(name, (repeatsByBrowser.get(name) ?? 0) + 1);
  }
  const browsersInRows = [...new Set(rows.map((r) => r.browser))];
  const shortBrowsers = browsersInRows.filter((b) => (repeatsByBrowser.get(b) ?? 0) < 2);
  if (shortBrowsers.length > 0) {
    return {
      kind: "insufficient",
      reason: "insufficient-repeats",
      message:
        `Insufficient data: need at least 2 repeats per browser for cross-run drift ` +
        `and strategy-gap checks. Short browsers: ${shortBrowsers
          .map((b) => `${b} (${repeatsByBrowser.get(b) ?? 0})`)
          .join(", ")}. Not a publication clearance.`,
    };
  }

  const overlaps = gaps.filter((g) => g.overlaps).length;
  if (overlaps > 0) {
    return {
      kind: "blocked",
      overlaps,
      message: `PUBLICATION BLOCKER: ${overlaps} strategy-gap overlap(s).`,
    };
  }
  return {
    kind: "cleared",
    overlaps: 0,
    message: "No strategy-gap overlaps (no publication blocker from cross-run span).",
  };
}
