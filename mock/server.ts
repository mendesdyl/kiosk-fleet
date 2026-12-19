import http from "node:http";
import { MOCK_CONTROL_PORT, MOCK_FLEET } from "./devices.js";
import { MockKiosker } from "./kiosker.js";

/**
 * `pnpm run mock` — starts several fake Kiosker devices on 127.0.0.1 plus a
 * small control API to flip their simulation switches:
 *
 *   curl localhost:18080/                                  # list
 *   curl -X POST localhost:18080/devices/Hallway -d '{"foreground":true}'
 *   curl -X POST localhost:18080/devices/Garage  -d '{"offline":false}'
 *   curl -X POST localhost:18080/devices/Kitchen -d '{"slowMs":0}'
 *   curl -X POST localhost:18080/devices/Bedroom -d '{"battery":80,"charging":true}'
 *   curl -X POST localhost:18080/devices/Office  -d '{"rejectToken":true}'   # answer 401
 *
 * Scripted scenarios on top of this API: `pnpm run scenario --list` (mock/scenarios.ts).
 */
const devices = new Map<string, MockKiosker>();
for (const opts of MOCK_FLEET) {
  const m = new MockKiosker(opts);
  await m.start();
  devices.set(opts.name.toLowerCase(), m);
  console.log(
    `mock kiosker "${opts.name}" on 127.0.0.1:${opts.port}  token=${opts.token}  (${opts.note})`,
  );
}

const summary = () =>
  [...devices.values()].map((m) => ({
    name: m.state.name,
    port: m.port,
    foreground: m.state.foreground,
    offline: m.state.offline,
    slowMs: m.state.slowMs,
    rejectToken: m.state.rejectToken,
    battery: m.state.battery,
    charging: m.state.charging,
    url: m.state.url,
    blackout: m.state.blackout,
    screensaver: m.state.screensaver,
    counters: m.state.counters,
  }));

const control = http.createServer(async (req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body, null, 2));
  };
  const url = new URL(req.url ?? "/", "http://control");
  if (req.method === "GET" && url.pathname === "/") return send(200, summary());
  const m = /^\/devices\/([^/]+)$/.exec(url.pathname);
  if (req.method === "POST" && m?.[1]) {
    const dev = devices.get(decodeURIComponent(m[1]).toLowerCase());
    if (!dev) return send(404, { error: "unknown device" });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    } catch {
      return send(400, { error: "bad json" });
    }
    if (typeof body.foreground === "boolean") dev.setForeground(body.foreground);
    if (typeof body.offline === "boolean") await dev.setOffline(body.offline);
    if (typeof body.slowMs === "number") dev.setSlow(body.slowMs);
    if (typeof body.battery === "number") dev.state.battery = body.battery;
    if (typeof body.charging === "boolean") dev.state.charging = body.charging;
    if (typeof body.rejectToken === "boolean") dev.state.rejectToken = body.rejectToken;
    return send(
      200,
      summary().find((s) => s.name === dev.state.name),
    );
  }
  send(404, { error: "not found" });
});
control.listen(MOCK_CONTROL_PORT, "127.0.0.1", () => {
  console.log(`mock control API on http://127.0.0.1:${MOCK_CONTROL_PORT}/`);
});

const stop = async () => {
  control.close();
  await Promise.all([...devices.values()].map((d) => d.stop()));
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
