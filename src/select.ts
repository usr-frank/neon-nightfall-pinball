/**
 * Pre-game player select, fighting-game style. A DOM overlay (crisp text, same em-based sizing as the other dialogs)
 * over a canvas tavern backdrop. It owns no game state: it reports the choice through `onConfirm`.
 */
import type { Sfx } from './audio';
import { CHARACTERS, SETTING, characterById, cleanTag, type Character } from './characters';
import { art, artUrl, onArtLoad, preload } from './assets';
import { Tavern } from './tavern';
import { PortraitLight } from './portraitLight';
import { SlamFx } from './slamFx';
import { FACE_H, FACE_W, faceKey, paintFace } from './faceArt';
import type { FaceExpr, FaceLook, FaceSnapshot } from './face';
import { dmdColumns } from './dmdfont';
import { burnAway, type Wipe } from './burnWipe';
import { neonCss } from './theme';
import { readable } from './apca';

export interface SelectHooks {
  sfx: (s: Sfx) => void;
  onConfirm: (c: Character, tag: string) => void;
  onBack: () => void;
  get: (k: string) => string | null;
  set: (k: string, v: string) => void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** One card's pixel face (the same 24 x 28 portrait as the apron's status face), repainted only when it changes. */
interface CardFace { id: string; color: string; ctx: CanvasRenderingContext2D | null; img: ImageData | null; key: string; blink: number; nextBlink: number }

/** Typing the dossier at modem speed: one text node per paragraph, filled a few characters per frame. */
interface TypeLine { node: Text; full: string }
const TYPE_CPS = 320;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * Portrait markup: the art-pack image when the character has one, else the inline SVG. `kind` picks the crop ('img'
 * full-length, 'face' square, 'bust' close-up). An image that fails to load is swapped for the SVG by `hydrate`.
 */
export function portraitHtml(c: Character, uid: string, kind: 'img' | 'face' | 'bust' = 'img', view?: string): string {
  const src = c.art[kind];
  return src ? `<img src="${esc(src)}" alt="${esc(c.name)}" draggable="false" data-uid="${uid}" data-view="${view ?? ''}" data-c="${c.id}" />` : c.art.svg(uid, view);
}

/** Give every portrait image under `root` its SVG fallback. */
function hydrate(root: HTMLElement): void {
  for (const im of Array.from(root.querySelectorAll<HTMLImageElement>('img[data-c]'))) {
    im.addEventListener('error', () => {
      const c = characterById(im.dataset.c);
      const t = document.createElement('template');
      t.innerHTML = c.art.svg(im.dataset.uid ?? 'fb', im.dataset.view || undefined);
      im.replaceWith(t.content);
    }, { once: true });
  }
}

export class SelectScreen {
  private root = $('select');
  private tavern = new Tavern($('sel-bg') as HTMLCanvasElement);
  private tag = $<HTMLInputElement>('sel-tag');
  private go = $<HTMLButtonElement>('sel-go');
  private cur: Character;
  private busy = false;
  private bioOpen = false;
  private timer = 0;
  private lit = new PortraitLight();
  private slam = new SlamFx(document.createElement('canvas'));
  private faces: CardFace[] = [];
  /** Seconds left of the picked card's grin; BACK hovered / focused = worry; the VS slam = rampage. */
  private grinT = 0;
  private worry = false;
  private slamming = false;
  private raf = 0;
  private lastT = 0;
  private litAcc = 0;
  /** Parallax: eased tilt (-1..1), its target, and the gravity baseline that slowly follows the phone. */
  private tilt = { x: 0, y: 0, tx: 0, ty: 0, bx: NaN, by: NaN, sign: 0, motionAt: -1e9 };
  private dmd: HTMLCanvasElement = $('sel-dmd');
  private dmdKey = '';
  private typing: TypeLine[] = [];
  private typeI = 0;
  private typeC = 0;
  /** The burn-through wipe into the game; `hide()` waits for it. */
  private wipe: Wipe | null = null;

  constructor(private hooks: SelectHooks) {
    preload(['copper-relay-bg', 'logo', 'token', ...CHARACTERS.flatMap((c) => [`${c.id}`, `${c.id}-bust`, `${c.id}-face`])]);
    this.cur = characterById(hooks.get('nnp-char'));
    $('sel-cards').innerHTML = CHARACTERS.map((c) =>
      `<button class="card" role="radio" data-id="${c.id}" style="--a:${neonCss(c.color)}"><span class="p1">P1</span>` +
      `<span class="av">${portraitHtml(c, `av-${c.id}-`, 'face', '14 8 72 72')}</span>` +
      `<span><b>${esc(c.card)}</b><small>[${esc(c.tag)}]</small></span>` +
      `<canvas class="px" width="${FACE_W}" height="${FACE_H}" aria-hidden="true"></canvas></button>`).join('');
    hydrate($('sel-cards'));
    for (const b of Array.from($('sel-cards').children) as HTMLElement[]) {
      const ctx = (b.querySelector('canvas.px') as HTMLCanvasElement).getContext('2d');
      const c = characterById(b.dataset.id);
      this.faces.push({ id: c.id, color: c.color, ctx, img: ctx ? ctx.createImageData(FACE_W, FACE_H) : null, key: '', blink: 0, nextBlink: 1 + Math.random() * 3 });
    }
    const back = $('sel-back');
    for (const ev of ['pointerenter', 'focus']) back.addEventListener(ev, () => { this.worry = true; });
    for (const ev of ['pointerleave', 'blur']) back.addEventListener(ev, () => { this.worry = false; });
    // parallax: the phone's gravity (when the motion sensor is allowed), else the mouse
    window.addEventListener('devicemotion', (e) => this.onMotion(e));
    this.root.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || performance.now() - this.tilt.motionAt < 2000) return;
      const r = this.root.getBoundingClientRect();
      this.tilt.tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
      this.tilt.ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
    });
    this.root.addEventListener('pointerleave', () => { this.tilt.tx = this.tilt.ty = 0; });
    // the dossier: a tap while it types prints the rest at once
    (($('sel-bio').querySelector('.bio-body')) as HTMLElement).addEventListener('pointerdown', () => this.finishTyping());
    this.slam.canvas.className = 'fx';
    onArtLoad((name) => { if (name === this.cur.id && this.visible) this.relight(false); });
    $('sel-cards').addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('.card') as HTMLElement | null;
      if (b && !this.busy) this.pick(b.dataset.id!, true);
    });
    $('sel-bio-btn').addEventListener('click', () => this.bio(true));
    $('sel-bio-x').addEventListener('click', () => this.bio(false));
    $('sel-bio').addEventListener('click', (e) => { if (e.target === $('sel-bio')) this.bio(false); });
    $('sel-back').addEventListener('click', () => { if (!this.busy) this.hooks.onBack(); });
    this.go.addEventListener('click', () => this.confirm());
    this.tag.addEventListener('input', () => {
      this.tag.value = this.tag.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
      if (this.tag.value.length === 3) this.hooks.set(`nnp-tag-${this.cur.id}`, this.tag.value);
      this.drawDmd(true);
    });
    this.tag.addEventListener('focus', () => { this.hooks.sfx('select'); this.drawDmd(true); });
    this.tag.addEventListener('blur', () => this.drawDmd(true));
    for (const ev of ['keyup', 'select', 'click']) this.tag.addEventListener(ev, () => this.drawDmd(true));
    this.fill(false);
  }

  get visible(): boolean { return !this.root.classList.contains('hidden'); }
  /** The player that is highlighted right now (the last confirmed one is remembered across visits). */
  get current(): Character { return this.cur; }

  show(): void {
    this.busy = false;
    window.clearTimeout(this.timer);
    $('sel-vs').classList.add('hidden');
    this.bio(false, true);
    this.root.classList.remove('hidden');
    this.tavern.start();
    this.slamming = false;
    this.slam.clear();
    this.fill(false);
    $('sel-go').focus({ preventScroll: true });
    this.grinT = 0;
    this.lastT = performance.now();
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  hide(): void {
    if (!this.visible || this.wipe) return;
    window.clearTimeout(this.timer);
    this.root.classList.add('hidden');
    this.tavern.stop();
    this.busy = false;
    this.slamming = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /**
   * Burn the screen away over the game (which is already running under it), from the token, then hide. Taps go
   * through to the game meanwhile, and any tap or key finishes it at once (`skipWipe`).
   */
  burnOut(): void {
    if (!this.visible || this.wipe) return;
    this.root.style.pointerEvents = 'none';
    this.wipe = burnAway(this.root, this.cur.color, { x: 0.5, y: 0.62 }, () => {
      this.wipe = null;
      this.root.style.removeProperty('pointer-events');
      this.hide();
    }, reducedMotion());
  }

  skipWipe(): void { this.wipe?.skip(); }
  /** True while the burn-through wipe runs (the game is live under it). */
  get burning(): boolean { return this.wipe !== null; }

  /** The picked card's pixel face (the source of the face flight into the apron), with its on-screen rect. */
  faceSource(): { canvas: HTMLCanvasElement; rect: DOMRect } | null {
    const b = $('sel-cards').querySelector(`.card[data-id="${this.cur.id}"] canvas.px`) as HTMLCanvasElement | null;
    if (!b) return null;
    const rect = b.getBoundingClientRect();
    return rect.width > 0 ? { canvas: b, rect } : null;
  }

  /** The screen's own frame loop: portrait light (<= 30 fps), card faces, parallax, the DMD caret, typing, slam. */
  private loop(now: number): void {
    this.raf = 0;
    if (!this.visible) return;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastT) / 1000));
    this.lastT = now;
    const still = reducedMotion();
    // parallax
    const T = this.tilt;
    const k = still ? 1 : 1 - Math.exp(-dt * 6);
    const tx = still ? 0 : T.tx, ty = still ? 0 : T.ty;
    T.x += (tx - T.x) * k;
    T.y += (ty - T.y) * k;
    this.root.style.setProperty('--tx', T.x.toFixed(3));
    this.root.style.setProperty('--ty', T.y.toFixed(3));
    this.lit.tiltX = T.x;
    this.lit.tiltY = T.y;
    this.litAcc += dt;
    if (!still && this.litAcc >= 1 / 30) { this.lit.frame(this.litAcc); this.litAcc = 0; }
    this.grinT = Math.max(0, this.grinT - dt);
    this.paintFaces(dt);
    this.drawDmd(false);
    this.stepTyping(dt);
    if (this.slamming || this.slam.busy) this.slam.frame(dt);
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  /** Gravity tilt with a baseline that follows the phone over ~2 s, so any comfortable grip is "level". */
  private onMotion(e: DeviceMotionEvent): void {
    if (!this.visible) return;
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null || g.y == null) return;
    const T = this.tilt;
    // iOS reports gravity with the opposite sign; held to play, the screen's top edge is raised (+y per the spec)
    if (!T.sign) T.sign = g.y < -3 ? -1 : 1;
    const ang = (screen.orientation?.angle ?? 0) % 360;
    let x = g.x * T.sign, y = g.y * T.sign;
    if (ang === 90) [x, y] = [-y, x]; else if (ang === 270) [x, y] = [y, -x]; else if (ang === 180) { x = -x; y = -y; }
    const now = performance.now();
    const dt = Math.min(0.2, (now - T.motionAt) / 1000);
    T.motionAt = now;
    if (Number.isNaN(T.bx)) { T.bx = x; T.by = y; }
    const f = 1 - Math.exp(-dt / 2);
    T.bx += (x - T.bx) * f;
    T.by += (y - T.by) * f;
    T.tx = Math.max(-1, Math.min(1, -(x - T.bx) / 3));
    T.ty = Math.max(-1, Math.min(1, (y - T.by) / 3));
  }

  /** The cards' pixel faces: the picked one grins then idles, the other glances at it, BACK worries them, VS = rampage. */
  private paintFaces(dt: number): void {
    const curIdx = this.faces.findIndex((f) => f.id === this.cur.id);
    this.faces.forEach((f, i) => {
      if (!f.ctx || !f.img) return;
      f.nextBlink -= dt;
      if (f.nextBlink <= 0) { f.blink = 0.12; f.nextBlink = 1.8 + Math.random() * 3.2; }
      f.blink = Math.max(0, f.blink - dt);
      const on = i === curIdx;
      let expr: FaceExpr = 'idle';
      if (this.slamming) expr = on ? 'rampage' : 'worry';
      else if (this.worry) expr = 'worry';
      else if (on && this.grinT > 0) expr = 'grin';
      else if (f.blink > 0) expr = 'blink';
      const look: FaceLook = on || this.slamming ? 0 : (curIdx < i ? -1 : 1);
      const snap: FaceSnapshot = { char: f.id, color: f.color, expr, look, hurt: 0 };
      const key = faceKey(snap);
      if (key === f.key) return;
      f.key = key;
      paintFace(f.img.data, snap);
      f.ctx.putImageData(f.img, 0, 0);
    });
  }

  /** The TAG on a little dot-matrix display in the character's colour, the caret blinking under the letter being typed. */
  private drawDmd(force: boolean): void {
    const cv = this.dmd;
    if (!cv) return;
    const focused = document.activeElement === this.tag;
    const pos = Math.min(2, this.tag.selectionStart ?? this.tag.value.length);
    const blink = focused && ((performance.now() / 400) | 0) % 2 === 0;
    const key = `${this.tag.value}|${this.cur.color}|${focused ? pos : -1}|${blink}|${cv.clientWidth}`;
    if (!force && key === this.dmdKey) return;
    this.dmdKey = key;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cv.clientWidth * dpr)), h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d');
    if (!g) return;
    const COLS = 17, ROWS = 9; // 3 glyphs of 5 + 2 gaps; 7 rows + a gap + the caret row
    const pitch = Math.min(w / (COLS + 1.5), h / (ROWS + 1.2));
    const ox = (w - pitch * COLS) / 2 + pitch / 2, oy = (h - pitch * ROWS) / 2 + pitch / 2;
    g.fillStyle = '#07060c';
    g.fillRect(0, 0, w, h);
    const text = (this.tag.value + '   ').slice(0, 3);
    const cols = dmdColumns(text);
    const lit = this.cur.color;
    const r = pitch * 0.36;
    for (let cx = 0; cx < COLS; cx++) {
      const glyph = Math.floor(cx / 6), inGlyph = cx % 6 < 5;
      const empty = text[glyph] === ' ';
      const m = inGlyph && !empty ? (cols[cx] ?? 0) : 0;
      for (let cy = 0; cy < ROWS; cy++) {
        let on = cy < 7 && (m >> cy) & 1;
        if (cy === 8 && blink && inGlyph && glyph === pos) on = 1;
        g.fillStyle = on ? lit : 'rgba(255,255,255,0.07)';
        g.beginPath();
        g.arc(ox + cx * pitch, oy + cy * pitch, on ? r : r * 0.8, 0, Math.PI * 2);
        g.fill();
      }
    }
  }

  /** Start typing the dossier (instant under reduced motion). */
  private startTyping(): void {
    this.typing.length = 0;
    this.typeI = this.typeC = 0;
    const body = $('sel-bio').querySelector('.bio-body') as HTMLElement;
    for (const el of Array.from(body.querySelectorAll('h4, p'))) {
      const node = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE) as Text | undefined;
      if (!node) continue;
      this.typing.push({ node, full: node.data });
      node.data = '';
    }
    if (reducedMotion()) this.finishTyping();
  }

  private stepTyping(dt: number): void {
    if (this.typeI >= this.typing.length || !this.bioOpen) return;
    let n = Math.max(1, Math.round(dt * TYPE_CPS));
    while (n > 0 && this.typeI < this.typing.length) {
      const L = this.typing[this.typeI];
      if (this.typeC === 0) this.hooks.sfx('blip');
      const take = Math.min(n, L.full.length - this.typeC);
      this.typeC += take;
      n -= take;
      L.node.data = L.full.slice(0, this.typeC);
      if (this.typeC >= L.full.length) { this.typeI++; this.typeC = 0; if (n > 0) break; } // one line per frame at most
    }
  }

  private finishTyping(): void {
    for (const L of this.typing) L.node.data = L.full;
    this.typeI = this.typing.length;
  }

  /** Hand the decoded portrait to the lit canvas (the <img> underneath is the fallback). */
  private relight(swing: boolean): void {
    const pic = $('sel-hero').querySelector('.pic > div') as HTMLElement;
    const img = art(this.cur.id);
    this.lit.setColors(this.cur.color, this.cur.color2);
    if (this.lit.canvas.parentElement !== pic) pic.appendChild(this.lit.canvas);
    this.lit.setImage(img, swing && !reducedMotion());
    this.lit.frame(0.001);
  }

  private pick(id: string, animate: boolean): void {
    if (id === this.cur.id) return;
    this.cur = characterById(id);
    this.hooks.sfx('select');
    this.grinT = 1.3;
    this.fill(animate);
  }

  private step(d: number): void {
    const i = CHARACTERS.findIndex((c) => c.id === this.cur.id);
    this.pick(CHARACTERS[(i + d + CHARACTERS.length) % CHARACTERS.length].id, true);
  }

  /** Paint the highlighted character into the hero, the cards and the backdrop. */
  private fill(animate: boolean): void {
    const c = this.cur;
    const idx = CHARACTERS.indexOf(c);
    this.root.style.setProperty('--a', neonCss(c.color));
    this.root.style.setProperty('--b', neonCss(c.color2));
    // readable versions of the accent for small text (APCA |Lc| 60): as text on the dark UI, and under black text
    this.root.style.setProperty('--ink', neonCss(readable(c.color, '#06070e', 60, 'text')));
    this.root.style.setProperty('--fill', neonCss(readable(c.color, '#000000', 60, 'fill')));
    const pic = $('sel-hero').querySelector('.pic > div') as HTMLElement;
    pic.innerHTML = portraitHtml(c, `hero-${c.id}-`, 'img');
    hydrate(pic);
    this.relight(animate);
    $('sel-hero').querySelector('.handle')!.textContent = c.handle;
    $('sel-hero').querySelector('.nm')!.textContent = c.name;
    $('sel-hero').querySelector('.tg')!.innerHTML = `<b>[${esc(c.tag)}]</b> ${esc(c.role.toUpperCase())} · ${c.age}`;
    const pips = (n: number): string => Array.from({ length: 5 }, (_, i) => `<s class="${i < n ? 'on' : ''}"></s>`).join('');
    $('sel-hero').querySelector('.stats')!.innerHTML =
      [['PRECISION', c.stats.precision], ['NUDGE', c.stats.nudge], ['TEMPO', c.stats.tempo]]
        .map(([k, v]) => `<div class="stat"><span>${k}</span><i aria-label="${v} of 5">${pips(v as number)}</i></div>`).join('');
    $('sel-intro').textContent = c.intro;
    for (const b of Array.from($('sel-cards').children) as HTMLElement[]) {
      const on = b.dataset.id === c.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    this.go.textContent = `DROP QUARTER · PLAY AS ${c.handle}`;
    this.tag.value = cleanTag(this.hooks.get(`nnp-tag-${c.id}`), c);
    $('sel-bio-t').textContent = `DOSSIER: ${c.handle}`;
    const body = $('sel-bio').querySelector('.bio-body') as HTMLElement;
    body.innerHTML =
      `<div class="idp">${portraitHtml(c, `bio-${c.id}-`, 'bust')}</div>` +
      `<h4>${esc(c.name.toUpperCase())} · ${c.age}</h4><p>${esc(c.role)} · [${esc(c.tag)}]</p>` +
      `<p>${esc(c.bio)}</p><p class="set">${esc(SETTING)}<span class="cur"></span></p>`;
    hydrate(body);
    this.tavern.setAccent(c.color, c.color2, idx % 2);
    this.drawDmd(true);
    if (animate) {
      const h = $('sel-hero');
      h.classList.remove('swap');
      void h.offsetWidth; // restart the animation
      h.classList.add('swap');
      const f = $('sel-flash');
      f.classList.remove('go');
      void f.offsetWidth;
      f.classList.add('go');
    }
  }

  private bio(open: boolean, silent = false): void {
    if (open === this.bioOpen && !silent) return;
    this.bioOpen = open;
    $('sel-bio').classList.toggle('hidden', !open);
    if (!silent) this.hooks.sfx('bio');
    if (open) this.startTyping(); else this.finishTyping();
    if (open) ($('sel-bio-x') as HTMLElement).focus({ preventScroll: true });
    else if (!silent && this.visible) this.go.focus({ preventScroll: true });
  }

  /** Lock in: the VS / READY slam, then hand over to the game. */
  private confirm(): void {
    if (this.busy || !this.visible) return;
    this.busy = true;
    const c = this.cur;
    const tag = cleanTag(this.tag.value, c);
    this.tag.value = tag;
    this.hooks.set(`nnp-tag-${c.id}`, tag);
    this.hooks.set('nnp-char', c.id);
    this.hooks.sfx('confirm');
    this.bio(false, true);
    (document.activeElement as HTMLElement | null)?.blur();
    const vs = $('sel-vs');
    vs.innerHTML =
      `<div class="vsp">${portraitHtml(c, 'vs-', 'img')}</div>` +
      `<img class="tok" src="${artUrl('token')}" alt="" draggable="false" />` +
      `<div class="p">P1 · ${esc(tag)}</div><div class="h" data-t="${esc(c.handle)}">${esc(c.handle)}</div><div class="r">READY?</div>`;
    hydrate(vs);
    vs.prepend(this.slam.canvas);
    vs.classList.remove('hidden');
    const f = $('sel-flash');
    f.classList.remove('go');
    void f.offsetWidth;
    f.classList.add('go');
    const reduced = reducedMotion();
    if (!reduced) {
      // the slam: arcs crack round the handle, then the token lands with a knock, a burst of embers and a shake
      this.slamming = true;
      this.slam.begin(c.color);
      this.slam.zap(0.5, 0.45, 3);
      this.slam.burst(0.5, 0.45, 18, 380);
      vs.classList.remove('shake');
      window.setTimeout(() => {
        if (!this.slamming) return;
        this.hooks.sfx('knock');
        this.slam.burst(0.5, 0.64, 44, 620);
        this.slam.zap(0.5, 0.64, 2);
        void vs.offsetWidth;
        vs.classList.add('shake');
      }, 420);
    }
    this.timer = window.setTimeout(() => { this.slamming = false; this.hooks.onConfirm(c, tag); }, reduced ? 250 : 1000);
  }

  /** Keyboard control. Called by the app while this screen is up. */
  handleKey(e: KeyboardEvent): void {
    if (e.repeat || this.busy || e.metaKey || e.ctrlKey || e.altKey) return;
    const typing = e.target === this.tag;
    const onButton = (e.target as HTMLElement)?.tagName === 'BUTTON';
    if (e.code === 'Escape') {
      e.preventDefault();
      if (typing) this.tag.blur();
      else if (this.bioOpen) this.bio(false);
      else this.hooks.onBack();
      return;
    }
    if (typing) {
      if (e.code === 'Enter') { e.preventDefault(); this.confirm(); }
      return; // letters go into the tag box
    }
    if (e.code === 'Enter' || e.code === 'Space') {
      if (onButton) return; // let the focused button's own click do it
      e.preventDefault();
      if (this.bioOpen) this.bio(false); else this.confirm();
      return;
    }
    if (this.bioOpen) { if (e.code === 'KeyB') this.bio(false); return; }
    if (e.code === 'ArrowLeft' || e.code === 'ArrowUp' || e.code === 'KeyA' || e.code === 'KeyW') { e.preventDefault(); this.step(-1); }
    else if (e.code === 'ArrowRight' || e.code === 'ArrowDown' || e.code === 'KeyD' || e.code === 'KeyS') { e.preventDefault(); this.step(1); }
    else if (e.code === 'KeyB') this.bio(true);
    else if (e.code === 'KeyT') { e.preventDefault(); this.tag.focus(); this.tag.select(); }
  }
}
