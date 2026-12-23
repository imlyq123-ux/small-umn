import * as THREE from './vendor/three.module.js';
import { addDeck, buildingBase, groundAt } from './terrain.js';
import { MAT, PATTERN, ROOM, createSolidMaterial, createWallMaterial, facadeFor, finishStyles, styleRow, uniforms } from './facades.js';
import { LANDMARKS } from './landmarks.js';
import { chapterHouse } from './houses.js';
import { EXTRAS, SignSheet, balcony, dormer, rampFront, serviceWall, shopfronts } from './shopfronts.js';

// All buildings are merged into chunk meshes for frustum culling. Walls share one façade shader;
// everything that projects (cornices, portals, steps, roofs, columns) is real geometry in a second,
// textured material. Heights inside this file are relative to each building's own ground level.

const CHUNK = 240;
export const PARAPET = 0.8;
const DETAIL_RANGE = 260; // metres at which doors, brackets and roof clutter appear when walking
const DETAIL_SCALE = 2.2; // pixels per metre at which they appear on the map

export function setBuildingNight(v) { uniforms.uNight.value = v; }
/** Daylight mirrored by the windows (0–1). Only used while the scene has no environment map. */
export function setBuildingGlare(v) { uniforms.uGlare.value = v; }
export function setBuildingSnow(v) { uniforms.uSnow.value = v; }

const hexCache = new Map();
export function rgb(hex) {
  let c = hexCache.get(hex);
  if (!c) {
    const n = parseInt(hex.slice(1), 16);
    c = [n >> 16, (n >> 8) & 255, n & 255];
    hexCache.set(hex, c);
  }
  return c;
}
export const shade = (hex, f) => `#${rgb(hex).map((v) => Math.min(255, Math.round(v * f)).toString(16).padStart(2, '0')).join('')}`;
// Aerial photo colours already include sunlight; darken them to act as surface colours.
export const ROOF_ALBEDO = 0.78;

function seeded(id) {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// --------------------------------------------------------------------------- geometry batches

/** Number list that grows in place; far cheaper than an array for millions of values. */
class Grow {
  constructor(Type = Float32Array) { this.data = new Type(4096); this.length = 0; }
  room(n) {
    if (this.length + n > this.data.length) { const next = new this.data.constructor(Math.max(this.data.length * 2, this.length + n)); next.set(this.data); this.data = next; }
    const at = this.length;
    this.length += n;
    return at;
  }
  push(...values) { const at = this.room(values.length); for (let i = 0; i < values.length; i++) this.data[at + i] = values[i]; }
  done() { return this.data.slice(0, this.length); }
}
const solidArrays = () => ({ position: new Grow(), normal: new Grow(Int8Array), aColor: new Grow(Uint8Array) }); // normals in groups of four, to stay aligned

class Batch {
  constructor() {
    this.y = 0; // ground level of the building being added
    this.wall = { position: new Grow(), normal: new Grow(Int8Array), aWall: new Grow(), aCell: new Grow(), aGround: new Grow(), aRow: new Grow(), index: new Grow(Uint32Array) };
    this.coarse = solidArrays();
    this.fine = solidArrays();
    this.lace = solidArrays(); // railings: near only, no shadow
    this.solid = this.coarse;
  }

  /** Send geometry to the part that is only drawn near the viewer. */
  detail(draw) { this.solid = this.fine; draw(); this.solid = this.coarse; }

  /** Upright bars filling the quad abcd, seen from both sides. */
  bars(a, b, c, d, hex, out) { const was = this.solid; this.solid = this.lace; this.quad(a, b, c, d, hex, MAT.bars, out); this.solid = was; }

  wallQuad(a, b, y0, y1, n, u0, u1, cell, ground, row, origin) {
    if (y1 - y0 < 0.02) return;
    const w = this.wall, base = w.position.length / 3;
    for (const [p, y, u] of [[a, y0, u0], [b, y0, u1], [b, y1, u1], [a, y1, u0]]) {
      w.position.push(p[0], y + this.y, p[1]);
      w.normal.push(n[0] * 127, 0, n[1] * 127, 0);
      w.aWall.push(u, y - origin);
      w.aCell.push(...cell);
      w.aGround.push(...ground);
      w.aRow.push(row);
    }
    w.index.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  /** Triangle with an explicit normal; the winding follows the normal. */
  face(a, b, c, n, hex, mat = MAT.smooth) {
    const s = this.solid;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return;
    const m = n ?? [nx / len, ny / len, nz / len];
    const back = nx * m[0] + ny * m[1] + nz * m[2] < 0, col = rgb(hex);
    let i = s.position.room(9), j = s.normal.room(12), k = s.aColor.room(12);
    const P = s.position.data, N = s.normal.data, C = s.aColor.data;
    for (let v = 0; v < 3; v++) {
      const p = v === 0 ? a : (v === 1) === back ? c : b;
      P[i++] = p[0]; P[i++] = p[1] + this.y; P[i++] = p[2];
      N[j] = Math.round(m[0] * 127); N[j + 1] = Math.round(m[1] * 127); N[j + 2] = Math.round(m[2] * 127); j += 4;
      C[k++] = col[0]; C[k++] = col[1]; C[k++] = col[2]; C[k++] = mat;
    }
  }

  /** Quad facing `out` (a rough direction; the true normal is computed from the corners). */
  quad(a, b, c, d, hex, mat, out = [0, 1, 0]) {
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2], vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
    let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(...n);
    if (len < 1e-7) return;
    const k = (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0 ? -1 : 1) / len;
    n = n.map((v) => v * k);
    this.face(a, b, c, n, hex, mat);
    this.face(a, c, d, n, hex, mat);
  }

  /** Roof triangle: always faces up. */
  tri(a, b, c, hex, mat, out = [0, 1, 0]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(...n);
    if (len < 1e-7) return;
    const k = (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0 ? -1 : 1) / len;
    this.face(a, b, c, n.map((v) => v * k), hex, mat);
  }

  /** Append any three.js geometry in a flat colour. */
  add(geometry, hex, mat = MAT.smooth) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const s = this.solid, col = rgb(hex), p = g.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) s.position.push(p[i], p[i + 1] + this.y, p[i + 2]);
    const q = g.attributes.normal.array;
    for (let i = 0; i < q.length; i += 3) s.normal.push(Math.round(q[i] * 127), Math.round(q[i + 1] * 127), Math.round(q[i + 2] * 127), 0);
    for (let i = 0; i < g.attributes.position.count; i++) s.aColor.push(...col, mat);
  }

  box(x, y, z, w, h, d, hex, ry = 0, mat = MAT.smooth) {
    this.add(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y + h / 2, z), hex, mat);
  }

  cylinder(x, y, z, r0, r1, h, hex, sides = 12, mat = MAT.smooth) {
    this.add(new THREE.CylinderGeometry(r1, r0, h, sides).translate(x, y + h / 2, z), hex, mat);
  }

  /** Box in a wall's own axes: t along the wall, o outward. The hidden back face is left out. */
  slab(f, t0, t1, y0, y1, o0, o1, hex, mat = MAT.smooth) {
    if (t1 - t0 < 0.002 || y1 - y0 < 0.002) return;
    const p = (t, y, o) => f.at(t, y, o);
    const [tx, tz] = f.t, [nx, nz] = f.n;
    this.quad(p(t0, y0, o1), p(t1, y0, o1), p(t1, y1, o1), p(t0, y1, o1), hex, mat, [nx, 0, nz]);
    this.quad(p(t0, y1, o0), p(t1, y1, o0), p(t1, y1, o1), p(t0, y1, o1), hex, mat, [0, 1, 0]);
    this.quad(p(t0, y0, o0), p(t1, y0, o0), p(t1, y0, o1), p(t0, y0, o1), hex, mat, [0, -1, 0]);
    this.quad(p(t0, y0, o0), p(t0, y0, o1), p(t0, y1, o1), p(t0, y1, o0), hex, mat, [-tx, 0, -tz]);
    this.quad(p(t1, y0, o0), p(t1, y0, o1), p(t1, y1, o1), p(t1, y1, o0), hex, mat, [tx, 0, tz]);
  }

  /** Extrude a flat outline of [t, y] points from o0 to o1 along the wall's outward axis. */
  extrude(f, outline, o0, o1, hex, mat = MAT.smooth) {
    const v2 = outline.map(([t, y]) => new THREE.Vector2(t, y));
    for (const tri of THREE.ShapeUtils.triangulateShape(v2, [])) {
      this.tri(...tri.map((i) => f.at(outline[i][0], outline[i][1], o1)), hex, mat, [f.n[0], 0, f.n[1]]);
    }
    const cw = THREE.ShapeUtils.area(v2) < 0 ? -1 : 1;
    outline.forEach((a, i) => {
      const b = outline[(i + 1) % outline.length];
      const out = [(b[1] - a[1]) * cw, -(b[0] - a[0]) * cw];
      this.quad(f.at(a[0], a[1], o0), f.at(b[0], b[1], o0), f.at(b[0], b[1], o1), f.at(a[0], a[1], o1), hex, mat,
        [f.t[0] * out[0], out[1], f.t[1] * out[0]]);
    });
  }

  /** Moulding: sweep a profile of [outward, y] points around a ring; `skip(i)` leaves edges out. */
  sweep(ring, profile, y, hex, mat = MAT.smooth, skip = () => false) {
    const n = ring.length;
    const rings = profile.map(([o]) => offsetRing(ring, o));
    for (let i = 0; i < n; i++) {
      if (skip(i)) continue;
      const j = (i + 1) % n;
      const L = Math.hypot(ring[j][0] - ring[i][0], ring[j][1] - ring[i][1]);
      if (L < 0.05) continue;
      const out = [(ring[j][1] - ring[i][1]) / L, -(ring[j][0] - ring[i][0]) / L];
      for (let k = 0; k < profile.length - 1; k++) {
        const [o0, y0] = profile[k], [o1, y1] = profile[k + 1];
        const dir = [out[0] * (y1 - y0), o0 - o1, out[1] * (y1 - y0)];
        const [a, b, c, d] = [rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]];
        this.quad([a[0], y + y0, a[1]], [b[0], y + y0, b[1]], [c[0], y + y1, c[1]], [d[0], y + y1, d[1]], hex, mat, dir);
      }
    }
  }

  build(group, mats) {
    const meshes = [];
    const make = (src, spec, mat, shadow = true) => {
      if (!src.position.length) return null;
      const g = new THREE.BufferGeometry();
      for (const [name, size, normalized] of spec) g.setAttribute(name, new THREE.BufferAttribute(src[name].done(), size, normalized));
      if (src.index) g.setIndex(new THREE.BufferAttribute(src.index.done(), 1));
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      g.computeBoundingSphere();
      group.add(mesh);
      meshes.push(mesh);
      return mesh;
    };
    const base = [['position', 3, false], ['normal', 4, true]];
    make(this.wall, [...base, ['aWall', 2, false], ['aCell', 4, false], ['aGround', 4, false], ['aRow', 1, false]], mats.wall);
    const colour = ['aColor', 4, true];
    make(this.coarse, [...base, colour], mats.solid);
    return [make(this.fine, [...base, colour], mats.solid), make(this.lace, [...base, colour], mats.solid, false)].filter(Boolean);
  }
}

/** Axes of a wall running from a to b with the outside on n's side. */
export function wallFrame(a, b, n, y = 0) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  return { a, t, n, L, at: (u, h, o) => [a[0] + t[0] * u + n[0] * o, y + h, a[1] + t[1] * u + n[1] * o] };
}

// --------------------------------------------------------------------------- footprint helpers

export function cleanRing(ring, clockwise) {
  const pts = ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.05;
  });
  let area = 0;
  pts.forEach(([x, z], i) => {
    const [nx, nz] = pts[(i + 1) % pts.length];
    area += x * nz - nx * z;
  });
  return (area > 0) === clockwise ? pts : pts.reverse();
}

function insideRing([x, z], ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}
export const insideLevel = (p, t) => insideRing(p, t.footprint) && !(t.holes ?? []).some((h) => insideRing(p, h));

/** Move every edge outward by d with mitred corners. */
export function offsetRing(ring, d) {
  const n = ring.length;
  return ring.map((p, i) => {
    const a = ring[(i + n - 1) % n], b = ring[(i + 1) % n];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const n1 = [(p[1] - a[1]) / la, -(p[0] - a[0]) / la], n2 = [(b[1] - p[1]) / lb, -(b[0] - p[0]) / lb];
    const k = d / Math.max(0.35, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
  });
}

/** Inward offset, or null where the outline is too tight for it. */
function insetRing(ring, d) {
  const out = offsetRing(ring, -d), n = ring.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dot = (ring[j][0] - ring[i][0]) * (out[j][0] - out[i][0]) + (ring[j][1] - ring[i][1]) * (out[j][1] - out[i][1]);
    if (dot <= 0) return null;
  }
  return out;
}

export function capSurface(batch, outer, holes, y, hex, mat) {
  const v2 = (r) => r.map(([x, z]) => new THREE.Vector2(x, z));
  const all = [...outer, ...holes.flat()];
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2))) {
    batch.tri([all[a][0], y, all[a][1]], [all[b][0], y, all[b][1]], [all[c][0], y, all[c][1]], hex, mat);
  }
}

// --------------------------------------------------------------------------- walls

// Transit shelters that props.js draws in glass.
const BUS_SHELTERS = new Set(['way_158527421', 'way_426187424', 'way_1216689583', 'way_1530155997', 'way_1530155998']);
// Picnic and platform shelters: a roof on posts, not a building.
const OPEN_SHELTERS = new Set(['way_426187426', 'way_1530155999', 'way_158527423', 'way_160064702', 'way_923950240', 'way_1213473326', 'way_1213473327']);

function addShelter(batch, b) {
  const ring = cleanRing(b.footprint, true), h = Math.min(3.4, Math.max(2.7, b.height - 0.5)), steel = '#4a4e50';
  const floor = Math.max(...ring.map(([x, z]) => groundAt(x, z))) - batch.y, roof = offsetRing(ring, 0.25);
  capSurface(batch, roof, [], floor + h + 0.22, '#8d9092', MAT.seam);
  batch.sweep(roof, [[0, 0], [0, 0.22], [-0.4, 0.22]], floor + h, steel, MAT.paint);
  batch.sweep(roof, [[-0.4, 0], [0, 0]], floor + h, steel, MAT.paint);
  eachEdge(ring, () => false, (f) => {
    const n = Math.max(1, Math.round(f.L / 3.6));
    for (let i = 0; i < n; i++) batch.slab(f, 0.12 + (i * f.L) / n, 0.26 + (i * f.L) / n, floor - 0.8, floor + h, -0.3, -0.16, steel, MAT.paint);
  });
}

const NO_GROUND = -1e4;

function frontsOf(b) {
  const ring = b.footprint, ccw = ring.reduce((s, [x, z], i) => { const [p, q] = ring[(i + 1) % ring.length]; return s + x * q - p * z; }, 0) > 0;
  return ring.map((a, i) => {
    const e = ring[(i + 1) % ring.length], L = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1, t = [(e[0] - a[0]) / L, (e[1] - a[1]) / L], k = ccw ? 1 : -1;
    return { a, t, L, n: [t[1] * k, -t[0] * k], cls: b.walls?.[i] ?? 'r', shops: (b.shops ?? []).filter((s) => s[0] === i) };
  });
}

/** The mapped wall that a→b lies along: its class (see build_shops.py) and the shops on it. */
function frontOf(fronts, a, b, n) {
  const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  for (const e of fronts) {
    if (e.n[0] * n[0] + e.n[1] * n[1] < 0.96) continue;
    const dx = m[0] - e.a[0], dz = m[1] - e.a[1], u = dx * e.t[0] + dz * e.t[1];
    if (Math.abs(dx * e.n[0] + dz * e.n[1]) > 0.7 || u < 0 || u > e.L) continue;
    const shops = e.shops.map((s) => [s[0], (e.a[0] + e.t[0] * s[1] - a[0]) * t[0] + (e.a[1] + e.t[1] * s[1] - a[1]) * t[1], s[2], s[3]]).filter((s) => s[1] > -1 && s[1] < L + 1);
    return { cls: e.cls, shops };
  }
  return null;
}

/** Stretches of a long wall that were built, or are clad, differently: [from, to, kind]. */
function stretches(L, [wide, narrow], whole) {
  const pairs = Math.max(0, Math.round((L - wide) / (wide + narrow)));
  if (!pairs && !whole) return [[0, L, 0]];
  const k = L / (wide + pairs * (wide + narrow)), out = [];
  let u = 0;
  for (let i = 0; i < pairs * 2 + 1; i++) { const w = (i % 2 ? narrow : wide) * k; out.push([u, u + w, i]); u += w; }
  return out;
}

/** Upstand above a shop's street wall, so that a row of shops has no level skyline. */
function parapet(batch, f, u0, u1, y, spec, kind) {
  const c = (u0 + u1) / 2, w = u1 - u0, wall = spec.wall, m = spec.mat, stone = spec.trim;
  if (kind === 1) { // stepped, with a date stone
    batch.slab(f, u0, u1, y, y + 0.35, -0.3, 0.02, wall, m);
    batch.slab(f, c - w * 0.3, c + w * 0.3, y + 0.35, y + 0.85, -0.3, 0.02, wall, m);
    batch.slab(f, c - w * 0.3 - 0.05, c + w * 0.3 + 0.05, y + 0.85, y + 0.97, -0.36, 0.08, stone, MAT.smooth);
    for (const [p, q] of [[u0, c - w * 0.3 - 0.05], [c + w * 0.3 + 0.05, u1]]) batch.slab(f, p, q, y + 0.35, y + 0.46, -0.36, 0.08, stone, MAT.smooth);
    batch.slab(f, c - 0.7, c + 0.7, y - 0.1, y + 0.5, 0, 0.05, stone, MAT.smooth);
  } else if (kind === 2) { // low gable
    batch.extrude(f, [[c - w * 0.32, y], [c + w * 0.32, y], [c, y + 1.05]], -0.3, 0.02, wall, m);
    batch.slab(f, u0, u1, y, y + 0.12, -0.36, 0.08, stone, MAT.smooth);
  } else if (kind === 3) { // tall flat upstand on piers
    batch.slab(f, u0, u1, y, y + 0.75, -0.3, 0.02, wall, m);
    batch.slab(f, u0, u1, y + 0.75, y + 0.87, -0.36, 0.1, stone, MAT.smooth);
    batch.detail(() => { for (let t = u0 + 0.2; t < u1 - 0.1; t += 0.34) batch.slab(f, t, t + 0.17, y + 0.52, y + 0.75, 0.02, 0.09, wall, m); });
    for (const t of [u0, u1 - 0.4]) batch.slab(f, t, t + 0.4, y - 0.2, y + 1.05, -0.34, 0.12, wall, m);
  } else if (kind === 4) { // pressed-metal cornice
    batch.slab(f, u0, u1, y - 0.35, y + 0.1, 0, 0.18, stone, MAT.paint);
    batch.slab(f, u0 - 0.03, u1 + 0.03, y + 0.1, y + 0.26, -0.3, 0.42, stone, MAT.paint);
    batch.detail(() => { for (let t = u0 + 0.2; t < u1 - 0.1; t += 0.62) batch.slab(f, t, t + 0.14, y - 0.3, y + 0.1, 0.18, 0.38, stone, MAT.paint); });
  }
}

/** One vertical face of a building: shopfronts and changes of cladding, then the wall itself. */
export function addWall(batch, a, b, y0, y1, ctx, options = {}) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), { spec } = ctx;
  if (L < 0.05 || y1 - y0 < 0.05) return;
  if (!ctx.fronts || options.mechanical || !spec.city) { wallPiece(batch, a, b, y0, y1, ctx, options); return; }
  const n = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L], f = wallFrame(a, b, n), front = frontOf(ctx.fronts, a, b, n), cls = front?.cls ?? 'r';
  const rand = seeded(`${Math.round(a[0])},${Math.round(a[1])},${Math.round(L)}`), street = cls === 's' || front?.shops.length > 0;
  const at = (u, o = 0) => [a[0] + f.t[0] * u + n[0] * o, a[1] + f.t[1] * u + n[1] * o];
  const shop = front && L > 2.5 && (front.shops.length > 0 || (spec.shop && cls === 's' && L > 3.4));
  let from = y0;
  if (shop && y0 < 0.1 && (y1 > 3.2 || options.covered)) {
    from = y1 < ctx.shopH && !options.covered ? Math.max(3, y1 - 0.5) : ctx.shopH;
    shopfronts(batch, ctx.signs, f, from, { ...ctx, rand }, front.shops);
  } else if (shop && y0 < ctx.shopH) {
    from = Math.min(y1, ctx.shopH);
  }
  if (y1 - from < 0.05) return;
  if (spec.shop && !street) { // backs and party walls: few windows, much ironmongery
    const back = { ...ctx, spec: { ...spec, ground: 'plain', pattern: cls === 'p' || y1 < 7 ? 'plain' : 'back', bay: 5.2 } };
    wallPiece(batch, a, b, from, y1, back, options);
    if (y0 < 0.1 && cls !== 'p') serviceWall(batch, ctx.signs, f, 0, y1, { ...ctx, rand }, { ghost: true });
    return;
  }
  const module = spec.modules;
  if (!module || L < 9) {
    // A long shop block reads as several buildings side by side.
    const runs = spec.shop && street && L > 17 && y1 > ctx.main - 0.6 ? stretches(L, [11 + rand() * 4, 7 + rand() * 4], false) : [[0, L, 0]];
    for (const [u0, u1, i] of runs) {
      const own = i ? { ...spec, wall: spec.walls[(i + Math.floor(rand() * 2)) % spec.walls.length], pattern: spec.pattern === 'plain' ? 'plain' : ['sash', 'segmental', 'shopUpper', 'punched'][Math.floor(rand() * 4)] } : spec;
      wallPiece(batch, at(u0), at(u1), from, y1, i ? { ...ctx, spec: own } : ctx, options);
      if (spec.shop && street && !options.covered && y1 > Math.max(3.5, ctx.main - 0.6)) parapet(batch, f, u0, u1, y1, own, Math.floor(rand() * 5));
    }
    return;
  }
  // Recent apartment blocks: brick and board stretches in turn, bays standing forward, balconies.
  const first = Math.max(ctx.origin + ctx.storey, shop ? ctx.shopH : 0);
  if (from < first - 0.1) { wallPiece(batch, a, b, from, Math.min(first, y1), ctx, { ...options, covered: true }); from = Math.min(first, y1); }
  if (y1 - from < 1.5) { wallPiece(batch, a, b, from, y1, ctx, options); return; }
  for (const [u0, u1, i] of stretches(L, module.rhythm, false)) {
    const alt = i % 2 === 1, dress = alt ? module.alt : i % 4 === 2 && module.third ? module.third : module.main, o = alt ? module.out ?? 0.5 : 0;
    const open = !alt && module.balcony && u1 - u0 > 4 && (i / 2 + Math.floor(ctx.seed / 7)) % 2 === 0;
    const own = { ...spec, ...dress, pattern: open ? 'patio' : dress.pattern ?? (alt ? 'baywindow' : 'apartment'), bay: open ? 3.5 : dress.bay ?? spec.bay, ground: undefined, plinth: 0, city: false };
    wallPiece(batch, at(u0, o), at(u1, o), from, y1 + (alt ? 0.35 : 0), { ...ctx, spec: own }, { ...options, floating: true });
    if (alt) batch.slab(f, u0, u1, from, y1 + 0.35, -0.3, o - 0.04, own.wall, own.mat);
    if (alt) batch.slab(f, u0 - 0.05, u1 + 0.05, y1 + 0.35, y1 + 0.42, -0.35, o + 0.05, spec.trim, MAT.metal);
    if (open) {
      const bays = Math.max(1, Math.round((u1 - u0) / 3.5)), bay = (u1 - u0) / bays;
      for (let k = 1; k < 40; k++) {
        const y = ctx.origin + k * ctx.storey;
        if (y < from - 0.1) continue;
        if (y + 2.6 > y1) break;
        for (let j = 0; j < bays; j++) balcony(batch, f, u0 + bay * (j + 0.5), y + 0.06, Math.min(2.9, bay - 0.3), 1.45, module.balcony, module.rail ?? '#2b2c2d');
      }
    }
  }
}

/** Base course, ground storey, repeated storeys aligned to the ground. */
function wallPiece(batch, a, b, y0, y1, ctx, { mechanical = false, covered = false, floating = false } = {}) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 0.05 || y1 - y0 < 0.05) return;
  const n = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
  const override = ctx.spec.faces?.(n, a, b);
  const spec = override ? { ...ctx.spec, ...override } : ctx.spec;
  const { origin, storey, seed } = ctx;
  const grounded = y0 < 0.1 && !floating;

  // Earth along the foot of the wall, in short pieces where it is uneven.
  const at = (u) => [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L];
  const earth = (u) => { const p = at(u); return groundAt(p[0] + n[0] * 0.4, p[1] + n[1] * 0.4) - batch.y; };
  let cuts = [0, L], low = y0;
  if (grounded) {
    const steps = Math.max(1, Math.ceil(L / 3)), g = Array.from({ length: steps + 1 }, (_, i) => earth((L * i) / steps));
    low = Math.min(...g, 0);
    if (Math.max(...g) - low > 0.35 && L > 9) cuts = Array.from({ length: Math.ceil(L / 9) + 1 }, (_, i) => (L * i) / Math.ceil(L / 9));
  }

  const put = (from, to, pattern, s = spec, bay = 4, cellStorey = storey) => {
    if (to - from < 0.02) return;
    let p = typeof pattern === 'string' ? PATTERN[pattern] : pattern;
    // Low storeys get lower windows; one that does not fit would be left out altogether.
    if (p.h < 40 && (p.sill ?? 0.9) + p.h > cellStorey - 0.12) p = { ...p, sill: Math.min(p.sill ?? 0.9, cellStorey * 0.3), h: cellStorey - 0.2 - Math.min(p.sill ?? 0.9, cellStorey * 0.3) };
    const row = styleRow(s, p);
    for (let i = 0; i < cuts.length - 1; i++) {
      const [u0, u1] = [cuts[i], cuts[i + 1]];
      let ground = [NO_GROUND, 0];
      let foot = from;
      if (from < 6 && !floating) {
        const g0 = earth(u0), g1 = earth(u1), slope = (g1 - g0) / (u1 - u0);
        ground = [g0 - slope * u0 - origin, slope];
        if (grounded && from <= low + 0.01) foot = Math.min(earth(u0), earth(u1), earth((u0 + u1) / 2)) - 0.5;
      }
      batch.wallQuad(at(u0), at(u1), foot, to, n, u0, u1, [bay, cellStorey, from - origin, to - origin], [...ground, L, seed], row, origin);
    }
  };
  if (mechanical) {
    put(y0, y1, 'plain', { ...spec, wall: '#8b8d8b', mat: MAT.rib });
    return;
  }
  const opening = PATTERN[spec.pattern] ?? PATTERN.plain;
  const bays = L < Math.min(spec.bay * 0.62, (opening.w < 40 ? opening.w ?? 1 : 1.5) + 0.9) ? 0 : Math.max(1, Math.round(L / spec.bay));
  const bay = bays ? L / bays : 4;
  const top = y1;
  let y = y0;
  if (grounded) {
    // Where the land falls away by a storey or more, the storeys carry on below the entrance level.
    const drop = Math.max(0, Math.ceil((spec.plinth - low - 1.6) / storey));
    const foot = Math.min(top, spec.plinth ?? 0);
    if (drop && bays) {
      put(low, foot, spec.low ?? (spec.ground && spec.ground !== 'curtain' ? spec.ground : spec.pattern), spec, bay);
    } else if (spec.plinth || low < 0) {
      put(low, foot, 'plain', { ...spec, wall: spec.plinthColor ?? spec.trim, mat: spec.plinthMat ?? spec.trimMat ?? (spec.plinth > 0.9 ? MAT.ashlar : MAT.smooth) });
    }
    y = foot;
  }
  if (!bays) { put(y, top, 'plain'); return; }
  // Storeys count from the ground, so windows line up across stepped roofs.
  let k = Math.max(0, Math.ceil((y - origin) / storey - 0.15));
  const start = Math.min(top, Math.max(y, origin + k * storey));
  put(y, start, 'plain');
  y = start;
  const last = Math.floor((top - (covered ? 0 : spec.crown ?? 0) - origin) / storey + 0.12);
  if (k === 0 && last > 0 && spec.ground) {
    const end = Math.min(top, origin + storey);
    put(y, end, spec.ground, spec, bay);
    y = end;
    k = 1;
  }
  if (last > k) {
    const end = Math.min(top, origin + last * storey);
    if (spec.attic && last - k > 1 && !covered) {
      put(y, end - storey, spec.pattern, spec, bay);
      put(end - storey, end, spec.attic, spec, bay);
    } else {
      put(y, end, spec.pattern, spec, bay);
    }
    y = end;
  }
  put(y, top, 'plain');
}

// Mouldings as [outward, height] from bottom to top.
export const CORNICE = {
  classical: [[0, -1.5], [0.09, -1.46], [0.09, -1.02], [0.16, -0.98], [0.16, -0.62], [0.24, -0.56], [0.24, -0.4], [0.72, -0.38], [0.74, -0.2], [0.86, -0.04], [0.86, 0.04], [-0.45, 0.1]],
  brick: [[0, -0.95], [0.06, -0.95], [0.06, -0.7], [0.12, -0.7], [0.12, -0.45], [0.2, -0.45], [0.2, -0.12]],
  brickCap: [[0.2, -0.12], [0.27, -0.12], [0.27, 0.06], [-0.45, 0.1]],
  coping: [[0, -0.26], [0.07, -0.26], [0.07, 0.03], [-0.45, 0.05]],
  eaves: [[0, -0.32], [0.05, -0.32], [0.05, -0.12], [0.36, -0.1], [0.36, 0.06], [-0.3, 0.12]],
  none: [[0, -0.02], [0.02, 0], [-0.4, 0.02]]
};
const BELT = [[0, -0.3], [0.09, -0.24], [0.09, -0.02], [0, 0.05]];

/** Extruded level with mouldings, a parapet and a recessed roof deck. */
export function addLevel(batch, level, base, above, ctx, options = {}) {
  const { spec } = ctx, top = level.height;
  const outer = cleanRing(level.footprint, true);
  const holes = (level.holes ?? []).map((h) => cleanRing(h, false)).filter((h) => h.length > 2);
  if (outer.length < 3) return;
  const rings = [outer, ...holes];
  const parapet = options.flat ? null : rings.map((r) => insetRing(r, 0.45));
  const recessed = parapet && parapet.every(Boolean);
  const deck = recessed ? top - PARAPET : top;

  rings.forEach((ring, ri) => {
    const covered = ring.map((a, i) => {
      // A higher level flush with this edge continues the same wall.
      const b = ring[(i + 1) % ring.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return above.some((t) => insideLevel([(a[0] + b[0]) / 2 - ((b[1] - a[1]) / L) * 0.6, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / L) * 0.6], t));
    });
    ring.forEach((a, i) => {
      const j = (i + 1) % ring.length, b = ring[j];
      // Where the wall below carries on upward, start on top of it: overlapping faces would flicker. A
      // storey cut by that seam has no windows below it, so the upper wall reaches down to its floor.
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, o = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
      const flush = options.foot > base && [0.2, 0.5, 0.8].every((q) => !options.below.some((t) => insideLevel([a[0] + (b[0] - a[0]) * q + o[0] * 0.4, a[1] + (b[1] - a[1]) * q + o[1] * 0.4], t)));
      let foot = flush ? options.foot : base, out = 0;
      if (flush && !options.mechanical) {
        const m = (foot - ctx.origin) / ctx.storey, y = Math.max(ctx.origin + Math.floor(m) * ctx.storey, ctx.spec.city ? ctx.shopH : 0.12);
        if (m > 0 && m - Math.floor(m) > 0.12 && m - Math.floor(m) < 0.88 && y < foot) { foot = y; out = 0.025; }
      }
      const at = (p) => [p[0] + o[0] * out, p[1] + o[1] * out];
      addWall(batch, at(a), at(b), foot, top, ctx, { ...options, covered: covered[i] });
      if (recessed) {
        const ia = parapet[ri][i], ib = parapet[ri][j];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        batch.quad([ia[0], top, ia[1]], [ib[0], top, ib[1]], [ib[0], deck, ib[1]], [ia[0], deck, ia[1]], shade(spec.wall, 0.85), spec.mat,
          [-(b[1] - a[1]) / L, 0, (b[0] - a[0]) / L]);
      }
    });
    if (options.mechanical || top - base < 1.4) return;
    const skip = (i) => covered[i];
    const kind = spec.cornice ?? 'coping', big = top - base > 5;
    const style = kind === 'classical' && !big ? 'coping' : kind;
    batch.sweep(ring, CORNICE[style], top, style === 'brick' ? spec.wall : spec.trim, style === 'brick' ? spec.mat : spec.trimMat ?? MAT.smooth, skip);
    if (style === 'brick') batch.sweep(ring, CORNICE.brickCap, top, spec.trim, spec.trimMat ?? MAT.smooth, skip);
    if (style === 'classical') {
      batch.detail(() => eachEdge(ring, skip, (f) => {
        const n = Math.max(1, Math.round(f.L / 0.62));
        for (let k = 0; k < n; k++) {
          const t = ((k + 0.5) * f.L) / n;
          batch.slab(f, t - 0.13, t + 0.13, top - 0.56, top - 0.38, 0.2, 0.62, spec.trim, MAT.smooth);
        }
      }));
    }
    if (base < 0.1 && spec.belt && big) {
      const only = (i) => { // edges that stand clear of the slope
        const f = ring[i], g = ring[(i + 1) % ring.length];
        return spec.faces?.([1, 0]) || Math.hypot(f[0] - g[0], f[1] - g[1]) < 0.3;
      };
      if (spec.plinth) batch.sweep(ring, BELT, ctx.origin, spec.trim, spec.trimMat ?? MAT.smooth, only);
      if (top > ctx.origin + ctx.storey + 2) batch.sweep(ring, BELT, ctx.origin + ctx.storey, spec.trim, spec.trimMat ?? MAT.smooth, only);
    }
  });

  const roof = shade(level.color ?? ctx.roof, ROOF_ALBEDO);
  const inner = recessed ? parapet : rings;
  if (options.noRoof) return;
  capSurface(batch, inner[0], inner.slice(1), deck, roof, MAT.gravel);
  if (!options.mechanical && !spec.house) roofClutter(batch, inner, deck, above, ctx);
}

export function eachEdge(ring, skip, draw) {
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L > 0.3 && !skip(i)) draw(wallFrame(a, b, [(b[1] - a[1]) / L, -(b[0] - a[0]) / L]), i);
  });
}

/** Vents, stacks, hatches and air handlers, thinly scattered over flat roofs. */
function roofClutter(batch, [outer, ...holes], y, above, ctx) {
  const xs = outer.map((p) => p[0]), zs = outer.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const area = (x1 - x0) * (z1 - z0);
  if (area < 150) return;
  const [p, q] = [outer[0], outer[1]], ry = -Math.atan2(q[1] - p[1], q[0] - p[0]);
  const clear = (x, z, r) => [[-r, -r], [r, -r], [-r, r], [r, r]].every(([dx, dz]) => insideLevel([x + dx, z + dz], { footprint: outer, holes })
    && !above.some((t) => insideLevel([x + dx, z + dz], t)));
  batch.detail(() => {
    for (let i = 0; i < Math.min(26, 3 + area / 110); i++) {
      const x = x0 + ctx.rand() * (x1 - x0), z = z0 + ctx.rand() * (z1 - z0), kind = ctx.rand(), s = ctx.rand();
      if (!clear(x, z, kind > 0.8 ? 2.6 : 1)) continue;
      if (kind < 0.45) {
        batch.cylinder(x, y, z, 0.09, 0.09, 0.45 + s * 0.4, '#6d6c69', 6, MAT.metal);
      } else if (kind < 0.62) { // mushroom fan
        batch.cylinder(x, y, z, 0.3, 0.3, 0.45, '#a3a5a5', 10, MAT.metal);
        batch.cylinder(x, y + 0.45, z, 0.5, 0.2, 0.3, '#a3a5a5', 10, MAT.metal);
      } else if (kind < 0.8) { // hatch or skylight
        batch.box(x, y, z, 1.1, 0.35, 1.1, '#8f8f8c', ry, MAT.paint);
        batch.box(x, y + 0.35, z, 1, 0.12, 1, '#a9b2b4', ry, MAT.steel);
      } else {
        const w = 1.8 + s * 2;
        batch.box(x, y + 0.25, z, w, 1.1 + s * 0.6, 1.6, '#9c9e9c', ry, MAT.paint);
        batch.box(x, y, z, w * 0.9, 0.25, 1.3, '#5d5d5b', ry, MAT.paint);
        batch.cylinder(x, y + 1.35 + s * 0.6, z, 0.45, 0.45, 0.15, '#4b4c4c', 12, MAT.paint);
      }
    }
  });
}

/** Pitched, mansard or arched roof over a rectangle, with walls beneath its eaves. */
export function addPrism(batch, p, base, ctx) {
  let c = p.corners;
  if (p.across) c = [c[1], c[2], c[3], c[0]]; // the ridge runs along c0→c1
  if (cleanRing(c, true)[0] !== c[0]) c = [c[1], c[0], c[3], c[2]];
  const { eave, peak, kind } = p, { spec } = ctx;
  const roof = spec.roof ?? shade(p.color ?? ctx.roof, ROOF_ALBEDO);
  const mat = spec.roofMat ?? (kind === 'arched' ? MAT.seam : MAT.slate);
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const at = ([x, z], y) => [x, y, z];
  const len = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]);
  const width = Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]);

  if (eave > base + 0.1) c.forEach((a, i) => addWall(batch, a, c[(i + 1) % 4], base, eave, ctx, { covered: true }));

  const hipped = kind === 'hipped' || kind === 'mansard';
  const pitched = kind === 'gabled' || kind === 'hipped';
  const slope = ((peak - eave) * 2) / width;
  // Eaves reach past the wall and drop with the slope.
  const lap = pitched && width > 4 ? (spec.house ? 0.45 : 0.55) : 0;
  let section;
  if (kind === 'arched') {
    section = Array.from({ length: 17 }, (_, i) => {
      const t = i / 16;
      return [t, eave + (peak - eave) * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2))];
    });
  } else if (kind === 'mansard') {
    section = [[0, eave], [0.225, peak], [0.775, peak], [1, eave]];
  } else {
    const e = lap / width, y = eave - Math.min(0.5, lap * slope);
    section = [[-e, y + 0.02], [0.5, peak], [1 + e, y + 0.02]];
  }
  const inset = (t) => (hipped ? Math.min(0.5, (Math.min(t, 1 - t) * width) / len) : 0);
  const over = kind === 'gabled' ? Math.min(0.4, len * 0.06) / len : 0; // verge overhang
  const point = ([t, y], end, o = over) => {
    const e = inset(t) - o;
    return at(mix(mix(c[0], c[3], t), mix(c[1], c[2], t), end ? 1 - e : e), y);
  };
  const th = pitched ? 0.2 : 0;
  const drop = (q) => [q[0], q[1] - th, q[2]];
  const axis = [(c[1][0] - c[0][0]) / len, (c[1][1] - c[0][1]) / len], side = [(c[3][0] - c[0][0]) / width, (c[3][1] - c[0][1]) / width];
  const fascia = spec.house ? spec.trim : shade(spec.trim, 0.9);
  for (let i = 0; i < section.length - 1; i++) {
    const s = section[i], q = section[i + 1];
    batch.quad(point(s, 0), point(s, 1), point(q, 1), point(q, 0), roof, mat);
    if (th) batch.quad(drop(point(s, 0)), drop(point(s, 1)), drop(point(q, 1)), drop(point(q, 0)), shade(fascia, 0.8), MAT.paint, [0, -1, 0]);
    for (const end of [0, 1]) {
      const dir = end ? [axis[0], 0, axis[1]] : [-axis[0], 0, -axis[1]];
      if (hipped) {
        if (i < (section.length - 1) / 2) {
          const s2 = section[section.length - 1 - i], q2 = section[section.length - 2 - i];
          batch.quad(point(s, end), point(q, end), point(q2, end), point(s2, end), roof, mat);
        }
      } else {
        const foot = (k) => at(mix(end ? c[1] : c[0], end ? c[2] : c[3], Math.max(0, Math.min(1, k[0]))), eave);
        const wallTop = (k) => { const w = point(k, end, 0); return at(mix(end ? c[1] : c[0], end ? c[2] : c[3], Math.max(0, Math.min(1, k[0]))), Math.max(eave, w[1])); };
        if (kind === 'arched') batch.quad(foot(s), foot(q), wallTop(q), wallTop(s), spec.wall, spec.mat, dir);
        else batch.tri(foot(section[0]), foot(section[2]), at(mix(end ? c[1] : c[0], end ? c[2] : c[3], 0.5), peak - 0.02), spec.wall, spec.mat, dir);
        if (th) batch.quad(point(s, end), point(q, end), drop(point(q, end)), drop(point(s, end)), fascia, MAT.paint, dir);
      }
    }
  }
  if (th) {
    for (const [k, sgn] of [[section[0], -1], [section[2], 1]]) {
      batch.quad(point(k, 0), point(k, 1), drop(point(k, 1)), drop(point(k, 0)), fascia, MAT.paint, [side[0] * sgn, 0, side[1] * sgn]);
    }
    if (hipped) for (const end of [0, 1]) {
      batch.quad(point(section[0], end), point(section[2], end), drop(point(section[2], end)), drop(point(section[0], end)), fascia, MAT.paint, end ? [axis[0], 0, axis[1]] : [-axis[0], 0, -axis[1]]);
    }
  }
  if (spec.house) houseTrim(batch, c, base, p, ctx);
  if (spec.house && width > 5 && ctx.rand() < 0.6) { // brick chimney through the ridge
    const t = 0.25 + ctx.rand() * 0.5, q = mix(mix(c[0], c[3], 0.42), mix(c[1], c[2], 0.42), t);
    batch.box(q[0], peak - 1.2, q[1], 0.7, 2.1, 0.55, '#6f4535', -Math.atan2(axis[1], axis[0]), MAT.brick);
    batch.box(q[0], peak + 0.9, q[1], 0.84, 0.1, 0.69, '#8f8a80', -Math.atan2(axis[1], axis[0]), MAT.concrete);
    batch.cylinder(q[0], peak + 1, q[1], 0.12, 0.1, 0.3, '#8a4a35', 8, MAT.smooth);
  }
}

/** Timber house details: corner boards, gutters, attic windows, dormers and a bay window. */
function houseTrim(batch, c, base, { eave, peak, kind }, ctx) {
  const { spec, rand } = ctx, white = spec.trim, wood = spec.mat === MAT.siding || spec.mat === MAT.smooth;
  const outside = (f, t, o) => { const q = f.at(t, 0, o); return !insideLevel([q[0], q[2]], { footprint: ctx.footprint }); };
  const y0 = Math.max(base, spec.plinth ?? 0);
  const panes = (f, t, y, w, h, o, hood = true) => {
    batch.slab(f, t - w / 2 - 0.11, t + w / 2 + 0.11, y - 0.1, y + h + 0.12, o - 0.02, o + 0.04, white, MAT.paint);
    batch.slab(f, t - w / 2, t + w / 2, y, y + h, o, o + 0.045, '#4b565c', MAT.glass);
    batch.slab(f, t - w / 2, t + w / 2, y + h / 2 - 0.025, y + h / 2 + 0.025, o, o + 0.06, white, MAT.paint);
    if (hood) batch.slab(f, t - w / 2 - 0.16, t + w / 2 + 0.16, y + h + 0.12, y + h + 0.17, o - 0.02, o + 0.1, white, MAT.paint);
  };
  c.forEach((a, i) => {
    const b = c[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]), f = wallFrame(a, b, [(b[1] - a[1]) / L, -(b[0] - a[0]) / L]);
    if (!outside(f, L / 2, 0.9)) return;
    batch.detail(() => {
      if (wood) {
        for (const [t0, t1] of [[0, 0.13], [L - 0.13, L]]) batch.slab(f, t0, t1, y0, eave, 0, 0.03, white, MAT.paint);
        batch.slab(f, 0, L, eave - 0.24, eave, 0, 0.03, white, MAT.paint);
        if (base < 1) batch.slab(f, 0, L, y0, y0 + 0.16, 0, 0.045, white, MAT.paint);
      }
      const rise = peak - eave;
      if (i % 2 === 1 && kind === 'gabled') { // gable end
        if (rise > 2.3) panes(f, L / 2, eave + 0.25, rise > 3 ? 1.5 : 0.8, Math.min(1.35, rise * 0.45), 0);
        else if (rise > 1.1) { batch.slab(f, L / 2 - 0.28, L / 2 + 0.28, eave + 0.2, eave + 0.75, 0, 0.05, white, MAT.paint); for (let k = 0; k < 4; k++) batch.slab(f, L / 2 - 0.22, L / 2 + 0.22, eave + 0.27 + k * 0.11, eave + 0.31 + k * 0.11, 0.05, 0.07, '#7c7a74', MAT.paint); }
      } else if (kind === 'gabled' || kind === 'hipped') {
        const y = eave - 0.42;
        if (kind === 'gabled') batch.slab(f, 0, L, y, y + 0.11, 0.42, 0.55, '#d5d2c9', MAT.metal);
        batch.slab(f, L - 0.3, L - 0.22, ctx.y0 ?? 0.2, y, 0.03, 0.1, '#d5d2c9', MAT.metal);
      }
      if (base < 1 && L > 6 && eave > 2.8 && rand() < 0.3) { // bay window
        const t = L * (0.3 + rand() * 0.4), w = 1.15, d = 0.65, h = 1.55, y = y0 + 0.75, top = y + h + 0.2;
        const pts = [[t - w - 0.45, 0], [t - w * 0.6, d], [t + w * 0.6, d], [t + w + 0.45, 0]];
        for (let k = 0; k < 3; k++) {
          const [p, q] = [pts[k], pts[k + 1]], P = f.at(p[0], 0, p[1]), Q = f.at(q[0], 0, q[1]), l = Math.hypot(Q[0] - P[0], Q[2] - P[2]), n = [(Q[2] - P[2]) / l, -(Q[0] - P[0]) / l];
          const g = wallFrame([P[0], P[2]], [Q[0], Q[2]], n[0] * f.n[0] + n[1] * f.n[1] > 0 ? n : [-n[0], -n[1]]);
          batch.slab(g, 0, l, 0, top, -0.1, 0, spec.wall, spec.mat);
          panes(g, l / 2, y, l - 0.36, h, 0, false);
        }
        const R = [f.at(pts[0][0] - 0.1, top, 0), f.at(pts[1][0] - 0.1, top, d + 0.15), f.at(pts[2][0] + 0.1, top, d + 0.15), f.at(pts[3][0] + 0.1, top, 0)], u = [f.at(t - w * 0.6, top + 0.5, 0), f.at(t + w * 0.6, top + 0.5, 0)], roof = shade(ctx.roof, ROOF_ALBEDO);
        batch.quad(R[1], R[2], u[1], u[0], roof, MAT.slate);
        batch.tri(R[0], R[1], u[0], roof, MAT.slate); batch.tri(R[2], R[3], u[1], roof, MAT.slate);
      }
    });
    if (i % 2 === 0 && (kind === 'gabled' || kind === 'hipped') && spec.roofMat === MAT.slate) {
      const half = Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]) / 2, slope = (peak - eave) / half;
      if (slope > 0.55 && peak - eave > 2.4 && L > (kind === 'hipped' ? 8 : 6) && rand() < 0.55) {
        const n = kind === 'gabled' && L > 12 ? 2 : 1;
        for (let k = 0; k < n; k++) dormer(batch, f, L * (n === 1 ? 0.5 : 0.28 + 0.44 * k), eave, slope, half, spec, shade(ctx.roof, ROOF_ALBEDO), panes);
      }
    }
  });
}

/** Roof sloping up from the outline to a flat middle, often from an attic set back behind the cornice
 *  (see `skirt` in build_roofs.py). */
function addSkirt(batch, k, ctx, tiers, levels) {
  const { spec } = ctx, outer = cleanRing(k.footprint, true), holes = (k.holes ?? []).map((h) => cleanRing(h, false));
  const attic = { ...ctx, spec: { ...spec, cornice: 'none', pattern: 'plain', ground: undefined, plinth: 0 } };
  const rings = k.courts ? [outer, ...holes] : [outer];
  const roof = spec.roof ?? shade(k.color ?? ctx.roof, ROOF_ALBEDO), mat = spec.roofMat ?? MAT.slate, flat = shade(ctx.roof, ROOF_ALBEDO);
  if (k.ledge - k.base > 0.6) {
    addLevel(batch, { footprint: k.footprint, holes: k.holes, height: k.ledge }, k.base - PARAPET, tiers, ctx, { flat: true, noRoof: true, foot: k.base, below: levels.filter((o) => Math.abs(o.height - k.base) < 0.3) });
  }
  const foot = k.setback > 0.4 ? rings.map((r) => insetRing(r, k.setback)) : rings;
  const top = rings.map((r) => insetRing(r, k.inset));
  if (![...foot, ...top].every(Boolean)) return;
  const strip = (from, y0, to, y1, hex, m) => from.forEach((ring, ri) => ring.forEach((p, i) => {
    const j = (i + 1) % ring.length, q = to[ri];
    batch.quad([p[0], y0, p[1]], [ring[j][0], y0, ring[j][1]], [q[j][0], y1, q[j][1]], [q[i][0], y1, q[i][1]], hex, m);
  }));
  if (k.setback > 0.4) {
    if (k.ledge - k.base > 0.6) strip(rings, k.ledge, foot, k.ledge, flat, MAT.gravel); // gutter behind the cornice
    for (const r of foot) r.forEach((p, i) => addWall(batch, p, r[(i + 1) % r.length], k.ledge - PARAPET, k.eave, attic, { covered: true }));
  }
  const lap = 0.45, slope = (k.top - k.eave) / (k.inset - k.setback), eaves = foot.map((r) => offsetRing(r, lap)), y = k.eave - lap * slope;
  strip(eaves, y, top, k.top, roof, mat);
  strip(eaves, y - 0.16, eaves, y, shade(spec.trim, 0.8), MAT.paint);
  foot.forEach((ring, ri) => ring.forEach((p, i) => { // soffit
    const j = (i + 1) % ring.length, e = eaves[ri];
    batch.quad([p[0], y - 0.16, p[1]], [ring[j][0], y - 0.16, ring[j][1]], [e[j][0], y - 0.16, e[j][1]], [e[i][0], y - 0.16, e[i][1]], shade(spec.trim, 0.7), MAT.paint, [0, -1, 0]);
  }));
  capSurface(batch, top[0], k.courts ? top.slice(1) : holes, k.top, flat, MAT.gravel);
  if (!k.courts) for (const h of holes) h.forEach((p, i) => addWall(batch, p, h[(i + 1) % h.length], k.base - PARAPET, k.top, ctx, { covered: true }));
  // Lead-coated hatches and vent stacks along the slope.
  batch.detail(() => eachEdge(foot[0], () => false, (f) => {
    const mid = (k.inset - k.setback) * 0.45;
    for (let t = 6 + ctx.rand() * 4; t < f.L - 6; t += 8 + ctx.rand() * 7) batch.slab(f, t - 0.6, t + 0.6, k.eave + mid * slope - 0.6, k.eave + mid * slope + 0.55, -mid - 1.4, -mid + 0.3, '#8d8f8d', MAT.metal);
  }));
}

// --------------------------------------------------------------------------- entrances

export const STONE_STEP = '#a39b8b';

/** Steps from a landing down to the ground, with cheek walls and rails. Returns nothing if level. */
export function addSteps(batch, f, t, w, y, o0, landing, stone, { rails = true, cheeks = true } = {}) {
  const earth = (o) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - batch.y; };
  const rise = y - earth(o0 + landing);
  if (rise < 0.1) { batch.slab(f, t - w / 2, t + w / 2, y - 0.6, y, o0, o0 + landing, stone, MAT.smooth); return; }
  const n = Math.max(1, Math.round(rise / 0.16)), tread = 0.33, h = rise / n;
  batch.slab(f, t - w / 2, t + w / 2, y - rise - 0.8, y, o0, o0 + landing, stone, MAT.smooth);
  for (let i = 1; i < n; i++) batch.slab(f, t - w / 2, t + w / 2, y - rise - 0.8, y - i * h, o0 + landing + (i - 1) * tread, o0 + landing + i * tread, stone, MAT.smooth);
  const end = o0 + landing + (n - 1) * tread;
  if (cheeks && rise > 0.45) {
    for (const s of [-1, 1]) {
      const c = t + s * (w / 2 + 0.2);
      batch.slab(f, c - 0.2, c + 0.2, y - rise - 0.8, y + 0.12, o0, o0 + landing + 0.1, stone, MAT.smooth);
      batch.slab(f, c - 0.2, c + 0.2, y - rise - 0.8, y - rise + 0.42, o0 + landing + 0.1, end + 0.2, stone, MAT.smooth);
    }
  }
  if (rails && rise > 0.45) {
    for (const s of w > 5 ? [-0.5, 0, 0.5] : [-0.5, 0.5]) {
      const c = t + s * (w - 0.3), A = f.at(c, y + 0.92, o0 + landing - 0.1), B = f.at(c, y - rise + 0.92, end + 0.15);
      pipe(batch, A, B, 0.025, '#2b2b2b');
      for (const [p, foot] of [[A, y], [B, y - rise]]) pipe(batch, p, [p[0], foot - 0.05, p[2]], 0.022, '#2b2b2b');
    }
  }
  if (rise > 0.35) {
    const corner = (tt, o) => { const p = f.at(tt, 0, o); return [p[0], p[2]]; };
    const base = batch.y, [ox, , oz] = f.at(0, 0, 0), [nx, nz] = f.n;
    addDeck({
      name: 'steps', rings: [[corner(t - w / 2, o0), corner(t + w / 2, o0), corner(t + w / 2, end), corner(t - w / 2, end)]],
      heightAt: (x, z) => base + y - h * Math.max(0, Math.ceil(((x - ox) * nx + (z - oz) * nz - o0 - landing) / tread))
    });
  }
}

export function pipe(batch, a, b, r, hex, mat = MAT.paint, sides = 5) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), len = A.distanceTo(B);
  if (len < 0.01) return;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  batch.add(new THREE.CylinderGeometry(r, r, len, sides, 1, true).applyQuaternion(q).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), hex, mat);
}

/** Pair of doors with glazing: leaf colour, transom height, all inside w × h. */
export function doorLeaves(batch, f, t, y, w, h, o, hex, { transom = 0.6, glazed = 0.55, mat = MAT.wood, leaves = 2, frame = '#2b2723' } = {}) {
  const dh = h - transom;
  batch.slab(f, t - w / 2, t + w / 2, y, y + h, o - 0.05, o, frame, MAT.paint);
  if (transom > 0.15) batch.slab(f, t - w / 2 + 0.07, t + w / 2 - 0.07, y + dh + 0.06, y + h - 0.06, o - 0.02, o + 0.005, '#4b565c', MAT.glass);
  const lw = (w - 0.14) / leaves;
  for (let i = 0; i < leaves; i++) {
    const c = t - w / 2 + 0.07 + lw * (i + 0.5);
    batch.slab(f, c - lw / 2 + 0.015, c + lw / 2 - 0.015, y + 0.02, y + dh, o, o + 0.045, hex, mat);
    const gh = dh * glazed;
    if (glazed) batch.slab(f, c - lw / 2 + 0.14, c + lw / 2 - 0.14, y + dh - 0.16 - gh, y + dh - 0.16, o, o + 0.055, '#4b565c', MAT.glass);
    const s = leaves === 1 ? 1 : i % 2 ? -1 : 1;
    batch.slab(f, c + s * (lw / 2 - 0.1) - 0.02, c + s * (lw / 2 - 0.1) + 0.02, y + 0.9, y + 1.25, o + 0.045, o + 0.1, '#9a8f78', MAT.steel);
  }
}

export function sconce(batch, f, t, y, o) {
  batch.slab(f, t - 0.05, t + 0.05, y - 0.25, y - 0.1, o, o + 0.2, '#25221f', MAT.paint);
  batch.slab(f, t - 0.1, t + 0.1, y - 0.1, y + 0.26, o + 0.08, o + 0.28, '#e8dcc0', MAT.lamp);
  batch.slab(f, t - 0.12, t + 0.12, y + 0.26, y + 0.31, o + 0.06, o + 0.3, '#25221f', MAT.paint);
}

/** Half ring of voussoirs around a round-headed opening. */
export function archRing(batch, f, t, y, r0, r1, o0, o1, hex, mat, n = 13) {
  for (let i = 0; i < n; i++) {
    const a0 = (Math.PI * (i + 0.04)) / n, a1 = (Math.PI * (i + 0.96)) / n;
    const p = (a, r) => [t + Math.cos(a) * r, y + Math.sin(a) * r];
    batch.extrude(f, [p(a0, r0), p(a0, r1), p(a1, r1), p(a1, r0)], o0, o1, shade(hex, 0.94 + ((i * 7) % 5) * 0.03), mat);
  }
}

const DOORS = {
  stone(batch, f, t, y, g, spec, main) {
    const w = main ? 2.1 : 1.7, h = main ? 3.3 : 2.9, s = spec.trim, m = MAT.smooth;
    doorLeaves(batch, f, t, y, w, h, 0.07, main ? '#5b3a22' : '#4a3626');
    for (const k of [-1, 1]) {
      const c = t + k * (w / 2 + 0.24);
      batch.slab(f, c - 0.24, c + 0.24, y - 0.6, y + h, 0, 0.42, s, m);
      batch.slab(f, c - 0.29, c + 0.29, y - 0.6, y + 0.32, 0, 0.48, s, m);
      batch.slab(f, c - 0.29, c + 0.29, y + h - 0.2, y + h, 0, 0.48, s, m);
      if (main) sconce(batch, f, t + k * (w / 2 + 0.95), y + 2.1, 0.02);
    }
    const W = w / 2 + 0.5;
    batch.slab(f, t - W, t + W, y + h, y + h + 0.5, 0, 0.44, s, m);
    batch.slab(f, t - W - 0.08, t + W + 0.08, y + h + 0.5, y + h + 0.6, 0, 0.54, s, m);
    batch.slab(f, t - W - 0.2, t + W + 0.2, y + h + 0.6, y + h + 0.76, 0, 0.7, s, m);
    if (main) batch.extrude(f, [[t - W - 0.2, y + h + 0.76], [t + W + 0.2, y + h + 0.76], [t, y + h + 1.45]], 0, 0.6, s, m);
    addSteps(batch, f, t, w + 1.6, y, 0, 1.3, STONE_STEP);
  },
  arch(batch, f, t, y, g, spec, main) {
    const r = main ? 1.25 : 0.95, spring = 2.3, s = spec.trim, m = spec.trimMat ?? MAT.rock;
    doorLeaves(batch, f, t, y, r * 2, spring, 0.06, '#4c3222', { transom: 0 });
    const fan = Array.from({ length: 13 }, (_, i) => [t + Math.cos((Math.PI * i) / 12) * r, y + spring + Math.sin((Math.PI * i) / 12) * r]);
    batch.extrude(f, fan, 0, 0.06, '#4b565c', MAT.glass);
    archRing(batch, f, t, y + spring, r, r + 0.7, 0, 0.5, s, m);
    for (const k of [-1, 1]) {
      const c = t + k * (r + 0.35);
      batch.slab(f, c - 0.35, c + 0.35, y - 0.6, y + spring, 0, 0.5, s, m);
      batch.slab(f, c - 0.4, c + 0.4, y + spring - 0.24, y + spring, 0, 0.56, s, MAT.smooth);
    }
    addSteps(batch, f, t, r * 2 + 1.2, y, 0, 1.3, STONE_STEP);
  },
  glass(batch, f, t, y, g, spec, main) {
    const w = main ? 5.2 : 3, h = main ? 3 : 2.7, d = main ? 1.9 : 0.16, metal = spec.frame ?? '#3a3733';
    // Glazed vestibule (or a flat framed screen for minor doors).
    batch.slab(f, t - w / 2, t + w / 2, y, y + h, 0, d - 0.05, '#4b565c', MAT.glass);
    const n = main ? 6 : 3;
    for (let i = 0; i <= n; i++) batch.slab(f, t - w / 2 + (w * i) / n - 0.035, t - w / 2 + (w * i) / n + 0.035, y, y + h, 0, d, metal, MAT.paint);
    for (const v of [0, h - 0.62, h - 0.08]) batch.slab(f, t - w / 2, t + w / 2, y + v, y + v + 0.08, 0, d, metal, MAT.paint);
    doorLeaves(batch, f, t, y + 0.02, w / n * 2, h - 0.62, d + 0.01, metal, { transom: 0, glazed: 0.84, mat: MAT.paint });
    const cw = w / 2 + 0.5, reach = main ? d + 1.5 : 1.5;
    batch.slab(f, t - cw, t + cw, y + h + 0.05, y + h + 0.33, 0, reach, metal, MAT.paint);
    if (main) for (const k of [-1, 1]) { const p = f.at(t + k * (cw - 0.35), y - 0.4, reach - 0.35); batch.cylinder(p[0], p[1], p[2], 0.09, 0.09, h + 0.45, metal, 10, MAT.paint); }
    batch.slab(f, t - 0.5, t + 0.5, y + h + 0.03, y + h + 0.052, reach * 0.4, reach * 0.4 + 0.25, '#fff2d8', MAT.lamp);
    addSteps(batch, f, t, w + 0.6, y, 0, reach, '#8f8b83');
  },
  shop(batch, f, t, y, g, spec, main, rand) {
    const w = 1.9, h = 2.7;
    batch.slab(f, t - w / 2 - 0.14, t + w / 2 + 0.14, y - 0.3, y + h + 0.14, 0, 0.12, spec.trim, spec.trimMat ?? MAT.smooth);
    doorLeaves(batch, f, t, y, w, h, 0.14, spec.frame, { transom: 0.5, glazed: 0.78, mat: MAT.paint });
    if (rand() < 0.55) { // fabric awning
      const col = ['#4d1f24', '#2c3f34', '#27344a', '#5a5148', '#6b3a22'][Math.floor(rand() * 5)], W = Math.min(f.L / 2 - 0.1, 1.7 + rand() * 2);
      const c = Math.max(W, Math.min(f.L - W, t));
      const A = [f.at(c - W, y + h + 0.75, 0.02), f.at(c + W, y + h + 0.75, 0.02), f.at(c + W, y + h - 0.05, 1.25), f.at(c - W, y + h - 0.05, 1.25)];
      batch.quad(...A, col, MAT.fabric);
      batch.quad(A[3], A[2], f.at(c + W, y + h - 0.27, 1.25), f.at(c - W, y + h - 0.27, 1.25), col, MAT.fabric, [f.n[0], 0, f.n[1]]);
      batch.tri(A[0], A[3], f.at(c - W, y + h - 0.05, 0.02), col, MAT.fabric, [-f.t[0], 0, -f.t[1]]);
      batch.tri(A[1], A[2], f.at(c + W, y + h - 0.05, 0.02), col, MAT.fabric, [f.t[0], 0, f.t[1]]);
    }
    addSteps(batch, f, t, w + 0.4, y, 0, 0.9, '#8f8b83', { cheeks: false });
  },
  service(batch, f, t, y, g, spec) {
    batch.slab(f, t - 0.65, t + 0.65, y - 0.4, y + 2.32, 0, 0.06, '#5f5e5a', MAT.paint);
    doorLeaves(batch, f, t, y, 1.1, 2.2, 0.07, '#6d6a63', { transom: 0, glazed: 0, mat: MAT.paint, leaves: 1 });
    batch.slab(f, t - 0.8, t + 0.8, y + 2.5, y + 2.6, 0, 0.9, '#55534e', MAT.paint);
    addSteps(batch, f, t, 1.5, y, 0, 1.1, '#8f8b83', { cheeks: false });
  },
  porch(batch, f, t, y, g, spec, main, rand, ctx) {
    const white = spec.frame, roof = shade(ctx.roof, ROOF_ALBEDO);
    doorLeaves(batch, f, t, y, 1.05, 2.25, 0.05, ['#5c2a20', '#2d3b33', '#3a3f4a', '#d0cdc4', '#4a3222'][Math.floor(rand() * 5)], { transom: 0, glazed: 0.35, mat: MAT.paint, leaves: 1, frame: white });
    const wide = rand() < 0.62 && f.L > 5 && ctx.main > 2.6;
    const W = wide ? Math.min(f.L / 2 - 0.05, 3.6) : 1.1, D = wide ? 2 : 1.2, c = wide ? Math.max(W, Math.min(f.L - W, t)) : t, H = 2.55;
    batch.slab(f, c - W, c + W, y - 0.22, y, 0, D, '#8d877b', MAT.wood);
    for (const [t0, t1, o0, o1] of [[c - W, c + W, D - 0.12, D - 0.06], [c - W, c - W + 0.06, 0, D - 0.06], [c + W - 0.06, c + W, 0, D - 0.06]]) {
      batch.slab(f, t0, t1, g - 0.5, y - 0.22, o0, o1, '#77736a', MAT.wood); // skirting
    }
    if (wide || rand() < 0.5) {
      const top = y + H, A = [f.at(c - W - 0.25, top + 0.62, 0), f.at(c + W + 0.25, top + 0.62, 0), f.at(c + W + 0.25, top + 0.1, D + 0.3), f.at(c - W - 0.25, top + 0.1, D + 0.3)];
      batch.quad(...A, roof, MAT.slate);
      batch.quad(A[3], A[2], f.at(c + W + 0.25, top - 0.06, D + 0.3), f.at(c - W - 0.25, top - 0.06, D + 0.3), white, MAT.paint, [f.n[0], 0, f.n[1]]);
      batch.quad(f.at(c - W - 0.25, top - 0.06, 0), f.at(c + W + 0.25, top - 0.06, 0), f.at(c + W + 0.25, top - 0.06, D + 0.3), f.at(c - W - 0.25, top - 0.06, D + 0.3), white, MAT.paint, [0, -1, 0]);
      for (const k of [-1, 1]) batch.quad(f.at(c + k * (W + 0.25), top + 0.62, 0), f.at(c + k * (W + 0.25), top + 0.1, D + 0.3), f.at(c + k * (W + 0.25), top - 0.06, D + 0.3), f.at(c + k * (W + 0.25), top - 0.06, 0), white, MAT.paint, [f.t[0] * k, 0, f.t[1] * k]);
      const posts = wide ? Math.max(3, Math.round((W * 2) / 2.2)) : 2;
      for (let i = 0; i < posts; i++) {
        const p = c - W + 0.1 + ((W * 2 - 0.2) * i) / (posts - 1);
        batch.slab(f, p - 0.08, p + 0.08, y, top, D - 0.22, D - 0.06, white, MAT.paint);
      }
      if (wide) for (const [t0, t1] of [[c - W + 0.1, t - 0.7], [t + 0.7, c + W - 0.1]]) { // railing either side of the steps
        if (t1 - t0 < 0.4) continue;
        batch.slab(f, t0, t1, y + 0.84, y + 0.9, D - 0.17, D - 0.11, white, MAT.paint);
        batch.slab(f, t0, t1, y + 0.1, y + 0.15, D - 0.16, D - 0.12, white, MAT.paint);
        batch.bars(f.at(t0, y + 0.15, D - 0.14), f.at(t1, y + 0.15, D - 0.14), f.at(t1, y + 0.84, D - 0.14), f.at(t0, y + 0.84, D - 0.14), white, [f.n[0], 0, f.n[1]]);
      }
    }
    addSteps(batch, f, t, 1.25, y - 0.02, D - 0.3, 0.3, '#99958c', { cheeks: false, rails: false });
  }
};

/** Doors at mapped entrances: [x, z, kind] with kind 0 main, 1 other, 2 service. */
function addEntrances(batch, b, ctx) {
  const { spec } = ctx, ring = cleanRing(b.footprint, true);
  if (spec.door === 'none' || b.bowl) return;
  const used = [];
  for (const [x, z, kind] of b.entrances ?? []) {
    let best = null;
    ring.forEach((a, i) => {
      const e = ring[(i + 1) % ring.length], L = Math.hypot(e[0] - a[0], e[1] - a[1]);
      if (L < 1.6) return;
      const t = Math.max(0, Math.min(L, ((x - a[0]) * (e[0] - a[0]) + (z - a[1]) * (e[1] - a[1])) / L));
      const d = Math.hypot(a[0] + ((e[0] - a[0]) * t) / L - x, a[1] + ((e[1] - a[1]) * t) / L - z);
      if (!best || d < best.d) best = { d, t, a, e, L };
    });
    if (!best || best.d > 6) continue;
    const { a, e, L } = best, n = [(e[1] - a[1]) / L, -(e[0] - a[0]) / L];
    if (ctx.fronts) { // shopfronts and back walls bring their own doors
      const front = frontOf(ctx.fronts, a, e, n);
      if (front && L > 2.5 && (front.shops.length || (spec.shop && (front.cls === 's' ? L > 3.4 : true)))) continue;
    }
    let t = best.t;
    const style = kind === 2 ? 'service' : spec.door ?? 'glass';
    const bays = Math.max(1, Math.round(L / spec.bay)), bay = L / bays;
    t = Math.min(bays - 0.5, Math.max(0.5, Math.floor(t / bay) + 0.5)) * bay; // centre on a bay so no window is cut
    const p = [a[0] + ((e[0] - a[0]) * t) / L, a[1] + ((e[1] - a[1]) * t) / L];
    if (used.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 5)) continue;
    used.push(p);
    const f = wallFrame(a, e, n);
    const g = groundAt(p[0] + n[0] * 1.2, p[1] + n[1] * 1.2) - batch.y;
    const step = spec.house ? 0.5 : spec.plinth ?? 0;
    const y = step - g > 0 && step - g < 2.3 && style !== 'service' && style !== 'glass' ? step : Math.max(g, groundAt(p[0], p[1]) - batch.y) + 0.14;
    batch.detail(() => DOORS[style](batch, f, t, y, g, spec, kind === 0 && !(spec.city && b.height < 11), ctx.rand, ctx));
  }
}

/** Seating bowl sampled along rays; the aerial photograph supplies the seats and field. */
function addBowl(batch, b, ctx, group) {
  const { rays, bounds: [x0, z0, x1, z1], field: [fx, fz] } = b.bowl;
  const pos = [], uv = [], base = batch.y;
  const vert = ([x, z, y]) => { pos.push(x, y + base, z); uv.push((x - x0) / (x1 - x0), 1 - (z - z0) / (z1 - z0)); };
  rays.forEach((ray, i) => {
    const next = rays[(i + 1) % rays.length];
    if (!ray || !next) return;
    for (let k = 0; k < ray.length - 1; k++) {
      for (const p of [ray[k], next[k], next[k + 1], ray[k], next[k + 1], ray[k + 1]]) vert(p);
    }
    vert([fx, fz, 0.6]); vert([next[0][0], next[0][1], 0.6]); vert([ray[0][0], ray[0][1], 0.6]);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  const map = new THREE.TextureLoader().load('./textures/stadium.jpg');
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map, color: 0xb8b8b8, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
}

// --------------------------------------------------------------------------- entry point

function roofFallback(b) {
  if (b.style === 'residential_wood') return '#6f6a66';
  return b.style === 'parking_concrete' ? '#a5a29b' : '#96928b';
}

function pickMesh(b, y) {
  const shape = new THREE.Shape(cleanRing(b.footprint, false).map(([x, z]) => new THREE.Vector2(x, -z)));
  if (!b.bowl) shape.holes = (b.holes ?? []).map((h) => new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))));
  const low = Math.min(0, ...b.footprint.map(([x, z]) => groundAt(x, z) - y));
  const parts = [[shape, low, b.bowl ? 14 : b.bodyHeight ?? b.height]];
  for (const t of [...(b.tiers ?? []), ...(b.prisms ?? []).map((p) => ({ footprint: p.corners, height: (p.eave + p.peak) / 2, base: 1 }))]) {
    parts.push([new THREE.Shape(t.footprint.map(([x, z]) => new THREE.Vector2(x, -z))), t.base, t.height]);
  }
  return parts.map(([s, y0, y1]) => {
    const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(1, y1 - y0), bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, y + y0, 0);
    const m = new THREE.Mesh(g);
    m.userData = { type: 'building', building: b };
    return m;
  });
}

/**
 * Builds every building standing on the terrain (load it first). Returns the visible group, the
 * simple invisible meshes used for picking and occlusion tests, and update/setNight/setWeather.
 * Skyways and bridge buildings (minHeight > 0) belong to bridges.js. `inkMaterial` and `sculpt`
 * are accepted for older callers and ignored.
 */
export function createBuildings(buildings) {
  const group = new THREE.Group();
  const picks = [];
  const mats = { wall: createWallMaterial(), solid: createSolidMaterial() };
  const chunks = new Map(), signs = new SignSheet();

  for (const source of buildings) {
    let b = source;
    if (!b.footprint || b.footprint.length < 3 || b.minHeight > 0 || BUS_SHELTERS.has(b.id)) continue;
    if (b.partOf) { picks.push(...pickMesh(b, buildingBase(b.partOf))); continue; }
    const key = `${Math.floor(b.center[0] / CHUNK)}_${Math.floor(b.center[1] / CHUNK)}`;
    if (!chunks.has(key)) chunks.set(key, new Batch());
    const batch = chunks.get(key);
    batch.y = buildingBase(b.id);
    if (OPEN_SHELTERS.has(b.id)) { addShelter(batch, b); picks.push(...pickMesh(b, batch.y)); continue; }
    const rand = seeded(b.id);
    const spec = facadeFor(b, rand);
    const landmark = LANDMARKS[b.name];
    if (landmark?.spec) Object.assign(spec, landmark.spec);
    if (landmark?.shape) b = { ...b, ...landmark.shape(b) };
    const tiers = b.tiers ?? [];
    const body = b.bodyHeight ?? b.height;

    // Fit a whole number of storeys to the level that carries most of the roof.
    const main = Math.max(body, b.skirt?.eave ?? 0, ...tiers.filter((t) => t.main).map((t) => t.height), ...(b.prisms ?? []).map((p) => p.eave));
    // Shops need a taller ground storey than the flats above them.
    const shopH = main < 6.6 ? Math.max(3, main - 0.95) : 4.3;
    const crown = { classical: 1.5, brick: 0.9, coping: 0.5, none: 0.3 }[spec.cornice] ?? 0;
    const tall = spec.city && main > 7 && (spec.shop || b.shops);
    const base = tall ? shopH : spec.plinth ?? 0;
    const usable = Math.max(1, main - base - (main > 8 ? crown : 0.2));
    const storey = usable / Math.max(1, Math.round(usable / spec.floor)), origin = tall ? shopH - storey : base;
    const ctx = { spec, origin, storey, main, shopH, signs, fronts: spec.city || spec.ramp ? frontsOf(b) : null, footprint: b.footprint, rand, seed: Math.floor(rand() * 255), roof: b.roofColor ?? roofFallback(b) };

    if (landmark?.replace) {
      landmark.replace(batch, b, ctx, group);
    } else if (chapterHouse(batch, b, ctx)) {
      spec.door = 'none';
    } else if (b.bowl) {
      addBowl(batch, b, ctx, group);
    } else {
      const pitched = b.prisms?.length && !tiers.length;
      const flat = pitched || b.area < 140 || body < 3;
      addLevel(batch, { footprint: b.footprint, holes: b.holes, height: body, color: ctx.roof }, 0, tiers, ctx, { flat });
      for (const t of tiers) {
        const mechanical = t.mechanical && !spec.faces;
        addLevel(batch, t, t.base - PARAPET, tiers.filter((o) => o.height > t.height), ctx, {
          mechanical, flat: mechanical, foot: t.base, below: [{ footprint: b.footprint, holes: b.holes, height: body }, ...tiers].filter((o) => o !== t && Math.abs(o.height - t.base) < 0.3)
        });
      }
      if (b.skirt) addSkirt(batch, b.skirt, ctx, tiers, [{ footprint: b.footprint, holes: b.holes, height: body }, ...tiers]);
      for (const p of b.prisms ?? []) addPrism(batch, p, Math.min(p.eave, Math.max(0, body - 1)), ctx);
    }
    addEntrances(batch, landmark?.entrances ? { ...b, entrances: landmark.entrances } : b, ctx);
    EXTRAS[b.id]?.(batch, b, ctx, group);
    if (spec.ramp) rampFront(batch, b, ctx);
    landmark?.add?.(batch, b, ctx, group);
    picks.push(...pickMesh(source, batch.y));
  }

  const near = [];
  for (const batch of chunks.values()) {
    near.push(...batch.build(group, mats));
  }
  finishStyles();
  signs.build(group);

  /** Returns true when something appeared or went, so shadows can be redrawn. */
  const update = ({ mode, eye, pxPerMetre }) => {
    let changed = false;
    for (const mesh of near) {
      const { center, radius } = mesh.geometry.boundingSphere, was = mesh.visible;
      mesh.visible = mode === 'walk' ? Math.hypot(center.x - eye.x, center.z - eye.z) - radius < DETAIL_RANGE : pxPerMetre > DETAIL_SCALE;
      changed ||= was !== mesh.visible;
    }
    return changed;
  };
  return {
    group, picks, update,
    shopLights: signs.fronts,
    setNight: setBuildingNight,
    setWeather: (w) => setBuildingSnow(w === 'snow' ? 0.85 : 0)
  };
}
