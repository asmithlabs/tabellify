// Feature 010 (010a + 010b): integration-style unit tests that chain the AI modules the way
// the run controller (workspace.js, not built yet) will:
//
//   ai-provider-model.js  buildPaperRequest / buildTestKeyRequest
//     -> ai-client.js     send() with a FAKE fetch (nothing goes over the network)
//     -> ai-provider-model.js classify() / nextStep() / earlyStop()
//     -> ai-suggestions-model.js check() / decide() / acceptAllVerified()
//     -> ai-runs-model.js addRun / savePaper / setDecision / finishRun
//     -> ai-runs-store.js saveData / load (fake fs)
//     -> csv-model.js     "AI" cells
//
// The modules were written in parallel, so these tests look for CONTRACT mismatches between
// them: page numbering (the model's 1-based "page" vs the stored 0-based pageIndex), field
// names, error / reason codes, limits and constants that two files both define.
//
// The controller does not exist yet, so the one piece of glue it must have is written here
// as `toOutcome()`: it turns the client's result ({ ok, status, headers, bodyText } or
// { ok: false, error }) into the provider model's Outcome ({ kind, status, retryAfter,
// bodyText, nowMs }). Keep it in step with the controller when T11 lands.
//
// A test marked `todo` here would be a CORRECT expectation that the current src/ does not
// meet (a contract mismatch), reported rather than fixed. There are none at the moment.
//
// All modules are classic browser scripts; they are loaded into ONE empty node:vm sandbox in
// the order workspace.xhtml will load them, so their globals can see each other.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
for (const name of [
  "ai-provider-model.js",
  "ai-client.js",
  "ai-suggestions-model.js",
  "ai-runs-model.js",
  "ai-runs-store.js",
  "csv-model.js",
]) {
  const file = join(contentDir, name);
  vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
}
const P = sandbox.TabellifyAiProvider;
const Client = sandbox.TabellifyAiClient;
const S = sandbox.TabellifyAiSuggestions;
const Runs = sandbox.TabellifyAiRuns;
const Store = sandbox.TabellifyAiRunsStore;
const Csv = sandbox.TabellifyCsv;

// Objects made inside the sandbox have other prototypes; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));

const KEY = "sk-test-PIPELINE-0123456789abcdef";
const MODEL = "test-model-1"; // made up; no real model ID is needed for the shapes
const NOW = "2026-12-01T10:02:00.000Z";
const LATER = "2026-12-01T10:20:00.000Z";
const NOW_MS = Date.parse(NOW);
const DIR = "/data/tabellify";

// ---------------------------------------------------------------------------------------------
// Fixtures: one paper with three pages, a three-column codebook, one hint
// ---------------------------------------------------------------------------------------------

const TAGS = ["Heat index", "Temperature", "Hospitalization"];
const HINT = "Any heat metric that combines temperature and humidity.";
const PAPER = {
  itemKey: "EFGH6789",
  attachmentKey: "PDFK2345",
  itemID: 101, // the Zotero item ID the table rows (and CSV aiCells) use
  title: "Heat and health in five cities",
  pages: [
    "Introduction. We studied heat waves in ﬁve cities.",
    "Methods. Heat index was computed from daily maxi-\nmum temperature and relative humidity.",
    "Results. Hospitalization rates rose by 12% during “extreme” heat.",
  ],
};

/** The model's answer: one good, one on the wrong page, one unknown tag, one invented quote. */
const ANSWER = {
  suggestions: [
    { tag: "Heat index", quote: "Heat index was computed from daily maximum temperature and relative humidity.", page: 2 },
    { tag: "Hospitalization", quote: 'Hospitalization rates rose by 12% during "extreme" heat.', page: 1 },
    { tag: "Mortality", quote: "We studied heat waves", page: 1 },
    { tag: "Temperature", quote: "Temperature was measured hourly.", page: 3 },
  ],
};

function anthropicBody(answer = ANSWER, extra = {}) {
  return JSON.stringify({
    id: "msg_1",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: JSON.stringify(answer) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1200, output_tokens: 80 },
    ...extra,
  });
}

function openaiBody(answer = ANSWER) {
  return JSON.stringify({
    id: "resp_1",
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(answer) }] }],
    usage: { input_tokens: 1300, output_tokens: 90 },
  });
}

// ---------------------------------------------------------------------------------------------
// Fake platform for ai-client.js
// ---------------------------------------------------------------------------------------------

/** Fake timers: nothing runs until the test calls fireAll(). */
function fakeTimers() {
  let next = 1;
  const active = new Map();
  return {
    active,
    setTimeout(fn, ms) {
      const id = next++;
      active.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      active.delete(id);
    },
    fireAll() {
      for (const [id, t] of [...active]) {
        active.delete(id);
        t.fn();
      }
    },
  };
}

function fakeWindow() {
  const listeners = new Map();
  return {
    count: (type) => listeners.get(type)?.size ?? 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn({ type });
    },
  };
}

/**
 * A fake fetch. `reply(url, init)` returns { status, headers, body } (body a string), or
 * "hang" to wait until the request is aborted (then it rejects, as fetch does).
 */
function fakeFetch(reply) {
  const calls = [];
  async function fetch(url, init) {
    calls.push({ url, init });
    const r = await reply(url, init);
    if (r === "hang") {
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }
    const bytes = new TextEncoder().encode(r.body ?? "");
    const headers = Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    let done = false;
    return {
      status: r.status,
      headers: { get: (n) => headers[n.toLowerCase()] ?? null },
      body: {
        getReader: () => ({
          read: () => {
            if (done) return Promise.resolve({ done: true, value: undefined });
            done = true;
            return Promise.resolve({ done: false, value: bytes });
          },
        }),
      },
    };
  }
  return { fetch, calls };
}

function makeClient(reply, extra = {}) {
  const timers = fakeTimers();
  const win = fakeWindow();
  const f = fakeFetch(reply);
  const logs = [];
  const client = Client.create({
    fetch: f.fetch,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    TextDecoder,
    unloadTarget: win,
    log: (line) => logs.push(line),
    ...extra,
  });
  return { client, timers, win, calls: f.calls, logs };
}

/**
 * The controller's glue: client result -> provider Outcome. It is the provider model's own
 * pure function (TabellifyAiProvider.outcomeFromClient), so these tests exercise the real one.
 */
function toOutcome(result, nowMs = NOW_MS) {
  return P.outcomeFromClient(result, nowMs);
}

/** The text items of a sent request body (Anthropic or OpenAI), in order. */
function sentItems(provider, body) {
  const b = JSON.parse(body);
  return provider === "anthropic" ? b.messages[0].content.map((c) => c.text) : b.input[0].content.map((c) => c.text);
}

/** The page texts exactly as they were sent: the items labelled "[Page N]", indexed N - 1. */
function sentPages(provider, body) {
  const pages = [];
  for (const item of sentItems(provider, body)) {
    const m = /^\[Page (\d+)\]\n([\s\S]*)$/.exec(item);
    if (m) pages[Number(m[1]) - 1] = m[2];
  }
  return pages;
}

/** Tag inputs for the provider model, with the hints from ai-runs.json. */
function tagInputs(data) {
  const hints = Runs.hintsFor(data, TAGS);
  return TAGS.map((name) => (Object.hasOwn(hints, name) ? { name, hint: hints[name] } : { name }));
}

/** ai-runs.json data with the hint set and one run started. */
function startedRun(provider = "anthropic") {
  const h = Runs.setHint(Runs.emptyData(), "Heat index", HINT);
  assert.equal(h.ok, true);
  const r = Runs.addRun(h.data, { provider, model: MODEL, collectionKey: "1/ABCD2345", codebookId: "c1", tags: TAGS }, NOW);
  assert.equal(r.ok, true, `addRun: ${r.error}`);
  return { data: r.data, runId: r.id };
}

/** A fake fs for ai-runs-store.js (files kept in a Map). */
function fakeFs() {
  const files = new Map();
  return {
    files,
    async stat(path) {
      if (!files.has(path)) throw Object.assign(new Error("missing"), { name: "NotFoundError" });
      return { size: Buffer.byteLength(files.get(path)) };
    },
    async readJSON(path) {
      if (!files.has(path)) throw Object.assign(new Error("missing"), { name: "NotFoundError" });
      return JSON.parse(files.get(path));
    },
    async writeJSON(path, value, options) {
      if (options?.backupFile && files.has(path)) files.set(options.backupFile, files.get(path));
      files.set(path, JSON.stringify(value));
    },
    async makeDirectory() {},
    join: (...parts) => parts.join("/"),
  };
}

/**
 * One paper through the whole chain, as the controller will do it. Returns every
 * intermediate value so each test can look at the step it cares about.
 */
async function runOnePaper(provider, replyBody, { data, runId } = startedRun(provider)) {
  const tags = tagInputs(data);
  const request = P.buildPaperRequest(provider, { model: MODEL, paper: { title: PAPER.title, pages: PAPER.pages }, tags });
  const { client, calls } = makeClient(() => ({ status: 200, headers: { "request-id": "req_1" }, body: replyBody }));
  const result = await client.send(request, { provider, apiKey: KEY });
  const classification = P.classify(provider, toOutcome(result));
  const step = P.nextStep(classification, 0);
  const checked = S.check({ suggestions: classification.suggestions ?? [] }, { tags: TAGS, text: sentPages(provider, calls[0].init.body) });
  const saved = Runs.savePaper(data, runId, {
    itemKey: PAPER.itemKey,
    attachmentKey: PAPER.attachmentKey,
    status: "done",
    suggestions: checked.ok ? checked.suggestions : [],
    usage: classification.usage,
  });
  return { request, calls, result, classification, step, checked, saved, runId };
}

// ---------------------------------------------------------------------------------------------
// Constants that two modules both define must agree
// ---------------------------------------------------------------------------------------------

test("every AI global and its nested constants are frozen", () => {
  const isDeepFrozen = (v, path) => {
    // Pattern getters return a new RegExp on each read (checked below), not a constant.
    if (v === null || typeof v !== "object" || Object.prototype.toString.call(v) === "[object RegExp]") return;
    assert.ok(Object.isFrozen(v), `${path} is not frozen`);
    for (const [k, child] of Object.entries(v)) isDeepFrozen(child, `${path}.${k}`);
  };
  const globals = { TabellifyAiProvider: P, TabellifyAiClient: Client, TabellifyAiSuggestions: S,
    TabellifyAiRuns: Runs, TabellifyAiRunsStore: Store };
  for (const [name, g] of Object.entries(globals)) isDeepFrozen(g, name);
  assert.throws(() => { S.LIMITS.quoteMinWordChars = 1; }, { name: "TypeError" });
  assert.throws(() => { Client.MAX_RESPONSE_BYTES = 1e12; }, { name: "TypeError" });
  assert.throws(() => { Client.isAllowedUrl = () => true; }, { name: "TypeError" });
  // Methods still work on the frozen objects (they only read `this`).
  assert.equal(S.normalizeQuote("a  b"), "a b");
  // Every pattern constant is a getter that returns a NEW RegExp on each read, so
  // RegExp.prototype.compile() on what a caller gets cannot change what the module uses.
  // (Freezing a RegExp would not be enough: compile() replaces the pattern before it fails
  // on the frozen lastIndex.)
  const patternNames = (obj) => Object.entries(Object.getOwnPropertyDescriptors(obj))
    .filter(([, d]) => typeof d.get === "function").map(([k]) => k);
  const holders = { P, S, Runs };
  const patterns = Object.entries(holders).flatMap(([h, obj]) => patternNames(obj).map((k) => [h, k]));
  assert.ok(patterns.length >= 13, `${patterns.length} patterns (check is vacuous?)`);
  for (const [h, k] of patterns) {
    const obj = holders[h];
    const first = obj[k];
    assert.equal(Object.prototype.toString.call(first), "[object RegExp]", `${h}.${k}`);
    assert.notEqual(obj[k], first, `${h}.${k} is a shared object`);
    const source = first.source;
    first.compile("changed");
    assert.equal(obj[k].source, source, `${h}.${k} changed by compile()`);
    assert.throws(() => { obj[k] = /x/; }, { name: "TypeError" }, `${h}.${k} replaced`);
  }
  // The modules still use their own, unchanged patterns.
  assert.equal(P.isValidModelId("claude-sonnet-5-5"), true);
  assert.equal(P.isValidModelId("bad id"), false);
  assert.equal(Runs.isDate(NOW), true);
  assert.equal(S.wordCharCount("n = 120"), 4);
  assert.equal(S.isIsoTime(NOW), true);
  assert.equal(S.check(JSON.stringify({ suggestions: [{ tag: "Heat index", quote: "Heat\u200F index", page: 1 }] }),
    { tags: TAGS, text: ["Heat index"] }).suggestions[0].quote, "Heat index");
});

test("contract: providers are the same in the provider model, the client and the runs model", () => {
  assert.deepEqual(plain(P.PROVIDERS), plain(Runs.PROVIDERS));
  assert.deepEqual(Object.keys(Client.BASE_URLS).sort(), [...P.PROVIDERS].sort());
});

test("contract: every provider endpoint passes the client's URL check, and only for its own provider", () => {
  for (const p of P.PROVIDERS) {
    assert.equal(Client.isAllowedUrl(p, P.ENDPOINTS[p]), true, p);
    for (const other of P.PROVIDERS.filter((o) => o !== p)) {
      assert.equal(Client.isAllowedUrl(other, P.ENDPOINTS[p]), false, `${p} endpoint must not pass for ${other}`);
    }
  }
});

test("contract: no descriptor the provider model builds carries a key header (the client adds it)", () => {
  for (const p of P.PROVIDERS) {
    const [name] = Object.keys(Client.authHeader(p, KEY));
    assert.ok(Client.AUTH_HEADERS.includes(name), `${p}: the client must refuse a descriptor that sets ${name}`);
    const descriptors = [P.buildTestKeyRequest(p, MODEL),
      P.buildPaperRequest(p, { model: MODEL, paper: { title: PAPER.title, pages: PAPER.pages }, tags: [{ name: "Heat index" }] })];
    for (const d of descriptors) {
      for (const h of Object.keys(d.headers)) assert.ok(!Client.AUTH_HEADERS.includes(h.toLowerCase()), `${p}: ${h}`);
    }
  }
});
test("contract: every descriptor the provider model builds passes the client's request check unchanged", () => {
  const descriptors = [];
  for (const p of P.PROVIDERS) {
    descriptors.push(P.buildTestKeyRequest(p, MODEL));
    descriptors.push(P.buildPaperRequest(p, { model: MODEL, paper: { title: PAPER.title, pages: PAPER.pages }, tags: [{ name: "Heat index", hint: HINT }] }));
  }
  for (const d of descriptors) {
    const clean = Client.cleanRequest(d);
    assert.ok(clean, `refused: ${d.url}`);
    assert.equal(clean.method, d.method);
    assert.equal(clean.body, d.body);
    assert.deepEqual({ ...clean.headers }, plain(d.headers), "header names are already lower-case");
  }
});

test("contract: model ID rule is the same in the provider model and the runs model (ADR-0026 §1)", () => {
  assert.equal(P.MODEL_ID_RE.source, Runs.MODEL_PATTERN.source);
  assert.equal(P.MODEL_ID_RE.flags, Runs.MODEL_PATTERN.flags);
});

test("contract: every curated model (both providers) can be stored, sent and priced (ADR-0026 §1, §3)", () => {
  for (const p of P.PROVIDERS) {
    const ids = [...P.curatedModels(p)];
    assert.ok(ids.length > 0, `${p} has a curated list`);
    assert.ok(ids.includes(P.defaultModel(p)), `${p} default is in its list`);
    for (const model of ids) {
      // The runs model stores the model ID with each run.
      const h = Runs.setHint(Runs.emptyData(), "Heat index", HINT);
      const r = Runs.addRun(h.data, { provider: p, model, collectionKey: "1/ABCD2345", codebookId: "c1", tags: TAGS }, NOW);
      assert.equal(r.ok, true, `${p} ${model}: addRun ${r.error}`);
      const tags = tagInputs(r.data);
      // The client accepts both requests unchanged.
      for (const d of [
        P.buildTestKeyRequest(p, model),
        P.buildPaperRequest(p, { model, paper: { title: PAPER.title, pages: PAPER.pages }, tags }),
      ]) {
        assert.ok(Client.cleanRequest(d), `${p} ${model}: refused`);
        assert.equal(JSON.parse(d.body).model, model);
      }
      // The run dialog gets a money figure with a date and a source link.
      const est = P.estimate({ provider: p, model, papers: [{ title: PAPER.title, chars: 20000, pages: 3 }], tags });
      assert.ok(est.cost && est.cost.high > est.cost.low && est.cost.low > 0, `${p} ${model}: priced`);
      assert.match(est.cost.asOf, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(est.cost.sourceUrl, /^https:\/\//);
    }
  }
});

test("contract: suggestion limits and decisions agree between the suggestions and runs models (ADR-0024 §2)", () => {
  assert.equal(S.LIMITS.quoteChars, Runs.LIMITS.quote);
  assert.equal(S.LIMITS.suggestionsPerPaper, Runs.LIMITS.suggestions);
  assert.deepEqual(plain(S.DECISIONS), plain(Runs.DECISIONS));
  // The hard maximum of papers per run (ADR-0026 §2) fits the file limit (ADR-0024 §2).
  assert.ok(P.HARD_MAX_LIMITS.papersPerRun <= Runs.LIMITS.papers);
});

test("contract: the model's page numbers start at 1 in the prompt labels and in check()", () => {
  const items = sentItems("anthropic", P.buildPaperRequest("anthropic", { model: MODEL, paper: { pages: ["a", "b"] }, tags: [{ name: "x" }] }).body);
  assert.ok(items.some((t) => t.startsWith("[Page 1]\na")), "first page is labelled [Page 1]");
  assert.ok(items.some((t) => t.startsWith("[Page 2]\nb")));
  assert.equal(S.MODEL_FIRST_PAGE, 1);
  assert.match(P.SYSTEM_PROMPT, /page number from the label/);
});

test("contract: every skip reason planRun gives is one the runs model stores", () => {
  const plan = P.planRun({
    provider: "anthropic",
    model: MODEL,
    noPdfCount: 0,
    tags: [{ name: "x" }],
    papers: [
      { chars: 0, pages: 3 }, // no-text
      { chars: 100, pages: 0 }, // no-text
      { chars: 100, pages: 500 }, // too-many-pages
      { chars: 10_000_000, pages: 5 }, // too-large
      { chars: 100, pages: 2 }, // sent
    ],
  });
  const reasons = new Set(plan.skipped.map((s) => s.reason));
  assert.deepEqual([...reasons].sort(), ["no-text", "too-large", "too-many-pages"]);
  for (const r of reasons) assert.ok(Runs.SKIP_REASONS.includes(r), r);
  assert.ok(Runs.SKIP_REASONS.includes("no-pdf"), "the controller's own skip reason");
  // And a skipped paper can be saved with that reason.
  let { data, runId } = startedRun();
  plan.skipped.forEach((s, i) => {
    const r = Runs.savePaper(data, runId, { itemKey: `SKIP${i}`, attachmentKey: null, status: "skipped", reason: s.reason });
    assert.equal(r.ok, true, `${s.reason}: ${r.error}`);
    data = r.data;
  });
});

test("contract: the provider model and the suggestions model count UTF-8 bytes the same way", () => {
  // ASCII, Latin-1, Greek, Hebrew, Arabic, Devanagari, CJK, emoji (surrogate pairs), a ZWJ
  // sequence, and lone surrogates (counted as U+FFFD, 3 bytes, as TextEncoder writes it).
  const sample = "Heat é ß Ωμέγα שלום مرحبا हिन्दी 高温指数 東京 🌡️ 👩\u200D🔬 \uD800 x \uDC00 end\uD83D";
  assert.equal(P.utf8Bytes(sample), S.utf8Length(sample));
  assert.equal(P.utf8Bytes(sample), new TextEncoder().encode(sample).length);
  for (let cut = 0; cut <= sample.length; cut++) {
    const part = sample.slice(0, cut);
    assert.equal(P.utf8Bytes(part), S.utf8Length(part), `first ${cut} units`);
  }
  // The same early stop: both stop a little after the cap.
  const big = sample.repeat(20000);
  assert.equal(P.utf8Bytes(big, 1000000), S.utf8Length(big, 1000000));
  assert.ok(P.utf8Bytes(big, 1000000) > 1000000);
});

test("contract: the provider model's per-run paper cap equals ai-runs.json's paper limit", () => {
  assert.equal(P.RUN_FILE_PAPERS_MAX, Runs.LIMITS.papers);
});

test("contract: every client failure code maps to an Outcome the provider model knows (no silent fallback)", () => {
  // Codes the client can report after a request was really attempted.
  const attempted = { aborted: "cancelled", timeout: "timeout", network: "network", "too-large": "too-large" };
  for (const [error, code] of Object.entries(attempted)) {
    assert.ok(Object.values(Client.ERRORS).includes(error), error);
    assert.equal(P.classify("anthropic", toOutcome({ ok: false, error })).code, code, error);
  }
});

test("contract: a request the client refuses before sending (bad-url / invalid-request) stops the run without a retry", () => {
  for (const error of [Client.ERRORS.BAD_URL, Client.ERRORS.INVALID_REQUEST]) {
    const outcome = toOutcome({ ok: false, error });
    assert.deepEqual(plain(outcome), { kind: "not-sent", clientError: error }, error);
    for (let retries = 0; retries <= P.RETRY.maxRetries; retries++) {
      const step = P.nextStep(P.classify("anthropic", outcome), retries);
      assert.equal(step.action, "stop-run", `${error}: ${JSON.stringify(step)}`);
      assert.equal(step.reason, "bad-request");
      assert.equal(step.detail, `not-sent:${error}`);
    }
    // The stopped paper is storable with that reason.
    const { data, runId } = startedRun();
    const step = P.nextStep(P.classify("anthropic", outcome), 0);
    const saved = Runs.savePaper(data, runId, { itemKey: "K1", attachmentKey: null, status: "error", reason: step.reason });
    assert.equal(saved.ok, true, saved.error);
  }
});

test("contract: every client error code has an Outcome mapping (none falls back to network by accident)", () => {
  for (const error of Object.values(Client.ERRORS)) {
    const kind = P.outcomeFromClient({ ok: false, error }).kind;
    if (error === "network") assert.equal(kind, "network");
    else assert.notEqual(kind, "network", error);
  }
});

test(
  "contract: every paper reason nextStep() can return is a reason ai-runs.json accepts (ADR-0024 §1)",
  () => {
    const codes = ["rate-limit", "spend-limit", "auth", "overloaded", "server", "bad-request", "not-sent", "timeout", "network",
      "cancelled", "too-large", "cut-off", "refused", "bad-output"];
    const bad = [];
    for (const code of codes) {
      for (const retryAfterSeconds of [null, 5, 600]) {
        for (let retries = 0; retries <= P.RETRY.maxRetries; retries++) {
          const step = P.nextStep({ code, retryAfterSeconds }, retries);
          if ((step.action === "next-paper" || step.action === "stop-run") && !Runs.ERROR_REASONS.includes(step.reason)) {
            bad.push(`${code} -> ${step.reason}`);
          }
        }
      }
    }
    assert.deepEqual([...new Set(bad)], []);
  },
);

// ---------------------------------------------------------------------------------------------
// Test key (010a): provider model -> client -> classifyTestKey
// ---------------------------------------------------------------------------------------------

for (const provider of ["anthropic", "openai"]) {
  test(`AC9 chain (${provider}): Test key goes out with exactly the ADR-0021 §6 headers, 200 = Key works, 401 = auth`, async () => {
    const ok = makeClient(() => ({ status: 200, body: "{}" }));
    const req = P.buildTestKeyRequest(provider, MODEL);
    const res = await ok.client.send(req, { provider, apiKey: KEY });
    assert.equal(P.classifyTestKey(provider, toOutcome(res)).code, "ok");
    const { url, init } = ok.calls[0];
    assert.equal(url, P.ENDPOINTS[provider]);
    assert.equal(init.redirect, "error");
    const expected =
      provider === "anthropic"
        ? { "content-type": "application/json", "anthropic-version": "2026-10-21", "x-api-key": KEY }
        : { "content-type": "application/json", authorization: `Bearer ${KEY}` };
    assert.deepEqual({ ...init.headers }, expected);
    // The body on the wire is the descriptor's body: no key, no library data.
    assert.equal(init.body, req.body);
    assert.doesNotMatch(init.body, new RegExp(KEY));
    for (const s of [PAPER.title, PAPER.itemKey, ...TAGS]) assert.ok(!init.body.includes(s), s);
    const body = JSON.parse(init.body);
    for (const k of ["temperature", "top_p", "top_k"]) assert.ok(!(k in body), k);
    if (provider === "openai") assert.equal(body.store, false);

    const bad = makeClient(() => ({ status: 401, body: JSON.stringify({ error: { type: "authentication_error" } }) }));
    const res401 = await bad.client.send(P.buildTestKeyRequest(provider, MODEL), { provider, apiKey: KEY });
    assert.equal(P.classifyTestKey(provider, toOutcome(res401)).code, "auth");
    // The key never reaches a log line.
    for (const line of [...ok.logs, ...bad.logs]) assert.ok(!line.includes(KEY));
  });
}

// ---------------------------------------------------------------------------------------------
// One paper, happy path (010b): request -> client -> classify -> check -> savePaper -> review
// ---------------------------------------------------------------------------------------------

for (const [provider, body] of [["anthropic", anthropicBody()], ["openai", openaiBody()]]) {
  test(`chain (${provider}): one paper from request to stored, checked suggestions`, async () => {
    const run = await runOnePaper(provider, body);
    // What went out: the endpoint, the paper's pages labelled 1..n, the hint; never the key in the body.
    const sent = run.calls[0].init.body;
    assert.equal(run.calls[0].url, P.ENDPOINTS[provider]);
    assert.deepEqual(sentPages(provider, sent), PAPER.pages);
    assert.ok(sent.includes(HINT), "the hint from ai-runs.json is sent with its column");
    for (const s of [KEY, PAPER.itemKey, PAPER.attachmentKey, String(PAPER.itemID)]) assert.ok(!sent.includes(s), s);

    // The client's answer classifies as ok, and the controller accepts it.
    assert.equal(run.result.ok, true);
    assert.equal(run.classification.code, "ok");
    assert.deepEqual(plain(run.step), { action: "accept", delayMs: 1000 });

    // check(): unknown tag dropped, wrong page corrected, invented quote unverified.
    assert.equal(run.checked.ok, true);
    assert.deepEqual(plain(run.checked.counts), {
      received: 4, kept: 3, unknownTag: 1, invalid: 0, quoteTooLong: 0, duplicate: 0, unverified: 1, tooShort: 0, notChecked: 0, pageCorrected: 1,
    });
    const byTag = Object.fromEntries(run.checked.suggestions.map((s) => [s.tag, s]));
    assert.equal(byTag["Heat index"].pageIndex, 1, "model page 2 -> pageIndex 1 (0-based)");
    assert.equal(byTag["Heat index"].verified, true);
    assert.equal(byTag.Hospitalization.pageIndex, 2, "found on page 3 -> corrected to pageIndex 2");
    assert.equal(byTag.Hospitalization.verified, true);
    assert.equal(byTag.Temperature.verified, false);
    assert.equal(byTag.Temperature.pageIndex, 2, "unverified keeps the model's valid page 3 -> pageIndex 2");

    // savePaper accepts check()'s output as is, and the usage from the response adds up.
    assert.equal(run.saved.ok, true, `savePaper refused: ${run.saved.error}`);
    assert.equal(run.saved.ids.length, 3);
    const stored = Runs.findRun(run.saved.data, run.runId);
    assert.deepEqual(plain(stored.usage), plain(run.classification.usage));
    assert.ok(stored.usage.inputTokens > 0);
    const paper = stored.papers[0];
    assert.equal(paper.itemKey, PAPER.itemKey);
    assert.equal(paper.status, "done");
    assert.deepEqual(
      plain(paper.suggestions.map(({ tag, quote, pageIndex, checkState, verified, decision, decidedAt, annotationKey }) => ({ tag, quote, pageIndex, checkState, verified, decision, decidedAt, annotationKey }))),
      plain(run.checked.suggestions.map(({ tag, quote, pageIndex, checkState, verified, decision, decidedAt, annotationKey }) => ({ tag, quote, pageIndex, checkState, verified, decision, decidedAt, annotationKey }))),
    );
    // Nothing beyond ADR-0024 §1 is stored: no page text, title, prompt or key.
    const json = JSON.stringify(run.saved.data);
    for (const s of [KEY, PAPER.title, "Introduction.", P.SYSTEM_PROMPT.slice(0, 40)]) assert.ok(!json.includes(s), s);
  });
}

test("chain: review decisions from the suggestions model persist through setDecision, store and reload", async () => {
  const run = await runOnePaper("anthropic", anthropicBody());
  let data = run.saved.data;
  const stored = Runs.findRun(data, run.runId).papers[0].suggestions;
  const heat = stored.find((s) => s.tag === "Heat index");
  const temp = stored.find((s) => s.tag === "Temperature");

  // The UI asks the suggestions model; the stored object is a valid input to it.
  assert.equal(S.canAccept(heat), true);
  assert.equal(S.canAccept(temp), false, "unverified: Accept disabled (AC20)");
  const decided = S.decide(heat, "accept", LATER);
  assert.equal(decided.ok, true);
  const set = Runs.setDecision(data, heat.id, decided.suggestion.decision, decided.suggestion.decidedAt);
  assert.equal(set.ok, true, set.error);
  data = set.data;
  // Both models refuse to accept the unverified one.
  assert.equal(S.decide(temp, "accept", LATER).error, S.ERR_UNVERIFIED);
  assert.equal(Runs.setDecision(data, temp.id, "accepted", LATER).error, Runs.ERR_NOT_VERIFIED);
  const rej = Runs.setDecision(data, temp.id, "rejected", LATER);
  assert.equal(rej.ok, true);
  data = rej.data;
  const fin = Runs.finishRun(data, run.runId, "complete");
  assert.equal(fin.ok, true);

  // Save, load back (AC21's pure half): decisions and hint survive.
  const fs = fakeFs();
  const saved = await Store.saveData(fs, DIR, fin.data, 0);
  assert.equal(saved.status, "saved");
  const loaded = await Store.load(fs, DIR);
  assert.equal(loaded.status, "ok");
  const again = Runs.findRun(loaded.data, run.runId);
  assert.equal(again.status, "complete");
  const after = Object.fromEntries(again.papers[0].suggestions.map((s) => [s.tag, s]));
  assert.equal(after["Heat index"].decision, "accepted");
  assert.equal(after["Heat index"].decidedAt, LATER);
  assert.equal(after.Temperature.decision, "rejected");
  assert.equal(after.Hospitalization.decision, "pending");
  assert.deepEqual(plain(Runs.hintsFor(loaded.data, TAGS)), { "Heat index": HINT });

  // Undo through both models.
  const undo = S.decide(after["Heat index"], "undo", LATER);
  assert.equal(undo.ok, true);
  const back = Runs.setDecision(loaded.data, after["Heat index"].id, undo.suggestion.decision, LATER);
  assert.equal(back.ok, true);
  const h = Runs.findRun(back.data, run.runId).papers[0].suggestions.find((s) => s.tag === "Heat index");
  assert.equal(h.decision, "pending");
  assert.equal(h.decidedAt, null);
});

test("chain: 'Accept all verified in this paper' on a stored paper, persisted one id at a time", async () => {
  const run = await runOnePaper("openai", openaiBody());
  let data = run.saved.data;
  const paper = Runs.findRun(data, run.runId).papers[0];
  assert.deepEqual(plain(S.pendingCounts(paper)), { pending: 3, verifiedPending: 2, bulkAcceptable: 2 });
  const bulk = S.acceptAllVerified(paper, LATER);
  assert.equal(bulk.ok, true);
  assert.equal(bulk.changed, 2);
  for (const s of bulk.paper.suggestions) {
    if (s.decision === paper.suggestions.find((o) => o.id === s.id).decision) continue; // unchanged
    const r = Runs.setDecision(data, s.id, s.decision, LATER);
    assert.equal(r.ok, true, `${s.id}: ${r.error}`);
    data = r.data;
  }
  const decisions = Runs.findRun(data, run.runId).papers[0].suggestions.map((s) => [s.tag, s.decision]);
  assert.deepEqual(plain(decisions).sort(), [["Heat index", "accepted"], ["Hospitalization", "accepted"], ["Temperature", "pending"]]);
});

test("contract: setDecision() and decide() agree on every review transition", () => {
  const actionFor = { accepted: "accept", rejected: "reject", pending: "undo" };
  // decide()'s refusal codes and setDecision()'s refusal codes for the same rule.
  const sameRule = { [S.ERR_UNVERIFIED]: Runs.ERR_NOT_VERIFIED, [S.ERR_NOT_PENDING]: Runs.ERR_NOT_PENDING,
    [S.ERR_NOT_DECIDED]: Runs.ERR_NOT_DECIDED, [S.ERR_LINKED]: Runs.ERR_LINKED, [S.ERR_BAD_TIME]: Runs.ERR_BAD_TIME };
  let checked = 0;
  for (const from of ["pending", "accepted", "rejected"]) {
    for (const verified of [true, false]) {
      if (from === "accepted" && !verified) continue; // not a valid stored state
      for (const annotationKey of [null, "ANNO1234"]) {
        if (annotationKey !== null && from === "pending") continue; // linking needs a decision
        for (const to of ["pending", "accepted", "rejected"]) {
          for (const now of [LATER, "", "2026-12-01", "yesterday", "2026-12-01T10:20:00+01:00", "2026-13-45T10:20:00.000Z", 1764584400000]) {
            const { data, runId } = startedRun();
            const saved = Runs.savePaper(data, runId, { itemKey: "K1", attachmentKey: null, status: "done",
              suggestions: [{ tag: "Heat index", quote: "a quote", pageIndex: 0, checkState: verified ? "found" : "not-found", verified }] }).data;
            const raw = JSON.parse(JSON.stringify(saved));
            const s = raw.runs[0].papers[0].suggestions[0];
            s.decision = from;
            s.decidedAt = from === "pending" ? null : NOW;
            s.annotationKey = annotationKey;
            assert.equal(Runs.validate(raw).ok, true, `${from} ${verified} ${annotationKey}`);
            const viaRuns = Runs.setDecision(raw, s.id, to, now);
            const viaUi = S.decide(s, actionFor[to], now);
            const label = `${from} (verified ${verified}, link ${annotationKey}) -> ${to}, now "${now}"`;
            assert.equal(viaRuns.ok, viaUi.ok, `${label}: runs ${viaRuns.error}, ui ${viaUi.error}`);
            if (!viaUi.ok) assert.equal(viaRuns.error, sameRule[viaUi.error], label);
            checked++;
          }
        }
      }
    }
  }
  assert.ok(checked >= 100, `${checked} transitions`);
  assert.equal(S.ISO_DATE_PATTERN.source, Runs.ISO_DATE_PATTERN.source);
});

test("chain (AC23): accepted suggestions in ai-runs.json become CSV 'AI' cells; itemKey must be mapped to the row id", async () => {
  const run = await runOnePaper("anthropic", anthropicBody());
  let data = run.saved.data;
  const heat = Runs.findRun(data, run.runId).papers[0].suggestions.find((s) => s.tag === "Heat index");
  data = Runs.setDecision(data, heat.id, "accepted", LATER).data;

  // The controller's glue: runs store itemKey; csv-model keys aiCells by the row id (item ID).
  const itemIdByKey = new Map([[PAPER.itemKey, PAPER.itemID]]);
  const aiCells = new Map();
  for (const r of data.runs) {
    for (const p of r.papers) {
      for (const s of p.suggestions) {
        if (s.decision !== "accepted") continue;
        const id = itemIdByKey.get(p.itemKey);
        if (!aiCells.has(id)) aiCells.set(id, new Set());
        aiCells.get(id).add(s.tag);
      }
    }
  }
  const view = {
    counting: true,
    groups: [{ id: "ungrouped", run: 0, name: "", tags: TAGS, ungrouped: true }],
    papers: [{ id: PAPER.itemID, title: "Smith 2020", untitled: false, count: 1, total: 3, groups: [{ present: ["Hospitalization"] }] }],
  };
  const labels = { title: "Title", untitled: "(untitled)", k: "k", m: "M" };
  const off = Csv.build(view, labels);
  const on = Csv.build(view, labels, { includeAi: true, aiCells });
  assert.equal(on.text, off.text.replace("Smith 2020,,,1,1,3", "Smith 2020,AI,,1,1,3"));
  assert.match(on.text, /Smith 2020,AI,,1,1,3\r\n$/, "Heat index = AI, Temperature empty, real tag = 1, k/M unchanged");
  assert.deepEqual(plain(on.stats), plain(off.stats));
});

// ---------------------------------------------------------------------------------------------
// Page handling across modules
// ---------------------------------------------------------------------------------------------

test("chain: whole-text mode (page breaks unknown) — the sent block verifies quotes; the model's page is kept, not checked", async () => {
  let { data, runId } = startedRun();
  const paper = { title: PAPER.title, pages: PAPER.pages, pagesKnown: false };
  const req = P.buildPaperRequest("anthropic", { model: MODEL, paper, tags: tagInputs(data) });
  const items = sentItems("anthropic", req.body);
  const block = items.find((t) => t.startsWith("[Whole paper"));
  assert.ok(block, "one whole-text item");
  const sentText = block.slice(block.indexOf("\n") + 1);
  assert.equal(sentText, PAPER.pages.join("\n"));

  const { client } = makeClient(() => ({ status: 200, body: anthropicBody() }));
  const cls = P.classify("anthropic", toOutcome(await client.send(req, { provider: "anthropic", apiKey: KEY })));
  const checked = S.check({ suggestions: cls.suggestions }, { tags: TAGS, text: sentText, pageCount: PAPER.pages.length });
  assert.equal(checked.ok, true);
  const hosp = checked.suggestions.find((s) => s.tag === "Hospitalization");
  assert.equal(hosp.verified, true);
  assert.equal(hosp.pageIndex, 0, "model said page 1; not checked, so kept");
  assert.equal(hosp.checkState, "found-page-unchecked");

  const saved = Runs.savePaper(data, runId, { itemKey: PAPER.itemKey, attachmentKey: null, status: "done", suggestions: checked.suggestions, usage: cls.usage });
  assert.equal(saved.ok, true, saved.error);

  // Without a page count, the page is unknown (null) and still storable.
  const noCount = S.check({ suggestions: cls.suggestions }, { tags: TAGS, text: sentText });
  assert.ok(noCount.suggestions.every((s) => s.pageIndex === null));
  const saved2 = Runs.savePaper(saved.data, runId, { itemKey: "OTHER123", attachmentKey: null, status: "done", suggestions: noCount.suggestions });
  assert.equal(saved2.ok, true, saved2.error);
});

test("chain: contextFor() built from the buildPaperRequest() inputs checks the text that was sent", async () => {
  for (const pagesKnown of [true, false]) {
    const paper = { title: PAPER.title, pages: PAPER.pages, pagesKnown, pageCount: PAPER.pages.length };
    const { data } = startedRun();
    const tags = tagInputs(data);
    const req = P.buildPaperRequest("anthropic", { model: MODEL, paper, tags });
    const { client } = makeClient(() => ({ status: 200, body: anthropicBody() }));
    const cls = P.classify("anthropic", toOutcome(await client.send(req, { provider: "anthropic", apiKey: KEY })));
    const ctx = S.contextFor(paper, tags);
    // The text check() searches is exactly the text in the request.
    if (pagesKnown) assert.deepEqual(plain(ctx.text), sentPages("anthropic", req.body));
    else {
      const block = sentItems("anthropic", req.body).find((t) => t.startsWith("[Whole paper"));
      assert.equal(ctx.text, block.slice(block.indexOf("\n") + 1));
    }
    const checked = S.check({ suggestions: cls.suggestions }, ctx);
    assert.equal(checked.ok, true);
    assert.ok(checked.suggestions.length > 0);
    for (const s of checked.suggestions) {
      if (s.verified) assert.equal(s.checkState, pagesKnown ? "found" : "found-page-unchecked", `pagesKnown ${pagesKnown}`);
    }
  }
});

test("chain: an answer entry with an invalid page reaches check() with page null and is still verified (ADR-0024 §3.4)", () => {
  const quote = S.normalizeQuote(PAPER.pages[1]).split(" ").slice(0, 6).join(" ");
  const answer = { suggestions: [{ tag: "Temperature", quote, page: "2" }] };
  const cls = P.classify("anthropic", { kind: "response", status: 200, bodyText: anthropicBody(answer) });
  assert.equal(cls.code, "ok");
  assert.equal(cls.dropped, 0);
  const checked = S.check({ suggestions: cls.suggestions }, S.contextFor({ pages: PAPER.pages }, TAGS));
  assert.equal(checked.suggestions.length, 1);
  assert.equal(checked.suggestions[0].verified, true);
  assert.equal(checked.suggestions[0].pageIndex, 1, "found on page 2");
});

test("chain: whether a page was checked survives savePaper and a reload (spec 'Text source and pages': 'p. N (not checked)')", async () => {
  const { data, runId } = startedRun();
  const checked = S.check({ suggestions: ANSWER.suggestions }, { tags: TAGS, text: PAPER.pages.join("\n"), pageCount: 3 });
  const states = checked.suggestions.map((s) => s.checkState);
  assert.ok(states.includes("found-page-unchecked"));
  const saved = Runs.savePaper(data, runId, { itemKey: PAPER.itemKey, attachmentKey: null, status: "done", suggestions: checked.suggestions });
  assert.equal(saved.ok, true, saved.error);
  const stored = Runs.findRun(saved.data, runId).papers[0].suggestions;
  assert.deepEqual(plain(stored.map((s) => s.checkState)), plain(states));
  // Through JSON (as written to and read from ai-runs.json) it is still there and valid.
  const reloaded = JSON.parse(JSON.stringify(saved.data));
  assert.equal(Runs.validate(reloaded).ok, true);
  assert.deepEqual(plain(Runs.migrate(reloaded).runs.at(-1).papers[0].suggestions.map((s) => s.checkState)), plain(states));
});

test("contract: every detail nextStep() can produce is an error detail ai-runs.json accepts, and nothing else", () => {
  const codes = ["ok", "cancelled", "auth", "spend-limit", "bad-request", "not-sent", "rate-limit", "overloaded", "server",
    "network", "timeout", "cut-off", "refused", "too-large", "bad-output", "something-new"];
  const details = new Set();
  for (const code of codes) {
    for (const retryAfterSeconds of [null, undefined, 0, 1, 30, 60, 61, 100000, NaN]) {
      for (const clientError of [undefined, "bad-url", "invalid-request", "other"]) {
        for (const retriesDone of [0, 1, 2, 3, 4, 10, -1, 1.5]) {
          const d = P.nextStep({ code, retryAfterSeconds, clientError }, retriesDone);
          if (d.action === "next-paper" || d.action === "stop-run") details.add(d.detail);
        }
      }
    }
  }
  for (const d of [P.nextStep(null), P.nextStep("x"), P.nextStep(undefined)]) {
    if (d.action === "next-paper" || d.action === "stop-run") details.add(d.detail);
  }
  // Every detail is storable on an error paper.
  for (const detail of details) {
    const { data, runId } = startedRun();
    const r = Runs.savePaper(data, runId, { itemKey: "K1", attachmentKey: null, status: "error", reason: "network", detail, suggestions: [] });
    assert.equal(r.ok, true, `detail ${detail}: ${r.error}`);
  }
  // ...and the list holds nothing nextStep() cannot produce.
  assert.deepEqual([...details].sort(), [...plain(Runs.ERROR_DETAILS)].sort());
});

test("contract: the suggestions model and the runs model know the same check states", () => {
  assert.deepEqual(plain(S.CHECK_STATES), plain(Runs.CHECK_STATES));
});

test("contract: the suggestions model and the runs model refuse the same quote characters and minimum", () => {
  assert.equal(S.FORBIDDEN_CHARS_RE.source, Runs.FORBIDDEN_CHARS_RE.source);
  assert.equal(S.FORBIDDEN_CHARS_RE.flags, Runs.FORBIDDEN_CHARS_RE.flags);
  assert.equal(S.LIMITS.quoteMinWordChars, Runs.LIMITS.quoteMinWordChars);
  // Every suggestion check() keeps can be saved: too-short ones included.
  const r = S.check({ suggestions: [
    { tag: "Heat index", quote: "a b", page: 1 },
    { tag: "Heat index", quote: "\uFB01n", page: 1 },
    { tag: "Temperature", quote: "the heat index", page: 1 },
  ] }, { tags: TAGS, text: ["Here the heat index and \uFB01n."] });
  const { data, runId } = startedRun();
  const saved = Runs.savePaper(data, runId, { itemKey: "K1", attachmentKey: null, status: "done", suggestions: plain(r.suggestions) });
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(plain(r.suggestions.map((s) => s.checkState)), ["too-short", "found", "found"]);
});

test("chain: a quote of exactly 1,000 characters passes check() and savePaper(); 1,001 is refused by check()", () => {
  const long = "a".repeat(1000);
  const pages = [`x ${long} y`];
  const ok = S.check({ suggestions: [{ tag: "Heat index", quote: long, page: 1 }] }, { tags: TAGS, text: pages });
  assert.equal(ok.suggestions.length, 1);
  const { data, runId } = startedRun();
  assert.equal(Runs.savePaper(data, runId, { itemKey: "K1", attachmentKey: null, status: "done", suggestions: ok.suggestions }).ok, true);
  const tooLong = S.check({ suggestions: [{ tag: "Heat index", quote: long + "b", page: 1 }] }, { tags: TAGS, text: pages });
  assert.equal(tooLong.suggestions.length, 0);
  assert.equal(tooLong.counts.quoteTooLong, 1);
});

// ---------------------------------------------------------------------------------------------
// Failures across modules (AC24 end to end, AC11)
// ---------------------------------------------------------------------------------------------

/** Send one paper request whose answer is `reply`; return the decision and whether savePaper takes it. */
async function failOnce(reply, { provider = "anthropic", retries = 0, during } = {}) {
  const { data, runId } = startedRun(provider);
  const req = P.buildPaperRequest(provider, { model: MODEL, paper: { title: PAPER.title, pages: PAPER.pages }, tags: tagInputs(data) });
  const env = makeClient(reply);
  const pending = env.client.send(req, { provider, apiKey: KEY });
  if (during) {
    await new Promise((r) => setImmediate(r)); // let fetch start
    during(env);
  }
  const result = await pending;
  const cls = P.classify(provider, toOutcome(result));
  const step = P.nextStep(cls, retries);
  let saved = null;
  if (step.action === "next-paper" || step.action === "stop-run") {
    saved = Runs.savePaper(data, runId, { itemKey: PAPER.itemKey, attachmentKey: PAPER.attachmentKey, status: "error", reason: step.reason, usage: cls.usage });
  }
  return { result, cls, step, saved, env, runId };
}

test("AC24 chain: 429 with retry-after (kept by the client) -> wait that long and retry", async () => {
  const { result, cls, step } = await failOnce(() => ({ status: 429, headers: { "Retry-After": "7" }, body: "{}" }));
  assert.equal(result.headers["retry-after"], "7");
  assert.equal(cls.code, "rate-limit");
  assert.equal(cls.retryAfterSeconds, 7);
  assert.deepEqual(plain(step), { action: "retry", delayMs: 7000 });
});

test("AC24 chain: 429 with an HTTP-date retry-after uses the controller's now", async () => {
  const at = new Date(NOW_MS + 12_000).toUTCString();
  const { step } = await failOnce(() => ({ status: 429, headers: { "retry-after": at }, body: "" }));
  assert.equal(step.action, "retry");
  assert.ok(step.delayMs >= 11_000 && step.delayMs <= 12_000, String(step.delayMs));
});

test("AC24 chain: 429 retries exhausted -> stop-run rate-limit, and the paper error is storable", async () => {
  const { step, saved } = await failOnce(() => ({ status: 429, headers: { "retry-after": "1" }, body: "" }), { retries: 3 });
  assert.equal(step.action, "stop-run");
  assert.equal(step.reason, "rate-limit");
  assert.equal(saved.ok, true, saved.error);
});

test("AC24 chain: Anthropic spend limit (429 enforced_spend_limit_reached, 400 usage limits) -> stop, storable", async () => {
  for (const reply of [
    () => ({ status: 429, body: JSON.stringify({ type: "error", error: { type: "rate_limit_error", details: { error_code: "enforced_spend_limit_reached" } } }) }),
    () => ({ status: 400, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." } }) }),
  ]) {
    const { step, saved } = await failOnce(reply);
    assert.deepEqual(plain(step), { action: "stop-run", reason: "spend-limit", detail: "spend-limit" });
    assert.equal(saved.ok, true, saved.error);
  }
});

test("AC24/AC29 chain: 401 and 403 -> stop-run auth, storable; the run can be finished as failed", async () => {
  for (const status of [401, 403]) {
    const { step, saved, runId } = await failOnce(() => ({ status, body: "{}" }));
    assert.equal(step.action, "stop-run");
    assert.equal(step.reason, "auth");
    assert.equal(saved.ok, true, saved.error);
    assert.equal(Runs.finishRun(saved.data, runId, "failed").ok, true);
  }
});

test("AC24 chain: 529 and 5xx back off 2/4/8 s, then the paper is an error 'network' and the run goes on", async () => {
  for (const status of [529, 500, 503]) {
    const delays = [];
    for (let retries = 0; retries < 3; retries++) {
      const { step } = await failOnce(() => ({ status, body: "" }), { retries });
      assert.equal(step.action, "retry");
      delays.push(step.delayMs);
    }
    assert.deepEqual(delays, [2000, 4000, 8000]);
    const { step, saved } = await failOnce(() => ({ status, body: "" }), { retries: 3 });
    assert.equal(step.action, "next-paper");
    assert.equal(step.reason, "network");
    assert.equal(saved.ok, true, saved.error);
  }
});

test("AC24 chain: the client's timeout -> next-paper 'network' (not retried), storable", async () => {
  const { result, step, saved, env } = await failOnce(() => "hang", { during: (e) => e.timers.fireAll() });
  assert.deepEqual(plain(result), { ok: false, error: "timeout" });
  assert.deepEqual(plain(step), { action: "next-paper", reason: "network", detail: "timeout", delayMs: 1000 });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(env.timers.active.size, 0);
  assert.equal(env.client.pending, 0);
});

test("AC24 chain: an answer cut off by the output limit -> bad-output with the 'too many columns' hint, storable", async () => {
  for (const [provider, body] of [
    ["anthropic", anthropicBody(ANSWER, { stop_reason: "max_tokens" })],
    ["openai", JSON.stringify({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], usage: { input_tokens: 5, output_tokens: 4000 } })],
  ]) {
    const { cls, step, saved, runId } = await failOnce(() => ({ status: 200, body }), { provider });
    assert.equal(cls.code, "cut-off");
    assert.ok(cls.usage.outputTokens > 0, "usage of a cut-off answer is still counted");
    assert.deepEqual(plain(step), { action: "next-paper", reason: "bad-output", detail: "cut-off", hint: "too-many-columns", delayMs: 1000 });
    assert.equal(saved.ok, true, saved.error);
    assert.deepEqual(plain(Runs.findRun(saved.data, runId).usage), plain(cls.usage), "billed tokens of a failed paper are kept");
  }
});

test("AC24 chain: a body over the client's cap -> too-large -> bad-output, storable", async () => {
  const huge = "x".repeat(Client.MAX_RESPONSE_BYTES + 1);
  const { result, step, saved } = await failOnce(() => ({ status: 200, body: huge }));
  assert.deepEqual(plain(result), { ok: false, error: "too-large" });
  assert.equal(step.reason, "bad-output");
  assert.equal(saved.ok, true, saved.error);
});

test("contract: one response cap, 1,000,000 bytes, in the client, the provider model and the suggestions model", () => {
  assert.equal(Client.MAX_RESPONSE_BYTES, 1000000);
  assert.equal(P.HARD_MAX_LIMITS.responseBytes, Client.MAX_RESPONSE_BYTES);
  assert.equal(P.DEFAULT_LIMITS.responseBytes, Client.MAX_RESPONSE_BYTES);
  assert.equal(S.LIMITS.responseBytes, Client.MAX_RESPONSE_BYTES);
});

test("chain: the largest body the client returns (multi-byte text) is not refused as too large by the provider model", async () => {
  // 1,000,000 bytes on the wire, of which most are 2-byte characters ("é").
  const base = anthropicBody({ suggestions: [] });
  const pad = Math.floor((1_000_000 - Buffer.byteLength(base)) / 2);
  const body = base.replace('"msg_1"', `"${"é".repeat(pad)}"`);
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes <= Client.MAX_RESPONSE_BYTES && bytes > 999_000, String(bytes));
  const { result, cls } = await failOnce(() => ({ status: 200, body }));
  assert.equal(result.ok, true);
  assert.equal(cls.code, "ok");
});

test("AC17 chain: Cancel during a request -> stop-run 'cancelled', storable; run finished as cancelled", async () => {
  const { result, step, saved, env, runId } = await failOnce(() => "hang", { during: (e) => e.client.cancel() });
  assert.deepEqual(plain(result), { ok: false, error: "aborted" });
  assert.equal(step.action, "stop-run");
  assert.equal(step.reason, "cancelled");
  assert.equal(saved.ok, true, saved.error);
  assert.equal(Runs.finishRun(saved.data, runId, "cancelled").ok, true);
  assert.equal(env.timers.active.size, 0);
  assert.equal(env.client.disposed, false, "Cancel keeps the client usable");
});

test("AC11 chain: closing the workspace (unload) aborts the request; nothing left behind; the paper is 'cancelled'", async () => {
  const { result, step, saved, env } = await failOnce(() => "hang", { during: (e) => e.win.dispatch("unload") });
  assert.deepEqual(plain(result), { ok: false, error: "aborted" });
  assert.equal(step.reason, "cancelled");
  assert.equal(saved.ok, true, saved.error);
  assert.equal(env.client.disposed, true);
  assert.equal(env.win.count("unload"), 0);
  assert.equal(env.timers.active.size, 0);
});

test(
  "AC24 chain: a 400 (e.g. unknown model) stops the run and the failed paper can be stored",
  async () => {
    const { step, saved } = await failOnce(() => ({ status: 400, body: JSON.stringify({ error: { type: "invalid_request_error", message: "model: not found" } }) }));
    assert.equal(step.action, "stop-run");
    assert.equal(saved.ok, true, `savePaper refused reason '${step.reason}': ${saved.error}`);
  },
);

// ---------------------------------------------------------------------------------------------
// Estimate and early stop across modules (AC24)
// ---------------------------------------------------------------------------------------------

test("AC24 chain: planRun estimate vs real usage summed by savePaper -> earlyStop only above +50%", async () => {
  const stats = [{ title: PAPER.title, chars: PAPER.pages.join("").length, pages: PAPER.pages.length }];
  const plan = P.planRun({ provider: "anthropic", model: MODEL, papers: stats, tags: [{ name: "Heat index", hint: HINT }, { name: "Temperature" }, { name: "Hospitalization" }], noPdfCount: 0 });
  assert.equal(plan.ok, true);
  const high = plan.estimate.inputTokens.high;

  const run = await runOnePaper("anthropic", anthropicBody(ANSWER, { usage: { input_tokens: high, output_tokens: 10 } }));
  const used = Runs.findRun(run.saved.data, run.runId).usage.inputTokens;
  assert.equal(used, high);
  assert.equal(P.earlyStop(used, high), null, "at the estimate: go on");

  const over = await runOnePaper("anthropic", anthropicBody(ANSWER, { usage: { input_tokens: Math.floor(high * 1.5) + 1, output_tokens: 10 } }));
  const usedOver = Runs.findRun(over.saved.data, over.runId).usage.inputTokens;
  assert.equal(P.earlyStop(usedOver, high)?.action, "stop-run");
  // The run that stops early is kept as partial (ADR-0024 §1 has no "estimate-exceeded" status).
  assert.equal(Runs.finishRun(over.saved.data, over.runId, "partial").ok, true);
});

test("AC25 chain: the request a stored run sends contains only the allowed parts, even with a full Zotero-like paper object", () => {
  const { data } = startedRun();
  const zoteroLike = {
    title: PAPER.title,
    pages: PAPER.pages,
    itemKey: PAPER.itemKey,
    attachmentKey: PAPER.attachmentKey,
    id: PAPER.itemID,
    path: "/home/someone/Zotero/storage/PDFK2345/paper.pdf",
    creators: [{ lastName: "Smith" }],
    notes: ["private note"],
    abstractNote: "An abstract.",
    apiKey: KEY,
  };
  for (const provider of P.PROVIDERS) {
    const body = P.buildPaperRequest(provider, { model: MODEL, paper: zoteroLike, tags: tagInputs(data) }).body;
    for (const s of [PAPER.itemKey, PAPER.attachmentKey, "storage/PDFK2345", "Smith", "private note", "An abstract.", KEY]) {
      assert.ok(!body.includes(s), `${provider}: ${s}`);
    }
    assert.ok(body.includes(PAPER.title));
    assert.ok(body.includes(HINT));
  }
});
