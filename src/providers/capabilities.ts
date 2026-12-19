import type { FeatureFlags } from "../config/env.js";
import { type Action, ActionSchema, type Capability, type KioskProvider } from "./types.js";

/**
 * Flat action keys used by forms, schedules and the activity log. Each key maps
 * to exactly one capability and (optionally) one feature flag.
 */
export const ACTION_KEYS = [
  "refresh",
  "home",
  "forward",
  "backward",
  "loadUrl",
  "blackout.on",
  "blackout.off",
  "screensaver.enable",
  "screensaver.disable",
  "screensaver.dismiss",
  "screenPower.on",
  "screenPower.off",
  "brightness",
  "clearCache",
  "clearCookies",
] as const;

export type ActionKey = (typeof ACTION_KEYS)[number];

interface ActionInfo {
  label: string;
  capability: Capability;
  feature?: keyof FeatureFlags;
  /** Destructive or disruptive actions get a confirm dialog when fanned out. */
  confirmBulk?: boolean;
}

export const ACTION_INFO: Record<ActionKey, ActionInfo> = {
  refresh: { label: "Reload page", capability: "refresh" },
  home: { label: "Go to start page", capability: "home" },
  forward: { label: "Page forward", capability: "navigation" },
  backward: { label: "Page back", capability: "navigation" },
  loadUrl: { label: "Load URL", capability: "loadUrl", feature: "loadUrl", confirmBulk: true },
  "blackout.on": { label: "Blackout screen", capability: "blackout", confirmBulk: true },
  "blackout.off": { label: "Wake (end blackout)", capability: "blackout" },
  "screensaver.enable": { label: "Enable screensaver", capability: "screensaverControl" },
  "screensaver.disable": { label: "Disable screensaver", capability: "screensaverControl" },
  "screensaver.dismiss": { label: "Dismiss screensaver", capability: "screensaverDismiss" },
  "screenPower.on": { label: "Screen on", capability: "screenPower" },
  "screenPower.off": { label: "Screen off", capability: "screenPower", confirmBulk: true },
  brightness: { label: "Set brightness", capability: "brightness" },
  clearCache: {
    label: "Clear cache",
    capability: "clearCache",
    feature: "clearData",
    confirmBulk: true,
  },
  clearCookies: {
    label: "Clear cookies",
    capability: "clearCookies",
    feature: "clearData",
    confirmBulk: true,
  },
};

export function actionKey(action: Action): ActionKey {
  switch (action.type) {
    case "blackout":
      return action.on ? "blackout.on" : "blackout.off";
    case "screensaver":
      return `screensaver.${action.mode}`;
    case "screenPower":
      return action.on ? "screenPower.on" : "screenPower.off";
    default:
      return action.type;
  }
}

/** Builds and validates an Action from a flat key plus params (from a form or schedule). */
export function actionFromKey(key: string, params: Record<string, unknown> = {}): Action {
  if (!(ACTION_KEYS as readonly string[]).includes(key)) {
    throw new Error(`Unknown action "${key}"`);
  }
  const [type, variant] = key.split(".") as [string, string | undefined];
  let raw: Record<string, unknown>;
  switch (type) {
    case "blackout":
      raw = { ...params, type, on: variant === "on" };
      if (variant === "off") raw = { type, on: false };
      break;
    case "screensaver":
      raw = { type, mode: variant };
      break;
    case "screenPower":
      raw = { type, on: variant === "on" };
      break;
    default:
      raw = { ...params, type };
  }
  return ActionSchema.parse(raw);
}

export function requiredCapability(action: Action): Capability {
  return ACTION_INFO[actionKey(action)].capability;
}

export function supports(
  provider: Pick<KioskProvider, "capabilities">,
  action: Action | ActionKey,
): boolean {
  const key = typeof action === "string" ? action : actionKey(action);
  return provider.capabilities[ACTION_INFO[key].capability] === true;
}

/** Actions a provider supports and the enabled features allow, in display order. */
export function availableActions(
  provider: Pick<KioskProvider, "capabilities">,
  features: FeatureFlags,
): ActionKey[] {
  return ACTION_KEYS.filter((k) => {
    const info = ACTION_INFO[k];
    if (info.feature && !features[info.feature]) return false;
    return provider.capabilities[info.capability] === true;
  });
}

export function featureAllows(action: Action | ActionKey, features: FeatureFlags): boolean {
  const key = typeof action === "string" ? action : actionKey(action);
  const f = ACTION_INFO[key].feature;
  return f ? features[f] : true;
}
