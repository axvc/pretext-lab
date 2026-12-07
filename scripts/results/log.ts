import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { insertEntry } from "../../src/lib/results/log";
import { fail, paths, readIndex } from "./io";

// pnpm results:log --title "Exp 01 addendum, Safari" [--campaign id] --goal ... --setup ... --result ...
//   --anomalies ... --decision ... --next ...
// With --campaign and no --runs, the Runs line is filled from results/index.jsonl.
const { values } = parseArgs({
  options: {
    title: { type: "string" }, campaign: { type: "string" }, goal: { type: "string" }, setup: { type: "string" },
    runs: { type: "string" }, result: { type: "string" }, anomalies: { type: "string" },
    decision: { type: "string" }, next: { type: "string" },
  },
});
if (!values.title) fail("usage: pnpm results:log --title <text> [--campaign <id>] [--goal ... --setup ... --result ... --next ...]");

let runs = values.runs;
if (!runs && values.campaign) {
  const lines = readIndex().filter((l) => l.campaignId === values.campaign);
  runs = `${lines.length} (${lines.map((l) => `${l.runId.split("_").at(-1)} ${l.status}`).join(", ")})`;
}
const title = values.campaign ? `${values.title} (campaign ${values.campaign})` : values.title;
const { log } = paths();
writeFileSync(log, insertEntry(readFileSync(log, "utf8"), { at: new Date(), ...values, title, runs }));
console.log(`appended to ${log}`);
