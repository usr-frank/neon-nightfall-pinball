/**
 * The select screen's hero portrait, relit like a part on the table: one WebGL quad over the painted image. The
 * image's luminance is read as a height map (bright = nearer), its slope gives a normal per pixel, and that normal is
 * lit by a warm key light that swings in from the side on every pick, two neon rim lights in the character's colours
 * (left `--a`, right `--b`) and a small glint. The same height drives the parallax: `tilt` (from the phone's gravity
 * or the mouse, see select.ts) shifts nearer pixels further than far ones.
 *
 * Fallbacks: no WebGL, a lost context or an image that has not decoded = the plain <img> stays (the canvas is hidden).
 * The caller drives `frame()` (<= 30 fps, only while the select is visible); under reduced motion it renders once.
 */

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() { vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5); gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec4 uCover;   // uv scale (xy) + offset (zw): object-fit cover, top aligned, a little overscan
uniform vec2 uTexel;
uniform vec2 uTilt;    // -1..1 parallax
uniform vec3 uKey;     // key light direction (toward the light)
uniform float uKeyI;
uniform vec3 uRimA;
uniform vec3 uRimB;
uniform float uTime;
float lum(vec2 uv) { return dot(texture2D(uTex, uv).rgb, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 uv = vUv * uCover.xy + uCover.zw;
  float h0 = lum(uv);
  uv += uTilt * (h0 - 0.35) * vec2(0.014, 0.01); // nearer (brighter) pixels move further
  vec4 c = texture2D(uTex, uv);
  vec2 e = uTexel * 2.0;
  float dx = lum(uv + vec2(e.x, 0.0)) - lum(uv - vec2(e.x, 0.0));
  float dy = lum(uv + vec2(0.0, e.y)) - lum(uv - vec2(0.0, e.y));
  vec3 n = normalize(vec3(-dx * 3.0, dy * 3.0, 1.0));
  float ndl = max(dot(n, uKey), 0.0);
  vec3 base = c.rgb * c.a + vec3(0.02, 0.024, 0.047) * (1.0 - c.a);
  vec3 col = base * (0.72 + uKeyI * 0.55 * ndl) * vec3(1.04, 1.0, 0.95);
  // rim lights: surfaces turned toward the screen edges catch the neon, strongest near the matching side
  float edge = clamp(length(vec2(dx, dy)) * 6.0, 0.0, 1.0);
  float rimA = pow(max(-n.x, 0.0), 1.5) * (1.2 - vUv.x) * edge;
  float rimB = pow(max(n.x, 0.0), 1.5) * (0.2 + vUv.x) * edge;
  col += (uRimA * rimA + uRimB * rimB) * (0.25 + 0.75 * h0) * c.a * 0.9;
  // a glint where the key light reflects toward the viewer
  vec3 r = reflect(-uKey, n);
  col += pow(max(r.z, 0.0), 28.0) * uKeyI * 0.22 * h0 * c.a;
  // a faint scan sweep down the frame, like the tavern's neon flicker
  col *= 0.97 + 0.03 * sin(vUv.y * 420.0 + uTime * 3.0);
  gl_FragColor = vec4(col, 1.0);
}`;

const hexRgb = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0xffffff;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

export class PortraitLight {
  readonly canvas = document.createElement('canvas');
  private gl: WebGLRenderingContext | null = null;
  private tex: WebGLTexture | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private img: HTMLImageElement | null = null;
  private iw = 1;
  private ih = 1;
  private rimA: [number, number, number] = [0.1, 0.9, 1];
  private rimB: [number, number, number] = [0.4, 0.5, 1];
  /** 0 -> 1 after a pick: the key light swings in from the side. */
  private swing = 1;
  private t = 0;
  /** Parallax tilt, -1..1 (eased by the caller). */
  tiltX = 0;
  tiltY = 0;
  /** True while the canvas shows the portrait (else the <img> is the fallback). */
  ready = false;

  constructor() {
    this.canvas.className = 'lit';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lose(); });
    this.canvas.addEventListener('webglcontextrestored', () => { this.init(); if (this.img) this.setImage(this.img); });
    this.init();
  }

  private init(): void {
    try {
      const gl = this.canvas.getContext('webgl', { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: 'low-power' });
      if (!gl) return;
      const sh = (type: number, src: string): WebGLShader => {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
        return s;
      };
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      gl.useProgram(p);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(p, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      for (const k of ['uTex', 'uCover', 'uTexel', 'uTilt', 'uKey', 'uKeyI', 'uRimA', 'uRimB', 'uTime']) this.u[k] = gl.getUniformLocation(p, k);
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) {
        gl.texParameteri(gl.TEXTURE_2D, k, v);
      }
      gl.uniform1i(this.u.uTex, 0);
      this.gl = gl;

    } catch (err) {
      console.warn('portrait light off:', err);
      this.gl = null;
    }
  }

  private lose(): void {
    this.gl = null;
    this.ready = false;
    this.canvas.style.display = 'none';
  }

  /** Accent colours for the two rim lights. */
  setColors(a: string, b: string): void {
    this.rimA = hexRgb(a);
    this.rimB = hexRgb(b);
  }

  /** A new portrait (must have decoded). Returns whether the lit canvas took over. */
  setImage(img: HTMLImageElement | null, swing = true): boolean {
    this.img = img;
    const gl = this.gl;
    this.ready = false;
    if (!gl || !img || !img.naturalWidth) { this.canvas.style.display = 'none'; return false; }
    try {
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    } catch (err) {
      console.warn('portrait upload failed:', err);
      this.canvas.style.display = 'none';
      return false;
    }
    this.iw = img.naturalWidth;
    this.ih = img.naturalHeight;
    if (swing) this.swing = 0;
    this.ready = true;
    this.canvas.style.display = '';
    return true;
  }

  /** Render one frame. `dt` in seconds (0 = static). */
  frame(dt: number): void {
    const gl = this.gl;
    if (!gl || !this.ready) return;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(cw * dpr), h = Math.round(ch * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    this.t += dt;
    this.swing = dt > 0 ? Math.min(1, this.swing + dt / 0.7) : 1;
    // object-fit: cover, object-position 50% 0, 4 % overscan so the parallax never shows an edge
    const ca = cw / ch, ia = this.iw / this.ih, over = 0.96;
    let sx = over, sy = over;
    if (ia > ca) sx *= ca / ia; else sy *= ia / ca;
    gl.uniform4f(this.u.uCover, sx, sy, (1 - sx) / 2, (1 - over) * 0.25);
    gl.uniform2f(this.u.uTexel, 1 / this.iw, 1 / this.ih);
    gl.uniform2f(this.u.uTilt, this.tiltX, this.tiltY);
    // the key light swings from the far left edge to upper left front (eased), and breathes a little
    const e = 1 - Math.pow(1 - this.swing, 3);
    const lx = -1.6 + e * 1.05 + 0.08 * Math.sin(this.t * 0.7) + this.tiltX * 0.25;
    const ly = 0.2 + e * 0.35 - this.tiltY * 0.2;
    const lz = 0.25 + e * 0.75;
    const l = Math.hypot(lx, ly, lz);
    gl.uniform3f(this.u.uKey, lx / l, ly / l, lz / l);
    gl.uniform1f(this.u.uKeyI, 0.35 + 0.65 * e);
    gl.uniform3f(this.u.uRimA, ...this.rimA);
    gl.uniform3f(this.u.uRimB, ...this.rimB);
    gl.uniform1f(this.u.uTime, this.t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
