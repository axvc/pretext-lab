export type ScaleType = "linear" | "log";
export type LineStyle = "solid" | "dashed" | "dotted" | "dashdot";
export type MarkerShape = "circle" | "square" | "triangle" | "diamond";

export interface SeriesPoint {
  x: number;
  /** Null breaks the line (gap). Never plot a gap as y = 0. */
  y: number | null;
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
}
