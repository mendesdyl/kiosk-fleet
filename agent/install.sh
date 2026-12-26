#!/usr/bin/env bash
# Sets up a tablet as a kiosk, from your computer. Safe to run again.
# Usage: agent/install.sh user@<the tablet's Tailscale address>
set -euo pipefail

# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"

[ $# -eq 1 ] || die "Give the tablet as user@address." "Example: agent/install.sh alex@100.64.0.10"
target="$1"
check_target "$target" agent/install.sh

# Keys only, and a new connection every time, so that a shared or password login cannot pass.
# `ssh -n` where nothing is typed, so that it does not swallow what is typed for later.
SSH_OPTS=(
  -o ControlMaster=no -o ControlPath=none -o ConnectTimeout=15
  -o PreferredAuthentications=publickey -o PubkeyAuthentication=yes
  -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no
)

echo "==> Checking that you can log in with an SSH key."
connection="$(ssh -n "${SSH_OPTS[@]}" "$target" 'echo "$SSH_CONNECTION"')" ||
  die "Could not log in to $target with an SSH key. Nothing was changed." \
    "Check that the address is right and Tailscale is on at both ends. To install your key: ssh-copy-id $target (if you have no key yet, run ssh-keygen first)."
server_address="$(printf '%s\n' "$connection" | awk '{ print $3 }')"
[[ "$server_address" =~ ^[0-9A-Fa-f.:]+$ ]] ||
  die "Could not tell which address the SSH session arrived on. Nothing was changed." \
    "Check that nothing in the tablet user's shell startup files prints text."

ssh -n "${SSH_OPTS[@]}" "$target" 'command -v sudo >/dev/null' ||
  die "The tablet has no 'sudo' command. Nothing was changed." \
    "On the tablet: run 'su -', then 'apt install sudo', then 'adduser <your user> sudo', then log out and in."

build_agent
upload_agent "$target" "${SSH_OPTS[@]}"

echo "==> Running the setup on the tablet. It may ask for your password on the tablet (sudo)."
status=0
ssh -t "${SSH_OPTS[@]}" "$target" \
  "trap 'rm -rf $REMOTE_DIR' EXIT; sudo bash '$REMOTE_DIR/release/tablet/setup.sh' --server-address '$server_address'" ||
  status=$?

# Whether or not setup finished, make sure a new SSH login still works.
echo
echo "==> Checking that a new SSH connection still works."
if ssh -n "${SSH_OPTS[@]}" "$target" true; then
  echo "    It does."
else
  cat >&2 <<UNDO

WARNING: a new SSH connection to $target failed.
If it keeps failing (try: ssh $target), undo the SSH changes at the tablet's own keyboard.
Press Ctrl+Alt+F2 there, log in, and run:

    sudo rm -f /etc/ssh/sshd_config.d/00-kiosk-agent.conf
    sudo systemctl reload ssh
    sudo systemctl disable --now kiosk-firewall

UNDO
  exit 1
fi

[ "$status" -eq 0 ] ||
  die "Setup did not finish (see the messages above)." "Fix what it describes, then run agent/install.sh $target again."
