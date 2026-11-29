import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, parsePasswordHash, verifyPassword } from "../../src/crypto/password.js";
import { deriveKey, parseSecretKey, WeakSecretError } from "../../src/crypto/secret-key.js";
import { SecretBox } from "../../src/crypto/secretbox.js";

describe("SECRET_KEY parsing", () => {
  it("rejects missing, short, low-entropy and placeholder keys", () => {
    expect(() => parseSecretKey(undefined)).toThrow(WeakSecretError);
    expect(() => parseSecretKey("")).toThrow(/required/);
    expect(() => parseSecretKey("too-short")).toThrow(/at least 32 bytes/);
    expect(() => parseSecretKey("a".repeat(64))).toThrow(/low-entropy/);
    expect(() => parseSecretKey("changeme-changeme-changeme-changeme-1234567")).toThrow(
      /placeholder/,
    );
  });
  it("accepts base64, base64url and hex encodings of 32 random bytes", () => {
    const raw = randomBytes(32);
    expect(parseSecretKey(raw.toString("base64")).equals(raw)).toBe(true);
    expect(parseSecretKey(raw.toString("base64url")).equals(raw)).toBe(true);
    expect(parseSecretKey(raw.toString("hex")).equals(raw)).toBe(true);
  });
  it("derives distinct sub-keys per purpose", () => {
    const k = randomBytes(32);
    expect(deriveKey(k, "a").equals(deriveKey(k, "b"))).toBe(false);
    expect(deriveKey(k, "a").equals(deriveKey(k, "a"))).toBe(true);
  });
});

describe("SecretBox (AES-256-GCM)", () => {
  const box = new SecretBox(randomBytes(32));
  it("round-trips and never contains the plaintext", () => {
    const sealed = box.seal("device-token-123", "aad");
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("device-token-123");
    expect(box.open(sealed, "aad")).toBe("device-token-123");
  });
  it("uses a fresh IV every time", () => {
    expect(box.seal("x")).not.toBe(box.seal("x"));
  });
  it("detects tampering, wrong AAD and wrong key", () => {
    const sealed = box.seal("secret", "aad");
    const buf = Buffer.from(sealed.slice(3), "base64url");
    buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 1;
    expect(() => box.open(`v1:${buf.toString("base64url")}`, "aad")).toThrow();
    expect(() => box.open(sealed, "other")).toThrow();
    expect(() => new SecretBox(randomBytes(32)).open(sealed, "aad")).toThrow();
    expect(() => box.open("v0:abc")).toThrow(/Unsupported/);
  });
  it("requires a 32-byte key", () => {
    expect(() => new SecretBox(randomBytes(16))).toThrow();
  });
});

describe("admin password hashing (scrypt)", () => {
  const fast = { N: 2 ** 14, r: 8, p: 1 };
  it("hashes and verifies", async () => {
    const h = await hashPassword("correct horse battery", fast);
    expect(h).toMatch(/^scrypt:16384:8:1:/);
    expect(h).not.toContain("$");
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("wrong horse battery", h)).toBe(false);
  });
  it("rejects short passwords and malformed hashes", async () => {
    await expect(hashPassword("short", fast)).rejects.toThrow(/12 characters/);
    expect(() => parsePasswordHash("plaintext")).toThrow();
    expect(() =>
      parsePasswordHash("scrypt:1024:8:1:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAA=="),
    ).toThrow(/N/);
  });
});
