/**
 * The Net-Warp as a 3D tunnel (Three backend): a stack of thin neon rings over the lead ball while `s.warp` runs,
 * flaring wider as they rise toward the camera. Going in (before the zone swap) they stream down into the ball, coming
 * out they stream up from it. Additive, alpha-preserving (`glowMaterial`), on the bloom layer; Pixi's flat tunnel and
 * dial-up dialog stay on top. Hidden under reduced motion. A fixed pool: nothing is allocated per frame.
 */
import { Color, Group, Mesh, type MeshBasicMaterial, TorusGeometry } from 'three';
import { BLOOM_LAYER, glowMaterial } from './tableParts3d';
import type { RenderSnapshot } from './types';

const N = 10;

export class WarpTunnel3d {
  readonly root = new Group();
  private rings: Mesh<TorusGeometry, MeshBasicMaterial>[] = [];
  private t = 0;
  private c0 = new Color();
  private c1 = new Color();

  constructor() {
    const geo = new TorusGeometry(1, 0.05, 6, 56);
    for (let i = 0; i < N; i++) {
      const m = new Mesh(geo, glowMaterial());
      m.layers.enable(BLOOM_LAYER);
      m.renderOrder = 5;
      this.rings.push(m);
      this.root.add(m);
    }
    this.root.visible = false;
  }

  /** `primary` / `secondary`: the zone palette (hex strings). */
  update(s: RenderSnapshot, primary: string, secondary: string, dt: number, reduced: boolean): void {
    const w = s.warp;
    if (!w.active || reduced) { this.root.visible = false; return; }
    this.root.visible = true;
    this.t += dt;
    const b = s.balls[0];
    this.root.position.set(b ? b.x : 40, b ? -b.y : -80, 0);
    this.c0.set(primary);
    this.c1.set(secondary);
    const env = Math.sin(Math.PI * Math.min(1, Math.max(0, w.progress)));
    const dir = w.swapped ? 1 : -1; // in: rings fall into the ball; out: they rise from it
    for (let i = 0; i < N; i++) {
      const r = this.rings[i];
      let u = (i / N + dir * this.t * 0.9) % 1;
      if (u < 0) u += 1;
      r.position.z = 1 + u * 34;
      r.scale.setScalar(2.5 + u * u * 16);
      r.rotation.z = this.t * (i % 2 ? 1.3 : -0.9) + i;
      r.material.color.copy(i % 2 ? this.c1 : this.c0);
      r.material.opacity = env * (1 - u) * Math.min(1, u * 6) * 1.6;
    }
  }

  dispose(): void {
    this.rings[0]?.geometry.dispose();
    for (const r of this.rings) r.material.dispose();
  }
}
