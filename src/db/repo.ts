import { and, asc, desc, eq, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import type { SecretBox } from "../crypto/secretbox.js";
import type { Connection, DeviceSnapshot } from "../providers/types.js";
import type { Db } from "./client.js";
import {
  activityLog,
  deviceControl,
  deviceState,
  devices,
  groups,
  type RunStatus,
  type ScheduleKind,
  scheduleRuns,
  schedules,
  sessions,
  settings,
  type TargetType,
} from "./schema.js";

export type DeviceRow = Omit<typeof devices.$inferSelect, "tokenEnc">;
export type DeviceStateRow = typeof deviceState.$inferSelect;
export type DeviceControlRow = typeof deviceControl.$inferSelect;
export type GroupRow = typeof groups.$inferSelect;
export type ScheduleRow = typeof schedules.$inferSelect;
export type ScheduleRunRow = typeof scheduleRuns.$inferSelect;
export type ActivityRow = typeof activityLog.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export interface DeviceInput {
  name: string;
  groupId: number | null;
  provider: string;
  host: string;
  port: number;
  ssl: boolean;
  verifyTls: boolean;
  /** Plain token; sealed before storage. Omit on update to keep the current one. */
  token?: string;
  settings: Record<string, unknown>;
  previewUrl: string | null;
  notes: string;
  enabled: boolean;
}

export interface ScheduleInput {
  name: string;
  targetType: TargetType;
  targetId: number | null;
  action: string;
  params: Record<string, unknown>;
  kind: ScheduleKind;
  days: number[];
  startTime: string | null;
  endTime: string | null;
  times: string[];
  cron: string | null;
  timezone: string;
  enabled: boolean;
}

const deviceColumns = {
  id: devices.id,
  name: devices.name,
  groupId: devices.groupId,
  provider: devices.provider,
  host: devices.host,
  port: devices.port,
  ssl: devices.ssl,
  verifyTls: devices.verifyTls,
  settings: devices.settings,
  previewUrl: devices.previewUrl,
  notes: devices.notes,
  enabled: devices.enabled,
  createdAt: devices.createdAt,
};

/**
 * All database access. Device tokens are sealed on write and only unsealed by
 * connectionFor(), which is used exclusively to talk to the device. No query
 * here returns token_enc.
 */
export function createRepo(db: Db, box: SecretBox) {
  const tokenAad = "device-token";

  return {
    db,

    // ---- groups -------------------------------------------------------
    listGroups(): GroupRow[] {
      return db.select().from(groups).orderBy(asc(groups.name)).all();
    },
    getGroup(id: number): GroupRow | undefined {
      return db.select().from(groups).where(eq(groups.id, id)).get();
    },
    createGroup(name: string): GroupRow {
      return db.insert(groups).values({ name }).returning().get();
    },
    renameGroup(id: number, name: string): void {
      db.update(groups).set({ name }).where(eq(groups.id, id)).run();
    },
    deleteGroup(id: number): void {
      db.delete(groups).where(eq(groups.id, id)).run();
    },

    // ---- devices ------------------------------------------------------
    listDevices(opts: { enabledOnly?: boolean } = {}): DeviceRow[] {
      const q = db.select(deviceColumns).from(devices);
      return (opts.enabledOnly ? q.where(eq(devices.enabled, true)) : q)
        .orderBy(asc(devices.name))
        .all();
    },
    getDevice(id: number): DeviceRow | undefined {
      return db.select(deviceColumns).from(devices).where(eq(devices.id, id)).get();
    },
    devicesInGroup(groupId: number, enabledOnly = true): DeviceRow[] {
      const conds: SQL[] = [eq(devices.groupId, groupId)];
      if (enabledOnly) conds.push(eq(devices.enabled, true));
      return db
        .select(deviceColumns)
        .from(devices)
        .where(and(...conds))
        .orderBy(asc(devices.name))
        .all();
    },
    createDevice(input: DeviceInput): DeviceRow {
      if (!input.token) throw new Error("A token is required for a new device");
      const row = db
        .insert(devices)
        .values({
          name: input.name,
          groupId: input.groupId,
          provider: input.provider,
          host: input.host,
          port: input.port,
          ssl: input.ssl,
          verifyTls: input.verifyTls,
          tokenEnc: box.seal(input.token, tokenAad),
          settings: input.settings,
          previewUrl: input.previewUrl,
          notes: input.notes,
          enabled: input.enabled,
        })
        .returning(deviceColumns)
        .get();
      return row;
    },
    updateDevice(id: number, input: DeviceInput): void {
      db.update(devices)
        .set({
          name: input.name,
          groupId: input.groupId,
          provider: input.provider,
          host: input.host,
          port: input.port,
          ssl: input.ssl,
          verifyTls: input.verifyTls,
          ...(input.token ? { tokenEnc: box.seal(input.token, tokenAad) } : {}),
          settings: input.settings,
          previewUrl: input.previewUrl,
          notes: input.notes,
          enabled: input.enabled,
        })
        .where(eq(devices.id, id))
        .run();
    },
    setDeviceEnabled(id: number, enabled: boolean): void {
      db.update(devices).set({ enabled }).where(eq(devices.id, id)).run();
    },
    deleteDevice(id: number): void {
      db.delete(devices).where(eq(devices.id, id)).run();
    },
    /** The only place a token is decrypted. Never send the result anywhere but the device. */
    connectionFor(id: number): Connection | undefined {
      const row = db.select().from(devices).where(eq(devices.id, id)).get();
      if (!row) return undefined;
      return {
        host: row.host,
        port: row.port,
        ssl: row.ssl,
        verifyTls: row.verifyTls,
        token: box.open(row.tokenEnc, tokenAad),
        settings: row.settings ?? {},
      };
    },

    // ---- device state -------------------------------------------------
    getState(deviceId: number): DeviceStateRow | undefined {
      return db.select().from(deviceState).where(eq(deviceState.deviceId, deviceId)).get();
    },
    listStates(): DeviceStateRow[] {
      return db.select().from(deviceState).all();
    },
    recordPollSuccess(
      deviceId: number,
      snap: DeviceSnapshot,
      at: number,
      warning?: string,
    ): DeviceStateRow {
      const values = {
        deviceId,
        lastSeen: at,
        lastPolled: at,
        reachable: true,
        battery: snap.battery ?? null,
        charging: snap.charging ?? null,
        batteryState: snap.batteryState ?? null,
        model: snap.model ?? null,
        os: snap.os ?? null,
        appName: snap.appName ?? null,
        appVersion: snap.appVersion ?? null,
        screensaverDisabled: snap.screensaver?.disabled ?? null,
        screensaverVisible: snap.screensaver?.visible ?? null,
        blackoutVisible: snap.blackout ? snap.blackout.visible : null,
        screenOn: snap.screenOn ?? null,
        lastError: warning ?? null,
        lastErrorCode: null,
        offlineSince: null,
      };
      return db
        .insert(deviceState)
        .values(values)
        .onConflictDoUpdate({ target: deviceState.deviceId, set: values })
        .returning()
        .get();
    },
    recordPollFailure(deviceId: number, code: string, message: string, at: number): DeviceStateRow {
      const prev = db.select().from(deviceState).where(eq(deviceState.deviceId, deviceId)).get();
      const offlineSince = prev && !prev.reachable && prev.offlineSince ? prev.offlineSince : at;
      return db
        .insert(deviceState)
        .values({
          deviceId,
          reachable: false,
          lastPolled: at,
          lastError: message,
          lastErrorCode: code,
          offlineSince,
        })
        .onConflictDoUpdate({
          target: deviceState.deviceId,
          set: {
            reachable: false,
            lastPolled: at,
            lastError: message,
            lastErrorCode: code,
            offlineSince,
          },
        })
        .returning()
        .get();
    },
    /** Optimistic update after a command, corrected by the next poll. */
    patchState(
      deviceId: number,
      patch: Partial<
        Pick<
          DeviceStateRow,
          "blackoutVisible" | "screenOn" | "screensaverDisabled" | "screensaverVisible"
        >
      >,
    ): void {
      db.insert(deviceState)
        .values({ deviceId, ...patch })
        .onConflictDoUpdate({ target: deviceState.deviceId, set: patch })
        .run();
    },

    // ---- reconcile bookkeeping ---------------------------------------
    getControl(deviceId: number): DeviceControlRow | undefined {
      return db.select().from(deviceControl).where(eq(deviceControl.deviceId, deviceId)).get();
    },
    setControl(deviceId: number, patch: Partial<Omit<DeviceControlRow, "deviceId">>): void {
      db.insert(deviceControl)
        .values({ deviceId, ...patch })
        .onConflictDoUpdate({ target: deviceControl.deviceId, set: patch })
        .run();
    },
    listControls(): DeviceControlRow[] {
      return db.select().from(deviceControl).all();
    },

    // ---- schedules ----------------------------------------------------
    listSchedules(opts: { enabledOnly?: boolean; kind?: ScheduleKind } = {}): ScheduleRow[] {
      const conds: SQL[] = [];
      if (opts.enabledOnly) conds.push(eq(schedules.enabled, true));
      if (opts.kind) conds.push(eq(schedules.kind, opts.kind));
      return db
        .select()
        .from(schedules)
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(asc(schedules.name))
        .all();
    },
    getSchedule(id: number): ScheduleRow | undefined {
      return db.select().from(schedules).where(eq(schedules.id, id)).get();
    },
    createSchedule(input: ScheduleInput, now: number): ScheduleRow {
      return db
        .insert(schedules)
        .values({ ...input, plannedUntil: now })
        .returning()
        .get();
    },
    updateSchedule(id: number, input: ScheduleInput, now: number): void {
      // Re-planning starts from now so an edit never fires missed occurrences.
      db.update(schedules)
        .set({ ...input, plannedUntil: now })
        .where(eq(schedules.id, id))
        .run();
      db.delete(scheduleRuns)
        .where(and(eq(scheduleRuns.scheduleId, id), eq(scheduleRuns.status, "pending")))
        .run();
    },
    setScheduleEnabled(id: number, enabled: boolean, now: number): void {
      db.update(schedules).set({ enabled, plannedUntil: now }).where(eq(schedules.id, id)).run();
    },
    setPlannedUntil(id: number, at: number): void {
      db.update(schedules).set({ plannedUntil: at }).where(eq(schedules.id, id)).run();
    },
    deleteSchedule(id: number): void {
      db.delete(schedules).where(eq(schedules.id, id)).run();
    },

    // ---- schedule runs (one-shot actions with retries) -----------------
    addRuns(rows: { scheduleId: number; deviceId: number; dueAt: number }[]): void {
      if (rows.length === 0) return;
      db.insert(scheduleRuns)
        .values(rows.map((r) => ({ ...r, nextAttemptAt: r.dueAt })))
        .run();
    },
    dueRuns(now: number, deviceId?: number): ScheduleRunRow[] {
      const conds: SQL[] = [eq(scheduleRuns.status, "pending")];
      if (deviceId === undefined) conds.push(lte(scheduleRuns.nextAttemptAt, now));
      else conds.push(eq(scheduleRuns.deviceId, deviceId));
      return db
        .select()
        .from(scheduleRuns)
        .where(and(...conds))
        .orderBy(asc(scheduleRuns.nextAttemptAt))
        .all();
    },
    updateRun(
      id: number,
      patch: {
        attempts: number;
        nextAttemptAt?: number;
        status: RunStatus;
        lastError?: string | null;
      },
    ): void {
      db.update(scheduleRuns).set(patch).where(eq(scheduleRuns.id, id)).run();
    },
    listRuns(scheduleId?: number): ScheduleRunRow[] {
      const q = db.select().from(scheduleRuns);
      return (scheduleId === undefined ? q : q.where(eq(scheduleRuns.scheduleId, scheduleId)))
        .orderBy(desc(scheduleRuns.dueAt))
        .limit(200)
        .all();
    },
    pruneRuns(before: number): void {
      db.delete(scheduleRuns)
        .where(
          and(inArray(scheduleRuns.status, ["done", "failed"]), lt(scheduleRuns.dueAt, before)),
        )
        .run();
    },

    // ---- activity log -------------------------------------------------
    logActivity(row: Omit<typeof activityLog.$inferInsert, "id">): void {
      db.insert(activityLog).values(row).run();
    },
    listActivity(
      f: {
        deviceId?: number;
        action?: string;
        result?: string;
        actor?: string;
        limit?: number;
        before?: number;
      } = {},
    ): ActivityRow[] {
      const conds: SQL[] = [];
      if (f.deviceId !== undefined) conds.push(eq(activityLog.deviceId, f.deviceId));
      if (f.action) conds.push(eq(activityLog.action, f.action));
      if (f.result) conds.push(eq(activityLog.result, f.result as "ok"));
      if (f.actor) conds.push(eq(activityLog.actor, f.actor));
      if (f.before) conds.push(lt(activityLog.ts, f.before));
      return db
        .select()
        .from(activityLog)
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(activityLog.ts), desc(activityLog.id))
        .limit(Math.min(f.limit ?? 100, 500))
        .all();
    },
    activityActors(): string[] {
      return db
        .selectDistinct({ actor: activityLog.actor })
        .from(activityLog)
        .orderBy(asc(activityLog.actor))
        .all()
        .map((r) => r.actor);
    },
    pruneActivity(before: number): number {
      return db.delete(activityLog).where(lt(activityLog.ts, before)).run().changes;
    },

    // ---- settings -----------------------------------------------------
    getSetting(key: string): string | undefined {
      return db.select().from(settings).where(eq(settings.key, key)).get()?.value;
    },
    setSetting(key: string, value: string): void {
      db.insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    },

    // ---- sessions -----------------------------------------------------
    createSession(row: SessionRow): void {
      db.insert(sessions).values(row).run();
    },
    getSession(idHash: string, now: number): SessionRow | undefined {
      const row = db.select().from(sessions).where(eq(sessions.idHash, idHash)).get();
      if (!row) return undefined;
      if (row.expiresAt <= now) {
        db.delete(sessions).where(eq(sessions.idHash, idHash)).run();
        return undefined;
      }
      return row;
    },
    deleteSession(idHash: string): void {
      db.delete(sessions).where(eq(sessions.idHash, idHash)).run();
    },
    pruneSessions(now: number): void {
      db.delete(sessions).where(lte(sessions.expiresAt, now)).run();
    },

    transaction<T>(fn: () => T): T {
      return db.transaction(() => fn());
    },
    raw: sql,
  };
}

export type Repo = ReturnType<typeof createRepo>;
