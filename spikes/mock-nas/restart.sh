#!/bin/sh
# (re)start the mock NAS in the background; pid in data/server.pid
cd "$(dirname "$0")"
[ -f data/server.pid ] && kill "$(cat data/server.pid)" 2>/dev/null
sleep 0.5
nohup ../.venv/bin/python server.py "$@" > data/server.log 2>&1 &
echo $! > data/server.pid
sleep 1.5
