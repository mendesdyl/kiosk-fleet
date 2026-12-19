import { afterEach, describe, expect, it } from "vitest";
import type { Notice } from "../../src/core/notifications/channels.js";
import { combine, inQuietHours, Notifier } from "../../src/core/notifications/notifier.js";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  parseNotificationForm,
} from "../../src/core/notifications/settings.js";
import { Clock, makeCtx } from "../helpers.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

const ctxs: { close: () => void }[] = [];
afterEach(() => {
  for (const c of ctxs.splice(0)) c.close();
});

function setup(
  over: (s: NotificationSettings) => void = () => {},
  opts: { env?: Record<string, string>; dbPath?: string; clock?: Clock } = {},
) {
  const clock = opts.clock ?? new Clock(Date.parse("2026-06-15T12:00:00Z"));
  const ctx = makeCtx({ clock, env: opts.env, dbPath: opts.dbPath });
  ctxs.push(ctx);
  const s = structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
  s.ntfy = { ...s.ntfy, enabled: true, topic: "test-topic" };
  over(s);
  ctx.notifications.set(s);
  const sent: Notice[] = [];
  let fail = false;
  const notifier = new Notifier(ctx, async (n) => {
    if (fail) return [{ channel: "ntfy", ok: false, error: "boom" }];
    sent.push(n);
    return [{ channel: "ntfy", ok: true }];
  });
  const device = ctx.repo.createDevice({
    name: "Living room",
    groupId: null,
    provider: "kiosker",
    host: "127.0.0.1",
    port: 1,
    ssl: false,
    verifyTls: false,
    token: "t",
    settings: {},
    previewUrl: null,
    notes: "",
    enabled: true,
  });
  const up = (snap: { battery?: number; charging?: boolean } = {}) =>
    ctx.repo.recordPollSuccess(device.id, { battery: 80, charging: true, ...snap }, clock.t);
  const down = (code = "unreachable", message = "Cannot connect") =>
    ctx.repo.recordPollFailure(device.id, code, message, clock.t);
  return {
    ctx,
    clock,
    notifier,
    device,
    sent,
    up,
    down,
    setFail: (f: boolean) => {
      fail = f;
    },
  };
}

describe("notifier", () => {
  it("sends down after the delay, reminders on cadence, then back online", async () => {
    const t = setup((s) => {
      s.downAfterMinutes = 10;
      s.reminderHours = 24;
    });
    t.up();
    await t.notifier.tick();
    t.down();
    await t.notifier.tick();
    t.clock.advance(9 * MIN);
    t.down();
    await t.notifier.tick();
    expect(t.sent).toHaveLength(0);

    t.clock.advance(1 * MIN);
    t.down();
    await t.notifier.tick();
    await t.notifier.tick();
    expect(t.sent.map((n) => n.title)).toEqual(["Living room is down"]);

    t.clock.advance(23 * HOUR);
    await t.notifier.tick();
    expect(t.sent).toHaveLength(1);
    t.clock.advance(1 * HOUR);
    await t.notifier.tick();
    expect(t.sent.map((n) => n.title)).toEqual(["Living room is down", "Living room still down"]);
    expect(t.sent[1]?.reminder).toBe(true);

    t.up();
    await t.notifier.tick();
    expect(t.sent.at(-1)?.title).toBe("Living room is back online");
    expect(t.sent.at(-1)?.message).toMatch(/Down for 24 h 10 min/);
  });

  it("does not remind when the interval is 0", async () => {
    const t = setup((s) => {
      s.reminderHours = 0;
    });
    t.down();
    t.clock.advance(10 * MIN);
    t.down();
    await t.notifier.tick();
    t.clock.advance(100 * HOUR);
    await t.notifier.tick();
    expect(t.sent).toHaveLength(1);
  });

  it("reports 401/403 right away as an auth problem, honouring its own toggle", async () => {
    const t = setup();
    t.down("unauthorized", "Unauthorized: check the API token.");
    await t.notifier.tick();
    expect(t.sent[0]?.event).toBe("authError");
    expect(t.sent[0]?.message).toBe("Unauthorized: check the API token.");

    const off = setup((s) => {
      s.events.authError = false;
    });
    off.down("forbidden");
    await off.notifier.tick();
    expect(off.sent).toHaveLength(0);
  });

  it("sends low battery once per episode, with hysteresis", async () => {
    const t = setup((s) => {
      s.lowBatteryPercent = 20;
    });
    t.up({ battery: 19, charging: false });
    await t.notifier.tick();
    t.up({ battery: 18, charging: false });
    await t.notifier.tick();
    t.up({ battery: 22, charging: false }); // within threshold + 5: same episode
    await t.notifier.tick();
    expect(t.sent.filter((n) => n.event === "lowBattery")).toHaveLength(1);
    t.up({ battery: 30, charging: true });
    await t.notifier.tick();
    t.up({ battery: 15, charging: false });
    await t.notifier.tick();
    expect(t.sent.filter((n) => n.event === "lowBattery")).toHaveLength(2);
  });

  it("forwards schedule failures when enabled", async () => {
    const t = setup();
    t.up();
    t.notifier.onRunFailed({
      deviceId: t.device.id,
      deviceName: "Living room",
      scheduleName: "Morning refresh",
      error: "Timed out",
    });
    await t.notifier.tick();
    expect(t.sent[0]?.title).toBe("Schedule failed on Living room");

    const off = setup((s) => {
      s.events.scheduleFailed = false;
    });
    off.notifier.onRunFailed({ deviceId: 1, deviceName: "x", scheduleName: "y", error: "z" });
    await off.notifier.tick();
    expect(off.sent).toHaveLength(0);
  });

  it("holds messages during quiet hours and sends them together afterwards", async () => {
    // TZ is Europe/Paris in tests: 12:00Z = 14:00 local.
    const t = setup((s) => {
      s.quietHours = { enabled: true, start: "13:00", end: "15:00" };
      s.downAfterMinutes = 1;
    });
    t.down();
    t.clock.advance(MIN);
    t.down();
    t.notifier.onRunFailed({ deviceId: 1, deviceName: "Kitchen", scheduleName: "s", error: "e" });
    await t.notifier.tick();
    expect(t.sent).toHaveLength(0);
    t.clock.advance(HOUR);
    await t.notifier.tick();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.title).toMatch(/^2 kiosk updates/);
    expect(t.sent[0]?.message).toContain("Living room is down");
    expect(t.sent[0]?.message).toContain("Schedule failed on Kitchen");
  });

  it("sends nothing while no channel is enabled, then reports what is already down", async () => {
    const t = setup((s) => {
      s.ntfy.enabled = false;
      s.downAfterMinutes = 1;
    });
    t.down();
    t.clock.advance(MIN);
    t.down();
    await t.notifier.tick();
    expect(t.sent).toHaveLength(0);
    const s = t.ctx.notifications.get();
    s.ntfy.enabled = true;
    t.ctx.notifications.set(s);
    await t.notifier.tick();
    expect(t.sent.map((n) => n.title)).toEqual(["Living room is down"]);
  });

  it("backs off after a failed send and retries later", async () => {
    const t = setup((s) => {
      s.downAfterMinutes = 1;
    });
    t.down();
    t.clock.advance(MIN);
    t.down();
    t.setFail(true);
    await t.notifier.tick();
    t.setFail(false);
    t.clock.advance(MIN);
    await t.notifier.tick();
    expect(t.sent).toHaveLength(0);
    t.clock.advance(5 * MIN);
    await t.notifier.tick();
    expect(t.sent).toHaveLength(1);
  });

  it("remembers what it sent across restarts", async () => {
    const { tempDbPath } = await import("../helpers.js");
    const dbPath = tempDbPath();
    const clock = new Clock(Date.parse("2026-06-15T12:00:00Z"));
    const a = setup(
      (s) => {
        s.downAfterMinutes = 1;
      },
      { dbPath, clock },
    );
    a.down();
    clock.advance(MIN);
    a.down();
    await a.notifier.tick();
    expect(a.sent).toHaveLength(1);
    const again = new Notifier(a.ctx, async (n) => {
      a.sent.push(n);
      return [{ channel: "ntfy", ok: true }];
    });
    await again.tick();
    expect(a.sent).toHaveLength(1);
  });

  it("does nothing when FEATURE_NOTIFICATIONS is off", async () => {
    const t = setup(() => {}, { env: { FEATURE_NOTIFICATIONS: "false" } });
    t.down("unauthorized");
    await t.notifier.tick();
    expect(t.sent).toHaveLength(0);
  });
});

describe("notification settings", () => {
  it("keeps secrets encrypted and write-only", () => {
    const t = setup();
    t.ctx.notifications.setSecret("ntfyPassword", "hunter2-long-password");
    expect(t.ctx.notifications.getSecret("ntfyPassword")).toBe("hunter2-long-password");
    const raw = t.ctx.repo.getSetting("notifications.secret.ntfyPassword") ?? "";
    expect(raw).toMatch(/^v1:/);
    expect(raw).not.toContain("hunter2");
    t.ctx.notifications.setSecret("ntfyPassword", "");
    expect(t.ctx.notifications.hasSecret("ntfyPassword")).toBe(false);
  });

  it("imports v0.1.x ALERT_* settings once", () => {
    const t = setup(() => {}, {
      env: { FEATURE_ALERTS: "true", ALERT_WEBHOOK_URL: "https://hooks.example.com/x" },
    });
    // setup() already saved settings, so the import must not overwrite them.
    expect(t.ctx.notifications.importLegacy(t.ctx.config)).toBe(false);
    t.ctx.repo.setSetting("notifications", "");
    const fresh = makeCtx({
      env: { FEATURE_ALERTS: "true", ALERT_WEBHOOK_URL: "https://hooks.example.com/x" },
    });
    ctxs.push(fresh);
    expect(fresh.notifications.importLegacy(fresh.config)).toBe(true);
    expect(fresh.notifications.get().webhook.enabled).toBe(true);
    expect(fresh.notifications.getSecret("webhookUrl")).toBe("https://hooks.example.com/x");
    expect(fresh.notifications.importLegacy(fresh.config)).toBe(false);
  });

  it("validates the form", () => {
    const base = {
      ntfyEnabled: "true",
      ntfyServerUrl: "https://ntfy.example.com/",
      ntfyTopic: "kiosks",
      ntfyAuth: "basic",
      ntfyUsername: "alerts",
      downAfterMinutes: "10",
      reminderHours: "24",
      lowBatteryPercent: "20",
      quietStart: "22:00",
      quietEnd: "07:00",
    };
    const ok = parseNotificationForm(base, DEFAULT_NOTIFICATION_SETTINGS);
    expect(ok.errors).toEqual([]);
    expect(ok.values.ntfy.serverUrl).toBe("https://ntfy.example.com");
    const bad = parseNotificationForm(
      {
        ...base,
        ntfyTopic: "has spaces",
        ntfyUsername: "",
        reminderHours: "-1",
        quietEnabled: "true",
        quietEnd: "22:00",
      },
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    expect(bad.errors.join()).toMatch(/topic/);
    expect(bad.errors.join()).toMatch(/username/);
    expect(bad.errors.join()).toMatch(/Reminder/);
    expect(bad.errors.join()).toMatch(/Quiet hours/);
  });
});

describe("helpers", () => {
  it("quiet hours wrap around midnight", () => {
    const s = structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
    s.quietHours = { enabled: true, start: "22:00", end: "07:00" };
    const at = (iso: string) => inQuietHours(s, "UTC", Date.parse(iso));
    expect(at("2026-06-15T23:00:00Z")).toBe(true);
    expect(at("2026-06-15T06:59:00Z")).toBe(true);
    expect(at("2026-06-15T07:00:00Z")).toBe(false);
    expect(at("2026-06-15T12:00:00Z")).toBe(false);
  });

  it("combines several notices into one", () => {
    const n = (title: string, priority: number): Notice => ({
      event: "down",
      title,
      message: "m",
      priority,
      tags: ["warning"],
      device: { id: 1, name: title },
    });
    const c = combine([n("A", 3), n("B", 4)]);
    expect(c.title).toBe("2 kiosk updates (2 devices)");
    expect(c.priority).toBe(4);
    expect(c.message.split("\n")).toHaveLength(2);
  });
});
