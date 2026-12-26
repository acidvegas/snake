#!/bin/sh
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# setup.sh

set -e
cd "$(dirname "$0")"
if [ -f .env ]; then set -a; . ./.env; set +a; fi # see .env.example
docker build -t snake .
docker rm -f snake 2>/dev/null || true
ARCADE_ARGS=''
if [ -n "$ARCADE_URL" ]; then # accounts come from acid-arcade-db, otherwise the game keeps its own
	ARCADE_ARGS="--network arcade -e ARCADE_URL -e ARCADE_PUBLIC_URL=${ARCADE_PUBLIC_URL:-https://arcade.{domain\}} -e ARCADE_GAME=snake -e ARCADE_KEY"
fi
PUBLIC_ARGS=''
if [ -n "$SNAKE_PUBLIC_URL" ]; then
	PUBLIC_ARGS='-e SNAKE_PUBLIC_URL'
fi
docker run -d \
	--name snake \
	--restart unless-stopped \
	--cap-drop ALL \
	--security-opt no-new-privileges \
	--memory 512m \
	--pids-limit 128 \
	--read-only \
	--tmpfs /tmp \
	--tmpfs /home/app:uid=10125,gid=10125 \
	-p ${SNAKE_BIND:-127.0.0.1}:${SNAKE_PORT:-8000}:8000 \
	-e SNAKE_PROXIES=${SNAKE_PROXIES:-1} \
	-v snake_data:/data \
	$ARCADE_ARGS \
	$PUBLIC_ARGS \
	snake
