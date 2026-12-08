import { CAMPAIGN_MAX_CV_PCT, reportable } from "./policy";
import type { RunRecord } from "./schema";

const major = (version: string) => version.split(".")[0] ?? version;

/** Fields that must match for two sets of runs to be comparable. Returns one line per difference. */
export function envDiff(a: RunRecord, b: RunRecord): string[] {
  const facts = (r: RunRecord): Record<string, string> => ({
    machine: r.host.machine.label,
    os: `${r.host.os.name} ${r.host.os.version}`,
    browser: `${r.host.browser.name} ${major(r.host.browser.version)}`,
    buildMode: r.build.buildMode,
    pretext: r.build.pretextVersion,
    fontResolved: String(r.host.font?.resolved ?? "unknown"),
    fontVersion: r.host.font?.version ?? "unknown",
    fontSha256: r.host.font?.sha256 ?? "unknown",
    config: JSON.stringify({
      w: r.page.config.widthPx, f: r.page.config.font, wu: r.page.config.warmup,
      it: r.page.config.iterations, b: r.page.config.batchSize,
    }),
    fixtures: JSON.stringify(r.page.fixtures.map((f) => [f.id, f.hash]).sort()),
  });
  const fa = facts(a);
  const fb = facts(b);
  return Object.keys(fa)
    .filter((key) => fa[key] !== fb[key])
    .map((key) => `${key}: ${fa[key]} vs ${fb[key]}`);
}

export function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return NaN;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Population coefficient of variation in percent. */
export function cvPct(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean === 0) return 0;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return (Math.sqrt(variance) / mean) * 100;
}

export type CellSetStat = {
  key: string;
  runs: number;
  p50s: number[];
  median: number;
  min: number;
  max: number;
  cvPct: number;
  /** Smallest n across the runs, and whether p95 is reportable in every run. */
  minN: number;
  p95Reportable: boolean;
};

/** Per cell key, statistics of per-run p50 across a set of runs. */
export function cellSetStats(runs: RunRecord[]): CellSetStat[] {
  const byKey = new Map<string, { p50: number; n: number; p95: boolean }[]>();
  for (const run of runs) {
    for (const cell of run.page.cells) {
      if (!cell.summary) continue;
      const list = byKey.get(cell.key) ?? [];
      list.push({ p50: cell.summary.p50, n: cell.summary.n, p95: reportable(cell.summary, cell.truncated).p95 });
      byKey.set(cell.key, list);
    }
  }
  return [...byKey.entries()].map(([key, list]) => {
    const p50s = list.map((x) => x.p50);
    return {
      key, runs: list.length, p50s,
      median: median(p50s), min: Math.min(...p50s), max: Math.max(...p50s), cvPct: cvPct(p50s),
      minN: Math.min(...list.map((x) => x.n)),
      p95Reportable: list.every((x) => x.p95),
    };
  });
}

export type CampaignVerdict = { ok: boolean; failing: { key: string; cvPct: number }[] };

/** Design §3.5 item 6: between-run CV of p50 within 15 percent for every cell. Needs 3 or more runs. */
export function campaignVerdict(runs: RunRecord[]): CampaignVerdict & { reason?: string } {
  if (runs.length < 3) return { ok: false, failing: [], reason: `campaign has ${runs.length} runs, need at least 3` };
  const failing = cellSetStats(runs)
    .filter((s) => s.cvPct > CAMPAIGN_MAX_CV_PCT)
    .map((s) => ({ key: s.key, cvPct: s.cvPct }));
  return { ok: failing.length === 0, failing };
}

export type Verdict = "faster" | "slower" | "inconclusive";
export type SetComparisonRow = {
  key: string;
  baseline: CellSetStat;
  candidate: CellSetStat;
  /** candidate median / baseline median. Below 1 means the candidate is faster. */
  ratio: number;
  verdict: Verdict;
};

export type SetComparison = { rows: SetComparisonRow[]; envDiffs: string[]; refused: boolean };

/**
 * Compares two sets of runs. Refuses on environment differences unless `allowEnvDiff`.
 * A row is "inconclusive" when the min..max ranges overlap or either side has fewer than 3 runs.
 * No p-values: ranges and run counts are shown instead.
 */
export function compareSets(baseline: RunRecord[], candidate: RunRecord[], opts: { allowEnvDiff?: boolean } = {}): SetComparison {
  const a = baseline[0];
  const b = candidate[0];
  if (!a || !b) throw new Error("compareSets: both sides need at least one run");
  const envDiffs = [...new Set(baseline.flatMap((r) => envDiff(a, r)).concat(candidate.flatMap((r) => envDiff(b, r))).concat(envDiff(a, b)))];
  if (envDiffs.length > 0 && !opts.allowEnvDiff) return { rows: [], envDiffs, refused: true };

  const sb = new Map(cellSetStats(baseline).map((s) => [s.key, s]));
  const rows: SetComparisonRow[] = [];
  for (const c of cellSetStats(candidate)) {
    const base = sb.get(c.key);
    if (!base) continue;
    const overlap = c.min <= base.max && base.min <= c.max;
    const thin = base.runs < 3 || c.runs < 3;
    const verdict: Verdict = overlap || thin ? "inconclusive" : c.median < base.median ? "faster" : "slower";
    rows.push({ key: c.key, baseline: base, candidate: c, ratio: c.median / base.median, verdict });
  }
  return { rows, envDiffs, refused: false };
}
