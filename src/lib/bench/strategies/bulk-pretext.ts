import { prepare, layout } from "@chenglou/pretext";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { BulkStrategy } from "./bulk-types";

/**
 * PLACEHOLDER for AXV-525 (Pretext bulk strategy).
 * Uses the library prepare / layout API the same way Exp 01 does, once per paragraph.
 */
export const bulkPretextStrategy: BulkStrategy = {
  name: "pretext",
  prepareForTexts: async (texts, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const t0 = performance.now();
    const handles: Array<ReturnType<typeof prepare>> = [];
    try {
      for (const text of texts) {
        handles.push(prepare(text, font));
      }
    } catch (err) {
      if (err instanceof RangeError) {
        throw new RangeError(`Pretext rejected font "${font}": ${err.message}`);
      }
      throw err;
    }
    const prepareMs = performance.now() - t0;

    return {
      prepareMs,
      measureAll: (widthPx: number) =>
        handles.map((handle) => layout(handle, widthPx, BENCH_LINE_HEIGHT_PX).height),
    };
  },
};
