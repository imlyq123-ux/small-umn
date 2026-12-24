import { groundAt } from './terrain.js';
import { MAT } from './facades.js';
import { addLevel, addSteps, addWall, cleanRing, doorLeaves, pipe, shade, wallFrame } from './buildings.js';
import { sign } from './lm_weisman.js';

// Williams Arena (1928, front of 1993) and the Field House: long brick sheds under shallow curved roofs.
// Outlines and roof curves are LiDAR heights; the bays, bricked-up arches and fire escapes of Williams
// Arena follow photographs. The Field House's bays are drawn to the pattern of its period, not from a photo.

const STONE = '#b3a892', CONCRETE = '#9b9484', IRON = '#2d3336', MAROON = '#6b1a28', GLASS = '#35434b', DIAPER = '#7d5c52';

/** Plan axes of a shed: u along its length from corner A, v across it. */
function axes(A, dir, y) {
  const [c, s] = dir, at = (u, v) => [A[0] + u * c - v * s, A[1] + u * s + v * c];
  const wall = (u0, v0, u1, v1, nu, nv) => {
    const a = at(u0, v0), e = at(u1, v1), L = Math.hypot(e[0] - a[0], e[1] - a[1]), n = [(e[1] - a[1]) / L, -(e[0] - a[0]) / L], out = [nu * c - nv * s, nu * s + nv * c];
    const same = n[0] * out[0] + n[1] * out[1] > 0;
    return { f: same ? wallFrame(a, e, n) : wallFrame(e, a, [-n[0], -n[1]]), L, s: (d) => (same ? d : L - d) };
  };
  return { at, wall, earth: (f, t, o = 1) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - y; } };
}
/** Height of the roof at v, from half a section of [v, y] points. */
const curve = (half, W) => (v) => { const d = Math.min(v, W - v); let i = 1; while (i < half.length - 1 && half[i][0] < d) i++; const [a, p] = half[i - 1], [b, q] = half[i]; return p + ((q - p) * (d - a)) / (b - a); };
const arch = (t, r, y, n = 12) => Array.from({ length: n + 1 }, (_, i) => [t + Math.cos((Math.PI * i) / n) * r, y + Math.sin((Math.PI * i) / n) * r]);
const headed = (t, r, y0, spring) => [[t - r, y0], [t + r, y0], ...arch(t, r, spring)];
const hoop = (t, r0, r1, y) => [...arch(t, r1, y), ...arch(t, r0, y).reverse()];

function shed(batch, ax, { L, W, half, roof, over = 0.5, ends }) {
  const h = curve(half, W), vs = [-over, 0, 3, 6, 10, 15, 21, 28]; vs.push(W / 2, ...vs.map((v) => W - v).reverse());
  const y = (v) => (v < 0 || v > W ? half[0][1] - 0.35 : h(v)), P = (u, v, d = 0) => { const [x, z] = ax.at(u, v); return [x, y(v) + d, z]; };
  for (let i = 0; i < vs.length - 1; i++) batch.quad(P(0.2, vs[i]), P(L - 0.2, vs[i]), P(L - 0.2, vs[i + 1]), P(0.2, vs[i + 1]), roof, MAT.seam);
  for (const v of [-over, W + over]) batch.quad(P(0.2, v), P(L - 0.2, v), P(L - 0.2, v, -0.4), P(0.2, v, -0.4), shade(roof, 0.7), MAT.metal, [0, -0.2, 1]);
  // Gable ends rise above the roof with a stone coping.
  for (const [u, n, brick] of ends) {
    const w = ax.wall(u, 0, u, W, n, 0), pts = vs.slice(1, -1).map((v) => [w.s(v), h(v) + 0.75]).sort((p, q) => p[0] - q[0]);
    batch.extrude(w.f, [[0, half[0][1] - 0.02], [w.L, half[0][1] - 0.02], ...pts.slice().reverse()], -0.5, 0, brick, MAT.oldbrick);
    for (let i = 0; i < pts.length - 1; i++) batch.extrude(w.f, [[pts[i][0], pts[i][1] - 0.1], [pts[i + 1][0], pts[i + 1][1] - 0.1], [pts[i + 1][0], pts[i + 1][1] + 0.28], [pts[i][0], pts[i][1] + 0.28]], -0.62, 0.14, STONE);
  }
}

/** Bent steel fire escape: two flights that double back below a door at y1. */
function fireEscape(batch, f, t, y1, y0, dir) {
  const w = 1.15, run = 5, mid = (y1 + y0) / 2, o0 = 0.15;
  const rail = (a, b) => { for (const v of [0.35, 0.7, 1.05]) pipe(batch, [a[0], a[1] + v, a[2]], [b[0], b[1] + v, b[2]], 0.022, IRON, MAT.paint, 4); for (const p of [a, b]) pipe(batch, p, [p[0], p[1] + 1.08, p[2]], 0.026, IRON, MAT.paint, 4); };
  const landing = (tc, y) => { batch.slab(f, tc - 0.75, tc + 0.75, y - 0.14, y, o0, o0 + 2 * w + 0.1, IRON, MAT.paint); };
  const flight = (ta, ya, tb, yb, o) => {
    for (const k of [0, w]) { const p = f.at(ta, ya - 0.1, o + k), q = f.at(tb, yb - 0.1, o + k); batch.quad(f.at(ta, ya, o + k), f.at(tb, yb, o + k), f.at(tb, yb - 0.28, o + k), f.at(ta, ya - 0.28, o + k), IRON, MAT.paint, [f.n[0], 0, f.n[1]]); if (k) rail([p[0], p[1] + 0.1, p[2]], [q[0], q[1] + 0.1, q[2]]); }
    const n = Math.round(Math.abs(ya - yb) / 0.2); for (let i = 1; i < n; i++) { const u = ta + ((tb - ta) * i) / n, y = ya + ((yb - ya) * i) / n; batch.slab(f, u - 0.14, u + 0.14, y - 0.04, y, o, o + w, '#3c4346', MAT.paint); }
  };
  landing(t, y1); landing(t + dir * (run + 0.7), mid); flight(t + dir * 0.7, y1, t + dir * run, mid, o0 + w); flight(t + dir * run, mid, t + dir * 0.7, y0, o0);
  const far = t + dir * (run + 1.45), e = f.at(far, mid, o0), g = f.at(far, mid, o0 + 2 * w + 0.1), i = f.at(t + dir * run, mid, o0 + 2 * w + 0.1); rail(e, g); rail(g, i);
  rail(f.at(t - dir * 0.75, y1, o0), f.at(t - dir * 0.75, y1, o0 + 2 * w + 0.1)); rail(f.at(t - dir * 0.75, y1, o0 + 2 * w + 0.1), f.at(t + dir * 0.75, y1, o0 + 2 * w + 0.1));
  for (const [u, top] of [[t, y1], [t + dir * (run + 0.7), mid]]) for (const o of [o0 + 2 * w]) { const p = f.at(u, top - 0.1, o); pipe(batch, p, [p[0], batch.y * 0 + y0 - 0.5, p[2]], 0.09, IRON, MAT.paint, 6); }
  batch.slab(f, t - 0.5, t + 0.5, y1, y1 + 2.1, 0, 0.06, '#24282a', MAT.paint); batch.slab(f, t - 0.85, t + 0.85, y1 + 2.4, y1 + 2.65, 0, 1.15, MAROON, MAT.paint);
}

export function williams(batch, b, ctx, group) {
  const L = 140.85, W = 69.8, ax = axes([288.55, -307.13], [0.87278, 0.48811], batch.y), { at, wall, earth } = ax, { wall: BRICK } = ctx.spec, EAVE = 15.9, SOLDIER = shade(BRICK, 1.12);
  const spec = { ...ctx.spec, pattern: 'plain', ground: 'plain', plinth: 1.35, plinthColor: CONCRETE, plinthMat: MAT.concrete, belt: 0, cornice: 'none', faces: undefined }, wc = { ...ctx, spec, origin: 0, storey: 5 };
  const ring = cleanRing([at(0, 0), at(L, 0), at(L, W), at(0, W)], true);
  ring.forEach((p, i) => addWall(batch, p, ring[(i + 1) % 4], 0, EAVE, wc, { covered: true }));
  const half = [[0, 16], [3, 18.7], [6, 21.1], [10, 24.3], [15, 27.2], [21, 29.6], [28, 30.9], [34.9, 31.4]];
  shed(batch, ax, { L, W, half, roof: '#a7aaac', ends: [[0, -1, BRICK], [L, 1, BRICK]] });

  // ---- long walls: a giant arch in every bay, bricked up in diaper work
  const north = wall(0, 0, L, 0, 0, -1), south = wall(0, W, L, W, 0, 1), N = 16;
  for (const [w, side] of [[north, 0], [south, 1]]) {
    const { f } = w, bay = L / N;
    for (const [y0, y1, o, tone] of [[4.05, 4.28, 0.07, 1.06], [4.42, 4.55, 0.05, 0.8], [12.7, 13.1, 0.05, 1.15], [14.35, 14.6, 0.1, 0.85], [15.25, 15.62, 0.14, 1.08]]) batch.slab(f, 0, L, y0, y1, 0, o, shade(BRICK, tone), MAT.oldbrick);
    batch.slab(f, 0, L, 15.62, 15.85, 0, 0.26, STONE);
    batch.detail(() => { for (let t = 0.2; t < L; t += 0.45) batch.slab(f, t, t + 0.2, 14.05, 14.35, 0, 0.08, BRICK, MAT.oldbrick); });
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * bay, sill = 4.85, spring = 9.2, r = 1.75, g = earth(f, t), louvre = (i * 5 + side) % 7 === 3, annex = side && i > 1 && i < 9;
      batch.extrude(f, headed(t, r, sill, spring), 0, 0.012, louvre ? '#43171f' : DIAPER, louvre ? MAT.paint : MAT.oldbrick);
      batch.extrude(f, hoop(t, r, r + 0.42, spring), 0, 0.09, SOLDIER, MAT.oldbrick);
      for (const k of [-1, 1]) batch.slab(f, t + k * (r + 0.08) - 0.08, t + k * (r + 0.08) + 0.08, sill, spring, 0, 0.07, shade(BRICK, 0.92), MAT.oldbrick);
      batch.slab(f, t - r - 0.15, t + r + 0.15, sill - 0.2, sill, 0, 0.14, STONE);
      batch.detail(() => {
        if (louvre) for (let y = sill + 0.1; y < spring + r - 0.3; y += 0.22) { const c = y > spring ? Math.sqrt(r * r - (y - spring) ** 2) : r; batch.slab(f, t - c + 0.05, t + c - 0.05, y, y + 0.1, 0, 0.07, '#5a1f2a', MAT.metal); }
        else {
          for (let y = sill + 0.35, j = 0; y < spring + 0.9; y += 0.62, j++) for (let k = -2; k <= 2; k++) { // pale headers laid in lozenges
            const u = t + (k + (j % 2) * 0.5) * 0.68; if (Math.abs(u - t) > r - 0.3 || (Math.abs(u - t) < 0.75 && y > 6.6 && y < 8.4)) continue;
            batch.extrude(f, [[u, y - 0.24], [u + 0.26, y], [u, y + 0.24], [u - 0.26, y]], 0.012, 0.022, '#86695e', MAT.oldbrick);
          }
          batch.slab(f, t - 0.6, t + 0.6, 6.9, 8.3, 0, 0.05, '#4c555a', MAT.paint); batch.slab(f, t - 0.03, t + 0.03, 6.9, 8.3, 0.05, 0.08, '#30373b', MAT.paint); batch.slab(f, t - 0.7, t + 0.7, 6.78, 6.9, 0, 0.1, STONE);
        }
        if (i) batch.slab(f, i * bay - 0.06, i * bay + 0.06, 0.4, 15.3, 0, 0.13, '#b9b4a8', MAT.paint); // downpipe
        if (!annex) {
          if (i % 4 === 1) { // double service doors with steps
            const y = Math.max(0.5, g + 0.1); batch.slab(f, t - 1.95, t + 1.95, y, y + 2.45, 0, 0.05, IRON, MAT.paint); doorLeaves(batch, f, t, y, 3.6, 2.25, 0.09, '#1e2224', { transom: 0, glazed: 0, mat: MAT.paint, leaves: 2 }); addSteps(batch, f, t, 4, y, 0, 1.2, '#99948a');
          } else if (i % 4 !== 3) for (const k of [-1.1, 1.1]) { batch.slab(f, t + k - 0.55, t + k + 0.55, 2.1, 3.5, 0, 0.035, GLASS, MAT.glass); batch.slab(f, t + k - 0.65, t + k + 0.65, 1.98, 2.1, 0, 0.1, STONE); batch.slab(f, t + k - 0.03, t + k + 0.03, 2.1, 3.5, 0.03, 0.07, IRON, MAT.paint); batch.slab(f, t + k - 0.6, t + k + 0.6, 3.5, 3.85, 0, 0.04, SOLDIER, MAT.oldbrick); }
          if (i % 4 === 2 && !side) { fireEscape(batch, f, i * bay + 1.2, 7.4, Math.max(0, g), 1); fireEscape(batch, f, (i + 2) * bay - 1.2, 7.4, Math.max(0, g), -1); }
          if (i % 5 === 0) { batch.slab(f, t + 3.1, t + 3.5, 3.1, 3.4, 0, 0.28, '#6b6d6b', MAT.paint); batch.slab(f, t - 3.4, t - 2.6, 1.7, 2.4, 0, 0.35, '#8e918f', MAT.paint); }
        }
      });
    }
  }

  // ---- north-west gable of 1928: six tall windows under one arch, twin doorways below
  {
    const { f, L: l } = wall(0, 0, 0, W, -1, 0), m = l / 2, crown = (d) => 23.4 - (d * d) * 0.036;
    for (let i = 0; i < 6; i++) {
      const t = m + (i - 2.5) * 5, y0 = 9.4, top = crown(Math.abs(t - m) - 1.5 > 0 ? Math.abs(t - m) - 1 : 0), side = Math.sign(t - m), lo = crown(Math.abs(t - m) + 1.7);
      const out = side < 0 ? [[t - 1.75, y0], [t + 1.75, y0], [t + 1.75, top], [t - 1.75, lo]] : [[t - 1.75, y0], [t + 1.75, y0], [t + 1.75, lo], [t - 1.75, top]];
      batch.extrude(f, out, 0, 0.05, GLASS, MAT.glass); batch.slab(f, t - 2, t + 2, y0 - 0.35, y0, 0, 0.22, STONE);
      for (const k of [-1.85, 1.85]) batch.slab(f, t + k - 0.16, t + k + 0.16, y0, Math.min(top, lo), 0, 0.2, shade(BRICK, 0.95), MAT.oldbrick);
      batch.detail(() => { for (let k = -2; k <= 2; k++) batch.slab(f, t + k * 0.87 - 0.05, t + k * 0.87 + 0.05, y0, Math.min(top, lo), 0.04, 0.13, IRON, MAT.paint); for (let y = y0; y < Math.min(top, lo); y += 1.7) batch.slab(f, t - 1.75, t + 1.75, y, y + 0.08, 0.04, 0.12, IRON, MAT.paint); });
    }
    const span = (d0, d1, y) => { const pts = Array.from({ length: 25 }, (_, i) => -17 + (i * 34) / 24); batch.extrude(f, [...pts.map((d) => [m + d, crown(d) + d0]), ...pts.slice().reverse().map((d) => [m + d, crown(d) + d1])], 0, y, SOLDIER, MAT.oldbrick); };
    span(0.25, 0.95, 0.12); span(1, 1.2, 0.18);
    batch.slab(f, 0, l, 7.5, 7.85, 0, 0.14, STONE); batch.slab(f, 0, l, 4.1, 4.4, 0, 0.1, SOLDIER, MAT.oldbrick);
    for (let i = -8; i <= 8; i++) if (Math.abs(i) > 1) { batch.slab(f, m + i * 3.4 - 0.75, m + i * 3.4 + 0.75, 5, 6.9, 0, 0.05, GLASS, MAT.glass); batch.slab(f, m + i * 3.4 - 0.9, m + i * 3.4 + 0.9, 4.75, 5, 0, 0.15, STONE); batch.detail(() => { batch.slab(f, m + i * 3.4 - 0.03, m + i * 3.4 + 0.03, 5, 6.9, 0.04, 0.09, IRON, MAT.paint); batch.slab(f, m + i * 3.4 - 0.75, m + i * 3.4 + 0.75, 5.95, 6.02, 0.04, 0.09, IRON, MAT.paint); }); }
    for (const k of [-2.6, 2.6]) { const g = Math.max(0, earth(f, m + k)) + 0.15; batch.extrude(f, headed(m + k, 1.6, g, g + 3), 0, 0.05, '#2a2321', MAT.paint); batch.extrude(f, hoop(m + k, 1.6, 2.2, g + 3), 0, 0.2, STONE); batch.detail(() => { doorLeaves(batch, f, m + k, g, 2.6, 2.5, 0.12, MAROON, { transom: 0, glazed: 0.6, mat: MAT.paint }); addSteps(batch, f, m + k, 3.4, g, 0, 1.4, '#99948a'); }); }
    sign(group, f, m, batch.y + 25.6, 0.02, 15, 'WILLIAMS ARENA', '#cfc6b2');
  }

  // ---- annexe along the south side, with pilasters and high windows
  {
    const h = b.bodyHeight, low = { ...wc, spec: { ...spec, pattern: 'plain', cornice: 'coping', plinth: 0.6 } };
    addLevel(batch, { footprint: [[277.8, -233.2], [273.1, -225.4], [329.2, -193.4], [333.2, -201.5]], height: h, color: ctx.roof }, 0, [], low, {});
    const f = (() => { const L2 = Math.hypot(56.1, 32), t = [56.1 / L2, 32 / L2]; return wallFrame([329.2, -193.4], [273.1, -225.4], [-t[1], t[0]]); })();
    for (let i = 0; i <= 10; i++) { const t = (i * f.L) / 10, g = earth(f, Math.min(f.L - 0.4, t)); batch.slab(f, Math.max(0, t - 0.4), Math.min(f.L, t + 0.4), g - 0.6, h - 0.25, 0, 0.18, BRICK, MAT.oldbrick); if (i < 10) batch.detail(() => { const c = t + f.L / 20; if (i % 3 === 1) doorLeaves(batch, f, c, Math.max(0, earth(f, c)) + 0.1, 2.2, 2.4, 0.06, MAROON, { transom: 0, glazed: 0.6, mat: MAT.paint }); else { batch.slab(f, c - 1.7, c + 1.7, 2.6, 3.8, 0, 0.04, GLASS, MAT.glass); batch.slab(f, c - 1.8, c + 1.8, 2.45, 2.6, 0, 0.12, STONE); for (const k of [-0.6, 0.6]) batch.slab(f, c + k - 0.04, c + k + 0.04, 2.6, 3.8, 0.03, 0.09, IRON, MAT.paint); } }); }
  }

  // ---- east front of 1993: stepped blocks and a bowed centre
  {
    const V0 = 17.2, mid = 34.9, bow = (v) => 148 + 3.6 * (1 - ((v - mid) / 17.7) ** 2), step = { ...wc, spec: { ...spec, cornice: 'coping', trim: STONE } };
    addLevel(batch, { footprint: [at(L - 0.5, 6.6), at(147, 6.6), at(147, 61.4), at(L - 0.5, 61.4)], height: 13.1, color: ctx.roof }, 0, [], step, {});
    addLevel(batch, { footprint: [at(L - 0.5, 14), at(148, 14), at(148, 54.6), at(L - 0.5, 54.6)], height: 20.5, color: ctx.roof }, 12.2, [], step, {});
    addLevel(batch, { footprint: [at(L - 0.5, 23.8), at(148, 23.8), at(148, 46), at(L - 0.5, 46)], height: 24, color: ctx.roof }, 19.6, [], step, {});
    const vs = [V0, 20.4, 24, 28.36, 32.72, 37.08, 41.44, 45.8, 49.4, 52.6], cy = (v) => (v < 20.5 || v > 49.3 ? 20.6 : v < 24.1 || v > 45.7 ? 22.6 : 24 + 2.1 * (1 - ((v - mid) / 10.9) ** 2)), inner = (v) => 18.9 - 0.02 * (v - mid) ** 2;
    for (let i = 0; i < 9; i++) {
      const w = wall(bow(vs[i]), vs[i], bow(vs[i + 1]), vs[i + 1], 1, 0), { f, L: l, s } = w, core = i > 1 && i < 7, flat = i < 2 || i > 6, ys = flat ? [cy((vs[i] + vs[i + 1]) / 2), cy((vs[i] + vs[i + 1]) / 2)] : [cy(vs[i] + 0.12), cy(vs[i + 1] - 0.12)], yt = (t) => ys[0] + ((ys[1] - ys[0]) * s(t)) / l, g = Math.min(earth(f, 0), earth(f, l)), y0 = Math.max(earth(f, l / 2), 0) + 0.05;
      batch.extrude(f, [[0, g - 0.8], [l, g - 0.8], [l, yt(l)], [0, yt(0)]], -4, 0, BRICK, MAT.oldbrick);
      batch.extrude(f, [[-0.04, yt(0)], [l + 0.04, yt(l)], [l + 0.04, yt(l) + 0.35], [-0.04, yt(0) + 0.35]], -4, 0.18, STONE);
      batch.slab(f, 0, l, 4.6, 5, 0, 0.12, STONE); batch.slab(f, 0, l, 9.1, 9.35, 0, 0.08, SOLDIER, MAT.oldbrick);
      if (core) {
        for (const k of [-0.25, 0.25]) {
          const t = l * (0.5 + k), v = vs[i] + (vs[i + 1] - vs[i]) * (s(t) / l), top = inner(v);
          batch.slab(f, t - 0.68, t + 0.68, 10.2, top, 0, 0.05, '#3a4245', MAT.louvre); batch.slab(f, t - 0.85, t + 0.85, 9.95, 10.2, 0, 0.18, STONE);
          for (const e of [-0.78, 0.78]) batch.slab(f, t + e - 0.1, t + e + 0.1, 10.2, top, 0, 0.14, shade(BRICK, 0.92), MAT.oldbrick);
          batch.slab(f, t - 0.68, t + 0.68, 5.9, 8.1, 0, 0.05, GLASS, MAT.glass); batch.slab(f, t - 0.8, t + 0.8, 5.7, 5.9, 0, 0.14, STONE);
          batch.detail(() => { for (let y = 10.3; y < top; y += 0.3) batch.slab(f, t - 0.66, t + 0.66, y, y + 0.09, 0.05, 0.11, '#4d5558', MAT.metal); for (const e of [-0.22, 0.22]) batch.slab(f, t + e - 0.03, t + e + 0.03, 5.9, 8.1, 0.05, 0.1, IRON, MAT.paint); });
        }
        const a = inner(vs[i]) + 0.35, e = inner(vs[i + 1]) + 0.35, [p, q] = s(0) < 1 ? [a, e] : [e, a]; batch.extrude(f, [[0, p], [l, q], [l, q + 0.55], [0, p + 0.55]], 0, 0.1, SOLDIER, MAT.oldbrick); batch.extrude(f, [[0, p + 0.6], [l, q + 0.6], [l, q + 0.75], [0, p + 0.75]], 0, 0.16, SOLDIER, MAT.oldbrick);
        // Glazed doors all along the centre, below a maroon canopy.
        batch.slab(f, 0.25, l - 0.25, y0 - 0.2, 3.6, 0, 0.06, GLASS, MAT.glass); batch.slab(f, -0.1, l + 0.1, 3.65, 4.2, 0, 2.6, MAROON, MAT.paint); batch.slab(f, -0.1, l + 0.1, 3.58, 3.65, 0, 2.5, '#d8d4c8', MAT.paint);
        batch.detail(() => { for (const k of [0.27, 0.73]) doorLeaves(batch, f, l * k, y0, 1.9, 2.3, 0.1, '#33383a', { transom: 0, glazed: 0.86, mat: MAT.metal }); batch.slab(f, 0.25, l - 0.25, 2.75, 2.85, 0.06, 0.14, IRON, MAT.paint); });
      } else batch.detail(() => { const t = l / 2; batch.slab(f, t - 0.6, t + 0.6, 10.2, 14, 0, 0.05, '#3a4245', MAT.louvre); batch.slab(f, t - 0.75, t + 0.75, 9.95, 10.2, 0, 0.16, STONE); batch.slab(f, t - 0.6, t + 0.6, 5.9, 8.1, 0, 0.05, GLASS, MAT.glass); batch.slab(f, t - 0.75, t + 0.75, 5.7, 5.9, 0, 0.14, STONE); });
      if (i === 4) sign(group, f, l / 2, batch.y + 21.9, 0.55, 11, 'WILLIAMS ARENA', '#d9d2c2', { bold: true });
    }
  }
}

export function fieldHouse(batch, b, ctx) {
  const L = 122.9, W = 60.7, ax = axes([76.43, -278.66], [0.8722, 0.48915], batch.y), { at, wall, earth } = ax, BRICK = ctx.spec.wall, EAVE = 12.2, N = 20;
  const spec = { ...ctx.spec, pattern: 'plain', ground: 'plain', plinth: 1, plinthColor: CONCRETE, plinthMat: MAT.concrete, belt: 0, cornice: 'none', faces: undefined }, wc = { ...ctx, spec, origin: 0, storey: 5 };
  const ring = cleanRing([at(0, 0), at(L, 0), at(L, W), at(0, W)], true);
  ring.forEach((p, i) => addWall(batch, p, ring[(i + 1) % 4], 0, EAVE, wc, { covered: true }));
  shed(batch, ax, { L, W, half: [[0, 12.4], [3, 14.2], [6, 15.7], [10, 17.2], [15, 18.6], [21, 19.7], [28, 20.2], [30.35, 20.3]], roof: '#a4a7a9', ends: [[0, -1, BRICK], [L, 1, BRICK]] });
  for (const w of [wall(0, 0, L, 0, 0, -1), wall(0, W, L, W, 0, 1)]) {
    const { f } = w, bay = L / N;
    batch.slab(f, 0, L, 11.85, 12.15, 0, 0.3, STONE); batch.slab(f, 0, L, 11.3, 11.6, 0, 0.08, shade(BRICK, 1.12), MAT.oldbrick); batch.slab(f, 0, L, 3.7, 3.95, 0, 0.12, STONE);
    for (let i = 0; i <= N; i++) { const t = Math.min(L - 0.45, Math.max(0.45, i * bay)); batch.slab(f, t - 0.45, t + 0.45, earth(f, t) - 0.6, 11.3, 0, 0.3, BRICK, MAT.oldbrick); batch.slab(f, t - 0.52, t + 0.52, 11.05, 11.3, 0, 0.36, STONE); }
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * bay; batch.slab(f, t - 1.95, t + 1.95, 4.6, 10, 0, 0.04, GLASS, MAT.glass); batch.slab(f, t - 2.05, t + 2.05, 4.38, 4.6, 0, 0.15, STONE); batch.slab(f, t - 2.05, t + 2.05, 10, 10.35, 0, 0.07, shade(BRICK, 1.1), MAT.oldbrick);
      batch.detail(() => {
        for (let k = -3; k <= 3; k++) batch.slab(f, t + k * 0.65 - 0.03, t + k * 0.65 + 0.03, 4.6, 10, 0.03, 0.09, '#59645f', MAT.paint); for (let y = 4.6; y < 10.1; y += 0.9) batch.slab(f, t - 1.95, t + 1.95, y - 0.03, y + 0.03, 0.03, 0.09, '#59645f', MAT.paint);
        const g = Math.max(0, earth(f, t)); if (i % 6 === 2) { doorLeaves(batch, f, t, g + 0.1, 2.2, 2.4, 0.08, '#4d4a45', { transom: 0, glazed: 0.4, mat: MAT.paint }); batch.slab(f, t - 1.5, t + 1.5, g + 2.75, g + 2.95, 0, 1.3, CONCRETE, MAT.concrete); addSteps(batch, f, t, 3, g + 0.1, 0, 1.3, '#99948a'); } else { batch.slab(f, t - 0.9, t + 0.9, 1.7, 2.9, 0, 0.04, GLASS, MAT.glass); batch.slab(f, t - 1, t + 1, 1.56, 1.7, 0, 0.11, STONE); batch.slab(f, t - 0.03, t + 0.03, 1.7, 2.9, 0.03, 0.08, IRON, MAT.paint); }
        batch.slab(f, i * bay + 0.55, i * bay + 0.66, 0.3, 11.3, 0, 0.12, '#6f6a62', MAT.paint);
      });
    }
  }
  // South-east gable: tall middle window between brick piers over the doors.
  const { f, L: l } = wall(L, 0, L, W, 1, 0), m = l / 2; batch.slab(f, 0, l, 3.7, 3.95, 0, 0.12, STONE); batch.slab(f, 0, l, 11.3, 11.6, 0, 0.1, STONE);
  for (let i = -4; i <= 4; i++) { const t = m + i * 4.2, top = 16.2 - i * i * 0.16; batch.slab(f, t - 1.45, t + 1.45, 5, top, 0, 0.04, GLASS, MAT.glass); batch.slab(f, t - 1.6, t + 1.6, 4.75, 5, 0, 0.16, STONE); batch.slab(f, t + 1.75, t + 2.45, 3.95, top + 0.6, 0, 0.22, BRICK, MAT.oldbrick); batch.detail(() => { for (let k = -2; k <= 2; k++) batch.slab(f, t + k * 0.72 - 0.03, t + k * 0.72 + 0.03, 5, top, 0.03, 0.09, '#59645f', MAT.paint); for (let y = 5; y < top; y += 1.05) batch.slab(f, t - 1.45, t + 1.45, y, y + 0.06, 0.03, 0.09, '#59645f', MAT.paint); }); }
  batch.detail(() => { for (const k of [-2.4, 0, 2.4]) { const g = Math.max(0, earth(f, m + k)) + 0.1; doorLeaves(batch, f, m + k, g, 2.1, 2.5, 0.08, MAROON, { transom: 0, glazed: 0.55, mat: MAT.paint }); } const g = Math.max(0, earth(f, m)); batch.slab(f, m - 4.2, m + 4.2, g + 2.9, g + 3.2, 0, 2, CONCRETE, MAT.concrete); });
  // Low link to Cooke Hall and the plant room beside the road.
  addLevel(batch, { footprint: [at(108, W + 0.2), at(121.5, W + 0.2), at(121.5, W + 5.4), at(108, W + 5.4)], height: 3.9, color: ctx.roof }, 0, [], { ...wc, spec: { ...spec, cornice: 'coping', plinth: 0.4 } }, {});
}
