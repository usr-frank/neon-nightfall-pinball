/**
 * Big-hit colour grade (PixiJS v8 filter): for a moment after a jackpot, replay knock, skill shot, breach, lock, warp
 * or multiball start, the whole frame gets radial chromatic aberration (red pushed out, blue pulled in, stronger
 * toward the edges, like a cheap lens taking a punch), a saturation + exposure kick and a lift toward the event
 * colour. One pass, and only attached to the stage while it is visible (`amount` > 0), so it costs nothing in
 * normal play. Not a CRT effect: no scanlines, no curvature, no flicker.
 */
import { Filter, GlProgram, UniformGroup } from 'pixi.js';

const vertex = /* glsl */ `
in vec2 aPosition;
out vec2 vTextureCoord;
out vec2 vCtr;   // frame centre in texture coordinates
out vec2 vTexel; // one input pixel in texture coordinates
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
void main(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  gl_Position = vec4(position, 0.0, 1.0);
  vTextureCoord = aPosition * (uOutputFrame.zw * uInputSize.zw);
  vCtr = 0.5 * uOutputFrame.zw * uInputSize.zw;
  vTexel = uInputSize.zw;
}
`;

const fragment = /* glsl */ `
in vec2 vTextureCoord;
in vec2 vCtr;
in vec2 vTexel;
out vec4 finalColor;
uniform sampler2D uTexture;
// (the frame uniforms stay out of the fragment shader: their precision differs from the vertex stage on some GPUs,
// which fails the link and blanks the frame; the vertex stage hands them over as varyings instead)
uniform vec4 uGrade; // x: aberration (px at the frame edge), y: saturation boost, z: exposure boost, w: tint lift
uniform vec3 uTint;

void main(void) {
  vec2 d = (vTextureCoord - vCtr) / vCtr; // -1..1 across the frame
  vec2 off = d * dot(d, d) * 0.5 * uGrade.x * vTexel;
  vec4 g = texture(uTexture, vTextureCoord);
  vec4 r = texture(uTexture, vTextureCoord + off);
  vec4 b = texture(uTexture, vTextureCoord - off);
  vec3 col = vec3(r.r, g.g, b.b);
  float a = max(g.a, max(r.a, b.a));
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(l), col, 1.0 + uGrade.y);
  col *= 1.0 + uGrade.z;
  col += uTint * uGrade.w * (a - min(col, vec3(a))) * 0.6; // lift the shadows toward the event colour
  finalColor = vec4(clamp(col, 0.0, a), a);
}
`;

export class HitGrade extends Filter {
  private u: UniformGroup;

  constructor() {
    const u = new UniformGroup({
      uGrade: { value: new Float32Array(4), type: 'vec4<f32>' },
      uTint: { value: new Float32Array([1, 1, 1]), type: 'vec3<f32>' },
    });
    super({ glProgram: GlProgram.from({ vertex, fragment, name: 'nnp-hit-grade' }), resources: { gradeUniforms: u } });
    this.u = u;
  }

  /** k = 0..1 strength right now; peaks from visualConfig.pixi.hitGrade; tint 0xrrggbb. */
  set(k: number, aberrationPx: number, saturation: number, exposure: number, lift: number, tint: number): void {
    const g = (this.u.uniforms as Record<string, Float32Array>).uGrade;
    g[0] = aberrationPx * k; g[1] = saturation * k; g[2] = exposure * k; g[3] = lift * k;
    const t = (this.u.uniforms as Record<string, Float32Array>).uTint;
    t[0] = ((tint >> 16) & 255) / 255; t[1] = ((tint >> 8) & 255) / 255; t[2] = (tint & 255) / 255;
    this.u.update();
  }
}
