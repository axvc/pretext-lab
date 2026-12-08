import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  INTER_FONT_SHA256,
  INTER_FONT_SOURCE,
  INTER_FONT_VERSION,
} from "../../src/lib/bench/font";
import { RUN_KINDS, parsePageRunRecord, type RunKind } from "../../src/lib/results/schema";
import { wrapPageRecord } from "../../src/lib/results/store";
import { resolveWrapGitSha } from "./git-sha";
import { fail, paths, readJson, writeJson } from "./io";

/**
 * Turns a page export (Copy JSON / Download JSON) into a candidate RunRecord in results/local/.
 * The operator states host facts; git, Pretext, Astro and Node versions are read from the checkout.
 *
 * pnpm results:wrap export.json --machine "Mac mini M4" --os "macOS 26.3" --browser-version 26.3 \
 *   --build-mode prod --kind benchmark --devtools closed --idle-gate passed [--campaign id] [--url ...]
 *   [--git-sha <full-40-char-sha>]  override when the export was built from a different checkout
 */
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const pkgVersion = (name: string) =>
  (JSON.parse(readFileSync(path.join("node_modules", name, "package.json"), "utf8")) as { version: string }).version;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    machine: { type: "string" }, os: { type: "string" },
    "browser-version": { type: "string" }, channel: { type: "string", default: "stock" },
    headless: { type: "boolean", default: false }, driver: { type: "string" },
    "build-mode": { type: "string" }, kind: { type: "string", default: "exploratory" },
    devtools: { type: "string", default: "unknown" }, "idle-gate": { type: "string", default: "unknown" },
    campaign: { type: "string" }, url: { type: "string", default: "http://localhost:4321/" },
    "font-resolved": { type: "string" }, notes: { type: "string", default: "" },
    "canary-cell": { type: "string" }, "canary-start": { type: "string" }, "canary-end": { type: "string" },
    "git-sha": { type: "string" },
  },
});

const file = positionals[0];
if (!file || !values.machine || !values.os || !values["browser-version"] || !values["build-mode"]) {
  fail("usage: pnpm results:wrap <export.json> --machine <label> --os \"<name> <version>\" --browser-version <v> --build-mode prod|dev [--kind ...] [--git-sha <sha>]");
}
if (!(RUN_KINDS as readonly string[]).includes(values.kind)) fail(`--kind must be one of ${RUN_KINDS.join(", ")}`);

const page = parsePageRunRecord(readJson(file));
if (!page.ok) fail(`${file} is not a page record:\n${page.errors.map((e) => `  ${e}`).join("\n")}`);

const osMatch = /^(.*?)\s+(\S+)$/.exec(values.os);
if (!osMatch) fail('--os must look like "macOS 26.3"');

let gitSha: string;
let gitShaOverridden: boolean;
try {
  ({ gitSha, gitShaOverridden } = resolveWrapGitSha({ override: values["git-sha"] }));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

try {
  const record = wrapPageRecord({
    page: page.value,
    kind: values.kind as RunKind,
    campaignId: values.campaign,
    notes: values.notes,
    host: {
      machine: { label: values.machine },
      os: { name: osMatch[1]!, version: osMatch[2]! },
      browser: {
        name: page.value.env.browserName, version: values["browser-version"],
        channel: values.channel as "stock", headless: values.headless,
        ...(values.driver ? { driver: values.driver } : {}),
      },
      devtools: values.devtools as "closed",
      idleGate: { status: values["idle-gate"] as "passed", rules: [] },
      ...(values["font-resolved"]
        ? {
            font: {
              requested: "Inter",
              resolved: values["font-resolved"] === "true",
              ...(values["font-resolved"] === "true"
                ? {
                    source: INTER_FONT_SOURCE,
                    version: INTER_FONT_VERSION,
                    sha256: INTER_FONT_SHA256,
                  }
                : {}),
            },
          }
        : {}),
    },
    build: {
      gitSha,
      ...(gitShaOverridden ? { gitShaOverridden: true } : {}),
      gitDirty: git("status", "--porcelain").length > 0,
      branch: git("rev-parse", "--abbrev-ref", "HEAD"),
      buildMode: values["build-mode"] as "prod",
      pretextVersion: pkgVersion("@chenglou/pretext"),
      astroVersion: pkgVersion("astro"),
      nodeVersion: process.versions.node,
      url: values.url,
    },
    ...(values["canary-cell"] && values["canary-start"] && values["canary-end"]
      ? { canary: { cell: values["canary-cell"], startP50: Number(values["canary-start"]), endP50: Number(values["canary-end"]) } }
      : {}),
  });
  const out = path.join(paths().local, `${record.runId}.json`);
  writeJson(out, record);
  console.log(`candidate ${record.runId}\n  -> ${path.relative(process.cwd(), out)}\nNext: pnpm results:check ${path.relative(process.cwd(), out)}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
