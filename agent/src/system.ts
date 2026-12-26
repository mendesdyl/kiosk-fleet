import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface SystemStatus {
  model: string | null;
  os: string | null;
  battery: { level: number | null; charging: boolean | null; state: string | null };
}

// "Not charging" is mains power with the charge held, so the battery is not running down.
// Calling it false would raise low-battery alerts for a tablet that is plugged in.
const CHARGING: Record<string, boolean> = {
  Charging: true,
  Full: true,
  "Not charging": true,
  Discharging: false,
};

const read = (path: string): Promise<string | null> =>
  readFile(path, "utf8").then(
    (text) => text.trim() || null,
    () => null,
  );

async function readBattery(supplies: string): Promise<SystemStatus["battery"]> {
  const names = await readdir(supplies).catch(() => []);
  for (const name of names.sort()) {
    const dir = join(supplies, name);
    if ((await read(join(dir, "type"))) !== "Battery") continue;
    // A pen or keyboard reports its own battery, marked as a device's.
    if ((await read(join(dir, "scope"))) === "Device") continue;
    const capacity = await read(join(dir, "capacity"));
    const level = capacity === null ? Number.NaN : Number(capacity);
    const state = await read(join(dir, "status"));
    return {
      level: Number.isInteger(level) && level >= 0 && level <= 100 ? level : null,
      charging: CHARGING[state ?? ""] ?? null,
      state,
    };
  }
  return { level: null, charging: null, state: null };
}

export async function readSystemStatus(root = "/"): Promise<SystemStatus> {
  const release = await read(join(root, "etc/os-release"));
  return {
    model: await read(join(root, "sys/class/dmi/id/product_name")),
    os: release?.match(/^PRETTY_NAME=(["']?)(.*)\1$/m)?.[2] ?? null,
    battery: await readBattery(join(root, "sys/class/power_supply")),
  };
}
