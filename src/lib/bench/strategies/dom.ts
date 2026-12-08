import { BENCH_DOM_TYPOGRAPHY_RESET, BENCH_FONT } from "../font";
import type { Strategy } from "./types";

export const domStrategy: Strategy = {
  name: "dom",
  prepareForText: async (text: string, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const el = document.createElement("div");
    el.textContent = text;
    Object.assign(el.style, {
      font,
      lineHeight: "1.5",
      width: "600px",
      whiteSpace: "normal",
      wordBreak: "normal",
      padding: "0",
      margin: "0",
      border: "0",
      position: "absolute",
      visibility: "hidden",
      left: "-9999px",
      top: "0",
      ...BENCH_DOM_TYPOGRAPHY_RESET,
    });

    return {
      setupMs: 0,
      measurer: {
        measure: (widthPx: number) => {
          el.style.width = `${widthPx}px`;
          // Append to body so the layout engine runs; detached fragments are dishonestly fast.
          document.body.appendChild(el);
          const h = el.offsetHeight;
          document.body.removeChild(el);
          return h;
        },
        teardown: () => {
          el.remove();
        },
      },
    };
  },
};
