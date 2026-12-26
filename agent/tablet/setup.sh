#!/usr/bin/env bash
# Turns a Debian 13 computer into a kiosk. Run by agent/install.sh over SSH; safe to run again.
# Usage: sudo bash setup.sh --server-address <the address the SSH session arrived on>
set -euo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C.UTF-8

HERE="$(cd "$(dirname "$0")" && pwd -P)"
RELEASE="$(dirname "$HERE")"
CONFIG=/etc/kiosk-agent/config.json
LIB=/usr/local/lib/kiosk-agent
KIOSK_HOME=/var/lib/kiosk-agent
SSHD_DROPIN=/etc/ssh/sshd_config.d/00-kiosk-agent.conf

step() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf '    WARNING: %s\n' "$*" >&2; }
# die <what happened> <what to do>
die() {
  printf '\nSTOPPED: %s\nWhat to do: %s\n' "$1" "$2" >&2
  exit 1
}

CHANGED=no
on_exit() {
  if [ "$1" -ne 0 ] && [ "$CHANGED" = yes ]; then
    printf '\nSetup did not finish. Fix the problem above, then run install.sh again: it is safe to repeat.\n' >&2
  fi
}
trap 'on_exit $?' EXIT

# --- 1. Check first, change nothing -------------------------------------------------------

server_address=""
if [ "${1:-}" = "--server-address" ]; then server_address="${2:-}"; fi

step "Checking this computer. Nothing is changed yet."

[ "$(id -u)" -eq 0 ] || die "setup.sh needs administrator rights." "Run it through agent/install.sh, which uses sudo."

# shellcheck source=/dev/null
os_id="$(. /etc/os-release && echo "${ID:-}")"
# shellcheck source=/dev/null
os_version="$(. /etc/os-release && echo "${VERSION_ID:-}")"
[ "$os_id" = debian ] && [ "$os_version" = 13 ] ||
  die "This is not Debian 13 (found: ${os_id:-unknown} ${os_version:-})." "Install Debian 13 and run install.sh again."

command -v tailscale >/dev/null 2>&1 ||
  die "Tailscale is not installed." "Install it (see https://tailscale.com/download/linux), run 'sudo tailscale up', then run install.sh again."
ts_status="$(tailscale status --json 2>/dev/null)" || ts_status=""
grep -q '"BackendState": *"Running"' <<<"$ts_status" ||
  die "Tailscale is not connected." "On the tablet run 'sudo tailscale up', sign in, then run install.sh again."

user="${SUDO_USER:-root}"
home="$(getent passwd "$user" | cut -d: -f6)"
if [ -z "$home" ] || ! grep -Eqsv '^[[:space:]]*(#|$)' "$home/.ssh/authorized_keys"; then
  die "The user '$user' has no SSH key in ~/.ssh/authorized_keys, and passwords are about to be turned off." \
    "On your computer run: ssh-copy-id $user@<the tablet's Tailscale address>"
fi

[ -n "$server_address" ] ||
  die "This was not started over SSH, or the session's address is unknown." "Run agent/install.sh from your computer."
ts_addresses="$(tailscale ip)"
grep -Fxq -- "$server_address" <<<"$ts_addresses" ||
  die "Your SSH session arrived on $server_address, which is not the tablet's Tailscale address. SSH from anywhere else is about to be blocked, which would lock you out." \
    "Run install.sh again with the Tailscale address: agent/install.sh $user@$(head -n 1 <<<"$ts_addresses")"
# The firewall rule lets SSH in on the interface called tailscale0, so it has to be that one.
link="$(ip -o addr show dev tailscale0 2>/dev/null)" || link=""
grep -Fq -- " $server_address/" <<<"$link" ||
  die "Tailscale's address is not on a network interface called tailscale0, so the SSH rule would lock you out." \
    "Use Tailscale's normal network mode (not userspace networking, and no custom interface name)."

[ "$user" != kiosk ] ||
  die "You are logged in as 'kiosk', the name this setup uses for the locked-down kiosk account." \
    "Create another user with sudo rights and an SSH key, and run install.sh as that user."
if entry="$(getent passwd kiosk)" && [ "$(cut -d: -f6 <<<"$entry")" != "$KIOSK_HOME" ]; then
  die "A user called 'kiosk' already exists and was not created by this setup." \
    "Rename or remove that user, then run install.sh again."
fi

for file in "$RELEASE/main.js" "$HERE/apply-release.sh" "$HERE/kiosk-agent.service"; do
  [ -f "$file" ] || die "The copied files are incomplete ($file is missing)." "Run install.sh again."
done

# The Wi-Fi connection to prepare, if the tablet is online through Wi-Fi.
wifi_uuid=""
wifi_security=""
default_device() {
  ip "$1" route show default 2>/dev/null |
    awk '!found { for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); found = 1 } }'
}
device="$(default_device -4)"
[ -n "$device" ] || device="$(default_device -6)"
is_wifi=no
if [ -n "$device" ]; then
  if [ -e "/sys/class/net/$device/wireless" ] || [ -e "/sys/class/net/$device/phy80211" ]; then
    is_wifi=yes
  elif command -v nmcli >/dev/null 2>&1; then
    types="$(nmcli -t -f DEVICE,TYPE device 2>/dev/null)" || types=""
    if grep -Fxq -- "$device:wifi" <<<"$types"; then is_wifi=yes; fi
  fi
fi
if [ "$is_wifi" = yes ]; then
  not_managed="The Wi-Fi connection on $device is not managed by NetworkManager, so it cannot be prepared to connect at boot."
  managed_fix="Join the Wi-Fi with NetworkManager (for example with 'sudo nmtui'), remove it from /etc/network/interfaces if it is listed there, then run install.sh again."
  command -v nmcli >/dev/null 2>&1 || die "$not_managed" "$managed_fix"
  state="$(nmcli -t -f DEVICE,STATE device)" || die "NetworkManager is not answering." "$managed_fix"
  grep -Fxq -- "$device:connected" <<<"$state" || die "$not_managed" "$managed_fix"
  active="$(nmcli -t -f UUID,DEVICE connection show --active)"
  wifi_uuid="$(awk -F: -v d="$device" '$2 == d { print $1 }' <<<"$active")"
  [ -n "$wifi_uuid" ] || die "$not_managed" "$managed_fix"
  key_mgmt="$(nmcli -g 802-11-wireless-security.key-mgmt connection show uuid "$wifi_uuid")"
  case "$key_mgmt" in
    "" | owe) wifi_security=open ;;
    wpa-psk | sae) wifi_security=$key_mgmt ;;
    *)
      die "This Wi-Fi network uses '$key_mgmt' security (WPA-Enterprise or WEP), which this setup cannot prepare for an unattended start." \
        "Use an open, WPA2-Personal or WPA3-Personal network, or a network cable, then run install.sh again."
      ;;
  esac
fi

# By their own names: disabling a login screen removes the display-manager alias.
desktop=""
for unit in display-manager gdm3 sddm lightdm; do
  if systemctl is-active --quiet "$unit.service"; then
    id="$(systemctl show -p Id --value "$unit.service")"
    case " $desktop " in *" $id "*) ;; *) desktop="$desktop $id" ;; esac
  fi
done
if [ -n "$desktop" ]; then
  warn "A desktop is running. The tablet's screen will switch to the kiosk near the end; save any open work on it now."
fi
note "All checks passed."
CHANGED=yes

# --- 2. Packages ---------------------------------------------------------------------------

step "Installing the software (this can take several minutes)."
apt_help="Check the message above. 'sudo dpkg --configure -a' repairs an interrupted install; also check /etc/apt/sources.list for a 'cdrom:' line."
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=600 update </dev/null || die "The package list could not be downloaded." "$apt_help"
apt-get -o DPkg::Lock::Timeout=600 install -y \
  nodejs chromium chromium-sandbox cage unattended-upgrades nftables openssh-server jq \
  openssl libpam-systemd dbus procps </dev/null ||
  die "The software could not be installed." "$apt_help"

# --- 3. The kiosk user ---------------------------------------------------------------------

step "Creating the locked-down 'kiosk' user."
getent passwd kiosk >/dev/null ||
  useradd --system --user-group --home-dir "$KIOSK_HOME" --no-create-home --shell /usr/sbin/nologin kiosk
install -d -o kiosk -g kiosk -m 0750 "$KIOSK_HOME"

# --- 4. Config -----------------------------------------------------------------------------

step "Writing the kiosk's settings."
listen="$(tailscale ip -4 | head -n 1)"
[ -n "$listen" ] || die "Tailscale has no IPv4 address." "Check 'tailscale ip -4' on the tablet."
install -d -o root -g root -m 0755 /etc/kiosk-agent
if [ -e "$CONFIG" ]; then
  jq -e '.token and .startUrl and .listenHost' "$CONFIG" >/dev/null 2>&1 ||
    die "$CONFIG exists but is not a usable config." "Repair it, or remove it to have a new one made (with a new token), then run install.sh again."
  note "Keeping the existing page address and token."
  configured="$(jq -r .listenHost "$CONFIG")"
  [ "$configured" = "$listen" ] ||
    warn "The config listens on $configured, but the tablet's Tailscale address is now $listen. Change listenHost in $CONFIG."
else
  url=""
  while :; do
    printf '    Page to show on the screen (starting with http:// or https://): '
    IFS= read -r url ||
      die "No page address was entered." "Run install.sh again from a terminal and type the address."
    if node -e 'const v = process.argv[1]; process.exit(/^https?:\/\//i.test(v) && URL.canParse(v) ? 0 : 1)' "$url"; then
      break
    fi
    note "That is not a web address. Example: https://kiosk-1.example.ts.net/"
  done
  token="$(openssl rand -hex 32)"
  new="$(mktemp /etc/kiosk-agent/config.XXXXXX)"
  # The token goes through a pipe, never a command line.
  printf '%s' "$token" |
    jq -R --arg host "$listen" --arg url "$url" \
      '{listenHost: $host, port: 8090, token: ., startUrl: $url}' >"$new"
  chown root:kiosk "$new"
  chmod 0640 "$new"
  mv "$new" "$CONFIG"
fi
chown root:kiosk "$CONFIG"
chmod 0640 "$CONFIG"

# --- 5. Wi-Fi ------------------------------------------------------------------------------

if [ -z "$wifi_uuid" ]; then
  step "Wi-Fi: not needed, the tablet is not online through Wi-Fi."
  note "If it will use Wi-Fi on the wall, unplug the cable, join the Wi-Fi and run install.sh again."
else
  step "Making the Wi-Fi connect at boot, before anyone logs in. The connection stays up."
  secret() {
    nmcli --escape no -s -g "802-11-wireless-security.$1" connection show uuid "$wifi_uuid" 2>/dev/null || true
  }
  if [ "$wifi_security" != open ]; then
    psk="$(secret psk)"
    flags="$(secret psk-flags)"
    # 0 means NetworkManager already stores the password itself; then it is left alone.
    if [ -z "$psk" ] || [ "${flags%% *}" != 0 ]; then
      if [ -z "$psk" ]; then
        note "The saved Wi-Fi password cannot be read. Type it again; a wrong one leaves the tablet offline after a reboot."
        while :; do
          printf '    Wi-Fi password: '
          IFS= read -r -s psk || die "No Wi-Fi password was entered." "Run install.sh again from a terminal."
          printf '\n    Same password again: '
          IFS= read -r -s again || die "No Wi-Fi password was entered." "Run install.sh again from a terminal."
          printf '\n'
          if [ "$psk" != "$again" ]; then
            note "The two did not match."
          elif [ "$wifi_security" = wpa-psk ] && { [ "${#psk}" -lt 8 ] || [ "${#psk}" -gt 64 ]; }; then
            note "A WPA2 password has 8 to 63 characters."
          elif [ -n "$psk" ]; then
            break
          fi
        done
      fi
      case "$psk" in
        " "* | *" " | *$'\t'*)
          die "The Wi-Fi password starts or ends with a space, or contains a tab, which this setup cannot store safely." \
            "On the tablet run: sudo nmcli --ask connection edit uuid $wifi_uuid ; set 802-11-wireless-security.psk-flags 0, save, set the password, save, then run install.sh again."
          ;;
      esac
      # In two steps: nmcli drops a password set in the same edit that makes it system-wide.
      # printf is built into the shell, so the password reaches nmcli without appearing in a command line.
      save_help="Join the Wi-Fi again with 'sudo nmtui', then run install.sh again."
      nmcli connection modify uuid "$wifi_uuid" 802-11-wireless-security.psk-flags 0 ||
        die "NetworkManager did not save the Wi-Fi password." "$save_help"
      printf 'set 802-11-wireless-security.psk %s\nsave persistent\nquit\n' "$psk" |
        nmcli connection edit uuid "$wifi_uuid" >/dev/null 2>&1 ||
        die "NetworkManager did not save the Wi-Fi password." "$save_help"
      [ "$(secret psk)" = "$psk" ] ||
        die "NetworkManager did not store the Wi-Fi password as typed." "$save_help"
    fi
    unset psk again
  fi
  nmcli connection modify uuid "$wifi_uuid" \
    connection.permissions "" \
    connection.autoconnect yes \
    connection.autoconnect-retries 0 \
    802-11-wireless.powersave 2 ||
    die "The Wi-Fi settings could not be changed." "Check 'nmcli connection show' on the tablet."
  note "Done. Wi-Fi power saving turns off at the next reboot."
fi

# --- 6. No desktop -------------------------------------------------------------------------

step "Turning off the desktop login screen; the tablet will start straight into the kiosk."
for manager in gdm3 sddm lightdm; do
  if systemctl is-enabled --quiet "$manager.service" 2>/dev/null; then
    systemctl disable "$manager.service"
  fi
done
if systemctl is-enabled --quiet display-manager.service 2>/dev/null; then
  systemctl disable display-manager.service
fi
systemctl set-default multi-user.target

# --- 7. Never sleep ------------------------------------------------------------------------

step "Turning off sleep, and ignoring the lid and a short press of the power button."
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target suspend-then-hibernate.target
install -d -m 0755 /etc/systemd/logind.conf.d
cat >/etc/systemd/logind.conf.d/10-kiosk-agent.conf <<'CONF'
[Login]
HandlePowerKey=ignore
HandleSuspendKey=ignore
HandleHibernateKey=ignore
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
CONF
systemctl reload systemd-logind.service || warn "The power button setting applies after the next reboot."

# --- 8. Watchdog ---------------------------------------------------------------------------

step "Setting up the watchdog, which restarts the tablet if it freezes."
install -d -m 0755 /etc/systemd/system.conf.d
printf '[Manager]\nRuntimeWatchdogSec=60s\n' >/etc/systemd/system.conf.d/10-kiosk-agent.conf
systemctl daemon-reexec
[ -e /dev/watchdog ] ||
  warn "This computer has no watchdog timer (/dev/watchdog is missing), so a frozen tablet will not restart itself."

# --- 9. Automatic updates ------------------------------------------------------------------

step "Scheduling updates: download at 02:00, install security fixes at 03:00."
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
timer() {
  install -d -m 0755 "/etc/systemd/system/$1.timer.d"
  printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* %s\nRandomizedDelaySec=0\n' "$2" \
    >"/etc/systemd/system/$1.timer.d/10-kiosk-agent.conf"
}
timer apt-daily 02:00
timer apt-daily-upgrade 03:00
systemctl daemon-reload
systemctl enable apt-daily.timer apt-daily-upgrade.timer
systemctl restart apt-daily.timer apt-daily-upgrade.timer
tailscale set --auto-update ||
  warn "Tailscale's automatic updates could not be turned on. Turn them on in the Tailscale admin console."

# --- 10. SSH: keys only, and only through Tailscale ----------------------------------------

step "Turning off SSH passwords."
install -d -m 0755 /etc/ssh/sshd_config.d
backup=""
if [ -e "$SSHD_DROPIN" ]; then
  backup="$(cat "$SSHD_DROPIN")"
fi
cat >"$SSHD_DROPIN" <<'CONF'
# Written by the kiosk agent's setup: SSH accepts keys only.
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
CONF
restore_sshd() {
  if [ -n "$backup" ]; then printf '%s\n' "$backup" >"$SSHD_DROPIN"; else rm -f "$SSHD_DROPIN"; fi
}
mkdir -p /run/sshd
if ! sshd -t; then
  restore_sshd
  die "The SSH server rejected its new settings, so they were removed. SSH is as it was." "Fix the error above in /etc/ssh, then run install.sh again."
fi
effective="$(sshd -T -C "user=$user,host=localhost,addr=$server_address")"
if ! grep -qx 'passwordauthentication no' <<<"$effective" || ! grep -qx 'pubkeyauthentication yes' <<<"$effective"; then
  restore_sshd
  die "Another SSH setting overrides 'keys only', so the new settings were removed. SSH is as it was." \
    "Look for PasswordAuthentication or PubkeyAuthentication in /etc/ssh/sshd_config, then run install.sh again."
fi
systemctl try-reload-or-restart ssh.service
if ! systemctl is-enabled --quiet ssh.socket 2>/dev/null; then systemctl enable ssh.service; fi
ports="$(awk '$1 == "port" && $2 != 22 { print $2 }' <<<"$effective")"
[ -z "$ports" ] || warn "SSH also listens on port $(tr '\n' ' ' <<<"$ports"); only port 22 is blocked outside Tailscale."

step "Blocking SSH (port 22) except through Tailscale."
install -o root -g root -m 0644 "$HERE/kiosk-firewall.nft" /etc/kiosk-agent/firewall.nft
nft -c -f /etc/kiosk-agent/firewall.nft ||
  die "The firewall rule was rejected, so it was not applied." "Report the error above."
install -o root -g root -m 0644 "$HERE/kiosk-firewall.service" /etc/systemd/system/kiosk-firewall.service
systemctl daemon-reload
systemctl enable kiosk-firewall.service
systemctl restart kiosk-firewall.service

# --- 11. Tailscale key expiry --------------------------------------------------------------

step "Checking the Tailscale key."
expiry="$(tailscale status --json | jq -r '.Self.KeyExpiry // empty')"
if [ -n "$expiry" ]; then
  warn "This tablet's Tailscale key expires on $expiry. After that it drops off the network and cannot be reached. In the Tailscale admin console, open Machines, find the tablet and choose 'Disable key expiry'."
else
  note "The key does not expire."
fi

# --- 12. Services and the agent ------------------------------------------------------------

step "Installing the kiosk services."
install -d -o root -g root -m 0755 "$LIB" /opt/kiosk-agent /opt/kiosk-agent/releases
install -o root -g root -m 0755 "$HERE/apply-release.sh" "$HERE/nightly.sh" "$LIB/"
install -o root -g root -m 0644 "$HERE/kiosk-agent.pam" /etc/pam.d/kiosk-agent
install -o root -g root -m 0644 "$HERE/kiosk-agent.service" "$HERE/kiosk-nightly.service" \
  "$HERE/kiosk-nightly.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable kiosk-agent.service kiosk-nightly.timer
systemctl restart kiosk-nightly.timer
# The kiosk takes over the first screen. Text logins stay on Ctrl+Alt+F2 to F6.
systemctl mask getty@tty1.service
systemctl stop getty@tty1.service
if [ -n "$desktop" ]; then
  note "Closing the desktop. The tablet's screen switches to the kiosk now."
  for unit in $desktop; do
    systemctl stop "$unit" || warn "The desktop could not be closed; reboot the tablet after this."
  done
fi
chvt 1 2>/dev/null || true

step "Starting the kiosk."
# Run by systemd, so that a switch or rollback finishes even if your connection drops.
systemd-run --wait --pipe --collect --quiet --unit=kiosk-apply-release \
  "$LIB/apply-release.sh" "$RELEASE" ||
  die "The kiosk did not start properly (see above)." \
    "Look at: sudo journalctl -u kiosk-agent -n 50 . The token is in $CONFIG. Then run install.sh again."

port="$(jq -r '.port // 8090' "$CONFIG")"
cat <<DONE

Setup is complete. In the dashboard, add a device with:

    Type:     Kiosk Agent
    Address:  $(jq -r .listenHost "$CONFIG")
    Port:     $port
    Token:    $(jq -r .token "$CONFIG")
    Leave "Use HTTPS" unchecked.

Now reboot the tablet once while you are standing next to it, and check that the page
comes back by itself:  sudo reboot
For a text login on the tablet itself, press Ctrl+Alt+F2 (Ctrl+Alt+F1 returns to the kiosk).
DONE
