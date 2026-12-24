import * as THREE from './vendor/three.module.js';
import { topFloorAt, groundAt } from './terrain.js';
import { addLamps, LAMP } from './lamplight.js';
import { quality } from './quality.js';
import { Model, Scatter, isCoarse, night, whiteAt } from './scatter.js';
import { createStatues, finish, Kit, at, slab, rod, tube, lathe, extrude, textPlate, panel, cylinder, sphere, ringTube } from './statues.js';

// Street furniture: lamps, signals, signs, benches, racks, flags… Places come from props.json
// (build_props.py); this module models each kind once and scatter.js draws them.

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const TAU = Math.PI * 2;
const MAROON = 0x6a0f22, GOLD = 0xf2b21c, POLE = 0x15181a, GALV = 0x8f9496;

const time = { value: 0 };
const cyl = (r, h, around = 12, rTop = r) => cylinder(rTop, r, h, around).translate(0, h / 2, 0);
const ball = (r, w = 16, h = 10) => sphere(r, w, h);
const cone = (r, h, around, ...rest) => new THREE.ConeGeometry(r, h, around, ...rest);
const metal = { r: 0.45, m: 0.6 }, paint = { r: 0.42 }, dull = { r: 0.85 }, sign = { sheet: true };

// --------------------------------------------------------------------------- sign faces: one atlas

const CELL = 256, COLS = 4, ROWS = 5;
const SHEET = ['stop', 'noPark', 'twoHour', 'noStop', 'bus', 'map', 'phone', 'usps', 'award', 'ped', 'news1', 'news2', 'recycle', 'trash', 'route', 'blank', 'banner', 'white'];
function signSheet() {
  const c = document.createElement('canvas'); c.width = COLS * CELL; c.height = ROWS * CELL;
  const g = c.getContext('2d');
  const cell = (name, draw) => { const i = SHEET.indexOf(name); g.save(); g.translate((i % COLS) * CELL, Math.floor(i / COLS) * CELL); g.beginPath(); g.rect(0, 0, CELL, CELL); g.clip(); draw(CELL); g.restore(); };
  const text = (s, x, y, size, fill = '#fff', font = '"Highway Gothic", "Arial Narrow", Arial, sans-serif', weight = 700) => { g.fillStyle = fill; g.font = `${weight} ${size}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y, CELL * 0.92); };
  const fill = (color) => { g.fillStyle = color; g.fillRect(0, 0, CELL, CELL); };
  cell('stop', (s) => { fill('#b3151f'); const o = (r) => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = (i + 0.5) * TAU / 8; g.lineTo(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r); } g.closePath(); }; o(s * 0.515); g.strokeStyle = '#fff'; g.lineWidth = 9; g.stroke(); text('STOP', s / 2, s * 0.53, 104); });
  const park = (name, lines, color) => cell(name, (s) => { fill('#f4f3ee'); g.strokeStyle = color; g.lineWidth = 7; g.strokeRect(12, 8, s - 24, s - 16); lines.forEach(([t, y, z]) => text(t, s / 2, s * y, z, color)); });
  park('noPark', [['NO', 0.2, 62], ['PARKING', 0.43, 54], ['ANY', 0.65, 46], ['TIME', 0.83, 46]], '#b3151f');
  park('twoHour', [['2 HOUR', 0.2, 58], ['PARKING', 0.42, 52], ['8AM – 6PM', 0.64, 38], ['EXCEPT SUNDAY', 0.82, 28]], '#1d6b3b');
  park('noStop', [['SNOW', 0.18, 52], ['EMERGENCY', 0.39, 44], ['NO PARKING', 0.61, 42], ['WHEN DECLARED', 0.81, 29]], '#b3151f');
  cell('bus', (s) => { fill('#f5f6f6'); g.fillStyle = '#0d4f9e'; g.fillRect(0, 0, s, s * 0.44); g.fillStyle = '#ffd200'; g.fillRect(0, s * 0.44, s, 9); g.fillStyle = '#fff'; g.beginPath(); g.arc(s / 2, s * 0.22, 45, 0, TAU); g.fill(); text('T', s / 2, s * 0.23, 74, '#0d4f9e', 'Arial, sans-serif', 900); text('BUS STOP', s / 2, s * 0.6, 46, '#1b1d20'); text('metrotransit.org', s / 2, s * 0.86, 24, '#445'); });
  cell('map', (s) => {
    fill('#efe9da'); g.fillStyle = '#6a0f22'; g.fillRect(0, 0, s, 34); text('CAMPUS MAP', s / 2, 18, 22, '#ffcc33', 'Georgia, serif');
    g.fillStyle = '#b9cfa6'; g.fillRect(8, 42, s - 16, s - 50); g.strokeStyle = '#8fb5cc'; g.lineWidth = 22; g.beginPath(); g.moveTo(0, 90); g.bezierCurveTo(60, 130, 40, 190, 120, 256); g.stroke();
    g.strokeStyle = '#fbfaf4'; g.lineWidth = 6; for (const y of [80, 132, 178, 222]) { g.beginPath(); g.moveTo(40, y); g.lineTo(s, y - 6); g.stroke(); } for (const x of [96, 144, 196, 236]) { g.beginPath(); g.moveTo(x, 42); g.lineTo(x - 6, s); g.stroke(); }
    g.fillStyle = '#8c4a3a'; for (let i = 0; i < 34; i++) g.fillRect(56 + ((i * 53) % 186), 52 + ((i * 37) % 186), 9 + (i * 7) % 16, 7 + (i * 5) % 14);
    g.fillStyle = '#c4161c'; g.beginPath(); g.arc(150, 150, 8, 0, TAU); g.fill();
  });
  cell('phone', (s) => { fill('#0f3f8f'); text('EMERGENCY', s / 2, s * 0.32, 40); text('PHONE', s / 2, s * 0.55, 54); text('PUSH TO TALK', s / 2, s * 0.8, 28, '#cfe0ff'); });
  cell('usps', (s) => { fill('#1b3a7a'); text('UNITED STATES', s / 2, s * 0.4, 28); text('POSTAL SERVICE', s / 2, s * 0.56, 28); g.fillStyle = '#c8202f'; g.fillRect(20, s * 0.7, s - 40, 8); });
  cell('award', (s) => { const q = g.createLinearGradient(0, 0, 0, s); q.addColorStop(0, '#dfe9ea'); q.addColorStop(1, '#b9cdd0'); fill(q); g.fillStyle = '#6a0f22'; g.fillRect(0, 0, s, 46); text('SCHOLARS WALK', s / 2, 25, 25, '#f6d98a', 'Georgia, serif'); g.fillStyle = 'rgba(40,52,58,.72)'; for (let c = 0; c < 2; c++) for (let i = 0; i < 17; i++) g.fillRect(20 + c * 114, 62 + i * 11, 58 + ((i * 29 + c * 17) % 42), i % 6 ? 3 : 6); });
  cell('ped', (s) => { fill('#f4f3ee'); text('PUSH BUTTON', s / 2, s * 0.3, 32, '#111'); text('TO CROSS', s / 2, s * 0.48, 32, '#111'); g.fillStyle = '#111'; g.beginPath(); g.arc(s / 2, s * 0.75, 28, 0, TAU); g.fill(); });
  cell('news1', (s) => { fill('#7a1024'); text('THE', s / 2, 52, 26, '#ffcc33', 'Georgia, serif'); text('CAMPUS', s / 2, 100, 48, '#fff', 'Georgia, serif'); text('NEWS · FREE', s / 2, 160, 28, '#ffcc33', 'Georgia, serif'); });
  cell('news2', (s) => { fill('#1f5f3c'); text('CITY', s / 2, 86, 62, '#fff', 'Georgia, serif'); text('WEEKLY', s / 2, 150, 44, '#fff', 'Georgia, serif'); });
  cell('recycle', (s) => { fill('#1d5fa8'); text('RECYCLING', s / 2, s * 0.5, 40); }); cell('trash', (s) => { fill('#26282a'); text('TRASH', s / 2, s * 0.5, 48); });
  cell('route', (s) => { fill('#f2f2ee'); for (let i = 0; i < 9; i++) { g.fillStyle = i % 2 ? '#dfe5ea' : '#fff'; g.fillRect(14, 60 + i * 20, s - 28, 20); g.fillStyle = '#334'; for (let k = 0; k < 7; k++) g.fillRect(24 + k * 31, 67 + i * 20, 20, 6); } g.fillStyle = '#0d4f9e'; g.fillRect(14, 14, s - 28, 38); text('SCHEDULE', s / 2, 34, 24); });
  cell('banner', (s) => { fill('#6a0f22'); g.fillStyle = '#f2b21c'; g.fillRect(0, 0, s, 12); g.fillRect(0, s * 0.78, s, 6); blockM(g, s * 0.2, s * 0.2, s * 0.6, s * 0.36); text('DRIVEN', s / 2, s * 0.68, 24, '#fff'); text('TO DISCOVER', s / 2, s * 0.88, 30, '#fff'); });
  cell('blank', () => fill('#f4f3ee')); cell('white', () => fill('#ffffff'));
  const w = SHEET.indexOf('white'); whiteAt((w % COLS + 0.5) / COLS, 1 - (Math.floor(w / COLS) + 0.5) / ROWS);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
/** A flat sign (or octagon) showing one atlas cell, facing +z. */
function face(name, w, h, sides = 0) {
  const i = SHEET.indexOf(name), g = sides ? new THREE.CircleGeometry(w / 2 / Math.cos(Math.PI / sides), sides, Math.PI / sides) : new THREE.PlaneGeometry(w, h), uv = g.attributes.uv, p = g.attributes.position;
  for (let k = 0; k < uv.count; k++) {
    const u = sides ? p.getX(k) / w + 0.5 : uv.getX(k), v = sides ? p.getY(k) / w + 0.5 : uv.getY(k);
    uv.setXY(k, (i % COLS + 0.004 + u * 0.992) / COLS, 1 - (Math.floor(i / COLS) + 0.996 - v * 0.992) / ROWS);
  }
  return g;
}

// --------------------------------------------------------------------------- models. Each function returns a Model; scatter.js calls it again for the plain version

/** Campus post-top: black fluted post, frosted urn, dark cap and finial (from photographs of the East Bank). */
function lantern() {
  if (isCoarse()) return new Model().add(lathe([[0.215, 0], [0.18, 0.52], [0.08, 0.8], [0.068, 3.45], [0.1, 3.52], [0.056, 3.68], [0.15, 3.82]], 7), null, POLE, { r: 0.38, m: 0.5 })
    .add(lathe([[0.12, 3.82], [0.205, 4.06], [0.222, 4.32]], 8), null, 0xe9e6da, { r: 0.25, glow: 1 }).add(lathe([[0.245, 4.31], [0.12, 4.47], [0, 4.72]], 7), null, POLE, { r: 0.35, m: 0.5 }).sized(4.6);
  const n = new Model();
  n.add(lathe([[0, 0], [0.235, 0], [0.235, 0.10], [0.20, 0.13], [0.185, 0.50], [0.15, 0.58], [0.165, 0.62], [0.13, 0.68], [0.082, 0.78], [0.068, 3.45], [0.10, 3.50], [0.10, 3.55], [0.06, 3.60], [0.055, 3.70], [0.13, 3.76], [0.15, 3.82], [0, 3.82]], 18), null, POLE, { r: 0.38, m: 0.5 });
  for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; n.add(rod([Math.cos(a) * 0.080, 0.8, Math.sin(a) * 0.080], [Math.cos(a) * 0.066, 3.44, Math.sin(a) * 0.066], 0.009, 0.007, 4, true), null, POLE, { r: 0.4, m: 0.5 }); }
  n.add(lathe([[0.12, 3.82], [0.165, 3.90], [0.205, 4.06], [0.225, 4.22], [0.222, 4.32]], 20), null, 0xe9e6da, { r: 0.25, glow: 1 });
  n.add(lathe([[0.235, 4.30], [0.25, 4.33], [0.225, 4.38], [0.12, 4.47], [0.05, 4.52], [0.035, 4.58], [0.045, 4.62], [0.015, 4.70], [0, 4.74]], 20), null, POLE, { r: 0.35, m: 0.5 });
  for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU; n.add(rod([Math.cos(a) * 0.15, 3.82, Math.sin(a) * 0.15], [Math.cos(a) * 0.236, 4.32, Math.sin(a) * 0.236], 0.008, 0.008, 4, true), null, POLE, metal); }
  return n.sized(4.6);
}
/** Street light on a galvanised pole with a curved arm; +z points over the road. */
function cobra() {
  const n = new Model(), arm = [[0, 8.6, 0], [0, 9.25, 0.35], [0, 9.42, 1.1], [0, 9.45, 1.9]];
  n.add(cyl(0.20, 0.10, 12), null, GALV, metal).add(cyl(0.105, 8.9, 12, 0.07), null, GALV, metal).add(tube(arm, 0.036, 7, true, 14), null, GALV, metal);
  n.add(slab(0.30, 0.10, 0.74, 0.035, 0.20, 0.60), at(0, 9.40, 2.15), 0x7f8486, { r: 0.5, m: 0.4 }).add(slab(0.22, 0.02, 0.42, 0.008), at(0, 9.385, 2.20), 0xf2efe2, { r: 0.3, glow: 1.6 }).add(slab(0.10, 0.22, 0.02, 0.004), at(0, 0.7, 0.10), 0x777b7d, metal);
  return n.sized(9.45);
}

function signalPole() {
  const n = new Model();
  n.add(cyl(0.26, 0.12, 14), null, 0x5b5f61, metal).add(cyl(0.135, 6.1, 14, 0.10), null, GALV, metal).add(ball(0.105, 12, 6), at(0, 6.1, 0), GALV, metal);
  n.add(slab(0.34, 1.02, 0.20, 0.03), at(0.30, 2.75, 0.02), 0x16181a, paint).add(rod([0, 3.0, 0], [0.16, 3.0, 0], 0.025), null, GALV, metal).add(rod([0, 3.55, 0], [0.16, 3.55, 0], 0.025), null, GALV, metal);
  for (let i = 0; i < 3; i++) n.add(cylinder(0.125, 0.125, 0.18, 14, 1, true, Math.PI * 0.5, Math.PI), at(0.30, 2.93 + i * 0.32, 0.20, 0, Math.PI / 2), 0x16181a, paint);
  n.add(slab(0.44, 0.42, 0.17, 0.03), at(-0.32, 2.45, 0), 0x16181a, paint).add(rod([0, 2.66, 0], [-0.15, 2.66, 0], 0.022), null, GALV, metal);
  n.add(slab(0.10, 0.17, 0.07, 0.01), at(0, 1.02, 0.13), 0xc9a227, paint).add(cyl(0.028, 0.02, 12), at(0, 1.10, 0.20, 0, Math.PI / 2), 0xd7d9da, metal);
  n.add(face('ped', 0.22, 0.3), at(0, 1.38, 0.137), 0xffffff, sign);
  return n.sized(6);
}
/** One metre of mast arm towards -x; scaled to length per instance. */
const signalArm = () => new Model().add(cylinder(0.05, 0.085, 1, 10).rotateZ(Math.PI / 2).translate(-0.5, 0, 0), at(0, 5.85, 0), GALV, metal).sized(6);
function signalHead() {
  const n = new Model();
  n.add(slab(0.36, 1.06, 0.20, 0.03), at(0, 5.32, 0.02), 0x16181a, paint).add(slab(0.62, 1.32, 0.02, 0.005), at(0, 5.19, -0.01), 0x101214, paint).add(slab(0.08, 0.34, 0.08, 0.01), at(0, 5.72, -0.06), GALV, metal);
  for (let i = 0; i < 3; i++) n.add(cylinder(0.135, 0.135, 0.20, 16, 1, true, Math.PI * 0.5, Math.PI), at(0, 5.51 + i * 0.335, 0.215, 0, Math.PI / 2), 0x16181a, paint);
  return n.sized(6);
}

const post = (n, h, r = 0.03) => n.add(cyl(r, h, 8), null, 0x7d8284, metal);
function stopSign() {
  const n = post(new Model(), 2.95);
  n.add(cylinder(0.40, 0.40, 0.006, 8).rotateY(Math.PI / 8).rotateX(Math.PI / 2), at(0, 2.5, 0.034), 0xa9adaf, metal);
  return n.add(face('stop', 0.75, 0.75, 8), at(0, 2.5, 0.040), 0xffffff, sign).sized(2.9);
}
function parkingSign(name) {
  const n = post(new Model(), 2.45, 0.026);
  n.add(slab(0.31, 0.46, 0.005, 0.001), at(0, 1.93, 0.030), 0xa9adaf, metal);
  return n.add(face(name, 0.305, 0.455), at(0, 2.16, 0.035), 0xffffff, sign).sized(2.4);
}
function nameSign() { // the two blades are drawn by the lettering pool
  const n = post(new Model(), 3.05), G = 0x0f5a36;
  n.add(slab(0.86, 0.20, 0.008, 0.002), at(0, 2.80, 0), G, paint).add(slab(0.05, 0.06, 0.05, 0.006), at(0, 3.02, 0), 0x8a8e90, metal);
  return n.sized(3);
}
const crossBlade = () => new Model().add(slab(0.86, 0.20, 0.008, 0.002), at(0, 3.06, 0), 0x0f5a36, paint).sized(3);
function busSign() {
  const n = post(new Model(), 2.9, 0.034);
  n.add(slab(0.46, 0.66, 0.012, 0.004), at(0, 2.18, 0.036), 0xb9bdbf, metal).add(slab(0.24, 0.36, 0.05, 0.008), at(0, 1.35, 0.045), 0x2b2e30, paint);
  for (const s of [1, -1]) n.add(face('bus', 0.45, 0.65), at(0, 2.51, s > 0 ? 0.050 : 0.030, s > 0 ? 0 : Math.PI), 0xffffff, sign); n.add(face('route', 0.20, 0.31), at(0, 1.53, 0.072), 0xffffff, sign);
  return n.sized(2.8);
}

function benchWood() {
  const n = new Model(), W = 0x7c5533, I = 0x1c1f21, L = 1.8;
  for (let i = 0; i < 5; i++) n.add(slab(L, 0.035, 0.075, 0.008), at(0, 0.43 + 0.006 * Math.abs(i - 2), -0.16 + i * 0.09), W, { r: 0.7 });
  for (let i = 0; i < 4; i++) n.add(slab(L, 0.075, 0.03, 0.008), at(0, 0.54 + i * 0.095, -0.235 - i * 0.022, 0, -0.22), W, { r: 0.7 });
  for (const x of [-0.78, 0.78]) { // cast iron ends with an arm rest
    n.add(tube([[x, 0.02, 0.24], [x, 0.24, 0.19], [x, 0.42, 0.23], [x, 0.64, 0.22], [x, 0.67, 0.05], [x, 0.63, -0.22]], 0.022, 7, true, 22), null, I, metal);
    n.add(tube([[x, 0.02, -0.33], [x, 0.30, -0.20], [x, 0.44, -0.20], [x, 0.70, -0.27], [x, 0.93, -0.33]], 0.024, 7, true, 18), null, I, metal).add(rod([x, 0.41, -0.2], [x, 0.41, 0.22], 0.02), null, I, metal).add(rod([x, 0.2, -0.25], [x, 0.2, 0.2], 0.013), null, I, metal);
  }
  return n.sized(1);
}
const benchStone = () => new Model().add(slab(1.75, 0.13, 0.50, 0.02), at(0, 0.34, 0), 0xaaa69d, { r: 0.85 }).add(slab(0.30, 0.36, 0.40, 0.015), at(-0.58, -0.02, 0), 0x9b978e, { r: 0.9 }).add(slab(0.30, 0.36, 0.40, 0.015), at(0.58, -0.02, 0), 0x9b978e, { r: 0.9 }).sized(0.6);

function hoop() {
  if (isCoarse()) return new Model().add(tube([[0, 0, -0.38], [0, 0.6, -0.38], [0, 0.86, -0.17], [0, 0.86, 0.17], [0, 0.6, 0.38], [0, 0, 0.38]], 0.024, 3, false, 11), null, 0xa7abad, { r: 0.35, m: 0.9 }).sized(0.9);
  const p = [[0, -0.05, -0.38], [0, 0.55, -0.38]]; for (let i = 0; i <= 10; i++) { const a = Math.PI - (i / 10) * Math.PI; p.push([0, 0.55 + Math.sin(a) * 0.33, Math.cos(a) * 0.38]); } p.push([0, -0.05, 0.38]);
  const n = new Model().add(tube(p, 0.024, 8, true, 40), null, 0xa7abad, { r: 0.35, m: 0.9 });
  for (const z of [-0.38, 0.38]) n.add(cyl(0.065, 0.012, 12), at(0, 0, z), 0x8d9193, metal);
  return n.sized(0.9);
}
function bicycle() {
  let n = new Model(); const R = 0.335, T = { r: 0.35, m: 0.2, tint: 1 }, K = 0x15171a, hub = [-0.52, 0.52];
  for (const z of hub) {
    n.add(ringTube(R, 0.019, 7, 30).rotateY(Math.PI / 2), at(0, R, z), K, { r: 0.9 }).add(ringTube(R - 0.024, 0.009, 5, 30).rotateY(Math.PI / 2), at(0, R, z), 0xb5b8ba, { r: 0.3, m: 0.9 });
    n.add(rod([-0.035, R, z], [0.035, R, z], 0.02), null, 0x9fa3a5, metal);
    for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU; n.add(rod([0.012 * (i % 2 ? 1 : -1), R, z], [0, R + Math.sin(a) * (R - 0.02), z + Math.cos(a) * (R - 0.02)], 0.0016, 0.0016, 3, true), null, 0xb5b8ba, metal); }
  }
  if (isCoarse()) { n = new Model(); for (const z of hub) n.add(new THREE.TorusGeometry(R - 0.004, 0.02, 3, 9).rotateY(Math.PI / 2), at(0, R, z), K, { r: 0.9 }); }
  const bb = [0, 0.29, -0.09], seat = [0, 0.80, -0.27], headT = [0, 0.80, 0.33], headB = [0, 0.66, 0.375], rear = [0, R, -0.52], front = [0, R, 0.52];
  for (const [a, b, r] of [[bb, seat, 0.016], [seat, headT, 0.015], [bb, headB, 0.019], [headT, headB, 0.020]]) n.add(rod(a, b, r, r, 8), null, 0xffffff, T);
  if (isCoarse()) return n.add(rod(bb, rear, 0.012), null, 0xffffff, T).add(rod(seat, rear, 0.011), null, 0xffffff, T).add(rod(headB, front, 0.016), null, 0xffffff, T).add(rod(seat, [0, 0.93, -0.315], 0.013), null, 0xa9adaf, metal).add(slab(0.11, 0.05, 0.24), at(0, 0.93, -0.32), K, dull)
    .add(rod(headT, [0, 0.96, 0.29], 0.013), null, 0xa9adaf, metal).add(rod([-0.29, 0.972, 0.24], [0.29, 0.972, 0.24], 0.014), null, 0x55585a, metal).sized(1);
  for (const x of [-0.045, 0.045]) { n.add(rod(bb, [x, rear[1], rear[2]], 0.010, 0.008, 6), null, 0xffffff, T).add(rod(seat, [x, rear[1], rear[2]], 0.009, 0.007, 6), null, 0xffffff, T).add(rod(headB, [x, front[1], front[2]], 0.013, 0.010, 6), null, 0xffffff, T); }
  n.add(rod(seat, [0, 0.93, -0.315], 0.012), null, 0xa9adaf, metal).add(slab(0.13, 0.05, 0.25, 0.022, 0.09, 0.2), at(0, 0.93, -0.32), K, { r: 0.6 }).add(rod(headT, [0, 0.96, 0.29], 0.012), null, 0xa9adaf, metal);
  n.add(tube([[-0.29, 0.97, 0.20], [-0.14, 0.985, 0.30], [0, 0.965, 0.30], [0.14, 0.985, 0.30], [0.29, 0.97, 0.20]], 0.012, 7, true, 18), null, 0xa9adaf, metal);
  for (const x of [-1, 1]) n.add(rod([x * 0.22, 0.978, 0.25], [x * 0.30, 0.968, 0.195], 0.017), null, K, dull).add(rod([x * 0.05, 0.29, -0.09], [x * 0.05, 0.29 + x * 0.12, -0.09 + x * 0.12], 0.010), null, 0x9fa3a5, metal).add(slab(0.09, 0.02, 0.07, 0.004), at(x * 0.10, 0.28 + x * 0.12, -0.09 + x * 0.12), K, dull);
  n.add(ringTube(0.092, 0.006, 4, 20).rotateY(Math.PI / 2), at(0.045, 0.29, -0.09), 0x8f9395, metal).add(rod([0.045, 0.38, -0.09], [0.045, 0.375, -0.52], 0.004, 0.004, 4), null, 0x6d7173, metal).add(rod([0.045, 0.20, -0.09], [0.045, 0.295, -0.52], 0.004, 0.004, 4), null, 0x6d7173, metal);
  return n.sized(1);
}

function bins() {
  const n = new Model();
  for (const [x, c, name] of [[-0.36, 0x24272a, 'trash'], [0.36, 0x1d5fa8, 'recycle']]) {
    n.add(slab(0.62, 1.02, 0.60, 0.03), at(x, 0.03, 0), 0x3a3e40, { r: 0.5, m: 0.3 }).add(slab(0.66, 0.13, 0.64, 0.05, 0.5, 0.48), at(x, 1.05, 0), c, paint).add(slab(0.40, 0.14, 0.02, 0.006), at(x, 0.84, 0.295), 0x060708, dull);
    n.add(face(name, 0.44, 0.16), at(x, 0.70, 0.303), 0xffffff, sign);
  }
  return n.sized(1.1);
}
function hydrant() {
  const n = new Model(), R = 0xa92a1c;
  n.add(lathe([[0, 0], [0.16, 0], [0.16, 0.035], [0.115, 0.05], [0.105, 0.14], [0.145, 0.15], [0.145, 0.18], [0.10, 0.20], [0.098, 0.56], [0.135, 0.57], [0.135, 0.605], [0.115, 0.62], [0.09, 0.70], [0.045, 0.745], [0, 0.755]], 18), null, R, { r: 0.5 });
  n.add(cylinder(0.03, 0.035, 0.06, 5), at(0, 0.775, 0), R, { r: 0.5 });
  for (const x of [-1, 1]) n.add(cyl(0.052, 0.08, 10), at(x * 0.08, 0.46, 0, 0, 0, -x * Math.PI / 2), R, { r: 0.5 }).add(cyl(0.062, 0.03, 6), at(x * 0.155, 0.46, 0, 0, 0, -x * Math.PI / 2), 0xc9ccce, metal);
  n.add(cyl(0.075, 0.08, 12), at(0, 0.42, 0.08, 0, Math.PI / 2), R, { r: 0.5 }).add(cyl(0.088, 0.035, 6), at(0, 0.42, 0.155, 0, Math.PI / 2), 0xc9ccce, metal);
  n.add(rod([0.13, 0.05, -0.06], [0.13, 1.45, -0.06], 0.006), null, 0xd8dadb, paint).add(slab(0.10, 0.14, 0.004, 0.001), at(0.13, 1.33, -0.05), 0xc23a22, paint); // snow marker
  return n.sized(1.2);
}
function mailbox() {
  const n = new Model(), B = 0x1b3a7a, o = [[-0.26, 0], [0.26, 0], [0.26, 0.72]]; for (let i = 0; i <= 12; i++) { const a = (i / 12) * Math.PI; o.push([Math.cos(a) * 0.26, 0.72 + Math.sin(a) * 0.26]); } o.push([-0.26, 0.72]);
  n.add(extrude(o, 0.52, 0.01), at(0, 0.24, 0, Math.PI / 2), B, { r: 0.4 }).add(slab(0.40, 0.15, 0.03, 0.01), at(0, 0.98, 0.262), 0x142d60, paint).add(rod([-0.14, 1.04, 0.29], [0.14, 1.04, 0.29], 0.010), null, 0x142d60, metal);
  for (const x of [-0.2, 0.2]) for (const z of [-0.2, 0.2]) n.add(slab(0.05, 0.26, 0.05, 0.006), at(x, 0, z), B, paint);
  return n.add(face('usps', 0.34, 0.34), at(0, 0.66, 0.266), 0xffffff, sign).sized(1.2);
}
const bollard = () => new Model().add(lathe([[0, 0], [0.085, 0], [0.085, 0.86], [0.095, 0.87], [0.095, 0.91], [0.075, 0.96], [0, 0.985]], 16), null, 0x1b1e20, metal).add(cyl(0.0865, 0.05, 16), at(0, 0.74, 0), 0xdadcdd, { r: 0.3 }).sized(1);
function cabinet() {
  const n = new Model(), G = 0xa9adaa;
  n.add(slab(0.95, 0.24, 0.72, 0.015), at(0, -0.10, 0), 0x9b978e, { r: 0.9 }).add(slab(0.78, 1.40, 0.56, 0.012), at(0, 0.14, 0), G, { r: 0.45, m: 0.5 }).add(slab(0.84, 0.05, 0.62, 0.01, 0.74, 0.52), at(0, 1.54, 0), G, { r: 0.45, m: 0.5 });
  n.add(slab(0.70, 1.24, 0.012, 0.004), at(0, 0.22, 0.282), 0x9fa3a0, { r: 0.45, m: 0.5 }).add(slab(0.03, 0.16, 0.04, 0.008), at(0.28, 0.85, 0.30), 0x3a3d3f, metal); for (let i = 0; i < 6; i++) n.add(slab(0.40, 0.012, 0.012, 0.003), at(0, 0.34 + i * 0.03, 0.293), 0x4a4d4e, dull);
  return n.sized(1.6);
}
function newsBoxes() {
  const n = new Model();
  for (const [x, c, name] of [[-0.55, 0x7a1024, 'news1'], [0, 0x1f5f3c, 'news2'], [0.55, 0xb98d18, 'news1']]) {
    n.add(slab(0.44, 0.74, 0.40, 0.02), at(x, 0.36, 0), c, { r: 0.4 }).add(slab(0.34, 0.26, 0.01, 0.003), at(x, 0.78, 0.198), 0x1a2024, { r: 0.08 }).add(cyl(0.045, 0.37, 8), at(x, 0, 0), 0x2a2d2f, metal).add(slab(0.36, 0.03, 0.36, 0.008), at(x, 0, 0), 0x2a2d2f, metal); n.add(face(name, 0.34, 0.28), at(x, 0.57, 0.203), 0xffffff, sign);
  }
  return n.sized(1.1);
}
function phone() { // blue-light emergency tower
  const n = new Model(), B = 0x0f3f8f;
  n.add(slab(0.52, 0.10, 0.44, 0.01), null, 0x9b978e, dull).add(slab(0.30, 2.55, 0.24, 0.02), at(0, 0.08, 0), B, { r: 0.35, m: 0.2 }).add(slab(0.22, 0.36, 0.02, 0.006), at(0, 1.12, 0.118), 0xb8bcbe, metal).add(cyl(0.028, 0.02, 14), at(0, 1.24, 0.138, 0, Math.PI / 2), 0xc4161c, paint);
  n.add(cyl(0.075, 0.18, 14, 0.065), at(0, 2.66, 0), 0x2f6bff, { r: 0.2 }).add(cyl(0.09, 0.03, 14), at(0, 2.63, 0), 0x2a2d2f, metal).add(cyl(0.08, 0.025, 14), at(0, 2.84, 0), 0x2a2d2f, metal);
  for (const s of [0, Math.PI]) n.add(face('phone', 0.26, 0.34), at(0, 1.95, Math.cos(s) * 0.1225, s), 0xffffff, sign);
  return n.sized(2.8);
}
function kiosk() {
  const n = new Model();
  for (const x of [-0.72, 0.72]) n.add(slab(0.10, 2.35, 0.10, 0.012), at(x, 0, 0), 0x2a2d2f, metal);
  n.add(slab(1.34, 1.42, 0.08, 0.01), at(0, 0.72, 0), 0x35393b, metal).add(slab(1.60, 0.28, 0.14, 0.015), at(0, 2.18, 0), MAROON, paint).add(slab(1.60, 0.03, 0.15, 0.004), at(0, 2.14, 0), GOLD, paint);
  for (const s of [0, Math.PI]) n.add(face('map', 1.24, 1.32), at(0, 1.43, Math.cos(s) * 0.0415, s), 0xffffff, sign);
  return n.sized(2.4);
}
function hallSign() { // maroon panel on a stone foot; the name comes from the lettering pool
  const n = new Model();
  n.add(slab(2.15, 0.55, 0.46, 0.02), at(0, -0.35, 0), 0xa39d8f, { r: 0.9 }).add(slab(1.95, 0.86, 0.13, 0.012), at(0, 0.20, 0), MAROON, { r: 0.35, m: 0.1 }).add(slab(1.955, 0.045, 0.135, 0.004), at(0, 0.30, 0), GOLD, paint);
  return n.sized(1.1);
}
function monument(kind) { // Scholars Walk: bronze-coloured vitrines and dark name posts
  const n = new Model(), W = 0xa88a52;
  if (kind === 2) n.add(slab(0.42, 2.5, 0.16, 0.012), null, 0x17191b, { r: 0.3, m: 0.3 }).add(slab(0.60, 0.12, 0.34, 0.01), null, 0x9b978e, dull).add(slab(0.03, 2.0, 0.165, 0.004), at(-0.14, 0.3, 0), 0xe8e4d2, { r: 0.4, glow: 0.25 });
  else n.add(slab(0.74, 2.15, 0.10, 0.012), at(0, 0.02, -0.14), W, { r: 0.5, m: 0.5 }).add(slab(0.10, 2.15, 0.36, 0.012), at(-0.36, 0.02, 0), W, { r: 0.5, m: 0.5 }).add(slab(0.10, 2.15, 0.36, 0.012), at(0.36, 0.02, 0), W, { r: 0.5, m: 0.5 })
    .add(slab(0.98, 0.10, 0.62, 0.02, 0.92, 0.52), at(0, 2.16, 0), W, { r: 0.5, m: 0.5 }).add(slab(0.94, 0.16, 0.50, 0.012), null, 0x9b978e, dull).add(slab(0.62, 1.55, 0.02, 0.004), at(0, 0.5, 0.06), 0xe9eef0, { r: 0.12, glow: 0.35 });
  if (kind !== 2) n.add(face('award', 0.60, 1.5), at(0, 1.27, 0.072), 0xffffff, { r: 0.15, glow: 2, sheet: true });
  return n.sized(2.4);
}
function umbrella(c) { // a table and four chairs; c = canopy colour or null
  const n = new Model(); if (c !== null) n.add(cyl(0.022, 2.4, 8), null, 0xd6d8d9, metal).add(cone(1.35, 0.46, 8, 1, true), at(0, 2.42, 0), c, { r: 0.85 }).add(cone(1.34, 0.44, 8, 1, true).scale(-1, 1, 1), at(0, 2.42, 0), c, { r: 0.9 });
  n.add(cyl(0.60, 0.035, 26), at(0, 0.72, 0), 0x3c4042, metal).add(cyl(0.28, 0.03, 18), null, 0x3c4042, metal).add(cyl(0.035, 0.72, 10), null, 0x3c4042, metal);
  for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + 0.4, x = Math.cos(a) * 1.0, z = Math.sin(a) * 1.0; n.add(slab(0.42, 0.03, 0.42, 0.01), at(x, 0.43, z, -a), 0x3c4042, metal).add(slab(0.40, 0.40, 0.025, 0.01), at(x + Math.cos(a) * 0.21, 0.48, z + Math.sin(a) * 0.21, Math.PI / 2 - a, 0.12), 0x3c4042, metal); for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) n.add(rod([x + u * 0.17, 0, z + v * 0.17], [x + u * 0.15, 0.44, z + v * 0.15], 0.011, 0.011, 5), null, 0x3c4042, metal); }
  return n.sized(c === null ? 1 : 2.7);
}
/** Two arms and a cloth on one side of a lamp post, 0.75 m of it below y = 0. */
function banner() {
  const n = new Model();
  for (const y of [0, -1.42]) n.add(rod([0, y, 0], [0.74, y, 0], 0.012, 0.010, 6), null, POLE, metal);
  for (const s of [0, Math.PI]) n.add(face('banner', 0.62, 1.4), at(0.41, -0.71, s ? -0.004 : 0.004, s), 0xffffff, sign);
  return n.sized(1.5);
}
function gate() {
  const n = new Model(); n.add(slab(0.34, 1.05, 0.34, 0.02), null, 0xd8b21c, paint).add(slab(0.40, 0.05, 0.40, 0.01), at(0, 1.05, 0), 0x2a2d2f, metal);
  for (let i = 0; i < 10; i++) n.add(slab(0.45, 0.09, 0.03, 0.004), at(-0.42 - i * 0.45, 0.90, 0.20), i % 2 ? 0xb8242c : 0xf1f1ec, paint);
  return n.sized(1.2);
}

// --------------------------------------------------------------------------- lettering

const UP = V(0, 1, 0), ONE = V(1, 1, 1);
/** Names on signs: a few reusable canvases follow the viewer instead of one texture per sign. Only faces turned to the viewer get one. */
class Lettering {
  constructor(group, labels, size, w, h, reach, paintLabel) {
    Object.assign(this, { reach, paintLabel }); this.pool = [];
    this.labels = labels.map((l) => ({ ...l, out: [Math.sin(l.yaw), Math.cos(l.yaw)] }));
    const plane = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < size; i++) {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      const mesh = new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ map: t, roughness: 0.45 })); mesh.visible = false; mesh.receiveShadow = true;
      group.add(mesh); this.pool.push({ mesh, c, t, label: null });
    }
  }
  /** How far the viewer stands in front of a label's face. */
  static front(l, eye) { return (eye.x - l.p.x) * l.out[0] + (eye.z - l.p.z) * l.out[1]; }
  update(view, radius) {
    const walk = view.mode === 'walk', reach = walk ? this.reach * quality.reach : view.pxPerMetre > 14 ? radius : 0, { x, z } = view.eye, want = [];
    if (reach) for (const l of this.labels) { const d = Math.hypot(l.p.x - x, l.p.z - z); if (d < reach && (!walk || Lettering.front(l, view.eye) > -2)) want.push([d, l]); }
    const keep = new Set(want.sort((a, b) => a[0] - b[0]).slice(0, this.pool.length).map((q) => q[1])), free = [];
    for (const s of this.pool) if (keep.has(s.label)) keep.delete(s.label); else { s.label = null; s.mesh.visible = false; free.push(s); }
    for (const l of keep) {
      const s = free.pop(); s.label = l; s.mesh.visible = true; this.paintLabel(s.c.getContext('2d'), s.c.width, s.c.height, l); s.t.needsUpdate = true;
      s.mesh.position.copy(l.p); s.mesh.rotation.y = l.yaw; s.mesh.scale.set(l.w, l.h, 1); s.mesh.updateMatrixWorld(true);
    }
  }
  face(view) { if (view.mode === 'walk') for (const s of this.pool) if (s.label) s.mesh.visible = Lettering.front(s.label, view.eye) > 0; }
}
function fit(g, text, x, y, size, max, font, align = 'center') {
  g.textAlign = align; g.textBaseline = 'middle'; g.font = font.replace('$', size); const m = g.measureText(text).width; if (m > max) g.font = font.replace('$', (size * max) / m); g.fillText(text, x, y);
}

// --------------------------------------------------------------------------- flags

const M_SHAPE = [[0, 0], [0.3, 0], [0.5, 0.42], [0.7, 0], [1, 0], [1, 0.24], [0.93, 0.24], [0.93, 0.76], [1, 0.76], [1, 1], [0.64, 1], [0.64, 0.76], [0.71, 0.76], [0.71, 0.42], [0.55, 0.8], [0.45, 0.8], [0.29, 0.42], [0.29, 0.76], [0.36, 0.76], [0.36, 1], [0, 1], [0, 0.76], [0.07, 0.76], [0.07, 0.24], [0, 0.24]];
function blockM(g, x, y, w, h) { g.beginPath(); M_SHAPE.forEach(([a, b], i) => (i ? g.lineTo(x + a * w, y + b * h) : g.moveTo(x + a * w, y + b * h))); g.closePath(); g.fill(); }
const star = (g, x, y, r, points = 5, inner = 0.382) => { g.beginPath(); for (let i = 0; i < points * 2; i++) { const a = (i * Math.PI) / points - Math.PI / 2, q = i % 2 ? r * inner : r; g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); } g.closePath(); g.fill(); };
const FLAGS = [
  (g, w, h) => { for (let i = 0; i < 13; i++) { g.fillStyle = i % 2 ? '#f5f3ee' : '#b22234'; g.fillRect(0, (i * h) / 13, w, h / 13 + 1); } g.fillStyle = '#3c3b6e'; g.fillRect(0, 0, w * 0.4, (h * 7) / 13); g.fillStyle = '#fff'; for (let r = 0; r < 9; r++) for (let c = 0; c < (r % 2 ? 5 : 6); c++) star(g, w * 0.4 * ((c + (r % 2 ? 1 : 0.5)) / 6), ((h * 7) / 13) * ((r + 1) / 10), h * 0.03); },
  // Minnesota's 2024 flag: a dark field shaped like the state, light water, a North Star.
  (g, w, h) => { g.fillStyle = '#52c9e8'; g.fillRect(0, 0, w, h); g.fillStyle = '#002d5d'; g.beginPath(); g.moveTo(0, 0); g.lineTo(w * 0.53, 0); g.lineTo(w * 0.40, h * 0.5); g.lineTo(w * 0.53, h); g.lineTo(0, h); g.fill(); g.fillStyle = '#fff'; const x = w * 0.2, y = h * 0.5, r = h * 0.29; g.beginPath(); for (let i = 0; i < 16; i++) { const a = (i * Math.PI) / 8 - Math.PI / 2, q = i % 2 ? r * 0.55 : r; g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); } g.fill(); },
  (g, w, h) => { g.fillStyle = '#7a0019'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffcc33'; blockM(g, w * 0.3, h * 0.24, w * 0.4, h * 0.52); },
  (g, w, h) => { g.fillStyle = '#ffcc33'; g.fillRect(0, 0, w, h); g.fillStyle = '#7a0019'; blockM(g, w * 0.3, h * 0.24, w * 0.4, h * 0.52); },
  (g, w, h) => { g.fillStyle = '#101113'; g.fillRect(0, 0, w, h); g.fillStyle = '#f3f3f0'; g.beginPath(); g.arc(w / 2, h * 0.5, h * 0.25, 0, TAU); g.fill(); fit(g, 'POW ★ MIA', w / 2, h * 0.13, h * 0.16, w * 0.8, '700 $px Arial'); fit(g, 'YOU ARE NOT FORGOTTEN', w / 2, h * 0.88, h * 0.10, w * 0.86, '700 $px Arial'); g.fillStyle = '#101113'; g.beginPath(); g.arc(w * 0.5, h * 0.46, h * 0.10, 0, TAU); g.fill(); g.fillRect(w * 0.42, h * 0.55, w * 0.16, h * 0.14); }
];
const FLAG_W = 384, FLAG_H = 230;
/** One material for all flags; the attribute `cell` picks the picture. */
function flagMaterial() {
  const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = FLAG_W * 3; c.height = FLAG_H * 2;
  FLAGS.forEach((draw, i) => { g.save(); g.translate((i % 3) * FLAG_W, Math.floor(i / 3) * FLAG_H); g.beginPath(); g.rect(0, 0, FLAG_W, FLAG_H); g.clip(); draw(g, FLAG_W, FLAG_H); g.restore(); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; attribute float cell;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = (vec2(mod(cell, 3.), 1. - floor(cell / 3.)) + .004 + uv * .992) / vec2(3., 2.);')
      .replace('#include <beginnormal_vertex>', `float ph = instanceMatrix[3].x * .7, k = uv.x; float wv = position.x * 3.4 - uTime * 5.2 + ph + position.y * .8;
        vec3 objectNormal = normalize(vec3(-cos(wv) * .55 * k, 0., 1.));`)
      .replace('#include <begin_vertex>', 'vec3 transformed = position; transformed.z += (sin(wv) * .16 + sin(wv * .53 + 1.) * .10) * k; transformed.y -= k * k * (.22 + .06 * sin(uTime * .9 + ph)); transformed.x *= 1. - .06 * k;');
  };
  return m;
}

// --------------------------------------------------------------------------- pieces tied to walls

function wallOfDiscovery(onNight) {
  // 253 ft of black glass on the north face of Keller Hall with 20 edge-lit panels (dedicated 2006, renewed 2016).
  const x0 = 33.5, L = 77, zAt = (x) => -9.6 + ((37.3 - x) / 84.2) * 0.7, g = new THREE.Group(), k = new Kit(), y = groundAt(0, -10.5);
  let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const board = (seed) => textPlate([''], 8, 2, { px: 256, bg: '#0b0c0e', draw(q, w, h) {
    s = seed; q.strokeStyle = q.fillStyle = 'rgba(226,230,228,.82)'; q.lineWidth = 2; const F = ['E = mc²', 'ΔG = ΔH − TΔS', '∇·E = ρ/ε₀', 'F = −k x', 'iħ ∂ψ/∂t = Ĥψ', 'dN/dt = r N (1 − N/K)', '∮ B·dl = μ₀ I', 'pH 7.4', 'C₆H₁₂O₆', 'λ = h / p', '∑ aₙ xⁿ', 'A–T  G–C', 'v = √(2gh)', 'y = m x + b'];
    for (let i = 0; i < 46; i++) {
      const x = rnd() * w * 0.94, v = 30 + rnd() * (h - 70), t = rnd(); q.save(); q.translate(x, v); q.rotate((rnd() - 0.5) * 0.10);
      if (t < 0.5) { q.font = `italic ${18 + rnd() * 30}px "Segoe Script", "Comic Sans MS", cursive`; q.fillText(F[Math.floor(rnd() * F.length)], 0, 0); }
      else if (t < 0.65) { q.beginPath(); q.moveTo(0, -70); q.lineTo(0, 0); q.lineTo(110, 0); q.stroke(); q.beginPath(); for (let j = 0; j < 40; j++) q.lineTo(j * 2.6, -8 - 54 * Math.exp(-(((j - 20) / 8) ** 2))); q.stroke(); }
      else if (t < 0.8) { q.beginPath(); for (let j = 0; j < 7; j++) q.lineTo(Math.cos((j * TAU) / 6) * 30, Math.sin((j * TAU) / 6) * 30); q.stroke(); q.beginPath(); q.moveTo(30, 0); q.lineTo(66, 0); q.stroke(); }
      else for (let r = 0; r < 4; r++) { q.beginPath(); for (let j = 0; j < 22; j++) q.lineTo(j * 8, r * 15 + (rnd() - 0.5) * 8); q.stroke(); }
      q.restore();
    }
  } });
  const lit = (seed) => textPlate([''], 1.5, 2, { px: 256, bg: '#0e1c28', draw(q, w, h) {
    s = seed * 991 + 3; const c = q.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, h * 0.7); c.addColorStop(0, '#8fc4e2'); c.addColorStop(1, '#16384f'); q.fillStyle = c; q.fillRect(0, 0, w, h); q.strokeStyle = 'rgba(245,252,255,.85)'; q.lineWidth = 3;
    if (seed % 3 === 0) for (let i = 0; i < 60; i++) { const a = i * 0.32; q.beginPath(); q.moveTo(w / 2 + Math.sin(a) * w * 0.28, (i / 60) * h); q.lineTo(w / 2 - Math.sin(a) * w * 0.28, (i / 60) * h); q.stroke(); }
    else if (seed % 3 === 1) for (let i = 0; i < 34; i++) { q.beginPath(); q.arc(w / 2, h / 2, i * 11, 0, TAU * (0.4 + rnd() * 0.6)); q.stroke(); }
    else for (let i = 0; i < 12; i++) { let x = w / 2, v = h, a = -Math.PI / 2; q.beginPath(); q.moveTo(x, v); for (let j = 0; j < 16; j++) { a += (rnd() - 0.5) * 0.6; x += Math.cos(a) * 34; v += Math.sin(a) * 34; q.lineTo(x, v); } q.stroke(); }
  } });
  const boards = [board(3), board(71), board(977)].map((map) => new THREE.MeshStandardMaterial({ map, roughness: 0.32, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.04 }));
  const glows = [0, 1, 2, 4, 5, 6].map((i) => { const map = lit(i); return new THREE.MeshStandardMaterial({ map, roughness: 0.3, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.18 }); });
  const steel = finish('steel', 0x9a9d9e, 0.4, 0.9), stone = finish('concrete', 0xb9b2a2, 0.9), step = L / 20;
  const quads = new Map(), quad = (mat, w, h, x, v, dz) => { if (!quads.has(mat)) quads.set(mat, []); const z = zAt(x) - dz; quads.get(mat).push([x + w / 2, v + h / 2, z, x - w / 2, v + h / 2, z, x + w / 2, v - h / 2, z, x - w / 2, v - h / 2, z]); };
  for (let i = 0; i < 20; i++) {
    const x = x0 - step * (i + 0.5), yy = groundAt(x, -10.4);
    quad(boards[i % 3], step - 0.75, 1.95, x + 0.36, y + 1.55, 0.17); quad(glows[i % 6], 0.72, 1.95, x - step / 2 + 0.36, y + 1.55, 0.19);
    k.add(stone, slab(step + 0.02, 0.62 + (y - yy) + 0.5, 0.34, 0.012), at(x, yy - 0.5, zAt(x) - 0.12)).add(steel, slab(0.05, 2.0, 0.06, 0.006), at(x - step / 2, y + 0.56, zAt(x) - 0.17));
  }
  for (const v of [0.54, 2.53]) k.add(steel, slab(L + 0.1, 0.06, 0.10, 0.008), at(x0 - L / 2, y + v, zAt(x0 - L / 2) - 0.15, -0.0083));
  for (const [mat, list] of quads) { // panels with the same picture in one mesh
    const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(list.flat(), 3));
    q.setAttribute('normal', new THREE.Float32BufferAttribute(list.flatMap(() => [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]), 3)); q.setAttribute('uv', new THREE.Float32BufferAttribute(list.flatMap(() => [0, 1, 1, 1, 0, 0, 1, 0]), 2));
    q.setIndex(list.flatMap((_, i) => [0, 2, 1, 2, 3, 1].map((n) => n + i * 4)));
    const m = new THREE.Mesh(q, mat); m.receiveShadow = true; g.add(m);
  }
  k.meshes(g);
  onNight((n) => { for (const m of glows) m.emissiveIntensity = 0.18 + 0.75 * n; for (const m of boards) m.emissiveIntensity = 0.04 + 0.2 * n; });
  return g;
}

/** Paintings on walls: [{ x, z, reach, build }]. */
function murals(data) {
  const out = [], add = (x, z, reach, build) => out.push({ x, z, reach, build });
  const byId = (id) => data.buildings.find((b) => b.id === id);
  /** Longest wall within reach of a point: its middle, outward direction and length. */
  const wall = (b, x, z, reach) => {
    let best = null; const r = b.footprint; let area = 0; for (let i = 0; i < r.length; i++) { const [a, c] = r[i], [d, e] = r[(i + 1) % r.length]; area += a * e - d * c; }
    for (let i = 0; i < r.length; i++) {
      const [a, c] = r[i], [d, e] = r[(i + 1) % r.length], L = Math.hypot(d - a, e - c); if (L < 2.5) continue;
      const t = Math.max(0, Math.min(1, ((x - a) * (d - a) + (z - c) * (e - c)) / (L * L))), far = Math.hypot(a + (d - a) * t - x, c + (e - c) * t - z), n = area > 0 ? [(e - c) / L, -(d - a) / L] : [-(e - c) / L, (d - a) / L];
      if (far < reach && (!best || L > best.L)) best = { L, x: (a + d) / 2, z: (c + e) / 2, n };
    }
    return best;
  };
  const love = byId('way_125837161'), w1 = love && wall(love, -1291, 167.1, 8);
  if (w1) {
    const w = Math.min(w1.L * 0.9, 16); add(w1.x, w1.z, w, () => { const h = Math.min(5.5, love.height * 0.7), g = panel(textPlate(['LOVE POWER', ['MUSIC & MIRACLES', 0.8], ['', 0.4]], w, h, { px: 70, fg: '#fff6d8', font: 'Georgia, serif', draw(q, a, b) {
      const s = q.createRadialGradient(a / 2, b * 0.6, 20, a / 2, b * 0.6, a * 0.6); s.addColorStop(0, '#ffe9a0'); s.addColorStop(0.35, '#e98a3a'); s.addColorStop(1, '#2b3c84'); q.fillStyle = s; q.fillRect(0, 0, a, b); q.strokeStyle = 'rgba(255,240,190,.35)'; q.lineWidth = 10; for (let i = 0; i < 28; i++) { const t = (i / 28) * TAU; q.beginPath(); q.moveTo(a / 2, b * 0.6); q.lineTo(a / 2 + Math.cos(t) * a, b * 0.6 + Math.sin(t) * a); q.stroke(); }
      q.fillStyle = 'rgba(255,255,255,.85)'; q.beginPath(); q.ellipse(a / 2, b * 0.86, a * 0.05, b * 0.22, 0, 0, TAU); q.fill(); q.beginPath(); q.arc(a / 2, b * 0.6, b * 0.06, 0, TAU); q.fill();
    } }), w, h, { roughness: 0.9 });
    g.position.set(w1.x + w1.n[0] * 0.14, groundAt(w1.x, w1.z) + love.height * 0.2 + h / 2, w1.z + w1.n[1] * 0.14); g.rotation.y = Math.atan2(w1.n[0], w1.n[1]); return g; });
  }
  const mill = byId('way_125474054');
  if (mill) { // rooftop lettering on the old grain elevator, legible across Southeast Minneapolis
    add(mill.center[0], mill.center[1], 60, () => {
    const both = new THREE.Group(), zs = mill.footprint.map((q) => q[1]), x = mill.center[0], w = 62, h = 7, y = groundAt(x, mill.center[1]) + mill.bodyHeight - 5.5; // the long sides face north and south
    const sign = panel(textPlate(['UNITED CRUSHERS'], w, h, { px: 33, fg: '#f1efe6', font: '"Arial Black", Impact, sans-serif', weight: 900, pad: 0.04 }), w, h, { roughness: 0.95 });
    for (const s of [1, -1]) { const q = sign.clone(), z = s > 0 ? Math.max(...zs) + 0.9 : Math.min(...zs) - 0.9; q.position.set(x, y, z); q.rotation.y = s > 0 ? 0 : Math.PI; both.add(q); }
    return both; });
  }
  { // What Will Sustain Us? beside West River Parkway
    add(-309.8, 692.2, 7, () => { const x = -309.8, z = 692.2, y = groundAt(x, z), g = new THREE.Group(), k = new Kit(); k.add(finish('concrete', 0xb3b0a8, 0.92), slab(6.2, 3.1, 0.3, 0.02), at(0, -0.6, 0)).meshes(g);
    const m = panel(textPlate([['', 1.4], ['WHAT WILL', 1], ['SUSTAIN US?', 1.2], ['', 1.2]], 6, 2.4, { px: 170, fg: '#fff8e4', font: 'Helvetica, Arial, sans-serif', draw(q, a, b) { q.fillStyle = '#1f6f78'; q.fillRect(0, 0, a, b); const C = ['#e8a33d', '#d9573b', '#7fb069', '#f4e285', '#2d4f7c', '#b86b9b']; for (let i = 0; i < 30; i++) { q.fillStyle = C[i % 6]; q.save(); q.translate((i * 137) % a, ((i * 71) % 100) / 100 * b); q.rotate(i); q.beginPath(); q.ellipse(0, 0, 54, 18, 0, 0, TAU); q.fill(); q.restore(); } q.fillStyle = 'rgba(20,50,60,.55)'; q.fillRect(a * 0.12, b * 0.26, a * 0.76, b * 0.5); } }), 6, 2.4, { roughness: 0.9 });
    m.position.set(0, 1.25, 0.155); g.add(m); g.position.set(x, y, z); g.rotation.y = -1.2; return g; });
  }
  { // Stone garden mapped as an artwork north of Tate
    add(-120.3, -78.4, 7, () => { const g = new THREE.Group(), k = new Kit(), s = finish('stone', 0x8d877c, 0.92), x = -120.3, z = -78.4;
    for (let i = 0; i < 9; i++) { const u = -2.2 + (i % 3) * 2.2 + Math.sin(i * 5) * 0.4, v = -2.6 + Math.floor(i / 3) * 2.6 + Math.cos(i * 3) * 0.4; k.add(s, new THREE.IcosahedronGeometry(1, 3), at(u, groundAt(x + u, z + v) - groundAt(x, z) + 0.12, v, i * 1.3, 0, 0, V(0.75 + 0.2 * Math.sin(i), 0.34 + 0.14 * Math.cos(i * 2), 0.58))); }
    k.meshes(g); g.position.set(x, groundAt(x, z), z); return g; });
  }
  return out;
}

function shelterModel(L, W, bench, h) {
  const n = new Model(), F = 0x2b2f31, glass = [];
  for (const x of [-L / 2, L / 2]) for (const z of [-W / 2, W / 2]) n.add(slab(0.09, h, 0.09, 0.008), at(x, 0, z), F, metal);
  n.add(slab(L + 0.5, 0.10, W + 0.6, 0.03), at(0, h, 0), F, metal).add(slab(L + 0.1, 0.02, 0.10, 0.004), at(0, h - 0.03, 0), 0xf4f1e6, { r: 0.4, glow: 1.2 });
  const wall = (x, z, w, r) => { n.add(slab(w, 0.05, 0.05, 0.006), at(x, 0.18, z, r), F, metal).add(slab(w, 0.05, 0.05, 0.006), at(x, 2.25, z, r), F, metal); const q = Math.max(1, Math.round(w / 1.3)); for (let i = 1; i < q; i++) n.add(slab(0.04, 2.1, 0.04, 0.005), at(x, 0.18, z, r).multiply(at(-w / 2 + (i * w) / q, 0, 0)), F, metal); glass.push([x, z, w, r]); };
  wall(0, -W / 2, L, 0); wall(-L / 2, 0, W, Math.PI / 2); wall(L / 2, 0, W, Math.PI / 2);
  for (let i = 1; i < Math.round(L / 3.5); i++) for (const z of W > 4 ? [-W / 2, W / 2] : [-W / 2]) n.add(slab(0.09, h, 0.09, 0.008), at(-L / 2 + (i * L) / Math.round(L / 3.5), 0, z), F, metal);
  n.add(slab(L + 0.5, 0.24, 0.04, 0.006), at(0, h - 0.1, W / 2 + 0.3), 0x0b3f7d, paint); // Metro Transit fascia and T sign at one end
  n.add(slab(0.5, 0.7, 0.03, 0.006), at(L / 2 - 0.1, h - 0.95, W / 2 + 0.02), 0xb9bdbf, metal); for (const s of [1, -1]) n.add(face('bus', 0.46, 0.66), at(L / 2 - 0.1, h - 0.6, W / 2 + 0.02 + s * 0.017, s > 0 ? 0 : Math.PI), 0xffffff, sign);
  n.add(face('route', 0.5, 0.75), at(-L / 2 + 0.6, 1.45, -W / 2 + 0.035), 0xffffff, sign);
  if (bench) n.add(slab(L * 0.6, 0.05, 0.38, 0.012), at(-L * 0.1, 0.44, -W / 2 + 0.28), 0x8d9294, metal); if (bench) for (const s of [-1, 1]) n.add(slab(0.06, 0.44, 0.3, 0.006), at(-L * 0.1 + s * L * 0.24, 0, -W / 2 + 0.28), F, metal);
  return { model: n.sized(2.6), glass };
}

// --------------------------------------------------------------------------- assembly

const PLACES = await fetch('./props.json').then((r) => r.json());

export function createProps(data) {
  const group = new THREE.Group(), glows = []; let first = true;
  group.name = 'mod-props'; group.matrixWorldAutoUpdate = false; // nothing here moves
  const scatter = new Scatter(signSheet()), furniture = furnish(group, PLACES, scatter);
  const wall = { x: 0, z: -11, reach: 80, build: () => wallOfDiscovery((f) => { glows.push(f); f(night.value); }) };
  const statues = createStatues(scatter, PLACES.extras ?? {}, [wall, ...murals(data)]);
  scatter.bake(); group.add(statues.group, scatter.group);
  return {
    group,
    setNight(n) { night.value = n; for (const f of glows) f(n); furniture.setNight(n); statues.setNight(n); },
    update(view) {
      const a = scatter.update(view), b = statues.update(view), c = first; first = false;
      furniture.update(view);
      return a || b || c;
    }
  };
}

const BIKE_COLOURS = [0x8e1f24, 0x1f4d86, 0x1d1f22, 0x5f7f3a, 0xb9bcbe].map((c) => new THREE.Color(c).toArray());

function furnish(group, d, scatter) {
  const stand = (x, z, yaw = 0, extra = {}) => ({ p: V(x, topFloorAt(x, z) - 0.01, z), yaw, ...extra });
  const herd = (make, items, options) => scatter.add(make, items, options);

  const lamps = d.lamps.map(([x, z, kind, yaw, H]) => {
    const measured = H !== 4.6 && H !== 9.4, y = measured && topFloorAt(x, z) - groundAt(x, z) > 2.5 ? groundAt(x, z) : topFloorAt(x, z), k = H / (kind ? 9.45 : 4.6);
    return { p: V(x, y - 0.01, z), yaw, kind, H, s: V(kind ? 1 : 1, k, kind ? 1 : 1) };
  });
  herd(lantern, lamps.filter((l) => !l.kind), { reach: 330 }); herd(cobra, lamps.filter((l) => l.kind), { reach: 420, near: 30 });

  // Signals
  const poles = d.signals.map(([x, z, yaw, arm, junction, phase]) => stand(x, z, yaw, { arm, junction, phase }));
  const heads = []; for (const p of poles) if (p.arm) for (const f of p.arm > 7 ? [0.55, 0.96] : [0.94]) { const q = p.p.clone(); q.x -= Math.cos(p.yaw) * p.arm * f; q.z += Math.sin(p.yaw) * p.arm * f; heads.push({ ...p, p: q, s: undefined }); }
  herd(signalPole, poles, { reach: 260 }); herd(signalArm, poles.filter((p) => p.arm).map((p) => ({ ...p, s: V(p.arm, 1, 1) })), { reach: 260 }); herd(signalHead, heads, { reach: 260 });
  const lens = new THREE.InstancedMesh(new THREE.CircleGeometry(0.105, 18), new THREE.MeshBasicMaterial({ color: 0xffffff }), poles.length * 4 + heads.length * 3);
  lens.boundingSphere = new THREE.Sphere(); lens.count = 0; group.add(lens);
  const hand = new THREE.Color(), RED = [2.6, 0.10, 0.05], AMBER = [2.6, 1.15, 0.08], GREEN = [0.10, 2.2, 1.15], WHITE = [1.8, 1.9, 2.0], ORANGE = [2.6, 0.75, 0.08], OFF = [0.012, 0.010, 0.010];
  let lit = [], clock = -1;
  const lamp3 = (p, x, y, z, i, ped) => ({ m: new THREE.Matrix4().multiplyMatrices(new THREE.Matrix4().compose(p.p, new THREE.Quaternion().setFromAxisAngle(UP, p.yaw), ONE), at(x, y, z, 0, 0, 0, ped ? 1.25 : 1)), p, i, ped });
  const lenses = [...poles.flatMap((p) => [0, 1, 2].map((i) => lamp3(p, 0.30, 2.93 + i * 0.32, 0.128, i)).concat(lamp3(p, -0.32, 2.66, 0.092, 0, true))), ...heads.flatMap((p) => [0, 1, 2].map((i) => lamp3(p, 0, 5.51 + i * 0.335, 0.128, i)))];
  const state = (p, t) => { const u = (t + p.junction * 11 + p.phase * 30) % 60; return u < 25 ? 0 : u < 28.5 ? 1 : 2; }; // green, yellow, red from the bottom lens up
  const signalsTick = (now) => {
    const t = Math.floor(now / 500) / 2; if (t === clock || !lens.count) return; clock = t; const k = 0.55 + 0.45 * (1 - night.value) ;
    lit.forEach((l, i) => { const s = state(l.p, t), c = l.ped ? (s === 0 ? ((t + l.p.junction * 11 + l.p.phase * 30) % 60 < 14 ? WHITE : t % 1 ? ORANGE : OFF) : ORANGE) : l.i === s ? [GREEN, AMBER, RED][s] : OFF; lens.setColorAt(i, hand.setRGB(c[0] * k, c[1] * k, c[2] * k)); });
    if (lens.instanceColor) lens.instanceColor.needsUpdate = true;
  };

  // Signs
  herd(stopSign, d.stops.map(([x, z, r]) => stand(x, z, r)), { reach: 130 });
  ['noPark', 'twoHour', 'noStop'].forEach((name, i) => herd(() => parkingSign(name), d.parking.filter((p) => p[3] === i).map(([x, z, r]) => stand(x, z, r)), { reach: 85 }));
  const names = d.names.map(([x, z, a, ra, b, rb]) => stand(x, z, ra, { a, b, ra, rb }));
  herd(nameSign, names, { reach: 110 }); herd(crossBlade, names.map((n) => ({ ...n, yaw: n.rb })), { reach: 110 });
  const blades = names.flatMap((n) => [[n.a, n.ra, 2.90], [n.b, n.rb, 3.16]].flatMap(([text, r, y]) => [0, Math.PI].map((s) => ({ text, yaw: r + s, p: n.p.clone().add(V(Math.sin(r + s) * 0.006, y, Math.cos(r + s) * 0.006)), w: 0.855, h: 0.195 }))));
  const pools = [new Lettering(group, blades, 16, 512, 112, 48, (g, w, h, l) => { g.fillStyle = '#0f5a36'; g.fillRect(0, 0, w, h); g.strokeStyle = '#e8eee9'; g.lineWidth = 5; g.strokeRect(6, 6, w - 12, h - 12); g.fillStyle = '#fff'; fit(g, l.text, w / 2, h / 2 + 3, 74, w - 50, '700 $px "Highway Gothic", "Arial Narrow", Arial, sans-serif'); })];

  // Buses
  const buses = d.busStops.map(([x, z, r, name, ref, routes]) => stand(x, z, r, { name, ref, routes }));
  herd(busSign, buses, { reach: 120 });
  pools.push(new Lettering(group, buses.filter((b) => b.routes || b.name).flatMap((b) => [0, Math.PI].map((s) => ({ ...b, yaw: b.yaw + s, p: b.p.clone().add(V(Math.sin(b.yaw) * 0.04 + Math.sin(b.yaw + s) * 0.008, 1.98, Math.cos(b.yaw) * 0.04 + Math.cos(b.yaw + s) * 0.008)), w: 0.45, h: 0.3 }))), 6, 384, 256, 45, (g, w, h, l) => { // the routes that really stop here
    g.fillStyle = '#f5f6f6'; g.fillRect(0, 0, w, h); g.fillStyle = '#0d4f9e'; const r = (l.routes || '').split(' ').filter(Boolean).slice(0, 8), k = Math.max(1, Math.min(4, r.length)), F = '700 $px Arial, sans-serif';
    r.forEach((t, i) => { const x = 14 + (i % 4) * ((w - 28) / k), y = 16 + Math.floor(i / 4) * 80; g.fillStyle = '#0d4f9e'; g.fillRect(x + 3, y, (w - 28) / k - 6, 72); g.fillStyle = '#fff'; fit(g, t, x + (w - 28) / k / 2, y + 38, 54, (w - 28) / k - 16, F); });
    g.fillStyle = '#222'; fit(g, l.name, w / 2, h - 52, 30, w - 24, '400 $px Arial, sans-serif'); fit(g, l.ref ? `Stop ${l.ref}` : '', w / 2, h - 20, 24, w - 24, '400 $px Arial, sans-serif');
  }));
  const pane = new THREE.MeshStandardMaterial({ color: 0xbfd0d4, roughness: 0.05, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
  const panes = [];
  for (const [x, z, r, L, W, bench, h] of d.shelters) {
    const p = V(x, topFloorAt(x, z), z), k = { position: [], normal: [], index: [] }; let glass;
    herd(() => { const s = shelterModel(L, W, bench, h); glass = s.glass; return s.model; }, [{ p, yaw: r }], { reach: 260, height: h, minPx: 1.2 * h });
    for (const [gx, gz, w, gr] of glass) { // the glass of one shelter in one mesh
      const n = k.position.length / 3, c = Math.cos(gr), s = Math.sin(gr);
      for (const [u, v] of [[-1, 0.24], [1, 0.24], [1, 2.24], [-1, 2.24]]) { k.position.push(gx + (c * u * w) / 2, v, gz - (s * u * w) / 2); k.normal.push(s, 0, c); }
      k.index.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(k.position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(k.normal, 3)); g.setIndex(k.index);
    const q = new THREE.Mesh(g, pane); q.position.copy(p); q.rotation.y = r; q.updateMatrixWorld(true); group.add(q); panes.push(q);
  }

  // Seats, racks and small things
  herd(benchWood, d.benches.filter((b) => !b[3]).map(([x, z, r]) => stand(x, z, r)), { reach: 120 }); herd(benchStone, d.benches.filter((b) => b[3]).map(([x, z, r]) => stand(x, z, r)), { reach: 120 });
  const hoops = [], bikes = [];
  for (const [x, z, r, n, load] of d.racks) for (let i = 0; i < n; i++) {
    const o = (i - (n - 1) / 2) * 0.92, px = x + Math.cos(r) * o, pz = z - Math.sin(r) * o; hoops.push(stand(px, pz, r));
    if (+load[i]) { const side = (i * 7 + n) % 2 ? 0.11 : -0.11; bikes.push(stand(px + Math.cos(r) * side, pz - Math.sin(r) * side, r + ((i * 5) % 2 ? Math.PI : 0) + 0.05 * Math.sin(i * 9), { tint: BIKE_COLOURS[+load[i] - 1], s: V(1, 0.94 + 0.08 * ((i * 3) % 4) / 3, 1) })); }
  }
  herd(hoop, hoops, { reach: 95, minPx: 9 }); herd(bicycle, bikes, { reach: 95, tint: true, minPx: 9 });
  const plain = (list) => list.map(([x, z, r]) => stand(x, z, r || 0));
  herd(bins, plain(d.bins), { reach: 100 }); herd(hydrant, plain(d.hydrants), { reach: 100, minPx: 7 }); herd(mailbox, plain(d.mail), { reach: 100 }); herd(bollard, plain(d.bollards), { reach: 90, minPx: 7 });
  herd(cabinet, plain(d.cabinets), { reach: 120 }); herd(newsBoxes, plain(d.boxes), { reach: 90 }); herd(phone, plain(d.phones), { reach: 180 }); herd(kiosk, plain(d.kiosks), { reach: 160 });
  for (const k of [0, 1, 2]) herd(() => monument(k), d.monuments.filter((m) => m[3] === k).map(([x, z, r]) => stand(x, z, r)), { reach: 150 });
  [0xf0ead6, 0xa8202c, 0x6a0f22, null, 0x6a0f22].forEach((c, k) => herd(() => umbrella(c), d.tables.filter((t) => t[2] === k).map(([x, z]) => stand(x, z, x)), { reach: 150 }));
  herd(banner, d.banners.map(([x, z, r, H, street]) => { const s = stand(x, z, r); s.p.y += H * (street ? 0.62 : 0.72); return s; }), { reach: 170 });
  herd(gate, plain(d.gates), { reach: 120 });

  // Building name signs
  const halls = d.halls.map(([x, z, r, name, address]) => stand(x, z, r, { name, address })); herd(hallSign, halls, { reach: 170 });
  pools.push(new Lettering(group, halls.flatMap((h) => [0, Math.PI].map((s) => ({ ...h, yaw: h.yaw + s, p: h.p.clone().add(V(Math.sin(h.yaw + s) * 0.0665, 0.70, Math.cos(h.yaw + s) * 0.0665)), w: 1.88, h: 0.66 }))), 8, 1024, 360, 85, (g, w, h, l) => {
    g.fillStyle = '#6a0f22'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffcc33'; blockM(g, 44, h * 0.30, 132, 104); g.fillStyle = '#fbf6ea';
    const words = l.name.split(' '); let a = l.name, b = ''; if (l.name.length > 20) { let i = 1; while (i < words.length - 1 && words.slice(0, i + 1).join(' ').length <= l.name.length / 2 + 3) i++; a = words.slice(0, i).join(' '); b = words.slice(i).join(' '); }
    const F = '600 $px Georgia, "Times New Roman", serif'; if (b) { fit(g, a, 220, h * 0.27, 84, w - 260, F, 'left'); fit(g, b, 220, h * 0.53, 84, w - 260, F, 'left'); } else fit(g, a, 220, h * 0.42, 100, w - 260, F, 'left');
    g.fillStyle = '#e9d9b0'; fit(g, l.address || 'University of Minnesota', 220, h * 0.80, 40, w - 260, '400 $px Helvetica, Arial, sans-serif', 'left');
  }));

  // Flags
  const flags = [], cloth = new THREE.PlaneGeometry(1, 1, 18, 5).translate(0.5, -0.5, 0);
  for (const [x, z, kind, roof, pow, top] of d.flags) {
    const base = roof ? top - 7 : topFloorAt(x, z), H = roof ? 7 : top - base > 5 && top - base < 24 ? top - base : 10, w = roof ? 2.3 : 2.7, p = V(x, base, z);
    herd(() => new Model().add(cyl(0.075, H, 10, 0.04), null, 0xc9ccce, { r: 0.3, m: 0.8 }).add(ball(0.10), at(0, H + 0.05, 0), 0xd9a520, { r: 0.25, m: 1 }).add(cyl(0.2, 0.08, 14), null, 0x8d9193, metal), [{ p, yaw: -0.5 }], { height: H, reach: 600, minPx: 0.8 * H });
    const hang = (cell, y) => flags.push({ p, cell, m: at(x, base, z, -0.5).multiply(at(0.05, y, 0, 0, 0, 0, V(w, w * 0.6, 1))) }); hang(kind, H - 0.12); if (pow) hang(4, H - 0.4 - w * 0.6);
  }
  const flying = new THREE.InstancedMesh(cloth, flagMaterial(), flags.length), cells = new THREE.InstancedBufferAttribute(new Float32Array(flags.length), 1);
  cloth.setAttribute('cell', cells); flying.castShadow = true; flying.frustumCulled = false; flying.count = 0; group.add(flying);

  // Lamplight comes from lamplight.js; here is only the halo around each globe.
  const soft = (stops) => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64); for (const [t, a] of stops) r.addColorStop(t, `rgba(255,255,255,${a})`); g.fillStyle = r; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c); };
  const halo = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(lamps.length * 3), 3)), new THREE.PointsMaterial({ map: soft([[0, 0.9], [0.12, 0.35], [0.4, 0.07], [1, 0]]), color: 0xffd6a0, size: 2.6, sizeAttenuation: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.frustumCulled = false; group.add(halo);
  for (const l of lamps) l.glow = l.kind ? V(l.p.x + Math.sin(l.yaw) * 2.2, l.p.y + l.H - 0.12, l.p.z + Math.cos(l.yaw) * 2.2) : V(l.p.x, l.p.y + l.H * 0.9, l.p.z);
  addLamps([...lamps.map((l) => [l.glow.x, l.glow.y, l.glow.z, l.kind ? LAMP.street : LAMP.lantern, 1]), ...d.shelters.map(([x, z, , , , , h]) => [x, topFloorAt(x, z) + h - 0.2, z, LAMP.shop, 1.3])]);
  const lights = (view, radius) => {
    halo.visible = night.value > 0.02; if (!halo.visible) return;
    const reach = view.mode === 'walk' ? 240 : radius, at = halo.geometry.attributes.position; let n = 0;
    for (const l of lamps) if (Math.hypot(l.p.x - view.eye.x, l.p.z - view.eye.z) < reach) at.setXYZ(n++, l.glow.x, l.glow.y, l.glow.z);
    at.needsUpdate = true; halo.geometry.setDrawRange(0, n);
  };

  let last = null, read = null;
  return {
    setNight(n) { halo.material.opacity = 0.55 * n; last = null; },
    update(view) {
      time.value = view.now / 1000; signalsTick(view.now); for (const p of pools) p.face(view);
      const { x, z } = view.eye, walk = view.mode === 'walk', to = (a) => Math.hypot(x - a.x, z - a.z), radius = (Math.max(window.innerWidth, window.innerHeight) / view.pxPerMetre) * 0.95 + 20;
      if (!read || read.walk !== walk || to(read) > (walk ? 1.5 : 24 / view.pxPerMetre) || (!walk && read.px !== view.pxPerMetre)) { read = { x, z, walk, px: view.pxPerMetre }; for (const p of pools) p.update(view, Math.min(radius, 200)); }
      if (last && last.walk === walk && last.level === quality.level && to(last) < (walk ? 7 : 24 / view.pxPerMetre) && Math.abs(view.pxPerMetre / last.px - 1) < 0.12) return;
      last = { x, z, walk, px: view.pxPerMetre, level: quality.level }; lights(view, Math.min(radius, 900));
      const within = (p, reach) => Math.hypot(p.x - x, p.z - z) < reach;
      const near = walk ? 200 * quality.reach : view.pxPerMetre > 1.6 ? radius : 0; lens.boundingSphere.makeEmpty();
      lit = lenses.filter((l) => within(l.p.p, near)); lens.count = lit.length; lens.visible = lit.length > 0; lit.forEach((l, i) => { lens.setMatrixAt(i, l.m); lens.boundingSphere.expandByPoint(l.p.p); }); lens.boundingSphere.radius += 12; lens.instanceMatrix.needsUpdate = true; clock = -1; signalsTick(view.now);
      for (const q of panes) q.visible = within(q.position, walk ? 260 * quality.reach : view.pxPerMetre > 1.2 ? radius : 0);
      let n = 0; for (const f of flags) if (within(f.p, walk ? 600 * quality.reach : view.pxPerMetre > 0.8 ? radius : 0)) { flying.setMatrixAt(n, f.m); cells.setX(n++, f.cell); }
      flying.count = n; flying.visible = n > 0; flying.instanceMatrix.needsUpdate = cells.needsUpdate = true;
    }
  };
}
