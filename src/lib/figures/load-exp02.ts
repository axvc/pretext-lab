import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRunRecord, type RunRecord } from "@/lib/results/schema";
import {
  EXP02_CAMPAIGN_ID,
  aggregateExp02Measured,
  type MeasuredPoint,
} from "./exp02-measured";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNS_DIR = path.join(repoRoot, "results/runs/02-bulk-harness");

/**
 * Load accepted Exp 02 matrix records from results/runs and aggregate them.
 * Validates each file with RunRecordSchema. Fails loudly if the campaign
 * count is not exactly 9 accepted runs (3 per browser).
 *
 * Figures call this at build / SSR time. Later Exp 02 figures (crossover,
 * first-render vs re-layout) should reuse the same loader.
 */
export function loadExp02Measured(
  campaignId: string = EXP02_CAMPAIGN_ID,
): MeasuredPoint[] {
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
    if (parsed.value.campaignId === campaignId && parsed.value.status === "accepted") {
      runs.push(parsed.value);
    }
  }

  return aggregateExp02Measured(runs, { campaignId, expectExactCount: true });
}
