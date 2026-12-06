/**
 * Blender-rendered hero parts lit by the table's live lights (PixiJS v8, WebGL): the core tower (four damage
 * stages), the memory scoop, its turbine and the plunger tip, all cut from one atlas set (assets/blender/build_hero.py):
 *
 *   hero-color  the part as the cabinet's key light shows it (straight alpha; Pixi premultiplies on upload)
 *   hero-maps   R, G = surface normal x / y (x right, y up the table; 0.5 = flat), B = gloss
 *   hero-glow   white + alpha emissive masks; plain additive sprites in the emissive layer, tinted by the renderer
 *
 * Each part is a quad Mesh whose fragment shader adds, per live light (bumpers, flashers, slings, core, lock, plunger),
 * a diffuse term and a gloss-sharpened highlight from the normal map, so a bumper flash rakes across the tower's
 * bevels and rivets from the right side. Visual only; allocation-free per frame.
 */
import { Geometry, GlProgram, Mesh, Rectangle, Shader, Texture, UniformGroup } from 'pixi.js';

export const MAX_PART_LIGHTS = 12;

/** Atlas layout (must match build_hero.py): px rectangles, 24 px per world unit. */
export const HERO_ATLAS = {
  w: 960, h: 672, pxPerUnit: 24,
  core: [[0, 0], [336, 0], [0, 336], [336, 336]].map(([x, y]) => ({ x, y, w: 336, h: 336 })),
  scoop: { x: 672, y: 0, w: 288, h: 288 },
  turbine: { x: 672, y: 288, w: 192, h: 192 },
  plunger: { x: 672, y: 480, w: 240, h: 144 },
} as const;

export interface AtlasFrame { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/** Atlas size in px and its density (px per world unit). */
export interface AtlasMeta { readonly w: number; readonly h: number; readonly pxPerUnit: number }

const vertex = /* glsl */ `
in vec2 aPosition;
out vec2 vUV;
out vec2 vW;
out vec3 vRot; // cos, sin of the rotation, opacity (a uniform shared by both stages failed to link: precision mismatch)
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uFrame; // u0, v0, du, dv in the atlas
uniform vec4 uXf;    // world x, y, rotation (rad, clockwise on screen), opacity
uniform vec4 uSize;  // world w, h
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = uFrame.xy + (aPosition + 0.5) * uFrame.zw;
  vec2 l = aPosition * uSize.xy;
  float c = cos(uXf.z), s = sin(uXf.z);
  vW = uXf.xy + vec2(c * l.x - s * l.y, s * l.x + c * l.y);
  vRot = vec3(c, s, uXf.w);
}
`;

const fragment = /* glsl */ `
in vec2 vUV;
in vec2 vW;
in vec3 vRot;
out vec4 finalColor;
uniform sampler2D uColor;
uniform sampler2D uMaps;
uniform vec4 uLightPos[${MAX_PART_LIGHTS}]; // x, y (world), reach (world), intensity
uniform vec4 uLightCol[${MAX_PART_LIGHTS}]; // r, g, b, height above the part
uniform float uCount;
uniform vec4 uTune; // diffuse, specular, opacity scale, unused

void main() {
  vec4 base = texture(uColor, vUV); // premultiplied
  float a = base.a * vRot.z;
  if (a < 0.004) discard;
  vec3 m = texture(uMaps, vUV).rgb;
  vec2 n = m.xy * 2.0 - 1.0;
  // the part's screen rotation (clockwise, y down) is a counter-clockwise turn in this y-up frame
  float c = vRot.x, s = vRot.y;
  n = vec2(c * n.x + s * n.y, -s * n.x + c * n.y);
  vec3 N = normalize(vec3(n, sqrt(max(0.05, 1.0 - dot(n, n)))));
  vec3 V = normalize(vec3(0.0, -0.35, 1.0));
  vec3 alb = base.rgb / max(base.a, 0.001);
  float gloss = m.b;
  float pw = mix(3.0, 40.0, gloss * gloss);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < ${MAX_PART_LIGHTS}; i++) {
    if (float(i) >= uCount) break;
    vec4 lp = uLightPos[i];
    vec4 lc = uLightCol[i];
    vec3 d = vec3(lp.x - vW.x, vW.y - lp.y, lc.a);
    float dist = max(length(d), 0.5);
    vec3 L = d / dist;
    float att = lp.w / (1.0 + dist * dist / (lp.z * lp.z));
    float diff = max(dot(N, L) * 0.85 + 0.15, 0.0); // a little wrap: light spills over the top faces
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), pw) * (0.2 + 2.2 * gloss);
    acc += lc.rgb * att * (diff * uTune.x * (0.25 + alb) + spec * uTune.y);
  }
  finalColor = vec4((base.rgb + acc * base.a) * vRot.z, a);
}
`;

export interface PartLook { diffuse: number; specular: number }

export interface LitPart {
  readonly mesh: Mesh<Geometry, Shader>;
  /** Place the part (world centre, screen rotation) and pick its atlas frame. */
  set(x: number, y: number, rotation: number, alpha?: number): void;
  frame(f: AtlasFrame): void;
}

export class LitParts {
  private lights: UniformGroup;
  private pos = new Float32Array(MAX_PART_LIGHTS * 4);
  private col = new Float32Array(MAX_PART_LIGHTS * 4);
  private tune = new Float32Array([1, 1, 1, 0]);
  private n = 0;
  private geometry: Geometry;
  private program: GlProgram;
  private parts: Mesh<Geometry, Shader>[] = [];

  constructor(private color: Texture, private maps: Texture, look: PartLook, private atlas: AtlasMeta = HERO_ATLAS) {
    this.geometry = new Geometry({ attributes: { aPosition: [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5] }, indexBuffer: [0, 1, 2, 0, 2, 3] });
    this.lights = new UniformGroup({
      uLightPos: { value: this.pos, type: 'vec4<f32>', size: MAX_PART_LIGHTS },
      uLightCol: { value: this.col, type: 'vec4<f32>', size: MAX_PART_LIGHTS },
      uCount: { value: 0, type: 'f32' },
      uTune: { value: this.tune, type: 'vec4<f32>' },
    });
    this.program = GlProgram.from({ vertex, fragment, name: 'nnp-lit-part' });
    this.setLook(look);
  }

  /** A new part showing atlas frame `f` (its world size = frame px / pxPerUnit). */
  part(f: AtlasFrame): LitPart {
    const u = new UniformGroup({
      uFrame: { value: new Float32Array(4), type: 'vec4<f32>' },
      uXf: { value: new Float32Array([0, 0, 0, 1]), type: 'vec4<f32>' },
      uSize: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    const shader = new Shader({
      glProgram: this.program,
      resources: { uColor: this.color.source, uMaps: this.maps.source, part: u, lights: this.lights },
    });
    const mesh = new Mesh({ geometry: this.geometry, shader });
    this.parts.push(mesh);
    const U = u.uniforms as Record<string, Float32Array>;
    const frame = (fr: AtlasFrame): void => {
      const A = this.atlas;
      U.uFrame[0] = fr.x / A.w; U.uFrame[1] = fr.y / A.h; U.uFrame[2] = fr.w / A.w; U.uFrame[3] = fr.h / A.h;
      U.uSize[0] = fr.w / A.pxPerUnit; U.uSize[1] = fr.h / A.pxPerUnit;
      mesh.scale.set(U.uSize[0], U.uSize[1]);
      u.update();
    };
    frame(f);
    return {
      mesh,
      frame,
      set: (x, y, rotation, alpha = 1) => {
        mesh.position.set(x, y);
        mesh.rotation = rotation;
        const xf = U.uXf;
        if (xf[0] === x && xf[1] === y && xf[2] === rotation && xf[3] === alpha) return;
        xf[0] = x; xf[1] = y; xf[2] = rotation; xf[3] = alpha;
        u.update();
      },
    };
  }

  begin(): void { this.n = 0; }

  /** One live light: world x/y, reach (world units), intensity, colour 0xrrggbb, height above the parts. */
  add(x: number, y: number, reach: number, intensity: number, color: number, height: number): void {
    if (this.n >= MAX_PART_LIGHTS || intensity <= 0.01) return;
    const i = this.n++ * 4;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = reach; this.pos[i + 3] = intensity;
    this.col[i] = ((color >> 16) & 255) / 255; this.col[i + 1] = ((color >> 8) & 255) / 255; this.col[i + 2] = (color & 255) / 255;
    this.col[i + 3] = height;
  }

  commit(): void {
    (this.lights.uniforms as Record<string, unknown>).uCount = this.n;
    this.lights.update();
  }

  setLook(look: PartLook): void {
    this.tune[0] = look.diffuse; this.tune[1] = look.specular;
    this.lights.update();
  }

  destroy(): void {
    for (const m of this.parts) m.destroy();
    this.parts.length = 0;
    this.geometry.destroy();
  }
}

/** A sub-texture of an atlas (for the glow masks and the no-shader fallback sprites). */
export function atlasFrame(t: Texture, f: AtlasFrame, label: string): Texture {
  return new Texture({ source: t.source, frame: new Rectangle(f.x, f.y, f.w, f.h), label });
}
