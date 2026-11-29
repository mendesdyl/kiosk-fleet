import { formatLocal } from "../../core/schedule-time.js";
import type { DeviceRow, GroupRow, ScheduleRow } from "../../db/repo.js";
import { ACTION_INFO, type ActionKey } from "../../providers/capabilities.js";
import { Csrf, Layout, type ViewCtx } from "./layout.js";

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export interface ScheduleListItem {
  s: ScheduleRow;
  targetLabel: string;
  nextRun: number | null;
  inWindowUntil: number | null;
  lastRun?: { status: string; error: string | null } | undefined;
}

export function describeDays(days: readonly number[]): string {
  const sorted = [...days].sort();
  if (sorted.length === 7) return "Every day";
  if (sorted.join() === "1,2,3,4,5") return "Weekdays";
  if (sorted.join() === "6,7") return "Weekends";
  return sorted.map((d) => DAY_NAMES[d - 1]).join(", ");
}

export function describeWhen(s: ScheduleRow): string {
  if (s.kind === "window") return `${describeDays(s.days)} ${s.startTime}–${s.endTime}`;
  if (s.cron) return `cron: ${s.cron}`;
  return `${describeDays(s.days)} at ${s.times.join(", ")}`;
}

export function SchedulesPage({ v, items }: { v: ViewCtx; items: ScheduleListItem[] }) {
  return (
    <Layout v={v} title="Schedules" active="/schedules">
      <div class="title-row">
        <h1>Schedules</h1>
        {v.canAct && (
          <a class="btn primary" href="/schedules/new">
            + New schedule
          </a>
        )}
      </div>
      <p class="note">
        Blackout windows are enforced continuously: every minute the server checks each display and
        fixes it if it disagrees, so restarts and offline devices catch up by themselves. One-off
        actions retry while a device is unreachable.
      </p>
      {items.length === 0 && <p class="muted">No schedules yet.</p>}
      <ul class="schedules">
        {items.map(({ s, targetLabel, nextRun, inWindowUntil, lastRun }) => (
          <li class={`schedule ${s.enabled ? "" : "is-disabled"}`}>
            <div class="schedule-main">
              <h3>{s.name}</h3>
              <p>
                <strong>
                  {s.kind === "window"
                    ? "Blackout window"
                    : (ACTION_INFO[s.action as ActionKey]?.label ?? s.action)}
                </strong>{" "}
                · {targetLabel}
              </p>
              <p class="muted">
                {describeWhen(s)} ({s.timezone})
              </p>
              <p>
                {!s.enabled ? (
                  <span class="badge subtle">Disabled</span>
                ) : inWindowUntil ? (
                  <span class="badge dark">
                    In window now, until {formatLocal(inWindowUntil, s.timezone, "ccc HH:mm")}
                  </span>
                ) : nextRun ? (
                  <span class="badge">
                    Next: {formatLocal(nextRun, s.timezone, "ccc d LLL HH:mm")}
                  </span>
                ) : (
                  <span class="badge subtle">No upcoming run</span>
                )}
                {lastRun && (
                  <span
                    class={`badge ${lastRun.status === "failed" ? "warn" : "subtle"}`}
                    title={lastRun.error ?? undefined}
                  >
                    Last run: {lastRun.status}
                  </span>
                )}
              </p>
            </div>
            {v.canAct && (
              <div class="actions">
                <a class="btn small" href={`/schedules/${s.id}/edit`}>
                  Edit
                </a>
                <form method="post" action={`/schedules/${s.id}/enabled`} class="inline">
                  <Csrf v={v} />
                  <input type="hidden" name="enabled" value={s.enabled ? "false" : "true"} />
                  <button class="btn ghost small" type="submit">
                    {s.enabled ? "Disable" : "Enable"}
                  </button>
                </form>
                <form
                  method="post"
                  action={`/schedules/${s.id}/delete`}
                  class="inline"
                  data-confirm={`Delete schedule "${s.name}"?`}
                >
                  <Csrf v={v} />
                  <button class="btn danger small" type="submit">
                    Delete
                  </button>
                </form>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Layout>
  );
}

export interface ScheduleFormValues {
  name: string;
  kind: "window" | "trigger";
  target: string;
  action: string;
  url: string;
  text: string;
  days: number[];
  startTime: string;
  endTime: string;
  times: string;
  cron: string;
  timezone: string;
  enabled: boolean;
}

export function ScheduleFormPage(props: {
  v: ViewCtx;
  values: ScheduleFormValues;
  groups: GroupRow[];
  devices: DeviceRow[];
  triggerActions: ActionKey[];
  scheduleId?: number;
  errors?: string[];
}) {
  const { v, values, scheduleId } = props;
  const editing = scheduleId !== undefined;
  return (
    <Layout v={v} title={editing ? "Edit schedule" : "New schedule"} active="/schedules">
      <h1>{editing ? "Edit schedule" : "New schedule"}</h1>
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
        action={editing ? `/schedules/${scheduleId}` : "/schedules"}
        class="stack schedule-form"
      >
        <Csrf v={v} />
        <label>
          Name
          <input
            type="text"
            name="name"
            value={values.name}
            required
            maxlength={80}
            placeholder="Night blackout"
          />
        </label>
        <fieldset class="kind">
          <legend>Type</legend>
          <label class="check">
            <input type="radio" name="kind" value="window" checked={values.kind === "window"} />{" "}
            Blackout window (keep displays dark between two times)
          </label>
          <label class="check">
            <input type="radio" name="kind" value="trigger" checked={values.kind === "trigger"} />{" "}
            Action at set times (refresh, go home…)
          </label>
        </fieldset>
        <label>
          Target
          <select name="target">
            {v.features.bulkActions && (
              <option value="all" selected={values.target === "all"}>
                All devices
              </option>
            )}
            {v.features.bulkActions && props.groups.length > 0 && (
              <optgroup label="Groups">
                {props.groups.map((g) => (
                  <option value={`group:${g.id}`} selected={values.target === `group:${g.id}`}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Devices">
              {props.devices.map((d) => (
                <option value={`device:${d.id}`} selected={values.target === `device:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <div class="trigger-only stack">
          <label>
            Action
            <select name="action">
              {props.triggerActions.map((k) => (
                <option value={k} selected={values.action === k}>
                  {ACTION_INFO[k].label}
                </option>
              ))}
            </select>
          </label>
          {props.triggerActions.includes("loadUrl") && (
            <label>
              URL (for "Load URL")
              <input type="url" name="url" value={values.url} placeholder="https://…" />
            </label>
          )}
        </div>
        <fieldset>
          <legend>Days</legend>
          <div class="days">
            {DAY_NAMES.map((n, i) => (
              <label class="day">
                <input
                  type="checkbox"
                  name="days"
                  value={String(i + 1)}
                  checked={values.days.includes(i + 1)}
                />
                <span>{n}</span>
              </label>
            ))}
          </div>
          <small class="window-only">For overnight windows, pick the day the window starts.</small>
        </fieldset>
        <div class="window-only row">
          <label class="grow">
            From
            <input type="time" name="startTime" value={values.startTime} />
          </label>
          <label class="grow">
            Until
            <input type="time" name="endTime" value={values.endTime} />
          </label>
        </div>
        <label class="window-only">
          Blackout text (optional)
          <input type="text" name="text" value={values.text} maxlength={200} />
        </label>
        <label class="trigger-only">
          Times (24h, comma separated)
          <input
            type="text"
            name="times"
            value={values.times}
            placeholder="06:55"
            inputmode="numeric"
          />
        </label>
        <details class="trigger-only" open={values.cron !== ""}>
          <summary>Advanced: cron expression</summary>
          <label>
            Cron (overrides days and times)
            <input type="text" name="cron" value={values.cron} placeholder="55 6 * * 1-5" />
          </label>
        </details>
        <label>
          Timezone
          <input
            type="text"
            name="timezone"
            value={values.timezone}
            required
            placeholder="Europe/Paris"
          />
        </label>
        <label class="check">
          <input type="checkbox" name="enabled" value="true" checked={values.enabled} /> Enabled
        </label>
        <div class="actions">
          <button type="submit" class="btn primary">
            {editing ? "Save" : "Create schedule"}
          </button>
          <a class="btn ghost" href="/schedules">
            Cancel
          </a>
        </div>
      </form>
    </Layout>
  );
}
