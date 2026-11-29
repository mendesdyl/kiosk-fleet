import { formatLocal } from "../../core/schedule-time.js";
import type { ActivityRow, DeviceRow } from "../../db/repo.js";
import { ACTION_INFO, ACTION_KEYS, type ActionKey } from "../../providers/capabilities.js";
import { Layout, type ViewCtx } from "./layout.js";

function actionLabel(a: string): string {
  return (ACTION_KEYS as readonly string[]).includes(a) ? ACTION_INFO[a as ActionKey].label : a;
}

export function ActivityTable({
  rows,
  v,
  compact,
}: {
  rows: ActivityRow[];
  v: ViewCtx;
  compact?: boolean;
}) {
  if (rows.length === 0) return <p class="muted">No activity yet.</p>;
  return (
    <ul class="log">
      {rows.map((r) => (
        <li class={`log-${r.result}`}>
          <span class="when">{formatLocal(r.ts, v.timezone, "dd LLL HH:mm:ss")}</span>
          <span class={`pill ${r.result}`}>{r.result}</span>
          <span class="what">
            <strong>{actionLabel(r.action)}</strong>
            {!compact && r.deviceName ? ` · ${r.deviceName}` : ""}
            {r.detail ? <span class="muted"> · {r.detail}</span> : null}
          </span>
          <span class="who">{r.actor}</span>
          {r.error && <span class="err block">{r.error}</span>}
        </li>
      ))}
    </ul>
  );
}

export function ActivityPage(props: {
  v: ViewCtx;
  rows: ActivityRow[];
  devices: DeviceRow[];
  actors: string[];
  filter: { device?: string; action?: string; result?: string; actor?: string };
}) {
  const { v, filter } = props;
  const qs = new URLSearchParams(
    Object.entries(filter).filter(([, x]) => x) as [string, string][],
  ).toString();
  return (
    <Layout v={v} title="Activity" active="/activity">
      <h1>Activity</h1>
      <form method="get" action="/activity" class="filters">
        <select name="device" aria-label="Device">
          <option value="">All devices</option>
          {props.devices.map((d) => (
            <option value={String(d.id)} selected={filter.device === String(d.id)}>
              {d.name}
            </option>
          ))}
        </select>
        <select name="action" aria-label="Action">
          <option value="">All actions</option>
          {ACTION_KEYS.map((k) => (
            <option value={k} selected={filter.action === k}>
              {ACTION_INFO[k].label}
            </option>
          ))}
        </select>
        <select name="result" aria-label="Result">
          <option value="">Any result</option>
          {["ok", "error", "skipped"].map((r) => (
            <option value={r} selected={filter.result === r}>
              {r}
            </option>
          ))}
        </select>
        <select name="actor" aria-label="Actor">
          <option value="">Anyone</option>
          {props.actors.map((a) => (
            <option value={a} selected={filter.actor === a}>
              {a}
            </option>
          ))}
        </select>
        <button class="btn" type="submit">
          Filter
        </button>
      </form>
      <div
        hx-get={`/partials/activity${qs ? `?${qs}` : ""}`}
        hx-trigger="sse:activity throttle:3s"
        hx-swap="innerHTML"
      >
        <ActivityTable rows={props.rows} v={v} />
      </div>
    </Layout>
  );
}
