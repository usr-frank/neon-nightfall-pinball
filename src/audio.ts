export type Sfx =
  | 'flip' | 'bumper' | 'sling' | 'plunger' | 'drain' | 'launch' | 'over'
  | 'warp' | 'warpback' | 'ready' | 'jackpot' | 'overclock' | 'nudge' | 'tilt' | 'warn'
  | 'select' | 'confirm' | 'bio' | 'blip' | 'relay'
  | 'core' | 'crack' | 'breach' | 'chain' | 'lane' | 'skill' | 'lockhold' | 'lock' | 'mbstart' | 'mbend' | 'release'
  | 'root' | 'rootend' | 'knock' | 'eos' | 'flipdown' | 'unlock'
  | 'drop' | 'dropbank' | 'kickback' | 'spinner' | 'ramp' | 'combo' | 'scoop';

/** Recorded samples (public/sfx). Short latency-critical ones are WAV, the longer ones MP3. */
const SAMPLES: Record<string, string> = {
  'flipper-up': 'wav', 'flipper-down': 'wav', 'bumper-56k': 'wav', 'slingshot-snap': 'wav', 'core-hit': 'wav',
  'ball-drain': 'mp3', 'coin-drop': 'mp3', 'heat-siren': 'mp3', 'multiball-blackout': 'mp3',
  'plunger-launch': 'mp3', 'skill-shot': 'mp3', 'tilt-buzz': 'mp3', 'vortex-kickout': 'mp3',
};

/** Web Audio synth with recorded samples layered in. Every sound still has its synthesized version, used until (or if) its sample loads. */
export class AudioSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private lastFlip = 0;
  private noiseBuf: AudioBuffer | null = null;
  private hums: (null | { o: OscillatorNode; g: GainNode })[] = [null, null];
  private lastEos = 0;
  private bufs = new Map<string, AudioBuffer>();
  private comp: DynamicsCompressorNode | null = null;
  muted = false;

  /** The context and the node every source feeds (the output compressor), once unlocked: the music player plays into it. */
  output(): { ctx: AudioContext; node: AudioNode } | null {
    return this.ctx && this.comp ? { ctx: this.ctx, node: this.comp } : null;
  }

  /** Call from a user gesture (pointerdown/up, touchend, keydown). */
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as any).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.35;
      // many overlapping oscillators (warp handshake, combos) would clip: glue them with a compressor
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 10;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.15;
      this.master.connect(comp).connect(this.ctx.destination);
      this.comp = comp;
      // one second of white noise, reused by every click / crack / riser
      const n = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const d = n.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = n;
      // iOS Safari: play a silent buffer to fully unlock output
      const b = this.ctx.createBuffer(1, 1, 22050);
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      s.start(0);
      this.loadSamples();
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  /** Fetch + decode every sample once; a failure just leaves that sound synthesized. */
  private loadSamples(): void {
    const c = this.ctx;
    if (!c) return;
    for (const [name, ext] of Object.entries(SAMPLES)) {
      fetch(`./sfx/${name}.${ext}`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((ab) => new Promise<AudioBuffer>((res, rej) => c.decodeAudioData(ab, res, rej)))
        .then((b) => { this.bufs.set(name, b); })
        .catch(() => { /* keep the synth fallback */ });
    }
  }

  /** Play a loaded sample. Returns false if it is not (yet) available. */
  private sample(name: string, vol = 1, rate = 1, delay = 0): boolean {
    const c = this.ctx, b = this.bufs.get(name);
    if (!b) return false;
    if (!c || !this.master || c.state !== 'running' || this.muted) return true;
    const src = c.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const g = c.createGain();
    g.gain.value = vol;
    src.connect(g).connect(this.master);
    src.start(c.currentTime + delay);
    return true;
  }

  /** Route an event to its recorded sample. Returns true when the sample handled it (the synth is skipped). */
  private playSample(name: Sfx, n: number, pitch: number): boolean {
    const soft = Math.min(1.6, Math.pow(pitch, 0.35)); // combo pitch climb, tamed for recordings
    switch (name) {
      case 'flip': {
        if (!this.bufs.has('flipper-up')) return false;
        const now = performance.now();
        if (now - this.lastFlip < 60) return true;
        this.lastFlip = now;
        return this.sample('flipper-up', 0.95);
      }
      case 'eos': return this.bufs.has('flipper-up'); // the recorded kick already includes the end-of-stroke clack
      case 'flipdown': return this.sample('flipper-down', 0.8);
      case 'bumper': return this.sample('bumper-56k', 0.95, soft);
      case 'sling': return this.sample('slingshot-snap', 0.9, Math.min(1.3, Math.pow(pitch, 0.2)));
      case 'plunger': return this.sample('plunger-launch', 0.6 + 0.4 * (n / 10));
      case 'core': return this.sample('core-hit', 0.95, soft);
      case 'release': return this.sample('vortex-kickout', 0.8);
      case 'drain': return this.sample('ball-drain', 0.9);
      case 'skill': return this.sample('skill-shot', 0.9);
      case 'warn': return this.sample('tilt-buzz', 0.8);
      case 'tilt': {
        if (!this.bufs.has('tilt-buzz') || !this.bufs.has('heat-siren')) return false;
        this.sample('tilt-buzz', 0.9);
        return this.sample('heat-siren', 0.8, 1, 0.12); // the police lights come on
      }
      case 'mbstart': return this.sample('multiball-blackout', 0.95);
      case 'confirm': { // coin clink, then the cabinet powers up
        if (!this.sample('coin-drop', 0.9)) return false;
        [392, 523, 659, 784].forEach((f, i) => this.tone('square', f, f, 0.09, 0.14, 0.5 + i * 0.07));
        return true;
      }
      default: return false;
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.35, this.ctx.currentTime, 0.02);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0): void {
    const c = this.ctx;
    if (!c || !this.master || c.state !== 'running' || this.muted) return;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /**
   * Held-flipper buzz. Modern machines hold a flipper up by pulsing 50 V for ~1 ms every 12 ms, which you can hear as
   * a faint ~83 Hz hum while a button is held. `side` 0 = left, 1 = right.
   */
  hum(side: 0 | 1, on: boolean, hz: number): void {
    const c = this.ctx;
    if (!c || !this.master || c.state !== 'running') return;
    const cur = this.hums[side];
    if (on && !this.muted && !cur) {
      const o = c.createOscillator();
      o.type = 'square';
      o.frequency.value = hz * (side ? 1.007 : 1); // two coils never quite agree: a slow beat when both are held
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 380;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.035, c.currentTime + 0.06);
      o.connect(f).connect(g).connect(this.master);
      o.start();
      this.hums[side] = { o, g };
    } else if ((!on || this.muted) && cur) {
      cur.g.gain.setTargetAtTime(0.0001, c.currentTime, 0.015);
      cur.o.stop(c.currentTime + 0.08);
      this.hums[side] = null;
    }
  }

  /** Filtered noise burst: mechanical transients (clicks, cracks, solenoid slaps, risers). */
  private noise(dur: number, vol: number, type: BiquadFilterType, f0: number, f1 = f0, delay = 0, q = 1): void {
    const c = this.ctx;
    if (!c || !this.master || !this.noiseBuf || c.state !== 'running' || this.muted) return;
    const t = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.004, dur / 3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  /** `n` = combo count; escalates pitch ~1 semitone per consecutive hit (max 2 octaves). */
  play(name: Sfx, n = 0): void {
    const pitch = Math.pow(2, Math.min(Math.max(0, n - 1), 24) / 12);
    if (this.playSample(name, n, pitch)) return;
    switch (name) {
      case 'flip': {
        const now = performance.now();
        if (now - this.lastFlip < 60) return;
        this.lastFlip = now;
        // coil fires: plunger slams into the coil + cabinet thump (the end-of-stroke clack follows as 'eos')
        this.noise(0.025, 0.45, 'highpass', 3200, 1800);
        this.tone('square', 190, 55, 0.07, 0.42);
        this.tone('triangle', 90, 40, 0.09, 0.55);
        this.tone('sine', 62, 34, 0.12, 0.5, 0.01);
        break;
      }
      case 'eos': { // flipper bat hits its end-of-stroke stop: short, bright, metallic
        const now = performance.now();
        if (now - this.lastEos < 60) return;
        this.lastEos = now;
        this.noise(0.018, 0.5, 'bandpass', 4200, 2600, 0, 3);
        this.tone('triangle', 1250, 700, 0.03, 0.18);
        break;
      }
      case 'flipdown': // released: the return spring drops the bat back onto its rubber rest stop
        this.noise(0.03, 0.22, 'lowpass', 900, 300);
        this.tone('sine', 110, 55, 0.06, 0.28);
        break;
      case 'bumper':
        // sub-bass thud + escalating synth ping, with a rubber/metal snap on top
        this.noise(0.03, 0.5, 'bandpass', 2200, 1200, 0, 2);
        this.tone('sine', 120, 34, 0.24, 0.95);
        this.tone('triangle', 60, 30, 0.2, 0.6);
        this.tone('triangle', 880 * pitch, 1760 * pitch, 0.12, 0.45);
        this.tone('sine', 1320 * pitch, 1980 * pitch, 0.16, 0.25, 0.02);
        break;
      case 'sling':
        this.noise(0.04, 0.5, 'bandpass', 1500, 700, 0, 1.5);
        this.tone('sine', 90, 36, 0.16, 0.7);
        this.tone('square', 330 * pitch, 520 * pitch, 0.08, 0.3);
        break;
      case 'plunger': { // n = power 0..10: spring release + a kick that scales with how hard it was pulled
        const pw = 0.5 + n / 10;
        this.noise(0.05, 0.7 * pw, 'highpass', 1800, 900);
        this.tone('sawtooth', 110, 700, 0.18, 0.4);
        this.tone('square', 60, 30, 0.1, 0.4);
        this.tone('sine', 85, 30, 0.22, 0.8 * pw, 0.01);
        break;
      }
      case 'launch':
        this.tone('sawtooth', 220, 880, 0.25, 0.3);
        this.tone('triangle', 440, 1320, 0.3, 0.25, 0.1);
        break;
      case 'drain':
        this.noise(0.5, 0.35, 'lowpass', 900, 90);
        this.tone('sawtooth', 420, 50, 0.7, 0.45);
        this.tone('square', 210, 35, 0.8, 0.25, 0.05);
        break;
      case 'over':
        [440, 330, 247, 165].forEach((f, i) => this.tone('square', f, f * 0.98, 0.25, 0.3, i * 0.22));
        break;
      case 'select': // player-select cursor: a short two-step blip
        this.tone('square', 740, 980, 0.05, 0.14);
        this.tone('triangle', 1480, 1480, 0.07, 0.1, 0.04);
        break;
      case 'confirm': // quarter drops, the coin door clunks, the cabinet powers up
        this.tone('sine', 1568, 1568, 0.22, 0.2);
        this.tone('sine', 2093, 2093, 0.34, 0.16, 0.07);
        this.tone('square', 95, 48, 0.2, 0.32, 0.16);
        [392, 523, 659, 784].forEach((f, i) => this.tone('square', f, f, 0.09, 0.14, 0.3 + i * 0.07));
        break;
      case 'relay': // a lamp bank's relay pulling in: a dry click over a low cabinet thunk
        this.noise(0.018, 0.22, 'highpass', 4200);
        this.tone('sine', 120, 70, 0.07, 0.18);
        break;
      case 'blip': // a terminal line arriving over the modem
        this.tone('square', 1900, 1500, 0.025, 0.06);
        break;
      case 'bio': // pager beeps
        [0, 0.11].forEach((d) => this.tone('square', 2000, 2000, 0.06, 0.12, d));
        break;
      case 'ready':
        [523, 659, 784, 1047].forEach((f, i) => this.tone('square', f, f, 0.1, 0.25, i * 0.07));
        break;
      case 'jackpot':
        this.tone('sine', 100, 30, 0.4, 0.9);
        [523, 659, 784, 1047, 1319, 1568, 2093].forEach((f, i) => this.tone('square', f, f, 0.12, 0.28, i * 0.06));
        break;
      case 'overclock':
        this.tone('sawtooth', 200, 2400, 0.5, 0.3);
        this.tone('square', 400, 4800, 0.5, 0.15);
        break;
      case 'nudge':
        this.noise(0.08, 0.6, 'lowpass', 500, 120);
        this.tone('sine', 80, 40, 0.15, 0.8);
        break;
      case 'warn':
        this.tone('square', 220, 220, 0.12, 0.3);
        this.tone('square', 220, 220, 0.12, 0.3, 0.2);
        break;
      case 'tilt':
        this.tone('sawtooth', 110, 55, 0.7, 0.5);
        this.tone('square', 98, 49, 0.7, 0.35, 0.02);
        break;
      case 'warp': {
        // 90s modem handshake: DTMF dial -> answer tones -> screech -> arpeggio sweep
        const dtmf: [number, number][] = [[697, 1209], [770, 1336], [852, 1477], [697, 1336], [941, 1209], [770, 1477]];
        dtmf.forEach(([a, b], i) => {
          this.tone('sine', a, a, 0.06, 0.2, i * 0.07);
          this.tone('sine', b, b, 0.06, 0.2, i * 0.07);
        });
        for (let k = 0; k < 8; k++) this.tone('square', k % 2 ? 2100 : 1300, k % 2 ? 2100 : 1300, 0.055, 0.14, 0.5 + k * 0.06);
        for (let k = 0; k < 22; k++) {
          const f = 600 + Math.random() * 2600;
          this.tone('sawtooth', f, f * (0.7 + Math.random() * 0.6), 0.03, 0.1, 0.98 + k * 0.025);
        }
        [262, 330, 392, 523, 659, 784, 1047, 1319].forEach((f, i) => this.tone('triangle', f, f, 0.22, 0.3, 1.45 + i * 0.045));
        this.tone('sine', 140, 35, 0.5, 0.8);
        break;
      }

      case 'core': { // metallic clang off the server tower; pitch climbs with the combo
        this.noise(0.03, 0.6, 'bandpass', 3000, 1500, 0, 3);
        this.tone('sine', 90, 30, 0.3, 0.9);
        [310, 523, 847, 1290].forEach((f, i) => this.tone('triangle', f * pitch, f * pitch * 0.98, 0.35 - i * 0.05, 0.3 - i * 0.04));
        break;
      }
      case 'crack': // glass / ice cracking, more brittle each stage (n = stage)
        this.noise(0.09, 0.8, 'highpass', 2500 + n * 900, 1500, 0, 4);
        this.noise(0.05, 0.6, 'highpass', 4000, 2000, 0.07);
        this.tone('square', 1800 + n * 400, 300, 0.06, 0.25);
        break;
      case 'breach':
        this.noise(0.5, 0.7, 'highpass', 600, 6000);
        this.tone('sawtooth', 120, 900, 0.5, 0.35);
        this.tone('sine', 70, 28, 0.5, 1.0, 0.45);
        [523, 659, 784, 1047].forEach((f, i) => this.tone('square', f, f, 0.14, 0.26, 0.45 + i * 0.07));
        break;
      case 'unlock': { // exploit found / promotion: a bright 4-note modem-chime arpeggio
        [659, 831, 988, 1319].forEach((f, i) => {
          this.tone('square', f, f, 0.08, 0.22, i * 0.07);
          this.tone('triangle', f * 2, f * 2, 0.1, 0.12, i * 0.07 + 0.01);
        });
        this.noise(0.03, 0.25, 'highpass', 6000, 6000, 0.28);
        break;
      }
      case 'chain': { // rising two-note ping per chain step
        const st = Math.min(n, 12);
        const f = 523 * Math.pow(2, st / 6);
        this.tone('square', f, f, 0.07, 0.3);
        this.tone('triangle', f * 1.5, f * 1.5, 0.12, 0.3, 0.06);
        this.noise(0.02, 0.3, 'highpass', 5000);
        break;
      }
      case 'lane':
        this.tone('triangle', 784 * Math.pow(1.26, n), 880 * Math.pow(1.26, n), 0.09, 0.35);
        break;
      case 'skill':
        this.tone('sine', 90, 30, 0.3, 0.9);
        [523, 659, 784, 1047, 1319, 1568, 2093, 2637].forEach((f, i) => this.tone('square', f, f, 0.09, 0.26, i * 0.045));
        for (let k = 0; k < 10; k++) this.tone('sine', 2400 + Math.random() * 2400, 3000, 0.05, 0.12, 0.3 + k * 0.05);
        break;
      case 'lockhold': { // stop-and-go: the ball is caught and the machine holds its breath. Rising tension.
        const dur = n >= 3 ? 1.2 : 1.0;
        this.noise(dur, 0.45, 'bandpass', 300, 7000, 0, 2); // riser
        this.tone('sawtooth', 90, 700 + n * 120, dur, 0.28);
        this.tone('square', 45, 180, dur, 0.18);
        let tt = 0, gap = 0.26;
        while (tt < dur - 0.05) { // accelerating heartbeat / geiger pulses
          this.tone('sine', 140, 60, 0.07, 0.6, tt);
          this.tone('square', 900 + tt * 900, 900 + tt * 900, 0.03, 0.12, tt + 0.01);
          tt += gap;
          gap = Math.max(0.07, gap * 0.8);
        }
        break;
      }
      case 'lock': // heavy bolt clunk + confirmation chime
        this.noise(0.05, 0.9, 'lowpass', 1800, 300);
        this.tone('sine', 110, 28, 0.4, 1.1);
        this.tone('square', 220, 70, 0.1, 0.4);
        [392, 523, 659].forEach((f, i) => this.tone('triangle', f, f, 0.2, 0.3, 0.1 + i * 0.07));
        break;
      case 'drop': // a drop target slaps down into the playfield: plastic clack + coil thunk
        this.noise(0.025, 0.55, 'bandpass', 2600, 1400, 0, 2.5);
        this.tone('square', 520 * pitch, 260 * pitch, 0.06, 0.25);
        this.tone('sine', 95, 40, 0.12, 0.6);
        break;
      case 'dropbank': // bank cleared: the firewall falls (descending glitch) + the bank reset relay
        [1568, 1319, 1047, 784, 523].forEach((f, i) => this.tone('square', f, f * 0.9, 0.07, 0.22, i * 0.05));
        this.noise(0.3, 0.4, 'highpass', 5000, 600, 0.05);
        this.tone('sine', 80, 30, 0.35, 0.9, 0.25);
        break;
      case 'kickback': // the outlane kicker: a hard solenoid crack and the ball flying back up
        this.noise(0.04, 0.9, 'highpass', 2400, 900);
        this.tone('sine', 70, 26, 0.3, 1.1);
        this.tone('sawtooth', 160, 1400, 0.22, 0.32, 0.02);
        break;
      case 'spinner': { // the spinner flipping over: a burst of ticks, n = turns
        const k = Math.min(10, Math.max(1, n));
        for (let i = 0; i < k; i++) {
          const d = i * (0.035 + i * 0.006);
          this.noise(0.012, 0.3 * (1 - i / (k + 2)), 'bandpass', 3800, 3000, d, 4);
          this.tone('square', 1400, 1300, 0.012, 0.07, d);
        }
        break;
      }
      case 'ramp': // the ball rolling up the wireform: a rising rumble + a data chirp at the top
        this.noise(0.45, 0.3, 'bandpass', 400, 2400, 0, 1.5);
        this.tone('sawtooth', 110, 440, 0.45, 0.16);
        [784, 1047, 1319].forEach((f, i) => this.tone('square', f, f, 0.06, 0.18, 0.35 + i * 0.05));
        break;
      case 'combo': { // escalating with every shot of the combo: a higher, longer arpeggio and a bass hit
        const st = Math.min(Math.max(2, n), 6) - 2;
        const base = 523 * Math.pow(2, st / 4);
        [1, 1.25, 1.5, 2].slice(0, 2 + Math.min(2, st)).forEach((m, i) => this.tone('square', base * m, base * m, 0.09, 0.3, i * 0.055));
        this.tone('sawtooth', 220 * Math.pow(2, st / 4), 1760, 0.25, 0.18);
        this.tone('sine', 90, 30, 0.3, 0.9);
        if (st >= 3) this.noise(0.3, 0.4, 'highpass', 3000, 9000, 0.1);
        break;
      }
      case 'scoop': // the ball drops into the scoop: a hollow thunk
        this.noise(0.04, 0.5, 'lowpass', 1400, 300);
        this.tone('sine', 150, 50, 0.18, 0.8);
        this.tone('triangle', 330, 165, 0.1, 0.25, 0.02);
        break;
      case 'release': // ball pops out of the scoop
        this.noise(0.04, 0.6, 'bandpass', 1200, 2500, 0, 2);
        this.tone('sine', 260, 880, 0.1, 0.5);
        this.tone('sine', 70, 35, 0.12, 0.6);
        break;
      case 'mbstart':
        this.noise(0.9, 0.5, 'highpass', 300, 8000);
        this.tone('sawtooth', 80, 1600, 0.8, 0.3);
        this.tone('sine', 100, 25, 0.7, 1.1, 0.05);
        [262, 330, 392, 523, 659, 784, 1047, 1319, 1568].forEach((f, i) => this.tone('square', f, f, 0.13, 0.27, 0.45 + i * 0.05));
        [0.9, 1.2, 1.5].forEach((d) => { this.tone('sine', 300, 900, 0.1, 0.4, d); this.tone('sine', 80, 35, 0.12, 0.7, d); });
        break;
      case 'mbend':
        [784, 659, 523, 392, 262].forEach((f, i) => this.tone('square', f, f * 0.97, 0.14, 0.26, i * 0.08));
        this.tone('sine', 70, 30, 0.4, 0.7, 0.3);
        break;
      case 'root': // ominous: klaxon + dial-up screech + sub drop
        this.tone('sawtooth', 55, 55, 1.6, 0.35);
        this.tone('sawtooth', 58, 58, 1.6, 0.3);
        this.noise(1.2, 0.4, 'bandpass', 200, 5000, 0, 3);
        for (let k = 0; k < 6; k++) this.tone('square', k % 2 ? 440 : 330, k % 2 ? 440 : 330, 0.18, 0.22, k * 0.22);
        for (let k = 0; k < 26; k++) {
          const f = 500 + Math.random() * 3000;
          this.tone('sawtooth', f, f * (0.6 + Math.random() * 0.8), 0.035, 0.12, 0.3 + k * 0.045);
        }
        this.tone('sine', 120, 22, 0.9, 1.1, 1.4);
        [262, 330, 392, 523, 659, 784, 1047, 1319].forEach((f, i) => this.tone('triangle', f, f, 0.2, 0.3, 1.5 + i * 0.05));
        break;
      case 'rootend':
        this.noise(0.8, 0.4, 'lowpass', 6000, 100);
        [1047, 784, 659, 523, 392, 262, 196].forEach((f, i) => this.tone('triangle', f, f * 0.98, 0.18, 0.3, i * 0.09));
        this.tone('sine', 90, 25, 0.6, 0.9, 0.5);
        break;
      case 'knock': { // REPLAY KNOCKER: a solenoid hammer cracking against the cabinet. Loud on purpose.
        this.noise(0.05, 1.3, 'highpass', 900, 600); // the crack
        this.noise(0.12, 0.9, 'bandpass', 1400, 500, 0, 1.2); // wooden slap
        this.tone('square', 1600, 180, 0.03, 0.7); // hard click
        this.tone('triangle', 540, 170, 0.08, 1.0);
        this.tone('sine', 190, 52, 0.22, 1.4); // hammer thud
        this.tone('sine', 95, 40, 0.5, 1.1, 0.01); // cabinet boom
        this.noise(0.05, 0.5, 'bandpass', 1100, 500, 0.075, 1.2); // rebound
        this.tone('sine', 130, 50, 0.12, 0.5, 0.075);
        [1319, 1568, 2093].forEach((f, i) => this.tone('square', f, f, 0.1, 0.2, 0.35 + i * 0.08));
        break;
      }
      case 'warpback':
        this.tone('sawtooth', 1800, 60, 0.9, 0.3);
        [1319, 1047, 784, 659, 523, 392, 330, 262].forEach((f, i) => this.tone('triangle', f, f, 0.15, 0.28, i * 0.06));
        break;
    }
  }
}
