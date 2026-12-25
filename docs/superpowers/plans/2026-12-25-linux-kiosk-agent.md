# Linux Kiosk Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a web page full screen on a Debian 13 Surface Pro, and manage that tablet from kiosk-fleet like any other kiosk.

**Architecture:** A dependency-free Node.js agent runs inside Cage, starts Chromium and controls it over a private pipe. It exposes a small token-protected HTTP API. A new dashboard provider maps that API to the existing `KioskProvider` interface.

**Tech Stack:** TypeScript, Node.js 20 on the tablet, Chromium DevTools Protocol, Cage, systemd, Bash, Vitest, Docker for the smoke test.

**Spec:** [docs/superpowers/specs/2026-12-25-linux-kiosk-agent-design.md](../specs/2026-12-25-linux-kiosk-agent-design.md)

## Global Constraints

- The agent runs on Debian 13's Node.js 20 and has **no runtime npm dependencies**. It never imports from `src/`.
- Default port `8090`. Every request needs `Authorization: Bearer <token>`.
- Provider id `kiosk-agent`, display name `Kiosk Agent`, platform `Linux`.
- Request bodies: 16 KB maximum. Screenshots: 5 MB maximum.
- Only `http` and `https` addresses may be loaded.
- Default blackout expiry: 24 hours. Page retry: 30 seconds. Chromium restart delay: up to 30 seconds.
- Chromium keeps its sandbox on and runs as the unprivileged `kiosk` user.
- Tokens never appear in logs or command-line arguments.
- No scheduler, database or authentication changes.
- Public repository: use placeholders such as `kiosk-1.example.ts.net` and `100.64.0.10`. Test tokens use the form `mock-token-1`.
- Before each commit: `pnpm run lint && pnpm run typecheck && pnpm test`.

## Review Focus

1. **A tapped link opens a new tab.** It must load in the kiosk page, not cover it with a tab nobody can close. (Task 4)
2. **The page itself crashes while Chromium keeps running.** It must reload. (Task 4)
3. **The web server answers 502 while starting up.** It must be retried like a failed connection. (Task 4)
4. **Wi-Fi was joined from the desktop, so its password is only available after login.** It must connect at boot with nobody logged in. (Task 8)
5. **Setup is run without a working SSH key, or over the local network.** It must stop before locking the owner out. (Task 8)

## File Structure

| File | Responsibility |
|---|---|
| `agent/src/config.ts` | Load and validate the config file |
| `agent/src/command.ts` | Validate incoming commands |
| `agent/src/cover.ts` | Build the blackout page |
| `agent/src/cdp.ts` | Send and receive DevTools messages over a pipe |
| `agent/src/browser.ts` | Start, restart and control Chromium |
| `agent/src/kiosk.ts` | Run commands; own blackout state and expiry |
| `agent/src/system.ts` | Read battery, model and OS |
| `agent/src/server.ts` | HTTP API and authentication |
| `agent/src/main.ts` | Connect the parts |
| `agent/install.sh`, `agent/update.sh` | Run on your computer |
| `agent/tablet/*` | Scripts and systemd files that run on the tablet |
| `agent/smoke/*` | Real Chromium and Cage test |
| `src/providers/kiosk-agent/index.ts` | Dashboard provider |
| `mock/kiosk-agent.ts` | Fake agent for provider tests |
| `docs/kiosk-agent-setup.md` | Step-by-step guide |

---

### Task 1: Prove browser control and the cover tab

This is a throwaway test. If either assumption fails, use the spec's fallback and update the spec and Tasks 3 and 4 before continuing.

**Files:**
- Create: `agent/smoke/Dockerfile` (kept)
- Temporary, in the scratchpad: `spike.mjs`

- [ ] **Step 1: Create the image.** `debian:trixie` with `nodejs chromium chromium-sandbox cage dbus`, and a non-root user `kiosk`. Set `WLR_BACKENDS=headless`, `WLR_LIBINPUT_NO_DEVICES=1`, `WLR_RENDERER=pixman`, and an `XDG_RUNTIME_DIR` owned by `kiosk` with mode 0700.
- [ ] **Step 2: Write the spike.** Run it with `cage -- node spike.mjs`. It spawns `/usr/bin/chromium` with stdio `["ignore","inherit","inherit","pipe","pipe"]`: the agent writes to fd 3 and reads from fd 4. Messages are JSON separated by a NUL byte. Flags: `--remote-debugging-pipe --user-data-dir=<temp> --kiosk --ozone-platform=wayland --no-first-run`.
- [ ] **Step 3: Exercise it.** Load a red page, then create and activate a black tab. Take a screenshot of each, close the black tab, and confirm the first page's JavaScript state survived.
- [ ] **Step 4: Run it** in a `--privileged` container (test only, so Chromium's sandbox works in Docker). Expected: `Browser.getVersion` answers, the screenshots are red then black, and the page state is intact.
- [ ] **Step 5: Commit the Dockerfile** and record the result under Risks in the spec. `git commit -m "Agent: container for browser smoke tests"`

---

### Task 2: Build setup, config, commands and cover

**Files:**
- Create: `agent/tsconfig.json`, `scripts/package-agent.mjs`, `agent/src/{config,command,cover}.ts`
- Modify: `package.json`, `tsconfig.json` (include `agent/src`), `biome.json` (exclude `dist-agent`), `.gitignore`, `.dockerignore` (add `agent` and `dist-agent`)
- Test: `test/agent/{config,command,cover}.test.ts`

**Interfaces produced:**

```ts
// config.ts
export interface AgentConfig {
  listenHost: string; port: number; token: string; startUrl: string;
  chromiumPath: string;  // default "/usr/bin/chromium"
  profileDir: string;    // default "/var/lib/kiosk-agent/profile"
}
export function parseConfig(raw: unknown): AgentConfig; // throws Error naming the bad field
export function loadConfig(path: string): AgentConfig;

// command.ts
export type AgentCommand =
  | { type: "refresh" | "home" | "forward" | "backward" | "clearCache" | "clearCookies" }
  | { type: "loadUrl"; url: string }
  | { type: "blackout"; on: false }
  | { type: "blackout"; on: true; text: string; background: string; foreground: string; expireSeconds: number };
export type ParsedCommand =
  | { ok: true; command: AgentCommand }
  | { ok: false; status: 400 | 422; reason: string };
export function parseCommand(raw: unknown): ParsedCommand;

// cover.ts
export function coverHtml(c: { text: string; background: string; foreground: string }): string;
```

- [ ] **Step 1: Write failing tests** with these assertions:
  - `parseConfig` fills in port 8090 and both default paths.
  - It rejects `listenHost` values `""`, `"0.0.0.0"`, `"::"` and `"[::]"`, tokens under 32 characters, and a `startUrl` of `file:///etc/passwd`. No error message contains the token.
  - `parseCommand({type:"blackout",on:true})` yields text `""`, background `#000000`, foreground `#FFFFFF`, expireSeconds `86400`.
  - Blackout accepts and drops `icon`. Expiry of `0`, `1.5` or more than `604800`, text over 200 characters, and colours that are not `#RRGGBB` give 400.
  - `loadUrl` with `javascript:alert(1)` gives 400. `null`, `[]` and `{type:"nope"}` give 400.
  - `screenPower`, `brightness` and `screensaver` give 422.
  - `coverHtml({text:"<img src=x onerror=1>", ...})` contains `&lt;img` and not `<img`.
- [ ] **Step 2: Run** `pnpm vitest run test/agent`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement the three modules.** The cover is one full-window element with centred text and no scripts.
- [ ] **Step 4: Add the build.** `build:agent` runs `tsc -p agent/tsconfig.json && node scripts/package-agent.mjs`. Output goes to `dist-agent/`, so the entry point is `dist-agent/main.js`. The script writes `dist-agent/package.json` with `"type":"module"` and the root version, and copies `agent/tablet/` when it exists.
- [ ] **Step 5: Verify.** Tests pass, and `pnpm run build:agent` creates `dist-agent/config.js`.
- [ ] **Step 6: Commit.** `git commit -m "Agent: config, command validation and cover page"`

---

### Task 3: Browser pipe client

**Files:**
- Create: `agent/src/cdp.ts`
- Test: `test/agent/cdp.test.ts`

**Interfaces produced:**

```ts
export class CdpClosedError extends Error {}
export class CdpClient {
  constructor(input: Readable, output: Writable, opts?: { timeoutMs?: number }); // default 3000, below the dashboard's 5000
  send<T = unknown>(method: string, params?: object, sessionId?: string): Promise<T>;
  on(listener: (e: { method: string; params: unknown; sessionId?: string }) => void): void;
  close(): void;
}
```

- [ ] **Step 1: Write failing tests** using two `PassThrough` streams:
  - Replies that arrive out of order resolve the matching calls.
  - A message split across chunks, including inside a multi-byte character, is parsed. Two messages in one chunk are both handled.
  - A DevTools `error` reply rejects with its message.
  - A missing reply rejects after `timeoutMs`.
  - Stream end rejects every waiting call with `CdpClosedError`; later `send` calls reject the same way.
- [ ] **Step 2: Run** `pnpm vitest run test/agent/cdp.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Split buffered bytes on NUL before decoding UTF-8.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Agent: DevTools pipe client"`

---

### Task 4: Chromium control and recovery

**Files:**
- Create: `agent/src/browser.ts`, `test/agent/fake-chromium.ts`
- Test: `test/agent/browser.test.ts`

**Interfaces:**
- Consumes: `CdpClient`, `CdpClosedError`
- Produces:

```ts
export class BrowserDownError extends Error {}
export interface BrowserDriver {
  readonly up: boolean;
  start(): void;
  stop(): Promise<void>;
  onUp(cb: () => void): void; // each time Chromium is ready, including restarts
  navigate(url: string): Promise<void>;
  reload(): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  showCover(html: string): Promise<void>;
  hideCover(): Promise<void>;
  clearCache(): Promise<void>;
  clearCookies(): Promise<void>;
  screenshot(): Promise<Buffer>;
}
export interface BrowserProcess { input: Readable; output: Writable; onExit(cb: () => void): void; kill(): void }
export type LaunchBrowser = () => BrowserProcess;
export function launchChromium(cfg: Pick<AgentConfig, "chromiumPath" | "profileDir">): LaunchBrowser;
export class ChromiumDriver implements BrowserDriver {
  constructor(opts: { launch: LaunchBrowser; startUrl: string; log: (msg: string) => void });
}
```

**Decisions:**
- Flags: Task 1's, plus `--noerrdialogs --hide-crash-restore-bubble --disable-session-crashed-bubble --password-store=basic`. Remove a stale `SingletonLock` from the profile before starting.
- `Page.navigate` waits for the server's response, so navigation commands resolve on the reply **or after 250 ms**, whichever is first. Immediate protocol errors reject.
- Page failure means a main-frame `Page.frameNavigated` with `unreachableUrl`, or a main document response of 500 or above. Retry that address every 30 seconds. A successful load or new navigation command cancels the retry.
- Back and forward use `Page.getNavigationHistory` and `Page.navigateToHistoryEntry`. At either end they do nothing and succeed.
- The cover uses one extra tab. A second `showCover` replaces its content. `hideCover` activates the kiosk page before closing the cover, and succeeds when there is no cover.
- Screenshot: JPEG, quality 70, of the cover if shown, otherwise the kiosk page.
- Restart delays: 1, 2, 4, 8, 16, then 30 seconds. Reset after 60 seconds of healthy running.
- `beforeunload` dialogs are accepted. Other open dialogs are dismissed before a navigation command.

- [ ] **Step 1: Write `fake-chromium.ts`.** It speaks the pipe protocol from memory, records calls, and has helpers to emit events, exit and delay replies.
- [ ] **Step 2: Write failing tests** (fake timers where time matters):
  - `start()` opens `startUrl` and calls `onUp`.
  - Commands while down reject with `BrowserDownError`.
  - `navigate` resolves within 300 ms when the reply never arrives.
  - A failed page is retried at 30 seconds, and not after a different `navigate`.
  - **Review Focus 3:** a 502 main document is retried; a 404 is not.
  - **Review Focus 1:** a new page target with an opener loads its address in the kiosk page, then closes.
  - **Review Focus 2:** `Inspector.targetCrashed` on the kiosk page triggers a reload.
  - Showing the cover twice uses one tab. Hiding it activates the kiosk page before closing.
  - Exits restart with the listed delays, and `stop()` prevents a restart.
- [ ] **Step 3: Run** `pnpm vitest run test/agent/browser.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.** Expected on re-run: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Agent: control Chromium and recover from failures"`

---

### Task 5: Blackout state, system status and HTTP API

**Files:**
- Create: `agent/src/{kiosk,system,server,main}.ts`, `test/agent/fake-driver.ts`
- Test: `test/agent/{kiosk,system,server}.test.ts`

**Interfaces:**
- Consumes: `AgentConfig`, `parseCommand`, `coverHtml`, `BrowserDriver`, `BrowserDownError`
- Produces:

```ts
// kiosk.ts
export class Kiosk {
  constructor(browser: BrowserDriver, startUrl: string);
  run(command: AgentCommand): Promise<void>;
  screenshot(): Promise<Buffer>;
  get blackout(): { visible: boolean };
  get browserUp(): boolean;
}
// system.ts
export interface SystemStatus {
  model: string | null; os: string | null;
  battery: { level: number | null; charging: boolean | null; state: string | null };
}
export function readSystemStatus(root?: string): Promise<SystemStatus>; // root defaults to "/"
// server.ts
export function createAgentServer(o: {
  kiosk: Kiosk; token: string; version: string; system: () => Promise<SystemStatus>;
}): http.Server;
// GET /v1/status
export interface StatusBody extends SystemStatus {
  agentVersion: string; blackout: { visible: boolean }; browser: "up" | "down";
}
```

- [ ] **Step 1: Write failing `Kiosk` tests:**
  - Blackout for 60 seconds is visible, then hides itself at 60 seconds.
  - A second blackout replaces the first timer.
  - If Chromium restarts with 40 seconds left, the cover returns and expires on the original schedule.
  - If showing the cover fails, `blackout.visible` stays false.
  - If the browser is down when blackout is turned off, the state still clears and the cover does not return.
  - Navigation during blackout never hides the cover.
- [ ] **Step 2: Write failing `system` tests** with a temporary directory as root:
  - `BAT0/capacity` of `87` and status `Discharging` give 87 and `charging: false`.
  - `Charging` and `Full` give `true`. A missing battery gives nulls without throwing.
  - Model comes from `sys/class/dmi/id/product_name`, OS from `PRETTY_NAME` in `etc/os-release`.
- [ ] **Step 3: Write failing server tests** over real HTTP:
  - Missing or wrong token gives 401 on every path, including unknown ones, and the command does not run.
  - Correct token: unknown path 404, malformed JSON 400, body over 16 KB 400, `brightness` 422, browser down 503.
  - `/v1/status` gives 200 with `browser: "down"` when Chromium is down.
  - Screenshot has type `image/jpeg`. No response has an `access-control-allow-origin` header.
- [ ] **Step 4: Run** `pnpm vitest run test/agent`. Expected: the new tests FAIL.
- [ ] **Step 5: Implement.** Compare SHA-256 digests with `timingSafeEqual`. Success returns `{"ok":true}`, errors `{"error":"<reason>"}`.
- [ ] **Step 6: Implement `main.ts`.** Read the config path from `KIOSK_AGENT_CONFIG`, default `/etc/kiosk-agent/config.json`. Start the browser before listening. On `EADDRNOTAVAIL`, retry every 5 seconds. On SIGTERM, stop both and exit.
- [ ] **Step 7: Run all tests and `pnpm run build:agent`.** Expected: PASS, and `dist-agent/main.js` exists.
- [ ] **Step 8: Commit.** `git commit -m "Agent: blackout, status and HTTP API"`

---

### Task 6: Dashboard provider

**Files:**
- Create: `src/providers/kiosk-agent/index.ts`, `mock/kiosk-agent.ts`
- Modify: `src/providers/registry.ts`, `README.md`, `docs/adding-a-provider.md`
- Test: `test/contract/kiosk-agent.contract.test.ts`

**Interfaces:**
- Consumes: the HTTP API from Task 5
- Produces: `kioskAgentProvider: KioskProvider`; `MockKioskAgent` with `start()`, `stop()`, `setOffline(boolean)`, `port` and mutable `state`

- [ ] **Step 1: Write failing tests:**
  - `providerContract` passes against `MockKioskAgent`.
  - `providerContract` also passes against the real `createAgentServer` with the fake driver and a battery of 87.
  - With `browser: "down"`, polling is reachable and includes the warning `Browser is not running; the tablet is restarting it.`
  - A 2 MB screenshot succeeds; a 6 MB one fails with `protocol`.
  - The spec's status table maps to the listed provider errors.
  - `sleepStrategy(kioskAgentProvider)` has kind `blackout`.
- [ ] **Step 2: Run** `pnpm vitest run test/contract/kiosk-agent.contract.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement and register the provider.** Use the capabilities listed in the spec, `defaultPort: 8090`, token label `Agent token (printed by the installer)`, and an empty strict settings schema. Reject unsupported actions locally, without a request. Set `appName` to `Kiosk Agent`.
- [ ] **Step 4: Run the full test suite.** Expected: PASS.
- [ ] **Step 5: Update the two documents** and **commit.** `git commit -m "Provider: Linux kiosk agent"`

---

### Task 7: Smoke test with real Chromium

**Files:**
- Create: `agent/smoke/run.mjs`
- Modify: `agent/smoke/Dockerfile`, `package.json` (`smoke:agent`), `.github/workflows/ci.yml`

- [ ] **Step 1: Write the test.** In the container, start a local test page and the built agent under Cage. Over HTTP, check:
  1. Status reports `browser: "up"` within 30 seconds.
  2. A screenshot starts with the JPEG bytes `FF D8`.
  3. Blackout changes the screenshot, and a 2-second expiry restores the page without reloading it.
  4. `loadUrl` reaches the second test page.
  5. A `target="_blank"` link opens in the kiosk page.
  6. After Chromium is killed, status returns to `up` within 30 seconds.
- [ ] **Step 2: Run** `pnpm run smoke:agent`. Expected: six passing checks, exit code 0.
- [ ] **Step 3: Add a separate CI job** and make the `docker` job depend on it.
- [ ] **Step 4: Commit.** `git commit -m "Agent: smoke test with real Chromium"`

---

### Task 8: Installer and remote updates

**Files:**
- Create: `agent/install.sh`, `agent/update.sh`
- Create: `agent/tablet/{setup.sh,apply-release.sh,nightly.sh,kiosk-agent.service,kiosk-nightly.service,kiosk-nightly.timer}`
- Test: `test/agent/apply-release.test.ts`

**Interfaces:**
- `agent/install.sh <user@tablet>` and `agent/update.sh <user@tablet>` build the agent, copy it over SSH and run the matching tablet script with `sudo`.
- `apply-release.sh <release-dir>` accepts `KIOSK_ROOT` (default `/opt/kiosk-agent`), `HEALTH_CMD`, `RESTART_CMD` and `HEALTH_TIMEOUT` (default 60), so it can be tested without systemd.
- Releases live in `/opt/kiosk-agent/releases/<timestamp>`. `/opt/kiosk-agent/current` links to the active one.

- [ ] **Step 1: Write failing `apply-release.sh` tests** with temporary directories:
  - A healthy release becomes `current`, exits 0, and only the newest three releases remain.
  - An unhealthy release restores the previous link, restarts, and exits 1.
  - An unhealthy first install exits 1 with a clear message and does not delete the release.
- [ ] **Step 2: Implement it.** Swap links atomically with `ln -s` and `mv -T`. Those tests run on Linux only; skip them on macOS. Healthy means `/v1/status` reports `browser: "up"`. Read the token from the config inside Node, never from an argument. `update.sh` starts this through `systemd-run --wait --pipe`, so rollback completes even if SSH disconnects.
- [ ] **Step 3: Write `setup.sh`,** safe to run again, in this order:
  1. **Check first, change nothing.** Require Debian 13, Tailscale connected, a non-empty `authorized_keys` for the calling user, and an SSH session that arrived on the Tailscale address. **(Review Focus 5)** Otherwise stop and say how to fix it. `install.sh` passes the session's server address in.
  2. Install `nodejs chromium chromium-sandbox cage unattended-upgrades nftables openssh-server jq`.
  3. Create the `kiosk` system user and `/var/lib/kiosk-agent`.
  4. Create the config if missing, asking for the page address. Generate the token with `openssl rand -hex 32`. Mode 0640, owner `root:kiosk`.
  5. **(Review Focus 4)** For the active Wi-Fi connection, make it available to all users, store its password system-wide, set unlimited reconnect attempts, and turn off Wi-Fi power saving. If the password cannot be read, ask for it.
  6. Disable any desktop login screen and boot to `multi-user.target`.
  7. Mask sleep, suspend and hibernate. Ignore the lid and short power-button presses.
  8. Set `RuntimeWatchdogSec=60s`. Warn if `/dev/watchdog` is missing.
  9. Schedule downloads at 02:00 and security upgrades at 03:00. Turn on Tailscale's automatic updates.
  10. Disable SSH passwords. Block port 22 on every interface except `tailscale0` and loopback.
  11. Warn if the Tailscale key has an expiry date.
  12. Install the services, run `apply-release.sh`, then print the address, port and token.
- [ ] **Step 4: Write the services.** `kiosk-agent.service` runs `cage -- node /opt/kiosk-agent/current/main.js` as `kiosk` on tty1 with a login session, `Restart=always`, `RestartSec=3` and no start limit. The 04:00 job runs after any active upgrade. It reboots if `/run/reboot-required` exists; otherwise it restarts the kiosk.
- [ ] **Step 5: Verify.** Run `shellcheck` on all scripts through its Docker image, `systemd-analyze verify` on the units in the Debian container, and the Task 8 tests in a Linux container. Expected: no errors.
- [ ] **Step 6: Commit.** `git commit -m "Agent: installer, remote updates and nightly maintenance"`

---

### Task 9: Setup guide

**Files:**
- Create: `docs/kiosk-agent-setup.md`
- Modify: `README.md`, `docs/network-isolation.md` (ports 8090 and 22)

- [ ] **Step 1: Write the guide for someone new to Linux.** Follow the spec's seven steps. Each has the action, what you should see, and what to do if it differs. Confirm current download names, Surface boot buttons and installer screens from Debian, Microsoft and linux-surface pages while writing.
- [ ] **Step 2: Include these points:**
  - The backup and battery-swelling checks come first.
  - The USB trial has a clear "stop here and keep Windows" option.
  - A prominent warning appears immediately before the disk is erased.
  - Leave the root password blank, so the user gets `sudo`. Do not turn on disk encryption.
  - How to create an SSH key on a Mac and copy it to the tablet.
  - Tailscale tagging, key expiry and access rules.
  - Choose **Kiosk Agent** and enter port **8090** in the dashboard.
  - Everyday tasks: update, change the page, view logs, restart, and recover if the screen stays blank.
- [ ] **Step 3: Check** that every command matches the scripts and every link works.
- [ ] **Step 4: Commit.** `git commit -m "Docs: set up a Linux kiosk"`

---

### Task 10: Try it on the Surface

This needs the owner at the tablet. **Do not erase Windows until the USB trial passes and the owner confirms.**

- [ ] **Step 1:** Complete the USB trial: Wi-Fi, touch, display and battery.
- [ ] **Step 2:** Get the owner's explicit confirmation, then install using the guide. Correct the guide wherever reality differs.
- [ ] **Step 3:** Run checks 2 to 8 under "On the Surface" in the spec. Also power off the Wi-Fi router for 10 minutes and confirm the tablet reconnects.
- [ ] **Step 4:** Record results in the guide without real hostnames, addresses or tokens.
- [ ] **Step 5: Commit.** `git commit -m "Docs: record Surface Pro results"`
