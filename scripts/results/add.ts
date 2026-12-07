import { parseArgs } from "node:util";
import { fail } from "./io";
import { addRun } from "./store-ops";

// pnpm results:add results/local/<file>.json [--reject --reason "canary drift 14 percent"]
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { reject: { type: "boolean", default: false }, reason: { type: "string" } },
});
const file = positionals[0];
if (!file) fail("usage: pnpm results:add <results/local/file.json> [--reject --reason ...]");
try {
  const { record, target } = addRun(file, { reject: values.reject, reason: values.reason });
  console.log(`${record.status} ${record.runId}\n  -> ${target}\nNext: pnpm results:log, then open a results PR. Never merge it.`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
