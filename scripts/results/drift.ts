#!/usr/bin/env node
/**
 * AXV-527: print within-cell and consecutive-run GC drift from committed runs.
 *
 * Usage:
 *   pnpm results:drift --campaign exp02-matrix-20261210
 *   pnpm results:drift --campaign exp02-matrix-20261210 --n 10000
 *   pnpm results:drift --run <id>
 */
import { parseArgs } from "node:util";
import {
  consecutiveRunDrift,
  formatBulkDriftLog,
  strategyGapOverlaps,
} from "../../src/lib/results/drift";
import { fail, resolveRuns } from "./io";

const { values } = parseArgs({
  options: {
    campaign: { type: "string" },
    run: { type: "string", multiple: true },
    n: { type: "string", default: "10000" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`Usage:
  pnpm results:drift --campaign <id> [--n 10000]
  pnpm results:drift --run <id> [--run <id> ...]

Prints within-cell drift tables for each run, then consecutive-run p50 drift
at N (default 10000) across repeats, plus strategy-gap overlap checks.`);
  process.exit(0);
}

const runs = resolveRuns({
  campaign: values.campaign,
  run: values.run,
});
if (runs.length === 0) {
  fail("pass --campaign <id> or --run <id> (see --help)");
}

const n = Number(values.n);
if (!Number.isFinite(n) || n <= 0) fail(`invalid --n ${values.n}`);

const accepted = runs.filter((r) => r.status === "accepted");
const forDrift = accepted.length > 0 ? accepted : runs;

for (const run of forDrift) {
  console.log(
    `\n# ${run.runId} (${run.host.browser.name} ${run.host.browser.version}, ` +
      `status=${run.status}, label=${run.page.label ?? "-"})`,
  );
  console.log(formatBulkDriftLog(run.page.cells as Parameters<typeof formatBulkDriftLog>[0]));
}

if (forDrift.length >= 2) {
  const rows = consecutiveRunDrift(forDrift, { paragraphCount: n });
  console.log(`\n=== consecutive-run p50 drift at N=${n} ===`);
  console.log(
    "browser | key | p50 r1..rN (ms) | Δ% | pattern | half Δ% | flagged",
  );
  for (const row of rows) {
    const p50 = row.p50s.map((v) => (v === null ? "DNC" : v.toFixed(3))).join(" -> ");
    const deltas = row.deltasPct
      .map((d) => (d === null ? "-" : `${d.toFixed(2)}%`))
      .join(", ");
    const halves = row.halfPct
      .map((d) => (d === null ? "-" : `${d.toFixed(2)}%`))
      .join(", ");
    console.log(
      `${row.browser} | ${row.key} | ${p50} | ${deltas} | ${row.pattern} | ${halves} | ` +
        `${row.flagged ? `FLAG ${row.flagReason}` : "ok"}`,
    );
  }

  const gaps = strategyGapOverlaps(rows);
  console.log(`\n=== strategy gap vs cross-run span at N=${n} ===`);
  for (const g of gaps) {
    console.log(
      `${g.browser} ${g.scenario}: ${g.faster} -> ${g.slower} gap=${g.gapMs.toFixed(3)} ms ` +
        `spans=${g.fasterSpanMs.toFixed(3)}+${g.slowerSpanMs.toFixed(3)} ` +
        `overlap=${g.overlaps}`,
    );
  }
  const blocked = gaps.filter((g) => g.overlaps);
  console.log(
    blocked.length === 0
      ? "No strategy-gap overlaps (no publication blocker from cross-run span)."
      : `PUBLICATION BLOCKER: ${blocked.length} strategy-gap overlap(s).`,
  );
}
