import { prepare, layout } from "@chenglou/pretext";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { Strategy } from "./types";

export const pretextStrategy: Strategy = {
  name: "pretext",
  prepareForText: async (text: string) => {
    const t0 = performance.now();
    let handle: ReturnType<typeof prepare>;
    try {
      handle = prepare(text, BENCH_FONT);
    } catch (err) {
      if (err instanceof RangeError) {
        throw new RangeError(`Pretext rejected font "${BENCH_FONT}": ${err.message}`);
      }
      throw err;
    }
    const setupMs = performance.now() - t0;

    return {
      setupMs,
      measurer: {
        measure: (widthPx: number) => layout(handle, widthPx, BENCH_LINE_HEIGHT_PX).height,
      },
    };
  },
};
