#!/bin/sh
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# run.sh - (re)start the server detached on a local address, without docker

cd "$(dirname "$0")" || exit 1
if [ -f .env ]; then set -a; . ./.env; set +a; fi # see .env.example
HOST="${SNAKE_HOST:-127.0.0.1}"
PORT="${SNAKE_PORT:-8000}"
mkdir -p data
[ -f data/gunicorn.pid ] && kill "$(cat data/gunicorn.pid)" 2>/dev/null && sleep 1
PYTHONUNBUFFERED=1 setsid nohup .venv/bin/gunicorn --worker-class gevent --workers 1 --timeout 60 --chdir snake --bind "$HOST:$PORT" --pid "$PWD/data/gunicorn.pid" app:app >> data/server.log 2>&1 < /dev/null &
echo "snake starting on http://$HOST:$PORT/ (log: data/server.log)"
