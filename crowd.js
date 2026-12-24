import * as THREE from './vendor/three.module.js';
import { groundAt, topFloorAt } from './terrain.js';
import { loadPlants } from './foliage.js';
import { groundOffsetAt } from './streets.js';
import { now as clock, trafficNear } from './traffic.js';
import { quality } from './quality.js';
import { FOLK, crowdMesh, loadPeople, packed, sendFolk } from './people.js';

// Who is about on campus and where: people walking the mapped footpaths (alone, in pairs, in threes), standing
// about in small groups, waiting at stops, sitting on benches, and riding on the boats.

const COLOURS = {
  top: ['#5e1a27', '#6b1524', '#c39a45', '#2b3748', '#1f2124', '#26282b', '#33363a', '#6b6f73', '#8a8c8c', '#b9b6ae', '#cfcdc6', '#d6d4ce', '#4a5a4c', '#5b6b57', '#3d5a70', '#7d8fa0', '#51455a', '#7b5a48', '#9aa18c', '#8a6f63', '#a88c7a', '#3a4046'],
  legs: ['#2c3a50', '#2c3a50', '#3a4a63', '#54687f', '#6d7e92', '#1e2024', '#1e2024', '#7d7363', '#8f8673', '#4d4f4a', '#393b3e', '#54493e'],
  bag: ['#1c1e22', '#1c1e22', '#2a3441', '#4a2229', '#5a5d60', '#38433a', '#6b5a48'],
  shoes: ['#e4e2dc', '#e4e2dc', '#d3d0c8', '#1b1c1e', '#1b1c1e', '#2a2c30', '#6d7072', '#5a4636', '#7a5f48', '#33415a', '#7d3a34', '#4b5a4a'],
  boots: ['#1b1c1e', '#1b1c1e', '#2c2a28', '#4a382a', '#6b5038', '#8a6a48'],
  coat: ['#17191c', '#17191c', '#1f2226', '#26303d', '#26303d', '#3a4038', '#5a5346', '#4a1c26', '#6b6e70', '#8a7d6a', '#a59a88', '#34434f'],
  shell: ['#26303d', '#d2a63a', '#3c6473', '#8a3a34', '#1c1e22', '#4c5b48', '#7a8288', '#355a86'],
  hat: ['#1c1e22', '#5e1a27', '#6b6f73', '#c39a45', '#2b3748', '#b9b6ae', '#7b5a48', '#3d4f45'],
  hair: { light: ['#8a6238', '#5a3a22', '#3a2618', '#b08850', '#24170f'], dark: ['#0e0b0a', '#16100d', '#1f1510'], grey: ['#5d5650', '#3c3029', '#77706a'] }
};
const HAIR = { f1: 'light', f2: 'dark', f3: 'dark', f4: 'light', f5: 'dark', m1: 'light', m2: 'dark', m3: 'dark', m4: 'dark', m5: 'grey' };
const palette = Object.fromEntries(Object.entries(COLOURS).map(([k, v]) => [k, Array.isArray(v) ? v.map((c) => new THREE.Color(c)) : Object.fromEntries(Object.entries(v).map(([n, l]) => [n, l.map((c) => new THREE.Color(c))]))]));

// The parts of campus that are always busy: Northrop Mall, Coffman and Washington Avenue
const busy = (x, z) => (Math.abs(x + 225) < 80 && z > -200 && z < 245) || (z > 90 && z < 175 && x > -430 && x < 520);
const AREA = { x: -1010, z: -540, w: 1740, h: 980, k: 2 };

/** Worked out ahead by build_crowd.py: { routes, people, lines }, or nothing, and then it is all worked out here. */
export const crowdPlan = (new URLSearchParams(location.search).has('plan') ? Promise.reject() : fetch(new URL('crowd.json.gz', import.meta.url)).then((r) => (r.ok ? new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json() : null))).catch(() => null);
const sums = (a, k = 0.01) => { let v = 0; return a.map((d) => (v += d) * k); }; // centimetres, each as the step from the last
const steps = (a, k = 100) => { let v = 0; return a.map((x) => { const q = Math.round(x * k), d = q - v; v = q; return d; }); };
/** The shape of a line, small enough to keep. */
export const packLine = ({ pts, y }) => [steps(pts.map((p) => p[0])), steps(pts.map((p) => p[1])), steps(y)];
export function unpackLine([x, z, y]) {
  const X = sums(x), Z = sums(z), s = new Float32Array(X.length);
  for (let i = 1; i < s.length; i++) s[i] = s[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
  return { pts: X.map((v, i) => [v, Z[i]]), y: Float32Array.from(sums(y)), s, total: s.at(-1) || 1 };
}

/** Half-metre map of what a person cannot walk through at ground level. */
function obstacles(data, props, trees, walls) {
  const c = document.createElement('canvas');
  c.width = AREA.w * AREA.k; c.height = AREA.h * AREA.k;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.scale(AREA.k, AREA.k); g.translate(-AREA.x, -AREA.z);
  g.lineWidth = 0.9; g.lineJoin = 'round';
  const ring = (pts) => { pts.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z))); g.closePath(); };
  for (const b of data.buildings) {
    if ((b.minHeight ?? 0) > 2.2) continue;
    g.beginPath(); ring(b.footprint); (b.holes ?? []).forEach(ring); g.fill('evenodd'); g.stroke();
    if (b.open) {
      g.globalCompositeOperation = 'destination-out';
      for (const o of b.open.spaces) if (!o.raised) { g.beginPath(); ring(o.ring); g.fill(); g.stroke(); }
      g.globalCompositeOperation = 'source-over';
      for (const part of b.open.bands[0].parts) { g.beginPath(); part.forEach(ring); g.fill('evenodd'); g.lineWidth = 0.4; g.stroke(); g.lineWidth = 0.9; }
      for (const o of b.open.spaces) for (const [x, z, half] of o.columns) { g.beginPath(); g.arc(x, z, half + 0.3, 0, 7); g.fill(); }
    }
  }
  for (const w of data.water) { g.beginPath(); ring(w.polygon); g.fill(); }
  const dot = (x, z, r) => { g.beginPath(); g.arc(x, z, r, 0, 7); g.fill(); };
  for (const [x, z, h] of trees) dot(x, z, 0.35 + Math.min(0.35, h * 0.02));
  for (const [list, r] of [['lamps', 0.4], ['signals', 0.4], ['benches', 0.95], ['tables', 1.6], ['kiosks', 0.9], ['monuments', 1.6], ['bollards', 0.35], ['bins', 0.5], ['cabinets', 0.8], ['hydrants', 0.4], ['shelters', 2.2]]) for (const [x, z] of props[list] ?? []) dot(x, z, r);
  // Retaining walls, parapets and railings; the ends stay a little short, where the stairs begin
  g.lineWidth = 0.8;
  for (const w of walls) { g.beginPath(); w.p.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z))); g.stroke(); }
  const px = g.getImageData(0, 0, c.width, c.height).data, map = new Uint8Array(c.width * c.height);
  for (let i = 0; i < map.length; i++) map[i] = px[i * 4 + 3] > 100 ? 1 : 0;
  return (x, z) => {
    const i = Math.floor((x - AREA.x) * AREA.k), j = Math.floor((z - AREA.z) * AREA.k);
    return i < 0 || j < 0 || i >= c.width || j >= c.height || map[j * c.width + i] === 1;
  };
}

/** Footpaths cut into stretches that are clear, with the room to either side known at every step. */
function walkways(data, blocked, makeRoute) {
  const routes = [], joints = new Map(), key = ([x, z]) => `${Math.round(x)}_${Math.round(z)}`;
  for (const r of data.roads) {
    if (r.category !== 'path' || /Gopher Way/.test(r.name) || !r.points.some(([x, z]) => x > -1000 && x < 720 && z > -530 && z < 430)) continue; // the Gopher Way runs in tunnels
    const whole = makeRoute(r.points, { round: 1, step: 1.5 });
    if (whole.total < 10) continue;
    const half = Math.max(0.5, Math.min(2.6, (r.maxHalfWidth ?? 1.4) * 0.9)), n = whole.pts.length, room = [], along = new Uint8Array(n);
    for (let i = 0; i < n;) { // stretches that run down a street instead of over it
      if (groundOffsetAt(...whole.pts[i]) === 0) { i++; continue; }
      let j = i;
      while (j + 1 < n && groundOffsetAt(...whole.pts[j + 1]) < 0) j++;
      if (whole.s[j] - whole.s[i] > 27) along.fill(1, i, j + 1);
      i = j + 1;
    }
    for (let i = 0; i < n; i++) {
      const [x, z] = whole.pts[i], a = whole.pts[Math.max(0, i - 1)], b = whole.pts[Math.min(n - 1, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L;
      if (whole.y[i] - groundAt(x, z) > 1.5) { room.push([-half * 0.7, half * 0.7]); continue; } // up on a bridge
      const y0 = groundAt(x, z), inStreet = groundOffsetAt(x, z) < 0;
      // Only a crossing may lead over the carriageway; to either side of a path nobody wanders into it, or off a ledge
      const free = (o) => { const px = x + nx * o, pz = z + nz * o; return !blocked(px, pz) && !(along[i] && groundOffsetAt(px, pz) < 0) && (inStreet || groundOffsetAt(px, pz) === 0) && Math.abs(groundAt(px, pz) - y0) < 0.35 + Math.abs(o) * 0.35; };
      let start = null;
      for (let o = 0; o <= half + 1.6 && start === null; o += 0.25) start = free(o) ? o : free(-o) ? -o : null;
      if (start === null || (i && Math.abs(whole.y[i] - whole.y[i - 1]) > 0.75 + 0.6 * (whole.s[i] - whole.s[i - 1]))) { room.push(null); continue; }
      let lo = start, hi = start;
      while (lo > -half && free(lo - 0.25)) lo -= 0.25;
      while (hi < half && free(hi + 0.25)) hi += 0.25;
      room.push([lo + 0.12, Math.max(lo + 0.12, hi - 0.12)]);
    }
    for (let i = 0; i < n;) {
      if (!room[i]) { i++; continue; }
      let j = i;
      while (j + 1 < n && room[j + 1]) j++;
      if (whole.s[j] - whole.s[i] > 9) {
        const s0 = whole.s[i], sh = { pts: whole.pts.slice(i, j + 1), y: whole.y.slice(i, j + 1), s: whole.s.slice(i, j + 1).map((s) => s - s0), room: room.slice(i, j + 1), total: whole.s[j] - s0, ends: [i === 0 ? key(r.points[0]) : null, j === n - 1 ? key(r.points.at(-1)) : null] };
        const [x, z] = sh.pts[sh.pts.length >> 1];
        sh.busy = busy(x, z);
        routes.push(sh);
        sh.ends.forEach((k, end) => { if (k) { if (!joints.has(k)) joints.set(k, []); joints.get(k).push({ sh, end }); } });
      }
      i = j + 1;
    }
  }
  return { routes, joints };
}

// Metres: up to where the first three levels of detail are used, how far people are drawn, and throw shadows
const LEVELS = [5.5, 42, 80], REACH = 230, SHADOWS = 42;
const ROOM = [8, 44, 110, 900]; // most of one model at each level
const WRAPPED = ~3; // bits of what is only worn in bad weather, or carried (see build_people.py): all but bag and phone

export function createCrowd(data, { makeRoute, sampleRoute }, riders) {
  const group = new THREE.Group(), people = [];
  let kit = null, meshes = null, joints = null, seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];

  const someone = (extra) => {
    const model = extra.model ?? Math.floor(rnd() * kit.people.length), p = kit.people[model], bag = extra.bag ?? rnd() < 0.55;
    const one = {
      id: `P:${people.length}`, title: 'Student on campus', tip: 'Walking between classes', model, sex: p.sex, r: rnd(), size: 0.965 + rnd() * 0.07, bag, rank: rnd(), pos: [0, 0, 0], turn: 0, phase: rnd(), kerb: 0, shown: false,
      colours: [pick(palette.top), pick(palette.legs), pick(palette.hair[HAIR[p.id]]), pick(palette.bag)], shoes: pick(palette.shoes), boots: pick(palette.boots), coat: pick(palette.coat), shell: pick(palette.shell), hat: pick(palette.hat), whim: [rnd(), rnd(), rnd(), rnd()], skin: 0.88 + rnd() * 0.16, ...extra
    };
    if (HAIR[p.id] === 'grey') one.title = 'Staff on campus';
    one.shape = Math.floor(rnd() * 512);
    one.print = pick([0, 0, 0, 0, 1, 1, 1, 2, 3, 4, 5]);
    if (one.print === 4) one.colours[0] = pick(palette.top.slice(0, 3)); // Gopher colours
    people.push(one);
    return one;
  };

  /** What someone wears and does, given the weather and the hour. */
  function dress(p) {
    const { weather, hour } = clock, [a, b, c, d] = p.whim, cold = weather === 'snow', wet = weather === 'rain', chilly = hour < 8.5 || hour > 18.5, seated = /^sit/.test(p.clip), rowing = p.clip === 'row' || p.beat;
    let bits = (p.bag ? 1 : 0), clip = p.clip;
    const walking = /^walk/.test(clip), standing = !walking && !seated && !p.ride;
    p.style = 0;
    if (cold && !(p.clip === 'row')) {
      p.style = a < 0.6 ? 0 : 1;
      bits |= 4 | (b < 0.72 ? 8 : 0) | (c < 0.42 ? 16 : 0) | (b >= 0.72 && c > 0.6 ? 32 : 0) | (d < 0.55 ? 128 : 0) | 256 | (a < 0.8 ? 512 : 0);
      if (!rowing && walking && clip !== 'walkPhone' && d < 0.55) clip = 'walkPockets';
      if (standing && clip !== 'phone' && d < 0.6) clip = 'pockets';
    } else if (wet && !(p.clip === 'row')) {
      const umbrella = !p.ride && !seated && a < 0.42;
      p.style = 2;
      if (umbrella) { bits |= 64 | (c < 0.4 ? 4 : 0); clip = walking ? 'walkHold' : 'hold'; } else if (b < 0.85) bits |= 4 | (c < 0.6 ? 32 : 0);
      if (d < 0.5) bits |= 256;
    } else if (chilly && !(p.clip === 'row')) { p.style = a < 0.3 ? 2 : 1; if (b < 0.3) bits |= 4; if (d < 0.6) bits |= 256; }
    if (/hone$/.test(clip)) bits |= 2;
    p.bits = bits; p.does = clip;
    p.away = !p.ride && (p.rank > clock.foot * (0.5 + 0.5 * quality.people) || ((cold || wet) && seated));
    p.dyes = [...p.colours.map(packed), packed(bits & 128 ? p.boots : p.shoes), packed(wet || p.style === 2 ? p.shell : p.coat), packed(p.hat), (p.print ?? 0) + 8 * p.style + 32 * p.shape];
  }

  function populate(props, trees, walls) {
    const blocked = obstacles(data, props, trees, walls), net = walkways(data, blocked, makeRoute);
    joints = net.joints; paths = net.routes;
    const clearAround = (x, z, r) => { for (let i = 0; i < 8; i++) if (blocked(x + Math.cos(i * 0.785) * r, z + Math.sin(i * 0.785) * r)) return false; return !blocked(x, z); };
    // Walkers: about one every 9 m of path in the busy parts, one every 45 m elsewhere
    for (const sh of net.routes) {
      const gap = sh.busy ? 8 : 42;
      for (let d = rnd() * gap; d < sh.total; d += gap * (0.5 + rnd())) {
        const dir = rnd() < 0.5 ? 1 : -1, n = rnd() < 0.68 ? 1 : rnd() < 0.75 ? 2 : 3, side = 0.2 + rnd() * 1.1;
        const lead = someone({ sh, dist: d, dir, side, walked: rnd() * 9 });
        const p = kit.people[lead.model], roll = rnd();
        const gait = (o) => (rnd() < 0.3 ? 'walkC' : o.sex === 'f' ? 'walkB' : 'walkA');
        lead.clip = n === 1 && roll < 0.16 ? 'walkPhone' : lead.bag && roll > 0.84 ? 'walkStraps' : gait(lead);
        lead.speed = p.stride[kit.clipIndex[lead.clip]] * (0.88 + rnd() * 0.2);
        for (let k = 1; k < n; k++) { const mate = someone({ sh, dist: d - dir * 0.25 * k, dir, side: side - 0.78 * k, walked: rnd() * 9, lead, order: k, speed: lead.speed }); mate.clip = gait(mate); }
      }
    }
    // Small groups standing beside the paths
    const spots = [];
    for (const sh of net.routes) {
      for (let d = 6 + rnd() * 30; d < sh.total - 4; d += sh.busy ? 22 + rnd() * 26 : 90 + rnd() * 160) {
        const at = sampleRoute(sh, d, [0, 0, 0]), b = sampleRoute(sh, d + 1, [0, 0, 0]), L = Math.hypot(b[0] - at[0], b[2] - at[2]) || 1, o = (rnd() < 0.5 ? -1 : 1) * (2.4 + rnd() * 2.2);
        const x = at[0] - ((b[2] - at[2]) / L) * o, z = at[2] + ((b[0] - at[0]) / L) * o, y = topFloorAt(x, z);
        if (!clearAround(x, z, 1.1) || Math.abs(y - at[1]) > 0.5 || Math.abs(groundAt(x + 1, z) - groundAt(x - 1, z)) > 0.25 || groundOffsetAt(x, z) < 0 || groundOffsetAt(x + 1, z) < 0 || groundOffsetAt(x - 1, z) < 0 || groundOffsetAt(x, z + 1) < 0 || groundOffsetAt(x, z - 1) < 0) continue;
        if (trees.some((t) => Math.abs(t[0] - x) < 5 && Math.abs(t[1] - z) < 5 && Math.hypot(t[0] - x, t[1] - z) < Math.min(4.5, 1.2 + t[2] * 0.3))) continue; // not among the branches
        if (spots.some((s) => Math.hypot(s[0] - x, s[1] - z) < 7)) continue;
        spots.push([x, z]);
        const n = rnd() < 0.25 ? 1 : rnd() < 0.6 ? 2 : rnd() < 0.75 ? 3 : 4, a0 = rnd() * 6.28, R = n === 1 ? 0 : 0.46 + n * 0.07;
        for (let k = 0; k < n; k++) {
          const a = a0 + (k / n) * 6.28 + (rnd() - 0.5) * 0.35, px = x + Math.cos(a) * R, pz = z + Math.sin(a) * R;
          someone({ pos: [px, topFloorAt(px, pz), pz], still: true, turn: n === 1 ? a : a + Math.PI + (rnd() - 0.5) * 0.4, clip: n === 1 ? pick(['phone', 'phone', 'idle', 'pockets', 'crossed']) : k === 0 ? 'talk' : pick(['listen', 'idle', 'pockets', 'listen', 'talk', 'crossed']), tip: n === 1 ? 'Taking a break' : 'Talking with friends' });
        }
      }
    }
    // Waiting at stops
    for (const [x, z, r] of [...(props.busStops ?? []), ...(props.shelters ?? [])]) {
      if (x < -1000 || x > 720 || z < -530 || z > 430 || rnd() < 0.25) continue;
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) for (let tries = 0; tries < 6; tries++) {
        const px = x + (rnd() - 0.5) * 6, pz = z + (rnd() - 0.5) * 6;
        if (!clearAround(px, pz, 0.45) || groundOffsetAt(px, pz) < 0 || people.some((o) => o.still && Math.hypot(o.pos[0] - px, o.pos[2] - pz) < 0.8)) continue;
        someone({ pos: [px, topFloorAt(px, pz), pz], still: true, turn: Math.atan2(Math.cos(r), Math.sin(r)) + (rnd() - 0.5) * 1.6, clip: pick(['phone', 'phone', 'idle', 'pockets', 'listen', 'crossed']), tip: 'Waiting for the bus' });
        break;
      }
    }
    // On the benches; a seat is about 45 cm high and faces its local +z
    for (const [x, z, r, stone] of props.benches ?? []) {
      if (rnd() > (busy(x, z) ? 0.75 : 0.4)) continue;
      const two = rnd() < 0.4, y = topFloorAt(x, z);
      for (const o of two ? [-0.42, 0.4] : [(rnd() - 0.5) * 0.9]) {
        const f = stone ? 0.02 : 0.0; // sit back against the slats
        someone({ pos: [x + Math.cos(r) * o + Math.sin(r) * f, y - (stone ? 0 : 0.012), z - Math.sin(r) * o + Math.cos(r) * f], still: true, turn: Math.atan2(Math.cos(r), Math.sin(r)), clip: rnd() < 0.5 ? 'sit' : 'sitPhone', bag: false, size: 1, tip: 'Sitting outside' });
      }
    }
  }
  /** The same people and paths as populate leaves behind, from the file. */
  const KEPT = ['model', 'r', 'size', 'bag', 'rank', 'phase', 'dist', 'dir', 'side', 'walked', 'order', 'speed', 'clip', 'still', 'turn', 'title', 'tip', 'skin', 'shape', 'print', 'whim'];
  const hex = (o) => `#${o.getHexString()}`, dyes = new Map(), dye = (h) => { if (!dyes.has(h)) dyes.set(h, new THREE.Color(h)); return dyes.get(h); };
  let paths = [];
  function plan() {
    const short = (v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : Array.isArray(v) ? v.map(short) : v), at = new Map(paths.map((sh, i) => [sh, i])), who = new Map(people.map((p, i) => [p, i]));
    return {
      routes: paths.map((sh) => [packLine(sh), steps(sh.room.map((r) => r[0])), steps(sh.room.map((r) => r[1])), sh.ends, sh.busy]),
      people: people.filter((p) => !p.ride).map((p) => [KEPT.map((k) => short(p[k]) ?? null), p.sh ? at.get(p.sh) : -1, p.lead ? who.get(p.lead) : -1, p.pos.map(short), [...p.colours, p.shoes, p.boots, p.coat, p.shell, p.hat].map(hex)])
    };
  }
  function recall({ routes, people: list }) {
    paths = routes.map(([line, lo, hi, ends, busy]) => { const a = sums(lo), b = sums(hi); return Object.assign(unpackLine(line), { room: a.map((v, i) => [v, b[i]]), ends, busy }); });
    joints = new Map();
    for (const sh of paths) sh.ends.forEach((k, end) => { if (k) { if (!joints.has(k)) joints.set(k, []); joints.get(k).push({ sh, end }); } });
    for (const [kept, sh, lead, pos, [top, legs, hair, bag, shoes, boots, coat, shell, hat]] of list) {
      const p = { id: `P:${people.length}`, sex: kit.people[kept[0]].sex, kerb: 0, shown: false, pos, colours: [top, legs, hair, bag].map(dye), shoes: dye(shoes), boots: dye(boots), coat: dye(coat), shell: dye(shell), hat: dye(hat) };
      KEPT.forEach((k, i) => { if (kept[i] !== null) p[k] = kept[i]; });
      if (sh >= 0) p.sh = paths[sh];
      if (lead >= 0) p.lead = people[lead];
      people.push(p);
    }
  }
  function board() {
    for (const r of riders) someone({ still: true, bag: false, tip: 'On the river', ...r, colours: r.colours?.map((c) => new THREE.Color(c)) ?? [pick(palette.top), pick(palette.legs), pick(palette.hair.dark), palette.bag[0]] });
  }

  const ready = Promise.all([loadPeople(), crowdPlan]).then(async ([k, baked]) => {
    kit = k;
    if (baked) recall(baked);
    else {
      const [props, foliage, { walls }] = await Promise.all([fetch('./props.json').then((r) => r.json()), loadPlants(), fetch('./bridges.json').then((r) => r.json()).catch(() => ({ walls: [] }))]);
      populate(props, Array.from({ length: foliage.trees }, (_, i) => [foliage.x[i], foliage.z[i], foliage.h[i]]), walls);
    }
    board();
    turn = 0; // look round for them at once
    meshes = kit.people.map((p) => ROOM.map((room, level) => { const m = crowdMesh(p, level, kit.frames, room); group.add(m); return m; }));
  });

  // --- movement
  const f = [0, 0, 0], b = [0, 0, 0];
  const roomAt = (sh, d) => { let lo = 0, hi = sh.s.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (sh.s[m] < d) lo = m + 1; else hi = m; } return sh.room[lo]; };
  function step(p, dt, near) {
    const lead = p.lead;
    if (lead) {
      if (lead.sh !== p.sh || lead.dir !== p.dir) { p.sh = lead.sh; p.dir = lead.dir; p.dist = Math.max(0, Math.min(p.sh.total, lead.dist - p.dir * 0.3)); }
      p.speed = lead.speed + ((lead.dist - p.dist) * p.dir - (p.lag ?? 0.2)) * 0.5;
    }
    if (p.off !== undefined && near) { // wait at the kerb for a gap in the traffic
      const x = p.pos[0], z = p.pos[2], ux = Math.cos(p.turn), uz = Math.sin(p.turn);
      if ((p.look = (p.look ?? 0) - dt) < 0) { p.look = 0.3; p.held = groundOffsetAt(x, z) === 0 && groundOffsetAt(x + ux * 0.9, z + uz * 0.9) < 0 && trafficNear(x + ux * 3.2, z + uz * 3.2); }
      if (p.held) { p.idle = true; return; }
      p.idle = false;
    }
    const go = Math.max(0, p.speed) * dt;
    p.dist += go * p.dir;
    p.walked += go;
    if (p.dist > p.sh.total || p.dist < 0) {
      if (lead) p.dist = Math.max(0, Math.min(p.sh.total, p.dist));
      else {
        const end = p.dist < 0 ? 0 : 1, next = (joints.get(p.sh.ends[end]) ?? []).filter((o) => o.sh !== p.sh);
        if (next.length) { const n = pick(next); p.sh = n.sh; p.dir = n.end ? -1 : 1; p.dist = n.end ? n.sh.total : 0; } else { p.dist = end ? p.sh.total : 0; p.dir *= -1; }
      }
    }
    if (!near && p.placed) { sampleRoute(p.sh, p.dist, p.pos); p.placed = false; return; }
    sampleRoute(p.sh, p.dist, p.pos);
    if (!near) return;
    sampleRoute(p.sh, p.dist + p.dir * 0.8, f); sampleRoute(p.sh, p.dist - p.dir * 0.8, b);
    const a = Math.atan2(f[2] - b[2], f[0] - b[0]), [lo, hi] = roomAt(p.sh, p.dist);
    if (!p.placed) { p.turn = a; p.off = undefined; }
    p.turn += Math.atan2(Math.sin(a - p.turn), Math.cos(a - p.turn)) * Math.min(1, dt * 4);
    // Keep to the right, inside the clear width; where that is too narrow for two, walk in file
    const want = Math.max(lo, Math.min(hi, p.side * p.dir));
    p.off = (p.off ?? want) + (want - (p.off ?? want)) * Math.min(1, dt * 1.8);
    if (lead) p.lag = Math.abs((lead.off ?? 0) - want) < 0.55 * p.order ? 1.1 * p.order : 0.2;
    p.pos[0] -= Math.sin(a) * p.off * p.dir; p.pos[2] += Math.cos(a) * p.off * p.dir;
    p.placed = true;
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YZX'), v3 = new THREE.Vector3(), size = new THREE.Vector3();
  const frustum = new THREE.Frustum(), ball = new THREE.Sphere();
  let outfit = '', turn = 0, clock_ = 0, near = [], rest = [], scale = 0;
  const last = new THREE.Vector3(1e9, 0, 0);
  const notes = new Float32Array(FOLK.array.length);
  let noted = 0;
  /** Notes down someone at m4 for this frame; what draws them gets the number. */
  function note(p, clip, phase) {
    if (noted >= FOLK.room) return -1;
    const at = noted * FOLK.size;
    m4.toArray(notes, at);
    notes[at + 16] = clip * (kit.frames + 1); notes[at + 17] = phase; notes[at + 18] = p.bits; notes[at + 19] = p.skin;
    for (let k = 0; k < 8; k++) notes[at + 20 + k] = p.dyes[k];
    return noted++;
  }
  const inRoad = []; // people the traffic should stop for
  const placeOf = (p) => (p.ride ? p.ride.pose[0].p : p.pos);
  /** Moves someone by all the time that has passed since it was last done. */
  const catchUp = (p, close) => { const owed = clock_ - (p.then ?? clock_); p.then = clock_; if (owed > 0) step(p, owed, close); };
  /** Splits the crowd into those who may come into sight before this is asked again and everybody else. */
  function survey(eye, reach) {
    near = []; rest = [];
    for (const p of people) {
      const at = placeOf(p);
      if (Math.hypot(at[0] - eye.x, at[2] - eye.z) < reach + 12) near.push(p); else { p.shown = false; rest.push(p); }
    }
  }
  function update({ dt, mode, eye, camera, pxPerMetre, now }, on) {
    inRoad.length = 0;
    group.visible = on && (mode === 'walk' || pxPerMetre > 1.8);
    if (!meshes || !group.visible) return;
    const key = `${clock.weather}${Math.round(clock.hour * 2)}${quality.level}`;
    if (key !== outfit) { outfit = key; people.forEach(dress); }
    const moved = Math.hypot(eye.x - last.x, eye.z - last.z), jumped = mode === 'walk' && moved > 12;
    last.copy(eye);
    const walking = mode === 'walk', reach = walking ? REACH * quality.reach : 900 / pxPerMetre, secs = now / 1000, detail = quality.detail;
    clock_ += dt;
    for (const levels of meshes) for (const m of levels) { m.shown.length = m.hidden.length = 0; m.userData.bits = 0; }
    noted = 0;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (turn++ % 30 === 0 || jumped || moved > 8 || Math.abs(reach / scale - 1) > 0.05) { survey(eye, reach); scale = reach; }
    for (let i = turn % 16; i < rest.length; i += 16) if (!rest[i].still && !rest[i].away) catchUp(rest[i], false); // out of sight: now and then will do
    for (const p of near) {
      let dx = p.pos[0] - eye.x, dz = p.pos[2] - eye.z;
      let d = Math.hypot(dx, dz);
      if (p.ride) {
        const { p: at, yaw } = p.ride.pose[0], c = Math.cos(yaw), s = Math.sin(yaw);
        p.pos[0] = at[0] + c * p.at[0] + s * p.at[2]; p.pos[1] = at[1] + p.at[1]; p.pos[2] = at[2] - s * p.at[0] + c * p.at[2];
        p.turn = -yaw + p.face; dx = p.pos[0] - eye.x; dz = p.pos[2] - eye.z; d = Math.hypot(dx, dz);
      } else if (!p.still && !p.away && (d < 32 || (turn + p.model) % (d < 90 ? 2 : 4) === 0)) catchUp(p, d < reach + 5);
      if (jumped && !p.ride) p.ghost = d < 3.2; // nobody in the viewer's face on arrival
      else if (p.ghost && d > 5) p.ghost = false;
      p.shown = !p.away && !p.ghost && d < reach && (!p.ride || (p.ride.visible && p.ride.drawn !== false));
      if (!p.shown) continue;
      ball.center.set(p.pos[0], p.pos[1] + 0.9, p.pos[2]); ball.radius = 1.6;
      const seen = frustum.intersectsSphere(ball);
      if (!seen && (d > SHADOWS || !walking)) continue;
      const clip = kit.clipIndex[p.idle ? (p.bits & 64 ? 'hold' : p.bits & 2 ? 'phone' : 'idle') : p.does], seconds = kit.clips[clip][1];
      // Down off the kerb when crossing a street
      if (!p.ride && (d < 60 || !p.still) && walking) {
        if (d < 70 && (turn + p.model) % 4 === 0 || p.road === undefined) p.road = Math.abs(p.pos[1] - groundAt(p.pos[0], p.pos[2])) < 0.4 ? groundOffsetAt(p.pos[0], p.pos[2]) : 0;
        const road = d < 70 ? p.road : 0;
        p.kerb += (road - p.kerb) * Math.min(1, dt * 9);
        if (road < 0 && !p.still) inRoad.push(p);
      }
      let level = walking ? (d < LEVELS[0] ? 0 : d < LEVELS[1] * detail ? 1 : d < LEVELS[2] * detail ? 2 : 3) : pxPerMetre > 14 ? 1 : pxPerMetre > 7 ? 2 : 3;
      const levels = meshes[level < 3 ? p.model : p.sex === 'f' ? 0 : 5]; // so far off, one body of each sex does for all
      while (level < 3 && levels[level].shown.length >= levels[level].room) level++;
      let px = p.pos[0], pz = p.pos[2];
      if (walking && d < 0.9 && !p.ride) { const k = (0.9 - d) / Math.max(d, 0.05); px += dx * k; pz += dz * k; } // step round the viewer
      m4.compose(v3.set(px, p.pos[1] + 0.012 + p.kerb, pz), q.setFromEuler(e.set(0, -p.turn, 0)), size.setScalar(p.size));
      const phase = p.beat ? p.beat() : seconds ? (secs / seconds + p.phase) % 1 : (p.walked / (kit.people[p.model].stride[clip] * p.size)) % 1;
      // Near ones throw the shadow of a plainer model, and so do those behind the camera
      const shade = d < 3 ? 1 : 2, casts = walking && d < SHADOWS && (!seen || level !== shade);
      if (!seen && !casts) continue;
      const n = note(p, clip, phase);
      if (n < 0) continue;
      if (seen) { levels[level].shown.push(n); levels[level].userData.bits |= p.bits; }
      if (casts) { levels[shade].hidden.push(n); levels[shade].userData.bits |= p.bits; }
    }
    let first = 0;
    for (const levels of meshes) for (const m of levels) {
      m.first.value = first;
      for (const list of [m.shown, m.hidden]) for (const n of list) if (first < FOLK.room) FOLK.array.set(notes.subarray(n * FOLK.size, (n + 1) * FOLK.size), FOLK.size * first++);
      m.count = first - m.first.value;
      m.userData.seen = Math.min(m.count, m.shown.length);
      m.visible = m.count > 0;
      m.geometry.setDrawRange(0, m.userData.bits & WRAPPED ? Infinity : m.geometry.userData.plain);
    }
    if (first) sendFolk();
  }
  return { group, people, update, inRoad, ready, plan };
}
