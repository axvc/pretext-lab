/**
 * Pure helpers for the bench preview server: port constant, build-marker
 * comparison against the served origin, and an injectable TCP port probe.
 */
import type { BuildMarker } from "./assemble";

export const BENCH_PREVIEW_HOST = "127.0.0.1";
export const BENCH_PREVIEW_PORT = 4321;
export const BENCH_PREVIEW_ORIGIN = `http://${BENCH_PREVIEW_HOST}:${BENCH_PREVIEW_PORT}`;

export type MarkerCompareResult =
  | { ok: true }
  | { ok: false; reason: string };

/** Fields that must match between the local marker and the one served by preview. */
export function compareBuildMarkers(
  local: BuildMarker,
  served: unknown,
): MarkerCompareResult {
  if (served === null || typeof served !== "object" || Array.isArray(served)) {
    return { ok: false, reason: "served bench-build.json is not an object" };
  }
  const remote = served as Record<string, unknown>;
  if (typeof remote.gitSha !== "string" || remote.gitSha.length === 0) {
    return { ok: false, reason: "served bench-build.json missing gitSha" };
  }
  if (remote.gitSha !== local.gitSha) {
    return {
      ok: false,
      reason: `served gitSha ${String(remote.gitSha).slice(0, 7)} != local ${local.gitSha.slice(0, 7)}`,
    };
  }
  if (typeof remote.builtAt === "string" && remote.builtAt !== local.builtAt) {
    return {
      ok: false,
      reason: `served builtAt ${remote.builtAt} != local ${local.builtAt}`,
    };
  }
  if (typeof remote.outDir === "string" && remote.outDir !== local.outDir) {
    return {
      ok: false,
      reason: `served outDir ${remote.outDir} != local ${local.outDir}`,
    };
  }
  return { ok: true };
}

export type FetchLike = (
  url: string,
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * GET `/bench-build.json` from the preview origin and compare to the local marker.
 * 404 / non-JSON / field mismatch → hard failure reason.
 */
export async function verifyServedBuildMarker(opts: {
  origin: string;
  local: BuildMarker;
  fetchImpl?: FetchLike;
}): Promise<MarkerCompareResult> {
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as FetchLike);
  const url = `${opts.origin.replace(/\/$/, "")}/bench-build.json`;
  let res: { ok: boolean; status: number; text(): Promise<string> };
  try {
    res = await fetchImpl(url);
  } catch (error) {
    return {
      ok: false,
      reason: `failed to fetch ${url}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (res.status === 404 || !res.ok) {
    return {
      ok: false,
      reason: `served ${url} returned HTTP ${res.status} (expected the local dist-bench marker)`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await res.text());
  } catch {
    return { ok: false, reason: `served ${url} is not valid JSON` };
  }
  return compareBuildMarkers(opts.local, parsed);
}

/** Returns true when something already accepts TCP connections on host:port. */
export type PortProbe = (host: string, port: number) => Promise<boolean>;

/** Default probe: try connecting; true means the port is in use. */
export async function defaultPortInUse(host: string, port: number): Promise<boolean> {
  const { createConnection } = await import("node:net");
  return new Promise((resolve) => {
    const socket = createConnection({ host, port }, () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}
