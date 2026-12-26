import { freeKioskProvider } from "./freekiosk/index.js";
import { fullyKioskProvider } from "./fully-kiosk/index.js";
import { kioskAgentProvider } from "./kiosk-agent/index.js";
import { kioskerProvider } from "./kiosker/index.js";
import type { KioskProvider } from "./types.js";

/**
 * The only place providers are registered. The scheduler, UI, auth and
 * database never import a provider directly: they look it up here and adapt
 * to its capabilities.
 */
const PROVIDERS: readonly KioskProvider[] = [
  kioskerProvider as unknown as KioskProvider,
  kioskAgentProvider as unknown as KioskProvider,
  fullyKioskProvider as unknown as KioskProvider,
  freeKioskProvider as unknown as KioskProvider,
];

const byId = new Map(PROVIDERS.map((p) => [p.id, p]));

export function getProvider(id: string): KioskProvider | undefined {
  return byId.get(id);
}

export function listProviders(): readonly KioskProvider[] {
  return PROVIDERS;
}

export function implementedProviders(): readonly KioskProvider[] {
  return PROVIDERS.filter((p) => p.implemented);
}
