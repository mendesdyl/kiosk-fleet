import { z } from "zod";

/**
 * Capability flags. The UI renders only actions whose capability is true for a
 * device's provider, and the command API rejects the rest. Add new flags here
 * (and map actions to them in capabilities.ts) when a provider brings a new
 * ability.
 */
export const CAPABILITIES = [
  "refresh",
  "home",
  "navigation",
  "loadUrl",
  "blackout",
  "screensaverControl",
  "screensaverDismiss",
  "screenPower",
  "brightness",
  "screenshot",
  "clearCache",
  "clearCookies",
  "status.battery",
  "status.screensaver",
  "status.blackout",
  "status.screenOn",
] as const;

export type Capability = (typeof CAPABILITIES)[number];
export type Capabilities = Readonly<Record<Capability, boolean>>;

export function capabilities(enabled: readonly Capability[]): Capabilities {
  const out = {} as Record<Capability, boolean>;
  for (const c of CAPABILITIES) out[c] = enabled.includes(c);
  return Object.freeze(out);
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use #RRGGBB");

/** Every command a device can receive. Zod-validated at the API and in schedules. */
export const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("refresh") }),
  z.object({ type: z.literal("home") }),
  z.object({ type: z.literal("forward") }),
  z.object({ type: z.literal("backward") }),
  z.object({
    type: z.literal("loadUrl"),
    url: z
      .string()
      .trim()
      .url()
      .refine((u) => /^https?:\/\//i.test(u), "Only http(s) URLs"),
  }),
  z.object({
    type: z.literal("blackout"),
    on: z.boolean(),
    text: z.string().max(200).optional(),
    background: hexColor.optional(),
    foreground: hexColor.optional(),
    icon: z.string().max(100).optional(),
    /** Seconds until the device clears the blackout by itself. */
    expireSeconds: z
      .number()
      .int()
      .positive()
      .max(7 * 86400)
      .optional(),
  }),
  z.object({ type: z.literal("screensaver"), mode: z.enum(["enable", "disable", "dismiss"]) }),
  z.object({ type: z.literal("screenPower"), on: z.boolean() }),
  z.object({ type: z.literal("brightness"), level: z.number().int().min(0).max(100) }),
  z.object({ type: z.literal("clearCache") }),
  z.object({ type: z.literal("clearCookies") }),
]);

export type Action = z.infer<typeof ActionSchema>;
export type ActionType = Action["type"];

/** Normalised device status. Fields a provider cannot report stay undefined. */
export interface DeviceSnapshot {
  battery?: number | null;
  charging?: boolean | null;
  batteryState?: string | null;
  model?: string | null;
  os?: string | null;
  appName?: string | null;
  appVersion?: string | null;
  screensaver?: { disabled: boolean | null; visible: boolean | null } | null;
  blackout?: { visible: boolean } | null;
  screenOn?: boolean | null;
}

export type ProviderErrorCode =
  | "unauthorized"
  | "forbidden"
  | "timeout"
  | "unreachable"
  | "tls"
  | "bad_request"
  | "device_error"
  | "protocol"
  | "unsupported"
  | "not_implemented";

/** Errors that are worth retrying later (device asleep, app backgrounded, network). */
export const RETRYABLE: ReadonlySet<ProviderErrorCode> = new Set(["timeout", "unreachable"]);

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

/** Connection fields every provider receives. `settings` is provider-specific. */
export interface Connection<S = Record<string, unknown>> {
  host: string;
  port: number;
  ssl: boolean;
  verifyTls: boolean;
  token: string;
  settings: S;
}

export interface CallOptions {
  timeoutMs: number;
}

export type PollResult =
  | { reachable: true; snapshot: DeviceSnapshot; warnings: string[] }
  | { reachable: false; error: ProviderError };

export interface ScreenshotResult {
  contentType: string;
  body: Uint8Array;
}

/**
 * A kiosk app's remote-control API, adapted to a common shape.
 * Adding a provider = implementing this interface + registering it in registry.ts.
 */
export interface KioskProvider<S extends Record<string, unknown> = Record<string, unknown>> {
  /** Stable id stored in devices.provider. */
  readonly id: string;
  readonly displayName: string;
  /** e.g. "iOS / iPadOS", "Android". */
  readonly platform: string;
  /** false for documented stubs; they are listed but cannot be selected. */
  readonly implemented: boolean;
  readonly defaultPort: number;
  readonly capabilities: Capabilities;
  /** Validates `settings` (provider-specific extras beyond host/port/ssl/token). */
  readonly settingsSchema: z.ZodType<S>;
  /** Labels for the UI's connection form. */
  readonly tokenLabel: string;
  /** Human hints keyed by action key (e.g. "blackout.on") or "general". */
  readonly notes?: Readonly<Record<string, string>>;

  /** Lightweight full read of device state. Must not throw: returns unreachable instead. */
  poll(conn: Connection<S>, opts: CallOptions): Promise<PollResult>;

  /** Executes an action. Throws ProviderError. Must reject unsupported actions with code "unsupported". */
  execute(conn: Connection<S>, action: Action, opts: CallOptions): Promise<void>;

  /** Only present when capabilities.screenshot is true. */
  screenshot?(conn: Connection<S>, opts: CallOptions): Promise<ScreenshotResult>;
}
