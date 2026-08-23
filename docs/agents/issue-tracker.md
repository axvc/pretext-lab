# Issue Tracker

Where issues live for this repo, and how the engineering skills should read from and write to them.

## Tracker: Linear

Issues are tracked in **Linear**, not in GitHub Issues. The GitHub remote (`axvc/pretext-lab`)
carries code and PRs only; its Issues tab is unused.

Issue IDs use the `AXV-` prefix (e.g. `AXV-529`). Branch and commit messages reference the ID,
e.g. `feat: add LineChart primitive and Amortization Curve figure (AXV-529)`.

## How to reach it

Linear is reached through the **Linear MCP connector**, not a CLI. There is no `linear` binary
installed on this machine.

- Read: `list_issues`, `get_issue`, `list_issue_statuses`, `list_issue_labels`, `list_projects`
- Write: `save_issue` (create and update), `save_comment`
- Search: `list_issues` with a query, or `search_documentation` for Linear's own docs

If the connector is not authorized in the current session, the MCP tools are unavailable. Say so
and stop; do not silently fall back to GitHub Issues or to local markdown files. The user
authorizes it via their claude.ai connector settings, or `/mcp` in an interactive session.

## Creating issues

When a skill (`to-tickets`, `to-spec`) creates an issue:

- Create it in the **AXV** team.
- Title in the imperative, using the vocabulary from `.wiki/ARCHITECTURE.md` and any glossary
  (see `docs/agents/domain.md`).
- Apply the triage label from `docs/agents/triage-labels.md`.
- Do not restate the issue body in `.wiki/STATE.md` — STATE.md links the issue ID only
  (see `CLAUDE.md`).

## After an issue opens or closes

Refresh `.wiki/STATE.md` and bump its `Last updated` date. This is a project rule from
`CLAUDE.md`, and it applies to issues these skills open as well as ones opened by hand.

## PRs as a request surface

**Off.** External pull requests are not part of the triage queue. Flip this to on if that changes.
