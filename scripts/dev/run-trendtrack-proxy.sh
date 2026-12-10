#!/bin/sh
# Runs the trendtrack-proxy Worker locally on port 8787 (wrangler dev reads
# trendtrack-proxy/.dev.vars, which points it at the fake TrendTrack on 8788).
# The launch config has no working-directory field, so this script changes
# into the Worker folder first.
set -e
PATH="/Users/kiavashmohammadi/local/node/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
cd "$(dirname "$0")/../../trendtrack-proxy"
exec npx wrangler dev --port 8787 --local
