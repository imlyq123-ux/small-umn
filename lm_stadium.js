import * as THREE from './vendor/three.module.js';
import { addDeck, groundAt } from './terrain.js';
import { MAT } from './facades.js';
import { quality } from './quality.js';
import { addWall, archRing, capSurface, cleanRing, doorLeaves, pipe, shade, wallFrame } from './buildings.js';
import { Skin, kitMaterial } from './lm_kit.js';
import { sign } from './lm_weisman.js';

// Huntington Bank Stadium. Every seating row is the same rounded rectangle pushed outward, so a row is
// one distance d from the field wall. Profile, field level, press box and scoreboard are LiDAR heights.

const R0 = 15, X0 = 577, X1 = 672, Z0 = -215.5, Z1 = -169; // centres of the four corner arcs
const FIELD = -4.63, MAROON = '#5e1424', GOLD = '#e3ac2f';
const LOWER = { d0: 1.2, d1: 25, y0: -3.45, y1: 4.2, rows: 28 }, UPPER = { d0: 25.6, d1: 54, y0: 8.3, y1: 21.3, rows: 34 }, END = { d0: 1, d1: 6.6, y0: -4.1, y1: -1.75, rows: 7 };
const PRESS = 41.5; // the upper deck runs back only this far under the press box
const NCUT = [[555.4, -226.1], [500, -257.9]], SCUT = [[565.5, -149.4], [536.8, -97.7]];
const side = ([a, b], x, z) => ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
const TAU = Math.PI / 2;

/** Angle at which the arc of radius r leaves a cut line, searching from north or south towards west. */
function cutAngle(cx, cz, r, line, from) {
  const sign = Math.sign(side(line, 620, from < 0 ? -270 : -110)), dir = from < 0 ? -1 : 1;
  for (let a = 0; a <= TAU; a += 0.004) {
    const t = from + dir * a;
    if (side(line, cx + Math.cos(t) * r, cz + Math.sin(t) * r) * sign < 0.95) return t; // inside the wall
  }
  return from + dir * TAU;
}

/** Stations along a row: at(d) gives the point, `aisle` marks the piece that follows, `zone` its seats. */
function stations() {
  const out = [], AW = 0.62, add = (at, aisle, zone) => out.push({ at, aisle, zone });
  const arc = (cx, cz, start, end, sections, steps) => {
    for (let s = 0; s < sections; s++) {
      const on = (q, shift) => (d) => { const r = R0 + d, a0 = start(r), a1 = end(r), t = a0 + ((a1 - a0) * (s + q)) / sections + (shift * AW) / r; return [cx + Math.cos(t) * r, cz + Math.sin(t) * r]; };
      add(on(0, 0), true, 0);
      add(on(0, 1), false, 0);
      for (let k = 1; k < steps; k++) add(on(k / steps, 0), false, 0);
      add(on(1, -1), true, 0);
    }
  };
  const run = (list, at, zone) => list.forEach((t, i) => { if (!i) add(at(t), true, zone); else { add(at(t, -1), true, zone); } add(at(t, 1), false, zone); });
  arc(X0, Z0, (r) => cutAngle(X0, Z0, r, NCUT, -TAU), () => -TAU, 3, 4);
  run([577, 588.3, 600.9, 614, 626.9, 639.7, 652.6, 665.4], (t, s = 0) => (d) => [t + s * AW, Z0 - R0 - d], 1);
  add((d) => [X1, Z0 - R0 - d], false, 0);
  arc(X1, Z0, () => -TAU, () => 0, 6, 4);
  run([0, 1, 2, 3].map((k) => Z0 + (k * (Z1 - Z0)) / 4), (t, s = 0) => (d) => [X1 + R0 + d, t + s * AW], 0);
  arc(X1, Z1, () => 0, () => TAU, 6, 4);
  run([672, 665.4, 652.6, 639.7, 626.9, 614, 600.9, 588.3], (t, s = 0) => (d) => [t - s * AW, Z1 + R0 + d], 2);
  add((d) => [X0, Z1 + R0 + d], false, 0);
  arc(X0, Z1, () => TAU, (r) => cutAngle(X0, Z1, r, SCUT, TAU), 3, 4);
  return out;
}

const blockM = [[0, 1], [0, 0.78], [0.09, 0.78], [0.09, 0.22], [0, 0.22], [0, 0], [0.31, 0], [0.5, 0.4], [0.69, 0], [1, 0], [1, 0.22], [0.91, 0.22], [0.91, 0.78], [1, 0.78], [1, 1], [0.61, 1], [0.61, 0.78], [0.69, 0.78], [0.69, 0.46], [0.5, 0.84], [0.31, 0.46], [0.31, 0.78], [0.39, 0.78], [0.39, 1]];
function drawM(c, x, y, w, h, fill, line, t) {
  c.beginPath();
  blockM.forEach(([a, b], i) => c[i ? 'lineTo' : 'moveTo'](x + a * w, y + b * h));
  c.closePath();
  if (line) { c.lineWidth = t; c.strokeStyle = line; c.lineJoin = 'miter'; c.stroke(); }
  c.fillStyle = fill; c.fill();
}
function canvasTexture(w, h, draw) {
  const canvas = document.createElement('canvas');
  const k = quality.detail < 1 ? 0.5 : 1, c = canvas.getContext('2d');
  canvas.width = w * k; canvas.height = h * k;
  c.scale(k, k); draw(c);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.onUpdate = () => { canvas.width = canvas.height = 1; }; // the graphics card has it now
  return t;
}
/** Text stretched to fill a box, as painted across seats and end zones. */
function fitText(c, text, cx, cy, w, h, turn, color) {
  c.save(); c.translate(cx, cy); c.rotate(turn);
  c.font = '900 100px "Arial Black", Impact, Inter, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
  const m = c.measureText(text), a = m.actualBoundingBoxAscent;
  c.scale(w / m.width, h / a); c.fillStyle = color; c.fillText(text, 0, a / 2); c.restore();
}

/** Maroon seat blocks with their gold letters, north half above south half. 14 px per metre. */
const SEATS = { x: 570, w: 114, n: -286, s: -154, h: 58, k: 14 };
const seatMap = () => canvasTexture(SEATS.w * SEATS.k, SEATS.h * 2 * SEATS.k, (c) => {
  const { k, h, w } = SEATS;
  c.fillStyle = MAROON; c.fillRect(0, 0, w * k, h * 2 * k);
  c.save(); c.scale(k, k);
  fitText(c, 'MINNESOTA', 60, 286 - 272, 98, 13, 0, GOLD);
  drawM(c, 40, 286 - 254.5, 32.5, 17.5, GOLD);
  c.translate(0, h); // letters on the south side read from the north
  c.save(); c.translate(56, 154 - 142 + 0); c.rotate(Math.PI); drawM(c, -16, -9, 32.5, 17.5, GOLD); c.restore();
  fitText(c, 'MINNESOTA', 56, 154 - 118.5, 98, 11.5, Math.PI, GOLD);
  c.restore();
});

/** The field: x 562–687, z −230.5–−154, 22 px per metre. */
const fieldMap = () => canvasTexture(2750, 1683, (c) => {
  const k = 22, X = (x) => (x - 562) * k, Z = (z) => (z + 230.5) * k, cx = 624.6, cz = -193.3, L = 54.86, H = 24.38, yard = 0.9144;
  c.fillStyle = '#5b352c'; c.fillRect(0, 0, 2750, 1683);
  c.fillStyle = '#2a4726'; c.beginPath(); c.roundRect(19, 19, 2712, 1645, 261); c.fill();
  for (let i = -5; i < 5; i += 1) { c.fillStyle = i % 2 ? '#2d4d28' : '#274523'; c.fillRect(X(cx + i * 10 * yard), Z(cz - H), 10 * yard * k, 2 * H * k); }
  c.fillStyle = '#d9dad3'; c.fillRect(X(cx - 50 * yard + 23 * yard), Z(cz - H - 2.6), 54 * yard * k, 1.6 * k); c.fillRect(X(cx - 27 * yard), Z(cz + H + 1), 54 * yard * k, 1.6 * k);
  c.fillStyle = '#d2a13a'; c.fillRect(X(cx - 27 * yard), Z(cz - H - 3.6), 54 * yard * k, 0.9 * k); c.fillRect(X(cx - 27 * yard), Z(cz + H + 2.7), 54 * yard * k, 0.9 * k);
  for (const s of [-1, 1]) { c.fillStyle = MAROON; c.fillRect(X(cx + (s > 0 ? 50 * yard : -L)), Z(cz - H), 10 * yard * k, 2 * H * k); fitText(c, 'MINNESOTA', X(cx + s * 55 * yard), Z(cz), 38 * k, 5.6 * k, s * TAU, GOLD); }
  c.strokeStyle = c.fillStyle = '#e6e8e1';
  c.lineWidth = 0.35 * k; c.strokeRect(X(cx - L), Z(cz - H), 2 * L * k, 2 * H * k);
  for (let y = -50; y <= 50; y += 5) { c.lineWidth = 0.13 * k; c.beginPath(); c.moveTo(X(cx + y * yard), Z(cz - H)); c.lineTo(X(cx + y * yard), Z(cz + H)); c.stroke(); }
  for (let y = -49; y < 50; y++) if (y % 5) for (const z of [cz - H + 0.3, cz - 6.1, cz + 5.5, cz + H - 0.9]) c.fillRect(X(cx + y * yard) - 0.05 * k, Z(z), 0.11 * k, 0.61 * k);
  for (let y = -40; y <= 40; y += 10) for (const s of [-1, 1]) fitText(c, String(50 - Math.abs(y)).split('').join(' '), X(cx + y * yard), Z(cz + s * 16.6), 3.6 * k, 1.8 * k, s > 0 ? 0 : Math.PI, '#e6e8e1');
  drawM(c, X(cx - 7), Z(cz - 4.4), 14 * k, 8.8 * k, MAROON, GOLD, 0.8 * k);
});

const seatMaterial = () => kitMaterial({ color: 0xa8a59c, roughness: 0.85 }, `
  float y = vSt.y; vec2 p = vKp.xz;
  bool north = p.y < -192.0; float edge = step(${SEATS.x.toFixed(1)}, p.x) * step(p.x, ${(SEATS.x + SEATS.w).toFixed(1)});
  vec2 uv = vec2((p.x - ${SEATS.x.toFixed(1)}) / ${SEATS.w.toFixed(1)}, 1.0 - (north ? (p.y - ${SEATS.n.toFixed(1)}) / ${(SEATS.h * 2).toFixed(1)} : 0.5 + (p.y - ${SEATS.s.toFixed(1)}) / ${(SEATS.h * 2).toFixed(1)}));
  vec3 paint = texture2D(uSeats, uv).rgb;
  float grime = kNoise(vKp.xz * 1.3) * 0.6 + kNoise(vKp.xz * 7.0) * 0.4;
  if (vKind < 0.5) kCol = vec3(0.4, 0.385, 0.355) * (0.78 + 0.34 * grime) * mix(1.0, 0.5, smoothstep(0.35, 1.0, y)); // tread, dark below the bench behind
  else if (vKind < 1.5) kCol = vec3(0.36, 0.345, 0.32) * (0.8 + 0.3 * grime) * mix(0.45, 1.0, y); // riser
  else if (vKind < 2.5) { // aluminium plank with its extrusion grooves
    float g = abs(fract(y * 5.0) - 0.5);
    kCol = vec3(0.62, 0.62, 0.61) * (0.86 + 0.2 * grime) * (1.0 - 0.3 * smoothstep(0.12, 0.0, g)); kMetal = 0.55; kRough = 0.42;
  } else if (vKind < 4.5) { // moulded chairs, half a metre each
    float c = abs(fract(vSt.x / 0.5) - 0.5) * 0.5, gone = 0.225 - (vKind > 3.5 ? 0.05 * smoothstep(0.7, 1.0, y) : 0.0);
    if (kW.x < 0.12 && c > gone) discard;
    kCol = paint * (0.85 + 0.25 * kHash(vec2(floor(vSt.x / 0.5), floor(vKp.y * 2.6)))) * (vKind > 3.5 ? mix(0.6, 1.0, y) : 0.9);
    kRough = 0.68;
  } else if (vKind < 5.5) kCol = vec3(0.115, 0.012, 0.022) * mix(vec3(1.0), vec3(5.5, 28.0, 2.0), step(0.8, y) * step(y, 0.92)); // padded wall with a gold line
  else if (vKind < 6.5) { // stair treads: two steps to each row, yellow nosing
    float s = fract(y * 2.0); kCol = vec3(0.45, 0.435, 0.4) * (0.8 + 0.3 * grime) * mix(0.75, 1.0, smoothstep(0.0, 0.3, s)); if (s > 0.86) kCol = vec3(0.5, 0.34, 0.05);
  } else kCol = vec3(0.05);`, { defs: 'uniform sampler2D uSeats;', uniforms: { uSeats: { value: seatMap() } } });

export function stadium(batch, b, ctx, group) {
  const by = batch.y, L = (p) => [p[0], p[1] - by, p[2]], skin = new Skin(), chairs = new Skin(), st = stations(), brick = '#74483a', stone = '#b8ac98', white = '#cfcfca', roofWhite = '#c9c8c2';
  const quad = (a, c, e, g, k, s0, s1, y0 = 0, y1 = 1) => { // a→c along the row, e above c
    const n = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).cross(new THREE.Vector3(g[0] - a[0], g[1] - a[1], g[2] - a[2])).normalize(), up = k === 0 || k === 6 || (k > 1.5 && k < 3.5 && Math.abs(n.y) > 0.5) ? Math.sign(n.y) : 0;
    if (up < 0) n.negate(); // everything else already faces the field
    const N = n.toArray(), to = k > 1.5 && k < 4.5 ? chairs : skin;
    to.tri(a, c, e, N, N, N, [s0, y0], [s1, y0], [s1, y1], k); to.tri(a, e, g, N, N, N, [s0, y0], [s1, y1], [s0, y1], k);
  };
  /** Strip between two cross-section points (d, y) for stations i0…i1. */
  const strip = (list, d0, y0, d1, y1, kind, only = () => true) => {
    let s = 0, a0 = list[0].at(d0), a1 = list[0].at(d1);
    for (let i = 0; i < list.length - 1; i++) {
      const b0 = list[i + 1].at(d0), b1 = list[i + 1].at(d1), w = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
      if (w > 0.02 && only(list[i])) quad([b0[0], y0, b0[1]], [a0[0], y0, a0[1]], [a1[0], y1, a1[1]], [b1[0], y1, b1[1]], typeof kind === 'function' ? kind(list[i]) : kind, s + w, s);
      s += w; a0 = b0; a1 = b1;
    }
  };
  const deck = ({ d0, d1, y0, y1, rows }, list, limit = 99) => {
    const w = (d1 - d0) / rows, rise = (y1 - y0) / rows;
    for (let r = 0; r < rows; r++) {
      const d = d0 + r * w, y = y0 + r * rise;
      if (d + w > limit) break;
      strip(list, d, y, d + w, y, (s) => (s.aisle ? 6 : 0));
      strip(list, d + w, y, d + w, y + rise, 1);
      const seats = (s) => !s.aisle, padded = (s) => !s.aisle && s.zone, bench = (s) => !s.aisle && !s.zone;
      strip(list, d + 0.36, y + 0.43, d + 0.7, y + 0.43, (s) => (s.zone ? 3 : 2), seats);
      strip(list, d + 0.36, y + 0.36, d + 0.36, y + 0.43, 2, bench);
      strip(list, d + 0.7, y + 0.42, d + 0.77, y + 0.84, 4, padded);
    }
  };
  // The press box begins half way round the south-east corner.
  const junction = st.findIndex((s) => { const [x, z] = s.at(PRESS); return x > 690 && z > -169 + (x - 672); }), pressed = st.slice(junction), open = st.slice(0, junction + 1);
  deck(LOWER, st); deck(UPPER, open); deck(UPPER, pressed, PRESS);
  strip(st, 0, FIELD - 0.4, 0, LOWER.y0 + 0.75, 5); strip(st, 0, LOWER.y0 + 0.75, 0.25, LOWER.y0 + 0.75, 1);
  strip(st, 0.25, LOWER.y0, LOWER.d0, LOWER.y0, 0);
  // Cross aisle below the upper deck: open concourse behind it, maroon fascia above.
  strip(st, LOWER.d1, 4.2, 35, 4.2, 0); strip(st, 35, 4.2, 35, 7.2, 1);
  strip(st, UPPER.d0, 7.1, UPPER.d0, 9.2, 5); strip(st, UPPER.d0, 7.1, 35, 7.2, 1);
  // Low seats at the open west end.
  const west = [];
  for (let i = 0; i <= 12; i++) west.push({ at: ((q) => (d) => { const r = R0 + d, e = cutAngle(X0, Z1, r, SCUT, TAU), t = e + (Math.PI - e) * q; return [X0 + Math.cos(t) * r, Z1 + Math.sin(t) * r]; })(i / 12), aisle: i === 5 });
  for (let i = 1; i < 6; i++) west.push({ at: (d) => [X0 - R0 - d, Z1 + ((Z0 - Z1) * i) / 6], aisle: i === 3 });
  for (let i = 0; i <= 12; i++) west.push({ at: ((q) => (d) => { const r = R0 + d, e = cutAngle(X0, Z0, r, NCUT, -TAU), t = -Math.PI + (e + Math.PI) * q; return [X0 + Math.cos(t) * r, Z0 + Math.sin(t) * r]; })(i / 12), aisle: i === 6 });
  deck(END, west); strip(west, 0, FIELD - 0.4, 0, END.y0 + 0.9, 5); strip(west, 0, END.y0 + 0.9, 1, END.y0, 1); strip(west, 6.6, -1.75, 6.9, -2.6, 1);
  const seated = seatMaterial();
  const seats = chairs.mesh(seated, { shadow: false }); // sheets this thin would only shade themselves
  seats.userData.range = 420; // metres; beyond, or behind the outer wall, single seats cannot be made out
  group.add(skin.mesh(seated), seats);

  // Field.
  const shape = new THREE.Shape(), fx = (x, z) => [x, -z];
  shape.moveTo(...fx(X0, Z0 - R0)); shape.lineTo(...fx(X1, Z0 - R0));
  shape.absarc(X1, -Z0, R0, TAU, 0, true); shape.absarc(X1, -Z1, R0, 0, -TAU, true); shape.absarc(X0, -Z1, R0, -TAU, -Math.PI, true); shape.absarc(X0, -Z0, R0, Math.PI, TAU, true);
  const turf = new THREE.ShapeGeometry(shape, 12).rotateX(-TAU), tp = turf.attributes.position, tuv = turf.attributes.uv;
  for (let i = 0; i < tp.count; i++) tuv.setXY(i, (tp.getX(i) - 562) / 125, 1 - (tp.getZ(i) + 230.5) / 76.5);
  const field = new THREE.Mesh(turf, new THREE.MeshStandardMaterial({ map: fieldMap(), roughness: 0.95 }));
  field.position.y = FIELD; field.receiveShadow = true; group.add(field);
  for (const [x, s] of [[569.5, 1], [679.7, -1]]) { // goalposts
    const y = FIELD - by, G = '#d8b22e', arm = x + s * 1.8;
    pipe(batch, [x, y, -193.3], [x, y + 2.2, -193.3], 0.08, G, MAT.paint, 8); pipe(batch, [x, y + 2.2, -193.3], [arm, y + 3.05, -193.3], 0.08, G, MAT.paint, 8);
    pipe(batch, [arm, y + 3.05, -196.12], [arm, y + 3.05, -190.48], 0.07, G, MAT.paint, 8);
    for (const z of [-196.12, -190.48]) pipe(batch, [arm, y + 3.05, z], [arm, y + 12.2, z], 0.05, G, MAT.paint, 8);
  }
  // Doorways up into the upper deck, and rails down the aisles.
  st.forEach((s, i) => {
    if (!s.aisle || i % 2) return;
    const [ax, az] = s.at(26.6), [bx, bz] = s.at(31), n = [ax - bx, az - bz].map((v) => v / Math.hypot(ax - bx, az - bz)), f = wallFrame([ax - n[1] * 1.7, az + n[0] * 1.7], [ax + n[1] * 1.7, az - n[0] * 1.7], n), y = 8.3 - by;
    batch.slab(f, 0, f.L, y, y + 3.1, -4.4, 0, '#97938a', MAT.concrete);
    batch.slab(f, 0.45, f.L - 0.45, y, y + 2.45, -0.4, 0.02, '#17171a', MAT.paint);
    batch.slab(f, 0.45, f.L - 0.45, y + 2.45, y + 2.95, 0, 0.05, MAROON, MAT.paint);
  });
  batch.detail(() => st.forEach((s) => {
    if (!s.aisle) return;
    for (const [D, n0, n1] of [[LOWER, 1, LOWER.rows - 1], [UPPER, 7, UPPER.rows - 1]]) {
      const w = (D.d1 - D.d0) / D.rows, r = (D.y1 - D.y0) / D.rows, top = (k) => { const [x, z] = s.at(D.d0 + k * w); return [x, D.y0 + k * r - by, z]; };
      for (let k = n0; k + 3 < n1 && !(D === UPPER && D.d0 + (k + 3) * w > PRESS && s.at(PRESS)[1] > -132); k += 5) {
        const p = top(k), q = top(k + 3);
        pipe(batch, [p[0], p[1] + 0.95, p[2]], [q[0], q[1] + 0.95, q[2]], 0.025, '#8d9092', MAT.metal, 4);
        for (const e of [p, q]) pipe(batch, e, [e[0], e[1] + 0.95, e[2]], 0.022, '#8d9092', MAT.metal, 4);
      }
    }
    const [x, z] = s.at(UPPER.d0 + 0.15); batch.box(x, 9.2 - by, z, 0.06, 0.95, 0.06, '#8d9092', 0, MAT.metal);
  }));
  // Front rail of the upper deck.
  const railAt = (d, y, r, list = st) => { for (let i = 0; i < list.length - 1; i++) { const p = list[i].at(d), q = list[i + 1].at(d); pipe(batch, [p[0], y - by, p[1]], [q[0], y - by, q[1]], r, '#8d9092', MAT.metal, 4); } };
  batch.detail(() => { railAt(25.75, 10.15, 0.03); railAt(25.75, 9.7, 0.018); railAt(24.8, 5.25, 0.025); });

  // ---- outer ring
  const F = b.footprint, sw = F.reduce((best, p, i) => (Math.hypot(p[0] - 536.8, p[1] + 97.7) < Math.hypot(F[best][0] - 536.8, F[best][1] + 97.7) ? i : best), 0);
  const outer = []; for (let i = sw; i < F.length; i++) outer.push(F[i]); outer.push(F[0]); // SW corner, south, east, north, NW corner
  const cum = [0]; for (let i = 1; i < outer.length; i++) cum[i] = cum[i - 1] + Math.hypot(outer[i][0] - outer[i - 1][0], outer[i][1] - outer[i - 1][1]);
  const along = (s) => { let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1]); return [outer[i - 1][0] + (outer[i][0] - outer[i - 1][0]) * t, outer[i - 1][1] + (outer[i][1] - outer[i - 1][1]) * t]; };
  const total = cum.at(-1), bays = Math.round(total / 7.4), J = st[junction].at(PRESS), jd = Math.atan2(J[1] - Z1, J[0] - X1);
  const inPress = (p) => p[1] > -150 && (p[0] < X1 || Math.atan2(p[1] - Z1, p[0] - X1) > jd);
  const base = { ...ctx.spec, wall: brick, mat: MAT.brick, trim: stone, plinth: 0, ground: undefined, cornice: 'none', faces: undefined, frame: '#4d5356' };
  const glassSpec = { ...base, pattern: 'sheer', bay: 7.4 }, wctx = (spec, origin, storey) => ({ ...ctx, spec, origin: origin - by, storey });
  const winSpec = { ...base, pattern: { w: 5.4, h: 5.2, sill: 0.5, depth: 0.3, cols: 4, rows: 3, bar: 0.07, sillH: 0.2, blinds: 0.1 }, bay: 7.4 };
  const gateSpec = { ...base, pattern: { w: 4.4, h: 6.1, sill: 0, depth: 0.6, cols: 4, rows: 3, bar: 0.08, arch: 1, lintel: 0.55, sillH: 0 }, bay: 7.4 };
  const ctr = [636, -192];
  for (let i = 0; i < bays; i++) {
    const a = along((i * total) / bays), e = along(((i + 1) * total) / bays), l = Math.hypot(e[0] - a[0], e[1] - a[1]);
    let n = [(e[1] - a[1]) / l, -(e[0] - a[0]) / l]; const m = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2];
    if (n[0] * (m[0] - ctr[0]) + n[1] * (m[1] - ctr[1]) < 0) n = [-n[0], -n[1]];
    const f = wallFrame(a, e, n), press = inPress(m), g = Math.min(groundAt(a[0] + n[0], a[1] + n[1]), groundAt(e[0] + n[0], e[1] + n[1])) - by;
    // addWall wants its corners in clockwise order, so the outside is on the right-hand side.
    const cw = n[0] * (e[1] - a[1]) - n[1] * (e[0] - a[0]) > 0, wall = (back, y0, y1, c, opt) => { const p = [a[0] + n[0] * back, a[1] + n[1] * back], q = [e[0] + n[0] * back, e[1] + n[1] * back]; addWall(batch, ...(cw ? [p, q] : [q, p]), y0 - by, y1 - by, c, { covered: true, ...opt }); };
    const TOP = press ? 20.6 : 18.6, gy = g + by;
    wall(-3.6, gy - 0.6, 8.6, wctx(press && i % 5 ? glassSpec : gateSpec, gy, 8), {}); // set back behind the colonnade
    batch.quad(f.at(0, 8.6 - by, -3.6), f.at(l, 8.6 - by, -3.6), f.at(l, 8.6 - by, 0), f.at(0, 8.6 - by, 0), '#8f8a80', MAT.concrete, [0, -1, 0]);
    batch.slab(f, 0, l, 8.5 - by, 11.6 - by, -0.6, -0.1, brick, MAT.brick);
    batch.slab(f, 0, l, 8.3 - by, 8.75 - by, -0.6, 0.02, stone); batch.slab(f, 0, l, 11.5 - by, 11.85 - by, -0.6, 0.08, stone);
    wall(-0.35, 11.8, TOP - 0.5, wctx(winSpec, 11.8, press ? 8.3 : 6.3), {});
    // Tall brick pier on a limestone foot.
    const pr = brick; batch.slab(f, -0.8, 0.8, g - 0.8, TOP - by - 0.35, -1.4, 0.95, pr, MAT.brick);
    batch.slab(f, -0.95, 0.95, g - 0.8, g + 2.3, -1.5, 1.1, stone, MAT.ashlar); batch.slab(f, -0.9, 0.9, TOP - by - 0.6, TOP - by, -1.4, 1.05, stone);
    // Limestone band, then the white upper edge or the glazed press levels.
    batch.slab(f, -0.05, l + 0.05, TOP - by - 0.5, TOP + 1.9 - by, -0.6, 0.3, stone, MAT.ashlar); batch.slab(f, -0.05, l + 0.05, TOP + 1.9 - by, TOP + 2.2 - by, -0.8, 0.6, stone);
    if (!press) {
      batch.slab(f, -0.05, l + 0.05, TOP + 2.2 - by, 22.55 - by, -0.5, 0.2, white, MAT.paint);
      batch.slab(f, -0.05, l + 0.05, 22.35 - by, 22.6 - by, -0.7, 0.45, white, MAT.paint);
    } else {
      const panel = m[0] > 541 && m[0] < 590;
      wall(-0.1, TOP + 2.2, 32.8, wctx(panel ? { ...base, pattern: 'plain' } : { ...glassSpec, bay: 3.7 }, TOP + 2.2, 3.35), {});
      // Sloping white soffit and roof edge.
      batch.quad(f.at(-0.05, 32.8 - by, -0.1), f.at(l + 0.05, 32.8 - by, -0.1), f.at(l + 0.05, 34.9 - by, 2.6), f.at(-0.05, 34.9 - by, 2.6), white, MAT.seam, [n[0] * 0.3, -1, n[1] * 0.3]);
      batch.slab(f, -0.1, l + 0.1, 34.9 - by, 36 - by, 1.6, 2.65, white, MAT.paint);
    }
  }
  // Roofs: the walkway behind the upper rows, and the press box.
  const rim = (list, d) => list.map((s) => s.at(d)), cap = (ring, y, hex, mat) => capSurface(batch, cleanRing(ring, true), [], y - by, hex, mat);
  const split = outer.findIndex((p, i) => i > 3 && !inPress(p)), so = outer.slice(0, split + 1), ne = outer.slice(split);
  cap([...rim(open, UPPER.d1), ...ne], 21.3, roofWhite, MAT.gravel);
  const far = st[junction].at(58), eave = rim(pressed, PRESS - 3.2);
  cap([...eave, [531.6, -98], ...so.map(([x, z]) => { const l = Math.hypot(x - ctr[0], z - ctr[1]); return [x + ((x - ctr[0]) / l) * 2.6, z + ((z - ctr[1]) / l) * 2.6]; }), far], 36, roofWhite, MAT.gravel);
  cap([...eave, [533, -98.6], ...so, far], 34.3, '#a9a8a3', MAT.paint);
  // Press box front: three glazed levels with white slab edges, above the last covered rows.
  const inner = rim(pressed, PRESS + 0.4).filter((p, i, all) => { all.last ??= null; if (i && i < all.length - 1 && Math.hypot(p[0] - all.last[0], p[1] - all.last[1]) < 5.5) return false; all.last = p; return true; });
  const facing = (ring, y0, y1, spec, storey) => { for (let i = 0; i < ring.length - 1; i++) { const p = ring[i], q = ring[i + 1], cw = (q[1] - p[1]) * (ctr[0] - p[0]) - (q[0] - p[0]) * (ctr[1] - p[1]) > 0; addWall(batch, ...(cw ? [p, q] : [q, p]), y0 - by, y1 - by, wctx(spec, y0, storey), { covered: true }); } };
  facing(inner, 15.4, 34.4, { ...glassSpec, bay: 3.4 }, 4.7);
  const bandAt = (ring, y0, y1, o0, o1, hex, mat) => { for (let i = 0; i < ring.length - 1; i++) { const p = ring[i], q = ring[i + 1], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < 0.05) continue; let n = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]; if (n[0] * (ctr[0] - p[0]) + n[1] * (ctr[1] - p[1]) < 0) n = [-n[0], -n[1]]; batch.slab(wallFrame(p, q, n), -0.03, l + 0.03, y0 - by, y1 - by, o0, o1, hex, mat); } };
  for (const y of [19.6, 24.4, 29.2]) bandAt(inner, y, y + 0.55, 0, 1.6, white, MAT.paint);
  bandAt(eave, 34.3, 36, -0.1, 0.1, white, MAT.paint);
  const jw = [J, far, so.at(-1)];
  for (let i = 0; i < 2; i++) { const p = jw[i], q = jw[i + 1], n = [q[1] - p[1], p[0] - q[0]], k = n[0] - n[1] > 0 ? 1 : -1; const a = k > 0 ? [p, q] : [q, p]; addWall(batch, ...a, 20.5 - by, 34.4 - by, wctx({ ...base, pattern: 'plain', wall: '#9fa09c', mat: MAT.metal }, 20, 5), { covered: true }); }

  // ---- brick gable walls at the open end, each with a tall arched gate
  const profile = (x, z, cz) => { const d = Math.hypot(x - X0, z - cz) - R0; return d < LOWER.d1 ? LOWER.y0 + (Math.max(0, d) * (LOWER.y1 - LOWER.y0)) / LOWER.d1 : Math.min(21.3, UPPER.y0 + ((d - UPPER.d0) * 13) / 28.4); };
  const gable = (cut, cz, gate, press) => {
    const [a, e] = cut, l = Math.hypot(e[0] - a[0], e[1] - a[1]); let n = [(e[1] - a[1]) / l, -(e[0] - a[0]) / l]; if (n[0] > 0) n = [-n[0], -n[1]];
    const f = wallFrame(a, e, n), G = (t) => { const p = f.at(t, 0, 1); return groundAt(p[0], p[2]) - by; };
    const top = Array.from({ length: 41 }, (_, i) => { const t = (i * l) / 40, p = f.at(t, 0, 0); return [t, Math.max(profile(p[0], p[2], cz) + 1.15 - by, G(t) + 1.2)]; });
    top[40][1] = press ? 21.8 - by : 22.6 - by;
    const g = G(gate), r = 4.6, spring = g + 3.4, arch = Array.from({ length: 17 }, (_, i) => [gate + Math.cos((Math.PI * i) / 16) * r, spring + Math.sin((Math.PI * i) / 16) * r]);
    batch.extrude(f, [[0, G(0) - 1.5], [gate - r, g - 1.5], ...arch.slice().reverse(), [gate + r, g - 1.5], [l, G(l) - 1.5], ...top.slice().reverse()], -0.9, 0, brick, MAT.brick);
    for (let i = 0; i < 40; i++) { // limestone coping up the slope
      const [t0, y0] = top[i], [t1, y1] = top[i + 1];
      batch.extrude(f, [[t0, y0 - 0.15], [t1, y1 - 0.15], [t1, y1 + 0.35], [t0, y0 + 0.35]], -1.05, 0.22, stone);
    }
    archRing(batch, f, gate, spring, r, r + 1.5, -0.2, 0.28, stone, MAT.smooth, 21);
    for (const k of [-1, 1]) batch.slab(f, gate + k * (r + 0.75) - 0.75, gate + k * (r + 0.75) + 0.75, g - 1, spring, -0.2, 0.28, stone, MAT.ashlar);
    batch.slab(f, gate - r - 1, gate + r + 1, g - 0.5, spring + r + 1, -9, -8.6, '#2a2624', MAT.concrete); // passage behind the gate
    batch.slab(f, gate - r, gate + r, g + 3.5, g + 4.9, -0.6, 1.9, '#a9abac', MAT.metal); // steel canopy carrying the gate's name
    batch.detail(() => { for (let t = gate - r + 0.1; t < gate + r; t += 0.22) batch.slab(f, t, t + 0.035, g, g + 3.4, -0.55, -0.51, '#1c1d1f', MAT.paint); for (const y of [0.3, 1.6, 3.3]) batch.slab(f, gate - r, gate + r, g + y, g + y + 0.06, -0.57, -0.49, '#1c1d1f', MAT.paint); });
    for (let t = 6; t < l - 6; t += 6.5) { const p = f.at(t, 0, 0.02), h = top[Math.round((t / l) * 40)][1] - G(t); if (Math.abs(t - gate) > r + 3 && h > 4) { batch.slab(f, t - 2, t + 2, G(t) + 1.1, G(t) + 2.3, 0, 0.09, stone, MAT.smooth); } if (!p) break; }
    batch.slab(f, 0, gate - r - 1.5, Math.min(G(0), G(gate - r)) - 1, Math.max(G(0), G(gate - r)) + 0.6, 0, 0.12, stone, MAT.ashlar); batch.slab(f, gate + r + 1.5, l, Math.min(G(gate + r), G(l)) - 1, Math.max(G(gate + r), G(l)) + 0.6, 0, 0.12, stone, MAT.ashlar);
    return { f, l, G };
  };
  const s = gable(SCUT, Z1, 30, true), nn = gable(NCUT, Z0, 40, false);
  // South-west corner: glass entrance hall, windowed brick tower and the press box jutting out above.
  { const { f, l, G } = s, g = G(44);
    batch.slab(f, 37.5, 50.5, g - 0.5, g + 10.5, 0, 2.6, '#33414a', MAT.glass);
    batch.detail(() => { for (let t = 37.5; t <= 50.6; t += 1.3) batch.slab(f, t - 0.04, t + 0.04, g, g + 10.5, 0, 2.72, '#55595c', MAT.paint); for (let y = 2.6; y < 10.6; y += 1.95) batch.slab(f, 37.5, 50.5, g + y, g + y + 0.08, 0, 2.72, '#55595c', MAT.paint);
      for (const t of [42, 46]) doorLeaves(batch, f, t, g + 0.02, 2.2, 2.5, 2.72, '#34383a', { transom: 0, glazed: 0.85, mat: MAT.paint }); });
    batch.slab(f, 37.3, 50.7, g + 10.5, g + 11, 0, 2.9, '#6e7376', MAT.metal);
    batch.slab(f, 51.4, l + 0.8, g - 1, 20.6 - by, -0.5, 0.5, brick, MAT.brick); batch.slab(f, 51.2, l + 1, g - 1, g + 2.3, -0.5, 0.65, stone, MAT.ashlar);
    batch.slab(f, 52.6, 57.4, 12.6 - by, 18.6 - by, 0, 0.53, '#33414a', MAT.glass); batch.detail(() => { for (let t = 52.6; t <= 57.5; t += 1.2) batch.slab(f, t - 0.04, t + 0.04, 12.6 - by, 18.6 - by, 0.5, 0.62, '#4d5356', MAT.paint); for (let y = 12.6; y < 18.8; y += 2) batch.slab(f, 52.6, 57.4, y - by, y + 0.08 - by, 0.5, 0.62, '#4d5356', MAT.paint); });
    batch.slab(f, 41, l + 1.4, 20.4 - by, 22.6 - by, -1, 0.8, stone, MAT.ashlar);
    const p = f.at(l + 1.2, 0, 3.2), q = f.at(34, 0, 3.2); // prow
    addWall(batch, ...((p[2] - q[2]) * f.n[0] - (p[0] - q[0]) * f.n[1] > 0 ? [[q[0], q[2]], [p[0], p[2]]] : [[p[0], p[2]], [q[0], q[2]]]), 23.6 - by, 34 - by, wctx({ ...glassSpec, bay: 2.8 }, 23.6, 3.4), { covered: true });
    batch.quad(f.at(34, 23.6 - by, 3.2), f.at(l + 1.2, 23.6 - by, 3.2), f.at(l + 1.2, 22.6 - by, 0), f.at(34, 22.6 - by, 0), white, MAT.paint, [0, -1, 0]);
    batch.quad(f.at(32, 36 - by, 5.6), f.at(l + 3.4, 36 - by, 5.6), f.at(l + 3.4, 36 - by, -3), f.at(32, 36 - by, -3), roofWhite, MAT.gravel);
    batch.slab(f, 32, l + 3.4, 34.4 - by, 36 - by, -3, 5.6, white, MAT.paint);
    sign(group, f, 44, g + by + 9.4, 2.78, 9, 'GOLDY’S LOCKER ROOM', '#d9a83a', { bold: true });
    sign(group, f, 30, g + by + 4.2, 1.93, 5, 'WEST GATE', '#3a2226', { bold: true });
  }
  { const { f, l, G } = nn, g = G(l - 6); // north-west tower
    batch.slab(f, 48.5, l + 0.6, g - 1, 19 - by, -0.5, 0.55, brick, MAT.brick); batch.slab(f, 48.3, l + 0.8, g - 1, g + 2.3, -0.5, 0.7, stone, MAT.ashlar); batch.slab(f, 48.3, l + 0.8, 18.6 - by, 20.6 - by, -0.8, 0.8, stone, MAT.ashlar);
    for (const [t0, t1] of [[50, 55.4], [57, 62.4]]) { batch.slab(f, t0, t1, 11.6 - by, 17.4 - by, 0, 0.58, '#33414a', MAT.glass); batch.detail(() => { for (let t = t0; t <= t1 + 0.1; t += (t1 - t0) / 4) batch.slab(f, t - 0.04, t + 0.04, 11.6 - by, 17.4 - by, 0.5, 0.67, '#4d5356', MAT.paint); for (let y = 11.6; y < 17.6; y += 1.93) batch.slab(f, t0, t1, y - by, y + 0.08 - by, 0.5, 0.67, '#4d5356', MAT.paint); }); }
    for (const t0 of [49.5, 54.3, 59.1]) batch.slab(f, t0, t0 + 3.6, g + 3.4, g + 6.4, 0, 0.6, stone, MAT.smooth);
  }
  // Name on the brick panel over the south-west corner.
  { const p = along(8), q = along(46), l = Math.hypot(q[0] - p[0], q[1] - p[1]); let n = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]; if (n[1] < 0) n = [-n[0], -n[1]];
    const f = n[0] * (q[1] - p[1]) - n[1] * (q[0] - p[0]) > 0 ? wallFrame(p, q, n) : wallFrame(q, p, n); sign(group, f, l / 2, 28.4, 1.9, 33, 'HUNTINGTON BANK STADIUM', '#e4e1d8', { font: '700 100px Georgia, serif', metalness: 0.2 }); }

  // ---- scoreboard: grey steel face to the plaza, video board to the field
  {
    const a = [526.6, -226.2], e = [521.4 + 1.6, -191.4], l = Math.hypot(e[0] - a[0], e[1] - a[1]); let n = [(e[1] - a[1]) / l, -(e[0] - a[0]) / l]; if (n[0] > 0) n = [-n[0], -n[1]];
    const f = n[0] * (e[1] - a[1]) - n[1] * (e[0] - a[0]) > 0 ? wallFrame(a, e, n) : wallFrame(e, a, n), g = groundAt(522, -208) - by, y0 = 6.4 - by, y1 = 29.4 - by, m = l / 2, face = '#8f939b';
    batch.slab(f, 0, l, y0, y1, -5, 0, face, MAT.metal);
    batch.detail(() => { for (let t = 3.5; t < l; t += 3.5) batch.slab(f, t - 0.015, t + 0.015, y0, y1, 0, 0.012, shade(face, 0.6), MAT.paint); for (let y = y0 + 3; y < y1; y += 3) batch.slab(f, 0, l, y - 0.015, y + 0.015, 0, 0.012, shade(face, 0.6), MAT.paint); });
    for (const t of [0.6, l - 5.6]) for (let k = 0; k < 3; k++) batch.slab(f, t, t + 5, y1 - 2.6 + k * 0.5, y1 - 2.35 + k * 0.5, 0, 0.14, '#4a4e54', MAT.paint); // louvres
    for (let k = 0; k < 7; k++) { const t = 2 + (k * (l - 4)) / 6; // brick piers rising in front
      batch.slab(f, t - 0.85, t + 0.85, g - 1, 13.4 - by, -1.2, 1, brick, MAT.brick); batch.slab(f, t - 1, t + 1, g - 1, g + 1.5, -1.35, 1.15, stone, MAT.ashlar); batch.slab(f, t - 1, t + 1, 13.4 - by, 13.8 - by, -1.3, 1.15, stone); }
    const badge = (outline, o0, o1, hex) => batch.extrude(f, outline, o0, o1, hex, MAT.paint), M = (cx, cy, w, h) => { for (const [k, o, hex] of [[1.16, 0.3, GOLD], [1, 0.42, '#7a1424']]) for (const part of [[0, 1, 2, 3, 4, 5, 6, 20, 21, 22, 23], [6, 7, 19, 20], [7, 8, 18, 19], [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]]) badge(part.map((i) => [cx + (blockM[i][0] - 0.5) * w * k, cy - (blockM[i][1] - 0.5) * h * (k > 1 ? 1.2 : 1)]), 0, o, hex); };
    M(m, 19.6 - by, 11.5, 7.6);
    // Crown: maroon arch edged in gold over a gold ribbon.
    const cap2 = (r, y, h) => [[m - r, y], [m + r, y], ...Array.from({ length: 15 }, (_, i) => [m + Math.cos((Math.PI * i) / 14) * r, y + 1 + Math.sin((Math.PI * i) / 14) * h])];
    badge(cap2(6.1, 27.6 - by, 5.4), -4, 0.25, GOLD); badge(cap2(5.6, 27.7 - by, 4.8), 0, 0.4, '#6a1322');
    badge([[m - 7, 26.2 - by], [m + 7, 26.2 - by], [m + 6.4, 28.4 - by], [m - 6.4, 28.4 - by]], 0, 0.62, GOLD);
    sign(group, f, m, 30.6, 0.42, 9, 'HUNTINGTON', '#f0e9da', { bold: true }); sign(group, f, m, 29.25, 0.42, 4.4, 'BANK', '#f0e9da', { bold: true }); sign(group, f, m, 27.3, 0.64, 10.4, 'STADIUM', '#5e1424', { bold: true });
    const back = wallFrame(f.at(l, 0, -5).filter((_, i) => i !== 1), f.at(0, 0, -5).filter((_, i) => i !== 1), n.map((v) => -v));
    batch.slab(back, 0, l, y0, y1, 0, 0.3, '#3a1a20', MAT.paint);
    batch.slab(back, 1.2, l - 1.2, y0 + 5.4, y1 - 3.4, 0.3, 0.5, '#0d0f12', MAT.glass); batch.slab(back, 1.2, l - 1.2, y0 + 0.8, y0 + 4.6, 0.3, 0.42, MAROON, MAT.paint); batch.slab(back, 1.2, l - 1.2, y1 - 2.9, y1 - 0.6, 0.3, 0.42, MAROON, MAT.paint);
    sign(group, back, m, 27.6, 0.46, 24, 'GOLDEN GOPHERS', GOLD, { bold: true }); sign(group, back, m, 9.1, 0.46, 20, 'HUNTINGTON BANK STADIUM', '#e8e4da', { bold: true });
  }
  // Brick posts and iron fence closing the west end.
  const line = [[534.4, -236.6], [530.6, -229], [523.4, -190.6], [523.8, -178], [526.4, -165], [531, -152.4], [536.6, -143], [544, -135], [552.6, -130.6]], posts = [];
  for (let i = 0; i < line.length - 1; i++) { const l = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]), n = Math.max(1, Math.round(l / 5)); if (i !== 1) for (let k = 0; k < n; k++) posts.push([line[i][0] + ((line[i + 1][0] - line[i][0]) * k) / n, line[i][1] + ((line[i + 1][1] - line[i][1]) * k) / n, i]); }
  posts.forEach(([x, z, i], k) => {
    const g = groundAt(x, z) - by; batch.box(x, g - 0.5, z, 1.05, 3.9, 1.05, brick, 0, MAT.brick); batch.box(x, g - 0.5, z, 1.2, 1.2, 1.2, stone, 0, MAT.ashlar); batch.box(x, g + 3.4, z, 1.25, 0.25, 1.25, stone);
    const q = posts[k + 1]; if (!q || (i === 0 && q[2] === 2)) return;
    const l = Math.hypot(q[0] - x, q[1] - z), f = wallFrame([x, z], [q[0], q[1]], [(q[1] - z) / l, -(q[0] - x) / l]), h = Math.min(g, groundAt(q[0], q[1]) - by);
    for (const y of [0.25, 2.5]) batch.slab(f, 0.5, l - 0.5, h + y, h + y + 0.06, -0.03, 0.03, '#1c1d1f', MAT.paint);
    batch.detail(() => { for (let t = 0.6; t < l - 0.5; t += 0.16) batch.slab(f, t, t + 0.022, h + 0.1, h + 2.75, -0.011, 0.011, '#1c1d1f', MAT.paint); });
  });
  // Floodlight frames on the north rim and the small board at the south-east corner.
  for (const [p, q] of [[[538.5, -280], [574, -291.4]], [[676.5, -291.4], [711.5, -280]]]) {
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]), f = wallFrame(p, q, [-(q[1] - p[1]) / l, (q[0] - p[0]) / l]);
    for (let k = 0; k < 4; k++) { const t = (k * l) / 3, c = f.at(t, 0, 0); pipe(batch, [c[0], 21.2 - by, c[2]], [c[0], 34.4 - by, c[2]], 0.28, white, MAT.paint, 8); }
    for (const y of [32.4, 34.4]) batch.slab(f, -0.3, l + 0.3, y - by, y + 0.3 - by, -0.2, 0.2, white, MAT.paint);
    for (let t = 1; t < l; t += 1.5) batch.slab(f, t - 0.5, t + 0.5, 32.9 - by, 34.2 - by, 0.1, 0.5, '#dfe3e4', MAT.lamp);
  }
  batch.box(737, 21 - by, -138.4, 3, 14, 15, '#33363a', 0.42, MAT.paint); batch.box(735.4, 24.5 - by, -139.1, 0.3, 9.6, 14, '#0d0f12', 0.42, MAT.glass);

  // Let people stand on the rows.
  const all = [...st.map((q) => q.at(54)), ...st.slice().reverse().map((q) => q.at(1.3))];
  addDeck({ name: 'stadium seating', rings: [all], heightAt: (x, z) => {
    const cx = Math.max(X0, Math.min(X1, x)), cz = Math.max(Z0, Math.min(Z1, z)), d = Math.hypot(x - cx, z - cz) - R0, D = d < LOWER.d1 + 0.5 ? LOWER : UPPER, w = (D.d1 - D.d0) / D.rows;
    return D.y0 + (Math.max(0, Math.min(D.rows - 1, Math.floor((d - D.d0) / w))) * (D.y1 - D.y0)) / D.rows;
  } });
}
