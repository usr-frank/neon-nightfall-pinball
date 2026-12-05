/**
 * Pre-game player select, fighting-game style. A DOM overlay (crisp text, same em-based sizing as the other dialogs)
 * over a canvas tavern backdrop. It owns no game state: it reports the choice through `onConfirm`.
 */
import type { Sfx } from './audio';
import { CHARACTERS, SETTING, characterById, cleanTag, type Character } from './characters';
import { artUrl, preload } from './assets';
import { Tavern } from './tavern';

export interface SelectHooks {
  sfx: (s: Sfx) => void;
  onConfirm: (c: Character, tag: string) => void;
  onBack: () => void;
  get: (k: string) => string | null;
  set: (k: string, v: string) => void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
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

  constructor(private hooks: SelectHooks) {
    preload(['copper-relay-bg', 'logo', 'token', ...CHARACTERS.flatMap((c) => [`${c.id}`, `${c.id}-bust`, `${c.id}-face`])]);
    this.cur = characterById(hooks.get('nnp-char'));
    $('sel-cards').innerHTML = CHARACTERS.map((c) =>
      `<button class="card" role="radio" data-id="${c.id}" style="--a:${c.color}"><span class="p1">P1</span>` +
      `<span class="av">${portraitHtml(c, `av-${c.id}-`, 'face', '14 8 72 72')}</span>` +
      `<span><b>${esc(c.card)}</b><small>[${esc(c.tag)}]</small></span></button>`).join('');
    hydrate($('sel-cards'));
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
    });
    this.tag.addEventListener('focus', () => this.hooks.sfx('select'));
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
    this.fill(false);
    $('sel-go').focus({ preventScroll: true });
  }

  hide(): void {
    if (!this.visible) return;
    window.clearTimeout(this.timer);
    this.root.classList.add('hidden');
    this.tavern.stop();
    this.busy = false;
  }

  private pick(id: string, animate: boolean): void {
    if (id === this.cur.id) return;
    this.cur = characterById(id);
    this.hooks.sfx('select');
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
    this.root.style.setProperty('--a', c.color);
    this.root.style.setProperty('--b', c.color2);
    const pic = $('sel-hero').querySelector('.pic > div') as HTMLElement;
    pic.innerHTML = portraitHtml(c, `hero-${c.id}-`, 'img');
    hydrate(pic);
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
      `<div class="p">P1 · ${esc(tag)}</div><div class="h">${esc(c.handle)}</div><div class="r">READY?</div>`;
    hydrate(vs);
    vs.classList.remove('hidden');
    const f = $('sel-flash');
    f.classList.remove('go');
    void f.offsetWidth;
    f.classList.add('go');
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.timer = window.setTimeout(() => this.hooks.onConfirm(c, tag), reduced ? 250 : 1000);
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
