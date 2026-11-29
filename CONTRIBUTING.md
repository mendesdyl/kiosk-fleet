# Contributing

Thanks for helping! Small, focused pull requests are easiest to review.

## Setup

```bash
pnpm install          # also installs the git pre-commit hook (.githooks/)
pnpm run mock         # fake Kiosker devices, in one terminal
SECRET_KEY=$(pnpm -s run gen-secret) AUTH_MODE=none DATABASE_PATH=./data/dev.db pnpm run mock:seed
SECRET_KEY=... AUTH_MODE=none DATABASE_PATH=./data/dev.db pnpm run dev
```

Before opening a PR, run what CI runs:

```bash
pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build
```

Schema changes: edit `src/db/schema.ts`, then `pnpm run db:generate` and commit the new migration.

## Adding a kiosk app

Read [docs/adding-a-provider.md](docs/adding-a-provider.md). A new provider needs a mock of the app's API and must pass the shared contract tests. It must not require changes to the scheduler, UI shell, auth or database beyond registering it.

## Hygiene rules (strict)

This is a public project. **Never commit anything from a real deployment**: no real hostnames, tailnet names, IP addresses, email addresses, people's or family names, photo-library names, URLs of private services, tokens or screenshots showing any of these. Use placeholders such as `kiosk-1.example.ts.net`, `100.64.0.10`, `House A`, `https://slideshow.example.ts.net/`.

- `.env` is git-ignored; only `.env.example` is committed.
- The pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) on staged changes (install it, or have Docker running). CI scans the full history too.
- Never log secrets, tokens, webhook URLs or request URLs that contain credentials.

## Style

Biome formats and lints (`pnpm run format`). TypeScript strict, ESM, no `any` in source code. Keep dependencies few: justify any new one in `docs/decisions.md`.
