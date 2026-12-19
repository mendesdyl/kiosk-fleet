# Notifications

kiosk-fleet can tell you when a kiosk needs attention, over [ntfy](https://ntfy.sh) and/or a generic webhook. Everything is configured by an admin on **Settings → Notifications** and is **opt-in**: nothing is sent until a channel is enabled there.

Set `FEATURE_NOTIFICATIONS=false` to hide the section and send nothing at all.

## Channels

### ntfy

| Field | |
|---|---|
| Server | `https://ntfy.sh` or your own server, e.g. `https://ntfy.example.ts.net` |
| Topic | 1–64 letters, digits, `-` or `_` |
| Authentication | **None** (open topic), **Username and password**, or **Access token** (`tk_…`) |

Messages are published as JSON to the server root ([ntfy docs](https://docs.ntfy.sh/publish/#publish-as-json)) with a title, priority and tags, so device names may contain any characters. Use authentication, or a long random topic name, on a public server: anyone who knows an open topic's name can read it.

### Webhook

POSTs JSON to any URL:

```json
{
  "event": "down",
  "title": "Living room is down",
  "text": "Living room is down: Unreachable for 12 min: Cannot connect (ECONNREFUSED).",
  "message": "Unreachable for 12 min: Cannot connect (ECONNREFUSED).",
  "reminder": false,
  "device": { "id": 1, "name": "Living room" },
  "at": "2026-06-15T12:00:00.000Z"
}
```

`text` suits Slack, Discord and Mattermost-style incoming webhooks; the other fields are for Home Assistant, n8n and similar. `event` is one of `down`, `authError`, `online`, `lowBattery`, `scheduleFailed`, `test`. When several messages are due at once (see below) they are sent as one, with `title` like `3 kiosk updates (2 devices)` and one line per message.

Use **Send test** to check a channel with the values in the form, before or after saving.

## What is sent, and when

| Event | When | Repeats |
|---|---|---|
| Kiosk down | Unreachable for **Down after** minutes (default 10) | Every **Remind every** hours while still down (default 24; 0 = never) |
| Kiosk rejects the dashboard | It answers 401/403 (API token changed, IP filter). Sent on the next check, without waiting, since waiting will not fix it | Same reminders as down |
| Back online | A kiosk that was reported down or rejecting is reachable again | — |
| Low battery | At or below **Low battery at** % (default 20) and not charging | Once per episode; it resets when charging or 5 points above the threshold |
| Schedule failed | A scheduled action failed for good (all retries used, or not retryable) | — |

Each event can be switched off. Disabled devices are ignored.

Checks run every 30 seconds. Messages that are due at the same moment go out as **one** notification, so a power cut at one house gives one push, not six.

### Quiet hours

Optional. During quiet hours (in the dashboard's default timezone, Settings → General) nothing is sent; messages that come due wait and go out together when quiet hours end. A kiosk that went down and came back during the night shows up in the morning as down, then back online.

### Failures and restarts

- If every enabled channel fails, the notifier retries after 5 minutes. Failures are logged without URLs or credentials.
- Which kiosks were already reported is stored in the database, so a restart does not resend them. Queued one-off messages (back online, schedule failed) that were waiting for quiet hours to end are kept in memory only and are lost on a restart.
- With no channel enabled, nothing is marked as sent: enable a channel later and kiosks that are already down are reported on the next check.

## Secrets

The ntfy password, the access token and the webhook URL (which often embeds a secret) are write-only in the UI and encrypted at rest with AES-256-GCM, using a key derived from `SECRET_KEY` (separate from the device-token key). Switching ntfy authentication mode deletes the credential of the mode you left.

## Upgrading from v0.1.x

v0.1.x had env-configured webhook alerts (`FEATURE_ALERTS`, `ALERT_WEBHOOK_URL`, `ALERT_OFFLINE_MINUTES`, `ALERT_LOW_BATTERY_PERCENT`). On first start, if `ALERT_WEBHOOK_URL` is set and notifications were never configured, they are imported once into Settings → Notifications as the webhook channel (enabled if `FEATURE_ALERTS` was `true`, with reminders, auth-error and schedule events off as before). Then remove those variables; the server logs a warning while they are set.

## Testing without kiosks

`pnpm run dev:mock`, set **Down after** to 1 minute and a channel, then `pnpm run scenario offline --minutes 2`. See [development.md](development.md#scenarios).
