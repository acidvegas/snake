<h1 align="center">
  <img src=".github/logo.png" alt="SNAKE" width="560">
</h1>

<p align="center"><b>A real-time multiplayer snake arena for the browser.</b></p>

<p align="center">
  <a href="https://snake.acid.vegas"><img src="https://img.shields.io/badge/play-snake.acid.vegas-5ce065?style=for-the-badge&labelColor=0c1230" alt="Play now"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.12+-3776ab?logo=python&logoColor=white" alt="Python 3.12+">
  <img src="https://img.shields.io/badge/flask-3.1-000000?logo=flask&logoColor=white" alt="Flask 3.1">
  <img src="https://img.shields.io/badge/docker-ready-2496ed?logo=docker&logoColor=white" alt="Docker">
</p>

<p align="center">
  <img src=".github/screenshots/arena.png" alt="The arena with cops, a ninja, the demon and the octopus snake" width="860">
</p>

Everyone plays in one giant arena. Eat glowing orbs to grow, boost to cut other snakes off, and when a snake runs its head into your body it bursts into a feast. Bots keep the arena busy when nobody else is around, and bosses, cops and a black hole keep it dangerous.

It runs on its own with a SQLite database and has no build step. There are no outside services to set up.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src=".github/screenshots/menu.png" alt="The menu"></td>
    <td width="50%"><img src=".github/screenshots/octopus.png" alt="The octopus snake"></td>
  </tr>
  <tr>
    <td align="center"><i>The menu</i></td>
    <td align="center"><i>The octopus snake, one of the bosses</i></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/screenshots/skins.png" alt="Skins in the looks menu"></td>
    <td width="50%"><img src=".github/screenshots/hats.png" alt="Hats in the looks menu"></td>
  </tr>
  <tr>
    <td align="center"><i>Skins to unlock</i></td>
    <td align="center"><i>Hats for BYTE</i></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/screenshots/achievements.png" alt="Achievements"></td>
    <td width="50%"><img src=".github/screenshots/stats.png" alt="Stats and leaderboard"></td>
  </tr>
  <tr>
    <td align="center"><i>124 achievements in groups</i></td>
    <td align="center"><i>Your stats and the leaderboards</i></td>
  </tr>
</table>

<p align="center">
  <img src=".github/screenshots/mobile.png" alt="Playing on a phone" width="300"><br>
  <i>Playing on a phone</i>
</p>

## Features

- One shared arena with up to 40 snakes. Bots fill the free slots, some graze, some hunt, some run away
- Bosses: the demon, the octopus snake, the Alaskan bull worm, the Constrictor, a ninja, Two-Face and more. They fight each other too
- Cops that hunt players, with a wanted level that goes up for every cop you take down
- Power-ups: magnet, speed, ghost *(pass through snakes)*, double orbs, shield *(survive one crash)*, frenzy and LSD
- Zones that speed you up, slow you down, lag your steering, change your zoom or keep you safe, plus mines, wormholes and a black hole you can slingshot around
- A crown to steal and hold, a live top 10 and a mini-map
- 243 looks to unlock by playing: skins, animated colors, hats, trails, death bursts and things to carry. They give no advantage
- 124 achievements from easy to insane, three new challenges every day, and leaderboards for length, kills, traps, boss kills, time alive and the crown
- Guests can play right away. An account saves your stats and unlocks
- Works on desktop, tablets and phones in either orientation, and installs to the home screen

## Controls

| Action | Mouse                      | Touch                                     | Keyboard                              |
|--------|----------------------------|-------------------------------------------|---------------------------------------|
| Steer  | point where you want to go | thumb down anywhere, drag like a joystick | left / right, A / D                   |
| Boost  | hold a button              | hold the button, or a second finger       | up, W or space                        |
| Again  | click the game over screen | tap the game over screen                  | space or enter                        |
| Stats  |                            |                                           | F3 *(frame time and network overlay)* |

Boosting costs length, which you drop behind you as orbs.

On a TV with an air mouse, open the game once with `?remote=1` *(`?remote=0` turns it off, the browser remembers it)*. The pointer stops steering, the left and right buttons steer, and up or a held click boosts.

## Running with Docker

```sh
cp .env.example .env # optional, only if you want to change something
./setup.sh
```

This builds the `snake` image and starts a container on `127.0.0.1:8000`. The database and the session key live in the `snake_data` volume, so they survive updates. To update, pull and run `./setup.sh` again.

## Running without Docker

You need Python 3.12+.

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
./run.sh
```

`run.sh` starts *(or restarts)* the server in the background on `127.0.0.1:8000` and writes its log to `data/server.log`.

## Settings

Both scripts read `.env`, and every setting is optional.

| Variable           | Default     | What it does                                                                                                                   |
|--------------------|-------------|--------------------------------------------------------------------------------------------------------------------------------|
| `SNAKE_PUBLIC_URL` |             | Main address of the site, e.g. `https://snake.example.com`. Used for canonical links, share cards, robots.txt and the sitemap  |
| `SNAKE_BIND`       | `127.0.0.1` | Address the Docker port is published on                                                                                        |
| `SNAKE_HOST`       | `127.0.0.1` | Address `run.sh` listens on                                                                                                    |
| `SNAKE_PORT`       | `8000`      | Port the game is reached on                                                                                                    |
| `SNAKE_PROXIES`    | `0`         | Number of reverse proxies in front of the game, so the per address limits see the real player. `setup.sh` uses `1` when unset  |
| `SNAKE_DATA_DIR`   | `data/`     | Where `snake.db` and `secret.key` are kept *(always `/data` in the container)*                                                 |

Set `SNAKE_PROXIES=0` when players reach the port directly. Otherwise anyone can fake their address with an `X-Forwarded-For` header.

### Behind nginx

The game talks over a WebSocket on `/ws`, so that path needs the upgrade headers:

```nginx
server {
    listen 443 ssl;
    server_name snake.example.com;

    ssl_certificate     /etc/letsencrypt/live/snake.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/snake.example.com/privkey.pem;

    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    location / {
        proxy_pass http://127.0.0.1:8000;
    }

    location /ws {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

## Accounts

The game keeps its own accounts in `snake.db`. Players sign up from the menu with a username, a password and a captcha that is drawn by the server. Passwords are hashed with scrypt, and no email is asked for.

### acid-arcade-db

This part is optional. acid-arcade-db is a shared account server for several games, and setting `ARCADE_URL` makes this game use it in place of its own accounts. Players then sign in once for every game on the same domain, and their stats, achievements and activity are sent to the arcade.

| Variable            | Default                   | What it does                                                           |
|---------------------|---------------------------|------------------------------------------------------------------------|
| `ARCADE_URL`        |                           | Internal acid-arcade-db address, e.g. `http://acid-arcade-db:8001`     |
| `ARCADE_PUBLIC_URL` | `https://arcade.{domain}` | Public arcade site *(`{domain}` is the parent domain of the game)*     |
| `ARCADE_GAME`       | `snake`                   | This game's slug in acid-arcade-db                                     |
| `ARCADE_KEY`        |                           | This game's key, needed when acid-arcade-db has `ARCADE_GAME_KEYS` set |

The defaults are the ones `setup.sh` fills in, and it also joins the container to the `arcade` Docker network. With `run.sh`, set all of them in `.env`. Pick one mode before you open the site, because accounts do not move between the two.

## How it works

The server runs the whole game. It steps the arena 25 times a second, and clients only send their steering angle and boost, so a modified client can't teleport or grow by itself. Each client gets one binary WebSocket frame per tick with only what is near its camera and only what changed. Your own head is predicted in the browser, so steering feels instant on a slow connection.

It runs as a single gevent worker because the arena lives in memory. Don't add workers, each one would be its own arena.

```
.
├── snake/
│   ├── app.py         pages, WebSocket, sign in, stats and looks
│   ├── game.py        the arena: movement, collisions, bots, bosses and the frame format
│   ├── progress.py    achievements, daily challenges and unlock rules
│   ├── accounts.py    the game's own accounts
│   ├── arcade.py      acid-arcade-db client
│   ├── static/        client, sounds, styles, font and icons
│   └── templates/     the page
├── tests/             unit tests
├── Dockerfile
├── setup.sh           build and run with Docker
├── run.sh             run without Docker
└── .env.example       every setting
```

### Limits

- 300 connections in total and 6 per address, with 3 snakes alive per address and one per account
- About 40 messages a second per client. Extra ones are dropped, and a client that keeps flooding is disconnected
- Guests can't use the name of an account, so nobody can pass as a signed in player

`/healthz` answers `ok`. Requests from the machine itself also get the tick timings. `?perf` opens the F3 overlay when the page loads.

## Tests

```sh
.venv/bin/python -m unittest discover -s tests
```

---

###### Mirrors: [SuperNETs](https://git.supernets.org/acidvegas/) • [GitHub](https://github.com/acidvegas/) • [GitLab](https://gitlab.com/acidvegas/) • [Codeberg](https://codeberg.org/acidvegas/)
