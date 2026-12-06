/**
 * Background music: three seamless loops written with the music skill (sources in assets/music/, encoded by
 * assets/tools/encode_music.sh into public/music/*.m4a). The table loop has a second layer that fades in for
 * multiball / ROOT ACCESS / DUAL LINK, started sample-locked with the base layer.
 *
 * Every file is the loop plus its first 0.3 s again, so the audio is periodic past the loop end; playback loops
 * [LEAD, LEAD + len]. Whether or not a browser trims the AAC encoder delay (about 45 ms) when decoding, that window
 * lies inside periodic content, so the seam stays seamless either way.
 *
 * Decoded PCM is large (a minute of stereo float is ~23 MB), so only the tracks in use or about to be used stay
 * decoded; the compressed bytes stay in memory and decode again in well under a second. `update()` allocates nothing
 * on frames where the wanted state does not change.
 */

export type Track = 'attract' | 'table' | 'zone';

export interface MusicState {
  /** what should play; null = silence */
  track: Track | null;
  /** the table loop's intensity layer (multiball, ROOT ACCESS, DUAL LINK) */
  layer: boolean;
  /** the BBS door: the table loop heard through the wall (low-passed) */
  muffled: boolean;
  /** paused: quieter and muffled */
  paused: boolean;
  /** a track to decode ahead of time (the table while the player picks a character, the zone while WARP is lit) */
  prefetch: Track | null;
}

/** Tuning. Levels are linear gains into the shared output compressor (the SFX master is 0.35 into the same one). */
export const MUSIC = {
  level: 0.2,
  /** crossfade between tracks, s */
  fade: 0.9,
  /** intensity layer fade in / out (time constants, s) */
  layerIn: 0.35,
  layerOut: 1.2,
  /** paused gain multiplier */
  pausedGain: 0.3,
  /** low-pass cutoffs, Hz: open, the BBS door, paused */
  open: 20000,
  muffled: 700,
  pausedCut: 1400,
  /** duck: hold at the floor this long, then recover this much linear gain per second */
  duckHold: 0.25,
  duckRecover: 0.9,
};

const LEAD = 0.1;
const NAMES: Track[] = ['attract', 'table', 'zone'];
const FILES = ['attract', 'table-base', 'table-zoo', 'zone'];
/** per track: its files (indices into FILES) and loop length in s (assets/music/<piece>/final/loop.json length_samples / 48000) */
const DEFS: Record<Track, { files: number[]; len: number }> = {
  attract: { files: [0], len: 3005218 / 48000 },
  table: { files: [1, 2], len: 2880000 / 48000 },
  zone: { files: [3], len: 2160000 / 48000 },
};

interface Voice {
  track: Track;
  srcs: AudioBufferSourceNode[];
  gain: GainNode; // the crossfade
  layer: GainNode | null; // the table's intensity layer
  dying: boolean;
}

type Param = AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
/** Stop a ramp where it is (no jump back to an earlier value). */
function hold(p: AudioParam, t: number): void {
  const q = p as Param;
  if (q.cancelAndHoldAtTime) q.cancelAndHoldAtTime(t);
  else { const v = p.value; p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
}

export class MusicPlayer {
  enabled = true;
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null; // level x duck x pause
  private filter: BiquadFilterNode | null = null;
  private bytes: (ArrayBuffer | null)[] = FILES.map(() => null);
  private bufs: (AudioBuffer | null)[] = FILES.map(() => null);
  private busy: boolean[] = FILES.map(() => false); // fetching or decoding
  private failed: boolean[] = FILES.map(() => false);
  private voices: Voice[] = [];
  private duckK = 1;
  private duckHoldT = 0;
  private lastBus = -1;
  private lastCut = -1;
  private lastLayer = -1;
  private lastNeed = -1;

  /** Connect once the AudioContext exists (after the first user gesture). `out` = the node music feeds. */
  attach(ctx: AudioContext, out: AudioNode): void {
    if (this.ctx) return;
    this.ctx = ctx;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = MUSIC.open;
    this.filter.Q.value = 0.5;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    this.filter.connect(this.bus).connect(out);
  }

  /** Lower the music for a big event: `floor` = gain multiplier at the bottom (0.3 = about -10 dB). */
  duck(floor: number): void {
    if (floor < this.duckK) this.duckK = floor;
    this.duckHoldT = MUSIC.duckHold;
  }

  /** True once the track's audio is decoded (tests / debug). */
  isReady(t: Track): boolean {
    return DEFS[t].files.every((f) => this.bufs[f] !== null);
  }

  /** Call every frame with the wanted state. */
  update(st: MusicState, dt: number): void {
    const c = this.ctx;
    if (!c || !this.bus || !this.filter) return;
    const want = this.enabled ? st.track : null;
    let cur: Voice | null = null;
    for (const v of this.voices) if (!v.dying) cur = v;

    // decode what is in use or prefetched, drop the rest (a bit mask of tracks, so no allocation)
    let need = 0;
    if (want) need |= 1 << NAMES.indexOf(want);
    if (this.enabled && st.prefetch) need |= 1 << NAMES.indexOf(st.prefetch);
    if (cur) need |= 1 << NAMES.indexOf(cur.track);
    if (need !== this.lastNeed || this.pending(need)) this.manage(need);

    if (cur && cur.track !== want) { this.fadeOut(cur); cur = null; }
    if (want && !cur && this.isReady(want) && c.state === 'running') this.start(want);

    // duck: hold at the floor, then recover
    if (this.duckHoldT > 0) this.duckHoldT -= dt;
    else if (this.duckK < 1) this.duckK = Math.min(1, this.duckK + MUSIC.duckRecover * dt);
    const g = MUSIC.level * this.duckK * (st.paused ? MUSIC.pausedGain : 1);
    // small steps are skipped while the duck recovers, but the last one (back at full level) always lands
    if (Math.abs(g - this.lastBus) > 0.002 || (g !== this.lastBus && this.duckK === 1)) {
      this.bus.gain.setTargetAtTime(g, c.currentTime, g < this.lastBus ? 0.03 : 0.08);
      this.lastBus = g;
    }
    const cut = st.paused ? MUSIC.pausedCut : st.muffled ? MUSIC.muffled : MUSIC.open;
    if (cut !== this.lastCut) {
      this.filter.frequency.setTargetAtTime(cut, c.currentTime, 0.12);
      this.lastCut = cut;
    }
    if (cur?.layer) {
      const lay = st.layer ? 1 : 0;
      if (lay !== this.lastLayer) {
        cur.layer.gain.setTargetAtTime(lay, c.currentTime, lay ? MUSIC.layerIn : MUSIC.layerOut);
        this.lastLayer = lay;
      }
    }
  }

  private pending(need: number): boolean {
    for (let t = 0; t < NAMES.length; t++) {
      if (!(need & (1 << t))) continue;
      for (const f of DEFS[NAMES[t]].files) if (!this.bufs[f] && !this.failed[f] && !this.busy[f]) return true;
    }
    return false;
  }

  private manage(need: number): void {
    this.lastNeed = need;
    for (let f = 0; f < FILES.length; f++) {
      let used = false;
      for (let t = 0; t < NAMES.length; t++) if (need & (1 << t) && DEFS[NAMES[t]].files.includes(f)) used = true;
      if (used) this.load(f);
      else this.bufs[f] = null; // a dying voice keeps its own reference until it stops
    }
  }

  private start(t: Track): void {
    const c = this.ctx!, def = DEFS[t];
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(1, c.currentTime + MUSIC.fade);
    gain.connect(this.filter!);
    const when = c.currentTime + 0.05;
    let layer: GainNode | null = null;
    const srcs = def.files.map((f, i) => {
      const s = c.createBufferSource();
      s.buffer = this.bufs[f]!;
      s.loop = true;
      s.loopStart = LEAD;
      s.loopEnd = LEAD + def.len;
      if (i === 0) s.connect(gain);
      else {
        layer = c.createGain();
        layer.gain.value = 0;
        s.connect(layer).connect(gain);
      }
      s.start(when, LEAD); // every layer from the same time and offset: sample-locked
      return s;
    });
    this.voices.push({ track: t, srcs, gain, layer, dying: false });
    this.lastLayer = 0;
  }

  private fadeOut(v: Voice): void {
    const c = this.ctx!;
    v.dying = true;
    hold(v.gain.gain, c.currentTime);
    v.gain.gain.setTargetAtTime(0, c.currentTime, MUSIC.fade / 4);
    const end = c.currentTime + MUSIC.fade * 1.5;
    for (const s of v.srcs) s.stop(end);
    v.srcs[0].onended = () => {
      v.gain.disconnect();
      this.voices = this.voices.filter((x) => x !== v);
    };
  }

  private load(f: number): void {
    if (this.bufs[f] || this.failed[f] || this.busy[f] || !this.ctx) return;
    this.busy[f] = true;
    const ab = this.bytes[f];
    if (!ab) {
      fetch(`./music/${FILES[f]}.m4a`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => { this.bytes[f] = b; })
        .catch(() => { this.failed[f] = true; })
        .finally(() => { this.busy[f] = false; });
      return;
    }
    const len = (NAMES.map((n) => DEFS[n]).find((d) => d.files.includes(f)) ?? DEFS.attract).len;
    // decodeAudioData detaches its input: hand it a copy so the bytes can be decoded again later
    new Promise<AudioBuffer>((res, rej) => this.ctx!.decodeAudioData(ab.slice(0), res, rej))
      .then((b) => {
        if (b.duration < LEAD + len) { this.failed[f] = true; return; } // too short to loop cleanly: stay silent
        if (this.lastNeed >= 0 && this.wanted(f)) this.bufs[f] = b;
      })
      .catch(() => { this.failed[f] = true; })
      .finally(() => { this.busy[f] = false; });
  }

  private wanted(f: number): boolean {
    for (let t = 0; t < NAMES.length; t++) if (this.lastNeed & (1 << t) && DEFS[NAMES[t]].files.includes(f)) return true;
    return false;
  }
}
