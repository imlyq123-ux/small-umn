import * as THREE from './vendor/three.module.js';

// The plant models: a few dozen trees, shrubs and herbs grown from branches and leaf sprays. foliage.js runs this
// file as a worker, so growing them costs the page no time; without workers it calls growAll itself.

/** Plants lower than SMALL metres hand over to simpler versions at this share of the usual distance. */
export const SMALL = 1.4, SMALL_REACH = 0.42;
/** The light model keeps this share of the sprays. */
export const LESS = 0.36;
/** Radians above the horizon of the two rings of cameras that take the pictures, and how many stand in a ring. */
export const LOW = 0.06, HIGH = 0.62, TURNS = 6;
const BARK_METRES = 1.1;

const GRID = 4; // a leaf sheet is 4 x 4 cells

export const seeded = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// --------------------------------------------------------------------------- growing a tree

// shape: crown half-width at height t (0 lowest leaves, 1 top), as a share of the widest point.
// leaf: linear tint over the sheet's common average.
// Habit: the trunk runs to trunk x height; boughs leave its last part (from..1), low ones at angle[0] from
// upright and high ones at angle[1], then bend up (lift > 0) or arch over (lift < 0); wob is how crooked they are.
const dome = (at, w, p, q) => (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - at) / w, p)), q);
export const KINDS = [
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
export const MODELS = KINDS.flatMap((k, kind) => (SIZES[k.name] ?? (k.shrub ? [[1.6, 1.1, 0]] : k.conifer ? [[9, 2, 0.7], [16, 3, 1.6]] : [[10, 3.6, 2.4], [18, 6, 4.2]])).map(([h, r, base]) => ({ kind, h, r, base })));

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
  return { position, normal, uv, index };
}

/** Lengths are stored in steps of a millimetre, card corners in twelve-thousandths of a metre. */
export const HINGE = 1000, CARD = 12000;

/**
 * Leaf sprays: [base, direction, size, flat]. Each is a card folded along its stem, cut to the hexagon around what is
 * painted on it. They come in the order in which they are dropped with distance, so a light model is simply the
 * beginning of the list.
 */
function leafArrays(sprays, m, spec, rand, cards) {
  const n = sprays.length * 6, position = new Int16Array(n * 4), card = new Int16Array(n * 4), normal = new Int8Array(n * 4), along = new Int8Array(n * 4), aside = new Int8Array(n * 4), uv = new Uint16Array(n * 2), index = [];
  const mid = V(0, m.base + (m.h - m.base) * 0.42, 0), size = V(m.r, (m.h - m.base) * 0.58 + 0.1, m.r), wide = [], corner = [];
  const far = m.h < SMALL ? 0.5 : 1;
  let top = 0;
  sprays.forEach(([base, dir, s, flat], order) => {
    const cell = spec.cells[Math.floor(rand() * spec.cells.length)], cx = (cell % GRID) / GRID, cy = (Math.floor(cell / GRID) + 1) / GRID; // cell's left edge and its bottom, image rows running down
    const out = base.clone().addScaledVector(dir, s * 0.5).sub(mid).divide(size), depth = Math.min(1, out.length());
    const round = out.clone().divide(size).normalize();
    if (!Number.isFinite(round.x)) round.set(0, 1, 0);
    // Sprays turn their faces to the light: outwards and up, loosely.
    let side = round.clone().multiplyScalar(0.8).add(V((rand() - 0.5) * 1.9, 0.35 + (rand() - 0.5) * 1.7, (rand() - 0.5) * 1.9)).cross(dir);
    if (flat) side = V(0, 1, 0).cross(dir).addScaledVector(V(0, 1, 0), flat * (0.55 + rand() * 0.6)); // twigs hang to both sides, like a tent, so they show from below and beside
    side.normalize();
    const cross = V(0, 0, 0).crossVectors(dir, side).normalize(), face = cross.clone();
    if (face.dot(round) < 0) face.negate();
    const at = order * 6, w = s * 0.5, bend = s * (0.05 + rand() * 0.12), hand = cross.dot(face) < 0 ? -1 : 1;
    const flip = rand() < 0.5 ? 1 : -1, ao = spec.tuft ? 0.8 : Math.max(0.27, Math.min(1, 0.16 + depth * depth * 0.8 + round.y * 0.16)) * (0.86 + rand() * 0.24);
    const nrm = round.clone().addScaledVector(face, 0.3).add(V(0, 0.2, 0)).normalize();
    for (const [u, v] of [[-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) { // how far the whole card reaches
      const p = base.clone().addScaledVector(dir, v * s).addScaledVector(side, u * w).addScaledVector(face, (u ? -bend : 0) - v * bend * 1.2);
      wide.push(Math.hypot(p.x, p.z)); top = Math.max(top, p.y);
    }
    cards[cell].forEach(([pu, v], k) => {
      const i = at + k, u = pu * flip, fold = -Math.abs(u) * bend - v * bend * 1.2;
      position.set([base.x * HINGE, base.y * HINGE, base.z * HINGE, (order / sprays.length) * 32767], i * 4);
      card.set([u * w * CARD, v * s * CARD, fold * hand * CARD, 0], i * 4);
      normal.set([nrm.x * 127, nrm.y * 127, nrm.z * 127, 0].map(Math.round), i * 4);
      along.set([dir.x * 127, dir.y * 127, dir.z * 127, Math.min(1, ao) * 127].map(Math.round), i * 4); // and how much light reaches it
      aside.set([side.x * 127, side.y * 127, side.z * 127, far * flip * 127].map(Math.round), i * 4); // and which plants hand over early
      uv.set([(cx + ((pu * 0.5 + 0.5) * 0.99 + 0.005) / GRID) * 65535, (cy - (v * 0.99 + 0.003) / GRID) * 65535], i * 2);
      corner.push(base.clone().addScaledVector(dir, v * s).addScaledVector(side, u * w).addScaledVector(face, fold));
    });
    for (let k = 1; k < 5; k++) index.push(at, at + k, at + k + 1);
  });
  return { arrays: { position, card, normal, along, aside, uv, index: Uint16Array.from(index) }, wide, top, corner };
}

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
  const box = new THREE.BoxGeometry(0.7, m.h * 0.74, w * 1.25).translate(0, m.h * 0.37, 0), core = { index: [...box.index.array] };
  for (const k of ['position', 'normal', 'uv']) core[k] = [...box.attributes[k].array];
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

/** How much of the corners of a picture stay empty: |x| + |y| of what is furthest out, at the top and at the bottom. */
function corners(m, points, frames) {
  return [LOW, HIGH].flatMap((el, e) => {
    let top = 1, low = 1;
    for (let t = 0; t < TURNS; t++) {
      const a = (t / TURNS) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), ce = Math.cos(el), se = Math.sin(el), { w, h } = frames[e];
      for (const p of points) {
        const x = Math.abs(p.x * s - p.z * c) / w, y = (-(p.x * c + p.z * s) * se + (p.y - m.h / 2) * ce) / h;
        if (y > 0) top = Math.max(top, x + y); else low = Math.max(low, x - y);
      }
    }
    return [Math.min(2, top + 0.03), Math.min(2, low + 0.03)];
  });
}

function growModel(m, seed, cards) {
  const spec = KINDS[m.kind], rand = seeded(seed);
  const { limbs, sprays, core } = spec.block ? growHedge(m, rand) : spec.tuft ? growTuft(m, spec, rand) : spec.log ? growLog(m, rand)
    : spec.shrub ? growShrub(m, spec, rand) : spec.conifer ? growConifer(m, spec, rand) : growBroadleaf(m, spec, rand);
  const like = spec.log ? { ...m, h: 14, lying: true } : m; // a log is as thick as the tree it was
  const thin = spec.stems ? 0.009 : 0.0065, light = 0.014 + m.h * 0.0014;
  const wood = core ? [core] : [[thin, 10, 1], [Math.max(thin, 0.013), 6, 2], [light, 6, 2]].map((q) => woodGeometry(limbs, like, ...q));
  const cap = m.h > 14 ? 1900 : 1100;
  const mix = sprays.map((q) => [rand(), q]).sort((a, b) => a[0] - b[0]).map((q) => q[1]).slice(0, cap);
  const again = Math.floor(rand() * 1e6) + 7, made = { ...m };
  let k = 1, ky = 1, leaves = null, points = [];
  if (!mix.length) made.reach = m.r * 1.05;
  else {
    const { arrays, wide, top, corner } = leafArrays(mix, m, spec, seeded(again), cards);
    leaves = arrays; points = corner;
    // Fit the grown crown to the size it was measured at, so trees stay off the walls they were measured beside.
    wide.sort((a, b) => a - b);
    if (!spec.block) { k = Math.min(1.15, m.r / wide[Math.floor(wide.length * 0.97)]); ky = m.h / top; }
    made.reach = wide.at(-1) * k;
  }
  made.fit = [k, ky];
  const tilt = (a, stride) => { // normals of a stretched shape
    for (let i = 0; i < a.length; i += stride) { const x = a[i] / k, y = a[i + 1] / ky, z = a[i + 2] / k, L = 127 / (Math.hypot(x, y, z) || 1); a[i] = Math.round(x * L); a[i + 1] = Math.round(y * L); a[i + 2] = Math.round(z * L); }
  };
  if (leaves) {
    for (let i = 0; i < leaves.position.length; i += 4) { leaves.position[i] *= k; leaves.position[i + 1] *= ky; leaves.position[i + 2] *= k; }
    tilt(leaves.normal, 4);
    for (const p of points) p.set(p.x * k, p.y * ky, p.z * k);
  }
  made.wood = wood.map(({ position, normal, uv, index }) => {
    const n = position.length / 3, p = Float32Array.from(position), q = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { p[i * 3] *= k; p[i * 3 + 1] *= ky; p[i * 3 + 2] *= k; q.set([normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]], i * 4); }
    tilt(q, 4);
    return { position: p, normal: Int8Array.from(q), uv: Float32Array.from(uv), index: Uint16Array.from(index) };
  });
  for (let i = 0, p = made.wood[0].position; i < p.length; i += 9) points.push(V(p[i], Math.max(0, p[i + 1]), p[i + 2]));
  made.leaves = leaves;
  made.frames = [LOW, HIGH].map((el) => ({ w: made.reach * 1.03, h: (m.h * Math.cos(el)) / 2 + made.reach * Math.sin(el) + m.h * 0.03 }));
  made.corners = corners(m, points, made.frames);
  return made;
}

/** cards: foliage_cards.json, the outline of what is painted in each cell of the leaf sheets. */
export const growAll = (cards) => MODELS.map((m, i) => growModel(m, 1009 + i * 7919, cards));

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    const models = growAll(data), buffers = new Set();
    for (const m of models) for (const g of [...m.wood, m.leaves]) if (g) for (const a of Object.values(g)) buffers.add(a.buffer);
    self.postMessage(models, [...buffers]);
  };
}
