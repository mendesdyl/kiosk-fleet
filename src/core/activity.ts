import type { AppContext } from "./context.js";

export interface ActivityEntry {
  actor: string;
  deviceId: number | null;
  deviceName: string | null;
  action: string;
  detail?: string | null;
  result: "ok" | "error" | "skipped";
  error?: string | null;
}

/** Writes to the activity log when FEATURE_ACTIVITY_LOG is on; always a no-op otherwise. */
export function logActivity(ctx: AppContext, entry: ActivityEntry): void {
  if (!ctx.config.features.activityLog) return;
  ctx.repo.logActivity({
    ts: ctx.now(),
    actor: entry.actor,
    deviceId: entry.deviceId,
    deviceName: entry.deviceName,
    action: entry.action,
    detail: entry.detail ?? null,
    result: entry.result,
    error: entry.error ?? null,
  });
  ctx.events.emit("activity", {});
}
