#!/usr/bin/env python3
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# tests/test_app.py

import datetime
import json
import math
import os
import re
import sqlite3
import stat
import sys
import tempfile
import unittest

from unittest import mock

os.environ['SNAKE_LOOP']     = '0'
os.environ['SNAKE_PROXIES']  = '1'
os.environ['SNAKE_DATA_DIR'] = tempfile.mkdtemp(prefix='snake-test-')
os.environ.pop('ARCADE_URL', None)
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'snake'))

import accounts # noqa: E402 (needs the environment above)
import app # noqa: E402
import arcade # noqa: E402
import game # noqa: E402
import progress # noqa: E402


ORIGIN = {'Origin': 'http://localhost'}


def add_user(uid: int, name: str):
	'''Put an account in the local mirror.'''

	app.mirror_user(uid, name)


class FakeWS:
	'''Stands in for a websocket in join tests.'''

	def __init__(self):
		self.sent = []


def conn(ip: str = '10.0.0.1', uid: int = None, name: str = None) -> app.Conn:
	'''A connection as the websocket route makes it.'''

	return app.Conn(FakeWS(), ip, uid, name)


class TestHeaders(unittest.TestCase):
	def setUp(self):
		self.client = app.app.test_client()

	def test_security_headers(self):
		r   = self.client.get('/')
		csp = r.headers['Content-Security-Policy']
		self.assertIn("script-src 'self'", csp)
		self.assertIn("frame-ancestors 'none'", csp)
		self.assertNotIn('unsafe-inline', csp)
		self.assertEqual(r.headers['X-Content-Type-Options'], 'nosniff')
		self.assertEqual(r.headers['X-Frame-Options'], 'DENY')
		self.assertEqual(r.headers['Referrer-Policy'], 'same-origin')

	def test_no_inline_script(self):
		html = self.client.get('/').get_data(as_text=True)
		for chunk in html.split('<script')[1:]:
			self.assertTrue('src=' in chunk.split('>')[0] or 'application/ld+json' in chunk.split('>')[0], chunk[:80])

	def test_seo_files(self):
		self.assertIn(b'Sitemap:', self.client.get('/robots.txt').data)
		self.assertIn(b'<urlset', self.client.get('/sitemap.xml').data)
		self.assertEqual(self.client.get('/favicon.ico').status_code, 200)
		self.assertEqual(self.client.get('/static/manifest.webmanifest').status_code, 200)
		self.assertRegex(self.client.get('/sitemap.xml').get_data(as_text=True), r'<lastmod>\d{4}-\d\d-\d\d</lastmod>')
		for icon in json.loads(self.client.get('/static/manifest.webmanifest').data)['icons']:
			self.assertEqual(self.client.get('/static/' + icon['src']).status_code, 200)
		html = self.client.get('/').get_data(as_text=True)
		self.assertLessEqual(len(re.search(r'<title>(.*?)</title>', html)[1]), 65)
		self.assertLessEqual(len(re.search(r'name="description" content="([^"]*)', html)[1]), 160)
		self.assertEqual(json.loads(re.search(r'ld\+json">(.*?)</script>', html)[1])['name'], 'Snake')

	def test_versioned_files_are_kept(self):
		self.assertIn('immutable', self.client.get('/static/game.js?v=1').headers['Cache-Control'])
		self.assertNotIn('immutable', self.client.get('/static/game.js').headers['Cache-Control'])
		self.assertNotIn('immutable', self.client.get('/static/missing.js?v=1').headers.get('Cache-Control', ''))

	def test_healthz_hides_timings(self):
		r = self.client.get('/healthz', headers={'X-Forwarded-For': '203.0.113.9'})
		self.assertEqual(r.data, b'ok\n')
		r = self.client.get('/healthz', environ_base={'REMOTE_ADDR': '127.0.0.1'})
		self.assertIn('step_ms_avg', r.get_json())

	def test_secret_key_private(self):
		mode = os.stat(os.path.join(app.DATA_DIR, 'secret.key')).st_mode
		self.assertEqual(stat.S_IMODE(mode), 0o600)


class TestCsrf(unittest.TestCase):
	def setUp(self):
		self.client = app.app.test_client()

	def test_post_needs_same_origin(self):
		self.assertEqual(self.client.post('/api/look', json={}).status_code, 403)
		self.assertEqual(self.client.post('/api/look', json={}, headers={'Origin': 'https://evil.example'}).status_code, 403)
		self.assertEqual(self.client.post('/api/look', json={}, headers={'Referer': 'https://evil.example/x'}).status_code, 403)
		self.assertEqual(self.client.post('/api/look', json={}, headers=ORIGIN).status_code, 401) # same site, just not signed in

	def test_old_name_login_is_gone(self):
		self.assertEqual(self.client.post('/api/login', json={'name': 'acidvegas'}, headers=ORIGIN).status_code, 404)


class TestStandalone(unittest.TestCase):
	def setUp(self):
		self.client = app.app.test_client()

		accounts.TRIES.clear()
		app.HITS.clear()
		app.SESSIONS.clear()
		calls = mock.patch.object(arcade, 'call', side_effect=AssertionError('asked acid-arcade-db')) # nothing here may need it
		calls.start()
		self.addCleanup(calls.stop)

	def signup(self, name: str, password: str = 'hunter22!', answer: str = None, client=None):
		'''Sign up over the API, solving the captcha unless told what to answer.'''

		cid = (client or self.client).get('/auth/captcha').get_json()['captcha_id']
		return (client or self.client).post('/auth/signup', json={'username': name, 'password': password, 'captcha_id': cid, 'captcha': answer or accounts.CAPTCHAS[cid][0].lower()}, headers=ORIGIN)

	def login(self, name: str, password: str = 'hunter22!', client=None):
		return (client or app.app.test_client()).post('/auth/login', json={'username': name, 'password': password}, headers=ORIGIN)

	def test_sign_up_out_and_in(self):
		self.assertEqual(self.client.get('/auth/me').get_json(), {'user': None, 'arcade': ''})
		r = self.signup('Local_1')
		self.assertEqual(r.get_json()['user']['name'], 'Local_1')
		self.assertFalse(any(c.startswith('arcade_sso') for c in r.headers.getlist('Set-Cookie')))
		self.assertEqual(self.client.get('/auth/me').get_json()['user']['name'], 'Local_1')
		self.client.post('/auth/logout', headers=ORIGIN)
		self.assertIsNone(self.client.get('/auth/me').get_json()['user'])
		self.assertEqual(self.login('LOCAL_1').get_json()['user']['name'], 'Local_1') # any case, shown as signed up
		self.assertEqual(self.login('Local_1', 'wrong-one').status_code, 401)
		self.assertEqual(self.login('nobody_here').status_code, 401)

	def test_sign_out_ends_the_session_for_real(self):
		self.signup('Local_2')
		with self.client.session_transaction() as s:
			token = s['t']
		self.assertEqual(accounts.session(token)['username'], 'Local_2')
		self.client.post('/auth/logout', headers=ORIGIN)
		self.assertIsNone(accounts.session(token))

	def test_sign_up_is_checked(self):
		self.signup('Local_3')
		self.assertEqual(self.signup('local_3').status_code, 409)
		self.assertEqual(self.signup('Local_4', answer='nope!').status_code, 400)
		self.assertEqual(self.signup('Local_4', 'short').status_code, 400)
		for name in ('ab', 'x' * 17, 'has space', '<b>hey</b>'):
			self.assertEqual(self.signup(name).status_code, 400, name)
		cid = self.client.get('/auth/captcha').get_json()['captcha_id']
		self.assertTrue(accounts.captcha_ok(cid, accounts.CAPTCHAS[cid][0]))
		self.assertFalse(accounts.captcha_ok(cid, 'ABCDE')) # once only

	def test_captcha_does_not_spell_itself_out(self):
		j = self.client.get('/auth/captcha').get_json()
		self.assertNotIn('<text', j['svg'])
		self.assertNotIn(accounts.CAPTCHAS[j['captcha_id']][0], j['svg'])

	def test_failed_logins_are_limited(self):
		self.signup('Local_5')
		for _ in range(accounts.LIMITS['login'][0]):
			with self.assertRaises(arcade.ArcadeError):
				accounts.login('Local_5', 'wrong-one', '10.1.1.1')
		with self.assertRaises(arcade.ArcadeError) as e: # even with the right password now
			accounts.login('Local_5', 'hunter22!', '10.1.1.1')
		self.assertEqual(e.exception.status, 429)
		self.assertEqual(accounts.login('Local_5', 'hunter22!', '10.1.1.2')['username'], 'Local_5') # the owner is not locked out

	def test_new_accounts_are_limited(self):
		got = [self.signup(f'Many_{i}').status_code for i in range(accounts.LIMITS['signup'][0] + 1)]
		self.assertEqual(got, [200] * accounts.LIMITS['signup'][0] + [429])

	def test_nothing_secret_is_stored(self):
		self.signup('Local_6', 'correct horse battery')
		with self.client.session_transaction() as s:
			token = s['t']
		with sqlite3.connect(app.DB_PATH) as c:
			dump = '\n'.join(c.iterdump())
		self.assertNotIn('correct horse battery', dump)
		self.assertNotIn(token, dump)

	def test_stats_and_looks_work(self):
		uid = self.signup('Local_7').get_json()['user']['id']
		app.after_life(uid, '10.0.0.1', {'ref': 'x', 'best': 350, 'kills': 0, 'died': 1, 'life': 10, 'eaten': 5, 'big_kill': 0, 'powers': 0, 'top1': 0})
		self.assertEqual(self.client.post('/api/look', json={'skin': 'stripes'}, headers=ORIGIN).get_json()['look'], {'skin': 'stripes'})
		self.assertEqual(self.client.get('/api/me').get_json()['stats']['best'], 350)
		self.assertIn('Local_7', [r['name'] for r in self.client.get('/api/leaderboard').get_json()])
		app.TAKEN.clear()
		self.assertTrue(app.name_taken('local_7')) # guests can't pass as a player

	def test_me_for_guests(self):
		j = self.client.get('/api/me').get_json()
		self.assertIsNone(j['user'])
		self.assertEqual(len(j['challenges']), 3)
		self.assertEqual([g['slot'] for g in j['unlocks']], list(progress.SLOTS))
		self.assertFalse(any(u['have'] for g in j['unlocks'] for u in g['items']))


class TestArcadeAuth(unittest.TestCase):
	def setUp(self):
		self.client = app.app.test_client()
		self.patch  = mock.patch.object(arcade, 'ARCADE_URL', 'http://arcade.invalid')
		self.patch.start()
		app.SESSIONS.clear()

	def tearDown(self):
		self.patch.stop()

	def login(self, uid: int = 501, name: str = 'tester', secure: bool = False):
		reply = {'token': f'tok{uid}', 'user_id': uid, 'username': name}
		with mock.patch.object(arcade, 'login', return_value=reply):
			return self.client.post('/auth/login', json={'username': name, 'password': 'pw'}, headers=ORIGIN, base_url='https://localhost' if secure else 'http://localhost')

	def test_login_cookie_flags(self):
		r       = self.login()
		cookies = [c for c in r.headers.getlist('Set-Cookie') if c.startswith('snake_session=')]
		self.assertEqual(len(cookies), 1)
		self.assertIn('HttpOnly', cookies[0])
		self.assertIn('SameSite=Lax', cookies[0])
		self.assertNotIn('Secure', cookies[0]) # plain http preview
		r = self.login(secure=True)
		self.assertIn('Secure', [c for c in r.headers.getlist('Set-Cookie') if c.startswith('snake_session=')][0])

	def test_session_checked_with_arcade(self):
		self.login()
		with mock.patch.object(arcade, 'session', return_value={'user_id': 501, 'username': 'tester'}) as s:
			self.assertEqual(self.client.get('/auth/me').get_json()['user'], {'id': 501, 'name': 'tester'})
			s.assert_called_once_with('tok501')
		app.SESSIONS.clear()
		self.client.delete_cookie('arcade_sso')
		with mock.patch.object(arcade, 'session', return_value=None): # logged out everywhere
			self.assertIsNone(self.client.get('/auth/me').get_json()['user'])
		self.assertIsNone(self.client.get('/auth/me').get_json()['user']) # and the cookie was cleared

	def test_forged_cookie_rejected(self):
		self.client.set_cookie('snake_session', 'eyJ0IjoieCIsInVpZCI6MSwibmFtZSI6ImFjaWR2ZWdhcyJ9.fake.sig')
		self.assertIsNone(self.client.get('/auth/me').get_json()['user'])

	def test_logout(self):
		self.login()
		with mock.patch.object(arcade, 'logout') as lo:
			r = self.client.post('/auth/logout', headers=ORIGIN)
			lo.assert_called_once_with('tok501')
		self.assertTrue(any(c.startswith('arcade_sso=;') for c in r.headers.getlist('Set-Cookie')))
		self.assertIsNone(self.client.get('/auth/me').get_json()['user'])

	def test_login_input_checked(self):
		for body in ({}, {'username': ['x'], 'password': 'p'}, {'username': 'x' * 100, 'password': 'p'}, {'username': 'x', 'password': 5}):
			self.assertEqual(self.client.post('/auth/login', json=body, headers=ORIGIN).status_code, 400)

	def test_body_cap(self):
		r = self.client.post('/auth/login', data='x' * 20_000, headers=ORIGIN, content_type='application/json')
		self.assertEqual(r.status_code, 413)

	def test_arcade_down(self):
		with mock.patch.object(arcade, 'login', side_effect=arcade.ArcadeDown('x')):
			self.assertEqual(self.client.post('/auth/login', json={'username': 'a', 'password': 'b'}, headers=ORIGIN).status_code, 503)

	def test_look_only_unlocked(self):
		self.login(502, 'looker')
		app.SESSIONS['tok502'] = ({'user_id': 502, 'username': 'looker'}, 9e18)
		app.record(502, {'best': 350, 'kills': 0, 'died': 1, 'life': 10, 'eaten': 5, 'big_kill': 0, 'powers': 0, 'top1': 0})
		self.assertEqual(self.client.post('/api/look', json={'skin': 'stripes', 'hat': 'party'}, headers=ORIGIN).get_json()['look'], {'skin': 'stripes', 'hat': 'party'})
		self.assertEqual(self.client.post('/api/look', json={'skin': 'galaxy'}, headers=ORIGIN).status_code, 403)
		self.assertEqual(self.client.post('/api/look', json={'skin': 'nope'}, headers=ORIGIN).status_code, 403)
		self.assertEqual(self.client.post('/api/look', json=[1], headers=ORIGIN).status_code, 400)
		j = self.client.get('/api/me').get_json()
		self.assertEqual(j['look'], {'skin': 'stripes', 'hat': 'party'})
		self.assertEqual(j['stats']['best'], 350)


class TestSocketMessages(unittest.TestCase):
	def setUp(self):
		app.ARENA.snakes.clear()
		app.ARENA.fallen.clear()

	def test_bad_messages_ignored(self):
		c = conn()
		for msg in (b'\x00\x01', 'nope', '[1,2]', '"x"', '{"t": "i", "a": NaN}', '{"t": "v", "w": true, "h": 1e300}', '{}', '{"t": 5}'):
			self.assertIsNone(app.handle(c, msg))
		self.assertEqual(c.client.view, (1280, 800))

	def test_steering_bounds(self):
		c = conn()
		app.handle(c, json.dumps({'t': 'join'}))
		s = app.ARENA.snakes[c.client.sid]
		for a in ('1e309', '"1"', '1e5', 'null'):
			before = s.want
			app.handle(c, '{"t": "i", "a": %s, "b": "yes"}' % a)
			self.assertEqual(s.want, before)
			self.assertFalse(s.boost)
		app.handle(c, '{"t": "i", "a": 1.5, "b": 1}')
		self.assertEqual((s.want, s.boost), (1.5, True))
		self.assertTrue(math.isfinite(s.want))

	def test_ping_reply_is_built(self):
		self.assertEqual(app.handle(conn(), '{"t": "ping", "c": 12.5, "x": "<script>"}'), {'t': 'pong', 'c': 12.5})
		self.assertEqual(app.handle(conn(), '{"t": "ping", "c": "<b>"}'), {'t': 'pong', 'c': 0})

	def test_view_clamped(self):
		c = conn()
		app.handle(c, '{"t": "v", "w": 99999, "h": -5}')
		self.assertEqual(c.client.view, (game.MAX_VIEW[0], 200))

	def test_one_snake_per_user(self):
		a, b = conn('10.0.0.1', 7, 'solo'), conn('10.0.0.2', 7, 'solo')
		self.assertIsNone(app.handle(a, '{"t": "join"}'))
		self.assertEqual(app.handle(b, '{"t": "join"}')['t'], 'busy')
		self.assertEqual(app.ARENA.snakes[a.client.sid].name, 'solo')

	def test_snakes_per_address(self):
		conns = [conn('10.9.9.9') for _ in range(app.IP_SNAKES + 1)]
		replies = [app.handle(c, '{"t": "join"}') for c in conns]
		self.assertEqual(replies[:-1], [None] * app.IP_SNAKES)
		self.assertEqual(replies[-1]['t'], 'busy')

	def test_join_rate_and_fallen_cleanup(self):
		c = conn()
		app.handle(c, '{"t": "join"}')
		first = c.client.sid
		app.handle(c, '{"t": "join"}') # already alive
		self.assertEqual(c.client.sid, first)
		app.ARENA.kill(app.ARENA.snakes[first], None)
		self.assertIn(first, app.ARENA.fallen)
		app.handle(c, '{"t": "join"}') # too soon
		self.assertEqual(c.client.sid, first)
		c.joined = 0
		app.handle(c, '{"t": "join"}')
		self.assertNotEqual(c.client.sid, first)
		self.assertNotIn(first, app.ARENA.fallen) # no leak when a join races the death message

	def test_guest_names(self):
		add_user(900, 'RealPlayer')
		app.TAKEN.clear()
		self.assertNotEqual(app.guest_name('realplayer'), 'realplayer')
		self.assertNotEqual(app.guest_name('REALPLAYER'), 'REALPLAYER')
		self.assertEqual(app.guest_name('  someone_new '), 'someone_new')
		for bad in ('<img src=x onerror=alert(1)>', 'a', 'x' * 40, 'tab\there', 'ünïcode', None, 5, ['x']):
			name = app.guest_name(bad)
			self.assertRegex(name, app.NAME_RE)
		self.assertEqual(app.guest_name('x' * 40), app.guest_name('x' * 40)[:16]) # long names are cut, not trusted

	def test_guest_cannot_take_live_signed_in_name(self):
		app.TAKEN.clear()
		with mock.patch.object(arcade, 'ARCADE_URL', ''):
			c = conn('10.0.0.5', 77, 'livestar')
			app.handle(c, '{"t": "join"}')
			self.assertTrue(app.name_taken('LiveStar'))

	def test_arcade_lookup_for_guest_names(self):
		app.TAKEN.clear()
		with mock.patch.object(arcade, 'ARCADE_URL', 'http://arcade.invalid'), mock.patch.object(arcade, 'user', return_value={'user_id': 1, 'username': 'famous'}):
			self.assertTrue(app.name_taken('famous'))
		app.TAKEN.clear()
		with mock.patch.object(arcade, 'ARCADE_URL', 'http://arcade.invalid'), mock.patch.object(arcade, 'user', side_effect=arcade.ArcadeDown('x')):
			self.assertFalse(app.name_taken('unknown1'))
			self.assertNotIn('unknown1', app.TAKEN) # a guess is not cached


class TestRecords(unittest.TestCase):
	def test_record_needs_account(self):
		self.assertIsNone(app.record(123456, {'best': 10, 'kills': 0, 'died': 1, 'life': 1, 'eaten': 0, 'big_kill': 0, 'powers': 0, 'top1': 0}))

	def test_record_adds_up(self):
		add_user(601, 'adder')
		life = {'best': 120, 'kills': 2, 'died': 1, 'life': 30, 'eaten': 40, 'big_kill': 80, 'powers': 3, 'top1': 1}
		app.record(601, life)
		old, top, row = app.record(601, dict(life, best=90, kills=4))
		self.assertEqual(old, 120)
		self.assertEqual((row['best'], row['kills'], row['life_kills'], row['games'], row['powerups'], row['top1']), (120, 6, 4, 2, 6, 2))

	def test_challenge_once(self):
		add_user(602, 'chal')
		self.assertEqual(app.save_challenge(602, '2026-01-01', 'kill3')['challenges'], 1)
		self.assertIsNone(app.save_challenge(602, '2026-01-01', 'kill3'))
		self.assertIsNone(app.save_challenge(99999, '2026-01-01', 'kill3'))

	def test_delete_user(self):
		add_user(603, 'gone')
		app.record(603, {'best': 50, 'kills': 0, 'died': 1, 'life': 1, 'eaten': 0, 'big_kill': 0, 'powers': 0, 'top1': 0})
		app.delete_user(603)
		with sqlite3.connect(app.DB_PATH) as c:
			self.assertEqual(c.execute('SELECT COUNT(*) FROM stats WHERE user_id = 603').fetchone()[0], 0)
			self.assertEqual(c.execute('SELECT COUNT(*) FROM users WHERE id = 603').fetchone()[0], 0)

	def test_leaderboard_names_from_accounts(self):
		add_user(604, 'boardtop')
		app.record(604, {'best': 99_999, 'kills': 1, 'died': 1, 'life': 1, 'eaten': 0, 'big_kill': 0, 'powers': 0, 'top1': 0})
		rows = app.app.test_client().get('/api/leaderboard').get_json()
		self.assertEqual(rows[0], {'name': 'boardtop', 'best': 99_999, 'kills': 1, 'crown': 0, 'value': 99_999})

	def test_every_board_and_player_stats(self):
		add_user(605, 'allround')
		app.record(605, {'best': 50, 'kills': 70_000, 'died': 1, 'life': 80_000, 'eaten': 0, 'big_kill': 0, 'powers': 0, 'top1': 0, 'crown': 60_000, 'traps': 50_000, 'feats': {'demons': 20_000, 'octos': 20_000, 'cops': 5, 'voids': 1}})
		web = app.app.test_client()
		for by, value in (('kills', 70_000), ('traps', 50_000), ('bosses', 40_000), ('life', 80_000), ('crown', 60_000)):
			row = web.get(f'/api/leaderboard?by={by}').get_json()[0]
			self.assertEqual((row['name'], row['value']), ('allround', value))
		self.assertEqual(web.get('/api/leaderboard?by=look').get_json(), web.get('/api/leaderboard').get_json())
		j = web.get('/api/player?name=ALLROUND').get_json()
		self.assertEqual((j['name'], j['stats']['bosses']), ('allround', 40_000))
		self.assertTrue(next(a for a in j['achieved'] if a['name'] == 'ENTER THE VOID')['have'])
		self.assertEqual(web.get('/api/player?name=nobody_here').status_code, 404)


class TestChallenges(unittest.TestCase):
	def test_live_check_once(self):
		app.ARENA.snakes.clear()
		add_user(701, 'chaser')
		s = app.ARENA.join('chaser', 701)
		s.kills, s.best, s.powers, s.bigger, s.rank1, s.born = 9, 5000, 12, True, True, 0
		s.eaten, s.crown_best, s.big_kill, s.traps, s.feats = 5000, 60, 900, 2, {'cops': 2, 'portals': 3}
		day = progress.today()
		app.PROFILES[701] = {'row': None, 'choice': {}, 'day': day, 'done': set()}
		app.NOTES.pop(701, None)
		with mock.patch('gevent.spawn') as spawn:
			app.challenge_check()
			app.challenge_check() # a second pass finds nothing new
		self.assertEqual(sorted(c.args[3] for c in spawn.call_args_list), sorted(progress.daily(day)))
		self.assertEqual(len(app.NOTES[701]), 3)
		for cid in progress.daily(day):
			app.after_challenge(701, day, cid, '10.0.0.1')
		with sqlite3.connect(app.DB_PATH) as c:
			self.assertEqual(c.execute('SELECT challenges FROM stats WHERE user_id = 701').fetchone()[0], 3)

	def test_guests_have_no_challenges(self):
		app.ARENA.snakes.clear()
		s = app.ARENA.join('guest')
		s.kills = 50
		with mock.patch('gevent.spawn') as spawn:
			app.challenge_check()
		spawn.assert_not_called()


class TestProgress(unittest.TestCase):
	def test_daily(self):
		day = progress.daily('2026-12-19')
		self.assertEqual(day, progress.daily('2026-12-19'))
		self.assertEqual(len(day), 3)
		self.assertEqual(len({progress.CHALLENGES[c][0] for c in day}), 3)
		self.assertGreater(len({tuple(progress.daily(f'2026-12-{d:02d}')) for d in range(1, 29)}), 5)

	def test_met(self):
		s = game.Snake(1, 'x', game.COLORS[0], 0, 0, 0)
		s.kills, s.best, s.powers, s.bigger, s.rank1 = 9, 5000, 12, True, True
		s.eaten, s.crown_best, s.big_kill, s.traps, s.feats = 5000, 60, 900, 2, {'cops': 2, 'portals': 3}
		day = progress.daily('2026-12-19')
		self.assertEqual(set(progress.met(s, set(), '2026-12-19')) - {'live5', 'live10'}, set(day) - {'live5', 'live10'})
		self.assertEqual(progress.met(s, set(day), '2026-12-19'), [])

	def test_feats_are_saved_and_unlock(self):
		with app.db() as c:
			c.execute("INSERT OR IGNORE INTO users (id, username) VALUES (777, 'featster')")
		life = {'best': 50, 'kills': 1, 'died': 1, 'life': 1, 'eaten': 0, 'big_kill': 0, 'powers': 0, 'top1': 0}
		app.record(777, dict(life, feats={'demons': 1, 'cops': 3, 'wanted': 3}))
		row = app.record(777, dict(life, feats={'cops': 2, 'wanted': 2}))[2]
		self.assertEqual((row['demons'], row['cops'], row['wanted']), (1, 5, 3)) # counts add up, stars keep the best
		have = progress.unlocked(row)
		self.assertTrue({'horns', 'donut', 'handgun', 'stars'} <= have)
		self.assertNotIn('police', have)

	def test_look_from(self):
		row = {'best': 400, 'kills': 0, 'challenges': 0, 'games': 1, 'top1': 0, 'longest_life': 0, 'powerups': 0, 'life_kills': 0, 'biggest_kill': 0, 'orbs': 0, 'deaths': 0}
		self.assertEqual(progress.look_from({'skin': 'stripes', 'hat': 'party'}, row), [1, 1, 0, 0, 0, 0])
		self.assertEqual(progress.look_from({'paint': 'ember'}, row), [0, 0, 0, 0, 0, 1])
		self.assertIsNone(progress.look_from({'skin': 'galaxy', 'burst': 'fireworks'}, row))
		self.assertIsNone(progress.look_from('junk', row))
		self.assertIsNone(progress.look_from({'skin': 'stripes'}, None))


class TestLooks(unittest.TestCase):
	LIFE = {'best': 50, 'kills': 1, 'died': 1, 'life': 60, 'eaten': 5, 'big_kill': 0, 'powers': 1, 'top1': 0}

	def test_keys_are_unique(self):
		keys = [u[0] for items in progress.UNLOCKS.values() for u in items]
		self.assertEqual(len(keys), len(set(keys)))
		names = [a[2] for a in progress.ACHIEVEMENTS]
		self.assertEqual(len(names), len(set(names)))
		self.assertEqual(progress.LOOKS, len(keys))

	def test_client_draws_them_in_the_same_order(self):
		with open(os.path.join(os.path.dirname(app.__file__), 'static', 'game.js')) as f:
			js = f.read()
		def body(name, end):
			start = js.index(name)
			return js[start:js.index(end, start)]
		for slot, first, name, end, row in (
			('skin',  26, 'const SKINS = {',         '\n\t};', r'^\t\t(\w+): \{'),
			('hat',   19, 'const HATS = {',          '\n\t};', r'^\t\t(\w+): function'),
			('item',  18, 'const CARRY = {',         '\n\t};', r'^\t\t(\w+): function'),
			('trail', 10, 'const TRAIL_MORE = [',    '\n\t];', r"^\t\t\['(\w+)'"),
			('burst',  9, 'const BURST_MORE = [',    '\n\t];', r"^\t\t\['(\w+)'"),
			('paint',  0, 'const PAINTS = [null,',   '\n\t];', r"^\t\t\['(\w+)'")):
			self.assertEqual(re.findall(row, body(name, end), re.M), [u[0] for u in progress.UNLOCKS[slot][first:]], slot)

	def test_everything_can_be_earned(self):
		row = {c: 10 ** 9 for c in app.STATS_KEYS}
		self.assertEqual(len(progress.unlocked(row)), progress.LOOKS)
		self.assertTrue(all(a['have'] for a in progress.achieved(row)))
		self.assertEqual(progress.unlocked({}), set())
		self.assertFalse(any(a['have'] for a in progress.achieved(None)))

	def test_secrets_stay_secret(self):
		got = {a['name']: a for a in progress.achieved({'nice': 1})}
		self.assertTrue(got['Nice.']['have'])
		self.assertNotIn('L33T', got)
		self.assertNotIn('1337', json.dumps(progress.achieved({})))

	def test_progress_is_shown(self):
		got = next(a for a in progress.achieved({'kills': 30}) if a['name'] == 'Exterminator')
		self.assertEqual((got['have'], got['at']), (False, [30, 50, False]))
		self.assertIsNone(next(a for a in progress.achieved({'kills': 50}) if a['name'] == 'Exterminator')['at'])

	def test_life_feats(self):
		life = dict(self.LIFE, best=1500, kills=0, powers=0, life=5, end=69)
		got  = progress.life_feats(life, 1_792_000_000)
		self.assertEqual((got['pacifist'], got['purist'], got['splats'], got['nice'], got['blazed'], got['playtime']), (1500, 1500, 1, 1, 0, 5))
		self.assertNotIn('pacifist', progress.life_feats(self.LIFE, 0))
		day = lambda *d: datetime.datetime(*d, tzinfo=datetime.UTC).timestamp()
		self.assertEqual(progress.life_feats(self.LIFE, day(2026, 10, 31))['spooky'], 1)
		self.assertEqual(progress.life_feats(self.LIFE, day(2026, 12, 25))['jolly'], 1)
		self.assertEqual(progress.life_feats(self.LIFE, day(2026, 11, 13))['fridays'], 1)
		self.assertEqual(progress.life_feats(self.LIFE, day(2026, 11, 14))['fridays'], 0)

	def test_best_life_feats_keep_the_most(self):
		add_user(881, 'pacer')
		app.record(881, dict(self.LIFE, feats={'pacifist': 900, 'playtime': 60}))
		row = app.record(881, dict(self.LIFE, feats={'pacifist': 300, 'playtime': 60}))[2]
		self.assertEqual((row['pacifist'], row['playtime']), (900, 120))

	def test_day_streaks(self):
		add_user(882, 'daily')
		def play(day, before):
			with mock.patch('progress.today', return_value=day), mock.patch('progress.yesterday', return_value=before):
				row = app.record(882, dict(self.LIFE))[2]
			return row['days'], row['streak'], row['best_streak']
		self.assertEqual(play('2026-01-01', '2025-12-31'), (1, 1, 1))
		self.assertEqual(play('2026-01-01', '2025-12-31'), (1, 1, 1)) # the same day counts once
		self.assertEqual(play('2026-01-02', '2026-01-01'), (2, 2, 2))
		self.assertEqual(play('2026-01-05', '2026-01-04'), (3, 1, 2)) # a missed day starts over

	def test_new_feats_are_counted(self):
		a = game.Arena()
		me, other = a.join('me'), a.join('other')
		me.score, other.score = 20.0, 400.0
		a.kill(other, me)
		self.assertEqual((me.feats['players'], me.feats['giants']), (1, 1))
		a.crown_by, a.crown_pos = None, (me.x, me.y)
		a.eat(me)
		self.assertEqual(me.feats['crowns'], 1)

	def test_notes_for_achievements(self):
		app.PROFILES[883] = {'row': {'kills': 49}, 'choice': {}, 'day': '', 'done': set()}
		app.NOTES.pop(883, None)
		app.note_unlocks(883, {'kills': 50})
		self.assertIn('achievement: Exterminator', app.NOTES[883])
		self.assertIn('unlocked the Flaming skin', app.NOTES[883])
		app.PROFILES.pop(883)


class TestGame(unittest.TestCase):
	def test_kill_tracking(self):
		a      = game.Arena()
		big    = a.join('big')
		small  = a.join('small', look=[0, 0, 0, 2])
		small.score, big.score = 5.0, 500.0
		a.kill(big, small)
		self.assertTrue(small.bigger)
		self.assertEqual(small.kills, 1)
		a.kill(small, None)
		self.assertEqual(a.deaths[-1][3], 2)
		self.assertIn(small.id, a.fallen)

	def test_power_count(self):
		a = game.Arena()
		s = a.join('p')
		a.power_up(s, 'speed')
		self.assertEqual(s.powers, 1)

	def test_meta_carries_look(self):
		a = game.Arena()
		s = a.join('styled', look=[3, 2, 1, 1])
		c = game.Client()
		c.sid = s.id
		frame = a.view(c)
		n     = int.from_bytes(frame[18:22], 'little')
		extra = json.loads(frame[22:22 + n])
		self.assertIn([s.id, 'styled', s.color, 0, [3, 2, 1, 1]], extra['m'])



class TestTrain(unittest.TestCase):
	def setUp(self):
		self.a = game.Arena()
		self.a.zones = []
		self.a.lap()
		self.train = next(s for s in self.a.snakes.values() if s.persona == 'train')

	def bite(self):
		for _ in range(400):
			self.a.step()
			if self.a.ouro:
				return
		self.fail('the train never reached its tail')

	def test_eats_its_tail(self):
		a = self.a
		p = a.join('player')
		p.fx['grace'] = 10 ** 6
		c = game.Client()
		c.sid = p.id
		self.bite()
		self.assertIn(b'"ou":[', a.view(c))
		tick, spot = a.tick, (p.x, p.y)
		held = 0
		while a.step() is False:
			held += 1
			self.assertEqual((a.tick, p.x, p.y), (tick, *spot))
		self.assertEqual(held, game.OURO_TICKS - 1)
		self.assertNotIn(self.train.id, a.snakes)
		self.assertGreater(len(a.gems), 500)
		self.assertIsNotNone(a.pit) # it tore open the black hole
		self.assertNotIn(b'"ou":[', a.view(c))

	def test_grows_only_by_eating(self):
		a = game.Arena()
		t = a.spawn('choo', None, 'train')
		a.tick += 60 * 60 * game.TICK_RATE
		a.think_train(t)
		self.assertEqual(t.score, game.START_SCORE)

	def test_length_alone_is_no_ouroboros(self):
		a, t = self.a, self.train
		self.assertFalse(a.caught(t))
		t.body.extend([(0.0, 0.0)] * 200)
		self.assertFalse(a.caught(t))
		t.body.append((t.x, t.y))
		self.assertTrue(a.caught(t))

	def test_rides_along_the_wall(self):
		a = game.Arena()
		t = a.spawn('choo', None, 'train')
		for _ in range(60 * game.TICK_RATE):
			a.step()
		gaps = []
		for _ in range(60 * game.TICK_RATE):
			a.step()
			gaps.append(game.ARENA_R - math.hypot(t.x, t.y) - t.r)
		self.assertTrue(t.alive)
		self.assertLess(max(gaps), game.TRAIN_GAP + game.TRAIN_LEAN + 20)
		self.assertGreater(min(gaps), 0)

	def test_fresh_train_after_the_gems(self):
		a = self.a
		self.bite()
		while a.step() is False:
			pass
		trains = lambda: [s for s in a.snakes.values() if s.persona == 'train']
		a.bots()
		self.assertEqual(trains(), [])
		for oid in list(a.gems)[:int(a.gem_count * 0.76)]:
			a.remove_orb(oid)
		for _ in range(26):
			a.step()
		self.assertEqual(len(trains()), 1)
		self.assertLess(trains()[0].score, 60)

	def test_gem_speeds_up(self):
		a = self.a
		p = a.join('player')
		a.add_orb(p.x, p.y, 5, len(game.COLORS))
		a.eat(p)
		self.assertIn('rush', p.fx)
		self.assertGreaterEqual(p.score, game.START_SCORE + 5)

	def test_only_players_kill_it(self):
		a, t = self.a, self.train
		for s in [s for s in a.snakes.values() if s is not t]:
			a.kill(s, None, burst=False)
		for persona in ('hunter', 'demon', None):
			o = a.spawn('x', '#ff5c8a', persona)
			o.score = 20000.0
			for i, (x, y) in enumerate(o.body):
				a.grid_drop(o, o.seq - i, x, y)
			o.body[0] = (t.x, t.y)
			o.x, o.y = t.x + 300, t.y
			a.grid_add(o, o.seq, t.x, t.y)
			a.build_heads()
			self.assertIs(a.collide(t), None if persona else o)
			a.kill(o, None, burst=False)
		a.kill(t, None)
		a.bots()
		self.assertFalse([s for s in a.snakes.values() if s.persona == 'train']) # not right away

	def test_no_length_cap(self):
		s = self.a.join('player')
		s.score = 20000.0
		self.assertGreater(s.points(), 3000)


class TestBlackHole(unittest.TestCase):
	def setUp(self):
		self.a = game.Arena()
		for s in list(self.a.snakes.values()):
			self.a.kill(s, None, burst=False)
		self.a.bots = lambda: None
		self.a.open_pit()
		for _ in range(game.PIT_OPEN * game.TICK_RATE + 5):
			self.a.step()

	def put(self, x: float, y: float, ang: float, score: float = 200) -> game.Snake:
		s = self.a.join('tester')
		s.x, s.y, s.ang, s.want, s.score = x, y, ang, ang, float(score)
		return s

	def test_rarer_than_the_raids(self):
		self.assertGreater(game.PIT_GAP[0], max(off[1] for off, _ in game.RAIDS.values()))
		a = game.Arena()
		self.assertIsNone(a.pit)
		a.tick = a.pit_from
		a.step()
		self.assertIsNotNone(a.pit)

	def test_collapses_again(self):
		self.a.pit_until = self.a.tick + 5
		for _ in range(12):
			self.a.step()
		self.assertIsNone(self.a.pit)
		self.assertGreaterEqual(self.a.pit_from, self.a.tick + game.PIT_GAP[0] * game.TICK_RATE - 12)

	def test_grows_up_to_a_limit(self):
		was = self.a.pit[0]
		s = self.put(20, 0, 0)
		self.a.step()
		self.assertFalse(s.alive)
		self.assertEqual(s.killer, 'the black hole')
		for _ in range(5):
			self.a.step()
		self.assertGreater(self.a.pit[0], was + 10)
		self.a.pit_mass = 10 ** 6
		for _ in range(5):
			self.a.step()
		self.assertEqual(self.a.pit[0], game.PIT_MAX)

	def test_one_from_an_ouroboros_grows_far_bigger(self):
		self.a.pit = None
		self.a.open_pit(game.PIT_OURO)
		self.a.pit_mass = 10 ** 6
		for _ in range(game.PIT_OPEN * game.TICK_RATE + 5):
			self.a.step()
		self.assertEqual(self.a.pit[0], game.PIT_R * 25)
		self.assertGreater(self.a.pit[1], self.a.pit[0] * 1.3)
		self.assertFalse([z for z in self.a.zones if math.hypot(z[1], z[2]) < self.a.pit[0]])
		for _ in range(100):
			s = self.a.spawn('x', None)
			self.assertTrue(self.a.pit[0] < math.hypot(s.x, s.y) < game.ARENA_R - 300)
			self.assertTrue(self.a.pit[0] < math.hypot(*self.a.random_spot(game.ARENA_R * 0.6)) < game.ARENA_R - 300)
			self.a.kill(s, None, burst=False)

	def test_one_in_three_from_an_ouroboros_is_supermassive(self):
		for roll, most in ((0.33, game.PIT_OURO), (0.34, game.PIT_MAX)):
			self.a.pit = None
			train = self.a.spawn('choo', None, 'train')
			self.a.ouroboros(train)
			with mock.patch('game.random.random', return_value=roll):
				self.a.frenzy()
			self.assertEqual(self.a.pit_max, most)

	def test_pulls_harder_as_it_grows(self):
		for size, off, boost, out in ((0, 40, False, False), (0, 40, True, True), (10 ** 6, 40, True, False), (10 ** 6, 450, False, False), (10 ** 6, 450, True, True)): # near a grown one not even a boost helps
			with self.subTest(size=size, off=off, boost=boost):
				self.a.pit_mass = size
				self.a.pit_until = self.a.tick + 10 ** 6
				for _ in range(5):
					self.a.step()
				s = self.put(self.a.pit[0] + off, 0, 0, 5000)
				s.boost = boost
				for _ in range(500):
					self.a.pit_mass = size # it doesn't grow meanwhile
					self.a.step()
					s.fx.pop('shield', None)
					if not s.alive or s.x > self.a.pit[1]:
						break
				self.assertEqual(s.alive, out)
				if s.alive:
					self.a.kill(s, None, burst=False)

	def test_drags_orbs_in_and_grows(self):
		a = self.a
		a.orbs, a.orb_cells = {}, {}
		a.spawn_orb = lambda: None
		oid = a.add_orb(400, 0, 500, 0)
		far = a.add_orb(3500, 0, 1, 0)
		c   = game.Client()
		c.cam = (400, 0)
		a.view(c)
		was, size = 400, a.pit[0]
		for _ in range(20 * game.TICK_RATE):
			a.step()
			if oid not in a.orbs:
				break
			d = math.hypot(*a.orbs[oid][:2])
			self.assertLessEqual(d, was + 0.01)
			if a.moved.get(oid) == a.tick:
				self.assertIn(game.F_MOVE.pack(oid, round(a.orbs[oid][0]), round(a.orbs[oid][1])), a.view(c))
			was = d
		self.assertNotIn(oid, a.orbs)
		self.assertEqual(a.orbs[far][:2], [3500, 0])
		for _ in range(5):
			a.step()
		self.assertGreater(a.pit[0], size)

	def test_viewers_see_who_went_in(self):
		s = self.put(200, 0, 0)
		c = game.Client()
		c.sid = s.id
		self.a.build_heads()
		self.a.view(c)
		s.x, s.y = 20.0, 0.0
		self.a.step()
		self.assertFalse(s.alive)
		self.assertIn(b'"sk":[%d]' % s.id, self.a.view(c))

	def test_slingshot(self):
		self.a.orbs, self.a.orb_cells, self.a.spawn_orb = {}, {}, lambda: None # nothing for it to grow on
		self.a.pit_mass = 0
		self.a.zones, self.a.mines, self.a.hole, self.a.powers = [], {}, None, {}
		for _ in range(5):
			self.a.step()
		s = self.put(0, -300, 0, 5000)
		s.boost = True
		for i in range(150):
			a, d = math.atan2(s.y, s.x), math.hypot(s.x, s.y)
			s.want = a + math.pi / 2 - max(-0.8, min(0.8, (d < 300) * 0.6 + 0.3)) if abs(s.sweep) < 4 else a + 0.3
			self.a.step()
			if s.sling > self.a.tick:
				break
		self.assertGreater(s.sling, self.a.tick)
		s.boost = False
		x, y = s.x, s.y
		self.a.step()
		self.assertGreater(math.hypot(s.x - x, s.y - y), game.BOOST_SPEED * game.DT * 1.5)

	def test_shield_gets_you_out(self):
		s = self.put(30, 0, math.pi)
		s.fx['shield'] = 10 ** 6
		for _ in range(40):
			self.a.step()
		self.assertTrue(s.alive)
		self.assertGreater(s.x, self.a.pit[0])

	def test_bosses_do_not_care(self):
		s = self.a.spawn('demon', None, 'demon')
		s.x, s.y = 10.0, 0.0
		self.a.step()
		self.assertTrue(s.alive)

	def test_nothing_spawns_in_reach(self):
		for _ in range(200):
			self.assertGreaterEqual(math.hypot(*self.a.random_spot(game.ARENA_R * 0.6)), game.PIT_CLEAR - 1)
			s = self.a.spawn('x', None)
			self.assertGreater(math.hypot(s.x, s.y), game.PIT_CLEAR)
			self.a.kill(s, None, burst=False)


class TestArenaExtras(unittest.TestCase):
	def setUp(self):
		self.a = game.Arena()

	def player(self, score: float = 200) -> game.Snake:
		s = self.a.join('tester')
		s.score = float(score)
		self.a.orbs, self.a.orb_cells, self.a.powers, self.a.crown_pos = {}, {}, {}, None # nothing else to eat where it lands
		self.a.build_heads()
		return s

	def test_raids_come_and_go(self):
		count = lambda k: sum(1 for s in self.a.snakes.values() if s.persona == k)
		self.assertEqual((count('cop'), count('demon'), count('ev8dor')), (0, 0, 1)) # the hard ones wait for a raid
		self.a.raid('cop', True)
		self.assertEqual(count('cop'), 3)
		self.assertIn('COPS', self.a.news[1])
		cop = next(s for s in self.a.snakes.values() if s.persona == 'cop')
		self.a.kill(cop, None)
		self.a.tick += int(16 * game.TICK_RATE)
		self.a.raids['cop'][1] = self.a.tick + 10_000
		self.a.bots()
		self.assertEqual(count('cop'), 3)
		self.a.raid('cop', False)
		self.assertEqual(count('cop'), 0)
		self.a.bots()
		self.assertEqual(count('cop'), 0)
		self.a.raid('demon', True)
		for _ in range(game.TICK_RATE):
			self.a.step()
		self.assertIn([game.KIND_CODE['demon']], [m[3:] for m in self.a.minimap]) # always marked on the minimap

	def test_ring_of_fire_kills_the_demon(self):
		self.a.raid('demon', True)
		d = next(s for s in self.a.snakes.values() if s.persona == 'demon')
		d.body = type(d.body)((d.x + i * game.SEG, d.y) for i in range(1, d.points() + 2)) # grown out
		s = self.player(300)
		for i, (bx, by) in enumerate(s.body): # lay a long body in a full circle around the demon
			self.a.grid_drop(s, s.seq - i, bx, by)
		n = 120
		s.body = type(s.body)((d.x + math.cos(i / n * math.tau * 1.05) * 300, d.y + math.sin(i / n * math.tau * 1.05) * 300) for i in range(n))
		s.x, s.y = d.x + 300, d.y
		s.bbox = (d.x - 320, d.y - 320, d.x + 320, d.y + 320)
		self.a.ring_of_fire()
		self.assertTrue(d.alive) # its tail still sticks out
		self.assertEqual(d.held[0], s.id) # but its head can't get out anymore
		d.body = type(d.body)((d.x + i % 9, d.y + i % 7) for i in range(len(d.body)))
		s.score = d.score
		self.a.ring_of_fire()
		self.assertTrue(d.alive) # the snake has to be longer than the demon
		s.score = 300.0
		self.a.ring_of_fire()
		self.assertFalse(d.alive)
		self.assertEqual(s.kills, 1)
		self.assertIn('ring of fire', self.a.news[1])
		self.assertFalse(self.a.raids['demon'][0])

	def test_constrictor_leaves_the_worm_bosses_alone(self):
		for kind in ('demon', 'bullworm', 'octopus'):
			self.a.raid(kind, True)
		c = next(s for s in self.a.snakes.values() if s.persona == 'constrictor')
		c.score = 5000.0
		self.a.spawn('huntworm', None, 'huntworm')
		for s in [s for s in self.a.snakes.values() if s is not c and s.persona not in game.WORMS]:
			self.a.kill(s, None)
		worms = [s for s in self.a.snakes.values() if s is not c]
		self.assertEqual({s.persona for s in worms}, set(game.WORMS))
		for i, s in enumerate(worms): # all of them right beside it
			s.x, s.y = c.x + 300 + i, c.y
		self.a.build_heads()
		for tick in (0, 30 * game.TICK_RATE): # with and without a grudge
			self.a.tick = tick
			self.assertIsNone(self.a.think_constrictor(c))
			self.assertIsNone(c.prey)

	def test_bosses_go_after_each_other(self):
		for kind in ('demon', 'bullworm', 'octopus', 'cop'):
			self.a.raid(kind, True)
		by = {s.persona: s for s in self.a.snakes.values()}
		self.assertTrue(self.a.rival(by['ninja'], by['twoface']))
		self.assertTrue(self.a.rival(by['bullworm'], by['constrictor']))
		self.assertTrue(self.a.rival(by['twoface'], by['tentacle']))
		self.assertFalse(self.a.rival(by['tentacle'], self.a.octo)) # not its own face
		self.assertFalse(self.a.rival(by['twoface'], self.a.octo)) # safe while it has arms
		for kind in ('cop', 'demon', 'bullworm'):
			self.assertFalse(self.a.rival(by['ninja'], by[kind]))

	def test_half_a_ring_does_nothing(self):
		self.a.raid('demon', True)
		d = next(s for s in self.a.snakes.values() if s.persona == 'demon')
		s = self.player(300)
		n = 120
		s.body = type(s.body)((d.x + math.cos(i / n * math.pi) * 300, d.y + math.sin(i / n * math.pi) * 300) for i in range(n))
		s.x, s.y = d.x + 300, d.y
		s.bbox = (d.x - 320, d.y - 320, d.x + 320, d.y + 320)
		self.a.ring_of_fire()
		self.assertTrue(d.alive)

	def test_an_open_ring_does_nothing(self):
		self.a.raid('demon', True)
		d = next(s for s in self.a.snakes.values() if s.persona == 'demon')
		s = self.player(300)
		d.body = type(d.body)((d.x + i % 9, d.y + i % 7) for i in range(len(d.body)))
		n = 120
		s.body = type(s.body)((d.x + math.cos(i / n * math.tau * 1.05) * (200 + i * 3), d.y + math.sin(i / n * math.tau * 1.05) * (200 + i * 3)) for i in range(n)) # all the way round, but the ends are far apart
		s.x, s.y = d.x + 200, d.y
		s.bbox = (d.x - 600, d.y - 600, d.x + 600, d.y + 600)
		self.a.ring_of_fire()
		self.assertTrue(d.alive)
		self.assertIsNone(d.held)

	def test_cops_leave_the_bosses_alone(self):
		for kind in ('cop', 'demon', 'bullworm', 'octopus'):
			self.a.raid(kind, True)
		for s in [s for s in self.a.snakes.values() if s.persona not in game.MARKED + ('tentacle',)]:
			self.a.kill(s, None)
		self.assertIsNone(self.a.think_cop(next(s for s in self.a.snakes.values() if s.persona == 'cop')))

	def test_octopus_loses_its_arms_then_dies(self):
		self.a.raid('octopus', True)
		o = self.a.octo
		arms = [s for s in self.a.snakes.values() if s.persona == 'tentacle']
		self.assertEqual(len(arms), game.ARMS)
		s = self.player(500)
		self.assertTrue(self.a.spared(o, s))
		c = game.Client(); c.sid = s.id
		s.x, s.y = o.x + 400, o.y
		self.a.build_heads()
		frame = self.a.view(c)
		n     = int.from_bytes(frame[18:22], 'little')
		meta  = {m[0]: m for m in json.loads(frame[22:22 + n])['m']}
		self.assertEqual(meta[arms[3].id][3:], [game.KIND_CODE['tentacle'], [0, o.id, 3]]) # what the client draws an arm from
		self.assertTrue({o.id, *(m.id for m in arms)} <= set(c.snakes)) # face and arms are sent together
		for m in arms:
			self.a.kill(m, s)
		self.assertFalse(self.a.spared(o, s))
		self.a.raid('octopus', False)
		self.assertIsNone(self.a.octo)
		self.assertFalse([k for k, cell in self.a.grid.items() for sn, _, _ in cell.values() if sn.host == o.id]) # nothing left behind to crash into

	def test_octopus_leaving_takes_its_arms(self):
		self.a.raid('octopus', True)
		self.a.raid('octopus', False)
		self.assertFalse([s for s in self.a.snakes.values() if s.host is not None])

	def test_ninja_steers_round_a_body(self):
		n = next(s for s in self.a.snakes.values() if s.persona == 'ninja')
		for s in [s for s in self.a.snakes.values() if s is not n]:
			self.a.kill(s, None)
		self.a.zones, self.a.mines, self.a.hole = [], {}, None
		n.x, n.y, n.ang = 0.0, 0.0, 0.0
		w = self.player(300)
		w.x, w.y, w.ang = 110.0, 700.0, math.pi / 2 # a wall right across its path
		for i, (x, y) in enumerate(w.body):
			self.a.grid_drop(w, w.seq - i, x, y)
		w.body = type(w.body)((110.0, 660.0 - i * 12) for i in range(110))
		w.seq  = 110
		for i, (x, y) in enumerate(w.body):
			self.a.grid_add(w, w.seq - i, x, y)
		self.a.build_heads()
		want, _ = self.a.dodge(n, 0.0)
		self.assertGreater(abs(game.angle_diff(0, want)), 0.3)
		for _ in range(50):
			self.a.step()
		self.assertTrue(n.alive)

	def test_constrictor_squeezes_slowly(self):
		c = next(s for s in self.a.snakes.values() if s.persona == 'constrictor')
		self.assertIsNone(self.a.think_constrictor(c)) # too short to bother yet
		for s in [s for s in self.a.snakes.values() if s is not c]:
			self.a.kill(s, None)
		p = self.player(100)
		c.score = 500.0
		p.x, p.y = 0.0, 0.0
		for i, (x, y) in enumerate(c.body):
			self.a.grid_drop(c, c.seq - i, x, y)
		n = c.points()
		c.body = type(c.body)((math.cos(-i * 12 / 200) * 200, math.sin(-i * 12 / 200) * 200) for i in range(1, n))
		c.x, c.y, c.ang, c.seq = 200.0, 0.0, math.pi / 2, len(c.body)
		for i, (x, y) in enumerate(c.body):
			self.a.grid_add(c, c.seq - i, x, y)
		self.a.zones, self.a.mines, self.a.hole = [], {}, None
		self.a.build_heads()
		c.bbox = (-220, -220, 220, 220)
		self.a.think_constrictor(c)
		first = c.squeeze
		self.assertGreater(first, 150)
		for t in range(40 * game.TICK_RATE):
			p.want = p.ang + 1 # the prey keeps to a tight circle in the middle
			for s in [s for s in self.a.snakes.values() if s not in (c, p)]:
				self.a.kill(s, None)
			self.a.step()
			if not p.alive:
				break
		self.assertFalse(p.alive)
		self.assertIs(p.killer, c.name)
		self.assertGreater(t, 5 * game.TICK_RATE) # slowly

	def test_wanted_stars(self):
		s = self.player(300)
		self.a.raid('cop', True)
		for n in range(7):
			cop = self.a.spawn('Ofc. Test', None, 'cop')
			self.a.kill(cop, s)
		self.assertEqual((s.stars, s.feats['cops']), (5, 7))
		self.assertIn('wanted:5', s.ouch)
		self.assertEqual(self.player(20).stars, 0) # a new life starts clean

	def test_revenge_mark(self):
		s, o = self.player(300), self.player(200)
		s.nemesis = o.id
		c = game.Client(); c.sid = s.id
		self.a.view(c)
		self.assertEqual(c.marks, (o.id, 0))
		self.a.kill(o, s)
		self.assertIn('revenge:' + o.name, s.ouch)
		self.assertEqual((s.feats['revenges'], s.nemesis), (1, None))
		self.a.view(c)
		self.assertEqual(c.marks, (0, 0))

	def test_repel_pushes_orbs_away(self):
		s = self.player(200)
		for o in [o for o in self.a.snakes.values() if o is not s]:
			self.a.kill(o, None, burst=False)
		self.a.bots = lambda: None
		s.x, s.y, s.ang, s.want = 0.0, 0.0, 0.0, 0.0
		self.a.zones, self.a.mines, self.a.hole = [], {}, None
		self.a.spawn_orb = lambda: None
		self.a.power_up(s, 'repel')
		oid = self.a.add_orb(60, 5, 1, 0)
		for _ in range(2 * game.TICK_RATE):
			s.fx['grace'] = self.a.tick + 99
			self.a.step()
		o = self.a.orbs[oid]
		self.assertGreater(math.hypot(o[0] - s.x, o[1] - s.y), 200)
		self.assertIn(oid, self.a.orb_cells[(int(o[0] // game.ORB_GRID), int(o[1] // game.ORB_GRID))])
		self.a.move_orb(oid, 9000, 0)
		self.assertLess(math.hypot(*self.a.orbs[oid][:2]), game.ARENA_R) # never out of the arena

	def test_player_ouroboros(self):
		def lay(r, share):
			s = self.player(12_000)
			for i, (x, y) in enumerate(s.body):
				self.a.grid_drop(s, s.seq - i, x, y)
			n = int(math.tau * r * share / game.SEG)
			s.body = type(s.body)((math.cos(i / n * math.tau * share) * r, math.sin(i / n * math.tau * share) * r) for i in range(1, n))
			s.x, s.y = r, 0.0
			return s
		for r, share, counts in ((3600, 0.9, False), (2000, 1.8, False), (3600, 1.0, True)): # not closed, too small a circle
			self.a.pit = None
			s = lay(r, share)
			self.a.full_circle()
			self.assertEqual(s.feats.get('ouros', 0), int(counts))
			self.assertEqual(self.a.pit is not None, counts)
			if counts:
				self.a.full_circle()
				self.assertEqual((s.feats['ouros'], s.alive), (1, True)) # once per life, and it lives on
				self.assertIn('OUROBOROS', self.a.news[1])
			self.a.kill(s, None, burst=False)

	def test_party_comes_and_goes(self):
		for on in (True, False):
			self.a.party[1] = self.a.tick
			self.a.step()
			self.assertEqual(self.a.party[0], on)
			self.assertGreater(self.a.party[1], self.a.tick)

	def test_two_face_turns_around(self):
		t = next(s for s in self.a.snakes.values() if s.persona == 'twoface')
		head, tail, n, seq = (t.x, t.y), t.body[-1], len(t.body), t.seq
		self.assertTrue(self.a.flip(t))
		self.assertEqual(((t.x, t.y), t.body[-1], len(t.body)), (tail, head, n))
		self.assertGreaterEqual(t.seq - seq, n) # everyone gets the whole body again
		self.assertEqual(sum(1 for c in self.a.grid.values() for k in c if k[0] == t.id), n)

	def test_two_face_does_not_turn_onto_a_player(self):
		t = next(s for s in self.a.snakes.values() if s.persona == 'twoface')
		p = self.player(300)
		p.x, p.y = t.body[-1][0] + game.FLIP_CLEAR - 50, t.body[-1][1]
		self.assertFalse(self.a.flip(t))
		p.x += 100
		self.assertTrue(self.a.flip(t))

	def test_long_bots_grow_out_of_their_head(self):
		t = self.a.spawn('Long', None, 'twoface')
		self.assertLessEqual(max(math.hypot(x - t.x, y - t.y) for x, y in t.body), 4 * game.SEG + 1)
		for _ in range(12 * game.TICK_RATE):
			t.fx['grace'] = self.a.tick + 99
			t.score = 250.0
			self.a.step()
		self.assertEqual(len(t.body), t.points() + 1)

	def test_a_giant_loop_is_not_a_ring_of_fire(self):
		self.a.raid('demon', True)
		d = next(s for s in self.a.snakes.values() if s.persona == 'demon')
		s = self.player(10_000)
		small, d.body = d.body, type(d.body)((d.x + i % 9, d.y) for i in range(d.points() + 1))
		for size, grown, dies in ((2000, True, False), (700, False, False), (700, True, True)):
			full = d.body
			d.body = full if grown else small
			n = int(math.tau * size / game.SEG)
			s.body = type(s.body)((d.x + math.cos(i / n * math.tau) * size, d.y + math.sin(i / n * math.tau) * size) for i in range(n))
			s.x, s.y = d.x + size, d.y
			s.bbox = (d.x - size, d.y - size, d.x + size, d.y + size)
			self.a.ring_of_fire()
			self.assertEqual(d.alive, not dies)
			d.body = full

	def test_trap_counts_once(self):
		s = self.player(300)
		v = next(o for o in self.a.snakes.values() if o is not s and o.persona not in game.MARKED and o.persona != 'demon')
		n = 120
		s.body = type(s.body)((v.x + math.cos(i / n * math.tau * 1.05) * 300, v.y + math.sin(i / n * math.tau * 1.05) * 300) for i in range(n))
		s.x, s.y = v.x + 300, v.y
		s.bbox = (v.x - 320, v.y - 320, v.x + 320, v.y + 320)
		self.a.trap_check()
		n = s.traps
		self.a.trap_check()
		self.assertIn(v.id, s.trapped)
		self.assertEqual(s.traps, n) # a second check doesn't count the same snake again
		self.assertIn('trap:' + v.name, s.ouch)

	def test_traps_at_once(self):
		s = self.player(300)
		others = [o for o in self.a.snakes.values() if o is not s and o.persona not in game.MARKED and o.persona != 'demon'][:3]
		cx, cy = others[0].x, others[0].y
		for i, o in enumerate(others): # three heads close together
			o.x, o.y = cx + i * 30, cy
		n = 120
		s.body = type(s.body)((cx + math.cos(i / n * math.tau * 1.05) * 400, cy + math.sin(i / n * math.tau * 1.05) * 400) for i in range(n))
		s.x, s.y = cx + 400, cy
		s.bbox = (cx - 420, cy - 420, cx + 420, cy + 420)
		self.a.trap_check()
		self.assertGreaterEqual(s.multi, 3)
		self.assertTrue(any(w.startswith('multi:') for w in s.ouch))

	def test_bull_worm_is_fat_fast_and_fixed(self):
		self.a.raid('bullworm', True)
		b = next(s for s in self.a.snakes.values() if s.persona == 'bullworm')
		self.assertEqual((b.score, b.radius()), (game.BULL_LEN, game.BULL_R))
		b.score = 900
		self.a.eat(b)
		self.assertEqual(b.score, game.BULL_LEN)
		x, y = b.x, b.y
		b.boost = False
		self.a.zones = []
		self.a.step()
		if b.alive:
			self.assertAlmostEqual(math.hypot(b.x - x, b.y - y), game.SPEED * game.DT * game.BULL_SPEED, delta=0.5)

	def test_hunter_worm_comes_for_the_biggest(self):
		count = lambda: sum(1 for s in self.a.snakes.values() if s.persona == 'huntworm')
		self.a.bots()
		self.assertEqual(count(), 0) # nobody is long enough
		s = self.player(30_000)
		self.a.bots()
		self.assertEqual((count(), self.a.hunting), (1, s.id))
		self.assertIn('tester', self.a.news[1])
		h = next(o for o in self.a.snakes.values() if o.persona == 'huntworm')
		self.assertEqual(h.score, game.HUNT_LEN)
		h.x, h.y = s.x + 500, s.y
		want, boost = self.a.think_huntworm(h)
		self.assertTrue(boost)
		s.score = 100.0
		self.a.bots()
		self.assertEqual((count(), self.a.hunting), (0, None)) # nobody left to hunt, it leaves

	def test_hunter_worm_never_comes_back(self):
		s = self.player(30_000)
		self.a.bots()
		h = next(o for o in self.a.snakes.values() if o.persona == 'huntworm')
		self.a.kill(h, s)
		self.a.tick += 120 * game.TICK_RATE
		self.a.bots()
		self.assertEqual(sum(1 for o in self.a.snakes.values() if o.persona == 'huntworm'), 0)

	def test_zoom_zones(self):
		s = self.player(50)
		c = game.Client(); c.sid = s.id
		self.a.zones = []
		self.a.view(c)
		base = self.a.view(c)[5:7]
		for kind, more in (('zoomin', True), ('zoomout', False)):
			self.a.zones = [[1, s.x, s.y, 400, kind, self.a.tick + 1000]]
			z = int.from_bytes(self.a.view(c)[5:7], 'little')
			self.assertEqual(z > int.from_bytes(base, 'little'), more)

	def test_bull_worm_needs_a_10000_snake(self):
		self.a.raid('bullworm', True)
		b = next(s for s in self.a.snakes.values() if s.persona == 'bullworm')
		s = self.player(9_999)
		self.assertTrue(self.a.spared(b, s))
		self.assertTrue(self.a.spared(b, False)) # the edge turns it round
		s.score = float(game.BULL_KILL)
		self.assertFalse(self.a.spared(b, s))
		self.assertFalse(self.a.spared(s, b)) # everyone else dies as usual

	def test_demon_cannot_die_and_caps_at_500(self):
		self.a.raid('demon', True)
		d = next(s for s in self.a.snakes.values() if s.persona == 'demon')
		d.x, d.y = game.ARENA_R + 50, 0
		self.a.build_heads()
		self.assertIsNone(self.a.collide(d))
		d.score = 900
		self.a.eat(d)
		self.assertEqual(d.score, game.DEMON_MAX)

	def test_mine_blows_off_most_of_you(self):
		s = self.player(400)
		self.a.mines = {999: (s.x, s.y)}
		orbs = len(self.a.orbs)
		self.a.eat(s)
		self.assertAlmostEqual(s.score, 100, places=3)
		self.assertGreater(len(self.a.orbs), orbs)
		self.assertIn('mine', s.ouch)
		self.assertEqual(len(self.a.mines), 1)
		self.assertNotIn(999, self.a.mines)

	def test_wormhole_moves_head_and_body_follows(self):
		s = self.player(60)
		far = (s.x + 3000 if s.x < 0 else s.x - 3000, 0)
		self.a.hole = [s.x + math.cos(s.ang) * 3, s.y + math.sin(s.ang) * 3, far[0], far[1], self.a.tick + 10_000]
		ox, oy = s.x, s.y
		self.a.step()
		self.assertLess(math.hypot(s.x - far[0], s.y - far[1]), game.HOLE_R + s.r + 40) # out of the other mouth
		self.assertIn(s.id, self.a.exits)
		self.assertIn('grace', s.fx)
		self.assertLess(math.hypot(s.body[-1][0] - ox, s.body[-1][1] - oy), 400) # the tail is still back at the first mouth
		for _ in range(400):
			if s.id not in self.a.exits or not s.alive:
				break
			self.a.step()
		self.assertNotIn(s.id, self.a.exits)
		self.assertEqual(self.a.hole[2:4], list(far)) # both mouths stay open afterwards

	def through(self, score: float) -> game.Snake:
		'''Send a snake through the wormhole, then steer it straight back to the mouth it went in.'''

		for o in list(self.a.snakes.values()):
			self.a.kill(o, None, burst=False)
		self.a.bots  = lambda: None
		self.a.mines = {}
		self.a.zones = []
		s = self.player(score)
		for i, (x, y) in enumerate(s.body):
			self.a.grid_drop(s, s.seq - i, x, y)
		s.x, s.y, s.ang, s.want, s.acc = -1300.0, 0.0, math.pi / 2, math.pi / 2, 0.0
		s.body = game.deque((s.x, s.y - game.SEG * i) for i in range(1, s.points() + 1))
		for i, (x, y) in enumerate(s.body):
			self.a.grid_add(s, s.seq - i, x, y)
		self.a.hole = [-1300, 2, 1300, 0, self.a.tick + 10_000]
		for _ in range(600):
			self.a.step()
			s.score = float(score)
			if s.id in self.a.exits:
				s.want = math.atan2(-40 - s.y, -1300 - s.x)
			elif s.x > -1000:
				break
			if 'voids' in s.feats:
				break
		return s

	def test_enter_the_void(self):
		s = self.through(1200)
		self.assertEqual(s.feats.get('voids'), 1)
		self.assertIn(s.id, self.a.exits)
		self.assertIn('void', s.ouch)
		row = dict.fromkeys(app.STATS_KEYS, 0)
		self.assertNotIn('starry', progress.unlocked(row))
		self.assertIn('starry', progress.unlocked(row | {'voids': 1}))

	def test_too_short_for_the_void(self):
		self.assertNotIn('voids', self.through(200).feats)

	def test_wormhole_works_both_ways(self):
		s = self.player(60)
		self.a.hole = [3000, 0, s.x + math.cos(s.ang) * 3, s.y + math.sin(s.ang) * 3, self.a.tick + 10_000]
		self.a.step()
		self.assertLess(math.hypot(s.x - 3000, s.y), game.HOLE_R + s.r + 40)

	def test_wormhole_moves_on_when_time_is_up(self):
		self.a.hole = [0, 0, 100, 100, self.a.tick]
		self.a.exits = {}
		self.a.step()
		self.assertNotEqual(self.a.hole[:2], [0, 0])

	def test_crown_taken_from_the_tail(self):
		s = self.player(200)
		self.a.crown_pos = (s.x, s.y)
		self.a.eat(s)
		self.assertEqual(self.a.crown_by, s.id)
		thief = self.player(50)
		tx, ty = s.body[-1]
		thief.x, thief.y = tx, ty
		self.a.step()
		self.assertEqual(self.a.crown_by, thief.id)
		self.assertIn('grace', thief.fx)
		self.a.kill(thief, None)
		self.assertIsNone(self.a.crown_by)
		self.assertIsNotNone(self.a.crown_pos)

	def test_zones_one_of_each_and_apart(self):
		for _ in range(200):
			self.a.zones = []
			for _ in range(5):
				self.a.spawn_zone()
			kinds = [z[4] for z in self.a.zones]
			self.assertEqual(len(kinds), len(set(kinds)))
			for i, z in enumerate(self.a.zones):
				for o in self.a.zones[i + 1:]:
					self.assertGreater(math.hypot(z[1] - o[1], z[2] - o[2]), z[3] + o[3])

	def test_a_head_on_tie_kills_both_and_counts_as_a_kiss(self):
		for mine, theirs, both in ((200.9, 200.1, True), (201.0, 200.9, False)): # the length on screen decides
			a, b = self.player(mine), self.player(theirs)
			for i, s in enumerate((a, b)):
				for o in [o for o in self.a.snakes.values() if o not in (a, b)]:
					self.a.kill(o, None, burst=False)
				s.fx, s.ang, s.want = {}, math.pi * i, math.pi * i
				s.x, s.y = 1500.0 + i * 20, 1500.0
			self.a.zones, self.a.mines, self.a.hole, self.a.pit, self.a.octo = [], {}, None, None, None
			self.a.step()
			self.assertEqual((a.alive, b.alive), (not both, False))
			self.assertEqual((a.feats.get('kisses', 0), b.feats.get('kisses', 0)), (int(both), int(both)))
			self.a.kill(a, None, burst=False)

	def test_safe_zone_protects_your_head(self):
		s = self.player(50)
		o = next(b for b in self.a.snakes.values() if b is not s and b.persona not in game.RAIDS and len(b.body) > 3)
		s.x, s.y = o.body[len(o.body) // 2] # head inside another snake's body would kill
		self.a.zones = []
		self.a.build_heads()
		self.assertIsNotNone(self.a.collide(s))
		self.a.zones = [[1, s.x, s.y, 300, 'safe', self.a.tick + 1000]]
		self.assertIsNone(self.a.collide(s))
		self.a.mines = {5: (s.x, s.y)}
		self.a.hazards(s)
		self.assertIn(5, self.a.mines) # mines don't go off in there either

	def test_zones_change_speed(self):
		s = self.player(50)
		self.a.zones = [[1, s.x, s.y, 500, 'mud', self.a.tick + 1000]]
		x, y = s.x, s.y
		self.a.step()
		if s.alive:
			self.assertAlmostEqual(math.hypot(s.x - x, s.y - y), game.SPEED * game.DT * game.ZONES['mud'], places=3)


class TestChickenAndKatana(unittest.TestCase):
	def setUp(self):
		self.a = game.Arena()
		for s in list(self.a.snakes.values()):
			self.a.kill(s, None, burst=False)
		self.a.zones, self.a.mines, self.a.hole, self.a.powers = [], {}, None, {}
		self.a.orbs, self.a.orb_cells, self.a.spawn_orb = {}, {}, lambda: None
		self.a.pit_mass = 0

	def put(self, x: float, y: float, score: float, persona: str = None) -> game.Snake:
		'''A snake at x, y heading right with its body straight behind it.'''

		s = self.a.spawn(persona or 'player', '#ff5c8a', persona)
		for i, (px, py) in enumerate(s.body):
			self.a.grid_drop(s, s.seq - i, px, py)
		s.score = float(score)
		s.x, s.y, s.ang, s.want, s.fx = x, y, 0.0, 0.0, {}
		s.body.clear()
		s.body.extend((x - game.SEG * (i + 1), y) for i in range(s.points()))
		s.seq += len(s.body) + 1
		for i, (px, py) in enumerate(s.body):
			self.a.grid_add(s, s.seq - i, px, py)
		return s

	def test_chicken_hurts_nobody(self):
		c = self.put(600, 0, 10, 'chicken')
		s = self.put(620, 0, 500)
		self.a.build_heads()
		self.assertIsNone(self.a.collide(s))
		self.assertEqual(c.radius(), game.CHICKEN_R)

	def test_chicken_drops_the_drumstick_for_a_killer(self):
		for killer in (True, False):
			self.a.powers = {}
			self.a.raid('chicken', True)
			c = next(s for s in self.a.snakes.values() if s.persona == 'chicken')
			self.a.kill(c, self.put(600, 0, 500) if killer else None)
			self.assertEqual([p[2] for p in self.a.powers.values()], ['drumstick'] if killer else [])
			self.assertFalse(self.a.raids['chicken'][0])

	def test_chicken_leaves_with_nothing(self):
		self.a.raid('chicken', True)
		self.a.raid('chicken', False)
		self.assertFalse(self.a.powers)

	def test_drumstick_speed(self):
		for boost, speed in ((False, game.SPEED), (True, game.BOOST_SPEED)):
			s = self.put(600, 0, 500)
			s.fx['drumstick'] = self.a.tick + 1000
			s.boost = boost
			self.a.step()
			x = s.x
			self.a.step()
			self.assertAlmostEqual(s.x - x, speed * game.DT * game.DRUMSTICK[boost], delta=0.05)
			self.a.kill(s, None, burst=False)

	def cut(self, persona: str = None):
		o = self.put(900, 0, 5000, persona)
		s = self.put(500, 0, 500)
		s.fx['katana'] = self.a.tick + 100
		return s, o, len(o.body)

	def test_katana_cuts_once(self):
		s, o, before = self.cut()
		orbs = len(self.a.orbs)
		self.a.step()
		self.assertTrue(s.alive and o.alive)
		self.assertNotIn('katana', s.fx)
		self.assertLess(len(o.body), before / 2)
		self.assertGreater(len(self.a.orbs), orbs + 10)
		self.assertIn('slice:' + o.name, s.ouch)

	def test_katana_does_nothing_to_a_boss(self):
		s, o, before = self.cut('demon')
		self.a.step()
		self.assertFalse(s.alive)
		self.assertGreaterEqual(len(o.body), before - 1)

	def test_microwave_shrinks(self):
		s = self.put(600, 0, 1000)
		self.a.zones = [[1, 600, 0, 500, 'microwave', self.a.tick + 1000]]
		for _ in range(game.TICK_RATE):
			self.a.step()
		self.assertAlmostEqual(s.score, 1000 * (1 - game.MICROWAVE), delta=2)

	def test_every_power_up_fits_the_wire(self):
		s = self.put(600, 0, 500)
		s.fx = {k: self.a.tick + 1000 for k in game.POWERS}
		self.assertEqual(len(self.a.head_bytes(s)), game.F_SNAKE.size)

	def test_observe(self):
		c = conn()
		app.handle(c, json.dumps({'t': 'watch', 'id': 7, 'z': 99}))
		self.assertEqual((c.client.watch, c.client.wide), (7, game.WATCH_ZOOM[1]))
		for bad in ('NaN', '"1"', 'true', 'null'):
			self.assertIsNone(app.handle(c, '{"t": "watch", "id": 7, "z": %s}' % bad))
		app.handle(c, json.dumps({'t': 'watch'}))
		self.assertIsNone(c.client.watch)


if __name__ == '__main__':
	unittest.main()
