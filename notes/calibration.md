# Calibration log

Pre-publication calibration of the benchmarking pipeline. Each stage adds a new section.

---

## Stage 1: Single Measurement

**Date:** 2026-05-06
**Experiment:** `01-single-measurement`
**Status:** Complete — all 7 conditions calibrated

### Test environment

- **Machine:** Mac mini (2024), Apple M4, 16 GB RAM, macOS Tahoe 26.3
- **Chrome:** 148.0.7778.97 (arm64, native build — not Rosetta)
- **Firefox:** 150.0.1 (64-bit)
- **Safari:** system version on macOS Tahoe 26.3
- **runBench config:** `warmup=500, iterations=1000, batchSize=1000`
- **Inputs:** text lengths 10, 100, 1000, 5000 chars; fixed container width 600px; font `16px Inter` with line-height 1.5

> **Note on build modes.** Conditions 1–4 were run against `pnpm dev`. Conditions 5–7 use `pnpm build && pnpm preview`. As established in Condition 5, dev mode inflates DOM measurements on small inputs by ~40–50% due to Astro middleware, source maps, and unminified runtime. **All published numbers must come from production builds only.** The dev-mode conditions are kept for methodological transparency, not as primary results.

### Conditions

| # | Condition                                   | Build | Runs | Status |
|---|---------------------------------------------|-------|------|--------|
| 1 | Chrome — fresh tab                          | dev   | 3    | ✅     |
| 2 | Chrome — 10 consecutive runs                | dev   | 10   | ✅     |
| 3 | Firefox                                     | dev   | 4    | ✅     |
| 4 | Chrome — DevTools open                      | dev   | 3    | ✅     |
| 5 | Chrome — production build                   | prod  | 3    | ✅     |
| 6 | Safari — production build                   | prod  | 4    | ✅     |
| 7 | Chrome Incognito (no extensions) — prod     | prod  | 4    | ✅     |

All values in microseconds (µs). `Pretext prepare` is a one-time setup cost per text length; not a percentile.

---

### Condition 1 — Chrome, fresh tab (dev build)

**Run 1 (cold):**

| Strategy        | Pct  | 10ch    | 100ch   | 1000ch  | 5000ch    |
|-----------------|------|---------|---------|---------|-----------|
| Pretext prepare | once | 5400.00 | 500.00  | 600.00  | 2200.00   |
| DOM             | p50  | 17.40   | 22.10   | 60.90   | 232.85    |
| DOM             | p95  | 19.00   | 23.50   | 63.19   | 235.13    |
| DOM             | p99  | 20.74   | 24.20   | 65.33   | 235.60    |
| Canvas          | p50  | 0.10    | 0.80    | 7.10    | 35.20     |
| Canvas          | p95  | 0.20    | 0.80    | 7.30    | 35.80     |
| Canvas          | p99  | 0.30    | 0.90    | 7.40    | 35.90     |
| Pretext         | p50  | 0.10    | 0.20    | 1.50    | 7.40      |
| Pretext         | p95  | 0.20    | 0.30    | 1.60    | 7.60      |
| Pretext         | p99  | 0.20    | 0.30    | 1.70    | 7.70      |

**Run 3 (warm, representative):**

| Strategy        | Pct  | 10ch   | 100ch  | 1000ch | 5000ch  |
|-----------------|------|--------|--------|--------|---------|
| Pretext prepare | once | 300.00 | 100.00 | 300.00 | 900.00  |
| DOM             | p50  | 17.80  | 22.20  | 61.60  | 235.15  |
| DOM             | p95  | 19.52  | 23.80  | 63.29  | 236.49  |
| DOM             | p99  | 20.32  | 24.73  | 63.86  | 237.61  |
| Canvas          | p50  | 0.10   | 0.80   | 7.20   | 35.60   |
| Canvas          | p95  | 0.20   | 0.80   | 7.40   | 36.20   |
| Canvas          | p99  | 0.30   | 0.90   | 7.51   | 37.14   |
| Pretext         | p50  | 0.10   | 0.20   | 1.60   | 7.50    |
| Pretext         | p95  | 0.20   | 0.30   | 1.70   | 7.70    |
| Pretext         | p99  | 0.20   | 0.30   | 1.70   | 7.70    |

**Findings:**
- Pretext.prepare cold start at 10 chars: **5400µs → 300µs** between run 1 and run 2 (≈18× penalty).
- After cold start, all percentiles in DOM/Canvas/Pretext stable within ±1% across runs 2–3.
- Pretext.prepare for 5000 chars takes 2 warm-up runs to settle (2200 → 900 → 900).

---

### Condition 2 — Chrome, 10 consecutive runs (dev build)

Drift tracking, key cells (`p50`):

| Run | Pretext prepare 10ch | DOM 5000ch | Canvas 5000ch | Pretext 5000ch |
|-----|----------------------|------------|---------------|----------------|
| 1   | 6500.00              | 234.90     | 35.70         | 7.50           |
| 2   | 300.00               | 236.05     | 35.70         | 7.70           |
| 3   | 200.00               | 237.90     | 35.70         | 7.70           |
| 4   | 200.00               | 238.70     | 35.80         | 7.60           |
| 5   | 300.00               | 238.10     | 35.90         | 7.70           |
| 6   | 300.00               | 239.20     | 35.90         | 7.70           |
| 7   | 300.00               | 238.90     | 36.00         | 7.70           |
| 8   | 200.00               | 238.80     | 36.10         | 7.70           |
| 9   | 200.00               | 239.90     | 36.10         | 7.70           |
| 10  | 200.00               | 239.40     | 36.10         | 7.70           |

**Findings:**
- Cold start in run 1 confirms Condition 1: 6500 → 300 (≈22× for 10ch).
- DOM p50 drift across runs 2–10: 236.05 → 239.40 (**+1.4%**). Likely accumulated GC pressure from millions of `createElement / appendChild / remove` calls.
- Canvas p50 drift: 35.70 → 36.10 (**+1.1%**). Similar low-grade drift.
- Pretext layout drift: essentially zero (7.70 sustained). Pure arithmetic, no allocations — matches design intent.

---

### Condition 3 — Firefox, 4 runs (dev build)

**Run 1 (cold):**

| Strategy        | Pct  | 10ch    | 100ch   | 1000ch  | 5000ch    |
|-----------------|------|---------|---------|---------|-----------|
| Pretext prepare | once | 3000.00 | 1000.00 | 1000.00 | 3000.00   |
| DOM             | p50  | 71.00   | 77.00   | 125.00  | 337.00    |
| DOM             | p95  | 74.00   | 80.00   | 128.05  | 353.80    |
| DOM             | p99  | 74.31   | 80.36   | 129.00  | 379.56    |
| Canvas          | p50  | 0.00    | 1.00    | 5.00    | 25.00     |
| Canvas          | p95  | 1.00    | 1.00    | 6.00    | 37.65     |
| Canvas          | p99  | 1.00    | 2.00    | 6.00    | 40.00     |
| Pretext         | p50  | 0.00    | 0.00    | 2.00    | 11.00     |
| Pretext         | p95  | 1.00    | 1.00    | 3.00    | 12.00     |
| Pretext         | p99  | 1.00    | 1.00    | 3.00    | 13.00     |

**Run 4 (warm, representative):**

| Strategy        | Pct  | 10ch  | 100ch | 1000ch | 5000ch  |
|-----------------|------|-------|-------|--------|---------|
| Pretext prepare | once | 0.00  | 0.00  | 0.00   | 2000.00 |
| DOM             | p50  | 73.00 | 79.00 | 126.50 | 339.00  |
| DOM             | p95  | 75.60 | 81.00 | 129.00 | 341.90  |
| DOM             | p99  | 76.00 | 82.00 | 129.00 | 343.58  |
| Canvas          | p50  | 0.00  | 1.00  | 6.00   | 27.00   |
| Canvas          | p95  | 1.00  | 1.00  | 6.00   | 28.00   |
| Canvas          | p99  | 1.00  | 2.00  | 7.00   | 28.00   |
| Pretext         | p50  | 0.00  | 0.00  | 2.00   | 11.00   |
| Pretext         | p95  | 1.00  | 1.00  | 3.00   | 12.00   |
| Pretext         | p99  | 1.00  | 1.00  | 3.00   | 12.00   |

**Findings:**
- `performance.now()` resolution ≈1ms in Firefox (vs ≈100µs in Chrome). Visible as integer-µs cells after batching by 1000. Sub-µs measurements collapse to 0.
- Pretext.prepare timings noisy — single-shot measurement sees only timer resolution. Reported with ±1ms granularity.
- Stability after warm-up: DOM ±0.5%, Canvas ±4%, Pretext ±0%.

---

### Condition 4 — Chrome with DevTools open (dev build)

**Run 3 (warm, representative):**

| Strategy        | Pct  | 10ch   | 100ch  | 1000ch | 5000ch |
|-----------------|------|--------|--------|--------|--------|
| Pretext prepare | once | 300.00 | 100.00 | 200.00 | 800.00 |
| DOM             | p50  | 26.55  | 33.70  | 71.70  | 256.55 |
| DOM             | p95  | 33.39  | 41.47  | 78.06  | 265.91 |
| DOM             | p99  | 35.77  | 49.04  | 83.73  | 278.14 |
| Canvas          | p50  | 1.40   | 2.00   | 8.70   | 37.00  |
| Canvas          | p95  | 12.81  | 12.70  | 12.70  | 38.64  |
| Canvas          | p99  | 17.70  | 21.00  | 13.74  | 45.00  |
| Pretext         | p50  | 1.30   | 1.40   | 2.80   | 8.70   |
| Pretext         | p95  | 10.91  | 11.50  | 14.21  | 13.40  |
| Pretext         | p99  | 14.30  | 15.40  | 17.70  | 14.90  |

**Impact vs Chrome closed (5000ch):**

| Strategy | Pct | Closed | Open  | Δ        |
|----------|-----|--------|-------|----------|
| DOM      | p50 | 239.40 | 256.55| **+7%**   |
| DOM      | p99 | 237.61 | 278.14| **+17%**  |
| Canvas   | p50 | 36.10  | 37.00 | +2%      |
| Canvas   | p99 | 36.50  | 45.00 | **+23%**  |
| Pretext  | p50 | 7.70   | 8.70  | +13%     |
| Pretext  | p99 | 8.00   | 14.90 | **+86%**  |

**Tail latency on short inputs (10ch p99):**

| Strategy | Closed | Open  | Δ              |
|----------|--------|-------|----------------|
| Canvas   | 0.30   | 17.70 | **≈59× worse** |
| Pretext  | 0.20   | 14.30 | **≈70× worse** |

**Findings:**
- p50 mildly affected (+5–15%). Easy to overlook.
- p95/p99 catastrophically degraded for fast operations — DevTools instrumentation introduces periodic interruptions that hit the tail.
- **Implication:** any benchmark run with DevTools open is invalid for tail-latency analysis.

---

### Condition 5 — Chrome, production build, 3 runs

**Run 1 (cold):**

| Strategy        | Pct  | 10ch    | 100ch  | 1000ch | 5000ch  |
|-----------------|------|---------|--------|--------|---------|
| Pretext prepare | once | 7900.00 | 400.00 | 500.00 | 2200.00 |
| DOM             | p50  | 8.50    | 13.00  | 53.60  | 232.80  |
| DOM             | p95  | 9.50    | 13.60  | 55.37  | 234.09  |
| DOM             | p99  | 10.74   | 13.91  | 56.02  | 234.42  |
| Canvas          | p50  | 0.10    | 0.80   | 7.20   | 35.40   |
| Canvas          | p95  | 0.20    | 0.90   | 7.30   | 36.20   |
| Canvas          | p99  | 0.30    | 0.90   | 7.60   | 36.30   |
| Pretext         | p50  | 0.10    | 0.20   | 1.50   | 7.30    |
| Pretext         | p95  | 0.20    | 0.30   | 1.60   | 7.50    |
| Pretext         | p99  | 0.20    | 0.30   | 1.60   | 7.60    |

**Run 3 (warm, representative):**

| Strategy        | Pct  | 10ch   | 100ch  | 1000ch | 5000ch  |
|-----------------|------|--------|--------|--------|---------|
| Pretext prepare | once | 300.00 | 100.00 | 200.00 | 1100.00 |
| DOM             | p50  | 8.50   | 13.10  | 54.00  | 232.75  |
| DOM             | p95  | 9.60   | 14.20  | 55.68  | 234.87  |
| DOM             | p99  | 10.22  | 15.14  | 57.42  | 235.85  |
| Canvas          | p50  | 0.10   | 0.80   | 7.20   | 35.80   |
| Canvas          | p95  | 0.20   | 0.80   | 7.30   | 36.20   |
| Canvas          | p99  | 0.30   | 0.90   | 7.50   | 36.30   |
| Pretext         | p50  | 0.10   | 0.20   | 1.50   | 7.30    |
| Pretext         | p95  | 0.20   | 0.30   | 1.60   | 7.50    |
| Pretext         | p99  | 0.20   | 0.30   | 1.70   | 7.50    |

**Dev vs prod comparison (Chrome warm):**

| 5000ch p50 | Dev    | Prod   | Δ          |
|------------|--------|--------|------------|
| DOM        | 235.15 | 232.75 | ≈ same     |
| Canvas     | 35.60  | 35.80  | ≈ same     |
| Pretext    | 7.50   | 7.30   | ≈ same     |

| 10ch p50  | Dev   | Prod | Δ                    |
|-----------|-------|------|----------------------|
| DOM       | 17.80 | 8.50 | **prod 52% faster**  |
| Canvas    | 0.10  | 0.10 | same                 |
| Pretext   | 0.10  | 0.10 | same                 |

| 100ch p50 | Dev   | Prod  | Δ                    |
|-----------|-------|-------|----------------------|
| DOM       | 22.20 | 13.10 | **prod 41% faster**  |
| Canvas    | 0.80  | 0.80  | same                 |
| Pretext   | 0.20  | 0.20  | same                 |

**Findings:**
- Astro dev middleware, source maps, and unminified runtime add ~9–14µs of fixed overhead to DOM operations regardless of input size.
- Invisible at 5000ch (~235µs total), inflates 10ch DOM by 50%.
- Canvas and Pretext are unaffected — they don't touch the DOM, so dev middleware doesn't intervene. Incidental validation of strategy isolation.
- Cold start in prod is even more pronounced than dev: 7900µs vs 6500µs at 10ch (+22%). Minified code requires more JIT work on first run.
- Stability runs 2–3: DOM ±0.6%, Canvas ±0.3%, Pretext 0%.

---

### Condition 6 — Safari, production build, 4 runs

**Run 1 (cold):**

| Strategy        | Pct  | 10ch     | 100ch   | 1000ch  | 5000ch  |
|-----------------|------|----------|---------|---------|---------|
| Pretext prepare | once | 10000.00 | 1000.00 | 1000.00 | 2000.00 |
| DOM             | p50  | 34.00    | 34.00   | 46.00   | 87.00   |
| DOM             | p95  | 35.00    | 35.00   | 47.00   | 89.00   |
| DOM             | p99  | 35.00    | 36.00   | 47.91   | 89.00   |
| Canvas          | p50  | 0.00     | 1.00    | 6.00    | 28.00   |
| Canvas          | p95  | 1.00     | 1.00    | 6.00    | 28.00   |
| Canvas          | p99  | 1.00     | 1.00    | 6.00    | 29.00   |
| Pretext         | p50  | 0.00     | 0.00    | 2.00    | 9.00    |
| Pretext         | p95  | 1.00     | 1.00    | 2.00    | 10.00   |
| Pretext         | p99  | 1.00     | 1.00    | 2.00    | 10.00   |

**Run 4 (warm, representative):**

| Strategy        | Pct  | 10ch  | 100ch | 1000ch  | 5000ch  |
|-----------------|------|-------|-------|---------|---------|
| Pretext prepare | once | 0.00  | 0.00  | 1000.00 | 1000.00 |
| DOM             | p50  | 34.00 | 36.00 | 46.00   | 87.00   |
| DOM             | p95  | 35.00 | 37.00 | 47.00   | 89.00   |
| DOM             | p99  | 35.54 | 37.00 | 47.00   | 89.00   |
| Canvas          | p50  | 0.00  | 1.00  | 6.00    | 29.00   |
| Canvas          | p95  | 1.00  | 1.00  | 6.00    | 31.00   |
| Canvas          | p99  | 1.00  | 1.00  | 7.00    | 33.62   |
| Pretext         | p50  | 0.00  | 0.00  | 2.00    | 9.00    |
| Pretext         | p95  | 1.00  | 1.00  | 2.00    | 10.00   |
| Pretext         | p99  | 1.00  | 1.00  | 2.00    | 10.00   |

**Findings:**
- `performance.now()` resolution ≈1ms in Safari (matches Firefox, not Chrome). Pretext.prepare values <1ms collapse to 0; only differentiable cell is 5000ch (~1000µs).
- Stability runs 2–4: DOM ±0.5%, Canvas ±3%, Pretext 0%.
- Cold start visible in run 1 (10000µs at 10ch, presumably ~300µs warm but below resolution).
- **WebKit DOM is dramatically faster than Blink at large inputs (87 vs 233µs at 5000ch, ≈2.7× faster), but slower at small inputs (34 vs 8.5µs at 10ch, ≈4× slower).** Different reflow cost models: WebKit has higher fixed setup cost but lower per-character cost; Blink the inverse.

---

### Condition 7 — Chrome Incognito, no extensions, prod build, 4 runs

Validation that resident browser extensions are not interfering with measurements.

**Run 4 (warm, representative):**

| Strategy        | Pct  | 10ch   | 100ch  | 1000ch | 5000ch |
|-----------------|------|--------|--------|--------|--------|
| Pretext prepare | once | 200.00 | 100.00 | 200.00 | 900.00 |
| DOM             | p50  | 8.60   | 13.10  | 54.50  | 235.55 |
| DOM             | p95  | 9.60   | 14.10  | 55.59  | 236.30 |
| DOM             | p99  | 9.96   | 14.40  | 56.01  | 236.77 |
| Canvas          | p50  | 0.10   | 0.80   | 7.30   | 36.00  |
| Canvas          | p95  | 0.20   | 0.80   | 7.40   | 36.60  |
| Canvas          | p99  | 0.30   | 0.90   | 7.50   | 36.70  |
| Pretext         | p50  | 0.10   | 0.20   | 1.50   | 7.40   |
| Pretext         | p95  | 0.20   | 0.30   | 1.60   | 7.50   |
| Pretext         | p99  | 0.20   | 0.30   | 1.70   | 7.60   |

**Delta vs Chrome prod (Condition 5, run 3 warm):**

| 5000ch p50 | Prod   | Incognito | Δ      |
|------------|--------|-----------|--------|
| DOM        | 232.75 | 235.55    | +1.2%  |
| Canvas     | 35.80  | 36.00     | +0.6%  |
| Pretext    | 7.30   | 7.40      | +1.4%  |

**Findings:**
- All deltas vs regular Chrome prod within run-to-run noise (~1%).
- On this machine, extensions had no measurable effect. Numbers from non-incognito Chrome can be trusted.
- This finding is environment-specific. Other readers with heavier extensions (analytics blockers with main-thread observers, dev-tool extensions, etc.) may see larger deltas.

---

### Cross-condition findings

1. **Pretext cold start is large and reproducible.** ≈18–22× penalty on first run for short text in Chrome dev/prod, ≈30× in Safari. JIT warm-up plus lazy canvas/font init in Pretext together. Worth surfacing in the UI as a separate Pre-warm action.

2. **Pretext layout cost is the most stable metric in the suite.** Zero drift across 10 runs in Chrome, no measurement noise. Matches design intent (pure arithmetic, no allocations).

3. **DOM and Canvas exhibit slow upward drift (~1–2% / 10 runs).** Likely GC pressure. Not a blocker but worth noting.

4. **Browser engine differences are large and non-uniform.** No engine wins universally. See three-engine table below.

5. **Timer resolution varies by browser:**

   | Browser  | `performance.now()` resolution | Effect                              |
   |----------|--------------------------------|-------------------------------------|
   | Chrome   | ≈100µs                         | Sub-µs values resolved via batching |
   | Firefox  | ≈1ms                           | prepare cells ±1ms granularity      |
   | Safari   | ≈1ms                           | Same as Firefox                     |

6. **DevTools must be closed during benchmarking.** Largely invisible in p50 (+5–15%), devastating in tails (up to 70× worse for short-input p99). Documented in Condition 4.

7. **Dev build inflates DOM measurements on small inputs.** ~50% inflation at 10ch, fading to zero at 5000ch. Dev numbers unreliable for short-text comparisons. All published numbers come from prod.

8. **Browser extensions had no measurable effect on this machine.** Validated via Condition 7. Not generalizable to all readers.

### Three-engine comparison (5000ch p50, prod build, warm)

| Strategy | Chrome | Firefox | Safari | Notes                                 |
|----------|--------|---------|--------|---------------------------------------|
| DOM      | 232.75 | 339.00  | 87.00  | Safari ≈2.7× faster than Chrome       |
| Canvas   | 35.80  | 27.00   | 29.00  | Firefox/Safari similar, both > Chrome |
| Pretext  | 7.30   | 11.00   | 9.00   | Chrome fastest                         |

There is no «universally fast» browser for layout. Blink wins on small DOM and on Pretext arithmetic. WebKit wins on large DOM by a wide margin. Gecko sits between them on DOM and slightly leads on Canvas. Single-browser benchmarking would have produced misleading universal claims either way.

> Note: Firefox numbers above were collected in dev build (Condition 3). Spot-checking against prod was not done for Firefox. Risk of dev-mode inflation in Firefox numbers exists; deferred as the cross-engine differences (>40%) dwarf the dev/prod delta (<5% on long inputs). Worth re-running for Stage 2.

---

### Acceptance check

Cross-condition variance for warm `5000ch DOM p50` (excluding DevTools open):

| Condition           | Value  |
|---------------------|--------|
| Chrome dev warm     | 235.15 |
| Chrome dev run 10   | 239.40 |
| Chrome prod warm    | 232.75 |
| Chrome incognito    | 235.55 |

Range: 232.75 → 239.40 = **+2.9%**. Target was ±15%. **Pass.**

---

## Erratum (December 2026): sample counts and page wording

The Stage 1 run loop stops starting new batches once 5000 ms of timed work has passed (`maxDurationMs`). Cells with slow calls therefore collected fewer than the configured 1000 samples. The runner did not record the sample count, so the figures below are estimates, not measurements.

Method: one batch is 1000 calls, so its duration in milliseconds is numerically equal to the per-call median in microseconds. The estimated sample count is `n ≈ 5000 / p50` (p50 in µs), capped at 1000. Safari medians are rounded to whole microseconds, so its estimates are coarse. A p50 of 0 means the median is below the 1 µs rounding of the Safari numbers, so those cells were not capped. Firefox 150 numbers in Stage 1 come from a dev build (Condition 3), where the DOM median at 5000 characters is about 337 µs, which gives roughly 15 samples. Estimates are rounded to the nearest 10 above 100 samples.

**Chrome 148, production, run 3**

| Strategy | 10ch | 100ch | 1000ch | 5000ch |
|----------|------|-------|--------|--------|
| DOM | ~590 | ~380 | ~93 | ~21 |
| Canvas | 1000 (not capped) | 1000 (not capped) | ~690 | ~140 |
| Pretext | 1000 (not capped) | 1000 (not capped) | 1000 (not capped) | ~680 |

**Safari, production, run 4**

| Strategy | 10ch | 100ch | 1000ch | 5000ch |
|----------|------|-------|--------|--------|
| DOM | ~150 | ~140 | ~110 | ~57 |
| Canvas | 1000 (not capped) | 1000 (not capped) | ~830 | ~170 |
| Pretext | 1000 (not capped) | 1000 (not capped) | 1000 (not capped) | ~560 |

Consequences: the DOM cells, Canvas at 1000 and 5000 characters, and Pretext at 5000 characters were time-limited in these runs. For those cells `p95` and `p99` are computed from far fewer than 1000 samples and sit close to the largest sample. The p50 values are unchanged.

The Experiment 01 page text was corrected in the same period: warmup is 500 calls, a timed sample is a batch mean, Canvas measures words in setup and not in the timed call, and the Canvas line height is a fixed 24px. No numbers in this file were changed.

---

## Stage 2: Bulk Measurement

**Date:** 2026-08-23
**Experiment:** `02-bulk`
**Status:** In progress — fixtures calibrated (AXV-627), timings pending (AXV-631)

### Fixture calibration (AXV-627)

Experiment 01 fed every strategy `loremOfLength(n)`: one 19-word lorem string
repeated until it reached the target length. At single-measurement scale that
is harmless — the repetition inside one paragraph is part of the input under
test. At bulk scale, feeding N *copies* of that paragraph stops being a neutral
input and becomes the mechanism under measurement:

| Fixture                        | Tokens | Word types | Repeat rate |
|--------------------------------|--------|------------|-------------|
| `loremOfLength(500)` × 1000     | 79 000 | **19**     | **99.98 %** |
| `bulkFixture(1000)`             | 73 259 | 8 837      | 87.94 %     |

Canvas caches a width per word, and `@chenglou/pretext` keeps a global
`segmentMetricCaches`. With 19 distinct word types both caches are fully warm
after the first paragraph, so the reported "cost per paragraph" at N = 1000 is
largely cache lookup cost. No real corpus behaves that way.

#### Generator

`bulkFixture(n, { seed, meanChars, spreadChars, identical, punctuation,
vocabularySize })` in `src/lib/bench/text-fixtures.ts`.

- **Seeded.** mulberry32, integer arithmetic only, so the same seed yields the
  same corpus in every engine. Default seed `0x9e3779b9`.
- **Per-paragraph streams.** Paragraph *i* is derived from `(seed, i)` alone,
  so with `vocabularySize` pinned, `bulkFixture(100)` is a prefix of
  `bulkFixture(10000)` and an N-sweep varies N and nothing else.
- **Open vocabulary.** A closed word list cannot fix the problem — with 62
  words and 1000 paragraphs every type is still seen hundreds of times. The
  vocabulary is instead ~180 real Latin words (the head) plus generated Latin
  forms (the tail), sampled Zipf–Mandelbrot (`s = 1.07`, `q = 2.7`), sized
  by Heaps' law `V = 18 · tokens^0.5`.
- **Punctuation on by default.** `word` and `word,` are two different cache
  keys in all three strategies, exactly as in real text. `punctuation: false`
  turns it off to isolate that effect.

#### Measured parameters — default settings, unpinned vocabulary

`meanChars: 500`, `spreadChars: 150`, `punctuation: true`, `seed: 0x9e3779b9`.

| N      | mean chars | sd chars | min | max | tokens  | types  | repeat rate |
|--------|-----------|----------|-----|-----|---------|--------|-------------|
| 10     | 487.0     | 77.3     | 378 | 625 | 896     | 356    | 60.27 %     |
| 100    | 501.0     | 84.9     | 358 | 659 | 8 103   | 1 845  | 77.23 %     |
| 1 000  | 509.8     | 87.4     | 352 | 677 | 73 259  | 8 837  | 87.94 %     |
| 10 000 | 507.1     | 87.5     | 350 | 686 | 672 183 | 38 105 | 94.33 %     |

**Length distribution.** Target length is uniform over `[mean − spread,
mean + spread]` = [350, 650]; theoretical sd of that uniform is
`150 / √3 = 86.6`, measured 87.4 at N = 1000. **Fixed values for Stage 2:
mean 500 chars, spread ±150 chars, realised mean ≈ 510 chars, realised
sd ≈ 87 chars.**

The realised mean runs ~2 % over target because a paragraph closes on a
sentence boundary: generation stops at the first sentence end at or past the
target, overshooting by at most one word plus a full stop (observed max 686 for
a 650 ceiling). Lower bound is exact — no paragraph is ever shorter than
`mean − spread`.

**Vocabulary realism.** Heaps coefficient `K = types / √tokens` measured at
20.5 (N = 100), 32.6 (N = 1000), 46.5 (N = 10 000). The Brown corpus sits at
K ≈ 50. So the fixture is never *more* diverse than real English prose — it is
at ~41 % of Brown-scaled type counts at N = 100 and ~93 % at N = 10 000. Bias
is conservative in the direction that understates the correction, which is the
safe direction: the artefact being removed is at least this large, not at most.

#### Control condition — `identical: true`

N references to one paragraph of exactly `meanChars`, drawn from the same
vocabulary and seed as its distinct-mode counterpart at that N. It reproduces
the old fixture's cache behaviour on purpose, so the artefact is measurable
rather than argued:

| N      | types (distinct) | types (identical) | repeat (distinct) | repeat (identical) | total chars ratio |
|--------|------------------|-------------------|-------------------|--------------------|-------------------|
| 100    | 1 845            | 71                | 77.23 %           | 99.13 %            | 1.010             |
| 1 000  | 8 837            | 69                | 87.94 %           | 99.91 %            | 0.994             |
| 10 000 | 38 105           | 58                | 94.33 %           | 99.99 %            | 0.986             |

The control's own type count drifts slightly with N because the vocabulary it
draws from is sized from N — it stays paired with its distinct-mode
counterpart rather than fixed. Pin `vocabularySize` to hold one control
paragraph across a sweep.

Total character count matches between the two modes within 1.5 % by
construction. Three things the control deliberately does **not** hold constant,
all of which belong in the write-up:

1. **Length variance.** Zero in the control, sd ≈ 87 in distinct mode. There is
   no way to hold both content and length distribution constant at once.
2. **Reference identity.** The control returns N references to one string, not
   N equal strings. That is what the old fixture did, so it is the right
   control — but a Map keyed by string may fast-path identical references, and
   part of the delta could be that rather than content caching.
3. **Pinned vs. unpinned vocabulary.** Pinning `vocabularySize` at the top of
   an N-sweep buys prefix stability but makes the small-N steps *more* diverse
   than real prose: at N = 10 against a 13 805-word vocabulary the repeat rate
   drops to 33.9 %, against 60.3 % unpinned. Pin for sweeps where N is the
   variable; leave unpinned when a single N is being characterised on its own.

#### Cost

Generating 10 000 paragraphs (5.1 MB) takes ~180 ms in Node 22. One-time, and
outside every timed section, but the bulk runner must generate before
`performance.now()` starts, not lazily inside the measured loop.


---

## 2026-12-07: Mac mini driver spike (AXV-752)

Driver-spike calibration for publishable Exp 01 runs on stock Chrome, stock Firefox, and real Safari via `safaridriver`. Records whether Playwright WebKit on macOS may be labelled as a Safari proxy.

**Status:** Spike data only. Raw JSON kept off-repo. These numbers are not Exp 01 addendum results and are not published as such.

### Host

- **Machine:** Mac mini Mac16,10 (Apple M4), macOS 27.0.1 (26A434)
- **Build under test:** `4dd34df70f76217cf7fd09b6e7d787c0f2ec933f`, served with `pnpm preview` on 127.0.0.1:4321
- **Safari:** 27.0.1 via safaridriver
- **Chrome:** 158.0.8127.108
- **Firefox:** 161.0.1 (app updates disabled; driven via geckodriver 0.37.1 `--connect-existing`)
- **Playwright WebKit:** 27.2 on macOS

### Method

5 runs per condition. Reported value is the median of the five p50 values, with min..max. All DOM 5000 and Canvas 5000 cells were truncated, so only p50 is reported, per the percentile policy (p95 only at n>=100, p99 only at n>=500, truncated cells p50 only). Timer resolution: Chrome 0.1 ms; Safari, WebKit, and Firefox 1 ms. Safari `crossOriginIsolated` = false.

All values in microseconds (µs).

| Condition | DOM 5000 | Canvas 5000 |
|-----------|----------|-------------|
| Chrome headed | 210.45 (208.95..211.7) | 34.7 (34.5..35.0) |
| Chrome headless | 213.15 (212.4..213.7) | 34.8 (34.7..34.9) |
| Firefox headed | 81 (81..82) | 22 (22..22) |
| Firefox headless | 82 (82..82) | 22 (22..22) |
| Safari headed | 71 (71..71) | 24 (24..24) |
| WebKit headed (macOS) | 83 (82..83) | 32 (32..32) |

### (1) Chrome reproduction

Chrome headed vs Exp 01 prod baseline (DOM 5000 = 232.75 µs, Canvas 5000 = 35.80 µs): -9.6% DOM, -3.1% Canvas. Inside the ±15% bar. Pass.

Safari headed vs its Exp 01 reference (87 / 29 µs): -18.4% / -17.2%, with zero spread. That is a systematic shift, most likely from the OS change (macOS 26.3 to 27.0.1) and the Safari version change. Safari numbers are not comparable to Exp 01 across versions; Exp 02 needs a fresh Safari baseline.

### (2) Headless vs headed

Chrome headless vs headed: +1.3% DOM, +0.3% Canvas. Firefox headless vs headed: +1.2% DOM, 0% Canvas. Headless is acceptable as an internal proxy (CI, smoke). Published numbers stay headed.

### (3) WebKit on macOS vs real Safari

Playwright WebKit headed (macOS) vs Safari headed: +16.9% DOM, +33.3% Canvas. DOM/Canvas ratio 2.6 vs 3.0. Fails the ±15% tolerance.

### Decision

Publish only real Safari driven by safaridriver. Playwright WebKit on macOS is not allowed as a labelled Safari proxy.

---

## Stage note — Exp 02 pilot AXV-764 (2026-12-09)

Pilot on a real consumer Mac mini M4 (`fa12a3c`, campaign `exp02-matrix-pilot-20261210`, N 1000/5000, warm, R=1, seed 526) showed:

- Canary drift failed Firefox (13.2%, 2699.5 → 3054.5 ms) and Safari (25.9%, 1039.5 → 1308.5 ms); Chrome passed (6.9%). Idle gate passed. End canary had been run on the same page after 16 heavy cells.
- Re-layout cells hit the old 30 s **wall** with only ~13–14 s of timed samples (Firefox `dom-batched` re-layout N=5000 n=464; Firefox/Chrome `dom-thrashed` re-layout N=1000).

Fix (AXV-764): fresh-page canary bookends; timed budget 30 s + wall cap 60 s with explicit `stopReason`.

---

## Stage note — Exp 02 canary timer floor AXV-765 (2026-12-10)

Full matrix on a real consumer Mac mini M4 at `f49d12c` (campaign `exp02-matrix-20261209`, Safari/Chrome/Firefox, N 10/100/1000/5000/10000, warm, seed 526, R=3):

- Firefox 3/3 and Chrome 3/3 passed `results:check`.
- Safari failed 2 of 3 runs with `canary drift 66.7 percent exceeds 10`. Records showed `canary: {cell: "canvas-first-render-n10-canaryx1000", startP50: 3, endP50: 5}` (Safari, `timerPrecision` 1 ms). Firefox sat at `startP50: 9, endP50: 9`. The runner logged `warn: canary batch duration 3.00ms < 20 * timerPrecision (1ms)`.
- Cause: canary paragraph count followed the smallest matrix N (`n10`), and `runBulkCanary` only doubled the batch while p50 rounded to 0, not until p50 cleared `20 × timerPrecisionMs`. A 2 ms change on a ~3 ms wall is a 67% drift. An earlier pilot with N ≥ 1000 took about 1 s and drift was ~2%.

Fix (AXV-765): grow the canary batch (cap 262144) until p50 ≥ `max(50 ms, 20 × timerPrecisionMs)`; reuse that batch for the end canary on a fresh page; fail clearly if the max batch still cannot reach the floor. Drift threshold stays 10%.

---

## Stage note - Exp 02 canary primer AXV-767 (2026-12-10)

Diagnosis on a real consumer Mac mini M4 (Safari 27.0.1, main `3364db6`, canary batch 16000):

- Canary-only runs (about 4 s, no workload between bookends) already drifted 4.7–6.3%. Full N without dom-thrashed: 9.4%. Canvas+pretext only: 6.3%. Heavy cells and thermal warnings were not the cause.
- Probe: the first full canary measurement on a fresh page (one `measureAtBatch` of `iterations` samples) took about 64–70 ms and was noisy. The second measurement on the same page took about 51 ms with about 1% spread. Raising warmup to 60 iterations did not help.
- Conclusion: start and end canaries were both landing on the slow first-call regime. The WebKit mechanism is unknown; treat it as a procedure artifact, not machine load. Chrome and Firefox drift on `exp02-matrix-20261210` was lower; the primer should help or stay neutral there.

Fix (AXV-767): on each fresh canary page, discard one full canary measurement (primer), then measure the second call. Calibrate the start batch on that primed reading, with preferred headroom near 75 ms so Safari's steady-state ~51 ms at batch 16000 steps to about batch 32000 (~100 ms) without a browser-specific hardcode and without flipping to 64000 when noise sits near 100 ms. Open a fresh page before main so estimate/timed cells do not inherit canary page state (Safari could hang in `estimateBulkBudgets` when `requestIdleCallback` had no timeout). Record optional `primerCalls` / primer p50 fields on the run canary object. Drift limit stays 10%. Committed matrix `exp02-matrix-20261210` stays valid.
