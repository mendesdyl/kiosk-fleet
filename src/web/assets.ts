import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Static assets, read once into memory (they are tiny). */
export interface StaticAsset {
  body: Uint8Array;
  type: string;
  /** Short content hash, used as a cache-busting `?v=` query. */
  hash: string;
}

const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

function entry(body: Uint8Array, type: string): StaticAsset {
  return { body, type, hash: createHash("sha256").update(body).digest("hex").slice(0, 10) };
}

let cache: Map<string, StaticAsset> | undefined;

export function staticAssets(): Map<string, StaticAsset> {
  if (cache) return cache;
  const dir = fileURLToPath(new URL("./static", import.meta.url));
  const files = new Map<string, StaticAsset>();
  for (const name of readdirSync(dir)) {
    files.set(
      name,
      entry(readFileSync(join(dir, name)), MIME[extname(name)] ?? "application/octet-stream"),
    );
  }
  const require = createRequire(import.meta.url);
  files.set(
    "htmx.min.js",
    entry(readFileSync(require.resolve("htmx.org/dist/htmx.min.js")), MIME[".js"] as string),
  );
  files.set(
    "sse.js",
    entry(readFileSync(require.resolve("htmx-ext-sse/dist/sse.js")), MIME[".js"] as string),
  );
  cache = files;
  return files;
}

/**
 * URL of a static asset with its content hash, so browsers fetch the new file
 * right after an upgrade instead of using a cached copy for up to an hour.
 */
export function assetUrl(name: string): string {
  const a = staticAssets().get(name);
  return a ? `/static/${name}?v=${a.hash}` : `/static/${name}`;
}
