import type { GroupRow } from "../../db/repo.js";
import type { DeviceView } from "../viewmodel.js";
import { DeviceCard } from "./device-card.js";
import { CmdButton, Layout, type ViewCtx } from "./layout.js";

export function DeviceGrid({
  groups,
  v,
}: {
  groups: { group: GroupRow | null; devices: DeviceView[] }[];
  v: ViewCtx;
}) {
  if (groups.length === 0) {
    return (
      <div class="empty">
        <p>No devices yet.</p>
        {v.canAct && (
          <a class="btn primary big" href="/devices/new">
            Add your first device
          </a>
        )}
      </div>
    );
  }
  const bulk = v.canAct && v.features.bulkActions;
  return (
    <>
      {groups.map(({ group, devices }) => (
        <section class="group">
          <div class="group-head">
            <h2>{group?.name ?? (groups.length > 1 ? "Ungrouped" : "Devices")}</h2>
            {bulk && group && devices.some((d) => d.actions.includes("refresh")) && (
              <CmdButton
                target="group"
                targetId={group.id}
                action="refresh"
                label="Reload group"
                variant="ghost"
              />
            )}
          </div>
          <div class="grid">
            {devices.map((dv) => (
              <DeviceCard dv={dv} v={v} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

export function HomePage({
  groups,
  v,
}: {
  groups: { group: GroupRow | null; devices: DeviceView[] }[];
  v: ViewCtx;
}) {
  const all = groups.flatMap((g) => g.devices);
  const bulk = v.canAct && v.features.bulkActions && all.length > 0;
  const anyRefresh = all.some((d) => d.actions.includes("refresh"));
  const anyBlackout = all.some((d) => d.actions.includes("blackout.on"));
  return (
    <Layout v={v} title="Devices" active="/">
      {bulk && (
        <div class="actionbar">
          {anyRefresh && (
            <CmdButton
              target="all"
              action="refresh"
              label="Reload all pages"
              variant="primary big"
              confirm={`Reload the page on all ${all.length} device(s)?`}
            />
          )}
          {anyBlackout && (
            <>
              <CmdButton
                target="all"
                action="blackout.on"
                label="Blackout all"
                variant="ghost"
                confirm="Black out every display?"
              />
              <CmdButton
                target="all"
                action="blackout.off"
                label="Wake all"
                variant="ghost"
                confirm="Wake every display?"
              />
            </>
          )}
        </div>
      )}
      <div id="grid" hx-get="/partials/grid" hx-trigger="sse:devices" hx-swap="innerHTML">
        <DeviceGrid groups={groups} v={v} />
      </div>
      {v.canAct && all.length > 0 && (
        <p class="center">
          <a class="btn ghost" href="/devices/new">
            + Add device
          </a>
        </p>
      )}
    </Layout>
  );
}
