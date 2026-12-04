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

// src/command-context.ts
import { MoreflowApiErrorBase } from "@moreflow/api/transport";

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
function shellQuote(text2) {
  return `'${text2.replaceAll("'", "'\\''")}'`;
}
function callCommand(operationId, input) {
  if (operationId === "operations.discovery.get" && typeof input.id === "string") {
    return `moreflow describe ${input.id}`;
  }
  const json = Object.keys(input).length > 0 ? ` ${shellQuote(JSON.stringify(input))}` : "";
  return `moreflow call ${operationId}${json}`;
}
function stringField(record, key) {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function confirmationHint(error, call) {
  const repeat = `${callCommand(call.operationId, call.input)} --idempotency-key ${call.idempotencyKey ?? "<key>"}`;
  const approvalToken = stringField(error.details, "approvalToken");
  if (approvalToken) {
    const where = stringField(error.details, "reviewUrl") ?? stringField(error.details, "reviewPath") ?? "Moreflow";
    return `This write waits for the approval of the person who connected this agent. Ask them to approve it at ${where}, then run: ${repeat} --approval-token ${approvalToken}`;
  }
  return `This write needs the explicit approval of the person you act for. Describe the exact change to them, and only after they approve run: ${repeat} --confirm`;
}
function hintFor(error, call) {
  if (error.code === "CONFIRMATION_REQUIRED") return confirmationHint(error, call);
  if (error.category === "UNAUTHENTICATED" && call.oauthProfile !== void 0) {
    return `The browser login of profile ${call.oauthProfile} is no longer accepted. Run moreflow auth login --oauth --profile ${call.oauthProfile}.`;
  }
  if (error.category === "UNAUTHENTICATED" && !call.hasToken) {
    return "No credential is configured. Run moreflow auth login --oauth to sign in through the browser, or moreflow auth login (or MOREFLOW_API_TOKEN) with an API token from Settings > Integrations > API tokens.";
  }
  const missing = error.recovery?.requiredFields ?? [];
  if (missing.length > 0 && error.recovery) {
    return `Add ${missing.join(", ")} to the input of the next command. moreflow describe ${error.recovery.operation} shows what each field takes.`;
  }
  if (error.retryable && call.idempotencyKey) {
    return `The outcome may be unknown. Repeat the same command with --idempotency-key ${call.idempotencyKey} so a write that already ran is replayed, not run twice.`;
  }
  return void 0;
}
function apiFailureReport(error, call) {
  const recovery = error.code === "CONFIRMATION_REQUIRED" ? void 0 : error.recovery;
  const hint = hintFor(error, call);
  return {
    exitCode: exitCodeByCategory[error.category],
    body: {
      error: error.error,
      operationId: call.operationId,
      ...error.status !== void 0 ? { status: error.status } : {},
      // The API error usually carries its request id; repeat it only when it came from the response header alone.
      ...error.requestId !== void 0 && error.error.requestId === void 0 ? { requestId: error.requestId } : {},
      ...call.idempotencyKey !== void 0 ? { idempotencyKey: call.idempotencyKey } : {},
      ...recovery ? { next: callCommand(recovery.operation, recovery.args ?? {}) } : {},
      ...hint !== void 0 ? { hint } : {}
    }
  };
}
function usageFailureReport(error) {
  return {
    exitCode: exitCodes.usage,
    body: { error: { code: "CLI_USAGE", message: error.message }, next: error.helpCommand }
  };
}
function oauthFailureReport(error) {
  return {
    exitCode: error.code === "network_error" ? exitCodes.unavailable : exitCodes.unauthenticated,
    body: { error: { code: `OAUTH_${error.code.toUpperCase()}`, message: error.message } }
  };
}
function unexpectedFailureReport(error) {
  return {
    exitCode: exitCodes.internal,
    body: {
      error: {
        code: "CLI_INTERNAL",
        message: error instanceof Error ? error.message : String(error)
      }
    }
  };
}

// src/operations-api.ts
import { MoreflowOperationTransport } from "@moreflow/api/transport";
var defaultTimeoutMs = 6e4;
var OperationsApi = class {
  transport;
  /** The headers of the latest response; a call that got no response leaves them empty. */
  lastHeaders = new Headers();
  constructor(io, connection, settings) {
    this.transport = new MoreflowOperationTransport({
      baseUrl: connection.baseUrl,
      ...connection.token !== void 0 ? { token: connection.token } : {},
      headers: { "user-agent": `moreflow-cli/${settings.cliVersion}` },
      fetchImpl: async (input, init) => {
        const response = await io.fetch(input, init);
        this.lastHeaders = response.headers;
        return response;
      },
      timeoutMs: settings.timeoutMs ?? defaultTimeoutMs,
      ...settings.maxRetries !== void 0 ? { maxRetries: settings.maxRetries } : {}
    });
  }
  async call(operationId, input, options = {}) {
    this.lastHeaders = new Headers();
    const body = await this.transport.callOperation(
      operationId,
      input,
      // Every request carries an idempotency key (the caller's, or a generated one): the server
      // ignores it on a read and deduplicates every write by it, so without a catalog a
      // transient failure is still always safe to send again.
      { idempotencyRequired: true, replaySafe: true, declaredErrors: [] },
      {
        ...options.idempotencyKey !== void 0 ? { idempotencyKey: options.idempotencyKey } : {},
        ...options.approvalToken !== void 0 ? { headers: { "x-moreflow-agent-approval": options.approvalToken } } : {}
      }
    );
    return { body, headers: this.lastHeaders };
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
  api;
  constructor(io, connection, settings) {
    this.io = io;
    this.connection = connection;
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
      if (!(error instanceof MoreflowApiErrorBase)) throw error;
      throw new ReportedApiFailure(
        apiFailureReport(error, {
          operationId,
          input: reportedInput,
          idempotencyKey: options.idempotencyKey,
          hasToken: this.connection.token !== void 0,
          oauthProfile: this.connection.tokenSource === "oauth_profile" ? this.connection.profile : void 0
        }),
        error
      );
    }
  }
};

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
  const { issuer, oauthClientId, tokenEndpoint, revocationEndpoint, accessToken, refreshToken, expiresAt, scope } = value;
  if (typeof issuer !== "string" || typeof oauthClientId !== "string" || typeof tokenEndpoint !== "string" || typeof accessToken !== "string" || typeof refreshToken !== "string" || typeof expiresAt !== "number") {
    return void 0;
  }
  return {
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
      const oauth = oauthCredential(entry.oauth);
      if (oauth !== void 0) profiles[name] = { baseUrl: entry.baseUrl, oauth };
      else if (typeof entry.token === "string") profiles[name] = { baseUrl: entry.baseUrl, token: entry.token };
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
async function metadata(io, url) {
  const response = await request(io, url, { headers: { accept: "application/json" } });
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
  return {
    issuer,
    authorizationEndpoint: onIssuer(required(server, "authorization_endpoint", serverDocument), issuer),
    tokenEndpoint: onIssuer(required(server, "token_endpoint", serverDocument), issuer),
    registrationEndpoint: onIssuer(required(server, "registration_endpoint", serverDocument), issuer),
    revocationEndpoint: revocationEndpoint !== void 0 ? onIssuer(revocationEndpoint, issuer) : void 0,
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
async function tokenRequest(io, tokenEndpoint, parameters) {
  const response = await request(io, tokenEndpoint, {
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
  return { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1e3, scope: stringOf(body, "scope") ?? "" };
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
function isFresh(credential) {
  return credential.expiresAt - Date.now() > refreshMarginMs;
}
function oauthOf(profile) {
  return profile !== void 0 && "oauth" in profile ? profile.oauth : void 0;
}
async function oauthAccessToken(io, profileName, credential) {
  if (isFresh(credential)) return credential.accessToken;
  let accessToken = credential.accessToken;
  await updateProfiles(io, async (store) => {
    const profile = store.profiles[profileName];
    const current = oauthOf(profile);
    if (profile === void 0 || current === void 0) {
      throw new OAuthError("login_required", `Profile ${profileName} is no longer logged in. Run moreflow auth login --oauth --profile ${profileName}.`);
    }
    if (isFresh(current)) {
      accessToken = current.accessToken;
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
          `The login of profile ${profileName} has expired or was revoked. Run moreflow auth login --oauth --profile ${profileName}.`
        );
      }
      throw error;
    }
    accessToken = tokens.accessToken;
    return {
      ...store,
      profiles: { ...store.profiles, [profileName]: { baseUrl: profile.baseUrl, oauth: { ...current, ...tokens } } }
    };
  });
  return accessToken;
}

// src/connection.ts
var productionApiBaseUrl = "https://api.moreflow.io";
function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost");
}
function checkedBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new CliUsageError(`The API base URL is not a URL: ${value}`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new CliUsageError(`The API base URL must use https (plain http is accepted for localhost only): ${value}`);
  }
  return value.trim().replace(/\/+$/u, "");
}
function checkTokenEnvironment(token, baseUrl) {
  const environment = /^mfo_(live|test)_/u.exec(token)?.[1];
  if (environment === void 0) return;
  const production = baseUrl === productionApiBaseUrl;
  if (environment === "live" && !production) {
    throw new CliUsageError(`A live API token (mfo_live_\u2026) is sent only to ${productionApiBaseUrl}, not to ${baseUrl}.`);
  }
  if (environment === "test" && production) {
    throw new CliUsageError(
      `A test API token (mfo_test_\u2026) does not work on ${productionApiBaseUrl}. Set --base-url or MOREFLOW_API_BASE_URL to its environment.`
    );
  }
}
function checkedConnection(connection) {
  const baseUrl = checkedBaseUrl(connection.baseUrl);
  if (connection.token !== void 0) checkTokenEnvironment(connection.token, baseUrl);
  return { ...connection, baseUrl };
}
async function resolveConnection(io, options) {
  const environmentToken = io.env.MOREFLOW_API_TOKEN?.trim() || void 0;
  const explicitBaseUrl = options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || void 0);
  if (options.profile === void 0 && environmentToken !== void 0) {
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? productionApiBaseUrl,
      token: environmentToken,
      profile: void 0,
      tokenSource: "environment"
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
    return checkedConnection({ baseUrl: explicitBaseUrl ?? productionApiBaseUrl, token: void 0, profile: void 0, tokenSource: "none" });
  }
  if ("oauth" in profile) {
    const baseUrl = checkedBaseUrl(profile.baseUrl);
    if (explicitBaseUrl !== void 0 && checkedBaseUrl(explicitBaseUrl) !== baseUrl) {
      throw new CliUsageError(
        `Profile ${name} is a browser login at ${baseUrl}; its tokens are not sent to ${explicitBaseUrl}. Log in to that API with its own profile.`,
        "moreflow auth --help"
      );
    }
    return { baseUrl, token: await oauthAccessToken(io, name, profile.oauth), profile: name, tokenSource: "oauth_profile" };
  }
  return checkedConnection({
    baseUrl: explicitBaseUrl ?? profile.baseUrl,
    token: profile.token,
    profile: name,
    tokenSource: "profile"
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
    io.err(
      JSON.stringify({
        notice: { code: "OAUTH_AUTHORIZE", message: "Open this URL in a browser, sign in to Moreflow and approve the connection." },
        url: authorizationUrl.toString()
      })
    );
    if (options.openBrowser) await io.openBrowser(authorizationUrl.toString());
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

// src/commands/auth.ts
var help = "moreflow auth --help";
var callerOperationId = "operations.caller.get";
function tokenPrefix(token) {
  return /^mfo_(?:live|test)_/u.test(token) ? `${token.slice(0, 12)}\u2026` : void 0;
}
async function readToken(io) {
  const token = (io.stdinIsTerminal ? await io.promptSecret("Moreflow API token: ") : await io.readStdin()).trim();
  if (token.length === 0) {
    throw new CliUsageError(
      'No token was given. Type it at the prompt, or pipe it in: printf %s "$MOREFLOW_API_TOKEN" | moreflow auth login. To sign in through the browser instead, run moreflow auth login --oauth.',
      help
    );
  }
  return token;
}
async function newCredential(io, name, baseUrl, options, settings) {
  if (options.oauth) {
    const oauth = await loginWithBrowser(io, baseUrl, { cliVersion: settings.cliVersion, openBrowser: !options.noBrowser });
    return {
      profile: { baseUrl, oauth },
      connection: { baseUrl, token: oauth.accessToken, profile: name, tokenSource: "oauth_profile" }
    };
  }
  const connection = checkedConnection({ baseUrl, token: await readToken(io), profile: name, tokenSource: "profile" });
  return { profile: { baseUrl, token: connection.token ?? "" }, connection };
}
async function login(io, options, settings) {
  const name = checkedProfileName(options.profile ?? defaultProfileName);
  const baseUrl = checkedBaseUrl(options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || productionApiBaseUrl));
  const { profile, connection } = await newCredential(io, name, baseUrl, options, settings);
  const { body: caller } = await new CommandContext(io, connection, settings).call(callerOperationId, {});
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  io.out(JSON.stringify({ profile: name, baseUrl, caller: caller ?? null }));
  return exitCodes.ok;
}
async function status(io) {
  const store = await loadProfiles(io);
  io.out(
    JSON.stringify({
      activeProfile: store.activeProfile ?? null,
      // MOREFLOW_API_TOKEN wins over the active profile unless a command names --profile.
      environmentToken: Boolean(io.env.MOREFLOW_API_TOKEN?.trim()),
      profiles: Object.entries(store.profiles).map(
        ([name, profile]) => "oauth" in profile ? { name, baseUrl: profile.baseUrl, kind: "browser_login" } : {
          name,
          baseUrl: profile.baseUrl,
          kind: "api_token",
          ...tokenPrefix(profile.token) !== void 0 ? { tokenPrefix: tokenPrefix(profile.token) } : {}
        }
      ),
      path: profileStorePath(io)
    })
  );
  return exitCodes.ok;
}
async function use(io, name) {
  if (name === void 0) throw new CliUsageError("Name the profile: moreflow auth use <profile>.", help);
  await updateProfiles(io, (store) => {
    if (!Object.hasOwn(store.profiles, name)) {
      throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help);
    }
    return { ...store, activeProfile: name };
  });
  io.out(JSON.stringify({ activeProfile: name }));
  return exitCodes.ok;
}
async function logout(io, options) {
  let removed;
  await updateProfiles(io, (store) => {
    const name2 = options.profile ?? store.activeProfile;
    const profile2 = name2 !== void 0 ? store.profiles[name2] : void 0;
    if (name2 === void 0 || profile2 === void 0) {
      throw new CliUsageError(name2 === void 0 ? "There is no active profile to remove." : `There is no profile ${name2}.`, help);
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
async function runAuth(io, positionals, options, settings) {
  const [action, argument, ...extra] = positionals;
  if (extra.length > 0 || argument !== void 0 && action !== "use") {
    throw new CliUsageError(`moreflow auth ${action ?? ""} takes no further arguments.`.replace("  ", " "), help);
  }
  if ((options.oauth || options.noBrowser) && action !== "login") {
    throw new CliUsageError("--oauth and --no-browser apply to moreflow auth login only.", help);
  }
  if (options.noBrowser && !options.oauth) throw new CliUsageError("--no-browser applies only with --oauth.", help);
  switch (action) {
    case "login":
      return login(io, options, settings);
    case "status":
      return status(io);
    case "use":
      return use(io, argument);
    case "logout":
      return logout(io, options);
    default:
      throw new CliUsageError("Use moreflow auth login, status, use <profile> or logout.", help);
  }
}
async function runWhoami(context, positionals) {
  if (positionals.length > 0) throw new CliUsageError("moreflow whoami takes no arguments.", "moreflow whoami --help");
  const { body: caller } = await context.call(callerOperationId, {});
  context.io.out(
    JSON.stringify({
      profile: context.connection.profile ?? null,
      tokenSource: context.connection.tokenSource,
      baseUrl: context.connection.baseUrl,
      caller: caller ?? null
    })
  );
  return exitCodes.ok;
}

// src/commands/call.ts
import { createIdempotencyKey } from "@moreflow/api/transport";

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
var help2 = "moreflow call --help";
function isCursorPage(body) {
  if (typeof body !== "object" || body === null) return false;
  const page = body;
  return Array.isArray(page.items) && (page.nextCursor === null || typeof page.nextCursor === "string");
}
function noticeDeprecation(context, operationId, headers) {
  if (!headers.has("deprecation")) return;
  const sunset = headers.get("sunset");
  context.io.err(
    JSON.stringify({
      notice: {
        code: "OPERATION_DEPRECATED",
        message: `${operationId} is deprecated${sunset ? ` and stops working on ${sunset}` : ""}.`
      },
      next: `moreflow describe ${operationId}`
    })
  );
}
async function callEveryPage(context, operationId, input, maxItems) {
  let cursor = typeof input.cursor === "string" ? input.cursor : void 0;
  let printed = 0;
  for (; ; ) {
    const pageInput = { ...input, ...cursor !== void 0 ? { cursor } : {} };
    const { body, headers } = await context.call(operationId, pageInput);
    if (!isCursorPage(body)) {
      throw new CliUsageError(
        `${operationId} does not return pages ({ items, nextCursor }), so --all does not apply. Call it without --all.`,
        help2
      );
    }
    if (printed === 0) noticeDeprecation(context, operationId, headers);
    for (const item of body.items) {
      if (maxItems !== void 0 && printed >= maxItems) return exitCodes.ok;
      context.io.out(JSON.stringify(item));
      printed += 1;
    }
    if (body.nextCursor === null) return exitCodes.ok;
    cursor = body.nextCursor;
  }
}
async function runCall(context, positionals, options) {
  const [operationId, inputArgument, ...extra] = positionals;
  if (!operationId) throw new CliUsageError("Name the operation to call: moreflow call <operationId> [input].", help2);
  if (extra.length > 0) {
    throw new CliUsageError(
      "moreflow call takes one input argument. Quote the JSON object as a single argument.",
      help2
    );
  }
  const input = await readOperationInput(inputArgument, context.io, help2);
  if (Object.hasOwn(input, "confirm")) {
    throw new CliUsageError(
      "confirm is not an operation input. Pass --confirm, and only after the person you act for approved this exact change.",
      help2
    );
  }
  if (options.all) {
    if (options.confirm || options.approvalToken !== void 0 || options.idempotencyKey !== void 0) {
      throw new CliUsageError("--all reads every page of a list and cannot be combined with write options.", help2);
    }
    return callEveryPage(context, operationId, input, options.maxItems);
  }
  if (options.maxItems !== void 0) throw new CliUsageError("--max-items applies only with --all.", help2);
  const idempotencyKey = options.idempotencyKey ?? createIdempotencyKey();
  const { body, headers } = await context.call(
    operationId,
    options.confirm ? { ...input, confirm: true } : input,
    { idempotencyKey, ...options.approvalToken !== void 0 ? { approvalToken: options.approvalToken } : {} },
    input
  );
  noticeDeprecation(context, operationId, headers);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}

// src/commands/discovery.ts
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function recordOf(value) {
  return isRecord3(value) ? value : {};
}
function listOf(value) {
  return Array.isArray(value) ? value : [];
}
function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source[key] !== void 0).map((key) => [key, source[key]]));
}
async function runFind(context, positionals, options) {
  const query = positionals.join(" ").trim();
  const { body } = await context.call("operations.discovery.list", {
    ...query ? { query } : {},
    ...options.module !== void 0 ? { module: options.module } : {},
    ...options.limit !== void 0 ? { limit: options.limit } : {}
  });
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
async function runModules(context, positionals) {
  if (positionals.length > 0) throw new CliUsageError("moreflow modules takes no arguments.", "moreflow modules --help");
  const ids = [];
  let cursor;
  do {
    const { body } = await context.call("operations.modules.list", { limit: 100, ...cursor ? { cursor } : {} });
    const page = recordOf(body);
    for (const item of listOf(page.items)) ids.push(recordOf(item).id);
    cursor = typeof page.nextCursor === "string" ? page.nextCursor : void 0;
  } while (cursor);
  context.io.out(JSON.stringify({ modules: ids }));
  return exitCodes.ok;
}
function compactContract(contract) {
  const agent = recordOf(contract.agent);
  const examples = listOf(recordOf(contract.discovery).examples).map(
    (example) => pick(recordOf(example), ["name", "input"])
  );
  return {
    ...pick(contract, ["id", "name", "summary", "description", "kind", "stability", "deprecated"]),
    ...pick(agent, ["effect", "confirmation", "reversibility"]),
    idempotencyKeyRequired: recordOf(contract.idempotency).required === true,
    ...pick(contract, ["bundle", "requires", "sideEffects", "callerPolicy"]),
    input: contract.inputSchema,
    ...examples.length > 0 ? { examples } : {},
    errors: listOf(contract.errors).map((error) => pick(recordOf(error), ["code", "when", "recovery"])),
    ...pick(contract, ["relatedOperations", "nextOperations"])
  };
}
async function runDescribe(context, positionals, options) {
  const [operationId, ...extra] = positionals;
  if (!operationId || extra.length > 0) {
    throw new CliUsageError("Name one operation: moreflow describe <operationId>.", "moreflow describe --help");
  }
  const { body } = await context.call("operations.discovery.get", {
    id: operationId,
    ...options.related ? { level: 2 } : {}
  });
  context.io.out(JSON.stringify(options.full || !isRecord3(body) ? body ?? null : compactContract(body)));
  return exitCodes.ok;
}

// src/help.ts
var overview = `moreflow: call the Moreflow operations API from a shell.

Every capability of Moreflow is an operation with an id such as clients.list.
Find one, read its contract, call it:

  moreflow modules                         List the operation modules.
  moreflow find <query> [--module <id>]    Search operations.
  moreflow describe <operationId>          Input, examples, errors and safety of one operation.
  moreflow call <operationId> [input]      Run an operation.

The input is one JSON object with the exact property names from describe:
  moreflow call clients.list '{"limit":5}'
  moreflow call clients.create @client.json
  moreflow call clients.create - < client.json

Results are JSON on stdout. A failure is one JSON object on stderr with the
API error, a "next" command when the API names a recovery, and a "hint".

Authentication:
  moreflow auth login --oauth              Sign in through the browser; the person chooses what the CLI may do.
  moreflow auth login                      Save an API token as a profile (asks for it, or reads stdin).
  moreflow whoami                          The account and grant the credential acts as.
Or set MOREFLOW_API_TOKEN for one shell. MOREFLOW_API_BASE_URL selects another
environment (default https://api.moreflow.io).

Options for every command:
  --profile <name>      The saved profile to use; overrides MOREFLOW_API_TOKEN.
  --base-url <url>      Overrides MOREFLOW_API_BASE_URL and the profile's URL.
  --timeout-ms <n>      Time limit per request (default 60000).
  --max-retries <n>     Retries after a 429, a 5xx or a network failure (default 2).
  --help, --version

Exit codes: 0 ok, 1 internal, 2 usage, 3 unauthenticated, 4 permission denied,
5 not found, 6 invalid argument, 7 failed precondition, 8 conflict,
9 rate or quota limit, 10 unavailable.

Run moreflow <command> --help for one command.`;
var commands = {
  call: `moreflow call <operationId> [input] [options]

Runs one operation. input is a JSON object: inline, @file, or - for stdin.
Omit it for an operation without required input.

  --all                    For a list operation: follow nextCursor and print
                           every item on its own line.
  --max-items <n>          With --all: stop after n items.
  --idempotency-key <key>  The key of this write. The CLI generates one per
                           call; pass the key a failure reported to repeat that
                           call without running the write twice.
  --confirm                Approves a write that requires confirmation. Pass it
                           only after the person you act for approved this
                           exact change.
  --approval-token <token> The token a CONFIRMATION_REQUIRED failure returned,
                           once that approval was granted in Moreflow.

Examples:
  moreflow call clients.list '{"limit":5}'
  moreflow call clients.list --all --max-items 200
  moreflow call clients.create '{"firstName":"Ada","lastName":"Lovelace"}'`,
  find: `moreflow find [query] [--module <id>] [--limit <n>]

Searches the operations this credential can see, best match first. Without a
query it lists them by id. Prints { items, nextCursor }; each item has the id,
name, summary, kind and effect.

Examples:
  moreflow find send invoice
  moreflow find --module clients --limit 100`,
  modules: `moreflow modules

Prints { modules: [...] }: every module id. Pass one to moreflow find --module.`,
  describe: `moreflow describe <operationId> [--related] [--full]

Prints the live contract of one operation: description, effect and whether it
needs confirmation, the input JSON Schema, example inputs and declared errors
with their recovery.

  --related   Adds relatedOperations and nextOperations.
  --full      The complete discovery document, including the output schema.`,
  whoami: `moreflow whoami

Asks the API which account and grant the current credential acts as, and
prints { profile, tokenSource, baseUrl, caller }. Run it before a write when
more than one token is in play.`,
  auth: `moreflow auth login [--oauth [--no-browser]] [--profile <name>] [--base-url <url>]
moreflow auth status
moreflow auth use <profile>
moreflow auth logout [--profile <name>]

Saved credential profiles, kept in a file only you can read.

  login --oauth   Signs in through the browser. The person signs in to
           Moreflow, picks the account and business areas, and how much the
           CLI may do without asking; writes beyond that wait for their
           approval. The login refreshes itself. --no-browser only prints the
           URL (on stderr), for a machine without a browser: the redirect
           still returns to this machine.
  login    Without --oauth: saves an API token. Reads it from the terminal
           without echoing it, or from stdin:
           printf %s "$TOKEN" | moreflow auth login.
           Every credential is checked against the API before it is saved,
           and its profile (default: default) becomes the active one.
  status   Lists the profiles and the active one. Never prints a token.
  use      Makes a saved profile the active one.
  logout   Forgets a saved credential. A browser login is also ended on the
           server; revoke an API token in Moreflow to end it.

A command uses, in this order: --profile, MOREFLOW_API_TOKEN,
MOREFLOW_PROFILE, the active profile.`
};
var commandNames = Object.keys(commands);
function helpText(command) {
  return (command !== void 0 ? commands[command] : void 0) ?? overview;
}

// src/cli.ts
var optionSpec = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  profile: { type: "string" },
  "base-url": { type: "string" },
  "timeout-ms": { type: "string" },
  "max-retries": { type: "string" },
  all: { type: "boolean" },
  "max-items": { type: "string" },
  confirm: { type: "boolean" },
  "idempotency-key": { type: "string" },
  "approval-token": { type: "string" },
  module: { type: "string" },
  limit: { type: "string" },
  full: { type: "boolean" },
  oauth: { type: "boolean" },
  "no-browser": { type: "boolean" },
  related: { type: "boolean" }
};
var everyCommandOptions = ["help", "version", "profile", "base-url", "timeout-ms", "max-retries"];
var commandOptions = {
  call: ["all", "max-items", "confirm", "idempotency-key", "approval-token"],
  find: ["module", "limit"],
  modules: [],
  describe: ["full", "related"],
  whoami: [],
  auth: ["oauth", "no-browser"]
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
  if (command === "auth") {
    return runAuth(io, rest, { ...connectionOptions, oauth: values.oauth === true, noBrowser: values["no-browser"] === true }, settings);
  }
  const context = new CommandContext(io, await resolveConnection(io, connectionOptions), settings);
  switch (command) {
    case "call":
      return runCall(context, rest, {
        all: values.all === true,
        maxItems: integerOption(values, "max-items", 1),
        confirm: values.confirm === true,
        idempotencyKey: stringOption(values, "idempotency-key"),
        approvalToken: stringOption(values, "approval-token")
      });
    case "find":
      return runFind(context, rest, {
        module: stringOption(values, "module"),
        limit: integerOption(values, "limit", 1)
      });
    case "modules":
      return runModules(context, rest);
    case "whoami":
      return runWhoami(context, rest);
    default:
      return runDescribe(context, rest, { full: values.full === true, related: values.related === true });
  }
}
function failureReport(error) {
  if (error instanceof ReportedApiFailure) return error.report;
  if (error instanceof CliUsageError) return usageFailureReport(error);
  if (error instanceof OAuthError) return oauthFailureReport(error);
  return unexpectedFailureReport(error);
}
async function runCli(argv, io, cliVersion) {
  try {
    return await runCommand(argv, io, cliVersion);
  } catch (error) {
    const report = failureReport(error);
    io.err(JSON.stringify(report.body));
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

// src/secret-prompt.ts
function promptSecret(question) {
  const { stdin, stderr } = process;
  return new Promise((resolve, reject) => {
    let secret = "";
    const finish = (result) => {
      stdin.setRawMode?.(false);
      stdin.pause();
      stdin.off("data", onData);
      stderr.write("\n");
      result();
    };
    const onData = (chunk) => {
      for (const character of chunk.toString("utf8")) {
        if (character === "\r" || character === "\n") return finish(() => resolve(secret));
        if (character === "" || character === "") return finish(() => reject(new Error("Cancelled.")));
        if (character === "\x7F" || character === "\b") secret = secret.slice(0, -1);
        else secret += character;
      }
    };
    stderr.write(question);
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onData);
  });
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
    err: (line) => void process.stderr.write(`${line}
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
    promptSecret
  },
  packageVersion()
);
