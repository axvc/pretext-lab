// Single source for the benchmark font. Pretext 1.0 throws RangeError
// for font strings Canvas ignores, so keep this a valid CSS font shorthand.
export const BENCH_FONT = '16px "Inter"';
export const BENCH_LINE_HEIGHT_PX = 24;

/** Sample used with document.fonts.load / check and the runner width probe. */
export const BENCH_FONT_SAMPLE = "Hamburgelfonsix";

/**
 * Self-hosted Inter Regular (static, weight 400) from the official rsms/inter
 * v4.1 release (`web/Inter-Regular.woff2`). Static instance so DOM
 * `font-optical-sizing` cannot diverge from canvas / Pretext measureText.
 * File lives at `public/fonts/inter/Inter-Regular.woff2` with `OFL.txt`.
 */
export const INTER_FONT_VERSION = "4.1";
export const INTER_FONT_SOURCE = "self-hosted" as const;
export const INTER_FONT_SHA256 =
  "e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085";
export const INTER_FONT_PUBLIC_PATH = "/fonts/inter/Inter-Regular.woff2";
export const INTER_FONT_FAMILY = "Inter";

export type BenchFontProbeWidths = {
  inter: number;
  serif: number;
  sans: number;
  mono: number;
};

/** Structured `host.font` written into run records by the Mac runner. */
export type BenchFontHostFields = {
  requested: string;
  resolved: boolean;
  source: typeof INTER_FONT_SOURCE;
  version: string;
  sha256: string;
  widths: BenchFontProbeWidths;
};

export const FONT_UNRESOLVED = "font-unresolved";

/**
 * Typography resets applied on DOM bench elements so inherited page CSS
 * (`font-feature-settings`, `text-rendering`, etc.) cannot widen DOM relative
 * to canvas / Pretext, which do not honor those properties.
 */
export const BENCH_DOM_TYPOGRAPHY_RESET = {
  fontFeatureSettings: "normal",
  fontVariant: "normal",
  fontKerning: "normal",
  textRendering: "auto",
  letterSpacing: "normal",
  fontOpticalSizing: "none",
} as const;

function fontUnresolved(detail: string): Error {
  return new Error(`${FONT_UNRESOLVED}: ${detail}`);
}

/** Normalize CSS `font-family` tokens for comparison (`"Inter"` / `Inter`). */
export function normalizeFontFamily(family: string): string {
  return family.trim().replace(/^["']|["']$/g, "");
}

/**
 * Shared DOM element setup used by `domStrategy` and width probes.
 * `nowrap` is for intrinsic sample-width checks; the strategy uses normal wrap.
 */
export function createBenchDomElement(
  text: string,
  font: string = BENCH_FONT,
  opts?: { nowrap?: boolean; widthPx?: number },
): HTMLDivElement {
  const el = document.createElement("div");
  el.textContent = text;
  Object.assign(el.style, {
    font,
    lineHeight: "1.5",
    width: opts?.nowrap ? "auto" : `${opts?.widthPx ?? 600}px`,
    whiteSpace: opts?.nowrap ? "nowrap" : "normal",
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
  return el;
}

export function measureCanvasSampleWidth(font: string, sample: string): number {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw fontUnresolved("Canvas 2D context is unavailable");
  ctx.font = font;
  return ctx.measureText(sample).width;
}

/** Intrinsic width of `sample` with the same DOM styles the bench strategy uses. */
export function measureDomSampleWidth(font: string, sample: string): number {
  const el = createBenchDomElement(sample, font, { nowrap: true });
  document.body.appendChild(el);
  const width = el.getBoundingClientRect().width;
  el.remove();
  return width;
}

export function probeCanvasFontWidths(
  font: string = BENCH_FONT,
  sample: string = BENCH_FONT_SAMPLE,
): BenchFontProbeWidths {
  return {
    inter: measureCanvasSampleWidth(font, sample),
    serif: measureCanvasSampleWidth("16px serif", sample),
    sans: measureCanvasSampleWidth("16px sans-serif", sample),
    mono: measureCanvasSampleWidth("16px monospace", sample),
  };
}

/**
 * Load and verify the benchmark font before any timed work.
 * `document.fonts.check` alone is not enough: browsers return true for an
 * unknown family by falling back. A canvas width probe must differ from serif,
 * sans-serif, and monospace. When an Inter FontFace is in the set, it must not
 * be in an error state.
 */
export async function ensureBenchFont(
  font: string = BENCH_FONT,
  sample: string = BENCH_FONT_SAMPLE,
): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) {
    throw fontUnresolved("document.fonts is unavailable");
  }
  try {
    await document.fonts.load(font, sample);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw fontUnresolved(`fonts.load failed for ${font}: ${detail}`);
  }

  const faces = [...document.fonts].filter(
    (face) => normalizeFontFamily(face.family) === INTER_FONT_FAMILY,
  );
  if (faces.length > 0 && faces.every((face) => face.status === "error")) {
    throw fontUnresolved("Inter FontFace status is error");
  }

  const widths = probeCanvasFontWidths(font, sample);
  const distinct =
    widths.inter !== widths.serif &&
    widths.inter !== widths.sans &&
    widths.inter !== widths.mono;
  if (!distinct) {
    throw fontUnresolved(
      `width probe collapsed to a fallback (widths=${JSON.stringify(widths)})`,
    );
  }
}

/** DOM vs canvas sample widths after the font gate (shared by e2e / harness). */
export async function probeDomCanvasParity(
  sample: string = `${BENCH_FONT_SAMPLE} aaaa aaaa`,
  font: string = BENCH_FONT,
): Promise<{ dom: number; canvas: number; serif: number; sans: number; delta: number }> {
  await ensureBenchFont(font, BENCH_FONT_SAMPLE);
  const canvas = measureCanvasSampleWidth(font, sample);
  const dom = measureDomSampleWidth(font, sample);
  const serif = measureCanvasSampleWidth("16px serif", sample);
  const sans = measureCanvasSampleWidth("16px sans-serif", sample);
  return { dom, canvas, serif, sans, delta: Math.abs(dom - canvas) };
}

export function benchFontHostFields(
  resolved: boolean,
  widths: BenchFontProbeWidths,
): BenchFontHostFields {
  return {
    requested: "Inter",
    resolved,
    source: INTER_FONT_SOURCE,
    version: INTER_FONT_VERSION,
    sha256: INTER_FONT_SHA256,
    widths,
  };
}
