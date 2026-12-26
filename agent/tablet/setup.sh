#!/usr/bin/env bash
# Turns a Debian 13 computer into a kiosk. Safe to run again.
# On the tablet, from an unpacked release:  sudo kiosk-agent/tablet/setup.sh [--start-url <page>]
# From a computer, agent/install.sh runs it over SSH and adds --server-address <address>.
set -euo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C.UTF-8
# Without a terminal nothing may be read: what is on stdin is not ours (`sudo -S` takes its
# password there), and no program started here may consume it either.
[ -t 0 ] || exec </dev/null

HERE="$(cd "$(dirname "$0")" && pwd -P)"
RELEASE="$(dirname "$HERE")"
CONFIG=/etc/kiosk-agent/config.json
LIB=/usr/local/lib/kiosk-agent
STATE=/var/lib/kiosk-agent
NODE=/usr/bin/node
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
    printf '\nSetup did not finish. Fix the problem above, then run setup again: it is safe to repeat.\n' >&2
  fi
}
trap 'on_exit $?' EXIT

# --- 1. Check first, change nothing -------------------------------------------------------

server_address=""
start_url=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 needs a value." "Use: sudo $HERE/setup.sh [--start-url https://...]"
  case "$1" in
    --server-address) server_address="$2" ;;
    --start-url) start_url="$2" ;;
    *) die "Unknown option $1." "Use: sudo $HERE/setup.sh [--start-url https://...]" ;;
  esac
  shift 2
done
# Without an SSH session from install.sh, setup was started on the tablet itself.
local_run=no
[ -n "$server_address" ] || local_run=yes
if [ "$local_run" = yes ]; then
  again="run setup again: sudo $HERE/setup.sh"
else
  again="run agent/install.sh again"
fi

step "Checking this computer. Nothing is changed yet."

[ "$(id -u)" -eq 0 ] || die "setup.sh needs administrator rights." "Run: sudo $HERE/setup.sh"

# shellcheck source=/dev/null
os_id="$(. /etc/os-release && echo "${ID:-}")"
# shellcheck source=/dev/null
os_version="$(. /etc/os-release && echo "${VERSION_ID:-}")"
[ "$os_id" = debian ] && [ "$os_version" = 13 ] ||
  die "This is not Debian 13 (found: ${os_id:-unknown} ${os_version:-})." "Install Debian 13 and $again"

command -v tailscale >/dev/null 2>&1 ||
  die "Tailscale is not installed." "Install it (see https://tailscale.com/download/linux), run 'sudo tailscale up', then $again"
ts_status="$(tailscale status --json 2>/dev/null)" || ts_status=""
grep -q '"BackendState": *"Running"' <<<"$ts_status" ||
  die "Tailscale is not connected." "On the tablet run 'sudo tailscale up', sign in, then $again"

user="${SUDO_USER:-root}"
home="$(getent passwd "$user" | cut -d: -f6)"
ts_addresses="$(tailscale ip)"
ts_ip="$(head -n 1 <<<"$ts_addresses")"
[ "$user" != kiosk ] ||
  die "You are logged in as 'kiosk', the user the kiosk runs as, which must not be able to administer the tablet." \
    "Log in as another user with sudo rights and an SSH key, and $again"
if [ -z "$home" ] || ! grep -Eqsv '^[[:space:]]*(#|$)' "$home/.ssh/authorized_keys"; then
  die "The user '$user' has no SSH key in ~/.ssh/authorized_keys, and passwords are about to be turned off." \
    "On your computer run: ssh-copy-id $user@$ts_ip (if the tablet has no SSH server yet, first run 'sudo apt install openssh-server' on it). Run setup with sudo from that user's account. Then $again"
fi

if [ "$local_run" = no ]; then
  grep -Fxq -- "$server_address" <<<"$ts_addresses" ||
    die "Your SSH session arrived on $server_address, which is not the tablet's Tailscale address. New SSH connections from anywhere else are about to be blocked, which would lock you out." \
      "Run install.sh again with the Tailscale address: agent/install.sh $user@$ts_ip"
fi
# The firewall rule lets SSH in on the interface called tailscale0, so it has to be that one.
link="$(ip -o addr show dev tailscale0 2>/dev/null)" || link=""
grep -Fq -- " ${server_address:-$ts_ip}/" <<<"$link" ||
  die "Tailscale's address is not on a network interface called tailscale0, so the SSH rule would lock you out." \
    "Use Tailscale's normal network mode (not userspace networking, and no custom interface name)."

# The kiosk runs as 'kiosk'. That user may already exist; it must not be an administrator.
kiosk_home=""
if getent passwd kiosk >/dev/null; then
  kiosk_home="$(getent passwd kiosk | cut -d: -f6)"
  [ "$(id -u kiosk)" -ne 0 ] || die "The user 'kiosk' is an administrator (user id 0)." "Remove that user, then $again"
  kiosk_groups="$(id -nG kiosk)"
  for group in $kiosk_groups; do
    case "$group" in
      sudo | admin | wheel | root)
        die "The user 'kiosk' is in the '$group' group, so anyone who gets into the kiosk could take over the tablet." \
          "Run 'sudo deluser kiosk $group', then $again"
        ;;
    esac
  done
  if command -v sudo >/dev/null 2>&1; then
    rights="$(sudo -n -l -U kiosk 2>/dev/null)" || rights=""
    if grep -q 'may run the following' <<<"$rights"; then
      die "The user 'kiosk' has sudo rights." "Remove its rule from /etc/sudoers or /etc/sudoers.d, then $again"
    fi
  fi
  # Nothing of the user's is deleted; say what could still start something.
  if [ -d "$kiosk_home/.config/systemd/user" ]; then
    services="$(find "$kiosk_home/.config/systemd/user" -path '*.wants/*' -printf '%f ' 2>/dev/null)" || services=""
    [ -z "$services" ] ||
      warn "The user 'kiosk' has its own services, which will also start with the kiosk: $services. To turn one off: sudo systemctl --user -M kiosk@ disable --now <name>"
  fi
  if [ -d "$kiosk_home/.config/autostart" ]; then
    entries="$(find "$kiosk_home/.config/autostart" -name '*.desktop' -printf '%f ' 2>/dev/null)" || entries=""
    [ -z "$entries" ] || note "Desktop autostart entries of 'kiosk' are left in place; the kiosk does not run them: $entries"
  fi
fi

# Node: whatever is at the path the service uses is kept, if it is new enough.
have_node=no
if [ -x "$NODE" ]; then
  node_version="$("$NODE" --version)"
  major="${node_version#v}"
  [ "${major%%.*}" -ge 20 ] 2>/dev/null ||
    die "$NODE is version $node_version, and the kiosk needs 20 or later. Setup does not replace software you installed." \
      "Upgrade or remove that Node.js, then $again"
  have_node=yes
  packaged="$(dpkg-query -W -f '${Version}' nodejs 2>/dev/null)" || packaged=""
  if [[ "$packaged" == *nodesource* ]]; then
    warn "Node.js $node_version comes from NodeSource. Debian's security updates do not cover it. It is left as it is; to switch to Debian's own, or to keep it updated, is your choice."
  fi
fi

for file in "$RELEASE/main.js" "$HERE/apply-release.sh" "$HERE/finish.sh" "$HERE/way-back.sh" "$HERE/kiosk-agent.service"; do
  [ -f "$file" ] || die "The copied files are incomplete ($file is missing)." "Download the release again, then $again"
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
  managed_fix="Join the Wi-Fi with NetworkManager (for example with 'sudo nmtui'), remove it from /etc/network/interfaces if it is listed there, then $again"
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
        "Use an open, WPA2-Personal or WPA3-Personal network, or a network cable, then $again"
      ;;
  esac
fi

secret() {
  nmcli --escape no -s -g "802-11-wireless-security.$1" connection show uuid "$wifi_uuid" 2>/dev/null || true
}

# Anything that would have to be asked is settled before the first change.
if [ -e "$CONFIG" ]; then
  [ -z "$start_url" ] || warn "$CONFIG already exists, so --start-url is ignored. Edit startUrl there to change the page."
elif [ -n "$start_url" ]; then
  [[ "$start_url" =~ ^[Hh][Tt][Tt][Pp][Ss]?://[^[:space:]/?#]+[^[:space:]]*$ ]] ||
    die "'$start_url' is not a web address." "Use a full address, such as --start-url https://kiosk-1.example.ts.net/"
elif [ ! -t 0 ]; then
  die "The page to show is not known, and there is no terminal to ask at. Nothing was changed." \
    "Give the address: sudo $HERE/setup.sh --start-url https://kiosk-1.example.ts.net/"
fi
# Spaces at either end, and tabs, do not survive the way the password is stored below.
unstorable() {
  case "$1" in
    " "* | *" " | *$'\t'*) return 0 ;;
    *) return 1 ;;
  esac
}
saved_psk=""
if [ -n "$wifi_uuid" ] && [ "$wifi_security" != open ]; then
  saved_psk="$(secret psk)"
  saved_flags="$(secret psk-flags)"
  # With psk-flags 0 it is already stored system-wide and is not written again.
  if [ "${saved_flags%% *}" != 0 ] && unstorable "$saved_psk"; then
    die "The saved Wi-Fi password starts or ends with a space, or contains a tab, which this setup cannot store system-wide. Nothing was changed." \
      "On the tablet run: sudo nmcli --ask connection edit uuid $wifi_uuid ; set 802-11-wireless-security.psk-flags 0, save, set the password, save, then $again"
  fi
fi
if [ -n "$wifi_uuid" ] && [ "$wifi_security" != open ] && [ ! -t 0 ] && [ -z "$saved_psk" ]; then
  url_option=""
  [ -z "$start_url" ] || url_option=" --start-url '$start_url'"
  die "The saved Wi-Fi password cannot be read, and there is no terminal to ask for it. Nothing was changed." \
    "Open a terminal on the tablet and run: sudo $HERE/setup.sh$url_option"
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
apt-get -o DPkg::Lock::Timeout=600 update || die "The package list could not be downloaded." "$apt_help"
packages="chromium chromium-sandbox cage unattended-upgrades nftables openssh-server jq openssl libpam-systemd dbus procps curl ca-certificates"
[ "$have_node" = yes ] || packages="nodejs $packages"
# --no-upgrade: what is already installed stays at its version.
# shellcheck disable=SC2086 # A list of names.
apt-get -o DPkg::Lock::Timeout=600 install -y --no-upgrade $packages </dev/null ||
  die "The software could not be installed." "$apt_help"
[ -x "$NODE" ] || die "Node.js is not at $NODE after installing." "Check 'dpkg -L nodejs', then $again"

# --- 3. The kiosk user ---------------------------------------------------------------------

step "Preparing the unprivileged 'kiosk' user."
if ! getent passwd kiosk >/dev/null; then
  useradd --system --user-group --home-dir "$STATE" --no-create-home --shell /usr/sbin/nologin kiosk
fi
kiosk_group="$(id -gn kiosk)"
[ "$kiosk_group" = kiosk ] ||
  warn "The main group of 'kiosk' is '$kiosk_group'. Everyone in it can read the kiosk's token."
install -d -o kiosk -g "$kiosk_group" -m 0750 "$STATE"

# --- 4. Config -----------------------------------------------------------------------------

step "Writing the kiosk's settings."
listen="$(tailscale ip -4 | head -n 1)"
[ -n "$listen" ] || die "Tailscale has no IPv4 address." "Check 'tailscale ip -4' on the tablet."
install -d -o root -g root -m 0755 /etc/kiosk-agent
if [ -e "$CONFIG" ]; then
  jq -e '.token and .startUrl and .listenHost' "$CONFIG" >/dev/null 2>&1 ||
    die "$CONFIG exists but is not a usable config." "Repair it, or remove it to have a new one made (with a new token), then $again"
  note "Keeping the existing page address and token."
  configured="$(jq -r .listenHost "$CONFIG")"
  [ "$configured" = "$listen" ] ||
    warn "The config listens on $configured, but the tablet's Tailscale address is now $listen. Change listenHost in $CONFIG."
else
  url="$start_url"
  is_web_address() {
    "$NODE" -e 'const v = process.argv[1]; process.exit(/^https?:\/\//i.test(v) && URL.canParse(v) ? 0 : 1)' "$1"
  }
  if [ -n "$url" ]; then
    is_web_address "$url" || die "'$url' is not a web address." "Give a full address with --start-url, then $again"
  fi
  while [ -z "$url" ]; do
    printf '    Page to show on the screen (starting with http:// or https://): '
    IFS= read -r url ||
      die "No page address was entered." "Type the address when asked, or use --start-url."
    if ! is_web_address "$url"; then
      note "That is not a web address. Example: https://kiosk-1.example.ts.net/"
      url=""
    fi
  done
  token="$(openssl rand -hex 32)"
  new="$(mktemp /etc/kiosk-agent/config.XXXXXX)"
  # The token goes through a pipe, never a command line.
  printf '%s' "$token" |
    jq -R --arg host "$listen" --arg url "$url" \
      '{listenHost: $host, port: 8090, token: ., startUrl: $url}' >"$new"
  chown "root:$kiosk_group" "$new"
  chmod 0640 "$new"
  mv "$new" "$CONFIG"
fi
chown "root:$kiosk_group" "$CONFIG"
chmod 0640 "$CONFIG"

# --- 5. Wi-Fi ------------------------------------------------------------------------------

if [ -z "$wifi_uuid" ]; then
  step "Wi-Fi: not needed, the tablet is not online through Wi-Fi."
  note "If it will use Wi-Fi on the wall, unplug the cable, join the Wi-Fi and $again"
else
  step "Making the Wi-Fi connect at boot, before anyone logs in. The connection stays up."
  if [ "$wifi_security" != open ]; then
    psk="$(secret psk)"
    flags="$(secret psk-flags)"
    # 0 means NetworkManager already stores the password itself; then it is left alone.
    if [ -z "$psk" ] || [ "${flags%% *}" != 0 ]; then
      if [ -z "$psk" ]; then
        note "The saved Wi-Fi password cannot be read. Type it again; a wrong one leaves the tablet offline after a reboot."
        while :; do
          printf '    Wi-Fi password: '
          IFS= read -r -s psk || die "No Wi-Fi password was entered." "In a terminal, $again"
          printf '\n    Same password again: '
          IFS= read -r -s repeat || die "No Wi-Fi password was entered." "In a terminal, $again"
          printf '\n'
          if [ "$psk" != "$repeat" ]; then
            note "The two did not match."
          elif [ "$wifi_security" = wpa-psk ] && { [ "${#psk}" -lt 8 ] || [ "${#psk}" -gt 64 ]; }; then
            note "A WPA2 password has 8 to 63 characters."
          elif unstorable "$psk"; then
            note "A password that starts or ends with a space, or contains a tab, cannot be stored here."
          elif [ -n "$psk" ]; then
            break
          fi
        done
      fi
      # In two steps: nmcli drops a password set in the same edit that makes it system-wide.
      # printf is built into the shell, so the password reaches nmcli without appearing in a command line.
      save_help="Join the Wi-Fi again with 'sudo nmtui', then $again"
      nmcli connection modify uuid "$wifi_uuid" 802-11-wireless-security.psk-flags 0 ||
        die "NetworkManager did not save the Wi-Fi password." "$save_help"
      printf 'set 802-11-wireless-security.psk %s\nsave persistent\nquit\n' "$psk" |
        nmcli connection edit uuid "$wifi_uuid" >/dev/null 2>&1 ||
        die "NetworkManager did not save the Wi-Fi password." "$save_help"
      [ "$(secret psk)" = "$psk" ] ||
        die "NetworkManager did not store the Wi-Fi password as typed." "$save_help"
    fi
    unset psk repeat
  fi
  nmcli connection modify uuid "$wifi_uuid" \
    connection.permissions "" \
    connection.autoconnect yes \
    connection.autoconnect-retries 0 \
    802-11-wireless.powersave 2 ||
    die "The Wi-Fi settings could not be changed." "Check 'nmcli connection show' on the tablet."
  note "Done. Wi-Fi power saving turns off at the next reboot."
fi

# --- 6. Never sleep ------------------------------------------------------------------------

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

# --- 7. Watchdog ---------------------------------------------------------------------------

step "Setting up the watchdog, which restarts the tablet if it freezes."
install -d -m 0755 /etc/systemd/system.conf.d
printf '[Manager]\nRuntimeWatchdogSec=60s\n' >/etc/systemd/system.conf.d/10-kiosk-agent.conf
systemctl daemon-reexec
[ -e /dev/watchdog ] ||
  warn "This computer has no watchdog timer (/dev/watchdog is missing), so a frozen tablet will not restart itself."

# --- 8. Automatic updates ------------------------------------------------------------------

step "Scheduling updates: download at 02:00, install security fixes at 03:00."
cat >/etc/apt/apt.conf.d/21kiosk-agent <<'CONF'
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

# --- 9. SSH: keys only, and only through Tailscale ----------------------------------------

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
  die "The SSH server rejected its new settings, so they were removed. SSH is as it was." "Fix the error above in /etc/ssh, then $again"
fi
if ! effective="$(sshd -T -C "user=$user,host=localhost,addr=${server_address:-$ts_ip}")"; then
  restore_sshd
  die "The SSH server could not report its settings, so the new ones were removed. SSH is as it was." "Fix the error above in /etc/ssh, then $again"
fi
if ! grep -qx 'passwordauthentication no' <<<"$effective" || ! grep -qx 'pubkeyauthentication yes' <<<"$effective"; then
  restore_sshd
  die "Another SSH setting overrides 'keys only', so the new settings were removed. SSH is as it was." \
    "Look for PasswordAuthentication or PubkeyAuthentication in /etc/ssh/sshd_config, then $again"
fi
systemctl try-reload-or-restart ssh.service
if ! systemctl is-enabled --quiet ssh.socket 2>/dev/null; then systemctl enable ssh.service; fi
ports="$(awk '$1 == "port" && $2 != 22 { print $2 }' <<<"$effective")"
[ -z "$ports" ] || warn "SSH also listens on port $(tr '\n' ' ' <<<"$ports"); only port 22 is blocked outside Tailscale."

step "Preparing the rule that lets new SSH (port 22) connections in only through Tailscale."
install -o root -g root -m 0644 "$HERE/kiosk-firewall.nft" /etc/kiosk-agent/firewall.nft
nft -c -f /etc/kiosk-agent/firewall.nft ||
  die "The firewall rule was rejected, so it was not applied." "Report the error above."
install -o root -g root -m 0644 "$HERE/kiosk-firewall.service" /etc/systemd/system/kiosk-firewall.service

# --- 10. Tailscale key expiry --------------------------------------------------------------

step "Checking the Tailscale key."
if ! expiry="$(tailscale status --json | jq -r '.Self.KeyExpiry // empty')"; then
  warn "Could not check when the Tailscale key expires. In the Tailscale admin console, make sure key expiry is disabled for this tablet."
elif [ -n "$expiry" ]; then
  warn "This tablet's Tailscale key expires on $expiry. After that it drops off the network and cannot be reached. In the Tailscale admin console, open Machines, find the tablet and choose 'Disable key expiry'."
else
  note "The key does not expire."
fi

# --- 11. Services and the agent ------------------------------------------------------------

step "Installing the kiosk services."
install -d -o root -g root -m 0755 "$LIB" /opt/kiosk-agent /opt/kiosk-agent/releases
install -o root -g root -m 0755 "$HERE/apply-release.sh" "$HERE/nightly.sh" "$HERE/wifi.sh" \
  "$HERE/mice.sh" "$LIB/"
install -o root -g root -m 0644 "$HERE/kiosk-agent.pam" /etc/pam.d/kiosk-agent
install -o root -g root -m 0644 "$HERE/kiosk-agent.service" "$HERE/kiosk-nightly.service" \
  "$HERE/kiosk-nightly.timer" "$HERE/kiosk-wifi.service" "$HERE/kiosk-wifi.timer" /etc/systemd/system/
systemctl daemon-reload
install -o root -g root -m 0755 "$HERE/finish.sh" "$HERE/way-back.sh" "$LIB/"
install -o root -g root -m 0755 "$HERE/kiosk-agent-update.sh" /usr/local/sbin/kiosk-agent-update
# A copy of its own: the folder setup was started from may go away with the caller's session.
rm -rf "$LIB/staging"
cp -R "$RELEASE" "$LIB/staging"

# How things are now, for the way back. Once the kiosk has worked, the record is kept as it is.
if ! systemctl is-enabled --quiet kiosk-agent.service 2>/dev/null; then
  default_target="$(systemctl get-default)"
  manager="$(readlink /etc/systemd/system/display-manager.service)" || manager=""
  rm -f /etc/kiosk-agent/desktop-before
  if [ -n "$manager" ] || [ "$default_target" != multi-user.target ]; then
    printf 'default=%s\nmanager=%s\n' "$default_target" "$manager" >/etc/kiosk-agent/desktop-before
  fi
fi

step "Switching to the kiosk."
note "The tablet's screen now changes to the kiosk, and a session on the tablet's desktop ends with it."
note "An SSH session that is already open stays; new ones must come through Tailscale."
note "Setup carries on by itself even if this session ends. Read the result with:"
note "    cat /var/log/kiosk-agent-setup-result"
note "The desktop stays the one that starts at boot until the kiosk has proven to work."
"$LIB/way-back.sh" || warn "The way back to the desktop could not be shown."
# A unit of its own, with nothing tied to this session.
status=0
systemd-run --wait --collect --quiet --unit=kiosk-setup-finish \
  "$LIB/finish.sh" "$user" "$local_run" "$desktop" || status=$?
echo
cat /var/log/kiosk-agent-setup-result 2>/dev/null || true
[ "$status" -eq 0 ] ||
  die "Setup did not finish (see above)." "Look at: sudo journalctl -u kiosk-setup-finish . Then $again"
# Not into logs or transcripts: only a person at a terminal sees the token.
if [ -t 1 ]; then
  printf '\n    Token:    %s\n' "$(jq -r .token "$CONFIG")"
fi
