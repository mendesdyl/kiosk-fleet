# shellcheck shell=bash
# Shared by install.sh and update.sh, which run on your computer. Works with macOS's Bash 3.2.

AGENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_DIR="$(dirname "$AGENT_DIR")"

# die <what happened> <what to do>
die() {
  printf '\nSTOPPED: %s\nWhat to do: %s\n' "$1" "$2" >&2
  exit 1
}

check_target() {
  case "$1" in
    "" | -* | *[[:space:]]*)
      die "'$1' is not a tablet address." "Use the form user@address, for example: $2 alex@100.64.0.10"
      ;;
  esac
}

build_agent() {
  command -v pnpm >/dev/null 2>&1 ||
    die "pnpm is not installed on this computer." "Run 'corepack enable' (it comes with Node.js), then try again."
  echo "==> Building the agent."
  (cd "$REPO_DIR" && pnpm run build:agent) </dev/null ||
    die "The agent did not build. Nothing was sent to the tablet." "Run 'pnpm install' in $REPO_DIR, then try again."
}

# upload_agent <target> [ssh options...]: copies the built agent into a new private directory on
# the tablet and sets REMOTE_DIR to it.
upload_agent() {
  local target="$1"
  shift
  echo "==> Copying it to the tablet."
  # COPYFILE_DISABLE and --no-xattrs keep macOS's extra metadata out of the archive.
  REMOTE_DIR="$(
    COPYFILE_DISABLE=1 tar --no-xattrs -C "$REPO_DIR/dist-agent" -czf - . |
      ssh "$@" "$target" 'd=$(mktemp -d /tmp/kiosk-agent.XXXXXXXX) && mkdir "$d/release" && { tar -xzf - -C "$d/release" || { rm -rf "$d"; exit 1; }; } && echo "$d"'
  )" || die "The files could not be copied to the tablet." "Check the connection and try again."
  [[ "$REMOTE_DIR" =~ ^/tmp/kiosk-agent\.[A-Za-z0-9]+$ ]] ||
    die "The tablet answered unexpectedly while copying." "Check that nothing in the tablet user's shell startup files prints text."
}
