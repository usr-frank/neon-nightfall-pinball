/**
 * Animated backglass (PixiJS v8, WebGL): the Blender-rendered scene behind the header (assets/blender/build_backglass.py,
 * `backglass` + `backglass-maps`, zone 0 = top half, zone 1 = bottom half) brought to life by one fragment shader:
 *
 *   windows / LEDs  each lit window (R) switches on and off on its own random phase (G < 0.9), flaring on big hits
 *   beacons         rooftop beacons blink (0.9 <= G < 0.97); the data core pulses (G >= 0.97)
 *   floor           brightness pulses run along the street / raised-floor grid toward the player (0.05 <= B <= 0.65)
 *   sky / air       two searchlights sweep behind the skyline (zone 0) / scanning lasers above the racks (B = 1)
 *
 * The score window and the DMD are smoked glass over it. Visual only; one quad, uniforms written once per frame.
 */
import { Geometry, GlProgram, Mesh, Shader, Texture, UniformGroup } from 'pixi.js';
import type { Daylight } from './daylight';

const vertex = /* glsl */ `
in vec2 aPosition;
out vec2 vUV;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aPosition;
}
`;

const fragment = /* glsl */ `
in vec2 vUV;
out vec4 finalColor;
uniform sampler2D uBase;
uniform sampler2D uMaps;
uniform vec4 uTime;   // time (s), zone row (0 / 1), hit flare 0..1, light-show pulse 0..1
uniform vec4 uRates;  // window cycle (1/s), floor pulse speed, beam sweep speed, overall gain
uniform vec4 uBeamA;  // origin u, v, colour r, g  (colour b in uBeamB.z)
uniform vec4 uBeamB;  // origin u, v, beam width, unused
uniform vec4 uCol1;   // beam / floor colour 1 (rgb), beam angle span
uniform vec4 uCol2;   // beam / floor colour 2 (rgb), beam brightness
uniform vec4 uSkyTop; // dawn sky overhead (rgb), dawn 0..1 (0 = the rendered night)
uniform vec4 uSkyHor; // dawn sky at the horizon (rgb), sun strength 0..1
uniform vec4 uSunCol; // sun colour (rgb), unused

float beam(vec2 uv, vec2 o, float ang, float width) {
  vec2 p = (uv - o) * vec2(3.333, 1.0);           // header aspect 90 : 27
  vec2 d = vec2(sin(ang), -cos(ang));             // pointing up the screen, tilted by ang
  float along = dot(p, d);
  float perp = abs(p.x * d.y - p.y * d.x);
  float w = width * (0.15 + along);
  return exp(-perp * perp / (w * w)) * smoothstep(0.0, 0.06, along) * max(0.0, 1.0 - along * 0.55);
}

void main() {
  vec2 uv = vUV;
  vec2 st = vec2(uv.x, uTime.y * 0.5 + uv.y * 0.5);
  vec3 base = texture(uBase, st).rgb;
  vec3 m = texture(uMaps, st).rgb;
  float t = uTime.x;
  vec3 col = base;
  float dawn = uSkyTop.w, sunI = uSkyHor.w;
  // the sun climbs from behind the skyline (header aspect 90 : 27)
  // (the score window / DMD cover most of the sky: by morning the disc clears them at the top of the glass)
  vec2 sp = (uv - vec2(0.62, 1.0 - 0.93 * dawn)) * vec2(3.333, 1.0);
  float sd = length(sp);

  // blinkable lights
  if (m.r > 0.02) {
    float g = m.g, on;
    if (g < 0.9) {
      float cyc = fract(g * 17.3 + t * uRates.x * (0.35 + g));
      on = smoothstep(0.0, 0.03, cyc) * (1.0 - smoothstep(0.78, 0.81, cyc)); // lit ~78% of the time
      on *= 0.9 + 0.1 * sin(t * 31.0 + g * 120.0);                           // faint mains flicker
      on *= step(dawn * 0.92, fract(g * 13.7 + 0.31));                       // morning: the city switches off
    } else if (g < 0.97) {
      on = step(0.55, fract(t * 0.9 + g * 7.0));
    } else {
      on = 0.55 + 0.45 * sin(t * 2.4);
    }
    float gain = mix(-0.72, 0.35 + 1.4 * uTime.z, on);
    col *= 1.0 + m.r * gain;
  }

  // floor pulses (B = 0.05 far .. 0.65 near)
  if (m.b > 0.03 && m.b < 0.7) {
    float d = (m.b - 0.05) / 0.6;
    float band = smoothstep(0.86, 1.0, fract(d * 2.5 - t * uRates.y));
    float lum = dot(base, vec3(0.3, 0.59, 0.11));
    col += mix(uCol1.rgb, uCol2.rgb, d) * band * (0.08 + lum * 1.6) * (1.0 + uTime.w) * (1.0 - 0.6 * dawn);
    col += uSkyHor.rgb * (0.05 + 0.3 * d) * dawn;                             // the wet street mirrors the sky
  }
  // buildings take on the daylight: darker neon-lit faces, the horizon colour as ambient, a warm sunward edge
  if (m.b < 0.03) {
    float lum = dot(col, vec3(0.3, 0.59, 0.11));
    col = mix(col, col * 0.6 + uSkyHor.rgb * (0.12 + 0.25 * lum) + uSunCol.rgb * exp(-sd * 3.0) * 0.12 * sunI, dawn);
  }

  // sky / air: two sweeping beams
  if (m.b > 0.9) {
    // dawn sky replaces the rendered night sky, with the sun disc + its glow (buildings occlude it: sky pixels only)
    vec3 sky = mix(uSkyTop.rgb, uSkyHor.rgb, smoothstep(0.0, 0.62, uv.y));
    sky += uSunCol.rgb * (smoothstep(0.075, 0.062, sd) * 2.4 + exp(-sd * sd * 6.0) * 0.8 + exp(-sd * 2.2) * 0.3) * sunI;
    col = mix(col, sky, smoothstep(0.0, 0.5, dawn));
    float s = t * uRates.z;
    float a1 = sin(s) * uCol1.a, a2 = sin(s * 0.83 + 2.1) * uCol1.a;
    float k = uCol2.a * (1.0 + 1.5 * uTime.w + uTime.z) * (1.0 - smoothstep(0.35, 0.8, dawn)); // searchlights off by day
    col += vec3(uBeamA.zw, uBeamB.z) * beam(uv, uBeamA.xy, a1, uBeamB.w) * k;
    col += uCol2.rgb * beam(uv, uBeamB.xy, a2, uBeamB.w) * k;
  }

  // a slow scan band down the glass
  float scan = smoothstep(0.0, 0.04, 0.04 - abs(fract(t * 0.12) * 1.3 - 0.15 - uv.y));
  col += vec3(0.6, 0.8, 1.0) * scan * 0.05;
  finalColor = vec4(col * uRates.w, 1.0);
}
`;

/** Per-zone look: beam origins (uv), colours, rates. */
export interface BackglassZone {
  beamA: [number, number]; beamB: [number, number]; colA: number; colB: number; floor: [number, number];
  span: number; width: number; beams: number; windowRate: number; floorSpeed: number; sweep: number;
}

export const BACKGLASS_ZONES: BackglassZone[] = [
  // zone 0: searchlights from behind the skyline, the cyan / magenta street grid
  { beamA: [0.22, 0.45], beamB: [0.8, 0.5], colA: 0x8fe8ff, colB: 0xff6ad8, floor: [0x35f0ff, 0xff3bd0], span: 0.5, width: 0.08, beams: 0.45,
    windowRate: 0.14, floorSpeed: 0.55, sweep: 0.45 },
  // zone 1: scanning lasers out of the core end of the corridor, acid / amber floor pulses
  { beamA: [0.47, 0.58], beamB: [0.53, 0.58], colA: 0x9dff5a, colB: 0xffc43a, floor: [0x9dff5a, 0xffc43a], span: 1.1, width: 0.025, beams: 0.35,
    windowRate: 0.4, floorSpeed: 0.8, sweep: 0.6 },
];

const rgb = (c: number, out: Float32Array, i: number): void => {
  out[i] = ((c >> 16) & 255) / 255; out[i + 1] = ((c >> 8) & 255) / 255; out[i + 2] = (c & 255) / 255;
};

export class Backglass {
  readonly mesh: Mesh<Geometry, Shader>;
  private u: UniformGroup;
  private U: Record<string, Float32Array>;
  private zone = -1;

  /** A quad covering (0, 0) .. (w, h) of its parent (the header, in world units). */
  constructor(base: Texture, maps: Texture, w: number, h: number) {
    for (const t of [base, maps]) { t.source.style.addressModeU = t.source.style.addressModeV = 'clamp-to-edge'; t.source.style.update(); }
    const geometry = new Geometry({ attributes: { aPosition: [0, 0, 1, 0, 1, 1, 0, 1] }, indexBuffer: [0, 1, 2, 0, 2, 3] });
    this.u = new UniformGroup({
      uTime: { value: new Float32Array(4), type: 'vec4<f32>' },
      uRates: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBeamA: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBeamB: { value: new Float32Array(4), type: 'vec4<f32>' },
      uCol1: { value: new Float32Array(4), type: 'vec4<f32>' },
      uCol2: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSkyTop: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSkyHor: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSunCol: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    this.U = this.u.uniforms as Record<string, Float32Array>;
    const shader = new Shader({
      glProgram: GlProgram.from({ vertex, fragment, name: 'nnp-backglass' }),
      resources: { uBase: base.source, uMaps: maps.source, bg: this.u },
    });
    this.mesh = new Mesh({ geometry, shader });
    this.mesh.scale.set(w, h);
  }

  /**
   * zone 0 / 1; `flare` 0..1 from big hits, `pulse` 0..1 from the light show, `gain` overall brightness, `day` the
   * night -> morning sky (zone 0 only: the mainframe corridor has no windows).
   */
  update(time: number, zone: number, flare: number, pulse: number, gain: number, day: Daylight | null = null): void {
    const z = zone === 1 ? 1 : 0, U = this.U;
    if (z !== this.zone) {
      this.zone = z;
      const Z = BACKGLASS_ZONES[z];
      U.uBeamA[0] = Z.beamA[0]; U.uBeamA[1] = Z.beamA[1];
      U.uBeamB[0] = Z.beamB[0]; U.uBeamB[1] = Z.beamB[1];
      const tmp = new Float32Array(3);
      rgb(Z.colA, tmp, 0); U.uBeamA[2] = tmp[0]; U.uBeamA[3] = tmp[1]; U.uBeamB[2] = tmp[2];
      U.uBeamB[3] = Z.width;
      rgb(Z.floor[0], U.uCol1, 0); U.uCol1[3] = Z.span;
      rgb(Z.colB, U.uCol2, 0); U.uCol2[3] = Z.beams;
      U.uRates[0] = Z.windowRate; U.uRates[1] = Z.floorSpeed; U.uRates[2] = Z.sweep;
    }
    U.uTime[0] = time % 3600; U.uTime[1] = z; U.uTime[2] = flare; U.uTime[3] = pulse;
    U.uRates[3] = gain;
    const d = z === 0 && day ? day : null;
    rgb(d ? d.top : 0, U.uSkyTop, 0); U.uSkyTop[3] = d ? d.dawn : 0;
    rgb(d ? d.hor : 0, U.uSkyHor, 0); U.uSkyHor[3] = d ? d.sunI : 0;
    rgb(d ? d.sun : 0, U.uSunCol, 0);
    this.u.update();
  }

  destroy(): void {
    this.mesh.destroy();
  }
}
