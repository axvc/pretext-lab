# Experiment log

Append-only. Newest entry on top. An entry is never edited; a correction is a new entry that refers to the old one.
Add entries with `pnpm results:log`, not by hand.

<!-- entries: newest first, never edited; a correction is a new entry -->

## 2026-12-14 04:50 MSK - AXV-629 Safari warm cache mini-study N=1000 on main 6aeb4b2 (campaign exp02-cache-warm-safari-20261214)
- Goal: Replace the rejected 2026-12-13 Safari warm runs as the Safari warm data for AXV-629 after the AXV-767 fresh-session end-canary fix.
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Safari 27.0.1. Headed stock Safari. Production build of main 6aeb4b2 (gitDirty false), seed 20261213 matching Chrome/Firefox warm runs, cacheState=warm, n=1000, first-render and re-layout, strategies dom-batched/dom-thrashed/canvas/pretext, --repeats 1. Idle gate passed. End canary uses a fresh WebDriver session (notes endCanary=fresh-session).
- Runs: 2 (6739 accepted, 222a accepted)
- Result: 2 of 2 runs accepted. Canary drift: 6739 +4.05 percent (987.5 to 1027.5 ms), 222a +1.08 percent (1014 to 1025 ms), both under the 10 percent gate.
- Anomalies: None on these runs. Earlier Safari warm attempts 0e8d (+19.4 percent) and 439e (+21.9 percent) in campaign exp02-cache-warm-20261213 remain rejected evidence and are not rewritten.
- Decision: Accept both Safari warm runs as the Safari warm data for AXV-629. Keep the 2026-12-13 rejected Safari warm records unchanged.
- Next: Run pnpm results:cache-compare for cold exp02-cache-cold-20261213 against Chrome/Firefox warm and against this Safari warm campaign; then draft the AXV-629 write-up with all three browsers.


## 2026-12-13 15:01 MSK - Exp 01 Pretext 1.0.0 addendum on main 0c593b4f (campaign exp01-addendum-20261213)
- Goal: Re-measure Experiment 01 single-call cells on Pretext 1.0.0 (AXV-747) so the May 2026 0.0.6 numbers stay comparable.
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 158.0.8127.109, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed, idle gate passed. Production build 0c593b4f, Pretext 1.0.0, self-hosted Inter 4.1 resolved, seed 20261213, lengths 10/100/1000/5000, 60s cell budget with --allow-truncation.
- Runs: 10 (5b02 accepted, fc49 accepted, e491 accepted, ffa1 accepted, 6b66 accepted, 7619 accepted, 4e3a accepted, c010 accepted, 3817 accepted, 8f6f rejected)
- Result: 9 of 10 runs accepted (3 Chrome, 3 Firefox, 3 Safari). Chrome Pretext layout p50 at 5000 chars is 1.6 us vs May 7.3 us (~4.6x). Canvas 5000 stayed near May (35.6 vs 35.8 us) while DOM 5000 slowed ~20% (278.4 vs 232.75 us).
- Anomalies: Chrome run 8f6f rejected for canvas-5000 canary drift +13.91% (37.7 to 43.0 us). Replaced by clean repeat 3817 (-3.54% drift). DOM-5000 truncated on all browsers (n about 185-795). Campaign verdict marks Exp 01 microsecond cells below-resolution against the 20 ms timer-floor rule; Chrome inter-run CV checked directly (Canvas 5000 0.46%, DOM 5000 0.66%, Pretext 5000 5.66%, max 12.86% on Pretext 1000).
- Decision: Accept 9 runs. Keep 8f6f as rejected evidence. Draft dated addendum on the Exp 01 page; do not rewrite May 2026 body.
- Next: Publish addendum only with explicit consent. Separate issue owns the below-resolution threshold for Exp 01 cells.


## 2026-12-13 09:36 MSK - AXV-629 warm cache mini-study N=1000 on main c38ff7f (campaign exp02-cache-warm-20261213)
- Goal: Measure warm-cache bulk cells at N=1000 for all four strategies and both scenarios across Safari, Chrome, and Firefox (AXV-629).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Safari 27.0.1, Chrome 158.0.8127.109, Firefox 161.0.1. Headed stock browsers. Production build of main c38ff7f, seed 20261213, cacheState=warm, n=1000, first-render and re-layout. Idle gate passed for all runs. Chrome auto-updated from .108 (cold campaign) to .109 between campaigns.
- Runs: 4 (22b9 accepted, 7027 accepted, 0e8d rejected, 439e rejected)
- Result: 2 of 4 runs accepted (Chrome, Firefox). Both Safari warm attempts rejected for end-of-run canary drift above 10 percent.
- Anomalies: Safari warm canary drift +19.4 percent (0e8d) and +21.9 percent on retry (439e), both rejected. Linked to AXV-767. Chrome warm canary drift -5.2 percent (accepted). Firefox warm canary drift -1.0 percent (accepted).
- Decision: Accept Chrome and Firefox warm runs. Keep both Safari warm runs as rejected evidence; do not invent a Safari warm row.
- Next: Run pnpm results:cache-compare for cold vs warm; Safari warm remains missing until AXV-767 clarifies drift.


## 2026-12-13 09:36 MSK - AXV-629 cold cache mini-study N=1000 on main c38ff7f (campaign exp02-cache-cold-20261213)
- Goal: Measure cold-cache bulk cells at N=1000 for all four strategies and both scenarios across Safari, Chrome, and Firefox (AXV-629).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Safari 27.0.1, Chrome 158.0.8127.108, Firefox 161.0.1. Headed stock browsers. Production build of main c38ff7f, seed 20261213, cacheState=cold, n=1000, first-render and re-layout, strategies dom-batched/dom-thrashed/canvas/pretext. Idle gate passed for all runs.
- Runs: 3 (c1db accepted, 0a4d accepted, f448 accepted)
- Result: 3 of 3 runs accepted. Canary drift: Safari -0.3 percent, Chrome +0.5 percent, Firefox -0.3 percent (limit 10).
- Anomalies: None. Cold Safari canary stayed within the 10 percent gate.
- Decision: Accept all 3 cold runs.
- Next: Pair with exp02-cache-warm-20261213 via pnpm results:cache-compare.


## 2026-12-10 07:36 MSK - Exp 02 bulk matrix on main 7882826 (campaign exp02-matrix-20261210)
- Goal: Full bulk matrix (3 browsers, 3 repeats) with the canary timer resolution floor from AXV-765.
- Setup: Mac mini M4, macOS 27.0.1, Safari 27.0.1, Chrome 158, Firefox 161. Production build of main 7882826, seed 526, warm cache, n 10 to 10000, first-render and re-layout. Idle gate passed for all runs.
- Runs: 9 (acd9 accepted, 7125 accepted, 1d4e accepted, 2726 accepted, e8eb accepted, 8793 accepted, 5838 accepted, eae0 accepted, 3727 accepted)
- Result: 9 of 9 runs accepted. Canary drift: Chrome 0.16 to 0.32 percent, Firefox 0.71 to 6.06 percent, Safari 6.15 to 9.09 percent (limit 10). Campaign CV check passes at 15 percent per browser. The previous campaign exp02-matrix-20261209 on f49d12c had 2 of 3 Safari runs at 66.7 percent canary drift and was not committed.
- Anomalies: Safari canary batch doubled from 1000 to 16000 to clear the 50 ms floor (cap is 262144), and the end canary was slower than the start in all three Safari runs (65 to 69, 66 to 72, 65 to 69 ms). Safari and Firefox timers have a 1 ms step, so many small cells are below-resolution and are skipped by the CV gate. Did-not-converge cells: dom-thrashed re-layout n5000 (Chrome n=0, Firefox n=27, Safari n=13) and n10000 (Chrome n=0, Firefox n=3, Safari n=0); Chrome dom-batched first-render n10000 (n=67, timed budget) and re-layout n10000 (n about 450, wall cap); Firefox dom-thrashed first-render n10000 (n=51 in 1 of 3 runs).
- Decision: Accept all 9 runs.
- Next: Write-up of the amortization curve from these records.

