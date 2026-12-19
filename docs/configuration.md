# Configuration

All configuration is by environment variable; [.env.example](../.env.example) lists every one. The server validates everything at startup and **refuses to start** on anything unsafe (missing or weak `SECRET_KEY`, proxy mode without trusted proxy IPs, no auth on a public bind, ...), listing every problem at once.

Notification channels (ntfy, webhook) are configured on the Settings page, not by environment variable. See [notifications.md](notifications.md).

> Upgrading from v0.1.x: if `ALERT_WEBHOOK_URL` is still set, it is imported once into the Settings page as the webhook channel on first start, then ignored. See [notifications.md](notifications.md).

## Feature flags

| Variable | Default | What it switches |
|---|---|---|
| `FEATURE_SCHEDULES` | `true` | Schedules page, API and the reconcile loop |
| `FEATURE_BULK_ACTIONS` | `true` | Group and all-device commands (Refresh all, Blackout all, group/all schedule targets) |
| `FEATURE_LOAD_URL` | `true` | Load-URL command and schedules |
| `FEATURE_CLEAR_DATA` | `true` | Clear cache / clear cookies |
| `FEATURE_PREVIEW` | `true` | Page preview on the device page |
| `FEATURE_ACTIVITY_LOG` | `true` | Activity page, API and logging |
| `FEATURE_NOTIFICATIONS` | `true` | Notifications section on the Settings page and sending ntfy/webhook messages. Each channel is still opt-in on the Settings page. |
| `READ_ONLY` | `false` | Status only: every command and edit is blocked |

## Variables

| Variable | Default | Notes |
|---|---|---|
| `SECRET_KEY` | (required) | 32+ random bytes. Encrypts device tokens at rest (AES-256-GCM) |
| `PUBLIC_URL` | | External URL, e.g. `https://kiosks.example.ts.net`. Required for OIDC |
| `HOST` / `PORT` | `0.0.0.0` / `3000` | `AUTH_MODE=none` defaults `HOST` to `127.0.0.1` |
| `DATABASE_PATH` | `./data/kiosk-fleet.db` | `/data/kiosk-fleet.db` in Docker |
| `TZ` | system | Default timezone for schedules and display |
| `AUTH_MODE` | `oidc` | `oidc`, `proxy`, `password`, `none`. See [auth.md](auth.md) |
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
