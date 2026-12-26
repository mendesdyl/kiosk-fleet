# kiosk-fleet

**An open-source UI to manage kiosks.** kiosk-fleet is a self-hosted web dashboard (Node 22, Hono, htmx, SQLite via Drizzle, server-rendered JSX) that polls the HTTP remote-control APIs of kiosk apps, shows live per-device status over Server-Sent Events, and sends commands to one device, a group or all devices. Schedules are enforced server-side as desired state: blackout windows are reconciled every minute, and one-off actions are retried with backoff while a device is away. It sends notifications (ntfy and a generic webhook, configured on the Settings page) and supports OIDC, reverse-proxy, single-password or no auth, with admin and viewer roles.

- **Supported today:** [Kiosker](https://kiosker.io) on iOS / iPadOS (API v1.2), and Linux tablets running the Kiosk Agent in [`agent/`](agent) ([setup guide](docs/kiosk-agent-setup.md); not yet verified on real tablet hardware).
- **Stubbed:** Fully Kiosk Browser and FreeKiosk on Android (see [docs/adding-a-provider.md](docs/adding-a-provider.md)).
- **Not affiliated** with Kiosker, Fully Kiosk Browser, FreeKiosk or their authors. Names are used only to say which apps this tool talks to.

> Screenshots: _placeholder. Add images of the device grid, a device page and the schedule editor here._

## Why this exists

I manage a few kiosk tablets remotely and did not find a better tool for it, so I built this one. I am actively seeking feedback: ideas, bug reports, and especially pointers to existing tools that do this better.

- Ideas and questions: [GitHub Discussions](https://github.com/mendesdyl/kiosk-fleet/discussions)
- Bugs: [GitHub Issues](https://github.com/mendesdyl/kiosk-fleet/issues)

## Quick start (Docker Compose)

```bash
git clone https://github.com/mendesdyl/kiosk-fleet.git && cd kiosk-fleet
cp .env.example .env
```

Edit `.env`: set `SECRET_KEY` (generate with `openssl rand -base64 32`), `PUBLIC_URL`, and the settings for your auth mode ([docs/auth.md](docs/auth.md)). Then build and run:

```bash
docker compose up -d
```

To use the published image instead of building, point the Compose service at `ghcr.io/mendesdyl/kiosk-fleet:latest`, or pin a version such as `ghcr.io/mendesdyl/kiosk-fleet:0.1.0` (see [docs/releasing.md](docs/releasing.md)).

Open the dashboard through your reverse proxy (Compose binds it to `127.0.0.1:3000`). Add a device from the UI with its app, host, port (Kiosker: 8081, Kiosk Agent: 8090) and token. See [docs/kiosker-setup.md](docs/kiosker-setup.md) for preparing each iPad, [docs/kiosk-agent-setup.md](docs/kiosk-agent-setup.md) for a Linux kiosk, and [docs/network-isolation.md](docs/network-isolation.md) for keeping old devices isolated on Tailscale.

The container runs as a non-root user, works with a read-only root filesystem, has a healthcheck, and keeps everything in one SQLite file on the `/data` volume. It does not include Tailscale: run it on a host that is already on your tailnet.

## Try it without any kiosks

```bash
pnpm install
pnpm run dev:mock    # six simulated Kiosker iPads + the dashboard on http://127.0.0.1:3000
```

The mock implements the Kiosker API and can fake an offline device, a low battery, slow responses and auth errors. Scripted scenarios exercise notifications and schedules end to end. See [docs/development.md](docs/development.md).

## Documentation

- [docs/how-it-works.md](docs/how-it-works.md): features, architecture, how schedules stay reliable
- [docs/configuration.md](docs/configuration.md): environment variables and feature flags
- [docs/notifications.md](docs/notifications.md): ntfy and webhook notifications
- [docs/development.md](docs/development.md): dev environment, simulated kiosks, scenarios, commands
- [docs/releasing.md](docs/releasing.md): versioning, tags and Docker images
- [docs/auth.md](docs/auth.md): auth modes, Authentik walkthrough, reverse proxies
- [docs/kiosker-setup.md](docs/kiosker-setup.md): preparing each iPad
- [docs/kiosk-agent-setup.md](docs/kiosk-agent-setup.md): setting up a Linux kiosk, step by step
- [docs/network-isolation.md](docs/network-isolation.md): isolating old devices with Tailscale tags and access rules
- [docs/adding-a-provider.md](docs/adding-a-provider.md): the provider interface, capabilities and contract tests
- [docs/api-notes.md](docs/api-notes.md): Kiosker endpoints used and spec quirks
- [docs/decisions.md](docs/decisions.md): design decisions and why each dependency is here
- [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
