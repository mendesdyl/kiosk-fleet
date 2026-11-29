import type { Hono } from "hono";
import type { AppEnv } from "../../auth/types.js";
import { logActivity } from "../../core/activity.js";
import { CommandError, clearManualOverride, runCommand } from "../../core/commands.js";
import type { AppContext } from "../../core/context.js";
import { reconcileDevice } from "../../core/reconcile.js";
import type { DeviceInput } from "../../db/repo.js";
import { hostSchema, portSchema } from "../../providers/http.js";
import { kioskerProvider } from "../../providers/kiosker/index.js";
import { getProvider, listProviders } from "../../providers/registry.js";
import type { PollResult } from "../../providers/types.js";
import {
  canAct,
  feature,
  idParam,
  isHtmx,
  readBody,
  viewCtx,
  type WebDeps,
  wantsJson,
} from "../app.js";
import { parseCommand, parseDeviceInput, ValidationError } from "../forms.js";
import { deviceView } from "../viewmodel.js";
import {
  DeviceDetailPage,
  DeviceFormPage,
  type DeviceFormValues,
  deviceToForm,
  emptyDeviceForm,
  StatusPanel,
  TestResult,
} from "../views/device.js";
import { DeviceCardInner } from "../views/device-card.js";
import { CommandToast, Toast } from "../views/toast.js";

export function resolveGroup(
  ctx: AppContext,
  input: DeviceInput & { newGroup?: string },
): DeviceInput {
  if (!input.newGroup) return input;
  const existing = ctx.repo
    .listGroups()
    .find((g) => g.name.toLowerCase() === input.newGroup?.toLowerCase());
  const group = existing ?? ctx.repo.createGroup(input.newGroup);
  const { newGroup: _ignored, ...rest } = input;
  return { ...rest, groupId: group.id };
}

function formValuesFrom(raw: Record<string, unknown>): DeviceFormValues {
  const s = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  return {
    name: s("name"),
    provider: s("provider") || "kiosker",
    groupId: s("groupId"),
    newGroup: s("newGroup"),
    host: s("host"),
    port: s("port"),
    ssl: raw.ssl !== undefined,
    verifyTls: raw.verifyTls !== undefined,
    previewUrl: s("previewUrl"),
    notes: s("notes"),
    enabled: raw.enabled !== undefined,
  };
}

/** "Test connection": ping + status with the form's values, before saving. */
export async function testConnection(
  deps: WebDeps,
  raw: Record<string, unknown>,
): Promise<{ result?: PollResult; error?: string }> {
  const { ctx } = deps;
  const provider = getProvider(
    typeof raw.provider === "string" && raw.provider ? raw.provider : "kiosker",
  );
  if (!provider?.implemented) return { error: "This app is not supported yet." };
  const host = hostSchema.safeParse(raw.host);
  if (!host.success) return { error: "Enter a valid host first." };
  const port = portSchema.safeParse(raw.port || provider.defaultPort);
  if (!port.success) return { error: "Enter a valid port." };
  let token = typeof raw.token === "string" ? raw.token : "";
  const deviceId = Number(raw.deviceId);
  if (!token && Number.isInteger(deviceId) && deviceId > 0)
    token = ctx.repo.connectionFor(deviceId)?.token ?? "";
  if (!token) return { error: "Enter the API token first." };
  const settings = provider.settingsSchema.safeParse(
    typeof raw.settings === "object" && raw.settings ? raw.settings : {},
  );
  if (!settings.success) return { error: "Invalid provider settings." };
  const on = (v: unknown) => v === true || v === "true" || v === "on";
  const result = await provider.poll(
    {
      host: host.data,
      port: port.data,
      ssl: on(raw.ssl),
      verifyTls: on(raw.verifyTls),
      token,
      settings: settings.data,
    },
    { timeoutMs: ctx.config.poll.timeoutMs },
  );
  return { result };
}

export function deviceRoutes(app: Hono<AppEnv>, deps: WebDeps): void {
  const { ctx, poller } = deps;

  app.post("/commands", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const identity = c.get("identity");
    try {
      const { target, action } = parseCommand(raw);
      const result = await runCommand(ctx, {
        target,
        action,
        actor: identity?.user.name ?? "unknown",
        source: "manual",
      });
      if (isHtmx(c)) return c.html(<CommandToast r={result} />);
      return c.json(result);
    } catch (err) {
      const status =
        err instanceof CommandError ? err.status : err instanceof ValidationError ? 400 : 500;
      const message = err instanceof Error ? err.message : "Error";
      if (status === 500) ctx.logger.error("command failed", { error: message });
      if (isHtmx(c)) {
        // htmx only swaps 2xx by default; send the error toast with 200.
        return c.html(
          <Toast kind="err" title="Command rejected">
            {<p>{message}</p>}
          </Toast>,
        );
      }
      return c.json({ error: message }, status);
    }
  });

  app.get("/devices/new", canAct(deps), (c) =>
    c.html(
      <DeviceFormPage
        v={viewCtx(c, deps)}
        values={emptyDeviceForm(kioskerProvider as never)}
        providers={listProviders()}
        groups={ctx.repo.listGroups()}
      />,
    ),
  );

  app.post("/devices/test", canAct(deps), async (c) => {
    const raw = await readBody(c);
    const out = await testConnection(deps, raw);
    if (wantsJson(c) && !isHtmx(c)) {
      if (out.error) return c.json({ ok: false, error: out.error }, 400);
      const r = out.result;
      return c.json(
        r?.reachable
          ? { ok: true, snapshot: r.snapshot, warnings: r.warnings }
          : { ok: false, code: r?.error.code, error: r?.error.message },
      );
    }
    return c.html(<TestResult {...out} />);
  });

  app.post("/devices", canAct(deps), async (c) => {
    const raw = await readBody(c);
    try {
      const input = resolveGroup(ctx, parseDeviceInput(ctx, raw, { creating: true, form: true }));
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
      return c.redirect(`/devices/${d.id}`, 303);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return c.html(
        <DeviceFormPage
          v={viewCtx(c, deps)}
          values={formValuesFrom(raw)}
          providers={listProviders()}
          groups={ctx.repo.listGroups()}
          errors={err.problems}
        />,
        400,
      );
    }
  });

  app.get("/devices/:id", (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    const activity = ctx.config.features.activityLog
      ? ctx.repo.listActivity({ deviceId: d.id, limit: 10 })
      : [];
    return c.html(
      <DeviceDetailPage dv={deviceView(ctx, d)} v={viewCtx(c, deps)} activity={activity} />,
    );
  });

  app.get("/devices/:id/card", (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.html("");
    return c.html(<DeviceCardInner dv={deviceView(ctx, d)} v={viewCtx(c, deps)} />);
  });

  app.get("/devices/:id/status", (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.html("");
    return c.html(<StatusPanel dv={deviceView(ctx, d)} />);
  });

  app.get("/devices/:id/edit", canAct(deps), (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    return c.html(
      <DeviceFormPage
        v={viewCtx(c, deps)}
        values={deviceToForm(d)}
        providers={listProviders()}
        groups={ctx.repo.listGroups()}
        deviceId={d.id}
      />,
    );
  });

  app.post("/devices/:id", canAct(deps), async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    const raw = await readBody(c);
    try {
      const input = resolveGroup(ctx, parseDeviceInput(ctx, raw, { creating: false, form: true }));
      ctx.repo.updateDevice(d.id, input);
      logActivity(ctx, {
        actor: c.get("identity")?.user.name ?? "?",
        deviceId: d.id,
        deviceName: input.name,
        action: "device.edit",
        result: "ok",
      });
      ctx.events.emit("devices", {});
      const updated = ctx.repo.getDevice(d.id);
      if (updated) void poller.pollDevice(updated);
      return c.redirect(`/devices/${d.id}`, 303);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return c.html(
        <DeviceFormPage
          v={viewCtx(c, deps)}
          values={formValuesFrom(raw)}
          providers={listProviders()}
          groups={ctx.repo.listGroups()}
          deviceId={d.id}
          errors={err.problems}
        />,
        400,
      );
    }
  });

  app.post("/devices/:id/delete", canAct(deps), (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    ctx.repo.deleteDevice(d.id);
    logActivity(ctx, {
      actor: c.get("identity")?.user.name ?? "?",
      deviceId: null,
      deviceName: d.name,
      action: "device.delete",
      result: "ok",
    });
    ctx.events.emit("devices", {});
    return c.redirect("/", 303);
  });

  app.post("/devices/:id/enabled", canAct(deps), async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    const raw = await readBody(c);
    const enabled = raw.enabled === "true" || raw.enabled === true;
    ctx.repo.setDeviceEnabled(d.id, enabled);
    logActivity(ctx, {
      actor: c.get("identity")?.user.name ?? "?",
      deviceId: d.id,
      deviceName: d.name,
      action: enabled ? "device.enable" : "device.disable",
      result: "ok",
    });
    ctx.events.emit("devices", {});
    if (enabled) void poller.pollDevice({ ...d, enabled: true });
    return c.redirect(`/devices/${d.id}`, 303);
  });

  app.post("/devices/:id/resume", canAct(deps), async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d) return c.notFound();
    clearManualOverride(ctx, d.id);
    const outcome = ctx.config.features.schedules ? await reconcileDevice(ctx, d) : "unmanaged";
    logActivity(ctx, {
      actor: c.get("identity")?.user.name ?? "?",
      deviceId: d.id,
      deviceName: d.name,
      action: "schedule.resume",
      detail: outcome,
      result: "ok",
    });
    ctx.events.emit("device", { deviceId: d.id });
    if (isHtmx(c)) return c.html(<Toast kind="ok" title={`${d.name}: schedule resumed`} />);
    return c.json({ ok: true, outcome });
  });

  app.get("/devices/:id/screenshot", async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    const p = d ? getProvider(d.provider) : undefined;
    if (!d || !p?.capabilities.screenshot || !p.screenshot) return c.notFound();
    const conn = ctx.repo.connectionFor(d.id);
    if (!conn) return c.notFound();
    try {
      const shot = await p.screenshot(conn, { timeoutMs: ctx.config.poll.timeoutMs * 2 });
      return c.body(shot.body as Uint8Array<ArrayBuffer>, 200, {
        "content-type": shot.contentType,
        "cache-control": "no-store",
      });
    } catch {
      return c.body(null, 502);
    }
  });

  app.get("/devices/:id/preview-check", feature(deps, "preview"), async (c) => {
    const d = ctx.repo.getDevice(idParam(c));
    if (!d?.previewUrl) return c.html("");
    const verdict = await checkFrameable(d.previewUrl);
    if (verdict.ok) return c.html("");
    return c.html(<p class="note warn">{verdict.reason}</p>);
  });
}

/** Best-effort server-side check for headers that block iframes. */
export async function checkFrameable(url: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
    await res.body?.cancel();
    const xfo = res.headers.get("x-frame-options")?.toUpperCase();
    if (xfo && (xfo.includes("DENY") || xfo.includes("SAMEORIGIN"))) {
      return {
        ok: false,
        reason: `This page refuses to be embedded (X-Frame-Options: ${xfo}). Use "Open page in a new tab".`,
      };
    }
    const csp = res.headers.get("content-security-policy") ?? "";
    const fa = /frame-ancestors\s+([^;]+)/i.exec(csp)?.[1]?.trim();
    if (fa && !fa.includes("*")) {
      return {
        ok: false,
        reason: `This page limits who may embed it (frame-ancestors ${fa}). If the preview stays blank, use "Open page in a new tab".`,
      };
    }
    return { ok: true };
  } catch {
    return { ok: true }; // The server may not reach it; the browser might. Don't cry wolf.
  }
}
