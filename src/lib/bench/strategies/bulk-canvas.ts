import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import { wrapWords } from "./canvas";
import type { BulkStrategy } from "./bulk-types";

/**
 * PLACEHOLDER for AXV-524 (Canvas bulk strategy).
 * Pre-measures word widths for every paragraph, then wraps at measureAll.
 */
export const bulkCanvasStrategy: BulkStrategy = {
  name: "canvas",
  prepareForTexts: async (texts, opts) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable");
    }

    const font = opts?.font ?? BENCH_FONT;
    const t0 = performance.now();
    ctx.font = font;
    const spaceWidth = ctx.measureText(" ").width;

    const prepared = texts.map((text) => {
      const words = text.split(/\s+/).filter((w) => w.length > 0);
      const wordWidths = new Map<string, number>();
      for (const w of words) {
        if (!wordWidths.has(w)) {
          wordWidths.set(w, ctx.measureText(w).width);
        }
      }
      return { text, wordWidths };
    });

    const prepareMs = performance.now() - t0;
    const lineHeightPx = BENCH_LINE_HEIGHT_PX;

    return {
      prepareMs,
      measureAll: (widthPx: number) =>
        prepared.map(({ text, wordWidths }) => {
          const measureWord = (s: string) => wordWidths.get(s) ?? ctx.measureText(s).width;
          return wrapWords(text, widthPx, measureWord, spaceWidth) * lineHeightPx;
        }),
    };
  },
};
