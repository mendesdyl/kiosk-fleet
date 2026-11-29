import type { Context, Hono } from "hono";
import type { AppEnv } from "../../auth/types.js";
import { isValidTimezone } from "../../config/env.js";
import { adminOnly, canAct, feature, idParam, readBody, viewCtx, type WebDeps } from "../app.js";
import { ActivityPage, ActivityTable } from "../views/activity.js";
import { SettingsPage } from "../views/settings.js";

function activityFilter(c: Context) {
  const q = (k: string) => c.req.query(k)?.trim() || undefined;
  const device = q("device");
  const deviceId = device && /^\d+$/.test(device) ? Number(device) : undefined;
  return {
    raw: { device, action: q("action"), result: q("result"), actor: q("actor") },
    query: {
      ...(deviceId !== undefined ? { deviceId } : {}),
      ...(q("action") ? { action: q("action") } : {}),
      ...(q("result") ? { result: q("result") } : {}),
      ...(q("actor") ? { actor: q("actor") } : {}),
      limit: 200,
    },
  };
}

export function miscRoutes(app: Hono<AppEnv>, deps: WebDeps): void {
  const { ctx } = deps;

  app.get("/activity", feature(deps, "activityLog"), (c) => {
    const f = activityFilter(c);
    return c.html(
      <ActivityPage
        v={viewCtx(c, deps)}
        rows={ctx.repo.listActivity(f.query)}
        devices={ctx.repo.listDevices()}
        actors={ctx.repo.activityActors()}
        filter={f.raw}
      />,
    );
  });
  app.get("/partials/activity", feature(deps, "activityLog"), (c) => {
    const f = activityFilter(c);
    return c.html(<ActivityTable rows={ctx.repo.listActivity(f.query)} v={viewCtx(c, deps)} />);
  });

  const groupsWithCounts = () => {
    const devices = ctx.repo.listDevices();
    return ctx.repo
      .listGroups()
      .map((g) => ({ ...g, deviceCount: devices.filter((d) => d.groupId === g.id).length }));
  };

  app.get("/settings", adminOnly(), (c) =>
    c.html(
      <SettingsPage
        v={viewCtx(c, deps)}
        values={ctx.settings.get()}
        groups={groupsWithCounts()}
        config={ctx.config}
        saved={c.req.query("saved") === "1"}
      />,
    ),
  );

  app.post("/settings", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const poll = Number(raw.pollIntervalSeconds);
    const ret = Number(raw.activityRetentionDays);
    const tz = typeof raw.defaultTimezone === "string" ? raw.defaultTimezone.trim() : "";
    const errors: string[] = [];
    if (!Number.isInteger(poll) || poll < 5 || poll > 3600)
      errors.push("Poll interval must be 5–3600 seconds");
    if (!Number.isInteger(ret) || ret < 1 || ret > 3650)
      errors.push("Retention must be 1–3650 days");
    if (!isValidTimezone(tz)) errors.push(`Unknown timezone "${tz}"`);
    if (errors.length) {
      return c.html(
        <SettingsPage
          v={viewCtx(c, deps)}
          values={ctx.settings.get()}
          groups={groupsWithCounts()}
          config={ctx.config}
          errors={errors}
        />,
        400,
      );
    }
    ctx.settings.set({
      pollIntervalSeconds: poll,
      activityRetentionDays: ret,
      defaultTimezone: tz,
    });
    return c.redirect("/settings?saved=1", 303);
  });

  app.post("/groups", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (
      name &&
      name.length <= 60 &&
      !ctx.repo.listGroups().some((g) => g.name.toLowerCase() === name.toLowerCase())
    ) {
      ctx.repo.createGroup(name);
      ctx.events.emit("devices", {});
    }
    return c.redirect("/settings", 303);
  });

  app.post("/groups/:id", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const id = idParam(c);
    if (
      name &&
      name.length <= 60 &&
      ctx.repo.getGroup(id) &&
      !ctx.repo.listGroups().some((g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase())
    ) {
      ctx.repo.renameGroup(id, name);
      ctx.events.emit("devices", {});
    }
    return c.redirect("/settings", 303);
  });

  app.post("/groups/:id/delete", canAct(deps), (c) => {
    const id = idParam(c);
    if (ctx.repo.getGroup(id)) {
      ctx.repo.deleteGroup(id);
      ctx.events.emit("devices", {});
    }
    return c.redirect("/settings", 303);
  });
}
