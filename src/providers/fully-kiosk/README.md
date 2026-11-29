# Fully Kiosk Browser provider (planned, not implemented)

Status: **documented stub**. `implemented: false`, so it is listed in the UI as "planned" and cannot be selected.

Source: Fully Kiosk Browser REST API documentation (`fully-kiosk.com/docs/en/api/rest`), checked 2026-11. The REST API needs a **Fully PLUS license** and **Remote Admin** enabled on the device.

## Connection

| | |
|---|---|
| Base URL | `http(s)://host:2323` (default port 2323; HTTPS if a certificate is configured) |
| Auth | `password=<Remote Admin password>` query parameter; since v62 also `Authorization: Bearer <token>` (tokens created in Remote Admin) |
| Format | Add `type=json` for JSON responses; URL-encode every parameter |
| Request style | Current docs use **path style**: `GET /<command>?type=json&password=…`. Older community examples use `GET /?cmd=<command>&password=…`. Verify against your Fully version before implementing. |

## Mapping onto KioskProvider

| Interface | Fully command | Notes |
|---|---|---|
| `poll()` | `getDeviceInfo` | Field names are **not documented** on the REST page; capture them from a real device |
| `refresh` | `refreshTab` | |
| `home` | `loadStartUrl` | |
| `loadUrl` | `loadUrl?url=…` | optional `tab`, `newtab`, `focus` |
| `screenPower` on / off | `screenOn` / `screenOff` | `forceSleep` also exists |
| `screensaverDismiss` | `stopScreensaver` | `startScreensaver` shows it |
| `screenshot` | `getScreenshot` | PNG; does not capture videos or other apps |
| `clearCache` / `clearCookies` | `clearCache` / `clearCookies` | `clearWebstorage` also exists |
| `brightness` | (not planned yet) | No dedicated command; `setStringSetting?key=…&value=…` exists but the brightness key is not documented |
| `blackout` | (none) | Use `screenPower` instead; windows pick it automatically |

Planned capabilities (in `index.ts`): refresh, home, loadUrl, screenPower, screensaverDismiss, screenshot, clearCache, clearCookies, status.battery, status.screenOn.

## Open questions before implementing

- Error responses (wrong password, Remote Admin disabled) are not documented: record them from a device.
- Never log request URLs: the password is in the query string.
