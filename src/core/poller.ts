import type { DeviceRow } from "../db/repo.js";
import { getProvider } from "../providers/registry.js";
import { Alerts } from "./alerts.js";
import type { AppContext } from "./context.js";
import { createLimiter, type Limiter } from "./limit.js";

/**
 * Polls every enabled device on an interval with a per-request timeout and a
 * bounded number of devices in flight. Each device is independent: a slow or
 * offline one only occupies its own slot, and a device whose previous poll is
 * still running is skipped rather than queued twice.
 */
export class Poller {
  readonly #inFlight = new Set<number>();
  readonly #limit: Limiter;
  readonly alerts: Alerts;
  #timer: NodeJS.Timeout | undefined;
  #stopped = true;

  constructor(
    private readonly ctx: AppContext,
    alerts?: Alerts,
  ) {
    this.#limit = createLimiter(ctx.config.poll.concurrency);
    this.alerts = alerts ?? new Alerts(ctx);
  }

  start(): void {
    this.#stopped = false;
    void this.#loop();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  async #loop(): Promise<void> {
    if (this.#stopped) return;
    const started = Date.now();
    // Don't await the whole cycle: slow devices keep polling in the background.
    const cycle = this.pollAll();
    const interval = this.ctx.settings.get().pollIntervalSeconds * 1000;
    await Promise.race([cycle, new Promise((r) => setTimeout(r, interval))]);
    if (this.#stopped) return;
    const wait = Math.max(0, interval - (Date.now() - started));
    this.#timer = setTimeout(() => void this.#loop(), wait);
  }

  /** Polls all enabled devices; resolves when every started poll has settled. */
  async pollAll(): Promise<void> {
    const devices = this.ctx.repo.listDevices({ enabledOnly: true });
    await Promise.all(devices.map((d) => this.pollDevice(d)));
  }

  async pollDevice(device: DeviceRow): Promise<void> {
    if (!device.enabled || this.#inFlight.has(device.id)) return;
    const provider = getProvider(device.provider);
    if (!provider?.implemented) return;
    this.#inFlight.add(device.id);
    try {
      await this.#limit(async () => {
        const conn = this.ctx.repo.connectionFor(device.id);
        if (!conn) return;
        const prev = this.ctx.repo.getState(device.id);
        const result = await provider.poll(conn, { timeoutMs: this.ctx.config.poll.timeoutMs });
        const at = this.ctx.now();
        // The device may have been deleted or disabled while we waited.
        const still = this.ctx.repo.getDevice(device.id);
        if (!still?.enabled) return;
        const state = result.reachable
          ? this.ctx.repo.recordPollSuccess(
              device.id,
              result.snapshot,
              at,
              result.warnings.join("; ") || undefined,
            )
          : this.ctx.repo.recordPollFailure(device.id, result.error.code, result.error.message, at);
        this.ctx.events.emit("device", { deviceId: device.id });
        if (state.reachable && !prev?.reachable)
          this.ctx.events.emit("online", { deviceId: device.id });
        await this.alerts.check(still, state);
      });
    } catch (err) {
      this.ctx.logger.error("poll failed unexpectedly", {
        deviceId: device.id,
        error: (err as Error).message,
      });
    } finally {
      this.#inFlight.delete(device.id);
    }
  }
}
