# Releasing

kiosk-fleet uses semantic versions (`MAJOR.MINOR.PATCH`), starting at `v0.1.0`. The version in `package.json` matches the git tag.

## Cutting a release

1. In a pull request, bump `version` in `package.json` and `APP_VERSION` in `src/meta.ts` (the version logged at startup) to the same value. Merge once CI passes.
2. After the merge, the maintainer pushes a tag on `main`:

   ```bash
   git checkout main && git pull
   git tag v0.1.1
   git push origin v0.1.1
   ```

3. CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) then:
   - runs lint, typecheck, tests, build and the gitleaks scan,
   - builds `linux/amd64` and `linux/arm64` images and pushes `ghcr.io/mendesdyl/kiosk-fleet:0.1.1` and `:latest`,
   - creates a GitHub release with generated notes.

Every push to `main` also publishes `:main` and `:sha-<short>`. These are moving builds for testing, not releases.

## Using the images

Pin a version tag (`ghcr.io/mendesdyl/kiosk-fleet:0.1.1`) in production if you do not want surprise upgrades. `:latest` follows the newest release tag.

## Branch protection

`main` is protected: changes land through pull requests with passing CI. Do not push to `main` directly. Only tags are pushed by the maintainer.
