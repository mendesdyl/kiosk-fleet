#!/usr/bin/env bash
# mice.sh ignore | restore
# While the kiosk runs, Cage gets no mouse or touchpad, only the touchscreen and keyboards.
# Many tablets report a mouse even with none attached. It would rest in the middle of the page,
# and pages show buttons to a mouse that rests on them. kiosk-agent.service runs this before
# the kiosk starts and after it stops, and a reboot forgets it, so a desktop keeps its mouse.
set -euo pipefail

RULES="${RULES:-/run/udev/rules.d/90-kiosk-agent.rules}"

case "${1:-}" in
  ignore)
    mkdir -p "$(dirname "$RULES")"
    for kind in MOUSE TOUCHPAD POINTINGSTICK; do
      echo "SUBSYSTEM==\"input\", ENV{ID_INPUT_$kind}==\"1\", ENV{LIBINPUT_IGNORE_DEVICE}=\"1\""
    done >"$RULES"
    ;;
  restore) rm -f "$RULES" ;;
  *)
    echo "Use: mice.sh ignore | restore" >&2
    exit 2
    ;;
esac

udevadm control --reload
# Only the devices concerned; several matches mean any of them.
timeout 10 udevadm trigger --settle --action=change --subsystem-match=input \
  --property-match=ID_INPUT_MOUSE=1 --property-match=ID_INPUT_TOUCHPAD=1 \
  --property-match=ID_INPUT_POINTINGSTICK=1
