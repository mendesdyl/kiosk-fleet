import { mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDownError, ChromiumDriver, launchChromium } from "../../agent/src/browser.js";
import { FakeChromium, NEVER } from "./fake-chromium.js";

const START = "http://kiosk-1.example.ts.net/start";
const OTHER = "http://kiosk-1.example.ts.net/other";

const FAKED = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const;

/** Lets the pipe streams deliver; timers stay under the test's control. */
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
};

const advance = async (ms: number) => {
  await settle();
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};

let chromium: FakeChromium;
let driver: ChromiumDriver;
let logs: string[];
let ups: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: [...FAKED] });
  chromium = new FakeChromium();
  logs = [];
  ups = 0;
  driver = new ChromiumDriver({
    launch: chromium.launch,
    startUrl: START,
    log: (msg) => logs.push(msg),
  });
  driver.onUp(() => ups++);
});

afterEach(async () => {
  const stopped = driver.stop();
  await advance(10_000);
  await stopped;
  vi.useRealTimers();
});

const started = async () => {
  driver.start();
  await settle();
  return chromium.current;
};

const urls = () => chromium.current.sent("Page.navigate").map((c) => c.params.url);

const event = async (method: string, params: object, sessionId?: string) => {
  chromium.current.emit(method, params, sessionId);
  await settle();
};

const onKiosk = (method: string, params: object) => event(method, params, "session-kiosk");

const request = (loaderId: string) =>
  onKiosk("Network.requestWillBeSent", {
    type: "Document",
    frameId: "kiosk",
    loaderId,
    request: { url: OTHER },
  });

const unreachableEvent = (url: string, loaderId: string) =>
  onKiosk("Page.frameNavigated", {
    frame: { id: "kiosk", loaderId, url: "chrome-error://chromewebdata/", unreachableUrl: url },
  });

const unreachable = async (url: string) => {
  await request("e");
  await unreachableEvent(url, "e");
};

const responseEvent = (status: number, over: object = {}) =>
  onKiosk("Network.responseReceived", {
    type: "Document",
    frameId: "kiosk",
    loaderId: "L1",
    response: { status, url: OTHER },
    ...over,
  });

const response = async (status: number, over: object = {}) => {
  await request("L1");
  await responseEvent(status, over);
};

const loaded = async (url = OTHER, loaderId = "L1", over: object = {}) => {
  await request(loaderId);
  await onKiosk("Page.frameNavigated", { frame: { id: "kiosk", loaderId, url, ...over } });
};

const popup = (method: "Created" | "InfoChanged", url: string, targetId = "pop") =>
  event(`Target.target${method}`, {
    targetInfo: { targetId, type: "page", url, openerId: "kiosk" },
  });

describe("starting", () => {
  it("attaches to the page only, opens the start page and reports up", async () => {
    const process = await started();
    expect(driver.up).toBe(true);
    expect(ups).toBe(1);
    expect(urls()).toEqual([START]);
    expect(process.sent("Target.attachToTarget").map((c) => c.params.targetId)).toEqual(["kiosk"]);
    expect(process.methods()).toContain("Network.enable");
    expect(process.methods()).toContain("Inspector.enable");
    expect(process.methods()).not.toContain("Target.setAutoAttach");
  });

  it("waits for the page to appear", async () => {
    let asked = 0;
    chromium.handlers["Target.getTargets"] = () => ({
      targetInfos: ++asked < 3 ? [] : [{ targetId: "kiosk", type: "page" }],
    });
    driver.start();
    await advance(250);
    await advance(250);
    expect(driver.up).toBe(true);
  });

  it("kills and restarts a Chromium that stalls while starting", async () => {
    chromium.handlers["Network.enable"] = () => NEVER;
    const first = await started();
    expect(driver.up).toBe(false);
    await advance(3000);
    expect(first.killed).toBe(true);
    delete chromium.handlers["Network.enable"];
    await advance(1000);
    expect(chromium.processes).toHaveLength(2);
    expect(driver.up).toBe(true);
    expect(ups).toBe(1);
  });

  it("gives up on a Chromium that never answers", async () => {
    chromium.handlers["Target.getTargets"] = () => NEVER;
    const first = await started();
    for (let i = 0; i < 20; i++) await advance(3000);
    expect(first.killed).toBe(true);
  });

  it("tries again when launching throws", async () => {
    let tries = 0;
    const broken = new ChromiumDriver({
      launch: () => {
        if (++tries === 1) throw new Error("EMFILE");
        return chromium.launch();
      },
      startUrl: START,
      log: () => {},
    });
    broken.start();
    await advance(1000);
    expect(broken.up).toBe(true);
    await broken.stop();
  });
});

describe("while down", () => {
  it.each([
    ["navigate", () => driver.navigate(OTHER)],
    ["reload", () => driver.reload()],
    ["back", () => driver.back()],
    ["forward", () => driver.forward()],
    ["showCover", () => driver.showCover("x")],
    ["hideCover", () => driver.hideCover()],
    ["clearCache", () => driver.clearCache()],
    ["clearCookies", () => driver.clearCookies()],
    ["screenshot", () => driver.screenshot()],
  ])("%s rejects with BrowserDownError", async (_, run) => {
    await expect(run()).rejects.toBeInstanceOf(BrowserDownError);
  });

  it("rejects a command that Chromium dies under", async () => {
    const process = await started();
    chromium.handlers["Network.clearBrowserCache"] = () => NEVER;
    const failure = expect(driver.clearCache()).rejects.toBeInstanceOf(BrowserDownError);
    await settle();
    process.exit();
    await failure;
  });
});

describe("commands", () => {
  it("navigate resolves within 300 ms when the reply never arrives", async () => {
    await started();
    chromium.handlers["Page.navigate"] = () => NEVER;
    let done = false;
    driver.navigate(OTHER).then(() => {
      done = true;
    });
    await advance(300);
    expect(done).toBe(true);
    await advance(5000);
  });

  it("navigate rejects on an immediate protocol error", async () => {
    await started();
    chromium.handlers["Page.navigate"] = () => {
      throw new Error("Cannot navigate");
    };
    await expect(driver.navigate(OTHER)).rejects.toThrow("Cannot navigate");
  });

  it("treats a connection failure in the reply as success", async () => {
    await started();
    chromium.handlers["Page.navigate"] = () => ({ errorText: "net::ERR_CONNECTION_REFUSED" });
    await expect(driver.navigate(OTHER)).resolves.toBeUndefined();
  });

  it("reloads, clears and captures the kiosk page", async () => {
    const process = await started();
    await driver.reload();
    await driver.clearCache();
    await driver.clearCookies();
    expect(process.methods()).toEqual(
      expect.arrayContaining(["Page.reload", "Network.clearBrowserCache"]),
    );
    expect(process.methods()).toContain("Network.clearBrowserCookies");
    expect((await driver.screenshot()).toString()).toBe("jpeg of session-kiosk");
    expect(process.sent("Page.captureScreenshot")[0]?.params).toEqual({
      format: "jpeg",
      quality: 70,
    });
  });

  it("goes back and forward through history, and not past either end", async () => {
    const process = await started();
    chromium.history = {
      currentIndex: 2,
      entries: [
        { id: 1, url: "about:blank" },
        { id: 2, url: START },
        { id: 3, url: OTHER },
      ],
    };
    await driver.back();
    await driver.forward();
    expect(process.sent("Page.navigateToHistoryEntry").map((c) => c.params.entryId)).toEqual([2]);
  });

  it("does not go back to the blank page Chromium started on", async () => {
    const process = await started();
    chromium.history = {
      currentIndex: 1,
      entries: [
        { id: 1, url: "about:blank" },
        { id: 2, url: START },
      ],
    };
    await driver.back();
    expect(process.sent("Page.navigateToHistoryEntry")).toEqual([]);
  });

  it("accepts beforeunload dialogs at once", async () => {
    const process = await started();
    await onKiosk("Page.javascriptDialogOpening", { type: "beforeunload" });
    expect(process.sent("Page.handleJavaScriptDialog")[0]?.params).toEqual({ accept: true });
  });

  it("dismisses another open dialog before navigating", async () => {
    const process = await started();
    await onKiosk("Page.javascriptDialogOpening", { type: "alert" });
    expect(process.sent("Page.handleJavaScriptDialog")).toEqual([]);
    await driver.navigate(OTHER);
    expect(process.methods().slice(-2)).toEqual(["Page.handleJavaScriptDialog", "Page.navigate"]);
    expect(process.sent("Page.handleJavaScriptDialog")[0]?.params).toEqual({ accept: false });
  });
});

describe("page failures", () => {
  it("retries an unreachable page every 30 seconds", async () => {
    await started();
    await unreachable(OTHER);
    await advance(29_999);
    expect(urls()).toEqual([START]);
    await advance(1);
    expect(urls()).toEqual([START, OTHER]);
    await unreachable(OTHER);
    await advance(30_000);
    expect(urls()).toEqual([START, OTHER, OTHER]);
    expect(logs.join()).not.toContain("example");
  });

  it("does not retry after a different navigate", async () => {
    await started();
    await unreachable(OTHER);
    await driver.navigate(START);
    await advance(60_000);
    expect(urls()).toEqual([START, START]);
  });

  it("stops retrying once a page loads", async () => {
    await started();
    await unreachable(OTHER);
    await loaded(OTHER, "L2");
    await advance(60_000);
    expect(urls()).toEqual([START]);
  });

  it("retries a 502, including its fragment", async () => {
    await started();
    await response(502);
    await loaded(OTHER, "L1", { urlFragment: "#view" });
    await advance(30_000);
    expect(urls()).toEqual([START, `${OTHER}#view`]);
  });

  it("schedules one retry for an empty 502", async () => {
    await started();
    await response(502);
    await unreachable(OTHER);
    await advance(30_000);
    await advance(30_000);
    expect(urls()).toEqual([START, OTHER]);
  });

  it.each([
    ["a 404", 404, {}],
    ["a failing frame inside the page", 502, { frameId: "child" }],
    ["a failing image", 502, { type: "Image" }],
  ])("does not retry %s", async (_, status, over) => {
    await started();
    await response(status, over);
    await loaded();
    await advance(60_000);
    expect(urls()).toEqual([START]);
  });

  it("ignores frames inside the page loading or failing", async () => {
    await started();
    await unreachable(OTHER);
    await onKiosk("Page.frameNavigated", { frame: { id: "child", parentId: "kiosk", url: START } });
    await advance(30_000);
    expect(urls()).toEqual([START, OTHER]);
  });

  const FRAGMENT = `${OTHER}#view`;
  const reloads = () => chromium.current.sent("Page.reload").length;

  it("retries a 502 on an address with a fragment", async () => {
    await started();
    chromium.site[FRAGMENT] = 502;
    await driver.navigate(FRAGMENT);
    await advance(30_000);
    expect(reloads()).toBe(1);
    await advance(30_000);
    expect(reloads()).toBe(2);
    delete chromium.site[FRAGMENT];
    await advance(30_000);
    await advance(60_000);
    expect(reloads()).toBe(3);
  });

  it("loads the address again when told to navigate to the failed one", async () => {
    await started();
    chromium.site[FRAGMENT] = 502;
    await driver.navigate(FRAGMENT);
    delete chromium.site[FRAGMENT];
    await driver.navigate(FRAGMENT);
    await settle();
    expect(reloads()).toBe(1);
    await advance(60_000);
    expect(urls()).toEqual([START, FRAGMENT, FRAGMENT]);
  });

  it("does not reload for a late reply once something newer was asked for", async () => {
    const process = await started();
    chromium.handlers["Page.navigate"] = () => NEVER;
    const first = driver.navigate(FRAGMENT);
    await advance(300);
    await first;
    delete chromium.handlers["Page.navigate"];
    await driver.navigate(START);
    const held = process.sent("Page.navigate")[1];
    if (!held) throw new Error("no call was held");
    process.answer(held, { frameId: "kiosk" });
    await settle();
    expect(reloads()).toBe(0);
  });

  it("keeps retrying while attempts come to nothing", async () => {
    await started();
    chromium.site[OTHER] = "refused";
    await driver.navigate(OTHER);
    chromium.site[OTHER] = "nothing";
    await advance(30_000);
    await advance(30_000);
    await advance(30_000);
    expect(urls()).toEqual([START, OTHER, OTHER, OTHER, OTHER]);
    delete chromium.site[OTHER];
    await advance(30_000);
    await advance(60_000);
    expect(urls()).toHaveLength(6);
  });

  it("keeps retrying after a navigate command that commits nothing", async () => {
    await started();
    chromium.site[OTHER] = "refused";
    await driver.navigate(OTHER);
    chromium.site[`${START}/file`] = "nothing";
    await driver.navigate(`${START}/file`);
    await advance(30_000);
    expect(urls().at(-1)).toBe(OTHER);
  });

  it("does not interrupt a slow page to retry the failed one", async () => {
    await started();
    chromium.site[OTHER] = "refused";
    await driver.navigate(OTHER);
    chromium.site[`${START}/slow`] = "pending";
    await driver.navigate(`${START}/slow`);
    await advance(30_000);
    await advance(30_000);
    expect(urls().at(-1)).toBe(`${START}/slow`);
  });

  it.each([
    ["502", () => responseEvent(502, { loaderId: "old" })],
    ["unreachable page", () => unreachableEvent(OTHER, "old")],
  ])("ignores a late %s from the previous page", async (_, late) => {
    await started();
    await driver.navigate(START);
    await late();
    await advance(60_000);
    expect(urls()).toEqual([START, START]);
  });

  it("retries a start page that is refused outright", async () => {
    chromium.handlers["Page.navigate"] = () => {
      throw new Error("Cannot navigate");
    };
    await started();
    delete chromium.handlers["Page.navigate"];
    await advance(30_000);
    expect(urls()).toEqual([START, START]);
    await advance(60_000);
    expect(urls()).toHaveLength(2);
  });

  it("retries a start page that comes to nothing", async () => {
    chromium.site[START] = "nothing";
    await started();
    await advance(30_000);
    await advance(30_000);
    expect(urls()).toEqual([START, START, START]);
  });

  it("reloads the kiosk page when it crashes", async () => {
    const process = await started();
    await onKiosk("Inspector.targetCrashed", {});
    expect(process.sent("Page.reload")).toHaveLength(1);
    expect(chromium.processes).toHaveLength(1);
  });

  it("restarts Chromium when a crashed page cannot be reloaded", async () => {
    const process = await started();
    chromium.handlers["Page.reload"] = () => NEVER;
    await onKiosk("Inspector.targetCrashed", {});
    await advance(3000);
    expect(process.killed).toBe(true);
  });

  it("restarts Chromium when the kiosk page is destroyed", async () => {
    const process = await started();
    await event("Target.targetDestroyed", { targetId: "kiosk" });
    expect(process.killed).toBe(true);
    await advance(1000);
    expect(driver.up).toBe(true);
    expect(ups).toBe(2);
  });
});

describe("health check", () => {
  const checks = () => chromium.current.sent("Browser.getVersion").length;
  const freeze = () => {
    chromium.handlers["Browser.getVersion"] = () => NEVER;
  };
  /** One check and the time its answer is allowed. */
  const oneCheck = async () => {
    await advance(27_000);
    await advance(3000);
  };

  it("never restarts a browser that answers", async () => {
    const process = await started();
    for (let i = 0; i < 20; i++) await advance(30_000);
    expect(checks()).toBe(20);
    expect(process.killed).toBe(false);
  });

  it("restarts after three checks in a row go unanswered", async () => {
    const process = await started();
    freeze();
    await advance(30_000);
    await advance(30_000);
    await advance(30_000);
    expect(process.killed).toBe(false);
    await advance(3000);
    expect(process.killed).toBe(true);
    delete chromium.handlers["Browser.getVersion"];
    await advance(1000);
    expect(chromium.processes).toHaveLength(2);
  });

  it("starts counting again after one answer", async () => {
    const process = await started();
    freeze();
    await advance(30_000);
    await oneCheck();
    delete chromium.handlers["Browser.getVersion"];
    await advance(30_000);
    freeze();
    await oneCheck();
    await oneCheck();
    expect(process.killed).toBe(false);
  });

  it("stops checking a process that is gone, and checks the new one afresh", async () => {
    const first = await started();
    freeze();
    await advance(30_000);
    await oneCheck();
    first.exit();
    await advance(1000);
    await advance(30_000);
    await oneCheck();
    expect(first.sent("Browser.getVersion")).toHaveLength(2);
    expect(chromium.current.killed).toBe(false);
  });

  // Seen on a tablet: Chromium answers everything, but nothing new reaches the screen.
  const freezePicture = () => {
    chromium.handlers["Page.captureScreenshot"] = () => NEVER;
  };

  it("restarts after three checks in a row find the picture frozen", async () => {
    const process = await started();
    freezePicture();
    await advance(30_000);
    await advance(30_000);
    await advance(30_000);
    expect(process.killed).toBe(false);
    await advance(3000);
    expect(process.killed).toBe(true);
    expect(logs).toContain("Stopping Chromium: the picture is frozen");
    delete chromium.handlers["Page.captureScreenshot"];
    await advance(1000);
    expect(chromium.processes).toHaveLength(2);
    expect(driver.up).toBe(true);
  });

  it("starts counting again after one good picture", async () => {
    const process = await started();
    freezePicture();
    await advance(30_000);
    await oneCheck();
    delete chromium.handlers["Page.captureScreenshot"];
    await advance(30_000);
    freezePicture();
    await oneCheck();
    await oneCheck();
    expect(process.killed).toBe(false);
  });

  it("checks the picture of the blackout while one is on", async () => {
    const process = await started();
    await driver.showCover("x");
    await advance(30_000);
    const pictures = process.sent("Page.captureScreenshot");
    expect(pictures.map((c) => c.sessionId)).toEqual(["session-tab-1"]);
  });

  it("does not take a page held by a dialog for a frozen one", async () => {
    const process = await started();
    await onKiosk("Page.javascriptDialogOpening", { type: "alert" });
    freezePicture();
    for (let i = 0; i < 5; i++) await advance(30_000);
    expect(process.killed).toBe(false);
  });

  it("leaves no timer behind on stop", async () => {
    await started();
    await driver.stop();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("crashes", () => {
  const crash = async () => {
    await onKiosk("Inspector.targetCrashed", {});
    await event("Target.targetCrashed", { targetId: "kiosk" });
  };
  const reloads = () => chromium.current.sent("Page.reload").length;

  it("reloads at once, then waits 30 seconds while the page keeps crashing", async () => {
    await started();
    await crash();
    expect(reloads()).toBe(1);
    await advance(1000);
    await crash();
    await advance(29_999);
    expect(reloads()).toBe(1);
    await advance(1);
    expect(reloads()).toBe(2);
    await advance(1000);
    await crash();
    await advance(29_000);
    expect(reloads()).toBe(2);
    await advance(1000);
    expect(reloads()).toBe(3);
    expect(chromium.processes).toHaveLength(1);
  });

  it("reloads at once when the last crash was long ago", async () => {
    await started();
    await crash();
    await advance(30_000);
    await crash();
    expect(reloads()).toBe(2);
  });

  it("drops the delayed reload on a navigation command", async () => {
    await started();
    await crash();
    await crash();
    await driver.navigate(OTHER);
    await advance(30_000);
    expect(reloads()).toBe(1);
  });

  it("restarts Chromium when the cover crashes", async () => {
    const process = await started();
    await driver.showCover("x");
    await event("Target.targetCrashed", { targetId: "tab-1" });
    expect(process.killed).toBe(true);
    await advance(1000);
    expect(chromium.processes).toHaveLength(2);
  });
});

describe("popups", () => {
  it("loads a new tab's address in the kiosk page, then closes it", async () => {
    const process = await started();
    await popup("Created", "");
    expect(process.sent("Target.closeTarget")).toEqual([]);
    await popup("InfoChanged", OTHER);
    await popup("InfoChanged", OTHER);
    expect(urls()).toEqual([START, OTHER]);
    expect(process.sent("Page.navigate").at(-1)?.sessionId).toBe("session-kiosk");
    expect(process.sent("Target.closeTarget").map((c) => c.params.targetId)).toEqual(["pop"]);
    await advance(30_000);
    expect(process.sent("Target.closeTarget")).toHaveLength(1);
  });

  it.each(["about:blank", "file:///etc/passwd"])(
    "closes a tab that only has '%s' without loading it",
    async (url) => {
      const process = await started();
      await popup("Created", "");
      await popup("InfoChanged", url);
      await advance(9999);
      expect(process.sent("Target.closeTarget")).toEqual([]);
      await advance(1);
      expect(process.sent("Target.closeTarget")).toHaveLength(1);
      expect(urls()).toEqual([START]);
    },
  );

  it("waits for a slow server before giving up on a tab", async () => {
    const process = await started();
    await popup("Created", "");
    await advance(29_999);
    expect(process.sent("Target.closeTarget")).toEqual([]);
    await popup("InfoChanged", OTHER);
    expect(urls()).toEqual([START, OTHER]);
  });

  it("closes a tab that never reports an address", async () => {
    const process = await started();
    await popup("Created", "");
    await advance(30_000);
    expect(process.sent("Target.closeTarget")).toHaveLength(1);
  });

  const windowOpen = (url: string, userGesture = true) =>
    onKiosk("Page.windowOpen", { url, userGesture });
  const closed = () => chromium.current.sent("Target.closeTarget").map((c) => c.params.targetId);

  it("loads the announced address at once and closes the tab as soon as it appears", async () => {
    await started();
    await windowOpen(OTHER);
    expect(urls()).toEqual([START, OTHER]);
    await popup("Created", "");
    expect(closed()).toEqual(["pop"]);
    await popup("InfoChanged", OTHER);
    expect(urls()).toEqual([START, OTHER]);
    expect(closed()).toEqual(["pop"]);
  });

  it("does the same when the tab appears before the announcement", async () => {
    await started();
    await popup("Created", "");
    await windowOpen(OTHER);
    await popup("InfoChanged", OTHER);
    expect(urls()).toEqual([START, OTHER]);
    expect(closed()).toEqual(["pop"]);
  });

  it("does not navigate again for an announcement that follows the tab's address", async () => {
    await started();
    await popup("Created", OTHER);
    await windowOpen(OTHER);
    expect(urls()).toEqual([START, OTHER]);
  });

  it("pairs each of two tabs with its own announcement", async () => {
    await started();
    await windowOpen(OTHER);
    await windowOpen(START);
    await popup("Created", "", "one");
    await popup("Created", "", "two");
    expect(urls()).toEqual([START, OTHER, START]);
    expect(closed()).toEqual(["one", "two"]);
  });

  it("leaves a tab announced without an address to report one itself", async () => {
    await started();
    await windowOpen("about:blank");
    await popup("Created", "");
    expect(closed()).toEqual([]);
    await popup("InfoChanged", OTHER);
    expect(urls()).toEqual([START, OTHER]);
  });

  it("forgets an announcement no tab followed", async () => {
    await started();
    await windowOpen(OTHER);
    await advance(5000);
    await popup("Created", "");
    expect(closed()).toEqual([]);
  });

  it("ignores the announcement of a tab Chromium blocked", async () => {
    await started();
    await windowOpen(OTHER, false);
    expect(urls()).toEqual([START]);
    await popup("Created", "");
    expect(closed()).toEqual([]);
  });

  it("brings the page forward and tries again when a tab does not close", async () => {
    const process = await started();
    let tries = 0;
    chromium.handlers["Target.closeTarget"] = () => (++tries === 1 ? NEVER : {});
    await popup("Created", OTHER);
    await advance(3000);
    expect(closed()).toEqual(["pop", "pop"]);
    expect(process.sent("Target.activateTarget").at(-1)?.params).toEqual({ targetId: "kiosk" });
    expect(process.killed).toBe(false);
  });

  it("restarts Chromium when a tab cannot be closed", async () => {
    const process = await started();
    await driver.showCover("x");
    chromium.handlers["Target.closeTarget"] = () => NEVER;
    await popup("Created", OTHER);
    for (let i = 0; i < 3; i++) {
      await advance(3000);
      expect(process.sent("Target.activateTarget").at(-1)?.params).toEqual({ targetId: "tab-1" });
    }
    expect(process.killed).toBe(true);
  });

  it("keeps the cover in front of an announced tab", async () => {
    const process = await started();
    await driver.showCover("x");
    await windowOpen(OTHER);
    const before = process.calls.length;
    await popup("Created", "");
    expect(process.calls.slice(before).map((c) => [c.method, c.params.targetId])).toEqual([
      ["Target.activateTarget", "tab-1"],
      ["Target.closeTarget", "pop"],
      ["Target.activateTarget", "tab-1"],
    ]);
  });

  it("keeps the cover in front", async () => {
    const process = await started();
    await driver.showCover("x");
    const before = process.calls.length;
    await popup("Created", "");
    expect(process.calls.slice(before)).toEqual([
      { method: "Target.activateTarget", params: { targetId: "tab-1" } },
    ]);
    await popup("InfoChanged", OTHER);
    expect(process.sent("Target.activateTarget").at(-1)?.params).toEqual({ targetId: "tab-1" });
    expect(process.methods().at(-1)).toBe("Target.activateTarget");
  });

  it("leaves tabs without an opener alone", async () => {
    const process = await started();
    await event("Target.targetCreated", {
      targetInfo: { targetId: "tab-1", type: "page", url: "about:blank" },
    });
    await advance(30_000);
    expect(process.sent("Target.closeTarget")).toEqual([]);
  });
});

describe("cover", () => {
  it("uses one tab however often it is shown", async () => {
    const process = await started();
    await driver.showCover("<p>one</p>");
    await driver.showCover("<p>two</p>");
    expect(process.sent("Target.createTarget")).toHaveLength(1);
    expect(process.sent("Page.setDocumentContent").map((c) => c.params)).toEqual([
      { frameId: "tab-1", html: "<p>one</p>" },
      { frameId: "tab-1", html: "<p>two</p>" },
    ]);
    expect((await driver.screenshot()).toString()).toBe("jpeg of session-tab-1");
  });

  it("activates the kiosk page before closing the cover", async () => {
    const process = await started();
    await driver.showCover("x");
    const before = process.calls.length;
    await driver.hideCover();
    expect(process.calls.slice(before)).toEqual([
      { method: "Target.activateTarget", params: { targetId: "kiosk" } },
      { method: "Target.closeTarget", params: { targetId: "tab-1" } },
    ]);
    await driver.hideCover();
    expect(process.sent("Target.closeTarget")).toHaveLength(1);
  });

  it("runs show and hide in the order they were asked", async () => {
    const process = await started();
    await Promise.all([driver.showCover("a"), driver.hideCover(), driver.showCover("b")]);
    const order = process
      .methods()
      .filter((m) => m === "Target.createTarget" || m === "Target.closeTarget");
    expect(order).toEqual(["Target.createTarget", "Target.closeTarget", "Target.createTarget"]);
    expect((await driver.screenshot()).toString()).toBe("jpeg of session-tab-2");
  });

  it.each(["Target.createTarget", "Page.setDocumentContent", "Target.activateTarget"])(
    "leaves no tab behind when %s fails",
    async (method) => {
      const process = await started();
      chromium.handlers[method] = (call) => {
        if (call.params.targetId === "kiosk") return {};
        throw new Error("no");
      };
      chromium.handlers["Target.getTargets"] = () => ({
        targetInfos: [
          { targetId: "kiosk", type: "page" },
          { targetId: "tab-1", type: "page" },
        ],
      });
      await expect(driver.showCover("x")).rejects.toThrow("no");
      expect(process.sent("Target.closeTarget").map((c) => c.params.targetId)).toEqual(["tab-1"]);
      expect(process.sent("Target.activateTarget").at(-1)?.params).toEqual({ targetId: "kiosk" });
      expect((await driver.screenshot()).toString()).toBe("jpeg of session-kiosk");
      expect(driver.up).toBe(true);
    },
  );

  it("restarts Chromium when a failed cover cannot be cleared away", async () => {
    const process = await started();
    chromium.handlers["Target.createTarget"] = () => NEVER;
    chromium.handlers["Target.getTargets"] = () => NEVER;
    const failure = expect(driver.showCover("x")).rejects.toThrow("timed out");
    await advance(3000);
    await advance(3000);
    await failure;
    expect(process.killed).toBe(true);
  });

  it("leaves no cover behind when closing it fails", async () => {
    const process = await started();
    await driver.showCover("x");
    let tries = 0;
    chromium.handlers["Target.closeTarget"] = () => (++tries === 1 ? NEVER : {});
    chromium.handlers["Target.getTargets"] = () => ({
      targetInfos: [
        { targetId: "kiosk", type: "page" },
        { targetId: "tab-1", type: "page" },
      ],
    });
    const hidden = driver.hideCover();
    await advance(3000);
    await hidden;
    expect(tries).toBe(2);
    const before = process.calls.length;
    await popup("Created", "");
    expect(process.calls.slice(before)).toEqual([]);
  });

  it("restarts Chromium when the cover cannot be closed at all", async () => {
    const process = await started();
    await driver.showCover("x");
    chromium.handlers["Target.closeTarget"] = () => NEVER;
    chromium.handlers["Target.getTargets"] = () => ({
      targetInfos: [{ targetId: "tab-1", type: "page" }],
    });
    const failure = expect(driver.hideCover()).rejects.toThrow("timed out");
    await advance(3000);
    await advance(3000);
    await failure;
    expect(process.killed).toBe(true);
  });

  it("closes the cover even when the page cannot be brought forward first", async () => {
    const process = await started();
    await driver.showCover("x");
    let asked = 0;
    chromium.handlers["Target.activateTarget"] = () => {
      if (++asked === 1) throw new Error("no");
      return {};
    };
    chromium.handlers["Target.getTargets"] = () => ({
      targetInfos: [
        { targetId: "kiosk", type: "page" },
        { targetId: "tab-1", type: "page" },
      ],
    });
    await driver.hideCover();
    expect(process.sent("Target.closeTarget").map((c) => c.params.targetId)).toEqual(["tab-1"]);
    expect(driver.up).toBe(true);
    await driver.screenshot();
    expect(process.sent("Page.captureScreenshot")[0]?.sessionId).toBe("session-kiosk");
  });

  it("restarts Chromium when the page cannot be brought forward at all", async () => {
    const process = await started();
    await driver.showCover("x");
    chromium.handlers["Target.activateTarget"] = () => {
      throw new Error("no");
    };
    await expect(driver.hideCover()).rejects.toThrow("no");
    expect(process.killed).toBe(true);
  });

  it("forgets a cover that was closed from outside", async () => {
    const process = await started();
    await driver.showCover("x");
    await event("Target.targetDestroyed", { targetId: "tab-1" });
    await driver.showCover("y");
    expect(process.sent("Target.createTarget")).toHaveLength(2);
    expect(driver.up).toBe(true);
  });
});

describe("restarting", () => {
  it("restarts after 1, 2, 4, 8, 16, 30 and 30 seconds", async () => {
    await started();
    for (const seconds of [1, 2, 4, 8, 16, 30, 30]) {
      const count = chromium.processes.length;
      chromium.current.exit();
      expect(driver.up).toBe(false);
      await advance(seconds * 1000 - 1);
      expect(chromium.processes).toHaveLength(count);
      await advance(1);
      expect(chromium.processes).toHaveLength(count + 1);
    }
    expect(urls()).toEqual([START]);
    expect(ups).toBe(8);
  });

  it("starts the delays again after 60 seconds of healthy running", async () => {
    await started();
    chromium.current.exit();
    await advance(1000);
    await advance(60_000);
    chromium.current.exit();
    await advance(1000);
    expect(chromium.processes).toHaveLength(3);
  });

  it("restarts once when the pipe closes and the process then exits", async () => {
    const first = await started();
    first.input.end();
    await settle();
    expect(first.killed).toBe(true);
    first.exit();
    await advance(60_000);
    expect(chromium.processes).toHaveLength(2);
    expect(driver.up).toBe(true);
  });

  it("does not start a second Chromium while the first is still running", async () => {
    const first = await started();
    first.diesWhenKilled = false;
    await event("Target.targetDestroyed", { targetId: "kiosk" });
    await advance(60_000);
    expect(chromium.processes).toHaveLength(1);
    first.exit();
    await advance(1000);
    expect(chromium.processes).toHaveLength(2);
  });

  it("ignores events and timers left from the old process", async () => {
    const first = await started();
    await unreachable(OTHER);
    await popup("Created", "");
    first.exit();
    await advance(1000);
    first.emit("Target.targetDestroyed", { targetId: "kiosk" });
    first.emit("Inspector.targetCrashed", {}, "session-kiosk");
    first.exit();
    await advance(60_000);
    expect(chromium.processes).toHaveLength(2);
    expect(chromium.current.killed).toBe(false);
    expect(urls()).toEqual([START]);
    expect(chromium.current.methods()).not.toContain("Target.closeTarget");
    expect(chromium.current.methods()).not.toContain("Page.reload");
  });

  it("opens no cover by itself after a restart", async () => {
    await started();
    await driver.showCover("x");
    chromium.current.exit();
    await advance(1000);
    expect(chromium.current.methods()).not.toContain("Target.createTarget");
    expect((await driver.screenshot()).toString()).toBe("jpeg of session-kiosk");
  });

  it("does not restart after stop", async () => {
    const first = await started();
    await driver.stop();
    await advance(60_000);
    expect(first.killed).toBe(true);
    expect(chromium.processes).toHaveLength(1);
    expect(driver.up).toBe(false);
  });

  it("cancels a pending restart on stop", async () => {
    await started();
    chromium.current.exit();
    await driver.stop();
    await advance(60_000);
    expect(chromium.processes).toHaveLength(1);
  });
});

describe("launchChromium", () => {
  it("reports a missing binary as an exit and removes the stale lock", async () => {
    vi.useRealTimers();
    const profileDir = mkdtempSync(join(tmpdir(), "kiosk-profile-"));
    symlinkSync("old-host-123", join(profileDir, "SingletonLock"));
    const process = launchChromium({ chromiumPath: "/nonexistent/chromium", profileDir })();
    await new Promise<void>((resolve) => process.onExit(resolve));
    expect(readdirSync(profileDir)).toEqual([]);
    vi.useFakeTimers({ toFake: [...FAKED] });
    process.kill();
  });
});

describe("a run that has been given up on", () => {
  it("arms no timer when a command's reply arrives just before the page is closed", async () => {
    const process = await started();
    process.diesWhenKilled = false;
    await unreachable(OTHER);
    chromium.history = {
      currentIndex: 1,
      entries: [
        { id: 1, url: START },
        { id: 2, url: OTHER },
      ],
    };
    chromium.handlers["Page.getNavigationHistory"] = () => NEVER;
    const back = driver.back().catch(() => {});
    await settle();
    const [call] = process.sent("Page.getNavigationHistory");
    if (!call) throw new Error("The history was not asked for");
    // Both in one turn, so the command carries on only after the run is dead.
    process.answer(call, chromium.history);
    process.emit("Target.targetDestroyed", { targetId: "kiosk" });
    await back;
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    process.exit();
  });
});
