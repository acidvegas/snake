#!/usr/bin/env python3
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# snake/app.py

import collections
import json
import os
import random
import re
import secrets
import sqlite3
import threading
import time

from urllib.parse import urlsplit

try:
	from flask import Flask, Response, jsonify, render_template, request, send_from_directory, session
	from flask.sessions import SecureCookieSessionInterface
	from werkzeug.middleware.proxy_fix import ProxyFix
except ImportError:
	raise ImportError('missing flask library (pip install flask)')

try:
	import gevent
except ImportError:
	raise ImportError('missing gevent library (pip install gevent)')

try:
	from flask_sock import Sock
	from simple_websocket import ConnectionClosed
except ImportError:
	raise ImportError('missing flask-sock library (pip install flask-sock)')

import accounts
import arcade
import game
import progress


BASE_DIR      = os.path.dirname(os.path.abspath(__file__))
DATA_DIR      = os.environ.get('SNAKE_DATA_DIR', os.path.join(os.path.dirname(BASE_DIR), 'data'))
DB_PATH       = os.environ.get('SNAKE_DB', os.path.join(DATA_DIR, 'snake.db'))
PUBLIC_URL    = os.environ.get('SNAKE_PUBLIC_URL', '').rstrip('/') # canonical site for crawlers and share cards, e.g. https://snake.example.com
PROXIES       = int(os.environ.get('SNAKE_PROXIES', '0'))          # reverse proxies in front of the app, so the real client address is used
BACKGROUND    = os.environ.get('SNAKE_LOOP', '1') != '0'          # 0 leaves the arena loop and the acid-arcade-db threads off, for tests
CACHE_VERSION = int(time.time())
BUILT         = time.strftime('%Y-%m-%d', time.gmtime(os.path.getmtime(os.path.join(BASE_DIR, 'static', 'game.js')))) # for the sitemap, when the game last changed
NAME_RE       = re.compile(r'^[A-Za-z0-9_.-]{2,16}$')
GUEST_WORDS   = ('neon', 'retro', 'pixel', 'turbo', 'hyper', 'laser', 'cyber', 'glitch', 'mega', 'ultra')
SEND_TIMEOUT  = 5      # seconds a client may take to accept one frame before it is dropped
MAX_MSG       = 256    # bytes in one websocket message from a client
MAX_CLIENTS   = 300    # websockets open at once, every one costs a view per tick
IP_SOCKETS    = 6      # websockets one address can have open
IP_SNAKES     = 3      # snakes one address can have alive
MSG_RATE      = 40     # messages a second a client may send on average (the page sends at most ~34)
MSG_BURST     = 80     # and in a burst
MAX_DROPS     = 200    # messages over the rate before the connection is closed
JOIN_EVERY    = 1.0    # seconds between joins on one connection
MILESTONES    = (1000, 2500, 5000) # personal best lengths that go on the arcade activity feed
LIMITS        = {'auth': (20, 600), 'captcha': (30, 60), 'sso': (30, 60)} # kind -> (requests, seconds) allowed per address
HITS          = {}     # (kind, address) -> recent request times
HITS_LOCK     = threading.Lock()
SESSIONS      = {}     # token -> (session, expires at), so connects don't all wait on acid-arcade-db
SESSIONS_MAX  = 10_000
SESSIONS_TTL  = 30
TAKEN         = {}     # lowercase name -> (is an account, expires at), for guest names
TAKEN_TTL     = 600
SOCKETS       = collections.Counter() # address -> open websockets
ONLINE        = collections.Counter() # user id -> open websockets, for arcade presence
PROFILES      = {}     # user id -> {'row': stats row, 'choice': cosmetics picked, 'day': day, 'done': challenge ids done that day}, while connected
NOTES         = {}     # user id -> messages waiting for their websocket (challenges done, unlocks)
STATS_KEYS    = ('best', 'kills', 'deaths', 'games', 'longest_life', 'orbs', 'biggest_kill', 'life_kills', 'powerups', 'life_powers', 'top1', 'challenges', 'crown', 'traps', 'life_traps', 'multi_traps', 'days', 'best_streak', *progress.FEATS)
BOARDS        = {'best': 's.best', 'kills': 's.kills', 'traps': 's.traps', 'bosses': ' + '.join(f's.{c}' for c in progress.BOSS_KILLS), 'life': 's.longest_life', 'crown': 's.crown'} # leaderboard -> what it ranks by

app  = Flask(__name__)
sock = Sock(app)
app.config.update(MAX_CONTENT_LENGTH=16 * 1024, SESSION_COOKIE_NAME='snake_session', SESSION_COOKIE_SAMESITE='Lax', SESSION_COOKIE_HTTPONLY=True, PERMANENT_SESSION_LIFETIME=30 * 24 * 3600)
app.config['SOCK_SERVER_OPTIONS'] = {'ping_interval': 20, 'max_message_size': MAX_MSG}

if PROXIES:
	app.wsgi_app = ProxyFix(app.wsgi_app, x_for=PROXIES, x_proto=PROXIES) # not x_host, so a forged X-Forwarded-Host can't change the canonical and share URLs


class Conn:
	'''One websocket: who is on it and how fast it has been sending.'''

	def __init__(self, ws, ip: str, uid: int, name: str):
		self.ws     = ws
		self.ip     = ip
		self.uid    = uid
		self.name   = name
		self.client = game.Client()
		self.tokens = MSG_BURST
		self.at     = time.monotonic()
		self.drops  = 0
		self.joined = 0.0


class Sessions(SecureCookieSessionInterface):
	'''Flask's signed cookie session, marked Secure whenever the request came in over https.'''

	def get_cookie_secure(self, app: Flask) -> bool:
		'''Secure behind https only, so the plain http preview still works.'''

		return request.is_secure


class WholeFrames:
	'''simple_websocket writes frames with socket.send(), which can write only part of one to a backed up socket. This routes it to sendall().'''

	def __init__(self, sock):
		self.sock = sock

	def __getattr__(self, name: str):
		return getattr(self.sock, name)

	def send(self, data: bytes) -> int:
		'''Write all of it.'''

		self.sock.sendall(data)
		return len(data)


def after_challenge(uid: int, day: str, cid: str, ip: str):
	'''Save a completed daily challenge and report it to acid-arcade-db (runs in a greenlet).'''

	row = gevent.get_hub().threadpool.apply(save_challenge, (uid, day, cid))
	if row is None:
		return
	note_unlocks(uid, row)
	if arcade.enabled():
		try:
			arcade.activity(uid, 'challenge', f'{day}-{cid}', ip, {'challenge': cid, 'day': day})
			arcade.push_stats(uid, *arcade_stats(row))
		except Exception as e:
			print(f'arcade challenge report failed for user {uid}: {e!r}')


def after_life(uid: int, ip: str, life: dict):
	'''Save a signed in player's finished life, then send their stats, the life and any feed lines to acid-arcade-db (runs in a greenlet).'''

	saved = gevent.get_hub().threadpool.apply(record, (uid, life))
	if saved is None:
		return
	old, top, row = saved
	note_unlocks(uid, row)
	if not arcade.enabled():
		return
	try:
		arcade.push_stats(uid, *arcade_stats(row))
		arcade.activity(uid, 'life', life['ref'], ip, {'length': life['best'], 'kills': life['kills'], 'secs': life['life']})
		for m in MILESTONES:
			if old < m <= life['best']:
				arcade.event(uid, 'milestone', f'reached length {m:,} in Snake')
		if life['best'] >= 100 and life['best'] > top >= old:
			arcade.event(uid, 'record', f'took #1 on the Snake leaderboard with length {life["best"]:,}')
	except Exception as e:
		print(f'arcade life report failed for user {uid}: {e!r}')


def api_error(message: str, status: int = 400) -> tuple:
	'''Return a JSON error response.'''

	return jsonify(error=message), status


@app.errorhandler(arcade.ArcadeDown)
def arcade_down(e: arcade.ArcadeDown) -> tuple:
	'''Answer 503 when acid-arcade-db can't be reached.'''

	return api_error('account server is down, try again in a minute', 503)


@app.errorhandler(arcade.ArcadeError)
def arcade_error(e: arcade.ArcadeError) -> tuple:
	'''Pass an acid-arcade-db refusal on to the player.'''

	return api_error(str(e), e.status if 400 <= e.status < 500 else 502)


def arcade_poll():
	'''Follow renames and deletions from acid-arcade-db forever. Runs in a daemon thread in arcade mode.'''

	since = 0
	while True:
		try:
			data = arcade.changes(since)
			for user in data['changed']:
				mirror_user(user['user_id'], user['username'])
			for uid in data['deleted']:
				delete_user(uid)
			since = data['now']
		except Exception as e:
			print(f'arcade changes poll failed: {e!r}')
		time.sleep(60)


def arcade_presence():
	'''Report the signed in players with the arena open to acid-arcade-db every 30 seconds. Runs in a daemon thread in arcade mode.'''

	while True:
		try:
			arcade.presence([uid for uid, n in ONLINE.items() if n > 0])
		except Exception as e:
			print(f'arcade presence failed: {e!r}')
		time.sleep(30)


def arcade_session(token: str) -> dict:
	'''Return the session for a token from whoever keeps the accounts, or None. Good sessions are cached for SESSIONS_TTL seconds. Raises arcade.ArcadeDown when it can't be reached.'''

	now    = time.time()
	cached = SESSIONS.get(token)
	if cached and cached[1] > now:
		return cached[0]
	reply = keeper().session(token)
	if not reply:
		SESSIONS.pop(token, None)
		return None
	mirror_user(reply['user_id'], reply['username'])
	for k in [k for k, (_, exp) in SESSIONS.items() if exp < now] + list(SESSIONS)[:max(0, len(SESSIONS) - SESSIONS_MAX + 1)]:
		SESSIONS.pop(k, None)
	SESSIONS[token] = (reply, now + SESSIONS_TTL)
	return reply


def arcade_stats(row: dict) -> tuple:
	'''Return (main, stats) for a player's arcade profile: the main stat is the longest length ever reached.

	:param row: the player's stats row
	'''

	return row['best'], {
		'Longest length'            : row['best'],
		'Kills'                     : row['kills'],
		'Deaths'                    : row['deaths'],
		'Lives played'              : row['games'],
		'Longest life secs'         : row['longest_life'],
		'Orbs eaten'                : row['orbs'],
		'Biggest kill'              : row['biggest_kill'],
		'Most kills in one life'    : row['life_kills'],
		'Power-ups'                 : row['powerups'],
		'Most power-ups in one life': row['life_powers'],
		'Times #1 live'             : row['top1'],
		'Daily challenges'          : row['challenges'],
		'Longest crown hold secs'   : row['crown'],
		'Snakes trapped'            : row['traps'],
		'Most traps in one life'    : row['life_traps'],
		'Most trapped at once'      : row['multi_traps'],
		'Boss kills'                : progress.bosses(row),
		'Unlocks'                   : len(progress.unlocked(row))
	}


@app.get('/auth/captcha')
def auth_captcha():
	'''A new sign up captcha.'''

	if limited('captcha', request.remote_addr):
		return api_error('too many captchas, wait a minute', 429)
	return jsonify(keeper().captcha())


@app.post('/auth/login')
def auth_login():
	'''Sign in.'''

	data = request.get_json(silent=True) or {}
	username, password = data.get('username'), data.get('password')
	if not isinstance(username, str) or not isinstance(password, str) or not 0 < len(username) <= 32 or not 0 < len(password) <= 256:
		return api_error('enter your username and password')
	if limited('auth', request.remote_addr):
		return api_error('too many tries, wait a few minutes', 429)
	return signed_in(off_loop(keeper().login, username.strip(), password, request.remote_addr))


@app.post('/auth/logout')
def auth_logout():
	'''Sign out here, and with acid-arcade-db on every other site of the domain too.'''

	token = session.get('t')
	session.clear()
	resp = jsonify(ok=True)
	if arcade.enabled():
		arcade.clear_cookie(resp, request.host)
	if token:
		SESSIONS.pop(token, None)
		try:
			keeper().logout(token)
		except (arcade.ArcadeDown, arcade.ArcadeError) as e:
			print(f'arcade logout failed: {e!r}')
	return resp


@app.get('/auth/me')
def auth_me():
	'''The signed in player, signing in from the shared arcade cookie when there is no session yet.'''

	uid, name = current_user()
	if not arcade.enabled():
		return jsonify(user={'id': uid, 'name': name} if uid else None, arcade='')
	if not uid and request.cookies.get(arcade.COOKIE) and not limited('sso', request.remote_addr):
		reply = arcade.sso(request.cookies.get(arcade.COOKIE))
		if reply:
			resp = signed_in(reply, share=False)
			return resp
		resp = jsonify(user=None, arcade=arcade.public_url(request.host))
		arcade.clear_cookie(resp, request.host)
		return resp
	resp = jsonify(user={'id': uid, 'name': name} if uid else None, arcade=arcade.public_url(request.host))
	if uid and not request.cookies.get(arcade.COOKIE): # share a sign-in made here with the other sites
		arcade.set_cookie(resp, request.host, session['t'])
	return resp


@app.post('/auth/signup')
def auth_signup():
	'''Create an account (whoever keeps them checks the captcha and the per address limits).'''

	data   = request.get_json(silent=True) or {}
	fields = [data.get(k) for k in ('username', 'password', 'captcha_id', 'captcha')]
	if not all(isinstance(v, str) and 0 < len(v) <= 256 for v in fields):
		return api_error('fill in every field')
	if limited('auth', request.remote_addr):
		return api_error('too many tries, wait a few minutes', 429)
	return signed_in(off_loop(keeper().signup, fields[0].strip(), fields[1], fields[2], fields[3], request.remote_addr))


def challenge_check():
	'''Once a second from the tick: find today's challenges that live signed in snakes just completed.'''

	day = progress.today()
	for s in ARENA.snakes.values():
		if not s.uid or s.uid not in PROFILES:
			continue
		prof = PROFILES[s.uid]
		if prof['day'] != day:
			prof['day'], prof['done'] = day, set()
		for cid in progress.met(s, prof['done'], day):
			prof['done'].add(cid)
			note(s.uid, f'challenge complete: {progress.CHALLENGES[cid][1]}')
			gevent.spawn(after_challenge, s.uid, day, cid, s.ip)


def current_user(update: bool = True) -> tuple:
	'''Return (user id, username) of the signed in player, or (None, None).

	:param update: clear or refresh the session cookie when acid-arcade-db disagrees with it (not possible from a websocket)
	'''

	token = session.get('t')
	if not token:
		return None, None
	try:
		reply = arcade_session(token)
	except (arcade.ArcadeDown, arcade.ArcadeError):
		return session.get('uid'), session.get('name') # the cookie is signed by us, so trust it until acid-arcade-db is back
	if not reply:
		if update:
			session.clear()
		return None, None
	if update and session.get('name') != reply['username']:
		session['name'] = reply['username']
	return reply['user_id'], reply['username']


def db() -> sqlite3.Connection:
	'''Open the stats database.'''

	conn = sqlite3.connect(DB_PATH, timeout=5)
	conn.row_factory = sqlite3.Row
	return conn


def delete_user(uid: int):
	'''Forget an account deleted on acid-arcade-db: its stats, challenges and mirror row.

	:param uid: user id
	'''

	for token in [t for t, (s, _) in SESSIONS.items() if s['user_id'] == uid]:
		SESSIONS.pop(token, None)
	for s in ARENA.snakes.values():
		if s.uid == uid:
			s.uid = None
	PROFILES.pop(uid, None)
	with db() as conn:
		conn.execute('DELETE FROM stats WHERE user_id = ?', (uid,))
		conn.execute('DELETE FROM challenges WHERE user_id = ?', (uid,))
		conn.execute('DELETE FROM users WHERE id = ?', (uid,))
	conn.close()


@app.get('/favicon.ico')
def favicon():
	'''The icon for clients that only look for /favicon.ico.'''

	return send_from_directory(app.static_folder, 'favicon.ico', mimetype='image/x-icon')


def guest_name(raw) -> str:
	'''A guest's name: what they typed if it is valid and not an arcade account's name, otherwise a random one.

	:param raw: the name the client sent
	'''

	name = raw.strip()[:16] if isinstance(raw, str) else ''
	if NAME_RE.match(name) and not name_taken(name):
		return name
	return f'{random.choice(GUEST_WORDS)}{random.randint(10, 999)}'


def handle(conn: Conn, msg) -> dict:
	'''Apply one message from a client. Returns a reply to send, if any.'''

	if not isinstance(msg, str):
		return None
	try:
		data = json.loads(msg)
	except ValueError:
		return None
	if not isinstance(data, dict):
		return None
	kind   = data.get('t')
	client = conn.client
	if kind == 'i':
		s = ARENA.snakes.get(client.sid)
		if s:
			a = data.get('a')
			if type(a) in (int, float) and -10 < a < 10:
				s.want = float(a)
			s.boost = data.get('b') is True or data.get('b') == 1
	elif kind == 'ping':
		c = data.get('c')
		return {'t': 'pong', 'c': c if type(c) in (int, float) and 0 <= c < 1e12 else 0}
	elif kind == 'v':
		w, h = data.get('w'), data.get('h')
		if type(w) is int and type(h) is int:
			client.view = (max(200, min(w, game.MAX_VIEW[0])), max(200, min(h, game.MAX_VIEW[1])))
	elif kind == 'watch': # observe mode: follow a snake (0 the leader), or stop with no id
		sid, z = data.get('id'), data.get('z')
		client.watch = sid if type(sid) is int else None
		client.wsent = None
		client.hold  = 0
		if type(z) in (int, float) and 0 < z < 100:
			client.wide = max(game.WATCH_ZOOM[0], min(z, game.WATCH_ZOOM[1]))
	elif kind == 'join':
		client.watch = None
		return join(conn, data)
	return None


@app.after_request
def headers(resp: Response) -> Response:
	'''Security headers on every response.'''

	host = request.host
	resp.headers['Content-Security-Policy'] = f"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' wss://{host} ws://{host}; font-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
	resp.headers['X-Content-Type-Options'] = 'nosniff'
	resp.headers['X-Frame-Options']        = 'DENY'
	resp.headers['Referrer-Policy']        = 'same-origin'
	if request.endpoint == 'static' and request.args.get('v') and resp.status_code in (200, 206, 304): # the page asks for a new ?v= after every deploy
		resp.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
	return resp


@app.get('/healthz')
def healthz():
	'''Answer ok when the app and its database respond. Tick timings only go to local requests (the Docker healthcheck, a shell on the host).'''

	with db() as conn:
		conn.execute('SELECT 1')
	conn.close()
	if request.remote_addr not in ('127.0.0.1', '::1') or request.headers.get('X-Forwarded-For'):
		return Response('ok\n', mimetype='text/plain')
	ms = sorted(STEP_MS) or [0]
	return jsonify(ok=True, tick=ARENA.tick, snakes=len(ARENA.snakes), clients=len(ARENA.clients), step_ms_avg=round(sum(ms) / len(ms), 2), step_ms_p99=round(ms[int(len(ms) * 0.99)], 2))


@app.get('/')
def index():
	'''The game page.'''

	url    = site_url()
	jsonld = {
		'@context'           : 'https://schema.org',
		'@type'              : ['VideoGame', 'WebApplication'],
		'name'               : 'Snake',
		'url'                : url,
		'alternateName'      : 'Multiplayer Snake',
		'description'        : 'A free real-time multiplayer snake game. Steer BYTE through one giant arena, eat glowing orbs to grow, boost to cut off other snakes, fight bosses and climb the live top 10.',
		'image'              : [f'{url}static/og.png?v=2', f'{url}static/icon-512.png'],
		'inLanguage'         : 'en',
		'browserRequirements': 'Requires JavaScript and WebSocket support',
		'featureList'        : ['Real-time multiplayer', 'Boss fights', 'Daily challenges', f'{len(progress.ACHIEVEMENTS)} achievements', f'{progress.LOOKS} unlockable looks', 'Leaderboards', 'Plays on phones and computers'],
		'applicationCategory': 'GameApplication',
		'operatingSystem'    : 'Any',
		'genre'              : ['Arcade', 'Multiplayer', 'Snake'],
		'gamePlatform'       : 'Web browser',
		'playMode'           : ['MultiPlayer'],
		'isAccessibleForFree': True,
		'offers'             : {'@type': 'Offer', 'price': '0', 'priceCurrency': 'USD'},
		'author'             : {'@type': 'Person', 'name': 'acidvegas', 'url': 'https://github.com/acidvegas'}
	}
	return render_template('index.html', v=CACHE_VERSION, url=url, jsonld=json.dumps(jsonld).replace('</', '<\\/'))


def init_db():
	'''Create the tables. The players table of the name-only preview is left as it was.'''

	os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
	with db() as conn:
		conn.execute('PRAGMA journal_mode=WAL')
		conn.execute('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT NOT NULL)') # with acid-arcade-db a mirror of its accounts
		conn.execute('CREATE TABLE IF NOT EXISTS stats (user_id INTEGER PRIMARY KEY, best INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0, longest_life INTEGER NOT NULL DEFAULT 0, orbs INTEGER NOT NULL DEFAULT 0, biggest_kill INTEGER NOT NULL DEFAULT 0, life_kills INTEGER NOT NULL DEFAULT 0, powerups INTEGER NOT NULL DEFAULT 0, life_powers INTEGER NOT NULL DEFAULT 0, top1 INTEGER NOT NULL DEFAULT 0, challenges INTEGER NOT NULL DEFAULT 0, look TEXT NOT NULL DEFAULT \'{}\', updated REAL NOT NULL DEFAULT 0)')
		conn.execute('CREATE TABLE IF NOT EXISTS challenges (user_id INTEGER NOT NULL, day TEXT NOT NULL, cid TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (user_id, day, cid))')
		conn.execute('CREATE INDEX IF NOT EXISTS stats_best ON stats (best DESC, updated)')
		cols = [r[1] for r in conn.execute('PRAGMA table_info(stats)')]
		for col in ('crown', 'traps', 'life_traps', 'multi_traps', 'days', 'streak', 'best_streak', *progress.FEATS): # crown: longest hold in seconds, traps: snakes fully surrounded, multi: most surrounded at once
			if col not in cols:
				conn.execute(f'ALTER TABLE stats ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0')
				if col == 'demons': # devil horns used to take 100 kills, whoever earned them that way keeps them
					conn.execute('UPDATE stats SET demons = 1 WHERE kills >= 100')
		if 'last_day' not in cols:
			conn.execute("ALTER TABLE stats ADD COLUMN last_day TEXT NOT NULL DEFAULT ''")
	conn.close()


def join(conn: Conn, data: dict) -> dict:
	'''Put a connection's player in the arena. Returns a message for the client when it can't.'''

	client = conn.client
	if client.sid in ARENA.snakes or time.monotonic() - conn.joined < JOIN_EVERY:
		return None
	conn.joined = time.monotonic()
	if client.sid:
		dead = ARENA.fallen.pop(client.sid, None) # a death the loop had not picked up yet
		client.nemesis = dead and dead.killer_id or client.nemesis
		client.sid = None
	alive = list(ARENA.snakes.values())
	if conn.uid and any(s.uid == conn.uid for s in alive):
		return {'t': 'busy', 'msg': 'you are already playing in another tab'}
	if sum(1 for s in alive if s.ip == conn.ip) >= IP_SNAKES:
		return {'t': 'busy', 'msg': 'too many snakes from your connection'}
	prof  = PROFILES.get(conn.uid) if conn.uid else None
	look  = progress.look_from(prof['choice'], prof['row']) if prof else None
	color = data.get('c') if data.get('c') in game.COLORS else None
	s     = ARENA.join(conn.name or guest_name(data.get('name')), conn.uid, color, look, conn.ip)
	if s:
		s.nemesis = client.nemesis
	client.sid   = s.id if s else None
	client.fresh = True
	return None if s else {'t': 'full'}


@app.get('/api/leaderboard')
def leaderboard():
	'''All time top signed in players by longest length, or by another of BOARDS with ?by=.'''

	by = BOARDS.get(request.args.get('by'), BOARDS['best'])
	with db() as conn:
		rows = conn.execute(f'SELECT u.username AS name, s.best, s.kills, s.crown, {by} AS value FROM stats s JOIN users u ON u.id = s.user_id WHERE {by} > 0 ORDER BY value DESC, s.updated ASC LIMIT 25').fetchall()
	conn.close()
	return jsonify([dict(r) for r in rows])


def keeper():
	'''Whoever keeps the accounts: acid-arcade-db when it is set up, otherwise this game's own database.'''

	return arcade if arcade.enabled() else accounts


def limited(kind: str, addr: str) -> bool:
	'''Count a request against a per address limit and return True if it is over the limit.

	:param kind: a key of LIMITS
	:param addr: the client address
	'''

	limit, window = LIMITS[kind]
	now = time.time()
	with HITS_LOCK:
		if len(HITS) > 20_000:
			for key in [k for k, times in HITS.items() if not times or now - times[-1] > LIMITS[k[0]][1]]:
				del HITS[key]
		times = [t for t in HITS.get((kind, addr), []) if now - t < window]
		over  = len(times) >= limit
		if not over:
			times.append(now)
		HITS[(kind, addr)] = times
	return over


def load_profile(uid: int) -> dict:
	'''Read a player's stats row, chosen cosmetics and today's finished challenges (runs on a worker thread).

	:param uid: user id
	'''

	day = progress.today()
	with db() as conn:
		row  = conn.execute('SELECT * FROM stats WHERE user_id = ?', (uid,)).fetchone()
		done = {r[0] for r in conn.execute('SELECT cid FROM challenges WHERE user_id = ? AND day = ?', (uid, day))}
	conn.close()
	row = dict(row) if row else None
	return {'row': row, 'choice': json.loads(row['look']) if row else {}, 'day': day, 'done': done}


def load_secret() -> str:
	'''The session signing key, made on first run and readable only by this user.'''

	path = os.path.join(DATA_DIR, 'secret.key')
	if not os.path.exists(path):
		fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
		with os.fdopen(fd, 'w') as f:
			f.write(secrets.token_hex(32))
	os.chmod(path, 0o600) # also a key made before it was created private
	with open(path) as f:
		return f.read().strip()


@app.post('/api/look')
def look():
	'''Pick cosmetics: {skin, hat, trail, burst, item, paint} keys, each one unlocked or empty for the plain look. Used from the next life on.'''

	uid, _ = current_user()
	if not uid:
		return api_error('sign in to pick a look', 401)
	data = request.get_json(silent=True)
	if not isinstance(data, dict):
		return api_error('bad request')
	with db() as conn:
		row = conn.execute('SELECT * FROM stats WHERE user_id = ?', (uid,)).fetchone()
		have   = progress.unlocked(dict(row) if row else None)
		choice = {}
		for slot in progress.SLOTS:
			key = data.get(slot) or ''
			if key and key not in have:
				return api_error('that look is not unlocked yet', 403)
			if key:
				choice[slot] = key
		if row:
			conn.execute('UPDATE stats SET look = ? WHERE user_id = ?', (json.dumps(choice), uid))
	conn.close()
	if uid in PROFILES:
		PROFILES[uid]['choice'] = choice
	return jsonify(look=choice)


def raid_trigger():
	'''Operator switch: a file /tmp/raid-<kind> (cop, demon, bullworm or octopus) starts that raid now, /tmp/raid-<kind>-off ends it. Only
	reachable from inside the container (docker exec), never from the web. /tmp/ouroboros puts the train right behind its own tail, /tmp/blackhole opens the black hole, /tmp/party starts party mode.'''

	for kind in game.RAIDS:
		for on in (True, False):
			path = f'/tmp/raid-{kind}' + ('' if on else '-off')
			if os.path.exists(path):
				try:
					os.remove(path)
				except OSError:
					pass
				ARENA.raid(kind, on)
	if os.path.exists('/tmp/ouroboros'):
		try:
			os.remove('/tmp/ouroboros')
		except OSError:
			pass
		ARENA.lap()
	if os.path.exists('/tmp/blackhole'):
		try:
			os.remove('/tmp/blackhole')
		except OSError:
			pass
		if not ARENA.pit:
			ARENA.open_pit()
	if os.path.exists('/tmp/party'):
		try:
			os.remove('/tmp/party')
		except OSError:
			pass
		ARENA.throw_party(True)


def loop():
	'''Step the arena at a steady tick rate and wake the client greenlets.'''

	nxt = time.monotonic()
	while True:
		t = time.perf_counter()
		if ARENA.step() and ARENA.tick % game.TICK_RATE == 0:
			challenge_check()
			raid_trigger()
		STEP_MS.append((time.perf_counter() - t) * 1000)
		with TICK:
			TICK.notify_all()
		nxt += game.DT
		wait = nxt - time.monotonic()
		if wait < -0.5:
			nxt  = time.monotonic()
			wait = 0
		time.sleep(max(0, wait))


@app.get('/api/me')
def me():
	'''The signed in player's stats, unlocks, chosen look and today's challenges. Guests get the same lists, all locked.'''

	uid, name = current_user()
	row  = None
	done = set()
	day  = progress.today()
	if uid:
		with db() as conn:
			row  = conn.execute('SELECT * FROM stats WHERE user_id = ?', (uid,)).fetchone()
			done = {r[0] for r in conn.execute('SELECT cid FROM challenges WHERE user_id = ? AND day = ?', (uid, day))}
		conn.close()
		row = dict(row) if row else None
	have = progress.unlocked(row)
	return jsonify(
		user       = {'id': uid, 'name': name} if uid else None,
		stats      = public_stats(row) if row else None,
		achieved   = progress.achieved(row),
		look       = json.loads(row['look']) if row else {},
		unlocks    = [{'slot': slot, 'items': [{'key': k, 'label': label, 'need': need, 'have': k in have, 'at': progress.progress(row, check)} for k, label, need, check in progress.UNLOCKS[slot]]} for slot in progress.SLOTS],
		challenges = [{'id': cid, 'text': progress.CHALLENGES[cid][1], 'done': cid in done} for cid in progress.daily(day)],
		day        = day
	)


def mirror_user(uid: int, username: str):
	'''Create or update the local copy of an acid-arcade-db account name.

	:param uid: user id
	:param username: current account name
	'''

	with db() as conn:
		conn.execute('INSERT INTO users (id, username) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET username = excluded.username', (uid, username))
	conn.close()
	TAKEN[username.lower()] = (True, time.time() + TAKEN_TTL)


def name_taken(name: str) -> bool:
	'''True when a guest name is an account's name (any case), so guests can't pass as signed in players.

	:param name: the name a guest asked for
	'''

	key = name.lower()
	if any(s.uid and s.name.lower() == key for s in ARENA.snakes.values()):
		return True
	now    = time.time()
	cached = TAKEN.get(key)
	if cached and cached[1] > now:
		return cached[0]
	with db() as conn:
		known = conn.execute('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE', (name,)).fetchone() is not None
	conn.close()
	if not known and arcade.enabled():
		try:
			known = arcade.user(name) is not None
		except (arcade.ArcadeDown, arcade.ArcadeError):
			return False # don't cache a guess
	if len(TAKEN) > 5000:
		TAKEN.clear()
	TAKEN[key] = (known, now + TAKEN_TTL)
	return known


def note(uid: int, text: str):
	'''Queue a message for a signed in player's websocket.'''

	notes = NOTES.setdefault(uid, [])
	if len(notes) < 20:
		notes.append(text)


def note_unlocks(uid: int, row: dict):
	'''Tell a player about achievements and cosmetics their new stats row earned, and keep their cached profile current.'''

	prof = PROFILES.get(uid)
	if prof is None:
		return
	old   = prof['row']
	fresh = progress.unlocked(row) - progress.unlocked(old)
	prof['row'] = row
	for now, before in zip(progress.achieved(row), progress.achieved(old)):
		if now['have'] and not before['have']:
			note(uid, f'achievement: {now["name"]}')
	for slot in progress.SLOTS:
		for key, label, _, _ in progress.UNLOCKS[slot]:
			if key in fresh:
				note(uid, f'unlocked the {label} {progress.SLOT_WORDS.get(slot, slot)}')


def off_loop(work, *args):
	'''Run something slow, like hashing a password, on a worker thread so the arena keeps its pace.'''

	def run() -> tuple: # a refusal is carried back by hand, the thread pool would log it as a crash
		try:
			return work(*args), None
		except arcade.ArcadeError as e:
			return None, e

	reply, refused = gevent.get_hub().threadpool.apply(run)
	if refused:
		raise refused
	return reply


def on_death(s: game.Snake):
	'''Called from the tick when a player's snake is gone: hand a signed in player's life to a greenlet so the database never holds up the arena.'''

	if s.uid:
		life = {'ref': f'life-{s.id}-{int(s.born * 1000)}', 'best': s.best, 'kills': s.kills, 'life': s.age(), 'eaten': int(s.eaten), 'big_kill': s.big_kill, 'powers': s.powers, 'top1': 1 if s.rank1 else 0, 'died': 0 if s.left else 1, 'crown': s.crown_best, 'traps': s.traps, 'multi': s.multi, 'end': int(s.score), 'feats': dict(s.feats, wanted=s.stars)}
		life['feats'].update(progress.life_feats(life, time.time()), sprints=int(s.fast))
		gevent.spawn(after_life, s.uid, s.ip, life)


def origin_ok(allow_missing: bool = False) -> bool:
	'''True when a request comes from a page on this site (Origin, or Referer when a browser leaves Origin out).

	:param allow_missing: let requests with neither header through (websockets from non-browser clients, which carry no victim's cookies)
	'''

	origin = request.headers.get('Origin') or request.headers.get('Referer')
	if not origin:
		return allow_missing
	return urlsplit(origin).netloc == request.host


@app.get('/api/player')
def player():
	'''Anyone's stats and achievements by account name, for the leaderboards.'''

	with db() as conn:
		row = conn.execute('SELECT u.username, s.* FROM stats s JOIN users u ON u.id = s.user_id WHERE u.username = ? COLLATE NOCASE', (request.args.get('name', ''),)).fetchone()
	conn.close()
	if not row:
		return api_error('no such player', 404)
	row = dict(row)
	return jsonify(name=row['username'], stats=public_stats(row), achieved=progress.achieved(row))


def public_stats(row: dict) -> dict:
	'''A stats row as the pages show it.'''

	return {k: row[k] for k in STATS_KEYS} | {'bosses': progress.bosses(row)}


def record(uid: int, life: dict):
	'''Add a finished life to a player's stats (runs on a worker thread). Returns (old personal best, best of everyone else, new stats row), or None for an account that is gone.

	:param uid: user id
	:param life: the life as made by on_death
	'''

	conn = db()
	try:
		conn.execute('BEGIN IMMEDIATE')
		if not conn.execute('SELECT 1 FROM users WHERE id = ?', (uid,)).fetchone():
			conn.rollback()
			return None
		conn.execute('INSERT OR IGNORE INTO stats (user_id) VALUES (?)', (uid,))
		old = conn.execute('SELECT best FROM stats WHERE user_id = ?', (uid,)).fetchone()[0]
		top = conn.execute('SELECT COALESCE(MAX(best), 0) FROM stats WHERE user_id != ?', (uid,)).fetchone()[0]
		conn.execute('UPDATE stats SET best = MAX(best, ?), kills = kills + ?, deaths = deaths + ?, games = games + 1, longest_life = MAX(longest_life, ?), orbs = orbs + ?, biggest_kill = MAX(biggest_kill, ?), life_kills = MAX(life_kills, ?), powerups = powerups + ?, life_powers = MAX(life_powers, ?), top1 = top1 + ?, crown = MAX(crown, ?), traps = traps + ?, life_traps = MAX(life_traps, ?), multi_traps = MAX(multi_traps, ?), updated = ? WHERE user_id = ?', (life['best'], life['kills'], life['died'], life['life'], life['eaten'], life['big_kill'], life['kills'], life['powers'], life['powers'], life['top1'], life.get('crown', 0), life.get('traps', 0), life.get('traps', 0), life.get('multi', 0), time.time(), uid))
		feats = life.get('feats', {})
		day   = progress.today()
		last  = conn.execute('SELECT last_day FROM stats WHERE user_id = ?', (uid,)).fetchone()[0]
		if day != last: # the first life of a day, the streak goes on when yesterday had one too
			conn.execute('UPDATE stats SET days = days + 1, streak = CASE WHEN last_day = ? THEN streak + 1 ELSE 1 END, last_day = ? WHERE user_id = ?', (progress.yesterday(), day, uid))
			conn.execute('UPDATE stats SET best_streak = MAX(best_streak, streak) WHERE user_id = ?', (uid,))
		conn.execute(f'UPDATE stats SET {", ".join(f"{c} = MAX({c}, ?)" if c in progress.FEATS_MAX else f"{c} = {c} + ?" for c in progress.FEATS)} WHERE user_id = ?', (*(feats.get(c, 0) for c in progress.FEATS), uid))
		row = dict(conn.execute('SELECT * FROM stats WHERE user_id = ?', (uid,)).fetchone())
		conn.commit()
		return old, top, row
	finally:
		conn.close()


@app.get('/robots.txt')
def robots():
	'''Let crawlers in and point them at the sitemap.'''

	return Response(f'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /auth/\nDisallow: /ws\nSitemap: {site_url()}sitemap.xml\n', mimetype='text/plain')


@app.before_request
def same_origin():
	'''Refuse cross-site POSTs, so no other site can sign players in or out or change their look.'''

	if request.method == 'POST' and not origin_ok():
		return api_error('cross-site request refused', 403)


def save_challenge(uid: int, day: str, cid: str) -> dict:
	'''Store a completed challenge once and count it (runs on a worker thread). Returns the new stats row, or None if it was already stored or the account is gone.'''

	conn = db()
	try:
		conn.execute('BEGIN IMMEDIATE')
		if not conn.execute('SELECT 1 FROM users WHERE id = ?', (uid,)).fetchone():
			conn.rollback()
			return None
		if not conn.execute('INSERT OR IGNORE INTO challenges (user_id, day, cid, at) VALUES (?, ?, ?, ?)', (uid, day, cid, time.time())).rowcount:
			conn.rollback()
			return None
		conn.execute('INSERT OR IGNORE INTO stats (user_id) VALUES (?)', (uid,))
		conn.execute('UPDATE stats SET challenges = challenges + 1 WHERE user_id = ?', (uid,))
		row = dict(conn.execute('SELECT * FROM stats WHERE user_id = ?', (uid,)).fetchone())
		conn.commit()
		return row
	finally:
		conn.close()


def send(ws, data):
	'''Send one message, dropping a client that can't take it within SEND_TIMEOUT.'''

	with gevent.Timeout(SEND_TIMEOUT, ConnectionClosed):
		ws.send(data)


def signed_in(reply: dict, share: bool = True) -> Response:
	'''Start a session here from a login, signup or shared cookie reply.

	:param share: with acid-arcade-db, also set the shared cookie so the other sites of the domain are signed in too
	'''

	mirror_user(reply['user_id'], reply['username'])
	session.clear()
	session.permanent = True
	session.update(t=reply['token'], uid=reply['user_id'], name=reply['username'])
	resp = jsonify(user={'id': reply['user_id'], 'name': reply['username']}, arcade=arcade.public_url(request.host) if arcade.enabled() else '')
	if share and arcade.enabled():
		arcade.set_cookie(resp, request.host, reply['token'])
	return resp


def site_url() -> str:
	'''The site's root URL with a trailing slash: SNAKE_PUBLIC_URL when set, otherwise the request host.'''

	return f'{PUBLIC_URL}/' if PUBLIC_URL else request.url_root


@app.get('/sitemap.xml')
def sitemap():
	'''The home page, the only page worth indexing.'''

	return Response(f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>{site_url()}</loc><lastmod>{BUILT}</lastmod><image:image><image:loc>{site_url()}static/og.png?v=2</image:loc></image:image></url></urlset>\n', mimetype='application/xml')


@sock.route('/ws')
def ws_route(ws):
	'''One player's connection: inputs in, culled delta frames out every tick.'''

	ip = request.remote_addr
	if not origin_ok(allow_missing=True):
		ws.close(1008, 'cross-site connection refused')
		return
	if SOCKETS[ip] >= IP_SOCKETS or len(ARENA.clients) >= MAX_CLIENTS:
		ws.close(1013, 'too many connections')
		return
	SOCKETS[ip] += 1
	uid, name = current_user(update=False)
	conn      = Conn(ws, ip, uid, name)
	client    = conn.client
	ws.sock   = WholeFrames(ws.sock)
	try:
		if uid:
			ONLINE[uid] += 1
			if uid not in PROFILES:
				PROFILES[uid] = gevent.get_hub().threadpool.apply(load_profile, (uid,))
		ARENA.clients.add(client)
		last = -1
		while True:
			msg  = ws.receive(timeout=0)
			seen = 0
			while msg is not None and seen < 50:
				seen += 1
				now = time.monotonic()
				conn.tokens = min(MSG_BURST, conn.tokens + (now - conn.at) * MSG_RATE)
				conn.at     = now
				if conn.tokens < 1:
					conn.drops += 1
					if conn.drops > MAX_DROPS:
						ws.close(1008, 'too many messages')
						return
				else:
					conn.tokens -= 1
					reply = handle(conn, msg)
					if reply:
						send(ws, json.dumps(reply))
				msg = ws.receive(timeout=0)
			if client.sid and client.sid in ARENA.fallen:
				s = ARENA.fallen.pop(client.sid)
				send(ws, json.dumps({'t': 'dead', 'score': s.best, 'kills': s.kills, 'by': s.killer, 'life': s.age(), 'eaten': int(s.eaten), 'saved': bool(s.uid)}))
				client.nemesis = s.killer_id or client.nemesis
				client.sid  = None
				client.hold = ARENA.tick + game.TICK_RATE * 4
			if uid and NOTES.get(uid):
				for text in NOTES.pop(uid):
					send(ws, json.dumps({'t': 'note', 'msg': text}))
			if ARENA.tick != last: # a slow client just skips ticks, the next frame carries everything it missed
				last = ARENA.tick
				send(ws, ARENA.view(client))
			with TICK:
				TICK.wait(0.5)
	except ConnectionClosed:
		pass
	finally:
		ARENA.clients.discard(client)
		if client.sid:
			ARENA.leave(client.sid)
			ARENA.fallen.pop(client.sid, None)
		SOCKETS[ip] -= 1
		if SOCKETS[ip] <= 0:
			del SOCKETS[ip]
		if uid:
			ONLINE[uid] -= 1
			if ONLINE[uid] <= 0:
				del ONLINE[uid]
				PROFILES.pop(uid, None)
				NOTES.pop(uid, None)


os.makedirs(DATA_DIR, exist_ok=True)
app.secret_key        = load_secret()
app.session_interface = Sessions()
init_db()
accounts.init(DB_PATH)
ARENA   = game.Arena(on_death=on_death)
TICK    = threading.Condition()
STEP_MS = collections.deque(maxlen=1000) # recent tick times, for /healthz
if BACKGROUND:
	threading.Thread(target=loop, daemon=True).start()
if BACKGROUND and arcade.enabled():
	threading.Thread(target=arcade_poll, daemon=True).start()
	threading.Thread(target=arcade_presence, daemon=True).start()



if __name__ == '__main__':
	app.run(host=os.environ.get('SNAKE_HOST', '127.0.0.1'), port=int(os.environ.get('SNAKE_PORT', '8000')))
