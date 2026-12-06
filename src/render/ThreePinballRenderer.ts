/**
 * Three.js 3D renderer (default backend). It shares ONE WebGL2 context with a PixiPinballRenderer:
 *
 *   1. Pixi renders the flat table (playfield, inserts, lamps, glows, trails, particles, glass) into a texture and
 *      draws it as a PerspectiveMesh whose corners are the projection of the table rectangle by Three's camera, so
 *      the flat art lies exactly on the z = 0 plane Three sees (a plane under a perspective camera is a homography,
 *      which is what the PerspectiveMesh does).
 *   2. `between()`: Three draws the 3D parts on top (depth cleared, colour kept): the cabinet walls, the Blender
 *      hardware (TableParts3d: rails, posts, slings, bumpers, tower, scoop, flippers, plunger; Pixi hides its flat
 *      versions once the model is in) and the balls.
 *   3. Pixi draws the flat backglass / hud / replay overlay over everything.
 *
 * Reads only the RenderSnapshot (plus Pixi's camera transform for shake / lock zoom / the door cut). The canvas
 * box is the same as the other backends, so Input's touch zones are unchanged.
 */
import {
  ACESFilmicToneMapping, AmbientLight, BackSide, BoxGeometry, Color, DirectionalLight, EquirectangularReflectionMapping,
  Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PMREMGenerator, PerspectiveCamera, PlaneGeometry,
  SRGBColorSpace, Scene, SphereGeometry, Texture, Vector3, WebGLRenderer, type Texture as ThreeTexture,
} from 'three';
import { art, onArtLoad } from '../assets';
import { PixiPinballRenderer } from './PixiPinballRenderer';
import { TableParts3d } from './tableParts3d';
import { visualConfig } from './visualConfig';
import type { PinballRenderer, RenderSnapshot } from './types';

const W = 90, H = 160, HEADER = 27, CANVAS_H = 187;
const MAX_BALLS = 6;

export class ThreePinballRenderer implements PinballRenderer {
  private gl3: WebGLRenderer | null = null;
  readonly pixi: PixiPinballRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(32, W / CANVAS_H, 1, 2000);
  /** Table space (x right, -y down the table, z up), moved by Pixi's camera (shake, lock zoom, door cut). */
  private table = new Group();
  private cabinet = new Group();
  private balls: Mesh[] = [];
  /** The Blender hardware (rails, slings, bumpers, tower, scoop, flippers, plunger); loaded on the first frame. */
  private parts = new TableParts3d();
  private partsLoading = false;
  private env: ThreeTexture | null = null;
  private panorama = false;
  private xf = { s: 1, x: 0, y: 0 };
  private size = { w: 0, h: 0, res: 0 };
  private tilt = true;
  private fitKey = '';
  private snap: RenderSnapshot | null = null;
  private corners = [0, 0, 0, 0, 0, 0, 0, 0];
  private v = new Vector3();
  private destroyed = false;
  private dt = 0;

  constructor(private canvas: HTMLCanvasElement, surround: HTMLCanvasElement) {
    this.pixi = new PixiPinballRenderer(canvas, surround);
  }

  async init(): Promise<void> {
    const gl = this.canvas.getContext('webgl2', { antialias: true, stencil: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    const r = new WebGLRenderer({ canvas: this.canvas, context: gl, antialias: true, stencil: true });
    this.gl3 = r;
    r.autoClear = false;
    r.outputColorSpace = SRGBColorSpace;
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = visualConfig.three.exposure;
    await this.pixi.init({ context: gl, between: () => this.draw3d() });
    this.pixi.setView3d(true);
    this.buildScene(r);
  }

  private buildScene(r: WebGLRenderer): void {
    const T = visualConfig.three;
    // the room the chrome reflects: a dark arcade, an overhead softbox toward the player, the neon rails, the backbox
    const room = new Scene();
    room.add(new Mesh(new BoxGeometry(400, 400, 400), new MeshBasicMaterial({ color: 0x07080d, side: BackSide })));
    const panel = (w: number, h: number, rgb: [number, number, number], x: number, y: number, z: number): void => {
      const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(rgb[0], rgb[1], rgb[2]) }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      room.add(m);
    };
    panel(70, 34, [5, 5, 5.4], -30, -60, 70);          // key softbox (the SHADOW light), toward the player
    panel(16, 160, [2.4, 0.25, 2.0], -80, 0, 18);      // magenta rail neon, left
    panel(16, 160, [0.2, 2.2, 2.6], 80, 0, 18);        // cyan rail neon, right
    panel(80, 36, [1.6, 0.9, 1.4], 0, 110, 40);        // the lit backbox at the far end
    panel(400, 400, [0.03, 0.035, 0.05], 0, 0, -60);   // dark playfield below
    const pm = new PMREMGenerator(r);
    this.env = pm.fromScene(room, 0.02).texture;
    pm.dispose();
    room.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); (o.material as MeshBasicMaterial).dispose(); } });
    this.scene.environment = this.env;
    this.scene.environmentIntensity = T.env;
    // the Blender panorama of the cabinet seen from the ball (build_ball.py) replaces the stand-in room once decoded.
    // Its frame is x right, y up the table, z out of the playfield (u = 0.5 + atan2(x, y) / 2pi, v from the z pole);
    // Three's equirect has y as the pole and u from atan2(z, x): look up with d' = R d = (d.y, d.z, d.x). Three samples
    // with the TRANSPOSE of the Euler's matrix (WebGLMaterials), so the Euler is built from R^T.
    this.scene.environmentRotation.setFromRotationMatrix(new Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1));
    const useBallEnv = (): void => {
      const img = art('ball-env');
      if (!img || !this.gl3 || this.destroyed || this.panorama) return;
      const t = new Texture(img);
      t.mapping = EquirectangularReflectionMapping;
      t.colorSpace = SRGBColorSpace;
      t.needsUpdate = true;
      const g = new PMREMGenerator(this.gl3);
      const env = g.fromEquirectangular(t).texture;
      g.dispose();
      t.dispose();
      this.env?.dispose();
      this.env = env;
      this.panorama = true;
      this.scene.environment = env;
      this.scene.environmentIntensity = T.env * 2; // stored as sRGB(linear / 2)
    };
    useBallEnv();
    onArtLoad((n) => { if (n === 'ball-env') useBallEnv(); });

    const key = new DirectionalLight(0xfff4e8, T.key);
    key.position.set(45 - 0.55 * 60, -80 + 0.95 * 60, 90); // light from up-left, like the baked SHADOW offset
    key.target.position.set(45, -80, 0);
    this.scene.add(key, key.target, new AmbientLight(0x8890b0, T.ambient));

    // balls: chrome spheres reflecting the room
    const ballGeo = new SphereGeometry(1, 48, 32);
    const chrome = new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: T.ballRoughness });
    for (let i = 0; i < MAX_BALLS; i++) {
      const m = new Mesh(ballGeo, chrome);
      m.visible = false;
      this.balls.push(m);
      this.table.add(m);
    }

    // the cabinet: side walls with a chrome lip and a neon strip, the back panel rising at the far end
    const wallMat = new MeshStandardMaterial({ color: 0x14161f, metalness: 0.7, roughness: 0.45 });
    const lipMat = new MeshStandardMaterial({ color: 0xdfe6f2, metalness: 1, roughness: 0.18 });
    const neon = new MeshBasicMaterial({ color: new Color(0.35, 1.6, 2.0) });
    const box = (w: number, d: number, h: number, x: number, y: number, z: number, mat: MeshStandardMaterial | MeshBasicMaterial): void => {
      const m = new Mesh(new BoxGeometry(w, d, h), mat);
      m.position.set(x, y, z);
      this.cabinet.add(m);
    };
    const wallH = 9, wallT = 3;
    for (const side of [0, 1]) {
      const x = side ? W + wallT / 2 : -wallT / 2;
      box(wallT, H + 4, wallH, x, -H / 2, wallH / 2, wallMat);                   // the wall
      box(wallT + 0.5, H + 4, 0.7, x, -H / 2, wallH + 0.2, lipMat);               // chrome lip on top
      box(0.25, H, 0.35, side ? W + 0.15 : -0.15, -H / 2, wallH * 0.62, neon);   // neon strip on the inner face
    }
    box(W + 2 * wallT, 3, 30, W / 2, 1.5, 15, wallMat);                           // back panel under the backglass
    box(W + 2 * wallT, 0.4, 0.4, W / 2, -0.05, 0.6, neon);                        // neon where it meets the playfield
    this.table.add(this.parts.root);
    this.scene.add(this.cabinet, this.table);
  }

  /** Fit the camera: gentle tilt toward the player (or straight down), near edge = the canvas width at its bottom. */
  private fit(): void {
    const T = visualConfig.three, cam = this.camera;
    const tilt = this.tilt ? T.tiltDeg : 0;
    const key = `${tilt}:${T.fov}`;
    if (key === this.fitKey) return;
    this.fitKey = key;
    const th = (tilt * Math.PI) / 180;
    cam.fov = T.fov;
    cam.aspect = W / CANVAS_H;
    const D = (H * 0.5) / Math.tan((T.fov * Math.PI) / 360) * 1.1;
    cam.position.set(W / 2, -H / 2 - D * Math.sin(th), D * Math.cos(th));
    cam.up.set(0, 1, 0);
    cam.lookAt(W / 2, -H / 2, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    const ndc = (x: number, y: number): Vector3 => this.v.set(x, y, 0).project(cam);
    // (ndc() reuses one vector: read the numbers out at once)
    let p = ndc(W, -H);
    const xN = p.x, yN = p.y;
    p = ndc(W / 2, -H);
    const wN = xN - p.x;
    const yF = ndc(W, 0).y;
    // isotropic NDC correction: near edge spans the canvas width at its bottom; if the far edge would then rise
    // under the backglass, scale down to fit vertically instead
    const farMin = 1 - (2 * (HEADER + T.farGap)) / CANVAS_H;
    let a = 1 / wN;
    if (a * (yF - yN) > farMin + 1) a = (farMin + 1) / (yF - yN);
    const b = -1 - a * yN;
    const S = new Matrix4().set(a, 0, 0, 0, 0, a, 0, b, 0, 0, 1, 0, 0, 0, 0, 1);
    cam.projectionMatrix.premultiply(S);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    const c = this.corners;
    const put = (i: number, x: number, y: number): void => {
      const p = ndc(x, y);
      c[i] = ((p.x + 1) / 2) * W;
      c[i + 1] = ((1 - p.y) / 2) * CANVAS_H;
    };
    put(0, 0, 0); put(2, W, 0); put(4, W, -H); put(6, 0, -H);
    this.pixi.setCamera3d(c);
  }

  render(s: RenderSnapshot, dt: number): void {
    if (this.destroyed || !this.gl3) return;
    this.snap = s;
    this.dt = dt;
    this.fit();
    if (!this.partsLoading && visualConfig.three.parts) {
      this.partsLoading = true;
      // until the model is in (or if it fails) Pixi keeps drawing its flat parts
      this.parts.load(s.layout, () => { if (!this.destroyed) this.pixi.setParts3d(true); });
    }
    this.pixi.render(s, dt); // calls draw3d() between its table and hud passes
  }

  /** Three's pass: called by Pixi after the warped table, before the hud. */
  private draw3d(): void {
    const r = this.gl3, s = this.snap;
    if (!r || !s) return;
    const v = this.pixi.viewSize;
    if (v.w !== this.size.w || v.h !== this.size.h || v.res !== this.size.res) {
      this.size.w = v.w; this.size.h = v.h; this.size.res = v.res;
      r.setPixelRatio(v.res);
      r.setSize(v.w, v.h, false);
    }
    // the table follows Pixi's camera (world -> canvas units, then the header comes off: plane coords)
    this.pixi.worldXf(this.xf);
    const f = this.xf;
    this.table.scale.setScalar(f.s);
    this.table.position.set(f.x, -(f.y - HEADER), 0);
    const pal = visualConfig.palette.zones[s.zone] ?? visualConfig.palette.zones[0];
    this.parts.update(s, pal, this.dt);
    const warping = s.warp.active && !s.warp.swapped;
    for (let i = 0; i < MAX_BALLS; i++) {
      const m = this.balls[i], b = s.balls[i];
      if (!b) { m.visible = false; continue; }
      const k = warping ? Math.max(0, 1 - s.warp.progress * 2.2) : 1;
      m.visible = k > 0.02;
      m.scale.setScalar(b.radius * k);
      m.position.set(b.x, -b.y, b.radius * k);
    }
    r.resetState();
    r.clearDepth();
    r.render(this.scene, this.camera);
  }

  resize(width: number, height: number): void {
    this.pixi.resize(width, height);
  }

  setQuality(scale: number, lite: boolean): void {
    this.pixi.setQuality(scale, lite);
  }

  /** "3D view" setting: on = the tilted camera, off = straight down (still 3D parts and lighting). */
  setView3d(on: boolean): void {
    this.tilt = on;
    this.fitKey = '';
    if (this.gl3) this.fit();
  }

  /** Dev: table point (world units, z up) -> canvas CSS px, through Pixi's camera transform and Three's camera. */
  toScreen(x: number, y: number, z = 0): { x: number; y: number } {
    const f = this.xf;
    const p = this.v.set(x * f.s + f.x, -(y * f.s + f.y - HEADER), z * f.s).project(this.camera);
    return { x: ((p.x + 1) / 2) * this.size.w, y: ((1 - p.y) / 2) * this.size.h };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pixi.destroy();
    this.parts.dispose();
    this.scene.traverse((o) => {
      if (o instanceof Mesh) { o.geometry.dispose(); (o.material as MeshStandardMaterial).dispose(); }
    });
    this.env?.dispose();
    this.gl3?.dispose();
    this.gl3 = null;
  }

  get debug(): unknown { return this.pixi.debug; }
}
