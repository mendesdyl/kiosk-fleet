import { describe, expect, it } from "vitest";
import { Alerts } from "../../src/core/alerts.js";
import type { DeviceStateRow } from "../../src/db/repo.js";
import { Clock, makeCtx } from "../helpers.js";

const device = { id: 1, name: "Living room" } as never;
const state = (p: Partial<DeviceStateRow>): DeviceStateRow =>
  ({ deviceId: 1, reachable: true, battery: 80, charging: true, ...p }) as DeviceStateRow;

describe("alerts", () => {
  it("does nothing unless FEATURE_ALERTS is on", async () => {
    const sent: unknown[] = [];
    const a = new Alerts(makeCtx(), async (b) => void sent.push(b));
    await a.check(device, state({ reachable: false, offlineSince: 0 }));
    expect(sent).toHaveLength(0);
  });

  it("sends offline once after the delay, then a recovery, and low battery once", async () => {
    const clock = new Clock(Date.parse("2026-06-15T12:00:00Z"));
    const ctx = makeCtx({
      clock,
      env: { FEATURE_ALERTS: "true", ALERT_WEBHOOK_URL: "https://hooks.example.com/x" },
    });
    const sent: { event: string }[] = [];
    const a = new Alerts(ctx, async (b) => void sent.push(b as { event: string }));
    const since = clock.t;
    await a.check(device, state({ reachable: false, offlineSince: since }));
    expect(sent).toHaveLength(0);
    clock.advance(10 * 60_000);
    await a.check(device, state({ reachable: false, offlineSince: since }));
    await a.check(device, state({ reachable: false, offlineSince: since }));
    expect(sent.map((s) => s.event)).toEqual(["offline"]);
    await a.check(device, state({ reachable: true }));
    expect(sent.map((s) => s.event)).toEqual(["offline", "online"]);
    await a.check(device, state({ battery: 15, charging: false }));
    await a.check(device, state({ battery: 14, charging: false }));
    expect(sent.filter((s) => s.event === "low_battery")).toHaveLength(1);
    await a.check(device, state({ battery: 50, charging: true }));
    await a.check(device, state({ battery: 15, charging: false }));
    expect(sent.filter((s) => s.event === "low_battery")).toHaveLength(2);
  });
});
