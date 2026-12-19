import type { NotificationSecret, NotificationSettings } from "./settings.js";

/** One message as the notifier produces it. */
export interface Notice {
  event: "down" | "authError" | "online" | "lowBattery" | "scheduleFailed" | "test";
  title: string;
  message: string;
  /** 1 (min) – 5 (max), ntfy scale. */
  priority: number;
  /** ntfy tags (emoji short codes are shown as icons). */
  tags: string[];
  device?: { id: number; name: string };
  reminder?: boolean;
}

export type ChannelName = "ntfy" | "webhook";

export interface ChannelResult {
  channel: ChannelName;
  ok: boolean;
  error?: string;
}

const TIMEOUT_MS = 10_000;

/**
 * ntfy: JSON publish to the server root (https://docs.ntfy.sh/publish/#publish-as-json),
 * so titles and device names may contain any characters.
 */
export async function sendNtfy(
  s: NotificationSettings["ntfy"],
  creds: { password?: string; token?: string },
  n: Notice,
): Promise<void> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (s.auth === "basic") {
    headers.authorization = `Basic ${Buffer.from(`${s.username}:${creds.password ?? ""}`).toString("base64")}`;
  } else if (s.auth === "token") {
    headers.authorization = `Bearer ${creds.token ?? ""}`;
  }
  const res = await fetch(`${s.serverUrl}/`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      topic: s.topic,
      title: n.title,
      message: n.message,
      priority: n.priority,
      tags: n.tags,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(httpError("ntfy", res.status));
}

/** Generic webhook: `text` for Slack/Discord/Mattermost-style hooks, plus structured fields. */
export async function sendWebhook(url: string, n: Notice, at: number): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event: n.event,
      title: n.title,
      text: `${n.title}: ${n.message}`,
      message: n.message,
      reminder: n.reminder ?? false,
      device: n.device,
      at: new Date(at).toISOString(),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(httpError("webhook", res.status));
}

function httpError(what: string, status: number): string {
  if (status === 401 || status === 403)
    return `${what} answered HTTP ${status}: check the username/password or token`;
  if (status === 404) return `${what} answered HTTP 404: check the URL or topic`;
  return `${what} answered HTTP ${status}`;
}

/**
 * Sends one notice to every enabled channel. Never throws; never puts URLs or
 * credentials in errors (webhook URLs often embed a secret).
 */
export async function deliver(
  settings: NotificationSettings,
  secret: (name: NotificationSecret) => string | undefined,
  n: Notice,
  at: number,
): Promise<ChannelResult[]> {
  const results: ChannelResult[] = [];
  if (settings.ntfy.enabled && settings.ntfy.topic) {
    try {
      await sendNtfy(
        settings.ntfy,
        { password: secret("ntfyPassword"), token: secret("ntfyToken") },
        n,
      );
      results.push({ channel: "ntfy", ok: true });
    } catch (err) {
      results.push({ channel: "ntfy", ok: false, error: describe(err) });
    }
  }
  const webhookUrl = secret("webhookUrl");
  if (settings.webhook.enabled && webhookUrl) {
    try {
      await sendWebhook(webhookUrl, n, at);
      results.push({ channel: "webhook", ok: true });
    } catch (err) {
      results.push({ channel: "webhook", ok: false, error: describe(err) });
    }
  }
  return results;
}

function describe(err: unknown): string {
  const e = err as Error;
  if (e.name === "TimeoutError") return "timed out";
  // fetch() failures carry the cause (ECONNREFUSED, ENOTFOUND…) but not the URL.
  const cause = (e as { cause?: { code?: string } }).cause?.code;
  return cause ? `cannot connect (${cause})` : e.message;
}
