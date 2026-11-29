import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

const now = sql`(unixepoch() * 1000)`;

export const groups = sqliteTable("groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  createdAt: integer("created_at", { mode: "number" }).notNull().default(now),
});

export const devices = sqliteTable("devices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  groupId: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
  provider: text("provider").notNull(),
  host: text("host").notNull(),
  port: integer("port").notNull(),
  ssl: integer("ssl", { mode: "boolean" }).notNull().default(false),
  verifyTls: integer("verify_tls", { mode: "boolean" }).notNull().default(false),
  /** AES-256-GCM sealed; never returned by any endpoint. */
  tokenEnc: text("token_enc").notNull(),
  /** Provider-specific connection settings (validated by the provider's Zod schema). */
  settings: text("settings", { mode: "json" })
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  previewUrl: text("preview_url"),
  notes: text("notes").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "number" }).notNull().default(now),
});

export const deviceState = sqliteTable("device_state", {
  deviceId: integer("device_id")
    .primaryKey()
    .references(() => devices.id, { onDelete: "cascade" }),
  lastSeen: integer("last_seen", { mode: "number" }),
  lastPolled: integer("last_polled", { mode: "number" }),
  reachable: integer("reachable", { mode: "boolean" }).notNull().default(false),
  battery: integer("battery"),
  charging: integer("charging", { mode: "boolean" }),
  batteryState: text("battery_state"),
  model: text("model"),
  os: text("os"),
  appName: text("app_name"),
  appVersion: text("app_version"),
  screensaverDisabled: integer("screensaver_disabled", { mode: "boolean" }),
  screensaverVisible: integer("screensaver_visible", { mode: "boolean" }),
  blackoutVisible: integer("blackout_visible", { mode: "boolean" }),
  screenOn: integer("screen_on", { mode: "boolean" }),
  lastError: text("last_error"),
  lastErrorCode: text("last_error_code"),
  offlineSince: integer("offline_since", { mode: "number" }),
});

/** Reconcile bookkeeping: manual overrides and the expiry of the last schedule blackout. */
export const deviceControl = sqliteTable("device_control", {
  deviceId: integer("device_id")
    .primaryKey()
    .references(() => devices.id, { onDelete: "cascade" }),
  overrideUntil: integer("override_until", { mode: "number" }),
  overrideBy: text("override_by"),
  /** When the blackout we last sent on behalf of a schedule expires on the device. */
  leaseUntil: integer("lease_until", { mode: "number" }),
  lastReconcileAt: integer("last_reconcile_at", { mode: "number" }),
  lastReconcileError: text("last_reconcile_error"),
});

export type ScheduleKind = "window" | "trigger";
export type TargetType = "device" | "group" | "all";

export const schedules = sqliteTable("schedules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  targetType: text("target_type").$type<TargetType>().notNull(),
  targetId: integer("target_id"),
  action: text("action").notNull(),
  params: text("params", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  kind: text("kind").$type<ScheduleKind>().notNull(),
  /** ISO weekdays 1 (Mon) .. 7 (Sun). */
  days: text("days", { mode: "json" }).$type<number[]>().notNull().default([1, 2, 3, 4, 5, 6, 7]),
  /** "HH:MM" window start (kind=window). */
  startTime: text("start_time"),
  /** "HH:MM" window end; earlier than start means it ends the next day. */
  endTime: text("end_time"),
  /** "HH:MM" fire times (kind=trigger without cron). */
  times: text("times", { mode: "json" }).$type<string[]>().notNull().default([]),
  /** Optional cron expression (kind=trigger). Overrides days/times. */
  cron: text("cron"),
  timezone: text("timezone").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /** Trigger schedules: occurrences up to this instant have been planned. */
  plannedUntil: integer("planned_until", { mode: "number" }),
  createdAt: integer("created_at", { mode: "number" }).notNull().default(now),
});

export type RunStatus = "pending" | "done" | "failed";

/** One-shot schedule executions per device, persisted so retries survive restarts. */
export const scheduleRuns = sqliteTable(
  "schedule_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    scheduleId: integer("schedule_id")
      .notNull()
      .references(() => schedules.id, { onDelete: "cascade" }),
    deviceId: integer("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    dueAt: integer("due_at", { mode: "number" }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "number" }).notNull(),
    status: text("status").$type<RunStatus>().notNull().default("pending"),
    lastError: text("last_error"),
  },
  (t) => [index("schedule_runs_pending").on(t.status, t.nextAttemptAt)],
);

export const activityLog = sqliteTable(
  "activity_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ts: integer("ts", { mode: "number" }).notNull(),
    actor: text("actor").notNull(),
    deviceId: integer("device_id").references(() => devices.id, { onDelete: "set null" }),
    deviceName: text("device_name"),
    action: text("action").notNull(),
    detail: text("detail"),
    result: text("result").$type<"ok" | "error" | "skipped">().notNull(),
    error: text("error"),
  },
  (t) => [index("activity_ts").on(t.ts), index("activity_device").on(t.deviceId, t.ts)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    /** SHA-256 of the cookie value; the raw id never touches the database. */
    idHash: text("id_hash").notNull(),
    username: text("username").notNull(),
    role: text("role").$type<"admin" | "viewer">().notNull(),
    csrf: text("csrf").notNull(),
    idToken: text("id_token"),
    expiresAt: integer("expires_at", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.idHash] })],
);
