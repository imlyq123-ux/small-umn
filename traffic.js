import { groundOffsetAt } from './streets.js';
import { PAINTS } from './vehicles.js';

// How many vehicles and cyclists are about, where they go, and how drivers behave towards each other.
// The trips come from build_traffic.py: lines along the painted lanes from one edge of the map to another.

const DATA = await fetch(new URL('traffic.json', import.meta.url)).then((r) => r.json());

const unpack = ({ points }) => { const out = []; for (let i = 0, x = 0, z = 0; i < points.length; i += 2) { x += points[i]; z += points[i + 1]; out.push([x / 100, z / 100]); } return out; };
/** Is position k (in 2 m steps) inside one of the [first, last) stretches? */
const within = (runs, k) => { for (let i = 0; i < runs.length; i += 2) if (k >= runs[i] && k < runs[i + 1]) return true; return false; };

// Share of the busiest hour, midnight to midnight, after ordinary urban counts
const ROAD = [0.1, 0.06, 0.04, 0.04, 0.06, 0.14, 0.36, 0.74, 0.95, 0.74, 0.7, 0.76, 0.84, 0.82, 0.84, 0.92, 1, 1, 0.84, 0.64, 0.48, 0.38, 0.27, 0.17];
const FOOT = [0.06, 0.04, 0.02, 0.02, 0.02, 0.05, 0.14, 0.42, 0.85, 1, 1, 1, 1, 1, 1, 0.98, 0.92, 0.82, 0.66, 0.5, 0.4, 0.32, 0.22, 0.13];
const at = (curve, h) => { const i = Math.floor(h) % 24, f = h - Math.floor(h); return curve[i] * (1 - f) + curve[(i + 1) % 24] * f; };
const slider = document.getElementById('time-slider');
export const now = { weather: 'clear', hour: 14, road: 1, foot: 1, bike: 1 };
/** Called every frame; the clock is the time slider unless the view carries an hour. */
export function readClock(view) {
  now.hour = view.hour ?? parseFloat(slider?.value ?? 14);
  const wet = now.weather === 'rain', snow = now.weather === 'snow';
  now.road = at(ROAD, now.hour) * (snow ? 0.8 : 1);
  now.foot = at(FOOT, now.hour) * (wet ? 0.6 : snow ? 0.75 : 1);
  now.bike = at(FOOT, now.hour) * (wet ? 0.35 : snow ? 0.15 : 1);
}
const spread = (i) => (i * 0.618034 + 0.31) % 1; // evenly mixed, so thinning out stays even along a street

const TYPES = ['sedan', 'suv', 'hatch', 'suv', 'pickup', 'sedan', 'minivan', 'suv', 'sedan', 'van', 'hatch', 'suv'];
const FLEETS = ['#5b3f28', '#e9e9e6', '#33475a', '#e9e9e6', '#e9e9e6']; // parcel brown, plain white, parcel blue-grey

/** Vehicles on every trip; rank 0..1 tells how busy it must be for each to be out. */
export function roadUsers(kit, makeRoute, lift) {
  const out = [], routes = DATA.cars.map((r) => {
    const sh = makeRoute(unpack(r), { round: 1, lift, vehicle: true });
    return Object.assign(sh, { name: r.name, flow: r.flow, slow: r.slow, crossings: r.cross, users: [], limit: bends(sh) });
  });
  routes.forEach((sh, id) => {
    // Most of them where people walk; the far edges of the map need only a few
    const core = sh.pts.filter(([x, z]) => x > -1250 && x < 700 && z > -780 && z < 480).length / sh.pts.length;
    const big = sh.flow > 1300, n = Math.max(1, Math.round((sh.flow * 0.0019 * (0.2 + 0.8 * core) * sh.total) / 1000 + 0.2));
    for (let i = 0; i < n; i++) {
      const roll = spread(i * 7 + id * 3), k = i * 5 + id * 3, rank = spread(i + id * 0.37);
      const bus = big && roll < 0.045, truck = !bus && roll < (big ? 0.1 : 0.05), type = TYPES[k % TYPES.length];
      const v = {
        id: `CAR:${id}_${i}`, kind: 'car', dest: sh.name, sh, dist: ((i + spread(k) * 0.8) / n) * sh.total, cruise: 11 + spread(k + 1) * 2.4, rank, eager: 0.85 + spread(k + 2) * 0.4,
        ...(bus ? { K: { ...kit.metro, r: null }, subKind: 'Metro Transit bus', cruise: 10 } : truck ? { K: kit.truck, subKind: 'Parcel van', coat: FLEETS[k % FLEETS.length], cruise: 10.5 } : { K: kit.car(type), subKind: 'Street traffic', paint: type === 'van' ? PAINTS[0] : PAINTS[Math.floor(spread(k * 3 + 1) * PAINTS.length)] })
      };
      out.push(v);
    }
  });
  for (const sh of routes) sh.crossings = sh.crossings.map(([a, j, b]) => ({ a, sh: routes[j], b }));
  return out;
}

/** Comfortable speed at each point of a line, from how tightly it bends there and just ahead. */
function bends(sh) {
  const { pts } = sh, n = pts.length, v = new Float32Array(n).fill(30);
  for (let i = 3; i < n - 3; i++) {
    const [a, b, c] = [pts[i - 3], pts[i], pts[i + 3]], u = Math.atan2(b[1] - a[1], b[0] - a[0]), w = Math.atan2(c[1] - b[1], c[0] - b[0]), turn = Math.abs(Math.atan2(Math.sin(w - u), Math.cos(w - u)));
    if (sh.slow && within(sh.slow, i)) v[i] = 8.5;
    if (turn > 0.03) v[i] = Math.min(v[i], Math.max(3.8, Math.sqrt(2.4 * 6 / turn)));
  }
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * 1.6 * (sh.s[i + 1] - sh.s[i])));
  return v;
}

/** Cyclists, e-scooters and a few maintenance carts on the bike lanes and paths. */
export function cyclists(kit, makeRoute) {
  const out = [];
  DATA.bikes.forEach((r, id) => {
    const sh = makeRoute(unpack(r), { round: 1, vehicle: true, foot: true }), n = Math.max(1, Math.round(sh.total / 420));
    sh.limit = bends(sh); sh.users = [];
    for (let i = 0; i < n; i++) {
      const k = i * 3 + id * 5, roll = spread(k), cart = roll < 0.045, scooter = !cart && roll < 0.2;
      out.push({
        id: `BIKE:${id}_${i}`, kind: 'bike', sh, dist: ((i + spread(k + 1) * 0.8) / n) * sh.total, rank: spread(i + id * 0.37), eager: 1, light: true,
        K: cart ? kit.cart : scooter ? kit.scooter : kit.bike, cruise: cart ? 4.2 : scooter ? 5 : 4.3 + spread(k + 2) * 2,
        coat: cart ? '#ffffff' : scooter ? ['#2fae5b', '#20242a', '#d9dcdc'][k % 3] : ['#1b1d20', '#7a1c22', '#2d4a6e', '#c9ccce', '#31473b', '#b8622a', '#1b1d20'][k % 7]
      });
    }
  });
  return out;
}

// --------------------------------------------------------------------------- behaviour

const CELL = 32, cells = new Map();
const cellOf = (x, z) => Math.floor(x / CELL) * 4099 + Math.floor(z / CELL);

/**
 * Clear distance ahead of every road vehicle (gap, and how fast what is ahead moves), who must wait at an
 * unsignalled crossing, and who has to steer round the person exploring on foot.
 */
export function watchTraffic(list, onFoot, viewer) {
  cells.clear();
  for (const v of list) {
    v.gap = Infinity; v.lead = 0; v.yieldAt = null;
    if (!v.active || v.waiting || !v.worldPos) continue;
    const c = cellOf(v.worldPos[0], v.worldPos[2]);
    if (!cells.has(c)) cells.set(c, []);
    cells.get(c).push(v);
    if (v.sh.users) (v.sh.fresh ??= []).push(v);
  }
  for (const v of list) if (v.sh.fresh) { v.sh.users = v.sh.fresh; v.sh.fresh = null; }
  for (const v of list) {
    if (!v.active || v.waiting || !v.worldPos) continue;
    const [x, y, z] = v.worldPos, [hx, hz] = v.heading, i = Math.floor(x / CELL), j = Math.floor(z / CELL), wide = v.kind === 'bike' ? 0.7 : 1.7;
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      for (const o of cells.get(a * 4099 + b) ?? []) {
        if (o === v || Math.abs(o.worldPos[1] - y) > 3) continue;
        const dx = o.worldPos[0] - x, dz = o.worldPos[2] - z, along = dx * hx + dz * hz, same = o.heading[0] * hx + o.heading[1] * hz;
        if (along <= 0 || along > 60 || Math.abs(dx * hz - dz * hx) > wide || same < 0.4) continue;
        const gap = along - (v.K.L + o.K.L) / 2;
        if (gap < v.gap) { v.gap = gap; v.lead = o.speed * same; }
      }
    }
    if (v.rail || v.far || v.kind === 'bike') continue;
    for (const { pos } of onFoot) { // stop for people on the carriageway
      const dx = pos[0] - x, dz = pos[2] - z, along = dx * hx + dz * hz - v.K.L / 2;
      if (along > 0 && along < 26 && Math.abs(dx * hz - dz * hx) < 1.6 && Math.abs(pos[1] - y) < 2 && along + 2.5 < v.gap) { v.gap = along + 2.5; v.lead = 0; }
    }
    // Swing round the viewer, on whichever side still is road
    const dx = viewer.x - x, dz = viewer.z - z, along = dx * hx + dz * hz, side = dz * hx - dx * hz;
    v.swing = 0;
    if (viewer.on && along > -v.K.L / 2 - 1 && along < 34 && Math.abs(side) < 2.6 && Math.abs(viewer.y - y) < 2) {
      const need = v.K.W / 2 + 1.5, right = side + need, left = side - need, free = (o) => groundOffsetAt(viewer.x - hz * (o - side), viewer.z + hx * (o - side)) < 0 || viewer.y - y > 0.3;
      const pick = Math.abs(left) < Math.abs(right) ? [left, right] : [right, left], go = pick.find((o) => free(o + Math.sign(o - side) * 0.9));
      if (go !== undefined) { v.swing = go; v.slowFor = 6; } else if (along > 0) { v.gap = Math.min(v.gap, along - v.K.L / 2 + 2); v.lead = 0; }
    }
    // Crossings and merges: whoever is there first goes first, unless they have been waiting for a while
    for (const c of v.sh.crossings ?? []) {
      const to = c.a - v.dist - v.K.L / 2;
      if (to < 0.5 || to > 32) continue;
      const mine = to / Math.max(2, v.speed);
      for (const o of c.sh.users) {
        const theirs = c.b - o.dist, tail = theirs + o.K.L / 2 + 1.5;
        if (!o.active || o.waiting || tail < 0 || theirs - o.K.L / 2 > 34 || o === v) continue;
        const inside = theirs - o.K.L / 2 < 1.5, eta = Math.max(0, theirs - o.K.L / 2) / Math.max(0.1, o.speed);
        if (inside || (o.speed > 1.2 && eta < mine + 0.8 && eta < 5 && !(o.yieldAt !== null && o.yieldAt !== undefined))) {
          if ((v.patience ?? 0) > (inside ? 22 : 9)) continue; // somebody has to break a tie
          if (v.yieldAt === null || c.a < v.yieldAt) v.yieldAt = c.a;
          break;
        }
      }
    }
  }
}

/** Will a vehicle reach this spot within the next few seconds? Asked by people about to step off the kerb. */
export function trafficNear(x, z) {
  const i = Math.floor(x / CELL), j = Math.floor(z / CELL);
  for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (const v of cells.get(a * 4099 + b) ?? []) {
    if (v.kind === 'bike' || v.speed < 2) continue;
    const dx = x - v.worldPos[0], dz = z - v.worldPos[2], along = dx * v.heading[0] + dz * v.heading[1];
    if (along > 0 && along < v.speed * 3 && Math.abs(dx * v.heading[1] - dz * v.heading[0]) < 3) return true;
  }
  return false;
}
