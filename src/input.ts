import { CANVAS_H, H, HEADER, NUDGE, PLUNGER } from './constants';
import { quantPull } from './ghost';

type Zone = 'L' | 'R' | 'P' | 'N';

/** Multi-touch + keyboard input. Left half = left flipper, right half = right flipper,
 *  bottom-right lane zone = plunger, top strip tap / upward swipe = nudge. */
export class Input {
  left = false;
  right = false;
  plunger = false;
  /**
   * Pull-back plunger: 0..1 while a finger / mouse drags down in the lane (the drag distance over `PLUNGER.pullSpan` of
   * the table's height), -1 when nobody is dragging. A pointer that has not moved yet reads 0 (the plunger stays home).
   */
  pull = -1;
  /** A quick tap in the lane (no drag) or T / ArrowDown: next spring tension. */
  onSpring: () => void = () => {};
  /** Called with dir: +1 = nudge from the left, -1 = from the right, 0 = straight up. */
  onNudge: (dir: number) => void = () => {};
  /** Tap hotspot hook (normalized table coords); return true to consume the touch. */
  onTap: (nx: number, ny: number) => boolean = () => false;
  private pointers = new Map<number, Zone>();
  private starts = new Map<number, { x: number; y: number; t: number }>();
  private keys = new Set<string>();
  private pulls = new Map<number, number>();
  private moved = new Set<number>();
  /** Which kind of control the player is using right now (drives on-screen copy: "HOLD THE LANE" vs "HOLD SPACE"). */
  touchUI = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  /** While true (overlay up), game keys are left alone so Enter/Space can drive the dialog. */
  blocked = false;

  /** The renderer replaced the game canvas (WebGL fallback): measure pointer positions against the new one. */
  setCanvas(c: HTMLCanvasElement): void {
    this.canvas = c;
  }

  constructor(private canvas: HTMLCanvasElement, private onGesture: () => void) {
    const opts = { passive: false } as AddEventListenerOptions;
    window.addEventListener('pointerdown', (e) => this.down(e), opts);
    window.addEventListener('pointerup', (e) => this.up(e), opts);
    window.addEventListener('pointermove', (e) => this.move(e), opts);
    window.addEventListener('pointercancel', (e) => this.up(e, true), opts);
    window.addEventListener('touchend', () => this.onGesture(), opts);
    window.addEventListener('keydown', (e) => this.key(e, true));
    window.addEventListener('keyup', (e) => this.key(e, false));
    window.addEventListener('blur', () => this.reset());
    // Block iOS pinch/scroll gestures
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
      document.addEventListener(t, (e) => e.preventDefault());
    }
    // the page never scrolls or zooms, except lists that ask for it (EXPLOITS.DB)
    document.addEventListener('touchmove', (e) => { if (!(e.target as Element | null)?.closest?.('.dex, .bio-body')) e.preventDefault(); }, opts);
    document.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Pointer y in TABLE space (0 = arch top, 1 = bottom); negative over the backglass header. */
  private tableY(e: PointerEvent): number {
    const r = this.canvas.getBoundingClientRect();
    return (((e.clientY - r.top) / r.height) * CANVAS_H - HEADER) / H;
  }

  private zoneFor(e: PointerEvent): Zone {
    const r = this.canvas.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    const ty = this.tableY(e);
    if (nx > 0.78 && ty > 0.7 && nx <= 1.05) return 'P';
    if (ty < NUDGE.topStrip) return 'N';
    return e.clientX < window.innerWidth / 2 ? 'L' : 'R';
  }

  private down(e: PointerEvent): void {
    this.onGesture();
    this.touchUI = e.pointerType !== 'mouse';
    if ((e.target as HTMLElement).closest('#overlay')) return;
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    if (this.onTap(nx, (e.clientY - r.top) / r.height)) return;
    if (this.tableY(e) < 0) return; // the backglass header is display-only (apart from the pause button)
    const z = this.zoneFor(e);
    if (z === 'N') {
      this.onNudge(nx < 0.33 ? 1 : nx > 0.67 ? -1 : 0);
      return; // nudge taps never hold a flipper
    }
    this.pointers.set(e.pointerId, z);
    this.starts.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    if (z === 'P') this.pulls.set(e.pointerId, 0);
    this.sync();
  }

  /** Lane drags: how far below its start each lane pointer is (the deepest point it has reached is not kept: the
   *  plunger follows the finger, like a real knob). */
  private move(e: PointerEvent): void {
    if (this.pointers.get(e.pointerId) !== 'P') return;
    const s = this.starts.get(e.pointerId);
    if (!s) return;
    const h = this.canvas.getBoundingClientRect().height * (H / CANVAS_H);
    const p = Math.max(0, Math.min(1, (e.clientY - s.y) / (h * PLUNGER.pullSpan)));
    this.pulls.set(e.pointerId, p);
    if (Math.abs(e.clientY - s.y) > 6 || Math.abs(e.clientX - s.x) > 6) this.moved.add(e.pointerId);
    this.sync();
  }

  private up(e: PointerEvent, cancelled = false): void {
    this.onGesture();
    const s = this.starts.get(e.pointerId);
    const z = this.pointers.get(e.pointerId);
    // a quick tap in the lane with no drag picks the next spring tension
    if (s && !cancelled && z === 'P' && !this.moved.has(e.pointerId) && performance.now() - s.t < 300) this.onSpring();
    this.pulls.delete(e.pointerId);
    this.moved.delete(e.pointerId);
    if (s && !cancelled && z !== 'P') {
      const dy = e.clientY - s.y;
      const dx = e.clientX - s.x;
      const minPx = Math.max(NUDGE.swipeMinPx, this.canvas.getBoundingClientRect().height * 0.12);
      if (dy < -minPx && Math.abs(dx) < Math.abs(dy) * 0.7 && performance.now() - s.t < NUDGE.swipeMaxMs) {
        this.onNudge(0);
      }
    }
    this.starts.delete(e.pointerId);
    this.pointers.delete(e.pointerId);
    this.sync();
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (down) this.onGesture();
    if (down && !e.repeat) this.touchUI = false;
    const handled = ['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'Space', 'ArrowUp', 'KeyW', 'KeyN', 'ShiftLeft', 'ShiftRight', 'KeyT', 'ArrowDown'];
    if (this.blocked) return;
    if (!handled.includes(e.code)) return;
    if ((e.target as HTMLElement).tagName === 'BUTTON' && e.code === 'Space') return;
    e.preventDefault();
    if (down && !e.repeat) {
      if (e.code === 'ArrowUp' || e.code === 'KeyW' || e.code === 'KeyN') this.onNudge(0);
      else if (e.code === 'ShiftLeft') this.onNudge(1);
      else if (e.code === 'ShiftRight') this.onNudge(-1);
      else if (e.code === 'KeyT' || e.code === 'ArrowDown') this.onSpring();
    }
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    this.sync();
  }

  reset(): void {
    this.pointers.clear();
    this.starts.clear();
    this.pulls.clear();
    this.moved.clear();
    this.keys.clear();
    this.sync();
  }

  private sync(): void {
    const zones = new Set(this.pointers.values());
    this.left = zones.has('L') || this.keys.has('ArrowLeft') || this.keys.has('KeyA');
    this.right = zones.has('R') || this.keys.has('ArrowRight') || this.keys.has('KeyD');
    this.plunger = this.keys.has('Space');
    let pull = -1;
    for (const p of this.pulls.values()) pull = Math.max(pull, p);
    this.pull = quantPull(pull); // on the saved-replay grid (src/ghost.ts)
  }

  /** True while the lane zone is touched (touch glow / hint), whether it is pulling or not. */
  get laneHeld(): boolean {
    return this.pulls.size > 0 || this.keys.has('Space');
  }
}
