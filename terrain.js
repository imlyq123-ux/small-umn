import * as THREE from './vendor/three.module.js';

// The land itself. y = 0 is the Northrop Mall lawn; the river is about 33 m below.
//
// Everything that stands on the ground asks this module how high the ground is:
//   groundAt(x, z)            bare earth, ignoring bridges
//   floorAt(x, z, y)          highest walkable level not more than a step above y (earth or a deck)
//   topFloorAt(x, z)          highest walkable level, for vehicles on bridges
//   addDeck(deck)             register a bridge, skyway or raised plaza as walkable
//   buildingBase(id)          ground level the building's LiDAR heights are measured from
//   profile(points, startOnDeck) [x, z] line → heights along it, staying on one level continuously

const STEP_UP = 0.6;
let grid; // { x0, z0, step, cols, rows, river, base, h: Float32Array }
let walled; // 1 for cells that split() has pieces for
const DECK_CELL = 24, deckCells = new Map(); // decks filed by the squares they touch
const deckKey = (x, z) => Math.floor(x / DECK_CELL) * 4096 + Math.floor(z / DECK_CELL);

// Some servers already unpack .gz files; only decompress when the gzip marker is there.
export async function unpack(buffer) {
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
  walled = new Uint8Array(n);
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
    walled[n] = 1;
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
  let a, b, d, e;
  if (walled[i]) ({ a, b, d, e } = pieceAt(split.get(i), fu, fv));
  else { a = h[i]; b = h[i + 1]; d = h[i + cols]; e = h[i + cols + 1]; }
  return fu > fv ? a + (b - a) * fu + (e - b) * fv : a + (d - a) * fv + (e - d) * fu;
}

/** deck: { rings: [outer, ...holes] in [x, z], heightAt(x, z) → y, name } */
export function addDeck(deck) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of deck.rings[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const d = { ...deck, x0, x1, z0, z1 };
  for (let i = Math.floor(x0 / DECK_CELL); i <= Math.floor(x1 / DECK_CELL); i++) {
    for (let j = Math.floor(z0 / DECK_CELL); j <= Math.floor(z1 / DECK_CELL); j++) {
      const key = i * 4096 + j, list = deckCells.get(key);
      if (list) list.push(d); else deckCells.set(key, [d]);
    }
  }
}

const inRing = (x, z, ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
};
function onDeck(d, x, z) {
  if (x < d.x0 || x > d.x1 || z < d.z0 || z > d.z1 || !inRing(x, z, d.rings[0])) return false;
  for (let i = 1; i < d.rings.length; i++) if (inRing(x, z, d.rings[i])) return false;
  return true;
}
/** Decks covering a point: [{ deck, y }]. */
export function decksAt(x, z) {
  const out = [], near = deckCells.get(deckKey(x, z));
  if (near) for (const d of near) if (onDeck(d, x, z)) out.push({ deck: d, y: d.heightAt(x, z) });
  return out;
}

export function floorAt(x, z, y = Infinity) {
  let best = groundAt(x, z);
  const near = deckCells.get(deckKey(x, z));
  if (near) for (const d of near) {
    if (!onDeck(d, x, z)) continue;
    const top = d.heightAt(x, z);
    if (top <= y + STEP_UP && top > best) best = top;
  }
  return best;
}
export const topFloorAt = (x, z) => floorAt(x, z, Infinity);

/** Heights for a polyline. Each point takes the level closest to the previous one, so a road under a
 *  bridge stays below and a road on the bridge stays above. */
export function profile(points, startOnDeck = false) {
  let last = null;
  return points.map(([x, z]) => {
    const levels = [groundAt(x, z), ...decksAt(x, z).map((d) => d.y)];
    if (last === null) last = startOnDeck ? Math.max(...levels) : levels[0];
    else last = levels.reduce((a, b) => (Math.abs(b - last) < Math.abs(a - last) ? b : a));
    return last;
  });
}

// --------------------------------------------------------------------------- mesh

const CELLS = 64; // per chunk side
const ERRORS = [0.01, 0.04, 0.12, 0.35, 0.8, 1.8]; // metres a level of detail may be off // metres a level of detail may be off
const used = new Uint8Array((CELLS + 1) ** 2);

/**
 * Triangles of a chunk to within `tolerance` metres of its heights y (n per row). Square blocks that are flat enough
 * become fans around their middle; the fans take in every corner a neighbour uses, so there are no cracks. The grid
 * itself would be shaded several times over near the horizon, where its triangles are thinner than a pixel.
 */
function simplify(y, cols, rows, isCut, tolerance) {
  const n = cols + 1, idx = [], fans = [];
  used.fill(0);
  const flat = (c, r, size) => {
    const m = size / 2, a = y[r * n + c], b = y[r * n + c + size], d = y[(r + size) * n + c], e = y[(r + size) * n + c + size], o = y[(r + m) * n + c + m];
    for (let j = 0; j <= size; j++) {
      for (let i = 0; i <= size; i++) {
        if (i < size && j < size && isCut((r + j) * n + c + i)) return false;
        const u = i - m, v = j - m, wide = Math.abs(u) >= Math.abs(v), t = (wide ? Math.abs(u) : Math.abs(v)) / m;
        if (t === 0) continue;
        const f = ((wide ? v : u) / t + m) / size, p = wide ? (u > 0 ? b : a) : v > 0 ? d : a, q = wide ? (u > 0 ? e : d) : v > 0 ? e : b;
        if (Math.abs(o + t * (p + (q - p) * f - o) - y[(r + j) * n + c + i]) > tolerance) return false;
      }
    }
    return true;
  };
  const visit = (c, r, size) => {
    if (c >= cols || r >= rows) return;
    if (size > 1 && (c + size > cols || r + size > rows || !flat(c, r, size))) {
      const m = size / 2;
      visit(c, r, m); visit(c + m, r, m); visit(c, r + m, m); visit(c + m, r + m, m);
      return;
    }
    const a = r * n + c, b = a + size, d = a + size * n, e = d + size;
    used[a] = used[b] = used[d] = used[e] = 1;
    if (size > 1) fans.push(c, r, size);
    else if (!isCut(a)) idx.push(a, e, b, a, d, e); // split from its low corner to its high one, like groundAt
  };
  for (let r = 0; r < rows; r += CELLS) for (let c = 0; c < cols; c += CELLS) visit(c, r, CELLS);
  for (let k = 0; k < fans.length; k += 3) {
    const size = fans[k + 2], first = fans[k + 1] * n + fans[k], o = first + (size / 2) * (n + 1);
    let last = first;
    for (const [step, from] of [[n, first], [1, first + size * n], [-n, first + size * n + size], [-1, first + size]]) {
      for (let i = 1, at = from + step; i <= size; i++, at += step) if (used[at]) { idx.push(o, last, at); last = at; }
    }
  }
  // Skirts hang below each side to hide cracks between levels of detail.
  let s = n * (rows + 1);
  for (const [first, step, count] of [[0, 1, cols], [rows * n, 1, cols], [0, n, rows], [cols, n, rows]]) {
    for (let i = 0, k = 1; k <= count; k++) {
      const a = first + i * step, b = first + k * step;
      if (!used[b]) continue;
      idx.push(a, b, s + i, b, s + k, s + i, a, s + i, b, b, s + i, s + k);
      i = k;
    }
    s += count + 1;
  }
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

const freed = function () { this.array = null; }; // the graphics card has it now
/** Four normalised shorts per corner: Direct3D has no other 16-bit kind, and drivers convert the rest anew for every draw. */
function setPacked(geometry, position, normal) {
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 4, true).onUpload(freed));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true).onUpload(freed));
}
const QUANTUM = 1 / 256; // metres; vertices are stored as 16-bit steps from the middle of their chunk

/**
 * The land as culled, level-of-detail chunks. Call update(eye, error, growth) each time the view moves: heights may be
 * off by `error` metres, plus `growth` for every metre away from the eye. Chunks sit at their own middles, so three.js
 * can draw the nearest first; userData holds { x, z, radius }. gather() then swaps distant ones for merged blocks in `far`.
 */
export function createTerrainMesh(material) {
  const { x0, z0, step, cols, rows, h } = grid;
  const group = new THREE.Group();
  const beside = new Uint8Array(cols * rows); // corners of cells cut by a wall
  for (const i of split.keys()) beside[i] = beside[i + 1] = beside[i + cols] = beside[i + cols + 1] = 1;
  const flat = (p, q) => 2 * (Math.abs(p) < Math.abs(q) ? p : q);
  const up = new THREE.Vector3();
  /** Normal at a grid corner. */
  const lean = (C, i) => {
    const y = h[i], w = h[C ? i - 1 : i], e = h[C < cols - 1 ? i + 1 : i], n = h[i >= cols ? i - cols : i], s = h[i + cols < h.length ? i + cols : i];
    // do not slope across a wall
    return (beside[i] ? up.set(flat(w - y, y - e), 2 * step, flat(n - y, y - s)) : up.set(w - e, 2 * step, n - s)).normalize();
  };
  for (let r0 = 0; r0 < rows - 1; r0 += CELLS) {
    for (let c0 = 0; c0 < cols - 1; c0 += CELLS) {
      const nc = Math.min(CELLS, cols - 1 - c0), nr = Math.min(CELLS, rows - 1 - r0), n = nc + 1, grown = [];
      let low = Infinity, high = -Infinity;
      // Cells cut by a wall get their own triangles, on vertices after the skirts.
      const cut = new Set(), extra = [], plain = n * (nr + 1) + 2 * n + 2 * (nr + 1);
      for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
        const i = (r0 + r) * cols + c0 + c;
        if (!walled[i]) continue;
        cut.add(r * n + c);
        for (const p of split.get(i)) for (const half of [1, -1]) {
          const poly = halfOf(p.ring, half);
          if (poly.length < 3) continue;
          const gu = half > 0 ? p.b - p.a : p.e - p.d, gv = half > 0 ? p.e - p.b : p.d - p.a, k = 1 / Math.hypot(gu, step, gv), first = plain + grown.length;
          for (const [u, v] of poly) grown.push([(c + u) * step, p.a + gu * u + gv * v, (r + v) * step, -gu * k, step * k, -gv * k]);
          for (const t of THREE.ShapeUtils.triangulateShape(poly.map(([u, v]) => new THREE.Vector2(u, v)), [])) {
            const [i, j, l] = t, area = (poly[j][0] - poly[i][0]) * (poly[l][1] - poly[i][1]) - (poly[j][1] - poly[i][1]) * (poly[l][0] - poly[i][0]);
            extra.push(first + i, first + (area > 0 ? l : j), first + (area > 0 ? j : l));
          }
        }
      }
      for (let r = 0; r <= nr; r++) for (let c = 0; c <= nc; c++) { const y = h[(r0 + r) * cols + c0 + c]; low = Math.min(low, y); high = Math.max(high, y); }
      for (const g of grown) { low = Math.min(low, g[1]); high = Math.max(high, g[1]); }
      const mx = (nc * step) / 2, my = Math.round((low + high) / 2), mz = (nr * step) / 2, total = plain + grown.length;
      const position = new Int16Array(total * 4), normal = new Int16Array(total * 4);
      let o = 0;
      const put = (x, y, z, a, b, c) => {
        position[o] = Math.round((x - mx) / QUANTUM); position[o + 1] = Math.round((y - my) / QUANTUM); position[o + 2] = Math.round((z - mz) / QUANTUM);
        normal[o] = a * 32767; normal[o + 1] = b * 32767; normal[o + 2] = c * 32767;
        o += 4;
      };
      const vert = (c, r, drop) => {
        const C = c0 + c, i = (r0 + r) * cols + C, { x, y, z } = lean(C, i);
        put(c * step, h[i] - drop, r * step, x, y, z);
      };
      for (let r = 0; r <= nr; r++) for (let c = 0; c <= nc; c++) vert(c, r, 0);
      for (let c = 0; c <= nc; c++) vert(c, 0, 4);
      for (let c = 0; c <= nc; c++) vert(c, nr, 4);
      for (let r = 0; r <= nr; r++) vert(0, r, 4);
      for (let r = 0; r <= nr; r++) vert(nc, r, 4);
      for (const g of grown) put(...g);

      const g = new THREE.BufferGeometry();
      setPacked(g, position, normal);
      const radius = Math.hypot(mx, mz, (high - low) / 2 + 4);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius / QUANTUM / 32767);
      const mesh = new THREE.Mesh(g, material);
      mesh.position.set(x0 + c0 * step + mx, my, z0 + r0 * step + mz);
      mesh.scale.setScalar(QUANTUM * 32767);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      mesh.userData = { lods: [], c0, r0, nc, nr, cut, extra, level: -1, x: mesh.position.x, z: mesh.position.z, radius };
      group.add(mesh);
    }
  }
  const heights = new Float32Array((CELLS + 1) ** 2);
  const index = ({ lods, c0, r0, nc, nr, cut, extra }, level) => {
    if (!lods[level]) {
      for (let r = 0, o = 0; r <= nr; r++) for (let c = 0; c <= nc; c++, o++) heights[o] = h[(r0 + r) * cols + c0 + c];
      const walls = ERRORS[level] < 0.2; // from farther off a wall may as well be a steep slope
      const idx = simplify(heights, nc, nr, (i) => walls && cut.has(i), ERRORS[level]);
      if (walls) for (const i of extra) idx.push(i);
      lods[level] = new THREE.Uint16BufferAttribute(idx, 1);
    }
    return lods[level];
  };

  // Far away sixteen chunks are drawn as one: hundreds of small draw calls cost more than their triangles.
  const far = new THREE.Group(), blocks = new Map(), FAR = 3, COARSE = 1 / 64;
  for (const mesh of group.children) {
    const { c0, r0 } = mesh.userData, key = `${Math.floor(c0 / CELLS / 4)}_${Math.floor(r0 / CELLS / 4)}`;
    if (!blocks.has(key)) blocks.set(key, { chunks: [], meshes: [], shown: null });
    blocks.get(key).chunks.push(mesh);
  }
  function merge({ chunks }, level) {
    const verts = [], idx = [], map = new Int32Array((CELLS + 1) ** 2 + 4 * (CELLS + 1));
    let x0b = Infinity, x1b = -Infinity, z0b = Infinity, z1b = -Infinity, low = Infinity, high = -Infinity;
    for (const { userData } of chunks) {
      const { c0, r0, nc, nr } = userData, n = nc + 1, plain = n * (nr + 1);
      map.fill(-1);
      for (const k of index(userData, level).array) {
        if (map[k] < 0) {
          let c = k % n, r = Math.floor(k / n), drop = 0;
          if (k >= plain) { // skirts, in the order they were added
            const i = k - plain, j = i - 2 * n;
            drop = 4;
            [c, r] = i < n ? [i, 0] : i < 2 * n ? [i - n, nr] : j <= nr ? [0, j] : [nc, j - nr - 1];
          }
          const C = c0 + c, i = (r0 + r) * cols + C, y = h[i] - drop, x = x0 + C * step, z = z0 + (r0 + r) * step, v = lean(C, i);
          map[k] = verts.length / 6;
          verts.push(x, y, z, v.x, v.y, v.z);
          x0b = Math.min(x0b, x); x1b = Math.max(x1b, x); z0b = Math.min(z0b, z); z1b = Math.max(z1b, z); low = Math.min(low, y); high = Math.max(high, y);
        }
        idx.push(map[k]);
      }
    }
    const mx = (x0b + x1b) / 2, my = Math.round((low + high) / 2), mz = (z0b + z1b) / 2, count = verts.length / 6;
    const position = new Int16Array(count * 4), normal = new Int16Array(count * 4);
    for (let i = 0, o = 0, k = 0; i < count; i++, o += 4, k += 6) {
      position[o] = Math.round((verts[k] - mx) / COARSE); position[o + 1] = Math.round((verts[k + 1] - my) / COARSE); position[o + 2] = Math.round((verts[k + 2] - mz) / COARSE);
      for (let j = 0; j < 3; j++) normal[o + j] = verts[k + 3 + j] * 32767;
    }
    const g = new THREE.BufferGeometry();
    setPacked(g, position, normal);
    g.setIndex(idx);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(x1b - mx, z1b - mz, (high - low) / 2) / COARSE / 32767);
    const mesh = new THREE.Mesh(g, material);
    mesh.position.set(mx, my, mz);
    mesh.scale.setScalar(COARSE * 32767);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    far.add(mesh);
    return mesh;
  }
  /** Which chunks to show one by one; call after materials changed. busy(i) is true for chunks that need treatment of their own. */
  const gather = (busy) => {
    let built = 0;
    for (const b of blocks.values()) {
      let level = ERRORS.length - 1;
      for (const m of b.chunks) level = m.material !== b.chunks[0].material || busy(m) ? 0 : Math.min(level, m.userData.level);
      let mesh = null;
      if (level >= FAR && (b.meshes[level] || built++ < 2)) mesh = b.meshes[level] ??= merge(b, level);
      if (mesh) mesh.material = b.chunks[0].material;
      if (mesh === b.shown) continue;
      if (b.shown) b.shown.visible = false;
      if (mesh) mesh.visible = true;
      if (!mesh !== !b.shown) for (const m of b.chunks) m.visible = !mesh;
      b.shown = mesh;
    }
  };
  const update = (eye, error, growth) => {
    for (const mesh of group.children) {
      const { x, z, radius, level } = mesh.userData;
      const allowed = error + growth * Math.max(0, Math.hypot(x - eye.x, z - eye.z) - radius);
      let next = ERRORS.length - 1;
      while (next && ERRORS[next] > allowed) next--;
      if (next !== level) { mesh.userData.level = next; mesh.geometry.setIndex(index(mesh.userData, next)); }
    }
  };
  return { group, far, update, gather };
}
