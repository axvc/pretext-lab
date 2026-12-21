import { fnv1a64 } from "./hash";
import { mulberry32 } from "./random";
import {
  BULK_FIXTURE_DEFAULTS,
  bulkFixture,
  heapsVocabularySize,
} from "./text-fixtures";

/**
 * Chunking modes for Experiment 04 streaming workloads.
 *
 * - `bpe-like`: variable 1-8 character pieces with a short-biased length
 *   distribution, space-prefixed subwords, and standalone punctuation.
 * - `fixed`: equal-length slices of the same underlying text (control).
 */
export type StreamChunkMode = "bpe-like" | "fixed";

export type StreamFixtureOptions = {
  /** PRNG seed. Same seed + same options ⇒ byte-identical output. */
  seed?: number;
  /** Token arrival shape. Default `bpe-like`. */
  mode?: StreamChunkMode;
  /**
   * Fixed-mode slice length in characters. Ignored for `bpe-like`.
   * Default `4`.
   */
  fixedChunkSize?: number;
  /** Number of paragraphs in the synthetic assistant reply. Default `8`. */
  paragraphCount?: number;
  /** Target mean paragraph length in characters. */
  meanChars?: number;
  /** Half-width of the uniform length range around `meanChars`. */
  spreadChars?: number;
  /** Candidate vocabulary size; pinned the same way as `bulkFixture`. */
  vocabularySize?: number;
  /**
   * When set, return exactly this many tokens. Extra paragraphs are generated
   * until the stream is long enough; surplus tokens are dropped.
   */
  tokenCount?: number;
};

/**
 * One-line methodology description of the BPE-like chunk distribution.
 * Safe to quote on the Experiment 04 methodology page.
 */
export const STREAM_BPE_CHUNK_DISTRIBUTION =
  "BPE-like tokens of 1-8 characters with length weights peaking at 2-4 chars, space-prefixed subwords, and standalone punctuation.";

export const STREAM_FIXTURE_DEFAULTS = {
  seed: 20261213,
  mode: "bpe-like" as const,
  fixedChunkSize: 4,
  paragraphCount: 8,
  meanChars: BULK_FIXTURE_DEFAULTS.meanChars,
  spreadChars: BULK_FIXTURE_DEFAULTS.spreadChars,
} as const;

/** Inclusive length bounds for BPE-like tokens. */
export const STREAM_BPE_MIN_CHARS = 1;
export const STREAM_BPE_MAX_CHARS = 8;

/**
 * Relative weights for token body lengths 1..8. Short pieces dominate, matching
 * the shape of English BPE streams (function words, subword fragments).
 */
const BPE_LENGTH_WEIGHTS = [0.12, 0.24, 0.22, 0.16, 0.1, 0.08, 0.05, 0.03] as const;

const BPE_LENGTH_CDF: number[] = (() => {
  const cdf: number[] = [];
  let total = 0;
  for (const w of BPE_LENGTH_WEIGHTS) {
    total += w;
    cdf.push(total);
  }
  for (let i = 0; i < cdf.length; i++) cdf[i]! /= total;
  return cdf;
})();

const PUNCT = new Set([".", ",", "!", "?", ";", ":", "(", ")", '"', "'"]);

export type StreamFixtureExport = {
  id: string;
  generator: "streamFixture";
  params: {
    seed: number;
    mode: StreamChunkMode;
    fixedChunkSize: number | null;
    paragraphCount: number;
    meanChars: number;
    spreadChars: number;
    vocabularySize: number;
    tokenCount: number;
  };
  chars: number;
  tokenCount: number;
  hash: string;
  /** Copied into run exports so methodology can cite the chunk shape. */
  chunkDistribution: string;
};

export type StreamFixture = {
  text: string;
  tokens: string[];
  seed: number;
  mode: StreamChunkMode;
  fixedChunkSize: number | null;
  hash: string;
  /** Fixture entry ready for Experiment 04 run export metadata. */
  exportMeta: StreamFixtureExport;
};

function sampleBpeLength(rand: () => number): number {
  const u = rand();
  for (let i = 0; i < BPE_LENGTH_CDF.length; i++) {
    if (u <= BPE_LENGTH_CDF[i]!) return i + 1;
  }
  return STREAM_BPE_MAX_CHARS;
}

function isPunct(ch: string): boolean {
  return PUNCT.has(ch);
}

/**
 * Split `text` into BPE-like 1-8 character tokens.
 *
 * Leading spaces attach to the following word piece when there is room.
 * Punctuation and newline runs are emitted as their own tokens. Mid-word
 * splits produce subword pieces without a leading space.
 */
export function tokenizeBpeLike(text: string, rand: () => number): string[] {
  if (text.length === 0) return [];

  const tokens: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;

    if (ch === "\n") {
      let j = i + 1;
      while (j < text.length && text[j] === "\n" && j - i < STREAM_BPE_MAX_CHARS) {
        j += 1;
      }
      tokens.push(text.slice(i, j));
      i = j;
      continue;
    }

    if (isPunct(ch)) {
      tokens.push(ch);
      i += 1;
      continue;
    }

    const start = i;
    let budget = sampleBpeLength(rand);

    if (ch === " ") {
      // Space before punctuation stays alone so "." remains a one-char token.
      if (i + 1 >= text.length || isPunct(text[i + 1]!) || text[i + 1] === "\n") {
        tokens.push(" ");
        i += 1;
        continue;
      }
      // Space-prefixed subword: keep the space attached to at least one body
      // character (GPT-style), so a sampled length of 1 becomes 2.
      budget = Math.max(2, budget);
      i += 1;
      budget -= 1;
    }

    while (budget > 0 && i < text.length) {
      const next = text[i]!;
      if (next === " " || next === "\n" || isPunct(next)) break;
      i += 1;
      budget -= 1;
    }

    // Degenerate empty span: always emit at least one character.
    if (i === start) {
      i = Math.min(start + 1, text.length);
    }

    tokens.push(text.slice(start, i));
  }

  return tokens;
}

/** Split `text` into equal `chunkSize` slices; the final slice may be shorter. */
export function tokenizeFixed(text: string, chunkSize: number): string[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error(`tokenizeFixed: chunkSize must be a positive integer, got ${chunkSize}`);
  }
  if (text.length === 0) return [];

  const tokens: string[] = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    tokens.push(text.slice(i, i + chunkSize));
  }
  return tokens;
}

function resolveOptions(options: StreamFixtureOptions = {}) {
  const seed = options.seed ?? STREAM_FIXTURE_DEFAULTS.seed;
  const mode = options.mode ?? STREAM_FIXTURE_DEFAULTS.mode;
  const fixedChunkSize = options.fixedChunkSize ?? STREAM_FIXTURE_DEFAULTS.fixedChunkSize;
  const paragraphCount = options.paragraphCount ?? STREAM_FIXTURE_DEFAULTS.paragraphCount;
  const meanChars = options.meanChars ?? STREAM_FIXTURE_DEFAULTS.meanChars;
  const spreadChars = options.spreadChars ?? STREAM_FIXTURE_DEFAULTS.spreadChars;

  if (!Number.isInteger(paragraphCount) || paragraphCount < 1) {
    throw new Error(
      `streamFixture: paragraphCount must be a positive integer, got ${paragraphCount}`,
    );
  }
  if (mode === "fixed" && (!Number.isInteger(fixedChunkSize) || fixedChunkSize < 1)) {
    throw new Error(
      `streamFixture: fixedChunkSize must be a positive integer, got ${fixedChunkSize}`,
    );
  }
  if (options.tokenCount !== undefined) {
    if (!Number.isInteger(options.tokenCount) || options.tokenCount < 0) {
      throw new Error(
        `streamFixture: tokenCount must be a non-negative integer, got ${options.tokenCount}`,
      );
    }
  }

  const vocabularySize =
    options.vocabularySize ?? heapsVocabularySize(paragraphCount, meanChars);

  return {
    seed,
    mode,
    fixedChunkSize,
    paragraphCount,
    meanChars,
    spreadChars,
    vocabularySize,
    tokenCount: options.tokenCount,
  };
}

function generateResponseText(
  paragraphCount: number,
  seed: number,
  meanChars: number,
  spreadChars: number,
  vocabularySize: number,
): string {
  const paragraphs = bulkFixture(paragraphCount, {
    seed,
    meanChars,
    spreadChars,
    vocabularySize,
    identical: false,
    punctuation: true,
  });
  return paragraphs.join("\n\n");
}

function tokenize(
  text: string,
  mode: StreamChunkMode,
  seed: number,
  fixedChunkSize: number,
): string[] {
  if (mode === "fixed") return tokenizeFixed(text, fixedChunkSize);
  // Dedicated stream so token lengths do not consume the text-generation PRNG.
  return tokenizeBpeLike(text, mulberry32((seed ^ 0x51ed270b) >>> 0));
}

/**
 * Canonical fingerprint payload: underlying text, chunk mode, seed, optional
 * fixed size, and the emitted token stream. Hashing this (not the raw text
 * alone) keeps two modes with the same prose from colliding in exports.
 */
export function streamFixtureHashPayload(input: {
  text: string;
  tokens: readonly string[];
  seed: number;
  mode: StreamChunkMode;
  fixedChunkSize: number | null;
}): string {
  const size = input.fixedChunkSize == null ? "" : String(input.fixedChunkSize);
  return [
    `mode=${input.mode}`,
    `seed=${input.seed}`,
    `fixedChunkSize=${size}`,
    `text=${input.text}`,
    `tokens=${input.tokens.join("\0")}`,
  ].join("\n");
}

export function streamFixtureId(
  mode: StreamChunkMode,
  seed: number,
  tokenCount: number,
  fixedChunkSize: number | null = null,
): string {
  if (mode === "fixed") {
    return `stream-fixed-${fixedChunkSize}@${tokenCount}@${seed}`;
  }
  return `stream-bpe@${tokenCount}@${seed}`;
}

function toExportMeta(input: {
  text: string;
  tokens: string[];
  seed: number;
  mode: StreamChunkMode;
  fixedChunkSize: number | null;
  paragraphCount: number;
  meanChars: number;
  spreadChars: number;
  vocabularySize: number;
  hash: string;
}): StreamFixtureExport {
  return {
    id: streamFixtureId(input.mode, input.seed, input.tokens.length, input.fixedChunkSize),
    generator: "streamFixture",
    params: {
      seed: input.seed,
      mode: input.mode,
      fixedChunkSize: input.mode === "fixed" ? input.fixedChunkSize : null,
      paragraphCount: input.paragraphCount,
      meanChars: input.meanChars,
      spreadChars: input.spreadChars,
      vocabularySize: input.vocabularySize,
      tokenCount: input.tokens.length,
    },
    chars: input.text.length,
    tokenCount: input.tokens.length,
    hash: input.hash,
    chunkDistribution:
      input.mode === "bpe-like"
        ? STREAM_BPE_CHUNK_DISTRIBUTION
        : `Fixed ${input.fixedChunkSize}-character chunks of the same underlying response text.`,
  };
}

/**
 * Deterministic LLM-like response text plus a token stream for Experiment 04.
 *
 * Text comes from the bulk fixture/vocabulary system (multi-sentence paragraphs).
 * Tokens are either BPE-like 1-8 character pieces or equal fixed-length chunks.
 * `tokens.join("")` always reconstructs `text` exactly.
 */
export function streamFixture(options: StreamFixtureOptions = {}): StreamFixture {
  const resolved = resolveOptions(options);
  const {
    seed,
    mode,
    fixedChunkSize,
    meanChars,
    spreadChars,
    vocabularySize,
    tokenCount: requestedTokenCount,
  } = resolved;
  let { paragraphCount } = resolved;

  let text = generateResponseText(
    paragraphCount,
    seed,
    meanChars,
    spreadChars,
    vocabularySize,
  );
  let tokens = tokenize(text, mode, seed, fixedChunkSize);

  // Grow the reply until the stream can supply the requested token count.
  // Paragraph index offset keeps added paragraphs deterministic and disjoint.
  if (requestedTokenCount !== undefined) {
    let guard = 0;
    while (tokens.length < requestedTokenCount) {
      guard += 1;
      if (guard > 64) {
        throw new Error(
          `streamFixture: failed to reach ${requestedTokenCount} tokens after growing the reply`,
        );
      }
      paragraphCount += 4;
      // Re-pin vocabulary growth with the expanded paragraph count so the
      // open vocabulary keeps a realistic tail as the reply lengthens.
      const grownVocabulary =
        options.vocabularySize ?? heapsVocabularySize(paragraphCount, meanChars);
      text = generateResponseText(
        paragraphCount,
        seed,
        meanChars,
        spreadChars,
        grownVocabulary,
      );
      tokens = tokenize(text, mode, seed, fixedChunkSize);
    }
    tokens = tokens.slice(0, requestedTokenCount);
    text = tokens.join("");
  }

  const exportFixedSize = mode === "fixed" ? fixedChunkSize : null;
  const hash = fnv1a64(
    streamFixtureHashPayload({
      text,
      tokens,
      seed,
      mode,
      fixedChunkSize: exportFixedSize,
    }),
  );

  const exportMeta = toExportMeta({
    text,
    tokens,
    seed,
    mode,
    fixedChunkSize: exportFixedSize,
    paragraphCount,
    meanChars,
    spreadChars,
    vocabularySize:
      options.vocabularySize ?? heapsVocabularySize(paragraphCount, meanChars),
    hash,
  });

  return {
    text,
    tokens,
    seed,
    mode,
    fixedChunkSize: exportFixedSize,
    hash,
    exportMeta,
  };
}
