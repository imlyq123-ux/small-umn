import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { MAT, ROOM, styleRow, uniforms } from './facades.js';
import { quality } from './quality.js';

// Street-level detail for the commercial blocks: shop bays, signs, marquees, back-alley fittings and
// apartment balconies. Everything is drawn into the caller's Batch in a wall's own axes (t along the
// wall, y up, o outward); lettering goes to one shared sheet.

const NO_GROUND = -1e4;
const pick = (rand, list) => list[Math.floor(rand() * list.length) % list.length];
const dark = (hex, k) => `#${[1, 3, 5].map((i) => Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * k))).toString(16).padStart(2, '0')).join('')}`;

// ----------------------------------------------------------------------------- lettering

const SERIF = 'Georgia, "Times New Roman", "Liberation Serif", serif', SANS = 'Helvetica, Arial, "Liberation Sans", sans-serif';
const SLAB = '"Rockwell", "Roboto Slab", Georgia, serif', NARROW = '"Arial Narrow", "Liberation Sans Narrow", "Roboto Condensed", Arial, sans-serif';
const FONTS = [`700 100px ${SANS}`, `700 100px ${SERIF}`, `italic 700 100px ${SERIF}`, `800 100px ${NARROW}`, `600 100px ${SANS}`, `700 100px ${SLAB}`];

/** All lettering, posters and neon on one canvas texture and in one mesh. Painted and packed in build(). */
const SHEET = 4096, FULL = 80; // pixels per metre at which landmark names are painted
export class SignSheet {
  constructor() {
    this.c = document.createElement('canvas').getContext('2d'); // only to measure text
    this.cells = new Map();
    this.fronts = [];
    this.v = { position: [], normal: [], finish: [], cell: [] };
  }

  /** A picture of w × h pixels, painted once for all signs that share its key. */
  cell(key, w, h, paint) {
    if (!this.v) return null; // details drawn later: their signs are already there
    if (!this.cells.has(key)) this.cells.set(key, { w: Math.ceil(w), h: Math.ceil(h), paint, x: 0, y: 0 });
    return this.cells.get(key);
  }

  /** A line of lettering for a face `aspect` times as wide as it is high. */
  text(label, aspect, { fg = '#f2ede0', bg = null, font = FONTS[0], edge = null, fill = 0.82, stack = false } = {}) {
    const h = stack ? 320 : 72, w = Math.max(24, Math.min(760, Math.round(h * aspect)));
    return this.cell([label, w, fg, bg, font, edge, stack].join('|'), w, h, (c) => {
      if (bg) { c.fillStyle = bg; c.fillRect(0, 0, w, h); }
      if (edge) { c.strokeStyle = edge; c.lineWidth = 5; c.strokeRect(6, 6, w - 12, h - 12); }
      c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = fg;
      if (stack) {
        const step = (h * 0.92) / label.length, k = Math.min(step / 82, (w * 0.8) / 76);
        [...label].forEach((ch, i) => { c.save(); c.translate(w / 2, h * 0.04 + step * (i + 0.5)); c.scale(k, k); c.fillText(ch, 0, 4); c.restore(); });
        return;
      }
      // Two lines when the name is long for its board.
      let lines = [label];
      const words = label.split(' ');
      const fit = (list) => Math.min((w * 0.9) / Math.max(...list.map((l) => c.measureText(l).width)), (h * fill) / (list.length * 92));
      if (words.length > 1) {
        let best = null;
        for (let i = 1; i < words.length; i++) { const l = [words.slice(0, i).join(' '), words.slice(i).join(' ')]; if (!best || fit(l) > fit(best)) best = l; }
        if (fit(best) > fit(lines) * 1.12) lines = best;
      }
      const k = fit(lines);
      c.translate(w / 2, h / 2); c.scale(k, k);
      lines.forEach((l, i) => c.fillText(l, 0, (i - (lines.length - 1) / 2) * 96 + 5));
    });
  }

  /** Quad on a wall frame, read from outside. `glow` is how brightly it is lit from within at night. */
  put(batch, f, t0, t1, y0, y1, o, uv, glow = 0, tilt = 0) {
    if (!uv) return;
    // Seen from outside, text runs against the wall's own direction.
    this.quad(batch.y, [f.at(t1, y0, o + tilt), f.at(t0, y0, o + tilt), f.at(t0, y1, o), f.at(t1, y1, o)], [f.n[0], 0, f.n[1]], uv, glow);
  }

  quad(y, p, n, cell, glow, roughness = 0.55, metalness = 0) {
    if (!cell || !this.v) return;
    const { v } = this;
    for (const q of p) { v.position.push(q[0], q[1] + y, q[2]); v.normal.push(...n); v.finish.push(glow, roughness, metalness); }
    v.cell.push(cell);
  }

  /** Letters cut into or fixed to a wall: `lines` as wide as `width` metres, centred at scene height y. */
  letters(f, t, y, o, width, lines, { color, font, lead, middle = 0.5, bleed = 1, roughness, metalness = 0 }) {
    this.c.font = font;
    const wide = Math.max(...lines.map((l) => this.c.measureText(l).width)) * bleed, w = Math.min(2040, wide * 3, width * FULL), k = w / wide, h = 100 * lead * k * lines.length;
    const cell = this.cell(`letters${lines.join('/')}${width}${color}`, w, h, (c) => {
      c.font = font; c.scale(k, k); c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle';
      lines.forEach((l, i) => c.fillText(l, wide / 2, 100 * lead * (i + middle)));
    });
    const p = f.at(t, y, o), dx = (f.n[1] * width) / 2, dz = (-f.n[0] * width) / 2, up = (width * h) / w / 2;
    this.quad(0, [[p[0] - dx, p[1] - up, p[2] - dz], [p[0] + dx, p[1] - up, p[2] + dz], [p[0] + dx, p[1] + up, p[2] + dz], [p[0] - dx, p[1] + up, p[2] - dz]], [f.n[0], 0, f.n[1]], cell, 0, roughness, metalness);
  }

  build(group) {
    const { v } = this;
    this.v = null;
    if (!v.cell.length) return;
    // Rows of pictures of like height leave little room between them.
    const cells = [...this.cells.values()].sort((a, b) => b.h - a.h || b.w - a.w), k = quality.detail < 1 ? 0.5 : 1;
const rows = [];
    let used = 2;
    for (const cell of cells) {
      let row = rows.find((q) => q.x + cell.w + 4 <= SHEET);
      if (!row) { rows.push(row = { x: 0, y: used }); used += cell.h + 4; }
      cell.x = row.x + 2; cell.y = row.y; row.x += cell.w + 4;
    }
    const high = Math.ceil(used / 8) * 8, sheet = Object.assign(document.createElement('canvas'), { width: SHEET * k, height: high * k }), c = sheet.getContext('2d');
    for (const { x, y, w, h, paint } of cells) {
      c.save(); c.scale(k, k);
      c.beginPath(); c.rect(x, y, w, h); c.clip();
      c.translate(x, y); paint(c, w, h);
      c.restore();
    }
    this.cells.clear();
    const uv = [], index = [];
    v.cell.forEach(({ x, y, w, h }, i) => {
      const u0 = (x + 0.5) / SHEET, u1 = (x + w - 0.5) / SHEET, v0 = 1 - (y + h - 0.5) / high, v1 = 1 - (y + 0.5) / high;
      uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const g = new THREE.BufferGeometry();
    for (const [name, list, size] of [['position', v.position, 3], ['normal', v.normal, 3], ['uv', uv, 2], ['aFinish', v.finish, 3]]) g.setAttribute(name, new THREE.Float32BufferAttribute(list, size));
    g.setIndex(index);
    const map = new THREE.CanvasTexture(sheet);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    map.onUpdate = () => { sheet.width = sheet.height = 1; }; // the graphics card has it now
    const mat = new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uNight = uniforms.uNight;
      s.vertexShader = `attribute vec3 aFinish; varying vec3 vFinish;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinish = aFinish;');
      s.fragmentShader = `uniform float uNight; varying vec3 vFinish;\n${s.fragmentShader}`
        .replace('#include <map_fragment>', '#include <map_fragment>\nif (diffuseColor.a < 0.004) discard;')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.y;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.z;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vFinish.x * (0.12 + 0.3 * uNight);');
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    group.add(mesh);
  }
}

const poster = (signs, i) => signs.cell(`poster${i}`, 96, 128, (c, w, h) => {
  const hue = (i * 67) % 360, tones = [`hsl(${hue} 45% 32%)`, `hsl(${(hue + 40) % 360} 40% 60%)`, '#e6dfcf', '#22211f'];
  c.fillStyle = i % 3 ? '#e9e3d5' : tones[0]; c.fillRect(0, 0, w, h);
  c.fillStyle = tones[i % 2]; c.beginPath();
  if (i % 4 === 0) c.arc(48, 52, 26, 0, 7); else if (i % 4 === 1) c.rect(10, 12, 76, 56); else if (i % 4 === 2) { c.moveTo(12, 80); c.lineTo(50, 14); c.lineTo(84, 80); } else c.ellipse(48, 48, 36, 20, 0.5, 0, 7);
  c.fill();
  c.fillStyle = i % 3 ? tones[3] : tones[2]; c.textAlign = 'center'; c.font = `800 15px ${NARROW}`;
  c.fillText(['LIVE MUSIC', 'NOW HIRING', 'OPEN MIC', 'LUNCH SPECIAL', 'GO GOPHERS', 'STUDENT DEAL', 'BOOK FAIR', 'HAPPY HOUR', 'ART CRAWL', 'TRIVIA NIGHT'][i % 10], 48, 94);
  c.font = `600 8px ${SANS}`; for (let k = 0; k < 3; k++) c.fillRect(20 + k * 4, 102 + k * 7, 56 - k * 8, 2);
});
const neon = (signs, label, colour) => signs.cell(`neon${label}${colour}`, 150, 60, (c, w, h) => {
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `700 40px ${SANS}`; c.lineJoin = 'round';
  c.strokeStyle = colour; c.lineWidth = 3; c.shadowColor = colour; c.shadowBlur = 10;
  c.strokeText(label, w / 2, h / 2 + 2); c.beginPath(); c.ellipse(w / 2, h / 2, w / 2 - 8, h / 2 - 6, 0, 0, 7); c.stroke();
});
const menuBoard = (signs, i) => signs.cell(`menu${i}`, 80, 128, (c, w, h) => {
  c.fillStyle = i % 2 ? '#22231f' : '#efe9da'; c.fillRect(0, 0, w, h); c.fillStyle = i % 2 ? '#e9e4d2' : '#2a2723';
  c.textAlign = 'center'; c.font = `700 16px ${SERIF}`; c.fillText(['Menu', 'Specials', 'Hours', 'Today'][i % 4], 40, 22);
  for (let k = 0; k < 11; k++) { c.fillRect(10, 34 + k * 8, 30 + ((k * 13 + i * 5) % 14), 2); c.fillRect(60, 34 + k * 8, 10, 2); }
});

// ----------------------------------------------------------------------------- shop bays

const LOOK = {
  cafe: { room: ROOM.cafe, tones: [['#23352c', '#e9dfc4'], ['#3a231b', '#eadbb9'], ['#1f1f21', '#e8e4da'], ['#6e2a20', '#f0e4c8'], ['#233349', '#eee6d2'], ['#d9d0bb', '#3a2a20']] },
  fastfood: { room: ROOM.fastfood, tones: [['#7a1f1a', '#f6efe0'], ['#1f4a37', '#f3efe2'], ['#2a2a2c', '#f0c64a'], ['#e6e1d4', '#8c211b'], ['#b4541e', '#fbf3e2']] },
  bar: { room: ROOM.bar, tones: [['#17231d', '#d9b45c'], ['#221a17', '#d8b26a'], ['#2f1414', '#e6d2a0'], ['#1b2230', '#d9cfae']] },
  grocery: { room: ROOM.grocery, tones: [['#22422f', '#f4eeda'], ['#9a2a20', '#fbf4e4'], ['#24406b', '#f4f0e4'], ['#e4dfd1', '#24406b']] },
  clothes: { room: ROOM.clothes, tones: [['#5c1723', '#f0c44e'], ['#e6e0d2', '#2a2624'], ['#26282c', '#ece6d8'], ['#3b3350', '#e9e2d2']] },
  bookshop: { room: ROOM.bookshop, tones: [['#263f33', '#e6d9b0'], ['#40281c', '#e9dcb8'], ['#1f2c44', '#e6dcc0']] },
  salon: { room: ROOM.salon, tones: [['#202022', '#e6e2da'], ['#e8e3d8', '#4c3440'], ['#38524f', '#f0ead9']] },
  lobby: { room: ROOM.lobby, tones: [['#2f3a44', '#eae6da'], ['#e3ded1', '#2c3a48'], ['#36423a', '#ece6d4'], ['#4a4038', '#ece4d0']] },
  office: { room: ROOM.office0, tones: [['#3a3f42', '#eae6da'], ['#e3ded1', '#2c3a48']] },
  study: { room: ROOM.office1, tones: [['#4a4038', '#ece4d0'], ['#2f3a44', '#eae6da']] },
  vacant: { room: ROOM.hall, tones: [['#4c4a46', '#d8d2c4']] }
};

/** Glass showing a room; t runs across the bay [u0, u1] so all panes of a shop share one interior. */
function vitrine(batch, f, bay, t0, t1, y0, y1, o, cols, frame, spec) {
  const w = bay.u1 - bay.u0, a = f.at(t0, 0, o), b = f.at(t1, 0, o), L = t1 - t0;
  const row = styleRow({ ...spec, frame }, { w: 99, h: 99, sill: 0, depth: 0.015, frame: 0, cols, rows: 1, bar: cols > 1 ? 0.05 : 0, sillH: 0, blinds: bay.shut ?? 0, curtains: 0, lit: bay.vacant ? 0.15 : 1, room: [bay.room, 1] });
  const high = Math.max(3, bay.top - bay.floor + 0.35);
  batch.wallQuad([a[0], a[2]], [b[0], b[2]], y0, y1, f.n, t0 - bay.u0, t1 - bay.u0, [w, high, 0, high], [NO_GROUND, 0, L, bay.seed], row, bay.floor);
}

function awning(batch, signs, f, t0, t1, y, h, reach, col, stripe, label, fg, font) {
  const n = stripe ? Math.max(3, Math.round((t1 - t0) / 0.42)) : 1, out = [f.n[0], 0.8, f.n[1]], drop = 0.24;
  for (let i = 0; i < n; i++) {
    const a = t0 + ((t1 - t0) * i) / n, b = t0 + ((t1 - t0) * (i + 1)) / n, hex = stripe && i % 2 ? '#d9d2c0' : col;
    batch.quad(f.at(a, y + h, 0.03), f.at(b, y + h, 0.03), f.at(b, y, reach), f.at(a, y, reach), hex, MAT.fabric, out);
    batch.quad(f.at(a, y, reach), f.at(b, y, reach), f.at(b, y - drop, reach), f.at(a, y - drop, reach), hex, MAT.fabric, [f.n[0], 0, f.n[1]]);
  }
  for (const [t, s] of [[t0, -1], [t1, 1]]) {
    batch.tri(f.at(t, y + h, 0.03), f.at(t, y, reach), f.at(t, y, 0.03), col, MAT.fabric, [f.t[0] * s, 0, f.t[1] * s]);
    batch.quad(f.at(t, y, 0.03), f.at(t, y, reach), f.at(t, y - drop, reach), f.at(t, y - drop, 0.03), col, MAT.fabric, [f.t[0] * s, 0, f.t[1] * s]);
  }
  if (label) {
    const w = Math.min(t1 - t0 - 0.3, label.length * 0.13 + 0.4), c = (t0 + t1) / 2;
    signs.put(batch, f, c - w / 2, c + w / 2, y - drop + 0.03, y - 0.02, reach + 0.012, signs.text(label, w / (drop - 0.05), { fg, font }), 0.15);
  }
}

function lampHead(batch, f, t, y, o) { // gooseneck over a sign
  batch.slab(f, t - 0.015, t + 0.015, y, y + 0.03, 0, o, '#232323', MAT.paint);
  batch.slab(f, t - 0.015, t + 0.015, y - 0.12, y, o - 0.03, o, '#232323', MAT.paint);
  batch.slab(f, t - 0.13, t + 0.13, y - 0.2, y - 0.12, o - 0.16, o + 0.1, '#232323', MAT.paint);
  batch.slab(f, t - 0.09, t + 0.09, y - 0.215, y - 0.2, o - 0.12, o + 0.06, '#ffe2b0', MAT.lamp);
}

function bladeSign(batch, signs, f, t, y, w, h, bg, fg, label, font, glow, stack = false) {
  const o0 = 0.22, hw = 0.06;
  batch.slab(f, t - hw, t + hw, y, y + h, o0, o0 + w, bg, MAT.paint);
  batch.slab(f, t - 0.02, t + 0.02, y + h - 0.12, y + h - 0.08, 0, o0, '#222222', MAT.paint);
  batch.slab(f, t - 0.02, t + 0.02, y + 0.08, y + 0.12, 0, o0, '#222222', MAT.paint);
  const uv = signs.text(label, w / h, { fg, bg, font, edge: stack ? null : fg, stack });
  if (!uv) return;
  for (const s of [-1, 1]) {
    const at = (o, yy) => f.at(t + s * (hw + 0.012), yy, o), [oa, ob] = s > 0 ? [o0 + w, o0] : [o0, o0 + w];
    // Facing along +t, outward lies to the reader's left; facing -t, to the right.
    signs.quad(batch.y, [at(oa, y), at(ob, y), at(ob, y + h), at(oa, y + h)], [f.t[0] * s, 0, f.t[1] * s], uv, glow);
  }
}

function cafeTable(batch, f, t, o, y, col) {
  const p = f.at(t, y, o), ry = -Math.atan2(f.t[1], f.t[0]);
  batch.cylinder(p[0], y, p[2], 0.2, 0.2, 0.03, '#2a2a2a', 10, MAT.paint);
  batch.cylinder(p[0], y, p[2], 0.025, 0.025, 0.72, '#2a2a2a', 6, MAT.paint);
  batch.cylinder(p[0], y + 0.71, p[2], 0.33, 0.33, 0.025, '#55524c', 16, MAT.metal);
  for (const s of [-1, 1]) {
    const q = f.at(t + s * 0.62, y, o);
    for (const [dx, dz] of [[-0.17, -0.17], [0.17, -0.17], [0.17, 0.17], [-0.17, 0.17]]) batch.box(q[0] + dx, y, q[2] + dz, 0.02, 0.45, 0.02, '#2a2a2a', ry, MAT.paint);
    batch.box(q[0], y + 0.45, q[2], 0.4, 0.025, 0.4, col, ry, MAT.paint);
    const r = f.at(t + s * 0.81, y, o);
    batch.box(r[0], y + 0.62, r[2], 0.02, 0.26, 0.38, col, ry, MAT.paint);
  }
}

/** Spread the known shops of one wall over its bays, keeping their order along the street. */
function assign(L, shops) {
  const list = [...shops].sort((a, b) => a[1] - b[1]);
  let n = Math.max(1, Math.round(L / 7.2));
  if (list.length > n) n = Math.max(1, Math.min(list.length, Math.floor(L / 3)));
  const slots = Array(n).fill(null);
  list.slice(0, n).forEach((s, i, all) => {
    const want = Math.min(n - 1, Math.max(0, Math.floor((s[1] / L) * n)));
    let k = Math.max(want, slots.findLastIndex((q) => q) + 1);
    k = Math.min(k, n - (all.length - i));
    slots[k] = s;
  });
  return slots;
}

/**
 * Ground storey of a commercial street wall: 6-8 m bays, each with piers, bulkhead, glazing on a real
 * interior, a recessed door, sign and small furniture. f is the wall, y1 the top of the storey.
 */
export function shopfronts(batch, signs, f, y1, ctx, shops) {
  const { spec, rand } = ctx, { L } = f;
  const earth = (t) => { const p = f.at(t, 0, 0.6); return groundAt(p[0], p[2]) - batch.y; };
  const slots = assign(L, shops), n = slots.length, bw = L / n;
  const stone = spec.trim, stoneMat = spec.trimMat ?? MAT.smooth;
  let last = null;
  for (let i = 0; i < n; i++) {
    const u0 = i * bw, u1 = u0 + bw, g = [0.05, 0.5, 0.95].map((k) => earth(u0 + bw * k));
    const low = Math.min(...g) - 0.6, floor = Math.max(...g) + 0.05, top = y1;
    let shop = slots[i], joined = false;
    if (!shop && last && !last.joined && last.shop && rand() < 0.5) { shop = last.shop; joined = true; } // a shop two bays wide
    const kind = shop ? (LOOK[shop[3]] ? shop[3] : 'lobby') : !ctx.fronts?.some((e) => e.shops.length) && rand() < 0.2 ? 'vacant' : pick(rand, ['lobby', 'office', 'study']), look = LOOK[kind];
    const [bg, fg] = joined ? last.tones : pick(rand, look.tones), font = joined ? last.font : pick(rand, FONTS);
    const mode = joined ? last.mode : !shop ? pick(rand, ['none', 'none', 'awning']) : pick(rand, kind === 'fastfood' || kind === 'grocery' ? ['letters', 'box', 'band', 'awning'] : ['band', 'band', 'awning', 'letters', 'awning', 'box']);
    const label = shop?.[2] ?? '', frame = joined ? last.frame : pick(rand, ['#26241f', '#2c2a28', '#8a8d8e', dark(bg, 0.8), '#1f2a26', '#cfc9ba']);
    last = { shop: joined ? null : shop, joined, tones: [bg, fg], font, mode, frame };
    const pier = Math.min(0.34, bw * 0.08), room = top - floor;
    const wall = spec.wall, wm = spec.mat;
    if (room < 2.5) { // too steep for a shop: a solid base
      batch.slab(f, u0, u1, low, top, -0.3, 0, wall, wm);
      continue;
    }
    const signH = room > 3.5 ? 0.66 : 0.46, head = top - signH - 0.16, bulk = pick(rand, [0.45, 0.5, 0.18, 0.6]);
    const bay = { u0, u1, floor, top, room: look.room, seed: Math.floor(rand() * 255), vacant: kind === 'vacant', shut: kind === 'vacant' ? 1 : kind === 'office' || kind === 'study' ? 0.5 : 0 };
    const a = u0 + pier, b = u1 - pier, G = -0.16; // glass line
    // For lamps that light the pavement: middle of the glass, outward direction, width, warm or dark.
    if (!bay.vacant) { const p = f.at((u0 + u1) / 2, (floor + head) / 2 + batch.y, 0.1); signs.fronts.push({ position: p, normal: [f.n[0], f.n[1]], width: bw, kind }); }
    // Masonry frame.
    for (const [p, q] of [[u0, a], [b, u1]]) batch.slab(f, p, q, low, top, -0.35, 0, wall, wm);
    batch.slab(f, a, b, head, top, -0.35, 0, wall, wm);
    batch.slab(f, a, b, head - 0.05, head + 0.12, -0.2, 0.015, frame, MAT.paint);
    if (rand() < 0.5) for (const [p, q] of [[u0, a], [b, u1]]) batch.slab(f, p + 0.02, q - 0.02, low, floor + 0.55, 0, 0.05, stone, stoneMat);

    // Doorway: which part of the front is set back.
    const wide = kind === 'grocery' || kind === 'clothes' || kind === 'bar', dw = Math.min(wide ? 1.75 : 1.02, (b - a) * 0.5), deep = rand() < 0.75 ? 0.95 : 0.12;
    const doorway = !joined, side = rand(), dc = side < 0.4 ? a + dw / 2 + 0.35 : side < 0.75 ? b - dw / 2 - 0.35 : (a + b) / 2;
    const splay = deep > 0.5 ? 0.22 : 0, d0 = doorway ? Math.max(a + 0.05, dc - dw / 2 - splay) : b, d1 = doorway ? Math.min(b - 0.05, dc + dw / 2 + splay) : b;
    const transom = head - floor > 2.95 ? floor + 2.5 : head;
    const parts = doorway ? [[a, d0], [d1, b]] : [[a, b]];
    const base = pick(rand, [[frame, MAT.paint], [dark(bg, 0.9), MAT.paint], [wall, wm], ['#6f6a60', MAT.smooth], ['#3a3d3c', MAT.smooth]]);
    for (const [p, q] of parts) {
      if (q - p < 0.12) { batch.slab(f, p, q, low, head, -0.3, -0.05, frame, MAT.paint); continue; }
      const cols = Math.max(1, Math.round((q - p) / 1.5));
      batch.slab(f, p, q, low, floor + bulk, -0.32, -0.06, base[0], base[1]);
      batch.slab(f, p, q, floor + bulk, floor + bulk + 0.06, -0.32, 0.01, frame, MAT.paint);
      vitrine(batch, f, bay, p, q, floor + bulk + 0.05, head, G, 1, frame, spec);
      batch.detail(() => {
        for (let k = 0; k <= cols; k++) { const t = p + ((q - p) * k) / cols; batch.slab(f, Math.max(p, t - 0.03), Math.min(q, t + 0.03), floor + bulk, head, G, G + 0.07, frame, MAT.paint); }
        if (transom < head) batch.slab(f, p, q, transom - 0.035, transom + 0.035, G, G + 0.08, frame, MAT.paint);
        if (bulk > 0.4 && base[1] === MAT.paint) for (let k = 0; k < cols; k++) { // moulded panels
          const t0 = p + ((q - p) * k) / cols + 0.1, t1 = p + ((q - p) * (k + 1)) / cols - 0.1;
          batch.slab(f, t0, t1, floor + 0.12, floor + bulk - 0.08, -0.06, -0.035, dark(base[0], 1.35), MAT.paint);
        }
        const bills = bay.vacant ? 1 : Math.min(Math.floor(rand() * 4), Math.floor((q - p) / 0.7));
        for (let k = 0; k < bills; k++) {
          const w = 0.26 + rand() * 0.16, t = p + 0.1 + ((k + rand() * 0.8) / bills) * Math.max(0, q - p - w - 0.2), y = floor + bulk + 0.12 + rand() * 0.9;
          if (bay.vacant) signs.put(batch, f, t, t + 0.9, y, y + 0.45, G + 0.02, signs.text('FOR LEASE', 2, { fg: '#f4efe2', bg: '#8c2620', font: FONTS[0] }));
          else signs.put(batch, f, t, t + w, y, y + w * 1.33, G + 0.02, poster(signs, Math.floor(rand() * 20)));
        }
        if (!bay.vacant && shop && kind !== 'lobby' && rand() < 0.7 && q - p > 1) {
          const t = p + 0.25 + rand() * (q - p - 1);
          signs.put(batch, f, t, t + 0.62, transom - 0.4, transom - 0.13, G + 0.03, neon(signs, 'OPEN', pick(rand, ['#ff4a3a', '#ff5a4a', '#5ac8ff'])), 2.6);
        }
      });
    }
    if (doorway) {
      const D = -deep - 0.06, i0 = dc - dw / 2, i1 = dc + dw / 2;
      batch.slab(f, d0, d1, low, floor, -deep - 0.4, 0.02, '#8b867c', MAT.concrete); // threshold and lobby floor
      vitrine(batch, f, bay, i0, i1, floor + 0.04, head, D, 1, frame, spec);
      if (splay) {
        for (const [p, q, s] of [[d0, i0, 1], [d1, i1, -1]]) {
          const out = [f.t[0] * s + f.n[0] * 0.3, 0, f.t[1] * s + f.n[1] * 0.3];
          batch.quad(f.at(p, floor, G), f.at(q, floor, D), f.at(q, floor + 0.4, D), f.at(p, floor + 0.4, G), base[0], base[1], out);
          batch.quad(f.at(p, floor + 0.4, G), f.at(q, floor + 0.4, D), f.at(q, head, D), f.at(p, head, G), '#5a605e', MAT.glass, out);
          batch.slab(f, p - 0.03, p + 0.03, floor, head, G - 0.05, G + 0.07, frame, MAT.paint);
        }
        batch.quad(f.at(d0, head, 0), f.at(d1, head, 0), f.at(d1, head, D), f.at(d0, head, D), '#cbc6ba', MAT.paint, [0, -1, 0]);
        batch.detail(() => batch.slab(f, dc - 0.12, dc + 0.12, head - 0.03, head, D / 2 - 0.12, D / 2 + 0.12, '#ffe4b8', MAT.lamp));
      }
      batch.detail(() => {
        const leaves = dw > 1.4 ? 2 : 1, lw = dw / leaves, dh = Math.min(2.15, head - floor - 0.1), door = pick(rand, [frame, frame, dark(bg, 1), '#5a2c1e']);
        for (let k = 0; k < leaves; k++) {
          const p = i0 + lw * k, q = p + lw, s = leaves === 1 ? (rand() < 0.5 ? 1 : 0) : 1 - k, hx = s ? q - 0.12 : p + 0.12;
          for (const [t0, t1, y0, yy] of [[p, p + 0.09, 0, dh], [q - 0.09, q, 0, dh], [p, q, 0, 0.24], [p, q, dh - 0.1, dh]]) batch.slab(f, t0, t1, floor + y0, floor + yy, D, D + 0.055, door, MAT.paint);
          batch.slab(f, hx - 0.015, hx + 0.015, floor + 0.85, floor + 1.25, D + 0.055, D + 0.1, '#b0aca2', MAT.steel);
          signs.put(batch, f, p + lw / 2 - 0.13, p + lw / 2 + 0.13, floor + 1.35, floor + 1.35 + 0.41, D + 0.02, menuBoard(signs, 2 + (bay.seed % 2) * 4));
        }
        batch.slab(f, i0, i1, floor + dh, floor + dh + 0.07, D, D + 0.09, frame, MAT.paint);
        if (label && rand() < 0.6) signs.put(batch, f, d0 - 0.62 > a ? d0 - 0.62 : d1 + 0.2, d0 - 0.62 > a ? d0 - 0.2 : d1 + 0.62, floor + 1.15, floor + 1.8, G + 0.025, menuBoard(signs, bay.seed % 4));
      });
    }

    // Sign, awning, lamps.
    const s0 = u0 + 0.14, s1 = u1 - 0.14, sy = top - signH - 0.02;
    const span = joined ? null : Math.min(s1 - s0 - 0.3, Math.max(1.6, label.length * signH * 0.5));
    if (mode === 'band' || mode === 'box') {
      const o = mode === 'box' ? 0.24 : 0.09;
      batch.slab(f, s0, s1, sy, top - 0.05, 0, o, bg, MAT.paint);
      if (mode === 'band') { batch.slab(f, s0 - 0.05, s1 + 0.05, top - 0.07, top + 0.03, 0, 0.2, dark(bg, 0.8), MAT.paint); batch.slab(f, s0, s1, sy - 0.05, sy, 0, 0.13, dark(bg, 1.3), MAT.paint); }
      if (label && !joined) signs.put(batch, f, (s0 + s1 - span) / 2, (s0 + s1 + span) / 2, sy + 0.04, top - 0.1, o + 0.012, signs.text(label, span / (signH - 0.12), { fg, font }), mode === 'box' ? 1.4 : 0.3);
      if (mode === 'band' && !bay.vacant && rand() < 0.6) batch.detail(() => { for (let k = 0; k < 3; k++) lampHead(batch, f, s0 + ((s1 - s0) * (k + 0.5)) / 3, top + 0.22, 0.5); });
    } else if (label && !joined) { // separate letters on the masonry
      signs.put(batch, f, (s0 + s1 - span) / 2, (s0 + s1 + span) / 2, sy + 0.02, top - 0.08, 0.05, signs.text(label, span / (signH - 0.06), { fg: spec.pale ? dark(bg, 0.9) : '#efe9da', font }), 1.1);
    }
    if (mode === 'awning' || (mode === 'band' && rand() < 0.2)) awning(batch, signs, f, a - 0.1, b + 0.1, head - 0.62, 0.7, 1.15 + rand() * 0.35, bg, rand() < 0.35, mode === 'awning' && signH < 0.6 ? label : '', fg, font);
    if (label && !joined && rand() < 0.5) {
      const round = rand() < 0.5;
      batch.detail(() => bladeSign(batch, signs, f, rand() < 0.5 ? u0 + 0.2 : u1 - 0.2, Math.max(floor + 2.55, top - 0.75), round ? 0.75 : 0.95, round ? 0.75 : 0.55, bg, fg, label, font, 0.9));
    }
    if (!bay.vacant && shop) batch.detail(() => { // pavement furniture, close to the glass
      const y = (t, o) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - batch.y; };
      if (kind === 'cafe' && rand() < 0.4 && bw > 5) for (const k of [0.3, 0.7]) { const t = a + (b - a) * k; if (Math.abs(t - dc) > 1.5) cafeTable(batch, f, t, 0.75, y(t, 0.75), bg); }
      else if (rand() < 0.45) { const t = dc + (dc > (a + b) / 2 ? -1 : 1) * (dw / 2 + 0.6), p = f.at(t, 0, 0.32); // planter
        batch.cylinder(p[0], y(t, 0.32), p[2], 0.2, 0.27, 0.5, '#5b5650', 12, MAT.concrete);
        for (let k = 0; k < 9; k++) batch.add(new THREE.SphereGeometry(0.1 + rand() * 0.06, 6, 5).translate(p[0] + (rand() - 0.5) * 0.36, y(t, 0.32) + 0.55 + rand() * 0.25, p[2] + (rand() - 0.5) * 0.36), pick(rand, ['#3f5a2c', '#4d6b33', '#36502a', '#8c3b46']), MAT.fabric); }
      if (rand() < 0.3) { // sandwich board
        const t = u0 + bw * (0.25 + rand() * 0.5), yy = y(t, 1.1), h = 0.95;
        for (const s of [-1, 1]) batch.quad(f.at(t - 0.3, yy, 1.1 + s * 0.24), f.at(t + 0.3, yy, 1.1 + s * 0.24), f.at(t + 0.3, yy + h, 1.1), f.at(t - 0.3, yy + h, 1.1), '#2a2a28', MAT.paint, [f.n[0] * s, 0.2, f.n[1] * s]);
        signs.put(batch, f, t - 0.25, t + 0.25, yy + 0.2, yy + h - 0.08, 1.14, menuBoard(signs, 1 + 2 * (bay.seed % 2)), 0, 0.17);
      }
    });
  }
  batch.slab(f, 0, L, y1 - 0.02, y1 + 0.14, 0, 0.09, stone, stoneMat);
}

/** Cinema-style canopy with changeable letters, and an upright name sign. */
export function marquee(batch, signs, f, t, y, w, label, upright, high, tone = '#6e1f22') {
  const reach = 2.1, h = 1.15, a = t - w / 2, b = t + w / 2;
  batch.slab(f, a, b, y, y + h, 0, reach, tone, MAT.paint);
  batch.slab(f, a - 0.06, b + 0.06, y + h, y + h + 0.1, 0, reach + 0.06, '#c9b27a', MAT.metal);
  batch.slab(f, a - 0.06, b + 0.06, y - 0.1, y, 0, reach + 0.06, '#c9b27a', MAT.metal);
  signs.put(batch, f, a + 0.15, b - 0.15, y + 0.12, y + h - 0.12, reach + 0.012, signs.text(label, (w - 0.3) / (h - 0.24), { fg: '#1d1b1a', bg: '#f3eedd', font: `800 100px ${NARROW}` }), 2);
  for (const s of [-1, 1]) {
    const tt = s < 0 ? a - 0.012 : b + 0.012, [oa, ob] = s > 0 ? [reach - 0.1, 0.1] : [0.1, reach - 0.1];
    const uv = signs.text(label, (reach - 0.2) / (h - 0.24), { fg: '#1d1b1a', bg: '#f3eedd', font: `800 100px ${NARROW}` });
    if (uv) signs.quad(batch.y, [f.at(tt, y + 0.12, oa), f.at(tt, y + 0.12, ob), f.at(tt, y + h - 0.12, ob), f.at(tt, y + h - 0.12, oa)], [f.t[0] * s, 0, f.t[1] * s], uv, 2);
  }
  batch.detail(() => { for (let i = 0; i < 6; i++) for (let k = 0; k < Math.round(w / 0.5); k++) batch.slab(f, a + 0.25 + k * 0.5 - 0.04, a + 0.25 + k * 0.5 + 0.04, y - 0.14, y - 0.1, 0.2 + i * 0.35, 0.28 + i * 0.35, '#ffdfa6', MAT.lamp); });
  if (upright) bladeSign(batch, signs, f, t, y + h + 0.3, 1.05, high, tone, '#f5e7b8', upright, FONTS[0], 2, true);
}

// ----------------------------------------------------------------------------- backs and sides

const FADED = ['DRUGS', 'BILLIARDS', 'HARDWARE', 'SODA', 'BAKERY', 'FURNITURE', 'SHOES', 'LAUNDRY'];

/** Fittings of a side or rear wall. `free(t, w)` tells whether the wall is clear of windows there. */
export function serviceWall(batch, signs, f, y0, y1, ctx, { street = false, ghost = false } = {}) {
  const { spec, rand } = ctx, { L } = f, metal = '#7e807e';
  const earth = (t, o = 0.5) => { const p = f.at(t, 0, o); return groundAt(p[0], p[2]) - batch.y; };
  const high = y1 - y0;
  if (L < 4 || high < 2.6) return;
  // Bricked-up openings and weathered paint, flush enough to belong to the wall.
  if (ghost && L > 9 && high > 4.5 && rand() < 0.6) {
    const w = Math.min(L * 0.55, 8), h = Math.min(high * 0.35, 2.6), t = L * (0.25 + rand() * 0.4) - w / 2 + L * 0.1, y = y1 - 0.9 - h, faded = pick(rand, ['#8d877c', '#5d4a42', '#6f7672', '#94876c']);
    const t0 = Math.max(0.6, Math.min(L - w - 0.6, t));
    batch.slab(f, t0, t0 + w, y, y + h, 0, 0.004, faded, spec.mat < 2 ? spec.mat : MAT.brick);
    signs.put(batch, f, t0 + 0.3, t0 + w - 0.3, y + 0.2, y + h - 0.2, 0.012, signs.text(pick(rand, FADED), (w - 0.6) / (h - 0.4), { fg: 'rgba(226,218,198,0.5)', font: `700 100px ${SLAB}` }));
  }
  if (L > 11 && !street) { // brick piers and a corbelled head divide long backs into bays
    const n = Math.max(2, Math.round(L / 5.4)), m = spec.mat < 9 ? spec.mat : MAT.brick;
    for (let i = 0; i <= n; i++) { const t = Math.max(0.24, Math.min(L - 0.24, (i * L) / n)); batch.slab(f, t - 0.24, t + 0.24, earth(t) - 0.4, y1 - 0.55, 0, 0.085, dark(spec.wall, 0.97), m); }
    batch.slab(f, 0, L, y1 - 0.75, y1 - 0.28, 0, 0.09, dark(spec.wall, 0.95), m);
  }
  batch.detail(() => {
    const pipeAt = (t) => { // downpipe with hopper and straps
      const g = earth(t);
      batch.slab(f, t - 0.05, t + 0.05, g + 0.1, y1 - 0.75, 0.03, 0.13, metal, MAT.metal);
      batch.slab(f, t - 0.14, t + 0.14, y1 - 0.95, y1 - 0.68, 0, 0.22, metal, MAT.metal);
      for (let y = g + 1; y < y1 - 1; y += 2) batch.slab(f, t - 0.08, t + 0.08, y, y + 0.04, 0, 0.14, '#6a6c6a', MAT.metal);
    };
    pipeAt(0.35 + rand() * 0.4);
    if (L > 16) pipeAt(L - 0.5);
    const place = {
      door(t, g) {
        batch.slab(f, t - 0.58, t + 0.58, g - 0.3, g + 2.24, 0, 0.05, '#55534e', MAT.paint);
        batch.slab(f, t - 0.49, t + 0.49, g + 0.03, g + 2.16, 0.05, 0.075, pick(rand, ['#6d6a63', '#4a3f38', '#39463f', '#7b2f27']), MAT.paint);
        batch.slab(f, t + 0.34, t + 0.42, g + 0.98, g + 1.06, 0.075, 0.13, '#b0aca2', MAT.steel);
        batch.slab(f, t - 0.6, t + 0.6, g - 0.4, g + 0.03, 0, 0.9, '#8b867c', MAT.concrete);
        batch.slab(f, t - 0.13, t + 0.13, g + 2.45, g + 2.68, 0, 0.16, '#33312e', MAT.paint);
        batch.slab(f, t - 0.1, t + 0.1, g + 2.43, g + 2.45, 0.03, 0.15, '#ffe2b0', MAT.lamp);
      },
      vent(t, g) {
        const w = 0.35 + rand() * 0.4, y = g + 1.9 + rand() * 0.7;
        batch.slab(f, t - w, t + w, y, y + w, 0, 0.06, '#8f918e', MAT.metal);
        for (let k = 1; k < 5; k++) batch.slab(f, t - w + 0.04, t + w - 0.04, y + (w * k) / 5 - 0.02, y + (w * k) / 5, 0.06, 0.08, '#4a4b49', MAT.metal);
      },
      meters(t, g) {
        const n = 2 + Math.floor(rand() * 4);
        batch.slab(f, t - n * 0.2, t + n * 0.2, g + 0.55, g + 0.6, 0.06, 0.1, '#8c8e8a', MAT.metal);
        for (let k = 0; k < n; k++) {
          const c = t + (k - (n - 1) / 2) * 0.4, p = f.at(c, g, 0.2);
          batch.slab(f, c - 0.13, c + 0.13, g + 0.68, g + 1.0, 0.07, 0.24, '#9c9e98', MAT.paint);
          batch.cylinder(p[0], g + 0.98, p[2], 0.1, 0.1, 0.08, '#8a8c86', 10, MAT.metal);
          batch.slab(f, c - 0.02, c + 0.02, g - 0.1, g + 0.68, 0.1, 0.14, '#8c8e8a', MAT.metal);
        }
      },
      cabinet(t, g) {
        batch.slab(f, t - 0.4, t + 0.4, g + 0.7, g + 1.75, 0, 0.22, '#8d908c', MAT.paint);
        batch.slab(f, t - 0.01, t + 0.01, g + 0.75, g + 1.7, 0.22, 0.226, '#55575a', MAT.paint);
        for (const k of [-0.25, 0, 0.2]) batch.slab(f, t + k - 0.025, t + k + 0.025, g + 1.75, y1 - 0.8 - rand(), 0.03, 0.08, '#80837f', MAT.metal);
      },
      condenser(t, g) {
        batch.slab(f, t - 0.6, t + 0.6, g - 0.2, g + 0.1, 0.35, 1.15, '#8b867c', MAT.concrete);
        batch.slab(f, t - 0.45, t + 0.45, g + 0.1, g + 0.95, 0.4, 1.1, '#a3a49e', MAT.paint);
        const p = f.at(t, 0, 0.75);
        batch.cylinder(p[0], g + 0.95, p[2], 0.34, 0.34, 0.05, '#3b3c3b', 14, MAT.paint);
        batch.slab(f, t + 0.5, t + 0.54, g + 0.3, g + 2.4, 0.02, 0.07, '#2a2a2a', MAT.paint);
      },
      duct(t, g) {
        batch.slab(f, t - 0.28, t + 0.28, g + 2.3, y1 + 0.9, 0.05, 0.55, '#a1a3a0', MAT.metal);
        batch.slab(f, t - 0.36, t + 0.36, y1 + 0.9, y1 + 1.15, -0.02, 0.62, '#8d8f8c', MAT.metal);
        for (let y = g + 3.4; y < y1 + 0.8; y += 1.2) batch.slab(f, t - 0.3, t + 0.3, y, y + 0.05, 0.03, 0.57, '#8a8c89', MAT.metal);
      },
      dumpster(t, g) {
        const col = pick(rand, ['#2f4a35', '#2c3c55', '#4a3b2e']);
        batch.slab(f, t - 0.95, t + 0.95, g + 0.15, g + 1.25, 0.35, 1.45, col, MAT.paint);
        for (let k = 0; k < 6; k++) batch.slab(f, t - 0.86 + k * 0.34, t - 0.81 + k * 0.34, g + 0.2, g + 1.2, 1.45, 1.5, dark(col, 0.85), MAT.paint);
        batch.quad(f.at(t - 0.98, g + 1.42, 0.35), f.at(t + 0.98, g + 1.42, 0.35), f.at(t + 0.98, g + 1.26, 1.5), f.at(t - 0.98, g + 1.26, 1.5), '#1f2021', MAT.paint);
        for (const k of [-0.8, 0.8]) batch.slab(f, t + k - 0.06, t + k + 0.06, g, g + 0.16, 0.45, 1.35, '#1c1c1c', MAT.paint);
        batch.slab(f, t + 1.15, t + 1.75, g, g + 0.14, 0.2, 1.2, '#8d7550', MAT.wood); // pallets
        batch.slab(f, t + 1.15, t + 1.75, g + 0.17, g + 0.31, 0.24, 1.24, '#967e58', MAT.wood);
      },
      blocked(t) { // opening filled in long ago, its sill and lintel left
        const y = Math.max(earth(t) + 1, Math.min(y1 - 3, y0 + 1));
        if (y + 2 > y1 - 0.6) return;
        batch.slab(f, t - 0.6, t + 0.6, y, y + 1.7, 0, 0.006, dark(spec.wall, 0.82), spec.mat);
        batch.slab(f, t - 0.72, t + 0.72, y - 0.14, y, 0, 0.07, spec.trim, MAT.smooth);
        batch.slab(f, t - 0.72, t + 0.72, y + 1.7, y + 1.92, 0, 0.03, spec.trim, MAT.smooth);
      },
      light(t, g) {
        batch.slab(f, t - 0.16, t + 0.16, g + 3.1, g + 3.35, 0, 0.18, '#33312e', MAT.paint);
        batch.slab(f, t - 0.12, t + 0.12, g + 3.08, g + 3.1, 0.03, 0.17, '#ffe2b0', MAT.lamp);
      }
    };
    const kit = street ? ['blocked', 'vent', 'blocked', 'light', 'door'] : ['door', 'meters', 'vent', 'dumpster', 'cabinet', 'condenser', 'blocked', 'duct', 'light', 'vent', 'door'];
    let i = Math.floor(rand() * kit.length);
    for (let t = 1.9 + rand() * 1.5; t < L - 1.6; t += 2.6 + rand() * 3) {
      const kind = kit[i++ % kit.length];
      if (kind === 'dumpster' && t > L - 3) continue;
      place[kind](t, earth(t, kind === 'dumpster' || kind === 'condenser' ? 1 : 0.4));
    }
  });
}

// ----------------------------------------------------------------------------- apartments

/** Slab balcony with rail. style: 'bars', 'glass' or 'panel'. */
export function balcony(batch, f, t, y, w, deep, style, hex, slab = '#a29d92') {
  const a = t - w / 2, b = t + w / 2;
  batch.slab(f, a, b, y - 0.2, y, 0, deep, slab, MAT.concrete);
  const top = y + 1.05;
  if (style === 'panel') {
    batch.slab(f, a, b, y, top, deep - 0.08, deep, hex, MAT.board);
    for (const [p, q] of [[a, a + 0.08], [b - 0.08, b]]) batch.slab(f, p, q, y, top, 0, deep - 0.08, hex, MAT.board);
    return;
  }
  batch.detail(() => {
    batch.slab(f, a, b, top - 0.05, top, deep - 0.07, deep - 0.02, hex, MAT.paint);
    for (const p of [a, b - 0.05]) batch.slab(f, p, p + 0.05, top - 0.05, top, 0, deep - 0.02, hex, MAT.paint);
    const n = Math.max(1, Math.round(w / 1.4));
    for (let i = 0; i <= n; i++) { const c = a + 0.03 + ((w - 0.06) * i) / n; batch.slab(f, c - 0.025, c + 0.025, y, top - 0.05, deep - 0.07, deep - 0.02, hex, MAT.paint); }
    if (style === 'glass') {
      batch.slab(f, a + 0.04, b - 0.04, y + 0.1, top - 0.1, deep - 0.05, deep - 0.035, '#8d9a9a', MAT.glass);
    } else {
      batch.slab(f, a, b, y + 0.1, y + 0.13, deep - 0.06, deep - 0.03, hex, MAT.paint);
      const [y0, y1] = [y + 0.12, top - 0.05], o = deep - 0.045;
      batch.bars(f.at(a, y0, o), f.at(b, y0, o), f.at(b, y1, o), f.at(a, y1, o), hex, [f.n[0], 0, f.n[1]]);
      for (const p of [a + 0.025, b - 0.025]) batch.bars(f.at(p, y0, 0.05), f.at(p, y0, o), f.at(p, y1, o), f.at(p, y1, 0.05), hex, [f.t[0], 0, f.t[1]]);
    }
  });
}

// ----------------------------------------------------------------------------- houses and ramps

/** Gabled dormer on a roof that rises by `slope` from the eave of wall f. */
export function dormer(batch, f, t, eave, slope, half, spec, roof, panes) {
  const w = 0.95, d0 = Math.min(0.9, half * 0.25), y0 = eave + slope * d0, top = y0 + 1.4, ridge = Math.min(top + 0.7, eave + slope * half - 0.15);
  if (ridge < top + 0.25) return;
  const d1 = (ridge - eave) / slope, dw = (top - eave) / slope;
  batch.slab(f, t - w, t + w, y0 - 0.4, top, -dw, -d0, spec.wall, spec.mat);
  batch.extrude(f, [[t - w, top], [t + w, top], [t, ridge - 0.04]], -d1, -d0, spec.wall, spec.mat);
  for (const s of [-1, 1]) {
    const o = -d0 + 0.25, e = [t + s * (w + 0.18), top - 0.1];
    batch.quad(f.at(e[0], e[1], o), f.at(t, ridge, o), f.at(t, ridge, -d1), f.at(e[0], e[1], -dw - 0.1), roof, MAT.slate);
    batch.quad(f.at(e[0], e[1] - 0.14, o), f.at(t, ridge - 0.14, o), f.at(t, ridge, o), f.at(e[0], e[1], o), spec.trim, MAT.paint, [f.n[0], 0, f.n[1]]);
  }
  batch.detail(() => panes(f, t, y0 + 0.2, 0.95, 1.05, -d0, false));
}

const within = ([x, z], ring) => {
  let hit = false;
  ring.forEach(([xi, zi], i) => { const [xj, zj] = ring[(i + ring.length - 1) % ring.length]; if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit; });
  return hit;
};

/** Parking structure: piers over the spandrels, and on its best street side an entrance with barrier. */
export function rampFront(batch, b, ctx) {
  const { fronts, spec } = ctx, conc = dark(spec.wall, 1.06);
  let best = null;
  for (const e of fronts) {
    if (e.cls === 'p' || e.L < 6) continue;
    const f = mainFront({ fronts: [{ ...e, cls: 's' }] }), n = Math.max(1, Math.round(e.L / spec.bay)), bay = e.L / n;
    const g = groundAt(f.at(e.L / 2, 0, 0.5)[0], f.at(e.L / 2, 0, 0.5)[2]) - batch.y;
    const levels = (t) => { // the decks step back in places
      const q = f.at(Math.max(1, Math.min(e.L - 1, t)), 0, -1.2);
      return Math.max(b.bodyHeight ?? b.height, ...(b.tiers ?? []).filter((k) => !k.mechanical && within([q[0], q[2]], k.footprint)).map((k) => k.height));
    };
    const main = Math.max(...[0.2, 0.5, 0.8].map((k) => levels(e.L * k)));
    if (main < 2.5) continue;
    for (let i = 0; i <= n; i++) {
      const t = Math.max(0.3, Math.min(e.L - 0.3, i * bay));
      batch.slab(f, t - 0.3, t + 0.3, g - 1, levels(t) + 0.05, -0.2, 0.16, conc, MAT.concrete);
    }
    batch.detail(() => { // cable rail above the spandrels, and streaks of joint
      for (let y = ctx.origin + 1.22; y < main - 1; y += ctx.storey) for (const k of [0.14, 0.3]) batch.slab(f, 0.3, e.L - 0.3, y + k, y + k + 0.02, -0.12, -0.1, '#5b5d5c', MAT.metal);
    });
    if (e.cls === 's' && (!best || e.L > best.e.L)) best = { e, f, bay, n, g };
  }
  if (!best) return;
  const { f, bay, n } = best, t = (Math.floor(n / 2) + 0.5) * bay, p = f.at(t, 0, 0.6), g = groundAt(p[0], p[2]) - batch.y;
  const w = Math.min(3.1, bay / 2 - 0.4), blue = '#24406b';
  batch.slab(f, t - w, t + w, g, g + 2.75, 0.17, 0.2, '#191a1b', MAT.smooth); // the dark way in
  for (const k of [-1, 1]) batch.slab(f, t + k * w - 0.22, t + k * w + 0.22, g - 0.4, g + 3, 0, 0.5, conc, MAT.concrete);
  batch.slab(f, t - w - 0.22, t + w + 0.22, g + 2.75, g + 3.45, 0, 0.55, blue, MAT.paint);
  ctx.signs.put(batch, f, t - w * 0.8, t + w * 0.8, g + 2.83, g + 3.37, 0.562, ctx.signs.text('PUBLIC PARKING', (w * 1.6) / 0.54, { fg: '#f3f0e6' }), 1.2);
  batch.detail(() => {
    batch.slab(f, t - w + 0.3, t + w - 0.3, g + 2.4, g + 2.52, 0.7, 0.8, '#d8b12c', MAT.paint);
    batch.slab(f, t - 0.18, t + 0.18, g, g + 1.15, 0.9, 1.35, '#d9d5c8', MAT.paint);
    for (const k of [-1, 1]) for (let i = 0; i < 6; i++) batch.slab(f, t + k * 0.25 + k * i * 0.4 - (k < 0 ? 0.4 : 0), t + k * 0.25 + k * i * 0.4 + (k > 0 ? 0.4 : 0), g + 0.95, g + 1.03, 1.08, 1.12, i % 2 ? '#a5281f' : '#e8e4da', MAT.paint);
  });
  bladeSign(batch, ctx.signs, f, t + w + 0.6, g + 3.7, 1, 1, blue, '#f3f0e6', 'P', FONTS[0], 1.5);
}

// ----------------------------------------------------------------------------- one-off buildings

/** Longest street wall of a building, as a wall frame. */
function mainFront(ctx, test = () => true) {
  const e = ctx.fronts?.filter((w) => w.cls === 's' && test(w)).sort((p, q) => (q.shops.length - p.shops.length) || q.L - p.L)[0];
  if (!e) return null;
  // Batch frames run with the outside on their right.
  const flip = e.t[1] * e.n[0] - e.t[0] * e.n[1] < 0, a = flip ? [e.a[0] + e.t[0] * e.L, e.a[1] + e.t[1] * e.L] : e.a, t = flip ? [-e.t[0], -e.t[1]] : e.t, n = e.n;
  return { a, t, n, L: e.L, at: (u, h, o) => [a[0] + t[0] * u + n[0] * o, h, a[1] + t[1] * u + n[1] * o] };
}
const theatre = (label, upright, tone) => (batch, b, ctx) => {
  const f = mainFront(ctx);
  if (f) marquee(batch, ctx.signs, f, f.L / 2, 3.4, Math.min(f.L - 1, 7), label, upright, 4.6, tone);
};

export const EXTRAS = {
  way_66209590: theatre('VARSITY THEATER', 'VARSITY', '#8c2a22'),
  way_88039934: theatre('CEDAR CULTURAL CENTER', '', '#2c3f57'),
  way_39713006: theatre('SOUTHERN THEATER', '', '#5a3320'),
  // Half-timbered front beside the old Annie's Parlour.
  way_66209596(batch, b, ctx) {
    const f = mainFront(ctx);
    if (!f) return;
    const y0 = ctx.shopH + 0.15, y1 = b.height, c = f.L / 2, wood = '#3a2a20', peak = y1 + 2.6;
    batch.extrude(f, [[0, y1], [f.L, y1], [c, peak]], -0.35, 0.01, ctx.spec.wall, MAT.smooth);
    for (const y of [y0, y1 - 0.1]) batch.slab(f, 0, f.L, y, y + 0.2, 0, 0.07, wood, MAT.wood);
    for (let t = 0; t <= f.L + 0.01; t += f.L / 6) batch.slab(f, Math.max(0, t - 0.09), Math.min(f.L, t + 0.09), y0, y1 + Math.max(0, (1 - Math.abs(t - c) / c) * (peak - y1) - 0.1), 0, 0.06, wood, MAT.wood);
    for (const s of [-1, 1]) {
      const p = [c + s * (c + 0.3), y1 - 0.15], q = [c, peak + 0.12];
      batch.extrude(f, [p, q, [q[0], q[1] - 0.3], [p[0], p[1] - 0.3]], -0.4, 0.2, wood, MAT.wood);
    }
  },
  // Glass dome of the Dinkydome (1915), where the aerial shows it.
  way_38898382(batch, b, ctx) {
    const [x, z] = [-168, -479], y = (b.bodyHeight ?? 14) - 0.3, r = 8;
    batch.cylinder(x, y, z, r + 0.5, r + 0.5, 1.6, '#b3a88f', 40, MAT.smooth);
    batch.cylinder(x, y + 1.6, z, r + 0.75, r + 0.75, 0.25, '#c3b9a2', 40, MAT.smooth);
    const dome = new THREE.SphereGeometry(r, 32, 9, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.72, 1).translate(x, y + 1.8, z);
    batch.add(dome, '#7f9296', MAT.glass);
    for (let i = 0; i < 16; i++) for (let k = 0; k < 7; k++) {
      const a = (i / 16) * Math.PI * 2, p = (t) => { const v = (t / 7) * Math.PI / 2; return new THREE.Vector3(x + Math.cos(a) * Math.cos(v) * (r + 0.04), y + 1.8 + Math.sin(v) * (r * 0.72 + 0.04), z + Math.sin(a) * Math.cos(v) * (r + 0.04)); };
      const A = p(k), B = p(k + 1), len = A.distanceTo(B), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
      batch.add(new THREE.CylinderGeometry(0.06, 0.06, len, 4, 1, true).applyQuaternion(q).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), '#5e6b66', MAT.metal);
    }
    batch.cylinder(x, y + 1.8 + r * 0.72, z, 0.7, 0.3, 0.9, '#5e6b66', 12, MAT.metal);
  }
};
