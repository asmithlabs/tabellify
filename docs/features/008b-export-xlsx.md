# Feature 008b: Export to Excel (XLSX)

- **Status:** Built (owner's go-ahead 2026-12-27, every recommendation below), **waiting for the
  smoke test** in Zotero and Excel
- **Branch:** `feat/008b-export-xlsx`
- **Related ADRs:** **0028**, 0017, 0011, 0015
- **Process:** prototype mode, one smoke test

## Problem / objective
CSV opens in Excel, but group names repeat, columns are narrow, long text does not wrap and
guarded cells show a `'`. The PRD sketch has an "XL" button beside CSV.

## Scope
**In scope:** an **Export Excel** button next to every **Export CSV** button (page, **View
table**, saved tables list); one sheet with the same rows, columns and order as the CSV.

**Out of scope:** colours, several sheets, charts, importing.

## Acceptance criteria
- [x] AC1 `[auto]` The sheet has the same header rows, papers and values as the CSV of the same
  table. Tag cells are the number 1 where the CSV has `1`; k and M are numbers.
- [x] AC2 `[auto]` A group name is one merged cell above its tags; ungrouped tags have an empty
  cell above them. The header rows and the Title column stay visible while scrolling.
- [x] AC3 `[auto]` Text starting with `=`, `+`, `-` or `@` is a text cell, unchanged; the file
  holds no formula. `&`, `<`, `>`, emoji and forbidden control characters give a valid file.
- [x] AC4 `[auto]` A cell over Excel's limits is cut with "…", and the status line says how many
  were cut.
- [x] AC5 `[auto]` The ZIP is valid: every entry's checksum matches, checked with the test
  helper that already reads the `.xpi`.
- [x] AC6 `[auto]` The write guard allows exactly one `IOUtils.write` call, in `csv-export.js`,
  with the picked path and a temp file. Cancel writes nothing.
- [x] AC7 `[auto]` Debug Output has counts only.
- [ ] AC8 `[manual]` The file opens in Excel or Numbers without a repair message, with accents,
  merged group names and wrapped titles.

## Design
`xlsx-model.js` reuses `TabellifyCsv.rows()`, so the two exports cannot differ. Cells that
show highlight text (006d) wrap and hold the same text. `exportCsv` in
`workspace.js` gets a `format` (`csv` or `xlsx`) and is otherwise the same flow, including "one
export at a time".

## Zotero APIs used
`IOUtils.write(path, Uint8Array, { tmpPath })`: read in `dom/chrome-webidl/IOUtils.webidl` (ESR
140) on 2026-12-26; the row goes into `docs/zotero-api-notes.md` with the build. `TextEncoder` in
the workspace document is a standard web API; the smoke test confirms it.

## Data safety
Reads nothing new. Writes one file where the user chose. Nothing in the library changes.

## Smoke test (owner, dev profile)
1. In the dev Zotero window, open the **Tabellify** tab and choose a collection with tagged papers.
2. Click **Export Excel** under the table and save the file. *What you should see:* "Excel file
   saved:" and the location.
3. Open the file in Excel or Numbers. *What you should see:* no repair message; group names over
   their columns; titles wrapped, with accents; the header rows stay when you scroll down.
4. Back in Zotero, set **Cells show** to **Highlight text** and export again. *What you should
   see:* the highlight text in the cells, one highlight per line.
5. Click **View table**, change the Name, and click **Export Excel** there. *What you should see:*
   the save dialog suggests that name.

## Task breakdown
| # | Task | File scope |
|---|---|---|
| T1 | Pure workbook builder + tests | `src/content/xlsx-model.js`, `tests/unit/xlsx-model.test.mjs` |
| T2 | Second write call + write guard | `src/content/csv-export.js`, `tests/static/write-guard.test.mjs`, `tests/unit/csv-export.test.mjs` |
| T3 | Buttons, strings, wiring, docs | `workspace.js`, `workspace.xhtml`, `tabellify.ftl`, wiki |

## Open questions
1. **✓ in Excel:** (a) the number 1, (b) the character ✓. *Recommended: (a)*, so columns can be
   summed, as in the CSV.
2. **Buttons:** (a) a second button "Export Excel", (b) one "Export" button that asks.
   *Recommended: (a)*.
