import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "@/lib/results/schema";
import {
  EXP02_CAMPAIGN_ID,
  aggregateExp02Measured,
  type Exp02CellLike,
  type Exp02RunLike,
} from "./exp02-measured";
import {
  EXP02_PRETEXT_STACK_NOTE,
  EXP02_RELAYOUT_WIDTH_NOTE,
  EXP02_REPRESENTATIVE_N,
  buildPrepareLayoutBreakdown,
  componentSumDivergesFromTotal,
  isCompleteRepresentativeN,
  pretextPrepareLayoutCaption,
  pretextStackDivergenceNotes,
} from "./exp02-prepare-layout";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const runsDir = path.join(repoRoot, "results/runs/02-bulk-harness");

function cell(
  partial: Partial<Exp02CellLike> & Pick<Exp02CellLike, "strategy" | "scenario">,
): Exp02CellLike {
  return {
    input: { paragraphCount: 1000 },
    nSamples: 10,
    truncated: false,
    prepareMs: 1,
    summary: { p50: 9, n: 10 },
    ...partial,
  };
}

function run(
  browser: string,
  cells: Exp02CellLike[],
): Exp02RunLike {
  return {
    campaignId: EXP02_CAMPAIGN_ID,
    status: "accepted",
    host: { browser: { name: browser } },
    page: { cells },
  };
}

function matrixCells(): Exp02CellLike[] {
  const strategies = [
    "pretext",
    "dom-batched",
    "dom-thrashed",
    "canvas",
  ] as const;
  const cells: Exp02CellLike[] = [];
  for (const strategy of strategies) {
    cells.push(
      cell({
        strategy,
        scenario: "first-render",
        prepareMs: strategy === "pretext" ? 31 : 5,
        summary: { p50: strategy === "pretext" ? 0.7 : 20, n: 10 },
      }),
      cell({
        strategy,
        scenario: "re-layout",
        prepareMs: 0,
        summary: { p50: strategy === "pretext" ? 0.8 : 10, n: 10 },
      }),
    );
  }
  return cells;
}

describe("buildPrepareLayoutBreakdown", () => {
  it("splits Pretext first-render into prepare + layout and keeps re-layout layout-only", () => {
    const points = aggregateExp02Measured(
      ["Chrome", "Firefox", "Safari"].flatMap((browser) =>
        [0, 1, 2].map(() => run(browser, matrixCells())),
      ),
    );
    const breakdown = buildPrepareLayoutBreakdown(points, 1000);
    const chrome = breakdown.find((b) => b.browser === "Chrome")!;
    const pretext = chrome.strategies.find((s) => s.strategy === "pretext")!;
    expect(pretext.firstRender.segments.map((s) => s.id)).toEqual([
      "prepare",
      "layout",
    ]);
    expect(pretext.firstRender.segments[0]!.ms).toBeCloseTo(31);
    expect(pretext.firstRender.segments[1]!.ms).toBeCloseTo(0.7);
    expect(pretext.reLayout.segments).toEqual([
      { id: "layout", label: "layout", ms: 0.8 },
    ]);

    const batched = chrome.strategies.find((s) => s.strategy === "dom-batched")!;
    expect(batched.firstRender.segments).toHaveLength(1);
    expect(batched.firstRender.segments[0]!.id).toBe("total");
    expect(batched.reLayout.segments[0]!.id).toBe("total");
  });

  it("keeps Pretext stack as component medians and totalMs as per-run total median when they diverge", () => {
    // Three runs where median(prepare)+median(layout) != median(prepare+layout).
    // prepare: 10, 20, 30 -> median 20; layout: 10, 50, 40 -> median 40; sum 60
    // totals: 20, 70, 70 -> median 70
    const runValues = [
      { prepareMs: 10, layout: 10 },
      { prepareMs: 20, layout: 50 },
      { prepareMs: 30, layout: 40 },
    ] as const;

    const strategies = [
      "pretext",
      "dom-batched",
      "dom-thrashed",
      "canvas",
    ] as const;

    const runs = ["Chrome", "Firefox", "Safari"].flatMap((browser) =>
      runValues.map((vals) =>
        run(
          browser,
          strategies.flatMap((strategy) => [
            cell({
              strategy,
              scenario: "first-render",
              prepareMs: strategy === "pretext" ? vals.prepareMs : 5,
              summary: {
                p50: strategy === "pretext" ? vals.layout : 20,
                n: 10,
              },
            }),
            cell({
              strategy,
              scenario: "re-layout",
              prepareMs: 0,
              summary: { p50: strategy === "pretext" ? 0.8 : 10, n: 10 },
            }),
          ]),
        ),
      ),
    );

    const points = aggregateExp02Measured(runs);
    const breakdown = buildPrepareLayoutBreakdown(points, 1000);
    const chrome = breakdown.find((b) => b.browser === "Chrome")!;
    const pretext = chrome.strategies.find((s) => s.strategy === "pretext")!;
    const bar = pretext.firstRender;

    expect(bar.stackSemantics).toBe("component-medians");
    expect(bar.segments.map((s) => s.ms)).toEqual([20, 40]);
    expect(bar.componentSumMs).toBeCloseTo(60);
    expect(bar.totalMs).toBeCloseTo(70);
    expect(componentSumDivergesFromTotal(bar)).toBe(true);

    const notes = pretextStackDivergenceNotes(breakdown);
    expect(notes.some((n) => n.includes("Chrome") && n.includes("60") && n.includes("70"))).toBe(
      true,
    );
  });

  it("marks missing re-layout samples as gaps without inventing bars", () => {
    const cells = matrixCells().filter(
      (c) => !(c.strategy === "dom-thrashed" && c.scenario === "re-layout"),
    );
    cells.push(
      cell({
        strategy: "dom-thrashed",
        scenario: "re-layout",
        nSamples: 0,
        summary: null,
        stopReason: "wall-cap",
      }),
    );
    const points = aggregateExp02Measured(
      ["Chrome", "Firefox", "Safari"].flatMap((browser) =>
        [0, 1, 2].map(() => run(browser, cells)),
      ),
    );
    const breakdown = buildPrepareLayoutBreakdown(points, 1000);
    const thrash = breakdown[0]!.strategies.find(
      (s) => s.strategy === "dom-thrashed",
    )!;
    expect(thrash.reLayout.status).toBe("no-samples");
    expect(thrash.reLayout.segments).toEqual([]);
    expect(thrash.reLayout.totalMs).toBeNull();
  });
});

describe("committed campaign prepare/layout at representative N", () => {
  function loadAccepted(): Exp02RunLike[] {
    const files = readdirSync(runsDir).filter((name) => name.endsWith(".json"));
    const runs: Exp02RunLike[] = [];
    for (const file of files) {
      const raw = JSON.parse(readFileSync(path.join(runsDir, file), "utf8"));
      const parsed = parseRunRecord(raw);
      if (!parsed.ok) throw new Error(`${file}: ${parsed.errors.join("; ")}`);
      if (
        parsed.value.campaignId === EXP02_CAMPAIGN_ID &&
        parsed.value.status === "accepted"
      ) {
        runs.push(parsed.value);
      }
    }
    return runs;
  }

  it("uses N=1000 because that grid cell is complete across browsers", () => {
    const points = aggregateExp02Measured(loadAccepted());
    expect(EXP02_REPRESENTATIVE_N).toBe(1000);
    expect(isCompleteRepresentativeN(points, 1000)).toBe(true);
    expect(isCompleteRepresentativeN(points, 10)).toBe(false);
    expect(isCompleteRepresentativeN(points, 5000)).toBe(false);
  });

  it("matches analysis-note Pretext prepare/layout medians at N=1000", () => {
    const points = aggregateExp02Measured(loadAccepted());
    const breakdown = buildPrepareLayoutBreakdown(points, 1000);
    const expected = {
      Chrome: { prepare: 31, layout: 0.7, reLayout: 0.8 },
      Firefox: { prepare: 53, layout: 1, reLayout: 1 },
      Safari: { prepare: 33, layout: 1, reLayout: 1 },
    } as const;

    for (const browser of ["Chrome", "Firefox", "Safari"] as const) {
      const panel = breakdown.find((b) => b.browser === browser)!;
      const pretext = panel.strategies.find((s) => s.strategy === "pretext")!;
      const prep = pretext.firstRender.segments.find((s) => s.id === "prepare")!;
      const layout = pretext.firstRender.segments.find((s) => s.id === "layout")!;
      expect(prep.ms).toBeCloseTo(expected[browser].prepare, 0);
      expect(layout.ms).toBeCloseTo(expected[browser].layout, 1);
      expect(pretext.reLayout.totalMs).toBeCloseTo(expected[browser].reLayout, 1);
    }

    const captions = pretextPrepareLayoutCaption(breakdown);
    expect(captions.length).toBe(3);
    expect(captions.join("\n")).toMatch(/prepare once costs/);
  });
});

describe("FirstRenderVsRelayout.astro guard", () => {
  it("reads measured data and states the re-layout width change", () => {
    const source = readFileSync(
      path.join(
        repoRoot,
        "src/content/experiments/02-bulk/figures/FirstRenderVsRelayout.astro",
      ),
      "utf8",
    );
    expect(source).toMatch(/loadExp02Measured/);
    expect(source).toMatch(/EXP02_REPRESENTATIVE_N/);
    expect(source).toMatch(/EXP02_RELAYOUT_WIDTH_NOTE/);
    expect(source).toMatch(/EXP02_PRETEXT_STACK_NOTE/);
    expect(source).toMatch(/warm-cache/);
    expect(source).not.toMatch(/—/);
    expect(source).not.toMatch(/prepareMs:\s*31/);
    expect(source).not.toMatch(/layout:\s*0\.7/);
    expect(EXP02_RELAYOUT_WIDTH_NOTE).toMatch(/600px -> 480px/);
    expect(EXP02_PRETEXT_STACK_NOTE).toMatch(/median\(prepare\)/);
  });
});
