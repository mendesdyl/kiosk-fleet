# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private vulnerability reporting instead: on the repository page, open **Security → Report a vulnerability**. Include what you found, how to reproduce it, and the version or commit.

You should get an acknowledgement within a week. Fixes are released as soon as practical, and reporters are credited unless they prefer otherwise.

## Threat model (short)

- **What it protects:** remote control of kiosk displays, and the per-device API tokens that grant it.
- **Assumed attacker:** someone who can reach the dashboard's URL but is not an authorised user, or an authorised *viewer* trying to act as an admin. Also a compromised kiosk device trying to reach the rest of your network (mitigated by network rules, see `docs/network-isolation.md`, not by this app).
- **Mitigations:** authentication in every mode except an explicitly acknowledged `none`, admin/viewer roles, CSRF tokens plus origin checks, strict CSP, tokens encrypted at rest (AES-256-GCM) and write-only, no secrets in logs, refusal to start with unsafe configuration, non-root read-only container.
- **Out of scope:** an attacker with access to the host, the `SECRET_KEY` or the database file; the security of the kiosk apps themselves; networks where Kiosker's API is exposed without its IP filter.
