# Experiment log

Append-only. Newest entry on top. An entry is never edited; a correction is a new entry that refers to the old one.
Add entries with `pnpm results:log`, not by hand.

<!-- entries: newest first, never edited; a correction is a new entry -->

## 2026-12-10 07:36 MSK - Exp 02 bulk matrix on main 7882826 (campaign exp02-matrix-20261210)
- Goal: Full bulk matrix (3 browsers, 3 repeats) with the canary timer resolution floor from AXV-765.
- Setup: Mac mini M4, macOS 27.0.1, Safari 27.0.1, Chrome 158, Firefox 161. Production build of main 7882826, seed 526, warm cache, n 10 to 10000, first-render and re-layout. Idle gate passed for all runs.
- Runs: 9 (acd9 accepted, 7125 accepted, 1d4e accepted, 2726 accepted, e8eb accepted, 8793 accepted, 5838 accepted, eae0 accepted, 3727 accepted)
- Result: 9 of 9 runs accepted. Canary drift: Chrome 0.16 to 0.32 percent, Firefox 0.71 to 6.06 percent, Safari 6.15 to 9.09 percent (limit 10). Campaign CV check passes at 15 percent per browser. The previous campaign exp02-matrix-20261209 on f49d12c had 2 of 3 Safari runs at 66.7 percent canary drift and was not committed.
- Anomalies: Safari canary batch doubled from 1000 to 16000 to clear the 50 ms floor (cap is 262144), and the end canary was slower than the start in all three Safari runs (65 to 69, 66 to 72, 65 to 69 ms). Safari and Firefox timers have a 1 ms step, so many small cells are below-resolution and are skipped by the CV gate. Did-not-converge cells: dom-thrashed re-layout n5000 (Chrome n=0, Firefox n=27, Safari n=13) and n10000 (Chrome n=0, Firefox n=3, Safari n=0); Chrome dom-batched first-render n10000 (n=67, timed budget) and re-layout n10000 (n about 450, wall cap); Firefox dom-thrashed first-render n10000 (n=51 in 1 of 3 runs).
- Decision: Accept all 9 runs.
- Next: Write-up of the amortization curve from these records.

