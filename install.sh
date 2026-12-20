#!/bin/sh
# Local installation from a checked-out release. No sudo or system services.
set -eu
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo 'Python 3.9+ required for the installer. With Docker, use docker compose up -d --build --wait.' >&2
  exit 1
fi
exec python3 scripts/install.py "$@"
