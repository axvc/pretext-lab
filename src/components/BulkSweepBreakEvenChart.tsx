import { useMemo, useState } from "react";
import type { Exp02Browser } from "@/lib/figures/exp02-measured";
import {
  EXP02_SWEEP_CHECKPOINTS,
  formatProjectedK,
  formatSweepBreakEvenK,
  type Exp02SweepCacheState,
  type Exp02SweepN,
  type SweepCellSeries,
  type SweepProjectionKey,
} from "@/lib/figures/exp02-sweep-measured";
import type { SweepBreakEven } from "@/lib/figures/sweep-breakeven";

export type BulkSweepBreakEvenChartProps = {
  series: SweepCellSeries[];
  /** Exp 02 two-point projections keyed by cache:N:browser. */
  projections: Partial<Record<SweepProjectionKey, number | null>>;
};

const BROWSERS: Exp02Browser[] = ["Chrome", "Firefox", "Safari"];
const BROWSER_COLOR: Record<Exp02Browser, string> = {
  Chrome: "var(--color-fg)",
  Firefox: "var(--color-muted)",
  Safari: "var(--color-accent)",
};

const WIDTH = 720;
const HEIGHT = 420;
const PAD = { top: 28, right: 56, bottom: 56, left: 72 } as const;

function breakEvenK(result: SweepBreakEven): number | null {
  if (result.kind === "pretext-ahead-at-zero") return 0;
  if (result.kind === "crossing") return result.k;
  return null;
}

function formatMs(ms: number): string {
  if (ms >= 100) return ms.toFixed(0);
  if (ms >= 10) return ms.toFixed(1);
  return ms.toFixed(2);
}

export default function BulkSweepBreakEvenChart({
  series,
  projections,
}: BulkSweepBreakEvenChartProps) {
  const [cacheState, setCacheState] = useState<Exp02SweepCacheState>("warm");
  const [n, setN] = useState<Exp02SweepN>(1000);

  const visible = useMemo(
    () => series.filter((s) => s.cacheState === cacheState && s.n === n),
    [series, cacheState, n],
  );

  const plot = useMemo(() => {
    const ys = visible.flatMap((s) => [
      ...s.pretext.map((p) => p.value).filter((v): v is number => v !== null && v > 0),
      ...s.canvas.map((p) => p.value).filter((v): v is number => v !== null && v > 0),
    ]);
    const yMax = ys.length > 0 ? Math.max(...ys) * 1.08 : 1;
    const xMax = 60;
    const plotW = WIDTH - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const x = (k: number) => PAD.left + (k / xMax) * plotW;
    const y = (ms: number) => PAD.top + plotH - (ms / yMax) * plotH;
    const yTicks = niceTicks(0, yMax, 5);
    return { x, y, yMax, plotW, plotH, yTicks };
  }, [visible]);

  const tableRows = useMemo(() => {
    const order: Array<{ cacheState: Exp02SweepCacheState; n: Exp02SweepN }> = [
      { cacheState: "warm", n: 1000 },
      { cacheState: "warm", n: 5000 },
      { cacheState: "cold", n: 1000 },
      { cacheState: "cold", n: 5000 },
    ];
    const rows: Array<{
      cacheState: Exp02SweepCacheState;
      n: Exp02SweepN;
      browser: Exp02Browser;
      measured: string;
      projected: string;
    }> = [];
    for (const slot of order) {
      for (const browser of BROWSERS) {
        const cell = series.find(
          (s) =>
            s.cacheState === slot.cacheState &&
            s.n === slot.n &&
            s.browser === browser,
        );
        const key: SweepProjectionKey = `${slot.cacheState}:${slot.n}:${browser}`;
        const projected =
          key in projections ? formatProjectedK(projections[key] ?? null) : "n/a";
        rows.push({
          cacheState: slot.cacheState,
          n: slot.n,
          browser,
          measured: cell ? formatSweepBreakEvenK(cell.breakEven) : "n/a",
          projected,
        });
      }
    }
    return rows;
  }, [series, projections]);

  return (
    <div className="sweep-chart">
      <div className="sweep-chart__controls" role="group" aria-label="Sweep filters">
        <div className="sweep-chart__control">
          <span className="sweep-chart__control-label">Cache</span>
          <div className="sweep-chart__segment">
            {(["warm", "cold"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={
                  cacheState === value
                    ? "sweep-chart__seg-btn sweep-chart__seg-btn--active"
                    : "sweep-chart__seg-btn"
                }
                aria-pressed={cacheState === value}
                onClick={() => setCacheState(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        <div className="sweep-chart__control">
          <span className="sweep-chart__control-label">N</span>
          <div className="sweep-chart__segment">
            {([1000, 5000] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={
                  n === value
                    ? "sweep-chart__seg-btn sweep-chart__seg-btn--active"
                    : "sweep-chart__seg-btn"
                }
                aria-pressed={n === value}
                onClick={() => setN(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="sweep-chart__legend" aria-label="Series legend">
        {BROWSERS.map((browser) => (
          <span key={browser} className="sweep-chart__legend-item">
            <span
              className="sweep-chart__swatch"
              style={{ background: BROWSER_COLOR[browser] }}
            />
            {browser}
            <span className="sweep-chart__legend-sub">solid Pretext, dashed Canvas</span>
          </span>
        ))}
      </div>

      <svg
        className="sweep-chart__svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Cumulative prepare plus layout p50 versus re-layout count K, ${cacheState} cache, N=${n}`}
      >
        <text
          x={PAD.left + plot.plotW / 2}
          y={16}
          textAnchor="middle"
          className="sweep-chart__title"
        >
          {`${cacheState} cache, N=${n}`}
        </text>

        {plot.yTicks.map((tick) => (
          <g key={`y-${tick}`}>
            <line
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={plot.y(tick)}
              y2={plot.y(tick)}
              className="sweep-chart__grid"
            />
            <text
              x={PAD.left - 8}
              y={plot.y(tick)}
              textAnchor="end"
              dominantBaseline="central"
              className="sweep-chart__tick"
            >
              {formatMs(tick)}
            </text>
          </g>
        ))}

        {EXP02_SWEEP_CHECKPOINTS.map((k) => (
          <g key={`x-${k}`}>
            <line
              x1={plot.x(k)}
              x2={plot.x(k)}
              y1={PAD.top}
              y2={HEIGHT - PAD.bottom}
              className="sweep-chart__grid"
            />
            <text
              x={plot.x(k)}
              y={HEIGHT - PAD.bottom + 18}
              textAnchor="middle"
              className="sweep-chart__tick"
            >
              {k}
            </text>
          </g>
        ))}

        <line
          x1={PAD.left}
          x2={WIDTH - PAD.right}
          y1={HEIGHT - PAD.bottom}
          y2={HEIGHT - PAD.bottom}
          className="sweep-chart__axis"
        />
        <line
          x1={PAD.left}
          x2={PAD.left}
          y1={PAD.top}
          y2={HEIGHT - PAD.bottom}
          className="sweep-chart__axis"
        />

        <text
          x={PAD.left + plot.plotW / 2}
          y={HEIGHT - 12}
          textAnchor="middle"
          className="sweep-chart__axis-label"
        >
          K (re-layouts after prepare)
        </text>
        <text
          transform={`translate(18 ${PAD.top + plot.plotH / 2}) rotate(-90)`}
          textAnchor="middle"
          className="sweep-chart__axis-label"
        >
          cumulative p50 (ms)
        </text>

        {visible.map((cell) => {
          const color = BROWSER_COLOR[cell.browser];
          const pretextPath = pathFor(cell.pretext, plot.x, plot.y);
          const canvasPath = pathFor(cell.canvas, plot.x, plot.y);
          const kStar = breakEvenK(cell.breakEven);
          const crossY =
            kStar === null
              ? null
              : interpolateY(cell.pretext, kStar) ?? interpolateY(cell.canvas, kStar);
          return (
            <g key={`${cell.browser}-${cell.cacheState}-${cell.n}`}>
              {canvasPath && (
                <path
                  d={canvasPath}
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  opacity={0.85}
                >
                  <title>{`${cell.browser} Canvas`}</title>
                </path>
              )}
              {pretextPath && (
                <path
                  d={pretextPath}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.25}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <title>{`${cell.browser} Pretext`}</title>
                </path>
              )}
              {kStar !== null && crossY !== null && (
                <g>
                  <line
                    x1={plot.x(kStar)}
                    x2={plot.x(kStar)}
                    y1={PAD.top}
                    y2={HEIGHT - PAD.bottom}
                    stroke={color}
                    strokeWidth={1}
                    strokeDasharray="2 3"
                    opacity={0.7}
                  />
                  <circle
                    cx={plot.x(kStar)}
                    cy={plot.y(crossY)}
                    r={4}
                    fill={color}
                  >
                    <title>{`${cell.browser} break-even K=${formatSweepBreakEvenK(cell.breakEven)}`}</title>
                  </circle>
                  <text
                    x={plot.x(kStar) + 6}
                    y={plot.y(crossY) - 8}
                    className="sweep-chart__callout"
                    fill={color}
                  >
                    {`${cell.browser[0]} K=${formatSweepBreakEvenK(cell.breakEven)}`}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>

      <div className="sweep-chart__table-wrap">
        <table className="sweep-chart__table">
          <caption className="sweep-chart__caption">
            Measured break-even K from the bulk-sweep checkpoints, next to the Exp 02
            two-point projection from prepare p50 and one-width re-layout p50. Warm N=1000
            projections use the cold/warm cache study; N=5000 projections use the matrix
            leave-alone warm campaign. Cold N=5000 has no Exp 02 counterpart.
          </caption>
          <thead>
            <tr>
              <th scope="col">Cache</th>
              <th scope="col">N</th>
              <th scope="col">Browser</th>
              <th scope="col">Measured K</th>
              <th scope="col">Exp 02 projection</th>
            </tr>
          </thead>
          <tbody>
            {tableRows.map((row) => (
              <tr
                key={`${row.cacheState}-${row.n}-${row.browser}`}
                data-active={
                  row.cacheState === cacheState && row.n === n ? "true" : undefined
                }
              >
                <td>{row.cacheState}</td>
                <td>{row.n}</td>
                <td>{row.browser}</td>
                <td>{row.measured}</td>
                <td>{row.projected}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function pathFor(
  points: Array<{ k: number; value: number | null }>,
  x: (k: number) => number,
  y: (ms: number) => number,
): string | null {
  const ok = points.filter(
    (p): p is { k: number; value: number } => p.value !== null && p.value > 0,
  );
  if (ok.length === 0) return null;
  return ok
    .map((p, i) => `${i === 0 ? "M" : "L"} ${x(p.k).toFixed(2)} ${y(p.value).toFixed(2)}`)
    .join(" ");
}

function interpolateY(
  points: Array<{ k: number; value: number | null }>,
  k: number,
): number | null {
  const ok = points
    .filter((p): p is { k: number; value: number } => p.value !== null && p.value > 0)
    .sort((a, b) => a.k - b.k);
  if (ok.length === 0) return null;
  if (k <= ok[0]!.k) return ok[0]!.value;
  for (let i = 0; i < ok.length - 1; i++) {
    const left = ok[i]!;
    const right = ok[i + 1]!;
    if (k >= left.k && k <= right.k) {
      const t = (k - left.k) / (right.k - left.k);
      return left.value + t * (right.value - left.value);
    }
  }
  return ok[ok.length - 1]!.value;
}

function niceTicks(min: number, max: number, count: number): number[] {
  if (!(max > min)) return [0];
  const span = max - min;
  const step = niceStep(span / Math.max(1, count - 1));
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.01; v += step) {
    ticks.push(Number(v.toPrecision(6)));
  }
  if (ticks[0] !== 0) ticks.unshift(0);
  return ticks;
}

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / pow;
  if (norm <= 1) return pow;
  if (norm <= 2) return 2 * pow;
  if (norm <= 5) return 5 * pow;
  return 10 * pow;
}
