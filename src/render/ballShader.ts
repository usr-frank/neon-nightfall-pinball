/**
 * Rolling chrome ball (PixiJS v8, WebGL): one small quad Mesh per ball slot with a custom shader.
 *
 *   chrome  = the cabinet interior reflected along R (equirect `ball-env`, rendered from the ball's point of view in
 *             Blender, assets/blender/build_ball.py). Reflections belong to the room, so they never turn with the ball.
 *   glints  = every live light (flashers, bumpers, slings, core) reflected as a sized highlight, so a flashing bumper
 *             paints its colour on the side of the ball that faces it.
 *   wear    = smudges + fine scratches (equirect `ball-scuff`) painted on the ball itself: sampled through the ball's
 *             orientation, which rolls with the travelled distance (no slip), so the ball visibly turns.
 *
 * Frame for every direction here: x = screen right, y = up the table (screen up), z = out of the playfield.
 * Visual only. Allocation-free per frame: quaternions and uniform arrays are preallocated.
 */
import { Geometry, GlProgram, Mesh, Shader, Texture, UniformGroup } from 'pixi.js';

export const MAX_BALL_LIGHTS = 10;

const vertex = /* glsl */ `
in vec2 aPosition;
out vec2 vP;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vP = aPosition;
}
`;

const fragment = /* glsl */ `
in vec2 vP;
out vec4 finalColor;
uniform sampler2D uEnv;
uniform sampler2D uScuff;
uniform mat3 uRot;      // frame -> ball body
uniform vec4 uBall;     // x, y (world), radius (world), radius in device px (edge antialiasing)
uniform vec4 uLook;     // x: env gain, y: wear, z: glint gain, w: opacity
uniform vec4 uLightPos[${MAX_BALL_LIGHTS}]; // x, y (world), size (world), intensity
uniform vec4 uLightCol[${MAX_BALL_LIGHTS}]; // r, g, b, height above the playfield
uniform float uCount;

vec2 equi(vec3 d) {
  return vec2(0.5 + atan(d.x, d.y) * 0.15915494, 0.5 - asin(clamp(d.z, -1.0, 1.0)) * 0.31830989);
}

void main() {
  float r = length(vP);
  float edge = clamp((1.0 - r) * uBall.w + 0.5, 0.0, 1.0);
  if (edge <= 0.0) discard;
  vec2 q = vP / max(r, 1.0);
  vec3 N = vec3(q.x, -q.y, sqrt(max(0.0, 1.0 - dot(q, q))));
  vec3 V = normalize(vec3(0.0, -0.35, 1.0)); // the player leans over the drain end
  vec3 R = reflect(-V, N);

  vec3 env = texture(uEnv, equi(R)).rgb;
  env = pow(env, vec3(2.2)) * 2.0 * uLook.x; // stored as sRGB(linear / 2)
  vec3 wear = texture(uScuff, equi(uRot * N)).rgb;

  vec3 glint = vec3(0.0);
  for (int i = 0; i < ${MAX_BALL_LIGHTS}; i++) {
    if (float(i) >= uCount) break;
    vec4 lp = uLightPos[i];
    vec4 lc = uLightCol[i];
    vec3 d = vec3(lp.x - uBall.x, uBall.y - lp.y, lc.a - uBall.z);
    float dist = max(length(d), 0.5);
    vec3 L = d / dist;
    float c = dot(R, L);
    float ang = min(lp.z / dist, 1.2);              // the light's apparent radius (rad)
    float rim = 1.0 - ang * ang * 0.5 - 0.002;       // cos of that radius
    float body = smoothstep(rim - 0.015, rim + 0.01, c);
    float halo = pow(max(c, 0.0), 6.0) * 0.18;
    glint += lc.rgb * lp.w * (body + halo) / (1.0 + dist * dist / (lp.z * lp.z * 20.0));
  }

  vec3 col = env * (0.86 - wear.r * 0.28) + glint * uLook.z * (1.0 - wear.r * 0.35);
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col += vec3(0.85, 0.9, 1.0) * (wear.g * (0.05 + 0.55 * min(lum, 1.6)) + wear.b * 0.04 * lum) * uLook.y;
  col *= mix(1.0, 0.5, smoothstep(0.84, 1.0, r)); // dark limb: a crisp silhouette on any background
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  float a = edge * uLook.w;
  finalColor = vec4(col * a, a);
}
`;

export interface BallLook { env: number; wear: number; glint: number }

interface Slot {
  mesh: Mesh<Geometry, Shader>;
  u: UniformGroup;
  q: Float64Array; // orientation quaternion (w, x, y, z): body -> frame
  id: number;
  px: number;
  py: number;
}

export class BallShading {
  private slots: Slot[] = [];
  private lights: UniformGroup;
  private pos = new Float32Array(MAX_BALL_LIGHTS * 4);
  private col = new Float32Array(MAX_BALL_LIGHTS * 4);
  private n = 0;
  private geometry: Geometry;

  constructor(count: number, env: Texture, scuff: Texture, look: BallLook) {
    for (const t of [env, scuff]) {
      t.source.style.addressModeU = 'repeat';
      t.source.style.addressModeV = 'clamp-to-edge';
      t.source.style.update();
    }
    const e = 1.12; // quad half-size (ball radius = 1): room for the antialiased edge
    this.geometry = new Geometry({ attributes: { aPosition: [-e, -e, e, -e, e, e, -e, e] }, indexBuffer: [0, 1, 2, 0, 2, 3] });
    this.lights = new UniformGroup({
      uLightPos: { value: this.pos, type: 'vec4<f32>', size: MAX_BALL_LIGHTS },
      uLightCol: { value: this.col, type: 'vec4<f32>', size: MAX_BALL_LIGHTS },
      uCount: { value: 0, type: 'f32' },
    });
    const program = GlProgram.from({ vertex, fragment, name: 'nnp-chrome-ball' });
    for (let i = 0; i < count; i++) {
      // each ball starts at a different orientation so multiball wear never moves in lockstep
      const q = new Float64Array([1, 0, 0, 0]);
      rotate(q, 1, 0.37 * i + 0.2, 0.61 * i + 0.4, 0.5 + i * 1.3);
      const u = new UniformGroup({
        uRot: { value: new Float32Array(9), type: 'mat3x3<f32>' },
        uBall: { value: new Float32Array(4), type: 'vec4<f32>' },
        uLook: { value: new Float32Array([look.env, look.wear, look.glint, 1]), type: 'vec4<f32>' },
      });
      const shader = new Shader({ glProgram: program, resources: { uEnv: env.source, uScuff: scuff.source, ball: u, lights: this.lights } });
      const mesh = new Mesh({ geometry: this.geometry, shader });
      mesh.visible = false;
      this.slots.push({ mesh, u, q, id: -1, px: 0, py: 0 });
    }
  }

  mesh(i: number): Mesh<Geometry, Shader> { return this.slots[i].mesh; }

  begin(): void { this.n = 0; }

  /** One live light: world x/y, apparent size (world units), intensity, colour 0xrrggbb, height above the playfield. */
  add(x: number, y: number, size: number, intensity: number, color: number, height: number): void {
    if (this.n >= MAX_BALL_LIGHTS || intensity <= 0.01) return;
    const i = this.n++ * 4;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = size; this.pos[i + 3] = intensity;
    this.col[i] = ((color >> 16) & 255) / 255; this.col[i + 1] = ((color >> 8) & 255) / 255; this.col[i + 2] = (color & 255) / 255;
    this.col[i + 3] = height;
  }

  commit(): void {
    (this.lights.uniforms as Record<string, unknown>).uCount = this.n;
    this.lights.update();
  }

  /**
   * Place slot i on a ball and roll it by the distance it moved since the last frame (rolling without slip:
   * angle = distance / radius about the axis perpendicular to the travel). Jumps > 8 u (spawn, feed) don't roll.
   */
  update(i: number, id: number, x: number, y: number, radius: number, scale: number, pxPerUnit: number, alpha: number): void {
    const s = this.slots[i];
    s.mesh.visible = true;
    s.mesh.position.set(x, y);
    s.mesh.scale.set(radius * scale);
    if (s.id === id) {
      const dx = x - s.px, dy = y - s.py, d = Math.hypot(dx, dy);
      if (d > 1e-5 && d < 8) rotate(s.q, d / radius, dy / d, dx / d, 0); // axis = z x travel, travel = (dx, -dy, 0)
    }
    s.id = id; s.px = x; s.py = y;
    const u = s.u.uniforms as Record<string, Float32Array>;
    writeInverse(s.q, u.uRot);
    const b = u.uBall;
    b[0] = x; b[1] = y; b[2] = radius; b[3] = Math.max(1, radius * scale * pxPerUnit);
    u.uLook[3] = alpha;
    s.u.update();
  }

  hide(i: number): void { this.slots[i].mesh.visible = false; this.slots[i].id = -1; }

  setLook(look: BallLook): void {
    for (const s of this.slots) {
      const l = (s.u.uniforms as Record<string, Float32Array>).uLook;
      l[0] = look.env; l[1] = look.wear; l[2] = look.glint;
    }
  }

  destroy(): void {
    for (const s of this.slots) s.mesh.destroy();
    this.slots.length = 0;
    this.geometry.destroy();
  }
}

/** q = rotation(angle about the unit axis (ax, ay, az)) * q, renormalised. */
function rotate(q: Float64Array, angle: number, ax: number, ay: number, az: number): void {
  const l = Math.hypot(ax, ay, az) || 1;
  const h = angle * 0.5, sn = Math.sin(h) / l;
  const bw = Math.cos(h), bx = ax * sn, by = ay * sn, bz = az * sn;
  const w = q[0], x = q[1], y = q[2], z = q[3];
  q[0] = bw * w - bx * x - by * y - bz * z;
  q[1] = bw * x + bx * w + by * z - bz * y;
  q[2] = bw * y - bx * z + by * w + bz * x;
  q[3] = bw * z + bx * y - by * x + bz * w;
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  q[0] /= n; q[1] /= n; q[2] /= n; q[3] /= n;
}

/**
 * Write the frame -> body rotation (the inverse = transpose of q's matrix) as a column-major mat3: the columns of
 * the transpose are the rows of M, so the array is simply M in row-major order.
 */
function writeInverse(q: Float64Array, out: Float32Array): void {
  const w = q[0], x = q[1], y = q[2], z = q[3];
  out[0] = 1 - 2 * (y * y + z * z); out[1] = 2 * (x * y - w * z); out[2] = 2 * (x * z + w * y);
  out[3] = 2 * (x * y + w * z); out[4] = 1 - 2 * (x * x + z * z); out[5] = 2 * (y * z - w * x);
  out[6] = 2 * (x * z - w * y); out[7] = 2 * (y * z + w * x); out[8] = 1 - 2 * (x * x + y * y);
}
