#!/usr/bin/env bash
# The last part of setup: the changes that can end the session that started it. setup.sh runs
# this in a systemd unit of its own, so it completes even if that session is gone.
# Nothing that survives a reboot replaces the desktop until the kiosk has proven to work.
set -euo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

LIB=/usr/local/lib/kiosk-agent
CONFIG=/etc/kiosk-agent/config.json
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

# The kiosk is enabled only after it has worked, so this says whether there is one to keep.
first_install=yes
if systemctl is-enabled --quiet kiosk-agent.service 2>/dev/null; then first_install=no; fi
switching=no
kept=no
reported=no

restore_previous() {
  systemctl stop kiosk-agent.service
  # The release stays in releases/, to be looked at.
  rm -f /opt/kiosk-agent/current
  systemctl unmask --runtime getty@tty1.service
  if [ -n "$desktop" ]; then
    for unit in $desktop; do
      systemctl start "$unit" || out "PROBLEM: The desktop did not start. Reboot the tablet to get it back."
    done
    out "The desktop was started again. It may show its login screen; a reboot signs in as before."
  else
    systemctl start getty@tty1.service
  fi
  out "Nothing about the desktop has changed: a reboot gives you what you had before."
}

# Every way out of this script ends the result with a RESULT line.
finished() {
  trap - EXIT
  set +e
  [ "$reported" = yes ] && return
  if [ "$first_install" = yes ] && [ "$switching" = yes ] && [ "$kept" = no ]; then
    restore_previous
  elif [ "$first_install" = no ] && [ "$switching" = yes ]; then
    systemctl start kiosk-agent.service
  fi
  rm -rf "$LIB/staging"
  out "SSH now accepts keys only. To undo that:"
  out "    sudo rm -f /etc/ssh/sshd_config.d/00-kiosk-agent.conf"
  out "    sudo systemctl reload ssh"
  out "    sudo systemctl disable --now kiosk-firewall"
  out "RESULT: setup did NOT finish. Fix the problem above and run setup again."
  exit 1
}

rm -f "$RESULT"
install -m 0644 /dev/null "$RESULT"
trap finished EXIT
trap 'exit 1' HUP INT TERM
out "Setup is finishing ($(date '+%Y-%m-%d %H:%M')). This file is complete once it has a RESULT line."

if ! { systemctl enable kiosk-firewall.service && systemctl restart kiosk-firewall.service; }; then
  problem "The SSH firewall rule could not be applied, so the screen was left as it was. See: sudo journalctl -u kiosk-firewall"
  exit 1
fi

# The kiosk takes over the first screen. Text logins stay on Ctrl+Alt+F2 to F6.
# --runtime: forgotten at a reboot, until the kiosk has proven to work.
switching=yes
systemctl mask --runtime getty@tty1.service
systemctl stop getty@tty1.service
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

healthy=no
if ! "$LIB/apply-release.sh" "$LIB/staging" 2>&1 | tee -a "$RESULT"; then
  problem "The kiosk did not start properly. See: sudo journalctl -u kiosk-agent -n 50"
else
  pid="$(pgrep -u "$uid" -f '^/usr/bin/node /opt/kiosk-agent/current/main.js' | head -n 1)" || pid=""
  runtime=""
  if [ -n "$pid" ]; then
    # The agent can exit between the two looks.
    runtime="$(tr '\0' '\n' 2>/dev/null <"/proc/$pid/environ" | sed -n 's/^XDG_RUNTIME_DIR=//p')" || runtime=""
  fi
  if [ "$runtime" = "/run/user/$uid" ] && [ -d "$runtime" ]; then
    healthy=yes
    out "The kiosk runs in a new session of its own ($runtime)."
  else
    problem "The kiosk is not running in its own login session. Reboot the tablet, then run setup again."
  fi
fi
if [ "$healthy" = no ]; then
  exit 1
fi

# It works: from now on the tablet starts into the kiosk.
systemctl enable kiosk-agent.service kiosk-nightly.timer kiosk-wifi.timer
kept=yes
systemctl restart kiosk-nightly.timer || problem "The nightly job did not start. Reboot the tablet."
systemctl restart kiosk-wifi.timer || problem "The Wi-Fi check did not start. Reboot the tablet."
systemctl mask getty@tty1.service || problem "The text login on the first screen could not be turned off."
# The alias link is how Debian's login screens are enabled; gdm3 has nothing else to disable.
if [ -L /etc/systemd/system/display-manager.service ]; then
  systemctl disable display-manager.service || problem "The desktop login screen could not be turned off."
fi
systemctl set-default multi-user.target || problem "The tablet could not be set to start without the desktop."
rm -rf "$LIB/staging"

address="$(jq -r .listenHost "$CONFIG")" || address="(see $CONFIG)"
port="$(jq -r '.port // 8090' "$CONFIG")" || port=8090
out ""
out "In the dashboard, add a device with:"
out "    App:      Kiosk Agent (Linux)"
out "    Host:     $address"
out "    Port:     $port"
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
out ""
"$LIB/way-back.sh" | tee -a "$RESULT" || true
out ""
out "Reboot the tablet once while you are standing next to it, and check that the page comes"
out "back by itself: sudo reboot"
out "Later updates of the kiosk program: sudo kiosk-agent-update"
out ""
if [ -n "$problems" ]; then
  out "RESULT: setup did NOT finish. Fix the PROBLEM above and run setup again."
  reported=yes
  exit 1
fi
out "RESULT: setup is complete."
reported=yes
