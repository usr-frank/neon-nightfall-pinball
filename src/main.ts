import RAPIER from '@dimforge/rapier2d-compat';
import { AudioSynth } from './audio';
import { Input } from './input';
import { Renderer } from './render';
import { Table, type Phase } from './table';

async function boot(): Promise<void> {
  await RAPIER.init();
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const overlay = document.getElementById('overlay') as HTMLDivElement;
  const title = document.getElementById('ov-title') as HTMLElement;
  const sub = document.getElementById('ov-sub') as HTMLElement;
  const btn = document.getElementById('ov-btn') as HTMLButtonElement;

  const audio = new AudioSynth();
  const input = new Input(canvas, () => audio.unlock());
  const table = new Table(RAPIER, (s) => audio.play(s));
  const renderer = new Renderer(canvas);

  let best = Number(localStorage.getItem('nnp-best') ?? 0) || 0;

  const showOverlay = (p: Phase): void => {
    if (p === 'menu') {
      title.textContent = 'NEON NIGHTFALL';
      sub.innerHTML = 'Left / right side = flippers<br>Bottom-right lane = plunger<br>(Keys: ←/→ or A/D, Space)';
      btn.textContent = 'LAUNCH';
      overlay.classList.remove('hidden');
    } else if (p === 'over') {
      if (table.score > best) {
        best = table.score;
        localStorage.setItem('nnp-best', String(best));
      }
      title.textContent = 'GAME OVER';
      sub.innerHTML = `SCORE ${table.score}<br>BEST ${best}`;
      btn.textContent = 'RESTART';
      overlay.classList.remove('hidden');
    } else {
      overlay.classList.add('hidden');
    }
  };
  table.onPhase = showOverlay;
  showOverlay('menu');

  btn.addEventListener('click', () => {
    audio.unlock();
    audio.play('launch');
    table.start();
  });

  let last = performance.now();
  const frame = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    table.update(dt, input);
    const hint = table.phase === 'serve' ? 'HOLD LANE ▸ RELEASE TO LAUNCH' : '';
    renderer.draw(table, dt, hint);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
