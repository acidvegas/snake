#!/usr/bin/env python3
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# snake/game.py

# The arena simulation: one authoritative world stepped at TICK_RATE, snakes as point trails, a spatial grid for collisions and bots that come and go.

import json
import math
import random
import struct
import time

from array import array
from collections import deque
from itertools import islice
from operator import itemgetter


ARENA_R      = 4000  # radius of the arena, the edge kills
CAP          = 40    # hard cap on snakes alive at once (players + bots)
TICK_RATE    = 25
DT           = 1 / TICK_RATE
SEG          = 12    # distance between body points
SPEED        = 170   # units per second
BOOST_SPEED  = 360
START_SCORE  = 10
MIN_BOOST    = 14    # length needed to boost
BOOST_COST   = 6     # length shed per second of boosting
MAX_POINTS   = 60_000 # as many as fit in a frame's u16, no snake gets near it
GRID         = 64    # collision grid cell size
ORB_GRID     = 256   # orb and head lookup cell size
NATURAL_ORBS = 1800  # orbs kept in the arena
ORB_LIFE     = 90    # seconds a dropped orb lasts
VIEW_MARGIN  = 260
MAX_VIEW     = (2560, 1600)
COLORS       = ('#ff5c8a', '#ffb020', '#ffe14d', '#5ce065', '#3ec7ff', '#6c7bff', '#b16cff', '#ff7ad9', '#2fe0c0', '#ff6b4a', '#9be15d', '#ff9ecf')
BOT_NAMES    = ('neon', 'glitch', 'pixel', 'vector', 'static', 'sprite', 'cobalt', 'razor', 'vex', 'murk', 'fizz', 'noodle', 'zigzag', 'kilobyte', 'bitrot', 'segfault', 'nullptr', 'overflow', 'daemon', 'kernel', 'chiptune', 'synthwave', 'laser', 'arcade', 'joystick', 'cartridge', 'phosphor', 'scanline', 'vapor', 'ozone', 'hex', 'qbert', 'wormhole', 'lambda', 'packet', 'bytecode', 'sigterm', 'ultraviolet', 'crt', 'modem')
PERSONAS     = ('grazer', 'grazer', 'hunter', 'coward', 'booster')
SPECIALS     = {'cop': 3, 'demon': 1, 'ev8dor': 1, 'bullworm': 1, 'huntworm': 1, 'octopus': 1, 'tentacle': 0, 'ninja': 1, 'constrictor': 1, 'twoface': 1, 'train': 1, 'chicken': 1} # how many of each, back a little while after they die
RAIDS        = {'cop': ((120, 360), (120, 300)), 'demon': ((240, 600), (90, 240)), 'bullworm': ((300, 720), (90, 180)), 'octopus': ((300, 720), (120, 240)), 'chicken': ((420, 840), (45, 75))} # the hard ones come and go: seconds off, seconds on
RAID_NEWS    = {'cop': ('🚨 COPS ON THE BOARD 🚨 3 cops are hunting players', 'the cops called it a night'), 'demon': ('😈 DEMON WORM ON THE BOARD 😈 only a longer snake can trap it in a ring of fire', 'the demon went back to hell'), 'bullworm': ('🪱 ALASKAN BULL WORM ON THE BOARD 🪱 only a snake of length 10,000 can take it down', 'the bull worm burrowed away'), 'octopus': ('🐙 OCTOPUS SNAKE ON THE BOARD 🐙 kill all 8 arms, then the big face', 'the octopus snake swam off'), 'chicken': ('🐔 THE CHICKEN IS LOOSE 🐔 catch it and you are faster for an hour', 'the chicken got away')}
KIND_CODE    = {'cop': 2, 'demon': 3, 'constrictor': 4, 'ev8dor': 5, 'train': 6, 'bullworm': 7, 'huntworm': 8, 'octopus': 9, 'tentacle': 10, 'ninja': 11, 'twoface': 12, 'chicken': 13} # sent with a snake's name, 1 for any other bot and 0 for players
FREE_BOOST   = ('cop', 'demon', 'huntworm', 'tentacle', 'ninja', 'constrictor', 'twoface', 'train')
KILL_FEATS   = {'cop': 'cops', 'demon': 'demons', 'octopus': 'octos', 'tentacle': 'arms', 'bullworm': 'bulls', 'huntworm': 'hunters', 'ninja': 'ninjas', 'constrictor': 'constrictors', 'twoface': 'twofaces', 'ev8dor': 'ev8dors', 'train': 'trains', 'chicken': 'chickens'} # what killing each special counts toward, see progress.FEATS
MAX_STARS    = 5     # wanted level, one star per cop killed this life
COP_NAMES    = ('Ofc. Donut', 'Sgt. Bacon', 'Deputy Dawg', 'Lt. Badge', 'Ofc. Krupke', 'Sgt. Siren')
DEMON_MAX    = 500   # the demon never grows past this
RING_MAX     = 6000  # longest loop of body that counts as a ring of fire, a giant snake closes bigger ones by accident
FLIP_CLEAR   = 800   # Two-Face won't swap ends with a player this close to the new head
CONSTRICT_FROM = 400 # the Constrictor starts hunting at this length
STRIKE       = 1.6   # how much faster than a boost it whips around its prey
SQUEEZE      = 14    # most units per second its ring closes in
NINJA_MAX    = 400   # the ninja stays small enough to turn on a dime
NINJA_TURNS  = (0, 0.35, -0.35, 0.8, -0.8, 1.4, -1.4, 2.2, -2.2, 3.1, -3.1) # headings it tries out, away from where it is going
BULL_LEN     = 300   # the bull worm is always this long
BULL_R       = 40    # and this fat
BULL_SPEED   = 1.45  # and this much faster than everyone
BULL_KILL    = 10_000 # only a snake at least this long can kill the bull worm
HUNT_LEN     = 250    # the hunter worm is always this long
HUNT_FROM    = 25_000 # it shows up while any snake is longer than this, and goes after the longest
OCTO_LEN     = 3000   # what the octopus snake's big face is worth
OCTO_R       = 150    # its radius, the client has the same (too big for the wire)
OCTO_SPEED   = 0.35   # how slowly it drifts
CHICKEN_R    = 20     # the chicken's radius, it never grows
CHICKEN_SPEED = 520   # units per second, all the time: a good deal faster than a boost
CHICKEN_LOOK = [0, 0, 0, 22, 0, 0] # it goes up in feathers, the pillow fight burst in progress.py
HOP          = 0.8    # seconds it flutters over whatever is in the way when it is cornered
HOP_REST     = 4      # seconds from one hop to the next, the time to catch it
HOP_SOON     = 8      # it hops with less than this many steps of dodge left to live
ARMS         = 8
ARM_LEN      = 400    # length each arm counts as
ARM_REACH    = 700    # how far from the middle an arm goes
ARM_PTS      = 28     # body points along an arm
ARM_SPIN     = 0.004  # radians per tick the arms turn around the face, the client has the same
MARKED       = ('cop', 'demon', 'bullworm', 'huntworm', 'octopus', 'chicken') # always on the minimap
BOSSES       = ('demon', 'bullworm', 'huntworm', 'octopus', 'tentacle', 'ninja', 'constrictor', 'twoface') # they fight each other
WORMS        = ('demon', 'bullworm', 'huntworm', 'octopus', 'tentacle') # the constrictor never goes after these
NO_FIGHT     = ('cop', 'demon', 'bullworm', 'train', 'chicken') # bosses do not go after these: they cannot hurt them, the law is left alone and the chicken is for the others
GRUDGE       = 2500  # how far a boss with nobody near goes looking for another one
CROWN_SLOW   = 0.8   # speed while carrying the crown
CROWN_REACH  = 40    # pickup distance beyond the head radius
ZONES        = {'zippy': 1.6, 'mud': 0.45, 'lag': 1.0, 'safe': 1.0, 'zoomin': 1.0, 'zoomout': 1.0, 'microwave': 1.0} # kind -> speed multiplier, lag also delays and wobbles steering, nothing kills a head inside safe, microwave shrinks
ZONE_ZOOM    = {'zoomin': 1.7, 'zoomout': 0.55} # camera zoom while your head is in one of these
ZONE_LIFE    = (180, 360) # seconds a zone stays before it moves on (one of each kind at a time, never overlapping)
MICROWAVE    = 0.04     # share of its length a snake loses per second inside a microwave
LAG_TICKS    = 10       # steering delay inside a lag zone
HOLE_LIFE    = 180      # seconds the wormhole pair stays before it moves somewhere else
HOLE_R       = 70       # how far from the middle of a doorway a head still goes through it, the client has the same
MINE_COUNT   = 18
MINE_LOSS    = 0.75     # share of length a mine blows off
POWERS       = {'magnet': (15, 3), 'speed': (10, 3), 'ghost': (10, 2), 'double': (15, 3), 'shield': (20, 2), 'frenzy': (2, 1), 'lsd': (8, 2), 'rush': (3, 0), 'repel': (10, 2), 'katana': (5, 0.3), 'drumstick': (3600, 0)} # kind -> (seconds, spawn weight)
POWER_KINDS  = tuple(POWERS)
POWER_BITS   = {k: 1 << i for i, k in enumerate(POWER_KINDS[:8])} # the katana and the drumstick go in the flags, see head_bytes
POWER_BITS['repel'] = POWER_BITS.pop('frenzy') # they share one byte on the wire, and nobody draws a frenzy on a snake
DRUMSTICK    = (1.05, 1.1) # how much faster what the chicken drops makes you, cruising and boosting, the client has the same
WATCH_ZOOM   = (0.25, 2.5) # how far a spectator can zoom out and in
POWER_COUNT  = 8    # power-ups lying around the arena at once
POWER_REACH  = 30   # pickup distance beyond the head radius
MAGNET_REACH = 150  # orb pickup reach beyond the head radius with a magnet
REPEL_REACH  = 900  # how far from the head repel pushes orbs away, about a screen
REPEL_PUSH   = 700  # units per second it pushes the ones right at the head
GRACE        = 1.5  # seconds a popped shield keeps protecting
ZOOM_EASE    = 0.8  # seconds for the camera zoom to ease most of the way, the client uses the same
TRAIN_GAP    = 20    # space between the train's side and the wall
TRAIN_LEAN   = 110   # how far off its track it leans for an orb
TRAIN_RING   = ARENA_R - 36 - TRAIN_GAP # radius of the lap a grown train rides, the client has the same
LAP_SCORE    = (math.tau * TRAIN_RING / SEG) ** (1 / 0.82) # length at which its body goes all the way around, see Snake.points
OURO_TICKS   = 9 * TICK_RATE # how long the arena holds still while the train eats its own tail, the client's show is as long
OURO_WIDE    = ARENA_R * 0.7 # a player's own ouroboros counts when the whole loop stays this far from the middle
GEMS         = 4      # kinds of gem, sent as the colors after COLORS
GEM_EVERY    = 3      # body points per gem
GEM_LIFE     = 240    # seconds
GEMS_LEFT    = 0.25   # a fresh train comes once only this share of the gems is left
RUSH         = 1.35   # speed for a few seconds after eating a gem, the client has the same
PIT_GAP      = (900, 1800) # seconds between black holes, a good deal longer than between raids
PIT_STAY     = (180, 300)  # seconds one stays in the middle
PIT_OPEN     = 8      # seconds it takes to open up, and half that to collapse
PIT_R        = 90     # radius it starts with
PIT_MAX      = 900    # and the most it grows to
PIT_OURO     = 2250   # the most a supermassive one grows to, it grows that much faster as well
PIT_SUPER    = 1 / 3  # chance that one opened by an ouroboros is supermassive
PIT_FOOD     = 60     # how much the square of its radius grows per length eaten
PIT_PULL     = (330, 600) # units per second it drags a head in at its rim, when it opens and at full size: more than cruising, and once it has grown more than a boost
PIT_DRIFT    = 30     # units per second the orbs at the end of its reach drift in, on top of its pull
PIT_CLEAR    = 2350   # its reach at full size, nothing spawns inside
PIT_SPIN     = 0.6    # share of its reach in which riding around it charges the slingshot, the client has the same
PIT_FREE     = ('demon', 'train', 'bullworm', 'octopus', 'tentacle') # too heavy to care
PARTY_GAP    = (420, 1080) # seconds between parties
PARTY_STAY   = (25, 40)    # seconds one lasts
SLING        = 1.8    # speed of a slingshot, the client has the same
SLING_FROM   = 1.5    # radians to ride around it before it flings you, the client has the same
Q            = 4    # positions go over the wire as int16 in quarter units

# binary frame layout, little endian (decoded by static/game.js)
F_HEAD   = struct.Struct('<BIHB')        # type 1, tick, zoom * 10000, flags (1 me, 2 cam, 4 json extras), then me or cam, then the extras (u32 length + json), snakes, gone, orbs added, orbs removed, orbs eaten, orbs moved
F_ME     = struct.Struct('<IIH')         # my snake id, length, kills
F_CAM    = struct.Struct('<hh')          # spectator camera
F_SNAKE  = struct.Struct('<IhhHIBBHBB')  # id, x, y (quarter units), angle (u16 turn), length, radius * 4, flags (1 boost, 2 eating, 4 slingshot, 8 katana, 16 drumstick), points, tail frac * 255, power-up bits
F_PTS    = struct.Struct('<BH')          # point mode (0 none, 1 full, 2 delta, 3 full wide), count
F_ORB    = struct.Struct('<IhhHB')       # id, x, y, value * 100, color
F_EAT    = struct.Struct('<II')          # orb id, snake id (0 the black hole)
F_MOVE   = struct.Struct('<Ihh')         # orb id, x, y
U16      = struct.Struct('<H')
U32      = struct.Struct('<I')
I16x2    = struct.Struct('<hh')
GET_Y    = itemgetter(1)


def angle_diff(a: float, b: float) -> float:
	'''Signed smallest difference b - a in radians.'''

	return (b - a + math.pi) % (2 * math.pi) - math.pi


def quant(v: float) -> int:
	'''A world coordinate as an int16 in quarter units.'''

	return max(-32768, min(32767, round(v * Q)))


def view_factor(w: int, h: int) -> float:
	'''Extra zoom out for small screens, the client applies the same.'''

	return min(1.0, max(0.7, min(w, h) / 700))


def zoom_for(r: float) -> float:
	'''Camera zoom for a head radius: eases out as the snake grows, capped so others never turn into specks.'''

	return max(0.5, 1 / (1 + (r - 8) / 28))


class Snake:
	'''One snake in the arena, controlled by a player or a bot.'''

	def __init__(self, sid: int, name: str, color: str, x: float, y: float, ang: float, persona: str = None, uid: int = None):
		self.id        = sid
		self.name      = name
		self.color     = color
		self.persona   = persona # None for players
		self.uid       = uid     # acid-arcade-db user id of a signed in player, None for guests and bots
		self.ip        = None    # player's address, for the per address snake limit
		self.look      = None    # cosmetics as [skin, hat, trail, burst, item, paint] indexes, None for the plain look
		self.powers    = 0       # power-ups picked up this life
		self.sweep     = 0.0     # radians ridden around the black hole
		self.sling     = 0       # flung out of it until this tick
		self.traps     = 0       # snakes this one fully surrounded this life
		self.trapped   = set()   # ids of the snakes it already got a trap for
		self.multi     = 0       # most snakes it had surrounded at the same moment this life
		self.bigger    = False   # killed a snake longer than itself this life
		self.rank1     = False   # led the live top 10 this life
		self.fast      = False   # reached length 1,000 in its first 5 minutes
		self.left      = False   # the player disconnected, rather than died
		self.x         = x
		self.y         = y
		self.ang       = ang
		self.want      = ang
		self.boost     = False
		self.boosting  = False
		self.score     = float(START_SCORE)
		self.seq       = 0
		self.acc       = 0.0
		self.shed      = 0.0
		self.alive     = True
		self.kills     = 0
		self.eaten     = 0
		self.best      = START_SCORE
		self.big_kill  = 0
		self.born      = time.time()
		self.eat_tick  = -99
		self.killer    = None
		self.killer_id = None
		self.nemesis   = None  # player: id of the snake that killed them last life
		self.stars     = 0     # player: wanted level
		self.feats     = {}    # progress.FEATS column -> count this life
		self.flip_at   = 0     # Two-Face: tick it may turn itself around again, the chicken: tick it may hop again
		self.bbox      = (x, y, x, y)
		self.target    = None # bot: orb id it is heading for
		self.think_at  = 0
		self.fx        = {} # power-up kind -> tick it runs out
		self.r         = 8.0   # radius, refreshed every tick
		self.ghost     = False # refreshed every tick
		self.crown_t   = 0     # ticks the crown has been on this snake's tail in the current hold
		self.crown_best = 0    # longest crown hold this life, in seconds
		self.wants     = deque(maxlen=LAG_TICKS) # recent headings, for lag zones
		self.ouch      = []    # this tick: things that happened to this snake, for its player's client
		self.prey      = None  # constrictor and bull worm: snake id it is after
		self.coil      = 0     # bull worm: tick it picks a new victim
		self.strike    = False # constrictor: whipping a ring around its prey right now
		self.squeeze   = 0     # constrictor: radius its closed ring is down to, 0 while there is none
		self.mark      = None  # bot: (x, y) it is circling to trap the demon
		self.held      = None  # demon: (snake id, x, y) of the closed ring around its head and the ring's middle
		self.host      = None  # octopus and its arms: the octopus's snake id
		self.arm       = 0     # arm: which of the eight
		self.body      = deque()
		for i in range(self.points() + 1):
			self.body.append((x - math.cos(ang) * SEG * (i + 1), y - math.sin(ang) * SEG * (i + 1)))
		self.seq = len(self.body)

	def feat(self, name: str):
		'''Count one of progress.FEATS for this life.'''

		self.feats[name] = self.feats.get(name, 0) + 1

	def age(self) -> int:
		'''Seconds this snake has been alive.'''

		return int(time.time() - self.born)

	def points(self) -> int:
		'''Body points this length should have.'''

		return 4 if self.persona in ('octopus', 'chicken') else min(MAX_POINTS, int(6 + self.score ** 0.82))

	def radius(self) -> float:
		'''Body radius, grows with length.'''

		return BULL_R if self.persona == 'bullworm' else OCTO_R if self.persona == 'octopus' else CHICKEN_R if self.persona == 'chicken' else 8 + min(28, self.score ** 0.5 * 0.42)

	def turn_rate(self) -> float:
		'''Radians per second, big snakes turn wider.'''

		return 5.2 / (1 + (self.radius() - 8) / 12) * (2.5 if self.squeeze or self.strike else 4 if self.persona == 'chicken' else 1) # a constrictor at work bends tighter


class Client:
	'''A websocket viewer: what it has already been sent, so frames only carry changes.'''

	def __init__(self):
		self.sid    = None
		self.cam    = (0.0, 0.0)
		self.view   = (1280, 800)
		self.snakes = {} # snake id -> seq last sent
		self.meta   = set()
		self.orbs   = set()
		self.seen   = 0 # tick of the last frame
		self.fresh  = True
		self.hold   = 0 # tick until which the camera stays where the player died
		self.zoom   = 1.0
		self.ztick  = 0
		self.powers = None
		self.fxsent = None
		self.mines  = None
		self.zver   = -1
		self.pit    = None # the black hole as last sent
		self.cver   = -1
		self.nseq   = -1
		self.hver   = -1
		self.nemesis = None # snake id that killed this player last
		self.marks  = None # (revenge target, wanted stars) last sent
		self.watch  = None # observe mode: snake id to follow, 0 for the leader, None while not observing
		self.wide   = 1.0  # observe mode: the spectator's own zoom, on top of the one for the snake they follow
		self.wsent  = None # observe mode: snake id last sent as the one being followed


class Arena:
	'''The one global arena.'''

	def __init__(self, on_death=None):
		self.tick      = 0
		self.snakes    = {}
		self.orbs      = {} # id -> [x, y, value, color index, expires tick or 0]
		self.orb_cells = {}
		self.moved     = {} # orb id -> tick it was last pushed or pulled along
		self.next_id   = 1
		self.next_orb  = 1
		self.grid      = {} # collision cell -> {(snake id, point seq): (snake, x, y)}, kept up to date as points come and go
		self.heads     = {}
		self.clients   = set()
		self.on_death  = on_death
		self.bot_frac  = random.uniform(0.6, 1.0)
		self.bot_gates = [] # ticks before which a killed bot's slot stays empty
		self.top       = []
		self.minimap   = []
		self.fallen    = {} # player snake id -> its snake, until its client picks up the death
		self.events    = []
		self.deaths    = [] # this tick: (x, y, color index, burst style) of snakes with a death burst cosmetic
		self.sucked    = [] # this tick: ids of the snakes the black hole swallowed
		self.powers    = {} # id -> [x, y, kind]
		self.cache     = {} # per tick: snake id -> encoded head record, ('b', id) -> encoded full body
		self.players   = 0
		self.next_pow  = 1
		self.next_thing = 1
		self.zones     = [] # [id, x, y, radius, kind, until tick]
		self.zver      = 0  # bumped when the zones change
		self.hole      = None # [ax, ay, bx, by, tick it moves on]: the one wormhole, two linked mouths like a pair of portals
		self.exits     = {}   # snake id -> (x, y, newest body seq when it went in), while the rest of its body follows through
		self.hver      = 0    # bumped when the wormhole moves
		self.mines     = {} # id -> (x, y)
		self.booms     = [] # this tick: (x, y) of mines that went off
		self.crown_pos = None # (x, y) while the crown lies on the floor
		self.crown_by  = None # snake id carrying it on its tail
		self.cver      = 0    # bumped when the crown changes hands
		self.special_gates = [] # (tick, persona): a dead special comes back after this tick
		self.raids     = {k: [False, int(random.uniform(*off) * TICK_RATE)] for k, (off, _) in RAIDS.items()} # persona -> [on, tick it flips]
		self.news      = (0, '') # (sequence, text) of the latest announcement, shown to everyone
		self.octo      = None    # the octopus snake while it is here
		self.ouro      = None    # while the train eats its own tail: [ticks left, its snake id, its gems as x, y, color, ... from the tail up]
		self.gems      = set()   # ids of the gems it left, until a fresh train may come
		self.gem_count = 0
		self.pit       = None    # the black hole in the middle: [radius, reach, pull], None while there is none
		self.pit_mass  = 0.0     # length it has eaten
		self.pit_max   = PIT_MAX # the most this one grows to
		self.pit_clear = PIT_CLEAR # nothing spawns this close to it
		self.pit_from  = int(random.uniform(*PIT_GAP) * TICK_RATE) # tick it opens
		self.pit_until = 0       # tick it is gone again
		self.party     = [False, int(random.uniform(*PARTY_GAP) * TICK_RATE)] # [on, tick it flips]
		self.hunting   = None    # snake id the hunter worm is after
		self.hunt_spent = None   # target whose hunter was killed: no second one comes for them
		for _ in range(NATURAL_ORBS):
			self.spawn_orb()
		for _ in range(SPECIALS['ev8dor']):
			self.spawn(self.free_name('ev8dor'), None, 'ev8dor')
		for kind in ('ninja', 'constrictor', 'twoface'):
			self.spawn(self.free_name(kind), None, kind)
		for _ in range(int(CAP * self.bot_frac * 0.8)):
			self.spawn_bot()
		for _ in ZONES:
			self.spawn_zone()
		self.spawn_hole()
		for _ in range(MINE_COUNT):
			self.spawn_mine()
		self.crown_pos = self.random_spot(ARENA_R * 0.6)

	def add_orb(self, x: float, y: float, value: float, color: int, life: float = 0) -> int:
		'''Drop an orb in the arena.'''

		oid = self.next_orb
		self.next_orb += 1
		self.orbs[oid] = [x, y, value, color, self.tick + int(life * TICK_RATE) if life else 0]
		self.orb_cells.setdefault((int(x // ORB_GRID), int(y // ORB_GRID)), set()).add(oid)
		return oid

	def bot_think(self, s: Snake):
		'''Pick a heading and boost state for a bot.'''

		r     = s.radius()
		dist  = math.hypot(s.x, s.y)
		boost = False
		want  = s.want
		# personality first
		threat = None
		prey   = None
		for o in self.near_heads(s.x, s.y, 2):
			if o is s or not o.alive:
				continue
			d = math.hypot(o.x - s.x, o.y - s.y)
			if d < 420 and o.score > s.score * 1.2 and (threat is None or d < threat[0]):
				threat = (d, o)
			if d < 520 and o.score < s.score * 1.5 and (prey is None or d < prey[0]):
				prey = (d, o)
		plan = self.raids['demon'][0] and s.persona not in SPECIALS and s.persona != 'train' and self.face_demon(s)
		plan = plan or (THINK[s.persona](self, s) if s.persona in THINK else None)
		if plan:
			want, boost = plan
		elif s.persona == 'coward' and threat:
			o = threat[1]
			want  = math.atan2(s.y - o.y, s.x - o.x) + random.uniform(-0.3, 0.3)
			boost = s.score > 30 and threat[0] < 220
		elif s.persona == 'hunter' and prey and s.score > 25:
			d, o = prey
			lead = min(220, d * 0.8) + o.radius() * 3
			want  = math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x)
			boost = d < 300 and s.score > 40
		elif self.crown_pos and (self.crown_pos[0] - s.x) ** 2 + (self.crown_pos[1] - s.y) ** 2 < 700 ** 2 and self.reachable(s, *self.crown_pos):
			want  = math.atan2(self.crown_pos[1] - s.y, self.crown_pos[0] - s.x)
		elif (pw := self.near_power(s, 500)):
			want  = math.atan2(pw[1] - s.y, pw[0] - s.x)
			boost = 'speed' in s.fx
		else:
			orb = self.orbs.get(s.target)
			if orb is None or random.random() < 0.05 or not self.reachable(s, orb[0], orb[1]):
				s.target = self.best_orb(s)
				orb = self.orbs.get(s.target)
			if orb:
				want = math.atan2(orb[1] - s.y, orb[0] - s.x)
			else:
				want = s.ang + random.uniform(-0.8, 0.8)
			if s.persona == 'booster':
				boost = s.score > 40 and (self.tick // 40 + s.id) % 4 == 0
			boost = boost or 'speed' in s.fx
		# stay inside the arena
		if s.persona != 'train' and dist > ARENA_R - (350 + r * 4):
			back = math.atan2(-s.y, -s.x)
			if abs(angle_diff(s.ang, back)) > 1.2:
				want = back
		if s.persona in ('demon', 'octopus'): # nothing can stop them, so they never swerve
			s.want, s.boost = want, boost
			return
		if s.squeeze: # wound around its prey, nothing makes it let go
			s.want, s.boost = want, boost
			return
		if s.persona == 'chicken' and s.ghost: # in the air, straight on
			return
		if s.persona in ('ninja', 'constrictor', 'train', 'chicken'):
			s.want, s.boost = self.dodge(s, want, boost)
			return
		# avoid bodies ahead: probe straight, left and right
		look = 45 + r * 3 + (60 if s.boosting else 0)
		ahead = self.blocked(s, s.ang, look)
		if ahead or self.blocked(s, want, look):
			left  = self.blocked(s, s.ang - 0.9, look)
			right = self.blocked(s, s.ang + 0.9, look)
			if left and right and s.persona == 'twoface' and self.flip(s): # cornered? it just leaves the other way
				return
			if left and right:
				want = s.ang + math.pi * 0.8
			elif left:
				want = s.ang + 1.3
			else:
				want = s.ang - 1.3
			boost = boost and not ahead
		s.want  = want
		s.boost = boost

	def think_cop(self, s: Snake):
		'''Cop: run down the nearest player (anyone else will do), cutting them off, siren on when close.'''

		best = None
		for o in self.snakes.values():
			if o is s or not o.alive or o.persona in SPECIALS:
				continue
			d = math.hypot(o.x - s.x, o.y - s.y)
			w = d * (0.35 if o.persona is None else 1) / (1 + o.stars) # players look three times closer, wanted ones closer still
			if d < 2600 + o.stars * 1000 and (best is None or w < best[0]):
				best = (w, d, o)
		if not best:
			return None
		_, d, o = best
		lead = min(280, d * 0.6) + o.r * 2
		return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), d < 650 + o.stars * 250

	def think_demon(self, s: Snake):
		'''Demon: hunt whatever is closest, boosting in bursts so there is a moment to get away.'''

		best = None
		for o in self.near_heads(s.x, s.y, 4):
			if o is s or not o.alive or o.persona in ('demon', 'train', 'bullworm', 'chicken'):
				continue
			d = math.hypot(o.x - s.x, o.y - s.y)
			w = d * (0.6 if o.persona in BOSSES else 1)
			if best is None or w < best[0]:
				best = (w, d, o)
		if not best:
			return self.grudge(s)
		_, d, o = best
		lead = min(200, d * 0.5)
		return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), d < 500 and (self.tick // 60 + s.id) % 2 == 0

	def rival(self, s: Snake, o: Snake) -> bool:
		'''True when a boss may go after a snake: anyone it could kill, other bosses too.'''

		return o is not s and o.alive and o.persona not in NO_FIGHT and not (s.persona == 'constrictor' and o.persona in WORMS) and (s.host is None or o.host != s.host) and not (o is self.octo and any(a.persona == 'tentacle' for a in self.snakes.values()))

	def grudge(self, s: Snake):
		'''A boss with nobody near: half of the time it sets off for the closest other boss.'''

		if (self.tick // (30 * TICK_RATE) + s.id) % 2:
			return None
		o = min((o for o in self.snakes.values() if o.persona in BOSSES and self.rival(s, o)), key=lambda o: math.hypot(o.x - s.x, o.y - s.y), default=None)
		if not o or math.hypot(o.x - s.x, o.y - s.y) > GRUDGE:
			return None
		return math.atan2(o.y - s.y, o.x - s.x), False

	def think_ninja(self, s: Snake):
		'''The ninja: cuts off other bosses that come near, and otherwise minds its own business.'''

		o = min((o for o in self.near_heads(s.x, s.y, 3) if o.persona in BOSSES and self.rival(s, o)), key=lambda o: math.hypot(o.x - s.x, o.y - s.y), default=None)
		if not o:
			return self.grudge(s)
		d    = math.hypot(o.x - s.x, o.y - s.y)
		lead = min(260, d * 0.7) + o.r * 3
		return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), d < 600

	def face_demon(self, s: Snake):
		'''Any normal bot near the demon: one that is longer and long enough for a ring runs a circle to close it in, the rest get away.'''

		o = next((o for o in self.near_heads(s.x, s.y, 3) if o.persona == 'demon'), None)
		d = math.hypot(o.x - s.x, o.y - s.y) if o else 9999
		if d > 750:
			s.mark = None
			return None
		ring = min(320, s.points() * SEG / math.tau * 0.8) # the body goes round one and a quarter times
		if s.score > o.score * 1.2 and ring > 170:
			if s.mark is None or math.hypot(o.x - s.mark[0], o.y - s.mark[1]) > ring * 2:
				s.mark = (o.x, o.y)
			a = math.atan2(s.y - s.mark[1], s.x - s.mark[0]) + 0.6
			return math.atan2(s.mark[1] + math.sin(a) * ring - s.y, s.mark[0] + math.cos(a) * ring - s.x), False
		if d > 500:
			return None
		return math.atan2(s.y - o.y, s.x - o.x) + random.uniform(-0.2, 0.2), d < 260 and s.score > 30

	def dodge(self, s: Snake, want: float, hunting: bool = False) -> tuple:
		'''The ninja's brain, the Constrictor has it too: play out a second and a half of each heading, slow and boosting, against every body around and where every
		head is going, then take the one that lives longest with the most room left to get out. With nothing near it just goes where it wants. A hunter boosts, holds its line harder and doesn't mind
		getting close to heads. The train has it as well, but only players can hurt it so it looks at nothing else. The chicken
		has only the one speed, and hops over what it can't get around.'''

		chick = s.persona == 'chicken'
		reach = 11 if chick else 7 # it covers more ground
		size  = GRID / 2
		train = s.persona == 'train'
		fear  = lambda o: o is not s and not o.ghost and o.persona != 'chicken' and not (train and o.persona)
		cx, cy = int(s.x // GRID), int(s.y // GRID)
		taken = set() # half size cells it would die in
		close = set() # and the ones uncomfortably near that
		for gx in range(cx - reach, cx + reach + 1):
			for gy in range(cy - reach, cy + reach + 1):
				if (gx - cx) ** 2 + (gy - cy) ** 2 > reach * reach + 4:
					continue
				for (_, seq), (o, x, y) in self.grid.get((gx, gy), {}).items():
					if (seq & 1 or o.host is not None) and fear(o): # points overlap, every other one will do
						m = o.r + s.r + 16
						k = ((o.r + s.r) * 0.78 + 10) ** 2
						for ix in range(int((x - m) // size), int((x + m) // size) + 1):
							for iy in range(int((y - m) // size), int((y + m) // size) + 1):
								d = ((ix + 0.5) * size - x) ** 2 + ((iy + 0.5) * size - y) ** 2
								if d < k:
									taken.add((ix, iy))
								elif d < m * m:
									close.add((ix, iy))
		for x, y in self.mines.values() if not train and not chick else ():
			if abs(x - s.x) < 450 and abs(y - s.y) < 450:
				m = s.r + 40
				for ix in range(int((x - m) // size), int((x + m) // size) + 1):
					for iy in range(int((y - m) // size), int((y + m) // size) + 1):
						taken.add((ix, iy))
		heads = [(o.x, o.y, math.cos(o.ang) * v, math.sin(o.ang) * v, o.r + s.r + 14) for o in self.near_heads(s.x, s.y, 3) if fear(o) and o.alive and o is not self.octo and math.hypot(o.x - s.x, o.y - s.y) < 750 for v in ((BOOST_SPEED if o.boosting else SPEED) * DT,)]
		edge  = (ARENA_R - (s.r + 6 if train else s.r * 2 + 30)) ** 2
		octo  = None if train else self.octo
		if train and not taken and not heads:
			return want, hunting
		if not taken and not heads and not octo and s.x * s.x + s.y * s.y < (ARENA_R - 600) ** 2:
			return want, hunting
		slow  = [z for z in self.zones if not train and not chick and z[4] in ('mud', 'lag', 'microwave')]
		turn  = s.turn_rate() * DT * 2
		best  = None
		lived = 0
		for boost in (True, False) if hunting else (False,) if chick else (False, True):
			step = (CHICKEN_SPEED if chick else BOOST_SPEED * (STRIKE if s.strike else 1) if boost else SPEED) * DT * 2
			for off in NINJA_TURNS:
				aim, x, y, a = want + off, s.x, s.y, s.ang
				room = 260.0 # closest it gets to any head on the way
				near = 0     # steps spent uncomfortably close
				for k in range(1, 19): # two ticks at a time
					a += max(-turn, min(turn, angle_diff(a, aim)))
					x += math.cos(a) * step
					y += math.sin(a) * step
					cell = (int(x // size), int(y // size))
					near += cell in close
					if cell in taken or x * x + y * y > edge or (octo and (x - octo.x) ** 2 + (y - octo.y) ** 2 < (OCTO_R + s.r + 40) ** 2):
						break
					hit = False
					for hx, hy, vx, vy, m in heads:
						t = max(0.0, min(k * 2, ((x - hx) * vx + (y - hy) * vy) / (vx * vx + vy * vy))) # the nearest point of the path it has laid by then
						d = math.hypot(x - hx - vx * t, y - hy - vy * t) - m
						if d < 0:
							hit = True
							break
						room = min(room, d)
					if hit:
						break
				else:
					k = 20
				lived = max(lived, k)
				score = k * 100 - near * 40 - abs(angle_diff(s.want, aim)) * 40 + room * (0.2 if hunting else 1.5) - abs(off) * (200 if hunting else 25) - (40 if boost != hunting else 0) # sticking with the last choice keeps it from dithering between left and right
				if any((x - z[1]) ** 2 + (y - z[2]) ** 2 < (z[3] + 60) ** 2 for z in slow):
					score -= 250
				if k == 20 and (best is None or score + 12 * 10 * (1 if hunting else 5) > best[0]): # it lives and could still be the best: how many ways out are there from where it ends up
					for i in range(12):
						c, n = math.cos(i * math.tau / 12) * size, math.sin(i * math.tau / 12) * size
						for q in range(1, 11):
							if (int((x + c * q) // size), int((y + n * q) // size)) in taken or (x + c * q) ** 2 + (y + n * q) ** 2 > edge:
								break
						score += q * (1 if hunting else 5)
				if best is None or score > best[0]:
					best = (score, aim, boost)
				if score > 2800: # where it was going is wide open
					return best[1], best[2]
		if chick and lived < HOP_SOON and self.tick >= s.flip_at:
			s.fx['ghost'] = self.tick + int(HOP * TICK_RATE)
			s.flip_at     = self.tick + HOP_REST * TICK_RATE
			return best[1], False
		if lived < 5: # nowhere to go: turn hard away from the closest body
			pts = [(x, y) for gx in range(cx - 2, cx + 3) for gy in range(cy - 2, cy + 3) for o, x, y in self.grid.get((gx, gy), {}).values() if fear(o)]
			if pts:
				x, y = min(pts, key=lambda p: (p[0] - s.x) ** 2 + (p[1] - s.y) ** 2)
				return math.atan2(s.y - y, s.x - x), False
		return best[1], best[2]

	def think_huntworm(self, s: Snake):
		'''Hunter worm: chase the one snake it was sent for, aiming where it is going, and boost in to cut it off.'''

		o = self.snakes.get(self.hunting)
		if not o:
			return None
		d = math.hypot(o.x - s.x, o.y - s.y)
		lead = min(400, d * 0.7) + o.r * 3
		return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), d < 900

	def think_bullworm(self, s: Snake):
		'''Bull worm: pick a victim and charge straight at it, sticking with the choice for a few seconds so it overshoots and comes round again.'''

		o = self.snakes.get(s.prey)
		if not o or not o.alive or self.tick >= s.coil:
			o, best = None, None
			for t in self.snakes.values():
				if not self.rival(s, t):
					continue
				d = math.hypot(t.x - s.x, t.y - s.y) * (0.5 if t.persona is None or t.persona in BOSSES else 1)
				if d < 1600 and (best is None or d < best):
					o, best = t, d
			s.prey, s.coil = (o.id if o else None), self.tick + 3 * TICK_RATE
		if not o:
			return None
		return math.atan2(o.y - s.y, o.x - s.x), False

	def think_twoface(self, s: Snake):
		'''Two-Face: goes after whoever is close to either of its heads, and swaps ends when the other one is nearer.'''

		tx, ty = s.body[-1]
		best   = None
		for o in (o for x, y in ((s.x, s.y), (tx, ty)) for o in self.near_heads(x, y, 2)):
			if not self.rival(s, o):
				continue
			d, t = math.hypot(o.x - s.x, o.y - s.y), math.hypot(o.x - tx, o.y - ty)
			w = min(d, t) * (0.5 if o.persona is None or o.persona in BOSSES else 1)
			if min(d, t) < 600 and (best is None or w < best[0]):
				best = (w, d, t, o)
		if not best:
			return self.grudge(s)
		_, d, t, o = best
		if t + 120 < d and self.tick >= s.flip_at and self.flip(s):
			d = t
		lead = min(220, d * 0.7) + o.r * 2
		return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), d < 320

	def flip(self, s: Snake) -> bool:
		'''Turn Two-Face around on the spot: the tail becomes the head. False when it can't right now.'''

		if s.id in self.exits or len(s.body) < 3:
			return False
		tx, ty = s.body[-1]
		if any(o.persona is None and (o.x - tx) ** 2 + (o.y - ty) ** 2 < FLIP_CLEAR ** 2 for o in self.snakes.values()): # its head would come out of nowhere
			return False
		pts = [(s.x, s.y), *s.body]
		for i, (x, y) in enumerate(s.body):
			self.grid_drop(s, s.seq - i, x, y)
		pts.reverse()
		s.x, s.y = pts[0]
		s.ang    = s.want = math.atan2(pts[0][1] - pts[1][1], pts[0][0] - pts[1][0])
		s.acc    = 0.0
		s.boost  = False
		s.body   = deque(pts[1:])
		s.seq   += len(s.body) + 1 # a jump this big makes every client take the whole body again
		for i, (x, y) in enumerate(s.body):
			self.grid_add(s, s.seq - i, x, y)
		s.flip_at = self.tick + 2 * TICK_RATE
		return True

	def think_octopus(self, s: Snake):
		'''Octopus snake: the big face drifts toward the nearest player (or anyone else when there are none).'''

		near = min((o for o in self.snakes.values() if self.rival(s, o)), key=lambda o: (o.persona is not None, math.hypot(o.x - s.x, o.y - s.y)), default=None)
		return (math.atan2(near.y - s.y, near.x - s.x) if near else s.ang), False

	def think_tentacle(self, s: Snake):
		'''An arm of the octopus: wave about on its own side, and lunge at any head that comes within reach there.'''

		h    = self.octo
		a    = s.arm * math.tau / ARMS + self.tick * ARM_SPIN
		best = None
		for o in self.near_heads(h.x, h.y, 3):
			if not self.rival(s, o) or abs(angle_diff(a, math.atan2(o.y - h.y, o.x - h.x))) > 0.9 or math.hypot(o.x - h.x, o.y - h.y) > ARM_REACH:
				continue
			d = math.hypot(o.x - s.x, o.y - s.y)
			if best is None or d < best[0]:
				best = (d, o)
		out = math.hypot(s.x - h.x, s.y - h.y)
		if best and OCTO_R + 50 < out < ARM_REACH:
			d, o = best
			lead = min(160, d * 0.5)
			return math.atan2(o.y + math.sin(o.ang) * lead - s.y, o.x + math.cos(o.ang) * lead - s.x), (self.tick // 25 + s.arm) % 3 == 0
		a += math.sin(self.tick * 0.04 + s.arm * 2) * 0.35
		d  = OCTO_R + 260 + math.sin(self.tick * 0.03 + s.arm) * 120
		return math.atan2(h.y + math.sin(a) * d - s.y, h.x + math.cos(a) * d - s.x), False

	def think_ev8dor(self, s: Snake):
		'''EV8DOR: run from anything nearby, and curl up into a ring when it can't get away.'''

		near = None
		for o in self.near_heads(s.x, s.y, 2):
			if o is s or not o.alive:
				continue
			d = math.hypot(o.x - s.x, o.y - s.y)
			if d < 650 and (near is None or d < near[0]):
				near = (d, o)
		if not near:
			return None
		d, o = near
		if d < 380 and s.score >= 60:
			return s.ang + 2.5, False # hard turn every tick: a tight defensive coil
		return math.atan2(s.y - o.y, s.x - o.x) + random.uniform(-0.2, 0.2), d < 260 and s.score > 30

	def think_chicken(self, s: Snake):
		'''The chicken: run away from every head around, and otherwise all over the place.'''

		dx = dy = 0.0
		for o in self.near_heads(s.x, s.y, 3):
			d = math.hypot(s.x - o.x, s.y - o.y)
			if o is not s and 0 < d < 750:
				w   = (2 if o.persona is None else 1) / (d * d)
				dx += (s.x - o.x) * w
				dy += (s.y - o.y) * w
		return (math.atan2(dy, dx) if dx or dy else s.want) + random.uniform(-0.3, 0.3), False

	def think_constrictor(self, s: Snake):
		'''The Constrictor: once it is long enough, race a ring around a smaller snake, then wind the ring in slowly until there is no room left. It leaves the worm bosses alone.'''

		s.strike = False
		if s.score < CONSTRICT_FROM and not s.squeeze:
			s.prey, s.squeeze = None, 0
			return None
		prey = self.snakes.get(s.prey)
		if not prey or math.hypot(prey.x - s.x, prey.y - s.y) > 1100:
			best = None
			for o in self.near_heads(s.x, s.y, 4):
				if not self.rival(s, o) or o.host is not None or o.score > s.score * (0.9 if o.persona in BOSSES else 0.6):
					continue
				d = math.hypot(o.x - s.x, o.y - s.y) * (0.4 if o.persona is None else 0.5 if o.persona in BOSSES else 1) # players first, then other bosses
				if d < 1000 and (best is None or d < best[0]):
					best = (d, o)
			prey = best[1] if best else None
			s.prey, s.mark, s.squeeze = (prey.id if prey else None), None, 0
			if not prey:
				return self.grudge(s)
		b    = s.bbox
		ring = b[0] < prey.x < b[2] and b[1] < prey.y < b[3] and self.closed_ring(s, prey.x, prey.y, (s.r + prey.r) * 2)
		if ring:
			if not s.squeeze:
				s.mark    = (sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))
				s.squeeze = math.hypot(s.x - s.mark[0], s.y - s.mark[1])
			fast = s.squeeze > 120
			lap  = math.tau * s.squeeze / (BOOST_SPEED if fast else SPEED)
			s.squeeze = max(s.r, s.squeeze - min(SQUEEZE, (s.r + prey.r) * 1.2 / lap) * DT * 2) # each lap has to overlap the last one or the prey slips out between them (it thinks every other tick)
			r = s.squeeze
		else:
			s.squeeze, fast = 0, True
			r = min(420, s.points() * SEG / math.tau * 0.8) # the body goes round one and a quarter times
			if s.mark is None or math.hypot(prey.x - s.mark[0], prey.y - s.mark[1]) > r * 1.05:
				s.mark = (prey.x + math.cos(prey.ang) * r * 0.8, prey.y + math.sin(prey.ang) * r * 0.8)
			s.strike = math.hypot(s.x - s.mark[0], s.y - s.mark[1]) < r * 1.7
		a = math.atan2(s.y - s.mark[1], s.x - s.mark[0]) + 0.5
		return math.atan2(s.mark[1] + math.sin(a) * r - s.y, s.mark[0] + math.cos(a) * r - s.x), fast

	def think_train(self, s: Snake):
		'''The train: ride around the arena right along the wall, leaning in for the orbs beside its track, until it has eaten enough to reach its own tail.'''

		dist = math.hypot(s.x, s.y)
		ring = ARENA_R - s.r - TRAIN_GAP
		theta = math.atan2(s.y, s.x)
		way   = self.detour(s, theta, ring)
		if way is not None:
			return way, False
		if dist < ring - 600:
			return theta + random.uniform(-0.3, 0.3), False
		tx, ty = s.body[-1]
		tail   = math.atan2(ty - s.y, tx - s.x)
		if len(s.body) * SEG > ARENA_R * 5 and math.hypot(tx - s.x, ty - s.y) < 600 and abs(angle_diff(s.ang, tail)) < 1:
			return tail, False
		orb = self.orbs.get(s.target)
		if orb is None or random.random() < 0.1:
			s.target = self.best_orb(s)
			orb = self.orbs.get(s.target)
		if orb and abs(angle_diff(s.ang, math.atan2(orb[1] - s.y, orb[0] - s.x))) < 1:
			return math.atan2(orb[1] - s.y, orb[0] - s.x), False
		return theta + math.pi / 2 + max(-0.8, min(0.8, (dist - ring) / 150)), False

	def detour(self, s: Snake, theta: float, ring: float):
		'''The train's way around players lying across its track: the heading that leaves the track the least and is clear of them, None when the track is.'''

		walls = [o.bbox for o in self.snakes.values() if o.persona is None and not o.ghost]
		if not any(b[0] - 900 < s.x < b[2] + 900 and b[1] - 900 < s.y < b[3] + 900 for b in walls):
			return None
		for i, deep in enumerate(range(0, 2400, 150)):
			a      = theta + 0.2
			tx, ty = math.cos(a) * (ring - deep), math.sin(a) * (ring - deep)
			d      = math.hypot(tx - s.x, ty - s.y)
			for k in range(1, int(d // GRID) + 1):
				x, y   = s.x + (tx - s.x) * k * GRID / d, s.y + (ty - s.y) * k * GRID / d
				cx, cy = int(x // GRID), int(y // GRID)
				if any(o.persona is None and not o.ghost for gx in (cx - 1, cx, cx + 1) for gy in (cy - 1, cy, cy + 1) for o, _, _ in self.grid.get((gx, gy), {}).values()):
					break
			else:
				return math.atan2(ty - s.y, tx - s.x) if i else None
		return theta + math.pi # right up against one: back off toward the middle

	def best_orb(self, s: Snake):
		'''The most worthwhile orb near a snake.'''

		best = None
		top  = 0
		low, high = (ARENA_R - s.r - TRAIN_GAP - TRAIN_LEAN, ARENA_R - 50) if s.persona == 'train' else (0, ARENA_R - 200)
		cx, cy = int(s.x // ORB_GRID), int(s.y // ORB_GRID)
		for gx in range(cx - 1, cx + 2):
			for gy in range(cy - 1, cy + 2):
				for oid in self.orb_cells.get((gx, gy), ()):
					o = self.orbs[oid]
					d = math.hypot(o[0] - s.x, o[1] - s.y) + 20
					a = abs(angle_diff(s.ang, math.atan2(o[1] - s.y, o[0] - s.x)))
					v = o[2] / (d * (1 + a))
					if v > top and low <= math.hypot(o[0], o[1]) < high and self.reachable(s, o[0], o[1]):
						top  = v
						best = oid
		return best

	def blocked(self, s: Snake, ang: float, look: float) -> bool:
		'''True when another snake's body (or the edge) sits along a probe from a snake's head.'''

		r     = s.radius()
		train = s.persona == 'train' # only players can hurt it
		for step in (0.5, 1.0):
			px = s.x + math.cos(ang) * look * step
			py = s.y + math.sin(ang) * look * step
			if math.hypot(px, py) > ARENA_R - r * 2:
				return True
			if self.octo and s.host is None and not train and math.hypot(self.octo.x - px, self.octo.y - py) < OCTO_R + r + 14:
				return True
			cx, cy = int(px // GRID), int(py // GRID)
			for gx in range(cx - 1, cx + 2):
				for gy in range(cy - 1, cy + 2):
					cell = self.grid.get((gx, gy))
					if cell:
						for o, bx, by in cell.values():
							if o is not s and not o.ghost and (s.host is None or o.host != s.host) and (bx - px) ** 2 + (by - py) ** 2 < (o.r + r + 14) ** 2 and not (train and o.persona):
								return True
		return False

	def bots(self):
		'''Keep the bot count drifting around its target, once a second.'''

		for kind, raid in self.raids.items():
			if self.tick >= raid[1]:
				self.raid(kind, not raid[0])
		self.special_gates = [g for g in self.special_gates if g[0] > self.tick]
		self.hunt()
		for kind, n in SPECIALS.items():
			if kind in self.raids and not self.raids[kind][0]:
				continue
			if kind == 'huntworm' and (not self.hunting or self.hunt_spent == self.hunting):
				continue
			if kind == 'train' and self.gems:
				continue
			have = sum(1 for s in self.snakes.values() if s.persona == kind) + sum(1 for g in self.special_gates if g[1] == kind)
			for _ in range(n - have):
				self.spawn(self.free_name(kind), None, kind)
		players = sum(1 for s in self.snakes.values() if s.persona is None)
		bots    = [s for s in self.snakes.values() if s.persona not in (None, 'tentacle')]
		self.bot_frac = min(1.0, max(0.5, self.bot_frac + random.uniform(-0.04, 0.04)))
		want = int(round((CAP - players) * self.bot_frac))
		self.bot_gates = [t for t in self.bot_gates if t > self.tick]
		free = want - len(bots) - len(self.bot_gates)
		if free > 0 and random.random() < 0.5:
			for _ in range(1 + free // 4):
				self.spawn_bot()
		elif len(bots) > want + 2 and random.random() < 0.1: # drifted down a lot, someone wanders off
			self.kill(min([b for b in bots if b.persona not in SPECIALS] or bots, key=lambda b: b.score), None, burst=True)

	def build_heads(self):
		'''Index heads, refresh each snake's radius, ghost flag and bounding box for this tick. The box only grows with the head
		between exact recounts every 8 ticks, so it can be a little loose behind the tail but never too tight.'''

		heads = {}
		tick  = self.tick
		for s in self.snakes.values():
			s.r     = r = s.radius()
			s.ghost = 'ghost' in s.fx
			x, y    = s.x, s.y
			if (tick + s.id) % 8 == 0:
				b      = s.body
				s.bbox = (min(min(b)[0], x) - r, min(min(b, key=GET_Y)[1], y) - r, max(max(b)[0], x) + r, max(max(b, key=GET_Y)[1], y) + r)
			else:
				b      = s.bbox
				s.bbox = (min(b[0], x - r), min(b[1], y - r), max(b[2], x + r), max(b[3], y + r))
			if s.host is not None: # the face and its arms are always seen together
				h, m   = self.octo, OCTO_R + ARM_REACH
				s.bbox = (h.x - m, h.y - m, h.x + m, h.y + m)
			heads.setdefault((int(s.x // ORB_GRID), int(s.y // ORB_GRID)), []).append(s)
		self.heads = heads

	def grid_add(self, s: Snake, seq: int, x: float, y: float):
		'''Index one body point.'''

		key  = (int(x // GRID), int(y // GRID))
		cell = self.grid.get(key)
		if cell is None:
			cell = self.grid[key] = {}
		cell[(s.id, seq)] = (s, x, y)

	def grid_drop(self, s: Snake, seq: int, x: float, y: float):
		'''Forget one body point.'''

		key  = (int(x // GRID), int(y // GRID))
		cell = self.grid.get(key)
		if cell is not None:
			cell.pop((s.id, seq), None)
			if not cell:
				del self.grid[key]

	def collide(self, s: Snake):
		'''Check a head against the edge, other heads and other bodies. Returns the killer snake, False for the edge, or None to live.'''

		r = s.r
		if s.persona == 'demon':
			return None
		if s.x * s.x + s.y * s.y > (ARENA_R - r) ** 2:
			return False
		if s.ghost or 'grace' in s.fx or self.zone_at(s.x, s.y) == 'safe':
			return None
		train = s.persona == 'train' # only players can kill it
		if self.octo and s.host is None and not train and (self.octo.x - s.x) ** 2 + (self.octo.y - s.y) ** 2 < (OCTO_R + r * 0.5) ** 2:
			return self.octo
		skip = tuple(o for o in self.snakes.values() if o.id == s.prey) if s.persona == 'constrictor' and s.squeeze else () # the snake a constrictor is crushing can't hurt it
		for o in self.near_heads(s.x, s.y, 1) if s is not self.octo else (): # only a body stops the octopus, not a head
			if o is s or o in skip or not o.alive or o.ghost or (s.host is not None and o.host == s.host) or (train and o.persona) or o.persona == 'chicken': # the chicken hurts nobody
				continue
			if (o.x - s.x) ** 2 + (o.y - s.y) ** 2 < (r + o.r) ** 2 * 0.8:
				if int(o.score) >= int(s.score) or o.persona == 'demon' or (o.persona == 'bullworm' and s.score < BULL_KILL): # longer survives, the same length on screen both die, the demon always wins, and the bull worm unless you're huge
					return o
				skip = skip + (o,) # we win this head-on, its neck can't kill us
		x, y   = s.x, s.y
		cx, cy = int(x // GRID), int(y // GRID)
		reach  = 1 if r < 24 else 2 if r < 64 else 3
		grid   = self.grid
		for gx in range(cx - reach, cx + reach + 1):
			for gy in range(cy - reach, cy + reach + 1):
				cell = grid.get((gx, gy))
				if cell:
					for o, bx, by in cell.values():
						if o is not s and (bx - x) ** 2 + (by - y) ** 2 < ((r + o.r) * 0.78) ** 2 and not o.ghost and o not in skip and (s.host is None or o.host != s.host) and not (train and o.persona) and o.persona != 'chicken':
							return o
		return None

	def eat(self, s: Snake):
		'''Swallow the orbs around a head.'''

		if s.host is not None or s.persona == 'chicken': # the octopus, its arms and the chicken don't eat or pick things up
			return
		repel = 'repel' in s.fx
		r     = s.r
		reach = r + (MAGNET_REACH if 'magnet' in s.fx else 22)
		mult  = 2 if 'double' in s.fx else 1
		x, y  = s.x, s.y
		r2    = reach * reach
		orbs  = self.orbs
		for gx in range(int((x - reach) // ORB_GRID), int((x + reach) // ORB_GRID) + 1) if not repel else (): # they get out of its way
			for gy in range(int((y - reach) // ORB_GRID), int((y + reach) // ORB_GRID) + 1):
				cell = self.orb_cells.get((gx, gy))
				if not cell:
					continue
				for oid in [o for o in cell if (orbs[o][0] - x) ** 2 + (orbs[o][1] - y) ** 2 < r2]:
					o = self.orbs[oid]
					s.score  += o[2] * mult
					s.eaten  += o[2] * mult
					s.eat_tick = self.tick
					self.events.append((oid, s.id))
					if o[3] >= len(COLORS): # a gem
						s.fx['rush'] = self.tick + POWERS['rush'][0] * TICK_RATE
						s.feat('gems')
					self.remove_orb(oid)
		if s.persona == 'demon':
			s.score = min(s.score, DEMON_MAX)
		elif s.persona == 'bullworm': # always the same size, whatever it eats or hits
			s.score = float(BULL_LEN)
		elif s.persona == 'huntworm':
			s.score = float(HUNT_LEN)
		elif s.persona == 'ninja':
			s.score = min(s.score, NINJA_MAX)
			self.hazards(s)
		elif s.persona != 'train':
			self.hazards(s)
		if self.crown_pos and (self.crown_pos[0] - x) ** 2 + (self.crown_pos[1] - y) ** 2 < (r + CROWN_REACH) ** 2:
			self.crown_pos = None
			self.crown_by  = s.id
			self.cver     += 1
			s.crown_t      = 0
			s.ouch.append('crown')
			s.feat('crowns')
		s.best = max(s.best, int(s.score))
		if s.best >= 1000 and not s.fast and s.persona is None and s.age() <= 300:
			s.fast = True
		if self.powers:
			for pid, p in list(self.powers.items()):
				if (p[0] - x) ** 2 + (p[1] - y) ** 2 < (r + POWER_REACH) ** 2:
					del self.powers[pid]
					self.power_up(s, p[2])

	def explode(self, s: Snake, mid: int):
		'''A snake hit a mine: it loses most of its length, which flies out as orbs. A shield takes the blast instead.'''

		x, y = self.mines.pop(mid)
		self.spawn_mine()
		self.booms.append((x, y))
		s.ouch.append('mine')
		s.feats['mines'] = s.feats.get('mines', 0) + 1
		if 'shield' in s.fx:
			del s.fx['shield']
			s.fx['grace'] = self.tick + int(GRACE * TICK_RATE)
			return
		lost = s.score - max(START_SCORE, s.score * (1 - MINE_LOSS))
		s.score -= lost
		n     = max(8, min(120, int(lost / 3)))
		color = COLORS.index(s.color) if s.color in COLORS else 0
		for _ in range(n):
			a = random.uniform(0, math.tau)
			d = random.uniform(80, 520)
			ox, oy = x + math.cos(a) * d, y + math.sin(a) * d
			if math.hypot(ox, oy) < ARENA_R - 30:
				self.add_orb(ox, oy, round(lost * 0.8 / n, 2), color, ORB_LIFE)

	def free_name(self, persona: str) -> str:
		'''A name for a special bot.'''

		if persona == 'demon':
			return 'DEMON'
		if persona == 'ev8dor':
			return 'EV8DOR'
		if persona == 'bullworm':
			return 'Alaskan Bull Worm'
		if persona == 'huntworm':
			return 'Hunter Worm'
		if persona == 'octopus':
			return 'Octopus Snake'
		if persona == 'ninja':
			return 'NINJA'
		if persona == 'constrictor':
			return 'The Constrictor'
		if persona == 'twoface':
			return 'Two-Face'
		if persona == 'train':
			return 'The Train'
		if persona == 'chicken':
			return 'THE CHICKEN'
		used = {s.name for s in self.snakes.values()}
		return next((n for n in COP_NAMES if n not in used), f'Ofc. {random.randint(10, 99)}')

	def hazards(self, s: Snake):
		'''Mines blow a snake apart. Ghosts float over them.'''

		x, y, r = s.x, s.y, s.r
		if not s.ghost and self.zone_at(x, y) != 'safe':
			for mid, (mx, my) in list(self.mines.items()):
				if (mx - x) ** 2 + (my - y) ** 2 < (r + 16) ** 2:
					self.explode(s, mid)
					break

	def join(self, name: str, uid: int = None, color: str = None, look: list = None, ip: str = None):
		'''Put a player in the arena, making room by sending off the smallest bot. Returns the snake or None when it is full of players.'''

		alive = [s for s in self.snakes.values() if s.alive and s.persona != 'tentacle']
		if len(alive) >= CAP:
			bots = [s for s in alive if s.persona is not None and s.persona not in SPECIALS]
			if not bots:
				return None
			self.kill(min(bots, key=lambda b: b.score), None, burst=True)
		s = self.spawn(name, color or random.choice(COLORS), None, uid)
		s.look = look
		s.ip   = ip
		return s

	def kill(self, s: Snake, killer, burst: bool = True):
		'''Remove a snake, bursting it into orbs.'''

		if not s.alive:
			return
		s.alive  = False
		s.killer = killer.name if killer else None
		s.killer_id = (killer.host or killer.id) if killer else None
		if killer:
			feat = KILL_FEATS.get(s.persona)
			if feat:
				killer.feats[feat] = killer.feats.get(feat, 0) + 1
			if s.persona == 'cop' and killer.persona is None and killer.stars < MAX_STARS:
				killer.stars += 1
				killer.ouch.append(f'wanted:{killer.stars}')
			if killer.nemesis == s.id:
				killer.nemesis = None
				killer.feats['revenges'] = killer.feats.get('revenges', 0) + 1
				killer.ouch.append('revenge:' + s.name)
			killer.kills   += 1
			killer.big_kill = max(killer.big_kill, int(s.score))
			if s.score > killer.score:
				killer.bigger = True
				killer.feat('giants')
			if s.persona is None:
				killer.feat('players')
		if s.look and s.look[3]:
			self.deaths.append((s.x, s.y, COLORS.index(s.color) if s.color in COLORS else 0, s.look[3]))
		if burst:
			pts   = list(s.body)
			total = s.score * 0.8
			step  = max(1, len(pts) // 160)
			pts   = pts[::step]
			color = COLORS.index(s.color) if s.color in COLORS else 0
			if s.persona == 'octopus': # one huge pile
				pts = [(s.x, s.y)] * 160
			for x, y in pts:
				j = s.radius() * (2.5 if s.persona == 'octopus' else 0.8)
				x += random.uniform(-j, j)
				y += random.uniform(-j, j)
				if math.hypot(x, y) < ARENA_R - 20:
					self.add_orb(x, y, round(total / len(pts), 2), color, ORB_LIFE + random.uniform(0, 30))
		self.exits.pop(s.id, None)
		if self.crown_by == s.id: # the crown falls where the tail was
			tx, ty = s.body[-1] if s.body else (s.x, s.y)
			self.crown_pos = (tx, ty) if math.hypot(tx, ty) < ARENA_R - 60 else self.random_spot(ARENA_R * 0.6)
			self.crown_by  = None
			self.cver     += 1
		for i, (x, y) in enumerate(s.body):
			self.grid_drop(s, s.seq - i, x, y)
		del self.snakes[s.id]
		if s is self.octo:
			self.octo = None
			for o in [o for o in self.snakes.values() if o.host == s.id]:
				self.kill(o, None)
		if s.persona == 'huntworm':
			self.hunt_spent = self.hunting
		if s.persona in SPECIALS and s.persona != 'tentacle':
			self.special_gates.append((self.tick + int(random.uniform(*((8, 15) if s.persona == 'cop' else (120, 300) if s.persona == 'train' else (20, 45))) * TICK_RATE), s.persona))
		elif s.persona is not None:
			delay = random.choice((random.uniform(3, 15), random.uniform(10, 60), random.uniform(30, 180)))
			self.bot_gates.append(self.tick + int(delay * TICK_RATE))
		else:
			self.fallen[s.id] = s
			if self.on_death:
				self.on_death(s)
		if s.persona == 'chicken' and self.raids['chicken'][0]: # one chance per visit
			self.raid('chicken', False)
			if killer:
				self.powers[self.next_pow] = [s.x, s.y, 'drumstick']
				self.next_pow += 1
			self.news = (self.news[0], f'🍗 {killer.name} caught the chicken! 🍗' if killer else 'the black hole ate the chicken')

	def leave(self, sid: int):
		'''A player disconnected.'''

		s = self.snakes.get(sid)
		if s:
			s.left = True
			self.kill(s, None)

	def near_heads(self, x: float, y: float, reach: int):
		'''Snakes whose heads are in the head cells around a point.'''

		cx, cy = int(x // ORB_GRID), int(y // ORB_GRID)
		for gx in range(cx - reach, cx + reach + 1):
			for gy in range(cy - reach, cy + reach + 1):
				yield from self.heads.get((gx, gy), ())

	def near_power(self, s: Snake, reach: float):
		'''The closest power-up within reach of a snake, or None.'''

		best = None
		for p in self.powers.values():
			if p[2] in ('repel', 'drumstick'): # bad for them, or for whoever caught the chicken
				continue
			d = (p[0] - s.x) ** 2 + (p[1] - s.y) ** 2
			if d < reach * reach and (best is None or d < best[0]) and self.reachable(s, p[0], p[1]):
				best = (d, p)
		return best[1] if best else None

	def reachable(self, s: Snake, x: float, y: float) -> bool:
		'''False when a point sits inside either circle the snake turns on at full lock. Steering straight at a point like that just
		orbits it forever (big snakes turn wide), so bots skip it until they have moved on and it comes back into reach.'''

		R = (BOOST_SPEED if s.boosting else SPEED) / s.turn_rate()
		for side in (-1, 1):
			cx, cy = s.x + math.cos(s.ang + side * math.pi / 2) * R, s.y + math.sin(s.ang + side * math.pi / 2) * R
			if (x - cx) ** 2 + (y - cy) ** 2 < (R * 0.9) ** 2:
				return False
		return True

	def power_up(self, s: Snake, kind: str):
		'''Apply a picked up power-up.'''

		s.fx[kind] = self.tick + POWERS[kind][0] * TICK_RATE
		s.powers  += 1
		if kind == 'lsd':
			s.feats['trips'] = s.feats.get('trips', 0) + 1
		if kind == 'frenzy': # a burst of orbs all around
			color = COLORS.index(s.color) if s.color in COLORS else 0
			for i in range(36):
				a = random.uniform(0, math.tau)
				d = random.uniform(60, 320)
				x, y = s.x + math.cos(a) * d, s.y + math.sin(a) * d
				if math.hypot(x, y) < ARENA_R - 30:
					self.add_orb(x, y, random.choice((2, 2, 3, 4)), (color + i) % len(COLORS), ORB_LIFE)

	def slice(self, s: Snake, o: Snake):
		'''A katana goes through a body: everything behind the cut turns into orbs. It cuts once, and the snake it cut lives on.'''

		del s.fx['katana']
		s.fx['grace'] = self.tick + int(GRACE * TICK_RATE)
		cut   = min(range(len(o.body)), key=lambda i: (o.body[i][0] - s.x) ** 2 + (o.body[i][1] - s.y) ** 2)
		score = min(o.score, max(START_SCORE, max(0, cut - 6) ** (1 / 0.82))) # the length whose body ends there, see Snake.points
		lost  = o.score - score
		o.score = score
		pts   = []
		while len(o.body) > o.points() + 1:
			x, y = o.body.pop()
			self.grid_drop(o, o.seq - len(o.body), x, y)
			pts.append((x, y))
		pts   = pts[::max(1, len(pts) // 160)]
		color = COLORS.index(o.color) if o.color in COLORS else 0
		for x, y in pts:
			x += random.uniform(-o.r, o.r) * 0.8
			y += random.uniform(-o.r, o.r) * 0.8
			if math.hypot(x, y) < ARENA_R - 20:
				self.add_orb(x, y, round(lost * 0.8 / len(pts), 2), color, ORB_LIFE + random.uniform(0, 30))
		s.feat('slices')
		s.ouch.append('slice:' + o.name)
		o.ouch.append('sliced:' + s.name)

	def remove_orb(self, oid: int):
		'''Take an orb out of the arena.'''

		o = self.orbs.pop(oid, None)
		self.moved.pop(oid, None)
		if o:
			cell = self.orb_cells.get((int(o[0] // ORB_GRID), int(o[1] // ORB_GRID)))
			if cell:
				cell.discard(oid)

	def move_orb(self, oid: int, x: float, y: float):
		'''Put an orb somewhere else, never past the edge.'''

		o    = self.orbs[oid]
		d    = math.hypot(x, y)
		k    = min(1, (ARENA_R - 40) / d) if d else 1
		was  = (int(o[0] // ORB_GRID), int(o[1] // ORB_GRID))
		o[0], o[1] = x * k, y * k
		cell = (int(o[0] // ORB_GRID), int(o[1] // ORB_GRID))
		if cell != was:
			self.orb_cells[was].discard(oid)
			self.orb_cells.setdefault(cell, set()).add(oid)
		self.moved[oid] = self.tick

	def repel(self, s: Snake, dt: float):
		'''The opposite of a magnet: push every orb around a head away from it.'''

		x, y = s.x, s.y
		n    = REPEL_REACH // ORB_GRID + 1
		cx, cy = int(x // ORB_GRID), int(y // ORB_GRID)
		for oid in [i for gx in range(cx - n, cx + n + 1) for gy in range(cy - n, cy + n + 1) for i in self.orb_cells.get((gx, gy), ())]:
			o = self.orbs[oid]
			d = math.hypot(o[0] - x, o[1] - y)
			if 0 < d < REPEL_REACH:
				k = 1 + REPEL_PUSH * (1 - d / REPEL_REACH) * dt / d
				self.move_orb(oid, x + (o[0] - x) * k, y + (o[1] - y) * k)

	def spawn(self, name: str, color: str, persona: str = None, uid: int = None) -> Snake:
		'''Place a new snake somewhere quiet.'''

		best = None
		far  = max(ARENA_R * 0.75, self.pit_clear + 450) if self.pit else ARENA_R * 0.75
		for _ in range(25):
			a = random.uniform(0, math.tau)
			d = math.sqrt(random.uniform(((self.pit_clear + 200) / far) ** 2 if self.pit else 0, 1)) * far
			x, y = math.cos(a) * d, math.sin(a) * d
			near = min((math.hypot(s.x - x, s.y - y) for s in self.snakes.values()), default=9999)
			for (bx, by, bx2, by2) in (s.bbox for s in self.snakes.values() if s.persona != 'train'): # a grown train is around everything
				if bx - 150 < x < bx2 + 150 and by - 150 < y < by2 + 150:
					near = min(near, 100)
			if best is None or near > best[0]:
				best = (near, x, y)
		_, x, y = best
		if persona == 'train': # straight onto its track along the edge
			a = math.atan2(y, x)
			x, y = math.cos(a) * (ARENA_R - 180), math.sin(a) * (ARENA_R - 180)
		sid = self.next_id
		self.next_id += 1
		color = {'cop': '#3ec7ff', 'demon': '#ff6b4a', 'constrictor': '#5ce065', 'ev8dor': '#2fe0c0', 'bullworm': '#ff9ecf', 'huntworm': '#ffb020', 'octopus': '#ffe14d', 'ninja': '#1c1c2a', 'twoface': '#f2efe6', 'chicken': '#f4f6fb'}.get(persona) or color or random.choice(COLORS)
		s = Snake(sid, name, color, x, y, math.atan2(y, x) + math.pi / 2 if persona == 'train' or (self.pit and self.pit_max > PIT_MAX) else math.atan2(-y, -x) + random.uniform(-1, 1), persona, uid)
		if persona:
			s.score = float({'cop': 70, 'demon': 220, 'ev8dor': random.uniform(30, 90), 'bullworm': BULL_LEN, 'huntworm': HUNT_LEN, 'octopus': OCTO_LEN, 'ninja': 80, 'constrictor': 300, 'twoface': 250, 'train': START_SCORE, 'chicken': START_SCORE}.get(persona) or random.choice((START_SCORE, START_SCORE, random.uniform(15, 60), random.uniform(40, 220))))
			s.best  = int(s.score)
			s.look  = CHICKEN_LOOK if persona == 'chicken' else None
			s.body.clear()
			for i in range(4): # the rest grows out behind it as it moves, so a long one never lands on top of anybody
				s.body.append((x - math.cos(s.ang) * SEG * (i + 1), y - math.sin(s.ang) * SEG * (i + 1)))
			s.seq = len(s.body)
		for i, (bx, by) in enumerate(s.body):
			self.grid_add(s, s.seq - i, bx, by)
		s.r    = s.radius()
		s.bbox = (min(s.x, s.body[-1][0]) - s.r, min(s.y, s.body[-1][1]) - s.r, max(s.x, s.body[-1][0]) + s.r, max(s.y, s.body[-1][1]) + s.r)
		self.snakes[sid] = s
		if persona == 'octopus':
			self.octo = s
			s.host    = sid
			for i in range(ARMS):
				self.spawn_arm(i)
		return s

	def spawn_arm(self, i: int):
		'''Grow one of the octopus's arms.'''

		h = self.octo
		a = i * math.tau / ARMS + self.tick * ARM_SPIN
		s = Snake(self.next_id, h.name, '#b16cff', h.x + math.cos(a) * (OCTO_R + 200), h.y + math.sin(a) * (OCTO_R + 200), a, 'tentacle')
		self.next_id += 1
		s.host, s.arm, s.score = h.id, i, float(ARM_LEN)
		s.r    = s.radius()
		s.bbox = h.bbox
		s.body.clear()
		self.snakes[s.id] = s
		self.curl(s)

	def curl(self, s: Snake):
		'''Lay an arm's body along a wavy curve from the face to the arm's head. The client draws the same curve from the same numbers,
		so the body never goes over the wire.'''

		for i, (x, y) in enumerate(s.body):
			self.grid_drop(s, s.seq - i, x, y)
		s.body.clear()
		h      = self.octo
		a      = s.arm * math.tau / ARMS + self.tick * ARM_SPIN
		c, n   = math.cos(a), math.sin(a)
		bx, by = h.x + c * OCTO_R * 0.7, h.y + n * OCTO_R * 0.7
		mid    = OCTO_R + math.hypot(s.x - h.x, s.y - h.y) * 0.45
		mx, my = h.x + c * mid, h.y + n * mid
		dx, dy = s.x - bx, s.y - by
		ln     = math.hypot(dx, dy) or 1
		s.seq  = ARM_PTS
		for i in range(ARM_PTS):
			t = 1 - (i + 1) / ARM_PTS
			u = 1 - t
			w = math.sin(self.tick * 0.12 + t * 7 + s.arm) * 22 * math.sin(math.pi * t)
			x = u * u * bx + 2 * u * t * mx + t * t * s.x - dy / ln * w
			y = u * u * by + 2 * u * t * my + t * t * s.y + dx / ln * w
			s.body.append((x, y))
			self.grid_add(s, s.seq - i, x, y)

	def spawn_bot(self):
		'''Add a bot with a free name.'''

		used = {s.name for s in self.snakes.values()}
		free = [n for n in BOT_NAMES if n not in used] or [f'bot{random.randint(100, 999)}']
		self.spawn(random.choice(free), random.choice(COLORS), random.choice(PERSONAS))

	def ring_of_fire(self):
		'''The one way to kill the demon: a longer snake closes its body into a ring around it. A closed ring holds the demon's head in,
		and once the whole demon, head to tail, is inside, it burns.'''

		for d in [s for s in self.snakes.values() if s.persona == 'demon']:
			d.held = None
			for o in self.snakes.values():
				b = o.bbox
				if o is d or o.persona == 'train' or o.score <= d.score or not (b[0] < d.x < b[2] and b[1] < d.y < b[3]):
					continue
				ring = self.closed_ring(o, d.x, d.y, (o.r + d.r) * 2) # any gap left is too narrow for the demon
				if not ring or len(ring) * 2 * SEG > RING_MAX: # the ring has every other point
					continue
				d.held = (o.id, sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))
				if len(d.body) + 5 >= d.points() and all(self.inside(ring, x, y) for x, y in reversed(d.body)): # one that just showed up is still growing out
					self.booms.append((d.x, d.y))
					self.kill(d, o)
					o.ouch.append('demon')
					self.raid('demon', False)
					self.news = (self.news[0], f'🔥 {o.name} trapped the demon in a ring of fire! 🔥')
				return

	def closed_ring(self, o: Snake, x: float, y: float, gap: float):
		'''The stretch of a snake's body that loops around a point and comes back to within gap of itself, or None. A body that only
		bends around the point, or that is split by the wormhole there, is not closed.'''

		pts   = [(o.x, o.y), *o.body][::2] # points overlap, every other one will do
		cells = {}
		low   = high = 0.0 # least and most the body has turned around the point so far
		turns = []
		turn  = last = 0.0
		for j, (px, py) in enumerate(pts):
			a = math.atan2(py - y, px - x)
			if j:
				turn += angle_diff(last, a)
				if math.hypot(px - pts[j - 1][0], py - pts[j - 1][1]) > SEG * 3:
					cells = {}
			last = a
			turns.append(turn)
			low, high = min(low, turn), max(high, turn)
			cx, cy = int(px // gap), int(py // gap)
			best = -1
			for gx in range(cx - 1, cx + 2) if max(turn - low, high - turn) >= math.pi else (): # it can't have come round before that
				for gy in range(cy - 1, cy + 2):
					for i, ai in cells.get((gx, gy), ()):
						if i > best and (pts[i][0] - px) ** 2 + (pts[i][1] - py) ** 2 < gap * gap and abs(turn - turns[i] + angle_diff(a, ai)) > math.pi:
							best = i
			if best >= 0:
				return pts[best:j + 1]
			cells.setdefault((cx, cy), []).append((j, a))
		return None

	def inside(self, ring: list, x: float, y: float) -> bool:
		'''True when a point is inside a closed ring of points.'''

		odd    = False
		px, py = ring[-1]
		for qx, qy in ring:
			if (qy > y) != (py > y) and x < (px - qx) * (y - qy) / (py - qy) + qx:
				odd = not odd
			px, py = qx, qy
		return odd

	def hold_demon(self, d: Snake):
		'''Turn the demon back toward the middle of the closed ring it is in when it reaches the ring's body.'''

		o = self.snakes.get(d.held[0])
		if o and any((x - d.x) ** 2 + (y - d.y) ** 2 < (o.r + d.r + 14) ** 2 for x, y in o.body):
			d.ang = d.want = math.atan2(d.held[2] - d.y, d.held[1] - d.x)

	def hunt(self):
		'''Point the hunter worm at the longest snake over HUNT_FROM, announcing a new target. With nobody that long it leaves.'''

		big = max((s for s in self.snakes.values() if s.persona not in SPECIALS and s.score > HUNT_FROM), key=lambda s: s.score, default=None)
		if big and big.id != self.hunting:
			self.news = (self.news[0] + 1, f'🎯 HUNTER WORM ON THE BOARD 🎯 it is coming for {big.name}')
		elif not big and self.hunting:
			for s in [s for s in self.snakes.values() if s.persona == 'huntworm']:
				self.kill(s, None)
			self.special_gates = [g for g in self.special_gates if g[1] != 'huntworm']
			self.news = (self.news[0] + 1, 'the hunter worm lost the scent')
		self.hunting = big.id if big else None

	def encircles(self, o: Snake, x: float, y: float) -> bool:
		'''True when a snake's body, head to tail, sweeps a full turn around a point: the point is completely surrounded.'''

		pts  = o.body
		last = math.atan2(o.y - y, o.x - x)
		turn = 0.0
		for i in range(0, len(pts), 2):
			a = math.atan2(pts[i][1] - y, pts[i][0] - x)
			turn += angle_diff(last, a)
			last = a
		return abs(turn) >= math.tau * 0.97

	def trap_check(self):
		'''Find every head a body completely surrounds right now. Each snake counts as a trap once per pair per life, and the number
		surrounded at the same moment is kept as the snake's best. The demon is left to the ring of fire.'''

		for o in self.snakes.values():
			if len(o.body) < 30 or o.persona in ('demon', 'train'):
				continue
			b = o.bbox
			now = 0
			for t in self.snakes.values():
				if t is o or t.persona == 'demon' or not (b[0] < t.x < b[2] and b[1] < t.y < b[3]) or not self.encircles(o, t.x, t.y):
					continue
				now += 1
				if t.id not in o.trapped:
					o.traps += 1
					o.trapped.add(t.id)
					o.ouch.append('trap:' + t.name)
					t.ouch.append('trapped:' + o.name)
			if now > o.multi:
				o.multi = now
				if now >= 2:
					o.ouch.append(f'multi:{now}')

	def raid(self, kind: str, on: bool):
		'''Start or end a raid of cops or the demon, and tell everyone.'''

		self.raids[kind] = [on, self.tick + int(random.uniform(*RAIDS[kind][1 if on else 0]) * TICK_RATE)]
		if on:
			for _ in range(SPECIALS[kind]):
				self.spawn(self.free_name(kind), None, kind)
		else:
			for s in [s for s in self.snakes.values() if s.persona == kind]:
				self.kill(s, None)
			self.special_gates = [g for g in self.special_gates if g[1] != kind]
		self.news = (self.news[0] + 1, RAID_NEWS[kind][0 if on else 1])

	def throw_party(self, on: bool):
		'''Start or end party mode. It is all for show, the clients draw it.'''

		self.party = [on, self.tick + int(random.uniform(*(PARTY_STAY if on else PARTY_GAP)) * TICK_RATE)]
		self.news  = (self.news[0] + 1, '🪩 PARTY MODE 🪩 everybody dance' if on else 'the party is over')

	def full_circle(self):
		'''Spot a player so long that their body goes all the way around the arena and meets itself: an ouroboros of their own, once per life. It opens the black hole.'''

		for s in list(self.snakes.values()):
			if s.persona or 'ouros' in s.feats or len(s.body) * SEG < math.tau * OURO_WIDE:
				continue
			ring = self.closed_ring(s, 0, 0, s.r * 2.5)
			if not ring or min(math.hypot(x, y) for x, y in ring) < OURO_WIDE:
				continue
			s.feat('ouros')
			s.ouch.append('ouro')
			if not self.pit:
				self.open_pit(PIT_OURO if random.random() < PIT_SUPER else PIT_MAX)
			self.news = (self.news[0] + 1, f'🐍 OUROBOROS 🐍 {s.name} circled the whole map and bit their own tail')

	def open_pit(self, most: float = PIT_MAX):
		'''Tear open the black hole in the middle and clear the way for it.'''

		self.pit       = [0, 0, 0]
		self.pit_mass  = 0.0
		self.pit_max   = most
		self.pit_clear = PIT_CLEAR
		self.pit_from  = self.tick
		self.pit_until = self.tick + int(random.uniform(*PIT_STAY) * TICK_RATE)
		self.zones     = [z for z in self.zones if math.hypot(z[1], z[2]) > z[3] + PIT_CLEAR * 0.65]
		self.zver     += 1
		if self.hole and min(math.hypot(*self.hole[:2]), math.hypot(*self.hole[2:4])) < PIT_CLEAR: # the wormhole moves on once nobody is in it
			self.hole[4] = self.tick
		self.news = (self.news[0] + 1, '🕳️ BLACK HOLE 🕳️ ride around it to slingshot')

	def feed_pit(self):
		'''Five times a second: the black hole opens, swallows what lies around it, grows and in the end collapses.'''

		if self.tick >= self.pit_until:
			self.pit      = None
			self.pit_from = self.tick + int(random.uniform(*PIT_GAP) * TICK_RATE)
			self.news     = (self.news[0] + 1, 'the black hole collapsed')
			return
		size = min(self.pit_max, math.sqrt(PIT_R ** 2 + self.pit_mass * PIT_FOOD * (self.pit_max / PIT_MAX) ** 2))
		wide = min(1, (self.tick - self.pit_from) / (PIT_OPEN * TICK_RATE), (self.pit_until - self.tick) * 2 / (PIT_OPEN * TICK_RATE))
		pull = PIT_PULL[0] + (PIT_PULL[1] - PIT_PULL[0]) * min(1, (size - PIT_R) / (PIT_MAX - PIT_R))
		self.pit = [round(size * wide), round(max(min(590 + size * 3, PIT_CLEAR), size * 1.65) * wide), round(pull * wide)]
		self.pit_clear = max(PIT_CLEAR, size * 1.4)
		if any(math.hypot(z[1], z[2]) < self.pit[0] for z in self.zones): # it has grown over them
			self.zones = [z for z in self.zones if math.hypot(z[1], z[2]) >= self.pit[0]]
			self.zver += 1
		if self.hole and min(math.hypot(*self.hole[:2]), math.hypot(*self.hole[2:4])) < self.pit[0]:
			self.hole[4] = min(self.hole[4], self.tick)
		rim  = self.pit[0] * 1.3
		far  = self.pit[1]
		n    = int(far // ORB_GRID) + 1
		for oid in [i for gx in range(-n, n) for gy in range(-n, n) for i in self.orb_cells.get((gx, gy), ())]:
			o = self.orbs[oid]
			d = math.hypot(o[0], o[1])
			if d >= far:
				continue
			step = (PIT_DRIFT + self.pit[2] * min(1, (far - d) / (far - rim)) ** 3) * 5 * DT if far > rim else 0
			if d - step < rim:
				self.pit_mass += o[2]
				self.events.append((oid, 0))
				self.remove_orb(oid)
			else: # winding inward
				a = math.atan2(o[1], o[0]) + step * 0.7 / d
				self.move_orb(oid, math.cos(a) * (d - step), math.sin(a) * (d - step))
		self.powers = {i: p for i, p in self.powers.items() if math.hypot(p[0], p[1]) > rim}
		self.mines  = {i: m for i, m in self.mines.items() if math.hypot(*m) > rim}
		if self.crown_pos and math.hypot(*self.crown_pos) < min(self.pit[1], self.pit_clear):
			self.crown_pos = self.random_spot(ARENA_R * 0.6)
			self.cver     += 1

	def drag(self, s: Snake, c: float, n: float) -> bool:
		'''Pull a head heading (c, n) toward the black hole and around it, and fling it out if it rode around far enough. True if it moved.'''

		rim, reach, pull = self.pit
		d = math.hypot(s.x, s.y)
		if not 1 < d < reach or s.persona in PIT_FREE:
			s.sweep = 0.0
			return False
		p      = pull * min(1, (reach - d) / (reach - rim)) ** 3 * DT
		ux, uy = s.x / d, s.y / d
		side   = ux * n - uy * c # 1 riding around it one way, -1 the other
		s.x   -= ux * p + uy * p * side
		s.y   -= uy * p - ux * p * side
		if d < reach * PIT_SPIN:
			s.sweep += side * ((BOOST_SPEED if s.boosting else SPEED) * DT + p) / d
		else:
			if abs(s.sweep) > SLING_FROM and ux * c + uy * n > 0:
				s.sling = self.tick + int((0.8 + 1.7 * min(1, abs(s.sweep) / math.tau)) * TICK_RATE)
				s.ouch.append('sling')
				s.feat('slings')
			s.sweep = 0.0
		return True

	def shy_away(self, s: Snake):
		'''Bots steer around the black hole, all but the careless ones.'''

		d = math.hypot(s.x, s.y)
		if d < self.pit[1] * PIT_SPIN and (s.id % 6 or s.persona == 'chicken') and s.persona not in PIT_FREE:
			a       = math.atan2(s.y, s.x)
			s.want  = a + (0.7 if angle_diff(a, s.ang) > 0 else -0.7)
			s.boost = d < self.pit[1] * 0.45

	def swallow(self):
		'''Everything whose head is over the rim is gone, and the black hole is bigger for it. A shield gets you flung back out, once.'''

		for s in list(self.snakes.values()):
			if s.persona in PIT_FREE or 'grace' in s.fx or math.hypot(s.x, s.y) >= max(self.pit[0] * 0.6, self.pit[0] - 360): # not a long drift through the dark of a huge one
				continue
			if 'shield' in s.fx:
				del s.fx['shield']
				s.fx['grace'] = self.tick + int(GRACE * TICK_RATE)
				s.sling       = self.tick + int(GRACE * TICK_RATE)
				s.ang         = s.want = math.atan2(s.y, s.x)
				s.ouch.append('spat')
				continue
			self.pit_mass += s.score
			self.sucked.append(s.id)
			self.kill(s, None, burst=False)
			s.killer = 'the black hole'

	def random_spot(self, reach: float) -> tuple:
		'''A random point within reach of the middle.'''

		if self.pit:
			reach = max(reach, self.pit_clear + 250)
		a = random.uniform(0, math.tau)
		d = math.sqrt(random.uniform((self.pit_clear / reach) ** 2 if self.pit else 0, 1)) * reach
		return (math.cos(a) * d, math.sin(a) * d)

	def spawn_mine(self):
		'''Bury a mine somewhere.'''

		self.mines[self.next_thing] = self.random_spot(ARENA_R - 300)
		self.next_thing += 1

	def safe_spot(self) -> tuple:
		'''Somewhere to come out of the wormhole: clear of bodies, heads, mines and the wormhole itself.'''

		best = None
		for _ in range(40):
			x, y = self.random_spot(ARENA_R * 0.8)

			near = min((math.hypot(o.x - x, o.y - y) for o in self.snakes.values()), default=9999)
			cx, cy = int(x // GRID), int(y // GRID)
			for gx in range(cx - 4, cx + 5):
				for gy in range(cy - 4, cy + 5):
					if self.grid.get((gx, gy)):
						near = min(near, math.hypot((gx + 0.5) * GRID - x, (gy + 0.5) * GRID - y))
			near = min([near] + [math.hypot(mx - x, my - y) * 2 for mx, my in self.mines.values()])
			if near > 500:
				return (x, y)
			if best is None or near > best[0]:
				best = (near, x, y)
		return (best[1], best[2]) if best else self.random_spot(ARENA_R * 0.6)

	def spared(self, s: Snake, k) -> bool:
		'''True when a crash doesn't count: the bull worm plows through any snake under BULL_KILL long, and the edge just turns it.'''

		if s.host is not None: # the edge turns the octopus too, and its face is safe while it has arms
			return k is False or (s is self.octo and any(o.persona == 'tentacle' for o in self.snakes.values()))
		return (s.persona in ('train', 'chicken') and k is False) or (s.persona == 'bullworm' and (k is False or k.score < BULL_KILL))

	def caught(self, s: Snake) -> bool:
		'''True when the train has gone all the way around and reached its own tail.'''

		return len(s.body) * SEG > ARENA_R * 5 and any(math.hypot(x - s.x, y - s.y) < s.r * 2.5 for x, y in islice(reversed(s.body), 60)) # the last stretch of it, the head can come in from the side

	def ouroboros(self, s: Snake):
		'''The train bit its own tail: hold the arena still while everyone watches it turn into gems.'''

		gems = []
		for x, y in list(s.body)[::-GEM_EVERY]:
			k = 1 - random.uniform(170, 620) / TRAIN_RING # inward, clear of the edge
			gems += (round(x * k), round(y * k), len(COLORS) + random.randrange(GEMS))
		self.ouro = [OURO_TICKS, s.id, gems]

	def frenzy(self):
		'''The arena moves again: the train is gone and its gems are up for grabs.'''

		_, sid, gems = self.ouro
		self.ouro = None
		s     = self.snakes[sid]
		value = round(s.score * 0.8 * 3 / len(gems), 2)
		self.kill(s, None, burst=False)
		self.special_gates = [g for g in self.special_gates if g[1] != 'train']
		self.gems      = {self.add_orb(gems[i], gems[i + 1], value, gems[i + 2], GEM_LIFE) for i in range(0, len(gems), 3)}
		self.gem_count = len(self.gems)
		for o in self.snakes.values(): # a moment to find your feet
			o.fx['grace'] = self.tick + int(GRACE * TICK_RATE)
		if not self.pit:
			self.open_pit(PIT_OURO if random.random() < PIT_SUPER else PIT_MAX)
		self.news = (self.news[0] + 1, '💎 GEM FRENZY 💎 grab them to grow and go faster, and mind the black hole')

	def lap(self):
		'''Operator switch: put the train a few seconds from its own tail.'''

		s = next((s for s in self.snakes.values() if s.persona == 'train'), None) or self.spawn(self.free_name('train'), None, 'train')
		for i, (x, y) in enumerate(s.body):
			self.grid_drop(s, s.seq - i, x, y)
		a        = math.atan2(s.y, s.x)
		s.score  = max(s.score, LAP_SCORE)
		s.x, s.y = math.cos(a) * TRAIN_RING, math.sin(a) * TRAIN_RING
		s.ang    = s.want = a + math.pi / 2
		s.acc    = 0.0
		step     = SEG / TRAIN_RING
		s.body   = deque((math.cos(a - step * i) * TRAIN_RING, math.sin(a - step * i) * TRAIN_RING) for i in range(1, int(math.tau / step) - 60))
		s.seq   += len(s.body) + 1
		s.bbox   = (-ARENA_R, -ARENA_R, ARENA_R, ARENA_R)
		for i, (x, y) in enumerate(s.body):
			self.grid_add(s, s.seq - i, x, y)

	def spawn_hole(self):
		'''Open the wormhole somewhere new: two mouths far apart, each in a quiet spot.'''

		ax, ay = self.random_spot(ARENA_R - 700)
		for _ in range(40):
			bx, by = self.safe_spot()
			if math.hypot(bx - ax, by - ay) > 2500:
				break
		self.hole = [ax, ay, bx, by, self.tick + HOLE_LIFE * TICK_RATE]
		self.hver += 1

	def wormhole(self):
		'''Send a head that reaches either mouth out of the other one, still heading the same way. The body keeps draining in at the mouth it
		took while the head goes on from the other, and a snake can't go in again until its tail is through. Both mouths stay open for
		everyone until their time is up and nobody is mid trip, then the pair moves.'''

		for sid, (_, _, seq) in list(self.exits.items()):
			o = self.snakes.get(sid)
			if not o or o.seq - len(o.body) >= seq: # the oldest point left is from after the jump
				del self.exits[sid]
		if not self.hole:
			return
		ax, ay, bx, by, until = self.hole
		if self.tick >= until and not self.exits:
			self.spawn_hole()
			return
		for (hx, hy), (ox, oy) in (((ax, ay), (bx, by)), ((bx, by), (ax, ay))):
			for o in list(self.near_heads(hx, hy, 1)):
				if o.id in self.exits or o.host is not None or o.persona == 'train': # the train stays on its track
					continue
				dx, dy = o.x - hx, o.y - hy
				c, n   = math.cos(o.ang), math.sin(o.ang)
				if not 0 <= dx * c + dy * n < 45 or abs(dy * c - dx * n) > HOLE_R: # it goes through as its head passes the middle, whichever way it is heading
					continue
				ex, ey = ox + dx, oy + dy # out of the other one at the same spot
				o.x, o.y = ex, ey
				o.bbox = (min(o.bbox[0], ex - o.r), min(o.bbox[1], ey - o.r), max(o.bbox[2], ex + o.r), max(o.bbox[3], ey + o.r))
				o.fx['grace'] = self.tick + TICK_RATE # a moment to get your bearings
				self.exits[o.id] = (ex, ey, o.seq)
				o.ouch.append('hole')
				o.feats['portals'] = o.feats.get('portals', 0) + 1

	def enter_void(self):
		'''Spot a head that came out of the wormhole and found the rest of its own body still on its way in at the other mouth.'''

		for sid, (_, _, seq) in self.exits.items():
			s = self.snakes[sid]
			if s.persona or 'voids' in s.feats:
				continue
			reach = s.r * 2
			for gx in range(int((s.x - reach) // GRID), int((s.x + reach) // GRID) + 1):
				for gy in range(int((s.y - reach) // GRID), int((s.y + reach) // GRID) + 1):
					if any(o is s and n <= seq and (x - s.x) ** 2 + (y - s.y) ** 2 < (reach * 0.78) ** 2 for (_, n), (o, x, y) in self.grid.get((gx, gy), {}).items()):
						s.feats['voids'] = 1
			if 'voids' in s.feats:
				s.ouch.append('void')

	def spawn_zone(self):
		'''Open whichever kind of zone is missing (one zippy, one mud, one lag at most) somewhere it doesn't touch another zone.'''

		missing = [k for k in ZONES if k not in {z[4] for z in self.zones}]
		if not missing:
			return
		kind = random.choice(missing)
		r = random.uniform(250, 380) if kind == 'safe' else random.uniform(350, 650) # safe zones are small, no camping a whole region
		for _ in range(40):
			x, y = self.random_spot(ARENA_R - 900)
			if self.pit and math.hypot(x, y) < r + self.pit_clear * 0.65:
				continue
			if all(math.hypot(x - z[1], y - z[2]) > r + z[3] + 150 for z in self.zones):
				break
		else:
			return # no room this time, try again later
		self.zones.append([self.next_thing, x, y, r, kind, self.tick + int(random.uniform(*ZONE_LIFE) * TICK_RATE)])
		self.next_thing += 1
		self.zver += 1

	def zone_at(self, x: float, y: float):
		'''The kind of zone a point is in, or None.'''

		for z in self.zones:
			if (x - z[1]) ** 2 + (y - z[2]) ** 2 < z[3] * z[3]:
				return z[4]
		return None

	def spawn_power(self):
		'''Drop a random power-up somewhere in the arena.'''

		a = random.uniform(0, math.tau)
		d = math.sqrt(random.random()) * (ARENA_R - 300)
		kind = random.choices(POWER_KINDS, [POWERS[k][1] for k in POWER_KINDS])[0]
		self.powers[self.next_pow] = [math.cos(a) * d, math.sin(a) * d, kind]
		self.next_pow += 1

	def spawn_orb(self):
		'''A natural orb somewhere in the arena.'''

		a = random.uniform(0, math.tau)
		d = math.sqrt(random.random()) * (ARENA_R - 60)
		if self.pit and random.random() < 0.25: # bait close to the black hole
			d = random.uniform(self.pit[0] * 1.5, max(self.pit[0] * 1.6, self.pit[1] * PIT_SPIN))
		self.add_orb(math.cos(a) * d, math.sin(a) * d, random.choice((1, 1, 1, 2, 2, 3)), random.randrange(len(COLORS)))

	def step(self):
		'''Advance the arena one tick. Returns False when it is holding still.'''

		if self.ouro:
			self.ouro[0] -= 1
			if self.ouro[0]:
				return False
			self.frenzy()
		self.tick  += 1
		self.events = []
		self.deaths = []
		self.booms  = []
		self.sucked = []
		for s in list(self.snakes.values()):
			if s.persona is not None and self.tick >= s.think_at:
				self.bot_think(s)
				s.think_at = self.tick + (2 if s.persona in ('ninja', 'constrictor', 'train', 'chicken') else random.choice((2, 3)))
		if self.pit:
			if self.tick % 5 == 0:
				self.feed_pit()
		elif self.tick >= self.pit_from:
			self.open_pit()
		if self.tick >= self.party[1]:
			self.throw_party(not self.party[0])
		for s in self.snakes.values():
			if self.pit and s.persona:
				self.shy_away(s)
			if s.ouch:
				s.ouch = []
			s.wants.append(s.want)
			zone = self.zone_at(s.x, s.y) if s.persona not in ('demon', 'train', 'chicken') and s.host is None else None
			if zone == 'microwave':
				s.score = max(min(s.score, START_SCORE), s.score * (1 - MICROWAVE * DT))
			want = s.wants[0] + math.sin(self.tick * 0.3 + s.id) * 0.5 if zone == 'lag' else s.want
			d = angle_diff(s.ang, want)
			t = s.turn_rate() * DT
			s.ang = (s.ang + max(-t, min(t, d))) % math.tau
			rush = 'rush' in s.fx
			sling = s.sling > self.tick
			free = sling or rush or 'speed' in s.fx or s.persona in FREE_BOOST
			s.boosting = sling or s.boost and (free or s.score >= MIN_BOOST)
			sp = (CHICKEN_SPEED if s.persona == 'chicken' else BOOST_SPEED if s.boosting else SPEED) * DT * (DRUMSTICK[s.boosting] if 'drumstick' in s.fx else 1) * (ZONES[zone] if zone else 1) * (CROWN_SLOW if s.id == self.crown_by else 1) * (SLING if sling else RUSH if rush else 1) * (BULL_SPEED if s.persona == 'bullworm' else STRIKE if s.strike and s.boosting else OCTO_SPEED if s.persona == 'octopus' else 1)
			c, n = math.cos(s.ang), math.sin(s.ang)
			ox, oy = s.x, s.y
			s.x += c * sp
			s.y += n * sp
			if self.pit and self.drag(s, c, n): # it went this way instead, so the body follows there
				mx, my = s.x - ox, s.y - oy
				sp     = math.hypot(mx, my) or 1
				c, n   = mx / sp, my / sp
			if s.persona == 'tentacle': # its body is laid by curl
				continue
			s.acc += sp
			while s.acc >= SEG:
				s.acc -= SEG
				px, py = s.x - c * s.acc, s.y - n * s.acc
				s.body.appendleft((px, py))
				s.seq += 1
				self.grid_add(s, s.seq, px, py)
			keep = s.points() + 1
			while len(s.body) > keep:
				px, py = s.body.pop()
				self.grid_drop(s, s.seq - len(s.body), px, py)
			if s.boosting and not free:
				s.score -= BOOST_COST * DT
				s.shed  += BOOST_COST * DT * 0.75
				if s.shed >= 1:
					s.shed -= 1
					tx, ty = s.body[-1]
					self.add_orb(tx + random.uniform(-4, 4), ty + random.uniform(-4, 4), 1, COLORS.index(s.color) if s.color in COLORS else 0, ORB_LIFE)
		if self.octo:
			for s in self.snakes.values():
				if s.persona == 'tentacle':
					self.curl(s)
		self.build_heads()
		self.cache = {}
		self.wormhole()
		self.enter_void()
		if self.tick % 5 == 0 and self.raids['demon'][0]:
			self.ring_of_fire()
		if self.tick % 10 == 3:
			self.trap_check()
		self.build_heads()
		for s in self.snakes.values(): # the demon can't leave, the edge just turns it around
			if s.persona == 'demon' and s.x * s.x + s.y * s.y > (ARENA_R - s.r - 20) ** 2:
				s.ang = s.want = math.atan2(-s.y, -s.x)
			elif s.held:
				self.hold_demon(s)
		h = self.snakes.get(self.crown_by)
		if h: # the crown rides on the tail: any other head that reaches it takes it, with a moment to get clear
			h.crown_t += 1
			h.crown_best = max(h.crown_best, h.crown_t // TICK_RATE)
			tx, ty = h.body[-1]
			for o in self.near_heads(tx, ty, 1):
				if o is not h and o.alive and o.host is None and o.persona != 'chicken' and (o.x - tx) ** 2 + (o.y - ty) ** 2 < (o.r + h.r + 14) ** 2:
					self.crown_by = o.id
					self.cver    += 1
					o.crown_t     = 0
					o.fx['grace'] = self.tick + int(0.6 * TICK_RATE)
					h.ouch.append('stolen')
					o.ouch.append('crown')
					o.feat('crowns')
					o.feat('steals')
					break
		dead = []
		for s in self.snakes.values():
			k = self.collide(s)
			if k is not None and self.spared(s, k):
				if k is False:
					s.ang = s.want = math.atan2(-s.y, -s.x)
				continue
			if k and 'katana' in s.fx and k.persona not in SPECIALS:
				self.slice(s, k)
				continue
			if k is not None:
				if 'shield' in s.fx: # pops instead, with a moment of grace to get clear
					del s.fx['shield']
					s.fx['grace'] = self.tick + int(GRACE * TICK_RATE)
					if k is False:
						s.ang = s.want = math.atan2(-s.y, -s.x)
					continue
				dead.append((s, k or None))
		for s, k in dead:
			if k and (k, s) in dead and int(s.score) == int(k.score) and (s.x - k.x) ** 2 + (s.y - k.y) ** 2 < (s.r + k.r) ** 2 * 0.8: # a head-on tie takes both
				s.feat('kisses')
		for s, k in dead:
			octo = s is self.octo
			self.kill(s, k)
			if octo:
				self.raid('octopus', False)
				self.news = (self.news[0], f'🐙 {k.name} took down the octopus snake! 🐙')
				k.ouch.append('octopus')
			elif s.persona == 'tentacle' and self.octo and not any(o.persona == 'tentacle' for o in self.snakes.values()):
				self.news = (self.news[0] + 1, '🐙 ALL 8 ARMS DOWN 🐙 get your body in the way of the OCTOPUS to finish it')
		if self.pit:
			self.swallow()
		for s in self.snakes.values():
			if 'repel' in s.fx and self.tick % 3 == 0:
				self.repel(s, 3 * DT)
			self.eat(s)
			if s.fx:
				for kind in [k for k, t in s.fx.items() if t <= self.tick]:
					del s.fx[kind]
		room = NATURAL_ORBS + len(self.gems) - len(self.orbs)
		if room > 0:
			for _ in range(min(12, room)):
				self.spawn_orb()
		if self.tick % TICK_RATE == 0:
			for oid in [i for i, o in self.orbs.items() if o[4] and o[4] < self.tick]:
				self.remove_orb(oid)
			self.moved = {i: t for i, t in self.moved.items() if t > self.tick - 10 * TICK_RATE}
			self.full_circle()
			if self.gems:
				self.gems = {i for i in self.gems if i in self.orbs}
				if len(self.gems) <= self.gem_count * GEMS_LEFT:
					self.gems = set()
			if len(self.powers) < POWER_COUNT and random.random() < 0.35:
				self.spawn_power()
			if any(z[5] <= self.tick for z in self.zones):
				self.zones = [z for z in self.zones if z[5] > self.tick]
				self.zver += 1
			if len(self.zones) < len(ZONES) and random.random() < 0.05: # a quiet gap before a zone reopens somewhere else
				self.spawn_zone()
			if self.crown_pos is None and self.crown_by not in self.snakes:
				self.crown_pos, self.crown_by = self.random_spot(ARENA_R * 0.6), None
				self.cver += 1
			self.bots()
			ranked       = sorted(self.snakes.values(), key=lambda s: -s.score)
			self.top     = [[s.name, int(s.score), s.id] for s in ranked if s.persona != 'demon' and s.host is None][:10] # the demon and the octopus are out of the running
			lead = next((r for r in ranked if r.persona not in ('demon', 'train') and r.host is None), None)
			if lead and lead.persona is None:
				lead.rank1 = True
			self.minimap = [[round(s.x / 50), round(s.y / 50), s.id] + ([KIND_CODE[s.persona]] if s.persona in MARKED else []) for s in ranked if s.persona != 'tentacle'] # the special worms are marked
			self.players = sum(1 for s in self.snakes.values() if s.persona is None)
		train = next((s for s in self.snakes.values() if s.persona == 'train'), None)
		if train and self.caught(train):
			self.ouroboros(train)
		return True

	def body_bytes(self, s: Snake) -> bytes:
		'''A snake's whole body, newest point first: the first point as int16, the rest as int8 steps (wide int16 if a step won't fit). Cached per tick.'''

		key = ('b', s.id)
		out = self.cache.get(key)
		if out is None:
			qx = [round(x * Q) for x, _ in s.body] # the arena fits in int16 at this scale
			qy = [round(y * Q) for _, y in s.body]
			d  = [0] * (2 * len(qx) - 2)
			d[0::2] = [qx[i] - qx[i - 1] for i in range(1, len(qx))]
			d[1::2] = [qy[i] - qy[i - 1] for i in range(1, len(qy))]
			if d and (min(d) < -128 or max(d) > 127):
				flat = [0] * (2 * len(qx))
				flat[0::2], flat[1::2] = qx, qy
				out = F_PTS.pack(3, len(qx)) + array('h', flat).tobytes()
			else:
				out = F_PTS.pack(1, len(qx)) + I16x2.pack(qx[0], qy[0]) + array('b', d).tobytes()
			self.cache[key] = out
		return out

	def head_bytes(self, s: Snake) -> bytes:
		'''A snake's per tick record, the same for every viewer. Cached per tick.'''

		out = self.cache.get(s.id)
		if out is None:
			flags = (1 if s.boosting else 0) | (2 if self.tick - s.eat_tick < 6 else 0) | (4 if s.sling > self.tick else 0) | (8 if 'katana' in s.fx else 0) | (16 if 'drumstick' in s.fx else 0)
			fx    = 0
			for k in s.fx:
				fx |= POWER_BITS.get(k, 0)
			out = self.cache[s.id] = F_SNAKE.pack(s.id, quant(s.x), quant(s.y), int(s.ang / math.tau * 65536) & 0xFFFF, min(int(s.score), 0xFFFFFFFF), min(255, round(s.r * 4)), flags, len(s.body), min(255, int(s.acc / SEG * 255)), fx)
		return out

	def view(self, c: Client) -> bytes:
		'''Build the binary frame for one client: snakes and orbs near its camera, as changes since its last frame.'''

		me  = self.snakes.get(c.sid) if c.sid else None
		eye = None # who a spectator follows
		if me:
			c.cam = (me.x, me.y)
		elif c.watch is not None:
			if c.watch and c.watch not in self.snakes: # stay for a moment, then on to the leader
				c.watch, c.hold = 0, self.tick + 2 * TICK_RATE
			if not c.watch and self.tick > c.hold and self.top:
				c.watch = self.top[0][2]
			eye = self.snakes.get(c.watch)
			if eye:
				c.cam = (eye.x, eye.y)
		elif self.tick > c.hold and self.top: # spectate the leader
			lead  = self.snakes.get(self.top[0][2])
			if lead:
				c.cam = (c.cam[0] + (lead.x - c.cam[0]) * 0.15, c.cam[1] + (lead.y - c.cam[1]) * 0.15)
		zoom = zoom_for(me.r if me else 8) * ((0.72 if self.pit and math.hypot(me.x, me.y) < self.pit[1] * 0.9 else ZONE_ZOOM.get(self.zone_at(me.x, me.y), 1)) if me else 1)
		if c.watch is not None and not me:
			zoom = (zoom_for(min(eye.r, BULL_R)) if eye else 1) * c.wide
		c.zoom += (zoom - c.zoom) * (1 - math.exp(-(self.tick - c.ztick) * DT / ZOOM_EASE))
		c.ztick = self.tick
		cull = min(zoom, c.zoom) * view_factor(*c.view) * 0.97 # whichever shows more, the client is easing toward zoom
		hw   = min(c.view[0], MAX_VIEW[0]) / 2 / cull + VIEW_MARGIN
		hh   = min(c.view[1], MAX_VIEW[1]) / 2 / cull + VIEW_MARGIN
		cx, cy = c.cam
		x1, y1, x2, y2 = cx - hw, cy - hh, cx + hw, cy + hh
		parts  = []
		meta   = []
		seen   = set()
		known  = c.snakes
		sucked = [sid for sid in self.sucked if sid in known]
		for s in self.snakes.values():
			b = s.bbox
			if b[2] < x1 or b[0] > x2 or b[3] < y1 or b[1] > y2:
				continue
			sid = s.id
			seen.add(sid)
			if sid not in c.meta:
				c.meta.add(sid)
				meta.append([sid, s.name, s.color, KIND_CODE.get(s.persona, 1) if s.persona else 0] + ([s.look] if s.look else [[0, s.host, s.arm]] if s.persona == 'tentacle' else []))
			parts.append(self.head_bytes(s))
			k   = known.get(sid)
			new = s.seq - k if k is not None else 1 << 30
			if s.persona == 'tentacle': # drawn from the face, its head and the tick
				parts.append(F_PTS.pack(0, 0))
			elif new >= len(s.body):
				parts.append(self.body_bytes(s))
			elif new == 0:
				parts.append(F_PTS.pack(0, 0))
			else: # the new points, oldest first, as int8 steps from the newest point the client already has
				body = s.body
				px, py = round(body[new][0] * Q), round(body[new][1] * Q)
				d = []
				for i in range(new - 1, -1, -1):
					qx, qy = round(body[i][0] * Q), round(body[i][1] * Q)
					d.append(qx - px)
					d.append(qy - py)
					px, py = qx, qy
				if min(d) < -128 or max(d) > 127:
					parts.append(self.body_bytes(s))
				else:
					parts.append(F_PTS.pack(2, new) + array('b', d).tobytes())
			known[sid] = s.seq
		gone = [sid for sid in known if sid not in seen]
		for sid in gone:
			del known[sid]
			c.meta.discard(sid) # the client drops it, so send its name again if it comes back
		# orbs in view, as adds and removes
		orbs = set()
		for gx in range(int(x1 // ORB_GRID), int(x2 // ORB_GRID) + 1):
			for gy in range(int(y1 // ORB_GRID), int(y2 // ORB_GRID) + 1):
				cell = self.orb_cells.get((gx, gy))
				if cell:
					orbs |= cell
		added   = orbs - c.orbs
		removed = c.orbs - orbs
		eaten   = [(oid, sid) for oid, sid in self.events if oid in c.orbs]
		moved   = [oid for oid, t in self.moved.items() if t > c.seen and oid in orbs and oid in c.orbs]
		c.orbs  = orbs
		c.seen  = self.tick
		extra   = {}
		if meta:
			extra['m'] = meta
		powers = [[pid, round(p[0]), round(p[1]), p[2]] for pid, p in self.powers.items() if x1 < p[0] < x2 and y1 < p[1] < y2]
		if powers != c.powers:
			c.powers = extra['p'] = powers
		if me:
			kinds = tuple(k for k in me.fx if k in POWERS)
			if kinds != c.fxsent or self.tick % TICK_RATE == 0:
				c.fxsent    = kinds
				extra['fx'] = [[k, round((me.fx[k] - self.tick) * DT, 1), POWERS[k][0]] for k in kinds]
		marks = (me.nemesis if me.nemesis in self.snakes else 0, me.stars) if me else (0, 0)
		if marks != c.marks:
			c.marks = extra['mk'] = marks
		if c.hver != self.hver:
			c.hver = self.hver
			extra['wh'] = [[round(self.hole[0]), round(self.hole[1]), 0], [round(self.hole[2]), round(self.hole[3]), 1]] if self.hole else []
		mines = [[i, round(m[0]), round(m[1])] for i, m in self.mines.items() if x1 < m[0] < x2 and y1 < m[1] < y2]
		if mines != c.mines:
			c.mines = extra['mn'] = mines
		if c.pit != self.pit:
			c.pit = self.pit
			extra['bh'] = self.pit or [0, 0, 0]
		if c.zver != self.zver:
			c.zver = self.zver
			extra['z'] = [[z[0], round(z[1]), round(z[2]), round(z[3]), z[4]] for z in self.zones]
		if c.cver != self.cver or self.tick % TICK_RATE == 0 or c.fresh:
			c.cver = self.cver
			h = self.snakes.get(self.crown_by)
			if h:
				extra['cr'] = [h.id, round(h.body[-1][0]), round(h.body[-1][1]), h.crown_t // TICK_RATE, h.name]
			elif self.crown_pos:
				extra['cr'] = [0, round(self.crown_pos[0]), round(self.crown_pos[1]), 0, '']
		if c.nseq != self.news[0]:
			if c.nseq >= 0: # not on first connect, only news that happens while you watch
				extra['an'] = self.news[1]
			c.nseq = self.news[0]
		if eye and c.wsent != eye.id:
			c.wsent     = eye.id
			extra['wt'] = [eye.id, eye.name]
		if self.ouro:
			extra['ou'] = [self.ouro[1], (OURO_TICKS - self.ouro[0]) * 1000 // TICK_RATE, self.ouro[2]]
		booms = [[round(x), round(y)] for x, y in self.booms if x1 < x < x2 and y1 < y < y2]
		if booms:
			extra['bm'] = booms
		if me and me.ouch:
			extra['ow'] = me.ouch
		deaths = [[round(x), round(y), ci, b] for x, y, ci, b in self.deaths if x1 < x < x2 and y1 < y < y2]
		if deaths:
			extra['d'] = deaths
		if sucked:
			extra['sk'] = sucked
		if self.tick % TICK_RATE == 0 or c.fresh:
			c.fresh     = False
			extra['top'] = self.top
			extra['mm']  = self.minimap
			extra['rd']  = [k for k, r in self.raids.items() if r[0]] + (['huntworm'] if self.hunting else []) + (['pit'] if self.pit else []) + (['party'] if self.party[0] else [])
			extra['n']   = [self.players, len(self.minimap)]
		flags = (1 if me else 2) | (4 if extra else 0)
		out   = [F_HEAD.pack(1, self.tick, round(zoom * 10000), flags)]
		out.append(F_ME.pack(me.id, min(int(me.score), 0xFFFFFFFF), min(me.kills, 0xFFFF)) if me else F_CAM.pack(quant(cx / Q), quant(cy / Q)))
		if extra: # names, power-ups, boards: before the snakes so a new snake's name is known when its record is read
			js = json.dumps(extra, separators=(',', ':')).encode()
			out.append(U32.pack(len(js)))
			out.append(js)
		out.append(U16.pack(len(parts) // 2))
		out.extend(parts)
		out.append(U16.pack(len(gone)))
		out.extend(U32.pack(sid) for sid in gone)
		out.append(U16.pack(len(added)))
		orbd = self.orbs
		for oid in added:
			o = orbd[oid]
			out.append(F_ORB.pack(oid, quant(o[0] / Q), quant(o[1] / Q), min(65535, round(o[2] * 100)), o[3]))
		out.append(U16.pack(len(removed)))
		out.extend(U32.pack(oid) for oid in removed)
		out.append(U16.pack(len(eaten)))
		out.extend(F_EAT.pack(oid, sid) for oid, sid in eaten)
		out.append(U16.pack(len(moved)))
		out.extend(F_MOVE.pack(oid, round(orbd[oid][0]), round(orbd[oid][1])) for oid in moved)
		return b''.join(out)


THINK = {'ninja': Arena.think_ninja, 'twoface': Arena.think_twoface, 'octopus': Arena.think_octopus, 'tentacle': Arena.think_tentacle, 'huntworm': Arena.think_huntworm, 'bullworm': Arena.think_bullworm, 'cop': Arena.think_cop, 'demon': Arena.think_demon, 'ev8dor': Arena.think_ev8dor, 'constrictor': Arena.think_constrictor, 'chicken': Arena.think_chicken, 'train': Arena.think_train} # personas with their own brain, the rest share bot_think
