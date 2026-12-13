/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyBulkCacheState } from "../bulk-session";
import { bulkCanvasStrategy } from "./bulk-canvas";
import { bulkDomBatchedStrategy, bulkDomThrashedStrategy } from "./bulk-dom";
import { bulkPretextStrategy } from "./bulk-pretext";
import { domStrategy } from "./dom";

const TEXTS = ["hello world from bulk", "second paragraph for layout"];

/** happy-dom has no real Canvas 2D; stub both DOM canvas and OffscreenCanvas for Pretext. */
function installCanvas2dStub(measureText?: (text: string) => number) {
  const measure = measureText ?? ((text: string) => text.length * 8);
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: measure(text) }),
    }) as unknown as CanvasRenderingContext2D;

  // Replace any prior spy so per-test measureText counters work.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockRestore?.();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => makeCtx());

  (globalThis as { OffscreenCanvas: new (w: number, h: number) => { getContext: (id: string) => unknown } }).OffscreenCanvas =
    class {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      constructor(_w: number, _h: number) {}
      getContext(_id: string) {
        return makeCtx();
      }
    };
}

beforeEach(() => {
  installCanvas2dStub();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("bulkDomBatchedStrategy", () => {
  it("first-render attaches once, reads all heights, then detaches", async () => {
    const prepared = await bulkDomBatchedStrategy.prepareForTexts(TEXTS, {
      scenario: "first-render",
    });
    let appends = 0;
    let removes = 0;
    const originalAppend = document.body.appendChild.bind(document.body);
    const originalRemove = document.body.removeChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      appends += 1;
      return originalAppend(node);
    }) as typeof document.body.appendChild;
    document.body.removeChild = ((node: Node) => {
      removes += 1;
      return originalRemove(node);
    }) as typeof document.body.removeChild;

    try {
      const heights = prepared.measureAll(600);
      expect(heights).toHaveLength(TEXTS.length);
      expect(appends).toBe(1);
      expect(removes).toBe(1);
      expect(document.body.contains(document.body.querySelector("div"))).toBe(false);
    } finally {
      document.body.appendChild = originalAppend;
      document.body.removeChild = originalRemove;
      prepared.teardown?.();
    }
  });

  it("re-layout does not re-attach and changes width once per sample", async () => {
    const prepared = await bulkDomBatchedStrategy.prepareForTexts(TEXTS, {
      scenario: "re-layout",
    });
    let appends = 0;
    let container: HTMLElement | null = null;
    const originalAppend = document.body.appendChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      if (node instanceof HTMLElement) container = node;
      appends += 1;
      return originalAppend(node);
    }) as typeof document.body.appendChild;

    try {
      prepared.measureAll(600);
      expect(appends).toBe(1);
      expect(container).not.toBeNull();
      expect(container!.style.width).toBe("600px");

      appends = 0;
      const heights = prepared.measureAll(480);
      expect(heights).toHaveLength(TEXTS.length);
      expect(appends).toBe(0);
      expect(container!.style.width).toBe("480px");
      expect(container!.parentNode).toBe(document.body);

      // afterSample restore: still attached, width back to 600.
      prepared.measureAll(600);
      expect(appends).toBe(0);
      expect(container!.style.width).toBe("600px");
      expect(container!.parentNode).toBe(document.body);
    } finally {
      document.body.appendChild = originalAppend;
      prepared.teardown?.();
      expect(document.body.childElementCount).toBe(0);
    }
  });

  it("sets child widths once in prepare, not on every sample", async () => {
    const prepared = await bulkDomBatchedStrategy.prepareForTexts(TEXTS, {
      scenario: "re-layout",
    });
    prepared.measureAll(600);
    const container = document.body.firstElementChild as HTMLElement;
    expect(container).toBeTruthy();
    const children = [...container.children] as HTMLElement[];
    for (const child of children) {
      expect(child.style.width).toBe("100%");
    }

    const widthsBefore = children.map((c) => c.style.width);
    prepared.measureAll(480);
    prepared.measureAll(320);
    expect(children.map((c) => c.style.width)).toEqual(widthsBefore);
    prepared.teardown?.();
  });

  it("matches Exp 01 DOM height for a single paragraph", async () => {
    const text = "alpha beta gamma delta epsilon";
    const bulk = await bulkDomBatchedStrategy.prepareForTexts([text], {
      scenario: "first-render",
    });
    const single = await domStrategy.prepareForText(text);
    try {
      expect(bulk.measureAll(320)[0]).toBe(single.measurer.measure(320));
      expect(bulk.measureAll(200)[0]).toBe(single.measurer.measure(200));
    } finally {
      bulk.teardown?.();
      single.measurer.teardown?.();
    }
  });

  it("teardown removes DOM nodes", async () => {
    const prepared = await bulkDomBatchedStrategy.prepareForTexts(TEXTS, {
      scenario: "re-layout",
    });
    prepared.measureAll(600);
    expect(document.body.childElementCount).toBeGreaterThan(0);
    prepared.teardown?.();
    expect(document.body.childElementCount).toBe(0);
  });
});

describe("bulkDomThrashedStrategy", () => {
  it("first-render attaches and detaches once per paragraph", async () => {
    const prepared = await bulkDomThrashedStrategy.prepareForTexts(TEXTS, {
      scenario: "first-render",
    });
    let appends = 0;
    let removes = 0;
    const originalAppend = document.body.appendChild.bind(document.body);
    const originalRemove = document.body.removeChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      appends += 1;
      return originalAppend(node);
    }) as typeof document.body.appendChild;
    document.body.removeChild = ((node: Node) => {
      removes += 1;
      return originalRemove(node);
    }) as typeof document.body.removeChild;

    try {
      prepared.measureAll(480);
      expect(appends).toBe(TEXTS.length);
      expect(removes).toBe(TEXTS.length);
    } finally {
      document.body.appendChild = originalAppend;
      document.body.removeChild = originalRemove;
      prepared.teardown?.();
    }
  });

  it("re-layout writes then reads per paragraph while attached", async () => {
    const prepared = await bulkDomThrashedStrategy.prepareForTexts(TEXTS, {
      scenario: "re-layout",
    });
    const order: string[] = [];
    const proto = HTMLElement.prototype;
    const heightDesc = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
    Object.defineProperty(proto, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        order.push(`read@${this.style.width}`);
        return 24;
      },
    });

    let appends = 0;
    const originalAppend = document.body.appendChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      appends += 1;
      if (node instanceof HTMLElement) order.push("append");
      return originalAppend(node);
    }) as typeof document.body.appendChild;

    try {
      prepared.measureAll(600);
      expect(appends).toBe(TEXTS.length);
      order.length = 0;
      appends = 0;

      const heights = prepared.measureAll(480);
      expect(heights).toEqual([24, 24]);
      expect(appends).toBe(0);
      expect(order).toEqual(["read@480px", "read@480px"]);
      for (const el of [...document.body.children]) {
        expect(document.body.contains(el)).toBe(true);
      }
    } finally {
      document.body.appendChild = originalAppend;
      if (heightDesc) Object.defineProperty(proto, "offsetHeight", heightDesc);
      else delete (proto as { offsetHeight?: unknown }).offsetHeight;
      prepared.teardown?.();
      expect(document.body.childElementCount).toBe(0);
    }
  });

  it("agrees with batched heights for the same texts and width", async () => {
    const batched = await bulkDomBatchedStrategy.prepareForTexts(TEXTS, {
      scenario: "first-render",
    });
    const thrashed = await bulkDomThrashedStrategy.prepareForTexts(TEXTS, {
      scenario: "first-render",
    });
    try {
      expect(batched.measureAll(600)).toEqual(thrashed.measureAll(600));
      expect(batched.measureAll(480)).toEqual(thrashed.measureAll(480));
    } finally {
      batched.teardown?.();
      thrashed.teardown?.();
    }
  });
});

describe("bulkCanvasStrategy", () => {
  it("shares one word-width cache across paragraphs", async () => {
    const calls: string[] = [];
    installCanvas2dStub((text) => {
      calls.push(text);
      return text.length * 8;
    });

    const texts = [
      "alpha beta gamma",
      "alpha beta delta",
      "gamma alpha",
    ];
    const prepared = await bulkCanvasStrategy.prepareForTexts(texts);
    // Space is measured once; each distinct word once.
    const wordCalls = calls.filter((c) => c !== " ");
    expect(wordCalls.sort()).toEqual(["alpha", "beta", "delta", "gamma"].sort());
    expect(wordCalls).toHaveLength(4);

    const heights = prepared.measureAll(200);
    expect(heights).toHaveLength(3);
    // measureAll must not measure words again when cache hits.
    const after = calls.filter((c) => c !== " ").length;
    expect(after).toBe(4);
    prepared.teardown?.();
  });

  it("identical paragraphs measure each distinct word once", async () => {
    const calls: string[] = [];
    installCanvas2dStub((text) => {
      calls.push(text);
      return text.length * 8;
    });
    const para = "repeat me please";
    const prepared = await bulkCanvasStrategy.prepareForTexts([para, para, para]);
    const wordCalls = calls.filter((c) => c !== " ");
    expect(wordCalls.sort()).toEqual(["me", "please", "repeat"].sort());
    prepared.teardown?.();
  });

  it("starts each prepareForTexts with an empty cache", async () => {
    const calls: string[] = [];
    installCanvas2dStub((text) => {
      calls.push(text);
      return text.length * 8;
    });
    const a = await bulkCanvasStrategy.prepareForTexts(["shared word"]);
    a.teardown?.();
    const before = calls.filter((c) => c === "shared" || c === "word").length;
    const b = await bulkCanvasStrategy.prepareForTexts(["shared word"]);
    const after = calls.filter((c) => c === "shared" || c === "word").length;
    expect(after).toBe(before + 2);
    b.teardown?.();
  });

  it("reuses opts.wordWidths in warm mode without re-measuring or clearing on teardown", async () => {
    const calls: string[] = [];
    installCanvas2dStub((text) => {
      calls.push(text);
      return text.length * 8;
    });
    const shared = new Map<string, number>();
    const warm = await bulkCanvasStrategy.prepareForTexts(["shared word"], {
      wordWidths: shared,
    });
    expect(shared.has("shared")).toBe(true);
    expect(calls.filter((c) => c === "shared" || c === "word")).toHaveLength(2);
    warm.teardown?.();
    expect(shared.has("shared")).toBe(true);

    const before = calls.filter((c) => c === "shared" || c === "word").length;
    const again = await bulkCanvasStrategy.prepareForTexts(["shared word"], {
      wordWidths: shared,
    });
    expect(calls.filter((c) => c === "shared" || c === "word")).toHaveLength(before);
    again.teardown?.();
    expect(shared.size).toBe(2);
  });
});

describe("bulkPretextStrategy", () => {
  it("reuses handles across measureAll widths without recreating prep work", async () => {
    // ESM packages cannot be spied; assert reuse by stable heights across
    // widths and that a second prepareForTexts is a separate cell.
    const prepared = await bulkPretextStrategy.prepareForTexts(TEXTS);
    const at600 = prepared.measureAll(600);
    const at480 = prepared.measureAll(480);
    const at600again = prepared.measureAll(600);
    expect(at600).toEqual(at600again);
    expect(at480.every((h, i) => h >= (at600[i] ?? 0))).toBe(true);
    prepared.teardown?.();

    const again = await bulkPretextStrategy.prepareForTexts(TEXTS);
    expect(again.measureAll(600)).toEqual(at600);
    again.teardown?.();
  });
});

describe("applyBulkCacheState", () => {
  it("calls clearCache only in cold mode for pretext", () => {
    const clearSpy = vi.fn();
    applyBulkCacheState("pretext", "cold", { clearCache: clearSpy });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    applyBulkCacheState("pretext", "warm", { clearCache: clearSpy });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    applyBulkCacheState("canvas", "cold", { clearCache: clearSpy });
    applyBulkCacheState("dom-batched", "cold", { clearCache: clearSpy });
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });
});
