import { readFileSync } from "node:fs";
import { ChromiumDriver, launchChromium } from "./browser.js";
import { type AgentConfig, loadConfig } from "./config.js";
import { Kiosk } from "./kiosk.js";
import { createAgentServer } from "./server.js";
import { readSystemStatus } from "./system.js";

const LISTEN_RETRY_MS = 5000;

let config: AgentConfig;
try {
  config = loadConfig(process.env.KIOSK_AGENT_CONFIG || "/etc/kiosk-agent/config.json");
} catch (err) {
  console.error(`Cannot start: ${(err as Error).message}`);
  process.exit(1);
}

// Written beside this file by scripts/package-agent.mjs.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

const browser = new ChromiumDriver({
  launch: launchChromium(config),
  startUrl: config.startUrl,
  log: (msg) => console.log(msg),
});
const server = createAgentServer({
  kiosk: new Kiosk(browser, config.startUrl),
  token: config.token,
  version,
  system: () => readSystemStatus(),
});

let retry: NodeJS.Timeout | undefined;
let stopping = false;

async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearTimeout(retry);
  server.close();
  // A client that stays connected must not hold up a restart.
  server.closeAllConnections();
  await browser.stop();
  process.exit(code);
}

process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

const listen = () => server.listen(config.port, config.listenHost);

server.once("listening", () => console.log(`Listening on port ${config.port}`));
server.on("error", (err: NodeJS.ErrnoException) => {
  // At boot the tailnet address can arrive after the agent. The page is shown meanwhile.
  if (err.code === "EADDRNOTAVAIL") {
    console.log(`The listen address is not ready; retrying in ${LISTEN_RETRY_MS / 1000} s`);
    retry = setTimeout(listen, LISTEN_RETRY_MS);
    return;
  }
  console.error(`Cannot listen: ${err.code ?? err.name}`);
  stop(1);
});

browser.start();
listen();
