/* snake - Developed by acidvegas (https://github.com/acidvegas)
   Client: renders the server's arena with interpolation, sends steering angle + boost */
(function () {
	'use strict';

	const ARENA_R = 4000, TICK_MS = 40, DT = 0.04, DELAY = 2.0, SEG = 12, Q = 4, RING = 512, HIST = 12;
	const SPEED = 170, BOOST_SPEED = 360, MIN_BOOST = 14; // same as the server, for predicting your own head
	const COLORS = ['#ff5c8a', '#ffb020', '#ffe14d', '#5ce065', '#3ec7ff', '#6c7bff', '#b16cff', '#ff7ad9', '#2fe0c0', '#ff6b4a', '#9be15d', '#ff9ecf'];
	const $ = (id) => document.getElementById(id);

	const cv = $('view');
	let ctx = cv.getContext('2d', { alpha: false }); // swapped for a moment by drawIcon
	const mini = $('mini'), mx = mini.getContext('2d');
	let W = 0, H = 0, DPR = 1, RS = 1; // css size, device pixel ratio (capped at 2), render scale (drops on slow devices)

	const snakes = new Map(); // id -> snake (see newSnake)
	const orbs = new Map();   // id -> {x, y, v, c, ph, born}
	const eating = [];        // orbs flying into a mouth
	let pit = [0, 0, 0], pitR = 0, pitReach = 0; // the black hole in the middle: radius, reach and pull as the server has them, and the first two eased for drawing
	let ws = null, myId = null, playing = false, zoom = 1, zoomT = 1, lastFrame = 0;
	let powers = [], myFx = [], hudBox = null;
	let zones = [], holes = [], mines = [], crown = null; // crown: [holder id or 0, x, y, seconds held, holder name]
	const ZONE_SPEED = { zippy: 1.6, mud: 0.45, lag: 1, safe: 1, zoomin: 1, zoomout: 1, microwave: 1 }, CROWN_SLOW = 0.8; // same as the server, for predicting your own head
	const ZONE_LOOK = { zippy: ['#ffe14d', 'ZIPPY ZONE'], mud: ['#a0703a', 'MUD ZONE'], lag: ['#b16cff', 'LAG ZONE'], safe: ['#5ce065', 'SAFE ZONE'], zoomin: ['#3ec7ff', 'ZOOM IN'], zoomout: ['#ff7ad9', 'ZOOM OUT'], microwave: ['#ff6a2a', 'MICROWAVE'] };
	const KIND = { cop: 2, demon: 3, constrictor: 4, ev8dor: 5, train: 6, bullworm: 7, huntworm: 8, octopus: 9, tentacle: 10, ninja: 11, twoface: 12, chicken: 13 };
	const OCTO_R = 150, ARMS = 8, ARM_PTS = 28, ARM_SPIN = 0.004; // the octopus snake, same as the server
	const ZOOM_EASE = 800; // ms, the server culls with the same easing
	const FX = { magnet: 1, speed: 2, ghost: 4, double: 8, shield: 16, repel: 32, lsd: 64, rush: 128, katana: 256, drumstick: 512 };
	const POWER_COLORS = { magnet: '#ff5c8a', speed: '#ffd23f', ghost: '#b9a8ff', double: '#5ce065', shield: '#3ec7ff', frenzy: '#ff9b3d', lsd: '#d13cff', rush: '#2fe0c0', repel: '#e0362c', katana: '#3a4668', drumstick: '#f58a1f' };
	const POWER_HELP = { magnet: 'pulls in far-away orbs', speed: 'free boost', ghost: 'pass through snakes', double: 'orbs worth 2x', shield: 'survive one crash', frenzy: 'orb burst around you', lsd: 'everything gets weird', rush: 'from the gems the train leaves: everything faster, boost for free', repel: 'a bad one: pushes the orbs away from you', katana: 'very rare, 5 seconds, one cut: run into the side of a snake and slice the rest of it off. not on bosses', drumstick: 'what the chicken drops: 5% faster, 10% on a boost, for an hour or until you die' };
	const GEMS = ['#ff2f5e', '#1fe07a', '#3f8cff', '#e6f4ff'], RUSH = 1.35, SLING = 1.8, SLING_FROM = 1.5, PIT_SPIN = 0.6; // gem colors (sent as the ones after COLORS) and how much faster they make you
	const TRAIN_RING = ARENA_R - 258;
	const CHICKEN_SPEED = 520, DRUMSTICK = [1.05, 1.1]; // same as the server
	let watching = false, watchId = 0, wide = 1, wideAt = 0; // observe mode: who the camera follows, and your own zoom on top
	let ouro = null; // while the train eats its own tail and the arena holds still: { id, t0, k, gems: [x, y, color, ...] from the tail up }
	let party = false; // party mode is on
	const sinking = []; // snakes the black hole swallowed, see drawSinking
	let nemesis = 0, stars = 0; // the snake that killed you last, and your wanted level
	let tickOff = null, lastK = 0, camX = 0, camY = 0;
	const camT = [0, 0];
	let topList = [], miniList = [], online = [0, 0];
	let angle = 0, boost = false, sentA = null, sentB = null, sentAt = 0;
	const AGAIN_GUARD = 500; // ms after the game over card shows before space, enter or a tap respawns
	let deadShown = 0;
	let streak = 0, lastEat = 0, lastKills = 0, wasBoost = false, warnAt = 0, shownLen = -1, shownKills = -1;
	let color = localStorage.getItem('snake.color') || COLORS[Math.floor(Math.random() * COLORS.length)];

	// network and performance numbers for the F3 overlay
	let rtt = 60, bytesIn = 0, showPerf = false, perfAt = 0, frames = 0, frameMax = 0, jsSum = 0, jsMax = 0;
	const inputs = []; // recent inputs as sent: [time, angle, boost], replayed to predict your own head
	const pred = { x: 0, y: 0, a: 0, ok: false, offX: 0, offY: 0, offA: 0, bx: new Float32Array(64), by: new Float32Array(64), bn: 0 };

	/* ---------- BYTE, the head: static/hero.png with the jaw sliding to chomp, like acid-maze ---------- */

	const FACE = new Image(), JAW_Y = 148, JAW = [23, 12, 0, 12];
	let heads = {}, headCount = 0;
	let headBudget = 2;
	FACE.src = 'static/hero.png';

	/* BYTE in a snake's color: only his yellow skin is recolored (keeping its shading), the outline, eyes, teeth and tongue stay */
	function headSprite(col, f) {
		const key = col + f;
		if (heads[key]) return heads[key];
		if (!FACE.complete || !FACE.naturalWidth) return null;
		if (headBudget-- <= 0) return heads[col + 1] || null; // at most a couple of new tints per frame, so a crowd arriving doesn't stall it
		const n = FACE.naturalWidth, m = 128, c = document.createElement('canvas'); // 128px is plenty for the biggest head on screen
		c.width = c.height = m;
		const x = c.getContext('2d', { willReadFrequently: true }), d = JAW[f], k = m / n;
		x.drawImage(FACE, 0, 0, n, JAW_Y, 0, 0, m, JAW_Y * k);
		x.drawImage(FACE, 0, JAW_Y + d, n, n - JAW_Y - d, 0, JAW_Y * k, m, (n - JAW_Y - d) * k);
		const img = x.getImageData(0, 0, m, m), px = img.data, v = parseInt(col.slice(1), 16);
		const tr = (v >> 16) & 255, tg = (v >> 8) & 255, tb = v & 255;
		for (let i = 0; i < px.length; i += 4) {
			const r = px[i], g = px[i + 1], b = px[i + 2];
			if (r > 120 && g > 100 && r - b > 80 && g > r * 0.6) { // yellow skin, not the red tongue or white teeth
				const k = Math.min(1.1, (r + g) / 480);
				px[i] = Math.min(255, tr * k); px[i + 1] = Math.min(255, tg * k); px[i + 2] = Math.min(255, tb * k);
			}
		}
		x.putImageData(img, 0, 0);
		if (++headCount > 260) { heads = {}; headCount = 1; } // animated colors make new ones all the time
		heads[key] = c;
		return c;
	}

	function mix(hex, t, f) {
		// blend a color toward t (0 = black, 255 = white) by f
		const n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) { return Math.round(v + (t - v) * f); });
		return 'rgb(' + c.join(',') + ')';
	}

	/* plump orbs: a soft halo with a glossy candy ball in the middle, one per color (the source for the sized copies below) */
	const glow = COLORS.map(function (col) {
		const c = document.createElement('canvas'), s = 96, h = s / 2;
		c.width = c.height = s;
		const x = c.getContext('2d');
		let g = x.createRadialGradient(h, h, 0, h, h, h);
		g.addColorStop(0, col + 'aa');
		g.addColorStop(0.35, col + '44');
		g.addColorStop(1, col + '00');
		x.fillStyle = g;
		x.fillRect(0, 0, s, s);
		const r = s * 0.2;
		g = x.createRadialGradient(h - r * 0.35, h - r * 0.4, r * 0.1, h, h, r);
		g.addColorStop(0, mix(col, 255, 0.75));
		g.addColorStop(0.55, col);
		g.addColorStop(1, mix(col, 0, 0.25));
		x.fillStyle = g;
		x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
		x.fillStyle = 'rgba(255,255,255,0.8)';
		x.beginPath(); x.ellipse(h - r * 0.35, h - r * 0.45, r * 0.32, r * 0.2, -0.6, 0, Math.PI * 2); x.fill();
		return c;
	}).concat(GEMS.map(function (col) { // cut gems, for after the train
		const c = document.createElement('canvas'), s = 96, h = s / 2, r = s * 0.27;
		c.width = c.height = s;
		const x = c.getContext('2d'), g = x.createRadialGradient(h, h, 0, h, h, h);
		g.addColorStop(0, col + 'cc'); g.addColorStop(0.5, col + '55'); g.addColorStop(1, col + '00');
		x.fillStyle = g; x.fillRect(0, 0, s, s);
		x.translate(h, h);
		const top = [[-r * 0.55, -r * 0.75], [r * 0.55, -r * 0.75]], mid = [[-r, -r * 0.2], [-r * 0.4, -r * 0.2], [r * 0.4, -r * 0.2], [r, -r * 0.2]], tip = [0, r];
		for (const [f, t, ...pts] of [[0.45, 255, top[0], mid[0], mid[1]], [0.75, 255, top[0], top[1], mid[2], mid[1]], [0.2, 255, top[1], mid[2], mid[3]], [0.1, 0, mid[0], mid[1], tip], [0.35, 255, mid[1], mid[2], tip], [0.35, 0, mid[2], mid[3], tip]]) {
			x.fillStyle = mix(col, t, f); x.beginPath();
			for (const p of pts) x.lineTo(p[0], p[1]);
			x.fill();
		}
		x.strokeStyle = 'rgba(255,255,255,0.9)'; x.lineWidth = 2; x.lineJoin = 'round'; x.beginPath();
		for (const p of [top[0], top[1], mid[3], tip, mid[0]]) x.lineTo(p[0], p[1]);
		x.closePath(); x.stroke();
		return c;
	}));

	/* sprites are drawn once per color and on-screen size, then blitted 1:1 at whole pixels (the fast path for drawImage) */
	let sized = new Map(), sizedCount = 0, sizedNew = 0;
	function sizedSprite(key, d, draw) {
		let c = sized.get(key);
		if (c) return c;
		if (sizedCount > 3000) { sized = new Map(); sizedCount = 0; } // zooming makes new sizes, drop old ones now and then
		sizedNew++;
		c = document.createElement('canvas');
		c.width = c.height = d;
		draw(c.getContext('2d'), d);
		sized.set(key, c);
		sizedCount++;
		return c;
	}

	/* sizes snap to a few steps so a handful of sprites cover every orb, pulse and zoom level */
	function snap(d) {
		return d <= 24 ? d + (d & 1) : d <= 64 ? (d + 3) & ~3 : (d + 7) & ~7;
	}

	function orbSprite(ci, d) {
		d = snap(d);
		return sizedSprite('o' + ci + ':' + d, d, function (x, d) { x.drawImage(glow[ci], 0, 0, d, d); });
	}

	/* glossy body segment: gentle gradient ball with a highlight, sized in device pixels */
	function segSprite(col, d) {
		return sizedSprite('s' + col + d, d, function (x, d) {
			const h = d / 2, r = Math.max(1, h - 0.5);
			const g = x.createRadialGradient(h - r * 0.3, h - r * 0.35, r * 0.05, h, h, r);
			g.addColorStop(0, mix(col, 255, 0.55));
			g.addColorStop(0.5, col);
			g.addColorStop(1, mix(col, 0, 0.3));
			x.fillStyle = g;
			x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.fillStyle = 'rgba(255,255,255,0.35)';
			x.beginPath(); x.ellipse(h - r * 0.3, h - r * 0.42, r * 0.42, r * 0.24, -0.5, 0, Math.PI * 2); x.fill();
		});
	}

	/* power-up bubbles: glossy ball in the power's color with a white symbol */
	const powerSprites = {};
	function powerSprite(kind) {
		if (powerSprites[kind]) return powerSprites[kind];
		const c = document.createElement('canvas'), S = 96, h = S / 2, r = 34, col = POWER_COLORS[kind];
		c.width = c.height = S;
		const x = c.getContext('2d');
		let g = x.createRadialGradient(h, h, r * 0.8, h, h, h);
		g.addColorStop(0, col + '88');
		g.addColorStop(1, col + '00');
		x.fillStyle = g;
		x.fillRect(0, 0, S, S);
		g = x.createRadialGradient(h - r * 0.3, h - r * 0.35, r * 0.1, h, h, r);
		g.addColorStop(0, mix(col, 255, 0.6));
		g.addColorStop(0.6, col);
		g.addColorStop(1, mix(col, 0, 0.3));
		x.fillStyle = g;
		x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
		x.lineWidth = 3; x.strokeStyle = 'rgba(255,255,255,0.9)'; x.stroke();
		x.fillStyle = '#fff'; x.strokeStyle = '#fff'; x.lineJoin = 'round'; x.lineCap = 'round';
		x.shadowColor = 'rgba(0,0,0,0.25)'; x.shadowOffsetY = 2; x.shadowBlur = 2;
		x.save(); x.translate(h, h);
		if (kind === 'lsd') { // a blotter tab with a swirl
			for (let i = 0; i < 26; i++) { const a = i * 0.55, q = 2 + i * 0.72; x.fillStyle = COLORS[i % COLORS.length]; x.beginPath(); x.arc(Math.cos(a) * q, Math.sin(a) * q, 3.4, 0, Math.PI * 2); x.fill(); }
		} else if (kind === 'rush') {
			x.beginPath(); x.moveTo(-10, -14); x.lineTo(10, -14); x.lineTo(19, -3); x.lineTo(0, 19); x.lineTo(-19, -3); x.closePath(); x.fill();
		} else if (kind === 'magnet') {
			x.lineWidth = 9; x.beginPath(); x.arc(0, 1, 11, 0, Math.PI); x.moveTo(-11, 1); x.lineTo(-11, -13); x.moveTo(11, 1); x.lineTo(11, -13); x.stroke();
			x.shadowColor = 'transparent'; x.fillStyle = mix(col, 0, 0.35); x.fillRect(-15.5, -16, 9, 6); x.fillRect(6.5, -16, 9, 6);
		} else if (kind === 'repel') { // arrows pointing away from the middle
			x.beginPath(); x.arc(0, 0, 4.5, 0, Math.PI * 2); x.fill();
			for (let i = 0; i < 4; i++) { x.rotate(Math.PI / 2); x.beginPath(); x.moveTo(0, -23); x.lineTo(8, -12); x.lineTo(-8, -12); x.closePath(); x.fill(); x.fillRect(-2, -13, 4, 5); }
		} else if (kind === 'katana') {
			x.rotate(-Math.PI / 4);
			x.beginPath(); x.moveTo(-7, -3); x.quadraticCurveTo(10, -6, 25, -1); x.quadraticCurveTo(10, 1, -7, 3); x.closePath(); x.fill();
			x.fillStyle = '#ffd23f'; x.fillRect(-10, -8, 4, 16); x.fillStyle = '#e0201c'; x.fillRect(-24, -3, 14, 6);
		} else if (kind === 'drumstick') {
			x.rotate(-Math.PI / 4);
			x.fillRect(-22, -3, 20, 6); for (const m of [-4, 4]) { x.beginPath(); x.arc(-22, m, 4.5, 0, Math.PI * 2); x.fill(); }
			x.fillStyle = '#a8501a'; x.beginPath(); x.ellipse(8, 0, 15, 11, 0, 0, Math.PI * 2); x.fill();
			x.shadowColor = 'transparent'; x.fillStyle = '#e08a3a'; x.beginPath(); x.ellipse(9, -4, 8, 4, -0.2, 0, Math.PI * 2); x.fill();
		} else if (kind === 'speed') {
			x.beginPath(); x.moveTo(4, -20); x.lineTo(-11, 3); x.lineTo(-1, 3); x.lineTo(-5, 20); x.lineTo(11, -4); x.lineTo(1, -4); x.closePath(); x.fill();
		} else if (kind === 'ghost') {
			x.beginPath(); x.arc(0, -4, 14, Math.PI, 0); x.lineTo(14, 16);
			for (let i = 0; i < 4; i++) { x.lineTo(14 - 7 * i - 3.5, 11); x.lineTo(14 - 7 * (i + 1), 16); }
			x.closePath(); x.fill();
			x.shadowColor = 'transparent'; x.fillStyle = mix(col, 0, 0.6);
			x.beginPath(); x.arc(-5, -4, 3, 0, Math.PI * 2); x.arc(5, -4, 3, 0, Math.PI * 2); x.fill();
		} else if (kind === 'double') {
			x.font = '700 28px Fredoka, ui-rounded, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('x2', 0, 2);
		} else if (kind === 'shield') {
			x.beginPath(); x.moveTo(0, -19); x.lineTo(15, -12); x.quadraticCurveTo(15, 10, 0, 19); x.quadraticCurveTo(-15, 10, -15, -12); x.closePath(); x.fill();
			x.shadowColor = 'transparent'; x.fillStyle = col; x.beginPath(); x.moveTo(0, -12); x.lineTo(9, -8); x.quadraticCurveTo(9, 6, 0, 12); x.closePath(); x.fill();
		} else {
			x.beginPath();
			for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 8 : 19; x.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
			x.closePath(); x.fill();
		}
		x.restore();
		x.shadowColor = 'transparent';
		x.fillStyle = 'rgba(255,255,255,0.45)';
		x.beginPath(); x.ellipse(h - r * 0.35, h - r * 0.55, r * 0.35, r * 0.16, -0.5, 0, Math.PI * 2); x.fill();
		powerSprites[kind] = c;
		return c;
	}

	/* soft hexagon floor: one tile drawn at the current on-screen scale, filled as a 1:1 pattern */
	const HEX = 46, hexTile = document.createElement('canvas');
	let hexPat = null, hexZ = 0, floorPat = null;
	const floor = document.createElement('canvas');
	function hexPattern(zd) {
		if (hexPat && Math.abs(zd - hexZ) / hexZ < 0.015) return hexPat;
		hexZ = zd;
		const w = Math.max(6, Math.round(HEX * 3 * zd)), h = Math.max(4, Math.round(HEX * Math.sqrt(3) * zd));
		hexTile.width = w; hexTile.height = h;
		const x = hexTile.getContext('2d'), sx = w / (HEX * 3), sy = h / (HEX * Math.sqrt(3));
		x.fillStyle = '#0d1330';
		x.fillRect(0, 0, w, h);
		x.setTransform(sx, 0, 0, sy, 0, 0);
		x.fillStyle = '#121a3d';
		x.strokeStyle = 'rgba(120, 140, 255, 0.10)';
		x.lineWidth = 3;
		const tw = HEX * 3, th = HEX * Math.sqrt(3);
		for (const [cx, cy] of [[0, 0], [tw, 0], [0, th], [tw, th], [HEX * 1.5, th / 2]]) {
			x.beginPath();
			for (let i = 0; i < 6; i++) {
				const a = Math.PI / 3 * i;
				x.lineTo(cx + Math.cos(a) * (HEX - 2), cy + Math.sin(a) * (HEX - 2));
			}
			x.closePath();
			x.fill();
			x.stroke();
		}
		hexPat = ctx.createPattern(hexTile, 'repeat');
		return hexPat;
	}

	/* ---------- network ---------- */

	const DEC = new TextDecoder();

	/* make room for n body points, the ring stays a power of two long */
	function fit(s, n) {
		const had = s.px.length;
		if (n <= had) return;
		let size = had;
		while (size < n) size *= 2;
		for (const key of ['px', 'py', 'pk']) {
			const old = s[key], a = new old.constructor(size);
			for (let i = 0; i < s.pn; i++) a[i] = old[(s.ph + i) & s.mask];
			s[key] = a;
		}
		s.ph = 0; s.mask = size - 1;
	}

	let pongs = 0, opened = false;

	/* back after losing the connection: if the server came back as a newer version, load that */
	function checkVersion() {
		const src = document.querySelector('script[src*="game.js"]').getAttribute('src');
		fetch(location.pathname, { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : src; }).then(function (html) { if (!html.includes(src)) location.reload(); }).catch(function () { });
	}

	function connect() {
		$('net').hidden = !playing; // the menus don't need the connection, so nothing shows over them
		ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + location.pathname.replace(/[^/]*$/, '') + 'ws');
		ws.binaryType = 'arraybuffer';
		ws.onopen = function () {
			$('net').hidden = true;
			if (opened) checkVersion();
			opened = true;
			sendView();
			ping();
			if (playing) join(); else if (watching) sendWatch();
		};
		ws.onmessage = function (e) {
			if (typeof e.data !== 'string') {
				bytesIn += e.data.byteLength;
				frame(e.data);
				return;
			}
			bytesIn += e.data.length;
			const m = JSON.parse(e.data);
			if (m.t === 'pong') {
				const r = Math.min(1000, performance.now() - m.c);
				rtt = pongs++ ? rtt + (r - rtt) * 0.2 : r;
			} else if (m.t === 'dead') died(m);
			else if (m.t === 'full' || m.t === 'busy') { playing = false; showMenu(); $('login-err').textContent = m.t === 'full' ? 'the arena is full of players, try again in a moment' : m.msg; }
			else if (m.t === 'note') toast(m.msg);
		};
		ws.onclose = function () {
			$('playing-now').hidden = true;
			snakes.clear(); orbs.clear(); ouro = null; party = false; myId = null; tickOff = null; pred.ok = false;
			setTimeout(connect, 1500);
		};
	}

	function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
	function sendView() { send({ t: 'v', w: Math.round(innerWidth), h: Math.round(innerHeight) }); }
	function ping() { send({ t: 'ping', c: performance.now() }); }
	setInterval(ping, 2000);

	function join() {
		SFX.join();
		stopWatch();
		SFX.music(true);
		streak = 0; lastKills = 0; wasBoost = false; pred.ok = false;
		sentA = null; inputs.length = 0; // a new snake knows nothing of the last life's steering, see steer
		send({ t: 'join', name: $('name').value.trim(), c: color });
		playing = true;
		$('menu').hidden = true;
		$('dead').hidden = true;
		$('hud').hidden = $('sound').hidden = false;
		$('net').hidden = !!ws && ws.readyState === 1;
	}

	function newSnake(id, name, col, bot, look, arm) {
		const hist = [];
		for (let i = 0; i < HIST; i++) hist.push({ k: 0, t: 0, x: 0, y: 0, a: 0, score: 0, r: 8, boost: 0, eat: 0, n: 0, frac: 0, fx: 0 });
		return {
			id: id, name: name, color: col, bot: bot, look: Array.isArray(look) ? look : null, arm: arm, // arm: [0, octopus id, which arm], look: [skin, hat, trail, burst, item] indexes
			px: new Float32Array(RING), py: new Float32Array(RING), pk: new Int32Array(RING), mask: RING - 1, ph: 0, pn: 0, // body ring, newest at ph, see fit
			hist: hist, hs: 0, hn: 0, // server states, oldest at hs
			draw: { x: 0, y: 0, a: 0, r: 8, n: 0, frac: 0, score: 0, boost: 0, eat: 0, fx: 0, k: 0 }
		};
	}

	/* one binary frame, laid out as described at F_HEAD in game.py */
	function frame(buf) {
		const dv = new DataView(buf), now = performance.now();
		const k = dv.getUint32(1, true), flags = dv.getUint8(7);
		let o = 8;
		const target = k - now / TICK_MS;
		if (tickOff === null || Math.abs(target - tickOff) > 6) tickOff = target;
		else tickOff += (target - tickOff) * 0.06;
		lastK = k;
		zoomT = dv.getUint16(5, true) / 10000;
		let meId = null, meScore = 0, meKills = 0;
		if (flags & 1) { meId = dv.getUint32(o, true); meScore = dv.getUint32(o + 4, true); meKills = dv.getUint16(o + 8, true); o += 10; }
		else { camT[0] = dv.getInt16(o, true); camT[1] = dv.getInt16(o + 2, true); o += 4; }
		let ex = null;
		if (flags & 4) {
			const len = dv.getUint32(o, true);
			ex = JSON.parse(DEC.decode(new Uint8Array(buf, o + 4, len)));
			o += 4 + len;
		}
		if (ex && ex.m) for (const [id, name, col, bot, look] of ex.m) snakes.set(id, newSnake(id, name, col, bot, bot === KIND.tentacle ? null : look, bot === KIND.tentacle ? look : null));
		if (ex && ex.d) for (const d of ex.d) burst(d[0], d[1], COLORS[d[2] % COLORS.length], d[3], now);
		const me = meId !== null ? snakes.get(meId) : null, back = ouro && !(ex && ex.ou), shown = me && me.hn > 0; // back: the arena moves again
		if (shown) { predict(me, now); pred.offX += pred.x; pred.offY += pred.y; pred.offA += pred.a; } // where we showed it, to ease out the correction

		const ns = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < ns; i++) {
			const id = dv.getUint32(o, true), s = snakes.get(id);
			const mode = dv.getUint8(o + 20), cnt = dv.getUint16(o + 21, true);
			const n = dv.getUint16(o + 16, true);
			if (s) {
				let h;
				if (s.hn < HIST) h = s.hist[(s.hs + s.hn++) % HIST];
				else { h = s.hist[s.hs]; s.hs = (s.hs + 1) % HIST; }
				h.k = k; h.t = now;
				h.x = dv.getInt16(o + 4, true) / Q; h.y = dv.getInt16(o + 6, true) / Q;
				h.a = dv.getUint16(o + 8, true) / 65536 * Math.PI * 2;
				h.score = dv.getUint32(o + 10, true); h.r = s.bot === KIND.octopus ? OCTO_R : dv.getUint8(o + 14) / 4;
				const fl = dv.getUint8(o + 15);
				h.boost = fl & 1; h.eat = fl & 2; h.sling = fl & 4; h.n = n;
				h.frac = dv.getUint8(o + 18) / 255; h.fx = dv.getUint8(o + 19) | (fl & 24) << 5;
			}
			o += 23;
			if (s) fit(s, Math.max(n, s.pn) + cnt + 4);
			if (mode === 1) { // whole body: first point, then int8 steps
				let qx = dv.getInt16(o, true), qy = dv.getInt16(o + 2, true);
				o += 4;
				if (s) { s.ph = 0; s.pn = cnt; s.px[0] = qx / Q; s.py[0] = qy / Q; s.pk[0] = 0; }
				for (let j = 1; j < cnt; j++, o += 2) {
					qx += dv.getInt8(o); qy += dv.getInt8(o + 1);
					if (s) { s.px[j] = qx / Q; s.py[j] = qy / Q; s.pk[j] = 0; }
				}
			} else if (mode === 3) { // whole body, wide
				if (s) { s.ph = 0; s.pn = cnt; }
				for (let j = 0; j < cnt; j++, o += 4) if (s) { s.px[j] = dv.getInt16(o, true) / Q; s.py[j] = dv.getInt16(o + 2, true) / Q; s.pk[j] = 0; }
			} else if (mode === 2) { // new points, oldest first, as steps from our newest
				let qx = s ? Math.round(s.px[s.ph] * Q) : 0, qy = s ? Math.round(s.py[s.ph] * Q) : 0;
				for (let j = 0; j < cnt; j++, o += 2) {
					qx += dv.getInt8(o); qy += dv.getInt8(o + 1);
					if (s) { s.ph = (s.ph - 1) & s.mask; s.px[s.ph] = qx / Q; s.py[s.ph] = qy / Q; s.pk[s.ph] = k; s.pn++; }
				}
			}
			if (s && s.pn > n + 3) s.pn = n + 3;
		}
		if (me && me.hn && !shown) pred.offX = pred.offY = pred.offA = 0; // just spawned, nothing to ease from
		else if (me && me.hn) { predict(me, now); pred.offX -= pred.x; pred.offY -= pred.y; pred.offA -= pred.a; pred.offA = wrap(pred.offA); if (pred.offX * pred.offX + pred.offY * pred.offY > 300 * 300) pred.offX = pred.offY = 0; if (back) pred.offX = pred.offY = pred.offA = 0; } // a wormhole jump snaps, it doesn't slide
		if (ex && ex.sk) for (const id of ex.sk) sink(snakes.get(id), now);
		const ng = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < ng; i++, o += 4) snakes.delete(dv.getUint32(o, true));
		const na = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < na; i++, o += 11) {
			const v = dv.getUint16(o + 8, true) / 100;
			orbs.set(dv.getUint32(o, true), { x: dv.getInt16(o + 4, true), y: dv.getInt16(o + 6, true), v: v, c: dv.getUint8(o + 10), br: (4 + Math.sqrt(v) * 2.6) * 3, ph: Math.random() * 6.28, born: now });
		}
		const nr = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < nr; i++, o += 4) orbs.delete(dv.getUint32(o, true));
		const ne = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < ne; i++, o += 8) {
			const oid = dv.getUint32(o, true), sid = dv.getUint32(o + 4, true), ob = orbs.get(oid);
			if (ob) { ob.eat = sid; ob.t0 = now; eating.push(ob); orbs.delete(oid); }
			if (sid === meId && playing) {
				streak = now - lastEat < 450 ? streak + 1 : 0;
				lastEat = now;
				SFX.eat(streak);
			}
		}
		const nm = dv.getUint16(o, true);
		o += 2;
		for (let i = 0; i < nm; i++, o += 8) { const ob = orbs.get(dv.getUint32(o, true)); if (ob) { ob.tx = dv.getInt16(o + 4, true); ob.ty = dv.getInt16(o + 6, true); } }
		if (back) ouro = null;
		if (ex && ex.ou) { ouro = { id: ex.ou[0], t0: now - ex.ou[1], k: k, gems: ex.ou[2], n: 0, tick: 0 }; $('banner').className = ''; SFX.boom(); SFX.crown(false); }
		if (ex && ex.p) powers = ex.p;
		if (ex && ex.bh) pit = ex.bh;
		if (ex && ex.z) zones = ex.z;
		if (ex && ex.wh) holes = ex.wh;
		if (ex && ex.mn) mines = ex.mn;
		if (ex && ex.mk) { [nemesis, stars] = ex.mk; $('wanted').textContent = stars ? 'WANTED ' + '★'.repeat(stars) + '☆'.repeat(5 - stars) : ''; }
		if (ex && ex.cr) { crown = ex.cr; renderCrown(); }
		if (ex && ex.bm) for (const b of ex.bm) { burst(b[0], b[1], '#ff9b3d', 3, now); burst(b[0], b[1], '#ffe14d', 2, now); SFX.boom(); }
		if (meId !== null) {
			myId = meId;
			if (ex && ex.fx) {
				const fx = ex.fx, had = myFx.map(function (f) { return f[0]; }), has = fx.map(function (f) { return f[0]; });
				for (const f of fx) { f.at = now; if (!had.includes(f[0])) { SFX.power(f[0]); if (f[0] === 'repel') toast('repel! the orbs run away from you', true); else if (f[0] === 'katana') toast('katana! 5 seconds, run into the side of a snake', true); else if (f[0] === 'drumstick') toast('you got the drumstick! faster for an hour, or until you die', true); } }
				for (const kk of had) if (!has.includes(kk) && kk !== 'frenzy') SFX.expire(kk);
				myFx = fx;
			}
			if (ex && ex.ow) for (const w of ex.ow) {
				if (w === 'hole') SFX.warp();
				else if (w === 'sling') { SFX.power('speed'); toast('slingshot!', true); }
				else if (w === 'spat') { SFX.boom(); toast('your shield got you back out of the black hole', true); }
				else if (w === 'void') { SFX.crown(false); announce('🌌 ENTER THE VOID 🌌 you found your own tail'); }
				else if (w === 'ouro') { SFX.crown(false); toast('ouroboros! you circled the whole map', true); }
				else if (w.startsWith('slice:')) { SFX.slice(); toast('you sliced ' + w.slice(6) + ' in half!', true); }
				else if (w.startsWith('sliced:')) { SFX.slice(); toast(w.slice(7) + ' sliced your tail off with a katana', true); }
				else if (w === 'mine') toast('BOOM! a land mine blew off most of you', true);
				else if (w.startsWith('trap:')) { SFX.kill(); toast('you trapped ' + w.slice(5) + '!', true); }
				else if (w.startsWith('multi:')) { SFX.crown(false); toast(w.slice(6) + ' snakes trapped at once!', true); }
				else if (w.startsWith('trapped:')) toast(w.slice(8) + ' has you surrounded!', true);
				else if (w === 'demon') { SFX.crown(false); toast('you burned the demon in a ring of fire!', true); }
				else if (w.startsWith('wanted:')) { SFX.siren(); toast(w === 'wanted:5' ? 'five stars! every cop on the board wants you' : 'wanted level ' + w.slice(7), true); }
				else if (w.startsWith('revenge:')) { SFX.crown(false); toast('revenge! you got ' + w.slice(8) + ' back', true); }
				else if (w === 'octopus') { SFX.crown(false); toast('you took down the octopus snake!', true); }
				else if (w === 'crown') { SFX.crown(false); toast('you have the crown! it rides on your tail and slows you down', true); }
				else if (w === 'stolen') { SFX.crown(true); toast('someone grabbed the crown off your tail', true); }
			}
			if (meScore !== shownLen) { $('s-len').textContent = meScore; shownLen = meScore; }
			if (meKills !== shownKills) { $('s-kills').textContent = meKills; shownKills = meKills; }
			if (meKills > lastKills) SFX.kill();
			lastKills = meKills;
		}
		if (ex && ex.wt && watching) { watchId = ex.wt[0]; $('w-name').textContent = ex.wt[1]; renderTop(); }
		if (ex && ex.an) announce(ex.an);
		if (ex && ex.rd) { renderRaids(ex.rd); party = ex.rd.includes('party'); }
		if (ex && ex.top) {
			topList = ex.top; miniList = ex.mm; online = ex.n;
			renderTop();
		}
	}

	function died(m) {
		SFX.death();
		if (m.by === 'the black hole') SFX.warp();
		myFx = [];
		playing = false;
		$('banner').className = '';
		myId = null;
		pred.ok = false;
		shownLen = shownKills = -1;
		$('hud').hidden = $('sound').hidden = true;
		$('d-len').textContent = m.score;
		$('d-kills').textContent = m.kills;
		const s = m.life;
		$('d-life').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
		$('dead-by').textContent = m.by ? (m.by === 'the black hole' ? 'ripped apart by ' : 'eaten by ') + m.by : 'you hit the edge of the arena';
		$('d-saved').textContent = m.saved ? 'saved to your stats' : 'playing as a guest, sign in to save your stats';
		$('again-hint').textContent = document.body.classList.contains('touch') ? 'tap to play again' : 'space / enter to play again';
		setTimeout(function () { if (!playing) { $('dead').hidden = false; deadShown = performance.now(); } }, m.by === 'the black hole' ? SINK - 300 : 900); // time to watch yourself go down
	}

	/* ---------- interpolation and prediction ---------- */

	function wrap(a) {
		while (a > Math.PI) a -= Math.PI * 2;
		while (a < -Math.PI) a += Math.PI * 2;
		return a;
	}

	function setDraw(d, h) {
		d.x = h.x; d.y = h.y; d.a = h.a; d.r = h.r; d.n = h.n; d.frac = h.frac; d.score = h.score; d.boost = h.boost; d.sling = h.sling; d.eat = h.eat; d.fx = h.fx;
	}

	/* someone else's snake at render tick T, interpolated between server states (no allocations: it fills s.draw) */
	function stateAt(s, T) {
		const n = s.hn, d = s.draw;
		if (!n) return null;
		const first = s.hist[s.hs];
		if (T <= first.k) { setDraw(d, first); d.k = T; return d; }
		for (let i = n - 1; i >= 0; i--) {
			const a = s.hist[(s.hs + i) % HIST];
			if (a.k > T) continue;
			setDraw(d, a);
			d.k = T;
			if (i === n - 1) { // past the newest state: run on for a little so a late frame doesn't freeze the snake
				const sp = (s.bot === KIND.octopus ? 0 : s.bot === KIND.chicken ? CHICKEN_SPEED : a.boost ? BOOST_SPEED : SPEED) * TICK_MS / 1000 * Math.min(T - a.k, 2);
				d.x += Math.cos(a.a) * sp; d.y += Math.sin(a.a) * sp;
				d.frac = Math.min(0.999, a.frac + sp / SEG);
				return d;
			}
			const b = s.hist[(s.hs + i + 1) % HIST], t = (T - a.k) / (b.k - a.k);
			if ((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y) > (s.bot === KIND.twoface ? 40 * 40 : 300 * 300)) { setDraw(d, b); d.k = T; return d; } // went through the wormhole
			d.x += (b.x - a.x) * t; d.y += (b.y - a.y) * t;
			d.a += wrap(b.a - a.a) * t;
			d.r += (b.r - a.r) * t;
			let bf = b.frac;
			if (bf < a.frac) bf += 1;
			d.frac = Math.min(0.999, a.frac + (bf - a.frac) * t);
			d.eat = a.eat || b.eat; d.fx = b.fx;
			return d;
		}
		return null;
	}

	/* true while part of a snake's body is still on the far side of the wormhole */
	function inTransit(s) {
		for (let i = 0; i < s.pn - 1; i++) { const p = (s.ph + i) & s.mask, q = (s.ph + i + 1) & s.mask; if ((s.px[p] - s.px[q]) ** 2 + (s.py[p] - s.py[q]) ** 2 > SEG * SEG * 16) return true; }
		const L = s.hist[(s.hs + s.hn - 1) % HIST];
		return s.pn > 0 && (s.px[s.ph] - L.x) ** 2 + (s.py[s.ph] - L.y) ** 2 > SEG * SEG * 16;
	}

	/* your own head, predicted: start from the newest server state and replay your inputs the way the server will apply them
	   (each one about half a round trip after it was sent), up to half a round trip from now. Turns show up on the next frame. */
	function predict(s, now) {
		const L = s.hist[(s.hs + s.hn - 1) % HIST], owd = rtt / 2;
		const rate = 5.2 / (1 + (L.r - 8) / 12), canBoost = L.score >= MIN_BOOST || (L.fx & (FX.speed | FX.rush));
		let tau = L.t - owd, x = L.x, y = L.y, a = L.a, steps = 0, ii = inputs.length - 1;
		const end = now + owd;
		pred.bn = 0;
		let went = holes.length !== 2 || inTransit(s);
		while (tau < end && steps < 60) {
			const dt = Math.min(TICK_MS, end - tau) / 1000;
			let want = a, bst = L.boost;
			for (let i = ii; i >= 0; i--) if (inputs[i][0] <= tau - owd) { want = inputs[i][1]; bst = inputs[i][2] && canBoost; break; }
			if (L.sling) bst = 1;
			const turn = rate * dt, d = wrap(want - a);
			a += d > turn ? turn : d < -turn ? -turn : d;
			const sp = (bst ? BOOST_SPEED : SPEED) * dt * (ZONE_SPEED[zoneAt(x, y)] || 1) * (crown && crown[0] === s.id ? CROWN_SLOW : 1) * (L.sling ? SLING : L.fx & FX.rush ? RUSH : 1) * (L.fx & FX.drumstick ? DRUMSTICK[bst ? 1 : 0] : 1);
			x += Math.cos(a) * sp; y += Math.sin(a) * sp;
			const pd = Math.hypot(x, y);
			if (pd > 1 && pd < pit[1]) { // the black hole's pull, the same as drag() in game.py
				const p = pit[2] * Math.pow(Math.min(1, (pit[1] - pd) / (pit[1] - pit[0])), 3) * dt, ux = x / pd, uy = y / pd, side = ux * Math.sin(a) - uy * Math.cos(a);
				x -= ux * p + uy * p * side; y -= uy * p - ux * p * side;
			}
			if (!went) for (let i = 0; i < 2; i++) { // through a doorway, the same check as wormhole() in game.py
				const dx = x - holes[i][0], dy = y - holes[i][1], f = dx * Math.cos(a) + dy * Math.sin(a);
				if (f >= 0 && f < 45 && Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) <= 70) { x = holes[1 - i][0] + dx; y = holes[1 - i][1] + dy; went = true; break; }
			}
			if (pred.bn < 64) { pred.bx[pred.bn] = x; pred.by[pred.bn] = y; pred.bn++; }
			tau += TICK_MS; steps++;
		}
		pred.x = x; pred.y = y; pred.a = a; pred.ok = true;
	}

	/* ---------- drawing ---------- */

	function resize() {
		DPR = Math.min(2, window.devicePixelRatio || 1);
		W = innerWidth; H = innerHeight;
		cv.width = Math.max(1, Math.round(W * DPR * RS)); cv.height = Math.max(1, Math.round(H * DPR * RS));
		hexPat = null;
		sendView();
	}

	/* dynamic resolution: render fewer pixels while frames run long, more again once there's headroom */
	/* a phone capped at 30fps (low power mode) has long frames but little work in them, so only drop when the drawing is slow too */
	let frameAvg = 16, jsAvg = 2, adaptAt = 0;
	function adapt(fdt, now) {
		frameAvg += (fdt - frameAvg) * 0.05;
		if (now - adaptAt < 2000) return;
		adaptAt = now;
		if (frameAvg > 22 && (jsAvg > 6 || frameAvg > 40) && RS > 0.6) { RS = Math.max(0.6, RS - 0.1); resize(); }
		else if (frameAvg < 13 && RS < 1) { RS = Math.min(1, RS + 0.1); resize(); }
	}

	function drawBackground(zd, cw, ch) {
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		// the floor is pre-tiled into one canvas a tile bigger than the screen, so each frame is a single whole-pixel blit
		const pat = hexPattern(zd), tw = hexTile.width, th = hexTile.height;
		if (floorPat !== pat || floor.width !== cw + tw || floor.height !== ch + th) {
			floorPat = pat;
			floor.width = cw + tw; floor.height = ch + th;
			const f = floor.getContext('2d', { alpha: false });
			f.fillStyle = pat;
			f.fillRect(0, 0, floor.width, floor.height);
		}
		let ox = Math.round(cw / 2 - camX * zd) % tw, oy = Math.round(ch / 2 - camY * zd) % th;
		if (ox > 0) ox -= tw;
		if (oy > 0) oy -= th;
		ctx.drawImage(floor, ox, oy);
		// the edge only when it's on screen: dark outside, a soft red danger band
		const half = Math.hypot(cw, ch) / 2 / zd;
		if (Math.hypot(camX, camY) + half > ARENA_R - 100) {
			ctx.setTransform(zd, 0, 0, zd, cw / 2 - camX * zd, ch / 2 - camY * zd);
			const x0 = camX - half, y0 = camY - half;
			ctx.fillStyle = '#070b1c';
			ctx.beginPath(); ctx.rect(x0, y0, half * 2, half * 2); ctx.arc(0, 0, ARENA_R, 0, Math.PI * 2, true); ctx.fill();
			ctx.strokeStyle = 'rgba(255, 92, 138, 0.12)';
			ctx.lineWidth = 90;
			ctx.beginPath(); ctx.arc(0, 0, ARENA_R - 45, 0, Math.PI * 2); ctx.stroke();
			ctx.strokeStyle = 'rgba(255, 92, 138, 0.25)';
			ctx.lineWidth = 30;
			ctx.beginPath(); ctx.arc(0, 0, ARENA_R - 15, 0, Math.PI * 2); ctx.stroke();
			ctx.strokeStyle = '#ff5c8a';
			ctx.lineWidth = 8;
			ctx.beginPath(); ctx.arc(0, 0, ARENA_R, 0, Math.PI * 2); ctx.stroke();
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
	}

	function drawOrbs(now, fdt, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd, t = now / 300, go = 1 - Math.exp(-fdt / 110), swell = 1 + partyAmt * beat(now) * 0.4;
		for (const o of orbs.values()) {
			if (o.tx !== undefined) { o.x += (o.tx - o.x) * go; o.y += (o.ty - o.y) * go; } // pushed or pulled along, the server sends a few steps a second
			const sx = o.x * zd + hx, sy = o.y * zd + hy;
			if (sx < -60 || sy < -60 || sx > cw + 60 || sy > ch + 60) continue;
			const d = 2 * Math.max(1, Math.round(o.br * swell * (1 + Math.sin(t + o.ph) * 0.15) * zd));
			const age = now - o.born;
			if (age < 300) ctx.globalAlpha = age / 300;
			const spr = orbSprite(o.c, d);
			ctx.drawImage(spr, Math.round(sx - spr.width / 2), Math.round(sy - spr.width / 2));
			if (age < 300) ctx.globalAlpha = 1;
		}
		// orbs being sucked into a mouth
		for (let i = eating.length - 1; i >= 0; i--) {
			const o = eating[i];
			if (!o.eat) { // into the black hole, winding inward
				const f = (now - o.t0) / 900, w = Math.atan2(o.y, o.x) + 2.5 * f * f, l = Math.hypot(o.x, o.y) * (1 - f * f);
				if (f >= 1) { eating.splice(i, 1); continue; }
				const spr = orbSprite(o.c, 2 * Math.max(1, Math.round(o.br * (1 - f * 0.6) * zd)));
				ctx.globalAlpha = 1;
				ctx.drawImage(spr, Math.round(Math.cos(w) * l * zd + hx - spr.width / 2), Math.round(Math.sin(w) * l * zd + hy - spr.width / 2));
				continue;
			}
			const t2 = (now - o.t0) / 180;
			const s = snakes.get(o.eat), st = s && s.draw;
			if (t2 >= 1 || !st) { eating.splice(i, 1); continue; }
			const x = (o.x + (st.x - o.x) * t2) * zd + hx, y = (o.y + (st.y - o.y) * t2) * zd + hy;
			const d = 2 * Math.max(1, Math.round(o.br * (1 - t2 * 0.7) * zd));
			ctx.globalAlpha = 1 - t2 * 0.5;
			const spr = orbSprite(o.c, d);
			ctx.drawImage(spr, Math.round(x - spr.width / 2), Math.round(y - spr.width / 2));
		}
		ctx.globalAlpha = 1;
	}

	let SX = new Float32Array(RING + 80), SY = new Float32Array(RING + 80); // a snake's path on screen, head first

	/* the body as one path, tail to head, lifting the pen over a wormhole gap (a step much longer than a body segment) */
	function bodyPath(pn, step, ox, oy, gap) {
		ctx.beginPath();
		ctx.moveTo(SX[pn - 1] + ox, SY[pn - 1] + oy);
		let px = SX[pn - 1], py = SY[pn - 1];
		for (let i = pn - 2; ; i -= step) {
			if (i < 0) i = 0; // always end on the head
			const x = SX[i], y = SY[i];
			if ((x - px) * (x - px) + (y - py) * (y - py) > gap * step * step) ctx.moveTo(x + ox, y + oy); else ctx.lineTo(x + ox, y + oy);
			px = x; py = y;
			if (i === 0) break;
		}
	}

	function drawSnake(s, st, now, own, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd;
		let pn = 0;
		if (s.pn + 80 > SX.length) { SX = new Float32Array(s.pn * 2 + 80); SY = new Float32Array(s.pn * 2 + 80); }
		SX[pn] = st.x * zd + hx; SY[pn] = st.y * zd + hy; pn++;
		let j = 0, off = 0;
		if (own) { // bridge from the predicted head back to the newest server head
			for (let i = pred.bn - 2; i >= 0; i--) { SX[pn] = pred.bx[i] * zd + hx; SY[pn] = pred.by[i] * zd + hy; pn++; }
			const L = s.hist[(s.hs + s.hn - 1) % HIST];
			SX[pn] = L.x * zd + hx; SY[pn] = L.y * zd + hy; pn++;
			off = pn - 1; // skins count body points from the server head, so the prediction doesn't make them shimmer
		} else { // points that exist at render time
			while (j < s.pn && s.pk[(s.ph + j) & s.mask] > st.k) j++;
		}
		const count = Math.min(s.pn - j, st.n);
		if (count < 2) return;
		for (let i = 0; i < count - 1; i++) { const idx = (s.ph + j + i) & s.mask; SX[pn] = s.px[idx] * zd + hx; SY[pn] = s.py[idx] * zd + hy; pn++; }
		const ia = (s.ph + j + count - 1) & s.mask, ib = (s.ph + j + count - 2) & s.mask;
		const tf = (s.px[ib] - s.px[ia]) ** 2 + (s.py[ib] - s.py[ia]) ** 2 > SEG * SEG * 16 ? 0 : st.frac; // the last bit of a body still on the far side of a wormhole stays put
		SX[pn] = (s.px[ia] + (s.px[ib] - s.px[ia]) * tf) * zd + hx; SY[pn] = (s.py[ia] + (s.py[ib] - s.py[ia]) * tf) * zd + hy; pn++;

		const r = st.r * zd, fx = st.fx || 0, m = r * 3 + 40;
		// skip snakes that are entirely off screen (check every 8th point, plus the tail)
		let vis = false;
		for (let i = 0; i < pn && !vis; i += 8) vis = SX[i] > -m && SX[i] < cw + m && SY[i] > -m && SY[i] < ch + m;
		if (!vis && !(SX[pn - 1] > -m && SX[pn - 1] < cw + m && SY[pn - 1] > -m && SY[pn - 1] < ch + m)) return;
		if (fx & FX.lsd) for (let i = 2; i < pn; i++) { const q = Math.sin(i * 0.45 - now / 110) * r * 0.3 * Math.min(1, i / 8); SX[i] += q; SY[i] += Math.cos(i * 0.38 - now / 130) * r * 0.3 * Math.min(1, i / 8); }
		const cook = zoneAt(st.x, st.y) === 'microwave', jolt = Math.floor(now / (calm.matches ? 900 : 110));
		if (cook) for (let i = 1; i < pn; i++) { const q = noise(i / 5 | 0, jolt); if (q < 0.35) SX[i] += (q / 0.35 - 0.5) * r * 1.2; } // chunks of it out of line
		const P = doorway(s, st, pn, zd, hx, hy);
		const step = pn > 24 ? 2 : 1; // fewer path points for the shadow and halo strokes
		const gap = (SEG * 4 * zd) * (SEG * 4 * zd); // squared screen distance that counts as a wormhole gap

		if (fx & FX.ghost) ctx.globalAlpha = 0.42 + Math.sin(now / 150) * 0.08;
		if (fx & FX.magnet) { // slow spinning dashed ring showing the pull radius
			ctx.setLineDash([10 * zd, 14 * zd]);
			ctx.lineDashOffset = -now / 30 * zd;
			ctx.strokeStyle = 'rgba(255, 92, 138, 0.45)';
			ctx.lineWidth = 3 * zd;
			ctx.beginPath(); ctx.arc(SX[0], SY[0], r + 150 * zd, 0, Math.PI * 2); ctx.stroke();
			ctx.setLineDash(EMPTY);
		}
		if (fx & FX.repel) for (let i = 0; i < 3; i++) { // rings running outward, the orbs go with them
			const f = (now / 900 + i / 3) % 1;
			ctx.strokeStyle = 'rgba(224, 54, 44, ' + ((1 - f) * 0.55).toFixed(2) + ')';
			ctx.lineWidth = 4 * zd;
			ctx.beginPath(); ctx.arc(SX[0], SY[0], r + 260 * f * zd, 0, Math.PI * 2); ctx.stroke();
		}
		// soft drop shadow under the whole body
		const ox = 3 * zd, oy = 6 * zd;
		if (!OFF.has('shadow')) {
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		bodyPath(pn, step, ox, oy, gap);
		ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
		ctx.lineWidth = r * 2;
		ctx.stroke();
		}
		if (s.bot === KIND.cop) { // red and blue glow, swapping like a light bar
			bodyPath(pn, step, 0, 0, gap);
			ctx.strokeStyle = Math.floor(now / 250) % 2 ? 'rgba(255, 51, 68, 0.4)' : 'rgba(51, 119, 255, 0.45)';
			ctx.lineWidth = r * 2 + 16 * zd;
			ctx.stroke();
		}
		if (s.bot === KIND.demon) { // hellfire around the demon
			bodyPath(pn, step, 0, 0, gap);
			ctx.strokeStyle = 'rgba(255, 40, 20, ' + (0.3 + Math.sin(now / 90) * 0.12).toFixed(2) + ')';
			ctx.lineWidth = r * 2 + 18 * zd;
			ctx.stroke();
		}
		if (fx & FX.double) { // golden halo
			bodyPath(pn, step, 0, 0, gap);
			ctx.strokeStyle = 'rgba(255, 210, 63, ' + (0.45 + Math.sin(now / 120) * 0.15).toFixed(2) + ')';
			ctx.lineWidth = r * 2 + 12 * zd;
			ctx.stroke();
		}
		if (st.boost || (fx & (FX.speed | FX.rush))) {
			const gd = 2 * Math.max(1, Math.round(r * 3 * (1 + Math.sin(now / 70) * 0.1)));
			const gl = (st.sling || fx & (FX.speed | FX.rush)) ? speedSprite(snap(gd)) : orbSprite(Math.max(0, COLORS.indexOf(s.color)), gd), gh = gl.width / 2;
			ctx.globalAlpha = 0.5;
			for (let i = pn - 1; i >= 0; i -= 4) ctx.drawImage(gl, Math.round(SX[i] - gh), Math.round(SY[i] - gh));
			ctx.globalAlpha = (fx & FX.ghost) ? 0.42 : 1;
		}
		const look = s.look, skin = look ? look[0] : 0, trail = look ? look[2] : 0, paint = look && look[5] || 0, tint = paint ? paintAt(paint, now, 0, 2) : s.color;
		if (trail === 2) { // glow trail: a soft wide stroke in the snake's color
			ctx.lineCap = 'round'; ctx.lineJoin = 'round';
			bodyPath(pn, step, 0, 0, gap);
			ctx.strokeStyle = tint + '40';
			ctx.lineWidth = r * 2 + 22 * zd;
			ctx.stroke();
		}
		if (TRAILS[trail]) drawTrail(trail, pn, r, now, zd, gap, true);
		// glossy round segments, tail first so the neck sits on top; big snakes overlap a lot, so every other point is plenty
		const d = Math.max(2, Math.round(r * 2)), seg = segSprite(s.bot === KIND.demon ? '#c4161c' : s.color, d), half = d / 2, skip = st.r >= 20 ? 2 : 1, flash = Math.floor(now / 250);
		const half2 = (pn - 1 + off) / 2;
		const plain = fx & FX.lsd ? function (k) { return segSprite(hue((k - off) * 14 - now / 4), d); } // tripping
			: s.bot === KIND.twoface ? function (k) { return segSprite(k < half2 ? '#f2efe6' : '#4a2b3a', d); } // one side of it each
			: s.bot === KIND.cop ? function (k) { return segSprite(((k >> 1) + flash) & 1 ? '#ff3344' : '#3377ff', d); } // red and blue lights down the body
			: s.bot === KIND.huntworm ? function (k) { return segSprite(md(k - off, 4) < 2 ? '#ffb020' : '#1c1c1c', d); } // hazard stripes
			: s.bot === KIND.bullworm ? function (k) { const q = md(k - off, 6); return segSprite(q === 0 ? '#c25b78' : q === 3 ? '#ffb3c8' : '#ff9ecf', d); } // earthworm rings
			: skin ? function (k) { return skinSprite(skin, paint ? paintAt(paint, now, k - off) : s.color, d, k - off + (ANIM_SKIN[skin] ? Math.floor(now / ANIM_SKIN[skin]) : 0)); }
			: paint ? function (k) { return segSprite(paintAt(paint, now, k - off), d); } : null;
		const segAt = !cook ? plain : function (k) { const q = noise(k >> 1, jolt); return q < 0.3 ? segSprite(GLITCH[q / 0.06 | 0], d) : plain ? plain(k) : seg; };
		let i = pn - 1;
		for (; i >= 1; i -= skip) {
			const x = SX[i], y = SY[i];
			if (x < -d || y < -d || x > cw + d || y > ch + d) continue;
			const spr = segAt ? segAt(i) : seg;
			if (P) cut(P, i, x, y, half, function (x, y) { ctx.drawImage(spr, Math.round(x - half), Math.round(y - half)); });
			else ctx.drawImage(spr, Math.round(x - half), Math.round(y - half));
		}
		if (i !== 1 - skip && skip > 1) cut(P, 1, SX[1], SY[1], half, function (x, y) { ctx.drawImage(segAt ? segAt(1) : seg, Math.round(x - half), Math.round(y - half)); }); // always the neck
		if (beads(skin) && !s.bot && !(fx & FX.lsd)) drawBeads(P, skin, pn, off, d, SEG * zd, now, cw, ch);
		if (s.bot === KIND.constrictor && !(fx & FX.lsd)) drawPrint(P, pn, off, r, st.r, d, cw, ch);
		if (crown && crown[0] === s.id) { // the crown rides on the tail
			const cd = snap(2 * Math.max(8, Math.round(r * 1.6))), bob = Math.sin(now / 200) * 3 * zd;
			ctx.drawImage(crownSprite(cd), Math.round(SX[pn - 1] - cd / 2), Math.round(SY[pn - 1] - cd / 2 + bob));
		}
		if (trail) drawOldTrail(trail, pn, r, now, zd);
		if (TRAILS[trail]) drawTrail(trail, pn, r, now, zd, gap, false);
		if (s.bot === KIND.twoface) { // the other face
			const tail = headSprite('#ff6b4a', 1), a = Math.atan2(SY[pn - 1] - SY[pn - 3], SX[pn - 1] - SX[pn - 3]), z = r * 3.4;
			if (tail) {
				ctx.setTransform(1, 0, 0, 1, SX[pn - 1], SY[pn - 1]);
				ctx.rotate(a);
				if (Math.cos(a) < 0) ctx.scale(1, -1);
				ctx.drawImage(tail, -z / 2, -z / 2, z, z);
				ctx.setTransform(1, 0, 0, 1, 0, 0);
			}
		}
		// BYTE
		const img = headSprite(s.bot === KIND.huntworm ? '#ffb020' : s.bot === KIND.bullworm ? '#ff8fb8' : s.bot === KIND.cop ? '#ffe14d' : s.bot === KIND.demon ? '#e0201c' : s.bot === KIND.ninja ? '#4a4a66' : fx & FX.lsd ? hue(now / 6) : tint, st.eat ? Math.floor(now / 70) % 4 : 1) || s.face;
		s.face = img; // a color still waiting for its tint keeps the last one
		if (img) {
			const size = r * 3.4;
			cut(P, 0, SX[0], SY[0], size * 0.55, function (x, y) {
			ctx.setTransform(1, 0, 0, 1, x, y);
			ctx.rotate(st.a);
			if (Math.cos(st.a) < 0) ctx.scale(1, -1); // never upside down
			if (cook) for (const m of [-1, 1]) { ctx.globalAlpha = 0.5; ctx.drawImage(headSprite(m < 0 ? GLITCH[0] : GLITCH[1], 1) || img, -size / 2 + m * size * (0.06 + 0.1 * noise(m, jolt)), -size / 2, size, size); ctx.globalAlpha = 1; }
			ctx.drawImage(img, -size / 2, -size / 2, size, size);
			if (look && look[1]) drawHat(look[1], size, now);
			if (look && look[4]) drawItem(look[4], size, now);
			if (fx & FX.katana) drawKatana(size, now);
			if (s.bot === KIND.cop) drawSiren(size, now);
			else if (s.bot === KIND.demon) drawHorns(size);
			else if (s.bot === KIND.ninja) drawHeadband(size, now);
			else if (s.bot === KIND.train) drawConductor(size);
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			});
		}
		if (fx & FX.shield) { // bubble around the head
			const br = r * 2.3 + Math.sin(now / 200) * 2 * zd, bd = snap(2 * Math.round(br));
			ctx.drawImage(shieldSprite(bd), Math.round(SX[0] - bd / 2), Math.round(SY[0] - bd / 2));
		}
		ctx.globalAlpha = 1;
	}
	const EMPTY = [];
	const GLITCH = ['#00f0ff', '#ff2bd6', '#ffffff', '#101018', '#39ff14'];
	function noise(a, b) { return Math.abs(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1; } // the same for the same two numbers

	/* you are in the microwave: strips of the screen slip sideways under a warm haze */
	let cooking = 0;
	function drawGlitch(on, now, fdt, cw, ch) {
		cooking += ((on ? 1 : 0) - cooking) * (1 - Math.exp(-fdt / 250));
		if (cooking < 0.02) { cooking = 0; return; }
		if (!calm.matches) for (let i = 0, t = Math.floor(now / 130); i < 7; i++) {
			const y = Math.floor(noise(i, t) * ch), h = Math.ceil((0.01 + noise(i + 9, t) * 0.05) * ch), x = Math.round((noise(i + 17, t) - 0.5) * cw * 0.07 * cooking);
			ctx.drawImage(cv, 0, y, cw, Math.min(h, ch - y), x, y, cw, Math.min(h, ch - y));
			if (i < 3) { ctx.globalAlpha = 0.14 * cooking; ctx.fillStyle = GLITCH[i % 2]; ctx.fillRect(0, y, cw, h); ctx.globalAlpha = 1; }
		}
		ctx.globalAlpha = 0.1 * cooking; ctx.fillStyle = '#ff6a2a'; ctx.fillRect(0, 0, cw, ch);
		ctx.globalAlpha = 0.16 * cooking; ctx.fillStyle = '#000000';
		for (let y = 0, k = Math.max(3, Math.round(4 * DPR * RS)); y < ch; y += k) ctx.fillRect(0, y, cw, k >> 1); // scan lines
		ctx.globalAlpha = 1;
	}

	/* the katana power-up: an arm out of the head and a long blade in its fist */
	function drawKatana(size, now) {
		const u = size / 100, w = 3 * u;
		ctx.save(); ctx.lineJoin = ctx.lineCap = 'round';
		line(u, HL, 15, [16, 32, 34, 52, 54, 48]); line(u, '#ffcf33', 9, [16, 32, 34, 52, 54, 48]);
		ctx.translate(56 * u, 46 * u); ctx.rotate(-0.45 + Math.sin(now / 130) * 0.18);
		curve(u, [12, -6, 80, -14, 150, -22, 165, -20, 140, -5, 80, 3, 12, 5]); ink('#eef3fb', HL, w); line(u, '#9fb0d0', 2.5, [18, 1, 80, -3, 140, -12]);
		bar(u, -30, -5, 38, 10); ink('#c4161c', HL, w); for (const x of [-24, -16]) line(u, HL, 2, [x, -4, x + 5, 4]);
		bar(u, 8, -14, 6, 28); ink('#ffd23f', HL, w);
		disc(u, -2, 0, 10); ink('#ffcf33', HL, w);
		ctx.restore();
	}

	/* the chicken, from the side: legs going, wings out while it hops over somebody */
	function drawChicken(s, st, now, zd, cw, ch) {
		const u = st.r / 20 * zd * 1.15, x = st.x * zd + cw / 2 - camX * zd, y = st.y * zd + ch / 2 - camY * zd, w = 3 * u, air = st.fx & FX.ghost;
		if (x < -90 * u || y < -90 * u || x > cw + 90 * u || y > ch + 90 * u) return;
		s.lift = (s.lift || 0) + ((air ? 1 : 0) - (s.lift || 0)) * 0.25;
		const c = Math.cos(st.a), p = now / 48;
		for (let i = 1; i < 5; i++) { // the dust it kicks up
			const f = (now / 320 + i / 4) % 1;
			ctx.globalAlpha = (1 - f) * 0.35 * (1 - s.lift); ctx.fillStyle = '#dfe2ff';
			ctx.beginPath(); ctx.arc(x - c * (20 + f * 60) * u, y - Math.sin(st.a) * (20 + f * 60) * u + (34 - f * 12) * u, (3 + f * 8) * u, 0, TAU); ctx.fill();
		}
		ctx.globalAlpha = 0.28 - s.lift * 0.12; ctx.fillStyle = '#000000';
		ctx.beginPath(); ctx.ellipse(x, y + 40 * u, (26 + s.lift * 8) * u, 7 * u, 0, 0, TAU); ctx.fill();
		ctx.globalAlpha = 1;
		ctx.save();
		ctx.translate(x, y - (s.lift * 34 + Math.abs(Math.sin(p)) * 4) * u);
		if (c < 0) ctx.scale(-1, 1);
		ctx.rotate(Math.sin(st.a) * 0.3 + Math.sin(p) * 0.05);
		ctx.lineJoin = ctx.lineCap = 'round';
		for (const m of [0, Math.PI]) { const fx = Math.sin(p + m) * 17 - 2, fy = 38 - Math.max(0, Math.cos(p + m)) * 13; for (const [col, k] of [[HL, 7], ['#ff9b1a', 4]]) { line(u, col, k, [-2, 20, fx * 0.4 - 5, 29, fx, fy]); line(u, col, k, [fx - 5, fy + 1, fx, fy, fx + 9, fy]); } }
		for (const [tx, ty] of [[-50, -8], [-52, -22], [-43, -34]]) { curve(u, [-18, 10, tx, ty + 14, tx, ty, tx + 14, ty - 2, -14, -10]); ink('#e6ecff', HL, w); }
		curve(u, [-28, 2, -24, 28, 4, 26, 32, 24, 31, -2, 34, -10, 35, -24, 24, -36, 13, -24, 8, -8, -8, -8, -24, -10, -28, 2]); ink('#ffffff', HL, w); // body, neck and head in one
		for (const [cx, cy, r] of [[17, -34, 5], [24, -38, 6], [31, -34, 5]]) { disc(u, cx, cy, r); ink('#e0201c', HL, w * 0.8); }
		curve(u, [14, -24, 14, -36, 24, -36, 35, -36, 35, -22, 28, -16, 14, -24]); ink('#ffffff');
		poly(u, [33, -27, 48, -21, 33, -16]); ink('#ff9b1a', HL, w * 0.8);
		disc(u, 34, -9, 4, 6); ink('#e0201c', HL, w * 0.8);
		disc(u, 27, -25, 5); ink('#ffffff', HL, w * 0.6); disc(u, 28.5, -25, 2.4); ink(HL); // wide awake
		ctx.save(); ctx.translate(-4 * u, 2 * u); ctx.rotate(s.lift > 0.3 ? -0.9 + Math.sin(now / 35) * 0.9 : Math.sin(p) * 0.25);
		curve(u, [8, -4, 4, 14, -14, 13, -28, 11, -30, -2, -14, -10, 8, -4]); ink('#e6ecff', HL, w); line(u, '#aab4d6', 2, [-22, 3, -8, 6]);
		ctx.restore();
		ctx.restore();
	}

	/* the first trails: twinkling stars, flames and bubbles along the path in SX and SY */
	function drawOldTrail(trail, pn, r, now, zd) {
		const base = ctx.globalAlpha;
		if (trail === 1) {
			const sd = snap(Math.max(6, Math.round(r * 1.6))), sp = sparkSprite(sd), sh = sd / 2;
			for (let k = pn - 1; k >= 1; k -= 5) {
				const a = Math.sin(now / 160 + k * 1.7);
				if (a < 0.2) continue;
				ctx.globalAlpha = base * a;
				ctx.drawImage(sp, Math.round(SX[k] - sh + Math.sin(k * 7.3) * r * 0.5), Math.round(SY[k] - sh + Math.cos(k * 5.1) * r * 0.5));
			}
		} else if (trail === 3 || trail === 4) {
			for (let k = pn - 1; k >= 1; k -= 5) {
				const w = Math.sin(now / 180 + k * 1.3), x = SX[k] + Math.sin(k * 7.3) * r * 0.6, y = SY[k] - (now / 12 + k * 9) % (r * 2.2);
				if (trail === 3) { const fd = snap(2 * Math.max(3, Math.round(r * (0.7 + w * 0.25)))); ctx.globalAlpha = base * 0.8; ctx.drawImage(flameSprite(fd), Math.round(SX[k] - fd / 2), Math.round(SY[k] - fd * 0.8)); }
				else { ctx.globalAlpha = base * 0.6; ctx.strokeStyle = '#bff4ff'; ctx.lineWidth = Math.max(1, 1.5 * zd); ctx.beginPath(); ctx.arc(x, y, Math.max(2, r * 0.3), 0, Math.PI * 2); ctx.stroke(); }
			}
		}
		ctx.globalAlpha = base;
	}

	/* an arm of the octopus: the same wavy curve from the face to the arm's head that curl() in game.py lays */
	function drawArm(s, st, now, zd, cw, ch) {
		const host = snakes.get(s.arm[1]);
		if (!host || !host.hn) return;
		const h = host.draw, i8 = s.arm[2], a = i8 * Math.PI * 2 / ARMS + st.k * ARM_SPIN, c = Math.cos(a), n = Math.sin(a);
		const bx = h.x + c * OCTO_R * 0.7, by = h.y + n * OCTO_R * 0.7, mid = OCTO_R + Math.hypot(st.x - h.x, st.y - h.y) * 0.45;
		const mx = h.x + c * mid, my = h.y + n * mid, dx = st.x - bx, dy = st.y - by, ln = Math.hypot(dx, dy) || 1;
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd, r = st.r * zd, d = Math.max(2, Math.round(r * 2)), N = ARM_PTS * 2;
		for (let i = 0; i <= N; i++) {
			const t = 1 - i / N, u = 1 - t, w = Math.sin(st.k * 0.12 + t * 7 + i8) * 22 * Math.sin(Math.PI * t);
			SX[i] = (u * u * bx + 2 * u * t * mx + t * t * st.x - dy / ln * w) * zd + hx;
			SY[i] = (u * u * by + 2 * u * t * my + t * t * st.y + dx / ln * w) * zd + hy;
		}
		ctx.lineCap = 'round'; ctx.lineJoin = 'round';
		bodyPath(N + 1, 2, 3 * zd, 6 * zd, Infinity);
		ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)'; ctx.lineWidth = r * 2;
		ctx.stroke();
		for (let i = N; i >= 1; i--) {
			if (SX[i] < -d || SY[i] < -d || SX[i] > cw + d || SY[i] > ch + d) continue;
			ctx.drawImage(segSprite(i % 6 < 2 ? '#ff7ad9' : s.color, d), Math.round(SX[i] - d / 2), Math.round(SY[i] - d / 2));
		}
		drawFace(SX[0], SY[0], r * 3.4, st.a);
	}

	/* the octopus's big face: a yellow BYTE that never tips over, glowing red once its arms are gone */
	function drawOcto(s, st, now, zd, cw, ch) {
		const x = st.x * zd + cw / 2 - camX * zd, y = st.y * zd + ch / 2 - camY * zd, r = OCTO_R * zd;
		if (x < -r * 2 || y < -r * 2 || x > cw + r * 2 || y > ch + r * 2) return;
		let arms = 0;
		for (const o of snakes.values()) if (o.arm && o.arm[1] === s.id) arms++;
		ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
		ctx.beginPath(); ctx.arc(x + 5 * zd, y + 12 * zd, r, 0, Math.PI * 2); ctx.fill();
		ctx.fillStyle = arms ? '#b16cff' : '#ff3344';
		ctx.globalAlpha = arms ? 1 : 0.65 + Math.sin(now / 90) * 0.3;
		ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
		ctx.globalAlpha = 1;
		drawFace(x, y, r * 2.3, Math.cos(st.a) < 0 ? Math.PI : 0);
	}

	function drawFace(x, y, size, a) {
		if (!FACE.complete || !FACE.naturalWidth) return;
		ctx.setTransform(1, 0, 0, 1, x, y);
		ctx.rotate(a);
		if (Math.cos(a) < 0) ctx.scale(1, -1); // never upside down
		ctx.drawImage(FACE, -size / 2, -size / 2, size, size); // full size art, the tinted heads are too small for the big face
		ctx.setTransform(1, 0, 0, 1, 0, 0);
	}

	function speedSprite(d) {
		return sizedSprite('g' + d, d, function (x, d) {
			const h = d / 2, g = x.createRadialGradient(h, h, 0, h, h, h);
			g.addColorStop(0, '#fff6c0cc'); g.addColorStop(0.4, '#ffd23f77'); g.addColorStop(1, '#ffd23f00');
			x.fillStyle = g; x.fillRect(0, 0, d, d);
		});
	}

	function shieldSprite(d) {
		return sizedSprite('b' + d, d, function (x, d) {
			const br = d / 2 - 1, h = d / 2;
			const g = x.createRadialGradient(h - br * 0.3, h - br * 0.3, br * 0.2, h, h, br);
			g.addColorStop(0, 'rgba(255,255,255,0.05)');
			g.addColorStop(0.8, 'rgba(62,199,255,0.18)');
			g.addColorStop(1, 'rgba(62,199,255,0.55)');
			x.fillStyle = g;
			x.beginPath(); x.arc(h, h, br, 0, Math.PI * 2); x.fill();
			x.strokeStyle = 'rgba(180, 235, 255, 0.8)';
			x.lineWidth = 2;
			x.stroke();
		});
	}

	/* a color darker or lighter as #rrggbb, for sprites keyed by color */
	function shade(hex, t, f) {
		const n = parseInt(hex.slice(1), 16);
		return '#' + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) { return Math.round(v + (t - v) * f).toString(16).padStart(2, '0'); }).join('');
	}

	const PRINT = [[1, '#12401c'], [0.72, '#2f8a3a'], [0.4, '#d8f08a']]; // the Constrictor's diamonds, outside in: size and color
	const ANIM_SKIN = { 5: 70, 6: 120, 13: 160, 15: 140, 17: 200, 18: 60, 24: 80, 26: 300 }; // skins whose pattern flows along the body: ms per step
	const FIRE = ['#fff3a0', '#ffd23f', '#ffb020', '#ff6b4a', '#ff3b1f', '#ff6b4a', '#ffb020', '#ffd23f'];
	const CAMO = ['#4b5320', '#6b7a3a', '#3b2f1e', '#8a8b5a'];
	const md = function (k, n) { return ((k % n) + n) % n; };

	/* a ball sprite with something drawn over it, clipped to the ball */
	function ballSprite(key, d, base, extra) {
		return sizedSprite(key + ':' + d, d, function (x, d) {
			const h = d / 2, r = Math.max(1, h - 0.5);
			x.drawImage(segSprite(base, d), 0, 0);
			x.save(); x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.clip();
			extra(x, d, h, r);
			x.restore();
		});
	}

	/* the Constrictor's snake print: dark diamonds with a light middle down its back, and a spot on each side between them */
	function drawPrint(P, pn, off, r, wr, d, cw, ch) {
		const every = Math.max(4, Math.round(wr * 2.4 / 24) * 2);
		for (let i = pn - 2; i >= 2; i--) {
			const q = md(i - off, every), dia = q === 0;
			if (!dia && q !== every / 2) continue;
			if (SX[i] < -d || SY[i] < -d || SX[i] > cw + d || SY[i] > ch + d) continue;
			const dx = SX[i - 1] - SX[i + 1], dy = SY[i - 1] - SY[i + 1];
			if (Math.abs(dx) + Math.abs(dy) > r * 8 + 60) continue; // either side of a wormhole
			const a = Math.atan2(dy, dx);
			cut(P, i, SX[i], SY[i], r, function (x, y) {
				ctx.save(); ctx.translate(x, y); ctx.rotate(a);
				if (dia) for (const [m, col] of PRINT) {
					ctx.fillStyle = col; ctx.beginPath();
					ctx.moveTo(r * 1.05 * m, 0); ctx.lineTo(0, r * 0.78 * m); ctx.lineTo(-r * 1.05 * m, 0); ctx.lineTo(0, -r * 0.78 * m);
					ctx.fill();
				} else {
					ctx.fillStyle = PRINT[0][1]; ctx.beginPath();
					ctx.ellipse(0, r * 0.7, r * 0.3, r * 0.18, 0, 0, Math.PI * 2); ctx.ellipse(0, -r * 0.7, r * 0.3, r * 0.18, 0, 0, Math.PI * 2);
					ctx.fill();
				}
				ctx.restore();
			});
		}
	}

	/* skin segments: k counts body points from the head, so the pattern rides along with the snake */
	function skinSprite(skin, col, d, k) {
		if (skin > 26) { const o = SKINS[SKIN_KEYS[skin - 27]]; return !o ? segSprite(col, d) : o.bead ? segSprite(shade(o.c[0], 0, 0.45), d) : skinMore(skin - 27, d, k); } // under beads runs a darker cord
		if (skin === 5) return segSprite(FIRE[md(k, FIRE.length)], d); // flaming: hot colours rolling down the body
		if (skin === 6) { const v = md(k, 4); return ballSprite('gl' + col + v, d, col, function (x, d, h, r) { // glitter: silver and white flecks
			for (let i = 0; i < 6; i++) { const a = v * 1.7 + i * 2.4, rr = r * (0.2 + ((v + i) % 4) * 0.2), sz = Math.max(1, d / (i % 2 ? 12 : 9)); x.fillStyle = i % 3 ? '#ffffff' : '#ffe9a8'; x.fillRect(h + Math.cos(a) * rr - sz / 2, h + Math.sin(a) * rr - sz / 2, sz, sz); }
		}); }
		if (skin === 7) { const v = md(k, 4); return v === 0 ? ballSprite('py' + col, d, shade(col, 0, 0.55), function (x, d, h, r) { // python: dark saddles with a light diamond
			x.fillStyle = shade(col, 255, 0.35); x.beginPath(); x.moveTo(h, h - r * 0.6); x.lineTo(h + r * 0.45, h); x.lineTo(h, h + r * 0.6); x.lineTo(h - r * 0.45, h); x.closePath(); x.fill();
		}) : ballSprite('pz' + col + v, d, col, function (x, d, h, r) { x.fillStyle = shade(col, 0, 0.35); x.beginPath(); x.arc(h + (v - 2) * r * 0.3, h + r * 0.35, r * 0.18, 0, Math.PI * 2); x.fill(); }); }
		if (skin === 8) return segSprite(Math.floor(k / 2) % 2 ? '#ffffff' : '#ff3b4a', d); // candy cane
		if (skin === 9) return segSprite(CAMO[Math.floor(Math.abs(Math.sin(k * 12.9898) * 43758.5) % 4)], d); // camo
		if (skin === 10) return segSprite(Math.floor(k / 2) % 2 ? '#f5f5f5' : '#151515', d); // zebra
		if (skin === 11) return segSprite(md(k, 3) ? '#ffd23f' : '#e0a020', d); // solid gold
		if (skin === 12) return sizedSprite('ice' + d, d, function (x, d) { // ice: pale and see-through with a bright rim
			const h = d / 2, r = Math.max(1, h - 1);
			const g = x.createRadialGradient(h - r * 0.3, h - r * 0.3, r * 0.1, h, h, r);
			g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.6, 'rgba(160,225,255,0.75)'); g.addColorStop(1, 'rgba(80,170,230,0.85)');
			x.fillStyle = g; x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.strokeStyle = 'rgba(255,255,255,0.8)'; x.lineWidth = Math.max(1, d / 14); x.stroke();
		});
		if (skin === 13) return segSprite(['#7dff3a', '#4ce020', '#b6ff6a'][md(k, 3)], d); // toxic
		if (skin === 14) { const v = md(k, 2); return ballSprite('ck' + v, d, v ? '#f5f5f5' : '#151515', function (x, d) { // checkered flag
			const q = d / 4; x.fillStyle = v ? '#151515' : '#f5f5f5';
			for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) x.fillRect(i * q, j * q, q, q);
		}); }
		if (skin === 15) { const v = md(k, 3); return ballSprite('lv' + v, d, '#2a1410', function (x, d, h, r) { // lava: dark rock with glowing cracks
			x.strokeStyle = ['#ff6b1a', '#ffb020', '#ff3b1f'][v]; x.lineWidth = Math.max(1, d / 10); x.lineCap = 'round';
			x.beginPath(); x.moveTo(h - r, h - r * 0.2 + v * 2); x.lineTo(h - r * 0.2, h + r * 0.1); x.lineTo(h + r * 0.3, h - r * 0.4); x.moveTo(h - r * 0.2, h + r * 0.1); x.lineTo(h + r * 0.1, h + r); x.stroke();
		}); }
		if (skin === 16) return sizedSprite('vd' + d, d, function (x, d) { // void: a black hole with a violet rim
			const h = d / 2, r = Math.max(1, h - 1);
			x.fillStyle = '#05000c'; x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.lineWidth = Math.max(1.5, d / 7); x.strokeStyle = '#b16cff'; x.shadowColor = '#b16cff'; x.shadowBlur = d / 4;
			x.beginPath(); x.arc(h, h, r - x.lineWidth / 2, 0, Math.PI * 2); x.stroke();
		});
		if (skin === 17) return segSprite(md(k, 6) < 3 ? '#ff3344' : '#3377ff', d); // sirens
		if (skin === 18) return segSprite(hue(k * 24), d); // trippy
		if (skin === 19) return segSprite(md(k, 4) < 2 ? '#ffb020' : '#1c1c1c', d); // hazard stripes
		if (skin === 20) return segSprite(md(k, 6) < 2 ? '#ff7ad9' : '#b16cff', d); // tentacle
		if (skin === 21) return segSprite(md(k, 16) < 8 ? '#f2efe6' : '#2b2b3a', d); // two-tone
		if (skin === 22) return segSprite(md(k, 6) < 3 ? '#2f7a35' : '#5ce065', d); // scales
		if (skin === 23) return segSprite(['#c25b78', '#ff9ecf', '#ff9ecf', '#ffb3c8', '#ff9ecf', '#ff9ecf'][md(k, 6)], d); // earthworm
		if (skin === 24) return segSprite(['#c4161c', '#7a0a0e', '#ff3b1f', '#ff6b1a', '#ff3b1f', '#7a0a0e'][md(k, 6)], d); // hellfire
		if (skin === 25) return segSprite(md(k, 9) ? '#1c1c2a' : '#e0201c', d); // shadow
		if (skin === 26) { const v = md(k * 5, 8); return sizedSprite('st' + v + ':' + d, d, function (x, d) { // enter the void: black with twinkling stars
			const h = d / 2, r = Math.max(1, h - 0.5);
			x.fillStyle = '#000000'; x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.strokeStyle = 'rgba(150,170,255,0.16)'; x.lineWidth = Math.max(1, d / 18); x.beginPath(); x.arc(h, h, r - x.lineWidth / 2, 0, Math.PI * 2); x.stroke();
			for (let i = 0; i < 6; i++) {
				const a = v * 2.4 + i * 1.05, rr = r * (0.3 + ((v * 3 + i * 2) % 5) * 0.14), sz = Math.max(1.5, d / (i % 3 ? 15 : 8));
				x.fillStyle = ['#ffffff', '#bcd0ff', '#ffe9c0'][(v + i) % 3];
				x.beginPath(); x.arc(h + Math.cos(a) * rr, h + Math.sin(a) * rr, sz / 1.6, 0, Math.PI * 2); x.fill();
			}
		}); }
		if (skin === 1) return segSprite(Math.floor(k / 3) % 2 ? shade(col, 0, 0.45) : col, d); // stripes
		if (skin === 3) return segSprite(COLORS[(Math.floor(k / 2) % COLORS.length + COLORS.length) % COLORS.length], d); // rainbow
		if (skin === 2) return sizedSprite('n' + col + d, d, function (x, d) { // neon: dark core, bright rim
			const h = d / 2, r = Math.max(1, h - 1);
			x.fillStyle = '#0b0f26';
			x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.lineWidth = Math.max(1.5, d / 7);
			x.strokeStyle = col;
			x.shadowColor = col; x.shadowBlur = d / 5;
			x.beginPath(); x.arc(h, h, r - x.lineWidth / 2, 0, Math.PI * 2); x.stroke();
		});
		const v = ((k % 4) + 4) % 4; // galaxy: deep violet with a few stars, four variants so the stars don't line up
		return sizedSprite('x' + v + ':' + d, d, function (x, d) {
			const h = d / 2, r = Math.max(1, h - 0.5);
			const g = x.createRadialGradient(h - r * 0.3, h - r * 0.35, r * 0.05, h, h, r);
			g.addColorStop(0, '#7d5bff'); g.addColorStop(0.55, '#2a1a6e'); g.addColorStop(1, '#0d0830');
			x.fillStyle = g;
			x.beginPath(); x.arc(h, h, r, 0, Math.PI * 2); x.fill();
			x.fillStyle = '#ffffff';
			for (let i = 0; i < 4; i++) {
				const a = (v * 2.1 + i * 1.9), rr = r * (0.25 + ((v + i) % 3) * 0.22);
				x.globalAlpha = 0.5 + (i % 2) * 0.5;
				x.fillRect(h + Math.cos(a) * rr, h + Math.sin(a) * rr, Math.max(1, d / 16), Math.max(1, d / 16));
			}
		});
	}

	function flameSprite(d) {
		return sizedSprite('fl' + d, d, function (x, d) {
			const h = d / 2, g = x.createRadialGradient(h, d * 0.65, 0, h, d * 0.6, h);
			g.addColorStop(0, '#fff3a0'); g.addColorStop(0.35, '#ffb020cc'); g.addColorStop(0.7, '#ff3b1f66'); g.addColorStop(1, '#ff3b1f00');
			x.fillStyle = g;
			x.beginPath(); x.moveTo(h, 0); x.quadraticCurveTo(d, d * 0.6, h, d); x.quadraticCurveTo(0, d * 0.6, h, 0); x.fill();
		});
	}

	function sparkSprite(d) {
		return sizedSprite('k' + d, d, function (x, d) {
			const h = d / 2;
			x.fillStyle = '#ffffff';
			x.shadowColor = '#fff6c0'; x.shadowBlur = d / 4;
			x.beginPath();
			for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, rr = i % 2 ? d * 0.1 : d * 0.38; x.lineTo(h + Math.cos(a) * rr, h + Math.sin(a) * rr); }
			x.closePath(); x.fill();
		});
	}

	/* pens for hats and items: fill and outline a path in head units, already scaled by u */
	function ink(fill, line, w) { ctx.fillStyle = fill; ctx.fill(); if (line) { ctx.strokeStyle = line; ctx.lineWidth = w; ctx.stroke(); } }
	function poly(u, pts) { ctx.beginPath(); for (let i = 0; i < pts.length; i += 2) ctx.lineTo(pts[i] * u, pts[i + 1] * u); ctx.closePath(); }
	function disc(u, x, y, rx, ry) { ctx.beginPath(); ctx.ellipse(x * u, y * u, rx * u, (ry || rx) * u, 0, 0, Math.PI * 2); }
	function bar(u, x, y, w, h) { ctx.beginPath(); ctx.rect(x * u, y * u, w * u, h * u); }
	function curve(u, p) { ctx.beginPath(); ctx.moveTo(p[0] * u, p[1] * u); for (let i = 2; i < p.length; i += 4) ctx.quadraticCurveTo(p[i] * u, p[i + 1] * u, p[i + 2] * u, p[i + 3] * u); ctx.closePath(); }

	/* the hats that came with the special snakes, from drawHat (origin on top of the head) */
	function drawHat2(hat, u, now) {
		const L = '#14142a', w = 3 * u;
		if (hat > 19) { const f = HATS[HAT_KEYS[hat - 20]]; ctx.lineCap = 'round'; if (f) f(u, w, now); return; }
		if (hat === 10) { // police cap
			curve(u, [-24, 0, -30, -10, -28, -20, 0, -34, 28, -20, 30, -10, 24, 0]); ink('#1c2a6b', L, w);
			bar(u, -25, -6, 50, 7); ink(L);
			disc(u, 14, 3, 22, 5); ink(L);
			disc(u, 0, -15, 6); ink('#ffd23f', '#8a5a00', 1.5 * u);
		} else if (hat === 11) { // ninja headband
			ctx.translate(6 * u, 40 * u); drawHeadband(100 * u, now);
		} else if (hat === 12) { // a little octopus
			const s = Math.sin(now / 200) * 3;
			ctx.strokeStyle = '#b16cff'; ctx.lineWidth = 6 * u; ctx.lineCap = 'round';
			for (const k of [-24, -12, 0, 12, 24]) { ctx.beginPath(); ctx.moveTo(k * 0.6 * u, -10 * u); ctx.quadraticCurveTo(k * u, 0, (k * 1.35 + s) * u, 7 * u); ctx.stroke(); }
			disc(u, 0, -24, 19, 17); ink('#b16cff', '#4a2380', w);
			for (const m of [-7, 7]) { disc(u, m, -24, 5); ink('#fff'); disc(u, m + 1, -23, 2.4); ink(L); }
		} else if (hat === 13) { // traffic cone
			poly(u, [-16, 0, -4, -44, 4, -44, 16, 0]); ink('#ff7a1a', L, w);
			poly(u, [-11.5, -16, -8, -28, 8, -28, 11.5, -16]); ink('#fff');
			bar(u, -26, -3, 52, 7); ink('#ff7a1a', L, w);
		} else if (hat === 14) { // chef hat
			disc(u, -15, -26, 14); ink('#fff', L, w); disc(u, 15, -26, 14); ink('#fff', L, w); disc(u, 0, -33, 16); ink('#fff', L, w);
			bar(u, -20, -20, 40, 20); ink('#fff', L, w);
			bar(u, -17, -28, 34, 14); ink('#fff');
		} else if (hat === 15) { // pirate hat
			line(u, L, 4, [-36, 6, 16, 16]); line(u, L, 4, [36, 16, 47, 10]);
			curve(u, [13, 13, 26, 9, 39, 13, 41, 33, 26, 34, 11, 33, 13, 13]); ink('#1c1c28', L, w); line(u, '#5a5a70', 2, [19, 18, 25, 16]); // the patch over the front eye
			curve(u, [-54, 4, -48, -18, -34, -22, -24, -58, 0, -58, 24, -58, 34, -22, 48, -18, 54, 4, 0, -14, -54, 4]); ink('#1c1c28', L, 8 * u); ink('#1c1c28', '#ffd23f', 4 * u);
			ctx.lineCap = 'round';
			for (const m of [-1, 1]) { line(u, '#ffffff', 4.5, [m * -16, -39, m * 16, -17]); for (const [x, y] of [[-17, -36], [-14, -41], [17, -20], [14, -15]]) { disc(u, m * x, y, 3); ink('#ffffff'); } }
			disc(u, 0, -32, 12, 11); ink('#ffffff', '#1c1c28', 2 * u); bar(u, -6, -24, 12, 8); ink('#ffffff');
			for (const m of [-1, 1]) { disc(u, m * 4.5, -31, 3.2, 3.6); ink('#1c1c28'); line(u, '#1c1c28', 1.5, [m * 2, -20, m * 2, -16]); }
		} else if (hat === 16) { // wizard hat
			poly(u, [-22, 0, -6, -36, 10, -56, 8, -34, 22, 0]); ink('#4a2bb8', L, w);
			disc(u, 0, 1, 36, 6); ink('#4a2bb8', L, w);
			ctx.fillStyle = '#ffe14d'; ctx.font = '700 ' + 15 * u + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
			ctx.fillText('★', -3 * u, -14 * u); ctx.fillText('★', 6 * u, -32 * u);
		} else if (hat === 17) { // antennae
			for (const m of [-1, 1]) {
				const s = Math.sin(now / 160 + m) * 4;
				ctx.strokeStyle = '#2f9e44'; ctx.lineWidth = 4 * u; ctx.beginPath(); ctx.moveTo(m * 9 * u, 4 * u); ctx.quadraticCurveTo(m * 10 * u, -20 * u, (m * 22 + s) * u, -34 * u); ctx.stroke();
				disc(u, m * 22 + s, -36, 7); ink('#7dff3a', '#1d5c2a', 2 * u);
			}
		} else if (hat === 18) { // mohawk
			poly(u, [-38, 8, -36, -18, -26, -6, -20, -34, -10, -12, 0, -42, 8, -12, 20, -34, 24, -4, 34, -14, 32, 8]); ink('#ff2fa0', L, w);
		} else if (hat === 19) { // sombrero
			disc(u, 0, 0, 52, 10); ink('#e0a94a', L, w);
			curve(u, [-20, -2, -18, -40, 0, -40, 18, -40, 20, -2]); ink('#e0a94a', L, w);
			bar(u, -19, -13, 38, 6); ink('#e0201c'); bar(u, -19, -8, 38, 3); ink('#2f9e44');
		}
	}

	/* what a snake carries, in the head's own frame: the mouth is out in front at about (30, 14) */
	function drawItem(item, size, now) {
		const u = size / 100, L = '#14142a', w = 3 * u, bob = Math.sin(now / 260) * 2;
		ctx.save();
		ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
		if (item === 3) { // cigarette, with smoke
			ctx.translate(36 * u, 20 * u); ctx.rotate(0.12);
			bar(u, -6, -4, 13, 8); ink('#e0a050', L, 2 * u); bar(u, 7, -4, 26, 8); ink('#fff', L, 2 * u);
			bar(u, 33, -4, 5, 8); ink(Math.sin(now / 200) > 0 ? '#ff6b1a' : '#ff3b1f');
			for (let i = 0; i < 4; i++) { const f = (now / 1600 + i / 4) % 1; ctx.globalAlpha = (1 - f) * 0.5; disc(u, 38 + Math.sin(f * 7 + i) * 6, -8 - f * 44, 4 + f * 8); ink('#dfe2ff'); }
		} else if (item === 4) { // buff arms, dukes up and flexing in turns
			for (const m of [-1, 1]) {
				const f = Math.max(0, Math.sin(now / 260 + (m > 0 ? 0 : Math.PI)));
				ctx.save(); ctx.scale(m, 1); ctx.translate(0, -f * 5 * u); ctx.lineCap = 'round';
				curve(u, [50, 38, 70, 50, 88, 38, 106, 26, 98, 4, 94, -8, 92, -20, 80, -26, 68, -18, 72, -4, 72, 4, 60, -22 - f * 14, 47, 6, 34, 24, 50, 38]); ink('#ffcf33', L, w);
				ctx.beginPath(); ctx.moveTo(72 * u, 4 * u); ctx.quadraticCurveTo(76 * u, 14 * u, 70 * u, 20 * u); ctx.moveTo(50 * u, 28 * u); ctx.quadraticCurveTo(60 * u, 33 * u, 70 * u, 28 * u); ctx.strokeStyle = '#b87414'; ctx.lineWidth = 3 * u; ctx.stroke();
				disc(u, 56, -1 - f * 5, 6, 3); ink('#fff0a0');
				ctx.beginPath(); ctx.roundRect(58 * u, -48 * u, 38 * u, 31 * u, 11 * u); ink('#ffcf33', L, w); // fist, fingers curled in
				for (const y of [-40, -33, -26]) line(u, L, 2, [59, y, 71, y]);
				curve(u, [92, -28, 84, -40, 74, -36, 68, -32, 74, -27, 82, -26, 86, -20]); ink('#ffdf55', L, 2 * u); // thumb
				ctx.restore();
			}
		} else if (item === 14) { // gold chain
			ctx.setLineDash([7 * u, 3 * u]); ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 7 * u;
			ctx.beginPath(); ctx.arc(-4 * u, 2 * u, 46 * u, 0.35, Math.PI - 0.35); ctx.stroke(); ctx.setLineDash(EMPTY);
			disc(u, -4, 54, 11); ink('#ffd23f', '#8a5a00', w);
			ctx.fillStyle = '#8a5a00'; ctx.font = '700 ' + 15 * u + 'px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$', -4 * u, 55 * u);
		} else if (WORN[CARRY_KEYS[item - 19]]) { // worn on the head, not held
			ctx.lineCap = 'round'; CARRY[CARRY_KEYS[item - 19]](u, w, L, now);
		} else { // held out in front of the chin
			ctx.translate(48 * u, (30 + bob) * u);
			if (item > 18) { const f = CARRY[CARRY_KEYS[item - 19]]; ctx.lineCap = 'round'; if (f) f(u, w, L, now); }
			else if (item === 1) { disc(u, 6, 0, 19); ink('#ff8fc0', L, w); disc(u, 6, 0, 7); ink('#0d1330', L, 2 * u); for (let i = 0; i < 7; i++) { bar(u, 4 + Math.cos(i * 0.9) * 13, -1 + Math.sin(i * 0.9) * 13, 4, 2.5); ink(COLORS[i + 2]); } }
			else if (item === 2) { ctx.beginPath(); ctx.arc(19 * u, 4 * u, 9 * u, 0, Math.PI); ctx.strokeStyle = '#5a6278'; ctx.lineWidth = 4 * u; ctx.stroke(); poly(u, [-8, 0, 12, 0, 6, 34, -14, 34]); ink('#6b3f1d', L, w); poly(u, [-12, -4, 58, -4, 58, 5, -8, 5]); ink('#4a5162', L, w); bar(u, -12, -20, 72, 16); ink('#8a92a3', L, w); bar(u, -10, -18, 68, 4); ink('#c3cad6'); for (const x of [-6, -1, 4]) line(u, L, 2, [x, -12, x, -7]); bar(u, 52, -24, 4, 4); ink(L); }
			else if (item === 5) { ctx.strokeStyle = '#c3cad6'; ctx.lineWidth = 5 * u; for (const k of [0, 32]) { ctx.beginPath(); ctx.arc(k * u, 2 * u, 12 * u, 0, Math.PI * 2); ctx.stroke(); } ctx.setLineDash([3 * u, 2 * u]); ctx.beginPath(); ctx.moveTo(11 * u, 0); ctx.lineTo(21 * u, 0); ctx.stroke(); ctx.setLineDash(EMPTY); }
			else if (item === 6) { ctx.rotate(-0.5); curve(u, [4, -4, 40, -9, 74, -2, 40, 1, 4, 3]); ink('#eef3fb', L, 2 * u); bar(u, 0, -9, 5, 17); ink('#ffd23f', L, 2 * u); bar(u, -22, -4, 22, 8); ink('#c4161c', L, 2 * u); }
			else if (item === 7 || item === 8) { const c = item === 7 ? '#e0201c' : '#ffd23f'; ctx.rotate(-0.35); bar(u, -30, -3, 66, 6); ink(item === 7 ? '#a8141c' : '#2fa8c0', L, 2 * u); poly(u, [34, -17, 60, -17, 54, -11, 40, -11, 40, -3, 64, -3, 70, 0, 64, 3, 40, 3, 40, 11, 54, 11, 60, 17, 34, 17]); ink(c, L, 2 * u); }
			else if (item === 9) { const f = Math.cos(now / 220); disc(u, 8, 0, Math.abs(f) * 18 + 2, 19); ink(f > 0 ? '#ffd23f' : '#c3cad6', L, w); if (Math.abs(f) > 0.4) { ctx.fillStyle = L; ctx.font = '700 ' + 18 * u + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(f > 0 ? '☺' : '☠', 8 * u, 1 * u); } }
			else if (item === 10) { ctx.rotate(-0.3); poly(u, [2, -7, 34, -7, 46, 3, 2, 5]); ink('#dfe6f0', L, 2 * u); bar(u, -20, -6, 22, 10); ink('#6b3f1d', L, 2 * u); }
			else if (item === 11) { ctx.beginPath(); ctx.arc(26 * u, 4 * u, 9 * u, -1.5, 1.5); ctx.strokeStyle = '#fff'; ctx.lineWidth = 5 * u; ctx.stroke(); bar(u, -2, -13, 28, 34); ink('#ffb020', L, w); for (const k of [2, 12, 22]) { disc(u, k, -14, 8, 7); ink('#fff'); } }
			else if (item === 12) { bar(u, -12, -14, 56, 32); ink('#2b2b3a', L, w); bar(u, -2, -22, 36, 5); ink('#8a92a3', L, 2 * u); const p = 1 + Math.sin(now / 90) * 0.12; for (const k of [2, 30]) { disc(u, k, 4, 10 * p); ink('#8a92a3', L, 2 * u); disc(u, k, 4, 5 * p); ink('#ff5c8a'); } }
			else if (item === 13) { bar(u, 0, 0, 14, 22); ink('#fff3dc', L, w); ctx.beginPath(); ctx.arc(7 * u, 2 * u, 23 * u, Math.PI, 0); ctx.closePath(); ink('#e0201c', L, w); disc(u, -3, -8, 4); ink('#fff'); disc(u, 10, -13, 4.5); ink('#fff'); disc(u, 20, -4, 3.5); ink('#fff'); }
			else if (item === 15) { curve(u, [-10, -10, 14, -24, 34, -8, 38, 0, 34, 9, 12, 20, -10, 10]); ink('#f4f6fb', L, w); bar(u, 32, -9, 12, 18); ink('#2b2b3a', L, 2 * u); const c = Math.floor(now / 900) % 2 ? '#3ec7ff' : '#ff9b3d'; for (const m of [-1, 1]) line(u, '#8a92a3', 5, [36, m * 9, 50, m * 18, 62, m * 11]); disc(u, 47, 0, 5 + Math.sin(now / 120), 8); ink(c); line(u, L, 2.5, [-6, 3, 32, 3]); bar(u, 2, -10, 16, 7); ink(c, L, 2 * u); }
			else if (item === 16) { curve(u, [-2, -8, -22, 26, 10, 26, 42, 26, 22, -8]); ink('#8fae5a', L, w); poly(u, [-4, -18, 24, -18, 18, -8, 2, -8]); ink('#8fae5a', L, w); ctx.fillStyle = '#1d3a12'; ctx.font = '700 ' + 22 * u + 'px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$', 10 * u, 10 * u); }
			else if (item === 17) { ctx.strokeStyle = '#c8a26a'; ctx.lineWidth = 4 * u; ctx.beginPath(); ctx.moveTo(14 * u, -12 * u); ctx.quadraticCurveTo(20 * u, -28 * u, 32 * u, -24 * u); ctx.stroke(); disc(u, 32, -24, 4 + Math.sin(now / 50) * 2); ink('#ffb020'); disc(u, 8, 4, 18); ink('#23232f', L, w); disc(u, 2, -3, 4); ink('#8a92a3'); }
			else if (item === 18) { ctx.rotate(-0.4); ctx.strokeStyle = '#2f9e44'; ctx.lineWidth = 4 * u; ctx.beginPath(); ctx.moveTo(-26 * u, 0); ctx.lineTo(22 * u, 0); ctx.stroke(); disc(u, -4, -6, 8, 4); ink('#2f9e44'); for (const [x, y] of [[26, -6], [26, 6], [34, 0], [22, 0]]) { disc(u, x, y, 8); ink('#e0201c', '#7a0a14', 1.5 * u); } }
		}
		ctx.restore();
	}

	/* ---------- the looks tables: each list goes on where the numbered looks above stop, in the order of progress.py ---------- */

	const TAU = Math.PI * 2;

	/* a color partway along a loop of colors, in a few steps so sprites get reused */
	const blends = new Map();
	function blend(cols, p, steps) {
		const n = cols.length, at = Math.floor(md(p, 1) * n * steps) % (n * steps), key = cols[0] + cols[1] + n + ':' + steps + ':' + at;
		let c = blends.get(key);
		if (!c) {
			const i = Math.floor(at / steps), f = (at % steps) / steps, a = parseInt(cols[i].slice(1), 16), b = parseInt(cols[(i + 1) % n].slice(1), 16);
			c = '#' + [16, 8, 0].map(function (s) { const v = (a >> s) & 255; return Math.round(v + (((b >> s) & 255) - v) * f).toString(16).padStart(2, '0'); }).join('');
			blends.set(key, c);
		}
		return c;
	}

	/* animated colors: a loop of colors, ms per loop, and how much of the loop lies along each body point (0: the whole snake changes together) */
	const PAINTS = [null,
		['ember', ['#ff3b1f', '#ffb020', '#c4161c'], 2600, 0.02],
		['bubblegum', ['#ff7ad9', '#ffb3e6', '#ff5c8a'], 3000, 0.015],
		['deepsea', ['#0b3a6b', '#2aa5ee', '#2fe0c0', '#125a9c'], 5000, 0.012],
		['mint', ['#2fe0c0', '#b6ffe6', '#5ce065'], 3200, 0.018],
		['forest', ['#1d5c2a', '#5ce065', '#9be15d', '#2f7a35'], 5200, 0.012],
		['sunrise', ['#ff6b4a', '#ffb020', '#ffe14d', '#ff9ecf'], 5000, 0.01],
		['lavender', ['#b9a8ff', '#e6d0ff', '#8f5cf0'], 3600, 0.014],
		['patrol', ['#ff3344', '#3377ff'], 2200, 0.03],
		['goldshine', ['#e0a020', '#ffd23f', '#fff3a8', '#ffd23f'], 1800, 0.03],
		['silvershine', ['#8a92a3', '#c3cad6', '#ffffff', '#c3cad6'], 1800, 0.03],
		['bronzeshine', ['#7a4a1e', '#c8803a', '#ffc98a', '#c8803a'], 1800, 0.03],
		['bloodmoon', ['#5a0006', '#e0201c', '#2b0004'], 4200, 0],
		['glacier', ['#e6f8ff', '#9ad8ff', '#5fb4ff', '#c8f0ff'], 4600, 0.014],
		['thermal', ['#2b1a8c', '#b12a9c', '#ff5a2a', '#ffe14d', '#ff5a2a', '#b12a9c'], 4400, 0.012],
		['hologram', ['#7afcff', '#ff9bf5', '#fff59b', '#9bffb0'], 2600, 0.03],
		['cosmic', ['#1a0f4a', '#6c3bb8', '#ff5cc8', '#2a1a8e', '#3ec7ff'], 6000, 0.012],
		['chameleon', ['#5ce065', '#ffd23f', '#ff6b4a', '#b16cff', '#3ec7ff'], 14000, 0],
		['venom', ['#1a1a24', '#7dff3a', '#1a1a24', '#3b8f1a'], 3000, 0.02],
		['acid', ['#39ff7a', '#d6ff3b', '#ff4fd8', '#b16cff'], 3000, 0.022],
		['rgb', ['#ff2a2a', '#ffe92a', '#2aff4a', '#2affff', '#3a4aff', '#ff2aff'], 3600, 0],
		['rainbowflow', ['#ff4a4a', '#ffb02a', '#ffe94a', '#5dff4a', '#4fd8ff', '#8a6bff', '#ff4fd8'], 2800, 0.02],
		['midas', ['#ffd23f', '#fff8d0', '#ff9b1a', '#ffe98a', '#c8801a'], 2200, 0.04],
		['northern', ['#0f3b4a', '#35ff9e', '#2ad4ff', '#8a5bff', '#123a5a'], 7000, 0.016],
		['infinity', ['#ffffff', '#ff4fd8', '#8a5bff', '#2ad4ff', '#35ff9e', '#ffe94a', '#ff6b2a'], 5200, 0.035]
	];
	function paintAt(paint, now, k, steps) { const p = PAINTS[paint]; return p ? blend(p[1], now / p[2] - k * p[3], steps || 6) : '#ffffff'; }

	/* little shapes for trails and bursts, drawn once per color and size */
	const SHAPES = {
		heart: function (x, s) { x.moveTo(0, s * 0.85); x.bezierCurveTo(-s * 1.5, -s * 0.2, -s * 0.7, -s * 1.1, 0, -s * 0.35); x.bezierCurveTo(s * 0.7, -s * 1.1, s * 1.5, -s * 0.2, 0, s * 0.85); },
		star: function (x, s) { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * 0.42 : s; x.lineTo(Math.cos(a) * r, Math.sin(a) * r); } },
		bolt: function (x, s) { for (const p of [[0.3, -1], [-0.6, 0.15], [-0.05, 0.15], [-0.3, 1], [0.6, -0.2], [0.05, -0.2]]) x.lineTo(p[0] * s, p[1] * s); },
		leaf: function (x, s) { x.moveTo(0, -s); x.quadraticCurveTo(s, -s * 0.1, 0, s); x.quadraticCurveTo(-s, -s * 0.1, 0, -s); },
		petal: function (x, s) { x.moveTo(0, s); x.bezierCurveTo(-s * 1.1, 0, -s * 0.6, -s, 0, -s * 0.6); x.bezierCurveTo(s * 0.6, -s, s * 1.1, 0, 0, s); },
		gem: function (x, s) { for (const p of [[-0.5, -0.8], [0.5, -0.8], [1, -0.2], [0, 1], [-1, -0.2]]) x.lineTo(p[0] * s, p[1] * s); },
		bat: function (x, s) { x.moveTo(0, -s * 0.25); x.lineTo(s * 0.18, -s * 0.5); x.lineTo(s * 0.25, -s * 0.15); x.quadraticCurveTo(s * 0.7, -s * 0.8, s, -s * 0.2); x.quadraticCurveTo(s * 0.65, -s * 0.15, s * 0.5, s * 0.25); x.quadraticCurveTo(s * 0.25, 0, 0, s * 0.55); x.quadraticCurveTo(-s * 0.25, 0, -s * 0.5, s * 0.25); x.quadraticCurveTo(-s * 0.65, -s * 0.15, -s, -s * 0.2); x.quadraticCurveTo(-s * 0.7, -s * 0.8, -s * 0.25, -s * 0.15); x.lineTo(-s * 0.18, -s * 0.5); },
		feather: function (x, s) { x.moveTo(-s * 0.7, s); x.quadraticCurveTo(-s * 0.9, -s * 0.4, s * 0.7, -s); x.quadraticCurveTo(s * 0.8, s * 0.3, -s * 0.45, s * 0.6); },
		drop: function (x, s) { x.moveTo(0, -s); x.quadraticCurveTo(s * 0.9, s * 0.2, 0, s * 0.8); x.quadraticCurveTo(-s * 0.9, s * 0.2, 0, -s); },
		fish: function (x, s) { x.moveTo(s, 0); x.quadraticCurveTo(s * 0.2, -s * 0.8, -s * 0.5, -s * 0.05); x.lineTo(-s, -s * 0.5); x.lineTo(-s, s * 0.5); x.lineTo(-s * 0.5, s * 0.05); x.quadraticCurveTo(s * 0.2, s * 0.8, s, 0); },
		spade: function (x, s) { x.moveTo(0, -s); x.bezierCurveTo(s * 1.4, 0, s * 0.7, s * 0.8, s * 0.12, s * 0.35); x.lineTo(s * 0.35, s); x.lineTo(-s * 0.35, s); x.lineTo(-s * 0.12, s * 0.35); x.bezierCurveTo(-s * 0.7, s * 0.8, -s * 1.4, 0, 0, -s); },
		moon: function (x, s) { x.arc(0, 0, s * 0.9, 0.7, TAU - 0.7); x.quadraticCurveTo(-s * 0.35, 0, Math.cos(0.7) * s * 0.9, Math.sin(0.7) * s * 0.9); },
		pixel: function (x, s) { x.rect(-s * 0.7, -s * 0.7, s * 1.4, s * 1.4); },
		dot: function (x, s) { x.arc(0, 0, s * 0.8, 0, TAU); },
		ghost: function (x, s) { x.arc(0, -s * 0.2, s * 0.75, Math.PI, 0); x.lineTo(s * 0.75, s); x.lineTo(s * 0.38, s * 0.65); x.lineTo(0, s); x.lineTo(-s * 0.38, s * 0.65); x.lineTo(-s * 0.75, s); },
		skull: function (x, s) { x.arc(0, -s * 0.2, s * 0.8, Math.PI * 0.8, Math.PI * 0.2); x.lineTo(s * 0.4, s * 0.85); x.lineTo(-s * 0.4, s * 0.85); },
		paw: function (x, s) { x.ellipse(0, s * 0.35, s * 0.6, s * 0.5, 0, 0, TAU); for (const p of [[-0.75, -0.2], [-0.28, -0.7], [0.28, -0.7], [0.75, -0.2]]) { x.moveTo(p[0] * s + s * 0.24, p[1] * s); x.arc(p[0] * s, p[1] * s, s * 0.24, 0, TAU); } },
		clover: function (x, s) { for (const p of [[-0.4, -0.4], [0.4, -0.4], [-0.4, 0.3], [0.4, 0.3]]) { x.moveTo(p[0] * s + s * 0.42, p[1] * s); x.arc(p[0] * s, p[1] * s, s * 0.42, 0, TAU); } x.rect(-s * 0.08, 0, s * 0.16, s); },
		note: function (x, s) { x.ellipse(-s * 0.3, s * 0.65, s * 0.42, s * 0.3, -0.3, 0, TAU); x.moveTo(0, s * 0.6); x.lineTo(0, -s); x.quadraticCurveTo(s * 0.2, -s * 0.5, s * 0.7, -s * 0.35); x.lineTo(s * 0.7, -s * 0.1); x.quadraticCurveTo(s * 0.3, -s * 0.25, s * 0.16, -s * 0.4); x.lineTo(s * 0.16, s * 0.6); }
	};
	const SHAPE_LINE = {
		flake: function (x, s) { for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3, c = Math.cos(a), n = Math.sin(a); x.moveTo(0, 0); x.lineTo(c * s, n * s); for (const m of [-0.5, 0.5]) { x.moveTo(c * s * 0.6, n * s * 0.6); x.lineTo(c * s * 0.6 + Math.cos(a + m) * s * 0.35, n * s * 0.6 + Math.sin(a + m) * s * 0.35); } } },
		ring: function (x, s) { x.arc(0, 0, s * 0.8, 0, TAU); }
	};
	function shapeSprite(kind, col, d) {
		d = snap(Math.max(6, Math.round(d)));
		return sizedSprite('sh' + kind + col + ':' + d, d, function (x, d) {
			const s = d * 0.42;
			x.translate(d / 2, d / 2); x.lineJoin = x.lineCap = 'round';
			x.beginPath();
			if (SHAPE_LINE[kind]) { SHAPE_LINE[kind](x, s); x.strokeStyle = col; x.lineWidth = Math.max(1, d / 10); x.stroke(); return; }
			if (kind === 'donut') {
				x.lineWidth = s * 0.75; x.strokeStyle = '#d9954a'; x.arc(0, 0, s * 0.58, 0, TAU); x.stroke();
				x.lineWidth = s * 0.5; x.strokeStyle = col; x.beginPath(); x.arc(0, 0, s * 0.58, 0, TAU); x.stroke();
				for (let i = 0; i < 6; i++) { x.fillStyle = ['#ffe14d', '#3ec7ff', '#ffffff'][i % 3]; x.fillRect(Math.cos(i * 1.05) * s * 0.58 - s * 0.08, Math.sin(i * 1.05) * s * 0.58 - s * 0.08, s * 0.18, s * 0.18); }
				return;
			}
			if (kind === 'coin') {
				x.arc(0, 0, s * 0.85, 0, TAU); x.fillStyle = '#ffd23f'; x.fill(); x.strokeStyle = '#a8700a'; x.lineWidth = Math.max(1, d / 14); x.stroke();
				x.fillStyle = '#a8700a'; x.fillRect(-s * 0.1, -s * 0.5, s * 0.2, s); return;
			}
			if (kind === 'puff') {
				const g = x.createRadialGradient(0, 0, 0, 0, 0, s); g.addColorStop(0, col + 'cc'); g.addColorStop(1, col + '00');
				x.fillStyle = g; x.arc(0, 0, s, 0, TAU); x.fill(); return;
			}
			SHAPES[kind](x, s); x.closePath(); x.fillStyle = col; x.fill();
			if (kind === 'gem') { x.strokeStyle = 'rgba(255,255,255,0.8)'; x.lineWidth = Math.max(1, d / 18); x.beginPath(); x.moveTo(-s, -s * 0.2); x.lineTo(s, -s * 0.2); x.moveTo(-s * 0.4, -s * 0.2); x.lineTo(0, s); x.lineTo(s * 0.4, -s * 0.2); x.stroke(); }
			if (kind === 'ghost' || kind === 'skull') { x.fillStyle = '#26285c'; for (const m of [-0.32, 0.32]) { x.beginPath(); x.arc(m * s, -s * 0.2, s * 0.19, 0, TAU); x.fill(); } }
			if (kind === 'fish') { x.fillStyle = '#14142a'; x.beginPath(); x.arc(s * 0.5, -s * 0.1, s * 0.1, 0, TAU); x.fill(); }
		});
	}

	/* a shape in the middle of (x, y), turned by a */
	function stamp(kind, col, x, y, d, a) {
		const spr = shapeSprite(kind, col, d), h = spr.width / 2;
		if (!a) { ctx.drawImage(spr, Math.round(x - h), Math.round(y - h)); return; }
		ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.drawImage(spr, -h, -h); ctx.restore();
	}

	/* trails: shape, colors, how it moves (rise, fall, stay, orbit, ribbon, comet), size and body points between them */
	const TRAILS = {
		5: ['heart', ['#ff5c8a', '#ff9ecf'], 'rise', 1.1, 5], 6: ['coin', ['#ffd23f'], 'rise', 1.1, 5], 7: ['star', ['#ffd23f'], 'rise', 1.2, 5],
		8: ['donut', ['#ff8fc0'], 'rise', 1.2, 5], 9: ['note', ['#3ec7ff', '#ff7ad9', '#ffe14d'], 'rise', 1.2, 5], 10: ['skull', ['#f2efe6'], 'rise', 1.2, 5]
	};
	const TRAIL_MORE = [
		['snowflakes', 'flake', ['#e6f8ff', '#9ad8ff'], 'fall', 1, 4],
		['leaves', 'leaf', ['#ff8a2a', '#e0401c', '#ffd23f', '#a8601c'], 'fall', 1.1, 5],
		['petals', 'petal', ['#ffb3d9', '#ff8fc0', '#ffe0f0'], 'fall', 1, 4],
		['sparks', 'bolt', ['#ffe94a', '#fff8c0'], 'stay', 1.6, 6],
		['bats', 'bat', ['#6c4bb8', '#3a2a5c'], 'rise', 1.7, 6],
		['gemtrail', 'gem', ['#ff2f5e', '#1fe07a', '#3f8cff', '#e6f4ff'], 'rise', 1.1, 5],
		['raindrops', 'drop', ['#5fb4ff', '#9ad8ff'], 'fall', 0.8, 3],
		['bits', 'pixel', ['#5ce065', '#ff5c8a', '#3ec7ff', '#ffe14d'], 'rise', 0.7, 3],
		['ripples', 'ring', ['#9ad8ff', '#ffffff'], 'stay', 2.6, 7],
		['ghosts', 'ghost', ['#f4f2ff', '#c8c0ff'], 'rise', 1.4, 7],
		['fishes', 'fish', ['#ff9b3d', '#3ec7ff', '#ffe14d'], 'orbit', 1.3, 7],
		['pawprints', 'paw', ['#ffd9b0', '#c8906a'], 'stay', 1.2, 6],
		['spades', 'spade', ['#1c1c2a', '#e0201c'], 'rise', 1.2, 5],
		['ribbon', '', ['#ff4a4a', '#ffb02a', '#5dff4a', '#4fd8ff', '#b16cff'], 'ribbon', 1, 1],
		['orbiters', 'dot', ['#3ec7ff', '#ff7ad9', '#ffe14d'], 'orbit', 0.7, 5],
		['smoke', 'puff', ['#8a8fa8', '#5a5f78'], 'rise', 2.4, 3],
		['feathers', 'feather', ['#ffffff', '#d6e4ff'], 'fall', 1.3, 6],
		['clovers', 'clover', ['#2f9e44', '#5ce065'], 'fall', 1.2, 5],
		['moons', 'moon', ['#fff3a8', '#c8d0ff'], 'orbit', 1.2, 8],
		['comet', 'puff', ['#ffb020', '#ff5a2a', '#fff3a8'], 'comet', 4.2, 2]
	];
	for (const [i, t] of TRAIL_MORE.entries()) TRAILS[11 + i] = t.slice(1);

	/* the trails made of shapes, along the path in SX and SY. under: the parts that lie below the body */
	function drawTrail(trail, pn, r, now, zd, gap, under) {
		const [kind, cols, how, size, every] = TRAILS[trail], base = ctx.globalAlpha;
		if (under !== (how === 'ribbon' || how === 'comet')) return;
		if (how === 'ribbon') { // stripes of color side by side, waving
			ctx.lineCap = 'butt'; ctx.lineJoin = 'round'; ctx.lineWidth = r * 0.75;
			for (let i = 0; i < cols.length; i++) { const o = (i - 2) * r * 0.7 + Math.sin(now / 260 + i * 0.5) * r * 0.25; bodyPath(pn, 1, o * 0.7, o, gap); ctx.strokeStyle = cols[i]; ctx.globalAlpha = base * 0.8; ctx.stroke(); }
			ctx.globalAlpha = base;
			return;
		}
		for (let k = pn - 1; k >= 1; k -= every) {
			const n = Math.floor(k / every), t = md(now / 1100 + n * 0.37, 1), col = cols[n % cols.length], sx = Math.sin(k * 7.3) * r, d = r * size;
			if (how === 'comet') { ctx.globalAlpha = base * (0.35 + 0.5 * (1 - k / pn)); stamp(kind, cols[(n + Math.floor(now / 120)) % cols.length], SX[k], SY[k], d * (1.5 - k / pn) * 1.1, 0); continue; }
			ctx.globalAlpha = base * Math.sin(t * Math.PI);
			if (how === 'rise') stamp(kind, col, SX[k] + sx * 0.6 + Math.sin(t * 6 + n) * r * 0.2, SY[k] - t * r * 2.6, d, kind === 'gem' || kind === 'note' ? 0 : Math.sin(t * 5 + n) * 0.4);
			else if (how === 'fall') stamp(kind, col, SX[k] + sx + Math.sin(t * 5 + n) * r * 0.5, SY[k] + (t * 3 - 1.2) * r, d, kind === 'drop' ? 0 : t * 4 + n);
			else if (how === 'stay') stamp(kind, col, SX[k] + sx * 0.4, SY[k] + Math.cos(k * 5.1) * r * 0.4, kind === 'ring' ? d * (0.3 + t) : d, kind === 'bolt' ? Math.sin(n * 3) * 0.7 : 0);
			else { const a = now / 420 + n * 2.1; ctx.globalAlpha = base; stamp(kind, col, SX[k] + Math.cos(a) * r * 1.7, SY[k] + Math.sin(a) * r * 1.7, d, kind === 'fish' ? a + Math.PI / 2 : 0); }
		}
		ctx.globalAlpha = base;
	}

	/* death bursts: shape, colors, how it flies (out, ring, spiral, in, rain, up), size and how many */
	const BURSTS = {
		4: ['heart', ['#ff5c8a', '#ff9ecf'], 'out', 1.2, 48], 5: ['coin', ['#ffd23f'], 'out', 1.2, 48], 6: ['skull', ['#f2efe6'], 'out', 1.3, 48], 7: ['star', ['#ffd23f'], 'out', 1.2, 48]
	};
	const BURST_MORE = [
		['snowburst', 'flake', ['#ffffff', '#9ad8ff'], 'out', 1.2, 48],
		['leafburst', 'leaf', ['#ff8a2a', '#e0401c', '#ffd23f'], 'rain', 1.3, 44],
		['zap', 'bolt', ['#ffe94a', '#ffffff', '#3ec7ff'], 'ring', 2, 24],
		['batburst', 'bat', ['#6c4bb8', '#2a1a4a'], 'up', 2, 30],
		['gemburst', 'gem', ['#ff2f5e', '#1fe07a', '#3f8cff', '#e6f4ff'], 'up', 1.3, 48],
		['shockwave', 'ring', ['#ffffff', '#3ec7ff', '#b16cff'], 'wave', 1, 6],
		['spiral', 'dot', ['#b16cff', '#3ec7ff', '#ffffff'], 'spiral', 0.8, 64],
		['implode', 'dot', ['#b16cff', '#1a0f4a', '#ff7ad9'], 'in', 1, 56],
		['rainbowring', 'dot', ['#ff4a4a', '#ffb02a', '#ffe94a', '#5dff4a', '#4fd8ff', '#8a6bff'], 'ring', 1.1, 60],
		['ghostburst', 'ghost', ['#f4f2ff', '#c8c0ff'], 'up', 1.8, 24],
		['goldrain', 'coin', ['#ffd23f'], 'rain', 1.2, 56],
		['donutburst', 'donut', ['#ff8fc0', '#8a5a2e', '#9ad8ff'], 'rain', 1.5, 32],
		['pillow', 'feather', ['#ffffff', '#e6ecff'], 'rain', 1.6, 48],
		['fountain', 'dot', ['#ffe94a', '#ff9b1a', '#ff3b1f'], 'up', 1.1, 60],
		['petalburst', 'petal', ['#ffb3d9', '#ff8fc0'], 'spiral', 1.2, 48],
		['paws', 'paw', ['#ffd9b0', '#c8906a', '#ffffff'], 'ring', 1.6, 20],
		['novaburst', 'star', ['#ffffff', '#ffe94a', '#ff9b3d', '#ff5c8a'], 'ring', 1.6, 56],
		['bigbang', 'puff', ['#ffffff', '#ffe94a', '#ff5cc8', '#8a5bff', '#3ec7ff'], 'out', 3.4, 64]
	];
	for (const [i, b] of BURST_MORE.entries()) BURSTS[10 + i] = b.slice(1);

	/* skins: colors along the body, points per color, ms per step when it flows, how many variants, and what is drawn over the ball.
	   Body points overlap so much that only a sliver of each shows. bead: whole balls strung along the body instead, for pictures worth seeing */
	const SKINS = {
		bee: { c: ['#ffd23f', '#1c1c1c'], w: 2 },
		coral: { c: ['#e0201c', '#e0201c', '#ffe14d', '#151515', '#151515', '#ffe14d'] },
		melon: { bead: 1, c: ['#ff4d6a'], v: 3, f: function (x, h, r, v) { x.lineWidth = r * 0.34; x.strokeStyle = '#2f9e44'; x.beginPath(); x.arc(h, h, r * 0.86, 0, TAU); x.stroke(); x.lineWidth = r * 0.12; x.strokeStyle = '#e6ffd6'; x.beginPath(); x.arc(h, h, r * 0.66, 0, TAU); x.stroke(); x.fillStyle = '#2a1014'; for (let i = 0; i < 4; i++) { const a = i * 1.57 + v; x.beginPath(); x.ellipse(h + Math.cos(a) * r * 0.35, h + Math.sin(a) * r * 0.35, r * 0.08, r * 0.13, a, 0, TAU); x.fill(); } } },
		cotton: { c: ['#ff9ecf', '#ffd1ec', '#9ad8ff', '#d1f0ff'], w: 2 },
		sunset: { c: ['#ffd23f', '#ff9b3d', '#ff6b4a', '#ff5c8a', '#b16cff', '#6c3bb8', '#b16cff', '#ff5c8a', '#ff6b4a', '#ff9b3d'], ms: 150 },
		ocean: { c: ['#0b3a6b', '#125a9c', '#2aa5ee', '#7fe3ff', '#ffffff', '#7fe3ff', '#2aa5ee', '#125a9c'], ms: 130 },
		aurora: { c: ['#123a4a', '#1f8f6a', '#35ff9e', '#7affd0', '#2ad4ff', '#8a5bff', '#4a2a8e'], ms: 170 },
		vapor: { c: ['#ff71ce', '#b967ff', '#01cdfe', '#05ffa1', '#fffb96'], w: 2, ms: 160 },
		tiger: { c: ['#ff9b2a'], v: 2, f: function (x, h, r, v) { x.fillStyle = '#1c1208'; for (const m of [-1, 1]) { x.beginPath(); x.moveTo(h - r * 0.2, h + m * r); x.quadraticCurveTo(h + r * (v ? 0.3 : -0.3), h + m * r * 0.5, h, h + m * r * 0.1); x.quadraticCurveTo(h + r * 0.1, h + m * r * 0.6, h + r * 0.3, h + m * r); x.fill(); } } },
		cow: { c: ['#fbfbf6'], v: 4, f: function (x, h, r, v) { x.fillStyle = '#1c1c1c'; for (let i = 0; i < 2; i++) { const a = v * 1.9 + i * 2.6; x.beginPath(); x.ellipse(h + Math.cos(a) * r * 0.55, h + Math.sin(a) * r * 0.55, r * 0.5, r * 0.32, a * 1.7, 0, TAU); x.fill(); } } },
		giraffe: { c: ['#ffe2a0'], v: 3, f: function (x, h, r, v) { x.fillStyle = '#b8702a'; for (let i = 0; i < 5; i++) { const a = i * 1.257 + v * 0.5; x.beginPath(); for (let j = 0; j < 5; j++) x.lineTo(h + Math.cos(a) * r * 0.62 + Math.cos(j * 1.257 + i) * r * 0.32, h + Math.sin(a) * r * 0.62 + Math.sin(j * 1.257 + i) * r * 0.32); x.fill(); } } },
		leopard: { c: ['#f0b850'], v: 4, f: function (x, h, r, v) { x.strokeStyle = '#3a2208'; x.lineWidth = r * 0.16; for (let i = 0; i < 4; i++) { const a = i * 1.6 + v * 1.1, q = r * (0.35 + (i % 2) * 0.3); x.beginPath(); x.arc(h + Math.cos(a) * q, h + Math.sin(a) * q, r * 0.2, a, a + 4.4); x.stroke(); } } },
		brick: { c: ['#b8452a'], v: 2, f: function (x, h, r, v) { x.strokeStyle = '#e8d8c8'; x.lineWidth = Math.max(1, r * 0.12); x.beginPath(); for (const y of [-0.45, 0.05, 0.55]) { x.moveTo(h - r, h + y * r); x.lineTo(h + r, h + y * r); } for (const [y, o] of [[-1, 0], [-0.45, 0.5], [0.05, 0], [0.55, 0.5]]) for (const m of [-0.7, 0.3]) { const q = h + (m + (o + v * 0.5) % 1) * r; x.moveTo(q, h + y * r); x.lineTo(q, h + (y + 0.5) * r); } x.stroke(); } },
		pizza: { bead: 1, c: ['#ffcf5a'], v: 3, f: function (x, h, r, v) { x.lineWidth = r * 0.26; x.strokeStyle = '#c8863a'; x.beginPath(); x.arc(h, h, r * 0.9, 0, TAU); x.stroke(); for (let i = 0; i < 3; i++) { const a = v * 0.8 + i * 2.1; x.fillStyle = '#c8301c'; x.beginPath(); x.arc(h + Math.cos(a) * r * 0.4, h + Math.sin(a) * r * 0.4, r * 0.22, 0, TAU); x.fill(); x.fillStyle = '#3a8a2a'; x.fillRect(h + Math.cos(a + 1) * r * 0.45, h + Math.sin(a + 1) * r * 0.45, r * 0.16, r * 0.1); } } },
		sushi: { bead: 1, c: ['#ffffff'], v: 2, f: function (x, h, r, v) { x.lineWidth = r * 0.3; x.strokeStyle = '#1a2a20'; x.beginPath(); x.arc(h, h, r * 0.88, 0, TAU); x.stroke(); x.fillStyle = v ? '#ff8a5a' : '#7ac84a'; x.beginPath(); x.arc(h, h, r * 0.36, 0, TAU); x.fill(); x.fillStyle = 'rgba(255,255,255,0.6)'; x.fillRect(h - r * 0.25, h - r * 0.08, r * 0.5, r * 0.1); } },
		sprinkles: { bead: 1, c: ['#ff8fc0'], v: 4, f: function (x, h, r, v) { for (let i = 0; i < 9; i++) { const a = v * 0.7 + i * 2.4, q = r * (0.2 + (i % 4) * 0.2); x.save(); x.translate(h + Math.cos(a) * q, h + Math.sin(a) * q); x.rotate(a * 2); x.fillStyle = ['#ffffff', '#ffe14d', '#3ec7ff', '#5ce065'][i % 4]; x.fillRect(-r * 0.14, -r * 0.05, r * 0.28, r * 0.1); x.restore(); } } },
		dice: { bead: 1, c: ['#f8f8ff'], v: 6, f: function (x, h, r, v) { x.fillStyle = v === 0 ? '#e0201c' : '#1c1c2a'; const q = r * 0.42, P = [[[0, 0]], [[-1, -1], [1, 1]], [[-1, -1], [0, 0], [1, 1]], [[-1, -1], [1, -1], [-1, 1], [1, 1]], [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]]][v]; for (const p of P) { x.beginPath(); x.arc(h + p[0] * q, h + p[1] * q, r * 0.16, 0, TAU); x.fill(); } } },
		billiards: { bead: 1, c: ['#ffd23f', '#2a5ae0', '#e0201c', '#6c3bb8', '#ff8a2a', '#1f8f4a', '#8a1a2a', '#151515'], f: function (x, h, r, v, i) { x.fillStyle = '#ffffff'; x.beginPath(); x.arc(h, h, r * 0.45, 0, TAU); x.fill(); x.fillStyle = '#151515'; x.font = '700 ' + r * 0.7 + 'px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(i + 1, h, h + r * 0.04); } },
		ladybug: { bead: 1, c: ['#e0201c'], v: 2, f: function (x, h, r, v) { x.fillStyle = '#151515'; x.fillRect(h - r, h - r * 0.07, r * 2, r * 0.14); for (const m of [-1, 1]) { x.beginPath(); x.arc(h + (v ? 0.3 : -0.3) * r, h + m * r * 0.5, r * 0.24, 0, TAU); x.fill(); } } },
		skeleton: { bead: 1, c: ['#17171f'], v: 2, f: function (x, h, r, v) { x.fillStyle = x.strokeStyle = '#f2efe6'; x.beginPath(); x.arc(h, h, r * 0.26, 0, TAU); x.fill(); if (v) { x.lineWidth = r * 0.17; x.lineCap = 'round'; for (const m of [-1, 1]) { x.beginPath(); x.moveTo(h, h + m * r * 0.2); x.quadraticCurveTo(h + r * 0.4, h + m * r * 0.5, h - r * 0.1, h + m * r * 0.85); x.stroke(); } } } },
		eyeball: { bead: 1, c: ['#ffffff'], v: 6, ms: 220, f: function (x, h, r, v) { const a = v * 1.047, px = h + Math.cos(a) * r * 0.28, py = h + Math.sin(a) * r * 0.28; x.strokeStyle = 'rgba(224,32,28,0.5)'; x.lineWidth = Math.max(1, r * 0.06); for (let i = 0; i < 5; i++) { const b = i * 1.257; x.beginPath(); x.moveTo(h + Math.cos(b) * r, h + Math.sin(b) * r); x.lineTo(h + Math.cos(b + 0.2) * r * 0.62, h + Math.sin(b + 0.2) * r * 0.62); x.stroke(); } x.fillStyle = '#2aa5ee'; x.beginPath(); x.arc(px, py, r * 0.42, 0, TAU); x.fill(); x.fillStyle = '#0a0f24'; x.beginPath(); x.arc(px, py, r * 0.2, 0, TAU); x.fill(); } },
		circuit: { c: ['#0f4a2a'], v: 6, ms: 130, f: function (x, h, r, v) { x.strokeStyle = '#c8a030'; x.lineWidth = Math.max(1, r * 0.1); x.beginPath(); for (const y of [-0.45, 0, 0.45]) { x.moveTo(h - r, h + y * r); x.lineTo(h - r * 0.2, h + y * r); x.lineTo(h + r * 0.15, h + (y + 0.22) * r); x.lineTo(h + r, h + (y + 0.22) * r); } x.stroke(); if (v < 2) { x.fillStyle = v ? '#8affb0' : '#ffffff'; for (const y of [-0.45, 0, 0.45]) { x.beginPath(); x.arc(h + (v ? 0.4 : -0.3) * r, h + (y + (v ? 0.22 : 0)) * r, r * 0.15, 0, TAU); x.fill(); } } } },
		matrix: { c: ['#030a05'], v: 6, ms: 110, f: function (x, h, r, v) { for (let c = 0; c < 4; c++) for (let j = 0; j < 5; j++) { const f = md(j - v - c * 2, 6); x.fillStyle = f === 5 ? '#e0ffe8' : 'rgba(57,255,122,' + (f / 6).toFixed(2) + ')'; x.fillRect(h + (c - 1.8) * r * 0.45, h + (j - 2.4) * r * 0.4, r * ((c + j) % 2 ? 0.28 : 0.14), r * 0.26); } } },
		disco: { c: ['#aab4c8'], v: 5, ms: 150, f: function (x, h, r, v) { const q = r / 2.5, C = ['#ffffff', '#ff9ecf', '#8a92a3', '#9ad8ff', '#5a6278', '#ffe98a']; for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) { x.fillStyle = C[(i * 3 + j * 5 + v * 2 + ((i * j) % 3)) % 6]; x.fillRect(h - r + i * q * 1.0, h - r + j * q, q * 0.9, q * 0.9); } } },
		tvstatic: { c: ['#777777'], v: 7, ms: 60, f: function (x, h, r, v) { for (let i = 0; i < 49; i++) { const g = Math.floor(md(Math.sin((i + v * 53) * 78.233) * 43758.5, 1) * 255); x.fillStyle = 'rgb(' + g + ',' + g + ',' + g + ')'; x.fillRect(h - r + (i % 7) * r * 0.29, h - r + Math.floor(i / 7) * r * 0.29, r * 0.3, r * 0.3); } } },
		plasma: { bead: 1, c: ['#2a0a4a'], v: 6, ms: 90, f: function (x, h, r, v) { x.lineWidth = r * 0.12; x.shadowBlur = r * 0.5; x.lineCap = 'round'; for (let i = 0; i < 4; i++) { const a = i * 1.57 + v * 0.7; x.strokeStyle = x.shadowColor = i % 2 ? '#ff5cf0' : '#5cc8ff'; x.beginPath(); x.moveTo(h, h); x.quadraticCurveTo(h + Math.cos(a + 0.7) * r * 0.6, h + Math.sin(a + 0.7) * r * 0.6, h + Math.cos(a) * r, h + Math.sin(a) * r); x.stroke(); } x.fillStyle = '#ffffff'; x.beginPath(); x.arc(h, h, r * 0.2, 0, TAU); x.fill(); } },
		thunder: { bead: 1, c: ['#2a3048', '#363e5c'], v: 5, ms: 170, f: function (x, h, r, v) { if (v > 1) return; x.fillStyle = v ? '#ffe94a' : '#ffffff'; x.shadowColor = '#ffe94a'; x.shadowBlur = r * 0.6; x.beginPath(); for (const p of [[0.25, -0.9], [-0.5, 0.1], [-0.05, 0.1], [-0.25, 0.9], [0.5, -0.15], [0.05, -0.15]]) x.lineTo(h + p[0] * r, h + p[1] * r); x.fill(); } },
		nuke: { bead: 1, c: ['#ffd23f', '#1c1c1c'], f: function (x, h, r, v, i) { if (i !== 0) return; x.fillStyle = '#1c1c1c'; for (let k = 0; k < 3; k++) { x.beginPath(); x.moveTo(h, h); x.arc(h, h, r * 0.8, k * 2.094 - 0.52, k * 2.094 + 0.52); x.fill(); } x.fillStyle = '#ffd23f'; x.beginPath(); x.arc(h, h, r * 0.27, 0, TAU); x.fill(); x.fillStyle = '#1c1c1c'; x.beginPath(); x.arc(h, h, r * 0.15, 0, TAU); x.fill(); } },
		chrome: { c: ['#5a6272', '#8a94a6', '#c8d0de', '#ffffff', '#dfe6f0', '#9aa4b6', '#6a7284'], ms: 90 },
		ruby: { bead: 1, c: ['#ff2f5e', '#d01848'], gem: 1 },
		emerald: { bead: 1, c: ['#1fe07a', '#12b060'], gem: 1 },
		diamond: { bead: 1, c: ['#dff4ff', '#b8e4ff', '#ffffff', '#c8ecff', '#e8dcff'], ms: 200, gem: 1 },
		obsidian: { c: ['#14101e'], v: 3, f: function (x, h, r, v) { x.strokeStyle = '#7a4ad0'; x.lineWidth = Math.max(1, r * 0.08); x.beginPath(); x.moveTo(h - r * 0.7, h - r * 0.4 + v * r * 0.2); x.lineTo(h, h + r * 0.1); x.lineTo(h + r * 0.8, h - r * 0.3); x.moveTo(h, h + r * 0.1); x.lineTo(h - r * 0.2, h + r); x.stroke(); x.fillStyle = 'rgba(255,255,255,0.25)'; x.beginPath(); x.moveTo(h - r * 0.6, h - r * 0.6); x.lineTo(h + r * 0.1, h - r * 0.8); x.lineTo(h - r * 0.3, h - r * 0.2); x.fill(); } },
		glass: { bead: 1, c: ['#ff3b5c'], v: 4, f: function (x, h, r, v) { const C = ['#ff3b5c', '#ffd23f', '#3ec7ff', '#5ce065', '#b16cff', '#ff9b3d']; for (let i = 0; i < 6; i++) { x.fillStyle = C[(i + v) % 6]; x.beginPath(); x.moveTo(h, h); x.arc(h, h, r, i * 1.047 + v * 0.3, (i + 1) * 1.047 + v * 0.3); x.fill(); x.strokeStyle = '#14142a'; x.lineWidth = Math.max(1, r * 0.1); x.closePath(); x.stroke(); } } },
		nebula: { c: ['#1a0f3a', '#2a1450', '#401a66', '#5a2070', '#401a66', '#2a1450'], v: 3, ms: 180, f: function (x, h, r, v) { const g = x.createRadialGradient(h + Math.cos(v * 2) * r * 0.4, h + Math.sin(v * 2) * r * 0.4, 0, h, h, r); g.addColorStop(0, 'rgba(255,92,200,0.85)'); g.addColorStop(0.5, 'rgba(62,140,255,0.45)'); g.addColorStop(1, 'rgba(10,5,40,0)'); x.fillStyle = g; x.fillRect(0, 0, h * 2, h * 2); x.fillStyle = '#ffffff'; for (let i = 0; i < 4; i++) x.fillRect(h + Math.cos(v + i * 1.7) * r * 0.6, h + Math.sin(v + i * 1.7) * r * 0.6, Math.max(1, r * 0.1), Math.max(1, r * 0.1)); } },
		horizon: { bead: 1, c: ['#050008'], v: 8, ms: 80, f: function (x, h, r, v) { x.lineWidth = r * 0.28; x.lineCap = 'round'; for (let i = 0; i < 2; i++) { const a = v * 0.785 + i * Math.PI; x.strokeStyle = i ? '#ff5a1a' : '#ffd27a'; x.beginPath(); x.arc(h, h, r * 0.76, a, a + 2.3); x.stroke(); } x.fillStyle = '#000000'; x.beginPath(); x.arc(h, h, r * 0.5, 0, TAU); x.fill(); } },
		supernova: { c: ['#ffffff', '#fff3a8', '#ffd23f', '#ff9b3d', '#ff5c8a', '#b16cff', '#3a1a8e', '#b16cff', '#ff5c8a', '#ff9b3d', '#ffd23f', '#fff3a8'], ms: 70, v: 2, f: function (x, h, r, v) { x.strokeStyle = 'rgba(255,255,255,0.55)'; x.lineWidth = Math.max(1, r * 0.08); for (let i = 0; i < 6; i++) { const a = i * 1.047 + v * 0.5; x.beginPath(); x.moveTo(h + Math.cos(a) * r * 0.3, h + Math.sin(a) * r * 0.3); x.lineTo(h + Math.cos(a) * r * 0.95, h + Math.sin(a) * r * 0.95); x.stroke(); } } },
		phoenix: { c: ['#ffe98a', '#ffb020', '#ff6b1a', '#e0201c', '#8a0a1a', '#e0201c', '#ff6b1a', '#ffb020'], ms: 100, f: function (x, h, r) { x.strokeStyle = 'rgba(255,240,180,0.7)'; x.lineWidth = Math.max(1, r * 0.1); for (const m of [-1, 0, 1]) { x.beginPath(); x.moveTo(h + r * 0.7, h + m * r * 0.5); x.quadraticCurveTo(h - r * 0.2, h + m * r * 0.7, h - r * 0.8, h + m * r * 0.3); x.stroke(); } } },
		royal: { bead: 1, c: ['#ffd23f', '#4a1a8e'], f: function (x, h, r, v, i) { if (i !== 1) return; x.fillStyle = '#ffd23f'; x.beginPath(); for (const p of [[-0.5, 0.35], [-0.55, -0.35], [-0.22, 0], [0, -0.5], [0.22, 0], [0.55, -0.35], [0.5, 0.35]]) x.lineTo(h + p[0] * r, h + p[1] * r); x.fill(); } },
		ouroboros: { c: ['#ffe98a', '#ffd23f', '#e0a020', '#a86a10', '#e0a020', '#ffd23f'], ms: 110, v: 2, f: function (x, h, r, v) { x.strokeStyle = 'rgba(90,50,0,0.55)'; x.lineWidth = Math.max(1, r * 0.1); for (const m of [-0.6, 0, 0.6]) for (const q of [-0.5, 0.3]) { x.beginPath(); x.arc(h + (q + v * 0.4) * r, h + m * r, r * 0.34, -1.4, 1.4); x.stroke(); } } }
	};
	const SKIN_KEYS = Object.keys(SKINS);
	for (const [i, key] of SKIN_KEYS.entries()) if (SKINS[key].ms && !SKINS[key].bead) ANIM_SKIN[27 + i] = SKINS[key].ms;

	/* the bead look of a numbered skin, if it has one */
	function beads(skin) { const o = skin > 26 && SKINS[SKIN_KEYS[skin - 27]]; return o && o.bead ? o : null; }

	/* beads along the path in SX and SY, tail first, about one ball apart: every is that in body points */
	function drawBeads(P, skin, pn, off, d, spacing, now, cw, ch) {
		const o = beads(skin), every = Math.max(1, Math.round(d * 0.92 / spacing)), h = d / 2, t = o.ms ? Math.floor(now / o.ms) : 0;
		for (let i = pn - 1; i >= 1; i--) {
			if (md(i - off, every) || SX[i] < -d || SY[i] < -d || SX[i] > cw + d || SY[i] > ch + d) continue;
			const n = Math.floor((i - off) / every), spr = skinMore(skin - 27, d, n, o.v > 1 && o.ms ? n + t : n);
			cut(P, i, SX[i], SY[i], h, function (x, y) { ctx.drawImage(spr, Math.round(x - h), Math.round(y - h)); });
		}
	}

	function skinMore(i, d, k, vk) {
		const key = SKIN_KEYS[i], o = SKINS[key], n = md(Math.floor(k / (o.w || 1)), o.c.length), base = o.c[n];
		if (o.gem) return ballSprite('gem' + base + n, d, base, function (x, d, h, r) { // cut facets
			for (let j = 0; j < 6; j++) { x.fillStyle = ['rgba(255,255,255,0.5)', 'rgba(0,0,0,0.12)', 'rgba(255,255,255,0.2)'][(j + n) % 3]; x.beginPath(); x.moveTo(h, h); x.lineTo(h + Math.cos(j * 1.047) * r, h + Math.sin(j * 1.047) * r); x.lineTo(h + Math.cos((j + 1) * 1.047) * r, h + Math.sin((j + 1) * 1.047) * r); x.fill(); }
			x.fillStyle = 'rgba(255,255,255,0.45)'; x.beginPath(); for (let j = 0; j < 6; j++) x.lineTo(h + Math.cos(j * 1.047) * r * 0.45, h + Math.sin(j * 1.047) * r * 0.45); x.fill();
		});
		if (!o.f) return segSprite(base, d);
		const v = md(vk === undefined ? k : vk, o.v || 1);
		return ballSprite('q' + key + n + '_' + v, d, base, function (x, d, h, r) { o.f(x, h, r, v, n); });
	}

	/* more hats, origin on top of the head: x forward, y down, in head units */
	const HL = '#14142a';
	function line(u, col, w, pts) { ctx.beginPath(); for (let i = 0; i < pts.length; i += 2) ctx.lineTo(pts[i] * u, pts[i + 1] * u); ctx.strokeStyle = col; ctx.lineWidth = w * u; ctx.stroke(); }
	function dome(u, y, rx, ry) { ctx.beginPath(); ctx.ellipse(0, y * u, rx * u, ry * u, 0, Math.PI, 0); ctx.closePath(); }
	function flame(u, x, y, s, now) { const f = 1 + Math.sin(now / 70 + x) * 0.15; for (const [m, c] of [[1, '#ff5a1a'], [0.6, '#ffd23f']]) { curve(u, [x, y, x - s * m, y - s * 0.6 * m, x, y - s * 2 * m * f, x + s * m, y - s * 0.6 * m, x, y]); ink(c); } }
	function puffs(u, w, col, list) { for (const line of [w * 2, 0]) for (const [x, y, r] of list) { disc(u, x, y, r); ink(col, line && HL, line); } } // fluff: balls with one outline around them all
	const HATS = {
		beanie: function (u, w) { dome(u, 2, 25, 27); ink('#e0405c', HL, w); bar(u, -27, -6, 54, 10); ink('#ff8fa8', HL, w); disc(u, 0, -28, 8); ink('#ffffff', HL, w); },
		ballcap: function (u, w) { dome(u, 3, 27, 27); ink('#2a7ae0', HL, w); curve(u, [10, -5, 48, -12, 60, 4, 36, 6, 10, 5, 10, 0, 10, -5]); ink('#1a5ab8', HL, w); disc(u, 0, -25, 4, 3); ink('#1a5ab8', HL, 2 * u); ctx.font = '700 ' + 17 * u + 'px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#ffffff'; ctx.fillText('S', -3 * u, -6 * u); },
		fez: function (u, w, now) { poly(u, [-20, 1, -15, -30, 15, -30, 20, 1]); ink('#b8202c', HL, w); const s = Math.sin(now / 300) * 4; line(u, '#ffd23f', 2.5, [0, -30, -16, -28, -20 + s, -12]); disc(u, -20 + s, -9, 3.5, 6); ink('#ffd23f'); },
		hardhat: function (u, w) { dome(u, 0, 27, 27); ink('#ffd23f', HL, w); bar(u, -5, -29, 10, 28); ink('#ffe98a', HL, 2 * u); bar(u, -32, -3, 66, 6); ink('#ffd23f', HL, w); },
		grad: function (u, w, now) { bar(u, -18, -10, 36, 12); ink('#1c1c2a', HL, w); poly(u, [-36, -16, 0, -28, 36, -16, 0, -5]); ink('#2b2b3a', HL, w); const s = Math.sin(now / 280) * 3; line(u, '#ffd23f', 2.5, [0, -16, -28, -13, -30 + s, 2]); disc(u, -30 + s, 4, 3, 5); ink('#ffd23f'); },
		santa: function (u, w, now) { const s = Math.sin(now / 320) * 3; curve(u, [-28, 0, -28, -22, -20, -32, -30, -32, -42 + s, -14, -54 + s, -20, -52 + s, -22, -34, -58, -4, -54, 24, -48, 28, 0]); ink('#e0202c', HL, w); line(u, '#a01018', 3, [-20, -32, -10, -38, 0, -38]); puffs(u, w, '#ffffff', [[-47 + s, -12, 9], [-51 + s, -8, 7], [-43 + s, -7, 7]]); puffs(u, w, '#ffffff', [[-28, 0, 8], [-17, -2, 9], [-6, -3, 9], [6, -3, 9], [17, -2, 9], [28, 0, 8]]); },
		bunny: function (u, w, now) { for (const m of [-1, 1]) { ctx.save(); ctx.translate(m * 10 * u, 0); ctx.rotate(m * 0.2 + Math.sin(now / 400 + m) * 0.08); disc(u, 0, -26, 8, 26); ink('#ffffff', HL, w); disc(u, 0, -26, 4, 18); ink('#ffb3d0'); ctx.restore(); } },
		unicorn: function (u, w, now) { poly(u, [-9, 0, 6, -54, 11, 0]); ink('#fff3c8', HL, w); for (let i = 0; i < 4; i++) line(u, blend(['#ff7ad9', '#3ec7ff', '#ffe14d'], now / 1800 + i * 0.2, 6), 4, [-7 + i * 3, -6 - i * 11, 9 - i * 1.2, -12 - i * 11]); },
		jester: function (u, w, now) { const s = Math.sin(now / 200) * 3; for (const [m, c] of [[-1, '#b16cff'], [0, '#ffd23f'], [1, '#2fe0c0']]) { curve(u, [m * 10 - 12, 0, m * 24 - 6, -34, m * 34 + s, m ? -18 : -46, m * 20 + 8, -18, m * 10 + 12, 0]); ink(c, HL, w); disc(u, m * 34 + s, m ? -16 : -46, 5); ink('#ffe98a', HL, 2 * u); } bar(u, -23, -5, 46, 8); ink('#e0201c', HL, w); },
		flowers: function (u, w) { line(u, '#2f9e44', 6, [-28, 0, 0, -6, 28, 0]); for (let i = 0; i < 5; i++) { const x = -26 + i * 13, y = -3 - (2 - Math.abs(i - 2)) * 3; ctx.fillStyle = ['#ff7ad9', '#ffe14d', '#ff5c8a', '#9ad8ff', '#ffffff'][i]; for (let j = 0; j < 5; j++) { ctx.beginPath(); ctx.arc((x + Math.cos(j * 1.257) * 5) * u, (y + Math.sin(j * 1.257) * 5) * u, 4.5 * u, 0, TAU); ctx.fill(); } disc(u, x, y, 3); ink('#c8801a'); } },
		headphones: function (u, w, now) { ctx.beginPath(); ctx.moveTo(-43 * u, 34 * u); ctx.bezierCurveTo(-46 * u, -28 * u, 56 * u, -28 * u, 53 * u, 34 * u); ctx.strokeStyle = HL; ctx.lineWidth = 12 * u; ctx.stroke(); ctx.strokeStyle = '#ff5c8a'; ctx.lineWidth = 6 * u; ctx.stroke(); for (const x of [-45, 55]) { disc(u, x, 38, 10, 18); ink('#2b2b3a', HL, w); disc(u, x, 38, 4, 10 + Math.sin(now / 120) * 1.5); ink('#ff5c8a'); } },
		astronaut: function (u, w) { ctx.globalAlpha *= 0.35; disc(u, 4, 38, 54); ink('#bfe8ff'); ctx.globalAlpha /= 0.35; ctx.beginPath(); ctx.arc(4 * u, 38 * u, 54 * u, 0, TAU); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7 * u; ctx.stroke(); ctx.strokeStyle = HL; ctx.lineWidth = 2 * u; ctx.stroke(); line(u, 'rgba(255,255,255,0.8)', 6, [26, 4, 38, 16]); line(u, '#c3cad6', 4, [-24, -8, -32, -24]); disc(u, -33, -26, 4); ink('#ff3344'); },
		samurai: function (u, w) { for (const m of [-1, 1]) { curve(u, [m * 6, -22, m * 26, -26, m * 34, -54, m * 40, -18, m * 8, -12]); ink('#ffd23f', HL, w); } dome(u, 2, 28, 27); ink('#8a1420', HL, w); poly(u, [-36, 8, -28, -4, 28, -4, 36, 8]); ink('#2b2b3a', HL, w); disc(u, 0, -14, 7); ink('#ffd23f', HL, 2 * u); },
		spartan: function (u, w) { curve(u, [-48, 20, -62, -58, 4, -58, 38, -54, 36, -28, 0, -46, -32, 14, -48, 20]); ink('#e0202c', HL, w); poly(u, [-36, 2, -20, 2, -22, 26, -28, 40, -37, 30]); ink('#d89a40', HL, w); poly(u, [3, 0, 14, 0, 12, 28, 6, 28]); ink('#d89a40', HL, w); dome(u, 7, 38, 38); ink('#d89a40', HL, w); line(u, '#ffd98a', 4, [-36, 3, 36, 3]); },
		ufo: function (u, w, now) { ctx.translate(0, (-26 + Math.sin(now / 350) * 4) * u); ctx.globalAlpha *= 0.35; poly(u, [-12, 4, 12, 4, 26, 30, -26, 30]); ink('#8affb0'); ctx.globalAlpha /= 0.35; disc(u, 0, -8, 15, 13); ink('#bff4ff', HL, w); disc(u, 0, 0, 34, 9); ink('#8a92a3', HL, w); for (let i = 0; i < 5; i++) { disc(u, -24 + i * 12, 1, 3); ink(i === Math.floor(now / 160) % 5 ? '#ffe14d' : '#ff5c8a'); } },
		sharkfin: function (u, w) { curve(u, [-26, 4, -10, -10, -16, -46, 12, -26, 24, 4]); ink('#7a8aa0', HL, w); line(u, '#55637a', 3, [-4, -8, 4, -20]); },
		duck: function (u, w, now) { ctx.translate(0, Math.sin(now / 260) * 1.5 * u); curve(u, [-26, -6, -30, -24, -12, -18, 26, -20, 20, 2, -4, 8, -26, -6]); ink('#ffd23f', HL, w); disc(u, 10, -28, 13); ink('#ffd23f', HL, w); poly(u, [20, -30, 34, -26, 21, -22]); ink('#ff8a2a', HL, 2 * u); disc(u, 13, -31, 2.5); ink(HL); },
		cactus: function (u, w) { for (const m of [-1, 1]) { line(u, HL, 15, [0, -14 - m * 3, m * 19, -14 - m * 3, m * 19, -30]); line(u, '#2f9e44', 9, [0, -14 - m * 3, m * 19, -14 - m * 3, m * 19, -30]); } disc(u, 0, -22, 11, 26); ink('#3ab850', HL, w); for (let i = 0; i < 4; i++) line(u, '#d6ffd0', 1.5, [-4 + (i % 2) * 8, -6 - i * 9, -1 + (i % 2) * 8, -9 - i * 9]); disc(u, 0, -48, 6, 4); ink('#ff7ad9', HL, 2 * u); },
		cake: function (u, w, now) { bar(u, -26, -18, 52, 20); ink('#ffd9a8', HL, w); bar(u, -26, -20, 52, 8); ink('#ff8fc0', HL, w); for (let i = 0; i < 4; i++) { disc(u, -18 + i * 12, -11, 5, 4 + (i % 2) * 3); ink('#ff8fc0'); } for (const m of [-14, 0, 14]) { bar(u, m - 2, -34, 4, 14); ink('#3ec7ff', HL, 1.5 * u); flame(u, m, -34, 4, now); } },
		bulb: function (u, w, now) { const on = Math.sin(now / 500) > -0.6; if (on) { ctx.shadowColor = '#ffe94a'; ctx.shadowBlur = 22 * u; } disc(u, 0, -30, 17, 18); ink(on ? '#fff3a0' : '#aab0c0', HL, w); ctx.shadowBlur = 0; bar(u, -8, -14, 16, 14); ink('#8a92a3', HL, w); line(u, '#c8801a', 2.5, [-6, -16, -4, -30, 0, -24, 4, -30, 6, -16]); },
		brain: function (u, w, now) { const p = 1 + Math.sin(now / 300) * 0.04; ctx.scale(p, p); for (const [x, y, r] of [[-14, -10, 14], [14, -10, 14], [-6, -20, 14], [10, -20, 13], [0, -8, 14]]) { disc(u, x, y, r); ink('#ff9ec0', HL, w); } for (const [x, y, r] of [[-12, -11, 11], [12, -11, 11], [-5, -19, 11], [8, -19, 10], [0, -9, 12]]) { disc(u, x, y, r); ink('#ff9ec0'); } line(u, '#c8507a', 2.5, [0, -30, -3, -20, 2, -12, -1, -2]); line(u, '#c8507a', 2, [-20, -12, -13, -16, -9, -9]); line(u, '#c8507a', 2, [19, -12, 12, -16, 9, -8]); },
		saw: function (u, w, now) { ctx.translate(0, -16 * u); ctx.rotate(now / 180); ctx.beginPath(); for (let i = 0; i < 24; i++) { const a = i * TAU / 24, r = (i % 2 ? 24 : 32) * u; ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r); } ctx.closePath(); ink('#c3cad6', HL, w); disc(u, 0, 0, 7); ink('#e0201c', HL, w); disc(u, 14, 0, 2.5); ink('#8a92a3'); },
		storm: function (u, w, now) { ctx.translate(Math.sin(now / 600) * 4 * u, -24 * u); if (Math.sin(now / 420) > 0.35) { poly(u, [2, 6, -8, 22, -1, 22, -6, 38, 11, 17, 3, 17, 9, 6]); ink('#ffe94a', HL, 1.5 * u); } for (const [x, y, r] of [[-20, 0, 12], [20, 0, 12], [-7, -9, 15], [10, -7, 14], [0, 3, 13]]) { disc(u, x, y, r); ink('#5a6278', HL, w); } for (const [x, y, r] of [[-20, 0, 10], [20, 0, 10], [-7, -9, 13], [10, -7, 12], [0, 3, 12]]) { disc(u, x, y, r); ink('#7a849c'); } },
		pumpkin: function (u, w, now) { bar(u, -3, -46, 7, 11); ink('#2f7a35', HL, w); for (const m of [-15, 15, 0]) { disc(u, m, -18, 16, 20); ink('#ff8a1a', HL, w); } ctx.fillStyle = blend(['#ffe94a', '#ffb020'], now / 700, 6); for (const m of [-10, 10]) { ctx.beginPath(); ctx.moveTo((m - 6) * u, -20 * u); ctx.lineTo(m * u, -29 * u); ctx.lineTo((m + 6) * u, -20 * u); ctx.fill(); } ctx.beginPath(); for (const p of [[-17, -14], [-8, -11], [-4, -14], [0, -11], [4, -14], [8, -11], [17, -14], [8, -4], [-8, -4]]) ctx.lineTo(p[0] * u, p[1] * u); ctx.fill(); },
		flameskull: function (u, w, now) { for (const m of [-16, -6, 6, 16]) flame(u, m, -14, 12, now + m * 40); disc(u, 0, -16, 18, 17); ink('#f2efe6', HL, w); bar(u, -9, -5, 18, 9); ink('#f2efe6', HL, w); for (const m of [-7, 7]) { disc(u, m, -17, 5, 6); ink('#2a0a0a'); disc(u, m, -16, 2); ink('#ff5a1a'); } for (const m of [-3, 3]) line(u, HL, 1.5, [m, -3, m, 4]); },
		laurel: function (u, w) { for (const m of [-1, 1]) for (let i = 0; i < 6; i++) { const a = 0.25 + i * 0.24; ctx.save(); ctx.translate(m * Math.cos(a) * 34 * u, (6 - Math.sin(a) * 26) * u); ctx.rotate(m * (a + 0.4)); disc(u, 0, 0, 4.5, 9); ink('#ffd23f', '#8a5a00', 1.5 * u); ctx.restore(); } },
		triplecrown: function (u, w, now) { for (let i = 0; i < 3; i++) { const s = 1 - i * 0.24, y = -i * 19 + Math.sin(now / 300 - i) * 1.5; poly(u, [-24 * s, y, -27 * s, y - 18, -12 * s, y - 9, 0, y - 23, 12 * s, y - 9, 27 * s, y - 18, 24 * s, y]); ink(['#ffd23f', '#e6ecf5', '#ffb07a'][i], '#6a4300', 2.5 * u); disc(u, 0, y - 5, 3.2); ink(['#e0201c', '#3ec7ff', '#2f9e44'][i]); } },
		burger: function (u, w) { curve(u, [-28, 2, -26, 8, 0, 8, 26, 8, 28, 2]); ink('#d9954a', HL, w); bar(u, -29, -6, 58, 9); ink('#6a3416', HL, w); poly(u, [-31, -6, -20, -2, -8, -7, 4, -2, 16, -7, 31, -4, 30, -11, -30, -11]); ink('#5ce065', HL, 1.5 * u); bar(u, -28, -14, 56, 5); ink('#ffd23f'); dome(u, -13, 29, 24); ink('#e8a85a', HL, w); for (const [x, y] of [[-14, -24], [0, -30], [13, -24], [-3, -21]]) { disc(u, x, y, 2.6, 1.6); ink('#fff3dc'); } },
		pimphat: function (u, w, now) { ctx.rotate(-0.1); ctx.save(); ctx.translate(-20 * u, -14 * u); ctx.rotate(-0.5 + Math.sin(now / 350) * 0.08); curve(u, [0, 4, -20, -20, -8, -52, 14, -24, 0, 4]); ink('#ff5cc8', HL, w); line(u, '#ffd1ec', 2.5, [0, 2, -5, -40]); ctx.restore(); curve(u, [-24, 2, -28, -40, -12, -42, 0, -32, 12, -42, 28, -40, 24, 2]); ink('#8a35e0', HL, w); poly(u, [-25, -15, 25, -15, 24, 0, -24, 0]); ink('#ffd23f', HL, 2 * u); for (let i = 0; i < 6; i++) { disc(u, -19 + i * 7.6, -9 + (i % 2) * 4, 2.6, 2); ink('#5a2e10'); } curve(u, [-58, -8, -34, 2, 0, -2, 34, 2, 58, -8, 44, 12, 0, 12, -44, 12, -58, -8]); ink('#a24cf5', HL, w); },
		football: function (u, w) {
			for (const p of [[42, 34, 62, 36, 62, 62, 20, 74], [52, 35, 52, 66], [4, 52, 30, 54, 62, 50]]) { line(u, HL, 8, p); line(u, '#c3cad6', 4, p); } // the face guard
			ctx.beginPath(); ctx.arc(4 * u, 38 * u, 52 * u, Math.PI * 0.72, Math.PI * 1.86); ctx.quadraticCurveTo(20 * u, 8 * u, -16 * u, 10 * u); ctx.quadraticCurveTo(-10 * u, 40 * u, -22 * u, 74 * u); ctx.closePath(); ink('#e0201c', HL, w);
			ctx.beginPath(); ctx.arc(4 * u, 38 * u, 47 * u, Math.PI * 1.08, Math.PI * 1.8); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7 * u; ctx.stroke();
			disc(u, -30, 42, 7); ink('#5a0a0a', HL, 2 * u);
		},
		army: function (u, w) {
			line(u, HL, 7, [-36, 10, -30, 60, 0, 82]); line(u, '#6b5a34', 4, [-36, 10, -30, 60, 0, 82]);
			dome(u, 10, 45, 44); ink('#5c6b34', HL, w);
			ctx.save(); dome(u, 10, 45, 44); ctx.clip();
			for (const [x, y, a, b, c] of [[-26, -4, 15, 8, '#3f4a22'], [8, -22, 17, 8, '#3f4a22'], [30, 0, 13, 9, '#3f4a22'], [-8, 2, 12, 6, '#8a8b5a'], [-14, -24, 9, 5, '#8a8b5a'], [22, -12, 8, 5, '#2e2716']]) { disc(u, x, y, a, b); ink(c); }
			ctx.restore();
			curve(u, [-50, 6, -30, 2, 0, 2, 34, 2, 54, 8, 50, 18, 34, 14, 0, 12, -44, 18, -50, 6]); ink('#4d5a2b', HL, w);
		},
		bow: function (u, w, now) {
			ctx.translate(-10 * u, -2 * u); ctx.rotate(-0.22 + Math.sin(now / 420) * 0.04);
			for (const m of [-1, 1]) { curve(u, [0, 0, m * 10, 24, m * 26, 26, m * 18, 14, m * 14, 2, 0, 0]); ink('#ff7ab8', HL, w); }
			for (const m of [-1, 1]) { curve(u, [0, -4, m * 20, -34, m * 40, -24, m * 48, 2, m * 34, 14, m * 18, 14, 0, -4]); ink('#ff8fc8', HL, w); curve(u, [m * 6, -4, m * 22, -18, m * 32, -12, m * 34, 2, m * 6, -4]); ink('#e0559a'); }
			disc(u, 0, -3, 9, 10); ink('#ffb3dc', HL, w);
		}
	};
	const HAT_KEYS = Object.keys(HATS);

	/* more things to carry, held out in front of the chin */
	const CARRY = {
		lollipop: function (u, w, L, now) { line(u, '#f2efe6', 5, [-6, 18, 14, -4]); ctx.translate(22 * u, -13 * u); ctx.rotate(now / 900); disc(u, 0, 0, 18); ink('#ff5c8a', L, w); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4 * u; ctx.beginPath(); for (let i = 0; i < 30; i++) ctx.lineTo(Math.cos(i * 0.42) * i * 0.5 * u, Math.sin(i * 0.42) * i * 0.5 * u); ctx.stroke(); },
		pizzaslice: function (u, w, L) { poly(u, [-8, -16, 8, 34, 34, -14]); ink('#ffcf5a', L, w); curve(u, [-12, -14, 12, -30, 38, -12, 34, -6, -8, -8]); ink('#c8863a', L, w); for (const [x, y] of [[6, -4], [18, -2], [10, 12]]) { disc(u, x, y, 5); ink('#d8301c'); } },
		laser: function (u, w, L, now) { ctx.rotate(-0.5); const c = blend(['#39ff7a', '#3ec7ff', '#ff4fd8', '#ff3344'], now / 6000, 6); ctx.shadowColor = c; ctx.shadowBlur = (16 + Math.sin(now / 60) * 4) * u; line(u, c, 10, [6, 0, 74, 0]); ctx.shadowBlur = 0; line(u, '#ffffff', 4, [6, 0, 72, 0]); bar(u, -20, -6, 26, 12); ink('#8a92a3', L, 2 * u); bar(u, -10, -6, 4, 12); ink('#2b2b3a'); },
		hammer: function (u, w, L, now) { ctx.rotate(-0.45); bar(u, -22, -4, 56, 8); ink('#6b3f1d', L, 2 * u); bar(u, 32, -20, 26, 40); ink('#aab4c8', L, w); bar(u, 38, -20, 5, 40); ink('#dfe6f0'); if (Math.sin(now / 260) > 0.3) line(u, '#5cc8ff', 3, [46, -24, 52, -34, 48, -36, 56, -48]); },
		axe: function (u, w, L) { ctx.rotate(-0.4); bar(u, -26, -4, 72, 8); ink('#7a4a22', L, 2 * u); for (const m of [-1, 1]) { curve(u, [30, m * 4, 26, m * 22, 16, m * 30, 40, m * 38, 60, m * 28, 48, m * 20, 48, m * 4]); ink('#c3cad6', L, w); } },
		guitar: function (u, w, L, now) { ctx.rotate(-0.55 + Math.sin(now / 160) * 0.05); bar(u, 10, -4, 54, 8); ink('#6b3f1d', L, 2 * u); poly(u, [62, -8, 80, -6, 80, 6, 62, 8]); ink('#2b2b3a', L, 2 * u); puffs(u, w, '#e0201c', [[-16, 0, 19], [6, 0, 14]]); bar(u, -25, -7, 4, 14); ink('#2b2b3a'); disc(u, 0, 0, 6); ink('#2b2b3a'); for (const m of [-1.8, 1.8]) line(u, '#dfe6f0', 1, [-8, m, 62, m]); },
		mic: function (u, w, L, now) { ctx.rotate(-0.4); poly(u, [-22, -5, 14, -8, 14, 8, -22, 5]); ink('#2b2b3a', L, w); disc(u, 24, 0, 14); ink('#aab4c8', L, w); line(u, '#5a6278', 2, [16, -8, 32, 8]); line(u, '#5a6278', 2, [16, 8, 32, -8]); for (let i = 0; i < 2; i++) { const f = md(now / 700 + i / 2, 1); ctx.globalAlpha = 1 - f; ctx.beginPath(); ctx.arc(28 * u, 0, (16 + f * 22) * u, -0.6, 0.6); ctx.strokeStyle = '#ff7ad9'; ctx.lineWidth = 3 * u; ctx.stroke(); } ctx.globalAlpha = 1; },
		boomerang: function (u, w, L, now) { ctx.translate(16 * u, 0); ctx.rotate(now / 140); line(u, L, 19, [-22, 14, 0, -14, 22, 14]); line(u, '#d9954a', 13, [-22, 14, 0, -14, 22, 14]); for (const m of [-1, 1]) line(u, '#e0201c', 4, [m * 10, 7, m * 18, 1]); },
		wand: function (u, w, L, now) { ctx.rotate(-0.4); bar(u, -18, -3, 54, 6); ink('#2b2b3a', L, 2 * u); bar(u, 30, -3, 8, 6); ink('#ffffff'); stamp('star', '#ffe14d', 44 * u, 0, 30 * u, now / 500); for (let i = 0; i < 4; i++) { const f = md(now / 1100 + i / 4, 1); ctx.globalAlpha = 1 - f; stamp('star', ['#ff7ad9', '#3ec7ff', '#ffffff', '#5ce065'][i], (44 + Math.cos(i * 1.7) * f * 34) * u, Math.sin(i * 1.7) * f * 34 * u, 11 * u, f * 4); } ctx.globalAlpha = 1; },
		torch: function (u, w, L, now) { poly(u, [-2, 34, 4, -4, 18, -4, 14, 34]); ink('#7a4a22', L, w); bar(u, 0, -8, 21, 8); ink('#8a92a3', L, 2 * u); flame(u, 10, -8, 15, now); },
		bat: function (u, w, L) { ctx.rotate(-0.6); curve(u, [-24, -4, 20, -5, 58, -12, 72, 0, 58, 12, 20, 5, -24, 4]); ink('#e0a94a', L, w); bar(u, -20, -4, 18, 8); ink('#2b2b3a'); disc(u, -25, 0, 5, 7); ink('#c8803a', L, 2 * u); },
		shuriken: function (u, w, L, now) { ctx.translate(18 * u, 0); ctx.rotate(now / 90); ctx.beginPath(); for (let i = 0; i < 8; i++) { const a = i * TAU / 8, r = (i % 2 ? 8 : 27) * u; ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r); } ctx.closePath(); ink('#5a6278', L, w); disc(u, 0, 0, 4); ink('#dfe6f0', L, 2 * u); },
		scythe: function (u, w, L) { ctx.rotate(-0.25); line(u, L, 10, [0, 44, 10, -44]); line(u, '#6b3f1d', 6, [0, 44, 10, -44]); curve(u, [4, -46, 40, -58, 62, -18, 38, -40, 8, -34]); ink('#c3cad6', L, w); },
		banana: function (u, w, L) { curve(u, [-12, -16, 2, 26, 44, 8, 40, 26, 14, 28, -20, 24, -20, -12]); ink('#ffe14d', L, w); bar(u, -20, -20, 8, 8); ink('#6b4a1d', L, 2 * u); },
		coffee: function (u, w, L, now) { ctx.beginPath(); ctx.arc(26 * u, 4 * u, 8 * u, -1.5, 1.5); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5 * u; ctx.stroke(); poly(u, [-6, -12, 28, -12, 25, 20, -3, 20]); ink('#ffffff', L, w); disc(u, 11, -12, 17, 4); ink('#6b3f1d', L, 2 * u); for (let i = 0; i < 3; i++) { const f = md(now / 1700 + i / 3, 1); ctx.globalAlpha = (1 - f) * 0.7; disc(u, 4 + i * 7 + Math.sin(f * 6 + i) * 4, -18 - f * 28, 3 + f * 4); ink('#ffffff'); } ctx.globalAlpha = 1; },
		icecream: function (u, w, L) { poly(u, [-4, 0, 28, 0, 12, 38]); ink('#e0a94a', L, w); line(u, '#a8702a', 1.5, [4, 2, 17, 26]); line(u, '#a8702a', 1.5, [20, 2, 7, 26]); disc(u, 3, -6, 12); ink('#ff9ecf', L, w); disc(u, 22, -6, 12); ink('#b6ffe6', L, w); disc(u, 12, -20, 13); ink('#fff3dc', L, w); disc(u, 12, -34, 5); ink('#e0201c', L, 2 * u); },
		lantern: function (u, w, L, now) { ctx.rotate(Math.sin(now / 420) * 0.15); line(u, '#8a92a3', 3, [2, -10, 12, -24, 22, -10]); ctx.shadowColor = '#ffb020'; ctx.shadowBlur = (20 + Math.sin(now / 90) * 6) * u; bar(u, 0, -8, 24, 30); ink('#ffe98a', L, w); ctx.shadowBlur = 0; flame(u, 12, 18, 7, now); bar(u, -3, -12, 30, 6); ink('#5a3a1a', L, 2 * u); bar(u, -3, 20, 30, 6); ink('#5a3a1a', L, 2 * u); },
		crystalball: function (u, w, L, now) { poly(u, [-6, 28, 0, 16, 24, 16, 30, 28]); ink('#6b3f1d', L, w); ctx.shadowColor = '#b16cff'; ctx.shadowBlur = 16 * u; disc(u, 12, -2, 21); ink(blend(['#5a2ab8', '#b16cff', '#2a6ae0'], now / 4000, 6), L, w); ctx.shadowBlur = 0; for (let i = 0; i < 3; i++) { const a = now / 900 + i * 2.1; disc(u, 12 + Math.cos(a) * 10, -2 + Math.sin(a) * 9, 3); ink('#ffffff'); } disc(u, 4, -11, 5, 3); ink('rgba(255,255,255,0.7)'); },
		chainsaw: function (u, w, L, now) { ctx.translate(Math.sin(now / 18) * 1.2 * u, Math.cos(now / 23) * 1.2 * u); bar(u, 20, -8, 54, 14); ink('#c3cad6', L, w); ctx.setLineDash([5 * u, 4 * u]); ctx.lineDashOffset = -now / 12 * u; ctx.beginPath(); ctx.rect(20 * u, -8 * u, 54 * u, 14 * u); ctx.strokeStyle = '#2b2b3a'; ctx.lineWidth = 5 * u; ctx.stroke(); ctx.setLineDash(EMPTY); bar(u, -16, -14, 38, 28); ink('#ff6b1a', L, w); line(u, '#2b2b3a', 6, [-10, -14, 0, -24, 14, -14]); },
		rocket: function (u, w, L, now) { ctx.rotate(-0.35); ctx.save(); ctx.translate(-14 * u, 0); ctx.rotate(-Math.PI / 2); flame(u, 0, 0, 9, now); ctx.restore(); for (const m of [-1, 1]) { poly(u, [-14, m * 6, -20, m * 20, 4, m * 10]); ink('#e0201c', L, 2 * u); } curve(u, [-14, -10, 20, -18, 50, 0, 20, 18, -14, 10]); ink('#f4f6fb', L, w); curve(u, [32, -10, 44, -6, 50, 0, 44, 6, 32, 10]); ink('#e0201c', L, 2 * u); disc(u, 14, 0, 6); ink('#3ec7ff', L, 2 * u); },
		spraycan: function (u, w, L, now) { bar(u, -4, -8, 24, 38); ink('#ff4fd8', L, w); bar(u, -4, 4, 24, 12); ink('#39ff7a'); bar(u, 2, -18, 12, 10); ink('#dfe6f0', L, 2 * u); for (let i = 0; i < 6; i++) { const f = md(now / 600 + i / 6, 1); ctx.globalAlpha = 1 - f; disc(u, 16 + f * 38, -14 + Math.sin(i * 2.3) * f * 14, 2 + f * 5); ink(blend(['#39ff7a', '#ff4fd8', '#3ec7ff'], now / 2400, 6)); } ctx.globalAlpha = 1; },
		trophy: function (u, w, L, now) { for (const m of [-1, 1]) { ctx.beginPath(); ctx.arc((14 + m * 17) * u, -10 * u, 9 * u, 0, TAU); ctx.strokeStyle = '#e0a020'; ctx.lineWidth = 4 * u; ctx.stroke(); } curve(u, [-4, -24, -4, 10, 14, 10, 32, 10, 32, -24]); ink('#ffd23f', L, w); bar(u, 10, 8, 8, 12); ink('#e0a020', L, 2 * u); bar(u, 0, 18, 28, 8); ink('#6b3f1d', L, 2 * u); const g = md(now / 1600, 1); if (g < 0.5) { ctx.globalAlpha = Math.sin(g * TAU); stamp('star', '#ffffff', 5 * u, -14 * u, 18 * u, 0); ctx.globalAlpha = 1; } },
		flag: function (u, w, L, now) { line(u, L, 8, [0, 34, 0, -44]); line(u, '#c3cad6', 4, [0, 34, 0, -44]); for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) { const y = Math.sin(now / 160 - i * 0.7) * 3; bar(u, 3 + i * 8, -44 + j * 8 + y, 8.5, 8.5); ink((i + j) % 2 ? '#151515' : '#ffffff'); } },
		excalibur: function (u, w, L, now) { ctx.rotate(-0.5); ctx.shadowColor = '#ffe98a'; ctx.shadowBlur = (16 + Math.sin(now / 200) * 8) * u; poly(u, [4, -7, 68, -5, 82, 0, 68, 5, 4, 7]); ink('#f4f8ff', L, 2 * u); ctx.shadowBlur = 0; line(u, '#9ad8ff', 2, [8, 0, 70, 0]); bar(u, 0, -18, 7, 36); ink('#ffd23f', L, 2 * u); bar(u, -20, -4, 20, 8); ink('#2a5ae0', L, 2 * u); disc(u, -23, 0, 6); ink('#e0201c', L, 2 * u); },
		yoyo: function (u, w, L, now) { const y = Math.abs(Math.sin(now / 420)) * 40; line(u, '#ffffff', 2, [10, -14, 10, y]); ctx.translate(10 * u, y * u); ctx.rotate(now / 120); disc(u, 0, 0, 13); ink('#ff3b5c', L, w); disc(u, 0, 0, 6); ink('#ffe14d', L, 2 * u); disc(u, 0, -9, 2.5); ink('#ffffff'); },
		balloon: function (u, w, L, now) { const s = Math.sin(now / 500) * 5; ctx.beginPath(); ctx.moveTo(0, 14 * u); ctx.quadraticCurveTo((10 - s) * u, -8 * u, (16 + s) * u, -24 * u); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2 * u; ctx.stroke(); disc(u, 16 + s, -42, 17, 20); ink('#ff3b5c', L, w); disc(u, 10 + s, -49, 4, 6); ink('rgba(255,255,255,0.6)'); poly(u, [12 + s, -20, 20 + s, -20, 16 + s, -25]); ink('#ff3b5c', L, 1.5 * u); },
		ak47: function (u, w, L) { ctx.translate(-4 * u, 0); poly(u, [-34, -8, -6, -8, -6, 3, -32, 14]); ink('#a8602a', L, w); poly(u, [0, 4, 10, 4, 5, 24, -6, 24]); ink('#a8602a', L, w); curve(u, [18, 4, 19, 24, 34, 36, 40, 34, 45, 28, 34, 20, 33, 4]); ink('#5a6278', L, w); line(u, '#8a92a3', 2, [26, 12, 30, 21, 36, 28]); bar(u, 58, -8, 34, 5); ink('#5a6278', L, w); poly(u, [80, -8, 82, -19, 86, -19, 87, -8]); ink('#5a6278', L, 2 * u); bar(u, -8, -10, 48, 14); ink('#5a6278', L, w); bar(u, -4, -15, 40, 6); ink('#8a92a3', L, 2 * u); bar(u, 40, -13, 26, 7); ink('#c87a3a', L, 2 * u); bar(u, 38, -6, 28, 9); ink('#a8602a', L, w); },
		noodles: function (u, w, L, now) { for (const m of [-1, 1]) { const p = []; for (let i = 0; i < 13; i++) p.push(m * (42 + i * 4.2 + Math.cos(now / 130 - i * 0.55) * i * 0.6), 14 - i * 2.6 + Math.sin(now / 130 - i * 0.55 + m) * (3 + i * 1.1)); line(u, L, 14, p); line(u, '#ffcf33', 8, p); const x = p[24], y = p[25], a = Math.atan2(y - p[21], x - p[20]); ctx.save(); ctx.translate(x * u, y * u); ctx.rotate(a); puffs(u, w, '#ffffff', [[5, 0, 9], [16, -7, 4.5], [18, 0, 4.5], [16, 7, 4.5], [4, -m * 11, 4.5]]); ctx.restore(); } },
		shades: function (u, w, L) { poly(u, [-47, -31, 45, -31, 45, -24, 41, -24, 41, -13, 37, -13, 37, -8, 13, -8, 13, -13, 9, -13, 9, -22, 1, -22, 1, -13, -3, -13, -3, -8, -27, -8, -27, -13, -31, -13, -31, -24, -47, -24]); ink('#101018', '#000000', 2 * u); for (const x of [-26, 14]) for (const [a, b] of [[0, 0], [4, 4], [8, 8], [8, 0], [12, 4]]) { bar(u, x + a, -26 + b, 4, 4); ink('#ffffff'); } },
		candycane: function (u, w, L) { ctx.translate(34 * u, 18 * u); ctx.rotate(-0.2); ctx.lineCap = 'butt'; for (const [c, t] of [[L, 17], ['#ffffff', 11], ['#e0201c', 11]]) { const e = c === L ? 3 : 0; if (c === '#e0201c') ctx.setLineDash([7 * u, 7 * u]); ctx.beginPath(); ctx.moveTo((-4 - e) * u, 0); ctx.lineTo(42 * u, 0); ctx.arc(42 * u, -16 * u, 16 * u, Math.PI / 2, -Math.PI / 2, true); ctx.lineTo((36 - e) * u, -32 * u); ctx.strokeStyle = c; ctx.lineWidth = t * u; ctx.stroke(); } ctx.setLineDash(EMPTY); },
		eyepatch: function (u, w, L) { line(u, L, 4, [-46, -30, 12, -22]); line(u, L, 4, [32, -26, 42, -32]); curve(u, [6, -26, 22, -34, 37, -26, 39, -6, 23, -3, 5, -6, 6, -26]); ink('#1c1c28', L, w); line(u, '#5a5a70', 2, [13, -22, 21, -25]); },
		monocle: function (u, w, L, now) { const s = Math.sin(now / 380) * 3; ctx.beginPath(); ctx.moveTo(8 * u, -8 * u); ctx.quadraticCurveTo((-6 + s) * u, 26 * u, -30 * u, 34 * u); ctx.strokeStyle = '#c8901c'; ctx.lineWidth = 2.5 * u; ctx.stroke(); disc(u, 22, -19, 18); ink('rgba(200, 235, 255, 0.35)', '#8a5a00', 7 * u); disc(u, 22, -19, 18); ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 4 * u; ctx.stroke(); line(u, 'rgba(255,255,255,0.9)', 3, [13, -22, 21, -30]); },
		mustache: function (u, w, L) { ctx.scale(0.8, 0.9); for (const m of [-1, 1]) { ctx.beginPath(); ctx.moveTo(22 * u, 0); ctx.bezierCurveTo((22 + m * 8) * u, -10 * u, (22 + m * 20) * u, -4 * u, (22 + m * 26) * u, 4 * u); ctx.bezierCurveTo((22 + m * 32) * u, 10 * u, (22 + m * 42) * u, 2 * u, (22 + m * 34) * u, -8 * u); ctx.bezierCurveTo((22 + m * 52) * u, -4 * u, (22 + m * 44) * u, 20 * u, (22 + m * 26) * u, 16 * u); ctx.bezierCurveTo((22 + m * 12) * u, 14 * u, (22 + m * 4) * u, 8 * u, 22 * u, 8 * u); ctx.closePath(); ink('#3a2010', L, 2 * u); } },
		glasses: function (u, w, L) { line(u, L, 5, [-46, -26, -26, -21]); line(u, L, 5, [2, -20, 8, -20]); for (const x of [-12, 22]) { ctx.beginPath(); ctx.roundRect((x - 15) * u, -33 * u, 30 * u, 27 * u, 9 * u); ink('rgba(200, 235, 255, 0.3)', L, 5 * u); line(u, 'rgba(255,255,255,0.85)', 2.5, [x - 8, -20, x - 1, -28]); } },
		lips: function (u, w, L, now) { const k = 1 + Math.max(0, Math.sin(now / 300)) * 0.07; ctx.translate(6 * u, 13 * u); ctx.scale(k, k); curve(u, [-44, 0, -36, -27, -13, -27, -4, -27, 0, -20, 4, -27, 13, -27, 36, -27, 44, 0, 34, 29, 0, 29, -34, 29, -44, 0]); ink('#e8112d', L, w); curve(u, [-34, 0, -14, -7, 0, -1, 14, -7, 34, 0, 14, 6, 0, 5, -14, 6, -34, 0]); ink('#5c0010'); ctx.lineCap = 'round'; line(u, 'rgba(255,255,255,0.75)', 4, [-24, -16, -13, -20]); line(u, 'rgba(255,255,255,0.6)', 4, [-12, 18, 8, 19]); }
	};
	const CARRY_KEYS = Object.keys(CARRY), WORN = { noodles: 1, shades: 1, candycane: 1, eyepatch: 1, monocle: 1, mustache: 1, glasses: 1, lips: 1 };

	/* ---------- pictures of the looks for the picker, drawn by the same code as the arena and just as alive ---------- */

	const ICON = 144;
	function drawIcon(card, now) {
		const game = ctx, { slot, i } = card, u = ICON / 112, paint = slot === 'paint' ? i : 0;
		ctx = card.ctx;
		ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
		ctx.clearRect(0, 0, ICON, ICON);
		headBudget = 4;
		const tint = paint ? paintAt(paint, now, 0, 2) : color, face = headSprite(tint, 1) || card.face;
		card.face = face;
		if (slot === 'burst') {
			if (!i) drawIconSnake(0, 0, 0, now, u, face); // plain: nothing special happens
			else {
				if (!card.parts || now - card.t0 > 1400) { card.t0 = card.parts ? now : now - i * 290 % 1200; card.parts = burstParts(0, 0, color, i, card.t0, 0.5); }
				for (const p of card.parts) if (now - p.t0 < p.life) drawPart(p, now - p.t0, ICON / 2, ICON / 2, 0.24 * u, 0.62 * u);
			}
		} else if (slot === 'hat' || slot === 'item') {
			const arms = slot === 'item' && (i === 4 || CARRY_KEYS[i - 19] === 'noodles'), size = (slot === 'hat' ? 64 : arms ? 48 : 54) * u;
			ctx.translate((slot === 'hat' || arms ? 56 : 36) * u, (slot === 'hat' ? 76 : 58) * u);
			if (face) ctx.drawImage(face, -size / 2, -size / 2, size, size);
			if (i) { if (slot === 'hat') drawHat(i, size, now); else drawItem(i, size, now); }
		} else drawIconSnake(slot === 'skin' ? i : 0, slot === 'trail' ? i : 0, paint, now, u, face);
		ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
		ctx = game;
	}

	/* a short snake wriggling on the spot */
	function drawIconSnake(skin, trail, paint, now, u, face) {
		const pn = 26, r = (trail ? 14 : 11) * u, long = trail ? 2.7 : 3.2, d = Math.round(r * 2), h = d / 2;
		for (let k = 0; k < pn; k++) { SX[k] = (trail ? 84 : 91) * u - k * long * u; SY[k] = (60 + Math.sin(k * 0.3 + now / 420) * 9 * Math.min(1, 0.35 + k / 12)) * u; }
		if (trail === 2) { ctx.lineCap = ctx.lineJoin = 'round'; bodyPath(pn, 1, 0, 0, 1e9); ctx.strokeStyle = color + '40'; ctx.lineWidth = r * 2 + 14 * u; ctx.stroke(); }
		if (TRAILS[trail]) drawTrail(trail, pn, r, now, u, 1e9, true);
		for (let k = pn - 1; k >= 1; k--) {
			const col = paint ? paintAt(paint, now, k) : color;
			ctx.drawImage(skin ? skinSprite(skin, col, d, k + (ANIM_SKIN[skin] ? Math.floor(now / ANIM_SKIN[skin]) : 0)) : segSprite(col, d), Math.round(SX[k] - h), Math.round(SY[k] - h));
		}
		if (beads(skin)) drawBeads(null, skin, pn, 0, d, long * 1.1 * u, now, ICON, ICON);
		if (trail) drawOldTrail(trail, pn, r, now, u);
		if (TRAILS[trail]) drawTrail(trail, pn, r, now, u, 1e9, false);
		if (face) ctx.drawImage(face, SX[0] - r * 1.7, SY[0] - r * 1.7, r * 3.4, r * 3.4);
	}

	/* a canvas for one look; seeCards keeps the ones in sight moving */
	const cards = new Map(), inSight = new Set();
	const sight = new IntersectionObserver(function (list) { for (const e of list) if (e.isIntersecting) inSight.add(e.target); else inSight.delete(e.target); });
	function lookIcon(slot, i) {
		const c = document.createElement('canvas');
		c.width = c.height = ICON;
		cards.set(c, { slot: slot, i: i, ctx: c.getContext('2d') });
		sight.observe(c);
		return c;
	}
	function dropCards() { sight.disconnect(); cards.clear(); inSight.clear(); }

	let cardsAt = 0;
	function seeCards(now) {
		if ($('profile').hidden || now - cardsAt < 30) return;
		cardsAt = now;
		for (const c of inSight) {
			const card = cards.get(c);
			if (!card || (card.still && calm.matches && card.face)) continue;
			drawIcon(card, calm.matches ? 600 : now);
			card.still = true;
		}
	}

	/* a hue in degrees as #rrggbb, in steps so sprites get reused */
	function hue(h) {
		h = md(Math.round(h / 12) * 12, 360);
		const f = function (n) { const k = (n + h / 30) % 12; return Math.round(255 * (0.58 - 0.42 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
		return '#' + f(0) + f(8) + f(4);
	}

	/* on LSD: the last frame bleeds into this one, slowly swelling, under slow washes of color. Smooth on purpose, nothing flashes */
	const echo = document.createElement('canvas'), calm = window.matchMedia('(prefers-reduced-motion: reduce)');
	let tripAmt = 0;
	function drawTrip(on, now, fdt, cw, ch) {
		tripAmt += ((on ? 1 : 0) - tripAmt) * (1 - Math.exp(-fdt / 500));
		if (tripAmt < 0.02) { tripAmt = 0; return; }
		const x = echo.getContext('2d', { alpha: false });
		if (!calm.matches) {
			if (echo.width !== cw || echo.height !== ch) { echo.width = cw; echo.height = ch; x.drawImage(cv, 0, 0); }
			const z = 1.025 + Math.sin(now / 900) * 0.012;
			ctx.globalAlpha = 0.5 * tripAmt;
			ctx.drawImage(echo, cw / 2 - cw * z / 2, ch / 2 - ch * z / 2, cw * z, ch * z);
		}
		ctx.globalAlpha = 0.3 * tripAmt;
		ctx.globalCompositeOperation = 'overlay';
		for (let i = 0; i < 3; i++) {
			const a = now / 1700 + i * 2.1, px = cw / 2 + Math.cos(a) * cw * 0.35, py = ch / 2 + Math.sin(a * 1.3) * ch * 0.35, R = Math.max(cw, ch) * 0.6;
			const g = ctx.createRadialGradient(px, py, 0, px, py, R), c = hue(now / 14 + i * 120);
			g.addColorStop(0, c); g.addColorStop(1, c + '00');
			ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);
		}
		ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
		if (!calm.matches) x.drawImage(cv, 0, 0);
	}

	/* BYTE's hat, drawn in the head's own frame (up is -y) */
	function drawHat(hat, size, now) {
		const u = size / 100;
		ctx.save();
		ctx.translate(-6 * u, -40 * u);
		ctx.lineJoin = 'round';
		if (hat === 1) { // party hat
			ctx.rotate(-0.25);
			ctx.fillStyle = '#ff5c8a'; ctx.strokeStyle = '#26285c'; ctx.lineWidth = 3 * u;
			ctx.beginPath(); ctx.moveTo(-16 * u, 0); ctx.lineTo(0, -40 * u); ctx.lineTo(16 * u, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
			ctx.fillStyle = '#ffe14d';
			ctx.beginPath(); ctx.moveTo(-8 * u, -20 * u); ctx.lineTo(8 * u, -20 * u); ctx.lineTo(10.5 * u, -14 * u); ctx.lineTo(-10.5 * u, -14 * u); ctx.closePath(); ctx.fill();
			ctx.beginPath(); ctx.arc(0, -42 * u, 6 * u, 0, Math.PI * 2); ctx.fillStyle = '#3ec7ff'; ctx.fill(); ctx.stroke();
		} else if (hat === 2) { // crown
			ctx.fillStyle = '#ffd23f'; ctx.strokeStyle = '#8a5a00'; ctx.lineWidth = 3 * u;
			ctx.beginPath(); ctx.moveTo(-22 * u, 0); ctx.lineTo(-24 * u, -24 * u); ctx.lineTo(-11 * u, -12 * u); ctx.lineTo(0, -30 * u); ctx.lineTo(11 * u, -12 * u); ctx.lineTo(24 * u, -24 * u); ctx.lineTo(22 * u, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
			ctx.fillStyle = '#ff5c8a'; ctx.beginPath(); ctx.arc(0, -8 * u, 4 * u, 0, Math.PI * 2); ctx.fill();
		} else if (hat === 3) { // halo
			ctx.translate(0, -16 * u + Math.sin(now / 300) * 2 * u);
			ctx.strokeStyle = '#fff3a8'; ctx.lineWidth = 5 * u; ctx.shadowColor = '#ffd23f'; ctx.shadowBlur = 10 * u;
			ctx.beginPath(); ctx.ellipse(0, 0, 26 * u, 8 * u, 0, 0, Math.PI * 2); ctx.stroke();
		} else if (hat === 4) { // top hat
			ctx.fillStyle = '#14142a'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3 * u;
			ctx.fillRect(-30 * u, -4 * u, 60 * u, 7 * u); ctx.strokeRect(-30 * u, -4 * u, 60 * u, 7 * u);
			ctx.fillRect(-18 * u, -40 * u, 36 * u, 37 * u); ctx.strokeRect(-18 * u, -40 * u, 36 * u, 37 * u);
			ctx.fillStyle = '#ff5c8a'; ctx.fillRect(-18 * u, -12 * u, 36 * u, 7 * u);
		} else if (hat === 5) { // devil horns
			for (const m of [-1, 1]) { curve(u, [m * 6, 4, m * 24, -6, m * 28, -40, m * 46, -10, m * 28, 10, m * 16, 10, m * 6, 4]); ink('#f03426', '#3a0004', 3 * u); }
		} else if (hat === 6) { // viking helmet
			ctx.fillStyle = '#f2efe6'; ctx.strokeStyle = '#26285c'; ctx.lineWidth = 3 * u;
			for (const m of [-1, 1]) { ctx.beginPath(); ctx.moveTo(m * 20 * u, -6 * u); ctx.quadraticCurveTo(m * 42 * u, -8 * u, m * 40 * u, -36 * u); ctx.quadraticCurveTo(m * 32 * u, -18 * u, m * 18 * u, -16 * u); ctx.closePath(); ctx.fill(); ctx.stroke(); }
			ctx.fillStyle = '#9aa3ad'; ctx.beginPath(); ctx.arc(0, 2 * u, 24 * u, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
			ctx.fillStyle = '#c8901c'; ctx.fillRect(-24 * u, -2 * u, 48 * u, 6 * u);
		} else if (hat === 7) { // propeller cap, the blades spin
			ctx.fillStyle = '#3ec7ff'; ctx.strokeStyle = '#26285c'; ctx.lineWidth = 3 * u;
			ctx.beginPath(); ctx.arc(0, 2 * u, 22 * u, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
			ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.arc(0, 2 * u, 22 * u, Math.PI, Math.PI * 1.33); ctx.lineTo(0, 2 * u); ctx.closePath(); ctx.fill();
			ctx.beginPath(); ctx.moveTo(0, -20 * u); ctx.lineTo(0, -28 * u); ctx.stroke();
			const w = Math.cos(now / 40) * 22 * u;
			ctx.fillStyle = '#ff5c8a'; ctx.beginPath(); ctx.ellipse(0, -29 * u, Math.abs(w) + 2 * u, 4 * u, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
		} else if (hat === 8) { // cowboy hat
			curve(u, [-22, 2, -28, -38, -12, -38, 0, -26, 12, -38, 28, -38, 22, 2]); ink('#b87a3e', '#3a2410', 3 * u);
			poly(u, [-23, -12, 23, -12, 22, 0, -22, 0]); ink('#5a2e10');
			curve(u, [-52, -16, -34, 0, 0, -2, 34, 0, 52, -16, 42, 11, 0, 11, -42, 11, -52, -16]); ink('#cc8c4a', '#3a2410', 3 * u);
		} else if (hat >= 10) {
			drawHat2(hat, u, now);
		} else if (hat === 9) { // cat ears: black with pink insides, a little twitch now and then
			const tw = Math.sin(now / 120) > 0.92 ? 0.18 : 0;
			ctx.lineWidth = 3 * u; ctx.strokeStyle = '#0a0a14';
			for (const m of [-1, 1]) {
				ctx.save(); ctx.translate(m * 20 * u, 6 * u); ctx.rotate(m * (0.22 + (m > 0 ? tw : 0)));
				ctx.fillStyle = '#1c1c2a'; ctx.beginPath(); ctx.moveTo(-16 * u, 0); ctx.lineTo(0, -38 * u); ctx.lineTo(16 * u, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
				ctx.fillStyle = '#ff9ecf'; ctx.beginPath(); ctx.moveTo(-8 * u, -4 * u); ctx.lineTo(0, -26 * u); ctx.lineTo(8 * u, -4 * u); ctx.closePath(); ctx.fill();
				ctx.restore();
			}
		}
		ctx.restore();
	}

	/* a cop's hat with a flashing light on top, in the head's own frame (up is -y) */
	function drawSiren(size, now) {
		const u = size / 100, on = Math.floor(now / 180) % 2;
		ctx.save();
		ctx.translate(-6 * u, -38 * u);
		ctx.lineJoin = 'round'; ctx.lineWidth = 3 * u; ctx.strokeStyle = '#0a0c1e';
		ctx.fillStyle = '#1c2a6b'; // crown of the cap
		ctx.beginPath(); ctx.moveTo(-24 * u, 0); ctx.lineTo(-28 * u, -18 * u); ctx.quadraticCurveTo(0, -30 * u, 28 * u, -18 * u); ctx.lineTo(24 * u, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
		ctx.fillStyle = '#0a0c1e'; // band and brim
		ctx.fillRect(-25 * u, -6 * u, 50 * u, 7 * u);
		ctx.beginPath(); ctx.ellipse(10 * u, 3 * u, 22 * u, 5 * u, 0, 0, Math.PI * 2); ctx.fill();
		ctx.fillStyle = '#ffd23f'; // badge
		ctx.beginPath(); ctx.moveTo(0, -20 * u); ctx.lineTo(6 * u, -14 * u); ctx.lineTo(4 * u, -7 * u); ctx.lineTo(-4 * u, -7 * u); ctx.lineTo(-6 * u, -14 * u); ctx.closePath(); ctx.fill();
		ctx.shadowBlur = 30 * u; // the light
		ctx.shadowColor = ctx.fillStyle = on ? '#ff3344' : '#3377ff';
		ctx.beginPath(); ctx.arc(0, -27 * u, 7 * u, Math.PI, 0); ctx.fill();
		ctx.restore();
	}

	/* the train's conductor cap: a tall flat top, a gold band and a badge, in the head's own frame (up is -y) */
	function drawConductor(size) {
		const u = size / 100, L = '#0a0c1e', w = 3 * u;
		ctx.save();
		ctx.translate(-6 * u, -36 * u);
		ctx.lineJoin = 'round';
		poly(u, [-25, 0, -23, -30, 23, -30, 25, 0]); ink('#22346e', L, w);
		disc(u, 0, -30, 24, 6); ink('#3a51a0', L, w); // the flat top
		bar(u, -26, -11, 52, 10); ink('#ffd23f', '#8a5a00', 1.5 * u);
		disc(u, 16, 2, 25, 5.5); ink('#14162c', L, w); // the peak, out in front
		disc(u, 0, -16, 8.5); ink('#ffe98a', '#8a5a00', 2 * u);
		poly(u, [-4, -15, -4, -20, -1, -20, -1, -17, 5, -17, 5, -12, -4, -12]); ink('#8a5a00'); // a little engine on it
		ctx.restore();
	}

	/* the ninja's red headband with its knot fluttering behind, in the head's own frame */
	function drawHeadband(size, now) {
		const u = size / 100, w = Math.sin(now / 110) * 5 * u;
		ctx.fillStyle = '#e0201c'; ctx.strokeStyle = '#26060a'; ctx.lineWidth = 2.5 * u; ctx.lineJoin = 'round';
		for (const k of [0, 1]) {
			ctx.beginPath(); ctx.moveTo(-40 * u, -26 * u); ctx.quadraticCurveTo(-56 * u, (-34 + k * 14) * u + w, -74 * u, (-32 + k * 18) * u - w); ctx.lineTo(-70 * u, (-23 + k * 18) * u - w); ctx.closePath(); ctx.fill(); ctx.stroke();
		}
		ctx.beginPath(); ctx.moveTo(-41 * u, -31 * u); ctx.lineTo(37 * u, -31 * u); ctx.lineTo(42 * u, -20 * u); ctx.lineTo(-45 * u, -20 * u); ctx.closePath(); ctx.fill(); ctx.stroke();
	}

	/* the demon's horns, in the head's own frame */
	function drawHorns(size) {
		const u = size / 100;
		ctx.save();
		ctx.translate(-6 * u, -34 * u);
		ctx.fillStyle = '#5a0006'; ctx.strokeStyle = '#1a0002'; ctx.lineWidth = 3 * u; ctx.lineJoin = 'round';
		for (const m of [-1, 1]) {
			ctx.beginPath();
			ctx.moveTo(m * 10 * u, 2 * u);
			ctx.quadraticCurveTo(m * 30 * u, -2 * u, m * 34 * u, -32 * u);
			ctx.quadraticCurveTo(m * 22 * u, -12 * u, m * 24 * u, -2 * u);
			ctx.closePath(); ctx.fill(); ctx.stroke();
		}
		ctx.restore();
	}

	/* the crown: gold with jewels and a soft glow */
	function crownSprite(d) {
		return sizedSprite('cr' + d, d, function (x, d) {
			const u = d / 100;
			const g = x.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
			g.addColorStop(0, 'rgba(255, 210, 63, 0.55)'); g.addColorStop(1, 'rgba(255, 210, 63, 0)');
			x.fillStyle = g; x.fillRect(0, 0, d, d);
			x.translate(50 * u, 56 * u);
			x.fillStyle = '#ffd23f'; x.strokeStyle = '#8a5a00'; x.lineWidth = 4 * u; x.lineJoin = 'round';
			x.beginPath(); x.moveTo(-30 * u, 14 * u); x.lineTo(-34 * u, -22 * u); x.lineTo(-16 * u, -6 * u); x.lineTo(0, -32 * u); x.lineTo(16 * u, -6 * u); x.lineTo(34 * u, -22 * u); x.lineTo(30 * u, 14 * u); x.closePath(); x.fill(); x.stroke();
			x.fillStyle = '#ff5c8a'; x.beginPath(); x.arc(0, 2 * u, 6 * u, 0, Math.PI * 2); x.fill();
			x.fillStyle = '#3ec7ff'; x.beginPath(); x.arc(-18 * u, 6 * u, 4 * u, 0, Math.PI * 2); x.arc(18 * u, 6 * u, 4 * u, 0, Math.PI * 2); x.fill();
		});
	}

	/* a land mine: dark dome with studs, the light is drawn live so it blinks */
	function mineSprite(d) {
		return sizedSprite('mn' + d, d, function (x, d) {
			const u = d / 100;
			x.translate(50 * u, 50 * u);
			x.fillStyle = '#1a1d24';
			for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; x.beginPath(); x.arc(Math.cos(a) * 30 * u, Math.sin(a) * 30 * u, 7 * u, 0, Math.PI * 2); x.fill(); }
			const g = x.createRadialGradient(-10 * u, -10 * u, 2 * u, 0, 0, 30 * u);
			g.addColorStop(0, '#6b7280'); g.addColorStop(0.6, '#2d323c'); g.addColorStop(1, '#14161b');
			x.fillStyle = g;
			x.beginPath(); x.arc(0, 0, 30 * u, 0, Math.PI * 2); x.fill();
			x.strokeStyle = '#ffd23f'; x.lineWidth = 3 * u; x.setLineDash([6 * u, 5 * u]);
			x.beginPath(); x.arc(0, 0, 22 * u, 0, Math.PI * 2); x.stroke();
		});
	}

	function zoneAt(x, y) {
		for (const z of zones) if ((x - z[1]) * (x - z[1]) + (y - z[2]) * (y - z[2]) < z[3] * z[3]) return z[4];
		return null;
	}

	/* zones under everything: a tinted disc with a moving rim and its name */
	function drawZones(now, zd, cw, ch) {
		if (!zones.length) return;
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd, k = DPR * RS;
		for (const [id, x, y, rr, kind] of zones) {
			const sx = x * zd + hx, sy = y * zd + hy, r = rr * zd;
			if (sx + r < 0 || sy + r < 0 || sx - r > cw || sy - r > ch) continue;
			const [col, label] = ZONE_LOOK[kind] || ZONE_LOOK.zippy;
			const jx = kind === 'lag' && Math.floor(now / 90 + id) % 7 === 0 ? (Math.random() - 0.5) * 14 * zd : 0;
			ctx.fillStyle = col + (kind === 'mud' ? '38' : '1c');
			ctx.beginPath(); ctx.arc(sx + jx, sy, r, 0, Math.PI * 2); ctx.fill();
			ctx.setLineDash(kind === 'lag' ? [4 * zd, 10 * zd, 26 * zd, 8 * zd] : [24 * zd, 16 * zd]);
			ctx.lineDashOffset = -now / (kind === 'zippy' ? 6 : kind === 'mud' ? 80 : 30) * zd;
			ctx.strokeStyle = col + 'aa';
			ctx.lineWidth = 6 * zd;
			ctx.stroke();
			ctx.setLineDash(EMPTY);
			if (kind === 'mud') { // a few bubbles
				ctx.fillStyle = 'rgba(60, 36, 14, 0.5)';
				for (let b = 0; b < 9; b++) { const a = b * 2.4 + id, dd = (0.2 + (b % 4) * 0.2) * r, br = (6 + (b % 3) * 4) * zd * (0.8 + 0.2 * Math.sin(now / 400 + b)); ctx.beginPath(); ctx.arc(sx + Math.cos(a) * dd, sy + Math.sin(a) * dd, br, 0, Math.PI * 2); ctx.fill(); }
			}
			if (kind === 'microwave') { // the plate goes round and the waves come in
				ctx.strokeStyle = col + '55'; ctx.lineWidth = 4 * zd;
				ctx.beginPath(); ctx.arc(sx, sy, r * 0.62, 0, Math.PI * 2);
				for (let b = 0; b < 3; b++) { const a = now / 1400 + b * 1.0472, c = Math.cos(a) * r * 0.62, n = Math.sin(a) * r * 0.62; ctx.moveTo(sx - c, sy - n); ctx.lineTo(sx + c, sy + n); }
				ctx.stroke();
				for (let b = 0; b < 3; b++) { const f = (now / 1500 + b / 3) % 1; ctx.globalAlpha = f * 0.6; ctx.beginPath(); for (let q = 0; q <= 90; q++) { const a = q / 90 * Math.PI * 2, l = r * (1 - f * 0.8) + Math.sin(q * 0.8378 + now / 90) * 9 * zd; ctx.lineTo(sx + Math.cos(a) * l, sy + Math.sin(a) * l); } ctx.stroke(); }
				ctx.globalAlpha = 1;
			}
			ctx.font = '700 ' + Math.max(10, Math.round(30 * zd)) + 'px Fredoka, ui-rounded, system-ui, sans-serif';
			ctx.textAlign = 'center';
			ctx.fillStyle = col + 'cc';
			ctx.fillText(label, sx + (kind === 'lag' ? jx * 2 : 0), sy - r + 44 * zd + 6 * k);
		}
	}

	/* the wormhole's two mouths: glowing doorways, blue and orange, that turn to face whoever is coming. The far half of the rim is
	   drawn again over a snake on its way through (front), so it goes in behind it */
	const DOOR = [0, 1].map(function () { return { a: 0, to: 0, dir: 0, hot: 0, busy: false }; }), DOOR_W = 22, DOOR_H = 92;

	function aimDoors(now, fdt, mine) {
		for (let i = 0; i < holes.length; i++) {
			const d = DOOR[i], [x, y] = holes[i];
			if (!d.busy) {
				let best = 500;
				d.to = Math.sin(now / 2600 + i * 2) * 0.35;
				for (let k = -1; k < LIST.length; k++) {
					const st = k < 0 ? mine : LIST[k].draw;
					if (!st) continue;
					const r = Math.hypot(x - st.x, y - st.y);
					if (r < best && (x - st.x) * Math.cos(st.a) + (y - st.y) * Math.sin(st.a) > 0) { best = r; d.to = st.a; }
				}
			}
			d.a += wrap(2 * (d.to - d.a)) / 2 * (1 - Math.exp(-fdt / (d.busy ? 30 : 160))); // half a turn looks the same
			d.hot += ((d.busy ? 1 : 0) - d.hot) * (1 - Math.exp(-fdt / 140));
			d.busy = false;
		}
	}

	function drawDoors(now, zd, cw, ch, front) {
		for (let i = 0; i < holes.length; i++) {
			const d = DOOR[i], x = holes[i][0] * zd + cw / 2 - camX * zd, y = holes[i][1] * zd + ch / 2 - camY * zd, R = 170 * zd, w = DOOR_W * zd, h = DOOR_H * zd;
			if (x < -R || y < -R || x > cw + R || y > ch + R || (front && !d.busy)) continue;
			const col = i ? '#ff9b3d' : '#3ec7ff';
			let from = 0, to = Math.PI * 2;
			if (!front) {
				const g = ctx.createRadialGradient(x, y, 0, x, y, R);
				g.addColorStop(0, col); g.addColorStop(1, col + '00');
				ctx.globalAlpha = 0.32 + d.hot * 0.25; ctx.fillStyle = g;
				ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fill();
				ctx.globalAlpha = 1; ctx.fillStyle = '#030614';
				ctx.beginPath(); ctx.ellipse(x, y, w, h, d.a, 0, Math.PI * 2); ctx.fill();
				ctx.strokeStyle = col; ctx.lineWidth = 2 * zd;
				for (let k = 0; k < 3; k++) { // ripples running outward
					const f = (now / (1500 - d.hot * 800) + k / 3) % 1;
					ctx.globalAlpha = (1 - f) * 0.6;
					ctx.beginPath(); ctx.ellipse(x, y, w * f, h * f, d.a, 0, Math.PI * 2); ctx.stroke();
				}
				ctx.globalAlpha = 1;
			} else {
				from = Math.cos(d.dir - d.a) > 0 ? -Math.PI / 2 : Math.PI / 2; to = from + Math.PI;
			}
			ctx.lineCap = 'round';
			for (const [lw, c] of [[14, col + '55'], [7, col], [2.5, '#ffffff']]) {
				ctx.strokeStyle = c; ctx.lineWidth = lw * zd;
				ctx.beginPath(); ctx.ellipse(x, y, w, h, d.a, from, to); ctx.stroke();
			}
			if (front) for (let k = 0; k < 18; k++) { // sparks off the rim
				const f = (now / 560 + k * 0.618) % 1, q = k * 2.4 + Math.floor(now / 560 + k * 0.618) * 1.7, u = Math.cos(q) * (w + f * 46 * zd), v = Math.sin(q) * (h + f * 26 * zd);
				ctx.globalAlpha = 1 - f; ctx.fillStyle = k % 3 ? col : '#ffffff';
				ctx.beginPath(); ctx.arc(x + u * Math.cos(d.a) - v * Math.sin(d.a), y + u * Math.sin(d.a) + v * Math.cos(d.a), (3.5 * (1 - f) + 1) * zd, 0, Math.PI * 2); ctx.fill();
			}
			ctx.globalAlpha = 1;
		}
	}

	/* where a snake's path on screen (SX, SY) goes through the wormhole, or is about to: the door it goes in, the one it comes out
	   of, its direction through them, and g, the last point that is already out (-1 while even the head is still going in) */
	function doorway(s, st, pn, zd, hx, hy) {
		if (holes.length !== 2) return null;
		const lim = (SEG * 4 * zd) * (SEG * 4 * zd), X = [holes[0][0] * zd + hx, holes[1][0] * zd + hx], Y = [holes[0][1] * zd + hy, holes[1][1] * zd + hy];
		let g = -1, e = -1;
		for (let i = 0; i < pn - 1; i++) if ((SX[i] - SX[i + 1]) ** 2 + (SY[i] - SY[i + 1]) ** 2 > lim) {
			e = Math.hypot(SX[i + 1] - X[0], SY[i + 1] - Y[0]) < Math.hypot(SX[i + 1] - X[1], SY[i + 1] - Y[1]) ? 0 : 1;
			if (Math.hypot(SX[i + 1] - X[e], SY[i + 1] - Y[e]) > 160 * zd || Math.hypot(SX[i] - X[1 - e], SY[i] - Y[1 - e]) > 160 * zd) return null; // some other jump
			g = i;
			break;
		}
		if (g < 0) {
			const c = Math.cos(st.a), n = Math.sin(st.a);
			for (let i = 0; i < 2; i++) {
				const dx = X[i] - SX[0], dy = Y[i] - SY[0], f = dx * c + dy * n;
				if (f > -40 * zd && f < st.r * zd * 1.8 && Math.abs(dy * c - dx * n) <= 70 * zd) e = i;
			}
			s.through = st.a;
			if (e < 0) { s.through = null; return null; }
		} else if (s.through == null) { // it was halfway when we first saw it
			const k = Math.min(pn - 1, g + 4);
			s.through = k > g + 1 ? Math.atan2(SY[g + 1] - SY[k], SX[g + 1] - SX[k]) : st.a;
		}
		const a = s.through;
		for (const i of [0, 1]) { const d = DOOR[i]; d.busy = true; d.to = a; d.dir = i === e ? a : a + Math.PI; }
		return { g: g, c: Math.cos(a), n: Math.sin(a), a: a, X: [X[e], X[1 - e]], Y: [Y[e], Y[1 - e]], w: 110 * zd };
	}

	/* draw something of a snake at (x, y), reaching half around it. In a doorway it is cut at the door, and the rest shows at the other one */
	function cut(P, i, x, y, half, draw) {
		const out = P && i <= P.g ? 1 : 0;
		if (P) {
			const dx = x - P.X[out], dy = y - P.Y[out], f = dx * P.c + dy * P.n;
			if (Math.abs(f) < half && Math.abs(dy * P.c - dx * P.n) < P.w && Math.abs(i - P.g) < 40) {
				for (const m of [out, 1 - out]) {
					ctx.save();
					ctx.translate(P.X[m], P.Y[m]); ctx.rotate(P.a);
					ctx.beginPath(); ctx.rect(m ? 0 : -half * 4, -half * 4 - P.w, half * 4, half * 8 + P.w * 2); ctx.clip();
					ctx.setTransform(1, 0, 0, 1, 0, 0);
					draw(P.X[m] + dx, P.Y[m] + dy);
					ctx.restore();
				}
				return;
			}
		}
		draw(x, y);
	}

	function drawHazards(now, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd;
		drawDoors(now, zd, cw, ch, false);
		const md = snap(2 * Math.max(6, Math.round(34 * zd))), ms = mineSprite(md), blink = Math.floor(now / 400) % 2;
		for (const [id, x, y] of mines) {
			const sx = x * zd + hx, sy = y * zd + hy;
			if (sx < -md || sy < -md || sx > cw + md || sy > ch + md) continue;
			ctx.drawImage(ms, Math.round(sx - md / 2), Math.round(sy - md / 2));
			if ((blink + id) % 2) { ctx.fillStyle = '#ff2a2a'; ctx.shadowColor = '#ff2a2a'; ctx.shadowBlur = 12 * zd; ctx.beginPath(); ctx.arc(sx, sy, Math.max(2, 5 * zd), 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0; }
		}
		if (crown && !crown[0]) { // on the floor
			const cd = snap(2 * Math.max(10, Math.round(60 * zd))), sx = crown[1] * zd + hx, sy = (crown[2] + Math.sin(now / 300) * 8) * zd + hy;
			if (sx > -cd && sy > -cd && sx < cw + cd && sy < ch + cd) {
				ctx.strokeStyle = 'rgba(255, 210, 63, ' + (0.35 + Math.sin(now / 250) * 0.2).toFixed(2) + ')';
				ctx.lineWidth = 4 * zd;
				ctx.beginPath(); ctx.arc(crown[1] * zd + hx, crown[2] * zd + hy, 70 * zd + Math.sin(now / 250) * 6 * zd, 0, Math.PI * 2); ctx.stroke();
				ctx.drawImage(crownSprite(cd), Math.round(sx - cd / 2), Math.round(sy - cd / 2));
			}
		}
	}

	/* a raid starting or ending: a big banner across the middle for a few seconds */
	let bannerT = 0;
	function announce(text) {
		if (!playing && !watching) return; // nothing over the menus, only once you are in the arena
		const el = $('banner');
		el.textContent = text;
		el.style.fontSize = el.style.whiteSpace = '';
		if (el.scrollWidth > el.clientWidth) { // too long for one line: the title on top and the rest below, shrunk a little to keep it to two
			el.textContent = text.replace(/^(\S+) .+? \1 /, '$&\n');
			el.style.whiteSpace = 'pre-line';
			for (let px = parseFloat(getComputedStyle(el).fontSize); el.clientHeight > px * 2.5 + 20 && px > 13; px -= 1) el.style.fontSize = px - 1 + 'px';
		}
		el.className = /COPS/.test(text) ? 'on cops' : /DEMON|ring of fire/.test(text) ? 'on demon' : /BULL/.test(text) ? 'on bull' : /THE VOID/.test(text) ? 'on void' : /BLACK HOLE/.test(text) ? 'on pit' : /GEM/.test(text) ? 'on gems' : /OUROBOROS/.test(text) ? 'on ouro' : /PARTY/.test(text) ? 'on party' : /HUNTER/.test(text) ? 'on hunter' : /OCTOPUS/.test(text) ? 'on octo' : /chicken/i.test(text) ? 'on chicken' : 'on';
		if (/COPS/.test(text)) SFX.siren(); else if (/DEMON|BULL|HUNTER|OCTOPUS|BLACK HOLE/.test(text)) SFX.boom(); else if (/PARTY/.test(text)) SFX.join(); else if (/chicken/i.test(text)) SFX.cluck();
		clearTimeout(bannerT);
		bannerT = setTimeout(function () { el.className = ''; }, 4500);
	}

	function renderRaids(list) {
		$('raid-line').textContent = list.map(function (k) { return { cop: '🚨 cops on the board', demon: '😈 demon on the board', bullworm: '🪱 bull worm on the board', huntworm: '🎯 hunter worm on the board', octopus: '🐙 octopus snake on the board', pit: '🕳️ black hole is open', party: '🪩 party mode', chicken: '🐔 the chicken is loose' }[k] || ''; }).join(' · ');
	}

	function renderCrown() {
		const el = $('crown-line');
		if (!crown) { el.textContent = ''; return; }
		el.textContent = crown[0] ? '👑 ' + crown[4] + ' · ' + Math.floor(crown[3] / 60) + ':' + String(crown[3] % 60).padStart(2, '0') : '👑 on the floor, go get it';
		el.classList.toggle('me', crown[0] === myId);
	}

	/* death bursts (a cosmetic): particles in world units that fly out and fade */
	let parts = [];
	function burst(x, y, col, style, now) {
		if (parts.length < 600) parts = parts.concat(burstParts(x, y, col, style, now, 1));
	}

	/* the particles of one burst. share: how many of them, the small pictures need fewer */
	function burstParts(x, y, col, style, now, share) {
		const more = BURSTS[style], how = more ? more[2] : 'out', n = Math.ceil((more ? more[4] : style === 3 ? 64 : 48) * share), out = [];
		for (let i = 0; i < n; i++) {
			const even = how === 'ring' || how === 'spiral', a = even ? i / n * Math.PI * 2 * (how === 'spiral' ? 3 : 1) : Math.random() * Math.PI * 2;
			const sp = how === 'ring' ? 260 : how === 'spiral' ? 90 + 230 * i / n : how === 'wave' ? 300 : (style === 3 ? 320 : 200) * (0.35 + Math.random());
			const c = more ? more[1][i % more[1].length] : style === 1 ? COLORS[i % COLORS.length] : style === 3 && i % 3 === 0 ? '#fff6c0' : style === 8 ? (i % 2 ? '#4a2380' : '#b16cff') : style === 9 ? hue(i * 24) : col;
			out.push({ x: x, y: y, a: a, sp: sp, how: how, t0: how === 'wave' ? now + i * 130 : now, life: even || how === 'wave' ? 1000 : 650 + Math.random() * 650, c: c, k: style, spin: Math.random() * 6 });
		}
		return out;
	}

	/* one particle t ms after it started, its burst at (x, y) on screen. pz scales how far it flies, sz how big it is */
	function drawPart(p, t, x, y, pz, sz) {
		if (t < 0) return;
		const f = t / p.life, more = BURSTS[p.k], go = p.sp * (t / 1000) * (1 - f / 2);
		let a = p.a, d = go, fall = 0;
		if (p.how === 'spiral') a += f * 3.5;
		else if (p.how === 'in') { d = p.sp * 0.8 * (1 - f) * (1 - f); a += f * 4; }
		else if (p.how === 'rain') fall = 420 * f * f - 90 * f;
		else if (p.how === 'up') { fall = 520 * f * f - 420 * f; d *= 0.6; }
		x += Math.cos(a) * d * pz; y += (Math.sin(a) * d * (p.how === 'up' ? 0.4 : 1) + fall) * pz;
		ctx.globalAlpha = p.how === 'in' ? Math.min(1, f * 4) * (1 - f * f) : 1 - f;
		ctx.fillStyle = p.c;
		if (p.how === 'wave') { ctx.beginPath(); ctx.arc(x - Math.cos(a) * d * pz, y - Math.sin(a) * d * pz, p.sp * f * pz, 0, Math.PI * 2); ctx.strokeStyle = p.c; ctx.lineWidth = Math.max(1, 10 * (1 - f) * sz); ctx.stroke(); }
		else if (more) stamp(more[0], p.c, x, y, 18 * more[3] * sz, more[0] === 'coin' || more[0] === 'ghost' || more[0] === 'dot' || more[0] === 'puff' ? 0 : p.spin + t / 300);
		else if (p.k === 1) { const w = 10 * sz, h = 10 * sz * Math.abs(Math.sin(t / 90 + p.spin)); ctx.fillRect(x - w / 2, y - h / 2, w, Math.max(1, h)); } // confetti
		else if (p.k === 2) { const w = Math.max(2, Math.round(9 * sz)); ctx.fillRect(Math.round(x), Math.round(y), w, w); } // pixels
		else { ctx.beginPath(); ctx.arc(x, y, Math.max(1, (p.k >= 8 ? 9 : 4.5) * sz * (1 - f * 0.5)), 0, Math.PI * 2); ctx.fill(); } // fireworks, ink, acid trip
	}

	function drawParts(now, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd;
		for (let i = parts.length - 1; i >= 0; i--) {
			const p = parts[i], t = now - p.t0, x = p.x * zd + hx, y = p.y * zd + hy, far = 420 * zd;
			if (t >= p.life) { parts[i] = parts[parts.length - 1]; parts.pop(); continue; }
			if (x < -far || y < -far || x > cw + far || y > ch + far) continue;
			drawPart(p, t, x, y, zd, zd);
		}
		ctx.globalAlpha = 1;
	}

	function drawPowers(now, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd;
		for (const [id, x, y, kind] of powers) {
			const S = 76 * (1 + Math.sin(now / 220 + id * 2) * 0.06) * zd, sx = x * zd + hx, sy = (y + Math.sin(now / 300 + id) * 5) * zd + hy;
			if (sx < -S || sy < -S || sx > cw + S || sy > ch + S) continue;
			ctx.drawImage(powerSprite(kind), sx - S / 2, sy - S / 2, S, S);
		}
	}

	/* my running power-ups: icon with a countdown ring, top center (below the HUD on narrow screens) */
	function drawFxHud(now) {
		if (!playing || !myFx.length) return;
		const size = W < 600 ? 36 : 46, gap = 12, row = myFx.length * (size + gap) - gap;
		// centered at the top, unless that would run into the stats or the top 10, then just below them
		const b = hudBox || { statsR: 0, boardL: W, bottom: 0 };
		const top = (W / 2 - row / 2 - 14 < b.statsR || W / 2 + row / 2 + 14 > b.boardL) ? b.bottom + 4 : 4;
		const y = top + size / 2 + 8;
		let x = W / 2 - row / 2 + size / 2;
		for (const f of myFx) {
			const left = Math.max(0, f[1] - (now - f.at) / 1000), frac = Math.min(1, left / f[2]);
			ctx.globalAlpha = left < 3 && Math.floor(now / 200) % 2 ? 0.55 : 1;
			ctx.drawImage(powerSprite(f[0]), x - size * 0.72, y - size * 0.72, size * 1.44, size * 1.44);
			ctx.lineCap = 'round';
			ctx.strokeStyle = 'rgba(0,0,0,0.3)';
			ctx.lineWidth = 5;
			ctx.beginPath(); ctx.arc(x, y, size / 2 + 5, 0, Math.PI * 2); ctx.stroke();
			ctx.strokeStyle = '#ffffff';
			ctx.beginPath(); ctx.arc(x, y, size / 2 + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.stroke();
			ctx.globalAlpha = 1;
			x += size + gap;
		}
	}

	function drawNames(zd, cw, ch) {
		const k = DPR * RS, hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd;
		ctx.font = '600 ' + Math.round(14 * k) + 'px Fredoka, ui-rounded, system-ui, sans-serif';
		ctx.textAlign = 'center';
		for (let i = 0; i < LIST.length; i++) {
			const s = LIST[i], st = s.draw;
			if (s.arm) continue;
			const x = st.x * zd + hx, y = st.y * zd + hy + st.r * zd * (s.bot === KIND.octopus ? 1.15 : s.bot === KIND.chicken ? 2.6 : 1.6) + 14 * k;
			if (x < -100 || y < -40 || x > cw + 100 || y > ch + 40) continue;
			ctx.fillStyle = 'rgba(0,0,0,0.45)';
			ctx.fillText(s.name, x, y + 2 * k);
			ctx.fillStyle = s.bot === KIND.cop ? '#8fb8ff' : s.bot === KIND.demon ? '#ff5a5a' : s.bot === KIND.constrictor ? '#8dff8d' : s.bot === KIND.bullworm ? '#ffb3c8' : s.bot === KIND.huntworm ? '#ffd27a' : s.bot === KIND.chicken ? '#ffe14d' : s.bot ? '#dfe2ff' : '#ffffff';
			ctx.fillText(s.name, x, y);
			if (s.id === nemesis) { // the one that killed you last
				const ny = st.y * zd + hy - st.r * zd * 2.4 - 8 * k;
				ctx.fillStyle = '#26060a'; ctx.fillText('☠ REVENGE ☠', x, ny + 2 * k);
				ctx.fillStyle = '#ff3b4a'; ctx.fillText('☠ REVENGE ☠', x, ny);
			}
		}
	}

	function drawMini(me) {
		const s = mini.width, c = s / 2, k = (s / 2 - 10) / ARENA_R;
		mx.clearRect(0, 0, s, s);
		mx.fillStyle = 'rgba(20, 28, 61, 0.8)';
		mx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
		mx.lineWidth = 6;
		mx.beginPath(); mx.arc(c, c, s / 2 - 5, 0, Math.PI * 2); mx.fill(); mx.stroke();
		const big = topList.length ? topList[0][2] : null;
		for (const [x, y, id, kind] of miniList) {
			if (id === myId || id === big || kind) continue;
			mx.fillStyle = 'rgba(223, 226, 255, 0.45)';
			mx.beginPath(); mx.arc(c + x * 50 * k, c + y * 50 * k, 3.5, 0, Math.PI * 2); mx.fill();
		}
		const flash = Math.floor(performance.now() / 250) % 2;
		for (const [x, y, id, kind] of miniList) { // cops and the demon, always
			if (!kind || id === myId) continue;
			mx.fillStyle = kind === KIND.cop ? (flash ? '#ff3344' : '#3377ff') : kind === KIND.bullworm ? '#ff9ecf' : kind === KIND.huntworm ? '#ffb020' : kind === KIND.octopus ? '#b16cff' : kind === KIND.chicken ? '#ffffff' : '#ff2a1a';
			mx.strokeStyle = '#ffffff'; mx.lineWidth = 2;
			mx.beginPath(); mx.arc(c + x * 50 * k, c + y * 50 * k, kind === KIND.cop ? 7 : kind === KIND.bullworm ? 11 : kind === KIND.octopus ? 14 : 9, 0, Math.PI * 2); mx.fill(); mx.stroke();
		}
		for (const [x, y, id] of miniList) {
			if (id !== big || id === myId) continue;
			mx.fillStyle = '#ffd23f';
			mx.beginPath(); mx.arc(c + x * 50 * k, c + y * 50 * k, 8, 0, Math.PI * 2); mx.fill();
		}
		if (nemesis) for (const [x, y, id] of miniList) if (id === nemesis) { mx.font = '24px sans-serif'; mx.textAlign = 'center'; mx.textBaseline = 'middle'; mx.fillStyle = '#ff3b4a'; mx.fillText('☠', c + x * 50 * k, c + y * 50 * k); }
		for (const [x, y, exit] of holes) { mx.fillStyle = exit ? '#ffb020' : '#3ec7ff'; mx.strokeStyle = '#0a0f24'; mx.lineWidth = 3; mx.beginPath(); mx.arc(c + x * k, c + y * k, 9, 0, Math.PI * 2); mx.fill(); mx.stroke(); } // the wormhole mouths
		if (pit[0]) { mx.fillStyle = '#05030c'; mx.strokeStyle = '#ff9a3c'; mx.lineWidth = 5; mx.beginPath(); mx.arc(c, c, 6 + pit[0] * k, 0, Math.PI * 2); mx.fill(); mx.stroke(); } // the black hole
		if (crown) { // where the crown is
			mx.font = '22px sans-serif'; mx.textAlign = 'center'; mx.textBaseline = 'middle';
			mx.fillText('👑', c + crown[1] * k, c + crown[2] * k);
		}
		if (me) {
			mx.fillStyle = '#5ce065';
			mx.strokeStyle = '#ffffff';
			mx.lineWidth = 3;
			mx.beginPath(); mx.arc(c + me.x * k, c + me.y * k, 8, 0, Math.PI * 2); mx.fill(); mx.stroke();
		}
	}

	function renderTop() {
		const ol = $('top');
		ol.textContent = '';
		let rank = '-';
		topList.forEach(function (t, i) {
			const li = document.createElement('li');
			li.textContent = t[0]; li.dataset.id = t[2];
			const sp = document.createElement('span');
			sp.textContent = t[1];
			li.appendChild(sp);
			if (t[2] === myId) { li.className = 'me'; rank = i + 1; }
			if (watching && t[2] === watchId) li.className = 'me';
			ol.appendChild(li);
		});
		if (rank === '-' && myId !== null) {
			const i = miniList.findIndex(function (m) { return m[2] === myId; });
			if (i >= 0) rank = i + 1;
		}
		$('s-rank').textContent = rank + (online[1] ? ' / ' + online[1] : '');
		$('online').textContent = online[0] + (online[0] === 1 ? ' player' : ' players');
		$('playing-now').textContent = $('online').textContent + ' online';
		$('playing-now').hidden = !online[0];
		const sr = $('stats').getBoundingClientRect(), br = $('board').getBoundingClientRect();
		hudBox = { statsR: sr.right, boardL: br.left, bottom: Math.max(sr.bottom, br.bottom) };
	}

	/* the arena is holding still: the camera pulls out over the whole map, the train goes up in gems from its tail to its head, and
	   the camera comes back in time for the arena to move again (OURO_TICKS in game.py) */
	const OURO = { out: 1200, eat: 2400, eaten: 6200, back: 6400, end: 9000 };
	function part(e, from, to) { const f = Math.max(0, Math.min(1, (e - from) / (to - from))); return f * f * (3 - 2 * f); }
	function pullOut(now) { const e = now - ouro.t0; return part(e, 0, OURO.out) * (1 - part(e, OURO.back, OURO.back + OURO.out)); }
	function dissolved(now) { return Math.max(0, Math.min(1, (now - ouro.t0 - OURO.eat) / (OURO.eaten - OURO.eat))); }

	function drawOuro(now, m, mine, zd, cw, ch) {
		const hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd, e = now - ouro.t0, g = ouro.gems, n = g.length / 3, p = dissolved(now), k = DPR * RS;
		ctx.globalAlpha = m; // the others are only known by their dots on the minimap from up here
		ctx.fillStyle = '#dfe2ff';
		for (const [x, y, id] of miniList) if (!snakes.has(id)) { ctx.beginPath(); ctx.arc(x * 50 * zd + hx, y * 50 * zd + hy, 3 * k, 0, Math.PI * 2); ctx.fill(); }
		ctx.globalAlpha = 1;
		for (let i = 0; i < n * p; i++) {
			const t = Math.min(1, (p - i / n) * (OURO.eaten - OURO.eat) / 450), q = TRAIN_RING / Math.hypot(g[i * 3], g[i * 3 + 1]), f = q + (1 - q) * t;
			const x = g[i * 3] * f * zd + hx, y = g[i * 3 + 1] * f * zd + hy;
			if (x < -60 || y < -60 || x > cw + 60 || y > ch + 60) continue;
			const spr = orbSprite(g[i * 3 + 2], 2 * Math.max(2, Math.round((4 + Math.sqrt(12) * 2.6) * 3 * zd * (1 + m * 1.6) * (0.4 + t * 0.6) * (1 + Math.sin(now / 160 + i * 2) * 0.12))));
			ctx.drawImage(spr, Math.round(x - spr.width / 2), Math.round(y - spr.width / 2));
		}
		if (mine && m > 0.05) { // where you are
			const x = mine.x * zd + hx, y = mine.y * zd + hy, r = (16 + Math.sin(now / 150) * 3) * k;
			ctx.globalAlpha = m; ctx.strokeStyle = '#5ce065'; ctx.lineWidth = 3 * k;
			ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
			ctx.font = '700 ' + Math.round(14 * k) + 'px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#ffffff';
			ctx.fillText('YOU', x, y - r - 5 * k);
			ctx.globalAlpha = 1;
		}
		const text = function (str, y, size, a, col) {
			if (a <= 0) return;
			ctx.globalAlpha = a; ctx.font = '700 ' + Math.round(size) + 'px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
			ctx.lineJoin = 'round'; ctx.lineWidth = size * 0.16; ctx.strokeStyle = '#0a0e26'; ctx.strokeText(str, cw / 2, y);
			ctx.fillStyle = col; ctx.fillText(str, cw / 2, y);
			ctx.globalAlpha = 1;
		};
		const show = part(e, 900, 1500) * (1 - part(e, 5700, 6100)), S = Math.min(cw * 0.115, ch * 0.13);
		const gold = ctx.createLinearGradient(0, ch / 2 - S / 2, 0, ch / 2 + S / 2);
		gold.addColorStop(0, '#fff6c2'); gold.addColorStop(0.5, '#ffd23f'); gold.addColorStop(1, '#ff8a1f');
		text('OUROBOROS', ch / 2, S * (1.5 - 0.5 * part(e, 900, 1400)), show, gold);
		text(e < OURO.eat + 600 ? 'the train ate its own tail' : 'get ready to grab the gems', ch / 2 + S * 0.85, S * 0.28, show, '#ffffff');
		const left = Math.ceil((OURO.end - e) / 1000);
		if (left <= 3) text(left > 0 ? String(left) : 'GO', ch * 0.3, S * (1.7 - 0.5 * (1 - Math.max(0, (OURO.end - e) / 1000 % 1))), 1, gold);
		if (left <= 3 && left > 0 && left !== ouro.tick) { ouro.tick = left; SFX.warn(); }
		if (p > 0 && p < 1 && p * 28 > ouro.n) SFX.eat(ouro.n++);
	}

	/* the black hole: a disc of hot dust turning around a dark middle, dust spiralling in, drawn under the snakes, its dark middle over them */
	const disc1 = pitDisc(1), disc2 = pitDisc(2), DUST = [];
	for (let i = 0; i < 260; i++) DUST.push([Math.random(), Math.random() * Math.PI * 2, 0.5 + Math.random(), i % 3]);
	function pitDisc(k) {
		const c = document.createElement('canvas'), R = 512; c.width = c.height = R * 2;
		const x = c.getContext('2d'); x.translate(R, R); x.globalCompositeOperation = 'lighter'; x.lineCap = 'round';
		for (let i = 0; i < 900; i++) { // thin streaks winding inward, white hot at the rim to violet far out
			const f = Math.pow(Math.random(), 1.8), r0 = (0.33 + f * 0.62) * R, a0 = Math.random() * 6.283, ln = 0.3 + Math.random() * 1.1;
			const col = f < 0.12 ? '255,236,200' : f < 0.35 ? '255,164,72' : f < 0.6 ? '240,84,96' : '132,84,255';
			x.strokeStyle = 'rgba(' + col + ',' + (0.3 * (1 - f) + 0.05).toFixed(3) + ')'; x.lineWidth = 1 + Math.random() * (k === 1 ? 5 : 2.5);
			x.beginPath();
			for (let j = 0; j <= 14; j++) { const t = j / 14, r = r0 * (1 - 0.13 * t * ln); if (r > R * 0.3) x.lineTo(Math.cos(a0 + t * ln) * r, Math.sin(a0 + t * ln) * r); }
			x.stroke();
		}
		x.globalCompositeOperation = 'destination-in';
		const g = x.createRadialGradient(0, 0, R * 0.28, 0, 0, R); g.addColorStop(0, '#000'); g.addColorStop(0.55, 'rgba(0,0,0,0.75)'); g.addColorStop(1, 'rgba(0,0,0,0)');
		x.fillStyle = g; x.fillRect(-R, -R, R * 2, R * 2);
		return c;
	}
	let sweep = 0, lastA = null;
	function drawPit(now, zd, cw, ch, front, mine) {
		const x = cw / 2 - camX * zd, y = ch / 2 - camY * zd, rim = pitR, reach = pitReach, R = rim * zd, far = reach * zd;
		if (rim < 2) { sweep = 0; lastA = null; return; }
		if (x < -far || y < -far || x > cw + far || y > ch + far) return;
		ctx.save(); ctx.translate(x, y);
		if (!front) {
			const g = ctx.createRadialGradient(0, 0, R, 0, 0, far);
			g.addColorStop(0, 'rgba(6,2,16,0.95)'); g.addColorStop(0.35, 'rgba(16,6,38,0.7)'); g.addColorStop(1, 'rgba(16,6,38,0)');
			ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, far, 0, 7); ctx.fill();
			ctx.globalCompositeOperation = 'lighter';
			const cols = ['rgba(255,190,120,0.75)', 'rgba(255,110,130,0.6)', 'rgba(150,120,255,0.6)'];
			ctx.lineCap = 'round';
			for (let k = 0; k < 3; k++) {
				ctx.strokeStyle = cols[k]; ctx.lineWidth = Math.max(1, 2.6 * zd); ctx.beginPath();
				for (const q of DUST) {
					if (q[3] !== k) continue;
					const t = (q[0] + now / 9000 * q[2]) % 1, rr = function (t) { return rim + (reach * 0.86 - rim) * (1 - t * t); }, aa = function (t) { return q[1] + 5 * t * t * t * t + t; };
					const t2 = Math.max(0, t - 0.018); ctx.moveTo(Math.cos(aa(t)) * rr(t) * zd, Math.sin(aa(t)) * rr(t) * zd);
					ctx.lineTo(Math.cos(aa(t2)) * rr(t2) * zd, Math.sin(aa(t2)) * rr(t2) * zd);
				}
				ctx.stroke();
			}
			const s = R * 3.1;
			ctx.rotate(now / 2600); ctx.drawImage(disc1, -s, -s, s * 2, s * 2);
			ctx.rotate(now / 1300); ctx.globalAlpha = 0.8; ctx.drawImage(disc2, -s * 0.78, -s * 0.78, s * 1.56, s * 1.56);
		} else {
			const g = ctx.createRadialGradient(0, 0, R * 0.86, 0, 0, R * 1.22);
			g.addColorStop(0, '#000'); g.addColorStop(0.3, 'rgba(0,0,0,0.92)'); g.addColorStop(1, 'rgba(0,0,0,0)');
			ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 1.22, 0, 7); ctx.fill();
			ctx.globalCompositeOperation = 'lighter';
			ctx.strokeStyle = 'rgba(255,170,80,0.35)'; ctx.lineWidth = R * 0.11; ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.stroke();
			ctx.strokeStyle = '#fff2d8'; ctx.lineWidth = (4 + Math.sin(now / 240)) * zd; ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.stroke();
			// your slingshot charge: an arc filling up along the way you came
			const d = mine ? Math.hypot(mine.x, mine.y) : 9999;
			if (d < reach * PIT_SPIN) {
				const a = Math.atan2(mine.y, mine.x); if (lastA !== null) sweep += wrap(a - lastA); lastA = a;
				const f = Math.min(1, Math.abs(sweep) / 6.283), rr = (rim + 55) * zd;
				ctx.globalCompositeOperation = 'source-over';
				ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 9 * zd; ctx.beginPath(); ctx.arc(0, 0, rr, 0, 7); ctx.stroke();
				if (f > 0.02) { ctx.strokeStyle = Math.abs(sweep) > SLING_FROM ? '#5cf0ff' : '#ffffff'; ctx.lineCap = 'round'; ctx.beginPath(); ctx.arc(0, 0, rr, a - Math.sign(sweep) * f * 6.283, a, sweep < 0); ctx.stroke(); }
			} else { sweep = 0; lastA = null; }
		}
		ctx.restore();
	}

	/* swallowed by the black hole: the body is whipped into orbit around it, spins faster and faster, is ripped to pieces, and the pieces go in one by one */
	const SINK = 3000; // ms
	function sink(s, now) {
		if (!s || s.pn < 2) return;
		const L = s.hist[(s.hs + s.hn - 1) % HIST], r = L.r, rim = Math.max(60, pit[0]), look = s.look, bits = [];
		const dir = L.x * Math.sin(L.a) - L.y * Math.cos(L.a) < 0 ? -1 : 1, step = Math.max(1, Math.ceil(s.pn / 130));
		const a0 = Math.atan2(L.y, L.x);
		let a = a0;
		for (let i = 0; i < s.pn; i += step) {
			const x = s.px[(s.ph + i) & s.mask], y = s.py[(s.ph + i) & s.mask];
			a += wrap(Math.atan2(y, x) - a);
			const k = bits.length;
			bits.push({ a: a, l: Math.hypot(x, y), to: a0 - dir * k * Math.max(SEG, r * 0.7) / (rim * 1.5), i: i, wide: 1.35 + k / 260 + Math.random() * 0.12, rip: 0.36 + Math.random() * 0.2, own: Math.random() - 0.5, out: Math.random(), fall: 0.68 + Math.random() * 0.24 });
		}
		sinking.push({ t0: now, r: r, dir: dir, bits: bits, col: s.color, face: s.face, skin: look ? look[0] : 0, paint: look && look[5] || 0 });
	}

	function drawSinking(now, zd, cw, ch) {
		const cx = cw / 2 - camX * zd, cy = ch / 2 - camY * zd, rim = Math.max(60, pitR);
		for (let q = sinking.length - 1; q >= 0; q--) {
			const s = sinking[q], f = (now - s.t0) / SINK, d = Math.max(2, Math.round(s.r * 2 * zd));
			if (f >= 1) { sinking.splice(q, 1); continue; }
			const whip = part(f, 0, 0.3), spin = s.dir * 44 * f * f; // about seven turns, most of them at the end
			for (let k = s.bits.length - 1; k >= 0; k--) {
				const b = s.bits[k], head = k === 0, rip = part(f, b.rip, b.rip + 0.3), end = head ? 0.8 : b.fall, fall = Math.max(0, Math.min(1, (f - end) / (1 - end) * (head ? 1 : 1.6)));
				if (fall >= 1) continue;
				const l = (b.l + (rim * (b.wide + rip * b.out * 0.9) - b.l) * whip) * (1 - fall * fall) + rim * 0.5 * fall * fall;
				const a = b.a + (b.to - b.a) * whip + spin * (1 + fall * 0.3) + b.own * rip * 5, x = cx + Math.cos(a) * l * zd, y = cy + Math.sin(a) * l * zd, col = s.paint ? paintAt(s.paint, now, b.i) : s.col;
				if (f > 0.15 && l > 1) { // speed streak behind it
					const len = Math.min(1.3, f * 1.4) * s.dir;
					ctx.globalAlpha = 0.28 * (1 - fall); ctx.strokeStyle = k % 4 ? col : '#fff2d8'; ctx.lineWidth = Math.max(1, d * (k % 4 ? 0.35 : 0.12)); ctx.lineCap = 'round';
					ctx.beginPath(); ctx.arc(cx, cy, l * zd, a - len, a, len < 0); ctx.stroke();
				}
				ctx.globalAlpha = 1;
				const long = 1 + rip * 0.9 + fall * 1.5; // stretched out along its way
				ctx.setTransform(1, 0, 0, 1, x, y);
				if (head) {
					if (s.face) { const z = s.r * 3.4 * zd * (1 - fall * 0.7); ctx.rotate(a * 2.3); ctx.drawImage(s.face, -z / 2, -z / 2, z, z); }
				} else {
					ctx.rotate(a + Math.PI / 2); ctx.scale(long * (1 - fall * 0.5), (1 - fall * 0.5) / Math.sqrt(long));
					ctx.drawImage(s.skin ? skinSprite(s.skin, col, d, b.i) : segSprite(col, d), -d / 2, -d / 2);
				}
				ctx.setTransform(1, 0, 0, 1, 0, 0);
			}
		}
	}

	/* party mode: the floor turns into a dance floor. Two beats a second at most, and slow and soft for people who asked for less motion */
	let partyAmt = 0, partyBeat = 0;
	function beatMs() { return calm.matches ? 3000 : 500; }
	function beat(now) { const f = (now % beatMs()) / beatMs(); return calm.matches ? 0 : Math.min(1, f * 6) * (1 - f); }
	function drawParty(now, fdt, zd, cw, ch) {
		partyAmt += ((party ? 1 : 0) - partyAmt) * (1 - Math.exp(-fdt / 600));
		if (partyAmt < 0.02) { partyAmt = 0; return; }
		const n = Math.floor(now / beatMs()), f = (now % beatMs()) / beatMs(), hx = cw / 2 - camX * zd, hy = ch / 2 - camY * zd, big = Math.max(cw, ch);
		ctx.save();
		ctx.beginPath(); ctx.arc(hx, hy, ARENA_R * zd, 0, Math.PI * 2); ctx.clip();
		// a slow wash of color over everything, breathing with the beat
		ctx.globalAlpha = partyAmt * (0.2 + 0.14 * beat(now));
		for (let i = 0; i < 3; i++) {
			const a = now / 1500 + i * 2.1, x = cw / 2 + Math.cos(a) * cw * 0.4, y = ch / 2 + Math.sin(a * 1.3) * ch * 0.4, g = ctx.createRadialGradient(x, y, 0, x, y, big * 0.55), c = hue(now / 12 + i * 120);
			g.addColorStop(0, c); g.addColorStop(1, c + '00');
			ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);
		}
		// tiles of the floor lighting up, other ones every beat, on the same grid drawBackground lays
		const tw = hexTile.width, th = hexTile.height, ox = Math.round(hx), oy = Math.round(hy), R = (HEX - 2) * zd, H2 = R * Math.sqrt(3) / 2, lit = [[], [], [], [], [], []];
		for (let i = Math.floor(-ox / tw) - 1; i * tw + ox < cw + tw; i++) for (let j = Math.floor(-oy / th) - 1; j * th + oy < ch + th; j++) for (let q = 0; q < 2; q++) {
			const v = Math.abs(Math.sin(i * 12.9898 + j * 78.233 + q * 37.7 + n * 4.137) * 43758.5453) % 1;
			if (v < 0.3) lit[Math.floor(v * 20)].push(ox + (i + q / 2) * tw, oy + (j + q / 2) * th);
		}
		ctx.globalAlpha = partyAmt * 0.6 * Math.min(1, f * 5) * (1 - f);
		for (let c = 0; c < 6; c++) {
			ctx.fillStyle = hue(c * 60 + n * 25); ctx.beginPath();
			for (let k = 0; k < lit[c].length; k += 2) {
				const x = lit[c][k], y = lit[c][k + 1];
				ctx.moveTo(x + R, y); ctx.lineTo(x + R / 2, y + H2); ctx.lineTo(x - R / 2, y + H2); ctx.lineTo(x - R, y); ctx.lineTo(x - R / 2, y - H2); ctx.lineTo(x + R / 2, y - H2);
			}
			ctx.fill();
		}
		for (let i = 0; i < 3; i++) { // rings pulsing out from the middle of the screen
			const e = (f + i) / 3;
			ctx.globalAlpha = partyAmt * 0.4 * (1 - e); ctx.strokeStyle = hue((n - i) * 70); ctx.lineWidth = (30 * (1 - e) + 4) * zd;
			ctx.beginPath(); ctx.arc(cw / 2, ch / 2, e * big * 0.65, 0, Math.PI * 2); ctx.stroke();
		}
		ctx.restore();
		if (party && !calm.matches && n !== partyBeat) { partyBeat = n; burst(camX + (Math.random() - 0.5) * cw / zd, camY + (Math.random() - 0.5) * ch / zd, COLORS[0], 1, now); } // confetti
	}

	const LIST = [];
	function bySize(a, b) { return a.draw.score - b.draw.score; }
	let miniAt = 0, nearAt = 0, viewZ = 1; // viewZ: css pixels per unit in the last frame

	/* the ones you can hear coming, louder the closer their head is */
	const EARSHOT = { cop: 1000, train: 1000, constrictor: 800, demon: 1100 };
	function listen(at) {
		for (const kind in EARSHOT) {
			let d = 1;
			if (at) for (const o of LIST) if (o.bot === KIND[kind]) {
				d = Math.min(d, Math.hypot(o.draw.x - at.x, o.draw.y - at.y) / EARSHOT[kind]);
				if (kind === 'train') for (let i = 0; i < o.pn; i += 4) { const j = (o.ph + i) & o.mask; d = Math.min(d, Math.hypot(o.px[j] - at.x, o.py[j] - at.y) / EARSHOT.train); } // all of its cars rattle by
			}
			SFX.hear(kind, Math.pow(1 - d, 1.5));
		}
		SFX.hear('microwave', at && zoneAt(at.x, at.y) === 'microwave' ? 1 : 0);
	}

	function render(now) {
		requestAnimationFrame(render);
		seeCards(now);
		headBudget = 2;
		const t0 = performance.now(), fdt = Math.min(100, now - (lastFrame || now));
		lastFrame = now;
		adapt(fdt, now);
		const cw = cv.width, ch = cv.height;
		zoom += (zoomT - zoom) * (1 - Math.exp(-fdt / ZOOM_EASE));
		let zd = zoom * Math.min(1, Math.max(0.7, Math.min(W, H) / 700)) * DPR * RS;
		if (tickOff === null) { drawBackground(zd, cw, ch); return; }
		const m = ouro ? pullOut(now) : 0, T = ouro ? Math.min(ouro.k, now / TICK_MS + tickOff - DELAY) : now / TICK_MS + tickOff - DELAY;

		// your own snake: predicted head, the correction from each new server state eased out over ~100ms
		const me = myId !== null ? snakes.get(myId) : null;
		const seen = watching ? snakes.get(watchId) : null, eye = seen ? stateAt(seen, T) : null; // observe mode: who the camera is on
		let mine = null;
		if (me && me.hn) {
			if (!ouro) predict(me, now);
			const keep = Math.exp(-fdt / 100);
			pred.offX *= keep; pred.offY *= keep; pred.offA *= keep;
			const L = me.hist[(me.hs + me.hn - 1) % HIST];
			mine = me.draw;
			setDraw(mine, L);
			mine.x = pred.x + pred.offX; mine.y = pred.y + pred.offY; mine.a = pred.a + pred.offA; mine.k = Infinity;
			camX = mine.x; camY = mine.y;
		} else if (eye) {
			const far = Math.hypot(eye.x - camX, eye.y - camY) > 1200, q = far ? 1 : 1 - Math.exp(-fdt / 90);
			camX += (eye.x - camX) * q; camY += (eye.y - camY) * q;
		} else {
			camX += (camT[0] - camX) * 0.08; camY += (camT[1] - camY) * 0.08;
		}
		if (ouro) {
			if (!mine) { camX = camT[0]; camY = camT[1]; }
			camX *= 1 - m; camY *= 1 - m;
			zd = Math.pow(zd, 1 - m) * Math.pow(Math.min(cw, ch) / (ARENA_R * 2.08), m);
		}

		if (OFF.has('floor')) { ctx.fillStyle = '#0d1330'; ctx.fillRect(0, 0, cw, ch); } else drawBackground(zd, cw, ch);
		if (m < 0.5) drawParty(now, fdt, zd, cw, ch);
		drawZones(now, zd, cw, ch);
		pitR += (pit[0] - pitR) * (1 - Math.exp(-fdt / 250)); pitReach += (pit[1] - pitReach) * (1 - Math.exp(-fdt / 250));
		if (m < 0.5) drawPit(now, zd, cw, ch, false);
		if (!OFF.has('orbs') && m < 0.5) drawOrbs(now, fdt, zd, cw, ch);
		drawHazards(now, zd, cw, ch);
		drawPowers(now, zd, cw, ch);
		LIST.length = 0;
		for (const s of snakes.values()) if (s !== me && stateAt(s, T)) LIST.push(s);
		LIST.sort(bySize);
		if (now - nearAt > 100) { nearAt = now; listen(ouro ? null : mine && playing ? mine : eye); }
		if (!OFF.has('snakes')) for (let i = 0; i < LIST.length; i++) {
			const s = LIST[i];
			if (s.bot === KIND.chicken) drawChicken(s, s.draw, now, zd, cw, ch);
			else if (s.bot === KIND.octopus) drawOcto(s, s.draw, now, zd, cw, ch);
			else if (s.arm) drawArm(s, s.draw, now, zd, cw, ch);
			else if (ouro && s.id === ouro.id) { // the train, fat enough to see from up there, shorter as it turns into gems
				const p = dissolved(now);
				if (p < 1) drawSnake(s, Object.assign({}, s.draw, { r: s.draw.r * (1 + m * 1.8), n: Math.max(2, Math.round(s.draw.n * (1 - p))), eat: 1 }), now, false, zd, cw, ch);
			} else drawSnake(s, s.draw, now, false, zd, cw, ch);
		}
		if (mine) drawSnake(me, mine, now, true, zd, cw, ch);
		if (sinking.length && m < 0.5) drawSinking(now, zd, cw, ch);
		if (m < 0.5) drawPit(now, zd, cw, ch, true, mine);
		drawDoors(now, zd, cw, ch, true);
		aimDoors(now, fdt, mine);
		if (parts.length) drawParts(now, zd, cw, ch);
		drawTrip(mine && playing && (mine.fx & FX.lsd), now, fdt, cw, ch);
		drawGlitch(mine && playing && zoneAt(mine.x, mine.y) === 'microwave', now, fdt, cw, ch);
		if (ouro) drawOuro(now, m, mine, zd, cw, ch);
		else if (!OFF.has('names')) drawNames(zd, cw, ch);
		ctx.setTransform(DPR * RS, 0, 0, DPR * RS, 0, 0);
		drawFxHud(now);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		if (now - miniAt > 100) { drawMini(mine || eye); miniAt = now; }
		viewZ = zd / (DPR * RS);
		steer(now);
		if (mine && playing && !ouro) {
			const edge = ARENA_R - Math.hypot(mine.x, mine.y);
			if (mine.boost && !wasBoost) SFX.boost();
			wasBoost = !!mine.boost;
			if (edge < 450 && now > warnAt) { SFX.warn(); warnAt = now + 250 + edge * 1.6; }
		}
		const js = performance.now() - t0;
		jsAvg += (js - jsAvg) * 0.05;
		if (showPerf) perfFrame(now, fdt, js);
	}

	/* F3: frame time overlay for testing */
	const perfEl = document.createElement('div');
	perfEl.id = 'perf';
	perfEl.hidden = true;
	document.body.appendChild(perfEl);
	let bytesAt = 0;
	function perfFrame(now, fdt, js) {
		frames++; frameMax = Math.max(frameMax, fdt); jsSum += js; jsMax = Math.max(jsMax, js);
		if (now - perfAt < 500) return;
		const secs = (now - perfAt) / 1000;
		perfEl.textContent = Math.round(frames / secs) + ' fps · frame max ' + frameMax.toFixed(1) + ' ms · js ' + (jsSum / frames).toFixed(2) + '/' + jsMax.toFixed(1) + ' ms\n' +
			((bytesIn - bytesAt) / 1024 / secs).toFixed(1) + ' KB/s · ping ' + Math.round(rtt) + ' ms · scale ' + RS.toFixed(1) + ' × ' + DPR + ' · ' + cv.width + '×' + cv.height + '\n' +
			snakes.size + ' snakes · ' + orbs.size + ' orbs · ' + sizedNew + ' new sprites';
		sizedNew = 0;
		perfAt = now; frames = 0; frameMax = 0; jsSum = 0; jsMax = 0; bytesAt = bytesIn;
	}
	function togglePerf() { showPerf = !showPerf; perfEl.hidden = !showPerf; perfAt = performance.now(); frames = 0; bytesAt = bytesIn; }
	if (/[?&]perf\b/.test(location.search)) togglePerf();
	const OFF = new Set(((location.search.match(/[?&]off=([\w,]+)/) || [])[1] || '').split(',')); // testing: ?off=floor,orbs,snakes,names,shadow

	/* ---------- input ---------- */

	let pointer = null, touchBoost = false, keyBoost = false, mouseBoost = false, useKeys = false, keysFresh = false, lastSteer = 0;
	let joy = null, joyA = null; // touch: a floating thumbstick wherever the thumb lands, so no finger sits over the snake's path
	const JOY_R = 56, JOY_DEAD = 9;
	const held = {};
	const LEFT = ['ArrowLeft', 'KeyA'], RIGHT = ['ArrowRight', 'KeyD'], BOOST = ['ArrowUp', 'KeyW', 'Space'];

	function steer(now) {
		if (!playing || myId === null) return;
		const me = snakes.get(myId);
		const dt = Math.min(0.1, (now - lastSteer) / 1000);
		lastSteer = now;
		if (sentA === null && pred.ok) angle = pred.a; // just spawned: straight on until something steers
		if (useKeys) {
			// turn the wanted heading at the snake's own turn rate (same formula as the server) while a key is held
			const last = me && me.hn ? me.hist[(me.hs + me.hn - 1) % HIST] : null;
			if (keysFresh && pred.ok) { angle = pred.a; keysFresh = false; }
			const dir = (LEFT.some(function (k) { return held[k]; }) ? -1 : 0) + (RIGHT.some(function (k) { return held[k]; }) ? 1 : 0);
			const rate = 5.2 / (1 + ((last ? last.r : 8) - 8) / 12);
			angle += dir * rate * dt;
			if (angle > Math.PI * 2) angle -= Math.PI * 2; else if (angle < 0) angle += Math.PI * 2;
		} else if (joyA !== null) angle = joyA;
		else if (pointer) angle = Math.atan2(pointer[1] - H / 2, pointer[0] - W / 2);
		boost = touchBoost || keyBoost || mouseBoost;
		const changed = sentA === null || Math.abs(angle - sentA) > 0.01 || boost !== sentB;
		if (changed && now - sentAt > 30) {
			send({ t: 'i', a: Math.round(angle * 1000) / 1000, b: boost ? 1 : 0 });
			sentA = angle; sentB = boost; sentAt = now;
			inputs.push([now, Math.round(angle * 1000) / 1000, boost ? 1 : 0]);
			while (inputs.length > 2 && inputs[1][0] < now - 2000) inputs.shift(); // keep the last one older than 2s as the baseline
		}
	}

	const remote = new URLSearchParams(location.search).get('remote'); // TV remote mode, ?remote=1 turns it on and ?remote=0 off, remembered in this browser
	if (remote !== null) localStorage.setItem('acid-snake-remote', remote);
	const REMOTE = localStorage.getItem('acid-snake-remote') === '1'; // An air mouse's pointer drifts with the hand, so only its arrow buttons steer
	cv.addEventListener('mousemove', function (e) { if (REMOTE) return; pointer = [e.clientX, e.clientY]; useKeys = false; joyA = null; });
	addEventListener('pointerdown', function () { SFX.unlock(); });
	cv.addEventListener('mousedown', function (e) { if (e.button === 0 || e.button === 2) mouseBoost = true; });
	addEventListener('mouseup', function () { mouseBoost = false; });
	cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });
	addEventListener('keydown', function (e) {
		SFX.unlock();
		if (e.code === 'F3') { e.preventDefault(); togglePerf(); return; }
		if (!playing && !$('dead').hidden && (e.code === 'Space' || e.code === 'Enter') && e.target.tagName !== 'INPUT') {
			e.preventDefault();
			if (!e.repeat && performance.now() - deadShown > AGAIN_GUARD) join(); // a boost key still held from the last life won't respawn
			return;
		}
		if (watching) {
			const go = { ArrowLeft: function () { nextWatch(-1); }, ArrowRight: function () { nextWatch(1); }, ArrowUp: function () { zoomWatch(1.25); }, ArrowDown: function () { zoomWatch(0.8); }, Equal: function () { zoomWatch(1.25); }, Minus: function () { zoomWatch(0.8); }, NumpadAdd: function () { zoomWatch(1.25); }, NumpadSubtract: function () { zoomWatch(0.8); }, Escape: showMenu }[e.code];
			if (go) { e.preventDefault(); go(); }
			return;
		}
		if (!playing || e.target.tagName === 'INPUT') return;
		if (BOOST.includes(e.code)) { keyBoost = true; e.preventDefault(); }
		if (LEFT.includes(e.code) || RIGHT.includes(e.code)) { held[e.code] = true; if (!useKeys) keysFresh = true; useKeys = true; e.preventDefault(); }
	});
	addEventListener('keyup', function (e) {
		if (BOOST.includes(e.code)) keyBoost = false;
		held[e.code] = false;
	});
	addEventListener('blur', function () { for (const k in held) held[k] = false; keyBoost = false; });
	function touches(e) {
		// the first finger down on the arena is the thumbstick: its start point is the centre and the drag sets the heading.
		// Dragging past the ring pulls the centre along, letting go keeps the snake on its last heading. A second finger boosts.
		e.preventDefault();
		if (watching) { watchTouch(e); return; }
		const t = e.targetTouches; // only fingers on the arena, not one resting on the boost button
		let f = null;
		for (let i = 0; i < t.length; i++) if (joy && t[i].identifier === joy.id) f = t[i];
		if (!f && t.length) { f = t[0]; joy = { id: f.identifier, ox: f.clientX, oy: f.clientY }; }
		if (f) {
			let dx = f.clientX - joy.ox, dy = f.clientY - joy.oy;
			const d = Math.hypot(dx, dy);
			if (d > JOY_R) { joy.ox = f.clientX - dx / d * JOY_R; joy.oy = f.clientY - dy / d * JOY_R; dx = dx / d * JOY_R; dy = dy / d * JOY_R; }
			if (d > JOY_DEAD) { joyA = Math.atan2(dy, dx); useKeys = false; }
			drawJoy(joy.ox, joy.oy, dx, dy);
		} else { joy = null; drawJoy(null); }
		touchBoost = t.length > 1;
	}
	const joyEl = $('joy'), knobEl = $('joy-knob');
	function drawJoy(x, y, dx, dy) {
		if (x === null) { joyEl.classList.remove('on'); return; }
		joyEl.style.transform = 'translate(' + (x - JOY_R) + 'px,' + (y - JOY_R) + 'px)';
		knobEl.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
		joyEl.classList.add('on');
	}
	// touch devices: show the boost button, unlock audio on the first tap (iOS wants touchend or click), no pinch or double tap zoom
	addEventListener('touchstart', function () { document.body.classList.add('touch'); }, { passive: true, capture: true });
	addEventListener('touchend', function () { SFX.unlock(); }, { passive: true, capture: true });
	addEventListener('click', function () { SFX.unlock(); }, { capture: true });
	document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
	document.addEventListener('dblclick', function (e) { e.preventDefault(); });
	document.addEventListener('visibilitychange', function () { if (!document.hidden) SFX.unlock(); });
	cv.addEventListener('touchstart', touches, { passive: false });
	cv.addEventListener('touchmove', touches, { passive: false });
	cv.addEventListener('touchend', touches, { passive: false });
	cv.addEventListener('touchcancel', touches, { passive: false });
	const bb = $('boost');
	bb.addEventListener('touchstart', function (e) { e.preventDefault(); keyBoost = true; bb.classList.add('on'); }, { passive: false });
	bb.addEventListener('touchend', function (e) { e.preventDefault(); keyBoost = false; bb.classList.remove('on'); }, { passive: false });

	/* ---------- observe mode: watch the arena without playing ---------- */

	function sendWatch() { send({ t: 'watch', id: watchId, z: Math.round(wide * 1000) / 1000 }); }
	function follow(id) { watchId = id; sendWatch(); }
	function startWatch() {
		SFX.unlock();
		overlay('');
		watching = true; watchId = 0; wide = 1;
		$('watch').hidden = $('sound').hidden = false;
		document.body.classList.add('watching');
		SFX.music(true);
		sendWatch();
	}
	function stopWatch() {
		if (!watching) return;
		watching = false;
		$('watch').hidden = true;
		$('banner').className = '';
		document.body.classList.remove('watching');
		send({ t: 'watch' });
	}
	function nextWatch(by) { // up and down the ranking
		if (!miniList.length) return;
		const i = miniList.findIndex(function (m) { return m[2] === watchId; });
		follow(miniList[md(i + by, miniList.length)][2]);
	}
	function zoomWatch(by) {
		wide = Math.max(0.25, Math.min(2.5, wide * by));
		clearTimeout(wideAt);
		wideAt = setTimeout(sendWatch, 40); // a wheel turns many times a frame
	}
	/* follow whoever is under the pointer */
	function pickWatch(x, y) {
		const px = camX + (x - W / 2) / viewZ, py = camY + (y - H / 2) / viewZ;
		let best = 30 / viewZ, id = 0;
		for (const s of LIST) {
			const st = s.draw, to = s.arm ? s.arm[1] : s.id;
			let d = Math.hypot(st.x - px, st.y - py) - st.r;
			for (let i = 0; i < s.pn; i += 2) { const j = (s.ph + i) & s.mask; d = Math.min(d, Math.hypot(s.px[j] - px, s.py[j] - py) - st.r); }
			if (d < best) { best = d; id = to; }
		}
		if (id) follow(id);
	}
	let pinch = 0, tap = null;
	function watchTouch(e) { // a tap picks a snake, two fingers zoom
		const t = e.targetTouches;
		if (t.length > 1) {
			const d = Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
			if (pinch) zoomWatch(d / pinch);
			pinch = d; tap = null;
		} else if (e.type === 'touchstart') tap = [t[0].clientX, t[0].clientY];
		else if (!t.length) { if (tap && e.type === 'touchend') pickWatch(tap[0], tap[1]); pinch = 0; tap = null; }
	}
	cv.addEventListener('wheel', function (e) { if (watching) { e.preventDefault(); zoomWatch(Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0012))); } }, { passive: false });
	cv.addEventListener('click', function (e) { if (watching) pickWatch(e.clientX, e.clientY); });
	$('top').addEventListener('pointerdown', function (e) { const li = e.target.closest('li'); if (watching && li) follow(+li.dataset.id); });
	$('open-watch').onclick = startWatch;
	$('w-prev').onclick = function () { nextWatch(-1); };
	$('w-next').onclick = function () { nextWatch(1); };
	$('w-in').onclick = function () { zoomWatch(1.25); };
	$('w-out').onclick = function () { zoomWatch(0.8); };
	$('w-exit').onclick = function () { showMenu(); };

	/* ---------- menus ---------- */

	function showMenu() {
		stopWatch();
		SFX.music(false);
		overlay('menu');
		$('hud').hidden = $('sound').hidden = true;
	}

	function openBoards() { openMine('boards'); loadLeaders(); }

	const BOARDS = [['best', 'length'], ['kills', 'kills'], ['traps', 'traps'], ['bosses', 'boss kills'], ['life', 'time alive'], ['crown', 'crown']];
	let boardBy = 'best';

	function clock(s) { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); }

	for (const [by, label] of BOARDS) {
		const b = document.createElement('button');
		b.type = 'button'; b.className = 'tab' + (by === boardBy ? ' on' : ''); b.textContent = label;
		b.onclick = function () {
			boardBy = by;
			for (const o of $('board-tabs').children) o.classList.toggle('on', o === b);
			loadLeaders();
		};
		$('board-tabs').appendChild(b);
	}

	function loadLeaders() {
		const by = boardBy;
		fetch('api/leaderboard?by=' + by).then(function (r) { return r.json(); }).then(function (rows) {
			if (by !== boardBy) return; // another board was picked meanwhile
			const t = $('leaders');
			t.textContent = '';
			if (!rows.length) { t.innerHTML = '<tr><td></td><td>nobody yet, be the first</td></tr>'; return; }
			rows.slice(0, 10).forEach(function (r, i) {
				const tr = document.createElement('tr'), name = document.createElement('button');
				name.type = 'button'; name.className = 'link'; name.textContent = r.name;
				name.onclick = function () { openPlayer(r.name); };
				[i + 1, name, by === 'life' || by === 'crown' ? clock(r.value) : r.value.toLocaleString()].forEach(function (v, j) {
					const td = document.createElement('td');
					td.append(v);
					if (j === 2) td.className = 'n';
					tr.appendChild(td);
				});
				t.appendChild(tr);
			});
		}).catch(function () {});
	}

	/* ---------- accounts, looks and challenges ---------- */

	let account = null, arcadeUrl = '', signup = false, captchaId = '', looks = null;

	function post(path, body) {
		return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
			.then(function (r) { return r.json().catch(function () { return { error: 'server error (' + r.status + ')' }; }); });
	}

	function loadMe() {
		return fetch('auth/me').then(function (r) { return r.json(); }).then(function (j) {
			account = j.user; arcadeUrl = j.arcade;
			$('auth-arcade').href = arcadeUrl;
			$('auth-shared').hidden = !arcadeUrl;
		}).catch(function () {}).then(renderWho);
	}

	function renderWho() {
		const who = $('who');
		who.textContent = '';
		$('open-auth').hidden = !!account;
		$('name').hidden = !!account;
		if (!arcadeUrl) { // this server keeps its own accounts
			if (!account) { who.textContent = 'playing as a guest'; return; }
			const b = document.createElement('b'), out = document.createElement('button');
			b.textContent = account.name;
			out.type = 'button'; out.className = 'link'; out.textContent = 'sign out';
			out.onclick = function () { post('auth/logout').then(function () { location.reload(); }); };
			who.append('playing as ', b, out);
			return;
		}
		const a = document.createElement('a'); a.href = arcadeUrl; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'acid arcade';
		if (account) { // signing out is done on the arcade
			const b = document.createElement('b'); b.textContent = account.name;
			who.append('playing as ', b, ' on ', a);
		} else who.append('playing as a guest · sign in with ', a);
	}

	function setMode(up) {
		signup = up;
		$('tab-login').classList.toggle('on', !up); $('tab-signup').classList.toggle('on', up);
		$('captcha-box').hidden = !up;
		$('auth-go').textContent = up ? 'CREATE ACCOUNT' : 'SIGN IN';
		$('auth-title').textContent = up ? 'SIGN UP' : 'SIGN IN';
		$('a-pass').autocomplete = up ? 'new-password' : 'current-password';
		$('auth-err').textContent = '';
		if (up) newCaptcha();
	}

	function newCaptcha() {
		$('a-captcha').value = '';
		fetch('auth/captcha').then(function (r) { return r.json(); }).then(function (j) {
			if (j.error) { $('auth-err').textContent = j.error; return; }
			captchaId = j.captcha_id;
			$('captcha-img').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(j.svg); // an <img>, so nothing in the SVG can run
		}).catch(function () { $('auth-err').textContent = 'could not load a captcha'; });
	}

	function overlay(id) {
		for (const o of ['menu', 'auth', 'profile', 'challenges', 'achievements', 'howto', 'boards', 'player', 'dead']) $(o).hidden = o !== id;
	}

	$('open-auth').onclick = function () { overlay('auth'); setMode(false); $('a-user').focus(); };
	$('auth-back').onclick = showMenu;
	$('tab-login').onclick = function () { setMode(false); };
	$('tab-signup').onclick = function () { setMode(true); };
	$('captcha-new').onclick = newCaptcha;
	$('auth-form').addEventListener('submit', function (e) {
		e.preventDefault();
		const body = { username: $('a-user').value.trim(), password: $('a-pass').value };
		if (signup) { body.captcha_id = captchaId; body.captcha = $('a-captcha').value.trim(); }
		$('auth-go').disabled = true;
		post(signup ? 'auth/signup' : 'auth/login', body).then(function (j) {
			$('auth-go').disabled = false;
			if (j.error) { $('auth-err').textContent = j.error; if (signup) newCaptcha(); return; }
			location.reload(); // the websocket picks up the new session when it connects
		}).catch(function () { $('auth-go').disabled = false; $('auth-err').textContent = 'could not reach the server'; });
	});

	const SLOT_NAMES = { skin: 'SKINS', hat: 'HATS', trail: 'TRAILS', burst: 'DEATH BURSTS', item: 'ITEMS', paint: 'ANIMATED COLORS' };
	const STAT_NAMES = [['best', 'longest'], ['kills', 'kills'], ['games', 'lives'], ['longest_life', 'longest life'], ['life_kills', 'most kills in a life'], ['biggest_kill', 'biggest kill'], ['powerups', 'power-ups'], ['traps', 'snakes trapped'], ['multi_traps', 'most trapped at once'], ['bosses', 'boss kills'], ['crown', 'longest crown'], ['challenges', 'challenges done']];

	/* the pages about you: looks, challenges, achievements and stats */
	function openMine(id) {
		overlay(id);
		$('p-err').textContent = '';
		fetch('api/me').then(function (r) { return r.json(); }).then(function (j) { looks = j; renderProfile(); }).catch(function () { $('p-err').textContent = 'could not load your profile'; });
	}

	/* the looks dropdowns: one open at a time */
	let openSlot = 'color';
	$('profile').addEventListener('click', function (e) {
		const head = e.target.closest('summary');
		if (!head) return;
		e.preventDefault();
		const drop = head.parentNode;
		openSlot = drop.open ? '' : drop.dataset.slot;
		for (const d of $('profile').querySelectorAll('.drop')) d.open = d.dataset.slot === openSlot;
		if (drop.open) drop.scrollIntoView({ block: 'start' });
	});

	function renderProfile() {
		const j = looks, signed = !!j.user;
		const guest = function (what) { return 'sign in to ' + what; };
		$('p-who').textContent = signed ? 'pick a look for your next life. new looks unlock as you play' : guest('unlock looks');
		$('c-who').textContent = signed ? 'new ones every day' : guest('take on the daily challenges');
		$('a-who').textContent = signed ? j.achieved.filter(function (c) { return c.have; }).length + ' of ' + j.achieved.length + ' unlocked' : guest('earn achievements');
		$('s-who').textContent = guest('save your stats');
		$('s-who').hidden = !!j.stats;
		const ul = $('p-challenges');
		ul.textContent = '';
		for (const c of j.challenges) {
			const li = document.createElement('li');
			li.className = c.done ? 'done' : '';
			li.textContent = c.text;
			ul.appendChild(li);
		}
		const box = $('p-looks'), scroll = box.parentNode, top = scroll.scrollTop;
		box.textContent = '';
		dropCards();
		for (const group of j.unlocks.filter(function (g) { return g.slot === 'paint'; }).concat(j.unlocks.filter(function (g) { return g.slot !== 'paint'; }))) { // animated colors right under the colors
			const slot = group.slot;
			const drop = document.createElement('details'), h = document.createElement('summary'), count = document.createElement('small');
			drop.className = 'drop'; drop.dataset.slot = slot; drop.open = slot === openSlot;
			count.textContent = group.items.filter(function (u) { return u.have; }).length + '/' + group.items.length;
			h.append(SLOT_NAMES[slot] || slot.toUpperCase(), count);
			drop.appendChild(h);
			const row = document.createElement('div'); row.className = 'looks';
			const opts = [{ key: '', label: slot === 'skin' ? 'Plain' : 'None', need: '', have: true }].concat(group.items);
			for (const u of opts) {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'look' + ((j.look[slot] || '') === u.key ? ' sel' : '') + (u.have && (signed || !u.key) ? '' : ' locked');
				b.appendChild(lookIcon(slot, opts.indexOf(u)));
				const t = document.createElement('b'); t.textContent = u.label; b.appendChild(t);
				if (u.need) { const n = document.createElement('small'); n.textContent = u.have ? 'unlocked' : u.need; b.appendChild(n); }
				if (u.at) b.appendChild(meter(u.at));
				b.disabled = !(u.have && signed);
				b.onclick = function () { pickLook(slot, u.key); };
				row.appendChild(b);
			}
			drop.appendChild(row);
			box.appendChild(drop);
		}
		scroll.scrollTop = top; // picking a look draws the list again, stay where we were
		$('p-stats').hidden = !j.stats;
		fillStats('p-stats', 'p-achieved', j);
	}

	const TIERS = ['', 'easy', 'tricky', 'hard', 'insane'];

	/* how far along something is: a bar with the numbers under it */
	function meter(at) {
		const m = document.createElement('span'), bar = document.createElement('progress'), n = document.createElement('small');
		m.className = 'meter';
		bar.max = at[1]; bar.value = at[0];
		n.textContent = at[2] ? clock(at[0]) + ' / ' + clock(at[1]) : at[0].toLocaleString() + ' / ' + at[1].toLocaleString();
		m.append(bar, n);
		return m;
	}

	/* a player's stats and achievements, yours or someone's from the leaderboards */
	function fillStats(stats, achieved, j) {
		const g = $(stats), a = $(achieved);
		g.textContent = a.textContent = '';
		const groups = new Map();
		for (const c of j.achieved) { if (!groups.has(c.group)) groups.set(c.group, []); groups.get(c.group).push(c); }
		for (const [group, list] of groups) {
			const drop = document.createElement('details'), h = document.createElement('summary'), count = document.createElement('small'), ul = document.createElement('ul');
			drop.className = 'drop'; ul.className = 'checks';
			count.textContent = list.filter(function (c) { return c.have; }).length + '/' + list.length;
			h.append(group, count);
			for (const c of list) {
				const li = document.createElement('li'), n = document.createElement('small'), tier = document.createElement('em');
				li.className = c.have ? 'done' : '';
				n.textContent = c.need;
				tier.className = 't' + c.tier; tier.textContent = TIERS[c.tier];
				li.append(c.name, tier, document.createElement('br'), n);
				if (c.at) li.appendChild(meter(c.at));
				ul.appendChild(li);
			}
			drop.append(h, ul);
			a.appendChild(drop);
		}
		if (j.stats) for (const [k, label] of STAT_NAMES) {
			const d = document.createElement('div'), b = document.createElement('b'), l = document.createElement('span');
			b.textContent = k === 'longest_life' || k === 'crown' ? clock(j.stats[k]) : j.stats[k].toLocaleString();
			l.textContent = label;
			d.append(b, l);
			g.appendChild(d);
		}
	}

	function openPlayer(name) {
		fetch('api/player?name=' + encodeURIComponent(name)).then(function (r) { return r.json(); }).then(function (j) {
			if (j.error) return;
			$('pl-name').textContent = j.name;
			fillStats('pl-stats', 'pl-achieved', j);
			overlay('player');
		}).catch(function () {});
	}

	function pickLook(slot, key) {
		const want = Object.assign({}, looks.look);
		want[slot] = key;
		post('api/look', want).then(function (j) {
			if (j.error) { $('p-err').textContent = j.error; return; }
			looks.look = j.look;
			renderProfile();
		});
	}

	/* orbs fly out of a menu button when it is pressed */
	function pop(e) {
		const b = e.target.closest('.menu-grid button, #play');
		if (!b || calm.matches || !b.animate) return;
		const r = b.getBoundingClientRect(), x = e.clientX || r.left + r.width / 2, y = e.clientY || r.top + r.height / 2;
		const cols = [getComputedStyle(b).getPropertyValue('--c').trim() || '#5ce065', '#ffe14d', '#ffffff', COLORS[Math.floor(Math.random() * COLORS.length)]];
		for (let i = 0; i < 14; i++) {
			const o = document.createElement('i'), a = i / 14 * Math.PI * 2 + Math.random() * 0.4, d = 50 + Math.random() * 70;
			o.className = 'orb';
			o.style.left = x + 'px'; o.style.top = y + 'px'; o.style.color = cols[i % cols.length];
			document.body.appendChild(o);
			o.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'translate(' + Math.cos(a) * d + 'px,' + (Math.sin(a) * d + 26) + 'px) scale(0.2)', opacity: 0 }], { duration: 450 + Math.random() * 250, easing: 'cubic-bezier(0.15, 0.7, 0.4, 1)' }).onfinish = function () { o.remove(); };
		}
	}
	$('menu').addEventListener('click', pop);

	$('open-profile').onclick = function () { openMine('profile'); };
	$('profile-back').onclick = showMenu;
	$('open-challenges').onclick = function () { openMine('challenges'); };
	$('challenges-back').onclick = showMenu;
	$('open-achievements').onclick = function () { openMine('achievements'); };
	$('achievements-back').onclick = showMenu;
	$('player-back').onclick = openBoards; // players open from the leaderboard
	$('open-boards').onclick = openBoards;
	$('boards-back').onclick = showMenu;
	$('open-howto').onclick = function () { overlay('howto'); };
	$('howto-back').onclick = showMenu;

	function toast(msg, quiet) {
		const t = document.createElement('div');
		t.className = 'toast';
		t.textContent = msg;
		$('toasts').appendChild(t);
		if (!quiet) SFX.power('double');
		setTimeout(function () { t.remove(); }, 4500);
	}

	COLORS.forEach(function (col) {
		const b = document.createElement('button');
		b.type = 'button';
		b.style.background = col; b.style.color = col;
		if (col === color) b.className = 'sel';
		b.onclick = function () {
			color = col; localStorage.setItem('snake.color', col);
			document.querySelectorAll('#colors button').forEach(function (x) { x.className = x === b ? 'sel' : ''; });
		};
		$('colors').appendChild(b);
	});

	$('name').value = localStorage.getItem('snake.name') || '';
	$('play').onclick = function () { localStorage.setItem('snake.name', $('name').value.trim()); $('login-err').textContent = ''; join(); };
	$('name').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('play').click(); });
	$('again').onclick = join;
	$('dead').addEventListener('click', function (e) { // tap anywhere on the game over screen, except MENU
		if (e.target.id !== 'tomenu' && e.target.id !== 'again' && performance.now() - deadShown > AGAIN_GUARD) join();
	});
	$('tomenu').onclick = showMenu;

	const mute = $('mute');
	function renderMute() { mute.textContent = SFX.isMuted() ? 'sound off' : 'sound on'; mute.classList.toggle('off', SFX.isMuted()); }
	mute.onclick = function () { SFX.toggle(); renderMute(); mute.blur(); };
	renderMute();
	const music = $('music');
	function renderMusic() { music.textContent = SFX.isQuiet() ? 'music off' : 'music on'; music.classList.toggle('off', SFX.isQuiet()); }
	music.onclick = function () { SFX.toggleMusic(); renderMusic(); music.blur(); };
	renderMusic();

	function renderPowerHelp() {
		const ul = $('powers');
		ul.textContent = '';
		for (const k in POWER_HELP) {
			const li = document.createElement('li'), img = document.createElement('img'), txt = document.createElement('span'), b = document.createElement('b'), d = document.createElement('small');
			img.src = powerSprite(k).toDataURL();
			img.alt = '';
			b.textContent = k;
			d.textContent = POWER_HELP[k];
			txt.append(b, d);
			li.append(img, txt);
			ul.appendChild(li);
		}
	}
	(document.fonts ? document.fonts.ready : Promise.resolve()).then(function () { delete powerSprites.double; renderPowerHelp(); });

	addEventListener('resize', resize);
	resize();
	loadMe().then(connect); // after the sign-in check, so the socket carries the session
	requestAnimationFrame(render);
})();

/* ---------- keep the screen on ---------- */

(function () {
	if (!navigator.wakeLock) return;
	let lock = null;
	function hold() { // the browser lets go when the page is hidden, and some only allow it after a tap
		if (lock || document.hidden) return;
		navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () {});
	}
	document.addEventListener('visibilitychange', hold);
	document.addEventListener('click', hold);
	document.addEventListener('touchend', hold);
	hold();
})();
