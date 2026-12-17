# Agent Onboarding & Headless Auth — Architecture Analysis

This document records the investigation of the existing Kvasar CLI before implementing agent
onboarding, headless login, and headless registration.

## 1. Existing CLI architecture

- **Language/runtime:** TypeScript (ESM), Node.js `>=18`.
- **Framework:** `commander` v14. Commands are constructed in `src/commands/*.ts` and registered in
  `src/commands/index.ts` via `registerAllCommands(program)`.
- **Entry point:** `src/index.ts` (`kvasar` binary → `dist/index.js`). It initializes
  `authService` before parsing, handles global options (`--access-token`, `--output`, `--pretty`,
  `--quiet`, `--fields`), and calls `program.parseAsync()`.
- **Build/distribution:** `tsup` bundles `src/index.ts` and `src/mcp.ts` into `dist/`; package is
  published to npm as `@kvasar/cli` with bin `kvasar`. `package.json` `files` previously included
  only `dist`.
- **Dependencies:** `@inquirer/prompts`, `commander`, `keytar`, `openid-client`, `jose`, `zod`,
  `@modelcontextprotocol/sdk`.
- **Tests:** `vitest`; existing tests covered item commands and help validation (15 tests).

### Registered commands (before changes)

Top-level: `login`, `logout`, `whoami`, plus resource groups:
`value-streams`, `users`, `teams`, `strategic-themes`, `solutions`, `portfolios`, `pis`,
`organizations`, `items`, `epics`, `epic`, `feature`, `userstory`, `enablerstory`, `issue`,
`kpis`, `kanbans`, `objectives`, `arts`, `auth-change`, `products`, `services`, `systems`.

Unregistered/legacy files: `src/commands/roadmaps.ts`, `groups.ts`, `teammembers.ts` (not
registered in `commands/index.ts`); `src/commands/auth/index.ts` existed but was unused;
`src/mcp.ts` is a stub that prints “MCP server is disabled in this build”. A commit on another
branch implements feature/update infrastructure but it is not part of `main`.

### Backend communication

- `src/core/client.ts` (`KvasarClient`) wraps `fetch` to `CONFIG.api.baseUrl` (default
  `https://api.kvasar.tech`) and sends `Authorization: Bearer <accessToken>` with every request.
- `src/utils/client.ts#getClient()` resolves a token via `authService.getAccessToken()` before
  constructing a client.
- `src/utils/output.ts#formatOutput` prints compact JSON by default or pretty JSON; `--quiet`
  suppresses output.
- `src/core/config.ts` holds Auth0 defaults (`https://kvasar-pro.eu.auth0.com`, embedded public
  client ID, audience `https://api.kvasar.tech/api/v1/`), API base URL, and token key names.

## 2. Existing authentication and session management

### Implemented flow (before changes)

- `src/auth0/device-flow.ts` implements Auth0 Device Authorization Flow:
  - `POST /oauth/device/code` with `client_id`, `audience`,
    `scope=openid profile email offline_access`.
  - Polls `POST /oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`.
  - Refreshes via `grant_type=refresh_token`.
- `src/core/auth.ts#AuthService`:
  - Loads `accessToken`, `refreshToken`, `expiresAt`, `idToken` from `tokenStore`.
  - `isAuthenticated()` checks expiry with a 60-second buffer.
  - `getAccessToken()` refreshes via Auth0 if expired and a refresh token exists; otherwise throws
    `Not authenticated. Run \`kvasar login\` first.`
  - `login()` ran the device flow and, notably, waited for the user to press Enter before polling
    (`process.stdin.once('data', ...)`), which could hang headless terminals.
  - `whoami()` decoded `id_token` payload for display; on decode failure it returned
    `{ rawToken: idToken }` (a leak risk).
  - `logout()` cleared tokens and printed a message from inside the service.
- `src/core/token-store.ts`:
  - Defaults to an encrypted file fallback at `~/.config/kvasar-cli/tokens.enc` (AES-256-GCM with
    PBKDF2, `0600` file) because keytar causes issues on headless/serial terminals.
  - Optional keytar when `KVASAR_USE_KEYTAR=1`.
  - Read-modify-write per key (no batch write), so a multi-key session update could be left
    partially written if interrupted.
- Global `--access-token` set an in-memory override. Help text and the stale `AGENTS:md`
  referenced `KVASAR_API_TOKEN`, but the code did not actually read that env variable.
- `kvasar login` (Auth0 device flow) was the only login path; there was **no registration
  command** and no headless credential flow.

### Backend contracts found in `api-docs.txt` (OpenAPI 3.0.1)

The OAS description includes an `auth-resource` tag with direct credential endpoints:

- `POST /api/v1/register`
  - Body schema `Register`: required `email`, `password`, `username`, `name`
    (`email`/`username`/`name` maxLength 50; `password` maxLength 120).
  - Responses: `201 Created` with `User`, `400 Bad request`.
- `POST /api/v1/login`
  - Body schema `UserLogin`: required `password`; optional `email`, `username`.
  - Responses: `200` with `UserTokenState { access_token, expiresIn }`; `400`, `404`
    (“User does not exist.”).
- `GET /api/v1/refresh_token`
  - Summary “Get new access token”; returns `UserTokenState` (`200`/`400`).
- Additional account endpoints: `POST /api/v1/logout`, `PUT /api/v1/change_password`,
  `PUT /api/v1/change_name`, `GET/POST/PUT /api/v1/users/`, `GET /api/v1/users/{id}`.
- Organization/workspace data is available at `GET /api/v1/organizations/` (used by
  `kvasar organizations list`).

No new backend endpoint was invented; headless auth/registration reuses the existing
`/api/v1/register`, `/api/v1/login`, `/api/v1/refresh_token`, and `/api/v1/organizations/`
contracts.

## 3. Documentation and agent integration findings

- `AGENTS:md` (misnamed with a colon) was not packaged and described commands that do not exist
  (`kvasar-cli` package name instead of `@kvasar/cli`, `epic list`, `sprint`, `ai`, `jira`,
  `kvasar mcp`, `--access-token` examples, `KVASAR_API_TOKEN` unsupported). It could not be
  followed reliably.
- `README.md` only documented browser `kvasar login`, not registration or headless usage.
- `CLI_IMPLEMENTATION.md` accurately listed resource commands but claimed tokens were stored in
  keychain/keytar by default (actually encrypted-file fallback by default).
- The official landing domain is `https://landing.kvasar.tech` (Next.js static `public/`), so
  the official downloadable document URL is `https://landing.kvasar.tech/AGENTS.md`, served from
  `landing_kvasar_tech/public/AGENTS.md`. The public repository URL is
  `https://github.com/Kvasar-Technologies/Kvasar-Agile-Management-CLI`, which also has a `main`
  copy (`AGENTS.md` bundled in the npm package).

## 4. Changes implemented

### Core auth API layer

- Added `src/core/auth-api.ts`:
  - Typed `registerUser`, `loginUser`, `refreshKvasarToken`, `verifyKvasarWorkspace` using
    `fetch` with timeouts and no password/token logging.
  - Client-side validation matching the OAS schema (required fields, max lengths, basic email
    format).
  - Error mapping (`AuthApiError` codes): `VALIDATION_ERROR`, `INVALID_CREDENTIALS`,
    `ACCOUNT_EXISTS`, `NETWORK_ERROR`, `AUTH_ERROR`, `WORKSPACE_FORBIDDEN`, `SERVER_ERROR`,
    `LOGIN_AFTER_REGISTER_FAILED`; error messages sanitize the submitted password if echoed.
  - Safe public-user extraction from API `User` objects and JWT claims; JWT `exp`/expiresIn
    normalization; no raw-token fallback.

### Session storage

- `src/core/token-store.ts`:
  - Added `authMethod` and safe `userProfile` storage keys.
  - Added atomic `setMany()` to persist the complete session in a single encrypted write.
  - Enforced `0600` file mode and kept directory `0700`; added `KVASAR_CONFIG_DIR` override for
    sandboxed/test/CI environments.
  - `clearAll()` clears all auth keys.

### Auth service

- `src/core/auth.ts`:
  - Added `loginHeadless(credentials)` using `POST /api/v1/login` and
    `registerHeadless(payload)` using `POST /api/v1/register` then login.
  - Persists session securely, never stores passwords, and reports
    `LOGIN_AFTER_REGISTER_FAILED` if login fails after account creation.
  - Supports `KVASAR_API_TOKEN` env override; tracked auth method (`password`, `auth0-device`,
    `env`, `override`, `stored`).
  - `whoami()` returns only whitelisted profile fields and never returns raw tokens.
  - `getStatus()` returns `{ authenticated, method, expired, expiringSoon, expiresAt, user }`
    plus optional `workspaceAccess`/`workspaceCount` from `--verify`.
  - Refresh supports Auth0 refresh tokens and backend `GET /api/v1/refresh_token`; rejected
    refresh clears credentials, network failure preserves them.
  - `logout()` no longer logs from the service; no longer prints on refresh failure.
  - Legacy Auth0 device flow remains available and no longer waits for Enter before polling.

### CLI commands

- New `kvasar auth` group:
  - `auth status [--refresh] [--verify]` — JSON by default, exit 0/1.
  - `auth login [--headless] [--email|--username] [--password-stdin] [--non-interactive] [--force]`.
  - `auth register [--headless] --email --username --name [--password-stdin] [--non-interactive]`.
  - `auth logout`, `auth whoami`.
- Legacy top-level `login`, `logout`, `whoami` remain, and top-level `register` is added.
- Password input is accepted only via hidden interactive prompt, `--password-stdin`, or
  `KVASAR_PASSWORD`; no `--password` argument exists. Interactive input requires a TTY and
  `--non-interactive`/no-TTY fails with a clear message instead of hanging.
- Auth commands read merged local/global options so `--output`, `--quiet`, etc. work after the
  subcommand; global output flags are propagated to resource actions in `src/index.ts`.
- Fixed CLI reported version from `0.1.0` to `0.2.0` (matches `package.json`).

### Documentation and packaging

- Added `AGENTS.md` (official agent guide) and bundled it in the npm package (`package.json`
  `files`, `.npmignore`).
- Replaced stale `AGENTS:md` content with a pointer to `AGENTS.md`.
- Updated `README.md` and `CLI_IMPLEMENTATION.md` auth documentation.
- Added `examples/agent-onboarding.sh`.
- Added automated tests in `src/core/__tests__/auth.test.ts` and
  `src/commands/__tests__/auth-commands.test.ts` covering authenticated sessions, missing
  sessions, registration, headless login, validation errors, duplicates, invalid credentials,
  expired sessions/refresh, network errors, no-browser/no-localhost flow, non-interactive stdin
  input, persistence, workspace verification, and secret non-disclosure.

## 5. Security and reliability review

- Passwords/tokens are never stored in plaintext, printed, or placed in CLI arguments/history;
  `--password-stdin`/hidden prompt/env secret are supported; error sanitization replaces any
  echoed password.
- Credential file encrypted with AES-256-GCM, mode `0600`, atomic multi-key writes; encrypted
  content verified by tests not to contain password/token plaintext.
- Token expiry checked with 60-second buffer; refresh attempts backend/Auth0 and clears on auth
  rejection; network failure keeps credentials.
- Authentication (who is signed in) is separate from workspace authorization (`scripts`/API 403 →
  `WORKSPACE_FORBIDDEN`, `organizations list`, `auth status --verify`).
- Duplicate registration mapped to actionable `ACCOUNT_EXISTS`; interrupted registration after
  server-side account creation mapped to `LOGIN_AFTER_REGISTER_FAILED` with login instructions.
- Existing resource commands and legacy auth commands remain registered and functional.
