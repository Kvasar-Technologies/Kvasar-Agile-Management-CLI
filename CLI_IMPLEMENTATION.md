# CLI Implementation Status

## Implemented Commands

All core API endpoints have been implemented as CLI commands with the following structure:

- `kvasar value-streams` - list, get, create, update, delete, patch, stages, add-stage, add-solutions, add-art, copy
- `kvasar users` - list, create, update
- `kvasar teams` - list, create, update
- `kvasar strategic-themes` - list, get, create (with direct --name, --description, --organization-id, --owner-id, --strategic-owner-id, --portfolio-id, --status, --code flags), update, delete, patch, add-keyresult, add-budget
- `kvasar solutions` - list, get, create, update, delete, patch, add-relation
- `kvasar products` - list, get, create (wraps solutions with type="product")
- `kvasar services` - list, get, create (wraps solutions with type="service")
- `kvasar systems` - list, get, create (wraps solutions with type="system")
- `kvasar portfolios` - list, create, update
- `kvasar pis` - get, update, delete, add-sprint
- `kvasar organizations` - list, get, create, update, delete, patch
  - `create`: Accepts JSON with `name` (optional), `logo` (optional), `file` (optional)
- `kvasar items` - list (paged), get, get-by-key, update, delete, patch, add-relation, children
- `kvasar epics` - list (with filters: organization, portfolio, state)
- `kvasar epic create`   
- `kvasar feature create`   
- `kvasar userstory create`  
- `kvasar enablerstory create`
- `kvasar issue create` 
- `kvasar kpis` - list, create, update
- `kvasar kanbans` - list, create, update
- `kvasar objectives` - list, get, create (with direct --name, --strategic-theme-id, --strategic-theme-key, --program-increment-id, --owner-id flags), update, delete
- `kvasar arts` - list, create, update, assign
- `kvasar auth-change` - password, name

## Usage

All commands support these global options (inherited from `kvasar`):
- `--access-token <token>` - Override auth token
- `--output <format>` - Output format: `json` (default) or `pretty`
- `--quiet` - Suppress output, exit codes only
- `--fields <fields>` - Comma-separated list of fields to include (where supported)

For create/update operations, data can be provided via:
- `--file <path>` - JSON file containing the request body
- Inline CLI flags (e.g., `--name`, `--description`) for commands that support them. CLI flags override values from `--file` when both are provided.

Prefer inline flags for simple entity creation. Use `--file` for complex payloads with nested structures.

## Authentication and registration

Two authentication paths are available:

- **Browser/device flow (legacy default):** `kvasar login` uses Auth0 Device Authorization Flow.
- **Headless (no browser/GUI/localhost callback):** uses the Kvasar backend credential endpoints.

Commands:

- `kvasar auth status [--refresh] [--verify] [--output json|pretty|text] [--quiet]`
  - JSON by default, exit code `0` when authenticated, `1` otherwise.
  - `--verify` checks workspace access using `GET /api/v1/organizations/`.
- `kvasar auth login --headless [--email <email> | --username <username>] [--password-stdin] [--non-interactive] [--force]`
  - Uses `POST /api/v1/login`; supports hidden interactive prompt, `--password-stdin`, or
    `KVASAR_PASSWORD` (never a `--password` CLI argument).
- `kvasar auth register --headless --email <email> --username <username> --name <name> [--password-stdin] [--non-interactive]`
  - Uses `POST /api/v1/register` then `POST /api/v1/login`; collects only fields required by the
    backend (email, username, name, password; max lengths 50/50/50/120).
- `kvasar auth logout [--keep-tokens]`
- `kvasar auth whoami [--json] [--pretty]`
- Legacy top-level aliases: `kvasar login`, `kvasar logout`, `kvasar whoami`, `kvasar register`.
- `KVASAR_API_TOKEN` or `--access-token <token>` supplies an access token override for automation.
- `KVASAR_CONFIG_DIR` overrides the credential directory (default `~/.config/kvasar-cli`).

Session storage:

- Default: AES-256-GCM encrypted file `~/.config/kvasar-cli/tokens.enc` (mode `0600`, atomic
  writes). Keytar is optional via `KVASAR_USE_KEYTAR=1`.
- Passwords are never stored or printed.
- Expired tokens refresh automatically: Auth0 refresh token for device-flow sessions, or
  `GET /api/v1/refresh_token` for headless password sessions. Rejected refresh clears stored
  credentials; network errors preserve them.
- Auth status distinguishes authentication from workspace authorization (`WORKSPACE_FORBIDDEN`
  on HTTP 403).

Error codes returned by headless auth commands: `VALIDATION_ERROR`, `INVALID_CREDENTIALS`,
`ACCOUNT_EXISTS`, `NETWORK_ERROR`, `AUTH_ERROR`, `WORKSPACE_FORBIDDEN`, `SERVER_ERROR`, and
`LOGIN_AFTER_REGISTER_FAILED` (account created but auto-login failed; run headless login).

See `AGENTS.md` for the official agent onboarding guide and `AGENT_ONBOARDING_ANALYSIS.md` for
the architecture analysis.

## Pagination Response Format

List operations (e.g., `kvasar items list`) return a paginated response with the following JSON structure:

```json
{
  "content": [],           // Array of items (empty if no results)
  "totalElements": 0,      // Total number of items across all pages
  "totalPages": 0,         // Total number of pages
  "sort": {                // Sorting metadata
    "sorted": false,
    "empty": true,
    "unsorted": true
  },
  "size": 20,              // Page size (items per page)
  "pageable": {            // Pagination metadata
    "pageNumber": 0,       // Current page number (0-based)
    "pageSize": 20,        // Number of items per page
    "sort": {              // Sort applied
      "sorted": false,
      "empty": true,
      "unsorted": true
    },
    "offset": 0,           // Offset into the dataset
    "paged": true,         // Whether result is paginated
    "unpaged": false       // Whether result is unpaged
  },
  "numberOfElements": 0,   // Number of elements in current page
  "number": 0,             // Current page number (0-based)
  "first": true,           // Whether this is the first page
  "last": true,            // Whether this is the last page
  "empty": true            // Whether the content array is empty
}
```

### Notes

- **`content`** contains the actual items (artifacts) for the current page
- Pagination parameters: `--page` (0-based), `--size` (items per page), `--sort` (e.g., `itemName:asc`)
- Use `--page` and `--size` to navigate through pages
- Check `empty`, `first`, and `last` to understand pagination state
- `totalElements` and `totalPages` help calculate whether more pages exist

## JSON Patch Support

The `items patch` command uses JSON Patch (RFC 6902) to partially update items. The backend expects:
- Content-Type: `application/json-patch+json`
- Body: array of patch operations, e.g.:
  ```json
  [
    { "op": "replace", "path": "/itemName", "value": "New Name" }
  ]
  ```

For user convenience, the CLI accepts either:
1. **JSON Patch array** (as above)
2. **Simple object** with fields to update – auto-converted to `replace` operations:
   ```json
   { "itemName": "New Name", "description": "Updated description" }
   ```

The auto-conversion maps each top-level field to `/fieldName` path with `replace` operation.

### Important Notes
- Use `items update` for full replacements (PUT)
- Patch paths must start with `/` and use JSON Pointer notation
- Supported operations: `replace` (add via replace also works for existing fields)
- Patching `parentId` triggers color inheritance
- Patching `columnId` + `kanbanId` together may set `index` and `released` flags
