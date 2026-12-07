import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { parseIndexLine, parseRunRecord, type IndexLine, type RunRecord } from "../../src/lib/results/schema";

export const DEFAULT_ROOT = process.cwd();

export const paths = (root = DEFAULT_ROOT) => ({
  root,
  results: path.join(root, "results"),
  local: path.join(root, "results", "local"),
  runs: path.join(root, "results", "runs"),
  index: path.join(root, "results", "index.jsonl"),
  log: path.join(root, "results", "EXPERIMENT_LOG.md"),
});

export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function readRunFile(file: string): RunRecord {
  const parsed = parseRunRecord(readJson(file));
  if (!parsed.ok) throw new Error(`${file}:\n${parsed.errors.map((e) => `  ${e}`).join("\n")}`);
  return parsed.value;
}

/** All committed run files, sorted, absolute paths. */
export function listRunFiles(root = DEFAULT_ROOT): string[] {
  const { runs } = paths(root);
  if (!existsSync(runs)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".json")) out.push(full);
    }
  };
  walk(runs);
  return out.sort();
}

export function readIndex(root = DEFAULT_ROOT): IndexLine[] {
  const { index } = paths(root);
  if (!existsSync(index)) return [];
  return readFileSync(index, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      const parsed = parseIndexLine(JSON.parse(line));
      if (!parsed.ok) throw new Error(`results/index.jsonl line ${i + 1}: ${parsed.errors.join("; ")}`);
      return parsed.value;
    });
}

export function appendIndex(line: IndexLine, root = DEFAULT_ROOT): void {
  const { index } = paths(root);
  mkdirSync(path.dirname(index), { recursive: true });
  appendFileSync(index, `${JSON.stringify(line)}\n`);
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Resolves a run id, a path, or a campaign id to committed records. */
export function resolveRuns(spec: { run?: string[]; campaign?: string }, root = DEFAULT_ROOT): RunRecord[] {
  const all = listRunFiles(root).map((file) => readRunFile(file));
  if (spec.campaign) return all.filter((r) => r.campaignId === spec.campaign);
  return (spec.run ?? []).map((id) => {
    const found = all.find((r) => r.runId === id);
    if (!found) throw new Error(`no committed run ${id}`);
    return found;
  });
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
