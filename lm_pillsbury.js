import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { MAT, ROOM } from './facades.js';
import { addSteps, cleanRing, doorLeaves, pipe, wallFrame } from './buildings.js';
import { Skin } from './lm_kit.js';
import { sign } from './lm_weisman.js';
import { bell, block, colonnette, drumSkin, glassBehind, holedWall, pane, rockMaterial, roundHead, tileMaterial, voussoirs } from './lm_stone.js';

// Pillsbury Hall (L. S. Buffington and Harvey Ellis, 1889). Plan, eaves, ridges, gable, turret, chimney and
// porches are measured from the LiDAR points; storey heights, windows and carving follow photographs.
// Plan coordinates: u runs along the building (east-south-east), v towards the parking lot (south).

const TURN = (23.2 * Math.PI) / 180, C = Math.cos(TURN), S = Math.sin(TURN);
const at = (u, v) => [-152 + u * C - v * S, -234 + u * S + v * C];
const WALL = 0, DARK = 1, SMOOTH = 2, CHEQUER = 3, TRIANGLES = 4, BLOCKS = 5, PALE = 6, CARVED = 7;
const COPPER = '#27332f', VERDIGRIS = '#5f8b7c', FRAME = '#33231e';

export function pillsbury(batch, b, ctx, group) {
  const stone = new Skin(), tiles = new Skin(), Y = batch.y;
  ctx = { ...ctx, spec: { ...ctx.spec, room: [ROOM.office0, 4] } };
  const P = (u, v, y) => { const [x, z] = at(u, v); return [x, y + Y, z]; };
  /** Wall from (u0, v0) to (u1, v1); `s` turns a distance from the first point into the frame's t. */
  const wall = (u0, v0, u1, v1, nu, nv) => {
    const a = at(u0, v0), e = at(u1, v1), L = Math.hypot(e[0] - a[0], e[1] - a[1]), n = [(e[1] - a[1]) / L, -(e[0] - a[0]) / L], out = [nu * C - nv * S, nu * S + nv * C];
    const same = n[0] * out[0] + n[1] * out[1] > 0, f = same ? wallFrame(a, e, n) : wallFrame(e, a, [-n[0], -n[1]]);
    return { f, L, s: (d) => (same ? d : L - d) };
  };
  const earth = (f, t, o = 1) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - Y; };

  // ---- openings: each returns its holes and draws its own dressings
  const frame = (f, h, o = -0.4) => { // wooden sash inside an outline of [t, y]
    const ts = h.map((p) => p[0]), ys = h.map((p) => p[1]), [t0, t1, y0, y1] = [Math.min(...ts), Math.max(...ts), Math.min(...ys), Math.max(...ys)];
    batch.detail(() => {
      for (const [a, c, d, e] of [[t0, t1, y0, y0 + 0.08], [t0, t0 + 0.07, y0, y1], [t1 - 0.07, t1, y0, y1], ...(h.length === 4 ? [[t0, t1, y1 - 0.07, y1]] : [])]) batch.slab(f, a, c, d, e, o - 0.05, o + 0.05, FRAME, MAT.paint);
      if (h.length === 4 && y1 - y0 > 1.4) batch.slab(f, t0, t1, (y0 + y1) / 2 - 0.025, (y0 + y1) / 2 + 0.025, o - 0.05, o + 0.03, FRAME, MAT.paint);
    });
  };
  /** n lights side by side under stone transoms: rough piers, or turned colonnettes. */
  const lights = (f, c, n, y0, y1, { w = 1, gap = 0.42, columns = false } = {}) => {
    const W = n * w + (n - 1) * gap, y = y0 + (y1 - y0) * 0.62, holes = [], mid = (i) => c - W / 2 + w / 2 + i * (w + gap);
    if (columns) {
      holes.push(pane(c, W, y0, y1));
      for (let i = 0; i < n - 1; i++) { colonnette(stone, f, Y, mid(i) + (w + gap) / 2, y0, y, -0.2, 0.16, SMOOTH + 0.4); colonnette(stone, f, Y, mid(i) + (w + gap) / 2, y + 0.17, y1, -0.2, 0.15, SMOOTH + 0.5, 8); }
      block(stone, f, Y, c - W / 2, c + W / 2, y, y + 0.17, -0.4, -0.02, PALE + 0.4);
    } else {
      for (let i = 0; i < n; i++) holes.push(pane(mid(i), w, y0, y), pane(mid(i), w, y + 0.2, y1));
      block(stone, f, Y, c - W / 2 - 0.12, c + W / 2 + 0.12, y - 0.02, y + 0.22, 0, 0.07, PALE + 0.3);
      for (let i = 0; i < n - 1; i++) block(stone, f, Y, mid(i) + w / 2 + 0.03, mid(i) + w / 2 + gap - 0.03, y1 - 0.26, y1, 0, 0.1, PALE + 0.6);
    }
    for (let i = 0; i < n; i++) { frame(f, pane(mid(i), w, y0, y)); frame(f, pane(mid(i), w, y + 0.18, y1)); }
    block(stone, f, Y, c - W / 2 - 0.2, c + W / 2 + 0.2, y0 - 0.2, y0, -0.1, 0.12, CARVED + 0.3);
    return holes;
  };
  /** Round-headed basement window: half moon over a stone bar and two square lights. */
  const lunette = (f, c, r, y0, seed) => {
    const spring = y0 + 1.65, top = roundHead(c, r, spring, spring).slice(2), w = r - 0.22;
    voussoirs(stone, f, Y, c, spring, r, r + 0.72, -0.05, 0.1, DARK, { n: 11, long: 0.1, seed });
    block(stone, f, Y, c - r - 0.3, c + r + 0.3, spring - 0.32, spring - 0.02, 0, 0.09, PALE + 0.2);
    const low = [-1, 1].map((k) => pane(c + k * (w / 2 + 0.2), w, y0, spring - 0.34));
    [top, ...low].forEach((h) => frame(f, h));
    batch.detail(() => batch.slab(f, c - 0.03, c + 0.03, spring, spring + r, -0.45, -0.35, FRAME, MAT.paint));
    return [top, ...low];
  };
  const G = 3.95, H2 = [4.5, 7.2], H3 = [9.2, 11.45];

  /** Whole elevation: stone up to the frieze with its openings, bands and glass. */
  const elevation = ({ f, L, s }, top, { arches = [], pairs = [], upper = pairs, frieze = false, clusters = false } = {}) => {
    const holes = [], lintel = H3[1] + 0.05, deep = Math.min(...[0, L / 3, (2 * L) / 3, L].map((t) => earth(f, t))) - 0.8;
    for (const d of arches) holes.push(...lunette(f, s(d), 1.22, Math.max(0.35, earth(f, s(d)) + 0.25), d));
    for (const d of pairs) holes.push(...lights(f, s(d), 2, ...H2, { gap: 0.5 }));
    for (const d of upper) holes.push(...lights(f, s(d), 2, ...H3, { columns: true, w: 0.98, gap: 0.46 }));
    holedWall(stone, f, [[0, deep], [L, deep], [L, lintel], [0, lintel]], holes, Y, { deep: 0.46, reveal: PALE + 0.45 });
    // String courses and the dark band of great blocks over the upper windows.
    for (const [y, h, o] of [[G, 0.22, 0.09], [8.75, 0.2, 0.08]]) block(stone, f, Y, 0, L, y, y + h, 0, o, CARVED + 0.5);
    block(stone, f, Y, 0, L, lintel, lintel + 1.05, -0.4, 0.06, BLOCKS);
    holedWall(stone, f, [[0, lintel + 1.05], [L, lintel + 1.05], [L, top], [0, top]], [], Y, { kind: frieze ? CHEQUER : BLOCKS });
    if (frieze) batch.detail(() => { // sunflowers in grey-green roundels
      const n = Math.round(L / 4.2);
      for (let i = 0; i < n; i++) {
        const c = ((i + 0.5) * L) / n, y = 13.55, ring = (r, k) => Array.from({ length: k }, (_, j) => [c + Math.cos((j / k) * 6.2832) * r, y + Math.sin((j / k) * 6.2832) * r]);
        batch.extrude(f, ring(0.66, 20), 0, 0.05, '#5d6059', MAT.smooth); batch.extrude(f, ring(0.18, 10), 0.05, 0.14, '#6b4034', MAT.smooth);
        for (let j = 0; j < 8; j++) { const a = (j / 8) * 6.2832, [x, z] = [Math.cos(a), Math.sin(a)], q = (r, w) => [c + x * r - z * w, y + z * r + x * w]; batch.extrude(f, [q(0.2, 0), q(0.4, 0.12), q(0.62, 0), q(0.4, -0.12)], 0.05, 0.1, '#a98a5e', MAT.smooth); }
      }
    });
    if (clusters) for (let i = 0; i < upper.length - 1; i++) { // sheaves of colonnettes between the pairs
      const m = s((upper[i] + upper[i + 1]) / 2), gap = Math.abs(upper[i + 1] - upper[i]) - 2.42;
      if (gap > 2.4) continue;
      for (let k = -1.5; k <= 1.5; k++) colonnette(stone, f, Y, m + k * Math.min(0.36, gap / 4.4), H3[0], H3[1], 0.04, 0.15, SMOOTH + 0.35 + 0.1 * k, 8);
    }
    for (const [y0, y1, blinds] of [[-0.6, 3.8, 0.2], [4.2, 7.5, 0.5], [8.9, 11.7, 0.5]]) if (L > 3 && (y0 > 8 ? upper : pairs).length) glassBehind(batch, f, 0.5, L - 0.5, y0, y1, ctx, { deep: 0.44, bay: 4, blinds });
  };

  const TOP = 15, WTOP = 13.4, run = (o, list) => list.map((u) => u - o);
  // ---- main block
  elevation(wall(-15.4, 12.4, 14.5, 12.4, 0, 1), TOP, { arches: run(-15.4, [-13, -9.1, 7.7, 11.7]), pairs: run(-15.4, [-13, -9.1, 7.7, 11.7]), frieze: true, clusters: true });
  const north = wall(-15.4, -12.7, 7.4, -12.7, 0, -1), five0 = run(-15.4, [-12.7, -8.75, -4.8, -0.85, 3.1]);
  elevation(north, TOP, { arches: five0, pairs: five0, frieze: true, clusters: true });
  elevation(wall(-15.4, -12.7, -15.4, 12.4, -1, 0), TOP, { upper: [2.6], frieze: true });
  elevation(wall(14.5, -12.7, 14.5, 12.4, 1, 0), TOP, { upper: [3.6], frieze: true });
  // ---- wings
  const five = run(-36.7, [-34.1, -30.1, -26.1, -22.1, -18.1]), east = run(14.5, [16.8, 20.7, 24.6, 28.5, 32.2]);
  elevation(wall(-36.7, 9.6, -15.4, 9.6, 0, 1), WTOP, { arches: five, pairs: five, clusters: true });
  elevation(wall(-36.7, -6.6, -15.4, -6.6, 0, -1), WTOP, { arches: five.slice(0, 3), pairs: five.slice(0, 3), upper: five, clusters: true });
  elevation(wall(-36.7, -6.6, -36.7, 9.6, -1, 0), WTOP, { arches: [2.9, 8.1, 13.3], pairs: [2.9, 8.1, 13.3] });
  elevation(wall(14.5, 9.1, 34.2, 9.1, 0, 1), WTOP, { arches: east, pairs: east, clusters: true });
  elevation(wall(14.5, -7, 34.8, -7, 0, -1), WTOP, { arches: east.slice(2), pairs: east.slice(2), upper: east.slice(1), clusters: true });
  for (const [u0, v0, u1, v1, nu, nv] of [[34.2, 9.1, 38.5, 5.1, 0.7, 0.7], [38.5, 5.1, 38.4, -3.3, 1, 0], [38.4, -3.3, 34.8, -7, 0.7, -0.7]]) { const w = wall(u0, v0, u1, v1, nu, nv); elevation(w, WTOP, { arches: [w.L / 2], pairs: [w.L / 2] }); }

  // ---- chequered south gable, standing half a metre forward
  {
    const { f, L } = wall(-6.9, 12.95, 5.4, 12.95, 0, 1), m = L / 2, apex = 22, foot = 15.7, half = (y) => (y < foot ? m : (m * (apex - y)) / (apex - foot)), g = earth(f, m) - 0.8;
    const band = (y0, y1, kind, holes = []) => { // slice of the gable between two heights
      const knee = y0 < foot && y1 > foot;
      holedWall(stone, f, [[m - half(y0), y0], [m + half(y0), y0], ...(knee ? [[L, foot]] : []), ...(half(y1) > 0.02 ? [[m + half(y1), y1], [m - half(y1), y1]] : [[m, y1]]), ...(knee ? [[0, foot]] : [])], holes, Y, { kind, deep: 0.5, reveal: PALE + 0.4 });
    };
    const y = Math.max(0.35, earth(f, m) + 0.25);
    band(g, 11.7, WALL, [...lights(f, m, 3, y, 3.3), ...lights(f, m, 3, ...H2), ...lights(f, m, 3, 9.2, 11.3)]);
    band(11.7, 13, BLOCKS); band(13, 14.3, TRIANGLES);
    band(14.3, 17.6, WALL, lights(f, m, 3, 14.75, 16.9, { gap: 0.5 }));
    band(17.6, 20.15, CHEQUER, [roundHead(m, 0.62, 17.95, 17.95).slice(2)]); band(20.15, 20.7, BLOCKS); band(20.7, apex, CHEQUER);
    voussoirs(stone, f, Y, m, 17.95, 0.62, 2, -0.05, 0.09, DARK, { n: 9, seed: 4 });
    block(stone, f, Y, m - 2.7, m + 2.7, 17.2, 17.62, 0, 0.1, DARK + 0.3);
    for (const [y0, h] of [[G, 0.22], [8.75, 0.2], [14.3, 0.2]]) block(stone, f, Y, 0, L, y0, y0 + h, 0, 0.1, CARVED + 0.5);
    for (const [y0, y1] of [[-0.6, 3.8], [4.2, 7.5], [8.9, 11.5], [14.5, 18.8]]) glassBehind(batch, f, m - 2.4, m + 2.4, y0, y1, ctx, { deep: 0.48, bay: 4.8, blinds: 0.5 });
    batch.detail(() => { for (const k of [-3.7, 3.7]) batch.extrude(f, [[-0.62, 16.7], [0, 16.85], [0.62, 16.7], [0.6, 15.9], [0.36, 15.2], [0, 14.8], [-0.36, 15.2], [-0.6, 15.9]].map(([t, q]) => [m + k + t, q]), 0, 0.12, '#744538', MAT.smooth); });
    // Raking coping, kneelers, corner rolls and finial.
    for (const k of [-1, 1]) {
      const out = [f.t[0] * k * 0.7, 0.7, f.t[1] * k * 0.7], A = (d, o) => f.at(m + k * (m + 0.3), foot - 0.35 + d + Y, o), B = (d, o) => f.at(m, apex + d + Y, o), v = CARVED + 0.55, N = [f.n[0], 0, f.n[1]];
      stone.poly([A(0.5, -0.75), B(0.5, -0.75), B(0.5, 0.22), A(0.5, 0.22)], out, v); stone.poly([A(-0.05, 0.22), B(-0.05, 0.22), B(0.5, 0.22), A(0.5, 0.22)], N, v); stone.poly([A(-0.05, -0.75), B(-0.05, -0.75), B(0.5, -0.75), A(0.5, -0.75)], N.map((q) => -q), v); stone.poly([A(-0.05, 0), B(-0.05, 0), B(-0.05, 0.22), A(-0.05, 0.22)], [0, -1, 0], v);
      const c = f.at(m + k * (m - 0.05), 0, -0.05), D = (r0, r1, y0, y1) => drumSkin(stone, c[0], c[2], r0, r1, Y + y0, Y + y1, CARVED + 0.35, 14);
      D(0.1, 0.42, 7.9, 8.5); D(0.42, 0.42, 8.5, 15.3); D(0.62, 0.62, 15.1, 16); D(0.62, 0.02, 16, 16.15);
      const r = wall(k < 0 ? -6.9 : 5.4, 12.3, k < 0 ? -6.9 : 5.4, 12.95, k, 0); holedWall(stone, r.f, [[0, g], [r.L, g], [r.L, foot], [0, foot]], [], Y);
    }
    block(stone, f, Y, m - 0.4, m + 0.4, apex + 0.1, apex + 1.1, -0.65, 0.15, CARVED + 0.4); block(stone, f, Y, m - 0.5, m + 0.5, apex + 1.1, apex + 1.4, -0.75, 0.25, CARVED + 0.6);
  }

  // ---- roofs: hips with copper ridge rolls
  const roof = (...pts) => tiles.poly(pts.map((p) => P(...p)), [0, 1, 0]);
  const E = [-16, 15.1, -13.3, 13], yE = TOP + 0.02, A = [-4.3, -0.3, 25.8], B = [2.6, -0.3, 25.8];
  const [nw, ne, se, sw] = [[E[0], E[2], yE], [E[1], E[2], yE], [E[1], E[3], yE], [E[0], E[3], yE]];
  roof(nw, ne, B, A); roof(sw, se, B, A); roof(nw, sw, A); roof(ne, se, B);
  const wy = WTOP + 0.02, wa = [-28.3, 1.45, 19.8], wb = [-8, 1.45, 19.8], w1 = [-37.3, -7.2, wy], w2 = [-37.3, 10.2, wy];
  roof(w1, [-8, -7.2, wy], wb, wa); roof(w2, [-8, 10.2, wy], wb, wa); roof(w1, w2, wa);
  const ea = [30.4, 1.2, 19.8], eb = [7, 1.2, 19.8], ends = [[34.5, 9.7, wy], [39.1, 5.4, wy], [39, -3.6, wy], [35.1, -7.6, wy]];
  roof([7, 9.7, wy], ends[0], ea, eb); roof([7, -7.6, wy], ends[3], ea, eb); for (let i = 0; i < 3; i++) roof(ends[i], ends[i + 1], ea);
  const gr = [-0.75, 13, 21.95], back = [-0.75, 4.5, 21.95]; for (const u of [-7.3, 5.8]) roof([u, 13, 15.5], gr, back, [u, 12.4, 15.5]);
  const roll = (p, q) => pipe(batch, ...[p, q].map(([u, v, y]) => { const [x, z] = at(u, v); return [x, y + 0.05, z]; }), 0.13, '#7d8f86', MAT.paint, 7);
  for (const [p, q] of [[A, B], [nw, A], [sw, A], [ne, B], [se, B], [wa, wb], [w1, wa], [w2, wa], [ea, eb], ...ends.map((e) => [e, ea]), [gr, back]]) roll(p, q);
  const gutter = (list, y) => batch.sweep(cleanRing(list.map(([u, v]) => at(u, v)), true), [[-0.1, -0.5], [0.25, -0.42], [0.34, -0.2], [0.6, -0.12], [0.66, 0.08], [0.4, 0.1]], y, COPPER, MAT.paint);
  gutter([[-15.4, -12.7], [14.5, -12.7], [14.5, 12.4], [-15.4, 12.4]], TOP);
  gutter([[-36.7, -6.6], [-12, -6.6], [-12, 9.6], [-36.7, 9.6]], WTOP); gutter([[10, -7], [34.8, -7], [38.4, -3.3], [38.5, 5.1], [34.2, 9.1], [10, 9.1]], WTOP);
  { // eyebrow dormer over the north front, and the chimney of clustered flues
    const n = wall(-8.2, -9.4, -1.2, -9.4, 0, -1), f = n.f, c = n.L / 2, y = 18.15, rise = (t) => 0.95 * Math.max(0, Math.sin((Math.PI * (t - c + 2.9)) / 5.8)) ** 1.4, arc = Array.from({ length: 13 }, (_, i) => { const t = c - 2.9 + (i * 5.8) / 12; return [t, y + rise(t)]; });
    batch.extrude(f, arc, -0.3, 0.02, '#46403a', MAT.glass);
    for (let i = 0; i < 12; i++) tiles.poly([f.at(arc[i][0], arc[i][1] + Y + 0.03, 0.2), f.at(arc[i + 1][0], arc[i + 1][1] + Y + 0.03, 0.2), f.at(arc[i + 1][0], arc[i + 1][1] + Y + 1.1, -2.6), f.at(arc[i][0], arc[i][1] + Y + 1.1, -2.6)], [0, 1, 0]);
    batch.detail(() => { for (let t = c - 2.4; t < c + 2.5; t += 0.6) batch.slab(f, t - 0.03, t + 0.03, y, y + rise(t), 0, 0.06, VERDIGRIS, MAT.paint); });
    const k = wall(-14.7, -4, -12.3, -4, 0, -1).f; block(stone, k, Y, 0, 2.4, 12, 22.4, -2, 0, DARK + 0.35); block(stone, k, Y, -0.15, 2.55, 22.4, 22.75, -2.15, 0.15, CARVED + 0.3);
    for (const t of [0.35, 1.2, 2.05]) for (const o of [-0.4, -1.6]) { const p = k.at(t, 0, o); drumSkin(stone, p[0], p[2], 0.38, 0.38, Y + 22.7, Y + 24.1, DARK + 0.5, 12); }
    block(stone, k, Y, -0.15, 2.55, 24.1, 24.65, -2.15, 0.15, DARK + 0.2);
  }

  // ---- entrance porches
  for (const [u0, u1, c] of [[-22, -15.2, -18.7], [14.2, 21.5, 17.9]]) {
    const w = wall(u0, -12.2, u1, -12.2, 0, -1), { f, L } = w, t = w.s(c - u0), spring = 4.4, floor = 2.4, top = 9.1, g = earth(f, t, 2);
    holedWall(stone, f, [[0, g - 1], [L, g - 1], [L, top], [0, top]], [roundHead(t, 2.5, g - 0.9, spring, 24)], Y, { deep: 0.4, reveal: CARVED + 0.4 });
    voussoirs(stone, f, Y, t, spring, 2.5, 3.2, -0.1, 0.12, DARK, { n: 19, seed: c });
    let r = 2.5;
    for (let i = 0; i < 3; i++) { // receding orders with their shafts
      const o = -0.36 * (i + 1), q = r - 0.36;
      voussoirs(stone, f, Y, t, spring, q, r + 0.04, o - 0.4, o, CARVED, { n: 17, seed: i + c });
      for (const k of [-1, 1]) { block(stone, f, Y, t + k * (q + 0.2) - 0.2, t + k * (q + 0.2) + 0.2, g - 0.9, 2.2, o - 0.4, o, CARVED + 0.5); colonnette(stone, f, Y, t + k * (q + 0.16), 2.2, spring, o - 0.17, 0.13, CARVED + 0.55); }
      r = q;
    }
    holedWall(stone, f, [[t - 3, g - 0.9], [t + 3, g - 0.9], [t + 3, 8], [t - 3, 8]], [roundHead(t, r, floor - 0.5, spring, 20)], Y, { deep: 2.6, reveal: CARVED + 0.2, o: -1.3 });
    batch.slab(f, t - 2, t + 2, floor - 0.6, 6.2, -4.1, -3.9, '#241a16', MAT.paint);
    batch.detail(() => {
      doorLeaves(batch, f, t, floor, 2.1, 3, -3.85, '#4a2c1e', { transom: 0.7 }); batch.slab(f, t - 0.22, t + 0.22, 5.1, 5.45, -2.9, -2.5, '#e8d2a4', MAT.lamp);
      addSteps(batch, f, t, 4.2, floor, -3.9, 3.1, '#94795a', { cheeks: false });
    });
    for (const k of [-1, 1]) block(stone, f, Y, t + k * 2.35 - 0.28, t + k * 2.35 + 0.28, g - 0.8, Math.max(1, g + 0.9), -0.2, 3.2, BLOCKS); // cheek walls
    block(stone, f, Y, -0.1, L + 0.1, top, top + 0.35, -0.6, 0.12, CARVED + 0.45);
    for (const [u, k] of [[u0, -1], [u1, 1]]) { const e = wall(u, -12.2, u, -6, k, 0); holedWall(stone, e.f, [[0, g - 1], [e.L, g - 1], [e.L, top], [0, top]], [], Y); block(stone, e.f, Y, -0.1, e.L, top, top + 0.35, -0.6, 0.1, CARVED + 0.45); }
    batch.quad(...[[u0, -12.2], [u1, -12.2], [u1, -6], [u0, -6]].map(([u, v]) => { const [x, z] = at(u, v); return [x, top, z]; }), '#6f6a62', MAT.gravel);
  }

  { // ---- turret
    const [x, z] = at(10.6, -12), R = 3.6, D = (r0, r1, y0, y1, kind) => drumSkin(stone, x, z, r0, r1, Y + y0, Y + y1, kind, 48);
    D(3.85, R, -2, 0.6, WALL); D(R, R, 0.6, 12.2, WALL); D(R + 0.1, R + 0.1, G, G + 0.22, CARVED + 0.5); D(R + 0.12, R + 0.12, 11.1, 11.4, CARVED + 0.4); D(R + 0.12, R, 11.4, 11.5, CARVED + 0.4);
    D(R, R + 0.14, 11.9, 12.1, CARVED + 0.4); D(R + 0.14, R - 0.1, 12.1, 12.25, CARVED + 0.4); D(R - 0.12, R - 0.12, 12.2, 14.3, WALL); D(R - 0.12, R + 0.16, 14.2, 14.35, CARVED + 0.3); D(R + 0.16, R + 0.16, 14.35, 14.65, CARVED + 0.3); D(R + 0.16, R + 0.04, 14.65, 14.8, CARVED + 0.3); D(R + 0.04, R + 0.04, 14.8, 17.7, CHEQUER);
    const facing = Math.atan2(-C, S), heads = [-1.5, -0.62, 0.75, 1.5]; // outward angle of the north front; belfry windows
    const slot = (a, w, y0, y1, rows, arch = false) => { // proud surround, so the pane reads as set back
      const nx = Math.cos(a), nz = Math.sin(a), q = Math.sqrt(R * R - (w * w) / 4), f = wallFrame([x + nx * q + (nz * w) / 2, z + nz * q - (nx * w) / 2], [x + nx * q - (nz * w) / 2, z + nz * q + (nx * w) / 2], [nx, nz]), o = 0.17, m = w / 2;
      batch.extrude(f, arch ? roundHead(m, m, y0, y1 - m) : pane(m, w, y0, y1), -0.1, 0.03, '#3b464c', MAT.glass);
      for (const k of [[-0.26, 0], [w, w + 0.26]]) block(stone, f, Y, ...k, y0, arch ? y1 - m : y1, -0.3, o, PALE + 0.4);
      block(stone, f, Y, -0.36, w + 0.36, y0 - 0.26, y0, -0.3, o + 0.06, CARVED + 0.4);
      if (arch) voussoirs(stone, f, Y, m, y1 - m, m, m + 1.25, -0.4, o + 0.03, DARK, { n: 9, seed: a }); else block(stone, f, Y, -0.36, w + 0.36, y1, y1 + 0.36, -0.3, o + 0.04, DARK + 0.3);
      for (let i = 1; i < rows; i++) block(stone, f, Y, 0, w, y0 + ((y1 - y0) * i) / rows - 0.1, y0 + ((y1 - y0) * i) / rows + 0.1, -0.1, o - 0.03, PALE + 0.5);
      batch.detail(() => batch.slab(f, m - 0.025, m + 0.025, y0, y1 - (arch ? 0.1 : 0), 0, 0.07, FRAME, MAT.paint));
    };
    for (const a of [-0.62, 0.75]) { slot(facing + a, 0.85, 4.7, 8.5, 1); slot(facing + a, 0.85, 9, 10.7, 2); }
    for (const a of heads) slot(facing + a, 0.8, 12.45, 14.6, 1, true);
    for (let i = 0; i < 40; i++) { const a = facing - Math.PI + (i / 40) * Math.PI * 2; if (Math.min(...heads.map((k) => Math.abs(a - facing - k))) > 0.2) drumSkin(stone, x + Math.cos(a) * (R - 0.02), z + Math.sin(a) * (R - 0.02), 0.15, 0.14, Y + 12.2, Y + 14.25, SMOOTH + (0.3 + ((i * 7) % 5) * 0.08), 8); }
    batch.detail(() => { for (let i = -1; i <= 1; i++) for (let j = 0; j < 6; j++) { // pigeonhole vents
      const a = facing + 0.1 + i * 0.13, [p, q] = [Math.cos(a), Math.sin(a)], f = wallFrame([x + p * R + q * 0.14, z + q * R - p * 0.14], [x + p * R - q * 0.14, z + q * R + p * 0.14], [p, q]); batch.slab(f, 0, 0.28, 1.2 + j * 0.42, 1.48 + j * 0.42, -0.1, 0.02, '#191412', MAT.paint);
    } });
    const ring = Array.from({ length: 40 }, (_, i) => [x + Math.cos((i / 40) * 6.2832) * (R + 0.04), z + Math.sin((i / 40) * 6.2832) * (R + 0.04)]);
    batch.sweep(cleanRing(ring, true), [[-0.1, -0.45], [0.2, -0.38], [0.28, -0.18], [0.52, -0.1], [0.56, 0.08], [0.2, 0.1]], 18, COPPER, MAT.paint);
    bell(tiles, x, z, [[4.1, 18.02], [3.86, 18.75], [3.55, 19.6], [3.15, 20.5], [2.6, 21.35], [1.95, 22.05], [1.2, 22.6], [0.5, 22.9], [0.22, 23]].map(([r, y]) => [r, y + Y]), 0, 48);
    batch.cylinder(x, 22.9, z, 0.32, 0.14, 0.45, VERDIGRIS, 12, MAT.paint); batch.add(new THREE.SphereGeometry(0.2, 10, 8).translate(x, 23.5, z), VERDIGRIS, MAT.paint);
  }

  { // ---- inscription between two shields
    const f = north.f, m = north.s(10.6); block(stone, f, Y, m - 3.8, m + 3.8, 7.5, 8.6, 0, 0.11, CARVED + 0.5); sign(group, f, m, Y + 8.05, 0.125, 6.2, 'PILLSBURY · HALL', '#3a211b', { font: '600 100px Cinzel, Georgia, serif', metalness: 0 });
    batch.detail(() => { for (const k of [-4.5, 4.5]) batch.extrude(f, [[-0.55, 8.8], [0.55, 8.8], [0.52, 7.9], [0, 7.1], [-0.52, 7.9]].map(([t, y]) => [m + k + t, y]), 0, 0.14, '#6b3f33', MAT.smooth); });
  }

  group.add(stone.mesh(rockMaterial({ pale: 'vec3(0.37, 0.225, 0.12)', pale2: 'vec3(0.30, 0.165, 0.09)', dark: 'vec3(0.16, 0.068, 0.047)', dark2: 'vec3(0.125, 0.06, 0.05)', low: 4.4, high: 7.4 })), tiles.mesh(tileMaterial(0x8a3f2c)));
}
