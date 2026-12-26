import { execFile, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("agent/tablet/nightly.sh");

describe.skipIf(process.platform !== "linux")("nightly.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kiosk-nightly-"));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function stub(name: string, body: string): void {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }

  // `upgrading` and `locked` are shell tests that say whether a package job is under way.
  function run({ upgrading = "false", locked = "false", reboot = false }) {
    stub(
      "systemctl",
      `if [ "$1" = is-active ]; then ${upgrading} && echo activating || echo inactive; exit 0; fi
echo "$*" >> "${dir}/actions"`,
    );
    stub("lslocks", `${locked} && echo /var/lib/dpkg/lock-frontend; true`);
    const flag = join(dir, "reboot-required");
    if (reboot) writeFileSync(flag, "");
    return new Promise<{ code: number; actions: string }>((done) => {
      execFile(
        "bash",
        [SCRIPT],
        {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            REBOOT_FLAG: flag,
            KIOSK_ROOT: dir,
            WAIT_LIMIT: "2",
            POLL: "1",
          },
        },
        (err) => {
          let actions = "";
          try {
            actions = readFileSync(join(dir, "actions"), "utf8").trim();
          } catch {
            // Nothing was done.
          }
          done({ code: err ? Number(err.code) : 0, actions });
        },
      );
    });
  }

  it("restarts the kiosk when no update asks for a reboot", async () => {
    expect(await run({})).toEqual({ code: 0, actions: "restart kiosk-agent.service" });
  });

  it("reboots when an update asks for it", async () => {
    expect(await run({ reboot: true })).toEqual({ code: 0, actions: "reboot" });
  });

  it("waits for an upgrade to finish", async () => {
    // Under way on the first look only.
    const once = `{ [ ! -e "${dir}/seen" ] && touch "${dir}/seen"; }`;

    expect(await run({ upgrading: once, reboot: true })).toEqual({ code: 0, actions: "reboot" });
  });

  it.each([
    ["an upgrade is still running", { upgrading: "true" }],
    ["dpkg still holds its lock", { locked: "true" }],
  ])("gives up and does not reboot when %s", async (_name, busy) => {
    expect(await run({ ...busy, reboot: true })).toEqual({ code: 1, actions: "" });
  });

  // Takes apply-release.sh's lock, as an update in progress does.
  async function holdLock(seconds: number) {
    const holder = spawn("flock", [join(dir, ".lock"), "sh", "-c", `echo held; sleep ${seconds}`]);
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    return holder;
  }

  it("does not restart or reboot while an update holds the lock", async () => {
    const holder = await holdLock(10);

    expect(await run({ reboot: true })).toEqual({ code: 1, actions: "" });
    holder.kill();
  });

  it("acts once the update has finished", async () => {
    await holdLock(1);

    expect(await run({})).toEqual({ code: 0, actions: "restart kiosk-agent.service" });
  });
});
