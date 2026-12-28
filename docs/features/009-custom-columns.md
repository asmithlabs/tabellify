# Feature 009: your own columns

- **Status:** Built (owner's go-ahead 2026-12-27, every recommendation below), **waiting for the
  smoke test** in Zotero
- **Branch:** `feat/009-custom-columns`
- **Related ADRs:** **0029**, 0012, 0014, 0015, 0018, 0030
- **Process:** prototype mode, one smoke test

## Problem / objective
Some columns of a literature table are not passages in the paper: study design, sample size,
quality score, "include?". Today they need a separate spreadsheet.

Part of F009 is already done: dragging columns into another order (F005c, F006c).

## Scope
**In scope:** add, rename, reorder and delete your own columns; types text, number, choice and
yes/no; edit a value in the table; sort by the column; the columns in **View table** and in the
exports.

**Out of scope:** column widths, hiding columns, a "Cells show" choice per column, mixing own
columns between tag columns, AI-filled own columns.

## Acceptance criteria
- [x] AC1 `[auto]` **Your columns…** above the table opens a dialog whose **Add column** button takes a
  name and a type (for choice: the list).
  Empty and repeated names are refused with a message.
- [x] AC2 `[auto]` Own columns come after the tag columns and before k/M, under the header "Your
  columns". They never change k/M, "Tags used" or the codebook.
- [x] AC3 `[auto]` Clicking a cell, or Enter on it, opens an editor for its type. Enter or leaving
  the cell saves; Esc cancels. A number that is not a number is refused with a message.
- [x] AC4 `[auto]` A value typed in one collection shows for the same paper in every collection.
- [x] AC5 `[auto]` Sorting: numbers by value, choices in list order, empty cells last.
- [x] AC6 `[auto]` Deleting a column asks first and names the number of values that go with it.
- [x] AC7 `[auto]` `columns.json` follows ADR-0012: never overwritten when damaged, newer or
  changed in another tab; the typed value is not lost silently.
- [x] AC8 `[auto]` Exports have the columns after the tag columns, with the formula guard in the
  CSV.
- [x] AC9 `[auto]` The write guard has one new entry; nothing is written to the library; names and
  values never reach Debug Output.
- [ ] AC10 `[manual]` In the dev profile: add one column of each type, type values, restart
  Zotero, and the values are there.

## Design
`custom-columns-model.js` (pure: checks, edits, sorting), `columns-store.js` (file), and in
`workspace.js` the header group, the cell editors and the column manager. All text goes onto the
page with `textContent` or an input's `value`. A live library update while a cell is being
edited must not close the editor: the redraw waits until the edit ends.

**Saving.** An edit shows at once and joins a list of edits not yet on disk. If another tab saved
first, the file is read again and the waiting edits are done again on top of it. If a write
fails, the values stay on the page, a message says so, and the next edit tries again.

**Rows stay put while you type,** also when the table is sorted by that column. They are sorted
again when the table is next drawn.

## Data safety
Reads nothing new. Writes `columns.json` only.

## Smoke test (owner, dev profile)
1. In the dev Zotero window, open the **Tabellify** tab, choose a collection, and click **Your
   columns…** above the table.
2. Add one column of each type (for Choice, type two choices, one per line) and click **Close**.
   *What you should see:* the four columns under **Your columns**, left of k/M.
3. Click cells and type or choose a value in each column; use Enter once and a click elsewhere
   once. *What you should see:* the values stay.
4. Type `abc` in the number column and press Enter. *What you should see:* a message, and the
   cell stays open. Press Esc.
5. Click **Export CSV** or **Export Excel**. *What you should see:* the columns and values in the
   file.
6. Type a value and close the tab without pressing Enter, then quit and start Zotero and open
   the tab. *What you should see:* the values from step 3. Whether the last one is there too is
   what this step finds out.

## Task breakdown
| # | Task |
|---|---|
| T1 | Pure model + tests |
| T2 | Store, write guard + tests |
| T3 | Columns and editors in the table, sorting |
| T4 | Column manager, View table, exports, docs |

## Open questions
1. **Where values live:** ADR-0029. *Recommended: per paper, in Tabellify's own file.*
2. **Types in the first version:** (a) text, number, choice, yes/no, (b) text only.
   *Recommended: (a).*
3. **Position:** (a) always after the tag columns, (b) anywhere. *Recommended: (a)*; (b) needs a
   new `layout.json` version and can follow.
4. **Saved tables:** (built as F007c) until ADR-0030 is built, a saved table leaves these columns out.
   *Recommended: build ADR-0030 right after this feature.*
