import { BENCH_FONT, createBenchDomElement } from "../font";
import type { BulkPrepareOpts, BulkScenario, BulkStrategy } from "./bulk-types";

function resolveScenario(opts?: BulkPrepareOpts): BulkScenario {
  return opts?.scenario ?? "first-render";
}

/**
 * DOM bulk: batched path (AXV-523).
 *
 * One container holds all N paragraph nodes. Child widths are set once in
 * prepare (`100%`). Each sample writes the container width once, then reads
 * every `offsetHeight` so the browser does one layout pass.
 *
 * first-render: each sample appends the container, reads, and removes it.
 * re-layout: the untimed establish attaches at 600px and leaves it attached;
 * timed samples only change width (600→480) and read; afterSample restores
 * 480→600 while still attached. Teardown detaches and drops references.
 */
export const bulkDomBatchedStrategy: BulkStrategy = {
  name: "dom-batched",
  prepareForTexts: async (texts, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const scenario = resolveScenario(opts);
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
      // Set once in prepare; samples only write the container width.
      el.style.width = "100%";
      container.appendChild(el);
      nodes.push(el);
    }

    const prepareMs = performance.now() - t0;
    let attached = false;

    const readHeights = (): number[] => nodes.map((el) => el.offsetHeight);

    const attach = (widthPx: number) => {
      container.style.width = `${widthPx}px`;
      if (!attached) {
        document.body.appendChild(container);
        attached = true;
      }
    };

    const detach = () => {
      if (attached && container.parentNode) {
        container.parentNode.removeChild(container);
      }
      attached = false;
    };

    return {
      prepareMs,
      measureAll: (widthPx: number) => {
        if (scenario === "first-render") {
          attach(widthPx);
          const heights = readHeights();
          detach();
          return heights;
        }
        // re-layout: attach once (establish), then width write + read only.
        attach(widthPx);
        return readHeights();
      },
      teardown: () => {
        detach();
        while (container.firstChild) container.removeChild(container.firstChild);
        nodes.length = 0;
      },
    };
  },
};

/**
 * DOM bulk: thrashed path (AXV-523).
 *
 * N forced synchronous layouts: each paragraph gets its own style write then
 * `offsetHeight` read.
 *
 * first-render: per paragraph, set width, append, read, remove.
 * re-layout: establish attaches all N and leaves them attached; each timed
 * sample writes that paragraph's width then reads its height; afterSample
 * restores widths the same way. Teardown removes everything.
 */
export const bulkDomThrashedStrategy: BulkStrategy = {
  name: "dom-thrashed",
  prepareForTexts: async (texts, opts) => {
    const font = opts?.font ?? BENCH_FONT;
    const scenario = resolveScenario(opts);
    const t0 = performance.now();
    const nodes = texts.map((text) => createBenchDomElement(text, font));
    const prepareMs = performance.now() - t0;
    let attached = false;

    const attachAll = () => {
      if (attached) return;
      for (const el of nodes) {
        document.body.appendChild(el);
      }
      attached = true;
    };

    const detachAll = () => {
      for (const el of nodes) {
        if (el.parentNode) el.parentNode.removeChild(el);
      }
      attached = false;
    };

    return {
      prepareMs,
      measureAll: (widthPx: number) => {
        const heights = new Array<number>(nodes.length);
        if (scenario === "first-render") {
          for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i]!;
            el.style.width = `${widthPx}px`;
            document.body.appendChild(el);
            heights[i] = el.offsetHeight;
            document.body.removeChild(el);
          }
          return heights;
        }
        // re-layout: leave attached after establish; write then read per paragraph.
        attachAll();
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i]!;
          el.style.width = `${widthPx}px`;
          heights[i] = el.offsetHeight;
        }
        return heights;
      },
      teardown: () => {
        detachAll();
        nodes.length = 0;
      },
    };
  },
};
