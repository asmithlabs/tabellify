# Export

Tabellify saves a table as a **CSV** file (for Numbers, LibreOffice, R, Python or any other
tool) or as an **Excel** file (`.xlsx`). The file contains **exactly what the table shows**: the same
columns in the same order and the same papers in the same order. Exporting never changes your
Zotero library.

## Export the workspace table

1. In the [Tabellify tab](Workspace), choose a collection and arrange the table the way you
   want it (sorting, manual order, column order).
2. Under the table, click **Export CSV**.
3. A save dialog titled **Export table as CSV** opens. It suggests a file name made of the
   collection's name and today's date, for example `Heat and health 2026-11-14.csv`. With
   several collections chosen, their names are used, separated by commas. Pick a
   folder, change the name if you like, and click the dialog's save button.

**What you should see:** under the button, "CSV saved:" followed by the file's location.

**Export Excel**, next to it, does the same with an Excel file; see
[The Excel file](#the-excel-file).

- **Cancel** in the dialog does nothing and shows no message.
- If a file with that name already exists, your computer's save dialog asks whether to
  replace it. Tabellify replaces the file only after you said yes there.
- The table is taken at the moment you click: changes in the library while the dialog is
  open do not end up in the file.
- Choosing another collection clears the "CSV saved:" line.

## Export from View table or a saved table

- In **View table**, **Export CSV** suggests the **Name** field as the file name, for example
  `Heat study 2026-11-14.csv`. If Name is empty, the collection name is used.
- In the **Saved tables** list, **Export CSV** exports that table's saved snapshot, named
  after the table.
- In a **Saved table** panel, **Export CSV** exports what is shown: the snapshot, or the live
  table after **Show live**.

**Export Excel** is next to **Export CSV** in all these places and works the same way.

See [Saved Tables](Saved-Tables). Characters that are not allowed in file names (such as
`/ \ ? * : | " < >`) are removed from the suggested name, and it is shortened to 80
characters. If nothing is left, the name starts with "Tabellify table".

## What is in the file

### Columns

**Title**, then **Subcollection** if the table shows that column (see below), then every
tag column in the order shown, then [your own columns](Table-Builder#your-own-columns), then two
number columns:
**Tags used (k)** and **Codebook tags (M)** (the k/M column, split in two so a spreadsheet can
calculate with it).

### Header rows

- **Two header rows** when the table on screen has group names:
  - row 1: the **group name above each of its tag columns** (repeated above every column of
    the group, so filters work); **empty above ungrouped tags** (the file does not use the
    word "Ungrouped"); empty above Title, k and M;
  - row 2: `Title`, the tag names, `Tags used (k)`, `Codebook tags (M)` (with
    `Subcollection` after `Title` when that column is shown; the cell above it in row 1 is
    empty).
  - above your own columns, row 1 reads **Your columns**.
- **One header row** (just row 2) when the table on screen has only one header row (no group
  has tags).

### One row per paper

- **Title** as shown; "(untitled)" for a paper without a title.
- **Tag cells:** `1` where the table shows ✓, **empty** otherwise. The ✓ follows the same
  counting rule as the screen, including **Also count tags on the paper itself**.
  While [**Cells show**](Table-Builder#what-the-tag-cells-show) is set to highlight text, the cell
  holds that text instead, as `text (p. 12) [comment]`, with one highlight per line inside the
  cell. A ✓ without any text is still `1`.
- **k and M:** the two numbers from the k/M cell. Both are empty when the table shows "–"
  (no codebook, or a codebook without tags).

### The Subcollection column

When the table on screen shows a [**Subcollection** column](Table-Builder#the-subcollection-column)
(the table covers more than one collection), the file has a `Subcollection` column right after
`Title`.

- Each cell holds the same text as the screen. A paper in two subcollections has both names
  in one cell, separated by "; ", for example `Asthma; COPD`. The paper is still one row.
- The group header rows you see while sorting by Subcollection ("Asthma · 3 papers") are
  **not** written to the file, so a spreadsheet can sort and filter the column.
- Collection names get the same formula guard as titles (see "File format" below).
- A table without the Subcollection column gives exactly the same file as before.

### Example

On screen: Title | **Ungrouped**: age | **Exposure**: Heat index, Temperature | k/M.
The file:

```
,,Exposure,Exposure,,
Title,age,Heat index,Temperature,Tags used (k),Codebook tags (M)
Smith 2020,1,,1,2,3
"Heat, humidity and health",,1,,1,3
(untitled),,,,0,3
```

### File format

- Comma-separated, one line per row, Windows-style line ends (CRLF) after every row.
- **UTF-8 with a byte-order mark (BOM)**, an invisible marker at the start of the file that
  makes Excel read accents and non-Latin titles correctly.
- Cells that contain a comma, a double quote or a line break are put in double quotes, and a
  double quote inside is written twice (the usual CSV rule, RFC 4180).
- **Formula guard:** a spreadsheet would run any cell that starts with `=`, `+`, `-` or `@` as
  a formula. A paper title or tag name could be made to do that on purpose. So when a text
  cell (title, tag, group name, subcollection name) starts with one of these characters (or a tab or line break,
  or their full-width forms), Tabellify puts an apostrophe `'` in front of it and quotes the
  cell. In the spreadsheet you see the text, not a formula result.

## The Excel file

**Export Excel** saves one sheet named "Table" with the same rows, columns and order as the CSV.
It differs in these ways:

- A group name is **one merged cell** above its tag columns.
- The header rows and the Title column **stay visible** while you scroll. Long text wraps.
- A ✓ is the number `1`, and k and M are numbers, so you can add them up.
- Titles and tags that start with `=`, `+`, `-` or `@` need no apostrophe: every text is stored
  as text, and the file never contains a formula.
- Excel allows 32,767 characters and 253 line breaks in one cell. A longer text is cut and ends
  with "…", and the message under the button says how many cells were cut. The CSV has all of it.

## Messages

- "CSV saved:" or "Excel file saved:" followed by the file's location: the export worked.
- "The save dialog could not be opened. Nothing was saved." Try again. If it keeps
  happening, [report a bug](Troubleshooting#reporting-a-bug).
- "The CSV file could not be saved." or "The Excel file could not be saved.", followed by the
  location. Pick another folder (for example Documents). The old
  file, if there was one, is unchanged.

Only one export runs at a time; the export buttons are disabled until it finishes.

## Planned

These are not available yet:

- Copying the table to the clipboard.
- Extra columns in the file, such as authors, year or item key.
