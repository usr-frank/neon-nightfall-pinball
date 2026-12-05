import { CANVAS_H, H, HEADER, NUDGE } from './constants';

type Zone = 'L' | 'R' | 'P' | 'N';

/** Multi-touch + keyboard input. Left half = left flipper, right half = right flipper,
 *  bottom-right lane zone = plunger, top strip tap / upward swipe = nudge. */
export class Input {
  left = false;
  right = false;
  plunger = false;
  /** Called with dir: +1 = nudge from the left, -1 = from the right, 0 = straight up. */
  onNudge: (dir: number) => void = () => {};
  /** Tap hotspot hook (normalized table coords); return true to consume the touch. */
  onTap: (nx: number, ny: number) => boolean = () => false;
  private pointers = new Map<number, Zone>();
  private starts = new Map<number, { x: number; y: number; t: number }>();
  private keys = new Set<string>();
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
    this.sync();
  }

  private up(e: PointerEvent, cancelled = false): void {
    this.onGesture();
    const s = this.starts.get(e.pointerId);
    const z = this.pointers.get(e.pointerId);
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
    const handled = ['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'Space', 'ArrowUp', 'KeyW', 'KeyN', 'ShiftLeft', 'ShiftRight'];
    if (this.blocked) return;
    if (!handled.includes(e.code)) return;
    if ((e.target as HTMLElement).tagName === 'BUTTON' && e.code === 'Space') return;
    e.preventDefault();
    if (down && !e.repeat) {
      if (e.code === 'ArrowUp' || e.code === 'KeyW' || e.code === 'KeyN') this.onNudge(0);
      else if (e.code === 'ShiftLeft') this.onNudge(1);
      else if (e.code === 'ShiftRight') this.onNudge(-1);
    }
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    this.sync();
  }

  reset(): void {
    this.pointers.clear();
    this.starts.clear();
    this.keys.clear();
    this.sync();
  }

  private sync(): void {
    const zones = new Set(this.pointers.values());
    this.left = zones.has('L') || this.keys.has('ArrowLeft') || this.keys.has('KeyA');
    this.right = zones.has('R') || this.keys.has('ArrowRight') || this.keys.has('KeyD');
    this.plunger = zones.has('P') || this.keys.has('Space');
  }
}
