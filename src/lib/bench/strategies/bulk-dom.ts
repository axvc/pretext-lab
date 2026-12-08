import { BENCH_FONT, createBenchDomElement } from "../font";
import type { BulkStrategy } from "./bulk-types";

/**
 * PLACEHOLDER for AXV-523 (DOM bulk strategy).
 * Batched: one container holds all N nodes; one width write; read all heights.
 */
export const bulkDomBatchedStrategy: BulkStrategy = {
  name: "dom-batched",
  prepareForTexts: async (texts, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const t0 = performance.now();

    const container = document.createElement("div");
    Object.assign(container.style, {
      position: "absolute",
      visibility: "hidden",
      left: "-9999px",
      top: "0",
      margin: "0",
      padding: "0",
      border: "0",
    });

    const nodes: HTMLDivElement[] = [];
    for (const text of texts) {
      const el = createBenchDomElement(text, font);
      el.style.position = "static";
      el.style.left = "auto";
      el.style.visibility = "visible";
      container.appendChild(el);
      nodes.push(el);
    }

    const prepareMs = performance.now() - t0;

    return {
      prepareMs,
      measureAll: (widthPx: number) => {
        container.style.width = `${widthPx}px`;
        for (const el of nodes) {
          el.style.width = "100%";
        }
        document.body.appendChild(container);
        const heights = nodes.map((el) => el.offsetHeight);
        document.body.removeChild(container);
        return heights;
      },
      teardown: () => {
        container.remove();
      },
    };
  },
};

/**
 * PLACEHOLDER for AXV-523 (DOM bulk strategy).
 * Thrashed: each paragraph is attached alone, measured, and removed (layout thrash).
 */
export const bulkDomThrashedStrategy: BulkStrategy = {
  name: "dom-thrashed",
  prepareForTexts: async (texts, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const t0 = performance.now();
    const nodes = texts.map((text) => createBenchDomElement(text, font));
    const prepareMs = performance.now() - t0;

    return {
      prepareMs,
      measureAll: (widthPx: number) => {
        const heights = new Array<number>(nodes.length);
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i]!;
          el.style.width = `${widthPx}px`;
          document.body.appendChild(el);
          heights[i] = el.offsetHeight;
          document.body.removeChild(el);
        }
        return heights;
      },
      teardown: () => {
        for (const el of nodes) el.remove();
      },
    };
  },
};
