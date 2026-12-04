const overview = `moreflow: call the Moreflow operations API from a shell.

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

const commands: Readonly<Record<string, string>> = {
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

export const commandNames: readonly string[] = Object.keys(commands);

/** The help text of one command, or the overview. */
export function helpText(command: string | undefined): string {
  return (command !== undefined ? commands[command] : undefined) ?? overview;
}
