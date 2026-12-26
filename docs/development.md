# Development

## Prerequisites

- Node 22+ and pnpm (`corepack enable` picks the pinned version).
- `pnpm install`. This also installs the git pre-commit hook, which runs [gitleaks](https://github.com/gitleaks/gitleaks) on staged changes. Install gitleaks or have Docker running.

## One command

```bash
pnpm run dev:mock
```

This starts six simulated Kiosker iPads (`127.0.0.1:18081-18086`, control API on `:18080`), seeds them into `./data/dev.db`, and runs the dashboard on http://127.0.0.1:3000 with `AUTH_MODE=none`. A dev-only `SECRET_KEY` is generated on the first run and kept in `./data/dev-secret-key` (git-ignored), so the device tokens in `dev.db` stay readable between runs. Variables you export yourself (`PORT`, `FEATURE_*`, …) take precedence. Ctrl-C stops everything.

## The manual way

```bash
pnpm run mock            # six fake Kiosker devices + control API on :18080
```

In another terminal:

```bash
export SECRET_KEY=$(pnpm -s run gen-secret) AUTH_MODE=none DATABASE_PATH=./data/dev.db
pnpm run mock:seed       # adds the fake devices
pnpm run dev             # http://127.0.0.1:3000
```

## Simulated kiosks

The mock implements all 15 Kiosker endpoints with real 401/403/400 behaviour. It can fake an app in the background, an offline device, slow responses, an IP filter, a low battery, and 401/403 responses. The control API that toggles these is documented in [mock/server.ts](../mock/server.ts).

## Scenarios

Scenarios script a sequence of mock behaviours over time, for testing notifications and schedules end to end.

```bash
pnpm run scenario --list                         # list scenarios
pnpm run scenario <name> [device] [--minutes N]  # run one against the running mock
```

| Scenario | What happens |
|---|---|
| `offline` | A kiosk goes unreachable for a while, then returns |
| `flapping` | A kiosk goes up and down repeatedly |
| `low-battery` | Battery drains below the threshold while unplugged, then charges |
| `token-revoked` | A kiosk starts answering 401, then recovers |
| `slow` | Responses are slower than the poll timeout |
| `background` | The Kiosker app goes to the background (no answer), then returns |
| `reset` | Every mock device goes back to its starting state |

The device defaults to `"Living room"` (the healthy one). Ctrl-C stops a scenario and restores the device. With the dashboard on its default 30 s poll interval and "Down after" at 1 minute, `pnpm run scenario offline --minutes 2` produces a down and a back-online notification in about three minutes.

For example, to test notifications: set "Down after" to 1 minute and an ntfy topic on the Settings page (see [notifications.md](notifications.md)), then run `pnpm run scenario offline`. Scenarios are defined in [mock/scenarios.ts](../mock/scenarios.ts).

## Commands

| Command | |
|---|---|
| `pnpm run dev:mock` | Mock fleet, seed and dashboard in one command |
| `pnpm run dev` | Server with reload |
| `pnpm run mock` / `pnpm run mock:seed` | Fake Kiosker fleet |
| `pnpm run scenario` | Run a mock scenario |
| `pnpm test` | Vitest (unit, integration, provider contract) |
| `pnpm run lint` / `pnpm run typecheck` | Biome / `tsc --noEmit` |
| `pnpm run smoke:agent` | Run the Linux kiosk agent with real Chromium (needs Docker) |
| `pnpm run build` / `pnpm start` | Compile to `dist/` and run |
| `pnpm run hash-password` | Generate `ADMIN_PASSWORD_HASH` |
| `pnpm run db:generate` | Generate a migration after a schema change |

Run what CI runs before opening a pull request:

```bash
pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build
```

If you changed `agent/`, also run `pnpm run smoke:agent`. CI runs it on every pull request.

## Schema changes

Edit `src/db/schema.ts`, then run `pnpm run db:generate` and commit the new migration.

## Renaming the project

The project name lives in `src/meta.ts` and `package.json`.
