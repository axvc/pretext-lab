# CLAUDE.md

Guidance for Claude / LLM agents working in this repository.

## LLM Wiki (`.wiki/`)

This project keeps a compiled wiki layer:

- `.wiki/STATE.md` — live snapshot: in progress, recently done, on the horizon, open questions
- `.wiki/DECISIONS.md` — ADR-style log of decisions with rationale
- `.wiki/ARCHITECTURE.md` — current technical reality (stack, structure, cross-cutting patterns)

### Update rules

- **STATE.md** — refresh at the end of a significant session, or after a Linear issue opens/closes. Update the `Last updated` date.
- **DECISIONS.md** — add an entry whenever a decision overturns, replaces, or pins a choice. Format: `## YYYY-MM — Short title`. Newest on top.
- **ARCHITECTURE.md** — update when the stack changes, the structure changes, or a new cross-cutting pattern appears. Update the `Last updated` date.

### Don't duplicate

- Linear issue contents — STATE.md links issue IDs, it doesn't restate them
- Commit messages
- README.md — that's for external readers

## Agent skills

Config for the `mattpocock-skills` engineering skills. Files under `docs/agents/`.

### Issue tracker

Issues live in **Linear** (`AXV-` prefix), reached through the Linear MCP connector — not GitHub
Issues, not a CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, unchanged: `needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context, retargeted at the `.wiki/` layer: `ARCHITECTURE.md` for context,
`DECISIONS.md` as the ADR log. See `docs/agents/domain.md`.
