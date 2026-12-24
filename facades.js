import * as THREE from './vendor/three.module.js';
import { onQualityChange, quality } from './quality.js';

// Façade shader and per-building styles for buildings.js.
//
// Walls are single quads. The fragment shader works out where the view ray goes once it enters a
// window opening: reveal, frame, glass, blind or the room behind. That gives true depth, crisp
// edges at any distance and sun shadows inside the reveals without any window geometry.
// Every distinct façade is one row of a small float texture.

export const uniforms = {
  uStyles: { value: null },
  uMasonry: { value: null },
  uMasonryN: { value: null },
  uRooms: { value: null },
  uRoomLod: { value: 0 }, // 0, or -1 when the pictures are half size
  uNight: { value: 0 },
  uSnow: { value: 0 },
  uGlare: { value: 1 },
  uCoarse: { value: 0.5 }, // metres per pixel from which masonry is a plain colour
  uEffects: { value: 1 } // 1 everything, below 0.75 flat pictures for rooms, 0 no relief and a plain shape for the street in the glass
};

// ------------------------------------------------------------------------------- materials

// Photographic layers (Poly Haven, CC0), flattened to a mean of 0.22 so any colour can be laid over
// them. The number is the width of the photograph in metres.
const LAYERS = [
  ['brick', 1.4], ['oldbrick', 2.5], ['ashlar', 2.6], ['rock', 2.6], ['concrete', 2.7],
  ['gravel', 2.2], ['slate', 3], ['clay', 2.5], ['siding', 1.96]
];
// Codes above the photo layers have no picture, only a surface finish.
export const MAT = {
  ...Object.fromEntries(LAYERS.map(([n], i) => [n, i])),
  smooth: 9, metal: 10, glass: 11, wood: 12, paint: 13, steel: 14, lamp: 15, fabric: 16, seam: 17, panel: 18,
  board: 19, rib: 20, bars: 21, louvre: 22 // jointed cladding boards, corrugated metal, upright railing bars, glass with no lit room behind
};

// Rooms seen through windows (textures/bldg_rooms*.webp): path-traced once in Blender from CC0 Poly
// Haven furniture, with depth in the alpha channel. The number is depth ÷ width of the room.
const ROOMS = [
  ['cafe', 1.143], ['bar', 1.286], ['fastfood', 1.143], ['clothes', 1.143], ['grocery', 1.143], ['bookshop', 1.143], ['salon', 1.143],
  ['lobby', 1], ['living0', 1.3], ['living1', 1.3], ['bed0', 1.25], ['bed1', 1.35], ['office0', 1.2], ['office1', 1.136], ['class', 1.094],
  ['lab', 1.296], ['ward', 1.174], ['hall', 0.567], ['ramp', 2]
];
export const ROOM = Object.fromEntries(ROOMS.map(([n], i) => [n, i]));
const ROOM_PX = 512;

function placeholder(r, g, b) {
  const data = new Uint8Array(LAYERS.length * 4);
  for (let i = 0; i < LAYERS.length; i++) data.set([r, g, b, 255], i * 4);
  const t = new THREE.DataArrayTexture(data, 1, 1, LAYERS.length);
  t.needsUpdate = true;
  return t;
}

/** Pictures → one block of texels, off the main thread: this takes long enough to be felt. */
async function unpack({ files, depth, size, count, two }) { // runs inside a worker
  const canvas = new OffscreenCanvas(size, size), c = canvas.getContext('2d', { willReadFrequently: true });
  c.setTransform(1, 0, 0, -1, 0, size); // v runs upward
  c.imageSmoothingQuality = 'high';
  const open = async (url) => createImageBitmap(await (await fetch(url)).blob());
  const images = await Promise.all(files.map(open)), z = depth && await open(depth), n = two ? 2 : 4;
  const data = new Uint8Array(size * size * n * count);
  // One picture per layer, or all of them stacked in one column.
  const layer = (from, i) => { const e = from.width; c.drawImage(from, 0, files.length === 1 ? i * e : 0, e, e, 0, 0, size, size); return c.getImageData(0, 0, size, size).data; };
  for (let i = 0; i < count; i++) {
    const at = i * size * size * n, px = layer(images[files.length === 1 ? 0 : i], i);
    if (two) for (let k = 0, j = at; k < px.length; k += 4) { data[j++] = px[k]; data[j++] = px[k + 1]; }
    else data.set(px, at);
    if (z) { const a = layer(z, i); for (let k = 0; k < a.length; k += 4) data[at + k + 3] = a[k]; }
  }
  return data;
}
let worker = null;
const waiting = [];
function texels(job) {
  const at = (f) => new URL(`./textures/${f}`, import.meta.url).href, order = { ...job, files: job.files.map(at), depth: job.depth && at(job.depth) };
  if (!worker) {
    const code = `${unpack}\nlet last = Promise.resolve();\nonmessage = ({ data }) => { last = last.then(() => unpack(data)).then((t) => postMessage(t, [t.buffer]), () => postMessage(null)); };`;
    worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    worker.onmessage = ({ data }) => { waiting.shift()(data); if (!waiting.length) { worker.terminate(); worker = null; } };
  }
  return new Promise((done) => { waiting.push(done); worker.postMessage(order); });
}

async function loadArray(uniform, job, { srgb = false, repeat = true } = {}) {
  const data = await texels(job);
  if (!data) return; // the plain colours stay
  const t = new THREE.DataArrayTexture(data, job.size, job.size, job.count);
  if (job.two) t.format = THREE.RGFormat;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = quality.detail < 1 ? 4 : 8; }
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.onUpdate = () => { t.image.data = null; }; // the graphics card has it now
  t.needsUpdate = true;
  uniform.value?.dispose();
  uniform.value = t;
}

let sharp = 0; // detail the pictures were loaded for
function loadPictures() {
  const k = quality.detail < 1 ? 0.5 : 1;
  if (k <= sharp) return;
  sharp = k;
  const files = (end) => LAYERS.map(([n]) => `bldg_${n}${end}.jpg`), count = LAYERS.length;
  loadArray(uniforms.uMasonry, { files: files(''), size: 1024 * k, count }, { srgb: true });
  loadArray(uniforms.uMasonryN, { files: files('_n'), size: 512 * k, count, two: true });
  loadArray(uniforms.uRooms, { files: ['bldg_rooms.webp'], depth: 'bldg_rooms_z.webp', size: ROOM_PX * k, count: ROOMS.length }, { srgb: true, repeat: false });
  uniforms.uRoomLod.value = Math.log2(k);
}

const SURFACES = `
  precision highp sampler2DArray;
  uniform sampler2DArray uMasonry, uMasonryN, uRooms;
  uniform float uNight, uGlare, uSnow, uRoomLod, uEffects, uCoarse;
  const float ROOM_DEEP[${ROOMS.length}] = float[${ROOMS.length}](${ROOMS.map(([, d]) => d.toFixed(3)).join(',')});
  const float LAYER_SIZE[9] = float[9](${LAYERS.map(([, s]) => s.toFixed(2)).join(',')});
  float bHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float bNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(bHash(i), bHash(i + vec2(1, 0)), f.x), mix(bHash(i + vec2(0, 1)), bHash(i + vec2(1, 1)), f.x), f.y);
  }
  // Colour ratio of a photographed material; n is its tangent-space normal.
  vec3 bSurface(float code, vec2 uv, vec2 dx, vec2 dy, vec3 tint, out vec3 n) {
    n = vec3(0, 0, 1);
    #ifdef COARSE
    if (code > 8.5) return vec3(1.0);
    float ruddy = clamp((tint.r / max(tint.b, 0.01) - 1.4) * 1.2, 0.0, 1.0) * 0.4;
    vec3 mean = code > 0.5 && code < 1.5 ? mix(vec3(1.0), mix(vec3(0.94), vec3(0.989, 0.963, 0.822), ruddy), 0.72) : vec3(0.968);
    return mean * (0.9 + 0.2 * bNoise(uv * 0.21 + code * 7.0));
    #else
    if (code > 20.5) return vec3(1.0);
    if (code > 18.5) {
      vec2 w = abs(dx) + abs(dy) + 1e-4;
      if (code > 19.5) { // corrugated sheet
        float seen = 1.0 - smoothstep(0.02, 0.07, w.x), a = uv.x * 48.3;
        n = normalize(vec3(0.75 * sin(a) * seen, 0, 1));
        return vec3((0.93 + 0.1 * bNoise(uv * vec2(0.8, 0.3))) * (1.0 - 0.16 * seen * (0.5 + 0.5 * cos(a))));
      }
      vec2 size = vec2(1.22, 0.76), g = uv / size, id = floor(g), e = min(fract(g), 1.0 - fract(g)) * size;
      vec2 j = clamp((0.007 - e) / w + 0.5, 0.0, 1.0) * min(vec2(1.0), 0.014 / w);
      return vec3((0.95 + 0.08 * bHash(id + 3.0)) * (0.95 + 0.08 * bNoise(uv * vec2(1.4, 0.4)))) * (1.0 - 0.6 * max(j.x, j.y));
    }
    if (code > 8.5) return vec3(0.96 + 0.08 * bNoise(uv * 1.7));
    int layer = int(code + 0.5);
    float s = 1.0 / LAYER_SIZE[layer];
    vec3 c;
    if (max(abs(dx.x) + abs(dy.x), abs(dx.y) + abs(dy.y)) > uCoarse) { // from the air or far away only their average is left
      c = layer == 1 ? vec3(0.989, 0.963, 0.822) : vec3(0.97, 0.968, 0.964);
    } else {
      c = textureGrad(uMasonry, vec3(uv * s, layer), dx * s, dy * s).rgb / 0.22;
      if (uEffects > 0.0) n.xy = textureGrad(uMasonryN, vec3(uv * s, layer), dx * s, dy * s).xy * 2.0 - 1.0;
      n.z = sqrt(max(0.0, 1.0 - dot(n.xy, n.xy)));
    }
    // The photographs of brick are red; on buff or grey walls keep only their light and dark.
    float red = clamp((tint.r / max(tint.b, 0.01) - 1.4) * 1.2, 0.0, 1.0);
    c = mix(vec3(dot(c, vec3(0.4, 0.4, 0.2))), c, red * 0.4);
    if (code < 1.5) c = mix(vec3(1.0), c, 0.72);
    // Large, faint variation hides the repeat.
    return c * (0.9 + 0.2 * bNoise(uv * 0.21 + code * 7.0));
    #endif
  }
  float bRoughness(float code) {
    return code > 18.5 ? (code > 19.5 ? 0.45 : 0.62) : code < 8.5 ? 0.9 : code < 9.5 ? 0.82 : code < 10.5 ? 0.42 : code < 11.5 ? 0.06 : code < 12.5 ? 0.6 : code < 13.5 ? 0.5
      : code < 14.5 ? 0.24 : code < 16.5 ? 0.85 : code < 17.5 ? 0.45 : 0.34;
  }
  float bMetal(float code) { return code > 18.5 ? (code > 19.5 ? 0.5 : 0.0) : code > 9.5 && code < 10.5 ? 0.55 : (code > 13.5 && code < 14.5) || code > 17.5 ? 0.92 : code > 16.5 ? 0.3 : 0.0; }
  // Room behind a window. p is where the view ray enters the opening (0-1 across the room's front),
  // r its direction in room units. Near by, the ray is walked against the stored depth. The depth is
  // read from a blurred level and steep rays are bent inward: a picture taken from one spot has
  // nothing to show behind its furniture, and sharp depth tears it to strips there.
  vec3 bRoom(int layer, vec2 p, vec3 r, float lod, float near) {
    #ifdef COARSE
    return textureLod(uRooms, vec3(0.5, 0.5, layer), 7.0).rgb;
    #else
    float deep = ROOM_DEEP[layer];
    r.xy /= 1.0 + 0.4 * length(r.xy / r.z);
    vec2 far = (step(vec2(0.0), r.xy) - p) / (sign(r.xy) * max(abs(r.xy), 1e-4));
    float t = min(1.0 / r.z, min(far.x, far.y));
    if (near > 0.5) {
      float was = 0.0;
      for (int i = 1; i <= 16; i++) {
        float k = t * float(i) / 16.0, z = r.z * k;
        if (z > textureLod(uRooms, vec3((p + r.xy * k - 0.5) / (1.0 + deep * z) + 0.5, layer), 5.5 + uRoomLod).a) {
          for (int j = 0; j < 5; j++) {
            float m = (was + k) * 0.5; z = r.z * m;
            if (z > textureLod(uRooms, vec3((p + r.xy * m - 0.5) / (1.0 + deep * z) + 0.5, layer), 5.5 + uRoomLod).a) k = m; else was = m;
          }
          t = k;
          break;
        }
        was = k;
      }
    }
    float z = r.z * t;
    return textureLod(uRooms, vec3(clamp((p + r.xy * t - 0.5) / (1.0 + deep * z) + 0.5, 0.004, 0.996), layer), max(0.0, lod + uRoomLod - log2(1.0 + deep * z))).rgb;
    #endif
  }
  // What stands across the street: the environment map only knows the sky and a flat horizon, so
  // panes would all show the same gradient. Returns coverage in a and colour in rgb.
  vec4 bAcross(vec3 r, vec2 at) {
    if (uEffects <= 0.0) return vec4(0.28, 0.25, 0.19, smoothstep(0.32, 0.12, r.y));
    float az = atan(r.x, r.z) * 5.0 + dot(at, vec2(0.11, 0.07)), id = floor(az), h = bHash(vec2(id, 4.0));
    float roof = 0.1 + 0.34 * h * h, crown = 0.06 + 0.3 * bNoise(vec2(az * 1.3 + 40.0, 2.0)) + 0.05 * bNoise(vec2(az * 9.0, r.y * 30.0));
    float house = smoothstep(roof + 0.012, roof - 0.012, r.y), tree = smoothstep(crown + 0.03, crown - 0.03, r.y) * step(0.42, bHash(vec2(floor(az * 0.6), 9.0)));
    vec3 wall = mix(vec3(0.42, 0.27, 0.21), vec3(0.5, 0.47, 0.41), bHash(vec2(id, 7.0)));
    vec2 w = abs(fract(vec2(az * 5.0, r.y * 15.0)) - 0.5);
    wall *= 1.0 - 0.6 * step(w.x, 0.24) * step(w.y, 0.28);
    vec3 c = mix(wall, vec3(0.11, 0.16, 0.06) * (0.6 + 0.9 * bNoise(vec2(az * 14.0, r.y * 45.0))), tree);
    c = mix(c, vec3(0.3, 0.3, 0.29), smoothstep(0.01, -0.03, r.y));
    return vec4(c, max(max(house, tree), smoothstep(0.03, 0.0, r.y)));
  }
  // Daylight mirrored by glass, for scenes without an environment map.
  vec3 bSky(vec3 r, float day) {
    vec3 sky = mix(vec3(0.62, 0.72, 0.84), vec3(0.2, 0.36, 0.62), sqrt(clamp(r.y, 0.0, 1.0)));
    sky += 0.25 * smoothstep(0.5, 0.75, bNoise(r.xz / max(r.y + 0.25, 0.1) * 2.0));
    vec3 land = vec3(0.10, 0.11, 0.09);
    return mix(land, sky, smoothstep(-0.02, 0.1, r.y + 0.08 * bNoise(vec2(atan(r.x, r.z) * 9.0, 1.0)) - 0.06)) * day;
  }`;

// Lets the façade hide the sun from surfaces inside a reveal.
// Read at compile time, because the scene replaces this chunk with its own shadow code.
const lights = () => THREE.ShaderChunk.lights_fragment_begin.replace(
  /(getDirectionalLightInfo\([^;]*;)/, '$1\n\t\tdirectLight.color *= bSun;');
const GLASS_SPECULAR = `#include <lights_physical_fragment>
  material.specularColor = mix(material.specularColor, vec3(0.13 + 0.17 * bMirror), bGlass);`;
const GLASS_SKY = `#include <emissivemap_fragment>
  #ifndef USE_ENVMAP
  if (bGlass > 0.0) {
    vec3 rv = isOrthographic ? vec3(0, 0, -1) : -normalize(vViewPosition);
    vec3 rw = inverseTransformDirection(reflect(rv, normal), viewMatrix);
    float fr = 0.12 + 0.88 * pow(1.0 - clamp(dot(normal, -rv), 0.0, 1.0), 5.0);
    totalEmissiveRadiance += bGlass * fr * bSky(rw, uGlare * (1.0 - 0.97 * uNight));
  }
  #endif
  totalEmissiveRadiance += bGlow;`;

// Swap part of the mirrored sky for the other side of the street, as bright as the sky makes it.
const ACROSS = (at) => `#include <lights_fragment_maps>
  #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && ! defined( COARSE )
  if (bGlass > 0.0 && !isOrthographic) {
    vec4 across = bAcross(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), ${at});
    float sky = max(dot(iblIrradiance, vec3(0.2, 0.7, 0.1)) * 0.32, 0.0);
    radiance = mix(radiance, across.rgb * sky * 1.5, across.a * bGlass);
  }
  #endif`;

/** coarse: for the map, where a pixel is half a metre or more: no photographs, relief, rooms or weathering. */
export function createWallMaterial({ coarse = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  if (coarse) mat.defines.COARSE = '';
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = `
      attribute vec2 aWall; attribute vec4 aCell; attribute vec4 aGround; attribute float aRow;
      uniform highp sampler2D uStyles;
      varying vec2 vWall;
      flat varying vec4 fCell, fGround;
      flat varying vec4 fOpen, fPane, fTrim, fPanel, fFinish, fWallC, fTrimC, fGlassC, fSpanC, fFrameC;
      ${s.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
      vWall = aWall; fCell = aCell; fGround = aGround;
      int row = int(aRow + 0.5);
      fOpen = texelFetch(uStyles, ivec2(0, row), 0); fPane = texelFetch(uStyles, ivec2(1, row), 0);
      fTrim = texelFetch(uStyles, ivec2(2, row), 0); fPanel = texelFetch(uStyles, ivec2(3, row), 0);
      fFinish = texelFetch(uStyles, ivec2(4, row), 0); fWallC = texelFetch(uStyles, ivec2(5, row), 0);
      fTrimC = texelFetch(uStyles, ivec2(6, row), 0); fGlassC = texelFetch(uStyles, ivec2(7, row), 0);
      fSpanC = texelFetch(uStyles, ivec2(8, row), 0); fFrameC = texelFetch(uStyles, ivec2(9, row), 0);`);
    s.fragmentShader = `
      varying vec2 vWall;
      flat varying vec4 fCell, fGround;
      flat varying vec4 fOpen, fPane, fTrim, fPanel, fFinish, fWallC, fTrimC, fGlassC, fSpanC, fFrameC;
      ${SURFACES}
      float bBox(float x, float a, float b, float w) { return clamp((min(x + w * 0.5, b) - max(x - w * 0.5, a)) / w, 0.0, 1.0); }
      // Signed distance to the opening: x from its centre, y from the storey's floor.
      vec3 bEdges(vec2 p, vec4 o, float arch) {
        float top = p.y - o.z;
        if (arch > 0.5) {
          float r = o.x * arch, yc = o.z - r;
          if (p.y > yc) top = length(vec2(p.x, p.y - yc)) - r;
        }
        return vec3(abs(p.x) - o.x, o.y - p.y, top);
      }
      float bDist(vec2 p, vec4 o, float arch) { vec3 e = bEdges(p, o, arch); return max(e.x, max(e.y, e.z)); }
      ${s.fragmentShader}`
      .replace('#include <map_fragment>', `
      float bGlass = 0.0, bMirror = 0.0, bSun = 1.0, bRough = 0.9, bMet = 0.0;
      vec3 bGlow = vec3(0.0), bNormal;
      {
        vec3 N = normalize(vNormal), B = normalize((viewMatrix * vec4(0, 1, 0, 0)).xyz), T = cross(N, B);
        vec3 R = isOrthographic ? vec3(0, 0, -1) : -normalize(vViewPosition);
        vec3 r = vec3(dot(R, T), dot(R, B), max(-dot(R, N), 0.06)); // z runs into the wall
        vec2 k = clamp(r.xy / r.z, -5.0, 5.0);
        vec3 L = vec3(0, 1, 1);
        #if NUM_DIR_LIGHTS > 0
          L = vec3(dot(directionalLights[0].direction, T), dot(directionalLights[0].direction, B), dot(directionalLights[0].direction, N));
        #endif
        vec2 sunK = L.xy / max(L.z, 0.08);
        vec2 dx = dFdx(vWall), dy = dFdy(vWall);
        vec2 fw = vec2(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y))) + 1e-4;
        float aa = max(fw.x, fw.y);
        float bay = fCell.x, storey = fCell.y, seed = fGround.w;
        vec2 P = vWall;
        float bi = floor(P.x / bay), cx = P.x - (bi + 0.5) * bay;
        float ground = fGround.x + fGround.y * (bi + 0.5) * bay;

        vec3 tn, tint = fWallC.rgb;
        float code = fWallC.a, shadeK = 1.0, trimK = 0.0;
        // Panel between piers, set back over the whole height of this zone.
        float panel = 0.0;
        if (fPanel.y > 0.0) {
          float w = min(fPanel.x, bay * 0.5 - 0.02), top = fCell.w - 0.12;
          panel = bBox(cx, -w, w, fw.x) * bBox(P.y, fCell.z - 9.0, top, fw.y);
          if (panel > 0.0) {
            vec2 q = vec2(cx, P.y) + k * fPanel.y;
            float side = clamp(0.5 + (abs(q.x) - w) / fw.x, 0.0, 1.0), head = clamp(0.5 + (q.y - top) / fw.y, 0.0, 1.0);
            vec2 e = vec2(q.x, q.y) + sunK * fPanel.y;
            float lit = clamp(0.5 - max(abs(e.x) - w, e.y - top) / 0.04, 0.0, 1.0);
            float back = 1.0 - max(side, head);
            bSun = mix(1.0, mix(side > 0.5 ? 1.0 : 0.0, lit, back), panel);
            shadeK = mix(1.0, mix(0.72, 0.82 + 0.18 * smoothstep(0.0, 0.35, w - abs(q.x)), back), panel);
            if (side > 0.5) N = normalize(mix(N, -T * sign(q.x), panel));
            cx = mix(cx, clamp(q.x, -w, w), step(0.5, panel)); P.y = mix(P.y, min(q.y, top), step(0.5, panel));
          }
        }
        float si = floor(P.y / storey), cy = P.y - si * storey;
        vec4 o = fOpen;
        bool wide = o.x > 40.0; if (!wide) o.x = min(o.x, bay * 0.5 - 0.26);
        bool tall = o.y <= 0.001 && o.z >= storey - 0.001;
        // No half-buried windows; doorways and shopfronts only need head room.
        bool open = o.x > 0.0 && si * storey + (o.y < 0.5 ? o.z - 1.9 : o.y - 0.2) > ground && (tall || (si * storey + o.z < fCell.w + 0.05 && si * storey + o.y > fCell.z - 0.05));
        vec2 p = vec2(cx, cy);
        vec4 hole = vec4(wide ? 1e3 : o.x, tall ? -1e3 : o.y, tall ? 1e3 : o.z, o.w);
        float arch = fTrim.x, d = bDist(p, hole, arch);

        if (panel > 0.5 && fSpanC.a >= 0.0) { tint = fSpanC.rgb; code = fSpanC.a; }
        if (open) {
          // Stone dressings: sill, lintel or arch ring, and jambs.
          vec3 e = bEdges(p, hole, arch);
          float sur = fTrim.w, reach = max(sur, 0.09);
          float jamb = sur * (1.0 - step(sur, max(e.x, max(e.y, e.z)))) > 0.0 ? 1.0 : 0.0;
          float lintel = arch > 0.5 ? step(e.z, fTrim.z) * step(0.0, e.z) * step(e.x, fTrim.z) * step(e.y, 0.0)
            : bBox(cy, o.z, o.z + fTrim.z, fw.y) * bBox(abs(cx), -1.0, wide ? 1e3 : o.x + reach, fw.x);
          float sill = bBox(cy, o.y - fTrim.y, o.y, fw.y) * bBox(abs(cx), -1.0, wide ? 1e3 : o.x + reach, fw.x);
          trimK = max(jamb, max(lintel, sill));
          // Sills project a little: dark line below, rain marks beneath their ends.
          float under = o.y - fTrim.y - cy, inX = step(abs(cx), wide ? 1e3 : o.x + reach);
          if (fTrim.y > 0.0) {
            shadeK *= 1.0 - 0.45 * inX * step(0.0, under) * (1.0 - smoothstep(0.0, 0.09, under)) * (1.0 - trimK);
            shadeK *= 1.0 - 0.14 * inX * step(0.0, under) * exp(-max(under, 0.0) * 1.8) * bNoise(vec2(vWall.x * 9.0, si));
          }
          if (trimK > 0.5) { tint = fTrimC.rgb; code = fTrimC.a; }
        }
        vec2 tuv = vec2(-vWall.x, vWall.y), tdx = vec2(-dx.x, dx.y), tdy = vec2(-dy.x, dy.y);
        vec3 col = tint;
        bNormal = N; bMet = bMetal(code);
        float ins = open ? clamp(0.5 - max(d / aa, -1e3), 0.0, 1.0) : 0.0;
        if (wide && !tall) ins *= bBox(vWall.x, 0.35, fGround.z - 0.35, fw.x); // ribbons stop short of the corners
        float farK = smoothstep(0.25, 0.8, max(fw.x / bay, fw.y / storey));
        if (ins < 1.0 && farK < 1.0 || o.x <= 0.0) { // some wall shows
          col = tint * bSurface(code, tuv, tdx, tdy, tint, tn);
          if (code < 4.5 && trimK < 0.5) { // each building has its own batch of brick; rain and soot mark every wall
            float bh = bHash(vec2(seed, 3.7)), under = max(fCell.w - vWall.y, 0.0), wx = vWall.x + seed * 3.1;
            col *= 1.0 + vec3(0.13, 0.09, 0.05) * (bh - 0.5) + 0.12 * (bHash(vec2(seed, 8.1)) - 0.5);
            
            #ifdef COARSE
            float run = 0.17;
            #else
            float run = aa > uCoarse ? 0.17 : smoothstep(0.15, 0.75, bNoise(vec2(wx * 3.7, vWall.y * 0.13)) * bNoise(vec2(wx * 0.21, vWall.y * 0.3 + 5.0)));
            #endif
            col *= 1.0 - (0.26 * exp(-under * 0.5) + 0.05) * run;
            col *= 0.9 + 0.2 * bNoise(vec2(wx * 0.13, vWall.y * 0.19));
            float bloom = smoothstep(0.55, 0.85, bNoise(vec2(wx * 0.33, vWall.y * 0.4 + 9.0)));
            col = mix(col, vec3(dot(col, vec3(0.45, 0.4, 0.15))) * 1.22, 0.2 * bloom);
            if (fOpen.x <= 0.0 && fCell.w - fCell.z > 2.0 && fGround.z > 9.0) { // blank walls: movement joints and header courses
              float n = max(1.0, floor(fGround.z / 7.5)), jx = abs(fract(vWall.x * n / fGround.z + 0.5) - 0.5) * fGround.z / n;
              col *= 1.0 - 0.6 * clamp((0.011 - jx) / fw.x + 0.5, 0.0, 1.0) * min(1.0, 0.022 / fw.x);
              if (code < 1.5) col *= 1.0 - 0.13 * bBox(mod(vWall.y, 2.03), 0.0, 0.2, fw.y);
            }
          }
          // Splashed soil at the foot of the wall and soot under the eaves.
          shadeK *= 1.0 - 0.22 * exp(-max(0.0, vWall.y - fGround.x - fGround.y * vWall.x) * 1.6);
          bRough = bRoughness(code); bMet = bMetal(code);
          bNormal = normalize(-T * tn.x + B * tn.y + N * max(tn.z, 0.2));
          col *= shadeK;
        }
        if (ins > 0.0 && farK < 1.0) {
          vec2 q = p + k * o.w;
          vec3 e = bEdges(q, hole, arch);
          float D = max(e.x, max(e.y, e.z));
          float reveal = clamp(0.5 + D / aa, 0.0, 1.0);
          vec3 c2, n2 = N; float rough2 = 0.9, gl = 0.0, sun2; vec3 glow = vec3(0.0);
          // Sun entering the opening, measured at the glass and part way along the reveals.
          float litBack = clamp(0.5 - bDist(q + sunK * o.w, hole, arch) / 0.035, 0.0, 1.0);
          vec3 rc = vec3(0.0); float sunR = 0.0;
          if (reveal > 0.0) {
            bool isSill = e.y > max(e.x, e.z);
            vec3 stone = isSill || fTrim.w > 0.0 ? fTrimC.rgb : fWallC.rgb;
            vec3 rn; rc = stone * bSurface(isSill || fTrim.w > 0.0 ? fTrimC.a : fWallC.a, tuv * 1.03, tdx, tdy, stone, rn);
            vec3 faceN = isSill ? B : e.x > e.z ? -T * sign(q.x) : -B;
            float s = isSill ? 1.0 : 0.6;
            sunR = isSill ? step(bDist(p + (k + sunK) * o.w * 0.5, hole, arch), 0.0) : e.x > e.z ? step(0.0, -sign(q.x) * L.x) : 0.0;
            rc *= isSill ? 0.95 : e.x > e.z ? 0.7 : 0.5;
            n2 = normalize(mix(N, faceN, reveal));
          }
          // Frame and glazing bars.
          float W = wide ? bay : o.x * 2.0, H = tall ? storey : o.z - o.y;
          vec2 g = vec2(q.x + W * 0.5, q.y - (tall ? 0.0 : o.y));
          float cols = max(1.0, abs(fPane.y)), rows = max(1.0, fPane.z), bar = fPane.w;
          vec2 cell = vec2(W / cols, H / rows);
          vec2 m = abs(fract(g / cell + 0.5) - 0.5) * cell;
          float bars = cols > 1.0 || wide ? clamp((bar * 0.5 - m.x) / fw.x + 0.5, 0.0, 1.0) * min(1.0, bar / fw.x) : 0.0;
          if (rows > 1.0 || tall) bars = max(bars, clamp((bar * 0.5 - m.y) / fw.y + 0.5, 0.0, 1.0) * min(1.0, bar / fw.y));
          float frame = clamp(0.5 + (D + fPane.x) / aa, 0.0, 1.0) * min(1.0, 2.0 * fPane.x / aa);
          if (fFinish.z > 0.0) frame = max(frame, clamp((fFinish.z * 0.5 - abs(q.x)) / fw.x + 0.5, 0.0, 1.0)); // pier between paired sashes
          frame = max(frame, bars);
          vec3 fc = fFrameC.rgb * (0.92 + 0.12 * bNoise(tuv * 6.0));

          // Glass, blind, curtains and room. Narrow bays share a room.
          float share = max(1.0, ceil(2.9 / bay)), first = floor(bi / share);
          vec2 room = vec2(bi, si), suite = vec2(first, si);
          float h1 = bHash(suite + seed * 1.7), h2 = bHash(room * 1.3 + seed + 5.1), h3 = bHash(room * 0.7 + seed + 9.4), h4 = bHash(suite * 1.9 + seed + 2.3);
          vec2 w = q + k * 0.05;
          vec3 inside = vec3(0.0);
          float dayK = 0.0, isLit = step(1.0 - fFinish.w, h1);
          // Close to the glass, or along it, one sees the street in it and only a dim blur behind.
          bMirror = isOrthographic ? 0.0 : max(smoothstep(6.5, 2.5, length(vViewPosition)), smoothstep(0.85, 0.4, r.z));
          float drop = h2 < fPanel.w ? (tall ? storey - 0.3 : o.z) - H * (0.12 + 0.86 * h3 * h3) : 1e3;
          if (h2 < fPanel.w && cols > 1.0) drop -= H * 0.3 * bHash(vec2(floor(g.x / cell.x), h3 * 50.0)) * step(0.5, h4); // each pane its own blind
          if (fPanel.w > 0.99) drop = -1.0; // papered over
          float blind = clamp(0.5 + (w.y - drop) / aa, 0.0, 1.0);
          vec3 cloth = mix(vec3(0.5, 0.48, 0.43), h4 > 0.6 ? vec3(0.32, 0.33, 0.35) : vec3(0.52, 0.45, 0.34), step(0.62, h1));
          cloth *= 0.8 + 0.2 * smoothstep(0.2, 0.6, abs(fract(w.y / 0.05) - 0.5) * 2.0);
          if (h4 < fPanel.z && blind < 0.5) { // curtains drawn to the sides, some almost closed
            float closed = h3 > 0.85 ? 0.46 : 0.1 + 0.16 * h3, edge = W * 0.5 - abs(w.x) - W * closed + 0.02 * sin(w.y * 3.0 + h2 * 9.0);
            blind = clamp(0.5 - edge / aa, 0.0, 1.0);
            cloth = mix(vec3(0.55, 0.53, 0.48), h2 > 0.5 ? vec3(0.16, 0.2, 0.27) : vec3(0.42, 0.33, 0.24), step(0.45, h3)) * (0.72 + 0.28 * sin(w.x * 62.0 + 2.0 * sin(w.x * 17.0 + h1 * 9.0)));
          }
          bool sheer = fFrameC.a > 0.5; // tinted curtain wall: no room behind
          if (sheer) { bMirror = 1.0; inside = vec3(0.1, 0.13, 0.15) * (0.8 + 0.4 * h2); dayK = 0.6; }
          else if (blind < 1.0 && frame < 1.0 && reveal < 1.0) {
            float rw = bay * share, rh = max(storey - 0.2, 2.2), count = max(fFinish.y, 1.0);
            int layer = int(fFinish.x + floor(h4 * count * 0.999));
            vec3 ray = vec3(r.x / rw, r.y / rh, r.z / (ROOM_DEEP[layer] * max(rw, 3.4)));
            vec2 from = clamp(vec2((w.x + (bi - first * share - (share - 1.0) * 0.5) * bay) / rw + 0.5, w.y / rh), 0.002, 0.998);
            if (count > 1.5 && h3 > 0.5) { from.x = 1.0 - from.x; ray.x = -ray.x; }
            inside = bRoom(layer, from, ray, log2(max(fw.x / rw, fw.y / rh) * ${ROOM_PX}.0 + 1e-6) + 2.6 * bMirror, step(aa, 0.022) * step(0.75, uEffects));
            inside *= mix(vec3(1.0), vec3(0.9 + 0.25 * h2, 0.95, 1.15 - 0.3 * h2), 0.6);
            dayK = (count < 1.5 ? 1.15 : 0.45 + 0.55 * h2 + 0.5 * isLit) * (1.0 - 0.62 * bMirror);
          }
          // Lamps from 2700 to 4000 K, now and then a cooler office; some rooms only have a reading light on.
          float tone = bHash(suite * 2.7 + seed + 6.6), level = bHash(suite * 3.3 + seed + 1.2);
          vec3 warm = mix(vec3(1.0, 0.5, 0.19), vec3(1.0, 0.74, 0.47), tone);
          if (fFinish.x > 11.5 && tone > 0.8) warm = vec3(0.86, 0.9, 0.92);
          level = fFinish.y < 1.5 ? 0.38 + 0.26 * level : 0.12 + 0.88 * level * level;
          float lamp = uNight * isLit * level;
          if (sheer) inside = mix(inside, vec3(0.16), uNight);
          glow = (inside * mix(warm, vec3(1.0), 0.6 * (1.0 - uNight)) * (lamp * 0.27 + (1.0 - uNight) * dayK * 0.24)) * (1.0 - blind) + cloth * warm * blind * lamp * 0.2;
          vec3 pane = mix(inside * 0.03, cloth * 0.8, blind) * fGlassC.rgb;
          // Sealed panes bow and never sit quite in line, so each mirrors its own bit of street.
          vec2 pid = floor(g / cell), pc = fract(g / cell) - 0.5;
          float b1 = bHash(pid + room * 3.1 + seed) - 0.5, b2 = bHash(pid * 1.7 + room * 2.3 + seed + 4.0) - 0.5;
          vec3 gn = normalize(N + (1.0 - 0.75 * fFrameC.a) * (T * (b1 * 0.035 + pc.x * (0.02 + 0.05 * b2)) + B * (b2 * 0.03 + pc.y * (0.015 + 0.05 * b1))
            + (aa > uCoarse ? vec3(0.0) : T * bNoise(w * 1.3 + room) + B * bNoise(w * 1.1 + room + 9.0) - 0.5 * (T + B)) * 0.02));

          c2 = mix(pane, fc, frame);
          gl = (1.0 - frame) * fGlassC.a;
          glow *= 1.0 - frame;
          c2 = mix(c2, rc, reveal); gl *= 1.0 - reveal; glow *= 1.0 - reveal;
          if (reveal < 0.5) n2 = normalize(mix(gn, N, frame));
          rough2 = mix(mix(0.05, 0.5, frame), 0.9, reveal);
          sun2 = mix(litBack, sunR, reveal);
          float ao = mix(0.75 + 0.25 * smoothstep(0.0, 0.3, -D), 1.0, reveal);
          c2 *= ao;
          // Seen from far away an opening is just darker glass.
          col = mix(col, c2, ins); bGlass = gl * ins; bGlow = glow * ins;
          bNormal = normalize(mix(bNormal, n2, ins));
          bRough = mix(bRough, rough2, ins); bMet *= 1.0 - ins;
          bSun *= mix(1.0, sun2, ins);
        }
        if (farK > 0.0 && o.x > 0.0) {
          float area = clamp((wide ? 1.0 : 2.0 * o.x / bay) * (tall ? 1.0 : (o.z - o.y) / storey), 0.0, 1.0) * 0.8;
          col = mix(col, mix(fWallC.rgb, fGlassC.rgb * 0.1, area), farK);
          bGlass = mix(bGlass, area * fGlassC.a, farK); bNormal = normalize(mix(bNormal, N, farK));
          bGlow = mix(bGlow, uNight * area * fFinish.w * vec3(0.085, 0.048, 0.02), farK);
          bRough = mix(bRough, 0.6, farK); bSun = mix(bSun, 0.85, farK);
        }
        diffuseColor.rgb = col;
      }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = bRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = bMet;')
      .replace('#include <normal_fragment_maps>', 'normal = bNormal;')
      .replace('#include <lights_physical_fragment>', GLASS_SPECULAR)
      .replace('#include <lights_fragment_begin>', lights())
      .replace('#include <lights_fragment_maps>', ACROSS('vec2(vWall.x, fGround.w * 3.0)'))
      .replace('#include <emissivemap_fragment>', GLASS_SKY);
  };
  return mat;
}

/** Roofs, mouldings, steps, doors and landmark sculpture. Colour alpha carries the MAT code. */
export function createSolidMaterial({ coarse = false, bars = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
  if (coarse) mat.defines.COARSE = '';
  if (bars) mat.defines.BARS = ''; // on their own, because a shader that discards cannot skip hidden pixels
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = `attribute vec4 aColor; varying vec3 vCol; flat varying float fCode, fDark; varying vec3 vPos; varying vec3 vN;\n${s.vertexShader}`
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      vCol = pow(aColor.rgb, vec3(2.2)); fCode = floor(aColor.a * 255.0 + 0.5); fDark = step(21.5, fCode); if (fDark > 0.5) fCode = 11.0; vPos = (modelMatrix * vec4(position, 1.0)).xyz; vN = normal;`);
    s.fragmentShader = `varying vec3 vCol; flat varying float fCode, fDark; varying vec3 vPos; varying vec3 vN;\n${SURFACES}\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
      float bGlass = 0.0, bMirror = 0.0, bSun = 1.0;
      vec3 bGlow = vec3(0.0), bN = normalize(vN), bTn, bTilt = vec3(0.0);
      vec3 bT = abs(bN.y) > 0.96 ? vec3(1, 0, 0) : normalize(vec3(bN.z, 0, -bN.x)), bB = cross(bN, bT);
      vec2 bUv = vec2(dot(vPos, bT), dot(vPos, bB));
      #ifdef BARS
      { // one quad stands for a whole row of bars
        float w = fwidth(bUv.x) / 0.13;
        if (w < 0.7 ? fract(bUv.x / 0.13) > 0.17 + 0.3 * w : bHash(gl_FragCoord.xy) > 0.36) discard;
      }
      #endif
      vec3 bCol = vCol * bSurface(fCode, bUv, dFdx(bUv), dFdy(bUv), vCol, bTn);
      if (fCode > 10.5 && fCode < 11.5) {
        bGlass = 1.0;
        bGlow = uNight * (1.0 - fDark) * vec3(0.07, 0.04, 0.017) * step(0.5, bHash(floor(bUv / 3.0)));
      }
      #ifndef COARSE
      else if (fCode > 11.5 && fCode < 12.5) {
        bCol *= 0.8 + 0.4 * bNoise(bUv * vec2(60.0, 3.0));
      } else if (fCode > 14.5 && fCode < 15.5) {
        bGlow = vCol * (0.25 + 1.2 * uNight);
      } else if (fCode > 17.5 && fCode < 18.5) { // Weisman's hand-fixed steel sheets, each lying at its own slight angle
        vec2 g = bUv / vec2(2.3, 0.95); g.x += 0.5 * mod(floor(g.y), 2.0);
        vec2 id = floor(g), e = min(fract(g), 1.0 - fract(g)) * vec2(2.3, 0.95);
        float w = max(fwidth(bUv.x), fwidth(bUv.y)) + 1e-4, seen = 1.0 - smoothstep(0.1, 0.5, w);
        bCol *= 1.0 - 0.5 * seen * clamp((0.012 - min(e.x, e.y)) / w + 0.5, 0.0, 1.0) * min(1.0, 0.024 / w);
        bCol *= 0.94 + 0.1 * bHash(id);
        vec2 q = fract(g) - 0.5;
        bTilt = bT * ((bHash(id) - 0.5) * 0.07 + q.x * 0.07 + 0.03 * sin(bUv.y * 5.0 + bHash(id) * 6.0)) + bB * ((bHash(id + 7.0) - 0.5) * 0.07 + q.y * 0.05);
        bTilt *= seen;
      } else if (fCode > 16.5 && fCode < 17.5) { // standing-seam metal
        float m = abs(fract(bUv.x / 0.42) - 0.5) * 0.42, w = fwidth(bUv.x);
        bCol *= 1.0 - 0.35 * clamp((0.022 - m) / w + 0.5, 0.0, 1.0) * min(1.0, 0.04 / w);
      }
      #else
      if (fCode > 14.5 && fCode < 15.5) bGlow = vCol * (0.25 + 1.2 * uNight);
      if (fCode > 16.5 && fCode < 17.5) bCol *= 0.97;
      #endif
      bCol = mix(bCol, vec3(0.86, 0.9, 0.95), uSnow * smoothstep(0.35, 0.75, bN.y));
      diffuseColor.rgb = bCol;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(bRoughness(fCode), 0.9, uSnow * step(0.5, bN.y));')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = bMetal(fCode);')
      .replace('#include <normal_fragment_maps>', `
      #ifndef COARSE
      if (fCode < 8.5 || fCode > 19.5) normal = normalize((viewMatrix * vec4(bT * bTn.x + bB * bTn.y + bN * max(bTn.z, 0.2), 0.0)).xyz) * faceDirection;
      else if (fCode > 17.5 && fCode < 18.5) normal = normalize(normal + (viewMatrix * vec4(bTilt, 0.0)).xyz);
      #endif`)
      .replace('#include <lights_physical_fragment>', GLASS_SPECULAR)
      .replace('#include <lights_fragment_begin>', lights())
      .replace('#include <lights_fragment_maps>', ACROSS('vPos.xz'))
      .replace('#include <emissivemap_fragment>', GLASS_SKY);
  };
  return mat;
}

// ------------------------------------------------------------------------------- style table

const TEXELS = 10;
const rows = [], rowIndex = new Map();
const linear = new Map();
const lin = (hex) => {
  if (!linear.has(hex)) linear.set(hex, [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2));
  return linear.get(hex);
};
const known = new WeakMap(); // rows already looked up for these very objects

/** Row number of a façade: `spec` gives the materials, `p` the window pattern. */
export function styleRow(spec, p) {
  let rowsOf = known.get(spec);
  if (!rowsOf) known.set(spec, rowsOf = new Map());
  let i = rowsOf.get(p);
  if (i === undefined) rowsOf.set(p, i = findRow(spec, p));
  return i;
}
function findRow(spec, p) {
  const span = p.span === 'trim' ? spec.trim : p.span === 'wall' || !p.span ? spec.wall : p.span;
  const data = [
    (p.w ?? 0) / 2, p.sill ?? 0.9, (p.sill ?? 0.9) + (p.h ?? 0), p.depth ?? 0.15,
    p.frame ?? 0.07, p.cols ?? 1, p.rows ?? 1, p.bar ?? 0.035,
    p.arch ?? 0, p.sillH ?? 0.1, p.lintel ?? 0, p.jamb ?? 0,
    (p.panel ?? 0) / 2, p.panelDepth ?? 0, p.curtains ?? spec.curtains ?? 0, p.blinds ?? 0.45,
    ...(p.room ?? spec.room ?? [ROOM.office0, 3]), p.pair ?? 0, p.lit ?? 0.3,
    ...lin(p.wall ?? spec.wall), p.mat ?? spec.mat,
    ...lin(spec.trim), spec.trimMat ?? MAT.smooth,
    ...lin(spec.glass ?? '#c3cbc8'), p.unglazed ? 0 : 1,
    ...lin(span), p.span === 'trim' ? spec.trimMat ?? MAT.smooth : p.spanMat ?? (p.span && p.span !== 'wall' ? MAT.paint : spec.mat),
    ...lin(p.frameColor ?? spec.frame ?? '#3a3733'), p.sheer ? 1 : 0
  ];
  const key = data.join();
  let i = rowIndex.get(key);
  if (i === undefined) {
    i = rows.length;
    rows.push(data);
    rowIndex.set(key, i);
  }
  return i;
}

/** Upload the style rows; call once every wall has been built. */
export function finishStyles() {
  const t = new THREE.DataTexture(new Float32Array(rows.flat()), TEXELS, rows.length, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  uniforms.uStyles.value = t;
  uniforms.uMasonry.value = placeholder(129, 129, 129);
  uniforms.uMasonry.value.colorSpace = THREE.SRGBColorSpace;
  uniforms.uMasonryN.value = placeholder(128, 128, 255);
  uniforms.uRooms.value = new THREE.DataArrayTexture(new Uint8Array(4 * ROOMS.length).fill(90), 1, 1, ROOMS.length);
  uniforms.uRooms.value.needsUpdate = true;
  loadPictures();
  onQualityChange(loadPictures); // only ever to larger ones
  const effects = () => { uniforms.uEffects.value = quality.effects; uniforms.uCoarse.value = 0.2 + 0.3 * quality.detail; };
  effects(); onQualityChange(effects);
}

// Window patterns. Sizes are metres: w × h is the opening, `panel` the width of a multi-storey
// recess between piers, `span` the colour of the wall inside it.
export const PATTERN = {
  plain: {},
  // Single double-hung sash.
  sash: { w: 1.25, h: 2.05, sill: 0.85, depth: 0.17, rows: 2, bar: 0.06, sillH: 0.12 },
  punched: { w: 1.9, h: 2.1, sill: 0.85, depth: 0.18, cols: 2, rows: 2, bar: 0.06, sillH: 0.13 },
  // Cass Gilbert's mall: wide triple sashes with a transom, stone sills, brick flat arches.
  triple: { w: 2.7, h: 2.5, sill: 0.8, depth: 0.22, cols: 3, rows: 2, bar: 0.09, sillH: 0.16, lintel: 0.22 },
  // The same windows sunk between giant piers, with stone or metal spandrels.
  giant: { w: 2.35, h: 2.75, sill: 0.75, depth: 0.2, cols: 3, rows: 3, bar: 0.06, sillH: 0.14, panel: 2.9, panelDepth: 0.38, span: 'wall' },
  ribbon: { w: 99, h: 1.65, sill: 0.95, depth: 0.14, cols: 4, bar: 0.06, sillH: 0.1, lintel: 0.08 },
  slots: { w: 7.4, h: 0.62, sill: 1.5, depth: 0.2, cols: 5, bar: 0.05, sillH: 0.03 },
  curtain: { w: 99, h: 99, sill: 0, depth: 0.05, cols: 3, rows: 2, bar: 0.07, blinds: 0.15, sillH: 0, lit: 0.4 },
  // Tinted reflective curtain wall without rooms behind it, for large glass fronts seen from afar.
  sheer: { w: 99, h: 99, sill: 0, depth: 0.05, cols: 3, rows: 2, bar: 0.07, blinds: 0, sillH: 0, lit: 0.4, sheer: 1 },
  // Brutalist: deep vertical slots between piers.
  fins: { w: 0.95, h: 2.7, sill: 0.45, depth: 0.45, sillH: 0, panel: 1.15, panelDepth: 0.35, bar: 0.05 },
  arched: { w: 1.7, h: 2.7, sill: 0.7, depth: 0.3, cols: 2, rows: 2, bar: 0.08, arch: 1, lintel: 0.4, sillH: 0.2 },
  segmental: { w: 1.4, h: 2.4, sill: 0.8, depth: 0.22, rows: 2, bar: 0.06, arch: 1.7, lintel: 0.28, sillH: 0.16 },
  parking: { w: 99, h: 1.7, sill: 1.1, depth: 0.45, cols: 1, bar: 0, frame: 0, blinds: 0, sillH: 0, lit: 0.95, unglazed: 1, room: [ROOM.ramp, 1] },
  storefront: { w: 99, h: 2.55, sill: 0.35, depth: 0.25, cols: 3, bar: 0.06, sillH: 0.08, lintel: 0.35, blinds: 0.1, lit: 0.7, room: [ROOM.lobby, 1] },
  house: { w: 0.95, h: 1.5, sill: 0.85, depth: 0.07, rows: 2, bar: 0.05, jamb: 0.11, sillH: 0.09, lintel: 0.14, blinds: 0.7 },
  apartment: { w: 2.0, h: 1.75, sill: 0.75, depth: 0.12, cols: 2, bar: 0.06, sillH: 0.08, blinds: 0.65 },
  balcony: { w: 2.3, h: 2.25, sill: 0.15, depth: 0.7, cols: 2, bar: 0.07, sillH: 0.1, blinds: 0.6 },
  // Two-storey windows in dark metal between brick piers.
  hall: { w: 2.3, h: 3.4, sill: 0.35, depth: 0.16, cols: 3, rows: 3, bar: 0.05, sillH: 0, panel: 2.5, panelDepth: 0.32, span: '#37332d' },
  arcade: { w: 6.2, h: 7.6, sill: 0, depth: 0.9, cols: 5, rows: 4, bar: 0.09, arch: 1, lintel: 0.55, sillH: 0 }
};

Object.assign(PATTERN, {
  shopUpper: { w: 2.5, h: 1.75, sill: 0.8, depth: 0.16, cols: 3, rows: 1, bar: 0.07, sillH: 0.14, lintel: 0.24, blinds: 0.6 },
  back: { w: 1.05, h: 1.6, sill: 0.95, depth: 0.2, rows: 2, bar: 0.06, sillH: 0.12, lintel: 0.2, arch: 1.7, blinds: 0.7 },
  patio: { w: 2.3, h: 2.25, sill: 0.06, depth: 0.12, cols: 2, bar: 0.08, sillH: 0.04, blinds: 0.4 },
  baywindow: { w: 2.5, h: 1.95, sill: 0.55, depth: 0.09, cols: 3, bar: 0.07, sillH: 0.05, blinds: 0.55 },
  // Moos and Phillips-Wangensteen: ribbons held in trays between blank corner piers.
  tray: { w: 9.2, h: 1.4, sill: 1.3, depth: 0.42, cols: 8, bar: 0.05, sillH: 0.42 },
  slab: { w: 3, h: 1.35, sill: 1, depth: 0.22, cols: 3, bar: 0.05, sillH: 0.08, blinds: 0.6 }
});

const KASOTA = '#b9ad98', PALE = '#a9a294', BRONZE = '#2f2a26', ALU = '#7d8285', WHITE = '#cfccc2', GREEN = '#3c4a42';
const MALL = '#6d574d', RED = '#6d4a3f';

// `cornice`: classical (bracketed stone), brick (corbelled courses), coping (thin cap), none.
const STYLES = {
  classical_mall: { wall: MALL, mat: MAT.oldbrick, trim: KASOTA, frame: '#8d8a7e', pattern: 'triple', bay: 4.4, floor: 4.2, plinth: 1.3, cornice: 'classical', belt: 1, door: 'stone' },
  keller_brick: { wall: '#754f41', mat: MAT.brick, trim: '#886758', trimMat: MAT.brick, frame: BRONZE, pattern: 'ribbon', bay: 5.4, floor: 4.1, plinth: 0.3, cornice: 'coping', door: 'glass' },
  historic_knoll: { wall: RED, mat: MAT.oldbrick, trim: '#94674f', frame: '#4a3a30', pattern: 'segmental', bay: 3, floor: 4.1, plinth: 1.4, plinthMat: MAT.rock, cornice: 'brick', belt: 1, door: 'arch' },
  historic_castle: { wall: '#9c8c70', mat: MAT.oldbrick, trim: '#a79a80', frame: '#40382f', pattern: 'segmental', bay: 3.4, floor: 4.2, plinth: 1.5, plinthMat: MAT.rock, cornice: 'brick', door: 'arch' },
  weisman_silver: { wall: '#764f41', mat: MAT.brick, trim: '#764f41', trimMat: MAT.brick, frame: ALU, pattern: 'plain', bay: 6, floor: 4, cornice: 'coping', door: 'glass' },
  mcnamara_copper: { wall: '#76564b', mat: MAT.brick, trim: '#68483c', frame: BRONZE, pattern: 'ribbon', bay: 5, floor: 4, cornice: 'coping', door: 'glass' },
  stadium_maroon: { wall: '#754d40', mat: MAT.brick, trim: '#b7aa94', frame: BRONZE, pattern: 'plain', bay: 9, floor: 9, cornice: 'coping' },
  athletics_brick: { wall: '#785345', mat: MAT.brick, trim: '#a8998a', frame: BRONZE, pattern: 'plain', bay: 6, floor: 5, ground: 'punched', plinth: 0.6, cornice: 'coping', door: 'glass' },
  brutalist_tower: { wall: '#8d8171', mat: MAT.concrete, trim: '#978b7a', trimMat: MAT.concrete, frame: BRONZE, pattern: 'fins', bay: 2.4, floor: 3.7, cornice: 'none', door: 'glass' },
  brutalist_concrete: { wall: '#918a7d', mat: MAT.concrete, trim: '#99917f', trimMat: MAT.concrete, frame: BRONZE, pattern: 'plain', bay: 5, floor: 4.5, ground: 'ribbon', cornice: 'none', door: 'glass' },
  brutalist_brick: { wall: '#69453a', mat: MAT.brick, trim: '#9a8f80', trimMat: MAT.concrete, frame: BRONZE, pattern: 'fins', bay: 3, floor: 4, plinth: 0.4, cornice: 'coping', door: 'glass' },
  modern_glass_brick: { wall: '#775143', mat: MAT.brick, trim: '#a89d8b', frame: ALU, pattern: 'ribbon', bay: 5, floor: 4.2, ground: 'curtain', plinth: 0.3, cornice: 'coping', door: 'glass' },
  modern_glass_gold: { wall: '#72483c', mat: MAT.brick, trim: '#8f9497', trimMat: MAT.metal, frame: '#9a9fa1', pattern: 'curtain', bay: 4.2, floor: 4.6, cornice: 'coping', door: 'glass' },
  westbank_brick: { wall: '#6d493f', mat: MAT.brick, trim: '#8d7c6c', trimMat: MAT.concrete, frame: BRONZE, pattern: 'punched', bay: 4.2, floor: 4, plinth: 0.3, cornice: 'coping', door: 'glass' },
  health_modern: { wall: '#765348', mat: MAT.brick, trim: '#a29787', frame: ALU, pattern: 'punched', bay: 3.6, floor: 4, plinth: 0.5, cornice: 'coping', door: 'glass' },
  dorm_brick: { wall: '#745043', mat: MAT.oldbrick, trim: KASOTA, frame: WHITE, pattern: 'sash', bay: 2.9, floor: 3.2, plinth: 0.8, cornice: 'coping', belt: 1, door: 'stone' },
  parking_concrete: { wall: '#96928a', mat: MAT.concrete, trim: '#96928a', trimMat: MAT.concrete, pattern: 'parking', bay: 8, floor: 3.2, cornice: 'none', door: 'none', ramp: true },
  urban_commercial: { wall: RED, mat: MAT.brick, trim: PALE, frame: BRONZE, pattern: 'apartment', bay: 3.6, floor: 3.2, ground: 'storefront', cornice: 'coping', door: 'shop' },
  residential_wood: { wall: '#b9b4a6', mat: MAT.siding, trim: '#d2cec4', frame: WHITE, pattern: 'house', bay: 2.6, floor: 2.8, plinth: 0.5, plinthMat: MAT.concrete, cornice: 'eaves', door: 'porch' },
  campus_brick: { wall: '#775346', mat: MAT.brick, trim: PALE, frame: BRONZE, pattern: 'punched', bay: 4, floor: 3.7, plinth: 0.3, cornice: 'coping', door: 'glass' }
};

const HOUSE_WALLS = ['#bdb8a9', '#a2a8a5', '#87929a', '#a39c82', '#b09d78', '#c9c6bc', '#7c8574', '#7a4537', '#988064', '#6d7b85', '#6f6a5f', '#c4bfae'];
const URBAN_WALLS = ['#784637', '#875642', '#977f61', '#643a2e', '#8d897e', '#74787a', '#5b4b40', '#a3957b'];

// Cladding of recent apartment blocks: brick stretches, forward bays in board or sheet, rail type.
const B = (wall, mat = MAT.brick, more = {}) => ({ wall, mat, ...more });
const MODULES = [
  { rhythm: [7.4, 4.2], main: B('#6b4638'), alt: B('#c9c7c0', MAT.board), third: B('#7d7f80', MAT.board), balcony: 'bars' },
  { rhythm: [7, 4.6], main: B('#4b4643'), alt: B('#b0673a', MAT.board), third: B('#d2d0ca', MAT.board), balcony: 'glass' },
  { rhythm: [8, 3.8], main: B('#9b8468'), alt: B('#5c4a40', MAT.board), balcony: 'bars', third: B('#a9a69c', MAT.board) },
  { rhythm: [7.2, 4], main: B('#7a5040', MAT.oldbrick), alt: B('#55595c', MAT.rib), balcony: 'bars' },
  { rhythm: [6.6, 5], main: B('#c6c3ba', MAT.board), alt: B('#4e5357', MAT.board), third: B('#8a3d2c', MAT.board), balcony: 'glass' },
  { rhythm: [7.6, 4.4], main: B('#5d4035'), alt: B('#8f8a7e', MAT.board), third: B('#b8b3a6', MAT.board), balcony: 'panel', rail: '#c2beb3' },
  { rhythm: [7, 3.6], main: B('#83817c', MAT.board), alt: B('#c9b27c', MAT.board), third: B('#63473b'), balcony: 'bars' }
];
// Known commercial and apartment buildings by OpenStreetMap id; from photographs where one was found.
const BY_ID = {
  way_125437530: { wall: '#7d6a58', mat: MAT.oldbrick, pattern: 'plain', cornice: 'brick' }, // shop between the corner block and the Varsity
  way_66209588: { wall: '#cfcac0', mat: MAT.oldbrick, walls: ['#cfcac0', '#2b2a2b', '#cfcac0'], pattern: 'shopUpper', cornice: 'coping' }, // 313 14th Ave: painted white and black
  way_66209596: { wall: '#a98a70', mat: MAT.smooth, pattern: 'sash', cornice: 'none' }, // half-timbered gable
  way_66209589: { wall: '#8a5f49', mat: MAT.oldbrick, pattern: 'sash', cornice: 'brick' },
  way_66209587: { wall: '#6b4638', mat: MAT.oldbrick, pattern: 'segmental', cornice: 'brick', trim: '#b3aa97' }, // Dinkydale
  way_66209590: { wall: '#d3ccbb', mat: MAT.smooth, pattern: 'plain', trim: '#a53a2c', cornice: 'coping' }, // Varsity Theater
  way_38898382: { shop: false, modules: null, wall: '#a8987c', mat: MAT.brick, trim: '#c3b9a2', pattern: 'triple', ground: 'arched', bay: 4.2, floor: 4, plinth: 1.1, cornice: 'classical', belt: 1, door: 'stone', room: [ROOM.office0, 3] }, // Dinkydome
  way_38400938: { modules: null, wall: '#8d816c', mat: MAT.concrete, trim: '#978b76', trimMat: MAT.concrete, pattern: 'slab', ground: 'lobby', bay: 3.7, floor: 2.75, cornice: 'none', frame: '#2f2a26', door: 'glass' }, // Chateau
  way_88315826: { modules: { rhythm: [9, 5], main: B('#5a453b'), alt: B('#5a453b', MAT.brick, { pattern: 'apartment' }), out: 0.9 }, trim: '#6b6f70', frame: '#b9b7b0' }, // Dinnaken House
  way_151362026: { modules: { rhythm: [8, 4.6], main: B('#cfcdc7', MAT.board), alt: B('#5b5f62', MAT.board), third: B('#6d4a3d'), balcony: 'glass' } }, // WaHu
  way_77458516: { modules: { rhythm: [9, 5], main: B('#7f8a92', MAT.metal, { pattern: 'highrise', bay: 3 }), alt: B('#c3c6c6', MAT.metal, { pattern: 'highrise', bay: 2.5 }), out: 0.35 } }, // The Hub
  way_88316000: { modules: { rhythm: [7.6, 4.2], main: B('#6f4437'), alt: B('#bdb8ab', MAT.board), third: B('#8a7a63'), balcony: 'bars' } }, // Stadium Village Flats
  way_30056630: { modules: null, wall: '#80604f', mat: MAT.brick, trim: '#a99d8a', pattern: 'slab', ground: 'lobby', bay: 3.9, floor: 3, door: 'glass', room: [ROOM.bed0, 1], curtains: 0.8 }, // Graduate hotel
  way_217377074: { modules: { rhythm: [7.6, 4.6], main: B('#6a4337'), alt: B('#9a9c9a', MAT.board), third: B('#c9c5ba', MAT.board), balcony: 'bars' } } // The Marshall
};

// Individual buildings, from photographs, architectural descriptions and aerial imagery.
// `faces` picks other materials or patterns by outward wall direction [x (east), z (south)].
export const NAMED = {
  Northrop: { pattern: 'sash', bay: 5.2, floor: 4.6, jambs: 1 },
  'Walter Library': { bay: 4.9, floor: 4.7, roof: '#5e5047', roofMat: MAT.slate },
  'Smith Hall': { pattern: 'triple', roof: '#47504e' },
  'Johnston Hall': { pattern: 'giant', roof: '#5e5047', roofMat: MAT.slate },
  'Morrill Hall': { pattern: 'giant', roof: '#5e5047', roofMat: MAT.slate },
  'Vincent Hall': { pattern: 'giant' },
  'Murphy Hall': { pattern: 'triple' },
  'Ford Hall': { pattern: 'triple', cornice: 'coping' },
  'Tate Laboratory of Physics': { pattern: 'giant' },
  'Coffman Memorial Union': { bay: 4.67, floor: 4.6, cornice: 'coping', pattern: 'triple' },
  'Pillsbury Hall': { wall: '#a88a62', mat: MAT.rock, trim: '#724d42', trimMat: MAT.rock, plinthMat: MAT.rock, plinth: 1.6, plinthColor: '#724d42', roof: '#865146', roofMat: MAT.clay, pattern: 'pillsbury', bay: 4, floor: 4.3, ground: 'pillsburyArch', cornice: 'brick' },
  'Folwell Hall': { wall: '#69483d', trim: '#b3a78f', pattern: 'triple', bay: 3.9, floor: 4, ground: 'arched', roof: '#75564b', roofMat: MAT.clay, door: 'stone', cornice: 'classical' },
  'Burton Hall': { wall: '#a59f92', mat: MAT.ashlar, trim: '#aaa496', pattern: 'punched', bay: 4.6, floor: 4.6, door: 'stone', cornice: 'classical' },
  'Eddy Hall': { wall: '#72463b', trim: '#815447', pattern: 'segmental', bay: 2.7, roof: '#4c4a48', roofMat: MAT.slate },
  'Nicholson Hall': { wall: '#6c493e', trim: '#93765f', roof: '#5b5b61', roofMat: MAT.slate, pattern: 'segmental' },
  'Wulling Hall': { wall: '#866e5c', trim: '#a89a82', pattern: 'segmental', cornice: 'brick', door: 'arch' },
  'Jones Hall': { wall: '#9c7359', trim: '#b3a78f', pattern: 'triple', bay: 4 },
  'Nolte Center': { pattern: 'sash', trim: KASOTA, bay: 3.2, roof: '#5d4c42', roofMat: MAT.slate },
  'Scott Hall': { pattern: 'triple', trim: KASOTA },
  'Shevlin Hall': { wall: RED, mat: MAT.oldbrick, trim: '#a48c72', pattern: 'sash', bay: 3, roof: '#5b5d61', roofMat: MAT.slate, cornice: 'brick', door: 'arch' },
  'Pattee Hall': { wall: '#6c4336', mat: MAT.oldbrick, trim: '#845d4c', pattern: 'segmental', bay: 3, roofMat: MAT.slate, cornice: 'brick', door: 'arch' },
  'Child Development': { wall: RED, mat: MAT.oldbrick, trim: '#a48c72', pattern: 'segmental', bay: 3.2, cornice: 'brick', door: 'arch' },
  'Education Sciences Building': { wall: '#74584c', mat: MAT.oldbrick, trim: KASOTA, pattern: 'giant', cornice: 'classical', frame: '#77756c' },
  'Williamson Hall': { wall: '#8c867b', pattern: 'ribbon', cornice: 'none', frame: BRONZE },
  'Moos Health Sciences Tower': { wall: '#8c7e68', trim: '#94866f', pattern: 'tray', bay: 11.4, floor: 4 },
  'Phillips-Wangensteen Building': { wall: '#8a7864', mat: MAT.concrete, trim: '#94836f', pattern: 'tray', floor: 4.2, bay: 11.4 },
  'Mayo Memorial Building': { wall: '#77554a', mat: MAT.oldbrick, trim: KASOTA, pattern: 'sash', bay: 3, floor: 3.9 },
  'Jackson Hall': { mat: MAT.oldbrick, pattern: 'triple', wall: MALL },
  'Nils Hasselmo Hall': { pattern: 'ribbon', bay: 5 },
  'Molecular & Cellular Biology': { pattern: 'ribbon', bay: 5, trim: '#aba08d' },
  'Health Sciences Education Center': { pattern: 'curtain', ground: 'curtain', trim: '#8e9294', trimMat: MAT.metal },
  'University of Minnesota Health Clinics and Surgery Center': { wall: '#aaadad', mat: MAT.smooth, pattern: 'curtain', ground: 'curtain', trim: '#b2b5b4', trimMat: MAT.metal },
  "University of Minnesota Masonic Children's Hospital": { wall: '#5d6a78', mat: MAT.metal, trim: '#8d959a', trimMat: MAT.metal, pattern: 'ribbon' },
  'University of Minnesota Medical Center East Bank Hospital': { wall: '#7c5c4f', pattern: 'ribbon', trim: '#a3967f' },
  'Wallin Medical Biosciences Building': { pattern: 'ribbon', bay: 5, trim: '#a99e8a', ground: 'curtain', frame: ALU },
  'Cancer and Cardiovascular Research Building': { pattern: 'ribbon', bay: 5, trim: '#a99e8a', ground: 'curtain', frame: ALU },
  'Kenneth H Keller Hall': { wall: '#76574b', trim: '#4c4a4b', trimMat: MAT.smooth, pattern: 'keller', bay: 5.6, plinth: 3.4, plinthColor: KASOTA, plinthMat: MAT.ashlar },
  'Civil Engineering Building': { mat: MAT.brick, pattern: 'plain', ground: 'ribbon', cornice: 'coping', door: 'glass', plinth: 0.2, belt: 0 },
  'Ralph Rapson Hall': { wall: '#725245', mat: MAT.brick, trim: '#6a5b50', pattern: 'ribbon', ground: 'ribbon', bay: 5, frame: BRONZE },
  'Amundson Hall': { pattern: 'ribbon', cornice: 'coping', door: 'glass' },
  'Mechanical Engineering': { pattern: 'triple', cornice: 'coping' },
  'Akerman Hall': { pattern: 'triple', cornice: 'coping' },
  'Kolthoff Hall': { mat: MAT.brick, pattern: 'fins', trim: '#867567', bay: 2.8, cornice: 'coping', door: 'glass', belt: 0 },
  'Elliott Hall': { mat: MAT.brick, pattern: 'punched', cornice: 'coping', door: 'glass' },
  'Fraser Hall': { pattern: 'hall', bay: 4.1, ground: 'sash' },
  'Boynton Health Service': { mat: MAT.oldbrick, pattern: 'punched' },
  'Densford Hall': { mat: MAT.brick, pattern: 'fins', cornice: 'coping', door: 'glass', belt: 0 },
  'Shepherd Laboratories': { mat: MAT.brick, pattern: 'fins', cornice: 'coping', door: 'glass', belt: 0 },
  'Transportation and Safety Building': { cornice: 'coping', pattern: 'punched' },
  'Physics and Nanotechnology Building': { ground: 'curtain', trim: '#a89d8b', trimMat: MAT.smooth, frame: ALU },
  'Robert H. Bruininks Hall': {
    faces: ([x]) => (x > 0.8 ? { pattern: 'slots', bay: 9.5, trim: '#a9a18f', trimMat: MAT.smooth, frame: '#3c6a70' } : null)
  },
  'Carlson School of Management': { ground: 'curtain', bay: 5.4, pattern: 'triple' },
  'Herbert M. Hanson Jr. Hall': { ground: 'curtain' },
  'Ted Mann Concert Hall': {
    pattern: 'plain', ground: 'plain',
    faces: ([x]) => (x > 0.5 ? { pattern: 'curtain', ground: 'curtain' } : null)
  },
  'Rarig Center': { pattern: 'plain', ground: 'fins', bay: 3.4 },
  'Heller Hall': { wall: '#704a3e', mat: MAT.brick, trim: '#a3967f', pattern: 'fins' },
  'Social Sciences Building': { wall: '#704a3e', mat: MAT.brick, trim: '#a3967f', pattern: 'fins' },
  'Blegen Hall': { pattern: 'fins', trim: '#a3967f', bay: 3 },
  'Anderson Hall': { pattern: 'fins', trim: '#a3967f', bay: 3 },
  'Middlebrook Hall': { wall: '#6f493e', trim: '#8d7665', pattern: 'sash', mat: MAT.brick, frame: BRONZE, belt: 0, door: 'glass' },
  'Regis Center For Art (East)': { pattern: 'plain', ground: 'ribbon' },
  'Regis Center For Art (West)': { pattern: 'plain', ground: 'ribbon' },
  'Elmer L. Andersen Library': { pattern: 'punched', wall: '#785345', trim: '#a3967f' },
  'University Recreation and Wellness Center': { pattern: 'curtain', trim: '#a99e8a', ground: 'curtain' },
  'Cooke Hall': { cornice: 'coping', pattern: 'triple', floor: 4.6 },
  'United Crushers': { wall: '#9b958a', mat: MAT.concrete, trim: '#9b958a', pattern: 'plain', ground: 'plain', cornice: 'none', door: 'none' },
  'Gibson/Nagurski Football Practice Facility': { pattern: 'plain', ground: 'plain' },
  'Field House': { mat: MAT.oldbrick, pattern: 'plain', ground: 'arched', bay: 6 },
  'Williams Arena': { wall: '#806255', mat: MAT.oldbrick, trim: '#a39482', pattern: 'plain', ground: 'arched' },
  'Mark G Yudof Hall': { mat: MAT.brick, pattern: 'punched', floor: 3.3, bay: 3.6, trim: '#a99e8a', cornice: 'coping', door: 'glass' },
  'Comstock Hall': { mat: MAT.oldbrick, pattern: 'sash', frame: WHITE, cornice: 'classical' },
  'Sanford Hall': { mat: MAT.oldbrick, pattern: 'sash', frame: WHITE },
  'Pioneer Hall': { mat: MAT.oldbrick, pattern: 'sash', frame: WHITE, roofMat: MAT.slate, roof: '#5d4c42' },
  '1425 University Avenue SE': { pattern: 'sash', bay: 3.2, floor: 3.2 },
  'Metal-Matic': { wall: '#8b877e', mat: MAT.seam, pattern: 'plain', ground: 'plain' }
};
Object.assign(PATTERN, {
  lobby: { w: 99, h: 2.7, sill: 0.25, depth: 0.22, cols: 3, bar: 0.07, sillH: 0.08, lintel: 0.3, blinds: 0.05, lit: 0.9, room: [ROOM.lobby, 1] },
  highrise: { w: 2.3, h: 2.35, sill: 0.35, depth: 0.08, cols: 2, bar: 0.06, sillH: 0.03, blinds: 0.35 },
  // Round-headed basement openings and paired sashes under heavy sandstone lintels.
  keller: { w: 99, h: 1.5, sill: 1.05, depth: 0.12, cols: 4, bar: 0.06, sillH: 0.75, lintel: 0.28 },
  pillsbury: { w: 2.7, h: 2.5, sill: 0.7, depth: 0.4, cols: 2, rows: 2, bar: 0.09, pair: 0.34, sillH: 0.22, lintel: 0.42 },
  pillsburyArch: { w: 2.5, h: 1.9, sill: 0.35, depth: 0.5, cols: 2, bar: 0.1, arch: 1, lintel: 0.62, sillH: 0.2 }
});

const ROOMS_OF = {
  dorm_brick: [ROOM.bed0, 2], residential_wood: [ROOM.living0, 3], parking_concrete: [ROOM.ramp, 1], health_modern: [ROOM.lab, 2],
  westbank_brick: [ROOM.office0, 3], classical_mall: [ROOM.office0, 4], keller_brick: [ROOM.office0, 4], historic_knoll: [ROOM.office0, 3]
};

export function facadeFor(b, rand) {
  const spec = { plinth: 0, room: ROOMS_OF[b.style] ?? [ROOM.office0, 4], ...STYLES[b.style] ?? STYLES.campus_brick };
  if (NAMED[b.name]) return Object.assign(spec, NAMED[b.name]);

  const generic = b.style === 'campus_brick' && !b.bldgNum && !b.name;
  // Named private blocks of flats and hotels that the map only calls a building.
  const block = b.style === 'campus_brick' && !b.bldgNum && b.height > 16 && b.area > 700 && !/church|hall|theat|cent(er|re)|school|hospital|librar|elevator|crushers|mill|urgent|research|operations|university of|plaza|building|chapel|health/i.test(b.name);
  const chapter = b.area < 600 && /fratern|soror|sigma|kappa|gamma|house lcms/i.test(b.name) && b.style !== 'residential_wood'; // chapter houses off the row
  if (chapter) {
    Object.assign(spec, STYLES.dorm_brick, { ground: undefined, house: true, roofMat: MAT.slate, bay: 2.9, room: [ROOM.living0, 3], curtains: 0.6, cornice: 'brick' });
    const look = rand();
    if (look < 0.35) Object.assign(spec, { wall: '#bfb294', mat: MAT.concrete, trim: '#6a5646', trimMat: MAT.paint, cornice: 'eaves', belt: 0 }); // stucco with dark timber
    else if (look < 0.55) Object.assign(spec, { wall: '#9c8b6d', mat: MAT.rock });
    else spec.wall = ['#6b4335', '#7a4f3f', '#5f3b30'][Math.floor(rand() * 3)];
  } else if ((b.style === 'residential_wood' && !(b.area > 700 && b.height > 12)) || (generic && !b.front && !BY_ID[b.id] && b.area < 330 && b.prisms?.length)) {
    Object.assign(spec, STYLES.residential_wood, { ground: undefined, roofMat: MAT.slate, house: true, room: [ROOM.living0, 3], curtains: 0.6 });
    spec.wall = HOUSE_WALLS[Math.floor(rand() * HOUSE_WALLS.length)];
    if (rand() < 0.2) Object.assign(spec, { mat: MAT.brick, wall: '#745043' });
    else if (rand() < 0.25) spec.mat = MAT.smooth; // stucco
  } else if (['urban_commercial', 'residential_wood'].includes(b.style) || generic || b.shops || block) {
    const from = b.style === 'urban_commercial' || generic || block ? STYLES.urban_commercial : {};
    Object.assign(spec, from, { city: true, room: [ROOM.living0, 3], curtains: 0.45 });
    const flats = b.height > 11.5 && b.area > 380 && !b.prisms?.length;
    spec.walls = [...URBAN_WALLS].sort(() => rand() - 0.5);
    if (flats) {
      Object.assign(spec, { modules: MODULES[Math.floor(rand() * MODULES.length)], ground: 'lobby', floor: 3.1 });
    } else if (b.front || b.shops) { // two- and three-storey shop blocks, mostly before 1930
      const pattern = b.height < 7 ? 'plain' : ['sash', 'segmental', 'shopUpper', 'punched'][Math.floor(rand() * 4)];
      Object.assign(spec, { shop: true, pattern, ground: undefined, bay: pattern === 'shopUpper' ? 4 : 2.8, floor: 3.6, plinth: 0, mat: rand() < 0.6 ? MAT.oldbrick : MAT.brick, wall: spec.walls[0], cornice: rand() < 0.35 ? 'brick' : 'coping' });
      spec.trim = ['#b3aa97', '#8d8578', '#c4bca9', '#6e5c4c'][Math.floor(rand() * 4)];
    } else { // walk-up flats, offices and workshops
      const low = b.height < 7;
      Object.assign(spec, { pattern: low ? 'shopUpper' : rand() < 0.6 ? 'sash' : 'apartment', ground: low ? undefined : 'sash', bay: low ? 4.2 : 3.1, floor: 3.1, plinth: 0.5, wall: spec.walls[0], mat: rand() < 0.5 ? MAT.oldbrick : MAT.brick, belt: rand() < 0.5 ? 1 : 0, door: 'glass' });
      if (low) spec.room = [ROOM.office0, 2];
    }
    const [r, , bl] = lin(spec.wall);
    if (r < bl * 1.5) spec.mat = MAT.brick; // painted brick
    Object.assign(spec, BY_ID[b.id]);
    if (spec.modules && !BY_ID[b.id]?.wall) Object.assign(spec, { wall: spec.modules.main.wall, mat: spec.modules.main.mat });
  }
  return spec;
}
