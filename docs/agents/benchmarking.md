# Benchmarking (Mac mini runner)

## Purpose and tiers

This lab has two automation tiers. **Tier A** is Playwright smoke (`pnpm e2e*`) — page loads, the Exp 01 runner, and the automation API. It never produces publishable timings, and Playwright WebKit is never a Safari proxy. **Tier B** is this Mac bench runner (`pnpm bench:*`): headed stock Chrome, stock Firefox, and real Safari on Artem's Mac mini M4, driven through WebdriverIO, writing Zod-validatable run records into `results/local/`. Only Tier B on that machine may become published numbers.

## One-time setup on the Mac mini

1. Stock browsers installed: Chrome, Firefox, Safari (the versions the campaign will report).
2. Enable Safari automation once: `safaridriver --enable`.
3. Install `chromedriver` whose **major** matches stock Chrome into `~/.cache/pretext-lab/drivers/chromedriver` (or pass `--chromedriver`). Preflight never auto-downloads.
4. Install `geckodriver` on `PATH` (or pass `--geckodriver`). Preflight never auto-downloads.
5. Fresh git checkout of the branch. Do **not** use a working tree where `scripts/` is git-excluded or otherwise incomplete — the runner lives under `scripts/bench/`.
6. `pnpm install`, Node from `.nvmrc`.

## Command sequence

```bash
pnpm bench:build
pnpm bench:preflight -- --kind benchmark --browsers chrome,firefox,safari
pnpm bench:run -- --experiment 01-single-measurement --browsers safari,chrome,firefox \
  --repeats 5 --campaign <campaign-id> --kind benchmark --seed <n>
# inspect results/local/<runId>.json
pnpm results:check results/local/<runId>.json
pnpm results:add results/local/<runId>.json   # only after human acceptance
pnpm results:log
# then open a PR that commits promoted results — never raw spike JSON
```

`pnpm bench:preview` serves `dist-bench` on `127.0.0.1:4321`. The runner starts preview itself; you usually do not need this by hand.

## Idle windows

Preflight and each slot re-check an idle gate: load average, AC power, other-process CPU, thermal nominal, and HID idle time (default ≥ 120 s). Ask Artem for a quiet window; leave the machine alone; keep it plugged in. Do not open DevTools, do not start other browsers, do not touch the keyboard or mouse during a campaign. `caffeinate -dimsu -w <pid>` is spawned so sleep cannot outlive the runner.

## Firefox launch notes

Firefox cannot be spawned as a child of a remote shell (profile errors, then “Failed to read marionette port”). The runner launches it detached via LaunchServices:

```bash
open -n -a Firefox --args -marionette -no-remote -profile <fresh dir>
```

The fresh profile’s `user.js` sets `marionette.port` to **2828**, and disables app updates (`app.update.disabledForTesting`, `app.update.auto`). After TCP `127.0.0.1:2828` accepts connections, geckodriver attaches with `--connect-existing --marionette-port 2828`. Teardown deletes the session, stops geckodriver, terminates only Firefox processes whose command line contains that profile dir, then removes the profile dir (only under `os.tmpdir()/pretext-bench-ff-*`).

## Safari notes

One `safaridriver` session at a time; the automation window is headed — there is no headless Safari. Timer resolution is 1 ms; `crossOriginIsolated` is false. Record `page.env` as the page reports it. Prefer a canary cell whose batch lasts at least 20 timer resolutions (default canary: `canvas-5000`).

## WebdriverIO note

The runner pins `webdriverio@10.2.0`. v10 removed `browser.executeAsync`; long page calls use `browser.execute(async () => …)` and return a promise. Session `script` timeout and `bidiResponseTimeout` are both raised to the campaign deadline. `connectionRetryCount` stays `0` so a timed-out HTTP call cannot re-execute the benchmark.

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

Percentile policy lives in `src/lib/results/policy.ts`: p95 only at n≥100, p99 only at n≥500, truncated cells get p50 only. Do not duplicate those constants.

## Report to Artem (Russian)

After a campaign, report briefly in Russian: campaign id, seed, which browsers finished, PASS/FAIL per run with the acceptance reasons, canary drift, any leftover processes or profile dirs, and the next suggested step (`results:check` / human review). Do not paste full raw JSON into chat or into Linear unless asked.
