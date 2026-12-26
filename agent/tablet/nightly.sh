#!/usr/bin/env bash
# The 04:00 job: reboot if an update asks for it, otherwise restart the kiosk so that it runs
# the updated browser. Never while packages are being installed.
set -euo pipefail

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

deadline=$((SECONDS + WAIT_LIMIT))
while busy; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "Packages are still being installed after ${WAIT_LIMIT} s. Leaving the tablet as it is until tomorrow night." >&2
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
