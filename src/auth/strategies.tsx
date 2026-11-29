import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oidc from "openid-client";
import type { Config } from "../config/env.js";
import { verifyPassword } from "../crypto/password.js";
import type { Repo } from "../db/repo.js";
import type { Logger } from "../logger.js";
import { LoginPage, MessagePage } from "../web/views/auth-pages.js";
import { clientIp, isTrustedProxy, socketAddress } from "./net.js";
import { LoginRateLimiter } from "./ratelimit.js";
import { Sessions, safeEqual } from "./session.js";
import { type AppEnv, type AuthStrategy, type Identity, roleFromGroups } from "./types.js";

const FLOW_COOKIE = "kf_oidc";

function safeReturnTo(v: string | undefined): string {
  return v?.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") ? v : "/";
}

function mountLogout(
  app: Hono<AppEnv>,
  sessions: Sessions,
  after: (c: Context<AppEnv>, idToken?: string) => Response | Promise<Response>,
) {
  app.post("/logout", async (c) => {
    const id = sessions.read(c);
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const token = (form as Record<string, unknown>)._csrf;
    if (!id || typeof token !== "string" || !safeEqual(token, id.csrf)) {
      return c.redirect("/", 303);
    }
    const idToken = sessions.destroy(c);
    return after(c, idToken);
  });
}

// ---------------------------------------------------------------------------
export function noneStrategy(sessions: Sessions): AuthStrategy {
  const identity: Identity = {
    user: { name: "local", role: "admin" },
    csrf: sessions.csrfFor("none"),
  };
  return {
    mode: "none",
    loginPath: null,
    async identify() {
      return identity;
    },
    mount() {},
  };
}

// ---------------------------------------------------------------------------
export function proxyStrategy(config: Config, sessions: Sessions, logger: Logger): AuthStrategy {
  const p = config.auth.proxy;
  if (!p) throw new Error("proxy config missing");
  let warned = false;
  return {
    mode: "proxy",
    loginPath: null,
    async identify(c) {
      const peer = socketAddress(c);
      if (!isTrustedProxy(config, peer)) {
        // Identity headers from anyone else are ignored, never trusted.
        if (c.req.header(p.userHeader) && !warned) {
          warned = true;
          logger.warn("ignoring identity headers from an untrusted address", { peer });
        }
        return null;
      }
      const name = c.req.header(p.userHeader)?.trim();
      if (!name) return null;
      const groups = (c.req.header(p.groupsHeader) ?? "")
        .split(p.groupsSeparator)
        .map((g) => g.trim())
        .filter(Boolean);
      const role = roleFromGroups(groups, p);
      if (!role) return null;
      return { user: { name, role }, csrf: sessions.csrfFor(`proxy:${name}`) };
    },
    mount() {},
  };
}

// ---------------------------------------------------------------------------
export function passwordStrategy(
  config: Config,
  sessions: Sessions,
  limiter = new LoginRateLimiter(),
): AuthStrategy {
  const hash = config.auth.password?.hash;
  if (!hash) throw new Error("password config missing");
  return {
    mode: "password",
    loginPath: "/login",
    async identify(c) {
      return sessions.read(c);
    },
    mount(app) {
      app.get("/login", (c) => c.html(<LoginPage returnTo={safeReturnTo(c.req.query("next"))} />));
      app.post("/login", async (c) => {
        const ip = clientIp(c, config);
        const form = await c.req.parseBody();
        const returnTo = safeReturnTo(typeof form.next === "string" ? form.next : undefined);
        const wait = limiter.blockedFor(ip);
        if (wait > 0) {
          c.status(429);
          c.header("retry-after", String(wait));
          return c.html(
            <LoginPage
              returnTo={returnTo}
              error={`Too many attempts. Try again in ${Math.ceil(wait / 60)} min.`}
            />,
          );
        }
        const password = typeof form.password === "string" ? form.password : "";
        const ok =
          password.length > 0 && password.length < 1024 && (await verifyPassword(password, hash));
        if (!ok) {
          limiter.fail(ip);
          c.status(401);
          return c.html(<LoginPage returnTo={returnTo} error="Wrong password." />);
        }
        limiter.succeed(ip);
        sessions.create(c, "admin", "admin");
        return c.redirect(returnTo, 303);
      });
      mountLogout(app, sessions, (c) => c.redirect("/login", 303));
    },
  };
}

// ---------------------------------------------------------------------------
export function oidcStrategy(config: Config, sessions: Sessions, logger: Logger): AuthStrategy {
  const o = config.auth.oidc;
  if (!o || !config.publicUrl) throw new Error("oidc config missing");
  const redirectUri = `${config.publicUrl}/auth/callback`;
  let discovered: Promise<oidc.Configuration> | undefined;

  const getConfig = () => {
    if (!discovered) {
      const issuer = new URL(o.issuer);
      discovered = oidc
        .discovery(
          issuer,
          o.clientId,
          o.clientSecret,
          undefined,
          issuer.protocol === "http:" ? { execute: [oidc.allowInsecureRequests] } : undefined,
        )
        .catch((err) => {
          discovered = undefined; // retry on next login
          throw err;
        });
    }
    return discovered;
  };
  return {
    mode: "oidc",
    loginPath: "/auth/login",
    async identify(c) {
      return sessions.read(c);
    },
    mount(app) {
      app.get("/auth/login", async (c) => {
        let cfg: oidc.Configuration;
        try {
          cfg = await getConfig();
        } catch (err) {
          logger.error("OIDC discovery failed", { error: (err as Error).message });
          c.status(502);
          return c.html(
            <MessagePage
              title="Sign-in unavailable"
              message="The identity provider could not be reached. Check OIDC_ISSUER and try again."
            />,
          );
        }
        const verifier = oidc.randomPKCECodeVerifier();
        const state = oidc.randomState();
        const nonce = oidc.randomNonce();
        const flow = sessions.cookieBox.seal(
          JSON.stringify({
            verifier,
            state,
            nonce,
            next: safeReturnTo(c.req.query("next")),
            exp: Date.now() + 600_000,
          }),
          "oidc-flow",
        );
        setCookie(c, FLOW_COOKIE, flow, { ...sessions.cookieOptions(600), path: "/auth" });
        const url = oidc.buildAuthorizationUrl(cfg, {
          redirect_uri: redirectUri,
          scope: o.scopes,
          response_type: "code",
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          code_challenge_method: "S256",
          state,
          nonce,
        });
        return c.redirect(url.href, 302);
      });

      app.get("/auth/callback", async (c) => {
        const raw = getCookie(c, FLOW_COOKIE);
        deleteCookie(c, FLOW_COOKIE, { path: "/auth" });
        let flow: { verifier: string; state: string; nonce: string; next: string; exp: number };
        try {
          if (!raw) throw new Error("missing");
          flow = JSON.parse(sessions.cookieBox.open(raw, "oidc-flow"));
          if (flow.exp < Date.now()) throw new Error("expired");
        } catch {
          c.status(400);
          return c.html(
            <MessagePage
              title="Sign-in expired"
              message="The sign-in attempt expired or was started in another browser."
              link={{ href: "/auth/login", label: "Try again" }}
            />,
          );
        }
        try {
          const cfg = await getConfig();
          const current = new URL(c.req.url);
          const callbackUrl = new URL(`${redirectUri}${current.search}`);
          const tokens = await oidc.authorizationCodeGrant(cfg, callbackUrl, {
            pkceCodeVerifier: flow.verifier,
            expectedState: flow.state,
            expectedNonce: flow.nonce,
            idTokenExpected: true,
          });
          const claims: Record<string, unknown> = tokens.claims() ?? {};
          let groupsRaw = claims[o.groupsClaim];
          let name = (claims.preferred_username ??
            claims.email ??
            claims.name ??
            claims.sub) as string;
          if ((groupsRaw === undefined || !name) && tokens.access_token) {
            const info = await oidc.fetchUserInfo(cfg, tokens.access_token, claims.sub as string);
            groupsRaw ??= info[o.groupsClaim];
            name ||= (info.preferred_username ?? info.email ?? info.sub) as string;
          }
          const groups = Array.isArray(groupsRaw)
            ? groupsRaw.map(String)
            : typeof groupsRaw === "string"
              ? [groupsRaw]
              : [];
          const role = roleFromGroups(groups, o);
          if (!role) {
            c.status(403);
            return c.html(
              <MessagePage
                title="No access"
                message={`Signed in as ${name}, but you are not in a group allowed to use this dashboard.`}
              />,
            );
          }
          sessions.create(c, String(name), role, tokens.id_token);
          return c.redirect(flow.next, 303);
        } catch (err) {
          logger.warn("OIDC callback failed", { error: (err as Error).message });
          c.status(400);
          return c.html(
            <MessagePage
              title="Sign-in failed"
              message="The identity provider's answer could not be verified."
              link={{ href: "/auth/login", label: "Try again" }}
            />,
          );
        }
      });

      mountLogout(app, sessions, async (c, idToken) => {
        try {
          const cfg = await getConfig();
          if (cfg.serverMetadata().end_session_endpoint) {
            const url = oidc.buildEndSessionUrl(cfg, {
              post_logout_redirect_uri: `${config.publicUrl}/`,
              ...(idToken ? { id_token_hint: idToken } : {}),
            });
            return c.redirect(url.href, 303);
          }
        } catch {
          /* fall through */
        }
        return c.html(
          <MessagePage
            title="Signed out"
            message="You have been signed out."
            link={{ href: "/auth/login", label: "Sign in again" }}
          />,
        );
      });
    },
  };
}

export function createAuth(
  config: Config,
  repo: Repo,
  logger: Logger,
  now: () => number = Date.now,
): { strategy: AuthStrategy; sessions: Sessions } {
  const sessions = new Sessions(repo, config, now);
  switch (config.auth.mode) {
    case "none":
      return { strategy: noneStrategy(sessions), sessions };
    case "proxy":
      return { strategy: proxyStrategy(config, sessions, logger), sessions };
    case "password":
      return { strategy: passwordStrategy(config, sessions), sessions };
    case "oidc":
      return { strategy: oidcStrategy(config, sessions, logger), sessions };
  }
}
