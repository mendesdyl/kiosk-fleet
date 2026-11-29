import { z } from "zod";
import { stubProvider } from "../stub.js";
import { capabilities } from "../types.js";

/**
 * Fully Kiosk Browser (Android) — NOT IMPLEMENTED. Documented stub.
 * The REST API needs a Fully PLUS license and Remote Admin enabled.
 * Mapping onto KioskProvider: see ./README.md.
 */
export const fullyKioskSettingsSchema = z
  .object({
    /** "password" sends ?password=…; "bearer" sends an Authorization header (Fully v62+). */
    authStyle: z.enum(["password", "bearer"]).default("password"),
  })
  .strict();

export const fullyKioskProvider = stubProvider({
  id: "fully-kiosk",
  displayName: "Fully Kiosk Browser",
  platform: "Android",
  defaultPort: 2323,
  tokenLabel: "Remote Admin password",
  settingsSchema: fullyKioskSettingsSchema,
  capabilities: capabilities([
    "refresh",
    "home",
    "loadUrl",
    "screenPower",
    "screensaverDismiss",
    "screenshot",
    "clearCache",
    "clearCookies",
    "status.battery",
    "status.screenOn",
  ]),
});
