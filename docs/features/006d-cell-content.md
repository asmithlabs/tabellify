# Feature 006d: highlight text in table cells

- **Status:** Built on a branch, **waiting for the owner**: the spec (Q1–Q4) and the smoke test
  in Zotero
- **Branch:** `feat/006d-cell-content`
- **Related ADRs:** 0015 (design tokens), 0017 (CSV export), 0018 (saved tables; its
  "Revisit when 006d" note, see Q2). No new ADR: nothing new is stored except one pref.
- **Process:** prototype mode (CLAUDE.md). One smoke test, below.

## Owner's request
PRD §7 Q1 (decided 2026-11-11): "Default = text of highlights carrying that tag. The user can
change it per table in the Table Builder ('Cell content': Highlights · Highlights + comments ·
✓ presence)." 2026-12-26: "suggest and do the next set of the builds for my apps".

## Problem / objective
A ✓ says that a paper covers a topic, not what the paper says about it. To compare studies the
researcher has to open each PDF. The text is already in Zotero: it is the highlight that
carries the tag. 006d shows that text in the cell, with its page.

## Scope
**In scope:** a **Cells show** list in the table toolbar (✓ only, Highlight text, Highlight text
and comments); the same text in **View table** and **Export CSV**.

**Out of scope:** text in saved tables (Q2); a choice per column (F009); editing text in the
table; clicking a passage to open the PDF (F010 010b's "Show in PDF" needs the same unverified
`Zotero.Reader.open` location check).

## Acceptance criteria
- [x] AC1 `[auto]` The choice is one of three modes, is remembered in the pref
  `extensions.tabellify.cellContent`, and starts as ✓ only (Q1). Any other value is ✓ only.
- [x] AC2 `[auto]` With ✓ only, the table, the modal and the CSV are as in 0.3.0.
- [x] AC3 `[auto]` A cell lists the highlights that carry its tag, in reading order. Automatic
  tags never count. Comments appear only in the comments mode. The same passage twice (same
  text, comment and page) shows once.
- [x] AC4 `[auto]` PDF line breaks become spaces; control and text-direction characters are
  removed; markup in a highlight stays plain text.
- [x] AC5 `[auto]` Which cells are filled, k/M, "Tags used" and sorting are the same in every mode.
  A filled cell without any text (the tag is only on the paper, or on an image or ink
  annotation) keeps its ✓.
- [x] AC6 `[auto]` CSV: `text (p. 12) [comment]`, one passage per line inside the cell, with the
  formula guard. A ✓ without text is `1`.
- [x] AC7 `[auto]` (replaced by F007c, ADR-0030) Saved tables are unchanged: `tables.json` never holds highlight text, and
  **View table** says so before **Save table**.
- [x] AC8 `[auto]` The library is only read; Debug Output never holds a highlight's text.
- [x] AC9 `[auto]` The model is pure; the list has its Fluent strings; its listener is removed.
- [ ] AC10 `[manual]` In the dev profile, the smoke test below passes.

## Design
- `src/content/cell-content-model.js` (`TabellifyCellContent`, pure): modes, cleaning, the
  passages per tag, the CSV text.
- `workspace.js`: `readAnnotations` reads text, comment and page together with the tags (no
  extra library read); `renderMonitor` adds `cells` to each paper while text is shown;
  `paperCells` draws them for the page and the modal. Switching never re-reads the library.
- `csv-model.js`: a used cell writes the paper's `cells` text when it has any.
- On the page a long passage is cut after 8 lines. The modal and the CSV have all of it.

## Zotero APIs used
`annotationText`, `annotationComment`, `annotationPageLabel`, `annotationSortIndex` (getters
only): `docs/zotero-api-notes.md`, "Feature 006d rows".

## Data safety
Reads highlights' text, comments and page labels. Writes nothing to the library. Writes the
pref above. A CSV now holds quotes from papers when the user chose to show them.

## Smoke test (owner, dev profile)
1. In the dev Zotero window, open the **Tabellify** tab and choose a collection with at least
   one tagged highlight.
2. In the toolbar above the table, set **Cells show** to **Highlight text**.
   *What you should see:* the text of the tagged highlights, each with its page; the k/M
   numbers do not change.
3. Set **Cells show** to **Highlight text and comments**. *What you should see:* comments in
   italics after the text.
4. Open a PDF, change the comment of a tagged highlight, and go back to the **Tabellify** tab.
   *What you should see:* the new comment within a second or two.
5. Click **Export CSV**, save, and open the file. *What you should see:* the same text in the
   cells.
6. Close and reopen the **Tabellify** tab. *What you should see:* **Cells show** still has your
   choice.

## Open questions
1. **What the table shows first.** PRD Q1 says highlight text. (a) ✓ only until you choose,
   (b) highlight text at once. *Built: (a)*, because a saved table cannot keep the text yet
   (question 2), and because existing tables and CSV files would otherwise change on update.
   Changing it is one constant (`DEFAULT_MODE`).
2. **Text in saved tables.** (a) Not yet, (b) store it: `tables.json` schema 3, its own ADR and
   a new size limit (ADR-0018 "Revisit when"). *Built: (a). Recommended next: (b).*
3. **Page after each passage.** (a) Yes, (b) no. *Built: (a)*: PRD §6 asks that every cell can be
   traced to its source.
4. **Between passages in the CSV.** (a) A line break inside the cell, (b) "; " as in the
   Subcollection column. *Built: (a)*: highlights often contain "; " themselves.
