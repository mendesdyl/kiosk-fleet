# Releasing

kiosk-fleet uses semantic versions (`MAJOR.MINOR.PATCH`), starting at `v0.1.0`. The version in `package.json` matches the git tag.

## Cutting a release

1. In a pull request, bump `version` in `package.json` and `APP_VERSION` in `src/meta.ts` (the version logged at startup) to the same value. Merge once CI passes.
2. After the merge, the maintainer pushes a tag on `main`:

   ```bash
   git checkout main && git pull
   git tag v0.1.1
   git push origin v0.1.1
   ```

3. CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) then:
   - runs lint, typecheck, tests, build and the gitleaks scan,
   - builds `linux/amd64` and `linux/arm64` images and pushes `ghcr.io/mendesdyl/kiosk-fleet:0.1.1` and `:latest`,
   - creates a GitHub release with generated notes (or uses the existing one), and attaches the
     kiosk agent: `kiosk-agent.tar.gz` and `kiosk-agent.tar.gz.sha256`. Nothing is published if
     the tag and the version in `package.json` differ.

A tag with a hyphen, such as `v0.3.0-rc.1`, becomes a pre-release. Tablets do not install it.

Every push to `main` also publishes `:main` and `:sha-<short>`. These are moving builds for testing, not releases.

## Using the images

Pin a version tag (`ghcr.io/mendesdyl/kiosk-fleet:0.1.1`) in production if you do not want surprise upgrades. `:latest` follows the newest release tag.

## The kiosk agent

Tablets install and update the agent from the latest release. They decide by the version number,
so a change to the agent reaches them only after a version bump. `pnpm run package:agent` builds
the same two files locally, in `dist-release/`.

First install, on a Debian 13 tablet that is on Tailscale and has your SSH key in the
`~/.ssh/authorized_keys` of a user with sudo rights (not `kiosk`):

```bash
mkdir -p ~/kiosk-install && cd ~/kiosk-install
wget https://github.com/mendesdyl/kiosk-fleet/releases/latest/download/kiosk-agent.tar.gz
wget https://github.com/mendesdyl/kiosk-fleet/releases/latest/download/kiosk-agent.tar.gz.sha256
sha256sum -c kiosk-agent.tar.gz.sha256 && tar -xzf kiosk-agent.tar.gz
sudo kiosk-agent/tablet/setup.sh --start-url https://kiosk-1.example.ts.net/
```

If the page address contains a password or key, leave out `--start-url` and type the address when setup asks: `sudo` records its command lines in the tablet's log.

If `wget` saved a second copy (`kiosk-agent.tar.gz.1`), start again in an empty folder. Without a
terminal, setup never asks anything and does not print the token.

Updates, by hand: `sudo kiosk-agent-update`. It replaces the agent only. When a release also
changes the tablet's system files, run `sudo /opt/kiosk-agent/current/tablet/setup.sh` afterwards.

From a computer with a checkout of this repository, `agent/install.sh <user@tablet>` and
`agent/update.sh <user@tablet>` do the same over SSH.

## Branch protection

`main` is protected: changes land through pull requests with passing CI. Do not push to `main` directly. Only tags are pushed by the maintainer.
