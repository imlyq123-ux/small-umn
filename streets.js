import * as THREE from './vendor/three.module.js';
import { Brush, NOISE, PaintMap, Painting, bakeNoise, noiseUniform, mod, preparePaint } from './ground_paint.js';
import { createTerrainMesh, groundAt, riverLevel, terrainGrid, unpack } from './terrain.js';
import { onQualityChange, quality } from './quality.js';
export { createParkedCars } from './cars.js';

// The surface of the land: lawns, paving, roads, kerbs, rails and the river, all on the real terrain.
//
// For other modules:
//   surfaceKindAt(x, z)     'road' | 'pave' | 'grass' | 'woods' | 'turf' | 'soil' | 'water'
//   groundOffsetAt(x, z)    height of the walking surface relative to groundAt (−0.15 on carriageways)
//   deckSurfaceMaterial()   material for the top faces of bridge decks: asphalt, lane lines, joints and
//                           rails continue across from the street (any y, any uv; faces must point up)
//   macroAt(x, z)           { dry, litter, pale } measured from the aerial, 0..1
//   GROUND_Y, ROAD_Y        offsets from groundAt for pavements and carriageways
//   groundUniforms          set by the scene each frame or on a weather change:
//     uSnow, uWet             0..1; uWet darkens and smooths every hard surface, ramp it for drying
//     uPuddle                 0..1 share of standing water when uWet = 1 (default 0.45)
//     uWetRough               roughness of the wet film between puddles (default 0.24; puddles 0.03)
//     uWetGloss               scales environment reflections on wet ground (default 1), so street
//                             lamps and sky mirror in it; needs scene.environment or point lights
//     uTime, uSky             seconds; sky colour for water where there is no environment map
//
// How it works: ground_paint.js paints the street vectors into maps around the viewer; the terrain
// material blends tiling textures by them. That is only worth its price underfoot: beside each map lies a
// second one with the finished colour (createBakery), which is all that distant ground and the overhead view read. The land is drawn twice near the viewer, once as is and
// once a kerb lower, and the upper copy is cut away over the carriageways. Kerb stones and ramps are
// real geometry in the gap.

export const GROUND_Y = 0;
export const ROAD_Y = -0.15;

export const groundUniforms = {
  uSnow: { value: 0 },
  uWet: { value: 0 },
  uPuddle: { value: 0.45 },
  uWetRough: { value: 0.24 },
  uWetGloss: { value: 1 },
  uFine: { value: 1 }, // scales the distances at which fine detail is dropped
  uNoise: noiseUniform,
  uMarch: { value: new THREE.Vector2(12, 1.55) }, // steps of the river's reflection and how fast they grow
  uTime: { value: 0 },
  uLevels: { value: new THREE.Vector2(-33.47, -28.27) }, // river below and above the dam
  uSky: { value: new THREE.Color(0.42, 0.52, 0.62) } // reflected by water where there is no environment map
};

const KERB_RADIUS = 150;

// --------------------------------------------------------------------------- textures

const blank = (r, g, b) => {
  const t = new THREE.DataArrayTexture(new Uint8Array([r, g, b, 255]), 1, 1, 1);
  t.needsUpdate = true;
  return t;
};
const detail = { uAlbedo: { value: blank(128, 128, 128) }, uRelief: { value: blank(128, 128, 220) }, uMacro: { value: null }, uMean: { value: Array.from({ length: 8 }, () => new THREE.Vector4(1, 1, 1, 0.9)) } };
let macroPixels = null;

async function pixels(url, options) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none', ...options });
  const c = document.createElement('canvas');
  c.width = bitmap.width; c.height = bitmap.height;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bitmap, 0, 0);
  return x.getImageData(0, 0, c.width, c.height);
}

/** Tall strip of square tiles → texture array. */
async function loadLayers(url, slot, colorSpace) {
  const { data, width, height } = await pixels(url, quality.level === 'low' ? { resizeWidth: 512, resizeHeight: 4096, resizeQuality: 'medium' } : {});
  const t = new THREE.DataArrayTexture(new Uint8Array(data.buffer), width, width, height / width);
  Object.assign(t, { colorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  slot.value = t;
  t.onUpdate = () => { t.image.data = null; };
  // What each tile averages to, for ground too far away to show its grain
  const layers = height / width, n = width * width;
  for (let l = 0; l < layers; l++) {
    const sum = [0, 0, 0];
    let count = 0;
    for (let i = l * n * 4, end = i + n * 4; i < end; i += 4 * 37, count++) for (let k = 0; k < 3; k++) sum[k] += colorSpace === THREE.SRGBColorSpace ? (data[i + k] / 255) ** 2.2 : data[i + k] / 255;
    const m = detail.uMean.value[l];
    if (colorSpace === THREE.SRGBColorSpace) m.set(sum[0] / count / 0.22, sum[1] / count / 0.22, sum[2] / count / 0.22, m.w);
    else m.w = sum[2] / count;
  }
}

function loadTextures() {
  detail.uMacro.value = new THREE.DataTexture(new Uint8Array([110, 0, 140, 255]), 1, 1);
  detail.uMacro.value.needsUpdate = true;
  return [
    loadLayers('./textures/ground_albedo.avif', detail.uAlbedo, THREE.SRGBColorSpace),
    loadLayers('./textures/ground_normal.avif', detail.uRelief, THREE.NoColorSpace),
    pixels('./textures/ground_macro.webp').then((m) => {
      macroPixels = m;
      const t = new THREE.DataTexture(new Uint8Array(m.data.buffer), m.width, m.height);
      Object.assign(t, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true });
      detail.uMacro.value = t;
    })
  ];
}

export function macroAt(x, z) {
  if (!macroPixels) return { dry: 0.4, litter: 0, pale: 0.5 };
  const { data, width, height } = macroPixels;
  const i = Math.max(0, Math.min(width - 1, Math.floor((x + 1360) / 2))), j = Math.max(0, Math.min(height - 1, Math.floor((z + 1090) / 2)));
  const k = (j * width + i) * 4;
  return { dry: data[k] / 255, litter: data[k + 1] / 255, pale: data[k + 2] / 255 };
}

// --------------------------------------------------------------------------- the street vectors

/** streets.bin.gz (layout in pack_streets.py) → polygons as [Float32Array ring, …], lines as plain arrays x, z, x, z … */
export async function loadStreets() {
  const bytes = await unpack(await (await fetch('./streets.bin.gz')).arrayBuffer()), end = bytes.indexOf(10), streets = {};
  let at = end + 1;
  const next = () => {
    let v = 0, shift = 0, b;
    do { b = bytes[at++]; v |= (b & 127) << shift; shift += 7; } while (b > 127);
    return v & 1 ? -(v + 1) / 2 : v / 2;
  };
  for (const [path, kind, heads, scales] of JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)))) {
    const last = scales.map(() => 0), w = scales.length, rows = (out, from) => {
      for (let i = from; i < out.length; i += w) for (let j = 0; j < w; j++) out[i + j] = (last[j] += next()) / scales[j];
      return out;
    };
    const items = Array.from({ length: next() }, () => {
      const lead = heads.map((s) => next() / s);
      if (kind === 'lines') { const n = next() * w; return rows([...lead, ...new Array(n).fill(0)], lead.length); }
      const rings = Array.from({ length: next() }, () => rows(new Float32Array(next() * w), 0));
      return lead.length ? [...lead, rings] : rings;
    });
    const [key, sub] = path.split('.');
    if (sub) (streets[key] ??= {})[sub] = items;
    else streets[key] = items;
  }
  for (const [key, w] of [['symbols', 5], ['ramps', 5], ['pits', 3], ['drains', 3], ['covers', 3], ['parked', 3], ['curbside', 3]]) {
    const [all] = streets[key];
    streets[key] = Array.from({ length: all.length / w }, (_, i) => all.slice(i * w, (i + 1) * w));
  }
  return streets;
}

// --------------------------------------------------------------------------- the ground material

const GROUND_GLSL = `
precision highp sampler2DArray;
uniform float uSnow, uWet, uTime, uPuddle, uWetRough, uWetGloss, uFine;
uniform sampler2DArray uAlbedo, uRelief, uMap0, uMap1, uMap2, uMap3;
uniform sampler2D uMacro;
uniform vec2 uLevels;
uniform mat3 uView0, uView1, uView2, uView3;
uniform vec3 uCut;
uniform bool uOpen, uDeck; // cut away over the carriageways near uCut; the top of a bridge
uniform vec4 uReach[4]; // centre and 1 / half-size of each map's window
uniform vec2 uTurn[4]; // cosine and sine of its angle
uniform sampler2D uShade, uShadeFar; // finished colour of the maps uShaded and 3, share of paving in alpha
uniform int uShaded; // -1: none
uniform vec4 uMean[8]; // colour and roughness of each material seen from afar
varying vec3 vGround;
varying vec3 vUp;
${NOISE}
vec4 mapLayer(int map, vec2 p, vec2 dx, vec2 dy, float layer) {
  if (map == 0) return textureGrad(uMap0, vec3((uView0 * vec3(p, 1.0)).xy, layer), mat2(uView0) * dx, mat2(uView0) * dy);
  if (map == 1) return textureGrad(uMap1, vec3((uView1 * vec3(p, 1.0)).xy, layer), mat2(uView1) * dx, mat2(uView1) * dy);
  if (map == 2) return textureGrad(uMap2, vec3((uView2 * vec3(p, 1.0)).xy, layer), mat2(uView2) * dx, mat2(uView2) * dy);
  #ifdef DISTANT
  // Left out of the near material, where the baked colour takes over long before this map would show:
  // Direct3D allows 16 textures per material, and that one needs all the others.
  if (map == 3) return textureGrad(uMap3, vec3((uView3 * vec3(p, 1.0)).xy, layer), mat2(uView3) * dx, mat2(uView3) * dy);
  #endif
  return vec4(0.0);
}
float edgeOf(int i, vec2 p) { vec2 d = p - uReach[i].xy, t = uTurn[i]; d = abs(vec2(dot(d, t), dot(d, vec2(-t.y, t.x)))) * uReach[i].zw; return max(d.x, d.y); }
/** Finest map covering p, and how far to fade into the next one near its border. */
struct Pick { int map, next; float fade; };
Pick pickMap(vec2 p) {
  float e0 = edgeOf(0, p), e1 = edgeOf(1, p), e2 = edgeOf(2, p), e3 = edgeOf(3, p);
  if (e0 < 0.99) return Pick(0, 1, e1 < 0.99 ? smoothstep(0.88, 0.99, e0) : 0.0);
  if (e1 < 0.99) return Pick(1, 2, e2 < 0.99 ? smoothstep(0.9, 0.99, e1) : 0.0);
  if (e2 < 0.99) return Pick(2, 3, e3 < 0.99 ? smoothstep(0.92, 0.99, e2) : 0.0);
  return Pick(e3 < 0.999 ? 3 : 4, 4, 0.0);
}
vec4 paintLayer(Pick k, vec2 p, vec2 dx, vec2 dy, float layer) {
  vec4 q = mapLayer(k.map, p, dx, dy, layer);
  return k.fade > 0.0 ? mix(q, mapLayer(k.next, p, dx, dy, layer), k.fade) : q;
}
struct Paint { vec4 a, b, c, d; };
/** Share of paving within about 20 cm, for ragged borders between paving and lawn. */
float pavedAround(vec2 p, float own) {
  vec3 k;
  if (edgeOf(0, p) < 0.93) k = textureLod(uMap0, vec3((uView0 * vec3(p, 1.0)).xy, 0.0), 4.6).rgb;
  else if (edgeOf(1, p) < 0.95) k = textureLod(uMap1, vec3((uView1 * vec3(p, 1.0)).xy, 0.0), 2.6).rgb;
  else return own;
  return k.r + k.g + k.b;
}
struct Skin { vec3 color; float rough; vec2 bump; };
float gGrain; // metres per pixel as the texture filter sees them
void lay(inout Skin s, float w, float layer, vec2 uv, vec2 dx, vec2 dy, vec3 tint, float contrast, float relief, float tile) {
  if (w < 0.01) return;
  // Once a tile is a few pixels wide only its average is left; no need to look it up.
  vec4 mean = uMean[int(layer)];
  float seen = 1.0 - smoothstep(0.2, 0.4, gGrain / (tile * uFine));
  vec3 t = mean.rgb, n = vec3(0.5, 0.5, mean.a);
  if (seen > 0.0) {
    t = mix(t, textureGrad(uAlbedo, vec3(uv, layer), dx, dy).rgb / 0.22, seen);
    if (gGrain < 0.2) n = mix(n, textureGrad(uRelief, vec3(uv, layer), dx, dy).rgb, seen);
  }
  s.color += w * tint * mix(vec3(1.0), t, contrast);
  s.rough += w * n.b;
  s.bump += w * relief * (n.rg - 0.5) * 2.0;
}
`;

const GROUND_MAIN = `
  gLod = noiseLod(sqrt(length(dx) * length(dy)));
  gGrain = max(min(length(dx), length(dy)), px * 0.18);
  #ifdef BAKE
    Pick from = Pick(uBaking, 4, 0.0);
  #else
    Pick from = pickMap(p);
  #endif
  Paint q = Paint(paintLayer(from, p, dx, dy, 0.0), vec4(0.0), vec4(0.0), vec4(0.0));
  if (uOpen && uCut.z > 0.0 && q.a.a > 0.5 && distance(p, uCut.xy) < uCut.z) discard;
  q.b = paintLayer(from, p, dx, dy, 1.0);
  if (q.a.r + q.a.g + q.a.b + q.b.r > 0.004) { // no paint, wear or joints on a lawn
    q.c = paintLayer(from, p, dx, dy, 2.0);
    q.d = paintLayer(from, p, dx, dy, 3.0);
  }
  vec3 macro = texture2D(uMacro, (p + vec2(1360.0, 1090.0)) / vec2(2850.0, 2180.0)).rgb;
  float broad = gFbm(p * 0.045, 0.045), mid = gFbm(p * 0.37 + 11.0, 0.37);
  // Grass creeps over the paving, soil shows along it: no lawn ends in a ruled line.
  float wear = 0.0, parched = 0.0;
  if (!uDeck && px < 0.05 && q.a.a < 0.5) {
    float own = q.a.r + q.a.g + q.a.b, close = 1.0 - smoothstep(0.02, 0.05, px);
    float around = pavedAround(p, own), fray = gNoise(p * 23.0, 23.0);
    float creep = own * smoothstep(0.05, -0.05, around - 0.47 - 0.2 * gFbm(p * 2.7, 2.7) - 0.14 * (fray - 0.5)) * close;
    q.a.rgb *= 1.0 - creep;
    q.b.g += creep * (0.35 + 0.5 * fray);
    parched = smoothstep(0.01, 0.3, around) * (0.35 + 0.65 * smoothstep(0.35, 0.65, gFbm(p * 0.9 + 17.0, 0.9))) * close; // paving heats the first foot of lawn
    wear = (0.7 * smoothstep(0.33, 0.5, around) + 0.55 * smoothstep(0.02, 0.4, around) * smoothstep(0.4, 0.7, gFbm(p * 1.3 + 60.0, 1.3))) * (1.0 - own) * close;
  }
  float steel = q.b.r, lawn = max(0.0, 1.0 - q.a.r - q.a.g - q.a.b - steel - q.b.g - q.b.b - q.b.a);
  if (uDeck) { q.a.g += lawn; lawn = 0.0; } // unpainted parts of a deck are bare concrete
  else {
    q.b.g += lawn * wear; lawn *= 1.0 - wear;
    // Guide walls of the lock
    if (p.x > -1345.0 && p.x < -1015.0 && p.y > -462.0 && p.y < -412.0 && vGround.y < -24.5) { q.a.g += lawn; lawn = 0.0; }
  }
  float hard = q.a.r + q.a.g + q.a.b;
  // Ragged borders where grass meets something else
  float slope = 1.0 - vUp.y;
  float bank = smoothstep(-11.0, -15.0, vGround.y); // the river gorge; street cuttings higher up are mown
  float above = p.x < -1015.0 && p.y > -640.0 && p.y < -405.0 ? 9.0 : vGround.y - uLevels.x; // height over the water; walled by the dam
  float shore = lawn * smoothstep(1.25, 0.55, above + (mid - 0.5) * 1.3 + (broad - 0.5) * 0.8);
  lawn -= shore;
  float rock = lawn * bank * smoothstep(0.23, 0.34, slope + (mid - 0.5) * 0.2); // only what is too steep for soil
  lawn -= rock;
  float woods = lawn * smoothstep(0.32, 0.6, macro.g + (mid - 0.5) * 0.5 + (0.25 + 0.4 * bank) * smoothstep(0.03, 0.14, slope));
  lawn -= woods;
  Skin s = Skin(vec3(0.0), 0.0, vec2(0.0));

  if (hard > 0.01) {
    float pale = macro.b;
    vec2 g = p / 2.6;
    vec3 tar = mix(vec3(0.088, 0.087, 0.088), vec3(0.19, 0.185, 0.178), smoothstep(0.2, 0.75, pale)) * (0.86 + 0.28 * broad) * (0.93 + 0.14 * mid);
    tar *= mix(1.07, 0.74, q.d.g); // rubber and oil in the wheel paths
    tar *= mix(vec3(1.0), vec3(0.62, 0.62, 0.64), q.d.b);
    lay(s, q.a.r, 0.0, g, dx / 2.6, dy / 2.6, tar, 1.15, 0.9 - 0.45 * q.d.g, 2.6);
    if (px < 0.02 * uFine) { // stone chips in the binder
      float chip = gNoise(p * 95.0, 95.0) * gNoise(p * 61.0 + 7.0, 61.0);
      s.color *= mix(1.0, 0.72 + 1.1 * chip, q.a.r * (1.0 - smoothstep(0.004, 0.016, px)));
    }
    // Concrete, from grey through the warm track slab to tan pavers by the brick mixed into it
    float pour = q.a.g + q.a.b, mixin = q.a.b / max(pour, 0.001);
    float brick = pour * smoothstep(0.6, 0.85, mixin);
    pour -= brick;
    if (pour > 0.01) {
      vec3 slab = mix(vec3(0.185, 0.178, 0.164), vec3(0.285, 0.274, 0.25), smoothstep(0.25, 0.9, pale));
      slab = mix(slab, vec3(0.285, 0.252, 0.205), smoothstep(0.06, 0.18, mixin));
      slab = mix(slab, vec3(0.300, 0.246, 0.202), smoothstep(0.24, 0.38, mixin));
      slab *= mix(vec3(1.0), vec3(0.8, 0.81, 0.84), q.a.a * smoothstep(0.1, 0.0, mixin)); // carriageways: tyre-grey
      slab *= (1.0 - 0.13 * q.d.g) * mix(1.15, 0.74, q.d.b);
      slab *= 0.84 + 0.32 * broad;
      slab *= 0.9 + 0.2 * mid;
      // Grime in soft blotches, dirt washed in from the side, chewing gum
      slab *= 1.0 - 0.24 * smoothstep(0.52, 0.8, gFbm(p * 0.8 + 40.0, 0.8));
      slab *= mix(vec3(1.0), vec3(0.8, 0.76, 0.68), 0.7 * smoothstep(0.6, 0.85, gFbm(p * vec2(0.31, 0.37) + 90.0, 0.31)));
      if (px < 0.012 * uFine) {
        vec2 c = floor(p / 0.42), at = (c + 0.25 + 0.5 * vec2(gHash(c), gHash(c + 9.0))) * 0.42;
        float g1 = gHash(c + 4.0);
        slab *= 1.0 - 0.42 * step(0.74, g1) * (1.0 - smoothstep(0.008 + 0.012 * g1, 0.012 + 0.014 * g1, length(p - at))) * (1.0 - smoothstep(0.005, 0.012, px));
      }
      // Two turned copies of the texture, so its trowel marks give no direction
      vec2 r = vec2(p.y, -p.x) * 0.73 + 3.1, rx = vec2(dx.y, -dx.x) * 0.73, ry = vec2(dy.y, -dy.x) * 0.73;
      float two = gGrain < 0.15 * uFine ? 0.5 : 1.0;
      lay(s, pour * two, 1.0, p / 1.9, dx / 1.9, dy / 1.9, slab, 0.55, 0.5, 1.9);
      if (two < 1.0) lay(s, pour * 0.5, 1.0, r / 1.9, rx / 1.9, ry / 1.9, slab, 0.55, 0.4, 1.9);
    }
    lay(s, brick, 2.0, p / 1.35, dx / 1.35, dy / 1.35, vec3(0.235, 0.135, 0.10) * (0.85 + 0.3 * mid), 1.0, 0.9, 1.35);
    // Tar, oil and joints
    s.color = mix(s.color, vec3(0.022, 0.022, 0.024), q.d.r * 0.88 * min(1.0, hard));
    s.rough = mix(s.rough, 0.55, q.d.r * 0.6);
    s.color *= 1.0 - mix(0.5, 0.72, q.a.a) * q.d.a * min(1.0, hard);
  }
  if (lawn > 0.01) {
    vec3 turf = mix(vec3(0.062, 0.092, 0.032), vec3(0.112, 0.112, 0.048), smoothstep(0.3, 0.85, macro.r + (mid - 0.5) * 0.35 + (broad - 0.5) * 0.25));
    turf *= (0.82 + 0.36 * broad) * (0.88 + 0.24 * gFbm(p * 1.1 + 5.0, 1.1));
    turf *= mix(vec3(1.0), vec3(0.84, 1.0, 0.92), 0.6 * smoothstep(0.42, 0.72, gFbm(p * 0.42 + 21.0, 0.42))); // clover, only a shade off
    turf = mix(turf, vec3(0.165, 0.138, 0.062) * (0.8 + 0.4 * mid), 0.55 * parched);
    turf *= 1.0 + 0.09 * smoothstep(-0.3, 0.3, sin(dot(p, vec2(0.02, 1.0)) * 2.6 + 0.5 * mid)) * (1.0 - smoothstep(0.2, 0.7, px)) * (1.0 - macro.r * 0.6); // mowing passes
    lay(s, lawn, 3.0, p / 1.7, dx / 1.7, dy / 1.7, turf, 0.6, 0.55, 1.7);
    if (px > 0.004 && gGrain < 2.0) { // second, larger copy hides the tiling
      mat2 r = mat2(0.8, 0.6, -0.6, 0.8) / 5.3;
      s.color *= mix(1.0, dot(textureGrad(uAlbedo, vec3(r * p, 3.0), r * dx, r * dy).rgb, vec3(1.52)), 0.35 * lawn);
    }
    s.rough += lawn;
  }
  lay(s, woods, 5.0, p / 1.5, dx / 1.5, dy / 1.5, mix(vec3(0.062, 0.043, 0.026), vec3(0.05, 0.06, 0.022), smoothstep(0.45, 0.7, mid)) * (0.75 + 0.5 * broad), 0.9, 1.0, 1.5);
  lay(s, q.b.g, 4.0, p / 1.8, dx / 1.8, dy / 1.8, vec3(0.135, 0.098, 0.062) * (0.8 + 0.4 * mid), 0.8, 0.9, 1.8);
  lay(s, q.b.b, 3.0, p / 0.9, dx / 0.9, dy / 0.9, vec3(0.055, 0.125, 0.032) * (0.94 + 0.12 * step(0.5, fract(p.x / 9.1))), 0.6, 0.5, 0.9);
  s.rough += q.b.b * 0.5;
  lay(s, q.b.a, 6.0, p / 1.6, dx / 1.6, dy / 1.6, mix(vec3(0.175, 0.158, 0.14), vec3(0.11, 0.088, 0.07), 0.5 * smoothstep(0.35, 0.7, mid)) * (0.8 + 0.4 * broad), 1.3, 1.6, 1.6);
  if (shore > 0.01) { // mud at the waterline, gravel and washed-up litter above it
    float mud = smoothstep(0.55, 0.15, above + (mid - 0.5) * 0.5);
    lay(s, shore * mud, 4.0, p / 2.3, dx / 2.3, dy / 2.3, vec3(0.055, 0.044, 0.030), 0.5, 0.8, 2.3);
    lay(s, shore * (1.0 - mud), 6.0, p / 1.1, dx / 1.1, dy / 1.1, mix(vec3(0.098, 0.083, 0.062), vec3(0.068, 0.06, 0.04), broad) * (0.75 + 0.5 * mid), 1.0, 1.5, 1.1);
    float damp = shore * smoothstep(0.55, 0.12, above + (mid - 0.5) * 0.25);
    s.color *= 1.0 - 0.55 * damp;
    s.rough *= 1.0 - 0.65 * damp;
  }
  if (rock > 0.01) {
    s.color += rock * bluff(p, broad, mid);
    s.rough += rock * 0.9;
  }
  // Iron covers and rails: worn bright on top
  s.color += steel * mix(vec3(0.085, 0.078, 0.072), vec3(0.24), 0.35 * mid) * (1.0 - 0.75 * q.d.a);
  s.rough += steel * 0.42;

  // Paint sits on the stones and wears off the high ones
  float grain = px < 0.03 ? textureGrad(uAlbedo, vec3(p / 1.3, 0.0), dx / 1.3, dy / 1.3).g / 0.22 : 1.0;
  vec4 paint = q.c * smoothstep(-0.05, 0.55, q.c * 1.0) * clamp(1.45 - 0.45 * grain, 0.0, 1.0);
  s.color = mix(s.color, vec3(0.70, 0.69, 0.65) * (0.9 + 0.15 * mid), min(1.0, paint.r));
  s.color = mix(s.color, vec3(0.66, 0.37, 0.035) * (0.9 + 0.15 * mid), min(1.0, paint.g));
  s.color = mix(s.color, vec3(0.045, 0.27, 0.10) * (0.85 + 0.3 * mid), min(1.0, paint.b) * 0.92);
  s.rough = mix(s.rough, 0.6, min(1.0, paint.r + paint.g + paint.b) * 0.7);
  float dome = 0.0;
  vec2 domeN = vec2(0.0);
  if (q.c.a > 0.02) {
    vec2 e = (fract(p / 0.062) - 0.5) * 0.062;
    float r = length(e), near = 1.0 - smoothstep(0.006, 0.02, px);
    dome = (1.0 - smoothstep(0.009, 0.0125, r)) * near;
    domeN = e / 0.0125 * smoothstep(0.003, 0.008, r) * dome * q.c.a * 0.9;
    s.color = mix(s.color, vec3(0.20, 0.045, 0.028) * (0.8 + 0.4 * mid) * (1.0 + 0.25 * dome), smoothstep(0.3, 0.6, q.c.a));
    s.rough = mix(s.rough, 0.7, q.c.a);
  }

  // Weather
  #ifdef BAKE
    #define uWet 0.0 // rain is added when the colour is used
  #endif
  float wet = uWet * min(1.0, hard + steel + 0.35 * (q.b.g + woods + shore));
  float dip = 0.68 - 0.3 * uPuddle; // hollows fill first: wheel ruts, gutters, sunken slabs
  float puddle = uWet * min(1.0, hard) * smoothstep(dip, dip + 0.07, gFbm(p * 0.55 + 31.0, 0.55) + q.d.g * 0.1 + q.a.a * 0.03);
  s.color *= mix(1.0, mix(0.55, 0.4, puddle), wet);
  s.rough = mix(s.rough, mix(uWetRough, 0.03, puddle), wet);
  gloss = 1.0 + (uWetGloss - 1.0) * wet;
  float cover = 0.0;
  if (uSnow > 0.0) {
    float drift = gFbm(p * 0.8, 0.8) * 0.6 + gFbm(p * 0.11 + 5.0, 0.11) * 0.4;
    float road = clamp(q.a.a * (q.a.r + q.a.g), 0.0, 1.0), path = clamp(hard - road, 0.0, 1.0);
    cover = mix(1.0, smoothstep(0.35, 0.62, drift) * 0.75, path);
    cover = mix(cover, smoothstep(0.42, 0.75, drift + 0.12 - 0.5 * q.d.g) * 0.6, road);
    cover = clamp(cover * uSnow * (1.0 - steel) * (1.0 - 0.7 * rock), 0.0, 1.0);
    vec3 slush = mix(vec3(0.80, 0.83, 0.88), vec3(0.42, 0.42, 0.43), road * 0.6 + path * 0.15);
    s.color = mix(s.color, slush * (0.94 + 0.1 * mid), cover);
    s.rough = mix(s.rough, 0.75, cover);
  }
  diffuseColor.rgb = s.color;
  groundBump = (s.bump * (1.0 - smoothstep(0.03, 0.25, px)) + domeN) * (1.0 - puddle) * (1.0 - 0.85 * cover);
  // Joints and cracks as grooves, patches and paint a hair proud
  groundHeight = (-0.004 * q.d.a * min(1.0, hard + steel) - 0.0015 * q.d.r + 0.0008 * min(1.0, paint.r + paint.g)) * (1.0 - smoothstep(0.003, 0.009, px));
  groundHard = min(1.0, hard + steel);
  groundRough = clamp(s.rough, 0.05, 1.0);
  groundMatt = clamp(lawn + woods + q.b.g + q.b.b, 0.0, 1.0) * (1.0 - cover) * (1.0 - 0.7 * uWet);
`;


// The ground from a distance: one or two reads of the colour baked beside the maps (see Shade).
const DISTANT_MAIN = `
  vec4 far = vec4(0.085, 0.1, 0.045, 0.0);
  float edge = edgeOf(uShaded, p), last = edgeOf(3, p);
  if (uOpen && uCut.z > 0.0 && distance(p, uCut.xy) < uCut.z && paintLayer(pickMap(p), p, dx, dy, 0.0).a > 0.5) discard;
  mat3 shadeView = uShaded == 0 ? uView0 : uView2;
  if (edge < 0.99) far = textureGrad(uShade, (shadeView * vec3(p, 1.0)).xy, mat2(shadeView) * dx, mat2(shadeView) * dy);
  if (edge > 0.92 && last < 0.999) far = mix(far, textureGrad(uShadeFar, (uView3 * vec3(p, 1.0)).xy, mat2(uView3) * dx, mat2(uView3) * dy), edge < 0.99 ? smoothstep(0.92, 0.99, edge) : 1.0);
  if (vGround.y < -6.0 && vUp.y < 0.74 && uSnow < 0.5) { // seen from above, a cliff is only a thin line
    gLod = noiseLod(px * 0.5);
    far.rgb = mix(far.rgb, bluff(p, gFbm(p * 0.045, 0.045), gFbm(p * 0.37 + 11.0, 0.37)), smoothstep(0.26, 0.36, 1.0 - vUp.y) * (1.0 - far.a));
  }
  float farWet = 0.0, farPool = 0.0;
  if (uWet > 0.0) {
    gLod = noiseLod(px * 0.5);
    float dip = 0.68 - 0.3 * uPuddle;
    farWet = uWet * max(far.a, 0.15);
    farPool = uWet * far.a * smoothstep(dip, dip + 0.07, gFbm(p * 0.55 + 31.0, 0.55) + 0.02);
    far.rgb *= mix(1.0, mix(0.55, 0.4, farPool), farWet);
  }
  float farRough = mix(mix(1.0, 0.86, far.a), mix(uWetRough, 0.03, farPool), farWet);
`;
const bluffGLSL = `
/** Colour of a cliff face. */
vec3 bluff(vec2 p, float broad, float mid) {
  // Platteville limestone ledges over St. Peter sandstone, in level beds
  vec3 k = pow(abs(vUp), vec3(4.0)); k /= k.x + k.z + 0.001;
  float y = vGround.y;
  vec2 ux = vec2(p.y, y) / 5.0, uz = vec2(p.x, y) / 5.0;
  vec3 ta = textureGrad(uAlbedo, vec3(ux, 7.0), dFdx(ux), dFdy(ux)).rgb * k.x + textureGrad(uAlbedo, vec3(uz, 7.0), dFdx(uz), dFdy(uz)).rgb * k.z;
  // Beds of uneven thickness, each with its own tone, shadowed where the softer one below is eaten away
  float warp = y / 0.42 + (broad - 0.5) * 1.6 + (gHash(vec2(floor(y / 2.7), 4.0)) - 0.5) * 2.0;
  float bed = floor(warp), f = fract(warp), tone = gHash(vec2(bed, 3.0));
  float ledge = smoothstep(0.0, 0.16, f) * (1.0 - 0.35 * smoothstep(0.8, 1.0, f));
  vec3 lime = mix(vec3(0.15, 0.125, 0.085), vec3(0.34, 0.295, 0.215), tone);
  lime = mix(lime, vec3(0.40, 0.31, 0.19), smoothstep(-17.0, -20.0, y + mid * 2.0)); // sandstone, smoother and yellower
  float crack = smoothstep(0.02, 0.1, abs(fract((k.x > k.z ? p.y : p.x) / (0.7 + tone) + tone * 7.0) - 0.5));
  float lum = dot(ta, vec3(0.333)) / 0.2;
  lime *= mix(0.4, 1.0, ledge * mix(0.55, 1.0, crack)) * (0.25 + 0.75 * lum) * (0.75 + 0.4 * mid);
  float moss = smoothstep(0.5, 0.75, gFbm(vec2(p.x + p.y, y * 1.5) * 0.6, 0.6) + 0.25 * (vUp.y - 0.4));
  return mix(lime, vec3(0.055, 0.062, 0.025) * lum, 0.7 * moss);
}
`;
const START = `
  vec2 p = vGround.xz, dx = dFdx(p), dy = dFdy(p);
  float px = max(length(dx), length(dy)) * 0.7;
  vec2 groundBump = vec2(0.0);
  float groundHeight = 0.0, groundRough = 1.0, groundMatt = 0.0, groundHard = 0.0, gloss = 1.0;
`;
const useDistant = (weight) => `diffuseColor.rgb = mix(diffuseColor.rgb, far.rgb, ${weight}); groundRough = mix(groundRough, farRough, ${weight}); groundMatt = mix(groundMatt, (1.0 - far.a) * (1.0 - 0.7 * uWet), ${weight}); gloss = mix(gloss, 1.0 + (uWetGloss - 1.0) * farWet, ${weight});`;
/** Whole ground shader: everything up close, the baked colour further off, blended where the second map ends. */
const COLOR = `${START}
  #ifdef DISTANT
    { ${DISTANT_MAIN} ${useDistant('1.0')} }
  #else
    float away = uDeck || uShaded < 0 ? 0.0 : uShaded == 0 ? 1.0 : smoothstep(0.86, 0.97, edgeOf(1, p));
    if (away < 1.0) { ${GROUND_MAIN} }
    if (away > 0.0) { ${DISTANT_MAIN} ${useDistant('away')} }
  #endif
`;

let startPainting = null; // set by createStreets, called once when the first ground material compiles
/** One of the ground materials, reading the given set of maps. */
function groundSurface(maps, { cutAway = false, lower = 0, deck = false, distant = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  mat.defines = { STANDARD: '' };
  if (distant) mat.defines.DISTANT = '';
  mat.customProgramCacheKey = () => `ground-${distant}`;
  const own = { uDrop: { value: lower }, uOpen: { value: cutAway }, uDeck: { value: deck } };
  mat.onBeforeCompile = (s, renderer) => {
    startPainting?.(renderer);
    Object.assign(s.uniforms, groundUniforms, detail, maps.uniforms, own);
    s.vertexShader = `uniform float uDrop; varying vec3 vGround; varying vec3 vUp;\n${s.vertexShader}`.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ntransformed.y -= uDrop / modelMatrix[1][1];\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz; vUp = normalize(mat3(modelMatrix) * normal);');
    s.fragmentShader = `${GROUND_GLSL}${bluffGLSL}\n${s.fragmentShader}`
      .replace('#include <color_fragment>', COLOR)
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\nif (gl_FragColor.a > 0.0) gl_FragColor.a = mix(1.0, 0.12, groundMatt); // contact shading: see atmosphere.js')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = groundRough;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.specularColor *= 1.0 - 0.9 * groundMatt; material.specularF90 *= 1.0 - 0.97 * groundMatt; // blades scatter light: no sheen')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#ifdef USE_ENVMAP\nradiance *= gloss;\n#endif')
      .replace('#include <normal_fragment_maps>', `
        normal = normalize(normal + (viewMatrix * vec4(groundBump.x, 0.0, -groundBump.y, 0.0)).xyz * 0.55);
        #ifndef DISTANT
        if (px < 0.009 * uFine) {
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1);
          vec3 grad = sign(det) * (dFdx(groundHeight) * r1 + dFdy(groundHeight) * r2);
          normal = normalize(max(abs(det), 1e-9) * normal - grad);
        }
        #endif`);
  };
  return mat;
}

/** Finished ground colour for a map: the land drawn from above with the full material, tile by tile as the map is painted. */
let bakery = null;
function createBakery(terrain, outskirts) {
  const scene = new THREE.Scene(), camera = new THREE.Camera(), view = { value: new THREE.Matrix3() }, which = { value: 0 }, clear = new THREE.Color();
  const material = new THREE.ShaderMaterial({
    uniforms: { ...groundUniforms, ...detail, ...land.uniforms, uBake: view, uBaking: which, uOpen: { value: false }, uDeck: { value: false } }, defines: { BAKE: '' },
    depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `uniform mat3 uBake; varying vec3 vGround, vUp;
      void main() { vGround = (modelMatrix * vec4(position, 1.0)).xyz; vUp = normalize(mat3(modelMatrix) * normal); gl_Position = vec4((uBake * vec3(vGround.xz, 1.0)).xy, 0.0, 1.0); }`,
    fragmentShader: `uniform int uBaking;\n${GROUND_GLSL}${bluffGLSL}
      void main() { ${START} vec4 diffuseColor = vec4(0.0); ${GROUND_MAIN} gl_FragColor = vec4(diffuseColor.rgb, groundHard); }`
  });
  scene.matrixWorldAutoUpdate = false;
  for (const m of [...terrain.children, outskirts]) {
    const copy = new THREE.Mesh(m.geometry, material);
    copy.matrixWorld.copy(m.matrixWorld.copy(m.matrix));
    copy.matrixAutoUpdate = copy.frustumCulled = false;
    copy.userData = m === outskirts ? { x: 0, z: 0, radius: 1e5 } : m.userData;
    scene.add(copy);
  }
  return {
    compile: (renderer) => renderer.compileAsync(scene, camera),
    /** Bake up to `most` of the tiles painted on map i; true when none is left. */
    bake(renderer, map, i, most = Infinity) {
      const S = map.size;
      map.shade ??= new THREE.WebGLRenderTarget(S, S, { colorSpace: THREE.SRGBColorSpace, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: map.anisotropy });
      const before = renderer.getRenderTarget(), alpha = renderer.getClearAlpha(), { autoClear } = renderer;
      renderer.getClearColor(clear);
      const stale = renderer.shadowMap.needsUpdate, { shade } = map;
      renderer.autoClear = false;
      renderer.shadowMap.needsUpdate = false;
      which.value = i;
      shade.scissorTest = true;
      const tiles = map.painted.splice(0, most);
      tiles.forEach((tile, n) => {
        const box = map.frame(tile);
        view.value.fromArray(box.view);
        for (const m of scene.children) {
          const { x, z, radius } = m.userData;
          m.visible = x + radius > box.x0 && x - radius < box.x1 && z + radius > box.z0 && z - radius < box.z1;
        }
        shade.texture.generateMipmaps = n === tiles.length - 1 && !map.painted.length;
        shade.viewport.set(mod(tile[0], S), mod(tile[1], S), tile[2], tile[3]);
        shade.scissor.copy(shade.viewport);
        renderer.setRenderTarget(shade);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, false, false);
        renderer.render(scene, camera);
      });
      renderer.setRenderTarget(before);
      renderer.setClearColor(clear, alpha);
      renderer.autoClear = autoClear;
      renderer.shadowMap.needsUpdate = stale;
      return !map.painted.length;
    }
  };
}

const SIZES = { high: [[1280, 1280, 1024, 2048], [1024, 1024, 0, 1024], 8], medium: [[1024, 1024, 768, 1536], [768, 768, 0, 768], 4], low: [[768, 768, 512, 1024], [512, 512, 0, 512], 2] };

/** The nested maps of one painting and the uniforms that read them. */
class MapSet {
  constructor(which) {
    this.which = which;
    this.painting = null;
    this.maps = [];
    this.uniforms = { uCut: { value: new THREE.Vector3() }, uReach: { value: [] }, uTurn: { value: [] }, uShade: { value: null }, uShadeFar: { value: null }, uShaded: { value: -1 } };
    const none = blank(0, 0, 0);
    for (let i = 0; i < 4; i++) {
      this.uniforms[`uMap${i}`] = { value: none };
      this.uniforms[`uView${i}`] = { value: new THREE.Matrix3() };
      this.uniforms.uReach.value.push(new THREE.Vector4(1e6, 0, 1, 1)); // covers nothing
      this.uniforms.uTurn.value.push(new THREE.Vector2(1, 0));
    }
  }

  /** Empty maps of the size the quality level asks for. */
  reset(renderer) {
    for (const m of this.maps) { m?.dispose(renderer); m?.shade?.dispose(); }
    this.uniforms.uShaded.value = -1;
    this.uniforms.uShadeFar.value = null;
    const set = SIZES[quality.level];
    this.maps = set[this.which].map((size) => (size ? new PaintMap(this.painting, size, set[2]) : null));
    for (const v of this.uniforms.uReach.value) v.set(1e6, 0, 1, 1);
  }

  /** Paint and show map i; true when it is complete. */
  paint(renderer, i, most) {
    const m = this.maps[i];
    if (m.queue.length && !m.paint(renderer, most)) return false;
    this.uniforms[`uMap${i}`].value = m.texture;
    this.uniforms[`uView${i}`].value.copy(m.uv);
    this.uniforms.uReach.value[i].set(m.cx, m.cz, 1 / m.hx, 1 / m.hz);
    this.uniforms.uTurn.value[i].set(Math.cos(m.a), Math.sin(m.a));
    if (this.which || i === 1) { m.painted.length = 0; return true; }
    return bakery.bake(renderer, m, i, most);
  }
}

const land = new MapSet(0);
const span = new MapSet(1); // bridge decks, which cross over other ground
let deckMaterial;
export function deckSurfaceMaterial() {
  return (deckMaterial ??= groundSurface(span, { deck: true }));
}

// --------------------------------------------------------------------------- painting the campus

const ARROW_HEAD = [[0.35, 0], [-0.45, 0.42], [-0.45, -0.42]];
const at = (pts, u, v, turn = 0) => pts.map(([a, b]) => [u + a * Math.cos(turn) - b * Math.sin(turn), v + a * Math.sin(turn) + b * Math.cos(turn)]);
const bar = (u0, v0, u1, v1, w) => {
  const L = Math.hypot(u1 - u0, v1 - v0), a = (-(v1 - v0) / L) * w / 2, b = ((u1 - u0) / L) * w / 2;
  return [[u0 + a, v0 + b], [u1 + a, v1 + b], [u1 - a, v1 - b], [u0 - a, v0 - b]];
};
const ring = (u, v, r, w) => Array.from({ length: 18 }, (_, i) => {
  const a = (i / 18) * Math.PI * 2, b = ((i + 1) / 18) * Math.PI * 2, o = r + w / 2, n = r - w / 2;
  return [[u + Math.cos(a) * o * 1.25, v + Math.sin(a) * o], [u + Math.cos(b) * o * 1.25, v + Math.sin(b) * o],
    [u + Math.cos(b) * n * 1.25, v + Math.sin(b) * n], [u + Math.cos(a) * n * 1.25, v + Math.sin(a) * n]];
});
/** Pavement symbols as outlines, u forward and v to the right, in metres. */
const SYMBOLS = {
  1: [bar(-1.4, 0, 0.55, 0, 0.16), bar(0.5, 0.05, 0.5, -0.45, 0.2), at(ARROW_HEAD, 0.5, -0.75, -Math.PI / 2)],
  2: [bar(-1.4, 0, 1.0, 0, 0.16), at(ARROW_HEAD, 1.3, 0)],
  3: [bar(-1.4, 0, 0.55, 0, 0.16), bar(0.5, -0.05, 0.5, 0.45, 0.2), at(ARROW_HEAD, 0.5, 0.75, Math.PI / 2)],
  6: [...ring(-0.62, 0, 0.27, 0.07), ...ring(0.52, 0, 0.27, 0.07), // bicycle seen lying along the lane
    bar(-0.62, 0, -0.1, -0.05, 0.07), bar(-0.1, -0.05, 0.4, -0.38, 0.07), bar(-0.62, 0, -0.25, -0.4, 0.07), bar(-0.3, -0.48, -0.1, -0.05, 0.07),
    bar(-0.25, -0.4, 0.38, -0.38, 0.07), bar(0.52, 0, 0.34, -0.52, 0.07), bar(-0.4, -0.5, -0.2, -0.5, 0.09), bar(0.34, -0.52, 0.5, -0.5, 0.07)]
};
SYMBOLS[4] = [...SYMBOLS[2], bar(-0.5, 0, -0.5, -0.45, 0.18), at(ARROW_HEAD, -0.5, -0.75, -Math.PI / 2)];
SYMBOLS[5] = [...SYMBOLS[2], bar(-0.5, 0, -0.5, 0.45, 0.18), at(ARROW_HEAD, -0.5, 0.75, Math.PI / 2)];

const ALL = 15, WHITE = [1, 0, 0, 0], YELLOW = [0, 1, 0, 0], GREEN = [0, 0, 1, 0];
// Concrete with some brick in it is tan paving in the shader, with a trace of it the warm track slab.
const ASPHALT = [1, 0, 0, 0], CONCRETE = [0, 1, 0, 0], BRICK = [0, 0, 1, 0], TAN = [0, 0.6, 0.4, 0], TRACK = [0, 0.8, 0.2, 0];
const lowered = (kind) => [kind[0], kind[1], kind[2], 1];

function markBrushes(streets, deck) {
  const get = (k) => streets.marks[k + (deck ? 'Deck' : '')] ?? [];
  const wear = new Brush('lane', 8), green = new Brush('paint', 4, { kindA: GREEN }), white = new Brush('paint', 4, { kindA: WHITE }), yellow = new Brush('paint', 4, { kindA: YELLOW });
  streets.lanes.forEach(([w, onDeck, ...line], i) => { if (!!(onDeck & 1) === deck) wear.strip(line, w, (i * 0.6180339) % 0.999 + (onDeck & 2 ? 1 : 0)); });
  get('green').forEach((l) => green.strip(l, 1.3));
  get('dash').forEach((l) => white.dashes(l, 0.11, 3, 9));
  get('white').forEach((l) => white.strip(l, 0.13));
  get('thin').forEach((l) => white.strip(l, 0.3));
  get('bar').forEach((l) => white.strip(l, 0.6));
  get('stop').forEach((l) => white.strip(l, 0.5));
  get('yellow').forEach((l) => yellow.strip(l, 0.1));
  for (const [x, z, a, kind, onDeck] of streets.symbols) {
    if (!!onDeck === deck) for (const pts of SYMBOLS[kind] ?? []) white.shape(kind === 6 ? pts.map(([u, v]) => [v * -1.15, u]) : pts.map(([u, v]) => [u * 1.15, v]), x, z, a);
  }
  return [wear, green, white, yellow];
}

const offset = (l, o) => {
  const out = [];
  for (let i = 0; i < l.length; i += 2) {
    const a = Math.max(0, i - 2), b = Math.min(l.length - 2, i + 2);
    const dx = l[b] - l[a], dz = l[b + 1] - l[a + 1], k = o / (Math.hypot(dx, dz) || 1);
    out.push(l[i] - dz * k, l[i + 1] + dx * k);
  }
  return out;
};
const RAIL = 0.7175;

function railBrushes(lines, seed) {
  const bed = new Brush('fill', ALL, { kindA: [0, 0.8, 0.2, seed] }), slab = new Brush('trackSlab', 8, { replace: true }), rail = new Brush('rail', 11);
  lines.forEach((l, i) => {
    bed.strip(l, 2.7);
    slab.strip(l, 2.7, (i * 0.6180339) % 0.999);
    for (const o of [-RAIL, RAIL]) rail.strip(offset(l, o), 0.3, seed);
  });
  return [bed, slab, rail];
}

function landPainting(streets, data) {
  const { surfaces } = streets, list = [];
  const add = (name, layers, options, fill) => { const b = new Brush(name, layers, options); fill(b); list.push(b); };
  const polygons = (key) => (b) => (surfaces[key] ?? []).forEach((r) => b.polygon(r));
  add('disc', 2, {}, (b) => data.trees.forEach((t, i) => t && b.stamp(t[0], t[1], i, 0.7 + (i * 0.37) % 0.7, 0.7 + (i * 0.37) % 0.7)));
  add('halo', 2, {}, (b) => streets.slabs.forEach(([w, ...l]) => b.strip(l, w + 0.9)));
  add('halo', 2, {}, (b) => (streets.trodden ?? []).forEach((l) => b.strip(l, 1.5))); // short cuts across the grass
  add('fill', ALL, { kindA: CONCRETE }, (b) => { for (const g of data.greens) if (g.type === 'plaza') b.polygon([g.polygon]); });
  add('fill', ALL, { kindA: CONCRETE }, polygons('apron'));
  add('fill', ALL, { kindA: CONCRETE }, polygons('walk'));
  add('slabs', ALL, { kindA: CONCRETE }, (b) => (terrainGrid().slopes ?? []).forEach((r) => b.polygon([r], Math.atan2(r[1][1] - r[0][1], r[1][0] - r[0][0]), 2.4))); // paved banks under bridges
  add('fill', ALL, { kindA: TAN }, polygons('tan'));
  add('fill', ALL, { kindA: ASPHALT }, polygons('tar'));
  // Exactly one joint grid everywhere: first each path's own, running on over the paving beside it, then the
  // square grid of the plazas, then the paths themselves again. Joints only show on paving, so spilling is free.
  const seedOf = (i) => (i * 0.6180339) % 0.999, joints = { replace: true };
  add('walkSlabs', 8, joints, (b) => streets.slabs.forEach(([w, ...l], i) => b.strip(l, w, seedOf(i), -w / 2 - 3, w / 2 + 3, 1.5)));
  add('slabs', 8, joints, (b) => streets.plazas.forEach(([a, design, r]) => { if (!design) b.polygon(r, a, 1.52); }));
  add('field', 9, { replace: true }, (b) => streets.plazas.forEach(([a, design, r]) => { if (design) b.polygon(r, a, 1, design); }));
  add('border', 9, { replace: true }, (b) => (streets.borders ?? []).forEach((l) => b.strip(l, 0.62)));
  add('walkSlabs', 8, joints, (b) => streets.core.forEach(([w, ...l], i) => b.strip(l, w, seedOf(i), -w / 2 - 0.1, w / 2 + 0.1, 1.5)));
  add('walkSlabs', 8, joints, (b) => streets.mall.forEach((l, i) => b.strip(l, 1.5, seedOf(i), -17, 17)));
  add('fill', ALL, { kindA: TRACK }, polygons('track'));
  add('trackSlab', 8, joints, (b) => streets.rail.street.forEach((l, i) => b.strip(l, 3.5, seedOf(i))));
  add('fill', ALL, {}, polygons('planter'));
  add('fill', ALL, { kindA: ASPHALT }, polygons('bike'));
  add('fill', ALL, { kindA: BRICK }, polygons('brick'));
  add('fill', ALL, { kindB: [0, 1, 0, 0] }, polygons('soil'));
  add('fill', ALL, { kindB: [0, 0, 1, 0] }, (b) => { for (const g of data.greens) if (g.type === 'pitch') b.polygon([g.polygon]); });
  add('fill', ALL, { kindA: ASPHALT }, polygons('flush'));
  add('slabs', ALL, { kindA: CONCRETE }, (b) => surfaces.flushConcrete.forEach((r) => b.polygon(r, 0, 3.6)));
  add('fill', ALL, { kindA: lowered(ASPHALT) }, polygons('asphalt'));
  add('fill', ALL, { kindA: lowered(CONCRETE) }, polygons('concrete'));
  add('paint', 4, { kindA: WHITE }, (b) => streets.stalls.forEach((s) => b.strip(s, 0.1)));
  // Gutter pan inside every kerb; the road is to the right of each kerb line
  add('gutter', ALL, {}, (b) => streets.kerbs.forEach((k, i) => {
    const l = [];
    for (let j = 0; j < k.length; j += 3) l.push(k[j], k[j + 1]);
    b.strip(l, 0.45, (i * 0.6180339) % 0.999, 0, 0.45);
  }));
  const grime = { replace: false };
  add('grime', 8, grime, (b) => data.buildings.forEach((o) => { if (!o.minHeight) b.strip([...o.footprint, o.footprint[0]].flat(), 1.9); }));
  add('grime', 8, grime, (b) => streets.kerbs.forEach((k) => b.strip(k.filter((v, i) => i % 3 < 2), 0.9, 0, -0.45, 0)));
  list.push(...markBrushes(streets, false));
  add('fill', ALL, { kindB: [0, 0, 0, 1] }, polygons('ballast'));
  add('ballast', 11, {}, (b) => streets.rail.open.forEach((l) => b.strip(l, 3.9)));
  list.push(...railBrushes(streets.rail.street, 0), ...railBrushes(streets.rail.sunk, 1));
  add('rail', 2, {}, (b) => [...streets.rail.open, ...(streets.rail.freight ?? [])].forEach((l) => [-RAIL, RAIL].forEach((o) => b.strip(offset(l, o), 0.09))));
  add('cover', 11, {}, (b) => streets.covers.forEach(([x, z, a]) => b.stamp(x, z, a, 0.44, 0.44)));
  add('drain', 11, {}, (b) => streets.drains.forEach(([x, z, a]) => b.stamp(x - Math.sin(a) * 0.25, z + Math.cos(a) * 0.25, a, 0.46, 0.25)));
  add('cut', ALL, {}, (b) => streets.dropped.forEach((k) => b.strip(k.filter((v, i) => i % 3 < 2), RUN, 0, -RUN, 0)));
  add('pit', ALL, {}, (b) => streets.pits.forEach(([x, z, a]) => b.stamp(x, z, a, 0.75, 0.75)));
  add('tactile', 4, {}, (b) => streets.ramps.forEach(([x, z, a, w, kind]) => { if (kind === 1) b.stamp(x + Math.cos(a) * 0.52, z + Math.sin(a) * 0.52, a, 0.3, w / 2 - 0.1); }));
  return new Painting(list);
}

function deckPainting(streets) {
  const list = [];
  for (const [key, kind] of [['deck', ASPHALT], ['deckConcrete', CONCRETE]]) {
    const b = new Brush('fill', ALL, { kindA: lowered(kind) });
    streets.surfaces[key].forEach((r) => b.polygon(r));
    list.push(b);
  }
  return new Painting([...list, ...markBrushes(streets, true), ...railBrushes(streets.rail.deck, 0)]);
}

// --------------------------------------------------------------------------- kerbs, ramps and rails

const RUN = 1.5; // must match build_streets.py

function stoneMaterial(wall = false) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, vertexColors: true, side: wall ? THREE.DoubleSide : THREE.FrontSide }); // walls are seen from either side
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms, detail, { uWall: { value: wall } });
    s.vertexShader = `attribute vec2 run; varying vec2 vRun; varying vec3 vGround;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvRun = run; vGround = transformed;');
    s.fragmentShader = `precision highp sampler2DArray; uniform sampler2DArray uAlbedo; uniform float uSnow, uWet; uniform bool uWall; varying vec2 vRun; varying vec3 vGround;\n${NOISE}\n${s.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
        float px = max(length(dFdx(vGround)), length(dFdy(vGround)));
        gLod = noiseLod(px * 0.5);
        vec3 t = texture(uAlbedo, vec3(vRun.x / 1.7, vRun.y / 1.7, 1.0)).rgb / 0.22;
        diffuseColor.rgb *= mix(vec3(1.0), t, 0.9) * (0.82 + 0.36 * gFbm(vGround.xz * 0.9, 0.9));
        diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.55, 0.8, gFbm(uWall ? vec2(vGround.x * 1.9 + vGround.z * 1.9, vGround.y * 0.22) : vec2(vRun.x * 1.3, vRun.y * 9.0), uWall ? 1.9 : 3.0));
        float joint = (0.5 - abs(fract(vRun.x / 3.0) - 0.5)) * 3.0;
        diffuseColor.rgb *= 1.0 - 0.6 * (1.0 - smoothstep(0.005, 0.005 + px, joint)) * min(1.0, 0.012 / max(px, 0.001));
        diffuseColor.rgb *= 1.0 - 0.42 * uWet;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.83, 0.88), uSnow * 0.7 * smoothstep(0.35, 0.6, gFbm(vGround.xz * 0.8, 0.8)));`);
  };
  mat.customProgramCacheKey = () => 'kerb';
  return mat;
}

class Solid {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.run = []; this.idx = []; }

  /** Sweep a profile [[out, up, nOut, nUp, shade], …] along rows of { x, y, z, nx, nz, s, k(profile) }. */
  sweep(rows, profile) {
    const base = this.pos.length / 3, m = profile.length;
    for (const r of rows) {
      let across = 0;
      profile.forEach(([o, u, no, nu, c], j) => {
        const up = r.lift ? r.lift(u) : u;
        this.pos.push(r.x + r.nx * o, r.y + up, r.z + r.nz * o);
        const L = Math.hypot(no, nu);
        this.nor.push((r.nx * no) / L, nu / L, (r.nz * no) / L);
        this.col.push(c[0], c[1], c[2]);
        if (j) across += Math.hypot(o - profile[j - 1][0], u - profile[j - 1][1]);
        this.run.push(r.s, across);
      });
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let j = 0; j < m - 1; j++) {
        const a = base + i * m + j, b = a + m;
        this.idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('run', new THREE.Float32BufferAttribute(this.run, 2));
    g.setIndex(this.idx);
    return g;
  }
}

const STONE = [0.33, 0.315, 0.285], WORN = [0.26, 0.247, 0.223], BASE = [0.22, 0.21, 0.19];
// Face towards the road, rounded nose, top, back edge. `up` is relative to the full kerb height.
const KERB = [[0, -0.3, -1, 0, BASE], [0, -0.13, -1, 0, BASE], [0.004, -0.03, -1, 0.05, WORN], [0.012, -0.009, -1, 1, STONE], [0.03, 0, -0.1, 1, STONE], [0.15, 0.002, 0, 1, STONE], [0.158, -0.004, 0.6, 1, BASE], [0.17, -0.1, 1, 0, BASE]];
const HEAD = [0.3, 0.3, 0.31], RUST = [0.12, 0.075, 0.05];
const RAILS = [[-0.036, 0, -1, 0, RUST], [-0.036, 0.13, -1, 0, RUST], [-0.034, 0.15, -1, 1, HEAD], [0.034, 0.15, 1, 1, HEAD], [0.036, 0.13, 1, 0, RUST], [0.036, 0, 1, 0, RUST]];

/** Points along [x, z] with outward normals to the right... of travel mirrored to match the kerb lines. */
function rowsAlong(line, extra) {
  const n = line.length, rows = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    const [x, z] = line[i];
    const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)];
    let ux = b[0] - a[0], uz = b[1] - a[1];
    const L = Math.hypot(ux, uz) || 1;
    ux /= L; uz /= L;
    if (i) run += Math.hypot(x - a[0], z - a[1]);
    rows.push({ x, z, y: groundAt(x, z), nx: uz, nz: -ux, s: run, ...extra?.(line[i]) });
  }
  return rows;
}

const BED = 0.12, TIE = [0.105, 0.085, 0.068];
/** Creosoted ties every 0.55 m with both rails on top. */
function ties(solid, rows) {
  const lift = (h) => rows.map((r) => ({ ...r, y: r.y + h }));
  for (const o of [-RAIL, RAIL]) solid.sweep(lift(BED + 0.08), RAILS.map(([a, ...rest]) => [a + o, ...rest]));
  let next = 0.2;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i], L = b.s - a.s;
    for (; next < b.s; next += 0.55) {
      const t = (next - a.s) / (L || 1), x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, y = a.y + (b.y - a.y) * t + BED - 0.06;
      const j = Math.sin(next * 91.7) * 0.5 + 0.5, c = TIE.map((v) => v * (0.75 + 0.6 * j)), half = 1.28 + 0.07 * j;
      // A short sweep across the track: up one side, over the top, down the other
      solid.sweep([-half, half].map((o) => ({ x: x + a.nx * o, z: z + a.nz * o, y, nx: -a.nz, nz: a.nx, s: o + next * 7 })),
        [[-0.115, 0, -1, 0, c], [-0.115, 0.145, -1, 0, c], [-0.115, 0.145, 0, 1, c], [0.115, 0.145, 0, 1, c], [0.115, 0.145, 1, 0, c], [0.115, 0, 1, 0, c]]);
    }
  }
}

/** Track lines as [x, z, y, …]: points every 1.5 m with the bumps of the ground evened out, so rails run true. */
function graded(l) {
  const out = [];
  for (let i = 0; i + 3 < l.length; i += 2) {
    const n = Math.max(1, Math.ceil(Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]) / 1.5));
    for (let k = i ? 1 : 0; k <= n; k++) {
      const x = l[i] + ((l[i + 2] - l[i]) * k) / n, z = l[i + 1] + ((l[i + 3] - l[i + 1]) * k) / n;
      out.push([x, z, groundAt(x, z)]);
    }
  }
  const y = out.map((p) => p[2]), R = 8;
  return out.flatMap(([x, z], i) => {
    let sum = 0, w = 0;
    const r = Math.min(R, i, y.length - 1 - i);
    for (let k = -r; k <= r; k++) { const f = r + 1 - Math.abs(k); sum += y[i + k] * f; w += f; }
    return [x, z, sum / w];
  });
}

/** Splits lines into short pieces filed by grid cell, so they can be built around the viewer. */
function cellIndex(lines, width, cell = 60) {
  const cells = new Map();
  for (const l of lines) {
    let piece = [], key = null;
    const put = (p) => {
      const k = `${Math.floor(p[0] / cell)}_${Math.floor(p[1] / cell)}`;
      if (k !== key && piece.length) {
        piece.push(p);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(piece);
        piece = [];
      }
      key = k;
      piece.push(p);
    };
    for (let i = 0; i < l.length; i += width) {
      const p = l.slice(i, i + width);
      if (i) { // follow the land between far-apart corners
        const q = l.slice(i - width, i), n = Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 1.2);
        for (let k = 1; k < n; k++) put(q.map((v, j) => v + ((p[j] - v) * k) / n));
      }
      put(p);
    }
    if (piece.length > 1) {
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(piece);
    }
  }
  return cells;
}

function createKerbs(streets, rampMaterial) {
  const CELL = 60, group = new THREE.Group(), built = new Map(), stone = stoneMaterial();
  const kerbs = cellIndex(streets.kerbs, 3, CELL);
  const rails = cellIndex(streets.rail.open.flatMap((l) => [offset(l, -RAIL), offset(l, RAIL)]).map(graded), 3, CELL);
  const tracks = cellIndex(streets.rail.freight.map(graded), 3, CELL); // on ties and a bed of their own
  const ramps = new Map();
  for (const k of streets.dropped) {
    const key = `${Math.floor(k[0] / CELL)}_${Math.floor(k[1] / CELL)}`;
    if (!ramps.has(key)) ramps.set(key, []);
    ramps.get(key).push(k);
  }

  function build(key) {
    const out = new THREE.Group(), solid = new Solid();
    for (const piece of kerbs.get(key) ?? []) {
      // A lowered kerb keeps its nose; the face just gets shorter.
      solid.sweep(rowsAlong(piece, ([, , h]) => ({ lift: (u) => (u <= -0.13 ? u : u + ROAD_Y + h / 100 + 0.004) })), KERB);
    }
    for (const piece of rails.get(key) ?? []) solid.sweep(rowsAlong(piece, ([, , y]) => ({ y })), RAILS);
    const pos = [], idx = [];
    const sheet = (rows, across) => {
      const base = pos.length / 3, m = across.length;
      for (const r of rows) for (const [o, up] of across) { const x = r.x + r.nx * o, z = r.z + r.nz * o; pos.push(x, up(r, x, z), z); }
      for (let i = 0; i < rows.length - 1; i++) {
        for (let j = 0; j < m - 1; j++) {
          const k = base + i * m + j, n = k + m;
          idx.push(k, n, k + 1, n, n + 1, k + 1);
        }
      }
    };
    // Ramps fall from the pavement to the lowered kerb, following its curve
    for (const k of ramps.get(key) ?? []) {
      const line = [];
      for (let i = 0; i < k.length; i += 3) line.push([k[i], k[i + 1], k[i + 2]]);
      sheet(rowsAlong(line, ([, , h]) => ({ drop: Math.max(0, 0.15 - h / 100) })),
        [0.1, 0.4, 0.75, 1.1, RUN].map((v) => [v, (r, x, z) => groundAt(x, z) - r.drop * (1 - v / RUN) + 0.002]));
    }
    for (const piece of tracks.get(key) ?? []) {
      const rows = rowsAlong(piece, ([, , y]) => ({ y }));
      sheet(rows, [[-2.5, -0.05], [-1.75, BED], [-1.2, BED + 0.03], [1.2, BED + 0.03], [1.75, BED], [2.5, -0.05]].map(([o, y]) => [o, (r) => r.y + y]));
      ties(solid, rows);
    }
    if (idx.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, rampMaterial);
      m.receiveShadow = true;
      out.add(m);
    }
    if (solid.idx.length) {
      const m = new THREE.Mesh(solid.geometry(), stone);
      m.castShadow = m.receiveShadow = true;
      out.add(m);
    }
    return out;
  }

  let last = null;
  const waiting = [];
  const raise = (key) => {
    const g = build(key);
    for (const m of g.children) m.matrixAutoUpdate = false;
    built.set(key, g);
    group.add(g);
  };
  function update(eye, radius) {
    if (waiting.length) raise(waiting.shift());
    if (last && last.r === radius && Math.hypot(eye.x - last.x, eye.z - last.z) < 8) return;
    last = { x: eye.x, z: eye.z, r: radius };
    waiting.length = 0;
    const wanted = new Map();
    if (radius) {
      const n = Math.ceil(radius / CELL), ci = Math.floor(eye.x / CELL), cj = Math.floor(eye.z / CELL);
      for (let i = ci - n; i <= ci + n; i++) {
        for (let j = cj - n; j <= cj + n; j++) {
          const d = Math.hypot(Math.max(i * CELL - eye.x, 0, eye.x - (i + 1) * CELL), Math.max(j * CELL - eye.z, 0, eye.z - (j + 1) * CELL));
          if (d < radius) wanted.set(`${i}_${j}`, d);
        }
      }
    }
    for (const [key, g] of built) {
      if (wanted.has(key)) continue;
      group.remove(g);
      for (const m of g.children) m.geometry.dispose();
      built.delete(key);
    }
    for (const [key, d] of [...wanted].sort((a, b) => a[1] - b[1])) {
      if (built.has(key) || !(kerbs.has(key) || rails.has(key) || tracks.has(key) || ramps.has(key))) continue;
      if (d < 70) raise(key); else waiting.push(key); // far ones, a few pixels high, one per frame
    }
  }
  return { group, update };
}

// --------------------------------------------------------------------------- river

/** Tiling normals of small wind waves: a sum of random periodic ones. */
function waveTexture() {
  const N = 256, out = new Uint8Array(N * N * 4), waves = [];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 46; i++) {
    const f = 2 + Math.pow(rand(), 1.6) * 26, a = rand() * Math.PI * 2;
    waves.push([Math.round(Math.cos(a) * f), Math.round(Math.sin(a) * f), rand() * 6.28, 0.6 / Math.pow(f, 0.8)]);
  }
  for (let j = 0, k = 0; j < N; j++) {
    for (let i = 0; i < N; i++, k += 4) {
      let gx = 0, gz = 0;
      for (const [u, v, ph, amp] of waves) {
        const c = Math.cos(((u * i + v * j) / N) * Math.PI * 2 + ph) * amp;
        gx += u * c; gz += v * c;
      }
      out[k] = 128 + Math.max(-127, Math.min(127, gx * 11)); out[k + 1] = 128 + Math.max(-127, Math.min(127, gz * 11)); out[k + 2] = 255; out[k + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(out, N, N);
  Object.assign(t, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  return t;
}

/** Land heights every 8 m, highest of each block, and in green the woods the aerial shows: what the river mirrors. */
function skylineTexture(aerial) {
  const { x0, z0, step, cols, rows, h } = terrainGrid(), k = 4, W = Math.floor(cols / k), H = Math.floor(rows / k), out = new Uint8Array(W * H * 4);
  for (let r = 0, o = 0; r < H; r++) {
    for (let c = 0; c < W; c++, o += 4) {
      let top = -99;
      for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) top = Math.max(top, h[(r * k + a) * cols + c * k + b]);
      out[o] = Math.max(0, Math.min(255, (top + 40) * 4)); out[o + 3] = 255; // 25 cm steps from −40 m
    }
  }
  const t = new THREE.DataTexture(out, W, H);
  Object.assign(t, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true });
  aerial.then(() => {
    for (let r = 0, o = 1; r < H; r++) for (let c = 0; c < W; c++, o += 4) out[o] = macroAt(x0 + (c * k + 2) * step, z0 + (r * k + 2) * step).litter * 255;
    t.needsUpdate = true;
  });
  return { uSkyline: { value: t }, uSkyBox: { value: new THREE.Vector4(x0, z0, W * k * step, H * k * step) } };
}

/** The Mississippi: one level sheet, hidden by the land everywhere except in the gorge. */
function createRiver(aerial) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0 });
  const own = { uWaves: { value: waveTexture() }, ...skylineTexture(aerial) };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms, own);
    s.vertexShader = `varying vec3 vGround;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = `uniform sampler2D uWaves, uSkyline; uniform vec2 uMarch; uniform vec4 uSkyBox; uniform float uTime, uSnow, uWet; uniform vec3 uSky; varying vec3 vGround;\n${NOISE}
      vec2 ripple(vec2 p, float turn, float size, vec2 drift) {
        float c = cos(turn), s = sin(turn);
        vec2 n = texture2D(uWaves, (mat2(c, -s, s, c) * p - drift) / size).rg * 2.0 - 1.0;
        return mat2(c, s, -s, c) * n;
      }
      /** What a mirrored ray meets: 0 sky … 1 bank or trees; hue in the other parts (woods, bridge). */
      vec3 mirrored(vec3 at, vec3 dir) {
        vec3 hit = vec3(0.0);
        float t = 5.0;
        if (uMarch.x < 1.0) return vec3(1.0 - smoothstep(0.05, 0.16, dir.y), 1.0, 0.0); // wooded banks all round
        for (int i = 0; i < int(uMarch.x); i++) {
          vec3 q = at + dir * t;
          if (q.y > 38.0) break; // over the tallest trees
          vec2 u = (q.xz - uSkyBox.xy) / uSkyBox.zw;
          if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) break;
          vec2 high = texture2D(uSkyline, u).rg;
          float land = high.r * 63.75 - 40.0, woods = step(at.y + 1.0, land) * high.g;
          float over = land + 13.0 * smoothstep(0.1, 0.5, woods) - q.y;
          float k = smoothstep(-1.5, 2.5, over);
          if (k > hit.x) hit = vec3(k, smoothstep(0.1, 0.5, woods), 0.0);
          if (k > 0.95) break;
          t *= uMarch.y;
        }
        // Washington Avenue Bridge: two decks, 20 m wide band above the water
        vec2 a = vec2(-785.0, 243.0), ab = vec2(400.0, -101.0), n = normalize(vec2(-ab.y, ab.x));
        float side = dot(at.xz - a, n), along = dot(dir.xz, n);
        vec2 span = vec2(-13.0 * sign(side) - side, 13.0 * sign(side) - side) / (abs(along) > 1e-4 ? along : 1e-4);
        float near = abs(side) < 13.0 ? 0.0 : min(span.x, span.y), far = max(span.x, span.y);
        if (far > 0.0) {
          float y0 = at.y + dir.y * near, y1 = at.y + dir.y * far, x = dot(at.xz + dir.xz * far - a, ab) / dot(ab, ab);
          float deck = smoothstep(-14.0, -12.5, y1) * (1.0 - smoothstep(1.5, 2.5, y0)) * step(0.0, x) * step(x, 1.0);
          hit = mix(hit, vec3(1.0, 0.0, 1.0), deck);
        }
        return hit;
      }\n${s.fragmentShader}`
      .replace('#include <color_fragment>', `
        vec2 p = vGround.xz, flow = vec2(0.42, 0.55) * uTime;
        float px = max(length(dFdx(p)), length(dFdy(p)));
        gLod = noiseLod(px * 0.5);
        float eddy = gFbm(p * 0.022 - flow * 0.02 + 0.6 * gNoise(p * 0.05, 0.05), 0.022), silt = gFbm(p * 0.006 + 3.0, 0.006);
        diffuseColor.rgb = mix(vec3(0.021, 0.022, 0.012), vec3(0.043, 0.037, 0.020), 0.55 * eddy + 0.45 * silt);
        float foam = smoothstep(0.76, 0.92, gFbm(p * 0.35 - flow * 0.35, 0.35)) * smoothstep(0.6, 0.75, eddy) * 0.18;
        float ice = uSnow * smoothstep(0.5, 0.56, gFbm(p * 0.03 + 9.0, 0.03));
        diffuseColor.rgb = mix(diffuseColor.rgb + foam * 0.2, vec3(0.7, 0.74, 0.79), ice);
        // Five sizes of wave at unrelated angles, each strong in some places and weak in others
        float gust = gNoise(p * 0.013 - flow * 0.01, 0.013), lull = gNoise(p * 0.047 + 17.0, 0.047);
        vec2 w = ripple(p, 0.3, 61.0, flow * 0.5) * 0.8
          + ripple(p, 1.9, 27.3, flow * 0.8) * (0.4 + 0.8 * lull)
          + ripple(p, 4.1, 11.7, flow) * (0.35 + 0.9 * gust) * (1.0 - smoothstep(0.3, 1.5, px))
          + ripple(p, 2.7, 4.9, flow * 1.3) * (0.25 + gust * lull * 2.0 + 0.5 * uWet) * (1.0 - smoothstep(0.12, 0.6, px))
          + ripple(p, 5.3, 1.9, flow * 1.7) * (0.2 + 0.8 * gust + uWet) * (1.0 - smoothstep(0.04, 0.25, px));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(clamp(0.07 + px * 0.05 + 0.05 * gust, 0.07, 0.35), 0.8, ice);')
      .replace('#include <normal_fragment_maps>', `
        float calm = mix(0.035, 0.15, smoothstep(0.2, 0.8, gust)) * (1.0 - ice);
        vec3 waterUp = normalize(vec3(-w.x * calm, 1.0, -w.y * calm));
        normal = normalize((viewMatrix * vec4(waterUp, 0.0)).xyz);
        vec3 seen = normalize(vGround - cameraPosition), back = reflect(seen, normalize(mix(vec3(0.0, 1.0, 0.0), waterUp, 0.75)));
        back.y = max(back.y, 0.012);
        vec3 mirror = mirrored(vGround, normalize(back));
        vec3 mirrorColor = mix(mix(vec3(0.085, 0.08, 0.05), vec3(0.030, 0.045, 0.016), mirror.y), vec3(0.075, 0.022, 0.026), mirror.z);
        mirror.x *= 1.0 - ice;`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #ifdef USE_ENVMAP
          vec3 lit = irradiance; // the scene keeps its ambient light in the probe
          #if NUM_DIR_LIGHTS > 0
            lit += directionalLights[0].color * 0.4;
          #endif
          radiance = mix(radiance, mirrorColor * lit * RECIPROCAL_PI, mirror.x);
        #endif`)
      .replace('#include <emissivemap_fragment>', `
        #ifndef USE_ENVMAP
          float grazing = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 5.0);
          totalEmissiveRadiance += mix(uSky, mirrorColor * uSky * 2.0, mirror.x) * (0.02 + 0.98 * grazing) * (1.0 - ice);
        #endif`);
  };
  const group = new THREE.Group(), { pool, dam, poolShape } = terrainGrid();
  if (poolShape) {
    // Above the Lower St. Anthony Falls dam the river stands about 5 m higher; the sheet runs on past the survey.
    const rings = [...poolShape, [[-4500, -1700], [-1359, -1700], [-1359, -250], [-4500, -250]]];
    const g = new THREE.ShapeGeometry(rings.map((r) => new THREE.Shape(r.map(([x, z]) => new THREE.Vector2(x, -z)))));
    const upper = new THREE.Mesh(g.rotateX(-Math.PI / 2).translate(0, pool, 0), mat);
    upper.receiveShadow = true;
    upper.renderOrder = 3;
    group.add(upper, createDam(dam, pool));
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2).translate(0, riverLevel(), 0), mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 3; // after the land that hides most of it
  group.add(mesh);
  return group;
}

/** Abutments and the trench wall under West Bank Plaza: plain cast concrete, measured in build_terrain.py. */
function createFaces(material) {
  const solid = new Solid(), c = [0.3, 0.29, 0.265];
  for (const [x0, z0, x1, z1, low, high] of terrainGrid().faces ?? []) {
    const L = Math.hypot(x1 - x0, z1 - z0) || 1, nx = (z0 - z1) / L, nz = (x1 - x0) / L, H = high - low, n = Math.max(1, Math.round(L / 6));
    const rows = Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, z: z0 + ((z1 - z0) * i) / n, y: low, nx, nz, s: (L * i) / n }));
    // Seen from either side: the bank may lie on the left or the right of the line
    solid.sweep(rows, [[0.2, 0, 1, 0, c], [0.2, H, 1, 0, c], [0.2, H, 0, 1, c], [-0.2, H, 0, 1, c], [-0.2, H, -1, 0, c], [-0.2, 0, -1, 0, c]]);
  }
  const m = new THREE.Mesh(solid.geometry(), material);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** Piers, gates and service bridge of the dam; heights from the LiDAR, the rest from the aerial. */
function createDam([a, b], pool) {
  const group = new THREE.Group(), L = Math.hypot(b[0] - a[0], b[1] - a[1]), low = riverLevel();
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z).toNonIndexed();
  const concrete = [box(4, 0.9, L + 8, 0, pool + 10.4, L / 2), box(4.5, pool - low + 1.6, L - 66, 0, low - 1, L - (L - 66) / 2)], steel = [], foam = [];
  for (const z of [0, 21.5, 43, 64.5]) concrete.push(box(14, pool - low + 6, 2.6, 2, low - 3, z), box(3, 11, 2.2, 0, pool, z));
  for (const z of [10.75, 32.25, 53.75]) {
    steel.push(box(0.5, 5.2, 18.9, -1.5, pool - 4.4, z));
    concrete.push(box(6, 3.2, 18.9, 0, low - 3, z));
    foam.push(box(9, 0.5, 18.5, 7.5, low - 0.35, z));
  }
  for (const s of [-1.9, 1.9]) steel.push(box(0.08, 0.08, L + 8, s, pool + 12.3, L / 2), box(0.05, 0.05, L + 8, s, pool + 11.8, L / 2));
  const merge = (list) => {
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal']) g.setAttribute(k, new THREE.Float32BufferAttribute(list.flatMap((v) => Array.from(v.getAttribute(k).array)), 3));
    return g;
  };
  for (const [list, color, roughness] of [[concrete, 0x8f8a80, 0.95], [steel, 0x4d5558, 0.6], [foam, 0xb9c4c4, 0.8]]) {
    const m = new THREE.Mesh(merge(list), new THREE.MeshStandardMaterial({ color, roughness }));
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }
  group.position.set(a[0], 0, a[1]);
  group.rotation.y = Math.atan2(b[0] - a[0], b[1] - a[1]);
  return group;
}

/** Riprap: broken limestone along the waterline, denser under steep banks. Shown near the walker only. */
function createRiprap(roads) {
  const { x0, z0, step, cols, rows, h, river } = terrainGrid(), cells = new Map(), CELL = 60, group = new THREE.Group();
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), at = new THREE.Vector3(), size = new THREE.Vector3(), colour = new THREE.Color();
  // No stones on the parkway and the trails that run low along the water.
  const paved = new Set(), square = (x, z) => Math.floor(x / 1.5) * 10007 + Math.floor(z / 1.5);
  for (const { points: p, category } of roads) for (let i = 1; i < p.length; i++) {
    const [ax, az] = p[i - 1], L = Math.hypot(p[i][0] - ax, p[i][1] - az), ux = (p[i][0] - ax) / (L || 1), uz = (p[i][1] - az) / (L || 1), half = category === 'path' ? 2.2 : category === 'service' ? 3.5 : 6;
    for (let s = 0; s <= L; s += 1.2) {
      if (groundAt(ax + ux * s, az + uz * s) > river + 3) continue;
      for (let t = -half; t <= half; t += 1.2) paved.add(square(ax + ux * s - uz * t, az + uz * s + ux * t));
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c, a = Math.min(h[i], h[i + 1], h[i + cols], h[i + cols + 1]), b = Math.max(h[i], h[i + 1], h[i + cols], h[i + cols + 1]);
      if (a > river + 0.55 || b < river - 0.5 || b - a > 2) continue; // dry, deep, or a quay wall
      const x = x0 + c * step, z = z0 + r * step, steep = Math.min(1, (b - a) / 1.6);
      const patch = Math.sin(x * 0.043 + 2 * Math.sin(z * 0.03)) * 0.5 + 0.5, n = Math.floor((1 + 9 * steep + 7 * patch * patch) * (0.5 + rand()));
      for (let k = 0; k < n; k++) {
        const px = x + rand() * step, pz = z + rand() * step, y = groundAt(px, pz);
        if (y > river + 1.3 || y < river - 0.55 || paved.has(square(px, pz))) continue;
        const s = 0.07 + 0.3 * rand() ** 2.5 * (0.6 + steep);
        const key = `${Math.floor(px / CELL)}_${Math.floor(pz / CELL)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([px, y + s * 0.12, pz, s, rand() * 6.28, rand() - 0.5, rand(), y - river]);
      }
    }
  }
  // Quarry stone: a box with planes knocked off it, its faces left flat
  const stone = (k, detail) => {
    const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position;
    const cuts = Array.from({ length: 11 }, (_, i) => {
      const y = 1 - ((i + 0.5) / 11) * 2, r = Math.sqrt(1 - y * y), a = i * 2.4 + k;
      return [Math.cos(a) * r, y, Math.sin(a) * r, 0.62 + 0.26 * Math.abs(Math.sin(i * 5.3 + k))];
    });
    for (let i = 0; i < p.count; i++) {
      at.fromBufferAttribute(p, i).normalize();
      let f = 1;
      for (const [x, y, z, d] of cuts) { const c = at.x * x + at.y * y + at.z * z; if (c > 0.01) f = Math.min(f, d / c); }
      at.multiplyScalar(f + 0.025 * Math.sin(at.x * 13 + k) * Math.sin(at.y * 11) * Math.sin(at.z * 12));
      p.setXYZ(i, at.x, at.y, at.z);
    }
    g.computeVertexNormals();
    return g;
  };
  const stones = [3, 8].map((k) => [stone(k, 3), stone(k, 1)]); // 320 triangles close by, 80 beyond
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, detail, { uNoise: noiseUniform });
    s.vertexShader = `varying vec3 vStone;\n${s.vertexShader}`.replace('#include <project_vertex>', '#include <project_vertex>\nvStone = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = `precision highp sampler2DArray; uniform sampler2DArray uAlbedo; varying vec3 vStone;\n${NOISE}\n${s.fragmentShader}`.replace('#include <color_fragment>', `#include <color_fragment>
      gLod = noiseLod(length(fwidth(vStone)) * 0.5);
      vec3 t = texture(uAlbedo, vec3(vStone.xz * 0.7 + vStone.y * 0.55, 1.0)).rgb + texture(uAlbedo, vec3(vStone.xy + vStone.z * 0.4, 0.0)).rgb;
      diffuseColor.rgb *= t / 0.44 * (0.75 + 0.5 * gNoise(vStone.xz * 7.0 + vStone.y * 5.0, 7.0));`);
  };
  for (const [key, list] of cells) {
    const [ci, cj] = key.split('_').map(Number);
    stones.forEach((shapes, kind) => {
      const mine = list.filter((_, i) => i % 2 === kind), mesh = new THREE.InstancedMesh(shapes[1], mat, mine.length);
      mine.forEach(([x, y, z, s, a, t, tone, wet], i) => {
        m.compose(at.set(x, y, z), q.setFromEuler(e.set(t * 0.7, a, t * 0.5)), size.set(s, s * (0.55 + 0.4 * tone), s * (0.7 + 0.5 * Math.abs(t))));
        mesh.setMatrixAt(i, m);
        const k = (0.11 + 0.13 * tone) * (wet < 0.12 ? 0.45 : 1);
        mesh.setColorAt(i, colour.setRGB(k, k * 0.93, k * 0.8));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData = { x: (ci + 0.5) * CELL, z: (cj + 0.5) * CELL, shapes };
      mesh.matrixAutoUpdate = false;
      mesh.computeBoundingSphere();
      group.add(mesh);
    });
  }
  return {
    group,
    update(eye, reach) {
      for (const s of group.children) {
        const { x, z, shapes } = s.userData, d = Math.hypot(x - eye.x, z - eye.z);
        s.visible = d < reach;
        s.castShadow = d < 80;
        s.geometry = shapes[d < 55 * quality.detail ? 0 : 1];
      }
    }
  };
}

/** Continues the border of the surveyed land outwards, so the map has no cliff at its edge. */
function createOutskirts(material) {
  const { x0, z0, step, cols, rows, h } = terrainGrid(), pos = [], idx = [];
  const ring = [];
  const push = (c, r) => ring.push([c, r]);
  for (let c = 0; c < cols - 1; c += 8) push(c, 0);
  for (let r = 0; r < rows - 1; r += 8) push(cols - 1, r);
  for (let c = cols - 1; c > 0; c -= 8) push(c, rows - 1);
  for (let r = rows - 1; r > 0; r -= 8) push(0, r);
  const cx = x0 + ((cols - 1) * step) / 2, cz = z0 + ((rows - 1) * step) / 2;
  const reach = [1, 1.004, 1.15, 2.4], n = ring.length;
  for (const [k, f] of reach.entries()) {
    for (const [c, r] of ring) {
      const x = x0 + c * step, z = z0 + r * step, y = h[r * cols + c];
      pos.push(cx + (x - cx) * f, k === 0 ? y : y - 0.05 - k * 0.2, cz + (z - cz) * f);
    }
  }
  for (let k = 0; k < reach.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + ((i + 1) % n), c = a + n, d = b + n;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (g.attributes.normal.getY(0) < 0) {
    g.setIndex(idx.reverse());
    g.computeVertexNormals();
  }
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  return mesh;
}

// --------------------------------------------------------------------------- what is underfoot

const TILE = 51.2, TILE_PX = 512, KINDS = ['grass', 'turf', 'pave', 'soil', 'road', 'road', 'pave', 'soil'];
// A few lookups in a tile test the polygons filed under it; more than that and it is rasterised for good, stored as
// runs along each row (a few KB, or one number where the whole tile is alike).
const RASTER_AFTER = 48;
let kindBuckets = null; // tile key → { sources, asked, raster }
const tileKey = (i, j) => (i + 2048) * 4096 + j + 2048;
const flat = (ring) => (Array.isArray(ring[0]) ? ring.flat() : ring);

function indexKinds(streets, data) {
  kindBuckets = new Map();
  const add = (outline, code) => {
    const rings = outline.map(flat), first = rings[0];
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < first.length; i += 2) { x0 = Math.min(x0, first[i]); x1 = Math.max(x1, first[i]); z0 = Math.min(z0, first[i + 1]); z1 = Math.max(z1, first[i + 1]); }
    const o = { rings, code, x0, x1, z0, z1 };
    for (let i = Math.floor(x0 / TILE); i <= Math.floor(x1 / TILE); i++) {
      for (let j = Math.floor(z0 / TILE); j <= Math.floor(z1 / TILE); j++) {
        const key = tileKey(i, j);
        if (!kindBuckets.has(key)) kindBuckets.set(key, { sources: [], asked: 0, raster: null });
        kindBuckets.get(key).sources.push(o);
      }
    }
  };
  const s = streets.surfaces;
  s.apron.forEach((r) => add(r, 2));
  (terrainGrid().slopes ?? []).forEach((r) => add([r], 2));
  for (const g of data.greens) if (g.type === 'plaza') add([g.polygon], 2);
  for (const key of ['tar', 'walk', 'bike', 'brick']) s[key].forEach((r) => add(r, 2));
  s.soil.forEach((r) => add(r, 3));
  (s.ballast ?? []).forEach((r) => add(r, 7));
  for (const g of data.greens) if (g.type === 'pitch') add([g.polygon], 1);
  for (const key of ['flush', 'flushConcrete']) s[key].forEach((r) => add(r, 4));
  for (const key of ['asphalt', 'concrete']) s[key].forEach((r) => add(r, 5)); // 5: one kerb lower
  const band = (l, w, code) => {
    for (let i = 0; i < l.length - 2; i += 2) {
      const dx = l[i + 2] - l[i], dz = l[i + 3] - l[i + 1], k = w / 2 / (Math.hypot(dx, dz) || 1);
      add([[[l[i] - dz * k, l[i + 1] + dx * k], [l[i + 2] - dz * k, l[i + 3] + dx * k], [l[i + 2] + dz * k, l[i + 3] - dx * k], [l[i] + dz * k, l[i + 1] - dx * k]]], code);
    }
  };
  streets.rail.street.forEach((l) => band(l, 2.7, 6));
  streets.rail.sunk.forEach((l) => band(l, 2.7, 5));
  [...streets.rail.open, ...(streets.rail.freight ?? [])].forEach((l) => band(l, 4, 7));
  s.planter.forEach((r) => add(r, 0));
  for (const [x, z, a] of streets.pits) add([[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + 0.75 * (u * Math.cos(a) - v * Math.sin(a)), z + 0.75 * (u * Math.sin(a) + v * Math.cos(a))])], 3);
}

const sheet = new Uint8Array(TILE_PX * TILE_PX);
let crossings = new Int32Array(4096);
/** Even-odd scan conversion of everything touching one tile, packed into rows of runs: first column × 16 + code. */
function rasterise({ sources }, i, j) {
  const x0 = i * TILE, z0 = j * TILE, k = TILE_PX / TILE;
  sheet.fill(0);
  for (const { rings, code } of sources) {
    let n = 0;
    for (const ring of rings) {
      for (let a = 0, b = ring.length - 2; a < ring.length; b = a, a += 2) {
        const xa = ring[a], za = ring[a + 1], xb = ring[b], zb = ring[b + 1];
        const r0 = Math.max(0, Math.ceil((Math.min(za, zb) - z0) * k - 0.5)), r1 = Math.min(TILE_PX, Math.ceil((Math.max(za, zb) - z0) * k - 0.5));
        if (r0 >= r1) continue;
        if (n + r1 - r0 > crossings.length) { const more = new Int32Array((n + TILE_PX) * 2); more.set(crossings); crossings = more; }
        const slope = (xb - xa) / (zb - za);
        for (let r = r0; r < r1; r++) crossings[n++] = r * 1024 + Math.max(0, Math.min(TILE_PX, Math.ceil((slope * (z0 + (r + 0.5) / k - za) + xa - x0) * k - 0.5)));
      }
    }
    const sorted = crossings.subarray(0, n).sort();
    for (let h = 0; h + 1 < n; h += 2) {
      const row = (sorted[h] >> 10) * TILE_PX;
      sheet.fill(code, row + (sorted[h] & 1023), row + (sorted[h + 1] & 1023));
    }
  }
  const rows = new Uint32Array(TILE_PX), runs = [];
  for (let r = 0; r < TILE_PX; r++) {
    const before = r ? rows[r - 1] : 0, start = runs.length;
    let last = -1;
    for (let c = r * TILE_PX, end = c + TILE_PX, first = c; c < end; c++) if (sheet[c] !== last) { last = sheet[c]; runs.push((c - first) * 16 + last); }
    runs.push(0xffff);
    rows[r] = start;
    if (r && start - before === runs.length - start && runs.slice(before, start).every((v, q) => v === runs[start + q])) { rows[r] = before; runs.length = start; }
  }
  return runs.length === 2 ? runs[0] : { rows, runs: Uint16Array.from(runs) };
}
const covers = (rings, x, z) => {
  let hit = false;
  for (const ring of rings) {
    for (let a = 0, b = ring.length - 2; a < ring.length; b = a, a += 2) {
      if ((ring[a + 1] > z) !== (ring[b + 1] > z) && x < ((ring[b] - ring[a]) * (z - ring[a + 1])) / (ring[b + 1] - ring[a + 1]) + ring[a]) hit = !hit;
    }
  }
  return hit;
};
function kindCode(x, z) {
  const i = Math.floor(x / TILE), j = Math.floor(z / TILE), bucket = kindBuckets?.get(tileKey(i, j));
  if (!bucket) return 0;
  if (bucket.raster === null && ++bucket.asked > RASTER_AFTER) { bucket.raster = rasterise(bucket, i, j); bucket.sources = null; }
  const { raster } = bucket;
  if (typeof raster === 'number') return raster;
  if (raster) {
    // Just on a tile's edge, rounding can put the pixel outside either way.
    const k = TILE_PX / TILE, pixel = (v) => Math.max(0, Math.min(TILE_PX - 1, Math.floor(v * k))), c = pixel(x - i * TILE), { rows, runs } = raster;
    let at = rows[pixel(z - j * TILE)];
    while (runs[at + 1] >> 4 <= c) at++;
    return runs[at] & 15;
  }
  for (let n = bucket.sources.length - 1; n >= 0; n--) { // last painted wins
    const o = bucket.sources[n];
    if (x >= o.x0 && x <= o.x1 && z >= o.z0 && z <= o.z1 && covers(o.rings, x, z)) return o.code;
  }
  return 0;
}

let pool = null;
export function surfaceKindAt(x, z) {
  const code = kindCode(x, z);
  if (code === 0) {
    const y = groundAt(x, z), { river } = terrainGrid();
    if (y < river + 0.03 || (x < -1187 && z < -405 && (pool ??= (terrainGrid().poolShape ?? []).map(flat)).some((r) => covers([r], x, z)))) return 'water';
    if (y < river + 0.7) return 'soil'; // mud and gravel along the water: nothing is planted there
    return macroAt(x, z).litter > 0.45 ? 'woods' : 'grass';
  }
  return KINDS[code];
}
export const groundOffsetAt = (x, z) => (kindCode(x, z) === 5 ? ROAD_Y : 0);

// --------------------------------------------------------------------------- everything together

export function createStreets(streets, data) {
  // street_surfaces.json itself works too; there the paving design comes last and may be missing.
  streets.plazas = streets.plazas.map((p) => (Array.isArray(p[1]) ? [p[0], p[2] ?? 0, p[1]] : p));
  const group = new THREE.Group();
  const pictures = loadTextures(), aerial = pictures[2];
  bakeNoise();
  groundUniforms.uLevels.value.set(riverLevel(), terrainGrid().pool ?? riverLevel());
  indexKinds(streets, data);
  land.painting = landPainting(streets, data);
  span.painting = deckPainting(streets);

  // These share two shader programs: near and distant.
  const distant = groundSurface(land, { distant: true }), distantOpen = groundSurface(land, { distant: true, cutAway: true });
  const plain = groundSurface(land), open = groundSurface(land, { cutAway: true }), distantUnder = groundSurface(land, { distant: true, lower: -ROAD_Y }), under = groundSurface(land, { lower: -ROAD_Y });
  const terrain = createTerrainMesh(plain);
  const sunken = new THREE.Group();
  for (const m of terrain.group.children) {
    m.renderOrder = 1; // after everything that stands on it: its pixels are the dearest, so draw only those that show
    const low = new THREE.Mesh(m.geometry, under);
    low.position.copy(m.position); low.scale.copy(m.scale);
    low.updateMatrix();
    low.matrixAutoUpdate = false;
    low.receiveShadow = true;
    low.renderOrder = 2; // hidden behind the upper copy except where that is cut away
    low.visible = false;
    sunken.add(low);
  }
  const outskirts = createOutskirts(distant);
  bakery = createBakery(terrain.group, outskirts);
  terrain.group.children[0].material = distant; // so that it is compiled with everything else
  const kerbs = createKerbs(streets, groundSurface(land));
  const river = createRiver(aerial), riprap = createRiprap(data.roads);
  group.add(riprap.group, createFaces(stoneMaterial(true)), terrain.group, terrain.far, sunken, kerbs.group, river, outskirts);

  // The maps need the renderer, which first shows up when the ground material compiles. The distant maps can be
  // painted right then, a few tiles at a time, while the rest of the scene is still compiling.
  let renderer = null, ready = false;
  const far = [land, span];
  const openMaps = () => {
    for (const set of [land, span]) { set.reset(renderer); set.maps[3].aim(65, 0, 1430, 1100); }
    far.splice(0, 2, land, span);
  };
  const paintFar = (most) => {
    if (!far.length || !far[0].paint(renderer, 3, most)) return;
    if (far[0].maps[3].shade) far[0].uniforms.uShadeFar.value = far[0].maps[3].shade.texture;
    far.shift();
  };
  /** Colours have changed: bake them again. */
  const rebake = () => {
    if (!ready) return;
    for (const i of [0, 2, 3]) { const m = land.maps[i]; if (m.cx !== Infinity && m.shade) { m.painted.length = 0; m.add(m.i0, m.j0, m.size, m.size); m.painted.push(...m.queue.splice(0)); } }
    if (!far.includes(land)) far.push(land);
    if (land.maps[0].shade) land.paint(renderer, 0);
    if (land.maps[2].shade) land.paint(renderer, 2);
  };
  startPainting = (r) => {
    startPainting = null;
    renderer = r;
    openMaps();
    const patient = Promise.race([Promise.all(pictures), new Promise((ok) => { setTimeout(ok, 8000); })]);
    Promise.all([preparePaint(r), bakery.compile(r), patient]).then(() => {
      for (const set of [land, span]) for (const m of set.maps) if (m && !m.handle) m.create(r); // now, rather than on the first step into the street
      r.resetState();
      ready = true;
      (function more() { paintFar(4); if (far.length) setTimeout(more); })();
    });
  };
  const tune = () => { groundUniforms.uFine.value = { high: 1, medium: 0.6, low: 0.3 }[quality.level]; groundUniforms.uMarch.value.set(...{ high: [12, 1.55], medium: [7, 2.2], low: [0, 1] }[quality.level]); };
  tune();
  onQualityChange(() => { tune(); if (ready) openMaps(); });

  const forward = new THREE.Vector3(), corner = new THREE.Vector3();
  const near = (set, i, x, z, half, slack) => {
    const m = set.maps[i];
    return m.hx === half && m.a === 0 && !m.queue.length && Math.max(Math.abs(m.cx - x), Math.abs(m.cz - z)) < slack;
  };

  function walkMaps(view) {
    view.camera.getWorldDirection(forward);
    const l = Math.hypot(forward.x, forward.z) || 1, fx = forward.x / l, fz = forward.z / l, { x, z } = view.eye;
    // Each map leans towards where the walker looks; the finest gets redrawn most often.
    let budget = 2;
    for (const [set, i, half, lean, slack] of [[land, 0, 8, 4.5, 2.2], [land, 1, 32, 18, 9], [land, 2, 128, 60, 40], [span, 0, 16, 9, 5], [span, 1, 80, 40, 25]]) {
      const cx = x + fx * lean, cz = z + fz * lean, m = set.maps[i];
      if (near(set, i, cx, cz, half, slack)) continue;
      const lost = !near(set, i, x, z, half, half); // the walker is outside it
      if (budget-- <= 0 && !lost) continue;
      m.aim(cx, cz, half);
      set.paint(renderer, i);
    }
  }

  /** Fit the finest map to the screen: its axes follow the camera, so it wastes no texels. */
  function mapMaps(view) {
    const cam = view.camera, { eye } = view;
    cam.getWorldDirection(forward);
    const a = Math.atan2(forward.z, forward.x) + Math.PI / 2; // map x axis = screen right
    const w = (cam.right - cam.left) / 2 / cam.zoom, h = (cam.top - cam.bottom) / 2 / cam.zoom;
    const tilt = Math.max(0.2, -forward.y), slip = Math.sqrt(1 - tilt * tilt) / tilt;
    let lo = 0, hi = 0;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0], [0, 1], [0, -1]]) {
      const rx = u * w * 0.8, rz = (v * h * 0.8) / tilt;
      const g = groundAt(eye.x + rx * Math.cos(a) - rz * Math.sin(a), eye.z + rx * Math.sin(a) + rz * Math.cos(a)) - eye.y;
      lo = Math.min(lo, g); hi = Math.max(hi, g);
    }
    const hx = w * 1.12 + 2, hz = (h / tilt) * 1.12 + 2 + (hi - lo) * slip * 0.6;
    for (const set of [land, span]) {
      const m = set.maps[0], c = Math.cos(a), s = Math.sin(a), dx = eye.x - m.cx, dz = eye.z - m.cz;
      const same = m.a === a && m.hx / hx > 0.9 && m.hx / hx < 1.35 && m.hz / hz > 0.85;
      if (!same || Math.abs(dx * c + dz * s) > m.hx - w * 1.02 || Math.abs(dz * c - dx * s) > m.hz - hz * 0.92) {
        m.aim(eye.x, eye.z, same ? m.hx : hx, same ? m.hz : hz, a); // panning keeps the scale, so only the new strips are painted
        set.paint(renderer, 0);
      }
    }
  }

  let key = '', snow = groundUniforms.uSnow.value;
  function update(view) {
    const walking = view.mode === 'walk', { eye, pxPerMetre } = view;
    riprap.update(eye, walking ? 190 * quality.reach : pxPerMetre > 7 ? 1400 / pxPerMetre : 0);
    if (walking) terrain.update(eye, 0.01, 0.0025 / quality.detail); // about two pixels at most
    else terrain.update(eye, 0.6 / pxPerMetre / quality.detail, 0);
    // A kerb is worth its geometry when it covers a pixel or two.
    const radius = walking ? KERB_RADIUS * Math.max(0.6, quality.reach) : pxPerMetre > 9 ? Math.min(KERB_RADIUS, 1300 / pxPerMetre) : 0;
    land.uniforms.uCut.value.set(eye.x, eye.z, radius);
    const baked = land.uniforms.uShaded.value >= 0, near = land.maps[1];
    const now = `${Math.round(eye.x / 4)},${Math.round(eye.z / 4)},${Math.round(radius)},${baked},${near?.cx},${near?.cz}`;
    if (now !== key) {
      key = now;
      terrain.group.children.forEach((m, i) => {
        const { x, z, radius: r } = m.userData, low = radius > 0 && Math.hypot(x - eye.x, z - eye.z) - r < radius;
        const cheap = baked && (!walking || Math.max(Math.abs(x - near.cx), Math.abs(z - near.cz)) > near.hx + r);
        m.userData.low = sunken.children[i].visible = low;
        sunken.children[i].material = cheap ? distantUnder : under;
        m.material = low ? (cheap ? distantOpen : open) : cheap ? distant : plain;
      });
    }
    terrain.gather((m) => m.userData.low);
    kerbs.update(eye, radius ? radius + 5 : 0);
    if (!renderer) return;
    if (walking || pxPerMetre < 8) paintFar(4);
    if (walking) walkMaps(view);
    else mapMaps(view);
    outskirts.material = land.uniforms.uShaded.value >= 0 ? distant : plain;
    if (snow !== groundUniforms.uSnow.value) { snow = groundUniforms.uSnow.value; rebake(); }
    land.uniforms.uShaded.value = land.uniforms.uShadeFar.value ? (walking ? 2 : 0) : -1; // until then the full material everywhere
    land.uniforms.uShade.value = land.maps[walking ? 2 : 0].shade?.texture ?? null;
  }
  return { group, update };
}
