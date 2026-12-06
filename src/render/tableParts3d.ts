/**
 * The table hardware as real 3D models for ThreePinballRenderer: rails + posts, slings, pop bumpers, the core tower
 * (4 damage stages), the memory scoop + turbine, the flippers and the plunger tip, all from `public/models/table.glb`
 * (assets/blender/build_glb.py), plus the parts drawn in code here: the neon strip on every rail crown, the core's
 * LEDs and shot outline, the scoop's LED ring, the overhead chrome wireform with its data packets, the two flasher
 * domes, and an invisible depth-only playfield with a hole over the scoop (so the bore and anything below z = 0 is
 * hidden by the table, except inside the hole).
 *
 * Frame: the renderer's table group (x right, y = -game y, z out of the playfield, 1 unit = 1 world unit), which is
 * also the glTF's frame (exported without the y-up conversion). Reads only the RenderSnapshot; no allocation in
 * `update()` (materials are cloned per instance once; colours are set in place).
 */
import {
  Box3, BoxGeometry, BufferGeometry, CatmullRomCurve3, Color, CustomBlending, CylinderGeometry, DoubleSide, ExtrudeGeometry, OneFactor, SrcAlphaFactor, ZeroFactor,
  Float32BufferAttribute, Sprite, SpriteMaterial, Group, LineCurve3, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, Path, Shape, ShapeGeometry,
  SphereGeometry, TorusGeometry, TubeGeometry, Vector3, type Material,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Palette } from '../constants';
import { rayTexture, slingPrint } from './print3d';
import { visualConfig } from './visualConfig';
import type { RenderSnapshot, TableStaticLayout } from './types';
import { wireNormals, type WireN } from './wires';

export const TABLE_MODEL_URL = './models/table.glb';
/** Meshes that glow (neon, lit domes, LEDs, emissive inserts) are also on this layer: the bloom pass renders only it. */
export const BLOOM_LAYER = 1;
const GLOWING = ['BumperDome', 'BumperLed', 'SlingCap', 'SlingPlastic', 'SlingEdge', 'Slot', 'CrackEmber', 'CoreInside', 'FlipperRubber'];
const BUMPER_R = 5.5;
const PACKETS = 6;
const MAX_BUMPERS = 4;
const TOP = 1.7; // the tower's top face (build_hero.py)

const hexOf = (c: string): number => parseInt(c.slice(1), 16);
export { hexOf };
/** Is `m` (or a mesh using it) the glTF material called `name`? */
const named = (m: Material | Material[], name: string): boolean => !Array.isArray(m) && m.name === name;

interface Bumper3d { root: Object3D; dome: MeshStandardMaterial; led: MeshStandardMaterial }

export class TableParts3d {
  readonly root = new Group();
  /** The depth-only playfield (hidden for the mirrored reflection pass, where everything lies below z = 0). */
  depthPlane: Mesh | null = null;
  ready = false;
  private failed = false;
  private rails: Object3D | null = null;
  private neon: Mesh | null = null;
  private neonMat = new MeshBasicMaterial({ color: 0xffffff, toneMapped: false, side: DoubleSide });
  private slings: { body: Object3D; band: Object3D; cap: MeshStandardMaterial; edge: MeshStandardMaterial }[] = [];
  private bumpers: Bumper3d[] = [];
  private cores: Object3D[] = [];
  private coreStage = -1;
  private ember: MeshStandardMaterial[] = [];
  private coreInside: MeshStandardMaterial[] = [];
  private leds: MeshBasicMaterial[] = [];
  private outline: MeshBasicMaterial | null = null;
  private scoop: Object3D | null = null;
  private turbine: Object3D | null = null;
  private lockRing: MeshBasicMaterial | null = null;
  private plunger: Object3D | null = null;
  private slot: MeshStandardMaterial | null = null;
  private flippers: { root: Object3D; rubber: MeshStandardMaterial }[] = [];
  private domes: { root: Object3D; glass: MeshStandardMaterial; core: MeshBasicMaterial; shaft: Sprite }[] = [];
  private packets: Mesh[] = [];
  private drops: { mesh: Mesh; mat: MeshStandardMaterial; z: number }[] = [];
  private spinner: Object3D | null = null;
  private spinMat: MeshStandardMaterial | null = null;
  private kick: Mesh | null = null;
  private kickY = 0;
  private packetMat: MeshBasicMaterial | null = null;
  private packetT = 0;
  private wf: WireN[][] | null = null;
  private spin = 0;
  /** Wear amount (uniform shared by every patched material; visualConfig.three.wear.amount, live). */
  private wearK = { value: 1 };
  private t = 0;
  private c = new Color();

  /** Load the model and build the parts for this layout (call once; `ready` flips when it is in). */
  load(L: TableStaticLayout, onReady: () => void): void {
    new GLTFLoader().load(TABLE_MODEL_URL, (gltf) => {
      try {
        this.build(L, gltf.scene);
        this.ready = true;
        onReady();
      } catch (e) {
        this.failed = true;
        console.warn('[nnp] 3D table parts unavailable, keeping the flat ones', e);
      }
    }, undefined, (e) => {
      this.failed = true;
      console.warn('[nnp] table model failed to load, keeping the flat parts', e);
    });
  }

  get unavailable(): boolean { return this.failed; }

  private build(L: TableStaticLayout, scene: Object3D): void {
    const node = (name: string): Object3D => {
      const o = scene.getObjectByName(name);
      if (!o) throw new Error(`table.glb: missing node ${name}`);
      return o;
    };
    /** Clone a node with its own copies of the named materials (so instances can be tinted apart). */
    const instance = (name: string, own: string[]): { o: Object3D; mats: Map<string, MeshStandardMaterial> } => {
      const o = node(name).clone(true);
      const mats = new Map<string, MeshStandardMaterial>();
      o.traverse((m) => {
        if (!(m instanceof Mesh)) return;
        const mm = m.material as MeshStandardMaterial;
        if (own.includes(mm.name)) {
          const c = mats.get(mm.name) ?? (mm.clone() as MeshStandardMaterial);
          mats.set(mm.name, c);
          m.material = c;
        }
      });
      return { o, mats };
    };
    const R = this.root;

    // depth-only playfield: hides everything under z = 0 except through the scoop's bore
    const field = new Shape().moveTo(-4, 4).lineTo(L.width + 4, 4).lineTo(L.width + 4, -L.height - 4).lineTo(-4, -L.height - 4).closePath();
    field.holes.push(new Path().absarc(L.lock.x, -L.lock.y, 4.45, 0, Math.PI * 2, true));
    const depth = new Mesh(new ShapeGeometry(field, 48), new MeshBasicMaterial({ colorWrite: false }));
    depth.renderOrder = -1;
    R.add(depth);
    this.depthPlane = depth;

    this.rails = node('rails').clone(true);
    R.add(this.rails);
    this.neon = new Mesh(neonStrip(L, 0.42, 1.42), this.neonMat);
    R.add(this.neon);

    // slings: the Blender body, posts and rubber band, with a printed acrylic plastic over the top in place of the
    // moulded cap (its print glows in the sling colour, its edges carry the light like real acrylic)
    const box = new Box3();
    L.slings.forEach((sl, i) => {
      const o = node(`sling${i}`).clone(true);
      const band = node(`slingband${i}`).clone(true);
      let top = 1.2;
      o.updateMatrixWorld(true);
      o.traverse((m) => {
        if (!(m instanceof Mesh) || !named(m.material, 'SlingCap')) return;
        top = Math.max(top, box.setFromObject(m).max.z);
        m.visible = false;
      });
      const p = slingPlastic(sl, top + 0.05);
      R.add(o, band, p.mesh);
      this.slings.push({ body: o, band, cap: p.top, edge: p.edge });
    });

    for (let i = 0; i < MAX_BUMPERS; i++) {
      const { o, mats } = instance('bumper', ['BumperDome', 'BumperLed']);
      o.visible = false;
      R.add(o);
      this.bumpers.push({ root: o, dome: mats.get('BumperDome')!, led: mats.get('BumperLed')! });
    }

    for (let k = 0; k < 4; k++) {
      const o = node(`core${k}`).clone(true);
      o.position.set(L.core.x, -L.core.y, 0);
      o.rotation.z = -L.core.angle; // clockwise on screen = negative about +z with y up
      o.visible = false;
      o.traverse((m) => {
        if (!(m instanceof Mesh)) return;
        if (named(m.material, 'CrackEmber') && !this.ember.includes(m.material)) this.ember.push(m.material);
        if (named(m.material, 'CoreInside') && !this.coreInside.includes(m.material)) this.coreInside.push(m.material);
      });
      R.add(o);
      this.cores.push(o);
    }
    const ledGeo = new SphereGeometry(0.4, 16, 8);
    for (let i = 0; i < 3; i++) {
      const mat = new MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
      const m = new Mesh(ledGeo, mat);
      m.scale.z = 0.5;
      // the tower's LED sockets (build_hero.py), in its rotated frame
      const lx = -3.9, ly = -1.2 + 1.1 * i, ca = Math.cos(L.core.angle), sa = Math.sin(L.core.angle);
      m.position.set(L.core.x + lx * ca - ly * sa, -(L.core.y + lx * sa + ly * ca), TOP + 0.05);
      R.add(m);
      this.leds.push(mat);
    }
    const hull = L.core.hull.map((p) => new Vector3(p.x, -p.y, 0.18));
    this.outline = glowMaterial();
    R.add(new Mesh(new TubeGeometry(new CatmullRomCurve3(hull, true, 'catmullrom', 0), hull.length * 8, 0.16, 6, true), this.outline));

    this.scoop = node('scoop').clone(true);
    this.scoop.position.set(L.lock.x, -L.lock.y, 0);
    this.turbine = node('turbine').clone(true);
    this.turbine.position.set(L.lock.x, -L.lock.y, -1.1);
    this.lockRing = glowMaterial();
    const ring = new Mesh(new TorusGeometry(4.3, 0.14, 8, 64), this.lockRing);
    ring.position.set(L.lock.x, -L.lock.y, 0.38);
    R.add(this.scoop, this.turbine, ring);

    const pl = instance('plunger', ['Slot']);
    this.plunger = pl.o;
    this.slot = pl.mats.get('Slot')!;
    R.add(this.plunger);

    for (const f of L.flippers) {
      const { o, mats } = instance('flipper', ['FlipperRubber']);
      o.scale.set(f.length / 18, f.radius / 1.4, 1);
      R.add(o);
      this.flippers.push({ root: o, rubber: mats.get('FlipperRubber')! });
    }
    this.buildWireform(L);
    this.buildShotParts(L);
    this.buildDomes();
    this.buildRubbers(L);
    if (visualConfig.three.wear.enabled) this.applyWear();

    // lit (PBR) parts cast and take the key light's shadows; the code-built glows and LEDs don't
    R.traverse((m) => {
      if (!(m instanceof Mesh)) return;
      if (m.material instanceof MeshStandardMaterial || Array.isArray(m.material)) m.castShadow = m.receiveShadow = true;
      // glows + the depth-only playfield (it still hides what lies under z = 0 in the bloom pass)
      if (!(m.material instanceof MeshStandardMaterial) || GLOWING.includes(m.material.name)) m.layers.enable(BLOOM_LAYER);
    });
  }

  /** Drop targets (yellow plastic blades that sink into the playfield), the left-orbit spinner, the kickback plunger. */
  private buildShotParts(L: TableStaticLayout): void {
    const R = this.root;
    for (const d of L.drops) {
      const mat = new MeshStandardMaterial({ color: 0xffd23a, roughness: 0.35, metalness: 0, emissive: 0xffc21a, emissiveIntensity: 0.15 });
      const m = new Mesh(new BoxGeometry(d.halfLen * 2, d.halfThick * 2, 2.6), mat);
      m.position.set(d.x, -d.y, 1.3);
      m.rotation.z = -d.angle;
      m.castShadow = m.receiveShadow = true;
      R.add(m);
      this.drops.push({ mesh: m, mat, z: 1.3 });
    }
    const sp = L.spinner;
    const steel = new MeshStandardMaterial({ color: 0xc9d2ee, metalness: 1, roughness: 0.25 });
    const brackets = new Group();
    for (const sx of [-1, 1]) {
      const b = new Mesh(new BoxGeometry(0.4, 0.5, 4.2), steel);
      b.position.set(sp.x + sx * (sp.halfW + 0.45), -sp.y, 2.1);
      brackets.add(b);
    }
    const spinner = new Group();
    spinner.position.set(sp.x, -sp.y, 3.6);
    // printed face (a real spinner carries a decal): magenta print that glows with the spin, so it reads under the wires
    this.spinMat = new MeshStandardMaterial({ color: 0x3a1030, metalness: 0.3, roughness: 0.3, emissive: 0xff2fd0, emissiveIntensity: 0.4 });
    const plate = new Mesh(new BoxGeometry(sp.halfW * 2, 0.16, 2.6), [steel, steel, this.spinMat, this.spinMat, steel, steel]);
    plate.position.z = -1.1;
    plate.layers.enable(BLOOM_LAYER);
    const axle = new Mesh(new CylinderGeometry(0.14, 0.14, sp.halfW * 2 + 0.9, 8), steel);
    axle.rotation.z = Math.PI / 2;
    spinner.add(plate, axle);
    R.add(brackets, spinner);
    this.spinner = spinner;
    const k = L.kickback;
    this.kickY = k.y + 6;
    this.kick = new Mesh(new BoxGeometry(3, 1.2, 1.4), steel);
    this.kick.position.set(k.x, -this.kickY, 0.7);
    R.add(this.kick);
    for (const o of [plate, axle, this.kick, ...brackets.children]) o.castShadow = o.receiveShadow = true;
  }

  private updateShotParts(s: RenderSnapshot, dt: number): void {
    const t = s.targets;
    const k = 1 - Math.exp(-dt * 30);
    this.drops.forEach((d, i) => {
      const target = t.drops.down[i] ? -1.5 : 1.3;
      d.z += (target - d.z) * k;
      d.mesh.position.z = d.z;
      d.mat.emissiveIntensity = 0.15 + 2.5 * (t.drops.flash[i] ?? 0);
    });
    if (this.spinner) this.spinner.rotation.x = t.spinner.angle;
    if (this.spinMat) this.spinMat.emissiveIntensity = 0.4 + Math.min(2.2, Math.abs(t.spinner.speed) * 0.05);
    if (this.kick) this.kick.position.y = -(this.kickY - 2 * t.kickback.flash);
  }

  /**
   * The wireform ramps (visual only, the Table moves riding balls along the same paths): a four-wire habitrail round
   * the ball's centre line (two floor wires it rolls on, two side guards), U hoops every `wireform.tie` units and posts
   * down to the playfield under the high runs. One merged chrome mesh.
   */
  private buildWireform(L: TableStaticLayout): void {
    const W = visualConfig.wireform, T = visualConfig.three.wireform, r = T.wire;
    const wires = wireNormals(L);
    this.wf = wires;
    const geos: BufferGeometry[] = [];
    // (side offset, height below the ball centre): floor wires touch a 2.2 ball, guards sit just above its equator
    const RAILS: [number, number][] = [[-1.1, 1.9], [1.1, 1.9], [-2.45, 0.3], [2.45, 0.3]];
    const bar = (a: Vector3, b: Vector3, rr: number): void => { geos.push(new TubeGeometry(new LineCurve3(a, b), 1, rr, 6, false)); };
    const P = (q: WireN, off: number, dz: number): Vector3 => new Vector3(q.x + q.nx * off, -(q.y + q.ny * off), q.z - dz);
    for (const w of wires) {
      const step = Math.max(1, Math.floor(w.length / 90));
      const sub = w.filter((_, i) => i % step === 0 || i === w.length - 1);
      for (const [off, dz] of RAILS) geos.push(new TubeGeometry(new CatmullRomCurve3(sub.map((q) => P(q, off, dz))), sub.length * 2, r, 6, false));
      const end = w[w.length - 1].s;
      for (let next = W.tie * 0.5, i = 0; i < w.length; i++) {
        const q = w[i];
        if (q.s < next || q.s > end - 0.5) continue;
        next = q.s + W.tie;
        // U hoop: across under the floor wires, up both sides to the guards
        bar(P(q, -2.45, 2.1), P(q, 2.45, 2.1), r * 0.7);
        bar(P(q, -2.45, 2.1), P(q, -2.45, 0.3), r * 0.7);
        bar(P(q, 2.45, 2.1), P(q, 2.45, 0.3), r * 0.7);
      }
      // posts under the high runs, on the side away from the table centre
      for (let next = 6, i = 0; i < w.length; i++) {
        const q = w[i];
        if (q.s < next || q.z < 4.5) continue;
        next = q.s + 22;
        const side = (q.x + q.nx - 40) ** 2 + (q.y + q.ny - 80) ** 2 > (q.x - q.nx - 40) ** 2 + (q.y - q.ny - 80) ** 2 ? 1 : -1;
        const h = q.z - 2.1;
        const post = new CylinderGeometry(r * 2, r * 2.6, h, 10);
        post.rotateX(Math.PI / 2);
        post.translate(q.x + q.nx * 2.45 * side, -(q.y + q.ny * 2.45 * side), h / 2);
        geos.push(post);
      }
    }
    const chrome = new MeshStandardMaterial({ color: 0xe4ebf6, metalness: 1, roughness: 0.16 });
    this.root.add(new Mesh(mergeGeometries(geos), chrome));
    for (const g of geos) g.dispose();
    // data packets riding the centre wire (like the Canvas fibre), faster with the combo
    this.packetMat = glowMaterial();
    const pg = new SphereGeometry(1, 12, 8);
    for (let i = 0; i < PACKETS; i++) {
      const m = new Mesh(pg, this.packetMat);
      m.scale.set(0.9, 0.3, 0.3);
      this.packets.push(m);
      this.root.add(m);
    }
  }

  /** Black rubber rings round every rail post (the posts sit at polyline ends and bends > 25 deg, as in
   *  build_table.py), one merged mesh, slightly rough and scuffed. Visual only (the colliders are the walls). */
  private buildRubbers(L: TableStaticLayout): void {
    const geos: BufferGeometry[] = [];
    const cos25 = Math.cos((25 * Math.PI) / 180);
    for (const line of L.walls) {
      const pts = [line[0], line[line.length - 1]];
      for (let i = 1; i < line.length - 1; i++) {
        const a = line[i - 1], b = line[i], c = line[i + 1];
        const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
        if ((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-9) < cos25) pts.push(b);
      }
      for (const p of pts) {
        const g = new TorusGeometry(1.62, 0.36, 8, 28);
        g.translate(p.x, -p.y, 1.45);
        geos.push(g);
      }
    }
    if (!geos.length) return;
    const rubber = new MeshStandardMaterial({ name: 'PostRubber', color: 0x101114, roughness: 0.62, metalness: 0 });
    this.root.add(new Mesh(mergeGeometries(geos), rubber));
    for (const g of geos) g.dispose();
  }

  /** Wear on the metal and rubber (the train-cab idea: nothing on a machine that has been played is clean): smudged
   *  roughness from 3D value noise, fine scratches, a polished band where the ball rides along the rails (object
   *  z 1.2..3), and grime darkening the base of every part where it meets the playfield. Patched into the glTF's
   *  metal / rubber materials with onBeforeCompile (object-space position, so the pattern stays put under the shake). */
  private applyWear(): void {
    const names = new Set(['BrushedSteel', 'Chrome', 'Gunmetal', 'Rubber', 'Anodised', 'Pearl', 'PostRubber']);
    const done = new Set<Material>();
    const k = this.wearK;
    this.root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (done.has(m) || !(m instanceof MeshStandardMaterial) || !names.has(m.name)) continue;
        done.add(m);
        m.customProgramCacheKey = () => 'nnp-wear';
        m.onBeforeCompile = (sh) => {
          sh.uniforms.uWear = k;
          sh.vertexShader = sh.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vWearP;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWearP = position;');
          sh.fragmentShader = sh.fragmentShader
            .replace('#include <common>', `#include <common>
              varying vec3 vWearP; uniform float uWear;
              float wHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
              float wNoise(vec3 x) {
                vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
                return mix(mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
                           mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
              }`)
            .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
              {
                float n = wNoise(vWearP * 0.85) * 0.65 + wNoise(vWearP * 3.1) * 0.35;
                float smudge = smoothstep(0.5, 0.82, n);
                float scratch = smoothstep(0.985, 1.0, abs(sin(dot(vWearP.xy, vec2(9.1, 4.3)) + n * 7.0)));
                float ride = smoothstep(1.2, 1.7, vWearP.z) * (1.0 - smoothstep(2.6, 3.0, vWearP.z));
                roughnessFactor = clamp(roughnessFactor + uWear * (0.22 * smudge + 0.18 * scratch - 0.45 * ride * roughnessFactor), 0.04, 1.0);
              }`)
            .replace('#include <color_fragment>', `#include <color_fragment>
              diffuseColor.rgb *= mix(1.0, mix(0.55, 1.0, smoothstep(0.0, 0.7, vWearP.z)), uWear);`);
        };
        m.needsUpdate = true;
      }
    });
  }

  /** The two flasher domes at the top corners: a chrome bezel and a tinted glass dome that strobes (fed by Pixi's
   *  flasher state through `update(..., fl)`). Positions come with the light state, so they are placed there. */
  private buildDomes(): void {
    const bezelGeo = new TorusGeometry(3.25, 0.42, 10, 40);
    const glassGeo = new SphereGeometry(3.0, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    glassGeo.rotateX(Math.PI / 2); // pole on +z
    const coreGeo = new SphereGeometry(1.1, 16, 8);
    const rays = rayTexture();
    const bezel = new MeshStandardMaterial({ color: 0xd8dfec, metalness: 1, roughness: 0.2 });
    for (let i = 0; i < 2; i++) {
      const root = new Group();
      const ring = new Mesh(bezelGeo, bezel);
      ring.position.z = 0.42;
      const glass = new MeshStandardMaterial({ color: 0x20242e, metalness: 0, roughness: 0.12, transparent: true, opacity: 0.9, emissive: 0xffffff, emissiveIntensity: 0 });
      const dome = new Mesh(glassGeo, glass);
      dome.scale.z = 0.85;
      dome.position.z = 0.3;
      const core = new MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, opacity: 0 });
      const bulb = new Mesh(coreGeo, core);
      bulb.position.z = 1.2;
      // light shaft: an additive ray sprite over the dome while it strobes (alpha left alone, like the other glows)
      const sm = new SpriteMaterial({ map: rays, color: 0xffffff, transparent: true, depthWrite: false, toneMapped: false });
      sm.blending = CustomBlending;
      sm.blendSrc = SrcAlphaFactor; sm.blendDst = OneFactor;
      sm.blendSrcAlpha = ZeroFactor; sm.blendDstAlpha = OneFactor;
      const shaft = new Sprite(sm);
      shaft.position.z = 5;
      shaft.visible = false;
      root.add(ring, dome, bulb, shaft);
      root.visible = false;
      this.root.add(root);
      this.domes.push({ root, glass, core, shaft });
    }
  }

  update(s: RenderSnapshot, pal: Palette, dt: number, fl?: Float64Array): void {
    if (!this.ready) return;
    this.t += dt;
    this.updateShotParts(s, dt);
    this.wearK.value = visualConfig.three.wear.amount;
    const t = this.t, c = this.c, f = s.feedback;
    const pulse = 0.5 + 0.5 * Math.sin(t * 7);

    // neon on the rail crowns (the Pixi tube's flicker, giDip and the morning dim)
    const neonK = (0.9 + 0.1 * Math.sin(t * 1.7)) * (1 - 0.5 * f.giDip) * (1 - 0.18 * s.sky.dawn) * visualConfig.three.neon;
    this.neonMat.color.setHex(hexOf(pal.primary)).multiplyScalar(neonK);

    s.slings.forEach((sl, i) => {
      const v = this.slings[i];
      if (!v) return;
      v.band.position.set(-sl.normal.x * sl.flash * 0.7, sl.normal.y * sl.flash * 0.7, 0);
      v.cap.emissive.setHex(hexOf(sl.color)).lerp(c.setHex(0xffffff), sl.flash * 0.5);
      v.cap.emissiveIntensity = 0.45 + 2.2 * sl.flash;
      v.edge.emissive.copy(v.cap.emissive);
      v.edge.emissiveIntensity = 0.6 + 2.6 * sl.flash;
    });

    for (let i = 0; i < MAX_BUMPERS; i++) {
      const v = this.bumpers[i], b = s.bumpers[i];
      v.root.visible = !!b;
      if (!b) continue;
      const k = b.r / BUMPER_R;
      v.root.position.set(b.x, -b.y, -0.3 * b.coil);
      v.root.scale.set(k, k, k);
      v.dome.emissive.setHex(hexOf(b.color)).lerp(c.setHex(0xffffff), Math.max(0, b.flash - 0.5));
      v.dome.emissiveIntensity = 0.42 + 1.8 * b.flash;
      v.led.emissive.setHex(hexOf(b.color)).lerp(c.setHex(0xffffff), b.flash * 0.7);
      v.led.emissiveIntensity = 1.4 + 2.5 * b.flash;
    }

    const core = s.targets.core;
    const stage = Math.max(0, Math.min(3, core.progress >= core.hitsPerLock ? 3 : core.progress));
    if (stage !== this.coreStage) {
      this.coreStage = stage;
      this.cores.forEach((o, i) => { o.visible = i === stage; });
    }
    const flicker = 0.75 + 0.25 * Math.sin(t * 23) * Math.sin(t * 7.3);
    for (const m of this.ember) m.emissiveIntensity = 2.2 * flicker + 2 * core.flash;
    for (const m of this.coreInside) m.emissiveIntensity = 1.6 * flicker * (0.8 + 0.2 * Math.sin(t * 6));
    const ledCol = hexOf(core.progress >= 2 ? '#ff3b5c' : core.progress >= 1 ? '#ffb000' : pal.accent);
    this.leds.forEach((m, i) => {
      const on = i < core.progress || Math.sin(t * 4 + i) > 0.6;
      m.color.setHex(ledCol).multiplyScalar(on ? 2 : 0.35);
    });
    let shotCol = pal.primary;
    if (f.shots.CORE !== 'none') for (const l of s.lamps) if (l.id === 'shot-CORE') { shotCol = l.color; break; }
    if (this.outline) {
      this.outline.color.setHex(hexOf(core.progress >= 2 ? '#ff3b5c' : shotCol));
      this.outline.opacity = Math.min(1, 0.3 + 0.7 * core.flash + (f.shots.CORE !== 'none' ? 0.35 * pulse : 0));
    }

    const lk = s.targets.lock;
    this.spin -= dt * (lk.holding ? 22 : lk.lit ? 6 : 1.2);
    if (this.turbine) this.turbine.rotation.z = this.spin;
    if (this.lockRing) {
      let col = pal.primary;
      if (lk.lit) col = pal.accent;
      else if (f.shots.RO !== 'none') for (const l of s.lamps) if (l.id === 'shot-RO') { col = l.color; break; }
      this.lockRing.color.setHex(hexOf(col)).multiplyScalar(1.5);
      this.lockRing.opacity = lk.lit || f.shots.RO !== 'none' ? 0.55 + 0.45 * pulse : 0.25;
    }

    const L = s.layout, pg = s.targets.plunger;
    if (this.plunger) this.plunger.position.set(L.plunger.x, -(L.plunger.restTop + pg.pull + L.plunger.halfH), 0.7);
    if (this.slot) {
      this.slot.emissive.setHex(hexOf(pal.secondary));
      this.slot.emissiveIntensity = 0.3 + 2.2 * pg.charge;
    }

    s.flippers.forEach((fp, i) => {
      const v = this.flippers[i];
      if (!v) return;
      v.root.position.set(fp.x, -fp.y, 0);
      v.root.rotation.z = -fp.angle;
      const col = fp.isPressed ? 0xffffff : hexOf(pal.primary);
      v.rubber.color.setHex(col);
      v.rubber.emissive.setHex(col);
      v.rubber.emissiveIntensity = fp.isPressed ? 0.9 : 0.45;
    });

    // flasher domes: [x, y, level, colour] per dome; a dark tinted glass that strobes white-hot at its core
    if (fl) this.domes.forEach((d, i) => {
      const k = i * 4, v = fl[k + 2];
      d.root.visible = true;
      d.root.position.set(fl[k], -fl[k + 1], 0);
      d.glass.color.setHex(fl[k + 3]).multiplyScalar(0.22);
      d.glass.emissive.setHex(fl[k + 3]);
      d.glass.emissiveIntensity = 0.15 + 2.4 * v;
      d.core.color.setHex(fl[k + 3]).lerp(c.setHex(0xffffff), v * 0.7).multiplyScalar(1 + 2 * v);
      d.core.opacity = Math.min(1, v * 1.4);
      const SH = visualConfig.three.shafts;
      d.shaft.visible = v > 0.02 && !s.door.active;
      if (d.shaft.visible) {
        const sz = SH.size * (0.45 + 0.55 * v);
        d.shaft.scale.set(sz, sz, 1);
        d.shaft.material.color.setHex(fl[k + 3]).lerp(c.setHex(0xffffff), 0.35).multiplyScalar(SH.gain * v);
        d.shaft.material.rotation = t * 0.15 + i * 1.7;
      }
    });

    // data packets along the wireform's centre wire
    const wf = this.wf;
    if (wf && this.packetMat) {
      this.packetT += dt * (0.16 + 0.03 * Math.min(8, f.combo)) * (f.overclock ? 1.8 : 1);
      this.packetMat.color.setHex(hexOf(pal.primary)).multiplyScalar(2.2);
      this.packetMat.opacity = 0.85 * (1 - 0.5 * f.giDip);
      for (let i = 0; i < PACKETS; i++) {
        const w = wf[i % wf.length], u = (this.packetT + Math.floor(i / wf.length) / 2 + i * 0.17) % 1;
        const q = w[Math.min(w.length - 1, Math.floor(u * w.length))];
        const m = this.packets[i];
        m.position.set(q.x, -q.y, q.z - 1.9);
        m.rotation.z = Math.atan2(q.nx, q.ny); // along the tangent: game (ny, -nx) -> plane (ny, nx)
        m.visible = !s.door.active;
      }
    }
  }

  dispose(): void {
    this.root.traverse((o) => {
      if (o instanceof Sprite) { o.material.map?.dispose(); o.material.dispose(); return; }
      if (!(o instanceof Mesh)) return;
      o.geometry.dispose();
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        const sm = m as MeshStandardMaterial;
        sm.map?.dispose();
        sm.emissiveMap?.dispose();
        m.dispose();
      }
    });
  }
}

/** A printed acrylic sling plastic over the sling triangle (inset 6 %, rounded corners), with three chrome screws.
 *  Plane frame (x, -y); `z` = its underside. Caps carry the print (ExtrudeGeometry gives them world-plane uvs). */
function slingPlastic(sl: TableStaticLayout['slings'][number], z: number): { mesh: Group; top: MeshStandardMaterial; edge: MeshStandardMaterial } {
  const P = sl.points.map((p) => ({ x: p.x, y: -p.y }));
  const cx = (P[0].x + P[1].x + P[2].x) / 3, cy = (P[0].y + P[1].y + P[2].y) / 3;
  const I = P.map((p) => ({ x: cx + (p.x - cx) * 0.94, y: cy + (p.y - cy) * 0.94 }));
  const shape = new Shape();
  const r = 0.9;
  for (let i = 0; i < 3; i++) {
    const p = I[i], a = I[(i + 2) % 3], b = I[(i + 1) % 3];
    const la = Math.hypot(a.x - p.x, a.y - p.y), lb = Math.hypot(b.x - p.x, b.y - p.y);
    const p0x = p.x + ((a.x - p.x) / la) * r, p0y = p.y + ((a.y - p.y) / la) * r;
    const p1x = p.x + ((b.x - p.x) / lb) * r, p1y = p.y + ((b.y - p.y) / lb) * r;
    if (i === 0) shape.moveTo(p0x, p0y); else shape.lineTo(p0x, p0y);
    shape.quadraticCurveTo(p.x, p.y, p1x, p1y);
  }
  shape.closePath();
  const geo = new ExtrudeGeometry(shape, { depth: 0.26, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 2, curveSegments: 6 });
  geo.translate(0, 0, z);
  const xs = I.map((p) => p.x), ys = I.map((p) => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const print = slingPrint([sl.face[0].x, -sl.face[0].y, sl.face[1].x, -sl.face[1].y], [minX - 0.2, minY - 0.2, Math.max(...xs) - minX + 0.4, Math.max(...ys) - minY + 0.4]);
  const top = new MeshStandardMaterial({ name: 'SlingPlastic', map: print.map, emissiveMap: print.glow, emissive: 0xffffff, roughness: 0.16, metalness: 0 });
  const edge = new MeshStandardMaterial({ name: 'SlingEdge', color: 0x0c0d12, emissive: 0xffffff, roughness: 0.2, metalness: 0 });
  const g = new Group();
  g.add(new Mesh(geo, [top, edge]));
  const screw = new SphereGeometry(0.42, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  screw.rotateX(Math.PI / 2);
  const steel = new MeshStandardMaterial({ color: 0xd6dce8, metalness: 1, roughness: 0.22 });
  for (const p of I) {
    const m = new Mesh(screw, steel);
    m.position.set(cx + (p.x - cx) * 0.72, cy + (p.y - cy) * 0.72, z + 0.32);
    m.scale.z = 0.55;
    g.add(m);
  }
  return { mesh: g, top, edge };
}

/** Additive glow that leaves alpha alone: in the bloom target alpha is the parts' coverage (the composite over the
 *  flat table uses it), so a glow must add light without hiding the table under it. Opacity scales the colour. */
export function glowMaterial(): MeshBasicMaterial {
  const m = new MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, toneMapped: false });
  m.blending = CustomBlending;
  m.blendSrc = SrcAlphaFactor; m.blendDst = OneFactor;
  m.blendSrcAlpha = ZeroFactor; m.blendDstAlpha = OneFactor;
  return m;
}

/** A flat ribbon (width w, height z) along every wall polyline, mitred at the joints. */
function neonStrip(L: TableStaticLayout, w: number, z: number): BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  for (const line of L.walls) {
    const pts = line.filter((p, i) => i === 0 || Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y) > 1e-3);
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[i], d = pts[Math.min(pts.length - 1, i + 1)];
      // averaged segment direction (table y down -> plane y up)
      let tx = d.x - a.x, ty = -(d.y - a.y);
      const ln = Math.hypot(tx, ty) || 1;
      tx /= ln; ty /= ln;
      const nx = -ty * (w / 2), ny = tx * (w / 2);
      pos.push(b.x + nx, -b.y + ny, z, b.x - nx, -b.y - ny, z);
      if (i > 0) {
        const k = base + (i - 1) * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}
