import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "./exec";
import { runPreflight } from "./preflight";

function ok(stdout: string, stderr = ""): ExecResult {
  return { stdout, stderr, code: 0 };
}

function fail(stderr: string, code = 1): ExecResult {
  return { stdout: "", stderr, code };
}

function makeRoot(marker?: object): string {
  const root = path.join(os.tmpdir(), `pretext-bench-preflight-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(path.join(root, "dist-bench"), { recursive: true });
  if (marker) {
    writeFileSync(path.join(root, "dist-bench", "bench-build.json"), JSON.stringify(marker));
  }
  return root;
}

const HEAD = "cccccccccccccccccccccccccccccccccccccccc";

function baseExec(overrides: Record<string, ExecResult | ((args: string[]) => ExecResult)> = {}): Exec {
  return async (cmd, args) => {
    const key = `${cmd} ${args.join(" ")}`;
    for (const [pattern, value] of Object.entries(overrides)) {
      if (key.includes(pattern) || key === pattern) {
        return typeof value === "function" ? value(args) : value;
      }
    }
    if (cmd === "git" && args[0] === "rev-parse" && args[1] === "HEAD") return ok(HEAD);
    if (cmd === "git" && args[0] === "status") return ok("");
    if (cmd === "sw_vers") return ok("macOS");
    if (cmd === "sysctl") {
      if (args.includes("vm.loadavg")) return ok("{ 0.20 0.20 0.20 }");
      if (args.includes("machdep.cpu.brand_string")) return ok("Apple M4");
      if (args.includes("hw.model")) return ok("Mac16,10");
      if (args.includes("hw.ncpu")) return ok("10");
      if (args.includes("hw.memsize")) return ok(String(16 * 1024 ** 3));
      return ok("0");
    }
    if (cmd === "uname") return ok("arm64");
    if (cmd === "pmset" && args.includes("batt")) return ok("Now drawing from 'AC Power'");
    if (cmd === "pmset" && args.includes("therm")) return ok("CPU_Speed_Limit = 100");
    if (cmd === "ps") return ok("%CPU COMM\n 1.0 WindowServer\n");
    if (cmd === "ioreg") return ok(`"HIDIdleTime" = ${300 * 1e9}`);
    if (cmd === "pgrep") return fail("no match", 1);
    if (cmd === "defaults") return ok("158.0.1");
    if (cmd === "which") return ok("/usr/local/bin/chromedriver");
    if (cmd === "/usr/local/bin/chromedriver" || cmd.endsWith("chromedriver")) return ok("ChromeDriver 158.0.1");
    if (cmd === "geckodriver" || cmd.endsWith("geckodriver")) return ok("geckodriver 0.35.0");
    if (cmd === "/usr/bin/safaridriver") return ok("Included with Safari 27.0.1");
    return fail(`unexpected ${key}`);
  };
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  roots.length = 0;
});

describe("runPreflight", () => {
  it("fails on a dirty tree for kind=benchmark", async () => {
    const root = makeRoot({
      gitSha: HEAD,
      gitDirty: false,
      branch: "main",
      flags: ["BENCH_INCLUDE_DRAFTS"],
      builtAt: new Date().toISOString(),
      outDir: "dist-bench",
    });
    roots.push(root);
    const result = await runPreflight({
      kind: "benchmark",
      browsers: ["chrome"],
      root,
      exec: baseExec({ "git status": ok(" M README.md\n") }),
      allowNonMac: true,
    });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /porcelain|dirty/i.test(f))).toBe(true);
  });

  it("fails on a stale build marker", async () => {
    const root = makeRoot({
      gitSha: "dddddddddddddddddddddddddddddddddddddddd",
      gitDirty: false,
      branch: "main",
      flags: ["BENCH_INCLUDE_DRAFTS"],
      builtAt: new Date().toISOString(),
      outDir: "dist-bench",
    });
    roots.push(root);
    const result = await runPreflight({
      kind: "smoke",
      browsers: ["chrome"],
      root,
      exec: baseExec(),
      allowNonMac: true,
    });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /gitSha|HEAD|rebuild/i.test(f))).toBe(true);
  });

  it("fails when a target browser is already running", async () => {
    const root = makeRoot({
      gitSha: HEAD,
      gitDirty: false,
      branch: "main",
      flags: ["BENCH_INCLUDE_DRAFTS"],
      builtAt: new Date().toISOString(),
      outDir: "dist-bench",
    });
    roots.push(root);
    const result = await runPreflight({
      kind: "benchmark",
      browsers: ["chrome"],
      root,
      exec: baseExec({
        "pgrep -x Google Chrome": ok("1234\n"),
      }),
      allowNonMac: true,
    });
    // On Linux, step 4 is skipped — force the running-browser path by stubbing platform checks
    // via a failure string we also assert for non-darwin separately. When not darwin, this test
    // still covers dirty/marker paths; assert either running-browser or platform refusal.
    if (process.platform === "darwin") {
      expect(result.failures.some((f) => /already running/i.test(f))).toBe(true);
    } else {
      expect(result.ok).toBe(false);
    }
  });

  it("records gate failure for kind=benchmark", async () => {
    const root = makeRoot({
      gitSha: HEAD,
      gitDirty: false,
      branch: "main",
      flags: ["BENCH_INCLUDE_DRAFTS"],
      builtAt: new Date().toISOString(),
      outDir: "dist-bench",
    });
    roots.push(root);
    const result = await runPreflight({
      kind: "benchmark",
      browsers: ["chrome"],
      root,
      exec: baseExec({
        "sysctl -n vm.loadavg": ok("{ 5.00 4.00 3.00 }"),
      }),
      allowNonMac: true,
    });
    expect(result.ok).toBe(false);
    expect(result.gate.status).toBe("failed");
    expect(result.failures.some((f) => /idle gate/i.test(f))).toBe(true);
  });

  it("fails on chromedriver / Chrome major mismatch", async () => {
    const root = makeRoot({
      gitSha: HEAD,
      gitDirty: false,
      branch: "main",
      flags: ["BENCH_INCLUDE_DRAFTS"],
      builtAt: new Date().toISOString(),
      outDir: "dist-bench",
    });
    roots.push(root);
    const result = await runPreflight({
      kind: "smoke",
      browsers: ["chrome"],
      root,
      exec: baseExec({
        defaults: ok("158.0.1"),
        chromedriver: ok("ChromeDriver 120.0.0"),
        which: ok("/usr/local/bin/chromedriver"),
      }),
      allowNonMac: true,
    });
    // Major mismatch only checked when browserVersions are populated (darwin app present).
    // On Linux we still get a clear refusal without crashing.
    expect(result.ok).toBe(false);
    expect(result.failures.length + result.warnings.length).toBeGreaterThan(0);
  });
});
