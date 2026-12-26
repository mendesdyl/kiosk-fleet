import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../../agent/src/config.js";

const token = "mock-token-1".padEnd(32, "x");
const base = { listenHost: "100.64.0.10", token, startUrl: "https://kiosk-1.example.ts.net/" };

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a throw");
}

describe("parseConfig", () => {
  it("fills in the default port and paths", () => {
    expect(parseConfig(base)).toEqual({
      ...base,
      port: 8090,
      chromiumPath: "/usr/bin/chromium",
      profileDir: "/var/lib/kiosk-agent/profile",
    });
  });

  it("keeps values that are given", () => {
    const given = { ...base, port: 9000, chromiumPath: "/opt/chromium", profileDir: "/tmp/p" };
    expect(parseConfig(given)).toEqual(given);
  });

  it.each([null, [], "text"])("rejects %j as a config", (raw) => {
    expect(() => parseConfig(raw)).toThrow(/object/);
  });

  it.each([
    "",
    "0.0.0.0",
    "::",
    "[::]",
    "0",
    "0:0:0:0:0:0:0:0",
    "::0",
    "::ffff:0.0.0.0",
    "::ffff:0:0",
    "::%lo0",
    "0::%1",
    "kiosk-1",
    undefined,
  ])("rejects listenHost %j", (listenHost) => {
    const msg = messageOf(() => parseConfig({ ...base, listenHost }));
    expect(msg).toContain("listenHost");
    expect(msg).not.toContain(token);
  });

  it.each(["100.64.0.10", "fd7a:115c:a1e0::1", "127.0.0.1", "::1"])(
    "accepts listenHost %j",
    (listenHost) => {
      expect(parseConfig({ ...base, listenHost }).listenHost).toBe(listenHost);
    },
  );

  it.each([0, 65536, 1.5, "8090"])("rejects port %j", (port) => {
    expect(() => parseConfig({ ...base, port })).toThrow(/port/);
  });

  it("rejects a short token without repeating it", () => {
    const short = "mock-token-1".padEnd(31, "x");
    const msg = messageOf(() => parseConfig({ ...base, token: short }));
    expect(msg).toContain("token");
    expect(msg).not.toContain(short);
  });

  it.each(["file:///etc/passwd", "not a url", undefined])("rejects startUrl %j", (startUrl) => {
    const msg = messageOf(() => parseConfig({ ...base, startUrl }));
    expect(msg).toContain("startUrl");
    expect(msg).not.toContain(token);
  });

  it.each(["chromiumPath", "profileDir"])("rejects an empty %s", (field) => {
    expect(() => parseConfig({ ...base, [field]: "" })).toThrow(field);
  });
});

describe("loadConfig", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-config-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a JSON file", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify(base));
    expect(loadConfig(path).token).toBe(token);
  });

  it("does not quote a broken file, which holds the token", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, `{"token": ${token}}`);
    const msg = messageOf(() => loadConfig(path));
    expect(msg).toContain("not valid JSON");
    expect(msg).not.toContain("mock");
  });
});
