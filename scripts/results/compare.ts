import { parseArgs } from "node:util";
import { compareSets, cellSetStats } from "../../src/lib/results/compare";
import { fail, readRunFile, resolveRuns } from "./io";

// pnpm results:compare --run <id> --run <id>
// pnpm results:compare --campaign <id>
// pnpm results:compare --baseline a.json [--baseline b.json] --candidate c.json [--candidate d.json] [--allow-env-diff]
const { values } = parseArgs({
  options: {
    run: { type: "string", multiple: true }, campaign: { type: "string" },
    baseline: { type: "string", multiple: true }, candidate: { type: "string", multiple: true },
    "allow-env-diff": { type: "boolean", default: false },
  },
});

const fmt = (ms: number) => `${(ms * 1000).toFixed(2)} us`;

try {
  if (values.campaign) {
    const runs = resolveRuns({ campaign: values.campaign });
    if (runs.length === 0) fail(`no committed runs in campaign ${values.campaign}`);
    console.log(`campaign ${values.campaign}, ${runs.length} runs\nbrowser | cell | median p50 | min..max | CV | min n | status`);
    for (const s of cellSetStats(runs)) {
      if (s.status === "excluded") {
        console.log(`${s.browser} | ${s.key} | — | — | — | — | excluded${s.reason ? ` (${s.reason})` : ""}`);
        continue;
      }
      console.log(`${s.browser} | ${s.key} | ${fmt(s.median)} | ${fmt(s.min)}..${fmt(s.max)} | ${s.cvPct.toFixed(1)}% | ${s.minN} | ${s.status}`);
    }
  } else {
    const sides = values.run?.length === 2
      ? [resolveRuns({ run: [values.run[0]!] }), resolveRuns({ run: [values.run[1]!] })]
      : values.baseline && values.candidate
        ? [values.baseline.map(readRunFile), values.candidate.map(readRunFile)]
        : fail("usage: see header of scripts/results/compare.ts");
    const result = compareSets(sides[0]!, sides[1]!, { allowEnvDiff: values["allow-env-diff"] });
    if (result.refused) fail(`refused: environments differ (pass --allow-env-diff to override):\n${result.envDiffs.map((d) => `  - ${d}`).join("\n")}`);
    if (result.envDiffs.length > 0) console.log(`WARNING cross-environment comparison:\n${result.envDiffs.map((d) => `  - ${d}`).join("\n")}\n`);
    console.log("browser | cell | baseline p50 (min..max, runs) | candidate p50 (min..max, runs) | ratio | verdict");
    for (const r of result.rows) {
      const side = (s: typeof r.baseline) => `${fmt(s.median)} (${fmt(s.min)}..${fmt(s.max)}, ${s.runs})`;
      console.log(`${r.browser} | ${r.key} | ${side(r.baseline)} | ${side(r.candidate)} | ${r.ratio.toFixed(2)} | ${r.verdict}`);
    }
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
