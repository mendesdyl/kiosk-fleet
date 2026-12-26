#!/usr/bin/env bash
# Makes a release current and goes back to the previous one if it is not healthy.
# Usage: apply-release.sh <release-dir>
set -euo pipefail

# A dropped SSH session must not stop a switch or a rollback halfway.
trap '' HUP PIPE

ROOT="${KIOSK_ROOT:-/opt/kiosk-agent}"
RESTART_CMD="${RESTART_CMD:-systemctl restart kiosk-agent.service}"
HEALTH_CMD="${HEALTH_CMD:-}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"
# How long the browser has to stay up, so that a release that crashes in a loop does not pass.
HEALTH_SETTLE="${HEALTH_SETTLE:-10}"
export KIOSK_ROOT="$ROOT"

# Writing to a session that is gone fails, and that must not end the script.
say() {
  { echo "$*"; } 2>/dev/null || true
  if command -v logger >/dev/null 2>&1; then
    logger -t kiosk-agent -- "$*" 2>/dev/null || true
  fi
}
die() {
  say "$*"
  exit 1
}

[ $# -eq 1 ] || die "Usage: apply-release.sh <release-dir>"
[ -f "$1/main.js" ] || die "Nothing changed: $1 has no main.js, so it is not a release."
source_dir="$(cd "$1" && pwd -P)"

mkdir -p "$ROOT/releases"
releases="$(cd "$ROOT/releases" && pwd -P)"

exec 9>"$ROOT/.lock"
flock -n 9 || die "Nothing changed: another update is running. Wait a minute and try again."

if [ "$(dirname "$source_dir")" = "$releases" ]; then
  release="$source_dir"
else
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  name="$stamp"
  n=1
  while [ -e "$releases/$name" ]; do
    n=$((n + 1))
    name="$stamp-$n"
  done
  release="$releases/$name"
  rm -rf "$releases"/.partial-*
  cp -R "$source_dir" "$releases/.partial-$name"
  # The kiosk user runs this code and must not be able to change it.
  if [ "$(id -u)" -eq 0 ]; then chown -R root:root "$releases/.partial-$name"; fi
  chmod -R u=rwX,go=rX "$releases/.partial-$name"
  mv -T "$releases/.partial-$name" "$release"
fi

previous=""
if [ -L "$ROOT/current" ] && [ -f "$ROOT/current/main.js" ]; then
  previous="$(cd "$ROOT/current" && pwd -P)"
fi
if [ "$previous" = "$release" ]; then previous=""; fi

switch_to() {
  rm -f "$ROOT/current.new"
  ln -s "$1" "$ROOT/current.new"
  mv -T "$ROOT/current.new" "$ROOT/current"
}

restart() {
  bash -c "$RESTART_CMD" || {
    say "The kiosk service did not restart."
    return 1
  }
}

# Succeeds when the browser is up, and prints something that changes if the service restarted.
check() {
  if [ -n "$HEALTH_CMD" ]; then
    bash -c "$HEALTH_CMD"
    return
  fi
  # The token is read inside Node: never an argument, never an environment variable.
  # shellcheck disable=SC2016 # JavaScript, not shell.
  timeout 10 "$(command -v /usr/bin/node node | head -n 1)" -e '
    const { readFileSync } = require("node:fs");
    const { listenHost, port = 8090, token } = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const host = listenHost.includes(":") ? `[${listenHost}]` : listenHost;
    fetch(`http://${host}:${port}/v1/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    })
      .then((res) => res.json())
      .then((body) => process.exit(body.browser === "up" ? 0 : 1))
      .catch(() => process.exit(1));
  ' "${KIOSK_AGENT_CONFIG:-/etc/kiosk-agent/config.json}" 2>/dev/null &&
    systemctl show -p MainPID -p NRestarts kiosk-agent.service
}

healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) first again i stayed
  while :; do
    if first="$(check)"; then
      stayed=yes
      for ((i = 0; i < HEALTH_SETTLE; i++)); do
        sleep 1
        if ! again="$(check)" || [ "$again" != "$first" ]; then
          stayed=no
          break
        fi
      done
      if [ "$stayed" = yes ]; then return 0; fi
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then return 1; fi
    sleep 1
  done
}

say "Switching to release $(basename "$release")."
switch_to "$release"

say "Waiting for the browser to come up and stay up (at least ${HEALTH_SETTLE} s)."
if restart && healthy; then
  say "Release $(basename "$release") is running."
  # Keep the newest three; names are timestamps, so they sort by age.
  all=("$releases"/*/)
  for ((i = 0; i < ${#all[@]} - 3; i++)); do
    old="${all[$i]%/}"
    if [ "$old" != "$release" ]; then rm -rf "$old"; fi
  done
  exit 0
fi

if [ -z "$previous" ]; then
  die "The new release is not healthy, and there is no earlier release to go back to. It is left in place. See why with: sudo journalctl -u kiosk-agent -n 50"
fi

say "The new release is not healthy. Going back to $(basename "$previous")."
switch_to "$previous"
if restart && healthy; then
  rm -rf "$release"
  die "Update failed: went back to $(basename "$previous"), which is running. See why with: sudo journalctl -u kiosk-agent -n 100"
fi
die "Update failed: went back to $(basename "$previous"), but it is not healthy either. See why with: sudo journalctl -u kiosk-agent -n 100"
