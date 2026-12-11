#!/usr/bin/env node

// src/bin.ts
import { readFileSync } from "node:fs";
import { mkdir as mkdir2, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname as dirname2 } from "node:path";
import { text } from "node:stream/consumers";

// src/browser-opener.ts
import { spawn } from "node:child_process";
function openerFor(platform, url) {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}
function openBrowser(url) {
  return new Promise((resolve) => {
    const [command, args] = openerFor(process.platform, url);
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.once("error", () => resolve());
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

// src/cli.ts
import { parseArgs } from "node:util";

// ../../node_modules/@moreflow/api/dist/chunks/chunk-EFT33QIE.js
function a(e) {
  return !!e && typeof e == "object" && !Array.isArray(e);
}
function f(e) {
  return typeof e == "string" && e.trim() ? e.trim() : void 0;
}
function K(e) {
  e[6] = (e[6] ?? 0) & 15 | 64, e[8] = (e[8] ?? 0) & 63 | 128;
  let r = Array.from(e, (n) => n.toString(16).padStart(2, "0"));
  return `${r.slice(0, 4).join("")}-${r.slice(4, 6).join("")}-${r.slice(6, 8).join("")}-${r.slice(8, 10).join("")}-${r.slice(10).join("")}`;
}
function C() {
  let e = globalThis.crypto;
  if (typeof e?.randomUUID == "function") try {
    return e.randomUUID();
  } catch {
  }
  if (typeof e?.getRandomValues == "function") return K(e.getRandomValues(new Uint8Array(16)));
  throw new Error("Web Crypto is unavailable, so a secure random id cannot be generated.");
}
function j(e) {
  return a(e) && typeof e.field == "string" && typeof e.code == "string" && typeof e.description == "string";
}
function N(e) {
  let r = e.fieldViolations;
  return Array.isArray(r) ? r.filter(j) : [];
}
var x = /* @__PURE__ */ Symbol.for("moreflow.error");
function h(e) {
  return a(e) ? e : void 0;
}
function O(e) {
  if (!a(e)) return;
  let r = f(e.operation);
  if (!r) return;
  let n = h(e.args), t = Array.isArray(e.requiredFields) ? e.requiredFields.filter((o) => typeof o == "string") : void 0;
  return { operation: r, ...n ? { args: n } : {}, ...t ? { requiredFields: t } : {} };
}
function W(e) {
  return e == null ? {} : a(e) ? e : { value: e };
}
var R = class extends Error {
  [x] = true;
  code;
  status;
  retryable;
  recovery;
  details;
  requestId;
  responseBody;
  constructor(r) {
    super(r.message, { cause: r.cause }), this.name = "MoreflowSdkError", this.code = r.code ?? "REQUEST_FAILED", this.status = r.status, this.retryable = r.retryable ?? false, this.recovery = O(r.recovery), this.details = W(r.details), this.requestId = r.requestId, this.responseBody = r.responseBody;
  }
};
function G(e) {
  return e === 408 || e === 425 || e === 429 || e !== void 0 && e >= 500;
}
var J = /* @__PURE__ */ new Set(["NETWORK_ERROR", "IDEMPOTENCY_IN_PROGRESS"]);
function Q(e) {
  return G(e.status) || e.recoverability === "retryable" || e.code !== void 0 && J.has(e.code);
}
function z(e) {
  if (!a(e)) return { details: {} };
  let r = h(e.error) ?? e, n = { ...h(r.context), ...h(r.details) }, t = O(r.recovery) ?? O(e.recovery), o = f(r.requestId) ?? f(h(e.trace)?.requestId);
  return { code: f(r.code) ?? f(e.code), message: f(r.message) ?? f(e.message) ?? f(e.error), ...t ? { recovery: t } : {}, details: n, ...o ? { requestId: o } : {}, recoverability: f(r.recoverability) ?? f(e.recoverability) };
}
function U(e) {
  let r = z(e.responseBody), n = r.code ?? "REQUEST_FAILED";
  return { message: r.message ?? (typeof e.responseBody == "string" && e.responseBody.trim() ? e.responseBody.trim().slice(0, 240) : e.status !== void 0 ? `${e.fallbackMessage} with HTTP ${e.status}.` : `${e.fallbackMessage}.`), code: n, ...e.status !== void 0 ? { status: e.status } : {}, retryable: Q({ status: e.status, code: n, recoverability: r.recoverability }), recovery: r.recovery, details: r.details, ...r.requestId ? { requestId: r.requestId } : {}, responseBody: e.responseBody, ...e.cause !== void 0 ? { cause: e.cause } : {} };
}
function X(e, r = Date.now()) {
  let n = e?.trim();
  if (!n) return;
  if (/^\d+$/u.test(n)) {
    let o = Number(n);
    return Number.isSafeInteger(o) ? o : void 0;
  }
  if (!/[a-z]/iu.test(n)) return;
  let t = Date.parse(n);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - r) / 1e3)) : void 0;
}
function Y(e) {
  return typeof e == "number" && Number.isFinite(e) && e >= 0 ? e : void 0;
}
function D(e, r) {
  return X(e) ?? Y(r.retryAfterSeconds);
}
var Z = ["authenticate", "reauthorize", "retry", "approve", "discover"];
function L(e) {
  return a(e) && typeof e.kind == "string" && Z.includes(e.kind) && typeof e.instruction == "string";
}
function ee(e) {
  return a(e) && Array.isArray(e.items) && (e.nextCursor === null || typeof e.nextCursor == "string");
}
async function* _(e, r, n, t) {
  let o = /* @__PURE__ */ new Set(), i = typeof r.cursor == "string" && r.cursor !== "" ? r.cursor : void 0;
  for (i !== void 0 && o.add(i); ; ) {
    let u = await n(i === void 0 ? r : { ...r, cursor: i }), { body: d, metadata: s } = u;
    if (!ee(d)) throw t({ code: "NOT_PAGINATED", message: `${e} does not return pages ({ items, nextCursor }), so it cannot be iterated.`, status: s.status, body: d });
    if (yield { body: d, metadata: s }, d.nextCursor === null || d.nextCursor === "") return;
    if (o.has(d.nextCursor)) throw t({ code: "INVALID_RESPONSE", message: `The ${e} cursor repeated; refusing to loop forever.`, status: s.status, body: d });
    o.add(d.nextCursor), i = d.nextCursor;
  }
}
function p(e, r) {
  let n = e.get(r)?.trim();
  return n || void 0;
}
function B(e) {
  if (e === void 0) return;
  let r = /^\s*("(?:[^"\\]|\\.)*"|[^;,\s]*)\s*((?:;[^;,]*)*)/u.exec(e);
  if (!r) return;
  let n = r[1] ?? "", t = n.startsWith('"') ? n.slice(1, -1).replace(/\\(.)/gu, "$1") : n, o = /* @__PURE__ */ new Map();
  for (let i of (r[2] ?? "").split(";")) {
    let [u, d] = i.split("=", 2).map((s) => s.trim());
    u && d !== void 0 && o.set(u.toLowerCase(), d);
  }
  return { name: t.length > 0 ? t : void 0, parameters: o };
}
function re(e) {
  return e !== void 0 && /^\d+$/u.test(e) ? Number(e) : void 0;
}
function ne(e) {
  let r = B(p(e, "ratelimit")), n = B(p(e, "ratelimit-policy")), t = {}, o = n?.name ?? r?.name;
  o !== void 0 && (t.policy = o);
  let i = [["remaining", r, "r"], ["resetSeconds", r, "t"], ["quota", n, "q"], ["windowSeconds", n, "w"]];
  for (let [u, d, s] of i) {
    let c = re(d?.parameters.get(s));
    c !== void 0 && (t[u] = c);
  }
  return Object.keys(t).length > 0 ? t : void 0;
}
function k(e, r) {
  let n = p(r, "x-moreflow-contract-version");
  return { status: e, requestId: p(r, "x-request-id"), traceId: p(r, "x-trace-id"), contractVersion: n !== void 0 && /^\d+$/u.test(n) ? Number(n) : void 0, idempotencyReplayed: p(r, "idempotency-replayed") === "true", deprecation: p(r, "deprecation"), sunset: p(r, "sunset"), rateLimit: ne(r) };
}
var te = ["INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND", "ALREADY_EXISTS", "FAILED_PRECONDITION", "ABORTED", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "INTERNAL"];
var oe = "x-moreflow-account-id";
var ie = "x-moreflow-agent-approval";
function se() {
  return C();
}
function de(e) {
  return a(e) && a(e.error) && typeof e.error.code == "string" && typeof e.error.message == "string" && (e.success === false || Object.keys(e).length === 1 && Object.hasOwn(e, "error"));
}
function ae(e) {
  return typeof e == "string" && te.includes(e);
}
function ue(e) {
  return e === 400 || e === 422 ? "INVALID_ARGUMENT" : e === 401 ? "UNAUTHENTICATED" : e === 403 ? "PERMISSION_DENIED" : e === 404 ? "NOT_FOUND" : e === 409 ? "ABORTED" : e === 429 ? "RESOURCE_EXHAUSTED" : e === 502 || e === 503 || e === 504 ? "UNAVAILABLE" : e >= 500 ? "INTERNAL" : "FAILED_PRECONDITION";
}
function l(e, r, n) {
  return { category: e === "ABORTED" ? "ABORTED" : e === "INVALID_RESPONSE" ? "INTERNAL" : e === "UNSAFE_BASE_URL" || e === "NOT_PAGINATED" ? "INVALID_ARGUMENT" : e === "NETWORK_ERROR" || e === "REQUEST_TIMEOUT" ? "UNAVAILABLE" : ue(n ?? 500), code: e, message: r, recovery: null, details: n === void 0 ? {} : { statusCode: n } };
}
function ce(e, r) {
  return a(e) && a(e.error) ? e.error : l("REQUEST_FAILED", "The Moreflow API returned an error without a structured error body.", r);
}
async function fe(e) {
  let r = await e.text();
  if (r.trim().length === 0) return { parsed: false, text: void 0 };
  try {
    return { parsed: true, value: JSON.parse(r) };
  } catch {
    return { parsed: false, text: r };
  }
}
var b = class extends R {
  code;
  recovery;
  operationId;
  error;
  response;
  declaredErrorsForOperation;
  constructor(r) {
    let n = U({ responseBody: { error: r.error }, status: r.status, fallbackMessage: "The Moreflow API request failed", cause: r.cause });
    super({ ...n, responseBody: r.responseBody, retryable: r.error.code === "REQUEST_TIMEOUT" || n.retryable, requestId: n.requestId ?? r.response?.headers.get("x-request-id") ?? void 0 }), this.code = r.error.code;
    let t = r.error.recovery;
    this.recovery = t ? { operation: t.operation, ...t.args !== void 0 ? { args: t.args } : {}, ...t.requiredFields !== void 0 ? { requiredFields: t.requiredFields } : {} } : void 0, this.name = "MoreflowApiError", this.operationId = r.operationId, this.error = r.error, this.response = r.response, this.declaredErrorsForOperation = r.declaredErrors ?? [];
  }
  get category() {
    let r = this.error.category;
    return ae(r) ? r : "INTERNAL";
  }
  get declaredRecovery() {
    return this.recovery ? this.recovery : this.declaredErrorsForOperation.find((r) => r.code === this.code)?.recovery;
  }
  get nextAction() {
    let r = this.error.nextAction;
    return L(r) ? r : this.declaredErrorsForOperation.find((n) => n.code === this.code)?.nextAction;
  }
  get fieldViolations() {
    return N(this.details);
  }
  get recoverability() {
    let r = Reflect.get(this.error, "recoverability");
    return typeof r == "string" ? r : void 0;
  }
  get agentApproval() {
    if (this.code !== "CONFIRMATION_REQUIRED") return;
    let r = (t) => {
      let o = this.details[t];
      return typeof o == "string" && o.length > 0 ? o : void 0;
    }, n = r("approvalToken");
    if (n) return { approvalToken: n, approvalId: r("approvalId"), idempotencyKey: r("idempotencyKey"), state: r("state"), expiresAt: r("expiresAt"), reviewUrl: r("reviewUrl"), reviewPath: r("reviewPath") };
  }
  get retryAfterSeconds() {
    return D(this.response?.headers.get("retry-after"), this.details);
  }
};
var m = "https://api.moreflow.io";
var le = m;
function pe(e) {
  return e.trim().replace(/\/+$/u, "");
}
function ye(e) {
  return e === "localhost" || e === "127.0.0.1" || e === "[::1]" || e.endsWith(".localhost");
}
function me(e) {
  let r;
  try {
    r = new URL(e);
  } catch {
    return `The API base URL is not a URL: ${e}`;
  }
  if (!(r.protocol === "https:" || r.protocol === "http:" && ye(r.hostname))) return `The API base URL must use https (plain http is accepted for localhost only): ${e}`;
}
function ge(e, r) {
  let n = /^mfo_(live|test)_/u.exec(e.trim())?.[1];
  if (n === void 0) return;
  let t;
  try {
    t = new URL(r);
  } catch {
    t = void 0;
  }
  let o = t !== void 0 && t.origin === m, i = t !== void 0 && t.origin === m && (t.pathname === "/" || t.pathname === "") && t.search === "" && t.hash === "";
  if (n === "live" && !i) return `A live API token (mfo_live_\u2026) is sent only to ${m}, not to ${r}. Use a test token (mfo_test_\u2026) for another environment, or set the base URL to ${m}.`;
  if (n === "test" && o) return `A test API token (mfo_test_\u2026) does not work on ${m}. Set the base URL to its environment, such as https://dev-api.moreflow.io, or use a live token (mfo_live_\u2026).`;
}
function Ae(e) {
  let r = e.get("authorization");
  if (r !== null) return /^bearer\s+(.+)$/iu.exec(r.trim())?.[1] ?? r;
}
var Ee = 2;
var he = 500;
var F = 6e4;
function S(e) {
  return typeof e == "string" && e.trim().length > 0 ? e.trim() : void 0;
}
function q(e) {
  if (e === void 0) return Ee;
  if (!Number.isInteger(e) || e < 0) throw new Error("maxRetries must be a non-negative integer.");
  return e;
}
function Re(e, r, n, t) {
  let o = a(r) ? { ...r } : void 0, i = S(n) ?? S(o?.idempotencyKey) ?? S(t) ?? (e ? se() : void 0);
  return o ? (delete o.idempotencyKey, { body: o, idempotencyKey: i }) : { body: r, idempotencyKey: i };
}
function be(e) {
  let r = e.filter((t) => t !== void 0);
  if (r.length <= 1) return r[0];
  if (typeof AbortSignal.any == "function") return AbortSignal.any(r);
  let n = new AbortController();
  for (let t of r) {
    if (t.aborted) {
      n.abort(t.reason);
      break;
    }
    t.addEventListener("abort", () => n.abort(t.reason), { once: true });
  }
  return n.signal;
}
function we(e, r, n) {
  let t = e.retryable;
  if (e.status !== 429 && !(t && n)) return;
  let o = e.retryAfterSeconds;
  if (o !== void 0) {
    let u = o * 1e3;
    return u <= F ? u : void 0;
  }
  let i = Math.min(F, he * 2 ** r);
  return i / 2 + Math.random() * (i / 2);
}
function Ie(e, r) {
  return new Promise((n) => {
    if (r?.aborted) {
      n(false);
      return;
    }
    let t = () => {
      clearTimeout(o), n(false);
    }, o = setTimeout(() => {
      r?.removeEventListener("abort", t), n(true);
    }, e);
    r?.addEventListener("abort", t, { once: true });
  });
}
function xe(e, r) {
  let n = new Headers(e), t = r?.trim();
  return t && n.set("authorization", `Bearer ${t}`), n;
}
var V = class {
  baseUrl;
  token;
  defaultHeaders;
  targetAccountId;
  fetchImpl;
  maxRetries;
  timeoutMs;
  relativeWithCustomFetch;
  constructor(r = {}) {
    let n = r.baseUrl ?? le;
    this.baseUrl = pe(n), this.relativeWithCustomFetch = this.baseUrl === "" && r.fetchImpl !== void 0, this.token = r.token, this.defaultHeaders = new Headers(r.headers), this.targetAccountId = r.targetAccountId?.trim() || void 0;
    let t = r.fetchImpl ?? globalThis.fetch;
    if (!t) throw new Error("The Moreflow API client requires fetchImpl or a global fetch.");
    this.fetchImpl = t.bind(globalThis), this.maxRetries = q(r.maxRetries), this.timeoutMs = r.timeoutMs;
  }
  createError(r) {
    return new b(r);
  }
  async callOperation(r, n, t, o = {}) {
    return (await this.callOperationWithMetadata(r, n, t, o)).body;
  }
  async callOperationWithMetadata(r, n, t, o = {}) {
    let i = new Headers(this.defaultHeaders);
    for (let [A, I] of new Headers(o.headers)) i.set(A, I);
    i.set("accept", "application/json"), i.set("content-type", "application/json");
    let { body: u, idempotencyKey: d } = Re(t.idempotencyRequired, n, o.idempotencyKey, i.get("idempotency-key"));
    d !== void 0 && i.set("idempotency-key", d);
    let s = o.approvalToken?.trim();
    s && i.set(ie, s);
    let c = o.targetAccountId?.trim() || this.targetAccountId;
    c && i.set(oe, c);
    let y = `${this.baseUrl}/operations/${encodeURIComponent(r)}`, g = JSON.stringify(u), w = o.maxRetries === void 0 ? this.maxRetries : q(o.maxRetries), H = o.timeoutMs ?? this.timeoutMs;
    for (let A = 0; ; A += 1) {
      let I = typeof this.token == "function" ? await this.token() : this.token, T = xe(i, I), M = this.credentialRefusal(T);
      if (M !== void 0) throw this.createError({ operationId: r, error: l("UNSAFE_BASE_URL", M), declaredErrors: t.declaredErrors });
      if (o.signal?.aborted) throw this.createError({ operationId: r, error: l("ABORTED", "The request was aborted by the caller."), declaredErrors: t.declaredErrors });
      let $ = { url: y, headers: T, body: g };
      try {
        return await this.send(r, t, $, o.signal, H);
      } catch (E) {
        if (!(E instanceof b) || A >= w) throw E;
        let v = we(E, A, t.replaySafe);
        if (v === void 0) throw E;
        if (!await Ie(v, o.signal)) throw this.createError({ operationId: r, error: l("ABORTED", "The request was aborted before its retry."), cause: E, declaredErrors: t.declaredErrors });
      }
    }
  }
  async *iterateOperationPagesWithMetadata(r, n, t, o = {}) {
    yield* _(r, n, (i) => this.callOperationWithMetadata(r, i, t, o), (i) => this.createError({ operationId: r, status: i.status, error: l(i.code, i.message, i.status), responseBody: i.body, declaredErrors: t.declaredErrors }));
  }
  async *iterateOperationPages(r, n, t, o = {}) {
    for await (let i of this.iterateOperationPagesWithMetadata(r, n, t, o)) yield i.body;
  }
  async *iterateOperation(r, n, t, o = {}) {
    for await (let i of this.iterateOperationPages(r, n, t, o)) yield* i.items;
  }
  credentialRefusal(r) {
    let n = Ae(r);
    if (n !== void 0) {
      if (!this.relativeWithCustomFetch) {
        let t = me(this.baseUrl);
        if (t !== void 0) return t;
      }
      return ge(n, this.baseUrl);
    }
  }
  async send(r, n, t, o, i) {
    let u = i === void 0 ? void 0 : AbortSignal.timeout(i), d = be([o, u]), s, c;
    try {
      s = await this.fetchImpl(t.url, { method: "POST", headers: t.headers, body: t.body, ...d ? { signal: d } : {} }), c = await fe(s);
    } catch (g) {
      let w = o?.aborted ? l("ABORTED", "The request was aborted by the caller.") : u?.aborted ? l("REQUEST_TIMEOUT", `The Moreflow API did not respond within ${String(i)} ms.`) : l("NETWORK_ERROR", g instanceof Error ? g.message : "The Moreflow API request failed before a response was received.");
      throw this.createError({ operationId: r, error: w, cause: g, declaredErrors: n.declaredErrors });
    }
    if (s.ok && !c.parsed) throw this.createError({ operationId: r, status: s.status, error: l("INVALID_RESPONSE", `The server answered HTTP ${String(s.status)} with ${c.text === void 0 ? "an empty body" : "a body that is not JSON"}, so it is not the Moreflow API. Check the base URL, and whether a proxy or captive portal intercepts the request.`, s.status), response: s, responseBody: c.text, declaredErrors: n.declaredErrors });
    let y = c.parsed ? c.value : void 0;
    if (!s.ok || de(y)) throw this.createError({ operationId: r, status: s.status, error: ce(y, s.status), response: s, responseBody: y, declaredErrors: n.declaredErrors });
    return { body: y, metadata: k(s.status, s.headers) };
  }
};

// src/io.ts
var exitCodes = {
  ok: 0,
  internal: 1,
  usage: 2,
  unauthenticated: 3,
  permissionDenied: 4,
  notFound: 5,
  invalidArgument: 6,
  failedPrecondition: 7,
  conflict: 8,
  resourceExhausted: 9,
  unavailable: 10
};

// src/suggested-command.ts
function shellQuote(text2) {
  return `'${text2.replaceAll("'", "'\\''")}'`;
}
function targetFlags(target) {
  const flags = [];
  if (target.profile !== void 0) flags.push(`--profile ${shellQuote(target.profile)}`);
  if (target.account !== void 0) flags.push(`--account ${shellQuote(target.account)}`);
  if (target.baseUrl !== void 0) flags.push(`--base-url ${shellQuote(target.baseUrl)}`);
  return flags.map((flag) => ` ${flag}`).join("");
}
function describeCommand(operationId, target) {
  return `moreflow describe ${operationId}${targetFlags(target)}`;
}
function callCommand(operationId, input, target) {
  if (operationId === "operations.discovery.get" && typeof input.id === "string") {
    return describeCommand(input.id, target);
  }
  const json = Object.keys(input).length > 0 ? ` ${shellQuote(JSON.stringify(input))}` : "";
  return `moreflow call ${operationId}${json}${targetFlags(target)}`;
}

// src/failure-output.ts
var exitCodeByCategory = {
  INVALID_ARGUMENT: exitCodes.invalidArgument,
  UNAUTHENTICATED: exitCodes.unauthenticated,
  PERMISSION_DENIED: exitCodes.permissionDenied,
  NOT_FOUND: exitCodes.notFound,
  ALREADY_EXISTS: exitCodes.conflict,
  FAILED_PRECONDITION: exitCodes.failedPrecondition,
  ABORTED: exitCodes.conflict,
  RESOURCE_EXHAUSTED: exitCodes.resourceExhausted,
  UNAVAILABLE: exitCodes.unavailable,
  INTERNAL: exitCodes.internal
};
function confirmationHint(error, call) {
  const repeat = `${callCommand(call.operationId, call.input, call.target)} --idempotency-key ${call.idempotencyKey ?? "<key>"}`;
  const approval = error.agentApproval;
  if (approval) {
    const where = approval.reviewUrl ?? approval.reviewPath ?? "Moreflow";
    return `This write waits for the approval of the person who connected this agent. Ask them to approve it at ${where}, then run: ${repeat} --approval-token ${approval.approvalToken}`;
  }
  return `This write needs the explicit approval of the person you act for. Describe the exact change to them, and only after they approve run: ${repeat} --confirm`;
}
function hintFor(error, call) {
  if (error.code === "CONFIRMATION_REQUIRED") return confirmationHint(error, call);
  if (error.category === "UNAUTHENTICATED" && call.oauthProfile !== void 0) {
    return `The browser login of profile ${call.oauthProfile} is no longer accepted. Run moreflow auth login --profile ${call.oauthProfile}.`;
  }
  if (error.category === "UNAUTHENTICATED" && !call.hasToken) {
    return "No credential is configured. Run moreflow auth login to sign in through the browser, or moreflow auth login --with-token (or MOREFLOW_API_TOKEN) with an API token from Settings > Integrations > API tokens.";
  }
  const missing = error.recovery?.requiredFields ?? [];
  if (missing.length > 0 && error.recovery) {
    return `Add ${missing.join(", ")} to the input of the next command. ${describeCommand(error.recovery.operation, call.target)} shows what each field takes.`;
  }
  if (error.retryable && call.idempotencyKey) {
    return `The outcome may be unknown. Repeat the same command with --idempotency-key ${call.idempotencyKey} so a write that already ran is replayed, not run twice.`;
  }
  return error.nextAction?.instruction;
}
function apiFailureReport(error, call) {
  const recovery = error.code === "CONFIRMATION_REQUIRED" ? void 0 : error.recovery;
  const hint = hintFor(error, call);
  return {
    exitCode: exitCodeByCategory[error.category],
    body: {
      // The API's own error, with the category the exit code was picked from.
      error: { ...error.error, category: error.category },
      operationId: call.operationId,
      ...error.status !== void 0 ? { status: error.status } : {},
      // The API error usually carries its request id; repeat it only when it came from the response header alone.
      ...error.requestId !== void 0 && error.error.requestId === void 0 ? { requestId: error.requestId } : {},
      ...call.idempotencyKey !== void 0 ? { idempotencyKey: call.idempotencyKey } : {},
      ...recovery ? { next: callCommand(recovery.operation, recovery.args ?? {}, call.target) } : {},
      ...hint !== void 0 ? { hint } : {}
    }
  };
}
function cliFailure(error, rest = {}) {
  return { exitCode: exitCodeByCategory[error.category], body: { error, ...rest } };
}
function usageFailureReport(error) {
  return {
    // A wrong command line keeps its own exit code, apart from an API's INVALID_ARGUMENT.
    exitCode: exitCodes.usage,
    body: { error: { code: "CLI_USAGE", category: "INVALID_ARGUMENT", message: error.message }, next: error.helpCommand }
  };
}
function oauthFailureReport(error) {
  return cliFailure({
    code: `OAUTH_${error.code.toUpperCase()}`,
    category: error.code === "network_error" ? "UNAVAILABLE" : "UNAUTHENTICATED",
    message: error.message
  });
}
function cancelledFailureReport(error) {
  return cliFailure({ code: "CLI_CANCELLED", category: "ABORTED", message: error.message });
}
function unexpectedFailureReport(error) {
  return cliFailure({ code: "CLI_INTERNAL", category: "INTERNAL", message: error instanceof Error ? error.message : String(error) });
}
var approvalEndCategory = {
  APPROVAL_WAIT_TIMEOUT: "FAILED_PRECONDITION",
  APPROVAL_REJECTED: "PERMISSION_DENIED",
  APPROVAL_EXPIRED: "FAILED_PRECONDITION"
};
function approvalWaitFailureReport(end2) {
  const { approvalId, approvalToken, reviewUrl } = end2.approval;
  const resume = `${callCommand(end2.operationId, end2.input, end2.target)} --idempotency-key ${end2.idempotencyKey}`;
  return cliFailure(
    {
      code: end2.code,
      category: approvalEndCategory[end2.code],
      message: end2.message,
      details: { approvalId, approvalToken, ...reviewUrl !== void 0 ? { reviewUrl } : {} }
    },
    {
      operationId: end2.operationId,
      idempotencyKey: end2.idempotencyKey,
      ...end2.code === "APPROVAL_WAIT_TIMEOUT" ? {
        hint: `To keep waiting on the same approval, run: ${resume} --wait-for-approval. Once it is approved, ${resume} --approval-token ${approvalToken} runs it without a new approval.`
      } : {}
    }
  );
}

// src/operations-api.ts
var defaultTimeoutMs = 6e4;
var catalogFreePolicy = { idempotencyRequired: true, replaySafe: true, declaredErrors: [] };
var readOnlyPolicy = { idempotencyRequired: false, replaySafe: true, declaredErrors: [] };
var OperationsApi = class {
  transport;
  constructor(io, connection, settings) {
    this.transport = new V({
      baseUrl: connection.baseUrl,
      ...connection.token !== void 0 ? { token: connection.token } : {},
      headers: { "user-agent": `moreflow-cli/${settings.cliVersion}` },
      fetchImpl: io.fetch,
      timeoutMs: settings.timeoutMs ?? defaultTimeoutMs,
      ...settings.targetAccountId !== void 0 ? { targetAccountId: settings.targetAccountId } : {},
      ...settings.maxRetries !== void 0 ? { maxRetries: settings.maxRetries } : {}
    });
  }
  async call(operationId, input, options = {}) {
    return this.transport.callOperationWithMetadata(
      operationId,
      input,
      options.readOnly === true ? readOnlyPolicy : catalogFreePolicy,
      {
        ...options.idempotencyKey !== void 0 ? { idempotencyKey: options.idempotencyKey } : {},
        approvalToken: options.approvalToken
      }
    );
  }
  /** Every page of a cursor operation with its metadata; cursor pages are reads, sent without an idempotency key. */
  iteratePages(operationId, input) {
    return this.transport.iterateOperationPagesWithMetadata(operationId, input, readOnlyPolicy);
  }
  /** Every item of a cursor operation across all pages. */
  iterate(operationId, input) {
    return this.transport.iterateOperation(operationId, input, readOnlyPolicy);
  }
};

// src/command-context.ts
var ReportedApiFailure = class extends Error {
  report;
  constructor(report, cause) {
    super("The Moreflow API call failed.", { cause });
    this.name = "ReportedApiFailure";
    this.report = report;
  }
};
var CommandContext = class {
  io;
  connection;
  /** The target flags passed on the command line, repeated in every suggested command. */
  target;
  api;
  constructor(io, connection, settings, target = {}) {
    this.io = io;
    this.connection = connection;
    this.target = target;
    this.api = new OperationsApi(io, connection, settings);
  }
  /**
   * Calls one operation. A failure is reported against `reportedInput`, the
   * input as the caller wrote it, so the suggested command repeats it exactly.
   */
  async call(operationId, input, options = {}, reportedInput = input) {
    try {
      return await this.api.call(operationId, input, options);
    } catch (error) {
      throw this.reported(error, operationId, reportedInput, options);
    }
  }
  /** Every page of a cursor operation with its metadata; a failure is reported like `call`'s. */
  async *iteratePages(operationId, input) {
    try {
      yield* this.api.iteratePages(operationId, input);
    } catch (error) {
      throw this.reported(error, operationId, input);
    }
  }
  /** Every item of a cursor operation across all pages; a failure is reported like `call`'s. */
  async *iterate(operationId, input) {
    try {
      yield* this.api.iterate(operationId, input);
    } catch (error) {
      throw this.reported(error, operationId, input);
    }
  }
  reported(error, operationId, reportedInput, options = {}) {
    if (!(error instanceof b)) return error;
    return new ReportedApiFailure(
      apiFailureReport(error, {
        operationId,
        input: reportedInput,
        idempotencyKey: options.idempotencyKey,
        hasToken: this.connection.token !== void 0,
        oauthProfile: this.connection.tokenSource === "oauth_profile" ? this.connection.profile : void 0,
        target: this.target
      }),
      error
    );
  }
};

// src/meta-operations.ts
async function callMetaOperation(context, operationId, input) {
  const result = await context.call(operationId, input, { readOnly: true });
  return { ...result, body: result.body };
}
async function callMetaMutation(context, operationId, input, options = {}) {
  const result = await context.call(operationId, input, options);
  return { ...result, body: result.body };
}

// src/commands/approval-wait.ts
var defaultApprovalTimeoutSeconds = 900;
var maxApprovalTimeoutSeconds = 3600;
var firstPollMs = 1e3;
var pollStepMs = 1e3;
var maxPollMs = 4e3;
var ApprovalWaitStopped = class extends Error {
  /** Everything the report needs to resume or explain the wait. */
  end;
  constructor(end2) {
    super(end2.message);
    this.name = "ApprovalWaitStopped";
    this.end = end2;
  }
};
async function waitForApprovalDecision(context, approval, timeoutSeconds) {
  const deadline = context.io.now() + timeoutSeconds * 1e3;
  const where = approval.reviewUrl ?? approval.reviewPath ?? "Moreflow";
  context.io.err({
    type: "notice",
    code: "APPROVAL_WAITING",
    message: `Waiting up to ${timeoutSeconds}s for the person who connected this agent to approve it at ${where}.`,
    approvalId: approval.approvalId
  });
  let delay = firstPollMs;
  for (; ; ) {
    const remaining = deadline - context.io.now();
    if (remaining <= 0) {
      return {
        kind: "stopped",
        code: "APPROVAL_WAIT_TIMEOUT",
        message: `The approval was not decided within ${timeoutSeconds}s. Run the command in hint to keep waiting on the same approval, or ask the person to review it at ${where}.`
      };
    }
    await context.io.sleep(Math.min(delay, remaining));
    delay = Math.min(delay + pollStepMs, maxPollMs);
    const { body } = await callMetaOperation(context, "agent.approvals.get", { approvalId: approval.approvalId });
    const status3 = body?.status;
    if (status3 === "approved") return { kind: "approved" };
    if (status3 === "rejected") {
      return {
        kind: "stopped",
        code: "APPROVAL_REJECTED",
        message: "The person who connected this agent rejected this action. Do not retry it; ask them what to change."
      };
    }
    if (status3 === "expired") {
      return {
        kind: "stopped",
        code: "APPROVAL_EXPIRED",
        message: "The approval expired before it was used. Run the command again without --idempotency-key to request a new approval."
      };
    }
  }
}

// ../../node_modules/@moreflow/types/domain/uuid.ts
var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

// src/usage-error.ts
var CliUsageError = class extends Error {
  helpCommand;
  constructor(message, helpCommand = "moreflow --help") {
    super(message);
    this.name = "CliUsageError";
    this.helpCommand = helpCommand;
  }
};

// src/profiles.ts
var storeVersion = 1;
var profileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
var defaultProfileName = "default";
function checkedProfileName(name) {
  if (!profileNamePattern.test(name)) {
    throw new CliUsageError(
      `A profile name is 1 to 64 letters, digits, dots, dashes or underscores and starts with a letter or digit, got ${name}.`,
      "moreflow auth --help"
    );
  }
  return name;
}
function profileStorePath(io) {
  const separator = io.platform === "win32" ? "\\" : "/";
  const configHome = io.env.XDG_CONFIG_HOME?.trim() || io.platform === "win32" && io.env.APPDATA?.trim() || [io.homeDir, ".config"].join(separator);
  return [configHome, "moreflow", "config.json"].join(separator);
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function oauthCredential(value) {
  if (!isRecord(value)) return void 0;
  const { grant, issuer, oauthClientId, tokenEndpoint, revocationEndpoint, accessToken, refreshToken, expiresAt, scope } = value;
  if (typeof issuer !== "string" || typeof oauthClientId !== "string" || typeof tokenEndpoint !== "string" || typeof accessToken !== "string" || typeof refreshToken !== "string" || typeof expiresAt !== "number") {
    return void 0;
  }
  return {
    // Logins saved before the grant was recorded came from the browser, the only grant the CLI had then.
    grant: grant === "device_code" ? "device_code" : "authorization_code",
    issuer,
    oauthClientId,
    tokenEndpoint,
    ...typeof revocationEndpoint === "string" ? { revocationEndpoint } : {},
    accessToken,
    refreshToken,
    expiresAt,
    scope: typeof scope === "string" ? scope : ""
  };
}
function sandboxMetadata(value) {
  if (!isRecord(value)) return void 0;
  const { kind, sandboxAccountId, accountSlug, locale, expiresAt, idleExpiresAt, mcpUrl, platformMcpUrl, signupUrl } = value;
  if (kind !== "agent_trial" || typeof sandboxAccountId !== "string" || typeof accountSlug !== "string" || locale !== "de" && locale !== "en" || typeof expiresAt !== "string" || typeof idleExpiresAt !== "string" || typeof mcpUrl !== "string") {
    return void 0;
  }
  return {
    kind,
    sandboxAccountId,
    accountSlug,
    locale,
    expiresAt,
    idleExpiresAt,
    mcpUrl,
    ...typeof platformMcpUrl === "string" ? { platformMcpUrl } : {},
    ...typeof signupUrl === "string" ? { signupUrl } : {}
  };
}
function sandboxOf(profile) {
  return profile !== void 0 && "token" in profile ? profile.sandbox : void 0;
}
function parseStore(text2, path) {
  let value;
  try {
    value = JSON.parse(text2);
  } catch {
    throw new CliUsageError(`${path} is not valid JSON. Fix or delete it, then run moreflow auth login.`, "moreflow auth --help");
  }
  const profiles = {};
  if (isRecord(value) && isRecord(value.profiles)) {
    for (const [name, entry] of Object.entries(value.profiles)) {
      if (!isRecord(entry) || typeof entry.baseUrl !== "string") continue;
      const account = typeof entry.account === "string" && entry.account.trim() !== "" ? { account: entry.account.trim() } : {};
      const oauth = oauthCredential(entry.oauth);
      if (oauth !== void 0) profiles[name] = { baseUrl: entry.baseUrl, oauth, ...account };
      else if (typeof entry.token === "string") {
        const sandbox = sandboxMetadata(entry.sandbox);
        profiles[name] = { baseUrl: entry.baseUrl, token: entry.token, ...account, ...sandbox !== void 0 ? { sandbox } : {} };
      }
    }
  }
  const active = isRecord(value) && typeof value.activeProfile === "string" ? value.activeProfile : void 0;
  return { activeProfile: active !== void 0 && Object.hasOwn(profiles, active) ? active : void 0, profiles };
}
async function loadProfiles(io) {
  const path = profileStorePath(io);
  let text2;
  try {
    text2 = await io.readFile(path);
  } catch {
    return { activeProfile: void 0, profiles: {} };
  }
  return parseStore(text2, path);
}
async function saveProfiles(io, store) {
  await io.writePrivateFile(
    profileStorePath(io),
    `${JSON.stringify({ version: storeVersion, activeProfile: store.activeProfile ?? null, profiles: store.profiles }, null, 2)}
`
  );
}
async function updateProfiles(io, change) {
  return io.withFileLock(profileStorePath(io), async () => {
    const changed = await change(await loadProfiles(io));
    await saveProfiles(io, changed);
    return changed;
  });
}

// src/oauth/authorization-server.ts
var requestTimeoutMs = 15e3;
var OAuthError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
};
var deviceCodeGrantType = "urn:ietf:params:oauth:grant-type:device_code";
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringOf(record, key) {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function stringsOf(record, key) {
  const value = record[key];
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}
async function readJson(response) {
  const body = await response.json().catch(() => void 0);
  return isRecord2(body) ? body : {};
}
async function request(io, url, init = {}) {
  try {
    return await io.fetch(url, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch (cause) {
    throw new OAuthError("network_error", `Could not reach ${url}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
var transientStatuses = /* @__PURE__ */ new Set([429, 502, 503, 504]);
var transientAttempts = 3;
var transientBaseDelayMs = 500;
var transientMaxDelayMs = 1e4;
function retryAfterMs(response) {
  const header = response.headers.get("retry-after")?.trim();
  return header && /^\d+$/u.test(header) ? Number(header) * 1e3 : void 0;
}
async function requestRetryingTransient(io, url, init = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await request(io, url, init);
    if (!transientStatuses.has(response.status) || attempt >= transientAttempts - 1) return response;
    await response.body?.cancel();
    await io.sleep(Math.min(retryAfterMs(response) ?? transientBaseDelayMs * 2 ** attempt, transientMaxDelayMs));
  }
}
async function metadata(io, url) {
  const response = await requestRetryingTransient(io, url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new OAuthError("discovery_failed", `${url} answered HTTP ${response.status}.`);
  return readJson(response);
}
function required(record, key, document) {
  const value = stringOf(record, key);
  if (value === void 0) throw new OAuthError("discovery_failed", `${document} has no ${key}.`);
  return value;
}
function onIssuer(endpoint, issuer) {
  if (new URL(endpoint).origin !== new URL(issuer).origin) {
    throw new OAuthError("discovery_failed", `The OAuth endpoint ${endpoint} is not on the issuer ${issuer}.`);
  }
  return endpoint;
}
async function discoverAuthorizationServer(io, baseUrl) {
  const resourceDocument = `${baseUrl}/.well-known/oauth-protected-resource`;
  const protectedResource = await metadata(io, resourceDocument);
  const resource = required(protectedResource, "resource", resourceDocument);
  const issuer = stringsOf(protectedResource, "authorization_servers")[0];
  if (issuer === void 0) throw new OAuthError("discovery_failed", `${resourceDocument} names no authorization server.`);
  if (new URL(issuer).origin !== new URL(baseUrl).origin) {
    throw new OAuthError("discovery_failed", `${baseUrl} delegates login to ${issuer}, which is not the API itself.`);
  }
  const serverDocument = `${issuer.replace(/\/+$/u, "")}/.well-known/oauth-authorization-server`;
  const server = await metadata(io, serverDocument);
  if (required(server, "issuer", serverDocument) !== issuer) {
    throw new OAuthError("discovery_failed", `${serverDocument} names a different issuer than ${issuer}.`);
  }
  if (!stringsOf(server, "code_challenge_methods_supported").includes("S256")) {
    throw new OAuthError("discovery_failed", `${issuer} does not support PKCE with S256.`);
  }
  if (!stringsOf(server, "token_endpoint_auth_methods_supported").includes("none")) {
    throw new OAuthError("discovery_failed", `${issuer} does not accept public clients.`);
  }
  const revocationEndpoint = stringOf(server, "revocation_endpoint");
  const deviceAuthorizationEndpoint = stringOf(server, "device_authorization_endpoint");
  return {
    issuer,
    authorizationEndpoint: onIssuer(required(server, "authorization_endpoint", serverDocument), issuer),
    deviceAuthorizationEndpoint: deviceAuthorizationEndpoint !== void 0 ? onIssuer(deviceAuthorizationEndpoint, issuer) : void 0,
    tokenEndpoint: onIssuer(required(server, "token_endpoint", serverDocument), issuer),
    registrationEndpoint: onIssuer(required(server, "registration_endpoint", serverDocument), issuer),
    revocationEndpoint: revocationEndpoint !== void 0 ? onIssuer(revocationEndpoint, issuer) : void 0,
    grantTypesSupported: stringsOf(server, "grant_types_supported"),
    scopes: stringsOf(server, "scopes_supported"),
    resource
  };
}
async function registerClient(io, server, cliVersion) {
  const response = await request(io, server.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Moreflow CLI",
      software_id: "@moreflow/cli",
      software_version: cliVersion,
      redirect_uris: ["http://127.0.0.1/callback"],
      // Without it the server registers a confidential client and expects a secret.
      token_endpoint_auth_method: "none",
      application_type: "native",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"]
    })
  });
  const body = await readJson(response);
  const oauthClientId = stringOf(body, "client_id");
  if (!response.ok || oauthClientId === void 0) {
    throw new OAuthError(
      stringOf(body, "error") ?? "registration_failed",
      stringOf(body, "error_description") ?? `Client registration answered HTTP ${response.status}.`
    );
  }
  return oauthClientId;
}
async function registerDeviceClient(io, server, cliVersion) {
  const response = await request(io, server.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Moreflow CLI",
      software_id: "@moreflow/cli",
      software_version: cliVersion,
      token_endpoint_auth_method: "none",
      application_type: "native",
      grant_types: [deviceCodeGrantType, "refresh_token"]
    })
  });
  const body = await readJson(response);
  const oauthClientId = stringOf(body, "client_id");
  if (!response.ok || oauthClientId === void 0) {
    throw new OAuthError(
      stringOf(body, "error") ?? "registration_failed",
      stringOf(body, "error_description") ?? `Client registration answered HTTP ${response.status}.`
    );
  }
  return oauthClientId;
}
async function requestDeviceAuthorization(io, server, input) {
  if (server.deviceAuthorizationEndpoint === void 0) {
    throw new OAuthError("unsupported_grant_type", `${server.issuer} does not advertise a device authorization endpoint.`);
  }
  const response = await request(io, server.deviceAuthorizationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      client_id: input.oauthClientId,
      scope: input.scope,
      resource: server.resource
    }).toString()
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new OAuthError(
      stringOf(body, "error") ?? "device_authorization_failed",
      stringOf(body, "error_description") ?? `The device authorization endpoint answered HTTP ${response.status}.`
    );
  }
  const deviceCode = stringOf(body, "device_code");
  const userCode = stringOf(body, "user_code");
  const verificationUri = stringOf(body, "verification_uri");
  const expiresIn = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : void 0;
  const interval = typeof body.interval === "number" && body.interval > 0 ? body.interval : 5;
  if (deviceCode === void 0 || userCode === void 0 || verificationUri === void 0 || expiresIn === void 0) {
    throw new OAuthError(
      "device_authorization_failed",
      "The device authorization endpoint returned an incomplete response."
    );
  }
  const verificationUriComplete = stringOf(body, "verification_uri_complete");
  return {
    deviceCode,
    userCode,
    verificationUri: browserUrl(verificationUri, "verification_uri"),
    verificationUriComplete: verificationUriComplete !== void 0 ? browserUrl(verificationUriComplete, "verification_uri_complete") : void 0,
    expiresIn,
    interval
  };
}
function browserUrl(value, field) {
  let protocol;
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new OAuthError("device_authorization_failed", `The device authorization endpoint returned a ${field} that is not a URL.`);
  }
  if (protocol !== "https:" && protocol !== "http:") {
    throw new OAuthError("device_authorization_failed", `The device authorization endpoint returned a ${field} that is not an http(s) URL.`);
  }
  return value;
}
function pollDeviceToken(io, server, input) {
  return tokenRequest(io, server.tokenEndpoint, {
    grant_type: deviceCodeGrantType,
    client_id: input.oauthClientId,
    device_code: input.deviceCode
  });
}
async function tokenRequest(io, tokenEndpoint, parameters) {
  const response = await requestRetryingTransient(io, tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(parameters).toString()
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new OAuthError(
      stringOf(body, "error") ?? "token_request_failed",
      stringOf(body, "error_description") ?? `The token endpoint answered HTTP ${response.status}.`
    );
  }
  const accessToken = stringOf(body, "access_token");
  const refreshToken = stringOf(body, "refresh_token");
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : void 0;
  if (accessToken === void 0 || refreshToken === void 0 || expiresIn === void 0) {
    throw new OAuthError(
      "token_request_failed",
      "The token endpoint did not return an access token with a lifetime and a refresh token; the grant needs offline_access."
    );
  }
  return { accessToken, refreshToken, expiresAt: io.now() + expiresIn * 1e3, scope: stringOf(body, "scope") ?? "" };
}
function exchangeAuthorizationCode(io, server, input) {
  return tokenRequest(io, server.tokenEndpoint, {
    grant_type: "authorization_code",
    client_id: input.oauthClientId,
    code: input.code,
    code_verifier: input.codeVerifier,
    // Must be the exact URI of the authorization request, port included.
    redirect_uri: input.redirectUri
  });
}
function refreshTokens(io, input) {
  return tokenRequest(io, input.tokenEndpoint, {
    grant_type: "refresh_token",
    client_id: input.oauthClientId,
    refresh_token: input.refreshToken
  });
}
async function revokeRefreshToken(io, input) {
  const response = await request(io, input.revocationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token: input.refreshToken,
      token_type_hint: "refresh_token",
      client_id: input.oauthClientId
    }).toString()
  });
  return response.ok;
}

// src/oauth/session.ts
var refreshMarginMs = 6e4;
function isFresh(io, credential) {
  return credential.expiresAt - io.now() > refreshMarginMs;
}
function oauthOf(profile) {
  return profile !== void 0 && "oauth" in profile ? profile.oauth : void 0;
}
async function createOAuthTokenProvider(io, profileName, credential) {
  let current = await freshCredential(io, profileName, credential);
  return async () => {
    if (!isFresh(io, current)) current = await freshCredential(io, profileName, current);
    return current.accessToken;
  };
}
async function freshCredential(io, profileName, credential) {
  if (isFresh(io, credential)) return credential;
  let fresh = credential;
  await updateProfiles(io, async (store) => {
    const profile = store.profiles[profileName];
    const current = oauthOf(profile);
    if (profile === void 0 || current === void 0) {
      throw new OAuthError("login_required", `Profile ${profileName} is no longer logged in. Run moreflow auth login --profile ${profileName}.`);
    }
    if (isFresh(io, current)) {
      fresh = current;
      return store;
    }
    let tokens;
    try {
      tokens = await refreshTokens(io, current).catch((error) => {
        if (error instanceof OAuthError && error.code === "network_error") return refreshTokens(io, current);
        throw error;
      });
    } catch (error) {
      if (error instanceof OAuthError && error.code === "invalid_grant") {
        throw new OAuthError(
          "login_required",
          `The login of profile ${profileName} has expired or was revoked. Run moreflow auth login --profile ${profileName}.`
        );
      }
      throw error;
    }
    fresh = { ...current, ...tokens };
    return { ...store, profiles: { ...store.profiles, [profileName]: { ...profile, oauth: fresh } } };
  });
  return fresh;
}

// src/connection.ts
var accountHelp = "moreflow auth --help";
function checkedAccountId(account, source, recovery) {
  if (!isUuid(account)) {
    throw new CliUsageError(`${source} must be an account UUID such as 3f2c8a1e-5b7d-4c9a-8e21-6d0f4b2a9c17, got ${account}. ${recovery}`, accountHelp);
  }
  return account;
}
function checkedAccountFlag(value) {
  if (value === void 0) return void 0;
  const account = value.trim();
  if (account === "") throw new CliUsageError("--account needs an account id.", accountHelp);
  return checkedAccountId(account, "--account", "Pass the UUID of the client account.");
}
function resolveTargetAccount(io, flag, saved) {
  const fromFlag = checkedAccountFlag(flag);
  if (fromFlag !== void 0) return { id: fromFlag, source: "flag" };
  const fromEnv = io.env.MOREFLOW_ACCOUNT_ID?.trim();
  if (fromEnv) return { id: checkedAccountId(fromEnv, "MOREFLOW_ACCOUNT_ID", "Set it to the UUID of the client account, or unset it."), source: "env" };
  const fromProfile = saved !== void 0 ? checkedSavedAccount(saved) : void 0;
  return fromProfile !== void 0 ? { id: fromProfile, source: "profile" } : void 0;
}
function checkedSavedAccount(saved) {
  if (saved.account === void 0) return void 0;
  return checkedAccountId(
    saved.account,
    `The saved account of profile ${saved.profile}`,
    `Run moreflow auth use ${saved.profile} --account <accountId>, or moreflow auth use ${saved.profile} --clear-account.`
  );
}
function checkedBaseUrl(value) {
  const reason = me(value);
  if (reason !== void 0) throw new CliUsageError(reason);
  return pe(value);
}
function checkTokenEnvironment(token, baseUrl) {
  const reason = ge(token, baseUrl);
  if (reason !== void 0) throw new CliUsageError(reason);
}
function checkedConnection(connection) {
  const baseUrl = checkedBaseUrl(connection.baseUrl);
  if (typeof connection.token === "string") checkTokenEnvironment(connection.token, baseUrl);
  return { ...connection, baseUrl };
}
async function resolveConnection(io, options) {
  const environmentToken = io.env.MOREFLOW_API_TOKEN?.trim() || void 0;
  const explicitBaseUrl = options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || void 0);
  if (options.profile === void 0 && environmentToken !== void 0) {
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? m,
      token: environmentToken,
      profile: void 0,
      tokenSource: "environment",
      targetAccount: resolveTargetAccount(io, options.account)
    });
  }
  const store = await loadProfiles(io);
  const requested = options.profile ?? (io.env.MOREFLOW_PROFILE?.trim() || void 0);
  const name = requested !== void 0 ? checkedProfileName(requested) : store.activeProfile;
  const profile = name !== void 0 ? store.profiles[name] : void 0;
  if (requested !== void 0 && profile === void 0) {
    throw new CliUsageError(`There is no profile ${requested}. Run moreflow auth status to list the profiles.`, "moreflow auth --help");
  }
  if (name === void 0 || profile === void 0) {
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? m,
      token: void 0,
      profile: void 0,
      tokenSource: "none",
      targetAccount: resolveTargetAccount(io, options.account)
    });
  }
  const targetAccount = resolveTargetAccount(io, options.account, { profile: name, account: profile.account });
  if ("oauth" in profile) {
    const baseUrl = checkedBaseUrl(profile.baseUrl);
    if (explicitBaseUrl !== void 0 && checkedBaseUrl(explicitBaseUrl) !== baseUrl) {
      throw new CliUsageError(
        `Profile ${name} is a browser login at ${baseUrl}; its tokens are not sent to ${explicitBaseUrl}. Log in to that API with its own profile.`,
        "moreflow auth --help"
      );
    }
    const token = await createOAuthTokenProvider(io, name, profile.oauth);
    return { baseUrl, token, profile: name, tokenSource: "oauth_profile", targetAccount };
  }
  return checkedConnection({
    baseUrl: explicitBaseUrl ?? profile.baseUrl,
    token: profile.token,
    profile: name,
    tokenSource: "profile",
    targetAccount
  });
}

// src/oauth/browser-login.ts
import { createHash, randomBytes } from "node:crypto";
var authorizationTimeoutMs = 5 * 6e4;
function randomToken() {
  return randomBytes(32).toString("base64url");
}
function timeout() {
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new OAuthError("authorization_timeout", "No authorization arrived within five minutes. Run the login again.")),
      authorizationTimeoutMs
    );
  });
  return { expired, cancel: () => clearTimeout(timer) };
}
async function loginWithBrowser(io, baseUrl, options) {
  const server = await discoverAuthorizationServer(io, baseUrl);
  const oauthClientId = await registerClient(io, server, options.cliVersion);
  const state = randomToken();
  const codeVerifier = randomToken();
  const listener = await io.listenForCallback();
  const deadline = timeout();
  try {
    const authorizationUrl = new URL(server.authorizationEndpoint);
    authorizationUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: oauthClientId,
      redirect_uri: listener.redirectUri,
      // offline_access is what makes the server issue a refresh token.
      scope: [.../* @__PURE__ */ new Set([...server.scopes, "offline_access"])].join(" "),
      resource: server.resource,
      state,
      code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
      code_challenge_method: "S256"
    }).toString();
    io.err({
      type: "notice",
      code: "OAUTH_AUTHORIZE",
      message: "Open this URL in a browser, sign in to Moreflow and approve the connection.",
      url: authorizationUrl.toString()
    });
    await io.openBrowser(authorizationUrl.toString());
    const callback = await Promise.race([listener.received, deadline.expired]);
    if (callback.get("state") !== state) {
      throw new OAuthError("state_mismatch", "The authorization response does not belong to this login. Run the login again.");
    }
    const issuer = callback.get("iss");
    if (issuer !== null && issuer !== server.issuer) {
      throw new OAuthError("issuer_mismatch", `The authorization response came from ${issuer}, not from ${server.issuer}.`);
    }
    const error = callback.get("error");
    if (error !== null) throw new OAuthError(error, callback.get("error_description") ?? "The authorization was refused.");
    const code = callback.get("code");
    if (code === null) throw new OAuthError("invalid_response", "The authorization response carried no code.");
    const tokens = await exchangeAuthorizationCode(io, server, { oauthClientId, code, codeVerifier, redirectUri: listener.redirectUri });
    return {
      grant: "authorization_code",
      issuer: server.issuer,
      oauthClientId,
      tokenEndpoint: server.tokenEndpoint,
      ...server.revocationEndpoint !== void 0 ? { revocationEndpoint: server.revocationEndpoint } : {},
      ...tokens
    };
  } finally {
    deadline.cancel();
    await listener.close();
  }
}

// src/oauth/device-login.ts
var slowDownIncrementSeconds = 5;
async function loginWithDeviceCode(io, baseUrl, options) {
  const server = await discoverAuthorizationServer(io, baseUrl);
  if (server.deviceAuthorizationEndpoint === void 0 || !server.grantTypesSupported.includes(deviceCodeGrantType)) {
    throw new OAuthError(
      "unsupported_grant_type",
      `${server.issuer} does not support the OAuth device authorization grant (RFC 8628).`
    );
  }
  const oauthClientId = await registerDeviceClient(io, server, options.cliVersion);
  const scope = [.../* @__PURE__ */ new Set([...server.scopes, "offline_access"])].join(" ");
  const authorization = await requestDeviceAuthorization(io, server, { oauthClientId, scope });
  io.err({
    type: "notice",
    code: "OAUTH_DEVICE_AUTHORIZE",
    message: "Open the verification URL in a browser on any device, sign in to Moreflow, check that it shows this code, and approve the connection.",
    userCode: authorization.userCode,
    verificationUri: authorization.verificationUri,
    ...authorization.verificationUriComplete !== void 0 ? { verificationUriComplete: authorization.verificationUriComplete } : {},
    expiresIn: authorization.expiresIn
  });
  let intervalSeconds = authorization.interval;
  const deadlineMs = io.now() + authorization.expiresIn * 1e3;
  while (true) {
    const remainingMs = deadlineMs - io.now();
    if (remainingMs <= 0) {
      throw new OAuthError("expired_token", "The device authorization code expired before it was approved. Run the login again.");
    }
    await io.sleep(Math.min(intervalSeconds * 1e3, remainingMs));
    if (io.now() >= deadlineMs) {
      throw new OAuthError("expired_token", "The device authorization code expired before it was approved. Run the login again.");
    }
    try {
      const tokens = await pollDeviceToken(io, server, {
        oauthClientId,
        deviceCode: authorization.deviceCode
      });
      return {
        grant: "device_code",
        issuer: server.issuer,
        oauthClientId,
        tokenEndpoint: server.tokenEndpoint,
        ...server.revocationEndpoint !== void 0 ? { revocationEndpoint: server.revocationEndpoint } : {},
        ...tokens
      };
    } catch (error) {
      if (error instanceof OAuthError) {
        if (error.code === "authorization_pending" || error.code === "network_error") continue;
        if (error.code === "slow_down") {
          intervalSeconds += slowDownIncrementSeconds;
          continue;
        }
      }
      throw error;
    }
  }
}

// src/commands/sandbox.ts
var help = "moreflow sandbox --help";
var signupCheckoutTool = "moreflow_start_signup_checkout";
var defaultSandboxProfileName = "sandbox";
function createdTrial(trial) {
  return {
    token: trial.apiToken,
    tokenPrefix: trial.tokenPrefix,
    sandbox: {
      kind: trial.kind,
      sandboxAccountId: trial.sandboxAccountId,
      accountSlug: trial.accountSlug,
      locale: trial.locale,
      expiresAt: trial.expiresAt,
      idleExpiresAt: trial.idleExpiresAt,
      mcpUrl: trial.mcpUrl,
      platformMcpUrl: trial.upgrade.platformMcpUrl,
      signupUrl: trial.upgrade.signupUrl
    }
  };
}
function sandboxSummary(sandbox, now) {
  const ends = Date.parse(sandbox.expiresAt);
  return {
    mode: "sandbox",
    disposable: true,
    ...sandbox,
    expired: Number.isFinite(ends) && ends <= now,
    upgrade: { ...sandbox.signupUrl !== void 0 ? { signupUrl: sandbox.signupUrl } : {}, signupCheckoutTool }
  };
}
function checkedLocale(value) {
  if (value === void 0 || value === "en" || value === "de") return value ?? "en";
  throw new CliUsageError(`--locale must be de or en, got ${value}.`, help);
}
async function start(io, options, settings) {
  const name = checkedProfileName(options.profile ?? defaultSandboxProfileName);
  const locale = checkedLocale(options.locale);
  const baseUrl = checkedBaseUrl(options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || m));
  const existing = (await loadProfiles(io)).profiles[name];
  if (existing !== void 0 && sandboxOf(existing) === void 0) {
    throw new CliUsageError(
      `Profile ${name} holds a live credential; a sandbox never replaces it. Pass another --profile.`,
      help
    );
  }
  const anonymous = new CommandContext(io, { baseUrl, token: void 0, profile: void 0, tokenSource: "none" }, settings);
  const { body } = await callMetaMutation(anonymous, "sandbox.agentTrial.create", { locale });
  const trial = createdTrial(body);
  const profile = { baseUrl, token: trial.token, sandbox: trial.sandbox };
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  io.out(
    JSON.stringify({
      profile: name,
      activeProfile: name,
      baseUrl,
      tokenPrefix: trial.tokenPrefix,
      sandbox: sandboxSummary(trial.sandbox, io.now()),
      notes: [
        "A disposable agent trial: it ends 2 hours after creation or after 1 hour without activity, and nothing in it carries over to a real account.",
        "AI calls have a EUR 0 budget in the trial.",
        `The trial token is saved in profile ${name} and never printed. moreflow call and the other commands use it; to connect an MCP client to ${trial.sandbox.mcpUrl}, read the token from that profile in ${profileStorePath(io)}.`,
        `To keep working for real, sign up${trial.sandbox.signupUrl !== void 0 ? ` at ${trial.sandbox.signupUrl}` : ""} or call ${signupCheckoutTool} on the platform MCP.`,
        "End it early with moreflow sandbox end."
      ]
    })
  );
  return exitCodes.ok;
}
async function sandboxProfile(io, requested) {
  const store = await loadProfiles(io);
  const name = requested !== void 0 ? checkedProfileName(requested) : store.activeProfile;
  if (name === void 0) throw new CliUsageError("There is no active profile. Start a trial with moreflow sandbox start.", help);
  const profile = store.profiles[name];
  if (profile === void 0) throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help);
  const sandbox = sandboxOf(profile);
  if (sandbox === void 0 || !("token" in profile)) {
    throw new CliUsageError(
      `Profile ${name} is not a sandbox trial; moreflow sandbox never touches a live credential. Start a trial with moreflow sandbox start.`,
      help
    );
  }
  return { name, profile, sandbox, active: store.activeProfile === name };
}
async function status(io, options) {
  const { name, profile, sandbox, active } = await sandboxProfile(io, options.profile);
  io.out(
    JSON.stringify({
      profile: name,
      active,
      baseUrl: profile.baseUrl,
      sandbox: sandboxSummary(sandbox, io.now())
    })
  );
  return exitCodes.ok;
}
async function end(io, options, settings) {
  const { name, profile, sandbox } = await sandboxProfile(io, options.profile);
  const connection = checkedConnection({ baseUrl: profile.baseUrl, token: profile.token, profile: name, tokenSource: "profile" });
  let alreadyEnded = false;
  try {
    await callMetaMutation(new CommandContext(io, connection, settings), "sandbox.agentTrial.delete", { confirm: true }, { idempotencyKey: crypto.randomUUID() });
  } catch (error) {
    const gone = error instanceof ReportedApiFailure && (error.report.exitCode === exitCodes.unauthenticated || error.report.exitCode === exitCodes.notFound);
    if (!gone) throw error;
    alreadyEnded = true;
  }
  let activeProfile;
  await updateProfiles(io, (store) => {
    const { [name]: _removed, ...profiles } = store.profiles;
    activeProfile = store.activeProfile === name ? void 0 : store.activeProfile;
    return { activeProfile, profiles };
  });
  io.out(
    JSON.stringify({
      removedProfile: name,
      sandboxAccountId: sandbox.sandboxAccountId,
      ended: true,
      alreadyEnded,
      activeProfile: activeProfile ?? null
    })
  );
  return exitCodes.ok;
}
async function runSandbox(io, positionals, options, settings) {
  const [action, ...extra] = positionals;
  if (extra.length > 0) throw new CliUsageError(`moreflow sandbox ${action ?? ""} takes no further arguments.`, help);
  if (options.locale !== void 0 && action !== "start") throw new CliUsageError("--locale applies to moreflow sandbox start only.", help);
  if (options.baseUrl !== void 0 && action !== "start") {
    throw new CliUsageError("--base-url applies to moreflow sandbox start only; a trial stays at the API that created it.", help);
  }
  switch (action) {
    case "start":
      return start(io, options, settings);
    case "status":
      return status(io, options);
    case "end":
      return end(io, options, settings);
    default:
      throw new CliUsageError("Use moreflow sandbox start, status or end.", help);
  }
}

// src/commands/auth.ts
var help2 = "moreflow auth --help";
function accountField(account) {
  return account !== void 0 ? { account } : {};
}
function targetAccountOutput(target) {
  return target ?? null;
}
function tokenPrefix(token) {
  return /^mfo_(?:live|test)_/u.test(token) ? `${token.slice(0, 12)}\u2026` : void 0;
}
async function readToken(io) {
  const token = (io.stdinIsTerminal ? await io.promptSecret("Moreflow API token: ") : await io.readStdin()).trim();
  if (token.length === 0) {
    throw new CliUsageError(
      'No token was given. Type it at the prompt, or pipe it in: printf %s "$MOREFLOW_API_TOKEN" | moreflow auth login --with-token. To sign in through the browser instead, run moreflow auth login.',
      help2
    );
  }
  return token;
}
async function newCredential(io, name, baseUrl, account, options, settings) {
  if (!options.withToken) {
    const oauth = options.noBrowser ? await loginWithDeviceCode(io, baseUrl, { cliVersion: settings.cliVersion }) : await loginWithBrowser(io, baseUrl, { cliVersion: settings.cliVersion });
    return {
      profile: { baseUrl, oauth, ...account },
      connection: { baseUrl, token: oauth.accessToken, profile: name, tokenSource: "oauth_profile" }
    };
  }
  const token = await readToken(io);
  const connection = checkedConnection({ baseUrl, token, profile: name, tokenSource: "profile" });
  return { profile: { baseUrl, token, ...account }, connection };
}
function checkLoginMode(io, options) {
  if (options.withToken && options.noBrowser) {
    throw new CliUsageError("--no-browser applies to the browser login; --with-token saves an API token. Pass one of them.", help2);
  }
  if (!io.stdinIsTerminal && !options.withToken && !options.noBrowser) {
    throw new CliUsageError(
      "moreflow auth login signs in through the browser and needs a terminal. Pipe an API token with moreflow auth login --with-token, or log in on a headless machine with moreflow auth login --no-browser.",
      help2
    );
  }
}
async function loginTarget(io, name, options) {
  if (options.account !== void 0 && options.clearAccount) {
    throw new CliUsageError("Pass either --account or --clear-account, not both.", help2);
  }
  const flagAccount = checkedAccountFlag(options.account);
  const existing = (await loadProfiles(io)).profiles[name];
  if (sandboxOf(existing) !== void 0) {
    throw new CliUsageError(
      `Profile ${name} holds a sandbox trial; a login never replaces it. Pass another --profile, or end the trial with moreflow sandbox end --profile ${name} first.`,
      help2
    );
  }
  const baseUrl = checkedBaseUrl(
    options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || existing?.baseUrl || m)
  );
  if (options.clearAccount) return { baseUrl, targetAccount: void 0 };
  if (flagAccount !== void 0) return { baseUrl, targetAccount: { id: flagAccount, source: "flag" } };
  const saved = checkedSavedAccount({ profile: name, account: existing?.account });
  return { baseUrl, targetAccount: saved !== void 0 ? { id: saved, source: "profile" } : void 0 };
}
async function login(io, options, settings) {
  checkLoginMode(io, options);
  const name = checkedProfileName(options.profile ?? defaultProfileName);
  const { baseUrl, targetAccount } = await loginTarget(io, name, options);
  const { profile, connection } = await newCredential(io, name, baseUrl, accountField(targetAccount?.id), options, settings);
  const verifySettings = { ...settings, ...targetAccount ? { targetAccountId: targetAccount.id } : {} };
  const { body: caller } = await callMetaOperation(
    new CommandContext(io, { ...connection, targetAccount }, verifySettings),
    "operations.caller.get",
    {}
  );
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  io.out(JSON.stringify({ profile: name, baseUrl, account: profile.account ?? null, caller: caller ?? null }));
  return exitCodes.ok;
}
async function status2(io, options) {
  const store = await loadProfiles(io);
  const environmentToken = Boolean(io.env.MOREFLOW_API_TOKEN?.trim());
  const usedProfile = options.profile ?? (environmentToken ? void 0 : io.env.MOREFLOW_PROFILE?.trim() || store.activeProfile);
  const usedAccount = usedProfile !== void 0 ? { profile: usedProfile, account: store.profiles[usedProfile]?.account } : void 0;
  io.out(
    JSON.stringify({
      activeProfile: store.activeProfile ?? null,
      environmentToken,
      targetAccount: targetAccountOutput(resolveTargetAccount(io, options.account, usedAccount)),
      profiles: Object.entries(store.profiles).map(
        ([name, profile]) => "oauth" in profile ? {
          name,
          baseUrl: profile.baseUrl,
          kind: profile.oauth.grant === "device_code" ? "device_code" : "browser_login",
          ...accountField(profile.account)
        } : {
          name,
          baseUrl: profile.baseUrl,
          kind: "api_token",
          ...tokenPrefix(profile.token) !== void 0 ? { tokenPrefix: tokenPrefix(profile.token) } : {},
          ...accountField(profile.account),
          ...profile.sandbox !== void 0 ? { sandbox: sandboxSummary(profile.sandbox, io.now()) } : {}
        }
      ),
      path: profileStorePath(io)
    })
  );
  return exitCodes.ok;
}
async function use(io, name, options) {
  if (name === void 0) throw new CliUsageError("Name the profile: moreflow auth use <profile>.", help2);
  if (options.account !== void 0 && options.clearAccount) {
    throw new CliUsageError("Pass either --account or --clear-account, not both.", help2);
  }
  const account = checkedAccountFlag(options.account);
  let saved;
  await updateProfiles(io, (store) => {
    const current = store.profiles[name];
    if (!Object.hasOwn(store.profiles, name) || current === void 0) {
      throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help2);
    }
    const { account: previous, ...credential } = current;
    const next = options.clearAccount ? void 0 : account ?? previous;
    saved = next;
    return { activeProfile: name, profiles: { ...store.profiles, [name]: { ...credential, ...accountField(next) } } };
  });
  io.out(JSON.stringify({ activeProfile: name, account: saved ?? null }));
  return exitCodes.ok;
}
async function logout(io, options) {
  let removed;
  await updateProfiles(io, (store) => {
    const name2 = options.profile ?? store.activeProfile;
    const profile2 = name2 !== void 0 ? store.profiles[name2] : void 0;
    if (name2 === void 0 || profile2 === void 0) {
      throw new CliUsageError(name2 === void 0 ? "There is no active profile to remove." : `There is no profile ${name2}.`, help2);
    }
    removed = { name: name2, profile: profile2 };
    const { [name2]: _removed, ...profiles } = store.profiles;
    return { activeProfile: store.activeProfile === name2 ? void 0 : store.activeProfile, profiles };
  });
  if (removed === void 0) return exitCodes.internal;
  const { name, profile } = removed;
  if (!("oauth" in profile)) {
    io.out(JSON.stringify({ removedProfile: name }));
    return exitCodes.ok;
  }
  const { revocationEndpoint, oauthClientId, refreshToken } = profile.oauth;
  const revoked = revocationEndpoint !== void 0 && await revokeRefreshToken(io, { revocationEndpoint, oauthClientId, refreshToken }).catch(() => false);
  io.out(JSON.stringify({ removedProfile: name, revoked }));
  return exitCodes.ok;
}
var actionFlags = {
  login: ["--profile", "--base-url", "--account", "--clear-account", "--with-token", "--no-browser"],
  status: ["--profile", "--account"],
  use: ["--account", "--clear-account"],
  logout: ["--profile"]
};
function refuseInapplicableFlags(action, options) {
  const accepted = action !== void 0 ? actionFlags[action] : void 0;
  if (accepted === void 0) return;
  const given = {
    "--profile": options.profile !== void 0,
    "--base-url": options.baseUrl !== void 0,
    "--account": options.account !== void 0,
    "--clear-account": options.clearAccount,
    "--with-token": options.withToken,
    "--no-browser": options.noBrowser
  };
  const refused = Object.keys(given).filter((flag) => given[flag] && !accepted.includes(flag));
  if (refused.length > 0) {
    throw new CliUsageError(`moreflow auth ${action} does not take ${refused.join(", ")}.`, help2);
  }
}
async function runAuth(io, positionals, options, settings) {
  const [action, argument, ...extra] = positionals;
  if (extra.length > 0 || argument !== void 0 && action !== "use") {
    throw new CliUsageError(`moreflow auth ${action ?? ""} takes no further arguments.`.replace("  ", " "), help2);
  }
  refuseInapplicableFlags(action, options);
  switch (action) {
    case "login":
      return login(io, options, settings);
    case "status":
      return status2(io, options);
    case "use":
      return use(io, argument, options);
    case "logout":
      return logout(io, options);
    default:
      throw new CliUsageError("Use moreflow auth login, status, use <profile> or logout.", help2);
  }
}
async function runWhoami(context, positionals) {
  if (positionals.length > 0) throw new CliUsageError("moreflow whoami takes no arguments.", "moreflow whoami --help");
  const { body: caller } = await callMetaOperation(context, "operations.caller.get", {});
  const { profile } = context.connection;
  const sandbox = profile !== void 0 ? sandboxOf((await loadProfiles(context.io)).profiles[profile]) : void 0;
  context.io.out(
    JSON.stringify({
      profile: profile ?? null,
      tokenSource: context.connection.tokenSource,
      baseUrl: context.connection.baseUrl,
      targetAccount: targetAccountOutput(context.connection.targetAccount),
      ...sandbox !== void 0 ? { sandbox: sandboxSummary(sandbox, context.io.now()) } : {},
      caller: caller ?? null
    })
  );
  return exitCodes.ok;
}

// src/cursor-pagination.ts
async function streamEveryItem(context, operationId, input, options) {
  let printed = 0;
  let firstPage = true;
  try {
    for await (const { body, metadata: metadata2 } of context.iteratePages(operationId, input)) {
      if (firstPage) options.onFirstPage?.(metadata2);
      firstPage = false;
      for (const item of body.items) {
        if (options.maxItems !== void 0 && printed >= options.maxItems) return exitCodes.ok;
        context.io.out(JSON.stringify(item));
        printed += 1;
      }
    }
  } catch (error) {
    const notPaginated = error instanceof ReportedApiFailure && error.cause instanceof b && error.cause.code === "NOT_PAGINATED";
    if (notPaginated) {
      throw new CliUsageError(
        `${operationId} does not return pages ({ items, nextCursor }), so --all does not apply. Call it without --all.`,
        options.help
      );
    }
    throw error;
  }
  return exitCodes.ok;
}

// src/operation-input.ts
var inputForms = `Pass the input as one JSON object: inline ('{"limit":5}'), from a file (@input.json) or from stdin (-).`;
function isJsonObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function inputText(argument, io, helpCommand) {
  if (argument === "-") return io.readStdin();
  if (!argument.startsWith("@")) return argument;
  const path = argument.slice(1);
  try {
    return await io.readFile(path);
  } catch (cause) {
    throw new CliUsageError(
      `Cannot read the input file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      helpCommand
    );
  }
}
async function readOperationInput(argument, io, helpCommand) {
  if (argument === void 0) return {};
  const text2 = await inputText(argument, io, helpCommand);
  if (text2.trim().length === 0) return {};
  let value;
  try {
    value = JSON.parse(text2);
  } catch (cause) {
    throw new CliUsageError(
      `The input is not valid JSON (${cause instanceof Error ? cause.message : String(cause)}). ${inputForms}`,
      helpCommand
    );
  }
  if (!isJsonObject(value)) {
    throw new CliUsageError(`The input must be a JSON object. ${inputForms}`, helpCommand);
  }
  return value;
}

// src/commands/call.ts
var help3 = "moreflow call --help";
function noticeDeprecation(context, operationId, metadata2) {
  if (metadata2.deprecation === void 0) return;
  const { sunset } = metadata2;
  context.io.err({
    type: "notice",
    code: "OPERATION_DEPRECATED",
    message: `${operationId} is deprecated${sunset ? ` and stops working on ${sunset}` : ""}.`,
    next: describeCommand(operationId, context.target)
  });
}
function pendingAgentApproval(error) {
  if (!(error instanceof ReportedApiFailure) || !(error.cause instanceof b)) return void 0;
  const approval = error.cause.agentApproval;
  return approval?.approvalId !== void 0 ? { ...approval, approvalId: approval.approvalId } : void 0;
}
async function sendWaitingForApproval(context, send, options, retry) {
  try {
    return await send(options.approvalToken);
  } catch (error) {
    const approval = pendingAgentApproval(error);
    if (!approval) throw error;
    const outcome = await waitForApprovalDecision(
      context,
      approval,
      options.approvalTimeoutSeconds ?? defaultApprovalTimeoutSeconds
    );
    if (outcome.kind === "stopped") {
      throw new ApprovalWaitStopped({ code: outcome.code, message: outcome.message, ...retry, approval, target: context.target });
    }
    return send(approval.approvalToken);
  }
}
async function runCall(context, positionals, options) {
  const [operationId, inputArgument, ...extra] = positionals;
  if (!operationId) throw new CliUsageError("Name the operation to call: moreflow call <operationId> [input].", help3);
  if (extra.length > 0) {
    throw new CliUsageError(
      "moreflow call takes one input argument. Quote the JSON object as a single argument.",
      help3
    );
  }
  const input = await readOperationInput(inputArgument, context.io, help3);
  if (Object.hasOwn(input, "confirm")) {
    throw new CliUsageError(
      "confirm is not an operation input. Pass --confirm, and only after the person you act for approved this exact change.",
      help3
    );
  }
  if (options.all) {
    if (options.confirm || options.approvalToken !== void 0 || options.idempotencyKey !== void 0 || options.waitForApproval) {
      throw new CliUsageError("--all reads every page of a list and cannot be combined with write options.", help3);
    }
    return streamEveryItem(context, operationId, input, {
      maxItems: options.maxItems,
      help: help3,
      onFirstPage: (metadata3) => noticeDeprecation(context, operationId, metadata3)
    });
  }
  if (options.maxItems !== void 0) throw new CliUsageError("--max-items applies only with --all.", help3);
  if (options.waitForApproval && options.approvalToken !== void 0) {
    throw new CliUsageError(
      "--approval-token retries an already-approved write; --wait-for-approval waits for a pending one. Pass one of them.",
      help3
    );
  }
  if (options.approvalTimeoutSeconds !== void 0 && !options.waitForApproval) {
    throw new CliUsageError("--approval-timeout applies only with --wait-for-approval.", help3);
  }
  if (options.approvalTimeoutSeconds !== void 0 && options.approvalTimeoutSeconds > maxApprovalTimeoutSeconds) {
    throw new CliUsageError(`--approval-timeout is at most ${maxApprovalTimeoutSeconds} seconds.`, help3);
  }
  const idempotencyKey = options.idempotencyKey ?? se();
  const send = (approvalToken) => context.call(
    operationId,
    options.confirm ? { ...input, confirm: true } : input,
    { idempotencyKey, ...approvalToken !== void 0 ? { approvalToken } : {} },
    input
  );
  const { body, metadata: metadata2 } = options.waitForApproval ? await sendWaitingForApproval(context, send, options, { operationId, input, idempotencyKey }) : await send(options.approvalToken);
  noticeDeprecation(context, operationId, metadata2);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}

// src/commands/discovery.ts
async function listPages(context, operationId, input, options, help4) {
  const pagedInput = {
    ...input,
    ...options.cursor !== void 0 ? { cursor: options.cursor } : {},
    ...options.limit !== void 0 ? { limit: options.limit } : {}
  };
  if (options.all) return streamEveryItem(context, operationId, pagedInput, { maxItems: options.maxItems, help: help4 });
  if (options.maxItems !== void 0) throw new CliUsageError("--max-items applies only with --all.", help4);
  const { body } = await callMetaOperation(context, operationId, pagedInput);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
async function runFind(context, positionals, options) {
  const query = positionals.join(" ").trim();
  const input = {
    ...query ? { query } : {},
    ...options.module !== void 0 ? { module: options.module } : {}
  };
  return listPages(context, "operations.discovery.list", input, options, "moreflow find --help");
}
async function runModules(context, positionals, options) {
  if (positionals.length > 0) throw new CliUsageError("moreflow modules takes no arguments.", "moreflow modules --help");
  return listPages(context, "operations.modules.list", {}, options, "moreflow modules --help");
}
async function runDescribe(context, positionals, options) {
  const [operationId, ...extra] = positionals;
  if (!operationId || extra.length > 0) {
    throw new CliUsageError("Name one operation: moreflow describe <operationId>.", "moreflow describe --help");
  }
  const { body } = await callMetaOperation(context, "operations.discovery.get", {
    id: operationId,
    ...options.related || options.full ? { level: 2 } : {},
    ...options.full ? { include: ["output_schema", "platform_errors"] } : {}
  });
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}

// src/spec.ts
var cliSpec = {
  binary: "moreflow",
  packageName: "@moreflow/cli",
  tagline: "call the Moreflow operations API from a shell.",
  defaultBaseUrl: "https://api.moreflow.io",
  commands: [
    {
      name: "modules",
      group: "operations",
      synopsis: "moreflow modules",
      summary: "List the operation modules.",
      usage: ["moreflow modules [--limit <n>] [--cursor <cursor>] [--all [--max-items <n>]]"],
      description: [
        "Prints the operations.modules.list page { items, nextCursor } as returned: each module's id, purpose, operationCount, and whether this credential reaches any of its operations (reachable: false means a broader grant or plan is needed). Pass an id to moreflow find --module."
      ],
      options: [
        { flag: "--limit <n>", summary: "Page size (1 to 100, default 100)." },
        { flag: "--all", summary: "Read every page.", detail: "Follow nextCursor and print every item on its own line." },
        { flag: "--max-items <n>", summary: "With --all: stop after n items." },
        { flag: "--cursor <cursor>", summary: "Start at the page a nextCursor named." }
      ],
      subcommands: [],
      notes: [],
      examples: [{ command: "moreflow modules" }]
    },
    {
      name: "find",
      group: "operations",
      synopsis: "moreflow find <query> [--module <id>]",
      summary: "Search operations.",
      usage: ["moreflow find [query] [--module <id>] [--limit <n>] [--cursor <cursor>] [--all [--max-items <n>]]"],
      description: [
        "Searches the operations this credential can see, best match first. Without a query it lists them by id. Prints the operations.discovery.list page { items, nextCursor } as returned; with --all, every item on its own line."
      ],
      options: [
        { flag: "--module <id>", summary: "Only operations of this module." },
        { flag: "--limit <n>", summary: "Page size (1 to 100)." },
        { flag: "--all", summary: "Read every page.", detail: "Follow nextCursor and print every item on its own line." },
        { flag: "--max-items <n>", summary: "With --all: stop after n items." },
        { flag: "--cursor <cursor>", summary: "Start at the page a nextCursor named." }
      ],
      subcommands: [],
      notes: [],
      examples: [
        { command: "moreflow find send invoice" },
        { command: "moreflow find --module clients --limit 100" },
        { command: "moreflow find --module clients --all" }
      ]
    },
    {
      name: "describe",
      group: "operations",
      synopsis: "moreflow describe <operationId>",
      summary: "Input, examples, errors and safety of one operation.",
      usage: ["moreflow describe <operationId> [--related] [--full]"],
      description: [
        "Prints the operations.discovery.get contract of one operation as returned: description, effect, confirmation and reversibility, idempotency, the input JSON Schema with its sharedSchemas, example inputs, declared errors with their recovery and, for this credential, callerPolicy and sandboxPolicy."
      ],
      options: [
        { flag: "--related", summary: "Level 2: adds agent planning metadata, relatedOperations and nextOperations." },
        { flag: "--full", summary: "Level 2 plus the output schema, example outputs and platform errors." }
      ],
      subcommands: [],
      notes: [],
      examples: [{ command: "moreflow describe clients.create" }, { command: "moreflow describe clients.create --related" }]
    },
    {
      name: "call",
      group: "operations",
      synopsis: "moreflow call <operationId> [input]",
      summary: "Run an operation.",
      usage: ["moreflow call <operationId> [input] [options]"],
      description: [
        "Runs one operation. input is a JSON object: inline, @file, or - for stdin. Omit it for an operation without required input."
      ],
      options: [
        {
          flag: "--all",
          summary: "Read every page of a list.",
          detail: "For a list operation: follow nextCursor and print every item on its own line."
        },
        { flag: "--max-items <n>", summary: "With --all: stop after n items." },
        {
          flag: "--idempotency-key <key>",
          summary: "The key of this write.",
          detail: "The key of this write. The CLI generates one per call; pass the key a failure reported to repeat that call without running the write twice."
        },
        {
          flag: "--confirm",
          summary: "Approve a write that requires confirmation.",
          detail: "Approves a write that requires confirmation. Pass it only after the person you act for approved this exact change."
        },
        {
          flag: "--approval-token <token>",
          summary: "Retry an approved agent action.",
          detail: "The token a CONFIRMATION_REQUIRED failure returned, once that approval was granted in Moreflow."
        },
        {
          flag: "--wait-for-approval",
          summary: "Wait for an agent approval, then retry once.",
          detail: "When the write waits for the approval of the person who connected this agent, poll agent.approvals.get with backoff and run the approved retry once with its approval token. Exits non-zero when the approval is rejected, expires, or the wait times out; the error keeps the idempotency key and the approval (approvalId, approvalToken, reviewUrl), and a timeout names the exact command that resumes the same wait."
        },
        {
          flag: "--approval-timeout <seconds>",
          summary: "With --wait-for-approval: how long to wait.",
          detail: "How long --wait-for-approval waits for the decision: default 900 seconds, at most 3600."
        }
      ],
      subcommands: [],
      notes: [],
      examples: [
        { command: `moreflow call clients.list '{"limit":5}'` },
        { command: "moreflow call clients.list --all --max-items 200" },
        { command: `moreflow call clients.create '{"firstName":"Ada","lastName":"Lovelace"}'` },
        { command: `moreflow call clients.delete '{"clientId":"c1","expectedVersion":3}'` }
      ]
    },
    {
      name: "whoami",
      group: "authentication",
      synopsis: "moreflow whoami",
      summary: "The account and grant the credential acts as.",
      usage: ["moreflow whoami"],
      description: [
        "Asks the API which account and grant the current credential acts as, and prints { profile, tokenSource, baseUrl, targetAccount, caller }; targetAccount is { id, source } with source flag, env or profile, or null. Run it before a write when more than one token is in play. For a sandbox trial profile it adds sandbox: the disposable agent_trial workspace, its expiry and the upgrade pointer."
      ],
      options: [],
      subcommands: [],
      notes: [],
      examples: [{ command: "moreflow whoami" }]
    },
    {
      name: "auth",
      group: "authentication",
      synopsis: "moreflow auth <login|status|use|logout>",
      summary: "Manage saved credential profiles.",
      usage: [
        "moreflow auth login [--with-token | --no-browser] [--profile <name>] [--base-url <url>] [--account <accountId> | --clear-account]",
        "moreflow auth status [--profile <name>] [--account <accountId>]",
        "moreflow auth use <profile> [--account <accountId> | --clear-account]",
        "moreflow auth logout [--profile <name>]"
      ],
      description: ["Saved credential profiles, kept in a file only you can read."],
      options: [
        { flag: "--with-token", subcommand: "login", summary: "Save an API token instead of signing in through the browser." },
        { flag: "--no-browser", subcommand: "login", summary: "Sign in with a device code (RFC 8628) instead of a local browser, for SSH, VPS, and headless machines." },
        { flag: "--clear-account", summary: "With login or use: remove the profile's default account." }
      ],
      subcommands: [
        {
          name: "login",
          summary: "Sign in through the browser.",
          detail: "Signs in through the browser. The person signs in to Moreflow, picks the account and business areas, and how much the CLI may do without asking; writes beyond that wait for their approval. The login refreshes itself. --no-browser signs in with OAuth device authorization (RFC 8628) instead, for a remote, SSH, or headless machine: it prints a verification URL and a code (on stderr), the person approves on any device with a browser, and nothing listens on this machine. Logging in again to a saved profile keeps its API URL and default account unless --base-url, MOREFLOW_API_BASE_URL, --account or --clear-account changes them; the login is checked against that account before it is saved."
        },
        {
          name: "login --with-token",
          summary: "Save an API token as a profile.",
          detail: 'Saves an API token. Reads it from the terminal without echoing it, or from stdin: printf %s "$TOKEN" | moreflow auth login --with-token. Every credential is checked against the API before it is saved, and its profile (default: default) becomes the active one.'
        },
        {
          name: "status",
          summary: "List the profiles and the active one.",
          detail: "Lists the profiles with their default accounts, the active one, and the target account a command would use, and marks a sandbox trial profile with its sandbox metadata. Never prints a token."
        },
        {
          name: "use",
          summary: "Make a saved profile the active one.",
          detail: "Makes a saved profile the active one. --account sets the profile's default account; --clear-account removes it."
        },
        {
          name: "logout",
          summary: "Forget a saved credential.",
          detail: "Forgets a saved credential. A browser login is also ended on the server; revoke an API token in Moreflow to end it."
        }
      ],
      notes: [
        "A command uses, in this order: --profile, MOREFLOW_API_TOKEN, MOREFLOW_PROFILE, the active profile.",
        "The target account is, in this order: --account, MOREFLOW_ACCOUNT_ID, the profile's default account. A MOREFLOW_API_TOKEN never uses a profile's account."
      ],
      examples: [
        { command: "moreflow auth login" },
        { command: "moreflow auth login --no-browser" },
        { command: "moreflow auth login --profile dev --base-url https://dev-api.moreflow.io" },
        { command: 'printf %s "$MOREFLOW_API_TOKEN" | moreflow auth login --with-token' },
        { command: "moreflow auth use partner --account 3f2c8a1e-5b7d-4c9a-8e21-6d0f4b2a9c17" },
        { command: "moreflow auth status" },
        { command: "moreflow auth use dev" },
        { command: "moreflow auth logout --profile dev" }
      ]
    },
    {
      name: "sandbox",
      group: "authentication",
      synopsis: "moreflow sandbox <start|status|end>",
      summary: "Try Moreflow in a disposable 2-hour agent trial.",
      usage: [
        "moreflow sandbox start [--locale de|en] [--profile <name>] [--base-url <url>]",
        "moreflow sandbox status [--profile <name>]",
        "moreflow sandbox end [--profile <name>]"
      ],
      description: [
        "A disposable agent_trial workspace with demo data, created without an account. It ends 2 hours after creation or after 1 hour without activity, AI calls have a EUR 0 budget, and nothing in it carries over to a real account."
      ],
      options: [{ flag: "--locale <de|en>", subcommand: "start", summary: "With start: the language of the demo data (default en)." }],
      subcommands: [
        {
          name: "start",
          summary: "Create a trial and save its token.",
          detail: "Creates a trial without sending any saved credential, saves its token as a profile (default: sandbox) and makes it the active one. Prints the trial, its MCP URL and how to sign up; never the token."
        },
        {
          name: "status",
          summary: "Show the trial of a profile.",
          detail: "Shows the saved trial of the active profile or --profile: account, expiry, MCP URL and signup pointer. Refuses a profile that is not a trial."
        },
        {
          name: "end",
          summary: "End the trial and forget it.",
          detail: "Ends the trial on the server and removes its profile. A trial that already expired is forgotten too. Refuses a profile that is not a trial, so a live credential is never touched."
        }
      ],
      notes: ["To keep working for real, sign up at the signupUrl that start prints, or call moreflow_start_signup_checkout on the platform MCP."],
      examples: [
        { command: "moreflow sandbox start --locale de" },
        { command: "moreflow sandbox status" },
        { command: "moreflow sandbox end" }
      ]
    }
  ],
  globalOptions: [
    { flag: "--profile <name>", summary: "The saved profile to use; overrides MOREFLOW_API_TOKEN." },
    { flag: "--base-url <url>", summary: "Overrides MOREFLOW_API_BASE_URL and the profile's URL." },
    {
      flag: "--account <accountId>",
      summary: "The client account's UUID a partner login acts in (sends X-Moreflow-Account-Id); overrides MOREFLOW_ACCOUNT_ID and the profile's default account. Not taken by sandbox."
    },
    { flag: "--timeout-ms <n>", summary: "Time limit per request (default 60000)." },
    { flag: "--max-retries <n>", summary: "Retries after a 429, a 5xx or a network failure (default 2)." },
    { flag: "--help", summary: "Print the overview, or one command\u2019s reference." },
    { flag: "--version", summary: "Print the CLI version." }
  ],
  authModes: [
    {
      id: "oauth",
      name: "Browser login",
      usage: "moreflow auth login",
      summary: "Sign in through the browser; the person chooses what the CLI may do."
    },
    {
      id: "api-token",
      name: "API token profile",
      usage: "moreflow auth login --with-token",
      summary: "Save an API token as a profile (asks for it, or reads stdin)."
    },
    {
      id: "environment",
      name: "API token in the environment",
      usage: "MOREFLOW_API_TOKEN",
      summary: "Use a token for one shell without saving it."
    },
    {
      id: "profile",
      name: "Profile selection",
      usage: "--profile <name>",
      summary: "Pick a saved profile per command; moreflow auth use sets the active one."
    }
  ],
  credentialPrecedence: ["--profile", "MOREFLOW_API_TOKEN", "MOREFLOW_PROFILE", "the active profile"],
  environment: [
    { name: "MOREFLOW_API_TOKEN", summary: "An API token for this shell." },
    { name: "MOREFLOW_PROFILE", summary: "The saved profile to use." },
    {
      name: "MOREFLOW_ACCOUNT_ID",
      summary: "The client account a partner login acts in, sent as X-Moreflow-Account-Id."
    },
    { name: "MOREFLOW_API_BASE_URL", summary: "Selects another environment (default https://api.moreflow.io)." }
  ],
  exitCodes: [
    { code: 0, category: "OK", short: "ok", meaning: "Success" },
    { code: 1, category: "INTERNAL", short: "internal", meaning: "Internal error" },
    { code: 2, category: "USAGE", short: "usage", meaning: "Wrong command line; nothing was sent" },
    { code: 3, category: "UNAUTHENTICATED", short: "unauthenticated", meaning: "Unauthenticated" },
    { code: 4, category: "PERMISSION_DENIED", short: "permission denied", meaning: "Permission denied (scope, plan or policy)" },
    { code: 5, category: "NOT_FOUND", short: "not found", meaning: "Not found" },
    { code: 6, category: "INVALID_ARGUMENT", short: "invalid argument", meaning: "Invalid argument" },
    {
      code: 7,
      category: "FAILED_PRECONDITION",
      short: "failed precondition",
      meaning: "Failed precondition, including a required confirmation"
    },
    { code: 8, category: "CONFLICT", short: "conflict", meaning: "Conflict" },
    { code: 9, category: "RESOURCE_EXHAUSTED", short: "rate or quota limit", meaning: "Rate or quota limit" },
    { code: 10, category: "UNAVAILABLE", short: "unavailable", meaning: "Unavailable (network, timeout or server failure)" }
  ],
  inputExamples: [
    { command: `moreflow call clients.list '{"limit":5}'` },
    { command: "moreflow call clients.create @client.json" },
    { command: "moreflow call clients.create - < client.json" }
  ]
};
var cliCommandNames = cliSpec.commands.map((command) => command.name);
function findCliCommand(name) {
  return cliSpec.commands.find((command) => command.name === name);
}

// src/help.ts
var WIDTH = 78;
function wrap(text2, indent, hang = indent) {
  const lines = [];
  let line = "";
  let prefix = " ".repeat(indent);
  for (const word of text2.split(/\s+/u).filter(Boolean)) {
    if (line && prefix.length + line.length + 1 + word.length > WIDTH) {
      lines.push(prefix + line);
      line = word;
      prefix = " ".repeat(hang);
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  lines.push(prefix + line);
  return lines.join("\n");
}
function row(term, text2, indent, column) {
  const head = `${" ".repeat(indent)}${term}`;
  if (head.length + 2 > column) return `${head}
${wrap(text2, column)}`;
  return head.padEnd(column) + wrap(text2, column).trimStart();
}
function columnFor(terms, indent) {
  return Math.min(indent + Math.max(...terms.map((term) => term.length)) + 2, 42);
}
function optionRows(options, detailed) {
  const column = columnFor(
    options.map((option) => option.flag),
    2
  );
  return options.map((option) => row(option.flag, detailed ? option.detail ?? option.summary : option.summary, 2, column)).join("\n");
}
function renderOverview() {
  const operations = cliSpec.commands.filter((command) => command.group === "operations");
  const opColumn = columnFor(
    operations.map((command) => command.synopsis),
    2
  );
  const authRows = [
    ...cliSpec.authModes.filter((mode) => mode.id === "oauth" || mode.id === "api-token").map((mode) => ({ term: mode.usage, text: mode.summary })),
    ...cliSpec.commands.filter((command) => command.name === "whoami" || command.name === "sandbox").map((command) => ({ term: command.synopsis, text: command.summary }))
  ];
  const authColumn = Math.max(opColumn, columnFor(authRows.map((entry) => entry.term), 2));
  const globals = cliSpec.globalOptions.filter((option) => option.flag !== "--help" && option.flag !== "--version");
  const exitCodes2 = cliSpec.exitCodes.map((exit) => `${exit.code} ${exit.short}`).join(", ");
  return [
    `${cliSpec.binary}: ${cliSpec.tagline}`,
    "",
    wrap("Every capability of Moreflow is an operation with an id such as clients.list. Find one, read its contract, call it:", 0),
    "",
    operations.map((command) => row(command.synopsis, command.summary, 2, Math.max(opColumn, authColumn))).join("\n"),
    "",
    "The input is one JSON object with the exact property names from describe:",
    cliSpec.inputExamples.map((example) => `  ${example.command}`).join("\n"),
    "",
    wrap(
      'Results are JSON on stdout. stderr is NDJSON: notices are {"type":"notice"}, and a failure ends with one {"type":"error"} object with the error (code, category, message), a "next" command when the API names a recovery, and a "hint".',
      0
    ),
    "",
    "Authentication:",
    authRows.map((entry) => row(entry.term, entry.text, 2, authColumn)).join("\n"),
    wrap(
      `Or set MOREFLOW_API_TOKEN for one shell. MOREFLOW_API_BASE_URL selects another environment (default ${cliSpec.defaultBaseUrl}).`,
      0
    ),
    "",
    "Options for every command:",
    optionRows(globals, false),
    "  --help, --version",
    "",
    wrap(`Exit codes: ${exitCodes2}.`, 0),
    "",
    `Run ${cliSpec.binary} <command> --help for one command.`
  ].join("\n");
}
function renderCommand(command) {
  const sections = [command.usage.join("\n"), command.description.map((paragraph) => wrap(paragraph, 0)).join("\n\n")];
  if (command.subcommands.length > 0) {
    const column = columnFor(
      command.subcommands.map((subcommand) => subcommand.name),
      2
    );
    sections.push(command.subcommands.map((subcommand) => row(subcommand.name, subcommand.detail, 2, column)).join("\n"));
  }
  if (command.options.length > 0) sections.push(`Options:
${optionRows(command.options, true)}`);
  for (const note of command.notes) sections.push(wrap(note, 0));
  if (command.examples.length > 0) {
    sections.push(`Examples:
${command.examples.map((example) => `  ${example.command}`).join("\n")}`);
  }
  return sections.join("\n\n");
}
var commandNames = cliCommandNames;
function helpText(command) {
  const spec = command === void 0 ? void 0 : findCliCommand(command);
  return spec === void 0 ? renderOverview() : renderCommand(spec);
}

// src/secret-prompt.ts
import { closeSync, openSync } from "node:fs";
import { ReadStream, WriteStream } from "node:tty";
function openControllingTerminal(platform = process.platform) {
  const windows = platform === "win32";
  const inputFd = openSync(windows ? "CONIN$" : "/dev/tty", "r");
  let outputFd;
  try {
    outputFd = openSync(windows ? "CONOUT$" : "/dev/tty", "w");
  } catch (error) {
    closeSync(inputFd);
    throw error;
  }
  let input;
  let output;
  try {
    input = new ReadStream(inputFd);
    output = new WriteStream(outputFd);
  } catch (error) {
    if (input) input.destroy();
    else closeSync(inputFd);
    if (output) output.destroy();
    else closeSync(outputFd);
    throw error;
  }
  const ttyInput = input;
  const ttyOutput = output;
  return {
    input: ttyInput,
    output: ttyOutput,
    close: () => {
      ttyInput.destroy();
      ttyOutput.destroy();
    }
  };
}
var PromptCancelledError = class extends Error {
  constructor() {
    super("The prompt was cancelled; nothing was sent.");
    this.name = "PromptCancelledError";
  }
};
function promptSecret(question, openTerminal = openControllingTerminal) {
  return new Promise((resolve, reject) => {
    let terminal;
    try {
      terminal = openTerminal();
    } catch (cause) {
      reject(new Error("No terminal is available to type the secret. Pipe it in on stdin instead.", { cause }));
      return;
    }
    const { input, output } = terminal;
    let secret = "";
    const finish = (result) => {
      input.off("data", onData);
      input.off("error", onError);
      try {
        input.setRawMode?.(false);
        output.write("\n");
      } finally {
        terminal.close();
        result();
      }
    };
    const onError = (error) => finish(() => reject(error));
    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === "\r" || character === "\n") return finish(() => resolve(secret));
        if (character === "" || character === "") return finish(() => reject(new PromptCancelledError()));
        if (character === "\x7F" || character === "\b") secret = secret.slice(0, -1);
        else secret += character;
      }
    };
    try {
      output.write(question);
      input.setRawMode?.(true);
      input.on("error", onError);
      input.on("data", onData);
      input.resume();
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

// src/cli.ts
var optionSpec = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  profile: { type: "string" },
  "base-url": { type: "string" },
  account: { type: "string" },
  "timeout-ms": { type: "string" },
  "max-retries": { type: "string" },
  all: { type: "boolean" },
  "max-items": { type: "string" },
  confirm: { type: "boolean" },
  "idempotency-key": { type: "string" },
  "approval-token": { type: "string" },
  "wait-for-approval": { type: "boolean" },
  "approval-timeout": { type: "string" },
  module: { type: "string" },
  limit: { type: "string" },
  full: { type: "boolean" },
  "with-token": { type: "boolean" },
  "clear-account": { type: "boolean" },
  "no-browser": { type: "boolean" },
  related: { type: "boolean" },
  cursor: { type: "string" },
  locale: { type: "string" }
};
var everyCommandOptions = ["help", "version", "profile", "base-url", "timeout-ms", "max-retries"];
var commandOptions = {
  call: ["account", "all", "max-items", "confirm", "idempotency-key", "approval-token", "wait-for-approval", "approval-timeout"],
  find: ["account", "module", "limit", "all", "max-items", "cursor"],
  modules: ["account", "limit", "all", "max-items", "cursor"],
  describe: ["account", "full", "related"],
  whoami: ["account"],
  auth: ["account", "with-token", "no-browser", "clear-account"],
  sandbox: ["locale"]
};
function parseCommandLine(argv) {
  try {
    return parseArgs({ args: [...argv], options: optionSpec, allowPositionals: true, strict: true });
  } catch (cause) {
    throw new CliUsageError(cause instanceof Error ? cause.message : String(cause));
  }
}
function stringOption(values, name) {
  const value = values[name];
  return typeof value === "string" ? value : void 0;
}
function integerOption(values, name, minimum) {
  const value = stringOption(values, name);
  if (value === void 0) return void 0;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new CliUsageError(`--${name} must be an integer of at least ${minimum}, got ${value}.`);
  }
  return parsed;
}
function listPagingOptions(values) {
  return {
    all: values.all === true,
    maxItems: integerOption(values, "max-items", 1),
    cursor: stringOption(values, "cursor"),
    limit: integerOption(values, "limit", 1)
  };
}
function refuseForeignOptions(command, values) {
  const accepted = /* @__PURE__ */ new Set([...everyCommandOptions, ...commandOptions[command] ?? []]);
  const foreign = Object.keys(values).filter((name) => !accepted.has(name));
  if (foreign.length > 0) {
    throw new CliUsageError(
      `moreflow ${command} does not take ${foreign.map((name) => `--${name}`).join(", ")}.`,
      `moreflow ${command} --help`
    );
  }
}
function apiSettings(values, cliVersion) {
  return {
    cliVersion,
    timeoutMs: integerOption(values, "timeout-ms", 1),
    maxRetries: integerOption(values, "max-retries", 0)
  };
}
async function runCommand(argv, io, cliVersion) {
  const { values, positionals } = parseCommandLine(argv);
  const [command, ...rest] = positionals;
  if (values.version === true) {
    io.out(cliVersion);
    return exitCodes.ok;
  }
  if (command === void 0 || command === "help") {
    io.out(helpText(rest[0]));
    return exitCodes.ok;
  }
  if (!commandNames.includes(command)) {
    throw new CliUsageError(`Unknown command ${command}. Commands: ${commandNames.join(", ")}.`);
  }
  if (values.help === true) {
    io.out(helpText(command));
    return exitCodes.ok;
  }
  refuseForeignOptions(command, values);
  const settings = apiSettings(values, cliVersion);
  const connectionOptions = { profile: stringOption(values, "profile"), baseUrl: stringOption(values, "base-url") };
  const account = stringOption(values, "account");
  if (command === "auth") {
    return runAuth(
      io,
      rest,
      {
        ...connectionOptions,
        account,
        withToken: values["with-token"] === true,
        noBrowser: values["no-browser"] === true,
        clearAccount: values["clear-account"] === true
      },
      settings
    );
  }
  if (command === "sandbox") {
    return runSandbox(io, rest, { ...connectionOptions, locale: stringOption(values, "locale") }, settings);
  }
  const connection = await resolveConnection(io, { ...connectionOptions, account });
  const accountSettings = { ...settings, ...connection.targetAccount ? { targetAccountId: connection.targetAccount.id } : {} };
  const target = { ...connectionOptions, account };
  const context = new CommandContext(io, connection, accountSettings, target);
  switch (command) {
    case "call":
      return runCall(context, rest, {
        all: values.all === true,
        maxItems: integerOption(values, "max-items", 1),
        confirm: values.confirm === true,
        idempotencyKey: stringOption(values, "idempotency-key"),
        approvalToken: stringOption(values, "approval-token"),
        waitForApproval: values["wait-for-approval"] === true,
        approvalTimeoutSeconds: integerOption(values, "approval-timeout", 1)
      });
    case "find":
      return runFind(context, rest, { ...listPagingOptions(values), module: stringOption(values, "module") });
    case "modules":
      return runModules(context, rest, listPagingOptions(values));
    case "whoami":
      return runWhoami(context, rest);
    default:
      return runDescribe(context, rest, { full: values.full === true, related: values.related === true });
  }
}
function failureReport(error) {
  if (error instanceof ReportedApiFailure) return error.report;
  if (error instanceof ApprovalWaitStopped) return approvalWaitFailureReport(error.end);
  if (error instanceof CliUsageError) return usageFailureReport(error);
  if (error instanceof OAuthError) return oauthFailureReport(error);
  if (error instanceof PromptCancelledError) return cancelledFailureReport(error);
  return unexpectedFailureReport(error);
}
async function runCli(argv, io, cliVersion) {
  try {
    return await runCommand(argv, io, cliVersion);
  } catch (error) {
    const report = failureReport(error);
    io.err({ type: "error", ...report.body });
    return report.exitCode;
  }
}

// src/file-lock.ts
import { mkdir, open, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
var staleAfterMs = 3e4;
var giveUpAfterMs = 45e3;
function isErrno(error, code) {
  return typeof error === "object" && error !== null && error.code === code;
}
async function removeIfStale(lockPath) {
  const modified = await stat(lockPath).then((entry) => entry.mtimeMs, () => void 0);
  if (modified !== void 0 && Date.now() - modified > staleAfterMs) await unlink(lockPath).catch(() => void 0);
}
async function withFileLock(path, action) {
  const lockPath = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 448 });
  const startedAt = Date.now();
  for (; ; ) {
    try {
      await (await open(lockPath, "wx", 384)).close();
      break;
    } catch (error) {
      if (!isErrno(error, "EEXIST")) throw error;
      if (Date.now() - startedAt > giveUpAfterMs) throw new Error(`Could not lock ${path}: ${lockPath} is held by another process.`);
      await removeIfStale(lockPath);
      await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 50));
    }
  }
  try {
    return await action();
  } finally {
    await unlink(lockPath).catch(() => void 0);
  }
}

// src/loopback-listener.ts
import { createServer } from "node:http";
var closingPage = '<!doctype html><meta charset="utf-8"><title>Moreflow CLI</title><p>The Moreflow CLI received the response. You can close this tab and return to the terminal.</p>';
function listenForCallback() {
  return new Promise((resolve, reject) => {
    let deliver = () => void 0;
    const received = new Promise((settle) => {
      deliver = settle;
    });
    const server = createServer((request2, response) => {
      const url = new URL(request2.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(closingPage);
      deliver(url.searchParams);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        received,
        close: () => new Promise((closed) => {
          server.close(() => closed());
          server.closeAllConnections();
        })
      });
    });
  });
}

// src/stderr-events.ts
function formatStderrEvent(event) {
  return JSON.stringify(event);
}

// src/bin.ts
function packageVersion() {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const version = manifest.version;
  return typeof version === "string" ? version : "0.0.0";
}
async function writePrivateFile(path, content) {
  await mkdir2(dirname2(path), { recursive: true, mode: 448 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { mode: 384 });
  await rename(temporary, path);
}
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
process.exitCode = await runCli(
  process.argv.slice(2),
  {
    env: process.env,
    fetch: globalThis.fetch,
    out: (line) => void process.stdout.write(`${line}
`),
    err: (event) => void process.stderr.write(`${formatStderrEvent(event)}
`),
    readStdin: () => text(process.stdin),
    readFile: (path) => readFile(path, "utf8"),
    writePrivateFile,
    withFileLock,
    openBrowser,
    listenForCallback,
    homeDir: homedir(),
    platform: process.platform,
    stdinIsTerminal: process.stdin.isTTY === true,
    promptSecret: (question) => promptSecret(question),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  },
  packageVersion()
);
