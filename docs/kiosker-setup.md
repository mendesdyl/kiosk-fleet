# Preparing an iPad running Kiosker

Do this once per device. Menu names can differ slightly between Kiosker and iPadOS versions; check Kiosker's own documentation if something is not where described, and check which Kiosker edition includes the remote API.

## 1. Enable Kiosker's API

In Kiosker's settings, open the **API** section:

1. **Enable the API server.** The default port is **8081**. Leave it unless it clashes with something.
2. **Generate a token.** Each device has its own token. Copy it into the dashboard when you add the device (it is encrypted at rest and never shown again; leave the field blank when editing to keep it).
3. **Set the API IP filter** to allow **only the dashboard host's IP** (for example its Tailscale address, `100.64.0.10`). Everything else then gets `403 Forbidden`, even with the right token.
   - If the dashboard shows **"Blocked by device IP filter (403)"**, the IP the iPad sees for the dashboard is not in the list. With Tailscale this is the dashboard host's `100.x.y.z` address, not its LAN address.
4. **Optional: TLS.** Kiosker can serve the API over HTTPS with a certificate you import. Self-signed certificates are common: in the dashboard turn on **Use HTTPS** and leave **Verify TLS certificate** off. Over Tailscale, traffic is already encrypted end to end, so plain HTTP inside the tailnet is a reasonable choice.

Use **Test connection** in the add-device form. It distinguishes:

| Result | Meaning |
|---|---|
| OK | Ping and status work |
| 401 Unauthorized | Wrong token |
| 403 Forbidden | IP filter does not include the dashboard |
| Timed out / Not reachable | Wrong host/port, network down, **or Kiosker is not in the foreground** |

## 2. Keep Kiosker in the foreground

Kiosker's API only answers while the app is in the foreground. If it is backgrounded, the dashboard shows the device as offline ("unreachable or app not in foreground"). Lock the iPad into Kiosker with **Guided Access**:

1. **Settings → Accessibility → Guided Access**: turn it on and set a passcode.
2. Open Kiosker, **triple-click** the Home button (or the top/side button on iPads without one) and tap **Start**.
3. To leave, triple-click again and enter the passcode.

## 3. Never let the screen lock

**Settings → Display & Brightness → Auto-Lock → Never.** If the iPad locks, Kiosker is no longer in the foreground and the API stops answering.

## 4. Keep it plugged in

Leave the iPad on its charger. The dashboard shows battery level and charging state, and can alert you (`FEATURE_ALERTS`) if a device runs low while unplugged, which usually means a loose cable or a dead charger. If your iPadOS version offers battery-protecting charge limits, consider enabling them for an always-plugged device.

## 5. Tailscale on the iPad

If the dashboard reaches the iPad over Tailscale, the Tailscale app must stay connected. Turn on its VPN and use its "on demand" / "always on" option if your version has one. Tag the device and restrict what it can reach: see [network-isolation.md](network-isolation.md).

## Why "off" is a blackout

iOS does not let an app turn the display off or put the device to sleep. The only software "off" is Auto-Lock, and that would background Kiosker and cut off the API. So this dashboard never pretends: for Kiosker devices, **sleep means blackout**, a full-screen overlay (black by default, optional text and colours) drawn by Kiosker. The backlight stays on, so use a dim brightness at night if that matters to you.

Scheduled blackouts are sent with an expiry a few minutes past the end of the window, and renewed during the window. If the dashboard goes down mid-night, each iPad still clears its blackout on time by itself.

Providers for Android apps that can truly switch the screen off (planned) will use real screen power instead; the dashboard picks the method from each app's capabilities.
