import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config/env.js";
import { testEnv } from "../helpers.js";

const problems = (env: Record<string, string>): string[] => {
  try {
    loadConfig(env);
    return [];
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
};

describe("config and auth-mode safety", () => {
  it("defaults to oidc and refuses to start without its settings", () => {
    const p = problems({ SECRET_KEY: testEnv().SECRET_KEY as string });
    expect(p).toContain("AUTH_MODE=oidc requires OIDC_ISSUER");
    expect(p).toContain("AUTH_MODE=oidc requires PUBLIC_URL");
  });

  it("starts in oidc mode when configured, every user admin unless groups set", () => {
    const { config } = loadConfig(
      testEnv({
        AUTH_MODE: "oidc",
        OIDC_ISSUER: "https://auth.example.com/application/o/kiosk-fleet/",
        OIDC_CLIENT_ID: "id",
        OIDC_CLIENT_SECRET: "s",
        PUBLIC_URL: "https://kiosks.example.ts.net",
      }),
    );
    expect(config.auth.mode).toBe("oidc");
    expect(config.auth.cookieSecure).toBe(true);
    expect(config.auth.oidc?.adminGroup).toBeUndefined();
  });

  it("refuses to start without SECRET_KEY or with a weak one", () => {
    expect(problems({ AUTH_MODE: "none", HOST: "127.0.0.1" }).join()).toMatch(
      /SECRET_KEY is required/,
    );
    expect(problems(testEnv({ SECRET_KEY: "short" })).join()).toMatch(/at least 32 bytes/);
  });

  it("proxy mode refuses without TRUSTED_PROXY_IPS, or with trust-everything", () => {
    expect(problems(testEnv({ AUTH_MODE: "proxy" })).join()).toMatch(
      /refuses to start without TRUSTED_PROXY_IPS/,
    );
    expect(
      problems(testEnv({ AUTH_MODE: "proxy", TRUSTED_PROXY_IPS: "0.0.0.0/0" })).join(),
    ).toMatch(/must not trust every address/);
    expect(
      problems(testEnv({ AUTH_MODE: "proxy", TRUSTED_PROXY_IPS: "not-an-ip" })).join(),
    ).toMatch(/not an IP/);
    const { config } = loadConfig(
      testEnv({ AUTH_MODE: "proxy", TRUSTED_PROXY_IPS: "172.16.0.0/12, ::1" }),
    );
    expect(config.auth.proxy?.userHeader).toBe("x-authentik-username");
    expect(config.trustedProxies?.list.check("172.20.0.5", "ipv4")).toBe(true);
    expect(config.trustedProxies?.list.check("10.0.0.5", "ipv4")).toBe(false);
  });

  it("password mode requires a valid hash", () => {
    expect(problems(testEnv({ AUTH_MODE: "password" })).join()).toMatch(/ADMIN_PASSWORD_HASH/);
    expect(
      problems(testEnv({ AUTH_MODE: "password", ADMIN_PASSWORD_HASH: "hunter2" })).join(),
    ).toMatch(/scrypt/);
  });

  it("none mode refuses non-loopback binds unless explicitly acknowledged, and always warns", () => {
    expect(problems(testEnv({ AUTH_MODE: "none", HOST: "0.0.0.0" })).join()).toMatch(
      /refuses to start/,
    );
    const local = loadConfig(testEnv({ AUTH_MODE: "none", HOST: "127.0.0.1" }));
    expect(local.warnings.join()).toMatch(/AUTH IS DISABLED/);
    const ack = loadConfig(
      testEnv({ AUTH_MODE: "none", HOST: "0.0.0.0", I_UNDERSTAND_AUTH_IS_DISABLED: "true" }),
    );
    expect(ack.config.host).toBe("0.0.0.0");
    expect(ack.warnings.join()).toMatch(/AUTH IS DISABLED/);
  });

  it("none mode binds to loopback by default", () => {
    const env = testEnv({ AUTH_MODE: "none" });
    delete env.HOST;
    expect(loadConfig(env).config.host).toBe("127.0.0.1");
  });

  it("parses feature flags with documented defaults", () => {
    const { config } = loadConfig(testEnv());
    expect(config.features).toEqual({
      schedules: true,
      bulkActions: true,
      loadUrl: true,
      clearData: true,
      preview: true,
      activityLog: true,
      notifications: true,
    });
    expect(config.readOnly).toBe(false);
    expect(
      loadConfig(testEnv({ FEATURE_LOAD_URL: "false", READ_ONLY: "1" })).config.features.loadUrl,
    ).toBe(false);
    expect(problems(testEnv({ FEATURE_SCHEDULES: "maybe" })).join()).toMatch(/true or false/);
  });

  it("keeps v0.1.x ALERT_* settings only for a one-time import", () => {
    expect(loadConfig(testEnv()).config.legacyAlerts).toBeUndefined();
    const { config, warnings } = loadConfig(
      testEnv({ FEATURE_ALERTS: "true", ALERT_WEBHOOK_URL: "https://hooks.example.com/x" }),
    );
    expect(config.legacyAlerts).toEqual({
      enabled: true,
      webhookUrl: "https://hooks.example.com/x",
      offlineMinutes: 10,
      lowBatteryPercent: 20,
    });
    expect(warnings.join()).toMatch(/deprecated/);
    expect(problems(testEnv({ ALERT_WEBHOOK_URL: "ftp://x" })).join()).toMatch(/http\(s\)/);
  });

  it("rejects an invalid timezone", () => {
    expect(problems(testEnv({ TZ: "Mars/Olympus" })).join()).toMatch(/timezone/);
  });
});

describe("version", () => {
  it("package.json and APP_VERSION agree (bump both when releasing)", async () => {
    const { readFileSync } = await import("node:fs");
    const { APP_VERSION } = await import("../../src/meta.js");
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(APP_VERSION).toBe(pkg.version);
  });
});
