import { describe, expect, it, vi } from "vitest";
import type { Exec } from "./exec";
import {
  checkCampaignCleanup,
  findPidsWithPgrep,
  firefoxPgrepArgs,
  formatCleanupLeftovers,
  parsePgrepResult,
  quitLeftoverSafari,
  safariAutomationPgrepArgs,
  terminatePids,
} from "./teardown";

describe("firefoxPgrepArgs", () => {
  it("includes -- before the -profile pattern so macOS pgrep does not treat -p as an option", () => {
    const args = firefoxPgrepArgs("/tmp/pretext-bench-ff-abc");
    expect(args).toEqual(["-f", "--", "-profile /tmp/pretext-bench-ff-abc"]);
    expect(args.indexOf("--")).toBeLessThan(args.findIndex((a) => a.includes("-profile")));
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

describe("checkCampaignCleanup", () => {
  it("reports leftover processes and profile dirs", async () => {
    const report = await checkCampaignCleanup({
      listProcesses: async () => [
        { label: "firefox", pids: [9] },
        { label: "Safari --automation", pids: [8] },
      ],
      listProfileDirs: async () => ["/tmp/pretext-bench-ff-xyz"],
    });
    expect(report.ok).toBe(false);
    expect(report.leftovers).toEqual([
      "firefox pids 9",
      "Safari --automation pids 8",
      "profile dir /tmp/pretext-bench-ff-xyz",
    ]);
    expect(formatCleanupLeftovers(report).some((l) => l.includes("firefox"))).toBe(true);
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
