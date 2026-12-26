import { once } from "node:events";
import { request, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kiosk } from "../../agent/src/kiosk.js";
import { createAgentServer } from "../../agent/src/server.js";
import type { SystemStatus } from "../../agent/src/system.js";
import { FakeDriver } from "./fake-driver.js";

const TOKEN = "mock-token-1-mock-token-1-mock-token-1";
const SYSTEM: SystemStatus = {
  model: "Surface Pro",
  os: "Debian GNU/Linux 13 (trixie)",
  battery: { level: 87, charging: false, state: "Discharging" },
};
const AUTH = { authorization: `Bearer ${TOKEN}` };

let driver: FakeDriver;
let server: Server;
let port: number;
let errors: string[];
let system: () => Promise<SystemStatus>;

beforeEach(async () => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args.join(" "));
  });
  driver = new FakeDriver();
  system = async () => SYSTEM;
  server = createAgentServer({
    kiosk: new Kiosk(driver, "http://kiosk-1.example.ts.net/start"),
    token: TOKEN,
    version: "1.2.3",
    system: () => system(),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  vi.restoreAllMocks();
});

const call = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: AUTH, ...init });
  const body = Buffer.from(await res.arrayBuffer());
  expect(res.headers.has("access-control-allow-origin")).toBe(false);
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    body,
    json: () => JSON.parse(body.toString()),
  };
};

const command = (body: unknown) =>
  call("/v1/command", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** Sends only the start of a request and resolves with whatever comes back first. */
const partial = (headers: Record<string, string>, chunk: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ port, host: "127.0.0.1", method: "POST", path: "/v1/command", headers });
    req.on("error", reject);
    req.on("response", (res) => {
      let body = "";
      res.on("data", (data) => {
        body += data;
      });
      res.on("end", () => {
        req.destroy();
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.write(chunk);
  });

describe("authentication", () => {
  it.each(["/v1/status", "/v1/command", "/v1/screenshot", "/nothing"])(
    "refuses a missing or wrong token on %s",
    async (path) => {
      for (const authorization of [undefined, "Bearer wrong", `Basic ${TOKEN}`, TOKEN]) {
        const res = await call(path, {
          method: "POST",
          headers: authorization ? { authorization } : {},
          body: JSON.stringify({ type: "refresh" }),
        });
        expect(res.status).toBe(401);
        expect(res.json()).toEqual({ error: "Unauthorized" });
      }
      expect(driver.calls).toEqual([]);
    },
  );

  it("answers before the body arrives", async () => {
    const res = await partial({ "content-length": "1000" }, "{");
    expect(res.status).toBe(401);
  });
});

describe("requests", () => {
  it("reports status", async () => {
    const res = await call("/v1/status");
    expect(res.status).toBe(200);
    expect(res.type).toBe("application/json");
    expect(res.json()).toEqual({
      ...SYSTEM,
      agentVersion: "1.2.3",
      blackout: { visible: false },
      browser: "up",
    });
  });

  it("reports a browser that is down, and still answers 200", async () => {
    driver.crash();
    const res = await call("/v1/status");
    expect(res.status).toBe(200);
    expect(res.json().browser).toBe("down");
  });

  it("runs a command", async () => {
    const res = await command({ type: "blackout", on: true });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect((await call("/v1/status")).json().blackout).toEqual({ visible: true });
  });

  it("gives a screenshot", async () => {
    const res = await call("/v1/screenshot");
    expect(res.status).toBe(200);
    expect(res.type).toBe("image/jpeg");
    expect(res.body).toEqual(driver.image);
  });

  it("refuses a screenshot over 5 MB", async () => {
    driver.image = Buffer.alloc(5 * 1024 * 1024 + 1);
    expect((await call("/v1/screenshot")).status).toBe(502);
  });

  it.each([
    ["GET", "/v1/nothing"],
    ["GET", "/v1/command"],
    ["POST", "/v1/status"],
  ])("answers 404 to %s %s", async (method, path) => {
    expect((await call(path, { method })).status).toBe(404);
  });

  it.each([
    ["not json", 400],
    ["", 400],
    ['{"type":"nothing"}', 400],
    ['{"type":"brightness","level":5}', 422],
  ])("answers %j with %i", async (body, status) => {
    const res = await command(body);
    expect(res.status).toBe(status);
    expect(typeof res.json().error).toBe("string");
    expect(driver.calls).toEqual([]);
  });

  it("accepts a body of exactly 16 KB", async () => {
    const body = JSON.stringify({ type: "refresh" }).padEnd(16 * 1024, " ");
    expect((await command(body)).status).toBe(200);
  });

  it("refuses a body over 16 KB", async () => {
    const body = JSON.stringify({ type: "refresh" }).padEnd(16 * 1024 + 1, " ");
    const res = await command(body);
    expect(res.status).toBe(400);
    expect(res.json()).toEqual({ error: "Body is too large" });
    expect(driver.calls).toEqual([]);
  });

  it.each([
    ["a declared length", { ...AUTH, "content-length": "10000000" }, "{"],
    ["no declared length", AUTH, "x".repeat(20_000)],
  ])("refuses an oversized body with %s before it has all arrived", async (_, headers, chunk) => {
    expect((await partial(headers, chunk)).status).toBe(400);
  });
});

describe("failures", () => {
  it.each(["/v1/command", "/v1/screenshot"])("answers 503 on %s while down", async (path) => {
    driver.crash();
    const res = await call(
      path,
      path === "/v1/command" ? { method: "POST", body: '{"type":"refresh"}' } : {},
    );
    expect(res.status).toBe(503);
    expect(res.json()).toEqual({ error: "The browser is not running" });
  });

  it("answers 502, without details, when a running browser fails a command", async () => {
    driver.failures.navigate = new Error("http://kiosk-1.example.ts.net/secret failed");
    const res = await command({ type: "loadUrl", url: "http://kiosk-1.example.ts.net/secret" });
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ error: "The browser did not carry out the request" });
    expect(errors).toEqual(["POST /v1/command failed: Error"]);
  });

  it("answers 500, without details, to anything unexpected", async () => {
    system = async () => {
      throw new Error("internal path");
    };
    const res = await call("/v1/status");
    expect(res.status).toBe(500);
    expect(res.json()).toEqual({ error: "Internal error" });
  });

  it("closes a connection that stalls", async () => {
    expect(server.headersTimeout).toBe(5000);
    expect(server.requestTimeout).toBe(10_000);
    expect(server.timeout).toBe(30_000);
    server.headersTimeout = 200;
    server.requestTimeout = 300;
    const socket = connect(port, "127.0.0.1");
    socket.resume();
    socket.write("GET /v1/status HTTP/1.1\r\n");
    await once(socket, "close");
  });
});
