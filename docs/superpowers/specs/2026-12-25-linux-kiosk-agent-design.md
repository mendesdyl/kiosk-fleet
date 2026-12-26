# Linux kiosk agent: design

Status: **approved** (2026-12-25)

## What and why

kiosk-fleet can only manage devices running Kiosker, which is iOS / iPadOS only. We want a first-generation Surface Pro (Intel, 2013) to appear in the same dashboard, with the same commands and schedules.

No suitable remote-control app was found for it, so this adds two pieces:

1. **The agent:** a small program on the tablet that shows a web page full screen and accepts commands over HTTP.
2. **The provider:** the dashboard code that talks to the agent.

## Decisions

| Decision | Whose |
|---|---|
| The tablet is a first-generation Surface Pro | User |
| Build a tablet program and a matching provider | User |
| A different operating system is acceptable, with a guided setup | User |
| It can be updated remotely, if possible | User |
| The kiosk always comes back up | User |
| Use Debian 13 as that system. **This erases Windows and everything on the tablet** | Proposed |
| The kiosk page is for viewing and tapping, not typing | Proposed |
| The Surface displays a page; it does not host the dashboard | Proposed |

## Goals

- Add the tablet from the existing "Add device" form and control it like an iPad.
- Blackout windows and one-off schedules work without scheduler changes.
- The tablet recovers unattended from a reboot, a browser crash or a network outage.
- Someone new to Linux can set it up by following the guide.
- After setup, routine updates need no visit to the tablet.
- A tablet installs and updates the agent from the project's GitHub releases, with no checkout on it.
- A dead dashboard or agent never leaves the screen dark indefinitely.

## Non-goals

- Windows or Surface RT support.
- An on-screen keyboard.
- True screen-off, brightness control or a screensaver.
- An update button in the dashboard. Updates are automatic, or one command run on the tablet or from your computer.
- Remote upgrades to a new major Debian version.
- Resisting someone with physical access and a keyboard.

## Approaches considered

| Approach | Good | Bad |
|---|---|---|
| **A. Own agent and provider (chosen)** | Accurate status and errors, screenshots, an API we control | We maintain a small program |
| B. Agent imitates Kiosker's API | No dashboard changes | Appears as an iPad running Kiosker, gives wrong troubleshooting advice, no screenshots |
| C. Existing kiosk browser, such as K\|Browser | Less code on the tablet | Blackout, expiry and battery support unconfirmed; still needs a provider |
| D. playdash | Closest ready-made option | Runs in Docker; turns off Chromium's sandbox; no blackout, screenshot or battery documented |
| E. balena browser block | Maintained browser container | Built for balenaOS; no authentication, blackout or battery documented |
| F. TouchKio | Ready-made kiosk app | Controlled over MQTT only; needs a desktop |
| G. OpenKiosk | Runs on Debian 13 | Its own web management; no documented API |

D to G were checked on 2026-12-25. None fits without giving up a requirement.

**Why Debian rather than Windows 10:** regular Windows 10 security updates ended in October 2025. Debian 13 packages everything the agent needs: Node.js 20, Chromium and Cage (a program that shows one app full screen). The linux-surface project lists touch, Wi-Fi, battery status and buttons as working on this model.

## How it fits together

```text
Dashboard ── HTTP over Tailscale, with token ──> Agent (Node.js)
                                                   │ private pipe
                                                   v
                                                 Chromium, full screen in Cage
```

systemd starts Cage at boot, Cage starts the agent, and the agent starts Chromium. All run as an unprivileged `kiosk` user. An existing `kiosk` user is reused, with its files left in place, provided it has no administrator rights; setup stops otherwise.

The agent controls Chromium through `--remote-debugging-pipe`, so no browser debugging port is opened. Chromium gets its own profile directory and keeps its sandbox on.

## Agent behaviour

### Commands

| Dashboard action | On the tablet |
|---|---|
| Reload, back, forward | Applied to the kiosk page |
| Go to start page | Opens `startUrl` from the tablet's config |
| Load URL | Opens the address; only `http` and `https` are accepted |
| Blackout on | Brings a full-screen cover page to the front |
| Blackout off | Removes the cover; the kiosk page is as it was left |
| Clear cache, clear cookies | Clears them for the whole browser profile |
| Screenshot | JPEG of what is currently visible, including the cover |

Navigation commands sent during a blackout apply to the page underneath and do not lift the cover.

### Blackout

- The cover is a separate tab, so the kiosk page keeps its state.
- Text and colours follow the dashboard's request. Text is inserted as plain text, never HTML. The `icon` field is ignored.
- The agent runs the expiry timer. A new blackout command replaces the cover and timer. With no expiry given, it clears after 24 hours.
- Tapping the cover does nothing.
- Blackout state is not saved. After a restart the page is visible, and the scheduler restores an active window on a later pass, once a poll has reported the change.
- The backlight stays on, so a black screen may glow faintly in a dark room.

### Recovery

- If the kiosk page fails to load, retry it every 30 seconds until it loads or another address is requested.
- If Chromium exits, restart it with increasing delays, up to 30 seconds, and open `startUrl`. An active blackout is reapplied with its remaining time.
- If the agent exits, systemd restarts it.
- If the Tailscale address is not ready at boot, keep retrying to listen while showing the page.
- Sleep and suspend are disabled, because the dashboard cannot reach a sleeping tablet.
- If the whole system freezes, a watchdog timer restarts it, provided the Surface's hardware timer works under Debian.
- The disk is not encrypted, because an encrypted disk would wait for a password at every boot. Anyone who steals the tablet could read its files, including saved logins.

**The limit:** if the battery drains completely, the tablet may need someone to press its power button. We will test this. Keep it plugged in.

## Setup, step by step

`docs/kiosk-agent-setup.md` walks through this with the exact clicks and commands, what you should see, and what to do if it differs. A tablet that already runs Debian 13 starts at step 5.

You need a USB stick (8 GB or larger), the charger and a keyboard. The Surface Pro has one USB port, so a USB keyboard also needs a hub; a Type or Touch Cover avoids that.

1. **Back up** anything you want from the tablet, and check the battery is not swollen.
2. **Make the USB stick** on your computer with the Debian live image.
3. **Try Debian without installing.** Start the Surface from the stick and check Wi-Fi, touch and battery. You can still stop here with Windows untouched.
4. **Install Debian.** This is the point of no return for Windows.
5. **Prepare Debian:** join Tailscale, tag the tablet, disable its key expiry (an expired key would cut off remote access), turn on the SSH server, set up key login, and have the page address ready.
6. **Run setup** on the tablet from the latest GitHub release (`tablet/setup.sh`). The second path is `agent/install.sh` from your computer.
7. **Add it to the dashboard** and run the checks under Testing.

Setup checks everything before it changes anything. The desktop stays the one that starts at boot until the kiosk has proven to work. The token is printed only to a terminal.

## Remote updates

| What | How |
|---|---|
| Debian and Chromium security fixes | Installed automatically each night |
| Tailscale | Its built-in automatic updates |
| The agent | `sudo kiosk-agent-update` on the tablet (latest GitHub release), or `agent/update.sh <tablet>` from your computer |
| The tablet's system files | Run `tablet/setup.sh` again |
| The page address and other settings | Edit the config over SSH, then restart the service |

- Releases carry `kiosk-agent.tar.gz` and its SHA-256 checksum, built by CI from a version tag. The tablet refuses a download that does not match. It compares version numbers only, so an agent change reaches it after a version bump.
- The kiosk restarts at 04:00 local time to load browser updates. The tablet reboots then only when an update requires it. The page is briefly unavailable, and during a blackout it shows until the dashboard restores the cover.
- An agent update keeps the previous version. If the new one does not report healthy within 60 seconds, the script switches back.
- SSH accepts keys only, no passwords, and new connections are accepted only through Tailscale. The access rules must allow your computer to reach port 22 on the tablet.

## Agent API

JSON over HTTP, default port `8090`. Every request needs `Authorization: Bearer <token>`.

| Request | Purpose |
|---|---|
| `GET /v1/status` | Battery, charging, model, OS, agent version, blackout state, browser health |
| `POST /v1/command` | Runs one action |
| `GET /v1/screenshot` | JPEG image |

The command body is the dashboard's existing `Action` shape, for example `{"type":"blackout","on":true,"expireSeconds":3600}`. The agent validates it independently.

| Status | Meaning | Provider error |
|---|---|---|
| 400 | Invalid command | `bad_request` |
| 401 | Missing or wrong token | `unauthorized` |
| 404 | Unknown path | `protocol` |
| 422 | Valid action the agent does not support | `unsupported` |
| 500 | Unexpected error in the agent | `device_error` |
| 502 | The browser is running but did not carry out a command or screenshot | `device_error` |
| 503 | Browser is not running | `device_error` |

`/v1/status` still answers 200 when the browser is down, with `browser: "down"`. The provider turns this into a warning, so the device stays online with the problem shown.

A command succeeds once Chromium accepts it, not once the page finishes loading. This keeps slow pages within the dashboard's timeout.

## Security

- The agent listens on one configured address. The installer sets this to the tablet's Tailscale IP, and the agent refuses wildcard addresses such as `0.0.0.0`.
- The installer generates a random token in `/etc/kiosk-agent/config.json`, readable only by root and the `kiosk` group. Tokens are compared in constant time and never logged.
- Request bodies are limited to 16 KB. No cross-origin access is allowed.
- Plain HTTP is acceptable because Tailscale encrypts the connection, as with the iPads today.
- Tag the tablet `tag:kiosk` and allow the dashboard to reach port 8090, following `docs/network-isolation.md`.
- **Screenshots are visible to everyone who can view the dashboard, including viewers.** Do not show anything on the kiosk that viewers should not see.

## Dashboard changes

- Add `src/providers/kiosk-agent/index.ts` and register it. Name: "Kiosk Agent"; platform: "Linux".
- Capabilities: `refresh`, `home`, `navigation`, `loadUrl`, `blackout`, `screenshot`, `clearCache`, `clearCookies`, `status.battery`, `status.blackout`.
- Allow screenshot responses up to 5 MB, above the HTTP helper's 1 MB default.
- Update the README, `docs/adding-a-provider.md` and add `docs/kiosk-agent-setup.md`.

There are no database, scheduler or authentication changes. The "Add device" form preselects Kiosker and port 8081, so the setup guide will say to choose Kiosk Agent and enter 8090.

## Where the code lives

- `agent/` in this repository, in TypeScript, with its own build config.
- No runtime npm dependencies, so installing means copying the built files and using Debian's Node.js 20.
- `agent/tablet/setup.sh` installs packages, creates the user (or reuses `kiosk`), config and service, disables sleep, and sets up automatic updates, the watchdog and SSH. `agent/install.sh` copies the agent over and runs it. Running either again keeps the existing config and token.
- The Docker image continues to contain only the dashboard.

## Testing

**Automated**

- The existing provider contract tests, run against a mock agent.
- The same contract run against the real agent code with a fake browser, so the mock and agent cannot drift apart.
- Agent tests for authentication, validation, blackout expiry, crash recovery and page retry.
- A CI smoke test with real Chromium, covering pipe control, the cover tab and screenshots.

**On the Surface**

1. Before erasing anything, boot Debian from USB. Check Wi-Fi, touch, display and battery reporting.
2. Reboot: the page appears without anyone touching the tablet.
3. Run every action from the dashboard.
4. Run a short blackout window. Repeat with the dashboard stopped, and confirm the cover clears itself.
5. Kill Chromium, then disconnect Wi-Fi, and confirm both recover.
6. Update the agent remotely, then push a deliberately broken version and confirm it switches back.
7. Let the battery drain, reconnect power, and record whether it starts by itself.
8. Leave it running for 24 hours and check that it is still responsive.

## Risks

| Risk | Response |
|---|---|
| Debian's Chromium launcher does not pass the control pipe through | Test this first. Fallback: a debugging port bound to loopback only |
| Cover tab does not behave well in Cage | Test this first. Fallback: an overlay injected into the page |
| 4 GB of RAM is tight for heavy pages | Check during the 24-hour run |
| An automatic update breaks the display | SSH still works for repair, since it does not depend on the kiosk service |
| An old battery kept on charge can swell | Inspect it before mounting; stop using the tablet if the case bulges |

**Tested** (Debian 13 arm64 container, Chromium 156, Cage 0.2.0, Node 20.19.2): both browser risks are cleared, so neither fallback is needed. The control pipe passes through Debian's launcher, and the cover tab shows and lifts on the screen with the kiosk page's state intact. Two rules follow:

- Attach only to the kiosk page and the cover tab. Automatically attaching to every new tab freezes the page when it calls `window.open`.
- Screenshot only the tab in front. Capturing a hidden tab is slow and often never answers.

The tablet's Intel hardware and real display are still untested.

## Build order

1. Prove browser control and the cover tab with a throwaway test.
2. Agent and its tests.
3. Provider, mock and contract tests.
4. Installer, update script and setup guide.
5. Hardware checks on the Surface.
