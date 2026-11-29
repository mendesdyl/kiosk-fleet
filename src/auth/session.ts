import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config/env.js";
import { deriveKey } from "../crypto/secret-key.js";
import { SecretBox } from "../crypto/secretbox.js";
import type { Repo } from "../db/repo.js";
import type { Identity, Role } from "./types.js";

export const SESSION_COOKIE = "kf_session";

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Server-side sessions (oidc + password modes). The cookie holds only a random id. */
export class Sessions {
  readonly cookieBox: SecretBox;
  readonly #csrfKey: Buffer;

  constructor(
    private readonly repo: Repo,
    private readonly config: Config,
    private readonly now: () => number = Date.now,
  ) {
    this.cookieBox = new SecretBox(deriveKey(config.secretKey, "cookie"));
    this.#csrfKey = deriveKey(config.secretKey, "csrf");
  }

  cookieOptions(maxAgeSeconds?: number) {
    return {
      httpOnly: true,
      secure: this.config.auth.cookieSecure,
      sameSite: "Lax" as const,
      path: "/",
      ...(maxAgeSeconds !== undefined ? { maxAge: maxAgeSeconds } : {}),
    };
  }

  create(c: Context, username: string, role: Role, idToken?: string): Identity {
    const id = randomBytes(32).toString("base64url");
    const csrf = randomBytes(24).toString("base64url");
    const ttl = this.config.auth.sessionTtlHours * 3600;
    const idHash = sha256(id);
    this.repo.createSession({
      idHash,
      username,
      role,
      csrf,
      idToken: idToken ? this.cookieBox.seal(idToken, "id-token") : null,
      expiresAt: this.now() + ttl * 1000,
    });
    setCookie(c, SESSION_COOKIE, id, this.cookieOptions(ttl));
    return { user: { name: username, role }, csrf, sessionIdHash: idHash };
  }

  read(c: Context): Identity | null {
    const id = getCookie(c, SESSION_COOKIE);
    if (!id || id.length > 100) return null;
    const idHash = sha256(id);
    const row = this.repo.getSession(idHash, this.now());
    if (!row) return null;
    return { user: { name: row.username, role: row.role }, csrf: row.csrf, sessionIdHash: idHash };
  }

  /** Returns the id_token (for OIDC RP-initiated logout) before destroying the session. */
  destroy(c: Context): string | undefined {
    const id = getCookie(c, SESSION_COOKIE);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    if (!id) return undefined;
    const idHash = sha256(id);
    const row = this.repo.getSession(idHash, this.now());
    this.repo.deleteSession(idHash);
    if (!row?.idToken) return undefined;
    try {
      return this.cookieBox.open(row.idToken, "id-token");
    } catch {
      return undefined;
    }
  }

  /** Stateless CSRF token for modes without sessions (proxy, none). */
  csrfFor(subject: string): string {
    return createHmac("sha256", this.#csrfKey).update(subject).digest("base64url");
  }
}
