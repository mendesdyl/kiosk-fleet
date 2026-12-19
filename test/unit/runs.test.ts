import { afterEach, describe, expect, it } from "vitest";
import type { MockKiosker } from "../../mock/kiosker.js";
import { CATCH_UP_MS, planTriggers, processRuns } from "../../src/core/reconcile.js";
import { addMockDevice, Clock, makeCtx, startMock, triggerSchedule } from "../helpers.js";

const mocks: MockKiosker[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  await Promise.all(mocks.splice(0).map((m) => m.stop()));
  for (const c of closers.splice(0)) c();
});

async function setup(at: string, env: Record<string, string> = {}) {
  const clock = new Clock(Date.parse(at));
  const ctx = makeCtx({ clock, env });
  closers.push(ctx.close);
  const mock = await startMock();
  mocks.push(mock);
  const device = addMockDevice(ctx, mock);
  return { clock, ctx, mock, device };
}

const refreshes = (m: MockKiosker) => m.count("POST /navigate/refresh");

describe("one-shot schedules with retry", () => {
  it("fires at the scheduled time", async () => {
    // Created 06:50 Paris (04:50Z); fires 06:55.
    const { clock, ctx, mock } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    expect(planTriggers(ctx)).toBe(0);
    clock.set("2026-06-15T04:55:10Z");
    expect(planTriggers(ctx)).toBe(1);
    await processRuns(ctx);
    expect(refreshes(mock)).toBe(1);
    // Planned only once.
    clock.advance(30_000);
    expect(planTriggers(ctx)).toBe(0);
    await processRuns(ctx);
    expect(refreshes(mock)).toBe(1);
    expect(ctx.repo.listActivity({ actor: "schedule" })[0]).toMatchObject({
      action: "refresh",
      result: "ok",
    });
  });

  it("retries with backoff while the device is unreachable, then gives up and logs it", async () => {
    const { clock, ctx, mock } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    await mock.setOffline(true);
    const failures: unknown[] = [];
    ctx.events.on("runFailed", (e) => failures.push(e));
    clock.set("2026-06-15T04:55:00Z");
    planTriggers(ctx);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await processRuns(ctx);
      const run = ctx.repo.listRuns()[0];
      if (run?.status !== "pending") break;
      delays.push(run.nextAttemptAt - ctx.now());
      clock.set(new Date(run.nextAttemptAt).toISOString());
    }
    expect(delays).toEqual([60_000, 120_000, 240_000, 480_000]); // 15 min total
    const run = ctx.repo.listRuns()[0];
    expect(run?.status).toBe("failed");
    expect(run?.attempts).toBe(5);
    const log = ctx.repo.listActivity({ result: "error" })[0];
    expect(log?.detail).toMatch(/gave up after 5 attempt/);
    // Only the final failure is reported (for notifications), not each retry.
    expect(failures).toHaveLength(1);
  });

  it("runs pending retries immediately when the device comes back online", async () => {
    const { clock, ctx, mock, device } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    await mock.setOffline(true);
    clock.set("2026-06-15T04:55:00Z");
    planTriggers(ctx);
    await processRuns(ctx);
    expect(ctx.repo.listRuns()[0]?.status).toBe("pending");
    await mock.setOffline(false);
    await processRuns(ctx, device.id); // what the scheduler does on the "online" event
    expect(ctx.repo.listRuns()[0]?.status).toBe("done");
    expect(refreshes(mock)).toBe(1);
  });

  it("fails immediately on non-retryable errors (bad token)", async () => {
    const { clock, ctx, mock } = await setup("2026-06-15T04:50:00Z");
    const d2 = addMockDevice(ctx, mock, { name: "Wrong token", token: "nope" });
    ctx.repo.createSchedule(triggerSchedule({ targetType: "device", targetId: d2.id }), ctx.now());
    clock.set("2026-06-15T04:55:00Z");
    planTriggers(ctx);
    await processRuns(ctx);
    expect(ctx.repo.listRuns()[0]).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("survives a restart: pending runs are in the database", async () => {
    const { clock, ctx, mock } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    await mock.setOffline(true);
    clock.set("2026-06-15T04:55:00Z");
    planTriggers(ctx);
    await processRuns(ctx);
    await mock.setOffline(false);
    clock.advance(61_000);
    // A "new process" would read the same rows; processRuns has no in-memory state to lose.
    await processRuns(ctx);
    expect(ctx.repo.listRuns()[0]?.status).toBe("done");
  });

  it("logs occurrences missed while the server was down instead of firing them late", async () => {
    const { clock, ctx, mock } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    clock.set("2026-06-15T04:55:00Z");
    clock.advance(CATCH_UP_MS + 60_000);
    expect(planTriggers(ctx)).toBe(0);
    await processRuns(ctx);
    expect(refreshes(mock)).toBe(0);
    expect(ctx.repo.listActivity({ result: "skipped" })[0]?.detail).toMatch(/missed/);
  });

  it("skips disabled devices", async () => {
    const { clock, ctx, mock, device } = await setup("2026-06-15T04:50:00Z");
    ctx.repo.setDeviceEnabled(device.id, false);
    ctx.repo.createSchedule(triggerSchedule(), ctx.now());
    clock.set("2026-06-15T04:55:30Z");
    expect(planTriggers(ctx)).toBe(0);
    expect(refreshes(mock)).toBe(0);
  });
});
