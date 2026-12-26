import type { ActivityRow, DeviceRow, GroupRow } from "../../db/repo.js";
import { ACTION_INFO, type ActionKey } from "../../providers/capabilities.js";
import type { KioskProvider, PollResult } from "../../providers/types.js";
import type { DeviceView } from "../viewmodel.js";
import { ActivityTable } from "./activity.js";
import { OverrideNote, StatusDot, shortError } from "./device-card.js";
import { CmdButton, Csrf, Layout, RelTime, type ViewCtx } from "./layout.js";

/**
 * Device-page action groups, in display order. The first group is shown
 * prominently; the rest sit under "More actions". Each has a one-line hint so
 * it is clear what a button does on the kiosk (not in this dashboard).
 */
const GROUPS: { title: string; hint: string; keys: ActionKey[] }[] = [
  {
    title: "Page on the kiosk",
    hint: "Navigate the web page the kiosk is showing.",
    keys: ["home", "backward", "forward"],
  },
  {
    title: "Screen",
    hint: "Turn the display on or off, or set its brightness.",
    keys: ["screenPower.on", "screenPower.off"],
  },
  {
    title: "Screensaver",
    hint: "The kiosk app's own screensaver.",
    keys: ["screensaver.dismiss", "screensaver.enable", "screensaver.disable"],
  },
  {
    title: "Maintenance",
    hint: "Clears the kiosk app's browser data. The page reloads and may need a sign-in again.",
    keys: ["clearCache", "clearCookies"],
  },
];

function fmtBool(v: boolean | null | undefined, yes: string, no: string) {
  if (v === null || v === undefined) return <span class="muted">unknown</span>;
  return v ? yes : no;
}

export function StatusPanel({ dv }: { dv: DeviceView }) {
  const { s, provider } = dv;
  const caps = provider?.capabilities;
  return (
    <dl class="status">
      <dt>Status</dt>
      <dd>
        <StatusDot dv={dv} />{" "}
        {!dv.d.enabled
          ? "Disabled (not polled)"
          : !provider?.implemented
            ? "Provider not implemented yet"
            : s?.reachable
              ? "Online"
              : s?.lastPolled
                ? shortError(s.lastErrorCode, s.lastError)
                : "Waiting for first poll"}
      </dd>
      {s && !s.reachable && s.lastError && (
        <>
          <dt>Problem</dt>
          <dd class="err">{s.lastError}</dd>
        </>
      )}
      {s?.reachable && s.lastError && (
        <>
          <dt>Warning</dt>
          <dd class="muted">{s.lastError}</dd>
        </>
      )}
      <dt>Last seen</dt>
      <dd>
        <RelTime ms={s?.lastSeen} />
      </dd>
      {caps?.["status.battery"] && (
        <>
          <dt>Battery</dt>
          <dd>
            {s?.battery === null || s?.battery === undefined ? (
              <span class="muted">unknown</span>
            ) : (
              `${s.battery}%${s.batteryState ? ` (${s.batteryState})` : ""}`
            )}
          </dd>
        </>
      )}
      {caps?.["status.blackout"] && (
        <>
          <dt>Blackout</dt>
          <dd>{fmtBool(s?.blackoutVisible, "showing", "off")}</dd>
        </>
      )}
      {caps?.["status.screenOn"] && (
        <>
          <dt>Screen</dt>
          <dd>{fmtBool(s?.screenOn, "on", "off")}</dd>
        </>
      )}
      {caps?.["status.screensaver"] && (
        <>
          <dt>Screensaver</dt>
          <dd>
            {fmtBool(s?.screensaverDisabled, "disabled", "enabled")}
            {s?.screensaverVisible ? ", on screen now" : ""}
          </dd>
        </>
      )}
      <dt>Device</dt>
      <dd>{[s?.model, s?.os].filter(Boolean).join(" · ") || <span class="muted">unknown</span>}</dd>
      <dt>App</dt>
      <dd>
        {[s?.appName, s?.appVersion].filter(Boolean).join(" ") || (
          <span class="muted">unknown</span>
        )}
      </dd>
    </dl>
  );
}

function PreviewSlot({ dv, v }: { dv: DeviceView; v: ViewCtx }) {
  if (dv.provider?.capabilities.screenshot) {
    return (
      <section class="panel">
        <h2>Screenshot</h2>
        <img
          class="shot"
          src={`/devices/${dv.d.id}/screenshot`}
          alt={`Screenshot of ${dv.d.name}`}
          loading="lazy"
        />
      </section>
    );
  }
  if (!v.features.preview || !dv.d.previewUrl) return null;
  return (
    <section class="panel">
      <h2>Page preview</h2>
      <p class="note">
        Page preview, not the live screen. {dv.provider?.displayName ?? "This app"} has no
        screenshot API, so this loads the device's configured page in your browser.
      </p>
      <div
        class="preview-check"
        hx-get={`/devices/${dv.d.id}/preview-check`}
        hx-trigger="load"
        hx-swap="innerHTML"
      ></div>
      <div class="frame">
        <iframe
          src={dv.d.previewUrl}
          title={`Page preview for ${dv.d.name}`}
          loading="lazy"
          sandbox="allow-scripts allow-same-origin"
          referrerpolicy="no-referrer"
        ></iframe>
      </div>
      <p>
        <a href={dv.d.previewUrl} target="_blank" rel="noopener noreferrer">
          Open page in a new tab ↗
        </a>
      </p>
    </section>
  );
}

function Actions({ dv, v }: { dv: DeviceView; v: ViewCtx }) {
  const id = dv.d.id;
  const has = (k: ActionKey) => dv.actions.includes(k);
  if (!v.canAct || !dv.d.enabled || !dv.provider?.implemented) return null;
  const btn = (k: ActionKey, variant?: string) => (
    <CmdButton
      target="device"
      targetId={id}
      action={k}
      label={ACTION_INFO[k].label}
      variant={variant}
      confirm={k.startsWith("clear") ? `${ACTION_INFO[k].label} on ${dv.d.name}?` : undefined}
    />
  );
  const groups = GROUPS.map((g) => ({ ...g, keys: g.keys.filter(has) }));
  const screenGroupHasBrightness = has("brightness");
  return (
    <section class="panel">
      <h2>Actions</h2>
      <p class="note">These act on the kiosk itself, not on this dashboard.</p>
      <div class="actions main-actions">
        {has("refresh") && btn("refresh", "primary big")}
        {has("blackout.on") && btn("blackout.on", "big")}
        {has("blackout.off") && btn("blackout.off", "big")}
      </div>
      <p class="hint">
        {has("refresh") && "Reload page: reloads the web page shown on the kiosk. "}
        {has("blackout.on") && "Blackout covers the screen with a black overlay; Wake removes it."}
      </p>
      {dv.provider.notes?.["blackout.on"] && has("blackout.on") && (
        <p class="note">{dv.provider.notes["blackout.on"]}</p>
      )}
      <details class="more-actions">
        <summary>More actions</summary>
        {groups.map(
          (g) =>
            (g.keys.length > 0 || (g.title === "Screen" && screenGroupHasBrightness)) && (
              <div class="action-group">
                <h3>{g.title}</h3>
                <p class="hint">{g.hint}</p>
                <div class="actions">{g.keys.map((k) => btn(k))}</div>
                {g.title === "Page on the kiosk" && has("loadUrl") && (
                  <form class="row" hx-post="/commands" hx-target="#toasts" hx-swap="afterbegin">
                    <input type="hidden" name="target" value="device" />
                    <input type="hidden" name="targetId" value={String(id)} />
                    <input type="hidden" name="action" value="loadUrl" />
                    <input
                      type="url"
                      name="url"
                      placeholder="https://…"
                      required
                      aria-label="URL to open on the kiosk"
                    />
                    <button class="btn" type="submit">
                      Open URL on kiosk
                    </button>
                  </form>
                )}
                {g.title === "Screen" && screenGroupHasBrightness && (
                  <form class="row" hx-post="/commands" hx-target="#toasts" hx-swap="afterbegin">
                    <input type="hidden" name="target" value="device" />
                    <input type="hidden" name="targetId" value={String(id)} />
                    <input type="hidden" name="action" value="brightness" />
                    <input
                      type="range"
                      name="level"
                      min={0}
                      max={100}
                      value="60"
                      aria-label="Brightness"
                    />
                    <button class="btn" type="submit">
                      Set brightness
                    </button>
                  </form>
                )}
              </div>
            ),
        )}
        {has("blackout.on") && (
          <div class="action-group">
            <h3>Blackout with options</h3>
            <p class="hint">Custom text and colours, and when the blackout ends by itself.</p>
            <form class="stack" hx-post="/commands" hx-target="#toasts" hx-swap="afterbegin">
              <input type="hidden" name="target" value="device" />
              <input type="hidden" name="targetId" value={String(id)} />
              <input type="hidden" name="action" value="blackout.on" />
              <label>
                Text <input type="text" name="text" maxlength={200} placeholder="(none)" />
              </label>
              <div class="row">
                <label>
                  Background <input type="color" name="background" value="#000000" />
                </label>
                <label>
                  Text colour <input type="color" name="foreground" value="#ffffff" />
                </label>
              </div>
              <label>
                Expire after (minutes, blank = app default)
                <input type="number" name="expireMinutes" min={1} max={10080} inputmode="numeric" />
              </label>
              <button class="btn" type="submit">
                Show blackout
              </button>
            </form>
          </div>
        )}
      </details>
    </section>
  );
}

export function DeviceDetailPage(props: { dv: DeviceView; v: ViewCtx; activity: ActivityRow[] }) {
  const { dv, v } = props;
  const { d } = dv;
  return (
    <Layout v={v} title={d.name}>
      <p class="crumbs">
        <a href="/">Devices</a> {dv.groupName ? `› ${dv.groupName}` : ""}
      </p>
      <div class="title-row">
        <h1>{d.name}</h1>
        <span class="badge subtle">
          {dv.provider?.displayName ?? d.provider} · {dv.provider?.platform}
        </span>
      </div>
      <OverrideNote dv={dv} v={v} />
      <section class="panel">
        <h2>Status</h2>
        <div
          hx-get={`/devices/${d.id}/status`}
          hx-trigger={`sse:device-${d.id}`}
          hx-swap="innerHTML"
        >
          <StatusPanel dv={dv} />
        </div>
        {dv.provider?.notes?.general && <p class="note">{dv.provider.notes.general}</p>}
      </section>
      <Actions dv={dv} v={v} />
      <PreviewSlot dv={dv} v={v} />
      {v.features.activityLog && (
        <section class="panel">
          <h2>Recent activity</h2>
          <ActivityTable rows={props.activity} v={v} compact />
          <p>
            <a href={`/activity?device=${d.id}`}>All activity for this device →</a>
          </p>
        </section>
      )}
      {d.notes && (
        <section class="panel">
          <h2>Notes</h2>
          <p class="prewrap">{d.notes}</p>
        </section>
      )}
      <section class="panel">
        <h2>Connection</h2>
        <dl class="status">
          <dt>Address</dt>
          <dd>
            <code>
              {d.ssl ? "https" : "http"}://{d.host}:{d.port}
            </code>
          </dd>
          <dt>TLS verify</dt>
          <dd>{d.ssl ? (d.verifyTls ? "on" : "off (self-signed allowed)") : "n/a (http)"}</dd>
          <dt>Token</dt>
          <dd>set (write-only)</dd>
        </dl>
        {v.canAct && (
          <div class="actions">
            <a class="btn" href={`/devices/${d.id}/edit`}>
              Edit
            </a>
            <form method="post" action={`/devices/${d.id}/enabled`} class="inline">
              <Csrf v={v} />
              <input type="hidden" name="enabled" value={d.enabled ? "false" : "true"} />
              <button class="btn ghost" type="submit">
                {d.enabled ? "Disable" : "Enable"}
              </button>
            </form>
            <form
              method="post"
              action={`/devices/${d.id}/delete`}
              class="inline"
              data-confirm={`Delete ${d.name}? This cannot be undone.`}
            >
              <Csrf v={v} />
              <button class="btn danger" type="submit">
                Delete
              </button>
            </form>
          </div>
        )}
      </section>
    </Layout>
  );
}

export interface DeviceFormValues {
  name: string;
  provider: string;
  groupId: string;
  newGroup: string;
  host: string;
  port: string;
  ssl: boolean;
  verifyTls: boolean;
  previewUrl: string;
  notes: string;
  enabled: boolean;
}

export function emptyDeviceForm(provider: KioskProvider): DeviceFormValues {
  return {
    name: "",
    provider: provider.id,
    groupId: "",
    newGroup: "",
    host: "",
    port: String(provider.defaultPort),
    ssl: false,
    verifyTls: false,
    previewUrl: "",
    notes: "",
    enabled: true,
  };
}

export function deviceToForm(d: DeviceRow): DeviceFormValues {
  return {
    name: d.name,
    provider: d.provider,
    groupId: d.groupId === null ? "" : String(d.groupId),
    newGroup: "",
    host: d.host,
    port: String(d.port),
    ssl: d.ssl,
    verifyTls: d.verifyTls,
    previewUrl: d.previewUrl ?? "",
    notes: d.notes,
    enabled: d.enabled,
  };
}

export function DeviceFormPage(props: {
  v: ViewCtx;
  values: DeviceFormValues;
  providers: readonly KioskProvider[];
  groups: GroupRow[];
  deviceId?: number;
  errors?: string[];
}) {
  const { v, values, deviceId } = props;
  const editing = deviceId !== undefined;
  const provider = props.providers.find((p) => p.id === values.provider);
  return (
    <Layout v={v} title={editing ? `Edit ${values.name}` : "Add device"}>
      <h1>{editing ? `Edit ${values.name}` : "Add device"}</h1>
      {props.errors && props.errors.length > 0 && (
        <div class="banner err">
          <ul>
            {props.errors.map((e) => (
              <li>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <form
        method="post"
        action={editing ? `/devices/${deviceId}` : "/devices"}
        class="stack"
        id="device-form"
      >
        <Csrf v={v} />
        {editing && <input type="hidden" name="deviceId" value={String(deviceId)} />}
        <label>
          Name
          <input
            type="text"
            name="name"
            value={values.name}
            required
            maxlength={80}
            placeholder="Living room iPad"
          />
        </label>
        <label>
          App
          <select name="provider">
            {props.providers.map((p) => (
              <option
                value={p.id}
                selected={p.id === values.provider}
                disabled={!p.implemented}
                data-port={String(p.defaultPort)}
                data-token-label={p.tokenLabel}
              >
                {p.displayName} ({p.platform}){p.implemented ? "" : " — planned"}
              </option>
            ))}
          </select>
        </label>
        <div class="row">
          <label class="grow">
            Group
            <select name="groupId">
              <option value="">(none)</option>
              {props.groups.map((g) => (
                <option value={String(g.id)} selected={String(g.id) === values.groupId}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label class="grow">
            …or new group
            <input
              type="text"
              name="newGroup"
              value={values.newGroup}
              maxlength={60}
              placeholder="House A"
            />
          </label>
        </div>
        <div class="row">
          <label class="grow">
            Host
            <input
              type="text"
              name="host"
              value={values.host}
              required
              placeholder="kiosk-1.example.ts.net or 100.64.0.10"
              autocapitalize="off"
              autocorrect="off"
              spellcheck={false}
            />
          </label>
          <label class="narrow-field">
            Port
            <input
              type="number"
              name="port"
              value={values.port}
              min={1}
              max={65535}
              inputmode="numeric"
              required
            />
          </label>
        </div>
        <div class="row">
          <label class="check">
            <input type="checkbox" name="ssl" value="true" checked={values.ssl} /> Use HTTPS
          </label>
          <label class="check">
            <input type="checkbox" name="verifyTls" value="true" checked={values.verifyTls} />{" "}
            Verify TLS certificate
          </label>
        </div>
        <label>
          <span id="token-label">{provider?.tokenLabel ?? "API token"}</span>
          <input
            type="password"
            name="token"
            autocomplete="off"
            required={!editing}
            placeholder={editing ? "•••••• set — leave blank to keep" : ""}
          />
        </label>
        <label>
          Page preview URL (optional)
          <input
            type="url"
            name="previewUrl"
            value={values.previewUrl}
            placeholder="https://slideshow.example.ts.net/"
          />
          <small>Shown on the device page as a page preview. Not the live screen.</small>
        </label>
        <label>
          Notes
          <textarea name="notes" rows={3} maxlength={2000}>
            {values.notes}
          </textarea>
        </label>
        <label class="check">
          <input type="checkbox" name="enabled" value="true" checked={values.enabled} /> Enabled
          (polled and controllable)
        </label>
        <div id="test-result" aria-live="polite"></div>
        <div class="actions">
          <button
            type="button"
            class="btn"
            hx-post="/devices/test"
            hx-include="#device-form"
            hx-target="#test-result"
            hx-swap="innerHTML"
            hx-disabled-elt="this"
          >
            Test connection
          </button>
          <button type="submit" class="btn primary">
            {editing ? "Save" : "Add device"}
          </button>
          <a class="btn ghost" href={editing ? `/devices/${deviceId}` : "/"}>
            Cancel
          </a>
        </div>
      </form>
    </Layout>
  );
}

export function TestResult({ result, error }: { result?: PollResult; error?: string }) {
  if (error) return <div class="result err">{error}</div>;
  if (!result) return null;
  if (!result.reachable) {
    const e = result.error;
    const title =
      e.code === "unauthorized"
        ? "401 Unauthorized"
        : e.code === "forbidden"
          ? "403 Forbidden"
          : e.code === "timeout"
            ? "Timed out"
            : e.code === "tls"
              ? "TLS problem"
              : "Not reachable";
    return (
      <div class="result err">
        <strong>{title}</strong>
        <p>{e.message}</p>
      </div>
    );
  }
  const s = result.snapshot;
  return (
    <div class="result ok">
      <strong>OK: connected</strong>
      <p>
        {[s.appName, s.appVersion, s.model, s.os].filter(Boolean).join(" · ")}
        {s.battery !== undefined && s.battery !== null ? ` · battery ${s.battery}%` : ""}
      </p>
      {result.warnings.length > 0 && <p class="muted">{result.warnings.join("; ")}</p>}
    </div>
  );
}
