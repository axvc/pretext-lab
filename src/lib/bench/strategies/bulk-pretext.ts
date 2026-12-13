import { prepare, layout } from "@chenglou/pretext";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { BulkStrategy } from "./bulk-types";

/**
 * Pretext bulk strategy (AXV-525).
 *
 * `prepare()` once per paragraph; handles kept in an array and reused for
 * re-layout (never recreated during measureAll). Timed samples are layout only;
 * prepareMs stays separate. prepareMs and layout timings are never summed in
 * data. Cache cold/warm is applied by the session via clearCache() before
 * prepareForTexts (AXV-629), not inside this strategy.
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
      teardown: () => {
        handles.length = 0;
      },
    };
  },
};
