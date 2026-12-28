# ADR-0030: Saved table snapshots keep highlight text and your own columns

- **Status:** Accepted for building (owner's go-ahead to keep building, 2026-12-27). Merging this
  document confirms the decision as written.
- **Date:** 2026-12-26
- **Deciders:** Antonio Smith (owner), Claude (drafted)
- **Related:** ADR-0018 (saved tables; "Revisit when: 006d adds highlight text to cells"),
  ADR-0027 §2 (schema 2), feature 006d (highlight text in cells), spec
  `docs/features/009-custom-columns.md`.

## Context
A saved table is a photo of the table (ADR-0018), but `tables.json` schema 2 only keeps which
cells are filled. With 006d and F009 the table shows more than that, so the photo would be
incomplete. One schema change for both avoids migrating twice.

## Decision
**`tables.json` schema 3:**
- `definition.cellContent`: `"presence"`, `"highlights"` or `"comments"`, so **Show live** shows the
  same kind of cell.
- `snapshot.rows[].cells`: only when text was shown; `{ "<column index>": [{ "text", "comment",
  "page" }] }`.
- `snapshot.ownColumns`: `[{ "name", "type" }]`, and `rows[].own`: the values as text, in that order.
- **Limits:** 20 passages per cell; 2,000 characters per text and per comment (cut with "…"); the
  20-million-character file limit stays. A table that does not fit is refused with a message
  that suggests saving it with ✓ only.
- **Migration 2 → 3** in memory: `cellContent: "presence"`, no `cells`, no own columns. Before the
  first schema 3 write, a one-time copy `tables.v2.json` is kept (`mode: "create"`), as ADR-0027
  did for version 1.

## Alternatives considered
| Option | Pros | Cons |
|---|---|---|
| **A. Text in the snapshot (chosen)** | The photo is complete and still true after highlights change | Quotes from papers in a second place on disk; larger file |
| B. Only `cellContent` in the definition | Small | The text is only in **Show live**, so the snapshot shows something the user never saw |
| C. One file per saved table | No shared size limit | New write rules and clean-up; not needed at today's sizes |

## Consequences
- **Easier:** highlight text can become what the table shows first (006d question 1).
- **Riskier:** Tabellify 0.3.0 cannot open a schema 3 file: it shows "made by a newer version" and
  changes nothing. Going back means copying `tables.v2.json` over `tables.json`.
- **Follow-up:** the wiki page "Data Safety and Privacy" must say that saved tables can hold
  quotes from papers.
