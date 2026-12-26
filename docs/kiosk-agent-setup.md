# Setting up a Linux kiosk

This turns a first-generation Surface Pro (Intel) into a kiosk that the dashboard controls: Debian 13, a full-screen page and the Kiosk Agent. No Linux experience is needed.

> **Not yet proven on a real Surface.** The setup has been tested in containers only. Wi-Fi at boot, the display, touch, the power button and the watchdog are untested on the tablet. Work through the [checklist](#checklist-on-the-surface) when you finish.

**Already have Debian 13 on the tablet?** Start at [step 5](#5-prepare-debian-for-the-kiosk).

Commands go in a **terminal** (on Debian: press the top-left corner, search for "Terminal"; on a Mac: the Terminal app). Type a line, press Enter. `sudo` means "as administrator" and asks for your password; nothing shows while you type it. Replace these examples with your own:

| Example | Meaning |
|---|---|
| `alex` | your user name on the tablet |
| `100.64.0.10` | the tablet's Tailscale address |
| `https://kiosk-1.example.ts.net/` | the page to show |

You need the tablet, its charger, a USB stick (8 GB or larger) and a keyboard. The Surface Pro has one USB port, so a USB keyboard also needs a hub; a Type or Touch Cover avoids that.

## 1. Back up and check the battery

**Installing Debian erases Windows and everything on the tablet.**

- Copy anything you want to keep to another computer or cloud storage.
- If Windows uses BitLocker (device encryption), save its recovery key first. Changing firmware settings in step 3 can make Windows ask for it.
- Look at the tablet edge-on. **If the case bulges or the screen is lifting, stop.** The battery may be swollen: do not use it, do not press on it, and see [Microsoft's battery page](https://support.microsoft.com/en-us/surface/battery/caring-for-your-surface-battery). Check again from time to time once it is mounted.

## 2. Make the USB stick

On your computer:

1. From [Debian's live images](https://cdimage.debian.org/debian-cd/current-live/amd64/iso-hybrid/), download the file ending in `-amd64-gnome.iso` (`debian-live-13.8.0-amd64-gnome.iso` when this was written) and the file `SHA256SUMS`.
2. Check the download. On a Mac: `shasum -a 256 ~/Downloads/debian-live-*-amd64-gnome.iso`. The long code must match the line for that file in `SHA256SUMS`. If not, download again.
3. Write it to the stick with [balenaEtcher](https://etcher.balena.io/) (choose the file, choose the stick, flash). This erases the stick. Dragging the file onto the stick does not work.

## 3. Try Debian without installing

1. Shut Windows down. Plug in the stick.
2. Hold **volume-down**, press and release **power**, and keep holding volume-down until spinning dots appear ([Microsoft's instructions](https://support.microsoft.com/en-us/surface/drivers-firmware/boot-surface-from-a-usb-device)).
3. In the menu, choose the first entry, the live system (not an "installer" entry). A Debian desktop appears.

**If Windows starts instead, or the stick is refused:** shut down, hold **volume-up** while you press and release power, and keep holding until the firmware screen appears. Choose **Secure Boot Control**, **Disable**, **Exit Setup**, **Yes**. Then repeat from step 2. Also try the stick directly in the tablet's port, without a hub.

Check:

- [ ] Wi-Fi: top-right menu, join your network, open a web page. Open the page your kiosk will show, if it does not need Tailscale.
- [ ] Touch and display work, and the picture fills the screen.
- [ ] Battery: **Settings → Power** shows a level, and it changes to charging when plugged in.

The [linux-surface feature list](https://github.com/linux-surface/linux-surface/wiki/Supported-Devices-and-Features) reports touch, Wi-Fi, battery status and buttons as working on this model. Your own test is what counts.

> **You can stop here and keep Windows.** Nothing on the tablet has been erased. Shut down, remove the stick, and switch Secure Boot Control back on if you disabled it.

## 4. Install Debian

On the live desktop, open **Install Debian** and answer the questions: language, time zone, keyboard. Join your Wi-Fi first if you have not.

> ## WARNING: the next screen erases the tablet
>
> **Choosing "Erase disk" and confirming the install destroys Windows and every file on the tablet. It cannot be undone.** Go on only if step 1 is done and the step 3 checks passed.

- **Partitions:** choose **Erase disk** and check that the disk shown is the tablet's own, not the USB stick. Leave **Encrypt system** unticked: an encrypted tablet waits for a password at every start.
- **Users:** name the computer `kiosk-1`. Choose your own user name, such as `alex`. **Do not name the user `kiosk`**; setup uses that name for a separate, powerless user. This installer asks for no root password, and your user gets `sudo`. If another Debian installer asks for a root password, leave it blank.
- **Summary:** select **Install** and confirm.

When it finishes, restart and remove the stick. You should see Debian's login screen. If the tablet starts from the stick again, remove it and restart.

## 5. Prepare Debian for the kiosk

Do this on the tablet. At the end you need four things: **Tailscale connected, SSH server on, key login working, and the page address ready.**

### Check the system and your user

Join your Wi-Fi in the top-right menu (open, WPA2 Personal or WPA3 Personal; **WPA-Enterprise and WEP do not work**). Turn off **Settings → Power → Automatic Suspend**, so the tablet does not sleep while you work. Then:

```bash
grep VERSION_ID /etc/os-release
whoami
sudo whoami
```

You should see `VERSION_ID="13"`, your user name, and `root`.

**If your user is `kiosk`, or `kiosk` is your only administrator,** make another one. Setup keeps an existing `kiosk` user and its files, but that user must not have `sudo`.

```bash
sudo adduser alex
sudo adduser alex sudo
```

Log out, log in as `alex`, check `sudo whoami` again, then run `sudo deluser kiosk sudo`. Skip that last command if it says `kiosk` is not in the group.

**If `sudo` is not found** (a root password was set during install): run `su -`, then `apt install sudo`, then `adduser alex sudo`, then log out and in.

### SSH server and Tailscale

SSH lets your computer run commands on the tablet. Tailscale is the private network they meet on.

```bash
sudo apt update
sudo apt install -y openssh-server curl
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
tailscale ip -4
```

The install line is from [Tailscale's Linux page](https://tailscale.com/download/linux). `tailscale up` prints a link: open it and sign in. The last command prints the tablet's address, such as `100.64.0.10`. **Write it down.**

In the [Tailscale admin console](https://login.tailscale.com/admin/machines):

1. **Tag** the tablet `tag:kiosk` and set the access rules, following [network-isolation.md](network-isolation.md). Your computer needs port 22 on the tablet, the dashboard needs port 8090, and the tablet must be allowed to reach the page it shows.
2. In the tablet's menu in **Machines**, choose **Disable key expiry** (skip if it already says expiry is disabled). Tagging from the console [does not turn expiry off](https://tailscale.com/kb/1068/tags), and an expired key cuts off remote access.

### Key login from your computer

Your computer must be on the same Tailscale network. On a Mac:

```bash
ls ~/.ssh/id_ed25519.pub || ssh-keygen -t ed25519
ssh-copy-id alex@100.64.0.10
ssh -o PreferredAuthentications=publickey alex@100.64.0.10 true
```

`ssh-keygen` makes a key if you have none (press Enter for the default file; a passphrase is recommended). Answer `yes` to the first-connection question and type the tablet password for `ssh-copy-id`. The last command must finish without asking for the **tablet's** password (your key's passphrase is fine). If it fails, check that Tailscale is on at both ends and the access rules allow port 22.

### The page

Have the full address, starting with `http://` or `https://`, and check that it opens in the tablet's browser. The kiosk is for viewing and tapping: there is no on-screen keyboard. A mouse or touchpad is ignored while the kiosk runs.

## 6. Install the kiosk

> **Before you install: move your saved connections to the Tailscale address.** After setup, **new SSH connections work only through the Tailscale address**, and only with a key. Anything that connects to the tablet's home-network address (`192.168...`) stops working, including a saved SSH connection in Claude. Change those first and test them.

Log in from your computer, so that the session and the output stay when the tablet's screen changes:

```bash
ssh alex@100.64.0.10
```

Then, on the tablet:

```bash
mkdir -p ~/kiosk-install && cd ~/kiosk-install
wget https://github.com/mendesdyl/kiosk-fleet/releases/latest/download/kiosk-agent.tar.gz
wget https://github.com/mendesdyl/kiosk-fleet/releases/latest/download/kiosk-agent.tar.gz.sha256
sha256sum -c kiosk-agent.tar.gz.sha256 && tar -xzf kiosk-agent.tar.gz
sudo kiosk-agent/tablet/setup.sh --start-url https://kiosk-1.example.ts.net/
```

If the page address contains a password or key, leave out `--start-url` and type the address when setup asks: `sudo` records its command lines in the tablet's log.

`sha256sum` should print `kiosk-agent.tar.gz: OK`. If `wget` reports "404", there is no release with the agent yet (the first is 0.2.0). If `wget` saved a `.1` copy, delete the folder and start again.

**What you see:**

1. `Checking this computer. Nothing is changed yet.` then `All checks passed.` If it prints `STOPPED:` instead, do what `What to do:` says and run it again.
2. Software installs for several minutes.
3. It may ask for the Wi-Fi password twice. Type it carefully: a wrong one leaves the tablet offline after a restart.
4. `Switching to the kiosk.` It prints how to get the desktop back, and the tablet's screen changes to your page.
5. The result, ending in `RESULT: setup is complete.`, and the **token** (the password the dashboard uses). Keep it private.

Setup is safe to run again. It finishes even if your session drops; read the result with:

```bash
cat /var/log/kiosk-agent-setup-result
```

- `RESULT: setup is complete.` means done.
- `RESULT: setup did NOT finish.` Fix the `PROBLEM:` above it and run setup again. On a first install the desktop returns by itself.
- No `RESULT` line: it is still running, or power was lost. Wait a minute; then restart the tablet and run setup again.
- No such file, or an old date in it: setup stopped before the switch. Read its `STOPPED:` message.

`WARNING:` lines do not stop setup. One about **NodeSource** means your Node.js comes from outside Debian, so Debian's security updates do not cover it; keeping it updated is up to you. One about the **Tailscale key** means step 5's expiry setting is still missing.

Now open a second terminal on your computer and run `ssh alex@100.64.0.10` to confirm you can still get in. Then, **standing next to the tablet**, restart it once:

```bash
sudo reboot
```

The page should come back without anyone touching the screen.

### If you run setup on the tablet itself

In a terminal window on the tablet's desktop, the same commands work, but the window closes when the screen switches, and so does anything running in it, Claude Code included. Setup carries on. Read the result and the token from your computer over SSH.

### If Claude Code runs it on the tablet

Claude Code has no terminal that can answer questions. So:

- The page address must be given with `--start-url`.
- `sudo` needs your password and Claude Code cannot be prompted for it. Let Claude download and check the files, then **run the `sudo` line yourself**. (The alternative, `sudo -S`, means giving your password to Claude, where it stays in the transcript.)
- If the saved Wi-Fi password cannot be read, setup stops and says so. Run it yourself.
- The token is **not printed**. Read it yourself in your own SSH session:

```bash
sudo jq -r .token /etc/kiosk-agent/config.json
```

### Second path: install from a Mac

With Node.js 22 and this repository on your Mac, after step 5:

```bash
git clone https://github.com/mendesdyl/kiosk-fleet.git && cd kiosk-fleet
corepack enable && pnpm install
agent/install.sh alex@100.64.0.10
```

It builds the agent, copies it over and runs the same setup, asking you for the page address and the tablet password. Use the Tailscale address.

## 7. Add it to the dashboard

The dashboard itself must be version 0.2.0 or later: update it first if **Kiosk Agent** is not in its list of apps.

Choose **Add device** and fill in:

| Field | Value |
|---|---|
| Name | anything, such as `Kitchen Surface` |
| App | **Kiosk Agent (Linux)** |
| Host | `100.64.0.10` |
| Port | **8090** (filled in when you choose the app) |
| Use HTTPS | **leave unchecked** (Tailscale already encrypts the connection) |
| Token | from `sudo jq -r .token /etc/kiosk-agent/config.json` |

Press **Test connection**, then **Add device**.

| Result | What to do |
|---|---|
| Unauthorized | Copy the token again, without spaces |
| Cannot reach the agent | Check the tablet is on, the host and port, and the access rule for 8090 |
| Browser is not running | Wait a minute; then see [a blank screen](#the-screen-is-blank-or-wrong) |

> **Anyone who can view the dashboard, including viewers, can see screenshots of the tablet's screen.** Show nothing there that they should not see.

## Everyday tasks

Run these on the tablet, over `ssh alex@100.64.0.10`.

### Update the kiosk program

```bash
sudo kiosk-agent-update
```

It prints `Already running version ... Nothing changed.` or `Updating from version ... to ...`. A new version that is not healthy is replaced by the previous one. It replaces the program only. If a release also changes the tablet's system files (the release notes may not say), run `sudo /opt/kiosk-agent/current/tablet/setup.sh` afterwards; it is safe to repeat. From a Mac, `agent/update.sh alex@100.64.0.10` installs your local copy instead.

Debian, Chromium and Tailscale update by themselves. At **04:00** (tablet time) the kiosk restarts, and reboots if an update needs it. **If a blackout is running then, the page shows briefly**, until the dashboard turns the blackout back on.

### Change the page

```bash
sudo nano /etc/kiosk-agent/config.json
sudo systemctl restart kiosk-agent
```

Edit only the address after `"startUrl"`, keeping the quotes. Save with Ctrl+O, Enter; leave with Ctrl+X.

### Logs and restarting

```bash
sudo journalctl -u kiosk-agent -n 50     # the last 50 log lines
sudo systemctl restart kiosk-agent       # restart the kiosk
sudo reboot                              # restart the tablet
```

### The screen is blank or wrong

If the picture freezes, the kiosk notices and restarts the browser by itself within about two minutes. The log then says `the picture is frozen`.

1. In the dashboard, check whether a blackout is on. Turn it off.
2. Run `systemctl status kiosk-agent`. It should say `active (running)`. Then restart the kiosk, and read the log.
3. Restart the tablet. If SSH does not answer, hold the power button until it turns off, then press it again. A short press does nothing on purpose.
4. At the tablet with a keyboard, **Ctrl+Alt+F2** gives a text login (Ctrl+Alt+F1 returns).
5. Page shows an error: check the address opens from another device, and that the access rules let the tablet reach it. The kiosk retries every 30 seconds.

### Get the desktop back

If the tablet had a desktop, setup printed the commands, and they are in `/var/log/kiosk-agent-setup-result`. Use those lines. They look like this:

```bash
sudo systemctl disable --now kiosk-agent kiosk-nightly.timer kiosk-wifi.timer
sudo systemctl unmask getty@tty1
sudo ln -sf /usr/lib/systemd/system/gdm3.service /etc/systemd/system/display-manager.service
sudo systemctl set-default graphical.target
sudo reboot
```

This brings back the desktop only. Sleep stays off and SSH stays key-only through Tailscale.

### Locked out of SSH

At the tablet, press Ctrl+Alt+F2, log in, and run:

```bash
sudo rm -f /etc/ssh/sshd_config.d/00-kiosk-agent.conf
sudo systemctl reload ssh
sudo systemctl disable --now kiosk-firewall
```

This allows passwords and other networks again. Run setup again once key login over Tailscale works.

### The tablet is off the network

If its Wi-Fi was refused for a while (blocked in the router's app, or the router restarted), it tries again every minute and comes back by itself. If it is still away after five minutes, check that it is not blocked, then hold the power button until the tablet turns off and press it once to start it.

## Checklist on the Surface

None of this has been checked on real hardware yet.

- [ ] Before erasing: Wi-Fi, touch, display and battery work from the USB stick (skip if Debian was already installed, and check them there).
- [ ] After a reboot, the page appears without anyone touching the tablet.
- [ ] Every action works from the dashboard, including screenshot.
- [ ] A short blackout works. Repeat it, stop the dashboard, and the cover clears by itself at its end time.
- [ ] The page returns after `sudo pkill --uid kiosk chromium`.
- [ ] The page and dashboard recover after Wi-Fi is off for a few minutes.
- [ ] A remote update works, and a deliberately broken version (from a Mac, with `agent/update.sh`) is switched back.
- [ ] Drain the battery, reconnect power, and record whether it starts by itself. If not, someone has to press power; keep it plugged in.
- [ ] After 24 hours it still responds.
