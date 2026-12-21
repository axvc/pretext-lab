import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { evaluateAcceptance } from "../../src/lib/results/accept";
import { campaignVerdict } from "../../src/lib/results/compare";
import { runPath } from "../../src/lib/results/store";
import { DEFAULT_ROOT, listRunFiles, readIndex, readJson, readRunFile } from "./io";

/** True when raw JSON still carries a host process inventory (must never be committed). */
export function hasOtherCpuProcesses(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const host = (raw as Record<string, unknown>).host;
  if (!host || typeof host !== "object") return false;
  const idleGate = (host as Record<string, unknown>).idleGate;
  return Boolean(idleGate && typeof idleGate === "object" && "otherCpuProcesses" in idleGate);
}

/**
 * pnpm results:check                      structure of everything committed (schema, index, files)
 * pnpm results:check results/local/x.json acceptance of one candidate
 * pnpm results:check --campaign <id>      adds the between-run CV check for committed runs
 *
 * Page records for Exp 01 (`single`), Exp 02 (`mode: "bulk"`), and Exp 04
 * (`mode: "stream"`) all parse through the shared Zod schema. Stream mode also
 * requires tokenIndexes, cumulativeMs, frameBudgetExceedances, frameBudgetMs,
 * and streamFixture hashes (AXV-799). Never commit host.idleGate.otherCpuProcesses.
 */
export function checkAll(root = DEFAULT_ROOT): string[] {
  const problems: string[] = [];
  const files = listRunFiles(root);
  const index = (() => {
    try { return readIndex(root); } catch (e) { problems.push(String(e instanceof Error ? e.message : e)); return []; }
  })();
  const seen = new Set<string>();
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    try {
      const raw = readJson(file);
      if (hasOtherCpuProcesses(raw)) {
        problems.push(`${rel}: host.idleGate.otherCpuProcesses must not appear in committed run JSON`);
        continue;
      }
      const record = readRunFile(file);
      if (rel !== runPath(record)) problems.push(`${rel}: expected path ${runPath(record)}`);
      if (record.status === "candidate") problems.push(`${rel}: committed runs must be accepted or rejected`);
      if (record.status === "accepted") {
        const verdict = evaluateAcceptance(record);
        if (!verdict.ok) problems.push(`${rel}: accepted but fails acceptance: ${verdict.reasons.join("; ")}`);
      }
      const line = index.filter((l) => l.runId === record.runId);
      if (line.length !== 1) problems.push(`${rel}: expected exactly one index line, found ${line.length}`);
      else if (line[0]!.status !== record.status) problems.push(`${rel}: index status ${line[0]!.status} differs from file status ${record.status}`);
      seen.add(record.runId);
    } catch (e) {
      problems.push(String(e instanceof Error ? e.message : e));
    }
  }
  for (const line of index) {
    if (!existsSync(path.join(root, line.path))) problems.push(`index: ${line.runId} points at missing ${line.path}`);
    else if (!seen.has(line.runId)) problems.push(`index: ${line.runId} is not a valid committed run`);
  }
  return problems;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(path.resolve(entry!)).href;
}

if (isMainModule()) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { campaign: { type: "string" } } });
  let failed = false;
  if (positionals.length > 0) {
    for (const file of positionals) {
      const verdict = evaluateAcceptance(readRunFile(file));
      console.log(`${verdict.ok ? "PASS" : "FAIL"} ${file}`);
      for (const r of verdict.reasons) console.log(`  - ${r}`);
      for (const w of verdict.warnings) console.log(`  ! ${w}`);
      failed ||= !verdict.ok;
    }
  } else {
    const problems = checkAll();
    for (const p of problems) console.log(`FAIL ${p}`);
    if (problems.length === 0) console.log(`OK ${listRunFiles().length} committed runs, ${readIndex().length} index lines`);
    failed = problems.length > 0;
  }
  if (values.campaign) {
    const runs = listRunFiles().map((f) => readRunFile(f)).filter((r) => r.campaignId === values.campaign && r.status === "accepted");
    const verdict = campaignVerdict(runs);
    console.log(`${verdict.ok ? "PASS" : "FAIL"} campaign ${values.campaign}: ${runs.length} accepted runs${verdict.reason ? `, ${verdict.reason}` : ""}`);
    for (const f of verdict.failing) {
      console.log(`  - ${f.browser} ${f.key}: between-run CV ${f.cvPct.toFixed(1)} percent`);
    }
    for (const b of verdict.belowResolution) {
      console.log(`  ~ ${b.browser} ${b.key}: below-resolution${b.reason ? ` (${b.reason})` : ""}`);
    }
    for (const e of verdict.excluded) {
      console.log(`  x ${e.browser} ${e.key}: excluded${e.reason ? ` (${e.reason})` : ""}`);
    }
    failed ||= !verdict.ok;
  }
  process.exit(failed ? 1 : 0);
}
