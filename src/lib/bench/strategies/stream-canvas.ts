import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { StreamStrategy } from "./stream-types";

/**
 * Split `text` into extended grapheme clusters. Matches Pretext's emergency
 * overflow-wrap:break-word cuts (grapheme boundaries, not code units).
 */
export function segmentGraphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return [...segmenter.segment(text)].map((part) => part.segment);
  }
  return [...text];
}

/**
 * Incremental greedy word-wrap state for streaming canvas measurement.
 *
 * Preserves completed lines before the active word and only remeasures /
 * rewraps that trailing word. Whitespace (spaces, tabs, newlines) ends the
 * current word. Mid-word BPE chunks grow the active word in place, then the
 * word is re-placed from its checkpoint (including emergency grapheme breaks
 * when it exceeds `maxWidthPx`, matching Pretext / CSS overflow-wrap:break-word).
 */
export type IncrementalWrapState = {
  maxWidthPx: number;
  spaceWidthPx: number;
  measureWord: (word: string) => number;
  /** Finished lines that no longer change when the active word grows. */
  completedLineCount: number;
  /** Width of the active (last) line after placing the active word. */
  lineWidth: number;
  /** How many words sit on the active line after placing the active word. */
  wordsOnLine: number;
  /** Layout checkpoint taken when the active word began. */
  completedBeforeActive: number;
  lineWidthBeforeActive: number;
  wordsBeforeActive: number;
  /** Trailing word under construction (may grow across BPE tokens). */
  activeWord: string;
  /** True after whitespace; the next non-whitespace starts a new word. */
  afterWhitespace: boolean;
};

export function createIncrementalWrapState(input: {
  maxWidthPx: number;
  spaceWidthPx: number;
  measureWord: (word: string) => number;
}): IncrementalWrapState {
  return {
    maxWidthPx: input.maxWidthPx,
    spaceWidthPx: input.spaceWidthPx,
    measureWord: input.measureWord,
    completedLineCount: 0,
    lineWidth: 0,
    wordsOnLine: 0,
    completedBeforeActive: 0,
    lineWidthBeforeActive: 0,
    wordsBeforeActive: 0,
    activeWord: "",
    afterWhitespace: true,
  };
}

/** Line count for the text appended so far (0 when empty / whitespace-only). */
export function incrementalLineCount(state: IncrementalWrapState): number {
  if (state.wordsOnLine === 0 && state.activeWord.length === 0) return 0;
  return state.completedLineCount + 1;
}

/**
 * Place `word` from a cleared line start, breaking on grapheme boundaries when
 * it exceeds maxWidth (overflow-wrap:break-word emergency path).
 * Returns completed lines consumed inside the word (not counting the last frag)
 * and the last fragment width.
 */
export function packOverflowingWord(
  word: string,
  maxWidthPx: number,
  measureWord: (word: string) => number,
): { innerCompletedLines: number; lastLineWidth: number } {
  const wordWidth = measureWord(word);
  if (wordWidth <= maxWidthPx) {
    return { innerCompletedLines: 0, lastLineWidth: wordWidth };
  }

  const graphemes = segmentGraphemes(word);
  let innerCompletedLines = 0;
  let lineWidth = 0;
  let graphemesOnLine = 0;

  for (const grapheme of graphemes) {
    const advance = measureWord(grapheme);
    if (graphemesOnLine > 0 && lineWidth + advance > maxWidthPx) {
      innerCompletedLines += 1;
      lineWidth = advance;
      graphemesOnLine = 1;
    } else {
      lineWidth += advance;
      graphemesOnLine += 1;
    }
  }

  return { innerCompletedLines, lastLineWidth: lineWidth };
}

/**
 * Restore the pre-word checkpoint and re-place the entire active word, soft-wrapping
 * before emergency grapheme breaks (break-word, not anywhere).
 */
function relayoutActiveWord(state: IncrementalWrapState): void {
  let completed = state.completedBeforeActive;
  let lineWidth = state.lineWidthBeforeActive;
  let wordsOnLine = state.wordsBeforeActive;
  const word = state.activeWord;

  if (word.length === 0) {
    state.completedLineCount = completed;
    state.lineWidth = lineWidth;
    state.wordsOnLine = wordsOnLine;
    return;
  }

  const wordWidth = state.measureWord(word);

  // Soft wrap: prefer moving the whole word to the next line when it does not
  // fit with prior content. Only then consider mid-word emergency breaks.
  if (wordsOnLine > 0) {
    if (lineWidth + state.spaceWidthPx + wordWidth <= state.maxWidthPx) {
      state.completedLineCount = completed;
      state.lineWidth = lineWidth + state.spaceWidthPx + wordWidth;
      state.wordsOnLine = wordsOnLine + 1;
      return;
    }
    completed += 1;
    lineWidth = 0;
    wordsOnLine = 0;
  }

  if (wordWidth <= state.maxWidthPx) {
    state.completedLineCount = completed;
    state.lineWidth = wordWidth;
    state.wordsOnLine = 1;
    return;
  }

  const packed = packOverflowingWord(word, state.maxWidthPx, state.measureWord);
  state.completedLineCount = completed + packed.innerCompletedLines;
  state.lineWidth = packed.lastLineWidth;
  state.wordsOnLine = 1;
}

function beginActiveWord(state: IncrementalWrapState, chunk: string): void {
  state.completedBeforeActive = state.completedLineCount;
  state.lineWidthBeforeActive = state.lineWidth;
  state.wordsBeforeActive = state.wordsOnLine;
  state.activeWord = chunk;
  state.afterWhitespace = false;
  relayoutActiveWord(state);
}

function growActiveWord(state: IncrementalWrapState, chunk: string): void {
  state.activeWord += chunk;
  relayoutActiveWord(state);
}

/** Append one token into the incremental wrap state. */
export function appendTokenToWrap(state: IncrementalWrapState, token: string): void {
  if (token.length === 0) return;

  let i = 0;
  while (i < token.length) {
    const ch = token[i]!;
    if (/\s/.test(ch)) {
      if (state.activeWord.length > 0) {
        // Word is already laid out; clear the builder. Checkpoint for the next
        // word is the current line state.
        state.activeWord = "";
      }
      state.afterWhitespace = true;
      i += 1;
      continue;
    }

    let j = i + 1;
    while (j < token.length && !/\s/.test(token[j]!)) j += 1;
    const chunk = token.slice(i, j);
    i = j;

    if (state.afterWhitespace || state.activeWord.length === 0) {
      beginActiveWord(state, chunk);
    } else {
      growActiveWord(state, chunk);
    }
  }
}

/**
 * Canvas streaming strategy for Experiment 04 (AXV-800).
 *
 * Offscreen Canvas 2D `measureText` with incremental greedy wrap from the
 * last word. Oversized words break on grapheme boundaries (Pretext /
 * overflow-wrap:break-word). Returns `lineCount * BENCH_LINE_HEIGHT_PX`.
 */
export const streamCanvasStrategy: StreamStrategy = {
  name: "canvas",
  createStream: async (opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const widthPx = opts?.widthPx ?? 600;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable");
    }
    ctx.font = font;
    const spaceWidthPx = ctx.measureText(" ").width;

    const wordWidths = new Map<string, number>();
    const measureWord = (word: string): number => {
      const cached = wordWidths.get(word);
      if (cached !== undefined) return cached;
      const width = ctx.measureText(word).width;
      wordWidths.set(word, width);
      return width;
    };

    const state = createIncrementalWrapState({
      maxWidthPx: widthPx,
      spaceWidthPx,
      measureWord,
    });

    return {
      appendToken: (token: string) => {
        appendTokenToWrap(state, token);
        return incrementalLineCount(state) * BENCH_LINE_HEIGHT_PX;
      },
      teardown: () => {
        wordWidths.clear();
        state.activeWord = "";
        state.completedLineCount = 0;
        state.lineWidth = 0;
        state.wordsOnLine = 0;
        state.completedBeforeActive = 0;
        state.lineWidthBeforeActive = 0;
        state.wordsBeforeActive = 0;
        state.afterWhitespace = true;
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  },
};
