/**
 * Shared stage fitting for every renderer backend: the canvas is always W x CANVAS_H world units scaled uniformly
 * to fit #stage (letterboxed, centred by CSS), and the DOM dialogs (#overlay, #select) get the same size with
 * 1em = 4 world units. Input maps pointers through the canvas's bounding rect, so as long as every backend sizes
 * the canvas with `stageScale`, touch zones line up identically.
 */
import { CANVAS_H, W } from '../constants';

/** CSS px per world unit for a stage of vw x vh CSS px. */
export function stageScale(vw: number, vh: number): number {
  return Math.min(vw / W, vh / CANVAS_H);
}

/** Size the DOM dialogs to the table (s = CSS px per world unit). */
export function sizeDomOverlays(s: number): void {
  for (const id of ['overlay', 'select']) {
    const ov = document.getElementById(id);
    if (!ov) continue;
    ov.style.width = `${W * s}px`;
    ov.style.height = `${CANVAS_H * s}px`;
    ov.style.fontSize = `${s * 4}px`;
  }
}
