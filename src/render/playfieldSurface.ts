/**
 * Glossy obsidian playfield (PixiJS v8, WebGL): a world-space quad with a custom GLSL shader that lights the baked
 * playfield like a clear-coated dark metal surface.
 *
 *   colour = base x (1 - ambient occlusion)
 *          + broad metal sheen    (brushed-grain normals from a tiling height map, wide lobe)
 *          + sharp clear-coat spec (nearly flat normal, tight lobe: crisp reflections of every light)
 *          + soft environment band (the cabinet's backbox reflected in the coat, stronger toward the far end)
 *
 * Lights are fed every frame from the snapshot (balls, bumpers, flashers, slings, core). The viewer sits above
 * the drain end, so each reflection lands a little toward the player, like on a real lacquered table.
 * Visual only: the renderer still reads nothing but the RenderSnapshot.
 */
import { Geometry, GlProgram, Mesh, Shader, Texture, UniformGroup } from 'pixi.js';

export const MAX_LIGHTS = 16;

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
uniform sampler2D uBase;
uniform sampler2D uDetail;
uniform sampler2D uAo;
uniform sampler2D uWear;   // clear-coat wear: scratches + smudges (r), tiles every uWearScale
uniform vec2 uWearScale;
uniform vec3 uTint;        // per-zone tint of the base
uniform vec4 uLightPos[${MAX_LIGHTS}];   // x, y (world units), radius, intensity
uniform vec4 uLightCol[${MAX_LIGHTS}];   // r, g, b, height above the playfield (world units)
uniform float uCount;
uniform vec2 uSize;        // playfield size in world units
uniform vec2 uDetailScale; // detail tile repeats across the playfield
uniform vec4 uSurf;        // x: AO strength, y: sheen, z: coat, w: env
uniform vec4 uTrace;       // rgb: ambient trace colour, a: trace glow gain
uniform float uTime;
uniform vec4 uSun;         // morning light through the glass: rgb = colour x strength, w = dawn 0..1

void main() {
  vec3 base = texture(uBase, vUV).rgb;
  float ao = texture(uAo, vUV).a;
  vec2 p = vUV * uSize;

  // brushed-metal normal from the tiling height map (finite differences)
  vec2 duv = vUV * uDetailScale;
  float e = 1.0 / 256.0;
  vec4 tile = texture(uDetail, duv);
  float h0 = tile.r;
  float hx = texture(uDetail, duv + vec2(e, 0.0)).r;
  float hy = texture(uDetail, duv + vec2(0.0, e)).r;
  vec3 nMetal = normalize(vec3((h0 - hx) * 1.1, (h0 - hy) * 1.1, 1.0));
  vec3 nCoat = normalize(vec3(nMetal.xy * 0.12, 1.0));

  vec3 V = normalize(vec3(0.0, 0.62, 1.0)); // viewer above the drain end
  float wear = texture(uWear, vUV * uWearScale).r;
  vec3 col = base * uTint * (0.75 + 0.5 * tile.b) * (1.0 - ao * uSurf.x);
  vec3 sheen = vec3(0.0);
  vec3 near = vec3(0.0); // light falling close by: etched traces catch it and glow
  vec3 coat = vec3(0.0);

  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (float(i) >= uCount) break;
    vec4 lp = uLightPos[i];
    vec4 lc = uLightCol[i];
    vec3 d = vec3(lp.xy - p, lc.a);
    float dist2 = dot(d.xy, d.xy);
    float att = lp.w / (1.0 + dist2 / (lp.z * lp.z));
    if (att < 0.002) continue;
    vec3 L = normalize(d);
    vec3 H = normalize(L + V);
    float sMetal = pow(max(dot(nMetal, H), 0.0), 24.0);
    float sCoat = pow(max(dot(nCoat, H), 0.0), 420.0);
    sheen += lc.rgb * sMetal * att;
    near += lc.rgb * lp.w / (1.0 + dist2 / (lp.z * lp.z * 0.12));
    coat += lc.rgb * sCoat * att * 2.2;
  }

  // environment: the backbox / ceiling reflected in the coat (cool, brightest at the far end, faint streaks)
  float fres = pow(1.0 - clamp(dot(nCoat, V), 0.0, 1.0), 3.0);
  float band = smoothstep(0.55, 0.0, vUV.y) * (0.55 + 0.45 * smoothstep(0.2, 0.8, abs(sin((vUV.x + nMetal.x * 0.05) * 3.14159))));
  vec3 env = mix(vec3(0.55, 0.62, 0.78), vec3(0.95, 0.8, 0.62), uSun.w) * (0.35 * band + 0.6 * fres) * uSurf.w * (1.0 + 0.3 * uSun.w);

  // morning: low sun beyond the backglass (screen up = -y) through the arcade window: two slanted panes of light,
  // brightest at the far end, a glint in the brushed metal and a broad glare on the coat inside the panes
  if (uSun.w > 0.001) {
    float w = vUV.x * 1.2 + vUV.y * 0.5 + 0.08;
    float f = fract(w);
    float pane = smoothstep(0.0, 0.07, f - 0.1) * smoothstep(0.0, 0.07, 0.62 - f) * step(0.0, w) * step(w, 2.0);
    float far = smoothstep(1.05, 0.0, vUV.y);
    vec3 Ls = normalize(vec3(0.2, -0.62, 0.76));
    vec3 Hs = normalize(Ls + V);
    float open = 1.0 - ao * 0.85;
    col += uSun.rgb * (0.02 + 0.085 * far) * (0.35 + 0.65 * pane) * (0.6 + 0.4 * tile.b) * open;
    sheen += uSun.rgb * pow(max(dot(nMetal, Hs), 0.0), 24.0) * (0.04 + 0.16 * pane) * (0.4 + 0.6 * far);
    coat += uSun.rgb * pow(max(dot(nCoat, Hs), 0.0), 90.0) * 0.18 * pane * far;
  }

  vec3 lit = col + sheen * uSurf.y * (1.0 - ao * 0.6) + coat * uSurf.z * (1.0 - ao * 0.8) + env * (1.0 - ao);
  lit -= coat * uSurf.z * (1.0 - ao * 0.8) * wear * 0.55;   // smudged coat reflects less sharply
  lit += wear * near * 0.16 * (1.0 - ao);                    // scratches catch light passing close by
  lit += tile.g * (uTrace.rgb * 0.06 + near * uTrace.a) * (1.0 - ao);
  finalColor = vec4(lit, 1.0);
}
`;

export interface SurfaceTuning { ao: number; sheen: number; coat: number; env: number }

export class PlayfieldSurface {
  readonly mesh: Mesh<Geometry, Shader>;
  private pos = new Float32Array(MAX_LIGHTS * 4);
  private col = new Float32Array(MAX_LIGHTS * 4);
  private n = 0;
  private uniforms: UniformGroup;
  private shader: Shader;
  max = MAX_LIGHTS;

  constructor(base: Texture, detail: Texture, ao: Texture, w: number, h: number, tune: SurfaceTuning) {
    const geometry = new Geometry({
      attributes: {
        aPosition: [0, 0, w, 0, w, h, 0, h],
        aUV: [0, 0, 1, 0, 1, 1, 0, 1],
      },
      indexBuffer: [0, 1, 2, 0, 2, 3],
    });
    this.uniforms = new UniformGroup({
      uLightPos: { value: this.pos, type: 'vec4<f32>', size: MAX_LIGHTS },
      uLightCol: { value: this.col, type: 'vec4<f32>', size: MAX_LIGHTS },
      uCount: { value: 0, type: 'f32' },
      uSun: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSize: { value: new Float32Array([w, h]), type: 'vec2<f32>' },
      uDetailScale: { value: new Float32Array([w / 36, h / 36]), type: 'vec2<f32>' },
      uSurf: { value: new Float32Array([tune.ao, tune.sheen, tune.coat, tune.env]), type: 'vec4<f32>' },
      uTime: { value: 0, type: 'f32' },
      uTrace: { value: new Float32Array([0.1, 0.9, 1.0, 0.35]), type: 'vec4<f32>' },
      uWearScale: { value: new Float32Array([w / 45, h / 45]), type: 'vec2<f32>' },
      uTint: { value: new Float32Array([1, 1, 1]), type: 'vec3<f32>' },
    });
    this.shader = new Shader({
      glProgram: GlProgram.from({ vertex, fragment, name: 'nnp-playfield-surface' }),
      resources: { uBase: base.source, uDetail: detail.source, uAo: ao.source, uWear: Texture.EMPTY.source, surf: this.uniforms },
    });
    this.mesh = new Mesh({ geometry, shader: this.shader });
  }

  setBase(tex: Texture): void { this.shader.resources.uBase = tex.source; }

  /** Swap the occlusion map (alpha = occlusion over the whole table), e.g. for the Blender-baked one. */
  setAo(tex: Texture): void { this.shader.resources.uAo = tex.source; }

  /** Swap the surface tile (R height, G traces, B albedo); `tileUnits` = world units one tile repeat spans. */
  setDetail(tex: Texture, tileUnits: number, w: number, h: number): void {
    tex.source.addressMode = 'repeat';
    this.shader.resources.uDetail = tex.source;
    const u = this.uniforms.uniforms as Record<string, Float32Array>;
    u.uDetailScale[0] = w / tileUnits; u.uDetailScale[1] = h / tileUnits;
  }

  /** Clear-coat wear map (r: scratches + smudges), repeating every `tileUnits` world units. */
  setWear(tex: Texture): void {
    tex.source.addressMode = 'repeat';
    this.shader.resources.uWear = tex.source;
  }

  /** Multiply the base colour (per-zone tint), 0xrrggbb. */
  setTint(color: number): void {
    const t = (this.uniforms.uniforms as Record<string, Float32Array>).uTint;
    t[0] = ((color >> 16) & 255) / 255; t[1] = ((color >> 8) & 255) / 255; t[2] = (color & 255) / 255;
  }

  /** Ambient trace tint (0xrrggbb) and how strongly traces pick up nearby light. */
  setTrace(color: number, gain: number): void {
    const t = (this.uniforms.uniforms as Record<string, Float32Array>).uTrace;
    t[0] = ((color >> 16) & 255) / 255; t[1] = ((color >> 8) & 255) / 255; t[2] = (color & 255) / 255; t[3] = gain;
  }

  /** Morning light: colour 0xrrggbb, strength (0..), dawn 0..1 (0 = off). Written with the next commit(). */
  setSun(color: number, strength: number, dawn: number): void {
    const t = (this.uniforms.uniforms as Record<string, Float32Array>).uSun;
    t[0] = ((color >> 16) & 255) / 255 * strength; t[1] = ((color >> 8) & 255) / 255 * strength; t[2] = (color & 255) / 255 * strength;
    t[3] = dawn;
  }

  begin(): void { this.n = 0; }

  /** Add one light: world x/y, falloff radius (u), intensity, colour 0xrrggbb, height above the playfield (u). */
  add(x: number, y: number, radius: number, intensity: number, color: number, height: number): void {
    if (this.n >= this.max || intensity <= 0.002) return;
    const i = this.n++ * 4;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = radius; this.pos[i + 3] = intensity;
    this.col[i] = ((color >> 16) & 255) / 255; this.col[i + 1] = ((color >> 8) & 255) / 255; this.col[i + 2] = (color & 255) / 255;
    this.col[i + 3] = height;
  }

  commit(time: number): void {
    const u = this.uniforms.uniforms as Record<string, unknown>;
    u.uCount = this.n;
    u.uTime = time;
    this.uniforms.update();
  }

  destroy(): void { this.mesh.destroy({ children: true }); }
}
