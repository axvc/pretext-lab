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
  driftPublicationVerdict,
  formatBulkDriftLog,
  missingMeasuredStrategies,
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
at N (default 10000) across repeats in chronological page.startedAt order,
plus strategy-gap overlap checks. Publication-clearance wording is gated:
rejected-only selections, missing --n cells, and single-repeat browsers do
not print "no publication blocker".`);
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
const rejected = runs.filter((r) => r.status === "rejected");
const forDrift = accepted.length > 0 ? accepted : runs;
const rejectedOnly = accepted.length === 0 && rejected.length > 0;

if (rejectedOnly) {
  console.log(
    `\nNOTE: selection has ${rejected.length} rejected run(s) and no accepted runs. ` +
      `Printing diagnostic within-cell / consecutive tables only; rejected runs ` +
      `cannot clear publication checks.`,
  );
}

for (const run of forDrift) {
  console.log(
    `\n# ${run.runId} (${run.host.browser.name} ${run.host.browser.version}, ` +
      `status=${run.status}, label=${run.page.label ?? "-"}, ` +
      `startedAt=${run.page.startedAt ?? "-"})`,
  );
  console.log(formatBulkDriftLog(run.page.cells));
}

const rows = consecutiveRunDrift(forDrift, { paragraphCount: n });
console.log(`\n=== consecutive-run p50 drift at N=${n} (chronological by page.startedAt) ===`);
if (rows.length === 0) {
  console.log(`No cells match --n ${n} in the analyzed runs.`);
} else {
  console.log(
    "browser | key | order | p50 (ms) | delta % | pattern | half delta % | flagged",
  );
  for (const row of rows) {
    const order = row.repeatLabels.join(" -> ");
    const p50 = row.p50s.map((v) => (v === null ? "DNC" : v.toFixed(3))).join(" -> ");
    const deltas = row.deltasPct
      .map((d) => (d === null ? "-" : `${d.toFixed(2)}%`))
      .join(", ");
    const halves = row.halfPct
      .map((d) => (d === null ? "-" : `${d.toFixed(2)}%`))
      .join(", ");
    console.log(
      `${row.browser} | ${row.key} | ${order} | ${p50} | ${deltas} | ${row.pattern} | ${halves} | ` +
        `${row.flagged ? `FLAG ${row.flagReason}` : "ok"}`,
    );
  }
}

const gaps = strategyGapOverlaps(rows);
console.log(`\n=== strategy gap vs cross-run span at N=${n} ===`);

const missing = missingMeasuredStrategies(rows);
for (const m of missing) {
  console.log(
    `${m.browser} ${m.scenario}: gap comparisons cover only measured strategies ` +
      `(${m.measured.join(", ") || "none"}); absent/all-null: ${m.missing.join(", ")}.`,
  );
}

if (gaps.length === 0 && rows.length > 0) {
  console.log("No neighboring measured-strategy pairs to compare.");
}
for (const g of gaps) {
  console.log(
    `${g.browser} ${g.scenario}: ${g.faster} -> ${g.slower} gap=${g.gapMs.toFixed(3)} ms ` +
      `spans=${g.fasterSpanMs.toFixed(3)}+${g.slowerSpanMs.toFixed(3)} ` +
      `overlap=${g.overlaps}`,
  );
}

const verdict = driftPublicationVerdict({
  selectedRuns: runs,
  analyzedRuns: forDrift,
  paragraphCount: n,
  rows,
  gaps,
});
console.log(verdict.message);
