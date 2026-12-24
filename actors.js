import * as THREE from './vendor/three.module.js';
import { decksAt, groundAt, riverLevel, terrainGrid } from './terrain.js';
import { CAR_LEVELS, castMore, mapLevel } from './cars.js';
import { quality } from './quality.js';
import { ROAD_Y } from './streets.js';
import { createCrowd, crowdPlan, packLine, unpackLine } from './crowd.js';
import { cyclists, now as clock, readClock, roadUsers, watchTraffic } from './traffic.js';
import { SURROUNDINGS, clearMaterial, loadVehicles, solidMaterial, vehicleUniforms } from './vehicles.js';

// Everything that moves: trains, buses, cars, boats and people.

export const METRO_BLUE = '#005B95';

// --------------------------------------------------------------------------- routes

/** Which of the levels at each point (ground, decks) gives the smoothest ride overall. */
function pickLevels(pts, lift, vehicle) {
  const options = pts.map(([x, z]) => [groundAt(x, z) + lift, ...decksAt(x, z).filter((d) => !vehicle || d.deck.use === 'road').map((d) => d.y)]);
  // Nothing travels along the river bed, and a route that begins at a bridge begins on it.
  const wet = (i, k) => (options[i][k] < riverLevel() + 0.4 ? 1e3 : 0);
  const cost = [options[0].map((y, k) => wet(0, k) + (k === 0 && options[0].some((d) => d > y + 3) ? 20 : 0))], from = [null];
  for (let i = 1; i < pts.length; i++) {
    cost.push([]); from.push([]);
    options[i].forEach((y, k) => {
      let best = Infinity, b = 0;
      options[i - 1].forEach((p, j) => { const c = cost[i - 1][j] + Math.pow(Math.abs(y - p), 1.5); if (c < best) { best = c; b = j; } });
      cost[i][k] = best + wet(i, k); from[i][k] = b;
    });
  }
  const out = [];
  let k = cost.at(-1).indexOf(Math.min(...cost.at(-1)));
  for (let i = pts.length - 1; i >= 0; i--) { out[i] = options[i][k]; if (i) k = from[i][k]; }
  return out;
}

const blend = (list, passes) => {
  for (let p = 0; p < passes; p++) {
    list = list.map((v, i) => {
      const a = list[Math.max(0, i - 1)], c = list[Math.min(list.length - 1, i + 1)];
      return Array.isArray(v) ? [(a[0] + 2 * v[0] + c[0]) / 4, (a[1] + 2 * v[1] + c[1]) / 4] : (a + 2 * v + c) / 4;
    });
  }
  return list;
};
const slide = (list, n, pick) => list.map((_, i) => pick(...list.slice(Math.max(0, i - n), i + n + 1)));

/** A line to travel along: evenly spaced points with rounded corners and a smooth height each. */
export function makeRoute(points, { river = false, round = 2, step = 2, lift = 0, vehicle = false, foot = false } = {}) {
  let pts = [];
  points.forEach((b, i) => {
    if (!i) { pts.push([...b]); return; }
    const a = points[i - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / step));
    if (L < 0.01) return;
    for (let k = 1; k <= n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });
  if (vehicle) { // the ground is only known inside the survey
    const g = terrainGrid(), known = ([x, z]) => x > g.x0 && z > g.z0 && x < g.x0 + (g.cols - 1) * g.step && z < g.z0 + (g.rows - 1) * g.step;
    const from = pts.findIndex(known);
    if (from >= 0) pts = pts.slice(from, pts.findLastIndex(known) + 1);
  }
  if (round) pts = [pts[0], ...blend(pts, round).slice(1, -1), pts.at(-1)];
  let y;
  if (river) y = pts.map(riverLevel);
  else {
    y = pickLevels(pts, lift, vehicle && !foot);
    // Close short gaps where the survey drops away just before a deck begins.
    if (y.some((v, i) => i && Math.abs(v - y[i - 1]) > 1.2)) y = slide(slide(y, 5, Math.max), 5, Math.min);
    y = blend(y, 3);
  }
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, y, s, total: s.at(-1) || 1 };
}

// Finding the levels of every line takes a second, so build_crowd.py keeps the answers, in the order they are asked for.
const baked = await crowdPlan, lines = [];
function line(points, options) {
  const kept = baked?.lines[lines.length], sh = kept ? unpackLine(kept) : makeRoute(points, options);
  lines.push(sh);
  return sh;
}

export function sampleRoute(sh, dist, out = [0, 0, 0]) {
  const d = Math.max(0, Math.min(sh.total, dist));
  const { s } = sh, last = s.length - 1; // points are nearly evenly spaced: a guess and a few steps find the place
  let i = Math.max(1, Math.min(last, Math.ceil((d / sh.total) * last)));
  while (i < last && s[i] < d) i++;
  while (i > 1 && s[i - 1] > d) i--;
  const a = sh.pts[i - 1], b = sh.pts[i], t = (d - sh.s[i - 1]) / ((sh.s[i] - sh.s[i - 1]) || 1);
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = sh.y[i - 1] + (sh.y[i] - sh.y[i - 1]) * t;
  out[2] = a[1] + (b[1] - a[1]) * t;
  return out;
}

// --------------------------------------------------------------------------- building shapes

// Surface finishes: roughness, metalness, share of the body colour, glow after dark.
// See-through parts use the third number for how dark the glass is.
const PAINT = [0.3, 0.05, 1, 0], TRIM = [0.65, 0, 0, 0], GLASS = [0.06, 0.1, 0, 0], RUBBER = [0.92, 0, 0, 0];
const METAL = [0.32, 0.85, 0, 0], CABIN = [0.5, 0, 0, 0], LAMP = [0.15, 0.1, 0, 1], LIT = [0.12, 0, 0, 0.22], PANE = [0.04, 0, 0.6, 0], INSIDE = [0.75, 0, 0, 0.12], TUBE = [0.5, 0, 0, 0.9];

/** Collects coloured, finished surfaces into one geometry. x forward, y up, z to the right. */
class Parts {
  constructor() { this.position = []; this.normal = []; this.color = []; this.finish = []; this.wheel = []; this.spin = [0, 0]; }

  /** Glass goes in a mesh of its own, drawn after everything solid. */
  get clear() { return (this.panes ??= new Parts()); }

  /** rows × columns of points, shaded smoothly unless flat. */
  sheet(rows, hex, finish, { flat = false, flip = false } = {}) {
    const n = rows[0].length, g = new THREE.BufferGeometry(), index = [];
    for (let r = 0; r < rows.length - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const a = r * n + c, b = a + 1, d = a + n, e = d + 1;
        index.push(...(flip ? [a, d, b, b, d, e] : [a, b, d, b, e, d]));
      }
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flat(2), 3));
    g.setIndex(index);
    if (flat) this.add(g.toNonIndexed(), hex, finish, true);
    else { g.computeVertexNormals(); this.add(g.toNonIndexed(), hex, finish); }
  }

  add(g, hex, finish, renormal = false) {
    if (g.index) g = g.toNonIndexed();
    if (renormal || !g.attributes.normal) g.computeVertexNormals();
    const c = new THREE.Color(hex);
    this.position.push(...g.attributes.position.array);
    this.normal.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) { this.color.push(c.r, c.g, c.b); this.finish.push(...finish); this.wheel.push(this.spin[0], this.spin[1], this.spin[2] ?? this.spin[1]); }
  }

  quad(a, b, c, d, hex, finish) { this.sheet([[a, b], [d, c]], hex, finish, { flat: true }); }

  box(x0, x1, y0, y1, z0, z1, hex, finish) {
    this.add(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), hex, finish);
  }

  /** The same on both sides of the vehicle. */
  pair(draw) { for (const s of [1, -1]) draw(s); }

  wheelPair(x, r, half, width = 0.22, rim = '#a7aaad', nuts = 10) {
    this.pair((s) => {
      this.spin = [x, r];
      const turn = (profile, hex, finish) => this.add(new THREE.LatheGeometry(profile.map(([q, d]) => new THREE.Vector2(q, d)), 36).rotateX(Math.PI / 2 * s).translate(x, r, s * half), hex, finish);
      turn([[r * 0.7, -width], [r - 0.03, -width], [r, -width + 0.03], [r, -0.035], [r - 0.012, -0.012], [r * 0.9, 0], [r * 0.72, -0.004]], '#1a1b1c', RUBBER);
      turn([[r * 0.72, -0.004], [r * 0.7, 0.004], [r * 0.67, -0.01], [r * 0.6, -0.05], [r * 0.42, -0.06], [r * 0.36, -0.02], [r * 0.2, -0.015], [r * 0.17, 0.02], [0.001, 0.03]], rim, METAL);
      for (let i = 0; i < nuts; i++) {
        const a = (i / nuts) * Math.PI * 2, hole = new THREE.CircleGeometry(r * 0.055, 10);
        this.add(new THREE.CylinderGeometry(0.014, 0.014, 0.03, 6).rotateX(Math.PI / 2).translate(x + Math.cos(a) * r * 0.28, r + Math.sin(a) * r * 0.28, s * (half - 0.005)), '#5d6062', METAL);
        this.add((s < 0 ? hole.rotateY(Math.PI) : hole).translate(x + Math.cos(a) * r * 0.5, r + Math.sin(a) * r * 0.5, s * (half - 0.052)), '#0a0a0a', RUBBER);
      }
      this.spin = [0, 0];
    });
  }

  build() {
    const g = new THREE.BufferGeometry();
    for (const [name, size] of [['position', 3], ['normal', 3], ['color', 3], ['finish', 4], ['wheel', 3]]) g.setAttribute(name, new THREE.Float32BufferAttribute(this[name], size));
    g.userData.clear = this.panes?.build();
    g.userData.shell = this.shell; g.userData.above = this.above;
    return g;
  }
}

/** A long box body with rounded roof edges, a window band and doors: buses and light-rail cars. */
function coach({ L, W, H, floor, belt, head, skirt, bandColor, stripe, axles = [], wheel = 0.48, doors = [], nose = 0, tail = 0, lamp = true, kneel = 0.12, gangFront, gangRear, roofGear = [], sign, twin }) {
  const P = new Parts(), h = L / 2, w = W / 2;
  const slant = (x, y) => { // the ends lean back above the belt
    const k = Math.max(0, (y - belt) / (H - belt));
    return x > 0 ? h - nose * Math.pow(k, 1.4) : -h + tail * Math.pow(k, 1.4);
  };
  const section = [[floor, 0.985], [floor + 0.14, 1], [belt, 1], [head, 1], [H - 0.26, 0.985], [H - 0.09, 0.93], [H - 0.015, 0.8], [H, 0.5], [H + 0.01, 0]];
  const stations = [0, 0.03, 0.12, 0.3, 0.5, 0.7, 0.88, 0.97, 1];
  const plan = (t) => 1 - 0.1 * Math.pow(Math.abs(t * 2 - 1), 24) * (nose || tail ? 1 : 0.2);
  const point = (t, y, z) => { const a = slant(-1, y), b = slant(1, y); return [a + (b - a) * t, y, z * plan(t)]; };
  const pieces = [[0, 1, skirt], [1, 2, '#ffffff'], [2, 3, '#0c1013'], [3, 8, '#ffffff']];
  P.pair((s) => {
    for (const [i0, i1, hex] of pieces) {
      const glass = hex === '#0c1013';
      (glass ? P.clear : P).sheet(stations.map((t) => section.slice(i0, i1 + 1).map(([y, k]) => point(t, y, s * w * k))), hex, glass ? PANE : PAINT, { flip: s > 0 });
    }
    // Bands of colour, window posts
    const strip = (y0, y1, hex, fin = PAINT) => P.sheet(stations.map((t) => [point(t, y0, s * (w + 0.006)), point(t, y1, s * (w + 0.006))]), hex, fin, { flip: s > 0 });
    strip(floor + 0.14, belt - 0.32, skirt);
    strip(belt - 0.32, belt - 0.24, stripe);
    if (bandColor) strip(head + 0.02, head + 0.2, bandColor);
    const n = Math.round((L - 1.6) / 1.45);
    for (let i = 0; i <= n; i++) {
      const x = -h + 0.8 + ((L - 1.6) * i) / n;
      P.box(x - 0.045, x + 0.045, belt, head, s * w - 0.02, s * w + 0.008, '#15181a', TRIM);
    }
    P.box(-h + 0.7, h - 0.7, belt + (head - belt) * 0.68, belt + (head - belt) * 0.7, s * w - 0.02, s * w + 0.007, '#1a1d1f', TRIM);
    for (const x of axles) {
      P.box(x - wheel - 0.13, x + wheel + 0.13, floor - 0.02, wheel * 2 + 0.12, s * w - 0.05, s * w + 0.009, '#0c0c0d', RUBBER);
    }
  });
  for (const [x, wide, sides] of doors) {
    for (const s of sides) {
      const o = s * (w + 0.012), y0 = floor + 0.05, y1 = head + 0.05;
      P.box(x - wide / 2 - 0.05, x + wide / 2 + 0.05, y0, y1, o - 0.012, o + 0.006, '#1b1e21', TRIM);
      for (const k of [-1, 1]) P.box(x + k * wide * 0.25 - wide * 0.2, x + k * wide * 0.25 + wide * 0.2, y0 + 0.12, y1 - 0.1, o - 0.01, o + 0.013, '#10161a', LIT);
    }
  }
  // Ends
  for (const [e, plain] of [[1, gangFront], [-1, gangRear]]) {
    const face = (y0, y1, inset, hex, fin, out = 0) => P.sheet([0, 0.33, 0.66, 1].map((k) => [-1, -0.7, 0, 0.7, 1].map((t) => {
      const y = y0 + (y1 - y0) * k;
      return [slant(e, y) + e * (0.07 * (1 - t * t) + out - 0.01), y, t * w * 0.9 * (1 - inset)];
    })), hex, fin, { flip: e > 0 });
    if (plain) { P.box(e > 0 ? h - 0.02 : -h - 0.42, e > 0 ? h + 0.42 : -h + 0.02, floor + 0.15, H - 0.14, -w * 0.9, w * 0.9, '#26282b', RUBBER); continue; }
    face(floor, belt - 0.24, 0, skirt, PAINT);
    if (e > 0 || twin) {
      face(belt - 0.24, belt - 0.13, 0, '#ffffff', PAINT);
      face(H - 0.37, H - 0.03, 0, '#ffffff', PAINT);
      P.pair((s) => P.box(slant(e, belt) - 0.04, slant(e, belt) + 0.04, belt - 0.14, belt + 0.25, s * w * 0.88 - 0.05, s * w * 0.88 + 0.05, '#17191b', TRIM));
      const screen = [0, 0.33, 0.66, 1].map((k) => [-1, -0.7, 0, 0.7, 1].map((t) => { const y = belt - 0.14 + (H - 0.36 - belt + 0.14) * k; return [slant(e, y) + e * (0.07 * (1 - t * t) + 0.004), y, t * w * 0.9]; }));
      P.clear.sheet(screen, '#0b0f12', [0.03, 0, 0.35, 0], { flip: e > 0 });
      for (const z of [-0.45, 0.35]) P.box(slant(e, belt) + e * 0.09 - 0.01, slant(e, belt) + e * 0.09 + 0.01, belt - 0.12, belt - 0.09, z - 0.4, z + 0.4, '#0c0c0d', RUBBER); // wipers
      face(H - 0.34, H - 0.12, 0.2, '#080808', CABIN, 0.018);
      if (sign) face(H - 0.3, H - 0.16, 0.34, '#ff9a1f', [0.6, 0, 0, 1], 0.024);
    } else { face(belt - 0.24, H - 0.03, 0, '#ffffff', PAINT); face(belt + 0.35, head, 0.35, '#0b0f12', GLASS, 0.014); }
    P.pair((s) => {
      const z0 = s * w * 0.66, y = floor + 0.44, at = slant(e, y) + e * 0.02;
      const disc = (z, r, out, hex, fin, yy = y) => P.add(new THREE.CylinderGeometry(r, r * 0.92, 0.03, 20).rotateZ(-Math.PI / 2 * e).translate(at + e * out, yy, z), hex, fin);
      if (e > 0 || twin) { // two round lamps and a turn signal in a dark housing
        P.box(at - 0.05, at + 0.05, y - 0.13, y + 0.13, z0 - 0.27, z0 + 0.27, '#101214', TRIM);
        for (const o of [-0.13, 0.11]) { disc(z0 + o, 0.1, 0.045 * 1, '#8f9599', METAL); disc(z0 + o, 0.078, 0.055, '#f4f6f6', LAMP); }
        disc(z0 + s * 0.235, 0.026, 0.05, '#e08a1a', LAMP);
      }
      if (e < 0) for (const [k, hex] of [[0, '#96120f'], [1, '#96120f'], [2, '#c8730f'], [3, '#b9bcbc']]) disc(z0 + s * 0.12, 0.072, 0.055, hex, k === 3 ? PAINT.with(2, 0) : LAMP, y + 0.12 + k * 0.17);
      if (e > 0 && lamp) { // mirrors
        P.box(h - 0.12, h + 0.28, H - 0.62, H - 0.57, s * (w - 0.1) - 0.02, s * (w - 0.1) + 0.02, '#161719', TRIM);
        P.box(h + 0.18, h + 0.3, H - 1.05, H - 0.6, s * (w + 0.02) - 0.13, s * (w + 0.02) + 0.13, '#161719', TRIM);
      }
    });
    P.box(e > 0 ? h - 0.1 : -h - 0.09, e > 0 ? h + 0.09 : -h + 0.1, floor - 0.06, floor + 0.2, -w * 0.88, w * 0.88, '#1c1d1f', TRIM);
  }
  for (const [x0, x1, wide, tall, hex] of roofGear) P.box(x0, x1, H - 0.05, H + tall, -wide / 2, wide / 2, hex ?? '#d9dcde', CABIN);
  P.box(-h + 0.1, h - 0.1, kneel, floor + 0.05, -w * 0.82, w * 0.82, '#121314', RUBBER);
  P.above = P.position.length / 3; // from the air, no wheels either
  for (const x of axles) P.wheelPair(x, wheel, w + 0.005, 0.3, '#8e9194');
  P.shell = P.position.length / 3; // what follows cannot be made out from far away
  // Inside: floor, lit ceiling, poles, seats and some passengers, seen through the windows
  const back = -h + (gangRear ? 0.1 : 0.7), front = h - (gangFront ? 0.1 : 1.9);
  P.box(-h + 0.3, h - 0.4, floor + 0.3, floor + 0.34, -w + 0.06, w - 0.06, '#34373a', INSIDE);
  P.box(-h + 0.3, h - 0.6, H - 0.2, H - 0.17, -w + 0.12, w - 0.12, '#c9ccce', INSIDE);
  P.pair((s) => P.box(-h + 0.5, h - 1.2, H - 0.24, H - 0.2, s * 0.5 - 0.06, s * 0.5 + 0.06, '#fff2dc', TUBE));
  const cloth = ['#4b5a6b', '#6d1022', '#23262a', '#7b8a72', '#a59f93'], skin = ['#d8a988', '#8d5a3c', '#e8c4a4', '#5b3a27'];
  let n = Math.round(L * 7);
  for (let x = back + 0.4; x < front; x += 0.82) {
    P.pair((s) => {
      const y = floor + 0.76;
      P.box(x - 0.2, x + 0.2, y - 0.08, y, s * (w - 0.52) - 0.42, s * (w - 0.52) + 0.42, '#2b3f63', INSIDE);
      P.box(x - 0.26, x - 0.19, y, y + 0.62, s * (w - 0.52) - 0.42, s * (w - 0.52) + 0.42, '#2b3f63', INSIDE);
      n = (n * 73 + 41) % 997;
      if (n % 10 > 3) return;
      const z = s * (w - 0.52 + (n % 3 ? 0.2 : -0.2));
      P.add(new THREE.SphereGeometry(1, 10, 8).scale(0.13, 0.31, 0.21).translate(x - 0.05, y + 0.28, z), cloth[n % 5], INSIDE);
      P.add(new THREE.SphereGeometry(1, 10, 8).scale(0.095, 0.125, 0.08).translate(x, y + 0.73, z), skin[n % 4], INSIDE);
      P.add(new THREE.SphereGeometry(1, 10, 8).scale(0.105, 0.11, 0.09).translate(x - 0.02, y + 0.77, z), '#1c1512', INSIDE);
    });
    if (Math.round(x * 10) % 3 === 0) P.pair((s) => P.box(x - 0.017, x + 0.017, floor + 0.3, H - 0.2, s * 0.38 - 0.017, s * 0.38 + 0.017, '#c8a13a', INSIDE));
  }
  if (!gangFront) P.box(h - 1.1, h - 0.45, floor + 0.3, belt - 0.05, -w + 0.15, w - 0.15, '#17191b', INSIDE); // dashboard
  return P;
}

const MAROON = '#7a0019', GOLD = '#ffb71e';
const BUS = { W: 2.55, H: 3.02, floor: 0.36, belt: 1.32, head: 2.42, skirt: MAROON, stripe: GOLD, nose: 0.2, tail: 0.06, sign: true };
const RAIL = { W: 2.65, H: 3.62, floor: 0.4, belt: 1.5, head: 2.72, skirt: '#0b4ea2', stripe: '#ffc20e', lamp: false, kneel: 0.24 };

/** Every rigid piece that can appear, with its length. Long vehicles are strings of these. */
const PIECES = {
  bus: () => coach({ ...BUS, L: 12.2, axles: [-3.4, 3.55], doors: [[5.35, 1.0, [1]], [-0.4, 1.2, [1]]], roofGear: [[-5.4, -2.6, 1.7, 0.26], [1.2, 2.2, 1.2, 0.12]] }).build(),
  metroBus: () => coach({ ...BUS, L: 12.2, skirt: '#0b3f86', stripe: '#f7c600', bandColor: '#0b3f86', axles: [-3.4, 3.55], doors: [[5.35, 1.0, [1]], [-0.4, 1.2, [1]]], roofGear: [[-5.4, -2.6, 1.7, 0.26], [1.2, 2.2, 1.2, 0.12]] }).build(),
  stepVan, bike: () => bicycle(false), bikeFar: () => bicycle(true), scooter, cart,
  busFront: () => coach({ ...BUS, L: 10.2, axles: [-3.1, 2.5], doors: [[4.3, 1.0, [1]], [-0.6, 1.2, [1]]], gangRear: true, roofGear: [[-1.8, 0.6, 1.7, 0.26]] }).build(),
  busRear: () => coach({ ...BUS, L: 7.4, axles: [-1.2], doors: [[1.8, 1.2, [1]]], gangFront: true, roofGear: [[-3.2, -1, 1.7, 0.28]] }).build(),
  railCab: () => {
    const P = coach({ ...RAIL, L: 10.6, nose: 0.95, doors: [[-1.7, 1.3, [1, -1]], [1.9, 1.3, [1, -1]]], gangRear: true, sign: true, roofGear: [[-4.6, -1.6, 1.9, 0.42, '#c9cdd0'], [-0.6, 2.2, 1.9, 0.36, '#c9cdd0']] });
    for (const x of [1.6, 3.4]) P.wheelPair(x, 0.33, 0.9, 0.12, '#5b5e60', 0);
    P.box(0.9, 4.1, 0.3, 0.55, -1.2, 1.2, '#1b1c1e', RUBBER);
    return P.build();
  },
  railMid: () => {
    const P = coach({ ...RAIL, L: 5.4, gangFront: true, gangRear: true, roofGear: [[-1.9, 1.9, 1.9, 0.3, '#c9cdd0']] });
    for (const x of [-0.9, 0.9]) P.wheelPair(x, 0.33, 0.9, 0.12, '#5b5e60', 0);
    P.shell = P.above = undefined; // the arm on the roof below shows from afar
    // Pantograph folded up to the wire
    const arm = (a, b) => { const d = b.clone().sub(a), L = d.length(); P.add(new THREE.BoxGeometry(0.05, L, 0.05).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), '#3b3e41', METAL); };
    P.pair((s) => { arm(new THREE.Vector3(-0.9, 3.95, s * 0.5), new THREE.Vector3(0.35, 4.7, s * 0.3)); arm(new THREE.Vector3(0.35, 4.7, s * 0.3), new THREE.Vector3(-0.5, 5.4, s * 0.25)); });
    P.box(-0.6, -0.4, 5.38, 5.43, -0.85, 0.85, '#2b2d2f', METAL);
    return P.build();
  },
  riverboat: () => boat('riverboat'), launch: () => boat('launch'), shell: () => boat('shell')
};

const pipe = (P, a, b, r, hex, finish = PAINT, sides = 8) => {
  const A = new THREE.Vector3(...a), d = new THREE.Vector3(...b).sub(A), L = d.length();
  P.add(new THREE.CylinderGeometry(r, r, L, sides, 1, true).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())).translate(A.x + d.x * 0.5, A.y + d.y * 0.5, A.z + d.z * 0.5), hex, finish);
};
const tube = pipe;

/** A parcel company's walk-in van: tall box, short nose, big flat windscreen. */
function stepVan() {
  const P = new Parts(), W = 1.08, H = 2.95, F = 0.62;
  const prof = [[-3.6, 0.5], [3.3, 0.5], [3.44, 0.58], [3.48, 0.8], [3.5, 1.05], [3.5, 1.3], [3.42, 1.42], [2.85, 1.5], [2.62, 2.62], [2.42, 2.88], [2.1, H], [-3.45, H], [-3.6, 2.82]];
  P.pair((s) => { // sides, with the edges rolled in
    const c = [-0.5, 1.7], g = new THREE.Shape(prof.map(([x, y]) => new THREE.Vector2(x + (c[0] - x) * 0.012, y + (c[1] - y) * 0.02)));
    const f = new THREE.ShapeGeometry(g);
    P.add((s < 0 ? f.scale(1, 1, -1) : f).translate(0, 0, s * W), '#ffffff', PAINT, true);
    P.sheet([...prof, prof[0]].map(([x, y]) => [[x + (c[0] - x) * 0.012, y + (c[1] - y) * 0.02, s * W], [x, y, s * (W - 0.05)], [x, y, 0]]), '#ffffff', PAINT, { flip: s > 0 });
    P.box(1.0, 1.95, 0.62, 2.55, s * (W + 0.004) - 0.01, s * (W + 0.004) + 0.01, '#1a1c1e', TRIM);
    P.box(1.06, 1.9, 1.42, 2.45, s * (W + 0.012) - 0.006, s * (W + 0.012) + 0.006, '#0b0f12', GLASS);
    P.box(1.04, 1.92, 0.66, 1.36, s * (W + 0.012) - 0.006, s * (W + 0.012) + 0.006, '#ffffff', PAINT);
    P.box(2.1, 2.5, 1.5, 2.35, s * (W + 0.004) - 0.006, s * (W + 0.004) + 0.006, '#0b0f12', GLASS);
    P.box(-3.4, 0.85, 1.28, 1.34, s * (W + 0.008) - 0.008, s * (W + 0.008) + 0.008, '#9a9da0', METAL); // rub rail
    for (const x of [-2.15, 2.2]) P.add(new THREE.CircleGeometry(0.5, 26).rotateY(s < 0 ? Math.PI : 0).translate(x, 0.45, s * (W + 0.003)), '#0a0a0b', RUBBER);
    P.box(2.62, 2.72, 1.75, 2.3, s * (W + 0.24) - 0.1, s * (W + 0.24) + 0.1, '#141617', TRIM); tube(P, [2.6, 2.1, s * W], [2.66, 2.1, s * (W + 0.2)], 0.018, '#141617', TRIM);
    P.box(3.44, 3.53, 1.05, 1.27, s * 0.78 - 0.17, s * 0.78 + 0.17, '#f4f6f6', LAMP);
    P.box(3.44, 3.52, 1.05, 1.27, s * 1.0 - 0.03, s * 1.0 + 0.03, '#e08a1a', LAMP);
    P.box(-3.64, -3.58, 1.0, 1.3, s * 0.93 - 0.07, s * 0.93 + 0.07, '#96120f', LAMP);
    P.box(-3.64, -3.58, 2.68, 2.76, s * 0.6 - 0.05, s * 0.6 + 0.05, '#96120f', LAMP);
  });
  P.quad([2.858, 1.52, -0.98], [2.858, 1.52, 0.98], [2.64, 2.56, 0.95], [2.64, 2.56, -0.95], '#0b0f12', GLASS);
  P.box(3.46, 3.52, 1.05, 1.24, -0.52, 0.52, '#16181a', TRIM);
  P.box(3.3, 3.62, 0.55, 0.78, -1.05, 1.05, '#26282a', TRIM); P.box(-3.78, -3.56, 0.5, 0.66, -1.05, 1.05, '#26282a', TRIM);
  P.box(-3.615, -3.59, 0.75, 2.62, -0.8, 0.8, '#d6d8d8', PAINT); for (let y = 0.95; y < 2.6; y += 0.24) P.box(-3.622, -3.61, y, y + 0.02, -0.78, 0.78, '#8f9294', TRIM);
  P.box(-3.63, -3.61, 0.78, 0.9, -0.2, 0.2, '#c9d0d8', TRIM);
  P.box(-3.4, 3.2, 0.28, 0.56, -0.8, 0.8, '#0d0e0f', RUBBER);
  P.above = P.position.length / 3;
  P.wheelPair(-2.15, 0.43, 1.1, 0.27, '#d9dbdb'); P.wheelPair(2.2, 0.43, 1.1, 0.24, '#d9dbdb');
  return P.build();
}

const spokes = (P, x, r, far, z = 0) => { // a bicycle wheel
  if (far) { P.add(new THREE.TorusGeometry(r - 0.022, 0.02, 3, 12).translate(x, r, z), '#1d1d1f', RUBBER); return; }
  P.spin = [x, r, r];
  P.add(new THREE.TorusGeometry(r - 0.018, 0.017, 7, 36).translate(x, r, z), '#141415', RUBBER);
  P.add(new THREE.TorusGeometry(r - 0.043, 0.010, 5, 36).translate(x, r, z), '#a9acae', METAL);
  P.add(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 10).rotateX(Math.PI / 2).translate(x, r, z), '#8f9294', METAL);
  for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2 + (i % 2 ? 0.12 : -0.12), b = (i / 20) * Math.PI * 2; tube(P, [x + Math.cos(a) * 0.02, r + Math.sin(a) * 0.02, z + (i % 2 ? 0.03 : -0.03)], [x + Math.cos(b) * (r - 0.045), r + Math.sin(b) * (r - 0.045), z], 0.0013, '#b9bcbe', METAL, 3); }
  P.spin = [0, 0];
};

/** Saddle at 0.94 m, cranks 17 cm about (-0.07, 0.28), one turn of them for 5 m of road: people.json's "cycle" fits this. */
function bicycle(far) {
  const P = new Parts(), tube = far ? (P_, a, b, r, colour, finish) => r > 0.0075 && pipe(P_, a, b, r, colour, finish, 3) : pipe, hex = '#ffffff', bb = [-0.07, 0.28, 0], seat = [-0.21, 0.76, 0], head = [0.33, 0.86, 0], low = [0.37, 0.70, 0], rear = [-0.51, 0.34], front = [0.53, 0.34];
  spokes(P, ...rear, far); spokes(P, ...front, far);
  tube(P, bb, seat, 0.016, hex); tube(P, bb, low, 0.019, hex); tube(P, seat, head, 0.016, hex); tube(P, low, [0.32, 0.92, 0], 0.02, hex);
  P.pair((s) => { tube(P, [...rear, s * 0.055], [-0.07, 0.28, s * 0.035], 0.009, hex); tube(P, [...rear, s * 0.055], [-0.20, 0.74, s * 0.02], 0.008, hex); tube(P, [...front, s * 0.05], [0.385, 0.67, s * 0.045], 0.011, hex); });
  tube(P, seat, [-0.245, 0.89, 0], 0.013, '#26282a', METAL);
  P.add(new THREE.SphereGeometry(1, far ? 6 : 14, far ? 3 : 8).scale(0.15, 0.03, 0.075).translate(-0.27, 0.915, 0), '#121314', RUBBER); if (!far) P.add(new THREE.SphereGeometry(1, 10, 6).scale(0.12, 0.022, 0.028).translate(-0.14, 0.918, 0), '#121314', RUBBER);
  tube(P, [0.32, 0.92, 0], [0.31, 1.0, 0], 0.014, '#26282a', METAL); tube(P, [0.31, 1.0, 0], [0.37, 1.02, 0], 0.014, '#26282a', METAL);
  P.pair((s) => { tube(P, [0.37, 1.02, 0], [0.35, 1.04, s * 0.17], 0.012, '#26282a', METAL); tube(P, [0.35, 1.04, s * 0.17], [0.29, 1.035, s * 0.29], 0.014, '#121314', RUBBER); tube(P, [0.35, 1.03, s * 0.2], [0.36, 0.99, s * 0.27], 0.005, '#26282a', METAL, 4); });
  P.box(0.385, 0.42, 0.93, 0.98, -0.025, 0.025, '#f4f6f6', LAMP); P.box(-0.31, -0.285, 0.8, 0.84, -0.02, 0.02, '#96120f', LAMP);
  tube(P, [-0.51, 0.36, 0.05], [-0.07, 0.36, 0.05], 0.004, '#3a3c3e', METAL, 4); tube(P, [-0.51, 0.31, 0.05], [-0.07, 0.19, 0.05], 0.004, '#3a3c3e', METAL, 4);
  P.spin = [-0.07, 0.28, 5 / (Math.PI * 2)];
  if (!far) P.add(new THREE.TorusGeometry(0.085, 0.006, 4, 24).translate(-0.07, 0.28, 0.05), '#6b6e70', METAL);
  if (!far) P.pair((s) => { tube(P, [-0.07, 0.28, s * 0.075], [-0.07, 0.28 + s * 0.17, s * 0.085], 0.010, '#77797b', METAL, 6); P.box(-0.115, -0.025, 0.28 + s * 0.17 - 0.012, 0.28 + s * 0.17 + 0.012, s * 0.135 - 0.05, s * 0.135 + 0.05, '#1a1b1d', RUBBER); });
  P.spin = [0, 0];
  return P.build();
}

/** Shared e-scooter: deck 16 cm up, grips at 1.12 m. */
function scooter() {
  const P = new Parts();
  for (const x of [-0.5, 0.46]) { P.spin = [x, 0.125, 0.125]; P.add(new THREE.TorusGeometry(0.092, 0.033, 8, 24).translate(x, 0.125, 0), '#141415', RUBBER); P.add(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 14).rotateX(Math.PI / 2).translate(x, 0.125, 0), '#8f9294', METAL); P.spin = [0, 0]; }
  P.box(-0.42, 0.26, 0.09, 0.155, -0.09, 0.09, '#ffffff', PAINT); P.box(-0.4, 0.22, 0.155, 0.162, -0.08, 0.08, '#17181a', RUBBER);
  tube(P, [0.24, 0.13, 0], [0.41, 0.32, 0], 0.03, '#ffffff'); tube(P, [0.42, 0.24, 0], [0.32, 1.1, 0], 0.028, '#ffffff'); tube(P, [0.46, 0.13, 0.05], [0.42, 0.28, 0.045], 0.012, '#26282a', METAL); tube(P, [0.46, 0.13, -0.05], [0.42, 0.28, -0.045], 0.012, '#26282a', METAL);
  tube(P, [0.32, 1.1, -0.26], [0.32, 1.1, 0.26], 0.016, '#121314', RUBBER); P.box(0.345, 0.375, 0.94, 0.99, -0.02, 0.02, '#f4f6f6', LAMP); P.box(-0.64, -0.62, 0.2, 0.24, -0.03, 0.03, '#96120f', LAMP);
  P.sheet([[-0.4, 0.24], [-0.52, 0.27], [-0.63, 0.22]].map(([x, y]) => [[x, y, -0.04], [x, y, 0.04]]), '#1a1b1d', TRIM);
  return P.build();
}

/** Facilities crews' electric utility cart: open cab, flat bed, amber light. */
function cart() {
  const P = new Parts();
  P.box(-1.5, 0.45, 0.38, 0.5, -0.62, 0.62, '#232527', TRIM); P.box(0.45, 1.05, 0.3, 0.4, -0.6, 0.6, '#232527', TRIM);
  P.pair((s) => P.sheet([[1.05, 0.42], [1.48, 0.45], [1.52, 0.62], [1.38, 0.86], [1.05, 0.98]].map(([x, y]) => [[x, y, s * 0.62], [x, y, 0]]), '#ffffff', PAINT, { flip: s < 0 }));
  P.pair((s) => { P.add(new THREE.ShapeGeometry(new THREE.Shape([[0.95, 0.4], [1.48, 0.45], [1.52, 0.62], [1.38, 0.86], [1.05, 0.98], [0.95, 0.98]].map(([x, y]) => new THREE.Vector2(x, y)))).translate(0, 0, s * 0.62), '#ffffff', PAINT); P.box(1.44, 1.5, 0.6, 0.72, s * 0.42 - 0.08, s * 0.42 + 0.08, '#f4f6f6', LAMP); P.box(-1.54, -1.5, 0.6, 0.7, s * 0.5 - 0.05, s * 0.5 + 0.05, '#96120f', LAMP); tube(P, [1.02, 0.95, s * 0.58], [0.78, 1.86, s * 0.56], 0.02, '#1a1b1d', TRIM); tube(P, [-0.2, 0.5, s * 0.58], [-0.22, 1.86, s * 0.56], 0.02, '#1a1b1d', TRIM); });
  P.box(-0.35, 0.95, 1.86, 1.92, -0.64, 0.64, '#e9e9e4', PAINT); P.box(-0.05, 0.42, 0.5, 0.8, -0.56, 0.56, '#e9e9e4', PAINT); P.box(-0.03, 0.42, 0.8, 0.88, -0.54, 0.54, '#23262a', CABIN); P.box(-0.14, -0.04, 0.84, 1.3, -0.54, 0.54, '#23262a', CABIN);
  P.box(-1.5, -0.28, 0.62, 0.68, -0.66, 0.66, '#3a3d40', TRIM); P.pair((s) => P.box(-1.5, -0.28, 0.68, 0.9, s * 0.65 - 0.015, s * 0.65 + 0.015, '#ffffff', PAINT)); P.box(-1.51, -1.48, 0.68, 0.9, -0.65, 0.65, '#ffffff', PAINT);
  P.box(-1.3, -0.8, 0.68, 1.2, -0.5, 0, '#4c5054', RUBBER); P.box(-1.2, -0.5, 0.68, 0.95, 0.1, 0.55, '#b0651f', RUBBER);
  tube(P, [0.9, 0.95, -0.28], [0.68, 1.1, -0.28], 0.015, '#1a1b1d', TRIM); P.add(new THREE.TorusGeometry(0.17, 0.014, 6, 20).rotateY(Math.PI / 2).rotateZ(0.5).translate(0.66, 1.11, -0.28), '#1a1b1d', RUBBER);
  P.add(new THREE.CylinderGeometry(0.05, 0.06, 0.1, 12).translate(-0.2, 1.97, 0), '#e08a1a', LAMP);
  P.wheelPair(-1.05, 0.27, 0.62, 0.2, '#d9dbdb', 5); P.wheelPair(1.08, 0.27, 0.6, 0.18, '#d9dbdb', 5);
  return P.build();
}

/** A hull with a pointed or square bow, and what stands on it. */
function boat(kind) {
  const P = new Parts();
  const hull = (L, W, D, hex, deck, bluff) => {
    const st = Array.from({ length: 17 }, (_, i) => i / 16);
    const half = (t) => (W / 2) * Math.pow(Math.min(1, (1 - t) * bluff + 0.03), 0.6) * Math.min(1, 0.8 + t * 3);
    P.pair((s) => P.sheet(st.map((t) => [[-0.35, 0.55], [0, 0.86], [D * 0.5, 0.96], [D, 1]].map(([y, k]) => [(t - 0.5) * L + (y > 0 ? t * y * 0.25 : 0), y + (y > 0 ? Math.pow(t, 6) * D * 0.35 : 0), s * half(t) * k])), hex, PAINT, { flip: s > 0 }));
    P.sheet(st.map((t) => [-1, 0, 1].map((k) => [(t - 0.5) * L + t * D * 0.25, D + Math.pow(t, 6) * D * 0.35 - 0.04, k * half(t)])), deck, CABIN);
    P.sheet([[-0.35, 0.55], [D, 1]].map(([y, k]) => [-1, 1].map((q) => [-L / 2, y, q * k * half(0)])), hex, PAINT, { flip: false });
    P.sheet([[-0.35, 0.55], [0, 0.86], [D * 0.5, 0.96], [D, 1]].map(([y, k]) => [-1, 1].map((q) => [L / 2 + (y > 0 ? y * 0.25 : 0), y + (y > 0 ? D * 0.35 : 0), q * k * half(1)])), hex, PAINT); // stem
  };
  const house = (x0, x1, y0, y1, w, hex, roof) => {
    P.box(x0, x1, y0, y1, -w, w, hex, CABIN);
    P.box(x0 - 0.35, x1 + 0.35, y1, y1 + 0.12, -w - 0.5, w + 0.5, roof, CABIN);
    const n = Math.round((x1 - x0) / 1.6), h = y1 - y0;
    P.pair((s) => { for (let i = 0; i < n; i++) { const x = x0 + ((i + 0.5) / n) * (x1 - x0); P.box(x - 0.5, x + 0.5, y0 + h * 0.38, y0 + h * 0.8, s * w - 0.02, s * w + 0.02, '#141c22', LIT); } });
    for (const x of [x0, x1]) P.box(x - 0.02, x + 0.02, y0 + h * 0.38, y0 + h * 0.8, -w * 0.8, w * 0.8, '#141c22', LIT);
  };
  const rail = (x0, x1, y, w) => P.pair((s) => {
    for (const k of [0.5, 1]) P.box(x0, x1, y + k - 0.02, y + k + 0.02, s * w - 0.02, s * w + 0.02, '#f3f3ef', CABIN);
    for (let x = x0; x <= x1; x += 1.5) P.box(x - 0.025, x + 0.025, y, y + 1, s * w - 0.025, s * w + 0.025, '#f3f3ef', CABIN);
  });
  if (kind === 'riverboat') {
    hull(32, 8.6, 1.3, '#f1ede2', '#8a7a62', 3);
    house(-11, 9, 1.3, 3.8, 3.4, '#f7f5ee', '#e4e0d4'); rail(-13, 12, 1.3, 4.1);
    house(-10, 6, 3.95, 6.3, 2.9, '#fbfaf5', '#7a1f24'); rail(-11, 9, 3.95, 3.7);
    house(2, 5, 6.45, 8.4, 1.5, '#fbfaf5', '#7a1f24');
    P.pair((s) => P.add(new THREE.CylinderGeometry(0.26, 0.3, 4.4, 14).translate(7.4, 8.4, s * 1.7), '#1b1c1e', CABIN));
    P.spin = [-15.3, 1.6];
    for (let i = 0; i < 12; i++) P.add(new THREE.BoxGeometry(0.08, 0.5, 5.4).translate(0, 2, 0).rotateZ((i / 12) * Math.PI * 2).translate(-15.3, 1.6, 0), '#b5352b', PAINT);
    P.pair((s) => { P.add(new THREE.TorusGeometry(2, 0.07, 6, 28).translate(-15.3, 1.6, s * 2.6), '#b5352b', PAINT); });
    P.spin = [0, 0];
  } else if (kind === 'shell') { // a rowing eight: 17.6 m long, 57 cm wide, oars on alternate sides
    const st = Array.from({ length: 41 }, (_, i) => i / 40), half = (t) => 0.285 * Math.pow(Math.sin(Math.PI * Math.min(0.999, Math.max(0.001, t))), 0.55);
    const under = [[-0.13, 0.05], [-0.09, 0.6], [0.02, 0.92], [0.15, 1]];
    P.pair((s) => P.sheet(st.map((t) => under.map(([y, k]) => [(t - 0.5) * 17.6, y + 0.08 * Math.pow(Math.abs(t * 2 - 1), 6), s * half(t) * k])), '#f3f3f0', [0.2, 0, 0, 0], { flip: s > 0 }));
    for (const [a, b, y] of [[0, 0.15, 0.17], [0.86, 1, 0.17], [0.15, 0.86, 0.06]]) P.sheet([0, 0.25, 0.5, 0.75, 1].map((k) => { const t = a + (b - a) * k; return [-1, 0, 1].map((q) => [(t - 0.5) * 17.6, y + 0.06 * Math.pow(Math.abs(t * 2 - 1), 6), q * half(t) * 0.96]); }), y > 0.1 ? MAROON : '#26282a', CABIN);
    for (let i = 0; i < 8; i++) {
      const x = 4.9 - i * 1.3, s = i % 2 ? 1 : -1;
      P.box(x - 0.14, x + 0.14, 0.2, 0.225, -0.15, 0.15, '#1b1c1e', TRIM);
      for (const d of [-0.32, 0.12]) P.add(new THREE.CylinderGeometry(0.013, 0.013, 0.62, 6).rotateX(Math.PI / 2).rotateY(s * -d * 0.9).translate(x - 0.62 + d * 0.5, 0.24, s * 0.53), '#c3c6c8', METAL);
      P.spin = [x - 0.62, s > 0 ? -1 : -2];
      P.add(new THREE.CylinderGeometry(0.021, 0.021, 3.55, 8).rotateX(Math.PI / 2).translate(x - 0.62, 0.36, s * (0.8 + 0.72)), '#e9e9e4', CABIN);
      P.add(new THREE.BoxGeometry(0.03, 0.23, 0.52).translate(x - 0.62, 0.36, s * (0.8 + 2.55)), MAROON, CABIN);
      P.spin = [0, 0];
    }
  } else { // coach launch
    hull(8, 2.3, 0.62, MAROON, '#d8d4c8', 2.6);
    P.box(-0.6, 0.5, 0.55, 1.2, -0.4, 0.4, '#f1f1ee', CABIN);
    P.clear.quad([0.55, 1.15, -0.5], [0.55, 1.15, 0.5], [0.3, 1.6, 0.45], [0.3, 1.6, -0.45], '#1b242a', [0.04, 0, 0.3, 0]);
    P.box(-1.15, -0.75, 0.55, 0.92, -0.75, 0.75, '#e6e3da', CABIN);
    P.box(-4.2, -3.7, 0.3, 1.25, -0.22, 0.22, '#1a1b1d', CABIN);
  }
  return P.build();
}

export const actorUniforms = { uNight: { value: 0 } };
const COATS = [new THREE.Color('#f1f1ee')];

function vehicleMaterial(glass = false) {
  const mat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 1, metalness: 1, clearcoat: glass ? 0 : 1, clearcoatRoughness: 0.06, side: THREE.DoubleSide, ...(glass ? { transparent: true, premultipliedAlpha: true, depthWrite: false } : {}) });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, actorUniforms);
    s.vertexShader = `attribute vec4 finish; attribute vec3 wheel; varying vec4 vFinish;
      #ifdef USE_INSTANCING
      attribute vec2 roll;
      #endif
      ${s.vertexShader}`
      .replace('#include <color_vertex>', `vColor = color; vFinish = finish;
        #ifdef USE_INSTANCING_COLOR
        vColor *= mix(vec3(1.0), instanceColor, finish.z);
        #endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
        if (wheel.y > 0.0) { vec2 q = position.xy - wheel.xy; float c = cos(roll.x / wheel.z), n = sin(roll.x / wheel.z); transformed.xy = wheel.xy + vec2(c * q.x + n * q.y, c * q.y - n * q.x); }
        else if (wheel.y < 0.0) { // an oar: swings about its rowlock, one stroke every 9 m, and lifts on the way back
          float side = wheel.y > -1.5 ? 1.0 : -1.0, t = fract(roll.x / 9.0), k = 0.5 - 0.5 * cos(6.2832 * t), a = 0.85 - 1.4 * k, out_ = position.z * side - 0.8;
          transformed.x = position.x + out_ * sin(a); transformed.z = side * (0.8 + out_ * cos(a)) + (position.x - wheel.x) * sin(a) * -side;
          transformed.y += out_ * (t < 0.5 ? -0.17 : -0.17 + 0.2 * sin(6.2832 * (t - 0.5)));
        }
        #endif`);
    s.fragmentShader = `uniform float uNight; varying vec4 vFinish;\n${s.fragmentShader}`
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;')
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>${glass ? '' : '\nmaterial.clearcoat = vFinish.z;'}`)
      .replace('#include <lights_fragment_maps>', SURROUNDINGS)
      .replace('#include <emissivemap_fragment>', glass ? '' : 'totalEmissiveRadiance += (vFinish.w > 0.5 ? diffuseColor.rgb * (0.06 + 1.6 * uNight) : (vFinish.w < 0.2 ? diffuseColor.rgb * 0.85 : vec3(1.0, 0.82, 0.55) * 0.02) * vFinish.w * uNight);');
    if (glass) s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = mix(vFinish.z, 1.0, 0.6 * pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 4.0));').replace('#include <premultiplied_alpha_fragment>', '');
  };
  mat.customProgramCacheKey = () => `coach${glass}`;
  return mat;
}

// Length and height of the car models (vehicles.json), needed before they have loaded
const CAR_SIZES = { sedan: [4.86, 1.445], suv: [4.64, 1.69], hatch: [4.27, 1.49], pickup: [5.88, 1.95], minivan: [5.16, 1.745], van: [5.6, 2.5] };
const kit = {
  car: (type) => ({ W: 1.9, L: CAR_SIZES[type][0], Hh: CAR_SIZES[type][1], model: type, pieces: [[type, 0]] }),
  bus: { L: 12.2, W: 2.55, Hh: 3.2, pieces: [['bus', 0]] },
  metro: { L: 12.2, Hh: 3.2, W: 2.55, pieces: [['metroBus', 0]] }, truck: { L: 7.2, Hh: 2.95, W: 2.2, pieces: [['stepVan', 0]] },
  bike: { L: 1.7, Hh: 1.7, W: 0.6, pieces: [['bike', 0]] }, scooter: { L: 1.2, Hh: 1.8, W: 0.5, pieces: [['scooter', 0]] }, cart: { L: 3.1, Hh: 1.95, W: 1.3, pieces: [['cart', 0]] },
  artic: { L: 18.3, W: 2.55, Hh: 3.2, pieces: [['busFront', 4.05], ['busRear', -5.15]] },
  train: { L: 56, W: 2.65, Hh: 5.4, pieces: [14.2, -14.2].flatMap((o) => [['railCab', o + 8.4], ['railMid', o], ['railCab', o - 8.4, true]]) },
  riverboat: { L: 34, Hh: 8.5, pieces: [['riverboat', 0]] }, shell: { L: 17.6, Hh: 1.2, pieces: [['shell', 0]] }, launch: { L: 8, Hh: 1.8, pieces: [['launch', 0]] }
};

// --------------------------------------------------------------------------- the fleet

const RIVER = [
  [-914.7, -436.3], [-825.1, -413.3], [-764.5, -390.3], [-691.4, -352.2], [-659.4, -322.0],
  [-617.0, -275.2], [-605.1, -250.5], [-581.9, -201.8], [-548.1, -109.9], [-534.5, -19.7],
  [-539.1, 65.2], [-543.0, 124.7], [-532.5, 207.0], [-509.2, 341.1], [-485.7, 420.5],
  [-477.2, 434.0], [-469.5, 446.1], [-445.8, 483.5], [-419.9, 510.5], [-394.4, 537.2],
  [-358.6, 561.3], [-325.0, 583.8], [-266.2, 612.1], [-240.4, 624.5], [-129.2, 652.6],
  [-9.0, 674.3], [99.4, 704.8], [245.6, 755.4], [353.3, 809.8], [428.3, 861.9]
];
// No barges: the Upper St. Anthony Falls lock closed for good on 10 June 2015 and commercial traffic through this
// reach ended with it. What is left are the university's rowing crews, small launches and an excursion boat
// that lands at Bohemian Flats.
const BOATS = [
  { id: 'BOAT:1', name: 'Excursion', long: 'Sightseeing sternwheeler from Bohemian Flats', kind: 'riverboat', dist: 160, speed: 2.8, dir: 1, dest: 'Bohemian Flats landing' },
  { id: 'BOAT:2', name: 'Eight A', long: 'Rowing eight at practice', kind: 'shell', dist: 560, speed: 3.9, dir: 1, dest: 'East River Flats boathouse' },
  { id: 'BOAT:3', name: 'Coach', long: 'Rowing coach’s launch', kind: 'launch', dist: 530, speed: 3.9, dir: 1, dest: 'East River Flats boathouse', side: 9 },
  { id: 'BOAT:4', name: 'Eight B', long: 'Rowing eight at practice', kind: 'shell', dist: 940, speed: 3.6, dir: -1, dest: 'Washington Avenue Bridge', side: -7 }
];

/** People aboard: [forward, up, right], facing, clip. */
function crew(v) {
  const kind = v.K.pieces[0][0], out = [], maroon = '#6d1022', black = '#17181b';
  const add = (at, face, clip, extra = {}) => out.push({ ride: v, at, face, clip, ...extra });
  if (kind === 'bike') add([0, 0, 0], 0, 'cycle', { beat: () => (v.roll / 5) % 1, title: 'Cyclist', tip: 'On the way to campus' });
  else if (kind === 'scooter') add([-0.08, 0.162, 0], 0, 'scoot', { title: 'Scooter rider', tip: 'On a shared scooter' });
  else if (kind === 'cart') add([0.24, 0.43, -0.28], 0, 'sit', { size: 1, title: 'Facilities crew', tip: 'Off to a job' });
  else if (kind === 'shell') {
    for (let i = 0; i < 8; i++) add([4.9 - i * 1.3, 0.0, 0], Math.PI, 'row', { colours: [maroon, black, '#2a1b12', black], print: 0, beat: () => (v.roll / 9) % 1, size: 1 });
    add([-5.75, -0.3, 0], 0, 'sit', { colours: [maroon, black, '#2a1b12', black], size: 0.95 });
  } else if (kind === 'launch') { add([-0.9, 0.46, 0], 0, 'sit', { colours: [maroon, '#24344f', '#3a2618', black] }); add([-0.95, 0.46, 0.5], 0, 'sit'); } else {
    for (let i = 0; i < 9; i++) add([-10 + i * 2.1, i % 2 ? 1.42 : 4.07, (i % 4 < 2 ? 1 : -1) * (i % 2 ? 3.75 : 3.25)], (i % 4 < 2 ? 1 : -1) * 1.57, ['idle', 'phone', 'pockets', 'talk'][i % 4]);
  }
  return out;
}

function buildFleet(data, stops) {
  const fleet = [];
  const dwell = (sh, test) => { // distances along a route at which to stop
    const at = [];
    for (const st of stops.filter(test)) {
      let best = 40, d = 0;
      sh.pts.forEach(([x, z], i) => { const k = Math.hypot(x - st.x, z - st.z); if (k < best) { best = k; d = sh.s[i]; } });
      if (best < 40) at.push(d);
    }
    return at;
  };
  for (const r of data.transitRoutes ?? []) {
    if (!r.points || r.points.length < 2) continue;
    if (r.type === 'traffic') continue; // traffic.json has these
    const sh = line(r.points, r.type === 'light_rail' ? { round: 6, vehicle: true } : { round: 3, lift: ROAD_Y, vehicle: true });
    if (sh.total < 50) continue;
    if (r.type === 'light_rail') {
      const west = r.id.endsWith('wb');
      sh.halts = dwell(sh, (s) => s.routes.includes('Green Line'));
      const K = { ...kit.train, r: { name: 'Green', long: 'METRO Green Line LRT', color: METRO_BLUE } };
      for (let i = 0; i < 2; i++) {
        fleet.push({
          id: `LRV:${901 + i + (west ? 10 : 0)}`, kind: 'transit', subKind: 'Light rail train',
          dest: west ? 'Target Field · Mpls' : 'Union Depot · St. Paul', nextStop: west ? 'West Bank Station' : 'East Bank Station',
          K, sh, dist: (sh.total / 2) * i + (west ? 180 : 40), cruise: 13, rail: true
        });
      }
    } else if (r.type === 'campus_bus') {
      const route = r.id.slice(4), isArtic = route === '121';
      const color = { 121: '#7A0019', 122: '#9e1b24' }[route] ?? '#b83728';
      const K = { ...(isArtic ? kit.artic : kit.bus), r: { name: route, long: r.name.replace(/^Route \d+ /, ''), color } };
      const count = isArtic ? 5 : 3, back = r.returnPoints?.length > 1 ? line(r.returnPoints, { round: 3, lift: ROAD_Y, vehicle: true }) : null;
      for (const way of [sh, back]) if (way) way.halts = dwell(way, (s) => s.routes.includes(route));
      for (let i = 0; i < count; i++) {
        const inbound = back && i % 2 === 1, trip = inbound ? back : sh;
        fleet.push({
          id: `UMN:${2100 + i + Number(route)}`, kind: 'transit', subKind: isArtic ? 'Articulated Campus Shuttle' : 'UMN Campus Circulator',
          dest: { 121: 'St. Paul Student Center / West Bank', 122: 'University Ave & Dinkytown Loop' }[route] ?? '4th St & Superblock Circulator',
          nextStop: isArtic ? 'Coffman Memorial Union' : 'Jones-Eddy Circle',
          K, sh: trip, nextTrip: inbound ? sh : back, dist: (trip.total / count) * (i + 0.5), cruise: 9.5 + (i % 2),
          pingPong: !back, dirSign: i % 2 ? -1 : 1
        });
      }
    }
  }
  fleet.push(...roadUsers(kit, line, ROAD_Y));
  const river = line(RIVER, { river: true, round: 12 });
  for (const b of BOATS) {
    fleet.push({
      id: b.id, kind: 'boat', subKind: b.long, dest: b.dest, K: { ...kit[b.kind], r: { name: b.name, long: b.long, color: '#2b5b75' } },
      side: b.side ?? 0, sh: river, dist: b.dist, cruise: b.speed, pingPong: true, dirSign: b.dir
    });
  }
  return fleet;
}

const start = (list) => {
  for (const v of list) Object.assign(v, { speed: v.cruise, roll: 0, wait: 0, pose: v.K.pieces.map(() => ({ p: [0, 0, 0], yaw: 0, pitch: 0 })), lat: 0, swing: 0, active: true, gap: Infinity, lead: 0, eager: v.eager ?? 1 });
  return list;
};

// --- traffic signals: the same clockwork as the lamps in props.js
const RED_FROM = 28.5, AMBER_FROM = 25, CYCLE = 60;
const signalAt = (light, now) => (Math.floor(now / 500) / 2 + light.junction * 11 + light.phase * 30) % CYCLE;

/** Where a route meets signals that face its traffic: distances of the stop lines, for travel in one direction. */
function stopLines(sh, junctions, sign) {
  const out = [];
  const box = (sh.box ??= sh.pts.reduce((b, [x, z]) => [Math.min(b[0], x), Math.max(b[1], x), Math.min(b[2], z), Math.max(b[3], z)], [1e9, -1e9, 1e9, -1e9]));
  for (const { x, z, poles, id } of junctions) {
    if (x < box[0] - 15 || x > box[1] + 15 || z < box[2] - 15 || z > box[3] + 15) continue;
    let best = 15, i = -1;
    sh.pts.forEach(([px, pz], k) => { const d = Math.hypot(px - x, pz - z); if (d < best) { best = d; i = k; } });
    if (i < 0) continue;
    const a = sh.pts[Math.max(0, i - 4)], b = sh.pts[Math.min(sh.pts.length - 1, i + 4)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, hx = ((b[0] - a[0]) / L) * sign, hz = ((b[1] - a[1]) / L) * sign;
    let face = -0.6, phase = null, near = 0;
    for (const [px, pz, yaw, , , ph] of poles) {
      const against = Math.sin(yaw) * hx + Math.cos(yaw) * hz;
      if (against < face) { face = against; phase = ph; }
      near = Math.min(near, (px - sh.pts[i][0]) * hx + (pz - sh.pts[i][1]) * hz);
    }
    if (phase !== null) out.push({ at: sh.s[i] + sign * (Math.max(near, -20) - 2.5), junction: id, phase });
  }
  return out;
}

async function fitSignals(fleet) {
  const { signals = [] } = await fetch('./props.json').then((r) => r.json()), at = new Map();
  for (const p of signals) { if (!at.has(p[4])) at.set(p[4], []); at.get(p[4]).push(p); }
  const junctions = [...at].map(([id, poles]) => ({ id, poles, x: poles.reduce((a, p) => a + p[0], 0) / poles.length, z: poles.reduce((a, p) => a + p[1], 0) / poles.length }));
  for (const v of fleet) if (v.kind !== 'boat' && !v.rail) for (const sh of [v.sh, v.nextTrip]) if (sh && !sh.lights) sh.lights = { 1: stopLines(sh, junctions, 1), '-1': stopLines(sh, junctions, -1) };
}

const tmp = [0, 0, 0], tmp2 = [0, 0, 0];

/** Pose of a rigid piece whose middle is at distance d along the route. */
function poseAt(sh, d, reach, sign, pose) {
  const f = sampleRoute(sh, d + reach, tmp), b = sampleRoute(sh, d - reach, tmp2);
  const dx = (f[0] - b[0]) * sign, dz = (f[2] - b[2]) * sign, dy = (f[1] - b[1]) * sign;
  pose.p[0] = (f[0] + b[0]) / 2; pose.p[1] = (f[1] + b[1]) / 2; pose.p[2] = (f[2] + b[2]) / 2;
  pose.yaw = -Math.atan2(dz, dx);
  pose.pitch = Math.atan2(dy, Math.hypot(dx, dz));
}

function advance(v, dt, now) {
  const sign = v.pingPong && v.dirSign === -1 ? -1 : 1;
  let want = v.cruise;
  if (v.wait > 0) { v.wait -= dt; want = 0; }
  if (v.gap < 60) { // keep behind what is ahead: closer the slower it goes, as drivers do
    const room = v.gap - (v.kind === 'bike' ? 1.5 : 2.4) - v.lead * 0.9 / v.eager;
    want = Math.min(want, room > 0 ? Math.sqrt(v.lead * v.lead + 3.2 * room) : Math.max(0, v.lead + room));
  }
  if (v.sh.limit) want = Math.min(want, v.sh.limit[Math.min(v.sh.limit.length - 1, Math.round((v.dist / v.sh.total) * (v.sh.limit.length - 1)))]);
  if (v.swing) want = Math.min(want, v.slowFor);
  if (v.yieldAt != null) {
    const to = v.yieldAt - v.dist - v.K.L / 2 - 3.2;
    if (to > -1.5) { want = Math.min(want, to < 0.3 ? 0 : Math.sqrt(3 * to)); v.patience = v.speed < 0.5 ? (v.patience ?? 0) + dt : 0; }
  } else v.patience = 0;
  for (const at of v.sh.halts ?? []) {
    const ahead = (at - v.dist) * sign;
    if (ahead > -1 && ahead < 45 && v.left !== at) {
      want = Math.min(want, Math.max(0.6, ahead * 0.35));
      if (ahead < 1.2) { v.left = at; v.wait = 9; }
    }
  }
  for (const light of v.sh.lights?.[sign] ?? []) {
    const ahead = (light.at - v.dist) * sign - v.K.L / 2;
    if (ahead < -1.5 || ahead > 60) continue;
    const u = signalAt(light, now), stop = u >= RED_FROM || (u >= AMBER_FROM && ahead > (v.speed * v.speed) / 6);
    if (stop) want = Math.min(want, ahead < 0.4 ? 0 : Math.sqrt(4.4 * (ahead - 0.3)));
  }
  v.brake = want < v.speed - 0.4 || v.speed < 0.3 ? 1 : 0;
  v.speed += Math.max(-4.5 * dt, Math.min(1.4 * dt, want - v.speed));
  const go = Math.max(0, v.speed) * dt;
  v.roll += go;
  v.dist += go * sign;
  if (v.pingPong) {
    if (v.dist >= v.sh.total) { v.dist = v.sh.total; v.dirSign = -1; v.left = null; } else if (v.dist <= 0) { v.dist = 0; v.dirSign = 1; v.left = null; }
  } else if (v.dist >= v.sh.total) {
    v.dist -= v.sh.total;
    if (v.sh.crossings) { v.dist = v.K.L / 2; v.waiting = true; }
    v.left = null;
    if (v.nextTrip) [v.sh, v.nextTrip] = [v.nextTrip, v.sh];
  }
  const reach = v.K.pieces.length > 1 ? 2.2 : Math.max(0.5, Math.min(v.K.L * 0.3, 4));
  v.K.pieces.forEach(([, offset], i) => poseAt(v.sh, v.dist + offset * sign, reach, sign, v.pose[i]));
  const p = v.pose[0];
  if (v.swing || Math.abs(v.lat) > 0.01) { v.lat += ((v.swing ?? 0) - v.lat) * Math.min(1, dt * Math.min(1.5, v.speed * 0.4)); for (const q of v.pose) { q.p[0] += Math.sin(q.yaw) * v.lat; q.p[2] += Math.cos(q.yaw) * v.lat; } }
  if (v.side) { p.p[0] += Math.sin(p.yaw) * v.side; p.p[2] += Math.cos(p.yaw) * v.side; }
  v.heading = [Math.cos(p.yaw), -Math.sin(p.yaw)];
  v.worldPos = v.pose.length > 1 ? sampleRoute(v.sh, v.dist, v.worldPos ?? [0, 0, 0]) : p.p;
}

// --------------------------------------------------------------------------- putting them in the scene

/** The fleet and the crowd, drawn in both the map and street view. */
export function createActors(data, layers, stops) {
  const group = new THREE.Group();
  const fleet = start(buildFleet(data, stops)), bikes = start(cyclists(kit, line)), moving = [...fleet, ...bikes], material = vehicleMaterial(), glass = vehicleMaterial(true), geometries = {};
  const geometry = (name) => (geometries[name] ??= PIECES[name]());
  const far = new THREE.Sphere(new THREE.Vector3(), 1e5); // picking must not rely on where things were at first
  const meshes = [];
  fitSignals(moving).catch(() => {});

  const instanced = (g, mat, room, solid, quiet, twin) => {
    const mesh = new THREE.InstancedMesh(g, mat, room);
    mesh.setColorAt(0, COATS[0]);
    // Place, colour, metres rolled and brake lights travel in one buffer, which spares the graphics card three uploads
    // in four; the glass of a car reads that of its body. Picking still looks at the mesh's own list of places.
    const load = (mesh.load = twin?.load ?? new THREE.InstancedInterleavedBuffer(new Float32Array(room * 21), 21).setUsage(THREE.DynamicDrawUsage));
    for (const [name, size, at] of [['instanceMatrix', 16, 0], ['instanceColor', 3, 16], ['roll', 2, 19]]) g.setAttribute(name, new THREE.InterleavedBufferAttribute(load, size, at));
    Object.assign(mesh, { frustumCulled: false, castShadow: solid, receiveShadow: true, renderOrder: solid ? 0 : 3, boundingSphere: far });
    mesh.userData.vehicles = [];
    if (solid && !quiet) meshes.push(mesh);
    group.add(mesh);
    return mesh;
  };

  const stow = (mesh, n, colour, roll, brake) => { const { array } = mesh.load; m4.toArray(array, n * 21); colour.toArray(array, n * 21 + 16); array[n * 21 + 19] = roll; array[n * 21 + 20] = brake; };
  const send = ({ load }, n) => { load.clearUpdateRanges(); load.addUpdateRange(0, n * 21); load.needsUpdate = true; };

  // Buses, trains and boats: one mesh for each kind of piece, with its glass
  const slots = new Map();
  for (const v of moving) if (!v.K.model) v.K.pieces.forEach(([name, , back], i) => { if (!slots.has(name)) slots.set(name, []); slots.get(name).push([v, i, back]); });
  const pieces = [];
  for (const [name, list] of slots) {
    const shape = geometry(name), small = list[0][0].kind === 'bike', boat = list[0][0].kind === 'boat';
    // From a distance: a bicycle without spokes, a bus without its passengers
    const plain = small ? PIECES[`${name}Far`] && geometry(`${name}Far`) : (shape.userData.shell || shape.userData.above) && shape;
    const add = (g, mat, more) => {
      const own = new THREE.BufferGeometry(), mesh = (Object.assign(own.attributes, g.attributes), instanced(own, mat, list.length, mat === material, small));
      Object.assign(mesh.userData, { list, small, vehicles: [], from: 0, to: Infinity, ...more });
      if (boat) mesh.castShadow = false; // it would fall on the river bed, not the surface
      pieces.push(mesh);
      return mesh;
    };
    add(shape, material, plain ? { to: small ? 22 : 60 } : {});
    if (plain) add(plain, material, { from: small ? 22 : 60, plain: plain.userData });
    if (shape.userData.clear) add(shape.userData.clear, glass);
  }

  // Cars: shared models at five levels of detail
  const carSolid = solidMaterial(true), carClear = clearMaterial(true), cars = fleet.filter((v) => v.K.model), models = {};
  const rolling = (g, axles, R) => {
    const out = new THREE.BufferGeometry(), wheel = g.attributes.surface, axle = new Float32Array(wheel.count * 2);
    for (const [k, a] of Object.entries(g.attributes)) out.setAttribute(k, a);
    for (let i = 0; i < wheel.count; i++) { const which = wheel.array[i * wheel.itemSize + 1]; if (which) { axle[i * 2] = axles[which - 1]; axle[i * 2 + 1] = R; } }
    out.setAttribute('axle', new THREE.BufferAttribute(axle, 2));
    return out.setIndex(g.index);
  };
  const rolledOut = loadVehicles().then((library) => {
    for (const type of new Set(cars.map((v) => v.K.model))) {
      const c = library[type], room = cars.filter((v) => v.K.model === type).length;
      let body = null;
      models[type] = c.lods.map((lod) => (body = null, [[lod.solid, carSolid], [lod.clear, carClear]].filter(([g]) => g).map(([g, mat]) => {
        const m = instanced(rolling(g, c.axles, c.R), mat, room, mat === carSolid, false, body);
        body = m;
        m.count = 0;
        // The nearest cars throw the shadow of a plainer model; it lists them after those it shows.
        m.castShadow = mat === carSolid && g !== c.lods[0].solid && g !== c.lods[1].solid;
        castMore(m);
        return m;
      })));
    }
  });

  const crowd = createCrowd(data, { makeRoute, sampleRoute }, moving.filter((v) => v.kind === 'boat' || v.kind === 'bike').flatMap(crew));
  group.add(crowd.group);

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YZX'), one = new THREE.Vector3(1, 1, 1), v3 = new THREE.Vector3();
  let beat = 0;
  const shown = (v) => (v.kind === 'transit' ? layers.transit : v.kind === 'boat' ? layers.boats : layers.cars);
  const viewer = { x: 1e9, y: 0, z: 0, on: false }, frustum = new THREE.Frustum(), ball = new THREE.Sphere(), seen = new THREE.Vector3(1e9, 0, 0), white = COATS[0];
  for (const v of moving) if (v.coat) v.coat = new THREE.Color(v.coat);
  let hour = null, weather = null, settle = 0;
  function update(view) {
    const { dt, mode, eye, pxPerMetre, now } = view, walking = mode === 'walk';
    readClock(view);
    const jumped = Math.hypot(eye.x - seen.x, eye.z - seen.z) > 12 || hour === null || Math.abs(clock.hour - hour) > 0.6 || clock.weather !== weather;
    settle = jumped ? 8 : settle - 1;
    seen.copy(eye); hour = clock.hour; weather = clock.weather;
    Object.assign(viewer, { x: eye.x, y: eye.y, z: eye.z, on: walking });
    if (beat++ % 6 === 0) watchTraffic(moving, crowd.inRoad, viewer);
    view.camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(view.camera.projectionMatrix, view.camera.matrixWorldInverse));
    for (const v of moving) {
      const at = v.worldPos, d = at ? Math.hypot(at[0] - eye.x, at[2] - eye.z) : 1e9;
      // Come and go only where nobody is looking, except when the scene has just changed
      if (v.rank !== undefined && (jumped || d > 420 || !walking)) v.active = v.rank < (v.kind === 'bike' ? clock.bike : clock.road);
      v.far = d > 520 && walking;
      if (v.waiting) { // back at the start of its trip: joins once there is room
        const [x, , z] = sampleRoute(v.sh, v.dist), busy = moving.some((o) => o !== v && !o.waiting && o.active && o.worldPos && Math.hypot(o.worldPos[0] - x, o.worldPos[2] - z) < 6 + (o.K.L + v.K.L) / 2);
        v.visible = false;
        if (busy || beat % 10) continue;
        v.waiting = false; v.speed = v.cruise * 0.6;
      }
      if (!v.active) { v.visible = false; if (!at) advance(v, 0, now); continue; }
      if (v.far && beat % 8) { v.owed = (v.owed ?? 0) + dt; v.visible = false; continue; }
      advance(v, Math.min(0.5, dt + (v.owed ?? 0)), now); v.owed = 0;
      if (jumped && walking && v.kind !== 'boat' && !v.rail && Math.hypot(v.worldPos[0] - eye.x, v.worldPos[2] - eye.z) < v.K.L / 2 + 5) v.ghost = true; // never on top of the viewer
      if (settle > 0 && v.gap < -0.8) v.ghost = true; // traffic far away is only roughly kept apart
      if (v.ghost && v.gap > -0.3 && Math.hypot(v.worldPos[0] - eye.x, v.worldPos[2] - eye.z) > 22) v.ghost = false;
      v.visible = shown(v) && !v.ghost;
      ball.center.set(...v.worldPos); ball.radius = v.K.L / 2 + 3;
      v.drawn = v.visible && (!walking || d < (v.kind === 'bike' ? 260 : 900) * quality.reach) && ((walking && d < 40 + v.K.L / 2) || frustum.intersectsSphere(ball)); // near ones throw shadows into the picture
    }
    for (const mesh of pieces) {
      const { list, vehicles, small, from, to } = mesh.userData, near = from * quality.detail, end = to * quality.detail;
      if (mesh.userData.plain) mesh.geometry.setDrawRange(0, (walking ? mesh.userData.plain.shell : mesh.userData.plain.above) ?? Infinity);
      const wanted = walking ? null : pxPerMetre > 9 ? from === 0 : from > 0 || to === Infinity;
      let k = 0;
      vehicles.length = 0;
      if (!small || walking || pxPerMetre > 3) for (const entry of list) {
        const [v, i, turned] = entry;
        if (!v.visible || !v.drawn) continue;
        const { p, yaw, pitch } = v.pose[i];
        if (walking) { const d = Math.hypot(p[0] - eye.x, p[2] - eye.z); if (d < near || d >= end) continue; } else if (!wanted) continue;
        q.setFromEuler(e.set(0, yaw + (turned ? Math.PI : 0), turned ? -pitch : pitch));
        mesh.setMatrixAt(k, m4.compose(v3.set(p[0], p[1], p[2]), q, one));
        stow(mesh, k, v.coat ?? white, turned ? -v.roll : v.roll, 0);
        vehicles.push(entry); k++;
      }
      mesh.count = k; mesh.visible = k > 0;
      if (k) send(mesh, k);
    }
    for (const levels of Object.values(models)) for (const pair of levels) for (const m of pair) { m.count = 0; m.userData.vehicles.length = 0; }
    const put = (m, v) => {
      const n = m.count++;
      m.setMatrixAt(n, m4);
      stow(m, n, v.paint, v.roll, v.brake);
      m.userData.vehicles.push([v, 0]);
    };
    const near = [];
    for (const v of cars) {
      if (!v.visible || !v.drawn || !models[v.K.model]) continue;
      const { p, yaw, pitch } = v.pose[0], d = Math.hypot(p[0] - eye.x, p[2] - eye.z);
      let level = walking ? 0 : mapLevel(pxPerMetre);
      if (walking) while (level < 4 && d >= CAR_LEVELS[level] * (level ? quality.detail : 1)) level++;
      m4.compose(v3.set(p[0], p[1], p[2]), q.setFromEuler(e.set(0, yaw, pitch)), one);
      for (const m of models[v.K.model][level]) put(m, v);
      if (level < 2) near.push(v, m4.clone());
    }
    for (const levels of Object.values(models)) for (const pair of levels) for (const m of pair) m.userData.seen = m.count;
    for (let i = 0; i < near.length; i += 2) { m4.copy(near[i + 1]); put(models[near[i].K.model][2][0], near[i]); }
    for (const levels of Object.values(models)) for (const pair of levels) for (const m of pair) {
      const n = m.count;
      m.visible = n > 0;
      if (n && m === pair[0]) send(m, n);
    }
    crowd.update(view, layers.people);
  }

  /** A stand-alone copy of a vehicle for the turntable in its card. */
  const model = (v) => {
    const out = new THREE.Group();
    const add = (g, mat, offset, back) => {
      const copy = mat.clone(), own = new THREE.BufferGeometry(), mesh = new THREE.InstancedMesh(own, copy, 1);
      for (const [k, a] of Object.entries(g.attributes)) if (!/^instance|^roll/.test(k)) own.setAttribute(k, a);
      own.setIndex(g.index);
      copy.onBeforeCompile = mat.onBeforeCompile; copy.customProgramCacheKey = mat.customProgramCacheKey;
      mesh.geometry.setAttribute('roll', new THREE.InstancedBufferAttribute(new Float32Array(2), 2));
      mesh.setMatrixAt(0, new THREE.Matrix4().makeRotationY(back ? Math.PI : 0).setPosition(offset, 0, 0));
      mesh.setColorAt(0, v.paint ?? v.coat ?? COATS[0]);
      out.add(mesh);
    };
    if (v.K.model) for (const m of models[v.K.model]?.[0] ?? []) add(m.geometry, m.material, 0, false);
    else for (const [name, offset, back] of v.K.pieces.slice(0, v.rail ? 3 : 9)) { add(geometry(name), material, offset, back); if (geometry(name).userData.clear) add(geometry(name).userData.clear, glass, offset, back); }
    const box = new THREE.Box3().setFromObject(out);
    out.children.forEach((c) => c.position.sub(box.getCenter(new THREE.Vector3())));
    return { group: out, size: box.getSize(new THREE.Vector3()) };
  };
  return {
    /** What build_crowd.py keeps. */
    plan: () => ({ ...crowd.plan(), lines: lines.map(packLine) }),
    group, fleet, moving, people: crowd.people, meshes, model, update, ready: Promise.all([crowd.ready, rolledOut]),
    cars: fleet.filter((v) => v.kind === 'car'),
    vehicleOf: (hit) => hit.object.userData.vehicles[hit.instanceId][0],
    setWeather: (name) => { clock.weather = name; },
    setNight: (k) => { actorUniforms.uNight.value = vehicleUniforms.uNight.value = k; }
  };
}
