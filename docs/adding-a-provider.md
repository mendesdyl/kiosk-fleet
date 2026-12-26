# Adding a provider

A **provider** adapts one kiosk app's remote-control API to a common interface. The scheduler, UI, auth and database never import a provider directly: they look it up in the registry and adapt to its **capabilities**. Adding an app is:

1. implement `KioskProvider` in `src/providers/<id>/index.ts`;
2. register it in `src/providers/registry.ts`;
3. write a mock of the app's API and run the shared **contract tests** against it.

Nothing else changes: no schema migration, no scheduler edits, no UI edits.

## The interface

From [`src/providers/types.ts`](../src/providers/types.ts):

```ts
interface KioskProvider<S> {
  id: string;                 // stored in devices.provider, e.g. "fully-kiosk"
  displayName: string;        // "Fully Kiosk Browser"
  platform: string;           // "Android"
  implemented: boolean;       // false = listed as "planned", cannot be selected
  defaultPort: number;
  capabilities: Capabilities; // see below
  settingsSchema: ZodType<S>; // provider-specific connection settings (beyond host/port/ssl/token)
  tokenLabel: string;         // label for the secret field in the form
  notes?: Record<string, string>; // UI hints per action key, or "general"

  poll(conn, { timeoutMs }): Promise<PollResult>;           // never throws
  execute(conn, action, { timeoutMs }): Promise<void>;      // throws ProviderError
  screenshot?(conn, { timeoutMs }): Promise<{ contentType, body }>; // iff capabilities.screenshot
}
```

`conn` holds `host`, `port`, `ssl`, `verifyTls`, the decrypted `token`, and your validated `settings`. Use `request()` from `src/providers/http.ts`: it handles per-device TLS verification, timeouts and maps network errors.

### Errors

Throw `ProviderError(code, message)`. The `message` is shown to users, so make it actionable. Codes:

| Code | When | Retried by schedules? |
|---|---|---|
| `timeout`, `unreachable` | Device asleep, app backgrounded, network down | yes |
| `unauthorized` | Bad token / password | no |
| `forbidden` | The app refused the caller (IP filter, disabled feature) | no |
| `tls` | Certificate problem | no |
| `bad_request` | The app rejected the body | no |
| `device_error`, `protocol` | The app answered with an error or garbage | no |
| `unsupported` | Action not supported by this provider | no |

`poll()` must not throw: return `{ reachable: false, error }` instead, and return partial snapshots with `warnings` when only some status calls fail.

## Capabilities

Flags in `CAPABILITIES`:

| Capability | Actions it enables |
|---|---|
| `refresh` | Refresh |
| `home` | Go home |
| `navigation` | Back / Forward |
| `loadUrl` | Load URL |
| `blackout` | Blackout on / off (an overlay) |
| `screensaverControl` | Enable / disable the screensaver |
| `screensaverDismiss` | Dismiss the screensaver now |
| `screenPower` | True screen on / off |
| `brightness` | Set brightness 0–100 |
| `screenshot` | Screenshot slot on the device page (replaces the page preview) |
| `clearCache`, `clearCookies` | Clear data |
| `status.battery`, `status.screensaver`, `status.blackout`, `status.screenOn` | Which status fields `poll()` fills |

The UI shows only actions whose capability is `true`, and the command API rejects others with a clear 400. **Blackout windows** pick the sleep method from capabilities (`src/core/sleep.ts`): true screen power if the provider has `screenPower` **and** reports `status.screenOn`, otherwise `blackout`. Add a new flag to `CAPABILITIES` and an entry in `ACTION_INFO` (`src/providers/capabilities.ts`) only if an app brings a genuinely new ability.

## Contract tests

[`test/contract/provider-contract.ts`](../test/contract/provider-contract.ts) checks, against a mock of the app:

- every capability is a boolean, `settingsSchema` accepts `{}`, `screenshot()` exists exactly when claimed;
- polling an online device works and fills the status fields the capabilities promise;
- a bad token is `unauthorized` (poll and execute) without throwing from `poll()`;
- **every supported action executes, every unsupported one is rejected with `unsupported`**;
- an offline device is `reachable: false` with a retryable error, never an exception.

Use it like the Kiosker suite in [`test/contract/kiosker.contract.test.ts`](../test/contract/kiosker.contract.test.ts):

```ts
providerContract(myProvider, async () => {
  const mock = new MockMyApp({ password: "good" });
  await mock.start();
  const base = { host: "127.0.0.1", port: mock.port, ssl: false, verifyTls: false, settings: {} };
  return {
    conn: { ...base, token: "good" },
    badTokenConn: { ...base, token: "bad" },
    goOffline: () => mock.setOffline(true),
    goOnline: () => mock.setOffline(false),
    close: () => mock.stop(),
  };
});
```

Then flip `implemented: true`, and remove the provider from `test/contract/stubs.test.ts` and the planned list in `test/unit/capabilities.test.ts`.

## Implemented examples

- [Kiosker](../src/providers/kiosker/index.ts) (iOS / iPadOS): a third-party app's API, with a mock in [`mock/kiosker.ts`](../mock/kiosker.ts).
- [Kiosk Agent](../src/providers/kiosk-agent/index.ts) (Linux): this repository's own agent, with screenshots and response validation. Its [contract test](../test/contract/kiosk-agent.contract.test.ts) runs against both a mock and the real agent code.

## Worked outline: Fully Kiosk Browser (Android)

Mapping notes: [`src/providers/fully-kiosk/README.md`](../src/providers/fully-kiosk/README.md).

1. **Settings schema.** Fully authenticates with the Remote Admin password as a `password` query parameter; v62+ also accepts `Authorization: Bearer <token>`. Keep `authStyle: "password" | "bearer"` in `settingsSchema` (already in the stub).
2. **Transport.** `GET http(s)://host:2323/<command>?type=json&password=…` (URL-encode everything). Never log URLs: the password is in the query string.
3. **poll().** `getDeviceInfo` with `type=json`. Map the battery, plugged/charging and screen-on fields into the snapshot. The field names are not on the REST page: record them from a real device into the mock.
4. **execute().** `refresh → refreshTab`, `home → loadStartUrl`, `loadUrl → loadUrl?url=`, `screenPower → screenOn / screenOff`, `screensaver.dismiss → stopScreensaver`, `clearCache → clearCache`, `clearCookies → clearCookies`. Everything else → `unsupported`.
5. **screenshot().** `getScreenshot` returns a PNG.
6. **Errors.** Wrong password and disabled Remote Admin need to be mapped from real responses: the docs do not specify them.
7. **Mock and contract.** Write `mock/fully-kiosk.ts` with those commands and a password check, then run the contract.

## Worked outline: FreeKiosk (Android)

Mapping notes: [`src/providers/freekiosk/README.md`](../src/providers/freekiosk/README.md).

1. **Transport.** REST on port 8080, JSON envelope `{ success, data, error }`. Send the key as `X-Api-Key` (FreeKiosk makes it optional; this dashboard should require one).
2. **poll().** `GET /api/status`: `data.battery.level`, `data.battery.charging`, `data.screen.on`, `data.screen.screensaverActive`, `data.device.model`, `data.device.version`, `data.device.androidVersion`.
3. **execute().** `refresh → POST /api/reload`, `loadUrl → POST /api/url {url}`, `screenPower → POST /api/screen/on|off`, `brightness → POST /api/brightness {value}`, `screensaver.dismiss → POST /api/wake`, `clearCache → POST /api/clearCache` (also clears cookies). No WebView "home" endpoint is documented, so `home` stays unsupported.
4. **screenshot().** `GET /api/screenshot` (PNG; `503` when capture is not possible → `device_error`).
5. **Errors.** `401` → `unauthorized`, `403` (control disabled) → `forbidden`.
6. **Caveat.** True screen-off needs Device Owner or Device Admin/Accessibility on the tablet; otherwise FreeKiosk dims to 0%. Note this in the provider's `notes`.
