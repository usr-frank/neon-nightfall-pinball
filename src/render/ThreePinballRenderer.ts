/**
 * Three.js 3D renderer (default backend). It shares ONE WebGL2 context with a PixiPinballRenderer:
 *
 *   1. Pixi renders the flat table (playfield, inserts, lamps, glows, trails, particles, glass) into a texture and
 *      draws it as a PerspectiveMesh whose corners are the projection of the table rectangle by Three's camera, so
 *      the flat art lies exactly on the z = 0 plane Three sees (a plane under a perspective camera is a homography,
 *      which is what the PerspectiveMesh does).
 *   2. `between()`: Three draws the 3D parts on top (depth cleared, colour kept): the cabinet walls, the Blender
 *      hardware (TableParts3d: rails, posts, slings, bumpers, tower, scoop, flippers, plunger; Pixi hides its flat
 *      versions once the model is in) and the balls, lit by the game's live lights (bumpers, flasher domes, slings,
 *      core) and the key light, which casts real shadows onto a shadow-catcher playfield. With bloom on, the pass
 *      renders into an HDR target, gets an UnrealBloomPass and is composited over the table (premultiplied alpha).
 *   3. Pixi draws the flat backglass / hud / replay overlay over everything.
 *
 * Reads only the RenderSnapshot (plus Pixi's camera transform for shake / lock zoom / the door cut, and its
 * renderer-side light state: flasher strobes, white-hot flashes). The canvas box is the same as the other backends,
 * so Input's touch zones are unchanged.
 */
import {
  ACESFilmicToneMapping, AgXToneMapping, AmbientLight, NeutralToneMapping, type CanvasTexture, type ToneMapping, BackSide, BoxGeometry, Color, CustomBlending, DirectionalLight, NoBlending,
  EquirectangularReflectionMapping, Group, HalfFloatType, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OneFactor, OneMinusSrcAlphaFactor, Plane, SrcAlphaFactor, ZeroFactor, PCFShadowMap, PCFSoftShadowMap, PMREMGenerator, PerspectiveCamera, PlaneGeometry, PointLight, RectAreaLight,
  SRGBColorSpace, Scene, ShaderMaterial, ShadowMaterial, SphereGeometry, Texture, Vector2, Vector3, WebGLRenderTarget,
  WebGLRenderer, type Texture as ThreeTexture,
} from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { art, onArtLoad } from '../assets';
import { daylight, type Daylight } from './daylight';
import { PixiPinballRenderer } from './PixiPinballRenderer';
import { backPanelTexture, bladeTexture } from './print3d';
import { BLOOM_LAYER, TableParts3d } from './tableParts3d';
import { WarpTunnel3d } from './warpTunnel3d';
import { visualConfig } from './visualConfig';
import type { PinballRenderer, RenderSnapshot } from './types';

const W = 90, H = 160, HEADER = 27, CANVAS_H = 187;
const MAX_BALLS = 6;
/** Point-light pool (fixed: a changing light count recompiles every material): 4 bumpers, 2 flashers, 2 slings, core. */
const L_BUMPER = 0, L_FLASH = 4, L_SLING = 6, L_CORE = 8, N_LIGHTS = 9;

const hexOf = (c: string): number => parseInt(c.slice(1), 16);
/** lightmaps.webp: 5 tiles (3 lamps each in R, G, B; see build_lightmaps.py): channel of each lamp. */
const LM_TILES = 5, LM_TILE_W = 180, LM_Z0 = 0, LM_Z1 = 3, LM_SLING = 7, LM_FLASH = 9, LM_CORE = 11, LM_NEON = 12, LM_N = 15;
const TONE: Record<string, ToneMapping> = { neutral: NeutralToneMapping, agx: AgXToneMapping, aces: ACESFilmicToneMapping };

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
  private lights: PointLight[] = [];
  private key = new DirectionalLight(0xfff4e8, 1);
  private sun = new DirectionalLight(0xffffff, 0);
  private lightIn = { fl: new Float64Array(8), cap: [0, 0, 0, 0], sling: [0, 0] };
  private day: Daylight = { dawn: 0, top: 0, hor: 0, sun: 0, sunI: 0 };
  private tmp = new Color();
  private white = new Color(0xffffff);
  /** The two cabinet neon strips as area lights (in the scene root: never hidden, so the light count stays fixed). */
  private areas: RectAreaLight[] = [];
  /** The cabinet neon (strips + area lights) wears the player's colour in play (`s.face.color`), the stock cyan
   *  otherwise; eased so a game start fades it over. Linear colour, max component 1. */
  private cabNeon: MeshBasicMaterial | null = null;
  private cabCur = new Color(0.175, 0.8, 1);
  private cabTgt = new Color(0.175, 0.8, 1);
  private cabKey = '';
  /** The Net-Warp's 3D ring tunnel. */
  private tunnel = new WarpTunnel3d();
  /** Programs compiled ahead (once, in the menu after the parts load), so the first warp doesn't hitch. */
  private warmed = false;
  /** Auto exposure multiplier, eased. */
  private expo = 1;
  private env: ThreeTexture | null = null;
  private panorama = false;
  private envPending = false;
  // bloom: the 3D pass in an HDR target, UnrealBloomPass on it, composited over Pixi's table
  private rt: WebGLRenderTarget | null = null;
  /** The bloom source: only BLOOM_LAYER (glowing meshes), half resolution, unlit (lights stay on layer 0). */
  private rtGlow: WebGLRenderTarget | null = null;
  private bloom: UnrealBloomPass | null = null;
  private comp: FullScreenQuad | null = null;
  private xf = { s: 1, x: 0, y: 0 };
  private size = { w: 0, h: 0, res: 0 };
  private tilt = true;
  private fitKey = '';
  private snap: RenderSnapshot | null = null;
  private corners = [0, 0, 0, 0, 0, 0, 0, 0];
  private fitM = new Matrix4();
  private v = new Vector3();
  private destroyed = false;
  private dt = 0;
  private time = 0;
  /** Attract-mode camera sway: eased 0..1 (menu / game over, not in a replay, not under prefers-reduced-motion). */
  private swayK = 0;
  private yaw = 0;
  private pitch = 0;
  private reducedMotion = false;
  /** Replay camera: eased 0..1, zoom and the eased focus (table units, game frame). */
  private cineK = 0;
  private zoom = 1;
  private focus = { x: W / 2, y: H / 2 };
  private zM = new Matrix4();
  /** Governor `lite` (level >= 2) or lowPowerMode: no bloom, a 1024 shadow map with plain PCF. Applied on change. */
  private lite = false;
  private lowApplied = false;
  /** Printed cabinet art per zone (palette colours), swapped on a zone change. */
  private blades: CanvasTexture[] = [];
  private bladeMats: MeshStandardMaterial[] = [];
  private bladeZone = -1;
  /** Clear-coat reflection: the table group mirrored (scale z -1) rendered into reflRT, read back in screen space by
   *  a plane on the playfield. */
  private reflRT: WebGLRenderTarget | null = null;
  private reflPlane: Mesh<PlaneGeometry, ShaderMaterial> | null = null;
  private catcher: Mesh | null = null;
  /** Baked per-lamp light on the playfield (additive), fed with each lamp's live level x colour. */
  private baked: Mesh<PlaneGeometry, ShaderMaterial> | null = null;
  private bakedTex: Texture | null = null;
  private lmC: Vector3[] = Array.from({ length: LM_N }, () => new Vector3());
  private clipBelow = [new Plane(new Vector3(0, 0, -1), 0)];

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
    r.toneMapping = TONE[visualConfig.three.toneMap] ?? NeutralToneMapping;
    r.toneMappingExposure = visualConfig.three.exposure;
    r.shadowMap.enabled = visualConfig.three.shadows;
    r.shadowMap.type = PCFSoftShadowMap;
    this.reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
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
    // built inside draw3d (after resetState): an image-load callback runs between frames, when Three's GL state cache
    // is stale (Pixi has drawn since), and the PMREM upload then went to the wrong texture binding: black chrome
    this.envPending = !!art('ball-env');
    onArtLoad((n) => { if (n === 'ball-env') this.envPending = true; });

    // key light from up-left (the baked SHADOW offset), in table space so its shadows follow the shake / zoom
    const key = this.key;
    key.intensity = T.key;
    key.position.set(45 - 0.55 * 60, -80 + 0.95 * 60, 90);
    key.target.position.set(45, -80, 0);
    key.castShadow = T.shadows;
    key.shadow.mapSize.set(T.shadowMap, T.shadowMap);
    const sc = key.shadow.camera;
    sc.left = -95; sc.right = 95; sc.top = 110; sc.bottom = -110; sc.near = 20; sc.far = 260;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.04;
    key.shadow.radius = 3;
    // the morning sun beyond the backglass (Pixi's part light at (52, -70)): warm, from the far end
    this.sun.position.set(52, 70, 70);
    this.sun.target.position.set(45, -80, 0);
    this.table.add(key, key.target, this.sun, this.sun.target);
    this.scene.add(new AmbientLight(0x8890b0, T.ambient));
    RectAreaLightUniformsLib.init();
    for (const side of [0, 1]) {
      const a = new RectAreaLight(0x3ad8ff, T.areaNeon, H, 0.35);
      a.position.set(side ? W - 0.1 : 0.1, -H / 2, 9 * 0.62);
      a.up.set(0, 0, 1);
      a.lookAt(side ? 0 : W, -H / 2, 9 * 0.62);
      this.areas.push(a);
      this.scene.add(a);
    }
    for (let i = 0; i < N_LIGHTS; i++) {
      const p = new PointLight(0xffffff, 0, i >= L_FLASH && i < L_SLING ? 110 : 34, 2);
      this.lights.push(p);
      this.table.add(p);
    }

    // shadow catcher: the playfield is Pixi's texture, so a transparent plane takes the parts' and balls' shadows
    const catcher = new Mesh(new PlaneGeometry(W + 8, H + 8), new ShadowMaterial({ opacity: T.shadowOpacity, depthWrite: false }));
    catcher.position.set(W / 2, -H / 2, 0.02);
    catcher.receiveShadow = true;
    this.table.add(catcher);
    this.catcher = catcher;

    // clear-coat reflection plane (see reflect()): additive, keeps the composite's alpha like the other glows
    const R = T.reflect;
    this.reflPlane = new Mesh(new PlaneGeometry(W, H), new ShaderMaterial({
      uniforms: { tRefl: { value: null }, uRes: { value: new Vector2(1, 1) }, uK: { value: R.strength }, uF: { value: R.fresnel }, uBlur: { value: R.blur } },
      vertexShader: `varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform sampler2D tRefl; uniform vec2 uRes; uniform float uK; uniform float uF; uniform float uBlur;
        varying vec3 vN; varying vec3 vV;
        void main() {
          vec2 uv = gl_FragCoord.xy / uRes;
          vec2 d = uBlur / uRes * 2.0;
          vec3 c = texture2D(tRefl, uv).rgb * 0.36
            + (texture2D(tRefl, uv + vec2(d.x, 0.0)).rgb + texture2D(tRefl, uv - vec2(d.x, 0.0)).rgb
             + texture2D(tRefl, uv + vec2(0.0, d.y)).rgb + texture2D(tRefl, uv - vec2(0.0, d.y)).rgb) * 0.16;
          float f = pow(1.0 - clamp(dot(vN, vV), 0.0, 1.0), 5.0);
          gl_FragColor = vec4(c * uK * (1.0 + uF * 20.0 * f), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    }));
    this.reflPlane.position.set(W / 2, -H / 2, 0.03);
    this.baked = new Mesh(new PlaneGeometry(W, H), new ShaderMaterial({
      uniforms: { tL: { value: null }, uC: { value: this.lmC }, uK: { value: 1.8 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D tL; uniform vec3 uC[${LM_N}]; uniform float uK; varying vec2 vUv;
        vec3 tap(float t) {
          float u = clamp(vUv.x, 0.5 / ${LM_TILE_W}.0, 1.0 - 0.5 / ${LM_TILE_W}.0);
          vec3 m = texture2D(tL, vec2((u + t) / ${LM_TILES}.0, vUv.y)).rgb;
          return pow(m * m, vec3(uK)); // stored as sqrt; uK > 1 pulls the pools in toward their lamp
        }
        void main() {
          vec3 c = vec3(0.0);
          for (int t = 0; t < ${LM_TILES}; t++) {
            vec3 m = tap(float(t));
            c += m.r * uC[t * 3] + m.g * uC[t * 3 + 1] + m.b * uC[t * 3 + 2];
          }
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    }));
    this.baked.position.set(W / 2, -H / 2, 0.025);
    this.baked.visible = false;
    this.table.add(this.baked);
    this.reflPlane.visible = false;
    this.table.add(this.reflPlane);

    // balls: chrome spheres reflecting the room
    const ballGeo = new SphereGeometry(1, 48, 32);
    const chrome = new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: T.ballRoughness });
    for (let i = 0; i < MAX_BALLS; i++) {
      const m = new Mesh(ballGeo, chrome);
      m.visible = false;
      m.castShadow = true;
      this.balls.push(m);
      this.table.add(m);
    }

    // the cabinet: lacquered side walls with printed art blades on their inner faces, a steel side rail on top, a neon
    // strip, and the back panel under the backglass (dark lacquer, speaker grilles). Low env gain: the arcade's softbox
    // turned the old metallic walls a flat grey; the table's own lights make these read.
    const C = T.cabinet;
    const wallMat = new MeshStandardMaterial({ color: 0x0b0c12, metalness: 0.1, roughness: 0.35, envMapIntensity: C.envGain });
    const lipMat = new MeshStandardMaterial({ color: 0x8a92a0, metalness: 1, roughness: 0.36, envMapIntensity: 0.45 });
    const neon = new MeshBasicMaterial({ color: new Color(0.35, 1.6, 2.0), toneMapped: false });
    this.cabNeon = neon;
    const box = (w: number, d: number, h: number, x: number, y: number, z: number, mat: MeshStandardMaterial | MeshBasicMaterial): Mesh => {
      const m = new Mesh(new BoxGeometry(w, d, h), mat);
      m.position.set(x, y, z);
      this.cabinet.add(m);
      return m;
    };
    const wallH = 9, wallT = 3;
    const zones = visualConfig.palette.zones;
    if (C.art) zones.forEach((z, i) => this.blades.push(bladeTexture(z.primary, z.secondary, 4211 + i * 97)));
    for (const side of [0, 1]) {
      const x = side ? W + wallT / 2 : -wallT / 2;
      box(wallT, H + 4, wallH, x, -H / 2, wallH / 2, wallMat).receiveShadow = true;  // the wall
      box(wallT + 0.5, H + 4, 0.7, x, -H / 2, wallH + 0.2, lipMat);                  // steel side rail on top
      box(0.25, H, 0.35, side ? W + 0.15 : -0.15, -H / 2, wallH * 0.62, neon).layers.enable(BLOOM_LAYER); // neon strip on the inner face
      if (C.art) {
        // the art blade on the inner face: local x along the table, local y up the wall, facing the playfield
        const g = new PlaneGeometry(H + 4, wallH - 0.4);
        g.rotateX(Math.PI / 2);
        g.rotateZ(side ? -Math.PI / 2 : Math.PI / 2);
        const mat = new MeshStandardMaterial({ map: this.blades[0], roughness: 0.38, metalness: 0.05, envMapIntensity: C.envGain });
        const m = new Mesh(g, mat);
        m.position.set(side ? W - 0.03 : 0.03, -H / 2, (wallH - 0.4) / 2);
        m.receiveShadow = true;
        this.bladeMats.push(mat);
        this.cabinet.add(m);
      }
    }
    box(W + 2 * wallT, 3, 30, W / 2, 1.5, 15, wallMat);                           // back panel under the backglass
    if (C.art) {
      const g = new PlaneGeometry(W + 2 * wallT, 30);
      g.rotateX(Math.PI / 2);
      const m = new Mesh(g, new MeshStandardMaterial({ map: backPanelTexture(zones[0].primary), roughness: 0.4, metalness: 0.05, envMapIntensity: C.envGain }));
      m.position.set(W / 2, -0.03, 15);
      this.cabinet.add(m);
    }
    box(W + 2 * wallT, 0.4, 0.4, W / 2, -0.05, 0.6, neon).layers.enable(BLOOM_LAYER); // neon where it meets the playfield
    this.table.add(this.parts.root, this.tunnel.root);
    this.scene.add(this.cabinet, this.table);

  }

  /** The Blender panorama as the PMREM environment (see envPending). */
  private useBallEnv(): void {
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
    this.scene.environmentIntensity = visualConfig.three.env * 2; // stored as sRGB(linear / 2)
  }

  /** Bloom: HDR target (MSAA) -> UnrealBloomPass (its final additive blend keeps the target's alpha, so alpha stays
   *  the parts' coverage) -> composite over the framebuffer with premultiplied alpha, tone mapped + sRGB. Built on
   *  the first frame that wants it (it can be switched at runtime). */
  private ensureBloom(): void {
    if (this.rt) return;
    const T = visualConfig.three;
    this.rt = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.rtGlow = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    const b = new UnrealBloomPass(new Vector2(1, 1), T.bloom.strength, T.bloom.radius, T.bloom.threshold);
    // HDR hot spots (the key light's glint on chrome is ~100x white) would bloom across the whole table: clamp the
    // input, and ease in above the threshold over a wider band than the stock 0.01
    const hp = b.materialHighPassFilter;
    hp.fragmentShader = `uniform sampler2D tDiffuse; uniform float luminosityThreshold; uniform float smoothWidth; varying vec2 vUv;
      void main() {
        vec3 c = min(texture2D(tDiffuse, vUv).rgb, vec3(${T.bloom.clamp.toFixed(2)}));
        float a = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, dot(c, vec3(0.2126, 0.7152, 0.0722)));
        gl_FragColor = vec4(c * a, 1.0);
      }`;
    hp.needsUpdate = true;
    (b.highPassUniforms as Record<string, { value: number }>).smoothWidth.value = 0.3;
    b.blendMaterial.blending = NoBlending; // the glow target ends up holding only the bloom
    this.bloom = b;
    this.comp = new FullScreenQuad(new ShaderMaterial({
      uniforms: { tScene: { value: this.rt.texture }, tBloom: { value: this.rtGlow.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `uniform sampler2D tScene; uniform sampler2D tBloom; varying vec2 vUv;
        void main() {
          vec4 c = texture2D(tScene, vUv);
          gl_FragColor = vec4(max(c.rgb + texture2D(tBloom, vUv).rgb, 0.0), clamp(c.a, 0.0, 1.0));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthTest: false, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    }));
    this.size.w = 0; // size the new targets on this frame
  }

  /** Fit the camera: gentle tilt toward the player (or straight down), near edge = the canvas width at its bottom. */
  private fit(): void {
    const T = visualConfig.three, cam = this.camera;
    const tilt = this.tilt ? T.tiltDeg : 0;
    const yawD = Math.round(this.yaw * 100) / 100, pitchD = Math.round(this.pitch * 100) / 100;
    const zoomD = Math.round(this.zoom * 100) / 100, fxD = Math.round(this.focus.x * 2) / 2, fyD = Math.round(this.focus.y * 2) / 2;
    const key = `${tilt}:${T.fov}:${yawD}:${pitchD}:${zoomD}:${zoomD > 1 ? `${fxD}:${fyD}` : ''}`;
    if (key === this.fitKey) return;
    this.fitKey = key;
    const th = ((tilt + pitchD) * Math.PI) / 180, ph = (yawD * Math.PI) / 180;
    cam.fov = T.fov;
    cam.aspect = W / CANVAS_H;
    const D = (H * 0.5) / Math.tan((T.fov * Math.PI) / 360) * 1.1;
    // on a sphere round the table centre: tilt toward the drain, yaw sideways (attract sway)
    cam.position.set(W / 2 + D * Math.sin(th) * Math.sin(ph), -H / 2 - D * Math.sin(th) * Math.cos(ph), D * Math.cos(th));
    cam.up.set(0, 1, 0);
    cam.lookAt(W / 2, -H / 2, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    const ndc = (x: number, y: number): Vector3 => this.v.set(x, y, 0).project(cam);
    // (ndc() reuses one vector: read the numbers out at once)
    let p = ndc(W, -H);
    const xR = p.x, yR = p.y;
    p = ndc(0, -H);
    const wN = (xR - p.x) / 2, yN = Math.min(yR, p.y), xMid = (xR + p.x) / 2;
    const yF = Math.max(ndc(W, 0).y, ndc(0, 0).y);
    // isotropic NDC correction: near edge spans the canvas width at its bottom; if the far edge would then rise
    // under the backglass, scale down to fit vertically instead (with yaw the near edge is re-centred)
    const farMin = 1 - (2 * (HEADER + T.farGap)) / CANVAS_H;
    let a = 1 / wN;
    if (a * (yF - yN) > farMin + 1) a = (farMin + 1) / (yF - yN);
    const b = -1 - a * yN;
    // (a reused matrix: during the attract sway this runs every frame)
    cam.projectionMatrix.premultiply(this.fitM.set(a, 0, 0, -a * xMid, 0, a, 0, b, 0, 0, 1, 0, 0, 0, 0, 1));
    if (zoomD > 1.001) {
      // replay zoom about the lead ball, drawing it halfway toward the middle of the table area
      const f = ndc(fxD, -fyD);
      const px = f.x, py = f.y, k = (zoomD - 1) / Math.max(0.01, T.cine.zoom);
      const tx = px * (1 - 0.5 * k), ty = py + (-0.15 - py) * 0.5 * k;
      cam.projectionMatrix.premultiply(this.zM.set(zoomD, 0, 0, tx - zoomD * px, 0, zoomD, 0, ty - zoomD * py, 0, 0, 1, 0, 0, 0, 0, 1));
    }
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
    this.time += dt;
    // attract sway: only behind the menu / game-over dialogs, eased in and out so play never starts mid-swing
    const SW = visualConfig.three.sway;
    const want = (s.phase === 'menu' || s.phase === 'over') && !s.replay && this.tilt && !this.reducedMotion ? 1 : 0;
    // linear ramp over `ease` s, smoothstep-shaped: reaches exactly 0, so the static fit (cached by key) is back at once
    this.swayK = want ? Math.min(1, this.swayK + dt / SW.ease) : Math.max(0, this.swayK - dt / SW.ease);
    const k = this.swayK * this.swayK * (3 - 2 * this.swayK);
    this.yaw = SW.yaw * k * Math.sin(this.time * SW.rate);
    this.pitch = SW.pitch * k * Math.sin(this.time * SW.rate * 1.37 + 1.1);
    // replay camera: lower, slowly orbiting, pushed in on the lead ball
    const C = visualConfig.three.cine;
    const wantC = s.replay && this.tilt && !this.reducedMotion ? 1 : 0;
    this.cineK = wantC ? Math.min(1, this.cineK + dt / C.ease) : Math.max(0, this.cineK - dt / C.ease);
    const kc = this.cineK * this.cineK * (3 - 2 * this.cineK);
    if (kc > 0) {
      const b = s.balls[0];
      if (b) {
        const e = Math.min(1, dt * 2.5);
        this.focus.x += (b.x - this.focus.x) * e;
        this.focus.y += (b.y - this.focus.y) * e;
      }
      this.pitch += C.tilt * kc;
      this.yaw += C.yaw * kc * Math.sin(this.time * C.rate);
    }
    this.zoom = 1 + C.zoom * kc;
    // the menu shot: lower and pushed in on the bumpers; starting a game dollies back to the play view (the sway ease)
    if (k > 0 && kc === 0) {
      // game over: pulled back and lower, centred on the apron face the lamps just drained into
      const over = s.phase === 'over';
      this.pitch += SW.menuPitch * k * (over ? 0.6 : 1);
      this.zoom = 1 + (over ? -SW.overPull : SW.menuZoom) * k;
      this.focus.x = over ? SW.overFocus.x : SW.menuFocus.x;
      this.focus.y = over ? SW.overFocus.y : SW.menuFocus.y;
    }
    this.fit();
    if (!this.partsLoading && visualConfig.three.parts) {
      this.partsLoading = true;
      // until the model is in (or if it fails) Pixi keeps drawing its flat parts
      this.parts.load(s.layout, () => { if (!this.destroyed) this.pixi.setParts3d(true); });
    }
    this.pixi.setShadows3d(visualConfig.three.shadows && this.parts.ready);
    this.pixi.render(s, dt); // calls draw3d() between its table and hud passes
  }

  /** The game's live lights on the 3D parts and balls (the flat playfield keeps Pixi's own light pools). */
  /** Ease the cabinet neon toward the player's colour (the character select is opaque, so this is where the pick shows). */
  private cabinetColour(s: RenderSnapshot): void {
    const key = s.face?.color ?? '';
    if (key !== this.cabKey) {
      this.cabKey = key;
      if (key) {
        this.cabTgt.setStyle(key);
        const m = Math.max(this.cabTgt.r, this.cabTgt.g, this.cabTgt.b, 1e-3);
        this.cabTgt.multiplyScalar(1 / m);
      } else this.cabTgt.setRGB(0.175, 0.8, 1);
    }
    this.cabCur.lerp(this.cabTgt, 1 - Math.exp(-this.dt * 2.5));
    if (this.cabNeon) this.cabNeon.color.copy(this.cabCur).multiplyScalar(2);
  }

  private updateLights(s: RenderSnapshot): void {
    const T = visualConfig.three.lights, li = this.lightIn, Ls = this.lights, c = this.tmp;
    this.pixi.partLights(li);
    for (let i = 0; i < 4; i++) {
      const p = Ls[L_BUMPER + i], b = s.bumpers[i];
      if (!b) { p.intensity = 0; continue; }
      const hot = li.cap[i], lit = Math.max(b.flash, hot);
      p.position.set(b.x, -b.y, 4);
      p.color.setHex(hexOf(b.color)).lerp(c.setHex(0xffffff), hot * 0.6);
      p.intensity = T.bumper * (0.12 + lit);
    }
    for (let i = 0; i < 2; i++) {
      const p = Ls[L_FLASH + i], k = i * 4;
      p.position.set(li.fl[k], -li.fl[k + 1] - 6, 14);
      p.color.setHex(li.fl[k + 3]);
      p.intensity = T.flasher * li.fl[k + 2];
    }
    for (let i = 0; i < 2; i++) {
      const p = Ls[L_SLING + i], sl = s.slings[i];
      if (!sl) { p.intensity = 0; continue; }
      p.position.set((sl.face[0].x + sl.face[1].x) / 2 + sl.normal.x * 3, -(sl.face[0].y + sl.face[1].y) / 2 - sl.normal.y * 3, 4);
      p.color.setHex(hexOf(sl.color));
      p.intensity = T.sling * Math.max(sl.flash, li.sling[i]);
    }
    const core = s.targets.core, p = Ls[L_CORE];
    const breached = core.progress >= core.hitsPerLock;
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 23) * Math.sin(this.time * 7.3);
    p.position.set(core.x, -core.y + 2, 6);
    p.color.setHex(core.flash > 0.3 || !breached ? 0xffffff : 0xff5a2a);
    p.intensity = T.core * (core.flash + (breached ? 0.5 * flicker : 0));
    this.updateBaked(s);
    // morning: the key warms toward the sun, and the sun from beyond the backglass rises
    const d = daylight(s.sky.dawn, this.day);
    this.key.color.setHex(0xfff4e8).lerp(c.setHex(d.sun), d.sunI * 0.5);
    this.sun.color.setHex(d.sun);
    this.sun.intensity = visualConfig.three.sun * d.sunI;
  }

  /** The baked per-lamp light: each lamp's live level x colour (linear) into its channel; the same levels as the point
   *  lights. Built when lightmaps.webp decodes (a Texture object only: the upload happens inside draw3d). */
  private updateBaked(s: RenderSnapshot): void {
    const B = visualConfig.three.baked, m = this.baked;
    if (!m) return;
    if (!this.bakedTex && B.enabled) {
      const img = art('lightmaps');
      if (img) {
        const t = new Texture(img);
        t.needsUpdate = true; // data: no colour space, no mipmaps needed (soft light)
        t.generateMipmaps = false;
        this.bakedTex = t;
        m.material.uniforms.tL.value = t;
      }
    }
    const on = B.enabled && !!this.bakedTex && !s.door.active;
    m.visible = on;
    this.pixi.bakedPools = on ? B.pixiPools : 1;
    if (!on) return;
    const C = this.lmC, li = this.lightIn, c = this.tmp;
    m.material.uniforms.uK.value = B.falloff;
    for (const v of C) v.set(0, 0, 0);
    const put = (k: number, hex: number, gain: number): void => {
      if (gain <= 0) return;
      c.setHex(hex);
      C[k].set(c.r * gain, c.g * gain, c.b * gain);
    };
    const z0 = s.zone === 0 ? LM_Z0 : LM_Z1;
    for (let i = 0; i < s.bumpers.length && i < 4; i++) {
      const b = s.bumpers[i], hot = li.cap[i] ?? 0, lit = Math.max(b.flash, hot);
      c.setHex(hexOf(b.color)).lerp(this.white, hot * 0.6);
      const g = B.bumper * (0.12 + lit);
      C[z0 + i].set(c.r * g, c.g * g, c.b * g);
    }
    for (let i = 0; i < 2; i++) {
      const sl = s.slings[i];
      if (sl) put(LM_SLING + i, hexOf(sl.color), B.sling * Math.max(sl.flash, li.sling[i]));
      put(LM_FLASH + i, li.fl[i * 4 + 3], B.flasher * li.fl[i * 4 + 2]);
    }
    const core = s.targets.core, breached = core.progress >= core.hitsPerLock;
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 23) * Math.sin(this.time * 7.3);
    put(LM_CORE, core.flash > 0.3 || !breached ? 0xffffff : 0xff5a2a, B.core * (core.flash + (breached ? 0.5 * flicker : 0)));
    const pal = visualConfig.palette.zones[s.zone] ?? visualConfig.palette.zones[0];
    put(LM_NEON, hexOf(pal.primary), B.neon * (1 - 0.5 * s.feedback.giDip) * (1 - 0.18 * s.sky.dawn));
  }

  /** Three's pass: called by Pixi after the warped table, before the hud. */
  private draw3d(): void {
    const r = this.gl3, s = this.snap;
    if (!r || !s) return;
    const low = visualConfig.lowPowerMode || this.lite;
    const bloomOn = visualConfig.three.bloom.enabled && !low;
    if (bloomOn) this.ensureBloom();
    const v = this.pixi.viewSize;
    if (v.w !== this.size.w || v.h !== this.size.h || v.res !== this.size.res) {
      this.size.w = v.w; this.size.h = v.h; this.size.res = v.res;
      r.setPixelRatio(v.res);
      r.setSize(v.w, v.h, false);
      const pw = Math.round(v.w * v.res), ph = Math.round(v.h * v.res);
      this.rt?.setSize(pw, ph);
      this.rtGlow?.setSize(Math.max(1, pw >> 1), Math.max(1, ph >> 1));
      this.bloom?.setSize(Math.max(1, pw >> 1), Math.max(1, ph >> 1));
    }
    // the table follows Pixi's camera (world -> canvas units, then the header comes off: plane coords)
    this.pixi.worldXf(this.xf);
    const f = this.xf;
    this.table.scale.setScalar(f.s);
    this.table.position.set(f.x, -(f.y - HEADER), 0);
    const pal = visualConfig.palette.zones[s.zone] ?? visualConfig.palette.zones[0];
    if (s.zone !== this.bladeZone && this.blades.length) {
      this.bladeZone = s.zone;
      const t = this.blades[s.zone] ?? this.blades[0];
      for (const m of this.bladeMats) m.map = t;
    }
    const tm = TONE[visualConfig.three.toneMap] ?? NeutralToneMapping;
    if (r.toneMapping !== tm) r.toneMapping = tm; // (a program define: Three recompiles the materials once)
    // auto exposure: how full of light the table is right now (flasher strobes, flashing bumpers, the core, multiball)
    const AE = visualConfig.three.autoExposure, li = this.lightIn;
    let act = Math.max(li.fl[2], li.fl[6]) * 0.8 + s.targets.core.flash * 0.4;
    for (const b of s.bumpers) act += b.flash * 0.12;
    if (s.balls.length > 1) act += 0.15;
    const target = AE.enabled ? 1 - AE.depth * Math.min(1, act) : 1;
    const tau = target < this.expo ? AE.down : AE.up;
    this.expo += (target - this.expo) * Math.min(1, this.dt / Math.max(0.01, tau));
    r.toneMappingExposure = visualConfig.three.exposure * this.expo;
    this.cabinetColour(s);
    for (const a of this.areas) {
      a.intensity = low ? 0 : visualConfig.three.areaNeon * (1 - 0.5 * s.feedback.giDip);
      a.color.copy(this.cabCur);
    }
    this.updateLights(s);
    this.parts.update(s, pal, this.dt, this.lightIn.fl);
    this.tunnel.update(s, pal.primary, pal.secondary, this.dt, this.reducedMotion);
    if (!this.warmed && this.parts.ready && s.phase === 'menu') {
      // shader warm-up: compile what the menu doesn't draw yet (the warp tunnel) while nobody is playing
      this.warmed = true;
      const vis = this.tunnel.root.visible;
      this.tunnel.root.visible = true;
      r.compile(this.scene, this.camera);
      this.tunnel.root.visible = vis;
    }
    const warping = s.warp.active && !s.warp.swapped;
    for (let i = 0; i < MAX_BALLS; i++) {
      const m = this.balls[i], b = s.balls[i];
      if (!b) { m.visible = false; continue; }
      const k = warping ? Math.max(0, 1 - s.warp.progress * 2.2) : 1;
      m.visible = k > 0.02;
      m.scale.setScalar(b.radius * k);
      // a held ball sinks into the scoop's bore (the depth-only playfield has a hole there)
      const sink = b.held > 0 ? visualConfig.three.scoopSink * b.radius * Math.min(1, b.held / 0.3) ** 2 * (3 - 2 * Math.min(1, b.held / 0.3)) : 0;
      m.position.set(b.x, -b.y, b.radius * k - sink + b.z);
    }
    r.resetState();
    if (low !== this.lowApplied) this.applyLow(r, low); // after resetState: it frees the old shadow map's GL objects
    if (this.envPending) { this.envPending = false; this.useBallEnv(); r.resetState(); }
    this.reflect(r, low);
    if (this.rt && this.rtGlow && this.bloom && this.comp && bloomOn) {
      const B = visualConfig.three.bloom;
      this.bloom.strength = B.strength; this.bloom.radius = B.radius; this.bloom.threshold = B.threshold;
      const bf = this.bloom.compositeMaterial.uniforms.bloomFactors.value as number[];
      for (let i = 0; i < bf.length; i++) bf[i] = B.mips[i] ?? 0;
      r.setClearColor(0x000000, 0);
      r.setRenderTarget(this.rt);
      r.clear(true, true, true);
      r.render(this.scene, this.camera);
      // bloom source: only the glowing meshes (no shadow re-render; lights are on layer 0, so lit parts stay dark)
      const auto = r.shadowMap.autoUpdate;
      r.shadowMap.autoUpdate = false;
      this.camera.layers.set(BLOOM_LAYER);
      r.setRenderTarget(this.rtGlow);
      r.clear(true, true, true);
      r.render(this.scene, this.camera);
      this.camera.layers.set(0);
      r.shadowMap.autoUpdate = auto;
      this.bloom.render(r, this.rtGlow, this.rtGlow, this.dt, false); // writeBuffer is unused when not to screen
      r.setRenderTarget(null);
      this.comp.render(r);
    } else {
      r.clearDepth();
      r.render(this.scene, this.camera);
    }
  }

  /** Clear-coat reflection pass: the table group mirrored in its playfield plane (scale z -> -s: Three flips the
   *  winding for a negative determinant), clipped to what now lies below the plane (the bore, part undersides and
   *  anything under z = 0 would otherwise poke up), without the depth-only playfield, the shadow catcher and the
   *  cabinet, and without shadows (the shadow map is for the real pose). The plane then reads it in screen space. */
  private reflect(r: WebGLRenderer, low: boolean): void {
    const R = visualConfig.three.reflect, plane = this.reflPlane;
    if (!plane) return;
    const on = R.enabled && !low && this.parts.ready && !(this.snap?.door.active);
    plane.visible = on;
    if (!on) return;
    const pw = Math.max(1, Math.round(this.size.w * this.size.res * R.res)), ph = Math.max(1, Math.round(this.size.h * this.size.res * R.res));
    if (!this.reflRT) this.reflRT = new WebGLRenderTarget(pw, ph, { type: HalfFloatType });
    else if (this.reflRT.width !== pw || this.reflRT.height !== ph) this.reflRT.setSize(pw, ph);
    const u = plane.material.uniforms;
    u.tRefl.value = this.reflRT.texture;
    (u.uRes.value as Vector2).set(this.size.w * this.size.res, this.size.h * this.size.res);
    u.uK.value = R.strength; u.uF.value = R.fresnel; u.uBlur.value = R.blur;
    const t = this.table, s = t.scale.x;
    t.scale.z = -s;
    plane.visible = false;
    this.cabinet.visible = false;
    if (this.catcher) this.catcher.visible = false;
    if (this.parts.depthPlane) this.parts.depthPlane.visible = false;
    const shadows = r.shadowMap.enabled;
    r.shadowMap.enabled = false;
    r.clippingPlanes = this.clipBelow;
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.reflRT);
    r.clear(true, true, true);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    r.clippingPlanes = [];
    r.shadowMap.enabled = shadows;
    t.scale.z = s;
    plane.visible = true;
    this.cabinet.visible = true;
    if (this.catcher) this.catcher.visible = true;
    if (this.parts.depthPlane) this.parts.depthPlane.visible = true;
  }

  /** Low power: smaller shadow map, plain PCF (one program recompile when it flips), bloom skipped in draw3d. */
  private applyLow(r: WebGLRenderer, low: boolean): void {
    this.lowApplied = low;
    const T = visualConfig.three, size = low ? Math.min(1024, T.shadowMap) : T.shadowMap;
    r.shadowMap.type = low ? PCFShadowMap : PCFSoftShadowMap;
    this.key.shadow.radius = low ? 1 : 3;
    if (this.key.shadow.mapSize.x !== size) {
      this.key.shadow.mapSize.set(size, size);
      this.key.shadow.map?.dispose();
      this.key.shadow.map = null; // re-created at the new size on the next shadow pass
    }
  }

  resize(width: number, height: number): void {
    this.pixi.resize(width, height);
  }

  setQuality(scale: number, lite: boolean): void {
    this.lite = lite;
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
    this.tunnel.dispose();
    this.scene.traverse((o) => {
      if (o instanceof Mesh) { o.geometry.dispose(); (o.material as MeshStandardMaterial).map?.dispose(); (o.material as MeshStandardMaterial).dispose(); }
    });
    for (const t of this.blades) t.dispose();
    this.key.shadow.map?.dispose();
    this.rt?.dispose();
    this.rtGlow?.dispose();
    this.reflRT?.dispose();
    this.bakedTex?.dispose();
    this.bloom?.dispose();
    this.comp?.dispose();
    this.env?.dispose();
    this.gl3?.dispose();
    this.gl3 = null;
  }

  get debug(): unknown { return this.pixi.debug; }
}
