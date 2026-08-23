import { describe, expect, it } from "vitest";
import {
  BULK_FIXTURE_DEFAULTS,
  MIN_PARAGRAPH_CHARS,
  bulkFixture,
  fixtureStats,
  heapsVocabularySize,
  loremOfLength,
} from "./text-fixtures";

const { meanChars: MEAN, spreadChars: SPREAD } = BULK_FIXTURE_DEFAULTS;

// A sentence never overshoots its target by more than one word plus a full
// stop; the longest generated word form is well under this.
const OVERSHOOT_BUDGET = 64;

describe("loremOfLength", () => {
  it("still produces a single paragraph clipped to a word boundary", () => {
    const text = loremOfLength(50);
    expect(text.length).toBeLessThanOrEqual(50);
    expect(text).not.toMatch(/\s$/);
  });

  it("returns an empty string for non-positive input", () => {
    expect(loremOfLength(0)).toBe("");
    expect(loremOfLength(-10)).toBe("");
    expect(loremOfLength(Number.NaN)).toBe("");
  });
});

describe("bulkFixture — determinism", () => {
  it("is byte-identical for the same seed", () => {
    expect(bulkFixture(25, { seed: 1 })).toEqual(bulkFixture(25, { seed: 1 }));
  });

  it("differs for a different seed", () => {
    expect(bulkFixture(25, { seed: 1 })).not.toEqual(bulkFixture(25, { seed: 2 }));
  });

  it("differs when the length distribution changes", () => {
    const a = bulkFixture(10, { seed: 1, meanChars: 400, spreadChars: 100 });
    const b = bulkFixture(10, { seed: 1, meanChars: 600, spreadChars: 100 });
    expect(a).not.toEqual(b);
  });

  it("is prefix-stable across N when the vocabulary is pinned", () => {
    const vocabularySize = heapsVocabularySize(500, MEAN);
    const small = bulkFixture(20, { vocabularySize });
    const large = bulkFixture(500, { vocabularySize });
    expect(large.slice(0, 20)).toEqual(small);
  });
});

describe("bulkFixture — shape", () => {
  it("returns exactly n paragraphs", () => {
    expect(bulkFixture(0)).toEqual([]);
    expect(bulkFixture(1)).toHaveLength(1);
    expect(bulkFixture(137)).toHaveLength(137);
  });

  it("never returns an empty or whitespace-only paragraph", () => {
    for (const paragraph of bulkFixture(50)) {
      expect(paragraph.trim().length).toBeGreaterThan(0);
      expect(paragraph).not.toMatch(/^\s|\s$/);
      expect(paragraph).not.toMatch(/\s\s/);
    }
  });

  it("keeps every paragraph at or above the low end of the length range", () => {
    for (const paragraph of bulkFixture(200)) {
      expect(paragraph.length).toBeGreaterThanOrEqual(MEAN - SPREAD);
      expect(paragraph.length).toBeLessThanOrEqual(MEAN + SPREAD + OVERSHOOT_BUDGET);
    }
  });

  it("spreads lengths instead of pinning them to a constant", () => {
    const stats = fixtureStats(bulkFixture(500));
    // Uniform over ±SPREAD has sd = SPREAD / sqrt(3) ≈ 86.6.
    expect(stats.sdChars).toBeGreaterThan(70);
    expect(stats.minChars).toBeLessThan(MEAN - SPREAD / 2);
    expect(stats.maxChars).toBeGreaterThan(MEAN + SPREAD / 2);
  });

  it("lands close to the requested mean length", () => {
    const stats = fixtureStats(bulkFixture(500));
    expect(stats.meanChars).toBeGreaterThan(MEAN * 0.97);
    expect(stats.meanChars).toBeLessThan(MEAN * 1.05);
  });

  it("honours a custom mean and spread", () => {
    const stats = fixtureStats(
      bulkFixture(300, { meanChars: 120, spreadChars: 40 }),
    );
    expect(stats.meanChars).toBeGreaterThan(115);
    expect(stats.meanChars).toBeLessThan(145);
    expect(stats.minChars).toBeGreaterThanOrEqual(80);
  });
});

describe("bulkFixture — distinctness, the point of the ticket", () => {
  it("makes every paragraph different in the default mode", () => {
    const stats = fixtureStats(bulkFixture(300));
    expect(stats.distinctParagraphs).toBe(300);
  });

  it("draws on far more word types than the 19-word lorem", () => {
    const bulk = fixtureStats(bulkFixture(100));
    const legacy = fixtureStats(
      Array.from({ length: 100 }, () => loremOfLength(MEAN)),
    );
    expect(legacy.types).toBeLessThan(25);
    expect(bulk.types).toBeGreaterThan(1000);
    expect(bulk.types).toBeGreaterThan(legacy.types * 40);
  });

  it("keeps the word-width cache from saturating the way the old fixture did", () => {
    const bulk = fixtureStats(bulkFixture(1000));
    const legacy = fixtureStats(
      Array.from({ length: 1000 }, () => loremOfLength(MEAN)),
    );
    expect(legacy.repeatRate).toBeGreaterThan(0.999);
    expect(bulk.repeatRate).toBeLessThan(0.9);
  });

  it("keeps growing its vocabulary as the corpus grows, as real prose does", () => {
    const small = fixtureStats(bulkFixture(100));
    const large = fixtureStats(bulkFixture(1000));
    expect(large.types).toBeGreaterThan(small.types * 2);
  });
});

describe("bulkFixture — identical control mode", () => {
  it("returns n copies of one paragraph", () => {
    const corpus = bulkFixture(50, { identical: true });
    expect(corpus).toHaveLength(50);
    expect(new Set(corpus).size).toBe(1);
  });

  it("sizes the control paragraph at the requested mean", () => {
    const corpus = bulkFixture(10, { identical: true, meanChars: 500, spreadChars: 150 });
    expect(corpus[0]!.length).toBeGreaterThanOrEqual(500);
    expect(corpus[0]!.length).toBeLessThan(500 + OVERSHOOT_BUDGET);
  });

  it("has a near-total repeat rate, unlike the distinct mode", () => {
    const control = fixtureStats(bulkFixture(500, { identical: true }));
    const distinct = fixtureStats(bulkFixture(500));
    expect(control.repeatRate).toBeGreaterThan(0.99);
    expect(distinct.repeatRate).toBeLessThan(control.repeatRate - 0.05);
  });

  it("matches the distinct mode's total character count within a few percent", () => {
    const control = fixtureStats(bulkFixture(500, { identical: true }));
    const distinct = fixtureStats(bulkFixture(500));
    const ratio = control.totalChars / distinct.totalChars;
    expect(ratio).toBeGreaterThan(0.95);
    expect(ratio).toBeLessThan(1.05);
  });
});

describe("bulkFixture — punctuation", () => {
  it("writes sentence-cased prose ending in a full stop by default", () => {
    for (const paragraph of bulkFixture(20)) {
      expect(paragraph).toMatch(/^[A-Z]/);
      expect(paragraph).toMatch(/\.$/);
      // Every sentence starts with a capital and ends with a full stop.
      for (const sentence of paragraph.split(/(?<=\.)\s+/)) {
        expect(sentence).toMatch(/^[A-Z][^.]*\.$/);
      }
    }
  });

  it("places commas inside sentences, but not in every paragraph", () => {
    const corpus = bulkFixture(50);
    const withComma = corpus.filter((p) => p.includes(", "));
    expect(withComma.length).toBeGreaterThan(5);
    expect(withComma.length).toBeLessThan(corpus.length);
  });

  it("never leaves a comma stranded before a full stop", () => {
    for (const paragraph of bulkFixture(100)) {
      expect(paragraph).not.toMatch(/,\./);
      expect(paragraph).not.toMatch(/,,|\.\./);
    }
  });

  it("emits bare lowercase words when punctuation is off", () => {
    for (const paragraph of bulkFixture(20, { punctuation: false })) {
      expect(paragraph).toMatch(/^[a-z ]+$/);
    }
  });

  it("counts punctuated forms as separate cache keys", () => {
    const on = fixtureStats(bulkFixture(200, { punctuation: true }));
    const off = fixtureStats(bulkFixture(200, { punctuation: false }));
    expect(on.types).toBeGreaterThan(off.types);
  });
});

describe("bulkFixture — validation", () => {
  it("rejects a negative or fractional n", () => {
    expect(() => bulkFixture(-1)).toThrow(/non-negative integer/);
    expect(() => bulkFixture(2.5)).toThrow(/non-negative integer/);
    expect(() => bulkFixture(Number.NaN)).toThrow(/non-negative integer/);
  });

  it("rejects a non-positive mean length", () => {
    expect(() => bulkFixture(1, { meanChars: 0 })).toThrow(/meanChars/);
    expect(() => bulkFixture(1, { meanChars: Number.POSITIVE_INFINITY })).toThrow(/meanChars/);
  });

  it("rejects a negative spread", () => {
    expect(() => bulkFixture(1, { spreadChars: -1 })).toThrow(/spreadChars/);
  });

  it("rejects a spread that would allow an unrenderable paragraph", () => {
    expect(() => bulkFixture(1, { meanChars: 100, spreadChars: 90 })).toThrow(
      new RegExp(String(MIN_PARAGRAPH_CHARS)),
    );
  });

  it("accepts a zero spread as a fixed-length corpus", () => {
    const stats = fixtureStats(bulkFixture(20, { spreadChars: 0 }));
    expect(stats.minChars).toBeGreaterThanOrEqual(MEAN);
    expect(stats.maxChars).toBeLessThan(MEAN + OVERSHOOT_BUDGET);
    expect(stats.distinctParagraphs).toBe(20);
  });
});

describe("heapsVocabularySize", () => {
  it("grows with the corpus", () => {
    expect(heapsVocabularySize(1000, 500)).toBeGreaterThan(heapsVocabularySize(100, 500));
  });

  it("grows sub-linearly, as Heaps' law requires", () => {
    const small = heapsVocabularySize(100, 500);
    const large = heapsVocabularySize(10_000, 500);
    expect(large).toBeLessThan(small * 100);
    expect(large).toBeGreaterThan(small * 5);
  });

  it("never drops below the real-word core", () => {
    expect(heapsVocabularySize(1, 30)).toBeGreaterThan(150);
  });
});

describe("fixtureStats", () => {
  it("computes lengths, tokens and types on a hand-checked corpus", () => {
    const stats = fixtureStats(["a bb ccc", "a bb", "a bb"]);
    expect(stats.paragraphs).toBe(3);
    expect(stats.distinctParagraphs).toBe(2);
    expect(stats.totalChars).toBe(8 + 4 + 4);
    expect(stats.meanChars).toBeCloseTo(16 / 3, 10);
    expect(stats.minChars).toBe(4);
    expect(stats.maxChars).toBe(8);
    expect(stats.tokens).toBe(7);
    expect(stats.types).toBe(3);
    expect(stats.typeTokenRatio).toBeCloseTo(3 / 7, 10);
    expect(stats.repeatRate).toBeCloseTo(4 / 7, 10);
  });

  it("reports zero deviation for a constant-length corpus", () => {
    expect(fixtureStats(["abcd", "efgh"]).sdChars).toBe(0);
  });

  it("splits on the same whitespace rule the canvas strategy uses", () => {
    expect(fixtureStats(["  a   b  "]).tokens).toBe(2);
  });

  it("rejects an empty corpus", () => {
    expect(() => fixtureStats([])).toThrow(/empty/);
  });
});
