# ADR-0029: Your own columns: where their values are stored

- **Status:** Accepted for building (owner's go-ahead to keep building, 2026-12-27). Merging this
  document confirms the decision as written.
- **Date:** 2026-12-26
- **Deciders:** Antonio Smith (owner), Claude (drafted)
- **Related:** spec `docs/features/009-custom-columns.md`; ADR-0012 (Tabellify's JSON files and
  the write rules), ADR-0014 / 0019 (column order), ADR-0016 (codebook), ADR-0018 (saved tables),
  ADR-0030 (what snapshots keep).

## Context
A synthesis matrix has facts that are not highlights: study design, sample size, "include?".
F009 lets the user add columns and type values. Every cell today comes from Zotero tags, so
Tabellify has nowhere to keep typed values. That is a new storage format (CLAUDE.md rule 7).
Values are the user's own work: losing them is worse than losing a layout.

## Decision
**A new file `columns.json` in Tabellify's folder, written only by a new
`src/content/columns-store.js` with ADR-0012's write rules** (temp file, `.bak`, `revision`
conflict check, never overwrite a damaged or newer file).

```json
{
  "schemaVersion": 1,
  "revision": 7,
  "nextId": 4,
  "columns": [
    { "id": "u1", "name": "Study design", "type": "choice", "choices": ["Cohort", "Case-crossover"] },
    { "id": "u2", "name": "Sample size", "type": "number" },
    { "id": "u3", "name": "Include", "type": "yesno" }
  ],
  "values": {
    "1/EFGH6789": { "u1": "Cohort", "u2": "12000", "u3": "yes" }
  }
}
```
1. **Values belong to a paper, not to a table.** The key is `"<libraryID>/<itemKey>"`, so the same
   paper has the same values in every collection, and the key survives retitling and moving.
2. **Types:** `text`, `number`, `choice`, `yesno`. Every value is stored as text; the type decides
   the editor, the check and the sorting. A type can be changed without losing values: one that
   no longer fits stays, marked "does not fit".
3. **Deleting a column asks first and says how many values go with it.** Values of papers that
   are deleted or in the trash are kept (the paper may come back).
4. **Order:** `columns` order is the order on screen, after the tag columns and before k/M.
   `layout.json` does not change.
5. **Limits:** 50 columns, 200 characters per name, 100 choices, 2,000 characters per value,
   20 MB per file.
6. **Not synced by Zotero** (ADR-0012 §7), like the codebook. The column manager says so.
7. Write guard: one new entry, `content/columns-store.js`, "IOUtils write".

## Alternatives considered
| Option | Pros | Cons |
|---|---|---|
| **A. Own file, values per paper (chosen)** | No library write; one value everywhere; typed columns | Not synced; one more file to back up |
| B. Values inside `codebooks.json` | One file | Every typed value rewrites the codebook; a damaged value file would also block the codebook |
| C. Values in the paper's Extra field or a note | Synced, visible in Zotero | A library write (rule 8, PRD §6); other plugins use Extra; group members would see it |
| D. Values per table | Different answers per review | The same paper typed again for each table; saved tables already keep a snapshot |

## Consequences
- **Easier:** the matrix can hold facts and judgements next to the evidence.
- **Harder:** a second file of real user work: the backup advice in the wiki must name it.
- **Riskier:** two computers have separate values until an export / import exists.
- **Revisit when:** the owner wants values on several computers, or several codebooks exist.
