import {
  BELOW_RESOLUTION_FACTOR,
  CAMPAIGN_MAX_CV_PCT,
  belowResolutionThresholdMs,
  reportable,
} from "./policy";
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

export type CellSetStatus = "checked" | "below-resolution" | "excluded";

export type CellSetStat = {
  key: string;
  /** `host.browser.name`; engines are never pooled for campaign CV (AXV-763). */
  browser: string;
  runs: number;
  p50s: number[];
  /** Median of per-run p50s; also the value used for the below-resolution check. */
  median: number;
  min: number;
  max: number;
  cvPct: number;
  /** Smallest n across the runs, and whether p95 is reportable in every run. */
  minN: number;
  p95Reportable: boolean;
  status: CellSetStatus;
  reason?: string;
  /** Max timerPrecisionMs among contributing runs (conservative floor). */
  timerPrecisionMs: number;
};

function cellExcludeReason(cell: RunRecord["page"]["cells"][number]): string {
  const didNotConverge =
    ("didNotConverge" in cell && cell.didNotConverge === true) ||
    cell.error?.name === "DidNotConverge";
  if (didNotConverge) return "didNotConverge with no summary";
  if (cell.error) return `${cell.error.name}: ${cell.error.message}`;
  if (cell.truncated && cell.nSamples === 0) return "truncated with no samples";
  return "no summary";
}

function groupId(browser: string, key: string): string {
  return `${browser}\0${key}`;
}

/** Per browser and cell key, statistics of per-run p50 across a set of runs. */
export function cellSetStats(runs: RunRecord[]): CellSetStat[] {
  type SummaryHit = { p50: number; n: number; p95: boolean; timerPrecisionMs: number };
  type Group = {
    browser: string;
    key: string;
    summaries: SummaryHit[];
    excludeReasons: string[];
  };
  const byGroup = new Map<string, Group>();

  for (const run of runs) {
    const browser = run.host.browser.name;
    const timerPrecisionMs = run.page.env.timerPrecisionMs;
    for (const cell of run.page.cells) {
      const id = groupId(browser, cell.key);
      const group = byGroup.get(id) ?? { browser, key: cell.key, summaries: [], excludeReasons: [] };
      if (!cell.summary) {
        group.excludeReasons.push(cellExcludeReason(cell));
      } else {
        group.summaries.push({
          p50: cell.summary.p50,
          n: cell.summary.n,
          p95: reportable(cell.summary, cell.truncated).p95,
          timerPrecisionMs,
        });
      }
      byGroup.set(id, group);
    }
  }

  return [...byGroup.values()]
    .map((group): CellSetStat => {
      if (group.summaries.length === 0) {
        return {
          key: group.key,
          browser: group.browser,
          runs: 0,
          p50s: [],
          median: NaN,
          min: NaN,
          max: NaN,
          cvPct: 0,
          minN: 0,
          p95Reportable: false,
          status: "excluded",
          reason: group.excludeReasons[0] ?? "no summary",
          timerPrecisionMs: NaN,
        };
      }

      const p50s = group.summaries.map((x) => x.p50);
      const med = median(p50s);
      const timerPrecisionMs = Math.max(...group.summaries.map((x) => x.timerPrecisionMs));
      const threshold = belowResolutionThresholdMs(timerPrecisionMs);
      const below = med < threshold;

      return {
        key: group.key,
        browser: group.browser,
        runs: group.summaries.length,
        p50s,
        median: med,
        min: Math.min(...p50s),
        max: Math.max(...p50s),
        cvPct: cvPct(p50s),
        minN: Math.min(...group.summaries.map((x) => x.n)),
        p95Reportable: group.summaries.every((x) => x.p95),
        status: below ? "below-resolution" : "checked",
        reason: below
          ? `median p50 ${med} ms < ${BELOW_RESOLUTION_FACTOR} × timerPrecisionMs (${timerPrecisionMs} ms)`
          : undefined,
        timerPrecisionMs,
      };
    })
    .sort((a, b) => a.browser.localeCompare(b.browser) || a.key.localeCompare(b.key));
}

export type CampaignCellRef = { key: string; browser: string };

export type CampaignVerdict = {
  ok: boolean;
  failing: (CampaignCellRef & { cvPct: number })[];
  belowResolution: (CampaignCellRef & { reason?: string })[];
  excluded: (CampaignCellRef & { reason?: string })[];
  reason?: string;
};

/** Design §3.5 item 6: between-run CV of p50 within 15 percent per browser and cell. Needs 3 or more runs per browser. */
export function campaignVerdict(runs: RunRecord[]): CampaignVerdict {
  const byBrowser = new Map<string, number>();
  for (const run of runs) {
    const name = run.host.browser.name;
    byBrowser.set(name, (byBrowser.get(name) ?? 0) + 1);
  }

  if (runs.length < 3 && byBrowser.size <= 1) {
    return {
      ok: false,
      failing: [],
      belowResolution: [],
      excluded: [],
      reason: `campaign has ${runs.length} runs, need at least 3`,
    };
  }

  const shortReasons = [...byBrowser.entries()]
    .filter(([, count]) => count < 3)
    .map(([browser, count]) => `${browser} has ${count} runs, need at least 3`);

  const failing: CampaignVerdict["failing"] = [];
  const belowResolution: CampaignVerdict["belowResolution"] = [];
  const excluded: CampaignVerdict["excluded"] = [];

  for (const s of cellSetStats(runs)) {
    const browserRuns = byBrowser.get(s.browser) ?? 0;
    if (browserRuns < 3) continue;

    if (s.status === "excluded") {
      excluded.push({ key: s.key, browser: s.browser, reason: s.reason });
      continue;
    }
    if (s.status === "below-resolution") {
      belowResolution.push({ key: s.key, browser: s.browser, reason: s.reason });
      continue;
    }
    if (s.cvPct > CAMPAIGN_MAX_CV_PCT) {
      failing.push({ key: s.key, browser: s.browser, cvPct: s.cvPct });
    }
  }

  const reason = shortReasons.length > 0 ? shortReasons.join("; ") : undefined;
  return {
    ok: failing.length === 0 && shortReasons.length === 0,
    failing,
    belowResolution,
    excluded,
    reason,
  };
}

export type Verdict = "faster" | "slower" | "inconclusive";
export type SetComparisonRow = {
  key: string;
  browser: string;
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

  const sb = new Map(cellSetStats(baseline).map((s) => [groupId(s.browser, s.key), s]));
  const rows: SetComparisonRow[] = [];
  for (const c of cellSetStats(candidate)) {
    if (c.status === "excluded") continue;
    const base = sb.get(groupId(c.browser, c.key));
    if (!base || base.status === "excluded") continue;
    const overlap = c.min <= base.max && base.min <= c.max;
    const thin = base.runs < 3 || c.runs < 3;
    const verdict: Verdict = overlap || thin ? "inconclusive" : c.median < base.median ? "faster" : "slower";
    rows.push({
      key: c.key,
      browser: c.browser,
      baseline: base,
      candidate: c,
      ratio: c.median / base.median,
      verdict,
    });
  }
  return { rows, envDiffs, refused: false };
}
