import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { evaluateAcceptance } from "../../src/lib/results/accept";
import { runPath, toIndexLine } from "../../src/lib/results/store";
import type { RunRecord } from "../../src/lib/results/schema";
import { appendIndex, DEFAULT_ROOT, readIndex, readRunFile, writeJson } from "./io";

export type AddOptions = { root?: string; reject?: boolean; reason?: string };

/**
 * Moves a candidate from results/local/ into results/runs/ and appends one index line.
 * Append-only: refuses to overwrite a committed run or to repeat a run id.
 * Rejected runs keep their file and get status "rejected" and a reason.
 */
export function addRun(file: string, opts: AddOptions = {}): { record: RunRecord; target: string } {
  const root = opts.root ?? DEFAULT_ROOT;
  const record = readRunFile(file);
  if (record.status !== "candidate") throw new Error(`${record.runId} has status ${record.status}; only candidates can be added`);

  let status: RunRecord["status"];
  let reason = "";
  if (opts.reject) {
    if (!opts.reason) throw new Error("--reject needs --reason");
    status = "rejected";
    reason = opts.reason;
  } else {
    const verdict = evaluateAcceptance(record);
    if (!verdict.ok) throw new Error(`not accepted:\n${verdict.reasons.map((r) => `  - ${r}`).join("\n")}\nUse --reject --reason "..." to store it as rejected.`);
    status = "accepted";
  }

  const final: RunRecord = { ...record, status };
  const target = path.join(root, runPath(final));
  if (existsSync(target)) throw new Error(`${runPath(final)} already exists; records are never overwritten`);
  if (readIndex(root).some((line) => line.runId === final.runId)) throw new Error(`run id ${final.runId} is already in the index`);

  mkdirSync(path.dirname(target), { recursive: true });
  writeJson(target, final);
  appendIndex(toIndexLine(final, reason), root);
  rmSync(file);
  return { record: final, target };
}
