import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import { wrapWordList } from "./canvas";
import type { BulkStrategy } from "./bulk-types";

/**
 * Canvas bulk strategy (AXV-524).
 *
 * One CanvasRenderingContext2D and one shared word-width Map for the whole
 * cell. Prepare fills the cache (each distinct word measured once across all
 * N paragraphs). measureAll wraps every paragraph with greedy word wrap using
 * cached widths.
 *
 * Cache lifetime (AXV-629): there is no module-level Map. Every
 * prepareForTexts allocates a fresh Map, so cold canvas is inherent on each
 * prepare. Warm across cells is "leave prior page/work alone"; this cell still
 * starts empty. Teardown drops canvas, map, and paragraph refs.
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

    // Fresh Map per prepareForTexts (AXV-629 cold canvas).
    const wordWidths = new Map<string, number>();
    const paragraphs: string[][] = [];

    for (const text of texts) {
      const words = text.split(/\s+/).filter((w) => w.length > 0);
      for (const w of words) {
        if (!wordWidths.has(w)) {
          wordWidths.set(w, ctx.measureText(w).width);
        }
      }
      paragraphs.push(words);
    }

    const prepareMs = performance.now() - t0;
    const lineHeightPx = BENCH_LINE_HEIGHT_PX;

    const measureWord = (s: string) => wordWidths.get(s) ?? ctx.measureText(s).width;

    return {
      prepareMs,
      measureAll: (widthPx: number) =>
        paragraphs.map(
          (words) => wrapWordList(words, widthPx, measureWord, spaceWidth) * lineHeightPx,
        ),
      teardown: () => {
        wordWidths.clear();
        paragraphs.length = 0;
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  },
};
