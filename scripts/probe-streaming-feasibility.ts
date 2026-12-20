#!/usr/bin/env node
/**
 * Disposable headless-Chromium feasibility probe for Experiment 04 / AXV-797.
 *
 * Measures clearCache() once, then token-by-token prepare(accumulated) + layout()
 * for BPE-like 1-8 character English chunks at a fixed chat-bubble width.
 *
 * Numbers are a rough Chromium probe only. They are not publishable Mac mini
 * benchmark data.
 *
 * Usage: pnpm exec tsx scripts/probe-streaming-feasibility.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { chromium } from "@playwright/test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "results", "local", "stream-feasibility-probe");
const FONT_PATH = path.join(ROOT, "public", "fonts", "inter", "Inter-Regular.woff2");
const BUNDLE_PATH = path.join(OUT_DIR, "probe-bundle.iife.js");

const WIDTH_PX = 600;
const FONT = '16px "Inter"';
const LINE_HEIGHT_PX = 24;
const CELL_WALL_CAP_MS = 60_000;
const TOKEN_COUNTS = [100, 250, 500, 1000, 2000] as const;
const SEED = 20261221;

/** Stable English prose long enough for 2000 BPE-like chunks. */
const PROSE = [
  "The assistant drafts a reply in the chat bubble while the layout engine",
  "recomputes height on every token. Short words and longer technical terms",
  "share the same fixed width column, so wrapping moves as the trailing word",
  "grows. Numbers, punctuation, and ordinary English prose all appear here so",
  "the stream resembles a model answer rather than a repeated lorem string.",
  "Cache behaviour matters: completed words hit the per-font width maps, but",
  "the unfinished trailing word misses the cache on every tick until a space",
  "lands. That cost is part of the streaming model under test for Experiment",
  "04, where a single growing bubble is the scenario and stream length is the",
  "primary matrix axis beside chunking mode, strategy, and browser engine.",
].join(" ");

type ProbeRow = {
  n: number;
  totalStreamMs: number;
  lastTokenMs: number;
  p95TokenMs: number;
  meanTokenMs: number;
  maxTokenMs: number;
  fitsCellWallCap: boolean;
  finalHeightPx: number;
  finalLineCount: number;
  accumulatedChars: number;
};

type ProbeResult = {
  kind: "rough-headless-chromium-feasibility-probe";
  notPublishable: true;
  browser: string;
  font: string;
  widthPx: number;
  lineHeightPx: number;
  cellWallCapMs: number;
  seed: number;
  chunking: "bpe-like-1-8-chars";
  fixtureHash: string;
  tokenCountGenerated: number;
  rows: ProbeRow[];
};

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic BPE-like 1-8 character chunks; prefers not to start on a space. */
function chunkBpeLike(text: string, count: number, seed: number): string[] {
  const rand = mulberry32(seed);
  const chunks: string[] = [];
  let i = 0;
  while (chunks.length < count) {
    if (i >= text.length) {
      text = `${text} ${text}`;
    }
    let len = 1 + Math.floor(rand() * 8);
    if (text[i] === " " && i + 1 < text.length) {
      i += 1;
    }
    len = Math.min(len, text.length - i);
    chunks.push(text.slice(i, i + len));
    i += len;
  }
  return chunks;
}

const browserSource = `
import { prepare, layout, clearCache } from "@chenglou/pretext";

export async function ensureInterFont(fontBytes) {
  const face = new FontFace("Inter", fontBytes, { style: "normal", weight: "400" });
  await face.load();
  document.fonts.add(face);
  await document.fonts.load(${JSON.stringify(FONT)}, "Hamburgelfonsix");
  const ok = document.fonts.check(${JSON.stringify(FONT)}, "Hamburgelfonsix");
  if (!ok) throw new Error("Inter font failed document.fonts.check");
}

export function runStreamProbe(input) {
  const { tokensByN, widthPx, font, lineHeightPx, cellWallCapMs, tokenCounts } = input;
  const rows = [];
  let sink = 0;

  for (const n of tokenCounts) {
    const tokens = tokensByN[String(n)];
    clearCache();

    // Untimed warmup so the first published token is not a cold-isolate cliff.
    {
      let warm = "";
      for (let t = 0; t < Math.min(8, tokens.length); t++) {
        warm += tokens[t];
        const prepared = prepare(warm, font);
        sink += layout(prepared, widthPx, lineHeightPx).height;
      }
      clearCache();
    }

    let accumulated = "";
    const perTokenMs = new Array(n);
    let lastHeight = 0;
    let lastLines = 0;
    const streamT0 = performance.now();

    for (let t = 0; t < n; t++) {
      accumulated += tokens[t];
      const t0 = performance.now();
      const prepared = prepare(accumulated, font);
      const measured = layout(prepared, widthPx, lineHeightPx);
      const dt = performance.now() - t0;
      perTokenMs[t] = dt;
      lastHeight = measured.height;
      lastLines = measured.lineCount;
      sink += measured.height;
    }

    const totalStreamMs = performance.now() - streamT0;
    const sorted = perTokenMs.slice().sort((a, b) => a - b);
    const p95TokenMs = percentile(sorted, 95);
    const meanTokenMs = perTokenMs.reduce((a, b) => a + b, 0) / n;
    const maxTokenMs = sorted[sorted.length - 1];
    const lastTokenMs = perTokenMs[n - 1];

    rows.push({
      n,
      totalStreamMs,
      lastTokenMs,
      p95TokenMs,
      meanTokenMs,
      maxTokenMs,
      fitsCellWallCap: totalStreamMs <= cellWallCapMs,
      finalHeightPx: lastHeight,
      finalLineCount: lastLines,
      accumulatedChars: accumulated.length,
    });
  }

  if (sink < 0) throw new Error("unreachable sink guard");
  return rows;
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return NaN;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (p / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  const w = idx - lo;
  return sortedAsc[lo] * (1 - w) + sortedAsc[hi] * w;
}
`;

async function buildBundle(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const entry = path.join(OUT_DIR, "probe-entry.ts");
  writeFileSync(entry, browserSource);
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    globalName: "StreamFeasibilityProbe",
    outfile: BUNDLE_PATH,
    platform: "browser",
    target: ["chrome120"],
    write: true,
  });
}

function fmt(n: number, digits = 2): string {
  return n.toFixed(digits);
}

function printTable(rows: ProbeRow[]): void {
  const header = [
    "N".padStart(5),
    "total_ms".padStart(12),
    "last_ms".padStart(10),
    "p95_ms".padStart(10),
    "mean_ms".padStart(10),
    "max_ms".padStart(10),
    "fits_60s".padStart(9),
  ].join("  ");
  console.log(header);
  console.log("-".repeat(header.length));
  for (const row of rows) {
    console.log(
      [
        String(row.n).padStart(5),
        fmt(row.totalStreamMs).padStart(12),
        fmt(row.lastTokenMs).padStart(10),
        fmt(row.p95TokenMs).padStart(10),
        fmt(row.meanTokenMs).padStart(10),
        fmt(row.maxTokenMs).padStart(10),
        (row.fitsCellWallCap ? "yes" : "NO").padStart(9),
      ].join("  "),
    );
  }
}

async function main(): Promise<void> {
  const maxN = Math.max(...TOKEN_COUNTS);
  const allTokens = chunkBpeLike(PROSE, maxN, SEED);
  const fixtureHash = createHash("sha256").update(allTokens.join("\0")).digest("hex").slice(0, 16);
  const tokensByN: Record<string, string[]> = {};
  for (const n of TOKEN_COUNTS) {
    tokensByN[String(n)] = allTokens.slice(0, n);
  }

  await buildBundle();
  const fontBytes = readFileSync(FONT_PATH);
  const bundleJs = readFileSync(BUNDLE_PATH, "utf8");

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><title>stream feasibility probe</title></head><body></body></html>`,
    { waitUntil: "domcontentloaded" },
  );
  await page.addScriptTag({ content: bundleJs });
  await page.evaluate(async (bytes) => {
    const api = (window as unknown as { StreamFeasibilityProbe: { ensureInterFont: (b: ArrayBuffer) => Promise<void> } })
      .StreamFeasibilityProbe;
    await api.ensureInterFont(new Uint8Array(bytes).buffer);
  }, [...fontBytes]);

  const rows = (await page.evaluate(
    (input) => {
      const api = (
        window as unknown as {
          StreamFeasibilityProbe: {
            runStreamProbe: (i: typeof input) => ProbeRow[];
          };
        }
      ).StreamFeasibilityProbe;
      return api.runStreamProbe(input);
    },
    {
      tokensByN,
      widthPx: WIDTH_PX,
      font: FONT,
      lineHeightPx: LINE_HEIGHT_PX,
      cellWallCapMs: CELL_WALL_CAP_MS,
      tokenCounts: [...TOKEN_COUNTS],
    },
  )) as ProbeRow[];

  const version = await page.evaluate(() => navigator.userAgent);
  await browser.close();

  const result: ProbeResult = {
    kind: "rough-headless-chromium-feasibility-probe",
    notPublishable: true,
    browser: version,
    font: FONT,
    widthPx: WIDTH_PX,
    lineHeightPx: LINE_HEIGHT_PX,
    cellWallCapMs: CELL_WALL_CAP_MS,
    seed: SEED,
    chunking: "bpe-like-1-8-chars",
    fixtureHash,
    tokenCountGenerated: maxN,
    rows,
  };

  const outJson = path.join(OUT_DIR, "probe-result.json");
  writeFileSync(outJson, `${JSON.stringify(result, null, 2)}\n`);

  console.log("");
  console.log("Rough headless Chromium feasibility probe (NOT publishable Mac mini data)");
  console.log(
    `font=${FONT}; width=${WIDTH_PX}px; lineHeight=${LINE_HEIGHT_PX}px; wallCap=${CELL_WALL_CAP_MS}ms; seed=${SEED}; fixture=${fixtureHash}`,
  );
  console.log("");
  printTable(rows);
  console.log("");
  console.log(`Wrote ${outJson}`);

  // Keep the JSON for the decision write-up; drop the esbuild scratch entry/bundle.
  rmSync(path.join(OUT_DIR, "probe-entry.ts"), { force: true });
  rmSync(BUNDLE_PATH, { force: true });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
