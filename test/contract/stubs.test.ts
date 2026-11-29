import { describe, expect, it } from "vitest";
import { getProvider } from "../../src/providers/registry.js";

describe("planned providers", () => {
  for (const id of ["fully-kiosk", "freekiosk"]) {
    it(`${id} is registered as a documented, not-implemented stub`, () => {
      const p = getProvider(id);
      expect(p).toBeDefined();
      expect(p?.implemented).toBe(false);
      expect(p?.platform).toBe("Android");
    });
    // When implementing: write a mock of the app's API and call providerContract(provider, harness).
    it.todo(`${id} passes the provider contract against a mock`);
  }
});
