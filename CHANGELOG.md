# Changelog

All notable changes to `@moreflow/cli` are documented in this file.

## Unreleased

## 0.1.0

- First release: `moreflow modules`, `find`, `describe` and `call` for every public operation, with JSON input and output, cursor pagination (`--all`), idempotent retries, confirmation and approval options, and one JSON failure report with the next command to run.
- Token profiles: `moreflow auth login`, `status`, `use` and `logout` keep API tokens in a file only the owner can read, and `moreflow whoami` shows the account and grant a token acts as. A live token is sent only to the production API.
- Browser login: `moreflow auth login --oauth` signs in with OAuth 2.1 and PKCE over a loopback redirect, so the person chooses the account, the business areas and how much the CLI may do without asking, and gated writes wait for their approval in Moreflow. The login refreshes itself safely across parallel commands, and `logout` ends it on the server.
