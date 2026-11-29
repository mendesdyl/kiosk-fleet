import { afterEach, describe, expect, it } from "vitest";
import type { MockKiosker } from "../../mock/kiosker.js";
import { CommandError, runCommand } from "../../src/core/commands.js";
import { Poller } from "../../src/core/poller.js";
import { addMockDevice, makeCtx, startMock } from "../helpers.js";

const mocks: MockKiosker[] = [];
afterEach(async () => {
  await Promise.all(mocks.splice(0).map((m) => m.stop()));
});
async function mock(opts: Parameters<typeof startMock>[0] = {}) {
  const m = await startMock(opts);
  mocks.push(m);
  return m;
}

describe("command fan-out", () => {
  it("runs in parallel, reports per device, and a partial failure never fails the batch", async () => {
    const ctx = makeCtx({ env: { POLL_TIMEOUT_MS: "600" } });
    const g = ctx.repo.createGroup("House A");
    const ok1 = await mock({ name: "ok1" });
    const ok2 = await mock({ name: "ok2", slowMs: 400 });
    const offline = await mock({ name: "offline" });
    await offline.setOffline(true);
    const background = await mock({ name: "background", foreground: false });
    const blocked = await mock({ name: "blocked", allowedIps: ["100.64.0.10"] });
    const disabled = await mock({ name: "disabled" });
    for (const m of [ok1, ok2, offline, background, blocked])
      addMockDevice(ctx, m, { groupId: g.id });
    addMockDevice(ctx, disabled, { groupId: g.id, enabled: false });

    const started = Date.now();
    const r = await runCommand(ctx, {
      target: { type: "group", id: g.id },
      action: { type: "refresh" },
      actor: "test",
      source: "manual",
    });
    const elapsed = Date.now() - started;

    const by = Object.fromEntries(r.results.map((x) => [x.deviceName, x]));
    expect(by.ok1?.status).toBe("ok");
    expect(by.ok2?.status).toBe("ok");
    expect(by.offline).toMatchObject({ status: "error", code: "unreachable" });
    expect(by.background).toMatchObject({ status: "error", code: "timeout" });
    expect(by.blocked).toMatchObject({ status: "error", code: "forbidden" });
    expect(by.disabled).toMatchObject({ status: "skipped", code: "disabled" });
    expect(r).toMatchObject({ ok: 2, failed: 3, skipped: 1 });
    expect(disabled.count("POST /navigate/refresh")).toBe(0);
    // Parallel: total ≈ slowest (600 ms timeout), not the sum.
    expect(elapsed).toBeLessThan(1500);
    // Every device gets an activity entry.
    expect(ctx.repo.listActivity().filter((a) => a.action === "refresh")).toHaveLength(6);
  });

  it("targets all devices", async () => {
    const ctx = makeCtx();
    const a = await mock();
    const b = await mock();
    addMockDevice(ctx, a);
    addMockDevice(ctx, b);
    const r = await runCommand(ctx, {
      target: { type: "all", id: null },
      action: { type: "home" },
      actor: "t",
      source: "manual",
    });
    expect(r.ok).toBe(2);
    expect(a.count("POST /navigate/home") + b.count("POST /navigate/home")).toBe(2);
  });

  it("rejects unsupported actions on a single device with a clear error", async () => {
    const ctx = makeCtx();
    const d = addMockDevice(ctx, await mock());
    const err = await runCommand(ctx, {
      target: { type: "device", id: d.id },
      action: { type: "screenPower", on: false },
      actor: "t",
      source: "manual",
    }).catch((e) => e);
    expect(err).toBeInstanceOf(CommandError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/does not support/);
  });

  it("returns 404 for disabled features and bulk targets when bulk actions are off", async () => {
    const ctx = makeCtx({
      env: {
        FEATURE_LOAD_URL: "false",
        FEATURE_BULK_ACTIONS: "false",
        FEATURE_CLEAR_DATA: "false",
      },
    });
    const d = addMockDevice(ctx, await mock());
    const run = (
      target: { type: "device" | "all"; id: number | null },
      action: Parameters<typeof runCommand>[1]["action"],
    ) => runCommand(ctx, { target, action, actor: "t", source: "manual" }).catch((e) => e);
    expect(
      (await run({ type: "device", id: d.id }, { type: "loadUrl", url: "https://example.com/" }))
        .status,
    ).toBe(404);
    expect((await run({ type: "device", id: d.id }, { type: "clearCache" })).status).toBe(404);
    expect((await run({ type: "all", id: null }, { type: "refresh" })).status).toBe(404);
    expect((await run({ type: "device", id: d.id }, { type: "refresh" })).ok).toBe(1);
  });

  it("blocks every command in read-only mode", async () => {
    const ctx = makeCtx({ env: { READ_ONLY: "true" } });
    const d = addMockDevice(ctx, await mock());
    const err = await runCommand(ctx, {
      target: { type: "device", id: d.id },
      action: { type: "refresh" },
      actor: "t",
      source: "manual",
    }).catch((e) => e);
    expect(err.status).toBe(403);
  });
});

describe("poller", () => {
  it("one slow or offline device never blocks the others", async () => {
    const ctx = makeCtx({ env: { POLL_TIMEOUT_MS: "1500", POLL_CONCURRENCY: "2" } });
    const slow = await mock({ name: "slow", foreground: false }); // hangs until timeout
    const fast1 = await mock({ name: "fast1" });
    const fast2 = await mock({ name: "fast2" });
    const fast3 = await mock({ name: "fast3" });
    addMockDevice(ctx, slow);
    const fast = [fast1, fast2, fast3].map((m) => addMockDevice(ctx, m));
    const poller = new Poller(ctx);
    const started = Date.now();
    const all = poller.pollAll();
    // The fast devices finish long before the slow one times out.
    await new Promise((r) => setTimeout(r, 700));
    for (const d of fast) expect(ctx.repo.getState(d.id)?.reachable).toBe(true);
    await all;
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
  });

  it("skips disabled devices and pushes an event per device", async () => {
    const ctx = makeCtx();
    const on = addMockDevice(ctx, await mock());
    const off = addMockDevice(ctx, await mock(), { enabled: false });
    const seen: number[] = [];
    ctx.events.on("device", ({ deviceId }) => seen.push(deviceId));
    await new Poller(ctx).pollAll();
    expect(seen).toEqual([on.id]);
    expect(ctx.repo.getState(off.id)).toBeUndefined();
  });
});
