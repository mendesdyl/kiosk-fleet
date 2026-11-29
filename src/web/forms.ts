import { z } from "zod";
import type { FeatureFlags } from "../config/env.js";
import { isValidTimezone } from "../config/env.js";
import type { AppContext } from "../core/context.js";
import { isValidCron, isValidHHMM } from "../core/schedule-time.js";
import type { Target } from "../core/targets.js";
import type { DeviceInput, ScheduleInput } from "../db/repo.js";
import {
  ACTION_INFO,
  ACTION_KEYS,
  type ActionKey,
  actionFromKey,
  featureAllows,
} from "../providers/capabilities.js";
import { hostSchema, portSchema } from "../providers/http.js";
import { getProvider, implementedProviders } from "../providers/registry.js";
import { type Action, ActionSchema } from "../providers/types.js";

export type FormData = Record<string, string | string[] | undefined>;

export class ValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
  }
}

const str = (v: unknown): string =>
  Array.isArray(v)
    ? String(v[0] ?? "")
    : typeof v === "string"
      ? v
      : v === undefined || v === null
        ? ""
        : String(v);
const bool = (v: unknown): boolean =>
  v === true || ["true", "on", "1", "yes"].includes(str(v).toLowerCase());
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : v === undefined || v === "" ? [] : [String(v)];

function zodProblems(err: z.ZodError, prefix = ""): string[] {
  return err.issues.map(
    (i) => `${prefix}${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`,
  );
}

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "must be an http(s) URL");

/** Normalises the add/edit device form or JSON body into a DeviceInput. */
export function parseDeviceInput(
  ctx: AppContext,
  raw: Record<string, unknown>,
  opts: { creating: boolean; form: boolean },
): DeviceInput & { newGroup?: string } {
  const problems: string[] = [];
  const name = str(raw.name).trim();
  if (!name || name.length > 80) problems.push("Name is required (max 80 characters)");
  const providerId = str(raw.provider) || "kiosker";
  const provider = getProvider(providerId);
  if (!provider) problems.push(`Unknown app "${providerId}"`);
  else if (!provider.implemented)
    problems.push(`${provider.displayName} support is planned but not implemented yet`);

  const host = hostSchema.safeParse(str(raw.host));
  if (!host.success) problems.push(...zodProblems(host.error, "Host: "));
  const port = portSchema.safeParse(str(raw.port) || String(provider?.defaultPort ?? 8081));
  if (!port.success) problems.push("Port must be 1–65535");

  const token = str(raw.token);
  if (opts.creating && !token) problems.push("Token is required");
  if (token.length > 1024) problems.push("Token is too long");

  let settings: Record<string, unknown> = {};
  if (provider) {
    const rawSettings =
      typeof raw.settings === "object" && raw.settings !== null ? raw.settings : {};
    const parsed = provider.settingsSchema.safeParse(rawSettings);
    if (parsed.success) settings = parsed.data;
    else problems.push(...zodProblems(parsed.error, "Settings: "));
  }

  const previewRaw = str(raw.previewUrl).trim();
  let previewUrl: string | null = null;
  if (previewRaw) {
    const p = httpUrl.safeParse(previewRaw);
    if (p.success) previewUrl = p.data;
    else problems.push("Preview URL must be an http(s) URL");
  }
  const notes = str(raw.notes);
  if (notes.length > 2000) problems.push("Notes are too long");

  let groupId: number | null = null;
  const newGroup = str(raw.newGroup).trim();
  const gid = raw.groupId;
  if (!newGroup && gid !== undefined && gid !== null && str(gid) !== "") {
    const n = Number(str(gid));
    if (!Number.isInteger(n) || !ctx.repo.getGroup(n)) problems.push("Unknown group");
    else groupId = n;
  }
  if (newGroup.length > 60) problems.push("Group name is too long");

  if (problems.length) throw new ValidationError(problems);
  return {
    name,
    groupId,
    provider: providerId,
    host: host.success ? host.data : "",
    port: port.success ? port.data : 0,
    ssl: bool(raw.ssl),
    verifyTls: bool(raw.verifyTls),
    ...(token ? { token } : {}),
    settings,
    previewUrl,
    notes,
    // An unchecked HTML checkbox is simply absent; JSON callers default to enabled.
    enabled: opts.form ? bool(raw.enabled) : raw.enabled === undefined ? true : bool(raw.enabled),
    ...(newGroup ? { newGroup } : {}),
  };
}

export function parseTarget(raw: unknown, rawId: unknown): Target {
  const type = str(raw);
  if (type !== "device" && type !== "group" && type !== "all")
    throw new ValidationError(["target must be device, group or all"]);
  if (type === "all") return { type, id: null };
  const id = Number(str(rawId));
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError(["targetId is required"]);
  return { type, id };
}

/**
 * Commands come either as a flat form (target, targetId, action key + params)
 * or as JSON { target: { type, id }, action: { type, ... } }.
 */
export function parseCommand(raw: Record<string, unknown>): { target: Target; action: Action } {
  let target: Target;
  if (typeof raw.target === "object" && raw.target !== null) {
    const t = raw.target as Record<string, unknown>;
    target = parseTarget(t.type, t.id);
  } else target = parseTarget(raw.target, raw.targetId);

  if (typeof raw.action === "object" && raw.action !== null) {
    const parsed = ActionSchema.safeParse(raw.action);
    if (!parsed.success) throw new ValidationError(zodProblems(parsed.error, "action: "));
    return { target, action: parsed.data };
  }
  const key = str(raw.action);
  const params: Record<string, unknown> = {};
  if (raw.url !== undefined) params.url = str(raw.url);
  if (str(raw.text)) params.text = str(raw.text);
  if (str(raw.background)) params.background = str(raw.background);
  if (str(raw.foreground)) params.foreground = str(raw.foreground);
  if (str(raw.expireMinutes))
    params.expireSeconds = Math.round(Number(str(raw.expireMinutes)) * 60);
  if (str(raw.level)) params.level = Number(str(raw.level));
  try {
    return { target, action: actionFromKey(key, params) };
  } catch (err) {
    if (err instanceof z.ZodError) throw new ValidationError(zodProblems(err, "action: "));
    throw new ValidationError([(err as Error).message]);
  }
}

/** Actions offered for trigger schedules. Sleep actions belong to windows instead. */
export function triggerActions(features: FeatureFlags): ActionKey[] {
  const providers = implementedProviders();
  return ACTION_KEYS.filter(
    (k) =>
      !k.startsWith("blackout.") &&
      !k.startsWith("screenPower.") &&
      k !== "brightness" &&
      featureAllows(k, features) &&
      providers.some((p) => p.capabilities[ACTION_INFO[k].capability]),
  );
}

export function parseScheduleInput(
  ctx: AppContext,
  raw: Record<string, unknown>,
  opts: { form: boolean },
): ScheduleInput {
  const problems: string[] = [];
  const f = ctx.config.features;
  const name = str(raw.name).trim();
  if (!name || name.length > 80) problems.push("Name is required (max 80 characters)");
  const kind = str(raw.kind) === "trigger" ? "trigger" : "window";

  let targetType: ScheduleInput["targetType"] = "all";
  let targetId: number | null = null;
  const t = str(raw.target);
  if (t === "all") targetType = "all";
  else {
    const m = /^(group|device):(\d+)$/.exec(t);
    if (!m) problems.push("Pick a target");
    else {
      targetType = m[1] as "group" | "device";
      targetId = Number(m[2]);
      if (targetType === "group" && !ctx.repo.getGroup(targetId)) problems.push("Unknown group");
      if (targetType === "device" && !ctx.repo.getDevice(targetId)) problems.push("Unknown device");
    }
  }
  if (targetType !== "device" && !f.bulkActions)
    problems.push("Group and all-device targets are disabled (FEATURE_BULK_ACTIONS)");

  const days = [...new Set(list(raw.days).map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    .sort();
  const timezone = str(raw.timezone).trim() || ctx.settings.get().defaultTimezone;
  if (!isValidTimezone(timezone)) problems.push(`Unknown timezone "${timezone}"`);

  let action = "blackout";
  let params: Record<string, unknown> = {};
  let startTime: string | null = null;
  let endTime: string | null = null;
  let times: string[] = [];
  let cron: string | null = null;

  if (kind === "window") {
    startTime = str(raw.startTime).trim();
    endTime = str(raw.endTime).trim();
    if (!isValidHHMM(startTime)) problems.push("Start time must be HH:MM");
    if (!isValidHHMM(endTime)) problems.push("End time must be HH:MM");
    if (days.length === 0) problems.push("Pick at least one day");
    const text = str(raw.text).trim();
    if (text) params = { text: text.slice(0, 200) };
  } else {
    action = str(raw.action);
    if (!triggerActions(f).includes(action as ActionKey)) problems.push("Pick an action");
    cron = str(raw.cron).trim() || null;
    if (cron) {
      if (!isValidCron(cron, isValidTimezone(timezone) ? timezone : "UTC"))
        problems.push("Invalid cron expression");
    } else {
      times = str(raw.times)
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (times.length === 0) problems.push("Enter at least one time (HH:MM)");
      for (const x of times) if (!isValidHHMM(x)) problems.push(`"${x}" is not a valid HH:MM time`);
      if (days.length === 0) problems.push("Pick at least one day");
    }
    if (action === "loadUrl") params = { url: str(raw.url).trim() };
    if (problems.length === 0) {
      try {
        actionFromKey(action, params);
      } catch (err) {
        problems.push(
          err instanceof z.ZodError ? zodProblems(err).join("; ") : (err as Error).message,
        );
      }
    }
  }

  if (problems.length) throw new ValidationError(problems);
  return {
    name,
    targetType,
    targetId,
    action,
    params,
    kind,
    days: days.length ? days : [1, 2, 3, 4, 5, 6, 7],
    startTime,
    endTime,
    times,
    cron,
    timezone,
    enabled: opts.form ? bool(raw.enabled) : raw.enabled === undefined ? true : bool(raw.enabled),
  };
}
