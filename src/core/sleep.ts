import type { DeviceStateRow } from "../db/repo.js";
import type { Action, KioskProvider } from "../providers/types.js";

/**
 * How a provider puts a display "to sleep" for blackout windows. Chosen from
 * capabilities, so the scheduler never needs to know which app it talks to:
 * - screenPower (true screen off) when the provider can also report screenOn;
 * - otherwise blackout (an overlay). Kiosker/iOS always lands here.
 */
export interface SleepStrategy {
  kind: "blackout" | "screenPower";
  /** true / false, or null when unknown. */
  isAsleep(state: DeviceStateRow | undefined): boolean | null;
  sleep(params: Record<string, unknown>, expireSeconds: number): Action;
  wake(): Action;
  /** Whether the device clears the sleep by itself at a time we choose. */
  expires: boolean;
}

const blackout: SleepStrategy = {
  kind: "blackout",
  isAsleep: (s) => (s?.blackoutVisible === undefined ? null : s.blackoutVisible),
  sleep: (params, expireSeconds) => ({
    type: "blackout",
    on: true,
    ...(typeof params.text === "string" && params.text ? { text: params.text } : {}),
    ...(typeof params.background === "string" && params.background
      ? { background: params.background }
      : {}),
    ...(typeof params.foreground === "string" && params.foreground
      ? { foreground: params.foreground }
      : {}),
    expireSeconds,
  }),
  wake: () => ({ type: "blackout", on: false }),
  expires: true,
};

const screenPower: SleepStrategy = {
  kind: "screenPower",
  isAsleep: (s) => (s?.screenOn === undefined || s.screenOn === null ? null : !s.screenOn),
  sleep: () => ({ type: "screenPower", on: false }),
  wake: () => ({ type: "screenPower", on: true }),
  expires: false,
};

export function sleepStrategy(p: Pick<KioskProvider, "capabilities">): SleepStrategy | null {
  if (p.capabilities.screenPower && p.capabilities["status.screenOn"]) return screenPower;
  if (p.capabilities.blackout) return blackout;
  return null;
}

/** Manual actions that conflict with blackout windows and therefore pause reconcile. */
export function isSleepAction(a: Action): boolean {
  return a.type === "blackout" || a.type === "screenPower";
}
