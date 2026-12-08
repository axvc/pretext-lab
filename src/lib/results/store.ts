import { fnv1a64 } from "../bench/hash";
import { canaryDriftPct } from "./policy";
import { parseRunRecord, type IndexLine, type PageRunRecordInput, type RunRecord, type RunKind } from "./schema";

export function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
}

/** `2026-12-14T02:17:41+03:00` becomes `20261213T231741Z`. */
export function compactUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export type HostFacts = RunRecord["host"];
export type BuildFacts = RunRecord["build"];

export function makeRunId(page: PageRunRecordInput, host: HostFacts): string {
  const hash = fnv1a64(JSON.stringify(page)).slice("fnv1a64:".length, "fnv1a64:".length + 4);
  const browser = slug(`${host.browser.name}-${host.browser.version}`);
  return `${compactUtc(page.finishedAt)}_${slug(host.machine.label)}_${browser}_${hash}`;
}

export function wrapPageRecord(input: {
  page: PageRunRecordInput;
  host: HostFacts;
  build: BuildFacts;
  kind: RunKind;
  campaignId?: string;
  canary?: RunRecord["canary"];
  notes?: string;
}): RunRecord {
  // Hash the post-parse page so run ids stay stable if Zod normalizes key order.
  const draft = {
    schemaVersion: 1 as const,
    runId: "19700101T000000Z_placeholder_browser-0_0000",
    ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    kind: input.kind,
    status: "candidate" as const,
    host: input.host,
    build: input.build,
    ...(input.canary ? { canary: input.canary } : {}),
    notes: input.notes ?? "",
    page: input.page,
  };
  const parsed = parseRunRecord(draft);
  if (!parsed.ok) throw new Error(`invalid run record:\n${parsed.errors.map((e) => `  ${e}`).join("\n")}`);
  const runId = makeRunId(parsed.value.page, parsed.value.host);
  return { ...parsed.value, runId };
}

/** Repo-relative path of a committed run. */
export function runPath(record: Pick<RunRecord, "runId" | "page">): string {
  return `results/runs/${record.page.experiment}/${record.runId}.json`;
}

export function toIndexLine(record: RunRecord, reason = ""): IndexLine {
  const ns = record.page.cells.map((c) => c.nSamples);
  return {
    runId: record.runId,
    at: record.page.finishedAt,
    experiment: record.page.experiment,
    ...(record.campaignId ? { campaignId: record.campaignId } : {}),
    kind: record.kind,
    status: record.status,
    machine: record.host.machine.label,
    browser: `${record.host.browser.name} ${record.host.browser.version}`,
    pretext: record.build.pretextVersion,
    gitSha: record.build.gitSha.slice(0, 7),
    n: { min: ns.length ? Math.min(...ns) : 0, max: ns.length ? Math.max(...ns) : 0 },
    ...(record.canary ? { canaryDriftPct: Number(canaryDriftPct(record.canary).toFixed(2)) } : {}),
    path: runPath(record),
    reason,
  };
}
