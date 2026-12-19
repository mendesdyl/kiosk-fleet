import { BlockList, isIP } from "node:net";
import { z } from "zod";
import { parsePasswordHash } from "../crypto/password.js";
import { parseSecretKey, WeakSecretError } from "../crypto/secret-key.js";

export type AuthMode = "oidc" | "proxy" | "password" | "none";

export interface FeatureFlags {
  schedules: boolean;
  bulkActions: boolean;
  loadUrl: boolean;
  clearData: boolean;
  preview: boolean;
  activityLog: boolean;
  /** Notifications section on the Settings page, and sending ntfy/webhook messages. */
  notifications: boolean;
}

export interface Config {
  host: string;
  port: number;
  publicUrl: string | undefined;
  databasePath: string;
  secretKey: Buffer;
  logLevel: "debug" | "info" | "warn" | "error";
  defaultTimezone: string;
  readOnly: boolean;
  features: FeatureFlags;
  /** Reverse proxies whose X-Forwarded-For / identity headers we believe. */
  trustedProxies: { list: BlockList; entries: string[] } | undefined;
  auth: {
    mode: AuthMode;
    sessionTtlHours: number;
    cookieSecure: boolean;
    oidc?: {
      issuer: string;
      clientId: string;
      clientSecret: string;
      scopes: string;
      groupsClaim: string;
      adminGroup?: string;
      viewerGroup?: string;
    };
    proxy?: {
      userHeader: string;
      groupsHeader: string;
      groupsSeparator: string;
      adminGroup?: string;
      viewerGroup?: string;
    };
    password?: { hash: string };
    noneAcknowledged: boolean;
  };
  poll: { intervalSeconds: number; timeoutMs: number; concurrency: number };
  schedule: {
    retryAttempts: number;
    retryBaseSeconds: number;
    blackoutGraceMinutes: number;
    blackoutLeaseMaxHours: number;
    tickSeconds: number;
  };
  activityRetentionDays: number;
  /**
   * v0.1.x alert settings (FEATURE_ALERTS / ALERT_*). Only read once, to import
   * them into the Settings page's notification settings on first start.
   */
  legacyAlerts?: {
    enabled: boolean;
    webhookUrl: string;
    offlineMinutes: number;
    lowBatteryPercent: number;
  };
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join("\n  - ")}`);
  }
}

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off", ""]);

function bool(name: string, def: boolean) {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return def;
      const s = v.trim().toLowerCase();
      if (TRUE.has(s)) return true;
      if (FALSE.has(s)) return s === "" ? def : false;
      ctx.addIssue({ code: "custom", message: `${name} must be true or false (got "${v}")` });
      return def;
    });
}

function int(name: string, def: number, min: number, max: number) {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: "custom", message: `${name} must be an integer ${min}..${max}` });
        return def;
      }
      return n;
    });
}

const opt = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const EnvSchema = z.object({
  HOST: opt,
  PORT: int("PORT", 3000, 1, 65535),
  PUBLIC_URL: opt,
  DATABASE_PATH: opt,
  SECRET_KEY: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).optional(),
  TZ: opt,
  READ_ONLY: bool("READ_ONLY", false),

  AUTH_MODE: opt,
  SESSION_TTL_HOURS: int("SESSION_TTL_HOURS", 168, 1, 24 * 90),
  COOKIE_SECURE: opt,

  OIDC_ISSUER: opt,
  OIDC_CLIENT_ID: opt,
  OIDC_CLIENT_SECRET: opt,
  OIDC_SCOPES: opt,
  OIDC_GROUPS_CLAIM: opt,
  OIDC_ADMIN_GROUP: opt,
  OIDC_VIEWER_GROUP: opt,

  PROXY_USER_HEADER: opt,
  PROXY_GROUPS_HEADER: opt,
  PROXY_GROUPS_SEPARATOR: z.string().optional(),
  PROXY_ADMIN_GROUP: opt,
  PROXY_VIEWER_GROUP: opt,
  TRUSTED_PROXY_IPS: opt,

  ADMIN_PASSWORD_HASH: opt,
  I_UNDERSTAND_AUTH_IS_DISABLED: bool("I_UNDERSTAND_AUTH_IS_DISABLED", false),

  FEATURE_SCHEDULES: bool("FEATURE_SCHEDULES", true),
  FEATURE_BULK_ACTIONS: bool("FEATURE_BULK_ACTIONS", true),
  FEATURE_LOAD_URL: bool("FEATURE_LOAD_URL", true),
  FEATURE_CLEAR_DATA: bool("FEATURE_CLEAR_DATA", true),
  FEATURE_PREVIEW: bool("FEATURE_PREVIEW", true),
  FEATURE_ACTIVITY_LOG: bool("FEATURE_ACTIVITY_LOG", true),
  FEATURE_NOTIFICATIONS: bool("FEATURE_NOTIFICATIONS", true),
  // v0.1.x alerts: imported once into the notification settings, then ignored.
  FEATURE_ALERTS: bool("FEATURE_ALERTS", false),

  POLL_INTERVAL_SECONDS: int("POLL_INTERVAL_SECONDS", 30, 5, 3600),
  POLL_TIMEOUT_MS: int("POLL_TIMEOUT_MS", 5000, 500, 60_000),
  POLL_CONCURRENCY: int("POLL_CONCURRENCY", 8, 1, 64),

  SCHEDULE_RETRY_ATTEMPTS: int("SCHEDULE_RETRY_ATTEMPTS", 5, 1, 20),
  SCHEDULE_RETRY_BASE_SECONDS: int("SCHEDULE_RETRY_BASE_SECONDS", 60, 5, 3600),
  BLACKOUT_GRACE_MINUTES: int("BLACKOUT_GRACE_MINUTES", 5, 1, 120),
  BLACKOUT_LEASE_MAX_HOURS: int("BLACKOUT_LEASE_MAX_HOURS", 12, 1, 72),
  SCHEDULER_TICK_SECONDS: int("SCHEDULER_TICK_SECONDS", 20, 1, 60),

  ACTIVITY_RETENTION_DAYS: int("ACTIVITY_RETENTION_DAYS", 30, 1, 3650),

  ALERT_WEBHOOK_URL: opt,
  ALERT_OFFLINE_MINUTES: int("ALERT_OFFLINE_MINUTES", 10, 1, 24 * 60),
  ALERT_LOW_BATTERY_PERCENT: int("ALERT_LOW_BATTERY_PERCENT", 20, 1, 99),
});

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host) || /^127\.\d+\.\d+\.\d+$/.test(host);
}

export function parseTrustedProxies(raw: string): { list: BlockList; entries: string[] } {
  const list = new BlockList();
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error("TRUSTED_PROXY_IPS is empty");
  for (const e of entries) {
    const [addr, prefixStr] = e.split("/");
    const fam = addr ? isIP(addr) : 0;
    if (!addr || fam === 0) throw new Error(`TRUSTED_PROXY_IPS: "${e}" is not an IP or CIDR`);
    const type = fam === 6 ? "ipv6" : "ipv4";
    if (prefixStr === undefined) {
      list.addAddress(addr, type);
    } else {
      const prefix = Number(prefixStr);
      const max = fam === 6 ? 128 : 32;
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
        throw new Error(`TRUSTED_PROXY_IPS: "${e}" has an invalid prefix`);
      }
      list.addSubnet(addr, prefix, type);
    }
  }
  return { list, entries };
}

function systemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses and validates the environment. Pure: takes the env object, returns a
 * Config or throws ConfigError listing every problem at once. Startup refuses
 * to continue on any problem, including unsafe auth configurations.
 */
export function loadConfig(env: Record<string, string | undefined>): {
  config: Config;
  warnings: string[];
} {
  const problems: string[] = [];
  const warnings: string[] = [];
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => i.message || `${i.path.join(".")}: invalid`),
    );
  }
  const e = parsed.data;

  let secretKey: Buffer = Buffer.alloc(0);
  try {
    secretKey = parseSecretKey(e.SECRET_KEY);
  } catch (err) {
    problems.push(err instanceof WeakSecretError ? err.message : "SECRET_KEY is invalid");
  }

  const mode = (e.AUTH_MODE ?? "oidc").toLowerCase();
  if (!["oidc", "proxy", "password", "none"].includes(mode)) {
    problems.push(`AUTH_MODE must be one of oidc, proxy, password, none (got "${e.AUTH_MODE}")`);
  }
  const authMode = mode as AuthMode;
  const host = e.HOST ?? (authMode === "none" ? "127.0.0.1" : "0.0.0.0");

  let publicUrl = e.PUBLIC_URL;
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
      publicUrl = u.origin + u.pathname.replace(/\/+$/, "");
    } catch {
      problems.push(`PUBLIC_URL must be an absolute http(s) URL (got "${publicUrl}")`);
    }
  }

  let cookieSecure = publicUrl ? publicUrl.startsWith("https://") : false;
  if (e.COOKIE_SECURE !== undefined) {
    const s = e.COOKIE_SECURE.toLowerCase();
    if (TRUE.has(s)) cookieSecure = true;
    else if (FALSE.has(s)) cookieSecure = false;
    else problems.push("COOKIE_SECURE must be true or false");
  }

  const auth: Config["auth"] = {
    mode: authMode,
    sessionTtlHours: e.SESSION_TTL_HOURS,
    cookieSecure,
    noneAcknowledged: e.I_UNDERSTAND_AUTH_IS_DISABLED,
  };

  if (authMode === "oidc") {
    for (const k of [
      "OIDC_ISSUER",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "PUBLIC_URL",
    ] as const) {
      if (!e[k]) problems.push(`AUTH_MODE=oidc requires ${k}`);
    }
    if (e.OIDC_ISSUER) {
      try {
        new URL(e.OIDC_ISSUER);
      } catch {
        problems.push("OIDC_ISSUER must be a URL");
      }
    }
    auth.oidc = {
      issuer: e.OIDC_ISSUER ?? "",
      clientId: e.OIDC_CLIENT_ID ?? "",
      clientSecret: e.OIDC_CLIENT_SECRET ?? "",
      scopes: e.OIDC_SCOPES ?? "openid profile email",
      groupsClaim: e.OIDC_GROUPS_CLAIM ?? "groups",
      ...(e.OIDC_ADMIN_GROUP ? { adminGroup: e.OIDC_ADMIN_GROUP } : {}),
      ...(e.OIDC_VIEWER_GROUP ? { viewerGroup: e.OIDC_VIEWER_GROUP } : {}),
    };
    if (publicUrl && !cookieSecure) {
      warnings.push("PUBLIC_URL is not https: session cookies will not be marked Secure.");
    }
  }

  let trustedProxies: Config["trustedProxies"];
  if (e.TRUSTED_PROXY_IPS) {
    try {
      trustedProxies = parseTrustedProxies(e.TRUSTED_PROXY_IPS);
      if (trustedProxies.entries.some((x) => x === "0.0.0.0/0" || x === "::/0")) {
        problems.push("TRUSTED_PROXY_IPS must not trust every address (0.0.0.0/0 or ::/0)");
      }
    } catch (err) {
      problems.push((err as Error).message);
    }
  }

  if (authMode === "proxy") {
    if (!e.TRUSTED_PROXY_IPS) {
      problems.push(
        "AUTH_MODE=proxy refuses to start without TRUSTED_PROXY_IPS (the IPs/CIDRs of your reverse proxy). Identity headers from any other source are ignored.",
      );
    }
    auth.proxy = {
      userHeader: (e.PROXY_USER_HEADER ?? "X-authentik-username").toLowerCase(),
      groupsHeader: (e.PROXY_GROUPS_HEADER ?? "X-authentik-groups").toLowerCase(),
      groupsSeparator: e.PROXY_GROUPS_SEPARATOR ?? "|",
      ...(e.PROXY_ADMIN_GROUP ? { adminGroup: e.PROXY_ADMIN_GROUP } : {}),
      ...(e.PROXY_VIEWER_GROUP ? { viewerGroup: e.PROXY_VIEWER_GROUP } : {}),
    };
  }

  if (authMode === "password") {
    if (!e.ADMIN_PASSWORD_HASH) {
      problems.push(
        "AUTH_MODE=password requires ADMIN_PASSWORD_HASH (generate with: pnpm run hash-password)",
      );
    } else {
      try {
        parsePasswordHash(e.ADMIN_PASSWORD_HASH);
        auth.password = { hash: e.ADMIN_PASSWORD_HASH };
      } catch (err) {
        problems.push((err as Error).message);
      }
    }
  }

  if (authMode === "none") {
    if (!isLoopbackHost(host) && !e.I_UNDERSTAND_AUTH_IS_DISABLED) {
      problems.push(
        `AUTH_MODE=none refuses to start when bound to "${host}". Bind HOST=127.0.0.1, or set I_UNDERSTAND_AUTH_IS_DISABLED=true if something else protects this server.`,
      );
    }
    warnings.push(
      "AUTH IS DISABLED (AUTH_MODE=none). Anyone who can reach this port can control every kiosk.",
    );
  }

  const tz = e.TZ ?? systemTimezone();
  if (!isValidTimezone(tz)) problems.push(`TZ "${tz}" is not a valid IANA timezone`);

  const features: FeatureFlags = {
    schedules: e.FEATURE_SCHEDULES,
    bulkActions: e.FEATURE_BULK_ACTIONS,
    loadUrl: e.FEATURE_LOAD_URL,
    clearData: e.FEATURE_CLEAR_DATA,
    preview: e.FEATURE_PREVIEW,
    activityLog: e.FEATURE_ACTIVITY_LOG,
    notifications: e.FEATURE_NOTIFICATIONS,
  };
  let legacyAlerts: Config["legacyAlerts"];
  if (e.ALERT_WEBHOOK_URL) {
    try {
      const u = new URL(e.ALERT_WEBHOOK_URL);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      legacyAlerts = {
        enabled: e.FEATURE_ALERTS,
        webhookUrl: e.ALERT_WEBHOOK_URL,
        offlineMinutes: e.ALERT_OFFLINE_MINUTES,
        lowBatteryPercent: e.ALERT_LOW_BATTERY_PERCENT,
      };
      warnings.push(
        "ALERT_WEBHOOK_URL is deprecated: it is imported once into Settings → Notifications; remove it from your environment afterwards",
      );
    } catch {
      problems.push("ALERT_WEBHOOK_URL must be an http(s) URL");
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);

  const config: Config = {
    host,
    port: e.PORT,
    publicUrl,
    databasePath: e.DATABASE_PATH ?? "./data/kiosk-fleet.db",
    secretKey,
    logLevel: e.LOG_LEVEL ?? "info",
    defaultTimezone: tz,
    readOnly: e.READ_ONLY,
    features,
    trustedProxies,
    auth,
    poll: {
      intervalSeconds: e.POLL_INTERVAL_SECONDS,
      timeoutMs: e.POLL_TIMEOUT_MS,
      concurrency: e.POLL_CONCURRENCY,
    },
    schedule: {
      retryAttempts: e.SCHEDULE_RETRY_ATTEMPTS,
      retryBaseSeconds: e.SCHEDULE_RETRY_BASE_SECONDS,
      blackoutGraceMinutes: e.BLACKOUT_GRACE_MINUTES,
      blackoutLeaseMaxHours: e.BLACKOUT_LEASE_MAX_HOURS,
      tickSeconds: e.SCHEDULER_TICK_SECONDS,
    },
    activityRetentionDays: e.ACTIVITY_RETENTION_DAYS,
    ...(legacyAlerts ? { legacyAlerts } : {}),
  };
  return { config, warnings };
}
