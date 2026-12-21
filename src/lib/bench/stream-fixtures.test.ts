import { describe, expect, it } from "vitest";
import { parsePageRunRecord } from "../results/schema";
import { serializeRecord } from "./export";
import { fnv1a64 } from "./hash";
import {
  STREAM_BPE_CHUNK_DISTRIBUTION,
  STREAM_BPE_MAX_CHARS,
  STREAM_BPE_MIN_CHARS,
  STREAM_FIXTURE_DEFAULTS,
  streamFixture,
  streamFixtureHashPayload,
  streamFixtureId,
  tokenizeBpeLike,
  tokenizeFixed,
} from "./stream-fixtures";
import { mulberry32 } from "./random";

describe("STREAM_BPE_CHUNK_DISTRIBUTION", () => {
  it("is a single-line English methodology blurb", () => {
    expect(STREAM_BPE_CHUNK_DISTRIBUTION.includes("\n")).toBe(false);
    expect(STREAM_BPE_CHUNK_DISTRIBUTION.toLowerCase()).toContain("bpe");
    expect(STREAM_BPE_CHUNK_DISTRIBUTION).toMatch(/1-8/);
  });
});

describe("tokenizeFixed", () => {
  it("splits into equal chunks with a short tail", () => {
    expect(tokenizeFixed("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("returns an empty list for empty text", () => {
    expect(tokenizeFixed("", 4)).toEqual([]);
  });

  it("rejects a non-positive chunk size", () => {
    expect(() => tokenizeFixed("abc", 0)).toThrow(/chunkSize/);
    expect(() => tokenizeFixed("abc", 1.5)).toThrow(/chunkSize/);
  });

  it("reconstructs the original text", () => {
    const text = "lorem ipsum dolor sit amet.";
    expect(tokenizeFixed(text, 3).join("")).toBe(text);
  });
});

describe("tokenizeBpeLike", () => {
  it("keeps every token inside 1-8 characters", () => {
    const text = streamFixture({ tokenCount: 500 }).text;
    const tokens = tokenizeBpeLike(text, mulberry32(99));
    expect(tokens.length).toBeGreaterThan(0);
    for (const token of tokens) {
      expect(token.length).toBeGreaterThanOrEqual(STREAM_BPE_MIN_CHARS);
      expect(token.length).toBeLessThanOrEqual(STREAM_BPE_MAX_CHARS);
    }
  });

  it("emits standalone punctuation and space-prefixed pieces", () => {
    const tokens = tokenizeBpeLike("Hi, world.", mulberry32(1));
    expect(tokens.join("")).toBe("Hi, world.");
    expect(tokens).toContain(",");
    expect(tokens).toContain(".");
    expect(tokens.some((t) => t.startsWith(" ") && t.length > 1)).toBe(true);
  });

  it("reconstructs the original text losslessly", () => {
    const text = streamFixture({ paragraphCount: 3, seed: 7 }).text;
    expect(tokenizeBpeLike(text, mulberry32(7)).join("")).toBe(text);
  });
});

describe("streamFixture - determinism", () => {
  it("is byte-identical for the same seed, including the hash", () => {
    const a = streamFixture({ seed: 20261213, tokenCount: 200 });
    const b = streamFixture({ seed: 20261213, tokenCount: 200 });
    expect(a.tokens).toEqual(b.tokens);
    expect(a.text).toBe(b.text);
    expect(a.hash).toBe(b.hash);
    expect(a.exportMeta).toEqual(b.exportMeta);
  });

  it("differs for a different seed", () => {
    const a = streamFixture({ seed: 1, tokenCount: 120 });
    const b = streamFixture({ seed: 2, tokenCount: 120 });
    expect(a.tokens).not.toEqual(b.tokens);
    expect(a.text).not.toBe(b.text);
    expect(a.hash).not.toBe(b.hash);
  });

  it("defaults the seed to 20261213", () => {
    expect(streamFixture({ tokenCount: 40 }).seed).toBe(STREAM_FIXTURE_DEFAULTS.seed);
    expect(streamFixture({ tokenCount: 40 }).seed).toBe(20261213);
  });
});

describe("streamFixture - lossless reconstruction", () => {
  it("joins BPE-like tokens back to the source text", () => {
    const fixture = streamFixture({ mode: "bpe-like", tokenCount: 300 });
    expect(fixture.tokens.join("")).toBe(fixture.text);
  });

  it("joins fixed tokens back to the source text", () => {
    const fixture = streamFixture({
      mode: "fixed",
      fixedChunkSize: 5,
      tokenCount: 300,
    });
    expect(fixture.tokens.join("")).toBe(fixture.text);
  });
});

describe("streamFixture - BPE length distribution", () => {
  it("respects the 1-8 character bound on every token", () => {
    const { tokens } = streamFixture({ mode: "bpe-like", tokenCount: 2000 });
    for (const token of tokens) {
      expect(token.length).toBeGreaterThanOrEqual(1);
      expect(token.length).toBeLessThanOrEqual(8);
    }
  });

  it("is short-biased: lengths 2-4 outnumber lengths 7-8", () => {
    const { tokens } = streamFixture({ mode: "bpe-like", tokenCount: 4000 });
    const counts = new Array<number>(9).fill(0);
    for (const token of tokens) counts[token.length]! += 1;

    const short = counts[2]! + counts[3]! + counts[4]!;
    const long = counts[7]! + counts[8]!;
    expect(short).toBeGreaterThan(long);

    // At least five distinct lengths appear in a long stream.
    const distinct = counts.filter((n) => n > 0).length;
    expect(distinct).toBeGreaterThanOrEqual(5);

    // Mean length should sit in the short-to-mid band the weights target.
    const mean =
      tokens.reduce((acc, t) => acc + t.length, 0) / tokens.length;
    expect(mean).toBeGreaterThan(2);
    expect(mean).toBeLessThan(5);
  });
});

describe("streamFixture - fixed control mode", () => {
  it("emits equal-length chunks except possibly the final one", () => {
    const chunkSize = 4;
    const fixture = streamFixture({
      mode: "fixed",
      fixedChunkSize: chunkSize,
      tokenCount: 250,
    });
    expect(fixture.tokens).toHaveLength(250);
    for (let i = 0; i < fixture.tokens.length - 1; i++) {
      expect(fixture.tokens[i]!.length).toBe(chunkSize);
    }
    expect(fixture.tokens.at(-1)!.length).toBeGreaterThanOrEqual(1);
    expect(fixture.tokens.at(-1)!.length).toBeLessThanOrEqual(chunkSize);
  });

  it("shares the same prose across modes for the same seed and size knobs", () => {
    const shared = {
      seed: 42,
      paragraphCount: 4,
      meanChars: 200,
      spreadChars: 40,
      vocabularySize: 400,
    } as const;
    // Without tokenCount truncation, both modes tokenize the same reply text.
    const bpe = streamFixture({ ...shared, mode: "bpe-like" });
    const fixed = streamFixture({ ...shared, mode: "fixed", fixedChunkSize: 4 });
    expect(bpe.text).toBe(fixed.text);
    expect(bpe.tokens).not.toEqual(fixed.tokens);
    expect(bpe.hash).not.toBe(fixed.hash);
  });

  it("defaults fixedChunkSize to 4", () => {
    const fixture = streamFixture({ mode: "fixed", tokenCount: 20 });
    expect(fixture.fixedChunkSize).toBe(4);
    expect(fixture.tokens[0]!.length).toBe(4);
  });
});

describe("streamFixture - export metadata and hash", () => {
  it("hashes text + mode + seed + token stream via fnv1a64", () => {
    const fixture = streamFixture({ mode: "bpe-like", tokenCount: 80 });
    const expected = fnv1a64(
      streamFixtureHashPayload({
        text: fixture.text,
        tokens: fixture.tokens,
        seed: fixture.seed,
        mode: fixture.mode,
        fixedChunkSize: fixture.fixedChunkSize,
      }),
    );
    expect(fixture.hash).toBe(expected);
    expect(fixture.hash).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(fixture.exportMeta.hash).toBe(fixture.hash);
  });

  it("changes the hash when only the mode changes", () => {
    const shared = { seed: 9, paragraphCount: 3, vocabularySize: 300 } as const;
    const bpe = streamFixture({ ...shared, mode: "bpe-like" });
    const fixed = streamFixture({ ...shared, mode: "fixed", fixedChunkSize: 4 });
    expect(bpe.hash).not.toBe(fixed.hash);
  });

  it("puts the fixture hash into export metadata used by run records", () => {
    const fixture = streamFixture({ tokenCount: 100 });
    expect(fixture.exportMeta.generator).toBe("streamFixture");
    expect(fixture.exportMeta.id).toBe(
      streamFixtureId("bpe-like", fixture.seed, 100),
    );
    expect(fixture.exportMeta.tokenCount).toBe(100);
    expect(fixture.exportMeta.chars).toBe(fixture.text.length);
    expect(fixture.exportMeta.chunkDistribution).toBe(STREAM_BPE_CHUNK_DISTRIBUTION);
    expect(fixture.exportMeta.hash).toBe(fixture.hash);

    const record = {
      schemaVersion: 1 as const,
      experiment: "04-streaming-chat",
      label: null,
      startedAt: "2026-12-20T00:00:00.000Z",
      finishedAt: "2026-12-20T00:01:00.000Z",
      env: {
        userAgent: "test",
        browserName: "Chrome",
        timerPrecisionMs: 0.1,
        crossOriginIsolated: false,
        devicePixelRatio: 1,
        hardwareConcurrency: 8,
      },
      config: {
        widthPx: 600,
        font: '16px "Inter"',
        lineHeightPx: 24,
        warmup: 0,
        iterations: 1,
        batchSize: 1,
        maxDurationMs: 60_000,
        cooldownMs: 0,
        lengths: [],
        strategyOrder: ["pretext" as const],
        mode: "stream",
        seed: fixture.seed,
        chunkMode: fixture.mode,
      },
      fixtures: [fixture.exportMeta],
      cells: [
        {
          key: "pretext-stream-100",
          strategy: "pretext" as const,
          input: { fixtureId: fixture.exportMeta.id, tokenCount: 100 },
          scenario: "single" as const,
          setupMs: null,
          batchSize: 1,
          samples: [0.1],
          nSamples: 1,
          tokenIndexes: [0],
          truncated: false,
          cumulativeMs: 0.1,
          frameBudgetExceedances: 0,
          frameBudgetMs: 1000 / 60,
          summary: {
            p50: 0.1,
            mean: 0.1,
            stdDev: 0,
            min: 0.1,
            max: 0.1,
            n: 1,
          },
          error: null,
        },
      ],
    };

    expect(fixture.exportMeta.hash.length).toBeGreaterThan(0);
    expect(JSON.parse(serializeRecord(record as never))).toMatchObject({
      fixtures: [
        {
          generator: "streamFixture",
          hash: fixture.hash,
          tokenCount: 100,
        },
      ],
    });
    expect(parsePageRunRecord(record).ok).toBe(true);
  });

  it("records a fixed-mode distribution note in export metadata", () => {
    const fixture = streamFixture({
      mode: "fixed",
      fixedChunkSize: 6,
      tokenCount: 30,
    });
    expect(fixture.exportMeta.chunkDistribution).toMatch(/Fixed 6-character/);
    expect(fixture.exportMeta.params.fixedChunkSize).toBe(6);
    expect(fixture.exportMeta.params.mode).toBe("fixed");
  });
});

describe("streamFixture - validation", () => {
  it("rejects invalid paragraphCount and tokenCount", () => {
    expect(() => streamFixture({ paragraphCount: 0 })).toThrow(/paragraphCount/);
    expect(() => streamFixture({ tokenCount: -1 })).toThrow(/tokenCount/);
    expect(() => streamFixture({ mode: "fixed", fixedChunkSize: 0 })).toThrow(
      /fixedChunkSize/,
    );
  });
});
