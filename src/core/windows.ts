import type { DeviceRow, ScheduleRow } from "../db/repo.js";
import type { AppContext } from "./context.js";
import type { WindowSpec } from "./schedule-time.js";
import { scheduleTargetsDevice } from "./targets.js";

export function toWindowSpec(s: ScheduleRow): WindowSpec | null {
  if (s.kind !== "window" || !s.startTime || !s.endTime) return null;
  return { days: s.days, startTime: s.startTime, endTime: s.endTime, timezone: s.timezone };
}

/** Enabled blackout-window schedules that apply to a device. */
export function windowSchedulesFor(
  ctx: AppContext,
  device: DeviceRow,
  all?: ScheduleRow[],
): ScheduleRow[] {
  if (!ctx.config.features.schedules) return [];
  const list = all ?? ctx.repo.listSchedules({ enabledOnly: true, kind: "window" });
  return list.filter((s) => s.enabled && s.kind === "window" && scheduleTargetsDevice(s, device));
}
