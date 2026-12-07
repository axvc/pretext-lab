import { mulberry32, randInt } from "./random";
import { CORE_WORD_COUNT, vocabularyOf, zipfSampler } from "./vocabulary";

const LOREM =
  "lorem sit ipsum dolor amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua";

/**
 * A single paragraph of exactly `n` characters (trimmed to a word boundary),
 * built by repeating one 19-word lorem string.
 *
 * Fit for Experiment 01, where one text is measured at a time and repetition
 * inside it is part of the input under test. **Not** fit for bulk runs — see
 * `bulkFixture`, and the note above it, for why.
 */
export function loremOfLength(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";

  let text = LOREM;
  while (text.length < n) {
    text = `${text} ${LOREM}`;
  }

  const clipped = text.slice(0, n);
  const nextChar = text[n];
  if (nextChar === undefined || /\s/.test(nextChar)) {
    return clipped.trimEnd();
  }

  const lastBoundary = clipped.search(/\s+\S*$/);
  if (lastBoundary <= 0) return clipped.trimEnd();

  return clipped.slice(0, lastBoundary).trimEnd();
}

export type BulkFixtureOptions = {
  /** PRNG seed. Same seed + same options ⇒ byte-identical output. */
  seed?: number;
  /** Target mean paragraph length in characters. */
  meanChars?: number;
  /** Half-width of the uniform length range around `meanChars`. */
  spreadChars?: number;
  /**
   * Control condition: return N references to one paragraph of exactly
   * `meanChars` instead of N different ones. This is the fixture the bulk
   * runs are being corrected away from, kept so the correction is measurable.
   */
  identical?: boolean;
  /** Sentence case, full stops and commas. Default `true`. */
  punctuation?: boolean;
  /**
   * Number of word types to draw from. Defaults to a Heaps'-law estimate from
   * `n` and `meanChars`. Pin it explicitly across an N-sweep so that
   * `bulkFixture(smallN)` stays a prefix of `bulkFixture(bigN)`.
   */
  vocabularySize?: number;
};

export const BULK_FIXTURE_DEFAULTS = {
  seed: 0x9e3779b9,
  meanChars: 500,
  spreadChars: 150,
  identical: false,
  punctuation: true,
} as const;

const MIN_SENTENCE_WORDS = 4;
const MAX_SENTENCE_WORDS = 20;
const COMMA_RATE = 0.09;

/** Shortest paragraph the sentence generator can honour without overshooting. */
export const MIN_PARAGRAPH_CHARS = 24;

// Heaps' law: V ≈ K · tokens^β. β = 0.5 is the usual empirical value for
// prose. K is inflated over the textbook ~12 because Zipf sampling only
// realises part of the candidate vocabulary — see notes/calibration.md.
const HEAPS_K = 18;
const HEAPS_BETA = 0.5;
const AVG_TOKEN_CHARS = 8.5;

/**
 * Candidate vocabulary size for a corpus of `n` paragraphs of `meanChars`
 * each. Exported so an N-sweep can pin one vocabulary across every step.
 */
export function heapsVocabularySize(n: number, meanChars: number): number {
  const tokens = Math.max(1, (n * meanChars) / AVG_TOKEN_CHARS);
  const size = Math.round(HEAPS_K * Math.pow(tokens, HEAPS_BETA));
  return Math.max(CORE_WORD_COUNT, size);
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function generateParagraph(
  targetChars: number,
  vocabulary: readonly string[],
  sample: () => number,
  rand: () => number,
  punctuation: boolean,
): string {
  let out = "";

  while (out.length < targetChars) {
    const sentenceTarget = randInt(rand, MIN_SENTENCE_WORDS, MAX_SENTENCE_WORDS);
    let sentence = "";

    for (let i = 0; i < sentenceTarget; i++) {
      let word = vocabulary[sample()]!;
      if (punctuation) {
        if (i === 0) {
          word = capitalize(word);
        } else if (i >= 2 && i + 1 < sentenceTarget && rand() < COMMA_RATE) {
          word += ",";
        }
      }
      sentence = i === 0 ? word : `${sentence} ${word}`;

      const projected = out.length + sentence.length + (out === "" ? 0 : 1);
      if (i + 1 >= MIN_SENTENCE_WORDS && projected >= targetChars) break;
    }

    if (punctuation) {
      if (sentence.endsWith(",")) sentence = sentence.slice(0, -1);
      sentence += ".";
    }

    out = out === "" ? sentence : `${out} ${sentence}`;
  }

  return out;
}

/**
 * N paragraphs for bulk runs, deterministic in `seed`.
 *
 * ## Why this exists
 *
 * The obvious bulk fixture — N copies of `loremOfLength(500)` — stops being a
 * neutral input at scale and becomes the thing being measured. Canvas caches
 * word widths and Pretext keeps a global segment-metric cache, so N copies of
 * one paragraph put both at a ~100% cache hit rate that no real corpus
 * reaches. The measured "cost per paragraph" then reports cache lookup speed,
 * not layout speed.
 *
 * `bulkFixture` produces N *different* paragraphs instead: varied lengths,
 * a Zipf-distributed open vocabulary with a genuine long tail (see
 * `./vocabulary`), and sentence punctuation, since `word` and `word,` are two
 * different cache keys in every one of these strategies.
 *
 * Pass `identical: true` for the control condition. The difference between the
 * two modes at one N is the size of the artefact the old fixture was adding.
 *
 * Paragraph *i* depends only on `(seed, i)` and the option set, so with
 * `vocabularySize` pinned, `bulkFixture(100, o)` is a prefix of
 * `bulkFixture(1000, o)` and an N-sweep varies N alone.
 */
export function bulkFixture(n: number, options: BulkFixtureOptions = {}): string[] {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`bulkFixture: n must be a non-negative integer, got ${n}`);
  }

  const seed = options.seed ?? BULK_FIXTURE_DEFAULTS.seed;
  const meanChars = options.meanChars ?? BULK_FIXTURE_DEFAULTS.meanChars;
  const spreadChars = options.spreadChars ?? BULK_FIXTURE_DEFAULTS.spreadChars;
  const identical = options.identical ?? BULK_FIXTURE_DEFAULTS.identical;
  const punctuation = options.punctuation ?? BULK_FIXTURE_DEFAULTS.punctuation;

  if (!Number.isFinite(meanChars) || meanChars <= 0) {
    throw new Error(`bulkFixture: meanChars must be positive, got ${meanChars}`);
  }
  if (!Number.isFinite(spreadChars) || spreadChars < 0) {
    throw new Error(`bulkFixture: spreadChars must be >= 0, got ${spreadChars}`);
  }
  if (meanChars - spreadChars < MIN_PARAGRAPH_CHARS) {
    throw new Error(
      `bulkFixture: meanChars - spreadChars must be >= ${MIN_PARAGRAPH_CHARS}, ` +
        `got ${meanChars - spreadChars}`,
    );
  }

  if (n === 0) return [];

  const vocabularySize =
    options.vocabularySize ?? heapsVocabularySize(n, meanChars);
  const vocabulary = vocabularyOf(vocabularySize);

  // The control paragraph is fixed at exactly meanChars so that the two modes
  // match on expected total characters. Their per-paragraph length *variance*
  // still differs — zero here, spread there — which is the one axis the
  // control cannot hold constant.
  if (identical) {
    const rand = mulberry32(seed);
    const paragraph = generateParagraph(
      meanChars,
      vocabulary,
      zipfSampler(vocabularySize, rand),
      rand,
      punctuation,
    );
    return new Array<string>(n).fill(paragraph);
  }

  const paragraphs = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    // Per-paragraph stream, so paragraph i does not depend on how many
    // paragraphs were asked for.
    const rand = mulberry32((seed + i * 0x9e3779b9) >>> 0);
    const targetChars = randInt(
      rand,
      Math.round(meanChars - spreadChars),
      Math.round(meanChars + spreadChars),
    );
    paragraphs[i] = generateParagraph(
      targetChars,
      vocabulary,
      zipfSampler(vocabularySize, rand),
      rand,
      punctuation,
    );
  }

  return paragraphs;
}

export type FixtureStats = {
  paragraphs: number;
  distinctParagraphs: number;
  totalChars: number;
  meanChars: number;
  sdChars: number;
  minChars: number;
  maxChars: number;
  /** Whitespace-separated tokens — exactly what `wrapWords` iterates. */
  tokens: number;
  /** Distinct tokens — the size Canvas' word-width cache converges to. */
  types: number;
  typeTokenRatio: number;
  /** Share of tokens whose form was already in the cache. */
  repeatRate: number;
};

/**
 * Descriptive statistics for a corpus. `types` and `repeatRate` are the two
 * numbers that decide whether a fixture is measuring layout or measuring a
 * cache, so they belong in the calibration log next to the timings.
 */
export function fixtureStats(paragraphs: readonly string[]): FixtureStats {
  const count = paragraphs.length;
  if (count === 0) {
    throw new Error("fixtureStats: empty corpus");
  }

  const lengths = paragraphs.map((p) => p.length);
  const totalChars = lengths.reduce((acc, x) => acc + x, 0);
  const meanChars = totalChars / count;
  const variance =
    lengths.reduce((acc, x) => acc + (x - meanChars) ** 2, 0) / count;

  const types = new Set<string>();
  let tokens = 0;
  for (const paragraph of paragraphs) {
    for (const token of paragraph.split(/\s+/)) {
      if (token.length === 0) continue;
      tokens += 1;
      types.add(token);
    }
  }

  return {
    paragraphs: count,
    distinctParagraphs: new Set(paragraphs).size,
    totalChars,
    meanChars,
    sdChars: Math.sqrt(variance),
    minChars: Math.min(...lengths),
    maxChars: Math.max(...lengths),
    tokens,
    types: types.size,
    typeTokenRatio: types.size / tokens,
    repeatRate: tokens === 0 ? 0 : 1 - types.size / tokens,
  };
}
