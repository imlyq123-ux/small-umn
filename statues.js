import * as THREE from './vendor/three.module.js';
import { groundAt, topFloorAt } from './terrain.js';
import { quality } from './quality.js';
import { Model, coarsely, isCoarse, reduce, sides } from './scatter.js';

// The campus sculptures, each at its surveyed place and in three versions: full, plain, and one baked
// into the tiles of scatter.js for the distance and the map. Organic figures come from build_statues.py
// (statues.json + statues.bin.gz); welded, cut and built pieces are assembled here.

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const TAU = Math.PI * 2;

// --------------------------------------------------------------------------- materials

const NOISE = `
float hh(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float nn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hh(i), hh(i + vec3(1,0,0)), f.x), mix(hh(i + vec3(0,1,0)), hh(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hh(i + vec3(0,0,1)), hh(i + vec3(1,0,1)), f.x), mix(hh(i + vec3(0,1,1)), hh(i + vec3(1,1,1)), f.x), f.y), f.z); }
vec3 dn(vec3 p){ float a = nn(p); return vec3(nn(p + vec3(.12,0,0)) - a, nn(p + vec3(0,.12,0)) - a, nn(p + vec3(0,0,.12)) - a) / .12; }`;

// Per finish: how the surface colour varies, and the size and depth of its relief. mean: the average of that, for the far version.
const FINISH = {
  bronze: { bump: [22, 0.045], code: `
    float age = smoothstep(.45, 1.0, nn(vP * 2.6) * .40 + nn(vP * 9.) * .22 + (1. - vShade) * .70 + max(vN.y, 0.) * .12);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.075, .115, .095), age * .6);
    diffuseColor.rgb *= .82 + .36 * nn(vP * 34.);
    float worn = age;` , rough: 'roughnessFactor = mix(roughnessFactor, .72, worn);', metal: 'metalnessFactor *= 1. - worn * .55;' },
  polish: { bump: [9, 0.012], code: 'float worn = 0.;' },
  steel: { mean: 0.98, bump: [40, 0.035], code: 'diffuseColor.rgb *= .88 + .2 * nn(vP * vec3(5., 60., 5.)); float worn = nn(vP * 4.);', rough: 'roughnessFactor *= .8 + .45 * worn;' },
  granite: { mean: 0.96, bump: [26, 0.10], code: `
    float far = clamp(length(fwidth(vP)) * 55., 0., 1.);
    float g1 = nn(vP * 120.), g2 = nn(vP * 75. + 9.);
    diffuseColor.rgb *= mix(1. + (g1 - .5) * .85 - smoothstep(.70, .80, g2) * .55 + smoothstep(.72, .82, 1. - g2) * .35, .97, far);
    diffuseColor.rgb *= .88 + .24 * nn(vP * 1.7); float worn = 0.;` },
  gloss: { mean: 0.92, bump: [26, 0.0], code: `
    float far = clamp(length(fwidth(vP)) * 95., 0., 1.);
    float g1 = nn(vP * 230.), g2 = nn(vP * 150. + 9.);
    diffuseColor.rgb *= mix(1. + (g1 - .5) * .7 - smoothstep(.62, .78, g2) * .5, .92, far); float worn = 0.;` },
  stone: { mean: 1.01, bump: [7, 0.35], code: `
    diffuseColor.rgb *= .74 + .30 * nn(vP * 2.1) + .24 * nn(vP * 11.) ; float worn = 0.;` },
  concrete: { bump: [30, 0.07], code: `
    diffuseColor.rgb *= .84 + .20 * nn(vP * 1.3) + .12 * nn(vP * 38.); float worn = 0.;` },
  brick: { mean: 0.95, bump: [30, 0.06], code: `
    vec2 bq = abs(vN.y) > .6 ? vP.xz : vec2(abs(vN.x) > abs(vN.z) ? vP.z : vP.x, vP.y);
    vec2 bc = bq / vec2(.203, .0677); bc.x += .5 * mod(floor(bc.y), 2.);
    vec2 bf = fract(bc), bw = fwidth(bc);
    float joint = (1. - smoothstep(.0, .04 + bw.x, bf.x)) + (1. - smoothstep(.0, .13 + bw.y, bf.y));
    diffuseColor.rgb *= .72 + .5 * hh(vec3(floor(bc), 3.));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.36, .34, .31), clamp(joint, 0., 1.) * clamp(1.2 - bw.y, .12, 1.)); float worn = 0.;` },
  taconite: { mean: 0.93, bump: [9, 0.4], code: `
    float bed = vP.y * 11. + nn(vP * 1.3) * 5.; float k = nn(vec3(vP.x * 1.4, bed * 1.6, vP.z * 1.4)), rust = smoothstep(.68, .9, nn(vec3(vP.x * 2., bed * .8 + 7., vP.z * 2.)));
    diffuseColor.rgb = mix(diffuseColor.rgb * (.45 + 1.1 * k), vec3(.19, .085, .05), rust * .55);
    diffuseColor.rgb *= .72 + .5 * nn(vP * 21.); float worn = 0.;` },
  corten: { bump: [14, 0.22], code: `
    float k = nn(vP * 3.) * .6 + nn(vP * 17.) * .4; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.27, .098, .035), k); float worn = k;` },
  wood: { mean: 0.92, bump: [10, 0.22], code: `
    float ring = sin((length(vP.xz + .09 * nn(vP * 2.)) * 60. + nn(vP * vec3(6., 1.5, 6.)) * 5.));
    diffuseColor.rgb *= .80 + .12 * ring + .22 * nn(vP * vec3(60., 6., 60.)); float worn = 0.;` },
  crucible: { bump: [12, 0.12], code: `
    float inside = 1. - smoothstep(.3, .7, vShade);
    float k = nn(vP * 3.2) * .6 + nn(vP * 13.) * .4;
    vec3 verd = mix(vec3(.018, .135, .105), vec3(.045, .27, .20), k);
    float leaf = smoothstep(.70, .74, nn(vP * 2.3 + 4.)); verd = mix(verd, vec3(.22, .075, .03), leaf * .8);
    diffuseColor.rgb = mix(diffuseColor.rgb * (.7 + .6 * k), verd, inside); float worn = inside;`, metal: 'metalnessFactor *= 1. - .8 * worn;' },
  paint: { bump: [30, 0.0], code: 'float worn = 0.;' }
};

/** PBR material with procedural grain that needs no UVs. Reflections come from the scene's environment. `shade` geometry attribute = occlusion. */
export function finish(kind, color, roughness, metalness = 0, extra = {}) {
  const f = FINISH[kind];
  const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float shade; varying float vShade; varying vec3 vP; varying vec3 vN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvShade = shade; vP = position; vN = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vShade; varying vec3 vP; varying vec3 vN; uniform mat3 normalMatrix;${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${f.code}\n${kind === 'crucible' ? '' : 'diffuseColor.rgb *= mix(.34, 1., vShade);'}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${f.rough || ''}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${f.metal || ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${f.bump[1] ? `{
        float fade = 1. - smoothstep(.1, .6, length(fwidth(vP)) * ${f.bump[0].toFixed(1)});
        if (fade > 0.) { vec3 g = normalMatrix * dn(vP * ${f.bump[0].toFixed(1)}); normal = normalize(normal - ${f.bump[1].toFixed(3)} * fade * (g - normal * dot(g, normal))); }
      }` : ''}`);
  };
  m.customProgramCacheKey = () => `prop-${kind}`; m.userData.mean = f.mean ?? 1;
  return m;
}

// --------------------------------------------------------------------------- geometry kit

/** Collects parts per material and emits one mesh for each. */
export class Kit {
  constructor() { this.parts = new Map(); }
  add(material, geometry, matrix, shade = 1) {
    let p = this.parts.get(material);
    if (!p) this.parts.set(material, (p = { position: [], normal: [], shade: [], index: [] }));
    const base = p.position.length / 3, pos = geometry.attributes.position, nor = geometry.attributes.normal;
    const a = V(0, 0, 0), nm = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null, sh = geometry.attributes.shade;
    for (let i = 0; i < pos.count; i++) {
      a.fromBufferAttribute(pos, i); if (matrix) a.applyMatrix4(matrix); p.position.push(a.x, a.y, a.z);
      a.fromBufferAttribute(nor, i); if (nm) a.applyMatrix3(nm).normalize(); p.normal.push(a.x, a.y, a.z);
      p.shade.push(sh ? sh.getX(i) : shade);
    }
    if (geometry.index) for (let i = 0; i < geometry.index.count; i++) p.index.push(base + geometry.index.getX(i));
    else for (let i = 0; i < pos.count; i++) p.index.push(base + i);
    return this;
  }
  meshes(target) {
    for (const [material, p] of this.parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.position, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(p.normal, 3));
      g.setAttribute('shade', new THREE.Float32BufferAttribute(p.shade, 1));
      g.setIndex(p.index);
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, material);
      mesh.castShadow = mesh.receiveShadow = true; mesh.userData.kit = true;
      target.add(mesh);
    }
    return target;
  }
}

export const at = (x, y, z, ry = 0, rx = 0, rz = 0, s = 1) => new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), typeof s === 'number' ? V(s, s, s) : s);

/** Box whose edges are eased, so it catches a highlight like cut stone or welded plate. */
export function slab(w, h, d, bevel = 0.012, wTop = w, dTop = d) {
  if (isCoarse()) { // straight edges
    const g = new THREE.BoxGeometry(w, h, d), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const up = p.getY(i) > 0; p.setXYZ(i, p.getX(i) * (up ? wTop / w : 1), up ? h : 0, p.getZ(i) * (up ? dTop / d : 1)); }
    return g;
  }
  const position = [], index = [];
  const b = Math.min(bevel, h / 2, w / 2, d / 2);
  const ring = (y, x, z) => [[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]];
  const mid = (t) => [(w + (wTop - w) * t) / 2, (d + (dTop - d) * t) / 2];
  const quad = (a, c, e, f) => { const i = position.length / 3; position.push(...a, ...c, ...e, ...f); index.push(i, i + 1, i + 2, i, i + 2, i + 3); };
  const [x0, z0] = mid(0), [x1, z1] = mid(1);
  const rings = [ring(0, x0 - b, z0 - b), ring(b, x0, z0), ring(h - b, x1, z1), ring(h, x1 - b, z1 - b)];
  for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; quad(rings[r + 1][k], rings[r + 1][n], rings[r][n], rings[r][k]); }
  quad(rings[3][3], rings[3][2], rings[3][1], rings[3][0]);
  quad(rings[0][0], rings[0][1], rings[0][2], rings[0][3]); // underside: roofs and seats are seen from below
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setIndex(index); g.computeVertexNormals();
  return g;
}

/** Hewn block: a subdivided tapered box with uneven faces. */
function hewn(w0, w1, h, amp = 0.05, seed = 1, d0 = w0, d1 = w1) {
  const g = isCoarse() ? new THREE.BoxGeometry(1, 1, 1, 3, 4, 3) : new THREE.BoxGeometry(1, 1, 1, 16, 20, 16), p = g.attributes.position;
  const hash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 19.3) * 43758.5453; return s - Math.floor(s); };
  const cell = (x, y, z) => { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), f = x - i, g_ = y - j, h_ = z - k, m = (a, b, t) => a + (b - a) * t; const p_ = (a, b) => m(hash(i, a, b), hash(i + 1, a, b), f); return m(m(p_(j, k), p_(j + 1, k), g_), m(p_(j, k + 1), p_(j + 1, k + 1), g_), h_) * 2 - 1; };
  const n = (x, y, z) => cell(x * 4 + 9, y * 4, z * 4 + 9) + 0.6 * cell(x * 9, y * 9 + 3, z * 9);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), t = y + 0.5, w = w0 + (w1 - w0) * t, d = d0 + (d1 - d0) * t;
    const flat = Math.abs(y) > 0.499 ? 0.15 : 1, k = 1 + (n(x * 1.4, t * h * 0.7, z * 1.4) * amp * flat) / w;
    p.setXYZ(i, x * w * k, t * h, z * d * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Tube along [x, y, z] points; straight unless `curved`. */
export function tube(points, radius, around = 10, curved = false, steps = 0) {
  const pts = points.map((q) => V(...q));
  const curve = curved ? new THREE.CatmullRomCurve3(pts, false, 'centripetal') : pts.length === 2 ? new THREE.LineCurve3(...pts) : new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.02);
  const n = steps || (pts.length === 2 ? 1 : pts.length * 7);
  return new THREE.TubeGeometry(curve, isCoarse() ? Math.ceil(n / 2.5) : n, radius, sides(around, 4));
}

/** Turned profile [[radius, y], …]. */
export const lathe = (profile, around = 20) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-4), y)), sides(around, 7));
// three's round shapes, with fewer sides in the plain version
export const cylinder = (a, b, h, around, ...rest) => new THREE.CylinderGeometry(a, b, h, sides(around), ...rest);
export const sphere = (r, w, h, ...rest) => new THREE.SphereGeometry(r, sides(w, 6), sides(h, 4), ...rest);
export const ringTube = (R, r, a, b) => new THREE.TorusGeometry(R, r, sides(a, 3), sides(b, 10));
/** Cylinder or cone from a to b. */
export function rod(a, b, ra, rb = ra, around = 14, open = false) {
  const p = V(...a), q = V(...b), d = q.clone().sub(p), g = cylinder(rb, ra, d.length(), isCoarse() && ra < 0.03 ? 3 : around, 1, open);
  g.applyMatrix4(new THREE.Matrix4().compose(p.add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.normalize()), V(1, 1, 1)));
  return g;
}

export function shapeOf(points, holes = []) {
  const s = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  return s;
}
export function extrude(points, depth, bevel = 0, holes = []) {
  if (isCoarse()) bevel = 0;
  const g = new THREE.ExtrudeGeometry(shapeOf(points, holes), { depth: depth - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -(depth - bevel * 2) / 2);
  return g;
}

/** Lettering painted on a canvas. Lines are strings or [text, relative size]. */
export function textPlate(lines, w, h, { bg = null, fg = '#111', px = 160, font = 'Georgia, serif', weight = 600, align = 'center', pad = 0.08, draw } = {}) {
  if (isCoarse()) return null; // lettering belongs to the detailed version
  const c = document.createElement('canvas'); c.width = Math.min(2048, Math.round(w * px)); c.height = Math.min(2048, Math.round(h * px));
  const g = c.getContext('2d');
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); }
  draw?.(g, c.width, c.height);
  const rows = lines.map((l) => (Array.isArray(l) ? l : [l, 1])), total = rows.reduce((a, r) => a + r[1], 0);
  const inner = c.height * (1 - pad * 2), wide = c.width * (1 - pad * 2);
  let y = c.height * pad;
  g.fillStyle = fg; g.textAlign = align; g.textBaseline = 'middle';
  for (const [text, k] of rows) {
    const row = (inner * k) / total; let size = row * 0.86;
    g.font = `${weight} ${size}px ${font}`;
    const m = g.measureText(text).width; if (m > wide) { size *= wide / m; g.font = `${weight} ${size}px ${font}`; }
    g.fillText(text, align === 'center' ? c.width / 2 : c.width * pad, y + row / 2); y += row;
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
export function panel(texture, w, h, options = {}) {
  if (!texture) return new THREE.Object3D();
  const m = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6, transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...options });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
  mesh.receiveShadow = true;
  return mesh;
}
const place = (o, x, y, z, ry = 0, rx = 0) => { o.position.set(x, y, z); o.rotation.set(rx, ry, 0, 'YXZ'); return o; };

// --------------------------------------------------------------------------- finishes shared by the pieces

let M;
function palette() {
  return (M ||= {
    bronze: finish('bronze', 0x553e2b, 0.44, 0.85),
    old: finish('bronze', 0x2c231d, 0.42, 0.75),
    welded: finish('bronze', 0x84683a, 0.5, 0.9),
    dark: finish('polish', 0x7b756e, 0.17, 1),
    stainless: finish('steel', 0x9c9fa1, 0.28, 1),
    plates: finish('steel', 0x7f8283, 0.40, 1),
    aluminium: finish('steel', 0xa9abaa, 0.44, 1),
    painted: finish('steel', 0xb9bfc0, 0.5, 0.55),
    crucible: finish('crucible', 0x3e4c50, 0.6, 0.5, { side: THREE.DoubleSide }),
    corten: finish('corten', 0x7a3a1b, 0.9, 0.1),
    taconite: finish('taconite', 0x5b565c, 0.74, 0.08),
    mirror: finish('polish', 0xe8edf0, 0.03, 1),
    grey: finish('granite', 0x9a9893, 0.85),
    warm: finish('granite', 0xa89f92, 0.85),
    pink: finish('granite', 0xc09a8a, 0.8),
    red: finish('granite', 0x8c6257, 0.72),
    bluestone: finish('stone', 0x807d78, 0.92),
    maroon: finish('gloss', 0x4d1518, 0.3),
    umber: finish('gloss', 0x3f2620, 0.42),
    black: finish('gloss', 0x17181a, 0.1),
    limestone: finish('concrete', 0xc4b9a2, 0.9),
    kasota: finish('stone', 0xc9ad7c, 0.9),
    concrete: finish('concrete', 0xb3b0a8, 0.92),
    gravel: finish('stone', 0xb58f5c, 1),
    brick: finish('brick', 0x7d3f2f, 0.9),
    wood: finish('wood', 0x9a6b3c, 0.72),
    green: finish('paint', 0x23402f, 0.5),
    water: finish('polish', 0x3c5358, 0.05, 0.55)
  });
}

// --------------------------------------------------------------------------- the pieces
// Each builder fills a group whose origin is on the ground and whose front looks along +z.

const LIMESTONE_BASE = -0.6; // plinths continue below ground so slopes never show a gap

function figure(k, meshes, name, material, y, scale, ry = 0, x = 0, z = 0) { k.add(material, meshes[name], at(x, y, z, ry, 0, 0, scale)); }

const PIECES = {
  pillsbury(g, { meshes, ground }) {
    // French's bronze on a tapering granite pedestal, in the middle of a long granite bench with urns at its ends.
    const k = new Kit(), m = palette(), G = m.grey, W = 7.6, STEP = 0.16;
    for (let i = 0; i < 3; i++) k.add(G, slab(W * 2 + 1.5 - i * 0.9, 1.4 + STEP, 4.6 - i * 0.42, 0.012), at(0, i * STEP - 1.4, 0.95 - i * 0.21)); // steps
    const y = STEP * 3;
    for (const x of [-1, 1]) {
      const w = W - 0.8;
      k.add(G, slab(w, 1.12, 0.42, 0.02), at(x * (0.8 + w / 2), y, -0.45)).add(G, slab(w + 0.05, 0.12, 0.56, 0.03), at(x * (0.8 + w / 2), y + 1.10, -0.45)); // back and coping
      k.add(G, slab(w, 0.10, 0.52, 0.03), at(x * (0.8 + w / 2), y + 0.38, 0.02)).add(G, slab(w, 0.38, 0.36, 0.01), at(x * (0.8 + w / 2), y, -0.08), 0.8); // seat
      k.add(G, slab(0.42, 1.12, 1.5, 0.02), at(x * W, y, 0.12)).add(G, slab(0.92, 1.42, 0.92, 0.02, 0.86, 0.86), at(x * W, y, 1.12)).add(G, slab(1.06, 0.14, 1.06, 0.04), at(x * W, y + 1.42, 1.12)); // return and pier
      k.add(G, cylinder(0.27, 0.27, 0.05, 26), at(x * W, y + 0.80, 1.56, 0, Math.PI / 2)).add(G, slab(0.24, 0.34, 0.05, 0.02), at(x * W, y + 0.63, 1.59)); // cartouche
      k.add(G, lathe([[0, 0], [0.26, 0], [0.26, 0.05], [0.12, 0.10], [0.09, 0.20], [0.13, 0.24], [0.30, 0.36], [0.37, 0.52], [0.36, 0.66], [0.44, 0.72], [0.44, 0.77], [0.38, 0.77], [0.34, 0.60], [0, 0.42]], 32), at(x * W, y + 1.56, 1.12)); // urn
    }
    k.add(G, slab(1.75, 0.20, 1.75, 0.03), at(0, y, 0)).add(G, slab(1.55, 0.14, 1.55, 0.05, 1.42, 1.42), at(0, y + 0.20, 0)).add(G, slab(1.36, 1.42, 1.36, 0.015, 1.24, 1.24), at(0, y + 0.34, 0));
    k.add(G, slab(1.34, 0.10, 1.34, 0.04, 1.50, 1.50), at(0, y + 1.76, 0)).add(G, slab(1.60, 0.13, 1.60, 0.03), at(0, y + 1.86, 0));
    for (let i = 0; i < 4; i++) k.add(m.old, slab(1.22 - i * 0.07, 0.035, 1.22 - i * 0.07, 0.008), at(0, y + 1.99 + i * 0.035, 0)); // bronze plinth
    figure(k, meshes, 'pillsbury', m.old, y + 2.13 + 0.085, 1.36);
    k.meshes(g);
    g.add(place(panel(textPlate(['JOHN SARGENT PILLSBURY', ['BORN SUTTON NEW HAMPSHIRE', 0.5]], 1.12, 0.30, { fg: '#4a4744', px: 420 }), 1.12, 0.30), 0, y + 1.42, 0.652, 0, -0.042));
    void ground;
  },

  hiker(g, { meshes }) {
    const k = new Kit(), m = palette();
    k.add(m.grey, hewn(1.95, 1.85, 0.95, 0.05, 2), at(0, LIMESTONE_BASE, 0)).add(m.grey, hewn(1.55, 1.12, 1.5, 0.075, 5), at(0, 0.34, 0));
    figure(k, meshes, 'hiker', m.bronze, 1.83 + 0.09, 1.45);
    k.add(m.bronze, slab(0.72, 0.56, 0.05, 0.012), at(0, 1.03, 0.690, 0, -0.14));
    k.meshes(g);
    g.add(place(panel(textPlate(['ERECTED·IN·HONOR·OF·THE', 'STUDENTS·OF·THE·UNIVERSITY', 'OF·MINNESOTA·WHO·SERVED', 'THEIR·COUNTRY·IN·THE·WAR', 'WITH·SPAIN·1898-9'], 0.64, 0.48, { fg: '#d8b878', px: 640 }), 0.64, 0.48), 0, 1.305, 0.681, 0, -0.14));
  },

  goldy(g, { meshes }) {
    const k = new Kit(), m = palette();
    k.add(m.concrete, slab(3.5, 0.82, 1.5, 0.03), at(-0.55, LIMESTONE_BASE, 0));
    const half = [[0.10, 0.10], [0.42, 0.62], [0.50, 0.20], [0.40, 0.20], [0.40, 0], [1.06, 0], [1.06, 0.20], [0.97, 0.20], [0.80, 0.80], [0.86, 0.80], [0.86, 1], [0.36, 1], [0, 0.44]];
    const outline = [...half, ...half.slice(0, -1).reverse().map(([x, y]) => [-x, y])].map(([x, y]) => [x * 1.0, y * 1.06]);
    k.add(m.maroon, extrude(outline, 0.40, 0.012), at(-1.22, 0.22, 0));
    figure(k, meshes, 'goldy', m.bronze, 0.22, 1.02, 0, 0, 0);
    k.meshes(g);
  },

  goldyWood(g, { meshes }) { // OpenStreetMap says only "wood"; no picture found, so the pose is a guess
    const k = new Kit(), m = palette();
    figure(k, meshes, 'goldyWood', m.wood, 0.18, 1.12);
    k.add(m.concrete, cylinder(0.62, 0.62, 0.6, 28), at(0, -0.26, 0));
    k.meshes(g);
  },

  quixote(g, { meshes }) { // only its name and place are recorded; the figure is a guess
    const k = new Kit(), m = palette();
    k.add(m.limestone, slab(0.95, 1.1, 0.85, 0.02), at(0, LIMESTONE_BASE, 0));
    figure(k, meshes, 'quixote', m.welded, 0.54, 0.98);
    k.meshes(g);
  },

  david(g, { meshes }) {
    const k = new Kit(), m = palette();
    k.add(m.grey, lathe([[0, LIMESTONE_BASE], [1.0, LIMESTONE_BASE], [1.0, 0.41], [0.985, 0.43], [0, 0.43]], 56));
    figure(k, meshes, 'cragg', m.dark, 0.43, 1);
    k.meshes(g);
  },

  spannungsfeld(g, { data, who }) {
    const k = new Kit(), m = palette(), plates = data.slabs[who], T = 0.011;
    k.add(m.umber, slab(2.35, 1.15, 2.75, 0.015), at(0, LIMESTONE_BASE, 0)).add(m.plates, slab(1.75, 0.03, 2.10, 0.006), at(0, 0.55, 0));
    for (const x of [-0.8, 0.8]) for (const z of [-0.97, 0.97]) k.add(m.plates, cylinder(0.03, 0.03, 0.03, 10), at(x, 0.59, z));
    const inside = (ring, a, b) => { let hit = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [p, q] = ring[i], [r, s] = ring[j]; if ((q > b) !== (s > b) && a < ((r - p) * (b - q)) / (s - q) + p) hit = !hit; } return hit; };
    plates.forEach((plate, i) => { // neighbours shade one another: only the outermost plates see the whole sky
      const deep = 0.35 + 0.45 * Math.abs(i / (plates.length - 1) - 0.5) * 2;
      const few = (ring) => (isCoarse() && ring.length > 24 ? ring.filter((_, k) => k % 3 === 0) : ring);
      for (const [outer, ...holes] of plate.parts.map((p) => (isCoarse() ? [few(p[0])] : p))) {
        const e = new THREE.ExtrudeGeometry(shapeOf(outer, holes), { depth: T, bevelEnabled: false });
        // Shape x is the figure's front–back axis, so turn each plate edge-on to the viewer in front.
        k.add(m.plates, e, new THREE.Matrix4().makeBasis(V(0, 0, 1), V(0, 1, 0), V(-1, 0, 0)).setPosition(plate.x + T / 2, 0.58, 0), deep);
      }
      const next = plates[i + 1]; if (!next || isCoarse()) return; // pins hold neighbouring plates apart
      for (let y = 0.09 + (i % 3) * 0.05; y < 3; y += 0.17) for (let z = -0.82 + ((i * 7) % 5) * 0.03; z < 0.95; z += 0.19) {
        if (plate.parts.some((p) => inside(p[0], z, y)) && next.parts.some((p) => inside(p[0], z, y))) k.add(m.plates, slab(next.x - plate.x, 0.012, 0.012, 0.001), at((plate.x + next.x) / 2, 0.574 + y, z));
      }
    });
    k.meshes(g);
  },

  platonic(g) {
    const k = new Kit(), m = palette(), S = m.stainless;
    for (const x of [-1, 1]) {
      k.add(m.limestone, slab(0.86, 2.75, 0.72, 0.05, 0.80, 0.66), at(x * 1.05, LIMESTONE_BASE, 0));
      const foot = [x * 1.02, 2.13, 0], knee = [x * 0.62, 3.75, 0], hip = [x * 0.06, 5.35, 0];
      k.add(S, rod(foot, knee, 0.15, 0.27, 24)).add(S, rod(knee, hip, 0.27, 0.10, 24)).add(S, sphere(0.27, 20, 12), at(...knee));
      k.add(S, slab(0.36, 0.07, 0.62, 0.02), at(x * 1.02, 2.13, 0.08));
      const sh = [x * 0.72, 7.62, 0], hd = [x * 2.42, 9.0, 0];
      k.add(S, rod(sh, hd, 0.25, 0.075, 22)).add(S, sphere(0.25, 20, 12), at(...sh)).add(S, sphere(0.095, 14, 10), at(...hd));
    }
    k.add(S, cylinder(0.98, 0.11, 2.55, 40), at(0, 6.55, 0, 0, 0, 0, V(1, 1, 0.52)));
    k.add(S, cylinder(0.44, 0.98, 0.16, 40), at(0, 7.90, 0, 0, 0, 0, V(1, 1, 0.56))).add(S, cylinder(0.60, 0.36, 0.10, 40), at(0, 8.02, 0));
    k.add(S, sphere(0.40, 32, 20), at(0, 8.36, 0));
    const arc = []; for (let i = 0; i <= 12; i++) { const t = i / 6 - 1; arc.push([t * 2.72, 9.72 - 0.86 * t * t, 0]); }
    k.add(S, tube(arc, 0.055, 12, true, 40));
    k.meshes(g);
    // The plaza is inlaid with Leonardo's circle.
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 2.75, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x6d6963, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    ring.position.y = 0.012; ring.receiveShadow = true; g.add(ring);
  },

  rokker(g, { ground }) {
    // Two straight pipes, each the chord of a half-ring that rocks on the ground. Ends measured in the LiDAR.
    const k = new Kit(), m = palette(), R = 0.33;
    const rocker = (a, b, radius = R) => {
      const p = V(...a), q = V(...b), c = p.clone().add(q).multiplyScalar(0.5), u = q.clone().sub(p), r = u.length() / 2; u.normalize();
      const down = V(0, -1, 0).addScaledVector(u, u.y).normalize(), arc = [];
      for (let i = 0; i <= 22; i++) { const t = (i / 22) * Math.PI; arc.push(c.clone().addScaledVector(u, Math.cos(t) * r).addScaledVector(down, Math.sin(t) * r)); }
      k.add(m.painted, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arc), sides(60), radius, sides(22)));
      const e = u.clone().multiplyScalar(radius * 1.6);
      k.add(m.painted, rod(p.clone().sub(e).toArray(), q.clone().add(e).toArray(), radius, radius, 22));
    };
    rocker([-3.0, 4.42, -2.4], [1.7, 2.62, 3.2]); rocker([0.5, 3.42, -4.4], [3.75, 1.78, 0.8]);
    // The third ring leans between them.
    const arc = []; for (let i = 0; i <= 18; i++) { const t = (i / 18) * Math.PI; arc.push([0.62 - 0.35 * Math.cos(t), 0.2 + 2.75 * Math.sin(t), -0.3 - 3.05 * Math.cos(t)]); }
    k.add(m.painted, tube(arc, R, 22, true, 50));
    for (const [x, z] of [[-0.6, 0.4], [2.1, -1.8], [0.27, -3.35], [0.97, 2.75]]) k.add(m.concrete, cylinder(0.5, 0.5, 0.7, 24), at(x, ground(x, z) - 0.27, z));
    k.meshes(g);
  },

  molecule(g, { ground }) {
    const k = new Kit(), m = palette(), col = { R: 0x9c2b3a, T: 0x4aa99a, P: 0xdba988, C: 0xe0c49a, G: 0xb9c98a };
    const mats = {}; for (const c in col) mats[c] = finish('paint', col[c], 0.38, 0, { flatShading: true });
    const strut = finish('paint', 0x4b4d50, 0.45, 0.4);
    const N = { a0: 'R -2.6 0.4 -4.2 1.18', a1: 'C -2.4 3.35 -4.0 1.22', a2: 'G -1.6 5.05 -3.6 .68', a3: 'T -3.5 5.5 -4.3 .66', a4: 'R -1.6 6.75 -3.4 .50', a5: 'T -.4 6.55 -3.1 .84', b1: 'G 1.3 7.15 -2.8 .34', b2: 'R 2.6 7.4 -2.6 .74', b3: 'T 4.0 6.7 -2.7 .30', b4: 'P 5.4 6.0 -3.4 .50', b5: 'T 5.4 4.6 -4.0 .82', b6: 'G 6.9 5.5 -5.0 .30', b7: 'R 6.2 3.0 -5.0 .78', c0: 'G 6.9 0.2 -6.0 .82', d1: 'P 2.5 5.75 -2.0 .36', d2: 'G 2.0 4.1 -1.2 .68', d3: 'R 2.5 3.05 -1.0 .28', d4: 'P 3.1 2.35 -1.4 .70', d5: 'R 4.3 3.45 -2.6 .50', d6: 'T 1.4 2.5 -.6 .38', e0: 'T 1.0 0.2 -.2 .80' };
    const at_ = {};
    for (const id in N) {
      const [c, ...v] = N[id].split(' '), [x, y, z, r] = v.map(Number), foot = id.endsWith('0'), y0 = foot ? ground(x, z) + 0.42 : y; at_[id] = [x, y0, z];
      k.add(mats[c], sphere(r, 14, foot ? 6 : 11, 0, TAU, 0, foot ? Math.PI / 2 : Math.PI).toNonIndexed(), at(x, y0, z, id.charCodeAt(1)));
      if (foot) k.add(m.concrete, cylinder(r * 1.06, r * 1.06, 1.2, 32), at(x, y0 - 0.6, z));
    }
    for (const e of 'a0-a1 a1-a2 a2-a3 a2-a4 a4-a5 a5-b1 b1-b2 b2-b3 b3-b4 b4-b5 b5-b6 b5-b7 b7-c0 b3-d1 d1-d2 d2-d3 d3-d4 d4-d5 d5-b5 d3-d6 d6-e0 a5-d2'.split(' ')) { const [p, q] = e.split('-'); k.add(strut, rod(at_[p], at_[q], 0.11, 0.11, 10, true)); }
    k.meshes(g);
  },

  crucible(g, { meshes }) {
    const k = new Kit(), m = palette(), R = 2.1;
    figure(k, meshes, 'crucible', m.crucible, 0.02, 1);
    for (let r = 0; r < 6; r++) for (let i = 0; i < 12; i++) for (const s of [-0.045, 0.045]) { // riveted seams
      const a = (r / 6) * TAU + s, f = 0.35 + i * 0.082, rr = R + 0.004;
      if (f < 1.2) k.add(m.plates, sphere(0.020, 6, 4), at(rr * Math.sin(f) * Math.cos(a), (R - rr * Math.cos(f)) * 0.93 + 0.12, rr * Math.sin(f) * Math.sin(a)));
    }
    for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + 0.5; k.add(m.plates, slab(0.12, 0.55, 0.3, 0.01), at(Math.cos(a) * 1.0, -0.12, Math.sin(a) * 1.0, -a)); }
    k.meshes(g);
  },

  adjacent(g, { meshes, data, ground }) {
    const k = new Kit(), m = palette();
    for (const line of data.rods) {
      const pts = line.map(([x, y, z]) => [x, y === 0 ? ground(x, z) - 0.2 : y, z]);
      k.add(m.stainless, tube(pts, 0.062, 10, false, pts.length * 5));
      for (const p of pts.slice(1, -1)) k.add(m.stainless, sphere(0.068, 8, 6), at(...p));
    }
    for (const [x, z, r, s] of [[-5.2, 2.6, 0.5, 1.1], [5.4, 3.2, -0.7, 1.25], [3.8, -4.6, 1.9, 0.9]]) figure(k, meshes, 'corten', m.corten, ground(x, z) - 0.05, s, r, x, z);
    k.meshes(g);
  },

  mirrors(g, { meshes, ground }) {
    // Andrea Stanislav, 2007: taconite boulders set straight on the lawn, one of them cut and faced with a mirror.
    // Places read off the aerial; which of the four is the mirror is a guess.
    const k = new Kit(), m = palette();
    for (const [name, x, z, r, s] of [['rock0', -3.0, 3.1, 0.5, 0.95], ['rock1', 0.5, 1.8, 2.3, 0.85], ['rock2', -3.0, -1.1, 3.9, 0.95], ['mirror', 3.4, -1.4, -0.75, 0.98]]) figure(k, meshes, name, m.taconite, ground(x, z) - 0.05, s, r, x, z);
    // The polished plate follows the ragged outline of the cut, a little inside it.
    const cut = (meshes.exact ?? meshes).mirror.attributes, face = [], flat = 0.14;
    for (let y = 0.06; y < 2.4; y += 0.09) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < cut.position.count; i++) if (Math.abs(cut.position.getY(i) - y) < 0.07 && Math.abs(cut.position.getZ(i) - flat) < 0.012) { lo = Math.min(lo, cut.position.getX(i)); hi = Math.max(hi, cut.position.getX(i)); }
      if (hi - lo > 0.2) face.push([lo + 0.02, hi - 0.02, y]);
    }
    if (face.length > 2) k.add(m.mirror, new THREE.ShapeGeometry(shapeOf([...face.map(([, x, y]) => [x, y]), ...face.map(([x, , y]) => [x, y]).reverse()])), at(3.4, ground(3.4, -1.4) - 0.05, -1.4, -0.75, 0, 0, 0.98).multiply(at(0, 0, flat + 0.012)));
    k.meshes(g);
  },

  ribs(g, { meshes, ground }) {
    const k = new Kit(), m = palette();
    figure(k, meshes, 'flame', m.pink, -0.08, 1.05);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.35, r = 3.9 + 0.5 * Math.sin(i * 2.6), x = Math.cos(a) * r, z = Math.sin(a) * r;
      figure(k, meshes, `stone${i % 4}`, i % 3 === 1 ? m.warm : m.bluestone, ground(x, z) - 0.1, 0.92 + 0.16 * ((i * 5) % 3) / 2, a * 2.3, x, z);
    }
    k.meshes(g);
  },

  steppedTower(g) {
    // Sixty feet of red granite set diagonally to the walk; 2.9 m square at the foot, 1.6 m at the top (LiDAR).
    const k = new Kit(), m = palette(), H = 18.7, steps = 26, h = H / steps;
    k.add(m.red, slab(3.5, 0.75, 3.5, 0.03), at(0, LIMESTONE_BASE, 0));
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1), w = 2.9 - 1.3 * t, y = 0.15 + i * h, notch = w * (0.40 - 0.16 * t), arm = (w - notch) / 2;
      for (const x of [-1, 1]) for (const z of [-1, 1]) k.add(m.red, slab(arm, h - 0.014, arm, 0.018), at((x * (w - arm)) / 2, y, (z * (w - arm)) / 2)); // corner piers
      k.add(m.red, slab(w - 0.36, h - 0.004, w - 0.36, 0.01), at(0, y, 0), 0.72);
      if (i % 2 === 0) for (let q = 0; q < 4; q++) k.add(m.red, slab(notch * 0.62, h * 0.5, 0.18, 0.012), at(Math.sin((q * Math.PI) / 2) * (w / 2 - 0.14), y, Math.cos((q * Math.PI) / 2) * (w / 2 - 0.14), (q * Math.PI) / 2));
    }
    k.meshes(g);
  },

  dialogue(g, { who, night, baked }) {
    const k = new Kit(), m = palette(), H = who === 'key' ? 5.5 : 4.27, D = 0.56, f = who === 'key' ? 1 : -1;
    const profile = [[0.20, 0], [0.20, 0.17], [0.245, 0.235], [0.34, 0.255], [0.378, 0.305], [0.358, 0.362], [0.390, 0.392], [0.372, 0.418], [0.394, 0.442], [0.372, 0.472], [0.432, 0.502], [0.362, 0.606], [0.374, 0.645], [0.386, 0.72], [0.352, 0.835], [0.27, 0.925], [0.15, 0.982], [0, 1], [-0.16, 0.978], [-0.30, 0.915], [-0.40, 0.81], [-0.45, 0.68], [-0.442, 0.55], [-0.395, 0.43], [-0.345, 0.32], [-0.335, 0.22], [-0.365, 0.11], [-0.43, 0]];
    let opening;
    if (who === 'key') { opening = [[-0.115, 0]]; for (let i = 0; i <= 26; i++) { const a = -Math.PI / 2 - 0.42 - (i / 26) * (TAU - 0.84); opening.push([-0.045 + Math.cos(a) * 0.150, 0.615 + Math.sin(a) * 0.150]); } opening.push([0.025, 0]); }
    else opening = [[-0.20, 0], [-0.215, 0.14], [-0.20, 0.27], [-0.13, 0.38], [-0.09, 0.47], [-0.085, 0.58], [-0.03, 0.50], [0.02, 0.41], [0.075, 0.30], [0.09, 0.18], [0.07, 0.08], [0.05, 0]];
    const smooth = new THREE.CatmullRomCurve3(profile.map(([x, y]) => V(x, y, 0)), false, 'centripetal').getPoints(110).map((p) => [p.x, Math.max(0, p.y)]);
    const outline = [...smooth, ...opening].map(([x, y]) => [x * H * f, y * H]);
    if (who === 'key') {
      k.add(m.aluminium, extrude(outline, D, 0.02));
      for (let i = 0; i < 15; i++) { // folded seams radiate from the keyhole
        const a = -0.35 + (i / 14) * 4.0, c = [-0.045 * H * f, 0.615 * H], r0 = 0.152 * H; let r1 = r0;
        const hit = (r) => { const px = c[0] + Math.cos(a) * r * f, py = c[1] + Math.sin(a) * r; let h = false; for (let p = 0, q = outline.length - 1; p < outline.length; q = p++) { const [x1, y1] = outline[p], [x2, y2] = outline[q]; if ((y1 > py) !== (y2 > py) && px < ((x2 - x1) * (py - y1)) / (y2 - y1) + x1) h = !h; } return h; };
        while (r1 < 3.2 && hit(r1 + 0.05)) r1 += 0.05;
        if (r1 - r0 > 0.1) for (const z of [-1, 1]) k.add(m.aluminium, rod([c[0] + Math.cos(a) * r0 * f, c[1] + Math.sin(a) * r0, (z * D) / 2], [c[0] + Math.cos(a) * r1 * f, c[1] + Math.sin(a) * r1, (z * D) / 2], 0.022, 0.022, 6));
      }
    } else {
      // Two leaf-pierced plates joined by a solid edge.
      if (baked) for (const z of [-D / 2, D / 2]) k.add(finish('paint', 0x6d6f6e, 0.45, 0.8, { side: THREE.DoubleSide }), new THREE.ShapeGeometry(shapeOf(outline)), at(0, 0, z));
      const c = document.createElement('canvas'); c.width = c.height = 1024; const q = c.getContext('2d'); q.fillStyle = '#fff'; q.fillRect(0, 0, 1024, 1024); q.fillStyle = '#000';
      let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
      for (let y = 0; y < 1024; y += 64) for (let x = 0; x < 1024; x += 78) { q.save(); q.translate(x + ((y / 64) % 2) * 39 + rnd() * 16, y + rnd() * 14); q.rotate(rnd() * TAU); q.beginPath(); const L = 28 + rnd() * 15, W = 15 + rnd() * 12; q.moveTo(-L, 0); q.bezierCurveTo(-L * 0.4, -W, L * 0.5, -W * 1.2, L, 0); q.bezierCurveTo(L * 0.3, W * 0.5, -L * 0.3, W, -L, 0); q.fill(); q.restore(); }
      const alpha = new THREE.CanvasTexture(c); alpha.wrapS = alpha.wrapT = THREE.RepeatWrapping; alpha.repeat.set(1 / 4.3, 1 / 4.3); alpha.anisotropy = 8;
      const face = new THREE.MeshStandardMaterial({ color: 0xa9abaa, metalness: 1, roughness: 0.42, alphaMap: alpha, alphaTest: 0.5, side: THREE.DoubleSide });
      const sheet = new THREE.ShapeGeometry(shapeOf(outline));
      for (const z of [-D / 2, D / 2]) { const p = new THREE.Mesh(sheet, face); p.position.z = z; p.castShadow = p.receiveShadow = true; g.add(p); }
      for (let i = 0; i < outline.length; i++) { const a = outline[i], b = outline[(i + 1) % outline.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (a[1] > 0 || b[1] > 0) k.add(m.aluminium, new THREE.BoxGeometry(L + 0.03, 0.05, D), at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0, 0, 0, Math.atan2(b[1] - a[1], b[0] - a[0]))); }
    }
    k.add(m.concrete, slab(H * 0.92, 0.65, 0.95, 0.02), at(-0.05 * H * f, LIMESTONE_BASE - 0.02, 0));
    k.meshes(g);
// Green lighting at dusk.
    night.push((n) => { for (const mesh of g.children) if (mesh.material?.emissive) { mesh.material.emissive.setHex(0x3f7a4c); mesh.material.emissiveIntensity = mesh.material === m.concrete ? 0 : n * 0.025; } });
  },

  skyMarker(g, { text, baked }) {
    // 18 ft glass markers in Kasota limestone (Tribal Nations Plaza, 2009).
    const k = new Kit(), m = palette();
    k.add(m.kasota, slab(2.3, 1.0, 1.0, 0.03), at(0, LIMESTONE_BASE, 0)).add(m.kasota, hewn(0.62, 0.50, 5.1, 0.02, 3, 0.62, 0.50), at(-0.80, 0.38, 0));
    for (const y of [0.55, 2.6, 4.9]) k.add(m.stainless, slab(1.62, 0.07, 0.09, 0.01), at(0.27, y, 0));
    k.add(m.stainless, slab(0.07, 5.0, 0.09, 0.01), at(1.07, 0.4, 0));
    if (baked) [[0x4a3b2c, 1.6], [0x8d8f62, 0.6], [0xc4c0a2, 1.1], [0x93b6bd, 1.45]].reduce((y, [c, h]) => { k.add(finish('paint', c, 0.12), slab(1.52, h, 0.03), at(0.28, y, 0)); return y + h; }, 0.58); // the glass picture
    k.meshes(g);
    const art = textPlate([['', 5], ['', 2], [text, 0.75], ['', 0.6]], 1.5, 4.7, {
      px: 200, fg: '#ffffff', font: 'Helvetica, Arial, sans-serif', bg: '#2f5a6b', draw(q, w, h) {
        const s = q.createLinearGradient(0, 0, 0, h); s.addColorStop(0, '#87b7c9'); s.addColorStop(0.45, '#d9c9a0'); s.addColorStop(0.62, '#7c8b57'); s.addColorStop(1, '#3a2a24'); q.fillStyle = s; q.fillRect(0, 0, w, h);
        q.fillStyle = 'rgba(30,60,50,.55)'; for (let i = 0; i < 26; i++) { const x = (i * 71) % w, t = h * 0.62, r = 18 + ((i * 37) % 40); q.beginPath(); q.moveTo(x - r * 0.4, t); q.lineTo(x, t - r * 2.4); q.lineTo(x + r * 0.4, t); q.fill(); }
      }
    });
    const glass = new THREE.MeshStandardMaterial({ map: art, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.93, side: THREE.DoubleSide });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(1.52, 4.75, 0.03), glass); pane.position.set(0.28, 2.95, 0); g.add(pane);
  },

  moroni(g, { meshes, i }) {
    // Sixth Avenue Stroll (Aldo Moroni, 2004): bronze models of neighbourhood buildings on columns.
    const k = new Kit(), m = palette(), B = m.bronze, y = 1.42;
    k.add(m.concrete, slab(0.72, 0.85, 0.72, 0.03), at(0, LIMESTONE_BASE, 0)).add(m.limestone, slab(0.52, 1.02, 0.52, 0.02, 0.48, 0.48), at(0, 0.25, 0)).add(m.limestone, slab(0.66, 0.13, 0.66, 0.03), at(0, 1.27, 0));
    k.add(B, slab(0.56, 0.05, 0.56, 0.01), at(0, y - 0.02, 0)).add(B, slab(0.34, 0.24, 0.02, 0.005), at(0, 0.82, 0.258));
    const roof = (w, d, h, X, Y, Z, r = 0) => k.add(B, extrude([[-w / 2, 0], [w / 2, 0], [0, h]], d), at(X, Y, Z, r));
    const windows = (w, h, cols, rows, X, Y, Z, r = 0) => { for (let c = 0; c < cols; c++) for (let q = 0; q < rows; q++) { const u = ((c + 0.5) / cols - 0.5) * w, o = at(X, Y, Z, r).multiply(at(u, ((q + 0.35) / rows) * h, 0)); k.add(B, slab((w / cols) * 0.45, (h / rows) * 0.5, 0.014, 0.002), o, 0.25); } };
    const block = (w, h, d, X, Z, cols, rows) => { k.add(B, slab(w, h, d, 0.004), at(X, y, Z)); windows(w, h, cols, rows, X, y, Z + d / 2); windows(d, h, 2, rows, X + w / 2, y, Z, Math.PI / 2); windows(d, h, 2, rows, X - w / 2, y, Z, -Math.PI / 2); };
    switch (i % 5) {
      case 0: block(0.34, 0.24, 0.30, 0, 0, 3, 2); roof(0.40, 0.34, 0.17, 0, y + 0.24, 0); roof(0.20, 0.20, 0.12, 0.05, y + 0.22, 0.12); k.add(B, slab(0.05, 0.16, 0.05, 0.003), at(-0.10, y + 0.30, -0.05)); k.add(B, slab(0.36, 0.10, 0.07, 0.004), at(0, y, 0.18)); break;
      case 1: block(0.24, 0.22, 0.40, -0.04, 0, 2, 1); roof(0.28, 0.42, 0.18, -0.04, y + 0.22, 0); block(0.13, 0.42, 0.13, 0.15, 0.14, 1, 3); k.add(B, new THREE.ConeGeometry(0.10, 0.26, 4), at(0.15, y + 0.55, 0.14, Math.PI / 4)); break;
      case 2: for (const x of [-0.16, 0, 0.16]) k.add(B, cylinder(0.075, 0.08, 0.44, 18), at(x, y + 0.22, -0.04)); k.add(B, slab(0.46, 0.09, 0.14, 0.004), at(0, y + 0.44, -0.04)); block(0.28, 0.20, 0.18, 0, 0.14, 4, 2); break;
      case 3: block(0.44, 0.30, 0.32, 0, 0, 5, 3); k.add(B, slab(0.48, 0.035, 0.36, 0.006), at(0, y + 0.30, 0)); block(0.10, 0.38, 0.06, -0.12, 0.17, 1, 3); block(0.10, 0.38, 0.06, 0.12, 0.17, 1, 3); break;
      default: block(0.40, 0.16, 0.24, 0, 0.04, 5, 1); roof(0.28, 0.42, 0.10, 0, y + 0.16, 0.04, Math.PI / 2); k.add(B, cylinder(0.028, 0.040, 0.46, 12), at(0.15, y + 0.23, -0.15)); for (let q = 0; q < 5; q++) k.add(B, rod([-0.24, y + 0.02 + q * 0.022, 0.23 - q * 0.011], [0.18, y + 0.02 + q * 0.022, 0.23 - q * 0.011], 0.014, 0.014, 7));
    }
    k.meshes(g);
    g.add(place(panel(textPlate(['SIXTH AVENUE', 'STROLL'], 0.3, 0.2, { fg: '#caa566', px: 500 }), 0.3, 0.2), 0, 0.94, 0.270));
  },

  humphrey(g, { ground }) {
    // Low brick walls enclose a square under the trees, with green slat benches (Armajani, 1987).
    const k = new Kit(), m = palette(), A = 9.6;
    for (let q = 0; q < 4; q++) for (const s of [-1, 1]) {
      const r = (q * Math.PI) / 2, x = s * (A - 2.9), turn = at(0, 0, 0, r), p = V(x, 0, A).applyMatrix4(turn), y = Math.min(ground(p.x, p.z), ground(p.x * 0.8, p.z * 0.8));
      k.add(m.brick, slab(5.6, 1.35, 0.42, 0.008), turn.clone().multiply(at(x, y - 0.6, A)));
      k.add(m.limestone, slab(5.7, 0.09, 0.50, 0.012), turn.clone().multiply(at(x, y + 0.75, A)));
      const b = turn.clone().multiply(at(x, ground(p.x * 0.93, p.z * 0.93), A - 0.62));
      for (let i = 0; i < 4; i++) k.add(m.green, slab(3.2, 0.035, 0.09, 0.006), b.clone().multiply(at(0, 0.43, -0.15 + i * 0.105)));
      for (let i = 0; i < 3; i++) k.add(m.green, slab(3.2, 0.10, 0.03, 0.006), b.clone().multiply(at(0, 0.56 + i * 0.13, 0.25 + i * 0.018, 0, 0.12)));
      for (const e of [-1.45, 0, 1.45]) k.add(m.green, slab(0.06, 0.92, 0.42, 0.006), b.clone().multiply(at(e, 0, 0.02)));
    }
    const y = ground(-A + 2, -A + 2); k.add(m.brick, slab(2.6, 0.85, 2.6, 0.01), at(-A + 1.9, y - 0.5, -A + 1.9)).add(m.limestone, slab(2.7, 0.08, 2.7, 0.012), at(-A + 1.9, y + 0.35, -A + 1.9));
    k.meshes(g);
    const sign = panel(textPlate(['“ONLY A STRONG SOCIETY DARES TO QUESTION ITS PURPOSE.”   H. H. HUMPHREY'], 3.1, 0.1, { fg: '#e8e2c8', px: 420, font: 'Helvetica, Arial, sans-serif', pad: 0.02 }), 3.1, 0.1);
    g.add(place(sign, A - 2.9, ground(A - 2.9, A - 0.6) + 0.74, A - 0.415, Math.PI));
  },

  fountain(g, { radius = 2.2, jet = 1.2 }) {
    const k = new Kit(), m = palette();
    k.add(m.grey, lathe([[radius - 0.34, -0.5], [radius, -0.5], [radius, 0.38], [radius - 0.02, 0.42], [radius - 0.32, 0.42], [radius - 0.34, 0.40], [radius - 0.34, 0.1]], 56));
    k.add(m.black, cylinder(radius - 0.3, radius - 0.3, 0.1, 48), at(0, 0.02, 0)).add(m.water, new THREE.CircleGeometry(radius - 0.33, 48).rotateX(-Math.PI / 2), at(0, 0.30, 0));
    k.add(m.grey, lathe([[0, 0.05], [0.30, 0.05], [0.20, 0.35], [0.16, 0.55], [0.42, 0.68], [0.55, 0.78], [0.50, 0.78], [0, 0.70]], 32));
    k.meshes(g);
    const drops = 190, pos = new Float32Array(drops * 3), spray = new THREE.BufferGeometry(); spray.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const water = new THREE.Points(spray, new THREE.PointsMaterial({ color: 0xe9f3f8, size: 0.05, transparent: true, opacity: 0.6, depthWrite: false }));
    water.frustumCulled = false; g.add(water);
    g.userData.tick = (now) => {
      const top = Math.sqrt(2 * 9.8 * jet), life = (2 * top) / 9.8 + 0.12;
      for (let i = 0; i < drops; i++) { const t = ((now / 1000 + (i * 0.618) * life) % life), a = i * 2.399, v = 0.35 + 0.35 * ((i * 7) % 10) / 10; pos[i * 3] = Math.cos(a) * v * t; pos[i * 3 + 1] = Math.max(0.3, 0.75 + top * t - 4.9 * t * t); pos[i * 3 + 2] = Math.sin(a) * v * t; }
      spray.attributes.position.needsUpdate = true;
    };
  },

  blade(g) {
    // An unnamed OpenStreetMap sculpture; the LiDAR shows only a leaning curved top at 3.4 m.
    const k = new Kit(), m = palette(), L = [], R = [];
    for (let i = 0; i <= 24; i++) { const t = i / 24, c = 0.9 * Math.sin(t * 1.5) - 0.4, w = 0.34 * Math.sin(Math.PI * (0.12 + 0.86 * t)) + 0.05; L.push([c - w, t * 3.4]); R.push([c + w, t * 3.4]); }
    k.add(m.corten, extrude([...R, ...L.reverse()], 0.10, 0.01), at(0, 0.02, 0)).add(m.concrete, slab(1.5, 0.66, 0.9, 0.02), at(-0.35, LIMESTONE_BASE, 0));
    k.meshes(g);
  }
};

// --------------------------------------------------------------------------- where they stand
// [piece, x, z, facing in degrees (0 = south, 90 = east), options]. Positions: OpenStreetMap nodes,
// moved to the LiDAR returns where the piece shows up there.

const NATIONS = ['BOIS FORTE', 'FOND DU LAC', 'GRAND PORTAGE', 'LEECH LAKE', 'LOWER SIOUX', 'MILLE LACS', 'PRAIRIE ISLAND', 'RED LAKE', 'SHAKOPEE MDEWAKANTON', 'UPPER SIOUX', 'WHITE EARTH'];
const MARKERS = [[515.9, -234.8], [511.9, -223.6], [509.2, -212.2], [507.7, -200.7], [507.4, -188.9], [508.4, -177.1], [510.7, -165.8], [514.0, -154.6], [518.5, -143.8], [525.0, -132.2], [534.3, -121.2]];
const STROLL = [[-1114.3, -977.3], [-1273, -899.3], [-1282.6, -881.8], [-1255, -928.5], [-1250.6, -936.1], [-1246.2, -943.8], [-1241.2, -952.4], [-1225.3, -980.4], [-1210.7, -1009.1]];

const SITES = [
  ['pillsbury', -348.9, -382.8, -36, { name: 'John Sargent Pillsbury', span: 9 }],
  ['hiker', -19, -262.3, 180, { name: 'Student Soldier Memorial' }],
  ['goldy', -183.4, 191.9, 180, { name: 'Goldy Gopher' }],
  ['goldyWood', 146.2, -93.4, 0, { name: 'Goldy Gopher' }],
  ['platonic', -54.6, -7.9, 39, { name: 'Platonic Figure' }],
  ['rokker', -197.2, -318, 0, { name: 'Rokker V', span: 6 }],
  ['molecule', -24.4, 169.1, 0, { name: 'Molecule', span: 9 }],
  ['spannungsfeld', 99.6, -39.6, 90, { who: 'man', name: 'Spannungsfeld' }],
  ['spannungsfeld', 118.6, -39.5, -90, { who: 'woman', name: 'Spannungsfeld' }],
  ['mirrors', -533.7, -362.2, 0, { name: 'Garden of Iron Mirrors', span: 7 }],
  ['crucible', 11.0, 103.3, 20, { name: 'The Crucible', y: 1.58 }], // on the raised terrace (LiDAR)
  ['adjacent', 861.7, -311, 0, { name: 'Adjacent Possible', span: 7 }],
  ['steppedTower', -778.2, 157.2, 45, { name: 'Stepped Tower' }],
  ['quixote', -967.9, 197.7, 20, { name: 'Don Quixote' }],
  ['humphrey', -986.2, 421.2, 0, { name: 'The Humphrey Garden', span: 12 }],
  ['ribs', -1005.2, 552.4, 30, { name: 'The Ribs of Humanity', span: 6 }],
  ['david', -171.8, -358, 0, { name: 'David' }],
  ['dialogue', 137.0, 354.8, 29, { who: 'key', name: 'Dialogue' }],
  ['dialogue', 146.0, 355.4, -28, { who: 'flame', name: 'Dialogue' }],
  ['blade', 1381.6, 314.6, 40, {}],
  ['fountain', -153.3, 27.8, 0, { radius: 1.7, jet: 0.9 }],
  ['fountain', 495.5, -223.5, 0, { radius: 2.4, jet: 1.1 }],
  ['fountain', 229.5, 73.7, 0, { radius: 2.0, jet: 1.0 }],
  ['fountain', -224.5, 233.4, 0, { radius: 1.5, jet: 0.8, deck: true }],
  ...MARKERS.map(([x, z], i) => ['skyMarker', x, z, (Math.atan2(MARKERS[Math.max(0, i - 1)][1] - MARKERS[Math.min(10, i + 1)][1], MARKERS[Math.min(10, i + 1)][0] - MARKERS[Math.max(0, i - 1)][0]) * 180) / Math.PI + 180, { text: NATIONS[i], name: 'Tribal Nations Plaza' }]),
  ...STROLL.map(([x, z], i) => ['moroni', x, z, i ? 118 : 30, { i, name: 'Sixth Avenue Stroll' }])
];

/** Reads one mesh written by encode() in build_statues.py: triangles grown edge by edge, vertices as small differences. */
function unpack(bytes, m, step) {
  let c = m.at, e = c + m.t, v = 0, o = 0; const index = new Uint32Array(m.t * 3), guess = new Int32Array(m.v * 2).fill(-1);
  const number = () => { let x = 0, s = 0, b; do { b = bytes[e++]; x |= (b & 127) << s; s += 7; } while (b > 127); return x; };
  let edges = Array(15).fill([-1, -1]), recent = Array(14).fill(-1);
  for (let i = 0; i < m.t; i++) {
    const code = bytes[c++]; let A, B, C;
    if (code === 0xF0) {
      const next = () => { const x = number(); return x ? v - x : v++; };
      A = next(); B = next(); C = next();
      edges = [[B, A], [C, B], [A, C], ...edges.slice(0, 12)]; recent = [C, B, A, ...recent.slice(0, 11)];
    } else {
      [A, B] = edges[code >> 4]; const k = code & 15;
      if (k === 0) { guess[v * 2] = A; guess[v * 2 + 1] = B; C = v++; } else C = k < 15 ? recent[k - 1] : v - number();
      edges.unshift([C, B], [A, C]); edges.length = 15;
      if (k === 0 || k === 15) { recent.unshift(C); recent.length = 14; }
    }
    index[o++] = A; index[o++] = B; index[o++] = C;
  }
  const n = m.v, position = new Float32Array(n * 3), normal = new Float32Array(n * 3), shade = new Float32Array(n), whole = new Int32Array(n), at = m.at + m.t + m.x;
  for (let a = 0; a < 3; a++) for (let i = 0; i < n; i++) {
    const z = bytes[at + a * n + i] | (bytes[at + (a + 3) * n + i] << 8), d = z & 1 ? -(z + 1) / 2 : z / 2;
    whole[i] = d + (guess[i * 2] < 0 ? (i ? whole[i - 1] : 0) : (whole[guess[i * 2]] + whole[guess[i * 2 + 1]]) >> 1);
    position[i * 3 + a] = m.lo[a] + whole[i] * step;
  }
  const g = new THREE.BufferGeometry(), bend = new Int8Array(bytes.buffer, at + n * 6, n * 4);
  g.setAttribute('position', new THREE.BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(normal, 3)); g.setAttribute('shade', new THREE.BufferAttribute(shade, 1)); g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeVertexNormals();
  for (let i = 0, a = 0; i < n; i++) {
    const x = normal[i * 3] + bend[i] / 12, y = normal[i * 3 + 1] + bend[n + i] / 12, z = normal[i * 3 + 2] + bend[n * 2 + i] / 12, l = Math.hypot(x, y, z) || 1;
    normal[i * 3] = x / l; normal[i * 3 + 1] = y / l; normal[i * 3 + 2] = z / l; shade[i] = (a += bend[n * 3 + i]) / 63;
  }
  return g;
}

const [DATA, BYTES] = await Promise.all([fetch('./statues.json').then((r) => r.json()), fetch('./statues.bin.gz').then((r) => r.arrayBuffer()).then((packed) => {
  const b = new Uint8Array(packed);
  return b[0] === 0x1f && b[1] === 0x8b ? new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : packed;
})]).then(([d, raw]) => [d, new Uint8Array(raw)]);

/** The figures by name, each made when first asked for. */
function onDemand(make) {
  const have = {}, out = {};
  for (const name of Object.keys(DATA.meshes)) Object.defineProperty(out, name, { get: () => (have[name] ??= make(name)) });
  return out;
}
const full = onDemand((name) => unpack(BYTES, DATA.meshes[name], DATA.step)), lite = onDemand((name) => reduce(full[name], 0.028)), far = onDemand((name) => unpack(BYTES, DATA.far[name], DATA.step));
Object.defineProperty(lite, 'exact', { value: full }); Object.defineProperty(far, 'exact', { value: full });

// --------------------------------------------------------------------------- small street furniture
// Kinds that props.js does not have. Places: props.json → extras (build_props.py).

const EXTRAS = {
  /** Multi-space pay station: dark steel case, solar panel on a short mast. */
  pay(k, f) {
    k.add(f.case, slab(0.44, 0.12, 0.36, 0.01)).add(f.case, slab(0.36, 1.34, 0.28, 0.03, 0.36, 0.25), at(0, 0.10, 0)).add(f.steel, slab(0.30, 0.50, 0.012, 0.004), at(0, 0.84, 0.136));
    k.add(f.dark, slab(0.19, 0.12, 0.012, 0.003), at(0.02, 1.16, 0.145)).add(f.dark, slab(0.10, 0.05, 0.02, 0.004), at(-0.05, 0.66, 0.142)).add(f.green, cylinder(0.02, 0.02, 0.012, 12), at(0.09, 0.98, 0.148, 0, Math.PI / 2));
    for (let i = 0; i < 12; i++) k.add(f.dark, slab(0.018, 0.018, 0.01, 0.002), at(-0.09 + (i % 3) * 0.03, 0.95 + Math.floor(i / 3) * 0.03, 0.145));
    k.add(f.case, rod([0, 1.42, 0], [0, 1.95, 0], 0.025)).add(f.dark, slab(0.34, 0.02, 0.26, 0.004), at(0, 1.95, 0, 0, 0.6)).add(f.blue, slab(0.30, 0.30, 0.012, 0.004), at(0, 1.50, 0.06)).add(f.white, slab(0.13, 0.17, 0.014, 0.003), at(0, 1.565, 0.061));
  },
  /** Numbered post beside a metered bay. */
  space(k, f) {
    k.add(f.steel, rod([0, -0.1, 0], [0, 1.16, 0], 0.024, 0.024, 8)).add(f.blue, slab(0.13, 0.20, 0.022, 0.006), at(0, 1.05, 0)).add(f.white, slab(0.09, 0.08, 0.026, 0.004), at(0, 1.10, 0));
  },
  planter(k, f) {
    k.add(f.stone, lathe([[0, 0], [0.31, 0], [0.33, 0.03], [0.42, 0.50], [0.45, 0.52], [0.45, 0.58], [0.40, 0.58], [0.38, 0.50], [0, 0.50]], 24)).add(f.soil, cylinder(0.38, 0.38, 0.02, 20), at(0, 0.51, 0));
    let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647, leaf = (w, h) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, w, h * 0.5, 0.02, 0, h, -0.02, -w, h * 0.5, 0.02], 3)).setAttribute('normal', new THREE.Float32BufferAttribute([0, 0.7, 0.7, 0.4, 0.7, 0.6, 0, 0.8, 0.6, -0.4, 0.7, 0.6], 3)).setIndex([0, 1, 2, 0, 2, 3]);
    const few = isCoarse(), big = few ? 1.9 : 1;
    for (let i = 0; i < (few ? 63 : 210); i++) { // a mound of leaves, trailing over the rim, with some flowers
      const a = r() * TAU, d = Math.sqrt(r()) * 0.43, y = 0.50 + (0.36 - d * d * 1.6) * (0.35 + 0.65 * r());
      k.add(i % 9 === 0 ? f.bloom : i % 3 ? f.leaf : f.leaf2, leaf((i % 9 ? 0.028 : 0.04) * big, (i % 9 ? 0.12 : 0.06) * big), at(Math.cos(a) * d, y, Math.sin(a) * d, -a + 1.57 + r() - 0.5, 0.5 + r() * 0.9), 0.55 + 0.45 * r());
    }
    for (let i = 0; i < 26; i++) { const a = r() * TAU, l = 0.22 + r() * 0.24; k.add(f.leaf, rod([0, 0.52, 0], [Math.cos(a) * 0.16, 0.6 + l, Math.sin(a) * 0.16], 0.008, 0.002, 3, true)); }
  },
  /** Pad-mounted transformer. */
  utility(k, f) {
    k.add(f.stone, slab(1.75, 0.45, 1.55, 0.02), at(0, -0.33, 0)).add(f.box, slab(1.45, 1.05, 0.62, 0.02), at(0, 0.12, 0.36)).add(f.box, slab(1.35, 0.92, 0.66, 0.02), at(0, 0.12, -0.28));
    for (let i = 0; i < 14; i++) k.add(f.box, slab(0.025, 0.72, 0.14, 0.004), at(-0.58 + i * 0.09, 0.20, -0.66));
    k.add(f.dark, slab(0.008, 0.98, 0.01, 0.001), at(0, 0.15, 0.674)).add(f.steel, slab(0.05, 0.12, 0.03, 0.006), at(0.08, 0.62, 0.68)).add(f.yellow, slab(0.20, 0.14, 0.006, 0.001), at(-0.38, 0.86, 0.673));
  },
  barrel(k, f) {
    k.add(f.dark, cylinder(0.36, 0.38, 0.06, 20), at(0, 0.03, 0));
    [[f.orange, 0.06, 0.30], [f.white, 0.30, 0.42], [f.orange, 0.42, 0.56], [f.white, 0.56, 0.68], [f.orange, 0.68, 0.94]].forEach(([m, a, b]) => { const R = (y) => 0.29 - y * 0.06; k.add(m, cylinder(R(b), R(a), b - a, 22), at(0, (a + b) / 2, 0)); });
    k.add(f.orange, slab(0.22, 0.10, 0.05, 0.015), at(0, 0.94, 0));
  },
  /** Two-yard steel bin with sloped lids. */
  dumpster(k, f) {
    k.add(f.box, extrude([[-0.55, 0.14], [0.55, 0.14], [0.62, 1.05], [-0.62, 1.35]], 1.8, 0.012), at(0, 0, 0, -Math.PI / 2));
    for (let i = 0; i < 5; i++) k.add(f.box, slab(0.06, 0.86, 0.07, 0.006), at(-0.8 + i * 0.4, 0.17, 0.60, 0, 0.07));
    for (const x of [-0.46, 0.46]) k.add(f.dark, slab(0.88, 0.035, 1.30, 0.01), at(x, 1.20, 0, 0, 0.24));
    for (const x of [-0.94, 0.94]) k.add(f.steel, slab(0.08, 0.10, 0.9, 0.01), at(x, 0.72, 0)); for (const x of [-0.75, 0.75]) for (const z of [-0.42, 0.42]) k.add(f.dark, cylinder(0.075, 0.075, 0.05, 12), at(x, 0.075, z, 0, 0, Math.PI / 2));
  },
  /** Hired stand-up scooter on its kickstand. */
  scooter(k, f) {
    for (const z of [-0.44, 0.44]) k.add(f.dark, ringTube(0.10, 0.026, 6, 18), at(0, 0.126, z, Math.PI / 2));
    k.add(f.white, slab(0.15, 0.055, 0.66, 0.015), at(0, 0.13, -0.06)).add(f.dark, slab(0.13, 0.006, 0.52, 0.002), at(0, 0.186, -0.06)).add(f.green, rod([0, 0.16, 0.36], [0, 1.12, 0.26], 0.026, 0.022, 8)).add(f.dark, rod([-0.24, 1.12, 0.26], [0.24, 1.12, 0.26], 0.016, 0.016, 6)).add(f.green, slab(0.10, 0.02, 0.22, 0.008), at(0, 0.25, 0.44)).add(f.steel, rod([0.02, 0.14, 0.05], [0.14, 0, 0.09], 0.008, 0.008, 5));
  },
  /** Small round table with two chairs. */
  bistro(k, f) {
    k.add(f.dark, cylinder(0.31, 0.31, 0.025, 20), at(0, 0.73, 0)).add(f.dark, rod([0, 0, 0], [0, 0.73, 0], 0.022, 0.022, 8)).add(f.dark, cylinder(0.20, 0.21, 0.02, 16), at(0, 0.012, 0));
    for (const s of [-1, 1]) { k.add(f.dark, slab(0.38, 0.022, 0.38, 0.008), at(s * 0.62, 0.45, 0)).add(f.dark, slab(0.022, 0.34, 0.36, 0.008), at(s * 0.80, 0.50, 0, 0, 0, -s * 0.12)); for (const x of [-0.16, 0.16]) for (const z of [-0.16, 0.16]) k.add(f.dark, rod([s * 0.62 + x * 1.1, 0, z * 1.1], [s * 0.62 + x, 0.45, z], 0.010, 0.010, 5)); }
  },
  cone(k, f) { k.add(f.orange, slab(0.37, 0.03, 0.37, 0.006)).add(f.orange, cylinder(0.03, 0.13, 0.68, 18), at(0, 0.37, 0)).add(f.white, cylinder(0.063, 0.080, 0.12, 18), at(0, 0.48, 0)); },
  barricade(k, f) {
    for (const x of [-0.95, 0.95]) k.add(f.white, slab(0.05, 1.55, 0.05, 0.004), at(x, 0.03, 0)).add(f.white, slab(0.06, 0.05, 1.2, 0.004), at(x, 0, 0)).add(f.sand, slab(0.45, 0.13, 0.28, 0.05), at(x, 0.05, 0.42)).add(f.sand, slab(0.45, 0.13, 0.28, 0.05), at(x, 0.05, -0.42));
    for (const y of [0.42, 0.86, 1.30]) { k.add(f.white, slab(2.4, 0.20, 0.025, 0.003), at(0, y, 0.04)); for (let i = 0; i < 8; i++) k.add(f.orange, extrude([[-0.13, 0], [0.02, 0], [0.13, 0.198], [-0.02, 0.198]], 0.006), at(-1.03 + i * 0.295, y, 0.056)); }
  }
};

/** Hands the kinds above to the scatter. */
function addExtras(scatter, extras) {
  const P = (c, r, m = 0, o) => ({ c, r, m, clean: true, ...o }), leafy = { both: true };
  const f = { case: P(0x2f3a40, 0.45, 0.5), steel: P(0xa3a8aa, 0.38, 0.7), dark: P(0x111416, 0.3), green: P(0x1f8a4a, 0.4), blue: P(0x14529a, 0.45), white: P(0xe8e8e2, 0.5), stone: P(0xaca699, 0.9, 0, { mineral: true }), soil: P(0x2b1e14, 1),
    leaf: P(0x3f6a24, 0.75, 0, leafy), leaf2: P(0x58762c, 0.75, 0, leafy), bloom: P(0xb23a5c, 0.7, 0, leafy), box: P(0x3c5443, 0.5, 0.25), yellow: P(0xe3b416, 0.5), orange: P(0xe0521a, 0.55), sand: P(0x8f7f5f, 1) };
  for (const [kind, items] of Object.entries(extras)) {
    const make = () => { const model = new Model(), k = { add(part, g, m, shade = 1) { model.add(g, m, part.c, { ...part, shade }); return k; } }; EXTRAS[kind](k, f); return model; };
    scatter.add(make, items.map(([x, z, a]) => ({ p: V(x, topFloorAt(x, z), z), yaw: a })), { height: 1, near: 22, minPx: 8, reach: ['space', 'cone', 'scooter', 'bistro'].includes(kind) ? 70 : kind === 'planter' ? 90 : 150 });
  }
}

/** At most 2000 triangles: nobody comes near the far version. */
function light(g) { for (let cell = 0.075; g.index.count > 6000; cell *= 1.4) g = reduce(g, cell); return g; }

/** One mesh list → parts of a Model, coloured as the finish looks from afar. */
function flatten(group) {
  const model = new Model(), c = new THREE.Color();
  for (const { material: m, geometry: g, userData } of group.children) if (userData.kit) model.add(light(g), null, c.copy(m.color).multiplyScalar(m.userData.mean), { r: m.roughness, m: m.metalness, clean: true, both: m.side === THREE.DoubleSide });
  return model;
}
const free = (a) => a.onUpload(function () { this.array = null; });

/** Places the sculptures. extras: [{ x, z, reach, build(add) }], pieces props.js leans on campus data (walls, murals). */
export function createStatues(scatter, small, extras) {
  const group = new THREE.Group(), night = [], ticking = []; let level = 0, busy = false; // busy: one was made in this frame
  addExtras(scatter, small);
  // One of each finish, never drawn, so that its shader is ready before anyone walks up to a sculpture.
  const samples = new THREE.Group(), dot = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)); samples.visible = false; group.add(samples);
  const shaders = new Map(Object.values(palette()).map((m) => [m.customProgramCacheKey() + m.side, m])); for (const m of shaders.values()) samples.add(new THREE.Mesh(dot, m));

  for (const [piece, x, z, deg, options] of SITES) {
    const turn = (deg * Math.PI) / 180, c = Math.cos(turn), s = Math.sin(turn);
    const floor = options.deck ? topFloorAt : options.y !== undefined ? () => options.y : groundAt, y = floor(x, z);
    // Heights under a part given in the piece's own axes, relative to its origin.
    const ground = (lx, lz) => floor(x + lx * c + lz * s, z - lx * s + lz * c) - y;
    const make = (meshes, more) => { const t = new THREE.Group(); PIECES[piece](t, { night: [], data: DATA, ...options, meshes, ground, ...more }); return t; };
    const parts = coarsely(() => make(far, { baked: true })), size = new THREE.Box3().setFromObject(parts).getSize(V(0, 0, 0)), wide = Math.max(size.x, size.z), tall = Math.max(size.y, wide);
    let g = null, fine, plain;
    /** The two versions with the real finishes, made when someone first comes near. */
    const build = () => {
      const lights = night.length; g = make(full, { night });
      const p = coarsely(() => make(lite)); fine = g.children.filter((m) => m.userData.kit); plain = p.children.filter((m) => m.userData.kit);
      const byFinish = new Map(plain.map((m) => [m.material, m]));
      for (const m of fine) { // only the plain version stays in memory, and stands in when something asks what is solid here
        const q = byFinish.get(m.material); m.raycast = (ray, hits) => q?.raycast(ray, hits);
        for (const a of [...Object.values(m.geometry.attributes), m.geometry.index]) free(a);
      }
      if (plain.length) g.add(...plain);
      g.position.set(x, y, z); g.rotation.y = turn; g.name = options.name || piece;
      g.traverse((o) => { o.updateMatrix(); }); g.updateMatrixWorld(true); group.add(g);
      for (const f of night.slice(lights)) f(level);
      if (g.userData.tick) ticking.push(item);
    };
    const item = { p: V(x, y, z), yaw: turn, d: Infinity, tick: (now) => g.userData.tick(now), show(d, swap) {
      item.d = d; if (d < swap && !g) { if (d > 45 + wide / 2 && busy) return false; busy = true; build(); } if (!g) return true;
      g.visible = d < swap; const close = d < (wide / 2 + 17) * quality.detail;
      for (const m of fine) m.visible = close; for (const m of plain) m.visible = !close;
      return true;
    } };
    scatter.add(null, [item], { plain: coarsely(() => flatten(parts)), detailed: false, height: tall, near: Math.max(70, size.y * 22, wide * 6), reach: 130 + tall * 45, minPx: 5 });
  }
  return {
    group,
    setNight(n) { level = n; for (const f of night) f(n); },
    update(view) {
      const walk = view.mode === 'walk'; let changed = false; busy = false;
      for (const e of extras) { // these have no far version
        const on = walk ? Math.hypot(e.x - view.eye.x, e.z - view.eye.z) < (130 + e.reach * 45) * quality.reach : e.reach * view.pxPerMetre > 5;
        if (on && !e.g) { e.g = e.build(); group.add(e.g); e.g.traverse((o) => { o.updateMatrix(); }); e.g.updateMatrixWorld(true); changed = true; }
        if (e.g && e.g.visible !== on) { e.g.visible = on; changed = true; }
      }
      for (const s of ticking) if (s.d < 90) s.tick(view.now);
      return changed;
    }
  };
}
