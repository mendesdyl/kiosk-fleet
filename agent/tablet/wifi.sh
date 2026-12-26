#!/usr/bin/env bash
# Every minute: join the Wi-Fi again if NetworkManager has given up on it.
# When an access point refuses the tablet for a while (it was blocked, or the router is
# restarting), NetworkManager takes the saved password for wrong and stops trying until someone
# steps in, whatever its autoconnect settings say. Nobody is there to do that at a kiosk.
set -euo pipefail

export LC_ALL=C.UTF-8

devices="$(nmcli -t -f DEVICE,TYPE,STATE device)"
status=0
while IFS=: read -r device type state; do
  # While it is still trying, the state is "connecting (...)", and it is left alone.
  [ "$type" = wifi ] && [ "$state" = disconnected ] || continue
  if nmcli --wait 45 device connect "$device" </dev/null >/dev/null 2>&1; then
    # Priority 5 (notice): the unit keeps only that and above, not a start and stop each minute.
    echo "<5>The Wi-Fi was off and is connected again."
  else
    status=1
  fi
done <<<"$devices"
exit "$status"
