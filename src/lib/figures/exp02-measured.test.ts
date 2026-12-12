import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRunRecord } from "@/lib/results/schema";
import {
  EXP02_CAMPAIGN_ID,
  aggregateExp02Measured,
  amortizedPerParagraphMs,
  classifyCell,
  pointsFor,
  type Exp02CellLike,
  type Exp02RunLike,
} from "./exp02-measured";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const runsDir = path.join(repoRoot, "results/runs/02-bulk-harness");

function cell(partial: Partial<Exp02CellLike> & Pick<Exp02CellLike, "strategy" | "scenario">): Exp02CellLike {
  return {
    input: { paragraphCount: 100 },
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
  overrides: Partial<Exp02RunLike> = {},
): Exp02RunLike {
  return {
    campaignId: EXP02_CAMPAIGN_ID,
    status: "accepted",
    host: { browser: { name: browser } },
    page: { cells },
    ...overrides,
  };
}

describe("amortizedPerParagraphMs", () => {
  it("divides prepare plus p50 by N", () => {
    expect(amortizedPerParagraphMs(1.6, 0, 10)).toBeCloseTo(0.16);
    expect(amortizedPerParagraphMs(0, 2.3, 10)).toBeCloseTo(0.23);
    expect(amortizedPerParagraphMs(10, 40, 1000)).toBeCloseTo(0.05);
  });
});

describe("classifyCell", () => {
  it("marks nSamples 0 with null summary as no-samples", () => {
    const result = classifyCell(
      cell({
        strategy: "dom-thrashed",
        scenario: "re-layout",
        nSamples: 0,
        summary: null,
        stopReason: "wall-cap",
        prepareMs: 0,
      }),
    );
    expect(result.status).toBe("no-samples");
    expect(result.amortizedMs).toBeNull();
    expect(result.prepareMs).toBeNull();
    expect(result.stopReason).toBe("wall-cap");
  });

  it("marks value 0 with samples as below-resolution", () => {
    const result = classifyCell(
      cell({
        strategy: "canvas",
        scenario: "first-render",
        input: { paragraphCount: 10 },
        nSamples: 500,
        prepareMs: 0,
        summary: { p50: 0, n: 500 },
      }),
    );
    expect(result.status).toBe("below-resolution");
    expect(result.amortizedMs).toBeNull();
    expect(result.prepareMs).toBeNull();
  });

  it("returns ok with amortized ms when samples and value are positive", () => {
    const result = classifyCell(
      cell({
        strategy: "pretext",
        scenario: "first-render",
        input: { paragraphCount: 10 },
        prepareMs: 1.6,
        summary: { p50: 0, n: 10 },
        nSamples: 10,
      }),
    );
    expect(result.status).toBe("ok");
    expect(result.amortizedMs).toBeCloseTo(0.16);
    expect(result.totalMs).toBeCloseTo(1.6);
    expect(result.prepareMs).toBeCloseTo(1.6);
  });

  it("for re-layout exposes layout p50 and leaves amortized null", () => {
    const result = classifyCell(
      cell({
        strategy: "pretext",
        scenario: "re-layout",
        input: { paragraphCount: 1000 },
        prepareMs: 40,
        summary: { p50: 12, n: 100 },
        nSamples: 100,
      }),
    );
    expect(result.status).toBe("ok");
    expect(result.amortizedMs).toBeNull();
    expect(result.totalMs).toBeNull();
    expect(result.prepareMs).toBeNull();
    expect(result.layoutP50Ms).toBe(12);
  });
});

describe("re-layout aggregation", () => {
  it("keeps amortizedUs null while reporting layoutP50Ms", () => {
    const reLayout = cell({
      strategy: "canvas",
      scenario: "re-layout",
      input: { paragraphCount: 100 },
      prepareMs: 5,
      summary: { p50: 8, n: 10 },
      nSamples: 10,
    });
    const points = aggregateExp02Measured(
      [
        run("Chrome", [reLayout]),
        run("Chrome", [reLayout]),
        run("Chrome", [reLayout]),
        run("Firefox", [reLayout]),
        run("Firefox", [reLayout]),
        run("Firefox", [reLayout]),
        run("Safari", [reLayout]),
        run("Safari", [reLayout]),
        run("Safari", [reLayout]),
      ],
      { expectExactCount: true },
    );
    const chrome = pointsFor(points, {
      scenario: "re-layout",
      browser: "Chrome",
      strategy: "canvas",
    })[0];
    expect(chrome?.status).toBe("ok");
    expect(chrome?.amortizedUs).toBeNull();
    expect(chrome?.totalMs).toBeNull();
    expect(chrome?.prepareMs).toBeNull();
    expect(chrome?.layoutP50Ms).toBe(8);
    expect(chrome?.runsUsed).toBe(3);
  });
});

describe("aggregateExp02Measured", () => {
  it("takes the median across three ok runs", () => {
    const cellsFor = (prepareMs: number, p50: number): Exp02CellLike[] => [
      cell({
        strategy: "pretext",
        scenario: "first-render",
        input: { paragraphCount: 10 },
        prepareMs,
        summary: { p50, n: 10 },
        nSamples: 10,
      }),
    ];

    const points = aggregateExp02Measured(
      [
        ...["a", "b", "c"].map((_, i) =>
          run("Chrome", cellsFor(1 + i, 0), { campaignId: EXP02_CAMPAIGN_ID }),
        ),
        run("Firefox", cellsFor(2, 0)),
        run("Firefox", cellsFor(2, 0)),
        run("Firefox", cellsFor(2, 0)),
        run("Safari", cellsFor(1, 0)),
        run("Safari", cellsFor(1, 0)),
        run("Safari", cellsFor(1, 0)),
      ],
      { expectExactCount: true },
    );

    const chrome = pointsFor(points, {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "pretext",
    })[0];
    expect(chrome?.status).toBe("ok");
    // prepares 1,2,3 → median 2; amortized = 2/10 = 0.2 ms = 200 µs
    expect(chrome?.amortizedUs).toBeCloseTo(200);
    expect(chrome?.prepareMs).toBeCloseTo(2);
    expect(chrome?.runsUsed).toBe(3);
  });

  it("aggregates over ok runs when one run is a gap", () => {
    const ok = cell({
      strategy: "canvas",
      scenario: "first-render",
      input: { paragraphCount: 10 },
      prepareMs: 1,
      summary: { p50: 1, n: 10 },
      nSamples: 10,
    });
    const gap = cell({
      strategy: "canvas",
      scenario: "first-render",
      input: { paragraphCount: 10 },
      prepareMs: 0,
      summary: { p50: 0, n: 10 },
      nSamples: 10,
    });

    const points = aggregateExp02Measured(
      [
        run("Chrome", [ok]),
        run("Chrome", [ok]),
        run("Chrome", [gap]),
        run("Firefox", [ok]),
        run("Firefox", [ok]),
        run("Firefox", [ok]),
        run("Safari", [ok]),
        run("Safari", [ok]),
        run("Safari", [ok]),
      ],
      { expectExactCount: true },
    );

    const chrome = pointsFor(points, {
      scenario: "first-render",
      browser: "Chrome",
      strategy: "canvas",
    })[0];
    expect(chrome?.status).toBe("ok");
    expect(chrome?.runsUsed).toBe(2);
    expect(chrome?.amortizedUs).toBeCloseTo(200);
  });

  it("fails the build path when the accepted count is wrong", () => {
    expect(() =>
      aggregateExp02Measured([run("Chrome", [])], { expectExactCount: true }),
    ).toThrow(/expected 9 accepted runs/i);
  });
});

describe("committed exp02-matrix-20261210 records", () => {
  function loadAccepted(): Exp02RunLike[] {
    const files = readdirSync(runsDir).filter((name) => name.endsWith(".json"));
    const runs: Exp02RunLike[] = [];
    for (const file of files) {
      const raw = JSON.parse(readFileSync(path.join(runsDir, file), "utf8"));
      const parsed = parseRunRecord(raw);
      if (!parsed.ok) {
        throw new Error(`${file}: ${parsed.errors.join("; ")}`);
      }
      if (
        parsed.value.campaignId === EXP02_CAMPAIGN_ID &&
        parsed.value.status === "accepted"
      ) {
        runs.push(parsed.value);
      }
    }
    return runs;
  }

  it("matches the handoff median table within rounding", () => {
    const points = aggregateExp02Measured(loadAccepted());
    const expected: Record<
      string,
      Record<string, Array<number | "below-resolution">>
    > = {
      Chrome: {
        "dom-batched": [230, 81, 54.9, 48.5, 48.5],
        "dom-thrashed": [290, 74, 56.7, 52.6, 52.6],
        canvas: [340, 178, 46, 19.1, 14.3],
        pretext: [160, 56, 31.7, 16.6, 15.7],
      },
      Firefox: {
        "dom-batched": [200, 100, 67, 60, 59.7],
        "dom-thrashed": [200, 80, 70, 65.4, 65.2],
        canvas: [500, 150, 48, 17.4, 14.5],
        pretext: [600, 120, 54, 29.2, 28.0],
      },
      Safari: {
        "dom-batched": [100, 50, 23, 18.2, 17.0],
        "dom-thrashed": [200, 60, 34, 29.8, 29.3],
        canvas: ["below-resolution", 40, 24, 19.4, 13.7],
        pretext: [100, 60, 34, 16.4, 15.2],
      },
    };
    const ns = [10, 100, 1000, 5000, 10_000];

    for (const browser of ["Chrome", "Firefox", "Safari"] as const) {
      for (const strategy of [
        "dom-batched",
        "dom-thrashed",
        "canvas",
        "pretext",
      ] as const) {
        const series = pointsFor(points, {
          scenario: "first-render",
          browser,
          strategy,
        });
        for (let i = 0; i < ns.length; i++) {
          const n = ns[i]!;
          const want = expected[browser]![strategy]![i]!;
          const point = series.find((p) => p.n === n);
          expect(point, `${browser} ${strategy} N=${n}`).toBeDefined();
          if (want === "below-resolution") {
            expect(point!.status).toBe("below-resolution");
            expect(point!.amortizedUs).toBeNull();
          } else {
            expect(point!.status).toBe("ok");
            expect(point!.amortizedUs).toBeCloseTo(want, 0);
          }
        }
      }
    }
  });
});

describe("AmortizationCurve.astro guard", () => {
  it("contains no synthetic cost model or placeholder banner", () => {
    const source = readFileSync(
      path.join(
        repoRoot,
        "src/content/experiments/02-bulk/figures/AmortizationCurve.astro",
      ),
      "utf8",
    );
    expect(source).not.toMatch(/COST_MODEL/);
    expect(source).not.toMatch(/BREAKEVEN_N/);
    expect(source).not.toMatch(/Synthetic placeholder/);
    expect(source).not.toMatch(/around ~/);
    expect(source).not.toMatch(/—/);
    expect(source).toMatch(/--color-muted/);
  });
});
