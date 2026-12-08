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

/**
 * Load and verify the benchmark font before any timed work.
 * Throws with `font-unresolved` when the face is missing or still on a fallback.
 */
export async function ensureBenchFont(
  font: string = BENCH_FONT,
  sample: string = BENCH_FONT_SAMPLE,
): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) {
    throw new Error(`${FONT_UNRESOLVED}: document.fonts is unavailable`);
  }
  await document.fonts.load(font, sample);
  if (!document.fonts.check(font, sample)) {
    throw new Error(`${FONT_UNRESOLVED}: document.fonts.check failed for ${font}`);
  }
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
