import type { AppContext } from "./context.js";
import { planTriggers, processRuns, reconcileAll, reconcileDevice } from "./reconcile.js";

/**
 * Drives the reconcile loop (every minute), trigger planning and retries
 * (every SCHEDULER_TICK_SECONDS), housekeeping (hourly), and reacts to devices
 * coming back online by reconciling and retrying them immediately.
 */
export class Scheduler {
  #timer: NodeJS.Timeout | undefined;
  #lastReconcile = 0;
  #lastPrune = 0;
  #running = false;
  #unsubscribe: (() => void) | undefined;

  constructor(private readonly ctx: AppContext) {}

  start(): void {
    this.#unsubscribe = this.ctx.events.on(
      "online",
      ({ deviceId }) => void this.onOnline(deviceId),
    );
    this.#timer = setInterval(() => void this.tick(), this.ctx.config.schedule.tickSeconds * 1000);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#unsubscribe?.();
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const now = this.ctx.now();
      planTriggers(this.ctx);
      await processRuns(this.ctx);
      if (now - this.#lastReconcile >= 60_000) {
        this.#lastReconcile = now;
        await reconcileAll(this.ctx);
      }
      if (now - this.#lastPrune >= 3_600_000) {
        this.#lastPrune = now;
        this.prune();
      }
    } catch (err) {
      this.ctx.logger.error("scheduler tick failed", { error: (err as Error).message });
    } finally {
      this.#running = false;
    }
  }

  async onOnline(deviceId: number): Promise<void> {
    const device = this.ctx.repo.getDevice(deviceId);
    if (!device?.enabled) return;
    try {
      if (this.ctx.config.features.schedules && !this.ctx.config.readOnly) {
        await reconcileDevice(this.ctx, device);
      }
      await processRuns(this.ctx, deviceId);
    } catch (err) {
      this.ctx.logger.error("online recovery failed", { deviceId, error: (err as Error).message });
    }
  }

  prune(): void {
    const now = this.ctx.now();
    const days = this.ctx.settings.get().activityRetentionDays;
    const cutoff = now - days * 86_400_000;
    const removed = this.ctx.repo.pruneActivity(cutoff);
    this.ctx.repo.pruneRuns(cutoff);
    this.ctx.repo.pruneSessions(now);
    if (removed > 0) this.ctx.logger.info("pruned activity log", { removed, days });
  }
}
