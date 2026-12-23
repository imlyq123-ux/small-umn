import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { MAT, ROOM } from './facades.js';
import { addPrism, addSteps, addWall, archRing, capSurface, cleanRing, doorLeaves, sconce, shade, wallFrame } from './buildings.js';
import { dormer } from './shopfronts.js';

// Chapter houses of Fraternity Row (University Avenue SE, 15th to 19th Avenue) and two neighbours.
// Heights, ridges and flat parts are read from LiDAR. Façades follow photographs for Chi Psi, Phi Kappa
// Psi, Phi Sigma Kappa, Delta Kappa Epsilon, the Students' Co-op, Sigma Alpha Epsilon, Alpha Tau Omega
// and 1901 University; the other houses only have their massing on record and get a front of the period.
// Each house is drawn in its own axes: u along the front from left to right as seen from the street,
// v into the lot, y up from the building's ground level.

const ROW = [-0.492, 0.871], EAST = [0.873, 0.488];
const STONE = '#b3a88f', SLATE = '#55565a', GLASS = '#3f4a50', WHITE = '#d8d5cb', LEAD = '#4a3a2e';
const CREAM = '#c7b78f', TIMBER = '#3d2b21', IRON = '#26241f';

function kit(batch, b, ctx, n) {
  const R = [n[1], -n[0]], f = b.footprint;
  const u0 = Math.min(...f.map(([x, z]) => x * R[0] + z * R[1])), v0 = Math.min(...f.map(([x, z]) => -(x * n[0] + z * n[1])));
  const P = (u, v) => [(u + u0) * R[0] - (v + v0) * n[0], (u + u0) * R[1] - (v + v0) * n[1]];
  const k = { batch, ctx, P, R, n };
  const back = [-n[0], -n[1]], left = [-R[0], -R[1]];
  /** Wall frames with t running left to right for someone facing the front, and inward on the sides. */
  k.front = (v = 0, u = 0) => { const p = P(u, v); return { a: p, t: R, n, L: 1, at: (t, h, o) => [p[0] + R[0] * t + n[0] * o, h, p[1] + R[1] * t + n[1] * o] }; };
  k.sideAt = (u, s, v = 0) => { const p = P(u, v), m = s < 0 ? left : R; return { a: p, t: back, n: m, L: 1, at: (t, h, o) => [p[0] + back[0] * t + m[0] * o, h, p[1] + back[1] * t + m[1] * o] }; };
  k.earth = (u, v) => { const p = P(u, v); return groundAt(p[0], p[1]) - batch.y; };

  const context = (spec, y0, y1, floors) => ({ ...ctx, spec, origin: y0, storey: (y1 - y0) / floors, fronts: null });
  /** Block of the house: four walls with rows of windows. `front`, `side` and `rear` change the pattern. */
  k.mass = (a, c, d, e, y0, y1, spec, floors, { front, side, rear, plinth = 0.9 } = {}) => {
    const faces = (m) => { const q = m[0] * n[0] + m[1] * n[1]; return q > 0.9 ? front : q < -0.9 ? rear : side; };
    const s = { plinth: y0 < 1 ? plinth : 0, plinthMat: MAT.concrete, plinthColor: '#8f8a7e', trimMat: MAT.smooth, room: [ROOM.living0, 3], curtains: 0.5, ...spec, faces };
    const ring = cleanRing([P(a, d), P(c, d), P(c, e), P(a, e)], true), base = y0 < 1 ? s.plinth : y0;
    ring.forEach((p, i) => addWall(batch, p, ring[(i + 1) % 4], y0 < 1 ? 0 : y0, y1, context(s, base, y1, floors), { covered: true }));
    return ring;
  };
  const corners = (a, c, d, e, along) => (along === 'u' ? [P(a, e), P(c, e), P(c, d), P(a, d)] : [P(a, d), P(a, e), P(c, e), P(c, d)]);
  k.roof = (a, c, d, e, eave, peak, along, kind, look) => addPrism(batch, { corners: corners(a, c, d, e, along), eave, peak, kind, color: null }, eave, { ...ctx, spec: { roofMat: MAT.slate, roof: SLATE, trim: '#7d7466', wall: look.wall, mat: look.mat, ...look, house: false } });
  /** Hipped roof cut off by a flat deck. */
  k.deck = (a, c, d, e, eave, top, inset, { roof = SLATE, mat = MAT.slate, lap = 0.5, trim = '#7d7466', flat = '#6c6a66' }) => {
    const drop = (lap * (top - eave)) / inset, L = [P(a - lap, d - lap), P(c + lap, d - lap), P(c + lap, e + lap), P(a - lap, e + lap)], T = [P(a + inset, d + inset), P(c - inset, d + inset), P(c - inset, e - inset), P(a + inset, e - inset)], y = eave - drop;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4, m = [[n[0], n[1]], R, back, left][i];
      batch.quad([L[i][0], y, L[i][1]], [L[j][0], y, L[j][1]], [T[j][0], top, T[j][1]], [T[i][0], top, T[i][1]], roof, mat);
      batch.quad([L[i][0], y - 0.22, L[i][1]], [L[j][0], y - 0.22, L[j][1]], [L[j][0], y, L[j][1]], [L[i][0], y, L[i][1]], trim, MAT.paint, [m[0], 0, m[1]]);
    }
    capSurface(batch, L, [], y - 0.22, shade(trim, 0.8), MAT.paint);
    capSurface(batch, T, [], top, flat, MAT.gravel);
  };
  k.flat = (a, c, d, e, y, { wall, mat, coping = STONE, up = 0.7 }) => {
    const ring = cleanRing([P(a, d), P(c, d), P(c, e), P(a, e)], true);
    capSurface(batch, ring, [], y - up, '#8b8880', MAT.gravel);
    batch.sweep(ring, [[0, -0.2], [0.08, -0.2], [0.08, 0], [-0.35, 0]], y, coping, MAT.smooth);
    batch.sweep(ring, [[-0.35, 0], [-0.35, -up]], y, wall, mat);
  };
  /** End wall carried above the roof with a stone coping: `outline` is the gable's top edge as [t, y]. */
  k.parapet = (f, outline, foot, wall, mat, thick = 0.38, stone = STONE) => {
    const [p, q] = [outline[0], outline[outline.length - 1]];
    batch.extrude(f, [[p[0], foot], [q[0], foot], ...[...outline].reverse()], -thick, 0.03, wall, mat);
    for (let i = 0; i < outline.length - 1; i++) {
      const [a, c] = [outline[i], outline[i + 1]], L = Math.hypot(c[0] - a[0], c[1] - a[1]), up = [-(c[1] - a[1]) / L * 0.14, (c[0] - a[0]) / L * 0.14];
      batch.extrude(f, [a, c, [c[0] + up[0], c[1] + up[1]], [a[0] + up[0], a[1] + up[1]]], -thick - 0.06, 0.11, stone, MAT.smooth);
    }
  };
  /** Window set on the wall face, with its surround and glazing bars. */
  k.win = (f, t, y, w, h, { o = 0, trim = STONE, jamb = 0.14, sill = 0.12, head = 0.2, cols = 2, rows = 3, frame = '#e0ddd2', arch = false, glass = GLASS, mat = MAT.smooth } = {}) => {
    const a = t - w / 2, c = t + w / 2;
    if (jamb) for (const [p, q] of [[a - jamb, a], [c, c + jamb]]) batch.slab(f, p, q, y, y + h, o, o + 0.1, trim, mat);
    if (sill) batch.slab(f, a - jamb - 0.06, c + jamb + 0.06, y - sill, y, o, o + 0.16, trim, mat);
    batch.slab(f, a, c, y, y + h, o, o + 0.03, glass, MAT.glass);
    if (arch) {
      batch.extrude(f, Array.from({ length: 11 }, (_, i) => [t + Math.cos((Math.PI * i) / 10) * w / 2, y + h - 0.01 + Math.sin((Math.PI * i) / 10) * w / 2]), o, o + 0.03, glass, MAT.glass);
      archRing(batch, f, t, y + h, w / 2, w / 2 + 0.2, o, o + 0.1, trim, mat, 9);
    } else if (head) batch.slab(f, a - jamb, c + jamb, y + h, y + h + head, o, o + 0.1, trim, mat);
    batch.detail(() => {
      const top = arch ? y + h + w / 2 - 0.04 : y + h;
      for (const [p, q, r, s] of [[a, a + 0.06, y, y + h], [c - 0.06, c, y, y + h], [a, c, y, y + 0.06], [a, c, y + h - 0.06, y + h]]) batch.slab(f, p, q, r, s, o, o + 0.075, frame, MAT.paint);
      for (let i = 1; i < cols; i++) batch.slab(f, a + (w * i) / cols - 0.025, a + (w * i) / cols + 0.025, y, cols % 2 || !arch ? y + h : top, o, o + 0.065, frame, MAT.paint);
      for (let i = 1; i < rows; i++) batch.slab(f, a, c, y + (h * i) / rows - 0.018, y + (h * i) / rows + 0.018, o, o + 0.06, frame, MAT.paint);
    });
  };
  k.dormers = (f, list, eave, slope, half, look) => list.forEach((t) => dormer(batch, f, t, eave, slope, half, { wall: WHITE, mat: MAT.paint, trim: WHITE, ...look }, look?.roof ?? SLATE, (g, q, y, w, h, o) => k.win(g, q, y, w, h, { o, jamb: 0.06, sill: 0.06, head: 0, trim: look?.trim ?? WHITE, mat: MAT.paint })));
  k.chimney = (u, v, w, d, y0, y1, wall = '#6a4537', mat = MAT.brick) => {
    const p = P(u, v), ry = -Math.atan2(R[1], R[0]);
    batch.box(p[0], y0, p[1], w, y1 - y0, d, wall, ry, mat);
    batch.box(p[0], y1 - 0.5, p[1], w + 0.12, 0.14, d + 0.12, wall, ry, mat);
    batch.box(p[0], y1, p[1], w + 0.18, 0.16, d + 0.18, STONE, ry, MAT.smooth);
    for (const s of [-0.22, 0.22]) batch.cylinder(p[0] + R[0] * w * s, y1 + 0.16, p[1] + R[1] * w * s, 0.13, 0.11, 0.4, '#8a4a35', 8, MAT.smooth);
  };
  /** Bay window with canted sides. */
  k.bay = (f, t, y0, y1, w, d, { wall = STONE, mat = MAT.smooth, sill = 0.7, lights = 4, rows = 3, roof = '#4c514e', frame = LEAD } = {}) => {
    const pts = [[t - w / 2 - d * 0.7, 0], [t - w / 2, d], [t + w / 2, d], [t + w / 2 + d * 0.7, 0]];
    for (let i = 0; i < 3; i++) {
      const [p, q] = [pts[i], pts[i + 1]], A = f.at(p[0], 0, p[1]), B = f.at(q[0], 0, q[1]), l = Math.hypot(B[0] - A[0], B[2] - A[2]);
      let m = [(B[2] - A[2]) / l, -(B[0] - A[0]) / l];
      if (m[0] * f.n[0] + m[1] * f.n[1] < 0) m = [-m[0], -m[1]];
      const g = wallFrame([A[0], A[2]], [B[0], B[2]], m);
      batch.slab(g, 0, l, y0, y1, -0.05, 0, wall, mat);
      batch.slab(g, 0, l, y1 - 0.14, y1, 0, 0.1, wall, mat);
      const c = i === 1 ? lights : 1, s = (l - 0.24) / c;
      for (let j = 0; j < c; j++) k.win(g, 0.12 + s * (j + 0.5), y0 + sill, s - 0.14, y1 - y0 - sill - 0.35, { jamb: 0, sill: j ? 0 : 0, head: 0, cols: 2, rows, frame });
    }
    const T = pts.map(([p, o]) => f.at(p, y1, o ? o + 0.12 : 0)), U = [f.at(t - w / 2 + 0.2, y1 + 0.45, 0), f.at(t + w / 2 - 0.2, y1 + 0.45, 0)];
    batch.quad(T[1], T[2], U[1], U[0], roof, MAT.seam); batch.tri(T[0], T[1], U[0], roof, MAT.seam); batch.tri(T[2], T[3], U[1], roof, MAT.seam);
  };
  /** Door with a surround: 'stone' (flat, with entablature), 'arch', or 'pediment'. */
  k.door = (f, t, y, w, h, kind, hex = '#4b2f20', stone = STONE) => {
    doorLeaves(batch, f, t, y, w, h, 0.05, hex, { transom: kind === 'arch' ? 0 : 0.45, glazed: 0.4, leaves: w > 1.5 ? 2 : 1 });
    if (kind === 'arch') {
      batch.extrude(f, Array.from({ length: 11 }, (_, i) => [t + Math.cos((Math.PI * i) / 10) * w / 2, y + h - 0.02 + Math.sin((Math.PI * i) / 10) * w * 0.4]), 0, 0.06, GLASS, MAT.glass);
      archRing(batch, f, t, y + h, w / 2, w / 2 + 0.4, 0, 0.22, stone, MAT.smooth, 11);
    }
    for (const s of [-1, 1]) batch.slab(f, t + s * (w / 2 + 0.2) - 0.2, t + s * (w / 2 + 0.2) + 0.2, y - 0.2, y + h, 0, 0.24, stone, MAT.smooth);
    if (kind !== 'arch') {
      batch.slab(f, t - w / 2 - 0.45, t + w / 2 + 0.45, y + h, y + h + 0.42, 0, 0.28, stone, MAT.smooth);
      batch.slab(f, t - w / 2 - 0.58, t + w / 2 + 0.58, y + h + 0.42, y + h + 0.56, 0, 0.42, stone, MAT.smooth);
      if (kind === 'pediment') batch.extrude(f, [[t - w / 2 - 0.58, y + h + 0.56], [t + w / 2 + 0.58, y + h + 0.56], [t, y + h + 1.15]], 0, 0.36, stone, MAT.smooth);
    }
    batch.detail(() => { for (const s of [-1, 1]) sconce(batch, f, t + s * (w / 2 + 0.75), y + 1.95, 0.02); });
  };
  /** Raised terrace across the front behind a low wall, with steps down to the walk. */
  k.terrace = (a, c, d, y, t, { wall = '#6a4537', mat = MAT.brick, w = 1.9, high = 0.75, v = 0, cap = STONE } = {}) => {
    const f = k.front(v, 0), foot = Math.min(k.earth(a, -d + v), k.earth(c, -d + v), k.earth((a + c) / 2, -d + v)) - 0.5;
    batch.slab(f, a + 0.05, c - 0.05, foot, y, 0, d - 0.05, '#8f8b82', MAT.concrete);
    const run = (p, q, o0, o1) => { batch.slab(f, p, q, foot, y + high, o0, o1, wall, mat); batch.slab(f, p - 0.05, q + 0.05, y + high, y + high + 0.1, o0 - 0.05, o1 + 0.05, cap, MAT.smooth); };
    if (t - w / 2 - 0.3 > a + 0.4) run(a, t - w / 2 - 0.2, d - 0.32, d + 0.02);
    if (t + w / 2 + 0.3 < c - 0.4) run(t + w / 2 + 0.2, c, d - 0.32, d + 0.02);
    run(a, a + 0.32, 0, d - 0.32); run(c - 0.32, c, 0, d - 0.32);
    addSteps(batch, f, t, w, y, d - 0.02, 0.35, '#99948a');
  };
  k.hedge = (a, c, o, high = 0.8, v = 0) => batch.detail(() => { // yews: overlapping lumps of uneven size and shade
    const f = k.front(v, 0), r = ctx.rand;
    for (let t = a + 0.3; t < c - 0.2; t += 0.42) {
      const q = high * (0.8 + 0.4 * r()), s = 0.36 + 0.16 * r(), p = f.at(t, 0, o + (r() - 0.5) * 0.3), g = k.earth(t, v - o);
      batch.add(new THREE.IcosahedronGeometry(1, 1).scale(s, q * 0.62, s).rotateY(r() * 6).translate(p[0], g + q * 0.42, p[2]), shade('#34452b', 0.75 + 0.5 * r()), MAT.fabric);
    }
  });
  k.letters = (f, t, y, h, text, hex = '#d9c79a') => { const w = h * text.length * 0.78; ctx.signs.put(batch, f, t - w / 2, t + w / 2, y, y + h, 0.05, ctx.signs.text(text, w / h, { fg: hex, font: '700 100px Georgia, "Times New Roman", serif' }), 0.3); };
  /** Half-timbering over stucco: posts, rails and a few braces. */
  k.timber = (f, a, c, y0, y1, o = 0, step = 0.62) => {
    const T = (p, q, r, s) => batch.slab(f, p, q, r, s, o, o + 0.07, TIMBER, MAT.wood);
    T(a, c, y0, y0 + 0.2); T(a, c, y1 - 0.2, y1);
    batch.detail(() => { const m = Math.max(1, Math.round((c - a) / step)); for (let i = 0; i <= m; i++) { const t = a + ((c - a) * i) / m; T(Math.max(a, t - 0.075), Math.min(c, t + 0.075), y0, y1); } });
  };
  return k;
}

const BRICK = { wall: '#503931', mat: MAT.brick, trim: STONE, frame: WHITE };
const SASH = { pattern: { w: 1.1, h: 1.7, sill: 0.8, depth: 0.16, cols: 2, rows: 4, bar: 0.035, sillH: 0.13, lintel: 0.2, blinds: 0.6 }, bay: 2.9 };
const STONES = { pattern: { w: 1.25, h: 1.55, sill: 0.85, depth: 0.2, cols: 2, rows: 3, bar: 0.05, sillH: 0.16, lintel: 0.22, jamb: 0.2, blinds: 0.5 }, bay: 3 };
const BLANK = { pattern: 'plain' };
const gable = (a, c, eave, peak, up = 0.35) => [[a - 0.12, eave - 0.1], [a - 0.12, eave + 0.45], [(a + c) / 2, peak + up], [c + 0.12, eave + 0.45], [c + 0.12, eave - 0.1]];

const HOUSES = {
  // Chi Psi: coursed Lannon stone, steep slate roof between coped gables, central gable with oriel.
  way_66209569: [ROW, (k) => {
    const S = { wall: '#897b66', mat: MAT.rock, trim: '#b9ab8c', frame: LEAD, ...STONES }, f = k.front(), W = 15.1, e = 9, p = 13.6;
    k.mass(0, W, 0, 10.6, 0, e, S, 3, { front: BLANK, plinth: 1.1 });
    k.mass(1.7, 13.8, 10.6, 24.2, 0, 9.4, S, 3);
    k.roof(0.3, W - 0.3, 0, 10.6, e, p, 'u', 'gabled', { ...S, roof: '#686863' });
    k.roof(1.7, 13.8, 5.3, 24.2, 9.4, 13.4, 'v', 'gabled', { ...S, roof: '#5f5f5c' });
    for (const s of [-1, 1]) k.parapet(k.sideAt(s < 0 ? 0 : W, s), gable(0, 10.6, e, p), e - 0.3, S.wall, S.mat, 0.42, S.trim);
    const g = k.front(-0.7, 0);
    for (const s of [0, 1]) k.batch.slab(k.sideAt(s ? 11 : 4.4, s ? 1 : -1, -0.7), 0, 0.75, -1, 10.6, -0.3, 0, S.wall, S.mat);
    k.parapet(g, [[4.4, 10.5], [4.4, 11], [7.7, 15], [11, 11], [11, 10.5]], -1, S.wall, S.mat, 0.6, S.trim);
    k.roof(4.6, 10.8, -0.4, 5, 10.7, 14.6, 'v', 'gabled', { ...S, roof: '#686863' });
    k.win(g, 7.7, 1.8, 3.6, 2.5, { trim: S.trim, cols: 6, rows: 4, frame: LEAD, jamb: 0.24, head: 0.35 });
    k.bay(g, 7.7, 5, 11.2, 1.9, 0.8, { wall: S.trim, lights: 2, rows: 6, sill: 0.8, frame: LEAD });
    k.win(g, 7.7, 12, 0.45, 1, { trim: S.trim, cols: 1, rows: 2, frame: LEAD });
    for (const t of [2.2, 12.9]) {
      k.door(f, t, 1.4, 1.5, 2.1, 'arch', '#3f2a1e', S.trim);
      k.win(f, t, 5.4, 1.9, 1.5, { trim: S.trim, cols: 3, rows: 3, frame: LEAD, jamb: 0.2 });
    }
    k.dormers(f, [2.2, 12.9], e - 1.1, (p - e) / 5.3, 5.3, { wall: S.wall, mat: S.mat, trim: '#5d7a6a', roof: '#686863' });
    k.chimney(0.4, 5.3, 0.9, 1.9, 11, 16, S.wall, S.mat);
    k.terrace(-1, 16.1, 3.4, 1.35, 12.9, { wall: S.wall, mat: S.mat, high: 0.9 });
    k.hedge(-0.8, 11, 3.9, 0.55);
  }],
  // Phi Kappa Psi (1907): Georgian brick with a two-storey white portico and three pedimented dormers.
  way_126010832: [ROW, (k) => {
    const S = { ...BRICK, wall: '#45302a', mat: MAT.oldbrick, trim: '#b8ae9a', ...SASH }, f = k.front(3, 0), e = 8, top = 11.4, B = k.batch, wood = MAT.paint;
    k.mass(0, 15.6, 3, 17.4, 0, e, S, 2, { front: { ...SASH, bay: 3.1 }, plinth: 1.3 });
    k.mass(4, 12.9, 17.4, 21.1, 0, 6.6, S, 2); k.flat(4, 12.9, 17.4, 21.1, 6.9, S);
    k.deck(0, 15.6, 3, 17.4, e + 0.2, top, 4.2, { trim: WHITE, roof: '#66686c' });
    B.slab(f, 0, 15.6, e - 0.5, e + 0.1, 0, 0.2, WHITE, wood);
    const c = 7.9, a = 4.7, d = 11.1, o = 2.9, y = 1.35;
    B.slab(f, a - 0.3, d + 0.3, 7.3, 8.3, 0, o, WHITE, wood); B.slab(f, a - 0.6, d + 0.6, 8.3, 8.5, 0, o + 0.35, WHITE, wood);
    B.extrude(f, [[a - 0.6, 8.5], [d + 0.6, 8.5], [c, 10.3]], -1.5, o + 0.05, '#cfccc2', wood);
    for (const s of [-1, 1]) B.extrude(f, [[c, 10.3], [c, 10.55], [c + s * 4, 8.6], [c + s * 3.8, 8.45]], -1.5, o + 0.4, WHITE, wood);
    B.slab(f, a, d, 4.5, 4.75, 0, o - 0.4, WHITE, wood);
    B.slab(f, a + 0.6, d - 0.6, 5.55, 5.63, o - 0.45, o - 0.37, WHITE, wood);
    B.bars(f.at(a + 0.6, 4.8, o - 0.41), f.at(d - 0.6, 4.8, o - 0.41), f.at(d - 0.6, 5.55, o - 0.41), f.at(a + 0.6, 5.55, o - 0.41), WHITE, [f.n[0], 0, f.n[1]]);
    for (const t of [a + 0.2, a + 1.45, d - 1.45, d - 0.2]) {
      const p = f.at(t, 0, o - 0.45);
      B.slab(f, t - 0.42, t + 0.42, y, y + 0.35, o - 0.87, o - 0.03, WHITE, wood); B.slab(f, t - 0.4, t + 0.4, 6.95, 7.3, o - 0.85, o - 0.05, WHITE, wood);
      B.cylinder(p[0], y + 0.35, p[2], 0.33, 0.27, 5.3, WHITE, 18, wood); B.cylinder(p[0], 6.6, p[2], 0.27, 0.38, 0.38, WHITE, 18, wood);
    }
    k.door(f, c, y, 1.7, 2.4, 'stone', '#e2dfd5', WHITE); k.door(f, c, 4.77, 1.5, 2, 'stone', '#e2dfd5', WHITE);
    k.letters(k.front(3 - o, 0), c, 7.5, 0.5, 'PHI KAPPA PSI', '#2c2a28');
    k.dormers(k.front(3, 0), [2.7, 12.9], e - 0.5, 0.81, 4.2, { wall: WHITE, trim: WHITE, roof: '#66686c' });
    k.dormers(k.front(3.6, 0), [7.8], e + 0.6, 0.81, 4.2, { wall: WHITE, trim: WHITE, roof: '#66686c' });
    k.terrace(0, 15.6, 3.6, y, c, { v: 3, wall: S.wall, mat: S.mat, w: 2.6, high: 0.55 });
    k.chimney(0.6, 10, 0.8, 1.3, 7, 13, S.wall, S.mat); k.hedge(0.2, 5.6, 4.1, 0.6, 3); k.hedge(10.2, 15.4, 4.1, 0.6, 3);
  }],
  // Phi Sigma Kappa (1928): stucco, field stone and half-timbering under one sweeping roof.
  way_66209575: [ROW, (k) => {
    const S = { wall: CREAM, mat: MAT.concrete, trim: '#8a765a', frame: IRON, pattern: { w: 1.1, h: 1.35, sill: 0.9, depth: 0.14, cols: 2, rows: 3, bar: 0.05, jamb: 0.07, sillH: 0.07, lintel: 0.09 }, bay: 3.3 }, ST = { wall: '#817765', mat: MAT.rock }, roof = '#5e5347', B = k.batch, f = k.front(), g = k.front(2.8, 0);
    k.mass(0, 17, 0, 10, 0, 7.6, S, 2, { front: { pattern: 'plain', ground: S.pattern, bay: 3 }, plinth: 1.2 });
    k.mass(17, 23.4, 2.8, 10, 0, 6.6, S, 2, { front: BLANK, side: BLANK });
    k.roof(0, 15.5, 0, 10, 7.6, 16, 'u', 'hipped', { ...S, roof });
    k.roof(9, 23.2, 1.4, 10, 6.8, 14, 'u', 'gabled', { ...S, wall: ST.wall, mat: ST.mat, roof });
    B.slab(k.sideAt(23.4, 1), 2.9, 10, -1, 6.6, -0.1, 0.06, ST.wall, ST.mat);
    for (const [a, c] of [[1.2, 4.8], [6, 9.4]]) { k.timber(f, a, c, 4.3, 7.5); k.win(f, (a + c) / 2, 5.2, 1.5, 1.5, { trim: TIMBER, mat: MAT.wood, jamb: 0.1, head: 0.1, sill: 0.1, frame: IRON }); }
    // Jettied room over the arched door, and the timbered bay beside the chimney.
    B.slab(f, 11.4, 16.6, 4, 7.4, 0, 1.2, CREAM, MAT.concrete); k.timber(f, 11.4, 16.6, 4, 7.4, 1.2); B.slab(f, 11.3, 16.7, 3.75, 4, 0, 1.3, TIMBER, MAT.wood);
    k.win(f, 14, 5, 1.8, 1.6, { o: 1.2, trim: TIMBER, mat: MAT.wood, jamb: 0.1, head: 0.1, sill: 0.1, cols: 3, rows: 4, frame: IRON });
    k.roof(11.2, 16.8, -1.4, 5, 7.4, 10.9, 'v', 'gabled', { wall: CREAM, mat: MAT.concrete, roof }); k.timber(k.front(-1.2, 0), 12.4, 15.6, 7.6, 8.4, 0.02);
    B.slab(f, 10.4, 17, -0.5, 3.9, 0, 0.12, ST.wall, ST.mat); k.door(k.front(-0.12, 0), 14, 1.3, 1.5, 2, 'arch', '#33231a', '#a1937a');
    k.win(g, 18.4, 2, 1.3, 1.5, { trim: '#8a765a', frame: IRON, rows: 4 }); k.bay(g, 21, 1.4, 6.2, 1.4, 0.9, { wall: TIMBER, mat: MAT.wood, roof, lights: 2, rows: 5, frame: IRON });
    k.chimney(23.6, 6.2, 1.1, 2.4, -0.6, 17.4, '#6a4a3c', MAT.oldbrick);
    B.slab(k.sideAt(23.4, 1), 4.6, 7.8, -1, 8.5, 0, 1.15, ST.wall, ST.mat);
    k.terrace(9.6, 23.4, 3.6, 1.25, 21.8, { ...ST, v: 0, high: 0.5, w: 1.7 }); k.hedge(9.6, 20, 4.2, 0.7);
  }],
  // Delta Kappa Epsilon: four flat storeys of brick over arched French doors, brick terrace in front.
  way_66209598: [ROW, (k) => {
    const S = { ...BRICK, wall: '#513b32', ...SASH }, f = k.front(), W = 11.5;
    k.mass(0, W, 0, 19.4, 0, 11.7, S, 4, { front: BLANK, plinth: 1.2 }); k.flat(0, W, 0, 19.4, 12.1, S);
    for (const t of [2.2, 5.75, 9.3]) {
      k.win(f, t, 1.4, 1.5, 2, { arch: true, cols: 4, rows: 4, sill: 0 });
      k.win(f, t, 5.1, 1.9, 1.7, { cols: 4, rows: 4, head: 0.3 }); k.win(f, t, 8, 1.9, 1.5, { cols: 4, rows: 4 }); k.batch.slab(f, t - 1, t + 1, 10.75, 11.35, 0, 0.05, '#8a6350', S.mat);
    }
    k.batch.slab(f, 0, W, 4.55, 4.8, 0, 0.12, STONE, MAT.smooth); k.batch.slab(f, 0, W, 10.2, 10.45, 0, 0.2, STONE, MAT.smooth);
    k.batch.slab(f, 4.6, 6.9, 5, 5.15, 0, 0.7, STONE, MAT.smooth); k.batch.bars(f.at(4.6, 5.15, 0.66), f.at(6.9, 5.15, 0.66), f.at(6.9, 6, 0.66), f.at(4.6, 6, 0.66), IRON, [f.n[0], 0, f.n[1]]);
    k.terrace(0, W, 3.6, 1.3, 1.1, { wall: S.wall, high: 0.8, w: 1.3 }); k.hedge(2.6, W, 4.1, 0.5); k.letters(f, 5.75, 10.86, 0.42, '\u0394\u039A\u0395');
  }],
  // Delta Tau Delta: brick with stone bands, stepped parapet and a two-storey bay. Front assumed.
  way_66209576: [ROW, (k) => {
    const S = { ...BRICK, wall: '#563e35', mat: MAT.oldbrick, ...STONES, frame: LEAD }, f = k.front(), W = 10.6;
    k.mass(0, W, 0, 18.5, 0, 11.4, S, 3, { front: BLANK, plinth: 1.2 }); k.mass(5.3, W, 18.5, 21, 0, 9, S, 3); k.flat(0, W, 0, 18.5, 11.7, S);
    k.parapet(f, [[0, 11.6], [2.6, 11.6], [2.6, 12.3], [5.3, 13.4], [8, 12.3], [8, 11.6], [W, 11.6]], 11, S.wall, S.mat);
    k.bay(f, 7.4, 1.2, 7.9, 2.3, 0.9, { lights: 3, rows: 6, sill: 0.7 }); k.door(f, 2.3, 1.25, 1.3, 2.3, 'arch');
    k.win(f, 2.3, 5.3, 1.7, 1.7, { cols: 3, rows: 4, frame: LEAD, jamb: 0.2 }); for (const t of [2.3, 7.4]) k.win(f, t, 8.8, 1.9, 1.5, { cols: 3, rows: 3, frame: LEAD, jamb: 0.2 });
    k.batch.slab(f, 0, W, 4.6, 4.8, 0, 0.09, STONE, MAT.smooth); k.letters(f, 5.3, 11.9, 0.55, '\u0394\u03A4\u0394');
    k.terrace(0, W, 2.6, 1.2, 2.3, { wall: S.wall, mat: S.mat, w: 1.6 }); k.hedge(3.8, W, 3.1, 0.6);
  }],
  // Students' Co-op (Psi Upsilon, 1908): pale cement front, low gabled parapet, three bays of windows
  // above square columns, wide steps.
  way_66209604: [ROW, (k) => {
    const S = { wall: '#8d8c89', mat: MAT.concrete, trim: '#aeada6', trimMat: MAT.concrete, frame: '#3a3d40', pattern: { w: 1.2, h: 1.6, sill: 0.85, depth: 0.2, cols: 2, rows: 2, bar: 0.05, sillH: 0.12 }, bay: 3.2 }, f = k.front(), W = 11.9, B = k.batch;
    k.mass(0, W, 0, 18.5, 0, 11.4, S, 3, { front: BLANK, plinth: 1.4 }); k.mass(4.6, W, 18.5, 26, 0, 6, S, 2); k.flat(4.6, W, 18.5, 26, 6.2, S); k.flat(0.05, W - 0.05, 0.4, 18.5, 11.6, { ...S, coping: '#6b6d6e' });
    k.parapet(f, [[-0.1, 11.7], [1.6, 11.8], [4.6, 13.1], [7.4, 13.1], [10.3, 11.8], [W + 0.1, 11.7]], 11, S.wall, S.mat, 0.4, '#3b3d3f');
    B.slab(f, 2.4, 9.5, 1.45, 4, -0.02, 0.02, '#26282a', MAT.smooth); // shadow of the recessed entrance
    for (const t of [4.75, 7.1]) B.slab(f, t - 0.32, t + 0.32, 1.4, 4, 0, 0.3, S.wall, S.mat);
    for (const t of [2.2, 9.65]) B.slab(f, t - 0.4, t + 0.4, 1.4, 10.4, 0, 0.3, S.wall, S.mat);
    B.slab(f, 1.8, 10.05, 4, 4.5, 0, 0.32, S.wall, S.mat); B.slab(f, 1.8, 10.05, 10.4, 10.8, 0, 0.4, S.trim, S.mat); doorLeaves(B, f, 5.92, 1.45, 1.6, 2.4, 0.06, '#3b3f42', { transom: 0.4, glazed: 0.6 });
    for (const t of [3.55, 5.92, 8.3]) for (const y of [5.2, 8.1]) k.win(f, t, y, 1.45, 1.8, { trim: S.trim, mat: S.mat, jamb: 0, head: 0.1, cols: 2, rows: 2, frame: '#34373a' });
    for (const t of [0.9, 11]) k.win(f, t, 2.4, 0.6, 1.2, { trim: S.trim, mat: S.mat, jamb: 0, cols: 1, rows: 2, frame: '#34373a' });
    k.terrace(0, W, 3, 1.4, 5.92, { wall: '#787874', mat: MAT.rock, w: 4, high: 0.6, cap: '#a5a49e' }); k.hedge(0.4, 3.4, 3.7, 0.9); k.hedge(8.6, W, 3.7, 0.9);
  }],
  // Alpha Delta Phi: gable to the street. Front assumed.
  way_66209585: [ROW, (k) => {
    const S = { ...BRICK, wall: '#503d36', mat: MAT.oldbrick, ...STONES, frame: WHITE }, f = k.front(), W = 11.8, e = 8.3, p = 12.8, r = '#8a8f93';
    k.mass(0, W, 0, 19.4, 0, e, S, 3, { front: BLANK, plinth: 1 }); k.roof(0, W, 0.2, 19.4, e, p, 'v', 'gabled', { ...S, roof: r });
    k.parapet(f, gable(0, W, e, p), e - 0.3, S.wall, S.mat);
    k.win(f, 5.9, 9.3, 1.9, 1.5, { cols: 3, rows: 3, jamb: 0.2 }); for (const t of [2.3, 5.9, 9.5]) k.win(f, t, 6, 1.4, 1.6, { cols: 2, rows: 4 });
    k.bay(f, 3, 1, 4.6, 2, 0.9, { lights: 3, rows: 4 }); k.door(f, 8.6, 1.05, 1.4, 2.3, 'pediment'); k.win(f, 5.9, 2, 1, 1.7, { rows: 4 });
    k.dormers(k.sideAt(0, -1), [6, 11.5], e, (p - e) / 5.9, 5.9, { roof: r }); k.dormers(k.sideAt(W, 1), [6, 11.5], e, (p - e) / 5.9, 5.9, { roof: r });
    k.chimney(9.6, 12, 0.8, 1.2, 9, 14, S.wall, S.mat); k.terrace(0, W, 2.8, 1, 8.6, { wall: S.wall, mat: S.mat, w: 1.7, high: 0.5 }); k.letters(f, 5.9, 11.1, 0.5, '\u0391\u0394\u03A6'); k.hedge(0.2, 7.4, 3.3, 0.6);
  }],
  // YMCA, 1801: tall ridge on the left, cross gable on the right. Front assumed.
  way_153929660: [ROW, (k) => {
    const S = { ...BRICK, wall: '#a29b8a', mat: MAT.concrete, trim: '#5b4a3c', trimMat: MAT.paint, frame: WHITE, ...SASH }, f = k.front(), r = '#6d7780';
    k.mass(0, 9.6, 0, 12.2, 0, 9.4, S, 3, { plinth: 1 }); k.mass(9.6, 17.6, 0.9, 15.2, 0, 9.2, S, 3, { front: BLANK, plinth: 1 });
    k.roof(0, 11, 0, 12.2, 9.4, 15.4, 'u', 'gabled', { ...S, trim: '#5b4a3c', roof: r }); k.roof(9.6, 17.6, 0.9, 15.2, 9.2, 13.4, 'v', 'gabled', { ...S, trim: '#5b4a3c', roof: r });
    const g = k.front(0.9, 0); for (const y of [2, 5]) k.win(g, 13.6, y, 2.6, 1.7, { trim: '#5b4a3c', mat: MAT.paint, cols: 4, rows: 3 }); k.win(g, 13.6, 7.6, 1.6, 1.3, { trim: '#5b4a3c', mat: MAT.paint, cols: 3, rows: 3 }); k.timber(g, 9.9, 17.3, 9, 10.2);
    k.dormers(f, [2.7, 6.5], 9.4, 1, 6.1, { wall: S.wall, mat: S.mat, trim: '#5b4a3c', roof: r }); k.chimney(0.5, 6, 0.9, 1.5, 10, 16.8);
    k.door(f, 7.6, 1.05, 1.4, 2.3, 'stone', '#3a2a22', '#5b4a3c'); k.terrace(0, 9.6, 2.8, 1, 7.6, { wall: '#787265', mat: MAT.rock, w: 1.8, high: 0.5 }); k.hedge(9.9, 17.4, -0.2, 0.9);
  }],
  // Pi Kappa Alpha: long ridge parallel to the avenue, dark red roof. Front assumed after its Tudor neighbours.
  way_153929657: [ROW, (k) => {
    const S = { ...BRICK, wall: '#4e362e', ...STONES, frame: LEAD }, f = k.front(), W = 18.5, e = 9, p = 13.9, r = '#6b4a42';
    k.mass(0, W, 0, 9.9, 0, e, S, 3, { front: { ...STONES, bay: 3.1 }, plinth: 1.2 }); k.roof(0.3, W - 0.3, 0, 9.9, e, p, 'u', 'gabled', { ...S, roof: r });
    for (const s of [-1, 1]) k.parapet(k.sideAt(s < 0 ? 0 : W, s), gable(0, 9.9, e, p), e - 0.3, S.wall, S.mat);
    for (const t of [3.2, 15.3]) { k.batch.slab(k.front(-0.5, 0), t - 2.2, t + 2.2, -1, 9.3, -0.5, 0, S.wall, S.mat); k.parapet(k.front(-0.5, 0), [[t - 2.2, 9.2], [t - 2.2, 9.7], [t, 12.9], [t + 2.2, 9.7], [t + 2.2, 9.2]], 9, S.wall, S.mat, 0.5); k.roof(t - 2, t + 2, -0.1, 4, 9.2, 12.4, 'v', 'gabled', { ...S, roof: r });
      for (const y of [1.9, 4.8, 7.4]) k.win(k.front(-0.5, 0), t, y, 2.3, 1.6, { cols: 4, rows: 4, jamb: 0.2, frame: LEAD }); }
    k.dormers(f, [7.6, 10.9], e, (p - e) / 4.95, 4.95, { wall: S.wall, mat: S.mat, trim: '#5a4436', roof: r }); k.door(f, 9.3, 1.25, 1.6, 2.2, 'arch'); k.chimney(17.9, 5, 0.9, 1.7, 9, 15.6, S.wall);
    k.terrace(0, W, 3.2, 1.2, 9.3, { wall: S.wall, w: 2, high: 0.6 }); k.letters(f, 9.3, 8.1, 0.55, '\u03A0\u039A\u0391'); k.hedge(0.4, 7.6, 3.8, 0.6); k.hedge(11, W, 3.8, 0.6);
  }],
  // Sigma Alpha Epsilon: buff stone, very steep seamed roof between stone gables, copper-roofed bay.
  way_153929655: [ROW, (k) => {
    const S = { wall: '#8c8371', mat: MAT.rock, trim: '#b5a88b', frame: IRON, ...STONES }, f = k.front(), W = 12.1, e = 7.6, p = 13.4, D = 6;
    k.mass(0, W, 0, D, 0, e, S, 2, { front: BLANK, plinth: 1.2 }); k.mass(0, W, D, 22, 0, 10.9, { ...S, wall: '#725d51', mat: MAT.brick }, 3); k.flat(0, W, D, 22, 11.3, { wall: '#725d51', mat: MAT.brick });
    k.roof(0.3, W - 0.3, 0, D * 1.5, e, p, 'u', 'gabled', { ...S, roof: '#5d574d', roofMat: MAT.seam, trim: '#3c3a34' });
    for (const s of [-1, 1]) k.parapet(k.sideAt(s < 0 ? 0 : W, s), [[0, e - 0.1], [-0.1, e + 0.6], [D * 0.68, p + 0.3], [D * 0.9, p + 0.3], [D, p - 1.5], [D, e]], e - 0.3, S.wall, S.mat, 0.5);
    for (const u of [0.35, W - 0.35]) k.chimney(u, D * 0.8, 0.7, 1.3, p - 1, 14.6, S.wall, S.mat);
    k.dormers(f, [2.6, 6.05, 9.5], e - 0.4, 1.28, 4.5, { wall: '#33312e', trim: '#3c3a34', roof: '#4a463e' });
    k.bay(f, 6.05, 1.2, 4.4, 2.8, 1, { wall: IRON, mat: MAT.paint, lights: 5, rows: 4, roof: '#4a463e', frame: IRON }); for (const t of [1.7, 10.5]) k.door(f, t, 1.25, 1.2, 2, 'arch', '#2e2620');
    for (const t of [2.6, 6.05, 9.5]) k.win(f, t, 5.4, 1.1, 1.4, { trim: S.trim, cols: 2, rows: 3, frame: IRON, jamb: 0.2 });
    k.terrace(-0.4, W + 0.4, 3.8, 1.2, 10.5, { wall: S.wall, mat: S.mat, w: 1.5, high: 0.7 }); k.hedge(7.6, 9.4, 4.4, 1.4); k.hedge(11.6, 13, 4.4, 1.4); k.letters(f, 8.7, 3.7, 0.4, '\u03A3\u0391\u0395', '#2a2622');
  }],
  // Alpha Tau Omega: Jacobean brick, shaped stone-trimmed gables along the eaves, bay and arched porch.
  way_153929658: [ROW, (k) => {
    const S = { ...BRICK, wall: '#4d3831', mat: MAT.oldbrick, trim: '#b9ad93', ...STONES, frame: LEAD }, f = k.front(), W = 15.3, e = 9.6, B = k.batch, g = k.front(-0.8, 0);
    k.mass(0, W, 0, 13.8, 0, e, S, 3, { front: BLANK, plinth: 1.2 }); k.mass(3.8, W, 13.8, 18.1, 0, 10, S, 3); k.flat(3.8, W, 13.8, 18.1, 10.3, S);
    k.deck(0, W, 0, 13.8, e, 12.8, 3, { roof: '#4d4f53', trim: '#6d6455', lap: 0.35 });
    const shaped = (v, t, w) => { const h = k.front(v, 0), a = t - w / 2, c = t + w / 2; k.parapet(h, [[a, e + 0.5], [a, e + 1.5], [a + w * 0.16, e + 1.5], [t - w * 0.2, e + 2.1], [t, e + 2.75], [t + w * 0.2, e + 2.1], [c - w * 0.16, e + 1.5], [c, e + 1.5], [c, e + 0.5]], e - 0.9, S.wall, S.mat, 0.45, S.trim); k.win(h, t, e - 0.7, 1.2, 1.4, { trim: S.trim, cols: 2, rows: 3, frame: LEAD, jamb: 0.2 }); k.roof(a + 0.2, c - 0.2, v + 0.3, v + 3, e + 0.9, e + 2.2, 'v', 'gabled', { ...S, roof: '#4d4f53' }); };
    for (const t of [1.8, 5, 8.3]) shaped(0, t, 2.5);
    B.slab(g, 10.6, W, -1, e, -0.8, 0, S.wall, S.mat); k.parapet(g, [[10.6, e], [10.6, e + 1], [11.3, e + 1.2], [12.2, e + 2.4], [12.95, e + 3.6], [13.7, e + 2.4], [14.6, e + 1.2], [W, e + 1], [W, e]], e - 0.4, S.wall, S.mat, 0.6, S.trim); k.roof(10.8, W - 0.2, -0.3, 5, e + 0.4, 12.8, 'v', 'gabled', { ...S, roof: '#4d4f53' });
    k.bay(f, 5, 1.2, 4.9, 2.4, 0.9, { wall: S.trim, lights: 4, rows: 4, roof: S.trim }); k.win(f, 1.8, 2, 1.3, 2.2, { trim: S.trim, cols: 2, rows: 4, frame: LEAD, jamb: 0.2 }); k.door(f, 9, 1.25, 1.3, 2.3, 'stone', '#3a2a22', S.trim);
    for (const t of [1.8, 4.3, 5.7, 8.7]) k.win(f, t, 5.9, 1.15, 1.7, { trim: S.trim, cols: 2, rows: 3, frame: LEAD, jamb: 0.2 }); k.door(g, 12.95, 1.25, 1.7, 1.9, 'arch', '#2f231c', S.trim); k.win(g, 12.95, 5.9, 1.4, 1.7, { trim: S.trim, cols: 2, rows: 3, frame: LEAD, jamb: 0.2 }); k.win(g, 12.95, 9.1, 1.2, 1.5, { trim: S.trim, cols: 2, rows: 3, frame: LEAD, jamb: 0.2 });
    k.chimney(0.6, 5, 1, 1.5, 9, 15, S.wall, S.mat); k.terrace(-0.4, 10.2, 3.6, 1.2, 8.9, { wall: S.wall, mat: S.mat, w: 1.9, high: 0.7 }); k.hedge(0, 7, 4.2, 0.7); k.letters(f, 7.2, 3.9, 0.45, '\u0391\u03A4\u03A9');
  }],
  // Sigma Pi: broad hip with a flat deck. Front assumed: plain Georgian.
  way_153929659: [ROW, (k) => {
    const S = { ...BRICK, wall: '#5f453a', ...SASH }, f = k.front(), W = 15.1, e = 9.2;
    k.mass(0, W, 0, 14.9, 0, e, S, 3, { plinth: 1.1 }); k.mass(2.1, 7.9, 14.9, 18, 0, 8.6, S, 3); k.flat(2.1, 7.9, 14.9, 18, 9, S); k.deck(0, W, 0, 14.9, e, 13, 3.6, { trim: WHITE });
    k.batch.slab(f, 0, W, e - 0.45, e - 0.05, 0, 0.18, WHITE, MAT.paint); k.batch.slab(f, 0, W, 4, 4.2, 0, 0.09, STONE, MAT.smooth);
    k.dormers(f, [2.9, 7.55, 12.2], e, 1.05, 3.6, {}); k.door(f, 7.55, 1.15, 1.5, 2.3, 'pediment', '#5c2a20', WHITE); k.chimney(0.5, 7, 0.8, 1.5, 8, 14.6, S.wall); k.chimney(W - 0.5, 7, 0.8, 1.5, 8, 14.6, S.wall);
    k.terrace(0, W, 3, 1.1, 7.55, { wall: S.wall, w: 2, high: 0.5 }); k.hedge(0.2, 6, 3.6, 0.7); k.hedge(9.2, W, 3.6, 0.7); k.letters(f, 11.8, 3.3, 0.5, '\u03A3\u03A0');
  }],
  // Theta Chi, facing 19th Avenue: hipped wing and higher ridge. Front assumed.
  way_153929662: [EAST, (k) => {
    const S = { wall: '#9e9787', mat: MAT.concrete, trim: '#6a5442', trimMat: MAT.paint, frame: WHITE, ...SASH }, f = k.front(1.8, 0), r = '#5b5a59';
    k.mass(0.1, 18.4, 1.8, 11.4, 0, 7.4, S, 2, { plinth: 1 }); k.roof(0.1, 18.4, 1.8, 11.4, 7.4, 12.4, 'u', 'hipped', { ...S, roof: r });
    k.mass(0.1, 5.1, 0, 2, 0, 7.2, S, 2, { front: { ...SASH, bay: 2.4 } }); k.roof(0, 5.2, 0, 6, 7.2, 10.8, 'v', 'gabled', { ...S, roof: r }); k.timber(k.front(0, 0), 0.5, 4.7, 7.3, 8.6); k.mass(18.4, 20.1, 1.9, 6.8, 0, 3.2, S, 1); k.flat(18.4, 20.1, 1.9, 6.8, 3.4, S);
    k.dormers(f, [9, 14], 7.4, 1.04, 4.8, { wall: S.wall, mat: S.mat, trim: S.trim, roof: r }); k.door(f, 8.6, 1.05, 1.3, 2.3, 'stone', '#4a2f22', '#6a5442'); k.chimney(17.6, 6.6, 0.9, 1.4, 7, 13.6); k.terrace(5.3, 18.3, 2.6, 1, 8.6, { v: 1.8, wall: '#756d5e', mat: MAT.rock, w: 1.8, high: 0.5 }); k.letters(f, 12, 4.2, 0.5, '\u0398\u03A7', '#3a2c22');
  }],
  // 1901 University (Tau Kappa Epsilon, 1925): ochre stone over a brick storey band, arched ground-floor
  // windows, broad low gable off centre.
  way_153929661: [ROW, (k) => {
    const S = { wall: '#8b7d66', mat: MAT.rock, trim: '#6e4a3b', trimMat: MAT.brick, frame: '#b9c3c4', pattern: { w: 1.25, h: 1.6, sill: 0.9, depth: 0.2, cols: 2, rows: 2, bar: 0.07, jamb: 0.2, sillH: 0.12, lintel: 0.2 }, bay: 3.2 }, f = k.front(), W = 20.5, e = 9.1, p = 11.9, r = '#5f4a40', B = k.batch;
    k.mass(0, W, 0, 9.1, 0, e, S, 3, { front: BLANK, plinth: 0.8 }); k.mass(7.7, 15.9, 9.1, 18.4, 0, 7.6, S, 2); k.flat(7.7, 15.9, 9.1, 18.4, 8, S);
    k.roof(0, W, 0, 9.1, e, p, 'u', 'gabled', { ...S, trim: '#4a3a30', roof: r }); B.slab(f, 0, W, 4.3, 5.3, 0, 0.06, '#6e4a3b', MAT.oldbrick);
    B.slab(f, 8, 16.2, -0.5, e, 0, 0.25, S.wall, S.mat); B.slab(f, 8, 16.2, 4.3, 5.3, 0.25, 0.31, '#6e4a3b', MAT.oldbrick); const g = k.front(-0.25, 0); B.extrude(g, [[8, e], [16.2, e], [12.1, 11.7]], -0.4, 0, S.wall, S.mat); k.roof(7.9, 16.3, -0.25, 4.5, e, 11.9, 'v', 'gabled', { ...S, trim: '#4a3a30', roof: r });
    const o = { trim: '#6e4a3b', mat: MAT.brick, frame: '#cfd3cf', jamb: 0.24 };
    for (const t of [1.6, 4.4, 7]) k.win(f, t, 1.3, 1.5, 1.7, { ...o, arch: true, cols: 4, rows: 3 }); for (const t of [1.6, 4.4, 7]) k.win(f, t, 5.7, 1, 1.3, o); for (const [t, v] of [[2, f], [5, f]]) for (const q of [-0.55, 0.55]) k.win(v, t + q, 7.6, 0.75, 1.2, o);
    k.win(g, 12.1, 5.7, 1.2, 1.6, o); k.win(g, 12.1, 8, 1.4, 1, { ...o, arch: true, cols: 4 }); for (const t of [10, 14.2]) k.win(g, t, 8, 0.6, 0.9, { ...o, trim: STONE, cols: 1 });
    k.door(g, 11.9, 0.9, 1.4, 2.5, 'stone', '#2f4a4c'); k.win(g, 14.6, 1.4, 1.6, 2.2, { ...o, cols: 4, rows: 4, trim: STONE }); k.win(f, 18.3, 1.3, 1.5, 1.7, { ...o, arch: true, cols: 4 }); k.win(f, 18.3, 5.7, 1.3, 1.4, o); k.batch.slab(g, 10.9, 13.3, 4.75, 4.9, 0, 0.7, STONE, MAT.smooth); B.bars(g.at(10.9, 4.9, 0.66), g.at(13.3, 4.9, 0.66), g.at(13.3, 5.6, 0.66), g.at(10.9, 5.6, 0.66), IRON, [g.n[0], 0, g.n[1]]);
    k.terrace(0, 15.4, 2.6, 0.8, 11.9, { wall: S.wall, mat: S.mat, w: 2, high: 0.3 }); k.hedge(0, 10, 3.3, 0.8);
  }],
  // Delta Chi: T-shaped hip. Front assumed.
  way_126010821: [ROW, (k) => {
    const S = { ...BRICK, wall: '#4e3730', mat: MAT.oldbrick, ...SASH }, f = k.front(), r = '#6d5a50';
    k.mass(1.9, 13.6, 0, 7.4, 0, 7.6, S, 2, { front: { ...SASH, bay: 2.9 }, plinth: 1.1 }); k.mass(1.1, 10.5, 7.4, 21.6, 0, 7.6, S, 2); k.mass(0, 2, 3.2, 7.3, 0, 5.4, S, 1); k.flat(0, 2, 3.2, 7.3, 5.6, S);
    k.roof(1.9, 13.6, 0, 7.4, 7.7, 11, 'u', 'hipped', { ...S, trim: WHITE, roof: r }); k.roof(1.1, 10.5, 3, 21.6, 7.7, 10.9, 'v', 'hipped', { ...S, trim: WHITE, roof: r });
    k.dormers(f, [5.2, 10.2], 7.7, 0.89, 3.7, { roof: r }); k.door(f, 7.75, 1.15, 1.5, 2.3, 'pediment', '#2d3b33', WHITE); k.chimney(12.8, 3.7, 0.8, 1.3, 7, 12.4, S.wall, S.mat); k.terrace(1.9, 13.6, 2.6, 1.1, 7.75, { wall: S.wall, mat: S.mat, high: 0.5 }); k.hedge(2, 6.4, 3.1, 0.6); k.hedge(9.2, 13.6, 3.1, 0.6); k.letters(f, 11.3, 4, 0.5, '\u0394\u03A7');
  }],
  // Sigma Chi (1930): stone-trimmed brick, ridge along the avenue, flat rear wing. Front assumed.
  way_126010865: [ROW, (k) => {
    const S = { wall: '#827765', mat: MAT.rock, trim: '#b6aa90', frame: LEAD, ...STONES }, f = k.front(1.3, 0), W = 16.1, e = 8.8, p = 12.8, g = k.front(0, 0), r = '#54565c';
    k.mass(0, W, 1.3, 9.5, 0, e, S, 3, { front: { ...STONES, bay: 3.2 }, plinth: 1 }); k.mass(8.6, W, 9.5, 20.4, 0, 9.8, S, 3); k.flat(8.6, W, 9.5, 20.4, 10.1, S); k.mass(0.9, 8.6, 9.5, 13.2, 0, 4, S, 1); k.flat(0.9, 8.6, 9.5, 13.2, 4.2, S);
    k.roof(0.3, W - 0.3, 1.3, 9.5, e, p, 'u', 'gabled', { ...S, roof: r }); for (const s of [-1, 1]) k.parapet(k.sideAt(s < 0 ? 0 : W, s, 1.3), gable(0, 8.2, e, p), e - 0.3, S.wall, S.mat);
    k.mass(8.7, W, 0, 1.3, 0, e, S, 3, { front: BLANK }); k.parapet(g, gable(8.7, W, e, 13), e - 0.3, S.wall, S.mat); k.roof(8.9, W - 0.2, 0.3, 5, e, 12.4, 'v', 'gabled', { ...S, roof: r }); k.bay(g, 12.4, 1, 4.7, 2.6, 0.9, { wall: S.trim, lights: 4, rows: 4 }); k.win(g, 12.4, 5.9, 2.6, 1.7, { trim: S.trim, cols: 4, rows: 3, frame: LEAD, jamb: 0.2 }); k.win(g, 12.4, 9.2, 1.6, 1.4, { trim: S.trim, cols: 3, rows: 3, frame: LEAD, jamb: 0.2 });
    k.door(f, 6.6, 1.05, 1.5, 2.1, 'arch', '#33241b', S.trim); k.dormers(f, [2.2, 5.6], e, 0.97, 4.1, { wall: S.wall, mat: S.mat, trim: '#5b4a3c', roof: r }); k.chimney(0.5, 5.4, 0.9, 1.6, 9, 14.8, S.wall, S.mat); k.terrace(0, 8.6, 3, 1, 6.6, { v: 1.3, wall: S.wall, mat: S.mat, high: 0.6 }); k.letters(f, 3.2, 4.1, 0.5, '\u03A3\u03A7', '#2f2822'); k.hedge(9, W, 1.4, 0.7, 0);
  }],
  // Second Sigma Chi house: simple hipped brick. Front assumed.
  way_126010869: [ROW, (k) => {
    const S = { ...BRICK, wall: '#553e35', ...SASH }, f = k.front(), r = '#5a5c60';
    k.mass(2.2, 12.4, 0, 3.6, 0, 7.7, S, 2, { front: { ...SASH, bay: 3.3 }, plinth: 1 }); k.mass(0, 12.4, 3.5, 17.3, 0, 7.7, S, 2); k.roof(0, 12.4, 1.4, 17.3, 7.7, 10.8, 'v', 'hipped', { ...S, trim: WHITE, roof: r }); k.roof(2.2, 12.4, 0, 8, 7.7, 10.4, 'u', 'hipped', { ...S, trim: WHITE, roof: r });
    k.dormers(f, [7.3], 7.7, 0.68, 4, { roof: r }); k.chimney(11.8, 9, 0.8, 1.3, 7, 12.2, S.wall);
    k.batch.slab(f, 2.4, 12.2, 3.9, 4.15, 0, 2.6, WHITE, MAT.paint); k.batch.slab(f, 2.2, 12.4, 4.15, 4.25, 0, 2.8, r, MAT.slate); for (const t of [2.7, 5.7, 8.9, 11.9]) { const q = f.at(t, 0, 2.4); k.batch.cylinder(q[0], 1, q[2], 0.17, 0.14, 2.9, WHITE, 12, MAT.paint); } k.door(f, 7.3, 1.05, 1.3, 2.2, 'stone', '#5c2a20', WHITE); k.terrace(2.2, 12.4, 2.8, 1, 7.3, { wall: S.wall, high: 0.05 });
  }],
  // Beta Theta Pi on the 17th Avenue corner: three flat storeys. Front assumed.
  way_126010841: [ROW, (k) => {
    const S = { ...BRICK, wall: '#533b34', mat: MAT.oldbrick, ...SASH }, f = k.front(), W = 18.6, e = 10.4;
    k.mass(0, W, 0, 10.4, 0, e, S, 3, { front: { ...SASH, bay: 3.1 }, plinth: 1.1 }); k.mass(0, 6, 10.4, 12.9, 0, 4, S, 1); k.flat(0, W, 0, 10.4, 10.8, S); k.flat(0, 6, 10.4, 12.9, 4.3, S);
    k.batch.slab(f, -0.2, W + 0.2, 9.5, 9.75, 0, 0.55, WHITE, MAT.paint); k.batch.slab(f, 0, W, 9.1, 9.5, 0, 0.2, WHITE, MAT.paint); k.batch.slab(f, 0, W, 4.1, 4.3, 0, 0.1, STONE, MAT.smooth);
    k.door(f, 9.3, 1.15, 1.6, 2.4, 'pediment', '#2f3a4a', WHITE); for (const t of [6.6, 7.9, 10.7, 12]) { const q = f.at(t, 0, 1.7); k.batch.cylinder(q[0], 1.1, q[2], 0.22, 0.18, 2.9, WHITE, 14, MAT.paint); } k.batch.slab(f, 6.2, 12.4, 4, 4.5, 0, 2.05, WHITE, MAT.paint); k.terrace(0, W, 3, 1.1, 9.3, { wall: S.wall, mat: S.mat, w: 2.4, high: 0.5 }); k.letters(f, 9.3, 4.05, 0.4, '\u0392\u0398\u03A0', '#2a2622'); k.hedge(0.3, 7.6, 3.6, 0.7); k.hedge(11, W, 3.6, 0.7);
  }],
  // Sigma Nu, 307 16th Avenue: Georgian brick, half-round gable window, stone doorcase with scrolls.
  way_66209584: [EAST, (k) => {
    const S = { ...BRICK, wall: '#4b352e', mat: MAT.oldbrick, ...SASH }, f = k.front(), W = 20.6, e = 9.2, r = '#4f5258';
    k.mass(0, W, 0, 12.5, 0, e, S, 3, { front: { ...SASH, bay: 2.95 }, plinth: 1.2 }); k.deck(0, W, 0, 12.5, e, 12.6, 4, { roof: r, trim: WHITE }); k.batch.slab(f, 0, W, e - 0.45, e - 0.05, 0, 0.18, WHITE, MAT.paint); k.batch.slab(f, 0, W, 4.2, 4.4, 0, 0.09, STONE, MAT.smooth);
    k.dormers(f, [3, 7.6, 13, 17.6], e, 0.85, 4, { roof: r }); k.door(f, 10.3, 1.25, 1.4, 2.4, 'pediment', '#33241b'); k.win(f, 13.4, 4.7, 1.3, 2, { arch: true, cols: 3, rows: 5 }); k.chimney(0.6, 6.2, 0.9, 1.9, 7, 14.4, S.wall, S.mat); k.chimney(W - 0.6, 6.2, 0.9, 1.9, 7, 14.4, S.wall, S.mat); addSteps(k.batch, f, 10.3, 2, 1.2, 0, 1.2, STONE); k.hedge(0.4, 8.8, 0.8, 0.9); k.hedge(12, W, 0.8, 0.9);
  }],
  // Kappa Kappa Gamma (1915): cream stucco cottage, tall russet hip, shed dormer, arched ground floor.
  way_119539933: [EAST, (k) => {
    const S = { wall: '#b5a98b', mat: MAT.concrete, trim: '#6a5140', trimMat: MAT.paint, frame: WHITE, ...SASH }, f = k.front(), W = 16.7, r = '#75483a', g = k.front(-1.8, 0);
    k.mass(0, W, 0, 11.5, 0, 6.2, S, 2, { front: { ...SASH, bay: 2.8 }, plinth: 0.7 }); k.roof(0, W, 0, 11.5, 6.2, 11.4, 'u', 'hipped', { ...S, roof: r }); k.dormers(f, [6.6, 8.9], 6.2, 0.9, 5.7, { wall: S.wall, mat: S.mat, trim: S.trim, roof: r }); k.chimney(0.4, 5.7, 0.9, 1.5, 6, 12.6, S.wall, S.mat);
    k.batch.slab(f, 12.2, 15.4, 0, 3, 0, 1.8, S.wall, S.mat); k.roof(12, 15.6, -1.9, 0.4, 3, 5, 'v', 'gabled', { ...S, roof: r }); k.door(g, 13.8, 0.75, 1.3, 1.9, 'arch', '#4a2f22', S.trim); addSteps(k.batch, g, 13.8, 1.8, 0.7, 0, 0.9, STONE); k.hedge(0.2, 11.8, 0.7, 0.8);
  }]
};

/** Draws the house and returns true, or returns false when the building is not one of these. */
export function chapterHouse(batch, b, ctx) {
  const house = HOUSES[b.id];
  if (!house) return false;
  // Square the axes to the building itself; the street is only nearly parallel to it.
  const [near, draw] = house, f = b.footprint;
  let best = null;
  f.forEach((p, i) => {
    const q = f[(i + 1) % f.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, m = [(q[1] - p[1]) / L, -(q[0] - p[0]) / L], d = m[0] * near[0] + m[1] * near[1];
    if (Math.abs(d) > 0.95 && (!best || L > best.L)) best = { L, n: d < 0 ? [-m[0], -m[1]] : m };
  });
  draw(kit(batch, b, ctx, best.n));
  return true;
}
