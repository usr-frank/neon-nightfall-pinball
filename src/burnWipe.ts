/**
 * Burn-through wipe: an element (the select screen) burns away from a point, like film catching in a projector, and
 * shows what is under it (the table, already running). The element gets a CSS mask from a small noise field
 * thresholded by the burn front (a low-res canvas -> PNG data URL, scaled up smooth, at <= 30 fps); a second canvas
 * over it adds the glowing edge (white core -> the player's colour -> ember orange) and a few sparks lifting off it.
 * Interruptible (`skip()` = done now); under reduced motion it is a plain 0.25 s fade. DOM only.
 */

export interface Wipe { skip(): void }

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function burnAway(el: HTMLElement, color: string, from: { x: number; y: number }, done: () => void, reduced: boolean, DUR = 820): Wipe {
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.style.removeProperty('mask-image');
    el.style.removeProperty('-webkit-mask-image');
    el.style.removeProperty('opacity');
    edge.remove();
    done();
  };
  const edge = document.createElement('canvas');
  if (reduced) {
    const a = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'forwards' });
    a.onfinish = () => { a.cancel(); finish(); };
    return { skip: () => { a.cancel(); finish(); } };
  }
  const r = el.getBoundingClientRect();
  const mw = 84, mh = Math.max(8, Math.round((mw * r.height) / Math.max(1, r.width)));
  // the burn field: distance from the start point plus two octaves of value noise, 0..1
  const hash = (x: number, y: number): number => { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); };
  const vnoise = (x: number, y: number): number => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const field = new Float32Array(mw * mh);
  let fmax = 0;
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
    const d = Math.hypot(x / mw - from.x, ((y / mh - from.y) * r.height) / Math.max(1, r.width));
    const n = 0.62 * vnoise(x * 0.12, y * 0.12) + 0.38 * vnoise(x * 0.33 + 9, y * 0.33 + 3);
    const f = d * 0.75 + n * 0.45;
    field[y * mw + x] = f;
    fmax = Math.max(fmax, f);
  }
  for (let i = 0; i < field.length; i++) field[i] /= fmax;

  const mask = document.createElement('canvas');
  mask.width = mw; mask.height = mh;
  const mg = mask.getContext('2d')!;
  const mimg = mg.createImageData(mw, mh);
  edge.width = mw; edge.height = mh;
  Object.assign(edge.style, {
    position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
    pointerEvents: 'none', zIndex: '8', mixBlendMode: 'screen', filter: 'blur(1.5px) brightness(1.15)',
  });
  document.body.appendChild(edge);
  const eg = edge.getContext('2d')!;
  const eimg = eg.createImageData(mw, mh);
  const m = /^#?([0-9a-f]{6})$/i.exec(color);
  const cv = m ? parseInt(m[1], 16) : 0xff8a2a;
  const cr = (cv >> 16) & 255, cgc = (cv >> 8) & 255, cb = cv & 255;
  const sparks: { x: number; y: number; vy: number; life: number }[] = [];

  const t0 = performance.now();
  let last = 0;
  const step = (now: number): void => {
    if (finished) return;
    const p = (now - t0) / DUR;
    if (p >= 1) { finish(); return; }
    if (now - last >= 1000 / 30) {
      last = now;
      const front = -0.06 + p * 1.14; // field values below it are burnt through
      for (let i = 0; i < field.length; i++) {
        const f = field[i];
        mimg.data[i * 4 + 3] = Math.round(255 * smooth(front, front + 0.05, f));
        // the edge: a thin band just ahead of the front, white-hot inside, the player colour, then ember orange
        const e = Math.max(0, 1 - Math.abs(f - front - 0.03) / 0.045);
        const hot = e * e * e;
        eimg.data[i * 4] = Math.min(255, 255 * hot + cr * e * 0.6 + 120 * e);
        eimg.data[i * 4 + 1] = Math.min(255, 255 * hot + cgc * e * 0.6 + 40 * e);
        eimg.data[i * 4 + 2] = Math.min(255, 255 * hot + cb * e * 0.6);
        eimg.data[i * 4 + 3] = Math.round(255 * Math.min(1, e * 1.3));
        if (e > 0.9 && sparks.length < 40 && hash(i, Math.floor(now / 33)) > 0.93) sparks.push({ x: i % mw, y: Math.floor(i / mw), vy: -9 - hash(i, 7) * 15, life: 0.5 });
      }
      mg.putImageData(mimg, 0, 0);
      const url = `url(${mask.toDataURL()})`;
      el.style.setProperty('-webkit-mask-image', url);
      el.style.setProperty('mask-image', url);
      el.style.setProperty('-webkit-mask-size', '100% 100%');
      el.style.setProperty('mask-size', '100% 100%');
      eg.putImageData(eimg, 0, 0);
      eg.fillStyle = '#ffd27a';
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= 1 / 30; s.y += s.vy / 30;
        if (s.life <= 0) { sparks.splice(i, 1); continue; }
        eg.globalAlpha = Math.min(1, s.life * 2.5);
        eg.fillRect(s.x, s.y, 0.9, 0.9);
      }
      eg.globalAlpha = 1;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return { skip: finish };
}
