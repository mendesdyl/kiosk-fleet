import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Kiosk } from "../../agent/src/kiosk.js";
import { createAgentServer } from "../../agent/src/server.js";
import { MockKioskAgent } from "../../mock/kiosk-agent.js";
import { sleepStrategy } from "../../src/core/sleep.js";
import { kioskAgentProvider } from "../../src/providers/kiosk-agent/index.js";
import { getProvider } from "../../src/providers/registry.js";
import type { Connection, KioskProvider } from "../../src/providers/types.js";
import { FakeDriver } from "../agent/fake-driver.js";
import { providerContract } from "./provider-contract.js";

const provider = kioskAgentProvider as unknown as KioskProvider;
const TOKEN = "mock-token-1-mock-token-1-mock-token-1";
const opts = { timeoutMs: 1500 };

const connTo = (port: number, token = TOKEN): Connection => ({
  host: "127.0.0.1",
  port,
  ssl: false,
  verifyTls: false,
  token,
  settings: {},
});

async function listen(server: Server, port = 0): Promise<number> {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  server.close();
  await once(server, "close");
}

/** The real agent with a fake browser, so the mock and the agent cannot drift apart. */
function realAgent(driver = new FakeDriver()): Server {
  return createAgentServer({
    kiosk: new Kiosk(driver, "http://kiosk-1.example.ts.net/start"),
    token: TOKEN,
    version: "1.2.3",
    system: async () => ({
      model: "Surface Pro",
      os: "Debian GNU/Linux 13 (trixie)",
      battery: { level: 87, charging: false, state: "Discharging" },
    }),
  });
}

providerContract(provider, async () => {
  const mock = new MockKioskAgent({ token: TOKEN });
  await mock.start();
  return {
    conn: connTo(mock.port),
    badTokenConn: connTo(mock.port, "mock-token-2"),
    goOffline: () => mock.setOffline(true),
    goOnline: () => mock.setOffline(false),
    close: () => mock.stop(),
  };
});

describe("against the real agent", () => {
  providerContract(provider, async () => {
    const server = realAgent();
    const port = await listen(server);
    return {
      conn: connTo(port),
      badTokenConn: connTo(port, "mock-token-2"),
      goOffline: () => close(server),
      goOnline: async () => {
        await listen(server, port);
      },
      close: () => close(server),
    };
  });
});

const STATUS = {
  model: "Surface Pro",
  os: "Debian GNU/Linux 13 (trixie)",
  battery: { level: 87, charging: false, state: "Discharging" },
  agentVersion: "1.2.3",
  blackout: { visible: false },
  browser: "up",
};

describe("kiosk-agent specifics", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await close(server);
    server = undefined;
  });

  /** A server that gives every request the same answer. */
  const answering = async (status: number, body: string | Buffer, type = "application/json") => {
    server = createServer((req, res) => {
      req.resume();
      res.writeHead(status, { "content-type": type });
      res.end(body);
    });
    return connTo(await listen(server));
  };

  const mockAgent = async () => {
    const mock = new MockKioskAgent({ token: TOKEN });
    await mock.start();
    return { mock, conn: connTo(mock.port) };
  };

  it("is registered, and blackout windows use blackout", () => {
    expect(getProvider("kiosk-agent")).toBe(provider);
    expect(provider).toMatchObject({
      displayName: "Kiosk Agent",
      platform: "Linux",
      implemented: true,
      defaultPort: 8090,
    });
    expect(sleepStrategy(kioskAgentProvider)?.kind).toBe("blackout");
  });

  it("fills the snapshot from the agent's status", async () => {
    const r = await provider.poll(await answering(200, JSON.stringify(STATUS)), opts);
    expect(r).toEqual({
      reachable: true,
      warnings: [],
      snapshot: {
        battery: 87,
        charging: false,
        batteryState: "Discharging",
        model: "Surface Pro",
        os: "Debian GNU/Linux 13 (trixie)",
        appName: "Kiosk Agent",
        appVersion: "1.2.3",
        blackout: { visible: false },
      },
    });
  });

  it("stays reachable, with a warning, while the browser is down", async () => {
    const { mock, conn } = await mockAgent();
    mock.state.browser = "down";
    const r = await provider.poll(conn, opts);
    expect(r).toMatchObject({
      reachable: true,
      warnings: ["Browser is not running; the tablet is restarting it."],
    });
    await expect(provider.execute(conn, { type: "refresh" }, opts)).rejects.toMatchObject({
      code: "device_error",
    });
    await mock.stop();
  });

  it("sends the action as it is", async () => {
    const { mock, conn } = await mockAgent();
    await provider.execute(conn, { type: "blackout", on: true, text: "Night" }, opts);
    expect(mock.commands).toEqual([{ type: "blackout", on: true, text: "Night" }]);
    await mock.stop();
  });

  it("does not send an unsupported action", async () => {
    const { mock, conn } = await mockAgent();
    await expect(
      provider.execute(conn, { type: "brightness", level: 5 }, opts),
    ).rejects.toMatchObject({ code: "unsupported" });
    expect(mock.requests).toEqual([]);
    await mock.stop();
  });

  it.each([
    [400, "bad_request"],
    [401, "unauthorized"],
    [404, "protocol"],
    [422, "unsupported"],
    [500, "device_error"],
    [502, "device_error"],
    [503, "device_error"],
  ])("maps HTTP %i to %s", async (status, code) => {
    const conn = await answering(status, '{"error":"nope"}');
    const expected = { code, httpStatus: status };
    await expect(provider.execute(conn, { type: "refresh" }, opts)).rejects.toMatchObject(expected);
    await expect(provider.screenshot?.(conn, opts)).rejects.toMatchObject(expected);
    const r = await provider.poll(conn, opts);
    expect(r).toMatchObject({ reachable: false, error: expected });
    if (!r.reachable) expect(r.error.message).not.toContain(TOKEN);
  });

  it.each([
    ["not JSON", "<html>"],
    ["empty", ""],
    ["null", "null"],
    ["another app's answer", '{"ok":true}'],
    ["a missing battery", JSON.stringify({ ...STATUS, battery: undefined })],
    [
      "a battery level that is text",
      JSON.stringify({ ...STATUS, battery: { ...STATUS.battery, level: "87" } }),
    ],
    ["an unknown browser state", JSON.stringify({ ...STATUS, browser: "maybe" })],
  ])("treats a status that is %s as a protocol failure", async (_, body) => {
    const r = await provider.poll(await answering(200, body), opts);
    expect(r).toMatchObject({ reachable: false, error: { code: "protocol" } });
  });

  it("does not take any 200 as a command carried out", async () => {
    const conn = await answering(200, "{}");
    await expect(provider.execute(conn, { type: "refresh" }, opts)).rejects.toMatchObject({
      code: "protocol",
    });
  });

  it("does not throw from poll on a token that cannot be sent", async () => {
    const conn = { ...(await answering(200, JSON.stringify(STATUS))), token: "mock\ntoken" };
    const r = await provider.poll(conn, opts);
    expect(r).toMatchObject({ reachable: false, error: { code: "unauthorized" } });
    if (!r.reachable) expect(r.error.message).not.toContain("mock");
  });

  it("says what to check when nothing answers", async () => {
    const r = await provider.poll(connTo(1), opts);
    expect(r).toMatchObject({ reachable: false, error: { code: "unreachable" } });
    if (!r.reachable) expect(r.error.message).toMatch(/powered on.*Tailscale/);
  });

  it("accepts a 2 MB screenshot", async () => {
    const image = Buffer.alloc(2 * 1024 * 1024, 1);
    const shot = await provider.screenshot?.(await answering(200, image, "image/jpeg"), opts);
    expect(shot?.contentType).toBe("image/jpeg");
    expect(image.equals(shot?.body as Buffer)).toBe(true);
  });

  it("refuses a 6 MB screenshot", async () => {
    const image = Buffer.alloc(6 * 1024 * 1024);
    const conn = await answering(200, image, "image/jpeg");
    await expect(provider.screenshot?.(conn, opts)).rejects.toMatchObject({ code: "protocol" });
  });

  it("refuses a screenshot that is not a JPEG", async () => {
    const conn = await answering(200, "<script></script>", "text/html");
    await expect(provider.screenshot?.(conn, opts)).rejects.toMatchObject({ code: "protocol" });
  });
});

describe("mock agent", () => {
  const mock = new MockKioskAgent({ token: TOKEN });
  const driver = new FakeDriver();
  const server = realAgent(driver);
  let realPort: number;

  beforeAll(async () => {
    await mock.start();
    realPort = await listen(server);
  });
  afterAll(async () => {
    vi.useRealTimers();
    await mock.stop();
    await close(server);
  });

  const both = (path: string, init: RequestInit = {}) =>
    Promise.all(
      [mock.port, realPort].map(async (port) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          headers: { authorization: `Bearer ${TOKEN}` },
          ...init,
        });
        const type = res.headers.get("content-type");
        const body = type === "application/json" ? await res.json() : "image";
        return { status: res.status, type, body };
      }),
    );

  const post = (body: string) => ({ method: "POST", body });

  it.each([
    ["GET", "/v1/nothing", undefined],
    ["GET", "/v1/command", undefined],
    ["GET", "/v1/screenshot", undefined],
    ["POST", "/v1/command", "not json"],
    ["POST", "/v1/command", '{"type":"nothing"}'],
    ["POST", "/v1/command", '{"type":"brightness","level":5}'],
    ["POST", "/v1/command", '{"type":"refresh"}'],
    ["POST", "/v1/command", " ".repeat(16 * 1024 + 1)],
  ])("answers %s %s %s like the agent", async (method, path, body) => {
    const [fake, real] = await both(path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}` },
      body,
    });
    expect(fake?.status).toBe(real?.status);
    expect(fake?.type).toBe(real?.type);
  });

  it("refuses a wrong token like the agent", async () => {
    const [fake, real] = await both("/v1/status", { headers: { authorization: "Bearer x" } });
    expect(fake).toEqual(real);
  });

  it("expires a blackout like the agent", async () => {
    await both("/v1/command", post('{"type":"blackout","on":true,"expireSeconds":1}'));
    for (const r of await both("/v1/status")) {
      expect(r.body).toMatchObject({ blackout: { visible: true } });
    }
    await new Promise((resolve) => setTimeout(resolve, 1100));
    for (const r of await both("/v1/status")) {
      expect(r.body).toMatchObject({ blackout: { visible: false } });
    }
  });

  it("answers like the agent while the browser is down", async () => {
    mock.state.browser = "down";
    driver.crash();
    for (const [path, init] of [
      ["/v1/command", post('{"type":"refresh"}')],
      ["/v1/screenshot", {}],
    ] as const) {
      const [fake, real] = await both(path, init);
      expect(fake).toEqual(real);
    }
    const [fake, real] = await both("/v1/status");
    expect(fake?.status).toBe(real?.status);
  });
});
