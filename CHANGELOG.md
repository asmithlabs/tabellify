# Changelog

All notable changes to Tabellify are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[Semantic Versioning](https://semver.org/).

Security fixes are summarized here once fixed (see [SECURITY.md](SECURITY.md)); open findings
are never published.

## [Unreleased]

### Added
- **Saved tables keep everything the table shows** (Feature 007c, ADR-0030): the highlight text of
  the cells and your own columns, as they were when you saved. **Show live** uses the saved **Cells
  show** choice and today's own columns. This needs a new file format (`tables.json` schema 3).
  Older saved tables open unchanged, and the first save keeps the old file once as
  `tables.v2.json`. Tabellify 0.3.0 cannot open the new format.
- **Your own columns** (Feature 009). **Your columns…** above the table adds columns such as study
  design or sample size (text, number, choice, or yes or no); click a cell to type a value. A
  value belongs to the paper, so it shows in every collection. The columns can be sorted and are
  in **View table** and the exports. Kept in the new file `columns.json`, never in the Zotero
  library, and not synced.
- **Export Excel** (Feature 008b) next to every **Export CSV**: the same table as an `.xlsx` file,
  with group names merged above their columns, header rows and titles that stay visible, wrapped
  text and real numbers. A text over Excel's cell limit is cut with "…" and counted in the message.
- **Highlight text in the table** (Feature 006d). **Cells show** above the table switches the tag
  cells between ✓, the text of the highlights that carry the tag, and that text with your
  comments, each with its page. **View table** and **Export CSV** show the same. The counts
  and the sorting are unchanged.

## [0.3.0] - 2026-11-25

### Added
- **Several collections in one table** (Feature 011). A **Choose several…** button next to
  the collection list opens a **Choose collections** dialog with the collections of one
  library as checkboxes: ticking a parent includes its subcollections (also ones created
  later), unticking a subcollection leaves it out; **Show table** builds one table, each
  paper once. Choosing one collection from the list works as before.
- **Subcollection column** after Title whenever the table covers more than one collection: it
  names where each paper is filed (a paper in two subcollections names both). Sorting by it
  follows Zotero's collection order and adds a header row per group ("Asthma · 3 papers").
  **View table** shows the same; **Export CSV** adds a `Subcollection` column (places joined
  with "; ", formula guard applied, no group rows); a table without the column exports as
  before.
- Manual paper order is kept per choice of several collections. Saved tables keep the chosen
  collections; **Show live** rebuilds from them and notes any that are gone. The Saved tables
  filter **This collection** is now **Current selection**.
- Saved tables use a new file format (`tables.json` schema 2, ADR-0027). Tables saved with
  0.2.x open unchanged; the first save after updating keeps a one-time copy of the old file
  as `tables.v1.json`. Nothing is written to any Zotero library.

### Fixed
- **Choose several…** now opens with a clear message instead of failing silently when a
  library's collection tree cannot be shown (for example, an extremely deep chain of
  subcollections).
- The empty Saved tables list now says "No saved tables for this selection."

### Security
- Hardened the collection picker against very deeply nested collections, and Debug Output now
  records whether the one-time `tables.v1.json` backup copy was written.

## [0.2.1] - 2026-11-18

### Added
- Tabellify now has its own logo, shown as its icon in **Tools → Plugins**.

## [0.2.0] - 2026-11-18

First public release. Works with Zotero 10.0.x (`strict_min_version` 10.0,
`strict_max_version` 10.0.*). It includes everything listed under 0.1.0 below.

### Added
- **Group libraries** (Feature 003b). The collection list shows My Library and every group
  library you can see in Zotero: one heading per library, with its collections and
  subcollections under it. Tag counts, the per-paper table, manual order, **View table**,
  **Save table**, **Export CSV** and the reader section work the same for a group collection.
  Tag suggestions come from the chosen collection's library. Nothing is written to any
  library; the codebook is shared by all libraries.
- The **Saved tables** list and the saved table's info line show the library name. The
  collection list updates when a group is added, renamed or removed while the tab is open;
  if the chosen collection disappears, the table is cleared with a message.

### Fixed
- Manual paper orders of one library are no longer at risk when you reorder papers in
  another library.
- A manual paper order is kept while its collection is in the Zotero trash, so restoring the
  collection brings the order back. It is removed only when the collection is deleted for good.
- A saved table whose collection no longer exists no longer shows another library's name.

### Security
- Release integrity: every release file is listed in `updates.json` with its SHA-256 hash,
  which Zotero checks before installing an update. Releases are immutable and release tags
  are protected (ADR-0020).
- Another member of a shared group can no longer cause the loss of your saved paper order by
  moving a collection to the trash.

## [0.1.0] - 2026-11-16

Tagged but never published. Its contents first ship in 0.2.0. Works with Zotero 10.0.x
(`strict_min_version` 10.0, `strict_max_version` 10.0.*).

### Added
- **Workspace tab** (Features 001, 002). **Tools → Tabellify…** opens a **Tabellify** tab in
  the main Zotero window (also in full screen). Choosing it again selects the open tab. The
  tab closes when Tabellify is disabled or removed, when its window closes and when Zotero
  quits; it is not reopened after a restart. If Zotero's tab system is not available, the
  workspace opens as a separate window instead.
- **Collections and tag counts** (Features 003, 005). Choose a collection in My Library; its
  papers and those of all its subcollections are counted once each. A summary line reads
  "Tags used N/M · Papers P", plus "All codebook tags are used." when every codebook tag is
  used. By default only manual tags on highlights count; **Also count tags on the paper
  itself** adds the paper's own manual tags. Automatic tags never count. Counts update
  when tags change; **Refresh** recounts at once.
- **Codebook** (Features 004, 006a). Type tags and groups into the **Tags and groups** box,
  for example `Exposure(heat index, temperature), age`, and press Enter. Groups are
  optional; names with commas or brackets can be written in double quotes. Typing a tag
  that is already in another group moves it. Clear messages point at mistakes in the line.
  Group pills ("Exposure · 2", "Ungrouped · 1") show each group's size. **Edit groups and
  tags** renames or deletes groups and removes tags. The codebook is saved automatically.
- **Suggestions while typing** (Feature 006b). The **Tags and groups** box suggests tags
  from your library (item and highlight tags) and existing group names; ↓/↑ to choose, Tab
  or Enter to accept, Esc to close. **Create tag** adds a new name to the codebook only.
- **Per-paper table** (Features 005c, 006a, 006c). Columns: Title, one column per codebook
  tag under its group name (tags without a group under **Ungrouped**), and **k/M**. Sort by
  clicking Title, k/M or a tag; drag papers (or Option+↑/↓ on a paper's grip) into a
  **Manual order** that is kept per collection; drag tag columns and groups to reorder them;
  **Reset columns** restores the codebook order. Column and paper order are kept between
  sessions.
- **Regroup by dragging** (Feature 006c). Dropping a tag column on another column's header
  can move it into a group, out of a group, or turn a tag into a group name; a hint above
  the table says what the drop will do. Option+arrow keys do the same from the keyboard. A
  group whose last tag is dragged out becomes a tag again, so nothing disappears.
- **Tabellify tags section** (Feature 005b). In Zotero's right-hand pane (reader tabs and the
  library), a collapsible **Tabellify tags** section shows "k / M" for the paper and a
  checklist of every codebook tag (✓ used, ☐ not yet).
- **View table** (Feature 007a). Shows the finished table, read-only, in a panel over the
  workspace (inside the Tabellify tab), with Name and Description fields; **Export CSV** there suggests the Name as file name.
- **Saved tables** (Feature 007b). **Save table** keeps a table with its Name, Description,
  settings and a snapshot of its contents. The **Saved tables** list opens, exports and
  deletes them. A saved table opens as its snapshot; **Show live** rebuilds it from the
  library today, **Update snapshot** or **Save as new table** keep that version.
- **CSV export** (Feature 008). **Export CSV** saves the table as shown to a file you choose:
  two header rows (group names, then Title, tags, "Tags used (k)", "Codebook tags (M)"),
  `1` for ✓, UTF-8 with a byte-order mark so spreadsheets read accents, and protection
  against spreadsheet formulas hidden in titles or tag names.
- **Look** (Feature 005d). The workspace uses Tabellify's colour palette in light and dark
  mode, following Zotero's Color Scheme setting.

### Security
Hardening done before the first release (all fixed):
- Tabellify's Debug Output lines no longer include file paths or error messages, so logs are
  safer to paste into bug reports.
- Tabellify's data files are size-checked before they are read; a file that is too large is
  not read and never overwritten.
- Stricter automated checks keep library text from ever being treated as page markup, and
  keep private details out of log lines.
- The continuous-integration actions are pinned to exact versions.
- The `.xpi` is built only from files tracked in the repository.

### Known issues
- If Zotero crashes (or is forced to quit) while the Tabellify tab is open, Zotero may not
  reopen your other tabs (for example PDFs) at the next start. Your library is not
  affected; reopen the tabs by hand. See the wiki's Troubleshooting page.
- Removing Tabellify and installing it again in the same Zotero session can start a second
  copy (a Zotero 10 bug). Restart Zotero between Remove and Install.
- Uninstalling Tabellify keeps its `tabellify` folder in the Zotero data folder and the
  `extensions.tabellify.countItemTags` setting; the wiki's Data Safety and Privacy page
  explains how to remove them.
