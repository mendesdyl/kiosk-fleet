#!/usr/bin/env bash
# The last part of setup: the changes that can end the session that started it. setup.sh runs
# this in a systemd unit of its own, so it completes even if that session is gone.
set -euo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

LIB=/usr/local/lib/kiosk-agent
CONFIG=/etc/kiosk-agent/config.json
BEFORE=/etc/kiosk-agent/desktop-before
# In a directory only root can write to, and without the token.
RESULT=/var/log/kiosk-agent-setup-result

user="$1"
local_run="$2"
desktop="$3"

out() { echo "$*" | tee -a "$RESULT"; }
problems=""
problem() {
  problems="yes"
  out "PROBLEM: $*"
}

rm -f "$RESULT"
install -m 0644 /dev/null "$RESULT"
out "Setup is finishing ($(date '+%Y-%m-%d %H:%M')). This file is complete once it has a RESULT line."

{ systemctl enable kiosk-firewall.service && systemctl restart kiosk-firewall.service; } ||
  problem "The SSH firewall rule could not be applied. See: sudo journalctl -u kiosk-firewall"

# The kiosk takes over the first screen. Text logins stay on Ctrl+Alt+F2 to F6.
{ systemctl mask getty@tty1.service && systemctl stop getty@tty1.service; } ||
  problem "The text login on the first screen could not be turned off."
systemctl stop kiosk-agent.service 2>/dev/null || true
for unit in $desktop; do
  systemctl stop "$unit" || problem "The desktop could not be closed. Reboot the tablet."
done

# Anything left of an earlier session of the kiosk user (a desktop, its browser, its services)
# has to be gone before the kiosk starts as the same user.
uid="$(id -u kiosk)"
loginctl terminate-user kiosk >/dev/null 2>&1 || true
systemctl stop "user@$uid.service" 2>/dev/null || true
for ((i = 0; i < 20; i++)); do
  pgrep -u "$uid" >/dev/null || break
  sleep 1
done
pkill -KILL -u "$uid" || true
# So that the kiosk's session gets a new runtime directory, not the desktop's.
systemctl stop "user-runtime-dir@$uid.service" 2>/dev/null || true
sleep 1
if pgrep -u "$uid" >/dev/null; then
  problem "Programs of the user 'kiosk' are still running. Reboot the tablet."
fi
chvt 1 2>/dev/null || true

if ! "$LIB/apply-release.sh" "$LIB/staging" 2>&1 | tee -a "$RESULT"; then
  problem "The kiosk did not start properly. See: sudo journalctl -u kiosk-agent -n 50"
else
  pid="$(pgrep -u "$uid" -f '^/usr/bin/node /opt/kiosk-agent/current/main.js' | head -n 1 || true)"
  runtime=""
  if [ -n "$pid" ]; then
    runtime="$(tr '\0' '\n' <"/proc/$pid/environ" | sed -n 's/^XDG_RUNTIME_DIR=//p')"
  fi
  if [ "$runtime" = "/run/user/$uid" ] && [ -d "$runtime" ]; then
    out "The kiosk runs in a new session of its own ($runtime)."
  else
    problem "The kiosk is not running in its own login session. Reboot the tablet, then run setup again."
  fi
fi
rm -rf "$LIB/staging"

address="$(jq -r .listenHost "$CONFIG")"
out ""
out "In the dashboard, add a device with:"
out "    Type:     Kiosk Agent"
out "    Address:  $address"
out "    Port:     $(jq -r '.port // 8090' "$CONFIG")"
out "    Token:    shown by: sudo jq -r .token $CONFIG"
out "    Leave \"Use HTTPS\" unchecked."
if [ "$local_run" = yes ]; then
  out ""
  out "Now test key login from your computer. It must work without asking for the tablet's password:"
  out "    ssh -o PreferredAuthentications=publickey $user@$address true"
  out "If it does not, undo the SSH changes at the tablet (or in a session that is still open):"
  out "    sudo rm -f /etc/ssh/sshd_config.d/00-kiosk-agent.conf"
  out "    sudo systemctl reload ssh"
  out "    sudo systemctl disable --now kiosk-firewall"
fi
if [ -s "$BEFORE" ]; then
  out ""
  out "To get the desktop back (your files and its automatic login were not touched):"
  out "    sudo systemctl disable --now kiosk-agent kiosk-nightly.timer"
  out "    sudo systemctl unmask getty@tty1"
  manager="$(sed -n 's/^manager=//p' "$BEFORE")"
  if [ -n "$manager" ]; then
    out "    sudo ln -sf $manager /etc/systemd/system/display-manager.service"
  fi
  out "    sudo systemctl set-default $(sed -n 's/^default=//p' "$BEFORE")"
  out "    sudo reboot"
fi
out ""
out "Reboot the tablet once while you are standing next to it, and check that the page comes"
out "back by itself: sudo reboot"
out "For a text login on the tablet itself, press Ctrl+Alt+F2 (Ctrl+Alt+F1 returns to the kiosk)."
out "Later updates of the kiosk program: sudo kiosk-agent-update"
out ""
if [ -n "$problems" ]; then
  out "RESULT: setup did NOT finish. Fix the PROBLEM above and run setup again."
  exit 1
fi
out "RESULT: setup is complete."
