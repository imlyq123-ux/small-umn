import * as THREE from './vendor/three.module.js';
import { styleRow, uniforms } from './facades.js';
import { kitMaterial } from './lm_kit.js';

// Masonry with openings really cut through it, for the landmarks whose windows, arches and carving
// matter more than the shared façade shader can show.

const NO_GROUND = -1e4;
const HALF = Math.PI / 2;

/** Rectangle and round-headed openings as outlines of [t, y]. */
export const pane = (t, w, y0, y1) => [[t - w / 2, y0], [t + w / 2, y0], [t + w / 2, y1], [t - w / 2, y1]];
export const roundHead = (t, r, y0, spring, n = 16) => [[t - r, y0], [t + r, y0], ...Array.from({ length: n + 1 }, (_, i) => [t + Math.cos((Math.PI * i) / n) * r, spring + Math.sin((Math.PI * i) / n) * r])];

/** Flat wall `outline` in the frame f with holes cut `deep` metres into it. `base` lifts it to scene height. */
export function holedWall(skin, f, outline, holes, base, { deep = 0.45, kind = 0, reveal = kind, o = 0 } = {}) {
  const v2 = (r) => r.map((p) => new THREE.Vector2(...p)), all = [outline, ...holes].flat(), n = [f.n[0], 0, f.n[1]];
  const at = (p, q = o) => f.at(p[0], p[1] + base, q);
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(v2(outline), holes.map(v2))) {
    skin.tri(at(all[a]), at(all[b]), at(all[c]), n, n, n, all[a], all[b], all[c], kind);
  }
  for (const h of holes) {
    const m = [0, 1].map((k) => (Math.min(...h.map((p) => p[k])) + Math.max(...h.map((p) => p[k]))) / 2);
    h.forEach((a, i) => {
      const b = h[(i + 1) % h.length], d = [m[0] - (a[0] + b[0]) / 2, m[1] - (a[1] + b[1]) / 2];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.01) return;
      let q = [b[1] - a[1], a[0] - b[0]]; const L = Math.hypot(...q); // normal of the reveal, towards the middle of the opening
      if (q[0] * d[0] + q[1] * d[1] < 0) q = [-q[0], -q[1]];
      const N = [(f.t[0] * q[0]) / L, q[1] / L, (f.t[1] * q[0]) / L];
      const s = (p, w) => (Math.abs(q[0]) > Math.abs(q[1]) ? [w, p[1]] : [p[0], w]);
      skin.tri(at(a), at(b), at(b, o - deep), N, N, N, s(a, 0), s(b, 0), s(b, deep), reveal);
      skin.tri(at(a), at(b, o - deep), at(a, o - deep), N, N, N, s(a, 0), s(b, deep), s(a, deep), reveal);
    });
  }
}

/** Rooms behind a stretch of wall: one façade-shader quad `deep` metres back, glass all over. */
export function glassBehind(batch, f, t0, t1, y0, y1, ctx, { deep = 0.42, bay = 4, storey = y1 - y0, blinds = 0.4, room, lit, glass } = {}) {
  const L = t1 - t0, n = Math.max(1, Math.round(L / bay)), p = (t) => { const q = f.at(t, 0, -deep); return [q[0], q[2]]; };
  const row = styleRow({ ...ctx.spec, ...(room ? { room } : {}), ...(glass ? { glass } : {}), trim: '#4a4038' }, { w: 99, h: 99, sill: 0, depth: 0.02, frame: 0, cols: 1, rows: 1, bar: 0, sillH: 0, blinds, ...(lit ? { lit } : {}) });
  batch.wallQuad(p(t0), p(t1), y0, y1, f.n, 0, L, [L / n, storey, 0, y1 - y0], [NO_GROUND, 0, L, ctx.seed], row, y0);
}

const box = (f, base, t0, t1, y0, y1, o0, o1) => {
  const p = (t, y, o) => f.at(t, y + base, o), T = [f.t[0], 0, f.t[1]], N = [f.n[0], 0, f.n[1]], neg = (v) => v.map((x) => -x);
  return [
    [[p(t0, y0, o1), p(t1, y0, o1), p(t1, y1, o1), p(t0, y1, o1)], N, [[t0, y0], [t1, y0], [t1, y1], [t0, y1]]],
    [[p(t0, y1, o0), p(t1, y1, o0), p(t1, y1, o1), p(t0, y1, o1)], [0, 1, 0], [[t0, o0], [t1, o0], [t1, o1], [t0, o1]]],
    [[p(t0, y0, o0), p(t1, y0, o0), p(t1, y0, o1), p(t0, y0, o1)], [0, -1, 0], [[t0, o0], [t1, o0], [t1, o1], [t0, o1]]],
    [[p(t0, y0, o0), p(t0, y0, o1), p(t0, y1, o1), p(t0, y1, o0)], neg(T), [[o0, y0], [o1, y0], [o1, y1], [o0, y1]]],
    [[p(t1, y0, o0), p(t1, y0, o1), p(t1, y1, o1), p(t1, y1, o0)], T, [[o0, y0], [o1, y0], [o1, y1], [o0, y1]]]
  ];
};
export function block(skin, f, base, t0, t1, y0, y1, o0, o1, kind = 0) {
  if (t1 - t0 < 0.002 || y1 - y0 < 0.002) return;
  for (const [q, n, s] of box(f, base, t0, t1, y0, y1, o0, o1)) {
    skin.tri(q[0], q[1], q[2], n, n, n, s[0], s[1], s[2], kind); skin.tri(q[0], q[2], q[3], n, n, n, s[0], s[2], s[3], kind);
  }
}

/** Wedge-shaped stones round an arch, each its own colour; `long` lets every other stone reach further out. */
export function voussoirs(skin, f, base, t, y, r0, r1, o0, o1, kind, { n = 13, from = 0, to = Math.PI, long = 0, seed = 1 } = {}) {
  for (let i = 0; i < n; i++) {
    const a0 = from + ((to - from) * (i + 0.03)) / n, a1 = from + ((to - from) * (i + 0.97)) / n, R = r1 + (i % 2 ? long : 0), k = kind + 0.9 * (Math.abs(Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453) % 1);
    const q = [[a0, r0], [a0, R], [(a0 + a1) / 2, R * (to - from > 2 ? 1.004 : 1)], [a1, R], [a1, r0], [(a0 + a1) / 2, r0]].map(([a, r]) => [t + Math.cos(a) * r, y + Math.sin(a) * r]);
    const N = [f.n[0], 0, f.n[1]], P = (p, o) => f.at(p[0], p[1] + base, o);
    for (let j = 1; j < q.length - 1; j++) skin.tri(P(q[0], o1), P(q[j], o1), P(q[j + 1], o1), N, N, N, q[0], q[j], q[j + 1], k);
    q.forEach((a, j) => {
      const b = q[(j + 1) % q.length], m = [(a[0] + b[0]) / 2 - (q[0][0] + q[3][0]) / 2, (a[1] + b[1]) / 2 - (q[0][1] + q[3][1]) / 2];
      skin.poly([P(a, o0), P(b, o0), P(b, o1), P(a, o1)], [f.t[0] * m[0], m[1], f.t[1] * m[0]], k);
    });
  }
}

/** Upright shaft with block capital and base. */
export function colonnette(skin, f, base, t, y0, y1, o, r, kind, sides = 10) {
  const c = r * 1.45, h = Math.min(0.3, (y1 - y0) * 0.16), [x, , z] = f.at(t, 0, o);
  block(skin, f, base, t - c, t + c, y0, y0 + h * 0.7, o - c, o + c, kind); block(skin, f, base, t - c, t + c, y1 - h, y1, o - c, o + c, kind);
  drumSkin(skin, x, z, r, r * 0.92, base + y0 + h * 0.7, base + y1 - h, kind, sides);
}

/** Round shaft with smooth normals; texture runs round it in metres. a0..a1 draws only part of it. */
export function drumSkin(skin, x, z, r0, r1, y0, y1, kind, n = 40, { a0 = 0, a1 = Math.PI * 2 } = {}) {
  const slope = (r0 - r1) / Math.max(0.01, Math.hypot(y1 - y0, r0 - r1)), up = Math.sqrt(1 - slope * slope), R = Math.max(r0, r1);
  for (let i = 0; i < n; i++) {
    const [p, q] = [i, i + 1].map((k) => { const a = a0 + ((a1 - a0) * k) / n; return { c: Math.cos(a), s: Math.sin(a), u: a * R }; });
    const P = (e, r, y) => [x + e.c * r, y, z + e.s * r], N = (e) => [e.c * up, slope, e.s * up];
    skin.tri(P(p, r0, y0), P(q, r0, y0), P(q, r1, y1), N(p), N(q), N(q), [p.u, y0], [q.u, y0], [q.u, y1], kind);
    skin.tri(P(p, r0, y0), P(q, r1, y1), P(p, r1, y1), N(p), N(q), N(p), [p.u, y0], [q.u, y1], [p.u, y1], kind);
  }
}
/** Dome or bell from a profile of [radius, y]; texture columns narrow with it. */
export function bell(skin, x, z, profile, kind, n = 40) {
  let v = 0;
  for (let j = 0; j < profile.length - 1; j++) {
    const [r0, y0] = profile[j], [r1, y1] = profile[j + 1], d = Math.hypot(r1 - r0, y1 - y0), R = profile[0][0];
    const nor = (k) => { const a = profile[Math.max(0, k - 1)], b = profile[Math.min(profile.length - 1, k + 1)], L = Math.hypot(b[1] - a[1], a[0] - b[0]) || 1; return [(b[1] - a[1]) / L, (a[0] - b[0]) / L]; };
    const [m0, m1] = [nor(j), nor(j + 1)];
    for (let i = 0; i < n; i++) {
      const [a, b] = [(i / n) * Math.PI * 2, ((i + 1) / n) * Math.PI * 2], P = (t, r, y) => [x + Math.cos(t) * r, y, z + Math.sin(t) * r], N = (t, m) => [Math.cos(t) * m[0], m[1], Math.sin(t) * m[0]];
      skin.tri(P(a, r0, y0), P(b, r0, y0), P(b, r1, y1), N(a, m0), N(b, m0), N(b, m1), [a * R, v], [b * R, v], [b * R, v + d], kind);
      skin.tri(P(a, r0, y0), P(b, r1, y1), P(a, r1, y1), N(a, m0), N(b, m1), N(a, m1), [a * R, v], [b * R, v + d], [a * R, v + d], kind);
    }
    v += d;
  }
}
export { HALF };

let rock = null;
/** Craggy detail (Poly Haven "rock_face", CC0): normal in rg, light and dark in b. */
function rockMap() {
  if (!rock) {
    rock = { value: new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1) };
    rock.value.needsUpdate = true;
    new THREE.TextureLoader().load('./textures/lmk_rock.webp', (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; rock.value = t; });
  }
  return rock;
}

/**
 * Quarry-faced ashlar in broken courses. Whole part of the kind: 0 wall, 1 single dark stone, 2 single pale
 * smooth stone, 3 chequer, 4 row of triangles, 5 big dark blocks, 6 single pale rough stone, 7 single dark
 * smooth stone. The fraction gives each single stone its own tone. `low`/`high`: heights between which the
 * wall changes from mostly dark to mostly pale stone.
 */
export const rockMaterial = ({ pale, pale2, dark, dark2, low, high, foot = 0.8, head = 0.13 }) => kitMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0 }, `
  float K = floor(vKind + 0.01), rnd = fract(vKind + 0.01);
  vec2 q = vSt, id = vec2(0.0), size = vec2(4.0), f = vec2(0.5), jitter = vec2(0.0);
  float smoothK = K == 2.0 || K == 7.0 ? 1.0 : 0.0, red = 0.0, edge = 1e3;
  if (K == 0.0) {
    // Courses 0.21 to 0.34 m high; some stones run through, others are split into two thin ones.
    float period = 1.1, g = floor(q.y / period), y = q.y - g * period, r, h, b;
    if (y < 0.3) { r = 0.0; b = 0.0; h = 0.3; } else if (y < 0.54) { r = 1.0; b = 0.3; h = 0.24; } else if (y < 0.88) { r = 2.0; b = 0.54; h = 0.34; } else { r = 3.0; b = 0.88; h = 0.22; }
    float row = g * 4.0 + r, w = 0.5 + 0.26 * kHash(vec2(row, 5.0)), x = q.x / w + kHash(vec2(row, 2.0)) * 7.0, c = floor(x), e0 = c + 0.42 * (kHash(vec2(c, row)) - 0.5), e1 = c + 1.0 + 0.42 * (kHash(vec2(c + 1.0, row)) - 0.5);
    if (x < e0) { e1 = e0; c -= 1.0; e0 = c + 0.42 * (kHash(vec2(c, row)) - 0.5); } else if (x > e1) { e0 = e1; c += 1.0; e1 = c + 1.0 + 0.42 * (kHash(vec2(c + 1.0, row)) - 0.5); }
    id = vec2(c, row); size = vec2((e1 - e0) * w, h); f = vec2((x - e0) / (e1 - e0), (y - b) / h);
    if (h > 0.29 && kHash(id + 31.0) > 0.72) { float s = 0.5; if (f.y > s) { id.x += 0.37; f.y = (f.y - s) / (1.0 - s); } else f.y /= s; size.y *= 0.5; }
    float mostly = mix(${foot.toFixed(2)}, ${head.toFixed(2)}, smoothstep(${low.toFixed(2)}, ${high.toFixed(2)}, vKp.y + 1.2 * (kNoise(q * 0.35) - 0.5)));
    { float p = kHash(id + 11.0); red = smoothstep(mostly + 0.12, mostly - 0.12, p); }
    rnd = kHash(id + 3.0);
  } else if (K == 3.0) {
    size = vec2(0.31, 0.3); vec2 g = q / size; id = floor(g); f = fract(g); red = mod(id.x + id.y, 2.0); rnd = kHash(id);
  } else if (K == 4.0) {
    float x = q.x / 0.86, y = clamp(fract(q.y / 1.3), 0.0, 1.0); float tri = abs(fract(x) - 0.5) * 2.0; id = vec2(floor(x + (y > tri ? 0.5 : 0.0)), y > tri ? 1.0 : 0.0); red = 1.0 - id.y; rnd = kHash(id);
    edge = abs(tri - y) * 0.35; size = vec2(0.8, 1.3); f = vec2(0.5, y);
  } else if (K == 5.0) {
    float g = q.x / 1.45; id = vec2(floor(g), 1.0); f = vec2(fract(g), 0.5); size = vec2(1.45, 4.0); red = 1.0; rnd = kHash(id);
  } else { red = K == 1.0 || K == 7.0 ? 1.0 : 0.0; id = vec2(rnd * 97.0, rnd * 41.0); }
  vec2 d2 = min(f, 1.0 - f) * size;
  float d = min(min(d2.x, d2.y), edge), w = max(kW.x, kW.y), near = 1.0 - smoothstep(0.03, 0.16, w), mid = 1.0 - smoothstep(0.12, 0.5, w), r2 = kHash(id + 23.0);
  vec4 a = texture2D(uRock, q * (0.62 + 0.2 * smoothK) + id * 0.317), a2 = texture2D(uRock, q.yx * 0.23 + id * 0.71);
  vec3 pc = mix(${pale}, ${pale2}, r2), dc = mix(${dark}, ${dark2}, r2);
  pc *= K == 0.0 ? 1.0 - 0.3 * smoothstep(${high.toFixed(2)}, ${low.toFixed(2)}, vKp.y) : 1.0;
  vec3 stone = mix(pc, dc, red) * (0.74 + 0.5 * rnd);
  vec3 even = mix(${pale}, ${dark}, K == 0.0 ? mix(${foot.toFixed(2)}, ${head.toFixed(2)}, smoothstep(${low.toFixed(2)}, ${high.toFixed(2)}, vKp.y)) : K == 3.0 || K == 4.0 ? 0.5 : red);
  kCol = mix(even, stone, mid);
  // Bedding of the sandstone, crags, soot and rain.
  kCol *= mix(1.0, 0.9 + 0.2 * kNoise(vec2(q.x * 1.5 + id.x, q.y * 26.0 + id.y * 5.0)), near * (1.0 - 0.4 * red));
  kCol *= 1.0 + mix(1.5, 0.55, smoothK) * near * (a.b - 0.5) + 0.5 * mid * (a2.b - 0.5);
  kCol *= 0.8 + 0.3 * kNoise(vec2(vSt.x * 0.31, vKp.y * 0.13)) + 0.1 * kNoise(vec2(vSt.x * 2.7, vKp.y * 0.3));
  // Relief that still reads in the shade: hollows and undersides of the broken faces are darker.
  kCol *= 1.0 + (1.0 - 0.8 * smoothK) * (near * 1.5 * (a.g - 0.5) + mid * 1.1 * (a2.g - 0.5));
  float joint = K == 0.0 || K == 3.0 || K == 4.0 || K == 5.0 ? kLine(d, 0.026, w) : 0.0;
  kCol = mix(kCol, kCol * 0.42 + vec3(0.03, 0.024, 0.02), joint);
  float bulge = K == 0.0 || K == 3.0 || K == 5.0 ? 1.0 : 0.0, lip = smoothstep(0.075, 0.0, d) * mid * bulge;
  kCol *= 1.0 - 0.25 * lip * step(f.y, 0.5);
  vec2 dir = d2.x < d2.y ? vec2(f.x < 0.5 ? -1.0 : 1.0, 0.0) : vec2(0.0, f.y < 0.5 ? -1.0 : 1.0);
  kTilt = -dir * lip * 0.75 - (a.rg - 0.5) * near * mix(3.4, 0.5, smoothK) - (a2.rg - 0.5) * mid * mix(2.2, 0.1, smoothK) + mid * (1.0 - smoothK) * bulge * (vec2(kHash(id + 5.0), kHash(id + 8.0)) - 0.5) * 0.3;
  kRough = 0.94 - 0.12 * smoothK;`, { defs: 'uniform sampler2D uRock;', uniforms: { uRock: rockMap() } });

/** Interlocking clay pantiles: rolls 0.26 m apart in courses of 0.34 m, fired unevenly. */
export const tileMaterial = (hex) => kitMaterial({ color: hex, roughness: 0.78, metalness: 0 }, `
  vec2 g = vSt / vec2(0.26, 0.34), id = floor(g), f = fract(g);
  float w = max(kW.x, kW.y), near = 1.0 - smoothstep(0.05, 0.17, w), mid = 1.0 - smoothstep(0.15, 0.6, w);
  float roll = cos((f.x - 0.5) * 6.2832), lap = smoothstep(0.0, 0.16, f.y) , t = kHash(id), u = kHash(id + 19.0);
  kCol *= mix(1.0, 0.82 + 0.34 * t, mid) * mix(vec3(1.0), mix(vec3(1.05, 0.9, 0.85), vec3(0.95, 1.05, 1.08), u), mid * 0.7);
  kCol *= mix(0.86, 0.68 + 0.32 * smoothstep(-0.95, 0.1, roll), near) * mix(1.0, 0.55 + 0.45 * lap, near);
  kCol *= 0.82 + 0.3 * kNoise(vSt * vec2(0.5, 0.22)) + 0.1 * kNoise(vSt * 3.0);
  kTilt = vec2(-sin((f.x - 0.5) * 6.2832) * 0.85, -0.12 + 0.5 * smoothstep(0.12, 0.0, f.y)) * near;`);
