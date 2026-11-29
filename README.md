# kiosk-fleet

**An open-source UI to manage kiosks.** It is a small web dashboard over the remote-control APIs of kiosk apps: see every display's status at a glance, send commands to one device, a group or all of them, and run reliable server-side schedules.

- **Supported today:** [Kiosker](https://kiosker.io) on iOS / iPadOS (API v1.2).
- **Planned:** Fully Kiosk Browser and FreeKiosk on Android (documented provider stubs exist; see [docs/adding-a-provider.md](docs/adding-a-provider.md)).
- **Not affiliated** with Kiosker, Fully Kiosk Browser, FreeKiosk or their authors. Names are used only to say which apps this tool talks to.

> Screenshots: _placeholder. Add images of the device grid, a device page and the schedule editor here._

## What it does

- Add, edit, disable and remove devices from the UI, with a **Test connection** button that tells 401, 403, timeout and OK apart before you save.
- Live status of every device (online dot, battery and charging, blackout and screensaver badges, last seen), pushed to the browser over Server-Sent Events.
- Commands to a device, a group or all: refresh, go home, back/forward, load URL, blackout on/off, screensaver enable/disable/dismiss, clear cache/cookies. A big **Refresh all** button.
- **Schedules that survive offline devices and restarts.** Blackout windows (e.g. 22:00–07:00) are enforced as desired state every minute. One-off actions (e.g. refresh at 06:55) retry with backoff while a device is away.
- Manual override: blacking out or waking a device by hand pauses its schedule until the next boundary ("Manual override until 07:00", with a Resume button).
- Mobile-first, dark-mode friendly, installable as a home-screen app (PWA manifest).
- Auth by OIDC (default), reverse-proxy headers, a single admin password, or none on loopback: one env var to switch. Admin and viewer roles.
- Every optional feature can be switched off by env var. Disabled features are hidden **and** return 404.

The UI only shows actions the device's app actually supports. Kiosker, for example, has no screenshot API and iOS cannot turn the screen off from an app, so "sleep" is a blackout overlay and there is no fake screenshot. Instead there is an optional **page preview** (an iframe of the page the device is configured to show), clearly labelled as not the live screen.

## Quick start (Docker Compose)

```bash
git clone https://github.com/<you>/kiosk-fleet.git && cd kiosk-fleet
cp .env.example .env
```

Edit `.env`: set `SECRET_KEY` (generate with `openssl rand -base64 32`), `PUBLIC_URL`, and the settings for your auth mode ([docs/auth.md](docs/auth.md)). Then:

```bash
docker compose up -d
```

Open the dashboard through your reverse proxy (Compose binds it to `127.0.0.1:3000`). Add a device from the UI with its host, port (Kiosker: 8081) and API token. See [docs/kiosker-setup.md](docs/kiosker-setup.md) for preparing each iPad, and [docs/network-isolation.md](docs/network-isolation.md) for keeping old devices isolated on Tailscale.

The container runs as a non-root user, works with a read-only root filesystem, has a healthcheck, and keeps everything in one SQLite file on the `/data` volume. It does not include Tailscale: run it on a host that is already on your tailnet.

## Try it without any kiosks

```bash
pnpm install
pnpm run mock            # six fake Kiosker devices on 127.0.0.1:18081-18086 + control API on :18080
```

In another terminal:

```bash
export SECRET_KEY=$(pnpm -s run gen-secret) AUTH_MODE=none DATABASE_PATH=./data/dev.db
pnpm run mock:seed       # adds the fake devices
pnpm run dev             # http://127.0.0.1:3000
```

The mock implements all 15 Kiosker endpoints with real 401/403/400 behaviour and can simulate an app in the background, an offline device, slow responses, an IP filter and a low battery. See [mock/server.ts](mock/server.ts) for the control API.

## Feature flags

| Variable | Default | What it switches |
|---|---|---|
| `FEATURE_SCHEDULES` | `true` | Schedules page, API and the reconcile loop |
| `FEATURE_BULK_ACTIONS` | `true` | Group and all-device commands (Refresh all, Blackout all, group/all schedule targets) |
| `FEATURE_LOAD_URL` | `true` | Load-URL command and schedules |
| `FEATURE_CLEAR_DATA` | `true` | Clear cache / clear cookies |
| `FEATURE_PREVIEW` | `true` | Page preview on the device page |
| `FEATURE_ACTIVITY_LOG` | `true` | Activity page, API and logging |
| `FEATURE_ALERTS` | `false` | Offline / low-battery / back-online webhook notifications |
| `READ_ONLY` | `false` | Status only: every command and edit is blocked |

## Configuration

All configuration is by environment variable; [.env.example](.env.example) lists every one. The server validates everything at startup and **refuses to start** on anything unsafe (missing or weak `SECRET_KEY`, proxy mode without trusted proxy IPs, no auth on a public bind…), listing every problem at once.

| Variable | Default | Notes |
|---|---|---|
| `SECRET_KEY` | (required) | 32+ random bytes. Encrypts device tokens at rest (AES-256-GCM) |
| `PUBLIC_URL` | | External URL, e.g. `https://kiosks.example.ts.net`. Required for OIDC |
| `HOST` / `PORT` | `0.0.0.0` / `3000` | `AUTH_MODE=none` defaults `HOST` to `127.0.0.1` |
| `DATABASE_PATH` | `./data/kiosk-fleet.db` | `/data/kiosk-fleet.db` in Docker |
| `TZ` | system | Default timezone for schedules and display |
| `AUTH_MODE` | `oidc` | `oidc`, `proxy`, `password`, `none`. See [docs/auth.md](docs/auth.md) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | | OIDC mode |
| `OIDC_SCOPES` | `openid profile email` | |
| `OIDC_GROUPS_CLAIM` | `groups` | |
| `OIDC_ADMIN_GROUP`, `OIDC_VIEWER_GROUP` | | If neither is set, every signed-in user is an admin |
| `PROXY_USER_HEADER` | `X-authentik-username` | Proxy mode |
| `PROXY_GROUPS_HEADER` / `PROXY_GROUPS_SEPARATOR` | `X-authentik-groups` / `\|` | Proxy mode |
| `PROXY_ADMIN_GROUP`, `PROXY_VIEWER_GROUP` | | Proxy mode roles |
| `TRUSTED_PROXY_IPS` | | Required in proxy mode. IPs/CIDRs, comma-separated |
| `ADMIN_PASSWORD_HASH` | | Password mode. Generate with `pnpm run hash-password` |
| `I_UNDERSTAND_AUTH_IS_DISABLED` | `false` | Allows `AUTH_MODE=none` on a non-loopback bind |
| `SESSION_TTL_HOURS` | `168` | |
| `POLL_INTERVAL_SECONDS` | `30` | Also editable in Settings |
| `POLL_TIMEOUT_MS` | `5000` | Per request |
| `POLL_CONCURRENCY` | `8` | Devices polled / commanded at once |
| `SCHEDULE_RETRY_ATTEMPTS` / `SCHEDULE_RETRY_BASE_SECONDS` | `5` / `60` | Backoff 1, 2, 4, 8 min (about 15 min) |
| `BLACKOUT_GRACE_MINUTES` | `5` | Scheduled blackouts expire this long after the window ends |
| `BLACKOUT_LEASE_MAX_HOURS` | `12` | Longer windows are renewed in pieces |
| `ACTIVITY_RETENTION_DAYS` | `30` | Also editable in Settings |
| `ALERT_WEBHOOK_URL` | | Alerts |
| `ALERT_OFFLINE_MINUTES` / `ALERT_LOW_BATTERY_PERCENT` | `10` / `20` | Alerts |

## How schedules stay reliable

- **Blackout windows are desired state.** Every minute, for every device, the server computes "should this display be dark right now?" and fixes the device if it disagrees. A missed minute, a restart in the middle of the night, or an iPad that was offline at 22:00 all catch up on the next pass, or immediately when the device comes back online.
- **Blackouts carry an expiry.** A scheduled blackout is sent with an expiry a few minutes past the window end and renewed during the window. If the dashboard dies, the display still wakes up on time instead of staying black for Kiosker's 24-hour default.
- **One-off actions retry.** "Refresh at 06:55" is stored as a run per device and retried with backoff (default 5 attempts over about 15 minutes) while the device is unreachable, then logged as failed. Runs live in the database, so retries survive restarts.
- **Timezones and DST** use Luxon and croner: a 22:00–07:00 window always ends at 07:00 local time, however long the night.

## Documentation

- [docs/auth.md](docs/auth.md): auth modes, Authentik walkthrough, reverse proxies
- [docs/kiosker-setup.md](docs/kiosker-setup.md): preparing each iPad
- [docs/network-isolation.md](docs/network-isolation.md): isolating old devices with Tailscale tags and access rules
- [docs/adding-a-provider.md](docs/adding-a-provider.md): the provider interface, capabilities and contract tests
- [docs/api-notes.md](docs/api-notes.md): Kiosker endpoints used and spec quirks
- [docs/decisions.md](docs/decisions.md): design decisions and why each dependency is here
- [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md)

## Development

Node 22+ and pnpm. `pnpm install`, then:

| Command | |
|---|---|
| `pnpm run dev` | Server with reload |
| `pnpm run mock` / `pnpm run mock:seed` | Fake Kiosker fleet |
| `pnpm test` | Vitest (unit, integration, provider contract) |
| `pnpm run lint` / `pnpm run typecheck` | Biome / `tsc --noEmit` |
| `pnpm run build` / `pnpm start` | Compile to `dist/` and run |
| `pnpm run hash-password` | Generate `ADMIN_PASSWORD_HASH` |

The project name lives in `src/meta.ts` and `package.json` if you want to rename it.

## License

MIT. See [LICENSE](LICENSE).
