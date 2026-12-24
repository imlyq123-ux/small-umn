import * as THREE from './vendor/three.module.js';

// What covers the ground, painted top-down from the street vectors into nested maps that follow the view.
//
// Each map holds four RGBA layers; streets.js blends real materials by them, so every edge, joint and
// line stays sharp underfoot without splitting the terrain mesh:
//   0  asphalt, concrete, brick, lowered by one kerb
//   1  steel, bare soil, sports turf, ballast
//   2  white paint, yellow paint, green paint, tactile plate
//   3  tar and oil, tyre polish, patch, joint
// Whatever is left over is lawn (or leaf litter, from the macro map).
//
// Painting talks to WebGL directly: one program for all brushes, all four layers in one pass, in tiles small enough to
// spread over frames. The maps wrap around, so a map that moves with the walker only paints the strips that are new.

export const LAYERS = 4;

const CELLS = 64, FINE = 16; // the noise repeats after CELLS units and holds FINE texels per unit
/** GLSL noise read from noiseTexture(): red three octaves, green one. Set gLod = noiseLod(metres per pixel) first; f is
 *  the factor p was scaled by. */
export const NOISE = `
uniform sampler2D uNoise;
float gLod = 0.0;
float noiseLod(float px) { return log2(max(px, 1e-5) * ${FINE}.0); }
float gNoise(vec2 p, float f) { return textureLod(uNoise, p / ${CELLS}.0, gLod + log2(f)).g; }
float gFbm(vec2 p, float f) { return textureLod(uNoise, p / ${CELLS}.0, gLod + log2(f)).r; }
// Integer hash: float ones round differently in neighbouring cells and leave hard edges in the noise.
float gHash(vec2 p) {
  ivec2 i = ivec2(floor(p * 64.0));
  uint n = uint(i.x) * 1597334677u ^ uint(i.y) * 3812015801u;
  n = (n ^ (n >> 15)) * 2654435769u;
  return float((n ^ (n >> 13)) >> 8) / 16777216.0;
}`;

export const noiseUniform = { value: null };
/** Tiling value noise, baked once: the shaders ask for some twenty octaves per pixel. */
export function bakeNoise() {
  const N = CELLS * FINE, sum = new Float32Array(N * N), out = new Uint8Array(N * N * 2);
  const hash = (i, j) => {
    let n = Math.imul(i * 64, 1597334677) ^ Math.imul(j * 64, -482951495); // 3812015801 as a signed integer
    n = Math.imul(n ^ (n >>> 15), -1640531527);
    return ((n ^ (n >>> 13)) >>> 8) / 16777216;
  };
  for (const [octave, share] of [[1, 0.5], [2, 0.3], [4, 0.2]]) {
    const L = CELLS * octave, step = FINE / octave, grid = new Float32Array(L * L), half = L / 2;
    for (let j = 0; j < L; j++) for (let i = 0; i < L; i++) grid[j * L + i] = hash(((i + half) % L) - half + (octave - 1) * 512, ((j + half) % L) - half);
    const ease = Float32Array.from({ length: step }, (_, k) => { const f = (k + 0.5) / step; return f * f * (3 - 2 * f); });
    for (let y = 0; y < N; y++) {
      const j = Math.floor(y / step), fy = ease[y % step], a = j * L, b = ((j + 1) % L) * L;
      for (let i = 0, o = y * N; i < L; i++) {
        const n = (i + 1) % L, l = grid[a + i] + (grid[b + i] - grid[a + i]) * fy, r = grid[a + n] + (grid[b + n] - grid[a + n]) * fy;
        for (let k = 0; k < step; k++, o++) { const v = l + (r - l) * ease[k]; sum[o] += v * share; if (octave === 1) out[o * 2 + 1] = v * 255 + 0.5; }
      }
    }
  }
  for (let o = 0; o < N * N; o++) out[o * 2] = sum[o] * 255 + 0.5;
  const t = new THREE.DataTexture(out, N, N, THREE.RGFormat);
  Object.assign(t, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, needsUpdate: true });
  t.onUpdate = () => { t.image = { width: N, height: N, data: null }; }; // the card has it now
  noiseUniform.value = t;
}

// Shaders for each brush. st = metres along and across, width = full width, seed is per strip.
// They fill L[0..3]. line() is an anti-aliased stroke that fades when thinner than a texel.
const BRUSHES = {
  fill: 'L[0] = kindA; L[1] = kindB;',
  // Slab joints in the direction of the paving, with a little tone per slab.
  slabs: `L[0] = kindA; L[1] = kindB;
    vec2 q = vec2(cos(st.x) * p.x + sin(st.x) * p.y, cos(st.x) * p.y - sin(st.x) * p.x) / width;
    vec2 c = floor(q), e = (0.5 - abs(fract(q) - 0.5)) * width;
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c), see(width)), joints(e));`,
  // Large plazas: bays of panels between narrow bands, st.y = 1 concrete with paver bands, 2 brick with concrete bands
  field: `vec2 q = vec2(cos(st.x) * p.x + sin(st.x) * p.y, cos(st.x) * p.y - sin(st.x) * p.x);
    vec2 bay = floor(q / 9.0), u = q - bay * 9.0, c = floor((u - 0.6) / 1.4);
    float band = max(1.0 - smoothstep(0.6 - uPx * 0.5, 0.6 + uPx * 0.5, u.x), 1.0 - smoothstep(0.6 - uPx * 0.5, 0.6 + uPx * 0.5, u.y));
    float bricks = st.y > 1.5 ? 1.0 - band : band;
    vec2 e = (0.5 - abs(fract((u - 0.6) / 1.4) - 0.5)) * 1.4;
    if (u.x < 0.6) e.x = min(u.x, 0.6 - u.x);
    if (u.y < 0.6) e.y = min(u.y, 0.6 - u.y);
    float mixin = st.y > 1.5 ? bricks : bricks * 0.4; // bands in tan pavers, whole fields in brick
    L[0] = vec4(0.0, 1.0 - mixin, mixin, 0.0);
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c + bay * 7.0), see(1.4)), joints(e) * (1.0 - bricks * 0.6));`,
  // Course of pavers that frames a plaza
  border: `float q = st.x / 0.6, e = (0.5 - abs(fract(q) - 0.5)) * 0.6;
    L[0] = vec4(0.0, 0.62, 0.38, 0.0);
    L[3] = vec4(0.0, 0.0, tone(vec2(floor(q), 3.0)), max(line(e, 0.003), line(width * 0.5 - abs(st.y), 0.004)));`,
  // Dirt that gathers along walls and kerbs; st.y = 0 at the wall
  grime: `float d = abs(st.y) / (width * 0.5);
    L[3] = vec4(0.26 * pow(1.0 - min(1.0, d), 1.6) * (0.35 + 1.1 * gFbm(p * vec2(1.7, 1.9), 1.7)), 0.0, 0.0, 0.0);`,
  // Sidewalk flags counted across the path itself; the grid runs on over any paving beside it.
  walkSlabs: `float n = max(1.0, floor(width / 1.35 + 0.35)); vec2 q = vec2(st.x / 1.5, (st.y / width + 0.5) * n);
    vec2 c = floor(q), e = (0.5 - abs(fract(q) - 0.5)) * vec2(1.5, width / n);
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c + floor(seed * 91.0)), see(1.5)), joints(e));`,
  // Long pours with a sawn joint every 4.5 m and an edge line, for the light rail slab
  trackSlab: `float q = st.x / 4.5, e = (0.5 - abs(fract(q) - 0.5)) * 4.5;
    L[3] = vec4(0.0, 0.35 * exp(-pow((abs(st.y) - 0.72) / 0.3, 2.0)), mix(0.45, tone(vec2(floor(q), seed * 91.0)), see(4.5)), max(line(e, 0.007), line(abs(st.y) - width * 0.5 + 0.02, 0.012)));`,
  // Tree pit: steel edging, then bark mulch
  pit: `float e = width * 0.5 - max(abs(st.x), abs(st.y)); if (e < 0.0) discard;
    float edge = 1.0 - smoothstep(0.035 - uPx * 0.5, 0.035 + uPx * 0.5, e);
    L[0] = vec4(0.0); L[1] = vec4(edge, 1.0 - edge, 0.0, 0.0); L[3] = vec4(0.0);`,
  // Asphalt ages along each lane: wheel paths, oil, sealed cracks and utility cuts.
  lane: `float h = width * 0.5, w = min(0.9, h * 0.5), wob = (gNoise(vec2(st.x * 0.13, seed * 60.0), 0.13) - 0.5) * 0.3;
    float path = exp(-pow((abs(st.y + wob) - w) / 0.33, 2.0)) * (0.65 + 0.35 * gNoise(vec2(st.x * 0.08, seed * 17.0), 0.08));
    float oil = exp(-pow((st.y + wob) / 0.28, 2.0)) * (0.3 + 0.7 * smoothstep(0.25, 0.75, gFbm(vec2(st.x * 0.3, st.y * 1.7 + seed * 40.0), 0.3))) * 0.5;
    float tar = 0.0;
    float k = st.x / 9.5 + seed * 7.0, id = floor(k), g = gHash(vec2(id, seed * 311.0));
    float cut = (fract(k) - 0.2 - 0.6 * g) * 9.5 + (gFbm(vec2(st.y * 0.8, id + seed * 50.0), 0.8) - 0.5) * 0.5 + (gNoise(vec2(st.y * 7.0, id), 7.0) - 0.5) * 0.07;
    if (gHash(vec2(id + 9.0, seed * 77.0)) < 0.6 * (1.0 - concrete)) tar = line(cut, 0.016 + 0.018 * gNoise(p * 6.0, 6.0)) * step(0.12, gNoise(p * 1.7, 1.7));
    float side = st.y - h * (seed > 0.5 ? 1.0 : -1.0) + (gFbm(vec2(st.x * 0.21, seed * 90.0), 0.21) - 0.5) * 0.5 + (gNoise(vec2(st.x * 4.0, 3.0), 4.0) - 0.5) * 0.08;
    tar = max(tar, line(side, 0.018) * smoothstep(0.42, 0.55, gNoise(vec2(st.x * 0.05, seed * 33.0), 0.05)) * (1.0 - concrete));
    float pk = st.x / 31.0 + seed * 3.0, pid = floor(pk), pg = gHash(vec2(pid, seed * 700.0));
    vec2 pq = vec2((fract(pk) - 0.5) * 31.0 + (pg - 0.5) * 12.0, st.y - (gHash(vec2(pid, 4.0)) - 0.5) * h);
    vec2 pe = vec2(0.9 + 2.6 * gHash(vec2(pid, 8.0)), 0.6 + 0.8 * gHash(vec2(pid, 5.0))) - abs(pq);
    float inside = min(pe.x, pe.y), patchy = step(0.5, pg) * (1.0 - concrete);
    float cell = concrete * line((0.5 - abs(fract(st.x / 4.5) - 0.5)) * 4.5, 0.008);
    L[3] = vec4(max(oil, max(tar, patchy * line(inside, 0.03))), path, patchy * smoothstep(0.0, uPx + 0.004, inside), cell);`,
  gutter: `L[0] = vec4(0.0, 1.0, 0.0, 1.0);
    L[3] = vec4((1.0 - smoothstep(0.0, 0.16, st.y)) * 0.42 * gFbm(p * 1.3, 1.3), 0.0, gHash(vec2(floor(st.x / 3.0), seed)) * 0.6,
      max(line((0.5 - abs(fract(st.x / 3.0) - 0.5)) * 3.0, 0.006), line(st.y - width, 0.012)));`,
  paint: `float worn = smoothstep(0.3, 0.6, gFbm(p * vec2(0.9, 0.8), 0.9) * 0.45 + gNoise(p * 13.0, 13.0) * 0.3 + gNoise(p * 47.0, 47.0) * 0.14 + 0.04);
    L[2] = kindA * mix(0.72, worn, see(0.5) * 0.85);`,
  ballast: `float tie = step(abs(fract(st.x / 0.61) - 0.5), 0.2) * step(abs(st.y), 1.3) * see(0.4);
    L[0] = vec4(0.0, tie, 0.0, 0.0); L[1] = vec4(0.0, 0.0, 0.0, 1.0 - tie);`,
  rail: `L[1] = vec4(line(st.y, 0.036), 0.0, 0.0, 0.0); L[0] = vec4(0.0, 1.0 - L[1].r, 0.0, lowered);
    L[3] = vec4(0.0, 0.0, 0.0, line(abs(st.y) - 0.075, 0.03));`,
  // Trodden soil fading into the lawn.
  halo: `float edge = 1.0 - smoothstep(0.35, 1.0, abs(st.y) / (width * 0.5) + (gFbm(p * 1.9, 1.9) - 0.5) * 0.9);
    if (edge < 0.02) discard;
    L[1] = vec4(0.0, edge * 0.85, 0.0, 0.0);`,
  disc: `float edge = 1.0 - smoothstep(0.3, 1.0, length(st) / (width * 0.5) + (gFbm(p * 1.7, 1.7) - 0.5) * 0.8);
    if (edge < 0.02) discard;
    L[1] = vec4(0.0, edge * 0.9, 0.0, 0.0);`,
  // Round iron cover: rim, then a grid of studs. Square ones are street drains with slots.
  cover: `float r = length(st); if (r > 0.42) discard;
    L[0] = vec4(1.0, 0.0, 0.0, 1.0) * step(0.34, r); L[1] = vec4(1.0 - step(0.34, r), 0.0, 0.0, 0.0);
    vec2 s = abs(fract(st / 0.055) - 0.5);
    L[3] = vec4(step(0.36, r), 0.0, 0.0, max(line(r - 0.34, 0.012), max(line(r - 0.27, 0.006), step(r, 0.26) * step(0.3, max(s.x, s.y)) * 0.6 * see(0.05))));`,
  drain: `if (abs(st.x) > 0.45 || abs(st.y) > 0.24) discard;
    L[1] = vec4(1.0, 0.0, 0.0, 0.0); L[0] = vec4(0.0, 0.0, 0.0, 1.0);
    vec2 e = vec2(0.45, 0.24) - abs(st);
    float slot = step(abs(fract(st.x / 0.075) - 0.5), 0.27) * step(0.05, min(e.x, e.y)) * step(0.02, abs(st.y));
    L[3] = vec4(slot, 0.0, 0.0, max(slot, line(min(e.x, e.y), 0.01)));`,
  cut: 'L[0] = vec4(0.0, 1.0, 0.0, 1.0); L[3] = vec4(0.0, 0.0, 0.3, 0.0);',
  tactile: 'L[2] = vec4(0.0, 0.0, 0.0, 1.0);'
};

/** Accumulates quads and polygons, split into square chunks so a map only draws what it covers. */
export class Brush {
  constructor(name, layers, { kindA = [0, 0, 0, 0], kindB = [0, 0, 0, 0], replace = layers !== 8 } = {}) {
    Object.assign(this, { name, layers, kindA, kindB, replace, chunks: new Map() });
  }

  chunk(x, z) {
    const key = Math.floor(x / 150) * 1000 + Math.floor(z / 150);
    if (!this.chunks.has(key)) this.chunks.set(key, { pos: [], st: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity });
    return this.chunks.get(key);
  }

  put(c, x, z, s, t, w, seed) {
    c.pos.push(x, z);
    c.st.push(s, t, w, seed);
    c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.z0 = Math.min(c.z0, z); c.z1 = Math.max(c.z1, z);
  }

  polygon(rings, s = 0, w = 1, t = 0) {
    const v = rings.map((r) => {
      const flat = Array.isArray(r[0]) ? r.flat() : r, out = [];
      for (let i = 0; i < flat.length; i += 2) out.push(new THREE.Vector2(flat[i], flat[i + 1]));
      return out;
    });
    const all = v.flat(), c = this.chunk(all[0].x, all[0].y);
    for (const tri of THREE.ShapeUtils.triangulateShape(v[0], v.slice(1))) for (const i of tri) this.put(c, all[i].x, all[i].y, s, t, w, 0);
  }

  /** Mitred strip along [x0, z0, x1, z1, …], from `lo` to `hi` metres to the right. */
  strip(line, width, seed = 0, lo = -width / 2, hi = width / 2, panel = 0) {
    const n = line.length / 2, P = [];
    let run = 0;
    for (let i = 0; i < n; i++) {
      const x = line[i * 2], z = line[i * 2 + 1];
      let ax = i ? x - line[i * 2 - 2] : 0, az = i ? z - line[i * 2 - 1] : 0;
      let bx = i < n - 1 ? line[i * 2 + 2] - x : 0, bz = i < n - 1 ? line[i * 2 + 3] - z : 0;
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la) { ax /= la; az /= la; run += la; }
      if (lb) { bx /= lb; bz /= lb; }
      let ux = ax + bx, uz = az + bz;
      const l = Math.hypot(ux, uz) || 1;
      ux /= l; uz /= l;
      const k = 1 / Math.max(0.5, la && lb ? ux * bx + uz * bz : 1);
      P.push([x - uz * lo * k, z + ux * lo * k, x - uz * hi * k, z + ux * hi * k, run]);
    }
    // Stretch the measure so that whole panels fit between the ends
    if (panel && run > panel) { const k = (Math.round(run / panel) * panel) / run; for (const q of P) q[4] *= k; }
    for (let i = 0; i < n - 1; i++) {
      const a = P[i], b = P[i + 1], c = this.chunk(a[0], a[1]);
      const v = [[a[0], a[1], a[4], lo], [b[0], b[1], b[4], lo], [b[2], b[3], b[4], hi], [a[2], a[3], a[4], hi]];
      for (const j of [0, 1, 2, 0, 2, 3]) this.put(c, ...v[j], width, seed);
    }
  }

  dashes(line, width, on, off) {
    let phase = 0;
    for (let i = 0; i < line.length - 2; i += 2) {
      const [x0, z0, x1, z1] = line.slice(i, i + 4), L = Math.hypot(x1 - x0, z1 - z0);
      const at = (d) => [x0 + ((x1 - x0) * d) / L, z0 + ((z1 - z0) * d) / L];
      for (let d = -phase; d < L; d += on + off) {
        const s = Math.max(0, d), e = Math.min(L, d + on);
        if (e - s > 0.05) this.strip([...at(s), ...at(e)], width);
      }
      phase = (phase + L) % (on + off);
    }
  }

  /** Rectangle of half-extents hx, hz centred on (x, z), turned by a. */
  stamp(x, z, a, hx, hz, seed = 0) {
    const c = Math.cos(a), s = Math.sin(a), out = this.chunk(x, z);
    const v = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
    for (const j of [0, 1, 2, 0, 2, 3]) this.put(out, x + v[j][0] * c - v[j][1] * s, z + v[j][0] * s + v[j][1] * c, v[j][0], v[j][1], hx * 2, seed);
  }

  /** Outline given in local metres: u forward along a, v to the right. */
  shape(points, x, z, a) {
    const c = Math.cos(a), s = Math.sin(a);
    this.polygon([points.map(([u, v]) => [x + u * c - v * s, z + u * s + v * c])]);
  }
}

const names = Object.keys(BRUSHES);
const VERTEX = `#version 300 es
  uniform mat3 uView; in vec2 at; in vec4 data; out vec2 p; out vec4 vData;
  void main() { p = at; vData = data; gl_Position = vec4((uView * vec3(at, 1.0)).xy, 0.0, 1.0); }`;
const FRAGMENT = `#version 300 es
  precision highp float; precision highp int;
  uniform int uBrush; uniform float uPx; uniform vec4 kindA, kindB; in vec2 p; in vec4 vData;
  layout(location = 0) out vec4 L0; layout(location = 1) out vec4 L1; layout(location = 2) out vec4 L2; layout(location = 3) out vec4 L3;
  ${NOISE}
  float see(float size) { return 1.0 - smoothstep(size * 0.25, size * 0.9, uPx); }
  // Lines thinner than a texel are spread over two, or they turn into stairs.
  float line(float d, float w) { float k = w < uPx ? 1.0 : 0.5; return (1.0 - smoothstep(max(0.0, w - uPx * k), w + uPx * k, abs(d))) * min(1.0, 2.0 * w / uPx); }
  float joints(vec2 e) { return max(line(e.x, 0.0034), line(e.y, 0.0034)); }
  // Most flags are alike; a few are recent replacements (0), a few old and dark (1).
  float tone(vec2 c) { float h = gHash(c + 0.31), k = gHash(c * 1.7 + 5.2); return k > 0.95 ? 0.95 : k < 0.05 ? 0.0 : 0.2 + 0.5 * h; }
  void main() {
    vec2 st = vData.xy; float width = vData.z, seed = fract(vData.w), concrete = step(1.0, vData.w), lowered = concrete;
    gLod = noiseLod(uPx);
    vec4 L[4]; L[0] = L[1] = L[2] = L[3] = vec4(0.0);
    ${names.map((n, i) => `if (uBrush == ${i}) { ${BRUSHES[n]} }`).join('\n    else ')}
    L0 = L[0]; L1 = L[1]; L2 = L[2]; L3 = L[3];
  }`;

const TILE = 512; // texels painted at a time

/** What every painting shares on one graphics context: the program and a multisampled scratch tile. */
let kit = null;
function prepareKit(gl) {
  if (kit) return kit;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'at'); gl.bindAttribLocation(program, 1, 'data');
  gl.linkProgram(program);
  return (kit = { program, parallel: gl.getExtension('KHR_parallel_shader_compile'), uniforms: null });
}
/** True once the driver has compiled the program in the background. */
function kitReady(gl) {
  if (kit.uniforms) return true;
  return !kit.parallel || gl.getProgramParameter(kit.program, kit.parallel.COMPLETION_STATUS_KHR);
}
function finishKit(gl) {
  if (kit.uniforms) return;
  if (!gl.getProgramParameter(kit.program, gl.LINK_STATUS)) throw new Error(`ground paint: ${gl.getProgramInfoLog(kit.program)}`);
  kit.uniforms = Object.fromEntries(['uView', 'uPx', 'kindA', 'kindB', 'uBrush', 'uNoise'].map((n) => [n, gl.getUniformLocation(kit.program, n)]));
  const buffer = (samples) => {
    const b = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, b);
    if (samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, TILE, TILE);
    else gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, TILE, TILE);
    return b;
  };
  kit.scratch = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, kit.scratch);
  for (let i = 0; i < LAYERS; i++) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, buffer(4));
  kit.resolved = Array.from({ length: LAYERS }, () => {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer(0));
    return f;
  });
}

/** Brushes in painting order, ready to be drawn into any map. */
export class Painting {
  constructor(brushes) {
    this.brushes = [];
    const list = brushes.filter((b) => b.chunks.size);
    let n = 0;
    for (const b of list) for (const c of b.chunks.values()) n += c.pos.length / 2;
    this.data = new Float32Array(n * 6);
    let v = 0;
    for (const b of list) {
      const chunks = [...b.chunks.entries()].sort((a, c) => a[0] - c[0]).map(([, c]) => {
        const first = v;
        for (let i = 0, k = 0; i < c.pos.length; i += 2, k += 4, v++) this.data.set([c.pos[i], c.pos[i + 1], c.st[k], c.st[k + 1], c.st[k + 2], c.st[k + 3]], v * 6);
        return { x0: c.x0, x1: c.x1, z0: c.z0, z1: c.z1, first, count: v - first };
      });
      this.brushes.push({ id: names.indexOf(b.name), layers: b.layers, kindA: b.kindA, kindB: b.kindB, replace: b.replace, chunks });
      b.chunks = null;
    }
  }

  /** Hand the shapes to the graphics card. */
  upload(gl) {
    if (!this.data) return;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
    gl.bindVertexArray(null);
    this.data = null;
  }

  /** Paint what lies between x0..x1, z0..z1 into the scratch tile. */
  draw(gl, x0, x1, z0, z1) {
    const { uniforms } = kit;
    for (const b of this.brushes) {
      let first = 0, count = 0, used = false;
      const flush = () => {
        if (!count) return;
        if (!used) {
          used = true;
          gl.uniform1i(uniforms.uBrush, b.id); gl.uniform4fv(uniforms.kindA, b.kindA); gl.uniform4fv(uniforms.kindB, b.kindB);
          gl.drawBuffers([0, 1, 2, 3].map((i) => ((b.layers >> i) & 1 ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)));
          // Wear on layer 3 keeps the strongest mark instead of erasing what is under it.
          if (b.replace) gl.disable(gl.BLEND); else gl.enable(gl.BLEND);
        }
        gl.drawArrays(gl.TRIANGLES, first, count);
        count = 0;
      };
      for (const c of b.chunks) {
        if (c.x1 <= x0 || c.x0 >= x1 || c.z1 <= z0 || c.z0 >= z1) { flush(); continue; }
        if (!count) first = c.first;
        count += c.count;
      }
      flush();
    }
  }
}

export const mod = (a, n) => ((a % n) + n) % n;

/** One window on the painting: a four-layer texture with mipmaps that wraps around at its borders. */
export class PaintMap {
  constructor(painting, size, anisotropy) {
    Object.assign(this, { painting, size, anisotropy, texture: new THREE.DataArrayTexture(null, size, size, LAYERS), queue: [], painted: [] }); // tiles to paint; tiles painted but not baked yet
    this.uv = new THREE.Matrix3(); // x, z → texture coordinates
    this.cx = Infinity; this.cz = 0; this.hx = this.hz = 1; this.a = 0; this.px = 1;
    this.i0 = this.j0 = 0; // first texel of the window, counted from the world origin
  }

  create(renderer) {
    const gl = renderer.getContext(), { size } = this, more = gl.getExtension('EXT_texture_filter_anisotropic');
    this.handle = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.handle);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, LAYERS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (more) gl.texParameterf(gl.TEXTURE_2D_ARRAY, more.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(this.anisotropy, gl.getParameter(more.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    // three.js only ever binds it
    Object.assign(renderer.properties.get(this.texture), { __webglInit: true, __webglTexture: this.handle });
  }

  dispose(renderer) {
    if (this.handle) renderer.getContext().deleteTexture(this.handle);
    renderer.properties.remove(this.texture);
  }

  /** Move the window: centred on (cx, cz) with half-sizes hx, hz, its x axis turned by a. Queues what has to be painted. */
  aim(cx, cz, hx, hz = hx, a = 0) {
    const S = this.size, c = Math.cos(a), s = Math.sin(a), dx = (hx * 2) / S, dz = (hz * 2) / S;
    const i0 = Math.round((cx * c + cz * s) / dx) - S / 2, j0 = Math.round((cz * c - cx * s) / dz) - S / 2;
    const di = i0 - this.i0, dj = j0 - this.j0, same = this.cx !== Infinity && !this.queue.length && this.hx === hx && this.hz === hz && this.a === a && Math.abs(di) < S && Math.abs(dj) < S;
    Object.assign(this, { cx, cz, hx, hz, a, i0, j0, px: Math.max(dx, dz) });
    this.uv.set(c / dx / S, s / dx / S, 0, -s / dz / S, c / dz / S, 0, 0, 0, 1);
    this.queue.length = 0;
    if (!same) { this.painted.length = 0; return this.add(i0, j0, S, S); }
    if (di) this.add(di > 0 ? i0 + S - di : i0, j0, Math.abs(di), S);
    if (dj) this.add(di < 0 ? i0 - di : i0, dj > 0 ? j0 + S - dj : j0, S - Math.abs(di), Math.abs(dj));
  }

  /** Cut a block of texels into tiles that do not cross the wrap-around. */
  add(i, j, w, h) {
    const S = this.size;
    for (let y = j; y < j + h;) {
      const t = Math.min(TILE, j + h - y, S - mod(y, S));
      for (let x = i; x < i + w;) {
        const u = Math.min(TILE, i + w - x, S - mod(x, S));
        this.queue.push([x, y, u, t]);
        x += u;
      }
      y += t;
    }
  }

  /** For a tile: view takes x, z to -1..1 across it, x0..z1 bound it. */
  frame([i, j, w, h]) {
    const c = Math.cos(this.a), s = Math.sin(this.a), dx = (this.hx * 2) / this.size, dz = (this.hz * 2) / this.size, kx = 2 / (w * dx), kz = 2 / (h * dz);
    const u = (i + w / 2) * dx, v = (j + h / 2) * dz, x = u * c - v * s, z = u * s + v * c;
    const rx = (Math.abs(c) * w * dx + Math.abs(s) * h * dz) / 2, rz = (Math.abs(s) * w * dx + Math.abs(c) * h * dz) / 2;
    return { view: [c * kx, -s * kz, 0, s * kx, c * kz, 0, -(2 * i) / w - 1, -(2 * j) / h - 1, 1], x0: x - rx, x1: x + rx, z0: z - rz, z1: z + rz };
  }

  /** Paint up to `most` tiles of what is queued; true when the map is complete. */
  paint(renderer, most = Infinity) {
    if (!this.queue.length) return true;
    const gl = renderer.getContext(), S = this.size;
    finishKit(gl);
    this.painting.upload(gl);
    if (!this.handle) this.create(renderer);
    const { uniforms } = kit;
    gl.useProgram(kit.program);
    gl.bindVertexArray(this.painting.vao);
    renderer.initTexture(noiseUniform.value);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, renderer.properties.get(noiseUniform.value).__webglTexture);
    gl.uniform1i(uniforms.uNoise, 0);
    gl.uniform1f(uniforms.uPx, this.px);
    for (const cap of [gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.BLEND]) gl.disable(cap);
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.handle);
    for (const tile of this.queue.splice(0, most)) {
      const [i, j, w, h] = tile;
      this.painted.push(tile);
      gl.bindFramebuffer(gl.FRAMEBUFFER, kit.scratch);
      gl.viewport(0, 0, w, h);
      gl.drawBuffers([0, 1, 2, 3].map((k) => gl.COLOR_ATTACHMENT0 + k));
      for (let k = 0; k < LAYERS; k++) gl.clearBufferfv(gl.COLOR, k, [0, 0, 0, 0]);
      const box = this.frame(tile);
      gl.uniformMatrix3fv(uniforms.uView, false, box.view);
      this.painting.draw(gl, box.x0, box.x1, box.z0, box.z1);
      for (let k = 0; k < LAYERS; k++) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, kit.scratch);
        gl.readBuffer(gl.COLOR_ATTACHMENT0 + k);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, kit.resolved[k]);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, kit.resolved[k]);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, mod(i, S), mod(j, S), k, 0, 0, w, h);
      }
    }
    const done = !this.queue.length;
    if (done) gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.bindVertexArray(null);
    renderer.resetState();
    return done;
  }
}

/** Start compiling, off the main thread where the driver allows it; resolves when painting will not block. */
export function preparePaint(renderer) {
  const gl = renderer.getContext();
  prepareKit(gl);
  return new Promise((ok) => { (function look() { if (kitReady(gl)) ok(); else setTimeout(look, 15); })(); });
}
