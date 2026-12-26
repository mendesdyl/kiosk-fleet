import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ActionSchema } from "../src/providers/types.js";

/**
 * A fake Linux kiosk agent for tests, with the real one's token check, status
 * codes, blackout expiry and screenshot. The contract test compares the two.
 */

export interface MockKioskAgentState {
  battery: number;
  charging: boolean;
  browser: "up" | "down";
  /** When the blackout ends by itself; undefined while there is none. */
  blackoutUntil: number | undefined;
  screenshot: Buffer;
}

export class MockKioskAgent {
  readonly state: MockKioskAgentState = {
    battery: 87,
    charging: false,
    browser: "up",
    blackoutUntil: undefined,
    screenshot: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  };
  /** "METHOD /path" of every authorised request. */
  readonly requests: string[] = [];
  /** Every command carried out, as received. */
  readonly commands: unknown[] = [];
  readonly #token: string;
  #server: Server | undefined;
  #port = 0;

  constructor(opts: { token: string }) {
    this.#token = opts.token;
  }

  get port(): number {
    return this.#port;
  }

  async start(): Promise<void> {
    if (this.#server) return;
    const server = createServer(
      (req, res) => void this.#handle(req, res).catch(() => res.destroy()),
    );
    server.listen(this.#port, "127.0.0.1");
    await once(server, "listening");
    this.#port = (server.address() as AddressInfo).port;
    this.#server = server;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    if (!server) return;
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }

  /** Offline = nothing listening (ECONNREFUSED). */
  async setOffline(offline: boolean): Promise<void> {
    if (offline) await this.stop();
    else await this.start();
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, type: string, body: Buffer) => {
      res.writeHead(status, { "content-type": type, "content-length": body.length });
      res.end(body);
    };
    const json = (status: number, body: object) =>
      send(status, "application/json", Buffer.from(JSON.stringify(body)));
    const fail = (status: number, error: string) => json(status, { error });
    const down = () => fail(503, "The browser is not running");

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);

    if (req.headers.authorization !== `Bearer ${this.#token}`) return fail(401, "Unauthorized");
    const route = `${req.method} ${req.url?.split("?")[0]}`;
    this.requests.push(route);

    const { state } = this;
    if (state.blackoutUntil !== undefined && Date.now() >= state.blackoutUntil) {
      state.blackoutUntil = undefined;
    }
    switch (route) {
      case "GET /v1/status":
        return json(200, {
          model: "Surface Pro",
          os: "Debian GNU/Linux 13 (trixie)",
          battery: {
            level: state.battery,
            charging: state.charging,
            state: state.charging ? "Charging" : "Discharging",
          },
          agentVersion: "0.0.0-mock",
          blackout: { visible: state.blackoutUntil !== undefined },
          browser: state.browser,
        });
      case "GET /v1/screenshot":
        if (state.browser === "down") return down();
        if (state.screenshot.length > 5 * 1024 * 1024) {
          return fail(502, "The browser did not carry out the request");
        }
        return send(200, "image/jpeg", state.screenshot);
      case "POST /v1/command": {
        if (body.length > 16 * 1024) return fail(400, "Body is too large");
        let raw: unknown;
        try {
          raw = JSON.parse(body.toString("utf8"));
        } catch {
          return fail(400, "Body is not valid JSON");
        }
        const parsed = ActionSchema.safeParse(raw);
        if (!parsed.success) return fail(400, "Invalid command");
        const action = parsed.data;
        if (["screensaver", "screenPower", "brightness"].includes(action.type)) {
          return fail(422, `${action.type} is not supported`);
        }
        // As the agent does: lifting a blackout is remembered even if the browser is down.
        if (action.type === "blackout" && !action.on) state.blackoutUntil = undefined;
        if (state.browser === "down") return down();
        if (action.type === "blackout" && action.on) {
          state.blackoutUntil = Date.now() + (action.expireSeconds ?? 86_400) * 1000;
        }
        this.commands.push(raw);
        return json(200, { ok: true });
      }
      default:
        return fail(404, "Not found");
    }
  }
}
