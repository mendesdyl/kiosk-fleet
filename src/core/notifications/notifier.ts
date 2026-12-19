import { DateTime } from "luxon";
import type { DeviceRow, DeviceStateRow } from "../../db/repo.js";
import type { AppContext } from "../context.js";
import { type ChannelResult, deliver, type Notice } from "./channels.js";
import type { NotificationSettings, NotifyEvent } from "./settings.js";

/**
 * Turns device state into notifications (ntfy and/or webhook, Settings → Notifications).
 *
 * Every tick it looks at every enabled device:
 * - down: unreachable for `downAfterMinutes`, or answering 401/403 (sent right away,
 *   waiting will not fix a revoked token). Repeated every `reminderHours` while down.
 * - back online: after a down message was sent.
 * - low battery: at or below the threshold and not charging; once per episode.
 * Schedule failures arrive as `runFailed` events.
 *
 * Several messages due in the same tick go out as one notification. During quiet
 * hours nothing is sent; due messages wait and go out when quiet hours end.
 * Condition state is stored in the settings table, so a restart does not resend.
 */
export type SendFn = (notice: Notice) => Promise<ChannelResult[]>;

type Kind = "down" | "battery";
interface Condition {
  since: number;
  lastSentAt: number | null;
  /** For down: why, so the message can say so and pick the event toggle. */
  reason?: "unreachable" | "auth";
}

const STATE_KEY = "notifications.state";
const AUTH_CODES = new Set(["unauthorized", "forbidden"]);
const TICK_MS = 30_000;
const FAILURE_BACKOFF_MS = 5 * 60_000;

export class Notifier {
  #timer: NodeJS.Timeout | undefined;
  #unsubscribe: (() => void) | undefined;
  #conditions: Map<string, Condition>;
  /** One-shot messages (back online, schedule failures) waiting to be sent. */
  #queue: Notice[] = [];
  #retryAfter = 0;
  #running = false;
  readonly #send: SendFn;

  constructor(
    private readonly ctx: AppContext,
    send?: SendFn,
  ) {
    this.#send =
      send ??
      ((n) =>
        deliver(
          this.ctx.notifications.get(),
          (name) => this.ctx.notifications.getSecret(name),
          n,
          ctx.now(),
        ));
    this.#conditions = this.#load();
  }

  start(): void {
    if (!this.ctx.config.features.notifications) return;
    if (this.ctx.notifications.importLegacy(this.ctx.config)) {
      this.ctx.logger.info("imported ALERT_* settings into Settings → Notifications");
    }
    this.#unsubscribe = this.ctx.events.on("runFailed", (e) => this.onRunFailed(e));
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#unsubscribe?.();
  }

  onRunFailed(e: { deviceId: number; deviceName: string; scheduleName: string; error: string }) {
    if (!this.ctx.notifications.get().events.scheduleFailed) return;
    this.#queue.push({
      event: "scheduleFailed",
      title: `Schedule failed on ${e.deviceName}`,
      message: `"${e.scheduleName}" failed after all retries: ${e.error}`,
      priority: 4,
      tags: ["calendar", "x"],
      device: { id: e.deviceId, name: e.deviceName },
    });
  }

  async tick(): Promise<void> {
    if (this.#running || !this.ctx.config.features.notifications) return;
    this.#running = true;
    try {
      await this.#tick();
    } catch (err) {
      this.ctx.logger.error("notification tick failed", { error: (err as Error).message });
    } finally {
      this.#running = false;
    }
  }

  async #tick(): Promise<void> {
    const now = this.ctx.now();
    const s = this.ctx.notifications.get();
    const due: { notice: Notice; mark?: string }[] = [];
    const seen = new Set<string>();
    let changed = false;

    for (const device of this.ctx.repo.listDevices()) {
      if (!device.enabled) continue;
      const state = this.ctx.repo.getState(device.id);
      if (!state) continue;
      for (const [kind, reason] of this.#active(device, state, s, now)) {
        const key = `${device.id}:${kind}`;
        seen.add(key);
        let c = this.#conditions.get(key);
        if (!c) {
          // For down, count from when polls started failing, not from when we noticed.
          const since = kind === "down" ? (state.offlineSince ?? now) : now;
          c = { since, lastSentAt: null, ...(reason ? { reason } : {}) };
          this.#conditions.set(key, c);
          changed = true;
        } else if (reason && c.reason !== reason) {
          c.reason = reason;
          changed = true;
        }
        const notice = this.#conditionNotice(kind, c, device, state, s, now);
        if (notice) due.push({ notice, mark: key });
      }
    }
    // Conditions that cleared (or whose device was disabled/deleted).
    for (const [key, c] of this.#conditions) {
      if (seen.has(key)) continue;
      this.#conditions.delete(key);
      changed = true;
      const [idStr, kind] = key.split(":");
      const device = this.ctx.repo.getDevice(Number(idStr));
      if (kind === "down" && c.lastSentAt !== null && device?.enabled && s.events.online) {
        const state = this.ctx.repo.getState(device.id);
        if (state?.reachable) {
          this.#queue.push({
            event: "online",
            title: `${device.name} is back online`,
            message: `Down for ${duration(now - c.since)}.`,
            priority: 3,
            tags: ["white_check_mark"],
            device: { id: device.id, name: device.name },
          });
        }
      }
    }

    if (!channelsEnabled(s, this.ctx)) {
      // Nothing to send to. Keep conditions unsent, so enabling a channel later
      // reports kiosks that are already down; drop one-shot messages.
      this.#queue = [];
      if (changed) this.#save();
      return;
    }
    const outgoing = [...due.map((d) => d.notice), ...this.#queue];
    if (outgoing.length > 0 && now >= this.#retryAfter && !inQuietHours(s, this.#tz(), now)) {
      const results = await this.#send(combine(outgoing));
      const failed = results.filter((r) => !r.ok);
      for (const f of failed) {
        this.ctx.logger.warn("notification failed", { channel: f.channel, error: f.error });
      }
      if (results.length > 0 && failed.length === results.length) {
        this.#retryAfter = now + FAILURE_BACKOFF_MS;
      } else {
        this.#retryAfter = 0;
        this.#queue = [];
        for (const d of due) {
          const c = d.mark ? this.#conditions.get(d.mark) : undefined;
          if (c) c.lastSentAt = now;
        }
        changed = true;
        this.ctx.logger.info("notification sent", { count: outgoing.length });
      }
    }
    if (changed) this.#save();
  }

  /** Conditions currently true for a device. */
  #active(
    device: DeviceRow,
    st: DeviceStateRow,
    s: NotificationSettings,
    now: number,
  ): [Kind, Condition["reason"]][] {
    const out: [Kind, Condition["reason"]][] = [];
    if (!st.reachable && st.lastPolled) {
      if (st.lastErrorCode && AUTH_CODES.has(st.lastErrorCode)) out.push(["down", "auth"]);
      else if (now - (st.offlineSince ?? now) >= s.downAfterMinutes * 60_000)
        out.push(["down", "unreachable"]);
    }
    if (st.reachable && st.battery !== null && st.battery !== undefined) {
      const key = `${device.id}:battery`;
      const low = st.battery <= s.lowBatteryPercent && st.charging !== true;
      // Hysteresis: stay "low" until charging or 5 points above the threshold.
      const stillLow =
        this.#conditions.has(key) && st.charging !== true && st.battery <= s.lowBatteryPercent + 5;
      if (low || stillLow) out.push(["battery", undefined]);
    } else if (!st.reachable && this.#conditions.has(`${device.id}:battery`)) {
      out.push(["battery", undefined]); // unknown while offline: keep the episode open
    }
    return out;
  }

  #conditionNotice(
    kind: Kind,
    c: Condition,
    device: DeviceRow,
    st: DeviceStateRow,
    s: NotificationSettings,
    now: number,
  ): Notice | undefined {
    const ref = { id: device.id, name: device.name };
    if (kind === "battery") {
      if (c.lastSentAt !== null || !s.events.lowBattery || !st.reachable) return undefined;
      return {
        event: "lowBattery",
        title: `${device.name} battery low`,
        message: `Battery at ${st.battery}% and not charging.`,
        priority: 3,
        tags: ["battery"],
        device: ref,
      };
    }
    const event: NotifyEvent = c.reason === "auth" ? "authError" : "down";
    if (!s.events[event]) return undefined;
    const reminder = c.lastSentAt !== null;
    if (
      reminder &&
      (s.reminderHours === 0 || now - (c.lastSentAt ?? 0) < s.reminderHours * 3_600_000)
    )
      return undefined;
    const downFor = duration(now - (st.offlineSince ?? c.since));
    return c.reason === "auth"
      ? {
          event,
          title: `${device.name} rejects the dashboard`,
          message: `${sentence(st.lastError) ?? "HTTP 401/403. Check the API token or the app's IP filter."}${reminder ? ` Still failing after ${downFor}.` : ""}`,
          priority: 4,
          tags: ["lock"],
          device: ref,
          reminder,
        }
      : {
          event,
          title: reminder ? `${device.name} still down` : `${device.name} is down`,
          message: `Unreachable for ${downFor}${st.lastError ? `: ${sentence(st.lastError)}` : "."}`,
          priority: 4,
          tags: ["warning"],
          device: ref,
          reminder,
        };
  }

  #tz(): string {
    return this.ctx.settings.get().defaultTimezone;
  }

  #load(): Map<string, Condition> {
    try {
      const raw = this.ctx.repo.getSetting(STATE_KEY);
      return new Map(raw ? (Object.entries(JSON.parse(raw)) as [string, Condition][]) : []);
    } catch {
      return new Map();
    }
  }

  #save(): void {
    this.ctx.repo.setSetting(STATE_KEY, JSON.stringify(Object.fromEntries(this.#conditions)));
  }
}

function channelsEnabled(s: NotificationSettings, ctx: AppContext): boolean {
  return (
    (s.ntfy.enabled && Boolean(s.ntfy.topic)) ||
    (s.webhook.enabled && ctx.notifications.hasSecret("webhookUrl"))
  );
}

/** Several notices become one: ntfy shows them as a single push. */
export function combine(notices: Notice[]): Notice {
  if (notices.length === 1) return notices[0] as Notice;
  const devices = new Set(notices.map((n) => n.device?.name).filter(Boolean));
  return {
    event: notices[0]?.event ?? "down",
    title: `${notices.length} kiosk updates${devices.size ? ` (${devices.size} device${devices.size === 1 ? "" : "s"})` : ""}`,
    message: notices.map((n) => `• ${n.title}: ${n.message}`).join("\n"),
    priority: Math.max(...notices.map((n) => n.priority)),
    tags: [...new Set(notices.flatMap((n) => n.tags))].slice(0, 5),
  };
}

export function inQuietHours(s: NotificationSettings, tz: string, now: number): boolean {
  if (!s.quietHours.enabled) return false;
  const t = DateTime.fromMillis(now, { zone: tz });
  const mins = t.hour * 60 + t.minute;
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const start = toMin(s.quietHours.start);
  const end = toMin(s.quietHours.end);
  return start < end ? mins >= start && mins < end : mins >= start || mins < end;
}

/** Error text as one sentence ending in a single full stop. */
function sentence(s: string | null | undefined): string | undefined {
  if (!s) return undefined;
  return `${s.trim().replace(/\.+$/, "")}.`;
}

function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}
