#!/bin/sh
# Standalone Compose installs only. Keep the signing key outside public storage.
set -eu
umask 077
key=/app/keys/app_key
if [ -z "${APP_KEY:-}" ]; then
    if [ ! -e "$key" ]; then
        od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$key.tmp"
        test "$(wc -c < "$key.tmp")" -eq 64
        mv "$key.tmp" "$key"
    fi
    APP_KEY=$(cat "$key")
    test "${#APP_KEY}" -eq 64 || { echo 'Invalid saved APP_KEY. Restore the keys volume.' >&2; exit 1; }
    export APP_KEY
elif [ "$APP_KEY" = please_generate_with_openssl_rand_hex_32 ]; then
    echo 'Replace the example APP_KEY with a unique key before starting.' >&2
    exit 1
elif [ -e "$key" ] && [ "$(cat "$key")" != "$APP_KEY" ]; then
    echo 'APP_KEY conflicts with the saved key. Remove the override to keep existing IDs.' >&2
    exit 1
fi
umask 022
exec /app/creator-server
