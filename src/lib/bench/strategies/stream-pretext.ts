import { clearCache, layout, prepare } from "@chenglou/pretext";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import type { StreamStrategy } from "./stream-types";

/**
 * Pretext streaming strategy for Experiment 04 (AXV-800).
 *
 * Matches the AXV-797 feasibility probe model: on every token, re-`prepare` the
 * accumulated text and `layout()` at a fixed bubble width. Cache cold starts
 * are session-owned: call `clearStreamPretextCache()` (or `clearCache()`)
 * before `createStream`. This strategy never clears on its own, so warm reuse
 * stays possible if a future session wants it.
 */
export const streamPretextStrategy: StreamStrategy = {
  name: "pretext",
  createStream: async (opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const widthPx = opts?.widthPx ?? 600;
    let accumulated = "";

    return {
      appendToken: (token: string) => {
        accumulated += token;
        let handle: ReturnType<typeof prepare>;
        try {
          handle = prepare(accumulated, font);
        } catch (err) {
          if (err instanceof RangeError) {
            throw new RangeError(`Pretext rejected font "${font}": ${err.message}`);
          }
          throw err;
        }
        return layout(handle, widthPx, BENCH_LINE_HEIGHT_PX).height;
      },
      teardown: () => {
        accumulated = "";
      },
    };
  },
};

/**
 * Cold-start helper: empty Pretext segment caches before a fresh stream.
 * The stream session calls this before each cold createStream; unit tests can
 * inject a spy via the `clear` argument.
 */
export function clearStreamPretextCache(clear: () => void = clearCache): void {
  clear();
}
