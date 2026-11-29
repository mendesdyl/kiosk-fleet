import { z } from "zod";
import { parseJson, request } from "../http.js";
import {
  type Action,
  type CallOptions,
  type Connection,
  capabilities,
  type DeviceSnapshot,
  type KioskProvider,
  type PollResult,
  ProviderError,
} from "../types.js";

/**
 * Kiosker (iOS / iPadOS) remote API v1.2.
 * Spec: https://swagger.kiosker.io/api/kiosker_1_2_0.json — see docs/api-notes.md.
 *
 * Quirks handled here:
 * - The API only answers while Kiosker is in the foreground. A failed ping is
 *   "unreachable or app not in foreground", never a crash.
 * - The `function` field in responses is unreliable (copy-paste errors in the
 *   spec for screensaver endpoints), so we never read it.
 * - There is no screenshot endpoint and iOS cannot turn the screen off from
 *   software: screenshot and screenPower are false. "Sleep" is a blackout.
 */

const settingsSchema = z.object({}).strict();
type KioskerSettings = z.infer<typeof settingsSchema>;
type Conn = Connection<KioskerSettings>;

interface KioskerResponse {
  error?: boolean;
  reason?: string | null;
  status?: {
    batteryLevel?: number;
    batteryState?: string;
    model?: string;
    osVersion?: string;
    appName?: string;
    appVersion?: string;
  };
  blackout?: { visible?: boolean } | null;
  screensaver?: { disabled?: boolean; visible?: boolean | null } | null;
}

const ERROR_TEXT = {
  401: "Unauthorized: the API token is wrong. Copy the token again from Kiosker → Settings → API.",
  403: "Forbidden: this dashboard's IP is not in Kiosker's API IP filter. Add the dashboard host's IP in Kiosker → Settings → API → IP filter.",
  400: "Bad request: Kiosker rejected the command body.",
} as const;

async function call(
  conn: Conn,
  method: "GET" | "POST",
  path: string,
  opts: CallOptions,
  body?: unknown,
): Promise<KioskerResponse> {
  const res = await request({
    ssl: conn.ssl,
    verifyTls: conn.verifyTls,
    host: conn.host,
    port: conn.port,
    method,
    path: `/api/v1${path}`,
    headers: { authorization: `Bearer ${conn.token}` },
    body: method === "POST" ? (body ?? {}) : undefined,
    timeoutMs: opts.timeoutMs,
  });
  if (res.status === 401) throw new ProviderError("unauthorized", ERROR_TEXT[401], 401);
  if (res.status === 403) throw new ProviderError("forbidden", ERROR_TEXT[403], 403);
  if (res.status === 400) throw new ProviderError("bad_request", ERROR_TEXT[400], 400);
  if (res.status === 404) {
    throw new ProviderError("protocol", `Kiosker does not know ${path} (old app version?)`, 404);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderError("device_error", `Kiosker answered HTTP ${res.status}`, res.status);
  }
  const json = parseJson(res.body) as KioskerResponse | undefined;
  if (json && typeof json === "object" && json.error === true) {
    throw new ProviderError(
      "device_error",
      `Kiosker error: ${json.reason ?? "unknown"}`,
      res.status,
    );
  }
  return json ?? {};
}

function parseBatteryState(s: string | undefined): {
  charging: boolean | null;
  label: string | null;
} {
  if (!s) return { charging: null, label: null };
  const v = s.toLowerCase();
  if (v.includes("not charging") || v.includes("unplugged")) return { charging: false, label: s };
  if (v.includes("charging") || v.includes("full")) return { charging: true, label: s };
  return { charging: null, label: s };
}

async function poll(conn: Conn, opts: CallOptions): Promise<PollResult> {
  try {
    await call(conn, "GET", "/ping", opts);
  } catch (err) {
    const e = err instanceof ProviderError ? err : new ProviderError("unreachable", String(err));
    if (e.code === "timeout" || e.code === "unreachable") {
      return {
        reachable: false,
        error: new ProviderError(e.code, `Unreachable or Kiosker not in foreground (${e.message})`),
      };
    }
    return { reachable: false, error: e };
  }
  const warnings: string[] = [];
  const snapshot: DeviceSnapshot = {};
  const [status, ss, bo] = await Promise.allSettled([
    call(conn, "GET", "/status", opts),
    call(conn, "GET", "/screensaver/state", opts),
    call(conn, "GET", "/blackout/state", opts),
  ]);
  if (status.status === "fulfilled") {
    const s = status.value.status ?? {};
    const b = parseBatteryState(s.batteryState);
    snapshot.battery = typeof s.batteryLevel === "number" ? Math.round(s.batteryLevel) : null;
    snapshot.charging = b.charging;
    snapshot.batteryState = b.label;
    snapshot.model = s.model ?? null;
    snapshot.os = s.osVersion ? `iPadOS/iOS ${s.osVersion}` : null;
    snapshot.appName = s.appName ?? null;
    snapshot.appVersion = s.appVersion ?? null;
  } else warnings.push(`status: ${(status.reason as Error).message}`);
  if (ss.status === "fulfilled") {
    const v = ss.value.screensaver;
    snapshot.screensaver = v
      ? {
          disabled: typeof v.disabled === "boolean" ? v.disabled : null,
          visible: v.visible ?? null,
        }
      : null;
  } else warnings.push(`screensaver: ${(ss.reason as Error).message}`);
  if (bo.status === "fulfilled") {
    const v = bo.value.blackout;
    snapshot.blackout = { visible: v?.visible === true };
  } else warnings.push(`blackout: ${(bo.reason as Error).message}`);
  return { reachable: true, snapshot, warnings };
}

async function execute(conn: Conn, action: Action, opts: CallOptions): Promise<void> {
  switch (action.type) {
    case "refresh":
      await call(conn, "POST", "/navigate/refresh", opts);
      return;
    case "home":
      await call(conn, "POST", "/navigate/home", opts);
      return;
    case "forward":
      await call(conn, "POST", "/navigate/forward", opts);
      return;
    case "backward":
      await call(conn, "POST", "/navigate/backward", opts);
      return;
    case "loadUrl":
      await call(conn, "POST", "/navigate/url", opts, { url: action.url });
      return;
    case "blackout": {
      const body: Record<string, unknown> = { visible: action.on };
      if (action.on) {
        if (action.text !== undefined) body.text = action.text;
        if (action.background !== undefined) body.background = action.background;
        if (action.foreground !== undefined) body.foreground = action.foreground;
        if (action.icon !== undefined) body.icon = action.icon;
        if (action.expireSeconds !== undefined) body.expire = action.expireSeconds;
      }
      await call(conn, "POST", "/blackout", opts, body);
      return;
    }
    case "screensaver":
      if (action.mode === "dismiss") await call(conn, "POST", "/screensaver/interact", opts);
      else
        await call(conn, "POST", "/screensaver/state", opts, {
          disabled: action.mode === "disable",
        });
      return;
    case "clearCache":
      await call(conn, "POST", "/clear/cache", opts);
      return;
    case "clearCookies":
      await call(conn, "POST", "/clear/cookies", opts);
      return;
    case "screenPower":
    case "brightness":
      throw new ProviderError(
        "unsupported",
        action.type === "screenPower"
          ? "iOS cannot turn the screen off from an app. Use blackout instead."
          : "Kiosker has no brightness control API.",
      );
  }
}

export const kioskerProvider: KioskProvider<KioskerSettings> = {
  id: "kiosker",
  displayName: "Kiosker",
  platform: "iOS / iPadOS",
  implemented: true,
  defaultPort: 8081,
  tokenLabel: "API token (Kiosker → Settings → API)",
  settingsSchema,
  capabilities: capabilities([
    "refresh",
    "home",
    "navigation",
    "loadUrl",
    "blackout",
    "screensaverControl",
    "screensaverDismiss",
    "clearCache",
    "clearCookies",
    "status.battery",
    "status.screensaver",
    "status.blackout",
  ]),
  notes: {
    general:
      "Kiosker only answers while it is in the foreground. Offline means unreachable or the app is in the background.",
    "blackout.on": "iOS cannot sleep the screen from software; blackout covers it instead.",
  },
  poll,
  execute,
};
