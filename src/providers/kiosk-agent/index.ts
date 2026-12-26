import { z } from "zod";
import { mapNetworkError, parseJson, request } from "../http.js";
import {
  type Action,
  type CallOptions,
  type Connection,
  capabilities,
  type KioskProvider,
  type PollResult,
  ProviderError,
  type ProviderErrorCode,
  type ScreenshotResult,
} from "../types.js";

/**
 * The Linux kiosk agent in this repository (agent/). API: see
 * docs/superpowers/specs/2026-12-25-linux-kiosk-agent-design.md.
 */

const settingsSchema = z.object({}).strict();
type KioskAgentSettings = z.infer<typeof settingsSchema>;
type Conn = Connection<KioskAgentSettings>;

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

const statusSchema = z.object({
  model: z.string().nullable(),
  os: z.string().nullable(),
  battery: z.object({
    level: z.number().int().min(0).max(100).nullable(),
    charging: z.boolean().nullable(),
    state: z.string().nullable(),
  }),
  agentVersion: z.string(),
  blackout: z.object({ visible: z.boolean() }),
  browser: z.enum(["up", "down"]),
});

const commandSchema = z.object({ ok: z.literal(true) });

const BAD_TOKEN =
  "Unauthorized: the agent token is wrong. Copy the token the installer printed, or read it from /etc/kiosk-agent/config.json on the tablet.";
const NOT_THE_AGENT =
  "The answer was not from a compatible Kiosk Agent. Check the host and port, and update the agent on the tablet.";

const deviceError = (status: number) =>
  status === 503
    ? "The browser on the tablet is not running. Wait a minute and try again; if it stays down, restart the tablet."
    : `The agent could not do this (HTTP ${status}). Try again; if it keeps failing, check the agent's log on the tablet.`;

const HTTP_ERRORS: Record<number, [ProviderErrorCode, string]> = {
  400: ["bad_request", "The agent rejected the command. Update the agent on the tablet."],
  401: ["unauthorized", BAD_TOKEN],
  404: ["protocol", NOT_THE_AGENT],
  422: ["unsupported", "The agent does not support this action."],
};

async function call(
  conn: Conn,
  method: "GET" | "POST",
  path: string,
  opts: CallOptions,
  extra: { body?: unknown; maxBytes?: number } = {},
) {
  const res = await request({
    ssl: conn.ssl,
    verifyTls: conn.verifyTls,
    host: conn.host,
    port: conn.port,
    method,
    path: `/v1${path}`,
    headers: { authorization: `Bearer ${conn.token}` },
    timeoutMs: opts.timeoutMs,
    ...extra,
  }).catch((err: NodeJS.ErrnoException) => {
    // Node refuses to send a header with a line break or other odd character in it.
    if (err.code === "ERR_INVALID_CHAR") throw new ProviderError("unauthorized", BAD_TOKEN);
    const e = mapNetworkError(err);
    if (!e.retryable) throw e;
    throw new ProviderError(
      e.code,
      `Cannot reach the agent. Check that the tablet is powered on and connected to Tailscale, and check the host and port (${e.message}).`,
    );
  });
  if (res.status !== 200) {
    const [code, message] = HTTP_ERRORS[res.status] ?? ["device_error", deviceError(res.status)];
    throw new ProviderError(code, message, res.status);
  }
  return res;
}

function read<T>(schema: z.ZodType<T>, body: Buffer): T {
  const parsed = schema.safeParse(parseJson(body));
  if (!parsed.success) throw new ProviderError("protocol", NOT_THE_AGENT);
  return parsed.data;
}

async function poll(conn: Conn, opts: CallOptions): Promise<PollResult> {
  try {
    const s = read(statusSchema, (await call(conn, "GET", "/status", opts)).body);
    return {
      reachable: true,
      snapshot: {
        battery: s.battery.level,
        charging: s.battery.charging,
        batteryState: s.battery.state,
        model: s.model,
        os: s.os,
        appName: "Kiosk Agent",
        appVersion: s.agentVersion,
        blackout: s.blackout,
      },
      warnings:
        s.browser === "down" ? ["Browser is not running; the tablet is restarting it."] : [],
    };
  } catch (err) {
    return { reachable: false, error: mapNetworkError(err) };
  }
}

async function execute(conn: Conn, action: Action, opts: CallOptions): Promise<void> {
  switch (action.type) {
    case "screensaver":
    case "screenPower":
    case "brightness":
      throw new ProviderError(
        "unsupported",
        action.type === "screenPower"
          ? "The Kiosk Agent cannot turn the screen off. Use blackout instead."
          : `The Kiosk Agent has no ${action.type} control.`,
      );
    default: {
      const res = await call(conn, "POST", "/command", opts, { body: action });
      read(commandSchema, res.body);
    }
  }
}

async function screenshot(conn: Conn, opts: CallOptions): Promise<ScreenshotResult> {
  const res = await call(conn, "GET", "/screenshot", opts, { maxBytes: MAX_SCREENSHOT_BYTES });
  // The dashboard serves this from its own origin, so only an image may pass.
  if (res.headers["content-type"] !== "image/jpeg") {
    throw new ProviderError("protocol", NOT_THE_AGENT);
  }
  return { contentType: "image/jpeg", body: res.body };
}

export const kioskAgentProvider: KioskProvider<KioskAgentSettings> = {
  id: "kiosk-agent",
  displayName: "Kiosk Agent",
  platform: "Linux",
  implemented: true,
  defaultPort: 8090,
  tokenLabel: "Agent token (printed by the installer)",
  settingsSchema,
  capabilities: capabilities([
    "refresh",
    "home",
    "navigation",
    "loadUrl",
    "blackout",
    "screenshot",
    "clearCache",
    "clearCookies",
    "status.battery",
    "status.blackout",
  ]),
  notes: {
    general: 'The agent listens on port 8090 over plain HTTP: leave "Use HTTPS" unchecked.',
    "blackout.on": "Blackout covers the page; the backlight stays on.",
  },
  poll,
  execute,
  screenshot,
};
