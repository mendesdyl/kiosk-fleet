import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ACTION_INFO,
  ACTION_KEYS,
  type ActionKey,
  actionFromKey,
} from "../../src/providers/capabilities.js";
import {
  CAPABILITIES,
  type Connection,
  type KioskProvider,
  ProviderError,
} from "../../src/providers/types.js";

/**
 * The contract every provider must pass against a mock of its app. Give it the
 * provider and a harness that starts a mock and can take it offline.
 * See docs/adding-a-provider.md.
 */
export interface ContractHarness {
  conn: Connection;
  badTokenConn: Connection;
  goOffline(): Promise<void>;
  goOnline(): Promise<void>;
  close(): Promise<void>;
}

const SAMPLE_PARAMS: Partial<Record<ActionKey, Record<string, unknown>>> = {
  loadUrl: { url: "https://example.com/" },
  brightness: { level: 40 },
  "blackout.on": { expireSeconds: 60 },
};

export function providerContract(
  provider: KioskProvider,
  makeHarness: () => Promise<ContractHarness>,
): void {
  describe(`provider contract: ${provider.id}`, () => {
    let h: ContractHarness;
    const opts = { timeoutMs: 1500 };
    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(async () => {
      await h?.close();
    });

    it("declares identity, port and every capability flag", () => {
      expect(provider.id).toMatch(/^[a-z0-9-]+$/);
      expect(provider.displayName.length).toBeGreaterThan(0);
      expect(provider.defaultPort).toBeGreaterThan(0);
      for (const c of CAPABILITIES) expect(typeof provider.capabilities[c]).toBe("boolean");
      expect(provider.settingsSchema.safeParse({}).success).toBe(true);
    });

    it("has a screenshot() method exactly when it claims the capability", () => {
      expect(typeof provider.screenshot === "function").toBe(provider.capabilities.screenshot);
    });

    it("polls an online device", async () => {
      const r = await provider.poll(h.conn, opts);
      expect(r.reachable).toBe(true);
      if (!r.reachable) return;
      if (provider.capabilities["status.battery"]) expect(typeof r.snapshot.battery).toBe("number");
      if (provider.capabilities["status.blackout"])
        expect(typeof r.snapshot.blackout?.visible).toBe("boolean");
      if (provider.capabilities["status.screenOn"])
        expect(typeof r.snapshot.screenOn).toBe("boolean");
    });

    it("reports a bad token as unauthorized without throwing", async () => {
      const r = await provider.poll(h.badTokenConn, opts);
      expect(r.reachable).toBe(false);
      if (!r.reachable) expect(r.error.code).toBe("unauthorized");
      await expect(
        provider.execute(h.badTokenConn, { type: "refresh" }, opts),
      ).rejects.toMatchObject({ code: "unauthorized" });
    });

    for (const key of ACTION_KEYS) {
      const supported = provider.capabilities[ACTION_INFO[key].capability];
      it(`${supported ? "executes" : "rejects unsupported"} action ${key}`, async () => {
        const action = actionFromKey(key, SAMPLE_PARAMS[key] ?? {});
        if (supported) {
          await expect(provider.execute(h.conn, action, opts)).resolves.toBeUndefined();
        } else {
          const err = await provider.execute(h.conn, action, opts).catch((e) => e);
          expect(err).toBeInstanceOf(ProviderError);
          expect((err as ProviderError).code).toBe("unsupported");
        }
      });
    }

    it("treats an offline device as unreachable (retryable), never as a crash", async () => {
      await h.goOffline();
      try {
        const r = await provider.poll(h.conn, opts);
        expect(r.reachable).toBe(false);
        if (!r.reachable) expect(r.error.retryable).toBe(true);
        const err = await provider.execute(h.conn, { type: "refresh" }, opts).catch((e) => e);
        expect(err).toBeInstanceOf(ProviderError);
        expect((err as ProviderError).retryable).toBe(true);
      } finally {
        await h.goOnline();
      }
    });
  });
}
