/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bulkCanvasStrategy } from "./bulk-canvas";
import { bulkDomBatchedStrategy, bulkDomThrashedStrategy } from "./bulk-dom";
import { bulkPretextStrategy } from "./bulk-pretext";

const TEXTS = ["hello world from bulk", "second paragraph for layout"];

/** happy-dom has no real Canvas 2D; stub both DOM canvas and OffscreenCanvas for Pretext. */
function installCanvas2dStub() {
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }) as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => makeCtx());

  // happy-dom may define OffscreenCanvas with a null 2d context; Pretext prefers it first.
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
});

describe("bulkDomBatchedStrategy", () => {
  it("writes one container width then reads all child heights", async () => {
    const prepared = await bulkDomBatchedStrategy.prepareForTexts(TEXTS);
    expect(prepared.prepareMs).toBeGreaterThanOrEqual(0);

    let observed: HTMLElement | null = null;
    const originalAppend = document.body.appendChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      if (node instanceof HTMLElement) observed = node;
      return originalAppend(node);
    }) as typeof document.body.appendChild;

    try {
      const heights = prepared.measureAll(600);
      expect(heights).toHaveLength(TEXTS.length);
      expect(observed).not.toBeNull();
      expect(observed!.style.width).toBe("600px");
      expect(observed!.children.length).toBe(TEXTS.length);
      for (const child of [...observed!.children]) {
        expect((child as HTMLElement).style.width).toBe("100%");
      }
      expect(heights.every((h) => Number.isFinite(h) && h >= 0)).toBe(true);
    } finally {
      document.body.appendChild = originalAppend;
      prepared.teardown?.();
    }
  });
});

describe("bulkDomThrashedStrategy", () => {
  it("sets each node width before reading height (write then read per paragraph)", async () => {
    const prepared = await bulkDomThrashedStrategy.prepareForTexts(["only one"]);
    const order: string[] = [];

    const proto = HTMLElement.prototype;
    const heightDesc = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
    Object.defineProperty(proto, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        order.push(`read-height@${this.style.width}`);
        return 24;
      },
    });

    const originalAppend = document.body.appendChild.bind(document.body);
    const originalRemove = document.body.removeChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      if (node instanceof HTMLElement) {
        order.push(`append@${node.style.width}`);
      }
      return originalAppend(node);
    }) as typeof document.body.appendChild;
    document.body.removeChild = ((node: Node) => {
      order.push("remove");
      return originalRemove(node);
    }) as typeof document.body.removeChild;

    try {
      const heights = prepared.measureAll(320);
      expect(heights).toEqual([24]);
      // Strategy assigns width, appends, reads offsetHeight, removes.
      expect(order).toEqual(["append@320px", "read-height@320px", "remove"]);
    } finally {
      document.body.appendChild = originalAppend;
      document.body.removeChild = originalRemove;
      if (heightDesc) Object.defineProperty(proto, "offsetHeight", heightDesc);
      else delete (proto as { offsetHeight?: unknown }).offsetHeight;
      prepared.teardown?.();
    }
  });

  it("attaches and detaches once per paragraph", async () => {
    const prepared = await bulkDomThrashedStrategy.prepareForTexts(TEXTS);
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
});

describe("bulkCanvasStrategy", () => {
  it("returns one height per paragraph", async () => {
    const prepared = await bulkCanvasStrategy.prepareForTexts(TEXTS);
    expect(prepared.prepareMs).toBeGreaterThanOrEqual(0);
    const heights = prepared.measureAll(200);
    expect(heights).toHaveLength(TEXTS.length);
    expect(heights.every((h) => Number.isFinite(h) && h > 0)).toBe(true);
    const wide = prepared.measureAll(2000);
    expect(wide[0]!).toBeLessThanOrEqual(heights[0]!);
  });
});

describe("bulkPretextStrategy", () => {
  it("prepares handles and lays out at a width", async () => {
    const prepared = await bulkPretextStrategy.prepareForTexts(TEXTS);
    expect(prepared.prepareMs).toBeGreaterThanOrEqual(0);
    const heights = prepared.measureAll(600);
    expect(heights).toHaveLength(TEXTS.length);
    expect(heights.every((h) => Number.isFinite(h) && h > 0)).toBe(true);
  });

});
