import http from "node:http";
import type { AddressInfo, Socket } from "node:net";

/**
 * A fake Kiosker API v1.2 device for development and tests. It implements the
 * 15 documented endpoints with the real auth and error behaviour:
 *   - 403 when the caller's IP is not in the (optional) IP filter,
 *   - 401 for a missing/wrong bearer token,
 *   - 400 for bad or missing JSON bodies,
 * plus simulation switches: background (app not in foreground → no answer),
 * offline (connection refused), and slow responses.
 */

export interface MockKioskerOptions {
  name: string;
  port?: number;
  host?: string;
  token: string;
  /** If set, only these caller IPs are allowed (others get 403). */
  allowedIps?: string[];
  slowMs?: number;
  foreground?: boolean;
  offline?: boolean;
  battery?: number;
  charging?: boolean;
}

export interface MockState {
  name: string;
  foreground: boolean;
  offline: boolean;
  slowMs: number;
  /** Answer 401 even to the right token (simulates a changed or revoked API token). */
  rejectToken: boolean;
  battery: number;
  charging: boolean;
  url: string;
  history: string[];
  historyIndex: number;
  screensaver: { disabled: boolean; visible: boolean };
  blackout: {
    visible: boolean;
    text?: string;
    background?: string;
    foreground?: string;
    icon?: string;
    expire?: number;
    expiresAt?: number;
  };
  counters: Record<string, number>;
}

export interface MockRequest {
  method: string;
  path: string;
  body: unknown;
  at: number;
}

const START_URL = "https://slideshow.example.ts.net/";

export class MockKiosker {
  readonly state: MockState;
  readonly requests: MockRequest[] = [];
  readonly #opts: MockKioskerOptions;
  #server: http.Server | undefined;
  #port: number;
  readonly #sockets = new Set<Socket>();
  now: () => number = Date.now;

  constructor(opts: MockKioskerOptions) {
    this.#opts = opts;
    this.#port = opts.port ?? 0;
    this.state = {
      name: opts.name,
      foreground: opts.foreground ?? true,
      offline: opts.offline ?? false,
      slowMs: opts.slowMs ?? 0,
      rejectToken: false,
      battery: opts.battery ?? 87,
      charging: opts.charging ?? true,
      url: START_URL,
      history: [START_URL],
      historyIndex: 0,
      screensaver: { disabled: false, visible: false },
      blackout: { visible: false },
      counters: {},
    };
  }

  get port(): number {
    return this.#port;
  }

  get token(): string {
    return this.#opts.token;
  }

  async start(): Promise<number> {
    if (this.state.offline) return this.#port;
    await this.#listen();
    return this.#port;
  }

  async #listen(): Promise<void> {
    if (this.#server) return;
    const server = http.createServer((req, res) => void this.#handle(req, res));
    server.on("connection", (s) => {
      this.#sockets.add(s);
      s.on("close", () => this.#sockets.delete(s));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.#port, this.#opts.host ?? "127.0.0.1", () => resolve());
    });
    this.#port = (server.address() as AddressInfo).port;
    this.#server = server;
  }

  async #close(): Promise<void> {
    const s = this.#server;
    this.#server = undefined;
    if (!s) return;
    for (const sock of this.#sockets) sock.destroy();
    await new Promise<void>((r) => s.close(() => r()));
  }

  async stop(): Promise<void> {
    await this.#close();
  }

  /** Offline = nothing listening (ECONNREFUSED). */
  async setOffline(offline: boolean): Promise<void> {
    this.state.offline = offline;
    if (offline) await this.#close();
    else await this.#listen();
  }

  /** Background = the app is suspended: connections are accepted but never answered. */
  setForeground(fg: boolean): void {
    this.state.foreground = fg;
  }

  setSlow(ms: number): void {
    this.state.slowMs = ms;
  }

  count(path: string): number {
    return this.state.counters[path] ?? 0;
  }

  #blackoutNow() {
    const b = this.state.blackout;
    if (b.visible && b.expiresAt !== undefined && this.now() >= b.expiresAt) {
      this.state.blackout = { visible: false };
    }
    const { expiresAt: _ignored, ...pub } = this.state.blackout;
    return pub;
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.state.foreground) {
      // Like a suspended iOS app: hold the socket, never answer.
      setTimeout(() => req.socket.destroy(), 120_000).unref();
      return;
    }
    if (this.state.slowMs > 0) await new Promise((r) => setTimeout(r, this.state.slowMs));

    const send = (status: number, body: Record<string, unknown>) => {
      const json = JSON.stringify(body);
      res.writeHead(status, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(json),
      });
      res.end(json);
    };

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://mock");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = req.method ?? "GET";

    let body: unknown;
    let badJson = false;
    if (rawBody.trim()) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        badJson = true;
      }
    }
    this.requests.push({ method, path, body, at: this.now() });
    if (this.requests.length > 500) this.requests.shift();

    const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (this.#opts.allowedIps && !this.#opts.allowedIps.includes(ip)) {
      return send(403, { error: true, reason: "IP Filtering failed" });
    }
    if (this.state.rejectToken || req.headers.authorization !== `Bearer ${this.#opts.token}`) {
      return send(401, { error: true, reason: "Unauthorized" });
    }
    const key = `${method} ${path}`;
    this.state.counters[key] = (this.state.counters[key] ?? 0) + 1;
    const ok = (fn: string, extra: Record<string, unknown> = {}) =>
      send(200, { error: false, reason: null, function: fn, ...extra });
    const bad = () => send(400, { error: true, reason: "Bad Request" });
    const obj =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : undefined;
    if (method === "POST" && badJson) return bad();

    switch (key) {
      case "GET /ping":
        return ok("ping");
      case "GET /status":
        return ok("status", {
          status: {
            batteryLevel: this.state.battery,
            batteryState: this.state.charging
              ? this.state.battery >= 100
                ? "Full"
                : "Charging"
              : "Unplugged",
            model: "iPad",
            osVersion: "16.7.10",
            lastInteraction: new Date(this.now() - 3_600_000).toISOString(),
            lastMotion: null,
            ambientLight: null,
            date: new Date(this.now()).toISOString(),
            deviceId: "00000000-0000-0000-0000-000000000000",
            appName: "Kiosker Pro",
            appVersion: "25.9.1 (236)",
          },
        });
      case "POST /navigate/home":
        this.#go(START_URL);
        return ok("navigate/home");
      case "POST /navigate/refresh":
        return ok("navigate/refresh");
      case "POST /navigate/forward":
        if (this.state.historyIndex < this.state.history.length - 1) this.state.historyIndex++;
        this.state.url = this.state.history[this.state.historyIndex] ?? this.state.url;
        return ok("navigate/forward");
      case "POST /navigate/backward":
        if (this.state.historyIndex > 0) this.state.historyIndex--;
        this.state.url = this.state.history[this.state.historyIndex] ?? this.state.url;
        return ok("navigate/backward");
      case "POST /navigate/url":
        if (!obj || typeof obj.url !== "string" || obj.url === "") return bad();
        this.#go(obj.url);
        return ok("navigate/url");
      case "POST /print":
        return ok("print");
      case "POST /clear/cookies":
        return ok("clear/cookies");
      case "POST /clear/cache":
        return ok("clear/cache");
      case "POST /screensaver/interact":
        this.state.screensaver.visible = false;
        // The real spec's example says "clear/cookies" here; clients must not rely on `function`.
        return ok("clear/cookies");
      case "GET /screensaver/state":
        return ok("screensaver/state", { screensaver: { ...this.state.screensaver } });
      case "POST /screensaver/state": {
        if (!obj || (typeof obj.disabled !== "boolean" && typeof obj.visible !== "boolean"))
          return bad();
        if (typeof obj.disabled === "boolean") this.state.screensaver.disabled = obj.disabled;
        if (typeof obj.visible === "boolean") this.state.screensaver.visible = obj.visible;
        return ok("clear/cookies");
      }
      case "POST /blackout": {
        if (!obj || typeof obj.visible !== "boolean") return bad();
        if (obj.expire !== undefined && (typeof obj.expire !== "number" || obj.expire <= 0))
          return bad();
        if (!obj.visible) {
          this.state.blackout = { visible: false };
          return ok("blackout");
        }
        const expire = typeof obj.expire === "number" ? obj.expire : 86_400;
        this.state.blackout = {
          visible: true,
          ...(typeof obj.text === "string" ? { text: obj.text } : {}),
          background: typeof obj.background === "string" ? obj.background : "#000000",
          foreground: typeof obj.foreground === "string" ? obj.foreground : "#FFFFFF",
          ...(typeof obj.icon === "string" ? { icon: obj.icon } : {}),
          expire,
          expiresAt: this.now() + expire * 1000,
        };
        return ok("blackout");
      }
      case "GET /blackout/state":
        return ok("blackout/state", { blackout: this.#blackoutNow() });
      default:
        return send(404, { error: true, reason: "Not Found" });
    }
  }

  #go(url: string) {
    this.state.history = this.state.history.slice(0, this.state.historyIndex + 1);
    this.state.history.push(url);
    this.state.historyIndex = this.state.history.length - 1;
    this.state.url = url;
  }
}
