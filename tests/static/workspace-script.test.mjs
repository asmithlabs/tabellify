// Feature 003 (prototype), static wiring checks for the workspace data browser:
//   - workspace.xhtml loads Zotero's include.js, then workspace.js, both inside <window>
//     (include.js must come first: it defines the `Zotero` global workspace.js uses)
//   - every Fluent ID that workspace.js refers to exists in tabellify.ftl, and every
//     element ID it looks up exists in workspace.xhtml
//   - workspace.js reads the library only through the APIs recorded for F003 in
//     docs/zotero-api-notes.md (a small allow-list of `Zotero.*` names)
// Feature 004 adds:
//   - codebook-model.js and codebook-store.js load after include.js and before workspace.js
//   - the codebook Fluent IDs used from JS (string list, status calls, model error IDs) exist
//   - codebook-store.js uses only `Zotero.DataDirectory.dir`; codebook-model.js no Zotero
// Feature 005 (AC14) adds:
//   - tag-monitor-model.js loads after codebook-model.js and before workspace.js, and uses
//     no Zotero / DOM / IOUtils globals
//   - the tag monitor's Fluent IDs (MONITOR_STRINGS) exist; the allow-list gains exactly
//     `Zotero.Items.get` (attachments → items) and the two Notifier methods
//   - lifecycle symmetry for the Notifier observer: exactly one registerObserver( call, at
//     least one unregisterObserver( call, and onUnload unregisters it
// Owner decision 2026-11-13 (count item tags switch) adds:
//   - the checkbox exists, its Fluent ID exists, its change listener is removed on unload
//   - workspace.js reads and writes only the pref extensions.tabellify.countItemTags, global,
//     through TabellifyTagMonitor.COUNT_ITEM_TAGS_PREF; no other file in src/ sets a pref
// Feature 005c (AC11) adds:
//   - table-layout-model.js loads after tag-monitor-model.js and before workspace.js, and
//     uses no Zotero / DOM / IOUtils globals
//   - the layout Fluent IDs (LAYOUT_STRINGS) exist; the Zotero allow-list gains NO entry
//   - every listener added to the table and the table toolbar is removed in onUnload
//   - workspace.js never reads drag data back (no `getData(`), and sets only the private
//     application/x-tabellify-* drag types
// Owner decision 2026-11-13 (codebook tag columns) adds:
//   - the old summary columns (In, All tags, Details / Show remaining) and their Fluent IDs
//     are gone; the header has a fixed Title first and k/M last, and a second row for tags
//   - tag names never go into a CSS selector (only numeric paper IDs are interpolated)
//   - the drag data of a column is only its kind, never a codebook name
// Feature 005c T6 (ADR-0014) adds:
//   - layout-store.js loads after table-layout-model.js and before workspace.js, and uses
//     no Zotero global at all (workspace.js passes it the folder from the codebook store)
//   - the pending layout-save timer is cleared on unload; layout messages are formatted
// Feature 006a (AC17) adds:
//   - script order: codebook-model, codebook-store, tag-script-model, tag-monitor-model,
//     table-layout-model, layout-store, workspace
//   - tag-script-model.js uses no Zotero / DOM / IOUtils globals
//   - the removed Fluent IDs and element IDs (tag monitor section, group cards, chip lists,
//     summary cards, Add group / Add tag / Pick from library) are gone from src/
//   - every new Fluent ID exists, starts with tabellify-, and the ones shown from JS are
//     formatted at start-up (including the parser's error IDs)
//   - the script box's listeners (keydown, input; delegated on the section) are removed in
//     onUnload; the Zotero allow-list gains no entry
// Feature 006b (AC12) adds:
//   - script-suggest-model.js loads after tag-script-model.js, before tag-monitor-model.js,
//     and uses no Zotero / DOM / IOUtils globals
//   - the script box is a combobox with a hidden listbox; option IDs are built from the
//     option's index, never from its name
//   - the new delegated listeners (focusin, focusout, mousedown) are removed in onUnload
//   - the new Fluent IDs exist, start with tabellify-, and are formatted at start-up
//   - the tag list is marked stale on "item-tag" before the no-collection early return; the
//     Zotero allow-list above gains no entry
// Feature 008 (AC17) adds:
//   - script order: …, layout-store, csv-model, csv-export, workspace
//   - csv-model.js uses no Zotero / DOM / IOUtils / ChromeUtils globals; workspace.js never
//     touches IOUtils, ChromeUtils or FilePicker (csv-export.js does, ADR-0017)
//   - the export Fluent IDs exist, start with tabellify-, and are formatted at start-up; the
//     new element IDs exist; the "Export CSV" click listener is removed in onUnload, which
//     also sets `unloaded`; the actions block is hidden with the table; the Zotero
//     allow-list gains no entry
// Feature 007a (AC16) adds:
//   - the "View table" button sits left of "Export CSV"; the modal is an html:dialog at the
//     end of the page with no method="dialog" form
//   - VIEW_STRINGS exist, start with tabellify-, are formatted at start-up and are part of
//     the Fluent list check; the new markup Fluent IDs exist and have no arguments
//   - the four new listeners are added in init and removed in onUnload; showModal appears
//     only in workspace.js; the Zotero allow-list gains no entry
// Feature 007b (AC22) adds:
//   - script order: …, layout-store, saved-tables-model, tables-store, csv-model, …
//   - saved-tables-model.js uses no Zotero / DOM / IOUtils / PathUtils / Services /
//     ChromeUtils globals and no clock; tables-store.js no Zotero (folder from the codebook
//     store)
//   - SAVED_STRINGS exist, start with tabellify-, have no arguments, are formatted at
//     start-up and are part of the Fluent list check (with the model's ERR_ IDs)
//   - the "Saved tables" markup (closed <details> between the monitor lines and the
//     codebook), the modal's new parts; the three new listeners are added in init and
//     removed in onUnload; table IDs never go into a selector; the Zotero allow-list
//     gains no entry

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const read = (p) => readFileSync(join(srcDir, p), "utf8");
const xhtml = read("content/workspace.xhtml").replace(/<!--[\s\S]*?-->/g, "");
/** Source text without JS comments (so teaching comments can name any API). */
const code = (p) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const js = code("content/workspace.js");
const modelJs = code("content/codebook-model.js");
const storeJs = code("content/codebook-store.js");
const monitorJs = code("content/tag-monitor-model.js");
const scriptJs = code("content/tag-script-model.js");
const suggestJs = code("content/script-suggest-model.js");
const layoutModelJs = code("content/table-layout-model.js");
const layoutStoreJs = code("content/layout-store.js");
const csvModelJs = code("content/csv-model.js");
const savedModelJs = code("content/saved-tables-model.js");
const tablesStoreJs = code("content/tables-store.js");
const ftlIds = new Set([...read("locale/en-US/tabellify.ftl").matchAll(/^(tabellify-[\w-]+)\s*=/gm)].map((m) => m[1]));

test("F003: workspace.xhtml loads include.js, then workspace.js, inside <window>", () => {
  const root = xhtml.search(/<window[\s>]/);
  const include = xhtml.search(/<script\s+src="chrome:\/\/zotero\/content\/include\.js"\s*\/>/);
  const own = xhtml.search(/<script\s+src="chrome:\/\/tabellify\/content\/workspace\.js"\s*\/>/);
  const end = xhtml.search(/<\/window>/);
  assert.ok(include > root && include < end, "include.js script must be inside <window>");
  assert.ok(own > include && own < end, "workspace.js must come after include.js, inside <window>");
});

test("F004: codebook-model.js and codebook-store.js load after include.js, before workspace.js", () => {
  const pos = (file) => xhtml.search(new RegExp(`<script\\s+src="${file.replace(/[./]/g, "\\$&")}"\\s*/>`));
  const include = pos("chrome://zotero/content/include.js");
  const model = pos("chrome://tabellify/content/codebook-model.js");
  const store = pos("chrome://tabellify/content/codebook-store.js");
  const own = pos("chrome://tabellify/content/workspace.js");
  assert.ok(include >= 0 && model >= 0 && store >= 0 && own >= 0, "a script tag is missing");
  assert.ok(include < model, "codebook-model.js must come after include.js");
  assert.ok(model < store, "codebook-store.js must come after codebook-model.js (it uses the model)");
  assert.ok(store < own, "workspace.js must come after codebook-store.js");
});

test("F004: codebook Fluent IDs used from JS exist in tabellify.ftl", () => {
  // 1. The lists workspace.js formats at start-up (F004 codebook, F005 tag monitor).
  const listed = ["CODEBOOK_STRINGS", "MONITOR_STRINGS", "COLLECTION_STRINGS", "LAYOUT_STRINGS", "EXPORT_STRINGS", "VIEW_STRINGS", "SAVED_STRINGS", "OWN_STRINGS"].flatMap((name) => {
    const list = new RegExp(`${name}:\\s*\\[([\\s\\S]*?)\\]`).exec(js)?.[1] ?? "";
    return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  });
  // 2. IDs passed to showCodebookStatus / text / actionButton as literals.
  const literal = [...js.matchAll(/(?:showCodebookStatus|showExportStatus|text|actionButton)\(\s*(?:"[^"]*",\s*)?"(tabellify-[^"]+)"/g)]
    .map((m) => m[1]);
  // 3. The model's refusal reasons (ERR_… constants).
  const errors = [...modelJs.matchAll(/\bERR_\w+:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(listed.length >= 10 && literal.length >= 5 && errors.length >= 6, "check is vacuous");
  for (const id of [...listed, ...literal, ...errors]) {
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  // Every ID shown by text()/showCodebookStatus must have been formatted at start-up.
  for (const id of literal) assert.ok(listed.includes(id), `${id} is not in CODEBOOK_STRINGS, MONITOR_STRINGS, COLLECTION_STRINGS, LAYOUT_STRINGS, EXPORT_STRINGS, VIEW_STRINGS, SAVED_STRINGS or OWN_STRINGS`);
});

test("F003: Fluent IDs used in workspace.js exist in tabellify.ftl", () => {
  // Fluent IDs reach JS only through formatValue(...); elements in the xhtml carry their own
  // data-l10n-id, which tests/static/l10n-and-window.test.mjs already checks.
  const ids = [...js.matchAll(/formatValue\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.ok(ids.includes("tabellify-untitled"), "formatValue ID not found (check is vacuous)");
  for (const id of ids) assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
});

test("F003: element IDs looked up by workspace.js exist in workspace.xhtml", () => {
  const ids = [
    ...[...js.matchAll(/\bel\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]),
    ...[...js.matchAll(/showStatus\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]),
  ];
  assert.ok(ids.length >= 4, "expected several element lookups");
  for (const id of ids) assert.match(xhtml, new RegExp(`\\bid="${id}"`), `#${id} missing from workspace.xhtml`);
});

test("F003: workspace.js uses only the Zotero APIs recorded for F003", () => {
  const ALLOWED = new Set([
    "Zotero.debug",
    "Zotero.logError",
    "Zotero.initializationPromise",
    "Zotero.Libraries.userLibraryID",
    "Zotero.Libraries.get",
    "Zotero.Collections.getByLibrary",
    "Zotero.Collections.get",
    // F004: library tag names for "Pick from library" (read-only SELECT).
    "Zotero.Tags.getAll",
    // F005: attachment IDs → attachment items, to reach their annotations (read-only).
    "Zotero.Items.get",
    // F005: live updates (an observer only listens; registered and unregistered here).
    "Zotero.Notifier.registerObserver",
    "Zotero.Notifier.unregisterObserver",
    // Owner decision 2026-11-13: the "Also count tags on the paper itself" switch (a pref).
    "Zotero.Prefs.get",
    "Zotero.Prefs.set",
    // F003b: the group libraries for the collection dropdown (read-only, in memory).
    "Zotero.Groups.getAll",
  ]);
  const used = new Set([...js.matchAll(/\bZotero(?:\.[A-Za-z_$][\w$]*)+/g)].map((m) => m[0]));
  assert.ok(used.size > 0, "no Zotero calls found (check is vacuous)");
  for (const name of used) assert.ok(ALLOWED.has(name), `${name} is not in the F003 allow-list`);
});

test("F004: codebook-store.js uses only Zotero.DataDirectory.dir; codebook-model.js no Zotero", () => {
  const used = new Set([...storeJs.matchAll(/\bZotero(?:\.[A-Za-z_$][\w$]*)+/g)].map((m) => m[0]));
  assert.deepEqual([...used], ["Zotero.DataDirectory.dir"]);
  assert.doesNotMatch(modelJs, /\bZotero\b/);
  // The data directory is read in exactly one place in src/ (spec F004).
  assert.doesNotMatch(js, /\bDataDirectory\b/);
});

test("F005: tag-monitor-model.js loads after codebook-model.js, before workspace.js", () => {
  const pos = (file) => xhtml.search(new RegExp(`<script\\s+src="${file.replace(/[./]/g, "\\$&")}"\\s*/>`));
  const model = pos("chrome://tabellify/content/codebook-model.js");
  const monitor = pos("chrome://tabellify/content/tag-monitor-model.js");
  const own = pos("chrome://tabellify/content/workspace.js");
  assert.ok(model >= 0 && monitor >= 0 && own >= 0, "a script tag is missing");
  assert.ok(model < monitor, "tag-monitor-model.js must come after codebook-model.js");
  assert.ok(monitor < own, "tag-monitor-model.js must come before workspace.js");
});

test("F005: tag-monitor-model.js uses no Zotero / DOM / IOUtils globals", () => {
  assert.match(monitorJs, /var TabellifyTagMonitor\b/, "model not found (check is vacuous)");
  assert.doesNotMatch(monitorJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
});

test("F005: every MONITOR_STRINGS ID exists in tabellify.ftl and starts with tabellify-monitor-", () => {
  const list = /MONITOR_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  // F006a removed the per-group card and chip strings, leaving the summary line's.
  assert.ok(ids.length >= 5, "MONITOR_STRINGS not found (check is vacuous)");
  for (const id of ids) {
    assert.match(id, /^tabellify-monitor-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
});

test("F005: Fluent is used without arguments (no formatValue(id, args), no setAttributes)", () => {
  // F011: one exception, a number through numericArgs in setCountText (plural texts such as
  // "3 papers"); no other formatValue call has arguments.
  const withArgs = [...js.matchAll(/formatValue\(\s*[^)]*,[^\n]*/g)].map((m) => m[0]);
  assert.deepEqual(withArgs, ["formatValue(id, this.numericArgs({ count }));"]);
  assert.doesNotMatch(js, /\bsetAttributes\s*\(/);
  assert.doesNotMatch(js, /data-l10n-args/);
});

test("F005: Notifier observer symmetry (one register, unregister on unload, debounce cleared)", () => {
  assert.equal((js.match(/\bregisterObserver\s*\(/g) ?? []).length, 1, "exactly one registerObserver( call");
  assert.ok((js.match(/\bunregisterObserver\s*\(/g) ?? []).length >= 1, "at least one unregisterObserver( call");
  // onUnload must call the unregister helper.
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.ok(onUnload.length > 0, "onUnload not found (check is vacuous)");
  assert.match(onUnload, /unregisterMonitorObserver\(/);
  // The helper clears the pending debounce timer, and onNotify checks its document first.
  const helper = /unregisterMonitorObserver\(reason\)\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(helper, /clearTimeout\(/);
  assert.match(helper, /Zotero\.Notifier\.unregisterObserver\(/);
  const onNotify = /onNotify:\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(onNotify, /document\.defaultView/);
  assert.match(onNotify, /unregisterMonitorObserver\(/);
});

test("Count-item-tags switch: checkbox, Fluent ID and listener symmetry", () => {
  assert.match(xhtml, /<html:input id="tabellify-monitor-count-item-tags" type="checkbox"\/>/);
  assert.match(xhtml, /data-l10n-id="tabellify-monitor-count-item-tags"/);
  assert.ok(ftlIds.has("tabellify-monitor-count-item-tags"), "Fluent ID missing from tabellify.ftl");
  assert.match(js, /\.addEventListener\("change", this\.onCountItemTagsChange\)/);
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(onUnload, /removeEventListener\("change", TabellifyWorkspace\.onCountItemTagsChange\)/);
  // The recount passes the switch to the model.
  assert.match(js, /summarize\([^)]*\{\s*countItemTags: this\.countItemTags,?\s*\}\)/);
});

test("Count-item-tags switch: only this pref, global, by the model's name; only workspace.js sets it", () => {
  assert.match(monitorJs, /COUNT_ITEM_TAGS_PREF:\s*"extensions\.tabellify\.countItemTags"/);
  const calls = [...js.matchAll(/Zotero\.Prefs\.(get|set)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`);
  assert.deepEqual(calls, [
    "get(TabellifyTagMonitor.COUNT_ITEM_TAGS_PREF, true)",
    "set(TabellifyTagMonitor.COUNT_ITEM_TAGS_PREF, W.countItemTags, true)",
    // F006d: the "Cells show" choice.
    "get(TabellifyCellContent.PREF, true)",
    "set(TabellifyCellContent.PREF, W.cellContent, true)",
  ]);
  assert.doesNotMatch(js, /Zotero\.Prefs\.clear\b/);
  // No other source file writes a pref.
  for (const f of ["tabellify.js", "bootstrap.js", "reader-tags.js", "content/codebook-model.js",
    "content/codebook-store.js", "content/tag-monitor-model.js"]) {
    assert.doesNotMatch(code(f), /Prefs\.(?:set|clear)\b|setBoolPref|setStringPref|setIntPref/, f);
  }
});

test("F006d AC9: cell-content-model.js uses no Zotero / DOM / IOUtils globals", () => {
  const model = code("content/cell-content-model.js");
  assert.match(model, /var TabellifyCellContent\b/, "model not found (check is vacuous)");
  assert.match(model, /PREF:\s*"extensions\.tabellify\.cellContent"/);
  assert.doesNotMatch(model, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
});

test("F006d AC9: the Cells show list: markup, Fluent IDs, one option per mode, listener symmetry", () => {
  const select = /<html:select id="tabellify-cell-content">([\s\S]*?)<\/html:select>/.exec(xhtml)?.[1] ?? "";
  assert.deepEqual([...select.matchAll(/value="([^"]+)" data-l10n-id="tabellify-cell-content-([^"]+)"/g)].map((m) => [m[1], m[2]]),
    [["presence", "presence"], ["highlights", "highlights"], ["comments", "comments"]]);
  assert.match(xhtml, /<html:label for="tabellify-cell-content" data-l10n-id="tabellify-cell-content-label">/);
  for (const id of ["label", "presence", "highlights", "comments"]) assert.ok(ftlIds.has(`tabellify-cell-content-${id}`), id);
  assert.ok(ftlIds.has("tabellify-cell-page") && ftlIds.has("tabellify-view-cells-not-saved"));
  assert.match(js, /cellSelect\.addEventListener\("change", this\.onCellContentChange\)/);
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(onUnload, /removeEventListener\("change", TabellifyWorkspace\.onCellContentChange\)/);
});

test("F006d AC8: workspace.js only reads the annotation fields recorded for F006d", () => {
  const used = [...js.matchAll(/\.(annotation[A-Z]\w*)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), ["annotationComment", "annotationPageLabel", "annotationSortIndex", "annotationText"]
    .concat("annotationErrors", "annotationTags").sort());
  // A setter would change the library when saved: none of the fields is ever assigned.
  assert.doesNotMatch(js, /\.annotation(?:Text|Comment|PageLabel|SortIndex)\s*=[^=]/);
});

test("F005c AC11: table-layout-model.js loads after tag-monitor-model.js, before workspace.js", () => {
  const pos = (file) => xhtml.search(new RegExp(`<script\\s+src="${file.replace(/[./]/g, "\\$&")}"\\s*/>`));
  const monitor = pos("chrome://tabellify/content/tag-monitor-model.js");
  const layout = pos("chrome://tabellify/content/table-layout-model.js");
  const own = pos("chrome://tabellify/content/workspace.js");
  assert.ok(monitor >= 0 && layout >= 0 && own >= 0, "a script tag is missing");
  assert.ok(monitor < layout, "table-layout-model.js must come after tag-monitor-model.js");
  assert.ok(layout < own, "table-layout-model.js must come before workspace.js");
});

test("F005c AC11: table-layout-model.js uses no Zotero / DOM / IOUtils globals", () => {
  assert.match(layoutModelJs, /var TabellifyTableLayout\b/, "model not found (check is vacuous)");
  assert.doesNotMatch(layoutModelJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
});

test("F005c AC11: every LAYOUT_STRINGS ID exists in tabellify.ftl and starts with tabellify-table- (F006c: or tabellify-regroup- / tabellify-drop-hint-)", () => {
  const list = /LAYOUT_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 3, "LAYOUT_STRINGS not found (check is vacuous)");
  for (const id of ids) {
    assert.match(id, /^tabellify-(?:table|regroup|drop-hint)-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  // The new header/toolbar IDs set in workspace.xhtml exist too.
  for (const id of ["tabellify-column-move", "tabellify-column-title", "tabellify-column-count",
    "tabellify-table-manual-order", "tabellify-table-clear-manual", "tabellify-table-reset-columns"]) {
    assert.match(xhtml, new RegExp(`data-l10n-id="${id}"`), `${id} not used in workspace.xhtml`);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
});

test("F005c AC11: table and toolbar listeners are added in init and removed in onUnload", () => {
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.ok(onUnload.length > 0, "onUnload not found (check is vacuous)");
  const pairs = [
    ["table", "click", "onTableClick"],
    ["table", "dragstart", "onTableDragStart"],
    ["table", "dragover", "onTableDragOver"],
    ["table", "dragleave", "onTableDragLeave"],
    ["table", "drop", "onTableDrop"],
    ["table", "dragend", "onTableDragEnd"],
    ["table", "keydown", "onTableKeydown"],
  ];
  for (const [, type, handler] of pairs) {
    assert.match(js, new RegExp(`table\\.addEventListener\\("${type}", this\\.${handler}\\)`), `${type} not added`);
    assert.match(onUnload, new RegExp(`table\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${handler}\\)`), `${type} not removed`);
  }
  assert.match(js, /el\("tabellify-table-toolbar"\)\.addEventListener\("click", this\.onToolbarClick\)/);
  assert.match(onUnload, /el\("tabellify-table-toolbar"\)\s*\?\.removeEventListener\("click", TabellifyWorkspace\.onToolbarClick\)/);
  // Every addEventListener in workspace.js names a handler that onUnload removes (or is the
  // window's own { once: true } load/unload pair).
  const added = [...js.matchAll(/addEventListener\("([\w]+)", (?:this|TabellifyWorkspace)\.(\w+)/g)].map((m) => `${m[1]}:${m[2]}`);
  const removed = new Set([...onUnload.matchAll(/removeEventListener\("([\w]+)", TabellifyWorkspace\.(\w+)\)/g)].map((m) => `${m[1]}:${m[2]}`));
  assert.ok(added.length >= 15, "listeners not found (check is vacuous)");
  for (const a of added) assert.ok(removed.has(a), `${a} is added but not removed in onUnload`);
});

test("F005c AC11: drag data is never read back; only private drag types are set", () => {
  assert.doesNotMatch(read("content/workspace.js"), /getData\(/);
  const types = [...js.matchAll(/_DRAG_TYPE:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(types.sort(), ["application/x-tabellify-column", "application/x-tabellify-row"]);
  const setData = [...js.matchAll(/\.setData\(\s*([^,]+),/g)].map((m) => m[1].trim());
  assert.ok(setData.length === 2, "expected two setData calls (column and row)");
  for (const arg of setData) assert.match(arg, /^W\.(?:COLUMN|ROW)_DRAG_TYPE$/);
});

test("F005c T6: layout-store.js loads after table-layout-model.js, before workspace.js; no Zotero in it", () => {
  const pos = (file) => xhtml.search(new RegExp(`<script\\s+src="${file.replace(/[./]/g, "\\$&")}"\\s*/>`));
  const model = pos("chrome://tabellify/content/table-layout-model.js");
  const store = pos("chrome://tabellify/content/layout-store.js");
  const own = pos("chrome://tabellify/content/workspace.js");
  assert.ok(model >= 0 && store >= 0 && own >= 0, "a script tag is missing");
  assert.ok(model < store, "layout-store.js must come after table-layout-model.js (it uses the model)");
  assert.ok(store < own, "layout-store.js must come before workspace.js");
  assert.match(layoutStoreJs, /var TabellifyLayoutStore\b/, "store not found (check is vacuous)");
  assert.doesNotMatch(layoutStoreJs, /\bZotero\b/);
  // The folder comes from the codebook store (one place reads the data directory).
  assert.match(js, /this\.layoutDir = TabellifyCodebookStore\.dataDir\(\)/);
});

test("F005c T6: the layout-save timer is cleared on unload; layout messages are formatted", () => {
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(onUnload, /stopLayoutSaveTimer\(/);
  const helper = /stopLayoutSaveTimer\(\)\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.match(helper, /clearTimeout\(this\.layoutSaveTimer\)/);
  const list = /LAYOUT_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const shown = [...js.matchAll(/showLayoutStatus\(\s*"(tabellify-[^"]+)"/g)].map((m) => m[1]);
  assert.ok(shown.length >= 3, "showLayoutStatus calls not found (check is vacuous)");
  for (const id of shown) assert.ok(ids.has(id), `${id} is not in LAYOUT_STRINGS`);
  // Ternary IDs passed through a variable are listed too.
  for (const id of ["tabellify-table-layout-newer", "tabellify-table-layout-load-error"]) assert.ok(ids.has(id), id);
});

test("Owner 2026-11-13: old summary columns and detail rows are gone (markup, code, Fluent)", () => {
  const ftl = read("locale/en-US/tabellify.ftl");
  for (const id of ["tabellify-column-tags", "tabellify-column-in", "tabellify-column-details",
    "tabellify-column-codebook", "tabellify-column-grip", "tabellify-monitor-show-remaining",
    "tabellify-monitor-hide-remaining", "tabellify-monitor-present"]) {
    assert.ok(!ftlIds.has(id), `${id} is still in tabellify.ftl`);
    assert.ok(!ftl.includes(id), `${id} is still mentioned in tabellify.ftl`);
    assert.ok(!js.includes(id), `${id} is still used in workspace.js`);
    assert.ok(!xhtml.includes(id), `${id} is still used in workspace.xhtml`);
  }
  assert.doesNotMatch(xhtml, /data-column=/);
  assert.doesNotMatch(js, /toggle-paper|expandedPaperIds|tabellify-monitor-detail|allTags/);
  assert.doesNotMatch(js, /COLUMN_IDS|normalizeColumnOrder|columnOrder\b/);
});

test("Owner 2026-11-13: header = grip, Title, (tag groups), k/M; tag row and <colgroup> exist", () => {
  const groupRow = /<html:tr id="tabellify-items-group-row"[^>]*>([\s\S]*?)<\/html:tr>/.exec(xhtml)?.[1] ?? "";
  const order = [...groupRow.matchAll(/class="(tabellify-col-[\w-]+)/g)].map((m) => m[1]);
  // F011: the Subcollection header (hidden unless shown) sits right after Title.
  assert.deepEqual(order, ["tabellify-col-grip", "tabellify-col-title", "tabellify-col-place", "tabellify-col-count"]);
  assert.match(groupRow, /id="tabellify-items-count-header"/);
  assert.match(groupRow, /id="tabellify-items-place-header"[^>]*hidden="hidden"/);
  assert.match(groupRow, /data-sort="subcollection"/);
  assert.match(groupRow, /data-sort="title"/);
  assert.match(groupRow, /data-sort="count"/);
  assert.match(xhtml, /<html:tr id="tabellify-items-tag-row"/);
  assert.match(xhtml, /<html:colgroup id="tabellify-items-cols">/);
  // Group headers are inserted before k/M, so k/M stays last.
  assert.match(js, /groupRow\.insertBefore\(th, countHeader\)/);
  assert.match(js, /tr\.append\(this\.rowGripCell\(paper\), title, \.\.\.\(place \? \[place\] : \[\]\), \.\.\.tagCells, \.\.\.ownCells, count\)/);
});

test("Owner 2026-11-13: only numeric paper IDs are put into CSS selectors (never tag names)", () => {
  const interpolated = [...js.matchAll(/querySelector(?:All)?\(\s*`([^`]*)`/g)]
    .flatMap((m) => [...m[1].matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1].trim()));
  assert.ok(interpolated.length >= 1, "no interpolated selectors found (check is vacuous)");
  for (const expr of interpolated) assert.match(expr, /^(?:id|Number\(paperId\))$/, `selector built from ${expr}`);
  // The column drag carries only its kind.
  assert.match(js, /dt\.setData\(W\.COLUMN_DRAG_TYPE, grip\.dataset\.grip\)/);
});

// ---------------------------------------------------------------------------------------
// Feature 006a AC17
// ---------------------------------------------------------------------------------------

test("F006a AC17 / F006b AC12 / F006c AC15 / F008 AC17 / F007b AC22: script order is model, store, tag script, suggestions, tag monitor, layout model, regroup model, layout store, saved-tables model, tables store, CSV model, CSV writer, workspace", () => {
  const scripts = [...xhtml.matchAll(/<script\s+src="chrome:\/\/tabellify\/content\/([\w-]+\.js)"\s*\/>/g)].map((m) => m[1]);
  assert.deepEqual(scripts, [
    "codebook-model.js",
    "codebook-store.js",
    "tag-script-model.js",
    "script-suggest-model.js",
    "tag-monitor-model.js",
    // F011 (ADR-0027 §5): the selection model, after the tag monitor model.
    "selection-model.js",
    "table-layout-model.js",
    "regroup-model.js",
    "layout-store.js",
    // F009 (ADR-0029): your own columns, after the tag monitor model (compareText).
    "custom-columns-model.js",
    "columns-store.js",
    "saved-tables-model.js",
    "tables-store.js",
    // F006d: what the tag cells show, before the CSV model that uses it.
    "cell-content-model.js",
    "csv-model.js",
    // F008b: the Excel builder uses the CSV model's rows.
    "xlsx-model.js",
    "csv-export.js",
    "workspace.js",
  ]);
});

test("F006a AC17: tag-script-model.js uses no Zotero / DOM / IOUtils globals", () => {
  assert.match(scriptJs, /var TabellifyTagScript\b/, "parser not found (check is vacuous)");
  assert.doesNotMatch(scriptJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
});

test("F006a AC17: removed Fluent IDs and element IDs are gone from src/", () => {
  const ftl = read("locale/en-US/tabellify.ftl");
  const removedFluent = [
    "tabellify-workspace-description", "tabellify-codebook-heading", "tabellify-codebook-intro",
    "tabellify-codebook-group-placeholder", "tabellify-codebook-add-group", "tabellify-codebook-empty",
    "tabellify-codebook-tag-placeholder", "tabellify-codebook-add-tag", "tabellify-codebook-pick-placeholder",
    "tabellify-codebook-delete-confirm", "tabellify-codebook-no-tags", "tabellify-monitor-heading",
    "tabellify-monitor-used", "tabellify-monitor-remaining", "tabellify-monitor-none",
    "tabellify-monitor-paper-one", "tabellify-monitor-paper-other", "tabellify-monitor-remaining-count",
  ];
  // Whole-ID matches only ("tabellify-monitor-used" must not match a longer ID that starts the same).
  const has = (text, id) => new RegExp(`${id}(?![\\w-])`).test(text);
  // "tabellify-monitor-used" is also the kept ELEMENT id of the summary's first part (spec:
  // element IDs that stay), so for it only Fluent uses are checked in the code.
  const keptElementIds = new Set(["tabellify-monitor-used"]);
  for (const id of removedFluent) {
    assert.ok(!ftlIds.has(id), `${id} is still in tabellify.ftl`);
    assert.ok(!has(ftl, id), `${id} is still mentioned in tabellify.ftl`);
    if (keptElementIds.has(id)) {
      assert.ok(!xhtml.includes(`data-l10n-id="${id}"`), `${id} is still a Fluent ID in workspace.xhtml`);
      assert.ok(!new RegExp(`(?:text|formatValue)\\(\\s*"${id}"`).test(js), `${id} is still shown from workspace.js`);
      const listed = /MONITOR_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
      assert.ok(!has(listed, id), `${id} is still in MONITOR_STRINGS`);
      continue;
    }
    assert.ok(!has(js, id), `${id} is still used in workspace.js`);
    assert.ok(!has(xhtml, id), `${id} is still used in workspace.xhtml`);
  }
  const removedElements = [
    "tabellify-tag-monitor", "tabellify-monitor-header", "tabellify-monitor-groups",
    "tabellify-monitor-remaining-total", "tabellify-codebook-add-row", "tabellify-codebook-group-input",
    "tabellify-codebook-add-group", "tabellify-codebook-empty",
  ];
  for (const id of removedElements) {
    assert.ok(!has(xhtml, id), `#${id} is still in workspace.xhtml`);
    // Element lookups only ("tabellify-tag-monitor" is also the Notifier observer's debug label).
    assert.ok(!js.includes(`el("${id}")`), `#${id} is still looked up in workspace.js`);
  }
  // The removed code paths: per-group cards, chip lists, the pick-from-library list,
  // the delete confirmation, and the v1 edits.
  assert.doesNotMatch(js, /usedTagLabel|tagList\(|pick-tag|add-tag|add-group|confirmDeleteGroupId|onCodebookChange/);
  assert.doesNotMatch(js, /addTagToGroup|removeTagFromGroup|availableTags/);
});

test("F006a AC17: new Fluent IDs exist; JS-shown ones (and the parser's errors) are formatted at start-up", () => {
  const added = [
    "tabellify-script-label", "tabellify-script-placeholder", "tabellify-script-help",
    "tabellify-script-error-unbalanced", "tabellify-script-error-empty-tag", "tabellify-script-error-empty-group",
    "tabellify-script-error-nested", "tabellify-script-error-missing-comma", "tabellify-script-error-unclosed-quote",
    "tabellify-script-error-duplicate", "tabellify-script-nothing-new", "tabellify-script-moved",
    "tabellify-pills-label", "tabellify-pill-ungrouped", "tabellify-pill-tags",
    "tabellify-codebook-edit", "tabellify-codebook-ungrouped",
  ];
  for (const id of added) {
    assert.match(id, /^tabellify-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  // Set in workspace.xhtml with data-l10n-id.
  for (const id of ["tabellify-script-label", "tabellify-script-help", "tabellify-codebook-edit"]) {
    assert.match(xhtml, new RegExp(`data-l10n-id="${id}"`), `${id} not used in workspace.xhtml`);
  }
  // Shown from JS: formatted once in CODEBOOK_STRINGS.
  const list = /CODEBOOK_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const formatted = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const errors = [...scriptJs.matchAll(/\bERR_\w+:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(errors.length, 7, "parser error IDs not found (check is vacuous)");
  for (const id of [...errors, ...added.filter((id) => !["tabellify-script-label", "tabellify-script-help", "tabellify-codebook-edit"].includes(id))]) {
    assert.ok(formatted.has(id), `${id} is not in CODEBOOK_STRINGS`);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  // The heading text (spec Q9); the tab title stays "Tabellify".
  assert.match(read("locale/en-US/tabellify.ftl"), /^tabellify-workspace-title = Tabellify Codebook$/m);
  assert.match(read("locale/en-US/tabellify.ftl"), /^tabellify-tab-title = Tabellify$/m);
});

test("F006a AC17: script box markup and listener symmetry (keydown + input on the section)", () => {
  assert.match(xhtml, /<html:input id="tabellify-script-input" type="text" data-action="script-input"/);
  assert.match(xhtml, /aria-describedby="tabellify-script-help tabellify-script-error"/);
  assert.match(xhtml, /<html:p id="tabellify-script-error" role="alert" hidden="hidden"><\/html:p>/);
  assert.match(xhtml, /<html:ul id="tabellify-group-pills"/);
  assert.match(xhtml, /<html:details id="tabellify-codebook-editor">\s*<html:summary data-l10n-id="tabellify-codebook-edit">/);
  // The script box sits inside the codebook fieldset (disabled while saving / unloadable).
  const fieldset = /<html:fieldset id="tabellify-codebook-controls"[^>]*>([\s\S]*?)<\/html:fieldset>/.exec(xhtml)?.[1] ?? "";
  assert.match(fieldset, /id="tabellify-script-input"/);
  assert.match(fieldset, /id="tabellify-codebook-editor"/);
  // Refresh and the checkbox sit in the collection row.
  const row = /<html:div id="tabellify-collection-row">([\s\S]*?)<\/html:div>/.exec(xhtml)?.[1] ?? "";
  assert.match(row, /id="tabellify-monitor-refresh"/);
  assert.match(row, /id="tabellify-monitor-count-item-tags"/);
  assert.match(row, /id="tabellify-monitor-summary"/);
  // Layout order: heading, collection row, codebook (script box, pills, editor), toolbar, table.
  const order = ["tabellify-workspace-title", "tabellify-collection-row", "tabellify-script-input",
    "tabellify-group-pills", "tabellify-codebook-editor", "tabellify-table-toolbar", "tabellify-items-table"]
    .map((id) => xhtml.search(new RegExp(`"${id}"`)));
  assert.ok(order.every((p) => p >= 0), "an element is missing");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "layout order");
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  for (const [type, handler] of [["click", "onCodebookClick"], ["keydown", "onCodebookKeydown"], ["input", "onCodebookInput"]]) {
    assert.match(js, new RegExp(`section\\.addEventListener\\("${type}", this\\.${handler}\\)`), `${type} not added`);
    assert.match(onUnload, new RegExp(`section\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${handler}\\)`), `${type} not removed`);
  }
  assert.doesNotMatch(js, /addEventListener\("change", this\.onCodebookChange\)/);
});

// ---------------------------------------------------------------------------------------
// Feature 006b AC12
// ---------------------------------------------------------------------------------------

test("F006b AC12: script-suggest-model.js uses no Zotero / DOM / IOUtils globals", () => {
  assert.match(suggestJs, /var TabellifyScriptSuggest\b/, "suggestion model not found (check is vacuous)");
  assert.doesNotMatch(suggestJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
});

test("F006b AC12: the script box is a combobox with a hidden listbox", () => {
  const input = /<html:input id="tabellify-script-input"[^>]*\/>/.exec(xhtml)?.[0] ?? "";
  for (const attr of ['role="combobox"', 'aria-autocomplete="list"', 'aria-expanded="false"',
    'aria-controls="tabellify-script-suggestions"', 'autocomplete="off"',
    'aria-describedby="tabellify-script-help tabellify-script-error"']) {
    assert.ok(input.includes(attr), `script input lacks ${attr}`);
  }
  assert.match(xhtml, /<html:ul id="tabellify-script-suggestions" role="listbox" hidden="hidden"><\/html:ul>/);
  // The list sits in the script box, right after the input.
  const box = /<html:div id="tabellify-script-box">([\s\S]*?)<\/html:div>/.exec(xhtml)?.[1] ?? "";
  assert.match(box, /id="tabellify-script-input"[^>]*\/>\s*<html:ul id="tabellify-script-suggestions"/);
  // Its screen-reader name is set from Fluent text.
  assert.match(js, /el\("tabellify-script-suggestions"\)\.setAttribute\("aria-label", this\.text\("tabellify-script-suggestions-label"\)\)/);
});

test("F006b AC12: option IDs use the index, never the name; names go in with textContent", () => {
  const ids = [...js.matchAll(/tabellify-script-option-\$\{([^}]*)\}/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["i"], "option IDs must be built from the index only");
  assert.match(js, /name\.textContent = option\.name;/);
  assert.doesNotMatch(js, /\.id = [^;\n]*\.name\b/);
});

test("F006b AC12: focusin, focusout and mousedown are added on the section and removed in onUnload", () => {
  const onUnload = /onUnload:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  for (const [type, handler] of [["focusin", "onCodebookFocusin"], ["focusout", "onCodebookFocusout"], ["mousedown", "onCodebookMousedown"]]) {
    assert.match(js, new RegExp(`section\\.addEventListener\\("${type}", this\\.${handler}\\)`), `${type} not added`);
    assert.match(onUnload, new RegExp(`section\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${handler}\\)`), `${type} not removed`);
  }
  // No new observer, timer or pref for 006b.
  assert.equal([...js.matchAll(/Zotero\.Notifier\.registerObserver\(/g)].length, 1);
});

test("F006b AC12: new Fluent IDs exist, start with tabellify-, and are formatted at start-up", () => {
  const list = /CODEBOOK_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const formatted = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const id of ["tabellify-script-suggestions-label", "tabellify-script-create",
    "tabellify-script-create-hint", "tabellify-script-group-hint"]) {
    assert.match(id, /^tabellify-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
    assert.ok(formatted.has(id), `${id} is not in CODEBOOK_STRINGS`);
  }
  assert.match(read("locale/en-US/tabellify.ftl"), /^tabellify-script-help = .*Suggestions come from your Zotero tags: ↓ to choose, Tab to accept\. Your Zotero tags are never changed\.$/m);
});

test("F006b AC12: item-tag marks the tag list stale before the no-collection early return; old field gone", () => {
  const notify = /onNotify:\s*\(event, type, ids, extraData\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  const stale = notify.search(/if \(type === "item-tag"\) W\.libraryTagsStale = true;/);
  const early = notify.search(/if \(W\.currentCollection === ""(?: && !W\.libraryListStale)?\) return;/);
  assert.ok(stale >= 0 && early >= 0, "stale flag or early return not found");
  assert.ok(stale < early, "the stale flag must be set before the early return");
  // Refresh reloads the tag list before its own early return.
  const refresh = /onRefreshClick:\s*\(\)\s*=>\s*\{([\s\S]*?)\n {2}\},/.exec(js)?.[1] ?? "";
  assert.ok(refresh.search(/W\.loadLibraryTags\(\)/) >= 0, "Refresh does not reload the tag list");
  assert.ok(refresh.search(/W\.loadLibraryTags\(\)/) < refresh.search(/if \(W\.currentCollection === ""\) return;/));
  assert.doesNotMatch(js, /libraryTagNames/);
  // Still exactly one library read for the tag list (the 006a call). F003b: it reads the
  // chosen collection's library (suggestLibraryID, My Library before any choice).
  assert.equal([...js.matchAll(/Zotero\.Tags\.getAll\(/g)].length, 1);
  assert.match(js, /Zotero\.Tags\.getAll\(libraryID\)/);
  assert.match(js, /const libraryID = this\.suggestLibraryID\(\);/);
});

// ---------------------------------------------------------------------------------------
// Feature 003b AC17: group libraries
// ---------------------------------------------------------------------------------------

test("F003b AC17: library list, observer types, strings and plain-text names", () => {
  // The observer gains exactly the "group" type (still one registerObserver call).
  assert.match(js, /\["item-tag", "collection-item", "item", "collection", "group"\]/);
  assert.equal((js.match(/\bregisterObserver\s*\(/g) ?? []).length, 1);
  // One read of the group list, inside buildCollectionIndex, with My Library first.
  assert.equal([...js.matchAll(/Zotero\.Groups\.getAll\(/g)].length, 1);
  assert.match(js, /\[Zotero\.Libraries\.get\(Zotero\.Libraries\.userLibraryID\), \.\.\.Zotero\.Groups\.getAll\(\)\]/);
  // COLLECTION_STRINGS exist, start with tabellify-, and are formatted in init().
  const list = /COLLECTION_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  // F011 adds the picker's two status texts; SEC-026 its tree error.
  assert.deepEqual(ids, ["tabellify-collection-none-in-library", "tabellify-collection-gone", "tabellify-picker-none", "tabellify-picker-too-many",
    "tabellify-picker-error"]);
  for (const id of ids) assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  assert.match(js, /await this\.formatStrings\(this\.COLLECTION_STRINGS\);/);
  // Library headings: names only through the optgroup's `label` property or new Option.
  assert.match(js, /heading\.label = group\.label;/);
  assert.match(js, /new Option\(group\.label, ""\)/);
  assert.match(js, /COLLECTION_HEADINGS: "(?:optgroup|option)",/);
  // The layout save passes the listed libraries (AC11 data-loss fix).
  assert.match(js, /TabellifyTableLayout\.layoutData\(this\.columnLayout, this\.manualOrders, known, listed\)/);
  // The old one-library replacement of the lookups is gone.
  assert.doesNotMatch(js, /this\.collectionKeys = data\.collectionKeys/);
});

// ---------------------------------------------------------------------------------------
// Feature 006c AC15
// ---------------------------------------------------------------------------------------

const regroupJs = code("content/regroup-model.js");

test("F006c AC15: regroup-model.js uses no Zotero / DOM / IOUtils globals and never writes", () => {
  assert.match(regroupJs, /var TabellifyRegroup\b/, "regroup model not found (check is vacuous)");
  assert.doesNotMatch(regroupJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
  assert.doesNotMatch(regroupJs, /saveData|writeJSON|applyCodebookEdit/);
});

test("F006c AC15: the regroup and drop-hint Fluent IDs exist, start with tabellify-, and are formatted at start-up", () => {
  const list = /LAYOUT_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const formatted = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const ids = [
    "tabellify-regroup-joined", "tabellify-regroup-created", "tabellify-regroup-ungrouped",
    "tabellify-regroup-announce-moved", "tabellify-regroup-announce-ungrouped",
    "tabellify-drop-hint-reorder", "tabellify-drop-hint-join", "tabellify-drop-hint-to-ungrouped",
    "tabellify-drop-hint-new-group",
    // F006c Amendment 2.
    "tabellify-table-ungrouped-label", "tabellify-regroup-announce-group-name",
  ];
  for (const id of ids) {
    assert.match(id, /^tabellify-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
    assert.ok(formatted.has(id), `${id} is not in LAYOUT_STRINGS`);
  }
  // The maps workspace.js reads them from name only IDs from that list.
  for (const name of ["DROP_HINT_IDS", "REGROUP_STATUS_IDS"]) {
    const map = new RegExp(`${name}:\\s*\\{([\\s\\S]*?)\\}`).exec(js)?.[1] ?? "";
    const used = [...map.matchAll(/"(tabellify-[^"]+)"/g)].map((m) => m[1]);
    assert.ok(used.length >= 3, `${name} not found (check is vacuous)`);
    for (const id of used) assert.ok(formatted.has(id), `${id} (${name}) is not in LAYOUT_STRINGS`);
  }
});

test("F006c Amendment 2 AC31: the retired ungroup zone and blank-header strings are gone; new marks styled", () => {
  // No zone ungroups the whole super-header row any more (A2-Q11), and the run headers show
  // "Ungrouped" as text, so the blank header's screen-reader name is retired too.
  for (const id of ["tabellify-drop-hint-ungroup", "tabellify-table-ungrouped-header"]) {
    assert.ok(!ftlIds.has(id), `${id} is still in tabellify.ftl`);
    assert.ok(!js.includes(`"${id}"`), `${id} is still used in workspace.js`);
  }
  assert.ok(!js.includes("tabellify-drop-ungroup"), "tabellify-drop-ungroup is still used in workspace.js");
  const css = readFileSync(join(srcDir, "content", "workspace.css"), "utf8");
  assert.ok(!css.includes("tabellify-drop-ungroup"), "tabellify-drop-ungroup is still styled");
  for (const cls of ["tabellify-drop-above", "tabellify-drop-below"]) {
    assert.match(css, new RegExp(`th\\.${cls}\\s*\\{[^}]*var\\(--tabellify-color-action\\)`), `${cls} not styled with the action token`);
    assert.match(js, new RegExp(`"${cls}"`), `${cls} not in DROP_CLASSES`);
  }
  // The drop handler still never reads the drag data back.
  assert.doesNotMatch(js, /getData\(/);
});

test("F006c AC15: the drop hint sits in the table toolbar, hidden and aria-hidden; no new listener", () => {
  const toolbar = /<html:div id="tabellify-table-toolbar"[^>]*>([\s\S]*?)<\/html:div>/.exec(xhtml)?.[1] ?? "";
  assert.match(toolbar, /<html:span id="tabellify-drop-hint" aria-hidden="true" hidden="hidden"><\/html:span>/);
  // Still exactly the F005c table listeners (one of each kind) and no new timer or observer.
  for (const type of ["dragstart", "dragover", "dragleave", "drop", "dragend", "keydown"]) {
    assert.equal([...js.matchAll(new RegExp(`table\\.addEventListener\\("${type}"`, "g"))].length, 1, type);
  }
  assert.equal([...js.matchAll(/Zotero\.Notifier\.registerObserver\(/g)].length, 1);
  // The two existing timers (F005 recompute debounce, F005c layout save debounce); 006c reuses them.
  assert.equal([...js.matchAll(/setTimeout\(/g)].length, 2);
  // Names reach the hint and the announcements only as text.
  assert.match(js, /hint\.textContent = /);
});

// ---------------------------------------------------------------------------------------
// Feature 008 AC17 (the write-guard part of AC17 is in write-guard.test.mjs)
// ---------------------------------------------------------------------------------------

test("F008 AC17: csv-model.js uses no Zotero / DOM / IOUtils / ChromeUtils globals", () => {
  assert.match(csvModelJs, /var TabellifyCsv\b/, "CSV model not found (check is vacuous)");
  assert.doesNotMatch(csvModelJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils|FilePicker)\b/);
});

test("F008 AC17: workspace.js never touches IOUtils, ChromeUtils or FilePicker; it calls the writer", () => {
  assert.doesNotMatch(js, /\b(?:IOUtils|PathUtils|ChromeUtils|FilePicker)\b/);
  assert.match(js, /TabellifyCsvExport\.exportText\(/);
  assert.match(js, /TabellifyCsv\.build\(/);
  // The snapshot comes from what the table last rendered.
  assert.match(js, /this\.tableRows = shown;/);
  assert.match(js, /this\.tableCounting = counting;/);
  assert.match(js, /groups: this\.tableGroups, papers: this\.tableRows, counting: this\.tableCounting/);
  // F007b: the page export still builds from that page view by default.
  assert.match(js, /const shown = view \?\? this\.pageView\(\);/);
  assert.match(js, /TabellifyCsv\.build\(shown, labels\)/);
  // F008b: the Excel file is built from the same view and labels.
  assert.match(js, /TabellifyXlsx\.build\(shown, labels\)/);
  assert.match(js, /TabellifyCsvExport\.exportBytes\(/);
});

test("F008 AC17: export Fluent IDs exist, start with tabellify-, and are formatted at start-up", () => {
  const list = /EXPORT_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const expected = [
    "tabellify-export-dialog-title", "tabellify-export-filter", "tabellify-export-saved",
    "tabellify-export-picker-error", "tabellify-export-write-error", "tabellify-export-file-fallback",
    "tabellify-csv-header-k", "tabellify-csv-header-m", "tabellify-column-title",
  ];
  for (const id of expected) {
    assert.ok(ids.includes(id), `${id} not in EXPORT_STRINGS`);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  for (const id of ids) assert.match(id, /^tabellify-/);
  assert.ok(ftlIds.has("tabellify-export-csv"), "button label missing");
  assert.match(xhtml, /id="tabellify-export-csv" data-l10n-id="tabellify-export-csv"/);
  assert.match(js, /await this\.formatStrings\(this\.EXPORT_STRINGS\)/);
  // No arguments in the new messages (paths are appended in JS as plain text).
  const ftl = read("locale/en-US/tabellify.ftl");
  for (const id of [...expected, "tabellify-export-csv"]) {
    const line = new RegExp(`^${id}\\s*=(.*)$`, "m").exec(ftl)?.[1] ?? "";
    assert.doesNotMatch(line, /\{/, `${id} has a Fluent argument`);
  }
});

test("F008 AC17: actions block markup after the table; hidden with the table", () => {
  for (const id of ["tabellify-table-actions", "tabellify-export-csv", "tabellify-export-status",
    "tabellify-export-status-text", "tabellify-export-status-path"]) {
    assert.match(xhtml, new RegExp(`\\bid="${id}"`), `#${id} missing`);
  }
  assert.ok(xhtml.indexOf('id="tabellify-table-actions"') > xhtml.indexOf("</html:table>"), "actions block must follow the table");
  assert.match(xhtml, /<html:div id="tabellify-table-actions" hidden="hidden">/);
  assert.match(xhtml, /<html:p id="tabellify-export-status" role="status" hidden="hidden">/);
  const setHidden = /setTableHidden\(hidden\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(setHidden, /this\.el\("tabellify-table-actions"\)\.hidden = hidden;/);
});

test("F008 AC17: the Export CSV listener is added in init and removed in onUnload; unload sets `unloaded`", () => {
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /this\.el\("tabellify-export-csv"\)\.addEventListener\("click", this\.onExportClick\)/);
  assert.match(unload, /el\("tabellify-export-csv"\)\s*\?\.removeEventListener\("click", TabellifyWorkspace\.onExportClick\)/);
  assert.match(unload, /TabellifyWorkspace\.unloaded = true;/);
  // The write is skipped when the page is gone (spec Q13).
  assert.match(js, /shouldWrite: \(\) => !this\.unloaded/);
});

// ---------------------------------------------------------------------------------------
// Feature 008b
// ---------------------------------------------------------------------------------------

test("F008b: xlsx-model.js is pure and writes no formula element", () => {
  const model = code("content/xlsx-model.js");
  assert.match(model, /var TabellifyXlsx\b/, "Excel model not found (check is vacuous)");
  assert.doesNotMatch(model, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils|FilePicker)\b/);
  assert.doesNotMatch(model, /<f[ >]/);
});

test("F008b: Export Excel sits beside every Export CSV; its texts exist; its listener is symmetric", () => {
  assert.match(xhtml, /id="tabellify-export-csv"[^\n]*\n(?:\s*<!--[^\n]*-->\n)?\s*<html:button id="tabellify-export-xlsx" data-l10n-id="tabellify-export-xlsx">/);
  assert.match(xhtml, /id="tabellify-view-export"[^\n]*\n\s*<html:button id="tabellify-view-export-xlsx" data-l10n-id="tabellify-export-xlsx">/);
  const list = /EXPORT_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  for (const id of ["dialog-title", "filter", "saved", "write-error"].map((s) => `tabellify-export-${s}-xlsx`)) {
    assert.ok(list.includes(`"${id}"`), `${id} not in EXPORT_STRINGS`);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
  for (const id of ["tabellify-export-xlsx", "tabellify-export-saved-xlsx-cut"]) assert.ok(ftlIds.has(id), id);
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /this\.el\("tabellify-export-xlsx"\)\.addEventListener\("click", this\.onExportXlsxClick\)/);
  assert.match(unload, /el\("tabellify-export-xlsx"\)\s*\?\.removeEventListener\("click", TabellifyWorkspace\.onExportXlsxClick\)/);
});

// ---------------------------------------------------------------------------------------
// Feature 007a AC16
// ---------------------------------------------------------------------------------------

test("F007a AC16: View table button left of Export CSV; the modal is an html:dialog with its parts", () => {
  assert.match(xhtml, /<html:button id="tabellify-view-table" data-l10n-id="tabellify-view-table"\s+aria-haspopup="dialog"><\/html:button>\s*<html:button id="tabellify-export-csv"/);
  assert.match(xhtml, /<html:dialog id="tabellify-view-dialog" aria-labelledby="tabellify-view-heading">/);
  assert.ok(xhtml.indexOf("<html:dialog") > xhtml.indexOf('id="tabellify-table-actions"'), "modal after the actions block");
  assert.ok(xhtml.indexOf("</html:dialog>") < xhtml.indexOf("</html:main>"), "modal inside the page main");
  assert.doesNotMatch(xhtml, /method="dialog"/);
  for (const id of ["tabellify-view-heading", "tabellify-view-note", "tabellify-view-name", "tabellify-view-description",
    "tabellify-view-scroll", "tabellify-view-grid", "tabellify-view-head", "tabellify-view-body", "tabellify-view-export",
    "tabellify-view-close", "tabellify-view-export-status", "tabellify-view-export-status-text", "tabellify-view-export-status-path"]) {
    assert.match(xhtml, new RegExp(`\\bid="${id}"`), `#${id} missing`);
  }
  assert.match(xhtml, /id="tabellify-view-name" type="text" maxlength="200"/);
  assert.match(xhtml, /id="tabellify-view-description" rows="3" maxlength="2000"/);
  assert.match(xhtml, /id="tabellify-view-scroll" role="region" tabindex="0"/);
  // The status line's three IDs are built from one prefix in showExportStatus.
  assert.match(js, /target === "view" \? "tabellify-view-export-status" : "tabellify-export-status"/);
});

test("F007a AC16: VIEW_STRINGS and the modal's Fluent IDs exist, start with tabellify-, have no arguments", () => {
  const list = /VIEW_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["tabellify-column-count", "tabellify-view-count-label"]);
  assert.match(js, /await this\.formatStrings\(this\.VIEW_STRINGS\)/);
  const ftl = read("locale/en-US/tabellify.ftl");
  for (const id of [...ids, "tabellify-view-table", "tabellify-view-heading", "tabellify-view-not-saved",
    "tabellify-view-name-label", "tabellify-view-name-help", "tabellify-view-description-label",
    "tabellify-view-table-region", "tabellify-view-close"]) {
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
    assert.match(id, /^tabellify-/);
    const block = new RegExp(`^${id}\\s*=([^\\n]*(?:\\n\\s+[^\\n]*)*)`, "m").exec(ftl)?.[1] ?? "";
    assert.doesNotMatch(block, /\{/, `${id} has a Fluent argument`);
  }
  assert.match(ftl, /^tabellify-view-table-region =\n\s+\.aria-label = /m);
});

test("F007a AC16: the four listeners are added in init and removed in onUnload; showModal only in workspace.js", () => {
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /this\.el\("tabellify-view-table"\)\.addEventListener\("click", this\.onViewTableClick\)/);
  assert.match(unload, /el\("tabellify-view-table"\)\s*\?\.removeEventListener\("click", TabellifyWorkspace\.onViewTableClick\)/);
  for (const [type, handler] of [["click", "onViewClick"], ["keydown", "onViewKeydown"], ["close", "onViewClose"]]) {
    assert.match(init, new RegExp(`viewDialog\\.addEventListener\\("${type}", this\\.${handler}\\)`));
    assert.match(unload, new RegExp(`viewDialog\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${handler}\\)`));
  }
  assert.match(js, /\.showModal\(\)/);
  for (const file of ["content/codebook-model.js", "content/codebook-store.js", "content/tag-monitor-model.js",
    "content/table-layout-model.js", "content/layout-store.js", "content/csv-model.js", "content/csv-export.js",
    "content/regroup-model.js", "content/tag-script-model.js", "content/script-suggest-model.js", "tabellify.js",
    "bootstrap.js", "reader-tags.js"]) {
    assert.doesNotMatch(code(file), /showModal/, `showModal in ${file}`);
  }
});

test("F007a AC16: the modal CSS uses [open] for its layout and has no ::backdrop rule", () => {
  const css = read("content/workspace.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /#tabellify-view-dialog\[open\] \{[^}]*display: flex;/);
  assert.doesNotMatch(css, /#tabellify-view-dialog \{[^}]*display:/, "display only under [open]");
  assert.doesNotMatch(css, /::backdrop/);
  assert.doesNotMatch(css, /\bCanvas(?:Text)?\b/);
});

// ---------------------------------------------------------------------------------------
// Feature 007b AC22
// ---------------------------------------------------------------------------------------

test("F007b AC22: saved-tables-model.js is pure (no Zotero, DOM, file, Services, ChromeUtils or clock)", () => {
  assert.match(savedModelJs, /var TabellifySavedTables\b/, "model not found (check is vacuous)");
  assert.doesNotMatch(savedModelJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
  assert.doesNotMatch(savedModelJs, /Date\.now|new Date\(/);
});

test("F007b AC22: tables-store.js uses no Zotero; workspace.js gets its folder from the codebook store", () => {
  assert.match(tablesStoreJs, /var TabellifyTablesStore\b/, "store not found (check is vacuous)");
  assert.doesNotMatch(tablesStoreJs, /\bZotero\b/);
  assert.match(js, /this\.savedDir = TabellifyCodebookStore\.dataDir\(\)/);
  assert.match(js, /this\.savedFs = TabellifyTablesStore\.platformFs\(\)/);
  // The workspace never writes the file itself and never names it in code.
  assert.doesNotMatch(js, /\b(?:IOUtils|PathUtils)\b/);
  assert.doesNotMatch(js, /tables\.json/);
});

test("F007b AC22: SAVED_STRINGS and the model's ERR_ IDs exist, start with tabellify-, have no arguments, are formatted", () => {
  const list = /SAVED_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 20, "SAVED_STRINGS not found (check is vacuous)");
  const errors = [...savedModelJs.matchAll(/\bERR_\w+:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(errors.length >= 5, "model ERR_ IDs not found");
  for (const id of errors) assert.ok(ids.includes(id), `${id} (model refusal) is not in SAVED_STRINGS`);
  assert.match(js, /await this\.formatStrings\(this\.SAVED_STRINGS\)/);
  const ftl = read("locale/en-US/tabellify.ftl");
  const markupIds = ["tabellify-saved-heading", "tabellify-saved-filter-label", "tabellify-saved-filter-all",
    "tabellify-saved-filter-collection"];
  for (const id of [...ids, ...markupIds, "tabellify-view-not-saved"]) {
    assert.match(id, /^tabellify-/);
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
    const block = new RegExp(`^${id}\\s*=([^\\n]*(?:\\n\\s+[^\\n]*)*)`, "m").exec(ftl)?.[1] ?? "";
    assert.doesNotMatch(block, /\{/, `${id} has a Fluent argument`);
  }
  for (const id of markupIds) assert.match(xhtml, new RegExp(`data-l10n-id="${id}"`), `${id} not used in workspace.xhtml`);
  assert.match(ftl, /^tabellify-view-not-saved = Not saved yet\. Save table keeps this table with its name and description\.$/m);
});

test("F007b AC22: the Saved tables section: a closed details between the monitor lines and the codebook", () => {
  assert.match(xhtml, /<html:details id="tabellify-saved">/, "closed by default (no open attribute)");
  const at = xhtml.indexOf('id="tabellify-saved"');
  assert.ok(at > xhtml.indexOf('id="tabellify-monitor-warning"'), "after the monitor warning");
  assert.ok(at < xhtml.indexOf('id="tabellify-codebook"'), "before the codebook section");
  for (const id of ["tabellify-saved-summary", "tabellify-saved-count", "tabellify-saved-controls", "tabellify-saved-filter",
    "tabellify-saved-message", "tabellify-saved-message-text", "tabellify-saved-message-path", "tabellify-saved-list",
    "tabellify-saved-status", "tabellify-saved-status-text", "tabellify-saved-status-path",
    "tabellify-view-meta", "tabellify-view-save", "tabellify-view-live", "tabellify-view-update", "tabellify-view-save-new",
    "tabellify-view-live-note"]) {
    assert.match(xhtml, new RegExp(`\\bid="${id}"`), `#${id} missing`);
  }
  assert.match(xhtml, /<html:ul id="tabellify-saved-list" aria-labelledby="tabellify-saved-summary">/);
  assert.match(xhtml, /<html:option value="all" data-l10n-id="tabellify-saved-filter-all">/);
  assert.match(xhtml, /<html:option value="collection" data-l10n-id="tabellify-saved-filter-collection">/);
  assert.match(xhtml, /<html:p id="tabellify-saved-status" role="status" hidden="hidden">/);
  // Modal: Save table first, then Export CSV and Close; heading and save button text set from JS.
  assert.match(xhtml, /<html:button id="tabellify-view-save"><\/html:button>\s*<html:button id="tabellify-view-live" aria-pressed="false" hidden="hidden"><\/html:button>\s*<html:button id="tabellify-view-update" hidden="hidden"><\/html:button>\s*<html:button id="tabellify-view-save-new" hidden="hidden"><\/html:button>\s*<html:button id="tabellify-view-export"/);
  assert.match(xhtml, /<html:p id="tabellify-view-live-note" hidden="hidden"><\/html:p>\s*<html:div id="tabellify-view-scroll"/);
  assert.match(xhtml, /<html:h2 id="tabellify-view-heading"><\/html:h2>/);
  // The status lines' IDs are built from one prefix in showExportStatus.
  assert.match(js, /target === "saved" \? "tabellify-saved-status"/);
});

test("F007b AC22: the three new listeners are added in init and removed in onUnload", () => {
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /saved\.addEventListener\("click", this\.onSavedClick\)/);
  assert.match(init, /saved\.addEventListener\("keydown", this\.onSavedKeydown\)/);
  assert.match(init, /this\.el\("tabellify-saved-filter"\)\.addEventListener\("change", this\.onSavedFilterChange\)/);
  assert.match(unload, /saved\?\.removeEventListener\("click", TabellifyWorkspace\.onSavedClick\)/);
  assert.match(unload, /saved\?\.removeEventListener\("keydown", TabellifyWorkspace\.onSavedKeydown\)/);
  assert.match(unload, /el\("tabellify-saved-filter"\)\s*\?\.removeEventListener\("change", TabellifyWorkspace\.onSavedFilterChange\)/);
  const onLoad = /onLoad: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(onLoad, /initSavedTables\(\)/);
});

test("F007b AC22: table IDs are never put into a selector; saved-mode texts go in with textContent", () => {
  // Every querySelector(All) argument in workspace.js is a fixed string literal or a
  // template whose only interpolation is a numeric paper ID (Owner 2026-11-13 test).
  assert.doesNotMatch(js, /tableId\}|\$\{[^}]*tableId|data-table-id="\$/);
  for (const m of js.matchAll(/querySelector(?:All)?\(([^)]*)\)/g)) {
    assert.doesNotMatch(m[1], /tableId|\.id\b|viewTableId|confirmDeleteId/, `selector built from a table ID: ${m[1]}`);
  }
  assert.match(js, /li\.dataset\.tableId = entry\.id;/);
  assert.match(js, /name\.textContent = entry\.name;/);
  // The clock is read only in workspace.js (the model gets `now`).
  assert.match(js, /new Date\(\)\.toISOString\(\)/);
});

// ---------------------------------------------------------------------------------------
// Feature 011 AC26 (T6): selection model, Subcollection column, group rows, Fluent plurals
// ---------------------------------------------------------------------------------------

const selectionJs = code("content/selection-model.js");

test("F011 AC26: selection-model.js uses no Zotero / DOM / IOUtils / file globals and never writes", () => {
  assert.match(selectionJs, /var TabellifySelection = \{/);
  assert.doesNotMatch(selectionJs, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
  assert.doesNotMatch(selectionJs, /\bwrite\w*\(|\blocalStorage\b/);
});

test("F011 AC26: the Subcollection header, its sort key and the new Fluent IDs exist; plurals take only $count", () => {
  const ftl = read("locale/en-US/tabellify.ftl");
  assert.match(monitorJs, /SORT_KEYS: \["title", "count", "subcollection"\]/);
  assert.ok(ftlIds.has("tabellify-column-subcollection"));
  assert.ok(js.includes('"tabellify-column-subcollection"'), "formatted with the export strings");
  // Every message filled by setCountText exists and uses only the variable $count.
  const counted = [...js.matchAll(/setCountText\([^,]+,\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(counted.length >= 3, "setCountText calls found (check is vacuous)");
  for (const id of counted) {
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
    const block = new RegExp(`^${id}\\s*=([^\\n]*(?:\\n\\s+[^\\n]*)*)`, "m").exec(ftl)?.[1] ?? "";
    const vars = new Set([...block.matchAll(/\$(\w+)/g)].map((m) => m[1]));
    assert.deepEqual([...vars], ["count"], `${id} uses ${[...vars]}`);
  }
  assert.match(ftl, /^tabellify-saved-filter-collection = Current selection$/m);
});

test("F011 AC26: collection names reach the table, group rows and list only as text", () => {
  // Subcollection cells: one <span> per place, filled with textContent.
  assert.match(js, /const line = this\.html\("span", "tabellify-place"\);\n\s*line\.textContent = text;/);
  // Group header rows: the name with textContent; the count through setCountText.
  assert.match(js, /name\.textContent = run\.label;/);
  assert.match(js, /this\.setCountText\(count, "tabellify-place-group-papers", run\.count\)/);
  // setCountText sets text, never markup, and passes numbers only.
  const body = /setCountText\(el, id, count\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(body, /el\.textContent = String\(count\);/);
  assert.match(body, /this\.countText\(id, count\)/);
  assert.match(body, /el\.textContent = text;/);
  // The formatting itself (F008b shares it with the export's "saved" line).
  const format = /async countText\(id, count\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(format, /formatValue\(id, this\.numericArgs\(\{ count \}\)\)/);
});

test("F011 AC26: no new listener, observer or timer in T6; the Zotero allow-list test above is unchanged", () => {
  // The observer types stay the F005/F003b list (collection events were already included).
  assert.match(js, /\["item-tag", "collection-item", "item", "collection", "group"\]/);
  assert.equal((js.match(/\bregisterObserver\s*\(/g) ?? []).length, 1);
  // The same window timers as before F011: the recompute debounce and the layout save.
  assert.equal((js.match(/\bsetTimeout\s*\(/g) ?? []).length, 2);
});

// ---------------------------------------------------------------------------------------
// Feature 011 AC26 (T7): "Choose several…", the picker dialog, the dropdown entry and the
// line under the collection row
// ---------------------------------------------------------------------------------------

test("F011 AC26: picker markup: button after the dropdown, an html:dialog with heading, group tree, status and four buttons", () => {
  const row = /<html:div id="tabellify-collection-row">([\s\S]*?)<\/html:div>/.exec(xhtml)?.[1] ?? "";
  assert.ok(row.indexOf('id="tabellify-collection-select"') < row.indexOf('id="tabellify-choose-several"'), "button after the dropdown");
  assert.match(row, /<html:button id="tabellify-choose-several" disabled="disabled" aria-haspopup="dialog"\s+data-l10n-id="tabellify-collection-choose-several">/);
  assert.match(xhtml, /<html:p id="tabellify-selection-summary" hidden="hidden">/);
  const dialog = /<html:dialog id="tabellify-picker-dialog" aria-labelledby="tabellify-picker-heading">([\s\S]*?)<\/html:dialog>/.exec(xhtml)?.[1] ?? "";
  assert.ok(dialog, "picker dialog found");
  assert.match(dialog, /<html:h2 id="tabellify-picker-heading" data-l10n-id="tabellify-picker-heading">/);
  assert.match(dialog, /<html:div id="tabellify-picker-scroll" role="group" data-l10n-id="tabellify-picker-tree">/);
  assert.match(dialog, /<html:p id="tabellify-picker-status" role="status">/);
  const actions = [...dialog.matchAll(/data-action="([\w-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(actions, ["select-all", "clear", "apply", "cancel"]);
  assert.doesNotMatch(dialog, /method="dialog"/);
  const ftl = read("locale/en-US/tabellify.ftl");
  assert.match(ftl, /^tabellify-picker-tree =\n\s+\.aria-label = Collections$/m);
  for (const id of ["tabellify-collection-choose-several", "tabellify-collection-several", "tabellify-selection-showing",
    "tabellify-selection-more", "tabellify-selection-partly-gone", "tabellify-picker-heading", "tabellify-picker-library-label",
    "tabellify-picker-help", "tabellify-picker-tree", "tabellify-picker-count", "tabellify-picker-none", "tabellify-picker-too-many",
    "tabellify-picker-select-all", "tabellify-picker-clear", "tabellify-picker-apply", "tabellify-picker-cancel",
    "tabellify-column-subcollection", "tabellify-place-group-papers", "tabellify-view-live-partly-gone"]) {
    assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  }
});

test("F011 AC26: the five picker listeners are added in init and removed in onUnload", () => {
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /this\.el\("tabellify-choose-several"\)\.addEventListener\("click", this\.onChooseSeveralClick\)/);
  assert.match(unload, /\.el\("tabellify-choose-several"\)\s*\?\.removeEventListener\("click", TabellifyWorkspace\.onChooseSeveralClick\)/);
  for (const [type, fn] of [["click", "onPickerClick"], ["change", "onPickerChange"], ["keydown", "onPickerKeydown"], ["close", "onPickerClose"]]) {
    assert.match(init, new RegExp(`picker\\.addEventListener\\("${type}", this\\.${fn}\\)`), `${type} added`);
    assert.match(unload, new RegExp(`picker\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${fn}\\)`), `${type} removed`);
  }
  // showModal only for the three dialogs (F009 added "Your columns"), all in workspace.js.
  assert.equal((js.match(/\.showModal\(\)/g) ?? []).length, 3);
});

test("F011 AC26: picker names go in as text (label textContent, new Option); checkbox IDs are numeric; the mixed look is set from state", () => {
  assert.match(js, /label\.textContent = c\.name;/);
  assert.match(js, /box\.id = `tabellify-pick-\$\{Number\(c\.id\)\}`;/);
  assert.match(js, /new Option\(g\.label, String\(g\.libraryID\)\)/);
  assert.match(js, /names\.textContent = list\.shown\.join\(", "\);/);
  assert.match(js, /box\.indeterminate = state === "indeterminate";/);
  assert.match(js, /box\.checked = state === "checked";/);
  // The picker only reads the in-memory index: no Zotero call inside its code.
  const pickerCode = /SUMMARY_NAMES_SHOWN:([\s\S]*?)MONITOR_STRINGS:/.exec(js)?.[1] ?? "";
  assert.ok(pickerCode.length > 1000, "picker section found");
  assert.doesNotMatch(pickerCode, /\bZotero\.(?!logError\b)\w+/);
});

// ---------------------------------------------------------------------------------------
// Feature 009
// ---------------------------------------------------------------------------------------

test("F009 AC9: the model is pure; the store has no Zotero; workspace.js never names the file", () => {
  const model = code("content/custom-columns-model.js");
  const store = code("content/columns-store.js");
  assert.match(model, /var TabellifyCustomColumns\b/, "model not found (check is vacuous)");
  assert.doesNotMatch(model, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
  assert.match(store, /var TabellifyColumnsStore\b/, "store not found (check is vacuous)");
  assert.doesNotMatch(store, /\b(?:Zotero|window|document|Services|ChromeUtils)\b/);
  assert.doesNotMatch(js, /columns\.json/);
  assert.match(js, /this\.ownDir = TabellifyCodebookStore\.dataDir\(\)/);
});

test("F009: OWN_STRINGS and the model's ERR ids exist in tabellify.ftl and are formatted", () => {
  const list = /OWN_STRINGS:\s*\[([\s\S]*?)\]/.exec(js)?.[1] ?? "";
  const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 25, "OWN_STRINGS not found (check is vacuous)");
  for (const id of ids) assert.ok(ftlIds.has(id), `${id} missing from tabellify.ftl`);
  const errors = [...(/ERR: \{([\s\S]*?)\}/.exec(code("content/custom-columns-model.js"))?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(errors.length, 8);
  for (const id of errors) assert.ok(ids.includes(id), `${id} is not in OWN_STRINGS`);
  for (const id of ["tabellify-own-delete-question", "tabellify-own-columns", "tabellify-view-own-not-saved"]) assert.ok(ftlIds.has(id), id);
  assert.match(js, /await this\.formatStrings\(this\.OWN_STRINGS\)/);
  // Every type in the list has its label.
  for (const type of ["text", "number", "choice", "yesno"]) {
    assert.match(xhtml, new RegExp(`<html:option value="${type}" data-l10n-id="tabellify-own-type-${type}">`));
  }
});

test("F009: the five new listeners are added in init and removed in onUnload", () => {
  const init = /async init\(\) \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  const unload = /onUnload: \(\) => \{([\s\S]*?)\n  \},/.exec(js)?.[1] ?? "";
  assert.match(init, /table\.addEventListener\("focusout", this\.onTableFocusout\)/);
  assert.match(unload, /table\?\.removeEventListener\("focusout", TabellifyWorkspace\.onTableFocusout\)/);
  for (const [type, fn] of [["click", "onColumnsClick"], ["change", "onColumnsChange"], ["keydown", "onColumnsKeydown"], ["close", "onColumnsClose"]]) {
    assert.match(init, new RegExp(`columnsDialog\\.addEventListener\\("${type}", this\\.${fn}\\)`), `${type} added`);
    assert.match(unload, new RegExp(`columnsDialog\\?\\.removeEventListener\\("${type}", TabellifyWorkspace\\.${fn}\\)`), `${type} removed`);
  }
});

test("F009 AC9: names and values reach the page only as text", () => {
  assert.match(js, /name\.textContent = column\.name;/);
  assert.match(js, /button\.textContent = own\[i\]\.name;/);
  assert.match(js, /this\.el\("tabellify-own-status-detail"\)\.textContent = detail;/);
  // No log line of the section names a column, a value, a key or a choice.
  const section = js.slice(js.indexOf("OWN_STRINGS: ["));
  const logs = [...section.matchAll(/this\.log\(([\s\S]*?)\);/g)].map((m) => m[1]);
  assert.ok(logs.length >= 6, "log calls not found (check is vacuous)");
  for (const line of logs) assert.doesNotMatch(line, /\.name\b(?! \?\?)|typed|value\b|paperKey|choices/);
});
