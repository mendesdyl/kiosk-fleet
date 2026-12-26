import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDownError } from "../../agent/src/browser.js";
import type { AgentCommand } from "../../agent/src/command.js";
import { Kiosk } from "../../agent/src/kiosk.js";
import { FakeDriver } from "./fake-driver.js";

const START = "http://kiosk-1.example.ts.net/start";

const on = (expireSeconds = 60, text = "Closed"): AgentCommand => ({
  type: "blackout",
  on: true,
  text,
  background: "#000000",
  foreground: "#FFFFFF",
  expireSeconds,
});
const off: AgentCommand = { type: "blackout", on: false };

let driver: FakeDriver;
let kiosk: Kiosk;
let errors: string[];

beforeEach(() => {
  vi.useFakeTimers();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args.join(" "));
  });
  driver = new FakeDriver();
  kiosk = new Kiosk(driver, START);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const visible = () => kiosk.blackout.visible;

describe("commands", () => {
  it.each([
    [{ type: "refresh" }, "reload"],
    [{ type: "home" }, `navigate ${START}`],
    [{ type: "backward" }, "back"],
    [{ type: "forward" }, "forward"],
    [{ type: "clearCache" }, "clearCache"],
    [{ type: "clearCookies" }, "clearCookies"],
    [{ type: "loadUrl", url: `${START}/x` }, `navigate ${START}/x`],
  ] as [AgentCommand, string][])("%o", async (command, call) => {
    await kiosk.run(command);
    expect(driver.calls).toEqual([call]);
  });

  it("passes on screenshots and whether the browser is up", async () => {
    expect((await kiosk.screenshot()).toString()).toBe("jpeg");
    expect(kiosk.browserUp).toBe(true);
    driver.crash();
    expect(kiosk.browserUp).toBe(false);
  });
});

describe("blackout", () => {
  it("is visible, then hides itself when it expires", async () => {
    await kiosk.run(on(60));
    expect(driver.cover).toContain("Closed");
    await advance(59_999);
    expect(visible()).toBe(true);
    await advance(1);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("replaces the first timer with the second blackout's", async () => {
    await kiosk.run(on(60, "First"));
    await advance(30_000);
    await kiosk.run(on(60, "Second"));
    await advance(30_000);
    expect(visible()).toBe(true);
    expect(driver.cover).toContain("Second");
    await advance(30_000);
    expect(visible()).toBe(false);
    expect(driver.calls.filter((c) => c === "hideCover")).toHaveLength(1);
  });

  it("returns after a restart and expires on the original schedule", async () => {
    await kiosk.run(on(60));
    await advance(10_000);
    driver.crash();
    expect(visible()).toBe(true);
    await advance(10_000);
    driver.restart();
    await advance(0);
    expect(driver.cover).toContain("Closed");
    await advance(39_999);
    expect(visible()).toBe(true);
    await advance(1);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("does not come back if it expired while Chromium was down", async () => {
    await kiosk.run(on(60));
    driver.crash();
    await advance(60_000);
    expect(visible()).toBe(false);
    expect(errors.join()).toContain("BrowserDownError");
    driver.restart();
    await advance(0);
    expect(driver.cover).toBeUndefined();
    expect(driver.calls.filter((c) => c === "showCover")).toHaveLength(1);
  });

  it("does not reapply one whose timer is overdue", async () => {
    await kiosk.run(on(60));
    driver.crash();
    // The clock moves without the timer firing, as after a suspend.
    vi.setSystemTime(Date.now() + 120_000);
    driver.restart();
    await advance(0);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("stays off when showing the cover fails", async () => {
    driver.failures.showCover = new Error("no");
    await expect(kiosk.run(on())).rejects.toThrow("no");
    expect(visible()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports nothing visible when a replacement fails", async () => {
    await kiosk.run(on());
    driver.failures.showCover = new Error("no");
    await expect(kiosk.run(on(90))).rejects.toThrow("no");
    expect(visible()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up, and says so, when it cannot be reapplied", async () => {
    await kiosk.run(on());
    driver.crash();
    driver.failures.showCover = new Error("page address in here");
    driver.restart();
    await advance(0);
    expect(visible()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(errors).toEqual(["Blackout could not be reapplied: Error"]);
  });

  it("keeps an active blackout when a replacement is sent during a restart", async () => {
    await kiosk.run(on(60, "First"));
    driver.crash();
    await advance(10_000);
    await expect(kiosk.run(on(600, "Second"))).rejects.toBeInstanceOf(BrowserDownError);
    expect(visible()).toBe(true);
    driver.restart();
    await advance(0);
    expect(driver.cover).toContain("First");
    await advance(49_999);
    expect(visible()).toBe(true);
    await advance(1);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("keeps a blackout when Chromium dies again while it is being reapplied", async () => {
    await kiosk.run(on(60));
    driver.crash();
    driver.failures.showCover = new BrowserDownError();
    driver.restart();
    await advance(10_000);
    expect(visible()).toBe(true);
    delete driver.failures.showCover;
    driver.crash();
    driver.restart();
    await advance(0);
    expect(driver.cover).toContain("Closed");
    await advance(49_999);
    expect(visible()).toBe(true);
    await advance(1);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("starts none while the browser is down", async () => {
    driver.crash();
    await expect(kiosk.run(on())).rejects.toBeInstanceOf(BrowserDownError);
    expect(visible()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    driver.restart();
    await advance(0);
    expect(driver.cover).toBeUndefined();
  });

  it("clears when turned off with the browser down, and does not return", async () => {
    await kiosk.run(on());
    driver.crash();
    await expect(kiosk.run(off)).rejects.toBeInstanceOf(BrowserDownError);
    expect(visible()).toBe(false);
    driver.restart();
    await advance(0);
    expect(driver.cover).toBeUndefined();
  });

  it("stays cleared when hiding the cover fails on expiry", async () => {
    await kiosk.run(on());
    driver.failures.hideCover = new Error("no");
    await advance(60_000);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
    expect(errors).toEqual(["Blackout did not lift: Error"]);
  });

  it("is never lifted by navigation", async () => {
    await kiosk.run(on());
    await kiosk.run({ type: "loadUrl", url: START });
    await kiosk.run({ type: "home" });
    await kiosk.run({ type: "refresh" });
    expect(visible()).toBe(true);
    expect(driver.calls).not.toContain("hideCover");
  });

  it("ends off when turned off while still being shown", async () => {
    const release = driver.hold();
    const shown = kiosk.run(on());
    const hidden = kiosk.run(off);
    await advance(0);
    release();
    await Promise.all([shown, hidden]);
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });

  it("ends on when turned on while still being hidden", async () => {
    await kiosk.run(on());
    const release = driver.hold();
    const hidden = kiosk.run(off);
    const shown = kiosk.run(on(60, "Again"));
    await advance(0);
    release();
    await Promise.all([hidden, shown]);
    expect(visible()).toBe(true);
    expect(driver.cover).toContain("Again");
  });

  it("is not lifted by the expiry of the blackout it replaces", async () => {
    await kiosk.run(on(60, "First"));
    const release = driver.hold();
    const second = kiosk.run(on(600, "Second"));
    await advance(60_000);
    release();
    await second;
    await advance(0);
    expect(visible()).toBe(true);
    expect(driver.cover).toContain("Second");
  });

  it("is not put back by a reapply that a later off overtakes", async () => {
    await kiosk.run(on());
    driver.crash();
    const release = driver.hold();
    driver.restart();
    const hidden = kiosk.run(off);
    await advance(0);
    release();
    await hidden;
    expect(visible()).toBe(false);
    expect(driver.cover).toBeUndefined();
  });
});
