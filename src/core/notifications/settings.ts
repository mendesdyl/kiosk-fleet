import type { Config } from "../../config/env.js";
import type { SecretBox } from "../../crypto/secretbox.js";
import type { Repo } from "../../db/repo.js";

export type NtfyAuth = "none" | "basic" | "token";

export const NOTIFY_EVENTS = [
  "down",
  "authError",
  "online",
  "lowBattery",
  "scheduleFailed",
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export const NOTIFY_EVENT_LABELS: Record<NotifyEvent, string> = {
  down: "Kiosk down (unreachable)",
  authError: "Kiosk rejects the dashboard (401/403: token changed, IP filter)",
  online: "Kiosk back online (after a down message)",
  lowBattery: "Low battery while not charging",
  scheduleFailed: "Scheduled action failed after all retries",
};

/** Admin-editable notification settings (Settings → Notifications). Secrets are not included. */
export interface NotificationSettings {
  events: Record<NotifyEvent, boolean>;
  /** A kiosk counts as down after being unreachable this long. */
  downAfterMinutes: number;
  /** Repeat the down message while a kiosk stays down. 0 = never. */
  reminderHours: number;
  lowBatteryPercent: number;
  /** Hold messages during these hours (default timezone); they go out when quiet hours end. */
  quietHours: { enabled: boolean; start: string; end: string };
  ntfy: { enabled: boolean; serverUrl: string; topic: string; auth: NtfyAuth; username: string };
  webhook: { enabled: boolean };
}

/** Write-only values, encrypted at rest with a key derived from SECRET_KEY. */
export type NotificationSecret = "ntfyPassword" | "ntfyToken" | "webhookUrl";

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  events: { down: true, authError: true, online: true, lowBattery: true, scheduleFailed: true },
  downAfterMinutes: 10,
  reminderHours: 24,
  lowBatteryPercent: 20,
  quietHours: { enabled: false, start: "22:00", end: "07:00" },
  ntfy: { enabled: false, serverUrl: "https://ntfy.sh", topic: "", auth: "none", username: "" },
  webhook: { enabled: false },
};

const KEY = "notifications";
const secretKey = (name: NotificationSecret) => `notifications.secret.${name}`;

function merge(stored: Partial<NotificationSettings>): NotificationSettings {
  const d = DEFAULT_NOTIFICATION_SETTINGS;
  return {
    ...d,
    ...stored,
    events: { ...d.events, ...(stored.events ?? {}) },
    quietHours: { ...d.quietHours, ...(stored.quietHours ?? {}) },
    ntfy: { ...d.ntfy, ...(stored.ntfy ?? {}) },
    webhook: { ...d.webhook, ...(stored.webhook ?? {}) },
  };
}

export class NotificationStore {
  constructor(
    private readonly repo: Repo,
    private readonly box: SecretBox,
  ) {}

  get(): NotificationSettings {
    const raw = this.repo.getSetting(KEY);
    if (!raw) return merge({});
    try {
      return merge(JSON.parse(raw) as Partial<NotificationSettings>);
    } catch {
      return merge({});
    }
  }

  /** True once an admin (or the v0.1.x import) has saved notification settings. */
  isConfigured(): boolean {
    return this.repo.getSetting(KEY) !== undefined;
  }

  set(values: NotificationSettings): void {
    this.repo.setSetting(KEY, JSON.stringify(values));
  }

  getSecret(name: NotificationSecret): string | undefined {
    const sealed = this.repo.getSetting(secretKey(name));
    if (!sealed) return undefined;
    try {
      return this.box.open(sealed, secretKey(name));
    } catch {
      return undefined;
    }
  }

  hasSecret(name: NotificationSecret): boolean {
    return Boolean(this.repo.getSetting(secretKey(name)));
  }

  /** Store a secret; an empty string removes it. */
  setSecret(name: NotificationSecret, value: string): void {
    this.repo.setSetting(secretKey(name), value ? this.box.seal(value, secretKey(name)) : "");
  }

  /** One-time import of the v0.1.x FEATURE_ALERTS / ALERT_* environment variables. */
  importLegacy(config: Config): boolean {
    const legacy = config.legacyAlerts;
    if (!legacy || this.isConfigured()) return false;
    const s = merge({});
    s.webhook.enabled = legacy.enabled;
    s.downAfterMinutes = legacy.offlineMinutes;
    s.lowBatteryPercent = legacy.lowBatteryPercent;
    // v0.1.x had no reminders and no auth-error or schedule events.
    s.reminderHours = 0;
    s.events.authError = false;
    s.events.scheduleFailed = false;
    this.setSecret("webhookUrl", legacy.webhookUrl);
    this.set(s);
    return true;
  }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;

/** Parsed form values plus validation problems. Blank secrets mean "keep the saved one". */
export function parseNotificationForm(
  raw: Record<string, unknown>,
  current: NotificationSettings,
): {
  values: NotificationSettings;
  secrets: Partial<Record<NotificationSecret, string>>;
  errors: string[];
} {
  const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string).trim() : "");
  const on = (k: string) => raw[k] === "true" || raw[k] === "on";
  const num = (k: string) => Number(str(k));
  const errors: string[] = [];

  const events = Object.fromEntries(NOTIFY_EVENTS.map((e) => [e, on(`event_${e}`)])) as Record<
    NotifyEvent,
    boolean
  >;
  const auth = (["none", "basic", "token"] as const).find((a) => a === str("ntfyAuth")) ?? "none";
  const values: NotificationSettings = {
    events,
    downAfterMinutes: num("downAfterMinutes"),
    reminderHours: num("reminderHours"),
    lowBatteryPercent: num("lowBatteryPercent"),
    quietHours: { enabled: on("quietEnabled"), start: str("quietStart"), end: str("quietEnd") },
    ntfy: {
      enabled: on("ntfyEnabled"),
      serverUrl: str("ntfyServerUrl").replace(/\/+$/, "") || current.ntfy.serverUrl,
      topic: str("ntfyTopic"),
      auth,
      username: auth === "basic" ? str("ntfyUsername") : "",
    },
    webhook: { enabled: on("webhookEnabled") },
  };

  const { downAfterMinutes: down, reminderHours: rem, lowBatteryPercent: bat } = values;
  if (!Number.isInteger(down) || down < 1 || down > 1440)
    errors.push("Down after must be 1–1440 minutes");
  if (!Number.isInteger(rem) || rem < 0 || rem > 720)
    errors.push("Reminder interval must be 0–720 hours (0 = no reminders)");
  if (!Number.isInteger(bat) || bat < 1 || bat > 99)
    errors.push("Low battery threshold must be 1–99%");
  if (values.quietHours.enabled) {
    if (!HHMM.test(values.quietHours.start) || !HHMM.test(values.quietHours.end))
      errors.push("Quiet hours need start and end times as HH:MM");
    else if (values.quietHours.start === values.quietHours.end)
      errors.push("Quiet hours start and end must differ");
  }
  if (!HHMM.test(values.quietHours.start)) values.quietHours.start = current.quietHours.start;
  if (!HHMM.test(values.quietHours.end)) values.quietHours.end = current.quietHours.end;

  const secrets: Partial<Record<NotificationSecret, string>> = {};
  const ntfyPassword = typeof raw.ntfyPassword === "string" ? raw.ntfyPassword : "";
  const ntfyToken = str("ntfyToken");
  const webhookUrl = str("webhookUrl");
  if (ntfyPassword) secrets.ntfyPassword = ntfyPassword;
  if (ntfyToken) secrets.ntfyToken = ntfyToken;
  if (webhookUrl) secrets.webhookUrl = webhookUrl;

  if (values.ntfy.enabled || values.ntfy.topic) {
    if (!isHttpUrl(values.ntfy.serverUrl)) errors.push("ntfy server must be an http(s) URL");
    if (!TOPIC.test(values.ntfy.topic))
      errors.push("ntfy topic must be 1–64 letters, digits, - or _");
    if (auth === "basic" && !values.ntfy.username) errors.push("ntfy username is required");
  }
  if (webhookUrl && !isHttpUrl(webhookUrl)) errors.push("Webhook URL must be an http(s) URL");
  return { values, secrets, errors };
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}
