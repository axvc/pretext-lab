# results/

Single home for measured data: Experiment 01 addendum, calibration runs, Experiment 02, and Experiment 04 streaming matrix runs. There is no second copy of the numbers anywhere else in the repo.

```
results/
  README.md            this file
  index.jsonl          one line per committed run, append-only
  EXPERIMENT_LOG.md    human-readable log, newest on top, append-only
  runs/<experiment>/   one JSON file per run: <runId>.json
  campaigns/           optional committed campaign manifests from bench:run
  idle-gate-failed/    optional committed idle-gate failure evidence (not run records)
  local/               gitignored: candidates, smoke and exploratory output, Playwright reports
```

## Record

A file in `runs/` is a `RunRecord` (schema version 1, `src/lib/results/schema.ts`). It wraps the browser-side `PageRunRecord` from `src/lib/bench/record.ts` in `page` and adds `host` (machine, OS, browser version, DevTools state, idle gate, font), `build` (git SHA, dirty flag, build mode, Pretext version), `canary`, `kind`, `status` and `notes`. Samples are per-batch means in ms; `batchSize` says how many calls each sample averages. `host.font` records the self-hosted Inter face (`requested`, `resolved`, `source`, `version`, `sha256`, probe `widths`); older files with only `requested`/`resolved` still parse. Bulk cells may include optional `stopReason` (`timed-budget` / `wall-cap`, AXV-764); older records without it still pass `results:check`. Heavy `dom-thrashed` re-layout cells can report `nSamples: 0` with `stopReason: "wall-cap"` when preflight (establish + warmup + estimate, each with an equal-cost restore) exceeds the 60 s cell wall before the first timed sample; that is expected. See `docs/agents/benchmarking.md`. Bulk canary `cell` embeds the settled batch (`…-canaryxN`); the runner grows that batch until p50 is at least `max(50 ms, 20 × timerPrecisionMs)` (AXV-765) and keeps the 10% start/end drift rule unchanged.

- `kind`: `smoke`, `benchmark`, `calibration`, `exploratory`. A `benchmark` record must come from a production build with DevTools closed and a passed idle gate. Only `benchmark` and `calibration` runs can be accepted.
- `status`: `accepted` or `rejected` in `runs/`. `candidate` exists only in `local/`. Merging the results PR is the acceptance.
- The folder is validated as an Astro content collection (`runs`). An invalid file fails `pnpm build` and `pnpm check`.
- Percentiles: `summary` stores only reportable percentiles (p95 at n≥100, p99 at n≥500; truncated cells keep p50 only). The Zod schema rejects records that keep p95/p99 below those thresholds. The same rule lives in `src/lib/results/policy.ts` (`reportable()` / `policySummary()`). Tables and figures must use `reportable()`, not assume every summary key is present.
- Figures read these committed records directly (see `src/lib/figures/load-exp02.ts`). First-render amortized cost per paragraph is computed at build time as `(prepareMs + summary.p50) / N`; it is not stored in the record.
- Bulk `cacheState` (`cold` | `warm`, AXV-629) is optional on older records and always written by the current harness. Compare cold vs warm campaigns at N=1000 with `pnpm results:cache-compare` after the Mac mini runs are committed (no fabricated numbers).

## Public repo rules

Everything under `runs/` is public. Use a generic machine label ("Mac mini M4"), never a hostname, user name or network address. `build.url` is limited to localhost and project hosts by the schema.

## Workflow

```bash
# 1. Get a record into results/local/
#    - from the runner: it writes a RunRecord (AXV-753), skip to step 2
#    - by hand: open the page with ?export=1, run, [ Download JSON ], then wrap it
pnpm results:wrap export.json --machine "Mac mini M4" --os "macOS 26.3" --browser-version 26.3 \
  --build-mode prod --kind benchmark --devtools closed --idle-gate passed --campaign exp01-addendum-2026-12 \
  --font-resolved true --canary-cell pretext-100 --canary-start 0.0020 --canary-end 0.0020
# Run wrap from the checkout that built the page: git SHA and dirty flag are read from the working tree.
# Use --git-sha <full-40-char-sha> when wrapping an export built from a different checkout.
# The SHA must exist in this repo (`git cat-file -e <sha>^{commit}`); the record then sets build.gitShaOverridden.

# 2. Check acceptance
pnpm results:check results/local/<runId>.json

# 3. Commit it (or store it as rejected, with a reason)
pnpm results:add results/local/<runId>.json
pnpm results:add results/local/<runId>.json --reject --reason "canary drift 14 percent"

# 4. Log, verify, compare
pnpm results:log --title "Exp 01 addendum, Safari" --campaign exp01-addendum-2026-12 --result "..."
pnpm results:check                                  # structure of everything committed
pnpm results:check --campaign exp01-addendum-2026-12   # adds the between-run CV check
pnpm results:compare --campaign exp01-addendum-2026-12
pnpm results:compare --baseline a.json --baseline b.json --baseline c.json --candidate d.json --candidate e.json --candidate f.json
```

Campaign CV (`results:check --campaign` / `results:compare --campaign`) groups cells by `host.browser.name` and cell key. Engines are never pooled. Each browser needs at least three accepted runs. A cell whose median of per-run p50s is below `20 × timerPrecisionMs` (`BELOW_RESOLUTION_FACTOR` in `policy.ts`) is reported as `below-resolution` and skipped for the 15 percent gate. Cells with no summary (for example `didNotConverge`) are reported as `excluded`, not dropped silently. The campaign passes only when every non-excluded, non-below-resolution cell per browser is within 15 percent CV.

Records are never edited or overwritten. A wrong record is rejected in a new entry and explained in the log.

Agent procedure: check, add, log, open a PR on `results/<campaignId>`, never merge.
