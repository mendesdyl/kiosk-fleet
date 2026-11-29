import type { DeviceRow } from "../db/repo.js";
import { actionKey, featureAllows, supports } from "../providers/capabilities.js";
import { getProvider } from "../providers/registry.js";
import { type Action, ProviderError, type ProviderErrorCode } from "../providers/types.js";
import { logActivity } from "./activity.js";
import type { AppContext } from "./context.js";
import { createLimiter } from "./limit.js";
import { nextBoundary } from "./schedule-time.js";
import { isSleepAction } from "./sleep.js";
import { resolveTarget, type Target } from "./targets.js";
import { toWindowSpec, windowSchedulesFor } from "./windows.js";

export interface DeviceResult {
  deviceId: number;
  deviceName: string;
  status: "ok" | "error" | "skipped";
  code?: ProviderErrorCode | "disabled" | "not_found";
  message?: string;
}

export interface BatchResult {
  action: string;
  results: DeviceResult[];
  ok: number;
  failed: number;
  skipped: number;
}

/** Request-level errors (the API maps these to HTTP status codes). */
export class CommandError extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
  }
}

export interface CommandRequest {
  target: Target;
  action: Action;
  actor: string;
  source: "manual" | "schedule";
}

/**
 * Fans one action out to every device in the target, in parallel with bounded
 * concurrency. A failure on one device never fails the batch: each device gets
 * its own result, activity-log entry and SSE update.
 */
export async function runCommand(ctx: AppContext, req: CommandRequest): Promise<BatchResult> {
  const key = actionKey(req.action);
  if (ctx.config.readOnly) throw new CommandError(403, "Read-only mode: commands are disabled.");
  if (!featureAllows(req.action, ctx.config.features)) throw new CommandError(404, "Not found");
  if (req.target.type !== "device" && !ctx.config.features.bulkActions) {
    throw new CommandError(404, "Not found");
  }

  const devices = resolveTarget(ctx, req.target);
  if (req.target.type === "device") {
    const d = devices[0];
    if (!d) throw new CommandError(404, "Device not found");
    const p = getProvider(d.provider);
    if (!p || !supports(p, req.action)) {
      throw new CommandError(
        400,
        `${p?.displayName ?? d.provider} does not support "${key}". Supported actions are listed on the device page.`,
      );
    }
  }
  if (req.target.type === "group" && req.target.id !== null && !ctx.repo.getGroup(req.target.id)) {
    throw new CommandError(404, "Group not found");
  }

  const limit = createLimiter(ctx.config.poll.concurrency);
  const results = await Promise.all(devices.map((d) => limit(() => runOne(ctx, d, req))));
  return {
    action: key,
    results,
    ok: results.filter((r) => r.status === "ok").length,
    failed: results.filter((r) => r.status === "error").length,
    skipped: results.filter((r) => r.status === "skipped").length,
  };
}

async function runOne(ctx: AppContext, d: DeviceRow, req: CommandRequest): Promise<DeviceResult> {
  const key = actionKey(req.action);
  const base = { deviceId: d.id, deviceName: d.name };
  const skip = (code: DeviceResult["code"], message: string): DeviceResult => {
    logActivity(ctx, {
      actor: req.actor,
      deviceId: d.id,
      deviceName: d.name,
      action: key,
      result: "skipped",
      error: message,
    });
    return { ...base, status: "skipped", code, message };
  };
  if (!d.enabled) return skip("disabled", "Device is disabled");
  const provider = getProvider(d.provider);
  if (!provider?.implemented) return skip("not_implemented", "Provider not implemented");
  if (!supports(provider, req.action))
    return skip("unsupported", `${provider.displayName} does not support ${key}`);
  const conn = ctx.repo.connectionFor(d.id);
  if (!conn) return { ...base, status: "error", code: "not_found", message: "Device not found" };

  try {
    await provider.execute(conn, req.action, { timeoutMs: ctx.config.poll.timeoutMs });
  } catch (err) {
    const e =
      err instanceof ProviderError
        ? err
        : new ProviderError("device_error", (err as Error).message);
    logActivity(ctx, {
      actor: req.actor,
      deviceId: d.id,
      deviceName: d.name,
      action: key,
      detail: detailOf(req.action),
      result: "error",
      error: e.message,
    });
    return { ...base, status: "error", code: e.code, message: e.message };
  }

  applyOptimisticState(ctx, d.id, req.action);
  if (req.source === "manual" && isSleepAction(req.action)) setManualOverride(ctx, d, req.actor);
  logActivity(ctx, {
    actor: req.actor,
    deviceId: d.id,
    deviceName: d.name,
    action: key,
    detail: detailOf(req.action),
    result: "ok",
  });
  ctx.events.emit("device", { deviceId: d.id });
  return { ...base, status: "ok" };
}

function detailOf(a: Action): string | null {
  if (a.type === "loadUrl") return a.url;
  if (a.type === "blackout" && a.on && a.expireSeconds) return `expires in ${a.expireSeconds}s`;
  if (a.type === "brightness") return `${a.level}%`;
  return null;
}

export function applyOptimisticState(ctx: AppContext, deviceId: number, a: Action): void {
  if (a.type === "blackout") ctx.repo.patchState(deviceId, { blackoutVisible: a.on });
  else if (a.type === "screenPower") ctx.repo.patchState(deviceId, { screenOn: a.on });
  else if (a.type === "screensaver" && a.mode !== "dismiss")
    ctx.repo.patchState(deviceId, { screensaverDisabled: a.mode === "disable" });
  else if (a.type === "screensaver") ctx.repo.patchState(deviceId, { screensaverVisible: false });
}

/**
 * A manual blackout/wake pauses reconcile for that device until the next
 * boundary of any window that applies to it. No window applies → no override.
 */
export function setManualOverride(ctx: AppContext, d: DeviceRow, actor: string): void {
  const specs = windowSchedulesFor(ctx, d)
    .map(toWindowSpec)
    .filter((s) => s !== null);
  if (specs.length === 0) return;
  const until = nextBoundary(specs, ctx.now());
  if (until === null) return;
  // A manual action also releases our lease: the device now shows what the human chose.
  ctx.repo.setControl(d.id, { overrideUntil: until, overrideBy: actor, leaseUntil: null });
}

export function clearManualOverride(ctx: AppContext, deviceId: number): void {
  ctx.repo.setControl(deviceId, { overrideUntil: null, overrideBy: null });
  ctx.events.emit("device", { deviceId });
}
