# Changelog

All notable changes to `@moreflow/cli` are documented in this file.

## Unreleased

## 0.3.0

- **Breaking — requires the next minor release:** the minimum Node.js version is 22.12. Node.js 20 no longer receives security fixes. (moreflow-d28s0o.2).
- Fix: the repository, issue and README links on npm open this package's own repository instead of a missing page (moreflow-d28s0o.1).

## 0.2.2

### Smaller list responses on 2026-12-22

Use the same filters and pagination with the new operations. Request extra fields by name in the `include` array. The original operations retain their existing defaults.

| Original | Replacement | Extra fields | Earliest removal |
| --- | --- | --- | --- |
| `sites.seo.backlinks.outreach.campaigns.list` | `sites.seo.backlinks.outreach.campaignSummaries.list` | `targets` for drafts and follow-ups | 2027-01-21 |
| `sites.seo.checkRuns.list` | `sites.seo.checkRunSummaries.list` | `google`, `ai`, `error` | 2027-01-21 |
| `videos.shares.list` | `videos.shareSummaries.list` | `views`, `watchAnalytics` | 2027-01-21 |
| `activities.list` | `activities.entries.list` | `integrationEvent`, `userId`, `actorType`, `statusFrom`, `statusTo` | 2027-06-20 |
| `studio.videos.list` | `studio.videoSummaries.list` | `capabilities`, `videoModel`, `failureCode`. Use `studio.videos.get` for production, references and version details. | 2027-06-20 |

The first three operations have a 30-day beta notice period. The formal 180-day notice period for the two stable operations starts with the first owner-verified production response from each successor. Move the removal date later if needed to allow the full period.

- `upload` works for files over 10 MiB after a browser or device login that holds `files:write`. Existing logins need no new sign-in. API tokens still need `integrate:write` for these files.
- When no browser login can reach an operation, the error says so and names what works: an API token scope, with the login command in `hint`, or the Moreflow app.
- `sandbox start` confirms on stderr that the workspace is being created (`SANDBOX_STARTING`), because it can take up to a minute.
- `--select` reports each field that no returned item has with a `SELECT_FIELD_MISSING` notice. The output is unchanged.
- `--table` shows up to 8 readable columns by default and names the hidden ones in a `TABLE_COLUMNS_HIDDEN` notice. Choose columns with `--select`. JSON output still has every field.
- An operation ID or search words in place of a command now suggest the matching `call`, `describe` or `find` command.
- An `UPDATE_AVAILABLE` notice names a newer version at most once a day. The check runs in a background process, so no command waits for it, and is off in CI or with `MOREFLOW_NO_UPDATE_CHECK=1`.
- For backlink health, select `id`, `tiers.highTrust` and `tiers.lowTrust`. Opportunity decisions return `resumeAt` and outreach controls return `cooldownEndsAt`. The old field names are deprecated until 2027-01-21.
- Switch from stable `communications.conversations.list` to `communications.threads.list`. Use `priorityWaitingStartedAt` instead of `priorityWaitingSince` in both `include` and response rows. The original operation is deprecated from 2026-12-22. Its earliest planned sunset is 2027-06-20, subject to at least 180 days after the first owner-verified production response from the successor.
- The `plan` command now checks permissions and input through `operations.preflight.get`. The result includes the target operation ID as `id`.

## 0.2.1

- Filter `find` with `--reachable`, `--effect`, `--kind` and `--sandbox-policy`. Check reachability in `describe` or use `describe --example` to extract the first example input.
- Run `plan` to check input, permissions and policy without executing the operation or requesting approval.
- Use `upload` for local files. It sends up to 10 MiB inline and streams larger files through a signed PUT.
- Use `--select` to keep fields and `--output` to save JSON or NDJSON atomically on `modules`, `find` and `call`. Read indented JSON with `--pretty` or inspect rows with `--table`.
- Diagnose connection and credential problems with `doctor` or check local settings with `doctor --offline`. Sandbox and profile changes now warn when environment credentials override the active profile.
- Stop at the exact `--max-items` boundary without fetching another page. Resume interrupted `call --all` runs with `--cursor` and the remaining item limit.
- Generate Bash, Zsh and Fish scripts with `completion`. Help now highlights sandbox and sign-in choices, and `call` suggests JSON input for misplaced operation flags.

## 0.2.0

- `moreflow auth login --no-browser` keeps polling through a dropped connection until the device code expires, and refuses a `verificationUri` that is not an http(s) URL. `auth status` reports a device login as `kind: "device_code"` and a browser login as `kind: "browser_login"` (moreflow-f0grll).
- `sandbox status`, `auth status` and `whoami` mark a trial `expired` only after its 2-hour hard expiry: every call slides the idle expiry on the server, so a trial in use is never reported expired. The `sandbox start` note says the token is saved in the profile, not printed (moreflow-f0grll).
- Docs: README links point to the developer docs pages (for example `docs.moreflow.io/api/sdks`) instead of the retired one-page `docs.moreflow.io/#…` anchors (moreflow-rgpflh).
- **Breaking:** `moreflow modules`, `find` and `describe` print the discovery response unchanged: `modules` and `find` print one page `{ items, nextCursor }` (previously `{ modules }` and a reshaped list), take `--limit` and `--cursor`, and with `--all` (bounded by `--max-items`) print every item on its own line. `describe --related` adds planning metadata and related operations; `describe --full` adds the output schema, example outputs and platform errors.
- **Breaking:** stderr is strict NDJSON. Every line is one JSON object with `type: "notice"` (deprecations, `APPROVAL_WAITING`, `OAUTH_AUTHORIZE`, `OAUTH_DEVICE_AUTHORIZE`; never ends the command) or `type: "error"`; a failure ends stderr with exactly one error line (`tail -n 1`). CLI-raised errors (`CLI_USAGE`, `OAUTH_*`, `APPROVAL_*`, `CLI_INTERNAL`) share the API's `code`, `category` and `message` shape, so `error.category` and the exit code are unified. `next` and `hint` keep the `--profile`, `--account` and `--base-url` you passed. The API-token prompt reads from `/dev/tty`, never stderr.
- `call --wait-for-approval` (with `--approval-timeout <seconds>`, default 900, at most 3600) polls a pending agent approval and runs the approved retry once. A rejection, expiry or timeout keeps the idempotency key and approval (`approvalId`, `approvalToken`, `reviewUrl`) in the error, and a timeout's `hint` resumes the same wait. `--approval-token` and `--confirm` still work manually.
- **Breaking:** `moreflow auth login` signs in through the browser by default; `--with-token` saves an API token (from the prompt or stdin) for CI and static tokens, and `--oauth` is gone. Without a terminal, pass `--with-token` or `--no-browser`.
- `moreflow auth login --no-browser` signs in with OAuth device authorization (RFC 8628) for SSH, VPS, container and other headless machines: it prints an `OAUTH_DEVICE_AUTHORIZE` notice on stderr with `verificationUri` and `userCode`, the person approves on any device with a browser, and nothing listens on the machine.
- `moreflow sandbox start | status | end` tries Moreflow without an account in a disposable `agent_trial` workspace with demo data (ends 2 hours after creation or after 1 hour idle). `start [--locale de|en]` saves the trial token as profile `sandbox` without printing it, `status` shows the account, expiry, MCP URL and signup pointer, and `end` ends the trial and forgets its profile; `whoami` and `auth status` mark a trial profile.
- Docs: the README and agent skills' upload recipes run unchanged on macOS and Linux (no `base64 -w0`, `stat -c` or Bash 4 `mapfile`), and the signed PUT passes its URL to curl through a config on stdin.
- Profiles keep an optional default client account: `auth login --account <id>` verifies it before saving, `auth use <profile> --account <id> | --clear-account` changes it, and `auth status` and `whoami` print the effective `targetAccount` with its source. `--account` and `MOREFLOW_ACCOUNT_ID` take precedence, and `MOREFLOW_API_TOKEN` never inherits a profile's account.
- The package has no runtime dependencies: the API transport is bundled into the `moreflow` binary, so `npx @moreflow/cli` no longer downloads `@moreflow/api`.

## 0.1.0

- First release: `moreflow modules`, `find`, `describe` and `call` for every public operation, with JSON input and output, cursor pagination (`--all`), idempotent retries, confirmation and approval options, and one JSON failure report with the next command to run.
- Token profiles: `moreflow auth login`, `status`, `use` and `logout` keep API tokens in a file only the owner can read, and `moreflow whoami` shows the account and grant a token acts as. A live token is sent only to the production API.
- Browser login: `moreflow auth login --oauth` signs in with OAuth 2.1 and PKCE over a loopback redirect, so the person chooses the account, the business areas and how much the CLI may do without asking, and gated writes wait for their approval in Moreflow. The login refreshes itself safely across parallel commands, and `logout` ends it on the server.
