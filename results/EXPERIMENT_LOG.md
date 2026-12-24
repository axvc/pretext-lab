# Experiment log

Append-only. Newest entry on top. An entry is never edited; a correction is a new entry that refers to the old one.
Add entries with `pnpm results:log`, not by hand.

<!-- entries: newest first, never edited; a correction is a new entry -->

## 2026-12-24 12:11 MSK - Exp 02 bulk-sweep warm Chrome retry on main 64d12dd (campaign exp02-bulk-sweep-warm-chrome-20261213)
- Goal: Complete the missing Chrome warm bulk-sweep cells for AXV-813 after the idle-gate failure on exp02-bulk-sweep-warm-20261213.
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 159.0.8154.113. Headed stock Chrome, DevTools closed, idle gate passed. Production build of main 64d12dd, Pretext 1.0.0, seed 20261213, --mode bulk-sweep --kind benchmark --cache warm --browsers chrome --n 1000,5000 --trials 25.
- Runs: 1 (3270 accepted)
- Result: 1 of 1 run accepted. Chrome warm break-even K: 6.73 at N=1000, 7.04 at N=5000 (Canvas prepare 28.40 ms vs Pretext prepare 76.20 ms at N=5000).
- Anomalies: None on this targeted campaign. Prior idle-gate failure remains under results/idle-gate-failed/.
- Decision: Accept the Chrome warm run. Together with the cold campaign and the Firefox/Safari warm campaign this completes the 12/12 published sweep matrix.
- Next: Ship Exp 02 addendum chart and prose; do not merge this PR from an agent.


## 2026-12-24 12:11 MSK - Exp 02 bulk-sweep warm matrix on main 64d12dd (campaign exp02-bulk-sweep-warm-20261213)
- Goal: Measure Pretext vs Canvas cumulative break-even K on warm cache for AXV-813 (Firefox and Safari; Chrome slot failed idle gate).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed. Production build of main 64d12dd, Pretext 1.0.0, seed 20261213, --mode bulk-sweep --kind benchmark --cache warm --n 1000,5000 --trials 25.
- Runs: 2 (6680 accepted, e126 accepted)
- Result: 2 of 3 browser slots accepted (Firefox, Safari). Warm break-even K: Firefox 7.10/7.00, Safari 7.25/8.67 (N=1000/N=5000).
- Anomalies: Chrome warm slot failed the host idle gate (loadavg1 5.35 >= 4). Evidence kept under results/idle-gate-failed/ and is not a run record. Chrome completed later in exp02-bulk-sweep-warm-chrome-20261213.
- Decision: Accept Firefox and Safari warm runs. Keep idle-gate failure evidence. Do not invent a Chrome warm row in this campaign.
- Next: Accept targeted Chrome warm campaign; publish Exp 02 addendum.


## 2026-12-24 12:11 MSK - Exp 02 bulk-sweep cold matrix on main 64d12dd (campaign exp02-bulk-sweep-cold-20261213)
- Goal: Measure Pretext vs Canvas cumulative prepare-plus-layout break-even K on cold cache for AXV-813 (N=1000 and N=5000, three browsers).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 159.0.8154.113, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed, idle gate passed. Production build of main 64d12dd (gitDirty false), Pretext 1.0.0, seed 20261213, --mode bulk-sweep --kind benchmark --cache cold --n 1000,5000 --trials 25.
- Runs: 3 (361c accepted, 5f81 accepted, a0dc accepted)
- Result: 3 of 3 runs accepted (one per browser). 12 cold cells covered (canvas/pretext x N=1000/5000).
- Anomalies: Safari cold N=1000 Canvas prepare was bimodal across 25 trials (first 16 near 44-47 ms, then about 5-7 ms; mean 31.36, stdDev 19.03), so measured break-even is K=0 (pretext-ahead-at-zero). Safari cold N=5000 ran after Canvas had warmed (stdDev 1.16) and crossed at K=14.40.
- Decision: Accept all 3 cold runs as the cold half of the AXV-813 sweep matrix.
- Next: Pair with warm campaigns exp02-bulk-sweep-warm-20261213 and exp02-bulk-sweep-warm-chrome-20261213; publish Exp 02 addendum chart in the same PR.


## 2026-12-22 23:16 MSK - Exp 04 stream bpe-like re-run on main 662d3f3 (campaign exp04-stream-bpe2-20261222)
- Goal: Re-run the Exp 04 bpe-like streaming matrix for AXV-802 after PR #50 landed on main 662d3f3, replacing the incomplete morning bpe-like campaign as the primary bpe-like dataset.
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 159.0.8154.113, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed, idle gate passed for all runs. Production build of main 662d3f3 (gitDirty false, merged PR #50), Pretext 1.0.0, self-hosted Inter 4.1 resolved, seed 20261213, --mode stream --kind benchmark --n 250,1000,2000 --strategies dom,canvas,pretext --chunk-mode bpe-like --repeats 3 --allow-truncation.
- Runs: 9 (b601 accepted, 02ab accepted, d605 accepted, 1475 accepted, 3c41 accepted, 36b9 accepted, 95d9 accepted, 0cc3 accepted, d520 accepted)
- Result: 9 of 9 runs accepted (Chrome 3/3, Safari 3/3, Firefox 3/3). 0 truncations, 0 cell errors, 0 frame-budget exceedances above 16.67 ms.
- Anomalies: None on this campaign. Morning campaign exp04-stream-bpe-20261222 on 4a67cac remains on disk with its rejected Firefox runs and idle-gate failure note; those records are not rewritten.
- Decision: Accept all 9 evening runs as the primary bpe-like matrix for AXV-802. Keep the morning bpe-like accepted and rejected records unchanged as evidence.
- Next: Draft the Exp 04 article from these committed records in a separate PR. Do not merge this results PR from an agent.


## 2026-12-22 23:16 MSK - Exp 04 stream fixed-4 matrix on main 4a67cac (campaign exp04-stream-fixed-20261222)
- Goal: Publish the Exp 04 streaming measurement matrix for AXV-802 under chunkMode fixed (equal-slice control; N=250,1000,2000; strategies dom,canvas,pretext; 3 browsers x 3 repeats).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 159.0.8154.113, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed, idle gate passed for all runs. Production build of main 4a67cac (gitDirty false), Pretext 1.0.0, self-hosted Inter 4.1 resolved, seed 20261213, --mode stream --kind benchmark --n 250,1000,2000 --strategies dom,canvas,pretext --chunk-mode fixed --repeats 3 --allow-truncation.
- Runs: 9 (8839 accepted, d9d8 accepted, 9256 accepted, 4852 accepted, 622f accepted, 4579 accepted, ed74 accepted, 588b accepted, 199f accepted)
- Result: 9 of 9 runs accepted (Chrome 3/3, Safari 3/3, Firefox 3/3). 0 truncations, 0 cell errors, 0 frame-budget exceedances above 16.67 ms.
- Anomalies: None. Canary drift stayed within the 10 percent gate on all browsers.
- Decision: Accept all 9 runs as the fixed-chunk control campaign for AXV-802.
- Next: Use with the bpe-like campaigns for the Exp 04 write-up. No article in this results PR.


## 2026-12-22 23:16 MSK - Exp 04 stream bpe-like matrix on main 4a67cac (campaign exp04-stream-bpe-20261222)
- Goal: Publish the Exp 04 streaming measurement matrix for AXV-802 under chunkMode bpe-like (N=250,1000,2000; strategies dom,canvas,pretext; 3 browsers x 3 repeats).
- Setup: Real consumer Mac mini M4, macOS 27.0.1, Chrome 159.0.8154.113, Firefox 161.0.1, Safari 27.0.1. Headed stock browsers, DevTools closed. Production build of main 4a67cac (gitDirty false), Pretext 1.0.0, self-hosted Inter 4.1 resolved, seed 20261213, --mode stream --kind benchmark --n 250,1000,2000 --strategies dom,canvas,pretext --chunk-mode bpe-like --repeats 3 --allow-truncation.
- Runs: 8 (4127 accepted, 7754 accepted, 439f accepted, 00eb accepted, e02d accepted, cd7d rejected, abb5 accepted, b4c6 rejected)
- Result: 6 of 9 slots produced accepted runs (Chrome 3/3, Safari 2/3, Firefox 1/3). 0 truncations, 0 cell errors, 0 frame-budget exceedances above 16.67 ms across committed cells.
- Anomalies: Safari repeat 1 failed the post-launch idle gate (loadavg1 5.89 >= 4); evidence kept under gitignored results/local/idle-gate-failed/ and is not a run record. Firefox repeats 2 and 3 rejected for canary drift -10.93 percent (cd7d) and -11.02 percent (b4c6), both above the 10 percent gate.
- Decision: Accept the 6 clean runs. Keep both Firefox canary rejects as rejected evidence. Do not invent missing Safari/Firefox repeats for this campaign.
- Next: Pair with exp04-stream-fixed-20261222 and the evening bpe-like re-run exp04-stream-bpe2-20261222 on main 662d3f3. Article write-up is a separate issue.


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

