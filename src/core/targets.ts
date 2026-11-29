import type { DeviceRow, ScheduleRow } from "../db/repo.js";
import type { TargetType } from "../db/schema.js";
import type { AppContext } from "./context.js";

export interface Target {
  type: TargetType;
  id: number | null;
}

/** Devices addressed by a target. Disabled devices are included so callers can report "skipped". */
export function resolveTarget(ctx: AppContext, target: Target): DeviceRow[] {
  switch (target.type) {
    case "device": {
      const d = target.id === null ? undefined : ctx.repo.getDevice(target.id);
      return d ? [d] : [];
    }
    case "group":
      return target.id === null ? [] : ctx.repo.devicesInGroup(target.id, false);
    case "all":
      return ctx.repo.listDevices();
  }
}

export function scheduleTargetsDevice(
  s: Pick<ScheduleRow, "targetType" | "targetId">,
  d: DeviceRow,
): boolean {
  switch (s.targetType) {
    case "all":
      return true;
    case "group":
      return d.groupId !== null && d.groupId === s.targetId;
    case "device":
      return d.id === s.targetId;
  }
}
