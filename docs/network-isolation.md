# Isolating kiosk devices with Tailscale

Old iPads and cheap Android tablets often stop getting security updates. If they sit on your tailnet with default settings, a compromised kiosk could reach every other device you own. This guide uses Tailscale **tags** and **access rules** so kiosks can only do what they need:

- the **dashboard** can reach each kiosk's API port;
- each **kiosk** can reach only what it displays (for example your slideshow server);
- kiosks **cannot start connections** to anything else.

All names below are placeholders: replace `tag:kiosk`, `tag:dashboard`, `tag:media`, ports and addresses with your own.

## Concepts in two minutes

- **Tag.** A label for a device, such as `tag:kiosk`. Rules can then target "all kiosks" instead of individual machines. A tagged device belongs to the tag, not to a person.
- **tagOwners.** Who is allowed to apply a tag. You must declare a tag here before you can use it.
- **Access rules** (the `grants` section, or `acls` in older policies). Each rule says: *these sources* may connect to *these destinations* on *these ports*. Anything not allowed is denied. Rules are about who may **start** a connection; replies to an allowed connection are always fine.
- **autogroup:member.** All devices owned by people in your tailnet (that is, untagged devices). Tagged devices are **not** members.

## Step by step

> **Before editing: keep a copy of your current policy.** In the admin console open **Access controls**, select all of the policy file, and save it somewhere. If anything goes wrong, paste it back and save. That's your rollback.

### 1. Declare the tags

In **Access controls**, add (or extend) `tagOwners`:

```jsonc
"tagOwners": {
  "tag:kiosk":     ["autogroup:admin"],
  "tag:dashboard": ["autogroup:admin"],
  "tag:media":     ["autogroup:admin"]
}
```

Save.

### 2. Tag each kiosk

In **Machines**, open the **⋯** menu next to the kiosk and choose **Edit ACL tags** (called *Edit tags* in some versions). Add `tag:kiosk` and save. Repeat for every kiosk.

When you tag a device:

- it **stops belonging to the user** who logged it in, so rules written for that user or for `autogroup:member` no longer apply to it;
- **check key expiry.** Tagging from the console [does not change it](https://tailscale.com/kb/1068/tags) until the device signs in again. In **Machines**, choose **Disable key expiry** for each kiosk that does not already show it, so it doesn't silently drop off the tailnet.

If the dashboard host and the server the kiosks display from are separate machines you want to manage the same way, tag them `tag:dashboard` and `tag:media`. If they are your own untagged machines, you can skip those tags and use their addresses or `autogroup:member` instead.

### 3. Replace the default "allow everything" rule

A new tailnet has a rule equivalent to:

```jsonc
"grants": [
  { "src": ["*"], "dst": ["*"], "ip": ["*"] }
]
// older policies: "acls": [{ "action": "accept", "src": ["*"], "dst": ["*:*"] }]
```

> **The key warning.** `src: "*"` means **everyone, including tagged devices.** As long as this rule exists, your kiosks can still start connections to every device on the tailnet, tags or not. You must narrow it.

Narrow the source to people's own devices:

```jsonc
{ "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] }
```

**Check first which devices are already tagged.** In **Machines**, filter by tag. After this change, *every* tagged device (not just kiosks) loses its ability to start connections unless another rule allows it. Tagged servers such as a home server tagged `tag:server` would lose outbound access to your other machines. Give each of them an explicit rule before you save.

### 4. Allow exactly what's needed

A minimal complete example:

```jsonc
{
  "tagOwners": {
    "tag:kiosk":     ["autogroup:admin"],
    "tag:dashboard": ["autogroup:admin"],
    "tag:media":     ["autogroup:admin"]
  },

  "grants": [
    // People's own devices can reach everything (as before).
    { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },

    // The dashboard host may reach the kiosks' API ports only:
    // 8081 for Kiosker, 8090 for the Linux Kiosk Agent.
    { "src": ["tag:dashboard"], "dst": ["tag:kiosk"], "ip": ["tcp:8081", "tcp:8090"] },

    // Kiosks may reach the slideshow they display, on its port only.
    { "src": ["tag:kiosk"], "dst": ["tag:media"], "ip": ["tcp:3000"] }
  ],

  "tests": [
    // Kiosks can load the slideshow...
    { "src": "tag:kiosk", "accept": ["tag:media:3000"] },
    // ...but nothing else, not even the dashboard or SSH on the media host.
    { "src": "tag:kiosk", "deny": ["tag:dashboard:3000", "tag:media:22", "100.64.0.20:445"] },
    // The dashboard reaches the kiosk API.
    { "src": "tag:dashboard", "accept": ["tag:kiosk:8081", "tag:kiosk:8090"] }
  ]
}
```

If the dashboard runs on your own untagged machine, the `autogroup:member` rule already lets it reach the kiosks; you can drop the `tag:dashboard` rule. The `tests` block makes the policy editor refuse to save a policy that breaks these expectations.

A [Linux kiosk](kiosk-agent-setup.md) also needs **port 22 (SSH) from your own computer**, for setup and maintenance. The `autogroup:member` rule above covers it. If you have narrowed that rule, or your computer is tagged, add a rule from it to `tag:kiosk` on `tcp:22`. The dashboard does not need port 22.

### 5. Verify

1. **In the policy editor**, use the **Preview rules** tab: pick `tag:kiosk` and confirm it can only reach the slideshow host and port.
2. **From a kiosk**, check the slideshow still loads. Then (leave Guided Access) open Safari and try another tailnet device, for example `http://100.64.0.20/` or a NAS share. It should fail to connect.
3. **From the dashboard**, the device should be online. If it shows offline, check the dashboard → kiosk rule and port.

## Extra layers (defence in depth)

Tailscale rules are the main barrier. These add to it:

- **Kiosker's API IP filter**: allow only the dashboard's tailnet IP. Even a device on your tailnet with a stolen token gets `403`.
- **Per-device tokens**: each kiosk has its own API token, stored encrypted by the dashboard. A leaked token affects one device.
- **Few ports**: a Kiosker iPad needs only its API port (8081 by default). A Linux kiosk needs 8090 from the dashboard and 22 from your computer. Open nothing else.
- **The dashboard itself** sits behind authentication (see [auth.md](auth.md)) and binds to localhost by default in Docker Compose.

## Rollback

If you lock yourself out or something stops working, paste the copy of your previous policy back into **Access controls** and save. Tags on machines can stay; they do nothing without rules that mention them.
