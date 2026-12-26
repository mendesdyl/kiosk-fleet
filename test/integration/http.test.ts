import { afterEach, describe, expect, it } from "vitest";
import type { MockKiosker } from "../../mock/kiosker.js";
import { loadConfig } from "../../src/config/env.js";
import { hashPassword } from "../../src/crypto/password.js";
import { devices } from "../../src/db/schema.js";
import { silentLogger } from "../../src/logger.js";
import { buildServer } from "../../src/server.js";
import { startMock, testEnv } from "../helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: loose JSON bodies in assertions
type Json = any;

const mocks: MockKiosker[] = [];
afterEach(async () => {
  await Promise.all(mocks.splice(0).map((m) => m.stop()));
});

function server(env: Record<string, string> = {}) {
  const s = buildServer(loadConfig(testEnv(env)).config, silentLogger);
  const call = (path: string, init: RequestInit = {}, remote = "127.0.0.1") =>
    s.app.request(path, init, { incoming: { socket: { remoteAddress: remote } } });
  const csrfFrom = async (res: Response) => /data-csrf="([^"]+)"/.exec(await res.text())?.[1] ?? "";
  return { ...s, call, csrfFrom };
}

const json = (body: unknown, csrf?: string, extra: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(csrf ? { "x-csrf-token": csrf } : {}),
    ...extra,
  },
  body: JSON.stringify(body),
});

const form = (fields: Record<string, string>, cookie?: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) },
  body: new URLSearchParams(fields).toString(),
});

describe("HTTP basics (AUTH_MODE=none on loopback)", () => {
  it("serves pages, assets, health and security headers", async () => {
    const { call } = server();
    const home = await call("/");
    expect(home.status).toBe(200);
    expect(home.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(home.headers.get("x-frame-options")).toBe("DENY");
    const html = await home.text();
    expect(html).toMatch(/^<!doctype html><html lang="en">/);
    expect(html).toContain("No devices yet");
    expect((await call("/healthz")).status).toBe(200);
    expect((await call("/static/app.css")).status).toBe(200);
    expect((await call("/static/htmx.min.js")).status).toBe(200);
    expect((await call("/static/sse.js")).status).toBe(200);
    const manifest = (await (await call("/manifest.webmanifest")).json()) as Json;
    expect(manifest.display).toBe("standalone");
  });

  it("requires a CSRF token and a same-origin Origin on mutations", async () => {
    const { call, csrfFrom } = server();
    const csrf = await csrfFrom(await call("/"));
    expect(csrf.length).toBeGreaterThan(20);
    const body = { target: { type: "all" }, action: { type: "refresh" } };
    expect((await call("/api/v1/commands", json(body))).status).toBe(403);
    expect((await call("/api/v1/commands", json(body, "wrong"))).status).toBe(403);
    expect(
      (await call("/api/v1/commands", json(body, csrf, { origin: "https://evil.example.com" })))
        .status,
    ).toBe(403);
    expect(
      (await call("/api/v1/commands", json(body, csrf, { "sec-fetch-site": "cross-site" }))).status,
    ).toBe(403);
    expect((await call("/api/v1/commands", json(body, csrf))).status).toBe(200);
  });

  it("keeps device tokens write-only and encrypted at rest", async () => {
    const { call, csrfFrom, ctx } = server();
    const mock = await startMock({ token: "very-secret-token-ABC123" });
    mocks.push(mock);
    const csrf = await csrfFrom(await call("/"));
    const created = await call(
      "/api/v1/devices",
      json(
        {
          name: "Living room",
          host: "127.0.0.1",
          port: mock.port,
          token: "very-secret-token-ABC123",
          newGroup: "House A",
        },
        csrf,
      ),
    );
    expect(created.status).toBe(201);
    const d = (await created.json()) as Json;
    const pages = [
      JSON.stringify(d),
      await (await call("/api/v1/devices")).text(),
      await (await call(`/api/v1/devices/${d.id}`)).text(),
      await (await call(`/devices/${d.id}`)).text(),
      await (await call(`/devices/${d.id}/edit`)).text(),
      await (await call("/")).text(),
    ];
    for (const p of pages) expect(p).not.toContain("very-secret-token-ABC123");
    const raw = ctx.repo.db.select().from(devices).all()[0];
    expect(raw?.tokenEnc).toMatch(/^v1:/);
    expect(raw?.tokenEnc).not.toContain("very-secret-token-ABC123");
    expect(ctx.repo.connectionFor(d.id)?.token).toBe("very-secret-token-ABC123");
    expect(d.group).toBe("House A");

    // Updating without a token keeps the old one.
    const patched = await call(`/api/v1/devices/${d.id}`, {
      ...json({ name: "Lounge" }, csrf),
      method: "PATCH",
    });
    expect(patched.status).toBe(200);
    expect(ctx.repo.connectionFor(d.id)?.token).toBe("very-secret-token-ABC123");
  });

  it("validates device input", async () => {
    const { call, csrfFrom } = server();
    const csrf = await csrfFrom(await call("/"));
    const r = await call(
      "/api/v1/devices",
      json({ name: "", host: "http://x/y", port: 99999 }, csrf),
    );
    expect(r.status).toBe(400);
    const body = (await r.json()) as Json;
    expect(body.problems.join(" ")).toMatch(/Name is required/);
    expect(body.problems.join(" ")).toMatch(/Host/);
    expect(body.problems.join(" ")).toMatch(/Token is required/);
    const stub = await call(
      "/api/v1/devices",
      json({ name: "x", provider: "freekiosk", host: "10.0.0.1", token: "t" }, csrf),
    );
    expect(((await stub.json()) as Json).problems.join()).toMatch(/planned but not implemented/);
  });

  it("gives the device form each app's usual port and token hint", async () => {
    const { call } = server();
    const html = await (await call("/devices/new")).text();
    expect(html).toMatch(/<option value="kiosker"[^>]* data-port="8081"/);
    expect(html).toMatch(
      /<option value="kiosk-agent"[^>]* data-port="8090" data-token-label="Agent token/,
    );
    expect(html).toContain('<span id="token-label">');
  });

  it("tests a connection before saving and reports 401/403/OK", async () => {
    const { call, csrfFrom } = server();
    const good = await startMock({ token: "t1" });
    const blocked = await startMock({ token: "t2", allowedIps: ["100.64.0.10"] });
    mocks.push(good, blocked);
    const csrf = await csrfFrom(await call("/"));
    const test = async (port: number, token: string) =>
      (
        await call("/api/v1/devices/test", json({ host: "127.0.0.1", port, token }, csrf))
      ).json() as Json;
    expect(await test(good.port, "t1")).toMatchObject({ ok: true });
    expect(await test(good.port, "nope")).toMatchObject({ ok: false, code: "unauthorized" });
    expect(await test(blocked.port, "t2")).toMatchObject({ ok: false, code: "forbidden" });
    // htmx form version returns an HTML fragment
    const html = await call("/devices/test", {
      ...form({ host: "127.0.0.1", port: String(good.port), token: "nope", _csrf: csrf }),
      headers: { "content-type": "application/x-www-form-urlencoded", "hx-request": "true" },
    });
    expect(await html.text()).toContain("401 Unauthorized");
  });

  it("creates schedules from the form and lists them with next run", async () => {
    const { call, csrfFrom } = server();
    const csrf = await csrfFrom(await call("/"));
    const body = new URLSearchParams({
      _csrf: csrf,
      name: "Night",
      kind: "window",
      target: "all",
      startTime: "22:00",
      endTime: "07:00",
      timezone: "Europe/Paris",
      enabled: "true",
    });
    for (const d of ["1", "2", "3", "4", "5", "6", "7"]) body.append("days", d);
    const r = await call("/schedules", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    expect(r.status).toBe(303);
    const list = (await (await call("/api/v1/schedules")).json()) as Json;
    expect(list[0]).toMatchObject({
      name: "Night",
      kind: "window",
      days: [1, 2, 3, 4, 5, 6, 7],
      enabled: true,
    });
    expect(typeof list[0].nextRun === "number" || typeof list[0].inWindowUntil === "number").toBe(
      true,
    );
    const bad = await call(
      "/api/v1/schedules",
      json(
        { name: "x", kind: "trigger", target: "all", action: "refresh", times: "25:99", days: [1] },
        csrf,
      ),
    );
    expect(bad.status).toBe(400);
  });
});

describe("feature flags and read-only mode", () => {
  it("returns 404 (not just hidden) for disabled features", async () => {
    const { call, csrfFrom } = server({
      FEATURE_SCHEDULES: "false",
      FEATURE_ACTIVITY_LOG: "false",
      FEATURE_PREVIEW: "false",
      FEATURE_LOAD_URL: "false",
    });
    const home = await call("/");
    const html = await home.clone().text();
    expect(html).not.toContain('href="/schedules"');
    expect(html).not.toContain('href="/activity"');
    expect((await call("/schedules")).status).toBe(404);
    expect((await call("/api/v1/schedules")).status).toBe(404);
    expect((await call("/activity")).status).toBe(404);
    expect((await call("/api/v1/activity")).status).toBe(404);
    expect((await call("/devices/1/preview-check")).status).toBe(404);
    const csrf = await csrfFrom(home);
    const r = await call(
      "/api/v1/commands",
      json(
        { target: { type: "all" }, action: { type: "loadUrl", url: "https://example.com/" } },
        csrf,
      ),
    );
    expect(r.status).toBe(404);
  });

  it("READ_ONLY shows status but blocks every command and edit", async () => {
    const { call, csrfFrom } = server({ READ_ONLY: "true" });
    const home = await call("/");
    const html = await home.clone().text();
    expect(html).toContain("Read-only mode");
    expect(html).not.toContain("Reload all pages");
    const csrf = await csrfFrom(home);
    expect(
      (
        await call(
          "/api/v1/commands",
          json({ target: { type: "all" }, action: { type: "refresh" } }, csrf),
        )
      ).status,
    ).toBe(403);
    expect(
      (await call("/api/v1/devices", json({ name: "x", host: "10.0.0.1", token: "t" }, csrf)))
        .status,
    ).toBe(403);
    expect((await call("/devices/new")).status).toBe(403);
  });
});

describe("AUTH_MODE=proxy", () => {
  const env = {
    AUTH_MODE: "proxy",
    HOST: "0.0.0.0",
    TRUSTED_PROXY_IPS: "10.0.0.1",
    PROXY_ADMIN_GROUP: "kiosk-admins",
    PROXY_VIEWER_GROUP: "family",
  };
  const who = (user: string, groups: string) => ({
    headers: { "x-authentik-username": user, "x-authentik-groups": groups },
  });

  it("ignores identity headers from anyone but the trusted proxy", async () => {
    const { call } = server(env);
    expect((await call("/", who("mallory", "kiosk-admins"), "10.9.9.9")).status).toBe(401);
    expect((await call("/", who("alice", "kiosk-admins"), "10.0.0.1")).status).toBe(200);
  });

  it("maps groups to roles: viewers can look but not act; others are denied", async () => {
    const { call, csrfFrom } = server(env);
    const page = await call("/", who("bob", "family|friends"), "10.0.0.1");
    expect(page.status).toBe(200);
    const html = await page.clone().text();
    expect(html).toContain("view-only access");
    const csrf = await csrfFrom(page);
    const cmd = await call(
      "/api/v1/commands",
      {
        ...json({ target: { type: "all" }, action: { type: "refresh" } }, csrf),
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
          ...who("bob", "family").headers,
        },
      },
      "10.0.0.1",
    );
    expect(cmd.status).toBe(403);
    expect((await call("/settings", who("bob", "family"), "10.0.0.1")).status).toBe(403);
    expect((await call("/", who("eve", "other"), "10.0.0.1")).status).toBe(401);
  });

  it("lets admins act", async () => {
    const { call, csrfFrom } = server(env);
    const page = await call("/", who("alice", "kiosk-admins"), "10.0.0.1");
    const csrf = await csrfFrom(page);
    const r = await call(
      "/api/v1/commands",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
          ...who("alice", "kiosk-admins").headers,
        },
        body: JSON.stringify({ target: { type: "all" }, action: { type: "refresh" } }),
      },
      "10.0.0.1",
    );
    expect(r.status).toBe(200);
  });
});

describe("AUTH_MODE=password", () => {
  it("logs in, rate-limits failures, and logs out", async () => {
    const hash = await hashPassword("a long admin password", { N: 2 ** 14, r: 8, p: 1 });
    const { call } = server({ AUTH_MODE: "password", HOST: "0.0.0.0", ADMIN_PASSWORD_HASH: hash });
    const anon = await call("/");
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/login?next=%2F");
    expect((await call("/api/v1/devices")).status).toBe(401);

    expect((await call("/login", form({ password: "wrong" }), "192.0.2.1")).status).toBe(401);
    for (let i = 0; i < 4; i++) await call("/login", form({ password: "wrong" }), "192.0.2.1");
    const limited = await call("/login", form({ password: "a long admin password" }), "192.0.2.1");
    expect(limited.status).toBe(429);

    const ok = await call(
      "/login",
      form({ password: "a long admin password", next: "/settings" }),
      "192.0.2.2",
    );
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/settings");
    const setCookie = ok.headers.getSetCookie().find((c) => c.startsWith("kf_session="));
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    const cookie = setCookie?.split(";")[0] ?? "";
    const home = await call("/", { headers: { cookie } });
    expect(home.status).toBe(200);
    const csrf = /data-csrf="([^"]+)"/.exec(await home.text())?.[1] ?? "";

    // Open redirect protection
    const evil = await call(
      "/login",
      form({ password: "a long admin password", next: "//evil.example.com" }),
      "192.0.2.3",
    );
    expect(evil.headers.get("location")).toBe("/");

    const out = await call("/logout", form({ _csrf: csrf }, cookie));
    expect(out.status).toBe(303);
    expect((await call("/", { headers: { cookie } })).status).toBe(302);
  });
});

describe("notification settings", () => {
  /** A stand-in ntfy server that records what it receives. */
  async function fakeNtfy() {
    const { createServer } = await import("node:http");
    const got: { auth?: string; body: Json }[] = [];
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        got.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString()),
        });
        const ok =
          req.headers.authorization ===
          `Basic ${Buffer.from("alerts:pw-123456").toString("base64")}`;
        res.writeHead(ok ? 200 : 401).end("{}");
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    return { got, url: `http://127.0.0.1:${port}`, close: () => srv.close() };
  }

  const fields = (url: string, extra: Record<string, string> = {}) => ({
    ntfyEnabled: "true",
    ntfyServerUrl: url,
    ntfyTopic: "kiosks",
    ntfyAuth: "basic",
    ntfyUsername: "alerts",
    event_down: "true",
    downAfterMinutes: "10",
    reminderHours: "24",
    lowBatteryPercent: "20",
    quietStart: "22:00",
    quietEnd: "07:00",
    ...extra,
  });

  it("saves ntfy settings with a write-only, encrypted password and sends a test", async () => {
    const { call, csrfFrom, ctx } = server();
    const ntfy = await fakeNtfy();
    try {
      const csrf = await csrfFrom(await call("/settings"));
      const missing = await call(
        "/settings/notifications",
        form({ _csrf: csrf, ...fields(ntfy.url) }),
      );
      expect(missing.status).toBe(400);
      expect(await missing.text()).toContain("ntfy password is required");

      const saved = await call(
        "/settings/notifications",
        form({ _csrf: csrf, ...fields(ntfy.url, { ntfyPassword: "pw-123456" }) }),
      );
      expect(saved.status).toBe(303);
      const page = await (await call(saved.headers.get("location") ?? "")).text();
      expect(page).toContain("Notification settings saved");
      expect(page).not.toContain("pw-123456");
      expect(page).toContain("set — leave blank to keep");
      expect(
        JSON.stringify(ctx.repo.getSetting("notifications.secret.ntfyPassword")),
      ).not.toContain("pw-123456");
      expect(ctx.notifications.get().ntfy).toMatchObject({
        enabled: true,
        topic: "kiosks",
        auth: "basic",
      });

      // Blank password in the form = use the saved one.
      const test = await call(
        "/settings/notifications/test",
        form({ _csrf: csrf, ...fields(ntfy.url) }),
      );
      expect(await test.text()).toContain("sent ✓");
      expect(ntfy.got.at(-1)?.body).toMatchObject({ topic: "kiosks", title: "kiosk-fleet test" });

      const wrong = await call(
        "/settings/notifications/test",
        form({ _csrf: csrf, ...fields(ntfy.url, { ntfyPassword: "nope" }) }),
      );
      expect(await wrong.text()).toContain("HTTP 401");

      // Switching to no auth forgets the saved password.
      await call(
        "/settings/notifications",
        form({ _csrf: csrf, ...fields(ntfy.url, { ntfyAuth: "none" }) }),
      );
      expect(ctx.notifications.hasSecret("ntfyPassword")).toBe(false);
    } finally {
      ntfy.close();
    }
  });

  it("hides the section and returns 404 when FEATURE_NOTIFICATIONS=false", async () => {
    const { call, csrfFrom } = server({ FEATURE_NOTIFICATIONS: "false" });
    const settings = await call("/settings");
    const csrf = await csrfFrom(settings.clone());
    expect(await settings.text()).not.toContain('id="notifications"');
    expect((await call("/settings/notifications", form({ _csrf: csrf }))).status).toBe(404);
  });
});

describe("device page", () => {
  it("leads with the main actions and groups the rest under More actions", async () => {
    const { call, csrfFrom } = server();
    const mock = await startMock();
    mocks.push(mock);
    const csrf = await csrfFrom(await call("/"));
    const d = (await (
      await call(
        "/api/v1/devices",
        json({ name: "Hallway", host: "127.0.0.1", port: mock.port, token: mock.token }, csrf),
      )
    ).json()) as Json;
    const html = await (await call(`/devices/${d.id}`)).text();
    const main = html.indexOf("main-actions");
    const more = html.indexOf("More actions");
    expect(main).toBeGreaterThan(0);
    expect(more).toBeGreaterThan(main);
    expect(html.indexOf("Reload page")).toBeLessThan(more);
    expect(html.indexOf("Clear cache")).toBeGreaterThan(more);
    for (const heading of ["Page on the kiosk", "Screensaver", "Maintenance"]) {
      expect(html).toContain(`<h3>${heading}</h3>`);
    }
    // Static assets carry a content hash so upgrades are not served stale CSS.
    expect(html).toMatch(/\/static\/app\.css\?v=[0-9a-f]{10}/);
  });
});
