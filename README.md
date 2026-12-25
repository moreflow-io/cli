# @moreflow/cli

Command line client for the [Moreflow](https://moreflow.io) operations API.
Every capability of Moreflow is an operation with an id such as `clients.list`;
`moreflow` finds, describes and calls them from a shell. It is built for agents
and scripts: JSON in, JSON out, and failures that name the next command.

With Node.js 22.12 or later, sign in from a terminal and approve access in your
browser. If you already have credentials, skip login and check the target first.

```sh
npx @moreflow/cli auth login
npx @moreflow/cli whoami
npx @moreflow/cli find "send invoice"
```

On a headless machine, use `npx @moreflow/cli auth login --no-browser` for
the first step. Open the printed URL on another device and approve the code.
To try disposable demo data without an account, choose
`npx @moreflow/cli sandbox start` instead. It creates a temporary workspace
and activates its profile. Continue with `whoami` and `find` above.

`find` and `describe` require authentication because discovery applies your
grant and account policy. For the public schema without signing in, see
[OpenAPI](https://api.moreflow.io/operations/openapi.json).
On `AUTH_ERROR` (exit 3), check `npx @moreflow/cli doctor` for a profile or
environment override, sign in again and retry. Discovery never starts a sandbox
or switches profiles for you.

Install it to get the `moreflow` command:

```sh
npm install -g @moreflow/cli
```

At most once a day, an `UPDATE_AVAILABLE` notice on stderr names a newer
version. The CLI asks the npm registry in a separate background process, so no
command waits for it, and sends no account data with that request. Set
`MOREFLOW_NO_UPDATE_CHECK=1` to turn it off; it is also off when `CI` is set.

Run `moreflow doctor` to check the effective connection, credentials and API
access. Use `moreflow doctor --offline` to skip token refresh and network checks.
Load completions for your current shell with `source <(moreflow completion bash)`,
`source <(moreflow completion zsh)` or `moreflow completion fish | source`.
In Zsh, run `autoload -Uz compinit && compinit` first.

## Commands

<!-- cli-spec:begin commands (generated from @moreflow/sdk-internal/cli-spec; run bun run check:cli-docs --write) -->
| Command | Meaning |
| ------- | ------- |
| `moreflow modules` | List the operation modules. |
| `moreflow find <query> [--module <id>]` | Search operations. |
| `moreflow describe <operationId>` | Input, examples, errors and safety of one operation. |
| `moreflow plan <operationId> [input] [--check]` | Check input and permissions without running an operation. |
| `moreflow call <operationId> [input]` | Run an operation. |
| `moreflow upload <path> --purpose <purpose>` | Upload a local file and print its storage reference. |
| `moreflow whoami` | The account and grant the credential acts as. |
| `moreflow doctor [--offline]` | Check local configuration, credentials and API access. |
| `moreflow auth <login\|status\|use\|logout>` | Manage saved credential profiles. |
| `moreflow sandbox <start\|status\|end>` | Try Moreflow for two hours without signing up. |
| `moreflow completion <bash\|zsh\|fish>` | Print a shell completion script. |
<!-- cli-spec:end commands -->

`moreflow --help` and `moreflow <command> --help` print the same reference.

## Authentication

<!-- cli-spec:begin authentication (generated from @moreflow/sdk-internal/cli-spec; run bun run check:cli-docs --write) -->
| Mode | Use | Meaning |
| ---- | --- | ------- |
| Browser login | `moreflow auth login` | Sign in through the browser; the person chooses what the CLI may do. |
| API token profile | `moreflow auth login --with-token` | Save an API token as a profile (asks for it, or reads stdin). |
| API token in the environment | `MOREFLOW_API_TOKEN` | Use a token for one shell without saving it. |
| Profile selection | `--profile <name>` | Pick a saved profile per command; moreflow auth use sets the active one. |

A command uses, in this order: `--profile`, `MOREFLOW_API_TOKEN`, `MOREFLOW_PROFILE`, the active profile.
<!-- cli-spec:end authentication -->

### Sign in through the browser

```sh
moreflow auth login
moreflow whoami          # the account, user and grant the login acts as
```

`moreflow auth login` opens Moreflow in your browser. You sign in, pick the account
and the business areas the CLI may reach, and choose how much it may do without
asking. Writes beyond that are held until you approve them in Moreflow (see
[Writes](#writes-retries-confirmation-approval)). This is the right login for
an agent acting for you: you, not the agent, approve what matters.

The login is saved in a file only you can read
(`$XDG_CONFIG_HOME/moreflow/config.json`, by default
`~/.config/moreflow/config.json`) and refreshes itself; after 30 days without
use, log in again. On a remote, SSH, or headless machine, `moreflow auth login
--no-browser` signs in with a device code (OAuth device authorization, RFC
8628): it prints a verification URL and a code on stderr, you approve on any
device with a browser, and nothing listens on this machine. `moreflow auth
logout` ends the login on the server too.

### Use an API token

For CI, scheduled jobs and scripts, create an API token on the
[API token settings page](https://app.moreflow.io/settings/integrations/api-key)
(Settings → Integrations → API tokens). A token acts only in the account that
issued it and can call only the operations of its scope bundles. Save it as a
profile (`login --with-token` asks for it without echoing it, or reads it from
stdin), or set it in the environment:

```sh
printf %s "$TOKEN" | moreflow auth login --with-token
export MOREFLOW_API_TOKEN="$MOREFLOW_API_TOKEN"
```

### Profiles

Keep one profile per account or environment and pick one per command:

```sh
moreflow auth login --profile dev --base-url https://dev-api.moreflow.io
moreflow auth status     # lists profiles; never prints a token
moreflow auth use dev
moreflow auth use partner --account 3f2c8a1e-5b7d-4c9a-8e21-6d0f4b2a9c17   # default client account (its UUID)
moreflow auth use partner --clear-account
moreflow call clients.list --profile default
moreflow auth logout --profile dev
```

`--base-url` and
`MOREFLOW_API_BASE_URL` select another environment; the default is
`https://api.moreflow.io`. Logging in again to a saved profile
(`moreflow auth login --profile dev`, as an expired login asks) keeps its API
URL and default client account unless a flag or `MOREFLOW_API_BASE_URL`
changes them. The CLI sends a credential only over HTTPS (or to
`localhost`), sends a live token (`mfo_live_…`) only to the production API,
sends a browser login only to the API that issued it, and never prints a
credential.

A profile can keep a default client account, named by its UUID
(`moreflow auth login --account <accountId>` checks access to it before
saving; `auth use --account` and `--clear-account` change it, and so does
`auth login --clear-account`). The target account is `--account`, then
`MOREFLOW_ACCOUNT_ID`, then the profile's default account; a
`MOREFLOW_API_TOKEN` never inherits a profile's account. `auth status` and
`whoami` print the effective `targetAccount` and its `source`.

### Sandbox trial

Try Moreflow without an account in a disposable `agent_trial` workspace with
demo data. It ends 2 hours after creation or after 1 hour without activity, AI
calls have a EUR 0 budget, and nothing carries over to a real account:

```sh
moreflow sandbox start --locale de   # saves the trial token as profile "sandbox"; never prints it
moreflow sandbox status              # account, expiry, MCP URL, signup pointer
moreflow sandbox end                 # ends the trial and forgets its profile
```

If `MOREFLOW_API_TOKEN` or `MOREFLOW_PROFILE` overrides the active trial,
pass `--profile sandbox` on each command (substitute your chosen profile name).
Verify the target with `moreflow whoami --profile sandbox`.

`start` sends no saved credential. `moreflow auth status` and `moreflow whoami`
mark a trial profile with `sandbox`; `expired` turns true only after the 2-hour
hard expiry, because every call extends the idle expiry on the server. `end` refuses any profile that is not a
trial. To continue for real, sign up at the printed `signupUrl` or call
`moreflow_start_signup_checkout` on the platform MCP.

### Partner logins

A browser login that granted access to client accounts (partner access)
acts in its own account unless you name the client account per command:

```sh
moreflow call operations.caller.get --account <clientAccountId>
export MOREFLOW_ACCOUNT_ID=<clientAccountId>   # the same for one shell
```

Both send the `X-Moreflow-Account-Id` header; `--account` wins over
`MOREFLOW_ACCOUNT_ID`.

## Find, describe, call

```sh
moreflow modules                      # { "items": [{ "id": "clients", "purpose": "…", "operationCount": 12, "reachable": true }, …], "nextCursor": null }
moreflow find --module clients --all  # every operation of one module, one per line
moreflow find send invoice            # ranked search
moreflow describe clients.create      # the contract of one operation
moreflow describe clients.create --related
moreflow call clients.create '{"firstName":"Ada","lastName":"Lovelace"}'
```

`describe` prints what you need to call the operation correctly: its
description, effect and confirmation policy, the input JSON Schema, example
inputs, and the errors it declares with their `recovery` (an operation to
call) or `nextAction` (a step such as reauthorizing, waiting or approving). `--related` adds the
operations that usually come next; `--full` prints the complete discovery
document, including the output schema.

By default, `modules`, `find` and `describe` print the discovery response exactly as the
API returns it: `modules` and `find` print one page `{ items, nextCursor }`
(`--cursor` resumes at a page; `--all` prints every item on its own line,
bounded by `--max-items`), and `describe` prints the contract document.

Use `moreflow call clients.list --meta` for a single successful response as
`{ "body": ..., "metadata": ... }`. Metadata includes `idempotencyReplayed`
and, when supplied, `requestId`, `accountMode`, `sandbox`, `simulated`,
`simulatedEffectId` and the authorized `webUrl`. Simulation and replay notices
go to stderr even without `--meta`. Omit `--all` when using `--meta`.

Use `find` to narrow the catalog by scope, effect and kind. In a trial,
filter by sandbox policy to see which operations are simulated.

```sh
moreflow find --reachable --effect read --kind query --table
moreflow find --profile sandbox --sandbox-policy simulate
moreflow describe clients.create --pretty
moreflow describe clients.create --example
moreflow plan clients.create @input.json
```

`--example` prints the first example input or emits a notice if none exists.
Prepare your own input and run `plan` with the same account and input as the
intended call. It checks schema, scopes and policy without running the operation
or requesting approval. Domain state is checked only at execution.

A valid plan always exits 0 by default. `moreflow plan --check` prints the same
JSON and exits 0 for `ready`, 4 for `needs_permission` or `blocked`, 6 for
`needs_input` and 7 for `needs_approval`. Read `decision` to distinguish the
two exit-4 outcomes. Sandbox or agent policy denial takes precedence over
credential access, then input errors, then approval. Follow `guidance` and
review `operation.providerCost` before calling.

The CLI holds no copy of the operation catalog. `modules`, `find` and
`describe` read the live catalog; `reachable` on a module tells whether your
credential can call any of its operations, and
`moreflow call operations.caller.get` shows what the credential may do. `call`
works for any operation the API knows, so the installed version never limits
what you can call.

## Input

The input of `call` is one JSON object with the exact property names from
`describe`. Pass it inline, from a file, or on stdin:

```sh
moreflow call clients.list '{"status":"lead","limit":25}'
moreflow call clients.create @client.json
moreflow call clients.notes.create - <<'JSON'
{ "clientId": "…", "content": "Asked for a quote; don't call before 10:00." }
JSON
```

Omit it for an operation without required input. The API validates the input;
a validation failure lists each field in `error.details.fieldViolations`.

## Output

By default, a successful call prints the operation's output as one line of JSON on stdout,
exactly as the API returns it (no envelope), so it pipes into `jq`:

```sh
moreflow call clients.list '{"limit":5}' | jq -r '.items[].email'
```

For a list operation, `--all` follows `nextCursor` and prints every item on its
own line; `--max-items` stops early:

```sh
moreflow call clients.list '{"status":"lead"}' --all --max-items 500 > leads.jsonl
```

On `modules`, `find` and `call`, use `--select` for comma-separated fields
(including paths such as `address.city`). Use `--output` to replace a file
only after success. The file contains JSON, or NDJSON with `--all`, and stdout
reports `{ output, items, bytes }`.

```sh
moreflow call clients.list --all --max-items 200 --select id,email --output clients.jsonl
moreflow call clients.list --all --cursor "$NEXT_CURSOR"
```

Resume a stream with the same filters and the next page cursor. After a failed
file export, rerun the full export to include earlier pages.
For terminal use, `--pretty` indents JSON and cannot accompany `--all`.
`--table` displays rows on these three commands and buffers up to 1,000 rows
with `--all`. It cannot accompany `--pretty` or `--output`. Without `--select`
it shows up to 8 readable columns, and a `TABLE_COLUMNS_HIDDEN` notice names
the rest. If no returned item has a field you selected, a
`SELECT_FIELD_MISSING` notice names it, so check the spelling.

## Failures

stderr is NDJSON: every line is one JSON object with a `type`. A notice
(`{"type":"notice","code":"OPERATION_DEPRECATED","message":"…","next":"…"}`,
`APPROVAL_WAITING`, `OAUTH_AUTHORIZE`, `OAUTH_DEVICE_AUTHORIZE` with
`verificationUri` and `userCode`) never ends the command. A failed stream may already
have printed rows. A failure ends stderr with one `"type": "error"` line:

```json
{
  "type": "error",
  "error": {
    "code": "VALIDATION_ERROR",
    "category": "INVALID_ARGUMENT",
    "message": "Operation input is invalid.",
    "recovery": { "operation": "operations.discovery.get", "args": { "id": "clients.create" } },
    "details": { "fieldViolations": [{ "field": "lastName", "code": "INVALID_TYPE" }] },
    "requestId": "req_…"
  },
  "operationId": "clients.create",
  "status": 400,
  "idempotencyKey": "…",
  "next": "moreflow describe clients.create",
  "hint": "Correct the original input using error.details.fieldViolations."
}
```

`error` carries the API failure. For validation errors the CLI keeps only a contract lookup as recovery. Repair the original input using `details.fieldViolations`.
An error the CLI raises itself
(`CLI_USAGE`, `OAUTH_*`, `APPROVAL_*`, `CLI_CANCELLED`, `CLI_INTERNAL`) has the
same `code`, `category` and `message`. `CLI_CANCELLED` (category `ABORTED`, exit
code 8) means you cancelled a prompt, so nothing was sent. `next` suggests login for authentication failures or appears only for a complete recovery command,
and `hint` says what is still needed (for an error no operation recovers, the
instruction of `error.nextAction`). Both repeat the `--profile`, `--account` and
`--base-url` flags you passed. A prompt for an API token is shown on the
terminal itself, never on stderr. The exit code names the error category:

<!-- cli-spec:begin exit-codes (generated from @moreflow/sdk-internal/cli-spec; run bun run check:cli-docs --write) -->
| Code | Meaning |
| ---- | ------- |
| 0 | Success |
| 1 | Internal error |
| 2 | Wrong command line; nothing was sent |
| 3 | Unauthenticated |
| 4 | Permission denied (scope, plan or policy) |
| 5 | Not found |
| 6 | Invalid argument |
| 7 | Failed precondition, including a required confirmation |
| 8 | Conflict |
| 9 | Rate or quota limit |
| 10 | Unavailable (network, timeout or server failure) |
<!-- cli-spec:end exit-codes -->

## Writes: retries, confirmation, approval

Every `call` carries an idempotency key, and the API runs a write once per key.
The CLI retries a rate limit, a server failure or a network failure with the
same key (`--max-retries`, default 2). Use decimal digits only, from 0 through
9007199254740991. Pass `--max-retries 0` to disable retries. The CLI accepts
`--timeout-ms` from 1 through 2147483647. If a call still fails with an unknown
outcome, the report includes the key; repeat the command with
`--idempotency-key <key>` and a write that already ran is replayed, not run
twice. Use a new key whenever the input changes.

Some writes need a person's approval. They fail with `CONFIRMATION_REQUIRED`,
and the `hint` gives the exact command to repeat:

- With a browser login, the request waits in Moreflow. The `hint` names the
  page where the person who logged in approves it; then repeat the command
  with the `--approval-token` and `--idempotency-key` it gives. The approved
  write runs once. Or pass `--wait-for-approval` (with `--approval-timeout
  <seconds>`, default 900, at most 3600): the CLI prints an
  `APPROVAL_WAITING` notice, polls the approval and runs the approved retry
  once. A rejection, expiry or timeout exits non-zero with the idempotency key
  and approval in the error, and a timeout's `hint` resumes the same wait.
- With an API token, repeat the command with `--confirm`. Pass `--confirm`
  only after the person you act for approved that exact change; the CLI never
  adds it for you and refuses `confirm` inside the input.

## Upload files

Use `moreflow upload` for local files. It sends up to 10 MiB inline and
streams larger files to a signed URL. Pass the returned `storageRef` to
the operation that uses the file.

A browser or device login needs `files:write`. An API token needs
`files:write` up to 10 MiB and `integrate:write` for larger files.

```sh
moreflow upload logo.png --purpose company_logo
moreflow upload video.mp4 --purpose document --metadata '{"source":"camera"}'
```

The CLI infers the MIME type from the file name and falls back to
`application/octet-stream`. Use `--content-type` to override it and
`moreflow upload --help` for visibility and resource options.

From a public HTTPS URL, up to 25 MiB (`storage.objects.import`):

```sh
moreflow call storage.objects.import '{"url":"https://example.com/brochure.pdf","purpose":"document"}'
```

## Options

<!-- cli-spec:begin options (generated from @moreflow/sdk-internal/cli-spec; run bun run check:cli-docs --write) -->
| Option | Applies to | Meaning |
| ------ | ---------- | ------- |
| `--pretty` | all | Indent JSON stdout by two spaces. Incompatible with --all and --table. |
| `--profile <name>` | all | The saved profile to use; overrides MOREFLOW_API_TOKEN. |
| `--base-url <url>` | all | Overrides MOREFLOW_API_BASE_URL and the profile's URL. |
| `--account <accountId>` | all | The client account's UUID a partner login acts in (sends X-Moreflow-Account-Id); overrides MOREFLOW_ACCOUNT_ID and the profile's default account. Not taken by sandbox. |
| `--timeout-ms <n>` | all | Time limit per request (default 60000). |
| `--max-retries <n>` | all | Retries after a 429, a 5xx or a network failure (default 2). |
| `--help` | all | Print the overview, or one command’s reference. |
| `--version` | all | Print the CLI version. |
| `--limit <n>` | `modules` | Page size (1 to 100, default 100). |
| `--all` | `modules` | Read every page. |
| `--max-items <n>` | `modules` | With --all: stop after n items. |
| `--table` | `modules` | Align object rows in columns. Without --select, show up to 8 readable columns and name the hidden ones on stderr. With --all, buffer up to 1,000 rows. Incompatible with --pretty and --output. |
| `--select <fields>` | `modules` | Keep comma-separated fields such as id,address.city on each item or resource. Missing fields are omitted, null values are kept, and a notice names each field no item has. |
| `--output <path>` | `modules` | Atomically replace a file with JSON or --all NDJSON after success. Stdout reports { output, items, bytes }. A single resource counts as one item. |
| `--cursor <cursor>` | `modules` | Start at the page a nextCursor named. |
| `--reachable` | `find` | Only operations covered by this credential’s scopes. |
| `--effect <effect>` | `find` | Filter by operation effect, such as read or bulk_write. |
| `--kind <kind>` | `find` | Only query, mutation or job operations. |
| `--sandbox-policy <policy>` | `find` | In a sandbox, filter by allow, simulate or deny. |
| `--module <id>` | `find` | Only operations of this module. |
| `--limit <n>` | `find` | Page size (1 to 100). |
| `--all` | `find` | Read every page. |
| `--max-items <n>` | `find` | With --all: stop after n items. |
| `--table` | `find` | Align object rows in columns. Without --select, show up to 8 readable columns and name the hidden ones on stderr. With --all, buffer up to 1,000 rows. Incompatible with --pretty and --output. |
| `--select <fields>` | `find` | Keep comma-separated fields such as id,address.city on each item or resource. Missing fields are omitted, null values are kept, and a notice names each field no item has. |
| `--output <path>` | `find` | Atomically replace a file with JSON or --all NDJSON after success. Stdout reports { output, items, bytes }. A single resource counts as one item. |
| `--cursor <cursor>` | `find` | Start at the page a nextCursor named. |
| `--example` | `describe` | Print only the first example input as JSON. If absent, emit a notice on stderr. |
| `--related` | `describe` | Level 2: adds agent planning metadata, relatedOperations and nextOperations. |
| `--full` | `describe` | Level 2 plus the output schema, example outputs and platform errors. |
| `--check` | `plan` | Exit 0 for ready, 4 for needs_permission or blocked, 6 for needs_input, 7 for needs_approval. |
| `--all` | `call` | Read every page of a list. |
| `--cursor <cursor>` | `call` | With --all: resume at this cursor. |
| `--max-items <n>` | `call` | With --all: stop after n items. |
| `--table` | `call` | Align object rows in columns. Without --select, show up to 8 readable columns and name the hidden ones on stderr. With --all, buffer up to 1,000 rows. Incompatible with --pretty and --output. |
| `--select <fields>` | `call` | Keep comma-separated fields such as id,address.city on each item or resource. Missing fields are omitted, null values are kept, and a notice names each field no item has. |
| `--output <path>` | `call` | Atomically replace a file with JSON or --all NDJSON after success. Stdout reports { output, items, bytes }. A single resource counts as one item. |
| `--idempotency-key <key>` | `call` | The key of this write. |
| `--confirm` | `call` | Approve a write that requires confirmation. |
| `--approval-token <token>` | `call` | Retry an approved agent action. |
| `--wait` | `call` | Poll a returned job for up to 30 seconds. |
| `--meta` | `call` | Include response metadata with the body. |
| `--wait-for-approval` | `call` | Wait for an agent approval, then retry once. |
| `--approval-timeout <seconds>` | `call` | With --wait-for-approval: how long to wait. |
| `--purpose <purpose>` | `upload` | Required storage purpose. |
| `--content-type <mime>` | `upload` | Override the MIME type inferred from the file name. |
| `--file-name <name>` | `upload` | Override the local file name. |
| `--visibility <v>` | `upload` | private, public, account or client. |
| `--resource-type <t>` | `upload` | Type of the associated resource. |
| `--resource-id <id>` | `upload` | ID of the associated resource. |
| `--client-id <id>` | `upload` | ID of the associated client. |
| `--metadata <json>` | `upload` | JSON object with scalar values. |
| `--offline` | `doctor` | Skip OAuth refresh and caller verification. |
| `--with-token` | `auth login` | Save an API token instead of signing in through the browser. |
| `--no-browser` | `auth login` | Sign in with a device code (RFC 8628) instead of a local browser, for SSH, VPS, and headless machines. |
| `--clear-account` | `auth` | With login or use: remove the profile's default account. |
| `--locale <de\|en>` | `sandbox start` | With start: the language of the demo data (default en). |
<!-- cli-spec:end options -->

## Related

- [@moreflow/api](https://github.com/moreflow-io/api#readme): the typed
  TypeScript client for the same operations.
- [Developer docs](https://docs.moreflow.io/): authentication, scopes, errors
  and every SDK.

## License

MIT
