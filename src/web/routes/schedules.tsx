import type { Hono } from "hono";
import type { AppEnv } from "../../auth/types.js";
import { logActivity } from "../../core/activity.js";
import type { AppContext } from "../../core/context.js";
import { reconcileAll } from "../../core/reconcile.js";
import { activeWindow, nextTrigger, nextWindowStart } from "../../core/schedule-time.js";
import type { ScheduleRow } from "../../db/repo.js";
import { canAct, feature, idParam, readBody, viewCtx, type WebDeps } from "../app.js";
import { parseScheduleInput, triggerActions, ValidationError } from "../forms.js";
import {
  ScheduleFormPage,
  type ScheduleFormValues,
  type ScheduleListItem,
  SchedulesPage,
} from "../views/schedules.js";

export function targetLabel(
  ctx: AppContext,
  s: Pick<ScheduleRow, "targetType" | "targetId">,
): string {
  if (s.targetType === "all") return "All devices";
  if (s.targetType === "group")
    return `Group: ${ctx.repo.getGroup(s.targetId ?? -1)?.name ?? "(deleted)"}`;
  return ctx.repo.getDevice(s.targetId ?? -1)?.name ?? "(deleted device)";
}

export function scheduleItem(ctx: AppContext, s: ScheduleRow): ScheduleListItem {
  const now = ctx.now();
  let nextRun: number | null = null;
  let inWindowUntil: number | null = null;
  if (s.kind === "window" && s.startTime && s.endTime) {
    const spec = { days: s.days, startTime: s.startTime, endTime: s.endTime, timezone: s.timezone };
    inWindowUntil = activeWindow(spec, now)?.end ?? null;
    nextRun = nextWindowStart(spec, now);
  } else {
    nextRun = nextTrigger(
      { days: s.days, times: s.times, cron: s.cron, timezone: s.timezone },
      now,
    );
  }
  const last = ctx.repo.listRuns(s.id)[0];
  return {
    s,
    targetLabel: targetLabel(ctx, s),
    nextRun,
    inWindowUntil,
    lastRun: last ? { status: last.status, error: last.lastError } : undefined,
  };
}

function toForm(s: ScheduleRow): ScheduleFormValues {
  return {
    name: s.name,
    kind: s.kind,
    target: s.targetType === "all" ? "all" : `${s.targetType}:${s.targetId}`,
    action: s.kind === "trigger" ? s.action : "refresh",
    url: typeof s.params.url === "string" ? s.params.url : "",
    text: typeof s.params.text === "string" ? s.params.text : "",
    days: s.days,
    startTime: s.startTime ?? "22:00",
    endTime: s.endTime ?? "07:00",
    times: s.times.join(", "),
    cron: s.cron ?? "",
    timezone: s.timezone,
    enabled: s.enabled,
  };
}

function formFromRaw(raw: Record<string, unknown>, tz: string): ScheduleFormValues {
  const s = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  const days = Array.isArray(raw.days) ? raw.days.map(Number) : raw.days ? [Number(raw.days)] : [];
  return {
    name: s("name"),
    kind: s("kind") === "trigger" ? "trigger" : "window",
    target: s("target") || "all",
    action: s("action") || "refresh",
    url: s("url"),
    text: s("text"),
    days,
    startTime: s("startTime"),
    endTime: s("endTime"),
    times: s("times"),
    cron: s("cron"),
    timezone: s("timezone") || tz,
    enabled: raw.enabled !== undefined,
  };
}

export function scheduleRoutes(app: Hono<AppEnv>, deps: WebDeps): void {
  const { ctx } = deps;
  const on = feature(deps, "schedules");
  const formPage = (
    c: Parameters<typeof viewCtx>[0],
    values: ScheduleFormValues,
    scheduleId?: number,
    errors?: string[],
  ) => (
    <ScheduleFormPage
      v={viewCtx(c, deps)}
      values={values}
      groups={ctx.repo.listGroups()}
      devices={ctx.repo.listDevices()}
      triggerActions={triggerActions(ctx.config.features)}
      {...(scheduleId !== undefined ? { scheduleId } : {})}
      {...(errors ? { errors } : {})}
    />
  );
  // Apply desired state right away after edits instead of waiting for the next minute.
  const kick = () => void reconcileAll(ctx).catch(() => undefined);

  app.get("/schedules", on, (c) =>
    c.html(
      <SchedulesPage
        v={viewCtx(c, deps)}
        items={ctx.repo.listSchedules().map((s) => scheduleItem(ctx, s))}
      />,
    ),
  );

  app.get("/schedules/new", on, canAct(deps), (c) => {
    const tz = ctx.settings.get().defaultTimezone;
    return c.html(
      formPage(c, {
        name: "",
        kind: "window",
        target: ctx.config.features.bulkActions ? "all" : "",
        action: "refresh",
        url: "",
        text: "",
        days: [1, 2, 3, 4, 5, 6, 7],
        startTime: "22:00",
        endTime: "07:00",
        times: "06:55",
        cron: "",
        timezone: tz,
        enabled: true,
      }),
    );
  });

  app.post("/schedules", on, canAct(deps), async (c) => {
    const raw = await readBody(c);
    try {
      const input = parseScheduleInput(ctx, raw, { form: true });
      const s = ctx.repo.createSchedule(input, ctx.now());
      logActivity(ctx, {
        actor: c.get("identity")?.user.name ?? "?",
        deviceId: null,
        deviceName: null,
        action: "schedule.add",
        detail: s.name,
        result: "ok",
      });
      kick();
      return c.redirect("/schedules", 303);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return c.html(
        formPage(c, formFromRaw(raw, ctx.settings.get().defaultTimezone), undefined, err.problems),
        400,
      );
    }
  });

  app.get("/schedules/:id/edit", on, canAct(deps), (c) => {
    const s = ctx.repo.getSchedule(idParam(c));
    if (!s) return c.notFound();
    return c.html(formPage(c, toForm(s), s.id));
  });

  app.post("/schedules/:id", on, canAct(deps), async (c) => {
    const s = ctx.repo.getSchedule(idParam(c));
    if (!s) return c.notFound();
    const raw = await readBody(c);
    try {
      const input = parseScheduleInput(ctx, raw, { form: true });
      ctx.repo.updateSchedule(s.id, input, ctx.now());
      logActivity(ctx, {
        actor: c.get("identity")?.user.name ?? "?",
        deviceId: null,
        deviceName: null,
        action: "schedule.edit",
        detail: input.name,
        result: "ok",
      });
      kick();
      return c.redirect("/schedules", 303);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return c.html(formPage(c, formFromRaw(raw, s.timezone), s.id, err.problems), 400);
    }
  });

  app.post("/schedules/:id/enabled", on, canAct(deps), async (c) => {
    const s = ctx.repo.getSchedule(idParam(c));
    if (!s) return c.notFound();
    const raw = await readBody(c);
    ctx.repo.setScheduleEnabled(s.id, raw.enabled === "true", ctx.now());
    kick();
    return c.redirect("/schedules", 303);
  });

  app.post("/schedules/:id/delete", on, canAct(deps), (c) => {
    const s = ctx.repo.getSchedule(idParam(c));
    if (!s) return c.notFound();
    ctx.repo.deleteSchedule(s.id);
    logActivity(ctx, {
      actor: c.get("identity")?.user.name ?? "?",
      deviceId: null,
      deviceName: null,
      action: "schedule.delete",
      detail: s.name,
      result: "ok",
    });
    kick();
    return c.redirect("/schedules", 303);
  });
}
