#!/usr/bin/env bash
# How to get back to what the tablet had. setup.sh prints it before the switch and finish.sh
# repeats it in the result, so the text is here only.
set -euo pipefail

BEFORE=/etc/kiosk-agent/desktop-before

echo "For a text login on the tablet itself, press Ctrl+Alt+F2 (Ctrl+Alt+F1 returns to the first screen)."
[ -s "$BEFORE" ] || exit 0
echo "To get the desktop back once the kiosk is running (your files and its automatic login are not touched):"
echo "    sudo systemctl disable --now kiosk-agent kiosk-nightly.timer kiosk-wifi.timer"
echo "    sudo systemctl unmask getty@tty1"
manager="$(sed -n 's/^manager=//p' "$BEFORE")"
if [ -n "$manager" ]; then
  echo "    sudo ln -sf $manager /etc/systemd/system/display-manager.service"
fi
echo "    sudo systemctl set-default $(sed -n 's/^default=//p' "$BEFORE")"
echo "    sudo reboot"
