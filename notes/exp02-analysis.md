# Experiment 02 - results analysis (`exp02-matrix-20261210`)

Working notes for the bulk article figures and claims. Numbers are medians
across R=3 accepted runs per browser from committed records in
`results/runs/02-bulk-harness` for campaign `exp02-matrix-20261210`, loaded
through `src/lib/figures/load-exp02.ts`. Machine: a real consumer Mac mini M4.

**Warm-cache caveat.** Every cell in this campaign has `cacheState: "warm"`
with leave-alone warmth across the N-sweep on one page. Cold-vs-warm
attribution is covered by AXV-629 (accepted cold campaign
`exp02-cache-cold-20261213`, Chrome/Firefox warm `exp02-cache-warm-20261213`,
Safari warm `exp02-cache-warm-safari-20261214`). Safari warm is accepted
(R=2; canary drift +4.05% and +1.08%, `endCanary=fresh-session`). Read matrix
numbers as warm leave-alone, not as the explicit pre-warm path.

---

## Headline finding

On warm-cache `exp02-matrix-20261210`, Pretext first-render total time
(`prepareMs` + layout p50) is already below both DOM strategies on Chrome from
N=10, crosses below them on Firefox between N=100 and N=1000, and on Safari
crosses below `dom-batched` only between N=1000 and N=5000 while staying at or
below `dom-thrashed` across the measured range; re-layout layout p50 stays below
both DOM strategies wherever both series have samples. Canvas first-render total
is lower than Pretext at N=10000 in all three browsers.

---

## Figure sketches (axes / series / callouts)

### Amortization curve (AXV-529 / shipped)

- **X:** N (paragraphs), log. **Y:** per-paragraph cost in µs, log.
- **Lines:** `pretext`, `dom-batched`, `dom-thrashed`, `canvas` (one panel per browser).
- **Highlight:** interpolated N where amortized Pretext crosses below each DOM baseline.

### Crossover point (AXV-530)

- **X:** N, log. **Y:** first-render total time in ms (`prepareMs` + layout p50), log.
- **Lines:** `pretext`, `dom-batched`, `dom-thrashed`, and `canvas` when readable.
- **Highlight:** terracotta callouts for Pretext crossing below `dom-batched` and
  below `dom-thrashed` separately. If Pretext is already lower at N=10, or never
  lower inside N=10..10000, the caption states that; the chart does not
  extrapolate past the measured grid.

### First-render vs re-layout (AXV-531)

- **Representative N:** 1000 (justified below).
- **X:** strategy. **Y:** time in ms.
- **Bars:** paired first-render / re-layout per strategy; Pretext first-render is
  stacked `prepare` (darker) + `layout` (lighter); other strategies are a single
  segment (first-render total, or re-layout layout p50).
- **Caption must say:** re-layout is one width change `600px -> 480px`; dataset is
  warm-cache leave-alone (AXV-629 cold/warm study completed; see article table).

---

## Crossover analysis (no extrapolation)

Metric for first-render: median total ms = `prepareMs` + layout p50.
Metric for re-layout: median layout p50 only.
Crossing N is log-linear between adjacent measured points when the sign of
`log(pretext) - log(baseline)` changes. Equality without a sign change is not a
crossing.

### First-render total time

| Browser | vs `dom-batched` | vs `dom-thrashed` |
|---------|------------------|-------------------|
| Chrome | Already at or below from N=10 (no crossing in range) | Already at or below from N=10 (no crossing in range) |
| Firefox | Crosses below around N=290 (between 100 and 1000) | Crosses below around N=410 (between 100 and 1000) |
| Safari | Crosses below around N=3600 (between 1000 and 5000) | At or below across N=10..10000 (tied at N=100 and N=1000; no crossing) |

### Re-layout layout p50

| Browser | vs `dom-batched` | vs `dom-thrashed` |
|---------|------------------|-------------------|
| Chrome | At or below on every shared ok N (no crossing) | At or below on every shared ok N (no crossing); N=5000 and N=10000 thrashed are no-samples |
| Firefox | At or below on every shared ok N (no crossing) | At or below on every shared ok N (no crossing) |
| Safari | At or below on every shared ok N (no crossing) | At or below on every shared ok N (no crossing); N=10000 thrashed is no-samples |

Small-N re-layout gaps: Pretext (and often canvas / batched) records layout p50
of 0 ms at N=10, and sometimes N=100, which the loader marks `below-resolution`
and does not plot. Those cells are not treated as crossings.

---

## Amortization curve shape

First-render amortized cost `(prepareMs + p50) / N` falls as N grows for every
strategy, but the shapes differ:

- **`pretext`:** steep early drop while prepare is spread across more paragraphs,
  then a flatter tail. Chrome goes 160 → 15.7 µs/paragraph from N=10 to N=10000;
  Firefox 600 → 28.0; Safari 100 → 15.2.
- **`dom-batched` / `dom-thrashed`:** milder decline that levels off earlier.
  Chrome batched 230 → 48.5 µs/paragraph; Firefox batched 200 → 59.7; Safari
  batched 100 → 17.0. Thrashed stays above batched at large N on every browser.
- **`canvas`:** also falls sharply with N. On Chrome and Safari at N=10000,
  canvas amortized cost sits slightly below Pretext (Chrome 14.3 vs 15.7 µs;
  Safari 13.7 vs 15.2 µs). Firefox canvas is below Pretext from N=1000 onward
  in this warm matrix. That is a measured fact of this campaign, not a
  prediction about cold cache.

The curve is closest to a falling, then flattening amortization shape for
Pretext and canvas. DOM series look closer to a soft decline toward a floor.
Nothing in the five-point grid supports calling the shape sigmoid.

---

## First-render vs re-layout breakdown

### Why N = 1000

N=1000 is the smallest measured N where all four strategies have ok samples for
both scenarios on Chrome, Firefox, and Safari. At N=10 and N=100 many re-layout
cells are `below-resolution`. At N=5000 and N=10000, Chrome (and Safari at
10000) `dom-thrashed` re-layout hits the wall cap with no samples.

### Pretext prepare vs layout at N=1000 (first-render medians)

| Browser | prepareMs | layout p50 (ms) | total (ms) | re-layout layout p50 (ms) |
|---------|-----------|-----------------|------------|---------------------------|
| Chrome | 31.0 | 0.70 | 31.7 | 0.80 |
| Firefox | 53.0 | 1.00 | 54.0 | 1.00 |
| Safari | 33.0 | 1.00 | 34.0 | 1.00 |

Prepare dominates first-render Pretext time. After prepare is paid, each
re-layout sample is only the layout pass at 480px (about 0.8 to 1.0 ms at N=1000).

### Totals at N=1000 for the other strategies

| Browser | Strategy | first-render total (ms) | re-layout layout p50 (ms) |
|---------|----------|-------------------------|---------------------------|
| Chrome | dom-batched | 54.9 | 4.5 |
| Chrome | dom-thrashed | 56.7 | 227.4 |
| Chrome | canvas | 46.0 | 2.3 |
| Firefox | dom-batched | 67.0 | 5.0 |
| Firefox | dom-thrashed | 70.0 | 46.0 |
| Firefox | canvas | 48.0 | 3.0 |
| Safari | dom-batched | 23.0 | 4.0 |
| Safari | dom-thrashed | 34.0 | 79.0 |
| Safari | canvas | 24.0 | 2.0 |

On Safari first-render at N=1000, `dom-batched` (23 ms) is still below Pretext
total (34 ms). The re-layout column is where Pretext's layout-only cost (1 ms)
pulls clearly below batched (4 ms) and thrashed (79 ms) on that browser.

---

## Cold vs warm at N=1000 (AXV-629, completed)

Accepted campaigns: cold `exp02-cache-cold-20261213` (R=1 per browser), warm
Chrome/Firefox `exp02-cache-warm-20261213` (R=1 each), Safari warm
`exp02-cache-warm-safari-20261214` (R=2, canary drift +4.05% and +1.08%).
Earlier Safari warm attempts in `exp02-cache-warm-20261213` remain rejected
evidence and are not used. One run per condition (Safari warm median of two).

First-render total ms (cold to warm):

| Browser | pretext | canvas | dom-batched |
|---------|---------|--------|-------------|
| Chrome | 41.5 to 19.2 | 38.1 to 10.0 | 49.2 to 49.2 |
| Firefox | 73 to 30 | 30 to 14 | 60 to 57 |
| Safari | 125 to 21 (22 and 20) | 58 to 7 | 16 to 15 |

Chrome warm lead over batched DOM is 30.0 ms; 7.7 ms exists cold and about
22.3 ms (about 74%) arrives with the warm cache.

---

## Summary tables

Values are medians across the three accepted runs. Bracketed lists are the three
run values (sorted). `dnc=k/3` means `didNotConverge` on k of those runs; the
median still uses ok samples when present.

### First-render total ms (`prepareMs` + layout p50)

#### Chrome

| Strategy | N=10 | N=100 | N=1000 | N=5000 | N=10000 |
|----------|------|-------|--------|--------|---------|
| pretext | 1.60 [1.60, 1.60, 1.70] | 5.60 [5.50, 5.60, 7.60] | 31.70 [31.40, 31.70, 33.20] | 82.80 [81.00, 82.80, 83.90] | 157.30 [156.80, 157.30, 158.70] |
| dom-batched | 2.30 [2.30, 2.30, 2.30] | 8.10 [7.60, 8.10, 8.40] | 54.90 [52.00, 54.90, 55.00] | 242.30 [241.60, 242.30, 243.50] | 484.80 [483.20, 484.80, 489.00] dnc=3/3 timed-budget |
| dom-thrashed | 2.90 [2.85, 2.90, 2.90] | 7.40 [7.10, 7.40, 7.50] | 56.70 [55.00, 56.70, 58.80] | 262.80 [261.05, 262.80, 263.30] | 526.25 [523.20, 526.25, 526.30] |
| canvas | 3.40 [3.30, 3.40, 4.20] | 17.80 [16.10, 17.80, 17.90] | 46.00 [39.00, 46.00, 46.80] | 95.40 [82.30, 95.40, 96.50] | 142.50 [137.50, 142.50, 143.20] |

#### Firefox

| Strategy | N=10 | N=100 | N=1000 | N=5000 | N=10000 |
|----------|------|-------|--------|--------|---------|
| pretext | 6.00 [5.00, 6.00, 6.00] | 12.00 [10.00, 12.00, 13.00] | 54.00 [41.00, 54.00, 54.00] | 146.00 [143.00, 146.00, 146.00] | 280.00 [277.00, 280.00, 288.00] |
| dom-batched | 2.00 [2.00, 2.00, 2.00] | 10.00 [8.00, 10.00, 11.00] | 67.00 [62.00, 67.00, 71.00] | 300.00 [294.00, 300.00, 302.00] | 597.00 [591.00, 597.00, 598.00] |
| dom-thrashed | 2.00 [2.00, 2.00, 3.00] | 8.00 [8.00, 8.00, 9.00] | 70.00 [69.00, 70.00, 73.00] | 327.00 [325.00, 327.00, 328.00] | 652.00 [651.00, 652.00, 656.00] dnc=1/3 timed-budget |
| canvas | 5.00 [4.00, 5.00, 5.00] | 15.00 [12.00, 15.00, 17.00] | 48.00 [41.00, 48.00, 48.00] | 87.00 [85.00, 87.00, 94.00] | 145.00 [144.00, 145.00, 148.00] |

#### Safari

| Strategy | N=10 | N=100 | N=1000 | N=5000 | N=10000 |
|----------|------|-------|--------|--------|---------|
| pretext | 1.00 [1.00, 1.00, 2.00] | 6.00 [6.00, 6.00, 8.00] | 34.00 [31.00, 34.00, 37.00] | 82.00 [80.00, 82.00, 92.00] | 152.00 [144.00, 152.00, 152.00] |
| dom-batched | 1.00 [1.00, 1.00, 1.00] | 5.00 [5.00, 5.00, 5.00] | 23.00 [20.00, 23.00, 24.00] | 91.00 [88.00, 91.00, 94.00] | 170.00 [169.00, 170.00, 170.00] |
| dom-thrashed | 2.00 [1.00, 2.00, 2.00] | 6.00 [6.00, 6.00, 6.00] | 34.00 [31.00, 34.00, 35.00] | 149.00 [147.00, 149.00, 150.00] | 293.00 [292.00, 293.00, 295.00] |
| canvas | below-resolution (p50 0) | 4.00 [4.00, 4.00, 4.00] | 24.00 [19.00, 24.00, 24.00] | 97.00 [96.00, 97.00, 98.00] | 137.00 [137.00, 137.00, 139.00] |

### First-render amortized µs/paragraph

| Browser | Strategy | N=10 | N=100 | N=1000 | N=5000 | N=10000 |
|---------|----------|------|-------|--------|--------|---------|
| Chrome | pretext | 160 | 56.0 | 31.7 | 16.6 | 15.7 |
| Chrome | dom-batched | 230 | 81.0 | 54.9 | 48.5 | 48.5 |
| Chrome | dom-thrashed | 290 | 74.0 | 56.7 | 52.6 | 52.6 |
| Chrome | canvas | 340 | 178 | 46.0 | 19.1 | 14.3 |
| Firefox | pretext | 600 | 120 | 54.0 | 29.2 | 28.0 |
| Firefox | dom-batched | 200 | 100 | 67.0 | 60.0 | 59.7 |
| Firefox | dom-thrashed | 200 | 80.0 | 70.0 | 65.4 | 65.2 |
| Firefox | canvas | 500 | 150 | 48.0 | 17.4 | 14.5 |
| Safari | pretext | 100 | 60.0 | 34.0 | 16.4 | 15.2 |
| Safari | dom-batched | 100 | 50.0 | 23.0 | 18.2 | 17.0 |
| Safari | dom-thrashed | 200 | 60.0 | 34.0 | 29.8 | 29.3 |
| Safari | canvas | below-resolution | 40.0 | 24.0 | 19.4 | 13.7 |

### Re-layout layout p50 (ms)

| Browser | Strategy | N=10 | N=100 | N=1000 | N=5000 | N=10000 |
|---------|----------|------|-------|--------|--------|---------|
| Chrome | pretext | below-resolution | 0.10 | 0.80 | 2.20 | 2.80 |
| Chrome | dom-batched | 0.30 | 1.40 | 4.50 | 24.10 | 49.30 dnc=3/3 wall-cap |
| Chrome | dom-thrashed | 0.70 | 3.10 | 227.35 | no-samples wall-cap | no-samples wall-cap |
| Chrome | canvas | below-resolution | 0.60 | 2.30 | 7.50 | 13.50 |
| Firefox | pretext | below-resolution | below-resolution | 1.00 | 2.00 | 4.00 |
| Firefox | dom-batched | below-resolution | 2.00 | 5.00 | 30.00 | 62.00 |
| Firefox | dom-thrashed | 1.00 | 2.00 | 46.00 | 921 dnc=3/3 wall-cap | 3640 dnc=3/3 wall-cap |
| Firefox | canvas | below-resolution | 1.00 | 3.00 | 16.00 | 34.00 |
| Safari | pretext | below-resolution | below-resolution | 1.00 | 2.00 | 4.00 |
| Safari | dom-batched | below-resolution | 2.00 | 4.00 | 20.00 | 42.00 |
| Safari | dom-thrashed | 1.00 | 3.00 | 79.00 | 1584 dnc=3/3 wall-cap | no-samples wall-cap |
| Safari | canvas | below-resolution | 1.00 | 2.00 | 6.00 | 13.00 |

`dom-thrashed` re-layout at large N burning the wall cap before samples is
expected harness behavior (quadratic attached nodes; see
`docs/agents/benchmarking.md`), not a plotting bug.

---

## Closed question

AXV-629 (cold vs warm) is complete. Matrix claims remain warm leave-alone;
article cold/warm table uses the accepted mini-study runs above, including
Safari warm.
