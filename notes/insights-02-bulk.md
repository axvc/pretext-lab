# Experiment 02 — working notes

Raw material for the bulk article and its methodology section. Written while
building, before the numbers exist, so the claims here are about *method*, not
results. Timings go to `notes/calibration.md`.

---

## Insights for the article (AXV-627, fixtures)

### 1. The fixture stopped being the input and became the mechanism

Experiment 01 measured one paragraph at a time, and `loremOfLength` — one
19-word lorem string repeated to length — was a fair input for that. Reused
unchanged for bulk, N copies of that paragraph give **19 distinct word types
across 79 000 tokens, a 99.98 % repeat rate**. Canvas keeps a width per word;
`@chenglou/pretext` keeps a global `segmentMetricCaches`. Both are fully warm
after paragraph one. The number that comes out is not the cost of laying out
1000 paragraphs — it is the cost of 1000 cache hits.

The failure is invisible at N = 1 and grows monotonically with N, which is
exactly the axis the experiment is about. A benchmark can be correct at every
point it was validated and wrong everywhere it is actually used.

**Inset candidate:** the same N, the same code, two fixtures — 19 types vs
8 837 types — and the gap between them.

### 2. A bigger word list does not fix it. Heaps' law does.

The obvious repair is "use more words". It does not work. With a closed list of
62 words and 1000 paragraphs, every one of the 62 is seen ~1200 times and the
cache is still saturated — the same failure, one level down. Real prose does
not have a closed vocabulary: types keep appearing as tokens accumulate,
`V ≈ K · tokens^β` with β ≈ 0.5. There is always a word the cache has not seen.

So the fixture needs an *open* vocabulary — a real head plus a generated tail —
sampled Zipf–Mandelbrot. Measured Heaps coefficient: K = 20.5 at N = 100,
32.6 at N = 1000, 46.5 at N = 10 000. Brown corpus is ≈ 50. The fixture is
never more diverse than real English, so whatever artefact it exposes is a
**lower bound** on the real one. That is the direction to be wrong in.

### 3. Punctuation is a cache-key multiplier, not decoration

`word`, `word,`, `Word` and `Word,` are four distinct keys in every one of the
three strategies. Turning sentence punctuation on roughly doubles the realised
type count at fixed vocabulary size. A corpus of bare lowercase tokens is
quietly kinder to caches than any text a browser actually lays out. Kept as a
flag (`punctuation: false`) so the effect can be isolated rather than assumed.

### 4. The control condition cannot be fully controlled

`identical: true` reproduces the old fixture on purpose. But holding content
constant means *not* holding everything else constant, and there are three
residuals worth naming in print rather than hiding:

- **Length variance** is zero in the control and sd ≈ 87 in distinct mode.
  Content and length distribution cannot both be held constant.
- **Reference identity**: the control is N references to one string, which is
  what the old fixture produced. A Map keyed on strings may fast-path identical
  references, so part of the delta may be reference identity rather than
  content caching.
- **Vocabulary pinning** (below).

A control with three named residuals is a stronger claim than a control
presented as clean.

### 5. Prefix stability and realistic diversity pull in opposite directions

For an N-sweep the corpus at N = 100 should be a prefix of the corpus at
N = 10 000, otherwise the curve mixes two variables. That requires pinning one
vocabulary — sized for the largest N. But then the small-N steps draw a few
hundred tokens from a 13 805-word vocabulary and the repeat rate collapses to
33.9 % against 60.3 % unpinned: the small steps become *less* cache-friendly
than real prose while the large ones are right.

Neither setting is correct in general. Pin when N is the variable; leave
unpinned when characterising a single N. This is a methodology-section
paragraph, not a footnote — it changes the shape of the amortization curve.

### 6. Fixture generation is larger than everything being measured

10 000 paragraphs = 5.1 MB and ~180 ms to generate. Pretext's warm layout cost
at 5000 chars is ~7.5 µs. Generation is four orders of magnitude above the
measurement and must be fully outside the timed region — generated up front,
never lazily inside the loop. Obvious in hindsight, and precisely the kind of
thing that gets folded into a "setup" phase by accident.

### 7. Duplicated fixture logic silently produces a second corpus

The feasibility probe (AXV-521) had grown its own private generator: a
mulberry32 copy and a 62-word lorem list, inline in the page script. So the
project already had two different corpora feeding two different measurements,
neither one obviously wrong on its own. Folding both onto one exported fixture
was the actual fix; the wider vocabulary was the visible part.

---

## Manual testing required after this change

Nothing below can be covered by `pnpm test` — it needs a browser, real fonts,
and a human reading the numbers.

### Blocking — must pass before the bulk runs start

1. **Probe still runs.** `pnpm dev`, open `/probes/pretext-feasibility`, press
   Run. All seven levels (100 → 10 000) complete with status OK. Compare
   `prepare ms` / `layout ms` against a pre-refactor run: the corpus changed, so
   the numbers will move — confirm the *shape* (monotonic in N, no timeouts) is
   unchanged and note the new max N. If max N dropped, the richer corpus is
   costing memory and AXV-521's ceiling needs revisiting.

2. **Both modes reachable from the harness.** Tick *identical paragraphs
   (control)*, press Run again. Expect visibly lower `layout ms` than distinct
   mode at the same N. **Record both columns — this is the article's inset
   measurement**, not just a smoke test. If the two modes come out equal,
   either the caches are not doing what the ticket assumed or the corpus is not
   reaching them; stop and investigate before running the bulk matrix.

3. **New character classes render.** The corpus now contains capitals, full
   stops and commas, which it never did before. Confirm in Chrome that Inter
   has no fallback glyphs for them and that `prepare()` accepts the strings
   without warnings. A silent font fallback would shift every width.

4. **Generation cost in-browser.** Node does 10 000 paragraphs in ~180 ms.
   Time it in Chrome, Firefox and Safari (`console.time` around
   `generateCorpus`). If any engine is above ~1 s, the probe needs a progress
   state, and the bulk runner must generate before the timed section starts.

### Required before publishing numbers

5. **Determinism across engines.** Log a checksum of the corpus (e.g. total
   chars + type count via `fixtureStats`) in Chrome, Firefox and Safari. All
   three must be identical. mulberry32 is integer-only so this should hold —
   verify it rather than assume it, because a mismatch invalidates every
   cross-browser comparison in the experiment.

6. **Experiment 01 untouched.** `loremOfLength` is unchanged, but run the
   Experiment 01 bench once in Chrome prod and confirm 5000ch p50 still lands
   near the Stage 1 values (DOM ≈ 233 µs, Canvas ≈ 36 µs, Pretext ≈ 7.3 µs).

7. **Production build excludes the probe.** `pnpm build && pnpm preview`,
   open `/probes/pretext-feasibility`, expect "Probe unavailable in production
   builds" and no fixture code in the shipped bundle.

8. **Memory at N = 10 000.** Watch the `peak heap MB` column with both modes.
   Distinct mode holds 5.1 MB of strings that identical mode does not; confirm
   that does not move the OOM ceiling found in AXV-521.

### Not testable yet

The DoD line "both modes available from the bulk runner" is satisfied at the
API level and demonstrated in the feasibility probe, which is the only
bulk-shaped harness that exists today. Wiring into the real bulk runner lands
with AXV-522 and the three bulk strategy tickets (AXV-523/524/525) — those must
pass `identical` through to their fixture call, not hardcode it.
