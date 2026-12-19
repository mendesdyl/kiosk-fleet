import { EventEmitter } from "node:events";

export interface AppEvents {
  /** Device state or record changed; SSE pushes a fresh card. */
  device: { deviceId: number };
  /** Device went from unreachable to reachable. Triggers immediate reconcile/retries. */
  online: { deviceId: number };
  /** Device list changed (add/remove/rename/group); clients reload the grid. */
  devices: Record<string, never>;
  activity: Record<string, never>;
  /** A scheduled run failed for good (retries exhausted or not retryable). */
  runFailed: { deviceId: number; deviceName: string; scheduleName: string; error: string };
}

export class EventBus {
  readonly #ee = new EventEmitter();
  constructor() {
    this.#ee.setMaxListeners(1000);
  }
  emit<K extends keyof AppEvents>(name: K, payload: AppEvents[K]): void {
    this.#ee.emit(name, payload);
  }
  on<K extends keyof AppEvents>(name: K, fn: (payload: AppEvents[K]) => void): () => void {
    this.#ee.on(name, fn);
    return () => this.#ee.off(name, fn);
  }
}
