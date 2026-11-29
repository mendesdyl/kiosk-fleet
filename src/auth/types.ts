import type { Context, Hono } from "hono";

export type Role = "admin" | "viewer";

export interface User {
  name: string;
  role: Role;
}

export interface Identity {
  user: User;
  /** CSRF token bound to this identity. */
  csrf: string;
  /** Session id hash, when the mode uses server-side sessions. */
  sessionIdHash?: string;
}

export type AppEnv = {
  Variables: {
    identity: Identity | null;
    nonce: string;
  };
};

export interface AuthStrategy {
  readonly mode: "oidc" | "proxy" | "password" | "none";
  /** Resolves who is calling, or null. Must never throw for bad input. */
  identify(c: Context<AppEnv>): Promise<Identity | null>;
  /** Where to send an unauthenticated browser. null → plain 401 page. */
  loginPath: string | null;
  /** Mounts /login, /auth/*, /logout as needed. */
  mount(app: Hono<AppEnv>): void;
}

/**
 * Maps IdP / proxy groups onto roles.
 * - No admin or viewer group configured → every authenticated user is admin.
 * - Otherwise: admin group → admin; viewer group → viewer; anyone else → denied (null).
 */
export function roleFromGroups(
  groups: readonly string[],
  cfg: { adminGroup?: string | undefined; viewerGroup?: string | undefined },
): Role | null {
  if (!cfg.adminGroup && !cfg.viewerGroup) return "admin";
  if (cfg.adminGroup && groups.includes(cfg.adminGroup)) return "admin";
  if (cfg.viewerGroup && groups.includes(cfg.viewerGroup)) return "viewer";
  return null;
}
