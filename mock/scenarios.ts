import { MOCK_CONTROL_PORT, MOCK_FLEET } from "./devices.js";

/**
 * `pnpm run scenario <name> [device] [--minutes N]` drives the running mock
 * (`pnpm run mock` or `pnpm run dev:mock`) through a story, so notifications,
 * schedules and the UI can be tested end to end without real kiosks.
 *
 *   pnpm run scenario --list
 *   pnpm run scenario offline "Living room" --minutes 12
 *   pnpm run scenario reset
 *
 * Ctrl-C stops a scenario and puts the device back to its normal state.
 */

const CONTROL = `http://127.0.0.1:${MOCK_CONTROL_PORT}`;

type Patch = Partial<{
  offline: boolean;
  foreground: boolean;
  slowMs: number;
  battery: number;
  charging: boolean;
  rejectToken: boolean;
}>;

interface Ctx {
  device: string;
  minutes: number;
  set: (patch: Patch, note?: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

interface Scenario {
  summary: string;
  /** Minutes used when --minutes is not given. */
  defaultMinutes: number;
  run: (c: Ctx) => Promise<void>;
}

const MIN = 60_000;

const SCENARIOS: Record<string, Scenario> = {
  offline: {
    summary: "Kiosk becomes unreachable (connection refused) for N minutes, then returns.",
    defaultMinutes: 12,
    async run(c) {
      await c.set({ offline: true }, `offline for ${c.minutes} min`);
      await c.wait(c.minutes * MIN);
      await c.set({ offline: false }, "back online");
    },
  },
  flapping: {
    summary: "Kiosk goes down and up every 2 minutes for N minutes (tests duplicate suppression).",
    defaultMinutes: 12,
    async run(c) {
      const cycles = Math.max(1, Math.floor(c.minutes / 4));
      for (let i = 1; i <= cycles; i++) {
        await c.set({ offline: true }, `down (${i}/${cycles})`);
        await c.wait(2 * MIN);
        await c.set({ offline: false }, `up (${i}/${cycles})`);
        await c.wait(2 * MIN);
      }
    },
  },
  "low-battery": {
    summary: "Unplugged kiosk drains from 30% to 10% over N minutes, then is plugged in again.",
    defaultMinutes: 5,
    async run(c) {
      const steps = 10;
      for (let i = 0; i <= steps; i++) {
        await c.set({ charging: false, battery: 30 - i * 2 }, `battery ${30 - i * 2}%`);
        if (i < steps) await c.wait((c.minutes * MIN) / steps);
      }
      await c.wait(MIN);
      await c.set({ charging: true, battery: 40 }, "plugged in");
    },
  },
  "token-revoked": {
    summary: "Kiosk answers 401 (API token changed) for N minutes, then accepts it again.",
    defaultMinutes: 3,
    async run(c) {
      await c.set({ rejectToken: true }, `answering 401 for ${c.minutes} min`);
      await c.wait(c.minutes * MIN);
      await c.set({ rejectToken: false }, "token accepted again");
    },
  },
  slow: {
    summary: "Kiosk answers slower than the poll timeout (8 s) for N minutes.",
    defaultMinutes: 3,
    async run(c) {
      await c.set({ slowMs: 8000 }, `8 s responses for ${c.minutes} min`);
      await c.wait(c.minutes * MIN);
      await c.set({ slowMs: 0 }, "fast again");
    },
  },
  background: {
    summary: "Kiosker app goes to the background (no answer) for N minutes, then returns.",
    defaultMinutes: 12,
    async run(c) {
      await c.set({ foreground: false }, `in background for ${c.minutes} min`);
      await c.wait(c.minutes * MIN);
      await c.set({ foreground: true }, "back in foreground");
    },
  },
  reset: {
    summary: "Put every mock device back to its starting state (see mock/devices.ts).",
    defaultMinutes: 0,
    async run() {
      for (const d of MOCK_FLEET) await post(d.name, defaults(d.name));
      console.log("all mock devices reset");
    },
  },
};

function defaults(name: string): Patch {
  const d = MOCK_FLEET.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (!d) throw new Error(`unknown mock device "${name}"`);
  return {
    offline: d.offline ?? false,
    foreground: d.foreground ?? true,
    slowMs: d.slowMs ?? 0,
    battery: d.battery ?? 87,
    charging: d.charging ?? true,
    rejectToken: false,
  };
}

async function post(device: string, patch: Patch): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${CONTROL}/devices/${encodeURIComponent(device)}`, {
      method: "POST",
      body: JSON.stringify(patch),
    });
  } catch {
    throw new Error(
      `mock is not running on ${CONTROL}: start it with pnpm run mock or pnpm run dev:mock`,
    );
  }
  if (!res.ok) throw new Error(`mock control API answered ${res.status} for "${device}"`);
}

function usage(): void {
  console.log("usage: pnpm run scenario <name> [device] [--minutes N]\n");
  for (const [name, s] of Object.entries(SCENARIOS)) {
    console.log(
      `  ${name.padEnd(14)} ${s.summary}${s.defaultMinutes ? ` (default ${s.defaultMinutes} min)` : ""}`,
    );
  }
  console.log(
    `\ndevices: ${MOCK_FLEET.map((d) => `"${d.name}"`).join(", ")} (default "Living room")`,
  );
}

async function main(argv: string[]): Promise<void> {
  const args = [...argv];
  const mi = args.indexOf("--minutes");
  let minutes: number | undefined;
  if (mi >= 0) {
    minutes = Number(args[mi + 1]);
    args.splice(mi, 2);
    if (!(minutes > 0)) throw new Error("--minutes needs a positive number");
  }
  const [name, device = "Living room"] = args;
  if (!name || name === "--list" || name === "--help") return usage();
  const scenario = SCENARIOS[name];
  if (!scenario) {
    usage();
    throw new Error(`unknown scenario "${name}"`);
  }
  defaults(device); // validates the name

  let restoring = false;
  const restore = async () => {
    if (restoring || name === "reset") return;
    restoring = true;
    await post(device, defaults(device)).catch(() => {});
    console.log(`\n${device}: restored to its normal state`);
  };
  process.on("SIGINT", () => void restore().then(() => process.exit(130)));

  const started = Date.now();
  const stamp = () => {
    const s = Math.round((Date.now() - started) / 1000);
    return `+${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  await scenario.run({
    device,
    minutes: minutes ?? scenario.defaultMinutes,
    set: async (patch, note) => {
      await post(device, patch);
      console.log(`${stamp()}  ${device}: ${note ?? JSON.stringify(patch)}`);
    },
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
  if (name !== "reset") console.log(`${stamp()}  scenario "${name}" finished`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
