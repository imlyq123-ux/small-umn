import * as THREE from './vendor/three.module.js';
import { MapControls } from './vendor/MapControls.js';
import * as Buildings from './buildings.js';
import * as Streets from './streets.js';
import { addLamps, lightDoors, lightLandmarks, lightShops, lightWindows, setBeams } from './lamplight.js';
import { createObstacles } from './obstacles.js';
import { addStairs, createWalk, rayToGround } from './walk.js';
import { buildingBase, groundAt, loadTerrain, topFloorAt } from './terrain.js';
import * as Bridges from './bridges.js';
import { createProps } from './props.js';
import { createActors, METRO_BLUE } from './actors.js';
import { createFoliage, createGrass } from './foliage.js';
import { createAtmosphere, dayPhase, lampLevel } from './atmosphere.js';
import { chooseQuality, createGovernor, guessQuality, onQualityChange, quality, setQuality } from './quality.js';

// ============================================================================
// SMALL UMN: An illustrated, live map of the University of Minnesota
// Styled after Small SF (smallsf.com) — Editorial warm-paper & ink aesthetic,
// architectural 3D models with ink edge linework, multi-block 2D canvas
// transit/traffic/boats renderer, turntable previews, and live sky/weather.
// ============================================================================

const STATE = {
  data: null,
  timeHours: 15.5, // 3:30 PM warm afternoon sun
  weather: 'clear', // 'clear' | 'snow' | 'rain' | 'fog'
  theme: null, // null = follow sun, 'light' | 'dark'
  layers: {
    transit: true,
    boats: true,
    cars: true,
    people: true,
    labels: true,
    stops: true
  },
  selectedBuilding: null,
  selectedVehicle: null,
  selectedStop: null,
  followTarget: null,
  azimuthIdx: 0,
  cameraAnim: null
};

const ISO_DIST = 1200;
const FRUSTUM_SIZE = 760;
const AZIMUTH_ANGLES = [
  Math.PI * 0.25,  // NE view (45°)
  Math.PI * 0.75,  // NW view (135°)
  Math.PI * 1.25,  // SW view (225°)
  Math.PI * 1.75   // SE view (315°)
];
const ELEVATION_ANGLE = Math.atan(1 / Math.sqrt(2)); // Isometric ~35.264°

let scene, renderer, camera, controls;
let atmosphere, foliage, parkedCars, actors;
const sceneModules = []; // { group, update?(view), setNight?(0..1), setWeather?(name) }
let walk;
let governor, placeObjects;
let buildingMeshes = [];
let architecture;
let buildingById = new Map();

// Spatial grid & occlusion cache for hiding vehicles behind buildings (Small SF transit.js occlusion)
const OCC_CELL = 80;
let buildingOccGrid = new Map();
let buildingOccList = [];

function initBuildingOcclusionIndex(buildings) {
  buildingOccGrid.clear();
  buildingOccList = [];
  for (const b of buildings) {
    const pts = b.footprint;
    if (!pts || pts.length < 3 || b.height < 2.5) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [px, pz] of pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    const y = buildingBase(b.id);
    const item = { pts, minX, maxX, minZ, maxZ, minH: y + (b.minHeight || -40), h: y + b.height + (b.isLandmark ? 5 : 1.5) };
    buildingOccList.push(item);

    const c0x = Math.floor(minX / OCC_CELL), c1x = Math.floor(maxX / OCC_CELL);
    const c0z = Math.floor(minZ / OCC_CELL), c1z = Math.floor(maxZ / OCC_CELL);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const key = `${cx}_${cz}`;
        let arr = buildingOccGrid.get(key);
        if (!arr) {
          arr = [];
          buildingOccGrid.set(key, arr);
        }
        arr.push(item);
      }
    }
  }
}

function pointInPoly2D(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// Ray-march from a 3D point toward the orthographic camera to see if any building blocks the line of sight
function isPointOccludedByBuilding(wx, wy, wz, rayDx, rayDy, rayDz) {
  // Far enough to climb from the river to the tallest roof
  const maxSteps = 56;
  const stepDist = 4.2;
  let lastKey = '';
  let cellBldgs = null;

  for (let s = 1; s <= maxSteps; s++) {
    const d = s * stepDist;
    const py = wy + rayDy * d;
    if (py > 90) break; // Above tallest campus building
    const px = wx + rayDx * d;
    const pz = wz + rayDz * d;

    if (py < groundAt(px, pz) - 1) return true; // behind a bluff
    const key = `${Math.floor(px / OCC_CELL)}_${Math.floor(pz / OCC_CELL)}`;
    if (key !== lastKey) {
      lastKey = key;
      cellBldgs = buildingOccGrid.get(key);
    }
    if (!cellBldgs) continue;

    for (let i = 0; i < cellBldgs.length; i++) {
      const b = cellBldgs[i];
      if (py >= b.minH && py <= b.h && px >= b.minX && px <= b.maxX && pz >= b.minZ && pz <= b.maxZ) {
        if (pointInPoly2D(px, pz, b.pts)) {
          return true;
        }
      }
    }
  }
  return false;
}

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// 2D Overlay Canvases (Small SF transit.js & atmosphere.js architecture)
const mapEl = document.getElementById('map');
const overlayCanvas = document.getElementById('overlay-canvas');
const overlayCtx = overlayCanvas.getContext('2d');
const weatherCanvas = document.getElementById('weather-canvas');
const weatherCtx = weatherCanvas.getContext('2d');
const pinsLayer = document.getElementById('pins-layer');
const tipEl = document.getElementById('tip');
const cardEl = document.getElementById('card');
const dropEl = document.getElementById('drop');

// Active simulated fleet, stops, pedestrians, and hit targets
let fleet = [];
let overlayHits = [];
let landmarkPins = [];
let minimapBaseCanvas = null;

// UMN Transit Stops & Stations (Green Line LRT + Campus Shuttle Stops)
const CAMPUS_STOPS = [
  { id: 'STP:EAST_BANK', name: 'East Bank Station (METRO Green Line)', x: -65, z: 133, routes: ['Green Line', '121', '122'] },
  { id: 'STP:WEST_BANK', name: 'West Bank Station (METRO Green Line)', x: -910, z: 272, routes: ['Green Line', '121', '122'] },
  { id: 'STP:STADIUM', name: 'Stadium Village Station (Green Line)', x: 650, z: 45, routes: ['Green Line', '121', '123'] },
  { id: 'STP:COFFMAN', name: 'Coffman Memorial Union Transit Hub', x: -220, z: 136, routes: ['121', '122', '123'] },
  { id: 'STP:BLEGEN', name: 'Blegen Hall & Carlson Plaza Stop', x: -845, z: 258, routes: ['121', '122'] },
  { id: 'STP:JONES_EDDY', name: 'Jones-Eddy Circle (Pillsbury Dr)', x: -215, z: -205, routes: ['122'] },
  { id: 'STP:DINKYTOWN', name: 'Dinkytown · 14th Ave & 4th St SE', x: -185, z: -475, routes: ['122', '123'] },
  { id: 'STP:SUPERBLOCK', name: 'Superblock · Pioneer & Territorial Hall', x: 215, z: 268, routes: ['123'] },
  { id: 'STP:WILLIAMS', name: 'Williams Arena & Ridder Stop', x: 345, z: -185, routes: ['121', '122', '123'] }
];

// ============================================================================
// 2. THREE.JS ISOMETRIC SCENE & ILLUSTRATED WORLD BUILDER
// ============================================================================

/** The bar over the page while loading: each step moves it by the share of the time it usually takes. */
const loading = {
  el: document.getElementById('loading'), done: 0,
  /** Name what comes next and let the page draw it; share: how far along everything is once this is finished. */
  async step(what, share) {
    performance.mark(what);
    this.show(what, this.done);
    this.next = share;
    // In a hidden tab no frame ever comes: do not wait for one.
    await new Promise((ok) => { requestAnimationFrame(() => setTimeout(ok)); setTimeout(ok, 60); });
    atmosphere?.warmup.pump();
    this.show(what, this.done); this.from = this.done; this.done = share;
  },
  /** Progress inside a step that can count: 0..1. */
  part(f) { this.el.style.setProperty('--done', (this.from + (this.next - this.from) * f).toFixed(3)); },
  show(what, done) { this.el.querySelector('span').textContent = what; this.el.style.setProperty('--done', done); },
  finish() { this.end = performance.now(); this.el.classList.add('gone'); setTimeout(() => this.el.remove(), 700); }
};

async function initApp() {
  scene = new THREE.Scene();

  const aspect = window.innerWidth / window.innerHeight;
  camera = new THREE.OrthographicCamera(
    (-FRUSTUM_SIZE * aspect) / 2,
    (FRUSTUM_SIZE * aspect) / 2,
    FRUSTUM_SIZE / 2,
    -FRUSTUM_SIZE / 2,
    -3500,
    5500
  );

  // Check URL for shared view (?at=x,z,zoom)
  const qs = new URLSearchParams(location.search);
  let initX = -175, initZ = 45, initZoom = 1.35;
  if (qs.has('at')) {
    const parts = qs.get('at').split(',').map(Number);
    if (parts.length >= 3 && parts.every(isFinite)) {
      [initX, initZ, initZoom] = parts;
    }
  }

  camera.zoom = initZoom;
  camera.updateProjectionMatrix();

  renderer = new THREE.WebGLRenderer({
    antialias: new URLSearchParams(location.search).get('post') === 'off', // the finishing passes have their own
    powerPreference: 'high-performance'
  });
  renderer.debug.checkShaderErrors = false; // asking stalls; warm() looks once, at the end, when debugging
  renderer.setSize(window.innerWidth, window.innerHeight);
  setQuality(guessQuality(renderer)); // before any module is built
  governor = createGovernor();
  renderer.setPixelRatio(devicePixels());
  onQualityChange(() => { drawnScale = governor.scale; renderer.setPixelRatio(devicePixels()); showQuality(); });
  mapEl.appendChild(renderer.domElement);
  renderer.domElement.addEventListener('webglcontextlost', startOver);

  controls = new MapControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.screenSpacePanning = false;
  controls.minZoom = 0.48;
  controls.maxZoom = 6.0;
  controls.enableRotate = false; // True fixed isometric projection like Small SF (rotate in 90° steps)

  const still = [], moving = [];
  atmosphere = createAtmosphere(scene, renderer, () => ({ still, moving }));

  await loading.step('Fetching the campus', 0.12);
  const load = (url) => fetch(url).then((res) => res.json());
  const [campus, streets, bridges] = await Promise.all([load('./campus_data.json'), Streets.loadStreets(), load('./bridges.json'), loadTerrain()]);
  STATE.data = campus;
  // Skyways that OpenStreetMap lists as buildings are drawn by bridges.js.
  campus.buildings = campus.buildings.filter((b) => !Bridges.SKYWAY_BUILDINGS?.has(b.id));
  const initTarget = new THREE.Vector3(initX, topFloorAt(initX, initZ), initZ);
  placeMapCamera(initTarget);
  atmosphere.set(STATE.timeHours, STATE.weather); // so that shaders can already compile for the right light

  /** Adds a finished part of the scene and has its shaders compiled while the next one is built. */
  const join = (m, rank) => { sceneModules.push(m); scene.add(m.group); atmosphere.warmup.prepare(m.group, rank); return m; }; // rank: order of drawing
  await loading.step('Planting the trees', 0.2);
  foliage = await createFoliage(renderer);
  // Bridges first: they register the decks that other modules stand things on.
  await loading.step('Building the bridges', 0.28);
  join(Bridges.createBridges(campus), 4);
  join(createProps(campus), 5);
  addStairs(bridges);
  atmosphere.survey(campus, bridges);
  initBuildingOcclusionIndex(campus.buildings);
  await loading.step('Paving the streets', 0.38);
  join(Streets.createStreets(streets, campus), 9);
  parkedCars = join(Streets.createParkedCars(streets), 2);
  await loading.step('Raising the buildings', 0.68);
  const shops = lightShops(join(buildIllustratedBuildings(campus), 3).shopLights ?? []);
  await loading.step('Lighting the lamps', 0.72);
  addLamps([...shops, ...lightDoors(campus, groundAt, shops), ...lightWindows(campus, groundAt, shops), ...lightLandmarks(bridges, topFloorAt, groundAt)]);
  await loading.step('Waking the city', 0.8);
  join(foliage, 6); join(createGrass(), 7);
  actors = join(createActors(campus, STATE.layers, CAMPUS_STOPS), 1);
  fleet = actors.fleet;
  document.getElementById('status-cars').textContent = `${actors.cars.length} street vehicles`;
  for (const m of sceneModules) (m === actors ? moving : still).push(m.group);
  holdStill(still, moving);

  buildMinimapOverview(campus);
  setupUI();
  setupWalk(bridges);
  updateSkyAndAtmosphere();

  const spot = qs.get('walk')?.split(',').map(Number), walkFirst = spot?.length >= 2 && spot.every(isFinite);
  if (walkFirst) { walk.start(...spot); walk.update(0.016, performance.now()); }
  await firstView();

  if (qs.has('debug')) window.umn = { quality, setQuality, governor, STATE, scene, renderer, actors, walk, atmosphere, foliage, THREE, map: (x, z, zoom) => { walk.stop(); camera.zoom = zoom; camera.updateProjectionMatrix(); placeMapCamera(new THREE.Vector3(x, topFloorAt(x, z), z)); } };

  // Play Small SF's signature parting clouds intro animation!
  if (!walkFirst && !qs.has('nointro')) {
    playCloudFlyInIntro(initTarget, initZoom);
  }

  window.addEventListener('resize', onResize);
  requestAnimationFrame(tick);
  loading.finish();
}

/** Gets everything the first picture needs on to the graphics card, behind the curtain. */
async function firstView() {
  await loading.step('Sketching the ground', 0.84);
  await Promise.race([Promise.all(sceneModules.map((m) => m.ready)), new Promise((ok) => { setTimeout(ok, 4000); })]);
  const view = walk.active ? walkView(0.016, performance.now()) : mapView.read(0.016, performance.now());
  updateScene(view);
  await loading.step('Mixing the colours', 0.96);
  await atmosphere.warmup.visible((f) => loading.part(f));
  await loading.step('Drawing the shadows', 1);
  atmosphere.finishWarming(new URLSearchParams(location.search).has('debug'));
  atmosphere.render(view, governor.scale);
  await new Promise((ok) => { setTimeout(ok); });
}

// ============================================================================
// 3. SHAPES
// ============================================================================

/** Looks at a point from the current quarter-turn. */
function placeMapCamera(target) {
  const az = AZIMUTH_ANGLES[STATE.azimuthIdx], flat = ISO_DIST * Math.cos(ELEVATION_ANGLE);
  controls.target.copy(target);
  camera.position.set(target.x + flat * Math.cos(az), target.y + ISO_DIST * Math.sin(ELEVATION_ANGLE), target.z + flat * Math.sin(az));
  camera.lookAt(controls.target);
}

// ============================================================================
// 5. ILLUSTRATED 3D BUILDINGS WITH INK OUTLINES, PARAPETS, ROOFS & HVAC
// ============================================================================

function buildIllustratedBuildings(data) {
  Buildings.learnWays(data.roads);
  const buildings = Buildings.createBuildings(data.buildings);
  for (const mesh of buildings.picks) {
    mesh.updateMatrixWorld(true);
    buildingMeshes.push(mesh);
    const b = mesh.userData.building;
    if (!buildingById.has(b.id)) {
      buildingById.set(b.id, { data: b, mesh });
      if (b.isLandmark) createPaperLandmarkPin(b);
    }
  }
  architecture = buildings;
  return buildings;
}

// ============================================================================
// 8. SMALL SF 2D CANVAS RENDERER FOR VEHICLES, SELECTION & TURNTABLE PREVIEW
// ============================================================================

function luminance(hex) {
  const n = parseInt((hex || '#333333').slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

const tmpVec = new THREE.Vector3();
function worldToScreen(wx, wy, wz, Wc, Hc) {
  tmpVec.set(wx, wy, wz);
  tmpVec.project(camera);
  return [
    (tmpVec.x * 0.5 + 0.5) * Wc,
    (-tmpVec.y * 0.5 + 0.5) * Hc,
    tmpVec.z
  ];
}

/** Overlay badge for a train, bus or boat: route pill, or name with a boat dot. */
function drawVehicleBadge(ctx, v, x, y, far) {
  const { name, color } = v.K.r;
  const boat = v.kind === 'boat';
  const label = boat && far ? '' : name;
  ctx.font = `600 ${boat ? 11 : 11.5}px Inter, -apple-system, sans-serif`;
  const h = boat ? 20 : 17, w = (label ? ctx.measureText(label).width + 10 : 0) + (boat ? 18 : 2);
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = luminance(color) > 0.55 ? '#111' : '#fff';
  if (boat) {
    ctx.beginPath();
    ctx.arc(x - w / 2 + 10, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + (boat ? 8 : 0), y + 0.5);
  overlayHits.push({ x, y, r: Math.max(12, w / 2 + 2), vehicle: v });
}

// Badges, stops and selection marks over the map. The vehicles themselves are part of the 3D scene.
function drawOverlayFrame(pxPerM) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const Wc = window.innerWidth, Hc = window.innerHeight;
  if (overlayCanvas.width !== Math.round(Wc * dpr) || overlayCanvas.height !== Math.round(Hc * dpr)) {
    overlayCanvas.width = Math.round(Wc * dpr);
    overlayCanvas.height = Math.round(Hc * dpr);
  }
  overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  overlayCtx.clearRect(0, 0, Wc, Hc);
  overlayHits = [];
  const fwd = camera.getWorldDirection(new THREE.Vector3());
  const hidden = (x, y, z) => isPointOccludedByBuilding(x, y, z, -fwd.x, -fwd.y, -fwd.z);
  const onScreen = (q, m) => q[0] > -m && q[1] > -m && q[0] < Wc + m && q[1] < Hc + m;

  if (STATE.selectedBuilding) drawSelectedBuildingOutline(overlayCtx, STATE.selectedBuilding, Wc, Hc);

  const sv = STATE.selectedVehicle;
  if (sv) {
    overlayCtx.save();
    overlayCtx.globalAlpha = 0.85;
    overlayCtx.lineJoin = overlayCtx.lineCap = 'round';
    overlayCtx.beginPath();
    sv.sh.pts.forEach(([x, z], i) => {
      const q = worldToScreen(x, sv.sh.y[i] + 0.5, z, Wc, Hc);
      overlayCtx[i ? 'lineTo' : 'moveTo'](q[0], q[1]);
    });
    const wide = sv.kind === 'car' ? 0.5 : 1;
    overlayCtx.strokeStyle = sv.K.r?.color || '#e9664c';
    overlayCtx.lineWidth = Math.max(3, Math.min(8, pxPerM * 2.8)) * wide;
    overlayCtx.stroke();
    if (wide === 1) {
      overlayCtx.strokeStyle = 'rgba(255,255,255,0.75)';
      overlayCtx.lineWidth = Math.max(1, pxPerM * 0.55);
      overlayCtx.stroke();
    }
    overlayCtx.restore();
  }

  if (STATE.layers.stops && pxPerM >= 0.65) {
    const r = Math.max(3.5, Math.min(6, 2.2 + pxPerM * 1.1));
    overlayCtx.save();
    overlayCtx.lineWidth = 1.6;
    for (const st of CAMPUS_STOPS) {
      const y = topFloorAt(st.x, st.z);
      const q = worldToScreen(st.x, y + 0.5, st.z, Wc, Hc);
      if (!onScreen(q, 20)) continue;
      const isSel = STATE.selectedStop?.id === st.id;
      if (!isSel && hidden(st.x, y + 1.5, st.z)) continue;
      overlayCtx.fillStyle = isSel ? '#D94E3B' : '#fff';
      overlayCtx.strokeStyle = isSel ? '#fff' : '#24313a';
      overlayCtx.beginPath();
      overlayCtx.arc(q[0], q[1], isSel ? r + 2 : r, 0, Math.PI * 2);
      overlayCtx.fill();
      overlayCtx.stroke();
      overlayHits.push({ x: q[0], y: q[1], r: r + 7, stop: st });
    }
    overlayCtx.restore();
  }

  const now = performance.now();
  for (const v of fleet) {
    if (!v.visible) continue;
    const selected = sv === v || STATE.followTarget === v;
    if (v.kind === 'car' && !selected) continue;
    const [x, y, z] = v.worldPos;
    const at = worldToScreen(x, y, z, Wc, Hc);
    if (!onScreen(at, 160)) continue;
    if (!v.seen || now - v.seen.t > 140) v.seen = { t: now, ok: !hidden(x, y + v.K.Hh * 0.6, z) };
    v.fade = (v.fade ?? 1) + ((v.seen.ok ? 1 : 0) - (v.fade ?? 1)) * 0.2;
    if (selected) {
      const rr = Math.min(64, Math.max(15, v.K.L * pxPerM * 0.68));
      overlayCtx.beginPath();
      overlayCtx.ellipse(at[0], at[1], rr, rr * 0.6, 0, 0, Math.PI * 2);
      for (const [w, c] of [[3, '#fff'], [1.2, 'rgba(20,30,36,0.85)']]) { overlayCtx.lineWidth = w; overlayCtx.strokeStyle = c; overlayCtx.stroke(); }
    }
    if (!v.K.r || (!selected && v.fade < 0.1)) continue;
    overlayCtx.globalAlpha = selected ? 1 : v.fade;
    drawVehicleBadge(overlayCtx, v, at[0], worldToScreen(x, y + v.K.Hh, z, Wc, Hc)[1] - 14, pxPerM < 0.75);
    overlayCtx.globalAlpha = 1;
    overlayHits.push({ x: at[0], y: at[1] - v.K.Hh * pxPerM * 0.45, r: Math.max(11, v.K.L * pxPerM * 0.4), vehicle: v });
  }

  if (STATE.layers.people && pxPerM > 1.4) {
    for (const p of actors.people) {
      if (!p.shown) continue;
      const q = worldToScreen(p.pos[0], p.pos[1] + 1, p.pos[2], Wc, Hc);
      if (onScreen(q, 10)) overlayHits.push({ x: q[0], y: q[1], r: 8, person: p });
    }
  }
}

// Small SF buildings.js architectural selection outline:
// Draws the roof ring, ground ring, translucent roof wash, and vertical corner silhouette edges!
function drawSelectedBuildingOutline(ctx, b, Wc, Hc) {
  const pts = b.footprint;
  if (!pts || pts.length < 3) return;
  const y0 = buildingBase(b.id);
  const foot = (x, z) => (b.minHeight ? y0 + b.minHeight : groundAt(x, z));
  const base = pts.map(([x, z]) => worldToScreen(x, foot(x, z) + 0.1, z, Wc, Hc));
  const roof = pts.map(([x, z]) => worldToScreen(x, y0 + (b.bodyHeight ?? b.height) + 0.5, z, Wc, Hc));

  let li = 0, ri = 0;
  base.forEach(([x], i) => {
    if (x < base[li][0]) li = i;
    if (x > base[ri][0]) ri = i;
  });

  const traceRing = (ring) => {
    ctx.beginPath();
    ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
  traceRing(roof);
  ctx.fill();

  for (const [w, col] of [[3.4, 'rgba(20, 30, 36, 0.62)'], [1.7, '#ffffff']]) {
    ctx.lineWidth = w;
    ctx.strokeStyle = col;
    traceRing(roof);
    ctx.stroke();

    ctx.save();
    ctx.globalAlpha = 0.55;
    traceRing(base);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    for (const i of [li, ri]) {
      ctx.moveTo(base[i][0], base[i][1]);
      ctx.lineTo(roof[i][0], roof[i][1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

let turntable; // one small renderer, reused by every card
/** The vehicle itself, slowly rocking in its card. */
function createVehicleTurntableCanvas(v) {
  const W = 320, H = 136;
  if (!turntable) {
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.setSize(W, H);
    r.toneMapping = THREE.CustomToneMapping;
    r.toneMappingExposure = 0.5;
    r.domElement.style.cssText = `width:100%;height:auto;aspect-ratio:${W}/${H};display:block;margin:4px auto 8px;border-radius:6px;background:rgba(0,0,0,0.03)`;
    const s = new THREE.Scene(), sun = new THREE.DirectionalLight(0xfff4e0, 7);
    sun.position.set(3, 5, 4);
    s.add(sun, new THREE.HemisphereLight(0xdfeaff, 0x8a8272, 6));
    turntable = { r, s, cam: new THREE.PerspectiveCamera(22, W / H, 0.1, 400) };
  }
  const { r, s, cam } = turntable, { group, size } = actors.model(v), t0 = performance.now();
  s.children.filter((o) => o.isGroup).forEach((o) => o.removeFromParent());
  s.add(group);
  const far = Math.max(size.x * 0.52 / (W / H), size.y * 0.75) / Math.tan(THREE.MathUtils.degToRad(11)) + size.z;
  cam.position.set(0, far * 0.26, far);
  cam.lookAt(0, 0, 0);
  const frame = (now) => {
    if (!r.domElement.isConnected || group.parent !== s) return;
    requestAnimationFrame(frame);
    group.rotation.y = -0.55 + 0.45 * Math.sin(((now - t0) / 1000) * 0.65);
    r.render(s, cam);
  };
  requestAnimationFrame(frame);
  return r.domElement;
}

// ============================================================================
// 9. SMALL SF ATMOSPHERE, SKY MULTIPLY/GLOW & WEATHER ENGINE
// ============================================================================

const rainDrops = Array.from({ length: 240 }, () => ({ x: Math.random(), y: Math.random(), l: 0.6 + Math.random() }));
const snowFlakes = Array.from({ length: 320 }, () => ({ x: Math.random(), y: Math.random(), r: 1.4 + Math.random() * 2.2, s: 0.5 + Math.random() }));
const fogBanks = Array.from({ length: 28 }, () => ({
  x: (Math.random() - 0.5) * 2400,
  z: (Math.random() - 0.5) * 1800,
  r: 220 + Math.random() * 340,
  a: 0.3 + Math.random() * 0.45
}));

function updateSkyAndAtmosphere() {
  const h = STATE.timeHours;
  const phase = dayPhase(h);
  const isNight = phase === 'night';
  const isGolden = phase === 'golden';
  const isBlueHour = phase === 'blue';

  // Apply UI Light/Dark theme (Small SF ui.js)
  const uiTheme = STATE.theme || (isNight ? 'dark' : 'light');
  document.body.dataset.ui = uiTheme;

  const night = lampLevel(h);
  Buildings.setBuildingGlare?.(walk.active && !isNight ? 1 : 0);
  Buildings.setBuildingNight?.(night * 0.2);
  Buildings.setBuildingSnow?.(STATE.weather === 'snow' ? 0.85 : 0);
  for (const m of sceneModules) { m.setNight?.(night); m.setWeather?.(STATE.weather); }
  atmosphere.set(h, STATE.weather);

  Streets.groundUniforms.uSnow.value = STATE.weather === 'snow' ? 1 : 0;
  Streets.groundUniforms.uWet.value = STATE.weather === 'rain' ? 1 : 0;

  // Update status line & Sky panel readout
  const hrs24 = Math.floor(h);
  const mins = Math.floor((h - hrs24) * 60);
  const ampm = hrs24 >= 12 && hrs24 < 24 ? 'PM' : 'AM';
  const hrs12 = hrs24 % 12 === 0 ? 12 : hrs24 % 12;
  const minStr = mins < 10 ? `0${mins}` : `${mins}`;
  const part = h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 21 ? 'evening' : 'night';
  const phaseLabel = isNight ? 'Night lights' : isBlueHour ? 'Blue hour' : isGolden ? 'Golden hour' : 'Daylight';

  const whenEl = document.getElementById('when');
  if (whenEl) whenEl.textContent = `Minneapolis ${part}, ${hrs12}:${minStr}`;

  const readoutEl = document.getElementById('time-readout');
  if (readoutEl) readoutEl.textContent = `${hrs12}:${minStr} ${ampm} · ${phaseLabel}`;

  const wxEl = document.getElementById('status-wx');
  if (wxEl) {
    const wxText =
      STATE.weather === 'snow' ? '24° snowing over the Mississippi gorge' :
      STATE.weather === 'rain' ? '48° rain showers across East Bank' :
      STATE.weather === 'fog' ? '44° river fog drifting over Washington Bridge' :
      '56° clear, light breeze off the river';
    wxEl.textContent = wxText;
  }
}

function drawWeatherOverlay(dt) {
  const dpr = 1;
  const Wc = window.innerWidth;
  const Hc = window.innerHeight;
  if (weatherCanvas.width !== Wc || weatherCanvas.height !== Hc) {
    weatherCanvas.width = Wc;
    weatherCanvas.height = Hc;
  }
  weatherCtx.clearRect(0, 0, Wc, Hc);

  if (STATE.weather === 'clear' || walk.active) return; // street view has real weather (weather.js)

  if (STATE.weather === 'rain') {
    weatherCtx.strokeStyle = 'rgba(235, 242, 255, 0.48)';
    weatherCtx.lineWidth = 1.1;
    weatherCtx.beginPath();
    for (const d of rainDrops) {
      d.y += dt * 1.55 * d.l;
      d.x += dt * 0.14;
      if (d.y > 1) { d.y -= 1; d.x = Math.random(); }
      if (d.x > 1) d.x -= 1;
      const sx = d.x * Wc, sy = d.y * Hc;
      weatherCtx.moveTo(sx, sy);
      weatherCtx.lineTo(sx - 3.5 * d.l, sy - 15 * d.l);
    }
    weatherCtx.stroke();
  } else if (STATE.weather === 'snow') {
    weatherCtx.fillStyle = 'rgba(255, 255, 255, 0.82)';
    const now = performance.now() * 0.001;
    for (let i = 0; i < snowFlakes.length; i++) {
      const f = snowFlakes[i];
      f.y += dt * 0.22 * f.s;
      f.x += Math.sin(now + i) * 0.0004;
      if (f.y > 1) { f.y = 0; f.x = Math.random(); }
      weatherCtx.beginPath();
      weatherCtx.arc(f.x * Wc, f.y * Hc, f.r, 0, Math.PI * 2);
      weatherCtx.fill();
    }
  } else if (STATE.weather === 'fog') {
    for (const b of fogBanks) {
      b.x += dt * 14;
      if (b.x > 1400) b.x = -1400;
      const q = worldToScreen(b.x, 4, b.z, Wc, Hc);
      const sr = b.r * (camera.zoom * 0.65);
      if (q[0] + sr < 0 || q[1] + sr < 0 || q[0] - sr > Wc || q[1] - sr > Hc) continue;
      const gr = weatherCtx.createRadialGradient(q[0], q[1], 0, q[0], q[1], sr);
      gr.addColorStop(0, `rgba(244, 241, 234, ${b.a})`);
      gr.addColorStop(1, 'rgba(244, 241, 234, 0)');
      weatherCtx.fillStyle = gr;
      weatherCtx.fillRect(q[0] - sr, q[1] - sr, sr * 2, sr * 2);
    }
  }
}

// ============================================================================
// 10. PAPER LANDMARK PINS, MINIMAP OVERVIEW & CLOUD FLY-IN INTRO
// ============================================================================

function createPaperLandmarkPin(b) {
  const btn = document.createElement('button');
  const isPark = b.name.includes('Stadium') || b.name.includes('Arena');
  btn.className = `pin ${isPark ? 'park' : 'landmark'}`;
  btn.innerHTML = `<span>${b.name}</span><i class="camdot"></i>`;
  btn.title = b.name;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openBuildingCard(b, true);
  });
  pinsLayer.appendChild(btn);
  landmarkPins.push({ building: b, el: btn });
}

function updatePaperPins() {
  document.body.classList.toggle('nolabels', !STATE.layers.labels);
  if (!STATE.layers.labels) return;

  const Wc = window.innerWidth;
  const Hc = window.innerHeight;
  for (const pin of landmarkPins) {
    const b = pin.building;
    const q = worldToScreen(b.center[0], buildingBase(b.id) + b.height + 5, b.center[1], Wc, Hc);
    const offScreen = q[2] > 1 || q[0] < -80 || q[0] > Wc + 80 || q[1] < -40 || q[1] > Hc + 40;
    pin.el.classList.toggle('off', offScreen);
    pin.el.classList.toggle('active', STATE.selectedBuilding && STATE.selectedBuilding.id === b.id);
    if (!offScreen) {
      pin.el.style.left = `${q[0]}px`;
      pin.el.style.top = `${q[1]}px`;
    }
  }
}

// Small SF minimap.js: 2D illustrated overview map in bottom-right corner with live viewport box
function buildMinimapOverview(data) {
  const MW = 196, MH = 152;
  minimapBaseCanvas = document.createElement('canvas');
  minimapBaseCanvas.width = MW * 2;
  minimapBaseCanvas.height = MH * 2;
  const ctx = minimapBaseCanvas.getContext('2d');
  ctx.scale(2, 2);

  const minX = -1350, maxX = 1480, minZ = -1080, maxZ = 1080;
  const fx = (x) => ((x - minX) / (maxX - minX)) * MW;
  const fz = (z) => ((z - minZ) / (maxZ - minZ)) * MH;

  // Realistic green campus turf base on Minimap
  ctx.fillStyle = '#5b7747';
  ctx.fillRect(0, 0, MW, MH);

  // Parks
  ctx.fillStyle = '#2e7532';
  for (const g of data.greens) {
    ctx.beginPath();
    g.polygon.forEach(([x, z], i) => (i ? ctx.lineTo(fx(x), fz(z)) : ctx.moveTo(fx(x), fz(z))));
    ctx.closePath();
    ctx.fill();
  }

  // Mississippi River
  ctx.fillStyle = '#4b6b78';
  for (const w of data.water) {
    ctx.beginPath();
    w.polygon.forEach(([x, z], i) => (i ? ctx.lineTo(fx(x), fz(z)) : ctx.moveTo(fx(x), fz(z))));
    ctx.closePath();
    ctx.fill();
  }

  // Streets & Major Roads on Minimap
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(76, 82, 91, 0.45)';
  ctx.lineWidth = 0.85;
  for (const r of data.roads) {
    if (r.category !== 'street') continue;
    ctx.beginPath();
    r.points.forEach(([x, z], i) => (i ? ctx.lineTo(fx(x), fz(z)) : ctx.moveTo(fx(x), fz(z))));
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(45, 50, 58, 0.85)';
  ctx.lineWidth = 1.65;
  for (const r of data.roads) {
    if (r.category !== 'major') continue;
    ctx.beginPath();
    r.points.forEach(([x, z], i) => (i ? ctx.lineTo(fx(x), fz(z)) : ctx.moveTo(fx(x), fz(z))));
    ctx.stroke();
  }

  // Buildings
  for (const b of data.buildings) {
    ctx.fillStyle = b.isLandmark ? '#8c2633' : '#bfa68f';
    ctx.beginPath();
    b.footprint.forEach(([x, z], i) => (i ? ctx.lineTo(fx(x), fz(z)) : ctx.moveTo(fx(x), fz(z))));
    ctx.closePath();
    ctx.fill();
  }

  // Click or drag on minimap to pan view there
  const miniCv = document.getElementById('minimap-canvas');
  let draggingMini = false;
  const goToMini = (ev) => {
    const rect = miniCv.getBoundingClientRect();
    const mx = Math.max(0, Math.min(MW, ev.clientX - rect.left));
    const mz = Math.max(0, Math.min(MH, ev.clientY - rect.top));
    const wx = minX + (mx / MW) * (maxX - minX);
    const wz = minZ + (mz / MH) * (maxZ - minZ);
    STATE.followTarget = null;
    STATE.cameraAnim = null;
    placeMapCamera(new THREE.Vector3(wx, topFloorAt(wx, wz), wz));
  };
  miniCv.addEventListener('pointerdown', (e) => {
    draggingMini = true;
    miniCv.setPointerCapture(e.pointerId);
    goToMini(e);
  });
  miniCv.addEventListener('pointermove', (e) => {
    if (draggingMini) goToMini(e);
  });
  miniCv.addEventListener('pointerup', () => {
    draggingMini = false;
  });
}

function updateMinimapViewportBox() {
  if (!minimapBaseCanvas) return;
  const miniCv = document.getElementById('minimap-canvas');
  const ctx = miniCv.getContext('2d');
  const MW = 196, MH = 152;
  const minX = -1350, maxX = 1480, minZ = -1080, maxZ = 1080;
  const fx = (x) => ((x - minX) / (maxX - minX)) * MW;
  const fz = (z) => ((z - minZ) / (maxZ - minZ)) * MH;

  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, MW, MH);
  ctx.drawImage(minimapBaseCanvas, 0, 0, MW, MH);

  if (walk.active) {
    ctx.save();
    ctx.translate(fx(walk.position.x), fz(walk.position.z));
    ctx.rotate(-walk.yaw);
    ctx.fillStyle = 'rgba(255, 204, 51, 0.4)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 20, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
    ctx.fill();
    ctx.fillStyle = '#ffcc33';
    ctx.strokeStyle = '#7a0019';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  const cx = fx(mapView.eye.x);
  const cz = fz(mapView.eye.z);
  const spanW = (FRUSTUM_SIZE / camera.zoom / (maxX - minX)) * MW;
  const spanH = (FRUSTUM_SIZE / camera.zoom / (maxZ - minZ)) * MH;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fillRect(cx - spanW / 2, cz - spanH / 2, spanW, spanH);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.8;
  ctx.strokeRect(cx - spanW / 2, cz - spanH / 2, spanW, spanH);
  ctx.strokeStyle = 'rgba(20, 30, 36, 0.8)';
  ctx.lineWidth = 0.75;
  ctx.strokeRect(cx - spanW / 2 - 1, cz - spanH / 2 - 1, spanW + 2, spanH + 2);
}

// Small SF index.html intro(): Parting cream cumulus clouds as camera descends onto the campus!
function playCloudFlyInIntro(targetVec, targetZoom) {
  const cv = document.createElement('canvas');
  cv.width = window.innerWidth;
  cv.height = window.innerHeight;
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:55;pointer-events:none';
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d');

  const startZoom = Math.max(0.5, targetZoom * 0.45);
  camera.zoom = startZoom;
  camera.updateProjectionMatrix();

  const W = cv.width, H = cv.height;
  const puffs = Array.from({ length: 44 }, () => {
    const a = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.random()) * 1.15;
    return {
      x: W / 2 + Math.cos(a) * rr * (W / 2),
      y: H / 2 + Math.sin(a) * rr * (H / 2),
      r: Math.max(W, H) * (0.16 + Math.random() * 0.18),
      s: 0.8 + Math.random() * 0.5,
      l: Math.random()
    };
  });

  const T0 = performance.now();
  const DUR = 1900;
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    camera.zoom = targetZoom;
    camera.updateProjectionMatrix();
    cv.remove();
  };

  window.addEventListener('pointerdown', finish, { once: true });
  window.addEventListener('wheel', finish, { once: true });

  function step(now) {
    if (finished) return;
    const p = Math.min(1, (now - T0) / DUR);
    const ease = 1 - Math.pow(1 - p, 3);

    camera.zoom = startZoom + (targetZoom - startZoom) * ease;
    camera.updateProjectionMatrix();

    ctx.clearRect(0, 0, W, H);
    const veil = Math.max(0, 1 - p * 2.4);
    if (veil > 0) {
      ctx.fillStyle = `rgba(245, 240, 228, ${veil})`;
      ctx.fillRect(0, 0, W, H);
    }

    for (const q of puffs) {
      const k = 1 + ease * (1.4 + q.s);
      const px = W / 2 + (q.x - W / 2) * k;
      const py = H / 2 + (q.y - H / 2) * k;
      const rad = q.r * (1 + ease * 0.8);
      const alpha = Math.max(0, 1 - Math.min(1, Math.max(0, (p - 0.15 * q.l) / 0.85)));
      if (alpha <= 0.01) continue;
      const gr = ctx.createRadialGradient(px, py, rad * 0.1, px, py, rad);
      gr.addColorStop(0, `rgba(250, 246, 238, ${alpha * 0.9})`);
      gr.addColorStop(0.55, `rgba(235, 229, 218, ${alpha * 0.65})`);
      gr.addColorStop(1, 'rgba(215, 208, 196, 0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    if (p >= 1) finish();
    else requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// ============================================================================
// 11. CARDS, TOOLBAR DROPDOWNS & INTERACTION HANDLERS (SMALL SF UI.JS)
// ============================================================================

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function openBuildingCard(b, shouldFly = false) {
  STATE.selectedBuilding = b;
  STATE.selectedVehicle = null;
  STATE.selectedStop = null;
  STATE.followTarget = null;
  closeDropdown();

  const ft = Math.round(b.height * 3.28084);
  const facts = [
    b.year ? `Built ${b.year}` : null,
    b.levels ? `${b.levels} ${b.levels === 1 ? 'story' : 'stories'}` : null,
    b.bldgNum ? `UMN Building #${b.bldgNum}` : null
  ].filter(Boolean).join(' · ');

  cardEl.innerHTML = `
    <button class="x" aria-label="Close">×</button>
    <h2>${esc(b.name || `${b.district} Building`)}</h2>
    ${b.address ? `<p>${esc(b.address)} · ${esc(b.district)}</p>` : `<p>${esc(b.district)}</p>`}
    ${facts ? `<p><b>${esc(facts)}</b></p>` : ''}
    ${b.department ? `<p>${esc(b.department)}</p>` : ''}
    ${b.description ? `<p>${esc(b.description)}</p>` : ''}
    <p>About ${ft.toLocaleString()} ft tall (${Math.round(b.height)} m) · Footprint ${Math.round(b.area).toLocaleString()} m²</p>
    <div class="card-actions">
      <button type="button" id="card-fly-btn">Fly closer</button>
    </div>
    <p class="meta">Outline &amp; metadata: OpenStreetMap &amp; University of Minnesota Twin Cities campus records.
    ${b.measured ? 'Height and roof shape: USGS 3DEP LiDAR.' : 'Height is estimated.'}</p>
  `;
  cardEl.hidden = false;
  cardEl.querySelector('.x').onclick = closeCard;
  cardEl.querySelector('#card-fly-btn').onclick = () => {
    flyToWorld(b.center[0], b.center[1], Math.max(camera.zoom, 2.75));
  };

  if (shouldFly) {
    flyToWorld(b.center[0], b.center[1], Math.max(camera.zoom, 2.35));
  }
}

function openVehicleCard(v) {
  STATE.selectedVehicle = v;
  STATE.selectedBuilding = null;
  STATE.selectedStop = null;
  STATE.followTarget = v;
  closeDropdown();

  const R = v.K.r || { name: v.subKind, color: '#7A0019' };
  const badge = R.name ? `<b class="badge" style="background:${R.color};color:${luminance(R.color) > 0.55 ? '#111' : '#fff'}">${esc(R.name)}</b>` : '';

  cardEl.innerHTML = `
    <button class="x" aria-label="Close">×</button>
    <h2>${badge}${esc(R.long || v.subKind)}</h2>
    <p>${esc(v.subKind)}${v.dest ? ` to <b>${esc(v.dest)}</b>` : ''}</p>
    ${v.nextStop ? `<p>Next stop: <b>${esc(v.nextStop)}</b> · arriving in 2 min</p>` : ''}
    <div class="card-actions">
      <button type="button" id="toggle-follow-btn">Following vehicle (click to release)</button>
    </div>
    <p class="meta">Vehicle ${esc(v.id)} · real-time UMN campus transit &amp; river simulation · its route is drawn on the map.</p>
  `;
  cardEl.hidden = false;

  // Insert Small SF's signature 3D spinning turntable canvas right below the title!
  cardEl.querySelector('h2').after(createVehicleTurntableCanvas(v));

  cardEl.querySelector('.x').onclick = closeCard;
  const followBtn = cardEl.querySelector('#toggle-follow-btn');
  followBtn.onclick = () => {
    if (STATE.followTarget === v) {
      STATE.followTarget = null;
      followBtn.textContent = 'Follow vehicle along route';
    } else {
      STATE.followTarget = v;
      followBtn.textContent = 'Following vehicle (click to release)';
    }
  };

  if (camera.zoom < 1.9) {
    camera.zoom = 2.15;
    camera.updateProjectionMatrix();
  }
}

function openStopCard(st) {
  STATE.selectedStop = st;
  STATE.selectedBuilding = null;
  STATE.selectedVehicle = null;
  STATE.followTarget = null;
  closeDropdown();

  const rows = st.routes.map((rName) => {
    const isGreen = rName === 'Green Line';
    const col = isGreen ? METRO_BLUE : '#7A0019';
    const badgeName = isGreen ? 'Green' : rName;
    const dest = isGreen ? 'St. Paul / Downtown Mpls' : rName === '121' ? 'Campus Connector' : rName === '122' ? 'University Ave Circulator' : '4th St Circulator';
    const m1 = 1 + ((st.name.length + rName.length) % 4);
    const m2 = m1 + 6;
    return `
      <tr class="go" data-route="${esc(badgeName)}">
        <td><b class="badge" style="background:${col};color:#fff;font-size:12px">${esc(badgeName)}</b></td>
        <td>to ${esc(dest)}</td>
        <td style="text-align:right;white-space:nowrap"><b>${m1}, ${m2} min</b></td>
      </tr>
    `;
  }).join('');

  cardEl.innerHTML = `
    <button class="x" aria-label="Close">×</button>
    <h2>${esc(st.name)}</h2>
    <p class="ctttl">Upcoming Departures (Click row to track)</p>
    <div class="ctboard"><table>${rows}</table></div>
    <p class="meta">UMN Transit Stop ${esc(st.id)} · Metro Transit &amp; Gopher Campus Shuttle predictions.</p>
  `;
  cardEl.hidden = false;
  cardEl.querySelector('.x').onclick = closeCard;

  cardEl.querySelectorAll('tr.go').forEach((tr) => {
    tr.onclick = () => {
      const rKey = tr.dataset.route;
      const match = fleet.find((v) => v.K.r && v.K.r.name === rKey);
      if (match) openVehicleCard(match);
    };
  });
}

function closeCard() {
  STATE.selectedBuilding = null;
  STATE.selectedVehicle = null;
  STATE.selectedStop = null;
  STATE.followTarget = null;
  cardEl.hidden = true;
}

function flyToWorld(tx, tz, targetZoom = 2.2) {
  walk.stop();
  STATE.followTarget = null;
  const startTarget = controls.target.clone();
  const endTarget = new THREE.Vector3(tx, topFloorAt(tx, tz), tz);
  const startZoom = camera.zoom;

  STATE.cameraAnim = {
    t0: performance.now(),
    dur: 620,
    startTarget,
    endTarget,
    startZoom,
    endZoom: targetZoom
  };
}

function closeDropdown() {
  dropEl.hidden = true;
  document.querySelectorAll('.bar .tools button[aria-expanded]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

function pickMapObject(event) {
  pointer.set(event.clientX / window.innerWidth * 2 - 1, 1 - event.clientY / window.innerHeight * 2);
  raycaster.setFromCamera(pointer, camera);
  const [building] = raycaster.intersectObjects(buildingMeshes, false);
  const [hit] = raycaster.intersectObjects(actors.meshes, false);
  if (hit && (!building || hit.distance < building.distance)) return { vehicle: actors.vehicleOf(hit) };
  return building?.object.userData;
}

function vehicleTooltip(v) {
  const route = v.K.r;
  const badge = route ? `<b style="background:${route.color};color:${luminance(route.color) > 0.55 ? '#111' : '#fff'}">${esc(route.name)}</b> ` : '';
  return `${badge}${esc(route?.long || v.subKind)}${v.dest ? `<br><span>${esc(v.dest)}</span>` : ''}<br><span>click for 3D turntable &amp; route</span>`;
}

function setupUI() {
  const findbox = document.getElementById('findbox');
  const qInput = document.getElementById('q');
  const srList = document.getElementById('sr');
  const snNote = document.getElementById('sn');
  const layersPane = document.getElementById('layers-pane');
  const skyPane = document.getElementById('sky-pane');
  const pagePane = document.getElementById('page-pane');

  const namedBuildings = STATE.data.buildings
    .filter((b) => b.name && b.name.length > 1)
    .sort((a, b) => (b.isLandmark ? 1 : 0) - (a.isLandmark ? 1 : 0) || a.name.localeCompare(b.name));

  const uniqueBuildings = [];
  const seen = new Set();
  for (const b of namedBuildings) {
    if (!seen.has(b.name)) {
      seen.add(b.name);
      uniqueBuildings.push(b);
    }
  }
  const landmarks = uniqueBuildings.filter((b) => b.isLandmark);

  function showTab(act, btn) {
    const wasOpen = btn.getAttribute('aria-expanded') === 'true';
    closeDropdown();
    if (wasOpen) return;

    btn.setAttribute('aria-expanded', 'true');
    cardEl.hidden = true;
    dropEl.hidden = false;

    findbox.hidden = act !== 'search';
    srList.hidden = act !== 'search';
    snNote.hidden = true;
    layersPane.hidden = act !== 'layers';
    skyPane.hidden = act !== 'sky';
    pagePane.hidden = !(act === 'places' || act === 'about');

    if (act === 'search') {
      qInput.value = '';
      renderSearch('');
      setTimeout(() => qInput.focus(), 20);
    } else if (act === 'places') {
      renderPlacesMenu();
    } else if (act === 'about') {
      renderAboutMenu();
    }
  }

  function renderSearch(query) {
    const q = query.trim().toLowerCase();
    const matches = q
      ? uniqueBuildings.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            b.district.toLowerCase().includes(q) ||
            (b.department && b.department.toLowerCase().includes(q)) ||
            (b.bldgNum && b.bldgNum === q)
        )
      : landmarks.slice(0, 10);

    srList.innerHTML = matches
      .slice(0, 10)
      .map(
        (b) => `
        <li>
          <button type="button" data-bldg="${b.id}">
            ${esc(b.name)}
            <small>${esc(b.district)}${b.year ? ` · Built ${b.year}` : ''}</small>
          </button>
        </li>
      `
      )
      .join('');

    srList.querySelectorAll('button[data-bldg]').forEach((bEl) => {
      bEl.onclick = () => {
        const entry = buildingById.get(bEl.dataset.bldg);
        if (entry) openBuildingCard(entry.data, true);
      };
    });
  }

  qInput.addEventListener('input', () => renderSearch(qInput.value));

  function renderPlacesMenu() {
    const groups = {
      'Northrop Mall & Riverfront': landmarks.filter((b) => b.district.includes('Northrop') || b.district.includes('Riverfront') || b.district.includes('Science')),
      'Stadium Village & Athletics': landmarks.filter((b) => b.district.includes('Stadium')),
      'West Bank & Arts Quarter': landmarks.filter((b) => b.district.includes('West Bank')),
      'Historic Knoll & Health Sciences': landmarks.filter((b) => b.district.includes('Knoll') || b.district.includes('Health'))
    };

    let html = '';
    for (const [gName, list] of Object.entries(groups)) {
      html += `<h3>${esc(gName)}</h3><ul>`;
      for (const b of list) {
        html += `<li><button type="button" data-bldg="${b.id}"><span>${esc(b.name)}</span><small>${esc(b.year || '')}</small></button></li>`;
      }
      html += `</ul>`;
    }
    pagePane.innerHTML = html;
    pagePane.querySelectorAll('button[data-bldg]').forEach((btn) => {
      btn.onclick = () => {
        const entry = buildingById.get(btn.dataset.bldg);
        if (entry) openBuildingCard(entry.data, true);
      };
    });
  }

  function renderAboutMenu() {
    pagePane.innerHTML = `
      <h3>About Small UMN</h3>
      <p>An illustrated, isometric live map of the <b>University of Minnesota Twin Cities</b> (Minneapolis campus), crafted in the editorial paper-and-ink style of Ari Dutilh’s <i>Small SF</i>.</p>
      <p>Every building footprint (1,300+ structures), street, campus mall, and bridge is built from real OpenStreetMap geometry with custom architectural facades, ink outlines, and rooftop superstructures.</p>
      <h3>Interactive Features</h3>
      <p>Drag the small walker beside the minimap onto the map to look around at street level. Click any building for its history and height, click any moving <b>METRO Green Line</b> train, <b>121 Campus Connector</b> bus, or <b>Mississippi River</b> vessel to see its 3D turntable model and follow it across campus, or click any transit stop circle for upcoming departures.</p>
      <p class="credits">Map data © OpenStreetMap contributors · UMN Twin Cities Building Records · Inspired by smallsf.com &amp; isometricsf.com.</p>
    `;
  }

  // Top Bar actions
  document.querySelectorAll('.bar .tools button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'surprise') {
        closeDropdown();
        const pool = landmarks.filter((b) => !STATE.selectedBuilding || b.id !== STATE.selectedBuilding.id);
        const pick = pool[Math.floor(Math.random() * pool.length)] || landmarks[0];
        if (pick) openBuildingCard(pick, true);
      } else if (act === 'share') {
        const query = hereQuery();
        navigator.clipboard?.writeText(`${location.origin}${location.pathname}${query}`).catch(() => {});
        history.replaceState(null, '', query);
        const toast = document.getElementById('toast');
        toast.classList.remove('gone');
        setTimeout(() => toast.classList.add('gone'), 2200);
      } else {
        showTab(act, btn);
      }
    });
  });

  // Layers switches
  layersPane.querySelectorAll('button[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.layer;
      STATE.layers[k] = !STATE.layers[k];
      btn.setAttribute('aria-pressed', String(STATE.layers[k]));
    });
  });

  // Sky & Time controls
  const timeSlider = document.getElementById('time-slider');
  timeSlider.addEventListener('input', () => {
    STATE.timeHours = parseFloat(timeSlider.value);
    updateSkyAndAtmosphere();
  });
  skyPane.querySelectorAll('button[data-time]').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.timeHours = parseFloat(btn.dataset.time);
      timeSlider.value = STATE.timeHours;
      updateSkyAndAtmosphere();
    });
  });
  document.querySelectorAll('#weather-links button[data-wx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#weather-links button[data-wx]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      STATE.weather = btn.dataset.wx;
      updateSkyAndAtmosphere();
    });
  });

  document.querySelectorAll('#quality-links button').forEach((btn) => {
    btn.addEventListener('click', () => { chooseQuality(btn.dataset.quality, renderer); showQuality(); });
  });
  showQuality();

  // Top Right Square Buttons (.sq)
  document.querySelectorAll('#sq button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'theme') {
        const curr = document.body.dataset.ui;
        STATE.theme = curr === 'dark' ? 'light' : 'dark';
        updateSkyAndAtmosphere();
      } else if (walk.active && (act === 'in' || act === 'out')) {
        walk.zoom(act === 'in' ? 0.85 : 1.18);
      } else if (act === 'in') {
        camera.zoom = Math.min(controls.maxZoom, camera.zoom * 1.28);
        camera.updateProjectionMatrix();
      } else if (act === 'out') {
        camera.zoom = Math.max(controls.minZoom, camera.zoom / 1.28);
        camera.updateProjectionMatrix();
      } else if (act === 'rot' || act === 'north') {
        STATE.azimuthIdx = act === 'north' ? 0 : (STATE.azimuthIdx + 1) % 4;
        const deg = -45 - STATE.azimuthIdx * 90;
        document.getElementById('compass-needle')?.setAttribute('transform', `rotate(${deg} 22 22)`);
        flyToWorld(controls.target.x, controls.target.z, camera.zoom);
      } else if (act === 'full') {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
        else document.exitFullscreen?.();
      }
    });
  });

  // Pointer Hover & Click on 2D Overlay Vehicles/Stops + 3D Buildings
  let downPt = { x: 0, y: 0 };
  renderer.domElement.addEventListener('pointerdown', (e) => {
    downPt = { x: e.clientX, y: e.clientY };
    if (STATE.followTarget) STATE.followTarget = null;
  });

  renderer.domElement.addEventListener('pointermove', (e) => {
    // 1. Check 2D overlay hits first (vehicles, boats, transit stops, students)
    const hit2d = overlayHits.slice().reverse().find((h) => Math.hypot(h.x - e.clientX, h.y - e.clientY) < h.r);
    if (hit2d) {
      renderer.domElement.style.cursor = 'pointer';
      if (hit2d.stop) {
        tipEl.innerHTML = `<b>Stop</b> ${esc(hit2d.stop.name)}<br><span>click for arrivals</span>`;
      } else if (hit2d.person) {
        tipEl.innerHTML = `${esc(hit2d.person.title)}<br><span>${esc(hit2d.person.tip)}</span>`;
      } else if (hit2d.vehicle) {
        tipEl.innerHTML = vehicleTooltip(hit2d.vehicle);
      }
      tipEl.style.left = `${e.clientX + 14}px`;
      tipEl.style.top = `${e.clientY + 14}px`;
      tipEl.hidden = false;
      return;
    }

    const hit = pickMapObject(e);
    if (hit) {
      renderer.domElement.style.cursor = 'pointer';
      const b = hit.building;
      tipEl.innerHTML = hit.vehicle ? vehicleTooltip(hit.vehicle) :
        `${esc(b.name || `${b.district} Building`)}<br><span>${esc(b.district)} · ${b.levels} stories · click for details</span>`;
      tipEl.style.left = `${e.clientX + 14}px`;
      tipEl.style.top = `${e.clientY + 14}px`;
      tipEl.hidden = false;
      return;
    }

    renderer.domElement.style.cursor = 'grab';
    tipEl.hidden = true;
  });

  renderer.domElement.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 6) return;

    // Check 2D overlay hit first
    const hit2d = overlayHits.slice().reverse().find((h) => Math.hypot(h.x - e.clientX, h.y - e.clientY) < h.r);
    if (hit2d) {
      if (hit2d.stop) openStopCard(hit2d.stop);
      else if (hit2d.vehicle) openVehicleCard(hit2d.vehicle);
      return;
    }

    const hit = pickMapObject(e);
    if (hit?.vehicle) {
      openVehicleCard(hit.vehicle);
    } else if (hit?.building) {
      openBuildingCard(hit.building, false);
    } else {
      closeCard();
      closeDropdown();
    }
  });

  // Keyboard shortcuts (/ for search, Escape to close, Q/E to rotate)
  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== qInput) {
      e.preventDefault();
      const sBtn = document.querySelector('.bar .tools button[data-act="search"]');
      if (sBtn) showTab('search', sBtn);
    } else if (e.key === 'Escape') {
      closeCard();
      closeDropdown();
    } else if (document.activeElement !== qInput && (e.key === 'q' || e.key === 'Q' || e.key === 'e' || e.key === 'E')) {
      const delta = (e.key === 'q' || e.key === 'Q') ? -1 : 1;
      STATE.azimuthIdx = (STATE.azimuthIdx + delta + 4) % 4;
      const deg = -45 - STATE.azimuthIdx * 90;
      document.getElementById('compass-needle')?.setAttribute('transform', `rotate(${deg} 22 22)`);
      flyToWorld(controls.target.x, controls.target.z, camera.zoom);
    }
  });
}

// ============================================================================
// 11b. STREET VIEW: DRAG THE WALKER ONTO THE MAP (walk.js)
// ============================================================================

function setupWalk(bridges) {
  walk = createWalk({
    canvas: renderer.domElement,
    data: STATE.data,
    bridges,
    pickMeshes: buildingMeshes,
    trunkAt: foliage.trunkAt,
    ...createObstacles({ parkedCars, actors, data: STATE.data, built: [sceneModules[0].group, sceneModules[1].group, architecture.group] }),
    onBuilding: (b) => openBuildingCard(b),
    onStart: () => {
      STATE.followTarget = STATE.cameraAnim = null;
      closeCard();
      closeDropdown();
      tipEl.hidden = true;
      controls.enabled = false;
      Buildings.setBuildingGlare?.(dayPhase(STATE.timeHours) !== 'night' ? 1 : 0);
    },
    onStop: (p) => { // come back above the same spot
      controls.enabled = true;
      Buildings.setBuildingGlare?.(0);
      placeMapCamera(p.clone());
    }
  });

  const peg = document.getElementById('pegman');
  const ghost = document.getElementById('peg-ghost');
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.62, 1, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffcc33, depthTest: false, transparent: true, opacity: 0.95 })
  );
  ring.renderOrder = 50;
  ring.visible = false;
  scene.add(ring);
  const hit = new THREE.Vector3();
  let state = null; // null, 'drag' while the button is held, or 'armed' after a plain click
  let from;

  const overMap = (e) => document.elementFromPoint(e.clientX, e.clientY) === renderer.domElement;
  const aim = (e) => {
    pointer.set((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2);
    raycaster.setFromCamera(pointer, camera);
    const spot = rayToGround(raycaster.ray.origin, raycaster.ray.direction);
    if (spot) hit.set(spot.x, spot.y, spot.z);
    return spot;
  };
  const follow = (e) => {
    ghost.hidden = false;
    ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    ring.visible = overMap(e) && !!aim(e);
    ring.position.copy(hit).y += 0.2;
    ring.scale.setScalar(Math.max(2.5, 9 / camera.zoom));
    ring.updateMatrixWorld();
  };
  const finish = () => {
    state = null;
    ghost.hidden = true;
    ring.visible = false;
    peg.classList.remove('armed');
    document.body.classList.remove('dropping');
  };
  const drop = (e) => {
    const ok = overMap(e) && aim(e);
    finish();
    if (ok) walk.start(hit.x, hit.z, undefined, hit.y);
  };

  peg.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (state === 'armed') { finish(); return; }
    state = 'drag';
    from = [e.clientX, e.clientY];
    document.body.classList.add('dropping');
    follow(e);
  });
  window.addEventListener('pointermove', (e) => {
    if (!state) return;
    e.stopPropagation();
    follow(e);
  }, true);
  window.addEventListener('pointerup', (e) => {
    if (state !== 'drag') return;
    if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 6) { // a click: place with the next one
      state = 'armed';
      peg.classList.add('armed');
    } else drop(e);
  }, true);
  window.addEventListener('pointerdown', (e) => {
    if (state !== 'armed' || peg.contains(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    drop(e);
  }, true);
  window.addEventListener('keydown', (e) => { if (state && e.key === 'Escape') finish(); });
  peg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      walk.start(mapView.eye.x, mapView.eye.z, undefined, mapView.eye.y);
    }
  });
}

// ============================================================================
// 12. ANIMATION LOOP & RESIZE
// ============================================================================

let lastTime = performance.now();

const devicePixels = () => Math.min(window.devicePixelRatio || 1, quality.pixelRatio);
let drawnScale = 1;
/** Follows the governor (quality.js): fewer pixels while frames run slow, more once there is headroom. */
function followGovernor(ms, now) {
  governor.frame(ms, now);
  if (Math.abs(governor.scale - drawnScale) < 0.01) return;
  drawnScale = governor.scale;
  showQuality();
}
/** The level and render size in use, below the choices in the Sky panel. */
function showQuality() {
  const now = document.getElementById('quality-now');
  now.textContent = `Now drawing at ${quality.level} quality${governor.scale < 0.99 ? `, ${Math.round(governor.scale * 100)}% resolution` : ''}${quality.pinned ? '' : ' (chosen automatically)'}`;
  document.querySelectorAll('#quality-links button').forEach((b) => b.classList.toggle('active', b.dataset.quality === (quality.pinned ? quality.level : 'auto')));
}

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  if (now > lastTime) followGovernor(now - lastTime, now);
  lastTime = now;

  if (STATE.cameraAnim) {
    const a = STATE.cameraAnim;
    const t = Math.min(1, (now - a.t0) / a.dur);
    const ease = 1 - Math.pow(1 - t, 3);
    controls.target.lerpVectors(a.startTarget, a.endTarget, ease);
    placeMapCamera(controls.target);
    camera.zoom = a.startZoom + (a.endZoom - a.startZoom) * ease;
    camera.updateProjectionMatrix();
    if (t >= 1) STATE.cameraAnim = null;
  }

  if (Streets.groundUniforms) Streets.groundUniforms.uTime.value = now / 1000;
  if (walk.active) {
    walk.update(dt, now);
    const view = walkView(dt, now);
    updateScene(view);
    atmosphere.render(view, governor.scale);
    drawWeatherOverlay(dt);
    updateMinimapViewportBox();
    return;
  }

  if (STATE.followTarget?.worldPos) {
    const [x, y, z] = STATE.followTarget.worldPos;
    controls.target.lerp(new THREE.Vector3(x, y, z), 0.14);
    placeMapCamera(controls.target);
  }

  controls.update();
  updateScene(mapView.read(dt, now));
  atmosphere.render(mapView, governor.scale);
  if (now - loading.end > 2500) atmosphere.warmup.rest(now);

  drawOverlayFrame(mapView.pxPerMetre);
  drawWeatherOverlay(dt);
  updatePaperPins();
  updateMinimapViewportBox();
}

/** The address of this very view. */
const hereQuery = () => (walk.active ? `?walk=${walk.position.x.toFixed(1)},${walk.position.z.toFixed(1)},${walk.yaw.toFixed(2)},${walk.position.y.toFixed(1)}` :
  `?at=${Math.round(mapView.eye.x)},${Math.round(mapView.eye.z)},${camera.zoom.toFixed(2)}`);

/** The graphics card dropped the page, mostly for want of memory: come back to the same place, one level lower. */
function startOver() {
  const tries = Number(sessionStorage.getItem('umn-lost') ?? 0);
  if (!walk || tries > 2) return;
  sessionStorage.setItem('umn-lost', tries + 1);
  setTimeout(() => { location.href = `${location.pathname}${hereQuery()}&quality=${quality.level === 'high' ? 'medium' : 'low'}`; }, 300);
}

/** What the walker sees; pxPerMetre is measured one metre away. */
const walkView = (dt, now) => ({ mode: 'walk', eye: walk.position, camera: walk.camera, pxPerMetre: window.innerHeight / 2 / Math.tan(THREE.MathUtils.degToRad(walk.camera.fov) / 2), dt, now });

/**
 * Almost nothing here ever moves as an object, so three need not work out thousands of places again each
 * frame: only what moves, what a module has just added, and one of the other groups in turn, in case.
 */
function holdStill(still, moving) {
  scene.updateMatrixWorld(true);
  scene.matrixWorldAutoUpdate = false;
  const added = [], { add } = THREE.Object3D.prototype;
  let turn = 0;
  THREE.Object3D.prototype.add = function (...list) { if (list.length === 1) added.push(list[0]); return add.apply(this, list); };
  placeObjects = () => {
    for (const o of added) if (o.parent) { o.updateMatrixWorld(true); atmosphere.warmup.introduce(o, atmosphere.shadowsChanged); }
    added.length = 0;
    for (const g of moving) g.updateMatrixWorld();
    still[(turn = (turn + 1) % still.length)].updateMatrixWorld();
  };
}


/** What the overhead camera shows; eye is the land at the middle of the screen. */
const mapView = {
  mode: 'map', eye: new THREE.Vector3(), key: '',
  read(dt, now) {
    Object.assign(this, { camera, dt, now, pxPerMetre: (camera.zoom * window.innerHeight) / FRUSTUM_SIZE });
    const key = controls.target.toArray().join() + STATE.azimuthIdx;
    if (key !== this.key) {
      this.key = key;
      const spot = rayToGround(camera.position, camera.getWorldDirection(tmpVec), 3000);
      if (spot) this.eye.set(spot.x, spot.y, spot.z);
    }
    return this;
  }
};

/** Road vehicles and trains near the viewer light what is ahead of them. */
function shineHeadlights(eye) {
  const near = [];
  for (const v of actors.fleet) {
    const at = v.pose?.[0];
    if (!at || v.visible === false || v.kind === 'boat') continue;
    const d = Math.hypot(at.p[0] - eye.x, at.p[2] - eye.z);
    if (d > 110) continue;
    const half = v.K.pieces.length > 1 ? 4.5 : v.K.L / 2, c = Math.cos(at.yaw), s = Math.sin(at.yaw);
    near.push([d, [at.p[0] + c * half, at.p[1] + 0.75, at.p[2] - s * half, at.yaw, 1]]);
  }
  setBeams(near.sort((a, b) => a[0] - b[0]).map((q) => q[1]));
}

function updateScene(view) {
  view.drawnRatio = devicePixels() * governor.scale; // pixels drawn per CSS pixel
  const walking = view.mode === 'walk';
  view.sunDir = atmosphere.lightDir;
  for (const m of sceneModules) if (m.update?.(view)) atmosphere.shadowsChanged();
  if (atmosphere.lamps > 0.01) shineHeadlights(view.eye);
  atmosphere.update(view);
  // Older module interfaces
  parkedCars?.setNear?.(walking || view.pxPerMetre > 4.5);
  placeObjects();
}

function onResize() {
  const aspect = window.innerWidth / window.innerHeight;
  camera.left = (-FRUSTUM_SIZE * aspect) / 2;
  camera.right = (FRUSTUM_SIZE * aspect) / 2;
  camera.top = FRUSTUM_SIZE / 2;
  camera.bottom = -FRUSTUM_SIZE / 2;
  camera.updateProjectionMatrix();
  walk.resize();
  renderer.setPixelRatio(devicePixels()); // the window may have moved to another screen
  renderer.setSize(window.innerWidth, window.innerHeight);
}

initApp();
