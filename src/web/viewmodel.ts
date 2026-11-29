import type { AppContext } from "../core/context.js";
import type { DeviceControlRow, DeviceRow, DeviceStateRow, GroupRow } from "../db/repo.js";
import { type ActionKey, availableActions } from "../providers/capabilities.js";
import { getProvider } from "../providers/registry.js";
import type { KioskProvider } from "../providers/types.js";

export interface DeviceView {
  d: DeviceRow;
  s: DeviceStateRow | undefined;
  ctl: DeviceControlRow | undefined;
  provider: KioskProvider | undefined;
  groupName: string | null;
  actions: ActionKey[];
  overrideUntil: number | null;
}

export function deviceView(ctx: AppContext, d: DeviceRow, groups?: GroupRow[]): DeviceView {
  const provider = getProvider(d.provider);
  const ctl = ctx.repo.getControl(d.id);
  const now = ctx.now();
  const group =
    d.groupId === null
      ? undefined
      : (groups ?? ctx.repo.listGroups()).find((g) => g.id === d.groupId);
  return {
    d,
    s: ctx.repo.getState(d.id),
    ctl,
    provider,
    groupName: group?.name ?? null,
    actions: provider?.implemented ? availableActions(provider, ctx.config.features) : [],
    overrideUntil: ctl?.overrideUntil && ctl.overrideUntil > now ? ctl.overrideUntil : null,
  };
}

/** Devices bucketed by group, groups in name order, ungrouped last. */
export function groupedDevices(
  ctx: AppContext,
): { group: GroupRow | null; devices: DeviceView[] }[] {
  const groups = ctx.repo.listGroups();
  const views = ctx.repo.listDevices().map((d) => deviceView(ctx, d, groups));
  const out: { group: GroupRow | null; devices: DeviceView[] }[] = groups
    .map((g) => ({
      group: g as GroupRow | null,
      devices: views.filter((v) => v.d.groupId === g.id),
    }))
    .filter((x) => x.devices.length > 0);
  const loose = views.filter(
    (v) => v.d.groupId === null || !groups.some((g) => g.id === v.d.groupId),
  );
  if (loose.length) out.push({ group: null, devices: loose });
  return out;
}
