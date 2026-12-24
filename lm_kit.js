import * as THREE from './vendor/three.module.js';
import { uniforms } from './facades.js';

// Mesh builder and materials for the landmarks that the shared façade shader cannot draw: folded
// steel, granite facets, stadium seats. Positions are absolute scene metres.

const V = (a) => new THREE.Vector3(...a);

/** Triangles with metre-scaled texture coordinates for one material. */
export class Skin {
  constructor() { this.p = []; this.n = []; this.st = []; this.k = []; }

  tri(a, b, c, na, nb, nc, sa, sb, sc, k = 0) {
    for (const q of [a, b, c]) this.p.push(q[0], q[1], q[2]);
    for (const q of [na, nb, nc]) this.n.push(q[0], q[1], q[2]);
    this.st.push(...sa, ...sb, ...sc);
    this.k.push(k, k, k);
  }

  /** Flat polygon facing `out`; texture axes follow the horizontal and the slope. */
  poly(pts, out, k = 0, up = null) {
    const n = new THREE.Vector3(); // Newell
    pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; n.x += (a[1] - b[1]) * (a[2] + b[2]); n.y += (a[2] - b[2]) * (a[0] + b[0]); n.z += (a[0] - b[0]) * (a[1] + b[1]); });
    n.normalize();
    if (n.dot(V(out)) < 0) n.negate();
    const T = up ? V(up).cross(n).normalize() : Math.abs(n.y) > 0.96 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(n.z, 0, -n.x).normalize(), B = n.clone().cross(T);
    const st = pts.map((p) => [V(p).dot(T), V(p).dot(B)]), N = n.toArray();
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(st.map((s) => new THREE.Vector2(...s)), [])) {
      const cross = V(pts[b]).sub(V(pts[a])).cross(V(pts[c]).sub(V(pts[a]))), o = cross.dot(n) < 0 ? [a, c, b] : [a, b, c];
      this.tri(...o.map((i) => pts[i]), N, N, N, ...o.map((i) => st[i]), k);
    }
  }

  /**
   * Curved sheet lofted through rows of points (top row first, equal counts). `su`/`sv` round it across
   * or along; `out` says which side is outside; `lip` folds the free edges back by that depth.
   * holes: [u0, u1, v0, v1] in 0..1; returns their corner points for glazing.
   */
  sheet(rows, { su = false, sv = false, nu = 6, nv = 6, out = [-1, 0, 0], lip = 0.18, holes = [], k = 0, s0 = 0 } = {}) {
    const R = rows.map((r) => r.map(V)), m = R[0].length, h = R.length;
    const line = (pts, smooth) => (smooth && pts.length > 2
      ? (() => { const c = new THREE.CatmullRomCurve3(pts, false, 'centripetal'); return (t) => c.getPoint(t); })()
      : (t) => { const x = Math.min(pts.length - 1.000001, Math.max(0, t) * (pts.length - 1)), i = Math.floor(x); return pts[i].clone().lerp(pts[i + 1], x - i); });
    const cuts = (count, n, smooth, edges) => {
      const s = new Set(), step = smooth ? (count - 1) * n : count - 1;
      for (let i = 0; i <= step; i++) s.add(i / step);
      for (const e of edges) { for (const q of s) if (Math.abs(q - e) < 0.012 && q > 0 && q < 1) s.delete(q); s.add(e); }
      return [...s].sort((a, b) => a - b);
    };
    const us = cuts(m, nu, su, holes.flatMap((q) => [q[0], q[1]])), vs = cuts(h, nv, sv, holes.flatMap((q) => [q[2], q[3]]));
    const rowsAt = R.map((r) => line(r, su)), P = vs.map(() => []);
    us.forEach((u) => { const col = line(rowsAt.map((f) => f(u)), sv); vs.forEach((v, j) => P[j].push(col(v))); });
    // Arc lengths: across at each row's own width, so the strips taper with the sheet; down along the middle.
    const mid = P.map((r) => r[r.length >> 1]), down = [0];
    for (let j = 1; j < mid.length; j++) down[j] = down[j - 1] + mid[j].distanceTo(mid[j - 1]);
    const wide = P.reduce((best, r) => { let L = 0; const a = [0]; for (let i = 1; i < r.length; i++) a[i] = (L += r[i].distanceTo(r[i - 1])); return L > best.L ? { L, a } : best; }, { L: -1 }).a;
    const O = V(out), cross = (a, b) => a.clone().cross(b);
    const faceN = (j, i) => { const d1 = P[j + 1][i + 1].clone().sub(P[j][i]), d2 = P[j + 1][i].clone().sub(P[j][i + 1]); const n = cross(d1, d2).normalize(); return n; };
    const F = []; let flip = 0;
    for (let j = 0; j < vs.length - 1; j++) { F.push([]); for (let i = 0; i < us.length - 1; i++) { const n = faceN(j, i); F[j].push(n); flip += n.dot(O); } }
    if (flip < 0) F.forEach((r) => r.forEach((n) => n.negate()));
    const N = (j, i, a, b) => { // smooth only along the rounded directions
      const n = new THREE.Vector3();
      for (const jj of sv ? [j - 1, j] : [a]) for (const ii of su ? [i - 1, i] : [b]) if (F[jj]?.[ii]) n.add(F[jj][ii]);
      return n.normalize().toArray();
    };
    const glass = holes.map(() => ({})), at = (arr, v) => arr.findIndex((q) => Math.abs(q - v) < 1e-6);
    for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < us.length - 1; i++) {
      const uc = (us[i] + us[i + 1]) / 2, vc = (vs[j] + vs[j + 1]) / 2;
      if (holes.some(([a, b, c, d]) => uc > a && uc < b && vc > c && vc < d)) continue;
      const q = [[j, i], [j, i + 1], [j + 1, i + 1], [j + 1, i]], p = q.map(([a, b]) => P[a][b].toArray()), n = q.map(([a, b]) => N(a, b, j, i)), s = q.map(([a, b]) => [s0 + wide[b], -down[a]]);
      const front = cross(P[j + 1][i].clone().sub(P[j][i]), P[j][i + 1].clone().sub(P[j][i])).dot(F[j][i]) > 0;
      const T = front ? [[0, 3, 2], [0, 2, 1]] : [[0, 2, 3], [0, 1, 2]];
      for (const [a, b, c] of T) this.tri(p[a], p[b], p[c], n[a], n[b], n[c], s[a], s[b], s[c], k);
    }
    if (lip) {
      const last = vs.length - 1, end = us.length - 1;
      const run = (ids) => { for (let q = 0; q < ids.length - 1; q++) {
        const [j0, i0] = ids[q], [j1, i1] = ids[q + 1], n0 = V(N(j0, i0, Math.min(j0, last - 1), Math.min(i0, end - 1))), n1 = V(N(j1, i1, Math.min(j1, last - 1), Math.min(i1, end - 1)));
        const a = P[j0][i0], b = P[j1][i1], c = b.clone().addScaledVector(n1, -lip), d = a.clone().addScaledVector(n0, -lip), centre = P[last >> 1][end >> 1];
        this.poly([a, b, c, d].map((v) => v.toArray()), a.clone().sub(centre).toArray(), k);
      } };
      run(us.map((_, i) => [0, i])); run(us.map((_, i) => [last, i])); run(vs.map((_, j) => [j, 0])); run(vs.map((_, j) => [j, end]));
    }
    return holes.map(([a, b, c, d], g) => {
      const [i0, i1, j0, j1] = [at(us, a), at(us, b), at(vs, c), at(vs, d)];
      const corners = [P[j0][i0], P[j0][i1], P[j1][i1], P[j1][i0]], n = F[Math.min(j0, F.length - 1)][Math.min(i0, F[0].length - 1)];
      return Object.assign(glass[g], { corners: corners.map((v) => v.toArray()), n: n.toArray() });
    });
  }

  mesh(material, { shadow = true } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    const n = new Int16Array((this.n.length / 3) * 4), free = (attribute) => attribute.onUpload(function () { this.array = n.subarray(0, 0); });
    for (let i = 0, j = 0; i < this.n.length; i += 3, j += 4) for (let q = 0; q < 3; q++) n[j + q] = Math.round(this.n[i + q] * 32767);
    g.setAttribute('normal', free(new THREE.BufferAttribute(n, 4, true)));
    g.setAttribute('aSt', free(new THREE.Float32BufferAttribute(this.st, 2)));
    g.setAttribute('aKind', free(new THREE.Float32BufferAttribute(this.k, 1)));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.castShadow = shadow; m.receiveShadow = true;
    return m;
  }
}

export const NOISE = `
  float kHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float kNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(kHash(i), kHash(i + vec2(1, 0)), f.x), mix(kHash(i + vec2(0, 1)), kHash(i + vec2(1, 1)), f.x), f.y);
  }
  // Line of width t metres at distance d, faded instead of aliasing when it is thinner than a pixel.
  float kLine(float d, float t, float w) { return clamp((t * 0.5 - d) / w + 0.5, 0.0, 1.0) * min(1.0, t / w); }`;

/** Standard material whose colour, roughness and normal come from `body`, written in GLSL over vSt (metres). */
export function kitMaterial(options, body, { defs = '', lit = '', uniforms: extra = {} } = {}) {
  const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...options });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uSnow = uniforms.uSnow; s.uniforms.uNight = uniforms.uNight; Object.assign(s.uniforms, extra);
    s.vertexShader = `attribute vec2 aSt; attribute float aKind; varying vec2 vSt; varying float vKind; varying vec3 vKp; varying vec3 vKn;\n${s.vertexShader}`
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSt = aSt; vKind = aKind; vKp = position; vKn = normal;');
    s.fragmentShader = `varying vec2 vSt; varying float vKind; varying vec3 vKp; varying vec3 vKn; uniform float uSnow, uNight;\n${NOISE}\n${defs}\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
        vec3 kCol = diffuse, kGlow = vec3(0.0); float kRough = roughness, kMetal = metalness; vec2 kTilt = vec2(0.0);
        vec2 kW = fwidth(vSt) + 1e-4;
        ${body}
        kCol = mix(kCol, vec3(0.86, 0.9, 0.95), uSnow * smoothstep(0.45, 0.8, vKn.y));
        kMetal *= 1.0 - uSnow * smoothstep(0.45, 0.8, vKn.y);
        diffuseColor.rgb = kCol;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kMetal;')
      .replace('#include <normal_fragment_maps>', `
        { // tangents of vSt in view space
          vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition); vec2 s0 = dFdx(vSt), s1 = dFdy(vSt);
          float det = s0.x * s1.y - s1.x * s0.y, sg = det < 0.0 ? -1.0 : 1.0;
          vec3 T = (q0 * s1.y - q1 * s0.y) * sg, B = (q1 * s0.x - q0 * s1.x) * sg;
          normal = normalize(normal - normalize(T + 1e-9) * kTilt.x - normalize(B + 1e-9) * kTilt.y);
        }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${lit}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += kGlow;');
  };
  mat.customProgramCacheKey = () => body + defs + lit;
  return mat;
}

/** Hand-fitted stainless sheets about 0.6 × 1.2 m: each lies at its own angle and bellies a little,
 *  which is what breaks up the reflections. kind 1 = the mirror-like sheets of the base. */
export const steelMaterial = () => kitMaterial({ color: 0xbfb8ac, metalness: 1, roughness: 0.3 }, `
  float course = vSt.y / 1.22, row = floor(course), strip = vSt.x / 0.61 + 0.37 * row + 0.2 * kHash(vec2(row, 3.0)), col = floor(strip);
  vec2 id = vec2(col, row) + floor(vKn.xz * 3.0), f = vec2(fract(strip), fract(course));
  float seen = 1.0 - smoothstep(0.12, 0.6, max(kW.x, kW.y)), r1 = kHash(id), r2 = kHash(id + 17.0), r3 = kHash(id + 41.0);
  float dx = min(f.x, 1.0 - f.x) * 0.61, dy = min(f.y, 1.0 - f.y) * 1.22;
  float seam = max(0.7 * kLine(dx, 0.014, kW.x), kLine(dy, 0.034, kW.y));
  // Weather: runs below the laps, paler and darker sheets.
  float runs = kNoise(vec2(vSt.x * 5.0, vSt.y * 0.35)) * smoothstep(0.35, 1.0, f.y);
  kCol *= (0.91 + 0.14 * mix(0.5, r1, seen)) * (1.0 - 0.13 * runs) * mix(vec3(1.0, 0.985, 0.955), vec3(0.97, 0.99, 1.0), r2);
  kCol *= (1.0 - 0.8 * seam) * (1.0 - 0.22 * seen * smoothstep(0.16, 0.0, dy));
  float polish = vKind;
  kRough = mix(0.24, 0.14, polish) + 0.1 * r3 + 0.12 * runs + 0.3 * seam;
  kMetal = 1.0 - 0.5 * seam;
  vec2 g = vec2(kNoise(vSt * vec2(1.7, 2.3) + id * 3.1), kNoise(vSt * vec2(2.1, 1.6) + id * 5.7 + 9.0)) - 0.5;
  kTilt = seen * (vec2(r2 - 0.5, r3 - 0.5) * vec2(0.06, 0.055) + (f - 0.5) * vec2(0.05, 0.1) + g * mix(0.07, 0.2, polish));`, { lit: `
  { // The scene's environment map holds only sky; steel at eye level mirrors lawns, trees and street too.
    vec3 rv = isOrthographic ? vec3(0, 0, -1) : -normalize(vViewPosition), rw = inverseTransformDirection(reflect(rv, normal), viewMatrix);
    float a = atan(rw.x, rw.z) * 7.0, land = 1.0 - smoothstep(-0.03, 0.16, rw.y - 0.13 * kNoise(vec2(a, vKp.y * 0.05)) - 0.05 * kNoise(vec2(a * 5.0, 2.0)));
    float lum = dot(reflectedLight.indirectSpecular, vec3(0.3, 0.59, 0.11));
    vec3 sky = mix(reflectedLight.indirectSpecular, vec3(lum) * vec3(1.02, 1.0, 0.97), 0.5);
    vec3 earth = lum * mix(vec3(0.34, 0.36, 0.27), vec3(0.52, 0.5, 0.45), smoothstep(-0.05, -0.4, rw.y));
    reflectedLight.indirectSpecular = mix(sky, earth, land * mix(0.66, 0.9, vKind));
  }` });

/** Point where three planes n·p = d meet; a plane is [nx, nz, ny, d]. */
export function meet(A, B, C) {
  const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const D = det(A, B, C), col = (i) => det(...[A, B, C].map((p) => p.slice(0, 3).map((v, k) => (k === i ? p[3] : v)))) / D;
  return [col(0), col(2), col(1)];
}

const clip = (poly, a, b, keep) => { // half-plane left (keep 1) or right (keep -1) of a→b
  const side = (p) => keep * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])), out = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], s = side(p), t = side(q);
    if (s >= -1e-9) out.push(p);
    if ((s > 1e-9 && t < -1e-9) || (s < -1e-9 && t > 1e-9)) { const k = s / (s - t); out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]); }
  });
  return out;
};
const area2 = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
const within = (p, poly) => { const w = Math.sign(area2(poly)); return poly.every((a, i) => { const b = poly[(i + 1) % poly.length]; return w * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) > 0; }); };

/** Convex stone facet with convex openings cut through it; the glass lies `deep` behind the stone.
 *  Everything is in scene points; `glass(points, normal)` receives each pane. */
export function cutFacet(skin, pts, holes, out, glass, { deep = 0.35, k = 0 } = {}) {
  const O = V(pts[0]), n = new THREE.Vector3();
  pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; n.x += (a[1] - b[1]) * (a[2] + b[2]); n.y += (a[2] - b[2]) * (a[0] + b[0]); n.z += (a[0] - b[0]) * (a[1] + b[1]); });
  n.normalize(); if (n.dot(V(out)) < 0) n.negate();
  const T = Math.abs(n.y) > 0.97 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(n.z, 0, -n.x).normalize(), B = n.clone().cross(T);
  const flat = (p) => { const d = V(p).sub(O); return [d.dot(T), d.dot(B)]; }, back = ([a, b], o = 0) => O.clone().addScaledVector(T, a).addScaledVector(B, b).addScaledVector(n, -o).toArray();
  const ccw = (p) => (area2(p) < 0 ? p.reverse() : p), outline = ccw(pts.map(flat));
  const cuts = holes.map((h) => { let p = ccw(h.map(flat)); outline.forEach((a, i) => { p = clip(p, a, outline[(i + 1) % outline.length], 1); }); return p; }).filter((p) => p.length > 2 && Math.abs(area2(p)) > 0.02);
  let cells = [outline];
  for (const h of cuts) {
    cells = cells.flatMap((cell) => {
      const parts = []; let rest = cell;
      h.forEach((a, i) => { const b = h[(i + 1) % h.length], o = clip(rest, a, b, -1); if (o.length > 2 && Math.abs(area2(o)) > 1e-3) parts.push(o); rest = clip(rest, a, b, 1); });
      return parts;
    });
  }
  const N = n.toArray();
  for (const c of cells) {
    for (let i = 1; i < c.length - 1; i++) skin.tri(...[c[0], c[i], c[i + 1]].map((q) => back(q)), N, N, N, c[0], c[i], c[i + 1], k);
    c.forEach((a, i) => { // reveal wherever the edge borders glass
      const b = c[(i + 1) % c.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.02) return;
      const m = [(a[0] + b[0]) / 2 + ((b[1] - a[1]) / L) * 0.03, (a[1] + b[1]) / 2 - ((b[0] - a[0]) / L) * 0.03];
      if (!cuts.some((h) => within(m, h))) return;
      const w = [b[1] - a[1], a[0] - b[0]];
      skin.poly([back(a), back(b), back(b, deep), back(a, deep)], T.clone().multiplyScalar(w[0]).addScaledVector(B, w[1]).toArray(), k);
    });
  }
  for (const h of cuts) glass(h.map((q) => back(q, deep)), N);
}

/** Sawn and flamed granite slabs with open joints, 1.5 × 0.75 m, laid in horizontal courses. */
export const graniteMaterial = () => kitMaterial({ color: 0x867266, roughness: 0.62, metalness: 0 }, `
  float row = floor(vSt.y / 0.76), sx = vSt.x / 1.52 + 0.5 * mod(row, 2.0); vec2 id = vec2(floor(sx), row) + floor(vKn.xz * 5.0), f = vec2(fract(sx), fract(vSt.y / 0.76));
  float seen = 1.0 - smoothstep(0.15, 0.8, max(kW.x, kW.y));
  float jx = min(f.x, 1.0 - f.x) * 1.52, jy = min(f.y, 1.0 - f.y) * 0.76, joint = max(kLine(jx, 0.014, kW.x), kLine(jy, 0.02, kW.y));
  float tone = kHash(id), grain = kNoise(vSt * 95.0) * 0.55 + kNoise(vSt * 230.0) * 0.45, cloud = kNoise(vSt * 0.45), fade = 1.0 - smoothstep(0.004, 0.02, max(kW.x, kW.y));
  kCol *= mix(1.0, 0.83 + 0.34 * tone, seen) * (0.92 + 0.16 * cloud) * mix(vec3(1.0), mix(vec3(1.05, 0.98, 0.95), vec3(0.95, 1.0, 1.03), kHash(id + 7.0)), seen);
  kCol *= mix(1.0, 0.62 + 0.76 * grain, fade);
  kCol *= 1.0 - 0.1 * kNoise(vec2(vSt.x * 2.6, vSt.y * 0.22)); // rain runs
  kCol *= 1.0 - 0.7 * joint;
  kRough = 0.5 + 0.25 * grain + 0.1 * tone;
  kTilt = seen * (vec2(kHash(id + 3.0), kHash(id + 9.0)) - 0.5) * 0.022;`);

/** Pre-patinated copper shingles: dark brown with violet and slate-blue sheets among them. */
export const copperMaterial = () => kitMaterial({ color: 0x4a3932, roughness: 0.42, metalness: 0.55 }, `
  float row = floor(vSt.y / 0.62), sx = vSt.x / 1.9 + kHash(vec2(row, 1.0)); vec2 id = vec2(floor(sx), row) + floor(vKn.xz * 5.0), f = vec2(fract(sx), fract(vSt.y / 0.62));
  float seen = 1.0 - smoothstep(0.12, 0.7, max(kW.x, kW.y)), t = kHash(id), u = kHash(id + 5.0);
  kCol = mix(kCol, mix(vec3(0.085, 0.05, 0.04), vec3(0.06, 0.055, 0.075), smoothstep(0.35, 0.95, u)), seen * 0.8) * (1.0 + seen * 0.5 * (t - 0.5));
  kCol *= 0.88 + 0.24 * kNoise(vSt * vec2(0.9, 0.35));
  float seam = max(kLine(min(f.x, 1.0 - f.x) * 1.9, 0.014, kW.x), kLine(min(f.y, 1.0 - f.y) * 0.62, 0.022, kW.y));
  kCol *= 1.0 - 0.75 * seam; kRough = 0.36 + 0.2 * t + 0.2 * seam;
  kTilt = seen * ((vec2(t, u) - 0.5) * 0.045 + (f - 0.5) * vec2(0.02, 0.05));`);
