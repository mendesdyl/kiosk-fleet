import type { Config } from "../config/env.js";
import { isValidTimezone } from "../config/env.js";
import type { Repo } from "../db/repo.js";

/** Admin-editable settings. Stored in the settings table; env values are the defaults. */
export interface RuntimeSettingsValues {
  pollIntervalSeconds: number;
  defaultTimezone: string;
  activityRetentionDays: number;
}

export class RuntimeSettings {
  constructor(
    private readonly repo: Repo,
    private readonly config: Config,
  ) {}

  get(): RuntimeSettingsValues {
    const poll = Number(this.repo.getSetting("poll_interval_seconds"));
    const tz = this.repo.getSetting("default_timezone");
    const ret = Number(this.repo.getSetting("activity_retention_days"));
    return {
      pollIntervalSeconds:
        Number.isInteger(poll) && poll >= 5 ? poll : this.config.poll.intervalSeconds,
      defaultTimezone: tz && isValidTimezone(tz) ? tz : this.config.defaultTimezone,
      activityRetentionDays:
        Number.isInteger(ret) && ret >= 1 ? ret : this.config.activityRetentionDays,
    };
  }

  set(values: RuntimeSettingsValues): void {
    this.repo.setSetting("poll_interval_seconds", String(values.pollIntervalSeconds));
    this.repo.setSetting("default_timezone", values.defaultTimezone);
    this.repo.setSetting("activity_retention_days", String(values.activityRetentionDays));
  }
}
