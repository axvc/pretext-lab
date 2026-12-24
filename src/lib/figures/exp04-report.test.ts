import { describe, expect, it } from "vitest";
import { streamFixture, STREAM_FIXTURE_DEFAULTS } from "@/lib/bench/stream-fixtures";
import {
  EXP04_FIXED_CAMPAIGN_ID,
  EXP04_PRIMARY_CAMPAIGN_ID,
  EXP04_TOKEN_COUNTS,
} from "./exp04-measured";
import {
  buildExp04Fixtures,
  buildExp04ReportStats,
  formatSlope,
  formatStreamMs,
  logLogSlope,
  scanTokenHeadroom,
} from "./exp04-report";

describe("formatStreamMs", () => {
  it("keeps one decimal for fractional values and drops .0", () => {
    expect(formatStreamMs(57.700000524520874)).toBe("57.7");
    expect(formatStreamMs(688.9999988079071)).toBe("689");
    expect(formatStreamMs(51)).toBe("51");
  });
});

describe("buildExp04Fixtures", () => {
  const fixtures = buildExp04Fixtures();

  it("matches committed per-N character counts and vocabularies", () => {
    expect(fixtures.seed).toBe(20261213);

    expect(fixtures.bpe[250]).toMatchObject({
      chars: 636,
      vocabularySize: 390,
      generatedParagraphCount: 8,
      measuredParagraphCount: 2,
    });
    expect(fixtures.bpe[1000]).toMatchObject({
      chars: 2539,
      vocabularySize: 390,
      generatedParagraphCount: 8,
      measuredParagraphCount: 5,
    });
    expect(fixtures.bpe[2000]).toMatchObject({
      chars: 5058,
      vocabularySize: 478,
      generatedParagraphCount: 12,
      measuredParagraphCount: 9,
    });

    expect(fixtures.fixed[250]).toMatchObject({
      chars: 1000,
      vocabularySize: 390,
      generatedParagraphCount: 8,
      measuredParagraphCount: 2,
    });
    expect(fixtures.fixed[1000]).toMatchObject({
      chars: 4000,
      vocabularySize: 390,
      generatedParagraphCount: 8,
      measuredParagraphCount: 7,
    });
    expect(fixtures.fixed[2000]).toMatchObject({
      chars: 8000,
      vocabularySize: 552,
      generatedParagraphCount: 16,
      measuredParagraphCount: 15,
    });
  });

  it("derives measuredParagraphCount from streamFixture text", () => {
    for (const tokenCount of EXP04_TOKEN_COUNTS) {
      for (const mode of ["bpe-like", "fixed"] as const) {
        const generated = streamFixture({
          seed: STREAM_FIXTURE_DEFAULTS.seed,
          mode,
          tokenCount,
          fixedChunkSize: mode === "fixed" ? STREAM_FIXTURE_DEFAULTS.fixedChunkSize : undefined,
        });
        const expected = generated.text.split("\n\n").length;
        const bucket = mode === "bpe-like" ? fixtures.bpe : fixtures.fixed;
        expect(bucket[tokenCount].measuredParagraphCount).toBe(expected);
      }
    }
  });
});

describe("buildExp04ReportStats from committed results", () => {
  const report = buildExp04ReportStats();

  it("matches the publishable headroom story", () => {
    expect(report.exceedances60).toBe(0);
    expect(report.exceedancesHalf).toBe(1);
    expect(report.tokenSamplesPublishable).toBe(175_500);
    expect(report.worstToken).toEqual({
      ms: 13,
      browser: "Firefox",
      strategy: "dom",
      tokenCount: 1000,
      campaignId: EXP04_FIXED_CAMPAIGN_ID,
    });
  });

  it("matches N=2000 cumulative medians cited in the brief", () => {
    expect(report.cumulativeN2000.Chrome.canvas.bpe).toBe("57.7");
    expect(report.cumulativeN2000.Chrome.canvas.fixed).toBe("67.3");
    expect(report.cumulativeN2000.Chrome.dom.bpe).toBe("553.1");
    expect(report.cumulativeN2000.Chrome.dom.fixed).toBe("689");
    expect(report.cumulativeN2000.Chrome.pretext.bpe).toBe("757.1");
    expect(report.cumulativeN2000.Chrome.pretext.fixed).toBe("1071.6");

    expect(report.cumulativeN2000.Safari.canvas.bpe).toBe("55");
    expect(report.cumulativeN2000.Safari.canvas.fixed).toBe("77");
    expect(report.cumulativeN2000.Safari.dom.bpe).toBe("378");
    expect(report.cumulativeN2000.Safari.dom.fixed).toBe("533");
    expect(report.cumulativeN2000.Safari.pretext.bpe).toBe("718");
    expect(report.cumulativeN2000.Safari.pretext.fixed).toBe("1047");

    expect(report.cumulativeN2000.Firefox.canvas.bpe).toBe("51");
    expect(report.cumulativeN2000.Firefox.canvas.fixed).toBe("56");
    expect(report.cumulativeN2000.Firefox.dom.bpe).toBe("1643");
    expect(report.cumulativeN2000.Firefox.dom.fixed).toBe("2137");
    expect(report.cumulativeN2000.Firefox.pretext.bpe).toBe("1349");
    expect(report.cumulativeN2000.Firefox.pretext.fixed).toBe("1951");
  });

  it("matches primary log-log slope ranges", () => {
    expect(report.slopes.pretext.min).toBe("1.19");
    expect(report.slopes.pretext.max).toBe("1.52");
    expect(report.slopes.dom.min).toBe("0.93");
    expect(report.slopes.dom.max).toBe("1.80");
    expect(report.slopes.canvas.min).toBe("0.74");
    expect(report.slopes.canvas.max).toBe("0.87");
  });

  it("exposes fixtures for every measured N", () => {
    expect(report.fixtures.bpe[2000].measuredParagraphCount).toBe(9);
    expect(report.fixtures.fixed[2000].measuredParagraphCount).toBe(15);
    expect(report.fixtureN2000.bpe).toEqual({
      chars: 5058,
      paragraphCount: 12,
      vocabularySize: 478,
    });
    expect(report.fixtureN2000.fixed).toEqual({
      chars: 8000,
      paragraphCount: 16,
      vocabularySize: 552,
    });
  });

  it("records morning rejects without promoting them", () => {
    expect(report.primaryCampaignId).toBe(EXP04_PRIMARY_CAMPAIGN_ID);
    expect(report.morningAccepted).toBe(6);
    expect(report.morningRejected).toBe(2);
  });
});

describe("scanTokenHeadroom", () => {
  it("scopes to named campaigns", () => {
    const primaryOnly = scanTokenHeadroom([EXP04_PRIMARY_CAMPAIGN_ID]);
    expect(primaryOnly.tokenSamples).toBe(87_750);
    expect(primaryOnly.exceedancesHalf).toBe(0);
    expect(primaryOnly.worstToken).toBeNull();
  });
});

describe("logLogSlope", () => {
  it("matches the Chrome Pretext slope used in the report", () => {
    const slope = logLogSlope(38.00000047683716, 757.0999958515167, 250, 2000);
    expect(formatSlope(slope)).toBe("1.44");
  });
});
