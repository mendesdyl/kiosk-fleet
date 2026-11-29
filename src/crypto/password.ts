import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const DEFAULTS = { N: 2 ** 17, r: 8, p: 1 };
const KEYLEN = 32;

function maxmem(N: number, r: number): number {
  return 128 * N * r * 2;
}

/** Hash format: scrypt:N:r:p:saltB64:hashB64 (":" avoids "$" escaping in env files). */
export async function hashPassword(password: string, params = DEFAULTS): Promise<string> {
  if (password.length < 12) throw new Error("Password must be at least 12 characters");
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, {
    ...params,
    maxmem: maxmem(params.N, params.r),
  });
  return [
    "scrypt",
    params.N,
    params.r,
    params.p,
    salt.toString("base64url"),
    hash.toString("base64url"),
  ].join(":");
}

export interface ParsedHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

export function parsePasswordHash(encoded: string): ParsedHash {
  const parts = encoded.trim().split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    throw new Error(
      "ADMIN_PASSWORD_HASH must look like scrypt:N:r:p:salt:hash (use pnpm run hash-password)",
    );
  }
  const [, n, r, p, salt, hash] = parts as [string, string, string, string, string, string];
  const parsed = {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    salt: Buffer.from(salt, "base64"),
    hash: Buffer.from(hash, "base64"),
  };
  if (!Number.isInteger(parsed.N) || parsed.N < 2 ** 14 || (parsed.N & (parsed.N - 1)) !== 0) {
    throw new Error("ADMIN_PASSWORD_HASH has an invalid or too-small scrypt N");
  }
  if (parsed.salt.length < 16 || parsed.hash.length < 16) {
    throw new Error("ADMIN_PASSWORD_HASH salt/hash too short");
  }
  return parsed;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const h = parsePasswordHash(encoded);
  const candidate = await scrypt(password, h.salt, h.hash.length, {
    N: h.N,
    r: h.r,
    p: h.p,
    maxmem: maxmem(h.N, h.r),
  });
  return candidate.length === h.hash.length && timingSafeEqual(candidate, h.hash);
}
