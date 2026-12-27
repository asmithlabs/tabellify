/* Tabellify — ai-client.js (Feature 010: the ONE file that talks to the internet)
 *
 * ADAPTER, NETWORK ONLY (ADR-0021 §3). This is the only file in src/ allowed to send an HTTP
 * request: tests/static/network-guard.test.mjs fails if a network call appears anywhere
 * else, or if this file names any web address other than the two provider base URLs below.
 * It never touches the Zotero library, never reads files and never stores anything.
 *
 * What it does: the pure provider model (ai-provider-model.js) builds a request descriptor
 * { url, method, headers, body } WITHOUT the API key. send() checks that the URL starts
 * with the chosen provider's base URL, adds the key header at the last moment, sends the
 * request, and reads the answer with a 1,000,000-byte cap (ADR-0026 §2) and a 120-second timeout
 * (ADR-0026 §4). The result is plain data: { ok: true, status, headers, bodyText } or
 * { ok: false, error: "<code>" }. send() never throws and never rejects.
 *
 * INJECTED PLATFORM FUNCTIONS (why create() takes `fetch`, `AbortController`, timers…):
 * this file does not reach for the global `fetch` itself. RT-AI1 (spec F010 AC1) decides
 * whether the workspace document may call the providers, or whether the call has to move
 * to the plugin's bootstrap scope (ADR-0021 §8). Because the caller hands the functions in,
 * the same file works in both places, and tests/unit/ai-client.test.mjs can hand in fakes
 * and run everything in Node with no network at all.
 *
 * AbortController (a standard browser object): `new AbortController()` gives a `signal`
 * that is passed to the request. Calling `controller.abort()` later stops the request; the
 * pending Promise then fails, and the body stream stops too. Tabellify aborts on Cancel,
 * on timeout, when the answer grows over 1 MB, and when the Tabellify tab closes.
 *
 * async/await: `await` waits for a Promise (a value that arrives later) without freezing
 * Zotero. A request can take a long time, so the user can keep working meanwhile.
 *
 * Lifecycle symmetry (CLAUDE.md rule 9, spec F010 AC11): every timer started here is
 * cleared when its request ends, and the one "unload" listener added in create() is removed
 * in dispose(). Closing the document (unload) calls dispose(), which aborts every request
 * still running.
 *
 * Secrets (ADR-0022 §4): the key is used only to build one header object, right before the
 * call. It is never logged, never returned, never kept after send() returns. The only log
 * line is "Tabellify: AI request <provider> <status or error code>" (spec F010 AC16).
 *
 * Classic script (no import/export): workspace.xhtml (or the bootstrap scope) loads it,
 * and its one global, TabellifyAiClient, is then visible to the caller.
 */
"use strict";

var TabellifyAiClient = {
  /**
   * The only two places Tabellify may send anything (ADR-0021 §3). Keyed by provider id.
   * A request for provider X may only go to X's base URL (so an Anthropic key can never be
   * sent to OpenAI, or the other way round).
   */
  BASE_URLS: Object.freeze({
    anthropic: "https://api.anthropic.com/",
    openai: "https://api.openai.com/",
  }),

  /**
   * Largest answer body read, in bytes (ADR-0026 §2: 1 MB = 1,000,000 bytes). One more byte
   * aborts the request. The same number as TabellifyAiProvider.HARD_MAX_LIMITS.responseBytes
   * and TabellifyAiSuggestions.LIMITS.responseBytes (tests/unit/ai-pipeline.test.mjs checks),
   * so a body this client returns is never too large for the models that read it.
   */
  MAX_RESPONSE_BYTES: 1000000,

  /** Default time limit per request, in milliseconds (ADR-0026 §4). */
  TIMEOUT_MS: 120 * 1000,

  /** Error codes in a failed result. Strings, so the caller can store and compare them. */
  ERRORS: Object.freeze({
    ABORTED: "aborted", // Cancel, dispose() or document unload
    TIMEOUT: "timeout", // no complete answer within the time limit
    NETWORK: "network", // offline, DNS, TLS, CORS, a redirect (refused), or an unreadable body
    TOO_LARGE: "too-large", // the answer is over MAX_RESPONSE_BYTES
    BAD_URL: "bad-url", // URL not under the provider's base URL, or unknown provider
    // Not "bad-request": the provider model uses that name for an HTTP 400 answer.
    INVALID_REQUEST: "invalid-request", // malformed descriptor or key (programming error); nothing sent
  }),

  /** Methods the provider model may use: Test key and runs both use POST, nothing else. */
  METHODS: Object.freeze(["POST"]),

  /**
   * Answer headers copied into the result (lower-case names). Everything else is dropped:
   * the run policy needs only retry-after (ADR-0026 §4); a request id helps a user who
   * contacts the provider's support. Anthropic sends "request-id", OpenAI "x-request-id".
   */
  KEPT_HEADERS: Object.freeze(["retry-after", "request-id", "x-request-id"]),

  /** Header names that carry a key. The descriptor must not set them (the client does). */
  AUTH_HEADERS: Object.freeze(["authorization", "x-api-key"]),

  /**
   * True when `url` is a string that starts with the provider's base URL and has nothing
   * that could change its meaning (spaces, control characters, backslashes). Because each
   * base URL ends with "/", the host part is fixed: a look-alike host such as
   * "api.openai.com.evil.example" or "api.openai.com@evil.example" cannot pass. (No other
   * full web address is written in this file: tests/static/network-guard.test.mjs.)
   * @param {unknown} provider
   * @param {unknown} url
   * @returns {boolean}
   */
  isAllowedUrl(provider, url) {
    if (typeof provider !== "string" || !Object.hasOwn(this.BASE_URLS, provider)) return false;
    if (typeof url !== "string") return false;
    const base = this.BASE_URLS[provider];
    if (!url.startsWith(base) || url.length === base.length) return false;
    return !/[\s\\\u0000-\u001f\u007f]/.test(url);
  },

  /**
   * The key header for a provider (ADR-0021 "Verified facts").
   * Anthropic: `x-api-key: <key>`. OpenAI: `Authorization: Bearer <key>`.
   * @param {"anthropic" | "openai"} provider
   * @param {string} apiKey
   * @returns {Record<string, string>}
   */
  authHeader(provider, apiKey) {
    if (provider === "anthropic") return { "x-api-key": apiKey };
    return { authorization: `Bearer ${apiKey}` };
  },

  /**
   * A key is sent in an HTTP header, so it must be visible ASCII only (no spaces, no line
   * breaks that could start a second header).
   * @param {unknown} apiKey
   */
  isUsableKey(apiKey) {
    return typeof apiKey === "string" && /^[\x21-\x7e]{1,512}$/.test(apiKey);
  },

  /**
   * Check a descriptor and copy its headers into a fresh plain object (the caller's object is
   * never changed). Returns null when anything is wrong.
   * @param {unknown} request
   * @returns {{ method: string, headers: Record<string, string>, body: string | undefined } | null}
   */
  cleanRequest(request) {
    if (!request || typeof request !== "object") return null;
    const { method, headers, body } = /** @type {any} */ (request);
    if (!this.METHODS.includes(method)) return null;
    if (body !== undefined && typeof body !== "string") return null;
    /** @type {Record<string, string>} */
    const copy = Object.create(null);
    if (headers !== undefined) {
      if (!headers || typeof headers !== "object" || Array.isArray(headers)) return null;
      for (const [name, value] of Object.entries(headers)) {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return null;
        if (typeof value !== "string" || /[\r\n\u0000]/.test(value)) return null;
        const lower = name.toLowerCase();
        if (this.AUTH_HEADERS.includes(lower)) return null; // the key is added here, not there
        copy[lower] = value;
      }
    }
    return { method, headers: copy, body };
  },

  /**
   * Make a client bound to one set of platform functions.
   *
   * @param {object} deps
   * @param {(url: string, init: object) => Promise<any>} deps.fetch  The platform `fetch`
   * @param {new () => { signal: unknown, abort(): void }} deps.AbortController
   * @param {(fn: () => void, ms: number) => unknown} deps.setTimeout
   * @param {(id: unknown) => void} deps.clearTimeout
   * @param {new (label?: string) => { decode(bytes?: Uint8Array, opts?: object): string }} deps.TextDecoder
   * @param {{ addEventListener: Function, removeEventListener: Function } | null} [deps.unloadTarget]
   *   The workspace document's window: its "unload" disposes the client (ADR-0021 §7).
   *   Null only where the caller disposes the client itself (bootstrap-scope fallback, §8).
   * @param {(line: string) => void} [deps.log]  e.g. Zotero.debug; gets one line per request
   * @param {number} [deps.timeoutMs]  Defaults to TIMEOUT_MS
   * @returns {AiClient}
   */
  create(deps) {
    const M = this;
    // A LOCAL name `fetch`: inside create() it means the function the caller handed in, not
    // the global one (a local name "shadows" a global of the same name). Callers pass the
    // window's own function, bound to it: `fetch: win.fetch.bind(win)`.
    const fetch = deps.fetch;
    const AbortCtl = deps.AbortController;
    const setTimer = deps.setTimeout;
    const clearTimer = deps.clearTimeout;
    const Decoder = deps.TextDecoder;
    const unloadTarget = deps.unloadTarget ?? null;
    const log = typeof deps.log === "function" ? deps.log : () => {};
    const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : M.TIMEOUT_MS;
    for (const fn of [fetch, AbortCtl, setTimer, clearTimer, Decoder]) {
      if (typeof fn !== "function") throw new TypeError("TabellifyAiClient.create: missing platform function");
    }

    /**
     * Requests still running. Each entry: its AbortController and, once something aborts it,
     * the reason ("aborted" | "timeout" | "too-large") so the failure is reported correctly.
     * @type {Set<{ controller: { abort(): void }, reason: string | null, timer: unknown }>}
     */
    const running = new Set();
    let disposed = false;

    /** @param {string} reason */
    function abortAll(reason) {
      for (const entry of running) {
        if (entry.reason === null) entry.reason = reason;
        clearTimer(entry.timer); // cleared now, not only when send() finishes
        entry.controller.abort();
      }
    }

    // Named function (not an arrow made on the spot) so removeEventListener gets the very same
    // function object that addEventListener got; otherwise the listener would stay.
    function onUnload() {
      client.dispose();
    }

    /**
     * Read the body as text, at most MAX_RESPONSE_BYTES. The body arrives in pieces
     * ("chunks") through a stream reader; counting bytes as they arrive means a huge or
     * endless answer is stopped at 1 MB instead of filling memory (ADR-0026 P5).
     * @returns {Promise<string | null>} null when over the cap (the request is aborted)
     */
    async function readCapped(response, entry) {
      const declared = Number(response.headers?.get?.("content-length"));
      if (Number.isFinite(declared) && declared > M.MAX_RESPONSE_BYTES) {
        entry.reason = M.ERRORS.TOO_LARGE;
        entry.controller.abort();
        return null;
      }
      const stream = response.body;
      if (stream === null || stream === undefined) return ""; // e.g. 204 No Content
      if (typeof stream.getReader !== "function") throw new TypeError("unreadable body");
      const reader = stream.getReader();
      const decoder = new Decoder("utf-8");
      let total = 0;
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // A fetch body stream yields Uint8Array chunks. Anything else (a string, a plain
        // object with a made-up byteLength) would make the byte count meaningless, so the
        // request is stopped and reported as a network failure. The check works across
        // windows ("realms"), where `instanceof Uint8Array` would not.
        if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== "[object Uint8Array]") {
          entry.controller.abort();
          throw new TypeError("unreadable body");
        }
        total += value.byteLength;
        if (total > M.MAX_RESPONSE_BYTES) {
          entry.reason = M.ERRORS.TOO_LARGE;
          entry.controller.abort(); // also ends the stream
          return null;
        }
        // stream: true keeps a character that is split across two chunks intact.
        text += decoder.decode(value, { stream: true });
      }
      return text + decoder.decode();
    }

    /** @param {{ get?: (name: string) => string | null } | undefined} headers */
    function keptHeaders(headers) {
      /** @type {Record<string, string>} */
      const out = {};
      if (!headers || typeof headers.get !== "function") return out;
      for (const name of M.KEPT_HEADERS) {
        const value = headers.get(name);
        if (typeof value === "string" && value.length <= 200) out[name] = value;
      }
      return out;
    }

    /** @type {AiClient} */
    const client = {
      get disposed() {
        return disposed;
      },

      get pending() {
        return running.size;
      },

      /**
       * Send one request. Never throws; resolves with a result object.
       * @param {{ url: string, method: string, headers?: Record<string, string>, body?: string }} request
       * @param {{ provider: "anthropic" | "openai", apiKey: string }} auth
       * @returns {Promise<AiResult>}
       */
      async send(request, auth) {
        if (disposed) return { ok: false, error: M.ERRORS.ABORTED };
        const provider = auth?.provider;
        if (!M.isAllowedUrl(provider, request?.url)) return { ok: false, error: M.ERRORS.BAD_URL };
        const clean = M.cleanRequest(request);
        if (!clean || !M.isUsableKey(auth?.apiKey)) return { ok: false, error: M.ERRORS.INVALID_REQUEST };

        const entry = {
          controller: new AbortCtl(),
          reason: /** @type {string | null} */ (null),
          timer: /** @type {unknown} */ (null),
        };
        running.add(entry);
        // A function (never a string) is passed to setTimeout.
        entry.timer = setTimer(() => {
          if (entry.reason === null) entry.reason = M.ERRORS.TIMEOUT;
          entry.controller.abort();
        }, timeoutMs);

        /** @type {AiResult} */
        let result;
        try {
          // The key header is added to a fresh object here and nowhere else. It is not
          // stored on `entry`, `client` or the result.
          const headers = Object.assign({}, clean.headers, M.authHeader(provider, auth.apiKey));
          /** @type {Record<string, unknown>} */
          const init = {
            method: clean.method,
            headers,
            signal: entry.controller.signal,
            // A redirect makes the request fail instead of following it to another host
            // (ADR-0021 §3, ADR-0026 P8).
            redirect: "error",
            // No cookies or HTTP authentication from Zotero's cookie store go with the
            // request, the answer (which may hold paper text) is never written to or read
            // from the HTTP cache, and no Referer header names the sending page.
            credentials: "omit",
            cache: "no-store",
            referrerPolicy: "no-referrer",
          };
          if (clean.body !== undefined) init.body = clean.body;
          const response = await fetch(request.url, init);
          const status = Number(response?.status);
          const headersOut = keptHeaders(response?.headers);
          const bodyText = await readCapped(response, entry);
          if (entry.reason !== null) result = { ok: false, error: entry.reason };
          else result = { ok: true, status, headers: headersOut, bodyText: /** @type {string} */ (bodyText) };
        } catch {
          // The error object is not looked at or logged: its text could repeat request
          // details. Only our own reason (or "network") is reported.
          result = { ok: false, error: entry.reason ?? M.ERRORS.NETWORK };
        } finally {
          clearTimer(entry.timer);
          running.delete(entry);
        }
        // Only the status number or the fixed error code is logged (never the body, headers
        // or URL); copied into its own variable so the log call names nothing else.
        const statusOrCode = result.ok ? result.status : result.error;
        try {
          log(`Tabellify: AI request ${provider} ${statusOrCode}`);
        } catch {
          // A failing log helper must not turn a finished request into a rejected Promise.
        }
        return result;
      },

      /** Abort every request still running (the Cancel button). The client stays usable. */
      cancel() {
        abortAll(M.ERRORS.ABORTED);
      },

      /**
       * Abort every running request, clear their timers and remove the unload listener.
       * Safe to call twice. After dispose(), send() sends nothing and returns "aborted".
       */
      dispose() {
        if (disposed) return;
        disposed = true;
        abortAll(M.ERRORS.ABORTED);
        unloadTarget?.removeEventListener("unload", onUnload);
      },
    };

    unloadTarget?.addEventListener("unload", onUnload);
    return client;
  },
};

// Frozen (shallow, plus the nested constant objects above): no other script can change these
// rules or constants at runtime, by mistake or on purpose. Methods still work, since they
// only read `this`. (RegExp constants are not frozen: a regular expression keeps its search
// position in `lastIndex`, which must stay writable.)
Object.freeze(TabellifyAiClient);

/**
 * @typedef {{ ok: true, status: number, headers: Record<string, string>, bodyText: string }
 *   | { ok: false, error: string }} AiResult
 * @typedef {{
 *   readonly disposed: boolean,
 *   readonly pending: number,
 *   send(request: object, auth: object): Promise<AiResult>,
 *   cancel(): void,
 *   dispose(): void,
 * }} AiClient
 */
