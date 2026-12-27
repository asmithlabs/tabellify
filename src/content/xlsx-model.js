/* Tabellify — xlsx-model.js (Feature 008b: build the bytes of an "Export Excel" file)
 *
 * PURE LOGIC: no Zotero, no page (DOM), no files. It turns the same table csv-model.js
 * exports into an Excel workbook. tests/unit/xlsx-model.test.mjs runs it in Node.
 * Writing the bytes to disk is csv-export.js's job (ADR-0028 §4).
 *
 * An .xlsx file is a ZIP archive of a few small XML files (ECMA-376 "Office Open XML"). This
 * file writes both by hand, so Tabellify needs no library (ADR-0028 §1):
 * - The XML parts are fixed texts, except the sheet itself.
 * - The ZIP entries are "stored" (method 0: not compressed), so no compression code is needed.
 *
 * Safety (ADR-0028 §2 and §3): every text from the library is an "inline string" cell
 * (t="inlineStr"). A spreadsheet never runs such a cell, so a title like =HYPERLINK(…) stays
 * text without the ' that the CSV needs. No formula element (<f>) is ever written. "&", "<"
 * and ">" are escaped, and characters XML forbids are removed.
 *
 * Classic script (no import/export): workspace.xhtml loads it with <script>, after
 * csv-model.js, whose rows it reuses. Its one global is TabellifyXlsx. Uses TextEncoder, a
 * standard web API of every page. Never changes its inputs.
 */
"use strict";

var TabellifyXlsx = {
  /** Excel's limits for one cell (Microsoft, "Excel specifications and limits"). */
  MAX_CELL_CHARS: 32767,
  MAX_CELL_BREAKS: 253,

  /** What a cut cell ends with. */
  ELLIPSIS: "…",

  /** The sheet's name: fixed, so no user text is ever used as a name inside the archive. */
  SHEET_NAME: "Table",

  /** Column widths in characters (Excel's unit). */
  WIDTHS: { title: 50, places: 24, tag: 14, tagText: 45, own: 24, number: 12 },

  /**
   * A text that is written as a number: k, M, or a value in an own number column (F009). At
   * most 15 digits, because Excel changes the digits after that; a longer one stays text.
   */
  isNumber(text) {
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)
      && text.replace(/[eE].*$/, "").replace(/\D/g, "").length <= 15
      && Number.isFinite(Number(text));
  },

  XML_HEAD: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',

  /**
   * A text that is safe inside an XML element, and that Excel shows unchanged.
   * @param {unknown} value
   * @returns {string}
   */
  escape(value) {
    return TabellifyCsv.str(value)
      .replace(/\r\n?/g, "\n")
      // Characters XML 1.0 forbids (most control characters, U+FFFE and U+FFFF).
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
      // Excel reads _x0041_ in a cell as an escaped "A" (ECMA-376 ST_Xstring). Escaping the
      // first underscore keeps such a text as it is.
      .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  },

  /**
   * Cut a text to Excel's limits; a cut text ends with "…".
   * @param {string} text
   * @returns {{ text: string, cut: boolean }}
   */
  fit(text) {
    const full = TabellifyCsv.str(text).replace(/\r\n?/g, "\n");
    let end = full.length > this.MAX_CELL_CHARS ? this.MAX_CELL_CHARS - 1 : full.length;
    let breaks = 0;
    for (let i = full.indexOf("\n"); i !== -1 && i < end; i = full.indexOf("\n", i + 1)) {
      breaks += 1;
      if (breaks > this.MAX_CELL_BREAKS) {
        end = i;
        break;
      }
    }
    if (end === full.length) return { text: full, cut: false };
    // Never cut between the two halves of an emoji (a "surrogate pair").
    if (/[\uD800-\uDBFF]/.test(full[end - 1] ?? "")) end -= 1;
    return { text: full.slice(0, end) + this.ELLIPSIS, cut: true };
  },

  /** A column's letters: 0 → "A", 25 → "Z", 26 → "AA". */
  columnName(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    }
    return name;
  },

  /**
   * The sheet's XML.
   * @param {string[][]} rows  From TabellifyCsv.rows
   * @param {{ kinds: string[], merges: Array<{ from: number, count: number }>, headerRows: number }} shape
   *   From TabellifyCsv.shape
   * @returns {{ xml: string, cut: number }}  `cut`: how many cells were too long
   */
  sheet(rows, shape) {
    const { kinds, merges, headerRows } = shape;
    let cut = 0;
    let textInTags = false;
    const merged = new Set(merges.flatMap((m) => Array.from({ length: m.count - 1 }, (_, i) => m.from + 1 + i)));
    const cell = (value, r, c) => {
      const ref = `${this.columnName(c)}${r + 1}`;
      const header = r < headerRows;
      // Only the first cell of a merged group name has the text.
      if (value === "" || (r === 0 && headerRows === 2 && merged.has(c))) return "";
      // Numbers are k, M, own number columns, and the ✓, which is 1 as in the CSV.
      if (!header && ((kinds[c] === "number" && this.isNumber(value)) || (kinds[c] === "tag" && value === "1"))) {
        return `<c r="${ref}" s="3"><v>${Number(value)}</v></c>`;
      }
      if (!header && kinds[c] === "tag") textInTags = true;
      const fitted = this.fit(value);
      if (fitted.cut) cut += 1;
      const style = header ? (r === 0 && headerRows === 2 ? 2 : 1) : 4;
      return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${this.escape(fitted.text)}</t></is></c>`;
    };
    const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("");
    const width = (kind) => (kind === "tag" && textInTags ? this.WIDTHS.tagText : this.WIDTHS[kind] ?? this.WIDTHS.tag);
    const cols = kinds.map((kind, c) => `<col min="${c + 1}" max="${c + 1}" width="${width(kind)}" customWidth="1"/>`).join("");
    const spans = merges
      .filter((m) => m.count > 1)
      .map((m) => `<mergeCell ref="${this.columnName(m.from)}1:${this.columnName(m.from + m.count - 1)}1"/>`);
    // The header rows and the Title column stay in place while scrolling ("frozen panes").
    const pane = `<pane xSplit="1" ySplit="${headerRows}" topLeftCell="B${headerRows + 1}" activePane="bottomRight" state="frozen"/>`;
    return {
      xml: `${this.XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>` +
        `<cols>${cols}</cols><sheetData>${body}</sheetData>` +
        (spans.length ? `<mergeCells count="${spans.length}">${spans.join("")}</mergeCells>` : "") +
        "</worksheet>",
      cut,
    };
  },

  /** The parts of the workbook that are always the same, as [path in the archive, XML]. */
  fixedParts() {
    const pkg = "http://schemas.openxmlformats.org/package/2006";
    const doc = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
    // Cell styles, by their number `s`: 0 default, 1 bold header, 2 bold centred group name,
    // 3 number at the top, 4 wrapped text at the top.
    const xf = (font, align) => `<xf numFmtId="0" fontId="${font}" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1">${align}</xf>`;
    return [
      ["[Content_Types].xml", `${this.XML_HEAD}<Types xmlns="${pkg}/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
      ["_rels/.rels", `${this.XML_HEAD}<Relationships xmlns="${pkg}/relationships">` +
        `<Relationship Id="rId1" Type="${doc}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `${this.XML_HEAD}<workbook xmlns="${main}" xmlns:r="${doc}">` +
        `<sheets><sheet name="${this.SHEET_NAME}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", `${this.XML_HEAD}<Relationships xmlns="${pkg}/relationships">` +
        `<Relationship Id="rId1" Type="${doc}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${doc}/styles" Target="styles.xml"/></Relationships>`],
      ["xl/styles.xml", `${this.XML_HEAD}<styleSheet xmlns="${main}">` +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        xf(1, '<alignment vertical="top" wrapText="1"/>') +
        xf(1, '<alignment horizontal="center" vertical="top" wrapText="1"/>') +
        xf(0, '<alignment vertical="top"/>') +
        xf(0, '<alignment vertical="top" wrapText="1"/>') +
        '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ];
  },

  /** @type {Uint32Array | null} the CRC-32 table, made on first use */
  crcTable: null,

  /**
   * The CRC-32 checksum every ZIP entry carries, so a damaged file is noticed.
   * @param {Uint8Array} bytes
   * @returns {number}
   */
  crc32(bytes) {
    this.crcTable ??= new Uint32Array(256).map((_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    let crc = 0xffffffff;
    for (const b of bytes) crc = this.crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  },

  /**
   * A ZIP archive with every entry stored (PKWARE APPNOTE.TXT 4.3.7, 4.3.12 and 4.3.16).
   * Each entry has the fixed date 1980-01-01, so the same table always gives the same bytes.
   * @param {Array<[string, string]>} parts  [path, text]
   * @returns {Uint8Array}
   */
  zip(parts) {
    const encoder = new TextEncoder();
    // Little-endian numbers: [size in bytes, value] pairs, one after the other.
    const header = (...fields) => {
      const bytes = [];
      for (const [size, value] of fields) {
        for (let i = 0; i < size; i++) bytes.push(Math.floor(value / 256 ** i) % 256);
      }
      return Uint8Array.from(bytes);
    };
    const local = [];
    const central = [];
    let offset = 0;
    for (const [path, text] of parts) {
      const name = encoder.encode(path);
      const data = encoder.encode(text);
      // Version 2.0, UTF-8 names, method 0, time 0, date 1980-01-01, checksum, two sizes,
      // name length, no extra field.
      const common = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x0021], [4, this.crc32(data)],
        [4, data.length], [4, data.length], [2, name.length], [2, 0]];
      const head = header([4, 0x04034b50], ...common);
      local.push(head, name, data);
      central.push(header([4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name);
      offset += head.length + name.length + data.length;
    }
    const size = (list) => list.reduce((sum, a) => sum + a.length, 0);
    const end = header([4, 0x06054b50], [2, 0], [2, 0], [2, parts.length], [2, parts.length],
      [4, size(central)], [4, offset], [2, 0]);
    const all = [...local, ...central, end];
    const out = new Uint8Array(size(all));
    let at = 0;
    for (const chunk of all) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  },

  /**
   * The whole export: the workbook's bytes, and counts for Debug Output (numbers only).
   * @param {Parameters<typeof TabellifyCsv.rows>[0]} view  The table, as for the CSV
   * @param {Parameters<typeof TabellifyCsv.rows>[1]} labels
   * @returns {{ bytes: Uint8Array, stats: ReturnType<typeof TabellifyCsv.stats> & { cut: number } }}
   */
  build(view, labels) {
    const sheet = this.sheet(TabellifyCsv.rows(view, labels), TabellifyCsv.shape(view));
    return {
      bytes: this.zip([...this.fixedParts(), ["xl/worksheets/sheet1.xml", sheet.xml]]),
      stats: { ...TabellifyCsv.stats(view), cut: sheet.cut },
    };
  },
};
