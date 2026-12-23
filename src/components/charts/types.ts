export type ScaleType = "linear" | "log";
export type LineStyle = "solid" | "dashed" | "dotted" | "dashdot";
export type MarkerShape = "circle" | "square" | "triangle" | "diamond";

export type MarkerFill = "solid" | "hollow";

export interface SeriesPoint {
  x: number;
  /** Null breaks the line (gap). Never plot a gap as y = 0. */
  y: number | null;
  /** Optional accessible / tooltip title for this plotted point. */
  title?: string;
  /**
   * Marker fill. Hollow (ring) marks a cell with did-not-converge runs.
   * Defaults to solid when omitted.
   */
  markerFill?: MarkerFill;
}

export interface Series {
  id: string;
  label: string;
  points: SeriesPoint[];
  color: string;
  lineStyle: LineStyle;
  strokeWidth?: number;
  /** Optional marker drawn at each non-null point. */
  marker?: MarkerShape;
}

export interface Annotation {
  x: number;
  y: number;
  label: string;
  color?: string;
  /** Prefer label placement when several annotations crowd a panel. */
  labelSide?: "left" | "right" | "above" | "below";
}

/** Horizontal or vertical guide drawn across the plot (frame budgets, timer floors). */
export interface ReferenceLine {
  /** Value in data units on the chosen axis. */
  value: number;
  label: string;
  axis?: "x" | "y";
  color?: string;
  lineStyle?: LineStyle;
  /**
   * When the value falls outside the domain, still place the label at the
   * near edge of the plot (useful for "16.67 ms off scale" notes).
   */
  labelWhenClipped?: boolean;
}

export interface LineChartProps {
  series: Series[];
  xScale: ScaleType;
  yScale: ScaleType;
  xLabel: string;
  yLabel: string;
  title?: string;
  showYAxisLabels?: boolean;
  xDomain?: [number, number];
  yDomain?: [number, number];
  xTicks?: number[];
  yTicks?: number[];
  width?: number;
  height?: number;
  annotations?: Annotation[];
  referenceLines?: ReferenceLine[];
}

/** One stacked rectangle inside a bar. */
export interface BarSegmentSpec {
  id: string;
  label: string;
  value: number;
  color: string;
  /** Optional accessible / tooltip title; defaults to label + value. */
  title?: string;
}

/** One vertical bar (optionally stacked) in a category group. */
export interface BarSpec {
  id: string;
  label: string;
  segments: BarSegmentSpec[];
}

/** A labeled group of side-by-side bars (e.g. first-render + re-layout). */
export interface BarGroup {
  id: string;
  label: string;
  bars: BarSpec[];
}

export interface GroupedBarChartProps {
  groups: BarGroup[];
  yLabel: string;
  title?: string;
  yDomain?: [number, number];
  yTicks?: number[];
  width?: number;
  height?: number;
  showYAxisLabels?: boolean;
  /** Horizontal guides (frame budgets). Values outside the domain are skipped. */
  referenceLines?: ReferenceLine[];
}
