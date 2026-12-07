import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "../../src/lib/results/schema";
import { wrapPageRecord } from "../../src/lib/results/store";
import { pageRecord, runRecord } from "../../src/lib/results/testing";
import { resolveWrapGitSha } from "./git-sha";

const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

describe("resolveWrapGitSha", () => {
  it("rejects an invalid format (short or non-hex)", () => {
    expect(() => resolveWrapGitSha({ override: "deadbeef" })).toThrow(/full 40-character/);
    expect(() => resolveWrapGitSha({ override: "g".repeat(40) })).toThrow(/full 40-character/);
    expect(() => resolveWrapGitSha({ override: head.slice(0, 7) })).toThrow(/full 40-character/);
  });

  it("rejects a well-formed SHA that is not a commit in this repository", () => {
    const missing = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    expect(() => resolveWrapGitSha({ override: missing })).toThrow(/not a commit in this repository/);
  });

  it("accepts a full SHA that exists and marks it overridden", () => {
    expect(resolveWrapGitSha({ override: head })).toEqual({ gitSha: head, gitShaOverridden: true });
  });

  it("uses HEAD by default and does not mark an override", () => {
    const result = resolveWrapGitSha({});
    expect(result.gitSha).toBe(head);
    expect(result.gitShaOverridden).toBe(false);
  });
});

describe("gitShaOverridden on RunRecord", () => {
  it("records gitShaOverridden: true when the wrap override is used", () => {
    const { gitSha, gitShaOverridden } = resolveWrapGitSha({ override: head });
    const record = wrapPageRecord({
      page: pageRecord(),
      kind: "exploratory",
      host: runRecord().host,
      build: {
        gitSha,
        ...(gitShaOverridden ? { gitShaOverridden: true } : {}),
        gitDirty: false,
        branch: "main",
        buildMode: "prod",
        pretextVersion: "1.0.0",
        url: "http://localhost:4321/",
      },
    });
    expect(record.build.gitSha).toBe(head);
    expect(record.build.gitShaOverridden).toBe(true);
    expect(parseRunRecord(record).ok).toBe(true);
  });

  it("omits the flag on the default (auto-detected) path", () => {
    const record = runRecord();
    expect(record.build.gitShaOverridden).toBeUndefined();
    expect(parseRunRecord(record).ok).toBe(true);
  });
});
