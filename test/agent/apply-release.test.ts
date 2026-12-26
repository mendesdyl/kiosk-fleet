import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("agent/tablet/apply-release.sh");

// The script swaps links with GNU `mv -T` and locks with `flock`, as on the tablet.
describe.skipIf(process.platform !== "linux")("apply-release.sh", () => {
  let root: string;
  let restarts: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "kiosk-root-"));
    restarts = join(root, "restarts");
    mkdirSync(join(root, "releases"));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function release(name: string, parent = join(root, "releases")): string {
    const dir = join(parent, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.js"), `// ${name}\n`);
    return dir;
  }

  function activate(name: string): void {
    symlinkSync(release(name), join(root, "current"));
  }

  // Healthy unless the release that is current holds a file named "broken".
  const HEALTHY = 'test ! -e "$KIOSK_ROOT/current/broken"';

  function apply(dir: string, env: Record<string, string> = {}) {
    return new Promise<{ code: number; output: string }>((done) => {
      execFile(
        "bash",
        [SCRIPT, dir],
        {
          env: {
            ...process.env,
            KIOSK_ROOT: root,
            HEALTH_CMD: HEALTHY,
            RESTART_CMD: `basename "$(readlink "$KIOSK_ROOT/current")" >> "${restarts}"`,
            HEALTH_TIMEOUT: "2",
            HEALTH_SETTLE: "2",
            ...env,
          },
        },
        (err, stdout, stderr) =>
          done({ code: err ? Number(err.code) : 0, output: stdout + stderr }),
      );
    });
  }

  const current = () => basename(readlinkSync(join(root, "current")));
  const releases = () => readdirSync(join(root, "releases")).sort();
  const restarted = () => readFileSync(restarts, "utf8").trim().split("\n");

  it("makes a healthy release current and keeps the newest three", async () => {
    release("20260101-000000");
    release("20260102-000000");
    activate("20260103-000000");

    const result = await apply(release("20260104-000000"));

    expect(result.code).toBe(0);
    expect(current()).toBe("20260104-000000");
    expect(releases()).toEqual(["20260102-000000", "20260103-000000", "20260104-000000"]);
    expect(restarted()).toEqual(["20260104-000000"]);
  });

  it("copies a release from elsewhere into releases/", async () => {
    const upload = release("upload", join(root, "somewhere"));

    const result = await apply(upload);

    expect(result.code).toBe(0);
    expect(releases()).toEqual([current()]);
    expect(current()).toMatch(/^\d{8}-\d{6}$/);
    expect(readFileSync(join(root, "current/main.js"), "utf8")).toBe("// upload\n");
  });

  it("restores the previous release when the new one is unhealthy", async () => {
    activate("20260101-000000");
    const bad = release("20260102-000000");
    writeFileSync(join(bad, "broken"), "");

    const result = await apply(bad);

    expect(result.code).toBe(1);
    expect(result.output).toContain("went back to 20260101-000000");
    expect(current()).toBe("20260101-000000");
    expect(restarted()).toEqual(["20260102-000000", "20260101-000000"]);
    // A release that failed must not push a good one out of the three that are kept.
    expect(releases()).toEqual(["20260101-000000"]);
  });

  it("rejects a release that is up once and then crashes", async () => {
    activate("20260101-000000");
    const seen = join(root, "seen");
    // Up on the first look at the new release, down afterwards.
    const flapping = `[ "$(basename "$(readlink "$KIOSK_ROOT/current")")" = 20260101-000000 ] || { [ ! -e "${seen}" ] && touch "${seen}"; }`;

    const result = await apply(release("20260102-000000"), { HEALTH_CMD: flapping });

    expect(result.code).toBe(1);
    expect(current()).toBe("20260101-000000");
  });

  it("rejects a release whose service keeps being restarted", async () => {
    activate("20260101-000000");
    // Always up, but a different process every time.
    const newProcess = `[ "$(basename "$(readlink "$KIOSK_ROOT/current")")" = 20260101-000000 ] || date +%N`;

    const result = await apply(release("20260102-000000"), { HEALTH_CMD: newProcess });

    expect(result.code).toBe(1);
    expect(current()).toBe("20260101-000000");
  });

  it("rolls back when the restart itself fails", async () => {
    activate("20260101-000000");
    const restart = `test "$(basename "$(readlink "$KIOSK_ROOT/current")")" = 20260101-000000`;

    const result = await apply(release("20260102-000000"), { RESTART_CMD: restart });

    expect(result.code).toBe(1);
    expect(current()).toBe("20260101-000000");
  });

  it("keeps an unhealthy first install and says what to do", async () => {
    const bad = release("20260101-000000");
    writeFileSync(join(bad, "broken"), "");

    const result = await apply(bad);

    expect(result.code).toBe(1);
    expect(result.output).toContain("no earlier release to go back to");
    expect(result.output).toContain("journalctl -u kiosk-agent");
    expect(existsSync(bad)).toBe(true);
    expect(current()).toBe("20260101-000000");
  });

  it("finishes the rollback after whoever was watching has gone", async () => {
    activate("20260101-000000");
    const bad = release("20260102-000000");
    writeFileSync(join(bad, "broken"), "");

    // `head` exits after one line, so every later message hits a broken pipe.
    await new Promise<void>((done) => {
      execFile(
        "bash",
        ["-c", `bash "${SCRIPT}" "${bad}" 2>&1 | head -n 1`],
        {
          env: {
            ...process.env,
            KIOSK_ROOT: root,
            HEALTH_CMD: HEALTHY,
            RESTART_CMD: "sleep 0.2",
            HEALTH_TIMEOUT: "1",
            HEALTH_SETTLE: "1",
          },
        },
        () => done(),
      );
    });

    expect(current()).toBe("20260101-000000");
    expect(releases()).toEqual(["20260101-000000"]);
  });

  it("changes nothing when the directory is not a release", async () => {
    activate("20260101-000000");

    const result = await apply(join(root, "nothing-here"));

    expect(result.code).toBe(1);
    expect(result.output).toContain("main.js");
    expect(current()).toBe("20260101-000000");
    expect(existsSync(restarts)).toBe(false);
  });
});
