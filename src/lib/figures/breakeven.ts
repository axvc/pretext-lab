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

export type CrossingResult =
  | { kind: "crossings"; crossings: Crossing[] }
  | { kind: "pretext-lower-everywhere" }
  | { kind: "pretext-higher-everywhere" }
  | { kind: "undefined"; reason: "gap" };

function byN(points: readonly CrossingSeriesPoint[]): Map<number, number | null> {
  const map = new Map<number, number | null>();
  for (const point of points) {
    map.set(point.n, point.value);
  }
  return map;
}

/**
 * Round an interpolated N for a figure label (about two significant digits).
 */
export function formatCrossingN(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return String(n);
  if (n >= 1000) {
    const rounded = Math.round(n / 100) * 100;
    return `~${rounded}`;
  }
  if (n >= 100) {
    const rounded = Math.round(n / 10) * 10;
    return `~${rounded}`;
  }
  const rounded = Math.round(n);
  return `~${rounded}`;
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
  let sawGapPair = false;

  for (const n of ns) {
    const p = pretextByN.get(n);
    const b = baselineByN.get(n);
    if (p === undefined || b === undefined || p === null || b === null || p <= 0 || b <= 0) {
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

  if (allLower) return { kind: "pretext-lower-everywhere" };
  if (allHigher) return { kind: "pretext-higher-everywhere" };

  return { kind: "undefined", reason: "gap" };
}
