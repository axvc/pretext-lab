import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStreamPageRunRecord } from "../../src/lib/bench/stream-session";
import { LOG_MARKER, insertEntry } from "../../src/lib/results/log";
import { wrapPageRecord } from "../../src/lib/results/store";
import { runRecord } from "../../src/lib/results/testing";
import { checkAll, hasOtherCpuProcesses } from "./check";
import { listRunFiles, readIndex, writeJson } from "./io";
import { addRun, stripOtherCpuProcesses } from "./store-ops";

function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), "results-"));
  mkdirSync(path.join(root, "results", "local"), { recursive: true });
  return root;
}

function candidate(root: string, over: Parameters<typeof runRecord>[0] = {}) {
  const record = runRecord(over);
  const file = path.join(root, "results", "local", `${record.runId}.json`);
  writeJson(file, record);
  return { record, file };
}

describe("addRun", () => {
  it("moves a candidate into runs/ as accepted and appends one index line", () => {
    const root = sandbox();
    const { record, file } = candidate(root);
    const { target } = addRun(file, { root });
    expect(existsSync(file)).toBe(false);
    expect(target).toBe(path.join(root, `results/runs/01-single-measurement/${record.runId}.json`));
    expect(JSON.parse(readFileSync(target, "utf8")).status).toBe("accepted");
    expect(readIndex(root)).toHaveLength(1);
    expect(checkAll(root)).toEqual([]);
  });

  it("refuses a run that fails acceptance, and stores it as rejected on request", () => {
    const root = sandbox();
    const dirty = runRecord();
    dirty.build.gitDirty = true;
    const file = path.join(root, "results", "local", "dirty.json");
    writeJson(file, dirty);
    expect(() => addRun(file, { root })).toThrow(/git tree was dirty/);
    expect(listRunFiles(root)).toEqual([]);
    expect(() => addRun(file, { root, reject: true })).toThrow(/needs --reason/);
    addRun(file, { root, reject: true, reason: "tree was dirty" });
    expect(readIndex(root)[0]).toMatchObject({ status: "rejected", reason: "tree was dirty" });
    expect(checkAll(root)).toEqual([]);
  });

  it("never overwrites or repeats a committed run", () => {
    const root = sandbox();
    const first = candidate(root);
    addRun(first.file, { root });
    const again = path.join(root, "results", "local", "again.json");
    writeJson(again, first.record);
    expect(() => addRun(again, { root })).toThrow(/already exists/);
  });

  it("strips host.idleGate.otherCpuProcesses from older local candidates", () => {
    const root = sandbox();
    const record = runRecord();
    (record.host.idleGate as Record<string, unknown>).otherCpuProcesses = [
      { name: "SecretApp", cpu: 1.5 },
      { name: "WindowServer", cpu: 12 },
    ];
    const file = path.join(root, "results", "local", `${record.runId}.json`);
    writeJson(file, record);
    expect(hasOtherCpuProcesses(JSON.parse(readFileSync(file, "utf8")))).toBe(true);
    const { target } = addRun(file, { root });
    const committed = JSON.parse(readFileSync(target, "utf8"));
    expect(hasOtherCpuProcesses(committed)).toBe(false);
    expect(committed.host.idleGate).not.toHaveProperty("otherCpuProcesses");
    expect(checkAll(root)).toEqual([]);
  });
});

describe("stripOtherCpuProcesses", () => {
  it("removes only the process inventory key", () => {
    const raw = {
      host: {
        idleGate: {
          status: "passed",
          rules: ["x"],
          failures: [],
          otherCpuMachinePct: 1.2,
          otherCpuProcesses: [{ name: "App", cpu: 3 }],
        },
      },
    };
    const stripped = stripOtherCpuProcesses(raw) as typeof raw;
    expect(stripped.host.idleGate).toEqual({
      status: "passed",
      rules: ["x"],
      failures: [],
      otherCpuMachinePct: 1.2,
    });
  });
});

describe("stream results:add / results:log (AXV-801)", () => {
  function streamCandidate(root: string) {
    const samples = [1, 2, 3, 4];
    const page = buildStreamPageRunRecord({
      experiment: "04-streaming-harness",
      startedAt: new Date("2026-12-21T00:00:00.000Z"),
      finishedAt: new Date("2026-12-21T00:01:00.000Z"),
      env: {
        userAgent: "test",
        browserName: "Chrome",
        timerPrecisionMs: 0.1,
        crossOriginIsolated: false,
        devicePixelRatio: 1,
        hardwareConcurrency: 8,
      },
      config: {
        tokenCounts: [4],
        strategies: ["pretext"],
        chunkMode: "bpe-like",
        seed: 20261213,
        allowTruncation: true,
      },
      cells: [
        {
          key: "pretext-stream-bpe-4",
          strategy: "pretext",
          chunkMode: "bpe-like",
          tokenCount: 4,
          setupMs: 0.5,
          batchSize: 1,
          samples: [...samples],
          nSamples: 4,
          tokenIndexes: [0, 1, 2, 3],
          truncated: false,
          summary: {
            p50: 2.5,
            mean: 2.5,
            stdDev: 0,
            min: 1,
            max: 4,
            n: 4,
          },
          cumulativeMs: 10,
          frameBudgetExceedances: 0,
          frameBudgetMs: 1000 / 60,
          error: null,
        },
      ],
    });
    const record = wrapPageRecord({
      page: page as never,
      // Smoke is local-only; results:add accepts benchmark/calibration.
      kind: "benchmark",
      host: {
        machine: { label: "Mac mini M4" },
        os: { name: "macOS", version: "15.0" },
        browser: { name: "Chrome", version: "131.0.0.0", channel: "stock", headless: false },
        devtools: "closed",
        idleGate: {
          status: "passed",
          rules: ["loadavg1<4"],
          failures: [],
          otherCpuMachinePct: 2,
        },
        font: {
          requested: "Inter",
          resolved: true,
          source: "self-hosted",
          version: "4.1",
          sha256: "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085",
          widths: { inter: 100, serif: 90, sans: 95, mono: 80 },
        },
      },
      build: {
        gitSha: "abc1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        gitDirty: false,
        branch: "main",
        buildMode: "prod",
        pretextVersion: "1.0.0",
        url: "http://127.0.0.1:4321/",
      },
      canary: {
        cell: "canvas-first-render-n10-canaryx1000",
        startP50: 55,
        endP50: 55.2,
      },
      campaignId: "exp04-stream-axv801",
      notes: "mode=stream",
    });
    // Simulate older local JSON that still carried the process inventory.
    (record.host.idleGate as Record<string, unknown>).otherCpuProcesses = [
      { name: "SecretApp", cpu: 4 },
    ];
    const file = path.join(root, "results", "local", `${record.runId}.json`);
    writeJson(file, record);
    return { record, file };
  }

  it("adds a stream benchmark candidate and strips otherCpuProcesses", () => {
    const root = sandbox();
    const { record, file } = streamCandidate(root);
    expect(hasOtherCpuProcesses(JSON.parse(readFileSync(file, "utf8")))).toBe(true);
    const { target } = addRun(file, { root });
    expect(existsSync(file)).toBe(false);
    expect(target).toContain("04-streaming-harness");
    const committed = JSON.parse(readFileSync(target, "utf8"));
    expect(committed.status).toBe("accepted");
    expect(committed.page.config.mode).toBe("stream");
    expect(committed.host.idleGate).not.toHaveProperty("otherCpuProcesses");
    expect(committed.host.idleGate.otherCpuMachinePct).toBe(2);
    expect(readIndex(root)[0]).toMatchObject({
      runId: record.runId,
      campaignId: "exp04-stream-axv801",
      status: "accepted",
    });
    expect(checkAll(root)).toEqual([]);
  });

  it("stores a stream smoke candidate as rejected and logs the campaign", () => {
    const root = sandbox();
    const { record, file } = streamCandidate(root);
    // Flip to smoke: local-only; results:add stores via --reject.
    record.kind = "smoke";
    writeJson(file, record);
    addRun(file, { root, reject: true, reason: "smoke is local only" });
    const lines = readIndex(root).filter((l) => l.campaignId === "exp04-stream-axv801");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.status).toBe("rejected");
    const runs = `${lines.length} (${lines.map((l) => `${l.runId.split("_").at(-1)} ${l.status}`).join(", ")})`;
    const title = `Exp 04 stream smoke (campaign exp04-stream-axv801)`;
    const log = insertEntry(`# Experiment log\n\n${LOG_MARKER}\n`, {
      at: new Date("2026-12-21T12:00:00Z"),
      title,
      runs,
      result: "3-browser smoke green",
    });
    expect(log).toContain(title);
    expect(log).toContain("rejected");
    expect(log).toContain("3-browser smoke green");
  });
});

describe("checkAll", () => {
  it("flags a committed file that has no index line", () => {
    const root = sandbox();
    const { file } = candidate(root);
    addRun(file, { root });
    writeFileSync(path.join(root, "results", "index.jsonl"), "");
    expect(checkAll(root).join("\n")).toContain("expected exactly one index line");
  });

  it("flags a file that no longer parses", () => {
    const root = sandbox();
    const { file } = candidate(root);
    const { target } = addRun(file, { root });
    const broken = JSON.parse(readFileSync(target, "utf8"));
    delete broken.page;
    writeJson(target, broken);
    expect(checkAll(root).join("\n")).toContain("page");
  });

  it("rejects committed runs that still contain otherCpuProcesses", () => {
    const root = sandbox();
    const { file } = candidate(root);
    const { target } = addRun(file, { root });
    const polluted = JSON.parse(readFileSync(target, "utf8"));
    polluted.host.idleGate.otherCpuProcesses = [{ name: "LeakyApp", cpu: 9 }];
    writeJson(target, polluted);
    expect(checkAll(root).join("\n")).toContain("otherCpuProcesses must not appear");
  });
});
