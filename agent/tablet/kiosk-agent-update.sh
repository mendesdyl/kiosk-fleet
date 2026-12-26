#!/usr/bin/env bash
# Installed as /usr/local/sbin/kiosk-agent-update. Updates the kiosk program to the latest
# GitHub release, and goes back to the previous version if the new one is not healthy.
# Run by hand only: sudo kiosk-agent-update
set -euo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
# Never read what was typed, or piped to sudo, for something else.
[ -t 0 ] || exec </dev/null

BASE="${KIOSK_RELEASE_URL:-https://github.com/mendesdyl/kiosk-fleet/releases/latest/download}"
APPLY=/usr/local/lib/kiosk-agent/apply-release.sh
ARCHIVE=kiosk-agent.tar.gz

# die <what happened> <what to do>
die() {
  printf '\nSTOPPED: %s\nWhat to do: %s\n' "$1" "$2" >&2
  exit 1
}

[ "$(id -u)" -eq 0 ] || die "This needs administrator rights." "Run: sudo kiosk-agent-update"
# Enabled only once setup has seen the kiosk work; before that, updating would take the screen.
{ [ -x "$APPLY" ] && systemctl is-enabled --quiet kiosk-agent.service; } ||
  die "This computer has not been set up as a kiosk." "Run tablet/setup.sh from the release first."

work="$(mktemp -d /tmp/kiosk-update.XXXXXXXX)"
trap 'rm -rf "$work"' EXIT

echo "Downloading the latest release."
for file in "$ARCHIVE" "$ARCHIVE.sha256"; do
  curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
    --retry 3 --connect-timeout 20 --max-time 300 --max-filesize 20000000 \
    --output "$work/$file" "$BASE/$file" ||
    die "Could not download $BASE/$file. Nothing changed." "Check the tablet's internet connection and try again."
done

expected="$(awk 'NR == 1 { print $1 }' "$work/$ARCHIVE.sha256")"
actual="$(sha256sum "$work/$ARCHIVE" | awk '{ print $1 }')"
if ! [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || [ "$actual" != "$expected" ]; then
  die "The download does not match its checksum, so it is damaged or incomplete. Nothing changed." "Try again later."
fi

tar -xzf "$work/$ARCHIVE" --no-same-owner -C "$work"
[ -f "$work/kiosk-agent/main.js" ] ||
  die "The download is not a kiosk release. Nothing changed." "Report this at the project's GitHub page."

version() {
  /usr/bin/node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$1" 2>/dev/null
}
new="$(version "$work/kiosk-agent/package.json")" ||
  die "The release has no version. Nothing changed." "Report this at the project's GitHub page."
old="$(version /opt/kiosk-agent/current/package.json)" || old="unknown"
if [ "$new" = "$old" ]; then
  echo "Already running version $new. Nothing changed."
  exit 0
fi

echo "Updating from version $old to $new."
# Run by systemd, so that a switch or rollback finishes even if your session ends.
systemd-run --wait --pipe --collect --quiet --unit=kiosk-apply-release "$APPLY" "$work/kiosk-agent" ||
  die "The update did not succeed (see the messages above)." \
    "If it says it went back, the previous version is still running. Otherwise: sudo journalctl -u kiosk-agent -n 100"
