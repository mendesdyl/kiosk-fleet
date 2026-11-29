# Design decisions

Short records of choices that are not obvious from the code.

## Architecture

**Server-rendered HTML + htmx + SSE, no SPA.** The UI is a handful of pages and fragments. Hono JSX renders on the server, htmx swaps fragments, and one SSE stream tells the page *which* device changed; the page then re-fetches that card. There is no build step for the frontend and no client state to get out of sync. The small `app.js` only adds relative times, toast dismissal and error toasts; the app works without it.

**Providers + capability flags.** The scheduler, UI and API ask "does this device's provider have capability X?", never "is this Kiosker?". New apps are added by implementing one interface and registering it (see [adding-a-provider.md](adding-a-provider.md)).

**Blackout windows are desired state.** Instead of firing "blackout on at 22:00" and "off at 07:00" events, a reconcile loop computes the desired state every minute and corrects drift. Missed events, restarts and offline devices then need no special handling. Window schedules only control sleep (blackout or screen power); other actions are *trigger* schedules, so the two never fight.

**Sleep method from capabilities.** `screenPower` (true off) when a provider can also report screen state, otherwise `blackout`. Kiosker always uses blackout: iOS cannot turn the screen off from an app.

**Leases on scheduled blackouts.** Every scheduled blackout carries an `expire` a few minutes past the window end (capped at `BLACKOUT_LEASE_MAX_HOURS` and renewed). A dead dashboard can't leave a display black for a day.

**Manual override until the next boundary.** A manual blackout or wake on a device that a window governs pauses reconcile for that device until the next start or end of any applicable window. Otherwise the loop would undo the human within a minute. A Resume button ends it early.

**One-shot runs are rows, not timers.** Trigger schedules plan `schedule_runs` rows (one per device per occurrence). Retries with exponential backoff (1, 2, 4, 8 min by default) update the row, so they survive restarts. When a device comes back online its pending runs execute at once. Occurrences missed by more than 15 minutes while the server was down are logged as missed rather than fired late (refreshing at 11:00 for a 06:55 schedule is rarely wanted).

**Disabled features are 404, not hidden.** Middleware guards routes, and the command service refuses actions whose feature is off, so the JSON API cannot reach a disabled feature either.

## Security

- **Device tokens:** AES-256-GCM with a key derived (HKDF) from `SECRET_KEY`; only `repo.connectionFor()` decrypts, only to talk to the device. No endpoint returns them, logs are passed through a redactor, and the edit form treats the field as write-only.
- **Sessions:** random 256-bit id in an `HttpOnly`, `SameSite=Lax` cookie; the database stores only its SHA-256. Lax (not Strict) is required so the cookie survives the top-level redirect back from an OIDC provider.
- **CSRF:** per-identity token (session-bound, or HMAC of the proxy identity) required on every POST/PATCH/DELETE, plus `Origin` and `Sec-Fetch-Site` checks.
- **Refuse unsafe startup:** missing/weak `SECRET_KEY`, proxy mode without trusted proxies, no auth on a public bind.
- **CSP** without `unsafe-inline` or `unsafe-eval` (htmx is configured with `allowEval: false` and no inline indicator styles).
- **Password hashing:** scrypt from `node:crypto` (N=2^17) instead of argon2, to avoid a native dependency. The encoded hash uses `:` and base64url, so it needs no quoting in `.env` files.

## Runtime and tooling

- **Node 22+, ESM, TypeScript strict** (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`). Built with `tsc`; dev and tests run TypeScript directly via `tsx` / Vitest.
- **Bun:** not supported at the moment. `better-sqlite3` is a Node native addon; Bun would need `bun:sqlite` and `drizzle-orm/bun-sqlite` in `src/db/client.ts`, and that path is not tested. The rest (Hono, node:http client, Web APIs) is runtime-neutral.
- **node:http client instead of `fetch`:** per-device "verify TLS" needs `rejectUnauthorized` per request, which global `fetch` only offers through undici's dispatcher (an extra direct dependency).
- **Docker:** multi-stage. Build on `node:22-alpine`; the runtime is plain Alpine plus the `node` binary, `tini`, and production `node_modules` with the sqlite addon's C sources stripped. Runs as uid 1000, read-only root filesystem friendly (only `/data` is written), healthcheck on `/healthz`. No Tailscale sidecar: run it on a host already on the tailnet.

## Dependencies

Runtime (each one earns its place):

| Package | Why |
|---|---|
| `hono`, `@hono/node-server` | Small, fast, standards-based server with built-in JSX, cookies and SSE streaming |
| `better-sqlite3` | Synchronous, fast, mature SQLite. Node's built-in `node:sqlite` is still settling and Drizzle's stable release has no driver for it |
| `drizzle-orm` | Typed queries and SQL migrations without a heavy ORM runtime (`drizzle-kit` is dev-only, for generating migrations) |
| `zod` | Validation of env, forms, API bodies and per-provider connection settings |
| `openid-client` | Certified, well-maintained OIDC relying party (Authorization Code + PKCE, discovery, ID token validation, RP-initiated logout) |
| `luxon` | Correct timezone and DST arithmetic for blackout windows (wall-clock times in IANA zones) |
| `croner` | Cron parsing with timezone support for advanced trigger schedules |
| `htmx.org`, `htmx-ext-sse` | Served as static files (no bundler); fragment swaps and SSE-triggered refreshes |

Dev: `typescript`, `tsx`, `vitest`, `@biomejs/biome` (lint + format in one tool), `drizzle-kit`, and type packages.

Deliberately **not** added: a concurrency limiter (10 lines in `src/core/limit.ts`), a logger (JSON lines with redaction in `src/logger.ts`), a session library, a CSS framework, a bundler.
