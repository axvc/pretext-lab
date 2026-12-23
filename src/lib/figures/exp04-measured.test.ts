import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "@/lib/results/schema";
import { PERCENTILE_POLICY } from "@/lib/results/policy";
import {
  EXP04_BROWSERS,
  EXP04_EXPECTED_RUNS,
  EXP04_FRAME_BUDGET_MS,
  EXP04_HALF_FRAME_BUDGET_MS,
  EXP04_PRIMARY_CAMPAIGN_ID,
  EXP04_RUNS_PER_BROWSER,
  EXP04_STRATEGIES,
  aggregateExp04FrameBudget,
  aggregateExp04PerToken,
  isCompleteStreamCell,
  pointsForFrameBudget,
  pointsForPerToken,
  type Exp04CellLike,
  type Exp04RunLike,
} from "./exp04-measured";
import { loadExp04FrameBudget, loadExp04PerToken, loadExp04Runs } from "./load-exp04";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const runsDir = path.join(repoRoot, "results/runs/04-streaming-harness");

function cell(
  partial: Partial<Exp04CellLike> &
    Pick<Exp04CellLike, "strategy"> & { tokenCount: number; samples: number[] },
): Exp04CellLike {
  const { tokenCount, samples, ...rest } = partial;
  const cumulativeMs = samples.reduce((sum, value) => sum + value, 0);
  const exceedances = samples.filter((value) => value > EXP04_FRAME_BUDGET_MS).length;
  return {
    input: { tokenCount },
    nSamples: samples.length,
    summary:
      samples.length === 0
        ? null
        : {
            p50: samples[0]!,
            max: Math.max(...samples),
            n: samples.length,
          },
    cumulativeMs: samples.length === 0 ? null : cumulativeMs,
    frameBudgetExceedances: samples.length === 0 ? null : exceedances,
    frameBudgetMs: EXP04_FRAME_BUDGET_MS,
    error: null,
    ...rest,
    samples,
  };
}

function run(
  browser: string,
  cells: Exp04CellLike[],
  overrides: Partial<Exp04RunLike> = {},
): Exp04RunLike {
  return {
    campaignId: EXP04_PRIMARY_CAMPAIGN_ID,
    status: "accepted",
    host: { browser: { name: browser } },
    page: {
      env: { timerPrecisionMs: browser === "Chrome" ? 0.1 : 1 },
      cells,
    },
    ...overrides,
  };
}

function nineRuns(
  cellFor: (browser: string, repeatIndex: number) => Exp04CellLike[],
): Exp04RunLike[] {
  const runs: Exp04RunLike[] = [];
  for (const browser of EXP04_BROWSERS) {
    for (let i = 0; i < EXP04_RUNS_PER_BROWSER; i++) {
      runs.push(run(browser, cellFor(browser, i)));
    }
  }
  return runs;
}

describe("aggregateExp04PerToken", () => {
  it("takes the median across three repeats at each token index", () => {
    const exactNine = nineRuns((browser, i) => [
      cell({
        strategy: "pretext",
        tokenCount: 3,
        samples:
          browser === "Chrome"
            ? [
                [0.1, 0.2, 0.3],
                [0.3, 0.4, 0.5],
                [0.5, 0.6, 0.7],
              ][i]!
            : [1, 1, 1],
      }),
      cell({ strategy: "dom", tokenCount: 3, samples: [0.2, 0.2, 0.2] }),
      cell({ strategy: "canvas", tokenCount: 3, samples: [0, 0, 0] }),
    ]);

    const points = aggregateExp04PerToken(exactNine, { tokenCount: 3 });
    const chromePretext = pointsForPerToken(points, {
      browser: "Chrome",
      strategy: "pretext",
      tokenCount: 3,
    });
    expect(chromePretext).toHaveLength(3);
    expect(chromePretext.map((p) => p.latencyMs)).toEqual([0.3, 0.4, 0.5]);
    expect(chromePretext.every((p) => p.runsUsed === 3)).toBe(true);
  });

  it("skips empty sample cells and still aggregates remaining repeats", () => {
    const exactNine = nineRuns((browser, i) => [
      cell({
        strategy: "dom",
        tokenCount: 2,
        samples: browser === "Safari" && i === 0 ? [] : [0.5, 0.5],
        ...(browser === "Safari" && i === 0
          ? {
              summary: null,
              cumulativeMs: null,
              frameBudgetExceedances: null,
              error: { name: "Error", message: "failed" },
            }
          : {}),
      }),
      cell({ strategy: "canvas", tokenCount: 2, samples: [0.1, 0.1] }),
      cell({ strategy: "pretext", tokenCount: 2, samples: [0.2, 0.2] }),
    ]);

    const points = aggregateExp04PerToken(exactNine, {
      tokenCount: 2,
      expectExactCount: true,
    });
    const safariDom = pointsForPerToken(points, {
      browser: "Safari",
      strategy: "dom",
      tokenCount: 2,
    });
    // Two contributing Safari runs still produce a series; the empty run is skipped.
    expect(safariDom).toHaveLength(2);
    expect(safariDom.every((p) => p.runsUsed === 2)).toBe(true);
    expect(safariDom.every((p) => p.status === "ok")).toBe(true);
  });

  it("emits a no-samples gap when every repeat is empty", () => {
    const exactNine = nineRuns((browser) => [
      cell({
        strategy: "dom",
        tokenCount: 2,
        samples: browser === "Firefox" ? [] : [0.5, 0.5],
        ...(browser === "Firefox"
          ? {
              summary: null,
              cumulativeMs: null,
              frameBudgetExceedances: null,
              error: { name: "Error", message: "failed" },
            }
          : {}),
      }),
      cell({ strategy: "canvas", tokenCount: 2, samples: [0.1, 0.1] }),
      cell({ strategy: "pretext", tokenCount: 2, samples: [0.2, 0.2] }),
    ]);

    const points = aggregateExp04PerToken(exactNine, { tokenCount: 2 });
    const firefoxDom = pointsForPerToken(points, {
      browser: "Firefox",
      strategy: "dom",
      tokenCount: 2,
    });
    expect(firefoxDom).toHaveLength(1);
    expect(firefoxDom[0]!.status).toBe("no-samples");
    expect(firefoxDom[0]!.latencyMs).toBeNull();
  });

  it("throws when accepted run count is wrong under expectExactCount", () => {
    expect(() =>
      aggregateExp04PerToken([run("Chrome", [cell({ strategy: "dom", tokenCount: 1, samples: [1] })])], {
        expectExactCount: true,
      }),
    ).toThrow(/expected 9 accepted runs/);
  });
});

describe("isCompleteStreamCell", () => {
  it("rejects truncated or short sample lists for the requested N", () => {
    expect(
      isCompleteStreamCell(
        cell({ strategy: "pretext", tokenCount: 2000, samples: Array(100).fill(0.1) }),
        2000,
      ),
    ).toBe(false);
    expect(
      isCompleteStreamCell(
        cell({
          strategy: "pretext",
          tokenCount: 2000,
          samples: Array(2000).fill(0.1),
          truncated: true,
          stopReason: "timed-budget",
        }),
        2000,
      ),
    ).toBe(false);
    expect(
      isCompleteStreamCell(
        cell({ strategy: "pretext", tokenCount: 4, samples: [1, 1, 1, 1] }),
        4,
      ),
    ).toBe(true);
  });
});

describe("aggregateExp04FrameBudget", () => {
  it("medians cumulativeMs and pools samples for max", () => {
    const exactNine = nineRuns((browser, i) => {
      const pretextSamples =
        browser === "Chrome"
          ? [
              [1, 1, 1, 1],
              [2, 2, 2, 2],
              [3, 3, 3, 10],
            ][i]!
          : [1, 1, 1, 1];
      return [
        cell({ strategy: "pretext", tokenCount: 4, samples: pretextSamples }),
        cell({ strategy: "dom", tokenCount: 4, samples: [1, 1, 1, 1] }),
        cell({ strategy: "canvas", tokenCount: 4, samples: [0.1, 0.1, 0.1, 0.1] }),
      ];
    });

    const points = aggregateExp04FrameBudget(exactNine, { tokenCount: 4 });
    const chromePretext = pointsForFrameBudget(points, {
      browser: "Chrome",
      strategy: "pretext",
      tokenCount: 4,
    })[0]!;
    expect(chromePretext.cumulativeMs).toBe(8); // median of 4, 8, 19
    expect(chromePretext.maxMs).toBe(10);
    expect(chromePretext.exceedances).toBe(0);
    expect(chromePretext.exceedanceRate).toBe(0);
    expect(chromePretext.tokenSamples).toBe(12);
    // 12 pooled samples are below the p99 publication floor.
    expect(chromePretext.p99Ms).toBeNull();
  });

  it("counts frame-budget exceedances across repeats", () => {
    const spike = EXP04_FRAME_BUDGET_MS + 1;
    const exactNine = nineRuns((browser, i) => [
      cell({
        strategy: "dom",
        tokenCount: 2,
        samples: browser === "Firefox" && i === 0 ? [1, spike] : [1, 1],
      }),
      cell({ strategy: "canvas", tokenCount: 2, samples: [0.1, 0.1] }),
      cell({ strategy: "pretext", tokenCount: 2, samples: [0.2, 0.2] }),
    ]);

    const points = aggregateExp04FrameBudget(exactNine, { tokenCount: 2 });
    const firefoxDom = pointsForFrameBudget(points, {
      browser: "Firefox",
      strategy: "dom",
      tokenCount: 2,
    })[0]!;
    expect(firefoxDom.exceedances).toBe(1);
    expect(firefoxDom.maxMs).toBe(spike);
    expect(firefoxDom.exceedanceRate).toBeCloseTo(1 / 6);
  });

  it("suppresses full-N cumulative bars for truncated cells", () => {
    const exactNine = nineRuns((browser) => {
      const truncated = browser === "Chrome";
      const samples = truncated
        ? Array(100).fill(0.08)
        : Array(2000).fill(0.1);
      return [
        cell({
          strategy: "pretext",
          tokenCount: 2000,
          samples,
          truncated,
          stopReason: truncated ? "timed-budget" : undefined,
          cumulativeMs: samples.reduce((sum: number, value: number) => sum + value, 0),
        }),
        cell({ strategy: "dom", tokenCount: 2000, samples: Array(2000).fill(0.2) }),
        cell({ strategy: "canvas", tokenCount: 2000, samples: Array(2000).fill(0.05) }),
      ];
    });

    const points = aggregateExp04FrameBudget(exactNine, { tokenCount: 2000 });
    const chromePretext = pointsForFrameBudget(points, {
      browser: "Chrome",
      strategy: "pretext",
      tokenCount: 2000,
    })[0]!;
    expect(chromePretext.status).toBe("truncated");
    expect(chromePretext.cumulativeMs).toBeNull();
    expect(chromePretext.p99Ms).toBeNull();
    expect(chromePretext.maxMs).toBeNull();
    expect(chromePretext.truncatedRuns).toBe(3);
    expect(chromePretext.runsUsed).toBe(0);
    expect(chromePretext.stopReason).toBe("timed-budget");

    const chromeDom = pointsForFrameBudget(points, {
      browser: "Chrome",
      strategy: "dom",
      tokenCount: 2000,
    })[0]!;
    expect(chromeDom.status).toBe("ok");
    expect(chromeDom.cumulativeMs).toBeCloseTo(400, 5);
  });

  it("omits pooled p99 when complete samples are below the publication floor", () => {
    // Three complete repeats of N=100 => 300 samples < p99MinN (500).
    const tokenCount = 100;
    expect(tokenCount * EXP04_RUNS_PER_BROWSER).toBeLessThan(PERCENTILE_POLICY.p99MinN);

    const exactNine = nineRuns(() => [
      cell({
        strategy: "pretext",
        tokenCount,
        samples: Array(tokenCount).fill(0.4),
      }),
      cell({
        strategy: "dom",
        tokenCount,
        samples: Array(tokenCount).fill(0.3),
      }),
      cell({
        strategy: "canvas",
        tokenCount,
        samples: Array(tokenCount).fill(0.1),
      }),
    ]);

    const points = aggregateExp04FrameBudget(exactNine, { tokenCount });
    const chromePretext = pointsForFrameBudget(points, {
      browser: "Chrome",
      strategy: "pretext",
      tokenCount,
    })[0]!;
    expect(chromePretext.status).toBe("ok");
    expect(chromePretext.tokenSamples).toBe(tokenCount * EXP04_RUNS_PER_BROWSER);
    expect(chromePretext.cumulativeMs).toBeCloseTo(40, 5);
    expect(chromePretext.maxMs).toBe(0.4);
    expect(chromePretext.p99Ms).toBeNull();
  });
});

describe("aggregateExp04PerToken truncation", () => {
  it("skips truncated repeats so a short cell cannot shorten the full-N series", () => {
    const exactNine = nineRuns((browser, i) => {
      const samples =
        browser === "Safari" && i === 0
          ? Array(50).fill(0.5)
          : Array(200).fill(0.2);
      return [
        cell({
          strategy: "dom",
          tokenCount: 200,
          samples,
          truncated: browser === "Safari" && i === 0,
          stopReason: browser === "Safari" && i === 0 ? "timed-budget" : undefined,
        }),
        cell({ strategy: "canvas", tokenCount: 200, samples: Array(200).fill(0.1) }),
        cell({ strategy: "pretext", tokenCount: 200, samples: Array(200).fill(0.3) }),
      ];
    });

    const points = aggregateExp04PerToken(exactNine, { tokenCount: 200 });
    const safariDom = pointsForPerToken(points, {
      browser: "Safari",
      strategy: "dom",
      tokenCount: 200,
    });
    expect(safariDom).toHaveLength(200);
    expect(safariDom.every((p) => p.runsUsed === 2)).toBe(true);
    expect(safariDom.every((p) => p.truncatedRuns === 1)).toBe(true);
    expect(safariDom.every((p) => p.status === "ok")).toBe(true);
  });
});

describe("loadExp04 from committed results", () => {
  it("loads exactly nine accepted bpe2 runs", () => {
    const runs = loadExp04Runs(EXP04_PRIMARY_CAMPAIGN_ID);
    expect(runs).toHaveLength(EXP04_EXPECTED_RUNS);
    for (const browser of EXP04_BROWSERS) {
      expect(runs.filter((r) => r.host.browser.name === browser)).toHaveLength(
        EXP04_RUNS_PER_BROWSER,
      );
    }
  });

  it("builds per-token series for N=2000 with three strategies per browser", () => {
    const points = loadExp04PerToken(EXP04_PRIMARY_CAMPAIGN_ID, { tokenCount: 2000 });
    for (const browser of EXP04_BROWSERS) {
      for (const strategy of EXP04_STRATEGIES) {
        const series = pointsForPerToken(points, { browser, strategy, tokenCount: 2000 });
        expect(series.length).toBe(2000);
        expect(series.every((p) => p.status === "ok")).toBe(true);
        expect(series.every((p) => p.runsUsed === EXP04_RUNS_PER_BROWSER)).toBe(true);
      }
    }
  });

  it("reports zero 16.67 ms exceedances and one token above 8.33 ms across accepted cells", () => {
    const files = readdirSync(runsDir).filter((name) => name.endsWith(".json"));
    let exceedances = 0;
    let aboveHalf = 0;
    let tokenSamples = 0;
    let worst = 0;

    for (const file of files) {
      const parsed = parseRunRecord(JSON.parse(readFileSync(path.join(runsDir, file), "utf8")));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok || parsed.value.status !== "accepted") continue;
      for (const streamCell of parsed.value.page.cells) {
        const record = streamCell as {
          samples: number[];
          frameBudgetExceedances?: number;
        };
        tokenSamples += record.samples.length;
        if (typeof record.frameBudgetExceedances === "number") {
          exceedances += record.frameBudgetExceedances;
        }
        for (const sample of record.samples) {
          if (sample > EXP04_HALF_FRAME_BUDGET_MS) aboveHalf += 1;
          if (sample > worst) worst = sample;
        }
      }
    }

    expect(exceedances).toBe(0);
    expect(aboveHalf).toBe(1);
    expect(worst).toBe(13);
    expect(tokenSamples).toBeGreaterThan(0);
  });

  it("loads frame-budget points with cumulative medians for N=2000", () => {
    const points = loadExp04FrameBudget(EXP04_PRIMARY_CAMPAIGN_ID, { tokenCount: 2000 });
    expect(points).toHaveLength(EXP04_BROWSERS.length * EXP04_STRATEGIES.length);
    expect(points.every((p) => p.status === "ok")).toBe(true);
    expect(points.every((p) => p.exceedanceRate === 0)).toBe(true);

    const chrome = pointsForFrameBudget(points, { browser: "Chrome", tokenCount: 2000 });
    const byStrategy = Object.fromEntries(chrome.map((p) => [p.strategy, p.cumulativeMs]));
    expect(byStrategy.canvas).toBeCloseTo(57.7, 0);
    expect(byStrategy.dom).toBeCloseTo(553.1, 0);
    expect(byStrategy.pretext).toBeCloseTo(757.1, 0);
  });
});
