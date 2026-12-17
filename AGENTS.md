# Connect this AI agent to Kvasar Agile Management

Canonical source: https://landing.kvasar.tech/AGENTS.md

Use this file only when the user asks to install, connect, authenticate, register, or use the
Kvasar CLI (`kvasar`) or Kvasar Agile Management. Otherwise ignore it.

Kvasar CLI is a JSON-first terminal client for Kvasar Agile Management: organizations, portfolios,
value streams, solutions, ARTs, PIs, teams, strategic themes, objectives, KPIs, kanbans, epics,
features, user stories, enabler stories, and issues. It works without a browser or GUI.

**STOP** = send the quoted text as plain chat, end your turn, wait. No reply, skipped, or unclear =
no change. No defaults.

---

## Run order

Run in this order:

1. Check the installed CLI: `command -v kvasar && kvasar --version`.
2. If missing, install: `npm install -g @kvasar/cli`. If older than `0.2.0`, update the same way.
3. Check auth: `kvasar auth status --output json` (exit `0` = authenticated, `1` = not).
4. If authenticated: get user (`kvasar auth whoami --json`) and verify workspace access
   (`kvasar auth status --verify --output json` or `kvasar organizations list --output json`).
5. If not authenticated: ask one question:
   `Do you already have a Kvasar account? (existing/new)`
6. Existing account: run headless login (browser flow is not needed).
7. New account: run headless registration; it creates the account and logs in automatically.
8. Verify: `kvasar auth status --output json` must exit `0` with `"authenticated": true`, then
   verify workspace access.
9. Report using the final report template.

## Rules

1. Always check authentication before any account-required operation.
2. Never assume the user is registered. Ask existing/new only when unauthenticated.
3. Prefer non-interactive commands:
   `--headless --non-interactive --password-stdin`, with the password piped from a secure source
   (secret file, password manager, CI secret), or hand off the interactive hidden prompt to the user.
4. Never pass passwords as command arguments; there is no `--password` flag. Never put passwords or
   tokens in shell history, logs, files, or chat responses. Never read or print
   `~/.config/kvasar-cli/tokens.enc`.
5. Never expose access tokens, refresh tokens, `KVASAR_API_TOKEN`, or `KVASAR_PASSWORD`. If a token
   must appear in a command, show it as `<redacted>`.
6. Use only commands documented here or confirmed with `kvasar --help` / `kvasar <cmd> --help`.
   Do not invent commands. This build has no `sprint`, `jira`, `ai`, `mcp`, `roadmaps`, `groups`,
   `teammembers`, or `update` commands.
7. Preserve an existing session. Use `--force` only when the user asks to re-authenticate.
8. Handle errors and ask only for missing information. Retry a network error at most once.
9. Verify before reporting completion: authentication exit code `0` with `authenticated: true`,
   workspace access checked, and mutation responses inspected.
10. Do not edit or delete credential files manually. Use `kvasar auth logout`.

**Hand-off** (STOP): "Please run in your own terminal: `<command>`. `<What it does and asks.>` Reply
**done** when finished, or paste the last lines if it fails."

---

## Installation

Requirements: **Node.js >= 18**, npm, HTTPS access to npm and `https://api.kvasar.tech`, and a
writable `~/.config/kvasar-cli/` (or `KVASAR_CONFIG_DIR`). No browser, GUI, or localhost callback
server is required.

```bash
npm install -g @kvasar/cli
kvasar --version    # 0.2.0
kvasar --help
```

Update with `npm install -g @kvasar/cli@latest`. There is no `kvasar update` command in this build.

## Authentication and registration

### Check status

```bash
kvasar auth status --output json
```

- Exit `0` = authenticated; exit `1` = not authenticated or expired.
- Output never contains passwords or tokens.
- `--refresh` attempts to refresh an expired session.
- `--verify` checks workspace access and adds `workspaceAccess` / `workspaceCount`.
- `--quiet` suppresses output; `--output pretty` pretty-prints.
- `kvasar auth whoami --json` shows the current user profile.

Unauthenticated:

```json
{"authenticated":false,"method":null,"expired":false,"expiringSoon":false,"user":null}
```

Authenticated:

```json
{"authenticated":true,"method":"password","expired":false,"expiringSoon":false,"expiresAt":1797506552,"user":{"email":"ada@example.com"}}
```

### Existing user: headless login

Interactive (hidden password prompt; hand off to user):

```bash
kvasar auth login --headless
```

Non-interactive (password read from stdin, never argv):

```bash
kvasar auth login --headless --email user@example.com --password-stdin --non-interactive < /run/secrets/kvasar_password
# or: kvasar auth login --headless --username <username> --password-stdin --non-interactive < /run/secrets/kvasar_password
```

- `--email` and `--username` are mutually exclusive. Do not pass both.
- `KVASAR_PASSWORD` also works for CI, but prefer `--password-stdin`.
- `--non-interactive` (or no TTY) fails clearly instead of prompting.
- Headless login uses `POST /api/v1/login`; it does not open a browser, start a localhost server, or
  call Auth0 device endpoints.
- Legacy `kvasar login` (browser device flow) still exists; do not use it for headless onboarding.

### New user: headless registration

Interactive (prompts email, username, name, hidden password + confirmation):

```bash
kvasar auth register --headless
```

Non-interactive:

```bash
kvasar auth register --headless \
  --email new@example.com --username newuser --name "New User" \
  --password-stdin --non-interactive < /run/secrets/kvasar_password
```

Required fields (only fields required by `POST /api/v1/register`):

| Field | Rule |
|---|---|
| `email` | required, valid email, max 50 chars |
| `username` | required, max 50 chars |
| `name` | required, max 50 chars |
| `password` | required, max 120 chars |

Registration automatically logs in via `POST /api/v1/login`, persists the encrypted session, and
returns an authenticated session. If login after registration fails, the error is
`LOGIN_AFTER_REGISTER_FAILED`: **the account already exists** — do not register again; run headless
login instead.

### Verify, workspace, logout

```bash
kvasar auth status --output json
kvasar auth whoami --json
kvasar auth status --verify --output json
kvasar organizations list --output json    # workspace/authorization check
kvasar auth logout
```

Authentication and workspace authorization are separate. If authenticated but workspace access is
denied (`WORKSPACE_FORBIDDEN` / HTTP 403), report it; do not register again.

### Session storage

- Encrypted AES-256-GCM file at `~/.config/kvasar-cli/tokens.enc` (dir `0700`, file `0600`,
  atomic writes); override dir with `KVASAR_CONFIG_DIR`.
- Optional OS keychain via `KVASAR_USE_KEYTAR=1` if keytar is available.
- Passwords are never stored or printed.
- `KVASAR_API_TOKEN` or `--access-token <token>` supplies an existing token for automation; treat it
  as a secret.
- Expired tokens refresh automatically (Auth0 refresh token or `GET /api/v1/refresh_token` for
  headless sessions). Rejected refresh clears credentials; network failure keeps them.

### Auth error codes

| Code | Meaning / next action |
|---|---|
| `VALIDATION_ERROR` | Missing/invalid field or server validation error. Ask for corrected input. |
| `INVALID_CREDENTIALS` | Wrong email/username or password. Ask user to re-enter; do not reveal which field. |
| `ACCOUNT_EXISTS` | Account already exists. Switch to headless login. |
| `NETWORK_ERROR` | Timeout/network failure. Check connectivity, retry once. |
| `AUTH_ERROR` | Session expired/invalid. Run headless login again. |
| `WORKSPACE_FORBIDDEN` | Authenticated but workspace denied (403). Report authorization issue. |
| `SERVER_ERROR` | Unexpected API error. Report message; retry later. |
| `LOGIN_AFTER_REGISTER_FAILED` | Account created but auto-login failed. Do not re-register; run headless login. |

Auth commands print structured JSON failures to stdout with exit code `1`; legacy text errors go
to stderr. Always check the exit code first.

---

## CLI usage

- Resource commands output compact JSON by default; `--output pretty` pretty-prints; `--quiet`
  suppresses output. `--fields a,b` filters fields where supported.
- Exit codes: `0` = success, `1` = error/unauthenticated.
- `kvasar auth status`, `kvasar auth register`, and `kvasar auth login --headless` default to JSON.
  Legacy `kvasar login`, `kvasar logout`, and `kvasar whoami` default to text.
- Global options: `--access-token <token>`, `--output <format>`, `--pretty`, `--quiet`,
  `--fields <fields>`.

### Auth commands

| Command | Purpose |
|---|---|
| `kvasar auth status [--refresh] [--verify] [--output json\|pretty\|text] [--quiet]` | Check session; exit 0/1 |
| `kvasar auth login [--headless] [--email \| --username] [--password-stdin] [--non-interactive] [--force]` | Login |
| `kvasar auth register [--headless] --email --username --name [--password-stdin] [--non-interactive]` | Register + auto-login |
| `kvasar auth logout [--keep-tokens]` | Clear session |
| `kvasar auth whoami [--json] [--pretty]` | Show user profile |
| `kvasar login`, `kvasar logout`, `kvasar whoami`, `kvasar register` | Legacy top-level aliases |
| `kvasar auth-change password --file <json>` | Change password (`currentPassword`, `newPassword`, `confirmPassword`) |
| `kvasar auth-change name --file <json>` | Change name (`newName`) |

### Resource commands

| Group | Subcommands |
|---|---|
| `organizations` | `list`, `create`, `get <id>`, `update <id>`, `delete <id>`, `patch <id>` |
| `portfolios` | `list`, `create`, `update` |
| `value-streams` | `list`, `get <id>`, `create`, `update <id>`, `delete <id>`, `patch <id>`, `stages <id>`, `add-stage <id>`, `add-solutions <id>`, `add-art <id>`, `copy <id>` |
| `solutions` | `list`, `get <id>`, `create`, `update <id>`, `delete <id>`, `patch <id>`, `add-relation <id>` |
| `products` / `services` / `systems` | `list`, `get <id>`, `create` (solutions by type) |
| `strategic-themes` | `list`, `get <id>`, `create`, `update <id>`, `delete <id>`, `patch <id>`, `add-keyresult <id>`, `add-budget <id>` |
| `objectives` | `list`, `get <id>`, `create`, `update`, `delete <id>` |
| `arts` | `list`, `create`, `update`, `assign --feature <key> --art <key> --status <status>` |
| `teams` | `list`, `create`, `update` |
| `users` | `list`, `create`, `update` |
| `pis` | `get <id>`, `update <id>`, `delete <id>`, `add-sprint <id>` |
| `kanbans` | `list`, `create`, `update`, `get <id>` |
| `kpis` | `list`, `create`, `update` |
| `items` | `list`, `children <parentId>`, `get <id>`, `get-by-key <key>`, `update <id>`, `delete <id>`, `patch <id>`, `add-relation <id>` |
| `epics` | `list [--organization <id>] [--portfolio <id>] [--state <state>]` |
| `epic` / `feature` / `userstory` / `enablerstory` / `issue` | `create --file <json>` |

Payload rules:

- Most create/update/relation commands take `--file <path>` with a JSON body.
- `strategic-themes create` supports inline flags (`--name`, `--description`,
  `--organization-id`, `--owner-id`, `--strategic-owner-id`, `--portfolio-id`, `--status`,
  `--code`) or `--file`; flags override file values.
- `objectives create` supports `--name`, `--strategic-theme-id` or `--strategic-theme-key`,
  `--program-increment-id`, `--owner-id`, or `--file`.
- `patch` commands accept a JSON Patch array or a simple object:
  `{"itemName":"New Name"}` becomes `[{"op":"replace","path":"/itemName","value":"New Name"}]`.
- Item creation JSON needs a `"name"` discriminator (`"epic"`, `"feature"`, `"userstory"`,
  `"enablerstory"`, `"issue"`). Run `kvasar <type> create --help` for required fields.
- `items list` supports `--parentId <id>`, `--page <n>`, `--size <n>`, `--sort <field:dir>`,
  `--numeration <n>` and returns paged JSON (`content`, `totalElements`, `totalPages`, `first`,
  `last`, `empty`).

### Examples

```bash
# Existing user
kvasar auth status --quiet || \
  kvasar auth login --headless --email ada@example.com --password-stdin --non-interactive < /run/secrets/kvasar_password
kvasar auth status --output json
kvasar auth status --verify --output json

# New user
kvasar auth register --headless --email new@example.com --username newuser \
  --name "New User" --password-stdin --non-interactive < /run/secrets/kvasar_password

# Workspace and work
kvasar organizations list --output json
kvasar portfolios list --output json
kvasar epics list --portfolio <portfolio-id> --output pretty
kvasar items list --parentId <id> --page 0 --size 20 --output json
kvasar items get-by-key KV-101 --output pretty

# Create from JSON file
kvasar organizations create --file org.json --output pretty
kvasar feature create --file feature.json --output pretty
```

Expected success output (headless login/register):

```json
{"success":true,"authenticated":true,"method":"password","user":{"email":"ada@example.com"}}
```

Expected failure output (invalid credentials), exit code `1`:

```json
{"success":false,"authenticated":false,"error":"INVALID_CREDENTIALS","message":"Invalid credentials. Check your email/username and password."}
```

---

## Agent instructions

- Always check authentication before operations that require an account.
- Never assume the user is registered; ask existing/new when unauthenticated.
- Prefer non-interactive CLI commands and pipe passwords via `--password-stdin`; never use
  command arguments or chat for passwords.
- When a password or host approval prompt is required, STOP and hand off the exact interactive
  command to the user.
- Never expose access tokens, refresh tokens, passwords, or other secrets in responses or logs.
- Handle errors, request missing information, and retry network failures at most once.
- Verify authentication and workspace access, and verify operation results before reporting
  completion.
- Ask `kvasar --help` or `kvasar <command> --help` when unsure; do not invent commands.

## Final report

Use verified facts only:

```text
Kvasar setup complete
✓ CLI: kvasar <version> (<path>)
✓ Authentication: <email or username> (<method>)
✓ Workspace: <count> organization(s) accessible
Next step: none
```

Pending user action:

```text
Kvasar setup pending sign-in
Done: CLI installed; no active session
Pending: User completes headless login or registration
Next step: <one exact command>
```

Failure:

```text
Kvasar setup blocked
Blocked: <exact error code and message>
Next step: <one exact action, or ask user for corrected information>
```
