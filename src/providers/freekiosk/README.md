# FreeKiosk provider (planned, not implemented)

Status: **documented stub**. `implemented: false`, so it is listed in the UI as "planned" and cannot be selected.

Source: FreeKiosk REST API documentation (`docs/rest-api.md` in the FreeKiosk repository), checked 2026-11.

## Connection

| | |
|---|---|
| Base URL | `http://host:8080` (default port 8080; HTTPS listed as planned upstream) |
| Auth | Optional in FreeKiosk: `X-Api-Key: <key>` header (or HTTP Basic with the key as password). This dashboard should require a key. |
| Envelope | `{ "success": true, "data": {…}, "timestamp": … }` / `{ "success": false, "error": "…" }`; image endpoints return `image/png` |
| Errors | `401` invalid/missing key, `403` control commands disabled, `404` unknown endpoint, `503` screenshot unavailable |

## Mapping onto KioskProvider

| Interface | FreeKiosk endpoint | Notes |
|---|---|---|
| `poll()` | `GET /api/status` | `data.battery.level`, `data.battery.charging`, `data.screen.on`, `data.screen.brightness`, `data.screen.screensaverActive`, `data.webview.currentUrl`, `data.device.model`, `data.device.version`, `data.device.androidVersion` |
| `refresh` | `POST /api/reload` | |
| `loadUrl` | `POST /api/url` `{ "url": "…" }` | |
| `screenPower` on / off | `POST /api/screen/on` / `POST /api/screen/off` | True off needs Device Owner or Device Admin/Accessibility; otherwise dims to 0% |
| `brightness` | `POST /api/brightness` `{ "value": 0-100 }` | Ignored if the app's brightness control is off |
| `screensaverDismiss` | `POST /api/wake` | `/api/screensaver/on|off` also exist |
| `screenshot` | `GET /api/screenshot` | PNG, `503` when not possible |
| `clearCache` | `POST /api/clearCache` | Also clears cookies, local storage and form data |
| `home` | (none) | `/api/remote/home` is the Android Home key, not the WebView start page: do not map it |
| `blackout` | (none) | `/api/lock` exists but needs Device Owner/Accessibility; use `screenPower` |

Planned capabilities (in `index.ts`): refresh, loadUrl, screenPower, brightness, screensaverDismiss, screenshot, clearCache, status.battery, status.screenOn, status.screensaver.
