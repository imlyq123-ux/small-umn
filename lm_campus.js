import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { MAT } from './facades.js';
import {
  STONE_STEP, addLevel, addSteps, addWall, archRing, capSurface, cleanRing, doorLeaves, eachEdge, pipe, sconce, shade, wallFrame
} from './buildings.js';
import { sign } from './lm_weisman.js';

// Buildings recognised by one or two strong features. Each was compared with the University's own photo
// (campusmaps.umn.edu) and the LiDAR heights; heights here are relative to the building's ground level.

const KASOTA = '#b9ad98', GLASS = '#34434c', BRONZE = '#2f2a26';

/** Wall frame from (x0, z0) to (x1, z1) with its outside towards [nx, nz]. */
function face(x0, z0, x1, z1, nx, nz) {
  const L = Math.hypot(x1 - x0, z1 - z0), n = [(z1 - z0) / L, -(x1 - x0) / L];
  return n[0] * nx + n[1] * nz > 0 ? wallFrame([x0, z0], [x1, z1], n) : wallFrame([x1, z1], [x0, z0], [-n[0], -n[1]]);
}
const rect = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const earth = (batch, f, t, o = 1) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - batch.y; };

/** Round or tapering masonry drum in flat facets, so that brick courses are not stretched round the curve. */
function drum(batch, x, z, r0, r1, y0, y1, hex, mat, n = 36, lid = false) {
  const p = (i, r, y) => { const a = (i / n) * Math.PI * 2; return [x + Math.cos(a) * r, y, z + Math.sin(a) * r]; };
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * Math.PI * 2;
    batch.quad(p(i, r0, y0), p(i + 1, r0, y0), p(i + 1, r1, y1), p(i, r1, y1), hex, mat, [Math.cos(a), 0.01, Math.sin(a)]);
    if (lid) batch.tri(p(i, r1, y1), p(i + 1, r1, y1), [x, y1, z], hex, mat);
  }
}
/** Frame tangent to a drum at angle a. */
const tangent = (x, z, r, a, w) => { const nx = Math.cos(a), nz = Math.sin(a), k = Math.sqrt(Math.max(0, r * r - (w * w) / 4)); return face(x + nx * k + (nz * w) / 2, z + nz * k - (nx * w) / 2, x + nx * k - (nz * w) / 2, z + nz * k + (nx * w) / 2, nx, nz); };
const ringOf = (x, z, r, n = 20) => Array.from({ length: n }, (_, i) => [x + Math.cos((i / n) * Math.PI * 2) * r, z + Math.sin((i / n) * Math.PI * 2) * r]);

/** Glass set in a frame: bars every `bay` metres and at each height in `rows`. */
function glazing(batch, f, t0, t1, y0, y1, o, { bay = 1.4, rows = [], frame = BRONZE, glass = GLASS, thick = 0.07, proud = 0.1 } = {}) {
  batch.slab(f, t0, t1, y0, y1, o - 0.1, o, glass, MAT.glass);
  const n = Math.max(1, Math.round((t1 - t0) / bay));
  batch.detail(() => {
    for (let i = 0; i <= n; i++) { const t = t0 + ((t1 - t0) * i) / n; batch.slab(f, t - thick / 2, t + thick / 2, y0, y1, o, o + proud, frame, MAT.paint); }
    for (const y of [y0, ...rows, y1]) batch.slab(f, t0, t1, y - thick / 2, y + thick / 2, o, o + proud, frame, MAT.paint);
  });
}
/** Crenellated parapet along a wall. */
function merlons(batch, f, t0, t1, y, hex, mat, { w = 0.75, gap = 0.6, h = 0.75, o0 = -0.45, o1 = 0.12 } = {}) {
  const n = Math.max(1, Math.round((t1 - t0 + gap) / (w + gap))), step = (t1 - t0 + gap) / n;
  for (let i = 0; i < n; i++) batch.slab(f, t0 + i * step, t0 + i * step + step - gap, y, y + h, o0, o1, hex, mat);
}
/** Row of little arches carrying a projecting parapet. */
function corbels(batch, f, t0, t1, y, hex, mat, out = 0.3) {
  const n = Math.max(1, Math.round((t1 - t0) / 0.62)), s = (t1 - t0) / n;
  for (let i = 0; i < n; i++) batch.slab(f, t0 + i * s + 0.16, t0 + (i + 1) * s - 0.16, y, y + 0.7, 0, out * 0.8, hex, mat);
  batch.slab(f, t0, t1, y + 0.7, y + 1.15, 0, out, hex, mat);
}
const flagpole = (batch, x, y, z, h, flag) => {
  batch.cylinder(x, y, z, 0.07, 0.04, h, '#d3d3cf', 8, MAT.paint);
  if (flag) batch.quad([x, y + h - 0.2, z], [x + 1.5, y + h - 0.35, z + 0.5], [x + 1.45, y + h - 1.25, z + 0.55], [x, y + h - 1.15, z], flag, MAT.fabric, [0, 0, 1]);
};

// ---------------------------------------------------------------------------------- Armory

const BUFF = '#a58f6c', ROCK = '#9c8a72';
const armory = {
  spec: { wall: BUFF, trim: ROCK, trimMat: MAT.rock, plinth: 1.5, plinthColor: ROCK, plinthMat: MAT.rock, bay: 3.1, floor: 4.3, cornice: 'brick', ground: 'segmental', roof: '#4c4e52', roofMat: MAT.slate },
  shape: (b) => ({ // hipped drill hall between two hipped cross wings
    footprint: b.footprint.filter(([x, z]) => !(x > 1.9 && x < 9 && z < -276.5) && !(x < 0.5 && x > -4 && z < -266)), // the tower and bastion are drawn round
    bodyHeight: 11.2, tiers: [],
    prisms: [
      { corners: [[51.8, -283.1], [26.5, -239.8], [4.9, -252.3], [29.9, -298]], eave: 11.3, peak: 19.1, kind: 'hipped' },
      { corners: [[20.2, -302.6], [52, -285], [46.6, -275.4], [14.8, -293]], eave: 11.3, peak: 14.4, kind: 'hipped' },
      { corners: [[-13.2, -245.3], [18.2, -227.4], [23.4, -236.6], [-8, -254.4]], eave: 11.3, peak: 14.4, kind: 'hipped' }
    ]
  }),
  entrances: [[11.3, -231.25, 1]],
  add(batch, b, ctx, group) {
    const { wall, trim } = ctx.spec, m = MAT.oldbrick, X = 6.6, Z = -280.5;
    // Round tower: battered rock-faced foot, slim shaft, corbelled gallery, recessed lantern under a cone.
    drum(batch, X, Z, 4.15, 3.85, -1.5, 3.9, trim, MAT.rock);
    drum(batch, X, Z, 3.95, 3.7, 3.9, 4.25, shade(trim, 1.08), MAT.smooth);
    drum(batch, X, Z, 3.62, 3.5, 4.25, 14.4, wall, m);
    const n = 26;
    for (let i = 0; i < n; i++) { const f = tangent(X, Z, 3.5, (i / n) * Math.PI * 2, 0.36); batch.extrude(f, [[0, 13.4], [0.36, 13.4], [0.36, 15.4], [0, 15.4]], -0.1, 0.42, wall, m); }
    drum(batch, X, Z, 4.02, 4.02, 15.3, 17, wall, m); drum(batch, X, Z, 3.5, 4.02, 15.29, 15.3, shade(wall, 0.6), m);
    drum(batch, X, Z, 4.12, 4.12, 16.95, 17.2, trim, MAT.smooth, 36, true);
    for (let i = 0; i < 13; i++) { const f = tangent(X, Z, 4.05, (i / 13) * Math.PI * 2, 1.15); batch.slab(f, 0, 1.15, 17.2, 17.85, -0.4, 0.05, wall, m); }
    drum(batch, X, Z, 2.95, 2.95, 17.2, 20.6, wall, m);
    for (let i = 0; i < 9; i++) { const f = tangent(X, Z, 2.95, (i / 9) * Math.PI * 2 + 0.2, 0.9); batch.slab(f, 0, 0.9, 18.4, 19.9, 0, 0.05, GLASS, MAT.glass); batch.slab(f, -0.1, 1, 18.2, 18.4, 0, 0.14, trim); batch.slab(f, -0.1, 1, 19.9, 20.15, 0, 0.12, trim); }
    drum(batch, X, Z, 2.95, 4.2, 20.45, 20.6, '#5b5148', MAT.wood); drum(batch, X, Z, 4.2, 4.2, 20.6, 20.8, '#3c3e40', MAT.paint);
    drum(batch, X, Z, 4.22, 0.08, 20.8, 27.4, '#46484d', MAT.slate);
    batch.cylinder(X, 27.2, Z, 0.28, 0.1, 0.8, '#5f8576', 10, MAT.metal); flagpole(batch, X, 27.8, Z, 6.4, '#7a1424');
    // Tall narrow windows climbing with the stair.
    const slot = (x, z, r, a, y, w = 0.85, h = 2) => { const f = tangent(x, z, r, a, w); batch.slab(f, 0, w, y, y + h, 0, 0.04, GLASS, MAT.glass); batch.slab(f, -0.18, w + 0.18, y - 0.24, y, 0, 0.17, trim); archRing(batch, f, w / 2, y + h - 0.1, w / 2, w / 2 + 0.36, 0, 0.13, trim, MAT.smooth, 7); batch.detail(() => { batch.slab(f, 0, w, y + h / 2 - 0.03, y + h / 2 + 0.03, 0, 0.09, BRONZE, MAT.paint); batch.slab(f, w / 2 - 0.025, w / 2 + 0.025, y, y + h, 0, 0.08, BRONZE, MAT.paint); }); };
    for (const a of [2.6, 3.75, 4.9]) { slot(X, Z, 4, a, 1.1, 0.9, 1.5); slot(X, Z, 3.6, a - 0.35, 5.6); slot(X, Z, 3.55, a + 0.1, 10.2); }
    // Gatehouse between tower and bastion: deep round arch, small arched windows, battlements.
    const g = face(3.5, -276.8, 0.2, -269.6, -1, 0), L = g.L, mid = L / 2 + 0.2, y0 = Math.max(earth(batch, g, mid), 0) + 0.12, r = 2.05, sp = y0 + 2.3;
    batch.slab(g, -0.6, L + 0.6, -1, 1.5, 0, 0.35, trim, MAT.rock);
    const arch = Array.from({ length: 15 }, (_, i) => [mid + Math.cos((Math.PI * i) / 14) * r, sp + Math.sin((Math.PI * i) / 14) * r]);
    batch.extrude(g, [[mid - r, y0 - 0.4], [mid + r, y0 - 0.4], ...arch], 0.3, 0.37, '#1f1a17', MAT.paint);
    archRing(batch, g, mid, sp, r, r + 0.75, 0, 0.75, shade(wall, 1.12), MAT.smooth, 15); archRing(batch, g, mid, sp, r + 0.75, r + 1, 0, 0.62, trim, MAT.rock, 15);
    for (const k of [-1, 1]) batch.slab(g, mid + k * (r + 0.5) - 0.5, mid + k * (r + 0.5) + 0.5, y0 - 1, sp, 0, 0.75, trim, MAT.rock);
    batch.detail(() => { doorLeaves(batch, g, mid, y0, 3, 3.2, 0.42, '#4c3222', { transom: 0.7 }); sconce(batch, g, mid - r - 1.5, y0 + 3, 0.1); sconce(batch, g, mid + r + 1.5, y0 + 3, 0.1); });
    for (let i = 0; i < 6; i++) { const t = 0.75 + (i * (L - 1.5)) / 5; batch.slab(g, t - 0.35, t + 0.35, 7.5, 8.9, 0, 0.05, GLASS, MAT.glass); archRing(batch, g, t, 8.85, 0.35, 0.62, 0, 0.12, trim, MAT.smooth, 7); }
    batch.slab(g, 0, L, 7.1, 7.35, 0, 0.16, trim); corbels(batch, g, 0, L, 10, wall, m); batch.slab(g, 0, L, 11.1, 11.8, -0.45, 0.3, wall, m); merlons(batch, g, 0, L, 11.8, wall, m, { o1: 0.3 });
    const turret = (x, z, R, yb, yt, o = 1.12) => { // corner turret, corbelled out if it starts above ground
      if (yb > 0) { drum(batch, x, z, 0.25, R, yb - 1.9, yb, trim, MAT.smooth, 20); } else drum(batch, x, z, R * 1.08, R * 1.05, -1.4, 1.6, trim, MAT.rock, 26);
      drum(batch, x, z, R, R, Math.max(yb, 1.6), yt, wall, m, 26); drum(batch, x, z, R, R * o, yt - 0.02, yt + 0.4, wall, m, 26); drum(batch, x, z, R * o, R * o, yt + 0.4, yt + 1.1, wall, m, 26, true);
      const k = Math.max(6, Math.round(R * 4.4)); for (let i = 0; i < k; i++) { const f = tangent(x, z, R * o, (i / k) * Math.PI * 2, 0.62); batch.slab(f, 0, 0.62, yt + 1.1, yt + 1.75, -0.32, 0.02, wall, m); }
    };
    turret(-1, -268.4, 2.2, 0, 11.4);
    for (const a of [2.7, 3.9]) { slot(-1, -268.4, 2.2, a, 2.2, 0.75, 1.7); slot(-1, -268.4, 2.2, a, 7.2, 0.75, 1.9); }
    for (const [x, z] of [[20.6, -302.3], [51.8, -284.8], [18, -227.9], [-12.6, -245.4]]) { turret(x, z, 1.35, 7.2, 12); flagpole(batch, x, 13.5, z, 4.5); }
    for (const [x, z] of [[25, -286.6], [14.4, -249.6], [45.6, -275.2], [24.6, -238.4]]) { batch.box(x, 11, z, 1.7, 5.2, 1.7, wall, 0.49, m); batch.box(x, 16.2, z, 2.05, 0.6, 2.05, trim, 0.49); }
  }
};

// ---------------------------------------------------------------------------------- brick halls

const eddy = {
  spec: { wall: '#6f4034', trim: '#7d5044', trimMat: MAT.rock, frame: '#3b2c26', pattern: { w: 1.05, h: 2.1, sill: 0.8, depth: 0.2, rows: 2, bar: 0.06, sillH: 0.2, lintel: 0.34 }, bay: 2.35, floor: 3.75, plinth: 1.3, plinthColor: '#75584c', roof: '#59534f', roofMat: MAT.slate },
  add(batch, b, ctx) { // belfry tower: brick shaft, stone-trimmed belvedere, steep slate spire with iron cresting
    const x = -327.4, z = -326, a = 0.515, w = 5, { wall, trim } = ctx.spec, box = (y, W, h, hex, mat) => batch.box(x, y, z, W, h, W, hex, a, mat);
    box(3, w, 17.2, wall, MAT.oldbrick); box(17.2, w + 0.35, 0.35, trim, MAT.smooth); box(20.2, w + 0.5, 0.45, trim, MAT.smooth); box(20.6, w + 1, 0.3, wall, MAT.oldbrick); box(20.9, w + 1.4, 0.25, trim, MAT.smooth);
    for (let i = 0; i < 4; i++) {
      const q = a - (i * Math.PI) / 2, c = [Math.cos(q), -Math.sin(q)], f = wallFrame([x + c[0] * w / 2 - c[1] * w / 2, z + c[1] * w / 2 + c[0] * w / 2], [x + c[0] * w / 2 + c[1] * w / 2, z + c[1] * w / 2 - c[0] * w / 2], c);
      for (const t of [1.5, 3.5]) { batch.slab(f, t - 0.5, t + 0.5, 17.8, 19.4, 0, 0.05, '#2b2320', MAT.paint); archRing(batch, f, t, 19.35, 0.5, 0.82, 0, 0.14, trim, MAT.smooth, 7); }
      for (const t of [0.1, w / 2, w - 0.1]) batch.slab(f, t - 0.22, t + 0.22, 14, 20.2, 0, 0.16, wall, MAT.oldbrick);
      const e = w / 2 + 0.65, s = 0.9, C = (k, l) => [x + c[0] * k - c[1] * l, z + c[1] * k + c[0] * l], P = (k, l, y) => { const [u, v] = C(k, l); return [u, y, v]; };
      batch.quad(P(e, -e, 21.1), P(e, e, 21.1), P(s, s, 28), P(s, -s, 28), ctx.spec.roof, MAT.slate, [c[0], 0.4, c[1]]);
      batch.detail(() => { for (const k of [-s, 0, s]) pipe(batch, P(s, k, 28), P(s, k, 29.5), 0.04, '#26241f', MAT.paint, 4); pipe(batch, P(s, -s, 28.9), P(s, s, 28.9), 0.03, '#26241f', MAT.paint, 4); });
    }
    box(28, 1.9, 0.15, '#3a3633', MAT.paint);
    // Bay windows and stone courses on the west front.
    for (const p of b.prisms.filter((q) => q.kind === 'gabled')) { // attic windows in the gables
      const c = p.corners, mid = [0, 1].map((i) => (c[0][i] + c[2][i]) / 2);
      for (const [q, r] of p.across ? [[0, 1], [2, 3]] : [[1, 2], [3, 0]]) {
        const e = [(c[q][0] + c[r][0]) / 2 - mid[0], (c[q][1] + c[r][1]) / 2 - mid[1]], f = face(...c[q], ...c[r], ...e), t = f.L / 2;
        for (const k of [-1.7, 0, 1.7]) { const y = p.eave + 0.7, H = k ? 1.7 : 2.3; batch.slab(f, t + k - 0.5, t + k + 0.5, y, y + H, 0, 0.05, GLASS, MAT.glass); batch.slab(f, t + k - 0.7, t + k + 0.7, y - 0.2, y, 0, 0.16, trim); batch.slab(f, t + k - 0.7, t + k + 0.7, y + H, y + H + 0.3, 0, 0.14, trim, MAT.rock); batch.slab(f, t + k - 0.5, t + k + 0.5, y + H / 2, y + H / 2 + 0.06, 0, 0.09, '#3b2c26', MAT.paint); }
        batch.slab(f, 0.3, f.L - 0.3, p.eave - 0.1, p.eave + 0.15, 0, 0.12, trim);
      }
    }
    eachEdge(cleanRing(b.footprint, true), () => false, (g) => { if (g.L > 5) for (const y of [1.3, 5.3, 9.4]) batch.slab(g, 0, g.L, y, y + 0.22, 0, 0.07, trim, MAT.smooth); });
  }
};

const GOLDBRICK = '#8c6240', PURPLE = '#5f443d';
const nicholson = {
  spec: { wall: GOLDBRICK, trim: PURPLE, trimMat: MAT.rock, frame: '#2d2521', plinth: 4.4, plinthColor: PURPLE, plinthMat: MAT.rock, low: { wall: PURPLE, mat: MAT.rock }, pattern: { w: 2.5, h: 2.3, sill: 0.7, depth: 0.28, cols: 3, rows: 2, bar: 0.16, sillH: 0.25, lintel: 0.3 }, bay: 3.5, floor: 4.5, roof: '#3c3836', roofMat: MAT.slate, cornice: 'coping' },
  shape: (b) => ({ footprint: b.footprint.filter(([x, z]) => Math.hypot(x + 237.4, z + 254.6) > 4.6) }),
  add(batch, b, ctx) {
    const eave = b.bodyHeight, ring = cleanRing(b.footprint, true);
    // Basement windows in the sandstone storey, and big arched windows closing each wing.
    eachEdge(ring, () => false, (f) => {
      if (f.L < 6) return;
      const wing = f.L > 9 && f.L < 24 && !(f.a[0] > -262 && f.a[0] < -238 && f.n[1] > 0.5), k = Math.max(2, Math.round(f.L / 4.6));
      for (let i = 0; i < k; i++) {
        const t = ((i + 0.5) * f.L) / k, g = Math.max(earth(batch, f, t, 0.5), 0);
        batch.slab(f, t - 0.95, t + 0.95, g + 1, g + 2.2, 0, 0.05, GLASS, MAT.glass); archRing(batch, f, t, g + 2.15, 0.95, 1.6, 0, 0.16, shade(PURPLE, 1.1), MAT.rock, 9);
        batch.detail(() => { for (const u of [-0.32, 0.32]) batch.slab(f, t + u - 0.04, t + u + 0.04, g + 1, g + 3, 0.02, 0.1, '#2d2521', MAT.paint); });
        const fan = Array.from({ length: 11 }, (_, j) => [t + Math.cos((Math.PI * j) / 10) * 0.95, g + 2.18 + Math.sin((Math.PI * j) / 10) * 0.95]); batch.extrude(f, fan, 0, 0.05, GLASS, MAT.glass);
      }
      if (!wing) return;
      batch.slab(f, 0.05, f.L - 0.05, 8.85, eave - 0.35, 0, 0.03, GOLDBRICK, MAT.brick); // blank over the ordinary windows here
      for (const u of f.L > 13 ? [0.2, 0.8] : [0.5]) { // two-storey arches ringed with purple voussoirs
        const t = f.L * u, r = 1.75, y = 10.6;
        const fan = Array.from({ length: 15 }, (_, j) => [t + Math.cos((Math.PI * j) / 14) * r, y + Math.sin((Math.PI * j) / 14) * r]);
        batch.extrude(f, [[t - r, 9.3], [t + r, 9.3], ...fan], 0.03, 0.07, GLASS, MAT.glass); archRing(batch, f, t, y, r, r + 1, 0.03, 0.2, PURPLE, MAT.rock, 17);
        batch.slab(f, t - r - 0.5, t + r + 0.5, 9, 9.3, 0, 0.24, PURPLE, MAT.smooth);
        batch.detail(() => { for (const v of [-0.6, 0.6]) batch.slab(f, t + v - 0.06, t + v + 0.06, 9.3, y + 1.6, 0.05, 0.16, '#2d2521', MAT.paint); batch.slab(f, t - r, t + r, y - 0.05, y + 0.05, 0.05, 0.16, '#2d2521', MAT.paint); });
      }
      if (f.L > 13) { const t = f.L / 2; for (const u of [-0.75, 0.75]) { batch.slab(f, t + u - 0.5, t + u + 0.5, 9.3, 11.6, 0, 0.06, GLASS, MAT.glass); archRing(batch, f, t + u, 11.55, 0.5, 0.95, 0, 0.16, PURPLE, MAT.rock, 9); } }
    });
    // Deep bracketed eaves.
    batch.sweep(ring, [[0, 0], [1.5, 0.12], [1.5, 0.34], [-0.2, 0.75]], eave - 0.3, '#3c3836', MAT.wood);
    batch.detail(() => eachEdge(ring, () => false, (f) => { for (let t = 0.5; t < f.L; t += 1.05) batch.slab(f, t - 0.08, t + 0.08, eave - 0.45, eave - 0.22, 0, 1.35, '#352f2b', MAT.wood); }));
    // Round stair tower in the angle, with its shallow conical hat.
    const x = -237.4, z = -254.6, r = 4.4;
    drum(batch, x, z, r + 0.1, r + 0.05, -1.5, 4.4, PURPLE, MAT.rock, 30); drum(batch, x, z, r + 0.12, r + 0.12, 4.4, 4.7, shade(PURPLE, 1.15), MAT.smooth, 30); drum(batch, x, z, r, r, 4.7, 17.2, GOLDBRICK, MAT.brick, 30);
    drum(batch, x, z, r, r + 1.4, 16.9, 17.1, '#352f2b', MAT.wood, 30); drum(batch, x, z, r + 1.4, r + 1.4, 17.1, 17.35, '#3c3836', MAT.paint, 30); drum(batch, x, z, r + 1.45, 0.2, 17.35, 19.2, '#3c3836', MAT.slate, 30);
    for (const [y, h] of [[1.1, 1.8], [6, 2.2], [10.4, 2.3], [14.4, 1.5]]) for (const a of [0.7, 1.5, 2.3]) { const f = tangent(x, z, r, a, 1.5); batch.slab(f, 0, 1.5, y, y + h, 0.02, 0.09, GLASS, MAT.glass); batch.slab(f, -0.15, 1.65, y - 0.28, y, 0, 0.22, PURPLE, MAT.smooth); batch.slab(f, -0.15, 1.65, y + h, y + h + 0.32, 0, 0.2, PURPLE, MAT.smooth); batch.detail(() => { batch.slab(f, 0.7, 0.8, y, y + h, 0.02, 0.15, '#2d2521', MAT.paint); }); }
  }
};

const keller = {
  spec: { wall: '#6f5046', trim: '#3a3234', trimMat: MAT.smooth, frame: '#2b2829', pattern: { w: 99, h: 1.55, sill: 1.1, depth: 0.16, cols: 4, bar: 0.06, sillH: 0.62, lintel: 0.62 }, glass: '#a9bfcc' },
  add(batch, b, ctx) {
    // Red steel gallery around the court, a sloping glass skirt under it, and the tall prismatic light slot.
    const red = '#8e1c26', court = [[-24, 17.15, 4.3, 17.2, 0, 1], [4.3, 17.2, 4.3, 41.6, -1, 0], [4.2, 45.3, -23.8, 45.7, 0, -1]];
    for (const [x0, z0, x1, z1, nx, nz] of court) {
      const f = face(x0, z0, x1, z1, nx, nz), n = Math.round(f.L / 1.6), D = 0.9;
      batch.slab(f, 0, f.L, 5.15, 5.37, 0, D, red, MAT.paint); batch.slab(f, 0, f.L, 7.55, 7.75, 0, D, red, MAT.paint);
      batch.slab(f, 0, f.L, 5.37, 7.55, -0.05, 0.1, '#4b6674', MAT.glass);
      batch.detail(() => { for (let i = 0; i <= n; i++) { const t = (i * f.L) / n; batch.slab(f, t - 0.05, t + 0.05, 5.35, 7.55, D - 0.12, D, red, MAT.paint); batch.slab(f, t - 0.05, t + 0.05, 7.35, 7.55, 0, D, red, MAT.paint); } for (const y of [6.05, 6.75]) batch.slab(f, 0, f.L, y, y + 0.05, D - 0.08, D - 0.02, red, MAT.paint); });
      if (nz < 0) continue; // the sloping glass looks into the sunken garden, on two sides
      // Glass at 45 degrees from under the gallery down on to a solid base, closed at both ends; the sides meet in a mitre.
      const O = 4.15, lip = 1.65 - batch.y, floor = -1.2 - batch.y, at0 = f.at(0, 0, 0), first = Math.hypot(at0[0] - 4.3, at0[2] - 17.2) < 1, far = nz ? 6.4 : 0.3;
      const [p, q, tp, tq] = first ? [0.3, f.L - far, O, f.L - far] : [far, f.L - 0.3, far, f.L - O]; // does this side start in the corner?
      const brick = '#6f5046', G = '#5f7f8e', end = first ? q : p, sign = first ? 1 : -1;
      batch.quad(f.at(p, 5.1, 0.3), f.at(q, 5.1, 0.3), f.at(tq, lip, O), f.at(tp, lip, O), G, MAT.glass, [nx * 0.7, 0.7, nz * 0.7]);
      batch.slab(f, tp, tq, floor, lip - 0.14, O - 0.3, O, brick, MAT.brick);
      batch.slab(f, tp, tq, lip - 0.14, lip + 0.02, O - 0.4, O + 0.07, '#a39d90', MAT.smooth);
      batch.quad(f.at(end, 5.1, 0), f.at(end, 5.1, 0.3), f.at(end, lip, O), f.at(end, lip, 0), brick, MAT.brick, [f.t[0] * sign, 0, f.t[1] * sign]);
      batch.quad(f.at(end, lip, 0), f.at(end, lip, O), f.at(end, floor, O), f.at(end, floor, 0), brick, MAT.brick, [f.t[0] * sign, 0, f.t[1] * sign]);
      batch.detail(() => {
        const m = Math.round((tq - tp) / 1.5);
        for (let i = 0; i <= m; i++) { const k = i / m, t = tp + (tq - tp) * k; pipe(batch, f.at(p + (q - p) * k, 5.12, 0.32), f.at(t, lip + 0.03, O), 0.05, '#c3c8ca', MAT.metal, 4); }
        for (const h of [0.33, 0.67]) pipe(batch, f.at(p + (tp - p) * h, 5.12 + (lip + 0.03 - 5.12) * h, 0.3 + (O - 0.3) * h), f.at(q + (tq - q) * h, 5.12 + (lip + 0.03 - 5.12) * h, 0.3 + (O - 0.3) * h), 0.035, '#c3c8ca', MAT.metal, 4);
      });
    }
    // A striped brick wall with a pale cap, dead level at 30 m, cuts from the court's inner corner through the building and
    // stands out past the south-east corner, down to the plaza.
    const fin = face(6.1, 43.6, 37.9, 75.4, Math.SQRT1_2, -Math.SQRT1_2), up = (y) => y - batch.y, BAND = '#3a3234';
    const clad = (t0, t1, y0) => {
      batch.slab(fin, t0, t1, y0, up(29.6), -0.5, 0.5, '#6f5046', MAT.brick);
      for (let y = up(24.4); y > y0 + 1; y -= ctx.storey) batch.slab(fin, t0, t1 + 0.02, y, y + 1.05, -0.52, 0.52, BAND, MAT.smooth);
    };
    clad(0, fin.L - 13.6, up(19)); clad(fin.L - 13.6, fin.L, up(-1.4));
    batch.slab(fin, 0, fin.L + 0.1, up(29.6), up(30), -0.62, 0.62, '#dcd7ca', MAT.smooth);
    // Glass roof over the walk along the north face: out from the wall down to a gutter, and up again at the outer edge.
    const walk = face(37.1, -9.7, -46.4, -9.2, 0, -1), steel = '#7d8488', N = 15;
    for (const [o0, y0, o1, y1] of [[0.1, 6, 3.4, 5.25], [3.4, 5.25, 5.3, 5.68]]) for (const side of [1, -1]) batch.quad(walk.at(0, up(y0), o0), walk.at(walk.L, up(y0), o0), walk.at(walk.L, up(y1), o1), walk.at(0, up(y1), o1), '#8fa5ab', MAT.glass, [0, side, 0]);
    batch.slab(walk, 0, walk.L, up(5.1), up(5.26), 3.25, 3.55, steel, MAT.metal); batch.slab(walk, 0, walk.L, up(5.6), up(5.72), 5.24, 5.34, steel, MAT.metal); batch.slab(walk, 0, walk.L, up(3.75), up(3.87), 3.72, 3.8, steel, MAT.metal);
    for (let i = 0; i <= N; i++) {
      const t = 0.3 + ((walk.L - 0.6) * i) / N, foot = walk.at(t, 0, 3.4);
      batch.cylinder(foot[0], earth(batch, walk, t, 3.4) - 0.3, foot[2], 0.11, 0.11, up(5.2) - earth(batch, walk, t, 3.4) + 0.3, steel, 10, MAT.metal);
      pipe(batch, walk.at(t, up(5.95), 0.1), walk.at(t, up(5.2), 3.4), 0.06, steel, MAT.metal, 6); pipe(batch, walk.at(t, up(5.2), 3.4), walk.at(t, up(5.62), 5.3), 0.06, steel, MAT.metal, 6);
    }
    const f = face(4.3, 17.2, 4.3, 41.6, -1, 0), m = f.L / 2;
    for (const [t0, t1, o, top, hex] of [[-2.2, -0.75, 0.5, 20.5, '#7f9fc4'], [-0.75, 0.75, 1.1, 22.4, '#8b84b8'], [0.75, 2.2, 0.5, 20.5, '#7f9fc4']]) {
      batch.slab(f, m + t0, m + t1, 7.75, top, 0, o, hex, MAT.glass);
      batch.detail(() => { for (const t of [t0, t1]) batch.slab(f, m + t - 0.05, m + t + 0.05, 7.75, top, 0, o + 0.07, '#c9cdd1', MAT.metal); for (let y = 8.95; y < top; y += 1.2) batch.slab(f, m + t0, m + t1, y, y + 0.06, 0, o + 0.06, '#c9cdd1', MAT.metal); });
    }
  }
};

// ---------------------------------------------------------------------------------- medical campus

const mayo = {
  spec: { wall: '#6b463a', mat: MAT.oldbrick, trim: '#8f7f6c', frame: '#d0ccc0', pattern: { w: 1.55, h: 1.75, sill: 0.95, depth: 0.16, cols: 1, rows: 2, bar: 0.06, sillH: 0.12, panel: 2, panelDepth: 0.13, span: 'wall', blinds: 0.75 }, bay: 3.05, floor: 3.72, belt: 0, cornice: 'coping', plinth: 0.4 },
  add(batch, b, ctx, group) { // glazed ground floor and long canopy at the foot of the tower, with the centre's name
    const f = face(-24.68, 246.7, -24.48, 286.6, 1, 0), g = Math.max(earth(batch, f, 10, 3), earth(batch, f, 30, 3));
    glazing(batch, f, 1, f.L - 0.5, g, g + 3.2, 0.12, { bay: 1.7, rows: [g + 2.4], frame: '#3b3733' });
    batch.slab(f, 0, f.L, g + 3.2, g + 3.75, 0, 3.4, '#a39a8a', MAT.concrete);
    for (let t = 2.5; t < f.L; t += 5.9) batch.slab(f, t - 0.25, t + 0.25, g - 0.6, g + 3.2, 2.5, 3, '#6b463a', MAT.brick);
    sign(group, f, f.L / 2, batch.y + g + 3.49, 3.42, 13, 'UNIVERSITY  HEALTH  SCIENCES  CENTER', '#3a342d', { font: '500 100px Inter, Arial, sans-serif' });
    batch.detail(() => { for (const t of [12, 21, 30]) doorLeaves(batch, f, t, g + 0.02, 2, 2.35, 0.24, '#34302c', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
  }
};

const moos = {
  spec: { wall: '#8a7d6b', trim: '#94876f', trimMat: MAT.concrete, frame: BRONZE, pattern: { w: 99, h: 1.5, sill: 1.15, depth: 0.4, cols: 4, bar: 0.07, sillH: 0.12, lintel: 0.1 }, bay: 7.4, floor: 4.1, ground: 'curtain', cornice: 'none' },
  shape: (b) => ({ tiers: [{ ...b.tiers.find((t) => t.height > 72 && t.base < 34), footprint: rect(55, 189, 96.4, 231.5), base: 28.6, height: 73, main: 1 }, { base: 73, height: 80, footprint: rect(57, 194.5, 95, 213) }] }),
  add(batch, b, ctx) {
    const conc = ctx.spec.wall, C = MAT.concrete, X = [55, 96.4], Z = [189, 231.5];
    // Upper laboratories: paired boxes thrust out on every side above a recessed waist of deep piers.
    const win = { ...ctx, storey: 4.1, spec: { ...ctx.spec, ground: undefined, plinth: 0 } };
    const box = (ring, y0, y1) => { const r = cleanRing(ring, true); r.forEach((p, i) => addWall(batch, p, r[(i + 1) % 4], y0, y1, { ...win, origin: y0 + 0.6 }, { covered: true })); capSurface(batch, r, [], y1, '#a09a8d', MAT.gravel); for (let i = 1; i < 3; i++) batch.tri(...[r[0], r[i], r[i + 1]].map(([x, z]) => [x, y0, z]), shade(conc, 0.6), C, [0, -1, 0]); };
    const D = 4.4, H0 = 54.5, H1 = 74.6;
    for (const [x0, x1] of [[57, 73.6], [75.4, 92.4]]) { box(rect(x0, Z[0] - D, x1, Z[0] + 1), H0, H1); box(rect(x0, Z[1] - 1, x1, Z[1] + D), H0, H1); }
    for (const [z0, z1] of [[195.4, 212], [214.4, 230.4]]) { box(rect(X[1] - 1, z0, X[1] + D, z1), H0, H1); box(rect(X[0] - D, z0, X[0] + 1, z1), H0, H1); }
    for (const f of [face(X[0], Z[0], X[1], Z[0], 0, -1), face(X[0], Z[1], X[1], Z[1], 0, 1), face(X[0], Z[0], X[0], Z[1], -1, 0), face(X[1], Z[0], X[1], Z[1], 1, 0)]) {
      const mid = f.n[1] ? 19.5 : 24.2, dir = f.a[0] > 90 && f.n[1] ? f.L - mid : f.n[0] && f.a[1] > 210 ? f.L - mid : mid;
      batch.slab(f, dir - 1.1, dir + 1.1, 24, 78.5, 0, D + 1.1, conc, C); // service shaft between the boxes, standing above the roof
      for (const t of [0.9, f.L - 0.9]) batch.slab(f, t - 0.9, t + 0.9, 24, 76, 0, 1.4, conc, C);
      for (let t = 4.4; t < f.L - 3; t += 4.05) if (Math.abs(t - dir) > 1.9) batch.slab(f, t - 0.55, t + 0.55, 33, H0, 0, 2.3, conc, C);
    }
    // Podium: stepped boxes facing Washington Avenue over an open, glazed ground floor.
    const f = face(54, 172.4, 113.5, 172.9, 0, -1), g = earth(batch, f, 30, 2);
    for (const [t0, t1, y0, y1, o] of [[1, 17, 8.4, 26.5, 2.8], [19.4, 38, 12.6, 29.6, 4], [40, 57, 8.4, 24, 2.8]]) {
      const p = f.at(t0, 0, o), q = f.at(t1, 0, o), r = [[p[0], p[2]], [q[0], q[2]], [q[0], q[2] + o], [p[0], p[2] + o]]; box(r, y0, y1);
    }
    for (let t = 2; t < f.L; t += 8.3) batch.slab(f, t - 0.7, t + 0.7, g - 0.8, 9, 0.4, 2, conc, C);
    batch.slab(f, 20, 38, g + 3.6, g + 4.4, 0, 6.5, conc, C);
    for (const t of [21, 37]) batch.slab(f, t - 0.45, t + 0.45, g - 0.8, g + 3.6, 5.4, 6.2, conc, C);
  }
};

// ---------------------------------------------------------------------------------- west bank

const towerSpec = { wall: '#85573f', mat: MAT.brick, trim: '#c2b79f', trimMat: MAT.smooth, frame: '#4a443c', pattern: { w: 1.5, h: 2.15, sill: 0.6, depth: 0.34, cols: 2, bar: 0.1, sillH: 0.26, lintel: 0.2, jamb: 0.2, blinds: 0.5 }, bay: 2.55, floor: 3.72, ground: 'curtain', crown: 3.6, cornice: 'coping', plinth: 0.2 };
// Heller's ground floor is set back on all four sides (open_ground.json); Social Sciences comes down to the ground in brick.
const westTower = (top, spec) => ({ spec: { ...towerSpec, ...spec }, shape: (b) => ({ bodyHeight: top, tiers: b.tiers.filter((t) => t.base > top - 4) }) });


const wilson = {
  spec: { wall: '#84513e', trim: '#b7a88a', trimMat: MAT.smooth, frame: '#3a332c', pattern: { w: 0.62, h: 2.5, sill: 0.95, depth: 0.42, bar: 0.04, sillH: 0.42, lintel: 0.26, jamb: 0.17 }, bay: 1.72, floor: 4.15, ground: { w: 99, h: 3.1, sill: 0.1, depth: 0.9, cols: 3, bar: 0.08, sillH: 0, lintel: 0.4, blinds: 0.1, lit: 0.7 }, plinth: 0.1, crown: 1.4, cornice: 'coping' },
  shape: (b) => ({ footprint: [[-899.6, 397.8], [-849.4, 398], [-849.4, 407.4], [-840.2, 407.6], [-840.4, 447.6], [-849.6, 447.6], [-849.6, 456.6], [-899.8, 456.4], [-899.8, 447.4], [-908.2, 447.2], [-908, 407.6], [-899.6, 407.4]], tiers: [{ base: b.bodyHeight, height: 21, footprint: rect(-896, 409, -853, 445), main: 1 }] }),
  add(batch, b, ctx, group) {
    const { wall, trim } = ctx.spec, top = b.bodyHeight;
    // Blind stair towers stand clear of the four corners, joined by dark glass slots.
    for (const [x, z, sx, sz] of [[-903.4, 402.4, -1, -1], [-844.6, 402.4, 1, -1], [-903.4, 451.8, -1, 1], [-844.6, 451.8, 1, 1]]) {
      const r = rect(x - 3.4, z - 3.4, x + 3.4, z + 3.4); r.forEach((p, i) => addWall(batch, p, r[(i + 1) % 4], 0, 20.4, { ...ctx, spec: { ...ctx.spec, pattern: 'plain', ground: undefined } }, { covered: true }));
      capSurface(batch, r, [], 20.2, '#9a948a', MAT.gravel); batch.box(x, 20.3, z, 7, 0.25, 7, trim, 0);
      batch.box(x - sx * 3.7, 0, z, 1.4, 17.5, 3.4, '#2f3a41', 0, MAT.glass); batch.box(x, 0, z - sz * 3.7, 3.4, 17.5, 1.4, '#2f3a41', 0, MAT.glass);
      for (let y = 4.2; y < 17; y += 4.15) { batch.box(x - sx * 3.7, y, z, 1.5, 0.3, 3.5, trim, 0); batch.box(x, y, z - sz * 3.7, 3.5, 0.3, 1.5, trim, 0); }
    }
    const ring = cleanRing(b.footprint, true); // white string between the storeys and the recessed attic
    batch.sweep(ring, [[0, 0], [0.55, 0], [0.55, 0.28], [0, 0.28]], 4.15, trim, MAT.smooth); batch.sweep(ring, [[0, 0], [0.4, 0], [0.4, 0.22], [0, 0.22]], top - 1.5, '#d2ccbe', MAT.smooth);
    const f = face(-848, 398.9, -841.2, 398.9, 0, -1); sign(group, f, f.L / 2, batch.y + 5.2, 0.12, 5, 'WILSON LIBRARY', '#d9d2c2', { bold: true });
    const w = face(-908.1, 407.6, -908.2, 447.2, -1, 0), g = earth(batch, w, 20, 2); batch.slab(w, 15, 25, g + 3.4, g + 3.8, 0, 3.4, trim); batch.detail(() => { for (const t of [17.5, 20, 22.5]) doorLeaves(batch, w, t, g + 0.05, 2, 2.4, 0.1, '#3a332c', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
  }
};

/** Ralph Rapson's theatre building: a concrete box on slender columns above blind brick volumes. */
function rarig(batch, b, ctx) {
  const C = MAT.concrete, conc = '#988e7d', brick = '#6d4a3c', cap = '#a0967f';
  const flat = { ...ctx, spec: { ...ctx.spec, wall: brick, mat: MAT.brick, trim: cap, trimMat: C, pattern: 'plain', ground: undefined, cornice: 'none', plinth: 0.3, plinthColor: conc, plinthMat: C } };
  const block = (ring, h) => { addLevel(batch, { footprint: ring, height: h - 1.7, color: '#a09a8c' }, 0, [], flat, { flat: true }); const r = cleanRing(ring, true); batch.sweep(r, [[0.02, 0], [0.12, 0], [0.12, 1.7], [-0.6, 1.7]], h - 1.7, cap, C); };
  block(rect(-818.8, 469, -763, 497), 12.9); block(rect(-804.3, 463.7, -800, 469.4), 12.9); block(rect(-769, 463.7, -765.6, 469.4), 12.9); block(rect(-789.4, 466.8, -769, 469.4), 10.6);
  { const f = face(-789.4, 466.8, -769, 466.8, 0, -1), g0 = earth(batch, f, 10, 1); glazing(batch, f, 0.6, f.L - 0.6, g0, g0 + 4.6, 0.1, { bay: 1.7, rows: [g0 + 2.5] }); }
  block([[-815.4, 497], [-797, 497], [-797, 509.6], [-816.6, 509.6]], 12); block(rect(-790.6, 496, -784.4, 507), 13.2); block(rect(-783, 497, -770.4, 505), 9.4); block(rect(-774, 496, -763, 501), 13.4);
  // Entrance hall on the east side.
  addLevel(batch, { footprint: rect(-764, 468.4, -751.6, 495), height: 12.9, color: '#a09a8c' }, 0, [], { ...flat, spec: { ...flat.spec, wall: conc, mat: C, pattern: 'plain' } }, {});
  const e = face(-751.6, 468.4, -751.6, 495, 1, 0), g = Math.max(earth(batch, e, 6, 2), earth(batch, e, 20, 2));
  glazing(batch, e, 2, 24.6, g, g + 3.4, 0.1, { bay: 1.6, rows: [g + 2.5] }); batch.slab(e, 1, 25.6, g + 3.4, g + 4.6, 0, 2.6, conc, C); glazing(batch, e, 2, 24.6, 6.4, 9.6, 0.1, { bay: 1.6 });
  batch.detail(() => { for (const t of [9.2, 12.4, 15.6]) doorLeaves(batch, e, t, g + 0.02, 2, 2.4, 0.2, '#2f2a26', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
  // Upper box: deep plain walls, with a row of hooded windows hung from its lower edge.
  const box = cleanRing(rect(-821, 458.6, -759.4, 504.4), true), y0 = 15.6, y1 = 25.9;
  addLevel(batch, { footprint: box, height: y1, color: '#a59f92' }, y0, b.tiers, { ...ctx, origin: 0, spec: { ...ctx.spec, wall: conc, mat: C, trim: conc, trimMat: C, pattern: 'plain', ground: undefined, cornice: 'coping', plinth: 0 } }, {});
  for (let i = 1; i < 3; i++) batch.tri(...[box[0], box[i], box[i + 1]].map(([x, z]) => [x, y0, z]), shade(conc, 0.72), C, [0, -1, 0]);
  eachEdge(box, () => false, (f) => {
    for (let t = 2.6; t < f.L - 1; t += 2.75) {
      if (Math.floor(t / 2.75) % 8 === 7) continue; // solid bay between the groups
      batch.slab(f, t - 1.25, t + 1.25, 12.9, 13.35, -1.6, 0.9, conc, C); for (const k of [-1.12, 1.12]) batch.slab(f, t + k - 0.13, t + k + 0.13, 13.2, 16.7, -1.6, 0.9, conc, C); // sill and fins
      batch.slab(f, t - 1, t + 1, 13.35, 15.7, -1, -0.55, GLASS, MAT.glass); batch.quad(f.at(t - 1.12, 15.6, 0.02), f.at(t + 1.12, 15.6, 0.02), f.at(t + 1.12, 16.9, 0.02), f.at(t - 1.12, 16.9, 0.02), shade(conc, 0.9), C, [f.n[0], 0, f.n[1]]);
    }
    batch.slab(f, 0, f.L, 12.2, 13, -2.6, -1.5, conc, C); // edge beam
    batch.detail(() => { for (let t = 2.1; t < f.L; t += 2.1) batch.slab(f, t - 0.015, t + 0.015, 17, y1 - 0.4, 0, 0.02, shade(conc, 0.7), C); });
  });
  batch.detail(() => { // coffered soffit
    for (let x = -819; x < -760; x += 2) { batch.box(x, 14.6, 500.4, 0.3, 1, 7, conc, 0, C); batch.box(x, 14.6, 461, 0.3, 1, 4, conc, 0, C); }
    for (let z = 498; z < 504; z += 2) batch.box(-790.2, 14.6, z, 61, 1, 0.3, conc, 0, C);
  });
  for (const [x, z] of [...[-816.2, -804.3, -794.2, -784.2, -774.2, -762.2].map((x) => [x, 464.1]), ...[-818, -808.6, -799.2, -789.8, -780.4, -771, -761.6].map((x) => [x, 501.8])]) batch.cylinder(x, groundAt(x, z) - batch.y - 0.8, z, 0.62, 0.55, 14 - groundAt(x, z) + batch.y, cap, 16, C);
  for (let z = 470; z < 500; z += 9.4) batch.cylinder(-761.6, groundAt(-761.6, z) - batch.y - 0.8, z, 0.62, 0.55, 14 - groundAt(-761.6, z) + batch.y, cap, 16, C);
}

const TEAL = { w: 99, h: 3.1, sill: 0.45, depth: 0.07, cols: 4, bar: 0.05, sillH: 0.1, lintel: 0.12, blinds: 0.25, lit: 0.6, span: '#2e3d40', spanMat: MAT.metal };
const carlson = {
  spec: { wall: '#6b4537', trim: '#b9ab92', frame: '#8f9698', pattern: { ...TEAL, h: 2.85, sill: 0.7, span: '#6b4537', spanMat: MAT.brick }, ground: { w: 2.2, h: 1.6, sill: 1.6, depth: 0.2, cols: 2 }, bay: 5.2, floor: 4.45, cornice: 'coping', glass: '#a8c0c8' },
  add(batch, b, ctx, group) {
    // Upper storeys: bands of glass between projecting metal sunshades that follow the curve.
    for (const t of b.tiers.filter((q) => q.height > 14)) {
      const ring = cleanRing(t.footprint, true);
      for (let y = t.base + 0.6; y < t.height - 0.2; y += 1.12) batch.sweep(ring, [[0, 0], [0.42, 0.02], [0.42, 0.13], [0, 0.16]], y, '#9ea5a6', MAT.metal);
    }
    for (const t of b.tiers.filter((q) => q.height > 9 && q.height < 14)) batch.sweep(cleanRing(t.footprint, true), [[0, 0], [0.12, 0], [0.12, 0.8], [0, 0.8]], t.height - 1.1, ctx.spec.trim, MAT.smooth);
    const f = face(-990, 517.6, -900, 518.4, 0, 1), m = 18, g = earth(batch, f, m, 3); // south entrance
    batch.slab(f, m - 9, m + 9, g + 3.1, g + 4.5, 0, 2.6, ctx.spec.trim); batch.slab(f, m - 9, m + 9, g + 4.5, g + 7.2, 0, 1.9, ctx.spec.wall, MAT.brick);
    glazing(batch, f, m - 6, m + 6, g, g + 3.1, 0.3, { bay: 1.5, rows: [g + 2.4], frame: '#8f9698' }); for (const k of [-7.6, 7.6]) batch.slab(f, m + k - 1.4, m + k + 1.4, g - 0.8, g + 3.1, 0, 2.6, ctx.spec.wall, MAT.brick);
    batch.detail(() => { for (const k of [-3, 0, 3]) doorLeaves(batch, f, m + k, g + 0.02, 2.2, 2.35, 0.42, '#8f9698', { transom: 0, glazed: 0.85, mat: MAT.metal }); });
    sign(group, f, m, batch.y + g + 5.8, 1.95, 15.5, 'CARLSON SCHOOL OF MANAGEMENT', '#d4d0c6', { font: '600 100px "Cormorant Garamond", Georgia, serif', metalness: 0.3 });
  }
};

function hanson(batch, b, ctx, group) {
  const brick = '#70483a', metal = '#39474a';
  const low = { ...ctx, spec: { ...ctx.spec, wall: brick, mat: MAT.brick, trim: '#8d8578', pattern: { w: 5.4, h: 1.5, sill: 1.3, depth: 0.14, cols: 4, bar: 0.06, sillH: 0.12 }, ground: { w: 4.4, h: 2.3, sill: 0.7, depth: 0.16, cols: 3, rows: 2, bar: 0.06 }, bay: 7.2, cornice: 'none', frame: '#2b3335', plinth: 0.2, faces: undefined }, origin: 0.2, storey: 4 };
  const high = { ...ctx, spec: { ...low.spec, wall: metal, mat: MAT.metal, trim: metal, trimMat: MAT.metal, pattern: TEAL, ground: undefined, plinth: 0, bay: 5.6, cornice: 'coping', glass: '#9cb9bb' }, storey: 4.35 };
  const bar = (lowRing, ring, y0, y1) => {
    addLevel(batch, { footprint: lowRing, height: y0, color: '#a09a90' }, 0, [], low, { flat: true });
    addLevel(batch, { footprint: ring, height: y1, color: ctx.roof }, y0, [], { ...high, origin: y0 }, {});
    const r = cleanRing(ring, true);
    for (const t of THREE.ShapeUtils.triangulateShape(r.map(([x, z]) => new THREE.Vector2(x, z)), [])) batch.tri(...t.map((i) => [r[i][0], y0, r[i][1]]), '#b3b0a6', MAT.paint, [0, -1, 0]);
    for (let y = y0; y < y1 - 0.4; y += 4.35) for (const k of [0, 0.4, 3.75]) if (y + k < y1 - 0.2) batch.sweep(r, [[0, 0], [0.38, 0], [0.38, 0.12], [0, 0.12]], y + k, '#232d30', MAT.metal);
  };
  bar([[-950.8, 545.4], [-927.2, 545.4], [-927.6, 621], [-950.8, 610]], [[-951.6, 544.8], [-926.6, 545], [-927.6, 632.6], [-951.2, 620.4]], 8.4, 19);
  bar([[-983.4, 551.6], [-953, 546.6], [-955, 602.8], [-962, 603], [-965, 604], [-982.6, 592]], [[-984.4, 551.2], [-952.6, 545.8], [-954.6, 603.2], [-961.8, 603.2], [-966, 611.8], [-990.6, 597.4], [-985, 572]], 6.2, 14.6);
  addLevel(batch, { footprint: [[-953, 548.6], [-950.8, 548.6], [-950.8, 606], [-954.6, 603]], height: 12.4, color: ctx.roof }, 0, [], { ...high, spec: { ...high.spec, pattern: 'curtain' }, origin: 0 }, {}); // glazed atrium between the bars
  for (const [x, z] of [[-929.6, 629.6], [-938.4, 625.2], [-948.4, 619.6], [-928.8, 623]]) { const g = groundAt(x, z) - batch.y; batch.cylinder(x, g - 0.8, z, 0.6, 0.6, 9.2 - g, '#a9a498', 18, MAT.concrete); }
  for (const [x, z] of [[-967, 609.6], [-976.4, 604.2], [-986, 598.4]]) { const g = groundAt(x, z) - batch.y; batch.cylinder(x, g - 0.8, z, 0.55, 0.55, 7 - g, '#a9a498', 18, MAT.concrete); }
  const f = face(-960, 549, -951, 549, 0, -1), g = earth(batch, f, 5); batch.slab(f, 0.5, 8.5, g + 3.2, g + 3.6, 0, 3, '#5a6163', MAT.metal); glazing(batch, f, 1, 8, g, g + 3.2, 0.4, { bay: 1.4 }); batch.detail(() => doorLeaves(batch, f, 4.5, g + 0.02, 2.2, 2.4, 0.5, '#8f9698', { transom: 0, glazed: 0.85, mat: MAT.metal }));
  sign(group, f, 4.5, batch.y + g + 4.4, 0.3, 7, 'HANSON HALL', '#d7d2c6', { bold: true });
}

const andersen = {
  spec: { wall: '#7f3f2d', mat: MAT.brick, trim: '#6a372a', trimMat: MAT.brick, frame: '#2b2a28', pattern: { w: 1.25, h: 2.7, sill: 0.8, depth: 0.32, rows: 2, bar: 0.06, sillH: 0.1 }, bay: 2.35, floor: 4.6, ground: { w: 3.2, h: 2.9, sill: 0.5, depth: 0.5, cols: 3, rows: 1, bar: 0.07 }, cornice: 'brick', faces: (n) => (n[1] < -0.45 || n[0] < -0.5 ? { pattern: 'plain', ground: 'plain' } : null) },
  add(batch, b, ctx, group) {
    const f = face(-855, 157.4, -816, 158.2, 0, -1), t = 19, g = Math.max(earth(batch, f, t, 3), earth(batch, f, t, 0.5));
    glazing(batch, f, t - 5, t + 4, g, g + 3.6, 0.1, { bay: 1.5, rows: [g + 2.5], frame: '#2b2a28' }); glazing(batch, f, t - 3, t + 2.4, g + 6, g + 9, 0.1, { bay: 1.35, rows: [g + 7.5] }); glazing(batch, f, t - 3, t + 2.4, g + 10.6, g + 13, 0.1, { bay: 1.35 });
    const A = [f.at(t - 7, g + 4.7, 0), f.at(t + 6, g + 4.7, 0), f.at(t + 6, g + 4, 5.6), f.at(t - 7, g + 4, 5.6)]; batch.quad(...A, '#4a4644', MAT.metal); batch.quad(...A.map(([x, y, z]) => [x, y - 0.22, z]), '#7b5d43', MAT.wood, [0, -1, 0]);
    batch.slab(f, t - 7, t + 6, g + 3.7, g + 4.02, 5.5, 5.62, '#3a3634', MAT.metal); for (const k of [-6, 5]) pipe(batch, f.at(t + k, g - 0.4, 4.6), f.at(t + k, g + 4, 4.6), 0.1, '#3a3634', MAT.metal, 8);
    batch.detail(() => { for (const k of [-1.6, 1]) doorLeaves(batch, f, t + k, g + 0.02, 2, 2.4, 0.2, '#2b2a28', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
    sign(group, f, t + 12, batch.y + g + 3.3, 0.05, 7, 'ELMER L. ANDERSEN LIBRARY', '#2e2622', { bold: true });
    batch.sweep(cleanRing(b.footprint, true), [[0, 0], [0.1, 0], [0.1, 0.4], [0, 0.4]], 4.7, ctx.spec.trim, MAT.brick);
  }
};

const CREAM = '#c3b89d';
const LOBBY = { w: 99, h: 99, sill: 0, depth: 0.05, cols: 2, rows: 3, bar: 0.08, blinds: 0, lit: 0.8 };
const tedMann = {
  shape: (b) => ({ bodyHeight: 11.8, tiers: b.tiers.filter((t) => t.height > 12) }),
  spec: { wall: CREAM, mat: MAT.smooth, trim: '#cfc5ab', trimMat: MAT.smooth, frame: '#33393c', cornice: 'coping', pattern: 'plain', ground: 'plain',
    faces: (n, a) => (a[0] < -696 && a[1] > 474 ? { wall: '#7f5e49', mat: MAT.brick } : n[0] > 0.45 && a[0] < -655 && a[0] > -674.4 + (a[1] - 449) * 0.66 ? { pattern: LOBBY, ground: LOBBY, glass: '#7b96a4', bay: 3 } : null) },
  add(batch, b, ctx, group) {
    // Scored joints round the stone-coloured walls.
    batch.detail(() => {
      const lines = (ring, y0, y1) => eachEdge(cleanRing(ring, true), () => false, (f) => { if ((f.n[0] > 0.45 && f.a[0] > -674.4 + (f.a[1] - 449) * 0.66) || (f.a[0] < -696 && f.a[1] > 474)) return; for (let y = y0; y < y1 - 0.6; y += 2.05) batch.slab(f, 0, f.L, y, y + 0.05, 0, 0.012, '#6d6556', MAT.paint); });
      lines(b.footprint, 3.2, b.bodyHeight); for (const t of b.tiers) lines(t.footprint, t.base + 0.5, t.height);
    });
    // South front: curved canopy on brick columns, and the tall red window above it.
    const f = face(-675.1, 479.2, -655.9, 479.4, 0, 1), g = earth(batch, f, 9, 3), m = 8.6, top = b.bodyHeight;
    batch.slab(f, m - 0.95, m + 0.95, g + 5, top - 1.4, 0, 0.12, '#4d1f1f', MAT.paint); batch.slab(f, m - 0.8, m + 0.8, g + 5.2, top - 1.6, 0, 0.16, '#31404a', MAT.glass);
    batch.detail(() => { for (const k of [-0.27, 0.27]) batch.slab(f, m + k - 0.04, m + k + 0.04, g + 5.2, top - 1.6, 0.1, 0.24, '#6f2a28', MAT.paint); for (let y = g + 6.2; y < top - 1.6; y += 1) batch.slab(f, m - 0.8, m + 0.8, y, y + 0.06, 0.1, 0.24, '#6f2a28', MAT.paint); });
    batch.slab(f, m - 1.5, m + 1.5, top - 1.4, top - 0.9, 0, 0.35, ctx.spec.trim); for (const k of [-1.2, 1.2]) batch.slab(f, m + k - 0.22, m + k + 0.22, g + 4.6, top - 1.4, 0, 0.3, ctx.spec.trim);
    batch.slab(f, -0.5, f.L + 0.5, g - 0.8, g + 3.2, 0, 0.2, '#7f5e49', MAT.brick);
    const N = 14, reach = (i) => 1.6 + Math.sin((Math.PI * i) / N) * 3; for (let i = 0; i < N; i++) { const t0 = m - 7 + i, t1 = t0 + 1; batch.quad(f.at(t0, g + 3.9, 0), f.at(t1, g + 3.9, 0), f.at(t1, g + 3.9, reach(i + 1)), f.at(t0, g + 3.9, reach(i)), '#8f9698', MAT.metal); batch.quad(f.at(t0, g + 3.2, 0), f.at(t1, g + 3.2, 0), f.at(t1, g + 3.2, reach(i + 1)), f.at(t0, g + 3.2, reach(i)), '#c9c1ae', MAT.paint, [0, -1, 0]); batch.quad(f.at(t0, g + 3.2, reach(i)), f.at(t1, g + 3.2, reach(i + 1)), f.at(t1, g + 3.95, reach(i + 1)), f.at(t0, g + 3.95, reach(i)), '#8f9698', MAT.metal, [0, 0, 1]); }
    for (const t of [-5.8, -2.6, 2.6, 5.8]) { const p = f.at(m + t, 0, 1.4 + Math.sin((Math.PI * (t + 7)) / 14) * 2.4); drum(batch, p[0], p[2], 0.42, 0.42, g - 0.6, g + 3.2, '#70412f', MAT.brick, 14); }
    glazing(batch, f, m - 4.4, m + 4.4, g, g + 3, 0.25, { bay: 1.46, rows: [g + 2.35], frame: '#4d1f1f' }); batch.detail(() => { for (const k of [-1.5, 1.5]) doorLeaves(batch, f, m + k, g + 0.02, 1.9, 2.3, 0.36, '#4d1f1f', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
    sign(group, f, m, batch.y + g + 3.58, reach(7) + 0.03, 5.4, 'TED MANN CONCERT HALL', '#3a3431', { bold: true });
  },
  entrances: []
};

// ---------------------------------------------------------------------------------- halls of residence, sport, design

const pioneer = {
  spec: { wall: '#694539', trim: KASOTA, pattern: { w: 1.2, h: 2.05, sill: 0.85, depth: 0.16, rows: 2, bar: 0.06, sillH: 0.12, lintel: 0.16 }, bay: 2.9, floor: 3.35, cornice: 'classical', roof: '#5b5a5c', roofMat: MAT.slate, plinth: 0.9 },
  shape: (b) => ({ bodyHeight: 4.95, tiers: b.tiers.filter((t) => t.height < 14.5), prisms: [ // under 5 m the lounge gets a plain coping
    { corners: [[190.2, 391], [208.4, 391], [208.4, 485.4], [190.2, 485.4]], eave: 13.9, peak: 18.2, kind: 'mansard' }, { corners: [[260.8, 391], [279, 391], [279, 485.4], [260.8, 485.4]], eave: 13.9, peak: 18.2, kind: 'mansard' }, { corners: [[199, 430.6], [270, 430.6], [270, 445.4], [199, 445.4]], eave: 13.9, peak: 18.6, kind: 'gabled' }] }),
  add(batch, b, ctx, group) { // dormers along the slate slopes, and the stone frontispiece in the north court
    const { trim, roof } = ctx.spec;
    batch.detail(() => {
      for (const [x, nx] of [[189.7, -1], [208.9, 1], [260.3, -1], [279.5, 1]]) for (let z = 395; z < 484; z += 5.8) {
        if (Math.abs(z - 438) < 11 && (x === 208.9 || x === 260.3)) continue;
        const f = face(x - nx * 1.6, z - 0.8, x - nx * 1.6, z + 0.8, nx, 0); batch.slab(f, 0, 1.6, 14.6, 16.8, -2.2, 0, trim, MAT.paint); batch.slab(f, 0.25, 1.35, 14.95, 16.5, 0, 0.04, GLASS, MAT.glass); batch.slab(f, 0.25, 1.35, 15.7, 15.77, 0, 0.08, '#d0ccc0', MAT.paint); batch.extrude(f, [[-0.2, 16.8], [1.8, 16.8], [0.8, 17.6]], -2.4, 0.2, roof, MAT.slate);
      }
    });
    const f = face(231, 414.6, 238, 414.6, 0, -1), g = Math.max(earth(batch, f, 3.5, 1), 0), W = f.L;
    batch.slab(f, -1.5, W + 1.5, g - 0.6, g + 4.6, -3, 0.3, trim, MAT.ashlar); batch.slab(f, -1.7, W + 1.7, g + 4.6, g + 5.1, -3, 0.6, trim); batch.slab(f, 1, W - 1, g, g + 3.4, 0.2, 0.36, GLASS, MAT.glass); batch.detail(() => { for (const k of [-1.2, 1.2]) doorLeaves(batch, f, W / 2 + k, g + 0.02, 2, 2.6, 0.36, '#3a332c', { transom: 0, glazed: 0.7 }); });
    sign(group, f, W / 2, batch.y + g + 4.1, 0.33, 4.4, 'PIONEER HALL', '#5f5748');
    const u = face(230.4, 430.4, 238.6, 430.4, 0, -1); // tall window of the lounge tower behind
    batch.slab(u, -0.9, u.L + 0.9, 5, 16.6, 0, 0.9, trim, MAT.ashlar); batch.slab(u, -1.2, u.L + 1.2, 16.6, 17.3, -0.5, 1.3, trim); glazing(batch, u, 1.3, u.L - 1.3, 6.6, 15, 0.96, { bay: 1.35, rows: [9.4, 12.2], frame: '#77736a' });
  }
};

const comstock = {
  spec: { wall: '#664235', trim: '#99907f', frame: '#dcd9d0', pattern: { w: 1.95, h: 1.55, sill: 0.95, depth: 0.12, cols: 2, bar: 0.08, frame: 0.1, sillH: 0.1, blinds: 0.6 }, bay: 3.5, floor: 3.05, cornice: 'coping', belt: 0, door: 'glass', plinth: 0.3 },
  entrances: [[-328.5, 291.6, 1]],
  add(batch, b, ctx, group) {
    const f = face(-353.4, 253.4, -338.2, 253.4, 0, -1), t = f.L / 2, g = Math.max(earth(batch, f, t, 2), 0);
    glazing(batch, f, 0.4, f.L - 0.4, g, g + 3, 0.12, { bay: 1.5, rows: [g + 2.4], frame: '#3a3733' });
    batch.slab(f, -3.2, f.L + 3.2, g + 3, g + 3.75, 0, 3.6, '#a59c8a', MAT.concrete); for (const k of [-2.4, 3, f.L - 3, f.L + 2.4]) batch.slab(f, k - 0.2, k + 0.2, g - 0.6, g + 3, 2.9, 3.3, '#8d8473', MAT.concrete);
    batch.detail(() => { for (const k of [-1.6, 1.6]) doorLeaves(batch, f, t + k, g + 0.02, 2, 2.35, 0.24, '#3a3733', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
    sign(group, f, t, batch.y + g + 3.38, 3.62, 5, 'COMSTOCK  HALL', '#3a332c', { font: '500 100px Inter, Arial, sans-serif' });
  }
};

const recGrid = { wall: '#7a5647', mat: MAT.brick, trim: '#a59b88', trimMat: MAT.smooth, frame: '#a4abab', glass: '#b4c8c6', pattern: { w: 4.5, h: 3.7, sill: 0.3, depth: 0.55, cols: 4, rows: 3, bar: 0.07, sillH: 0.14, blinds: 0.15, lit: 0.8 }, ground: { w: 4.5, h: 3.4, sill: 0.2, depth: 0.7, cols: 4, rows: 2, bar: 0.07, blinds: 0.05, lit: 0.9 }, bay: 5.6, floor: 4.6, cornice: 'coping', plinth: 0.2 };
const metalTop = (batch, ctx, ring, y0, y1) => addLevel(batch, { footprint: ring, height: y1, color: '#d2d2ce' }, y0, [], { ...ctx, origin: y0, spec: { ...ctx.spec, wall: '#9fa8ac', mat: MAT.seam, trim: '#b5bbbd', trimMat: MAT.metal, pattern: 'plain', ground: undefined, plinth: 0, faces: undefined } }, {});
const recWest = { spec: recGrid };
const recEast = {
  spec: { ...recGrid, faces: (n, a, c) => ((a[0] + c[0]) / 2 < 187 && n[0] < -0.12 && n[1] > 0.05 ? { pattern: { w: 99, h: 99, sill: 0, depth: 0.05, cols: 2, rows: 4, bar: 0.05, blinds: 0, lit: 0.9, span: '#8fa6a4' }, ground: 'curtain', bay: 3, glass: '#c3dcd8', wall: '#9aa9aa', mat: MAT.metal } : null) },
  shape: (b) => ({ bodyHeight: 15.4, tiers: [], footprint: b.footprint }),
  add(batch, b, ctx) {
    const t = [[194.5, -66], [201.5, -73], [272, -33.6], [268.6, -26.4], [214, -26.4], [192, -44]]; metalTop(batch, ctx, t, 14.6, 23.4);
    batch.sweep(cleanRing(b.footprint, true), [[0, 0], [0.9, 0.1], [0.9, 0.4], [-0.3, 0.5]], 15.3, '#c3c6c4', MAT.metal);
  }
};

const MARIUCCI = '#734c3e', RED = '#6e1622';
const mariucci = {
  spec: { wall: MARIUCCI, trim: '#7f5646', trimMat: MAT.brick, pattern: 'plain', ground: 'plain', cornice: 'coping', plinth: 0.8, plinthColor: '#8d8373', plinthMat: MAT.concrete },
  entrances: [[287.6, -371.3, 2], [364.5, -303.6, 1]],
  add(batch, b, ctx, group) {
    const ring = cleanRing(b.footprint, true);
    batch.detail(() => { // soldier courses and a line of brick studs
      eachEdge(ring, () => false, (f) => { for (const y of [3.4, 6.2, 9]) batch.slab(f, 0, f.L, y, y + 0.1, 0, 0.035, shade(MARIUCCI, 0.78), MAT.brick); for (let t = 1.5; t < f.L; t += 3) batch.slab(f, t - 0.16, t + 0.16, 10.6, 10.92, 0, 0.1, '#b9ab92'); });
    });
    // Glass lobby in red steel (props.js flies the flags).
    const f = face(417.6, -339.6, 404.8, -317, 1, 0.55), g = Math.max(earth(batch, f, 5, 5), earth(batch, f, 20, 5)), H = 11.4, o = 3.4, n = 6;
    batch.slab(f, 0, f.L, g - 0.5, H, 0, o, '#3b4a55', MAT.glass); batch.slab(f, -0.4, f.L + 0.4, H, H + 0.7, -0.5, o + 0.6, RED, MAT.paint); batch.slab(f, -0.2, f.L + 0.2, g + 2.7, g + 3, 0, o + 0.35, RED, MAT.paint);
    for (let i = 0; i <= n; i++) { const t = (i * f.L) / n; batch.slab(f, t - 0.32, t + 0.32, g - 0.6, H + 0.9, 0, o + 0.75, RED, MAT.paint); }
    batch.detail(() => { for (let i = 0; i < n * 4; i++) batch.slab(f, (i * f.L) / (n * 4) - 0.04, (i * f.L) / (n * 4) + 0.04, g, H, 0, o + 0.08, RED, MAT.paint); for (let y = g + 1.35; y < H; y += 1.35) batch.slab(f, 0, f.L, y - 0.035, y + 0.035, 0, o + 0.08, RED, MAT.paint); for (let i = 1; i < n - 1; i++) doorLeaves(batch, f, ((i + 0.5) * f.L) / n, g + 0.02, 2.6, 2.5, o + 0.06, RED, { transom: 0, glazed: 0.85, mat: MAT.paint, leaves: 2 }); });
    const s = eachLongest(ring, [-0.35, 0.94]); if (s) sign(group, s, s.L / 2, batch.y + 8.1, 0.04, Math.min(16, s.L - 1), '3M ARENA AT MARIUCCI', '#d9b13c', { font: '700 100px Georgia, serif', metalness: 0.3 });
    const e = eachLongest(ring, [0.9, 0.3]); if (e) sign(group, e, e.L / 2, batch.y + 8.1, 0.04, Math.min(13, e.L - 1), '3M ARENA AT MARIUCCI', '#d9b13c', { font: '700 100px Georgia, serif', metalness: 0.3 });
  }
};
function eachLongest(ring, dir) {
  let best = null; eachEdge(ring, () => false, (f) => { if (f.n[0] * dir[0] + f.n[1] * dir[1] > 0.85 && f.L > (best?.L ?? 5)) best = f; }); return best;
}

const COPPER = '#75564f', CHANNEL = '#a9b8b0';
const wingEdge = (a, c) => a[1] < -181.2 && c[1] < -181.2 && !(a[1] > -181.9 && c[1] > -181.9);
const rapson = {
  // Steven Holl's cross-shaped wing north of the 1960 building wears copper boards and channel glass.
  spec: { wall: '#6e4a3d', trim: '#4a3a33', trimMat: MAT.metal, frame: BRONZE, pattern: { w: 99, h: 1.9, sill: 1, depth: 0.2, cols: 4, bar: 0.07, sillH: 0.3, lintel: 0.24 }, bay: 5, floor: 4.4,
    faces: (n, a, c) => (wingEdge(a, c) ? { wall: COPPER, mat: MAT.siding, trim: '#46332f', cornice: 'none', pattern: 'plain', ground: { w: 1.7, h: 1.45, sill: 1.7, depth: 0.35, cols: 1, bar: 0, sillH: 0.05, span: 'wall' }, bay: 5.6, plinth: 0.3 } : null) },
  entrances: [[-26.4, -143, 1], [-26.4, -127.9, 1]],
  add(batch, b, ctx) {
    const h = b.bodyHeight, ribs = (f, t0, t1, y0, y1, o) => { // translucent planks standing on end
      batch.slab(f, t0, t1, y0, y1, 0, o, CHANNEL, MAT.paint); batch.detail(() => { for (let t = t0; t <= t1; t += 0.28) batch.slab(f, t - 0.022, t + 0.022, y0, y1, o, o + 0.045, '#d6dfd9', MAT.paint); });
      for (const y of [y0, y1]) batch.slab(f, t0 - 0.05, t1 + 0.05, y - 0.08, y + 0.08, 0, o + 0.09, '#46332f', MAT.metal);
    };
    eachEdge(cleanRing(b.footprint, true), () => false, (f) => {
      const a = f.a, c = [a[0] + f.t[0] * f.L, a[1] + f.t[1] * f.L]; if (!wingEdge(a, c) || f.L < 8) return;
      ribs(f, f.L * 0.45, f.L - 0.6, h - 2.3, h - 0.35, 0.1); // clerestory
      batch.detail(() => { for (let y = 0.5; y < h; y += 0.42) batch.slab(f, 0, f.L, y, y + 0.03, 0, 0.03, '#33211f', MAT.metal); });
    });
    // North-east entrance: channel-glass stair block beside a glass corner, doors in the shadow between.
    const f = face(-51.8, -213.6, -56.2, -229.6, 1, 0.2), s = Math.hypot(f.a[0] + 51.8, f.a[1] + 213.6) < 1 ? 0 : 1, T = (t) => (s ? f.L - t : t), g = Math.max(0, earth(batch, f, T(4), 2));
    const lo = Math.min(T(3), T(12)), hi = Math.max(T(3), T(12)); batch.slab(f, lo, hi, g + 0.6, h + 3.4, -3, 1.6, CHANNEL, MAT.paint); ribs(f, lo, hi, g + 0.6, h + 3.4, 1.62); batch.slab(f, lo - 0.1, hi + 0.1, g - 0.8, g + 0.6, 0, 1.7, '#938d82', MAT.concrete);
    const e = face(-50, -213.4, -36, -221.4, -0.45, -0.9), q = Math.hypot(e.a[0] + 50, e.a[1] + 213.4) < 1, U = (t) => (q ? t : e.L - t), d0 = Math.min(U(0.3), U(5)), d1 = Math.max(U(0.3), U(5));
    glazing(batch, e, d0, d1, g, g + 5.6, 0.14, { bay: 1.18, rows: [g + 2.5, g + 4], frame: '#2d2a28' }); batch.slab(e, d0 - 0.4, d1 + 0.4, g + 3, g + 3.25, 0, 2.4, '#46332f', MAT.metal);
    batch.detail(() => doorLeaves(batch, e, U(2.4), g + 0.02, 2.2, 2.4, 0.26, '#2d2a28', { transom: 0, glazed: 0.86, mat: MAT.paint }));
    addSteps(batch, e, U(2.4), 4, g + 0.01, 0.2, 1.6, STONE_STEP);
  }
};

export const CAMPUS = {
  Armory: armory, 'Eddy Hall': eddy, 'Nicholson Hall': nicholson, 'Kenneth H Keller Hall': keller, 'Mayo Memorial Building': mayo, 'Moos Health Sciences Tower': moos,
  'Social Sciences Building': westTower(51.3, { ground: 'plain' }), 'Heller Hall': westTower(44.3), 'O. Meredith Wilson Library': wilson, 'Rarig Center': { replace: rarig, entrances: [] },
  'Carlson School of Management': carlson, 'Herbert M. Hanson Jr. Hall': { replace: hanson, entrances: [] }, 'Elmer L. Andersen Library': andersen, 'Ted Mann Concert Hall': tedMann,
  'Pioneer Hall': pioneer, 'Comstock Hall': comstock, 'University Recreation and Wellness Center': recWest, 'University Recreation & Wellness Center': recEast, '3M Arena': mariucci, 'Ralph Rapson Hall': rapson
};
