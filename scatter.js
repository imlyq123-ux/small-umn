import * as THREE from './vendor/three.module.js';
import { quality } from './quality.js';

// Draws thousands of small objects in a few calls. Every kind of object has a detailed model and a plain
// one. The plain ones are baked into one mesh per tile of the campus; the shader folds away those that are
// out of range, and those close enough to be drawn in detail, which are instances. All share one material.

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0), ONE = V(1, 1, 1);

// --------------------------------------------------------------------------- plain versions

let coarse = false;
/** Runs f with the geometry helpers set to their plain versions: fewer sides, no bevels, no tiny parts. */
export function coarsely(f) { coarse = true; try { return f(); } finally { coarse = false; } }
export const isCoarse = () => coarse;
/** Number of sides for something round. */
export const sides = (n, least = 5) => (coarse ? Math.min(n, Math.max(least, Math.round(n * 0.42))) : n);

/** Fewer triangles by joining the vertices that share a cell of the given size (metres). */
export function reduce(g, cell) {
  const p = g.attributes.position, n = g.attributes.normal, s = g.attributes.shade, ix = g.index, cells = new Map(), keys = new Map(), at = [], sum = [];
  const place = new Int32Array(p.count), vert = new Int32Array(p.count), from = [];
  for (let i = 0; i < p.count; i++) {
    const k = (Math.floor(p.getX(i) / cell) + 512) * 1048576 + (Math.floor(p.getY(i) / cell) + 512) * 1024 + Math.floor(p.getZ(i) / cell) + 512;
    let c = cells.get(k); if (c === undefined) { cells.set(k, (c = sum.length)); sum.push([0, 0, 0, 0]); }
    const q = sum[c]; q[0] += p.getX(i); q[1] += p.getY(i); q[2] += p.getZ(i); q[3]++; place[i] = c;
    const x = n.getX(i), y = n.getY(i), z = n.getZ(i), big = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), side = big === Math.abs(x) ? (x > 0 ? 0 : 1) : big === Math.abs(y) ? (y > 0 ? 2 : 3) : z > 0 ? 4 : 5;
    let v = keys.get(c * 6 + side); if (v === undefined) { keys.set(c * 6 + side, (v = from.length)); from.push([c, 0, 0, 0, 0, 0]); }
    const f = from[v]; f[1] += x; f[2] += y; f[3] += z; f[4] += s ? s.getX(i) : 1; f[5]++; vert[i] = v;
  }
  const position = [], normal = [], shade = [];
  for (const [c, x, y, z, a, k] of from) { const q = sum[c], l = Math.hypot(x, y, z) || 1; position.push(q[0] / q[3], q[1] / q[3], q[2] / q[3]); normal.push(x / l, y / l, z / l); shade.push(a / k); }
  for (let i = 0, e = ix ? ix.count : p.count; i < e; i += 3) {
    const [a, b, c] = ix ? [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)] : [i, i + 1, i + 2];
    if (place[a] !== place[b] && place[b] !== place[c] && place[a] !== place[c]) at.push(vert[a], vert[b], vert[c]);
  }
  const r = new THREE.BufferGeometry();
  r.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); r.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); r.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 1));
  r.setIndex(at);
  return r;
}

/** Collects parts with a colour and finish. */
const TINT = 1, SHEET = 2, MINERAL = 4, CLEAN = 8;
export class Model {
  /** Notes how tall the object stands (metres). */
  sized(h) { this.height = h; return this; }
  constructor() { Object.assign(this, { position: [], normal: [], uv: [], tone: [], fx: [], index: [] }); }
  /** r, m = roughness, metalness; glow at night; tint: takes the instance's colour; sheet: uv is on the sign sheet;
   *  mineral: speckled like concrete; clean: no dirt near the ground; both: seen from both sides. */
  add(g, matrix, color = 0xffffff, { r = 0.55, m = 0, glow = 0, tint = 0, sheet = false, mineral = false, clean = false, both = false, shade = 1 } = {}) {
    const base = this.position.length / 3, p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv, sh = g.attributes.shade, a = V(0, 0, 0), c = new THREE.Color(color), t = new THREE.Color();
    const nm = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], start = this.position.length;
    for (let i = 0; i < p.count; i++) {
      a.fromBufferAttribute(p, i); if (matrix) a.applyMatrix4(matrix); this.position.push(a.x, a.y, a.z);
      if (coarse) [a.x, a.y, a.z].forEach((v, k) => { lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); });
    }
    if (coarse && !glow && !sheet) { // too small to see from where the plain version is used
      const [, mid, big] = hi.map((v, k) => v - lo[k]).sort((x, y) => x - y);
      if (big < 0.075 || mid < 0.006 || big * mid < 0.0035) { this.position.length = start; return this; }
    }
    const bits = (tint ? TINT : 0) | (sheet ? SHEET : 0) | (mineral ? MINERAL : 0) | (clean ? CLEAN : 0);
    for (let i = 0; i < p.count; i++) {
      a.fromBufferAttribute(n, i); if (nm) a.applyMatrix3(nm).normalize(); this.normal.push(a.x, a.y, a.z);
      if (sheet) this.uv.push(uv.getX(i), uv.getY(i)); else this.uv.push(...WHITE);
      t.copy(c).multiplyScalar(0.34 + 0.66 * (sh ? sh.getX(i) : shade)).convertLinearToSRGB();
      this.tone.push(t.r, t.g, t.b); this.fx.push(r, m, glow / 2, bits / 255);
    }
    const put = (i) => this.index.push(base + (g.index ? g.index.getX(i) : i)), end = g.index ? g.index.count : p.count;
    for (let i = 0; i < end; i++) put(i);
    if (both) {
      const k = p.count * 3;
      for (const list of [this.position, this.uv, this.tone, this.fx]) list.push(...list.slice(-(list.length / (this.normal.length / 3)) * p.count));
      this.normal.push(...this.normal.slice(-k).map((v) => -v));
      for (let i = 0; i < end; i += 3) { const [x, y, z] = [0, 1, 2].map((o) => base + p.count + (g.index ? g.index.getX(i + o) : i + o)); this.index.push(x, z, y); }
    }
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry(), u8 = (list) => new THREE.BufferAttribute(Uint8Array.from(list, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)), 4, true), four = (list, w) => { const o = []; for (let i = 0; i < list.length; i += 3) o.push(list[i], list[i + 1], list[i + 2], w); return o; };
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(Int8Array.from(four(this.normal, 0), (v) => Math.round(v * 127)), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(Uint16Array.from(this.uv, (v) => Math.round(v * 65535)), 2, true));
    g.setAttribute('tone', u8(four(this.tone, 1))); g.setAttribute('fx', u8(this.fx));
    g.setIndex(this.index);
    return g;
  }
}
/** Middle of the sheet's white cell: parts without a picture look here. */
const WHITE = [0, 0];
export function whiteAt(u, v) { WHITE[0] = u; WHITE[1] = v; }

// --------------------------------------------------------------------------- the material

export const night = { value: 0 };
const KINDS = 256; // each with the distances between which its plain version shows
const homes = { value: null }, spanOf = new Float32Array(KINDS * 4), spans = { value: new THREE.DataTexture(spanOf, KINDS, 1, THREE.RGBAFormat, THREE.FloatType) }, eyeAt = { value: new THREE.Vector2() };
/** Vertex shader of the baked objects: a vertex is stored in millimetres from its object's origin. */
const FOLD_PARS = `#include <common>
  attribute float item; uniform highp sampler2D uHomes, uSpans; uniform vec2 uEye;`;
const FOLD = `int id = int(item + .5); vec4 home = texelFetch(uHomes, ivec2(id & 127, id >> 7), 0); vec2 span = texelFetch(uSpans, ivec2(int(home.w + .5), 0), 0).xy;
  float away = distance(home.xz, uEye); vec3 local = position * .001;
  vec3 transformed = away < span.x - .01 || away >= span.y ? home.xyz : home.xyz + local;`;

function furnitureMaterial(map, baked) {
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 1, map });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uNight: night, uHomes: homes, uSpans: spans, uEye: eyeAt });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `${baked ? FOLD_PARS : '#include <common>\nattribute vec3 tint;'}
        attribute vec3 tone; attribute vec4 fx; varying vec3 vTone; varying vec4 vFx; varying vec2 vKind; varying vec3 vLocal;`)
      .replace('#include <begin_vertex>', `${baked ? FOLD : 'vec3 local = position; vec3 transformed = position;'}
        int bits = int(fx.w * 255. + .5); vec3 paint = mix(pow((tone + .055) / 1.055, vec3(2.4)), tone / 12.92, step(tone, vec3(.04045)));
        vTone = ${baked ? 'paint' : '(bits & 1) != 0 ? tint : paint'}; vLocal = local;
        vFx = vec4(fx.xy, (bits & 2) != 0 ? vec2(0., fx.z * 2.) : vec2(fx.z * 2., 0.)); vKind = vec2((bits & 4) != 0 ? 1. : 0., (bits & 8) != 0 ? 1. : 0.);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTone; varying vec4 vFx; varying vec2 vKind; varying vec3 vLocal; uniform float uNight;
        float fh(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        float fn(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
          return mix(mix(mix(fh(i), fh(i + vec3(1,0,0)), f.x), mix(fh(i + vec3(0,1,0)), fh(i + vec3(1,1,0)), f.x), f.y), mix(mix(fh(i + vec3(0,0,1)), fh(i + vec3(1,0,1)), f.x), mix(fh(i + vec3(0,1,1)), fh(i + vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= vTone * mix(mix(.62, 1., smoothstep(-.02, .22, vLocal.y)), 1., vKind.y);
        ${baked ? '' : 'if (vKind.x > .5) diffuseColor.rgb *= .84 + .20 * fn(vLocal * 1.3) + .12 * fn(vLocal * 38.);'}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFx.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFx.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vec3(1., .80, .52) * vFx.z * mix(.10, 3.4, uNight) + diffuseColor.rgb * .35 * uNight * vFx.w;');
  };
  m.customProgramCacheKey = () => `furniture${baked ? 1 : 0}`;
  return m;
}
function bakedDepth() {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uHomes: homes, uSpans: spans, uEye: eyeAt });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', FOLD_PARS).replace('#include <begin_vertex>', FOLD);
  };
  m.customProgramCacheKey = () => 'furniture-depth';
  return m;
}
const free = (attribute) => { attribute.onUpload(function () { this.array = null; }); return attribute; };

// --------------------------------------------------------------------------- the objects

const TILE = 240, BUCKET = 24, bucket = (x, z) => Math.floor(x / BUCKET) * 4096 + Math.floor(z / BUCKET);

export class Scatter {
  /** sheet: the texture with all sign faces. */
  constructor(sheet) {
    this.group = new THREE.Group(); this.group.matrixWorldAutoUpdate = false;
    this.material = furnitureMaterial(sheet, false); this.baked = furnitureMaterial(sheet, true); this.depth = bakedDepth();
    this.kinds = []; this.tiles = []; this.near = new Map(); this.last = null; this.shown = '';
  }

  /**
   * make(): builds the Model; called for the detailed version and, inside coarsely(), for the plain one.
   * items: { p, yaw, s?, tint? }. near: up to this distance in detail (times quality.detail); reach: hidden beyond.
   * minPx: smallest height in pixels worth drawing on the map. Items with show() draw their own detailed version;
   * it returns false while that is not ready, and the plain one stays.
   */
  add(make, items, { height = 0, near = 26, reach = 110, minPx = 5, plain = null, tint = false, detailed = true } = {}) {
    if (!items.length) return;
    const kind = { make, id: this.kinds.length, items, height, near, reach, minPx, tint, plain: plain ?? coarsely(make), mesh: null, live: [] };
    this.kinds.push(kind); kind.height ||= kind.plain.height;
    if (!detailed) return;
    let most = 0; const crowd = new Map();
    for (const it of items) {
      const k = bucket(it.p.x, it.p.z); crowd.set(k, (crowd.get(k) ?? 0) + 1);
      if (!this.near.has(k)) this.near.set(k, []); this.near.get(k).push(it); it.model = kind;
    }
    const n = Math.ceil(near / BUCKET); // room for the most that can be near at once
    for (const k of crowd.keys()) { let c = 0; for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) c += crowd.get(k + i * 4096 + j) ?? 0; most = Math.max(most, c); }
    kind.most = most;
  }

  /** The detailed version of a kind, made when the first of them is near. */
  detail(kind) {
    const { most, tint } = kind, g = kind.make().build(); g.computeBoundingSphere();
    const mesh = kind.mesh = new THREE.InstancedMesh(g, this.material, most);
    mesh.count = 0; mesh.visible = false; mesh.castShadow = mesh.receiveShadow = true; mesh.boundingSphere = new THREE.Sphere(); kind.radius = g.boundingSphere.center.length() + g.boundingSphere.radius;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (tint) g.setAttribute('tint', new THREE.InstancedBufferAttribute(new Float32Array(most * 3), 3));
    for (const k of ['position', 'normal', 'uv', 'tone', 'fx']) free(g.attributes[k]); free(g.index);
    this.group.add(mesh);
  }

  /** After the last add(): bakes the plain versions. */
  bake() {
    // Never drawn: has the shader of the detailed versions compiled with all the others.
    const sample = new THREE.InstancedMesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)), this.material, 1); sample.visible = false; this.group.add(sample);
    let total = 0; const tiles = new Map(), c = new THREE.Color();
    for (const kind of this.kinds) for (const it of kind.items) {
      const k = `${Math.floor(it.p.x / TILE)},${Math.floor(it.p.z / TILE)}`; it.id = total++; it.of = kind;
      if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(it);
    }
    const table = new Float32Array(128 * Math.ceil(total / 128) * 4);
    for (const kind of this.kinds) for (const { id, p } of kind.items) table.set([p.x, p.y, p.z, kind.id], id * 4);
    homes.value = new THREE.DataTexture(table, 128, table.length / 512, THREE.RGBAFormat, THREE.FloatType); homes.value.needsUpdate = true;
    for (const kind of this.kinds) { // numbers once per kind, not once per copy
      const m = kind.plain; m.count = m.position.length / 3;
      m.u = Uint16Array.from(m.uv, (v) => Math.round(v * 65535)); m.t = Uint8Array.from(m.tone, (v) => Math.round(v * 255)); m.f = Uint8Array.from(m.fx, (v) => Math.round(Math.min(1, v) * 255));
    }
    for (const items of tiles.values()) {
      items.sort((a, b) => b.of.reach - a.of.reach); // far-reaching kinds first: a distant tile draws only the start of its list
      let nv = 0, ni = 0; for (const { of } of items) { nv += of.plain.count; ni += of.plain.index.length; }
      if (!ni) continue;
      const position = new Int16Array(nv * 4), normal = new Int8Array(nv * 4), uv = new Uint16Array(nv * 2), tone = new Uint8Array(nv * 4), fx = new Uint8Array(nv * 4), item = new Uint16Array(nv * 2), index = new (nv > 65535 ? Uint32Array : Uint16Array)(ni);
      const box = new THREE.Box3(), at = V(0, 0, 0), steps = []; let v = 0, i = 0;
      for (const it of items) {
        const m = it.of.plain, s = it.s ?? ONE, cs = Math.cos(it.yaw), sn = Math.sin(it.yaw), P = m.position, N = m.normal, tint = it.tint && c.fromArray(it.tint).convertLinearToSRGB().toArray();
        for (let k = 0; k < m.index.length; k++) index[i++] = v + m.index[k];
        for (let k = 0; k < m.count; k++, v++) {
          const x = P[k * 3] * s.x, y = P[k * 3 + 1] * s.y, z = P[k * 3 + 2] * s.z, X = x * cs + z * sn, Z = z * cs - x * sn;
          position[v * 4] = X * 1000; position[v * 4 + 1] = y * 1000; position[v * 4 + 2] = Z * 1000;
          box.expandByPoint(at.set(it.p.x + X, it.p.y + y, it.p.z + Z));
          const a = N[k * 3], b = N[k * 3 + 2];
          normal[v * 4] = (a * cs + b * sn) * 127; normal[v * 4 + 1] = N[k * 3 + 1] * 127; normal[v * 4 + 2] = (b * cs - a * sn) * 127;
          uv[v * 2] = m.u[k * 2]; uv[v * 2 + 1] = m.u[k * 2 + 1]; item[v * 2] = it.id;
          for (let q = 0; q < 4; q++) fx[v * 4 + q] = m.f[k * 4 + q];
          for (let q = 0; q < 3; q++) tone[v * 4 + q] = tint && m.f[k * 4 + 3] & TINT ? tint[q] * 255 : m.t[k * 3 + q];
        }
        const l = steps.at(-1); if (l?.reach === it.of.reach) { l.count = i; l.kinds.add(it.of.id); } else steps.push({ reach: it.of.reach, count: i, kinds: new Set([it.of.id]) });
      }
      const g = new THREE.BufferGeometry();
      for (const [k, a, n, norm] of [['position', position, 4, false], ['normal', normal, 4, true], ['uv', uv, 2, true], ['tone', tone, 4, true], ['fx', fx, 4, true], ['item', item, 2, false]]) g.setAttribute(k, free(new THREE.BufferAttribute(a, n, norm)));
      g.setIndex(free(new THREE.BufferAttribute(index, 1)));
      g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(g, this.baked); mesh.customDepthMaterial = this.depth; mesh.receiveShadow = true; mesh.visible = false; mesh.raycast = () => {};
      this.group.add(mesh); this.tiles.push({ mesh, box, steps });
    }
    for (const kind of this.kinds) kind.plain = null;
    this.last = null;
  }

  /** Returns true when fixed shadows changed. */
  update(view) {
    const { x, z } = view.eye, walk = view.mode === 'walk', l = this.last;
    if (l && l.walk === walk && l.level === quality.level && (walk ? Math.hypot(x - l.x, z - l.z) < 3 : Math.abs(view.pxPerMetre / l.px - 1) < 0.03)) return false;
    this.last = { x, z, walk, px: view.pxPerMetre, level: quality.level };
    eyeAt.value.set(x, z); let shown = '', again = false;
    for (const k of this.kinds) {
      const far = walk ? k.reach * quality.reach : k.height * view.pxPerMetre > k.minPx ? 1e9 : 0;
      const close = spanOf[k.id * 4] = walk ? Math.max(9, k.near * quality.detail) : 0; spanOf[k.id * 4 + 1] = far; k.live.length = 0; if (!walk) shown += far ? 1 : 0;
      if (k.items[0].show) for (const it of k.items) if (it.show(walk ? Math.hypot(it.p.x - x, it.p.z - z) : Infinity, close) === false) { spanOf[k.id * 4] = 0; again = true; }
    }
    spans.value.needsUpdate = true;
    if (walk) {
      const n = Math.ceil(45 / BUCKET), at = bucket(x, z);
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const it of this.near.get(at + i * 4096 + j) ?? []) if (Math.hypot(it.p.x - x, it.p.z - z) < spanOf[it.model.id * 4]) it.model.live.push(it);
    }
    for (const kind of this.kinds) if (kind.most) {
      const { live, tint } = kind; if (!kind.mesh) { if (!live.length) continue; this.detail(kind); }
      const { mesh, radius } = kind;
      mesh.count = live.length; mesh.visible = live.length > 0; if (!live.length) continue;
      const ball = mesh.boundingSphere, colours = mesh.geometry.attributes.tint; box.makeEmpty();
      live.forEach((it, i) => { mesh.setMatrixAt(i, matrix.compose(it.p, turn.setFromAxisAngle(UP, it.yaw), it.s ?? ONE)); box.expandByPoint(it.p); if (tint) colours.setXYZ(i, ...it.tint); });
      box.getBoundingSphere(ball); ball.radius += radius * 1.1;
      for (const a of tint ? [mesh.instanceMatrix, colours] : [mesh.instanceMatrix]) { a.clearUpdateRanges(); a.addUpdateRange(0, live.length * a.itemSize); a.needsUpdate = true; }
    }
    for (const t of this.tiles) {
      const d = walk ? t.box.distanceToPoint(here.set(x, t.box.min.y, z)) : 0; let count = 0;
      if (walk) { for (const s of t.steps) if (s.reach * quality.reach > d) count = s.count; } else for (const s of t.steps) for (const id of s.kinds) if (spanOf[id * 4 + 1]) { count = s.count; break; }
      t.mesh.visible = count > 0; t.mesh.geometry.setDrawRange(0, count);
      t.mesh.castShadow = walk ? d < 90 * quality.shadows : view.pxPerMetre > 2;
    }
    if (again) this.last = null; // more to make in the next frame
    const changed = shown !== this.shown; this.shown = shown;
    return changed;
  }
}
const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), box = new THREE.Box3(), here = V(0, 0, 0);
