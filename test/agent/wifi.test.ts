import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("agent/tablet/wifi.sh");

describe.skipIf(process.platform === "win32")("wifi.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kiosk-wifi-"));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // `devices` is what `nmcli -t -f DEVICE,TYPE,STATE device` prints.
  function run(devices: string[], connects = true) {
    const nmcli = join(dir, "nmcli");
    writeFileSync(
      nmcli,
      `#!/bin/sh
if [ "$1" = -t ]; then printf '%s\\n' ${devices.map((d) => `'${d}'`).join(" ")}; exit 0; fi
echo "$*" >> "${dir}/actions"
exit ${connects ? 0 : 4}
`,
    );
    chmodSync(nmcli, 0o755);
    return new Promise<{ code: number; actions: string[] }>((done) => {
      execFile(
        "bash",
        [SCRIPT],
        { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } },
        (err) => {
          let actions: string[] = [];
          try {
            actions = readFileSync(join(dir, "actions"), "utf8").trim().split("\n");
          } catch {
            // Nothing was done.
          }
          done({ code: err ? Number(err.code) : 0, actions });
        },
      );
    });
  }

  it("connects a Wi-Fi card that was given up on", async () => {
    expect(await run(["wlan0:wifi:disconnected", "lo:loopback:connected (externally)"])).toEqual({
      code: 0,
      actions: ["--wait 45 device connect wlan0"],
    });
  });

  it("leaves a card alone that is connected or still trying", async () => {
    for (const state of ["connected", "connecting (need authentication)", "unavailable"]) {
      expect(await run([`wlan0:wifi:${state}`])).toEqual({ code: 0, actions: [] });
    }
  });

  it("touches nothing but Wi-Fi", async () => {
    const others = ["eth0:ethernet:disconnected", "p2p-dev-wlan0:wifi-p2p:disconnected"];
    expect(await run(others)).toEqual({ code: 0, actions: [] });
  });

  it("fails when the network still refuses, so the next minute's try is the next chance", async () => {
    expect((await run(["wlan0:wifi:disconnected"], false)).code).toBe(1);
  });
});
