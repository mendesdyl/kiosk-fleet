import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { MOCK_CONTROL_PORT } from "../mock/devices.js";

/**
 * `pnpm run dev:mock`: the whole dev environment in one command.
 *   1. starts the simulated Kiosker fleet (mock/server.ts),
 *   2. adds it to ./data/dev.db (mock/seed.ts, idempotent),
 *   3. runs the dashboard with reload on http://127.0.0.1:3000, no auth.
 * The dev SECRET_KEY is generated once and kept in ./data/dev-secret-key
 * (git-ignored), so device tokens in dev.db stay readable between runs.
 * Any variable you export yourself (PORT, FEATURE_*, …) wins.
 * Ctrl-C stops everything.
 */

const DATA = "./data";
const KEY_FILE = `${DATA}/dev-secret-key`;
mkdirSync(DATA, { recursive: true });
if (!existsSync(KEY_FILE)) {
  writeFileSync(KEY_FILE, `${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
}

const env: NodeJS.ProcessEnv = {
  SECRET_KEY: readFileSync(KEY_FILE, "utf8").trim(),
  AUTH_MODE: "none",
  HOST: "127.0.0.1",
  DATABASE_PATH: `${DATA}/dev.db`,
  ...process.env,
};

const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
const children: ChildProcess[] = [];
const run = (args: string[], label: string) => {
  const child = spawn(process.execPath, [tsxCli, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = (chunk: Buffer) =>
    chunk
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((l) => `[${label}] ${l}`)
      .join("\n");
  child.stdout?.on("data", (c: Buffer) => console.log(prefix(c)));
  child.stderr?.on("data", (c: Buffer) => console.error(prefix(c)));
  children.push(child);
  return child;
};

const stopAll = (code = 0) => {
  for (const c of children) if (c.exitCode === null) c.kill("SIGINT");
  setTimeout(() => process.exit(code), 500).unref();
};
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

async function waitForMock(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${MOCK_CONTROL_PORT}/`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`mock did not start on port ${MOCK_CONTROL_PORT} (already running elsewhere?)`);
}

const mock = run(["mock/server.ts"], "mock");
mock.on("exit", (code) => {
  if (code) {
    console.error("[dev:mock] mock exited; stopping");
    stopAll(1);
  }
});
await waitForMock();

const seed = run(["mock/seed.ts"], "seed");
const seedCode = await new Promise<number | null>((r) => seed.on("exit", r));
if (seedCode !== 0) {
  console.error("[dev:mock] seeding failed; stopping");
  stopAll(1);
} else {
  run(["watch", "src/index.ts"], "app");
  // Read PORT straight from process.env, not from `env`, which also holds SECRET_KEY.
  const port = Number.parseInt(process.env.PORT ?? "", 10) || 3000;
  console.log(
    `[dev:mock] dashboard: http://127.0.0.1:${port}  ·  scenarios: pnpm run scenario --list  ·  Ctrl-C to stop`,
  );
}
