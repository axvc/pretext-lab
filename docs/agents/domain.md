# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the
codebase.

This repo keeps a compiled wiki layer under `.wiki/` instead of the default `docs/adr/` tree. The
consumer rules below are the standard ones, retargeted at that layer. See `CLAUDE.md` for the rules
on *writing* to the wiki.

## Before exploring, read these

- **`.wiki/ARCHITECTURE.md`**: current technical reality — stack, structure, cross-cutting patterns.
  This is the closest thing the repo has to a `CONTEXT.md`; read it first.
- **`.wiki/DECISIONS.md`**: the ADR log. Entries are `## YYYY-MM — Short title`, newest on top.
  Read the entries that touch the area you're about to work in.
- **`.wiki/STATE.md`**: live snapshot — in progress, recently done, on the horizon, open questions.
  Read it to find out whether the thing you're about to do is already underway.

If a root `CONTEXT.md` or a `docs/adr/` directory appears later, read those too.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest
creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and
`/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## Layout

Single-context repo:

```
/
├── CLAUDE.md              ← rules for writing to the wiki
├── .wiki/
│   ├── ARCHITECTURE.md    ← technical reality (glossary lives here)
│   ├── DECISIONS.md       ← ADR log, newest on top
│   ├── STATE.md           ← live snapshot
│   └── sources/
└── src/
```

## Use the wiki's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a
test name), use the term as `.wiki/ARCHITECTURE.md` defines it. Don't drift to synonyms.

If the concept you need isn't there yet, that's a signal: either you're inventing language the
project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag decision conflicts

If your output contradicts an entry in `.wiki/DECISIONS.md`, surface it explicitly rather than
silently overriding:

> _Contradicts the 2026-03 decision on X, but worth reopening because…_

Per `CLAUDE.md`, a decision that overturns, replaces, or pins a choice earns a new
`.wiki/DECISIONS.md` entry — newest on top.
