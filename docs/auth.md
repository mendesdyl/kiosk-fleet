# Authentication

`AUTH_MODE` picks one of four modes. Everything else (roles, CSRF, sessions) works the same in all of them.

| Mode | Use it when | Sign-in |
|---|---|---|
| `oidc` (default) | You have an identity provider (Authentik, Keycloak, Authelia, Pocket ID, Google…) | Authorization Code + PKCE, server-side session |
| `proxy` | A reverse proxy or Authentik outpost already authenticates users and passes identity headers | None in the app; headers from trusted proxies only |
| `password` | A single person, no identity provider | One admin password, rate-limited |
| `none` | Local development, or something else entirely guards the port | None. Refuses to start unless bound to loopback or explicitly acknowledged |

**Roles.** `admin` can do everything. `viewer` sees status, schedules and activity but cannot send commands or edit anything. In `oidc` and `proxy` modes roles come from groups:

- no admin group and no viewer group configured → every authenticated user is an **admin**;
- otherwise: member of the admin group → admin; member of the viewer group → viewer; anyone else → **denied**.

`password` and `none` users are always admins. `READ_ONLY=true` turns everyone into a viewer for actions.

**Always on, in every mode:** CSRF protection on every mutating request (a per-identity token plus `Origin` / `Sec-Fetch-Site` checks), a strict Content-Security-Policy, `X-Frame-Options: DENY`, and `HttpOnly` + `SameSite=Lax` session cookies (`Secure` when `PUBLIC_URL` is https). Device tokens are encrypted at rest with `SECRET_KEY` and never returned by any endpoint.

---

## `oidc` (default)

Minimal working `.env`:

```dotenv
SECRET_KEY=<openssl rand -base64 32>
AUTH_MODE=oidc
PUBLIC_URL=https://kiosks.example.ts.net
OIDC_ISSUER=https://auth.example.com/application/o/kiosk-fleet/
OIDC_CLIENT_ID=<client id>
OIDC_CLIENT_SECRET=<client secret>
# optional
OIDC_SCOPES=openid profile email
OIDC_GROUPS_CLAIM=groups
OIDC_ADMIN_GROUP=kiosk-admins
OIDC_VIEWER_GROUP=family
```

- Redirect URI to register at your provider: **`${PUBLIC_URL}/auth/callback`**, e.g. `https://kiosks.example.ts.net/auth/callback`.
- Post-logout redirect URI (optional): `${PUBLIC_URL}/`.
- The client is confidential (it has a secret). PKCE (S256), `state` and `nonce` are always used.
- The ID token must be signed with an asymmetric key (RS256/ES256). Most providers do this by default; in Authentik, pick a signing key (see below).
- Groups are read from the `OIDC_GROUPS_CLAIM` claim of the ID token, falling back to the userinfo endpoint.
- Sign out ends the local session and, if the provider advertises an `end_session_endpoint`, also signs you out there.
- The provider is discovered lazily at first sign-in, so the dashboard starts even if the provider is briefly down.

### Worked example: Authentik (OIDC)

1. **Create the provider.** Admin interface → **Applications → Providers → Create** → **OAuth2/OpenID Provider**.
   - Name: `kiosk-fleet`
   - Authorization flow: `default-provider-authorization-implicit-consent` (or the explicit-consent one if you want a consent screen)
   - Client type: **Confidential**. Copy the **Client ID** and **Client Secret**.
   - Redirect URIs: `https://kiosks.example.ts.net/auth/callback` (strict match)
   - Signing key: choose a certificate (e.g. the built-in self-signed one). Without one, Authentik signs with HS256, which this app does not accept.
   - Scopes: the defaults (`openid`, `email`, `profile`) are fine. Authentik's default *profile* mapping already includes a `groups` claim.
2. **Create the application.** **Applications → Applications → Create**.
   - Name: `Kiosk Fleet`, slug: `kiosk-fleet`, provider: the one above.
   - Launch URL: `https://kiosks.example.ts.net/`. This puts a **tile in the user's Authentik launcher**; upload an icon if you like (`src/web/static/icon-512.png` works).
3. **Restrict who can open it (recommended).** On the application, **Policy / Group / User Bindings → Bind existing group**, e.g. `kiosk-admins` and `family`. Only bound groups can sign in.
4. **Map groups to roles (optional).** Set `OIDC_ADMIN_GROUP=kiosk-admins` and `OIDC_VIEWER_GROUP=family`. Members of `family` can see the displays but not change them.
5. **Configure the dashboard.** `OIDC_ISSUER` is the application's *OpenID Configuration Issuer* shown on the provider page, `https://auth.example.com/application/o/kiosk-fleet/` (note the slug and trailing slash).
6. Restart and open the dashboard: you are sent to Authentik and back.

---

## `proxy`

The app trusts identity headers set by a reverse proxy, **only** for connections whose TCP peer is listed in `TRUSTED_PROXY_IPS`. From any other address the headers are ignored and the request is unauthenticated. The server refuses to start in this mode without `TRUSTED_PROXY_IPS`, and refuses `0.0.0.0/0` or `::/0`.

```dotenv
SECRET_KEY=<openssl rand -base64 32>
AUTH_MODE=proxy
TRUSTED_PROXY_IPS=172.18.0.0/16          # the proxy's address or its Docker network
PROXY_USER_HEADER=X-authentik-username   # default
PROXY_GROUPS_HEADER=X-authentik-groups   # default
PROXY_GROUPS_SEPARATOR=|                 # default (Authentik uses "|")
PROXY_ADMIN_GROUP=kiosk-admins           # optional
PROXY_VIEWER_GROUP=family                # optional
```

There is no sign-out button in this mode: sign out at the proxy / identity provider.

> **Make sure the proxy overwrites or strips these headers on every request.** If a client could send its own `X-authentik-username` through the proxy, it could pick any identity. Authentik's forward-auth sets them on every authenticated request; with other proxies, explicitly clear them.

### Worked example: Authentik forward auth (outpost)

1. **Applications → Providers → Create → Proxy Provider**, mode **Forward auth (single application)**, External host `https://kiosks.example.ts.net`.
2. Create an application using it (as above, same launcher tile and group bindings).
3. Add the application to an **outpost** (the embedded outpost is fine).
4. Configure your proxy to ask the outpost before forwarding. Caddy:

   ```caddyfile
   kiosks.example.ts.net {
       route {
           # Authentik outpost endpoints
           reverse_proxy /outpost.goauthentik.io/* http://authentik-server:9000

           # Never let clients supply identity headers themselves
           request_header -X-Authentik-Username
           request_header -X-Authentik-Groups

           forward_auth http://authentik-server:9000 {
               uri /outpost.goauthentik.io/auth/caddy
               copy_headers X-Authentik-Username X-Authentik-Groups
               trusted_proxies private_ranges
           }
           reverse_proxy kiosk-fleet:3000
       }
   }
   ```

   nginx: use `auth_request /outpost.goauthentik.io/auth/nginx;`, then `auth_request_set $authentik_username $upstream_http_x_authentik_username;` and `proxy_set_header X-authentik-username $authentik_username;` (same for groups). `proxy_set_header` replaces anything the client sent.

5. Set `TRUSTED_PROXY_IPS` to the address the proxy connects **from** (with Docker, the proxy container's network, e.g. `172.18.0.0/16`).

---

## `password`

One admin password, hashed with scrypt.

```bash
pnpm run hash-password          # prompts twice; or: echo -n 'pw' | pnpm run hash-password
```

```dotenv
SECRET_KEY=<openssl rand -base64 32>
AUTH_MODE=password
ADMIN_PASSWORD_HASH=scrypt:131072:8:1:<salt>:<hash>
```

The hash contains no `$` or `=`, so it can be pasted into `.env` files and shells without quoting. Passwords must be at least 12 characters. Failed logins are rate-limited (5 per 15 minutes per client IP and 50 overall); behind a reverse proxy, set `TRUSTED_PROXY_IPS` so the real client IP from `X-Forwarded-For` is used.

---

## `none`

For local development only.

```dotenv
SECRET_KEY=<openssl rand -base64 32>
AUTH_MODE=none
HOST=127.0.0.1
```

`HOST` defaults to `127.0.0.1` in this mode. The server **refuses to start** if it is bound to anything else, unless you also set `I_UNDERSTAND_AUTH_IS_DISABLED=true` (for example when another layer, such as a proxy that only you can reach, enforces access). Either way it logs a loud warning at startup.

---

## Switching modes: checklist

1. Change `AUTH_MODE` and add that mode's variables (examples above). Leave the others; they are ignored.
2. Keep `SECRET_KEY` unchanged. Changing it makes stored device tokens unreadable and you would have to re-enter every token.
3. If you move to or from `proxy`, check `TRUSTED_PROXY_IPS` and that the proxy overwrites identity headers.
4. For `oidc`, register `${PUBLIC_URL}/auth/callback` at the provider and check `PUBLIC_URL` matches the URL people actually use (cookies and CSRF origin checks depend on it).
5. Restart. The server validates the configuration and prints every problem if anything is missing.
6. Existing sessions from the old mode stop working; users sign in again.
7. Check roles: sign in as an admin and as a viewer and confirm the viewer cannot send commands.

---

## Putting a plain reverse proxy in front

Use this with `oidc` or `password`. The app speaks plain HTTP on port 3000; terminate TLS at the proxy and set `PUBLIC_URL` to the https URL.

Requirements for any proxy:

- Pass the original `Host` (or set `PUBLIC_URL`, which is then used for origin checks).
- Do not buffer `text/event-stream` responses (live updates use SSE on `/events`), and allow long-lived connections.
- Optional: set `X-Forwarded-For` and list the proxy in `TRUSTED_PROXY_IPS` so login rate limiting sees real client IPs.

**Caddy** (handles TLS and SSE automatically):

```caddyfile
kiosks.example.ts.net {
    reverse_proxy 127.0.0.1:3000
}
```

**nginx**:

```nginx
server {
    listen 443 ssl;
    server_name kiosks.example.ts.net;
    # ssl_certificate ...; ssl_certificate_key ...;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_buffering off;          # SSE
        proxy_read_timeout 1h;        # SSE
    }
}
```

**Tailscale only** (no public exposure): `tailscale serve --bg 3000` on the host gives you `https://<host>.<tailnet>.ts.net` with a valid certificate, reachable only from your tailnet. Combine with `oidc` or `password` mode.
