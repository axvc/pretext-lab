import { describe, expect, it } from "vitest";
import type { BuildMarker } from "./assemble";
import { compareBuildMarkers, verifyServedBuildMarker } from "./preview";

const local: BuildMarker = {
  gitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  gitDirty: false,
  branch: "main",
  flags: ["BENCH_INCLUDE_DRAFTS"],
  builtAt: "2026-12-07T00:00:00.000Z",
  outDir: "dist-bench",
};

describe("compareBuildMarkers", () => {
  it("accepts a matching served marker", () => {
    expect(compareBuildMarkers(local, { ...local })).toEqual({ ok: true });
  });

  it("rejects a gitSha mismatch", () => {
    const result = compareBuildMarkers(local, {
      ...local,
      gitSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/gitSha/);
  });

  it("rejects a builtAt mismatch when present", () => {
    const result = compareBuildMarkers(local, {
      ...local,
      builtAt: "2026-12-08T00:00:00.000Z",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/builtAt/);
  });

  it("rejects non-object / missing gitSha", () => {
    expect(compareBuildMarkers(local, null).ok).toBe(false);
    expect(compareBuildMarkers(local, { outDir: "dist-bench" }).ok).toBe(false);
  });
});

describe("verifyServedBuildMarker", () => {
  it("passes when the served JSON matches the local marker", async () => {
    const result = await verifyServedBuildMarker({
      origin: "http://127.0.0.1:4321",
      local,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(local),
      }),
    });
    expect(result).toEqual({ ok: true });
  });

  it("fails on HTTP 404", async () => {
    const result = await verifyServedBuildMarker({
      origin: "http://127.0.0.1:4321",
      local,
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        text: async () => "Not Found",
      }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/404/);
  });

  it("fails on invalid JSON", async () => {
    const result = await verifyServedBuildMarker({
      origin: "http://127.0.0.1:4321",
      local,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => "<html>nope</html>",
      }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/not valid JSON/);
  });

  it("fails on a served gitSha mismatch", async () => {
    const result = await verifyServedBuildMarker({
      origin: "http://127.0.0.1:4321",
      local,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ ...local, gitSha: "cccccccccccccccccccccccccccccccccccccccc" }),
      }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/gitSha/);
  });
});
