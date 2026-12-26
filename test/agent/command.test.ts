import { describe, expect, it } from "vitest";
import { parseCommand } from "../../agent/src/command.js";

const statusOf = (raw: unknown) => {
  const parsed = parseCommand(raw);
  return parsed.ok ? 200 : parsed.status;
};

describe("parseCommand", () => {
  it.each(["refresh", "home", "forward", "backward", "clearCache", "clearCookies"])(
    "accepts %s",
    (type) => {
      expect(parseCommand({ type })).toEqual({ ok: true, command: { type } });
    },
  );

  it("fills in blackout defaults", () => {
    expect(parseCommand({ type: "blackout", on: true })).toEqual({
      ok: true,
      command: {
        type: "blackout",
        on: true,
        text: "",
        background: "#000000",
        foreground: "#FFFFFF",
        expireSeconds: 86400,
      },
    });
  });

  it("keeps blackout values and drops the icon", () => {
    const given = {
      type: "blackout",
      on: true,
      text: "Closed",
      background: "#112233",
      foreground: "#aabbcc",
      expireSeconds: 604800,
    };
    expect(parseCommand({ ...given, icon: "moon" })).toEqual({ ok: true, command: given });
  });

  it("turns a blackout off", () => {
    expect(parseCommand({ type: "blackout", on: false })).toEqual({
      ok: true,
      command: { type: "blackout", on: false },
    });
  });

  it.each([
    { expireSeconds: 0 },
    { expireSeconds: 1.5 },
    { expireSeconds: 604801 },
    { expireSeconds: "60" },
    { text: "a".repeat(201) },
    { text: 5 },
    { background: "black" },
    { foreground: "#fff" },
    { icon: 1 },
    { on: "yes" },
  ])("rejects blackout with %j", (extra) => {
    expect(statusOf({ type: "blackout", on: true, ...extra })).toBe(400);
  });

  it("accepts an http(s) address, trimmed", () => {
    expect(parseCommand({ type: "loadUrl", url: " https://kiosk-1.example.ts.net/a " })).toEqual({
      ok: true,
      command: { type: "loadUrl", url: "https://kiosk-1.example.ts.net/a" },
    });
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd", "http://", "example", undefined])(
    "rejects loadUrl %j",
    (url) => {
      expect(statusOf({ type: "loadUrl", url })).toBe(400);
    },
  );

  it.each([null, [], "refresh", {}, { type: "nope" }])("rejects %j", (raw) => {
    expect(statusOf(raw)).toBe(400);
  });

  it.each([
    { type: "screenPower", on: true },
    { type: "brightness", level: 50 },
    { type: "screensaver", mode: "dismiss" },
  ])("reports $type as unsupported", (raw) => {
    expect(statusOf(raw)).toBe(422);
  });

  it.each([
    { type: "screenPower" },
    { type: "brightness", level: 101 },
    { type: "screensaver", mode: "x" },
  ])("treats a malformed $type as invalid", (raw) => {
    expect(statusOf(raw)).toBe(400);
  });
});
