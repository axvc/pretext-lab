import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "./exec";
import type { HostSnapshot } from "./host-env";
import { runPreflight } from "./preflight";

const HEAD = "cccccccccccccccccccccccccccccccccccccccc";
const HOME = "/tmp/pretext-bench-home";
const ROOT = "/tmp/pretext-bench-root";
const MARKER = path.join(ROOT, "dist-bench", "bench-build.json");
const CHROME_APP = "/Applications/Google Chrome.app";
const FIREFOX_APP = "/Applications/Firefox.app";
const SAFARI_APP = "/Applications/Safari.app";
const SAFARIDRIVER = "/usr/bin/safaridriver";
const CACHED_CHROMEDRIVER = path.join(HOME, ".cache", "pretext-lab", "drivers", "chromedriver");
const CACHED_GECKODRIVER = path.join(HOME, ".cache", "pretext-lab", "drivers", "geckodriver");

function ok(stdout: string, stderr = ""): ExecResult {
  return { stdout, stderr, code: 0 };
}
function fail(stderr = "", code = 1): ExecResult {
  return { stdout: "", stderr, code };
}

function quietHost(over: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    os: { name: "macOS", version: "27.0.1", build: "25A362" },
    cpu: "Apple M4",
    model: "Mac16,10",
    cores: 10,
    memGB: 16,
    arch: "arm64",
    loadavg1: 0.2,
    power: "AC",
    thermal: { throttled: false, raw: "CPU_Speed_Limit = 100" },
    top: [{ name: "WindowServer", cpu: 1 }],
    hidIdleSec: 400,
    ...over,
  };
}

function cleanMarker(over: Record<string, unknown> = {}) {
  return {
    gitSha: HEAD,
    gitDirty: false,
    branch: "main",
    flags: ["BENCH_INCLUDE_DRAFTS"],
    builtAt: "2026-12-07T00:00:00.000Z",
    outDir: "dist-bench",
    ...over,
  };
}

type Harness = {
  files: Map<string, string>;
  existing: Set<string>;
  execImpl: Exec;
};

function baseExec(overrides: Record<string, ExecResult | ((args: string[]) => ExecResult)> = {}): Exec {
  return async (cmd, args) => {
    const key = `${cmd} ${args.join(" ")}`;
    for (const [pattern, value] of Object.entries(overrides)) {
      if (key === pattern || key.includes(pattern) || cmd === pattern || key.startsWith(pattern)) {
        return typeof value === "function" ? value(args) : value;
      }
    }
    if (cmd === "git" && args[0] === "rev-parse" && args[1] === "HEAD") return ok(HEAD);
    if (cmd === "git" && args[0] === "status") return ok("");
    if (cmd === "pgrep") return fail("no match", 1);
    if (cmd === "defaults") {
      if (args.includes(path.join(CHROME_APP, "Contents", "Info"))) return ok("158.0.1");
      if (args.includes(path.join(FIREFOX_APP, "Contents", "Info"))) return ok("161.0.1");
      if (args.includes(path.join(SAFARI_APP, "Contents", "Info"))) return ok("27.0.1");
      return ok("1.0.0");
    }
    if (cmd === CACHED_CHROMEDRIVER || cmd.endsWith("/chromedriver")) {
      return ok("ChromeDriver 158.0.1");
    }
    if (cmd === CACHED_GECKODRIVER || cmd.endsWith("/geckodriver")) {
      return ok("geckodriver 0.37.1");
    }
    if (cmd === SAFARIDRIVER) return ok("Included with Safari 27.0.1");
    if (cmd === "which") return fail("not found", 1);
    return fail(`unexpected ${key}`);
  };
}

function harness(over: {
  marker?: object | null;
  existing?: string[];
  exec?: Exec;
  files?: Record<string, string>;
} = {}): Harness {
  const files = new Map<string, string>();
  if (over.marker !== null) {
    files.set(MARKER, JSON.stringify(over.marker ?? cleanMarker()));
  }
  for (const [k, v] of Object.entries(over.files ?? {})) files.set(k, v);

  const existing = new Set<string>([
    MARKER,
    CHROME_APP,
    FIREFOX_APP,
    SAFARI_APP,
    SAFARIDRIVER,
    CACHED_CHROMEDRIVER,
    CACHED_GECKODRIVER,
    ...(over.existing ?? []),
  ]);
  if (over.marker === null) existing.delete(MARKER);

  return {
    files,
    existing,
    execImpl: over.exec ?? baseExec(),
  };
}

async function run(
  h: Harness,
  opts: {
    kind?: "benchmark" | "smoke" | "calibration" | "exploratory";
    browsers?: Array<"chrome" | "firefox" | "safari">;
    allowNonMac?: boolean;
    platform?: NodeJS.Platform;
    hostSnapshot?: HostSnapshot;
    chromedriver?: string;
    geckodriver?: string;
    portInUse?: (host: string, port: number) => Promise<boolean>;
  } = {},
) {
  return runPreflight({
    kind: opts.kind ?? "benchmark",
    browsers: opts.browsers ?? ["chrome", "firefox", "safari"],
    exec: h.execImpl,
    root: ROOT,
    allowNonMac: opts.allowNonMac,
    platform: opts.platform ?? "darwin",
    exists: (p) => h.existing.has(p) || h.files.has(p),
    readFile: (p) => {
      const body = h.files.get(p);
      if (body === undefined) throw new Error(`ENOENT: ${p}`);
      return body;
    },
    homedir: () => HOME,
    hostSnapshot: opts.hostSnapshot ?? quietHost(),
    chromedriver: opts.chromedriver,
    geckodriver: opts.geckodriver,
    // Default free so Linux CI does not depend on a real bind of 4321.
    portInUse: opts.portInUse ?? (async () => false),
  });
}

describe("runPreflight (injected darwin)", () => {
  it("happy path: every check passes and ok is true", async () => {
    const result = await run(harness());
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.drivers.chrome?.path).toBe(CACHED_CHROMEDRIVER);
    expect(result.drivers.firefox?.path).toBe(CACHED_GECKODRIVER);
    expect(result.drivers.safari?.path).toBe(SAFARIDRIVER);
    expect(result.browserVersions.chrome).toBe("158.0.1");
    expect(result.gate.status).toBe("passed");
  });

  it("dirty tree refuses benchmark and only warns for smoke", async () => {
    const h = harness({
      exec: baseExec({ "git status": ok(" M README.md\n") }),
    });
    const bench = await run(h, { kind: "benchmark" });
    expect(bench.ok).toBe(false);
    expect(bench.failures.some((f) => /porcelain|clean tree/i.test(f))).toBe(true);

    const smoke = await run(h, { kind: "smoke" });
    expect(smoke.failures.some((f) => /porcelain|clean tree/i.test(f))).toBe(false);
    expect(smoke.warnings.some((w) => /dirty/i.test(w))).toBe(true);
  });

  it("stale marker, dirty marker, and missing drafts flag each refuse", async () => {
    const stale = await run(
      harness({
        marker: cleanMarker({ gitSha: "dddddddddddddddddddddddddddddddddddddddd" }),
      }),
    );
    expect(stale.ok).toBe(false);
    expect(stale.failures.some((f) => /gitSha|HEAD|rebuild/i.test(f))).toBe(true);

    const dirtyMarker = await run(harness({ marker: cleanMarker({ gitDirty: true }) }));
    expect(dirtyMarker.ok).toBe(false);
    expect(dirtyMarker.failures.some((f) => /gitDirty=true/i.test(f))).toBe(true);

    const noDrafts = await run(harness({ marker: cleanMarker({ flags: [] }) }));
    expect(noDrafts.ok).toBe(false);
    expect(noDrafts.failures.some((f) => /BENCH_INCLUDE_DRAFTS/i.test(f))).toBe(true);
  });

  it("refuses when a target browser is already running", async () => {
    const result = await run(
      harness({
        exec: baseExec({ "pgrep -x Google Chrome": ok("1234\n") }),
      }),
      { browsers: ["chrome"] },
    );
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /Google Chrome is already running/i.test(f))).toBe(true);
    expect(result.failures.some((f) => /devtools/i.test(f))).toBe(false);
  });

  it("chromedriver major mismatch refuses with bench:drivers hint; matching major passes", async () => {
    const mismatch = await run(
      harness({
        exec: baseExec({
          [CACHED_CHROMEDRIVER]: ok("ChromeDriver 120.0.0"),
        }),
      }),
      { browsers: ["chrome"] },
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.failures.some((f) => /major 120 != Chrome major 158/i.test(f))).toBe(true);
    expect(mismatch.failures.some((f) => /bench:drivers/i.test(f))).toBe(true);

    const match = await run(harness(), { browsers: ["chrome"] });
    expect(match.ok).toBe(true);
  });

  it("missing geckodriver and missing safaridriver refuse", async () => {
    const noGecko = harness();
    noGecko.existing.delete(CACHED_GECKODRIVER);
    const gecko = await run(noGecko, { browsers: ["firefox"] });
    expect(gecko.ok).toBe(false);
    expect(gecko.failures.some((f) => /geckodriver not found.*bench:drivers/i.test(f))).toBe(true);

    const noSafari = harness();
    noSafari.existing.delete(SAFARIDRIVER);
    const safari = await run(noSafari, { browsers: ["safari"] });
    expect(safari.ok).toBe(false);
    expect(safari.failures.some((f) => /safaridriver missing/i.test(f))).toBe(true);
  });

  it("idle gate failure refuses benchmark and only warns for smoke", async () => {
    const hot = quietHost({ loadavg1: 5, power: "battery", hidIdleSec: 10 });
    const bench = await run(harness(), { kind: "benchmark", hostSnapshot: hot });
    expect(bench.ok).toBe(false);
    expect(bench.failures.some((f) => /idle gate failed/i.test(f))).toBe(true);
    expect(bench.gate.status).toBe("failed");

    const smoke = await run(harness(), { kind: "smoke", hostSnapshot: hot });
    expect(smoke.failures.some((f) => /idle gate failed/i.test(f))).toBe(false);
    expect(smoke.warnings.some((w) => /idle gate failed/i.test(w))).toBe(true);
  });

  it("non-darwin without --allow-non-mac refuses", async () => {
    const result = await run(harness(), { platform: "linux", allowNonMac: false });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /not darwin/i.test(f))).toBe(true);
  });

  it("non-darwin smoke with --allow-non-mac continues past the platform check", async () => {
    const result = await run(harness(), {
      platform: "linux",
      allowNonMac: true,
      kind: "smoke",
      browsers: ["chrome"],
    });
    expect(result.warnings.some((w) => /allow-non-mac/i.test(w))).toBe(true);
    expect(result.failures.some((f) => /not darwin/i.test(f))).toBe(false);
  });

  it("refuses when the preview port is already in use", async () => {
    const result = await run(harness(), {
      browsers: ["chrome"],
      portInUse: async () => true,
    });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /preview port.*already in use/i.test(f))).toBe(true);
  });

  it("passes the preview-port check when the injected probe reports free", async () => {
    const result = await run(harness(), {
      browsers: ["chrome"],
      portInUse: async () => false,
    });
    expect(result.failures.some((f) => /preview port/i.test(f))).toBe(false);
    expect(result.ok).toBe(true);
  });
});
