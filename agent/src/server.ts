import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BrowserDownError } from "./browser.js";
import { parseCommand } from "./command.js";
import type { Kiosk } from "./kiosk.js";
import type { SystemStatus } from "./system.js";

export interface StatusBody extends SystemStatus {
  agentVersion: string;
  blackout: { visible: boolean };
  browser: "up" | "down";
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

/** A running browser that did not do what was asked. */
class CommandFailed extends Error {}

const digest = (value: string) => createHash("sha256").update(value).digest();

function send(res: ServerResponse, status: number, type: string, body: Buffer): void {
  res.writeHead(status, {
    "content-type": type,
    "content-length": body.length,
    "cache-control": "no-store",
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, body: object) =>
  send(res, status, "application/json", Buffer.from(JSON.stringify(body)));

const fail = (res: ServerResponse, status: number, error: string) => json(res, status, { error });

/** The body, or undefined once it passes the limit. The rest is then read and thrown away. */
function readBody(req: IncomingMessage): Promise<string | undefined> {
  if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const collect = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
        return;
      }
      chunks.length = 0;
      // Still flowing, so the sender is not cut off before it reads the answer.
      req.off("data", collect);
      req.resume();
      resolve(undefined);
    };
    req.on("data", collect);
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const attempt = <T>(work: Promise<T>): Promise<T> =>
  work.catch((err) => {
    if (err instanceof BrowserDownError) throw err;
    throw new CommandFailed(err instanceof Error ? err.name : "unknown error");
  });

export function createAgentServer(o: {
  kiosk: Kiosk;
  token: string;
  version: string;
  system: () => Promise<SystemStatus>;
}): Server {
  const expected = digest(`Bearer ${o.token}`);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Digests are of equal length, so the comparison takes the same time whatever was sent.
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) {
      return fail(res, 401, "Unauthorized");
    }
    switch (`${req.method} ${req.url?.split("?")[0]}`) {
      case "GET /v1/status": {
        const body: StatusBody = {
          ...(await o.system()),
          agentVersion: o.version,
          blackout: o.kiosk.blackout,
          browser: o.kiosk.browserUp ? "up" : "down",
        };
        return json(res, 200, body);
      }
      case "GET /v1/screenshot": {
        const image = await attempt(o.kiosk.screenshot());
        if (image.length > MAX_SCREENSHOT_BYTES) throw new CommandFailed("screenshot too large");
        return send(res, 200, "image/jpeg", image);
      }
      case "POST /v1/command": {
        const text = await readBody(req);
        if (text === undefined) return fail(res, 400, "Body is too large");
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          return fail(res, 400, "Body is not valid JSON");
        }
        const parsed = parseCommand(raw);
        if (!parsed.ok) return fail(res, parsed.status, parsed.reason);
        await attempt(o.kiosk.run(parsed.command));
        return json(res, 200, { ok: true });
      }
      default:
        return fail(res, 404, "Not found");
    }
  };

  // Node checks its timeouts only every 30 s unless told otherwise.
  const server = createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
    handle(req, res).catch((err) => {
      // The sender hung up, so there is nobody to answer.
      if (req.destroyed && !req.complete) return;
      if (err instanceof BrowserDownError) return fail(res, 503, err.message);
      // Neither the path's query nor an error's text: either could carry an address.
      const what = err instanceof CommandFailed ? err.message : (err as Error)?.name;
      console.error(`${req.method} ${req.url?.split("?")[0]} failed: ${what}`);
      if (err instanceof CommandFailed) {
        return fail(res, 502, "The browser did not carry out the request");
      }
      fail(res, 500, "Internal error");
    });
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10_000;
  // Also ends a connection whose answer is never read.
  server.timeout = 30_000;
  return server;
}
