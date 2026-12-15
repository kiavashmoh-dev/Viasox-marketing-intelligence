#!/bin/zsh
# Double-click to start the engine helper. Leave the window open while you work; close it (or press
# Control-C) to stop. Extra words after the file name are passed on, e.g. --show-token or --fake.
cd "${0:A:h}" || exit 1
NODE=""
for n in "$HOME/local/node/bin/node" /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node 2>/dev/null)"; do
  if [[ -n "$n" && -x "$n" ]]; then NODE="$n"; break; fi
done
if [[ -z "$NODE" ]]; then
  echo "Node was not found on this Mac, so the helper cannot start."
  echo "Press Return to close this window."; read -r _; exit 1
fi
"$NODE" server.mjs "$@"
code=$?
if [[ $code -ne 0 ]]; then
  echo ""; echo "The helper stopped (code $code). Press Return to close this window."; read -r _
fi
exit $code
