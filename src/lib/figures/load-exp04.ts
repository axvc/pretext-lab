import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRunRecord, type RunRecord } from "@/lib/results/schema";
import {
  EXP04_PRIMARY_CAMPAIGN_ID,
  aggregateExp04FrameBudget,
  aggregateExp04PerToken,
  type AggregateExp04Options,
  type FrameBudgetPoint,
  type PerTokenPoint,
} from "./exp04-measured";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNS_DIR = path.join(repoRoot, "results/runs/04-streaming-harness");

/**
 * Load accepted Exp 04 stream records for one campaign from results/runs.
 * Validates each file with RunRecordSchema.
 */
export function loadExp04Runs(campaignId: string = EXP04_PRIMARY_CAMPAIGN_ID): RunRecord[] {
  const files = readdirSync(RUNS_DIR).filter((name) => name.endsWith(".json"));
  const runs: RunRecord[] = [];

  for (const file of files) {
    const raw = JSON.parse(readFileSync(path.join(RUNS_DIR, file), "utf8"));
    const parsed = parseRunRecord(raw);
    if (!parsed.ok) {
      throw new Error(`Invalid run record ${file}: ${parsed.errors.join("; ")}`);
    }
    if (parsed.value.campaignId === campaignId && parsed.value.status === "accepted") {
      runs.push(parsed.value);
    }
  }

  return runs;
}

/**
 * Load and aggregate per-token latency points for figures.
 * Fails loudly when the campaign does not have exactly 9 accepted runs.
 */
export function loadExp04PerToken(
  campaignId: string = EXP04_PRIMARY_CAMPAIGN_ID,
  options: Omit<AggregateExp04Options, "campaignId"> = {},
): PerTokenPoint[] {
  const runs = loadExp04Runs(campaignId);
  return aggregateExp04PerToken(runs, { ...options, campaignId });
}

/**
 * Load and aggregate frame-budget / cumulative points for figures.
 * Fails loudly when the campaign does not have exactly 9 accepted runs.
 */
export function loadExp04FrameBudget(
  campaignId: string = EXP04_PRIMARY_CAMPAIGN_ID,
  options: Omit<AggregateExp04Options, "campaignId"> = {},
): FrameBudgetPoint[] {
  const runs = loadExp04Runs(campaignId);
  return aggregateExp04FrameBudget(runs, { ...options, campaignId });
}
