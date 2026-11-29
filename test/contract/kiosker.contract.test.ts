import { describe, expect, it } from "vitest";
import { MockKiosker } from "../../mock/kiosker.js";
import { kioskerProvider } from "../../src/providers/kiosker/index.js";
import type { KioskProvider } from "../../src/providers/types.js";
import { providerContract } from "./provider-contract.js";

const provider = kioskerProvider as unknown as KioskProvider;

providerContract(provider, async () => {
  const mock = new MockKiosker({ name: "contract", token: "good-token" });
  await mock.start();
  const base = { host: "127.0.0.1", port: mock.port, ssl: false, verifyTls: false, settings: {} };
  return {
    conn: { ...base, token: "good-token" },
    badTokenConn: { ...base, token: "bad-token" },
    goOffline: () => mock.setOffline(true),
    goOnline: () => mock.setOffline(false),
    close: () => mock.stop(),
  };
});

describe("kiosker specifics", () => {
  const opts = { timeoutMs: 1000 };
  const setup = async (extra: Partial<ConstructorParameters<typeof MockKiosker>[0]> = {}) => {
    const mock = new MockKiosker({ name: "k", token: "t", ...extra });
    await mock.start();
    return {
      mock,
      conn: {
        host: "127.0.0.1",
        port: mock.port,
        ssl: false,
        verifyTls: false,
        token: "t",
        settings: {},
      },
    };
  };

  it("maps 403 (IP filter) to an actionable message", async () => {
    const { mock, conn } = await setup({ allowedIps: ["100.64.0.10"] });
    const r = await provider.poll(conn, opts);
    expect(r.reachable).toBe(false);
    if (!r.reachable) {
      expect(r.error.code).toBe("forbidden");
      expect(r.error.message).toMatch(/IP filter/);
    }
    await mock.stop();
  });

  it("maps a backgrounded app to 'unreachable or not in foreground'", async () => {
    const { mock, conn } = await setup({ foreground: false });
    const r = await provider.poll(conn, { timeoutMs: 300 });
    expect(r.reachable).toBe(false);
    if (!r.reachable) expect(r.error.message).toMatch(/not in foreground/);
    await mock.stop();
  });

  it("sends the documented bodies", async () => {
    const { mock, conn } = await setup();
    await provider.execute(conn, { type: "loadUrl", url: "https://example.com/a" }, opts);
    await provider.execute(
      conn,
      { type: "blackout", on: true, text: "Night", background: "#000000", expireSeconds: 600 },
      opts,
    );
    await provider.execute(conn, { type: "screensaver", mode: "disable" }, opts);
    const bodies = mock.requests.filter((r) => r.method === "POST").map((r) => [r.path, r.body]);
    expect(bodies).toEqual([
      ["/navigate/url", { url: "https://example.com/a" }],
      ["/blackout", { visible: true, text: "Night", background: "#000000", expire: 600 }],
      ["/screensaver/state", { disabled: true }],
    ]);
    await mock.stop();
  });

  it("never relies on the response 'function' field (spec quirk)", async () => {
    const { mock, conn } = await setup();
    // The mock answers screensaver calls with function "clear/cookies", like the spec's examples.
    await expect(
      provider.execute(conn, { type: "screensaver", mode: "dismiss" }, opts),
    ).resolves.toBeUndefined();
    const r = await provider.poll(conn, opts);
    expect(r.reachable && r.snapshot.screensaver).toEqual({ disabled: false, visible: false });
    await mock.stop();
  });

  it("reads status fields", async () => {
    const { mock, conn } = await setup({ battery: 42, charging: false });
    const r = await provider.poll(conn, opts);
    expect(r.reachable && r.snapshot).toMatchObject({
      battery: 42,
      charging: false,
      model: "iPad",
      appName: "Kiosker Pro",
    });
    await mock.stop();
  });

  it("reports a TLS problem clearly when https is used against plain http", async () => {
    const { mock, conn } = await setup();
    const r = await provider.poll({ ...conn, ssl: true, verifyTls: true }, opts);
    expect(r.reachable).toBe(false);
    await mock.stop();
  });
});
