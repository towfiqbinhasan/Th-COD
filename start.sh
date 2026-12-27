#!/usr/bin/env bash
# Starts a local web server for IRON FRONT and opens the game in the browser.
# (Browsers block games opened straight from file:// — they must be served over http.)
cd "$(dirname "$0")" || exit 1
PORT=8765
# reuse a server that is already running on this port
if ! curl -s -o /dev/null "http://localhost:$PORT/index.html"; then
  python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
  SERVER=$!
  sleep 1
fi
URL="http://localhost:$PORT/index.html"
echo "IRON FRONT running at $URL  (press Ctrl+C to stop)"
xdg-open "$URL" >/dev/null 2>&1 || echo "Open $URL in your browser."
[ -n "$SERVER" ] && wait "$SERVER"
