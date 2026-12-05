/**
 * Art pack loader (public/art/*.webp, shrunk from the original 18 MB pack to about 0.5 MB so the offline cache stays
 * small). Images load lazily and never block the game: `art(name)` returns the image once it has decoded and `null`
 * before that (or if the file is missing), and every caller keeps its drawn / vector fallback for that case.
 */
const BASE = './art/';
const cache = new Map<string, HTMLImageElement>();
const listeners: ((name: string) => void)[] = [];

export const artUrl = (name: string): string => `${BASE}${name}.webp`;

export function art(name: string): HTMLImageElement | null {
  let im = cache.get(name);
  if (!im) {
    im = new Image();
    im.decoding = 'async';
    im.onload = () => { for (const f of listeners) f(name); };
    im.src = artUrl(name);
    cache.set(name, im);
  }
  return im.complete && im.naturalWidth > 0 ? im : null;
}

/** Start loading images now (so the select screen and menu never pop in). */
export function preload(names: string[]): void {
  for (const n of names) art(n);
}

/** Called when an image finishes loading. */
export function onArtLoad(fn: (name: string) => void): void {
  listeners.push(fn);
}
