/**
 * Citeable Exp 04 report stats derived from committed stream runs.
 * Keeps the lab report page tied to loaders instead of hand-copied literals.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STREAM_FIXTURE_DEFAULTS,
  streamFixture,
  type StreamChunkMode,
} from "@/lib/bench/stream-fixtures";
import { parseRunRecord } from "@/lib/results/schema";
import {
  EXP04_BROWSERS,
  EXP04_FIXED_CAMPAIGN_ID,
  EXP04_FRAME_BUDGET_MS,
  EXP04_HALF_FRAME_BUDGET_MS,
  EXP04_MORNING_BPE_CAMPAIGN_ID,
  EXP04_PRIMARY_CAMPAIGN_ID,
  EXP04_STRATEGIES,
  EXP04_TOKEN_COUNTS,
  aggregateExp04FrameBudget,
  fixtureCharsFor,
  type Exp04Browser,
  type Exp04Strategy,
  type Exp04TokenCount,
  type FrameBudgetPoint,
} from "./exp04-measured";
import { loadExp04Runs } from "./load-exp04";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNS_DIR = path.join(repoRoot, "results/runs/04-streaming-harness");

/** Round to 0.1 ms, drop trailing .0 for whole numbers. */
export function formatStreamMs(ms: number): string {
  const rounded = Math.round(ms * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatSlope(slope: number): string {
  return slope.toFixed(2);
}

export function logLogSlope(ySmall: number, yLarge: number, nSmall: number, nLarge: number): number {
  return Math.log(yLarge / ySmall) / Math.log(nLarge / nSmall);
}

function requirePoint(
  points: readonly FrameBudgetPoint[],
  browser: Exp04Browser,
  strategy: Exp04Strategy,
  tokenCount: number,
): FrameBudgetPoint {
  const point = points.find(
    (p) => p.browser === browser && p.strategy === strategy && p.tokenCount === tokenCount,
  );
  if (!point || point.cumulativeMs === null) {
    throw new Error(`missing cumulativeMs for ${browser}/${strategy}/N=${tokenCount}`);
  }
  return point;
}

/** Per-N fixture facts for one chunk mode. */
export type Exp04FixtureMeta = {
  chars: number;
  vocabularySize: number;
  /** `params.paragraphCount` from the run export (paragraphs generated before slice). */
  generatedParagraphCount: number;
  /** Paragraphs present in the measured text after slicing to N tokens. */
  measuredParagraphCount: number;
};

export type Exp04FixturesByMode = Record<Exp04TokenCount, Exp04FixtureMeta>;

export type Exp04Fixtures = {
  seed: number;
  bpe: Exp04FixturesByMode;
  fixed: Exp04FixturesByMode;
};

function runFixtureMeta(
  runs: ReturnType<typeof loadExp04Runs>,
  tokenCount: number,
): { chars: number; generatedParagraphCount: number; vocabularySize: number } {
  for (const run of runs) {
    for (const fixture of run.page.fixtures ?? []) {
      if (fixture.tokenCount !== tokenCount) continue;
      const chars = typeof fixture.chars === "number" ? fixture.chars : null;
      const params = fixture.params as
        | { paragraphCount?: number; vocabularySize?: number }
        | undefined;
      const generatedParagraphCount =
        typeof params?.paragraphCount === "number" ? params.paragraphCount : null;
      const vocabularySize =
        typeof params?.vocabularySize === "number" ? params.vocabularySize : null;
      if (chars === null || generatedParagraphCount === null || vocabularySize === null) {
        throw new Error(`incomplete fixture metadata for N=${tokenCount}`);
      }
      return { chars, generatedParagraphCount, vocabularySize };
    }
  }
  throw new Error(`fixture missing for N=${tokenCount}`);
}

/**
 * Build per-N fixture metadata from streamFixture, cross-checked against
 * committed run exports for chars, vocabulary, and generated paragraph count.
 */
export function buildExp04Fixtures(): Exp04Fixtures {
  const seed = STREAM_FIXTURE_DEFAULTS.seed;
  const primaryRuns = loadExp04Runs(EXP04_PRIMARY_CAMPAIGN_ID);
  const fixedRuns = loadExp04Runs(EXP04_FIXED_CAMPAIGN_ID);

  const bpe = {} as Exp04FixturesByMode;
  const fixed = {} as Exp04FixturesByMode;

  for (const tokenCount of EXP04_TOKEN_COUNTS) {
    for (const [mode, runs, bucket] of [
      ["bpe-like", primaryRuns, bpe],
      ["fixed", fixedRuns, fixed],
    ] as const) {
      const generated = streamFixture({
        seed,
        mode: mode as StreamChunkMode,
        tokenCount,
        fixedChunkSize: mode === "fixed" ? STREAM_FIXTURE_DEFAULTS.fixedChunkSize : undefined,
      });
      const measuredParagraphCount = generated.text.split("\n\n").length;
      const fromRuns = runFixtureMeta(runs, tokenCount);
      const charsFromRuns = fixtureCharsFor(runs, tokenCount);

      if (charsFromRuns !== fromRuns.chars) {
        throw new Error(`fixtureCharsFor mismatch at ${mode} N=${tokenCount}`);
      }
      if (generated.exportMeta.chars !== fromRuns.chars) {
        throw new Error(
          `streamFixture chars ${generated.exportMeta.chars} != run chars ${fromRuns.chars} at ${mode} N=${tokenCount}`,
        );
      }
      if (generated.exportMeta.params.vocabularySize !== fromRuns.vocabularySize) {
        throw new Error(
          `streamFixture vocabulary ${generated.exportMeta.params.vocabularySize} != run ${fromRuns.vocabularySize} at ${mode} N=${tokenCount}`,
        );
      }
      if (generated.exportMeta.params.paragraphCount !== fromRuns.generatedParagraphCount) {
        throw new Error(
          `streamFixture paragraphCount ${generated.exportMeta.params.paragraphCount} != run ${fromRuns.generatedParagraphCount} at ${mode} N=${tokenCount}`,
        );
      }

      bucket[tokenCount] = {
        chars: fromRuns.chars,
        vocabularySize: fromRuns.vocabularySize,
        generatedParagraphCount: fromRuns.generatedParagraphCount,
        measuredParagraphCount,
      };
    }
  }

  return { seed, bpe, fixed };
}

export type WorstToken = {
  ms: number;
  browser: Exp04Browser;
  strategy: Exp04Strategy;
  tokenCount: number;
  campaignId: string;
};

export type Exp04ReportStats = {
  primaryCampaignId: typeof EXP04_PRIMARY_CAMPAIGN_ID;
  fixedCampaignId: typeof EXP04_FIXED_CAMPAIGN_ID;
  morningCampaignId: typeof EXP04_MORNING_BPE_CAMPAIGN_ID;
  frameBudgetMs: number;
  halfFrameBudgetMs: number;
  tokenSamplesPublishable: number;
  exceedances60: number;
  exceedancesHalf: number;
  worstToken: WorstToken;
  morningAccepted: number;
  morningRejected: number;
  fixtures: Exp04Fixtures;
  /** @deprecated Prefer fixtures.bpe[2000] / fixtures.fixed[2000]. */
  fixtureN2000: {
    bpe: { chars: number; paragraphCount: number; vocabularySize: number };
    fixed: { chars: number; paragraphCount: number; vocabularySize: number };
  };
  /** Median cumulativeMs strings at N=2000: browser -> strategy -> { bpe, fixed }. */
  cumulativeN2000: Record<
    Exp04Browser,
    Record<Exp04Strategy, { bpe: string; fixed: string; bpeRaw: number; fixedRaw: number }>
  >;
  /** Median cumulativeMs on the primary campaign at each measured N. */
  cumulativePrimary: Record<
    Exp04Browser,
    Record<Exp04Strategy, Record<250 | 1000 | 2000, { label: string; raw: number }>>
  >;
  /** Log-log slopes from N=250 to N=2000 on the primary campaign. */
  slopes: Record<
    Exp04Strategy,
    { min: string; max: string; byBrowser: Record<Exp04Browser, string> }
  >;
  timerPrecision: Record<Exp04Browser, number>;
  browserVersions: Record<Exp04Browser, string>;
};

/**
 * Scan accepted runs in the named campaigns for token totals and exceedances.
 */
export function scanTokenHeadroom(
  campaignIds: readonly string[],
): {
  tokenSamples: number;
  exceedances60: number;
  exceedancesHalf: number;
  worstToken: WorstToken | null;
} {
  const files = readdirSync(RUNS_DIR).filter((name) => name.endsWith(".json"));
  let tokenSamples = 0;
  let exceedances60 = 0;
  let exceedancesHalf = 0;
  let worstToken: WorstToken | null = null;

  for (const file of files) {
    const parsed = parseRunRecord(JSON.parse(readFileSync(path.join(RUNS_DIR, file), "utf8")));
    if (!parsed.ok) {
      throw new Error(`Invalid run record ${file}: ${parsed.errors.join("; ")}`);
    }
    const run = parsed.value;
    if (run.status !== "accepted") continue;
    const campaignId = run.campaignId;
    if (typeof campaignId !== "string" || !campaignIds.includes(campaignId)) continue;

    const browserName = run.host.browser.name;
    if (!(EXP04_BROWSERS as readonly string[]).includes(browserName)) continue;
    const browser = browserName as Exp04Browser;

    for (const cell of run.page.cells) {
      if (!(EXP04_STRATEGIES as readonly string[]).includes(cell.strategy)) continue;
      const strategy = cell.strategy as Exp04Strategy;
      const tokenCount = cell.input.tokenCount;
      if (typeof tokenCount !== "number") continue;

      for (const sample of cell.samples) {
        tokenSamples += 1;
        if (sample > EXP04_FRAME_BUDGET_MS) exceedances60 += 1;
        if (sample > EXP04_HALF_FRAME_BUDGET_MS) {
          exceedancesHalf += 1;
          if (worstToken === null || sample > worstToken.ms) {
            worstToken = {
              ms: sample,
              browser,
              strategy,
              tokenCount,
              campaignId,
            };
          }
        }
      }
    }
  }

  return { tokenSamples, exceedances60, exceedancesHalf, worstToken };
}

function countMorningStatuses(): { accepted: number; rejected: number } {
  const files = readdirSync(RUNS_DIR).filter((name) => name.endsWith(".json"));
  let accepted = 0;
  let rejected = 0;
  for (const file of files) {
    const parsed = parseRunRecord(JSON.parse(readFileSync(path.join(RUNS_DIR, file), "utf8")));
    if (!parsed.ok) continue;
    if (parsed.value.campaignId !== EXP04_MORNING_BPE_CAMPAIGN_ID) continue;
    if (parsed.value.status === "accepted") accepted += 1;
    if (parsed.value.status === "rejected") rejected += 1;
  }
  return { accepted, rejected };
}

/** Build all citeable numbers for the Experiment 04 lab report page. */
export function buildExp04ReportStats(): Exp04ReportStats {
  const primaryRuns = loadExp04Runs(EXP04_PRIMARY_CAMPAIGN_ID);
  const fixedRuns = loadExp04Runs(EXP04_FIXED_CAMPAIGN_ID);
  const primaryFb = aggregateExp04FrameBudget(primaryRuns, {
    campaignId: EXP04_PRIMARY_CAMPAIGN_ID,
  });
  const fixedFb = aggregateExp04FrameBudget(fixedRuns, {
    campaignId: EXP04_FIXED_CAMPAIGN_ID,
  });

  const headroom = scanTokenHeadroom([EXP04_PRIMARY_CAMPAIGN_ID, EXP04_FIXED_CAMPAIGN_ID]);
  if (headroom.exceedances60 !== 0) {
    throw new Error(
      `buildExp04ReportStats: expected zero 60 fps exceedances, got ${headroom.exceedances60}`,
    );
  }
  if (headroom.exceedancesHalf !== 1 || headroom.worstToken === null) {
    throw new Error(
      `buildExp04ReportStats: expected exactly one half-frame exceedance with a worst token, got ${headroom.exceedancesHalf}`,
    );
  }
  const worstToken = headroom.worstToken;
  const morning = countMorningStatuses();
  const fixtures = buildExp04Fixtures();

  const cumulativeN2000 = {} as Exp04ReportStats["cumulativeN2000"];
  const cumulativePrimary = {} as Exp04ReportStats["cumulativePrimary"];
  for (const browser of EXP04_BROWSERS) {
    cumulativeN2000[browser] = {} as Exp04ReportStats["cumulativeN2000"][Exp04Browser];
    cumulativePrimary[browser] = {} as Exp04ReportStats["cumulativePrimary"][Exp04Browser];
    for (const strategy of EXP04_STRATEGIES) {
      const bpe = requirePoint(primaryFb, browser, strategy, 2000);
      const fixed = requirePoint(fixedFb, browser, strategy, 2000);
      cumulativeN2000[browser][strategy] = {
        bpe: formatStreamMs(bpe.cumulativeMs!),
        fixed: formatStreamMs(fixed.cumulativeMs!),
        bpeRaw: bpe.cumulativeMs!,
        fixedRaw: fixed.cumulativeMs!,
      };

      cumulativePrimary[browser][strategy] =
        {} as Exp04ReportStats["cumulativePrimary"][Exp04Browser][Exp04Strategy];
      for (const tokenCount of EXP04_TOKEN_COUNTS) {
        const point = requirePoint(primaryFb, browser, strategy, tokenCount);
        cumulativePrimary[browser][strategy][tokenCount] = {
          label: formatStreamMs(point.cumulativeMs!),
          raw: point.cumulativeMs!,
        };
      }
    }
  }

  const slopes = {} as Exp04ReportStats["slopes"];
  for (const strategy of EXP04_STRATEGIES) {
    const byBrowser = {} as Record<Exp04Browser, string>;
    const raw: number[] = [];
    for (const browser of EXP04_BROWSERS) {
      const small = requirePoint(primaryFb, browser, strategy, 250);
      const large = requirePoint(primaryFb, browser, strategy, 2000);
      const slope = logLogSlope(small.cumulativeMs!, large.cumulativeMs!, 250, 2000);
      raw.push(slope);
      byBrowser[browser] = formatSlope(slope);
    }
    slopes[strategy] = {
      min: formatSlope(Math.min(...raw)),
      max: formatSlope(Math.max(...raw)),
      byBrowser,
    };
  }

  const timerPrecision = {} as Record<Exp04Browser, number>;
  const browserVersions = {} as Record<Exp04Browser, string>;
  for (const run of primaryRuns) {
    const browser = run.host.browser.name as Exp04Browser;
    if (timerPrecision[browser] === undefined) {
      const precision = run.page.env?.timerPrecisionMs;
      if (typeof precision !== "number") {
        throw new Error(`missing timerPrecisionMs for ${browser}`);
      }
      timerPrecision[browser] = precision;
      browserVersions[browser] = run.host.browser.version;
    }
  }

  return {
    primaryCampaignId: EXP04_PRIMARY_CAMPAIGN_ID,
    fixedCampaignId: EXP04_FIXED_CAMPAIGN_ID,
    morningCampaignId: EXP04_MORNING_BPE_CAMPAIGN_ID,
    frameBudgetMs: EXP04_FRAME_BUDGET_MS,
    halfFrameBudgetMs: EXP04_HALF_FRAME_BUDGET_MS,
    tokenSamplesPublishable: headroom.tokenSamples,
    exceedances60: headroom.exceedances60,
    exceedancesHalf: headroom.exceedancesHalf,
    worstToken,
    morningAccepted: morning.accepted,
    morningRejected: morning.rejected,
    fixtures,
    fixtureN2000: {
      bpe: {
        chars: fixtures.bpe[2000].chars,
        paragraphCount: fixtures.bpe[2000].generatedParagraphCount,
        vocabularySize: fixtures.bpe[2000].vocabularySize,
      },
      fixed: {
        chars: fixtures.fixed[2000].chars,
        paragraphCount: fixtures.fixed[2000].generatedParagraphCount,
        vocabularySize: fixtures.fixed[2000].vocabularySize,
      },
    },
    cumulativeN2000,
    cumulativePrimary,
    slopes,
    timerPrecision,
    browserVersions,
  };
}
