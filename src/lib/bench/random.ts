/**
 * Deterministic PRNG for fixture generation.
 *
 * `Math.random()` is unusable here: a fixture that differs between two runs
 * means two runs of the "same" benchmark measured two different corpora, and
 * every cross-browser or cross-machine comparison silently becomes invalid.
 * mulberry32 is 32-bit integer arithmetic end to end (`Math.imul`, unsigned
 * shifts), so the same seed yields the same stream in every JS engine.
 */
export function mulberry32(seed: number): () => number {
  if (!Number.isFinite(seed)) {
    throw new Error("mulberry32: seed must be a finite number");
  }

  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in `[min, max]`, both inclusive. */
export function randInt(rand: () => number, min: number, max: number): number {
  if (max < min) throw new Error("randInt: max must be >= min");
  return min + Math.floor(rand() * (max - min + 1));
}
