import { wrapPageRecord } from "../../src/lib/results/store";
import type { PageRunRecordInput, RunKind, RunRecord } from "../../src/lib/results/schema";
import type { GateResult } from "./idle-gate";
import type { HostSnapshot } from "./host-env";

export type BuildMarker = {
  gitSha: string;
  gitDirty: boolean;
  branch: string;
  flags: string[];
  builtAt: string;
  outDir: string;
};

export type AssembleInput = {
  page: PageRunRecordInput;
  canary?: {
    cell: string;
    startP50: number;
    endP50: number;
    /** AXV-767: optional primer diagnostics; omit on older records. */
    primerCalls?: number;
    startPrimerP50?: number;
    endPrimerP50?: number;
  };
  host: {
    snapshot: HostSnapshot;
    machineLabel: string;
    browser: {
      name: string;
      version: string;
      channel: "stock" | "beta" | "nightly" | "other";
      headless: boolean;
      driver?: string;
      driverVersion?: string;
    };
    devtools: "closed" | "open" | "unknown";
    idleGate: GateResult;
    font: {
      requested: string;
      resolved: boolean;
      source?: "self-hosted";
      version?: string;
      sha256?: string;
      widths?: { inter: number; serif: number; sans: number; mono: number };
    };
    load: {
      before: { loadavg1: number; power: string; thermal: { throttled: boolean } };
      after: { loadavg1: number; power: string; thermal: { throttled: boolean } };
    };
  };
  build: BuildMarker & {
    pretextVersion: string;
    astroVersion?: string;
    nodeVersion?: string;
    url: string;
    /** When false, buildMode becomes "unknown" (e.g. missing marker). */
    prod?: boolean;
  };
  kind: RunKind;
  campaignId?: string;
  notes?: string;
};

/**
 * Build a Zod-validatable RunRecord over wrapPageRecord.
 * host.font carries requested/resolved plus self-hosted source, version, sha256,
 * and probe widths. host.load is an extra key kept by HostSchema's looseObject.
 */
export function buildRunRecord(input: AssembleInput): RunRecord {
  const { snapshot, machineLabel, browser, devtools, idleGate, font, load } = input.host;
  const buildMode = input.build.prod === false ? "unknown" : "prod";

  const host = {
    machine: {
      label: machineLabel,
      cpu: snapshot.cpu,
      cores: snapshot.cores,
      memGB: snapshot.memGB,
      arch: snapshot.arch,
    },
    os: { name: snapshot.os.name, version: snapshot.os.version },
    browser: {
      name: browser.name,
      version: browser.version,
      channel: browser.channel,
      headless: browser.headless,
      ...(browser.driver ? { driver: browser.driver } : {}),
      ...(browser.driverVersion ? { driverVersion: browser.driverVersion } : {}),
    },
    devtools,
    idleGate: {
      status: idleGate.status,
      rules: idleGate.rules,
      failures: idleGate.failures,
      otherCpuMachinePct: idleGate.otherCpuMachinePct,
      otherCpuProcesses: idleGate.otherCpuProcesses,
    },
    font: {
      requested: font.requested,
      resolved: font.resolved,
      ...(font.source ? { source: font.source } : {}),
      ...(font.version ? { version: font.version } : {}),
      ...(font.sha256 ? { sha256: font.sha256 } : {}),
      ...(font.widths ? { widths: font.widths } : {}),
    },
    load,
  };

  return wrapPageRecord({
    page: input.page,
    host,
    build: {
      gitSha: input.build.gitSha,
      gitDirty: input.build.gitDirty,
      branch: input.build.branch,
      buildMode,
      pretextVersion: input.build.pretextVersion,
      ...(input.build.astroVersion ? { astroVersion: input.build.astroVersion } : {}),
      ...(input.build.nodeVersion ? { nodeVersion: input.build.nodeVersion } : {}),
      url: input.build.url,
    },
    kind: input.kind,
    ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    ...(input.canary ? { canary: input.canary } : {}),
    notes: input.notes ?? "",
  });
}

/** Read p50 (ms) from a page cell by key, or null if missing/errored. */
export function cellP50(page: PageRunRecordInput, key: string): number | null {
  const cell = page.cells.find((c) => c.key === key);
  if (!cell || !cell.summary) return null;
  return cell.summary.p50;
}
