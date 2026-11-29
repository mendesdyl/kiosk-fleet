# Kiosker API notes

Kiosker remote API **v1.2**. Spec: <https://swagger.kiosker.io/api/kiosker_1_2_0.json> (OpenAPI). Implementation: [`src/providers/kiosker/index.ts`](../src/providers/kiosker/index.ts). Mock: [`mock/kiosker.ts`](../mock/kiosker.ts).

## Connection

- Base URL `http(s)://{host}:{port}/api/v1`, default port **8081**.
- `Authorization: Bearer <token>`. The token is per device and generated in the Kiosker app.
- JSON request and response bodies. We always send `Content-Type: application/json` and a body (`{}` when none is needed) on POST.

## Endpoints used

| Method | Path | Body | Used for |
|---|---|---|---|
| GET | `/ping` | | Reachability. Success means Kiosker is running **in the foreground** |
| GET | `/status` | | Battery, model, OS, app name/version |
| POST | `/navigate/home` | | Go home |
| POST | `/navigate/refresh` | | Refresh |
| POST | `/navigate/forward`, `/navigate/backward` | | History navigation |
| POST | `/navigate/url` | `{ url }` (required) | Load URL |
| POST | `/clear/cookies`, `/clear/cache` | | Clear data |
| POST | `/screensaver/interact` | | Dismiss screensaver (simulated touch; does not reset the idle timer) |
| GET | `/screensaver/state` | | `screensaver: { disabled, visible }` |
| POST | `/screensaver/state` | `{ disabled?, visible? }` | Enable / disable the screensaver |
| POST | `/blackout` | `{ visible, text?, background?, foreground?, icon?, expire? }` | Blackout on / off |
| GET | `/blackout/state` | | Current blackout |

Not used: `POST /print` (deliberately not exposed in the UI).

Each poll is `ping`, then `status`, `screensaver/state` and `blackout/state` in parallel. If ping fails, the other calls are skipped and the device is offline. If one of the three fails, the device stays online and the failure is shown as a warning.

## Response shape

```json
{ "error": false, "reason": null, "function": "status", "status": { … }, "blackout": { … }, "screensaver": { … } }
```

Errors: `{ "error": true, "reason": "Unauthorized" }`.

| HTTP | Meaning | Dashboard message |
|---|---|---|
| 200 + `error: false` | OK | |
| 200 + `error: true` | App-level failure | "Kiosker error: {reason}" |
| 400 | Bad body (e.g. missing `url` or `visible`) | "Bad request" |
| 401 | Wrong token | "Unauthorized: the API token is wrong…" |
| 403 | Caller IP not in Kiosker's API IP filter | "Forbidden: this dashboard's IP is not in Kiosker's API IP filter…" |
| no answer | Kiosker backgrounded, iPad locked/asleep, offline | "Unreachable or Kiosker not in foreground" |

## Quirks and decisions

- **`function` is unreliable.** The spec's examples for `POST /screensaver/interact` and `POST /screensaver/state` return `"function": "clear/cookies"`, apparently copy-paste errors. We never read `function`; the mock reproduces the quirk so tests prove it.
- **`/status` has no example** in the spec (`null`). Fields come from the `DeviceStatus` schema: `batteryLevel`, `batteryState`, `model`, `osVersion`, `lastInteraction`, `lastMotion`, `ambientLight`, `date`, `deviceId`, `appName`, `appVersion` (the last three added in v1.2).
- **`batteryState`** is a free-form string (example: `"Not Charging"`). We treat strings containing "charging" or "full" as plugged in, except "not charging" and "unplugged".
- **Blackout defaults.** With only `{ visible: true }`, Kiosker shows a black screen that **expires after 24 hours** (`expire: 86400`). Scheduled blackouts always send an explicit `expire` (seconds until a few minutes past the window end, capped and renewed for long windows).
- **`expire` in `/blackout/state`** echoes the originally requested seconds, not the time remaining, so the dashboard tracks its own "lease" end time.
- **v1.1 renamed** `blackOut` to `blackout`. We only support ≥ v1.1 field names.
- **Foreground only.** The API runs inside the app. Background, Auto-Lock or a crash looks exactly like a network outage; see [kiosker-setup.md](kiosker-setup.md).
- **No screenshot, no screen power, no brightness.** These capabilities are `false`. The UI offers a clearly labelled *page preview* (iframe of the configured page URL) instead of a screenshot.
- **TLS.** Kiosker can serve HTTPS with an imported, usually self-signed certificate. Per device: `ssl` on, `verifyTls` off (the default).
- **Zeroconf.** v1.2 announces `_kiosker._tcp.`. Not used: discovery doesn't cross Tailscale, and devices are added by hand.
