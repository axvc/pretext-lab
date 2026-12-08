import { describe, expect, it, vi } from "vitest";
import type { Exec } from "./exec";
import {
  checkCampaignCleanup,
  chromeBenchProfilePgrepArgs,
  findPidsWithPgrep,
  firefoxBenchProfilePgrepArgs,
  firefoxPgrepArgs,
  formatCleanupLeftovers,
  newPids,
  newPaths,
  parsePgrepResult,
  quitLeftoverSafari,
  safariAutomationPgrepArgs,
  snapshotCleanupBaseline,
  terminatePids,
} from "./teardown";

describe("firefoxPgrepArgs", () => {
  it("includes -- before the -profile pattern so macOS pgrep does not treat -p as an option", () => {
    const args = firefoxPgrepArgs("/tmp/pretext-bench-ff-abc");
    expect(args).toEqual(["-f", "--", "-profile /tmp/pretext-bench-ff-abc"]);
    expect(args.indexOf("--")).toBeLessThan(args.findIndex((a) => a.includes("-profile")));
  });
});

describe("runner-scoped pgrep args", () => {
  it("scopes Firefox and Chrome to pretext-bench profile prefixes", () => {
    expect(firefoxBenchProfilePgrepArgs("/tmp")).toEqual([
      "-f",
      "--",
      "-profile /tmp/pretext-bench-ff-",
    ]);
    expect(chromeBenchProfilePgrepArgs("/var/tmp")).toEqual([
      "-f",
      "--",
      "--user-data-dir=/var/tmp/pretext-bench-chrome-",
    ]);
  });

  it("Chrome leftover marker matches the launcher profile prefix", async () => {
    const { CHROME_PROFILE_PREFIX } = await import("./teardown");
    expect(CHROME_PROFILE_PREFIX).toBe("pretext-bench-chrome-");
    // browsers.ts launches with mkdtemp(...CHROME_PROFILE_PREFIX)
    expect(chromeBenchProfilePgrepArgs("/tmp")[2]).toContain(CHROME_PROFILE_PREFIX);
  });
});

describe("parsePgrepResult", () => {
  it("returns pids on exit 0", () => {
    expect(parsePgrepResult({ code: 0, stdout: "11\n22\n", stderr: "" })).toEqual({
      pids: [11, 22],
    });
  });

  it("treats exit 1 as no match", () => {
    expect(parsePgrepResult({ code: 1, stdout: "", stderr: "" })).toEqual({ pids: [] });
  });

  it("surfaces non-1 failures as a warning (e.g. illegal option)", () => {
    const result = parsePgrepResult({
      code: 2,
      stdout: "",
      stderr: "pgrep: illegal option -- p",
    });
    expect(result.pids).toEqual([]);
    expect(result.warning).toMatch(/pgrep failed \(code 2\).*illegal option/i);
  });
});

describe("findPidsWithPgrep", () => {
  it("warns when the injected exec returns a non-1 failure", async () => {
    const exec: Exec = async () => ({
      code: 2,
      stdout: "",
      stderr: "pgrep: illegal option -- p",
    });
    const found = await findPidsWithPgrep(exec, firefoxPgrepArgs("/tmp/pretext-bench-ff-x"));
    expect(found.pids).toEqual([]);
    expect(found.warning).toBeDefined();
  });
});

describe("quitLeftoverSafari", () => {
  it("calls osascript quit and terminate when an automation Safari remains", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const terminate = vi.fn(async () => [] as number[]);
    const warn = vi.fn();

    await quitLeftoverSafari({
      exec,
      findAutomationPids: async () => ({ pids: [4242] }),
      terminate,
      warn,
    });

    expect(exec).toHaveBeenCalledWith(
      "osascript",
      ["-e", 'tell application "Safari" to quit'],
      expect.any(Object),
    );
    expect(terminate).toHaveBeenCalledWith([4242]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("skips quit when no automation Safari remains", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const terminate = vi.fn(async () => [] as number[]);

    await quitLeftoverSafari({
      exec,
      findAutomationPids: async () => ({ pids: [] }),
      terminate,
    });

    expect(exec).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
  });

  it("warns when pgrep itself failed", async () => {
    const warn = vi.fn();
    await quitLeftoverSafari({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      findAutomationPids: async () => ({
        pids: [],
        warning: "pgrep failed (code 2): illegal option",
      }),
      terminate: async () => [],
      warn,
    });
    expect(warn).toHaveBeenCalledWith("pgrep failed (code 2): illegal option");
  });
});

describe("baseline and newPids", () => {
  it("filters to PIDs that appeared after the snapshot", () => {
    expect(newPids([1, 2, 3], [1, 2])).toEqual([3]);
    expect(newPaths(["/a", "/b"], ["/a"])).toEqual(["/b"]);
  });

  it("ignores browsers that were already running at campaign start", async () => {
    const probe = {
      listProcesses: async () => [
        { label: "chromedriver", pids: [10, 99] },
        { label: "Firefox (bench profile)", pids: [20] },
      ],
      listProfileDirs: async () => ["/tmp/pretext-bench-ff-old", "/tmp/pretext-bench-ff-new"],
    };
    const baseline = await snapshotCleanupBaseline({
      listProcesses: async () => [
        { label: "chromedriver", pids: [10] },
        { label: "Firefox (bench profile)", pids: [20] },
      ],
      listProfileDirs: async () => ["/tmp/pretext-bench-ff-old"],
    });
    const report = await checkCampaignCleanup(probe, { baseline });
    expect(report.ok).toBe(false);
    expect(report.leftovers).toEqual([
      "chromedriver pids 99",
      "profile dir /tmp/pretext-bench-ff-new",
    ]);
  });

  it("with trackedPids, ignores new PIDs the runner did not spawn", async () => {
    const report = await checkCampaignCleanup(
      {
        listProcesses: async () => [
          { label: "chromedriver", pids: [50] },
          { label: "Safari --automation", pids: [60] },
        ],
        listProfileDirs: async () => [],
      },
      {
        baseline: { pidsByLabel: {}, profileDirs: [] },
        trackedPids: [50],
      },
    );
    expect(report.leftovers).toEqual(["chromedriver pids 50"]);
  });
});

describe("checkCampaignCleanup", () => {
  it("reports leftover processes and profile dirs", async () => {
    const report = await checkCampaignCleanup({
      listProcesses: async () => [
        { label: "Firefox (bench profile)", pids: [9] },
        { label: "Safari --automation", pids: [8] },
      ],
      listProfileDirs: async () => ["/tmp/pretext-bench-ff-xyz"],
    });
    expect(report.ok).toBe(false);
    expect(report.leftovers).toEqual([
      "Firefox (bench profile) pids 9",
      "Safari --automation pids 8",
      "profile dir /tmp/pretext-bench-ff-xyz",
    ]);
    expect(formatCleanupLeftovers(report).some((l) => l.includes("Firefox"))).toBe(true);
  });

  it("is ok when nothing remains", async () => {
    const report = await checkCampaignCleanup({
      listProcesses: async () => [],
      listProfileDirs: async () => [],
    });
    expect(report).toEqual({ ok: true, leftovers: [] });
  });
});

describe("terminatePids", () => {
  it("SIGTERMs then SIGKILLs survivors after the timeout", async () => {
    const alive = new Set([7]);
    const signals: NodeJS.Signals[] = [];
    const remaining = await terminatePids([7], {
      timeoutMs: 50,
      sleepMs: 10,
      signals: {
        signal: (pid, sig) => {
          if (sig === 0) {
            if (!alive.has(pid)) throw new Error("ESRCH");
            return;
          }
          signals.push(sig);
          if (sig === "SIGKILL") alive.delete(pid);
        },
      },
    });
    expect(signals[0]).toBe("SIGTERM");
    expect(signals).toContain("SIGKILL");
    expect(remaining).toEqual([]);
  });
});

describe("safariAutomationPgrepArgs", () => {
  it("uses -- before --automation", () => {
    expect(safariAutomationPgrepArgs()).toEqual(["-f", "--", "--automation"]);
  });
});
