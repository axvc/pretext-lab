import { BENCH_FONT, createBenchDomElement } from "../font";
import type { Strategy } from "./types";

export const domStrategy: Strategy = {
  name: "dom",
  prepareForText: async (text: string, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const el = createBenchDomElement(text, font);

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
