#!/usr/bin/env bash
# The 04:00 job: reboot if an update asks for it, otherwise restart the kiosk so that it runs
# the updated browser. Never while packages or a kiosk update are being installed.
set -euo pipefail

ROOT="${KIOSK_ROOT:-/opt/kiosk-agent}"
REBOOT_FLAG="${REBOOT_FLAG:-/run/reboot-required}"
WAIT_LIMIT="${WAIT_LIMIT:-7200}"
POLL="${POLL:-30}"

busy() {
  local unit state locks
  for unit in apt-daily.service apt-daily-upgrade.service; do
    state="$(systemctl is-active "$unit" || true)"
    case "$state" in
      active | activating | deactivating | reloading) return 0 ;;
    esac
  done
  # Someone may be running apt by hand. If the locks cannot be listed, assume so.
  locks="$(lslocks --noheadings --output PATH)" || return 0
  grep -Eq '^/var/lib/dpkg/lock(-frontend)?$' <<<"$locks"
}

# apply-release.sh's lock: a restart or reboot during an update would leave a release current
# that has not proven to work. Held until this job ends.
mkdir -p "$ROOT"
exec 9>"$ROOT/.lock"

deadline=$((SECONDS + WAIT_LIMIT))
while busy || ! flock -n 9; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "Packages or a kiosk update are still being installed after ${WAIT_LIMIT} s. Leaving the tablet as it is until tomorrow night." >&2
    exit 1
  fi
  sleep "$POLL"
done

if [ -e "$REBOOT_FLAG" ]; then
  echo "An update asks for a reboot. Rebooting."
  systemctl reboot
else
  systemctl restart kiosk-agent.service
fi
