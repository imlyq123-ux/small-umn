import * as THREE from './vendor/three.module.js';
import { MapControls } from './vendor/MapControls.js';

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
let ambientLight, hemiLight, sunLight;
let groundMat, waterMat, parkMat, pitchMat;
let buildingMeshes = [];
let buildingById = new Map();
const buildingOccluders = [];
const carMeshes = [];
let highlightedTrafficRoute;
let styleMaterials = {};
let windowTextures = {};
let streetLightsGroup;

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
    const item = { pts, minX, maxX, minZ, maxZ, minH: b.minHeight || 0, h: b.height + (b.isLandmark ? 5 : 1.5) };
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
  // Check up to 75m of height above the vehicle along the camera ray
  const maxSteps = 22;
  const stepDist = 4.2;
  let lastKey = '';
  let cellBldgs = null;

  for (let s = 1; s <= maxSteps; s++) {
    const d = s * stepDist;
    const py = wy + rayDy * d;
    if (py > 72) break; // Above tallest campus building
    const px = wx + rayDx * d;
    const pz = wz + rayDz * d;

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

// Compute fraction (0..1) of vehicle that is visible in the open (not behind a building)
function computeVehicleVisibility(wx, wy, wz, dir, L, Hh, fwd) {
  const rayDx = -fwd[0], rayDy = -fwd[1], rayDz = -fwd[2];
  const sampleOffsets = L > 15 ? [-L * 0.38, -L * 0.14, L * 0.14, L * 0.38] : [-L * 0.3, 0, L * 0.3];
  const checkY = wy + Hh * 0.55;
  let visibleCount = 0;
  for (let i = 0; i < sampleOffsets.length; i++) {
    const off = sampleOffsets[i];
    const sx = wx + dir[0] * off;
    const sz = wz + dir[1] * off;
    if (!isPointOccludedByBuilding(sx, checkY, sz, rayDx, rayDy, rayDz)) {
      visibleCount++;
    }
  }
  return visibleCount / sampleOffsets.length;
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
let peopleList = [];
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
// 1. ILLUSTRATED ARCHITECTURAL TEXTURES & INK-OUTLINED MATERIALS
// ============================================================================

function createIllustratedFacadeTexture(opts) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Warm hand-illustrated base wall wash
  ctx.fillStyle = opts.wallColor;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle architectural paper grain & horizontal stone/brick coursing
  ctx.fillStyle = opts.bandColor || 'rgba(40, 32, 24, 0.08)';
  for (let y = 0; y < 256; y += 16) {
    ctx.fillRect(0, y, 256, 1.5);
  }
  // Vertical pilaster ribs
  const cols = opts.cols || 4;
  const rows = opts.rows || 4;
  const cellW = 256 / cols;
  const cellH = 256 / rows;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
  for (let c = 0; c < cols; c++) {
    ctx.fillRect(c * cellW, 0, 3, 256);
  }

  // Cornice belt at top of tile
  ctx.fillStyle = opts.trimColor || 'rgba(35, 30, 25, 0.16)';
  ctx.fillRect(0, 0, 256, opts.trimHeight || 5);
  if (opts.trimColor) {
    // Secondary architectural spandrel band on each floor level
    for (let r = 1; r < rows; r++) {
      ctx.fillRect(0, r * cellH - 2, 256, 3.5);
    }
  }

  const winW = cellW * (opts.winW || 0.54);
  const winH = cellH * (opts.winH || 0.58);

  let seed = opts.seed || 101;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const wx = c * cellW + (cellW - winW) * 0.5;
      const wy = r * cellH + (cellH - winH) * 0.5 + 2;

      // Recessed window shadow frame (top & left deeper shadow)
      ctx.fillStyle = 'rgba(24, 22, 20, 0.55)';
      ctx.fillRect(wx - 2, wy - 2, winW + 4, winH + 4);

      // Stone window sill at bottom
      ctx.fillStyle = opts.sillColor || '#e5dec9';
      ctx.fillRect(wx - 3, wy + winH + 1, winW + 6, 3.5);

      // Window pane fill
      const isLit = rand() < (opts.litRatio || 0.38);
      if (opts.isNight && isLit) {
        const g = ctx.createLinearGradient(wx, wy, wx, wy + winH);
        g.addColorStop(0, '#fff3c4');
        g.addColorStop(1, '#f5b851');
        ctx.fillStyle = g;
      } else {
        const g = ctx.createLinearGradient(wx, wy, wx + winW, wy + winH);
        g.addColorStop(0, opts.glassTop || '#334858');
        g.addColorStop(1, opts.glassBot || '#476173');
        ctx.fillStyle = g;
      }
      ctx.fillRect(wx, wy, winW, winH);

      // Window muntin/mullion crossbars (architectural illustration detail)
      ctx.fillStyle = opts.mullionColor || 'rgba(235, 228, 212, 0.38)';
      ctx.fillRect(wx + winW * 0.5 - 0.8, wy, 1.6, winH);
      ctx.fillRect(wx, wy + winH * 0.42, winW, 1.5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(0.075, 0.075);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

  // Realistic Color Palette for UMN Campus Architecture (true brick reds, limestone, dark slate roofs, deep glass, steel & copper)
const ILLUSTRATED_STYLES = {
  classical_mall: {
    wall: '#a34836',      // Cass Gilbert Northrop Mall warm red-brown tapestry brick with Kasota limestone entablatures
    roof: '#4a525a',      // Dark slate roof membrane
    parapet: '#dfd3be',
    trimColor: '#dfd3be', // Cream Kasota limestone cornice & belt courses
    trimHeight: 11,
    sillColor: '#e6dcc8',
    glassTop: '#162c3d',
    glassBot: '#274963',
    cols: 4, rows: 4
  },
  keller_brick: {
    wall: '#963527',      // Kenneth H. Keller Hall engineering red brick with precast limestone bands & ribbon glass
    roof: '#3d454d',
    parapet: '#d8cfc0',
    trimColor: '#d9d0c1', // Precast concrete/limestone horizontal spandrel bands
    trimHeight: 8,
    sillColor: '#d9d0c1',
    glassTop: '#102a42',
    glassBot: '#1f4e78',
    cols: 5, rows: 5,
    winW: 0.76, winH: 0.56
  },
  historic_knoll: {
    wall: '#8c2d23',      // Pillsbury & Folwell deep Richardsonian Romanesque red sandstone & brick
    roof: '#273038',      // Dark charcoal slate shingle roof
    parapet: '#732219',
    glassTop: '#142430',
    glassBot: '#243c4f',
    cols: 4, rows: 4
  },
  historic_castle: {
    wall: '#9e472a',      // Armory historic red-orange terracotta brick
    roof: '#332d29',      // Dark slate castle roof
    parapet: '#82381f',
    glassTop: '#17222b',
    glassBot: '#293b4a',
    cols: 3, rows: 4
  },
  weisman_silver: {
    wall: '#dce4ed',      // Frank Gehry brushed stainless steel
    roof: '#eef3f8',
    parapet: '#b8c4d1',
    glassTop: '#1e5a85',
    glassBot: '#3b82b5',
    cols: 2, rows: 2,
    metalness: 0.72, roughness: 0.22
  },
  mcnamara_copper: {
    wall: '#a84e32',      // Predock raw copper cladding & pink granite
    roof: '#6e321f',
    parapet: '#8f4028',
    glassTop: '#183247',
    glassBot: '#2b5170',
    cols: 3, rows: 4
  },
  stadium_maroon: {
    wall: '#7a0019',      // Huntington Bank Stadium true UMN Gopher Maroon brick
    roof: '#5c0013',
    parapet: '#ffcc33',
    glassTop: '#1a242e',
    glassBot: '#2e3e4f',
    cols: 6, rows: 4
  },
  athletics_brick: {
    wall: '#851e1b',      // Williams Arena ("The Barn") & Mariucci deep red brick
    roof: '#3f4a54',      // Steel arena barrel roof
    parapet: '#6b1614',
    glassTop: '#182836',
    glassBot: '#294257',
    cols: 5, rows: 3
  },
  brutalist_tower: {
    wall: '#c4bfb4',      // Moos Tower / Heller Hall architectural precast concrete
    roof: '#525861',      // Dark commercial tar/gravel roof deck
    parapet: '#b0aa9e',
    glassTop: '#122230',
    glassBot: '#1f384d',
    cols: 6, rows: 6
  },
  brutalist_concrete: {
    wall: '#b5afa4',      // Rarig Center raw cast concrete
    roof: '#4b5057',
    parapet: '#9e988e',
    glassTop: '#14222e',
    glassBot: '#243a4d',
    cols: 3, rows: 3
  },
  brutalist_brick: {
    wall: '#96382b',      // Wilson Library red-brown brick
    roof: '#494e54',
    parapet: '#7d2d22',
    glassTop: '#162736',
    glassBot: '#254057',
    cols: 5, rows: 4
  },
  modern_glass_brick: {
    wall: '#3b6991',      // Carlson School, Keller Hall, Ted Mann blue architectural curtain-wall glass
    roof: '#414a52',
    parapet: '#2c5273',
    glassTop: '#0f2c47',
    glassBot: '#1d4d78',
    cols: 6, rows: 5
  },
  modern_glass_gold: {
    wall: '#2b6cb0',      // Bruininks Hall blue glass & Gopher Gold accents
    roof: '#d99b26',
    parapet: '#b8801a',
    glassTop: '#0c2947',
    glassBot: '#1a4978',
    cols: 6, rows: 5
  },
  westbank_brick: {
    wall: '#943a2c',      // West Bank red brick
    roof: '#4a5057',
    parapet: '#7a2e22',
    glassTop: '#162736',
    glassBot: '#264157',
    cols: 4, rows: 4
  },
  health_modern: {
    wall: '#8aa8bf',      // Health Sciences steel & clinical glass facade
    roof: '#4b5661',
    parapet: '#7291a8',
    glassTop: '#122e45',
    glassBot: '#204b6e',
    cols: 5, rows: 5
  },
  dorm_brick: {
    wall: '#9c3628',      // Superblock & Comstock classic red brick residence halls
    roof: '#3d4247',
    parapet: '#802b1f',
    glassTop: '#172938',
    glassBot: '#28445c',
    cols: 5, rows: 5
  },
  parking_concrete: {
    wall: '#8c9299',      // Cool gray precast concrete parking ramps
    roof: '#5c6269',
    parapet: '#757b82',
    glassTop: '#171c21',
    glassBot: '#242b33',
    cols: 6, rows: 3,
    winH: 0.42, winW: 0.78
  },
  urban_commercial: {
    wall: '#a8583b',      // Dinkytown & Stadium Village commercial brick
    roof: '#3a4047',
    parapet: '#8c472e',
    glassTop: '#172736',
    glassBot: '#294259',
    cols: 4, rows: 4
  },
  residential_wood: {
    wall: '#e6dec8',      // Residential clapboard siding
    roof: '#3b332d',      // Dark asphalt shingle roof
    parapet: '#cfc6b0',
    glassTop: '#1b2d3d',
    glassBot: '#2d4861',
    cols: 3, rows: 2
  },
  campus_brick: {
    wall: '#99392b',      // Classic UMN red academic brick
    roof: '#474d54',
    parapet: '#7d2d21',
    glassTop: '#162838',
    glassBot: '#284359',
    cols: 4, rows: 4
  }
};

function initIllustratedMaterials() {
  let idx = 1;
  for (const [key, cfg] of Object.entries(ILLUSTRATED_STYLES)) {
    const dayTex = createIllustratedFacadeTexture({
      wallColor: cfg.wall,
      glassTop: cfg.glassTop,
      glassBot: cfg.glassBot,
      trimColor: cfg.trimColor,
      trimHeight: cfg.trimHeight,
      sillColor: cfg.sillColor,
      cols: cfg.cols,
      rows: cfg.rows,
      winW: cfg.winW,
      winH: cfg.winH,
      isNight: false,
      seed: idx * 131
    });
    const nightTex = createIllustratedFacadeTexture({
      wallColor: cfg.wall,
      glassTop: cfg.glassTop,
      glassBot: cfg.glassBot,
      trimColor: cfg.trimColor,
      trimHeight: cfg.trimHeight,
      sillColor: cfg.sillColor,
      cols: cfg.cols,
      rows: cfg.rows,
      winW: cfg.winW,
      winH: cfg.winH,
      isNight: true,
      litRatio: 0.45,
      seed: idx * 131
    });

    windowTextures[key] = { dayTex, nightTex };

    const roofMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(cfg.roof),
      roughness: cfg.roughness ?? 0.82,
      metalness: cfg.metalness ?? 0.05
    });

    const wallMat = new THREE.MeshStandardMaterial({
      map: dayTex,
      roughness: cfg.roughness ?? 0.78,
      metalness: cfg.metalness ?? 0.06
    });

    styleMaterials[key] = [roofMat, wallMat];
    idx++;
  }
}

// ============================================================================
// 2. THREE.JS ISOMETRIC SCENE & ILLUSTRATED WORLD BUILDER
// ============================================================================

async function initApp() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color('#dfd8c8'); // Warm parchment ground base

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

  const initTarget = new THREE.Vector3(initX, 0, initZ);
  const az = AZIMUTH_ANGLES[STATE.azimuthIdx];
  const horizDist = ISO_DIST * Math.cos(ELEVATION_ANGLE);
  const vertDist = ISO_DIST * Math.sin(ELEVATION_ANGLE);

  camera.position.set(
    initTarget.x + horizDist * Math.cos(az),
    initTarget.y + vertDist,
    initTarget.z + horizDist * Math.sin(az)
  );
  camera.zoom = initZoom;
  camera.updateProjectionMatrix();

  renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  mapEl.appendChild(renderer.domElement);

  controls = new MapControls(camera, renderer.domElement);
  controls.target.copy(initTarget);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.screenSpacePanning = false;
  controls.minZoom = 0.48;
  controls.maxZoom = 6.0;
  controls.enableRotate = false; // True fixed isometric projection like Small SF (rotate in 90° steps)
  controls.update();

  // Warm illustrated lighting setup
  ambientLight = new THREE.AmbientLight(0xfff6e5, 0.85);
  scene.add(ambientLight);

  hemiLight = new THREE.HemisphereLight(0xfff8eb, 0xb5a892, 0.68);
  hemiLight.position.set(0, 600, 0);
  scene.add(hemiLight);

  sunLight = new THREE.DirectionalLight(0xfff1d6, 1.85);
  sunLight.position.set(-750, 950, 580);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.width = 2048;
  sunLight.shadow.mapSize.height = 2048;
  const d = 1400;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.camera.near = 100;
  sunLight.shadow.camera.far = 3000;
  sunLight.shadow.bias = -0.00035;
  scene.add(sunLight);

  initIllustratedMaterials();

  const res = await fetch('./campus_data.json');
  STATE.data = await res.json();

  initBuildingOcclusionIndex(STATE.data.buildings);
  buildIllustratedGroundAndRiver(STATE.data);
  buildDetailedRoadsAndBridges(STATE.data);
  buildIllustratedBuildings(STATE.data);
  buildIllustratedTrees(STATE.data);

  initFleetAndPeople(STATE.data);
  buildMinimapOverview(STATE.data);
  setupUI();
  updateSkyAndAtmosphere();

  // Play Small SF's signature parting clouds intro animation!
  if (!qs.has('nointro')) {
    playCloudFlyInIntro(initTarget, initZoom);
  }

  window.addEventListener('resize', onResize);
  requestAnimationFrame(tick);
}

// ============================================================================
// 3. WARM ILLUSTRATED GROUND, MISSISSIPPI RIVER GORGE & PARKS
// ============================================================================

function polygonToShape(pts, holes = []) {
  if (!pts || pts.length < 3) return null;
  const shape = new THREE.Shape();
  // Ensure counter-clockwise winding in 2D shape coordinates (x, -z)
  let area2 = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const x0 = pts[i][0], y0 = -pts[i][1];
    const x1 = pts[(i + 1) % n][0], y1 = -pts[(i + 1) % n][1];
    area2 += x0 * y1 - x1 * y0;
  }
  const ordered = area2 < 0 ? pts.slice().reverse() : pts;
  shape.moveTo(ordered[0][0], -ordered[0][1]);
  for (let i = 1; i < ordered.length; i++) {
    shape.lineTo(ordered[i][0], -ordered[i][1]);
  }
  shape.closePath();
  for (const ring of holes) {
    const hole = polygonToShape(ring);
    if (hole) shape.holes.push(hole);
  }
  return shape;
}

function createWaterRippleTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#185a82';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle water surface wave highlights
  ctx.strokeStyle = 'rgba(175, 225, 255, 0.18)';
  ctx.lineWidth = 1.5;
  for (let y = 8; y < 256; y += 16) {
    for (let x = (y % 32); x < 256; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + 12, y - 2.5, x + 24, y);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(0.02, 0.02);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTerrainGrassTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');

  // Natural Minnesota campus grass green base
  ctx.fillStyle = '#3b7d3c';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle organic grass blade & turf variation
  let seed = 313;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < 1200; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(82, 160, 75, 0.25)' : 'rgba(35, 92, 38, 0.22)';
    ctx.fillRect(x, y, 3, 3);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(95, 75);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildIllustratedGroundAndRiver(data) {
  const group = new THREE.Group();

  // Realistic green campus grass terrain base
  const groundGeo = new THREE.PlaneGeometry(3600, 2800);
  groundGeo.rotateX(-Math.PI / 2);
  groundMat = new THREE.MeshStandardMaterial({
    map: createTerrainGrassTexture(),
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.01
  });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = 0;
  ground.receiveShadow = true;
  group.add(ground);

  // Mississippi River gorge limestone bluffs & deep blue river water
  const bluffMat = new THREE.MeshStandardMaterial({
    color: 0x8c8270,
    roughness: 0.9
  });
  waterMat = new THREE.MeshStandardMaterial({
    map: createWaterRippleTexture(),
    color: 0x1d6896,
    roughness: 0.25,
    metalness: 0.22
  });

  const inkEdgeMat = new THREE.LineBasicMaterial({
    color: 0x103852,
    transparent: true,
    opacity: 0.55
  });

  for (const w of data.water) {
    const shape = polygonToShape(w.polygon);
    if (!shape) continue;

    // Stepped river bluff edge
    const bluffGeo = new THREE.ShapeGeometry(shape);
    bluffGeo.rotateX(-Math.PI / 2);
    const bluffMesh = new THREE.Mesh(bluffGeo, bluffMat);
    bluffMesh.position.y = 0.12;
    bluffMesh.receiveShadow = true;
    group.add(bluffMesh);

    // Water surface
    const waterGeo = new THREE.ShapeGeometry(shape);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = 0.24;
    waterMesh.receiveShadow = true;
    group.add(waterMesh);

    // Shoreline contour
    const pts3d = w.polygon.map(([px, pz]) => new THREE.Vector3(px, 0.28, pz));
    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts3d);
    group.add(new THREE.LineLoop(lineGeo, inkEdgeMat));
  }

  // Parks, Campus Lawns, The Knoll, Athletic Pitches & Concrete Courtyard Plazas
  parkMat = new THREE.MeshStandardMaterial({
    color: 0x2e7532, // Rich real park grass green
    roughness: 0.88
  });
  pitchMat = new THREE.MeshStandardMaterial({
    color: 0x219638, // Vibrant athletic turf green
    roughness: 0.82
  });
  const plazaMat = new THREE.MeshStandardMaterial({
    color: 0xb8bec4, // Cool light concrete pedestrian courtyard plaza
    roughness: 0.85
  });
  const parkOutlineMat = new THREE.LineBasicMaterial({
    color: 0x1e5222,
    transparent: true,
    opacity: 0.4
  });
  const plazaOutlineMat = new THREE.LineBasicMaterial({
    color: 0x484c52,
    transparent: true,
    opacity: 0.4
  });

  for (const g of data.greens) {
    const shape = polygonToShape(g.polygon);
    if (!shape) continue;
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    const isPlaza = g.type === 'plaza';
    const isPitch = g.type === 'pitch';
    const mesh = new THREE.Mesh(geo, isPlaza ? plazaMat : isPitch ? pitchMat : parkMat);
    mesh.position.y = isPlaza ? 0.23 : isPitch ? 0.22 : 0.16;
    mesh.receiveShadow = true;
    group.add(mesh);

    if (g.polygon.length >= 3) {
      const pts3d = g.polygon.map(([px, pz]) => new THREE.Vector3(px, isPlaza ? 0.25 : 0.24, pz));
      const lGeo = new THREE.BufferGeometry().setFromPoints(pts3d);
      group.add(new THREE.LineLoop(lGeo, isPlaza ? plazaOutlineMat : parkOutlineMat));
    }
  }

  // Signature Northrop Mall formal quad lawn, stone promenades & central plaza
  buildNorthropMallLandscaping(group);

  scene.add(group);
}

function buildNorthropMallLandscaping(parent) {
  // Formal quad between Northrop (-225.9, -186.3) and Coffman (-224.5, 218.8)
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xced4da, roughness: 0.85 });
  const lawnMat = new THREE.MeshStandardMaterial({ color: 0x2d8a39, roughness: 0.85 });

  // Outer concrete plaza framing Northrop Mall (strictly between X=-264 and X=-186, Z=-145 and Z=181)
  const terraceGeo = new THREE.PlaneGeometry(78, 326);
  terraceGeo.rotateX(-Math.PI / 2);
  const terrace = new THREE.Mesh(terraceGeo, stoneMat);
  terrace.position.set(-225, 0.22, 18);
  terrace.receiveShadow = true;
  parent.add(terrace);

  // Inner quad green lawn panels with cross-walkways
  for (const zOff of [-105, -25, 55, 130]) {
    const panelGeo = new THREE.PlaneGeometry(62, 66);
    panelGeo.rotateX(-Math.PI / 2);
    const panel = new THREE.Mesh(panelGeo, lawnMat);
    panel.position.set(-225, 0.28, zOff);
    panel.receiveShadow = true;
    parent.add(panel);
  }
}

// ============================================================================
// 4. DETAILED ROADS, SIDEWALK CURBS, LANE MARKINGS, CROSSWALKS & BRIDGES
// ============================================================================

function buildRibbonGeometry(points, width, yOffset) {
  if (!points || points.length < 2) return null;
  const positions = [];
  const uvs = [];
  const indices = [];
  const halfW = width * 0.5;
  let distAcc = 0;

  for (let i = 0; i < points.length; i++) {
    const curr = points[i];
    if (i > 0) {
      distAcc += Math.hypot(curr[0] - points[i - 1][0], curr[1] - points[i - 1][1]);
    }
    let dx = 0, dz = 0;
    if (i < points.length - 1) {
      const segDx = points[i + 1][0] - curr[0];
      const segDz = points[i + 1][1] - curr[1];
      const segL = Math.hypot(segDx, segDz) || 1;
      dx += segDx / segL;
      dz += segDz / segL;
    }
    if (i > 0) {
      const segDx = curr[0] - points[i - 1][0];
      const segDz = curr[1] - points[i - 1][1];
      const segL = Math.hypot(segDx, segDz) || 1;
      dx += segDx / segL;
      dz += segDz / segL;
    }
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;

    positions.push(curr[0] + nx * halfW, yOffset, curr[1] + nz * halfW);
    positions.push(curr[0] - nx * halfW, yOffset, curr[1] - nz * halfW);

    const vCoord = distAcc / 14.0;
    uvs.push(0, vCoord);
    uvs.push(1, vCoord);

    if (i < points.length - 1) {
      const base = i * 2;
      indices.push(base, base + 2, base + 1);
      indices.push(base + 1, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createAsphaltRoadTexture(isMajor = true, lanes = 0, forwardLanes = 0) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');

  // Deep charcoal-black asphalt base (pure dark grey-to-black without blue reflection)
  ctx.fillStyle = isMajor ? '#141517' : '#242629';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle grey-to-black asphalt aggregate grain
  let seed = isMajor ? 73 : 199;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < 950; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(180,180,185,0.06)' : 'rgba(0,0,0,0.32)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Dark grey curb gutter borders on both edges of the asphalt
  ctx.fillStyle = '#55585c';
  ctx.fillRect(0, 0, 7, 256);
  ctx.fillRect(249, 0, 7, 256);

  // Pitch-black tire-wear tracks inside the traffic lanes
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  ctx.fillRect(46, 0, 38, 256);
  ctx.fillRect(172, 0, 38, 256);

  if (lanes) {
    for (let i = 1; i < lanes; i++) {
      const x = 256 * i / lanes;
      if (i === forwardLanes) {
        ctx.fillStyle = '#f5b800';
        ctx.fillRect(x - 5, 0, 2.5, 256);
        ctx.fillRect(x + 2.5, 0, 2.5, 256);
      } else {
        ctx.fillStyle = '#d0d4d9';
        for (let y = 16; y < 256; y += 64) ctx.fillRect(x - 1.5, y, 3, 28);
      }
    }
  } else if (isMajor) {
    // Double yellow center line
    ctx.fillStyle = '#f5b800';
    ctx.fillRect(121, 0, 4.5, 256);
    ctx.fillRect(130.5, 0, 4.5, 256);

    // Light grey/white dashed lane dividers
    ctx.fillStyle = '#d0d4d9';
    for (let y = 16; y < 256; y += 64) {
      ctx.fillRect(64, y, 3.5, 28);
      ctx.fillRect(189, y, 3.5, 28);
    }
  } else {
    // Dashed yellow center line on 2-lane campus streets
    ctx.fillStyle = '#e6ac00';
    for (let y = 16; y < 256; y += 64) {
      ctx.fillRect(126, y, 4, 30);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSidewalkPavementTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');

  // Medium-dark slate grey sidewalk curb border (so roads read as grey-to-black rather than white ribbons)
  ctx.fillStyle = '#686c73';
  ctx.fillRect(0, 0, 128, 128);

  // Near-black outer curb shadow edge
  ctx.fillStyle = '#1c1d21';
  ctx.fillRect(0, 0, 8, 128);
  ctx.fillRect(120, 0, 8, 128);

  // Expansion joints across the grey sidewalk flags
  ctx.fillStyle = 'rgba(20, 22, 25, 0.35)';
  for (let y = 0; y < 128; y += 16) {
    ctx.fillRect(0, y, 128, 1.5);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildDetailedRoadsAndBridges(data) {
  const group = new THREE.Group();
  streetLightsGroup = new THREE.Group();

  // Grey-to-black road materials using MeshLambertMaterial (zero specular sky wash-out, preserving true dark grey/black at all camera angles):
  const sidewalkTex = createSidewalkPavementTexture();
  const majorRoadTex = createAsphaltRoadTexture(true);
  const streetRoadTex = createAsphaltRoadTexture(false);

  const sidewalkMat = new THREE.MeshLambertMaterial({
    map: sidewalkTex,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1
  });
  const majorAsphaltMat = new THREE.MeshLambertMaterial({
    map: majorRoadTex,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2
  });
  const streetAsphaltMat = new THREE.MeshLambertMaterial({
    map: streetRoadTex,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2
  });
  const markedRoadMats = new Map();
  function asphaltMaterial(road) {
    const major = road.category === 'major';
    if (!road.lanes) return major ? majorAsphaltMat : streetAsphaltMat;
    const forward = road.oneway ? 0 : road.forwardLanes ?? Math.max(1, Math.floor(road.lanes / 2));
    const key = `${major}:${road.lanes}:${forward}`;
    if (!markedRoadMats.has(key)) {
      const mat = (major ? majorAsphaltMat : streetAsphaltMat).clone();
      mat.map = createAsphaltRoadTexture(major, road.lanes, forward);
      markedRoadMats.set(key, mat);
    }
    return markedRoadMats.get(key);
  }
  const serviceAsphaltMat = new THREE.MeshLambertMaterial({
    color: 0x36393e,
    side: THREE.DoubleSide
  });
  const pathPaverMat = new THREE.MeshLambertMaterial({
    color: 0x7c8087,
    side: THREE.DoubleSide
  });
  const pathBorderMat = new THREE.MeshBasicMaterial({
    color: 0x26282c,
    side: THREE.DoubleSide
  });
  const crosswalkMat = new THREE.MeshBasicMaterial({ color: 0xd8dce0, side: THREE.DoubleSide });
  const junctionCapMat = new THREE.MeshStandardMaterial({
    color: 0x282e36,
    roughness: 0.8
  });

  const railBedMat = new THREE.MeshLambertMaterial({ color: 0x3b3834, side: THREE.DoubleSide });
  const railTieMat = new THREE.LineDashedMaterial({
    color: 0x1a1816,
    dashSize: 1.2,
    gapSize: 1.5,
    transparent: true,
    opacity: 0.85
  });
  const railTrackMat = new THREE.MeshBasicMaterial({ color: 0x1d70b8, side: THREE.DoubleSide });

  const lampBulbGeo = new THREE.SphereGeometry(1.15, 6, 6);
  const lampBulbMat = new THREE.MeshBasicMaterial({ color: 0xffe082 });
  const bridgePlinthMat = new THREE.MeshLambertMaterial({ color: 0x8a8e94, side: THREE.DoubleSide });
  const bridgeEdgeInkMat = new THREE.LineBasicMaterial({ color: 0x26231f, transparent: true, opacity: 0.45 });
  let lampIdx = 0;

  for (const r of data.roads) {
    // Clamp road/sidewalk width to maxHalfWidth so no road or sidewalk ever collides with adjacent building walls!
    const maxW = r.bridge ? 16.0 : (r.maxHalfWidth || 8.0) * 2.0;

    if (r.category === 'major') {
      const swWidth = Math.min(14.6, maxW);
      const roadWidth = Math.min(12.2, swWidth * 0.85);

      if (r.bridge) {
        // Bridge concrete girder plinth underneath the road deck
        const plinthGeo = buildRibbonGeometry(r.points, swWidth + 1.4, 0.24);
        if (plinthGeo) group.add(new THREE.Mesh(plinthGeo, bridgePlinthMat));
      }

      // 1. Raised light-concrete sidewalk pavement apron
      const curbGeo = buildRibbonGeometry(r.points, swWidth, 0.30);
      if (curbGeo) {
        const curbMesh = new THREE.Mesh(curbGeo, sidewalkMat);
        curbMesh.receiveShadow = true;
        group.add(curbMesh);
      }

      // 2. Deep charcoal-slate textured asphalt car road
      const roadGeo = buildRibbonGeometry(r.points, roadWidth, 0.37);
      if (roadGeo) {
        const roadMesh = new THREE.Mesh(roadGeo, asphaltMaterial(r));
        roadMesh.receiveShadow = true;
        group.add(roadMesh);
      }

      // 3. White zebra crosswalks at major intersections (only on non-bridge ground intersections)
      if (!r.bridge && r.points.length >= 2) {
        const p0 = r.points[0], p1 = r.points[1];
        const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        if (segLen > 28 && roadWidth >= 8.0) {
          const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
          const cwGroup = new THREE.Group();
          cwGroup.position.set(p0[0] + Math.cos(ang) * 4.2, 0.42, p0[1] + Math.sin(ang) * 4.2);
          cwGroup.rotation.y = -ang;
          const halfSpan = roadWidth * 0.38;
          for (let s = -halfSpan; s <= halfSpan; s += 1.45) {
            const barGeo = new THREE.PlaneGeometry(2.6, 0.65);
            barGeo.rotateX(-Math.PI / 2);
            const bar = new THREE.Mesh(barGeo, crosswalkMat);
            bar.position.z = s;
            cwGroup.add(bar);
          }
          group.add(cwGroup);
        }
      }

      lampIdx++;
      if (lampIdx % 2 === 0) {
        const mid = r.points[Math.floor(r.points.length / 2)];
        const bulb = new THREE.Mesh(lampBulbGeo, lampBulbMat);
        bulb.position.set(mid[0], 5.0, mid[1]);
        streetLightsGroup.add(bulb);
      }
    } else if (r.category === 'street') {
      const swWidth = Math.min(9.8, maxW);
      const roadWidth = Math.min(8.2, swWidth * 0.84);

      if (r.bridge) {
        const plinthGeo = buildRibbonGeometry(r.points, swWidth + 1.4, 0.23);
        if (plinthGeo) group.add(new THREE.Mesh(plinthGeo, bridgePlinthMat));
      }

      // 1. Light concrete sidewalk pavement apron
      const curbGeo = buildRibbonGeometry(r.points, swWidth, 0.28);
      if (curbGeo) {
        const curbMesh = new THREE.Mesh(curbGeo, sidewalkMat);
        curbMesh.receiveShadow = true;
        group.add(curbMesh);
      }

      // 2. Dark textured asphalt car street
      const roadGeo = buildRibbonGeometry(r.points, roadWidth, 0.35);
      if (roadGeo) {
        const roadMesh = new THREE.Mesh(roadGeo, asphaltMaterial(r));
        roadMesh.receiveShadow = true;
        group.add(roadMesh);
      }
    } else if (r.category === 'service') {
      if (r.bridge) continue;
      const srvWidth = Math.min(4.4, maxW);
      const roadGeo = buildRibbonGeometry(r.points, srvWidth, 0.30);
      if (roadGeo) {
        const roadMesh = new THREE.Mesh(roadGeo, serviceAsphaltMat);
        roadMesh.receiveShadow = true;
        group.add(roadMesh);
      }
    } else {
      // Skip duplicate pedestrian bridge ways over Washington Ave & 10th Ave so they don't stack extra layers
      if (r.bridge) continue;
      const pathWidth = Math.min(2.8, maxW);
      // Dark stone border curb underneath pedestrian pavement
      const borderGeo = buildRibbonGeometry(r.points, pathWidth + 0.55, 0.22);
      if (borderGeo) {
        group.add(new THREE.Mesh(borderGeo, pathBorderMat));
      }
      const pathGeo = buildRibbonGeometry(r.points, pathWidth, 0.25);
      if (pathGeo) {
        const pMesh = new THREE.Mesh(pathGeo, pathPaverMat);
        pMesh.receiveShadow = true;
        group.add(pMesh);
      }
    }
  }

  // METRO Green Line Light Rail ballast bed & twin steel rails (including across Washington Ave Bridge)
  for (const rl of data.rail) {
    const bedGeo = buildRibbonGeometry(rl.points, 5.2, 0.40);
    if (bedGeo) {
      const bedMesh = new THREE.Mesh(bedGeo, railBedMat);
      bedMesh.receiveShadow = true;
      group.add(bedMesh);
    }
    const trackGeo = buildRibbonGeometry(rl.points, 1.8, 0.44);
    if (trackGeo) {
      group.add(new THREE.Mesh(trackGeo, railTrackMat));
    }
    const pts3d = rl.points.map(([px, pz]) => new THREE.Vector3(px, 0.46, pz));
    const lGeo = new THREE.BufferGeometry().setFromPoints(pts3d);
    const ties = new THREE.Line(lGeo, railTieMat);
    ties.computeLineDistances();
    group.add(ties);
  }

  // Architectural bridge superstructures aligned flush with the Washington Ave & 10th Ave roadways
  buildDetailedWashingtonBridge(group);
  buildDetailedTenthAveBridge(group);

  streetLightsGroup.visible = false;
  scene.add(group);
  scene.add(streetLightsGroup);
}

function buildDetailedWashingtonBridge(parent) {
  // Exact OSM alignment of Washington Avenue Bridge across the Mississippi River
  const startX = -786.8, startZ = 242.0;
  const endX = -386.4, endZ = 142.4;
  const dx = endX - startX;
  const dz = endZ - startZ;
  const length = Math.hypot(dx, dz);
  const angle = Math.atan2(dz, dx);
  const midX = (startX + endX) / 2;
  const midZ = (startZ + endZ) / 2;

  const bGroup = new THREE.Group();
  bGroup.position.set(midX, 0, midZ);
  bGroup.rotation.y = -angle;

  const inkMat = new THREE.LineBasicMaterial({ color: 0x26231f, transparent: true, opacity: 0.55 });
  const steelTrussMat = new THREE.MeshStandardMaterial({ color: 0x6e675f, roughness: 0.7 });
  const enclosureBlueMat = new THREE.MeshStandardMaterial({ color: 0x366991, roughness: 0.5 });
  const roofWhiteMat = new THREE.MeshStandardMaterial({ color: 0xefe9dc, roughness: 0.7 });
  const maroonTrimMat = new THREE.MeshStandardMaterial({ color: 0x7a0019, roughness: 0.6 });
  const pierMat = new THREE.MeshStandardMaterial({ color: 0xbab1a0, roughness: 0.85 });

  // Note: The lower road & Green Line light-rail deck sits flush at y = 0.37m so cars, buses, and trains
  // connect seamlessly with the East Bank and West Bank streets without any vertical jump or double-deck floating!

  // Side steel Warren truss parapets & support columns along the edges of the roadway (y = 0.4m to 5.4m)
  const trussCount = 16;
  const step = length / trussCount;
  for (let i = 0; i <= trussCount; i++) {
    const xPos = -length / 2 + i * step;
    for (const zSide of [-11.2, 11.2]) {
      const postGeo = new THREE.BoxGeometry(1.4, 5.0, 1.0);
      const post = new THREE.Mesh(postGeo, steelTrussMat);
      post.position.set(xPos, 2.8, zSide);
      bGroup.add(post);
    }
  }

  // Side guardbeams along the lower roadway deck
  for (const zSide of [-11.2, 11.2]) {
    const railGeo = new THREE.BoxGeometry(length, 1.1, 1.2);
    const rail = new THREE.Mesh(railGeo, pierMat);
    rail.position.set(0, 0.9, zSide);
    bGroup.add(rail);
    bGroup.add(createEdgeLines(railGeo, rail.position, inkMat));
  }

  // Upper pedestrian skyway deck & iconic UMN Blue-and-Maroon enclosed pedestrian gallery (y = 5.4m to 8.8m)
  const upperDeckGeo = new THREE.BoxGeometry(length, 0.9, 23.4);
  const upperDeck = new THREE.Mesh(upperDeckGeo, roofWhiteMat);
  upperDeck.position.y = 5.5;
  upperDeck.castShadow = true;
  bGroup.add(upperDeck);
  bGroup.add(createEdgeLines(upperDeckGeo, upperDeck.position, inkMat));

  const galleryGeo = new THREE.BoxGeometry(length - 4, 2.6, 9.5);
  const gallery = new THREE.Mesh(galleryGeo, enclosureBlueMat);
  gallery.position.y = 7.25;
  gallery.castShadow = true;
  bGroup.add(gallery);
  bGroup.add(createEdgeLines(galleryGeo, gallery.position, inkMat));

  // Maroon & cream gabled roof cap along the pedestrian enclosure
  const capGeo = new THREE.BoxGeometry(length - 2, 0.7, 10.8);
  const cap = new THREE.Mesh(capGeo, maroonTrimMat);
  cap.position.y = 8.9;
  bGroup.add(cap);
  bGroup.add(createEdgeLines(capGeo, cap.position, inkMat));

  // 4 concrete river piers flanking the bridge in the Mississippi water
  for (const offset of [-135, -45, 45, 135]) {
    const pierGeo = new THREE.BoxGeometry(9.0, 2.2, 27.5);
    const pier = new THREE.Mesh(pierGeo, pierMat);
    pier.position.set(offset, 0.3, 0);
    bGroup.add(pier);
    bGroup.add(createEdgeLines(pierGeo, pier.position, inkMat));
  }

  parent.add(bGroup);
}

function buildDetailedTenthAveBridge(parent) {
  // Exact OSM alignment of Historic 10th Ave SE Concrete Arch Bridge: (-1040.2, -84.1) to (-809.8, -677.7)
  const startX = -1040.2, startZ = -84.1;
  const endX = -809.8, endZ = -677.7;
  const dx = endX - startX;
  const dz = endZ - startZ;
  const length = Math.hypot(dx, dz);
  const angle = Math.atan2(dz, dx);
  const midX = (startX + endX) / 2;
  const midZ = (startZ + endZ) / 2;

  const bGroup = new THREE.Group();
  bGroup.position.set(midX, 0, midZ);
  bGroup.rotation.y = -angle;

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xd8cfc0, roughness: 0.82 });
  const inkMat = new THREE.LineBasicMaterial({ color: 0x26231f, transparent: true, opacity: 0.5 });

  // Historic concrete arch balustrades flanking the 10th Ave roadway (flush with road at y = 0.35m)
  for (const zSide of [-6.8, 6.8]) {
    const wallGeo = new THREE.BoxGeometry(length, 1.3, 1.1);
    const wall = new THREE.Mesh(wallGeo, stoneMat);
    wall.position.set(0, 0.9, zSide);
    wall.castShadow = true;
    bGroup.add(wall);
    bGroup.add(createEdgeLines(wallGeo, wall.position, inkMat));
  }

  // Concrete pier buttresses along the river crossing
  for (const offset of [-180, -90, 0, 90, 180]) {
    const pierGeo = new THREE.BoxGeometry(8.5, 1.8, 17.5);
    const pier = new THREE.Mesh(pierGeo, stoneMat);
    pier.position.set(offset, 0.4, 0);
    bGroup.add(pier);
    bGroup.add(createEdgeLines(pierGeo, pier.position, inkMat));
  }

  parent.add(bGroup);
}

function createEdgeLines(geometry, position, material, rotation = null) {
  const edges = new THREE.EdgesGeometry(geometry, 24);
  const line = new THREE.LineSegments(edges, material);
  line.position.copy(position);
  if (rotation) {
    line.rotation.copy(rotation);
  }
  return line;
}

// ============================================================================
// 5. ILLUSTRATED 3D BUILDINGS WITH INK OUTLINES, PARAPETS, ROOFS & HVAC
// ============================================================================

function buildIllustratedBuildings(data) {
  const group = new THREE.Group();

  // Architectural Pen-and-Ink Edge Material (Small SF signature illustrated look)
  const inkEdgeMat = new THREE.LineBasicMaterial({
    color: 0x2b2621,
    transparent: true,
    opacity: 0.48
  });

  const parapetMat = new THREE.MeshStandardMaterial({
    color: 0xd8cfc0,
    roughness: 0.85
  });

  const hvacMat = new THREE.MeshStandardMaterial({
    color: 0xa8a093,
    roughness: 0.78
  });

  const skylightMat = new THREE.MeshStandardMaterial({
    color: 0x527a94,
    roughness: 0.3,
    metalness: 0.4
  });
  const weismanPodiumMaterials = [
    new THREE.MeshStandardMaterial({ color: 0x777e82, roughness: 0.87 }),
    new THREE.MeshStandardMaterial({ color: 0xa09889, roughness: 0.92 })
  ];

  let bIdx = 0;
  for (const b of data.buildings) {
    bIdx++;
    const shape = polygonToShape(b.footprint, b.holes);
    if (!shape) continue;

    const minH = b.minHeight || 0;
    const isWeisman = b.name === 'Weisman Art Museum';
    const bodyHeight = b.bodyHeight ?? (isWeisman ? 8 : b.height);
    const extrudeDepth = Math.max(2.0, bodyHeight - minH);
    const extrudeSettings = {
      depth: extrudeDepth,
      bevelEnabled: !isWeisman && b.bodyHeight === undefined,
      bevelThickness: b.isLandmark ? 0.45 : 0.2,
      bevelSize: b.isLandmark ? 0.25 : 0.12,
      bevelSegments: 1
    };

    const geo = new THREE.ExtrudeGeometry(shape, extrudeSettings);
    geo.rotateX(-Math.PI / 2);
    if (minH > 0) {
      geo.translate(0, minH, 0);
    }

    const mats = isWeisman ? weismanPodiumMaterials :
      styleMaterials[b.style] || styleMaterials.campus_brick;
    const mesh = new THREE.Mesh(geo, mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = {
      type: 'building',
      building: b
    };

    group.add(mesh);
    buildingMeshes.push(mesh);
    buildingById.set(b.id, { data: b, mesh });

    // Crisp architectural pen-and-ink edge outline on every building
    const edgesGeo = new THREE.EdgesGeometry(geo, 28);
    const edgeLines = new THREE.LineSegments(edgesGeo, inkEdgeMat);
    group.add(edgeLines);

    // Add rooftop architectural superstructure (penthouses, HVAC units, skylights, or pitched/gabled crowns)
    if (b.osmPitchedRoof) {
      addPitchedRoof(b, group, b.footprint, bodyHeight, b.height, b.roof, mats, inkEdgeMat);
    } else if (b.roofSections) {
      for (const { footprint, holes, height, base = bodyHeight, ridge, ridgeAcross } of b.roofSections) {
        const shape = polygonToShape(footprint, holes);
        const section = new THREE.ExtrudeGeometry(shape, {
          depth: height - base, bevelEnabled: false
        });
        section.rotateX(-Math.PI / 2).translate(0, base, 0);
        addBuildingDetail(b, group, section, mats, inkEdgeMat);
        if (ridge) {
          addPitchedRoof(b, group, footprint, height, ridge, 'gabled', mats, inkEdgeMat, ridgeAcross);
        }
      }
    } else {
      addRooftopArchitecture(b, bIdx, group, inkEdgeMat, parapetMat, hvacMat, skylightMat);
    }

    if (b.isLandmark) {
      addLandmarkSculpturalDetail(b, group, inkEdgeMat);
      createPaperLandmarkPin(b);
    }
  }

  group.traverse(object => {
    if (object.isMesh) buildingOccluders.push(object);
  });
  scene.add(group);
}

function addRooftopArchitecture(b, seedIdx, parent, inkMat, parapetMat, hvacMat, skylightMat) {
  if (b.area < 240 || b.isLandmark || (b.minHeight && b.minHeight > 0)) return;

  // Use the precomputed pole of inaccessibility (roofCenter & roofRadius) so rooftop units
  // NEVER overhang into courtyards or float in mid-air on U/L/C-shaped campus buildings!
  const [rx, rz] = b.roofCenter || b.center;
  const maxR = b.roofRadius ?? 0;
  if (maxR < 4.5) return; // Wing is too narrow for a rooftop box

  // Only add pitched roofs to compact rectangular 4-to-8-vertex houses/halls
  if ((b.style === 'historic_knoll' || b.style === 'residential_wood') && b.footprint.length <= 8 && maxR >= 5.0 && b.area < 950) {
    const side = Math.min(18, maxR * 1.35);
    const roofH = Math.min(4.8, side * 0.34);
    const hipGeo = new THREE.ConeGeometry(side * 0.7, roofH, 4);
    hipGeo.rotateY(Math.PI / 4);
    const hipMat = new THREE.MeshStandardMaterial({
      color: b.style === 'historic_knoll' ? 0x273038 : 0x3b332d,
      roughness: 0.8
    });
    const hip = new THREE.Mesh(hipGeo, hipMat);
    hip.position.set(rx, b.height + roofH * 0.5, rz);
    hip.castShadow = true;
    parent.add(hip);
    return;
  }

  // Mechanical penthouses & skylights strictly inscribed within maxR (with 1.5m safety margin from roof edges)
  if (b.area > 500 && maxR >= 6.0) {
    const safeR = maxR - 1.5;
    const pw = Math.min(14, safeR * 1.15);
    const pd = Math.min(11, safeR * 0.95);
    const ph = b.levels >= 6 ? 2.8 : 1.9;

    const pentGeo = new THREE.BoxGeometry(pw, ph, pd);
    const pent = new THREE.Mesh(pentGeo, hvacMat);
    pent.position.set(rx, b.height + ph * 0.5, rz);
    pent.castShadow = true;
    parent.add(pent);
    parent.add(createEdgeLines(pentGeo, pent.position, inkMat));

    // Secondary skylight / chiller only if the inscribed circle has room for both
    if (b.area > 1600 && safeR >= 11.5) {
      const isGlass = b.style.includes('glass') || b.style === 'classical_mall';
      const unitW = Math.min(7.5, safeR * 0.5);
      const unitD = Math.min(6.0, safeR * 0.45);
      const unitH = isGlass ? 1.4 : 1.6;
      const unitGeo = new THREE.BoxGeometry(unitW, unitH, unitD);
      const unit = new THREE.Mesh(unitGeo, isGlass ? skylightMat : parapetMat);
      unit.position.set(rx - pw * 0.45, b.height + unitH * 0.5, rz + pd * 0.45);
      parent.add(unit);
      parent.add(createEdgeLines(unitGeo, unit.position, inkMat));
    }
  }
}

function addBuildingDetail(building, parent, geometry, material, inkMat) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData = { type: 'building', building };
  parent.add(mesh);
  parent.add(createEdgeLines(geometry, mesh.position, inkMat));
  buildingMeshes.push(mesh);
}

function addPitchedRoof(b, parent, footprint, eave, peak, roof, mats, inkMat, across = false) {
  const corners = footprint.slice();
  const cross = corners.reduce((sum, [x, z], i) => {
    const [nextX, nextZ] = corners[(i + 1) % 4];
    return sum + x * nextZ - nextX * z;
  }, 0);
  if (cross < 0) corners.reverse();
  const length = i => Math.hypot(corners[i][0] - corners[(i + 1) % 4][0], corners[i][1] - corners[(i + 1) % 4][1]);
  const firstEdgeIsShorter = length(0) + length(2) < length(1) + length(3);
  if (firstEdgeIsShorter !== across) corners.push(corners.shift());

  const mix = (a, c, t) => a.map((value, axis) => THREE.MathUtils.lerp(value, c[axis], t));
  const start = mix(corners[0], corners[3], 0.5);
  const end = mix(corners[1], corners[2], 0.5);
  const inset = roof === 'hipped' ? Math.min(0.5, (length(1) + length(3)) / (2 * (length(0) + length(2)))) : 0;
  const [sx, sz] = mix(start, end, roof === 'pyramidal' ? 0.5 : inset);
  const [ex, ez] = mix(end, start, roof === 'pyramidal' ? 0.5 : inset);
  const left = [sx, peak, sz];
  const right = roof === 'pyramidal' || inset === 0.5 ? left : [ex, peak, ez];
  const ridge = [left, right, right, left];
  const eaves = corners.map(([x, z]) => [x, eave, z]);
  const rows = [eaves];
  if (roof === 'gambrel') {
    rows.push(eaves.map((point, i) => {
      const [x, , z] = mix(point, ridge[i], 0.35);
      return [x, THREE.MathUtils.lerp(eave, peak, 0.65), z];
    }));
  }
  rows.push(ridge);

  const geometry = new THREE.BufferGeometry();
  const vertices = [], uvs = [];
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    const startVertex = vertices.length / 3;
    const endWall = (roof === 'gabled' || roof === 'gambrel') && i % 2 === 1;
    const horizontal = Math.abs(eaves[i][0] - eaves[next][0]) >= Math.abs(eaves[i][2] - eaves[next][2]);
    for (let r = 1; r < rows.length; r++) {
      const low = rows[r - 1], high = rows[r];
      const points = high[i] === high[next]
        ? [low[i], high[i], low[next]]
        : [low[i], high[i], high[next], low[i], high[next], low[next]];
      for (const [x, y, z] of points) {
        vertices.push(x, y, z);
        uvs.push(horizontal ? x : -z, 1 - y);
      }
    }
    geometry.addGroup(startVertex, vertices.length / 3 - startVertex, endWall ? 1 : 0);
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  addBuildingDetail(b, parent, geometry, mats, inkMat);
}

function buildWeisman(b, parent, inkMat) {
  const brick = new THREE.MeshStandardMaterial({ color: 0x9d4f3c, roughness: 0.91 });
  const roof = new THREE.MeshStandardMaterial({ color: 0x555e64, roughness: 0.84 });
  const steel = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.42, metalness: 0.28, side: THREE.DoubleSide
  });
  const panelInk = new THREE.LineBasicMaterial({ color: 0x364957, transparent: true, opacity: 0.24 });
  const palette = [0xc9d6dc, 0xb3c7d1, 0xc6c9c4, 0x9cb3bf].map(color => new THREE.Color(color));
  const glass = new THREE.Color(0x2c4658);

  const galleries = [
    [18, [[-379, 168], [-371, 167], [-372, 173], [-364, 173], [-365, 165], [-354, 163],
      [-341, 165], [-342, 172], [-332.5, 172], [-332, 182], [-322, 182], [-322, 192],
      [-326, 192], [-315.5, 199], [-321, 206], [-325, 203], [-323, 210], [-330, 214],
      [-332, 210.5], [-339.8, 216.6], [-346, 209], [-341, 204], [-378, 205]]],
    [21.8, [[-381, 180], [-351, 180], [-351, 193], [-381, 193]]]
  ];
  for (const [height, footprint] of galleries) {
    const base = b.bodyHeight ?? 8;
    const geometry = new THREE.ExtrudeGeometry(polygonToShape(footprint), {
      depth: height - base, bevelEnabled: false
    }).rotateX(-Math.PI / 2).translate(0, base, 0);
    addBuildingDetail(b, parent, geometry, [roof, brick], inkMat);
  }

  // Each river-facing bay follows horizontal cross sections from the podium to the roof.
  // Cross sections are height, west face, north edge, south edge and outward bow in meters.
  const bays = [
    { back: -375, profile: [[8, -389, 176, 187, 1], [14, -391, 175, 187, 2],
      [21, -389, 173.5, 185, 2], [23.5, -388, 174, 184, 1]], windows: [[1, 1]] },
    { back: -376, profile: [[7.9, -394, 183, 192, 0], [13, -396, 184, 193, 2],
      [17.5, -394, 184, 193, 2.3], [18.5, -393, 183.5, 193, 1]], windows: [[1, 1], [1, 2]] },
    { back: -372, profile: [[7.9, -393, 188, 198, 1], [14, -390, 190, 200, 1],
      [20, -390, 189, 199, 1.5], [26, -394, 188, 198, 1.8],
      [Math.max(27, b.height), -392, 189, 195, 0.7]], windows: [[2, 2]] },
    { back: -374, profile: [[8, -392, 195, 204, 0], [14, -397, 195, 205, 2],
      [20, -394, 195, 205, 1.8], [24, -393, 195, 204, 2],
      [25, -389, 195, 203, 0.6]], windows: [[1, 1], [2, 2]] },
    { back: -370, profile: [[8, -397, 201, 211, 1], [13, -399, 201, 210.5, 1.1],
      [18, -395, 200, 210, 2], [23, -396, 200, 209, 1.1],
      [24, -394, 200, 209, 0.7]], windows: [[2, 1], [2, 2]] }
  ];
  for (const { back, profile, windows } of bays) {
    const vertices = [], colors = [], seams = [];
    const rows = profile.map(([y, x, z0, z1, bow]) => Array.from({ length: 5 }, (_, i) => {
      const t = i / 4;
      return [x - bow * Math.sin(Math.PI * t), y, THREE.MathUtils.lerp(z0, z1, t)];
    }));
    const addQuad = (a, c, d, e, color) => {
      vertices.push(...a, ...c, ...d, ...a, ...d, ...e);
      for (let i = 0; i < 6; i++) colors.push(color.r, color.g, color.b);
    };
    for (let r = 0; r < rows.length - 1; r++) {
      const lower = rows[r], upper = rows[r + 1];
      for (let i = 0; i < 4; i++) {
        const [a, c, d, e] = [lower[i], lower[i + 1], upper[i + 1], upper[i]];
        const color = palette[(i + r) % palette.length];
        if (windows.some(([row, column]) => row === r && column === i)) {
          const inset = (p, q, t) => p.map((value, axis) => THREE.MathUtils.lerp(value, q[axis], t));
          const bottomLeft = inset(a, e, 0.24), bottomRight = inset(c, d, 0.24);
          const topLeft = inset(a, e, 0.86), topRight = inset(c, d, 0.86);
          addQuad(a, c, bottomRight, bottomLeft, color);
          addQuad(bottomLeft, bottomRight, topRight, topLeft, glass);
          addQuad(topLeft, topRight, d, e, color);
        } else {
          addQuad(a, c, d, e, color);
        }
        seams.push(...a, ...c, ...a, ...e);
      }
      for (const i of [0, 4]) {
        const a = lower[i], c = upper[i];
        addQuad(a, c, [back, c[1], c[2]], [back, a[1], a[2]], palette[i ? 1 : 3]);
      }
    }
    const top = rows.at(-1);
    for (let i = 0; i < 4; i++) {
      const a = top[i], c = top[i + 1];
      addQuad(a, c, [back, c[1], c[2]], [back, a[1], a[2]], palette[0]);
    }
    addWeismanSteel(b, parent, vertices, colors, seams, steel, panelInk, inkMat);
  }

  // Swept, folded canopy above the bridge-side entrance.
  const canopy = [[-388, 10.5, 166], [-388, 12.8, 167], [-388.5, 16, 170],
    [-387.5, 19.5, 174], [-385, 22.5, 179], [-383, 23.6, 184]];
  const vertices = [], colors = [], seams = [];
  const farEdge = ([x, y, z]) => [x + 15.5, y + 1.2, z - 1.3];
  for (let i = 0; i < canopy.length - 1; i++) {
    const a = canopy[i], c = canopy[i + 1], d = farEdge(c), e = farEdge(a);
    vertices.push(...a, ...c, ...d, ...a, ...d, ...e);
    const color = palette[(i + 1) % palette.length];
    for (let j = 0; j < 6; j++) colors.push(color.r, color.g, color.b);
    seams.push(...a, ...e);
  }
  addWeismanSteel(b, parent, vertices, colors, seams, steel, panelInk, inkMat);
}

function addWeismanSteel(b, parent, vertices, colors, seams, material, panelInk, inkMat) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  addBuildingDetail(b, parent, geometry, material, inkMat);
  const panelGeometry = new THREE.BufferGeometry();
  panelGeometry.setAttribute('position', new THREE.Float32BufferAttribute(seams, 3));
  parent.add(new THREE.LineSegments(panelGeometry, panelInk));
}

function addLandmarkSculpturalDetail(b, parent, inkMat) {
  const [cx, cz] = b.roofCenter || b.center;

  if (b.name === 'Northrop') {
    // Limestone colonnade along the south entrance on Northrop Mall.
    const stone = new THREE.MeshStandardMaterial({ color: 0xe4d9c1, roughness: 0.8 });
    for (let i = 0; i < 10; i++) {
      const column = new THREE.CylinderGeometry(0.68, 0.85, 15.4, 10);
      column.translate(-242.7 + i * 3.73, 7.7, -146.1);
      addBuildingDetail(b, parent, column, stone, inkMat);
    }
    const entablature = new THREE.BoxGeometry(36.4, 2.1, 2.4).translate(-225.9, 16.45, -146.4);
    addBuildingDetail(b, parent, entablature, stone, inkMat);
  } else if (b.name === 'Huntington Bank Stadium') {
    // Detailed Gopher Football horseshoe stadium bowl: centered inside the actual OSM inner bowl hole (635.8, -190.4)
    const hx = 635.8, hz = -190.4;
    const fieldCanvas = document.createElement('canvas');
    fieldCanvas.width = 512;
    fieldCanvas.height = 256;
    const fctx = fieldCanvas.getContext('2d');

    // Lush striped football turf
    for (let i = 0; i < 16; i++) {
      fctx.fillStyle = i % 2 === 0 ? '#218c34' : '#289e3d';
      fctx.fillRect(i * 32, 0, 32, 256);
    }
    // Maroon Endzones
    fctx.fillStyle = '#7a0019';
    fctx.fillRect(0, 0, 48, 256);
    fctx.fillRect(512 - 48, 0, 48, 256);
    // Crisp white yard lines & border
    fctx.strokeStyle = 'rgba(255,255,255,0.9)';
    fctx.lineWidth = 3;
    fctx.strokeRect(12, 12, 512 - 24, 256 - 24);
    for (let x = 48; x <= 512 - 48; x += 41.6) {
      fctx.beginPath();
      fctx.moveTo(x, 12);
      fctx.lineTo(x, 244);
      fctx.stroke();
    }
    // Gold "M" at 50-yard line
    fctx.fillStyle = '#ffcc33';
    fctx.font = 'bold 64px Georgia';
    fctx.textAlign = 'center';
    fctx.textBaseline = 'middle';
    fctx.fillText('M', 256, 128);

    const fieldTex = new THREE.CanvasTexture(fieldCanvas);
    fieldTex.colorSpace = THREE.SRGBColorSpace;
    const turfGeo = new THREE.PlaneGeometry(102, 56);
    turfGeo.rotateX(-Math.PI / 2);
    const turfMesh = new THREE.Mesh(turfGeo, new THREE.MeshStandardMaterial({ map: fieldTex, roughness: 0.8 }));
    turfMesh.position.set(hx, 0.8, hz);
    turfMesh.rotation.y = -0.22;
    turfMesh.receiveShadow = true;
    parent.add(turfMesh);

    // West open-endzone video scoreboard
    const boardGeo = new THREE.BoxGeometry(5, 14, 32);
    const boardMat = new THREE.MeshStandardMaterial({ color: 0x242629, roughness: 0.6 });
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(hx - 62, b.height + 5, hz - 14);
    board.rotation.y = -0.22;
    parent.add(board);
    parent.add(createEdgeLines(boardGeo, board.position, inkMat, board.rotation));
  } else if (b.name === 'Williams Arena' || b.name === '3M Arena' || b.name === '3M Arena at Mariucci') {
    // Iconic arched barn roof for Williams Arena ("The Barn") & 3M Arena at Mariucci aligned with the Stadium Village street grid
    const isWilliams = b.name === 'Williams Arena';
    const archGeo = new THREE.CylinderGeometry(isWilliams ? 22 : 24, isWilliams ? 22 : 24, isWilliams ? 76 : 78, 18, 1, false, 0, Math.PI);
    archGeo.rotateZ(Math.PI / 2);
    const archMat = new THREE.MeshStandardMaterial({
      color: isWilliams ? 0x6e1a18 : 0x454f59,
      roughness: 0.72
    });
    const arch = new THREE.Mesh(archGeo, archMat);
    arch.position.set(isWilliams ? cx + 2.0 : cx, b.height - 1.0, isWilliams ? cz - 2.0 : cz);
    arch.rotation.y = isWilliams ? -0.51 : 1.06;
    arch.castShadow = true;
    parent.add(arch);
    parent.add(createEdgeLines(archGeo, arch.position, inkMat, arch.rotation));
  } else if (b.name === 'Weisman Art Museum') {
    buildWeisman(b, parent, inkMat);
  } else if (b.name === 'Pillsbury Hall' || b.name === 'Folwell Hall') {
    // Historic Knoll Romanesque / Jacobean clock & bell towers placed at the deepest interior pole
    const towerMat = new THREE.MeshStandardMaterial({ color: 0x8c2d23, roughness: 0.8 });
    const spireMat = new THREE.MeshStandardMaterial({ color: 0x273038, roughness: 0.75 });
    const tGeo = new THREE.BoxGeometry(9.5, 10, 9.5);
    const tower = new THREE.Mesh(tGeo, towerMat);
    tower.position.set(cx, b.height + 5, cz);
    tower.castShadow = true;
    parent.add(tower);
    parent.add(createEdgeLines(tGeo, tower.position, inkMat));

    const sGeo = new THREE.ConeGeometry(7.2, 9.5, 4);
    sGeo.rotateY(Math.PI / 4);
    const spire = new THREE.Mesh(sGeo, spireMat);
    spire.position.set(cx, b.height + 14.75, cz);
    spire.castShadow = true;
    parent.add(spire);
    parent.add(createEdgeLines(sGeo, spire.position, inkMat));
  } else if (b.name === 'Moos Health Sciences Tower') {
    const pentGeo = new THREE.BoxGeometry(22, 8, 22);
    const pentMat = new THREE.MeshStandardMaterial({ color: 0xb5afa4, roughness: 0.8 });
    const pent = new THREE.Mesh(pentGeo, pentMat);
    pent.position.set(cx, b.height + 4.0, cz);
    pent.castShadow = true;
    parent.add(pent);
    parent.add(createEdgeLines(pentGeo, pent.position, inkMat));
  } else if (b.name === 'Kenneth H Keller Hall') {
    // 1. Multi-bay pitched glass atrium skylight over Keller Hall's central interior atrium (x=20.4, z=28.0)
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x3b7aa8,
      roughness: 0.22,
      metalness: 0.45
    });
    const brickMat = new THREE.MeshStandardMaterial({
      color: 0x963527,
      roughness: 0.82
    });
    const stoneTrimMat = new THREE.MeshStandardMaterial({
      color: 0xd9d0c1,
      roughness: 0.8
    });

    // Raised atrium clerestory curb & pitched glass skylight
    const curbGeo = new THREE.BoxGeometry(17.5, 2.2, 42.0);
    const curb = new THREE.Mesh(curbGeo, stoneTrimMat);
    curb.position.set(20.4, b.height + 1.1, 29.0);
    curb.castShadow = true;
    parent.add(curb);
    parent.add(createEdgeLines(curbGeo, curb.position, inkMat));

    const skyGeo = new THREE.BoxGeometry(13.5, 2.4, 38.0);
    const sky = new THREE.Mesh(skyGeo, glassMat);
    sky.position.set(20.4, b.height + 3.4, 29.0);
    sky.castShadow = true;
    parent.add(sky);
    parent.add(createEdgeLines(skyGeo, sky.position, inkMat));

    // 2. Stepped rooftop terrace penthouses along the north & south wings overlooking the sunken Keller–Lind courtyard
    for (const [tx, tz, tw, td] of [[-12.0, 2.0, 22.0, 14.0], [-12.0, 59.0, 22.0, 14.0]]) {
      const tierGeo = new THREE.BoxGeometry(tw, 3.2, td);
      const tier = new THREE.Mesh(tierGeo, brickMat);
      tier.position.set(tx, b.height + 1.6, tz);
      tier.castShadow = true;
      parent.add(tier);
      parent.add(createEdgeLines(tierGeo, tier.position, inkMat));
    }

    // 3. Signature "Wall of Discovery" glass showcase gallery along the north Scholar's Walk facade (z = -9.2)
    const wallGeo = new THREE.BoxGeometry(46.0, 7.5, 1.8);
    const wall = new THREE.Mesh(wallGeo, glassMat);
    wall.position.set(5.0, 3.9, -8.6);
    parent.add(wall);
    parent.add(createEdgeLines(wallGeo, wall.position, inkMat));

    // 4. Sunken courtyard stepped amphitheater tiers inside Keller's western courtyard notch (X: [-24.5, 4.0], Z: [17.2, 45.3])
    for (let s = 0; s < 3; s++) {
      const stepW = 22.0 - s * 5.0;
      const stepD = 22.0 - s * 4.5;
      const stepGeo = new THREE.BoxGeometry(stepW, 0.45, stepD);
      const step = new THREE.Mesh(stepGeo, stoneTrimMat);
      step.position.set(-9.0 + s * 2.2, 0.35 + s * 0.35, 31.2);
      step.receiveShadow = true;
      parent.add(step);
      parent.add(createEdgeLines(stepGeo, step.position, inkMat));
    }
  } else if (b.name === 'Tate Laboratory of Physics') {
    // Iconic rooftop astronomy observatory dome & Cass Gilbert limestone cornice crown
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xdfd3be, roughness: 0.78 });
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xdce4ed, roughness: 0.25, metalness: 0.65 });

    const baseGeo = new THREE.BoxGeometry(28.0, 2.6, 36.0);
    const base = new THREE.Mesh(baseGeo, stoneMat);
    base.position.set(cx, b.height + 1.3, cz);
    base.castShadow = true;
    parent.add(base);
    parent.add(createEdgeLines(baseGeo, base.position, inkMat));

    // Cylindrical observatory drum + hemispherical silver telescope dome
    const drumGeo = new THREE.CylinderGeometry(5.6, 5.6, 3.6, 16);
    const drum = new THREE.Mesh(drumGeo, stoneMat);
    drum.position.set(cx + 2.0, b.height + 4.4, cz - 6.0);
    drum.castShadow = true;
    parent.add(drum);
    parent.add(createEdgeLines(drumGeo, drum.position, inkMat));

    const domeGeo = new THREE.SphereGeometry(5.5, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const dome = new THREE.Mesh(domeGeo, domeMat);
    dome.position.set(cx + 2.0, b.height + 6.2, cz - 6.0);
    dome.castShadow = true;
    parent.add(dome);
  } else if (b.name === 'Walter Library') {
    const stone = new THREE.MeshStandardMaterial({ color: 0xdfd3be, roughness: 0.76 });
    // East colonnade faces Northrop Mall below the lower roofline.
    for (let i = -3; i <= 3; i++) {
      const column = new THREE.CylinderGeometry(0.65, 0.75, 13.8, 8);
      column.translate(-266.4, 6.9, cz + i * 5.2);
      addBuildingDetail(b, parent, column, stone, inkMat);
    }
    const cornice = new THREE.BoxGeometry(2.3, 1.5, 34.1).translate(-266.7, 14.55, cz);
    addBuildingDetail(b, parent, cornice, stone, inkMat);
  } else if (b.name === 'Coffman Memorial Union') {
    const stone = new THREE.MeshStandardMaterial({ color: 0xcfc5af, roughness: 0.86 });
    for (let i = 0; i < 8; i++) {
      const pier = new THREE.BoxGeometry(0.9, 10.4, 1.15).translate(-240.5 + i * 4.67, 5.2, 189.06);
      addBuildingDetail(b, parent, pier, stone, inkMat);
    }
    const cornice = new THREE.BoxGeometry(35, 1.5, 2).translate(-224.15, 11.15, 189.3);
    addBuildingDetail(b, parent, cornice, stone, inkMat);

    // The recessed Fountain Terrace opens to Delaware Street.
    for (const [height, front] of [[0.25, 249], [0.47, 246.4], [0.68, 243.5]]) {
      const depth = front - 223.2;
      const terrace = new THREE.BoxGeometry(28.8, height, depth).translate(-224.7, height / 2, front - depth / 2);
      addBuildingDetail(b, parent, terrace, stone, inkMat);
    }
  } else if (b.name === 'Armory') {
    // Norman castle corner turrets & crenellated battlements aligned with Armory's -29.7° (-0.518 rad) footprint
    const turretMat = new THREE.MeshStandardMaterial({ color: 0x9e472a, roughness: 0.82 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x332d29, roughness: 0.78 });
    const ry = -0.518;
    const cosR = Math.cos(ry), sinR = Math.sin(ry);
    for (const [dx, dz] of [[-12, -16], [12, -16], [-12, 16], [12, 16]]) {
      const wx = cx + dx * cosR + dz * sinR;
      const wz = cz - dx * sinR + dz * cosR;
      const tGeo = new THREE.CylinderGeometry(3.6, 3.6, b.height + 5.0, 12);
      const turret = new THREE.Mesh(tGeo, turretMat);
      turret.position.set(wx, (b.height + 5.0) * 0.5, wz);
      turret.castShadow = true;
      parent.add(turret);
      parent.add(createEdgeLines(tGeo, turret.position, inkMat));

      const capGeo = new THREE.ConeGeometry(4.2, 5.5, 12);
      const cap = new THREE.Mesh(capGeo, roofMat);
      cap.position.set(wx, b.height + 7.75, wz);
      cap.castShadow = true;
      parent.add(cap);
    }
    // Arched drill-hall barrel roof in center aligned with building axis
    const hallGeo = new THREE.BoxGeometry(22.0, 3.8, 32.0);
    const hall = new THREE.Mesh(hallGeo, roofMat);
    hall.position.set(cx, b.height + 1.9, cz);
    hall.rotation.y = ry;
    parent.add(hall);
    parent.add(createEdgeLines(hallGeo, hall.position, inkMat, hall.rotation));
  } else if (b.name === 'McNamara Alumni Center') {
    // Antoine Predock's iconic angular copper-clad Memorial Hall geode & faceted skylight
    const copperMat = new THREE.MeshStandardMaterial({
      color: 0xb85535,
      roughness: 0.45,
      metalness: 0.38
    });
    const graniteMat = new THREE.MeshStandardMaterial({
      color: 0xc99b91,
      roughness: 0.78
    });

    const geodeGeo = new THREE.ConeGeometry(22.0, 15.0, 5);
    const geode = new THREE.Mesh(geodeGeo, copperMat);
    geode.position.set(cx - 4.0, b.height + 5.5, cz + 4.0);
    geode.rotation.set(0.18, 0.65, -0.14);
    geode.castShadow = true;
    parent.add(geode);

    const eGeo = new THREE.EdgesGeometry(geodeGeo, 15);
    const eLine = new THREE.LineSegments(eGeo, inkMat);
    eLine.position.copy(geode.position);
    eLine.rotation.copy(geode.rotation);
    parent.add(eLine);

    const wingGeo = new THREE.BoxGeometry(34.0, 4.2, 26.0);
    const wing = new THREE.Mesh(wingGeo, graniteMat);
    wing.position.set(cx + 6.0, b.height + 2.1, cz - 8.0);
    wing.castShadow = true;
    parent.add(wing);
    parent.add(createEdgeLines(wingGeo, wing.position, inkMat));
  } else if (b.name === 'Carlson School of Management') {
    // Soaring multi-story vaulted glass atrium skylight & rotunda drum
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x3b7aa8,
      roughness: 0.22,
      metalness: 0.48
    });
    const brickMat = new THREE.MeshStandardMaterial({ color: 0x943a2c, roughness: 0.8 });

    const atriumGeo = new THREE.BoxGeometry(38.0, 4.6, 22.0);
    const atrium = new THREE.Mesh(atriumGeo, glassMat);
    atrium.position.set(cx, b.height + 2.3, cz);
    atrium.castShadow = true;
    parent.add(atrium);
    parent.add(createEdgeLines(atriumGeo, atrium.position, inkMat));

    const rotundaGeo = new THREE.CylinderGeometry(10.5, 10.5, 5.2, 16);
    const rotunda = new THREE.Mesh(rotundaGeo, brickMat);
    rotunda.position.set(cx + 16.0, b.height + 2.6, cz + 6.0);
    rotunda.castShadow = true;
    parent.add(rotunda);
    parent.add(createEdgeLines(rotundaGeo, rotunda.position, inkMat));
  } else if (b.name === 'Robert H. Bruininks Hall') {
    // Cantilevered angular glass-and-gold rooftop solar/skylight pavilion overlooking the river bluff
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xd99b26, roughness: 0.4, metalness: 0.35 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x2b6cb0, roughness: 0.22, metalness: 0.48 });

    const pavGeo = new THREE.BoxGeometry(18.0, 3.8, 38.0);
    const pav = new THREE.Mesh(pavGeo, glassMat);
    pav.position.set(cx + 1.0, b.height + 1.9, cz + 1.0);
    pav.castShadow = true;
    parent.add(pav);
    parent.add(createEdgeLines(pavGeo, pav.position, inkMat));

    const canopyGeo = new THREE.BoxGeometry(20.0, 1.0, 42.0);
    const canopy = new THREE.Mesh(canopyGeo, goldMat);
    canopy.position.set(cx + 1.0, b.height + 4.2, cz + 1.0);
    canopy.castShadow = true;
    parent.add(canopy);
    parent.add(createEdgeLines(canopyGeo, canopy.position, inkMat));
  } else if (b.name === 'Rarig Center') {
    // Brutalist cruciform concrete fly-loft towers housing Rarig's 4 theaters
    const concMat = new THREE.MeshStandardMaterial({ color: 0xb5afa4, roughness: 0.85 });
    const loft1Geo = new THREE.BoxGeometry(22.0, 7.5, 22.0);
    const loft1 = new THREE.Mesh(loft1Geo, concMat);
    loft1.position.set(cx, b.height + 3.75, cz);
    loft1.castShadow = true;
    parent.add(loft1);
    parent.add(createEdgeLines(loft1Geo, loft1.position, inkMat));

    const loft2Geo = new THREE.BoxGeometry(34.0, 4.0, 14.0);
    const loft2 = new THREE.Mesh(loft2Geo, concMat);
    loft2.position.set(cx, b.height + 2.0, cz);
    loft2.castShadow = true;
    parent.add(loft2);
    parent.add(createEdgeLines(loft2Geo, loft2.position, inkMat));
  } else if (b.name === 'O. Meredith Wilson Library') {
    // Brutalist colonnade crown & recessed mechanical penthouse on West Bank Plaza
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xd6cfc2, roughness: 0.82 });
    const crownGeo = new THREE.BoxGeometry(44.0, 3.4, 38.0);
    const crown = new THREE.Mesh(crownGeo, stoneMat);
    crown.position.set(cx, b.height + 1.7, cz);
    crown.castShadow = true;
    parent.add(crown);
    parent.add(createEdgeLines(crownGeo, crown.position, inkMat));
  } else if (b.name === 'Ted Mann Concert Hall') {
    // Acoustic fly-tower & sloped glass lobby skylight overlooking the Mississippi
    const brickMat = new THREE.MeshStandardMaterial({ color: 0x943a2c, roughness: 0.8 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x3b7aa8, roughness: 0.25, metalness: 0.45 });

    const flyGeo = new THREE.BoxGeometry(20.0, 6.2, 18.0);
    const fly = new THREE.Mesh(flyGeo, brickMat);
    fly.position.set(cx, b.height + 3.1, cz - 2.0);
    fly.castShadow = true;
    parent.add(fly);
    parent.add(createEdgeLines(flyGeo, fly.position, inkMat));

    const lobbyGeo = new THREE.BoxGeometry(16.0, 3.4, 18.0);
    const lobby = new THREE.Mesh(lobbyGeo, glassMat);
    lobby.position.set(cx + 18.0, b.height + 1.7, cz - 8.0);
    parent.add(lobby);
    parent.add(createEdgeLines(lobbyGeo, lobby.position, inkMat));
  } else if (b.name === 'Walter F. Mondale Hall') {
    // Stepped law library penthouse & skylight core
    const brickMat = new THREE.MeshStandardMaterial({ color: 0x943a2c, roughness: 0.8 });
    const stepGeo = new THREE.BoxGeometry(32.0, 3.8, 28.0);
    const step = new THREE.Mesh(stepGeo, brickMat);
    step.position.set(cx, b.height + 1.9, cz);
    step.castShadow = true;
    parent.add(step);
    parent.add(createEdgeLines(stepGeo, step.position, inkMat));
  } else if (b.name === 'Heller Hall' || b.name === 'Social Sciences Building') {
    // West Bank high-rise modernist elevator/mechanical core penthouses
    const concMat = new THREE.MeshStandardMaterial({ color: 0xb5afa4, roughness: 0.82 });
    const pentGeo = new THREE.BoxGeometry(14.0, 4.2, 12.0);
    const pent = new THREE.Mesh(pentGeo, concMat);
    pent.position.set(cx, b.height + 2.1, cz);
    pent.castShadow = true;
    parent.add(pent);
    parent.add(createEdgeLines(pentGeo, pent.position, inkMat));
  } else if (b.name === 'Mayo Memorial Building') {
    // Iconic 14-story central tower rising from Mayo Memorial Building's central spine between its 3 courtyards
    const towerMat = new THREE.MeshStandardMaterial({ color: 0x8aa8bf, roughness: 0.72 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xc4bfb4, roughness: 0.8 });

    const towerGeo = new THREE.BoxGeometry(28.0, 30.0, 14.0);
    const tower = new THREE.Mesh(towerGeo, towerMat);
    tower.position.set(-28.0, b.height + 15.0, 295.0);
    tower.castShadow = true;
    tower.receiveShadow = true;
    parent.add(tower);
    parent.add(createEdgeLines(towerGeo, tower.position, inkMat));

    const pentGeo = new THREE.BoxGeometry(14.0, 5.0, 10.0);
    const pent = new THREE.Mesh(pentGeo, stoneMat);
    pent.position.set(-28.0, b.height + 32.5, 295.0);
    pent.castShadow = true;
    parent.add(pent);
    parent.add(createEdgeLines(pentGeo, pent.position, inkMat));
  }
}

// ============================================================================
// 6. MULTI-SPHERE ILLUSTRATED BOTANICAL TREES
// ============================================================================

function buildIllustratedTrees(data) {
  const treePositions = [...data.trees];

  // Formal double allees of trees along Northrop Mall & Pillsbury Drive
  for (let z = -145; z <= 165; z += 17) {
    treePositions.push([-262, z]);
    treePositions.push([-188, z]);
  }

  const count = treePositions.length;
  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.75, 3.0, 5);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b5344, roughness: 0.92 });

  // Soft low-poly icosahedron crown for hand-illustrated botanical canopy
  const crownGeo = new THREE.IcosahedronGeometry(3.7, 1);
  const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86 });

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, count);
  trunkInst.castShadow = true;
  crownInst.castShadow = true;
  crownInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  // Vibrant realistic forest & autumn foliage palette
  const palette = [0x236e28, 0x2d8232, 0x1c5920, 0x3b8c32, 0xd98218, 0xc2491d];

  for (let i = 0; i < count; i++) {
    const [tx, tz] = treePositions[i];
    const scale = 0.72 + ((i * 41) % 100) / 145;

    dummy.position.set(tx, 1.5 * scale, tz);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(tx, 4.4 * scale, tz);
    dummy.rotation.set(((i * 3) % 5) * 0.1, (i * 1.3) % Math.PI, 0);
    dummy.scale.set(scale * 1.05, scale * 1.2, scale * 1.05);
    dummy.updateMatrix();
    crownInst.setMatrixAt(i, dummy.matrix);

    // Mostly botanical greens with 15% autumn gold/ochre trees
    const pIdx = (i % 11 === 0) ? 4 : (i % 17 === 0) ? 5 : i % 4;
    color.setHex(palette[pIdx]);
    crownInst.setColorAt(i, color);
  }

  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;

  scene.add(trunkInst);
  scene.add(crownInst);
}

// ============================================================================
// 7. SMALL SF 2D OVERLAY ENGINE: MULTI-BLOCK INKED VEHICLES, BOATS, STOPS & WIREFRAME
// ============================================================================
// Directly modeled on smallsf.com/transit.js:
// Each vehicle is constructed from 3D part blocks ({ a0, a1, w, h0, h1, ch, ti, tw, side, roof })
// projected through the active camera into 2D screen space and drawn with directional face
// shading + crisp dark ink outlines (rgba(24,28,34,0.75)), route tags, boat wakes, and turntable preview!

const TY = '#25282c';        // Tire / bogie charcoal
const GL = '#2c3a45';        // Tinted cabin glass
const SILVER = '#dce0e3';    // Brushed aluminum body
const SILVER_HI = '#eceef0';
const GOPHER_MAROON = '#7A0019';
const GOPHER_GOLD = '#FFCC33';
const METRO_BLUE = '#005B95';
const METRO_YELLOW = '#F5B82E';

function buildBusParts(side, band, roof, artic = false) {
  const P = [];
  // Wheels
  const axles = artic ? [[0.33, 0.41], [-0.08, 0.0], [-0.41, -0.33]] : [[0.3, 0.4], [-0.38, -0.28]];
  for (const [w0, w1] of axles) {
    P.push({ a0: w0, a1: w1, w: 1.02, h0: 0, h1: 0.9, side: TY, roof: TY, noInk: true });
  }
  const addBody = (a0, a1) => {
    P.push({ a0, a1, h0: 0.42, h1: 1.15, ch: 0.25, side, roof: side, noInk: true });
    P.push({ a0, a1, w: 1.01, h0: 1.15, h1: 1.48, ch: 0.25, side: band, roof: band, noInk: true });
    P.push({ a0, a1, w: 0.985, h0: 1.48, h1: 2.45, ch: 0.25, side: GL, roof: GL, noInk: true });
    P.push({ a0, a1, h0: 2.45, h1: 3.1, ch: 0.28, ti: 0.04, tw: 0.04, side, roof });
  };
  if (artic) {
    addBody(-0.5, 0.02);
    P.push({ a0: 0.02, a1: 0.08, w: 0.9, h0: 0.45, h1: 2.98, side: '#3a3f44', roof: '#3a3f44', noInk: true });
    addBody(0.08, 0.5);
  } else {
    addBody(-0.5, 0.5);
  }
  // Windscreen
  P.push({ a0: 0.44, a1: 0.502, w: 0.9, h0: 1.05, h1: 2.65, side: GL, roof: GL, noInk: true });
  // Rooftop HVAC pod
  P.push({ a0: -0.25, a1: 0.15, w: 0.72, h0: 3.1, h1: 3.45, ch: 0.22, side: SILVER_HI, roof: '#f4f5f7' });
  return {
    L: artic ? 18.2 : 12.6,
    Wd: 2.65,
    Hh: 3.45,
    side,
    roof,
    band,
    parts: P
  };
}

function buildGreenLineLRVParts(cars = 2) {
  const P = [];
  for (let i = 0; i < cars; i++) {
    const a0 = -0.5 + i / cars + 0.005;
    const a1 = -0.5 + (i + 1) / cars - 0.005;
    const span = a1 - a0;
    const cab = span * 0.07;
    // Bogies
    for (const f of [0.18, 0.82]) {
      P.push({ a0: a0 + span * f - span * 0.06, a1: a0 + span * f + span * 0.06, w: 0.96, h0: 0, h1: 0.75, side: TY, roof: TY, noInk: true, car: i });
    }
    // Lower yellow/gold Metro skirt ribbon
    P.push({ a0, a1, h0: 0.52, h1: 1.05, ch: 0.38, side: METRO_YELLOW, roof: METRO_YELLOW, noInk: true, car: i });
    // Metro Blue belt
    P.push({ a0, a1, h0: 1.05, h1: 1.42, ch: 0.38, side: METRO_BLUE, roof: METRO_BLUE, noInk: true, car: i });
    // Panoramic window band
    P.push({ a0, a1, w: 0.985, h0: 1.42, h1: 2.62, ch: 0.38, side: GL, roof: GL, noInk: true, car: i });
    // Silver upper body & roof
    P.push({ a0, a1, h0: 2.62, h1: 3.48, ch: 0.4, ti: 0.02, tw: 0.05, side: SILVER, roof: '#c8cdd1', car: i });
    // Metro Blue aerodynamic cab ends
    for (const [e0, e1] of [[a0, a0 + cab], [a1 - cab, a1]]) {
      P.push({ a0: e0, a1: e1, w: 1.004, h0: 0.55, h1: 3.25, ch: 0.4, side: METRO_BLUE, roof: METRO_BLUE, noInk: true, car: i });
    }
  }
  return {
    L: 24 * cars,
    Wd: 2.7,
    Hh: 3.48,
    side: SILVER,
    roof: '#c8cdd1',
    band: METRO_BLUE,
    panto: true,
    parts: P
  };
}

function buildBoatParts(kind) {
  if (kind === 'riverboat') {
    // Minneapolis Queen / Padelford Sternwheeler Excursion Boat on the Mississippi
    const P = [
      { a0: -0.46, a1: 0.48, h0: 0, h1: 1.5, ch: 0.5, bow: 0.16, side: '#f5f0e6', roof: '#e6dfd1' },
      { a0: -0.38, a1: 0.32, w: 0.88, h0: 1.5, h1: 3.2, ch: 0.3, side: '#ffffff', roof: '#f0ece1' },
      { a0: -0.36, a1: 0.30, w: 0.90, h0: 2.0, h1: 2.8, side: GL, roof: GL, noInk: true },
      { a0: -0.32, a1: 0.24, w: 0.78, h0: 3.2, h1: 4.6, ch: 0.25, side: '#faf6ed', roof: '#8c2633' },
      { a0: 0.08, a1: 0.22, w: 0.52, h0: 4.6, h1: 6.1, ch: 0.18, side: '#ffffff', roof: '#2b353d' },
      // Red stern paddlewheel
      { a0: -0.52, a1: -0.42, w: 0.72, h0: 0.2, h1: 2.8, side: '#c83e2b', roof: '#a82e1e' }
    ];
    return { L: 34, Wd: 8.8, Hh: 6.1, wake: 26, type: 'passenger', parts: P };
  } else if (kind === 'barge') {
    // Mississippi River Cargo Barge & Towboat
    const P = [
      { a0: -0.48, a1: 0.48, h0: 0, h1: 1.8, ch: 0.4, bow: 0.08, side: '#3d4b54', roof: '#52616b' },
      { a0: -0.18, a1: 0.40, w: 0.82, h0: 1.8, h1: 3.5, ch: 0.2, side: '#9e4731', roof: '#b5563e' },
      { a0: -0.42, a1: -0.24, w: 0.72, h0: 1.8, h1: 4.8, ch: 0.2, side: '#f2eee4', roof: '#d94e3b' }
    ];
    return { L: 42, Wd: 9.6, Hh: 4.8, wake: 28, type: 'cargo', parts: P };
  } else {
    // UMN Gopher Rowing Shell / Coach Launch
    const P = [
      { a0: -0.48, a1: 0.48, h0: 0, h1: 1.1, ch: 0.3, bow: 0.22, side: '#7a0019', roof: '#f5efe2' },
      { a0: -0.22, a1: 0.18, w: 0.78, h0: 1.1, h1: 2.2, ch: 0.2, side: '#ffffff', roof: '#ffcc33' }
    ];
    return { L: 16, Wd: 4.6, Hh: 2.2, wake: 16, type: 'pleasure', parts: P };
  }
}

function buildCarParts(bodyColor, isRobotaxi = false) {
  const P = [
    { a0: 0.22, a1: 0.38, w: 1.03, h0: 0, h1: 0.65, side: TY, roof: TY, noInk: true },
    { a0: -0.38, a1: -0.22, w: 1.03, h0: 0, h1: 0.65, side: TY, roof: TY, noInk: true },
    { a0: -0.48, a1: 0.48, h0: 0.32, h1: 1.05, ch: 0.35, side: bodyColor, roof: bodyColor },
    { a0: -0.26, a1: 0.22, w: 0.86, h0: 1.05, h1: 1.65, ch: 0.3, ti: 0.08, tw: 0.06, side: GL, roof: bodyColor }
  ];
  if (isRobotaxi) {
    // Spinning LiDAR dome on roof (Small SF robotaxi easter egg!)
    P.push({ a0: -0.08, a1: 0.08, w: 0.38, h0: 1.65, h1: 1.98, ch: 0.1, side: '#1f2429', roof: '#00e5ff' });
  }
  return {
    L: 4.8,
    Wd: 2.05,
    Hh: 1.75,
    side: bodyColor,
    roof: bodyColor,
    robo: isRobotaxi ? { brand: 'Gopher Autonomous', model: 'UMN MnCAV Shuttle' } : null,
    parts: P
  };
}

const carBodyMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
const carLightMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
const trafficRouteMaterial = new THREE.MeshBasicMaterial({
  color: 0xe9664c, side: THREE.DoubleSide, opacity: 0.84, transparent: true
});

function addTrafficCar(vehicle) {
  const K = vehicle.K;
  const geometry = new THREE.BufferGeometry();
  const positions = [], colors = [];
  function triangle(color, a, b, c) {
    positions.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) colors.push(color.r, color.g, color.b);
  }
  for (const part of K.parts) {
    const [base, top] = vehiclePartRings(K.L, K.Wd / 2, part);
    const lower = base.map(([x, z]) => [x, part.h0, z]);
    const upper = top.map(([x, z]) => [x, part.h1, z]);
    const sideColor = new THREE.Color(part.side), roofColor = new THREE.Color(part.roof);
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      triangle(sideColor, lower[i], upper[j], lower[j]);
      triangle(sideColor, lower[i], upper[i], upper[j]);
    }
    for (let i = 1; i < upper.length - 1; i++) {
      triangle(roofColor, upper[0], upper[i + 1], upper[i]);
    }
  }
  const bodyVertices = positions.length / 3;
  geometry.addGroup(0, bodyVertices, 0);
  for (const [x, tint, direction] of [[K.L * 0.481, 0xffedc7, 1], [-K.L * 0.481, 0xd53b38, -1]]) {
    const color = new THREE.Color(tint);
    for (const z of [-0.65, 0.65]) {
      const a = [x, 0.58, z - 0.16 * direction], b = [x, 0.58, z + 0.16 * direction];
      const c = [x, 0.77, b[2]], d = [x, 0.77, a[2]];
      triangle(color, a, c, b);
      triangle(color, a, d, c);
    }
  }
  geometry.addGroup(bodyVertices, positions.length / 3 - bodyVertices, 1);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, [carBodyMaterial, carLightMaterial]);
  mesh.receiveShadow = true;
  mesh.userData.vehicle = vehicle;
  vehicle.mesh = mesh;
  carMeshes.push(mesh);
  scene.add(mesh);
}

function computePolyline(pts) {
  const s = [0];
  for (let i = 1; i < pts.length; i++) {
    s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return { pts, s, total: s[s.length - 1] || 1 };
}

function sampleAlongRounded(sh, dist, wrap = true) {
  const total = sh.total;
  const s = wrap ? ((dist % total) + total) % total : Math.max(0, Math.min(total, dist));
  let i = 1;
  while (i < sh.s.length - 1 && sh.s[i] < s) i++;
  const a = sh.pts[i - 1];
  const b = sh.pts[i];
  const L = (sh.s[i] - sh.s[i - 1]) || 1;
  const t = Math.max(0, Math.min(1, (s - sh.s[i - 1]) / L));
  const x = a[0] + (b[0] - a[0]) * t;
  const z = a[1] + (b[1] - a[1]) * t;
  const dx = (b[0] - a[0]) / L;
  const dz = (b[1] - a[1]) / L;

  // Road level is flush across approaches and bridge decks so vehicles glide smoothly without vertical jumps
  let y = 0.38;
  if (sh.isRiver) {
    y = 0.25;
  }

  return { w: [x, y, z], dir: [dx, dz], s };
}

function initFleetAndPeople(data) {
  fleet = [];
  const routes = data.transitRoutes || [];
  const robotaxiRoutes = new Set();
  const carColors = ['#d94e3b', '#e6dfd3', '#496a80', '#d49b3b', '#5a7d58', '#6a5b6e', '#c2694a', '#3d4b54'];

  for (const r of routes) {
    if (!r.points || r.points.length < 2) continue;
    const sh = computePolyline(r.points);
    if (sh.total < 50) continue;

    if (r.type === 'light_rail') {
      const K = {
        ...buildGreenLineLRVParts(2),
        r: { name: 'Green', long: 'METRO Green Line LRT', color: METRO_BLUE }
      };
      for (let i = 0; i < 2; i++) {
        fleet.push({
          id: `LRV:${901 + i + (r.id.endsWith('wb') ? 10 : 0)}`,
          kind: 'transit',
          subKind: 'Light rail train',
          dest: r.id.endsWith('wb') ? 'Target Field · Mpls' : 'Union Depot · St. Paul',
          nextStop: r.id.endsWith('wb') ? 'West Bank Station' : 'East Bank Station',
          K,
          sh,
          dist: (sh.total / 2) * i + (r.id.endsWith('wb') ? 180 : 40),
          speed: 28,
          pingPong: false,
          dirSign: 1
        });
      }
    } else if (r.type === 'campus_bus') {
      const routeNum = r.id === 'bus_121' ? '121' : r.id === 'bus_122' ? '122' : '123';
      const isArtic = routeNum === '121';
      const col = routeNum === '121' ? '#7A0019' : routeNum === '122' ? '#9e1b24' : '#b83728';
      const K = {
        ...buildBusParts(col, GOPHER_GOLD, '#e8e2d5', isArtic),
        r: { name: routeNum, long: r.name.replace(/^Route \d+ /, ''), color: col }
      };
      const count = routeNum === '121' ? 5 : 3;
      const returnTrip = r.returnPoints?.length > 1 ? computePolyline(r.returnPoints) : null;
      for (let i = 0; i < count; i++) {
        const inbound = returnTrip && i % 2 === 1;
        const trip = inbound ? returnTrip : sh;
        fleet.push({
          id: `UMN:${2100 + i + Number(routeNum)}`,
          kind: 'transit',
          subKind: isArtic ? 'Articulated Campus Shuttle' : 'UMN Campus Circulator',
          dest: routeNum === '121' ? 'St. Paul Student Center / West Bank' : routeNum === '122' ? 'University Ave & Dinkytown Loop' : '4th St & Superblock Circulator',
          nextStop: routeNum === '121' ? 'Coffman Memorial Union' : 'Jones-Eddy Circle',
          K,
          sh: trip,
          nextTrip: inbound ? sh : returnTrip,
          dist: (trip.total / count) * (i + 0.5),
          speed: 22 + (i % 2) * 3,
          pingPong: !returnTrip,
          dirSign: i % 2 === 0 ? 1 : -1
        });
      }
    } else if (r.type === 'traffic') {
      const count = r.cars ?? 5;
      sh.highlight = new THREE.Mesh(buildRibbonGeometry(sh.pts, 0.85, 0.48), trafficRouteMaterial);
      sh.highlight.visible = false;
      scene.add(sh.highlight);
      for (let i = 0; i < count; i++) {
        const isRobo = i === 0 && !robotaxiRoutes.has(r.name);
        const cHex = isRobo ? '#ffffff' : carColors[(i + r.id.length) % carColors.length];
        const K = buildCarParts(cHex, isRobo);
        const vehicle = {
          id: `CAR:${r.id}_${i}`,
          kind: 'car',
          subKind: isRobo ? 'Autonomous Campus Research Vehicle' : 'Street traffic',
          dest: r.name,
          K,
          sh,
          dist: (sh.total / count) * (i + 0.5),
          speed: 12 + (i % 4) * 0.45
        };
        addTrafficCar(vehicle);
        fleet.push(vehicle);
      }
      robotaxiRoutes.add(r.name);
    }
  }
  document.getElementById('status-cars').textContent = `${carMeshes.length} street vehicles`;

  // Add 4 Mississippi River Boats following the exact 30-point OpenStreetMap Mississippi River waterway centerline
  const riverPath = computePolyline([
    [-914.7, -436.3], [-825.1, -413.3], [-764.5, -390.3], [-691.4, -352.2], [-659.4, -322.0],
    [-617.0, -275.2], [-605.1, -250.5], [-581.9, -201.8], [-548.1, -109.9], [-534.5, -19.7],
    [-539.1, 65.2], [-543.0, 124.7], [-532.5, 207.0], [-509.2, 341.1], [-485.7, 420.5],
    [-477.2, 434.0], [-469.5, 446.1], [-445.8, 483.5], [-419.9, 510.5], [-394.4, 537.2],
    [-358.6, 561.3], [-325.0, 583.8], [-266.2, 612.1], [-240.4, 624.5], [-129.2, 652.6],
    [-9.0, 674.3], [99.4, 704.8], [245.6, 755.4], [353.3, 809.8], [428.3, 861.9]
  ]);
  riverPath.isRiver = true;

  const boatConfigs = [
    { id: 'MMSI:3674190', name: 'Minneapolis Queen', long: 'Mississippi River Sternwheeler Excursion Boat', kind: 'riverboat', dist: 160, speed: 11, dir: 1, dest: 'Lower St. Anthony Falls Lock' },
    { id: 'MMSI:3680921', name: 'Gopher Spirit VIII', long: 'UMN Women’s Rowing Varsity Shell & Launch', kind: 'rowing', dist: 580, speed: 15, dir: -1, dest: ' East Bank Boathouse Flats' },
    { id: 'MMSI:3678812', name: 'St. Anthony Tow & Barge', long: 'Upper Mississippi River Grain Barge', kind: 'barge', dist: 940, speed: 9.5, dir: 1, dest: 'St. Paul Harbor' },
    { id: 'MMSI:3681104', name: 'Minnesota Gold I', long: 'UMN Rowing Team Coaching Launch', kind: 'rowing', dist: 1250, speed: 14, dir: -1, dest: 'Washington Ave Bridge Gorge' }
  ];

  for (const bc of boatConfigs) {
    const bParts = buildBoatParts(bc.kind);
    fleet.push({
      id: bc.id,
      kind: 'boat',
      subKind: bc.long,
      dest: bc.dest,
      K: {
        ...bParts,
        r: { name: bc.name, long: bc.long, color: '#2b5b75' }
      },
      sh: riverPath,
      dist: bc.dist,
      speed: bc.speed,
      pingPong: true,
      dirSign: bc.dir
    });
  }

  // Animated students & pedestrians strolling Northrop Mall, Scholar's Walk & Washington Bridge Plaza
  peopleList = [];
  const walkPaths = [
    { name: 'Northrop Mall Promenade', x0: -255, z0: -150, x1: -255, z1: 170 },
    { name: 'Northrop Mall East Walk', x0: -195, z0: -150, x1: -195, z1: 170 },
    { name: 'Scholar’s Walk', x0: -260, z0: -50, x1: 180, z1: -50 },
    { name: 'Coffman Riverfront Plaza', x0: -290, z0: 155, x1: -140, z1: 155 },
    { name: 'West Bank Arts Plaza', x0: -910, z0: 340, x1: -780, z1: 450 }
  ];
  const coatColors = ['#7a0019', '#ffcc33', '#2e5978', '#d94e3b', '#4b6e48', '#36322e'];

  for (let i = 0; i < 45; i++) {
    const wp = walkPaths[i % walkPaths.length];
    peopleList.push({
      id: `P:${i}`,
      title: i % 5 === 0 ? 'Goldy Gopher & Campus Tour Group' : 'UMN Student on Campus Walk',
      tip: wp.name,
      wp,
      t: (i * 0.19) % 1,
      speed: 0.015 + (i % 5) * 0.004,
      dir: i % 2 === 0 ? 1 : -1,
      color: coatColors[i % coatColors.length]
    });
  }
}

// ============================================================================
// 8. SMALL SF 2D CANVAS RENDERER FOR VEHICLES, SELECTION & TURNTABLE PREVIEW
// ============================================================================

const shadeCache = new Map();
function shadeColor(hex, factor) {
  const key = hex + ((factor * 64) | 0);
  let v = shadeCache.get(key);
  if (!v) {
    const n = parseInt(hex.slice(1), 16);
    const q = ((factor * 64) | 0) / 64;
    const f = (x) => Math.round(Math.min(255, x * q));
    v = `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
    shadeCache.set(key, v);
  }
  return v;
}

function luminance(hex) {
  const n = parseInt((hex || '#333333').slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

function footprintPoly(x0, x1, h, c, bow) {
  if (bow) {
    return [[x0 + c, -h], [x1 - bow, -h], [x1, 0], [x1 - bow, h], [x0 + c, h], [x0, h - c], [x0, -h + c]];
  }
  if (c) {
    return [[x0 + c, -h], [x1 - c, -h], [x1, -h + c], [x1, h - c], [x1 - c, h], [x0 + c, h], [x0, h - c], [x0, -h + c]];
  }
  return [[x0, -h], [x1, -h], [x1, h], [x0, h]];
}

function vehiclePartRings(length, halfWidth, part) {
  const x0 = part.a0 * length, x1 = part.a1 * length;
  const width = halfWidth * (part.w ?? 1);
  const chamfer = part.ch || 0, inset = part.ti || 0, taper = part.tw || 0;
  const bow = (part.bow || 0) * length;
  const corner = bow ? Math.min(chamfer, width) : chamfer;
  return [
    footprintPoly(x0, x1, width, corner, bow),
    footprintPoly(x0 + inset, x1 - inset, width - taper,
      Math.max(0, corner - Math.min(inset, taper)), Math.max(0, bow - inset))
  ];
}

function updateTraffic(dt) {
  const show = STATE.layers.cars;
  for (const mesh of carMeshes) {
    mesh.visible = show;
    if (!show) continue;
    const v = mesh.userData.vehicle;
    v.dist = (v.dist + v.speed * dt) % v.sh.total;
    const pos = sampleAlongRounded(v.sh, v.dist, false).w;
    const before = sampleAlongRounded(v.sh, v.dist - 2.1, false).w;
    const after = sampleAlongRounded(v.sh, v.dist + 2.1, false).w;
    const dx = after[0] - before[0], dz = after[2] - before[2];
    mesh.position.set(...pos);
    mesh.rotation.y = -Math.atan2(dz, dx);
    v.worldPos = pos;
  }
  if (highlightedTrafficRoute) highlightedTrafficRoute.visible = false;
  const selected = STATE.selectedVehicle;
  highlightedTrafficRoute = show && selected?.kind === 'car' ? selected.sh.highlight : null;
  if (highlightedTrafficRoute) highlightedTrafficRoute.visible = true;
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

function drawOverlayFrame(dt) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const Wc = window.innerWidth;
  const Hc = window.innerHeight;
  if (overlayCanvas.width !== Math.round(Wc * dpr) || overlayCanvas.height !== Math.round(Hc * dpr)) {
    overlayCanvas.width = Math.round(Wc * dpr);
    overlayCanvas.height = Math.round(Hc * dpr);
  }
  overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  overlayCtx.clearRect(0, 0, Wc, Hc);

  overlayHits = [];

  // Screen pixels per world meter at current orthographic zoom
  const p0 = worldToScreen(controls.target.x, 0, controls.target.z, Wc, Hc);
  const p1 = worldToScreen(controls.target.x + 10, 0, controls.target.z, Wc, Hc);
  const pxPerM = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 10;

  // Camera forward vector in world XZ plane
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const fwd = [camDir.x, camDir.y, camDir.z];

  // 1. If a building is selected, draw Small SF's signature double-ring architectural selection outline
  // (roof ring, ground ring, translucent roof highlight, and vertical silhouette corner lines)
  if (STATE.selectedBuilding) {
    drawSelectedBuildingOutline(overlayCtx, STATE.selectedBuilding, Wc, Hc);
  }

  // 2. If a transit vehicle is selected, draw its full route polyline underneath
  if (STATE.selectedVehicle?.sh && STATE.selectedVehicle.kind !== 'car') {
    const sv = STATE.selectedVehicle;
    const col = sv.K.r?.color || '#d94e3b';
    overlayCtx.save();
    overlayCtx.globalAlpha = 0.85;
    overlayCtx.strokeStyle = col;
    overlayCtx.lineWidth = Math.max(3, Math.min(8, pxPerM * 2.8));
    overlayCtx.lineJoin = overlayCtx.lineCap = 'round';
    overlayCtx.beginPath();
    sv.sh.pts.forEach(([px, pz], idx) => {
      const q = worldToScreen(px, 0.8, pz, Wc, Hc);
      if (idx === 0) overlayCtx.moveTo(q[0], q[1]);
      else overlayCtx.lineTo(q[0], q[1]);
    });
    overlayCtx.stroke();
    overlayCtx.strokeStyle = 'rgba(255,255,255,0.75)';
    overlayCtx.lineWidth = Math.max(1, pxPerM * 0.55);
    overlayCtx.stroke();
    overlayCtx.restore();
  }

  // 3. Draw clickable Transit Stop circles when zoomed in (Small SF stops)
  if (STATE.layers.stops && pxPerM >= 0.65) {
    const r = Math.max(3.5, Math.min(6, 2.2 + pxPerM * 1.1));
    overlayCtx.save();
    overlayCtx.lineWidth = 1.6;
    for (const st of CAMPUS_STOPS) {
      const q = worldToScreen(st.x, 0.8, st.z, Wc, Hc);
      if (q[0] < -20 || q[1] < -20 || q[0] > Wc + 20 || q[1] > Hc + 20) continue;
      const isSel = STATE.selectedStop && STATE.selectedStop.id === st.id;
      if (!isSel && isPointOccludedByBuilding(st.x, 1.5, st.z, -fwd[0], -fwd[1], -fwd[2])) continue;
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

  // 4. Advance & Depth-Sort Fleet Vehicles
  const drawList = [];
  for (const v of fleet) {
    if (v.kind === 'transit' && !STATE.layers.transit) continue;
    if (v.kind === 'boat' && !STATE.layers.boats) continue;
    if (v.kind === 'car') continue;

    if (v.nextTrip) {
      v.dist += v.speed * dt;
      if (v.dist >= v.sh.total) {
        v.dist -= v.sh.total;
        [v.sh, v.nextTrip] = [v.nextTrip, v.sh];
      }
    } else if (v.pingPong) {
      v.dist += v.speed * dt * v.dirSign;
      if (v.dist >= v.sh.total) {
        v.dist = v.sh.total;
        v.dirSign = -1;
      } else if (v.dist <= 0) {
        v.dist = 0;
        v.dirSign = 1;
      }
    } else {
      v.dist = (v.dist + v.speed * dt) % v.sh.total;
    }

    const pos = sampleAlongRounded(v.sh, v.dist);
    const dir = v.pingPong && v.dirSign === -1 ? [-pos.dir[0], -pos.dir[1]] : pos.dir;
    v.worldPos = pos.w;
    v.worldDir = dir;

    const scr = worldToScreen(pos.w[0], pos.w[1], pos.w[2], Wc, Hc);
    if (scr[0] < -160 || scr[1] < -160 || scr[0] > Wc + 160 || scr[1] > Hc + 160) continue;

    // Overlay transit fades behind buildings while selected vehicles stay trackable.
    let vis = 1;
    if (v.kind !== 'boat') {
      const nowT = performance.now();
      const cache = v._occ;
      if (cache && nowT - cache.t < 110 && Math.abs(cache.x - pos.w[0]) + Math.abs(cache.z - pos.w[2]) < 1.8 && cache.az === STATE.azimuthIdx) {
        vis = cache.vis;
      } else {
        vis = computeVehicleVisibility(pos.w[0], pos.w[1], pos.w[2], dir, v.K.L, v.K.Hh, fwd);
        v._occ = { vis, x: pos.w[0], z: pos.w[2], t: nowT, az: STATE.azimuthIdx };
      }
    }
    v.smoothVis = (v.smoothVis ?? vis) + (vis - (v.smoothVis ?? vis)) * 0.25;

    const isSelectedOrFollowed = STATE.selectedVehicle === v || STATE.followTarget === v;
    if (v.smoothVis < 0.35 && !isSelectedOrFollowed) continue;
    const drawAlpha = isSelectedOrFollowed ? Math.max(0.38, v.smoothVis) : Math.min(1, Math.max(0, (v.smoothVis - 0.25) / 0.55));
    if (drawAlpha < 0.05) continue;

    drawList.push({ v, w: pos.w, dir, at: scr, depth: scr[2], alpha: drawAlpha });
  }

  // Sort back-to-front
  drawList.sort((a, b) => b.depth - a.depth);

  const isNight = STATE.timeHours < 6.2 || STATE.timeHours > 19.3;

  // 5. Render every vehicle using Small SF's multi-block 3D-to-2D inked projection
  for (const item of drawList) {
    const { v, w, dir, at, alpha } = item;
    const K = v.K;
    overlayCtx.globalAlpha = alpha ?? 1;

    // Selection ring around active vehicle
    if (STATE.selectedVehicle === v) {
      const rr = Math.min(64, Math.max(15, K.L * pxPerM * 0.68));
      overlayCtx.save();
      overlayCtx.strokeStyle = '#fff';
      overlayCtx.lineWidth = 3;
      overlayCtx.beginPath();
      overlayCtx.ellipse(at[0], at[1], rr, rr * 0.6, 0, 0, Math.PI * 2);
      overlayCtx.stroke();
      overlayCtx.strokeStyle = 'rgba(20,30,36,0.85)';
      overlayCtx.lineWidth = 1.2;
      overlayCtx.stroke();
      overlayCtx.restore();
    }

    // Zoomed far out: transit shows as route pills (Small SF ZOOM.vehicle threshold)
    if (v.kind === 'transit' && pxPerM < 0.72) {
      const R = K.r || {};
      const col = R.color || '#7A0019';
      const label = R.name || 'UMN';
      const h = 16;
      overlayCtx.font = '700 10.5px Inter, -apple-system, sans-serif';
      const pw = Math.max(18, overlayCtx.measureText(label).width + 10);
      overlayCtx.fillStyle = col;
      overlayCtx.strokeStyle = '#fff';
      overlayCtx.lineWidth = 1.5;
      overlayCtx.beginPath();
      overlayCtx.roundRect(at[0] - pw / 2, at[1] - h / 2, pw, h, h / 2);
      overlayCtx.fill();
      overlayCtx.stroke();
      overlayCtx.fillStyle = luminance(col) > 0.55 ? '#111' : '#fff';
      overlayCtx.textAlign = 'center';
      overlayCtx.textBaseline = 'middle';
      overlayCtx.fillText(label, at[0], at[1] + 0.5);
      overlayHits.push({ x: at[0], y: at[1], r: Math.max(11, pw / 2 + 3), vehicle: v });
      continue;
    }

    // Soft color pool beneath live transit vehicles so they pop from street traffic
    if (v.kind === 'transit' && K.r) {
      const rx = Math.min(34, Math.max(8, (Math.min(K.L, 20) * 0.5 + 3) * pxPerM));
      overlayCtx.save();
      overlayCtx.globalAlpha = 0.35;
      overlayCtx.fillStyle = K.r.color;
      overlayCtx.beginPath();
      overlayCtx.ellipse(at[0], at[1], rx, rx * 0.58, 0, 0, Math.PI * 2);
      overlayCtx.fill();
      overlayCtx.restore();
    }

    const [dx, dz] = dir;
    const px = -dz, pz = dx;
    const y0 = w[1];
    const corner = (a, b, h) => worldToScreen(w[0] + dx * a + px * b, y0 + h, w[2] + dz * a + pz * b, Wc, Hc);
    const hl = K.L / 2;
    const hw = K.Wd / 2;

    // Mississippi River Boat foamy V-wake & animated stern ripples
    if (v.kind === 'boat' && K.wake) {
      const Lw = K.wake;
      const spread = 0.2;
      const st = corner(-hl * 0.7, 0, -0.1);
      const wa = corner(-hl - Lw, -hw - Lw * spread, -0.1);
      const wb = corner(-hl - Lw, hw + Lw * spread, -0.1);
      const mid = [(wa[0] + wb[0]) / 2, (wa[1] + wb[1]) / 2];
      const grad = overlayCtx.createLinearGradient(st[0], st[1], mid[0], mid[1]);
      grad.addColorStop(0, 'rgba(255,255,255,0.32)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      overlayCtx.fillStyle = grad;
      fillPoly(overlayCtx, [corner(-hl * 0.7, -hw * 0.9, -0.1), corner(-hl * 0.7, hw * 0.9, -0.1), wb, wa]);

      const lgrad = overlayCtx.createLinearGradient(st[0], st[1], mid[0], mid[1]);
      lgrad.addColorStop(0, 'rgba(255,255,255,0.85)');
      lgrad.addColorStop(1, 'rgba(255,255,255,0)');
      overlayCtx.strokeStyle = lgrad;
      overlayCtx.lineWidth = Math.max(1, Math.min(2.6, pxPerM * 0.55));
      for (const [s0, e0] of [[corner(-hl * 0.6, -hw, -0.1), wa], [corner(-hl * 0.6, hw, -0.1), wb]]) {
        overlayCtx.beginPath();
        overlayCtx.moveTo(s0[0], s0[1]);
        overlayCtx.lineTo(e0[0], e0[1]);
        overlayCtx.stroke();
      }
    }

    // Ground shadow under vehicle
    const base = [corner(-hl, -hw, 0), corner(hl, -hw, 0), corner(hl, hw, 0), corner(-hl, hw, 0)];
    const top = [corner(-hl, -hw, K.Hh), corner(hl, -hw, K.Hh), corner(hl, hw, K.Hh), corner(-hl, hw, K.Hh)];
    overlayCtx.fillStyle = 'rgba(20, 18, 15, 0.24)';
    const shOff = 0.55 * pxPerM;
    fillPoly(overlayCtx, base.map(([sx, sy]) => [sx + shOff, sy + shOff * 0.6]));

    // Draw multi-block 3D vehicle parts with ink outlines
    const ink = Math.max(0.55, Math.min(1.3, pxPerM * 0.08));
    overlayCtx.lineJoin = 'round';
    overlayCtx.lineWidth = ink;
    overlayCtx.strokeStyle = 'rgba(24, 28, 34, 0.78)';

    const along = dx * fwd[0] + dz * fwd[2];
    const parts = K.parts.slice().sort((A, B) => A.h0 - B.h0 || along * ((B.a0 + B.a1) - (A.a0 + A.a1)));

    for (const q of parts) {
      const [F, roof] = vehiclePartRings(K.L, hw, q);
      const B = F.map(([a, b]) => corner(a, b, q.h0));
      const T = roof.map(([a, b]) => corner(a, b, q.h1));

      for (let i = 0; i < F.length; i++) {
        const j = (i + 1) % F.length;
        const ea = F[j][0] - F[i][0];
        const eb = F[j][1] - F[i][1];
        const L = Math.hypot(ea, eb) || 1;
        const na = eb / L, nb = -ea / L;
        const nx = na * dx + nb * px;
        const nz = na * dz + nb * pz;
        if (nx * fwd[0] + nz * fwd[2] >= 0) continue; // Back-face culling

        overlayCtx.fillStyle = shadeColor(q.side, 0.72 + 0.28 * Math.abs(nx));
        overlayCtx.beginPath();
        overlayCtx.moveTo(B[i][0], B[i][1]);
        overlayCtx.lineTo(B[j][0], B[j][1]);
        overlayCtx.lineTo(T[j][0], T[j][1]);
        overlayCtx.lineTo(T[i][0], T[i][1]);
        overlayCtx.closePath();
        overlayCtx.fill();
        if (!q.noInk) overlayCtx.stroke();
      }
      if (!q.noTop) {
        overlayCtx.fillStyle = q.roof;
        overlayCtx.beginPath();
        T.forEach((pt, idx) => (idx ? overlayCtx.lineTo(pt[0], pt[1]) : overlayCtx.moveTo(pt[0], pt[1])));
        overlayCtx.closePath();
        overlayCtx.fill();
        if (!q.noInk) overlayCtx.stroke();
      }
    }

    // Light rail pantograph overhead wire gear
    if (K.panto && pxPerM > 0.85) {
      overlayCtx.strokeStyle = 'rgba(24,28,34,0.88)';
      overlayCtx.lineWidth = Math.max(0.9, Math.min(1.8, pxPerM * 0.12));
      overlayCtx.beginPath();
      const A = corner(K.L * 0.08, 0, K.Hh);
      const B = corner(K.L * 0.14, 0, K.Hh + 1.7);
      const C = corner(K.L * 0.2, 0, K.Hh);
      overlayCtx.moveTo(A[0], A[1]);
      overlayCtx.lineTo(B[0], B[1]);
      overlayCtx.lineTo(C[0], C[1]);
      overlayCtx.stroke();
    }

    // Nighttime glowing headlights & taillights
    if (isNight && pxPerM > 0.9) {
      for (const [a, col, rad, al] of [[hl + 0.3, '255,236,170', 1.2, 0.55], [-hl - 0.15, '255,70,50', 0.7, 0.48]]) {
        for (const b of [-hw * 0.6, hw * 0.6]) {
          const [lx, ly] = corner(a, b, 0.7);
          const rr = rad * pxPerM;
          const gr = overlayCtx.createRadialGradient(lx, ly, 0, lx, ly, rr);
          gr.addColorStop(0, `rgba(${col},${al})`);
          gr.addColorStop(1, `rgba(${col},0)`);
          overlayCtx.fillStyle = gr;
          overlayCtx.fillRect(lx - rr, ly - rr, rr * 2, rr * 2);
        }
      }
    }

    // Floating route badge / boat pill above transit & boats
    const tx = top.reduce((acc, q) => acc + q[0], 0) / 4;
    const ty = Math.min(...top.map((q) => q[1]));

    if (v.kind === 'boat' && K.r) {
      const name = pxPerM > 0.75 ? K.r.name : '';
      overlayCtx.font = '600 11px Inter, -apple-system, sans-serif';
      const tw = name ? overlayCtx.measureText(name).width + 10 : 0;
      const bw = 18 + tw;
      const x0 = tx - bw / 2;
      const by = ty - 16;
      overlayCtx.fillStyle = '#2b5b75';
      overlayCtx.strokeStyle = 'rgba(255,255,255,0.92)';
      overlayCtx.lineWidth = 1.5;
      overlayCtx.beginPath();
      overlayCtx.roundRect(x0, by - 10, bw, 20, 10);
      overlayCtx.fill();
      overlayCtx.stroke();
      // Tiny white boat glyph
      overlayCtx.fillStyle = '#fff';
      overlayCtx.beginPath();
      overlayCtx.arc(x0 + 10, by, 3.5, 0, Math.PI * 2);
      overlayCtx.fill();
      if (name) {
        overlayCtx.textAlign = 'left';
        overlayCtx.textBaseline = 'middle';
        overlayCtx.fillText(name, x0 + 17, by + 0.5);
      }
      overlayHits.push({ x: tx, y: by, r: Math.max(14, bw / 2), vehicle: v });
    } else if (v.kind === 'transit' && K.r) {
      const label = K.r.name;
      const fs = Math.max(10, Math.min(12.5, pxPerM * 2.8));
      overlayCtx.font = `600 ${fs}px Inter, -apple-system, sans-serif`;
      const tw = overlayCtx.measureText(label).width + 8;
      overlayCtx.fillStyle = K.r.color;
      overlayCtx.beginPath();
      overlayCtx.roundRect(tx - tw / 2, ty - fs - 10, tw, fs + 5, 3);
      overlayCtx.fill();
      overlayCtx.fillStyle = luminance(K.r.color) > 0.55 ? '#111' : '#fff';
      overlayCtx.textAlign = 'center';
      overlayCtx.textBaseline = 'middle';
      overlayCtx.fillText(label, tx, ty - fs / 2 - 7.5);
    }

    overlayHits.push({
      x: at[0],
      y: at[1] - K.Hh * pxPerM * 0.45,
      r: Math.max(11, K.L * pxPerM * 0.5),
      vehicle: v
    });
  }

  // 6. Animated students on Northrop Mall & Scholar's Walk when zoomed in
  if (STATE.layers.people && pxPerM > 0.95) {
    for (const p of peopleList) {
      p.t += p.speed * dt * p.dir;
      if (p.t >= 1) { p.t = 1; p.dir = -1; }
      else if (p.t <= 0) { p.t = 0; p.dir = 1; }
      const wx = p.wp.x0 + (p.wp.x1 - p.wp.x0) * p.t;
      const wz = p.wp.z0 + (p.wp.z1 - p.wp.z0) * p.t;
      const q = worldToScreen(wx, 0.5, wz, Wc, Hc);
      if (q[0] < -10 || q[1] < -10 || q[0] > Wc + 10 || q[1] > Hc + 10) continue;
      if (isPointOccludedByBuilding(wx, 1.5, wz, -fwd[0], -fwd[1], -fwd[2])) continue;
      overlayCtx.globalAlpha = 1;

      const pr = Math.max(2.2, Math.min(4.2, pxPerM * 0.95));
      // Shadow
      overlayCtx.fillStyle = 'rgba(0,0,0,0.22)';
      overlayCtx.beginPath();
      overlayCtx.ellipse(q[0] + 1.5, q[1] + 1, pr, pr * 0.6, 0, 0, Math.PI * 2);
      overlayCtx.fill();
      // Body coat & head
      overlayCtx.fillStyle = p.color;
      overlayCtx.beginPath();
      overlayCtx.arc(q[0], q[1] - pr * 0.8, pr, 0, Math.PI * 2);
      overlayCtx.fill();
      overlayCtx.fillStyle = '#f2d2b6';
      overlayCtx.beginPath();
      overlayCtx.arc(q[0], q[1] - pr * 2.1, pr * 0.65, 0, Math.PI * 2);
      overlayCtx.fill();

      overlayHits.push({ x: q[0], y: q[1] - pr, r: pr + 6, person: p });
    }
  }
}

function fillPoly(ctx, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

// Small SF buildings.js architectural selection outline:
// Draws the roof ring, ground ring, translucent roof wash, and vertical corner silhouette edges!
function drawSelectedBuildingOutline(ctx, b, Wc, Hc) {
  const pts = b.footprint;
  if (!pts || pts.length < 3) return;
  const base = pts.map(([x, z]) => worldToScreen(x, 0.4, z, Wc, Hc));
  const roof = pts.map(([x, z]) => worldToScreen(x, (b.bodyHeight ?? b.height) + 0.5, z, Wc, Hc));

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

// Small SF transit.js vehiclePreview(K):
// An interactive 3D turntable canvas inside the selected card that slowly rocks the vehicle!
function createVehicleTurntableCanvas(K) {
  const W = 320, H = 136;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cv = document.createElement('canvas');
  cv.width = W * dpr;
  cv.height = H * dpr;
  cv.style.cssText = `width:100%;aspect-ratio:${W}/${H};display:block;margin:4px auto 8px;border-radius:6px;background:rgba(0,0,0,0.03)`;
  const c = cv.getContext('2d');

  // Isometric turntable projection
  const pitch = ELEVATION_ANGLE;
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  const proj = (x, y, z) => [x - z, (x + z) * sinP - y * cosP];
  const F = [-0.707, -0.5, -0.707];

  const L = Math.min(K.L, 28);
  const hw = K.Wd / 2;
  const Hh = K.Hh;
  const parts = K.parts.filter((q) => q.car == null || q.car === 0);

  const scale = Math.min((W - 40) / (L * 1.35), (H - 28) / (Hh * 1.8 + hw));
  const t0 = performance.now();

  function frame(now) {
    if (!cv.isConnected) return;
    requestAnimationFrame(frame);

    const ang = -0.55 + 0.45 * Math.sin(((now - t0) / 1000) * 0.65);
    const dx = Math.cos(ang), dz = Math.sin(ang), px = -dz, pz = dx;
    const pt = (a, b, h) => {
      const p = proj(dx * a + px * b, h - Hh * 0.45, dz * a + pz * b);
      return [W / 2 + p[0] * scale, H / 2 + p[1] * scale];
    };

    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);

    // Soft turntable ground shadow
    c.fillStyle = 'rgba(0,0,0,0.13)';
    c.beginPath();
    [[-L / 2, -hw], [L / 2, -hw], [L / 2, hw], [-L / 2, hw]].forEach(([a, b], i) => {
      const q = pt(a + 0.5, b + 0.5, 0);
      if (i) c.lineTo(q[0], q[1]);
      else c.moveTo(q[0], q[1]);
    });
    c.closePath();
    c.fill();

    const along = dx * F[0] + dz * F[2];
    const order = parts.slice().sort((A, B) => A.h0 - B.h0 || along * ((B.a0 + B.a1) - (A.a0 + A.a1)));
    c.lineJoin = 'round';
    c.lineWidth = 0.95;
    c.strokeStyle = 'rgba(24, 28, 34, 0.72)';

    for (const q of order) {
      const a0 = q.car === 0 && K.L > 30 ? q.a0 * 2 + 0.5 : q.a0;
      const a1 = q.car === 0 && K.L > 30 ? q.a1 * 2 + 0.5 : q.a1;
      const x0 = a0 * L, x1 = a1 * L;
      const h2 = hw * (q.w ?? 1);
      const cc = q.ch || 0, ti = q.ti || 0, tw = q.tw || 0;
      const bow = q.bow ? q.bow * L : 0;
      const ccB = bow ? Math.min(cc, h2) : cc;
      const Fp = footprintPoly(x0, x1, h2, ccB, bow);
      const B = Fp.map(([a, b]) => pt(a, b, q.h0));
      const T = footprintPoly(x0 + ti, x1 - ti, h2 - tw, Math.max(0, ccB - Math.min(ti, tw)), bow ? Math.max(0, bow - ti) : 0)
        .map(([a, b]) => pt(a, b, q.h1));

      for (let i = 0; i < Fp.length; i++) {
        const j = (i + 1) % Fp.length;
        const ea = Fp[j][0] - Fp[i][0], eb = Fp[j][1] - Fp[i][1], Ll = Math.hypot(ea, eb) || 1;
        const na = eb / Ll, nb = -ea / Ll, nx = na * dx + nb * px, nz = na * dz + nb * pz;
        if (nx * F[0] + nz * F[2] >= 0) continue;
        c.fillStyle = shadeColor(q.side, 0.7 + 0.3 * Math.abs(nx));
        c.beginPath();
        c.moveTo(B[i][0], B[i][1]);
        c.lineTo(B[j][0], B[j][1]);
        c.lineTo(T[j][0], T[j][1]);
        c.lineTo(T[i][0], T[i][1]);
        c.closePath();
        c.fill();
        if (!q.noInk) c.stroke();
      }
      if (!q.noTop) {
        c.fillStyle = q.roof;
        c.beginPath();
        T.forEach((p, idx) => (idx ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
        c.closePath();
        c.fill();
        if (!q.noInk) c.stroke();
      }
    }
  }
  requestAnimationFrame(frame);
  return cv;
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
  const isNight = h < 6.2 || h > 19.3;
  const isGolden = (h >= 6.2 && h <= 8.3) || (h >= 16.0 && h <= 18.5);
  const isBlueHour = (h > 18.5 && h <= 19.3) || (h >= 5.3 && h < 6.2);

  // Apply UI Light/Dark theme (Small SF ui.js)
  const uiTheme = STATE.theme || (isNight ? 'dark' : 'light');
  document.body.dataset.ui = uiTheme;

  // Swap day/night window textures on 3D buildings
  for (const [key, mats] of Object.entries(styleMaterials)) {
    const pair = windowTextures[key];
    if (pair) {
      mats[1].map = isNight || isBlueHour ? pair.nightTex : pair.dayTex;
      mats[1].emissive.setHex(isNight || isBlueHour ? 0x2e2112 : 0x000000);
      mats[1].emissiveIntensity = isNight ? 0.38 : isBlueHour ? 0.22 : 0;
      mats[1].needsUpdate = true;
    }
  }
  if (streetLightsGroup) streetLightsGroup.visible = isNight || isBlueHour;

  // Sun angle
  const norm = ((h - 6) / 13) * Math.PI;
  const elev = Math.max(0.14, Math.sin(norm));
  const az = Math.cos(norm);
  sunLight.position.set(-az * 850, elev * 980, 560);

  const skyMult = document.getElementById('sky-mult');
  const skyGlow = document.getElementById('sky-glow');

  if (isNight) {
    scene.background.setHex(0x1f283b);
    ambientLight.color.setHex(0x5b7099);
    ambientLight.intensity = 0.55;
    sunLight.color.setHex(0x8aa6c7);
    sunLight.intensity = 0.65;
    skyMult.style.background = 'rgb(42, 56, 98)';
    skyMult.style.opacity = '0.45';
    skyGlow.style.background = 'rgb(40, 60, 120)';
    skyGlow.style.opacity = '0.12';
  } else if (isBlueHour) {
    scene.background.setHex(0x4c5678);
    ambientLight.color.setHex(0x9aa4c7);
    ambientLight.intensity = 0.65;
    sunLight.color.setHex(0xd49bb0);
    sunLight.intensity = 1.1;
    skyMult.style.background = 'rgb(92, 88, 145)';
    skyMult.style.opacity = '0.32';
    skyGlow.style.background = 'rgb(220, 120, 150)';
    skyGlow.style.opacity = '0.16';
  } else if (isGolden) {
    scene.background.setHex(0xd9c7b2);
    ambientLight.color.setHex(0xffe0b5);
    ambientLight.intensity = 0.78;
    sunLight.color.setHex(0xffb870);
    sunLight.intensity = 2.05;
    skyMult.style.background = 'rgb(255, 200, 152)';
    skyMult.style.opacity = '0.20';
    skyGlow.style.background = 'rgb(255, 170, 90)';
    skyGlow.style.opacity = '0.16';
  } else {
    // Warm Illustrated Daylight
    scene.background.setHex(0xdfd8c8);
    ambientLight.color.setHex(0xfff8eb);
    ambientLight.intensity = 0.88;
    sunLight.color.setHex(0xfff2d9);
    sunLight.intensity = 1.85;
    skyMult.style.background = 'transparent';
    skyMult.style.opacity = '0';
    skyGlow.style.background = 'transparent';
    skyGlow.style.opacity = '0';
  }

  // Snow blanket on ground & lawns when Minnesota Snow mode is active
  if (groundMat && parkMat) {
    if (STATE.weather === 'snow') {
      groundMat.color.setHex(0xe8eff7);
      parkMat.color.setHex(0xdce6f0);
    } else {
      groundMat.color.setHex(0xffffff);
      parkMat.color.setHex(0x2e7532);
    }
  }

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

  if (STATE.weather === 'clear') return;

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
      const q = worldToScreen(b.x, 18, b.z, Wc, Hc);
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
    const q = worldToScreen(b.center[0], b.height + 5, b.center[1], Wc, Hc);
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
  ctx.fillStyle = '#3b7d3c';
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
  ctx.fillStyle = '#185a82';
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
    controls.target.set(wx, 0, wz);
    const az = AZIMUTH_ANGLES[STATE.azimuthIdx];
    const horizDist = ISO_DIST * Math.cos(ELEVATION_ANGLE);
    const vertDist = ISO_DIST * Math.sin(ELEVATION_ANGLE);
    camera.position.set(
      wx + horizDist * Math.cos(az),
      vertDist,
      wz + horizDist * Math.sin(az)
    );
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

  const cx = fx(controls.target.x);
  const cz = fz(controls.target.z);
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
    ${b.osmPitchedRoof ? 'Roof shape: OpenStreetMap. Pitch is estimated.' :
      b.bodyHeight !== undefined ? 'Roof elevations: USGS 3DEP LiDAR.' : ''}</p>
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
  const turntable = createVehicleTurntableCanvas(v.K);
  cardEl.querySelector('h2').after(turntable);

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
  STATE.followTarget = null;
  const startTarget = controls.target.clone();
  const endTarget = new THREE.Vector3(tx, 0, tz);
  const startZoom = camera.zoom;
  const az = AZIMUTH_ANGLES[STATE.azimuthIdx];
  const horizDist = ISO_DIST * Math.cos(ELEVATION_ANGLE);
  const vertDist = ISO_DIST * Math.sin(ELEVATION_ANGLE);

  STATE.cameraAnim = {
    t0: performance.now(),
    dur: 620,
    startTarget,
    endTarget,
    startZoom,
    endZoom: targetZoom,
    az,
    horizDist,
    vertDist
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
  if (STATE.layers.cars) {
    const [car] = raycaster.intersectObjects(carMeshes, false);
    if (car && (!building || car.distance < building.distance)) {
      const [occluder] = raycaster.intersectObjects(buildingOccluders, false);
      if (!occluder || car.distance < occluder.distance) return car.object.userData;
    }
  }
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
      <p>Click any building for its history and height, click any moving <b>METRO Green Line</b> train, <b>121 Campus Connector</b> bus, or <b>Mississippi River</b> vessel to see its 3D turntable model and follow it across campus, or click any transit stop circle for upcoming departures.</p>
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
        const url = `${location.origin}${location.pathname}?at=${Math.round(controls.target.x)},${Math.round(controls.target.z)},${camera.zoom.toFixed(2)}`;
        navigator.clipboard?.writeText(url).catch(() => {});
        history.replaceState(null, '', `?at=${Math.round(controls.target.x)},${Math.round(controls.target.z)},${camera.zoom.toFixed(2)}`);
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

  // Top Right Square Buttons (.sq)
  document.querySelectorAll('#sq button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'theme') {
        const curr = document.body.dataset.ui;
        STATE.theme = curr === 'dark' ? 'light' : 'dark';
        updateSkyAndAtmosphere();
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
// 12. ANIMATION LOOP & RESIZE
// ============================================================================

let lastTime = performance.now();

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  if (STATE.cameraAnim) {
    const a = STATE.cameraAnim;
    const t = Math.min(1, (now - a.t0) / a.dur);
    const ease = 1 - Math.pow(1 - t, 3);
    controls.target.lerpVectors(a.startTarget, a.endTarget, ease);
    camera.position.set(
      controls.target.x + a.horizDist * Math.cos(a.az),
      controls.target.y + a.vertDist,
      controls.target.z + a.horizDist * Math.sin(a.az)
    );
    camera.zoom = a.startZoom + (a.endZoom - a.startZoom) * ease;
    camera.updateProjectionMatrix();
    if (t >= 1) STATE.cameraAnim = null;
  }

  updateTraffic(dt);
  // Follow vehicle camera tracking
  if (STATE.followTarget) {
    const fv = STATE.followTarget;
    if (fv.worldPos) {
      controls.target.x += (fv.worldPos[0] - controls.target.x) * 0.14;
      controls.target.z += (fv.worldPos[2] - controls.target.z) * 0.14;
      const az = AZIMUTH_ANGLES[STATE.azimuthIdx];
      const horizDist = ISO_DIST * Math.cos(ELEVATION_ANGLE);
      const vertDist = ISO_DIST * Math.sin(ELEVATION_ANGLE);
      camera.position.set(
        controls.target.x + horizDist * Math.cos(az),
        controls.target.y + vertDist,
        controls.target.z + horizDist * Math.sin(az)
      );
    }
  }

  controls.update();
  renderer.render(scene, camera);

  drawOverlayFrame(dt);
  drawWeatherOverlay(dt);
  updatePaperPins();
  updateMinimapViewportBox();
}

function onResize() {
  const aspect = window.innerWidth / window.innerHeight;
  camera.left = (-FRUSTUM_SIZE * aspect) / 2;
  camera.right = (FRUSTUM_SIZE * aspect) / 2;
  camera.top = FRUSTUM_SIZE / 2;
  camera.bottom = -FRUSTUM_SIZE / 2;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

initApp();
