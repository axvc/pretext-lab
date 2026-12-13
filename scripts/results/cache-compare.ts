#!/usr/bin/env node
/**
 * AXV-629 scaffold: compare cold vs warm Exp 02 runs at N=1000.
 *
 * Usage (after Mac mini campaigns are committed):
 *   pnpm results:cache-compare --cold-campaign exp02-cache-cold-YYYYMMDD \
 *     --warm-campaign exp02-cache-warm-YYYYMMDD
 *   pnpm results:cache-compare --cold-campaign … --warm-campaign … --n 1000
 *
 * Does not fabricate numbers. Empty campaigns print a short notice and exit 0
 * so the scaffold is safe before real runs exist.
 */
import { parseArgs } from "node:util";
import {
  EXP02_CACHE_STUDY_N,
  compareColdWarmAtN,
  pretextVsDomBatchedGap,
} from "../../src/lib/figures/exp02-cache-compare";
import { EXP02_BROWSERS } from "../../src/lib/figures/exp02-measured";
import { argvFlags } from "../bench/run-config";
import { fail, resolveRuns } from "./io";

const { values } = parseArgs({
  args: argvFlags(),
  options: {
    "cold-campaign": { type: "string" },
    "warm-campaign": { type: "string" },
    n: { type: "string", default: String(EXP02_CACHE_STUDY_N) },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
});

if (values.help) {
  console.log(`Usage:
  pnpm results:cache-compare --cold-campaign <id> --warm-campaign <id> [--n 1000]

Compares accepted committed runs from two campaigns at a fixed N (default 1000).
Prints warm/cold ratios per browser × scenario × strategy, plus Pretext vs
dom-batched gap attribution. Run real Mac mini M4 campaigns first; do not
commit fabricated timings.`);
  process.exit(0);
}

const coldCampaign = values["cold-campaign"];
const warmCampaign = values["warm-campaign"];
if (!coldCampaign || !warmCampaign) {
  fail("pass --cold-campaign and --warm-campaign (see --help)");
}

const n = Number(values.n);
if (!Number.isFinite(n) || n <= 0) fail(`invalid --n ${values.n}`);

const coldRuns = resolveRuns({ campaign: coldCampaign });
const warmRuns = resolveRuns({ campaign: warmCampaign });

if (coldRuns.length === 0 && warmRuns.length === 0) {
  console.log(
    `No committed runs yet for ${coldCampaign} / ${warmCampaign}. ` +
      `Collect the six N=${n} Mac mini runs (3 browsers × cold/warm), then re-run.`,
  );
  process.exit(0);
}

if (coldRuns.length === 0) fail(`no accepted committed runs in campaign ${coldCampaign}`);
if (warmRuns.length === 0) fail(`no accepted committed runs in campaign ${warmCampaign}`);

const rows = compareColdWarmAtN(coldRuns, warmRuns, { n });
const fmt = (v: number | null) => (v === null ? "—" : v.toFixed(3));

console.log(
  `AXV-629 cold vs warm at N=${n} (cold=${coldCampaign} ${coldRuns.length} runs, ` +
    `warm=${warmCampaign} ${warmRuns.length} runs)`,
);
console.log(
  "browser | scenario | strategy | cold total|layout | warm total|layout | warm/cold",
);
for (const row of rows) {
  const coldHead =
    row.scenario === "first-render" ? row.cold.totalMs : row.cold.layoutP50Ms;
  const warmHead =
    row.scenario === "first-render" ? row.warm.totalMs : row.warm.layoutP50Ms;
  console.log(
    `${row.browser} | ${row.scenario} | ${row.strategy} | ` +
      `${fmt(coldHead)} (${row.cold.status}, n=${row.cold.runsUsed}) | ` +
      `${fmt(warmHead)} (${row.warm.status}, n=${row.warm.runsUsed}) | ` +
      `${fmt(row.warmOverColdTotal)}`,
  );
}

console.log("\nPretext / dom-batched gap (first-render total):");
for (const browser of EXP02_BROWSERS) {
  const gap = pretextVsDomBatchedGap(rows, browser, "first-render");
  console.log(
    `${browser}: cold=${fmt(gap.coldRatio)} warm=${fmt(gap.warmRatio)} ` +
      `warmRelativeToCold=${fmt(gap.warmRelativeToCold)}`,
  );
}
