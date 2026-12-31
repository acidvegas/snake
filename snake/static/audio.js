/* snake - Developed by acidvegas (https://github.com/acidvegas)
   Sound effects (WebAudio): synthesized, apart from the siren, the train and the microwave, which are recordings in sounds/. The context is only made after a user gesture. */
window.SFX = (function () {
	'use strict';

	let ac = null, out = null, noise = null, unlocked = false, muted = localStorage.getItem('snake.muted') === '1';

	function unlock() {
		if (!ac) {
			const AC = window.AudioContext || window.webkitAudioContext;
			if (!AC) return;
			ac = new AC();
			out = ac.createGain();
			out.gain.value = muted ? 0 : 0.5;
			const comp = ac.createDynamicsCompressor();
			out.connect(comp);
			comp.connect(ac.destination);
			noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
			const d = noise.getChannelData(0);
			for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
			loadClips();
		}
		if (ac.state === 'suspended' || ac.state === 'interrupted') ac.resume();
		if (!unlocked) { // iOS Safari: playing a silent buffer inside the gesture is what actually unlocks output
			unlocked = true;
			const s = ac.createBufferSource();
			s.buffer = ac.createBuffer(1, 1, 22050);
			s.connect(ac.destination);
			s.start(0);
		}
	}

	function ready() { return ac && !muted && ac.state !== 'closed'; }

	/* one enveloped oscillator: type, start and end frequency, length, peak volume, delay */
	function tone(type, f0, f1, len, vol, at) {
		const t = ac.currentTime + (at || 0), o = ac.createOscillator(), g = ac.createGain();
		o.type = type;
		o.frequency.setValueAtTime(f0, t);
		o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + len);
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
		g.gain.exponentialRampToValueAtTime(0.0001, t + len);
		o.connect(g); g.connect(out);
		o.start(t); o.stop(t + len + 0.02);
	}

	/* filtered noise burst with a sweeping band pass */
	function hiss(f0, f1, len, vol, q) {
		const t = ac.currentTime, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
		s.buffer = noise;
		f.type = 'bandpass';
		f.Q.value = q || 1.5;
		f.frequency.setValueAtTime(f0, t);
		f.frequency.exponentialRampToValueAtTime(f1, t + len);
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(vol, t + len * 0.3);
		g.gain.exponentialRampToValueAtTime(0.0001, t + len);
		s.connect(f); f.connect(g); g.connect(out);
		s.start(t); s.stop(t + len + 0.02);
	}

	/* ---------- music: a fast techno loop, written note by note a moment ahead ---------- */

	const STEP = 60 / 138 / 4, ROOTS = [45, 41, 48, 43]; // a 16th at 138 bpm, and one root per bar: A F C G
	const BASS = [0, 0, 12, 0, 0, 12, 0, 7, 0, 0, 12, 0, 10, 0, 12, 7], ARP = [0, 7, 12, 15, 12, 7, 19, 15], MAJOR = [0, 7, 12, 16, 12, 7, 19, 16];
	const LEADS = [[76, 0, 0, 76, 0, 74, 0, 72, 0, 0, 74, 0, 76, 0, 79, 0], [81, 0, 0, 79, 0, 0, 76, 0, 74, 0, 76, 0, 72, 0, 0, 0], [79, 0, 76, 0, 0, 79, 0, 81, 0, 0, 79, 0, 76, 0, 74, 0], [74, 0, 74, 0, 79, 0, 0, 78, 0, 79, 0, 83, 0, 81, 0, 79]];
	let songOn = false, songBus = null, songTimer = 0, songStep = 0, songAt = 0, quiet = localStorage.getItem('snake.music') === '0';

	function hz(n) { return 440 * Math.pow(2, (n - 69) / 12); }

	/* one note of the song through a low pass that closes as it fades */
	function note(type, n, t, len, vol, open, bend) {
		const o = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain();
		o.type = type; o.frequency.setValueAtTime(bend || hz(n), t);
		if (bend) o.frequency.exponentialRampToValueAtTime(hz(n), t + 0.09);
		f.type = 'lowpass'; f.Q.value = 6; f.frequency.setValueAtTime(open, t); f.frequency.exponentialRampToValueAtTime(Math.max(120, open * 0.25), t + len);
		g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
		o.connect(f); f.connect(g); g.connect(songBus);
		o.start(t); o.stop(t + len + 0.02);
	}

	/* hats, claps and rolls */
	function drum(type, freq, t, len, vol) {
		const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
		s.buffer = noise; f.type = type; f.frequency.value = freq; f.Q.value = 0.8;
		g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
		s.connect(f); f.connect(g); g.connect(songBus);
		s.start(t, Math.random() * 0.5); s.stop(t + len + 0.02);
	}

	/* eight parts of four bars: it builds up, breaks down, rolls and drops again */
	function songNotes(i, t) {
		const s = i % 16, bar = Math.floor(i / 16) % 4, p = Math.floor(i / 64) % 8, root = ROOTS[bar], calm = p === 4, roll = p === 5;
		const sweep = 500 + 1500 * (0.5 - 0.5 * Math.cos(i / 128 * Math.PI * 2));
		if (!calm && s % 4 === 0 && !(roll && bar === 3)) note('sine', 28, t, 0.24, 0.85, 4000, 190); // kick
		if (!calm || bar > 1) note('sawtooth', root - 12 + BASS[s], t, STEP * 1.1, s % 4 ? 0.2 : 0.1, sweep); // bass, ducking under the kick
		if (p > 0 && !calm && s % 4 === 2) drum('highpass', 7500, t, 0.13, 0.2); // open hat
		if (p > 1 && !calm) drum('highpass', 9500, t, 0.03, s % 2 ? 0.05 : 0.09);
		if (p > 0 && !calm && !roll && s % 8 === 4) drum('bandpass', 1700, t, 0.16, 0.38); // clap
		if (roll && (bar === 3 || s % (bar === 2 ? 2 : 4) === 0)) drum('bandpass', 1400 + bar * 500 + s * 30, t, 0.07, 0.1 + bar * 0.05);
		if (p > 1) note('square', root + 12 + (bar ? MAJOR : ARP)[i % 8], t, STEP * 1.6, calm ? 0.06 : 0.04, calm ? 2600 : 1200 + sweep);
		if ((p === 3 || p > 5) && LEADS[bar][s]) note('sawtooth', LEADS[bar][s] + (p === 7 && s > 7 ? 12 : 0), t, STEP * 2.6, 0.075, 3800);
	}

	function songLoop() {
		if (!ready() || document.hidden) return;
		if (songAt < ac.currentTime) songAt = ac.currentTime + 0.06; // late, or back from another tab
		while (songAt < ac.currentTime + 0.25) { songNotes(songStep++, songAt); songAt += STEP; }
	}

	function song(on) {
		songOn = on;
		clearInterval(songTimer);
		if (songBus) { const b = songBus; b.gain.setTargetAtTime(0, ac.currentTime, 0.08); setTimeout(function () { b.disconnect(); }, 600); songBus = null; }
		if (!on || quiet || !ac) return;
		songBus = ac.createGain(); songBus.gain.value = 0.34; songBus.connect(out);
		songStep = 0; songAt = 0;
		songTimer = setInterval(songLoop, 60);
	}

	/* ---------- what the dangerous ones sound like close by: each runs while it is in earshot, louder the closer it is ---------- */

	const voices = {};

	function filter(type, freq, q) { const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
	function drive(k) { const w = ac.createWaveShaper(), c = new Float32Array(257); for (let i = 0; i < 257; i++) c[i] = Math.tanh((i / 128 - 1) * k); w.curve = c; return w; }
	function osc(type, f, all) { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; all.push(o); return o; }
	function swing(rate, depth, param, all, type) { const o = osc(type || 'sine', rate, all), g = ac.createGain(); g.gain.value = depth; o.connect(g); g.connect(param); }
	function looped(secs, fill, all) { const b = ac.createBuffer(1, Math.round(ac.sampleRate * secs), ac.sampleRate), s = ac.createBufferSource(); fill(b.getChannelData(0), ac.sampleRate); s.buffer = b; s.loop = true; all.push(s); return s; }
	function chain() { for (let i = 1; i < arguments.length; i++) arguments[i - 1].connect(arguments[i]); return arguments[arguments.length - 1]; }

	/* the recordings, fetched with the first sound. The looped ones carry a bit of their own end and start on either side, so the padding an mp3 decoder adds is never heard */
	const CLIPS = { siren: 10.65, train: 12, microwave: 10.0892, whistle: 0 }, CLIP_V = document.currentScript.src.split('?')[1] || ''; // seconds in the loop
	const clips = {};
	let tootAt = 0;

	function loadClips() {
		for (const name in CLIPS) fetch('static/sounds/' + name + '.mp3?' + CLIP_V).then(function (r) { return r.arrayBuffer(); }).then(function (b) { ac.decodeAudioData(b, function (d) { clips[name] = d; }, function () { }); }).catch(function () { });
	}

	function recording(name, vol, to, all) {
		const s = ac.createBufferSource(), g = ac.createGain();
		s.buffer = clips[name]; s.loop = true; s.loopStart = 0.1; s.loopEnd = 0.1 + CLIPS[name];
		g.gain.value = vol;
		chain(s, g, to);
		all.push(s);
	}

	/* the train's whistle, once, as recorded */
	function toot(to) {
		if (!clips.whistle) return;
		const s = ac.createBufferSource(), g = ac.createGain();
		s.buffer = clips.whistle;
		g.gain.value = 0.5;
		chain(s, g, to);
		s.start();
	}

	const NEEDS = { cop: 'siren', train: 'train', microwave: 'microwave' }; // the recording a voice is made of
	const VOICES = {
		/* a real police siren: a wail, a yelp and round again */
		cop: function (to, all) { recording('siren', 0.55, to, all); },
		/* a real steam engine working, see also toot() */
		train: function (to, all) { recording('train', 0.5, to, all); },
		/* a real microwave running, while you are inside its zone */
		microwave: function (to, all) { recording('microwave', 0.8, to, all); },
		/* a rattlesnake: about fifty dry clicks a second that swell and sag, and a long breathy hiss over it now and then */
		constrictor: function (to, all) {
			const rattle = looped(4, function (d, sr) {
				for (let t = 0; t < 3.98; t += 1 / (52 + 7 * Math.sin(t * Math.PI))) {
					const at = Math.floor(t * sr), loud = (0.6 + 0.4 * Math.random()) * (0.7 + 0.3 * Math.sin(t * Math.PI));
					for (let i = 0; i < sr * 0.016 && at + i < d.length; i++) d[at + i] += (Math.random() * 2 - 1) * loud * Math.exp(-i / (sr * 0.0032));
				}
			}, all);
			const hissing = looped(7, function (d, sr) { for (let i = 0; i < d.length; i++) { const t = i / sr, e = t < 2.4 ? Math.min(1, t / 0.25) * Math.pow(1 - t / 2.4, 0.8) : 0; d[i] = (Math.random() * 2 - 1) * e; } }, all);
			const a = ac.createGain(), b = ac.createGain();
			a.gain.value = 0.55; b.gain.value = 0.4;
			chain(rattle, filter('highpass', 2600, 0.7), filter('peaking', 7200, 1), a, to);
			chain(hissing, filter('highpass', 3200, 0.7), filter('lowpass', 9000, 0.5), b, to);
		},
		/* the demon: a throat growl far too low to be anyone's, a second voice a sour interval above it, and whispering */
		demon: function (to, all) {
			const throat = drive(5), rough = ac.createGain(), vol = ac.createGain(), echo = ac.createDelay(1), back = ac.createGain();
			rough.gain.value = 0.55;
			swing(23, 0.3, rough.gain, all); swing(0.37, 0.25, rough.gain, all);
			for (const [f, v] of [[46, 0.5], [48.7, 0.4], [65, 0.25], [92.6, 0.16]]) { const o = osc('sawtooth', f, all), g = ac.createGain(); g.gain.value = v; swing(0.13 + f / 700, f * 0.09, o.frequency, all); chain(o, g, rough); }
			rough.connect(throat);
			vol.gain.value = 0.42; echo.delayTime.value = 0.37; back.gain.value = 0.45;
			for (const [f, q, wide] of [[190, 3, 60], [520, 5, 190], [1050, 7, 300]]) { const m = filter('bandpass', f, q); swing(0.21 + f / 5000, wide, m.frequency, all); chain(throat, m, vol); } // a mouth opening and closing
			const breath = looped(5, function (d, sr) { for (let i = 0; i < d.length; i++) { const t = i / sr; d[i] = (Math.random() * 2 - 1) * Math.pow(Math.max(0, Math.sin(t * Math.PI * 2 / 2.5)), 2) * (0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 6.4) * Math.sin(t * Math.PI * 2 * 1.6)); } }, all);
			const air = filter('bandpass', 1900, 3), w = ac.createGain();
			w.gain.value = 0.5; swing(0.8, 700, air.frequency, all);
			chain(breath, air, w, vol);
			chain(vol, to); chain(vol, echo, back, to); back.connect(echo);
		}
	};

	/* how loud one of them is right now, 0 to 1 */
	function hear(kind, level) {
		let v = voices[kind];
		if (!ready() || document.hidden) level = 0;
		if (!v) {
			if (!level || (NEEDS[kind] && !clips[NEEDS[kind]])) return;
			v = voices[kind] = { bus: ac.createGain(), all: [] };
			v.bus.gain.value = 0; v.bus.connect(out);
			VOICES[kind](v.bus, v.all);
			for (const o of v.all) o.start();
		}
		if (level && kind === 'train' && ac.currentTime > tootAt) { tootAt = ac.currentTime + 15 + Math.random() * 15; toot(v.bus); }
		if (level) { v.gone = 0; v.bus.gain.setTargetAtTime(level, ac.currentTime, 0.2); return; }
		if (!v.gone) { v.gone = ac.currentTime; v.bus.gain.setTargetAtTime(0, ac.currentTime, 0.25); }
		else if (ac.currentTime - v.gone > 1.5) { for (const o of v.all) o.stop(); v.bus.disconnect(); delete voices[kind]; }
	}

	let lastPop = 0;

	return {
		unlock: unlock,
		isMuted: function () { return muted; },
		toggle: function () {
			muted = !muted;
			localStorage.setItem('snake.muted', muted ? '1' : '0');
			unlock();
			if (out) out.gain.value = muted ? 0 : 0.5;
			return muted;
		},
		music: function (on) { if (on !== songOn || (on && !songBus)) song(on); },
		isQuiet: function () { return quiet; },
		toggleMusic: function () {
			quiet = !quiet;
			localStorage.setItem('snake.music', quiet ? '0' : '1');
			unlock();
			song(songOn);
			return quiet;
		},
		hear: hear,
		/* a katana through a body */
		slice: function () {
			if (!ready()) return;
			hiss(7000, 1400, 0.22, 0.4, 2);
			tone('triangle', 3200, 2500, 0.5, 0.08);
			tone('sine', 5100, 4700, 0.4, 0.04);
		},
		cluck: function () {
			if (!ready()) return;
			[0, 0.13, 0.26, 0.42].forEach(function (at, i) { tone('sawtooth', i < 3 ? 520 : 480, i < 3 ? 380 : 980, i < 3 ? 0.07 : 0.3, 0.1, at); });
		},
		/* soft bubbly pop, a semitone higher per orb in a streak */
		eat: function (streak) {
			if (!ready() || ac.currentTime - lastPop < 0.045) return;
			lastPop = ac.currentTime;
			const f = 420 * Math.pow(2, Math.min(streak, 24) / 12);
			tone('sine', f, f * 1.9, 0.09, 0.22);
			tone('triangle', f * 2, f * 3, 0.05, 0.05);
		},
		boost: function () {
			if (!ready()) return;
			hiss(300, 2400, 0.35, 0.25, 1.2);
			tone('sine', 140, 260, 0.3, 0.08);
		},
		kill: function () {
			if (!ready()) return;
			[523, 659, 784, 1047].forEach(function (f, i) { tone('square', f, f, 0.12, 0.07, i * 0.06); tone('sine', f * 2, f * 2, 0.1, 0.05, i * 0.06); });
			hiss(2000, 6000, 0.3, 0.08, 0.8);
		},
		death: function () {
			if (!ready()) return;
			tone('sawtooth', 440, 55, 0.9, 0.12);
			tone('sine', 220, 40, 1.0, 0.2);
			hiss(1200, 120, 0.7, 0.2, 0.7);
		},
		join: function () {
			unlock();
			if (!ready()) return;
			[392, 523, 659, 784].forEach(function (f, i) { tone('triangle', f, f * 1.01, 0.16, 0.14, i * 0.07); });
		},
		/* picking up a power-up: a sparkly rise, with a voice per kind */
		power: function (kind) {
			if (!ready()) return;
			if (kind === 'repel') { [330, 262, 208, 156].forEach(function (f, i) { tone('square', f, f * 0.94, 0.16, 0.07, i * 0.09); }); return; } // this one is bad news
			const base = { magnet: 330, speed: 523, ghost: 262, double: 440, shield: 392, frenzy: 587 }[kind] || 440;
			const type = { magnet: 'square', speed: 'sawtooth', ghost: 'sine', double: 'triangle', shield: 'triangle', frenzy: 'square' }[kind] || 'sine';
			[1, 1.25, 1.5, 2].forEach(function (m, i) { tone(type, base * m, base * m * 1.02, 0.14, type === 'sine' ? 0.16 : 0.07, i * 0.05); });
			if (kind === 'ghost') tone('sine', 600, 300, 0.6, 0.08, 0.1);
			if (kind === 'speed') hiss(400, 4000, 0.4, 0.15, 1);
			if (kind === 'frenzy') hiss(3000, 8000, 0.5, 0.1, 0.6);
		},
		/* a power-up running out (or a shield popping): a falling version of its pickup */
		expire: function (kind) {
			if (!ready()) return;
			if (kind === 'shield') { hiss(4000, 800, 0.25, 0.25, 0.8); tone('sine', 900, 200, 0.2, 0.12); return; }
			const base = { magnet: 330, speed: 523, ghost: 262, double: 440 }[kind] || 440;
			[2, 1.5, 1].forEach(function (m, i) { tone('triangle', base * m, base * m * 0.97, 0.12, 0.09, i * 0.07); });
		},
		/* near the edge: a soft two-note blip, called on a timer that speeds up closer in */
		warn: function () {
			if (!ready()) return;
			tone('square', 880, 860, 0.07, 0.05);
			tone('square', 660, 650, 0.07, 0.05, 0.09);
		},
		/* a mine: low thump and a long crackle */
		boom: function () {
			if (!ready()) return;
			tone('sine', 120, 30, 0.8, 0.35);
			hiss(1800, 90, 1.0, 0.35, 0.6);
		},
		/* through the wormhole: a falling then rising sweep */
		warp: function () {
			if (!ready()) return;
			tone('sine', 900, 80, 0.35, 0.15);
			tone('sine', 80, 1200, 0.4, 0.12, 0.35);
			hiss(6000, 300, 0.7, 0.12, 2);
		},
		/* the crown: a little fanfare, or the same notes falling when it's taken from you */
		crown: function (lost) {
			if (!ready()) return;
			(lost ? [784, 659, 523] : [523, 659, 784, 1047]).forEach(function (f, i) { tone('triangle', f, f, 0.16, 0.1, i * 0.09); });
		},
		/* cops showing up: one wail of the siren */
		siren: function () {
			if (!ready() || !clips.siren) return;
			const to = ac.createGain(), all = [], t = ac.currentTime;
			to.gain.setValueAtTime(0.0001, t); to.gain.exponentialRampToValueAtTime(0.5, t + 0.15); to.gain.setValueAtTime(0.5, t + 4.2); to.gain.exponentialRampToValueAtTime(0.0001, t + 5.6);
			to.connect(out);
			VOICES.cop(to, all);
			for (const o of all) { o.start(t); o.stop(t + 5.7); }
			setTimeout(function () { to.disconnect(); }, 6000);
		}
	};
})();
