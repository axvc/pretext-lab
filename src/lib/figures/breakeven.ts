/**
 * Crossings between Pretext and a baseline series over a measured N grid.
 * Interpolation is log-linear in N (and in cost via log of each series).
 */

export interface CrossingSeriesPoint {
  n: number;
  /** Positive cost; null marks a gap. */
  value: number | null;
}

export interface Crossing {
  /** Interpolated N between adjacent measured points. */
  n: number;
  direction: "pretext-below" | "pretext-above";
}

/**
 * Shared comparable N values (both series positive) and N values present in
 * either series but excluded because a cell is missing, null, or non-positive.
 */
export interface SharedNCoverage {
  sharedNs: number[];
  excludedNs: number[];
}

export type CrossingResult =
  | { kind: "crossings"; crossings: Crossing[] }
  | ({ kind: "pretext-lower-everywhere" } & SharedNCoverage)
  | ({ kind: "pretext-higher-everywhere" } & SharedNCoverage)
  | { kind: "undefined"; reason: "gap" };

/** Format shared ok N as `N=10..1000` when spanning multiple values. */
export function formatSharedNSpan(sharedNs: readonly number[]): string {
  if (sharedNs.length === 0) return "N=(none)";
  const sorted = [...sharedNs].sort((a, b) => a - b);
  const first = sorted[0]!;
  if (sorted.length === 1) return `N=${first}`;
  const last = sorted[sorted.length - 1]!;
  return `N=${first}..${last}`;
}

function formatExcludedNs(excludedNs: readonly number[]): string {
  return [...excludedNs]
    .sort((a, b) => a - b)
    .map((n) => String(n))
    .join(", ");
}

function byN(points: readonly CrossingSeriesPoint[]): Map<number, number | null> {
  const map = new Map<number, number | null>();
  for (const point of points) {
    map.set(point.n, point.value);
  }
  return map;
}

/** Coarse rounding for interpolated crossing labels (about two significant digits). */
const CROSSING_N_LARGE_THRESHOLD = 1000;
const CROSSING_N_LARGE_STEP = 100;
const CROSSING_N_MID_THRESHOLD = 100;
const CROSSING_N_MID_STEP = 10;

/**
 * Round an interpolated N to about two significant digits (no hedge word).
 */
export function roundCrossingN(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return String(n);
  if (n >= CROSSING_N_LARGE_THRESHOLD) {
    return String(Math.round(n / CROSSING_N_LARGE_STEP) * CROSSING_N_LARGE_STEP);
  }
  if (n >= CROSSING_N_MID_THRESHOLD) {
    return String(Math.round(n / CROSSING_N_MID_STEP) * CROSSING_N_MID_STEP);
  }
  return String(Math.round(n));
}

/** Chart label hedge: "~290". Captions should use "around 290" via roundCrossingN. */
export function formatCrossingN(n: number): string {
  return `~${roundCrossingN(n)}`;
}

/**
 * Qualify an everywhere claim to the shared ok N span, and note excluded cells.
 */
function everywhereCoverageNote(
  browser: string,
  baseline: string,
  relation: "at or below" | "above",
  coverage: SharedNCoverage,
): string {
  const span = formatSharedNSpan(coverage.sharedNs);
  const head =
    relation === "at or below"
      ? `${browser}: pretext is at or below ${baseline} on every shared ok N (${span})`
      : `${browser}: pretext stays above ${baseline} on every shared ok N (${span})`;
  if (coverage.excludedNs.length === 0) {
    return `${head}.`;
  }
  return `${head}; no shared valid sample at N=${formatExcludedNs(coverage.excludedNs)}.`;
}

/**
 * Plain-English notes for a CrossingResult. Chart markers stay limited to
 * pretext-below; pretext-above is caption-only (no fabricated point).
 * Everywhere claims are scoped to shared valid N, not the full measured grid.
 */
export function notesForCrossingResult(
  browser: string,
  baseline: string,
  result: CrossingResult,
): string[] {
  if (result.kind === "pretext-lower-everywhere") {
    return [
      everywhereCoverageNote(browser, baseline, "at or below", result),
    ];
  }
  if (result.kind === "pretext-higher-everywhere") {
    return [everywhereCoverageNote(browser, baseline, "above", result)];
  }
  if (result.kind === "undefined") {
    return [
      `${browser}: crossing vs ${baseline} is undefined in this matrix (gap in the compared series).`,
    ];
  }

  const notes: string[] = [];
  const below = result.crossings.filter((c) => c.direction === "pretext-below");
  const above = result.crossings.filter((c) => c.direction === "pretext-above");
  if (below.length > 0) {
    const parts = below.map((c) => roundCrossingN(c.n)).join(", ");
    notes.push(
      `${browser}: pretext crosses below ${baseline} around ${parts} (log-linear between measured N).`,
    );
  }
  if (above.length > 0) {
    const parts = above.map((c) => roundCrossingN(c.n)).join(", ");
    notes.push(
      `${browser}: pretext crosses above ${baseline} around ${parts} (log-linear between measured N).`,
    );
  }
  return notes;
}

/**
 * Find where the Pretext series crosses a baseline over shared measured N values.
 * Segments that touch a gap are skipped; if every comparable segment is missing
 * because of a gap and no comparable ok pairs remain, the result is undefined.
 */
export function findCrossings(
  pretext: readonly CrossingSeriesPoint[],
  baseline: readonly CrossingSeriesPoint[],
): CrossingResult {
  const pretextByN = byN(pretext);
  const baselineByN = byN(baseline);
  const ns = [
    ...new Set([...pretextByN.keys(), ...baselineByN.keys()]),
  ].sort((a, b) => a - b);

  if (ns.length === 0) {
    return { kind: "undefined", reason: "gap" };
  }

  type Signed = { n: number; d: number; pretext: number; baseline: number };
  const signed: Signed[] = [];
  const excludedNs: number[] = [];
  let sawGapPair = false;

  for (const n of ns) {
    const p = pretextByN.get(n);
    const b = baselineByN.get(n);
    if (p === undefined || b === undefined || p === null || b === null || p <= 0 || b <= 0) {
      excludedNs.push(n);
      if (
        (p === null || b === null) &&
        pretextByN.has(n) &&
        baselineByN.has(n)
      ) {
        sawGapPair = true;
      }
      continue;
    }
    signed.push({
      n,
      d: Math.log(p) - Math.log(b),
      pretext: p,
      baseline: b,
    });
  }

  const sharedNs = signed.map((s) => s.n);
  const coverage: SharedNCoverage = { sharedNs, excludedNs };

  if (signed.length === 0) {
    return { kind: "undefined", reason: "gap" };
  }

  const crossings: Crossing[] = [];
  let comparableSegments = 0;
  let gapSkippedSegments = 0;

  for (let i = 0; i < ns.length - 1; i++) {
    const n0 = ns[i];
    const n1 = ns[i + 1];
    if (n0 === undefined || n1 === undefined) continue;

    const p0 = pretextByN.get(n0);
    const p1 = pretextByN.get(n1);
    const b0 = baselineByN.get(n0);
    const b1 = baselineByN.get(n1);

    const leftOk =
      p0 !== undefined &&
      p0 !== null &&
      p0 > 0 &&
      b0 !== undefined &&
      b0 !== null &&
      b0 > 0;
    const rightOk =
      p1 !== undefined &&
      p1 !== null &&
      p1 > 0 &&
      b1 !== undefined &&
      b1 !== null &&
      b1 > 0;

    if (!leftOk || !rightOk) {
      if (pretextByN.has(n0) && baselineByN.has(n0) && pretextByN.has(n1) && baselineByN.has(n1)) {
        gapSkippedSegments += 1;
      }
      continue;
    }

    comparableSegments += 1;
    const d0 = Math.log(p0) - Math.log(b0);
    const d1 = Math.log(p1) - Math.log(b1);

    // Only a strict sign change counts as a crossing. Touching equality without
    // changing side (common when two series meet within rounding) is not one.
    if (d0 === 0 || d1 === 0 || d0 * d1 > 0) {
      continue;
    }

    const t = d0 / (d0 - d1);
    const logN = Math.log(n0) + t * (Math.log(n1) - Math.log(n0));
    const nCross = Math.exp(logN);
    crossings.push({
      n: nCross,
      direction: d0 > 0 ? "pretext-below" : "pretext-above",
    });
  }

  if (crossings.length > 0) {
    return { kind: "crossings", crossings };
  }

  if (comparableSegments === 0 && (gapSkippedSegments > 0 || sawGapPair)) {
    return { kind: "undefined", reason: "gap" };
  }

  const allLower = signed.every((s) => s.d <= 0);
  const allHigher = signed.every((s) => s.d >= 0);

  if (allLower) return { kind: "pretext-lower-everywhere", ...coverage };
  if (allHigher) return { kind: "pretext-higher-everywhere", ...coverage };

  return { kind: "undefined", reason: "gap" };
}
