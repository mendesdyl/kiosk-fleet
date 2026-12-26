import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSystemStatus } from "../../agent/src/system.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kiosk-system-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = (path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

const supply = (name: string, files: Record<string, string>) => {
  for (const [key, value] of Object.entries(files)) {
    file(`sys/class/power_supply/${name}/${key}`, `${value}\n`);
  }
};

const battery = async () => (await readSystemStatus(root)).battery;

describe("readSystemStatus", () => {
  it.each([
    ["Discharging", false],
    ["Charging", true],
    ["Full", true],
    // On mains with the charge held, for example at a firmware limit: not running down.
    ["Not charging", true],
    ["Unknown", null],
  ])("reads a %s battery", async (state, charging) => {
    supply("BAT0", { type: "Battery", capacity: "87", status: state });
    expect(await battery()).toEqual({ level: 87, charging, state });
  });

  it("finds the tablet's battery past mains power and a peripheral's battery", async () => {
    supply("ADP1", { type: "Mains" });
    supply("AAA-pen", { type: "Battery", scope: "Device", capacity: "5", status: "Discharging" });
    supply("BAT1", { type: "Battery", capacity: "60", status: "Charging" });
    expect(await battery()).toEqual({ level: 60, charging: true, state: "Charging" });
  });

  it("gives nulls, without throwing, when nothing can be read", async () => {
    expect(await readSystemStatus(root)).toEqual({
      model: null,
      os: null,
      battery: { level: null, charging: null, state: null },
    });
  });

  it.each(["", "full", "-1", "101"])("has no level for a capacity of %j", async (capacity) => {
    supply("BAT0", { type: "Battery", capacity });
    expect((await battery()).level).toBeNull();
  });

  it("reads the model and operating system", async () => {
    file("sys/class/dmi/id/product_name", "Surface Pro\n");
    file("etc/os-release", 'NAME="Debian"\nPRETTY_NAME="Debian GNU/Linux 13 (trixie)"\n');
    expect(await readSystemStatus(root)).toMatchObject({
      model: "Surface Pro",
      os: "Debian GNU/Linux 13 (trixie)",
    });
  });
});
