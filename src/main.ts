import RAPIER from '@dimforge/rapier2d-compat';
import { Ambient } from './ambient';
import { AudioSynth, type Sfx } from './audio';
import { CANVAS_H, PAUSE_BTN, REAL, W } from './constants';
import { FrameGovernor } from './governor';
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
  flip: 8, eos: 5, bumper: 14, sling: 10, nudge: 25, drain: 90, jackpot: [30, 40, 60], warp: [20, 30, 20, 30, 60], tilt: 250,
  core: 20, crack: [8, 20, 8], breach: [30, 30, 70], chain: 8, lane: 5, release: 18,
  skill: [20, 30, 20, 30, 80], lockhold: [20, 40, 25, 35, 30, 30, 40, 25, 60], lock: 80,
  mbstart: [40, 50, 40, 50, 40, 50, 160], mbend: 40, knock: 170, root: [60, 40, 60, 40, 60, 40, 220], rootend: [30, 30, 30, 30, 90],
};

interface Score { n: string; s: number }
const loadScores = (): Score[] => {
  try {
    const a = JSON.parse(store.get('nnp-scores') ?? '[]');
    return Array.isArray(a) ? a.filter((e) => e && typeof e.s === 'number' && typeof e.n === 'string').slice(0, 5) : [];
  } catch { return []; }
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
  const optCrt = document.getElementById('opt-crt') as HTMLInputElement;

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
    const h = s === 'plunger' ? 10 + (n ?? 0) * 5 : HAPTICS[s];
    if (vibe && h !== undefined && 'vibrate' in navigator) navigator.vibrate(h);
  });
  const renderer = new Renderer(canvas);
  const ambient = new Ambient(document.getElementById('amb') as HTMLCanvasElement, canvas);
  const governor = new FrameGovernor();
  renderer.crtOn = store.get('nnp-crt') !== '0';
  optCrt.checked = renderer.crtOn;
  optCrt.addEventListener('change', () => { renderer.crtOn = optCrt.checked; store.set('nnp-crt', optCrt.checked ? '1' : '0'); });
  if (import.meta.env.DEV) (window as any).__nnp = table; // debug hook (dev server only)
  input.onNudge = (dir) => { if (!paused) table.nudge(dir); };

  let scores = loadScores();
  let best = Math.max(Number(store.get('nnp-best') ?? 0) || 0, scores[0]?.s ?? 0);
  let paused = false;
  type Mode = 'menu' | 'over' | 'paused' | 'none';
  let mode: Mode = 'none';
  // arcade initials entry (shown on game over when the score makes the top 5)
  let entering = false, saved = false, savedRank = -1, slot = 0;
  let initials = ['A', 'A', 'A'];
  const initBox = (): HTMLElement => document.getElementById('init') as HTMLElement;
  const renderInitials = (): void => {
    initBox().innerHTML = initials.map((ch, i) =>
      `<div class="slot${i === slot ? ' on' : ''}" data-i="${i}"><button class="ar" data-i="${i}" data-d="1" aria-label="next letter">▲</button>` +
      `<span>${ch}</span><button class="ar" data-i="${i}" data-d="-1" aria-label="previous letter">▼</button></div>`).join('');
  };
  const bump = (i: number, d: number): void => {
    slot = i;
    initials[i] = String.fromCharCode(((initials[i].charCodeAt(0) - 65 + d + 26) % 26) + 65);
    renderInitials();
  };
  const saveScore = (): void => {
    const name = initials.join('');
    store.set('nnp-init', name);
    scores = [...scores, { n: name, s: table.score }].sort((a, b) => b.s - a.s).slice(0, 5);
    savedRank = scores.findIndex((e) => e.n === name && e.s === table.score);
    store.set('nnp-scores', JSON.stringify(scores));
    best = Math.max(best, table.score);
    store.set('nnp-best', String(best));
    saved = true;
    entering = false;
    show('over');
  };
  sub.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button.ar') as HTMLElement | null;
    if (t && entering) bump(Number(t.dataset.i), Number(t.dataset.d));
  });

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
        '<p class="tip">Shoot the flashing lights. Crack the CORE, lock 3 balls for MULTIBALL, and release the plunger in the green for a SKILL&nbsp;SHOT.</p>' +
        (best ? `<p class="best">BEST&nbsp;${best}</p>` : '') +
        '<p class="kbd">Keys: ← → / A D · Space · ↑ nudge · P&nbsp;pause</p>';
      btn.textContent = 'LAUNCH';
    } else if (m === 'over') {
      const rank = scores.findIndex((e) => table.score > e.s);
      const qualifies = table.score > 0 && (rank >= 0 || scores.length < 5);
      if (qualifies && !saved) {
        entering = true;
        initials = (store.get('nnp-init') ?? 'AAA').toUpperCase().replace(/[^A-Z]/g, 'A').padEnd(3, 'A').slice(0, 3).split('');
        slot = 0;
        bar.textContent = 'HIGH_SCORE.EXE';
        title.textContent = table.score > best ? 'NEW HIGH SCORE!' : 'TOP 5 SCORE!';
        sub.innerHTML = `SCORE ${table.score}<p class="tip">Enter your initials</p><div id="init"></div><p class="kbd">Tap ▲▼ or type letters · Enter to save</p>`;
        renderInitials();
        btn.textContent = 'SAVE';
      } else {
        entering = false;
        bar.textContent = 'GAME_OVER.EXE';
        title.textContent = 'GAME OVER';
        const rows = scores.map((e, i) =>
          `<tr${saved && i === savedRank ? ' class="me"' : ''}><td>${i + 1}.</td><th>${e.n}</th><td>${e.s}</td></tr>`).join('');
        sub.innerHTML = `SCORE ${table.score}` + (rows ? `<table class="board">${rows}</table>` : '');
        btn.textContent = 'RESTART';
      }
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
    if (mode === 'over' && entering) { saveScore(); return; }
    audio.play('launch');
    saved = false;
    table.start();
  };
  btn.addEventListener('click', activate);
  window.addEventListener('keydown', (e) => {
    if (mode === 'over' && entering) {
      if (e.code === 'ArrowUp') { e.preventDefault(); bump(slot, 1); return; }
      if (e.code === 'ArrowDown') { e.preventDefault(); bump(slot, -1); return; }
      if (e.code === 'ArrowLeft') { e.preventDefault(); slot = (slot + 2) % 3; renderInitials(); return; }
      if (e.code === 'ArrowRight') { e.preventDefault(); slot = (slot + 1) % 3; renderInitials(); return; }
      if (e.code === 'Backspace') { e.preventDefault(); slot = Math.max(0, slot - 1); renderInitials(); return; }
      if (/^Key[A-Z]$/.test(e.code) && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        initials[slot] = e.code.slice(3);
        slot = Math.min(2, slot + 1);
        renderInitials();
        return;
      }
    }
    if (mode !== 'none' && (e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
      e.preventDefault();
      activate();
    } else if ((e.code === 'KeyP' || e.code === 'Escape') && !e.repeat && !entering) {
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
    const t0 = performance.now();
    if (!paused) table.update(dt, input);
    const live = !paused && (table.phase === 'play' || table.phase === 'serve');
    audio.hum(0, live && table.leftHeld, REAL.holdPwmHz);
    audio.hum(1, live && table.rightHeld, REAL.holdPwmHz);
    const hint = table.phase === 'serve' && !paused ? 'HOLD LANE / SPACE\nRELEASE IN THE GREEN' : '';
    renderer.draw(table, paused ? 0 : dt, input, hint);
    ambient.draw(table, paused ? 0 : dt);
    // frame pacing: only frames of real play say anything about the rendering cost
    if (!paused && !document.hidden && table.phase !== 'menu' && table.phase !== 'over') {
      if (governor.sample(performance.now() - t0, dt)) {
        renderer.setQuality(governor.scale);
        ambient.lite = governor.lite;
      }
    } else governor.reset();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
