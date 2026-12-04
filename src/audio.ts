export type Sfx =
  | 'flip' | 'bumper' | 'sling' | 'plunger' | 'drain' | 'launch' | 'over'
  | 'warp' | 'warpback' | 'ready' | 'jackpot' | 'overclock' | 'nudge' | 'tilt' | 'warn';

/** Pure Web Audio oscillator synth: no audio files. */
export class AudioSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private lastFlip = 0;
  muted = false;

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
      // iOS Safari: play a silent buffer to fully unlock output
      const b = this.ctx.createBuffer(1, 1, 22050);
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      s.start(0);
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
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

  /** `n` = combo count; escalates pitch ~1 semitone per consecutive hit (max 2 octaves). */
  play(name: Sfx, n = 0): void {
    const pitch = Math.pow(2, Math.min(Math.max(0, n - 1), 24) / 12);
    switch (name) {
      case 'flip': {
        const now = performance.now();
        if (now - this.lastFlip < 60) return;
        this.lastFlip = now;
        this.tone('square', 190, 55, 0.07, 0.5);
        this.tone('triangle', 90, 40, 0.09, 0.6);
        break;
      }
      case 'bumper':
        // sub-bass thud + escalating synth ping
        this.tone('sine', 120, 34, 0.24, 0.95);
        this.tone('triangle', 60, 30, 0.2, 0.6);
        this.tone('triangle', 880 * pitch, 1760 * pitch, 0.12, 0.45);
        this.tone('sine', 1320 * pitch, 1980 * pitch, 0.16, 0.25, 0.02);
        break;
      case 'sling':
        this.tone('sine', 90, 36, 0.16, 0.7);
        this.tone('square', 330 * pitch, 520 * pitch, 0.08, 0.3);
        break;
      case 'plunger':
        this.tone('sawtooth', 110, 700, 0.18, 0.4);
        this.tone('square', 60, 30, 0.1, 0.4);
        break;
      case 'launch':
        this.tone('sawtooth', 220, 880, 0.25, 0.3);
        this.tone('triangle', 440, 1320, 0.3, 0.25, 0.1);
        break;
      case 'drain':
        this.tone('sawtooth', 420, 50, 0.7, 0.45);
        this.tone('square', 210, 35, 0.8, 0.25, 0.05);
        break;
      case 'over':
        [440, 330, 247, 165].forEach((f, i) => this.tone('square', f, f * 0.98, 0.25, 0.3, i * 0.22));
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
      case 'warpback':
        this.tone('sawtooth', 1800, 60, 0.9, 0.3);
        [1319, 1047, 784, 659, 523, 392, 330, 262].forEach((f, i) => this.tone('triangle', f, f, 0.15, 0.28, i * 0.06));
        break;
    }
  }
}
