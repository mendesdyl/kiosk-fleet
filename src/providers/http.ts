import http from "node:http";
import https from "node:https";
import { z } from "zod";
import { ProviderError } from "./types.js";

/**
 * Minimal JSON-over-HTTP client on node:http/https. Used instead of fetch so we
 * can switch TLS verification per device (self-signed certs are common on
 * kiosks) without pulling in undici as a direct dependency.
 */
export interface HttpRequest {
  ssl: boolean;
  verifyTls: boolean;
  host: string;
  port: number;
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const TLS_CODES = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/;
const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ECONNABORTED",
  "EADDRNOTAVAIL",
]);

export function hostForRequest(host: string): string {
  return host.replace(/^\[(.*)\]$/, "$1");
}

export function request(req: HttpRequest): Promise<HttpResponse> {
  const lib = req.ssl ? https : http;
  const payload = req.body === undefined ? undefined : Buffer.from(JSON.stringify(req.body));
  const maxBytes = req.maxBytes ?? 1_000_000;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const r = lib.request(
      {
        host: hostForRequest(req.host),
        port: req.port,
        method: req.method,
        path: req.path,
        headers: {
          accept: "application/json",
          ...(payload
            ? { "content-type": "application/json", "content-length": payload.length }
            : {}),
          ...req.headers,
        },
        ...(req.ssl ? { rejectUnauthorized: req.verifyTls } : {}),
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            r.destroy();
            done(() => reject(new ProviderError("protocol", "Response too large")));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () =>
          done(() =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          ),
        );
        res.on("error", (err) => done(() => reject(mapNetworkError(err))));
      },
    );
    const timer = setTimeout(() => {
      r.destroy();
      done(() => reject(new ProviderError("timeout", `No answer within ${req.timeoutMs} ms`)));
    }, req.timeoutMs);
    r.on("error", (err) => done(() => reject(mapNetworkError(err))));
    if (payload) r.write(payload);
    r.end();
  });
}

export function mapNetworkError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const e = err as NodeJS.ErrnoException;
  const code = e?.code ?? "";
  if (TLS_CODES.test(code) || TLS_CODES.test(e?.message ?? "")) {
    return new ProviderError(
      "tls",
      `TLS error (${code || "handshake failed"}). If the device uses a self-signed certificate, turn off "Verify TLS" for it.`,
    );
  }
  if (code === "ETIMEDOUT") return new ProviderError("timeout", "Connection timed out");
  if (UNREACHABLE_CODES.has(code))
    return new ProviderError("unreachable", `Cannot connect (${code})`);
  return new ProviderError("unreachable", `Network error${code ? ` (${code})` : ""}`);
}

export function parseJson(body: Buffer): unknown {
  if (body.length === 0) return undefined;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new ProviderError("protocol", "Device returned invalid JSON");
  }
}

/** Shared Zod pieces for provider connection forms. */
export const hostSchema = z
  .string()
  .trim()
  .min(1, "Host is required")
  .max(253)
  .refine(
    (h) => /^[A-Za-z0-9.-]+$/.test(h) || /^\[?[0-9A-Fa-f:.]+\]?$/.test(h),
    "Host must be a hostname or IP address (no scheme, port or path)",
  );

export const portSchema = z.coerce.number().int().min(1).max(65535);
