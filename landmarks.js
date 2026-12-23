import * as THREE from './vendor/three.module.js';
import { addDeck, groundAt } from './terrain.js';
import { MAT } from './facades.js';
import {
  STONE_STEP, addLevel, addSteps, addWall, archRing, capSurface, cleanRing, doorLeaves, eachEdge, pipe, sconce, shade, wallFrame
} from './buildings.js';
import { weisman } from './lm_weisman.js';
import { mcnamara } from './lm_mcnamara.js';
import { stadium } from './lm_stadium.js';
import { pillsbury } from './lm_pillsbury.js';
import { fieldHouse, williams } from './lm_arenas.js';
import { CAMPUS } from './lm_campus.js';

// Hand-built parts of the buildings people know, from photographs and the LiDAR point cloud.
// Each entry may give: spec (façade overrides), shape(b) (changed outline or tiers), replace (draw the
// whole building), add (extra geometry), entrances ([x, z, kind] instead of the mapped ones).

const LIMESTONE = '#b9ad98', BRONZE = '#2f2a26';

/** Frame of the wall from (x0, z0) to (x1, z1) whose outside is towards [nx, nz]. */
function front(x0, z0, x1, z1, nx, nz) {
  const L = Math.hypot(x1 - x0, z1 - z0), n = [(z1 - z0) / L, -(x1 - x0) / L];
  return n[0] * nx + n[1] * nz > 0 ? wallFrame([x0, z0], [x1, z1], n) : wallFrame([x1, z1], [x0, z0], [-n[0], -n[1]]);
}

const shafts = new Map();
/** Fluted shaft with entasis, one metre in radius and height. */
function shaft(flutes = 20) {
  if (shafts.has(flutes)) return shafts.get(flutes);
  const sides = flutes * 3, rows = [[0, 1], [0.33, 0.985], [0.66, 0.93], [1, 0.84]], p = [], idx = [];
  for (const [y, r] of rows) {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2, k = r * (i % 3 ? 0.93 : 1);
      p.push(Math.cos(a) * k, y, Math.sin(a) * k);
    }
  }
  for (let r = 0; r < rows.length - 1; r++) for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides, a = r * sides + i, b = r * sides + j;
    idx.push(a, a + sides, b, b, a + sides, b + sides);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  shafts.set(flutes, g);
  return g;
}

/** Ionic column; f gives the way its capital faces. */
function ionic(batch, f, t, o, y, h, r, hex = LIMESTONE) {
  const [x, , z] = f.at(t, 0, o), base = r * 0.75, cap = r * 0.85;
  batch.slab(f, t - r * 1.35, t + r * 1.35, y, y + base * 0.4, o - r * 1.35, o + r * 1.35, hex);
  batch.cylinder(x, y + base * 0.4, z, r * 1.3, r * 1.3, base * 0.28, hex, 24);
  batch.cylinder(x, y + base * 0.68, z, r * 1.14, r * 1.1, base * 0.32, hex, 24);
  batch.add(shaft().clone().scale(r, h - base - cap, r).translate(x, y + base, z), hex);
  const top = y + h - cap, rt = r * 0.84;
  batch.cylinder(x, top, z, rt * 1.02, rt * 1.18, cap * 0.4, hex, 24);
  for (const k of [-1, 1]) { // volutes roll front to back
    const c = f.at(t + k * rt * 1.18, top + cap * 0.3, o);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(f.n[0], 0, f.n[1]));
    batch.add(new THREE.CylinderGeometry(rt * 0.46, rt * 0.46, rt * 2.3, 14).applyQuaternion(q).translate(...c), hex);
    batch.add(new THREE.CylinderGeometry(rt * 0.16, rt * 0.16, rt * 2.42, 8).applyQuaternion(q).translate(...c), shade(hex, 0.8));
  }
  batch.slab(f, t - rt * 1.25, t + rt * 1.25, top + cap * 0.42, top + cap * 0.72, o - rt * 1.05, o + rt * 1.05, hex);
  batch.slab(f, t - rt * 1.4, t + rt * 1.4, top + cap * 0.72, y + h, o - rt * 1.2, o + rt * 1.2, hex);
}

/** Entablature of a portico: architrave, frieze, dentils and cornice on the front and both ends. */
function entablature(batch, f, t0, t1, y, h, o, hex = LIMESTONE, back = -0.2) {
  const a = h * 0.28, z = h * 0.34;
  batch.slab(f, t0, t1, y, y + a, back, o, hex);
  batch.slab(f, t0 - 0.05, t1 + 0.05, y + a, y + a + 0.1, back, o + 0.06, hex);
  batch.slab(f, t0, t1, y + a + 0.1, y + a + z, back, o, hex);
  const d = y + a + z, c = h - a - z;
  batch.slab(f, t0 - 0.1, t1 + 0.1, d, d + c * 0.35, back, o + 0.12, hex);
  batch.slab(f, t0 - 0.62, t1 + 0.62, d + c * 0.35, d + c * 0.75, back, o + 0.64, hex);
  batch.slab(f, t0 - 0.74, t1 + 0.74, d + c * 0.75, y + h, back, o + 0.78, hex);
  batch.detail(() => {
    for (let t = t0; t < t1; t += 0.5) batch.slab(f, t, t + 0.24, d + c * 0.08, d + c * 0.36, o + 0.1, o + 0.42, hex);
    for (const k of [t0 - 0.42, t1 + 0.1]) for (let q = back + 0.4; q < o; q += 0.5) batch.slab(f, k, k + 0.32, d + c * 0.08, d + c * 0.36, q, q + 0.24, hex);
  });
}

/** Cut or applied lettering on a wall. */
function lettering(group, batch, f, t, y, o, width, lines, { color = '#6f6656', font = '600 100px Cinzel, "Cormorant Garamond", Georgia, serif', lead = 1.25, glow = 0 } = {}) {
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d');
  canvas.width = 2048;
  c.font = font;
  const widest = Math.max(...lines.map((l) => c.measureText(l).width)), k = 2008 / widest;
  canvas.height = Math.ceil(100 * lead * k * lines.length);
  c.font = font;
  c.setTransform(k, 0, 0, k, 1024, 0);
  c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle';
  lines.forEach((l, i) => c.fillText(l, 0, 100 * lead * (i + 0.5)));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const w = width, h = (width * canvas.height) / canvas.width;
  const mat = new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...(glow ? { emissive: color, emissiveIntensity: glow } : {}) });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  const p = f.at(t, y, o + 0.02);
  mesh.position.set(p[0], p[1] + batch.y, p[2]);
  mesh.rotation.y = Math.atan2(f.n[0], f.n[1]);
  mesh.receiveShadow = true;
  group.add(mesh);
}

/** Lamp standard with a cluster of globes, as beside the mall's porticoes. */
function candelabrum(batch, x, y, z, h = 2.6) {
  batch.box(x, y, z, 1.1, 1, 1.1, LIMESTONE);
  batch.cylinder(x, y + 1, z, 0.36, 0.16, h * 0.35, '#26282a', 8, MAT.paint);
  batch.cylinder(x, y + 1 + h * 0.35, z, 0.13, 0.09, h * 0.5, '#26282a', 8, MAT.paint);
  const top = y + 1 + h * 0.85;
  batch.add(new THREE.SphereGeometry(0.2, 10, 8).translate(x, top + 0.4, z), '#ded8ca', MAT.lamp);
  for (const [dx, dz] of [[0.42, 0], [-0.42, 0], [0, 0.42], [0, -0.42]]) {
    pipe(batch, [x, top - 0.15, z], [x + dx, top - 0.05, z + dz], 0.03, '#26282a');
    batch.add(new THREE.SphereGeometry(0.17, 10, 8).translate(x + dx, top + 0.15, z + dz), '#ded8ca', MAT.lamp);
  }
}

/**
 * Giant-order portico on a mall hall: columns between two pilasters, entablature, attic and steps.
 * o is how far the columns stand from the wall (0.5 = engaged).
 */
function portico(batch, ctx, f, { t, n, gap, y, h, r, o, attic = 1.6, doors = n - 1, ent = 2.2, pilasters = true }) {
  const half = ((n - 1) * gap) / 2, w = half + r * 1.6 + (pilasters ? gap * 0.55 : 0), stone = ctx.spec.trim;
  const top = y + h;
  // Stylobate, so that nothing floats where the ground is lower.
  const g = Math.min(...[-w, 0, w].map((k) => { const p = f.at(t + k, 0, o + 1); return groundAt(p[0], p[2]) - batch.y; }));
  batch.slab(f, t - w, t + w, g - 0.6, y, 0, o + r * 1.5, stone, MAT.ashlar);
  for (let i = 0; i < n; i++) ionic(batch, f, t - half + i * gap, o, y, h, r, stone);
  if (pilasters) for (const k of [-1, 1]) {
    const c = t + k * (w - r * 0.9);
    batch.slab(f, c - r * 0.9, c + r * 0.9, y, top, -0.1, Math.max(0.3, o + r * 0.6), stone, MAT.ashlar);
    batch.slab(f, c - r * 1.1, c + r * 1.1, y, y + 0.5, -0.1, Math.max(0.4, o + r * 0.6) + 0.12, stone);
    batch.slab(f, c - r * 1.1, c + r * 1.1, top - 0.55, top, -0.1, Math.max(0.4, o + r * 0.6) + 0.12, stone);
  }
  entablature(batch, f, t - w, t + w, top, ent, o + r * 0.95, stone);
  if (attic) {
    batch.slab(f, t - w + 0.3, t + w - 0.3, top + ent, top + ent + attic, -0.6, o + r * 0.5, stone, MAT.ashlar);
    batch.slab(f, t - w + 0.2, t + w - 0.2, top + ent + attic, top + ent + attic + 0.2, -0.7, o + r * 0.5 + 0.15, stone);
  }
  batch.detail(() => {
    for (let i = 0; i < doors; i++) {
      const c = t + (i - (doors - 1) / 2) * gap;
      for (const k of [-1, 1]) batch.slab(f, c + k * 1.12 - 0.14, c + k * 1.12 + 0.14, y, y + 3.5, 0, 0.16, stone);
      batch.slab(f, c - 1.4, c + 1.4, y + 3.5, y + 3.85, 0, 0.26, stone);
      doorLeaves(batch, f, c, y, 1.96, 3.5, 0.08, '#3d3026', { transom: 0.9, glazed: 0.6 });
    }
    addSteps(batch, f, t, (doors + 0.3) * gap, y, o + r * 1.5 - 0.02, 0.6, STONE_STEP);
  });
  for (const k of [-1, 1]) {
    const p = f.at(t + k * ((doors + 0.3) * gap * 0.5 + 1.1), 0, o + r * 1.5 + 0.8);
    batch.detail(() => candelabrum(batch, p[0], groundAt(p[0], p[2]) - batch.y - 0.1, p[2]));
  }
}

/** Limestone front for one end of a mall hall. */
const stoneFront = (test) => ({ faces: (n, a) => (test(n, a) ? { wall: LIMESTONE, mat: MAT.ashlar, pattern: 'triple', ground: 'triple' } : null) });

const LANDMARK_LIST = {
  Northrop: {
    // The porch is hollow, so the outline steps back behind the columns.
    shape: (b) => ({
      footprint: [...b.footprint.filter(([x, z]) => !(z > -151.2 && x > -248 && x < -203.9)).flatMap((p) => (p[0] === -249.3 ? [p, [-247.5, -150.6], [-204, -150.6]] : [p]))],
      tiers: b.tiers.filter((t) => t.height !== 21.2)
    }),
    spec: { faces: ([, nz], a) => (nz > 0.9 && a[0] > -248 && a[0] < -203 && a[1] > -151 ? { wall: LIMESTONE, mat: MAT.ashlar, pattern: 'plain', cornice: 'none' } : null) },
    entrances: [[-193.2, -177.8, 1], [-258.6, -179.1, 1], [-256.4, -212, 2]],
    add(batch, b, ctx, group) {
      const f = front(-243.8, -150.6, -207.9, -150.6, 0, 1), W = f.L, stone = LIMESTONE, brick = ctx.spec.wall;
      const y = 0.75, o = 4.1, gap = (W - 2) / 9, h = 12.1, top = y + h;
      const ground = groundAt(-225.9, -143) - batch.y;
      batch.slab(f, -0.4, W + 0.4, ground - 1, y, -0.2, o + 1, '#a8a090', MAT.ashlar);
      for (let i = 0; i < 10; i++) ionic(batch, f, 1 + i * gap, o, y, h, 0.66, stone);
      for (const t of [-1.9, W - 1.1]) batch.slab(f, t, t + 3, ground - 1, 14, -0.3, 2.6, stone, MAT.ashlar); // antae
      batch.slab(f, 0, W, top - 0.1, top, 0, o - 0.5, shade(stone, 0.92)); // porch ceiling
      // Wall behind the columns: nine doors, and nine tall windows with green balustrades.
      for (let i = 0; i < 9; i++) {
        const c = 1 + (i + 0.5) * gap;
        batch.slab(f, c - 1.15, c + 1.15, y + 5.1, y + 11.6, -0.5, -0.1, '#38434a', MAT.glass);
        batch.slab(f, c - 1.45, c - 1.15, y, y + 11.9, -0.1, 0.22, stone);
        batch.slab(f, c + 1.15, c + 1.45, y, y + 11.9, -0.1, 0.22, stone);
        batch.slab(f, c - 1.15, c + 1.15, y + 3.3, y + 5.1, -0.1, 0.1, stone);
        batch.slab(f, c - 1.3, c + 1.3, y + 4.9, y + 5.15, 0, 0.4, stone);
        batch.slab(f, c - 1.45, c + 1.45, y + 11.6, y + 11.95, -0.1, 0.3, stone);
        batch.detail(() => {
          for (const k of [-0.77, -0.38, 0, 0.38, 0.77]) batch.slab(f, c + k - 0.03, c + k + 0.03, y + 5.1, y + 11.6, -0.1, 0, '#20262a', MAT.paint);
          for (const v of [6.9, 8.6, 10.3]) batch.slab(f, c - 1.15, c + 1.15, y + v, y + v + 0.06, -0.1, -0.01, '#20262a', MAT.paint);
          for (let k = -1.05; k <= 1.06; k += 0.21) batch.slab(f, c + k - 0.02, c + k + 0.02, y + 5.15, y + 6.2, 0.06, 0.1, '#5f8576', MAT.paint);
          batch.slab(f, c - 1.12, c + 1.12, y + 6.2, y + 6.28, 0.04, 0.13, '#5f8576', MAT.paint);
          doorLeaves(batch, f, c, y, 2.2, 3.2, 0.06, '#7a4a28', { transom: 0, glazed: 0 });
          if (i) sconce(batch, f, 1 + i * gap, y + 4, 0.05);
        });
      }
      entablature(batch, f, -0.6, W + 0.6, top, 2.7, o + 0.62, stone);
      // Attic with the founding inscription.
      const a = top + 2.7;
      batch.slab(f, 0, W, a, 20.4, -2, o + 0.2, stone, MAT.ashlar);
      batch.slab(f, -0.15, W + 0.15, 20.4, 20.7, -2, o + 0.35, stone);
      batch.slab(f, 4, W - 4, 20.7, 21.4, -2, o + 0.05, stone);
      lettering(group, batch, f, W / 2, top + 1.18, o + 0.62, 19, ['CYRUS NORTHROP MEMORIAL AUDITORIUM']);
      lettering(group, batch, f, W / 2, a + 2.2, o + 0.2, 25, ['THE UNIVERSITY OF MINNESOTA',
        'FOUNDED IN THE FAITH THAT MEN ARE ENNOBLED BY UNDERSTANDING',
        'DEDICATED TO THE ADVANCEMENT OF LEARNING AND THE SEARCH FOR TRUTH',
        'DEVOTED TO THE INSTRUCTION OF YOUTH AND THE WELFARE OF THE STATE']);
      // Brick gable wall standing above the roof, with a stone string following its slope.
      const g = front(-248.5, -152.5, -203.7, -152.5, 0, 1), L = g.L, m = L / 2;
      const outline = [[0, 13], [L, 13], [L, 28.9], [L - 1.7, 28.9], [L - 1.7, 29.9], [L - 5.4, 29.9], [m, 37.4], [5.4, 29.9], [1.7, 29.9], [1.7, 28.9], [0, 28.9]];
      batch.extrude(g, outline, -0.6, 0.35, brick, MAT.oldbrick);
      for (const [drop, thick, out] of [[0, 0.24, 0.5], [2.9, 0.45, 0.42]]) {
        for (const k of [-1, 1]) {
          const p = [[m, 37.45 - drop], [m + k * (m - 5.4), 29.95 - drop], [m + k * (m - 5.4), 29.95 - drop - thick], [m, 37.45 - drop - thick]];
          batch.extrude(g, p, -0.7, out, stone);
          const s = m + k * (m - 5.4), e = m + k * (m - (drop ? 0 : 1.7));
          batch.slab(g, Math.min(s, e), Math.max(s, e), 29.95 - drop - thick, 29.95 - drop, -0.7, out, stone);
        }
      }
      for (const k of [-1, 0, 1]) {
        batch.slab(g, m + k * 1.3 - 0.62, m + k * 1.3 + 0.62, 22.4, 24.3, 0.3, 0.42, stone);
        batch.slab(g, m + k * 1.3 - 0.42, m + k * 1.3 + 0.42, 22.6, 24.1, 0.3, 0.44, '#3d4850', MAT.glass);
      }
      for (const k of [-1, 1]) { // flagpoles on the shoulders
        const p = g.at(m + k * 18.6, 26.5, 1);
        batch.cylinder(p[0], p[1], p[2], 0.1, 0.05, 15, '#d3d3cf', 8, MAT.paint);
        batch.box(p[0], p[1], p[2] - 0.4, 0.8, 0.5, 0.8, stone);
      }
      // Limestone piers framing the brick panels of the wings.
      for (const [x0, x1] of [[-258.3, -249.4], [-202.2, -193.3]]) {
        const w = front(x0, -151.75, x1, -151.75, 0, 1);
        for (const [p, q] of [[-0.15, 1.7], [w.L - 1.7, w.L + 0.1]]) batch.slab(w, p, q, -1, 12.5, 0, 0.22, stone, MAT.ashlar);
      }
      batch.detail(() => {
        addSteps(batch, f, W / 2, W - 1.5, y, o + 1, 0.3, STONE_STEP);
        for (const t of [-1.2, W + 1.2]) { const p = f.at(t, 0, o + 2.2); candelabrum(batch, p[0], groundAt(p[0], p[2]) - batch.y - 0.1, p[2], 3.4); }
      });
      const base = batch.y;
      addDeck({ name: 'Northrop porch', rings: [[[-244.2, -150.6], [-207.5, -150.6], [-207.5, -145.5], [-244.2, -145.5]]], heightAt: () => base + y });
    }
  },

  'Walter Library': {
    spec: { faces: ([x]) => (x > 0.9 ? { pattern: 'triple', wall: LIMESTONE, mat: MAT.ashlar } : null) },
    entrances: [[-330.8, -52.4, 1]],
    add(batch, b, ctx, group) {
      const f = front(-266.8, -84.6, -266.7, -22.3, 1, 0), mid = f.L / 2;
      portico(batch, ctx, f, { t: mid, n: 8, gap: 4.85, y: 1.3, h: 11.1, r: 0.62, o: 0.75, attic: 0, ent: 3.1, doors: 3 });
      lettering(group, batch, f, mid, 13.65, 0.75 + 0.6, 7, ['LIBRARY']);
    }
  },
  'Smith Hall': {
    entrances: [[-300.2, 63.4, 1], [-315.5, 63.4, 1]],
    add(batch, b, ctx) {
      const f = front(-266.3, 2.6, -266.1, 63.2, 1, 0);
      // Limestone pavilions at both ends.
      for (const [p, q] of [[-0.1, 2], [6.4, 8.4], [f.L - 8.4, f.L - 6.4], [f.L - 2, f.L + 0.1]]) batch.slab(f, p, q, 1.3, 14.2, 0, 0.3, LIMESTONE, MAT.ashlar);
      portico(batch, ctx, f, { t: f.L / 2, n: 6, gap: 3.6, y: 1.3, h: 11, r: 0.6, o: 2.6, ent: 2.5, attic: 1.9, doors: 3 });
    }
  },
  'Johnston Hall': {
    spec: stoneFront(([x], a) => x > 0.9 && a[0] > -268),
    entrances: [[-276.4, -106.7, 1], [-330, -118.1, 2]],
    add(batch, b, ctx) { portico(batch, ctx, front(-264.55, -125.4, -264.5, -110.6, 1, 0), { t: 7.4, n: 4, gap: 3.1, y: 1.5, h: 12.6, r: 0.58, o: 0.6, ent: 3, attic: 1.6 }); }
  },
  'Morrill Hall': {
    spec: stoneFront(([x], a) => x < -0.9 && a[0] < -184),
    entrances: [[-176.1, -108.2, 1]],
    add(batch, b, ctx) { portico(batch, ctx, front(-187.65, -126.4, -187.6, -111.8, -1, 0), { t: 7.3, n: 4, gap: 3.1, y: 1.5, h: 12.4, r: 0.58, o: 0.6, ent: 3, attic: 1.6 }); }
  },
  'Vincent Hall': {
    spec: stoneFront(([x], a) => x < -0.9 && a[0] < -185),
    entrances: [[-175.4, 63.4, 1]],
    add(batch, b, ctx) { portico(batch, ctx, front(-186.4, 23.5, -186.4, 40.6, -1, 0), { t: 8.55, n: 4, gap: 3.4, y: 1.4, h: 10.9, r: 0.58, o: 0.6, ent: 2.9, attic: 1.2 }); }
  },
  'Tate Laboratory of Physics': {
    spec: stoneFront(([x], a) => x < -0.9 && a[0] < -186),
    add(batch, b, ctx) {
      portico(batch, ctx, front(-186.9, -61.6, -186.7, -44.7, -1, 0), { t: 8.45, n: 4, gap: 3.4, y: 1.4, h: 11.8, r: 0.6, o: 0.6, ent: 3, attic: 1.2 });
      // Copper observatory dome with its shutter.
      const [x, z] = [-174.5, -53.5], copper = '#6d9888';
      batch.cylinder(x, 15, z, 5.2, 5.2, 4.4, LIMESTONE, 28, MAT.ashlar);
      batch.cylinder(x, 19.4, z, 5.45, 5.45, 0.35, copper, 28, MAT.metal);
      batch.add(new THREE.SphereGeometry(5.15, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2).translate(x, 19.75, z), copper, MAT.seam);
      const s = new THREE.TorusGeometry(5.2, 0.55, 4, 16, Math.PI / 2).scale(1, 1, 1.5).rotateY(0.5).translate(x, 19.75, z);
      batch.add(s, shade(copper, 0.85), MAT.metal);
    }
  },
  'Ford Hall': {
    add(batch, b, ctx) { // square fluted piers, as tall as the building
      const f = front(-184.2, 87, -184.2, 106.9, -1, 0), stone = LIMESTONE, H = 13.4, o = 1.5, t0 = 2.6, t1 = f.L - 2.6, y = 0.9;
      const gap = (t1 - t0 - 1.3) / 4;
      batch.slab(f, t0, t1, -2, y, 0, o + 0.5, stone, MAT.ashlar);
      batch.slab(f, t0, t1, y, H - 1.5, 0, 0.12, shade(stone, 0.95), MAT.ashlar);
      for (let i = 0; i < 5; i++) {
        const c = t0 + 0.65 + i * gap, wide = i % 4 === 0 ? 0.65 : 0.5;
        batch.slab(f, c - wide, c + wide, y, H - 1.5, 0, o, stone);
        batch.detail(() => { for (let k = -2; k <= 2; k++) batch.slab(f, c + k * 0.18 - 0.055, c + k * 0.18 + 0.055, y + 0.2, H - 1.7, o - 0.02, o + 0.05, stone); });
        if (i < 4) {
          const m = c + gap / 2, w = gap / 2 - 0.62;
          for (let s = 0; s < 4; s++) {
            const v = y + 0.4 + s * 2.72;
            if (s) batch.slab(f, m - w, m + w, v, v + 1.85, 0.1, 0.2, '#434e55', MAT.glass);
            if (s) for (const k of [-0.33, 0.33]) batch.slab(f, m + k * w - 0.03, m + k * w + 0.03, v, v + 1.85, 0.1, 0.25, '#77736a', MAT.paint);
            if (s < 3) batch.slab(f, m - w, m + w, v + 1.85, v + 2.72, 0.1, 0.22, '#6a675f', MAT.paint);
          }
          batch.detail(() => doorLeaves(batch, f, m, y, w * 2, 2.35, 0.2, '#4a4238', { transom: 0, glazed: 0.7, mat: MAT.paint }));
        }
      }
      batch.slab(f, t0 - 0.2, t1 + 0.2, H - 1.5, H - 0.3, 0, o + 0.15, stone, MAT.ashlar);
      batch.slab(f, t0 - 0.4, t1 + 0.4, H - 0.3, H, 0, o + 0.4, stone);
      batch.detail(() => addSteps(batch, f, (t0 + t1) / 2, t1 - t0 - 1, y, o + 0.5, 0.4, STONE_STEP));
    },
    entrances: [[-131.6, 87.3, 1]]
  },

  'Coffman Memorial Union': {
    spec: { faces: ([, nz], a) => (nz > 0.9 && a[1] > 222 && a[1] < 244 && a[0] > -241 && a[0] < -208 ? { pattern: 'curtain', ground: 'curtain', frame: '#8b8f90' } : null) },
    shape: (b) => ({
      footprint: b.footprint.filter(([x, z]) => !(z < 192.35 && x > -251 && x < -196.2)).flatMap((p) => (p[1] === 192 ? [[-252, 192.6]] : p[0] === -196.1 && p[1] === 192.3 ? [[-196.1, 192.6]] : [p])),
      tiers: b.tiers.filter((t) => t.height !== 13.1)
    }),
    entrances: [[-259.5, 199.6, 1], [-186.7, 199.4, 1], [-222.3, 223.6, 0], [-271, 216.5, 2]],
    add(batch, b, ctx, group) {
      // North front: eight square limestone piers carrying the name, doors below, tall windows above.
      const f = front(-242, 192.6, -205.6, 192.6, 0, -1), L = f.L, stone = LIMESTONE;
      const g = groundAt(-224, 186) - batch.y, y = Math.max(g + 0.3, 3.4), H = 16.2, o = 3.4, gap = (L - 1.2) / 7;
      batch.slab(f, 0, L, 0, y, 0, o + 0.3, '#a39b8b', MAT.ashlar);
      batch.slab(f, 0, L, y, H - 0.2, 0, 0.1, ctx.spec.wall, MAT.oldbrick);
      for (let i = 0; i < 8; i++) {
        const c = 0.6 + i * gap;
        batch.slab(f, c - 0.55, c + 0.55, y, H - 2.6, 0, o, stone, MAT.ashlar);
        if (i === 7) continue;
        const m = c + gap / 2, w = gap / 2 - 0.55;
        batch.slab(f, m - w, m + w, y, y + 3.7, 0, o - 1.1, stone, MAT.ashlar);
        batch.slab(f, m - w, m + w, y + 4.6, H - 3, 0.05, 0.16, '#38434a', MAT.glass);
        batch.slab(f, m - w, m + w, H - 3, H - 2.6, 0, o - 0.4, stone);
        batch.detail(() => {
          for (let k = 0; k <= 4; k++) batch.slab(f, m - w + (w * k) / 2 - 0.04, m - w + (w * k) / 2 + 0.04, y + 4.6, H - 3, 0.1, 0.24, '#4b4038', MAT.paint);
          for (const v of [y + 4.6, y + 6.4, y + 8]) batch.slab(f, m - w, m + w, v, v + 0.09, 0.1, 0.24, '#4b4038', MAT.paint);
          for (let k = -w + 0.1; k < w; k += 0.2) batch.slab(f, m + k, m + k + 0.035, y + 3.7, y + 4.65, o - 1.25, o - 1.21, '#26282a', MAT.paint);
          batch.slab(f, m - w, m + w, y + 4.65, y + 4.71, o - 1.27, o - 1.19, '#26282a', MAT.paint);
          doorLeaves(batch, f, m, y, 2, 2.8, o - 1.06, '#30302e', { transom: 0.5, glazed: 0.8, mat: MAT.paint });
        });
      }
      batch.slab(f, -0.1, L + 0.1, H - 2.6, H, -1, o + 0.12, stone, MAT.ashlar);
      batch.slab(f, -0.25, L + 0.25, H, H + 0.3, -1, o + 0.3, stone);
      lettering(group, batch, f, L / 2, H - 1.15, o + 0.12, 15, ['COFFMAN MEMORIAL UNION']);
      batch.detail(() => addSteps(batch, f, L / 2, L - 1, y, o + 0.3, 1.4, STONE_STEP));
      for (const c of [-4.4, L + 4.4]) { // slender stair windows either side
        batch.slab(f, c - 1.25, c + 1.25, y - 1, H - 2.2, 0, 0.22, stone, MAT.ashlar);
        batch.slab(f, c - 0.95, c + 0.95, y - 0.6, H - 2.6, 0.1, 0.24, '#38434a', MAT.glass);
        for (let v = y; v < H - 2.8; v += 1.15) batch.slab(f, c - 0.95, c + 0.95, v, v + 0.07, 0.1, 0.28, '#4b4038', MAT.paint);
        batch.slab(f, c - 0.04, c + 0.04, y - 0.6, H - 2.6, 0.1, 0.28, '#4b4038', MAT.paint);
      }
      for (const x of [-241.8, -207.7]) batch.cylinder(x, 30.9, 207.4, 0.1, 0.05, 9, '#d3d3cf', 8, MAT.paint);
    }
  },

  'Folwell Hall': {
    add(batch, b, ctx) {
      // Tall chimneys and a rank of gabled dormers along both slopes (axis turned 29.5 degrees).
      const c = Math.cos(0.5149), s = Math.sin(0.5149), at = (u, v) => [c * u - s * v, s * u + c * v];
      const brick = ctx.spec.wall, stone = LIMESTONE;
      for (const [u, v] of [[-352, -264], [-352, -255.5], [-336, -259.8], [-310, -259.8], [-294, -264], [-294, -255.5]]) {
        const [x, z] = at(u, v);
        batch.box(x, 19, z, 2, 7.2, 1.15, brick, -0.5149, MAT.oldbrick);
        batch.box(x, 26.2, z, 2.3, 0.35, 1.45, stone, -0.5149);
        for (const k of [-0.55, 0.55]) batch.cylinder(x + c * k, 26.5, z + s * k, 0.2, 0.17, 0.8, '#8a4a34', 8);
      }
      for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
        const u = -350 + i * 6.7, v = -259.75 + side * 8.6, [x, z] = at(u, v), n = [-s * side, c * side];
        if (side === 1 ? u > -294 : u > -296) continue;
        const f = front(x - c * 1.1, z - s * 1.1, x + c * 1.1, z + s * 1.1, n[0], n[1]);
        batch.slab(f, 0, 2.2, 16.6, 18.9, -3.4, 0, brick, MAT.oldbrick);
        batch.slab(f, 0.45, 1.75, 17, 18.7, 0, 0.05, '#434e55', MAT.glass);
        batch.slab(f, 1.05, 1.15, 17, 18.7, 0, 0.09, '#cfccc2', MAT.paint);
        batch.slab(f, 0.45, 1.75, 17.8, 17.88, 0, 0.09, '#cfccc2', MAT.paint);
        batch.extrude(f, [[-0.25, 18.9], [2.45, 18.9], [1.1, 20.2]], -4.4, 0.2, ctx.spec.roof, MAT.clay);
        batch.extrude(f, [[0, 18.9], [2.2, 18.9], [1.1, 19.95]], -0.1, 0.24, stone);
      }
    }
  },

  'Pillsbury Hall': { replace: pillsbury, entrances: [] },

  'Burton Hall': {
    add(batch, b, ctx) { // Greek Doric portico on the north-east front
      const along = [0.735, 0.678], out = [0.678, -0.735], stone = ctx.spec.wall;
      const p0 = [-384.6, -359], f = front(p0[0], p0[1], p0[0] + along[0] * 24.4, p0[1] + along[1] * 24.4, ...out);
      const g = groundAt(...[0, 2].map((i) => f.at(12, 0, 4)[i])) - batch.y, y = Math.max(1, g + 0.3), o = 2.4, H = 9.7;
      batch.slab(f, -0.4, 24.8, g - 0.8, y, 0, o + 1.1, stone, MAT.ashlar);
      for (let i = 0; i < 8; i++) {
        const [x, , z] = f.at(1.4 + i * 3.08, 0, o);
        batch.add(shaft(20).clone().scale(0.72, H - y - 0.5, 0.72).translate(x, y, z), stone);
        batch.cylinder(x, H - 0.5, z, 0.62, 0.86, 0.26, stone, 20);
        batch.slab(f, 1.4 + i * 3.08 - 0.9, 1.4 + i * 3.08 + 0.9, H - 0.24, H, o - 0.9, o + 0.9, stone);
      }
      batch.slab(f, -0.3, 24.7, H, H + 0.7, -1, o + 0.75, stone, MAT.ashlar);
      batch.slab(f, -0.3, 24.7, H + 0.7, H + 1.5, -1, o + 0.7, stone, MAT.ashlar);
      batch.detail(() => { for (let t = 0; t < 24.6; t += 1.02) batch.slab(f, t, t + 0.42, H + 0.78, H + 1.5, o + 0.6, o + 0.8, stone); });
      batch.slab(f, -0.8, 25.2, H + 1.5, H + 1.75, -1, o + 1.25, stone);
      batch.extrude(f, [[-0.3, H + 1.75], [24.7, H + 1.75], [12.2, H + 4.6]], -5, o + 0.55, stone, MAT.ashlar);
      for (const k of [-1, 1]) {
        const e = 12.2 + k * 13;
        batch.extrude(f, [[12.2, H + 4.95], [e, H + 2.05], [e, H + 1.75], [12.2, H + 4.62]], -5, o + 1.25, stone);
      }
      batch.detail(() => {
        for (const i of [2, 3, 4]) doorLeaves(batch, f, 1.4 + (i + 0.5) * 3.08, y, 2, 3.6, 0.1, '#3f2f22', { transom: 0.7 });
        addSteps(batch, f, 12.2, 11, y, o + 1.1, 0.3, STONE_STEP);
      });
    }
  },

  'McNamara Alumni Center': { replace: mcnamara, entrances: [] },

  'Robert H. Bruininks Hall': {
    add(batch, b) { // stainless fins standing proud of the curved glass
      const glass = b.tiers.find((t) => t.main) ?? b, ring = cleanRing(glass.footprint, true), top = glass.height;
      let run = 0;
      eachEdge(ring, () => false, (f) => {
        if (f.n[0] > 0.8) return;
        for (let t = 0.7 - (run % 1.4); t < f.L; t += 1.4) if (t > 0) batch.slab(f, t - 0.06, t + 0.06, -2, top - 0.6, 0, 0.42, '#a3aaad', MAT.steel);
        run += f.L;
      });
    }
  },

  'Williams Arena': { replace: williams, entrances: [] },
  'Field House': { replace: fieldHouse, entrances: [] },

  // Colours, windows and doors of these follow the University's own photographs (campusmaps.umn.edu).
  'Wulling Hall': { spec: { wall: '#8f6540', mat: MAT.oldbrick, trim: '#7b5039', trimMat: MAT.rock, frame: '#2f2a27', pattern: { w: 1.5, h: 2.1, sill: 0.8, depth: 0.24, rows: 2, bar: 0.07, sillH: 0.18, lintel: 0.34 }, ground: { w: 1.5, h: 2.1, sill: 0.9, depth: 0.34, rows: 2, bar: 0.07, sillH: 0.2, lintel: 0.36, wall: '#6c4534', mat: MAT.rock }, bay: 3.6, plinth: 1.7, plinthColor: '#643e30', plinthMat: MAT.rock, cornice: 'classical', roof: '#4a4d49', roofMat: MAT.slate } },
  'Shevlin Hall': { spec: { wall: '#594039', trim: '#69473a', trimMat: MAT.smooth, frame: '#332a26', pattern: 'segmental', ground: 'triple', roof: '#6b4334', roofMat: MAT.clay, plinthColor: '#5f4a42' } },
  'Jones Hall': { spec: { wall: '#806050', mat: MAT.ashlar, trim: '#93704f', frame: '#3a322c', pattern: { w: 1.55, h: 2.5, sill: 0.75, depth: 0.26, rows: 2, bar: 0.07, sillH: 0.18, lintel: 0.22 }, ground: 'arched', bay: 3.3, plinth: 1.2, plinthColor: '#61443a', plinthMat: MAT.smooth, cornice: 'classical', door: 'stone' } },
  'Murphy Hall': { spec: { pattern: 'giant', ground: 'punched', frame: '#33383a', cornice: 'coping' } },
  'Akerman Hall': { spec: { wall: '#74483a', frame: '#454c48', pattern: { w: 3.3, h: 2.9, sill: 0.65, depth: 0.16, cols: 5, rows: 4, bar: 0.05, sillH: 0.16, blinds: 0.2 } } },
  'Kolthoff Hall': {
    entrances: [[-298, 113.1, 1]],
    spec: { wall: '#74483b', trim: '#8a7866' },
    add(batch, b) { // tall limestone frame on the mall front: dark glass between slender fins
      const f = front(-266.1, 85.4, -266.1, 108, 1, 0), m = f.L / 2, g = Math.min(...[4, m, 18].map((t) => { const p = f.at(t, 0, 2); return groundAt(p[0], p[2]) - batch.y; })), top = 16.6, w = 7.2, stone = LIMESTONE;
      batch.slab(f, m - w, m + w, g - 0.5, top, 0, 0.12, b.wall ?? '#6b4236', MAT.brick);
      batch.slab(f, m - w - 0.5, m + w + 0.5, top - 1, top, 0, 1.1, stone, MAT.ashlar);
      for (const k of [-1, 1]) for (const t of [w + 0.05, 4.4, 2.1]) batch.slab(f, m + k * t - 0.42, m + k * t + 0.42, g - 0.6, top - 1, 0, t > 7 ? 1.05 : 0.8, stone, MAT.ashlar);
      batch.slab(f, m - 1.7, m + 1.7, g, top - 1, 0.1, 0.22, '#28333a', MAT.glass);
      batch.detail(() => { for (const t of [-1.68, -0.56, 0.56, 1.68]) batch.slab(f, m + t - 0.04, m + t + 0.04, g, top - 1, 0.2, 0.34, BRONZE, MAT.paint); for (let y = g + 2.7; y < top - 1; y += 1.75) batch.slab(f, m - 1.7, m + 1.7, y, y + 0.09, 0.2, 0.32, BRONZE, MAT.paint); doorLeaves(batch, f, m, g + 0.05, 2.2, 2.6, 0.3, BRONZE, { transom: 0, glazed: 0.86, mat: MAT.paint }); });
    }
  },

  'Williamson Hall': { replace: williamson },
  'Weisman Art Museum': { replace: weisman, entrances: [] },
  'Huntington Bank Stadium': { replace: stadium, entrances: [] },
  ...CAMPUS
};
export { LANDMARK_LIST as LANDMARKS };

// ------------------------------------------------------------------------------- Williamson

/** Earth-sheltered hall: a sunken court with terraced glazing, a low pavilion and a long glass wedge.
 *  Levels are LiDAR heights above this building's base (plaza 0.1, court -4). */
function williamson(batch, b, ctx) {
  const at = (x, y) => [-215 + x / 8, -360 + y / 8]; // positions read off the aerial photograph
  const conc = '#918a7d', C = MAT.concrete, glass = '#46525a', plaza = 0.12, floor = -4;
  const spec = { ...ctx.spec, wall: conc, trim: '#99917f', pattern: 'ribbon', ground: undefined, cornice: 'none', plinth: 0.2, plinthColor: conc, plinthMat: C, bay: 3 };
  addLevel(batch, { footprint: b.footprint, height: 3.7, color: '#a09a90' }, 0, [], { ...ctx, spec, origin: 0.2, storey: 3.1 }, {});

  // West wedge: three rows of north-light glazing running its whole length.
  const line = (k) => [at(163 + 32 * k, 183 - 78 * k), at(206 + 84 * k, 424 + 38 * k)];
  addLevel(batch, { footprint: [at(195, 105), at(163, 183), at(206, 424), at(290, 462)], height: 2.45, color: '#a09a90' }, 0, [],
    { ...ctx, spec: { ...spec, pattern: 'plain' }, origin: 0.2, storey: 3 }, { flat: true });
  for (let i = 0; i < 3; i++) {
    const [a, d] = line(i / 3 + 0.02), [p, q] = line((i + 1) / 3 - 0.03), up = (v, y) => [v[0], y, v[1]];
    batch.quad(up(a, 2.5), up(d, 2.5), up(q, 3.35), up(p, 3.35), glass, MAT.glass);
    batch.quad(up(p, 3.35), up(q, 3.35), up(q, 2.4), up(p, 2.4), conc, C, [1, 0, -0.3]);
    batch.tri(up(a, 2.45), up(p, 2.45), up(p, 3.35), conc, C, [0, 0, -1]);
    batch.tri(up(d, 2.45), up(q, 2.45), up(q, 3.35), conc, C, [0, 0, 1]);
    batch.detail(() => {
      const n = Math.round(Math.hypot(d[0] - a[0], d[1] - a[1]) / 1.5), mix = (u, v, t) => u + (v - u) * t;
      for (let k = 0; k <= n; k++) pipe(batch, [mix(a[0], d[0], k / n), 2.53, mix(a[1], d[1], k / n)], [mix(p[0], q[0], k / n), 3.38, mix(p[1], q[1], k / n)], 0.035, '#c9cccb', MAT.metal, 4);
    });
  }

  // Court: floor, then walls standing just inside the slope that the terrain model leaves there.
  const [N, E, W] = [at(247, 112), at(402, 190), at(323, 372)];
  capSurface(batch, cleanRing([N, E, W], true), [], floor + 0.05, '#a39d92', C);
  const wall = (p, q, inset, y1, y0, ledge, glazed) => {
    const f = front(p[0], p[1], q[0], q[1], (N[0] + E[0] + W[0]) / 3 - p[0], (N[1] + E[1] + W[1]) / 3 - p[1]);
    batch.slab(f, 0, f.L, y0, y1, inset - ledge, inset, conc, C);
    if (glazed) {
      batch.slab(f, 2, f.L - 2, y0 + 0.3, y0 + 2.9, inset - 0.1, inset + 0.06, glass, MAT.glass);
      batch.detail(() => { for (let t = 2; t < f.L - 1.9; t += 1.5) batch.slab(f, t - 0.04, t + 0.04, y0 + 0.3, y0 + 2.9, inset, inset + 0.12, '#8b8f90', MAT.metal); });
    }
    return f;
  };
  const rail = (f, o, y) => batch.detail(() => {
    for (const v of [0.35, 0.7, 1.05]) batch.slab(f, 0.5, f.L - 0.5, y + v - 0.02, y + v + 0.02, o - 0.02, o + 0.02, '#55585a', MAT.metal);
    for (let t = 0.5; t < f.L; t += 1.8) batch.slab(f, t - 0.025, t + 0.025, y, y + 1.05, o - 0.025, o + 0.025, '#55585a', MAT.metal);
  });
  rail(wall(W, N, 1.6, plaza + 0.35, floor, 2.4, true), 0.3, plaza + 0.35);
  const north = wall(N, E, 1.4, plaza + 0.4, floor, 2.6, false);
  wall(N, E, 3, -1.8, floor, 1.6, false); // planted ledge
  rail(north, 0.2, plaza + 0.4);
  batch.slab(north, 3, north.L - 4, -1.8, -1.35, 1.6, 2.8, '#3f5530', MAT.fabric);

  // Glass terraces stepping down from the pavilion, each behind a planter.
  const [p0, p1] = [at(452, 187), at(332, 412)], f = front(p0[0], p0[1], p1[0], p1[1], -1, -0.5), heights = [2.5, 0.35, -1.8, floor];
  for (let i = 0; i < 3; i++) {
    const o = 2.3 * i, y = heights[i], next = heights[i + 1], t0 = 1 + i * 0.64, t1 = f.L - 1 - i * 1.6;
    batch.slab(f, t0, t1, floor - 0.5, y, o - 0.6, o + 1.05, conc, C);
    batch.slab(f, t0 + 0.2, t1 - 0.2, y, y + 0.42, o + 0.15, o + 0.95, '#465c33', MAT.fabric);
    batch.quad(f.at(t0, y - 0.25, o + 1.06), f.at(t1, y - 0.25, o + 1.06), f.at(t1, next + 0.12, o + 1.75), f.at(t0, next + 0.12, o + 1.75), glass, MAT.glass, [f.n[0], 0.5, f.n[1]]);
    batch.detail(() => {
      const n = Math.round((t1 - t0) / 1.5);
      for (let k = 0; k <= n; k++) { const t = t0 + ((t1 - t0) * k) / n; pipe(batch, f.at(t, y - 0.23, o + 1.08), f.at(t, next + 0.13, o + 1.78), 0.04, '#c9cccb', MAT.metal, 4); }
    });
  }

  // Tall vent pylon with its raking wall along the north edge.
  const [r0, r1] = [at(452, 187), at(622, 141)], r = front(r0[0], r0[1], r1[0], r1[1], 0, -1);
  const flip = (t) => (Math.hypot(r.a[0] - r0[0], r.a[1] - r0[1]) < 1 ? t : r.L - t);
  batch.extrude(r, [[flip(0), 0], [flip(r.L), 0], [flip(r.L), 11.6], [flip(r.L - 5), 12.4], [flip(r.L - 5.2), 10.6], [flip(0), 3.7]], -0.4, 0.3, conc, C);
  batch.slab(r, Math.min(flip(r.L), flip(r.L - 5)), Math.max(flip(r.L), flip(r.L - 5)), 0, 11.6, -3.2, -0.4, conc, C);
}
