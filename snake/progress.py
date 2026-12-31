#!/usr/bin/env python3
# snake - Developed by acidvegas in Python (https://github.com/acidvegas)
# snake/progress.py

# Daily challenges and cosmetic unlocks. Challenges are checked on the server against a live snake, unlocks are worked out from a player's saved stats.

import datetime
import functools
import hashlib
import random


# id -> (group, text, check against a live snake). One challenge a day is picked from each group.
CHALLENGES = {
	'len300' : ('grow',   'Reach length 300',                lambda s: s.best >= 300),
	'len600' : ('grow',   'Reach length 600',                lambda s: s.best >= 600),
	'len1000': ('grow',   'Reach length 1,000',              lambda s: s.best >= 1000),
	'kill3'  : ('fight',  'Kill 3 snakes in one life',       lambda s: s.kills >= 3),
	'kill5'  : ('fight',  'Kill 5 snakes in one life',       lambda s: s.kills >= 5),
	'bigger' : ('fight',  'Kill a snake longer than you',    lambda s: s.bigger),
	'pow3'   : ('play',   'Collect 3 power-ups in one life', lambda s: s.powers >= 3),
	'pow6'   : ('play',   'Collect 6 power-ups in one life', lambda s: s.powers >= 6),
	'live5'  : ('play',   'Survive 5 minutes in one life',   lambda s: s.age() >= 300),
	'live10' : ('play',   'Survive 10 minutes in one life',  lambda s: s.age() >= 600),
	'top1'   : ('play',   'Lead the live top 10',            lambda s: s.rank1),
	'len2000': ('grow',   'Reach length 2,000',              lambda s: s.best >= 2000),
	'eat1500': ('grow',   'Eat 1,500 orbs in one life',      lambda s: s.eaten >= 1500),
	'crown30': ('grow',   'Hold the crown for 30 seconds',   lambda s: s.crown_best >= 30),
	'kill8'  : ('fight',  'Kill 8 snakes in one life',       lambda s: s.kills >= 8),
	'big500' : ('fight',  'Kill a snake of length 500+',     lambda s: s.big_kill >= 500),
	'trap1'  : ('fight',  'Trap a snake inside your body',   lambda s: s.traps >= 1),
	'cop1'   : ('fight',  'Kill a cop',                      lambda s: s.feats.get('cops', 0) >= 1),
	'pow10'  : ('play',   'Collect 10 power-ups in one life', lambda s: s.powers >= 10),
	'portal2': ('play',   'Go through 2 portals in one life', lambda s: s.feats.get('portals', 0) >= 2),
	'sling1' : ('play',   'Slingshot around the black hole or go through a portal', lambda s: s.feats.get('slings', 0) + s.feats.get('portals', 0) >= 1)
}

# Cosmetics by slot, in the order the client knows them (index 0 is always the plain look). Each unlock is (key, label, requirement text, check against the stats row).
SLOTS = ('skin', 'hat', 'trail', 'burst', 'item', 'paint')

SLOT_WORDS = {'burst': 'death burst', 'paint': 'animated color'} # slots that are not called what they are

# Stats columns counted from what a snake did in a life (Snake.feats and life_feats), sums but for the ones in FEATS_MAX
FEATS = ('cops', 'demons', 'octos', 'arms', 'bulls', 'hunters', 'ninjas', 'constrictors', 'twofaces', 'revenges', 'portals', 'trips', 'mines', 'wanted', 'voids',
         'trains', 'ev8dors', 'giants', 'players', 'crowns', 'steals', 'slings', 'gems', 'pacifist', 'purist', 'life_orbs', 'splats', 'sprints', 'playtime',
         'nice', 'blazed', 'beast', 'leet', 'spooky', 'jolly', 'fridays', 'ouros', 'chickens', 'slices', 'kisses')

# The ones that keep the best life instead of adding up
FEATS_MAX = ('wanted', 'pacifist', 'purist', 'life_orbs')

# The stats columns that count as boss kills
BOSS_KILLS = ('demons', 'octos', 'bulls', 'hunters', 'ninjas', 'constrictors', 'twofaces')

def total(cols: tuple, n: int):
	'''A check that stats columns add up to n. It carries how far along a row is, for the progress shown next to it.

	:param cols: stats columns
	:param n: what it takes
	'''

	def check(r: dict) -> bool:
		return check.at(r) >= n
	check.at   = lambda r: sum(r.get(c, 0) for c in cols)
	check.goal = n
	check.secs = cols[0] in ('longest_life', 'playtime', 'crown')
	return check


def every(cols: tuple, n: int):
	'''A check that each of some stats columns has reached n, counting the ones that have.

	:param cols: stats columns
	:param n: what each one takes
	'''

	def check(r: dict) -> bool:
		return check.at(r) >= len(cols)
	check.at   = lambda r: sum(r.get(c, 0) >= n for c in cols)
	check.goal = len(cols)
	return check


def both(*checks):
	'''A check that needs every one of some checks, counting the ones that hold.

	:param checks: the checks
	'''

	def check(r: dict) -> bool:
		return all(c(r) for c in checks)
	check.at   = lambda r: sum(bool(c(r)) for c in checks)
	check.goal = len(checks)
	return check


def kinds(cols: tuple, n: int):
	'''A check that n of some stats columns are not zero.

	:param cols: stats columns
	:param n: how many of them
	'''

	def check(r: dict) -> bool:
		return check.at(r) >= n
	check.at   = lambda r: sum(r.get(c, 0) > 0 for c in cols)
	check.goal = n
	return check


@functools.lru_cache(maxsize=64)
def medal_count(row: tuple) -> int:
	'''Return how many achievements a stats row has, leaving out the ones for collecting looks. Kept, as every look and achievement that asks would count again.

	:param row: the items of the player's stats row
	'''

	return sum(bool(check(dict(row))) for group, _, _, _, check in ACHIEVEMENTS if group != 'COLLECTION')


@functools.lru_cache(maxsize=64)
def look_count(row: tuple) -> int:
	'''Return how many looks a stats row has unlocked.

	:param row: the items of the player's stats row
	'''

	return len(unlocked(dict(row)))


def medals(n: int):
	'''A check that a stats row has n achievements, not counting the ones for collecting looks (those count looks, which count medals).

	:param n: what it takes
	'''

	def check(r: dict) -> bool:
		return check.at(r) >= n
	check.at   = lambda r: medal_count(tuple(r.items()))
	check.goal = n
	return check


def looks(n: int):
	'''A check that a stats row has unlocked n looks.

	:param n: what it takes
	'''

	def check(r: dict) -> bool:
		return check.at(r) >= n
	check.at   = lambda r: look_count(tuple(r.items()))
	check.goal = n
	return check


def least(col: str, n: int):
	'''A check that a stats column has reached n.

	:param col: stats column
	:param n: what it takes
	'''

	return total((col,), n)


UNLOCKS = {
	'skin' : [('stripes',   'Stripes',   'Reach length 300',               least('best', 300)),
	          ('neon',      'Neon',      'Kill 25 snakes',                 least('kills', 25)),
	          ('rainbow',   'Rainbow',   'Complete 5 daily challenges',    least('challenges', 5)),
	          ('galaxy',    'Galaxy',    'Reach length 1,500',             least('best', 1500)),
	          ('fire',      'Flaming',   'Kill 50 snakes',                 least('kills', 50)),
	          ('glitter',   'Glitter',   'Collect 150 power-ups',          least('powerups', 150)),
	          ('python',    'Python',    'Reach length 800',               least('best', 800)),
	          ('candy',     'Candy cane', 'Complete 10 daily challenges',  least('challenges', 10)),
	          ('camo',      'Camo',      'Survive 15 minutes in one life', least('longest_life', 900)),
	          ('zebra',     'Zebra',     'Play 50 lives',                  least('games', 50)),
	          ('gold',      'Solid gold', 'Hold the crown for 2 minutes',  least('crown', 120)),
	          ('ice',       'Ice',       'Eat 50,000 orbs',                least('orbs', 50_000)),
	          ('toxic',     'Toxic',     'Kill 5 snakes in one life',      least('life_kills', 5)),
	          ('checker',   'Checkered', 'Lead the live top 10 5 times',   least('top1', 5)),
	          ('lava',      'Lava',      'Reach length 3,000',             least('best', 3000)),
	          ('void',      'Void',      'Kill a snake of length 1,500+',  least('biggest_kill', 1500)),
	          ('sirens', 'Sirens', 'Kill 25 cops', least('cops', 25)),
	          ('trippy', 'Trippy', 'Take LSD 25 times', least('trips', 25)),
	          ('hazard', 'Hazard', 'Kill the Hunter Worm', least('hunters', 1)),
	          ('tentacle', 'Tentacle', 'Take down the octopus 3 times', least('octos', 3)),
	          ('halves', 'Two-tone', 'Kill Two-Face', least('twofaces', 1)),
	          ('scales', 'Scales', 'Kill The Constrictor', least('constrictors', 1)),
	          ('earthworm', 'Earthworm', 'Kill the Alaskan Bull Worm', least('bulls', 1)),
	          ('hellfire', 'Hellfire', 'Trap the demon 3 times', least('demons', 3)),
	          ('shadow', 'Shadow', 'Kill the ninja 3 times', least('ninjas', 3)),
	          ('starry', 'Enter the Void', 'Go through the wormhole and touch your own tail before it is through', least('voids', 1)),
	          ('bee', 'Bumblebee', 'Kill 100 snakes', least('kills', 100)),
	          ('coral', 'Coral snake', 'Reach length 5,000', least('best', 5000)),
	          ('melon', 'Watermelon', 'Eat 10,000 orbs', least('orbs', 10_000)),
	          ('cotton', 'Cotton candy', 'Collect 10 power-ups', least('powerups', 10)),
	          ('sunset', 'Sunset', 'Survive 20 minutes in one life', least('longest_life', 1200)),
	          ('ocean', 'Ocean', 'Play for 2 hours in total', least('playtime', 7200)),
	          ('aurora', 'Aurora', 'Play on 14 different days', least('days', 14)),
	          ('vapor', 'Vaporwave', 'Take LSD 40 times', least('trips', 40)),
	          ('tiger', 'Tiger', 'Kill 12 snakes in one life', least('life_kills', 12)),
	          ('cow', 'Cow', 'Reach length 1,000 without a kill', least('pacifist', 1000)),
	          ('giraffe', 'Giraffe', 'Reach length 7,500', least('best', 7500)),
	          ('leopard', 'Leopard', 'Trap 25 snakes', least('traps', 25)),
	          ('brick', 'Brick wall', 'Die 200 times', least('deaths', 200)),
	          ('pizza', 'Pizza', 'Eat 1,000 orbs in one life', least('life_orbs', 1000)),
	          ('sushi', 'Sushi', 'Eat 5,000 orbs in one life', least('life_orbs', 5000)),
	          ('sprinkles', 'Sprinkles', 'Kill 40 cops', least('cops', 40)),
	          ('dice', 'Dice', 'Play 100 lives', least('games', 100)),
	          ('billiards', 'Billiards', 'Have 2 snakes trapped at once', least('multi_traps', 2)),
	          ('ladybug', 'Ladybug', 'Play on 3 different days', least('days', 3)),
	          ('skeleton', 'Skeleton', 'Die 300 times', least('deaths', 300)),
	          ('eyeball', 'Eyeballs', 'Kill EV8DOR 5 times', least('ev8dors', 5)),
	          ('circuit', 'Circuit board', 'Go through 75 portals', least('portals', 75)),
	          ('matrix', 'The code', 'Go through 150 portals', least('portals', 150)),
	          ('disco', 'Disco ball', 'Lead the live top 10 25 times', least('top1', 25)),
	          ('tvstatic', 'TV static', 'Hit 40 land mines', least('mines', 40)),
	          ('plasma', 'Plasma', 'Slingshot around the black hole 25 times', least('slings', 25)),
	          ('thunder', 'Thunder', 'Kill 20 snakes in one life', least('life_kills', 20)),
	          ('nuke', 'Radioactive', 'Hit 75 land mines', least('mines', 75)),
	          ('chrome', 'Chrome', 'Complete 50 daily challenges', least('challenges', 50)),
	          ('ruby', 'Ruby', "Eat 100 of the train's gems", least('gems', 100)),
	          ('emerald', 'Emerald', "Eat 500 of the train's gems", least('gems', 500)),
	          ('diamond', 'Diamond', "Eat 2,500 of the train's gems", least('gems', 2500)),
	          ('obsidian', 'Obsidian', 'Kill 5 different bosses', kinds(BOSS_KILLS, 5)),
	          ('glass', 'Stained glass', 'Trap 100 snakes', least('traps', 100)),
	          ('nebula', 'Nebula', 'Go through the void 5 times', least('voids', 5)),
	          ('horizon', 'Event horizon', 'Slingshot around the black hole 100 times', least('slings', 100)),
	          ('supernova', 'Supernova', 'Reach length 25,000', least('best', 25_000)),
	          ('phoenix', 'Phoenix', 'Get revenge 50 times', least('revenges', 50)),
	          ('royal', 'Royal', 'Steal the crown off 25 tails', least('steals', 25)),
	          ('ouroboros', 'Ouroboros', 'Reach length 100,000', least('best', 100_000))],
	'hat'  : [('party',     'Party hat', 'Play the Snake beta',            least('games', 1)),
	          ('crown',     'Crown',     'Lead the live top 10',           least('top1', 1)),
	          ('halo',      'Halo',      'Survive 10 minutes in one life', least('longest_life', 600)),
	          ('tophat',    'Top hat',   'Reach length 1,000',             least('best', 1000)),
	          ('horns',     'Devil horns', 'Trap the demon',               least('demons', 1)),
	          ('viking',    'Viking',    'Die 100 times',                  least('deaths', 100)),
	          ('propeller', 'Propeller cap', 'Play 10 lives',              least('games', 10)),
	          ('cowboy',    'Cowboy hat', 'Hold the crown for 30 seconds', least('crown', 30)),
	          ('catears',   'Cat ears',  'Collect 25 power-ups',           least('powerups', 25)),
	          ('police', 'Police cap', 'Kill 10 cops', least('cops', 10)),
	          ('headband', 'Headband', 'Kill the ninja', least('ninjas', 1)),
	          ('octohat', 'Octopus', 'Take down the octopus', least('octos', 1)),
	          ('cone', 'Traffic cone', 'Hit 5 land mines', least('mines', 5)),
	          ('chef', 'Chef hat', 'Eat 25,000 orbs', least('orbs', 25000)),
	          ('pirate', 'Pirate hat', 'Get revenge 5 times', least('revenges', 5)),
	          ('wizard', 'Wizard hat', 'Take LSD 5 times', least('trips', 5)),
	          ('antennae', 'Antennae', 'Go through 10 portals', least('portals', 10)),
	          ('mohawk', 'Mohawk', 'Kill 10 snakes in one life', least('life_kills', 10)),
	          ('sombrero', 'Sombrero', 'Play 200 lives', least('games', 200)),
	          ('beanie', 'Beanie', 'Play 5 lives', least('games', 5)),
	          ('ballcap', 'Baseball cap', 'Reach length 200', least('best', 200)),
	          ('fez', 'Fez', 'Go through 5 portals', least('portals', 5)),
	          ('hardhat', 'Hard hat', 'Hit a land mine', least('mines', 1)),
	          ('grad', 'Graduation cap', 'Complete 20 daily challenges', least('challenges', 20)),
	          ('santa', 'Santa hat', 'Play on Christmas Day', least('jolly', 1)),
	          ('bunny', 'Bunny ears', 'Collect 75 power-ups', least('powerups', 75)),
	          ('unicorn', 'Unicorn horn', 'Take LSD 30 times', least('trips', 30)),
	          ('jester', 'Jester', 'Die within 10 seconds 10 times', least('splats', 10)),
	          ('flowers', 'Flower crown', 'Reach length 500 without a kill', least('pacifist', 500)),
	          ('headphones', 'Headphones', 'Survive 25 minutes in one life', least('longest_life', 1500)),
	          ('astronaut', 'Astronaut', 'Slingshot around the black hole', least('slings', 1)),
	          ('samurai', 'Samurai', 'Kill the ninja 10 times', least('ninjas', 10)),
	          ('spartan', 'Spartan', 'Kill 300 snakes', least('kills', 300)),
	          ('ufo', 'UFO', 'Go through 50 portals', least('portals', 50)),
	          ('sharkfin', 'Shark fin', 'Kill a snake of length 3,000+', least('biggest_kill', 3000)),
	          ('duck', 'Rubber duck', 'Play on 7 different days', least('days', 7)),
	          ('cactus', 'Cactus', 'Reach length 2,000 without a power-up', least('purist', 2000)),
	          ('cake', 'Birthday cake', 'Play on 30 different days', least('days', 30)),
	          ('bulb', 'Light bulb', 'Earn 25 achievements', medals(25)),
	          ('brain', 'Brain', 'Earn 40 achievements', medals(40)),
	          ('saw', 'Saw blade', 'Kill 15 snakes in one life', least('life_kills', 15)),
	          ('storm', 'Storm cloud', 'Reach 5 wanted stars and kill 50 cops', both(least('wanted', 5), least('cops', 50))),
	          ('pumpkin', 'Pumpkin', 'Play on Halloween', least('spooky', 1)),
	          ('flameskull', 'Flaming skull', 'Trap the demon 10 times', least('demons', 10)),
	          ('laurel', 'Laurel wreath', 'Lead the live top 10 50 times', least('top1', 50)),
	          ('triplecrown', 'Triple crown', 'Hold the crown for 15 minutes', least('crown', 900)),
	          ('burger', 'Burger', 'Eat 250,000 orbs', least('orbs', 250_000)),
	          ('pimphat', 'Pimp hat', 'Steal the crown off 5 tails', least('steals', 5)),
	          ('football', 'Football helmet', 'Kill 60 snakes', least('kills', 60)),
	          ('army', 'Army helmet', 'Hit 50 land mines', least('mines', 50)),
	          ('bow', 'Pink bow', 'Eat 15,000 orbs', least('orbs', 15_000))],
	'trail': [('sparkle',   'Sparkle',   'Collect 50 power-ups',           least('powerups', 50)),
	          ('glow',      'Glow',      'Complete 15 daily challenges',   least('challenges', 15)),
	          ('flames',    'Flames',    'Reach length 2,000',             least('best', 2000)),
	          ('bubbles',   'Bubbles',   'Collect 100 power-ups',          least('powerups', 100)),
	          ('lovehearts', 'Hearts',   'Complete 25 daily challenges',   least('challenges', 25)),
	          ('cash',      'Cash',      'Hold the crown for 5 minutes',   least('crown', 300)),
	          ('stars', 'Stars', 'Reach 3 wanted stars', least('wanted', 3)),
	          ('donuts', 'Donuts', 'Kill 15 cops', least('cops', 15)),
	          ('notes', 'Music notes', 'Take LSD 10 times', least('trips', 10)),
	          ('bones', 'Skulls', 'Trap the demon 2 times', least('demons', 2)),
	          ('snowflakes', 'Snow', 'Survive 12 minutes in one life', least('longest_life', 720)),
	          ('leaves', 'Autumn leaves', 'Play 30 lives', least('games', 30)),
	          ('petals', 'Cherry blossom', 'Reach length 2,500 without a kill', least('pacifist', 2500)),
	          ('sparks', 'Lightning', 'Kill 6 snakes in one life', least('life_kills', 6)),
	          ('bats', 'Bats', 'Play on a Friday the 13th', least('fridays', 1)),
	          ('gemtrail', 'Gems', "Eat one of the train's gems", least('gems', 1)),
	          ('raindrops', 'Rain', 'Die 75 times', least('deaths', 75)),
	          ('bits', '8-bit', 'Reach length 750', least('best', 750)),
	          ('ripples', 'Ripples', 'Trap 10 snakes', least('traps', 10)),
	          ('ghosts', 'Ghosts', 'Get revenge 10 times', least('revenges', 10)),
	          ('fishes', 'Fish', 'Take down the octopus 5 times', least('octos', 5)),
	          ('pawprints', 'Paws', 'Collect 200 power-ups', least('powerups', 200)),
	          ('spades', 'Aces', 'Kill Two-Face 5 times', least('twofaces', 5)),
	          ('ribbon', 'Rainbow ribbon', 'Complete 40 daily challenges', least('challenges', 40)),
	          ('orbiters', 'Orbiters', 'Slingshot around the black hole 10 times', least('slings', 10)),
	          ('smoke', 'Smoke', 'Hit 25 land mines', least('mines', 25)),
	          ('feathers', 'Feathers', 'Kill EV8DOR 3 times', least('ev8dors', 3)),
	          ('clovers', 'Lucky clovers', 'Collect 7 power-ups in one life', least('life_powers', 7)),
	          ('moons', 'Moons', 'Play for 10 hours in total', least('playtime', 36_000)),
	          ('comet', 'Comet', 'Reach length 10,000', least('best', 10_000))],
	'burst': [('confetti',  'Confetti',  'Kill 10 snakes',                 least('kills', 10)),
	          ('pixels',    'Pixels',    'Kill 3 snakes in one life',      least('life_kills', 3)),
	          ('fireworks', 'Fireworks', 'Kill a snake of length 500+',    least('biggest_kill', 500)),
	          ('heartburst', 'Hearts',   'Die 25 times',                   least('deaths', 25)),
	          ('coins',     'Coins',     'Eat 10,000 orbs',                least('orbs', 10_000)),
	          ('skulls',    'Skulls',    'Kill 250 snakes',                least('kills', 250)),
	          ('starburst', 'Stars', 'Reach 4 wanted stars', least('wanted', 4)),
	          ('ink', 'Ink', 'Kill 8 octopus arms', least('arms', 8)),
	          ('trip', 'Acid trip', 'Take LSD 15 times', least('trips', 15)),
	          ('snowburst', 'Blizzard', 'Survive 8 minutes in one life', least('longest_life', 480)),
	          ('leafburst', 'Leaf pile', 'Play 40 lives', least('games', 40)),
	          ('zap', 'Zap', 'Kill 75 snakes', least('kills', 75)),
	          ('batburst', 'Bat cave', 'Trap the demon 4 times', least('demons', 4)),
	          ('gemburst', 'Jackpot', "Eat 50 of the train's gems", least('gems', 50)),
	          ('shockwave', 'Shockwave', 'Hit 10 land mines', least('mines', 10)),
	          ('spiral', 'Galaxy spiral', 'Go through 40 portals', least('portals', 40)),
	          ('implode', 'Implosion', 'Go through the void 3 times', least('voids', 3)),
	          ('rainbowring', 'Rainbow ring', 'Complete 30 daily challenges', least('challenges', 30)),
	          ('ghostburst', 'Ghosts', 'Die 150 times', least('deaths', 150)),
	          ('goldrain', 'Gold rain', 'Hold the crown for 10 minutes', least('crown', 600)),
	          ('donutburst', 'Donut spill', 'Kill 30 cops', least('cops', 30)),
	          ('pillow', 'Pillow fight', 'Die within 10 seconds', least('splats', 1)),
	          ('fountain', 'Lava fountain', 'Reach length 4,000', least('best', 4000)),
	          ('petalburst', 'Petals', 'Reach length 1,500 without a kill', least('pacifist', 1500)),
	          ('paws', 'Paws', 'Play on 5 different days', least('days', 5)),
	          ('novaburst', 'Supernova', 'Reach length 15,000', least('best', 15_000)),
	          ('bigbang', 'Big bang', 'Kill 1,000 snakes', least('kills', 1000))],
	'item' : [('donut', 'Donut', 'Kill a cop', least('cops', 1)),
	          ('handgun', 'Handgun', 'Kill 5 cops', least('cops', 5)),
	          ('cigarette', 'Cigarette', 'Play 25 lives', least('games', 25)),
	          ('fists', 'Buff arms', 'Kill 8 snakes in one life', least('life_kills', 8)),
	          ('cuffs', 'Handcuffs', 'Reach 5 wanted stars', least('wanted', 5)),
	          ('katana', 'Katana', 'Kill the ninja 2 times', least('ninjas', 2)),
	          ('pitchfork', 'Pitchfork', 'Trap the demon 5 times', least('demons', 5)),
	          ('trident', 'Trident', 'Take down the octopus 2 times', least('octos', 2)),
	          ('coin', 'Lucky coin', 'Kill Two-Face 3 times', least('twofaces', 3)),
	          ('knife', 'Knife', 'Get revenge', least('revenges', 1)),
	          ('beer', 'Beer', 'Play 75 lives', least('games', 75)),
	          ('boombox', 'Boombox', 'Lead the live top 10 10 times', least('top1', 10)),
	          ('mushroom', 'Mushroom', 'Take LSD', least('trips', 1)),
	          ('chain', 'Gold chain', 'Eat 100,000 orbs', least('orbs', 100000)),
	          ('portalgun', 'Portal gun', 'Go through 25 portals', least('portals', 25)),
	          ('moneybag', 'Money bag', 'Hold the crown for 3 minutes', least('crown', 180)),
	          ('bomb', 'Bomb', 'Hit 15 land mines', least('mines', 15)),
	          ('rose', 'Rose', 'Die 50 times', least('deaths', 50)),
	          ('lollipop', 'Lollipop', 'Collect 5 power-ups', least('powerups', 5)),
	          ('pizzaslice', 'Pizza slice', 'Eat 5,000 orbs', least('orbs', 5000)),
	          ('laser', 'Laser sword', 'Kill the ninja 5 times', least('ninjas', 5)),
	          ('hammer', 'War hammer', 'Take down the bull worm 3 times', least('bulls', 3)),
	          ('axe', 'Battle axe', 'Kill 150 snakes', least('kills', 150)),
	          ('guitar', 'Guitar', 'Survive 18 minutes in one life', least('longest_life', 1080)),
	          ('mic', 'Microphone', 'Lead the live top 10 3 times', least('top1', 3)),
	          ('boomerang', 'Boomerang', 'Go through 15 portals', least('portals', 15)),
	          ('wand', 'Magic wand', 'Take LSD 20 times', least('trips', 20)),
	          ('torch', 'Torch', 'Trap the demon 6 times', least('demons', 6)),
	          ('bat', 'Baseball bat', 'Kill 35 snakes', least('kills', 35)),
	          ('shuriken', 'Shuriken', 'Kill the ninja 4 times', least('ninjas', 4)),
	          ('scythe', 'Scythe', 'Kill 500 snakes', least('kills', 500)),
	          ('banana', 'Banana', 'Die within 10 seconds 5 times', least('splats', 5)),
	          ('coffee', 'Coffee', 'Play for 5 hours in total', least('playtime', 18_000)),
	          ('icecream', 'Ice cream', 'Reach length 1,000 without a power-up', least('purist', 1000)),
	          ('lantern', 'Lantern', 'Complete 35 daily challenges', least('challenges', 35)),
	          ('crystalball', 'Crystal ball', 'Play 7 days in a row', least('best_streak', 7)),
	          ('chainsaw', 'Chainsaw', 'Kill 25 snakes in one life', least('life_kills', 25)),
	          ('rocket', 'Rocket', 'Reach length 1,000 within 5 minutes', least('sprints', 1)),
	          ('spraycan', 'Spray can', 'Reach 5 wanted stars and kill 20 cops', both(least('wanted', 5), least('cops', 20))),
	          ('trophy', 'Trophy', 'Earn 50 achievements', medals(50)),
	          ('flag', 'Victory flag', 'Kill a real player', least('players', 1)),
	          ('excalibur', 'Excalibur', 'Kill every boss 5 times', every(BOSS_KILLS, 5)),
	          ('yoyo', 'Yo-yo', 'Ride the slingshot 5 times', least('slings', 5)),
	          ('balloon', 'Balloon', 'Play on 10 different days', least('days', 10)),
	          ('ak47', 'AK-47', 'Kill 60 cops', least('cops', 60)),
	          ('noodles', 'Wiggly arms', 'Play 20 lives', least('games', 20)),
	          ('shades', 'Sunglasses', 'Lead the live top 10 2 times', least('top1', 2)),
	          ('candycane', 'Candy cane', 'Complete 3 daily challenges', least('challenges', 3)),
	          ('eyepatch', 'Eyepatch', 'Get revenge 3 times', least('revenges', 3)),
	          ('monocle', 'Monocle', 'Hold the crown for 4 minutes', least('crown', 240)),
	          ('mustache', 'Fancy mustache', 'Lead the live top 10 7 times', least('top1', 7)),
	          ('glasses', 'Glasses', 'Play 35 lives', least('games', 35)),
	          ('lips', 'Kissy lips', 'Crash head-on with a snake of your exact length, so you both die', least('kisses', 1))],
	'paint': [('ember', 'Ember', 'Reach length 400', least('best', 400)),
	          ('bubblegum', 'Bubblegum', 'Play 15 lives', least('games', 15)),
	          ('deepsea', 'Deep sea', 'Survive 7 minutes in one life', least('longest_life', 420)),
	          ('mint', 'Mint wave', 'Collect 40 power-ups', least('powerups', 40)),
	          ('forest', 'Forest', 'Eat 20,000 orbs', least('orbs', 20_000)),
	          ('sunrise', 'Sunrise', 'Play on 4 different days', least('days', 4)),
	          ('lavender', 'Lavender', 'Complete 7 daily challenges', least('challenges', 7)),
	          ('patrol', 'Patrol', 'Reach 2 wanted stars', least('wanted', 2)),
	          ('goldshine', 'Gold shimmer', 'Hold the crown for 1 minute', least('crown', 60)),
	          ('silvershine', 'Silver shimmer', 'Take the crown 10 times', least('crowns', 10)),
	          ('bronzeshine', 'Bronze shimmer', 'Take the crown 3 times', least('crowns', 3)),
	          ('bloodmoon', 'Blood moon', 'Kill 200 snakes', least('kills', 200)),
	          ('glacier', 'Glacier', 'Survive 30 minutes in one life', least('longest_life', 1800)),
	          ('thermal', 'Thermal', 'Kill a snake of length 2,000+', least('biggest_kill', 2000)),
	          ('hologram', 'Hologram', 'Go through 100 portals', least('portals', 100)),
	          ('cosmic', 'Cosmic', 'Go through the void 10 times', least('voids', 10)),
	          ('chameleon', 'Chameleon', 'Kill EV8DOR 10 times', least('ev8dors', 10)),
	          ('venom', 'Venom', 'Kill The Constrictor 5 times', least('constrictors', 5)),
	          ('acid', 'Acid', 'Take LSD 100 times', least('trips', 100)),
	          ('rgb', 'Gamer RGB', 'Play for 24 hours in total', least('playtime', 86_400)),
	          ('rainbowflow', 'Rainbow flow', 'Complete 75 daily challenges', least('challenges', 75)),
	          ('midas', 'Midas', 'Hold the crown for 20 minutes', least('crown', 1200)),
	          ('northern', 'Northern lights', 'Play 30 days in a row', least('best_streak', 30)),
	          ('infinity', 'Infinity', 'Earn 100 achievements', medals(100))]
}


# How many looks there are to unlock
LOOKS = sum(len(items) for items in UNLOCKS.values())

# (group, how hard from 1 to 4, name, how to get it, check against the stats row). What the SECRET ones take is only told to those who have them.
ACHIEVEMENTS = [
	('GROWTH', 1, 'Hatchling', 'Reach length 100', least('best', 100)),
	('GROWTH', 1, 'Wet Noodle', 'Reach length 500', least('best', 500)),
	('GROWTH', 1, 'Danger Noodle', 'Reach length 1,000', least('best', 1000)),
	('GROWTH', 2, 'Extension Cord', 'Reach length 2,500', least('best', 2500)),
	('GROWTH', 2, 'Conga Line', 'Reach length 5,000', least('best', 5000)),
	('GROWTH', 3, 'Freight Train', 'Reach length 10,000', least('best', 10_000)),
	('GROWTH', 3, 'Visible From Space', 'Reach length 25,000', least('best', 25_000)),
	('GROWTH', 4, 'World Serpent', 'Reach length 50,000', least('best', 50_000)),
	('GROWTH', 4, 'Where Does It End', 'Reach length 100,000', least('best', 100_000)),
	('GROWTH', 1, 'Snack Time', 'Eat 1,000 orbs', least('orbs', 1000)),
	('GROWTH', 2, 'All You Can Eat', 'Eat 100,000 orbs', least('orbs', 100_000)),
	('GROWTH', 3, 'Bottomless Pit', 'Eat 1,000,000 orbs', least('orbs', 1_000_000)),
	('GROWTH', 4, 'Ate The Whole Arena', 'Eat 10,000,000 orbs', least('orbs', 10_000_000)),
	('GROWTH', 2, 'Big Appetite', 'Eat 2,500 orbs in one life', least('life_orbs', 2500)),
	('GROWTH', 3, 'Competitive Eater', 'Eat 25,000 orbs in one life', least('life_orbs', 25_000)),
	('GROWTH', 2, 'Sprinter', 'Reach length 1,000 within the first 5 minutes of a life', least('sprints', 1)),
	('GROWTH', 3, 'Speedrunner', 'Do it 25 times', least('sprints', 25)),
	('CARNAGE', 1, 'First Blood', 'Kill a snake', least('kills', 1)),
	('CARNAGE', 1, 'Exterminator', 'Kill 50 snakes', least('kills', 50)),
	('CARNAGE', 2, 'Snake Charmer', 'Kill 250 snakes', least('kills', 250)),
	('CARNAGE', 3, 'Saint Patrick', 'Kill 1,000 snakes', least('kills', 1000)),
	('CARNAGE', 4, 'Extinction Event', 'Kill 10,000 snakes', least('kills', 10_000)),
	('CARNAGE', 1, 'Hat Trick', 'Kill 3 snakes in one life', least('life_kills', 3)),
	('CARNAGE', 2, 'Killing Spree', 'Kill 10 snakes in one life', least('life_kills', 10)),
	('CARNAGE', 3, 'Unstoppable', 'Kill 25 snakes in one life', least('life_kills', 25)),
	('CARNAGE', 4, 'One Snake Army', 'Kill 75 snakes in one life', least('life_kills', 75)),
	('CARNAGE', 1, 'David', 'Kill a snake longer than you', least('giants', 1)),
	('CARNAGE', 3, 'Goliath Had It Coming', 'Kill 100 snakes longer than you', least('giants', 100)),
	('CARNAGE', 2, 'Whale Hunter', 'Kill a snake of length 2,500+', least('biggest_kill', 2500)),
	('CARNAGE', 4, 'Leviathan', 'Kill a snake of length 25,000+', least('biggest_kill', 25_000)),
	('CARNAGE', 1, 'Nothing Personal', 'Kill a real player', least('players', 1)),
	('CARNAGE', 2, 'It Was Personal', 'Kill 25 real players', least('players', 25)),
	('CARNAGE', 4, 'Public Enemy', 'Kill 500 real players', least('players', 500)),
	('CARNAGE', 1, 'Payback', 'Get revenge on whoever killed you last', least('revenges', 1)),
	('CARNAGE', 3, 'Holds A Grudge', 'Get revenge 75 times', least('revenges', 75)),
	('SURVIVAL', 1, 'Still Here', 'Survive 5 minutes in one life', least('longest_life', 300)),
	('SURVIVAL', 2, 'Hard To Kill', 'Survive 20 minutes in one life', least('longest_life', 1200)),
	('SURVIVAL', 3, 'Cockroach', 'Survive an hour in one life', least('longest_life', 3600)),
	('SURVIVAL', 4, 'Forgot How To Die', 'Survive 3 hours in one life', least('longest_life', 10_800)),
	('SURVIVAL', 1, 'Warming Up', 'Play for an hour in total', least('playtime', 3600)),
	('SURVIVAL', 2, 'Part-Time Job', 'Play for 20 hours in total', least('playtime', 72_000)),
	('SURVIVAL', 3, 'Full-Time Snake', 'Play for 100 hours in total', least('playtime', 360_000)),
	('SURVIVAL', 4, 'Touch Grass', 'Play for 500 hours in total', least('playtime', 1_800_000)),
	('SURVIVAL', 1, 'Regular', 'Play on 5 different days', least('days', 5)),
	('SURVIVAL', 3, 'Part Of The Furniture', 'Play on 100 different days', least('days', 100)),
	('SURVIVAL', 1, 'Three-Peat', 'Play 3 days in a row', least('best_streak', 3)),
	('SURVIVAL', 2, 'Two Weeks Notice', 'Play 14 days in a row', least('best_streak', 14)),
	('SURVIVAL', 4, 'No Days Off', 'Play 100 days in a row', least('best_streak', 100)),
	('SURVIVAL', 1, 'Learning Experience', 'Die 10 times', least('deaths', 10)),
	('SURVIVAL', 2, 'Frequent Dier', 'Die 250 times', least('deaths', 250)),
	('SURVIVAL', 3, 'Professional Corpse', 'Die 2,500 times', least('deaths', 2500)),
	('SURVIVAL', 1, 'Speed Bump', 'Die within 10 seconds', least('splats', 1)),
	('SURVIVAL', 2, 'Lemming', 'Die within 10 seconds 50 times', least('splats', 50)),
	('SURVIVAL', 2, 'Pacifist', 'Reach length 1,000 without a kill', least('pacifist', 1000)),
	('SURVIVAL', 3, 'Conscientious Objector', 'Reach length 5,000 without a kill', least('pacifist', 5000)),
	('SURVIVAL', 4, 'Buddha', 'Reach length 20,000 without a kill', least('pacifist', 20_000)),
	('SURVIVAL', 2, 'All Natural', 'Reach length 1,500 without a power-up', least('purist', 1500)),
	('SURVIVAL', 3, 'Drug Free', 'Reach length 7,500 without a power-up', least('purist', 7500)),
	('THE LAW', 1, 'Bad Influence', 'Kill a cop', least('cops', 1)),
	('THE LAW', 2, 'Repeat Offender', 'Kill 25 cops', least('cops', 25)),
	('THE LAW', 3, 'Kingpin', 'Kill 150 cops', least('cops', 150)),
	('THE LAW', 4, 'Abolished', 'Kill 1,000 cops', least('cops', 1000)),
	('THE LAW', 1, 'Person Of Interest', 'Reach 2 wanted stars', least('wanted', 2)),
	('THE LAW', 2, 'Most Wanted', 'Reach 5 wanted stars', least('wanted', 5)),
	('BOSSES', 1, 'Exorcist', 'Burn the demon in a ring of fire', least('demons', 1)),
	('BOSSES', 1, 'Calamari', 'Take down the octopus snake', least('octos', 1)),
	('BOSSES', 2, 'Handsy', 'Kill 50 octopus arms', least('arms', 50)),
	('BOSSES', 3, 'Gone Fishing', 'Kill the Alaskan Bull Worm', least('bulls', 1)),
	('BOSSES', 3, 'Hunter Hunted', 'Kill the hunter worm', least('hunters', 1)),
	('BOSSES', 1, 'Saw It Coming', 'Kill the ninja', least('ninjas', 1)),
	('BOSSES', 1, 'Room To Breathe', 'Kill The Constrictor', least('constrictors', 1)),
	('BOSSES', 1, 'Heads And Tails', 'Kill Two-Face', least('twofaces', 1)),
	('BOSSES', 2, 'You Can Run', 'Kill EV8DOR', least('ev8dors', 1)),
	('BOSSES', 2, 'Derailed', 'Kill the train', least('trains', 1)),
	('BOSSES', 3, 'Boss Rush', 'Kill every boss at least once', every(BOSS_KILLS, 1)),
	('BOSSES', 4, 'Final Boss', 'Kill every boss 10 times', every(BOSS_KILLS, 10)),
	('BOSSES', 2, 'Big Game', 'Kill 25 bosses', total(BOSS_KILLS, 25)),
	('BOSSES', 3, 'Bossophobia', 'Give the bosses a reason: kill 200', total(BOSS_KILLS, 200)),
	('BOSSES', 3, 'Demon Time', 'Trap the demon 25 times', least('demons', 25)),
	('TRAPS', 1, 'Hugger', 'Trap a snake inside your body', least('traps', 1)),
	('TRAPS', 2, 'Warden', 'Trap 50 snakes', least('traps', 50)),
	('TRAPS', 3, 'Maximum Security', 'Trap 500 snakes', least('traps', 500)),
	('TRAPS', 2, 'Double Booked', 'Have 2 snakes trapped at once', least('multi_traps', 2)),
	('TRAPS', 3, 'Petting Zoo', 'Have 4 snakes trapped at once', least('multi_traps', 4)),
	('TRAPS', 4, 'Snake Pit', 'Have 8 snakes trapped at once', least('multi_traps', 8)),
	('TRAPS', 2, 'Serial Hugger', 'Trap 10 snakes in one life', least('life_traps', 10)),
	('CROWN', 1, 'Finders Keepers', 'Take the crown', least('crowns', 1)),
	('CROWN', 2, 'Heir Apparent', 'Take the crown 50 times', least('crowns', 50)),
	('CROWN', 1, 'Yoink', "Steal the crown off someone's tail", least('steals', 1)),
	('CROWN', 3, 'Coup Artist', 'Steal the crown 75 times', least('steals', 75)),
	('CROWN', 2, 'Good To Be King', 'Hold the crown for 5 minutes', least('crown', 300)),
	('CROWN', 4, 'Divine Right', 'Hold the crown for 30 minutes', least('crown', 1800)),
	('CROWN', 1, 'Top Of The Pile', 'Lead the live top 10', least('top1', 1)),
	('CROWN', 3, 'Dynasty', 'Lead the live top 10 100 times', least('top1', 100)),
	('ARENA', 2, 'ENTER THE VOID', 'Go through the wormhole and touch your own tail while it is still going in the other side', least('voids', 1)),
	('ARENA', 4, 'Void Regular', 'Enter the void 25 times', least('voids', 25)),
	('ARENA', 1, 'Now You See Me', 'Go through a portal', least('portals', 1)),
	('ARENA', 3, 'Frequent Flyer', 'Go through 250 portals', least('portals', 250)),
	('ARENA', 1, 'Gravity Assist', 'Slingshot around the black hole', least('slings', 1)),
	('ARENA', 3, 'Rocket Scientist', 'Slingshot around the black hole 150 times', least('slings', 150)),
	('ARENA', 4, 'OUROBOROS', 'Circle the whole map and bite your own tail', least('ouros', 1)),
	('ARENA', 4, 'Kiss The Snake', 'Crash head-on with a snake of your exact length, so you both die', least('kisses', 1)),
	('ARENA', 3, 'Winner Winner', 'Catch the chicken', least('chickens', 1)),
	('ARENA', 2, 'Clean Cut', 'Slice a snake with the katana', least('slices', 1)),
	('ARENA', 1, 'Watch Your Step', 'Hit a land mine', least('mines', 1)),
	('ARENA', 3, 'Bomb Disposal', 'Hit 100 land mines, the hard way', least('mines', 100)),
	('ARENA', 2, 'Train Robber', "Eat 25 of the train's gems", least('gems', 25)),
	('ARENA', 3, 'Dragon Hoard', "Eat 1,000 of the train's gems", least('gems', 1000)),
	('ARENA', 1, 'Good Trip', 'Take LSD', least('trips', 1)),
	('ARENA', 3, 'Never Came Back', 'Take LSD 150 times', least('trips', 150)),
	('ARENA', 1, 'Powered Up', 'Collect 10 power-ups', least('powerups', 10)),
	('ARENA', 2, 'Pill Popper', 'Collect 500 power-ups', least('powerups', 500)),
	('ARENA', 3, 'Pharmacist', 'Collect 5,000 power-ups', least('powerups', 5000)),
	('ARENA', 3, 'Overdose', 'Collect 30 power-ups in one life', least('life_powers', 30)),
	('COLLECTION', 1, 'Daily Driver', 'Complete a daily challenge', least('challenges', 1)),
	('COLLECTION', 2, 'Creature Of Habit', 'Complete 30 daily challenges', least('challenges', 30)),
	('COLLECTION', 4, 'Never Misses', 'Complete 365 daily challenges', least('challenges', 365)),
	('COLLECTION', 1, 'Fashion Sense', 'Unlock 10 looks', looks(10)),
	('COLLECTION', 2, 'Walk-In Closet', 'Unlock 50 looks', looks(50)),
	('COLLECTION', 3, 'Drip Lord', 'Unlock 125 looks', looks(125)),
	('COLLECTION', 4, 'Everything Must Go', 'Unlock every look', looks(LOOKS)),
	('SECRET', 2, 'Nice.', 'Die at length 69', least('nice', 1)),
	('SECRET', 2, 'Blaze It', 'Die at length 420', least('blazed', 1)),
	('SECRET', 3, 'Number Of The Beast', 'Die at length 666', least('beast', 1)),
	('SECRET', 3, 'L33T', 'Die at length 1337', least('leet', 1)),
	('SECRET', 2, 'Trick Or Treat', 'Play on Halloween', least('spooky', 1)),
	('SECRET', 2, 'Ho Ho Hiss', 'Play on Christmas Day', least('jolly', 1)),
	('SECRET', 2, 'Unlucky For Some', 'Play on a Friday the 13th', least('fridays', 1))
]


def achieved(row: dict) -> list:
	'''Return every achievement as {group, tier, name, need, have, at} for a stats row, at being [how far along, what it takes] while it is not done.

	:param row: the player's stats row, or None
	'''

	out = []
	for group, tier, name, need, check in ACHIEVEMENTS:
		have   = bool(row and check(row))
		hidden = group == 'SECRET' and not have
		out.append({'group': group, 'tier': tier, 'name': '???' if hidden else name, 'need': 'a secret, stumble into it' if hidden else need, 'have': have, 'at': None if hidden else progress(row, check)})
	return out


def bosses(row: dict) -> int:
	'''Return how many bosses a stats row has killed.

	:param row: the player's stats row
	'''

	return sum(row[c] for c in BOSS_KILLS)


def daily(day: str) -> list:
	'''Return the ids of a UTC day's challenges, one from each group, the same for everyone.

	:param day: the day as YYYY-MM-DD
	'''

	rng    = random.Random(int.from_bytes(hashlib.sha256(f'snake-daily-{day}'.encode()).digest()[:8], 'big'))
	groups = {}
	for cid, (group, _, _) in CHALLENGES.items():
		groups.setdefault(group, []).append(cid)
	return [rng.choice(ids) for ids in groups.values()]


def life_feats(life: dict, now: float) -> dict:
	'''Return the feats worked out from a finished life as a whole, to add to the ones counted while it was played.

	:param life: the life as made by on_death in app.py
	:param now: when it ended
	'''

	day   = datetime.datetime.fromtimestamp(now, datetime.UTC)
	best  = life['best']
	feats = {'playtime': life['life'], 'life_orbs': life['eaten'], 'spooky': (day.month, day.day) == (10, 31), 'jolly': (day.month, day.day) == (12, 25), 'fridays': (day.weekday(), day.day) == (4, 13)}
	if not life['kills']:
		feats['pacifist'] = best
	if not life['powers']:
		feats['purist'] = best
	if life['died']:
		feats['splats'] = life['life'] < 10
		for col, n in (('nice', 69), ('blazed', 420), ('beast', 666), ('leet', 1337)):
			feats[col] = life.get('end') == n
	return {k: int(v) for k, v in feats.items()}


def look_from(choice: dict, row: dict) -> list:
	'''Return a player's chosen cosmetics as [skin, hat, trail, burst, item, paint] indexes, dropping any that are not unlocked, or None for the plain look.

	:param choice: slot -> key as the player picked them
	:param row: the player's stats row, or None for a guest
	'''

	have = unlocked(row)
	look = []
	for slot in SLOTS:
		keys = [u[0] for u in UNLOCKS[slot]]
		key  = choice.get(slot) if isinstance(choice, dict) else None
		look.append(keys.index(key) + 1 if key in keys and key in have else 0)
	return look if any(look) else None


def met(snake, done: set, day: str) -> list:
	'''Return the ids of today's challenges a live snake has just completed.

	:param snake: a game.Snake
	:param done: challenge ids already completed today by this player
	:param day: today as YYYY-MM-DD
	'''

	return [cid for cid in daily(day) if cid not in done and CHALLENGES[cid][2](snake)]


def progress(row: dict, check) -> list:
	'''Return [how far along, what it takes, whether that is seconds] for a check that a stats row has not met yet, otherwise None. One-step checks have no progress to show.

	:param row: the player's stats row, or None
	:param check: a check made by least() and friends
	'''

	if not row or check.goal < 2 or check(row):
		return None
	return [int(check.at(row)), check.goal, getattr(check, 'secs', False)]


def today() -> str:
	'''Return the current UTC day as YYYY-MM-DD.'''

	return datetime.datetime.now(datetime.UTC).strftime('%Y-%m-%d')


def yesterday() -> str:
	'''Return the UTC day before today as YYYY-MM-DD.'''

	return (datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=1)).strftime('%Y-%m-%d')


def unlocked(row: dict) -> set:
	'''Return the keys of every cosmetic a stats row has earned.

	:param row: the player's stats row, or None
	'''

	if not row:
		return set()
	return {key for slot in SLOTS for key, _, _, check in UNLOCKS[slot] if check(row)}
