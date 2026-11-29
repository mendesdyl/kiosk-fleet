import type { Config } from "../config/env.js";
import type { Repo } from "../db/repo.js";
import type { Logger } from "../logger.js";
import { EventBus } from "./events.js";
import { RuntimeSettings } from "./runtime-settings.js";

/** Shared dependencies for core services. `now` is injectable for tests. */
export interface AppContext {
  config: Config;
  repo: Repo;
  logger: Logger;
  events: EventBus;
  settings: RuntimeSettings;
  now: () => number;
}

export function createContext(
  config: Config,
  repo: Repo,
  logger: Logger,
  now: () => number = Date.now,
): AppContext {
  return {
    config,
    repo,
    logger,
    events: new EventBus(),
    settings: new RuntimeSettings(repo, config),
    now,
  };
}
