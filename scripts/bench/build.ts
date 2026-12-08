#!/usr/bin/env node
/**
 * CLI: `pnpm bench:build`
 * Runs `astro build` with BENCH_BUILD=1 and BENCH_INCLUDE_DRAFTS=1, writes to dist-bench/,
 * then records a build marker at dist-bench/bench-build.json.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { benchBuildEnv } from "./build-env";

const execFileAsync = promisify(execFile);

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { encoding: "utf8" });
  return stdout.trim();
}

async function main(): Promise<void> {
  const root = process.cwd();
  const env = benchBuildEnv(process.env);
  const child = spawn("pnpm", ["exec", "astro", "build"], {
    cwd: root,
    env,
    stdio: "inherit",
    shell: false,
  });

  const code: number = await new Promise((resolve) => {
    child.on("exit", (c) => resolve(c ?? 1));
    child.on("error", () => resolve(1));
  });
  if (code !== 0) process.exit(code);

  const [gitSha, porcelain, branch] = await Promise.all([
    git(["rev-parse", "HEAD"]),
    git(["status", "--porcelain"]),
    git(["rev-parse", "--abbrev-ref", "HEAD"]),
  ]);

  const marker = {
    gitSha,
    gitDirty: porcelain.length > 0,
    branch,
    flags: ["BENCH_INCLUDE_DRAFTS"] as string[],
    builtAt: new Date().toISOString(),
    outDir: "dist-bench",
  };

  const outDir = path.join(root, "dist-bench");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "bench-build.json"), `${JSON.stringify(marker, null, 2)}\n`);
  console.log(`bench:build wrote dist-bench/bench-build.json (sha ${gitSha.slice(0, 7)})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
