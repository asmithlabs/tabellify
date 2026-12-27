# Feature 007c: saved tables keep highlight text and your own columns

- **Status:** Built (owner's go-ahead, 2026-12-27), **waiting for the smoke test** in Zotero
- **Branch:** `feat/007c-saved-table-content`
- **Related ADRs:** **0030**, 0018, 0027, 0029
- **Process:** prototype mode, one smoke test

## Problem / objective
A saved table is a photo of the table (007b). Since 006d and 009 the table shows more than ✓, so
the photo was incomplete.

## Scope
**In scope:** the text of the cells, the own columns and the **Cells show** choice in a saved
table; reading 0.3.0's files; one copy of the old file.

**Out of scope:** editing a saved table's cells; one file per saved table.

## Acceptance criteria
- [x] AC1 `[auto]` A saved table shows, and exports, the same text and own values as the table it
  was saved from, also after the highlights or values change.
- [x] AC2 `[auto]` **Show live** uses the saved **Cells show** choice and paper order, and today's own
  columns. **Update snapshot** and **Save as new table** keep what the live table shows.
- [x] AC3 `[auto]` A cell keeps up to 20 passages of 2,000 characters; the message after saving says
  how many cells were shortened.
- [x] AC4 `[auto]` Schema 1 and 2 files open unchanged. The first save over a schema 2 file keeps it
  once as `tables.v2.json`; an existing copy is never overwritten and never blocks a save.
- [x] AC5 `[auto]` The strict check covers every new field, and its reasons never hold a text.
- [ ] AC6 `[manual]` The smoke test below passes.

## Data safety
Writes `tables.json` and, once, `tables.v2.json`, both in Tabellify's own folder. `tables.json` can now
hold quotes from papers. Tabellify 0.3.0 shows "made by a newer version" and changes nothing.

## Smoke test (owner, dev profile)
1. Before you install this version, save one table with 0.3.0.
2. Install this version, open the **Tabellify** tab and open that saved table. *What you should
   see:* the same table as before.
3. Set **Cells show** to **Highlight text**, click **View table**, then **Save table**. *What you should
   see:* "Table saved." and the text still in the cells.
4. In Finder, open the `tabellify` folder in the dev profile's data folder. *What you should see:*
   `tables.v2.json` next to `tables.json`.
5. Set **Cells show** back to **✓ only** and open the new saved table. *What you should see:* the
   highlight text, because that is what you saved.
