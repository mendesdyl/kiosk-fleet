import type { Config } from "../../config/env.js";
import {
  NOTIFY_EVENT_LABELS,
  NOTIFY_EVENTS,
  type NotificationSettings,
} from "../../core/notifications/settings.js";
import type { RuntimeSettingsValues } from "../../core/runtime-settings.js";
import type { GroupRow } from "../../db/repo.js";
import { listProviders } from "../../providers/registry.js";
import { Csrf, Layout, type ViewCtx } from "./layout.js";

export function SettingsPage(props: {
  v: ViewCtx;
  values: RuntimeSettingsValues;
  groups: (GroupRow & { deviceCount: number })[];
  config: Config;
  saved?: boolean;
  errors?: string[];
  notifications?: NotificationsPanelProps;
}) {
  const { v, values, config } = props;
  const flags: [string, boolean][] = [
    ["FEATURE_SCHEDULES", config.features.schedules],
    ["FEATURE_BULK_ACTIONS", config.features.bulkActions],
    ["FEATURE_LOAD_URL", config.features.loadUrl],
    ["FEATURE_CLEAR_DATA", config.features.clearData],
    ["FEATURE_PREVIEW", config.features.preview],
    ["FEATURE_ACTIVITY_LOG", config.features.activityLog],
    ["FEATURE_NOTIFICATIONS", config.features.notifications],
    ["READ_ONLY", config.readOnly],
  ];
  return (
    <Layout v={v} title="Settings" active="/settings">
      <h1>Settings</h1>
      {props.saved && <div class="banner ok">Saved.</div>}
      {props.errors && props.errors.length > 0 && (
        <div class="banner err">
          <ul>
            {props.errors.map((e) => (
              <li>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <section class="panel">
        <h2>General</h2>
        <form method="post" action="/settings" class="stack">
          <Csrf v={v} />
          <label>
            Poll interval (seconds)
            <input
              type="number"
              name="pollIntervalSeconds"
              min={5}
              max={3600}
              value={String(values.pollIntervalSeconds)}
              disabled={!v.canAct}
            />
          </label>
          <label>
            Default timezone (new schedules, display)
            <input
              type="text"
              name="defaultTimezone"
              value={values.defaultTimezone}
              disabled={!v.canAct}
            />
          </label>
          <label>
            Keep activity log for (days)
            <input
              type="number"
              name="activityRetentionDays"
              min={1}
              max={3650}
              value={String(values.activityRetentionDays)}
              disabled={!v.canAct}
            />
          </label>
          {v.canAct && (
            <button class="btn primary" type="submit">
              Save
            </button>
          )}
        </form>
      </section>

      {props.notifications && <NotificationsPanel {...props.notifications} v={v} />}

      <section class="panel">
        <h2>Groups</h2>
        <ul class="plain">
          {props.groups.map((g) => (
            <li class="row">
              {v.canAct ? (
                <>
                  <form method="post" action={`/groups/${g.id}`} class="row grow">
                    <Csrf v={v} />
                    <input
                      type="text"
                      name="name"
                      value={g.name}
                      maxlength={60}
                      aria-label="Group name"
                    />
                    <button class="btn small" type="submit">
                      Rename
                    </button>
                  </form>
                  <form
                    method="post"
                    action={`/groups/${g.id}/delete`}
                    class="inline"
                    data-confirm={`Delete group "${g.name}"? Its ${g.deviceCount} device(s) become ungrouped.`}
                  >
                    <Csrf v={v} />
                    <button class="btn danger small" type="submit">
                      Delete
                    </button>
                  </form>
                </>
              ) : (
                <span>{g.name}</span>
              )}
              <span class="muted">{g.deviceCount} device(s)</span>
            </li>
          ))}
        </ul>
        {v.canAct && (
          <form method="post" action="/groups" class="row">
            <Csrf v={v} />
            <input
              type="text"
              name="name"
              placeholder="House A"
              required
              maxlength={60}
              aria-label="New group"
            />
            <button class="btn" type="submit">
              Add group
            </button>
          </form>
        )}
      </section>

      <section class="panel">
        <h2>Server configuration</h2>
        <p class="note">Set by environment variables. Change them and restart to apply.</p>
        <dl class="status">
          <dt>Auth mode</dt>
          <dd>
            <code>{config.auth.mode}</code>
          </dd>
          {flags.map(([k, on]) => (
            <>
              <dt>
                <code>{k}</code>
              </dt>
              <dd>{on ? "on" : "off"}</dd>
            </>
          ))}
        </dl>
      </section>

      <section class="panel">
        <h2>Supported apps</h2>
        <ul class="plain">
          {listProviders().map((p) => (
            <li>
              <strong>{p.displayName}</strong> ({p.platform}) —{" "}
              {p.implemented ? "supported" : "planned"}
            </li>
          ))}
        </ul>
      </section>
    </Layout>
  );
}

export interface NotificationsPanelProps {
  values: NotificationSettings;
  /** Which write-only secrets are stored. */
  has: { ntfyPassword: boolean; ntfyToken: boolean; webhookUrl: boolean };
  timezone: string;
  saved?: boolean;
  errors?: string[];
}

function NotificationsPanel(props: NotificationsPanelProps & { v: ViewCtx }) {
  const { values: n, has, v } = props;
  const dis = !v.canAct;
  return (
    <section class="panel" id="notifications">
      <h2>Notifications</h2>
      <p class="note">
        Opt-in: nothing is sent until you enable a channel below. Passwords, tokens and the webhook
        URL are write-only and stored encrypted.
      </p>
      {props.saved && <div class="banner ok">Notification settings saved.</div>}
      {props.errors && props.errors.length > 0 && (
        <div class="banner err">
          <ul>
            {props.errors.map((e) => (
              <li>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <form method="post" action="/settings/notifications" class="stack" id="notify-form">
        <Csrf v={v} />
        <fieldset>
          <legend>ntfy</legend>
          <label class="check">
            <input
              type="checkbox"
              name="ntfyEnabled"
              value="true"
              checked={n.ntfy.enabled}
              disabled={dis}
            />{" "}
            Send to ntfy
          </label>
          <div class="row">
            <label class="grow">
              Server
              <input
                type="url"
                name="ntfyServerUrl"
                value={n.ntfy.serverUrl}
                placeholder="https://ntfy.sh"
                disabled={dis}
              />
            </label>
            <label class="grow">
              Topic
              <input
                type="text"
                name="ntfyTopic"
                value={n.ntfy.topic}
                maxlength={64}
                pattern="[-_A-Za-z0-9]{1,64}"
                placeholder="kiosk-fleet-alerts"
                autocapitalize="off"
                spellcheck={false}
                disabled={dis}
              />
            </label>
          </div>
          <label>
            Authentication
            <select name="ntfyAuth" disabled={dis}>
              <option value="none" selected={n.ntfy.auth === "none"}>
                None (open topic)
              </option>
              <option value="basic" selected={n.ntfy.auth === "basic"}>
                Username and password
              </option>
              <option value="token" selected={n.ntfy.auth === "token"}>
                Access token
              </option>
            </select>
          </label>
          <div class="row">
            <label class="grow">
              Username <small>(username and password)</small>
              <input
                type="text"
                name="ntfyUsername"
                value={n.ntfy.username}
                autocomplete="off"
                autocapitalize="off"
                disabled={dis}
              />
            </label>
            <label class="grow">
              Password <small>(username and password)</small>
              <input
                type="password"
                name="ntfyPassword"
                autocomplete="new-password"
                placeholder={has.ntfyPassword ? "•••••• set — leave blank to keep" : ""}
                disabled={dis}
              />
            </label>
          </div>
          <label>
            Access token <small>(access token, tk_…)</small>
            <input
              type="password"
              name="ntfyToken"
              autocomplete="off"
              placeholder={has.ntfyToken ? "•••••• set — leave blank to keep" : ""}
              disabled={dis}
            />
          </label>
          <p class="hint">
            Open topics on a public server can be read by anyone who guesses the name: pick a long,
            random topic or use authentication.
          </p>
        </fieldset>

        <fieldset>
          <legend>Webhook</legend>
          <label class="check">
            <input
              type="checkbox"
              name="webhookEnabled"
              value="true"
              checked={n.webhook.enabled}
              disabled={dis}
            />{" "}
            Send to a webhook
          </label>
          <label>
            URL
            <input
              type="url"
              name="webhookUrl"
              autocomplete="off"
              placeholder={has.webhookUrl ? "•••••• set — leave blank to keep" : "https://…"}
              disabled={dis}
            />
            <small>
              POSTs JSON with <code>text</code>, <code>title</code>, <code>event</code>,{" "}
              <code>device</code> and <code>at</code> (Slack/Discord/Mattermost-style hooks, Home
              Assistant…).
            </small>
          </label>
        </fieldset>

        <fieldset>
          <legend>What to send</legend>
          {NOTIFY_EVENTS.map((e) => (
            <label class="check">
              <input
                type="checkbox"
                name={`event_${e}`}
                value="true"
                checked={n.events[e]}
                disabled={dis}
              />{" "}
              {NOTIFY_EVENT_LABELS[e]}
            </label>
          ))}
          <div class="row">
            <label class="grow">
              Down after (minutes unreachable)
              <input
                type="number"
                name="downAfterMinutes"
                min={1}
                max={1440}
                value={String(n.downAfterMinutes)}
                disabled={dis}
              />
            </label>
            <label class="grow">
              Remind every (hours, 0 = never)
              <input
                type="number"
                name="reminderHours"
                min={0}
                max={720}
                value={String(n.reminderHours)}
                disabled={dis}
              />
            </label>
            <label class="grow">
              Low battery at (%)
              <input
                type="number"
                name="lowBatteryPercent"
                min={1}
                max={99}
                value={String(n.lowBatteryPercent)}
                disabled={dis}
              />
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Quiet hours</legend>
          <label class="check">
            <input
              type="checkbox"
              name="quietEnabled"
              value="true"
              checked={n.quietHours.enabled}
              disabled={dis}
            />{" "}
            Hold messages during quiet hours ({props.timezone})
          </label>
          <div class="row">
            <label>
              From
              <input type="time" name="quietStart" value={n.quietHours.start} disabled={dis} />
            </label>
            <label>
              Until
              <input type="time" name="quietEnd" value={n.quietHours.end} disabled={dis} />
            </label>
          </div>
          <p class="hint">Held messages are sent together when quiet hours end.</p>
        </fieldset>

        <div id="notify-test-result" aria-live="polite"></div>
        {v.canAct && (
          <div class="actions">
            <button class="btn primary" type="submit">
              Save notifications
            </button>
            <button
              type="button"
              class="btn"
              hx-post="/settings/notifications/test"
              hx-include="#notify-form"
              hx-target="#notify-test-result"
              hx-swap="innerHTML"
              hx-disabled-elt="this"
            >
              Send test
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

export function NotifyTestResult(props: {
  results: { channel: string; ok: boolean; error?: string }[];
  errors?: string[];
}) {
  if (props.errors?.length) return <div class="result err">{props.errors.join("; ")}</div>;
  if (props.results.length === 0)
    return <div class="result err">No channel is enabled: tick ntfy or webhook first.</div>;
  return (
    <div class={`result ${props.results.every((r) => r.ok) ? "ok" : "err"}`}>
      {props.results.map((r) => (
        <p>
          <strong>{r.channel}</strong>: {r.ok ? "sent ✓" : r.error}
        </p>
      ))}
    </div>
  );
}
