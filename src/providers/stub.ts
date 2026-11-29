import type { z } from "zod";
import { type Capabilities, type KioskProvider, ProviderError } from "./types.js";

/** Builds a documented-but-not-implemented provider. See providers/<id>/README.md. */
export function stubProvider<S extends Record<string, unknown>>(def: {
  id: string;
  displayName: string;
  platform: string;
  defaultPort: number;
  tokenLabel: string;
  settingsSchema: z.ZodType<S>;
  /** Planned capabilities, from the provider's documented API. */
  capabilities: Capabilities;
}): KioskProvider<S> {
  const notImplemented = () =>
    new ProviderError(
      "not_implemented",
      `${def.displayName} support is planned but not implemented yet.`,
    );
  return {
    ...def,
    implemented: false,
    notes: { general: `${def.displayName} support is planned. See docs/adding-a-provider.md.` },
    async poll() {
      return { reachable: false, error: notImplemented() };
    },
    async execute() {
      throw notImplemented();
    },
  };
}
