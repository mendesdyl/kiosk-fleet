import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";
import { type Sessions, safeEqual } from "../auth/session.js";
import type { AppEnv, AuthStrategy } from "../auth/types.js";
import type { FeatureFlags } from "../config/env.js";
import type { AppContext } from "../core/context.js";
import type { Poller } from "../core/poller.js";
import { APP_TITLE } from "../meta.js";
import { apiRoutes } from "./routes/api.js";
import { deviceRoutes } from "./routes/devices.js";
import { miscRoutes } from "./routes/misc.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { groupedDevices } from "./viewmodel.js";
import { MessagePage } from "./views/auth-pages.js";
import { DeviceGrid, HomePage } from "./views/home.js";
import type { ViewCtx } from "./views/layout.js";

export interface WebDeps {
  ctx: AppContext;
  poller: Poller;
  auth: { strategy: AuthStrategy; sessions: Sessions };
}

// ---------------------------------------------------------------------------
// helpers shared by route modules
// ---------------------------------------------------------------------------

export function viewCtx(c: Context<AppEnv>, deps: WebDeps): ViewCtx {
  const id = c.get("identity");
  if (!id) throw new Error("viewCtx without identity");
  const { config } = deps.ctx;
  const isAdmin = id.user.role === "admin";
  return {
    user: id.user,
    csrf: id.csrf,
    features: config.features,
    readOnly: config.readOnly,
    canAct: isAdmin && !config.readOnly,
    isAdmin,
    authMode: config.auth.mode,
    timezone: deps.ctx.settings.get().defaultTimezone,
    hasLogout: config.auth.mode === "oidc" || config.auth.mode === "password",
  };
}

export function isHtmx(c: Context): boolean {
  return c.req.header("hx-request") === "true";
}

export function wantsJson(c: Context): boolean {
  return (
    c.req.path.startsWith("/api/") || (c.req.header("accept") ?? "").includes("application/json")
  );
}

/** Reads a JSON or form body. Repeated form fields become arrays. */
export async function readBody(c: Context): Promise<Record<string, unknown>> {
  const type = c.req.header("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = await c.req.json().catch(() => null);
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  }
  return (await c.req.parseBody({ all: true })) as Record<string, unknown>;
}

export function idParam(c: Context): number {
  const n = Number(c.req.param("id"));
  return Number.isInteger(n) && n > 0 ? n : -1;
}

function deny(c: Context<AppEnv>, status: 403 | 404, message: string) {
  if (wantsJson(c) || isHtmx(c)) return c.json({ error: message }, status);
  return c.html(
    <MessagePage
      title={status === 404 ? "Not found" : "Not allowed"}
      message={message}
      link={{ href: "/", label: "Back to devices" }}
    />,
    status,
  );
}

/** Feature flags: disabled features are 404 everywhere, not merely hidden. */
export function feature(deps: WebDeps, name: keyof FeatureFlags): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!deps.ctx.config.features[name]) return deny(c, 404, "Not found");
    await next();
  };
}

/** Admins outside read-only mode. */
export function canAct(deps: WebDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const id = c.get("identity");
    if (deps.ctx.config.readOnly)
      return deny(c, 403, "Read-only mode: changes and commands are disabled.");
    if (id?.user.role !== "admin") return deny(c, 403, "You have view-only access.");
    await next();
  };
}

export function adminOnly(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get("identity")?.user.role !== "admin") return deny(c, 403, "Admins only.");
    await next();
  };
}

// ---------------------------------------------------------------------------
// static assets (read once into memory; tiny)
// ---------------------------------------------------------------------------

const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

function loadStatic(): Map<string, { body: Uint8Array; type: string }> {
  const dir = fileURLToPath(new URL("./static", import.meta.url));
  const files = new Map<string, { body: Uint8Array; type: string }>();
  for (const name of readdirSync(dir)) {
    files.set(name, {
      body: readFileSync(join(dir, name)),
      type: MIME[extname(name)] ?? "application/octet-stream",
    });
  }
  const require = createRequire(import.meta.url);
  files.set("htmx.min.js", {
    body: readFileSync(require.resolve("htmx.org/dist/htmx.min.js")),
    type: MIME[".js"] as string,
  });
  files.set("sse.js", {
    body: readFileSync(require.resolve("htmx-ext-sse/dist/sse.js")),
    type: MIME[".js"] as string,
  });
  return files;
}

// ---------------------------------------------------------------------------

export function createApp(deps: WebDeps): Hono<AppEnv> {
  const { ctx, auth } = deps;
  const app = new Hono<AppEnv>();
  const assets = loadStatic();

  app.use("*", async (c, next) => {
    await next();
    const formAction = ["'self'"];
    if (ctx.config.auth.oidc?.issuer) {
      try {
        formAction.push(new URL(ctx.config.auth.oidc.issuer).origin);
      } catch {
        /* validated at startup */
      }
    }
    c.header(
      "content-security-policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "frame-src http: https:",
        "frame-ancestors 'none'",
        `form-action ${formAction.join(" ")}`,
        "base-uri 'none'",
        "object-src 'none'",
      ].join("; "),
    );
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "same-origin");
    c.header("x-frame-options", "DENY");
    c.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
  });

  // ---- public ------------------------------------------------------------
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/static/:name", (c) => {
    const f = assets.get(c.req.param("name"));
    if (!f) return c.notFound();
    return c.body(f.body as Uint8Array<ArrayBuffer>, 200, {
      "content-type": f.type,
      "cache-control": "public, max-age=3600",
    });
  });
  app.get("/manifest.webmanifest", (c) =>
    c.body(
      JSON.stringify({
        name: APP_TITLE,
        short_name: APP_TITLE,
        start_url: "/",
        display: "standalone",
        background_color: "#111827",
        theme_color: "#111827",
        icons: [
          { src: "/static/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/static/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/static/icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      }),
      200,
      { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" },
    ),
  );

  auth.strategy.mount(app);

  // ---- authentication ----------------------------------------------------
  app.use("*", async (c, next) => {
    const identity = await auth.strategy.identify(c).catch(() => null);
    if (!identity) {
      if (wantsJson(c) || isHtmx(c) || c.req.method !== "GET" || c.req.path === "/events") {
        return c.json({ error: "Not authenticated" }, 401);
      }
      if (auth.strategy.loginPath) {
        const next = encodeURIComponent(c.req.path + (new URL(c.req.url).search || ""));
        return c.redirect(`${auth.strategy.loginPath}?next=${next}`, 302);
      }
      return c.html(
        <MessagePage
          title="Not authenticated"
          message={
            ctx.config.auth.mode === "proxy"
              ? "This dashboard expects your reverse proxy to sign you in. Open it through the proxy, or check that your account is in an allowed group."
              : "Not authenticated."
          }
        />,
        401,
      );
    }
    c.set("identity", identity);
    await next();
  });

  // ---- CSRF on every mutating request -------------------------------------
  app.use("*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS")
      return next();
    if (c.req.header("sec-fetch-site") === "cross-site")
      return c.json({ error: "Cross-site request blocked" }, 403);
    const origin = c.req.header("origin");
    if (origin && origin !== "null") {
      let ok = false;
      try {
        const o = new URL(origin);
        ok = ctx.config.publicUrl
          ? o.origin === new URL(ctx.config.publicUrl).origin
          : o.host === c.req.header("host");
      } catch {
        ok = false;
      }
      if (!ok) return c.json({ error: "Origin not allowed" }, 403);
    }
    let token = c.req.header("x-csrf-token");
    if (!token && !(c.req.header("content-type") ?? "").includes("application/json")) {
      const body = (await c.req.parseBody({ all: true }).catch(() => ({}))) as Record<
        string,
        unknown
      >;
      token = typeof body._csrf === "string" ? body._csrf : undefined;
    }
    const expected = c.get("identity")?.csrf;
    if (!token || !expected || !safeEqual(token, expected)) {
      return c.json(
        { error: "Missing or invalid CSRF token. Reload the page and try again." },
        403,
      );
    }
    await next();
  });

  // ---- live updates --------------------------------------------------------
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: { event: string; data: string }[] = [];
      let wake: (() => void) | undefined;
      let lastActivity = 0;
      const push = (event: string) => {
        if (queue.some((q) => q.event === event)) return;
        queue.push({ event, data: "1" });
        wake?.();
      };
      const offs = [
        ctx.events.on("device", ({ deviceId }) => push(`device-${deviceId}`)),
        ctx.events.on("devices", () => push("devices")),
        ctx.events.on("activity", () => {
          const now = Date.now();
          if (now - lastActivity > 2000) {
            lastActivity = now;
            push("activity");
          }
        }),
      ];
      let open = true;
      stream.onAbort(() => {
        open = false;
        wake?.();
      });
      await stream.writeSSE({ event: "hello", data: "1", retry: 5000 });
      while (open) {
        const item = queue.shift();
        if (item) {
          await stream.writeSSE(item);
          continue;
        }
        await Promise.race([
          new Promise<void>((r) => {
            wake = r;
          }),
          stream.sleep(25_000),
        ]);
        wake = undefined;
        if (open && queue.length === 0) await stream.write(": keepalive\n\n");
      }
      for (const off of offs) off();
    }),
  );

  // ---- pages ---------------------------------------------------------------
  app.get("/", (c) => c.html(<HomePage groups={groupedDevices(ctx)} v={viewCtx(c, deps)} />));
  app.get("/partials/grid", (c) =>
    c.html(<DeviceGrid groups={groupedDevices(ctx)} v={viewCtx(c, deps)} />),
  );

  deviceRoutes(app, deps);
  scheduleRoutes(app, deps);
  miscRoutes(app, deps);
  app.route("/api/v1", apiRoutes(deps));

  app.notFound((c) => deny(c as Context<AppEnv>, 404, "Not found"));
  app.onError((err, c) => {
    ctx.logger.error("request failed", { path: c.req.path, error: err.message });
    return c.json({ error: "Internal error" }, 500);
  });
  return app;
}
