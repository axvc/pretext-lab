# Benchmarking (Mac mini runner)

## Purpose and tiers

This lab has two automation tiers. **Tier A** is Playwright smoke (`pnpm e2e*`) — page loads, the Exp 01 runner, and the automation API. It never produces publishable timings, and Playwright WebKit is never a Safari proxy. **Tier B** is this Mac bench runner (`pnpm bench:*`): headed stock Chrome, stock Firefox, and real Safari on a real consumer Mac mini M4, driven through WebdriverIO, writing Zod-validatable run records into `results/local/`. Only Tier B on that machine may become published numbers.

## One-time setup on the Mac mini

1. Stock browsers installed: Chrome, Firefox, Safari (the versions the campaign will report).
2. Enable Safari automation once: `safaridriver --enable`.
3. Fresh git checkout of the branch. Do **not** use a working tree where `scripts/` is git-excluded or otherwise incomplete — the runner lives under `scripts/bench/`.
4. `pnpm install`, Node from `.nvmrc`.
5. `pnpm bench:drivers` — installs chromedriver (matching stock Chrome) and geckodriver **0.37.1** into `~/.cache/pretext-lab/drivers`. Idempotent; preflight itself never downloads.

## Command sequence

```bash
pnpm bench:build
pnpm bench:drivers
pnpm bench:preflight -- --kind benchmark --browsers chrome,firefox,safari
pnpm bench:run -- --experiment 01-single-measurement --browsers safari,chrome,firefox \
  --repeats 5 --lengths 1000,5000 --campaign <campaign-id> --kind benchmark --seed <n>
# inspect results/local/<runId>.json
pnpm results:check results/local/<runId>.json
pnpm results:add results/local/<runId>.json   # only after human acceptance
pnpm results:log
# then open a PR that commits promoted results — never raw spike JSON
```

`pnpm bench:preview` serves `dist-bench` on `127.0.0.1:4321` with `--strictPort` (a busy port fails fast instead of falling through). The runner starts preview itself, pipes stderr, aborts if the process exits, and checks that the served `/bench-build.json` matches the local `dist-bench` marker before any browser launches. Preflight also refuses when port 4321 is already in use. You usually do not need to start preview by hand; if a stale server is left over, stop it (`astro preview stop` or free the port) before `bench:run`.

For smoke campaigns prefer `--lengths 1000,5000` (not `10,100`): Firefox and Safari have 1 ms timer resolution, so tiny lengths often yield p50 = 0. After the campaign the runner reports leftover **runner-spawned** drivers, Safari automation windows, or `pretext-bench-ff-*` / `pretext-bench-chrome-*` profile sessions (diffed against a pre-campaign PID snapshot), not every browser that happens to be open.

### Duration budget and truncation

`--max-duration-ms` is a **per-cell** timed-loop budget. One sample is a batch (default 1000 ops), so a slow cell can burn hundreds of milliseconds per sample. After Inter became self-hosted, a DOM-5000 sample is about 270–320 ms in Chrome/Firefox; with a 5 s budget that fits only ~16–19 samples.

**How cost is estimated.** Warmup (and a dedicated estimate probe when warmup is shorter than `batchSize`) times **whole batches** of `batchSize` ops, not single ops. That keeps the estimate above timer resolution (1 ms on Firefox/Safari; ~0.1 ms on Chrome). Single-op medians can round to 0 and must not be used. `--sample-cost-ms key=ms` (`dom-5000=270,canvas-5000=40`) still overrides the estimate for planning.

**When the warning appears.** The Mac runner calls `window.__bench.estimateBudgets` first, logs every budget warning in the Node run log, then starts timed samples. In-page, `onBudget` fires after the estimate and before that cell's timed loop. A non-positive or missing estimate is **cannot verify** (same policy as truncation).

**Refusal scope.** For `kind=benchmark` or `calibration` without `--allow-truncation`, if any planned cell would truncate or cannot be verified, the slot aborts **before any timed samples**. Smoke and exploratory allow truncation/unverified costs by default.

Short Mac mini smoke (expect DOM-5000 truncation at a 5 s cell budget):

```bash
pnpm bench:run -- --kind smoke --browsers chrome,firefox,safari \
  --repeats 1 --lengths 1000,5000 --warmup 50 --iterations 50 \
  --max-duration-ms 5000 --allow-truncation --campaign smoke-<id>
```

To plan without relying on in-browser estimate alone:

```bash
pnpm bench:run -- --kind benchmark --sample-cost-ms dom-5000=320,dom-1000=65 \
  --iterations 1000 --max-duration-ms 60000 ...
# or accept truncation / unverified costs explicitly:
pnpm bench:run -- --kind benchmark --allow-truncation --max-duration-ms 5000 ...
```

Leftover cleanup matches runner-spawned Chrome via `--user-data-dir=…/pretext-bench-chrome-*` (same prefix the launcher uses), Firefox `pretext-bench-ff-*` profiles, drivers, and Safari `--automation`.

## Idle windows

Preflight and each slot re-check an idle gate before a publishable run. Default rules:

- `loadavg1 < 4`
- power source is AC
- other-process CPU below 20% of the machine: sum of `ps` `%cpu` for non-bench processes, divided by host core count
- thermal nominal (not throttled)
- HID idle time at least 120 s

Bench process names (node, the browser under test, its driver, `caffeinate`) stay excluded from the CPU sum. Safari also excludes `com.apple.WebKit.*` helpers; Chrome also excludes `Google Chrome Helper*`. System UI (including WindowServer) and other apps (including Grok Bot) stay included. If host core count is missing or not positive, the gate fails instead of guessing a quieter machine.

Each slot waits for a quiet host before launching the browser. After the page is ready the runner samples again for the stored `host.idleGate`. A failed stored gate records `failures` and `otherCpuMachinePct` in the run JSON. Process names (`otherCpuProcesses`) stay in-memory for console diagnosis only and are never written to public run records (`results:add` strips them; the schema rejects them). If the pre-launch gate passed and the first post-launch sample fails only on other CPU (Safari launch spike), the runner settles briefly and stores a later post-launch sample that passes. If every post-launch sample stays failed, the slot stays failed with that evidence; the pre-launch pass is never substituted. A rejected `kind=benchmark` slot still writes that evidence under `results/local/` for later inspection.

Use a quiet window: leave the machine alone and keep it plugged in. Do not open DevTools, do not start other browsers, do not touch the keyboard or mouse during a campaign.

`pnpm bench:run` already spawns `caffeinate -dimsu -w <runner pid>` on macOS so sleep assertions cannot outlive the runner. Per `caffeinate(8)`: `-d`/`-i`/`-m`/`-s` last until that wait ends; `-u` turns the display on if it is off, but without `-t` the `UserIsActive` assertion defaults to a 5 second timeout. Whether `-u` resets `HIDIdleTime` enough to fail `hidIdleSec >= 120` on later idle-gate samples is not verified on the Mac mini. If `caffeinate` fails to start or exits early, the run log warns. Preflight does not detect "display already off": stock CLI checks are unreliable on Apple Silicon without a compiled helper, and this environment could not verify one. On 2026-12-22, some Safari stream/bulk smokes still hit page-step timeouts while this same `caffeinate` call was in use; a display-off cause is unproven.

DevTools safety relies on runner-launched sessions only: preflight refuses when a target browser is already running, and the runner never passes DevTools-open flags.

## Firefox launch notes

Firefox cannot be spawned as a child of a remote shell (profile errors, then “Failed to read marionette port”). The runner launches it detached via LaunchServices:

```bash
open -n -a Firefox --args -marionette -no-remote -profile <fresh dir>
```

The fresh profile’s `user.js` sets `marionette.port` to **2828**, and disables app updates (`app.update.disabledForTesting`, `app.update.auto`). After TCP `127.0.0.1:2828` accepts connections, geckodriver attaches with `--connect-existing --marionette-port 2828`. Teardown deletes the session, stops geckodriver, terminates only Firefox processes whose command line contains that profile dir, then removes the profile dir (only under `os.tmpdir()/pretext-bench-ff-*`).

## Safari notes

One `safaridriver` session at a time; the automation window is headed — there is no headless Safari. Timer resolution is 1 ms; `crossOriginIsolated` is false. Record `page.env` as the page reports it. Prefer a canary cell whose batch lasts at least 20 timer resolutions (default canary: `canvas-5000`).

**Warm bulk end canary (AXV-767).** On Safari 27.0.1, Canvas pre-warm inside a warm-mode bulk run left WebContent in a state where the end canary was a flat +18% to +26% slower than the start canary (same batch, fresh page). DOM-only and Pretext-only pre-warm did not reproduce it; Canvas-only and Canvas+Pretext did. The Mac runner therefore relaunches a fresh Safari WebDriver session immediately before the bulk end canary (about 3 s overhead; probe verification drifted +1.5% with fully warm cells). `preWarmBulkStrategy` and the 10% canary drift gate stay unchanged. Chrome and Firefox still use a fresh page only. Runs that took this path append `endCanary=fresh-session` to `notes`.

**Canary paragraph floor (AXV-811).** With canary N=10 and a large grown batch, Safari can show a mid-run step in batch wall time. After the AXV-767 session relaunch, the end canary starts at the locked batch without the grow path, so more samples can land on the lower level and report false drift (about -22% to -25%). Bulk and stream canaries therefore use N=`max(100, min(--n))` (stream: fixed 100). Drift thresholds and idle-gate rules are unchanged. Do not compare canary p50 across this floor change.

## WebdriverIO note

The runner pins `webdriverio@10.2.0`. v10 removed `browser.executeAsync`; long page calls use `browser.execute(async () => …)` and return a promise. Session `script` timeout and `bidiResponseTimeout` are both raised to the campaign deadline. `connectionRetryCount` stays `0` so a timed-out HTTP call cannot re-execute the benchmark.

## Font gate

Bench and experiment pages load a self-hosted static Inter Regular (rsms/inter 4.1, SHA pinned in `src/lib/bench/font.ts`). Before timing, the page harness awaits `document.fonts.load(BENCH_FONT, sample)` and verifies resolution with a canvas width probe (Inter must differ from serif/sans/mono); `document.fonts.check` alone is not enough. Otherwise the run is font-unresolved. The Mac runner writes structured `host.font` (`requested`, `resolved`, `source`, `version`, `sha256`, `widths`). For `kind=benchmark`, `font.resolved !== true` fails `evaluateAcceptance` / `results:check` with no notes bypass. Calibration keeps the older notes-based warning/fail path. When `font.sha256` is present it must match the pinned constant.

## Headed only for publication

Published numbers are headed only. Headless is allowed only as an internal proxy (within about 1.3 percent in the spike). A record with `host.browser.headless === true` is never accepted (`evaluateAcceptance`).

DevTools closed/open is a **heuristic** (outer−inner window deltas before and after the run). Treat “closed” as evidence only when both readings are stable and no target browser process pre-existed. When unsure, the record gets `devtools: "unknown"` and must not be published as a benchmark.

## What the agent must not publish or commit

- Playwright WebKit (or any Linux browser) as Safari or as a published number
- Any number from the cloud box or CI
- Raw spike JSON, smoke JSON, or anything under `results/local/` (gitignored — keep it that way)
- Truncated cells with p95 or p99 presented as reportable
- Runs with a failed idle gate, `devtools: "unknown"` / `"open"`, or a non-prod build
- Chrome for Testing instead of stock Chrome
- Driver binaries or Firefox profile directories

Percentile policy lives in `src/lib/results/policy.ts`: p95 only at n≥100, p99 only at n≥500, truncated cells get p50 only. Run records must not store disallowed percentiles (`policySummary` at creation; Zod refinement on parse). Do not duplicate those constants.

## Bulk mode (Exp 02 harness)

The single-text Strategy (`prepareForText` → `measure`) stays as it is for Exp 01. Bulk uses a separate interface:

```ts
prepareForTexts(texts, { font?, scenario? }) → { prepareMs, measureAll(widthPx): number[] }
```

`scenario` is required for DOM series so first-render and re-layout attach differently. Cache cold/warm is owned by the session, not by the strategy opts.

Four series: `dom-batched`, `dom-thrashed`, `canvas`, `pretext`.

### What each series does

| Series | first-render sample | re-layout sample |
| --- | --- | --- |
| `dom-batched` | Append one container holding all N nodes, read every `offsetHeight`, remove. Child widths are `100%` (set once in prepare). One container width write per sample. | Untimed establish attaches at 600px and leaves it attached. Timed sample writes container width 600→480 once, then reads all heights. `afterSample` restores 480→600 while attached. |
| `dom-thrashed` | Per paragraph: set width, append, read `offsetHeight`, remove (N forced synchronous layouts). | Establish attaches all N and leaves them attached. Timed sample: per paragraph, write width to 480 then read height. Restore in `afterSample`. |
| `canvas` | One `CanvasRenderingContext2D` and one shared word-width `Map` for the cell. Prepare measures each distinct word once across all N paragraphs. `measureAll` greedy-wraps with `wrapWordList` (same semantics as Exp 01 `wrapWords`). | Same wrap pass at 480 using the already-filled cache. |
| `pretext` | `prepare()` per paragraph into a handle array (timed as `prepareMs` only). `measureAll` calls `layout(handle, width, lineHeight)` per handle. | Same handles; only `layout` at 480. Handles are never recreated during measure. |

### Parameters

| Parameter | Meaning |
| --- | --- |
| `N` (`paragraphCounts`) | Paragraphs from `bulkFixture` (deterministic by seed; vocabulary pinned to max N by default) |
| `scenario` | `first-render` or `re-layout` (see below) |
| `strategy` | One of the four series |
| `width` / `reLayoutWidthPx` | Defaults 600 / 480 |
| `identical` | Default `false` (distinct paragraphs). `true` is the control: N copies of one paragraph. Recorded in fixture ids and params. |
| `cacheState` | `cold` (default) or `warm`. See cache lifetime below. |

### Scenarios

- **first-render.** `prepareForTexts` runs once per cell, outside the timed loop, and is recorded in `prepareMs`. Each timed sample is `measureAll(600)` on that prepared state. The AXV-526 phrase "prepare and measure" maps to `prepareMs` plus the timed measure. Amortized cost per paragraph is computed later as `(prepareMs + p50) / N`.
- **re-layout.** State is established at 600px once (untimed `measureAll(600)`). Each timed sample is only `measureAll(480)`. Restoring width to 600 happens outside the sample timer via `afterSample`, so the 480→600 reset is not charged to the sample.

### Cache lifetime and `cacheState` (AXV-629)

Recorded on page `config.cacheState` and each cell. Optional in the Zod schema so older committed runs without the field still parse.

| Mode | Pretext | Canvas | DOM |
| --- | --- | --- | --- |
| **cold** | `clearCache()` immediately before timed `prepareForTexts`. No warming pass. | Brand-new empty `Map` per prepare. No warming pass. | No warming pass; Mac runner fresh page before main work. |
| **warm** | Untimed prepare + teardown (no `clearCache`) **before** timed prepare, so `segmentMetricCaches` is populated when `prepareMs` is measured. | Untimed prepare fills a session `Map`; timed prepare reuses it (no repeat `measureText` for cached words). | Untimed prepare + `measureAll(600)` + teardown before timed prepare, so font/layout caches on the tab are hot. |

Applied **per cell**, before that cell's prepare (including budget preflight). When preflight hands off prepared state, the timed pass does not clear or re-warm. Without a handoff, cold clears again before timed prepare; warm runs the untimed warming pass again before a fresh timed prepare.

**Why warm must pre-warm (not leave-alone):** a mini-study run opens a fresh `/bench/bulk` page and measures only `--n 1000`. With no prior cell, leave-alone warm would still see empty Pretext/Canvas/DOM caches on the first cell. Explicit pre-warm fixes that.

**Relation to `exp02-matrix-20261210`:** all nine committed matrix runs are labeled `cacheState: "warm"`. That campaign used leave-alone semantics across a multi-N sweep on one page (later N cells inherited Pretext/DOM warmth from earlier cells). The mini-study warm path is stricter: explicit pre-warm so a lone N=1000 cell on a fresh page is actually warm.

#### Cold vs warm mini-study at N=1000

Six publishable runs on the Mac mini M4: 3 browsers × `{cold,warm}`, each covering both scenarios and all four strategies at `N=1000` only.

```bash
pnpm bench:build && pnpm bench:drivers
pnpm bench:preflight -- --kind benchmark --browsers chrome,firefox,safari
pnpm bench:run -- --mode bulk --browsers chrome,firefox,safari \
  --n 1000 --scenarios first-render,re-layout --cache cold \
  --campaign exp02-cache-cold-YYYYMMDD --kind benchmark --seed <n>
pnpm bench:run -- --mode bulk --browsers chrome,firefox,safari \
  --n 1000 --scenarios first-render,re-layout --cache warm \
  --campaign exp02-cache-warm-YYYYMMDD --kind benchmark --seed <n>
# after commit:
pnpm results:cache-compare --cold-campaign exp02-cache-cold-YYYYMMDD \
  --warm-campaign exp02-cache-warm-YYYYMMDD
```

Do not fabricate timings on Linux/CI; only the consumer Mac mini M4 may produce these numbers.

### Sampling

- `batchSize` is always `1` (one sample = one pass over N paragraphs).
- Target depth comes from `chooseBulkSamplingTier(estimatedPassMs, budgetMs)` in `src/lib/bench/bulk-sampling.ts`: prefer ≥500 passes (p50/p95/p99) when they fit; else ≥100 (p50/p95); else whatever fits the budget. Cap sizing uses `floor(budget / (passMs * BULK_PASS_PLANNING_MARGIN))` with margin 1.05 so mean-above-p50 runs still finish the planned n inside the timed budget (AXV-766). The tier is chosen from measured pass cost and budget, not from N alone.
- Omit `iterations` / `maxDurationMs` on `runBulk` / `?auto=1&mode=bulk` so `planBulkSampling` decides. Passing them overrides the tier plan (recorded as `samplingTier: overridden:…`).
- `resolveBulkDurationBudget` raises `maxDurationMs` from N and estimated cost so large N is not clipped by the Exp 01 5 s default, then clamps to `BULK_NON_CONVERGENCE_MS` (30 s, AXV-758). Overrides may only lower that ceiling (smoke). AXV-757 warn / refuse still applies for unknown cost and for short smoke budgets that cannot fit the requested n. The `/bench/bulk` page defaults `allowTruncation` to `true` for smoke; Mac benchmark campaigns must pass `false`.

### Cell limits: timed 30 s + wall 60 s (AXV-758 / AXV-764)

AXV-523 requires that at large N a cell either finishes or honestly reports that it did not converge. AXV-764 splits that into two named limits:

- **`BULK_NON_CONVERGENCE_MS` (30 s)** applies to accumulated **timed** sample time (`totalTimedMs` / runBench `maxDurationMs`). Tier planning (`planBulkSampling` / `resolveBulkDurationBudget`) still uses this ceiling.
- **`BULK_CELL_WALL_CAP_MS` (60 s)** is a hard wall-clock cap that also covers untimed restore / establish / yield / preflight measure time for that cell.

- **What the wall cap includes.** Pre-timing measurement work (re-layout establish, estimate/warmup passes) and the timed sampling loop. When `allowTruncation: false` or `upfrontBudget: true`, measurement time spent on that cell during budget preflight is included in the same wall (carried as `preflightMeasuredWallMsByKey`). A caller-supplied `sampleCostMsByKey` that skipped measurement does not invent elapsed wall. `prepareForTexts` is outside the window. `afterSample` restore (re-layout 480→600) is outside each sample timer, so it is not charged to `samples` / `totalTimedMs`, but it still advances the **wall cap**. Restore must not burn the 30 s timed budget (pilot re-layout false DNC).
- **One re-layout establish.** Re-layout establishes 600px once inside the cell wall. When `allowTruncation: false` or `upfrontBudget: true`, that cell is estimated immediately before it is timed; the prepared state is handed to the timed pass so 600px is not established again. Only one cell's prepared state is live at a time (torn down before the next cell). The timed sample remains one 600→480 change from the established 600px state. Cold/warm cache semantics stay: cold cleared before the preflight prepare that produced the handoff; the timed pass does not clear again on a handed-off cell. Public `estimateBulkSessionBudgets` still tears down after each cell.
- Estimate aborts further warmup once a single timed measure is ≥ 30 s or the cell wall (including restore) has already reached 60 s. It does not start another pass after the wall cap is gone. A single synchronous `measureAll` longer than 30 s still cannot be interrupted mid-call.
- Ordinary timed-loop `maxDurationMs` counts timed sample work only. Macrotask yields and afterSample restore do not spend that budget. A separate wall stop refuses new timed samples once the cell wall reaches 60 s.
- `didNotConverge: true` with `stopReason: "timed-budget" | "wall-cap"` when the matching limit stops the cell with fewer samples than planned (AXV-766: finishing the planned n is convergence even if `totalTimedMs` slightly exceeds 30 s). Short smoke budgets below 30 s that stop early stay ordinary `truncated` with `didNotConverge: false` and no `stopReason`. Older records without `stopReason` still parse.
- If the cell cannot start useful timed work under the cell limits: `didNotConverge: true`, `nSamples: 0`, `error.name: "DidNotConverge"`.
- **Heavy `dom-thrashed` re-layout at large N (n=0, wall-cap).** Expected, not a harness bug. Preflight runs an establish `measureAll(600)`, then estimate/warmup passes (default 5 warmup + 1 estimate). Each pass is a timed `measureAll(480)` plus an untimed restore `measureAll(600)` of equal cost for thrashed (`makeTimedPass`). At roughly 6–7 s per pass that preflight alone can exceed `BULK_CELL_WALL_CAP_MS` (60 s) before the first timed sample, so the cell emits n=0 with `stopReason: "wall-cap"`. Thrashed re-layout stays quadratic because N absolutely positioned nodes remain attached (`bulk-dom.ts`). Keep this behavior; document it when reading matrix anomalies.
- When `allowTruncation: false`, a cell-limit budget refusal records `didNotConverge` on that cell and continues the session. Unrelated AXV-757 refusals (genuine unknown sample cost, or a short override budget that cannot fit the requested n) abort before that cell's timed samples. Caller-supplied costs that hard-refuse are refused before any cell runs.
- Bulk timed loops set `yieldBetweenSamples` so each sample is followed by a macrotask gap. That makes a completed wall-cap stop observable to WebDriver.
- Percentile policy is unchanged: non-converged / truncated cells keep p50 only.

### Per-cell output

Each cell reports `n` (`nSamples` / `summary.n`), `prepareMs`, `layoutMs` (alias of timed `summary.p50` only), `totalTimedMs`, `perParagraphMs` (`p50 / N`), `cacheState`, `didNotConverge`, optional `stopReason` (`timed-budget` / `wall-cap`), and within-cell drift `(max - min) / p50`. That drift is not Exp 01 canary drift and not the cross-run coefficient of variation used for the ±15% acceptance check in AXV-526.

`prepareMs` and layout timings are never summed in the record. Amortized `(prepareMs + p50) / N` is a later analysis step, not a stored field.

### Automation

Internal page: `/bench/bulk`. Drive with `window.__bench.runBulk({ paragraphCounts, scenarios, strategies, identical, cacheState, ... })` or `?auto=1&mode=bulk&n=10&scenarios=first-render,re-layout&identical=1&cacheState=warm&...`. Budget preflight: `estimateBudgets` / `estimateBulkBudgets` (bulk cell keys). Exp 01 `window.__bench.run` is unchanged.

### Mac runner bulk mode (`pnpm bench:run -- --mode bulk`)

Exp 01 stays the default (`--mode single`, opens `/experiments/01-single-measurement`, same flags and record shape). Bulk mode opens `/bench/bulk`, calls `window.__bench.runBulk`, and writes the same Zod run-record wrapper into `results/local/` (bulk series, `prepareMs`, `didNotConverge`, scenarios). Benchmark campaigns still refuse failed idle gate, dirty tree, DevTools not confirmed closed, and unresolved font. They pass `allowTruncation: false` (smoke / exploratory still allow truncation by default).

```bash
pnpm bench:build
pnpm bench:drivers
pnpm bench:preflight -- --kind benchmark --browsers chrome,firefox,safari
pnpm bench:run -- --mode bulk --browsers safari,chrome,firefox \
  --n 10,100 --scenarios first-render,re-layout \
  --campaign <campaign-id> --kind benchmark --seed <n>
# inspect results/local/<runId>.json
pnpm results:check results/local/<runId>.json
```

Bulk CLI notes:

| Flag | Bulk default | Notes |
| --- | --- | --- |
| `--mode bulk` | (required for bulk) | Opens `/bench/bulk` |
| `--n` / `--paragraph-counts` | `10,100` | Distinct fixture N values |
| `--scenarios` | `first-render,re-layout` | |
| `--strategies` | all four bulk series | `dom-batched,dom-thrashed,canvas,pretext` |
| `--warmup` | `5` | |
| `--iterations` / `--max-duration-ms` | omitted | Omit so `planBulkSampling` decides; passing either overrides |
| `--identical` | `false` | Control corpus: N copies of one paragraph |
| `--cache` / `--cache-state` | `cold` | AXV-629 cold vs warm. `--cache` is the short form; both accept `cold\|warm`. Omit → cold. Warm runs an untimed pre-warm before timed prepare (required for single-N fresh-page runs). |
| `--allow-truncation` | off for benchmark | Required only when you want to proceed with unverified / short budgets |
| `--sample-cost-ms` | unset | Intentional per-cell overrides only. The runner may estimate up front to log warnings or refuse a hard budget; it does not copy those estimates into `runBulk`, so per-cell preflight, re-layout handoff, and the wall cap stay inside the page session. |

Bulk canary uses `window.__bench.runBulkCanary`, not a timed bulk cell. It times the wall of `canaryBatchSize` (default 1000, doubles up to 262144) canvas `measureAll` calls at N=`max(100, min(--n))` until canary p50 is at least `max(50 ms, 20 × timerPrecisionMs)` (AXV-765, AXV-811). The paragraph-count floor of 100 avoids a Safari mid-run batch-time step seen at N=10 with large batches: after a fresh end-canary session, samples can land on a different timing level than the start canary and look like false drift (about -22% to -25% on a Mac mini M4 / Safari 27.0.1). At N=100 that step was not observed. Canary p50 and cell ids are not comparable across this floor change; older committed runs may still show `n10` canary cells and remain valid. The batch growth itself still keeps start/end walls well above Firefox/Safari 1 ms timers and Chrome ~0.1 ms timers, where a single `canvas-first-render-n10` sample rounds to 0 and a 2 ms tick on a ~3 ms wall reads as ~67% drift. The chosen batch is recorded in the cell id (for example `canvas-first-render-n100-canaryx2000`) and reused exactly for the end canary. If the max batch still cannot reach the floor, the run fails instead of reporting sub-resolution drift. **Start canary, main work, and end canary each run after a fresh navigation to `/bench/bulk` and a font probe** (AXV-764 / AXV-767) so end drift measures the machine, not leftover page state, and so budget estimate does not inherit canary page state. On Safari bulk only, the end canary additionally runs in a freshly relaunched WebDriver session (AXV-767; see Safari notes) so Canvas pre-warm does not inflate end-canary p50; Chrome and Firefox keep the fresh-page path. Between cells, `waitForIdle` uses `requestIdleCallback` with a timeout (and a `setTimeout` fallback) so Safari cannot hang forever awaiting idle time. The Mac runner also applies a labeled page-step timeout around `estimateBulkBudgets` and `runBulk`. Timed bulk measurement samples stay `batchSize: 1` (AXV-522). Exp 01 still uses `canvas-5000`. Do not publish numbers from this cloud box or Playwright WebKit.

## Stream mode (Exp 04 harness)

Streaming chat layouts use a separate `/bench/stream` page and `window.__bench.runStream`. One cell is one pass over an N-token stream; each timed sample is the cost of appending one token and recomputing the bubble height (`batchSize: 1`). Series are `dom`, `canvas`, and `pretext` (same labels as Exp 01 single-text).

### Mac runner stream mode (`pnpm bench:run -- --mode stream`)

Opens `/bench/stream`, calls `runStream`, and writes the same Zod run-record wrapper into `results/local/`. Reuses Exp 02 canary bookends (`runBulkCanary` on the stream page at fixed N=`STREAM_CANARY_PARAGRAPH_COUNT` = 100, AXV-811) and the same idle-gate rules; process inventories stay console-only and never enter committed JSON. The stream canary N does not follow `--n` token counts. Canary p50 values from older N=10 stream smokes are not comparable to post-floor runs.

```bash
pnpm bench:build
pnpm bench:drivers
pnpm bench:preflight -- --kind smoke --browsers chrome,firefox,safari
pnpm bench:run -- --mode stream --kind smoke --browsers chrome,firefox,safari \
  --n 20 --strategies dom,canvas,pretext --chunk-mode bpe-like \
  --repeats 1 --allow-truncation --campaign smoke-stream-<id>
# inspect results/local/<runId>.json
pnpm results:check results/local/<runId>.json
pnpm results:add results/local/<runId>.json
pnpm results:log --title "Exp 04 stream smoke" --campaign smoke-stream-<id> --result "..."
```

Stream CLI notes:

| Flag | Stream default | Notes |
| --- | --- | --- |
| `--mode stream` | (required for stream) | Opens `/bench/stream` |
| `--n` | smoke `20`; benchmark `50,100` | Token counts |
| `--strategies` | `dom,canvas,pretext` | Stream series |
| `--chunk-mode` | `bpe-like` | Or `fixed` (equal-slice control) |
| `--fixed-chunk-size` | unset (harness default 4) | Fixed mode only |
| `--warmup` | `0` | |
| `--max-duration-ms` | omitted | Omit so `resolveStreamDurationBudget` decides (60 s wall) |
| `--allow-truncation` | off for benchmark | Smoke / exploratory allow truncation by default |

Campaign axes are browser × repeat (slots) with N × strategy cells inside each slot under one chunk mode. Do not publish numbers from this cloud box or Playwright WebKit.
