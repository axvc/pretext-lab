import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runRecord } from "../../src/lib/results/testing";
import { checkAll } from "./check";
import { listRunFiles, readIndex, writeJson } from "./io";
import { addRun } from "./store-ops";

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
});
