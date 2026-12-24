import * as THREE from './vendor/three.module.js';
import { addDeck, decksAt, groundAt, profile, riverLevel } from './terrain.js';
import { deckSurfaceMaterial } from './streets.js';
import { quality } from './quality.js';

// Bridges, skyways, stairs, retaining walls and light-rail stations.
//
// Shapes and heights come from bridges.json (see build_bridges.py). Each structure is one Mesher:
// it collects boxes and quads per material. Thin parts (pickets, mullions, lettering) go to a second
// Mesher that is only shown when the viewer is near, and its `small` one holds joints and drains.
// All of them end up in shared bins, one mesh per material and tile of the campus.

const DATA = await fetch('./bridges.json').then((r) => r.json());

/** Buildings in campus_data.json that this module draws instead, as real skyways. */
export const SKYWAY_BUILDINGS = new Set(['way_255808949', 'way_267226722', 'way_1220640468', ...DATA.towers.map((t) => t.id)]);

const MAROON = 0x6a1526, GOLD = 0xf2b81c, STEEL = 0x8d9296, DARK = 0x33363a;
const CONCRETE = 0xb9b4a9, PALE = 0xcfccc4, TAN = 0xc2b8a3;

// --------------------------------------------------------------------------- materials

let mats;
const glowing = []; // [material, night intensity]

function canvas(w, h, draw, { srgb = true, repeat = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** The slab-serif university M, filled in the current colour inside a w × h box. */
function blockM(g, x, y, w, h) {
  const p = [[0, 0], [.3, 0], [.5, .42], [.7, 0], [1, 0], [1, .24], [.93, .24], [.93, .76], [1, .76], [1, 1], [.64, 1], [.64, .76], [.71, .76],
    [.71, .42], [.55, .8], [.45, .8], [.29, .42], [.29, .76], [.36, .76], [.36, 1], [0, 1], [0, .76], [.07, .76], [.07, .24], [0, .24]];
  g.beginPath();
  p.forEach(([a, b], i) => (i ? g.lineTo(x + a * w, y + b * h) : g.moveTo(x + a * w, y + b * h)));
  g.closePath();
  g.fill();
}

const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

// Signs share one atlas of 8 × 16 cells; SIGN gives each picture's cell rectangle [col, row, cols, rows].
const SIGN = { m: [0, 0, 1, 1], band: [1, 0, 7, 1], panelM: [0, 1, 2, 1], panelText: [2, 1, 2, 1], panelBar: [4, 1, 2, 1], west: [0, 2, 4, 1], east: [4, 2, 4, 1], stadium: [0, 3, 4, 1], line: [4, 3, 4, 1] };
const MURALS = 32; // 4 × 8 pictures in a texture of their own
const BIRDS = [[0, 4, 2, 2], [2, 4, 2, 2], [4, 4, 2, 2]];

function drawSigns(g, W, H) {
  const cw = W / 8, ch = H / 8;
  const cell = ([c, r, nc, nr], f) => { g.save(); g.translate(c * cw, r * ch); g.beginPath(); g.rect(0, 0, nc * cw, nr * ch); g.clip(); f(nc * cw, nr * ch); g.restore(); };
  const text = (s, x, y, size, fill, font = 'Georgia, serif', max) => { g.fillStyle = fill; g.font = `600 ${size}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y, max); };
  cell(SIGN.m, (w, h) => { g.fillStyle = css(GOLD); blockM(g, w * .06, h * .12, w * .88, h * .76); });
  cell(SIGN.band, (w, h) => { g.fillStyle = css(MAROON); g.fillRect(0, 0, w, h); text('UNIVERSITY OF MINNESOTA', w / 2, h / 2, h * .5, '#f4ead0', undefined, w * .9); });
  cell(SIGN.panelM, (w, h) => { g.fillStyle = css(MAROON); g.fillRect(0, 0, w, h); g.fillStyle = css(GOLD); blockM(g, w * .34, h * .2, w * .3, h * .56); });
  cell(SIGN.panelText, (w, h) => { g.fillStyle = css(MAROON); g.fillRect(0, 0, w, h); text('UNIVERSITY', w / 2, h * .38, h * .22, css(GOLD)); text('OF MINNESOTA', w / 2, h * .64, h * .22, css(GOLD)); });
  cell(SIGN.panelBar, (w, h) => { g.fillStyle = css(MAROON); g.fillRect(0, 0, w, h); g.fillStyle = css(GOLD); g.fillRect(w * .12, h * .44, w * .76, h * .12); });
  for (const [k, s] of [['west', 'West Bank'], ['east', 'East Bank'], ['stadium', 'Stadium Village']]) {
    cell(SIGN[k], (w, h) => { g.fillStyle = '#1d2a4d'; g.fillRect(0, 0, w, h); text(`${s} Station`, w / 2, h / 2, h * .46, '#ffffff', 'Helvetica, Arial, sans-serif', w * .9); });
  }
  cell(SIGN.line, (w, h) => { g.fillStyle = '#0b7a43'; g.fillRect(0, 0, w, h); text('METRO  Green Line', w / 2, h / 2, h * .4, '#ffffff', 'Helvetica, Arial, sans-serif'); });
  // Doves cut into the station's mesh screens.
  BIRDS.forEach((b, i) => cell(b, (w, h) => {
    g.translate(w / 2, h / 2); g.scale(i % 2 ? -h : h, h); g.rotate([-.5, .35, -.1][i]); g.fillStyle = '#e4e1da';
    g.beginPath(); g.ellipse(0, .1, .07, .2, 0, 0, 7); g.fill(); g.beginPath(); g.arc(.01, -.13, .055, 0, 7); g.fill();
    g.beginPath(); g.moveTo(.05, -.15); g.lineTo(.12, -.13); g.lineTo(.05, -.11); g.fill();
    g.beginPath(); g.moveTo(-.04, .24); g.lineTo(-.1, .45); g.lineTo(0, .41); g.lineTo(.09, .45); g.lineTo(.04, .24); g.fill();
    for (const k of [-1, 1]) for (let f = 0; f < 7; f++) { const a = -1.35 + f * .3, l = .42 - f * .035; g.beginPath(); g.moveTo(k * .03, 0); g.quadraticCurveTo(k * Math.cos(a - .2) * l * .6, Math.sin(a - .2) * l * .6, k * Math.cos(a) * l, Math.sin(a) * l); g.quadraticCurveTo(k * Math.cos(a + .3) * l * .7, Math.sin(a + .3) * l * .7, k * .03, .12); g.fill(); }
  }));
}

/** The walkway's inside panels: student groups' signs, each painted by a different hand (invented names). */
function drawMurals(g, W, H) {
  const inks = ['#1d4b9e', '#c93a1d', '#f0be1c', '#2a8047', '#5f2a85', '#e383a5', '#f3efe2', '#15171c', '#1892aa', '#6f0a1c', '#7bc142', '#e77a1e'];
  const words = [['CHESS', 'CLUB'], ['Outdoors', 'Club'], ['WELCOME', 'BACK!'], ['Swing', 'Dance'], ['Women in', 'ENGINEERING'], ['STUDENT', 'RADIO'], ['Film', 'Society'], ['SKI-U-MAH'], ['ROBOTICS', 'team'], ['Sing with us', 'CHOIR'], ['SOLAR', 'CAR'], ['Campus', 'Gardeners'], ['SAILING', 'learn free'], ['Jazz', 'Ensemble'], ['ASTRONOMY', 'nights'], ['Volunteer', 'TODAY'],
    ['Pre-Med', 'Society'], ['CRICKET'], ['Knit &', 'Purl'], ['DEBATE'], ['History', 'Club'], ['Anime', 'Club'], ['CURLING'], ['Poetry', 'Slam'], ['Board', 'GAMES'], ['CYCLING'], ['Pharmacology', 'Club'], ['Rowing', 'join crew'], ['Origami'], ['BREAK', 'DANCE'], ['Linguistics'], ['Food', 'Science']];
  const fonts = ['800 1px Impact, "Arial Black", sans-serif', '700 1px "Comic Sans MS", "Chalkboard SE", cursive', '700 1px Georgia, serif', '900 1px Verdana, sans-serif', 'italic 700 1px "Brush Script MT", "Segoe Script", cursive'];
  const w = W / 4, h = H / 8;
  for (let i = 0; i < MURALS; i++) {
    let q = i * 7919 + 13; const R = () => ((q = (q * 16807) % 2147483647) / 2147483647), ink = (n) => inks[(i * 5 + n * 7) % 12];
    g.save(); g.translate((i % 4) * w, (i >> 2) * h); g.beginPath(); g.rect(0, 0, w, h); g.clip();
    g.fillStyle = ink(0); g.fillRect(0, 0, w, h);
    for (let k = 0; k < 60; k++) { g.fillStyle = `rgba(${R() > .5 ? '255,255,255' : '0,0,0'},.045)`; g.fillRect(R() * w, 0, 5 + R() * 22, h); } // brush marks
    const style = i % 4, light = [2, 5, 6, 10].includes((i * 5) % 12);
    if (style === 0) for (let k = 0; k < 7; k++) { g.fillStyle = ink(k + 1); g.globalAlpha = .9; g.beginPath(); g.arc(R() * w, R() * h, h * (.05 + .16 * R()), 0, 7); g.fill(); }
    else if (style === 1) { g.strokeStyle = ink(2); g.lineWidth = h * .06; g.strokeRect(h * .07, h * .07, w - h * .14, h - h * .14); for (let k = 0; k < 5; k++) { const x = (k + .5) * w / 5; g.fillStyle = ink(3); g.beginPath(); for (let p = 0; p < 10; p++) { const a = p * .628, r = h * (p % 2 ? .04 : .09); g.lineTo(x + Math.sin(a) * r, h * .85 - Math.cos(a) * r); } g.fill(); } }
    else if (style === 2) { g.fillStyle = ink(1); g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w; x += w / 14) g.lineTo(x, h * (.66 + .16 * Math.sin(x / w * 9 + i))); g.lineTo(w, h); g.fill(); g.fillStyle = ink(4); g.beginPath(); g.arc(w * .83, h * .27, h * .15, 0, 7); g.fill(); }
    else { g.fillStyle = ink(3); g.fillRect(0, 0, w * .3, h); g.fillStyle = ink(5); g.save(); g.translate(w * .15, h * .5); for (let k = 0; k < 6; k++) { g.rotate(1.047); g.beginPath(); g.ellipse(0, h * .17, h * .06, h * .15, 0, 0, 7); g.fill(); } g.fillStyle = '#f3efe2'; g.beginPath(); g.arc(0, 0, h * .07, 0, 7); g.fill(); g.restore(); }
    g.globalAlpha = 1; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const rows = words[i], cx = style === 3 ? w * .65 : w / 2, room = style === 3 ? w * .64 : w * .86, font = fonts[(i * 3) % 5], step = h * (rows.length > 1 ? .33 : 0);
    rows.forEach((t, k) => {
      const size = h * (rows.length > 1 ? .33 : .42); g.font = font.replace('1px', `${size}px`);
      g.save(); g.translate(cx, h * .43 + (k - (rows.length - 1) / 2) * step); g.rotate((R() - .5) * .07);
      g.lineWidth = size * .2; g.strokeStyle = light ? '#ffffff' : '#111418'; g.strokeText(t, 0, 0, room); g.fillStyle = light ? '#15171c' : ['#ffffff', '#f7d33c'][k % 2]; g.fillText(t, 0, 0, room); g.restore();
    });
    g.font = `600 ${h * .085}px "Comic Sans MS", sans-serif`; g.fillStyle = light ? '#222' : '#fff'; g.fillText(['Tuesdays 7 pm', 'all welcome', 'no experience needed', 'meet us at Coffman', 'Thursdays 6:30'][i % 5], cx, h * .9, room);
    for (let k = 0; k < 14; k++) { g.fillStyle = 'rgba(214,206,190,.6)'; g.fillRect(R() * w, R() > .5 ? h - R() * 7 : R() * h, 1 + R() * 5, 1 + R() * 3); } // chips
    g.strokeStyle = 'rgba(30,26,22,.6)'; g.lineWidth = 3; g.strokeRect(1, 1, w - 2, h - 2);
    g.restore();
  }
}

function makeMaterials() {
  const load = (url, srgb) => {
    const t = new THREE.TextureLoader().load(url);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / 5, 1 / 5); // UVs are metres
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const std = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, ...o });
  const brick = canvas(256, 256, (g, w, h) => {
    g.fillStyle = '#c9c2b4'; g.fillRect(0, 0, w, h);
    const rows = 16, bw = w / 5, bh = h / rows;
    for (let r = 0; r < rows; r++) for (let c = -1; c < 6; c++) {
      const v = 205 + Math.round(45 * Math.abs(Math.sin(r * 12.7 + ((c + 5) % 5) * 5.3)));
      g.fillStyle = `rgb(${v},${v - 6},${v - 10})`;
      g.fillRect((c + (r % 2) / 2) * bw + 1, r * bh + 1, bw - 2, bh - 2);
    }
  });
  brick.repeat.set(1 / 1.05, 1 / 1.05);
  // Segmental block: split-faced units in rows 0.2 m high.
  const block = canvas(512, 512, (g, w, h) => {
    const rows = 6, bh = h / rows, bw = w / 3;
    g.fillStyle = '#4c463e'; g.fillRect(0, 0, w, h);
    for (let r = 0; r < rows; r++) for (let c = -1; c < 4; c++) {
      const v = 178 + 50 * Math.abs(Math.sin(r * 9.1 + ((c + 3) % 3) * 4.7)), x = (c + (r % 2) / 2) * bw, y = r * bh, s = g.createLinearGradient(0, y, 0, y + bh);
      s.addColorStop(0, `rgb(${v + 22},${v + 18},${v + 10})`); s.addColorStop(.75, `rgb(${v},${v - 5},${v - 12})`); s.addColorStop(1, `rgb(${v * .6},${v * .58},${v * .54})`);
      g.fillStyle = s; g.fillRect(x + 2, y + 2, bw - 4, bh - 4);
    }
    for (let i = 0; i < 26000; i++) { const v = Math.random(); g.fillStyle = v > .5 ? 'rgba(255,250,240,.16)' : 'rgba(20,16,10,.18)'; g.fillRect(Math.random() * w, Math.random() * h, 1 + v * 4, 1 + v * 3); }
  });
  block.repeat.set(1 / 1.2, 1 / 1.2);
  const pickets = canvas(256, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.fillStyle = '#ffffff';
    for (let i = 0; i < 8; i++) g.fillRect(i * 32 + 11, 0, 7, h);
  });
  const link = canvas(128, 128, (g, w) => {
    g.clearRect(0, 0, w, w); g.strokeStyle = '#ffffff'; g.lineWidth = 3;
    for (let i = -4; i < 8; i++) { g.beginPath(); g.moveTo(i * 32, 0); g.lineTo(i * 32 + w, w); g.moveTo(i * 32 + w, 0); g.lineTo(i * 32, w); g.stroke(); }
  });
  const paver = canvas(512, 512, (g, w, h) => {
    g.fillStyle = '#d6d3cd'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { const v = Math.random(); g.fillStyle = v > .5 ? 'rgba(255,255,255,.10)' : 'rgba(40,30,20,.10)'; g.fillRect(Math.random() * w, Math.random() * h, 1 + v * 3, 1 + v * 3); }
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { g.fillStyle = `rgba(60,48,36,${(((r * 7 + c * 5) % 6) / 6) * .1})`; g.fillRect(c * 128, r * 128, 128, 128); }
    g.strokeStyle = 'rgba(50,44,38,.75)'; g.lineWidth = 2.5;
    for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * 128, 0); g.lineTo(i * 128, h); g.moveTo(0, i * 128); g.lineTo(w, i * 128); g.stroke(); }
  });
  paver.repeat.set(1 / 4.8, 1 / 4.8);
  const shrub = canvas(256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 1500; i++) {
      const a = Math.random() * 6.28, r = Math.sqrt(Math.random()), x = w / 2 + Math.cos(a) * r * w * .46, y = h * .5 + Math.sin(a) * r * h * .46 * (y0(a));
      g.fillStyle = `hsl(${74 + Math.random() * 20},${28 + Math.random() * 16}%,${16 + Math.random() * 22 + (1 - y / h) * 10}%)`;
      g.beginPath(); g.ellipse(x, y, 7, 3.4, Math.random() * 3, 0, 7); g.fill();
    }
    g.fillStyle = '#4a3826'; g.fillRect(w / 2 - 3, h * .7, 6, h * .3);
    function y0(a) { return .8 + .2 * Math.sin(a * 5); }
  }, { repeat: false });
  const signs = canvas(2048, 1024, drawSigns, { repeat: false }), murals = canvas(2048, 2048, drawMurals, { repeat: false });
  // Woven metal cloth with a geometric pattern showing through; 3 m repeat.
  const screen = canvas(512, 512, (g, w) => {
    g.fillStyle = 'rgba(92,85,78,.82)'; g.fillRect(0, 0, w, w);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if ((x + y) % 4 === 0 || (x - y + 8) % 4 === 0) { g.clearRect(x * 64 + 4, y * 64 + 4, 56, 56); g.fillStyle = 'rgba(120,112,102,.86)'; g.fillRect(x * 64 + 4, y * 64 + 4, 56, 56); }
    g.fillStyle = 'rgba(40,36,32,.35)'; for (let i = 0; i < 128; i++) { g.fillRect(i * 4, 0, 1, w); g.fillRect(0, i * 4, w, 1); }
  });
  screen.repeat.set(1 / 3, 1 / 3);
  const ashlar = canvas(512, 512, (g, w, h) => { // sawn limestone, courses 0.33 m high
    g.fillStyle = '#8d8474'; g.fillRect(0, 0, w, h);
    for (let r = 0; r < 3; r++) for (let c = -1; c < 3; c++) { const v = 224 + 14 * Math.sin(r * 5.1 + ((c + 2) % 2) * 2.9); g.fillStyle = `rgb(${v},${v - 5},${v - 14})`; g.fillRect((c + (r % 2) / 2) * 256 + 1.5, r * h / 3 + 1.5, 253, h / 3 - 3); }
    for (let i = 0; i < 14000; i++) { const v = Math.random(); g.fillStyle = v > .5 ? 'rgba(255,250,238,.10)' : 'rgba(70,56,36,.10)'; g.fillRect(Math.random() * w, Math.random() * h, 1 + v * 7, 1 + v * 1.5); }
  });
  ashlar.repeat.set(1, 1);
  mats = {
    ashlar: std({ map: ashlar, roughness: .88 }),
    plain: std({}), // stone, paint, metal and roof: the finish is in the vertices
    // The texture averages 0.5 (linear), so double the colour to keep the vertex colour true.
    concrete: std({ map: load('./textures/struct_concrete.jpg', true), normalMap: load('./textures/struct_concrete_n.jpg'), normalScale: new THREE.Vector2(.6, .6), color: new THREE.Color(2, 2, 2), roughness: .92 }),
    brick: std({ map: brick, roughness: .9 }),
    rock: std({ map: load('./textures/bldg_rock.jpg', true), normalMap: load('./textures/bldg_rock_n.jpg'), color: new THREE.Color(1.6, 1.6, 1.6), roughness: .95 }),
    block: std({ map: block, roughness: .95 }),
    glass: std({ color: 0x9fb0b4, transparent: true, opacity: .26, roughness: .035, metalness: .55, depthWrite: false, side: THREE.DoubleSide }),
    screen: std({ map: screen, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: .6, metalness: .3 }),
    mural: std({ map: murals, roughness: .75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    pickets: std({ map: pickets, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: .5, metalness: .2 }),
    link: std({ map: link, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: .5, metalness: .5 }),
    paver: std({ map: paver, roughness: .9 }),
    shrub: std({ map: shrub, alphaTest: .4, side: THREE.DoubleSide, roughness: .9 }),
    signs: std({ map: signs, alphaTest: .5, roughness: .6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }),
    lamp: std({ color: 0xffffff, roughness: .4, emissive: 0xffe6b8, emissiveIntensity: .15 }),
    strip: std({ color: 0xffffff, roughness: .5, emissive: 0xfff0d2, emissiveIntensity: .35 })
  };
  mats.plain.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 finish; varying vec2 vFinish;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinish = finish;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vFinish;').replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;');
  };
  // Flat sheets that write no depth: both sides in one draw.
  for (const k of ['glass', 'screen', 'pickets', 'link']) mats[k].forceSinglePass = true;
  // Weather: soft blotches, and dark streaks that run down upright faces.
  for (const mat of [mats.concrete, mats.rock, mats.block, mats.ashlar]) mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying float vUpright;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = (modelMatrix * vec4(position, 1.)).xyz; vUpright = 1. - abs(normal.y);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vAt; varying float vUpright;
      float wh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float wn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      { float s = vAt.x + vAt.z * .83, m = wn(vec2(s, vAt.y * 1.3 + vAt.z * (1. - vUpright)) * .42), r = wn(vec2(s * 3.1, vAt.y * .22));
        diffuseColor.rgb *= mix(vec3(1.06), vec3(.80, .78, .74), smoothstep(.35, .85, m) * .7);
        diffuseColor.rgb *= mix(vec3(1.), vec3(.70, .68, .64), vUpright * smoothstep(.58, .92, r) * .75); }`);
  };
  // Glass turns into a mirror at a glancing angle.
  mats.glass.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', 'diffuseColor.a = mix(diffuseColor.a, .94, pow(1. - abs(dot(normalize(vViewPosition), normal)), 3.));\n#include <opaque_fragment>');
  };
  mats.road = deckSurfaceMaterial(); // asphalt, lane lines and rails, continued from the street
  glowing.push([mats.lamp, .15, 3.2], [mats.strip, .35, 2.2]);
}
/** Roughness and metalness of the materials that share `plain`. */
const FINISH = { stone: [.85, 0], paint: [.5, .1], metal: [.38, .55], roof: [.85, 0] };
const NO_SHADOW = new Set(['mural', 'glass', 'pickets', 'link', 'signs', 'lamp', 'strip']);

// --------------------------------------------------------------------------- geometry collector

const NO_UV = [[0, 0], [0, 0], [0, 0], [0, 0]];
const colourCache = new Map();
const rgb = (hex) => { if (!colourCache.has(hex)) colourCache.set(hex, new THREE.Color(hex)); return colourCache.get(hex); };

export class Mesher {
  constructor() { this.parts = {}; }

  /** Details nobody sees from more than a few houses away. */
  get small() { return (this.tiny ??= new Mesher()); }

  part(mat) { return (this.parts[mat] ??= { p: [], n: [], u: [], c: [], i: [] }); }

  /** Counter-clockwise corners seen from the front; uv in metres unless given. */
  quad(mat, a, b, c, d, hex, uv) {
    const o = this.part(mat), k = o.p.length / 3, col = rgb(hex);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let e3 = e2;
    if (Math.abs(e2[0]) + Math.abs(e2[1]) + Math.abs(e2[2]) < 1e-6) e3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let nx = e1[1] * e3[2] - e1[2] * e3[1], ny = e1[2] * e3[0] - e1[0] * e3[2], nz = e1[0] * e3[1] - e1[1] * e3[0];
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    if (!uv && FINISH[mat]) uv = NO_UV; // plain materials have no picture
    if (!uv) {
      // Walls: along the wall and up. Flat faces: plan coordinates.
      uv = Math.abs(ny) > .7 ? [a, b, c, d].map((q) => [q[0], q[2]]) : (() => {
        const h = Math.hypot(nz, nx) || 1, tx = nz / h, tz = -nx / h;
        return [a, b, c, d].map((q) => [q[0] * tx + q[2] * tz, q[1]]);
      })();
    }
    o.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]); o.n.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    o.c.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
    o.u.push(uv[0][0], uv[0][1], uv[1][0], uv[1][1], uv[2][0], uv[2][1], uv[3][0], uv[3][1]);
    o.i.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }

  /** Beam whose top centre line runs A → B, w wide and h deep. Pass h as [hA, hB] for a tapered beam. */
  beam(mat, A, B, w, h, hex, { ends = true, bottom = true } = {}) {
    const dx = B[0] - A[0], dz = B[2] - A[2], l = Math.hypot(dx, dz) || 1, [ha, hb] = Array.isArray(h) ? h : [h, h];
    const x = (-dz / l) * w / 2, z = (dx / l) * w / 2;
    const at = (P, s, y) => [P[0] + x * s, P[1] - y, P[2] + z * s];
    const a0 = at(A, -1, 0), a1 = at(A, 1, 0), b0 = at(B, -1, 0), b1 = at(B, 1, 0);
    const c0 = at(A, -1, ha), c1 = at(A, 1, ha), d0 = at(B, -1, hb), d1 = at(B, 1, hb);
    this.quad(mat, a1, b1, b0, a0, hex);
    if (bottom) this.quad(mat, c0, d0, d1, c1, hex);
    this.quad(mat, c1, d1, b1, a1, hex);
    this.quad(mat, d0, c0, a0, b0, hex);
    if (ends) { this.quad(mat, c0, c1, a1, a0, hex); this.quad(mat, d1, d0, b0, b1, hex); }
  }

  /** Upright box: centre x, z; along = direction [dx, dz] of its length. Top may differ in size from the base. */
  post(mat, x, z, y0, y1, len, wid, along, hex, { len1 = len, wid1 = wid, cap = true } = {}) {
    const [ax, az] = along, bx = -az, bz = ax;
    const at = (s, t, y, L, W) => [x + ax * s * L / 2 + bx * t * W / 2, y, z + az * s * L / 2 + bz * t * W / 2];
    const lo = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([s, t]) => at(s, t, y0, len, wid));
    const hi = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([s, t]) => at(s, t, y1, len1, wid1));
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; this.quad(mat, lo[j], lo[i], hi[i], hi[j], hex); }
    if (cap) this.quad(mat, hi[0], hi[3], hi[2], hi[1], hex);
  }

  /** Straight bar between any two points, square section. */
  bar(mat, A, B, w, hex) {
    const d = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]).normalize();
    const s = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > .95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(w / 2);
    const t = new THREE.Vector3().crossVectors(s, d).normalize().multiplyScalar(w / 2);
    const c = (P, i, j) => [P[0] + s.x * i + t.x * j, P[1] + s.y * i + t.y * j, P[2] + s.z * i + t.z * j];
    for (const [i, j, k, l] of [[1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1], [-1, -1, 1, -1]]) this.quad(mat, c(A, k, l), c(A, i, j), c(B, i, j), c(B, k, l), hex);
  }

  tube(mat, x, z, y0, y1, r0, r1, hex, seg = 12) {
    const o = this.part(mat), k = o.p.length / 3, col = rgb(hex);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      for (const [y, r] of [[y0, r0], [y1, r1]]) { o.p.push(x + c * r, y, z + s * r); o.n.push(c, 0, s); o.u.push(a * r0, y); o.c.push(col.r, col.g, col.b); }
      if (i < seg) o.i.push(k + i * 2, k + i * 2 + 1, k + i * 2 + 3, k + i * 2, k + i * 2 + 3, k + i * 2 + 2);
    }
  }

  ball(mat, x, y, z, r, hex) {
    const o = this.part(mat), k = o.p.length / 3, col = rgb(hex), S = 12, R = 7;
    for (let j = 0; j <= R; j++) for (let i = 0; i <= S; i++) {
      const a = (i / S) * 2 * Math.PI, b = (j / R) * Math.PI, n = [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)];
      o.p.push(x + n[0] * r, y + n[1] * r, z + n[2] * r); o.n.push(...n); o.u.push(i / S, j / R); o.c.push(col.r, col.g, col.b);
      if (i < S && j < R) { const q = k + j * (S + 1) + i; o.i.push(q, q + 1, q + S + 2, q, q + S + 2, q + S + 1); }
    }
  }

  /** Picture from the sign atlas on a quad. */
  sign(rect, a, b, c, d) {
    const [cx, r, nc, nr] = rect, e = .004, u0 = cx / 8 + e, u1 = (cx + nc) / 8 - e, v1 = 1 - r / 8 - e, v0 = 1 - (r + nr) / 8 + e;
    this.quad('signs', a, b, c, d, 0xffffff, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
  }
}

// --------------------------------------------------------------------------- bins: one mesh per material, tile and tier

// size of the tiles (twice that for the rarer materials); how far away a tile is still drawn; pixels per metre from which the map shows it
const TIERS = {
  main: { size: 480, range: Infinity, px: 0 },
  thin: { size: 400, range: 500, px: 1.2 }, // bars and posts of a hand's width
  fine: { size: 260, range: 260, px: 2.2 },
  wires: { size: 320, range: 150, px: 2.2 },
  small: { size: 200, range: 80, px: 5 }
};
const bins = new Map();

/** A typed array that grows. */
class List {
  constructor(Type) { this.a = new Type(3072); this.n = 0; }
  /** Room for k more; returns where they start. */
  more(k) { const at = this.n; this.n += k; if (this.n > this.a.length) { const b = new this.a.constructor(this.a.length * 2); b.set(this.a); this.a = b; } return at; }
  done(size, normalized = true) { return new THREE.BufferAttribute(this.a.slice(0, this.n), size, normalized); }
}

/** Sorts a Mesher's triangles into the bins. */
function collect(mesher, tier) {
  for (const [name, o] of Object.entries(mesher.parts)) {
    const n = o.p.length / 3, to = new Int32Array(n), bin = new Array(n).fill(null), finish = FINISH[name], mat = finish ? 'plain' : name, P = o.p;
    const side = (a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
    let t = null, key = -1, was = '';
    for (let i = 0; i < o.i.length; i += 3) {
      const a = o.i[i], b = o.i[i + 1], c = o.i[i + 2], level = tier === 'main' && finish && Math.min(side(a, b), side(b, c), side(c, a)) < .13 ? 'thin' : tier, size = TIERS[level].size * (mat === 'plain' || mat === 'concrete' ? 1 : 2);
      const spot = Math.floor(P[a * 3] / size) * 64 + Math.floor(P[a * 3 + 2] / size);
      if (spot !== key || level !== was) { key = spot; was = level; const k = `${level}|${mat}|${spot}`; t = bins.get(k); if (!t) bins.set(k, (t = { level, mat, p: new List(Float32Array), n: new List(Int16Array), c: new List(Uint16Array), u: new List(finish ? Uint8Array : Float32Array), i: new List(Uint32Array) })); }
      for (let e = 0; e < 3; e++) {
        const v = o.i[i + e], q = v * 3;
        if (bin[v] !== t) {
          bin[v] = t; const p = t.p.more(3), n4 = t.n.more(4), c4 = t.c.more(4); to[v] = p / 3;
          for (let k = 0; k < 3; k++) { t.p.a[p + k] = P[q + k]; t.n.a[n4 + k] = o.n[q + k] * 32767; t.c.a[c4 + k] = Math.min(1, o.c[q + k]) * 65535; }
          t.c.a[c4 + 3] = 65535;
          if (finish) { const f = t.u.more(4); t.u.a[f] = finish[0] * 255; t.u.a[f + 1] = finish[1] * 255; } else { const f = t.u.more(2); t.u.a[f] = o.u[v * 2]; t.u.a[f + 1] = o.u[v * 2 + 1]; }
        }
        const at = t.i.more(1); t.i.a[at] = to[v]; // in two steps: more() may replace the array
      }
    }
  }
}

/** Turns the bins into meshes: [{ mesh, tier, box }]. */
function pour(group) {
  const out = [];
  for (const { level, mat, p, n, u, c, i } of bins.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', p.done(3, false)); geo.setAttribute('normal', n.done(4)); geo.setAttribute('color', c.done(4));
    if (mat === 'plain') geo.setAttribute('finish', u.done(4)); else geo.setAttribute('uv', u.done(2, false));
    geo.setIndex(p.n < 196608 ? new THREE.BufferAttribute(Uint16Array.from(i.a.subarray(0, i.n)), 1) : i.done(1, false));
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mats[mat]);
    mesh.castShadow = !NO_SHADOW.has(mat); mesh.receiveShadow = true;
    if (mats[mat].transparent) mesh.renderOrder = 3;
    mesh.name = `${level} ${mat}`; group.add(mesh); out.push({ mesh, tier: TIERS[level], box: geo.boundingBox, casts: mesh.castShadow, always: level === 'main' });
  }
  bins.clear();
  return out;
}

// --------------------------------------------------------------------------- decks

const inRing = (x, z, ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
};

/** Height over a deck's grid; cells split like the terrain, so meshes and walkers agree. */
function gridHeight({ x0, z0, step, cols, rows, h }) {
  return (x, z) => {
    const u = Math.max(0, Math.min(cols - 1.001, (x - x0) / step)), v = Math.max(0, Math.min(rows - 1.001, (z - z0) / step));
    const c = Math.floor(u), r = Math.floor(v), fu = u - c, fv = v - r, i = r * cols + c;
    const a = h[i], b = h[i + 1], d = h[i + cols], e = h[i + cols + 1];
    return (fu > fv ? a + (b - a) * fu + (e - b) * fv : a + (d - a) * fv + (e - d) * fu) / 100;
  };
}

function clipToTriangle(ring, tri) {
  let out = ring;
  for (let i = 0; i < 3 && out.length; i++) {
    const [ax, az] = tri[i], [bx, bz] = tri[(i + 1) % 3], src = out;
    const side = (p) => (bx - ax) * (p[1] - az) - (bz - az) * (p[0] - ax);
    out = [];
    for (let j = 0; j < src.length; j++) {
      const p = src[j], q = src[(j + 1) % src.length], a = side(p), b = side(q);
      if (a >= 0) out.push(p);
      if (a >= 0 !== b >= 0) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
  }
  return out;
}

const ONE_TRI = [[0, 1, 2]];
/** Flat faces of a deck: its top (or its underside when flip is set), following the height grid. */
function deckFace(m, mat, deck, drop, hex, flip = false, keep = []) {
  const { x0, z0, step, cols, rows } = deck.grid, [outer, ...holes] = deck.rings, y = deck.heightAt;
  const o = m.part(mat), col = rgb(hex);
  const put = (poly) => {
    // keep: functions, linear in x and z, that must be positive.
    for (const f of keep) {
      const src = poly; poly = [];
      src.forEach((p, i) => { const q = src[(i + 1) % src.length], a = f(...p), b = f(...q); if (a >= 0) poly.push(p); if (a >= 0 !== b >= 0) { const t = a / (a - b); poly.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); } });
    }
    if (poly.length < 3) return;
    const tris = poly.length === 3 ? ONE_TRI : THREE.ShapeUtils.triangulateShape(poly.map(([x, z]) => new THREE.Vector2(x, z)), []);
    const k = o.p.length / 3;
    for (const [x, z] of poly) {
      const e = .5, nx = y(x - e, z) - y(x + e, z), nz = y(x, z - e) - y(x, z + e), l = Math.hypot(nx, 1, nz), f = flip ? -1 : 1;
      o.p.push(x, y(x, z) - drop, z); o.n.push((nx / l) * f, f / l, (nz / l) * f); o.u.push(x, z); o.c.push(col.r, col.g, col.b);
    }
    for (const [a, b, c] of tris) {
      const s = (poly[b][0] - poly[a][0]) * (poly[c][1] - poly[a][1]) - (poly[b][1] - poly[a][1]) * (poly[c][0] - poly[a][0]);
      if (s > 0 !== flip) o.i.push(k + a, k + c, k + b); else o.i.push(k + a, k + b, k + c);
    }
  };
  const xs = outer.map((p) => p[0]), zs = outer.map((p) => p[1]);
  const c0 = Math.max(0, Math.floor((Math.min(...xs) - x0) / step)), c1 = Math.min(cols - 1, Math.ceil((Math.max(...xs) - x0) / step));
  const r0 = Math.max(0, Math.floor((Math.min(...zs) - z0) / step)), r1 = Math.min(rows - 1, Math.ceil((Math.max(...zs) - z0) / step));
  // Cells that an edge passes through need clipping; the rest are whole or empty.
  const cut = new Set();
  for (const ring of deck.rings) ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / (step / 4)) + 1;
    for (let k = 0; k <= n; k++) {
      const c = Math.floor((p[0] + ((q[0] - p[0]) * k) / n - x0) / step), r = Math.floor((p[1] + ((q[1] - p[1]) * k) / n - z0) / step);
      cut.add(r * cols + c);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) cut.add((r + dr) * cols + c + dc);
    }
  });
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
    const x = x0 + c * step, z = z0 + r * step, X = x + step, Z = z + step;
    if (!cut.has(r * cols + c)) {
      if (!inRing(x + step / 2, z + step / 2, outer) || holes.some((h) => inRing(x + step / 2, z + step / 2, h))) continue;
      put([[x, z], [X, z], [X, Z]]); put([[x, z], [X, Z], [x, Z]]);
      continue;
    }
    for (const tri of [[[x, z], [X, z], [X, Z]], [[x, z], [X, Z], [x, Z]]]) {
      const poly = clipToTriangle(outer, tri).filter((p, i, a) => { const q = a[(i + 1) % a.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });
      const mid = poly.length && poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
      if (mid && !holes.some((h) => inRing(mid[0], mid[1], h))) put(poly);
    }
  }
}

/** Runs of a deck's outline that hang over a drop, as lists of [x, z]; stretches level with the land stay open. */
function openEdges(deck, step = 2) {
  const runs = [], step0 = deck.use === 'road' ? 1.2 : .75; // a drop smaller than this needs no railing
  for (const ring of deck.rings) {
    let area = 0;
    ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; area += p[0] * q[1] - q[0] * p[1]; });
    const sign = area > 0 ? 1 : -1;
    let run = null;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(l / (deck.kind === 'foot' ? .6 : step)));
      const ox = ((q[1] - p[1]) / l) * sign, oz = (-(q[0] - p[0]) / l) * sign; // outward; short pieces on footbridges, whose stairs are narrow
      for (let k = 0; k < n; k++) {
        const a = [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n], b = [p[0] + ((q[0] - p[0]) * (k + 1)) / n, p[1] + ((q[1] - p[1]) * (k + 1)) / n];
        const mx = (a[0] + b[0]) / 2 + ox * 1.1, mz = (a[1] + b[1]) / 2 + oz * 1.1, y = deck.heightAt(mx, mz);
        // A road also needs its parapet where the bank falls away just beyond the edge.
        const falls = deck.use === 'road' && y - groundAt(mx + ox * 2.2, mz + oz * 2.2) > 2 && !decksAt(mx + ox * 2.2, mz + oz * 2.2).some((d) => Math.abs(d.y - y) < 1);
        const level = (Math.abs(groundAt(mx, mz) - y) < step0 && !falls) || decksAt(mx, mz).some((d) => Math.abs(d.y - y) < .75)
          || decksAt(mx - ox * .7, mz - oz * .7).some((d) => Math.abs(d.y - y) < .75); // stairs may drop fast: look close by too
        if (level || blocked?.(mx, mz, y)) { if (run) runs.push(run); run = null; continue; }
        if (!run) run = { pts: [a], out: [] };
        run.pts.push(b); run.out.push([ox, oz]);
      }
    });
    if (run) runs.push(run);
  }
  return runs.filter((r) => r.pts.length > 1);
}
let blocked; // set in createBridges: true where a building wall already closes the edge

/** Railing along a run. style: 'pickets' | 'parapet'; fence = extra mesh up to that height. */
function railing(m, fine, deck, run, { style = 'pickets', height = 1.07, hex = 0xa9adb0, fence = 0, inset = .15 } = {}) {
  const y = deck.heightAt;
  run.out.forEach(([ox, oz], i) => {
    const a = run.pts[i], b = run.pts[i + 1], pull = ([x, z]) => [x - ox * inset, z - oz * inset];
    const [ax, az] = pull(a), [bx, bz] = pull(b), ya = y(ax, az), yb = y(bx, bz), l = Math.hypot(bx - ax, bz - az);
    let foot = .1;
    if (style === 'parapet') { m.beam('concrete', [ax, ya + .85, az], [bx, yb + .85, bz], .3, .9, CONCRETE, { ends: false, bottom: false }); foot = .85; }
    const top = Math.max(height, fence);
    if (top > foot + .15) {
      const mat = fence > 1.6 ? 'link' : 'pickets', e = 1 / (mat === 'link' ? 1 : 1.12);
      fine.quad(mat, [ax, ya + foot, az], [bx, yb + foot, bz], [bx, yb + top, bz], [ax, ya + top, az], hex, [[0, 0], [l * e, 0], [l * e, mat === 'link' ? top - foot : 1], [0, mat === 'link' ? top - foot : 1]]);
      m.beam('metal', [ax, ya + top + .03, az], [bx, yb + top + .03, bz], .07, .06, hex, { ends: false });
      if (style !== 'parapet') fine.beam('metal', [ax, ya + .13, az], [bx, yb + .13, bz], .05, .05, hex, { ends: false });
      fine.post('metal', ax, az, ya, ya + top, .07, .07, [1, 0], hex, { cap: false });
    }
  });
}

/** Vertical edge band of a deck. bands: [[top offset, bottom offset, material, colour], …] */
function fascia(m, deck, run, bands) {
  run.out.forEach((_, i) => {
    const a = run.pts[i], b = run.pts[i + 1], ya = deck.heightAt(...a), yb = deck.heightAt(...b), [ox, oz] = run.out[i];
    // Seen from outside, does a → b run left to right?
    const flip = (b[0] - a[0]) * oz - (b[1] - a[1]) * ox < 0;
    for (const [t, d, mat, hex] of bands) {
      const q = [[a[0], ya - d, a[1]], [b[0], yb - d, b[1]], [b[0], yb - t, b[1]], [a[0], ya - t, a[1]]];
      if (flip) m.quad(mat, q[1], q[0], q[3], q[2], hex); else m.quad(mat, ...q, hex);
    }
  });
}

const footing = (x, z) => Math.max(groundAt(x, z) - .6, riverLevel() - 3);

// --------------------------------------------------------------------------- Washington Avenue Bridge

function washingtonBridge(upper, lower) {
  const m = new Mesher(), fine = new Mesher();
  const { a: [ax, az], b: [bx, bz], len: L } = DATA.wash;
  const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux, along = [ux, uz];
  const P = (s, t, y) => [ax + ux * s + nx * t, y, az + uz * s + nz * t];
  const S = (x, z) => (x - ax) * ux + (z - az) * uz;
  const top = (s, t = 0) => { const [x, , z] = P(s, t, 0); return upper.heightAt(x, z); };
  const road = (s) => { const [x, , z] = P(s, 0, 0); return lower.heightAt(x, z); };

  // Upper deck: slab, yellow edge beam, grey railing. The west plaza has plain concrete edges.
  deckFace(m, 'concrete', upper, 0, 0xa39e95, false, [(x, z) => S(x, z) - 1, (x, z) => 415 - S(x, z)]);
  deckFace(m, 'paver', upper, 0, 0xb7a992, false, [(x, z) => 1 - S(x, z)]);
  deckFace(m, 'paver', upper, 0, 0xb7a992, false, [(x, z) => S(x, z) - 415]);
  deckFace(m, 'concrete', upper, .4, 0x77736c, true);
  for (const run of openEdges(upper).flatMap((r) => { // the yellow beam belongs to the bridge, not to the plaza
    const parts = [];
    r.out.forEach((o, i) => {
      const [p, q] = [r.pts[i], r.pts[i + 1]], on = S((p[0] + q[0]) / 2, (p[1] + q[1]) / 2) > 3;
      if (!parts.length || parts.at(-1).on !== on) parts.push({ on, pts: [p], out: [] });
      parts.at(-1).pts.push(q); parts.at(-1).out.push(o);
    });
    return parts;
  })) {
    fascia(m, upper, run, run.on ? [[0, .2, 'concrete', PALE], [.2, .82, 'paint', 0xe5ab12]] : [[0, .9, 'concrete', PALE]]);
    railing(m, fine, upper, run, { height: 1.1 });
  }

  // Lines between the bike lanes and the walking lane.
  for (const side of [-1, 1]) for (let s = 12; s < 412; s += 4) {
    for (const [t, w, hex, dash] of [[side * 8.1, .1, 0xd9d8d2, false], [side * 9.6, .1, 0xc99a2a, true]]) {
      const e = s + (dash ? 2 : 4);
      fine.quad('roof', P(s, t + w / 2, top(s, t) + .012), P(e, t + w / 2, top(e, t) + .012), P(e, t - w / 2, top(e, t) + .012), P(s, t - w / 2, top(s, t) + .012), hex);
    }
  }

  // Covered walkway: maroon posts and panels, a ribbon of windows, roof wings tilted up to the sides
  // and a raised strip along the middle.
  const [S0, S1, BAYS] = DATA.wash.roof, BAY = (S1 - S0) / BAYS, W = 4.9, EAVE = 6.2;
  for (let i = 0; i <= BAYS; i++) {
    const s = S0 + i * BAY, y = top(s), next = Math.min(S1, s + BAY), Y = top(next), door = i % 14 === 6, raised = i > 2 && i < BAYS - 2; // the strip stops short of both ends
    for (const side of [-1, 1]) {
      m.post('paint', ...[0, 2].map((k) => P(s, side * W, 0)[k]), y, y + 3.3, .26, .22, along, MAROON, { cap: false });
      if (i === BAYS) continue;
      const q = (t, h0, h1) => (side > 0 ? [P(s, t, y + h0), P(next, t, Y + h0), P(next, t, Y + h1), P(s, t, y + h1)] : [P(next, t, Y + h0), P(s, t, y + h0), P(s, t, y + h1), P(next, t, Y + h1)]);
      m.beam('paint', P(s, side * W, y + 3.3), P(next, side * W, Y + 3.3), .24, .62, MAROON, { ends: false });
      if (!door) {
        m.beam('paint', P(s, side * W, y + 1.16), P(next, side * W, Y + 1.16), .16, 1.06, MAROON, { ends: false });
        fine.sign(i % 4 === 0 ? SIGN.panelM : i % 4 === 2 ? SIGN.panelText : SIGN.panelBar, ...q(side * (W + .09), .14, 1.1));
        // Inside: white boards, three painted panels to a bay.
        const r = q(side * (W - .085), .02, 1.13), lerp = (a, b, f) => a.map((v, n) => v + (b[n] - v) * f);
        m.quad('paint', r[1], r[0], r[3], r[2], 0xd9d6cd);
        const p = q(side * (W - .1), .13, 1.09);
        for (let c = 0; c < 3; c++) {
          const k = (i * 11 + c * 5 + (side > 0 ? 17 : 0)) % MURALS, f0 = c / 3 + .012, f1 = (c + 1) / 3 - .012, e = .002, u0 = (k % 4) / 4 + e, v1 = 1 - (k >> 2) / 8 - e;
          fine.quad('mural', lerp(p[1], p[0], f0), lerp(p[1], p[0], f1), lerp(p[2], p[3], f1), lerp(p[2], p[3], f0), 0xffffff, [[u0, v1 - .125 + e * 2], [u0 + .25 - e * 2, v1 - .125 + e * 2], [u0 + .25 - e * 2, v1], [u0, v1]]);
        }
        m.quad('glass', ...q(side * W, 1.16, 2.7), 0x8fa3a8);
        for (let k2 = 1; k2 < 4; k2++) { const f = k2 / 4, v = P(s + BAY * f, side * W, 0); fine.post('paint', v[0], v[2], y + (Y - y) * f + 1.16, y + (Y - y) * f + 2.7, .07, .1, along, MAROON, { cap: false }); }
      }
      // Wing: from 2.95 m at the valley to 3.55 m at the eave.
      const o = i === 0 ? -.8 : 0, e = i === BAYS - 1 ? .8 : 0, A = (t, h) => P(s + o, side * t, y + h), B = (t, h) => P(next + e, side * t, Y + h);
      const pair = (mat, t0, h0, t1, h1, hex, up) => { const f = [A(t0, h0), B(t0, h0), B(t1, h1), A(t1, h1)]; m.quad(mat, ...(side > 0 !== up ? f : [f[1], f[0], f[3], f[2]]), hex); };
      pair('roof', 1.7, 2.97, EAVE, 3.57, 0x9d9a92, true);
      pair('paint', 1.7, 2.78, EAVE, 3.38, 0xe4e0d4, false);
      pair('paint', EAVE, 3.38, EAVE, 3.57, 0x5a4a45, false);
      if (raised) pair('paint', 1.7, 2.97, 1.7, 3.8, 0x6d6a64, false);
      if (side > 0) {
        const lid = raised ? 3.85 : 2.97;
        m.quad('roof', A(1.8, lid), B(1.8, lid), P(next + e, -1.8, Y + lid), P(s + o, -1.8, y + lid), 0x8b8982);
        if (raised) for (const [r, S_, q] of [[i === 3, s, y], [i === BAYS - 3, next, Y]]) if (r) { const v = [P(S_, -1.8, q + 2.97), P(S_, 1.8, q + 2.97), P(S_, 1.8, q + 3.85), P(S_, -1.8, q + 3.85)]; m.quad('paint', ...v, 0x6d6a64); m.quad('paint', ...v.reverse(), 0x6d6a64); }
        m.quad('roof', P(s + o, -1.7, y + 2.78), P(next + e, -1.7, Y + 2.78), B(1.7, 2.78), A(1.7, 2.78), 0x35332f);
        // Expanded-metal ceiling in a white frame, resin floor with a dirt line along the walls.
        for (const t of [-1.68, -.32, .32, 1.68]) m.beam('paint', P(s, t, y + 2.79), P(next, t, Y + 2.79), .07, .05, 0xc9c7c0, { ends: false });
        for (let c = 0; c < 4; c++) { const f = s + (BAY * c) / 4, h = y + ((Y - y) * c) / 4 + 2.785; fine.beam('paint', P(f, -1.7, h), P(f, 1.7, h), .05, .04, 0xc9c7c0, { ends: false }); }
        m.quad('concrete', P(s, W - .1, y + .012), P(next, W - .1, Y + .012), P(next, -W + .1, Y + .012), P(s, -W + .1, y + .012), 0x857c70);
        for (const t of [-W + .22, W - .22]) fine.quad('roof', P(s, t + .1, y + .017), P(next, t + .1, Y + .017), P(next, t - .1, Y + .017), P(s, t - .1, y + .017), 0x4d443a);
        if (i % 9 === 4) { m.beam('paint', P(s + .6, .95, y + 2.74), P(s + 2.6, .95, Y + 2.74), .75, .3, 0x8f979b); fine.beam('metal', P(s + .7, .95, y + 2.45), P(s + 2.5, .95, Y + 2.45), .5, .03, 0x3b3f42); } // unit heater
        fine.quad('strip', P(s + 1, -.12, y + 2.76), P(s + 3.4, -.12, y + 2.76), P(s + 3.4, .12, y + 2.76), P(s + 1, .12, y + 2.76), 0xffffff);
      }
    }
    if (i % 2 === 0 && i < BAYS && i > 0) {
      const [x, , z] = P(s, 0, 0);
      // Rolled steel columns: two flanges, a web and a base plate.
      const CREAM = 0xc9bd98;
      for (const o of [-.14, .14]) { const f = P(s + o, 0, 0); m.post('paint', f[0], f[2], y, y + 2.8, .028, .3, along, CREAM, { cap: false }); }
      m.post('paint', x, z, y, y + 2.8, .26, .02, along, CREAM, { cap: false });
      fine.post('paint', x, z, y, y + .035, .44, .44, along, 0xa79c7c);
      if (i % 8 === 2) { const f = P(s + .05, .09, 0); fine.tube('metal', f[0], f[2], y + .1, y + 2.78, .022, .022, 0xb9b39c, 6); }
      if (i % 4 === 0) { fine.beam('concrete', P(s - 2.6, 0, y + .46), P(s - .4, 0, y + .46), .5, .11, 0x5d5953); for (const o of [-2.2, -.8]) fine.beam('concrete', P(s + o - .16, 0, y + .36), P(s + o + .16, 0, y + .36), .42, .36, CONCRETE); fine.beam('concrete', P(s - 3, 0, y + .62), P(s - 2.6, 0, y + .62), .5, .62, 0xa39d90); }
    }
  }
  for (const [s, d] of [[S0 - .9, -1], [S1 + .9, 1]]) {
    const y = top(s), r = d < 0 ? [P(s, -5, 0), P(s, 5, 0)] : [P(s, 5, 0), P(s, -5, 0)];
    m.beam('paint', P(s - d * .1, -5.6, y + 3.75), P(s - d * .1, 5.6, y + 3.75), .16, .85, MAROON);
    const at = ([x, , z], h) => [x + ux * d * .02, y + h, z + uz * d * .02];
    m.sign(SIGN.band, at(r[0], 2.95), at(r[1], 2.95), at(r[1], 3.7), at(r[0], 3.7));
  }

  // Globe lamps every 14.7 m on both edges.
  for (let s = 1; s < 412; s += 14.7) for (const side of [-1, 1]) {
    const t = side < 0 ? -10.7 - Math.max(0, s - 315) * .045 : 10.75, [x, , z] = P(s, t, 0), y = top(s, t);
    m.tube('metal', x, z, y, y + 3.9, .07, .05, 0xc4c8ca, 8);
    m.ball('lamp', x, y + 4.05, z, .24, 0xffffff);
  }

  // Lower deck: road and tracks between concrete parapets.
  const LS = 26, LE = 418, edge = (s, side) => (side > 0 ? 11.3 : -11.4 - Math.max(0, s - 330) * .041);
  deckFace(m, 'road', lower, 0, 0xffffff);
  deckFace(m, 'concrete', lower, .3, 0x6d6a64, true);
  const PIERS = [[70, -14.2], [142, -16.3], [239, -15.8], [314, -12.6], [354, -11.4]];
  const soffit = (s) => PIERS.reduce((y, [p, h]) => { const d = Math.abs(s - p) / 24; return d < 1 ? Math.min(y, road(s) - 2.7 + (h - road(p) + 2.7) * (1 - d) ** 2) : y; }, road(s) - 2.7);
  const STEP = (LE - LS) / 106, GIRDERS = [-9.3, -4.65, 0, 4.65, 9.3];
  for (let i = 0; i < 106; i++) {
    const s = LS + i * STEP, e = s + STEP, ya = road(s), yb = road(e);
    for (const side of [-1, 1]) {
      const A = P(s, edge(s, side), ya + .95), B = P(e, edge(e, side), yb + .95);
      m.beam('concrete', A, B, .34, 1.85, PALE, { ends: false });
    }
    for (const t of s < 352 ? GIRDERS : [-9.3, 0, 9.3]) {
      m.beam('paint', P(s, t, ya - .3), P(e, t, yb - .3), .1, [ya - .3 - soffit(s), yb - .3 - soffit(e)], MAROON, { ends: false, bottom: false });
      m.beam('paint', P(s, t, soffit(s) + .06), P(e, t, soffit(e) + .06), .62, .09, MAROON, { ends: false });
      if (Math.abs(t) > 9) { const [x, , z] = P(s, t + Math.sign(t) * .13, 0); m.post('paint', x, z, soffit(s), ya - .3, .07, .2, along, MAROON, { cap: false }); }
    }
    if (i % 2 === 0) {
      // Every 7.4 m: brackets and a cross beam below, maroon posts up to the deck above.
      const yu = Math.min(top(s, -10), top(s, 10)) - .4;
      for (const side of [-1, 1]) {
        const tEdge = edge(s, side), [x, , z] = P(s, tEdge + side * .22, 0);
        m.beam('paint', P(s, side * 9.3, ya - .5), P(s, tEdge + side * .3, ya - .5), .22, [1.25, .5], MAROON);
        m.post('paint', x, z, ya - .9, yu - .2, .26, .24, along, MAROON, { cap: false });
        if (side > 0) { const [cx, , cz] = P(s, -.8, 0); m.post('paint', cx, cz, ya, yu, .3, .3, along, DARK, { cap: false }); } // between the tracks
      }
      m.beam('paint', P(s, edge(s, -1), yu), P(s, 11.3, yu), .28, .75, MAROON);
      m.beam('paint', P(s, -9.3, ya - .4), P(s, 9.3, ya - .4), .24, 1.1, MAROON);
      if (i % 8 === 0 && i < 104) {
        const s2 = s + STEP * 2, y2 = road(s2);
        for (const t of [-.8]) { fine.bar('paint', P(s, t, ya + .3), P(s2, t, top(s2) - 1.2), .14, 0xb9bcbd); fine.bar('paint', P(s2, t, y2 + .3), P(s, t, top(s) - 1.2), .14, 0xb9bcbd); }
      }
    }
  }
  for (const [s, h] of PIERS) {
    const wet = groundAt(P(s, 0, 0)[0], P(s, 0, 0)[2]) < riverLevel() - .5;
    for (const t of GIRDERS) {
      const [x, , z] = P(s, t, 0), g = footing(x, z);
      m.post('concrete', x, z, g, h, 3.1, 1.7, along, CONCRETE, { len1: 2.3, wid1: 1.5 });
      m.beam('paint', P(s - .5, t, h + .5), P(s + .5, t, h + .5), .7, .5, DARK);
    }
    if (wet) { const [x, , z] = P(s, 0, 0); m.post('concrete', x, z, riverLevel() - 4, riverLevel() + 3.4, 5.2, 24, along, CONCRETE, { len1: 4.6, wid1: 23 }); }
    if (s < 350) for (const side of [-1, 1]) for (const d of [-2.9, 2.9]) {
      const t = side * 9.62, w = 1.5, y = soffit(s + d) + 1.1, l = s + d - side * w, r = s + d + side * w;
      m.sign(SIGN.m, P(l, t, y), P(r, t, y), P(r, t, y + 2.2), P(l, t, y + 2.2));
    }
  }
  for (const s of [27, 70, 142, 239, 314, 354, 383, 417]) deckJoint(fine, P(s, edge(s, -1) + .4, road(s)), P(s, 11, road(s)));
  for (let s = 34; s < 414; s += 24) for (const side of [-1, 1]) deckDrain(fine, lower, P(s, edge(s, side) - side * .55, 0)[0], P(s, edge(s, side) - side * .55, 0)[2], [nx * side, nz * side]);
  // Lights under the upper deck, over the road.
  for (let s = 32; s < 414; s += 14.8) for (const t of [-6, 6]) { const y = top(s, t) - 1.2; fine.beam('metal', P(s - .6, t, y + .12), P(s + .6, t, y + .12), .3, .1, 0x8d9296); fine.quad('strip', P(s - .55, t - .12, y + .01), P(s + .55, t - .12, y + .01), P(s + .55, t + .12, y + .01), P(s - .55, t + .12, y + .01), 0xffffff); fine.bar('metal', P(s, t, y + .1), P(s, t, y + .8), .04, 0x6c7072); }
  for (const [s, wide] of [[27, 23], [383, 26]]) { // abutments
    const [x, , z] = P(s, 0, 0), y = road(s) - .3;
    let low = y; for (let t = -12; t <= 12; t += 3) { const [gx, , gz] = P(s, t, 0); low = Math.min(low, groundAt(gx, gz)); }
    m.post('concrete', x, z, low - 1, y, 1.4, wide, along, CONCRETE);
  }
  // West Bank Plaza: a grove of planters with tables between them.
  for (const [i, [px, pz]] of [[-826, 243.7], [-817.5, 243.7], [-808.3, 238.8], [-808, 245], [-809.2, 249.2], [-807.5, 258.3], [-815.8, 258], [-822.5, 259.2], [-828.3, 253.7], [-819.2, 240], [-814.2, 240], [-820, 251], [-814, 251.5]].entries()) {
    const y = upper.heightAt(px, pz), hgt = 2.4 + (i % 3) * .5;
    m.post('concrete', px, pz, y, y + .55, 1.7, 1.7, along, PALE);
    fine.post('roof', px, pz, y + .55, y + .56, 1.45, 1.45, along, 0x3a2c20);
    for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 4 + i, c = Math.cos(a) * 1.25, q = Math.sin(a) * 1.25; m.quad('shrub', [px - c, y + .5, pz - q], [px + c, y + .5, pz + q], [px + c, y + .5 + hgt, pz + q], [px - c, y + .5 + hgt, pz - q], 0xffffff, [[0, 0], [1, 0], [1, 1], [0, 1]]); }
    if (i % 2) continue;
    const tx = px + 3, tz = pz + 1.6;
    fine.tube('metal', tx, tz, y, y + .72, .05, .05, DARK, 8); fine.tube('metal', tx, tz, y + .7, y + .75, .55, .55, DARK, 16);
    fine.post('metal', tx, tz, y + .74, y + .755, .9, .9, along, DARK);
    for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 2; fine.tube('metal', tx + Math.cos(a) * .95, tz + Math.sin(a) * .95, y, y + .45, .17, .17, DARK, 10); fine.post('metal', tx + Math.cos(a) * .95, tz + Math.sin(a) * .95, y + .45, y + .46, .24, .24, along, DARK); }
  }
  // Columns under the plazas at both ends.
  for (const [x, z] of upper.posts || []) {
    const y = upper.heightAt(x, z) - .4, w = S(x, z) > 0;
    m.tube(w ? 'paint' : 'concrete', x, z, footing(x, z), y, .3, .3, w ? 0xd9d9d4 : CONCRETE, 12);
  }
  return [m, fine];
}

// --------------------------------------------------------------------------- other river bridges

/** Frame along a measured centre line [[x, z, half width], …]. */
function axisFrame(axis, deck) {
  const at = [0];
  for (let i = 1; i < axis.length; i++) at.push(at[i - 1] + Math.hypot(axis[i][0] - axis[i - 1][0], axis[i][1] - axis[i - 1][1]));
  const len = at[at.length - 1];
  const frame = (s) => {
    const q = Math.max(0, Math.min(len, s));
    let i = at.findIndex((v) => v >= q); i = Math.max(1, i);
    const f = (q - at[i - 1]) / (at[i] - at[i - 1] || 1), a = axis[i - 1], b = axis[i];
    const a0 = axis[Math.max(0, i - 3)], b0 = axis[Math.min(axis.length - 1, i + 2)], l = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
    return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, half: a[2] + (b[2] - a[2]) * f, d: [(b0[0] - a0[0]) / l, (b0[1] - a0[1]) / l] };
  };
  const P = (s, t, y) => { const f = frame(s); return [f.x - f.d[1] * t, y, f.z + f.d[0] * t]; };
  return { len, frame, P, top: (s, t = 0) => { const p = P(s, t, 0); return deck.heightAt(p[0], p[2]); } };
}

function tenthAvenue(deck) {
  const m = new Mesher(), fine = new Mesher(), { len, frame, P, top } = axisFrame(deck.axis, deck), RIB = 5.6;
  const spans = [[143, 28.6], [171.6, 28.6], [200.2, 28.6], [228.8, 28.6], [257.4, 28.6], [286, 87], [373, 87]];
  const land = (s, t) => { const p = P(s, t, 0); return groundAt(p[0], p[2]); };
  for (const [s0, w] of spans) for (const side of [-1, 1]) {
    const t = side * RIB, big = w > 50, crown = top(s0 + w / 2) - 2, spring = big ? -28 : Math.max(crown - 8.5, Math.min(land(s0, t), land(s0 + w, t)) + 1);
    const n = big ? 26 : 12, arch = (f) => crown - (crown - spring) * (2 * f - 1) ** 2, thick = (f) => (big ? 1.5 : .9) + (big ? 1.7 : .7) * Math.abs(2 * f - 1);
    for (let i = 0; i < n; i++) {
      const f = i / n, g = (i + 1) / n;
      m.beam('concrete', P(s0 + w * f, t, arch(f)), P(s0 + w * g, t, arch(g)), 3.6, [thick(f), thick(g)], TAN, { ends: false });
    }
    const cols = big ? 14 : 5;
    for (let i = 1; i < cols; i++) {
      const s = s0 + (w * i) / cols, y = top(s, t) - 1.1, a = arch(i / cols);
      if (y - a > .7) { const p = P(s, t, 0), q = P(s, side * (RIB - 1), 0); m.post('concrete', p[0], p[2], a - .3, y, .8, 3.4, frame(s).d, TAN, { cap: false }); void q; }
    }
  }
  const beams = (s, w = .7, h = 1) => { // straight across, below the lowest point of the crowned slab
    const e = Math.min(frame(s).half, 11.5) - .3; let y = Infinity;
    for (let t = -e; t <= e; t += e / 4) y = Math.min(y, top(s, t) - .32);
    m.beam('concrete', P(s, -e, y), P(s, e, y), w, h, TAN);
  };
  for (let s = 143; s < 460; s += 6.2) beams(s);
  // River and bank piers under the arches, then plain bents on the approaches.
  for (const s of [143, 171.6, 200.2, 228.8, 257.4, 286, 373, 460]) for (const side of [-1, 1]) {
    const big = s >= 286, p = P(s, side * RIB, 0), y = top(s) - 1.2, d = frame(s).d, g = footing(p[0], p[2]);
    if (big) { m.post('concrete', p[0], p[2], g, -14, 8.4, 5, d, TAN, { len1: 7, wid1: 4.4 }); m.post('concrete', p[0], p[2], -14.2, y, 3, 3.8, d, TAN, { len1: 2.6 }); } else m.post('concrete', p[0], p[2], g, y, 2.4, 3.8, d, TAN, { len1: 1.9 });
    if (s === 373 && side > 0) { const c = P(s, 0, 0); m.post('concrete', c[0], c[2], riverLevel() - 4, riverLevel() + 2, 11, 19, d, TAN); }
  }
  for (const s of [14, 30, 46, 62, 78, 94, 110, 126.5, 480, 500, 520, 540, 560, 580, 600, 620]) {
    if (s > len - 8) continue;
    const e = Math.min(frame(s).half - 1, 9.5), y = top(s) - 1.4;
    m.beam('concrete', P(s, -e, y), P(s, e, y), 1.1, 1.1, TAN);
    for (const t of [-e * .62, e * .62]) { const p = P(s, t, 0), g = footing(p[0], p[2]); if (y - g > 1.5) m.post('concrete', p[0], p[2], g, y - 1, 1.1, 1.4, frame(s).d, TAN, { cap: false }); }
  }
  for (const [s0, s1] of [[2, 143], [460, len - 2]]) for (const f of [-.75, -.38, 0, .38, .75]) for (let s = s0; s < s1; s += 8) {
    const e = Math.min(s1, s + 8), h = (q) => f * Math.min(frame(q).half, 11);
    m.beam('concrete', P(s, h(s), top(s) - .3), P(e, h(e), top(e) - .3), .55, 1.3, TAN, { ends: false });
  }
  for (const s of [3, 143, 286, 373, 460, len - 3]) { const e = Math.min(frame(s).half, 11.5) - .5; deckJoint(fine, P(s, -e, top(s, -e)), P(s, e, top(s, e))); }
  bigDeck(m, fine, deck, { style: 'parapet', height: 1.4, hex: 0x4a4d50 });
  for (let s = 12; s < len; s += 29) for (const side of [-1, 1]) streetLamp(m, P(s, side * (Math.min(frame(s).half, 11) - .5), 0), top(s, side * 9) + .85, frame(s).d, side);
  return [m, fine];
}

/** Steel finger joint across a deck from A to B (points on its surface). */
function deckJoint({ small: fine }, A, B) {
  const l = Math.hypot(B[0] - A[0], B[2] - A[2]) || 1, d = [(B[0] - A[0]) / l, (B[2] - A[2]) / l], n = [-d[1], d[0]];
  const at = (f, o, y = .012) => [A[0] + (B[0] - A[0]) * f + n[0] * o, A[1] + (B[1] - A[1]) * f + y, A[2] + (B[2] - A[2]) * f + n[1] * o];
  const strip = (a, b, y, hex, mat) => { for (let k = 0; k < 6; k++) fine.quad(mat, at(k / 6, b, y), at((k + 1) / 6, b, y), at((k + 1) / 6, a, y), at(k / 6, a, y), hex); };
  strip(-.32, .32, .01, 0x9a958a, 'concrete'); strip(-.13, .13, .014, 0x5c6164, 'metal'); strip(-.025, .025, .018, 0x0c0d0e, 'roof');
}

/** Gully beside the parapet, and the pipe that carries it down past the slab. */
function deckDrain({ small: fine }, deck, x, z, [ox, oz]) {
  const y = deck.heightAt(x, z), at = (u, v, h) => [x - oz * u + ox * v, y + h, z + ox * u + oz * v];
  fine.quad('roof', at(-.3, .17, .014), at(.3, .17, .014), at(.3, -.17, .014), at(-.3, -.17, .014), 0x17191a);
  fine.quad('roof', at(-.3, -.17, .014), at(.3, -.17, .014), at(.3, .17, .014), at(-.3, .17, .014), 0x17191a);
  for (let k = -3; k <= 3; k++) { const a = at(k * .085, -.16, .024), b = at(k * .085, .16, .024); fine.beam('metal', a, b, .035, .012, 0x55585a, { bottom: false }); }
  fine.tube('metal', x, z, y - 1.5, y - .3, .09, .09, 0x6c7072, 8);
}

/** Slab, edges and railings shared by the road bridges. */
function bigDeck(m, fine, deck, rail, slab = .3, edge = [[0, .55, 'concrete', PALE]]) {
  deckFace(m, 'road', deck, 0, 0xffffff);
  deckFace(m, 'concrete', deck, slab, 0x7d7971, true);
  for (const run of openEdges(deck)) {
    fascia(m, deck, run, edge); railing(m, fine, deck, run, rail);
    for (let i = 5; i < run.out.length; i += 13) { const [ox, oz] = run.out[i], p = run.pts[i]; deckDrain(fine, deck, p[0] - ox * .75, p[1] - oz * .75, [ox, oz]); }
    // Panel joints in the parapet.
    if (rail.style === 'parapet') for (let i = 2; i < run.out.length; i += 3) {
      const [ox, oz] = run.out[i], p = run.pts[i], y = deck.heightAt(...p), d = [-oz * .012, ox * .012];
      for (const o of [.012, -.312]) { const x = p[0] + ox * o, z = p[1] + oz * o, q = [[x - d[0], y, z - d[1]], [x + d[0], y, z + d[1]], [x + d[0], y + .84, z + d[1]], [x - d[0], y + .84, z - d[1]]]; fine.small.quad('roof', ...q, 0x4a4842); fine.small.quad('roof', q[1], q[0], q[3], q[2], 0x4a4842); }
    }
  }
}

function streetLamp(m, [x, , z], y, d, side) {
  m.tube('metal', x, z, y, y + 8.5, .1, .06, 0x9ba0a3, 8);
  const ix = d[1] * side, iz = -d[0] * side; // towards the road
  m.bar('metal', [x, y + 8.4, z], [x + ix * 1.8, y + 8.7, z + iz * 1.8], .07, 0x9ba0a3);
  m.beam('metal', [x + ix * 1.6, y + 8.72, z + iz * 1.6], [x + ix * 2.3, y + 8.72, z + iz * 2.3], .28, .12, 0x9ba0a3);
  m.quad('lamp', [x + ix * 1.7 - d[0] * .1, y + 8.59, z + iz * 1.7 - d[1] * .1], [x + ix * 2.25 - d[0] * .1, y + 8.59, z + iz * 2.25 - d[1] * .1], [x + ix * 2.25 + d[0] * .1, y + 8.59, z + iz * 2.25 + d[1] * .1], [x + ix * 1.7 + d[0] * .1, y + 8.59, z + iz * 1.7 + d[1] * .1], 0xffffff);
}

/** Smooth white box girders of the St Anthony Falls bridge, deepest at the piers. */
function saintAnthonyFalls(deck) {
  const m = new Mesher(), fine = new Mesher(), { len, frame, P, top } = axisFrame(deck.axis, deck);
  const near = (x, z) => { let b = 0, d = Infinity; for (let s = 0; s < len; s += 2) { const p = P(s, 0, 0), e = Math.hypot(p[0] - x, p[2] - z); if (e < d) { d = e; b = s; } } return b; };
  const piers = [near(-947, -636), near(-964, -540), near(-1002, -394), near(-1024, -318)];
  const WHITE = 0xd6d3ca;
  const depth = (s) => piers.reduce((h, p, i) => { const big = i === 1 || i === 2, r = big ? 60 : 30, q = Math.max(0, 1 - Math.abs(s - p) / r); return Math.max(h, 3.3 + (big ? 4.3 : 1.2) * q * q); }, 3.3);
  for (let s = 0; s < len - 1; s += 7) {
    const e = Math.min(len, s + 7);
    for (const f of [-.74, -.27, .27, .74]) {
      // Each box: sloping webs, flat bottom.
      const row = (q) => { const h = frame(q).half * f, y = top(q, h) - .25, d = depth(q); return [P(q, h - 5.4, y - .3), P(q, h - 3.6, y - d), P(q, h + 3.6, y - d), P(q, h + 5.4, y - .3)]; };
      const A = row(s), B = row(e);
      for (let k = 0; k < 3; k++) m.quad('concrete', A[k], B[k], B[k + 1], A[k + 1], WHITE);
    }
  }
  for (const [i, s] of piers.entries()) for (const f of [-.74, -.27, .27, .74]) {
    const h = frame(s).half * f, p = P(s, h, 0), y = top(s, h) - .25 - depth(s), g = footing(p[0], p[2]), d = frame(s).d, mid = g + (y - g) * .45, big = i === 1 || i === 2, l = big ? 4 : 2.4;
    if (y - g < 1) continue;
    m.post('concrete', p[0], p[2], g, mid, l * 1.25, 6.4, d, WHITE, { len1: l * .85, wid1: 5, cap: false });
    m.post('concrete', p[0], p[2], mid, y, l * .85, 5, d, WHITE, { len1: l * 1.4, wid1: 7, cap: false });
    if (big && f < 0) { const c = P(s, h / 2, 0); m.post('concrete', c[0], c[2], g, Math.max(g + 1.5, riverLevel() + 5), 8, frame(s).half * .8, d, WHITE); }
  }
  bigDeck(m, fine, deck, { style: 'parapet', height: .86 }, .28, [[0, .6, 'concrete', WHITE]]);
  for (const t of [-1.2, 1.2]) for (let s = 0; s < len - 6; s += 6) { const e = s + 6; m.beam('concrete', P(s, t, top(s, t) + .85), P(e, t, top(e, t) + .85), .4, .85, PALE, { ends: false, bottom: false }); }
  return [m, fine];
}

/** Northern Pacific Bridge No. 9: two steel deck trusses on stone piers, steel towers on the banks. */
function bridgeNine(deck) {
  const m = new Mesher(), fine = new Mesher(), { len, P, top, frame } = axisFrame(deck.axis, deck), RUST = 0x3d3733, STONE = 0xa39a86;
  const TOPY = -10.2, LOW = -22.8;
  for (const [s0, s1] of [[52, 126.5], [126.5, 200]]) {
    const n = 8, w = (s1 - s0) / n, S = (i) => s0 + w * i;
    for (const t of [-4.3, 4.3]) {
      m.beam('metal', P(S(1), t, TOPY + .3), P(S(n - 1), t, TOPY + .3), .5, .6, RUST);
      m.beam('metal', P(S(0), t, LOW + .3), P(S(n), t, LOW + .3), .5, .55, RUST);
      m.bar('metal', P(S(0), t, LOW), P(S(1), t, TOPY), .5, RUST); m.bar('metal', P(S(n), t, LOW), P(S(n - 1), t, TOPY), .5, RUST);
      for (let i = 1; i < n; i++) {
        m.bar('metal', P(S(i), t, LOW), P(S(i), t, TOPY), .32, RUST);
        if (i < n / 2) m.bar('metal', P(S(i), t, TOPY), P(S(i + 1), t, LOW), .3, RUST); else if (i > n / 2) m.bar('metal', P(S(i), t, TOPY), P(S(i - 1), t, LOW), .3, RUST);
      }
    }
    for (let i = 0; i <= n; i++) {
      const y = i % n ? TOPY : LOW;
      m.beam('metal', P(S(i), -4.3, LOW + .2), P(S(i), 4.3, LOW + .2), .3, .4, RUST);
      if (i % n) { m.beam('metal', P(S(i), -4.4, TOPY + .1), P(S(i), 4.4, TOPY + .1), .4, .9, RUST); m.bar('metal', P(S(i), -4.3, y), P(S(i), 4.3, LOW), .16, RUST); m.bar('metal', P(S(i), 4.3, y), P(S(i), -4.3, LOW), .16, RUST); }
      if (i < n) { fine.bar('metal', P(S(i), -4.3, LOW), P(S(i + 1), 4.3, LOW), .16, RUST); fine.bar('metal', P(S(i), 4.3, LOW), P(S(i + 1), -4.3, LOW), .16, RUST); }
    }
  }
  for (const t of [-2.6, 0, 2.6]) for (let s = 0; s < len - 2; s += 6) { // stringers over the trusses, deep girders beyond them
    const e = Math.min(len, s + 6), deep = s < 48 || s > 204;
    if (deep && !t) continue;
    m.beam('metal', P(s, t, top(s) - .3), P(e, t, top(e) - .3), .4, deep ? 3 : 1.1, RUST, { ends: false });
  }
  for (const [s, y] of [[50.5, LOW - 1.4], [126.5, LOW - 1.6], [201.5, LOW - 1.4]]) {
    const p = P(s, 0, 0), g = footing(p[0], p[2]);
    m.post('concrete', p[0], p[2], g, y, 4.6, 12.6, frame(s).d, STONE, { len1: 3, wid1: 11 });
    m.post('concrete', p[0], p[2], y, y + .6, 3.6, 11.6, frame(s).d, STONE);
    for (const t of [-4.3, 4.3]) { const q = P(s, t, 0); m.post('metal', q[0], q[2], y + .6, LOW + .1, 1.4, 1, frame(s).d, RUST); }
    if (s === 126.5) m.post('concrete', p[0], p[2], g, riverLevel() + 2.4, 13, 17, frame(s).d, STONE, { len1: 8.5, wid1: 14 });
    else { for (const t of [-2.6, 2.6]) { const q = P(s, t, 0); m.post('metal', q[0], q[2], y + .6, top(s) - 1.3, .5, .5, frame(s).d, RUST); } }
  }
  for (const s of [22, 30, 228, 236, 256, 264]) {
    for (const side of [-1, 1]) { const a = P(s, side * 4.2, 0), g = groundAt(a[0], a[2]); if (g < top(s) - 4) { m.bar('metal', P(s, side * 4.4, g - .3), P(s, side * 2.6, top(s) - 3.3), .45, RUST); m.post('concrete', a[0], a[2], g - 1, g + .5, 1.4, 1.4, frame(s).d, STONE); } }
    const g = groundAt(P(s, 0, 0)[0], P(s, 0, 0)[2]), y = top(s) - 3.3, h = y - g;
    if (h > 3) for (const [a, b] of [[.05, .5], [.5, .95]]) for (const k of [-1, 1]) m.bar('metal', P(s, k * (4.4 - 1.8 * a), g + h * a), P(s, -k * (4.4 - 1.8 * b), g + h * b), .16, RUST);
  }
  deckFace(m, 'concrete', deck, 0, 0xa49e92);
  deckFace(m, 'concrete', deck, .3, 0x77736b, true);
  for (const run of openEdges(deck)) { fascia(m, deck, run, [[0, .4, 'concrete', CONCRETE]]); railing(m, fine, deck, run, { height: 1.35, hex: 0x3a3d3f }); }
  return [m, fine];
}

function dartmouth(deck) {
  const m = new Mesher(), fine = new Mesher(), { len, frame, P, top } = axisFrame(deck.axis, deck);
  for (let s = 0; s < len - 1; s += 6) { const e = Math.min(len, s + 6); for (const f of [-.8, -.5, -.18, .18, .5, .8]) m.beam('paint', P(s, frame(s).half * f, top(s, frame(s).half * f) - .3), P(e, frame(e).half * f, top(e, frame(e).half * f) - .3), 1.5, 2.6, 0x6f7f86, { ends: false }); }
  for (let s = 30; s < len; s += 100) {
    const p = P(s, 0, 0), w = frame(s).half, g = footing(p[0], p[2]), y = top(s) - 2.9;
    if (y - g < 4) continue;
    for (const f of [-.55, .55]) { const q = P(s, w * f, 0); m.post('concrete', q[0], q[2], g, y - 3, 3, 3.6, frame(s).d, CONCRETE, { cap: false }); m.post('concrete', q[0], q[2], y - 3, y, 2.4, 3.6, frame(s).d, CONCRETE, { wid1: w * .85 }); }
  }
  bigDeck(m, fine, deck, { style: 'parapet', height: 1.3 });
  return [m, fine];
}

// --------------------------------------------------------------------------- overpasses and footbridges

function overpass(deck) {
  const m = new Mesher(), fine = new Mesher(), rail = deck.kind === 'over' && deck.use === 'rail';
  const beam = rail ? 0x4b4642 : 0xa9a498, y = deck.heightAt;
  for (const [ax, az, bx, bz] of deck.girders || []) {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 6));
    for (let k = 0; k < n; k++) {
      const p = [ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n], q = [ax + ((bx - ax) * (k + 1)) / n, az + ((bz - az) * (k + 1)) / n];
      if (y(...p) - groundAt(...p) < .4 && y(...q) - groundAt(...q) < .4) continue;
      m.beam(rail ? 'metal' : 'concrete', [p[0], y(...p) - .28, p[1]], [q[0], y(...q) - .28, q[1]], .5, 1.05, beam, { ends: false });
    }
  }
  for (const [ax, az, bx, bz] of deck.bents || []) {
    const l = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(l / 5.5)), d = [(bx - ax) / l, (bz - az) / l];
    m.beam('concrete', [ax, y(ax, az) - 1.3, az], [bx, y(bx, bz) - 1.3, bz], 1.1, 1, CONCRETE);
    for (let k = 0; k < n; k++) {
      const f = (k + .5) / n, x = ax + (bx - ax) * f, z = az + (bz - az) * f, g = footing(x, z), t = y(x, z) - 2.2;
      if (t - g > .8) m.post('concrete', x, z, g, t, .95, .95, d, CONCRETE, { cap: false });
    }
  }
  // Diaphragms between the girders, bearings on the bents, expansion joints over the ends and the bents.
  const G = deck.girders || [];
  for (let g = 0; g + 1 < G.length; g++) {
    const [ax, az, bx, bz] = G[g], [cx, cz, dx, dz] = G[g + 1], L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(L / 7.5));
    for (let k = 0; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n, l2 = (dx - cx) ** 2 + (dz - cz) ** 2, f = ((x - cx) * (dx - cx) + (z - cz) * (dz - cz)) / l2;
      if (f < 0 || f > 1) continue;
      const X = cx + (dx - cx) * f, Z = cz + (dz - cz) * f;
      if (Math.hypot(X - x, Z - z) > 5 || y(x, z) - groundAt(x, z) < 1.6) continue;
      fine.beam(rail ? 'metal' : 'concrete', [x, y(x, z) - .3, z], [X, y(X, Z) - .3, Z], .28, .8, beam, { ends: false });
    }
  }
  for (const [ax, az, bx, bz] of rail ? [] : deck.bents || []) deckJoint(fine, [ax, y(ax, az), az], [bx, y(bx, bz), bz]);
  // Abutments: paved slope between cheek walls, the bearing wall above it (build_walls.py).
  for (const { p: q, y: h, side } of deck.abut || []) {
    const P = q.map(([x, z], i) => [x, h[i], z]), mix = (a, b, f) => a.map((v, k) => v + (b[k] - v) * f), up = (a, d) => [a[0], a[1] + d, a[2]];
    const front = (mat, a, b, c, d, hex) => { // whichever way round shows from above
      const ny = (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]); if (ny > 0) m.quad(mat, a, b, c, d, hex); else m.quad(mat, d, c, b, a, hex);
    };
    front('concrete', P[3], P[2], P[1], P[0], 0xa39f95);
    const len = Math.hypot(P[1][0] - P[0][0], P[1][2] - P[0][2]), n = Math.max(1, Math.round(len / 3)), run = Math.hypot(P[3][0] - P[0][0], P[3][2] - P[0][2]), k = Math.max(1, Math.round(run / 2.5));
    for (let i = 1; i < n; i++) fine.small.beam('roof', up(mix(P[3], P[2], i / n), .006), up(mix(P[0], P[1], i / n), .006), .03, .02, 0x55514a, { ends: false, bottom: false });
    for (let i = 1; i < k; i++) fine.small.beam('roof', up(mix(P[3], P[0], i / k), .006), up(mix(P[2], P[1], i / k), .006), .03, .02, 0x55514a, { ends: false, bottom: false });
    m.beam('concrete', up(P[3], .12), up(P[2], .12), .4, .8, CONCRETE);
    const T = [P[0], P[1]].map((c) => [c[0], y(c[0], c[2]) - .3, c[2]]);
    m.beam('concrete', T[0], T[1], .9, [T[0][1] - P[0][1] + .6, T[1][1] - P[1][1] + .6], CONCRETE);
    m.beam('concrete', up(P[0], .55), up(P[1], .55), 1.7, 1, 0xa9a498); // bearing shelf
    [[P[3], P[0]], [P[2], P[1]]].forEach(([a, b], s) => { for (let i = 0; i < 4; i++) { const u = mix(a, b, i / 4), v = mix(a, b, (i + 1) / 4), tu = Math.max(u[1] + .2, Math.min(side[s][i] + .15, u[1] + 2.5)), tv = Math.max(v[1] + .2, Math.min(side[s][i + 1] + .15, v[1] + 2.5)); m.beam('concrete', [u[0], tu, u[2]], [v[0], tv, v[2]], .3, [tu - u[1] + 1, tv - v[1] + 1], CONCRETE); } });
  }
  bigDeck(m, fine, deck, { style: 'parapet', height: Math.max(1.1, deck.fence), fence: deck.fence > 1.6 ? deck.fence : 0, hex: 0x5a5e61 });
  return [m, fine];
}

function footbridge(deck) {
  const m = new Mesher(), fine = new Mesher(), plaza = deck.kind === 'plaza';
  if (deck.kind === 'board') {
    deckFace(m, 'roof', deck, 0, 0x8a7b66);
    for (const run of openEdges(deck)) { fascia(m, deck, run, [[0, .4, 'roof', 0x6b5e4d]]); railing(m, fine, deck, run, { hex: 0x55585a }); }
    return [m, fine];
  }
  deckFace(m, plaza ? 'paver' : 'concrete', deck, 0, plaza ? 0xb7a992 : 0xaea99e);
  deckFace(m, 'concrete', deck, plaza ? .45 : .75, 0x8a867d, true);
  const link = deck.fence > 1.6;
  for (const run of openEdges(deck)) {
    fascia(m, deck, run, [[0, plaza ? .7 : .85, 'concrete', PALE]]);
    railing(m, fine, deck, run, { height: 1.1, fence: link ? deck.fence : 0, hex: plaza ? 0x3a3d3f : 0xb9bcbe });
  }
  for (const [x, z] of deck.posts || []) m.tube('concrete', x, z, footing(x, z), deck.heightAt(x, z) - .6, plaza ? .3 : .45, plaza ? .3 : .45, CONCRETE, 14);
  return [m, fine];
}

/** A paved terrace on solid ground, held by retaining walls down to the land around it. */
function terrace(deck) {
  const m = new Mesher(), fine = new Mesher(), y = deck.heightAt;
  deckFace(m, 'paver', deck, 0, 0xc4bdae);
  // Leave gaps where the outside stairs arrive.
  const arrives = DATA.stairs.flatMap((s) => [[s.p[0], s.y[0], s.w], [s.p[s.p.length - 1], s.y[1], s.w]]).filter(([p, h]) => Math.abs(h - y(...p)) < .5);
  for (const run of openEdges(deck, .8)) {
    run.out.forEach(([ox, oz], i) => {
      const a = run.pts[i], b = run.pts[i + 1], drop = (p) => Math.max(.5, y(...p) - groundAt(p[0] + ox * .8, p[1] + oz * .8) + .7);
      m.beam('concrete', [a[0], y(...a) + .02, a[1]], [b[0], y(...b) + .02, b[1]], .34, [drop(a), drop(b)], CONCRETE, { bottom: false });
    });
    let part = null;
    const parts = [];
    run.out.forEach((o, i) => {
      const a = run.pts[i], b = run.pts[i + 1], x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2;
      if (arrives.some(([p, , w]) => Math.hypot(p[0] - x, p[1] - z) < w / 2 + .4)) { part = null; return; }
      if (!part) parts.push((part = { pts: [a], out: [] }));
      part.pts.push(b); part.out.push(o);
    });
    for (const q of parts) {
      if (!deck.parapet) railing(m, fine, deck, q, { height: 1.07, hex: 0x3a3d3f });
      else q.out.forEach((o, i) => { // brick with a concrete coping
        const a = q.pts[i], b = q.pts[i + 1], at = (p, h) => [p[0], y(...p) + h, p[1]];
        m.beam(deck.parapet === 2 ? 'concrete' : 'brick', at(a, .82), at(b, .82), .3, .84, deck.parapet === 2 ? CONCRETE : 0x9a6a55, { ends: i === 0 || i === q.out.length - 1 });
        m.beam('concrete', at(a, .92), at(b, .92), .38, .1, PALE, { ends: i === 0 || i === q.out.length - 1 });
      });
    }
  }
  return [m, fine];
}

// --------------------------------------------------------------------------- skyways

const LOOKS = {
  // wall below the glass, frame, glass tint, glass from/to as a share of the storey, mullion spacing
  steel: { frame: 0x5b6165, panel: 0x7f8689, from: .08, to: .92, step: 1.5 },
  glass: { frame: 0x3b4145, panel: 0x6f777b, from: .1, to: .9, step: 1.4 },
  metal: { frame: 0x54595c, panel: 0x9a9c98, from: .32, to: .84, step: 1.6 },
  brick: { frame: 0x3d3a36, panel: 0x8a5a45, from: .34, to: .8, step: 1.7, wall: 'brick' },
  truss: { frame: 0xc9ccca, panel: 0xb5b8b6, from: .1, to: .9, step: 3.2 },
  vault: { frame: 0x4a5054, panel: 0x7a8184, from: .05, to: 1, step: 1.5 },
  barrel: { frame: 0x3b4145, panel: 0x7c6a58, from: .16, to: 1, step: 1.45 }
};

function skyway(sw) {
  const m = new Mesher(), fine = new Mesher(), L = LOOKS[sw.look];
  const [ax, az] = sw.a, [bx, bz] = sw.b, len = Math.hypot(bx - ax, bz - az), d = [(bx - ax) / len, (bz - az) / len], half = sw.w / 2;
  const P = (s, t, y) => [ax + d[0] * s - d[1] * t, y, az + d[1] * s + d[0] * t];
  const mix = ([p, q], s) => p + (q - p) * (s / len);
  const SLAB = .75, ROOF = .55, wall = L.wall || 'metal';
  const vault = sw.look === 'vault', barrel = sw.look === 'barrel';
  // Side walls stop here; vaults carry on in glass above.
  const eave = (s) => mix(sw.roof, s) - (vault ? 3.35 : barrel ? 1.35 : 0);
  const strip = (mat, t, y0, y1, hex, target = m, s0 = 0, s1 = len) => {
    const side = Math.sign(t), q = [P(s0, t, y0(s0)), P(s1, t, y0(s1)), P(s1, t, y1(s1)), P(s0, t, y1(s0))];
    target.quad(mat, ...(side > 0 ? q : [q[1], q[0], q[3], q[2]]), hex);
  };
  const storey = (k, f) => (s) => { const lo = mix(sw.base, s), hi = eave(s) - (vault || barrel ? 0 : ROOF), h = (hi - lo) / sw.floors, y = lo + h * k; return f < 0 ? y : y + SLAB + (h - SLAB) * f; };

  for (let k = 0; k < sw.floors; k++) {
    const lo = storey(k, -1), sill = storey(k, L.from), head = storey(k, L.to), end = storey(k, 1), floor = storey(k, 0);
    for (const side of [-1, 1]) {
      strip(wall, side * half, lo, sill, L.panel);
      strip('glass', side * (half - .06), sill, head, 0x93a9b0);
      if (L.to < 1) strip(wall, side * half, head, end, L.panel);
      strip(wall, -side * (half - .16) * -1, lo, floor, L.panel);
      // Inner face, so the parapet has thickness when seen through the glass.
      const q = [P(0, side * (half - .14), floor(0)), P(len, side * (half - .14), floor(len)), P(len, side * (half - .14), sill(len)), P(0, side * (half - .14), sill(0))];
      m.quad('roof', ...(side > 0 ? [q[1], q[0], q[3], q[2]] : q), 0xbdb8ac);
      m.beam('metal', P(0, side * half, sill(0) + .04), P(len, side * half, sill(len) + .04), .14, .08, L.frame);
      m.beam('metal', P(0, side * half, head(0) + .02), P(len, side * half, head(len) + .02), .14, .08, L.frame);
      const n = Math.max(2, Math.round(len / L.step));
      for (let i = 0; i <= n; i++) {
        const s = Math.max(.05, Math.min(len - .05, (len * i) / n)), p = P(s, side * (half - .03), 0), major = i % 4 === 0 || i === n;
        (major ? m : fine).post('metal', p[0], p[2], sill(s), head(s), major ? .16 : .06, major ? .16 : .1, d, L.frame, { cap: false });
        if (sw.look === 'truss' && i < n) {
          const e = (len * (i + 1)) / n, up = i % 2 === 0;
          m.bar('paint', P(s, side * (half - .22), up ? sill(s) : head(s)), P(e, side * (half - .22), up ? head(e) : sill(e)), .18, 0xd7dad8);
        }
      }
      if (sill !== head && sw.look !== 'brick') fine.beam('metal', P(0, side * half, sill(0) + (head(0) - sill(0)) * .32), P(len, side * half, sill(len) + (head(len) - sill(len)) * .32), .09, .05, L.frame, { ends: false });
    }
    // Floor slab, ceiling and lights.
    m.quad('concrete', P(0, half, lo(0)), P(0, -half, lo(0)), P(len, -half, lo(len)), P(len, half, lo(len)), 0x8f8c86);
    if (!k) { // seen from the street: edge beams, soffit panel joints, a drip groove and small downlights
      for (const side of [-1, 1]) {
        m.beam('metal', P(0, side * (half - .12), lo(0) + .02), P(len, side * (half - .12), lo(len) + .02), .24, .2, L.frame, { ends: false });
        fine.small.beam('roof', P(0, side * (half - .34), lo(0) + .004), P(len, side * (half - .34), lo(len) + .004), .025, .012, 0x2a2b2b, { ends: false });
      }
      const n = Math.max(2, Math.round(len / 3));
      for (let i = 1; i < n; i++) {
        const s = (len * i) / n, y = lo(s);
        fine.small.beam('roof', P(s, -half + .25, y + .004), P(s, half - .25, y + .004), .022, .012, 0x3a3936, { ends: false });
        if (i % 2) { const p = P(s - len / n / 2, 0, 0); fine.post('metal', p[0], p[2], y - .05, y, .34, .34, d, 0x2c2f31); fine.quad('lamp', P(s - len / n / 2 - .12, .12, y - .055), P(s - len / n / 2 - .12, -.12, y - .055), P(s - len / n / 2 + .12, -.12, y - .055), P(s - len / n / 2 + .12, .12, y - .055), 0xffffff); }
      }
    }
    m.quad('roof', P(0, half - .1, floor(0)), P(len, half - .1, floor(len)), P(len, -half + .1, floor(len)), P(0, -half + .1, floor(0)), 0x6f6a62);
    if (!vault && !barrel) {
      m.quad('roof', P(0, -half + .1, end(0) - .02), P(len, -half + .1, end(len) - .02), P(len, half - .1, end(len) - .02), P(0, half - .1, end(0) - .02), 0xd2cfc6);
      for (let s = 1.5; s < len - 1.2; s += 3) fine.quad('strip', P(s, -.12, end(s) - .05), P(s + 1.2, -.12, end(s + 1.2) - .05), P(s + 1.2, .12, end(s + 1.2) - .05), P(s, .12, end(s) - .05), 0xffffff);
    }
  }
  if (vault || barrel) {
    // Glazed roof: sloped sides to a flat ridge, or a round arch.
    const rise = (s) => mix(sw.roof, s) - eave(s), arc = vault ? [[half, 0], [half * .4, 1], [-half * .4, 1], [-half, 0]] : Array.from({ length: 9 }, (_, i) => [Math.cos((i / 8) * Math.PI) * half, Math.sin((i / 8) * Math.PI)]);
    for (let i = 0; i < arc.length - 1; i++) {
      const [t0, h0] = arc[i], [t1, h1] = arc[i + 1], at = (s, t, h) => P(s, t, eave(s) + rise(s) * h), flat = vault && i === 1;
      m.quad(flat ? 'metal' : 'glass', at(0, t0, h0), at(len, t0, h0), at(len, t1, h1), at(0, t1, h1), flat ? L.panel : 0x93a9b0);
      const n = Math.round(len / L.step);
      for (let k = 0; k <= n; k++) { const s = (len * k) / n; (k % 3 ? fine : m).bar('metal', at(s, t0, h0), at(s, t1, h1), k % 3 ? .07 : .14, L.frame); }
      m.bar('metal', at(0, t1, h1), at(len, t1, h1), .08, L.frame);
    }
  } else {
    // Roof slab with a small coping.
    const y = (s) => mix(sw.roof, s), o = half + .06;
    m.quad('roof', P(0, o, y(0) - .12), P(len, o, y(len) - .12), P(len, -o, y(len) - .12), P(0, -o, y(0) - .12), 0x8e8b85);
    for (const side of [-1, 1]) { strip(wall, side * half, (s) => y(s) - ROOF, y, L.panel); m.beam('metal', P(0, side * (half - .04), y(0) + .06), P(len, side * (half - .04), y(len) + .06), .24, .1, L.frame); }
  }
  for (const [s, dir] of [[.02, -1], [len - .02, 1]]) { // closed ends, in case a wall stands a little short
    const q = [P(s, half, mix(sw.base, s)), P(s, -half, mix(sw.base, s)), P(s, -half, eave(s)), P(s, half, eave(s))];
    m.quad(wall, ...(dir < 0 ? [q[1], q[0], q[3], q[2]] : q), L.panel);
  }
  for (const s of sw.posts) for (const side of sw.w > 3.4 ? [-1, 1] : [0]) {
    const p = P(s, side * (half - .35), 0), y = mix(sw.base, s), g = footing(p[0], p[2]);
    if (y - g < 2) continue;
    m.tube('concrete', p[0], p[2], g, y - .5, .32, .32, CONCRETE, 14);
    if (side >= 0) m.beam('concrete', P(s, -half, y), P(s, half, y), .7, .55, CONCRETE);
  }
  return [m, fine];
}

// --------------------------------------------------------------------------- stairs and walls

function staircase(m, fine, st) {
  const pts = st.y[1] >= st.y[0] ? st.p : [...st.p].reverse(), lo = Math.min(...st.y), rise = Math.abs(st.y[1] - st.y[0]);
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const len = at[at.length - 1], half = st.w / 2;
  const frame = (s) => {
    let i = 1; while (i < at.length - 1 && at[i] < s) i++;
    const f = (s - at[i - 1]) / (at[i] - at[i - 1]), a = pts[i - 1], b = pts[i], l = at[i] - at[i - 1];
    return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, d: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] };
  };
  const n = Math.max(2, st.n > 1 && rise / st.n > .1 && rise / st.n < .2 ? st.n : Math.round(rise / .16)), h = rise / n;
  // Treads of about 0.33 m; spare length becomes landings between flights of up to 14 steps.
  const run = Math.min(.36, len / n), flights = len > n * run * 1.2 ? Math.max(1, Math.ceil(n / 14)) : 1, per = Math.ceil(n / flights);
  const gap = flights > 1 ? (len - n * run) / (flights - 1) : 0, lead = flights > 1 ? 0 : (len - n * run) / 2;
  const steps = [];
  for (let i = 0, s = lead; i < n; i++) {
    const landing = (i + 1) % per === 0 && i < n - 1 ? gap : 0;
    steps.push([s, s + run + landing, lo + (i + 1) * h]);
    s += run + landing;
  }
  // The land is a 2 m grid: lift the flight if a bump would swallow it.
  let lift = 0;
  for (const [s, , y] of steps) { const f = frame(s); lift = Math.max(lift, groundAt(f.x, f.z) - y + .06); }
  lift = Math.min(lift, .6);
  const P = (s, t, y) => { const f = frame(Math.min(len, s)); return [f.x - f.d[1] * t, y + lift, f.z + f.d[0] * t]; };
  for (const [s, e, y] of steps) {
    const f = frame((s + e) / 2);
    m.beam('concrete', P(s, 0, y), P(e + .03, 0, y), st.w, Math.max(.45, h * 2, st.solid ? y - groundAt(f.x, f.z) + .3 : 0), 0xa9a498);
    if (e - s < 1) fine.small.quad('roof', P(s + .01, half, y + .006), P(s + .06, half, y + .006), P(s + .06, -half, y + .006), P(s + .01, -half, y + .006), 0x5e5a53);
  }
  const slope = (s) => { const k = steps.find((q) => s <= q[1]) || steps[n - 1]; const f = Math.min(1, Math.max(0, (s - k[0]) / run)); return k[2] - h + h * f; };
  for (const t of [-half - .12, half + .12]) for (let s = 0; s < len; s += 2) {
    const e = Math.min(len, s + 2); m.beam('concrete', P(s, t, slope(s) + .16), P(e, t, slope(e) + .16), .24, .9, CONCRETE, { ends: s === 0 || e === len });
  }
  if (!st.solid) for (let s = 1; s < len; s += 3) { // stilts where the flight stands clear of the slope
    for (const t of [-half + .1, half - .1]) { const p = P(s, t, 0), g = groundAt(p[0], p[2]), y = slope(s) + lift - .4; if (y - g > .5) m.post('metal', p[0], p[2], g - .4, y, .2, .2, frame(s).d, 0x55595c, { cap: false }); }
  }
  for (const end of st.pad || []) { // level landing slab where the flight meets the ground
    const [a, b] = end ? [st.p.at(-2), st.p.at(-1)] : [st.p[1], st.p[0]], l = Math.hypot(b[0] - a[0], b[1] - a[1]), d = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], y = st.y[end] + .012;
    m.beam('concrete', [b[0], y, b[1]], [b[0] + d[0] * 1.2, y, b[1] + d[1] * 1.2], st.w + .24, .4, 0xa9a498, { bottom: false });
  }
  if (!st.rail || rise < .45) return;
  for (const t of st.w > 5.5 ? [-half - .05, 0, half + .05] : [-half - .05, half + .05]) for (let s = 0; s < len - .1; s += 1.6) {
    const e = Math.min(len, s + 1.6);
    m.bar('metal', P(s, t, slope(s) + 1.02), P(e, t, slope(e) + 1.02), .05, 0x55595c);
    fine.bar('metal', P(s, t, slope(s) + .6), P(e, t, slope(e) + .6), .03, 0x55595c);
    const p = P(s, t, 0); fine.post('metal', p[0], p[2], slope(s) + lift, slope(s) + 1.02 + lift, .045, .045, [1, 0], 0x55595c, { cap: false });
  }
}

/** Retaining wall read from the survey. The high ground lies to the left of a → b seen from above (z down). */
function retainingWall(m, fine, w) {
  const FACES = { concrete: ['concrete', 0xb1aca1, PALE], stone: ['rock', 0xb9a88a, 0xb5ab96], block: ['block', 0xa99b88, 0x9c9184], ledge: ['rock', 0xa89a7e, 0] };
  const [mat, hex, capped] = FACES[w.face], capHex = w.under ? 0 : capped, T = w.face === 'concrete' ? .3 : .38, n = w.p.length, normal = [];
  for (let i = 0; i < n; i++) {
    const a = w.p[Math.max(0, i - 1)], b = w.p[Math.min(n - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    normal.push([-(b[1] - a[1]) / l, (b[0] - a[0]) / l]);
  }
  const Q = (to, mat, a, b, c, d, hex, uv) => to.quad(mat, b, a, d, c, hex, uv && [uv[1], uv[0], uv[3], uv[2]]);
  const at = (i, o, y) => [w.p[i][0] + normal[i][0] * o, y, w.p[i][1] + normal[i][1] * o];
  const top = w.p.map((p, i) => { const q = at(i, .7, 0); return Math.max(p[3], groundAt(q[0], q[2])) + (w.under ? -.5 : w.h); });
  const foot = w.p.map((p, i) => { const q = at(i, -.4, 0); return Math.min(p[2], groundAt(q[0], q[2])) - .5; });
  // Cast walls keep level tops that step or ramp gently rather than following every bump.
  const crown = top.map((t, i) => Math.max(t, (top[Math.max(0, i - 1)] + t + top[Math.min(n - 1, i + 1)]) / 3));
  let run = 0;
  for (let i = 0; i < n - 1; i++) {
    const l = Math.hypot(w.p[i + 1][0] - w.p[i][0], w.p[i + 1][1] - w.p[i][1]), ya = crown[i], yb = crown[i + 1], c = capHex ? .02 : 0;
    const u0 = run, u1 = run + l, uv = [[u0, foot[i]], [u1, foot[i + 1]], [u1, yb], [u0, ya]];
    Q(m, mat, at(i, 0, foot[i]), at(i + 1, 0, foot[i + 1]), at(i + 1, 0, yb), at(i, 0, ya), hex, uv);
    Q(m, mat, at(i + 1, T, yb - .7), at(i, T, ya - .7), at(i, T, ya), at(i + 1, T, yb), hex, [[u1, 0], [u0, 0], [u0, .7], [u1, .7]]);
    Q(m, capHex ? 'concrete' : mat, at(i, 0, ya), at(i + 1, 0, yb), at(i + 1, T, yb), at(i, T, ya), hex);
    if (capHex) {
      const h = .11, f = -.05, b = T + .05;
      Q(m, 'concrete', at(i, f, ya), at(i + 1, f, yb), at(i + 1, f, yb + h), at(i, f, ya + h), capHex);
      Q(m, 'concrete', at(i, f, ya + h), at(i + 1, f, yb + h), at(i + 1, b, yb + h), at(i, b, ya + h), capHex);
      Q(m, 'concrete', at(i + 1, b, yb), at(i, b, ya), at(i, b, ya + h), at(i + 1, b, yb + h), capHex);
      Q(fine.small, 'concrete', at(i + 1, f, yb), at(i, f, ya), at(i, c, ya), at(i + 1, c, yb), 0x77736b);
    }
    if (w.face === 'concrete' && Math.floor(run / 6) !== Math.floor((run + l) / 6)) { // contraction joint, with a weep hole at its foot
      const d = [normal[i][1], -normal[i][0]], j = (s, y) => { const q = at(i + 1, -.012, y); return [q[0] + d[0] * s, y, q[2] + d[1] * s]; }, g = foot[i + 1] + .5;
      Q(fine.small, 'roof', j(-.012, g - .1), j(.012, g - .1), j(.012, yb), j(-.012, yb), 0x4b4842);
      if (yb - g > 1) Q(fine.small, 'roof', j(-1.05, g + .22), j(-.97, g + .22), j(-.97, g + .3), j(-1.05, g + .3), 0x24221f);
    }
    // Creeper over some of the older stone and block walls, hanging from the coping.
    if ((w.face === 'stone' || w.face === 'block') && Math.abs(Math.sin(w.p[0][0] * 1.7)) > .62 && ya - foot[i] > 1.6) {
      const v = Math.abs(Math.sin(i * 2.3 + w.p[0][1])), d = (ya - foot[i] - .4) * (.35 + .65 * v);
      if (v > .25) Q(fine, 'shrub', at(i, -.07, ya - d), at(i + 1, -.07, yb - d), at(i + 1, -.1, yb + .16), at(i, -.1, ya + .16), v > .6 ? 0xe8f0d0 : 0xffffff, [[.12, .22], [.88, .22], [.88, .86], [.12, .86]]);
    }
    if (w.rail) {
      const y = [ya + .11, yb + .11], o = T / 2, e = 1 / 1.12;
      Q(fine, 'pickets', at(i, o, y[0] + .1), at(i + 1, o, y[1] + .1), at(i + 1, o, y[1] + 1.02), at(i, o, y[0] + 1.02), 0x25282a, [[u0 * e, 0], [u1 * e, 0], [u1 * e, 1], [u0 * e, 1]]);
      m.beam('metal', at(i, o, y[0] + 1.06), at(i + 1, o, y[1] + 1.06), .06, .05, 0x25282a, { ends: false });
      fine.beam('metal', at(i, o, y[0] + .13), at(i + 1, o, y[1] + .13), .04, .04, 0x25282a, { ends: false });
      const q = at(i, o, 0); m.post('metal', q[0], q[2], y[0] - .05, y[0] + 1.06, .05, .05, [1, 0], 0x25282a, { cap: false });
    }
    run += l;
  }
  for (const [i, turn] of [[0, 1], [n - 1, 0]]) { // closed ends
    const q = [at(i, T, foot[i]), at(i, 0, foot[i]), at(i, 0, crown[i] + (capHex ? .11 : 0)), at(i, T, crown[i] + (capHex ? .11 : 0))];
    Q(m, mat, ...(turn ? q : [q[1], q[0], q[3], q[2]]), hex);
  }
}

/** A split-level plaza edge: ramps, ledges and planted beds as measured blocks (build_bridges.py, courts). */
function court(c) {
  const m = new Mesher(), fine = new Mesher(), STONE = 0xc3b69e, hexes = { ramp: 0xa9a49a, cope: 0xb4afa4, ledge: STONE, seat: STONE, bed: 0x5b4a38, garden: 0xb0aa9e };
  for (const { r: [x0, z0, x1, z1], y: [ya, yb], m: kind } of c.slabs) {
    const hex = hexes[kind], y = (x) => ya + ((yb - ya) * (x - x0)) / (x1 - x0), foot = kind === 'seat' ? 2.4 : .3, n = Math.max(1, Math.round((x1 - x0) / 3));
    const side = kind === 'ledge' || kind === 'seat' ? 'ashlar' : 'concrete', top = kind === 'bed' ? 'roof' : side === 'ashlar' ? 'stone' : 'concrete';
    for (let i = 0; i < n; i++) {
      const a = x0 + ((x1 - x0) * i) / n, b = x0 + ((x1 - x0) * (i + 1)) / n;
      if (kind !== 'garden') m.quad(top, [a, y(a), z1], [b, y(b), z1], [b, y(b), z0], [a, y(a), z0], hex);
      m.quad(side, [a, foot, z1], [b, foot, z1], [b, y(b), z1], [a, y(a), z1], kind === 'bed' ? hexes.cope : hex); m.quad(side, [b, foot, z0], [a, foot, z0], [a, y(a), z0], [b, y(b), z0], kind === 'bed' ? hexes.cope : hex);
      if (i && kind === 'ramp') fine.small.quad('roof', [a - .006, y(a) + .004, z1], [a + .006, y(a) + .004, z1], [a + .006, y(a) + .004, z0], [a - .006, y(a) + .004, z0], 0x6d6961);
      if (i && (kind === 'ledge' || kind === 'seat')) fine.small.quad('roof', [a - .004, ya + .004, z1], [a + .004, ya + .004, z1], [a + .004, ya + .004, z0], [a - .004, ya + .004, z0], 0x7a7060);
    }
    const end = kind === 'bed' ? hexes.cope : hex;
    m.quad(side, [x0, foot, z0], [x0, foot, z1], [x0, ya, z1], [x0, ya, z0], end); m.quad(side, [x1, foot, z1], [x1, foot, z0], [x1, yb, z0], [x1, yb, z1], end);
    if (kind === 'ledge' || kind === 'seat') m.beam('stone', [x0 - .02, ya + .012, (z0 + z1) / 2], [x1 + .02, yb + .012, (z0 + z1) / 2], z1 - z0 + .06, .09, 0xcfc5b0); // cap course
    if (kind === 'garden') for (const z of [z0 + .12, z1 - .12]) m.beam('concrete', [x0, ya + .05, z], [x1, yb + .05, z], .24, .5, 0xc9c5bb);
    if (kind === 'garden') for (const x of [x0 + .12, x1 - .12]) if (!c.slabs.some((q) => q.m === 'garden' && q.r[0] < x + .3 && q.r[2] > x - .3 && q.r !== undefined && (q.r[0] !== x0))) m.beam('concrete', [x, ya + .05, z0], [x, ya + .05, z1], .24, .5, 0xc9c5bb);
  }
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const { r: [x0, z0, x1, z1], y: [y], m: kind } of c.slabs) if (kind === 'bed') for (let x = x0 + .4; x < x1 - .3; x += .55) for (const z of [z0 + .3, z1 - .3]) { // perennials: two crossed cards each
    const w = .42 + rnd() * .22, h = .5 + rnd() * .4, a = rnd() * 3.14, px = x + rnd() * .2, hex = [0xffffff, 0xd9e6b8, 0xf0dcc0][Math.floor(rnd() * 3)];
    for (const b of [a, a + 1.57]) { const c = Math.cos(b) * w, s = Math.sin(b) * w; fine.quad('shrub', [px - c, y - .12, z - s], [px + c, y - .12, z + s], [px + c, y + h, z + s], [px - c, y + h, z - s], hex, [[0, 0], [1, 0], [1, 1], [0, 1]]); }
  }
  for (const [x0, z, x1, ya, yb] of c.rails) { // two-line handrails on posts
    const n = Math.max(1, Math.round((x1 - x0) / 1.9)), y = (x) => ya + ((yb - ya) * (x - x0)) / (x1 - x0);
    for (const h of [.92, .62]) m.bar('metal', [x0, ya + h, z], [x1, yb + h, z], h > .8 ? .045 : .032, 0x54585b);
    for (let i = 0; i <= n; i++) { const x = x0 + ((x1 - x0) * i) / n; fine.post('metal', x, z, y(x) - .05, y(x) + .92, .042, .042, [1, 0], 0x54585b, { cap: false }); }
  }
  return [m, fine];
}

function wall(m, fine, w) {
  if (w.look === 'none') return; // only stops walkers
  if (w.src) return retainingWall(m, fine, w);
  const top = (p) => (w.look === 'retaining' ? p[3] : (p[2] + p[3]) / 2) + w.h, mid = (p) => groundAt(p[0], p[1]);
  for (let i = 0; i < w.p.length - 1; i++) {
    const a = w.p[i], b = w.p[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < .05) continue;
    if (w.look === 'retaining' || w.look === 'wall') {
      const ta = Math.max(top(a), groundAt(a[0], a[1]) + .15), tb = Math.max(top(b), groundAt(b[0], b[1]) + .15), hex = w.stone ? 0xa89c84 : CONCRETE;
      m.beam('concrete', [a[0], ta, a[1]], [b[0], tb, b[1]], .35, [ta - a[2] + .7, tb - b[2] + .7], hex, { bottom: false, ends: i === 0 || i === w.p.length - 2 });
      m.beam('concrete', [a[0], ta + .1, a[1]], [b[0], tb + .1, b[1]], .46, .12, PALE, { ends: i === 0 || i === w.p.length - 2 });
      continue;
    }
    const ya = mid(a), yb = mid(b), hex = w.look === 'guard' ? 0xa7abad : w.look === 'link' ? 0x8d9295 : 0x25282a;
    if (w.look === 'guard') { m.beam('metal', [a[0], ya + .75, a[1]], [b[0], yb + .75, b[1]], .08, .32, hex); m.post('metal', a[0], a[1], ya - .3, ya + .7, .12, .16, [1, 0], hex); continue; }
    const link = w.look === 'link', e = 1 / 1.12;
    fine.quad(link ? 'link' : 'pickets', [a[0], ya + .06, a[1]], [b[0], yb + .06, b[1]], [b[0], yb + w.h, b[1]], [a[0], ya + w.h, a[1]], hex, [[0, 0], [link ? l : l * e, 0], [link ? l : l * e, link ? w.h : 1], [0, link ? w.h : 1]]);
    m.beam('metal', [a[0], ya + w.h + .03, a[1]], [b[0], yb + w.h + .03, b[1]], .05, .05, hex, { ends: false });
    if (!link) fine.beam('metal', [a[0], ya + .14, a[1]], [b[0], yb + .14, b[1]], .04, .04, hex, { ends: false });
    m.post('metal', a[0], a[1], ya - .3, ya + w.h + .06, .07, .07, [1, 0], hex);
  }
}

// --------------------------------------------------------------------------- Green Line

function makeTracks() {
  return DATA.lrt.tracks.map((pts) => {
    // The survey cannot see the road under a plaza, so the land there may be too high: keep the wires below the deck.
    const y = profile(pts).map((h, i) => decksAt(...pts[i]).reduce((v, d) => (d.y > h + 3 ? Math.min(v, d.y - 5.7) : v), h)), at = [0];
    for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, y, at };
  });
}
function onTrack(track, x, z) {
  let best = null;
  for (let i = 1; i < track.pts.length; i++) {
    const a = track.pts[i - 1], b = track.pts[i], dx = b[0] - a[0], dz = b[1] - a[1], f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
    const d = Math.hypot(a[0] + dx * f - x, a[1] + dz * f - z);
    if (!best || d < best.d) best = { d, i, y: track.y[i - 1] + (track.y[i] - track.y[i - 1]) * f, s: track.at[i - 1] + (track.at[i] - track.at[i - 1]) * f };
  }
  return best;
}

/** Overhead line: masts between the tracks (or beside them), contact and messenger wires. */
function overheadLine(tracks, place) {
  const rows = DATA.lrt.masts, POLE = 0x6a7073, WIRE = 0x2b2b2b;
  const masts = tracks.map((t, k) => rows.map((r) => onTrack(t, r[k * 2], r[k * 2 + 1]).s));
  for (let c = 0; c < rows.length; c += 6) {
    const m = new Mesher(), fine = new Mesher();
    rows.slice(c, c + 6).forEach((r) => {
      const [x0, z0, x1, z1] = r, sep = Math.hypot(x1 - x0, z1 - z0) || 1, d = [(x1 - x0) / sep, (z1 - z0) / sep];
      const poles = sep < 8 ? [[(x0 + x1) / 2, (z0 + z1) / 2, 0]] : [[x0 + d[0] * 3, z0 + d[1] * 3, -1], [x1 - d[0] * 3, z1 - d[1] * 3, 1]];
      for (const [x, z, only] of poles) {
        const y = onTrack(tracks[only > 0 ? 1 : 0], x, z).y;
        m.tube('metal', x, z, y - .2, y + 8.2, .13, .09, POLE, 10);
        m.tube('concrete', x, z, y - .3, y + .25, .3, .3, CONCRETE, 10);
        for (const [tx, tz, side] of [[x0, z0, -1], [x1, z1, 1]]) {
          if (only && side !== only) continue;
          m.bar('metal', [x, y + 6.35, z], [tx + d[0] * side * .3, y + 6.35, tz + d[1] * side * .3], .07, POLE);
          fine.bar('metal', [x, y + 7.7, z], [tx, y + 6.4, tz], .025, POLE);
          fine.bar('metal', [x, y + 5.55, z], [tx - d[0] * side * .5, y + 5.3, tz - d[1] * side * .5], .05, POLE);
          fine.bar('metal', [tx - d[0] * side * .5, y + 5.3, tz - d[1] * side * .5], [tx, y + 5.12, tz], .03, POLE);
        }
      }
    });
    place([m, fine]);
  }
  // Under a bridge the messenger wire drops down to clear the girders.
  const clear = (x, z, y) => decksAt(x, z).reduce((h, d) => (d.y > y + 3 ? Math.min(h, d.y - y - 1.45) : h), 9);
  tracks.forEach((t, k) => {
    const M = masts[k], room = t.pts.map((q, i) => Math.max(5.16, clear(q[0], q[1], t.y[i])));
    for (let c = 0; c < t.pts.length - 1; c += 25) {
      const fine = new Mesher();
      for (let i = c; i < Math.min(c + 25, t.pts.length - 1); i++) {
        const sag = (s) => { const j = M.findIndex((v) => v >= s); if (j < 1) return 5.4; const g = M[j] - M[j - 1]; if (g > 42) return 5.4; const f = (s - M[j - 1]) / g; return 5.45 + .85 * (2 * f - 1) ** 2; };
        const a = t.pts[i], b = t.pts[i + 1], ya = t.y[i], yb = t.y[i + 1], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ym = (ya + yb) / 2, sm = (t.at[i] + t.at[i + 1]) / 2, cap = Math.min(room[Math.max(0, i - 1)], room[i], room[i + 1], room[Math.min(room.length - 1, i + 2)]), hang = (q) => Math.min(cap, sag(q));
        fine.bar('metal', [a[0], ya + 5.1, a[1]], [b[0], yb + 5.1, b[1]], .024, WIRE);
        fine.bar('metal', [a[0], ya + hang(t.at[i]), a[1]], [mid[0], ym + hang(sm), mid[1]], .024, WIRE);
        fine.bar('metal', [mid[0], ym + hang(sm), mid[1]], [b[0], yb + hang(t.at[i + 1]), b[1]], .024, WIRE);
        fine.bar('metal', [mid[0], ym + 5.1, mid[1]], [mid[0], ym + hang(sm), mid[1]], .014, WIRE);
      }
      collect(fine, 'wires');
    }
  });
}

function stations(tracks, place) {
  const nearest = (x, z) => { const a = onTrack(tracks[0], x, z), b = onTrack(tracks[1], x, z); return a.d < b.d ? a.y : b.y; };
  for (const p of DATA.lrt.platforms) {
    const m = new Mesher(), fine = new Mesher(), top = (x, z) => nearest(x, z) + .36, ring = p.ring;
    // Triangulate the outline cut into short pieces, so the top follows the grade.
    const fineRing = [];
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6)); for (let k = 0; k < n; k++) fineRing.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]); });
    for (const t of THREE.ShapeUtils.triangulateShape(fineRing.map((q) => new THREE.Vector2(...q)), [])) {
      const [a, b, c] = t.map((i) => fineRing[i]), up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0, q = (up ? [a, b, c] : [a, c, b]).map(([x, z]) => [x, top(x, z), z]);
      m.quad('concrete', q[0], q[1], q[2], q[2], 0xb3aea3);
    }
    let area = 0; ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; });
    const sign = area > 0 ? 1 : -1;
    fineRing.forEach((a, i) => {
      const b = fineRing[(i + 1) % fineRing.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), ix = (-(b[1] - a[1]) / l) * sign, iz = ((b[0] - a[0]) / l) * sign, ya = top(...a), yb = top(...b);
      const f = [[a[0], ya - .9, a[1]], [b[0], yb - .9, b[1]], [b[0], yb, b[1]], [a[0], ya, a[1]]];
      m.quad('concrete', ...(sign < 0 ? f : [f[1], f[0], f[3], f[2]]), PALE);
      if (l > 3) {
        const s = (q, k, y) => [q[0] + ix * k, y + .008, q[1] + iz * k], r = [s(a, .08, ya), s(b, .08, yb), s(b, .7, yb), s(a, .7, ya)];
        fine.quad('roof', ...(sign < 0 ? r : [r[1], r[0], r[3], r[2]]), 0xe0a81c);
      }
    });
    addDeck({ name: `${p.name || 'Prospect Park'} platform`, rings: [ring], heightAt: top, use: 'walk' });
    // Signs, benches and lamps along the middle.
    const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    let far = ring[0]; for (const q of ring) if (Math.hypot(q[0] - cx, q[1] - cz) > Math.hypot(far[0] - cx, far[1] - cz)) far = q;
    const reach = Math.hypot(far[0] - cx, far[1] - cz), d = [(far[0] - cx) / reach, (far[1] - cz) / reach], w = [-d[1], d[0]];
    for (let s = -reach + 5; s < reach - 4; s += 11) {
      const x = cx + d[0] * s, z = cz + d[1] * s;
      if (!inRing(x, z, ring)) continue;
      const y = top(x, z), k = Math.round((s + reach) / 11);
      m.tube('metal', x, z, y, y + 4.2, .06, .05, 0x3d4145, 8);
      if (k % 2) {
        m.ball('lamp', x, y + 4.3, z, .16, 0xffffff);
        fine.beam('metal', [x + d[0], y + .46, z + d[1]], [x + d[0] * 2.8, y + .46, z + d[1] * 2.8], .45, .07, 0x4a4e52);
        for (const q of [1.2, 2.6]) fine.post('metal', x + d[0] * q, z + d[1] * q, y, y + .4, .06, .4, d, 0x4a4e52);
      } else if (p.name) {
        const c = (u, v, o) => [x + d[0] * u + w[0] * o, y + v, z + d[1] * u + w[1] * o];
        m.beam('metal', c(-1.5, 3.32, 0), c(1.5, 3.32, 0), .08, .46, 0x1d2a4d);
        m.sign(SIGN[p.name], c(-1.48, 2.87, .05), c(1.48, 2.87, .05), c(1.48, 3.31, .05), c(-1.48, 3.31, .05));
        m.sign(SIGN[p.name], c(1.48, 2.87, -.05), c(-1.48, 2.87, -.05), c(-1.48, 3.31, -.05), c(1.48, 3.31, -.05));
      }
    }
    place([m, fine]);
  }
  for (const c of DATA.lrt.canopies) {
    const m = new Mesher(), fine = new Mesher(), [a, b, , e] = c.rect, L = Math.hypot(b[0] - a[0], b[1] - a[1]), W = Math.hypot(e[0] - a[0], e[1] - a[1]);
    const d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], w = [(e[0] - a[0]) / W, (e[1] - a[1]) / W];
    const P = (s, t, y) => [a[0] + d[0] * s + w[0] * t, y, a[1] + d[1] * s + w[1] * t];
    const flipped = d[0] * w[1] - d[1] * w[0] < 0, Q = (mat, q, hex) => m.quad(mat, ...(flipped ? [q[1], q[0], q[3], q[2]] : q), hex);
    const floor = nearest(...[a[0] + d[0] * L / 2 + w[0] * W / 2, a[1] + d[1] * L / 2 + w[1] * W / 2]) + .36, eave = Math.max(c.eave, floor + 2.7), peak = Math.max(c.peak, eave + .5), i = Math.min(W * .42, 2.8), ROOF = 0xa9aeae;
    // Hipped roof with a flat strip along the ridge.
    const lo = [P(0, 0, eave), P(L, 0, eave), P(L, W, eave), P(0, W, eave)], hi = [P(i, i, peak), P(L - i, i, peak), P(L - i, W - i, peak), P(i, W - i, peak)];
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4, down = (q) => [q[0], q[1] - .24, q[2]];
      Q('metal', [lo[n], lo[k], hi[k], hi[n]], ROOF);
      Q('metal', [down(lo[n]), down(lo[k]), lo[k], lo[n]], 0x3d4442);
    }
    Q('metal', [hi[1], hi[0], hi[3], hi[2]], ROOF);
    Q('roof', [P(0, 0, eave - .24), P(L, 0, eave - .24), P(L, W, eave - .24), P(0, W, eave - .24)], 0xd8d4c8);
    const n = Math.max(2, Math.round(L / 5) + 1);
    for (let k = 0; k < n; k++) for (const t of [W * .3, W * .7]) {
      const p = P(1 + ((L - 2) * k) / (n - 1), t, 0);
      m.post('metal', p[0], p[2], floor - .1, eave - .2, .2, .2, d, 0x3d4442, { cap: false });
      m.post('brick', p[0], p[2], floor - .1, floor + .95, .5, .5, d, 0x8a5a45);
    }
    for (let k = 0; k < n - 1; k++) { // glass windscreens between the columns
      const s0 = 1.4 + ((L - 2) * k) / (n - 1), s1 = .6 + ((L - 2) * (k + 1)) / (n - 1);
      m.quad('glass', P(s0, W / 2, floor + .25), P(s1, W / 2, floor + .25), P(s1, W / 2, floor + 2.4), P(s0, W / 2, floor + 2.4), 0x93a9b0);
      m.beam('metal', P(s0, W / 2, floor + 2.45), P(s1, W / 2, floor + 2.45), .07, .07, 0x3d4442);
      fine.beam('metal', P(s0 + .3, W / 2 + .5, floor + .46), P(s1 - .3, W / 2 + .5, floor + .46), .42, .07, 0x6b5a48);
      fine.beam('strip', P(s0, W / 2, eave - .25), P(s1, W / 2, eave - .25), .16, .06, 0xffffff);
    }
    place([m, fine]);
  }
}

/** West Bank Station's towers: roofs stepping down with the stairs, metal-cloth screens, a brick lift shaft. */
function stationTower(t) {
  const m = new Mesher(), fine = new Mesher(), [ax, az] = t.a, [bx, bz] = t.b, L = Math.hypot(bx - ax, bz - az), d = [(bx - ax) / L, (bz - az) / L], n = [-d[1], d[0]];
  const w = Math.max(t.w, 4.4), D = t.deck, G = t.ground, STEEL_ = 0x3c4350, EAVE = 0x43352f, BRICK = 0x8a4a38, drop = D - G;
  const P = (s, o, y) => [ax + d[0] * s + n[0] * o, y, az + d[1] * s + n[1] * o];
  const box = (mat, s0, s1, o0, o1, y0, y1, hex) => { const c = P((s0 + s1) / 2, (o0 + o1) / 2, 0); m.post(mat, c[0], c[2], y0, y1, s1 - s0, o1 - o0, d, hex); };
  const S = (k) => L * k, h = w / 2;
  // [from, to, floor above ground, roof above ground]: the bays step down away from the bridge.
  const bays = [[0, .36, drop, drop + 3.5], [.30, .62, drop * .62, drop + 2.2], [.58, .84, drop * .28, drop * .62 + 2.6], [.80, 1, drop * .1 + 2.3, drop * .3 + 4]].map(([a, b, f, r]) => [S(a), S(b), G + f, G + r]);
  bays.forEach(([s0, s1, floor, roof], i) => {
    const o = .95, top = roof, lo = Math.max(G + (i === 3 ? 2.3 : 2.6), floor - .7);
    // Roof plate with a lit, translucent eave below its rim.
    const c = P((s0 + s1) / 2, 0, 0);
    m.post('paint', c[0], c[2], top, top + .32, s1 - s0 + o * 2, w + o * 2, d, EAVE);
    const under = (a0, a1, b0, b1, y, mat, hex) => m.quad(mat, P(a0, b0, y), P(a1, b0, y), P(a1, b1, y), P(a0, b1, y), hex);
    under(s0 - o, s1 + o, -h - o, h + o, top - .005, 'paint', 0x8f8a80);
    for (const side of [-1, 1]) under(s0 - o + .2, s1 + o - .2, side > 0 ? h + .1 : -h - o + .12, side > 0 ? h + o - .12 : -h - .1, top - .02, 'strip', 0xe9e6dc);
    for (let s = s0; s <= s1 + .01; s += (s1 - s0) / Math.max(2, Math.round((s1 - s0) / 1.4))) m.beam('paint', P(s, -h - o + .05, top - .02), P(s, h + o - .05, top - .02), .07, .12, STEEL_, { ends: false });
    // Screens, one panel about 1.9 m wide after another, standing off the frame.
    const k = Math.max(1, Math.round((s1 - s0) / 1.9));
    for (const side of [-1, 1]) for (let j = 0; j < k; j++) {
      const a = s0 + ((s1 - s0) * j) / k + .03, b = s0 + ((s1 - s0) * (j + 1)) / k - .03, y0 = lo - (j % 2) * .12, y1 = top - .45, q = side * (h + .16);
      const f = side > 0 ? [P(b, q, y0), P(a, q, y0), P(a, q, y1), P(b, q, y1)] : [P(a, q, y0), P(b, q, y0), P(b, q, y1), P(a, q, y1)];
      if (y1 - y0 < .8) continue;
      m.quad('screen', ...f, 0xffffff);
      if ((i * 3 + j) % 3 === 1) { const e = side * .012, g = Math.min(b - a, y1 - y0) * .9, u = (a + b) / 2, v = (y0 + y1) / 2; m.sign(BIRDS[(i + j) % 3], ...(side > 0 ? [P(u + g / 2, q + e, v - g / 2), P(u - g / 2, q + e, v - g / 2), P(u - g / 2, q + e, v + g / 2), P(u + g / 2, q + e, v + g / 2)] : [P(u - g / 2, q + e, v - g / 2), P(u + g / 2, q + e, v - g / 2), P(u + g / 2, q + e, v + g / 2), P(u - g / 2, q + e, v + g / 2)])); }
      fine.bar('metal', P(b + .03, q, y0), P(b + .03, q, y1), .04, 0xb9bcbd);
    }
    for (const s of [s0 + .15, s1 - .15]) for (const side of [-1, 1]) { const p = P(s, side * (h - .12), 0); m.post('paint', p[0], p[2], G - .3, top, .26, .26, d, STEEL_, { cap: false }); }
    for (const side of [-1, 1]) m.beam('paint', P(s0, side * (h - .12), lo + .1), P(s1, side * (h - .12), lo + .1), .2, .34, STEEL_);
  });
  // Lift shaft and the masonry foot of the stairs.
  box('brick', S(.07), S(.07) + 2.3, -h + .2, -h + 2.3, G - .4, D + 4.6, BRICK);
  box('brick', S(.80), S(1), -h, h, G - .4, G + 2.3, BRICK);
  // Glass hall at platform level.
  for (const side of [-1, 1]) {
    const q = [P(S(.05), side * h, G + .1), P(S(.58), side * h, G + .1), P(S(.58), side * h, G + 2.6), P(S(.05), side * h, G + 2.6)]; m.quad('glass', ...q, 0x93a9b0);
    for (let s = S(.05); s <= S(.58) + .01; s += S(.53) / 6) { const p = P(s, side * h, 0); fine.post('paint', p[0], p[2], G, G + 2.6, .07, .1, d, STEEL_, { cap: false }); }
  }
  // Landing at street level and the stairs down from it.
  m.beam('concrete', P(0, 0, D), P(S(.36), 0, D), w, .3, CONCRETE);
  m.beam('concrete', [t.to[0] - d[0] * .6, D, t.to[1] - d[1] * .6], P(.4, 0, D), Math.min(w, 3.2), .28, CONCRETE);
  const steps = Math.round(drop / .165), s0 = S(.36), s1 = S(.86);
  for (let i = 0; i < steps; i++) { const a = s0 + ((s1 - s0) * i) / steps, b = s0 + ((s1 - s0) * (i + 1)) / steps, y = D - (drop * (i + 1)) / steps; m.beam('concrete', P(a, h * .35, y), P(b + .02, h * .35, y), w * .55, .3, 0xa9a498); }
  for (const o of [h * .35 - w * .27, h * .35 + w * .27]) for (const e of [.95, .55]) m.bar('metal', P(s0, o, D + e), P(s1, o, G + e), .045, 0xa9adb0);
  // Metro Transit's T on the roof.
  const p = P(S(.05), h * .5, 0); m.post('paint', p[0], p[2], D + 3.8, D + 4.7, .85, .3, d, 0xe8b21c); fine.post('paint', p[0], p[2], D + 3.95, D + 4.55, .6, .32, d, 0xb3151f);
  return [m, fine];
}

// --------------------------------------------------------------------------- assembly

export function createBridges(data) {
  makeMaterials();
  const group = new THREE.Group();
  group.name = 'mod-bridges'; group.matrixWorldAutoUpdate = false; // nothing here moves
  const decks = DATA.decks.map((d) => ({ ...d, heightAt: gridHeight(d.grid) }));
  for (const d of decks) addDeck(d);

  // A railing is pointless where a building stands against the deck.
  for (const c of DATA.courts) {
    for (const { r: [x0, z0, x1, z1], y: [ya, yb], m } of c.slabs) if (m === 'ramp') {
      addDeck({ name: c.name, use: 'walk', rings: [[[x0 - .02, z0 - .02], [x1 + .02, z0 - .02], [x1 + .02, z1 + .02], [x0 - .02, z1 + .02]]], heightAt: (x) => ya + (yb - ya) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0))) });
    }
    // Keep people on the ramps: their mapped paths run up to a metre off.
    for (const road of data.roads) for (const p of road.points) for (const [x, z, nx, nz] of c.paths) if (Math.abs(p[0] - x) < .12 && Math.abs(p[1] - z) < .12) { p[0] = nx; p[1] = nz; break; }
  }
  const boxes = data.buildings.filter((b) => !b.minHeight && !SKYWAY_BUILDINGS.has(b.id)).map((b) => {
    const xs = b.footprint.map((p) => p[0]), zs = b.footprint.map((p) => p[1]);
    return { ring: b.footprint, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  });
  blocked = (x, z) => boxes.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && inRing(x, z, b.ring));

  const place = ([main, fine]) => { collect(main, 'main'); collect(fine, 'fine'); if (fine.tiny) collect(fine.tiny, 'small'); };
  const lower = decks.find((d) => d.kind === 'washroad');
  for (const d of decks) {
    if (d.kind === 'wash') place(washingtonBridge(d, lower));
    else if (d.kind === 'arch') place(tenthAvenue(d));
    else if (d.kind === 'box') place(saintAnthonyFalls(d));
    else if (d.kind === 'truss') place(bridgeNine(d));
    else if (d.kind === 'girder') place(dartmouth(d));
    else if (d.kind === 'over') place(overpass(d));
    else if (d.kind === 'terrace') place(terrace(d));
    else if (d.kind !== 'washroad') place(footbridge(d));
  }
  for (const s of DATA.skyways) place(skyway(s));
  for (const t of DATA.towers) place(stationTower(t));

  const land = [new Mesher(), new Mesher()]; // stairs and walls are small and everywhere
  for (const c of DATA.courts) place(court(c));
  for (const s of DATA.stairs) staircase(...land, s);
  for (const w of DATA.walls) wall(...land, w);
  for (const { r: [x0, z0, x1, z1], y: [ya, yb], ground } of DATA.sheds ?? []) { // flat roof on columns
    const zm = (z0 + z1) / 2, wide = z1 - z0;
    land[0].beam('concrete', [x0, ya, zm], [x1, yb, zm], wide, .55, PALE);
    land[0].beam('concrete', [x1 - .5, yb - .5, z0], [x1 - .5, yb - .5, z1], .5, .5, CONCRETE);
    for (let i = 0; i <= 4; i++) land[0].post('concrete', x1 - .5, z0 + .4 + ((wide - .8) * i) / 4, ground - .4, yb - .6, .45, .45, [1, 0], CONCRETE, { cap: false });
  }
  for (const [x, z, y, nx, nz, w, h] of DATA.portals ?? []) { // garage doors where a driveway runs into a high wall
    const u = [nz, -nx], at = (t, o) => [x + u[0] * t + nx * o, z + u[1] * t + nz * o], box = (t0, t1, y0, y1, depth, mat, hex) => { const [px, pz] = at((t0 + t1) / 2, depth / 2 - .1); land[0].post(mat, px, pz, y + y0, y + y1, t1 - t0, depth + .2, u, hex); };
    box(-w / 2, w / 2, -.3, h, .06, 'paint', 0x8b8d8a);
    for (let k = .45; k < h - .1; k += .45) box(-w / 2, w / 2, k - .012, k + .012, .075, 'paint', 0x5d5f5d);
    for (const s of [-1, 1]) box(s * w / 2 - .14, s * w / 2 + .14, -.3, h + .24, .2, 'concrete', CONCRETE);
    box(-w / 2 - .14, w / 2 + .14, h, h + .26, .22, 'concrete', CONCRETE);
  }
  place(land);

  const tracks = makeTracks();
  overheadLine(tracks, place);
  stations(tracks, place);
  const parts = pour(group);

  let night = -1, last = null;
  return {
    group,
    update({ mode, eye, pxPerMetre }) {
      const walk = mode === 'walk';
      if (last && last.walk === walk && last.level === quality.level && (walk ? last.eye.distanceTo(eye) < 3 : last.px === pxPerMetre)) return;
      last = { walk, px: pxPerMetre, level: quality.level, eye: eye.clone() };
      for (const { mesh, tier, box, casts, always } of parts) {
        const d = walk ? box.distanceToPoint(eye) : 0;
        mesh.visible = always || (walk ? d < tier.range * quality.reach : pxPerMetre >= tier.px);
        mesh.castShadow = casts && (always || (walk ? d < 70 * quality.shadows : pxPerMetre > 3)); // a thin bar's shadow is lost in the wide maps
      }
    },
    setNight(k) {
      if (k === night) return;
      night = k;
      for (const [m, day, dark] of glowing) m.emissiveIntensity = day + (dark - day) * k;
    }
  };
}
