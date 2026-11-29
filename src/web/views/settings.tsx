import type { Config } from "../../config/env.js";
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
}) {
  const { v, values, config } = props;
  const flags: [string, boolean][] = [
    ["FEATURE_SCHEDULES", config.features.schedules],
    ["FEATURE_BULK_ACTIONS", config.features.bulkActions],
    ["FEATURE_LOAD_URL", config.features.loadUrl],
    ["FEATURE_CLEAR_DATA", config.features.clearData],
    ["FEATURE_PREVIEW", config.features.preview],
    ["FEATURE_ACTIVITY_LOG", config.features.activityLog],
    ["FEATURE_ALERTS", config.features.alerts],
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
