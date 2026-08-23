import { describe, expect, it } from "vitest";
import { mulberry32, randInt } from "./random";

describe("mulberry32", () => {
  it("produces the same stream for the same seed", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const left = Array.from({ length: 32 }, () => a());
    const right = Array.from({ length: 32 }, () => b());
    expect(left).toEqual(right);
  });

  it("produces a different stream for a different seed", () => {
    const a = Array.from({ length: 32 }, mulberry32(1));
    const b = Array.from({ length: 32 }, mulberry32(2));
    expect(a).not.toEqual(b);
  });

  it("stays inside [0, 1)", () => {
    const rand = mulberry32(0x9e3779b9);
    for (let i = 0; i < 10_000; i++) {
      const v = rand();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("is roughly uniform across 10 buckets", () => {
    const rand = mulberry32(7);
    const buckets = new Array<number>(10).fill(0);
    const n = 100_000;
    for (let i = 0; i < n; i++) buckets[Math.floor(rand() * 10)]! += 1;
    for (const count of buckets) {
      expect(count).toBeGreaterThan(n / 10 * 0.9);
      expect(count).toBeLessThan(n / 10 * 1.1);
    }
  });

  it("rejects a non-finite seed", () => {
    expect(() => mulberry32(Number.NaN)).toThrow(/finite/);
  });

  it("treats seed 0 as a usable seed rather than degenerating", () => {
    const rand = mulberry32(0);
    const values = Array.from({ length: 8 }, () => rand());
    expect(new Set(values).size).toBe(8);
  });
});

describe("randInt", () => {
  it("covers the inclusive range and nothing outside it", () => {
    const rand = mulberry32(11);
    const seen = new Set<number>();
    for (let i = 0; i < 5000; i++) {
      const v = randInt(rand, 3, 7);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(7);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([3, 4, 5, 6, 7]);
  });

  it("returns the single value when min === max", () => {
    const rand = mulberry32(1);
    expect(randInt(rand, 5, 5)).toBe(5);
  });

  it("rejects an inverted range", () => {
    expect(() => randInt(mulberry32(1), 9, 2)).toThrow(/max/);
  });
});
