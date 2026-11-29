import type { DeviceRow, DeviceStateRow } from "../db/repo.js";
import type { AppContext } from "./context.js";

type AlertEvent = "offline" | "online" | "low_battery";

/**
 * Optional webhook notifications (FEATURE_ALERTS). Fires once per transition:
 * offline for ALERT_OFFLINE_MINUTES, back online after an offline alert, and
 * battery at or below ALERT_LOW_BATTERY_PERCENT while not charging.
 * The payload has both `text` (Slack/Discord/Mattermost style) and structured fields.
 */
export class Alerts {
  readonly #offlineAlerted = new Set<number>();
  readonly #batteryAlerted = new Set<number>();

  constructor(
    private readonly ctx: AppContext,
    private readonly send: (body: unknown) => Promise<void> = (body) => postWebhook(ctx, body),
  ) {}

  async check(device: DeviceRow, state: DeviceStateRow): Promise<void> {
    const { config } = this.ctx;
    if (!config.features.alerts) return;
    const now = this.ctx.now();
    const { offlineMinutes, lowBatteryPercent } = config.alerts;

    if (!state.reachable) {
      const since = state.offlineSince ?? now;
      if (now - since >= offlineMinutes * 60_000 && !this.#offlineAlerted.has(device.id)) {
        this.#offlineAlerted.add(device.id);
        await this.#fire(
          "offline",
          device,
          `${device.name} has been offline for ${Math.round((now - since) / 60_000)} min`,
        );
      }
      return;
    }
    if (this.#offlineAlerted.delete(device.id)) {
      await this.#fire("online", device, `${device.name} is back online`);
    }
    if (state.battery !== null && state.battery !== undefined) {
      const low = state.battery <= lowBatteryPercent && state.charging !== true;
      if (low && !this.#batteryAlerted.has(device.id)) {
        this.#batteryAlerted.add(device.id);
        await this.#fire(
          "low_battery",
          device,
          `${device.name} battery is at ${state.battery}% and not charging`,
        );
      } else if (!low && (state.charging === true || state.battery > lowBatteryPercent + 5)) {
        this.#batteryAlerted.delete(device.id);
      }
    }
  }

  async #fire(event: AlertEvent, device: DeviceRow, message: string): Promise<void> {
    try {
      await this.send({
        event,
        text: message,
        message,
        device: { id: device.id, name: device.name },
        at: new Date(this.ctx.now()).toISOString(),
      });
      this.ctx.logger.info("alert sent", { event, deviceId: device.id });
    } catch (err) {
      // Never log the webhook URL: it often embeds a secret.
      this.ctx.logger.warn("alert webhook failed", { event, error: (err as Error).message });
    }
  }
}

async function postWebhook(ctx: AppContext, body: unknown): Promise<void> {
  const url = ctx.config.alerts.webhookUrl;
  if (!url) return;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`webhook answered HTTP ${res.status}`);
}
