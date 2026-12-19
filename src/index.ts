import { serve } from "@hono/node-server";
import { ConfigError, loadConfig } from "./config/env.js";
import { createLogger } from "./logger.js";
import { APP_NAME, APP_VERSION } from "./meta.js";
import { buildServer } from "./server.js";

let loaded: ReturnType<typeof loadConfig>;
try {
  loaded = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`${APP_NAME}: refusing to start.\n${err.message}`);
    process.exit(1);
  }
  throw err;
}
const { config, warnings } = loaded;
const logger = createLogger(config.logLevel);
for (const w of warnings) {
  logger.warn(w);
  if (config.auth.mode === "none") console.error(`\n  !!! ${w} !!!\n`);
}

const { app, ctx, poller, scheduler, notifier, closeDb } = buildServer(config, logger);

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  logger.info(`${APP_NAME} ${APP_VERSION} listening`, {
    address: info.address,
    port: info.port,
    authMode: config.auth.mode,
    readOnly: config.readOnly,
    features: config.features,
    timezone: ctx.settings.get().defaultTimezone,
  });
});

poller.start();
scheduler.start();
notifier.start();
// First reconcile once the first poll has had time to land, so a restart mid-window self-heals quickly.
setTimeout(() => void scheduler.tick(), Math.min(config.poll.timeoutMs + 2000, 15_000));

let stopping = false;
const shutdown = (signal: string) => {
  if (stopping) return;
  stopping = true;
  logger.info("shutting down", { signal });
  poller.stop();
  scheduler.stop();
  notifier.stop();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
