/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prepareMock = vi.fn();
const layoutMock = vi.fn();

vi.mock("@chenglou/pretext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chenglou/pretext")>();
  return {
    ...actual,
    prepare: (text: string, font: string) => {
      prepareMock(text, font);
      return actual.prepare(text, font);
    },
    layout: (
      handle: ReturnType<typeof actual.prepare>,
      width: number,
      lineHeight: number,
    ) => {
      layoutMock(handle, width, lineHeight);
      return actual.layout(handle, width, lineHeight);
    },
  };
});

import { bulkPretextStrategy } from "./bulk-pretext";

function installCanvas2dStub() {
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }) as unknown as CanvasRenderingContext2D;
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
  prepareMock.mockClear();
  layoutMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bulkPretextStrategy handle reuse", () => {
  it("does not call prepare during measureAll", async () => {
    const texts = ["one two", "three four"];
    const prepared = await bulkPretextStrategy.prepareForTexts(texts);
    expect(prepareMock).toHaveBeenCalledTimes(texts.length);

    prepared.measureAll(600);
    prepared.measureAll(480);
    expect(prepareMock).toHaveBeenCalledTimes(texts.length);
    expect(layoutMock).toHaveBeenCalledTimes(texts.length * 2);
    prepared.teardown?.();
  });
});
