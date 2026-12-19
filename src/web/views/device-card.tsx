import { formatLocal } from "../../core/schedule-time.js";
import type { DeviceView } from "../viewmodel.js";
import { CmdButton, RelTime, type ViewCtx } from "./layout.js";

export function StatusDot({ dv }: { dv: DeviceView }) {
  if (!dv.d.enabled)
    return <span role="img" class="dot off" title="Disabled" aria-label="Disabled"></span>;
  if (!dv.provider?.implemented)
    return (
      <span
        role="img"
        class="dot off"
        title="Provider not implemented"
        aria-label="Not implemented"
      ></span>
    );
  if (!dv.s?.lastPolled)
    return <span role="img" class="dot unknown" title="Not polled yet" aria-label="Unknown"></span>;
  return dv.s.reachable ? (
    <span role="img" class="dot on" title="Online" aria-label="Online"></span>
  ) : (
    <span
      role="img"
      class="dot down"
      title={dv.s.lastError ?? "Offline"}
      aria-label="Offline"
    ></span>
  );
}

export function Battery({ dv }: { dv: DeviceView }) {
  const s = dv.s;
  if (!s || s.battery === null || s.battery === undefined) return null;
  const low = s.battery <= 20 && s.charging !== true;
  return (
    <span class={`badge ${low ? "warn" : ""}`} title={s.batteryState ?? undefined}>
      {s.charging ? "⚡ " : ""}
      {s.battery}%
    </span>
  );
}

export function StateBadges({ dv }: { dv: DeviceView }) {
  const s = dv.s;
  const caps = dv.provider?.capabilities;
  return (
    <span class="badges">
      <Battery dv={dv} />
      {caps?.["status.blackout"] && s?.blackoutVisible === true && (
        <span class="badge dark">Blackout</span>
      )}
      {caps?.["status.screenOn"] && s?.screenOn === false && (
        <span class="badge dark">Screen off</span>
      )}
      {caps?.["status.screensaver"] && s?.screensaverVisible === true && (
        <span class="badge">Screensaver on screen</span>
      )}
      {caps?.["status.screensaver"] && s?.screensaverDisabled === true && (
        <span class="badge subtle">Screensaver disabled</span>
      )}
      {!dv.d.enabled && <span class="badge subtle">Disabled</span>}
      {dv.provider && !dv.provider.implemented && (
        <span class="badge subtle">Planned provider</span>
      )}
    </span>
  );
}

export function OverrideNote({ dv, v }: { dv: DeviceView; v: ViewCtx }) {
  if (!dv.overrideUntil) return null;
  return (
    <div class="override">
      <span>Manual override until {formatLocal(dv.overrideUntil, v.timezone, "HH:mm")}</span>
      {v.canAct && (
        <button
          type="button"
          class="btn ghost small"
          hx-post={`/devices/${dv.d.id}/resume`}
          hx-target="#toasts"
          hx-swap="afterbegin"
        >
          Resume schedule
        </button>
      )}
    </div>
  );
}

/** Inner card markup. The wrapper re-fetches it whenever SSE says the device changed. */
export function DeviceCardInner({ dv, v }: { dv: DeviceView; v: ViewCtx }) {
  const { d, s } = dv;
  const canQuick = v.canAct && d.enabled && dv.provider?.implemented;
  const blackoutKey = dv.actions.includes("blackout.on");
  const screenKey = dv.actions.includes("screenPower.off");
  const asleep = blackoutKey ? s?.blackoutVisible === true : s?.screenOn === false;
  return (
    <article class={`card ${s?.reachable ? "" : "is-down"} ${d.enabled ? "" : "is-disabled"}`}>
      <a class="card-head" href={`/devices/${d.id}`}>
        <StatusDot dv={dv} />
        <h3>{d.name}</h3>
        <span class="chev" aria-hidden="true">
          ›
        </span>
      </a>
      <StateBadges dv={dv} />
      <p class="meta">
        {s?.reachable ? (
          <>
            Seen <RelTime ms={s.lastSeen} />
          </>
        ) : s?.lastPolled ? (
          <>
            <span class="err">{shortError(s.lastErrorCode, s.lastError)}</span>
            {s.lastSeen ? (
              <>
                {" "}
                · last seen <RelTime ms={s.lastSeen} />
              </>
            ) : null}
          </>
        ) : (
          <span class="muted">Waiting for first poll…</span>
        )}
      </p>
      <OverrideNote dv={dv} v={v} />
      {canQuick && (
        <div class="quick">
          {dv.actions.includes("refresh") && (
            <CmdButton target="device" targetId={d.id} action="refresh" label="Reload page" />
          )}
          {(blackoutKey || screenKey) &&
            (asleep ? (
              <CmdButton
                target="device"
                targetId={d.id}
                action={blackoutKey ? "blackout.off" : "screenPower.on"}
                label="Wake"
              />
            ) : (
              <CmdButton
                target="device"
                targetId={d.id}
                action={blackoutKey ? "blackout.on" : "screenPower.off"}
                label={blackoutKey ? "Blackout" : "Screen off"}
                variant="ghost"
              />
            ))}
        </div>
      )}
    </article>
  );
}

export function DeviceCard({ dv, v }: { dv: DeviceView; v: ViewCtx }) {
  return (
    <div
      id={`device-${dv.d.id}`}
      class="card-wrap"
      hx-get={`/devices/${dv.d.id}/card`}
      hx-trigger={`sse:device-${dv.d.id}`}
      hx-swap="innerHTML"
    >
      <DeviceCardInner dv={dv} v={v} />
    </div>
  );
}

export function shortError(
  code: string | null | undefined,
  message: string | null | undefined,
): string {
  switch (code) {
    case "unauthorized":
      return "Bad token (401)";
    case "forbidden":
      return "Blocked by device IP filter (403)";
    case "timeout":
    case "unreachable":
      return "Offline";
    case "tls":
      return "TLS error";
    default:
      return message ? message.slice(0, 80) : "Offline";
  }
}
