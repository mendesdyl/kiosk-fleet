import { z } from "zod";
import { stubProvider } from "../stub.js";
import { capabilities } from "../types.js";

/**
 * FreeKiosk (Android) — NOT IMPLEMENTED. Documented stub.
 * REST API on port 8080 with an optional X-Api-Key header.
 * Mapping onto KioskProvider: see ./README.md.
 */
export const freeKioskSettingsSchema = z.object({}).strict();

export const freeKioskProvider = stubProvider({
  id: "freekiosk",
  displayName: "FreeKiosk",
  platform: "Android",
  defaultPort: 8080,
  tokenLabel: "API key (optional in FreeKiosk, required here)",
  settingsSchema: freeKioskSettingsSchema,
  capabilities: capabilities([
    "refresh",
    "loadUrl",
    "screenPower",
    "brightness",
    "screensaverDismiss",
    "screenshot",
    "clearCache",
    "status.battery",
    "status.screenOn",
    "status.screensaver",
  ]),
});
