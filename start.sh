#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${AGENTBRIDGE_PORT:-8788}"
HOST="${AGENTBRIDGE_HOST:-127.0.0.1}"
URL="http://${HOST}:${PORT}"

echo "Starting AgentBridge on ${URL} ..."
if command -v open >/dev/null 2>&1; then
  (sleep 1 && open "${URL}") >/dev/null 2>&1 &
elif command -v xdg-open >/dev/null 2>&1; then
  (sleep 1 && xdg-open "${URL}") >/dev/null 2>&1 &
fi

node "${DIR}/src/server.js"
