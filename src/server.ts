import { createAuth } from "./auth/strategies.js";
import type { Config } from "./config/env.js";
import { type AppContext, createContext } from "./core/context.js";
import { Notifier } from "./core/notifications/notifier.js";
import { Poller } from "./core/poller.js";
import { Scheduler } from "./core/scheduler.js";
import { deriveKey } from "./crypto/secret-key.js";
import { SecretBox } from "./crypto/secretbox.js";
import { openDatabase } from "./db/client.js";
import { createRepo } from "./db/repo.js";
import type { Logger } from "./logger.js";
import { createApp } from "./web/app.js";

/** Wires everything together. Used by index.ts and by integration tests. */
export function buildServer(config: Config, logger: Logger, opts: { now?: () => number } = {}) {
  const { db, close } = openDatabase(config.databasePath);
  const repo = createRepo(db, new SecretBox(deriveKey(config.secretKey, "device-tokens")));
  const ctx: AppContext = createContext(config, repo, logger, opts.now);
  const poller = new Poller(ctx);
  const scheduler = new Scheduler(ctx);
  const notifier = new Notifier(ctx);
  const auth = createAuth(config, repo, logger, opts.now);
  const app = createApp({ ctx, poller, auth });
  return { app, ctx, poller, scheduler, notifier, auth, closeDb: close };
}
