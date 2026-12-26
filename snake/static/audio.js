/* snake - Developed by acidvegas (https://github.com/acidvegas)
   Synthesized sound effects (WebAudio, no files). The context is only made after a user gesture. */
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
		/* a cop closing in: a short siren whoop */
		siren: function () {
			if (!ready()) return;
			tone('square', 700, 1100, 0.25, 0.03);
			tone('square', 1100, 700, 0.25, 0.03, 0.25);
		}
	};
})();
