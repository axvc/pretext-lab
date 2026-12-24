/**
 * Break-even K for the Exp 02 bulk-sweep (AXV-813).
 *
 * Consumes checkpoint medians (cumulative prepare + layouts) for Pretext vs
 * Canvas and finds the interpolated re-layout count where Pretext becomes
 * cheaper. Linear in K (not log-linear in N).
 */

export type SweepCheckpointMedian = {
  /** Re-layout count after prepare (0 = prepare only). */
  k: number;
  /** Positive cumulative cost (ms); null marks a gap. */
  value: number | null;
};

export type SweepBreakEven =
  | {
      kind: "crossing";
      /** Interpolated K between adjacent checkpoints. */
      k: number;
      direction: "pretext-below" | "pretext-above";
    }
  | {
      kind: "pretext-ahead-at-zero";
      /** Pretext cumulative at K=0 is already at or below Canvas. */
      k: 0;
    }
  | {
      kind: "no-crossing";
      reason: "pretext-higher-through-kmax" | "gap" | "empty";
      /** Max comparable checkpoint K (not the full series tail when missing). */
      kMax: number | null;
      /** Comparable K values used for labels / notes. */
      sharedKs: number[];
    };

function byK(
  points: readonly SweepCheckpointMedian[],
): Map<number, number | null> {
  const map = new Map<number, number | null>();
  for (const point of points) {
    map.set(point.k, point.value);
  }
  return map;
}

function formatSharedKSpan(sharedKs: readonly number[]): string {
  if (sharedKs.length === 0) return "K=(none)";
  if (sharedKs.length === 1) return `K=${sharedKs[0]}`;
  return `K=${sharedKs[0]}..${sharedKs[sharedKs.length - 1]}`;
}

/**
 * Find where Pretext cumulative cost crosses below (or above) Canvas over
 * shared K checkpoints. Equality at K=0 without a later sign change counts as
 * pretext-ahead-at-zero. Exact zero delta at K>0 is a crossing at that K.
 * Interpolation never joins non-adjacent checkpoints across a null gap.
 */
export function findSweepBreakEven(
  pretext: readonly SweepCheckpointMedian[],
  canvas: readonly SweepCheckpointMedian[],
): SweepBreakEven {
  const pretextByK = byK(pretext);
  const canvasByK = byK(canvas);
  const ks = [...new Set([...pretextByK.keys(), ...canvasByK.keys()])].sort(
    (a, b) => a - b,
  );

  if (ks.length === 0) {
    return { kind: "no-crossing", reason: "empty", kMax: null, sharedKs: [] };
  }

  type Signed = { k: number; d: number };
  const signed: Signed[] = [];
  let sawGap = false;

  for (const k of ks) {
    const p = pretextByK.get(k);
    const c = canvasByK.get(k);
    if (
      p === undefined ||
      c === undefined ||
      p === null ||
      c === null ||
      p <= 0 ||
      c <= 0
    ) {
      if (pretextByK.has(k) && canvasByK.has(k)) sawGap = true;
      continue;
    }
    signed.push({ k, d: p - c });
  }

  const sharedKs = signed.map((s) => s.k);
  const sharedKMax = sharedKs.length > 0 ? (sharedKs[sharedKs.length - 1] ?? null) : null;

  if (signed.length === 0) {
    return {
      kind: "no-crossing",
      reason: sawGap ? "gap" : "empty",
      kMax: null,
      sharedKs: [],
    };
  }

  const atZero = signed.find((s) => s.k === 0);
  if (atZero && atZero.d <= 0) {
    return { kind: "pretext-ahead-at-zero", k: 0 };
  }

  // Exact zero delta at K>0 is a crossing at that checkpoint (not a gap).
  for (const point of signed) {
    if (point.k > 0 && point.d === 0) {
      return {
        kind: "crossing",
        k: point.k,
        direction: "pretext-below",
      };
    }
  }

  const signedByK = new Map(signed.map((s) => [s.k, s.d]));
  // Only interpolate between consecutive K values in the original series
  // (never join across a null / missing gap).
  for (let i = 0; i < ks.length - 1; i++) {
    const leftK = ks[i]!;
    const rightK = ks[i + 1]!;
    const leftD = signedByK.get(leftK);
    const rightD = signedByK.get(rightK);
    if (leftD === undefined || rightD === undefined) continue;
    if (leftD === 0 || rightD === 0 || leftD * rightD > 0) continue;
    const t = leftD / (leftD - rightD);
    const kCross = leftK + t * (rightK - leftK);
    return {
      kind: "crossing",
      k: kCross,
      direction: leftD > 0 ? "pretext-below" : "pretext-above",
    };
  }

  const allHigher = signed.every((s) => s.d >= 0);
  if (allHigher || sawGap) {
    return {
      kind: "no-crossing",
      reason: allHigher ? "pretext-higher-through-kmax" : "gap",
      kMax: sharedKMax,
      sharedKs,
    };
  }

  return { kind: "no-crossing", reason: "gap", kMax: sharedKMax, sharedKs };
}

/** Round interpolated K for captions (one decimal under 10, else integer). */
export function roundSweepBreakEvenK(k: number): string {
  if (!Number.isFinite(k) || k < 0) return String(k);
  if (k < 10) return (Math.round(k * 10) / 10).toFixed(1).replace(/\.0$/, "");
  return String(Math.round(k));
}

/** Plain-English note for a sweep break-even result. */
export function notesForSweepBreakEven(
  browser: string,
  result: SweepBreakEven,
): string[] {
  if (result.kind === "pretext-ahead-at-zero") {
    return [
      `${browser}: Pretext is already at or below Canvas at K=0 (prepare only).`,
    ];
  }
  if (result.kind === "crossing") {
    const kLabel = roundSweepBreakEvenK(result.k);
    if (result.direction === "pretext-below") {
      return [
        `${browser}: Pretext crosses below Canvas around K=${kLabel} (linear between measured checkpoints).`,
      ];
    }
    return [
      `${browser}: Pretext crosses above Canvas around K=${kLabel} (linear between measured checkpoints).`,
    ];
  }
  if (result.reason === "pretext-higher-through-kmax") {
    const span = formatSharedKSpan(result.sharedKs);
    return [
      `${browser}: Pretext stays above Canvas through every shared checkpoint (${span}).`,
    ];
  }
  if (result.reason === "empty") {
    return [`${browser}: sweep break-even is undefined (no comparable checkpoints).`];
  }
  return [
    `${browser}: sweep break-even is undefined in this matrix (gap in the compared series).`,
  ];
}

/**
 * Build checkpoint medians from a sweep cell's checkpoint summaries.
 * Uses p50 when present; null when the checkpoint has no summary.
 */
export function checkpointMediansFromCell(cell: {
  checkpoints: ReadonlyArray<{ k: number; summary: { p50: number } | null }>;
}): SweepCheckpointMedian[] {
  return cell.checkpoints.map((cp) => ({
    k: cp.k,
    value: cp.summary && cp.summary.p50 > 0 ? cp.summary.p50 : null,
  }));
}
