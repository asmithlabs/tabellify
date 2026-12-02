// Feature 010 T5 (AC7 runtime half, AC11): unit tests for the network client
// (src/content/ai-client.js) with a FAKE fetch, AbortController, timers and unload target.
//
// ai-client.js is a classic browser script (no import/export). Node runs it here in an
// EMPTY node:vm sandbox: no fetch, AbortController, setTimeout, window or Zotero. Every
// test passes them in through create(), so a test that works here also proves the file
// never reaches for a global network or timer function (ADR-0021 §8: it must work in the
// workspace document and in the bootstrap scope alike). No test touches the network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content", "ai-client.js");
const sandbox = vm.createContext({});
vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
const C = sandbox.TabellifyAiClient;

// Objects made inside the sandbox have a different prototype; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));

const KEY = "sk-test-0123456789abcdefSECRET";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const OPENAI_URL = "https://api.openai.com/v1/responses";

/** A fake AbortSignal / AbortController pair that counts listeners. */
class FakeSignal {
  aborted = false;
  /** @type {Set<() => void>} */
  listeners = new Set();
  addEventListener(type, fn) { if (type === "abort") this.listeners.add(fn); }
  removeEventListener(type, fn) { if (type === "abort") this.listeners.delete(fn); }
}
class FakeAbortController {
  static made = 0;
  constructor() { FakeAbortController.made++; this.signal = new FakeSignal(); }
  abort() {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    for (const fn of [...this.signal.listeners]) fn();
  }
}

/** Fake timers: nothing runs until the test calls fire(). */
function fakeTimers() {
  let next = 1;
  /** @type {Map<number, { fn: () => void, ms: number }>} */
  const active = new Map();
  return {
    active,
    setTimeout(fn, ms) {
      assert.equal(typeof fn, "function", "setTimeout must get a function, never a string");
      const id = next++;
      active.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { active.delete(id); },
    fireAll() {
      for (const [id, t] of [...active]) { active.delete(id); t.fn(); }
    },
  };
}

/** Fake unload target (the workspace window) that counts listeners. */
function fakeWindow() {
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();
  return {
    listeners,
    count(type) { return listeners.get(type)?.size ?? 0; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type) { for (const fn of [...(listeners.get(type) ?? [])]) fn({ type }); },
  };
}

/** A body stream made of the given chunks (Uint8Array), like Response.body. */
function bodyOf(chunks, { signal, failAfter } = {}) {
  let i = 0;
  return {
    getReader() {
      return {
        read() {
          if (signal?.aborted) return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (failAfter !== undefined && i >= failAfter) return Promise.reject(new TypeError("net"));
          if (i < chunks.length) return Promise.resolve({ done: false, value: chunks[i++] });
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}

function headersOf(obj) {
  const lower = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => lower[name.toLowerCase()] ?? null };
}

/**
 * A fake fetch. `respond(url, init)` returns a response-like object (or throws).
 * `hang: true` returns a Promise that only settles when the signal aborts, like a real
 * request still waiting for the server.
 */
function fakeFetch({ respond, hang = false } = {}) {
  const calls = [];
  const fn = (url, init) => {
    calls.push({ url, init });
    if (hang) {
      return new Promise((_, reject) => {
        const fail = () => reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
        if (init.signal.aborted) fail();
        else init.signal.addEventListener("abort", fail);
      });
    }
    try {
      return Promise.resolve(respond(url, init));
    } catch (e) {
      return Promise.reject(e);
    }
  };
  fn.calls = calls;
  return fn;
}

const enc = new TextEncoder();
const okResponse = (text = '{"ok":true}', extraHeaders = {}) => ({
  status: 200,
  headers: headersOf({ "content-type": "application/json", ...extraHeaders }),
  body: bodyOf([enc.encode(text)]),
});

/** Build a client with fakes; returns the client and every fake for inspection. */
function setup(overrides = {}) {
  const timers = fakeTimers();
  const win = fakeWindow();
  const logs = [];
  const fetch = overrides.fetch ?? fakeFetch({ respond: () => okResponse() });
  const client = C.create({
    fetch,
    AbortController: FakeAbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    TextDecoder,
    unloadTarget: win,
    log: (line) => logs.push(line),
    ...overrides.deps,
  });
  return { client, fetch, timers, win, logs };
}

const anthropicRequest = () => ({
  url: ANTHROPIC_URL,
  method: "POST",
  headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
  body: '{"model":"m","max_tokens":1,"messages":[]}',
});
const openaiRequest = () => ({
  url: OPENAI_URL,
  method: "POST",
  headers: { "content-type": "application/json" },
  body: '{"model":"m","store":false}',
});

// ---------------------------------------------------------------- loading / injection

test("T5: the file defines one global and loads with no platform globals at all", () => {
  assert.equal(typeof C, "object");
  assert.equal(typeof C.create, "function");
  for (const name of ["fetch", "AbortController", "setTimeout", "clearTimeout", "window", "Zotero", "TextDecoder"]) {
    assert.equal(name in sandbox, false, `sandbox unexpectedly has ${name}`);
  }
});

test("T5: create() refuses to work without its platform functions", () => {
  assert.throws(() => C.create({}), { name: "TypeError" });
  assert.throws(() => C.create({ fetch: () => {}, AbortController: FakeAbortController }), { name: "TypeError" });
});

test("T5: the only base URLs are the two provider hosts", () => {
  assert.deepEqual(plain(C.BASE_URLS), {
    anthropic: "https://api.anthropic.com/",
    openai: "https://api.openai.com/",
  });
  assert.equal(C.MAX_RESPONSE_BYTES, 1000000);
  assert.equal(C.TIMEOUT_MS, 120000);
});

// ---------------------------------------------------------------- auth headers

test("T5: Anthropic gets x-api-key, no Authorization header", async () => {
  const { client, fetch } = setup();
  const result = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.equal(result.ok, true);
  const { url, init } = fetch.calls[0];
  assert.equal(url, ANTHROPIC_URL);
  assert.equal(init.headers["x-api-key"], KEY);
  assert.equal("authorization" in init.headers, false);
  assert.equal(init.headers["anthropic-version"], "2026-10-21");
  assert.equal(init.headers["content-type"], "application/json");
  assert.equal(init.method, "POST");
  assert.equal(init.body, anthropicRequest().body);
});

test("T5: OpenAI gets Authorization: Bearer <key>, no x-api-key header", async () => {
  const { client, fetch } = setup();
  const result = await client.send(openaiRequest(), { provider: "openai", apiKey: KEY });
  assert.equal(result.ok, true);
  const { init } = fetch.calls[0];
  assert.equal(init.headers.authorization, `Bearer ${KEY}`);
  assert.equal("x-api-key" in init.headers, false);
});

test("T5: the caller's descriptor is not changed (the key is not written into it)", async () => {
  const { client } = setup();
  const request = anthropicRequest();
  const before = JSON.stringify(request);
  await client.send(request, { provider: "anthropic", apiKey: KEY });
  assert.equal(JSON.stringify(request), before);
});

test("T5: a descriptor that sets its own auth header is refused, nothing sent", async () => {
  const { client, fetch } = setup();
  for (const name of ["Authorization", "x-api-key", "X-API-KEY"]) {
    const req = { ...anthropicRequest(), headers: { [name]: "sk-other" } };
    const r = await client.send(req, { provider: "anthropic", apiKey: KEY });
    assert.deepEqual(plain(r), { ok: false, error: "invalid-request" });
  }
  assert.equal(fetch.calls.length, 0);
});

test("T5: a missing or malformed key, method, body or header is refused, nothing sent", async () => {
  const { client, fetch, timers, logs } = setup();
  const bad = [
    [anthropicRequest(), { provider: "anthropic", apiKey: "" }],
    [anthropicRequest(), { provider: "anthropic" }],
    [anthropicRequest(), { provider: "anthropic", apiKey: "sk-a\r\nx-evil: 1" }],
    [anthropicRequest(), { provider: "anthropic", apiKey: "sk with space" }],
    [{ ...anthropicRequest(), method: "DELETE" }, { provider: "anthropic", apiKey: KEY }],
    [{ ...anthropicRequest(), body: { a: 1 } }, { provider: "anthropic", apiKey: KEY }],
    [{ ...anthropicRequest(), headers: { "x-a": "1\r\nx-b: 2" } }, { provider: "anthropic", apiKey: KEY }],
    [{ ...anthropicRequest(), headers: { "bad name": "1" } }, { provider: "anthropic", apiKey: KEY }],
    [{ url: ANTHROPIC_URL, method: "GET", body: "x" }, { provider: "anthropic", apiKey: KEY }],
    [{ url: ANTHROPIC_URL, method: "GET" }, { provider: "anthropic", apiKey: KEY }],
  ];
  for (const [req, auth] of bad) {
    const r = await client.send(req, auth);
    assert.deepEqual(plain(r), { ok: false, error: "invalid-request" }, JSON.stringify(req.method));
  }
  assert.equal(fetch.calls.length, 0);
  assert.equal(timers.active.size, 0);
  assert.deepEqual(logs, [], "nothing sent, so nothing logged");
});

// ---------------------------------------------------------------- URL rule

test("T5: any URL outside the provider's base URL is refused before sending", async () => {
  const { client, fetch, timers, logs } = setup();
  const cases = [
    ["anthropic", "https://api.openai.com/v1/responses"], // key of one provider to the other
    ["openai", "https://api.anthropic.com/v1/messages"],
    ["anthropic", "http://api.anthropic.com/v1/messages"],
    ["anthropic", "https://api.anthropic.com.evil.example/v1/messages"],
    ["anthropic", "https://api.anthropic.com@evil.example/v1/messages"],
    ["anthropic", "https://evil.example/https://api.anthropic.com/"],
    ["anthropic", "https://api.anthropic.com"],
    ["anthropic", "https://api.anthropic.com/"],
    ["anthropic", "https://api.anthropic.com/v1/messages\\..\\x"],
    ["anthropic", "https://api.anthropic.com/v1/ messages"],
    ["anthropic", "HTTPS://API.ANTHROPIC.COM/v1/messages"],
    ["anthropic", 42],
    ["gemini", "https://api.anthropic.com/v1/messages"],
    ["__proto__", "https://api.anthropic.com/v1/messages"],
    [undefined, ANTHROPIC_URL],
  ];
  for (const [provider, url] of cases) {
    const r = await client.send({ ...anthropicRequest(), url }, { provider, apiKey: KEY });
    assert.deepEqual(plain(r), { ok: false, error: "bad-url" }, `${provider} ${url}`);
  }
  assert.equal(fetch.calls.length, 0);
  assert.equal(timers.active.size, 0);
  assert.deepEqual(logs, []);
});

test("T5: isAllowedUrl accepts paths under each base URL", () => {
  assert.equal(C.isAllowedUrl("anthropic", "https://api.anthropic.com/v1/messages"), true);
  assert.equal(C.isAllowedUrl("openai", "https://api.openai.com/v1/responses"), true);
  assert.equal(C.isAllowedUrl("openai", "https://api.openai.com/v1/models"), true);
});

// ---------------------------------------------------------------- redirect

test("T5: every request uses redirect: \"error\", a signal, and no credentials, cache or referrer", async () => {
  const { client, fetch } = setup();
  await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  await client.send(openaiRequest(), { provider: "openai", apiKey: KEY });
  assert.equal(fetch.calls.length, 2);
  for (const { init } of fetch.calls) {
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof FakeSignal);
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.deepEqual(Object.keys(init).sort(), ["body", "cache", "credentials", "headers", "method", "redirect", "referrerPolicy", "signal"]);
  }
});

test("T5: a redirect (fetch fails with TypeError under redirect: error) is a network error", async () => {
  const fetch = fakeFetch({
    respond: (url, init) => {
      // What the platform does for a 3xx answer when redirect is "error".
      if (init.redirect === "error") throw new TypeError("NetworkError when attempting to fetch resource.");
      return okResponse();
    },
  });
  const { client, timers, logs } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), { ok: false, error: "network" });
  assert.equal(timers.active.size, 0);
  assert.deepEqual(logs, ["Tabellify: AI request anthropic network"]);
});

// ---------------------------------------------------------------- result shape

test("T5: result has status, the kept headers only, and the body text", async () => {
  const fetch = fakeFetch({
    respond: () => ({
      status: 429,
      headers: headersOf({
        "Retry-After": "7",
        "request-id": "req_1",
        "x-request-id": "req_2",
        "set-cookie": "a=b",
        "anthropic-organization-id": "org",
      }),
      body: bodyOf([enc.encode('{"type":"error",'), enc.encode('"error":{"type":"rate_limit_error"}}')]),
    }),
  });
  const { client } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), {
    ok: true,
    status: 429,
    headers: { "retry-after": "7", "request-id": "req_1", "x-request-id": "req_2" },
    bodyText: '{"type":"error","error":{"type":"rate_limit_error"}}',
  });
});

test("T5: a multi-byte character split across two chunks is decoded intact", async () => {
  const bytes = enc.encode('{"q":"é ✓"}');
  const fetch = fakeFetch({
    respond: () => ({ status: 200, headers: headersOf({}), body: bodyOf([bytes.slice(0, 8), bytes.slice(8)]) }),
  });
  const { client } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.equal(r.bodyText, '{"q":"é ✓"}');
});

test("T5: a response with no body gives empty text", async () => {
  const fetch = fakeFetch({ respond: () => ({ status: 204, headers: headersOf({}), body: null }) });
  const { client } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), { ok: true, status: 204, headers: {}, bodyText: "" });
});

test("T5: a body that fails while reading is a network error", async () => {
  const fetch = fakeFetch({
    respond: () => ({ status: 200, headers: headersOf({}), body: bodyOf([enc.encode("{")], { failAfter: 1 }) }),
  });
  const { client, timers } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), { ok: false, error: "network" });
  assert.equal(timers.active.size, 0);
});

test("T5: a body chunk that is not a Uint8Array stops the request as a network error", async () => {
  const bogus = [
    "a string",
    { byteLength: 1, length: 1 },
    new Uint16Array(4),
    new DataView(new ArrayBuffer(4)),
    { [Symbol.toStringTag]: "Uint8Array", byteLength: 0 },
    null,
  ];
  for (const chunk of bogus) {
    let signal;
    const fetch = fakeFetch({
      respond: (url, init) => {
        signal = init.signal;
        return { status: 200, headers: headersOf({}), body: bodyOf([enc.encode("{"), chunk, enc.encode("}")]) };
      },
    });
    const { client, timers } = setup({ fetch });
    const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
    assert.deepEqual(plain(r), { ok: false, error: "network" }, String(chunk));
    assert.equal(signal.aborted, true, "the request is aborted");
    assert.equal(timers.active.size, 0);
  }
});

// ---------------------------------------------------------------- 1 MB cap

test("T5: a body of exactly 1 MB is read; one byte more aborts with too-large", async () => {
  const MB = C.MAX_RESPONSE_BYTES;
  const chunk = new Uint8Array(MB / 4).fill(0x61); // "a"
  {
    const fetch = fakeFetch({ respond: () => ({ status: 200, headers: headersOf({}), body: bodyOf([chunk, chunk, chunk, chunk]) }) });
    const { client } = setup({ fetch });
    const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
    assert.equal(r.ok, true);
    assert.equal(r.bodyText.length, MB);
  }
  {
    let controller;
    let readsAfterCap = 0;
    const chunks = [chunk, chunk, chunk, chunk, new Uint8Array(1), chunk, chunk];
    const fetch = fakeFetch({
      respond: (url, init) => {
        controller = init.signal;
        const inner = bodyOf(chunks, { signal: init.signal });
        return {
          status: 200,
          headers: headersOf({}),
          body: {
            getReader() {
              const r = inner.getReader();
              let n = 0;
              return { read: () => { if (++n > 5) readsAfterCap++; return r.read(); } };
            },
          },
        };
      },
    });
    const { client, timers, logs } = setup({ fetch });
    const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
    assert.deepEqual(plain(r), { ok: false, error: "too-large" });
    assert.equal(controller.aborted, true, "request aborted when the cap was passed");
    assert.equal(readsAfterCap, 0, "nothing read after the cap");
    assert.equal(timers.active.size, 0);
    assert.deepEqual(logs, ["Tabellify: AI request anthropic too-large"]);
  }
});

test("T5: a declared content-length over 1 MB is refused without reading", async () => {
  let read = false;
  let signal;
  const fetch = fakeFetch({
    respond: (url, init) => {
      signal = init.signal;
      return {
        status: 200,
        headers: headersOf({ "content-length": String(C.MAX_RESPONSE_BYTES + 1) }),
        body: { getReader() { read = true; return bodyOf([]).getReader(); } },
      };
    },
  });
  const { client } = setup({ fetch });
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), { ok: false, error: "too-large" });
  assert.equal(read, false);
  assert.equal(signal.aborted, true);
});

// ---------------------------------------------------------------- timeout

test("T5: each request starts one timer of TIMEOUT_MS; firing it aborts with timeout", async () => {
  const fetch = fakeFetch({ hang: true });
  const { client, timers, logs } = setup({ fetch });
  const pending = client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.equal(timers.active.size, 1);
  assert.equal([...timers.active.values()][0].ms, 120000);
  assert.equal(client.pending, 1);
  timers.fireAll();
  const r = await pending;
  assert.deepEqual(plain(r), { ok: false, error: "timeout" });
  assert.equal(fetch.calls[0].init.signal.aborted, true);
  assert.equal(timers.active.size, 0);
  assert.equal(client.pending, 0);
  assert.deepEqual(logs, ["Tabellify: AI request anthropic timeout"]);
});

test("T5: timeoutMs can be set per client; the timer is cleared after a normal answer", async () => {
  const { client, timers } = setup({ deps: { timeoutMs: 5000 } });
  const pending = client.send(openaiRequest(), { provider: "openai", apiKey: KEY });
  assert.equal([...timers.active.values()][0].ms, 5000);
  const r = await pending;
  assert.equal(r.ok, true);
  assert.equal(timers.active.size, 0);
});

test("T5: a timeout while the body is still arriving reports timeout", async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const fetch = fakeFetch({
    respond: (url, init) => ({
      status: 200,
      headers: headersOf({}),
      body: {
        getReader: () => ({
          read: () => gate.then(() => Promise.reject(Object.assign(new Error("x"), { name: "AbortError" }))),
        }),
      },
    }),
  });
  const { client, timers } = setup({ fetch });
  const pending = client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  await new Promise((res) => setImmediate(res));
  timers.fireAll();
  release();
  assert.deepEqual(plain(await pending), { ok: false, error: "timeout" });
});

// ---------------------------------------------------------------- cancel

test("T5: cancel() aborts the request in flight; the client stays usable", async () => {
  const hanging = fakeFetch({ hang: true });
  let current = hanging;
  const fetch = (url, init) => current(url, init);
  const { client, timers, logs } = setup({ fetch });
  const pending = client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  client.cancel();
  assert.deepEqual(plain(await pending), { ok: false, error: "aborted" });
  assert.equal(hanging.calls[0].init.signal.aborted, true);
  assert.equal(timers.active.size, 0);
  assert.equal(client.disposed, false);

  current = fakeFetch({ respond: () => okResponse() });
  const again = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.equal(again.ok, true);
  assert.deepEqual(logs, ["Tabellify: AI request anthropic aborted", "Tabellify: AI request anthropic 200"]);
});

test("T5: cancel() with nothing running does nothing", () => {
  const { client, timers } = setup();
  client.cancel();
  assert.equal(timers.active.size, 0);
  assert.equal(client.pending, 0);
});

// ---------------------------------------------------------------- unload / dispose (AC11)

test("AC11: create() adds exactly one unload listener; dispose() removes it", () => {
  const { client, win } = setup();
  assert.equal(win.count("unload"), 1);
  assert.equal([...win.listeners.keys()].join(), "unload", "no other listener added");
  client.dispose();
  assert.equal(win.count("unload"), 0);
  client.dispose(); // twice is safe
  assert.equal(win.count("unload"), 0);
});

test("AC11: document unload aborts a pending request and leaves no timer or listener", async () => {
  const fetch = fakeFetch({ hang: true });
  const { client, timers, win, logs } = setup({ fetch });
  const pending = client.send(openaiRequest(), { provider: "openai", apiKey: KEY });
  assert.equal(timers.active.size, 1);
  assert.equal(win.count("unload"), 1);

  win.dispatch("unload");

  // Synchronously, before the request's Promise even settles: aborted, timer gone, listener gone.
  assert.equal(fetch.calls[0].init.signal.aborted, true);
  assert.equal(timers.active.size, 0, "timer left after unload");
  assert.equal(win.count("unload"), 0, "listener left after unload");
  assert.equal(client.disposed, true);

  assert.deepEqual(plain(await pending), { ok: false, error: "aborted" });
  assert.equal(client.pending, 0);
  // The fake fetch's own abort listener on the signal is the fake's business; the client
  // itself adds none to the signal.
  assert.deepEqual(logs, ["Tabellify: AI request openai aborted"]);
});

test("AC11: dispose() aborts every running request", async () => {
  const fetch = fakeFetch({ hang: true });
  const { client, timers } = setup({ fetch });
  const a = client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  const b = client.send(openaiRequest(), { provider: "openai", apiKey: KEY });
  assert.equal(timers.active.size, 2);
  client.dispose();
  assert.equal(timers.active.size, 0);
  assert.deepEqual(plain(await Promise.all([a, b])), [
    { ok: false, error: "aborted" },
    { ok: false, error: "aborted" },
  ]);
});

test("AC11: after dispose(), send() sends nothing and starts no timer", async () => {
  const { client, fetch, timers, logs } = setup();
  client.dispose();
  const r = await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(plain(r), { ok: false, error: "aborted" });
  assert.equal(fetch.calls.length, 0);
  assert.equal(timers.active.size, 0);
  assert.deepEqual(logs, []);
});

test("AC11: without an unload target, nothing is added and dispose() still aborts", async () => {
  const fetch = fakeFetch({ hang: true });
  const { client, timers, win } = setup({ fetch, deps: { unloadTarget: null } });
  assert.equal(win.count("unload"), 0);
  const p = client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  client.dispose();
  assert.equal(timers.active.size, 0);
  assert.deepEqual(plain(await p), { ok: false, error: "aborted" });
});

// ---------------------------------------------------------------- secrets

test("AC10/ADR-0022: the key never appears in a log line or a result", async () => {
  const outcomes = [
    fakeFetch({ respond: () => okResponse() }),
    fakeFetch({ respond: () => { throw new TypeError(`failed with ${KEY}`); } }),
    fakeFetch({ hang: true }),
  ];
  for (const fetch of outcomes) {
    for (const [req, provider] of [[anthropicRequest(), "anthropic"], [openaiRequest(), "openai"]]) {
      const { client, logs, timers } = setup({ fetch });
      const pending = client.send(req, { provider, apiKey: KEY });
      timers.fireAll();
      const r = await pending;
      const everything = JSON.stringify(r) + JSON.stringify(logs) + JSON.stringify(client);
      assert.equal(everything.includes(KEY), false, "key leaked");
      assert.equal(everything.includes("SECRET"), false, "part of the key leaked");
      for (const line of logs) assert.match(line, /^Tabellify: AI request (anthropic|openai) (\d{3}|aborted|timeout|network|too-large)$/);
    }
  }
});

test("ADR-0023 §4: log lines carry no body, header or URL text", async () => {
  const fetch = fakeFetch({ respond: () => okResponse('{"secret paper text":"quote"}', { "request-id": "req_9" }) });
  const { client, logs } = setup({ fetch });
  await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.deepEqual(logs, ["Tabellify: AI request anthropic 200"]);
});

test("T5: send() never rejects, even if the platform throws synchronously or the log throws", async () => {
  const throwing = () => { throw new Error("boom"); };
  const { client } = setup({ fetch: throwing });
  assert.deepEqual(plain(await client.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY })),
    { ok: false, error: "network" });
  const { client: c2 } = setup({ deps: { log: throwing } });
  const r = await c2.send(anthropicRequest(), { provider: "anthropic", apiKey: KEY });
  assert.equal(r.ok, true);
});
