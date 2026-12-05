/**
 * The playfield glass (PixiJS v8, WebGL): a table-space quad drawn additively over the playfield and balls.
 *
 *   dust + lint, swirl scratches, smudges (`glass-dust`, tiling): lit only by live lights under the glass, so they
 *       glitter around a flashing bumper or flasher and vanish over a dark table, like on a real cabinet.
 *   room reflection (`glass-room`, the arcade mirrored in the glass, rendered + blurred in Blender): very faint,
 *       with a little parallax against the table shake (the glass is a few cm above the playfield).
 *
 * The fragment writes (rgb, 0): with Pixi's premultiplied blending that adds light and never darkens anything.
 * Both maps come from assets/blender/build_glass.py. Visual only, no allocation per frame.
 */
import { Geometry, GlProgram, Mesh, Shader, Texture, UniformGroup } from 'pixi.js';

export const MAX_GLASS_LIGHTS = 14;

const vertex = /* glsl */ `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
}
`;

const fragment = /* glsl */ `
in vec2 vUV;
out vec4 finalColor;
uniform sampler2D uDust;
uniform sampler2D uRoom;
uniform vec2 uSize;        // table size (world units)
uniform vec2 uDustScale;   // dust tile repeats across the table
uniform vec2 uParallax;    // room reflection offset (uv), against the shake
uniform vec4 uGlass;       // x dust, y scratches, z smudges, w room reflection
uniform vec4 uLightPos[${MAX_GLASS_LIGHTS}]; // x, y (world), radius, intensity
uniform vec4 uLightCol[${MAX_GLASS_LIGHTS}]; // rgb, unused
uniform float uCount;

void main() {
  vec2 p = vUV * uSize;
  vec3 d = texture(uDust, vUV * uDustScale).rgb;
  vec3 wide = vec3(0.0), tight = vec3(0.0);
  for (int i = 0; i < ${MAX_GLASS_LIGHTS}; i++) {
    if (float(i) >= uCount) break;
    vec4 lp = uLightPos[i];
    vec2 dd = lp.xy - p;
    float q = dot(dd, dd) / (lp.z * lp.z);
    wide += uLightCol[i].rgb * lp.w / (1.0 + q);
    tight += uLightCol[i].rgb * lp.w / (1.0 + q * 6.0);
  }
  // dust scatters light: partly whitened, so specks read as glitter, not more of the lamp colour
  wide = mix(wide, vec3(dot(wide, vec3(0.3333))), 0.35);
  tight = mix(tight, vec3(dot(tight, vec3(0.3333))), 0.35);
  vec3 col = wide * (d.r * uGlass.x + d.b * uGlass.z) + tight * d.g * uGlass.y;
  col += texture(uRoom, clamp(vUV + uParallax, 0.0, 1.0)).rgb * uGlass.w;
  finalColor = vec4(col, 0.0);
}
`;

export interface GlassTuning { dust: number; scratches: number; smudges: number; room: number; dustTile: number }

export class GlassSurface {
  readonly mesh: Mesh<Geometry, Shader>;
  private pos = new Float32Array(MAX_GLASS_LIGHTS * 4);
  private col = new Float32Array(MAX_GLASS_LIGHTS * 4);
  private n = 0;
  private u: UniformGroup;

  constructor(dust: Texture, room: Texture, w: number, h: number, tune: GlassTuning) {
    dust.source.addressMode = 'repeat';
    const geometry = new Geometry({
      attributes: { aPosition: [0, 0, w, 0, w, h, 0, h], aUV: [0, 0, 1, 0, 1, 1, 0, 1] },
      indexBuffer: [0, 1, 2, 0, 2, 3],
    });
    this.u = new UniformGroup({
      uSize: { value: new Float32Array([w, h]), type: 'vec2<f32>' },
      uDustScale: { value: new Float32Array([w / tune.dustTile, h / tune.dustTile]), type: 'vec2<f32>' },
      uParallax: { value: new Float32Array(2), type: 'vec2<f32>' },
      uGlass: { value: new Float32Array([tune.dust, tune.scratches, tune.smudges, tune.room]), type: 'vec4<f32>' },
      uLightPos: { value: this.pos, type: 'vec4<f32>', size: MAX_GLASS_LIGHTS },
      uLightCol: { value: this.col, type: 'vec4<f32>', size: MAX_GLASS_LIGHTS },
      uCount: { value: 0, type: 'f32' },
    });
    const shader = new Shader({
      glProgram: GlProgram.from({ vertex, fragment, name: 'nnp-glass' }),
      resources: { uDust: dust.source, uRoom: room.source, glass: this.u },
    });
    this.mesh = new Mesh({ geometry, shader });
  }

  setTuning(tune: GlassTuning): void {
    const g = (this.u.uniforms as Record<string, Float32Array>).uGlass;
    g[0] = tune.dust; g[1] = tune.scratches; g[2] = tune.smudges; g[3] = tune.room;
  }

  begin(): void { this.n = 0; }

  /** One light under the glass: world x/y, falloff radius (u), intensity, colour 0xrrggbb. */
  add(x: number, y: number, radius: number, intensity: number, color: number): void {
    if (this.n >= MAX_GLASS_LIGHTS || intensity <= 0.01) return;
    const i = this.n++ * 4;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = radius; this.pos[i + 3] = intensity;
    this.col[i] = ((color >> 16) & 255) / 255; this.col[i + 1] = ((color >> 8) & 255) / 255; this.col[i + 2] = (color & 255) / 255;
  }

  /** `px`, `py`: room reflection offset in uv (the parallax against the shake). */
  commit(px: number, py: number): void {
    const u = this.u.uniforms as Record<string, unknown>;
    u.uCount = this.n;
    const par = u.uParallax as Float32Array;
    par[0] = px; par[1] = py;
    this.u.update();
  }

  destroy(): void { this.mesh.destroy(); }
}
