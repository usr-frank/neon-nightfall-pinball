import RAPIER from '@dimforge/rapier2d-compat';
import { AudioSynth, type Sfx } from './audio';
import { CANVAS_H, PAUSE_BTN, W } from './constants';
import { Input } from './input';
import { Renderer } from './render';
import { Table, type Phase } from './table';

/** localStorage can throw (Safari private mode, storage disabled): never let that break the game. */
const store = {
  get(k: string): string | null {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set(k: string, v: string): void {
    try { localStorage.setItem(k, v); } catch { /* ignore */ }
  },
};

// Android haptics (iOS Safari has no Vibration API; this is a no-op there)
const HAPTICS: Partial<Record<Sfx, number | number[]>> = {
  flip: 8, bumper: 14, sling: 10, nudge: 25, drain: 90, jackpot: [30, 40, 60], warp: [20, 30, 20, 30, 60], tilt: 250,
};

// The backglass [||] button, as a hotspot in normalized canvas coords (padded for thumbs)
const PAUSE_HOTSPOT = {
  x0: (PAUSE_BTN.x - 5) / W, x1: 1.05,
  y0: -0.05, y1: (PAUSE_BTN.y + PAUSE_BTN.h + 5) / CANVAS_H,
};

async function boot(): Promise<void> {
  await RAPIER.init();
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const overlay = document.getElementById('overlay') as HTMLDivElement;
  const bar = document.getElementById('bar') as HTMLElement;
  const title = document.getElementById('ov-title') as HTMLElement;
  const sub = document.getElementById('ov-sub') as HTMLElement;
  const btn = document.getElementById('ov-btn') as HTMLButtonElement;
  const optSound = document.getElementById('opt-sound') as HTMLInputElement;
  const optVibe = document.getElementById('opt-vibe') as HTMLInputElement;

  const audio = new AudioSynth();
  const input = new Input(canvas, () => audio.unlock());
  let vibe = store.get('nnp-vibe') !== '0';
  audio.muted = store.get('nnp-sound') === '0';
  optSound.checked = !audio.muted;
  optVibe.checked = vibe;
  if (!('vibrate' in navigator)) (optVibe.parentElement as HTMLElement).style.display = 'none';
  optSound.addEventListener('change', () => { audio.setMuted(!optSound.checked); store.set('nnp-sound', optSound.checked ? '1' : '0'); });
  optVibe.addEventListener('change', () => { vibe = optVibe.checked; store.set('nnp-vibe', vibe ? '1' : '0'); });

  const table = new Table(RAPIER, (s, n) => {
    audio.play(s, n);
    const h = HAPTICS[s];
    if (vibe && h !== undefined && 'vibrate' in navigator) navigator.vibrate(h);
  });
  const renderer = new Renderer(canvas);
  if (import.meta.env.DEV) (window as any).__nnp = table; // debug hook (dev server only)
  input.onNudge = (dir) => { if (!paused) table.nudge(dir); };

  let best = Number(store.get('nnp-best') ?? 0) || 0;
  let paused = false;
  type Mode = 'menu' | 'over' | 'paused' | 'none';
  let mode: Mode = 'none';

  const show = (m: Mode): void => {
    mode = m;
    input.blocked = m !== 'none';
    if (m === 'none') {
      overlay.classList.add('hidden');
      return;
    }
    input.reset(); // release any held flipper under the dialog
    overlay.classList.remove('hidden');
    if (m === 'menu') {
      bar.textContent = 'NEON_NIGHTFALL.EXE';
      title.textContent = 'NEON NIGHTFALL';
      sub.innerHTML =
        '<table class="keys">' +
        '<tr><th>LEFT / RIGHT HOLD</th><td>Flippers</td></tr>' +
        '<tr><th>PULL RIGHT LANE</th><td>Launch</td></tr>' +
        '<tr><th>SWIPE UP</th><td>Nudge</td></tr>' +
        '<tr><th>TAP [||]</th><td>Pause</td></tr>' +
        '</table>' +
        '<p class="tip">Charge the LINK with bumpers and left-orbit shots, then shoot the orbit to&nbsp;WARP.</p>' +
        (best ? `<p class="best">BEST&nbsp;${best}</p>` : '') +
        '<p class="kbd">Keys: ← → / A D · Space · ↑ nudge · P&nbsp;pause</p>';
      btn.textContent = 'LAUNCH';
    } else if (m === 'over') {
      const isBest = table.score > best;
      if (isBest) {
        best = table.score;
        store.set('nnp-best', String(best));
      }
      bar.textContent = 'GAME_OVER.EXE';
      title.textContent = isBest ? 'NEW HIGH SCORE!' : 'GAME OVER';
      sub.innerHTML = `SCORE ${table.score}<br>BEST ${best}`;
      btn.textContent = 'RESTART';
    } else {
      bar.textContent = 'PAUSED.EXE';
      title.textContent = 'PAUSED';
      sub.innerHTML = `SCORE ${table.score}`;
      btn.textContent = 'RESUME';
    }
    btn.focus({ preventScroll: true });
  };

  const setPaused = (p: boolean): void => {
    if (p === paused) return;
    if (p && !['serve', 'play', 'drained', 'warp'].includes(table.phase)) return;
    paused = p;
    show(p ? 'paused' : 'none');
  };

  table.onPhase = (p: Phase) => {
    if (p === 'over') show('over');
    else if (p === 'menu') show('menu');
    else if (!paused) show('none');
  };
  show('menu');

  let lastActivate = 0;
  const activate = (): void => {
    // Enter/Space on the focused button can fire both our key handler and a native click
    const now = performance.now();
    if (now - lastActivate < 400) return;
    lastActivate = now;
    audio.unlock();
    if (mode === 'paused') { setPaused(false); return; }
    audio.play('launch');
    table.start();
  };
  btn.addEventListener('click', activate);
  window.addEventListener('keydown', (e) => {
    if (mode !== 'none' && (e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
      e.preventDefault();
      activate();
    } else if ((e.code === 'KeyP' || e.code === 'Escape') && !e.repeat) {
      if (mode === 'none') setPaused(true);
      else if (mode === 'paused') setPaused(false);
    }
  });
  input.onTap = (nx, ny) => {
    const h = PAUSE_HOTSPOT;
    if (mode === 'none' && nx >= h.x0 && nx <= h.x1 && ny >= h.y0 && ny <= h.y1) {
      setPaused(true);
      return true;
    }
    return false;
  };
  // phone call, app switch, tab change: never keep playing unattended
  document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

  let last = performance.now();
  const frame = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused) table.update(dt, input);
    const hint = table.phase === 'serve' && !paused ? 'HOLD LANE / SPACE\nRELEASE TO LAUNCH' : '';
    renderer.draw(table, paused ? 0 : dt, input, hint);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
