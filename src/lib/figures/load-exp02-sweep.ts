import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRunRecord, type RunRecord } from "@/lib/results/schema";
import { EXP02_BROWSERS, type Exp02Browser } from "./exp02-measured";
import {
  EXP02_SWEEP_CAMPAIGN_IDS,
  aggregateExp02Sweep,
  projectLinearBreakEvenK,
  type Exp02SweepCacheState,
  type Exp02SweepN,
  type SweepCellSeries,
  type SweepProjectionKey,
  type SweepRunLike,
} from "./exp02-sweep-measured";

export type { SweepProjectionKey };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNS_DIR = path.join(repoRoot, "results/runs/02-bulk-sweep");
const HARNESS_DIR = path.join(repoRoot, "results/runs/02-bulk-harness");

/**
 * Load accepted Exp 02 bulk-sweep records from results/runs/02-bulk-sweep.
 * Validates each file with RunRecordSchema. Fails loudly unless exactly six
 * accepted runs cover the published cold/warm × N × browser matrix.
 */
export function loadExp02SweepRuns(
  campaignIds: readonly string[] = EXP02_SWEEP_CAMPAIGN_IDS,
): RunRecord[] {
  const wanted = new Set(campaignIds);
  const files = readdirSync(RUNS_DIR).filter((name) => name.endsWith(".json"));
  const runs: RunRecord[] = [];

  for (const file of files) {
    const raw = JSON.parse(readFileSync(path.join(RUNS_DIR, file), "utf8"));
    const parsed = parseRunRecord(raw);
    if (!parsed.ok) {
      throw new Error(
        `Invalid run record ${file}: ${parsed.errors.join("; ")}`,
      );
    }
    if (
      parsed.value.campaignId &&
      wanted.has(parsed.value.campaignId) &&
      parsed.value.status === "accepted"
    ) {
      runs.push(parsed.value);
    }
  }

  return runs;
}

/**
 * Load and aggregate the published bulk-sweep matrix for figures.
 */
export function loadExp02SweepMeasured(
  campaignIds: readonly string[] = EXP02_SWEEP_CAMPAIGN_IDS,
): SweepCellSeries[] {
  const runs = loadExp02SweepRuns(campaignIds);
  // Sweep runs carry checkpoints; RunRecord's shared cell type omits them.
  return aggregateExp02Sweep(runs as unknown as SweepRunLike[], {
    campaignIds,
    expectExactCount: true,
  });
}

function loadHarnessCampaignRuns(campaignIds: readonly string[]): RunRecord[] {
  const wanted = new Set(campaignIds);
  const files = readdirSync(HARNESS_DIR).filter((name) => name.endsWith(".json"));
  const runs: RunRecord[] = [];
  for (const file of files) {
    const raw = JSON.parse(readFileSync(path.join(HARNESS_DIR, file), "utf8"));
    const parsed = parseRunRecord(raw);
    if (!parsed.ok) {
      throw new Error(`Invalid harness run ${file}: ${parsed.errors.join("; ")}`);
    }
    if (
      parsed.value.campaignId &&
      wanted.has(parsed.value.campaignId) &&
      parsed.value.status === "accepted"
    ) {
      runs.push(parsed.value);
    }
  }
  return runs;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function normalizeBrowser(name: string): Exp02Browser | null {
  const lower = name.toLowerCase();
  if (lower.includes("chrome")) return "Chrome";
  if (lower.includes("firefox")) return "Firefox";
  if (lower.includes("safari")) return "Safari";
  return null;
}

/**
 * Two-point Exp 02 projections for the sweep summary table.
 * N=1000 cold/warm: cache-study prepare + re-layout p50.
 * N=5000 warm: matrix leave-alone warm prepare + re-layout p50.
 * Cold N=5000 has no Exp 02 source (left unset).
 */
export function loadExp02SweepProjections(): Partial<
  Record<SweepProjectionKey, number | null>
> {
  const projections: Partial<Record<SweepProjectionKey, number | null>> = {};

  const fill = (
    runs: RunRecord[],
    n: Exp02SweepN,
    tableCache: Exp02SweepCacheState,
  ) => {
    const buckets = new Map<string, number[]>();
    const push = (key: string, value: number) => {
      const list = buckets.get(key) ?? [];
      list.push(value);
      buckets.set(key, list);
    };

    for (const run of runs) {
      const browser = normalizeBrowser(run.host.browser.name);
      if (!browser) continue;
      for (const cell of run.page.cells) {
        const cellN =
          ("paragraphCount" in cell
            ? (cell as { paragraphCount?: number }).paragraphCount
            : undefined) ?? cell.input.paragraphCount;
        if (cellN !== n) continue;
        if (cell.strategy !== "pretext" && cell.strategy !== "canvas") continue;
        if (cell.scenario === "first-render") {
          const prepareRaw = (cell as { prepareMs?: unknown }).prepareMs;
          const prepareMs = typeof prepareRaw === "number" ? prepareRaw : 0;
          push(`${browser}:${cell.strategy}:prepare`, prepareMs);
        } else if (cell.scenario === "re-layout" && cell.summary) {
          push(`${browser}:${cell.strategy}:relayout`, cell.summary.p50);
        }
      }
    }

    for (const browser of EXP02_BROWSERS) {
      const pp = median(buckets.get(`${browser}:pretext:prepare`) ?? []);
      const pc = median(buckets.get(`${browser}:canvas:prepare`) ?? []);
      const lp = median(buckets.get(`${browser}:pretext:relayout`) ?? []);
      const lc = median(buckets.get(`${browser}:canvas:relayout`) ?? []);
      const key: SweepProjectionKey = `${tableCache}:${n}:${browser}`;
      projections[key] =
        pp !== null && pc !== null && lp !== null && lc !== null
          ? projectLinearBreakEvenK(pp, pc, lp, lc)
          : null;
    }
  };

  fill(loadHarnessCampaignRuns(["exp02-cache-cold-20261213"]), 1000, "cold");
  fill(
    loadHarnessCampaignRuns([
      "exp02-cache-warm-20261213",
      "exp02-cache-warm-safari-20261214",
    ]),
    1000,
    "warm",
  );
  fill(loadHarnessCampaignRuns(["exp02-matrix-20261210"]), 5000, "warm");

  return projections;
}
