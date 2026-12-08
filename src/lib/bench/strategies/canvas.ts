import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { Strategy } from "./types";

/**
 * Greedy word wrap over a pre-split word list.
 * Used by Exp 02 canvas bulk so paragraphs are not re-split every sample.
 * Semantics match wrapWords for the same word sequence.
 */
export function wrapWordList(
  words: string[],
  maxWidthPx: number,
  measureWord: (s: string) => number,
  spaceWidthPx: number,
): number {
  if (words.length === 0) return 0;

  let lines = 1;
  let lineWidth = 0;

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const wordWidth = measureWord(word);

    if (i === 0) {
      lineWidth = wordWidth;
      continue;
    }

    const next = lineWidth + spaceWidthPx + wordWidth;
    if (next > maxWidthPx) {
      lines++;
      lineWidth = wordWidth;
    } else {
      lineWidth = next;
    }
  }

  return lines;
}

/** Greedy word wrap for Exp 01 canvas. Splits `text` on whitespace each call. */
export function wrapWords(
  text: string,
  maxWidthPx: number,
  measureWord: (s: string) => number,
  spaceWidthPx: number,
): number {
  if (text === "") return 0;
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  return wrapWordList(words, maxWidthPx, measureWord, spaceWidthPx);
}

export const canvasStrategy: Strategy = {
  name: "canvas",
  prepareForText: async (text: string, opts) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable");
    }

    ctx.font = opts?.font ?? BENCH_FONT;

    const spaceWidth = ctx.measureText(" ").width;
    const words = text.split(/\s+/).filter((w) => w.length > 0);
    const wordWidths = new Map<string, number>();
    for (const w of words) {
      if (!wordWidths.has(w)) {
        wordWidths.set(w, ctx.measureText(w).width);
      }
    }

    const measureWord = (s: string) => wordWidths.get(s) ?? ctx.measureText(s).width;
    const lineHeightPx = BENCH_LINE_HEIGHT_PX;

    return {
      setupMs: 0,
      measurer: {
        measure: (widthPx: number) => {
          const lineCount = wrapWords(text, widthPx, measureWord, spaceWidth);
          return lineCount * lineHeightPx;
        },
      },
    };
  },
};
