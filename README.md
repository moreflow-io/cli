# @moreflow/cli

Command line client for the [Moreflow](https://moreflow.io) operations API.
Every capability of Moreflow is an operation with an id such as `clients.list`;
`moreflow` finds, describes and calls them from a shell. It is built for agents
and scripts: JSON in, JSON out, and failures that name the next command.

```sh
npx @moreflow/cli find "send invoice"
```

Install it to get the `moreflow` command:

```sh
npm install -g @moreflow/cli
```

Requires Node.js 20 or later.

## Authentication

### Sign in through the browser

```sh
moreflow auth login --oauth
moreflow whoami          # the account, user and grant the login acts as
```

`login --oauth` opens Moreflow in your browser. You sign in, pick the account
and the business areas the CLI may reach, and choose how much it may do without
asking. Writes beyond that are held until you approve them in Moreflow (see
[Writes](#writes-retries-confirmation-approval)). This is the right login for
an agent acting for you: you, not the agent, approve what matters.

The login is saved in a file only you can read
(`$XDG_CONFIG_HOME/moreflow/config.json`, by default
`~/.config/moreflow/config.json`) and refreshes itself; after 30 days without
use, log in again. On a machine without a browser, `--no-browser` prints the
URL on stderr instead of opening it; the browser must still reach this machine,
because the redirect returns to `127.0.0.1`. `moreflow auth logout` ends the
login on the server too.

### Use an API token

For CI, scheduled jobs and scripts, create an API token on the
[API token settings page](https://app.moreflow.io/settings/integrations/api-key)
(Settings → Integrations → API tokens). A token acts only in the account that
issued it and can call only the operations of its scope bundles. Save it as a
profile (`login` asks for it without echoing it, or reads it from stdin), or
set it in the environment:

```sh
moreflow auth login
export MOREFLOW_API_TOKEN="$MOREFLOW_API_TOKEN"
```

### Profiles

Keep one profile per account or environment and pick one per command:

```sh
moreflow auth login --oauth --profile dev --base-url https://dev-api.moreflow.io
moreflow auth status     # lists profiles; never prints a token
moreflow auth use dev
moreflow call clients.list --profile default
moreflow auth logout --profile dev
```

A command uses, in this order: `--profile`, `MOREFLOW_API_TOKEN`,
`MOREFLOW_PROFILE`, the active profile. `--base-url` and
`MOREFLOW_API_BASE_URL` select another environment; the default is
`https://api.moreflow.io`. The CLI sends a credential only over HTTPS (or to
`localhost`), sends a live token (`mfo_live_…`) only to the production API,
sends a browser login only to the API that issued it, and never prints a
credential.

## Find, describe, call

```sh
moreflow modules                      # { "modules": ["account", "clients", …] }
moreflow find --module clients        # every operation of one module
moreflow find send invoice            # ranked search
moreflow describe clients.create      # the contract of one operation
moreflow call clients.create '{"firstName":"Ada","lastName":"Lovelace"}'
```

`describe` prints what you need to call the operation correctly: its
description, effect and confirmation policy, the input JSON Schema, example
inputs, and the errors it declares with their recovery. `--related` adds the
operations that usually come next; `--full` prints the complete discovery
document, including the output schema.

The CLI holds no copy of the operation catalog. `find` and `describe` read the
live catalog your token can see, and `call` works for any operation the API
knows, so the installed version never limits what you can call.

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

A successful call prints the operation's output as one line of JSON on stdout,
exactly as the API returns it (no envelope), so it pipes into `jq`:

```sh
moreflow call clients.list '{"limit":5}' | jq -r '.items[].email'
```

For a list operation, `--all` follows `nextCursor` and prints every item on its
own line; `--max-items` stops early:

```sh
moreflow call clients.list '{"status":"lead"}' --all --max-items 500 > leads.jsonl
```

## Failures

A failure prints nothing on stdout and one JSON object on stderr:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "category": "INVALID_ARGUMENT",
    "message": "Operation input is invalid.",
    "recovery": { "operation": "clients.create", "args": { "firstName": "Ada" }, "requiredFields": ["lastName"] },
    "details": { "fieldViolations": [{ "field": "lastName", "code": "INVALID_TYPE" }] },
    "requestId": "req_…"
  },
  "operationId": "clients.create",
  "status": 400,
  "idempotencyKey": "…",
  "next": "moreflow call clients.create '{\"firstName\":\"Ada\"}'",
  "hint": "Add lastName to the input of the next command. moreflow describe clients.create shows what each field takes."
}
```

`error` is the API's error, unchanged. `next` is the command for the recovery
the API names, and `hint` says what is still needed. The exit code names the
error category:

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

## Writes: retries, confirmation, approval

Every `call` carries an idempotency key, and the API runs a write once per key.
The CLI retries a rate limit, a server failure or a network failure with the
same key (`--max-retries`, default 2). If a call still fails with an unknown
outcome, the report includes the key; repeat the command with
`--idempotency-key <key>` and a write that already ran is replayed, not run
twice. Use a new key whenever the input changes.

Some writes need a person's approval. They fail with `CONFIRMATION_REQUIRED`,
and the `hint` gives the exact command to repeat:

- With a browser login, the request waits in Moreflow. The `hint` names the
  page where the person who logged in approves it; then repeat the command
  with the `--approval-token` and `--idempotency-key` it gives. The approved
  write runs once.
- With an API token, repeat the command with `--confirm`. Pass `--confirm`
  only after the person you act for approved that exact change; the CLI never
  adds it for you and refuses `confirm` inside the input.

## Options

| Option | Applies to | Meaning |
| ------ | ---------- | ------- |
| `--profile <name>` | all | The saved profile to use; overrides `MOREFLOW_API_TOKEN` |
| `--base-url <url>` | all | API base URL; overrides `MOREFLOW_API_BASE_URL` and the profile's URL |
| `--timeout-ms <n>` | all | Time limit per request (default 60000) |
| `--max-retries <n>` | all | Retries after a 429, a 5xx or a network failure (default 2) |
| `--oauth`, `--no-browser` | `auth login` | Sign in through the browser; print the URL instead of opening it |
| `--module <id>`, `--limit <n>` | `find` | Filter by module; page size (1 to 100) |
| `--related`, `--full` | `describe` | Add related and next operations; print the whole document |
| `--all`, `--max-items <n>` | `call` | Read every page of a list |
| `--idempotency-key <key>` | `call` | The key of this write |
| `--confirm` | `call` | Approve a write that requires confirmation |
| `--approval-token <token>` | `call` | Retry an approved agent action |

`moreflow --help` and `moreflow <command> --help` print the same reference.

## Related

- [@moreflow/api](https://github.com/moreflow-io/api#readme): the typed
  TypeScript client for the same operations.
- [API guide](https://docs.moreflow.io/#sdks): authentication, scopes, errors
  and every SDK.

## License

MIT
