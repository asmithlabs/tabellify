# ADR-0028: Excel (XLSX) export: how the file is built and written

- **Status:** Accepted for building (owner's go-ahead to keep building, 2026-12-27). Merging this
  document confirms the decision as written.
- **Date:** 2026-12-26
- **Deciders:** Antonio Smith (owner), Claude (drafted)
- **Related:** spec `docs/features/008b-export-xlsx.md`; ADR-0017 (CSV export; its "Revisit when
  XLSX is added … own ADR"); ADR-0003 (no bundler); ADR-0011 (security review; "CSV/XLSX
  formula injection").

## Context
The PRD lists Excel export after CSV. An `.xlsx` file is a ZIP archive of small XML files.
Tabellify has no dependencies and no bundler, and the CSV writer may only write text
(`IOUtils.writeUTF8`, pinned by a test). So two things need a decision: what builds the ZIP and
XML, and which code may write bytes to a file the user chose.

## Decision
1. **Tabellify builds the file itself**, in a new pure file `src/content/xlsx-model.js`
   (`TabellifyXlsx`): the XML parts and a ZIP container **without compression** ("stored").
   No new dependency.
2. **Every text cell is typed as text** (an inline string, `t="inlineStr"`), and no `<f>` formula
   element is ever written. Excel does not run text cells, so the `'` guard of ADR-0017 §4 is
   not needed and titles stay as they are. k and M are number cells.
3. **XML safety:** `&`, `<` and `>` are escaped; characters XML 1.0 forbids are removed. The
   sheet name is always "Table" and no user text is used in a file name inside the archive.
4. **One writer.** `csv-export.js` keeps its single `writeUTF8` call. It gains exactly one
   `IOUtils.write(path, bytes, { tmpPath })` call with the same rules as ADR-0017 §1–§3: only the
   path the save dialog returned, atomic, no other `IOUtils` member. The write-guard test pins
   both calls. The filter and default extension become parameters limited to `csv` and `xlsx`.
5. **Limits:** Excel allows 32,767 characters and 253 line breaks in a cell, and 1,048,576 rows
   ([Excel specifications](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits)).
   A longer cell is cut with "…", and the status line says how many cells were cut.

**Checked 2026-12-26** with a throwaway script (not in the repository): a file built this way
passes `unzip -t`, opens in LibreOffice and openpyxl with frozen header rows, merged group
headers and line breaks, and `=HYPERLINK(…)` stays text. **Not checked:** Microsoft Excel and
Numbers; that is part of the smoke test.

## Alternatives considered
| Option | Pros | Cons |
|---|---|---|
| **A. Own writer, stored ZIP (chosen)** | No dependency; small; runs in Node tests; same bytes for the same table | About 200 lines of our own; files are larger (estimate: under 1 MB for 500 papers without highlight text) |
| B. A library (SheetJS, ExcelJS) | Many features | A large file in a privileged document, license and update work, against ADR-0003 |
| C. `nsIZipWriter` | Built into Firefox | Writes straight to the target path, so a failure leaves a broken file; cannot run in Node tests |
| D. `CompressionStream("deflate-raw")` on top of A | Smaller files | Asynchronous, one more API to verify. Can be added later without changing the format |
| E. A new writer file | CSV code untouched | A second file that may write anywhere the user picks |

## Consequences
- **Easier:** the owner opens tables in Excel without an import step; group names are merged
  above their columns; accents always work.
- **Harder:** the file that may write outside Tabellify's folder has two write calls to audit
  instead of one.
- **Follow-up:** security-auditor reviews the XML escaping and the changed write guard.
- **Revisit when:** files get too large (option D), or several sheets are wanted.
