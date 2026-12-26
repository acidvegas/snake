#!/usr/bin/env python3
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# snake/accounts.py

# Accounts kept in the game's own database, used when no acid-arcade-db is set up. login(), signup(), session() and the rest answer exactly like the
# ones in arcade.py and refuse with the same ArcadeError, so app.py can use either.

import hashlib
import math
import random
import re
import secrets
import sqlite3
import threading
import time

try:
	from werkzeug.security import check_password_hash, generate_password_hash
except ImportError:
	raise ImportError('missing werkzeug library (pip install werkzeug)')

from arcade import ArcadeError


CAPTCHA_TTL    = 300
CAPTCHA_MAX    = 5000 # captchas kept at once, the oldest are dropped past this
CAPTCHAS       = {}   # captcha id -> (answer, expires at)
CAPTCHA_CHARS  = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' # no I/O/0/1
CAPTCHA_COLORS = ['#ff5c8a', '#ffb020', '#5ce065', '#3ec7ff', '#b16cff', '#ffe14d', '#ff6b4a', '#2fe0c0']
SESSION_TTL    = 30 * 24 * 60 * 60
USERNAME_RE    = re.compile(r'^[A-Za-z0-9_]{3,16}$')
PASSWORD_LEN   = (8, 128)
LIMITS         = {'login': (10, 900), 'signup': (5, 3600)} # kind -> (tries, seconds), failed logins are per account and address so a stranger only locks out themselves
TRIES          = {} # (kind, key) -> times of recent tries
LOCK           = threading.Lock()
NOBODY         = generate_password_hash(secrets.token_hex(16)) # checked for unknown names, so a login takes as long either way
DB_PATH        = ''  # set by init()

# Captcha glyphs as strokes on a 10 wide, 14 tall grid (y down). They are drawn as warped SVG paths, so the answer is never in the markup as text.
GLYPHS = {
	'A': [[(0, 14), (5, 0), (10, 14)], [(2, 8.5), (8, 8.5)]],
	'B': [[(0, 0), (0, 14), (6.5, 14), (9, 12.5), (9, 9), (6.5, 7), (0, 7)], [(0, 0), (6, 0), (8.5, 1.5), (8.5, 5), (6, 7)]],
	'C': [[(9.5, 2), (7.5, 0), (3, 0), (0.5, 2.5), (0, 7), (0.5, 11.5), (3, 14), (7.5, 14), (9.5, 12)]],
	'D': [[(0, 0), (0, 14), (5, 14), (8.5, 11.5), (10, 7), (8.5, 2.5), (5, 0), (0, 0)]],
	'E': [[(10, 0), (0, 0), (0, 14), (10, 14)], [(0, 7), (7, 7)]],
	'F': [[(10, 0), (0, 0), (0, 14)], [(0, 7), (7, 7)]],
	'G': [[(9.5, 2), (7.5, 0), (3, 0), (0.5, 2.5), (0, 7), (0.5, 11.5), (3, 14), (7.5, 14), (10, 12), (10, 8), (6, 8)]],
	'H': [[(0, 0), (0, 14)], [(10, 0), (10, 14)], [(0, 7), (10, 7)]],
	'J': [[(10, 0), (10, 10.5), (8, 14), (3, 14), (0, 11)]],
	'K': [[(0, 0), (0, 14)], [(10, 0), (0, 8)], [(3, 6), (10, 14)]],
	'L': [[(0, 0), (0, 14), (10, 14)]],
	'M': [[(0, 14), (0, 0), (5, 8), (10, 0), (10, 14)]],
	'N': [[(0, 14), (0, 0), (10, 14), (10, 0)]],
	'P': [[(0, 14), (0, 0), (7, 0), (10, 2), (10, 5.5), (7, 7.5), (0, 7.5)]],
	'Q': [[(5, 0), (1.5, 1.5), (0, 7), (1.5, 12.5), (5, 14), (8.5, 12.5), (10, 7), (8.5, 1.5), (5, 0)], [(6, 10), (10, 14.5)]],
	'R': [[(0, 14), (0, 0), (7, 0), (10, 2), (10, 5.5), (7, 7.5), (0, 7.5)], [(5, 7.5), (10, 14)]],
	'S': [[(9.5, 2), (7, 0), (3, 0), (0.5, 2), (0.5, 5), (3, 6.8), (7, 7.2), (9.5, 9), (9.5, 12), (7, 14), (3, 14), (0.5, 12)]],
	'T': [[(0, 0), (10, 0)], [(5, 0), (5, 14)]],
	'U': [[(0, 0), (0, 10.5), (2, 14), (8, 14), (10, 10.5), (10, 0)]],
	'V': [[(0, 0), (5, 14), (10, 0)]],
	'W': [[(0, 0), (2.5, 14), (5, 6), (7.5, 14), (10, 0)]],
	'X': [[(0, 0), (10, 14)], [(10, 0), (0, 14)]],
	'Y': [[(0, 0), (5, 7), (10, 0)], [(5, 7), (5, 14)]],
	'Z': [[(0, 0), (10, 0), (0, 14), (10, 14)]],
	'2': [[(0.5, 3), (2.5, 0.3), (7, 0.3), (9.5, 2.5), (9.5, 5), (0, 14), (10, 14)]],
	'3': [[(0.5, 1.5), (3, 0), (7, 0), (9.5, 2), (9.5, 5), (7, 7), (4, 7)], [(7, 7), (9.8, 9), (9.8, 12), (7, 14), (3, 14), (0.5, 12.5)]],
	'4': [[(7.5, 14), (7.5, 0), (0, 10), (10, 10)]],
	'5': [[(9.5, 0), (1, 0), (0.5, 6), (4, 5.5), (7.5, 6), (10, 8.5), (10, 11.5), (7.5, 14), (3, 14), (0.5, 12.5)]],
	'6': [[(9, 1), (6.5, 0), (3, 0), (0.5, 3), (0, 8), (0.5, 12), (3, 14), (7, 14), (9.8, 12), (9.8, 9), (7, 7), (3, 7), (0.3, 9)]],
	'7': [[(0, 0), (10, 0), (4, 14)]],
	'8': [[(5, 7), (1.5, 5.5), (1, 2.5), (3, 0), (7, 0), (9, 2.5), (8.5, 5.5), (5, 7), (1, 9), (0.5, 12), (3, 14), (7, 14), (9.5, 12), (9, 9), (5, 7)]],
	'9': [[(9.7, 5), (7, 7), (3, 7), (0.3, 5), (0.3, 2), (3, 0), (7, 0), (9.7, 2), (10, 6), (9.5, 11), (7, 14), (3.5, 14), (1, 13)]],
}


def captcha() -> dict:
	'''Return a new captcha: {captcha_id, svg}.'''

	cid  = secrets.token_urlsafe(12)
	text = ''.join(secrets.choice(CAPTCHA_CHARS) for _ in range(5))
	now  = time.time()
	with LOCK:
		for k in [k for k, (_, exp) in CAPTCHAS.items() if exp < now] + list(CAPTCHAS)[:max(0, len(CAPTCHAS) - CAPTCHA_MAX + 1)]:
			CAPTCHAS.pop(k, None)
		CAPTCHAS[cid] = (text, now + CAPTCHA_TTL)
	return {'captcha_id': cid, 'svg': draw_captcha(text)}


def captcha_ok(cid: str, answer: str) -> bool:
	'''Check a captcha answer. Each captcha can only be tried once.'''

	with LOCK:
		rec = CAPTCHAS.pop(cid, None)
	return bool(rec) and time.time() < rec[1] and answer.strip().upper() == rec[0]


def connect() -> sqlite3.Connection:
	'''Open the database.'''

	conn = sqlite3.connect(DB_PATH, timeout=5)
	conn.row_factory = sqlite3.Row
	return conn


def draw_captcha(text: str) -> str:
	'''Render captcha text as a noisy SVG. Each character is drawn from GLYPHS as jittered, rotated path strokes in a random order, so there is no text to read out of the markup.'''

	w, h  = 220, 80
	parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">', f'<rect width="{w}" height="{h}" fill="#1a1a28" rx="8"/>']
	for _ in range(8):
		parts.append(f'<line x1="{random.randint(0, w)}" y1="{random.randint(0, h)}" x2="{random.randint(0, w)}" y2="{random.randint(0, h)}" stroke="{random.choice(CAPTCHA_COLORS)}" stroke-opacity="0.18" stroke-width="1.5"/>')
	for _ in range(40):
		parts.append(f'<circle cx="{random.randint(0, w)}" cy="{random.randint(0, h)}" r="{random.uniform(0.6, 1.8):.1f}" fill="{random.choice(CAPTCHA_COLORS)}" fill-opacity="0.4"/>')
	strokes = []
	slot    = (w - 30) / len(text)
	for i, ch in enumerate(text):
		cx, cy = 15 + slot * (i + 0.5) + random.uniform(-3, 3), h / 2 + random.uniform(-5, 5)
		scale  = random.uniform(2.2, 2.7)
		turn   = math.radians(random.uniform(-22, 22))
		lean   = random.uniform(-0.25, 0.25)
		color  = random.choice(CAPTCHA_COLORS)
		width  = random.uniform(2.6, 3.6)
		for line in GLYPHS[ch]:
			pts = []
			for x, y in line:
				x, y = (x - 5 + random.uniform(-0.6, 0.6) + lean * (y - 7)) * scale, (y - 7 + random.uniform(-0.6, 0.6)) * scale
				pts.append((cx + x * math.cos(turn) - y * math.sin(turn), cy + x * math.sin(turn) + y * math.cos(turn)))
			strokes.append((pts, color, width))
	for _ in range(6): # decoy strokes in the same colors and widths, so stroke style alone can't separate them from the letters
		x, y = random.uniform(0, w), random.uniform(10, h - 10)
		pts  = [(x, y)]
		for _ in range(random.randint(1, 3)):
			x, y = x + random.uniform(-22, 22), y + random.uniform(-16, 16)
			pts.append((x, y))
		strokes.append((pts, random.choice(CAPTCHA_COLORS), random.uniform(1.4, 3.0)))
	random.shuffle(strokes)
	for pts, color, width in strokes:
		d = 'M' + ' L'.join(f'{x:.1f} {y:.1f}' for x, y in pts)
		parts.append(f'<path d="{d}" stroke="{color}" stroke-width="{width:.1f}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>')
	pts = ' '.join(f'{x},{h / 2 + random.uniform(-18, 18):.1f}' for x in range(0, w + 1, 12))
	parts.append(f'<polyline points="{pts}" stroke="{random.choice(CAPTCHA_COLORS)}" stroke-opacity="0.5" stroke-width="2" fill="none"/></svg>')
	return ''.join(parts)


def init(path: str):
	'''Create the account tables. Names are in the users table of app.py.

	:param path: the SQLite database
	'''

	global DB_PATH
	DB_PATH = path
	conn = connect()
	with conn:
		conn.execute('CREATE TABLE IF NOT EXISTS accounts (user_id INTEGER PRIMARY KEY, password TEXT NOT NULL, created REAL NOT NULL)')
		conn.execute('CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires REAL NOT NULL)')
		conn.execute('DELETE FROM sessions WHERE expires < ?', (time.time(),))
	conn.close()


def login(username: str, password: str, ip: str) -> dict:
	'''Log in. Returns {token, user_id, username} or raises ArcadeError (429 after too many failures).

	:param ip: the player's address, used to limit failed logins
	'''

	key = f'{username.lower()} {ip}'
	if spent('login', key):
		raise ArcadeError('too many failed logins, wait 15 minutes', 429)
	conn = connect()
	row  = conn.execute('SELECT u.id, u.username, a.password FROM users u JOIN accounts a ON a.user_id = u.id WHERE u.username = ? COLLATE NOCASE', (username,)).fetchone()
	conn.close()
	if not check_password_hash(row['password'] if row else NOBODY, password) or not row:
		tried('login', key)
		raise ArcadeError('wrong username or password', 401)
	return start_session(row['id'], row['username'])


def logout(token: str):
	'''End a session.'''

	conn = connect()
	with conn:
		conn.execute('DELETE FROM sessions WHERE token = ?', (stored(token),))
	conn.close()


def session(token: str) -> dict:
	'''Return {user_id, username} for a session token, or None if it is not valid.'''

	conn = connect()
	row  = conn.execute('SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?', (stored(token or ''), time.time())).fetchone()
	conn.close()
	return {'user_id': row['id'], 'username': row['username']} if row else None


def signup(username: str, password: str, captcha_id: str, captcha_answer: str, ip: str) -> dict:
	'''Create an account. Returns {token, user_id, username} or raises ArcadeError (429 after too many from one address).

	:param ip: the player's address, used to limit new accounts
	'''

	if spent('signup', ip):
		raise ArcadeError('too many new accounts from your address, try again later', 429)
	if not captcha_ok(captcha_id, captcha_answer):
		raise ArcadeError('wrong captcha, try the new one', 400)
	if not USERNAME_RE.match(username):
		raise ArcadeError('usernames are 3-16 letters, numbers and _', 400)
	if not PASSWORD_LEN[0] <= len(password) <= PASSWORD_LEN[1]:
		raise ArcadeError(f'passwords are {PASSWORD_LEN[0]}-{PASSWORD_LEN[1]} characters', 400)
	hashed = generate_password_hash(password)
	conn   = connect()
	try:
		conn.execute('BEGIN IMMEDIATE')
		if conn.execute('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE', (username,)).fetchone():
			raise ArcadeError('that username is taken', 409)
		uid = conn.execute('INSERT INTO users (username) VALUES (?)', (username,)).lastrowid
		conn.execute('INSERT INTO accounts (user_id, password, created) VALUES (?, ?, ?)', (uid, hashed, time.time()))
		conn.commit()
	finally:
		conn.close() # an open transaction is rolled back
	tried('signup', ip)
	return start_session(uid, username)


def spent(kind: str, key: str) -> bool:
	'''Return True when a limit is used up. Also forgets tries that are too old to count.

	:param kind: a key of LIMITS
	:param key: whose tries they are
	'''

	now = time.time()
	with LOCK:
		for k in [k for k, times in TRIES.items() if now - times[-1] > LIMITS[k[0]][1]]:
			del TRIES[k]
		return sum(now - t < LIMITS[kind][1] for t in TRIES.get((kind, key), ())) >= LIMITS[kind][0]


def start_session(uid: int, username: str) -> dict:
	'''Open a session and return {token, user_id, username}.'''

	token = secrets.token_urlsafe(32)
	conn  = connect()
	with conn:
		conn.execute('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)', (stored(token), uid, time.time() + SESSION_TTL))
	conn.close()
	return {'token': token, 'user_id': uid, 'username': username}


def stored(token: str) -> str:
	'''The form a session token is kept in, so a copy of the database signs nobody in.'''

	return hashlib.sha256(token.encode()).hexdigest()


def tried(kind: str, key: str):
	'''Count a try against a limit.'''

	with LOCK:
		TRIES.setdefault((kind, key), []).append(time.time())


def user(username: str) -> dict:
	'''Return {user_id, username} for an account name, or None if there is no such account.'''

	conn = connect()
	row  = conn.execute('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE', (username or '',)).fetchone()
	conn.close()
	return {'user_id': row['id'], 'username': row['username']} if row else None
