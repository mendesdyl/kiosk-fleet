import type { Context, Hono } from "hono";
import type { AppEnv } from "../../auth/types.js";
import { isValidTimezone } from "../../config/env.js";
import { deliver } from "../../core/notifications/channels.js";
import {
  type NotificationSecret,
  type NotificationSettings,
  parseNotificationForm,
} from "../../core/notifications/settings.js";
import { adminOnly, canAct, feature, idParam, readBody, viewCtx, type WebDeps } from "../app.js";
import { ActivityPage, ActivityTable } from "../views/activity.js";
import { type NotificationsPanelProps, NotifyTestResult, SettingsPage } from "../views/settings.js";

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

  const notificationsPanel = (
    extra: Partial<NotificationsPanelProps> = {},
  ): NotificationsPanelProps | undefined => {
    if (!ctx.config.features.notifications) return undefined;
    const store = ctx.notifications;
    return {
      values: store.get(),
      has: {
        ntfyPassword: store.hasSecret("ntfyPassword"),
        ntfyToken: store.hasSecret("ntfyToken"),
        webhookUrl: store.hasSecret("webhookUrl"),
      },
      timezone: ctx.settings.get().defaultTimezone,
      ...extra,
    };
  };

  app.get("/settings", adminOnly(), (c) =>
    c.html(
      <SettingsPage
        v={viewCtx(c, deps)}
        values={ctx.settings.get()}
        groups={groupsWithCounts()}
        config={ctx.config}
        saved={c.req.query("saved") === "1"}
        notifications={notificationsPanel({ saved: c.req.query("notifications") === "saved" })}
      />,
    ),
  );

  /** Saved secrets for the auth mode in use; switching mode forgets the others. */
  const secretsFor = (n: NotificationSettings): NotificationSecret[] =>
    n.ntfy.auth === "basic" ? ["ntfyPassword"] : n.ntfy.auth === "token" ? ["ntfyToken"] : [];

  app.post("/settings/notifications", feature(deps, "notifications"), canAct(deps), async (c) => {
    const raw = await readBody(c);
    const store = ctx.notifications;
    const { values, secrets, errors } = parseNotificationForm(raw, store.get());
    const keep = secretsFor(values);
    if (values.ntfy.enabled && keep[0] && !secrets[keep[0]] && !store.hasSecret(keep[0]))
      errors.push(
        values.ntfy.auth === "basic"
          ? "ntfy password is required"
          : "ntfy access token is required",
      );
    if (values.webhook.enabled && !secrets.webhookUrl && !store.hasSecret("webhookUrl"))
      errors.push("Webhook URL is required to enable the webhook");
    if (errors.length) {
      return c.html(
        <SettingsPage
          v={viewCtx(c, deps)}
          values={ctx.settings.get()}
          groups={groupsWithCounts()}
          config={ctx.config}
          notifications={notificationsPanel({ values, errors })}
        />,
        400,
      );
    }
    for (const name of ["ntfyPassword", "ntfyToken"] as const) {
      if (!keep.includes(name)) store.setSecret(name, "");
      else if (secrets[name]) store.setSecret(name, secrets[name]);
    }
    if (secrets.webhookUrl) store.setSecret("webhookUrl", secrets.webhookUrl);
    store.set(values);
    ctx.logger.info("notification settings changed", {
      actor: c.get("identity")?.user.name ?? "?",
    });
    return c.redirect("/settings?notifications=saved#notifications", 303);
  });

  // Sends a test message with the form's current values (unsaved), falling back
  // to saved secrets for blank password/token/URL fields.
  app.post(
    "/settings/notifications/test",
    feature(deps, "notifications"),
    canAct(deps),
    async (c) => {
      const raw = await readBody(c);
      const store = ctx.notifications;
      const { values, secrets, errors } = parseNotificationForm(raw, store.get());
      if (errors.length) return c.html(<NotifyTestResult results={[]} errors={errors} />);
      const secret = (name: NotificationSecret) =>
        secrets[name] ??
        (name === "webhookUrl" || secretsFor(values).includes(name)
          ? store.getSecret(name)
          : undefined);
      const results = await deliver(
        values,
        secret,
        {
          event: "test",
          title: "kiosk-fleet test",
          message:
            "Notifications are working. You will get messages like this when a kiosk needs attention.",
          priority: 3,
          tags: ["test_tube"],
        },
        ctx.now(),
      );
      return c.html(<NotifyTestResult results={results} />);
    },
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
