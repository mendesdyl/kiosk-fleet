import { Hono } from "hono";
import type { AppEnv } from "../../auth/types.js";
import { logActivity } from "../../core/activity.js";
import { CommandError, runCommand } from "../../core/commands.js";
import { reconcileAll } from "../../core/reconcile.js";
import type { DeviceRow } from "../../db/repo.js";
import { listProviders } from "../../providers/registry.js";
import { canAct, feature, idParam, readBody, type WebDeps } from "../app.js";
import { parseCommand, parseDeviceInput, parseScheduleInput, ValidationError } from "../forms.js";
import { deviceView } from "../viewmodel.js";
import { resolveGroup, testConnection } from "./devices.js";
import { scheduleItem } from "./schedules.js";

/**
 * JSON API. Same auth, roles, CSRF (X-CSRF-Token header) and feature flags as
 * the UI. Device tokens are write-only: accepted on create/update, never returned.
 */
export function apiRoutes(deps: WebDeps): Hono<AppEnv> {
  const { ctx, poller } = deps;
  const api = new Hono<AppEnv>();

  const deviceJson = (d: DeviceRow) => {
    const v = deviceView(ctx, d);
    return {
      id: d.id,
      name: d.name,
      groupId: d.groupId,
      group: v.groupName,
      provider: d.provider,
      host: d.host,
      port: d.port,
      ssl: d.ssl,
      verifyTls: d.verifyTls,
      settings: d.settings,
      previewUrl: d.previewUrl,
      notes: d.notes,
      enabled: d.enabled,
      createdAt: d.createdAt,
      hasToken: true,
      capabilities: v.provider?.capabilities ?? null,
      actions: v.actions,
      overrideUntil: v.overrideUntil,
      state: v.s
        ? {
            reachable: v.s.reachable,
            lastSeen: v.s.lastSeen,
            lastPolled: v.s.lastPolled,
            battery: v.s.battery,
            charging: v.s.charging,
            batteryState: v.s.batteryState,
            model: v.s.model,
            os: v.s.os,
            appName: v.s.appName,
            appVersion: v.s.appVersion,
            screensaver: { disabled: v.s.screensaverDisabled, visible: v.s.screensaverVisible },
            blackoutVisible: v.s.blackoutVisible,
            screenOn: v.s.screenOn,
            lastError: v.s.lastError,
            lastErrorCode: v.s.lastErrorCode,
          }
        : null,
    };
  };

  const fail = (err: unknown) => {
    if (err instanceof ValidationError)
      return { status: 400 as const, body: { error: "Invalid input", problems: err.problems } };
    if (err instanceof CommandError) return { status: err.status, body: { error: err.message } };
    throw err;
  };

  api.get("/providers", (c) =>
    c.json(
      listProviders().map((p) => ({
        id: p.id,
        displayName: p.displayName,
        platform: p.platform,
        implemented: p.implemented,
        defaultPort: p.defaultPort,
        capabilities: p.capabilities,
      })),
    ),
  );

  api.get("/groups", (c) => c.json(ctx.repo.listGroups()));
  api.post("/groups", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!name || name.length > 60) return c.json({ error: "name is required (max 60)" }, 400);
    if (ctx.repo.listGroups().some((g) => g.name.toLowerCase() === name.toLowerCase()))
      return c.json({ error: "exists" }, 409);
    const g = ctx.repo.createGroup(name);
    ctx.events.emit("devices", {});
    return c.json(g, 201);
  });

  api.get("/devices", (c) => c.json(ctx.repo.listDevices().map(deviceJson)));
  api.get("/devices/:id", (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    return d ? c.json(deviceJson(d)) : c.json({ error: "Not found" }, 404);
  });

  api.post("/devices", canAct(deps), async (c) => {
    try {
      const input = resolveGroup(
        ctx,
        parseDeviceInput(ctx, await readBody(c), { creating: true, form: false }),
      );
      const d = ctx.repo.createDevice(input);
      logActivity(ctx, {
        actor: c.get("identity")?.user.name ?? "?",
        deviceId: d.id,
        deviceName: d.name,
        action: "device.add",
        result: "ok",
      });
      ctx.events.emit("devices", {});
      void poller.pollDevice(d);
      return c.json(deviceJson(d), 201);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  api.patch("/devices/:id", canAct(deps), async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.json({ error: "Not found" }, 404);
    const body = await readBody(c);
    const merged = { ...d, groupId: d.groupId ?? "", previewUrl: d.previewUrl ?? "", ...body };
    try {
      const input = resolveGroup(
        ctx,
        parseDeviceInput(ctx, merged, { creating: false, form: false }),
      );
      ctx.repo.updateDevice(d.id, input);
      ctx.events.emit("devices", {});
      const updated = ctx.repo.getDevice(d.id);
      if (!updated) return c.json({ error: "Not found" }, 404);
      void poller.pollDevice(updated);
      return c.json(deviceJson(updated));
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  api.delete("/devices/:id", canAct(deps), (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.json({ error: "Not found" }, 404);
    ctx.repo.deleteDevice(d.id);
    ctx.events.emit("devices", {});
    return c.body(null, 204);
  });

  api.post("/devices/test", canAct(deps), async (c) => {
    const out = await testConnection(deps, await readBody(c));
    if (out.error) return c.json({ ok: false, error: out.error }, 400);
    const r = out.result;
    if (!r) return c.json({ ok: false }, 500);
    return c.json(
      r.reachable
        ? { ok: true, snapshot: r.snapshot, warnings: r.warnings }
        : { ok: false, code: r.error.code, error: r.error.message },
    );
  });

  api.post("/commands", canAct(deps), async (c) => {
    try {
      const { target, action } = parseCommand(await readBody(c));
      const result = await runCommand(ctx, {
        target,
        action,
        actor: c.get("identity")?.user.name ?? "?",
        source: "manual",
      });
      return c.json(result);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  const schedulesOn = feature(deps, "schedules");
  api.get("/schedules", schedulesOn, (c) =>
    c.json(
      ctx.repo.listSchedules().map((s) => {
        const item = scheduleItem(ctx, s);
        return {
          ...s,
          targetLabel: item.targetLabel,
          nextRun: item.nextRun,
          inWindowUntil: item.inWindowUntil,
        };
      }),
    ),
  );
  api.post("/schedules", schedulesOn, canAct(deps), async (c) => {
    try {
      const s = ctx.repo.createSchedule(
        parseScheduleInput(ctx, await readBody(c), { form: false }),
        ctx.now(),
      );
      void reconcileAll(ctx).catch(() => undefined);
      return c.json(s, 201);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });
  api.delete("/schedules/:id", schedulesOn, canAct(deps), (c) => {
    const s = ctx.repo.getSchedule(idParam(c));
    if (!s) return c.json({ error: "Not found" }, 404);
    ctx.repo.deleteSchedule(s.id);
    void reconcileAll(ctx).catch(() => undefined);
    return c.body(null, 204);
  });

  api.get("/activity", feature(deps, "activityLog"), (c) => {
    const device = c.req.query("device");
    return c.json(
      ctx.repo.listActivity({
        ...(device && /^\d+$/.test(device) ? { deviceId: Number(device) } : {}),
        ...(c.req.query("action") ? { action: c.req.query("action") } : {}),
        ...(c.req.query("result") ? { result: c.req.query("result") } : {}),
        limit: Number(c.req.query("limit")) || 100,
      }),
    );
  });

  return api;
}
