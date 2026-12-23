import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { MAT } from './facades.js';
import { addLevel, capSurface, cleanRing, doorLeaves, pipe, shade, wallFrame } from './buildings.js';
import { Skin, steelMaterial } from './lm_kit.js';

// Frank Gehry's Weisman Art Museum. Roof outlines and heights are LiDAR; the river front is traced from
// a photograph taken on the Washington Avenue Bridge whose camera was solved against that LiDAR, so
// every corner is given as [photo x, photo y, world x] and lands where it does in the picture.

const EYE = [-482.05, 1.376, 175.794], YAW = -1.70786, PITCH = 0.01315, F = 2056.48, CX = 640, CY = 450.9;
const fwd = [-Math.sin(YAW) * Math.cos(PITCH), Math.sin(PITCH), -Math.cos(YAW) * Math.cos(PITCH)], right = [Math.cos(YAW), 0, -Math.sin(YAW)];
const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
/** Photo pixel → scene point on the plane x = X. */
const P = ([u, v, X]) => {
  const d = [0, 1, 2].map((i) => F * fwd[i] + (u - CX) * right[i] + (CY - v) * up[i]), t = (X - EYE[0]) / d[0];
  return EYE.map((e, i) => e + d[i] * t);
};
const rows = (...r) => r.map((line) => line.map(P));
/** Vertical wall over a plan line; heights may be numbers or one per point. */
const wall = (plan, y1, y0, foot = plan) => [plan.map(([x, z], i) => [x, y1[i] ?? y1, z]), foot.map(([x, z], i) => [x, y0[i] ?? y0, z])];

export function weisman(batch, b, ctx, group) {
  const S = new Skin(), by = batch.y, L = (p) => [p[0], p[1] - by, p[2]];
  const WOOD = '#8a5230', BRONZE = '#3a3530', CONC = '#8f8b82';
  const glaze = (windows, { cols = 2, bars = 2, frame = BRONZE, deep = 0.3 } = {}) => {
    for (const { corners: c, n } of windows) {
      const q = c.map((p) => p.map((v, i) => v - n[i] * deep)), mix = (a, e, t) => a.map((v, i) => v + (e[i] - v) * t);
      for (let k = 0; k < 4; k++) S.poly([c[k], c[(k + 1) % 4], q[(k + 1) % 4], q[k]], [0, 1, 2].map((i) => (c[0][i] + c[2][i]) / 2 - c[k][i]));
      batch.quad(...q.map(L), '#2f3a41', MAT.glass, n);
      batch.detail(() => {
        const bar = (a, e) => pipe(batch, L(a), L(e), 0.035, frame, MAT.paint, 4);
        for (let k = 0; k <= cols; k++) bar(mix(q[0], q[1], k / cols), mix(q[3], q[2], k / cols));
        for (let k = 0; k <= bars; k++) bar(mix(q[0], q[3], k / bars), mix(q[1], q[2], k / bars));
      });
    }
  };
  const roof = (plan, y, hex = '#8f8d88') => capSurface(batch, cleanRing(plan, true), [], y - by, hex, MAT.gravel);
  const flat = (pts, out) => S.poly(pts, out);

  // ---- brick galleries on the campus side: LiDAR outlines and roof heights
  const brick = { ...ctx, spec: { ...ctx.spec, wall: '#70402f', trim: '#a9acac', trimMat: MAT.metal, cornice: 'coping', pattern: 'plain', ground: undefined } };
  const level = (footprint, y, from = by, spec = brick) => addLevel(batch, { footprint, height: y - by, color: '#a09c94' }, from - by, [], spec, {});
  level([[-385, 184.6], [-371.5, 184.6], [-371.5, 205.7], [-385, 205.7]], 9.6);
  level([[-371.6, 184.6], [-333.2, 184.6], [-333.2, 182], [-320.4, 182], [-320.4, 192.4], [-325.5, 192.6], [-325, 204], [-333, 212], [-342.5, 205.7], [-371.6, 205.7]], 7.4);
  level([[-385, 174.4], [-333.4, 174.4], [-333.4, 184.7], [-385, 184.7]], 10.2);
  const metal = { ...ctx, spec: { ...brick.spec, wall: '#b3b6b6', mat: MAT.seam } }; // roof lanterns and clerestories
  level([[-385, 181.7], [-347, 181.7], [-347, 193.2], [-355, 193.2], [-355, 190.3], [-362.3, 190.3], [-362.3, 187.3], [-368, 187.3], [-368, 184.7], [-385, 184.7]], 12.3, 7, metal);
  level([[-355.5, 178], [-348.8, 178], [-348.8, 181.8], [-355.5, 181.8]], 12.3, 9.6, metal);
  level([[-368, 196.1], [-355.7, 196.1], [-355.7, 201], [-357.6, 201], [-357.6, 204.3], [-368, 204.3]], 11, 6.6, metal);
  level([[-347.6, 197.6], [-344.6, 197.6], [-344.6, 196], [-337.6, 196], [-337.6, 204.3], [-344.6, 204.3], [-344.6, 202.8], [-347.6, 202.8]], 11.1, 6.6, metal);
  // Turned gallery boxes towards East River Road, two brick and one steel.
  level([[-341.4, 205], [-347.4, 209.5], [-341.2, 218.6], [-332.6, 212.4]], 7);
  level([[-325.4, 192.6], [-313.8, 199], [-319.4, 208.6], [-326, 203.6]], 7.2);
  level([[-332.8, 212.4], [-330.6, 216.6], [-321, 211.6], [-325.4, 203.4]], 6.6);
  for (const [p, y] of [[[[-328, 197], [-320.4, 197], [-320.4, 204.6], [-328, 204.6]], 12.1], [[[-331, 205], [-327.5, 204.6], [-322.6, 209], [-328.6, 212.4]], 11.4], [[[-344.6, 211.4], [-340.6, 210], [-337.2, 214.6], [-341, 217.2]], 9.4]]) {
    const ring = cleanRing(p, true);
    ring.forEach((a, i) => { const c = ring[(i + 1) % ring.length]; S.sheet(wall([a, c], y, 5.8), { out: [c[1] - a[1], 0, a[0] - c[0]], lip: 0 }); });
    roof(p, y - 0.02, '#b9bcbc');
  }
  // Openings in the brick: office windows, gallery slots, the loading dock and service doors.
  const openings = (a, e, out, list) => {
    const l = Math.hypot(e[0] - a[0], e[1] - a[1]); let n = [(e[1] - a[1]) / l, -(e[0] - a[0]) / l];
    const f = n[0] * out[0] + n[1] * out[1] > 0 ? wallFrame(a, e, n) : wallFrame(e, a, [-n[0], -n[1]]);
    for (const [t, y, w, h, kind] of list) {
      const c = t * l, v = y - by;
      if (kind === 'door') { batch.slab(f, c - w / 2, c + w / 2, v, v + h, 0, 0.06, '#77797a', MAT.seam); batch.slab(f, c - w / 2 - 0.12, c + w / 2 + 0.12, v + h, v + h + 0.16, 0, 0.12, '#55524c', MAT.paint); continue; }
      batch.slab(f, c - w / 2, c + w / 2, v, v + h, 0, 0.03, '#2f3a41', MAT.glass);
      batch.detail(() => {
        for (const k of [-w / 2, w / 2]) batch.slab(f, c + k - 0.05, c + k + 0.05, v - 0.05, v + h + 0.05, 0, 0.11, BRONZE, MAT.paint);
        for (let k = 1; k < Math.round(w / 1.2); k++) batch.slab(f, c - w / 2 + (k * w) / Math.round(w / 1.2) - 0.025, c - w / 2 + (k * w) / Math.round(w / 1.2) + 0.025, v, v + h, 0, 0.08, BRONZE, MAT.paint);
        for (const k of [0, h]) batch.slab(f, c - w / 2, c + w / 2, v + k - 0.05, v + k + 0.05, 0, 0.13, BRONZE, MAT.paint);
      });
    }
    return f;
  };
  openings([-320.4, 182], [-320.4, 192.4], [1, 0], [[0.28, 0.6, 2.4, 1.9], [0.7, 0.6, 2.4, 1.9], [0.3, -3.4, 2.2, 2.4], [0.72, -3.4, 2.2, 2.4]]);
  openings([-333.2, 182], [-320.4, 182], [0, -1], [[0.35, 0.4, 5.6, 2.2], [0.8, -0.95, 1.9, 2.4, 'door']]);
  openings([-325.4, 192.6], [-313.8, 199], [0.4, -0.9], [[0.55, 1.2, 3.4, 2.2]]);
  openings([-313.8, 199], [-319.4, 208.6], [0.86, 0.5], [[0.5, -5.6, 4.2, 3.6, 'door']]);
  openings([-321, 211.6], [-330.6, 216.6], [0.45, 0.9], [[0.5, -6.4, 4.4, 3.8, 'door']]);
  openings([-341.2, 218.6], [-332.6, 212.4], [0.6, 0.8], [[0.5, 1.2, 4.6, 2.2]]);
  openings([-371.6, 205.7], [-342.5, 205.7], [0, 1], [[0.62, -9.2, 2.2, 2.3, 'door'], [0.78, -5.4, 5.4, 1.5]]);

  // ---- steel river block: base, corner and the plain walls the volumes stand against
  const base = (x, z) => groundAt(x, z) - 0.8;
  const K = [[-400.2, 206.4], [-400.2, 212.4], [-393, 210.9], [-393, 205.6]];
  S.sheet(rows([[1048, 371, -400.2], [1228, 370, -399.9]], [[1048, 700, -400.2], [1228, 700, -399.9]]), { lip: 0 });
  S.sheet(wall([[-399.9, 212.3], [-393, 210.9], [-393, 205.7]], 5.05, [-8.7, -8.7, -8.7]), { out: [0.3, 0, 1], lip: 0 });
  roof(K, 4.9, '#b5b4ae');
  // The mirror-like plinth, notched for the tail of the big cone.
  const plinth = (a, e, ya, ye, k = 1) => { // split into short pieces so its foot follows the lawn
    const n = Math.max(1, Math.round(Math.hypot(e[0] - a[0], e[1] - a[1]) / 2.5)), pt = (t) => [a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t], T = Array.from({ length: n + 1 }, (_, i) => pt(i / n));
    S.sheet([T.map(([x, z], i) => [x, ya + ((ye - ya) * i) / n, z]), T.map(([x, z]) => [x, base(x, z), z])], { out: [e[1] - a[1] > 0 ? -1 : 1, 0, a[0] - e[0]], lip: 0.3, k });
  };
  const z0 = P([580, 712, -400.2])[2], z1 = P([801, 712, -400.2])[2], z2 = P([878, 712, -400.2])[2], z3 = P([935, 690, -400.2])[2];
  plinth([-400.2, z0], [-400.2, z1], -9.2, -8.95);
  S.sheet([[[-400.15, -11.2, z1 - 0.1], [-400.15, -11.2, z2 + 0.3]], [[-400.15, base(-401, z1), z1 - 0.1], [-400.15, base(-401, z2), z2 + 0.3]]], { lip: 0, k: 1 });
  plinth([-400.2, z2], [-400.2, z3], -8.95, -8.8);
  plinth([-400.25, z3], [-400, 212.4], -7.85, -7.85);
  plinth([-400, 212.4], [-393, 210.9], -7.85, -7.85);
  plinth([-393, 210.9], [-391.4, 208], -7.85, -7.6);
  plinth([-393.4, z0 - 0.4], [-400.2, z0], -9.2, -9.2);
  roof([[-400, z0], [-393, z0 - 0.4], [-393, 206], [-400, 206]], -9, '#a7a69f');

  // Steel behind every gap between the volumes, so no brick shows from the river.
  S.sheet(wall([[-385.15, 174.2], [-385.15, 206.2]], 9, -9.3), { lip: 0 });
  S.sheet(wall([[-394, 188], [-394, 206]], 4, -12.5), { lip: 0 });
  S.sheet(wall([[-393.2, 205.9], [-385, 205.9]], 9, -12.5), { out: [0, 0, 1], lip: 0 });
  // Stepped wall behind the volumes: upper storey with its square windows, 12-13 m up.
  glaze(S.sheet(rows([[800, 203, -392.4], [880, 200, -394.4]], [[800, 720, -392.6], [880, 720, -394.4]]), { lip: 0, holes: [[0.31, 0.67, 0.155, 0.283]] }));
  glaze(S.sheet(rows([[880, 200, -394.4], [925, 207, -393.1]], [[880, 720, -394.4], [940, 720, -393.1]]), { lip: 0, holes: [[0.26, 0.68, 0.158, 0.29]] }));
  S.sheet(rows([[923, 206, -393.1], [1042, 190, -393.4]], [[923, 380, -393.1], [1042, 380, -393.4]]), { lip: 0 });
  glaze(S.sheet(rows([[900, 372, -393.8], [940, 372, -393.6]], [[900, 500, -393.8], [940, 500, -393.6]]), { lip: 0, holes: [[0.13, 0.86, 0.18, 0.88]] }));
  S.sheet(rows([[876, 320, -395], [902, 322, -394.9]], [[876, 400, -395.2], [903, 400, -395.2]], [[884, 489, -396.1], [905, 489, -396]]), { lip: 0.6 });
  S.sheet(wall([[-393.4, 206.3], [-385, 206.3]], 12.9, 8.6), { out: [0, 0, 1], lip: 0 });
  S.sheet(wall([[-385, 206.3], [-385, 184.6]], 12.9, 9), { out: [1, 0, 0], lip: 0 });
  roof([[-393.8, 184.7], [-385.1, 184.7], [-385.1, 206.2], [-393.2, 206.2], [-393, 200.9], [-394.2, 199], [-392.4, 196.4]], 12.15);

  // Upper drum at the south corner.
  const dr = [[-392.6, 200.9], [-395.4, 201.8], [-397.3, 203.4], [-397.2, 205.4], [-396.3, 207.2]];
  S.sheet(wall(dr, [10.2, 10.15, 10.1, 10.05, 10], 4.7), { su: true, nu: 5 });
  glaze(S.sheet(wall([[-396.3, 207.2], [-394.6, 209.1]], [10, 9.8], 4.7), { lip: 0.2, out: [-0.7, 0, 0.7], holes: [[0.2, 0.85, 0.3, 0.78]] }));
  S.sheet(wall([[-394.6, 209.1], [-384, 207.8]], [9.8, 8.9], [4.7, 3]), { out: [0, 0, 1] });
  S.sheet(wall([[-384, 207.8], [-384, 205.7]], 8.9, 3), { out: [1, 0, 0], lip: 0 });
  roof([...dr, [-394.6, 209.1], [-384, 207.8], [-384, 205.8], [-392.6, 205.8]], 9.75, '#b5b4ae');
  // South side: a long steel box under it, then a tapering fin down the brick.
  S.sheet(wall([[-393, 208.1], [-377.4, 208.4], [-377.4, 205.6]], 3, -1.7), { out: [0.3, 0, 1], lip: 0.4 });
  S.sheet(wall([[-393, 209], [-388.6, 206.8]], [-1.7, -1.7], [base(-392, 209), base(-390, 208)], [[-393, 210.6], [-390.6, 207.6]]), { out: [0.5, 0, 0.8] });
  roof([[-393, 205.7], [-393, 208.1], [-377.4, 208.4], [-377.4, 205.7]], 2.95, '#b5b4ae');

  // The great wave: recessed beside the window, swelling out to the corner; slit windows in the gap behind its edge.
  S.sheet(rows([[930, 375, -394.2], [962, 370, -394.9], [1005, 367, -398.2], [1050, 366, -400.4], [1095, 368, -400.9], [1134, 371, -400.7]],
    [[918, 530, -394.6], [962, 530, -395.4], [1008, 530, -398.9], [1054, 530, -401], [1104, 530, -401.4], [1147, 530, -401.1]],
    [[912, 682, -395], [962, 683, -396], [1012, 684, -399.6], [1060, 685, -401.6], [1112, 686, -401.8], [1159, 685, -401.4]]), { su: true, sv: true, nu: 6, nv: 4, lip: 1.1 });
  flat([[-400.1, 5, 206], [-394, 5, 200.6], [-392.6, 5, 206]], [0, 1, 0]);
  const slit = (a, c, X) => { const q = [a, [a[0] + 15, a[1], X], [c[0] + 15, c[1], X], c].map(([u, v]) => P([u, v, X])); glaze([{ corners: q, n: [-1, 0, 0] }], { cols: 1, bars: 2, deep: -0.03 }); };
  slit([1134, 417], [1141, 487], -400.24); slit([1152, 583], [1160, 655], -400.26);

  // Tower: LiDAR plan at 16-17 m, a diagonal sheet to the east and a thin crown at 19.2 m.
  const T = [[-393, 184.5, 17.4], [-393.3, 188.4, 16.8], [-391.4, 188.7, 16.8], [-391.4, 192.4, 16.2], [-392.4, 196.6, 15.6], [-390.2, 197, 16.4], [-389.9, 191.7, 16.9], [-385.2, 191.6, 14.6], [-390, 187.2, 17], [-389.8, 184.5, 17.5]];
  T.forEach((a, i) => { const c = T[(i + 1) % T.length]; S.sheet(wall([a, c], [a[2], c[2]], 11.5), { out: [a[1] - c[1], 0, c[0] - a[0]].map((v) => -v), lip: 0 }); });
  capSurface(batch, cleanRing(T.map(([x, z]) => [x, z]), true), [], 15.9 - by, '#a7a69f', MAT.metal);
  const top = [[-391.7, 186.9], [-391.6, 191.9], [-390.2, 191.9], [-390.2, 186.9]];
  top.forEach((a, i) => { const c = top[(i + 1) % 4]; S.sheet(wall([a, c], 19.2, 14), { out: [(a[0] + c[0]) / 2 + 391, 0, (a[1] + c[1]) / 2 - 189.4], lip: 0 }); });
  flat(top.map(([x, z]) => [x, 19.2, z]), [0, 1, 0]);
  S.sheet(rows([[566, 84, -393.6], [655, 91, -393.2]], [[566, 215, -393.8], [636, 215, -393.8]]), { lip: 0.5 });
  S.sheet(rows([[682, 115, -392.6], [757, 112, -392.4]], [[682, 250, -392.8], [762, 400, -392.8]]), { lip: 0.5 });
  S.sheet(rows([[806, 118, -392.2], [831, 131, -390.4]], [[806, 215, -392.2], [820, 215, -391.4]]), { lip: 0.5 });
  // Hanging half-cylinder with one window, open underneath.
  glaze(S.sheet(rows([[756, 92, -391.6], [759, 92, -393.6], [775, 95, -395], [796, 103, -395], [809, 114, -393.6], [811, 122, -391.6]],
    [[756, 240, -391.8], [759, 240, -394], [777, 240, -395.5], [801, 240, -395.5], [816, 240, -394.1], [820, 240, -391.8]],
    [[757, 384, -392], [760, 388, -394.4], [780, 391, -396], [805, 391, -396], [822, 386, -394.5], [827, 376, -392]]), { su: true, nu: 5, holes: [[0.5, 0.75, 0.61, 0.835]], lip: 0.25 }));
  batch.tri(...[[757, 386, -391.4], [780, 390, -395.9], [826, 380, -391.4]].map(P).map(L), '#4b4a48', MAT.metal, [0, -1, 0]);
  batch.tri(...[[826, 380, -391.4], [780, 390, -395.9], [806, 390, -395.9]].map(P).map(L), '#4b4a48', MAT.metal, [0, -1, 0]);
  // Balcony and glass in the shadow below it.
  glaze([{ corners: [[762, 393, -393.4], [800, 393, -393.4], [800, 484, -393.4], [762, 484, -393.4]].map(P), n: [-1, 0, 0] }], { cols: 2, bars: 1, deep: 0 });

  // Wall between the curl and the blade, two windows.
  glaze(S.sheet(rows([[610, 192, -394.4], [716, 197, -393.9]], [[640, 500, -394.6], [778, 500, -393.9]]), { lip: 0.2, holes: [[0.24, 0.44, 0.26, 0.49]] }));
  glaze(S.sheet(rows([[640, 372, -394.9], [690, 372, -394.6]], [[656, 500, -395.2], [690, 500, -394.8]]), { lip: 0.2, holes: [[0.2, 0.72, 0.12, 0.84]] }));
  // The blade: a tall folded prow that ends in a point.
  S.sheet(rows([[713, 196, -394], [716, 198, -394.1]], [[712, 350, -396.4], [752, 350, -394.9]], [[700, 516, -398.2], [776, 496, -395.6]], [[706, 519, -398.2], [768, 543, -397.2]]), { lip: 0.2 });
  S.sheet(rows([[713, 196, -393.8], [713, 196, -394]], [[688, 350, -394.4], [712, 350, -396.4]], [[672, 490, -394.6], [700, 516, -398.2]]), { lip: 0, out: [-0.4, 0, -1] });
  batch.tri(...[[672, 490, -394.6], [700, 516, -398.2], [768, 543, -397.2]].map(P).map(L), '#55534f', MAT.metal, [0, -1, 0]);
  batch.tri(...[[672, 490, -394.6], [776, 496, -395.4], [768, 543, -397.2]].map(P).map(L), '#55534f', MAT.metal, [0, -1, 0]);

  // The curl: a ribbon rolling over at the top and tapering to a point.
  S.sheet(rows([[588, 153, -391.6], [637, 143, -391.2]], [[566, 154, -393.4], [628, 146, -393.6]], [[553, 170, -394.6], [616, 160, -395.3]], [[549, 212, -395.2], [609, 205, -396.1]], [[555, 270, -395], [613, 262, -396]], [[576, 325, -394.9], [622, 312, -395.6]], [[626, 360, -395], [633, 362, -395.2]]), { sv: true, nv: 4, lip: 0.3 });
  S.sheet(rows([[637, 143, -391.2], [638, 150, -391]], [[616, 160, -395.3], [640, 200, -393.8]], [[609, 205, -396.1], [640, 250, -394.2]], [[613, 262, -396], [640, 300, -394.4]], [[632, 361, -395.2], [641, 361, -394.6]]), { lip: 0, out: [-0.4, 0, 1] });

  // North drums. The first is cut off flat on its south side.
  const A = [[-386.4, 174.1], [-389.2, 174.4], [-391.1, 175.7], [-391.8, 177.9]];
  S.sheet([A.map(([x, z]) => [x, 10.25, z]), A.map(([x, z]) => [x - 0.25, -2, z - 0.15])], { su: true, nu: 6, out: [-0.7, 0, -0.7] });
  S.sheet([[[-391.8, 10.25, 177.9], [-385.8, 9.2, 182.2]], [[-392, -2, 177.9], [-385.8, -2, 182.2]]], { out: [-0.6, 0, 0.8] });
  flat([...A.map(([x, z]) => [x, 9.7, z]), [-385.8, 9, 182.2]], [0, 1, 0]);
  batch.quad(...[[-386.4, -2, 174], [-391.4, -2, 175.6], [-392, -2, 177.9], [-385.8, -2, 182.2]].map(L), '#4b4a48', MAT.metal, [0, -1, 0]);
  const A2 = [[-386.9, 174.2], [-386.6, 180.4], [-379, 180.6], [-379, 174.2]];
  A2.forEach((a, i) => { const c = A2[(i + 1) % 4]; S.sheet(wall([a, c], [[13.9, 13.7], [13.7, 13.5], [13.5, 13.2], [13.2, 13.9]][i], i === 3 ? 9 : 8), { out: [(a[0] + c[0]) / 2 + 383, 0, (a[1] + c[1]) / 2 - 177.4], lip: 0.3 }); });
  roof(A2, 13.3, '#a7a69f');
  glaze([{ corners: [[-386, 11.6, 181.2], [-386, 11.6, 184.4], [-386, 6.8, 184.4], [-386, 6.8, 181.2]], n: [-1, 0, 0] }], { cols: 2, bars: 2, deep: 0 });
  S.sheet(wall([[-386, 180.4], [-386, 185]], 12.2, 5), { lip: 0 });

  // Second drum, with the big studio window and its projecting leaf.
  const B = [[-390.8, 178.2], [-393.6, 178.6], [-395.6, 180.3], [-396, 182.6], [-395.3, 184.6], [-393.4, 186]];
  glaze(S.sheet([B.map(([x, z], i) => [x, 6.6 - i * 0.05, z]), B.map(([x, z], i) => [x, -2.1 - i * 0.05, z])], { su: true, nu: 5, holes: [[0.36, 0.72, 0.31, 0.73]], out: [-1, 0, 0] }), { cols: 3, bars: 3, frame: '#7a5a3c' });
  flat(B.map(([x, z]) => [x, 5.4, z]), [0, 1, 0]);
  S.poly(B.map(([x, z], i) => [x, -2.1 - i * 0.05, z]), [0, -1, 0]);
  S.sheet([[[-395.2, 4.2, 179.4], [-397.2, 4.2, 180.5]], [[-395.2, -0.2, 179.4], [-396.4, 0.6, 180.1]]], { out: [-0.4, 0, -1], lip: 0.12 });
  // Its underside tapers down over the garage door.
  S.sheet(rows([[428, 532, -391.4], [545, 534, -394.4]], [[500, 690, -393.6], [575, 694, -396.4]]), { lip: 0.4, k: 1 });
  S.sheet(rows([[540, 534, -394.4], [690, 480, -394]], [[570, 694, -396.4], [692, 697, -396.6]]), { lip: 0.4, k: 1 });
  S.sheet(rows([[428, 532, -391.4], [445, 532, -388]], [[500, 690, -393.6], [470, 640, -388]]), { lip: 0, out: [0, 0, -1] });
  batch.quad(...[[425, 652, -386], [500, 690, -393.6], [692, 697, -396.6], [692, 697, -386]].map(P).map(L), '#4b4a48', MAT.metal, [0, -1, 0]);

  // Three skirts: the bright cone, the great cone with its tail, and the scoop.
  S.sheet(rows([[569, 364, -393.8], [585, 361, -395.8], [612, 361, -396.6], [637, 365, -395.4]], [[548, 500, -394.6], [568, 502, -397.4], [612, 500, -398.6], [662, 492, -396.8]], [[523, 643, -395], [556, 655, -398.9], [615, 652, -400.4], [681, 629, -398.4]]), { su: true, sv: true, nu: 6, nv: 3 });
  S.sheet(rows([[637, 365, -395.4], [644, 368, -394]], [[681, 629, -398.4], [692, 640, -394.6]]), { lip: 0, out: [0, 0, 1] });
  batch.quad(...[[523, 643, -395], [556, 652, -398.6], [615, 649, -400.1], [681, 629, -398.4]].map(P).map(L), '#4b4a48', MAT.metal, [0, -1, 0]);
  const cone = [[[694, 487, -394.8], [730, 487, -397], [780, 487, -397.8], [822, 487, -397.2], [842, 489, -395.6]], [[690, 600, -395.6], [734, 602, -399.3], [786, 604, -400.6], [846, 604, -400], [882, 603, -397.4]], [[688, 692, -396.4], [735, 699, -401], [798, 704, -402.6], [868, 706, -402.2], [916, 703, -399.6]]];
  S.sheet(rows(...cone), { su: true, sv: true, nu: 6, nv: 4, lip: 0.6 });
  S.sheet(rows([[842, 489, -395.6], [850, 489, -393.4]], [[916, 703, -399.6], [916, 703, -393.4]]), { lip: 0, out: [0, 0, 1] });
  flat([[694, 487, -394.8], [730, 487, -397], [780, 487, -397.8], [822, 487, -397.2], [842, 489, -395.6]].map(P), [0, 1, 0]);
  S.sheet(rows([[799, 700, -402.5], [862, 702, -402.4]], [[801, 766, -402.6], [878, 768, -402.5]]), { lip: 2.4 });
  const roll = [[884, 487, -394.6], [893, 512, -395.8], [905, 536, -397.2], [919, 562, -398.9], [929, 588, -400.2], [932, 612, -400.8], [928, 640, -400.4], [918, 664, -399], [904, 682, -396.8]];
  S.sheet(rows(...roll.map(([u, v, x], i) => [[u, v, x], [1006 + i, v, x]])), { sv: true, nv: 3, lip: 0 });
  flat([...roll, [890, 682, -394.2]].map(P), [-0.2, 0, -1]);

  // ---- bridge plaza: hanging steel parapet, entrance front, vestibule and canopies
  const pz = -1.02;
  S.sheet([[[-385.6, 0.25, 160.2], [-386.1, 0.25, 166.2], [-386.4, 0.25, 167.4], [-386.6, 0.25, 174.2]], [[-386, -3.4, 160.2], [-387.4, -5.2, 166.2], [-387.7, -5.4, 167.4], [-389.6, -6.9, 174.4]], [[-386.2, -4.2, 160.2], [-388, -5.9, 166.2], [-388.4, -6.1, 167.4], [-391.4, -7.9, 176.4]]], { lip: 0.35 });
  S.sheet(wall([[-385.2, 174.2], [-385.2, 160.2]], 0.25, pz), { out: [1, 0, 0], lip: 0 });
  flat([[-385.6, 0.26, 160.2], [-386.6, 0.26, 174.2], [-385.2, 0.26, 174.2], [-385.2, 0.26, 160.2]], [0, 1, 0]);
  const front = S.sheet([[[-386.6, 13.7, 174.15], [-380, 12.9, 174.15], [-379.9, 10.6, 174.15], [-366, 10, 174.15]], [[-386.6, pz - 0.2, 174.15], [-380, pz - 0.2, 174.15], [-379.9, pz - 0.2, 174.15], [-366, pz - 0.2, 174.15]]], { out: [0, 0, -1], lip: 0, holes: [[0.46, 0.54, 0.42, 0.56], [0.8, 0.88, 0.71, 0.96], [0.9, 0.98, 0.71, 0.96]] });
  glaze(front, { cols: 1, bars: 2, frame: WOOD, deep: 0.2 });
  const vf = wallFrame([-372.6, 172.5], [-380.4, 172.5], [0, -1]), v0 = pz - by, W = vf.L;
  batch.slab(vf, 0, W, v0 - 0.3, v0 + 4.75, -1.65, 0, '#36424a', MAT.glass);
  batch.slab(vf, -0.1, W + 0.1, v0 + 4.1, v0 + 4.75, -1.65, 0.12, WOOD, MAT.wood);
  for (let i = 0; i <= 8; i++) batch.slab(vf, (i * W) / 8 - 0.07, (i * W) / 8 + 0.07, v0 - 0.3, v0 + 4.1, -0.05, 0.1, WOOD, MAT.wood);
  batch.slab(vf, 0, W, v0 + 2.35, v0 + 2.47, -0.05, 0.1, WOOD, MAT.wood);
  batch.detail(() => { for (const k of [3, 5]) doorLeaves(batch, vf, (k * W) / 8, v0 + 0.02, W / 4 - 0.14, 2.32, 0.02, '#9a5a30', { transom: 0, glazed: 0.72, frame: WOOD }); });
  sign(group, vf, W / 2, pz + 4.42, 0.14, W - 1, 'FREDERICK R. WEISMAN ART MUSEUM', '#d9cfb8');
  sign(group, wallFrame([-388.1, 167.6], [-388.7, 173], [-1, 0]), 2.7, -3.1, 0.6, 5, 'FREDERICK R. WEISMAN ART MUSEUM', '#6b6a66');

  // Entrance canopy: a wave of steel on beams, seen edge-on from the river.
  const wave = [[-381.2, 12.9, 175, -373.8, 12.4, 174.6], [-381.1, 14.2, 173.8, -373.4, 14, 173.4], [-380.9, 13.1, 171.8, -372, 12.9, 171.3], [-380.9, 11, 169.9, -371, 11.2, 169], [-381.6, 8.4, 168.4, -370.6, 8.6, 167.5], [-382.2, 6.3, 167.7, -371.3, 6.6, 166.8], [-382, 5.3, 168.3, -371.7, 5.6, 167.4]];
  S.sheet(wave.map((w) => [w.slice(0, 3), w.slice(3)]), { sv: true, nv: 5, lip: 0.25, out: [0, 0.3, -1] });
  for (const x of [-380.7, -376.2, -372.4]) {
    const beam = (a, c, r = 0.17) => pipe(batch, L([x, ...a]), L([x, ...c]), r, '#9fa1a0', MAT.paint, 4);
    beam([3.8, 174.2], [6.1, 168.6], 0.3);
    if (x < -380) for (const [a, c] of [[[7, 174.2], [7.4, 168.7]], [[9.6, 174.2], [9.4, 169.2]], [[12.2, 174.2], [11, 170.3]], [[7, 174.2], [9.4, 169.2]], [[12.2, 174.2], [9.6, 169.4]], [[9.6, 174.2], [12.6, 171.8]], [[9.6, 174.2], [7.4, 168.7]]]) beam(a, c);
  }
  // Second canopy, arching over the walkway along the north galleries.
  S.sheet([[[-364.6, 11.1, 164.1], [-356, 10.4, 163.4], [-348, 10, 163.2], [-340.4, 10.1, 164.1]], [[-365.6, 9.5, 161.4], [-356, 8.9, 160], [-348, 8.7, 159.8], [-339.4, 8.6, 161.4]], [[-366, 7.4, 159.7], [-356, 7, 157.7], [-348, 6.9, 157.5], [-338.4, 6.7, 159.4]], [[-366.4, 5.3, 158.7], [-356, 5.1, 156.4], [-348, 5, 156.2], [-337.8, 4.6, 158.2]]], { su: true, sv: true, nu: 5, nv: 4, lip: 0.25, out: [0, 1, -1] });
  for (let i = 0; i < 6; i++) { const x = -363.6 + i * 4.6; pipe(batch, L([x, 7.4, 164.4]), L([x, 6.3, 158.6]), 0.16, '#9fa1a0', MAT.paint, 4); pipe(batch, L([x, 4.6, 164.4]), L([x, 6.3, 158.6]), 0.12, '#9fa1a0', MAT.paint, 4); }
  level([[-365.4, 164.4], [-341, 164.4], [-340.8, 172], [-365.4, 172]], 8.5, 3.9);
  level([[-357.5, 167.7], [-343, 167.7], [-343, 172.2], [-357.5, 172.2]], 10.3, 7.5);
  batch.quad(...[[-365.4, 3.92, 164.4], [-341, 3.92, 164.4], [-340.8, 3.92, 174.2], [-365.8, 3.92, 174.2]].map(L), '#a2a3a1', MAT.paint, [0, -1, 0]);
  S.sheet(wall([[-366, 174.3], [-366, 164.3]], 8.6, 3.9), { out: [-1, 0, 0], lip: 0 });
  // Under the overhang: steel and long glazing, facing Washington Avenue.
  const under = S.sheet(wall([[-366, 172.2], [-333.3, 172.2]], 4, pz - 0.3), { out: [0, 0, -1], lip: 0, holes: [[0.08, 0.3, 0.25, 0.9], [0.4, 0.62, 0.25, 0.9], [0.8, 0.88, 0.45, 0.96]] });
  glaze(under, { cols: 5, bars: 1, frame: WOOD });
  S.sheet(wall([[-366, 174.2], [-366, 172.2]], 4, pz - 0.3), { out: [-1, 0, 0], lip: 0 });
  level([[-338, 172.4], [-331.6, 172.4], [-331.6, 182], [-338, 182]], 9);
  openings([-338, 172.4], [-331.6, 172.4], [0, -1], [[0.55, 4.6, 2.8, 2]]);
  openings([-331.6, 172], [-331.6, 182], [1, 0], [[0.3, 1.6, 2.2, 2], [0.7, 1.6, 2.2, 2], [0.42, -1.02, 1.9, 2.5, 'door']]);
  for (const x of [-362, -353, -344]) batch.cylinder(x, pz - by, 165.2, 0.22, 0.22, 4.95, '#9b9c99', 14, MAT.concrete);

  // ---- garage under the plaza: board-marked concrete with two portals
  const gz0 = 166.6, gz1 = 186, gx = -386.6, gf = wallFrame([gx, gz0], [gx, gz1], [-1, 0]), gy = groundAt(-390, 172) - by, gt = -6 - by;
  batch.slab(gf, 0, gz1 - gz0, gy - 1, gt, -0.5, 0, CONC, MAT.concrete);
  batch.slab(gf, 0.2, gz1 - gz0, gt, -1.9 - by, -3.4, -3, shade(CONC, 0.8), MAT.concrete);
  for (const [t, w] of [[2.2, 3.4], [6.9, 3.4]]) {
    batch.slab(gf, t - w / 2, t + w / 2, gy, gy + 3.1, -0.1, 0.02, '#17181a', MAT.paint);
    batch.slab(gf, t - w / 2, t + w / 2, gy + 2.5, gy + 2.6, 0, 0.1, '#d9b23a', MAT.paint);
  }
  batch.slab(gf, 0.4, 8.7, gy + 3.2, gy + 3.85, 0, 0.12, '#8d9698', MAT.paint);
  batch.slab(gf, 4.2, 4.9, gy, gy + 1.5, 0.3, 0.9, '#a3a6a6', MAT.paint);
  batch.detail(() => doorLeaves(batch, gf, 14.6, gy + 0.02, 1.8, 2.4, 0.02, '#a8582a', { transom: 0, glazed: 0.7, frame: WOOD }));
  sign(group, gf, 1.9, gy + by + 3.52, 0.13, 1.7, 'Exit Only', '#f2f2ee'); sign(group, gf, 6.9, gy + by + 3.52, 0.13, 1.7, 'Entrance', '#f2f2ee');
  const gn = wallFrame([-333, 172.6], [gx, 172.6], [0, -1]); // retaining wall below the walkway
  batch.slab(gn, 0, gn.L, Math.min(0, groundAt(-360, 166) - by) - 5, pz - 0.05 - by, -0.6, 0, CONC, MAT.concrete);

  batch.detail(() => { // formwork joints, louvres and a service bay in that wall
    const top = pz - 0.6 - by, G = (t) => { const p = gn.at(t, 0, 1.5); return groundAt(p[0], p[2]) - by; };
    for (let t = 2.4; t < gn.L; t += 2.44) batch.slab(gn, t - 0.012, t + 0.012, G(t) - 0.5, top, 0, 0.008, shade(CONC, 0.62), MAT.paint);
    for (let y = top - 1.22; y > G(gn.L / 2); y -= 1.22) batch.slab(gn, 0, gn.L, y - 0.01, y + 0.01, 0, 0.008, shade(CONC, 0.62), MAT.paint);
    for (const [t, w, kind] of [[8, 4.4, 0], [15.4, 1.1, 1], [21, 5.2, 2], [29, 5.2, 2], [38, 4.4, 0]]) {
      const g = G(t) + 0.03, y0 = kind === 2 ? top - 2.2 : g, h = Math.min(kind === 0 ? 3.4 : kind === 1 ? 2.2 : 1.3, top - 0.4 - y0);
      batch.slab(gn, t - w / 2 - 0.12, t + w / 2 + 0.12, y0 - 0.1, y0 + h + 0.14, 0, 0.05, '#4d4a45', MAT.paint);
      batch.slab(gn, t - w / 2, t + w / 2, y0, y0 + h, 0.02, 0.07, kind === 2 ? '#2a2c2d' : '#6f7475', kind === 1 ? MAT.paint : MAT.seam);
      if (kind === 2) for (let y = y0 + 0.1; y < y0 + h; y += 0.16) batch.slab(gn, t - w / 2, t + w / 2, y, y + 0.05, 0.05, 0.13, '#7d8283', MAT.metal);
    }
  });

  const steel = S.mesh(steelMaterial());
  group.add(steel);
}

/** One line of letters on a wall. y is a scene height. */
export function sign(group, f, t, y, o, width, text, color, { font = '600 100px "Cormorant Garamond", Georgia, serif', bold = false, metalness = 0 } = {}) {
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d'), face = bold ? '700 100px Inter, Arial, sans-serif' : font;
  c.font = face;
  const w = c.measureText(text).width, k = Math.min(3, 2040 / w);
  canvas.width = Math.ceil(w * k) + 8; canvas.height = Math.ceil(120 * k);
  c.font = face; c.setTransform(k, 0, 0, k, 4, 0); c.fillStyle = color; c.textBaseline = 'middle';
  c.fillText(text, 0, 62);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, (width * canvas.height) / canvas.width),
    new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.6, metalness, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  const p = f.at(t, y, o + 0.015);
  mesh.position.set(...p); mesh.rotation.y = Math.atan2(f.n[0], f.n[1]); mesh.receiveShadow = true;
  group.add(mesh);
}
