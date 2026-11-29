import { createHash, hkdfSync } from "node:crypto";

const MIN_BYTES = 32;

/** Raised when SECRET_KEY is missing or too weak to protect device tokens. */
export class WeakSecretError extends Error {}

/**
 * Accepts base64 / base64url / hex encodings of 32+ random bytes, or a raw
 * string of 32+ bytes with reasonable variety. Returns the key material.
 */
export function parseSecretKey(value: string | undefined): Buffer {
  if (!value || value.trim() === "") {
    throw new WeakSecretError(
      "SECRET_KEY is required. Generate one with: pnpm run gen-secret (or: openssl rand -base64 32)",
    );
  }
  const v = value.trim();
  let material: Buffer | undefined;
  if (/^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0 && v.length >= MIN_BYTES * 2) {
    material = Buffer.from(v, "hex");
  } else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    const decoded = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (decoded.length >= MIN_BYTES) material = decoded;
  }
  if (!material) {
    const raw = Buffer.from(v, "utf8");
    if (raw.length < MIN_BYTES) {
      throw new WeakSecretError(
        `SECRET_KEY must be at least ${MIN_BYTES} bytes (got ${raw.length}). Generate one with: pnpm run gen-secret`,
      );
    }
    material = raw;
  }
  if (new Set(material).size < 12) {
    throw new WeakSecretError(
      "SECRET_KEY looks low-entropy (too few distinct bytes). Generate one with: pnpm run gen-secret",
    );
  }
  const lowered = v.toLowerCase();
  for (const bad of ["changeme", "change-me", "secret", "password", "example", "replace"]) {
    if (lowered.includes(bad)) {
      throw new WeakSecretError(
        `SECRET_KEY contains a placeholder word ("${bad}"). Generate a random one with: pnpm run gen-secret`,
      );
    }
  }
  return material;
}

/** Derives independent sub-keys so one secret can serve several purposes safely. */
export function deriveKey(master: Buffer, purpose: string, length = 32): Buffer {
  return Buffer.from(hkdfSync("sha256", master, "kiosk-fleet/v1", purpose, length));
}

/** Short, non-reversible fingerprint (for logs / diagnostics; never the key itself). */
export function fingerprint(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 8);
}
