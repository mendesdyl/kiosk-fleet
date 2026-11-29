import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockKiosker, type MockKioskerOptions } from "../mock/kiosker.js";
import { type Config, loadConfig } from "../src/config/env.js";
import { type AppContext, createContext } from "../src/core/context.js";
import { deriveKey } from "../src/crypto/secret-key.js";
import { SecretBox } from "../src/crypto/secretbox.js";
import { openDatabase } from "../src/db/client.js";
import { createRepo, type DeviceRow, type ScheduleInput } from "../src/db/repo.js";
import { silentLogger } from "../src/logger.js";

export const TEST_SECRET = randomBytes(32).toString("base64");

export function testEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    SECRET_KEY: TEST_SECRET,
    AUTH_MODE: "none",
    HOST: "127.0.0.1",
    TZ: "Europe/Paris",
    POLL_TIMEOUT_MS: "800",
    DATABASE_PATH: ":memory:",
    ...extra,
  };
}

export function testConfig(extra: Record<string, string> = {}): Config {
  return loadConfig(testEnv(extra)).config;
}

/** A clock tests can move. */
export class Clock {
  constructor(public t: number) {}
  now = () => this.t;
  set(iso: string) {
    this.t = Date.parse(iso);
  }
  advance(ms: number) {
    this.t += ms;
  }
}

export function makeCtx(
  opts: { env?: Record<string, string>; clock?: Clock; dbPath?: string } = {},
): AppContext & { close: () => void } {
  const config = testConfig({
    ...(opts.env ?? {}),
    ...(opts.dbPath ? { DATABASE_PATH: opts.dbPath } : {}),
  });
  const { db, close } = openDatabase(config.databasePath);
  const repo = createRepo(db, new SecretBox(deriveKey(config.secretKey, "device-tokens")));
  const ctx = createContext(config, repo, silentLogger, opts.clock?.now ?? Date.now);
  return Object.assign(ctx, { close });
}

export function tempDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "kf-test-")), "test.db");
}

let mockCounter = 0;
export async function startMock(opts: Partial<MockKioskerOptions> = {}): Promise<MockKiosker> {
  mockCounter++;
  const m = new MockKiosker({
    name: `Mock ${mockCounter}`,
    token: `token-${mockCounter}`,
    ...opts,
  });
  await m.start();
  return m;
}

export function addMockDevice(
  ctx: AppContext,
  mock: MockKiosker,
  extra: Partial<{ name: string; groupId: number | null; enabled: boolean; token: string }> = {},
): DeviceRow {
  return ctx.repo.createDevice({
    name: extra.name ?? mock.state.name,
    groupId: extra.groupId ?? null,
    provider: "kiosker",
    host: "127.0.0.1",
    port: mock.port,
    ssl: false,
    verifyTls: false,
    token: extra.token ?? mock.token,
    settings: {},
    previewUrl: null,
    notes: "",
    enabled: extra.enabled ?? true,
  });
}

export function windowSchedule(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    name: "Night",
    targetType: "all",
    targetId: null,
    action: "blackout",
    params: {},
    kind: "window",
    days: [1, 2, 3, 4, 5, 6, 7],
    startTime: "22:00",
    endTime: "07:00",
    times: [],
    cron: null,
    timezone: "Europe/Paris",
    enabled: true,
    ...overrides,
  };
}

export function triggerSchedule(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    name: "Morning refresh",
    targetType: "all",
    targetId: null,
    action: "refresh",
    params: {},
    kind: "trigger",
    days: [1, 2, 3, 4, 5, 6, 7],
    startTime: null,
    endTime: null,
    times: ["06:55"],
    cron: null,
    timezone: "Europe/Paris",
    enabled: true,
    ...overrides,
  };
}
