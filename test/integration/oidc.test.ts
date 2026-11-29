import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/env.js";
import { silentLogger } from "../../src/logger.js";
import { buildServer } from "../../src/server.js";
import { testEnv } from "../helpers.js";

/** Minimal OpenID Provider: discovery, JWKS, token endpoint with PKCE check. */
class MockIdp {
  readonly keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  readonly kid = "test-key";
  readonly codes = new Map<
    string,
    { challenge: string; nonce: string; user: string; groups: string[] }
  >();
  server!: http.Server;
  issuer = "";

  async start() {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", () => r()));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    this.server.close();
  }

  sign(payload: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const data = `${enc({ alg: "RS256", kid: this.kid, typ: "JWT" })}.${enc(payload)}`;
    const sig = createSign("RSA-SHA256")
      .update(data)
      .sign(this.keys.privateKey)
      .toString("base64url");
    return `${data}.${sig}`;
  }

  async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", this.issuer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      return send(200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        end_session_endpoint: `${this.issuer}/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (url.pathname === "/jwks") {
      return send(200, {
        keys: [
          {
            ...this.keys.publicKey.export({ format: "jwk" }),
            kid: this.kid,
            alg: "RS256",
            use: "sig",
          },
        ],
      });
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const auth = req.headers.authorization ?? "";
      const basic = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString();
      const [id, secret] = basic.split(":").map(decodeURIComponent);
      const clientOk =
        (id === "kiosk-fleet" && secret === "client-secret") ||
        (form.get("client_id") === "kiosk-fleet" && form.get("client_secret") === "client-secret");
      if (!clientOk) return send(401, { error: "invalid_client" });
      const code = this.codes.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      if (!code || createHash("sha256").update(verifier).digest("base64url") !== code.challenge) {
        return send(400, { error: "invalid_grant" });
      }
      const now = Math.floor(Date.now() / 1000);
      return send(200, {
        access_token: randomBytes(16).toString("hex"),
        token_type: "Bearer",
        expires_in: 300,
        id_token: this.sign({
          iss: this.issuer,
          sub: `sub-${code.user}`,
          aud: "kiosk-fleet",
          iat: now,
          exp: now + 300,
          nonce: code.nonce,
          preferred_username: code.user,
          groups: code.groups,
        }),
      });
    }
    send(404, {});
  }
}

describe("AUTH_MODE=oidc (Authorization Code + PKCE)", () => {
  const idp = new MockIdp();
  beforeAll(() => idp.start());
  afterAll(() => idp.stop());

  const makeServer = (extra: Record<string, string> = {}) => {
    const s = buildServer(
      loadConfig(
        testEnv({
          AUTH_MODE: "oidc",
          HOST: "0.0.0.0",
          OIDC_ISSUER: idp.issuer,
          OIDC_CLIENT_ID: "kiosk-fleet",
          OIDC_CLIENT_SECRET: "client-secret",
          PUBLIC_URL: "http://kiosks.example.test",
          ...extra,
        }),
      ).config,
      silentLogger,
    );
    return (path: string, init: RequestInit = {}) =>
      s.app.request(path, init, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
  };

  async function login(call: ReturnType<typeof makeServer>, user: string, groups: string[]) {
    const start = await call("/auth/login?next=%2Fschedules");
    expect(start.status).toBe(302);
    const authUrl = new URL(start.headers.get("location") ?? "");
    expect(authUrl.origin + authUrl.pathname).toBe(`${idp.issuer}/authorize`);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "http://kiosks.example.test/auth/callback",
    );
    const flowCookie =
      start.headers
        .getSetCookie()
        .find((c) => c.startsWith("kf_oidc="))
        ?.split(";")[0] ?? "";
    const code = randomBytes(8).toString("hex");
    idp.codes.set(code, {
      challenge: authUrl.searchParams.get("code_challenge") ?? "",
      nonce: authUrl.searchParams.get("nonce") ?? "",
      user,
      groups,
    });
    const state = authUrl.searchParams.get("state") ?? "";
    return call(
      `/auth/callback?code=${code}&state=${state}&iss=${encodeURIComponent(idp.issuer)}`,
      { headers: { cookie: flowCookie } },
    );
  }

  it("redirects anonymous users to the IdP and signs them in", async () => {
    const call = makeServer();
    const anon = await call("/");
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/auth/login?next=%2F");

    const cb = await login(call, "alice", []);
    expect(cb.status).toBe(303);
    expect(cb.headers.get("location")).toBe("/schedules");
    const cookie =
      cb.headers
        .getSetCookie()
        .find((c) => c.startsWith("kf_session="))
        ?.split(";")[0] ?? "";
    const home = await call("/", { headers: { cookie } });
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("alice");
    expect(html).not.toContain("(viewer)");

    const csrf = /data-csrf="([^"]+)"/.exec(html)?.[1] ?? "";
    const out = await call("/logout", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `_csrf=${csrf}`,
    });
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toContain(`${idp.issuer}/logout`);
    expect((await call("/", { headers: { cookie } })).status).toBe(302);
  });

  it("maps groups to roles and denies users outside them", async () => {
    const call = makeServer({ OIDC_ADMIN_GROUP: "kiosk-admins", OIDC_VIEWER_GROUP: "family" });
    const viewer = await login(call, "bob", ["family"]);
    const cookie =
      viewer.headers
        .getSetCookie()
        .find((c) => c.startsWith("kf_session="))
        ?.split(";")[0] ?? "";
    expect(await (await call("/", { headers: { cookie } })).text()).toContain("(viewer)");
    const denied = await login(call, "eve", ["strangers"]);
    expect(denied.status).toBe(403);
  });

  it("rejects a callback with a tampered state", async () => {
    const call = makeServer();
    const start = await call("/auth/login");
    const flowCookie =
      start.headers
        .getSetCookie()
        .find((c) => c.startsWith("kf_oidc="))
        ?.split(";")[0] ?? "";
    const r = await call("/auth/callback?code=x&state=forged", { headers: { cookie: flowCookie } });
    expect(r.status).toBe(400);
    const noCookie = await call("/auth/callback?code=x&state=forged");
    expect(noCookie.status).toBe(400);
  });
});
