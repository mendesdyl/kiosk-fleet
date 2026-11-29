import type { Context } from "hono";
import type { Config } from "../config/env.js";

type NodeEnv = { incoming?: { socket?: { remoteAddress?: string } } };

export function normalizeIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  return ip.startsWith("::ffff:") && ip.includes(".") ? ip.slice(7) : ip;
}

/** The TCP peer address (the reverse proxy, if there is one). */
export function socketAddress(c: Context): string | undefined {
  const env = c.env as NodeEnv | undefined;
  return normalizeIp(env?.incoming?.socket?.remoteAddress);
}

export function isTrustedProxy(config: Config, ip: string | undefined): boolean {
  if (!ip || !config.trustedProxies) return false;
  const type = ip.includes(":") ? "ipv6" : "ipv4";
  return config.trustedProxies.list.check(ip, type);
}

/**
 * Best-effort client IP for rate limiting: X-Forwarded-For is honoured only
 * when the TCP peer is a trusted proxy (TRUSTED_PROXY_IPS).
 */
export function clientIp(c: Context, config: Config): string {
  const peer = socketAddress(c);
  if (peer && isTrustedProxy(config, peer)) {
    const xff = c.req.header("x-forwarded-for");
    if (xff) {
      const hops = xff
        .split(",")
        .map((s) => normalizeIp(s.trim()))
        .filter(Boolean) as string[];
      for (let i = hops.length - 1; i >= 0; i--) {
        const hop = hops[i] as string;
        if (!isTrustedProxy(config, hop)) return hop;
      }
    }
  }
  return peer ?? "unknown";
}
