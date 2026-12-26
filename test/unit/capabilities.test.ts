import { describe, expect, it } from "vitest";
import { sleepStrategy } from "../../src/core/sleep.js";
import {
  ACTION_KEYS,
  actionFromKey,
  actionKey,
  availableActions,
  featureAllows,
  supports,
} from "../../src/providers/capabilities.js";
import { getProvider, implementedProviders, listProviders } from "../../src/providers/registry.js";
import { CAPABILITIES, capabilities, ProviderError } from "../../src/providers/types.js";
import { testConfig } from "../helpers.js";

const kiosker = getProvider("kiosker");
if (!kiosker) throw new Error("kiosker missing");

describe("capability model", () => {
  it("states Kiosker's limits honestly", () => {
    expect(kiosker.capabilities.screenshot).toBe(false);
    expect(kiosker.capabilities.screenPower).toBe(false);
    expect(kiosker.capabilities.brightness).toBe(false);
    expect(kiosker.capabilities.blackout).toBe(true);
    expect(kiosker.screenshot).toBeUndefined();
    for (const c of CAPABILITIES) expect(typeof kiosker.capabilities[c]).toBe("boolean");
  });

  it("lists only supported, feature-enabled actions", () => {
    const all = availableActions(kiosker, testConfig().features);
    expect(all).toContain("refresh");
    expect(all).toContain("blackout.on");
    expect(all).not.toContain("screenPower.off");
    expect(all).not.toContain("brightness");
    const limited = availableActions(
      kiosker,
      testConfig({ FEATURE_LOAD_URL: "false", FEATURE_CLEAR_DATA: "false" }).features,
    );
    expect(limited).not.toContain("loadUrl");
    expect(limited).not.toContain("clearCache");
    expect(limited).not.toContain("clearCookies");
    expect(featureAllows("loadUrl", testConfig({ FEATURE_LOAD_URL: "false" }).features)).toBe(
      false,
    );
  });

  it("round-trips every action key", () => {
    for (const k of ACTION_KEYS) {
      const params =
        k === "loadUrl" ? { url: "https://example.com/" } : k === "brightness" ? { level: 50 } : {};
      expect(actionKey(actionFromKey(k, params))).toBe(k);
    }
    expect(() => actionFromKey("selfDestruct")).toThrow(/Unknown action/);
    expect(() => actionFromKey("loadUrl", { url: "javascript:alert(1)" })).toThrow();
  });

  it("supports() maps actions to capabilities", () => {
    expect(supports(kiosker, { type: "refresh" })).toBe(true);
    expect(supports(kiosker, { type: "screenPower", on: false })).toBe(false);
    expect(supports(kiosker, "screensaver.dismiss")).toBe(true);
  });

  it("registers planned providers as not implemented", async () => {
    expect(listProviders().map((p) => p.id)).toEqual([
      "kiosker",
      "kiosk-agent",
      "fully-kiosk",
      "freekiosk",
    ]);
    expect(implementedProviders().map((p) => p.id)).toEqual(["kiosker", "kiosk-agent"]);
    for (const id of ["fully-kiosk", "freekiosk"]) {
      const p = getProvider(id);
      expect(p?.implemented).toBe(false);
      const conn = {
        host: "127.0.0.1",
        port: 1,
        ssl: false,
        verifyTls: false,
        token: "x",
        settings: {},
      };
      const r = await p?.poll(conn, { timeoutMs: 100 });
      expect(r?.reachable).toBe(false);
      await expect(p?.execute(conn, { type: "refresh" }, { timeoutMs: 100 })).rejects.toMatchObject(
        { code: "not_implemented" },
      );
    }
  });

  it("chooses how to 'sleep' a display from capabilities", () => {
    expect(sleepStrategy(kiosker)?.kind).toBe("blackout");
    expect(
      sleepStrategy({ capabilities: capabilities(["screenPower", "status.screenOn", "blackout"]) })
        ?.kind,
    ).toBe("screenPower");
    expect(sleepStrategy({ capabilities: capabilities(["refresh"]) })).toBeNull();
  });

  it("marks only network-ish errors as retryable", () => {
    expect(new ProviderError("timeout", "x").retryable).toBe(true);
    expect(new ProviderError("unreachable", "x").retryable).toBe(true);
    expect(new ProviderError("unauthorized", "x").retryable).toBe(false);
    expect(new ProviderError("forbidden", "x").retryable).toBe(false);
  });
});
