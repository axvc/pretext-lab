import { describe, expect, it } from "vitest";
import { mulberry32 } from "./random";
import { CORE_WORD_COUNT, vocabularyOf, zipfSampler } from "./vocabulary";

describe("vocabularyOf", () => {
  it("returns exactly the requested number of words", () => {
    expect(vocabularyOf(1)).toHaveLength(1);
    expect(vocabularyOf(50)).toHaveLength(50);
    expect(vocabularyOf(20_000)).toHaveLength(20_000);
  });

  it("has no duplicates, even deep into the generated tail", () => {
    const words = vocabularyOf(20_000);
    expect(new Set(words).size).toBe(20_000);
  });

  it("is prefix-stable: a smaller vocabulary is a prefix of a larger one", () => {
    const small = vocabularyOf(200);
    const large = vocabularyOf(5000);
    expect(large.slice(0, 200)).toEqual([...small]);
  });

  it("starts with real words before falling back to generated forms", () => {
    const head = vocabularyOf(CORE_WORD_COUNT);
    expect(head[0]).toBe("et");
    expect(head).toContain("lorem");
    expect(head).toContain("consectetur");
  });

  it("is far wider than the 19-word single-measurement lorem", () => {
    expect(CORE_WORD_COUNT).toBeGreaterThan(150);
  });

  it("yields only lowercase latin letters", () => {
    for (const word of vocabularyOf(20_000)) {
      expect(word).toMatch(/^[a-z]+$/);
    }
  });

  it("rejects a non-positive or fractional size", () => {
    expect(() => vocabularyOf(0)).toThrow(/positive integer/);
    expect(() => vocabularyOf(-1)).toThrow(/positive integer/);
    expect(() => vocabularyOf(1.5)).toThrow(/positive integer/);
  });
});

describe("zipfSampler", () => {
  it("stays inside [0, size)", () => {
    const sample = zipfSampler(500, mulberry32(3));
    for (let i = 0; i < 20_000; i++) {
      const idx = sample();
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(500);
    }
  });

  it("is head-heavy: the top decile of ranks takes most of the mass", () => {
    const size = 1000;
    const sample = zipfSampler(size, mulberry32(5));
    const draws = 50_000;
    let inTopDecile = 0;
    for (let i = 0; i < draws; i++) {
      if (sample() < size / 10) inTopDecile += 1;
    }
    expect(inTopDecile / draws).toBeGreaterThan(0.6);
  });

  it("still reaches the tail, so the corpus keeps producing unseen types", () => {
    const size = 1000;
    const sample = zipfSampler(size, mulberry32(9));
    const seen = new Set<number>();
    for (let i = 0; i < 200_000; i++) seen.add(sample());
    expect(seen.size).toBeGreaterThan(size * 0.8);
  });

  it("is deterministic for a given seed", () => {
    const a = zipfSampler(300, mulberry32(17));
    const b = zipfSampler(300, mulberry32(17));
    const left = Array.from({ length: 1000 }, () => a());
    const right = Array.from({ length: 1000 }, () => b());
    expect(left).toEqual(right);
  });
});
