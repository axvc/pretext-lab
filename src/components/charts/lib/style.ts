import type { LineStyle } from "../types";

/** SVG stroke-dasharray patterns shared by LineChart and figure legends. */
export const DASH_ARRAY_BY_STYLE = {
  dashed: "6 4",
  dotted: "1 5",
  dashdot: "8 3 2 3",
} as const satisfies Record<Exclude<LineStyle, "solid">, string>;

export function dashArrayFor(style: LineStyle): string | undefined {
  if (style === "solid") return undefined;
  return DASH_ARRAY_BY_STYLE[style];
}

export const DEFAULT_SERIES_STROKE_WIDTH = 1.5;
export const MARKER_RADIUS_PX = 3.2;
export const MARKER_HALF_SIZE_PX = 3.5;
export const MARKER_STROKE_WIDTH_PX = 0.75;
export const ANNOTATION_DOT_RADIUS_PX = 3.5;

/** Horizontal fraction of the plot past which annotation labels flip left. */
export const ANNOTATION_FLIP_RIGHT_FRACTION = 0.62;

export const ANNOTATION_LABEL_OFFSET_PX = {
  side: 8,
  above: 12,
  below: 16,
} as const;
