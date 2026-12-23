import * as THREE from './vendor/three.module.js';
import * as Streets from './streets.js';
import { groundAt } from './terrain.js';

// Trees, shrubs and grass. foliage.json (build_foliage.py) says where every plant stands and how
// big it is. A few dozen models are grown here from branches and leaf sprays; plants near the
// walker use them directly, and everything else uses pictures of the same models, baked at start.

/** Metres: full models up to near, light models up to mid, then pictures. */
export const reach = { near: 38, mid: 100 };
const LESS = 0.36, GROW = 1.5; // share of its sprays a light model keeps, and how much larger they are drawn
const SMALL = 1.4, SMALL_REACH = 0.42; // plants lower than this (metres) hand over sooner
const BARK_METRES = 1.1;

export const foliageUniforms = {
  uEye: { value: new THREE.Vector3() }, uReach: { value: new THREE.Vector2(reach.near, reach.mid) }, uTime: { value: 0 },
  uSun: { value: new THREE.Vector3(0, 1, 0) }, uSnow: { value: 0 },
  uWinter: { value: 0 }, uNight: { value: 0 }, uLeafNormal: { value: null } // uWinter: deciduous trees are bare
};

const GRID = 4; // a leaf sheet is 4 x 4 cells

const seeded = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// --------------------------------------------------------------------------- growing a tree

// shape: crown half-width at height t (0 lowest leaves, 1 top), as a share of the widest point.
// leaf: linear tint over the sheet's common average.
// Habit: the trunk runs to trunk x height; boughs leave its last part (from..1), low ones at angle[0] from
// upright and high ones at angle[1], then bend up (lift > 0) or arch over (lift < 0); wob is how crooked they are.
const dome = (at, w, p, q) => (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - at) / w, p)), q);
const KINDS = [
  { name: 'elm', cells: [0, 1], bark: '#8d8378', leaf: [0.55, 0.66, 0.50], shape: (t) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.92)), 0.7) * (0.45 + 0.6 * t), trunk: 0.42, from: 0.72, boughs: 7, angle: [0.62, 0.22], lift: -0.035, wob: 0.10, droop: 0.55 },
  { name: 'oak', cells: [2, 15], bark: '#85796c', leaf: [0.52, 0.61, 0.45], shape: dome(0.4, 0.62, 2.4, 0.5), trunk: 0.74, from: 0.30, boughs: 13, angle: [1.45, 0.55], lift: 0.02, wob: 0.22, droop: 0.1 },
  { name: 'maple', cells: [3], bark: '#8b8379', leaf: [0.52, 0.65, 0.47], shape: dome(0.36, 0.66, 2, 0.55), trunk: 0.66, from: 0.32, boughs: 15, angle: [1.05, 0.35], lift: 0.05, wob: 0.09, droop: 0.15 },
  { name: 'linden', cells: [4], bark: '#7f786f', leaf: [0.50, 0.63, 0.49], shape: (t) => Math.pow(Math.max(0, 1 - t), 0.55) * Math.min(1, 0.55 + t * 2), trunk: 0.9, from: 0.2, boughs: 21, angle: [1.4, 0.5], lift: 0.04, wob: 0.08, droop: 0.35 },
  { name: 'locust', cells: [5], bark: '#756b61', leaf: [0.66, 0.75, 0.46], shape: dome(0.55, 0.6, 2, 0.6), trunk: 0.5, from: 0.62, boughs: 7, angle: [1.0, 0.45], lift: 0.0, wob: 0.17, droop: 0.4, open: true },
  { name: 'spruce', cells: [8], bark: '#6f625a', leaf: [0.50, 0.57, 0.52], conifer: true },
  { name: 'pine', cells: [9], bark: '#94735c', leaf: [0.54, 0.60, 0.48], conifer: true, open: true },
  { name: 'ornamental', cells: [7], bark: '#6d625c', leaf: [0.54, 0.65, 0.48], shape: dome(0.42, 0.62, 2, 0.5), trunk: 0.5, from: 0.6, boughs: 8, angle: [1.1, 0.4], lift: 0.01, wob: 0.2, droop: 0.05 },
  { name: 'shrub', cells: [7], bark: '#6d625c', leaf: [0.44, 0.57, 0.38], shrub: true },
  { name: 'shrub', cells: [0], bark: '#6d625c', leaf: [0.46, 0.58, 0.38], shrub: true },
  // Young growth under the gorge woods: several leaning stems, leafy almost to the ground.
  { name: 'thicket', cells: [6, 4], bark: '#7a7067', leaf: [0.52, 0.65, 0.46], shape: (t) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.8)), 0.6), trunk: 0.8, from: 0.15, boughs: 7, angle: [0.9, 0.4], lift: 0.05, wob: 0.18, droop: 0.3, stems: 3 },
  // Willow along the water: long stems arching out.
  { name: 'willow', cells: [10], bark: '#7a6a58', leaf: [0.60, 0.70, 0.50], shrub: true, arch: true },
  { name: 'cottonwood', cells: [6], bark: '#8f877b', leaf: [0.56, 0.67, 0.49], shape: (t) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.8)), 0.6) * (0.75 + 0.3 * t), trunk: 0.8, from: 0.25, boughs: 11, angle: [1.1, 0.3], lift: 0.035, wob: 0.16, droop: 0.2, open: true },
  { name: 'birch', cells: [7], bark: '#d9d4ca', leaf: [0.60, 0.70, 0.46], shape: (t) => Math.pow(Math.max(0, 1 - t), 0.5) * Math.min(1, 0.5 + t * 2.2), trunk: 0.92, from: 0.2, boughs: 13, angle: [0.95, 0.4], lift: -0.03, wob: 0.09, droop: 0.75, stems: 2 },
  { name: 'hedge', cells: [11], bark: '#26301f', leaf: [0.40, 0.52, 0.36], block: true, evergreen: true },
  { name: 'reed', cells: [12], bark: '#6d625c', leaf: [0.70, 0.74, 0.52], tuft: 9 },
  { name: 'herb', cells: [13], bark: '#6d625c', leaf: [0.58, 0.72, 0.42], tuft: 8 },
  { name: 'flowers', cells: [14], bark: '#6d625c', leaf: [0.80, 0.85, 0.75], tuft: 9 },
  { name: 'log', cells: [6], bark: '#6b6056', leaf: [0.5, 0.6, 0.4], log: true }
];
// Two sizes of each tree, so leaves keep a believable size when a model is stretched to fit.
const SIZES = {
  willow: [[2.6, 2.1, 0]], ornamental: [[4.6, 2, 1.3], [6.2, 2.6, 1.7]], thicket: [[5, 2.3, 0.35]], birch: [[9, 2.6, 1.6]],
  hedge: [[1, 0.62, 0]], reed: [[1.7, 0.8, 0]], herb: [[0.9, 0.7, 0]], flowers: [[0.55, 0.5, 0]], log: [[0.9, 3.6, 0]]
};
const MODELS = KINDS.flatMap((k, kind) => (SIZES[k.name] ?? (k.shrub ? [[1.6, 1.1, 0]] : k.conifer ? [[9, 2, 0.7], [16, 3, 1.6]] : [[10, 3.6, 2.4], [18, 6, 4.2]])).map(([h, r, base]) => ({ kind, h, r, base })));

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Trunk, boughs, branches and twigs, each a smooth curve that stops at the crown's edge; sprays sit on the twigs. */
function growBroadleaf(m, spec, rand) {
  const crown = m.h - m.base, limbs = [], sprays = [], b0 = rand() * 6.28, b1 = rand() * 6.28;
  const step = 0.2 + m.h * 0.013, spray = 1.02 + m.h * 0.013;
  const jit = (k) => V((rand() - 0.5) * k, (rand() - 0.5) * k, (rand() - 0.5) * k);
  // An uneven outline: whole boughs reach further or fall short.
  const edge = (p) => {
    const t = (p.y - m.base) / crown, a = Math.atan2(p.z, p.x);
    return m.r * spec.shape(Math.max(0, Math.min(0.99, t))) * (0.84 + 0.17 * Math.sin(a * 2 + b0 + t * 4) + 0.13 * Math.sin(a * 5 + b1 - t * 7)) - spray * 0.5;
  };
  const inside = (p, slack) => p.y < m.h - spray * 0.7 && Math.hypot(p.x, p.z) < Math.max(edge(p), m.r * 0.12) * slack;
  function limb(from, dir, aim, length, level, up, lift, wob, slack = 1) {
    const s = level > 2 ? step * 0.7 : step, d = dir.clone().normalize(), p = [from.clone()], bend = jit(wob);
    const n = Math.max(2, Math.round(length / s));
    for (let i = 0; i < n; i++) {
      bend.multiplyScalar(0.72).add(jit(wob));
      d.add(bend.clone().multiplyScalar(s)).addScaledVector(UP, lift * s);
      if (i < 4) d.addScaledVector(aim, 0.55); // leaves along its parent and curves away
      d.normalize();
      const q = p.at(-1).clone().addScaledVector(d, s);
      if (i > 2 && !inside(q, slack)) break;
      p.push(q);
    }
    const l = { p, level, up, kids: [] };
    limbs.push(l);
    return l;
  }
  const dirAt = (l, i) => l.p[Math.min(l.p.length - 1, i + 1)].clone().sub(l.p[Math.max(0, i - 1)]).normalize();
  const kid = (l, i, aim, ...rest) => { const k = limb(l.p[i], dirAt(l, i), aim, ...rest); k.up = l; k.at = i; l.kids.push(k); return k; };
  const beside = (d, angle, roll) => { // a direction leaning away from d
    const a = V(0.21, 0.13, 0.97).cross(d).normalize(), b = a.clone().cross(d);
    return d.clone().multiplyScalar(Math.cos(angle)).addScaledVector(a, Math.sin(angle) * Math.cos(roll)).addScaledVector(b, Math.sin(angle) * Math.sin(roll));
  };
  const twig = (l, i, roll) => {
    const at = l.p[i], depth = edge(at) - Math.hypot(at.x, at.z);
    if (depth > 0.9 + m.r * 0.28 && rand() < 0.8) return; // no leaves where no light gets in
    const k = kid(l, i, beside(dirAt(l, i), 0.75 + rand() * 0.45, roll).addScaledVector(UP, 0.25 - spec.droop * 0.7).normalize(), 0.45 + rand() * 0.75, 3, l, -spec.droop * 0.4, 0.35, 1.12);
    k.level = 3;
    leafOut(k, 0.45);
    leafOut(k, 1);
  };
  const leafOut = (l, t) => {
    const i = Math.min(l.p.length - 1, Math.max(1, Math.round((l.p.length - 1) * t))), d = dirAt(l, i).multiplyScalar(0.9).add(jit(1.5)).addScaledVector(UP, 0.12 - spec.droop * 0.75).normalize();
    sprays.push([l.p[i].clone().addScaledVector(d, -spray * 0.14), d, spray * (0.78 + rand() * 0.42)]);
  };
  const stems = spec.stems ?? 1;
  for (let s = 0; s < stems; s++) {
    const a0 = s * 2.4 + rand(), lean = stems > 1 ? V(Math.cos(a0) * 0.35, 1, Math.sin(a0) * 0.35) : V((rand() - 0.5) * 0.12, 1, (rand() - 0.5) * 0.12);
    const trunk = { p: [V(Math.cos(a0) * 0.1 * s, 0, Math.sin(a0) * 0.1 * s)], level: 0, kids: [] }, d = lean.normalize(), bend = V(0, 0, 0), top = m.h * spec.trunk * (1 - s * 0.12);
    while (trunk.p.at(-1).y < top) {
      const y = trunk.p.at(-1).y, len = y < 1.5 ? 0.16 : step;
      bend.multiplyScalar(0.8).add(jit(spec.wob * 0.14));
      d.add(bend.clone().multiplyScalar(len)).addScaledVector(UP, 0.06 * len).normalize();
      trunk.p.push(trunk.p.at(-1).clone().addScaledVector(d, len));
    }
    limbs.push(trunk);
    const n = Math.max(3, Math.round(spec.boughs / (stems > 1 ? stems * 0.75 : 1)) - (m.h < 12 ? 1 : 0));
    let turn = rand() * 6.28;
    for (let k = 0; k <= n; k++) {
      const u = k / n, y = Math.max(top * (spec.from + (1 - spec.from) * u), m.base * (stems > 1 ? 1 : 0.85));
      const i = k === n ? trunk.p.length - 1 : Math.max(1, trunk.p.findIndex((q) => q.y >= y));
      turn += 2.4 + (rand() - 0.5) * 0.8;
      const lie = k === n ? 0.12 : spec.angle[0] + (spec.angle[1] - spec.angle[0]) * u + (rand() - 0.5) * 0.24;
      const aim = V(Math.cos(turn) * Math.sin(lie), Math.cos(lie), Math.sin(turn) * Math.sin(lie));
      const bough = kid(trunk, i, aim, m.h, 1, trunk, spec.lift, spec.wob, 0.9 + rand() * 0.2);
      bough.level = 1;
      const N = bough.p.length;
      let side = rand() * 6.28;
      for (let j = Math.max(2, Math.round(N * 0.2)); j < N; j += rand() < (spec.open ? 0.42 : 0.6) ? 1 : 2) {
        const t = j / N;
        side += 2.6 + rand() * 0.9;
        const reachOut = Math.max(0.9, (0.16 + 0.30 * (1 - t)) * m.r * (0.7 + rand() * 0.6) + 0.35);
        const br = kid(bough, j, beside(dirAt(bough, j), 0.8 + rand() * 0.35, side), reachOut, 2, bough, 0.03 - spec.droop * 0.08, spec.wob * 1.5, 1.04);
        br.level = 2;
        const B = br.p.length;
        for (let q = 1; q < B; q++) twig(br, q, q * 2.6 + rand());
        leafOut(br, 1);
        if (t > 0.45) twig(bough, j, side + 1.7);
      }
      leafOut(bough, 1); leafOut(bough, 0.92);
    }
  }
  return { limbs, sprays };
}

function growConifer(m, spec, rand) {
  const trunk = { p: [], level: 0, kids: [] }, limbs = [trunk], sprays = [], n = 16;
  for (let i = 0; i <= n; i++) trunk.p.push(V((rand() - 0.5) * 0.06, (m.h * 0.98 * i) / n, (rand() - 0.5) * 0.06));
  const gap = spec.open ? m.h * 0.062 : m.h * 0.036;
  for (let y = m.base, k = 0; y < m.h * 0.96; y += gap * (0.8 + rand() * 0.4), k++) {
    const t = (y - m.base) / (m.h - m.base);
    const w = spec.open ? m.r * Math.sqrt(Math.max(0.05, 1 - Math.pow(Math.abs(t - 0.45) / 0.62, 2))) * (0.6 + rand() * 0.6) : m.r * (1 - t) * (0.74 + rand() * 0.36) + 0.15;
    const count = spec.open ? 5 : 8;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * 6.2832 + k * 1.3 + (rand() - 0.5) * 0.6, L = w * (0.72 + rand() * 0.4);
      const at = Math.min(n - 1, Math.round((y / (m.h * 0.98)) * n)), from = V(trunk.p[at].x, y, trunk.p[at].z), sag = spec.open ? 0.22 : -0.30 + t * 0.75, curl = spec.open ? 0.1 : 0.22;
      const p = [0, 0.33, 0.66, 1].map((s) => from.clone().add(V(Math.cos(a) * L * s, L * (sag * s + curl * s * s * s), Math.sin(a) * L * s)));
      const limb = { p, level: 1, up: trunk, at, kids: [] };
      limbs.push(limb); trunk.kids.push(limb);
      const on = (s) => { const q = Math.min(2, Math.floor(s * 3)); return p[q].clone().lerp(p[q + 1], s * 3 - q); };
      const along = p[3].clone().sub(p[1]).normalize();
      if (spec.open) {
        for (let j = 0; j < 9; j++) sprays.push([on(0.34 + j * 0.08), along.clone().add(V((rand() - 0.5) * 1.3, 0.3 + rand() * 0.5, (rand() - 0.5) * 1.3)).normalize(), Math.min(1.1, 0.5 + L * 0.22)]);
      } else {
        const s = Math.max(0.45, Math.min(1.1, L * 0.55));
        for (let d = 0.1; d < L; d += s * 0.34) for (const lean of [-1, 1]) sprays.push([on(d / L), along.clone().add(V((rand() - 0.5) * 0.7, (rand() - 0.5) * 0.3 - 0.12, (rand() - 0.5) * 0.7)).normalize(), s * (0.8 + rand() * 0.4), lean]);
      }
    }
  }
  sprays.push([V(0, m.h * 0.93, 0), V(0, 1, 0), m.h * 0.07]);
  return { limbs, sprays };
}

/** Smooth tubes. A branch is as thick as the twigs it feeds need it to be, and swells where it joins. */
function woodGeometry(limbs, m, thin, sides, every) {
  const stem = (0.035 + m.h * 0.0145) * (KINDS[m.kind].stems === 3 ? 0.4 : KINDS[m.kind].stems ? 0.7 : 1), E = 2.35, tip = 0.0035;
  for (let k = limbs.length - 1; k >= 0; k--) if (limbs[k].p.length) { // children come after their parents
    const l = limbs[k], n = l.p.length;
    l.r = new Array(n);
    let sum = Math.pow(tip * (1 + (3 - Math.min(3, l.level)) * 0.6), E);
    for (let i = n - 1; i >= 0; i--) {
      sum += Math.pow(tip * 0.5, E);
      for (const c of l.kids) if (c.at === i) sum += c.r0;
      l.r[i] = Math.pow(sum, 1 / E);
    }
    l.r0 = sum;
  }
  if (!limbs.length) limbs.push({ p: [], r: [1], level: 0, kids: [], up: null, none: true });
  const widest = limbs[0].r[0], pull = 0.12, k0 = stem / (widest * Math.pow(widest / tip, pull)); // twigs keep their size, boughs grow with the trunk
  const position = [], normal = [], uv = [], index = [];
  for (const l of limbs) {
    const r = l.r.map((v) => v * Math.pow(Math.max(1, v / tip), pull) * (1 + (k0 - 1) * Math.min(1, v / (tip * 6))));
    if (l.none || (l.up && r[0] < thin)) continue;
    const n = r[0] > 0.12 ? sides : r[0] > 0.045 ? Math.ceil(sides * 0.6) : r[0] > 0.018 ? Math.max(3, Math.ceil(sides * 0.4)) : 3;
    const around = Math.max(1, Math.round((r[0] * 6.28) / BARK_METRES));
    const a = V(0, 0, 0), b = V(0, 0, 0), last = l.p.length - 1;
    let v = 0, prev = -1, side = V(0.31, 0.17, 0.93);
    for (let i = 0; i <= last; i++) {
      if (i) v += l.p[i].distanceTo(l.p[i - 1]) / BARK_METRES;
      if (r[i] < thin * 0.5 && i > 1 && i < last) { if (i % 2) continue; } else if (every > 1 && i && i < last && i % every) continue;
      const axis = l.p[Math.min(last, i + 1)].clone().sub(l.p[Math.max(0, i - 1)]).normalize();
      a.copy(side).addScaledVector(axis, -side.dot(axis)).normalize(); side = a.clone(); // carried along, so the bark does not twist
      b.crossVectors(a, axis);
      const swell = l.up ? 1 + 0.5 * Math.exp((-i * l.p[0].distanceTo(l.p[1])) / (r[0] * 3)) : 1, w = i === last ? r[i] * 0.4 : Math.min(r[i] * swell, l.up ? l.up.r3?.[l.at] ?? 9 : 9), at = position.length / 3;
      for (let k = 0; k <= n; k++) {
        const t = (k / n) * 6.2832, c = Math.cos(t), s = Math.sin(t), x = a.x * c + b.x * s, y = a.y * c + b.y * s, z = a.z * c + b.z * s;
        position.push(l.p[i].x + x * w, l.p[i].y + y * w, l.p[i].z + z * w); normal.push(x, y, z); uv.push((k / n) * around, v);
      }
      if (prev >= 0) for (let k = 0; k < n; k++) index.push(prev + k, at + k, prev + k + 1, prev + k + 1, at + k, at + k + 1);
      prev = at;
    }
    l.r3 = r;
  }
  // Root flare, with a few buttresses running out into the ground.
  if (m.h > 3 && !m.lying) for (let i = 0; i < position.length; i += 3) {
    const y = position[i + 1], a = Math.atan2(position[i + 2], position[i]), ridge = Math.pow(0.5 + 0.5 * Math.sin(a * 5 + Math.sin(a * 2) + 1), 2);
    if (y < stem * 6 && Math.hypot(position[i], position[i + 2]) < stem * 1.6) {
      const f = 1 + Math.exp(-Math.max(0, y) / (stem * 1.5)) * (0.35 + 0.75 * ridge);
      position[i] *= f; position[i + 2] *= f;
      if (y < 0.05) position[i + 1] = -0.45;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

const small8 = (a) => new THREE.BufferAttribute(Int8Array.from(a, (v) => Math.round(v * 127)), 3, true);

/** Leaf sprays: [base, direction, size, flat]. Each is a card folded along its stem. share: how much of the full list this is. */
function leafGeometry(sprays, m, spec, rand, total) {
  const position = [], normal = [], uv = [], shade = [], side3 = [], dir3 = [], hinge = [], card = [], index = [];
  const mid = V(0, m.base + (m.h - m.base) * 0.42, 0), size = V(m.r, (m.h - m.base) * 0.58 + 0.1, m.r);
  const far = m.h < SMALL ? SMALL_REACH : 1;
  sprays.forEach(([base, dir, s, flat], order) => {
    const cell = spec.cells[Math.floor(rand() * spec.cells.length)], cx = (cell % GRID) / GRID, cy = (Math.floor(cell / GRID) + 1) / GRID; // cell's left edge and its bottom, image rows running down
    const out = base.clone().addScaledVector(dir, s * 0.5).sub(mid).divide(size), depth = Math.min(1, out.length());
    const round = out.clone().divide(size).normalize();
    if (!Number.isFinite(round.x)) round.set(0, 1, 0);
    // Sprays turn their faces to the light: outwards and up, loosely.
    let side = round.clone().multiplyScalar(0.8).add(V((rand() - 0.5) * 1.9, 0.35 + (rand() - 0.5) * 1.7, (rand() - 0.5) * 1.9)).cross(dir);
    if (flat) side = V(0, 1, 0).cross(dir).addScaledVector(V(0, 1, 0), flat * (0.55 + rand() * 0.6)); // twigs hang to both sides, like a tent, so they show from below and beside
    side.normalize();
    const face = V(0, 0, 0).crossVectors(dir, side).normalize();
    if (face.dot(round) < 0) face.negate();
    const at = position.length / 3, w = s * 0.5, bend = s * (0.05 + rand() * 0.12);
    const flip = rand() < 0.5 ? 1 : -1, ao = spec.tuft ? 0.8 : Math.max(0.27, Math.min(1, 0.16 + depth * depth * 0.8 + round.y * 0.16)) * (0.86 + rand() * 0.24);
    for (const [u, v] of [[-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
      const fold = (u ? -bend : 0) - v * v * bend * 1.2;
      const p = base.clone().addScaledVector(dir, v * s).addScaledVector(side, u * w).addScaledVector(face, fold);
      const n = round.clone().addScaledVector(face, 0.3).add(V(0, 0.2, 0)).normalize();
      position.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); card.push(u * w, v * s, fold * (V(0, 0, 0).crossVectors(dir, side).dot(face) < 0 ? -1 : 1));
      side3.push(side.x, side.y, side.z); dir3.push(dir.x, dir.y, dir.z); hinge.push(base.x, base.y, base.z);
      uv.push(cx + ((u * flip * 0.5 + 0.5) * 0.99 + 0.005) / GRID, cy - (v * 0.99 + 0.003) / GRID);
      shade.push(ao, order / total, far * flip); // light reaching it, when it is dropped with distance, and which plants hand over early
    }
    index.push(at, at + 1, at + 3, at + 1, at + 4, at + 3, at + 1, at + 2, at + 4, at + 2, at + 5, at + 4);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', small8(normal));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 3));
  g.setAttribute('hinge', new THREE.Float32BufferAttribute(hinge, 3));
  g.setAttribute('card', new THREE.Float32BufferAttribute(card, 3));
  g.setAttribute('along', small8(dir3));
  g.setAttribute('aside', small8(side3));
  g.setIndex(index);
  return g;
}

const barkTint = (spec) => new THREE.Color(spec.bark).multiplyScalar(4.1 / 2); // over the sheet's own mid grey
const leafless = (spec, winter) => winter && !spec.conifer && !spec.evergreen;

function growShrub(m, spec, rand) {
  const limbs = [], sprays = [], n = spec.arch ? 11 : 9, b0 = rand() * 6.28;
  for (let i = 0; i < n; i++) { // several stems from the ground
    const a = i * 2.4, lie = spec.arch ? 0.8 : 0.55, d = V(Math.cos(a) * lie, 1, Math.sin(a) * lie).normalize(), foot = V(Math.cos(a) * 0.1, 0, Math.sin(a) * 0.1), tall = spec.arch ? 0.75 + rand() * 0.35 : 0.6;
    const arc = (t) => foot.clone().addScaledVector(d, m.h * tall * t).add(V(Math.sin(t * 5 + i) * 0.05, -t * t * (spec.arch ? 0.5 : 0), Math.cos(t * 4 + i) * 0.05));
    limbs.push({ p: [0, 0.25, 0.5, 0.75, 1].map(arc), level: 1, kids: [] });
    if (spec.arch) for (let k = 0; k < 8; k++) { // sprays all along the stem, hanging towards its end
      const t = 0.2 + k * 0.115, q = arc(t);
      for (let j = 0; j < 2; j++) sprays.push([q, V(Math.cos(a) * (0.5 + t * 0.6) + (rand() - 0.5) * 1.3, 0.9 - t * 1.2 + (rand() - 0.5) * 0.8, Math.sin(a) * (0.5 + t * 0.6) + (rand() - 0.5) * 1.3).normalize(), 0.75 + rand() * 0.45]);
    }
  }
  for (let i = 0; i < (spec.arch ? 0 : 170); i++) {
    const y = 1 - (i + 0.5) / 170 * 1.35, a = i * 2.39996, k = Math.sqrt(Math.max(0, 1 - y * y)), f = (0.62 + rand() * 0.36) * (0.88 + 0.16 * Math.sin(a * 3 + b0 + y * 4));
    const p = V(Math.cos(a) * k * m.r * f, Math.max(0.05, m.h * (0.45 + y * 0.5 * f)), Math.sin(a) * k * m.r * f);
    const d = V(Math.cos(a) * k, y * 0.7 + 0.5, Math.sin(a) * k).add(V(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(1.1)).normalize();
    sprays.push([p.addScaledVector(d, -0.25), d, 0.5 + rand() * 0.28]);
  }
  return { limbs, sprays };
}

/** One metre of clipped hedge: leaves over a dark core. It runs along x and overlaps the next. */
function growHedge(m, rand) {
  const sprays = [], w = 0.36;
  for (let i = 0; i < 190; i++) {
    const s = rand(), x = (rand() - 0.5) * 1.05, p = s < 0.36 ? V(x, m.h * 0.9, (rand() - 0.5) * 2 * w) : V(x, m.h * (0.04 + rand() * 0.86), s < 0.68 ? w : -w);
    const d = (s < 0.36 ? V(0, 1, 0) : V(0, 0.55, Math.sign(p.z))).add(V((rand() - 0.5) * 1.6, (rand() - 0.5) * 0.7, (rand() - 0.5) * 0.9)).normalize();
    sprays.push([p.addScaledVector(d, -0.17), d, 0.28 + rand() * 0.1]);
  }
  for (let i = 0; i < 44; i++) { // the ends, for where a hedge stops
    const e = i % 2 ? 1 : -1, d = V(e, (rand() - 0.2) * 0.8, (rand() - 0.5) * 1.4).normalize();
    sprays.push([V(e * 0.44, m.h * (0.04 + rand() * 0.82), (rand() - 0.5) * 1.9 * w).addScaledVector(d, -0.1), d, 0.28 + rand() * 0.08]);
  }
  const core = new THREE.BoxGeometry(0.96, m.h * 0.9, w * 1.75).translate(0, m.h * 0.45, 0);
  return { core, sprays };
}

function growTuft(m, spec, rand) {
  const sprays = [];
  for (let i = 0; i < spec.tuft; i++) {
    const a = i * 2.4 + rand() * 0.6, d = (i ? 0.25 + rand() * 0.45 : 0) * m.r;
    sprays.push([V(Math.cos(a) * d, -0.02, Math.sin(a) * d), V(Math.cos(a) * 0.22 * rand(), 1, Math.sin(a) * 0.22 * rand()).normalize(), m.h * (0.72 + rand() * 0.34)]);
  }
  return { limbs: [], sprays };
}

/** A fallen trunk with the stubs of its boughs, lying along x. */
function growLog(m, rand) {
  const trunk = { p: [], level: 0, kids: [] }, limbs = [trunk];
  for (let i = 0; i <= 12; i++) { const t = i / 12; trunk.p.push(V((t * 2 - 1) * m.r, 0.16 + 0.12 * t + 0.05 * Math.sin(t * 7), 0.2 * Math.sin(t * 4))); }
  for (let k = 0; k < 7; k++) {
    const at = 4 + k, a = k * 2.1, p = [trunk.p[at]];
    for (let i = 0; i < 4 + (k % 3) * 2; i++) p.push(p.at(-1).clone().add(V(0.16 + rand() * 0.1, Math.max(p.at(-1).y < 0.1 ? 0.02 : -1, 0.17 * Math.sin(a) + (rand() - 0.4) * 0.1), 0.2 * Math.cos(a) + (rand() - 0.5) * 0.1)));
    const l = { p, level: 2, up: trunk, at, kids: [] };
    limbs.push(l); trunk.kids.push(l);
  }
  return { limbs, sprays: [] };
}

function growModel(m, seed) {
  const spec = KINDS[m.kind], rand = seeded(seed);
  const { limbs, sprays, core } = spec.block ? growHedge(m, rand) : spec.tuft ? growTuft(m, spec, rand) : spec.log ? growLog(m, rand)
    : spec.shrub ? growShrub(m, spec, rand) : spec.conifer ? growConifer(m, spec, rand) : growBroadleaf(m, spec, rand);
  const like = spec.log ? { ...m, h: 14, lying: true } : m; // a log is as thick as the tree it was
  const wood = core ? [core, core.clone()] : [woodGeometry(limbs, like, spec.stems ? 0.009 : 0.0065, 10, 1), woodGeometry(limbs, like, 0.014 + m.h * 0.0014, 6, 2)];
  // The light version is the first third of the sprays; the vertex shader draws them larger as the others go.
  const cap = m.h > 14 ? 1900 : 1100;
  const mix = sprays.map((q) => [rand(), q]).sort((a, b) => a[0] - b[0]).map((q) => q[1]).slice(0, cap);
  const total = Math.max(1, mix.length), few = mix.slice(0, Math.ceil(total * LESS));
  const again = Math.floor(rand() * 1e6) + 7, made = { ...m, spec, wood, leaves: [leafGeometry(mix, m, spec, seeded(again), total), leafGeometry(few, m, spec, seeded(again), total)] };
  if (!mix.length) { made.reach = m.r * 1.05; return made; }
  // Fit the grown crown to the size it was measured at, so trees stay off the walls they were measured beside.
  const p = made.leaves[0].attributes.position, out = [];
  let top = 0;
  for (let i = 0; i < p.count; i++) { out.push(Math.hypot(p.getX(i), p.getZ(i))); top = Math.max(top, p.getY(i)); }
  out.sort((a, b) => a - b);
  const k = spec.block ? 1 : Math.min(1.15, m.r / out[Math.floor(out.length * 0.97)]), ky = spec.block ? 1 : m.h / top;
  for (const g of [...made.wood, ...made.leaves]) {
    g.scale(k, ky, k);
    const at = g.attributes.hinge;
    if (at) for (let i = 0; i < at.count; i++) at.setXYZ(i, at.getX(i) * k, at.getY(i) * ky, at.getZ(i) * k);
  }
  made.reach = out.at(-1) * k;
  return made;
}

// --------------------------------------------------------------------------- materials

// No version of a plant is dithered into the next. Close by, sprays drop out one at a time while the others
// grow, until what is left is exactly the light model; further out those go too, in front of the picture.
const LEAF_VERT = `
attribute vec3 shade, along, aside, hinge, card;
uniform vec3 uEye; uniform vec2 uReach; uniform float uTime;
varying float vShade; varying vec3 vAlong, vAside, vUp, vToEye;
vec3 placeLeaf() {
  vec3 root = instanceMatrix[3].xyz, eye = uEye + vec3(0.0, 1.7, 0.0);
  mat3 turn = mat3(instanceMatrix);
  vec3 stem = normalize(turn * along), wide = normalize(turn * aside), at = (instanceMatrix * vec4(hinge, 1.0)).xyz;
  float far = abs(shade.z), d = distance(root.xz, uEye.xz) / far;
  float less = smoothstep(uReach.x * 0.35, uReach.x - 3.0, d), keep = mix(1.0, ${LESS.toFixed(2)}, less), grow = mix(1.0, ${GROW.toFixed(2)}, less);
  keep *= 1.0 - smoothstep(uReach.y * 0.86, uReach.y - 2.0, d) * 1.1;
  float size = grow * clamp((keep - shade.y) * 16.0 + step(0.999, keep), 0.0, 1.0);
  size *= pow(abs(determinant(turn)), far < 1.0 ? 0.333 : 0.13); // a tree stretched to its measured size keeps its leaves
  // Low growth parts around the walker instead of filling the view.
  vec3 off = at - eye;
  size *= max(smoothstep(1.5, 2.8, length(off)), smoothstep(1.2, 2.2, off.y));
  // A card seen edge-on would be a streak, so it turns some way towards the eye.
  vec3 toEye = normalize(-off);
  stem = normalize(stem - toEye * dot(stem, toEye) * 0.65);
  vec3 ideal = cross(stem, toEye);
  float span = length(ideal);
  ideal *= (dot(ideal, wide) < 0.0 ? -1.0 : 1.0) / max(span, 0.001);
  float flatOn = abs(dot(cross(wide, stem), toEye));
  wide = normalize(mix(wide, ideal, 0.85 * (1.0 - smoothstep(0.25, 0.8, flatOn)) * smoothstep(0.1, 0.3, span)));
  vec3 face = cross(stem, wide);
  vShade = shade.x; vAlong = mat3(viewMatrix) * stem; vAside = mat3(viewMatrix) * wide * sign(shade.z); vUp = vec3(wide.y * sign(shade.z), stem.y, face.y);
  vec3 p = at + (wide * card.x + stem * card.y + face * card.z) * size;
  float gust = sin(uTime * 0.7 + root.x * 0.05) * 0.5 + 0.7;
  return p + vec3(sin(uTime * 1.9 + hinge.y * 1.7 + root.x), 0.6 * sin(uTime * 2.7 + hinge.x * 2.3), cos(uTime * 1.6 + hinge.z * 1.9 + root.z)) * 0.03 * gust * card.y * far;
}`;
const PICTURE_FADE = `
uniform vec3 uEye; uniform vec2 uReach;
float picked(vec3 root, float tall) { return step(uReach.y * 0.86 * (tall < ${SMALL.toFixed(2)} ? ${SMALL_REACH.toFixed(2)} : 1.0), distance(root.xz, uEye.xz) + 0.001); }`;
const THIN_LEAF = `
  // Leaves scatter light through: a softer turn away from the sun, a warm glow when seen against it,
  // and a faint waxy sheen that takes the colour of the light rather than of the leaf.
  float facing = dot(geometryNormal, directLight.direction);
  float against = pow(saturate(dot(-geometryViewDir, directLight.direction) * 0.6 + 0.4), 3.0);
  vec3 irradiance = (saturate(facing * 0.85 + 0.15) + (0.16 + 0.62 * against) * saturate(0.75 - facing * 0.6) * vec3(1.12, 1.12, 0.42)) * directLight.color;
  reflectedLight.directSpecular += directLight.color * 0.010 * pow(saturate(dot(geometryNormal, normalize(directLight.direction + geometryViewDir))), 12.0);`;
// Moonlight and lamplight are too dim for the eye to see much green.
const LEAF_TONE = `diffuseColor.rgb = mix(diffuseColor.rgb, dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)) * vec3(0.72, 0.74, 0.78), uNight * 0.7);`;
const patchLeafLight = (s) => {
  s.fragmentShader = s.fragmentShader.replace('#include <lights_lambert_pars_fragment>', THREE.ShaderChunk.lights_lambert_pars_fragment
    .replace(/float dotNL = saturate\( dot\( geometryNormal, directLight\.direction \) \);\s*vec3 irradiance = dotNL \* directLight\.color;/, THIN_LEAF));
};
const share = (s) => Object.assign(s.uniforms, foliageUniforms);

function leafMaterial(map) {
  const mat = new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.4, alphaToCoverage: true });
  mat.customProgramCacheKey = () => 'leaf';
  mat.onBeforeCompile = (s) => {
    share(s);
    s.vertexShader = `${LEAF_VERT}\n${s.vertexShader}`
      .replace('#include <project_vertex>', 'vec3 leafAt = placeLeaf();\nvec4 mvPosition = viewMatrix * vec4(leafAt, 1.0);\ngl_Position = projectionMatrix * mvPosition;\nvToEye = -mvPosition.xyz;')
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(leafAt, 1.0);');
    s.fragmentShader = `#undef OPAQUE // three r160 would set alpha to 1 and undo the coverage\nvarying float vShade; varying vec3 vAlong, vAside, vUp, vToEye; uniform float uSnow, uWinter, uNight; uniform sampler2D uLeafNormal;\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
        vec4 leafTexel = texture2D(map, vMapUv);
        float seen = abs(dot(normalize(cross(vAside, vAlong)), normalize(vToEye)));
        diffuseColor.rgb *= leafTexel.rgb;
        diffuseColor.a = leafTexel.a * smoothstep(0.16, 0.42, seen);
        ${LEAF_TONE}
        vec3 leafInfo = texture2D(uLeafNormal, vMapUv).xyz;
        vec2 tilt = leafInfo.xy * 2.0 - 1.0;
        float up = dot(vec3(tilt, mix(0.55, 0.25, uWinter)), vUp);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.76, 0.82), uSnow * 0.8 * smoothstep(0.12, 0.5, up));`)
      .replace('#include <alphatest_fragment>', `
        if (diffuseColor.a < 0.05) discard;
        diffuseColor.a = mix(clamp((diffuseColor.a - 0.4) / max(fwidth(diffuseColor.a), 0.001) + 0.5, 0.0, 1.0), min(1.0, diffuseColor.a * 1.25), uWinter); // twigs are finer than a pixel
        if (diffuseColor.a < 0.02) discard;`)
      // Lit like the crown it belongs to, each leaf tilted its own way; the same for both faces.
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(normalize(vNormal) + (vAside * tilt.x + vAlong * tilt.y) * 0.85); vec3 nonPerturbedNormal = normal;')
      .replace('#include <aomap_fragment>', `float open = mix(vShade, 0.5 + 0.5 * vShade, uWinter) * leafInfo.z;
        reflectedLight.indirectDiffuse *= open * mix(vec3(1.62, 1.66, 1.25), vec3(1.0), uWinter); reflectedLight.directDiffuse *= 0.34 + 0.66 * open; reflectedLight.directSpecular *= open; // indirect light also filters through the leaves`)
      .replace('vec3 outgoingLight = reflectedLight.directDiffuse', 'vec3 outgoingLight = reflectedLight.directSpecular + reflectedLight.directDiffuse');
    patchLeafLight(s);
  };
  return mat;
}
/** Shadows need the same leaves in the same places. */
const leafDepth = (map) => new THREE.ShaderMaterial({
  uniforms: { ...foliageUniforms, map: { value: map } }, side: THREE.DoubleSide,
  vertexShader: `${LEAF_VERT}\nvarying vec2 vUv, vDepth; void main() { vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(placeLeaf(), 1.0); vDepth = gl_Position.zw; }`,
  fragmentShader: '#include <packing>\nuniform sampler2D map; varying vec2 vUv, vDepth; void main() { if (texture2D(map, vUv).a < 0.4) discard; gl_FragColor = packDepthToRGBA(0.5 * vDepth.x / vDepth.y + 0.5); }'
});

function barkMaterial(map, normalMap) {
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.95, metalness: 0 });
  mat.customProgramCacheKey = () => 'bark';
  mat.onBeforeCompile = (s) => {
    share(s);
    s.vertexShader = `varying vec2 vLift;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLift = vec2(normal.y, position.y);');
    s.fragmentShader = `varying vec2 vLift; uniform float uSnow;\n${s.fragmentShader}`.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(-0.05, 0.55, vLift.y)); // damp and dirty at the foot
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.88), uSnow * smoothstep(0.42, 0.62, vLift.x + diffuseColor.g * 0.5));`);
  };
  return mat;
}

// --------------------------------------------------------------------------- pictures of the models

const TURNS = 6, TILE = 168, LOW = 0.06, HIGH = 0.62; // views around, pixels, and two camera heights (radians)
const OVER = 4; // each picture is taken this many times larger, then averaged down, so twigs become haze and not noise

/** Bare crowns need fewer cards: twigs do not hide each other as leaves do. */
function thinOut(models, winter) {
  for (const m of models) for (const g of m.leaves) g.setDrawRange(0, leafless(m.spec, winter) && !m.spec.tuft ? Math.round(g.index.count / 12 * 0.42) * 12 : Infinity);
}

/** Photographs each model from around and above: colour in one sheet, normals and shading in another. */
function bakePictures(renderer, models, sheet, barkMap, winter) {
  thinOut(models, winter);
  const cols = TURNS * 2, rows = models.length;
  const make = () => new THREE.WebGLRenderTarget(cols * TILE, rows * TILE, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
  const colour = make(), detail = make();
  const big = new THREE.WebGLRenderTarget(TILE * OVER, TILE * OVER, { samples: 4, minFilter: THREE.LinearFilter });
  const vertexShader = `attribute vec3 shade, along, aside; varying vec2 vUv; varying vec3 vN, vAlong, vAside; varying float vS; uniform float leaf;
    void main() { vUv = uv; vN = normal; vAlong = along; vAside = aside * sign(shade.z); vS = leaf > 0.5 ? shade.x : 0.6; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const paint = (map, normalMap, leaf, tint, mode) => new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, normalMap: { value: normalMap }, leaf: { value: leaf }, tint: { value: tint } }, side: THREE.DoubleSide, vertexShader,
    fragmentShader: `uniform sampler2D map, normalMap; uniform float leaf; uniform vec3 tint; varying vec2 vUv; varying vec3 vN, vAlong, vAside; varying float vS;
      void main() { vec4 c = texture2D(map, vUv);
      if (leaf > 0.5 && c.a < 0.4) discard;
      ${mode ? 'vec3 q = leaf > 0.5 ? texture2D(normalMap, vUv).xyz : vec3(0.5, 0.5, 1.0); vec2 t = q.xy * 2.0 - 1.0; gl_FragColor = vec4(normalize(normalize(vN) + (vAside * t.x + vAlong * t.y) * 0.85) * 0.5 + 0.5, vS * q.z);' : 'gl_FragColor = vec4(sqrt(min(c.rgb * tint, 1.0)), 1.0);'} }`
  });
  const camera = new THREE.OrthographicCamera(), scene = new THREE.Scene(), clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  const shrink = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { map: { value: big.texture } }, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; void main() { vec4 c = vec4(0.0); for (int i = 0; i < ${OVER / 2}; i++) for (int j = 0; j < ${OVER / 2}; j++) c += texture2D(map, vUv + (vec2(i, j) - ${(OVER / 4 - 0.5).toFixed(2)}) * ${(2 / (TILE * OVER)).toFixed(8)}); gl_FragColor = c / ${(OVER * OVER / 4).toFixed(1)}; }`
  }));
  shrink.frustumCulled = false;
  const paper = new THREE.Scene().add(shrink);
  renderer.getClearColor(clear);
  const before = renderer.getRenderTarget(), auto = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);
  models.forEach((m, row) => {
    m.frames = [LOW, HIGH].map((el) => ({ w: m.reach * 1.03, h: (m.h * Math.cos(el)) / 2 + m.reach * Math.sin(el) + m.h * 0.03 }));
    const bark = barkTint(m.spec), leaf = new THREE.Color(...(leafless(m.spec, winter) ? [1, 1, 1] : m.spec.leaf));
    for (const mode of [0, 1]) {
      scene.clear();
      scene.add(new THREE.Mesh(m.wood[0], paint(barkMap, null, 0, bark, mode)), new THREE.Mesh(m.leaves[0], paint(sheet.map, sheet.normal, 1, leaf, mode)));
      const target = mode ? detail : colour;
      target.texture.generateMipmaps = row === rows - 1;
      for (let c = 0; c < cols; c++) {
        const high = c >= TURNS, a = ((c % TURNS) / TURNS) * Math.PI * 2, el = high ? HIGH : LOW, f = m.frames[+high];
        Object.assign(camera, { left: -f.w, right: f.w, top: f.h, bottom: -f.h, near: 0.1, far: 200 });
        camera.position.set(Math.cos(a) * Math.cos(el) * 80, m.h / 2 + Math.sin(el) * 80, Math.sin(a) * Math.cos(el) * 80);
        camera.lookAt(0, m.h / 2, 0);
        camera.updateProjectionMatrix();
        renderer.setRenderTarget(big);
        renderer.clear();
        renderer.render(scene, camera);
        target.viewport.set(c * TILE, row * TILE, TILE, TILE);
        renderer.setRenderTarget(target);
        renderer.render(paper, camera);
      }
    }
    scene.traverse((o) => o.material?.dispose());
  });
  renderer.autoClear = auto;
  renderer.setRenderTarget(before);
  renderer.setClearColor(clear, alpha);
  big.dispose(); shrink.material.dispose(); shrink.geometry.dispose();
  return { colour: colour.texture, detail: detail.texture, rows, cols };
}

/** A card per plant that turns to the camera, or to the sun when it is casting a shadow. */
function pictureMesh(plants, models, sheet) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const n = plants.length, root = new Float32Array(n * 4), form = new Float32Array(n * 4), frame = new Float32Array(n * 4), tint = new Float32Array(n * 3);
  plants.forEach((p, i) => {
    const m = models[p.model];
    root.set([p.x, p.y, p.z, p.turn], i * 4);
    form.set([p.sx, p.sy, m.h / 2, p.model], i * 4);
    frame.set([m.frames[0].w, m.frames[0].h, m.frames[1].w, m.frames[1].h], i * 4);
    tint.set(p.tint, i * 3);
  });
  for (const [name, a, k] of [['root', root, 4], ['form', form, 4], ['frame', frame, 4], ['tint', tint, 3]]) g.setAttribute(name, new THREE.InstancedBufferAttribute(a, k));
  g.instanceCount = n;
  const VERT = `
    attribute vec4 root, form, frame; attribute vec3 tint; varying vec3 vTint; varying vec2 vA, vB; varying float vMix, vTurn;`;
  const BODY = `
    vec3 toEye = projectionMatrix[2][3] == 0.0 ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(cameraPosition - root.xyz - vec3(0.0, form.y * form.z, 0.0));
    float high = step(0.34, toEye.y), el = high > 0.5 ? ${HIGH.toFixed(2)} : ${LOW.toFixed(2)};
    float az = atan(toEye.z, toEye.x);
    vec2 size = high > 0.5 ? frame.zw : frame.xy;
    vec3 across = vec3(sin(az), 0.0, -cos(az)), upward = vec3(-cos(az) * sin(el), cos(el), -sin(az) * sin(el));
    vec3 offset = across * position.x * size.x + upward * position.y * size.y;
    vec3 transformed = root.xyz + vec3(offset.x * form.x, form.z * form.y + offset.y * form.y, offset.z * form.x);
    float view = mod((az - root.w) / 6.28318530718 * ${TURNS}.0 + ${TURNS * 2}.0, ${TURNS}.0), first = floor(view);
    vMix = smoothstep(0.3, 0.7, view - first); vTurn = root.w; vTint = tint;
    vec2 cell = vec2(1.0 / ${(sheet.cols).toFixed(1)}, 1.0 / ${(sheet.rows).toFixed(1)}), in01 = position.xy * 0.494 + 0.5;
    vA = (vec2(first + high * ${TURNS}.0, form.w) + in01) * cell;
    vB = (vec2(mod(first + 1.0, ${TURNS}.0) + high * ${TURNS}.0, form.w) + in01) * cell;`;
  const mat = new THREE.MeshLambertMaterial({ alphaToCoverage: true });
  const sheets = { sheetColour: { value: sheet.colour }, sheetDetail: { value: sheet.detail } };
  const FRAG = 'uniform sampler2D sheetColour, sheetDetail; varying vec3 vTint; varying vec2 vA, vB; varying float vMix, vTurn;';
  mat.onBeforeCompile = (s) => {
    share(s); Object.assign(s.uniforms, sheets);
    s.vertexShader = `${VERT}\n${PICTURE_FADE}\nuniform vec3 uSun;\n${s.vertexShader}`
      .replace('#include <begin_vertex>', `${BODY}\ntransformed *= picked(root.xyz, form.y * form.z * 2.0);`)
      // Look up shadows on the sunny side, so a tree is not shaded by its own picture.
      .replace('#include <shadowmap_vertex>', 'worldPosition.xyz += uSun * (frame.x * form.x + 0.4);\n#include <shadowmap_vertex>');
    s.fragmentShader = `#undef OPAQUE\n${FRAG}\nuniform float uSnow, uWinter, uNight;\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
        vec4 pic = mix(texture2D(sheetColour, vA), texture2D(sheetColour, vB), vMix), info = mix(texture2D(sheetDetail, vA), texture2D(sheetDetail, vB), vMix);
        if (pic.a < 0.08) discard;
        pic.rgb /= pic.a; info /= pic.a; // empty texels are black
        diffuseColor = vec4(pic.rgb * pic.rgb * vTint, mix(clamp((pic.a - 0.38) / max(fwidth(pic.a), 0.001) + 0.5, 0.0, 1.0), min(1.0, pic.a * 1.5), uWinter));
        ${LEAF_TONE}
        if (diffuseColor.a < 0.02) discard;
        vec3 grown = info.xyz * 2.0 - 1.0;
        float ct = cos(vTurn), st = sin(vTurn);
        grown = normalize(vec3(ct * grown.x - st * grown.z, grown.y, st * grown.x + ct * grown.z));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.8, 0.86), uSnow * 0.7 * smoothstep(0.1, 0.8, grown.y));`)
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize((viewMatrix * vec4(grown, 0.0)).xyz); vec3 nonPerturbedNormal = normal;')
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= info.a; reflectedLight.directDiffuse *= 0.12 + 0.56 * info.a; // stands in for boughs shading each other');
    patchLeafLight(s);
  };
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.customDepthMaterial = new THREE.ShaderMaterial({
    uniforms: { ...sheets, ...foliageUniforms }, side: THREE.DoubleSide,
    vertexShader: `${VERT}\n${PICTURE_FADE}\nvarying vec2 vDepth; void main() { ${BODY}\ntransformed *= picked(root.xyz, form.y * form.z * 2.0); gl_Position = projectionMatrix * viewMatrix * vec4(transformed, 1.0); vDepth = gl_Position.zw; }`,
    fragmentShader: `#include <packing>\n${FRAG}\nvarying vec2 vDepth;
      void main() { if (mix(texture2D(sheetColour, vA).a, texture2D(sheetColour, vB).a, vMix) < 0.4) discard; gl_FragColor = packDepthToRGBA(0.5 * vDepth.x / vDepth.y + 0.5); }`
  });
  mesh.userData.sheets = sheets;
  return mesh;
}

// --------------------------------------------------------------------------- the woods

/** Loaded as bitmaps, not through a canvas, which would blacken the colour under transparent texels. */
async function loadSheet(name) {
  const loader = new THREE.ImageBitmapLoader().setOptions({ premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const [full, strip, tilt] = await Promise.all(['', '_m', '_n'].map((k) => loader.loadAsync(`./textures/foliage_${name}${k}.webp`)));
  // The smaller mips come ready made (see build_leaves.py), stacked under each other.
  const levels = [full];
  for (let y = 0, w = strip.width; y + w <= strip.height; y += w, w /= 2) levels.push(createImageBitmap(strip, 0, y, w, w, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
  const chain = await Promise.all(levels);
  const [map, normal] = [full, tilt].map((image) => {
    const t = new THREE.Texture(image);
    t.flipY = false;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  });
  map.mipmaps = chain;
  map.generateMipmaps = false;
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, normal };
}

export async function createFoliage(renderer) {
  const t0 = performance.now(), data = await fetch('./foliage.json').then((r) => r.json());
  const loader = new THREE.TextureLoader();
  const [summer, barkMap, barkNormal] = await Promise.all([loadSheet('summer'), loader.loadAsync('./textures/foliage_bark.jpg'), loader.loadAsync('./textures/foliage_bark_n.jpg')]);
  for (const t of [barkMap, barkNormal]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; }
  barkMap.colorSpace = THREE.SRGBColorSpace;
  const models = MODELS.map((m, i) => ({ ...growModel(m, 1009 + i * 7919), far: m.h < SMALL ? SMALL_REACH : 1 }));

  const t1 = performance.now(), plants = [], sizesOf = KINDS.map((_, kind) => models.map((m, i) => i).filter((i) => models[i].kind === kind));
  const tint = (c, k, much) => [c >> 8, (c >> 4) & 15, c & 15].map((v) => k * Math.min(1.35, Math.max(0.62, 1 + (v / 8 - 1) * much)));
  const add = (x, z, h, r, base, kind, c) => {
    const rand = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
    const sizes = sizesOf[kind];
    const model = sizes.reduce((a, b) => (Math.abs(Math.log(models[b].h / h)) < Math.abs(Math.log(models[a].h / h)) ? b : a));
    const m = models[model];
    plants.push({ x, z, y: groundAt(x, z), h, model, sx: Math.max(0.35, r / m.r), sy: h / m.h, turn: rand * 6.2832, tint: tint(c, 0.88 + ((rand * 71) % 1) * 0.22, KINDS[kind].shrub ? 0.2 : 0.45), trunk: 0.05 + h * 0.014 });
  };
  for (const [x, z, h, r, base, kind, c] of data.trees) if (h > 1.5) add(x, z, h, r, base, kind, c);
  const shrubKinds = [8, 9];
  for (const [x, z, h, r, c] of data.shrubs) add(x, z, h, r, 0, shrubKinds[Math.abs(Math.floor(x / 9) + Math.floor(z / 9)) % 2], c);

  for (const [x, z, h, r, kind, c, lx, lz, turn] of data.brush ?? []) {
    add(x, z, h, r, 0, kind, c);
    Object.assign(plants.at(-1), { lx, lz }, turn === undefined ? {} : { turn });
  }

  const CELL = 24, cells = new Map();
  for (const p of plants) {
    const key = `${Math.floor(p.x / CELL)}_${Math.floor(p.z / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(p);
  }
  const around = (x, z, r, visit) => {
    for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) {
      for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) for (const p of cells.get(`${i}_${j}`) ?? []) visit(p);
    }
  };

  const group = new THREE.Group();
  const seasons = { summer: { ...bakePictures(renderer, models, summer, barkMap, false), ...summer } };
  foliageUniforms.uLeafNormal.value = summer.normal;
  const pictures = pictureMesh(plants, models, seasons.summer);
  group.add(pictures);
  const stand = new THREE.Group();
  group.add(stand);
  const leaves = leafMaterial(summer.map), leafShadow = leafDepth(summer.map), barks = barkMaterial(barkMap, barkNormal);
  const room = [260, 900];
  const sets = models.map((m) => [0, 1].map((l) => {
    const pair = [new THREE.InstancedMesh(m.wood[l], barks, room[l]), new THREE.InstancedMesh(m.leaves[l], leaves, room[l])];
    pair[1].customDepthMaterial = leafShadow;
    for (const mesh of pair) {
      mesh.frustumCulled = false; // always gathered around the walker
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.setColorAt(0, new THREE.Color());
      // The sharp shadow map covers a small square: light models beyond it need not be drawn into it.
      if (l) {
        mesh.onBeforeShadow = (r, o, c, sun) => { mesh.userData.all = mesh.count; if (sun.right < 40) mesh.count = mesh.userData.close; };
        mesh.onAfterShadow = () => { mesh.count = mesh.userData.all; };
      }
      stand.add(mesh);
    }
    return pair;
  }));

  const NOTHING = new THREE.Matrix4().makeScale(0, 0, 0), axis = V(0, 0, 0), lean = new THREE.Quaternion();
  const at = new THREE.Vector3(Infinity, 0, 0), dummy = new THREE.Object3D(), colour = new THREE.Color();
  const bark = models.map((m) => barkTint(m.spec)), green = models.map((m) => m.spec.leaf), twig = [0.9, 0.9, 0.9];
  let bare = false;
  function gather(eye) {
    at.copy(eye);
    for (const s of sets) for (const pair of s) for (const mesh of pair) { mesh.count = 0; mesh.userData.close = 0; }
    const found = [];
    around(eye.x, eye.z, reach.mid + 4, (p) => {
      const d = Math.hypot(p.x - eye.x, p.z - eye.z);
      if (d <= reach.mid * models[p.model].far + 4) found.push([d, p]);
    });
    found.sort((a, b) => a[0] - b[0]);
    for (const [d, p] of found) {
      const l = d < reach.near * models[p.model].far ? 0 : 1, [wood, foliage] = sets[p.model][l], i = wood.count;
      if (i >= room[l]) continue;
      dummy.position.set(p.x, p.y, p.z);
      dummy.quaternion.setFromAxisAngle(UP, -p.turn);
      if (p.lx || p.lz) dummy.quaternion.premultiply(lean.setFromAxisAngle(axis.set(p.lz, 0, -p.lx).normalize(), Math.hypot(p.lx, p.lz))); // towards (lx, lz)
      dummy.scale.set(p.sx, p.sy, p.sx);
      dummy.updateMatrix();
      wood.setMatrixAt(i, dummy.matrix); foliage.setMatrixAt(i, dummy.matrix);
      wood.setColorAt(i, bark[p.model]);
      foliage.setColorAt(i, colour.setRGB(...p.tint.map((v, k) => v * (leafless(models[p.model].spec, bare) ? twig : green[p.model])[k])));
      wood.count = foliage.count = i + 1;
      if (l && d < 64) wood.userData.close = foliage.userData.close = i + 1;
      if (d < 3.4 && (models[p.model].spec.shrub || models[p.model].spec.stems)) wood.setMatrixAt(i, NOTHING); // its leaves part here, so its stems would stand alone
    }
    for (const s of sets) for (const pair of s) for (const mesh of pair) { mesh.visible = mesh.count > 0; mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true; }
  }

  group.userData.models = models;
  group.userData.ms = [t0, t1, performance.now()].map(Math.round);
  let last, wanted = 'summer', now_ = 'summer', turned = false;
  /** Deciduous trees drop their leaves for snow. The winter sheets are fetched the first time they are needed. */
  async function setSeason(name) {
    wanted = name;
    if (!seasons[name]) seasons[name] = loadSheet(name).then((sheet) => (seasons[name] = { ...bakePictures(renderer, models, sheet, barkMap, name === 'winter'), ...sheet }));
    const s = await seasons[name];
    if (wanted !== name || now_ === name) { thinOut(models, bare); return; }
    now_ = name;
    bare = name === 'winter';
    foliageUniforms.uWinter.value = +bare;
    foliageUniforms.uLeafNormal.value = s.normal;
    leaves.map = leafShadow.uniforms.map.value = s.map;
    Object.assign(pictures.userData.sheets.sheetColour, { value: s.colour });
    Object.assign(pictures.userData.sheets.sheetDetail, { value: s.detail });
    thinOut(models, bare);
    at.set(Infinity, 0, 0);
    turned = true;
  }
  function update({ mode, eye, now, sunDir }) {
    const walk = mode === 'walk';
    foliageUniforms.uTime.value = now / 1000;
    if (sunDir) foliageUniforms.uSun.value.copy(sunDir);
    foliageUniforms.uReach.value.set(walk ? reach.near : 0, walk ? reach.mid : 0);
    foliageUniforms.uEye.value.copy(eye);
    stand.visible = walk;
    if (walk && at.distanceTo(eye) > 3) gather(eye);
    const changed = mode !== last || turned;
    turned = false;
    last = mode;
    return changed;
  }
  /** Is there a trunk within reach of a point? */
  const trunkAt = (x, z, r) => {
    let hit = false;
    around(x, z, 1.5, (p) => { if (p.h > 3.2 && !KINDS[models[p.model].kind].shrub && Math.hypot(p.x - x, p.z - z) < p.trunk + r) hit = true; });
    return hit;
  };
  return { group, update, trunkAt, setNight: (n) => { foliageUniforms.uNight.value = n; }, setWeather: (w) => { foliageUniforms.uSnow.value = w === 'snow' ? 1 : 0; setSeason(w === 'snow' ? 'winter' : 'summer'); } };
}

// --------------------------------------------------------------------------- grass blades

const BLADE_REACH = 26, ROOM = 17000;

/** A tuft of tapering blades that curve over, some stiff and tall, some lying nearly flat. fine: three-sided blades for close by. */
function tuftGeometry(seed, blades, wide, spread, fine) {
  const rand = seeded(seed), position = [], uv = [], index = [];
  for (let i = 0; i < blades; i++) {
    const a = rand() * 6.2832, d = Math.sqrt(rand()) * spread, x = Math.cos(a) * d, z = Math.sin(a) * d, t = rand() * 6.2832, at = position.length / 3, tone = rand();
    const w = wide * (0.7 + rand() * 0.6), h = 0.4 + rand() * rand() * 0.75, lean = 0.012 + rand() * rand() * 0.09;
    const px = Math.cos(t) * w, pz = Math.sin(t) * w, lx = -Math.sin(t) * lean, lz = Math.cos(t) * lean;
    for (const [k, side] of fine ? [[0, 1], [0.55, 0.85]] : [[0, 1]]) {
      for (const s of [-1, 1]) { position.push(x + s * px * side + lx * k * k, h * k, z + s * pz * side + lz * k * k); uv.push(k, tone); }
    }
    position.push(x + lx, h * 0.96, z + lz); uv.push(1, tone);
    index.push(...(fine ? [at, at + 1, at + 2, at + 1, at + 3, at + 2, at + 2, at + 3, at + 4] : [at, at + 1, at + 2]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); // lit like the lawn beneath
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** Grass and fallen leaves around the walker, wherever the ground is that kind of ground. */
export function createGrass() {
  const group = new THREE.Group();
  const blade = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  blade.onBeforeCompile = (s) => {
    share(s);
    s.vertexShader = `uniform float uTime; uniform vec3 uEye; varying vec2 vBlade; attribute vec3 slope;\n${s.vertexShader}`
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = slope;')
      .replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal = normalMatrix * objectNormal;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBlade = uv;
        vec4 root = instanceMatrix[3];
        float gust = sin(uTime * 1.7 + root.x * 0.6 + root.z * 0.4) + 0.5 * sin(uTime * 3.9 + root.x * 2.1);
        transformed.xz += vec2(0.016, 0.01) * gust * uv.x * uv.x;
        transformed.y *= 1.0 - smoothstep(${(BLADE_REACH * 0.35).toFixed(1)}, ${BLADE_REACH.toFixed(1)}, distance(root.xz, uEye.xz));`);
    s.fragmentShader = `uniform float uSnow, uNight; varying vec2 vBlade;\n${s.fragmentShader}`
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= mix(0.38, 1.3, vBlade.x) * (0.8 + 0.4 * vBlade.y); // dark at the root
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.6, 1.12, 0.8), step(0.9, vBlade.y) * vBlade.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.88), uSnow * 0.85);
        ${LEAF_TONE}`);
    patchLeafLight(s);
  };
  const litterMap = new THREE.TextureLoader().load('./textures/scene_litter.webp');
  litterMap.colorSpace = THREE.SRGBColorSpace;
  const leafMat = new THREE.MeshLambertMaterial({ map: litterMap, alphaTest: 0.5, side: THREE.DoubleSide });
  leafMat.onBeforeCompile = (s) => {
    s.vertexShader = `attribute float pick;\n${s.vertexShader}`.replace('#include <uv_vertex>', 'vMapUv = (uv + vec2(mod(pick, 4.0), floor(pick / 4.0))) * vec2(0.25, 0.5);');
  };
  const slab = (g, mat, room) => {
    const mesh = new THREE.InstancedMesh(g, mat, room);
    mesh.setColorAt(0, new THREE.Color());
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  };
  const kinds = [[tuftGeometry(11, 16, 0.0027, 0.075, true), ROOM], [tuftGeometry(377, 10, 0.0042, 0.12, false), ROOM * 3]].map(([g, room]) => {
    const mesh = slab(g, blade, room);
    g.setAttribute('slope', new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3));
    return mesh;
  });
  const leafCard = new THREE.PlaneGeometry(1, 1, 2, 2).rotateX(-Math.PI / 2);
  for (let i = 0, p = leafCard.attributes.position; i < p.count; i++) p.setY(i, 0.16 * (Math.abs(p.getX(i)) + p.getZ(i) * p.getZ(i))); // curled
  leafCard.computeVertexNormals();
  const litter = slab(leafCard, leafMat, 1400);
  leafCard.setAttribute('pick', new THREE.InstancedBufferAttribute(new Float32Array(1400), 1));

  const at = new THREE.Vector2(Infinity, 0), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s3 = new THREE.Vector3(), v3 = new THREE.Vector3(), colour = new THREE.Color();
  const hash = (i, j) => Math.abs(Math.sin(i * 127.1 + j * 311.7) * 43758.5453) % 1;
  const noise = (x, z) => { // smooth 0..1
    const i = Math.floor(x), j = Math.floor(z), f = x - i, g = z - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
    return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
  };
  function refresh(eye) {
    if (Math.hypot(eye.x - at.x, eye.z - at.y) < 1.5) return;
    at.set(eye.x, eye.z);
    for (const mesh of group.children) mesh.count = 0;
    // A fixed grid of candidate spots, so plants stay put while the walker moves through them.
    const plant = (cell, r0, r1, near) => {
      for (let i = Math.floor((eye.x - r1 - 1.5) / cell); i <= (eye.x + r1 + 1.5) / cell; i++) {
        for (let j = Math.floor((eye.z - r1 - 1.5) / cell); j <= (eye.z + r1 + 1.5) / cell; j++) {
          const h = hash(i, j), h2 = (h * 971.3) % 1, h3 = (h * 7919.7) % 1, x = (i + h) * cell, z = (j + h2) * cell, d = Math.hypot(x - eye.x, z - eye.z);
          const edge = d + (h3 - 0.5) * 3; // the rings run into each other
          if (edge < r0 && r0 > 0 || edge >= r1) continue;
          const kind = Streets.surfaceKindAt(x, z);
          if (kind !== 'grass' && kind !== 'woods') continue;
          const patch = noise(x * 0.7, z * 0.7), fine = noise(x * 3.1, z * 3.1), wild = kind === 'woods';
          if (wild && h3 < 0.55) continue;
          const mesh = kinds[near ? 0 : 1], n = mesh.count;
          if (n >= mesh.instanceMatrix.count) continue;
          const y = groundAt(x, z), gx = (groundAt(x + 0.5, z) - y) * 2, gz = (groundAt(x, z + 0.5) - y) * 2, k = 1 / Math.hypot(gx, 1, gz);
          if (Math.abs(gx) + Math.abs(gz) > 1.5) continue; // a wall stands on this step
          const run = (dx, dz) => { const a = groundAt(x + dx, z + dz) - y, b = y - groundAt(x - dx, z - dz); return a * b > 0 ? Math.min(Math.abs(a), Math.abs(b)) / 1.5 : 0; }; // a step beside a wall is no bank
          const rough = wild || Math.abs(gx) + Math.abs(gz) < 0.2 ? 0 : Math.min(1, Math.max(0, (Math.hypot(run(1.5, 0), run(0, 1.5)) - 0.2) * 5)); // nobody mows a steep bank
          const tall = wild ? 0.16 + 0.3 * h2 * h2 : 0.036 + 0.026 * h2 + 0.034 * fine * fine + 0.03 * Math.max(0, patch - 0.6) + rough * (0.12 + 0.26 * h2 * patch), size = (near ? 1 : 0.55 + cell * 4.5) * (1 + rough);
          mesh.setMatrixAt(n, m4.compose(v3.set(x, y - 0.006, z), q.setFromEuler(e.set(0, h3 * 40, 0)), s3.set(size, tall, size)));
          mesh.geometry.attributes.slope.setXYZ(n, -gx * k, k, -gz * k);
          const dry = Math.min(1, (Streets.macroAt?.(x, z)?.dry ?? 0.3) * 0.7 + patch * 0.35);
          const lit = 1.32 + 0.42 * fine, straw = Math.min(1, dry + rough * 0.35);
          mesh.setColorAt(n, colour.setRGB((0.060 + 0.055 * straw) * lit, (0.108 + 0.022 * straw) * lit, (0.031 + 0.01 * straw) * lit));
          mesh.count = n + 1;
        }
      }
    };
    plant(0.072, 0, 4.6, true);
    plant(0.115, 4.6, 12);
    plant(0.21, 12, BLADE_REACH);
    // A few fallen leaves, more under trees.
    const cell = 0.42, R = 13;
    for (let i = Math.floor((eye.x - R) / cell); i <= (eye.x + R) / cell; i++) {
      for (let j = Math.floor((eye.z - R) / cell); j <= (eye.z + R) / cell; j++) {
        const h = hash(i + 0.5, j - 0.5), h2 = (h * 613.7) % 1, x = (i + h) * cell, z = (j + h2) * cell, n = litter.count;
        const shade = Streets.macroAt?.(x, z)?.litter ?? 0.2;
        if (h > 0.015 + shade * 0.3 || n >= 1400 || Math.hypot(x - eye.x, z - eye.z) > R) continue;
        const kind = Streets.surfaceKindAt(x, z);
        if (kind === 'water' || kind === 'road') continue;
        const s = 0.055 + 0.05 * h2;
        litter.setMatrixAt(n, m4.compose(v3.set(x, groundAt(x, z) + (kind === 'grass' ? 0.035 : 0.006), z), q.setFromEuler(e.set((h2 - 0.5) * 0.7, h * 900, (((h * 7e4) % 1) - 0.5) * 0.7)), s3.set(s, s, s)));
        litter.setColorAt(n, colour.setRGB(0.42 + 0.3 * h2, 0.4 + 0.3 * h2, 0.36 + 0.25 * h2));
        leafCard.attributes.pick.setX(n, Math.floor((h2 * 8) % 8));
        litter.count = n + 1;
      }
    }
    for (const mesh of group.children) { mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true; for (const k of ['slope', 'pick']) if (mesh.geometry.attributes[k]) mesh.geometry.attributes[k].needsUpdate = true; }
  }
  const update = ({ mode, eye, camera }) => {
    group.visible = mode === 'walk' && eye.y - groundAt(eye.x, eye.z) < 6;
    if (group.visible) refresh(eye);
  };
  return { group, update, setWeather: (w) => { litter.visible = w !== 'snow'; } };
}
