import type { DeviceRow, ScheduleRow } from "../db/repo.js";
import { actionFromKey, actionKey, supports } from "../providers/capabilities.js";
import { getProvider } from "../providers/registry.js";
import { type Action, ProviderError } from "../providers/types.js";
import { logActivity } from "./activity.js";
import { applyOptimisticState } from "./commands.js";
import type { AppContext } from "./context.js";
import { createLimiter } from "./limit.js";
import { combinedActiveWindow, triggersBetween } from "./schedule-time.js";
import { sleepStrategy } from "./sleep.js";
import { resolveTarget } from "./targets.js";
import { toWindowSpec, windowSchedulesFor } from "./windows.js";

/**
 * Blackout windows are desired state, not events. Every pass, for every
 * device, we compute "should this display be asleep right now?" from the
 * enabled window schedules and correct the device if it disagrees. A missed
 * minute, a restart mid-window or a device that was offline at 22:00 all heal
 * on the next pass.
 *
 * Blackouts we send carry an expiry a few minutes past the window end, and are
 * renewed during the window, so a dead dashboard never leaves a display dark
 * for Kiosker's default 24 hours.
 */

export type ReconcileOutcome =
  | "unmanaged"
  | "override"
  | "unreachable"
  | "in_sync"
  | "sent_sleep"
  | "sent_wake"
  | "renewed"
  | "released"
  | "error";

const RENEW_BEFORE_MS = 30 * 60_000;

export async function reconcileDevice(
  ctx: AppContext,
  device: DeviceRow,
  windows?: ScheduleRow[],
): Promise<ReconcileOutcome> {
  const provider = getProvider(device.provider);
  if (!device.enabled || !provider?.implemented) return "unmanaged";
  const strategy = sleepStrategy(provider);
  if (!strategy) return "unmanaged";

  const now = ctx.now();
  const control = ctx.repo.getControl(device.id);
  const state = ctx.repo.getState(device.id);

  if (control?.overrideUntil) {
    if (now < control.overrideUntil) return "override";
    ctx.repo.setControl(device.id, { overrideUntil: null, overrideBy: null });
    ctx.events.emit("device", { deviceId: device.id });
  }

  const applicable = windowSchedulesFor(ctx, device, windows);
  const specs = applicable.map(toWindowSpec).filter((s) => s !== null);

  if (specs.length === 0) {
    // No window governs this device any more. Release a sleep we own.
    if (control?.leaseUntil) {
      if (!state?.reachable) return "unreachable";
      if (strategy.isAsleep(state) === true) {
        const ok = await send(ctx, device, strategy.wake(), "schedule");
        if (!ok) return "error";
      }
      ctx.repo.setControl(device.id, { leaseUntil: null });
      return "released";
    }
    return "unmanaged";
  }

  if (!state?.reachable) return "unreachable";

  const window = combinedActiveWindow(specs, now);
  const asleep = strategy.isAsleep(state);

  if (window) {
    const graceMs = ctx.config.schedule.blackoutGraceMinutes * 60_000;
    const leaseMaxMs = ctx.config.schedule.blackoutLeaseMaxHours * 3_600_000;
    const wantedExpiry = Math.min(window.end + graceMs, now + leaseMaxMs);
    const lease = control?.leaseUntil ?? null;
    let reason: "sleep" | "renew" | null = null;
    if (asleep !== true || lease === null || lease <= now) reason = "sleep";
    else if (strategy.expires) {
      const expiringSoon = lease - now < RENEW_BEFORE_MS && lease < wantedExpiry - 60_000;
      const tooLong = lease > window.end + graceMs + 60_000; // window was shortened
      if (expiringSoon || tooLong) reason = "renew";
    }
    if (!reason) return "in_sync";
    const params = firstParams(applicable);
    const expireSeconds = Math.max(60, Math.ceil((wantedExpiry - now) / 1000));
    const ok = await send(ctx, device, strategy.sleep(params, expireSeconds), "schedule");
    if (!ok) return "error";
    ctx.repo.setControl(device.id, {
      leaseUntil: strategy.expires ? wantedExpiry : window.end,
      lastReconcileAt: now,
      lastReconcileError: null,
    });
    return reason === "renew" ? "renewed" : "sent_sleep";
  }

  // Outside every window: the display should be awake.
  if (asleep === true) {
    const ok = await send(ctx, device, strategy.wake(), "schedule");
    if (!ok) return "error";
    ctx.repo.setControl(device.id, {
      leaseUntil: null,
      lastReconcileAt: now,
      lastReconcileError: null,
    });
    return "sent_wake";
  }
  if (control?.leaseUntil) ctx.repo.setControl(device.id, { leaseUntil: null });
  return "in_sync";
}

function firstParams(list: ScheduleRow[]): Record<string, unknown> {
  return list.find((s) => s.params && Object.keys(s.params).length > 0)?.params ?? {};
}

async function send(
  ctx: AppContext,
  device: DeviceRow,
  action: Action,
  actor: string,
): Promise<boolean> {
  const provider = getProvider(device.provider);
  const conn = ctx.repo.connectionFor(device.id);
  if (!provider || !conn) return false;
  try {
    await provider.execute(conn, action, { timeoutMs: ctx.config.poll.timeoutMs });
    applyOptimisticState(ctx, device.id, action);
    logActivity(ctx, {
      actor,
      deviceId: device.id,
      deviceName: device.name,
      action: actionKey(action),
      detail:
        action.type === "blackout" && action.on
          ? `expires in ${action.expireSeconds}s`
          : "reconcile",
      result: "ok",
    });
    ctx.events.emit("device", { deviceId: device.id });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.repo.setControl(device.id, { lastReconcileAt: ctx.now(), lastReconcileError: message });
    logActivity(ctx, {
      actor,
      deviceId: device.id,
      deviceName: device.name,
      action: actionKey(action),
      detail: "reconcile",
      result: "error",
      error: message,
    });
    return false;
  }
}

/** One reconcile pass over every enabled device. */
export async function reconcileAll(ctx: AppContext): Promise<Map<number, ReconcileOutcome>> {
  const out = new Map<number, ReconcileOutcome>();
  if (!ctx.config.features.schedules || ctx.config.readOnly) return out;
  const windows = ctx.repo.listSchedules({ enabledOnly: true, kind: "window" });
  const limit = createLimiter(ctx.config.poll.concurrency);
  const devices = ctx.repo.listDevices({ enabledOnly: true });
  await Promise.all(
    devices.map((d) =>
      limit(async () => {
        try {
          out.set(d.id, await reconcileDevice(ctx, d, windows));
        } catch (err) {
          ctx.logger.error("reconcile failed", { deviceId: d.id, error: (err as Error).message });
          out.set(d.id, "error");
        }
      }),
    ),
  );
  return out;
}

// ---------------------------------------------------------------------------
// One-shot trigger schedules (refresh at 06:55, …): planned into persisted
// runs, executed with retry + exponential backoff while the device is away.
// ---------------------------------------------------------------------------

/** Occurrences older than this when first seen (e.g. server was down) are logged as missed. */
export const CATCH_UP_MS = 15 * 60_000;

export function planTriggers(ctx: AppContext): number {
  if (!ctx.config.features.schedules) return 0;
  const now = ctx.now();
  let planned = 0;
  for (const s of ctx.repo.listSchedules({ enabledOnly: true, kind: "trigger" })) {
    const from = s.plannedUntil ?? now;
    const due = triggersBetween(
      { days: s.days, times: s.times, cron: s.cron, timezone: s.timezone },
      from,
      now,
    );
    ctx.repo.setPlannedUntil(s.id, now);
    if (due.length === 0) continue;
    const fresh = due.filter((t) => now - t <= CATCH_UP_MS);
    if (fresh.length < due.length) {
      logActivity(ctx, {
        actor: "schedule",
        deviceId: null,
        deviceName: null,
        action: s.action,
        detail: `${s.name}: ${due.length - fresh.length} occurrence(s) missed while the server was down`,
        result: "skipped",
      });
    }
    const latest = fresh.at(-1);
    if (latest === undefined) continue;
    const devices = resolveTarget(ctx, { type: s.targetType, id: s.targetId }).filter(
      (d) => d.enabled,
    );
    ctx.repo.addRuns(devices.map((d) => ({ scheduleId: s.id, deviceId: d.id, dueAt: latest })));
    planned += devices.length;
  }
  return planned;
}

const runsInFlight = new Set<number>();

/**
 * Executes due runs. With `deviceId`, runs every pending run for that device
 * immediately (used when a device comes back online).
 */
export async function processRuns(ctx: AppContext, deviceId?: number): Promise<void> {
  if (!ctx.config.features.schedules || ctx.config.readOnly) return;
  const now = ctx.now();
  const runs = ctx.repo.dueRuns(now, deviceId).filter((r) => !runsInFlight.has(r.id));
  const limit = createLimiter(ctx.config.poll.concurrency);
  const { retryAttempts, retryBaseSeconds } = ctx.config.schedule;
  await Promise.all(
    runs.map((run) =>
      limit(async () => {
        runsInFlight.add(run.id);
        try {
          const schedule = ctx.repo.getSchedule(run.scheduleId);
          const device = ctx.repo.getDevice(run.deviceId);
          const provider = device ? getProvider(device.provider) : undefined;
          const finish = (status: "done" | "failed", error: string | null) => {
            ctx.repo.updateRun(run.id, { attempts: run.attempts + 1, status, lastError: error });
            if (status === "failed" && schedule && device)
              ctx.events.emit("runFailed", {
                deviceId: device.id,
                deviceName: device.name,
                scheduleName: schedule.name,
                error: error ?? "unknown error",
              });
          };
          if (!schedule || !device?.enabled || !provider?.implemented) {
            ctx.repo.updateRun(run.id, {
              attempts: run.attempts,
              status: "failed",
              lastError: "target gone",
            });
            return;
          }
          let action: Action;
          try {
            action = actionFromKey(schedule.action, schedule.params);
          } catch (err) {
            finish("failed", (err as Error).message);
            return;
          }
          if (!supports(provider, action)) {
            finish("failed", "unsupported");
            return;
          }
          const conn = ctx.repo.connectionFor(device.id);
          if (!conn) return;
          const attempt = run.attempts + 1;
          try {
            await provider.execute(conn, action, { timeoutMs: ctx.config.poll.timeoutMs });
            finish("done", null);
            applyOptimisticState(ctx, device.id, action);
            logActivity(ctx, {
              actor: "schedule",
              deviceId: device.id,
              deviceName: device.name,
              action: schedule.action,
              detail: `${schedule.name}${attempt > 1 ? ` (attempt ${attempt})` : ""}`,
              result: "ok",
            });
            ctx.events.emit("device", { deviceId: device.id });
          } catch (err) {
            const e =
              err instanceof ProviderError ? err : new ProviderError("device_error", String(err));
            if (e.retryable && attempt < retryAttempts) {
              const delay = retryBaseSeconds * 1000 * 2 ** (attempt - 1);
              ctx.repo.updateRun(run.id, {
                attempts: attempt,
                status: "pending",
                nextAttemptAt: ctx.now() + delay,
                lastError: e.message,
              });
              return;
            }
            finish("failed", e.message);
            logActivity(ctx, {
              actor: "schedule",
              deviceId: device.id,
              deviceName: device.name,
              action: schedule.action,
              detail: `${schedule.name}: gave up after ${attempt} attempt(s)`,
              result: "error",
              error: e.message,
            });
          }
        } finally {
          runsInFlight.delete(run.id);
        }
      }),
    ),
  );
}
