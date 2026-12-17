#!/usr/bin/env bash
# Example terminal-only Agent Onboarding workflow for Kvasar CLI.
# Usage:
#   Interactive:  examples/agent-onboarding.sh
#   Agent/CI:     KVASAR_EMAIL=user@example.com KVASAR_PASSWORD_FILE=/run/secrets/kvasar_password examples/agent-onboarding.sh --login
#                 KVASAR_EMAIL=new@example.com KVASAR_USERNAME=newuser KVASAR_DISPLAY_NAME="New User" \
#                   KVASAR_PASSWORD_FILE=/run/secrets/kvasar_password examples/agent-onboarding.sh --register
set -euo pipefail

AGENTS_URL="https://landing.kvasar.tech/AGENTS.md"

# 1. Download and read the official agent instructions.
INSTRUCTIONS_FILE="${KVASAR_AGENTS_FILE:-/tmp/kvasar-AGENTS.md}"
curl -fsSL "$AGENTS_URL" -o "$INSTRUCTIONS_FILE"
echo "Downloaded onboarding instructions to $INSTRUCTIONS_FILE"

# 2-4. Check CLI installation and install if necessary.
if ! command -v kvasar >/dev/null 2>&1; then
  npm install -g @kvasar/cli
fi
kvasar --version

# 5-8. Check auth; login or register headlessly when needed.
if ! kvasar auth status --quiet; then
  MODE="${1:-}"
  if [ -z "$MODE" ]; then
    echo "No active Kvasar session. Choose:"
    echo "  --login     Existing account (headless login)"
    echo "  --register  New account (headless registration + auto-login)"
    echo "Or run interactively: kvasar auth login --headless / kvasar auth register --headless"
    exit 1
  fi

  PASSWORD_FILE="${KVASAR_PASSWORD_FILE:-/run/secrets/kvasar_password}"

  if [ "$MODE" = "--register" ]; then
    kvasar auth register --headless \
      --email "${KVASAR_EMAIL:?KVASAR_EMAIL is required}" \
      --username "${KVASAR_USERNAME:?KVASAR_USERNAME is required}" \
      --name "${KVASAR_DISPLAY_NAME:?KVASAR_DISPLAY_NAME is required}" \
      --password-stdin --non-interactive < "$PASSWORD_FILE"
  elif [ "$MODE" = "--login" ]; then
    if [ -n "${KVASAR_USERNAME:-}" ]; then
      kvasar auth login --headless --username "$KVASAR_USERNAME" \
        --password-stdin --non-interactive < "$PASSWORD_FILE"
    else
      kvasar auth login --headless --email "${KVASAR_EMAIL:?KVASAR_EMAIL is required}" \
        --password-stdin --non-interactive < "$PASSWORD_FILE"
    fi
  else
    echo "Unknown mode: $MODE (expected --login or --register)" >&2
    exit 1
  fi
fi

# 9. Verify authentication and workspace access.
kvasar auth status --verify --output json
kvasar organizations list --output json

# 10. Ready.
echo "Kvasar is authenticated and ready to use."
