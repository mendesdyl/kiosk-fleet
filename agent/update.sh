#!/usr/bin/env bash
# Replaces the agent on a tablet that install.sh has set up, and goes back to the previous
# version if the new one is not healthy. Usage: agent/update.sh user@<tablet>
set -euo pipefail

# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"

[ $# -eq 1 ] || die "Give the tablet as user@address." "Example: agent/update.sh alex@100.64.0.10"
target="$1"
check_target "$target" agent/update.sh

APPLY=/usr/local/lib/kiosk-agent/apply-release.sh

echo "==> Checking the tablet."
ssh -n -o ConnectTimeout=15 "$target" "test -x $APPLY && systemctl is-enabled --quiet kiosk-agent.service" ||
  die "Could not reach $target, or it has not been set up as a kiosk. Nothing was changed." \
    "Check the address; for a new tablet run agent/install.sh $target."

build_agent
upload_agent "$target" -o ConnectTimeout=15

echo "==> Switching to the new version. It may ask for your password on the tablet (sudo)."
# Run by systemd, so that a switch or rollback finishes even if your connection drops.
ssh -t -o ConnectTimeout=15 "$target" \
  "trap 'rm -rf $REMOTE_DIR' EXIT; sudo systemd-run --wait --pipe --collect --quiet --unit=kiosk-apply-release $APPLY '$REMOTE_DIR/release'" ||
  die "The update did not succeed (see the messages above)." \
    "If it says it went back, the tablet still runs the previous version. Otherwise look at: ssh $target sudo journalctl -u kiosk-agent -n 100"
