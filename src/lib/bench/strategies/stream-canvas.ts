import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { StreamStrategy } from "./stream-types";

/**
 * Incremental greedy word-wrap state for streaming canvas measurement.
 *
 * Preserves completed lines and only remeasures / rewraps from the active
 * trailing word. Whitespace (spaces, tabs, newlines) ends the current word;
 * mid-word BPE chunks grow the active word in place. Semantics match
 * `wrapWords` / `wrapWordList` for the same accumulated text under
 * white-space:normal (newlines collapse to word separators, not blank lines).
 */
export type IncrementalWrapState = {
  maxWidthPx: number;
  spaceWidthPx: number;
  measureWord: (word: string) => number;
  /** Finished lines before the active line. 0 until the first word is placed. */
  completedLineCount: number;
  /** Width of the active line, including the active word when placed. */
  lineWidth: number;
  /** How many words currently sit on the active line (including active). */
  wordsOnLine: number;
  /** Trailing word under construction (may grow across BPE tokens). */
  activeWord: string;
  activeWordWidth: number;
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
    activeWord: "",
    activeWordWidth: 0,
    afterWhitespace: true,
  };
}

/** Line count matching wrapWordList for the text appended so far. */
export function incrementalLineCount(state: IncrementalWrapState): number {
  if (state.wordsOnLine === 0 && state.activeWord.length === 0) return 0;
  return state.completedLineCount + 1;
}

/**
 * Place or update the active word on the current line. When growing a word
 * that was already placed, subtract the old width and re-check the wrap.
 */
function placeOrUpdateActiveWord(state: IncrementalWrapState, previousWidth: number): void {
  const wordWidth = state.activeWordWidth;

  if (state.wordsOnLine === 0) {
    // First word on this line (and possibly the whole stream).
    state.lineWidth = wordWidth;
    state.wordsOnLine = 1;
    return;
  }

  if (previousWidth === 0) {
    // New word after whitespace: try to keep it on the current line.
    const next = state.lineWidth + state.spaceWidthPx + wordWidth;
    if (next > state.maxWidthPx) {
      state.completedLineCount += 1;
      state.lineWidth = wordWidth;
      state.wordsOnLine = 1;
    } else {
      state.lineWidth = next;
      state.wordsOnLine += 1;
    }
    return;
  }

  // Mid-word growth: replace the previous contribution of this word.
  state.lineWidth = state.lineWidth - previousWidth + wordWidth;
  if (state.lineWidth > state.maxWidthPx && state.wordsOnLine > 1) {
    // Word no longer fits with prior words on this line; wrap it alone.
    state.completedLineCount += 1;
    state.lineWidth = wordWidth;
    state.wordsOnLine = 1;
  }
}

/** Append one token into the incremental wrap state. */
export function appendTokenToWrap(state: IncrementalWrapState, token: string): void {
  if (token.length === 0) return;

  let i = 0;
  while (i < token.length) {
    const ch = token[i]!;
    if (/\s/.test(ch)) {
      // Whitespace ends the active word; further whitespace is a no-op for
      // white-space:normal (collapsed), but marks that a new word follows.
      if (state.activeWord.length > 0) {
        // Word is already placed on the line; just clear the builder.
        state.activeWord = "";
        state.activeWordWidth = 0;
      }
      state.afterWhitespace = true;
      i += 1;
      continue;
    }

    // Consume a maximal non-whitespace run from this token.
    let j = i + 1;
    while (j < token.length && !/\s/.test(token[j]!)) j += 1;
    const chunk = token.slice(i, j);
    i = j;

    if (state.afterWhitespace || state.activeWord.length === 0) {
      // Starting a new word (first content, or after whitespace).
      state.afterWhitespace = false;
      state.activeWord = chunk;
      state.activeWordWidth = state.measureWord(chunk);
      placeOrUpdateActiveWord(state, 0);
    } else {
      // BPE-like mid-word continuation.
      const previousWidth = state.activeWordWidth;
      state.activeWord += chunk;
      state.activeWordWidth = state.measureWord(state.activeWord);
      placeOrUpdateActiveWord(state, previousWidth);
    }
  }
}

/**
 * Canvas streaming strategy for Experiment 04 (AXV-800).
 *
 * Offscreen Canvas 2D `measureText` with incremental greedy wrap from the
 * last line. Returns `lineCount * BENCH_LINE_HEIGHT_PX`.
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
        state.activeWordWidth = 0;
        state.completedLineCount = 0;
        state.lineWidth = 0;
        state.wordsOnLine = 0;
        state.afterWhitespace = true;
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  },
};
