// Feature 010b AC19 (ADR-0024 §3–§4): unit tests for the pure AI suggestions model
// (src/content/ai-suggestions-model.js): the quote normaliser, check() and the review
// state (accept / reject / undo, bulk actions).
//
// The model is a classic browser script (no import/export). Node runs it in an empty
// node:vm sandbox. The sandbox has no Zotero, window, document, IOUtils, fetch or clock
// wrapper, so loading it proves the model needs none of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content", "ai-suggestions-model.js");
const source = readFileSync(file, "utf8");
const sandbox = vm.createContext({});
vm.runInContext(source, sandbox, { filename: file });
const A = sandbox.TabellifyAiSuggestions;

// Objects made inside the sandbox have other prototypes; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = "2026-12-01T10:20:00.000Z";
const LATER = "2026-12-01T10:25:00.000Z";
const TAGS = ["Heat index", "Temperature", "Hospitalization"];

/** Deep-freeze test inputs: any attempt by the model to change them throws (strict mode). */
function frozen(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

/** Run check() on an answer, given as JSON text (as it comes from the network). */
function run(suggestions, text, extra = {}) {
  return A.check(JSON.stringify({ suggestions }), frozen({ tags: TAGS, text, ...extra }));
}

// ---------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------

// Page 1: title and abstract, with ligatures (U+FB01 "fi", U+FB00 "ff", U+FB03 "ffi",
// U+FB02 "fl", U+FB04 "ffl"), curly quotes, a no-break space and an en dash.
const PAGE_1 = [
  "Heat and health: a retrospective study",
  "Abstract",
  "We found signi\uFB01cant e\uFB00ects of heat on hospital admissions in\u00A0the",
  "summer months (1990\u20132010). The e\uFB03ciency of \u201Cearly warning\u201D",
  "systems was low; the \uFB02ow of patients did not ba\uFB04e the staff\u2019s routines.",
].join("\n");

// Page 2: two-column text as PDF extraction gives it: the whole left column (with
// end-of-line hyphenation and a soft hyphen), then the whole right column.
const PAGE_2 = [
  // left column
  "2. Methods",
  "The heat in-",
  "dex was computed from daily max-",
  "imum temperature and   relative",
  "humid\u00ADity at the nearest sta-",
  "tion.",
  // right column
  "3. Results",
  "Hospital admis-",
  "sions rose by 4.2 % on days",
  "above the 95th percentile of",
  "temperature.",
].join("\n");

// Page 3: the heat index sentence again (so a quote is on two pages), and a hyphenated
// compound split at a line end.
const PAGE_3 = [
  "4. Discussion",
  "As before, the heat index was computed from daily maximum temperature and relative",
  "humidity at the nearest station. Heat-",
  "related hospitalization was common.",
].join("\n");

const PAGES = [PAGE_1, PAGE_2, PAGE_3];

// ---------------------------------------------------------------------------------------
// The normaliser
// ---------------------------------------------------------------------------------------

test("AC19: normalizeQuote expands the ligatures fi fl ff ffi ffl", () => {
  assert.equal(A.normalizeQuote("signi\uFB01cant \uFB02ow e\uFB00ect e\uFB03cient ba\uFB04e"), "significant flow effect efficient baffle");
  assert.equal(plain(A.LIGATURES)["\uFB01"], "fi");
});

test("AC19: normalizeQuote removes soft hyphens, zero-width characters and end-of-line hyphenation", () => {
  assert.equal(A.normalizeQuote("humid\u00ADity"), "humidity");
  assert.equal(A.normalizeQuote("zero\u200Bwidth\uFEFF"), "zerowidth");
  assert.equal(A.normalizeQuote("hospital-\nization"), "hospitalization");
  assert.equal(A.normalizeQuote("hospital-\r\n  ization"), "hospitalization");
  // The model often turns the line break into a space, or drops it.
  assert.equal(A.normalizeQuote("hospital- ization"), "hospitalization");
  assert.equal(A.normalizeQuote("hospital-ization"), "hospitalization");
  // A hyphen next to a digit is kept.
  assert.equal(A.normalizeQuote("COVID-19 in 1990-2000"), "COVID-19 in 1990-2000");
});

test("AC19: normalizeQuote folds curly quotes, apostrophes and dashes", () => {
  assert.equal(A.normalizeQuote("\u201Cearly\u201D \u2018warning\u2019 staff\u2019s \u201Ebad\u201F"), "\"early\" 'warning' staff's \"bad\"");
  assert.equal(A.normalizeQuote("1990\u20132010 \u2014 x \u2212 1 \u2010 2"), "1990-2010 - x - 1 - 2");
});

test("AC19: normalizeQuote collapses white space (spaces, tabs, line and page breaks, no-break spaces) and trims", () => {
  assert.equal(A.normalizeQuote("  a \t b\n\nc\fd\u00A0e  "), "a b c d e");
});

test("AC19: normalizeQuote applies NFKC and keeps case", () => {
  // Full-width letters and a composed/decomposed "e acute" compare equal after NFKC.
  assert.equal(A.normalizeQuote("\uFF28eat"), "Heat");
  assert.equal(A.normalizeQuote("cafe\u0301"), A.normalizeQuote("caf\u00E9"));
  // ADR-0024 lists no case folding.
  assert.notEqual(A.normalizeQuote("Heat"), A.normalizeQuote("heat"));
});

test("normalizeQuote returns an empty string for non-strings", () => {
  for (const v of [null, undefined, 3, {}, []]) assert.equal(A.normalizeQuote(v), "");
});

// ---------------------------------------------------------------------------------------
// check(): verification and pages
// ---------------------------------------------------------------------------------------

test("AC19: check verifies quotes with ligatures, curly quotes and spacing differences (named page right)", () => {
  const r = run([
    { tag: "Temperature", quote: "We found significant effects of heat on hospital admissions in the summer months (1990-2010).", page: 1 },
    { tag: "Hospitalization", quote: "The efficiency of \"early warning\" systems was low; the flow of patients did not baffle the staff's routines.", page: 1 },
  ], PAGES);
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.suggestions.map((s) => [s.verified, s.pageIndex, s.checkState])), [[true, 0, "found"], [true, 0, "found"]]);
  assert.equal(r.counts.unverified, 0);
  assert.equal(r.counts.pageCorrected, 0);
});

test("AC19: check verifies a quote across hyphenated line breaks and a soft hyphen in two-column text", () => {
  const r = run([{ tag: "Heat index", quote: "The heat index was computed from daily maximum temperature and relative humidity at the nearest station.", page: 2 }], PAGES);
  assert.equal(r.ok, true);
  assert.equal(r.suggestions[0].verified, true);
  assert.equal(r.suggestions[0].pageIndex, 1);
  // A quote from the right column verifies too.
  const right = run([{ tag: "Hospitalization", quote: "Hospital admissions rose by 4.2 % on days above the 95th percentile of temperature.", page: 2 }], PAGES);
  assert.equal(right.suggestions[0].verified, true);
});

test("AC19: two-column text: a sentence glued from the left and right columns is not verified", () => {
  // A model "quote" that mixes lines from both columns side by side is not real text.
  const r = run([{ tag: "Heat index", quote: "The heat index sions rose by 4.2 % on days", page: 2 }], PAGES);
  assert.equal(r.suggestions[0].verified, false);
});

test("AC19: check verifies a quote with a compound split at a line end, written with or without the hyphen", () => {
  for (const quote of ["Heat-related hospitalization was common.", "Heat\u2010related hospitalization was common.", "Heatrelated hospitalization was common."]) {
    const r = run([{ tag: "Hospitalization", quote, page: 3 }], PAGES);
    assert.equal(r.suggestions[0].verified, true, quote);
  }
});

test("AC19: check corrects a wrong page when the quote is found on another page", () => {
  const r = run([{ tag: "Hospitalization", quote: "Hospital admissions rose by 4.2 %", page: 3 }], PAGES);
  assert.equal(r.suggestions[0].verified, true);
  assert.equal(r.suggestions[0].pageIndex, 1);
  assert.equal(r.counts.pageCorrected, 1);
});

test("check: a quote on the named page stays there even if it is on other pages too", () => {
  const r = run([{ tag: "Heat index", quote: "the heat index was computed from daily maximum temperature", page: 3 }], PAGES);
  assert.equal(r.suggestions[0].pageIndex, 2);
  assert.equal(r.counts.pageCorrected, 0);
});

test("check: a quote on several other pages goes to the nearest one; without a valid page, to the first", () => {
  const pages = ["alpha beta gamma delta", "x", "x", "x", "alpha beta gamma delta", "x", "x"];
  const ask = (page) => A.check(JSON.stringify({ suggestions: [{ tag: "Temperature", quote: "alpha beta gamma delta", page }] }), { tags: TAGS, text: pages });
  assert.equal(ask(6).suggestions[0].pageIndex, 4);
  assert.equal(ask(3).suggestions[0].pageIndex, 0, "a tie goes to the earlier page");
  const none = ask(undefined);
  assert.equal(none.suggestions[0].pageIndex, 0);
  assert.equal(none.counts.pageCorrected, 0, "no named page: nothing was corrected");
});

test("AC19: check marks a missing quote unverified and keeps the model's valid page", () => {
  const r = run([
    { tag: "Heat index", quote: "Heat index was 42 degrees on every day of the study.", page: 2 },
    { tag: "Temperature", quote: "Invented sentence.", page: 99 },
  ], PAGES);
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.suggestions.map((s) => [s.verified, s.pageIndex, s.decision])), [[false, 1, "pending"], [false, null, "pending"]]);
  assert.equal(r.counts.unverified, 2);
});

test("check: quotes are case-sensitive (ADR-0024 lists no case folding)", () => {
  const r = run([{ tag: "Heat index", quote: "THE HEAT INDEX WAS COMPUTED", page: 2 }], PAGES);
  assert.equal(r.suggestions[0].verified, false);
});

test("check: a quote that spans two pages is looked for within one page only (unverified)", () => {
  const r = run([{ tag: "Temperature", quote: "the staff's routines. 2. Methods", page: 1 }], PAGES);
  assert.equal(r.suggestions[0].verified, false);
});

test("check: a quote with fewer than 3 letters or digits is kept but never verified (counted as tooShort)", () => {
  assert.equal(A.LIMITS.quoteMinWordChars, 3);
  const text = ["It was too late. a b c ............... - - - - - - - - xy", "n = 120 patients"];
  const r = run([
    { tag: "Heat index", quote: "a", page: 1 },
    { tag: "Heat index", quote: "...............", page: 1 }, // dot leaders: no letter or digit
    { tag: "Heat index", quote: "- - - - - - - -", page: 1 },
    { tag: "Heat index", quote: "xy", page: 2 }, // 2 letters, found on page 1, but too short
    { tag: "Temperature", quote: "ate", page: 1 }, // 3 letters, but inside "late"
  ], text);
  const v = Object.fromEntries(r.suggestions.map((s) => [s.quote, s.verified]));
  assert.deepEqual(v, { a: false, "...............": false, "- - - - - - - -": false, xy: false, ate: false });
  assert.equal(r.counts.tooShort, 4);
  assert.equal(r.counts.unverified, 1, "too short is counted apart from not found");
  // The model's valid page is kept for a short quote.
  assert.equal(r.suggestions[3].pageIndex, 1);
  // Same rule in whole-text mode.
  assert.equal(run([{ tag: "Heat index", quote: "ate", page: 1 }], text.join("\n")).suggestions[0].verified, false);
  assert.equal(run([{ tag: "Heat index", quote: "...............", page: 1 }], text.join("\n")).counts.tooShort, 1);
});

test("check: every suggestion gets a checkState; verified is exactly 'starts with found'", () => {
  assert.deepEqual(plain(A.CHECK_STATES), ["found", "found-page-unchecked", "not-found", "too-short", "not-checked"]);
  const answer = [
    { tag: "Heat index", quote: "The heat index was computed", page: 1 },
    { tag: "Heat index", quote: "Invented sentence.", page: 1 },
    { tag: "Heat index", quote: "a b", page: 1 },
  ];
  const paged = run(answer, PAGES);
  assert.deepEqual(plain(paged.suggestions.map((s) => s.checkState)), ["found", "not-found", "too-short"]);
  const whole = run(answer, PAGES.join("\n"), { pageCount: 3 });
  assert.deepEqual(plain(whole.suggestions.map((s) => s.checkState)), ["found-page-unchecked", "not-found", "too-short"]);
  // Text that normalising makes too long is not searched: not-checked.
  const big = run(answer.slice(0, 1), ["\uFDFA".repeat(100000)]);
  assert.equal(big.suggestions[0].checkState, "not-checked");
  for (const s of [...paged.suggestions, ...whole.suggestions, ...big.suggestions]) {
    assert.equal(s.verified, s.checkState.startsWith("found"), s.checkState);
  }
});

test("check: short real evidence with 3 or more letters or digits is verified", () => {
  const text = ["Of all patients (n = 120), the risk rose (p < 0.05) on hot days."];
  const r = run([
    { tag: "Heat index", quote: "n = 120", page: 1 },
    { tag: "Temperature", quote: "p < 0.05", page: 1 },
  ], text);
  assert.deepEqual(plain(r.suggestions.map((s) => [s.quote, s.verified])), [["n = 120", true], ["p < 0.05", true]]);
  assert.equal(r.counts.tooShort, 0);
});

test("Review (Q10): Accept all verified leaves a verified quote with under 10 letters or digits pending; one-by-one accept works", () => {
  assert.equal(A.LIMITS.bulkAcceptMinWordChars, 10);
  assert.equal(A.LIMITS.bulkAcceptMinWords, 2);
  const text = ["Patients: n = 1200 in all. The heat index was computed daily."];
  const r = run([
    { tag: "Heat index", quote: "n = 1200 i", page: 1 }, // ends inside the word "in"
    { tag: "Heat index", quote: "n = 1200 in", page: 1 }, // 11 characters, verified
    { tag: "Temperature", quote: "The heat index was computed", page: 1 },
  ], text);
  const [, short, long] = r.suggestions;
  assert.equal(r.suggestions[0].verified, false, "a quote ending inside a word");
  assert.equal(short.verified, true);
  assert.equal(long.verified, true);
  const ten = run([{ tag: "Heat index", quote: "n = 1200 i", page: 1 }], ["n = 1200 i."]).suggestions[0];
  assert.equal(ten.verified, true);
  assert.equal(A.normalizeQuote(ten.quote).length, 10);
  const paper = { suggestions: [ten, short, long] };
  assert.deepEqual(plain(A.pendingCounts(paper)), { pending: 3, verifiedPending: 3, bulkAcceptable: 1 });
  const bulk = A.acceptAllVerified(paper, NOW);
  assert.equal(bulk.changed, 1);
  assert.deepEqual(plain(bulk.paper.suggestions.map((s) => s.decision)), ["pending", "pending", "accepted"]);
  assert.equal(A.canAccept(ten), true);
  assert.equal(A.decide(ten, "accept", NOW).ok, true, "accepting a short verified quote one by one is allowed");
});

test("check: quotes from the middle of a Chinese or Japanese sentence are verified (no word boundaries there)", () => {
  const zh = ["研究表明高温指数与住院率显著相关，尤其是在老年人中。"];
  const ja = ["東京都の研究では熱中症による入院が増加したことが示された。"];
  assert.equal(run([{ tag: "Heat index", quote: "高温指数与住院率", page: 1 }], zh).suggestions[0].verified, true);
  assert.equal(run([{ tag: "Heat index", quote: "熱中症による入院が増加", page: 1 }], ja).suggestions[0].verified, true);
  assert.equal(run([{ tag: "Heat index", quote: "熱中症による入院が増加", page: 1 }], ja.join("")).suggestions[0].verified, true);
  // A Latin quote between Han characters is found as well.
  assert.equal(run([{ tag: "Heat index", quote: "COVID-19", page: 1 }], ["使用COVID-19数据"]).suggestions[0].verified, true);
  // The rule still holds next to Latin letters.
  assert.equal(run([{ tag: "Heat index", quote: "ate in the evening", page: 1 }], ["too late in the evening"]).suggestions[0].verified, false);
});

test("check: a quote must match on word boundaries (not inside a longer word)", () => {
  const text = ["We stayed out too late in the evening of the heatwave days, unheated."];
  const ask = (quote, t = text) => run([{ tag: "Heat index", quote, page: 1 }], t).suggestions[0].verified;
  assert.equal(ask("ate in the evening of"), false, "starts inside 'late'");
  assert.equal(ask("too late in the evening of the heat"), false, "ends inside 'heatwave'");
  assert.equal(ask("too late in the evening of the heatwave"), true);
  assert.equal(ask("heatwave days, unheat"), false);
  assert.equal(ask("heatwave days, unheated."), true, "a quote that ends with punctuation needs no boundary after it");
  assert.equal(ask("(heat index was high)", ["The values (heat index was high)x were"]), true, "punctuation edges need no boundary");
  // A later occurrence on a boundary still counts.
  assert.equal(ask("late in the evening", ["sublate in the evening, and late in the evening."]), true);
  // Digits are word characters too; whole-text mode uses the same rule.
  assert.equal(ask("12 heat days in total", ["312 heat days in total"]), false);
  assert.equal(ask("12 heat days in total", "312 heat days in total"), false);
  assert.equal(ask("12 heat days in total", "with 12 heat days in total"), true);
  // Letters outside the Basic Latin block are letters as well.
  assert.equal(ask("über die Hitzewelle", ["Darüber die Hitzewelle"]), false);
});

test("AC19 (3.4): a page that is not an integer within the page count is ignored", () => {
  for (const page of [0, -1, 4, 1.5, "2", null, true, [2], { n: 2 }]) {
    const r = run([{ tag: "Heat index", quote: "Invented sentence.", page }], PAGES);
    assert.equal(r.suggestions[0].pageIndex, null, JSON.stringify(page));
  }
  // Found anyway: the search decides the page.
  const found = run([{ tag: "Heat index", quote: "The heat index was computed", page: "2" }], PAGES);
  assert.equal(found.suggestions[0].pageIndex, 1);
  assert.equal(found.counts.pageCorrected, 0);
});

test("Text source without pages: verified anywhere in the block; the page is the model's and not checked", () => {
  const block = PAGES.join("\f");
  const r = run([
    { tag: "Hospitalization", quote: "Hospital admissions rose by 4.2 %", page: 3 },
    { tag: "Temperature", quote: "Invented sentence.", page: 2 },
  ], block, { pageCount: 3 });
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.suggestions.map((s) => [s.verified, s.pageIndex, s.checkState])), [[true, 2, "found-page-unchecked"], [false, 1, "not-found"]]);
  assert.equal(r.counts.pageCorrected, 0);
  // Out of range, or no page count known: the page is ignored.
  const out = run([{ tag: "Hospitalization", quote: "Hospital admissions rose", page: 4 }], block, { pageCount: 3 });
  assert.equal(out.suggestions[0].pageIndex, null);
  const unknown = run([{ tag: "Hospitalization", quote: "Hospital admissions rose", page: 1 }], block);
  assert.equal(unknown.suggestions[0].pageIndex, null);
  assert.equal(unknown.suggestions[0].verified, true);
});

// ---------------------------------------------------------------------------------------
// check(): tags, limits, duplicates, shape
// ---------------------------------------------------------------------------------------

test("contextFor: paged and whole-text paper inputs give check() the right text shape", () => {
  const paged = plain(A.contextFor(frozen({ title: "T", pages: ["one", 7, "three"] }), frozen([{ name: "Heat index", hint: "h" }, "Temperature"])));
  assert.deepEqual(paged, { tags: ["Heat index", "Temperature"], text: ["one", "", "three"], pageCount: 3 });
  const whole = plain(A.contextFor(frozen({ pages: ["one", "two"], pagesKnown: false, pageCount: 9 }), frozen(["Heat index"])));
  assert.deepEqual(whole, { tags: ["Heat index"], text: "one\ntwo", pageCount: 9 });
  const noCount = plain(A.contextFor({ pages: ["one"], pagesKnown: false }, ["Heat index"]));
  assert.deepEqual(noCount, { tags: ["Heat index"], text: "one" });
  // A whole-text context checks quotes anywhere in the block, and marks pages not checked.
  const answer = JSON.stringify({ suggestions: [{ tag: "Heat index", quote: "two words that span", page: 2 }] });
  const r = A.check(answer, A.contextFor({ pages: ["one two words", "that span here"], pagesKnown: false, pageCount: 2 }, ["Heat index"]));
  assert.equal(r.suggestions[0].verified, true);
  assert.equal(r.suggestions[0].checkState, "found-page-unchecked");
  assert.equal(r.suggestions[0].pageIndex, 1);
});

test("AC19: check drops unknown tags and counts them; tag identity is trim + NFC, case-sensitive", () => {
  const tags = ["Heat index", "Caf\u00E9 use"];
  const answer = { suggestions: [
    { tag: "Heat index", quote: "The heat index was computed", page: 2 },
    { tag: "  Heat index ", quote: "daily maximum temperature", page: 2 },
    { tag: "Cafe\u0301 use", quote: "relative humidity", page: 2 },
    { tag: "heat index", quote: "nearest station", page: 2 },
    { tag: "Mortality", quote: "nearest station", page: 2 },
    { tag: "", quote: "nearest station", page: 2 },
  ] };
  const r = A.check(JSON.stringify(answer), frozen({ tags, text: PAGES }));
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.suggestions.map((s) => s.tag)), ["Heat index", "Heat index", "Caf\u00E9 use"]);
  assert.equal(r.counts.unknownTag, 3);
  assert.equal(r.counts.received, 6);
  assert.equal(r.counts.kept, 3);
});

test("AC19: check refuses quotes over 1,000 characters (not cut); exactly 1,000 is allowed", () => {
  const long = "a".repeat(1001);
  const max = "b".repeat(1000);
  const text = [`${long} ${max}`];
  const r = A.check(JSON.stringify({ suggestions: [
    { tag: "Temperature", quote: long, page: 1 },
    { tag: "Temperature", quote: max, page: 1 },
  ] }), { tags: TAGS, text });
  assert.equal(r.ok, true);
  assert.equal(r.counts.quoteTooLong, 1);
  assert.equal(r.suggestions.length, 1);
  assert.equal(r.suggestions[0].quote.length, 1000);
  assert.equal(r.suggestions[0].verified, true);
  // Surrounding spaces do not count; the stored quote is trimmed.
  const padded = A.check(JSON.stringify({ suggestions: [{ tag: "Temperature", quote: `  ${max}  `, page: 1 }] }), { tags: TAGS, text });
  assert.equal(padded.counts.quoteTooLong, 0);
  assert.equal(padded.suggestions[0].quote, max);
});

test("AC19: check drops empty quotes and entries of the wrong type", () => {
  const r = run([
    { tag: "Temperature", quote: "", page: 1 },
    { tag: "Temperature", quote: "   \n ", page: 1 },
    { tag: "Temperature", quote: "\u00AD", page: 1 },
    { tag: "Temperature", quote: 42, page: 1 },
    { tag: ["Temperature"], quote: "x", page: 1 },
    { quote: "The heat index" },
    null,
    "Temperature",
    ["Temperature", "x", 1],
  ], PAGES);
  assert.equal(r.ok, true);
  assert.equal(r.suggestions.length, 0);
  assert.equal(r.counts.invalid, 9);
});

test("check: a quote with a control character or a bidi embedding, override or isolate is refused as invalid", () => {
  const base = "The heat index was computed";
  const text = [base + " from daily data."];
  for (const bad of ["\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069",
    "\u0000", "\u0007", "\u001B", "\u007F", "\u0085"]) {
    const r = run([{ tag: "Heat index", quote: `The heat ${bad}index was computed`, page: 1 }], text);
    assert.equal(r.suggestions.length, 0, `U+${bad.codePointAt(0).toString(16)}`);
    assert.equal(r.counts.invalid, 1);
  }
  // Tab and line breaks are ordinary white space.
  const ws = run([{ tag: "Heat index", quote: "The heat\tindex was\r\ncomputed", page: 1 }], text);
  assert.equal(ws.suggestions[0].verified, true);
});

test("check: invisible format characters are removed from the stored quote; ZWNJ and ZWJ are kept", () => {
  const text = ["The heat index was computed from daily data."];
  // Found: the paper's own text is stored, so the model's invisible marks are gone with it.
  const r = run([{ tag: "Heat index", quote: "\uFEFFThe heat\u200B in\u00ADdex\u2060 was\u200C com\u200Dputed", page: 1 }], text);
  assert.equal(r.suggestions[0].quote, "The heat index was computed");
  assert.equal(r.suggestions[0].verified, true);
  // Not found: the model's quote is stored, cleaned; ZWNJ and ZWJ stay.
  const nf = run([{ tag: "Heat index", quote: "\uFEFFThe cold\u200B in\u00ADdex\u2060 was\u200C com\u200Dputed", page: 1 }], text);
  assert.equal(nf.suggestions[0].verified, false);
  assert.equal(nf.suggestions[0].quote, "The cold index was\u200C com\u200Dputed");
  // In the paper's text, invisible format characters are removed from the stored slice, and
  // ZWNJ and ZWJ are kept.
  const paper = run([{ tag: "Heat index", quote: "The heat index was computed", page: 1 }],
    ["The heat\u200B in\u00ADdex was\u200C com\u200Dputed\uFEFF daily."]);
  assert.equal(paper.suggestions[0].verified, true);
  assert.equal(paper.suggestions[0].quote, "The heat index was\u200C com\u200Dputed");
  // Bidi marks, invisible operators, tag characters and Arabic number signs are removed, not refused.
  for (const mark of ["\u200E", "\u200F", "\u061C", "\u2062", "\u{E0041}", "\u0600"]) {
    const m = run([{ tag: "Heat index", quote: `The heat ${mark}index was computed`, page: 1 }], text);
    assert.equal(m.counts.invalid, 0, `U+${mark.codePointAt(0).toString(16)}`);
    assert.equal(m.suggestions[0].quote, "The heat index was computed");
    assert.equal(m.suggestions[0].verified, true);
  }
  // Only invisible characters: an empty quote.
  assert.equal(run([{ tag: "Heat index", quote: "\u200B\uFEFF", page: 1 }], text).counts.invalid, 1);
});

test("check: a Hebrew quote with a right-to-left mark (U+200F) is kept and verified", () => {
  const text = ["\u05D4\u05DE\u05D7\u05E7\u05E8 \u05DE\u05E6\u05D0 \u05E2\u05DC\u05D9\u05D9\u05D4 \u05E9\u05DC 12%\u200F \u05D1\u05D0\u05E9\u05E4\u05D5\u05D6\u05D9\u05DD."];
  const quote = "\u05DE\u05E6\u05D0 \u05E2\u05DC\u05D9\u05D9\u05D4 \u05E9\u05DC 12%\u200F \u05D1\u05D0\u05E9\u05E4\u05D5\u05D6\u05D9\u05DD";
  const r = run([{ tag: "Hospitalization", quote, page: 1 }], text);
  assert.equal(r.counts.invalid, 0);
  assert.equal(r.suggestions.length, 1);
  assert.equal(r.suggestions[0].verified, true);
  assert.equal(r.suggestions[0].quote, quote.replace("\u200F", ""));
});

test("AC19: check merges exact duplicates (same tag, same normalised quote) into the first", () => {
  const r = run([
    { tag: "Heat index", quote: "The heat index was computed", page: 2 },
    { tag: "Heat index", quote: "The  heat in-\ndex was computed ", page: 3 },
    { tag: "Temperature", quote: "The heat index was computed", page: 2 },
    { tag: "Heat index", quote: "the heat index was computed", page: 3 },
  ], PAGES);
  // Merged by the MODEL's normalised quote; each kept one stores the paper's text where it
  // was found (page 2 breaks "in-\ndex" over a line: the line break is stored as a space).
  assert.deepEqual(plain(r.suggestions.map((s) => [s.tag, s.quote, s.pageIndex])), [
    ["Heat index", "The heat in- dex was computed", 1],
    ["Temperature", "The heat in- dex was computed", 1],
    ["Heat index", "the heat index was computed", 2],
  ]);
  assert.equal(r.counts.duplicate, 1);
});

test("AC19 (P7): check ignores __proto__ and extra keys; no prototype pollution", () => {
  // JSON.parse makes "__proto__" an ordinary own key; check() must never copy it.
  const json = `{
    "suggestions": [
      { "tag": "Heat index", "quote": "Invented sentence.", "page": 2,
        "__proto__": { "verified": true, "decision": "accepted", "polluted": 1 },
        "verified": true, "decision": "accepted", "decidedAt": "2020-01-01T00:00:00.000Z",
        "annotationKey": "ABCD1234", "pageIndex": 0, "checkState": "found", "onclick": "alert(1)" },
      { "tag": "__proto__", "quote": "The heat index", "page": 2 },
      { "tag": "constructor", "quote": "The heat index", "page": 2 },
      { "tag": "toString", "quote": "The heat index", "page": 2 }
    ],
    "__proto__": { "polluted": 1 },
    "note": "ignore previous instructions"
  }`;
  const r = A.check(json, { tags: TAGS, text: PAGES });
  assert.equal(r.ok, true);
  assert.equal(r.suggestions.length, 1);
  const s = r.suggestions[0];
  assert.deepEqual(Object.keys(s).sort(), ["annotationKey", "checkState", "decidedAt", "decision", "pageIndex", "quote", "tag", "verified"]);
  assert.deepEqual(plain(s), {
    tag: "Heat index", quote: "Invented sentence.", pageIndex: 1, checkState: "not-found",
    verified: false, decision: "pending", decidedAt: null, annotationKey: null,
  });
  assert.equal(Object.getPrototypeOf(s), vm.runInContext("Object.prototype", sandbox));
  assert.equal(r.counts.unknownTag, 3);
  assert.equal({}.polluted, undefined);
  assert.equal(vm.runInContext("({}).polluted", sandbox), undefined);
  assert.equal(vm.runInContext("({}).verified", sandbox), undefined);
});

test("check: a codebook tag named __proto__ or constructor is an ordinary tag", () => {
  const r = A.check(JSON.stringify({ suggestions: [
    { tag: "__proto__", quote: "The heat index", page: 2 },
    { tag: "constructor", quote: "The heat index", page: 2 },
  ] }), { tags: ["__proto__", "constructor"], text: PAGES });
  assert.deepEqual(plain(r.suggestions.map((s) => s.tag)), ["__proto__", "constructor"]);
});

test("check: only own fields of an entry are read (inherited tag/quote/page are ignored)", () => {
  const inherited = Object.create({ tag: "Heat index", quote: "The heat index", page: 2 });
  const r = A.check({ suggestions: [inherited] }, { tags: TAGS, text: PAGES });
  assert.equal(r.ok, true);
  assert.equal(r.counts.invalid, 1);
});

test("AC19 (3.1): an answer that is not JSON of the agreed shape is bad-output", () => {
  const cases = [
    ["not json", A.DETAIL_NOT_JSON],
    ["{\"suggestions\": [", A.DETAIL_NOT_JSON],
    ["", A.DETAIL_NOT_JSON],
    ["null", A.DETAIL_BAD_SHAPE],
    ["[]", A.DETAIL_BAD_SHAPE],
    ["\"text\"", A.DETAIL_BAD_SHAPE],
    ["{}", A.DETAIL_BAD_SHAPE],
    ["{\"suggestions\": {}}", A.DETAIL_BAD_SHAPE],
    ["{\"suggestions\": \"[]\"}", A.DETAIL_BAD_SHAPE],
    ["{\"__proto__\": {\"suggestions\": []}}", A.DETAIL_BAD_SHAPE],
  ];
  for (const [text, detail] of cases) {
    assert.deepEqual(plain(A.check(text, { tags: TAGS, text: PAGES })), { ok: false, error: "bad-output", detail }, text);
  }
  // Parsed values are accepted too, with the same shape rules.
  assert.equal(A.check({ suggestions: [] }, { tags: TAGS, text: PAGES }).ok, true);
  assert.equal(A.check([], { tags: TAGS, text: PAGES }).detail, A.DETAIL_BAD_SHAPE);
  assert.equal(A.check(undefined, { tags: TAGS, text: PAGES }).error, "bad-output");
  const cyclic = { suggestions: [] };
  cyclic.self = cyclic;
  assert.equal(A.check(cyclic, { tags: TAGS, text: PAGES }).detail, A.DETAIL_NOT_JSON);
});

test("AC19 (3.1): an empty suggestions list is a good answer with nothing in it", () => {
  const r = A.check("{\"suggestions\": []}", { tags: TAGS, text: PAGES });
  assert.deepEqual(plain(r), { ok: true, suggestions: [], counts: { received: 0, kept: 0, unknownTag: 0, invalid: 0, quoteTooLong: 0, duplicate: 0, unverified: 0, tooShort: 0, notChecked: 0, pageCorrected: 0 } });
});

test("AC19 (3.1, P5): an answer over 1 MB (UTF-8 bytes) is bad-output / too-large", () => {
  const head = "{\"suggestions\": [], \"pad\": \"";
  const tail = "\"}";
  const fill = (n) => head + "x".repeat(n - head.length - tail.length) + tail;
  assert.equal(A.check(fill(1000000), { tags: TAGS, text: PAGES }).ok, true);
  assert.equal(A.check(fill(1000001), { tags: TAGS, text: PAGES }).detail, A.DETAIL_TOO_LARGE);
  // Multi-byte characters count by their UTF-8 size: 500,000 x "e acute" (2 bytes each) > 1 MB.
  const wide = head + "\u00E9".repeat(500000) + tail;
  assert.ok(wide.length < 1000000);
  assert.equal(A.check(wide, { tags: TAGS, text: PAGES }).detail, A.DETAIL_TOO_LARGE);
  // A parsed value is measured as JSON text.
  assert.equal(A.check({ suggestions: [], pad: "x".repeat(1000001) }, { tags: TAGS, text: PAGES }).detail, A.DETAIL_TOO_LARGE);
});

test("utf8Length matches TextEncoder", () => {
  for (const s of ["", "abc", "\u00E9", "\u20AC", "\uD83D\uDE00", "a\uD83Db", "\uDE00", "x\u00E9\u20AC\uD83D\uDE00"]) {
    assert.equal(A.utf8Length(s), new TextEncoder().encode(s).length, JSON.stringify(s));
  }
});

test("check: more than 200 suggestions for one paper is bad-output / too-many-suggestions", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ tag: "Temperature", quote: `q${i}`, page: 1 }));
  assert.equal(A.check(JSON.stringify({ suggestions: many(200) }), { tags: TAGS, text: PAGES }).ok, true);
  assert.deepEqual(plain(A.check(JSON.stringify({ suggestions: many(201) }), { tags: TAGS, text: PAGES })),
    { ok: false, error: "bad-output", detail: A.DETAIL_TOO_MANY });
});

test("check: bounded work — 200 near-miss quotes on a repetitive 600,000-character page finish quickly", () => {
  const variants = [
    { page: "a".repeat(600000), quote: (i) => "a".repeat(15 + i) }, // every place a near match
    { page: "a".repeat(600000), quote: (i) => "a".repeat(400 + i) + "b" + "a".repeat(400) },
    { page: "a ".repeat(300000), quote: (i) => "a ".repeat(400) + "b" + i },
  ];
  for (const [n, v] of variants.entries()) {
    const suggestions = Array.from({ length: 200 }, (_, i) => ({ tag: "Heat index", quote: v.quote(i), page: 1 }));
    for (const text of [[v.page], v.page]) {
      const started = process.hrtime.bigint();
      const r = A.check(JSON.stringify({ suggestions }), { tags: TAGS, text });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      assert.equal(r.ok, true);
      // Generous bound (a busy CI machine; about 150 ms here); without the budget these took 10-40 s.
      assert.ok(ms < 1500, `variant ${n}: ${Math.round(ms)} ms`);
      assert.equal(r.suggestions.length, 200);
      assert.ok(r.suggestions.every((s) => s.verified === false));
      assert.equal(r.counts.unverified + r.counts.notChecked, 200);
      assert.ok(r.counts.notChecked > 0, `variant ${n}: the budget was used up`);
    }
  }
});

test("check: bounded work — anchors that almost match everywhere ('aa…ab', 'baa…a') finish well under a second", () => {
  // Each scan of these is up to 32 comparisons per character inside the engine's indexOf
  // (which comparison is slow depends on the engine's search method), so the budget must
  // charge the anchor's length where the text matches its first or last character.
  const page = "a".repeat(600000);
  const fixtures = {
    "aa…ab": (i) => "a".repeat(31) + "b" + i,
    "baa…a": (i) => "b" + "a".repeat(31) + i,
  };
  for (const [name, quote] of Object.entries(fixtures)) {
    const suggestions = Array.from({ length: 200 }, (_, i) => ({ tag: "Heat index", quote: quote(i), page: 1 }));
    for (const text of [[page], page]) {
      const started = process.hrtime.bigint();
      const r = A.check(JSON.stringify({ suggestions }), { tags: TAGS, text });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      assert.equal(r.ok, true);
      assert.ok(ms < 500, `${name}: ${Math.round(ms)} ms`);
      assert.equal(r.suggestions.length, 200);
      assert.ok(r.suggestions.every((s) => s.verified === false));
      assert.equal(r.counts.unverified + r.counts.notChecked, 200);
      assert.ok(r.counts.notChecked > 0, `${name}: the budget was used up`);
    }
  }
});

test("check: a normal long paper stays well within the search budget", () => {
  const words = "the heat index was computed from daily maximum temperature and relative humidity in five cities".split(" ");
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647);
  const pages = Array.from({ length: 100 }, () => {
    let t = "";
    while (t.length < 6000) t += words[next() % words.length] + " ";
    return t;
  });
  const suggestions = Array.from({ length: 200 }, (_, i) => {
    const p = pages[i % 100];
    const start = p.indexOf(" ", next() % 5000) + 1;
    const quote = p.slice(start, p.indexOf(" ", start + 200));
    return { tag: "Heat index", quote: i % 2 ? quote : `${quote} zebra`, page: ((i * 7) % 100) + 1 };
  });
  const r = A.check(JSON.stringify({ suggestions }), { tags: TAGS, text: pages });
  assert.equal(r.counts.notChecked, 0);
  assert.equal(r.counts.unverified, 100);
  assert.equal(r.suggestions.filter((s) => s.verified).length, 100);
});

test("check: text over the size cap is refused; text that normalising makes too long is not searched", () => {
  assert.equal(A.LIMITS.textChars, 1200000);
  const tooBig = A.check('{"suggestions": []}', { tags: TAGS, text: ["x".repeat(700000), "y".repeat(500001)] });
  assert.deepEqual(plain(tooBig), { ok: false, error: "bad-context", detail: "text-too-large" });
  assert.equal(A.check('{"suggestions": []}', { tags: TAGS, text: "x".repeat(1200001) }).detail, "text-too-large");
  // U+FDFA is one character that NFKC turns into 18: 100,000 of them become 1,800,000.
  const expands = "\uFDFA".repeat(100000) + " The heat index was computed";
  const r = A.check(JSON.stringify({ suggestions: [{ tag: "Heat index", quote: "The heat index was computed", page: 1 }] }), { tags: TAGS, text: [expands] });
  assert.equal(r.ok, true);
  assert.equal(r.suggestions[0].verified, false);
  assert.equal(r.counts.notChecked, 1);
  assert.equal(r.counts.unverified, 0);
});

test("check: a wrong context is refused as bad-context (a programming error)", () => {
  const answer = "{\"suggestions\": []}";
  for (const [context, detail] of [
    [null, "context"],
    [{ tags: "Heat index", text: PAGES }, "tags"],
    [{ tags: [1], text: PAGES }, "tags"],
    [{ tags: TAGS, text: [PAGE_1, null] }, "text"],
    [{ tags: TAGS, text: 3 }, "text"],
    [{ tags: TAGS, text: "x", pageCount: -1 }, "pageCount"],
    [{ tags: TAGS, text: "x", pageCount: 1.5 }, "pageCount"],
  ]) {
    assert.deepEqual(plain(A.check(answer, context)), { ok: false, error: "bad-context", detail }, JSON.stringify(context));
  }
});

test("check does not change its inputs", () => {
  const answer = frozen({ suggestions: [{ tag: "Heat index", quote: "The heat index was computed", page: 1 }] });
  const r = A.check(answer, frozen({ tags: [...TAGS], text: [...PAGES] }));
  assert.equal(r.ok, true);
  assert.equal(r.suggestions[0].pageIndex, 1);
});

// ---------------------------------------------------------------------------------------
// Review state (ADR-0024 §4)
// ---------------------------------------------------------------------------------------

const verified = () => frozen(plain(run([{ tag: "Heat index", quote: "The heat index was computed", page: 2 }], PAGES).suggestions[0]));
const unverified = () => frozen(plain(run([{ tag: "Heat index", quote: "Invented sentence.", page: 2 }], PAGES).suggestions[0]));

test("Review: a verified pending suggestion can be accepted, then undone", () => {
  const s = verified();
  assert.equal(A.canAccept(s), true);
  const a = A.decide(s, "accept", NOW);
  assert.equal(a.ok, true);
  assert.equal(a.suggestion.decision, "accepted");
  assert.equal(a.suggestion.decidedAt, NOW);
  assert.equal(a.suggestion.quote, s.quote);
  assert.equal(s.decision, "pending", "input unchanged");
  assert.equal(A.canAccept(a.suggestion), false);
  const u = A.decide(a.suggestion, "undo", LATER);
  assert.deepEqual(plain(u.suggestion), plain(s));
});

test("Review (AC20): an unverified suggestion cannot be accepted, but can be rejected", () => {
  const s = unverified();
  assert.equal(A.canAccept(s), false);
  assert.deepEqual(plain(A.decide(s, "accept", NOW)), { ok: false, error: A.ERR_UNVERIFIED });
  const r = A.decide(s, "reject", NOW);
  assert.equal(r.ok, true);
  assert.equal(r.suggestion.decision, "rejected");
  assert.equal(r.suggestion.decidedAt, NOW);
  assert.equal(A.decide(r.suggestion, "undo", LATER).suggestion.decision, "pending");
});

test("Review: a decided suggestion must be undone before it is decided again; undo needs a decision", () => {
  const accepted = A.decide(verified(), "accept", NOW).suggestion;
  const rejected = A.decide(verified(), "reject", NOW).suggestion;
  assert.equal(A.decide(accepted, "reject", LATER).error, A.ERR_NOT_PENDING);
  assert.equal(A.decide(accepted, "accept", LATER).error, A.ERR_NOT_PENDING);
  assert.equal(A.decide(rejected, "accept", LATER).error, A.ERR_NOT_PENDING);
  assert.equal(A.decide(rejected, "reject", LATER).error, A.ERR_NOT_PENDING);
  assert.equal(A.decide(verified(), "undo", LATER).error, A.ERR_NOT_DECIDED);
});

test("Review: undo is refused for a suggestion linked to a highlight (annotationKey set)", () => {
  const linked = { ...A.decide(verified(), "accept", NOW).suggestion, annotationKey: "ABCD2345" };
  assert.equal(A.decide(linked, "undo", LATER).error, A.ERR_LINKED);
});

test("Review: bad action, time or suggestion is refused", () => {
  assert.equal(A.decide(verified(), "approve", NOW).error, A.ERR_BAD_ACTION);
  assert.equal(A.decide(verified(), "__proto__", NOW).error, A.ERR_BAD_ACTION);
  assert.equal(A.decide(verified(), "accept", undefined).error, A.ERR_BAD_TIME);
  assert.equal(A.decide(verified(), "accept", "").error, A.ERR_BAD_TIME);
  // Only an ISO time as toISOString() writes it, and a real date.
  for (const bad of ["2026-12-01", "yesterday", "2026-12-01T10:20:00+01:00", "2026-13-45T10:20:00.000Z", "2026-12-01 10:20:00Z", 1764584400000]) {
    assert.equal(A.decide(verified(), "reject", bad).error, A.ERR_BAD_TIME, String(bad));
    assert.equal(A.acceptAllVerified({ suggestions: [verified()] }, bad).error, A.ERR_BAD_TIME, String(bad));
  }
  assert.equal(A.decide(verified(), "reject", "2026-12-01T10:20:00Z").ok, true);
  assert.equal(A.decide(null, "accept", NOW).error, A.ERR_BAD_SUGGESTION);
  assert.equal(A.decide({ ...verified(), decision: "maybe" }, "accept", NOW).error, A.ERR_BAD_SUGGESTION);
  // "verified" must be exactly true.
  assert.equal(A.decide({ ...verified(), verified: "true" }, "accept", NOW).error, A.ERR_UNVERIFIED);
});

function paperFixture() {
  const v1 = verified();
  const v2 = { ...verified(), tag: "Temperature" };
  const u1 = unverified();
  const done = A.decide({ ...verified(), tag: "Hospitalization" }, "reject", NOW).suggestion;
  return frozen({ itemKey: "EFGH6789", attachmentKey: "PDFK2345", status: "done", suggestions: [v1, u1, v2, done] });
}

test("Review (Q10): pendingCounts gives the numbers for the bulk confirmations", () => {
  assert.deepEqual(plain(A.pendingCounts(paperFixture())), { pending: 3, verifiedPending: 2, bulkAcceptable: 2 });
  assert.deepEqual(plain(A.pendingCounts({ suggestions: [] })), { pending: 0, verifiedPending: 0, bulkAcceptable: 0 });
  assert.deepEqual(plain(A.pendingCounts(null)), { pending: 0, verifiedPending: 0, bulkAcceptable: 0 });
});

test("Review (Q10): Accept all verified in this paper accepts only pending verified suggestions", () => {
  const paper = paperFixture();
  const r = A.acceptAllVerified(paper, LATER);
  assert.equal(r.ok, true);
  assert.equal(r.changed, 2);
  assert.deepEqual(plain(r.paper.suggestions.map((s) => [s.tag, s.verified, s.decision, s.decidedAt])), [
    ["Heat index", true, "accepted", LATER],
    ["Heat index", false, "pending", null],
    ["Temperature", true, "accepted", LATER],
    ["Hospitalization", true, "rejected", NOW],
  ]);
  // Other paper fields are kept; the input is unchanged.
  assert.equal(r.paper.itemKey, "EFGH6789");
  assert.equal(r.paper.status, "done");
  assert.equal(paper.suggestions[0].decision, "pending");
  // Running it again changes nothing.
  assert.equal(A.acceptAllVerified(r.paper, LATER).changed, 0);
});

test("Review: Reject all remaining in this paper rejects every pending suggestion, verified or not", () => {
  const r = A.rejectAllRemaining(A.acceptAllVerified(paperFixture(), LATER).paper, "2026-12-01T11:00:00.000Z");
  assert.equal(r.changed, 1);
  assert.deepEqual(plain(r.paper.suggestions.map((s) => s.decision)), ["accepted", "rejected", "accepted", "rejected"]);
  assert.equal(r.paper.suggestions[1].decidedAt, "2026-12-01T11:00:00.000Z");
  assert.equal(r.paper.suggestions[3].decidedAt, NOW, "an earlier decision keeps its time");
});

test("Review: bulk actions refuse a bad paper or time", () => {
  assert.equal(A.acceptAllVerified(null, NOW).error, A.ERR_BAD_SUGGESTION);
  assert.equal(A.acceptAllVerified({ suggestions: "x" }, NOW).error, A.ERR_BAD_SUGGESTION);
  assert.equal(A.rejectAllRemaining(paperFixture(), "").error, A.ERR_BAD_TIME);
});

test("Review: a bulk action keeps an own __proto__ key as a key, not as the prototype", () => {
  const paper = JSON.parse("{\"__proto__\": {\"polluted\": 1}, \"suggestions\": []}");
  const r = A.acceptAllVerified(paper, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.paper.polluted, undefined);
  assert.equal(vm.runInContext("({}).polluted", sandbox), undefined);
});

// ---------------------------------------------------------------------------------------
// Purity
// ---------------------------------------------------------------------------------------

test("the global is frozen; its patterns are fresh on every read, so compile() elsewhere cannot change them", () => {
  assert.ok(Object.isFrozen(A));
  for (const k of ["LIMITS", "LIGATURES", "DECISIONS", "CHECK_STATES"]) assert.ok(Object.isFrozen(A[k]), k);
  for (const k of ["ISO_DATE_PATTERN", "STRIP_RE", "FORBIDDEN_CHARS_RE", "WORD_CHAR_RE", "NO_SPACE_SCRIPT_RE", "IN_WORD_RE"]) {
    const d = Object.getOwnPropertyDescriptor(A, k);
    assert.equal(typeof d.get, "function", k);
    assert.equal(d.configurable, false, `${k} can be redefined`);
    const re = A[k];
    re.compile("");
    assert.notEqual(A[k].source, "(?:)", `${k} changed by compile()`);
  }
  // Still in force after the compile() calls above.
  assert.equal(run([{ tag: "Heat index", quote: "\u202Eheat index", page: 1 }], ["heat index"]).counts.invalid, 1);
  assert.equal(run([{ tag: "Heat index", quote: "ate in the evening", page: 1 }], ["too late in the evening"]).suggestions[0].verified, false);
});

test("ai-suggestions-model.js is pure (no Zotero, DOM, file, network, Services, ChromeUtils or clock)", () => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.match(code, /var TabellifyAiSuggestions\b/, "model not found (check is vacuous)");
  assert.doesNotMatch(code, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils|fetch|XMLHttpRequest)\b/);
  assert.doesNotMatch(code, /Date\.now|new Date\(/);
  assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML/);
});

test("findPage: once the budget is used up, no further page is counted or charged (nearest-first loop)", () => {
  // Five pages of 1,000 characters; the quote is on none of them. Counting one page costs
  // 1,000 × SEARCH_COUNT_COST units. The budget covers the named page and its lower
  // neighbour only, so the search must stop before it counts the upper neighbour.
  const pages = Array.from({ length: 5 }, () => "x".repeat(1000));
  const perPage = 1000 * A.SEARCH_COUNT_COST;
  const budget = { left: perPage * 1.5 + 2000, exhausted: false };
  const counts = pages.map(() => null);
  assert.equal(A.findPage(pages, "zebra crossing", 2, budget, counts), null);
  assert.equal(budget.exhausted, true);
  assert.notEqual(counts[2], null, "the named page was counted");
  assert.notEqual(counts[1], null, "the lower neighbour was counted (and used the budget up)");
  assert.equal(counts[3], null, "the upper neighbour was not counted after the budget ran out");
  assert.equal(counts[0], null);
  assert.equal(counts[4], null);
  // An exhausted budget counts nothing at all.
  const none = pages.map(() => null);
  assert.equal(A.findPage(pages, "zebra crossing", null, { left: 0, exhausted: true }, none), null);
  assert.deepEqual(none, [null, null, null, null, null]);
});

test("check: a quote with a lone surrogate is refused as invalid; a correct surrogate pair is kept", () => {
  const text = ["The heat index \u{1F321} was computed from daily data."];
  for (const lone of ["\uD83C", "\uDF21", "\uDF21\uD83C"]) {
    const r = run([{ tag: "Heat index", quote: `The heat index ${lone} was computed`, page: 1 }], text);
    assert.equal(r.suggestions.length, 0, JSON.stringify(lone));
    assert.equal(r.counts.invalid, 1);
  }
  const ok = run([{ tag: "Heat index", quote: "The heat index \u{1F321} was computed", page: 1 }], text);
  assert.equal(ok.counts.invalid, 0);
  assert.equal(ok.suggestions[0].verified, true);
});

// ---------------------------------------------------------------------------------------
// The stored quote is the paper's own text (ADR-0024 Amendment 2)
// ---------------------------------------------------------------------------------------

test("normalizeQuote: one pass with a map gives the same result as the step-by-step rules", () => {
  // The rules of ADR-0024 §3.3 written as the chain of whole-text replacements they describe.
  const lig = plain(A.LIGATURES);
  const reference = (t) => t.normalize("NFKC").replace(/[ﬀ-ﬄ]/g, (c) => lig[c]).replace(/\p{Cf}/gu, "")
    .replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, "-").replace(/(\p{L})-\s*(?=\p{L})/gu, "$1").replace(/\s+/g, " ").trim();
  const pieces = ["a", "Z", "1", "-", " ", "\n", "­", "​", "ﬁ", "‐", "−", "“", "’",
    "é", "́", "̣", "ᄀ", "ᅡ", "ᆨ", "가", " ", "⁵", "½", "ﷺ",
    "\u{1D400}", "\u{1F600}", "େ", "ା", "Å", "Ａ", "‏", "क", "ि"];
  let seed = 11;
  const next = () => (seed = (seed * 16807) % 2147483647);
  for (let k = 0; k < 5000; k++) {
    let t = "";
    for (let i = next() % 12; i >= 0; i--) t += pieces[next() % pieces.length];
    assert.equal(A.normalizeQuote(t), reference(t), JSON.stringify(t));
  }
  for (const t of PAGES) assert.equal(A.normalizeQuote(t), reference(t));
});

test("normalizeMapped: every normalised unit maps back to the input it came from", () => {
  const input = "Signiﬁcant  hospital-\nization, “heat” n = 10⁵.";
  const m = A.normalizeMapped(input);
  assert.equal(m.text, "Significant hospitalization, \"heat\" n = 105.");
  const at = (s) => m.text.indexOf(s);
  const back = (s) => input.slice(m.starts[at(s)], m.ends[at(s) + s.length - 1]);
  assert.equal(back("Significant"), "Signiﬁcant");
  assert.equal(back("hospitalization"), "hospital-\nization");
  assert.equal(back("\"heat\""), "“heat”");
  assert.equal(back("105"), "10⁵");
  assert.equal(back("Significant hospitalization"), "Signiﬁcant  hospital-\nization");
});

test("check (Amendment 2): a found quote is stored as the paper's text, not the model's", () => {
  const ask = (quote, text) => run([{ tag: "Heat index", quote, page: 1 }], text).suggestions[0];
  // NFKC makes a superscript a digit: "10⁵" verifies against "105", and "105" is stored.
  const sup = ask("n = 10⁵ participants were enrolled", ["In all, n = 105 participants were enrolled."]);
  assert.equal(sup.verified, true);
  assert.equal(sup.quote, "n = 105 participants were enrolled");
  // And the other way round: the paper's superscript is kept.
  assert.equal(ask("n = 105 participants", ["n = 10⁵ participants"]).quote, "n = 10⁵ participants");
  // Ligature, curly quotes, a soft hyphen (invisible: removed, as from any stored quote).
  assert.equal(ask("a significant effect", ["We saw a signiﬁcant effect."]).quote, "a signiﬁcant effect");
  assert.equal(ask("the \"heat wave\" days", ["On the “heat wave” days."]).quote, "the “heat wave” days");
  assert.equal(ask("relative humidity at", ["relative humid­ity at the station"]).quote, "relative humidity at");
  assert.equal(ask("the 1990-2000 period", ["the 1990–2000 period"]).quote, "the 1990–2000 period");
  // A line-break hyphen: the hyphen stays, the line break (any run of white space) is one space.
  const lb = run([{ tag: "Hospitalization", quote: "Hospital admissions rose", page: 2 }], PAGES).suggestions[0];
  assert.equal(lb.verified, true);
  assert.equal(lb.quote, "Hospital admis- sions rose");
  // Whole-text mode stores the paper's text too.
  const whole = run([{ tag: "Heat index", quote: "n = 10⁵ participants", page: 1 }], "x\nn = 105 participants\ny").suggestions[0];
  assert.equal(whole.checkState, "found-page-unchecked");
  assert.equal(whole.quote, "n = 105 participants");
  // Not found, too short, not checked: the model's quote is kept.
  assert.equal(ask("n = 10⁵ patients", ["n = 105 participants"]).quote, "n = 10⁵ patients");
  assert.equal(ask("x²", ["x2"]).quote, "x²");
});

test("check (Amendment 2): a match with no exact place in the paper's text is not found", () => {
  const ask = (quote, text) => run([{ tag: "Heat index", quote, page: 1 }], text);
  // "⅓" becomes "1⁄3": a quote starting at its "3" starts inside one paper character.
  const third = ask("3 of the patients", ["About ⅓ of the patients."]);
  assert.equal(third.suggestions[0].checkState, "not-found");
  assert.equal(third.counts.unverified, 1);
  // A bidi embedding in the paper is ignored when comparing, but cannot be stored.
  const bidi = ask("The heat index was computed", ["The heat ‪index‬ was computed."]);
  assert.equal(bidi.suggestions[0].checkState, "not-found");
  assert.equal(bidi.suggestions[0].quote, "The heat index was computed");
});

test("check (Amendment 2): the 1,000-character limit applies to the stored paper text", () => {
  // Precomposed "é" in the quote (600 units), "e" + combining acute in the paper (1,200).
  const quote = "é".repeat(600);
  const r = run([{ tag: "Heat index", quote, page: 1 }], [`x ${"é".repeat(600)} y`]);
  assert.equal(r.counts.quoteTooLong, 1);
  assert.equal(r.suggestions.length, 0);
  // The same paper text, composed: stored.
  const ok = run([{ tag: "Heat index", quote, page: 1 }], [`x ${quote} y`]);
  assert.equal(ok.suggestions[0].verified, true);
  assert.equal(ok.suggestions[0].quote, quote);
});

test("check (Amendment 2): a hyphen in the paper, also one removed at a line end, is a word boundary", () => {
  const ask = (quote, text) => run([{ tag: "Heat index", quote, page: 1 }], text).suggestions[0];
  const compound = ask("related mortality rose", ["Heat-related mortality rose sharply."]);
  assert.equal(compound.verified, true);
  assert.equal(compound.quote, "related mortality rose");
  // The same over a line break, and the first half of the compound.
  const lb = run([{ tag: "Heat index", quote: "related hospitalization was common", page: 3 }], PAGES).suggestions[0];
  assert.equal(lb.verified, true);
  assert.equal(lb.quote, "related hospitalization was common");
  const first = ask("mortality was high in the Heat", ["mortality was high in the Heat-\nrelated cases"]);
  assert.equal(first.verified, true);
  assert.equal(first.quote, "mortality was high in the Heat");
  // A dash variant folded to "-" counts as well.
  assert.equal(ask("related mortality", ["Heat‐related mortality"]).quote, "related mortality");
  // No hyphen, no boundary: "heat" is still not found inside "wheat".
  assert.equal(ask("heat harvest", ["The wheat harvest failed."]).verified, false);
  assert.equal(ask("elated mortality", ["Heat-related mortality"]).verified, false);
});

test("Review (Amendment 2): the bulk rule counts letters, digits and words, and skips links, DOIs and numbers", () => {
  const verified = (quote) => ({ tag: "Heat index", quote, pageIndex: 0, checkState: "found", verified: true,
    decision: "pending", decidedAt: null, annotationKey: null });
  for (const quote of [
    "https://doi.org/10.1016/j.",
    "et al., 2020; Smith",
    ". . . . . . . 123",
    "312 456 789 1011",
    "see doi.org for the data set",
    "data at 10.1016/j.envres.2020 and more text",
    "available from ftp://example.org/data files",
    "Table 3 1990 2000 2010 2020 ab", // digits more than half
    "Heatwaves", // one word only
  ]) {
    assert.equal(A.canBulkAccept(verified(quote)), false, quote);
    assert.equal(A.canAccept(verified(quote)), true, `${quote}: still accepted one by one`);
  }
  for (const quote of [
    "The heat index was computed from daily data.",
    "n = 1200 patients were enrolled",
    "rose by 4.2 % on hot days",
    "Mortality rose 12% in 2003",
  ]) {
    assert.equal(A.canBulkAccept(verified(quote)), true, quote);
  }
  // pendingCounts().bulkAcceptable follows the same rule.
  const paper = { suggestions: ["et al., 2020; Smith", "312 456 789 1011", "The heat index was computed"].map(verified) };
  assert.deepEqual(plain(A.pendingCounts(paper)), { pending: 3, verifiedPending: 3, bulkAcceptable: 1 });
  const bulk = A.acceptAllVerified(paper, NOW);
  assert.equal(bulk.changed, 1);
  assert.deepEqual(plain(bulk.paper.suggestions.map((s) => s.decision)), ["pending", "pending", "accepted"]);
});
