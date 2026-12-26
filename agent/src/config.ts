import { readFileSync } from "node:fs";
import { isIP } from "node:net";

export interface AgentConfig {
  listenHost: string;
  port: number;
  token: string;
  startUrl: string;
  chromiumPath: string;
  profileDir: string;
}

// Messages name the field only: the values include the token.
export function parseConfig(raw: unknown): AgentConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Config must be a JSON object");
  }
  const {
    listenHost,
    port = 8090,
    token,
    startUrl,
    chromiumPath = "/usr/bin/chromium",
    profileDir = "/var/lib/kiosk-agent/profile",
  } = raw as Record<string, unknown>;

  // Only an address literal: names and shorthand such as "0" can resolve to every interface.
  if (typeof listenHost !== "string" || !isSpecificAddress(listenHost)) {
    throw new Error("listenHost must be one specific IP address, not a wildcard");
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("port must be a whole number from 1 to 65535");
  }
  if (typeof token !== "string" || token.length < 32) {
    throw new Error("token must be at least 32 characters");
  }
  if (typeof startUrl !== "string" || !isWebUrl(startUrl)) {
    throw new Error("startUrl must be an http or https address");
  }
  if (typeof chromiumPath !== "string" || chromiumPath === "") {
    throw new Error("chromiumPath must be a path");
  }
  if (typeof profileDir !== "string" || profileDir === "") {
    throw new Error("profileDir must be a path");
  }
  return { listenHost, port, token, startUrl, chromiumPath, profileDir };
}

// IPv6 has many spellings of "every interface", so compare the canonical form.
function isSpecificAddress(host: string): boolean {
  // A zone ("%lo0") hides a wildcard from the URL parser, and a tailnet address needs none.
  const family = host.includes("%") ? 0 : isIP(host);
  if (family === 4) return host !== "0.0.0.0";
  if (family !== 6) return false;
  return !["[::]", "[::ffff:0:0]"].includes(new URL(`http://[${host}]`).hostname);
}

export function loadConfig(path: string): AgentConfig {
  const source = readFileSync(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    // The parser's own message quotes the file, which holds the token.
    throw new Error(`${path} is not valid JSON`);
  }
  return parseConfig(raw);
}

export function isWebUrl(value: string): boolean {
  return /^https?:\/\//i.test(value) && URL.canParse(value);
}
