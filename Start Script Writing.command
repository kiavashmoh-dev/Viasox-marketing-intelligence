#!/bin/zsh
# Double-click to start everything the Script Writing and Review modules need on this Mac:
# the engine (the helper that runs the skills) and the app itself, then open the app in the browser.
# Leave this window open while you work. Close it, or press Control-C, to stop both.
cd "${0:A:h}" || exit 1
NODE_DIR=""
for d in "$HOME/local/node/bin" /opt/homebrew/bin /usr/local/bin; do
  if [[ -x "$d/node" && -x "$d/npm" ]]; then NODE_DIR="$d"; break; fi
done
if [[ -z "$NODE_DIR" ]]; then
  echo "Node was not found on this Mac, so the app cannot start."
  echo "Press Return to close this window."; read -r _; exit 1
fi
export PATH="$NODE_DIR:$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
APP_URL="http://localhost:5173/Viasox-marketing-intelligence/"
ENGINE_PID=""; APP_PID=""
stop_all() {
  [[ -n "$APP_PID" ]] && kill "$APP_PID" 2>/dev/null
  [[ -n "$ENGINE_PID" ]] && kill "$ENGINE_PID" 2>/dev/null
  exit 0
}
trap stop_all INT TERM HUP

if lsof -nP -iTCP:8791 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "The engine is already running."
else
  echo "Starting the engine…"
  node local-engine/server.mjs --show-token &
  ENGINE_PID=$!
  sleep 2
fi

if lsof -nP -iTCP:5173 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "The app is already running."
else
  echo "Starting the app…"
  npm run dev -- --port 5173 --strictPort >/tmp/viasox-app-dev.log 2>&1 &
  APP_PID=$!
  for i in {1..40}; do
    lsof -nP -iTCP:5173 -sTCP:LISTEN >/dev/null 2>&1 && break
    sleep 0.5
  done
fi

echo ""
echo "Opening the app: $APP_URL"
echo "In the app, open Script Writing or Review. The first time, it asks for the engine's code:"
echo "copy the Token shown above and paste it there. After that it connects by itself."
echo ""
echo "Leave this window open while you work. Press Control-C to stop."
open "$APP_URL"
wait
