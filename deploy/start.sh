#!/bin/sh
# What the hosted image runs. Any step that fails before the server ends the container.
set -eu

# Blank or unset is the demo mode: canned replies, no keys, no costs
export LLM_PROVIDER="${LLM_PROVIDER:-fake}"

alembic upgrade head

# Makes this account an admin, for hosts without a shell. The account has to exist already:
# addresses are not verified, so do not name one here that somebody else could still register.
if [ -n "${ADMIN_EMAIL:-}" ]; then
  python -m app.cli set-role "$ADMIN_EMAIL" admin || echo "ADMIN_EMAIL was not applied" >&2
fi

# --proxy-headers: the host's proxy ends TLS, and is the only way in.
# --ws-*: an interview message is short text; without limits a small one could unpack to a huge one.
# --timeout-graceful-shutdown: hosts kill the container 10 to 30 seconds after asking it to stop.
exec uvicorn --factory app.main:create_app --host 0.0.0.0 --port "${PORT:-8000}" \
  --proxy-headers --forwarded-allow-ips='*' \
  --ws-max-size 65536 --ws-per-message-deflate false \
  --timeout-graceful-shutdown 8
