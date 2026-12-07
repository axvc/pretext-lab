# Manual QA — AXV-627 bulk text fixtures

Step-by-step verification for the fixture rewrite. Everything here needs a real
browser, real fonts or a human reading numbers; none of it is covered by
`pnpm test`. Why each check matters is in `notes/insights-02-bulk.md`;
reference values are in `notes/calibration.md`, Stage 2.

Budget: ~25 minutes for the blocking section, ~45 for all of it.

---

## 0. Before you start

```bash
git checkout claude/axv-627-fixtures-696h49
pnpm install
```

Environment rules carried over from Stage 1 — they are not optional:

- **DevTools closed** during any run whose numbers you intend to keep. Open
  DevTools degrades p99 for fast operations by up to 70× (Condition 4).
- **Production build** for any number that will be published. Dev inflates DOM
  on small inputs by ~50% (Condition 5).
- The feasibility probe is dev-only by design, so its numbers are diagnostic —
  ceilings and ratios, not publishable timings.

Fill in the results table at the bottom as you go.

---

## 1. Automated gate (~2 min)

```bash
pnpm test          # expect: 8 files, 97 tests passed
pnpm check         # expect: 0 errors (11 hints and z-deprecation warnings are pre-existing)
pnpm build         # expect: 5 pages built
```

Confirm the fixture never reaches the production bundle:

```bash
grep -rl "mulberry\|circumvolupt" dist/ ; echo "exit=$?"
```

**Pass:** no output, `exit=1`. A hit on `dist/_astro/BenchRunner.*.js` for
`consectetur` alone is expected — that is Experiment 01's `loremOfLength`,
which is unchanged.

---

## 2. Fixture sanity without a browser (~3 min)

```bash
cat > /tmp/qa.test.ts <<'EOF'
import { describe, it, expect } from "vitest";
import { bulkFixture, fixtureStats, heapsVocabularySize } from "@/lib/bench/text-fixtures";

describe("qa", () => {
  it("prints the probe corpus", () => {
    const V = heapsVocabularySize(10_000, 500);
    for (const identical of [false, true]) {
      const t0 = performance.now();
      const paragraphs = bulkFixture(10_000, {
        meanChars: 500, spreadChars: 150, vocabularySize: V, identical,
      });
      const ms = performance.now() - t0;
      const s = fixtureStats(paragraphs);
      console.log(`${identical ? "identical" : "distinct"} · V=${V} · ${s.paragraphs} paragraphs · mean ${s.meanChars.toFixed(1)} ± ${s.sdChars.toFixed(1)} chars · ${s.tokens} tokens · ${s.types} types · ${(s.repeatRate * 100).toFixed(2)}% repeat · generated in ${ms.toFixed(0)} ms`);
    }
    console.log("\n--- first paragraph ---\n" + bulkFixture(1)[0]);
    expect(true).toBe(true);
  }, 120_000);
});
EOF
cp /tmp/qa.test.ts src/lib/bench/__qa.test.ts
npx vitest run src/lib/bench/__qa.test.ts --silent=false --reporter=verbose
rm src/lib/bench/__qa.test.ts
```

**Reference output (Node 22):**

```
distinct  · V=13805 · 10000 paragraphs · mean 507.1 ± 87.5 chars · 672183 tokens · 38105 types · 94.33% repeat
identical · V=13805 · 10000 paragraphs · mean 500.0 ±  0.0 chars · 620000 tokens ·    58 types · 99.99% repeat
```

**Pass:** every field matches exactly except the two `generated in … ms`
figures. Anything else differing means the generator is not deterministic and
the whole experiment is invalid — stop here.

Read the printed paragraph. It should be sentence-cased Latin prose with full
stops, occasional commas, and no doubled spaces or `,.` sequences.

---

## 3. Probe, distinct mode — the baseline (~8 min)

```bash
pnpm dev
```

Open `http://localhost:4321/probes/pretext-feasibility` in **Chrome**, DevTools
closed, checkbox *identical paragraphs (control)* **unticked**. Press **Run**.

The line above the table shows the corpus summary once generation finishes.

**Pass criteria:**

| What | Expected |
|---|---|
| Corpus line | matches the `distinct` reference from step 2, field for field |
| Generation time | under ~1 s (Node does it in ~200 ms) |
| Levels 100 → 10 000 | all seven reach status `OK` |
| `prepare ms` / `layout ms` | monotonically increasing with N, roughly linear |
| Summary | `Max successful N: 10000 (distinct paragraphs)` |

Record every row — this is the new baseline; the pre-refactor numbers are not
comparable because the corpus changed.

**If max N dropped below the ceiling AXV-521 found:** the richer corpus is
costing memory. Do not lower the ceiling silently — note the new value, and
raise it with AXV-521 before the bulk matrix is planned around the old one.

**If a level times out:** check whether the timeout hit during `prepare` or
`layout` (the column that stayed `—` is the one that died) and record which.

---

## 4. Probe, identical mode — the article's measurement (~5 min)

Tick *identical paragraphs (control)*, press **Run** again. The corpus is
regenerated, so expect a short pause and a new corpus line.

**Pass criteria:**

| What | Expected |
|---|---|
| Corpus line | matches the `identical` reference from step 2 |
| `layout ms` | **visibly lower** than distinct mode at the same N |
| Levels | all seven `OK`; max N at least as high as distinct mode |

**Record both columns side by side at every level.** This is the inset
measurement for the article, not a smoke test — the ratio between the two modes
at each N is the size of the artefact the old fixture was adding.

**If the two modes come out equal (within run-to-run noise):** stop and
investigate before running the bulk matrix. Either the caches are not behaving
as the ticket assumed, or the corpus is not reaching them, and in both cases
the premise of the rewrite needs re-checking rather than the rewrite.

**If identical mode is *slower*:** likely the 5 MB heap difference or a GC
artefact. Re-run both modes after a page reload before believing it.

---

## 5. Glyphs and font fallback (~4 min)

The corpus now contains capitals, full stops and commas, which it never did
before. A silent font fallback would shift every measured width.

1. DevTools → **Network → Font**. Reload the probe page, press Run.
   **Pass:** only the expected Inter files load; nothing else appears.
2. Console — check that Pretext accepts the new character classes:

   ```js
   const { prepare, layout } = await import("@chenglou/pretext");
   const p = __fixture.bulkFixture(1, { punctuation: true })[0];
   layout(prepare(p, '16px "Inter"'), 600, 24);
   ```

   **Pass:** returns a layout result with no warning or throw.
3. Visually confirm on `/experiments/01-single-measurement` that Inter renders
   capitals and punctuation normally — if the site font has no fallback problem
   in prose, the fixture has none either.

---

## 6. Generation cost across engines (~5 min)

The probe prints `generated in N ms` in the corpus line. Read it in each
browser on a **fresh page load**, distinct mode, N = 10 000.

| Browser | Expected |
|---|---|
| Chrome | ≲ 500 ms |
| Firefox | ≲ 1 s |
| Safari | ≲ 1 s |

**If any engine exceeds ~1 s:** the bulk runner must generate its corpus
before the timed section starts and show a progress state while it does.
Record the number either way — it goes into the methodology section.

---

## 7. Cross-engine determinism (~5 min)

**This one gates every cross-browser comparison in Experiment 02.** mulberry32
is integer-only so it should hold; verify rather than assume.

In Chrome, Firefox and Safari, on the probe page, Console:

```js
const s = __fixture.describe(1000);
console.log([s.totalChars, s.tokens, s.types, s.distinctParagraphs].join("/"));
```

**Pass:** the three browsers print byte-identical strings.

**If they differ:** every cross-engine number in the experiment is measuring a
different corpus per engine. Stop; find the divergence (most likely candidate
is `Math.pow` in the Zipf CDF, not the PRNG) before any further runs.

---

## 8. Experiment 01 regression (~5 min)

`loremOfLength` is unchanged, but `text-fixtures.ts` was edited, so confirm
nothing moved.

```bash
pnpm build && pnpm preview
```

Open `/experiments/01-single-measurement` in Chrome, DevTools **closed**. Press
*Pre-warm*, then *Run all sizes*.

**Pass:** 5000ch p50 within a few percent of Stage 1 warm prod values —
DOM ≈ 233 µs, Canvas ≈ 36 µs, Pretext ≈ 7.3 µs.

Different machine than the Mac mini M4 in Stage 1? Then absolute values will
differ; check the *ratios* instead (DOM : Canvas : Pretext ≈ 32 : 5 : 1).

---

## 9. Probe excluded from production (~2 min)

Still on `pnpm preview`, open `/probes/pretext-feasibility`.

**Pass:** the page renders "Probe unavailable in production builds", there are
no Run/Stop controls, and `window.__fixture` is `undefined` in the Console.

---

## 10. Memory at N = 10 000 (~5 min)

Chrome only (`peak heap MB` is Chrome-only). For a real reading, launch with
```bash
open -a "Google Chrome" --args --js-flags="--expose-gc"
```
so the probe's `tryGc()` actually collects between levels.

Run both modes on a **fresh page load each time** — the probe drops the other
mode's corpus before generating, but a reload is cleaner.

**Pass:** the heap delta at N = 10 000 in distinct mode is roughly 5 MB above
identical mode (the corpus itself), and neither mode hits the OOM ceiling
AXV-521 recorded.

**If distinct mode OOMs where identical does not:** that is a finding, not a
bug — the corpus is now a real memory cost at bulk N, and the upper bound for
the experiment has to account for it.

---

## Results table

Copy into `notes/calibration.md` under Stage 2 once filled.

| # | Check | Browser | Result | Notes |
|---|-------|---------|--------|-------|
| 1 | Automated gate | — | | |
| 2 | Node reference match | — | | |
| 3 | Probe distinct, max N | Chrome | | |
| 4 | Probe identical, max N | Chrome | | |
| 4 | layout ms distinct : identical @ N=1000 | Chrome | | ← article inset |
| 4 | layout ms distinct : identical @ N=10000 | Chrome | | ← article inset |
| 5 | No font fallback | Chrome | | |
| 6 | Generation ms | Chrome / FF / Safari | | |
| 7 | Determinism checksum | Chrome / FF / Safari | | must be identical |
| 8 | Exp 01 unchanged | Chrome prod | | |
| 9 | Probe absent in prod | Chrome prod | | |
| 10 | Heap @ N=10000, both modes | Chrome | | |

---

## Not testable yet

The DoD line "both modes available from the bulk runner" is satisfied at the
API level and demonstrated in the feasibility probe, which is the only
bulk-shaped harness that exists today. Wiring into the real bulk runner lands
with AXV-522 and the three bulk strategy tickets (AXV-523/524/525) — those must
pass `identical` through to their fixture call rather than hardcoding it.
