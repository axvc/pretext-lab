/**
 * Open vocabulary for bulk fixtures.
 *
 * A *closed* word list cannot produce a realistic corpus at bulk scale. With
 * 62 words and 1000 paragraphs every word type is seen hundreds of times, so
 * Canvas' per-word width cache and Pretext's global segment cache both sit at
 * ~100% hit rate — the same failure mode as repeating one lorem paragraph,
 * only one level down. Real prose instead follows Heaps' law: the number of
 * distinct types keeps growing as V ≈ K·tokens^β, β ≈ 0.5. There is always a
 * tail of words the cache has never seen.
 *
 * So the vocabulary here is open-ended: a core of real Latin function and
 * content words (the head of the distribution) followed by morphologically
 * plausible Latin forms generated from stems, suffixes and prefixes (the
 * tail). Sampling is Zipf–Mandelbrot over the resulting rank order, which
 * reproduces both the head concentration and the long tail.
 */

// Rank-ordered: function words first, then content words. Duplicates are
// harmless — `vocabularyOf` de-duplicates while preserving first occurrence.
const CORE_WORDS = [
  "et", "in", "ut", "non", "ad", "est", "qui", "quae", "quod", "sed",
  "cum", "de", "ex", "per", "sunt", "esse", "id", "ab", "aut", "si",
  "nec", "atque", "quam", "hoc", "eius", "sit", "iam", "nunc", "ita", "tam",
  "enim", "autem", "vero", "quidem", "etiam", "tantum", "modo", "magis", "minus", "satis",
  "semper", "saepe", "numquam", "ubi", "unde", "inde", "ergo", "igitur", "nam", "quia",
  "quoniam", "dum", "donec", "antequam", "postquam", "hic", "haec", "ille", "illa", "ipse",
  "lorem", "ipsum", "dolor", "amet", "consectetur", "adipiscing", "elit", "eiusmod", "tempor", "incididunt",
  "labore", "dolore", "magna", "aliqua", "veniam", "quis", "nostrud", "exercitation", "ullamco", "laboris",
  "nisi", "aliquip", "commodo", "consequat", "duis", "aute", "irure", "reprehenderit", "voluptate", "velit",
  "cillum", "fugiat", "nulla", "pariatur", "excepteur", "sint", "occaecat", "cupidatat", "proident", "culpa",
  "officia", "deserunt", "mollit", "anim", "laborum", "sapiente", "delectus", "accusamus", "doloribus", "asperiores",
  "repellat", "ratione", "voluptatem", "sequi", "nesciunt", "porro", "quisquam", "adipisci", "tempora", "incidunt",
  "magnam", "quaerat", "aliquam", "corporis", "suscipit", "laboriosam", "aliquid", "molestiae", "consequatur", "vel",
  "illum", "harum", "rerum", "facilis", "expedita", "distinctio", "libero", "soluta", "nobis", "eligendi",
  "optio", "cumque", "impedit", "minima", "placeat", "facere", "possimus", "omnis", "assumenda", "repellendus",
  "temporibus", "quibusdam", "officiis", "debitis", "necessitatibus", "eveniet", "voluptates", "recusandae", "itaque", "earum",
  "tenetur", "maiores", "alias", "perferendis", "obcaecati", "similique", "commodi", "veritatis", "architecto", "beatae",
  "vitae", "dicta", "explicabo", "aspernatur", "odit", "fugit", "sequitur", "consequuntur", "nemo", "ipsam",
] as const;

const TAIL_STEMS = [
  "volupt", "labor", "tempor", "rat", "sent", "doc", "mor", "nat",
  "civ", "urb", "libr", "aud", "vid", "cred", "reg", "duc",
  "fer", "cap", "mit", "scrib", "curr", "vert", "spec", "ten",
  "port", "pon", "sta", "vol", "part", "sign", "form", "grad",
  "flu", "loc", "nomin", "oper", "ord", "pass", "quaer", "sol",
] as const;

const TAIL_SUFFIXES = [
  "us", "um", "is", "em", "orum", "ibus", "atio", "ationem",
  "itas", "itatem", "amus", "atis", "antur", "erunt", "endum", "entia",
  "ivus", "ivum", "osus", "iter",
] as const;

const TAIL_PREFIXES = [
  "ab", "ad", "ante", "circum", "con", "contra", "de", "dis",
  "ex", "extra", "in", "inter", "intra", "ob", "per", "post",
  "prae", "pro", "re", "sub", "super", "trans", "ultra", "sine",
] as const;

/**
 * Deterministic stream of tail word forms, in stable rank order: bare
 * `stem+suffix` first, then prefixed forms, then doubly-suffixed forms.
 * Roughly 420k forms before the generator is exhausted.
 */
function* tailForms(): Generator<string> {
  for (const extra of ["", ...TAIL_SUFFIXES]) {
    for (const prefix of ["", ...TAIL_PREFIXES]) {
      for (const suffix of TAIL_SUFFIXES) {
        for (const stem of TAIL_STEMS) {
          yield `${prefix}${stem}${suffix}${extra}`;
        }
      }
    }
  }
}

const cache = new Map<number, readonly string[]>();

/**
 * The first `size` word types in rank order: real words first, generated
 * forms after. De-duplicated, so `vocabularyOf(n)` is always a prefix of
 * `vocabularyOf(m)` for n < m.
 */
export function vocabularyOf(size: number): readonly string[] {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`vocabularyOf: size must be a positive integer, got ${size}`);
  }

  const cached = cache.get(size);
  if (cached) return cached;

  const seen = new Set<string>();
  const words: string[] = [];

  const push = (word: string): boolean => {
    if (seen.has(word)) return false;
    seen.add(word);
    words.push(word);
    return words.length >= size;
  };

  for (const word of CORE_WORDS) {
    if (push(word)) break;
  }

  if (words.length < size) {
    for (const form of tailForms()) {
      if (push(form)) break;
    }
  }

  if (words.length < size) {
    throw new Error(
      `vocabularyOf: exhausted word forms at ${words.length}, ${size} requested`,
    );
  }

  const frozen: readonly string[] = words;
  cache.set(size, frozen);
  return frozen;
}

/** Number of real (non-generated) words available at the head of the ranking. */
export const CORE_WORD_COUNT: number = new Set(CORE_WORDS).size;

// Zipf–Mandelbrot: p(rank) ∝ 1 / (rank + q)^s. The classic s ≈ 1 with a small
// q flattens the very top of the curve, which is what real corpora look like.
const ZIPF_S = 1.07;
const ZIPF_Q = 2.7;

const cdfCache = new Map<number, Float64Array>();

function zipfCdf(size: number): Float64Array {
  const cached = cdfCache.get(size);
  if (cached) return cached;

  const cdf = new Float64Array(size);
  let total = 0;
  for (let i = 0; i < size; i++) {
    total += 1 / Math.pow(i + 1 + ZIPF_Q, ZIPF_S);
    cdf[i] = total;
  }
  for (let i = 0; i < size; i++) cdf[i]! /= total;

  cdfCache.set(size, cdf);
  return cdf;
}

/**
 * Draws word indices from a Zipf–Mandelbrot distribution over `[0, size)`.
 * Returned as a sampler so the CDF and its binary search are set up once per
 * corpus rather than once per word.
 */
export function zipfSampler(size: number, rand: () => number): () => number {
  const cdf = zipfCdf(size);
  return () => {
    const u = rand();
    let lo = 0;
    let hi = size - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid]! < u) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}
