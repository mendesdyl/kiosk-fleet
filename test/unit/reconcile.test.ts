import { afterEach, describe, expect, it } from "vitest";
import type { MockKiosker } from "../../mock/kiosker.js";
import { clearManualOverride, runCommand } from "../../src/core/commands.js";
import { Poller } from "../../src/core/poller.js";
import { reconcileAll, reconcileDevice } from "../../src/core/reconcile.js";
import { Scheduler } from "../../src/core/scheduler.js";
import type { DeviceRow } from "../../src/db/repo.js";
import {
  addMockDevice,
  Clock,
  makeCtx,
  startMock,
  tempDbPath,
  windowSchedule,
} from "../helpers.js";

const mocks: MockKiosker[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  await Promise.all(mocks.splice(0).map((m) => m.stop()));
  for (const c of closers.splice(0)) c();
});

async function setup(at: string, opts: { dbPath?: string; env?: Record<string, string> } = {}) {
  const clock = new Clock(Date.parse(at));
  const ctx = makeCtx({ clock, ...opts });
  closers.push(ctx.close);
  const mock = await startMock();
  mock.now = clock.now;
  mocks.push(mock);
  const device = addMockDevice(ctx, mock);
  const poller = new Poller(ctx);
  const poll = () => poller.pollDevice(ctx.repo.getDevice(device.id) as DeviceRow);
  return { clock, ctx, mock, device, poller, poll };
}

const blackoutPosts = (m: MockKiosker) =>
  m.requests.filter((r) => r.method === "POST" && r.path === "/blackout");

describe("blackout reconcile loop", () => {
  it("does nothing for devices no window applies to", async () => {
    const { ctx, device, poll } = await setup("2026-06-15T21:00:00Z");
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("unmanaged");
  });

  it("blacks out inside the window with an expiry a few minutes past the end", async () => {
    // 23:00 Paris (UTC+2); window ends 07:00 Paris = 05:00Z; grace 5 min.
    const { ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("sent_sleep");
    const post = blackoutPosts(mock)[0];
    expect(post?.body).toMatchObject({ visible: true, expire: 8 * 3600 + 5 * 60 });
    expect(mock.state.blackout.visible).toBe(true);
    expect(ctx.repo.getControl(device.id)?.leaseUntil).toBe(Date.parse("2026-06-16T05:05:00Z"));

    // Next pass: already in sync, no new command.
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("in_sync");
    expect(blackoutPosts(mock)).toHaveLength(1);
  });

  it("wakes the display outside the window and releases the lease", async () => {
    const { clock, ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    await reconcileDevice(ctx, device);
    clock.set("2026-06-16T05:01:00Z"); // 07:01 Paris
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("sent_wake");
    expect(mock.state.blackout.visible).toBe(false);
    expect(ctx.repo.getControl(device.id)?.leaseUntil).toBeNull();
  });

  it("clears a blackout outside the window even if someone set it on the device", async () => {
    const { ctx, mock, device, poll } = await setup("2026-06-15T12:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    mock.state.blackout = { visible: true };
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("sent_wake");
  });

  it("a dead dashboard never leaves the display dark: the device clears it at window end + grace", async () => {
    const { clock, ctx, device, poll } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    await reconcileDevice(ctx, device);
    // Dashboard dies. Device's own clock moves past 07:05 Paris.
    clock.set("2026-06-16T05:06:00Z");
    await poll();
    expect(ctx.repo.getState(device.id)?.blackoutVisible).toBe(false);
  });

  it("renews long blackouts before their lease runs out", async () => {
    // Weekend-long window, lease capped at 12h by default.
    const { clock, ctx, mock, device, poll } = await setup("2026-06-19T20:00:00Z"); // Fri 22:00 Paris
    ctx.repo.createSchedule(
      windowSchedule({ days: [5], startTime: "22:00", endTime: "21:59" }),
      ctx.now(),
    );
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("sent_sleep");
    expect(blackoutPosts(mock)[0]?.body).toMatchObject({ expire: 12 * 3600 });
    clock.advance(11.6 * 3600_000); // 24 min before the lease expires
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("renewed");
    expect(blackoutPosts(mock)).toHaveLength(2);
    expect(mock.state.blackout.visible).toBe(true);
  });

  it("re-sends a shorter expiry when the window is shortened", async () => {
    const { ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    const s = ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    await reconcileDevice(ctx, device);
    ctx.repo.updateSchedule(s.id, windowSchedule({ endTime: "00:00" }), ctx.now());
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("renewed");
    expect(blackoutPosts(mock)[1]?.body).toMatchObject({ expire: 3600 + 5 * 60 });
  });

  it("manual override pauses reconcile until the next boundary, and can be resumed", async () => {
    const { clock, ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    await reconcileDevice(ctx, device);

    // Someone wakes the display at 23:00 to look at photos.
    const r = await runCommand(ctx, {
      target: { type: "device", id: device.id },
      action: { type: "blackout", on: false },
      actor: "alice",
      source: "manual",
    });
    expect(r.ok).toBe(1);
    const ctl = ctx.repo.getControl(device.id);
    expect(ctl?.overrideUntil).toBe(Date.parse("2026-06-16T05:00:00Z")); // 07:00 Paris
    expect(ctl?.overrideBy).toBe("alice");
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("override");
    expect(mock.state.blackout.visible).toBe(false);

    // Resume: schedule takes over again immediately.
    clearManualOverride(ctx, device.id);
    expect(await reconcileDevice(ctx, device)).toBe("sent_sleep");
    expect(mock.state.blackout.visible).toBe(true);

    // Override again, then pass the boundary: override expires and reconcile resumes.
    await runCommand(ctx, {
      target: { type: "device", id: device.id },
      action: { type: "blackout", on: false },
      actor: "alice",
      source: "manual",
    });
    clock.set("2026-06-16T20:00:30Z"); // next evening 22:00 Paris
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("sent_sleep");
    expect(ctx.repo.getControl(device.id)?.overrideUntil).toBeNull();
  });

  it("scheduled actions never create overrides", async () => {
    const { ctx, device } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await runCommand(ctx, {
      target: { type: "device", id: device.id },
      action: { type: "blackout", on: false },
      actor: "schedule",
      source: "schedule",
    });
    expect(ctx.repo.getControl(device.id)?.overrideUntil ?? null).toBeNull();
  });

  it("waits for an offline device and catches up as soon as it is back online", async () => {
    const { ctx, mock, device, poller } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await mock.setOffline(true);
    await poller.pollDevice(device);
    expect(await reconcileDevice(ctx, device)).toBe("unreachable");
    expect(blackoutPosts(mock)).toHaveLength(0);

    const scheduler = new Scheduler(ctx);
    scheduler.start();
    try {
      await mock.setOffline(false);
      const recovered = new Promise<void>((resolve) => {
        const off = ctx.events.on("online", () => {
          off();
          setTimeout(resolve, 200);
        });
      });
      await poller.pollDevice(device);
      await recovered;
      expect(mock.state.blackout.visible).toBe(true);
    } finally {
      scheduler.stop();
    }
  });

  it("treats 'app in background' the same as offline", async () => {
    const { ctx, mock, device, poller } = await setup("2026-06-15T21:00:00Z");
    ctx.repo.createSchedule(windowSchedule(), ctx.now());
    mock.setForeground(false);
    await poller.pollDevice(device);
    const s = ctx.repo.getState(device.id);
    expect(s?.reachable).toBe(false);
    expect(s?.lastErrorCode).toBe("timeout");
    expect(s?.lastError).toMatch(/not in foreground/);
  });

  it("self-heals after a server restart mid-window", async () => {
    const dbPath = tempDbPath();
    const first = await setup("2026-06-15T21:00:00Z", { dbPath });
    first.ctx.repo.createSchedule(windowSchedule(), first.ctx.now());
    await first.poll();
    await reconcileDevice(first.ctx, first.device);
    first.ctx.close();

    // While the server was down, the iPad rebooted and lost the blackout.
    first.mock.state.blackout = { visible: false };

    const clock = new Clock(Date.parse("2026-06-15T23:30:00Z"));
    const ctx = makeCtx({ clock, dbPath });
    closers.push(ctx.close);
    const poller = new Poller(ctx);
    await poller.pollDevice(first.device);
    const outcomes = await reconcileAll(ctx);
    expect(outcomes.get(first.device.id)).toBe("sent_sleep");
    expect(first.mock.state.blackout.visible).toBe(true);
  });

  it("releases displays when their window schedule is deleted", async () => {
    const { ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    const s = ctx.repo.createSchedule(windowSchedule(), ctx.now());
    await poll();
    await reconcileDevice(ctx, device);
    ctx.repo.deleteSchedule(s.id);
    expect(await reconcileDevice(ctx, device)).toBe("released");
    expect(mock.state.blackout.visible).toBe(false);
  });

  it("only applies windows to their targets (group / device)", async () => {
    const { ctx, mock, device, poll } = await setup("2026-06-15T21:00:00Z");
    const g = ctx.repo.createGroup("House A");
    ctx.repo.createSchedule(windowSchedule({ targetType: "group", targetId: g.id }), ctx.now());
    await poll();
    expect(await reconcileDevice(ctx, device)).toBe("unmanaged");
    ctx.repo.updateDevice(device.id, { ...device, groupId: g.id });
    expect(await reconcileDevice(ctx, ctx.repo.getDevice(device.id) as DeviceRow)).toBe(
      "sent_sleep",
    );
    expect(mock.state.blackout.visible).toBe(true);
  });

  it("does nothing when schedules are disabled or in read-only mode", async () => {
    const envs: Record<string, string>[] = [{ FEATURE_SCHEDULES: "false" }, { READ_ONLY: "true" }];
    for (const env of envs) {
      const { ctx, mock, poll } = await setup("2026-06-15T21:00:00Z", { env });
      ctx.repo.createSchedule(windowSchedule(), ctx.now());
      await poll();
      await reconcileAll(ctx);
      expect(blackoutPosts(mock)).toHaveLength(0);
    }
  });
});
