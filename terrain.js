import * as THREE from './vendor/three.module.js';

// The land itself. y = 0 is the Northrop Mall lawn; the river is about 33 m below.
//
// Everything that stands on the ground asks this module how high the ground is:
//   groundAt(x, z)            bare earth, ignoring bridges
//   floorAt(x, z, y)          highest walkable level not more than a step above y (earth or a deck)
//   topFloorAt(x, z)          highest walkable level, for vehicles on bridges
//   addDeck(deck)             register a bridge, skyway or raised plaza as walkable
//   buildingBase(id)          ground level the building's LiDAR heights are measured from
//   profile(points, onDeck)   [x, z] line → heights along it, staying on one level continuously

const STEP_UP = 0.6;
let grid; // { x0, z0, step, cols, rows, river, base, h: Float32Array }
const decks = [];

// Some servers already unpack .gz files; only decompress when the gzip marker is there.
async function unpack(buffer) {
  const bytes = new Uint8Array(buffer);
  return bytes[0] === 0x1f && bytes[1] === 0x8b
    ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    : bytes;
}

export async function loadTerrain() {
  const [meta, packed, walls] = await Promise.all([
    fetch('./terrain.json').then((r) => r.json()),
    fetch('./terrain.bin.gz').then((r) => r.arrayBuffer()),
    fetch('./terrain_walls.bin.gz').then((r) => r.arrayBuffer())
  ]);
  const [raw, cuts] = await Promise.all([unpack(packed), unpack(walls)]);
  const n = meta.cols * meta.rows, h = new Float32Array(n);
  for (let r = 0, i = 0; r < meta.rows; r++) {
    for (let c = 0, v = 0; c < meta.cols; c++, i++) {
      v = ((v + (raw[i] | (raw[i + n] << 8))) << 16) >> 16;
      h[i] = v / 100;
    }
  }
  grid = { ...meta, h };
  readCuts(cuts, h, meta.step);
  return grid;
}

// Cells cut by a retaining wall (build_walls.py): each piece has corner heights of its own, so the
// land runs level up to the wall on both sides. index → [{ a, b, d, e, ring in cell units }]
const split = new Map();
/** terrain_walls.bin.gz; layout in build_walls.py, pack(). */
function readCuts(bytes, h, step) {
  const buf = bytes.byteOffset % 4 ? bytes.slice().buffer : bytes.buffer;
  let at = bytes.byteOffset % 4 ? 0 : bytes.byteOffset;
  const take = (T, n) => { const a = new T(buf, at, n); at += a.byteLength; return a; };
  const [nodes, cells, pieces, corners] = take(Uint32Array, 4);
  const nodeAt = take(Uint32Array, nodes), cellAt = take(Uint32Array, cells), nodeH = take(Int16Array, nodes), hs = take(Int16Array, pieces * 4);
  const perCell = take(Uint8Array, cells), perPiece = take(Uint8Array, pieces), uv = take(Uint8Array, corners * 2), k = 1 / 100 / step;
  for (let i = 0, n = 0; i < nodes; i++) h[(n += nodeAt[i])] = nodeH[i] / 100;
  for (let i = 0, n = 0, p = 0, c = 0; i < cells; i++) {
    n += cellAt[i];
    split.set(n, Array.from({ length: perCell[i] }, () => {
      const j = p * 4, ring = Array.from({ length: perPiece[p++] }, () => [uv[c++] * k, uv[c++] * k]);
      return { a: hs[j] / 100, b: hs[j + 1] / 100, d: hs[j + 2] / 100, e: hs[j + 3] / 100, ring };
    }));
  }
}
function pieceAt(parts, fu, fv) {
  return parts.find((p) => inRing(fu, fv, p.ring)) ?? parts[0];
}

export const riverLevel = () => grid.river;
export const buildingBase = (id) => grid.base[id] ?? 0;
export const terrainGrid = () => grid;

/** Exactly the surface the full-detail mesh draws: each cell is split from its low corner to its high one. */
export function groundAt(x, z) {
  const { x0, z0, step, cols, rows, h } = grid;
  const u = Math.max(0, Math.min(cols - 1.001, (x - x0) / step)), v = Math.max(0, Math.min(rows - 1.001, (z - z0) / step));
  const c = Math.floor(u), r = Math.floor(v), fu = u - c, fv = v - r, i = r * cols + c;
  const parts = split.get(i);
  const { a, b, d, e } = parts ? pieceAt(parts, fu, fv) : { a: h[i], b: h[i + 1], d: h[i + cols], e: h[i + cols + 1] };
  return fu > fv ? a + (b - a) * fu + (e - b) * fv : a + (d - a) * fv + (e - d) * fu;
}

/** deck: { rings: [outer, ...holes] in [x, z], heightAt(x, z) → y, name } */
export function addDeck(deck) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of deck.rings[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  decks.push({ ...deck, x0, x1, z0, z1 });
}

const inRing = (x, z, ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
};
/** Decks covering a point: [{ deck, y }]. */
export function decksAt(x, z) {
  const out = [];
  for (const d of decks) {
    if (x < d.x0 || x > d.x1 || z < d.z0 || z > d.z1 || !inRing(x, z, d.rings[0])) continue;
    if (d.rings.slice(1).some((r) => inRing(x, z, r))) continue;
    out.push({ deck: d, y: d.heightAt(x, z) });
  }
  return out;
}

export function floorAt(x, z, y = Infinity) {
  let best = groundAt(x, z);
  for (const d of decksAt(x, z)) if (d.y <= y + STEP_UP && d.y > best) best = d.y;
  return best;
}
export const topFloorAt = (x, z) => floorAt(x, z, Infinity);

/** Heights for a polyline. Each point takes the level closest to the previous one, so a road under a
 *  bridge stays below and a road on the bridge stays above. */
export function profile(points, onDeck = false) {
  let last = null;
  return points.map(([x, z]) => {
    const levels = [groundAt(x, z), ...decksAt(x, z).map((d) => d.y)];
    if (last === null) last = onDeck ? Math.max(...levels) : levels[0];
    else last = levels.reduce((a, b) => (Math.abs(b - last) < Math.abs(a - last) ? b : a));
    return last;
  });
}

// --------------------------------------------------------------------------- mesh

const CELLS = 64; // per chunk side
const STRIDES = [1, 2, 4, 8];

function chunkIndices(cols, rows, stride, skip) {
  const idx = [], n = cols + 1;
  const at = (c, r) => r * n + c;
  for (let r = 0; r < rows; r += stride) {
    for (let c = 0; c < cols; c += stride) {
      const c1 = Math.min(cols, c + stride), r1 = Math.min(rows, r + stride);
      if (skip?.has(r * n + c)) continue;
      idx.push(at(c, r), at(c1, r1), at(c1, r), at(c, r), at(c, r1), at(c1, r1));
    }
  }
  // Skirts hang below each side to hide cracks between levels of detail.
  const base = n * (rows + 1);
  let s = base;
  const side = (list) => {
    for (let i = 0; i < list.length - stride; i += stride) {
      const a = list[i], b = list[Math.min(list.length - 1, i + stride)];
      idx.push(a, b, s + i, b, s + Math.min(list.length - 1, i + stride), s + i, a, s + i, b, b, s + i, s + Math.min(list.length - 1, i + stride));
    }
    s += list.length;
  };
  const range = (k, f) => Array.from({ length: k + 1 }, (_, i) => f(i));
  side(range(cols, (c) => at(c, 0)));
  side(range(cols, (c) => at(c, rows)));
  side(range(rows, (r) => at(0, r)));
  side(range(rows, (r) => at(cols, r)));
  return idx;
}

/** The piece of ring on one side of the cell's diagonal: u ≥ v when half is 1. */
function halfOf(ring, half) {
  const out = [], f = ([u, v]) => (u - v) * half;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], a = f(p), b = f(q);
    if (a >= 0) out.push(p);
    if (a * b < 0) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  });
  return out;
}

/**
 * The land as culled, level-of-detail chunks. Call update(eye, near) each time the view moves: `near`
 * is the distance kept at full detail (pass Infinity for a close overhead view, 0 for a distant one).
 */
export function createTerrainMesh(material) {
  const { x0, z0, step, cols, rows, h } = grid;
  const group = new THREE.Group();
  const cache = new Map();
  const H = (c, r) => h[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))];
  for (let r0 = 0; r0 < rows - 1; r0 += CELLS) {
    for (let c0 = 0; c0 < cols - 1; c0 += CELLS) {
      const nc = Math.min(CELLS, cols - 1 - c0), nr = Math.min(CELLS, rows - 1 - r0);
      const position = [], normal = [];
      const vert = (c, r, drop = 0) => {
        position.push(x0 + (c0 + c) * step, H(c0 + c, r0 + r) - drop, z0 + (r0 + r) * step);
        let dx = H(c0 + c - 1, r0 + r) - H(c0 + c + 1, r0 + r), dz = H(c0 + c, r0 + r - 1) - H(c0 + c, r0 + r + 1);
        const i = (r0 + r) * cols + c0 + c;
        if (split.has(i) || split.has(i - 1) || split.has(i - cols) || split.has(i - cols - 1)) { // do not slope across a wall
          const y = H(c0 + c, r0 + r), flat = (p, q) => 2 * (Math.abs(p) < Math.abs(q) ? p : q);
          dx = flat(H(c0 + c - 1, r0 + r) - y, y - H(c0 + c + 1, r0 + r)); dz = flat(H(c0 + c, r0 + r - 1) - y, y - H(c0 + c, r0 + r + 1));
        }
        const k = 1 / Math.hypot(dx, 2 * step, dz);
        normal.push(dx * k, 2 * step * k, dz * k);
      };
      for (let r = 0; r <= nr; r++) for (let c = 0; c <= nc; c++) vert(c, r);
      for (let c = 0; c <= nc; c++) vert(c, 0, 4);
      for (let c = 0; c <= nc; c++) vert(c, nr, 4);
      for (let r = 0; r <= nr; r++) vert(0, r, 4);
      for (let r = 0; r <= nr; r++) vert(nc, r, 4);
      // Cells cut by a wall get their own triangles, on vertices after the skirts.
      const cut = new Set(), extra = [];
      for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
        const parts = split.get((r0 + r) * cols + c0 + c);
        if (!parts) continue;
        cut.add(r * (nc + 1) + c);
        for (const p of parts) for (const half of [1, -1]) {
          const poly = halfOf(p.ring, half);
          if (poly.length < 3) continue;
          const gu = half > 0 ? p.b - p.a : p.e - p.d, gv = half > 0 ? p.e - p.b : p.d - p.a, k = 1 / Math.hypot(gu, step, gv), first = position.length / 3;
          for (const [u, v] of poly) { position.push(x0 + (c0 + c + u) * step, p.a + gu * u + gv * v, z0 + (r0 + r + v) * step); normal.push(-gu * k, step * k, -gv * k); }
          for (const t of THREE.ShapeUtils.triangulateShape(poly.map(([u, v]) => new THREE.Vector2(u, v)), [])) {
            const [i, j, l] = t, area = (poly[j][0] - poly[i][0]) * (poly[l][1] - poly[i][1]) - (poly[j][1] - poly[i][1]) * (poly[l][0] - poly[i][0]);
            extra.push(first + i, first + (area > 0 ? l : j), first + (area > 0 ? j : l));
          }
        }
      }
      const key = `${nc}_${nr}`;
      if (!cache.has(key)) cache.set(key, STRIDES.map((s) => new THREE.Uint16BufferAttribute(chunkIndices(nc, nr, s), 1)));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
      const lods = cut.size ? [new THREE.Uint16BufferAttribute([...chunkIndices(nc, nr, 1, cut), ...extra], 1), ...cache.get(key).slice(1)] : cache.get(key);
      g.setIndex(lods[0]);
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, material);
      mesh.receiveShadow = true;
      mesh.userData.lods = lods;
      group.add(mesh);
    }
  }
  const update = (eye, near = 160) => {
    for (const mesh of group.children) {
      const { center, radius } = mesh.geometry.boundingSphere;
      const d = Math.max(0, Math.hypot(center.x - eye.x, center.z - eye.z) - radius);
      const level = near === Infinity ? 0 : d <= near ? 0 : d < near * 2 + 100 ? 1 : d < near * 4 + 300 ? 2 : 3;
      const index = mesh.userData.lods[level];
      if (mesh.geometry.index !== index) mesh.geometry.setIndex(index);
    }
  };
  return { group, update };
}
