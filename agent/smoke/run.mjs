// Runs the built agent under Cage with real Chromium: `pnpm run smoke:agent`.
// It runs inside the container from ./Dockerfile, with dist-agent mounted at /agent.
// The container is --privileged, for this test only: Chromium keeps its sandbox on, as on the
// tablet, and Docker's default seccomp profile refuses the namespaces the sandbox needs.
import { execFile, spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";

const PAGES = "http://127.0.0.1:8000";
const API = "http://127.0.0.1:8090";
const TOKEN = "mock-token-1".repeat(3);
const AGENT_LOG = "/tmp/agent.log";

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const GREEN = [0, 255, 0];
const ORANGE = [255, 128, 0];
const YELLOW = [255, 255, 0];
const MAGENTA = [255, 0, 255];
const CYAN = [0, 255, 255];
const GREY = [64, 64, 64];
const TEAL = [0, 128, 128];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The test pages: each is one flat colour, so a picture shows which one it is.
const page = ([r, g, b], body = "") =>
  `<!doctype html><body style="margin:0;height:100vh;background:rgb(${r},${g},${b})">${body}`;
const PAGE_BODIES = {
  "/": page(RED),
  "/second": page(BLUE),
  "/link": page(
    ORANGE,
    '<a href="/target" target="_blank" style="position:fixed;inset:0;display:block"></a>',
  ),
  "/target": page(YELLOW),
  "/flaky": page(MAGENTA),
  // The request to /did-open tells the test that window.open has been called.
  "/opener": page(CYAN, '<script>window.open("/popped");fetch("/did-open")</script>'),
  "/popped": page(GREY),
  // Chromium has a different pointer for each of these thirds.
  "/pointers": page(
    TEAL,
    ["text", "pointer", "default"]
      .map((cursor) => `<div style="height:33.33vh;cursor:${cursor}"></div>`)
      .join(""),
  ),
};
const requests = {};
const hits = (path) => requests[path] ?? 0;

const pages = createServer((req, res) => {
  requests[req.url] = hits(req.url) + 1;
  const starting = req.url === "/flaky" && hits(req.url) === 1;
  const body = starting ? page(GREY, "starting up") : PAGE_BODIES[req.url];
  res.writeHead(starting ? 502 : body ? 200 : 404, {
    "content-type": "text/html",
    "cache-control": "no-store",
  });
  res.end(body);
});

const run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 5000 },
      (err, out) => (err ? reject(err) : resolve(out)),
    ).stdin.on("error", () => {});
  });

/** The share of a PPM image that is close to a colour. */
function share(ppm, colour) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 64).toString("latin1"));
  if (!header) throw new Error("not a PPM image");
  const count = Number(header[1]) * Number(header[2]);
  let near = 0;
  for (let i = header[0].length; i < ppm.length; i += 3) {
    if (colour.every((value, c) => Math.abs(ppm[i + c] - value) < 48)) near++;
  }
  return near / count;
}

async function api(path, command) {
  const res = await fetch(`${API}${path}`, {
    method: command ? "POST" : "GET",
    body: command && JSON.stringify(command),
    headers: { authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(5000),
  });
  const body = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${body}`);
  return body;
}
const command = (body) => api("/v1/command", body);
const status = async () => JSON.parse(await api("/v1/status"));

/** The agent's own screenshot, decoded. */
async function screenshot() {
  const jpeg = await api("/v1/screenshot");
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("the screenshot is not a JPEG");
  writeFileSync("/tmp/shot.jpg", jpeg);
  return run("djpeg", ["/tmp/shot.jpg"]);
}

// What Cage is putting on the display, which a tab in front of the kiosk page would change.
const screen = () => run("grim", ["-t", "ppm", "-"]);

// The same with the mouse pointer drawn in, if there is one.
const screenWithPointer = () => run("grim", ["-c", "-t", "ppm", "-"]);

/** The page's colour everywhere: a mouse pointer would cover some of it. */
async function expectNoPointer(colour) {
  const found = share(await screenWithPointer(), colour);
  if (found < 1) throw new Error(`something covers ${((1 - found) * 100).toFixed(3)}% of the page`);
}

async function expectColour(source, colour) {
  const found = share(await source(), colour);
  if (found < 0.9) {
    throw new Error(`${source.name}: ${Math.round(found * 100)}% is rgb(${colour}), expected 90%`);
  }
}

// Both, because either alone can be right while the other is wrong.
async function expectShown(colour) {
  await expectColour(screen, colour);
  await expectColour(screenshot, colour);
}

const POINTER = "zwlr_virtual_pointer_manager_v1";

/**
 * A virtual pointer, so Chromium gets input from Cage as it would from the touchscreen, with
 * nothing added to the agent. This speaks the Wayland protocol itself because the device has to
 * stay: one that is gone before Chromium has asked for the pointer, as wlrctl's is, taps nothing.
 * It is a mouse click, not a touch, so touch handling and the tablet's panel are not covered.
 */
async function virtualPointer() {
  const socket = connect(`${process.env.XDG_RUNTIME_DIR}/${process.env.WAYLAND_DISPLAY}`);
  const words = (...values) => {
    const bytes = Buffer.alloc(values.length * 4);
    for (const [i, value] of values.entries()) bytes.writeUInt32LE(value >>> 0, i * 4);
    return bytes;
  };
  const send = (object, opcode, ...parts) => {
    const body = Buffer.concat(parts);
    socket.write(Buffer.concat([words(object, ((8 + body.length) << 16) | opcode), body]));
  };

  // Objects are numbered by the client: 1 is the display, then registry, manager and pointer.
  send(1, 1, words(2));
  const global = await new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      while (received.length >= 8 && received.length >= received.readUInt32LE(4) >>> 16) {
        const size = received.readUInt32LE(4) >>> 16;
        // A registry event naming a global: its number, then its interface.
        if (received.readUInt32LE(0) === 2 && (received.readUInt32LE(4) & 0xffff) === 0) {
          const end = 16 + received.readUInt32LE(12) - 1;
          if (received.toString("latin1", 16, end) === POINTER) resolve(received.readUInt32LE(8));
        }
        received = received.subarray(size);
      }
    });
    setTimeout(() => reject(new Error("Cage offers no virtual pointer")), 5000).unref();
  });
  const name = Buffer.alloc(Math.ceil((POINTER.length + 1) / 4) * 4);
  name.write(POINTER);
  send(2, 0, words(global), words(POINTER.length + 1), name, words(1, 3));
  send(3, 0, words(0, 4));

  const act = async (opcode, ...args) => {
    send(4, opcode, words(Math.trunc(performance.now()), ...args));
    send(4, 4); // frame
    await sleep(100);
  };
  const LEFT = 0x110;
  return {
    async moveTo(x, y) {
      await act(1, x, y, 100, 100);
    },
    async tapCentre() {
      await act(1, 1, 1, 2, 2); // to (1, 1) on a 2 by 2 grid
      await act(2, LEFT, 1);
      await act(2, LEFT, 0);
    },
  };
}

/** Retries until the check stops throwing. */
async function until(check, ms = 15_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`not within ${ms / 1000} s: ${err.message}`);
      await sleep(200);
    }
  }
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function processes() {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map((name) => {
      try {
        const args = readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0");
        return { pid: Number(name), line: args.join(" ").trim() };
      } catch {
        return { pid: 0, line: "" };
      }
    });
}
const agentPid = () => processes().find((p) => p.line === "node /agent/main.js")?.pid;
const browserPid = () =>
  processes().find((p) => p.line.includes("--remote-debugging-pipe") && !p.line.includes("--type="))
    ?.pid;

async function killBrowser() {
  const old = browserPid();
  assert(old, "no Chromium process found");
  process.kill(old, "SIGKILL");
  await until(async () => {
    const pid = browserPid();
    assert(pid && pid !== old, "Chromium was not started again");
    assert((await status()).browser === "up", "status is not up");
  }, 30_000);
}

/** What the service on the tablet sets, for the agent's place in this container. */
function serviceEnvironment() {
  const unit = readFileSync("/agent/tablet/kiosk-agent.service", "utf8");
  const settings = [...unit.matchAll(/^Environment=([A-Z_]+)=(\S+)$/gm)];
  return Object.fromEntries(
    settings.map(([, name, value]) => [name, value.replace("/opt/kiosk-agent/current", "/agent")]),
  );
}

let current = "start-up";
let agent;
let cageOutput = "";

async function check(name, body) {
  current = name;
  const began = Date.now();
  await body();
  console.log(`ok - ${name} (${((Date.now() - began) / 1000).toFixed(1)} s)`);
}

function fail(err) {
  console.log(`not ok - ${current}\n  ${err.message}`);
  let log = "";
  try {
    log = readFileSync(AGENT_LOG, "utf8");
  } catch {
    // The agent did not get far enough to write one.
  }
  console.log(`--- agent log ---\n${log}--- end of agent log ---`);
  console.log(`--- last lines from Cage ---\n${cageOutput.split("\n").slice(-15).join("\n")}`);
  // The container ends with this process, and takes the agent and Chromium with it.
  process.exit(1);
}

setTimeout(() => fail(new Error("the whole run took more than 300 s")), 300_000).unref();

async function main() {
  await new Promise((resolve) => pages.listen(8000, "127.0.0.1", resolve));
  writeFileSync(
    "/tmp/config.json",
    JSON.stringify({
      listenHost: "127.0.0.1",
      token: TOKEN,
      startUrl: `${PAGES}/`,
      profileDir: "/home/kiosk/profile",
    }),
  );
  // Cage exits with its child's status, and exec makes that child the agent itself.
  agent = spawn("cage", ["--", "sh", "-c", `exec node /agent/main.js >${AGENT_LOG} 2>&1`], {
    env: { ...process.env, ...serviceEnvironment(), KIOSK_AGENT_CONFIG: "/tmp/config.json" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) =>
    agent.on("exit", (code, signal) => resolve(code ?? signal)),
  );
  const collect = (chunk) => {
    cageOutput = (cageOutput + chunk).slice(-4000);
  };
  agent.stdout.on("data", collect);
  agent.stderr.on("data", collect);

  await check("1. status reports the browser up", async () => {
    await until(async () => assert((await status()).browser === "up", "status is not up"), 30_000);
    // grim has to find Cage's socket, whose number is Cage's choice.
    process.env.WAYLAND_DISPLAY = readdirSync(process.env.XDG_RUNTIME_DIR).find((name) =>
      /^wayland-\d+$/.test(name),
    );
  });

  await check("2. the screenshot is a JPEG of the start page", () => until(() => expectShown(RED)));

  await check("3. a blackout covers the page and expires without reloading it", async () => {
    const loads = hits("/");
    await command({ type: "blackout", on: true, background: "#00FF00", expireSeconds: 2 });
    await until(() => expectShown(GREEN), 1500);
    await until(async () => {
      assert(!(await status()).blackout.visible, "the blackout is still on");
      await expectShown(RED);
    });
    assert(hits("/") === loads, `the page was requested ${hits("/") - loads} more times`);
  });

  await check("4. loadUrl reaches the second page", async () => {
    await command({ type: "loadUrl", url: `${PAGES}/second` });
    await until(() => expectShown(BLUE));
  });

  await check("5. a tapped target=_blank link opens in the kiosk page", async () => {
    await command({ type: "loadUrl", url: `${PAGES}/link` });
    await until(() => expectShown(ORANGE));
    const pointer = await virtualPointer();
    // Again if need be: Chromium takes a moment to start listening to a new pointer.
    await until(async () => {
      if (!hits("/target")) await pointer.tapCentre();
      assert(hits("/target"), "the tap did not follow the link");
    });
    // A new tab left open would be on screen while the screenshot still showed the link.
    await until(() => expectShown(YELLOW));
  });

  // The Surface always reports a mouse, so a pointer would sit in the middle of the page.
  await check("6. no mouse pointer is drawn, over text, a link or the plain page", async () => {
    await command({ type: "loadUrl", url: `${PAGES}/pointers` });
    await until(() => expectShown(TEAL));
    const pointer = await virtualPointer();
    for (const [x, y] of [
      [50, 10],
      [50, 50],
      [50, 90],
    ]) {
      await pointer.moveTo(x, y);
      await pointer.moveTo(x + 1, y);
      await sleep(500);
      await expectNoPointer(TEAL);
    }
  });

  await check("7. status returns to up after Chromium is killed", async () => {
    await killBrowser();
    await until(() => expectShown(RED));
  });

  await check("8. a 502 at a #fragment address recovers on the retry", async () => {
    const began = Date.now();
    await command({ type: "loadUrl", url: `${PAGES}/flaky#section` });
    await until(() => expectShown(GREY));
    await until(() => expectShown(MAGENTA), 45_000);
    const seconds = (Date.now() - began) / 1000;
    assert(seconds > 25, `it came back after ${seconds} s, before the retry was due`);
    assert(hits("/flaky") === 2, `the page was requested ${hits("/flaky")} times, expected 2`);
  });

  await check("9. window.open without a tap leaves the page on screen", async () => {
    await command({ type: "loadUrl", url: `${PAGES}/opener` });
    await until(async () => {
      assert(hits("/did-open"), "the page has not called window.open");
      await expectShown(CYAN);
    });
    // Nothing marks "the agent will not act", so watch for a while.
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      await expectShown(CYAN);
      await sleep(200);
    }
    assert(!hits("/popped"), "the blocked window's address was loaded");
  });

  await check("10. a frozen picture restarts Chromium", async () => {
    const old = browserPid();
    // Chromium still answers, but nothing it draws is taken any more.
    process.kill(agent.pid, "SIGSTOP");
    try {
      await until(() => {
        const log = readFileSync(AGENT_LOG, "utf8");
        assert(log.includes("Stopping Chromium: the picture is frozen"), "it was not noticed");
      }, 125_000);
    } finally {
      process.kill(agent.pid, "SIGCONT");
    }
    await until(() => expectShown(RED), 30_000);
    assert(browserPid() !== old, "Chromium was not started again");
  });

  await check("11. a blackout survives a kill, and SIGTERM ends the agent", async () => {
    await command({ type: "blackout", on: true, background: "#00FF00", expireSeconds: 300 });
    await until(() => expectShown(GREEN), 1500);
    await killBrowser();
    await until(async () => {
      assert((await status()).blackout.visible, "the blackout was dropped");
      await expectShown(GREEN);
    });
    const pid = agentPid();
    assert(pid, "no agent process found");
    process.kill(pid, "SIGTERM");
    const code = await Promise.race([exited, sleep(5000).then(() => "still running after 5 s")]);
    assert(code === 0, `the agent's exit: ${code}`);
  });

  console.log("All checks passed");
  process.exit(0);
}

main().catch(fail);
