/** @vitest-environment happy-dom */
import { clearCache } from "@chenglou/pretext";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BENCH_FONT, BENCH_LINE_HEIGHT_PX } from "../font";
import { wrapWords } from "./canvas";
import {
  appendTokenToWrap,
  createIncrementalWrapState,
  incrementalLineCount,
  packOverflowingWord,
  segmentGraphemes,
  streamCanvasStrategy,
} from "./stream-canvas";
import { streamDomStrategy } from "./stream-dom";
import { clearStreamPretextCache, streamPretextStrategy } from "./stream-pretext";
import { STREAM_STRATEGY_NAMES } from "./stream-types";

/** happy-dom has no real Canvas 2D; stub both DOM canvas and OffscreenCanvas for Pretext. */
function installCanvas2dStub(measureText?: (text: string) => number) {
  const measure = measureText ?? ((text: string) => text.length * 8);
  const makeCtx = () =>
    ({
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: measure(text) }),
    }) as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockRestore?.();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => makeCtx());

  (
    globalThis as {
      OffscreenCanvas: new (w: number, h: number) => { getContext: (id: string) => unknown };
    }
  ).OffscreenCanvas = class {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    constructor(_w: number, _h: number) {}
    getContext(_id: string) {
      return makeCtx();
    }
  };
}

beforeEach(() => {
  installCanvas2dStub();
  clearCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearCache();
});

describe("STREAM_STRATEGY_NAMES", () => {
  it("lists dom, canvas, and pretext in Exp 01 order", () => {
    expect(STREAM_STRATEGY_NAMES).toEqual(["dom", "canvas", "pretext"]);
  });
});

describe("incremental canvas wrap", () => {
  const measure = (s: string) => s.length * 8;
  const spaceW = 4;
  const width = 40;

  it("matches wrapWords after each BPE-like mid-word token when no word overflows", () => {
    const state = createIncrementalWrapState({
      maxWidthPx: width,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    const tokens = ["Hel", "lo", " ", "wo", "rld", "\n", "ab", "cd"];
    let accumulated = "";
    for (const token of tokens) {
      accumulated += token;
      appendTokenToWrap(state, token);
      expect(incrementalLineCount(state)).toBe(wrapWords(accumulated, width, measure, spaceW));
    }
  });

  it("treats newlines and spaces as collapsed word separators", () => {
    const state = createIncrementalWrapState({
      maxWidthPx: 200,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    appendTokenToWrap(state, "a\n\nb");
    expect(incrementalLineCount(state)).toBe(wrapWords("a\n\nb", 200, measure, spaceW));
    expect(incrementalLineCount(state)).toBe(1);
  });

  it("returns 0 lines for empty or whitespace-only streams", () => {
    const state = createIncrementalWrapState({
      maxWidthPx: 200,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    expect(incrementalLineCount(state)).toBe(0);
    appendTokenToWrap(state, "   \n\t");
    expect(incrementalLineCount(state)).toBe(0);
  });

  it("breaks an oversized word across lines by grapheme (overflow-wrap:break-word)", () => {
    // 8px/char, max 50 → 6 chars/line (48px). 10 chars → 2 lines (6+4).
    const state = createIncrementalWrapState({
      maxWidthPx: 50,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    appendTokenToWrap(state, "aaaaaaaaaa");
    expect(incrementalLineCount(state)).toBe(2);
    expect(packOverflowingWord("aaaaaaaaaa", 50, measure)).toEqual({
      innerCompletedLines: 1,
      lastLineWidth: 32,
    });
  });

  it("breaks when mid-word BPE chunks push a word past widthPx", () => {
    const state = createIncrementalWrapState({
      maxWidthPx: 50,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    // 5 chars = 40px fits one line.
    appendTokenToWrap(state, "aaaaa");
    expect(incrementalLineCount(state)).toBe(1);
    // +3 chars = 64px → emergency break to 2 lines (6+2).
    appendTokenToWrap(state, "aaa");
    expect(incrementalLineCount(state)).toBe(2);
    // Grow further → still 2 lines until a third is needed (12 chars → 6+6).
    appendTokenToWrap(state, "aaaa");
    expect(incrementalLineCount(state)).toBe(2);
    appendTokenToWrap(state, "a");
    expect(incrementalLineCount(state)).toBe(3);
  });

  it("soft-wraps before emergency-breaking when prior words share the line", () => {
    const state = createIncrementalWrapState({
      maxWidthPx: 50,
      spaceWidthPx: spaceW,
      measureWord: measure,
    });
    // "hi" = 16px, then a 10-char word that cannot fit with space (16+4+80).
    appendTokenToWrap(state, "hi aaaaaaaaaa");
    // First line: "hi"; then the long word breaks into two lines → 3 total.
    expect(incrementalLineCount(state)).toBe(3);
  });
});

describe("segmentGraphemes", () => {
  it("splits ASCII into single-character graphemes", () => {
    expect(segmentGraphemes("ab")).toEqual(["a", "b"]);
  });
});

describe("streamDomStrategy", () => {
  it("appends via Text.appendData and reads offsetHeight each token", async () => {
    const handle = await streamDomStrategy.createStream({ widthPx: 320 });
    const el = document.body.querySelector("div") as HTMLDivElement;
    expect(el).toBeTruthy();
    expect(el.style.overflowWrap).toBe("break-word");
    const textNode = el.firstChild as Text;
    expect(textNode).toBeInstanceOf(Text);

    const appendData = vi.spyOn(textNode, "appendData");
    const proto = HTMLElement.prototype;
    const heightDesc = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
    let reads = 0;
    Object.defineProperty(proto, "offsetHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 24 * reads;
      },
    });

    try {
      expect(handle.appendToken("Hel")).toBe(24);
      expect(handle.appendToken("lo")).toBe(48);
      expect(appendData.mock.calls.map((c) => c[0])).toEqual(["Hel", "lo"]);
      expect(textNode.data).toBe("Hello");
      expect(reads).toBe(2);
    } finally {
      if (heightDesc) Object.defineProperty(proto, "offsetHeight", heightDesc);
      else delete (proto as { offsetHeight?: unknown }).offsetHeight;
      handle.teardown?.();
    }
    expect(document.body.childElementCount).toBe(0);
  });

  it("teardown removes the mounted container", async () => {
    const handle = await streamDomStrategy.createStream();
    expect(document.body.childElementCount).toBe(1);
    handle.appendToken("x");
    handle.teardown?.();
    expect(document.body.childElementCount).toBe(0);
  });

  it("handles empty, short, and long streams", async () => {
    const handle = await streamDomStrategy.createStream({ widthPx: 200 });
    try {
      expect(typeof handle.appendToken("")).toBe("number");
      expect(typeof handle.appendToken("hi")).toBe("number");
      const long = "word ".repeat(80);
      expect(typeof handle.appendToken(long)).toBe("number");
    } finally {
      handle.teardown?.();
    }
  });
});

describe("streamCanvasStrategy", () => {
  it("returns lineCount * BENCH_LINE_HEIGHT_PX", async () => {
    const handle = await streamCanvasStrategy.createStream({ widthPx: 40 });
    try {
      // "ab cd" at 8px/char + 4px space = 36; width 40 fits one line.
      expect(handle.appendToken("ab")).toBe(BENCH_LINE_HEIGHT_PX);
      expect(handle.appendToken(" ")).toBe(BENCH_LINE_HEIGHT_PX);
      expect(handle.appendToken("cd")).toBe(BENCH_LINE_HEIGHT_PX);
      // Next word overflows → second line.
      expect(handle.appendToken(" ")).toBe(BENCH_LINE_HEIGHT_PX);
      expect(handle.appendToken("ef")).toBe(2 * BENCH_LINE_HEIGHT_PX);
    } finally {
      handle.teardown?.();
    }
  });

  it("agrees with wrapWords on a BPE-like token sequence when words fit", async () => {
    const widthPx = 64;
    const measure = (s: string) => s.length * 8;
    const spaceW = 4;
    installCanvas2dStub(measure);

    const tokens = ["The", " ", "quick", "\n", "br", "own", " ", "fox"];
    const handle = await streamCanvasStrategy.createStream({
      font: BENCH_FONT,
      widthPx,
    });
    try {
      let accumulated = "";
      for (const token of tokens) {
        accumulated += token;
        const height = handle.appendToken(token);
        const expected =
          wrapWords(accumulated, widthPx, measure, spaceW) * BENCH_LINE_HEIGHT_PX;
        expect(height).toBe(expected);
      }
    } finally {
      handle.teardown?.();
    }
  });

  it("emergency-breaks a narrow long word into multiple line heights", async () => {
    const handle = await streamCanvasStrategy.createStream({ widthPx: 50 });
    try {
      // 10 * 8 = 80px > 50 → 2 lines.
      expect(handle.appendToken("aaaaaaaaaa")).toBe(2 * BENCH_LINE_HEIGHT_PX);
    } finally {
      handle.teardown?.();
    }
  });

  it("teardown resets state for a fresh stream", async () => {
    const a = await streamCanvasStrategy.createStream({ widthPx: 40 });
    a.appendToken("hello world again");
    a.teardown?.();
    const b = await streamCanvasStrategy.createStream({ widthPx: 40 });
    try {
      expect(b.appendToken("hi")).toBe(BENCH_LINE_HEIGHT_PX);
    } finally {
      b.teardown?.();
    }
  });
});

describe("streamPretextStrategy", () => {
  it("grows height as tokens accumulate", async () => {
    clearStreamPretextCache();
    const handle = await streamPretextStrategy.createStream({ widthPx: 200 });
    try {
      const h1 = handle.appendToken("Hello ");
      const h2 = handle.appendToken("world ".repeat(20));
      expect(h1).toBeGreaterThan(0);
      expect(h2).toBeGreaterThanOrEqual(h1);
    } finally {
      handle.teardown?.();
    }
  });

  it("clearStreamPretextCache invokes the injected clearer before a stream", () => {
    const clearSpy = vi.fn();
    clearStreamPretextCache(clearSpy);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    clearStreamPretextCache();
  });

  it("teardown clears accumulated text so a new stream starts empty", async () => {
    clearStreamPretextCache();
    const handle = await streamPretextStrategy.createStream({ widthPx: 200 });
    handle.appendToken("already long text that wraps");
    handle.teardown?.();

    clearStreamPretextCache();
    const again = await streamPretextStrategy.createStream({ widthPx: 200 });
    try {
      const height = again.appendToken("x");
      expect(height).toBe(BENCH_LINE_HEIGHT_PX);
    } finally {
      again.teardown?.();
    }
  });
});

describe("stream strategy height parity (happy-dom / stubbed canvas)", () => {
  it("canvas incremental height matches wrapWords for fitting words", async () => {
    const widthPx = 80;
    const measure = (s: string) => s.length * 8;
    const spaceW = 4;
    installCanvas2dStub(measure);

    const tokens = ["alpha", " ", "beta", " ", "gamma", "\n", "delta"];
    const canvas = await streamCanvasStrategy.createStream({ widthPx });
    try {
      let accumulated = "";
      for (const token of tokens) {
        accumulated += token;
        const height = canvas.appendToken(token);
        expect(height).toBe(
          wrapWords(accumulated, widthPx, measure, spaceW) * BENCH_LINE_HEIGHT_PX,
        );
      }
    } finally {
      canvas.teardown?.();
    }
  });

  it("pretext and canvas agree on short wrapped prose under the stub", async () => {
    const widthPx = 120;
    const measure = (s: string) => s.length * 8;
    installCanvas2dStub(measure);
    clearStreamPretextCache();

    const tokens = ["one ", "two ", "three ", "four ", "five ", "six"];
    const canvas = await streamCanvasStrategy.createStream({ widthPx });
    const pretext = await streamPretextStrategy.createStream({ widthPx });
    try {
      let canvasH = 0;
      let pretextH = 0;
      for (const token of tokens) {
        canvasH = canvas.appendToken(token);
        pretextH = pretext.appendToken(token);
      }
      expect(canvasH).toBe(pretextH);
      expect(canvasH % BENCH_LINE_HEIGHT_PX).toBe(0);
    } finally {
      canvas.teardown?.();
      pretext.teardown?.();
    }
  });

  it("pretext and canvas agree per token on a narrow overflowing word under the stub", async () => {
    const widthPx = 50;
    const measure = (s: string) => s.length * 8;
    installCanvas2dStub(measure);
    clearStreamPretextCache();

    const tokens = ["aaaa", "aaaa", "aa"];
    const canvas = await streamCanvasStrategy.createStream({ widthPx });
    const pretext = await streamPretextStrategy.createStream({ widthPx });
    try {
      for (const token of tokens) {
        const canvasH = canvas.appendToken(token);
        const pretextH = pretext.appendToken(token);
        expect(canvasH).toBe(pretextH);
      }
    } finally {
      canvas.teardown?.();
      pretext.teardown?.();
    }
  });
});
