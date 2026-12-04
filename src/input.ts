type Zone = 'L' | 'R' | 'P';

/** Multi-touch + keyboard input. Left half = left flipper, right half = right flipper,
 *  bottom-right lane zone = plunger. */
export class Input {
  left = false;
  right = false;
  plunger = false;
  private pointers = new Map<number, Zone>();
  private keys = new Set<string>();

  constructor(private canvas: HTMLCanvasElement, private onGesture: () => void) {
    const opts = { passive: false } as AddEventListenerOptions;
    window.addEventListener('pointerdown', (e) => this.down(e), opts);
    window.addEventListener('pointerup', (e) => this.up(e), opts);
    window.addEventListener('pointercancel', (e) => this.up(e), opts);
    window.addEventListener('touchend', () => this.onGesture(), opts);
    window.addEventListener('keydown', (e) => this.key(e, true));
    window.addEventListener('keyup', (e) => this.key(e, false));
    window.addEventListener('blur', () => this.reset());
    // Block iOS pinch/scroll gestures
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
      document.addEventListener(t, (e) => e.preventDefault());
    }
    document.addEventListener('touchmove', (e) => e.preventDefault(), opts);
    document.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private zoneFor(e: PointerEvent): Zone {
    const r = this.canvas.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    const ny = (e.clientY - r.top) / r.height;
    if (nx > 0.78 && ny > 0.7 && nx <= 1.05) return 'P';
    return e.clientX < window.innerWidth / 2 ? 'L' : 'R';
  }

  private down(e: PointerEvent): void {
    this.onGesture();
    if ((e.target as HTMLElement).closest('#overlay')) return;
    e.preventDefault();
    this.pointers.set(e.pointerId, this.zoneFor(e));
    this.sync();
  }

  private up(e: PointerEvent): void {
    this.onGesture();
    this.pointers.delete(e.pointerId);
    this.sync();
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (down) this.onGesture();
    const handled = ['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'Space'];
    if (!handled.includes(e.code)) return;
    if ((e.target as HTMLElement).tagName === 'BUTTON' && e.code === 'Space') return;
    e.preventDefault();
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    this.sync();
  }

  private reset(): void {
    this.pointers.clear();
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
