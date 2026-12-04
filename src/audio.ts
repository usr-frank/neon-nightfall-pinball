export type Sfx = 'flip' | 'bumper' | 'sling' | 'plunger' | 'drain' | 'launch' | 'over';

/** Pure Web Audio oscillator synth: no audio files. */
export class AudioSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private lastFlip = 0;

  /** Call from a user gesture (pointerdown/up, touchend, keydown). */
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as any).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.35;
      this.master.connect(this.ctx.destination);
      // iOS Safari: play a silent buffer to fully unlock output
      const b = this.ctx.createBuffer(1, 1, 22050);
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      s.start(0);
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0): void {
    const c = this.ctx;
    if (!c || !this.master || c.state !== 'running') return;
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

  play(name: Sfx): void {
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
        this.tone('triangle', 880, 1760, 0.12, 0.5);
        this.tone('sine', 1320, 1980, 0.16, 0.3, 0.02);
        break;
      case 'sling':
        this.tone('square', 330, 520, 0.08, 0.35);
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
    }
  }
}
