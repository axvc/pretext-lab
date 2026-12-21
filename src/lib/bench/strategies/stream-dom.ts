import { BENCH_FONT, createBenchDomElement } from "../font";
import type { StreamStrategy } from "./stream-types";

/**
 * DOM streaming strategy for Experiment 04 (AXV-800).
 *
 * Fixed bubble width, self-hosted Inter via `font.ts`. Each token is appended
 * to a live Text node with `appendData` (no innerHTML rebuild). Reading
 * `offsetHeight` after every append forces a synchronous reflow, which is the
 * cost model under test.
 */
export const streamDomStrategy: StreamStrategy = {
  name: "dom",
  createStream: async (opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const widthPx = opts?.widthPx ?? 600;

    const el = createBenchDomElement("", font, { widthPx });
    // Match Pretext 1.0 paint guidance / default prepare(): overflow-wrap
    // break-word so an overlong word breaks between graphemes instead of
    // overflowing on one line (CSS default is normal).
    el.style.overflowWrap = "break-word";
    // Replace the empty textContent node with an explicit Text node so every
    // token uses appendData rather than rebuilding the DOM subtree.
    while (el.firstChild) el.removeChild(el.firstChild);
    const textNode = document.createTextNode("");
    el.appendChild(textNode);
    document.body.appendChild(el);

    return {
      appendToken: (token: string) => {
        textNode.appendData(token);
        return el.offsetHeight;
      },
      teardown: () => {
        if (el.parentNode) el.parentNode.removeChild(el);
        textNode.data = "";
        while (el.firstChild) el.removeChild(el.firstChild);
      },
    };
  },
};
