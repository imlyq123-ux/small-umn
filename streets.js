import * as THREE from './vendor/three.module.js';
import { Brush, NOISE, PaintMap, Painting } from './ground_paint.js';
import { createTerrainMesh, groundAt, riverLevel, terrainGrid } from './terrain.js';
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
// material blends tiling textures by them. The land is drawn twice near the viewer, once as is and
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
const detail = { uAlbedo: { value: blank(128, 128, 128) }, uRelief: { value: blank(128, 128, 220) }, uMacro: { value: null } };
let macroPixels = null;

async function pixels(url) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = bitmap.width; c.height = bitmap.height;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bitmap, 0, 0);
  return x.getImageData(0, 0, c.width, c.height);
}

/** Tall strip of square tiles → texture array. */
async function loadLayers(url, slot, colorSpace) {
  const { data, width, height } = await pixels(url);
  const t = new THREE.DataArrayTexture(new Uint8Array(data.buffer), width, width, height / width);
  Object.assign(t, { colorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  slot.value = t;
}

function loadTextures() {
  detail.uMacro.value = new THREE.DataTexture(new Uint8Array([110, 0, 140, 255]), 1, 1);
  detail.uMacro.value.needsUpdate = true;
  return Promise.all([
    loadLayers('./textures/ground_albedo.webp', detail.uAlbedo, THREE.SRGBColorSpace),
    loadLayers('./textures/ground_normal.jpg', detail.uRelief, THREE.NoColorSpace),
    pixels('./textures/ground_macro.webp').then((m) => {
      macroPixels = m;
      const t = new THREE.DataTexture(new Uint8Array(m.data.buffer), m.width, m.height);
      Object.assign(t, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true });
      detail.uMacro.value = t;
    })
  ]);
}

export function macroAt(x, z) {
  if (!macroPixels) return { dry: 0.4, litter: 0, pale: 0.5 };
  const { data, width, height } = macroPixels;
  const i = Math.max(0, Math.min(width - 1, Math.floor((x + 1360) / 2))), j = Math.max(0, Math.min(height - 1, Math.floor((z + 1090) / 2)));
  const k = (j * width + i) * 4;
  return { dry: data[k] / 255, litter: data[k + 1] / 255, pale: data[k + 2] / 255 };
}

// --------------------------------------------------------------------------- the ground material

const GROUND_GLSL = `
precision highp sampler2DArray;
uniform float uSnow, uWet, uTime, uPuddle, uWetRough, uWetGloss;
uniform sampler2DArray uAlbedo, uRelief, uMap0, uMap1, uMap2, uMap3;
uniform sampler2D uMacro;
uniform vec2 uLevels;
uniform mat3 uView0, uView1, uView2, uView3;
uniform vec3 uCut;
varying vec3 vGround;
varying vec3 vUp;
${NOISE}
struct Paint { vec4 a, b, c, d; };
Paint paintRead(sampler2DArray map, mat3 view, vec2 p, vec2 dx, vec2 dy) {
  vec2 u = (view * vec3(p, 1.0)).xy * 0.5 + 0.5;
  vec2 gx = (view * vec3(dx, 0.0)).xy * 0.5, gy = (view * vec3(dy, 0.0)).xy * 0.5;
  return Paint(textureGrad(map, vec3(u, 0.0), gx, gy), textureGrad(map, vec3(u, 1.0), gx, gy),
    textureGrad(map, vec3(u, 2.0), gx, gy), textureGrad(map, vec3(u, 3.0), gx, gy));
}
float edgeOf(mat3 view, vec2 p) { vec2 q = abs((view * vec3(p, 1.0)).xy); return max(q.x, q.y); }
Paint mixPaint(Paint p, Paint q, float k) { return Paint(mix(p.a, q.a, k), mix(p.b, q.b, k), mix(p.c, q.c, k), mix(p.d, q.d, k)); }
/** Finest map covering p, cross-fading into the next one near its border. */
Paint paintAt(vec2 p, vec2 dx, vec2 dy) {
  float e0 = edgeOf(uView0, p), e1 = edgeOf(uView1, p), e2 = edgeOf(uView2, p), e3 = edgeOf(uView3, p);
  Paint r;
  if (e0 < 0.99) {
    r = paintRead(uMap0, uView0, p, dx, dy);
    if (e0 > 0.88 && e1 < 0.99) r = mixPaint(r, paintRead(uMap1, uView1, p, dx, dy), smoothstep(0.88, 0.99, e0));
  } else if (e1 < 0.99) {
    r = paintRead(uMap1, uView1, p, dx, dy);
    if (e1 > 0.9 && e2 < 0.99) r = mixPaint(r, paintRead(uMap2, uView2, p, dx, dy), smoothstep(0.9, 0.99, e1));
  } else if (e2 < 0.99) {
    r = paintRead(uMap2, uView2, p, dx, dy);
    if (e2 > 0.92 && e3 < 0.99) r = mixPaint(r, paintRead(uMap3, uView3, p, dx, dy), smoothstep(0.92, 0.99, e2));
  } else if (e3 < 0.999) r = paintRead(uMap3, uView3, p, dx, dy);
  else r = Paint(vec4(0.0), vec4(0.0), vec4(0.0), vec4(0.0));
  return r;
}
/** Share of paving within about 20 cm, for ragged borders between paving and lawn. */
float pavedAround(vec2 p, float own) {
  vec3 k;
  if (edgeOf(uView0, p) < 0.93) k = textureLod(uMap0, vec3((uView0 * vec3(p, 1.0)).xy * 0.5 + 0.5, 0.0), 4.6).rgb;
  else if (edgeOf(uView1, p) < 0.95) k = textureLod(uMap1, vec3((uView1 * vec3(p, 1.0)).xy * 0.5 + 0.5, 0.0), 2.6).rgb;
  else return own;
  return k.r + k.g + k.b;
}
struct Skin { vec3 color; float rough; vec2 bump; };
void lay(inout Skin s, float w, float layer, vec2 uv, vec2 dx, vec2 dy, vec3 tint, float contrast, float relief) {
  if (w < 0.01) return;
  vec3 t = textureGrad(uAlbedo, vec3(uv, layer), dx, dy).rgb / 0.22;
  vec3 n = textureGrad(uRelief, vec3(uv, layer), dx, dy).rgb;
  s.color += w * tint * mix(vec3(1.0), t, contrast);
  s.rough += w * n.b;
  s.bump += w * relief * (n.rg - 0.5) * 2.0;
}
`;

const GROUND_MAIN = `
  vec2 p = vGround.xz, dx = dFdx(p), dy = dFdy(p);
  float px = max(length(dx), length(dy)) * 0.7;
  Paint q = paintAt(p, dx, dy);
  #ifdef CUT_AWAY
    if (uCut.z > 0.0 && q.a.a > 0.5 && distance(p, uCut.xy) < uCut.z) discard;
  #endif
  vec3 macro = texture2D(uMacro, (p + vec2(1360.0, 1090.0)) / vec2(2850.0, 2180.0)).rgb;
  float broad = gFbm(p * 0.045), mid = gFbm(p * 0.37 + 11.0);
  #ifndef DECK
    // Grass creeps over the paving, soil shows along it: no lawn ends in a ruled line.
    float wear = 0.0;
    if (px < 0.05 && q.a.a < 0.5) {
      float own = q.a.r + q.a.g + q.a.b, close = 1.0 - smoothstep(0.02, 0.05, px);
      float around = pavedAround(p, own), fray = gNoise(p * 23.0);
      float creep = own * smoothstep(0.05, -0.05, around - 0.47 - 0.2 * gFbm(p * 2.7) - 0.14 * (fray - 0.5)) * close;
      q.a.rgb *= 1.0 - creep;
      q.b.g += creep * (0.35 + 0.5 * fray);
      wear = (0.8 * smoothstep(0.33, 0.5, around) + 0.55 * smoothstep(0.02, 0.4, around) * smoothstep(0.4, 0.7, gFbm(p * 1.3 + 60.0))) * (1.0 - own) * close;
    }
  #endif
  float steel = q.b.r, lawn = max(0.0, 1.0 - q.a.r - q.a.g - q.a.b - steel - q.b.g - q.b.b - q.b.a);
  #ifdef DECK
    q.a.g += lawn; lawn = 0.0; // unpainted parts of a deck are bare concrete
  #else
    q.b.g += lawn * wear; lawn *= 1.0 - wear;
    // Guide walls of the lock
    if (p.x > -1345.0 && p.x < -1015.0 && p.y > -462.0 && p.y < -412.0 && vGround.y < -24.5) { q.a.g += lawn; lawn = 0.0; }
  #endif
  float hard = q.a.r + q.a.g + q.a.b;
  // Ragged borders where grass meets something else
  float slope = 1.0 - vUp.y;
  float bank = smoothstep(-5.0, -9.0, vGround.y);
  float above = p.x < -1015.0 && p.y > -640.0 && p.y < -405.0 ? 9.0 : vGround.y - uLevels.x; // height over the water; walled by the dam
  float shore = 0.0;
  #ifndef DECK
    shore = lawn * smoothstep(1.25, 0.55, above + (mid - 0.5) * 1.3 + (broad - 0.5) * 0.8);
    lawn -= shore;
  #endif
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
    lay(s, q.a.r, 0.0, g, dx / 2.6, dy / 2.6, tar, 1.15, 0.9 - 0.45 * q.d.g);
    if (px < 0.02) { // stone chips in the binder
      float chip = gNoise(p * 95.0) * gNoise(p * 61.0 + 7.0);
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
      slab *= 1.0 - 0.24 * smoothstep(0.52, 0.8, gFbm(p * 0.8 + 40.0));
      slab *= mix(vec3(1.0), vec3(0.8, 0.76, 0.68), 0.7 * smoothstep(0.6, 0.85, gFbm(p * vec2(0.31, 0.37) + 90.0)));
      if (px < 0.012) {
        vec2 c = floor(p / 0.42), at = (c + 0.25 + 0.5 * vec2(gHash(c), gHash(c + 9.0))) * 0.42;
        float g1 = gHash(c + 4.0);
        slab *= 1.0 - 0.42 * step(0.74, g1) * (1.0 - smoothstep(0.008 + 0.012 * g1, 0.012 + 0.014 * g1, length(p - at))) * (1.0 - smoothstep(0.005, 0.012, px));
      }
      // Two turned copies of the texture, so its trowel marks give no direction
      vec2 r = vec2(p.y, -p.x) * 0.73 + 3.1, rx = vec2(dx.y, -dx.x) * 0.73, ry = vec2(dy.y, -dy.x) * 0.73;
      lay(s, pour * 0.5, 1.0, p / 1.9, dx / 1.9, dy / 1.9, slab, 0.55, 0.5);
      lay(s, pour * 0.5, 1.0, r / 1.9, rx / 1.9, ry / 1.9, slab, 0.55, 0.4);
    }
    lay(s, brick, 2.0, p / 1.35, dx / 1.35, dy / 1.35, vec3(0.235, 0.135, 0.10) * (0.85 + 0.3 * mid), 1.0, 0.9);
    // Tar, oil and joints
    s.color = mix(s.color, vec3(0.022, 0.022, 0.024), q.d.r * 0.88 * min(1.0, hard));
    s.rough = mix(s.rough, 0.55, q.d.r * 0.6);
    s.color *= 1.0 - mix(0.5, 0.72, q.a.a) * q.d.a * min(1.0, hard);
  }
  if (lawn > 0.01) {
    vec3 turf = mix(vec3(0.062, 0.092, 0.032), vec3(0.112, 0.112, 0.048), smoothstep(0.3, 0.85, macro.r + (mid - 0.5) * 0.35 + (broad - 0.5) * 0.25));
    turf *= (0.82 + 0.36 * broad) * (0.88 + 0.24 * gFbm(p * 1.1 + 5.0));
    turf *= mix(vec3(1.0), vec3(0.84, 1.0, 0.92), 0.6 * smoothstep(0.42, 0.72, gFbm(p * 0.42 + 21.0))); // clover, only a shade off
    turf *= 1.0 + 0.09 * smoothstep(-0.3, 0.3, sin(dot(p, vec2(0.02, 1.0)) * 2.6 + 0.5 * mid)) * (1.0 - smoothstep(0.2, 0.7, px)) * (1.0 - macro.r * 0.6); // mowing passes
    lay(s, lawn, 3.0, p / 1.7, dx / 1.7, dy / 1.7, turf, 0.6, 0.55);
    if (px > 0.004) { // second, larger copy hides the tiling
      mat2 r = mat2(0.8, 0.6, -0.6, 0.8) / 5.3;
      s.color *= mix(1.0, dot(textureGrad(uAlbedo, vec3(r * p, 3.0), r * dx, r * dy).rgb, vec3(1.52)), 0.35 * lawn);
    }
    s.rough += lawn;
  }
  lay(s, woods, 5.0, p / 1.5, dx / 1.5, dy / 1.5, mix(vec3(0.062, 0.043, 0.026), vec3(0.05, 0.06, 0.022), smoothstep(0.45, 0.7, mid)) * (0.75 + 0.5 * broad), 0.9, 1.0);
  lay(s, q.b.g, 4.0, p / 1.8, dx / 1.8, dy / 1.8, vec3(0.135, 0.098, 0.062) * (0.8 + 0.4 * mid), 0.8, 0.9);
  lay(s, q.b.b, 3.0, p / 0.9, dx / 0.9, dy / 0.9, vec3(0.055, 0.125, 0.032) * (0.94 + 0.12 * step(0.5, fract(p.x / 9.1))), 0.6, 0.5);
  s.rough += q.b.b * 0.5;
  lay(s, q.b.a, 6.0, p / 1.6, dx / 1.6, dy / 1.6, mix(vec3(0.175, 0.158, 0.14), vec3(0.11, 0.088, 0.07), 0.5 * smoothstep(0.35, 0.7, mid)) * (0.8 + 0.4 * broad), 1.3, 1.6);
  if (shore > 0.01) { // mud at the waterline, gravel and washed-up litter above it
    float mud = smoothstep(0.55, 0.15, above + (mid - 0.5) * 0.5);
    lay(s, shore * mud, 4.0, p / 2.3, dx / 2.3, dy / 2.3, vec3(0.055, 0.044, 0.030), 0.5, 0.8);
    lay(s, shore * (1.0 - mud), 6.0, p / 1.1, dx / 1.1, dy / 1.1, mix(vec3(0.098, 0.083, 0.062), vec3(0.068, 0.06, 0.04), broad) * (0.75 + 0.5 * mid), 1.0, 1.5);
    float damp = shore * smoothstep(0.55, 0.12, above + (mid - 0.5) * 0.25);
    s.color *= 1.0 - 0.55 * damp;
    s.rough *= 1.0 - 0.65 * damp;
  }
  if (rock > 0.01) {
    // Platteville limestone ledges over St. Peter sandstone, in level beds
    vec3 k = pow(abs(vUp), vec3(4.0)); k /= k.x + k.z + 0.001;
    float y = vGround.y;
    vec2 ux = vec2(p.y, y) / 5.0, uz = vec2(p.x, y) / 5.0;
    vec3 ta = textureGrad(uAlbedo, vec3(ux, 7.0), dFdx(ux), dFdy(ux)).rgb * k.x + textureGrad(uAlbedo, vec3(uz, 7.0), dFdx(uz), dFdy(uz)).rgb * k.z;
    // Beds of uneven thickness, each with its own tone, shadowed where the softer one below is eaten away
    float warp = y / 0.42 + (broad - 0.5) * 1.6 + (gNoise(vec2(floor(y / 2.7), 4.0)) - 0.5) * 2.0;
    float bed = floor(warp), f = fract(warp), tone = gHash(vec2(bed, 3.0));
    float ledge = smoothstep(0.0, 0.16, f) * (1.0 - 0.35 * smoothstep(0.8, 1.0, f));
    vec3 lime = mix(vec3(0.15, 0.125, 0.085), vec3(0.34, 0.295, 0.215), tone);
    lime = mix(lime, vec3(0.40, 0.31, 0.19), smoothstep(-17.0, -20.0, y + mid * 2.0)); // sandstone, smoother and yellower
    float crack = smoothstep(0.02, 0.1, abs(fract((k.x > k.z ? p.y : p.x) / (0.7 + tone) + tone * 7.0) - 0.5));
    float lum = dot(ta, vec3(0.333)) / 0.2;
    lime *= mix(0.4, 1.0, ledge * mix(0.55, 1.0, crack)) * (0.25 + 0.75 * lum) * (0.75 + 0.4 * mid);
    float moss = smoothstep(0.5, 0.75, gFbm(vec2(p.x + p.y, y * 1.5) * 0.6) + 0.25 * (vUp.y - 0.4));
    s.color += rock * mix(lime, vec3(0.055, 0.062, 0.025) * lum, 0.7 * moss);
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
  float wet = uWet * min(1.0, hard + steel + 0.35 * (q.b.g + woods + shore));
  float dip = 0.68 - 0.3 * uPuddle; // hollows fill first: wheel ruts, gutters, sunken slabs
  float puddle = uWet * min(1.0, hard) * smoothstep(dip, dip + 0.07, gFbm(p * 0.55 + 31.0) + q.d.g * 0.1 + q.a.a * 0.03);
  s.color *= mix(1.0, mix(0.55, 0.4, puddle), wet);
  s.rough = mix(s.rough, mix(uWetRough, 0.03, puddle), wet);
  float gloss = 1.0 + (uWetGloss - 1.0) * wet;
  float cover = 0.0;
  if (uSnow > 0.0) {
    float drift = gFbm(p * 0.8) * 0.6 + gFbm(p * 0.11 + 5.0) * 0.4;
    float road = clamp(q.a.a * (q.a.r + q.a.g), 0.0, 1.0), path = clamp(hard - road, 0.0, 1.0);
    cover = mix(1.0, smoothstep(0.35, 0.62, drift) * 0.75, path);
    cover = mix(cover, smoothstep(0.42, 0.75, drift + 0.12 - 0.5 * q.d.g) * 0.6, road);
    cover = clamp(cover * uSnow * (1.0 - steel) * (1.0 - 0.7 * rock), 0.0, 1.0);
    vec3 slush = mix(vec3(0.80, 0.83, 0.88), vec3(0.42, 0.42, 0.43), road * 0.6 + path * 0.15);
    s.color = mix(s.color, slush * (0.94 + 0.1 * mid), cover);
    s.rough = mix(s.rough, 0.75, cover);
  }
  diffuseColor.rgb = s.color;
  vec2 groundBump = (s.bump * (1.0 - smoothstep(0.03, 0.25, px)) + domeN) * (1.0 - puddle) * (1.0 - 0.85 * cover);
  // Joints and cracks as grooves, patches and paint a hair proud
  float groundHeight = (-0.004 * q.d.a * min(1.0, hard + steel) - 0.0015 * q.d.r + 0.0008 * min(1.0, paint.r + paint.g)) * (1.0 - smoothstep(0.003, 0.009, px));
  float groundRough = clamp(s.rough, 0.05, 1.0);
  float groundMatt = clamp(lawn + woods + q.b.g + q.b.b, 0.0, 1.0) * (1.0 - cover) * (1.0 - 0.7 * uWet);
`;

const materials = [];
/** One of the ground materials, reading the given set of maps. */
function groundSurface(maps, { cutAway = false, lower = 0, deck = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  mat.defines = { STANDARD: '' };
  if (cutAway) mat.defines.CUT_AWAY = '';
  if (deck) mat.defines.DECK = '';
  mat.customProgramCacheKey = () => `ground-${cutAway}-${deck}`;
  const own = { uDrop: { value: lower } };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms, detail, maps.uniforms, own);
    s.vertexShader = `uniform float uDrop; varying vec3 vGround; varying vec3 vUp;\n${s.vertexShader}`.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ntransformed.y -= uDrop;\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz; vUp = normalize(mat3(modelMatrix) * normal);');
    s.fragmentShader = `${GROUND_GLSL}\n${s.fragmentShader}`
      .replace('#include <color_fragment>', GROUND_MAIN)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = groundRough;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.specularColor *= 1.0 - 0.9 * groundMatt; material.specularF90 *= 1.0 - 0.97 * groundMatt; // blades scatter light: no sheen')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#ifdef USE_ENVMAP\nradiance *= gloss;\n#endif')
      .replace('#include <normal_fragment_maps>', `
        normal = normalize(normal + (viewMatrix * vec4(groundBump.x, 0.0, -groundBump.y, 0.0)).xyz * 0.55);
        if (px < 0.009) {
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1);
          vec3 grad = sign(det) * (dFdx(groundHeight) * r1 + dFdy(groundHeight) * r2);
          normal = normalize(max(abs(det), 1e-9) * normal - grad);
        }`);
  };
  materials.push(mat);
  return mat;
}

/** The nested maps of one painting and the uniforms that read them. */
class MapSet {
  constructor(sizes) {
    this.sizes = sizes;
    this.maps = null;
    this.uniforms = { uCut: { value: new THREE.Vector3() } };
    const none = blank(0, 0, 0);
    for (let i = 0; i < 4; i++) {
      this.uniforms[`uMap${i}`] = { value: none };
      this.uniforms[`uView${i}`] = { value: new THREE.Matrix3().set(0, 0, 9, 0, 0, 9, 0, 0, 1) }; // covers nothing
    }
  }

  setPainting(painting) {
    this.maps = this.sizes.map((s) => (s ? new PaintMap(painting, s) : null));
  }

  paint(renderer, i, ...window) {
    this.maps[i].paint(renderer, ...window);
    this.uniforms[`uMap${i}`].value = this.maps[i].texture;
    this.uniforms[`uView${i}`].value.copy(this.maps[i].view);
  }
}

const land = new MapSet([1280, 1280, 1024, 2048]);
const span = new MapSet([1024, 1024, 0, 1024]); // bridge decks, which cross over other ground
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
  add('slabs', 8, joints, (b) => streets.plazas.forEach(([a, r, design]) => { if (!design) b.polygon(r, a, 1.52); }));
  add('field', 9, { replace: true }, (b) => streets.plazas.forEach(([a, r, design]) => { if (design) b.polygon(r, a, 1, design); }));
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

const RUN = 1.5, FLARE = 0.9; // must match build_streets.py

function stoneMaterial(wall = false) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, vertexColors: true });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms, detail);
    s.vertexShader = `attribute vec2 run; varying vec2 vRun; varying vec3 vGround;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvRun = run; vGround = transformed;');
    s.fragmentShader = `precision highp sampler2DArray; uniform sampler2DArray uAlbedo; uniform float uSnow, uWet; varying vec2 vRun; varying vec3 vGround;\n${NOISE}\n${s.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
        float px = max(length(dFdx(vGround)), length(dFdy(vGround)));
        vec3 t = texture(uAlbedo, vec3(vRun.x / 1.7, vRun.y / 1.7, 1.0)).rgb / 0.22;
        diffuseColor.rgb *= mix(vec3(1.0), t, 0.9) * (0.82 + 0.36 * gFbm(vGround.xz * 0.9));
        diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.55, 0.8, gFbm(${wall ? 'vec2(vGround.x * 1.9 + vGround.z * 1.9, vGround.y * 0.22)' : 'vec2(vRun.x * 1.3, vRun.y * 9.0)'}));
        float joint = (0.5 - abs(fract(vRun.x / 3.0) - 0.5)) * 3.0;
        diffuseColor.rgb *= 1.0 - 0.6 * (1.0 - smoothstep(0.005, 0.005 + px, joint)) * min(1.0, 0.012 / max(px, 0.001));
        diffuseColor.rgb *= 1.0 - 0.42 * uWet;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.83, 0.88), uSnow * 0.7 * smoothstep(0.35, 0.6, gFbm(vGround.xz * 0.8)));`);
  };
  mat.customProgramCacheKey = () => `kerb-${wall}`;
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
  function update(eye, radius) {
    if (last && last.r === radius && Math.hypot(eye.x - last.x, eye.z - last.z) < 8) return false;
    last = { x: eye.x, z: eye.z, r: radius };
    const wanted = new Set();
    if (radius) {
      const n = Math.ceil(radius / CELL), ci = Math.floor(eye.x / CELL), cj = Math.floor(eye.z / CELL);
      for (let i = ci - n; i <= ci + n; i++) {
        for (let j = cj - n; j <= cj + n; j++) {
          const d = Math.hypot(Math.max(i * CELL - eye.x, 0, eye.x - (i + 1) * CELL), Math.max(j * CELL - eye.z, 0, eye.z - (j + 1) * CELL));
          if (d < radius) wanted.add(`${i}_${j}`);
        }
      }
    }
    for (const [key, g] of built) {
      if (wanted.has(key)) continue;
      group.remove(g);
      for (const m of g.children) m.geometry.dispose();
      built.delete(key);
    }
    for (const key of wanted) {
      if (built.has(key) || !(kerbs.has(key) || rails.has(key) || tracks.has(key) || ramps.has(key))) continue;
      const g = build(key);
      built.set(key, g);
      group.add(g);
    }
    return true;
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

/** Land heights every 8 m, highest of each block, with trees added where the aerial shows woods: what the river mirrors. */
function skylineTexture() {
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
  return { uSkyline: { value: t }, uSkyBox: { value: new THREE.Vector4(x0, z0, W * k * step, H * k * step) } };
}

/** The Mississippi: one level sheet, hidden by the land everywhere except in the gorge. */
function createRiver() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0 });
  const own = { uWaves: { value: waveTexture() }, uMacro: detail.uMacro, ...skylineTexture() };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms, own);
    s.vertexShader = `varying vec3 vGround;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = `uniform sampler2D uWaves, uSkyline, uMacro; uniform vec4 uSkyBox; uniform float uTime, uSnow, uWet; uniform vec3 uSky; varying vec3 vGround;\n${NOISE}
      vec2 ripple(vec2 p, float turn, float size, vec2 drift) {
        float c = cos(turn), s = sin(turn);
        vec2 n = texture2D(uWaves, (mat2(c, -s, s, c) * p - drift) / size).rg * 2.0 - 1.0;
        return mat2(c, s, -s, c) * n;
      }
      /** What a mirrored ray meets: 0 sky … 1 bank or trees; hue in the other parts (woods, bridge). */
      vec3 mirrored(vec3 at, vec3 dir) {
        vec3 hit = vec3(0.0);
        float t = 5.0;
        for (int i = 0; i < 12; i++) {
          vec3 q = at + dir * t;
          vec2 u = (q.xz - uSkyBox.xy) / uSkyBox.zw;
          if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) break;
          float land = texture2D(uSkyline, u).r * 63.75 - 40.0, woods = step(at.y + 1.0, land) * texture2D(uMacro, (q.xz + vec2(1360.0, 1090.0)) / vec2(2850.0, 2180.0)).g;
          float over = land + 13.0 * smoothstep(0.1, 0.5, woods) - q.y;
          float k = smoothstep(-1.5, 2.5, over);
          if (k > hit.x) hit = vec3(k, smoothstep(0.1, 0.5, woods), 0.0);
          if (k > 0.95) break;
          t *= 1.55;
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
        float eddy = gFbm(p * 0.022 - flow * 0.02 + 0.6 * gNoise(p * 0.05)), silt = gFbm(p * 0.006 + 3.0);
        diffuseColor.rgb = mix(vec3(0.021, 0.022, 0.012), vec3(0.043, 0.037, 0.020), 0.55 * eddy + 0.45 * silt);
        float foam = smoothstep(0.76, 0.92, gFbm(p * 0.35 - flow * 0.35)) * smoothstep(0.6, 0.75, eddy) * 0.18;
        float ice = uSnow * smoothstep(0.5, 0.56, gFbm(p * 0.03 + 9.0));
        diffuseColor.rgb = mix(diffuseColor.rgb + foam * 0.2, vec3(0.7, 0.74, 0.79), ice);
        // Five sizes of wave at unrelated angles, each strong in some places and weak in others
        float gust = gNoise(p * 0.013 - flow * 0.01), lull = gNoise(p * 0.047 + 17.0);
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
    upper.renderOrder = 2;
    group.add(upper, createDam(dam, pool));
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2).translate(0, riverLevel(), 0), mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 2; // after the land that hides most of it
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
  material.side = THREE.DoubleSide;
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
function createRiprap() {
  const { x0, z0, step, cols, rows, h, river } = terrainGrid(), cells = new Map(), CELL = 60, group = new THREE.Group();
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), at = new THREE.Vector3(), size = new THREE.Vector3(), colour = new THREE.Color();
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c, a = Math.min(h[i], h[i + 1], h[i + cols], h[i + cols + 1]), b = Math.max(h[i], h[i + 1], h[i + cols], h[i + cols + 1]);
      if (a > river + 0.55 || b < river - 0.5 || b - a > 2) continue; // dry, deep, or a quay wall
      const x = x0 + c * step, z = z0 + r * step, steep = Math.min(1, (b - a) / 1.6);
      const patch = Math.sin(x * 0.043 + 2 * Math.sin(z * 0.03)) * 0.5 + 0.5, n = Math.floor((1 + 9 * steep + 7 * patch * patch) * (0.5 + rand()));
      for (let k = 0; k < n; k++) {
        const px = x + rand() * step, pz = z + rand() * step, y = groundAt(px, pz);
        if (y > river + 1.3 || y < river - 0.55) continue;
        const s = 0.07 + 0.3 * rand() ** 2.5 * (0.6 + steep);
        const key = `${Math.floor(px / CELL)}_${Math.floor(pz / CELL)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([px, y + s * 0.12, pz, s, rand() * 6.28, rand() - 0.5, rand(), y - river]);
      }
    }
  }
  // Quarry stone: a box with planes knocked off it, its faces left flat
  const stones = [3, 8].map((k) => {
    const g = new THREE.IcosahedronGeometry(1, 3), p = g.attributes.position;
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
  });
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, detail);
    s.vertexShader = `varying vec3 vStone;\n${s.vertexShader}`.replace('#include <project_vertex>', '#include <project_vertex>\nvStone = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = `precision highp sampler2DArray; uniform sampler2DArray uAlbedo; varying vec3 vStone;\n${NOISE}\n${s.fragmentShader}`.replace('#include <color_fragment>', `#include <color_fragment>
      vec3 t = texture(uAlbedo, vec3(vStone.xz * 0.7 + vStone.y * 0.55, 1.0)).rgb + texture(uAlbedo, vec3(vStone.xy + vStone.z * 0.4, 0.0)).rgb;
      diffuseColor.rgb *= t / 0.44 * (0.75 + 0.5 * gNoise(vStone.xz * 7.0 + vStone.y * 5.0));`);
  };
  for (const [key, list] of cells) {
    const [ci, cj] = key.split('_').map(Number);
    stones.forEach((g, kind) => {
      const mine = list.filter((_, i) => i % 2 === kind), mesh = new THREE.InstancedMesh(g, mat, mine.length);
      mine.forEach(([x, y, z, s, a, t, tone, wet], i) => {
        m.compose(at.set(x, y, z), q.setFromEuler(e.set(t * 0.7, a, t * 0.5)), size.set(s, s * (0.55 + 0.4 * tone), s * (0.7 + 0.5 * Math.abs(t))));
        mesh.setMatrixAt(i, m);
        const k = (0.11 + 0.13 * tone) * (wet < 0.12 ? 0.45 : 1);
        mesh.setColorAt(i, colour.setRGB(k, k * 0.93, k * 0.8));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.at = [(ci + 0.5) * CELL, (cj + 0.5) * CELL];
      mesh.computeBoundingSphere();
      group.add(mesh);
    });
  }
  return { group, update: (eye, reach) => { for (const s of group.children) s.visible = Math.hypot(s.userData.at[0] - eye.x, s.userData.at[1] - eye.z) < reach; } };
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
// Lookups scattered over the campus test the few polygons filed under their tile; a tile that keeps
// being asked about (grass planting, walking) is rasterised once.
const RASTER_AFTER = 400, RASTER_LIMIT = 96; // 256 KB each
let kindBuckets = null; // tile key → { sources, asked, raster }
const rasters = new Set();
const tileKey = (i, j) => (i + 2048) * 4096 + j + 2048;

function indexKinds(streets, data) {
  kindBuckets = new Map();
  const add = (rings, code) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of rings[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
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

/** Even-odd scan conversion of everything touching one tile. */
function rasterise(bucket, i, j) {
  if (rasters.size >= RASTER_LIMIT) {
    const oldest = rasters.values().next().value;
    Object.assign(oldest, { raster: null, asked: 0 });
    rasters.delete(oldest);
  }
  const t = new Uint8Array(TILE_PX * TILE_PX);
  const x0 = i * TILE, z0 = j * TILE, k = TILE_PX / TILE;
  for (const o of bucket.sources) {
    const r0 = Math.max(0, Math.floor((o.z0 - z0) * k)), r1 = Math.min(TILE_PX - 1, Math.ceil((o.z1 - z0) * k));
    for (let r = r0; r <= r1; r++) {
      const z = z0 + (r + 0.5) / k, hits = [];
      for (const ring of o.rings) {
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
          const [xa, za] = ring[a], [xb, zb] = ring[b];
          if ((za > z) !== (zb > z)) hits.push(((xb - xa) * (z - za)) / (zb - za) + xa);
        }
      }
      hits.sort((a, b) => a - b);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const c0 = Math.max(0, Math.ceil((hits[h] - x0) * k - 0.5)), c1 = Math.min(TILE_PX - 1, Math.floor((hits[h + 1] - x0) * k - 0.5));
        if (c1 >= c0) t.fill(o.code, r * TILE_PX + c0, r * TILE_PX + c1 + 1);
      }
    }
  }
  bucket.raster = t;
  rasters.add(bucket);
}
const covers = (o, x, z) => {
  let hit = false;
  for (const ring of o.rings) {
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const p = ring[a], q = ring[b];
      if ((p[1] > z) !== (q[1] > z) && x < ((q[0] - p[0]) * (z - p[1])) / (q[1] - p[1]) + p[0]) hit = !hit;
    }
  }
  return hit;
};
function kindCode(x, z) {
  const i = Math.floor(x / TILE), j = Math.floor(z / TILE), bucket = kindBuckets?.get(tileKey(i, j));
  if (!bucket) return 0;
  if (!bucket.raster && ++bucket.asked > RASTER_AFTER) rasterise(bucket, i, j);
  if (bucket.raster) {
    const k = TILE_PX / TILE;
    return bucket.raster[Math.min(TILE_PX - 1, Math.floor((z - j * TILE) * k)) * TILE_PX + Math.min(TILE_PX - 1, Math.floor((x - i * TILE) * k))];
  }
  for (let n = bucket.sources.length - 1; n >= 0; n--) { // last painted wins
    const o = bucket.sources[n];
    if (x >= o.x0 && x <= o.x1 && z >= o.z0 && z <= o.z1 && covers(o, x, z)) return o.code;
  }
  return 0;
}

export function surfaceKindAt(x, z) {
  const code = kindCode(x, z);
  if (code === 0) {
    const y = groundAt(x, z), { poolShape = [], river } = terrainGrid();
    if (y < river + 0.03 || (x < -1187 && z < -405 && poolShape.some((r) => covers({ rings: [r] }, x, z)))) return 'water';
    if (y < river + 0.7) return 'soil'; // mud and gravel along the water: nothing is planted there
    return macroAt(x, z).litter > 0.45 ? 'woods' : 'grass';
  }
  return KINDS[code];
}
export const groundOffsetAt = (x, z) => (kindCode(x, z) === 5 ? ROAD_Y : 0);

// --------------------------------------------------------------------------- everything together

export function createStreets(streets, data) {
  const group = new THREE.Group();
  loadTextures();
  groundUniforms.uLevels.value.set(riverLevel(), terrainGrid().pool ?? riverLevel());
  indexKinds(streets, data);
  land.setPainting(landPainting(streets, data));
  span.setPainting(deckPainting(streets));

  const upper = groundSurface(land, { cutAway: true }), under = groundSurface(land, { lower: -ROAD_Y });
  const terrain = createTerrainMesh(upper);
  const sunken = new THREE.Group();
  for (const m of terrain.group.children) {
    const low = new THREE.Mesh(m.geometry, under);
    low.receiveShadow = true;
    low.renderOrder = 1; // hidden behind the upper copy except where that is cut away
    low.visible = false;
    sunken.add(low);
  }
  const kerbs = createKerbs(streets, groundSurface(land));
  const river = createRiver(), riprap = createRiprap();
  group.add(riprap.group, createFaces(stoneMaterial(true)), terrain.group, sunken, kerbs.group, river, createOutskirts(upper));

  // The maps need the renderer, which first shows up when something is drawn.
  let renderer = null;
  const probe = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  probe.frustumCulled = false;
  probe.renderOrder = -1000;
  probe.onBeforeRender = (r) => { renderer = r; };
  group.add(probe);

  const forward = new THREE.Vector3(), corner = new THREE.Vector3();
  const near = (set, i, x, z, half, slack) => {
    const m = set.maps[i];
    return m.hx === half && m.a === 0 && Math.max(Math.abs(m.cx - x), Math.abs(m.cz - z)) < slack;
  };

  function walkMaps(view) {
    view.camera.getWorldDirection(forward);
    const l = Math.hypot(forward.x, forward.z) || 1, fx = forward.x / l, fz = forward.z / l, { x, z } = view.eye;
    // Each map leans towards where the walker looks; the finest gets redrawn most often.
    let budget = 2;
    for (const [set, i, half, lean, slack] of [[land, 0, 8, 4.5, 2.2], [land, 1, 32, 18, 9], [land, 2, 128, 60, 40], [span, 0, 16, 9, 5], [span, 1, 80, 40, 25]]) {
      const cx = x + fx * lean, cz = z + fz * lean, m = set.maps[i];
      if (near(set, i, cx, cz, half, slack)) continue;
      const lost = near(set, i, x, z, half, half) === false; // the walker is outside it
      if (budget-- <= 0 && !lost) continue;
      set.paint(renderer, i, cx, cz, half);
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
      if (!same || Math.abs(dx * c + dz * s) > m.hx - w * 1.02 || Math.abs(dz * c - dx * s) > m.hz - hz * 0.92) set.paint(renderer, 0, eye.x, eye.z, hx, hz, a);
    }
  }

  let painted = false, key = '';
  function update(view) {
    const walking = view.mode === 'walk', { eye, pxPerMetre } = view;
    riprap.update(eye, walking ? 190 : pxPerMetre > 7 ? 1400 / pxPerMetre : 0);
    terrain.update(eye, walking ? 170 : pxPerMetre > 1.2 ? Infinity : 0);
    // A kerb is worth its geometry when it covers a pixel or two.
    const radius = walking ? KERB_RADIUS : pxPerMetre > 9 ? Math.min(KERB_RADIUS, 1300 / pxPerMetre) : 0;
    land.uniforms.uCut.value.set(eye.x, eye.z, radius);
    const now = `${Math.round(eye.x / 4)},${Math.round(eye.z / 4)},${Math.round(radius)}`;
    if (now !== key) {
      key = now;
      for (const m of sunken.children) {
        const { center, radius: r } = m.geometry.boundingSphere;
        m.visible = radius > 0 && Math.hypot(center.x - eye.x, center.z - eye.z) - r < radius;
      }
      kerbs.update(eye, radius ? radius + 5 : 0);
    }
    if (!renderer) return;
    if (!painted) {
      painted = true;
      for (const set of [land, span]) set.paint(renderer, 3, 65, 0, 1430, 1100);
    }
    if (walking) walkMaps(view);
    else mapMaps(view);
  }
  return { group, update, setDetail() {} };
}
