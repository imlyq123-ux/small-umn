import * as THREE from './vendor/three.module.js';
import { frameData } from './lamplight.js';
import { buildingBase, decksAt, groundAt } from './terrain.js';

// How much sky each spot on campus sees, and how much sunlit ground and wall stands about it. A shaded
// court is lit by the bright ground beyond it as much as by the blue sky; without this all shade is the
// same flat blue. One map from above, 2.3 m a cell: redrawn on the GPU when the sun moves, read by every
// lit material with two lookups.

const X0 = -1400, Z0 = -1130, SPAN_X = 2944, SPAN_Z = 2272, W = 1280, H = 988;

/** Light sent up by sunlit ground (rgb), and by ground under open sky (rgb). */
const bounce = frameData.subarray(4, 12);

const half = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
// Lower half: sky seen, sunlit ground, sunlit wall, height of the ground. Upper half: what a deck roofs, and how high.
const field = new THREE.WebGLRenderTarget(W, H * 2, half);
// Built-in uniforms are cloned for each material, which three refuses for a render target; this one is shared.
field.texture.isRenderTargetTexture = false;
field.texture.clone = () => field.texture;

export const skylightUniforms = { umnField: { value: field.texture } };

export const SKYLIGHT_PARS = `
uniform highp sampler2D umnField;
#define umnBounce(i) umnFrame[1 + (i)]
/** How far a point lies beneath a deck: 0 in the open, 1 well under it. */
float umnRoofed(vec3 p) {
  vec2 d = texture2D(umnField, (p.xz - vec2(${X0}.0, ${Z0}.0)) / vec2(${SPAN_X}.0, ${SPAN_Z * 2}.0) + vec2(0.0, 0.5)).rg;
  return d.r < 0.01 ? 0.0 : d.r * smoothstep(0.2, 1.4, d.g / d.r - p.y);
}
/** Turns open-sky light on a surface into what reaches it here, and adds what sunlit surroundings send. */
vec3 umnSkylight(vec3 sky, vec3 p, vec3 n, float roofed, out float seen) {
  vec2 at = (p.xz + n.xz * 7.0 - vec2(${X0}.0, ${Z0}.0)) / vec2(${SPAN_X}.0, ${SPAN_Z * 2}.0);
  at.y = clamp(at.y, 0.001, 0.499);
  vec4 f = texture2D(umnField, at);
  float high = smoothstep(3.0, 26.0, p.y - f.a), down = 0.5 - 0.5 * n.y;
  seen = mix(f.r, 1.0, high) * (1.0 - 0.82 * roofed);
  vec3 ground = umnBounce(0).rgb * mix(f.g, 0.35 + 0.4 * f.g, high) + umnBounce(1).rgb * f.r;
  vec3 walls = umnBounce(0).rgb * f.b * (0.55 + 0.45 * abs(n.y)) * (1.0 - high);
  return max(sky, 0.0) * seen + ground * down * (1.0 - 0.45 * roofed) + walls * (1.0 - 0.7 * roofed);
}`;

const TRIANGLE = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
function pass(uniforms, fragmentShader) {
  const mesh = new THREE.Mesh(TRIANGLE, new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false, fragmentShader,
    vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }'
  }));
  mesh.frustumCulled = false;
  const scene = new THREE.Scene().add(mesh), camera = new THREE.Camera();
  return (renderer, target) => { renderer.setRenderTarget(target); renderer.render(scene, camera); };
}

/** Even-odd fill of rings over the cells they cover. */
function fill(rings, put) {
  const zs = rings[0].map((p) => p[1]), cz = SPAN_Z / H, cx = SPAN_X / W;
  for (let j = Math.max(0, Math.floor((Math.min(...zs) - Z0) / cz)); j <= Math.min(H - 1, Math.ceil((Math.max(...zs) - Z0) / cz)); j++) {
    const z = Z0 + (j + 0.5) * cz, cuts = [];
    for (const r of rings) r.forEach(([ax, az], i) => { const [bx, bz] = r[(i + 1) % r.length]; if ((az > z) !== (bz > z)) cuts.push(ax + ((z - az) / (bz - az)) * (bx - ax)); });
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) {
      for (let i = Math.max(0, Math.ceil((cuts[k] - X0) / cx - 0.5)); i <= Math.min(W - 1, Math.floor((cuts[k + 1] - X0) / cx - 0.5)); i++) put(j * W + i, X0 + (i + 0.5) * cx, z);
    }
  }
}

/** data: campus_data.json; bridges: bridges.json, whose decks people walk and drive beneath. */
export function createSkylight(data, bridges) {
  const solid = new Float32Array(W * H * 4), roofs = new Float32Array(W * H * 4); // ground, top, crown height, crown cover | deck, underside
  for (let j = 0, k = 0; j < H; j++) for (let i = 0; i < W; i++, k += 4) solid[k] = solid[k + 1] = groundAt(X0 + ((i + 0.5) * SPAN_X) / W, Z0 + ((j + 0.5) * SPAN_Z) / H);
  for (const b of data.buildings) {
    const base = buildingBase(b.id), top = base + (b.bodyHeight || b.height);
    if ((b.minHeight ?? 0) > 2.2) fill([b.footprint], (k) => { roofs[k * 4] = 1; roofs[k * 4 + 1] = base + b.minHeight; });
    else fill([b.footprint, ...(b.holes ?? [])], (k) => { solid[k * 4 + 1] = Math.max(solid[k * 4 + 1], top); });
    for (const o of b.open?.spaces ?? []) fill([o.ring], (k) => { solid[k * 4 + 1] = solid[k * 4]; roofs[k * 4] = 0.6; roofs[k * 4 + 1] = (base + o.height) * 0.6; });
  }
  const cx = SPAN_X / W, cz = SPAN_Z / H;
  for (const [x, z, h] of data.trees) {
    const r = Math.min(5.5, 0.9 + h * 0.28);
    for (let j = Math.max(0, Math.floor((z - r - Z0) / cz)); j <= Math.min(H - 1, (z + r - Z0) / cz); j++) {
      for (let i = Math.max(0, Math.floor((x - r - X0) / cx)); i <= Math.min(W - 1, (x + r - X0) / cx); i++) {
        const k = (j * W + i) * 4, d = Math.hypot(X0 + (i + 0.5) * cx - x, Z0 + (j + 0.5) * cz - z) / r;
        if (d < 1.15) { solid[k + 2] = Math.max(solid[k + 2], h); solid[k + 3] = Math.max(solid[k + 3], d < 0.8 ? 1 : 0.5); }
      }
    }
  }
  for (const d of bridges.decks) {
    for (const ring of d.rings) fill([ring], (k, x, z) => {
      const y = decksAt(x, z).find((q) => q.deck.name === d.name && q.deck.kind === d.kind)?.y;
      if (y === undefined || y - solid[k * 4] < 2.4) return;
      roofs[k * 4] = 1; roofs[k * 4 + 1] = Math.max(roofs[k * 4 + 1] || -Infinity, y - 0.9);
    });
  }
  const texture = (a) => { const t = new THREE.DataTexture(a, W, H, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
  const size = `const vec2 SPAN = vec2(${SPAN_X}.0, ${SPAN_Z}.0), CELL = vec2(1.0 / ${W}.0, 1.0 / ${H}.0); varying vec2 vUv;`;
  const map = { value: texture(solid) }, sun = { value: new THREE.Vector3(0, 1, 0) };
  const nearest = { ...half, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
  const sky = new THREE.WebGLRenderTarget(W, H, nearest), lit = new THREE.WebGLRenderTarget(W, H, nearest);
  const wide = new THREE.WebGLRenderTarget(W, H, nearest), merged = new THREE.WebGLRenderTarget(W, H, half);

  const seeSky = pass({ map }, `uniform sampler2D map; ${size}
    void main() {
      vec4 here = texture2D(map, vUv);
      float open = 0.0;
      for (int i = 0; i < 16; i++) {
        float a = (float(i) + 0.5) * 0.392699, high = 0.0;
        vec2 to = vec2(cos(a), sin(a));
        for (int k = 0; k < 9; k++) {
          float r = 2.6 * pow(1.52, float(k)); // to 75 m
          high = max(high, (texture2D(map, vUv + to * r / SPAN).g - here.r - 0.5) / r);
        }
        open += 1.0 / (1.0 + high * high); // share of the cosine-weighted sky above that horizon
      }
      gl_FragColor = vec4(open / 16.0 * (1.0 - 0.42 * here.a), 0.0, here.r, here.g > here.r + 1.0 ? 0.0 : 1.0);
    }`);
  const seeSun = pass({ map, sun, sky: { value: sky.texture } }, `uniform sampler2D map, sky; uniform vec3 sun; ${size}
    float sunAt(vec2 uv, float y) {
      float across = max(length(sun.xz), 1e-3), rise = sun.y / across, s = 1.0;
      vec2 to = sun.xz / across / SPAN;
      for (int i = 0; i < 40; i++) {
        float d = 2.0 + float(i) * float(i) * 0.14 + float(i) * 1.6, ray = y + rise * d;
        vec4 o = texture2D(map, uv + to * d);
        if (o.g > ray) return 0.0;
        if (o.a > 0.0 && ray > o.r + 2.5 && ray < o.r + o.b) s *= 1.0 - 0.45 * o.a;
      }
      return s;
    }
    void main() {
      vec4 here = texture2D(map, vUv), s = texture2D(sky, vUv);
      if (sun.y <= 0.0 || s.a < 0.5) { gl_FragColor = vec4(s.r, 0.0, 0.0, s.a); return; }
      float ground = sunAt(vUv, here.r + 0.5) * (1.0 - 0.6 * here.a), wall = 0.0;
      for (int i = 0; i < 4; i++) { // walls standing on this cell, facing it
        vec2 n = i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
        vec4 o = texture2D(map, vUv - n * CELL);
        float face = dot(n, sun.xz), tall = o.g - here.r;
        if (tall > 3.0 && face > 0.0) wall += face * sunAt(vUv, here.r + min(6.0, 0.5 * tall)) * min(tall / 9.0, 1.5);
      }
      gl_FragColor = vec4(s.r, ground * sun.y, wall, s.a);
    }`);
  // What a point receives comes from tens of metres about it; buildings do not count, nor leak in.
  const spread = (from, along, weigh) => pass({ from: { value: from } }, `uniform sampler2D from; ${size}
    void main() {
      vec4 s = vec4(0.0); float total = 0.0;
      for (int i = -6; i <= 6; i++) {
        vec4 q = texture2D(from, vUv + ${along} * CELL * float(i));
        float g = exp(-float(i * i) / 14.0); total += g;
        s += g * vec4(q.rgb ${weigh ? '* q.a' : ''}, q.a);
      }
      gl_FragColor = s / total;
    }`);
  const across = spread(lit.texture, 'vec2(1.0, 0.0)', true), along = spread(wide.texture, 'vec2(0.0, 1.0)', false);
  const join = pass({ map, wide: { value: merged.texture }, near: { value: sky.texture }, roofs: { value: texture(roofs) } }, `uniform sampler2D map, wide, near, roofs; ${size}
    void main() {
      if (vUv.y > 0.5) { // decks, softened a little: light creeps in from the edges
        vec2 uv = vec2(vUv.x, vUv.y * 2.0 - 1.0), s = vec2(0.0);
        for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) { vec2 r = texture2D(roofs, uv + vec2(i, j) * CELL).rg; s += vec2(r.r, r.r * r.g); }
        gl_FragColor = vec4(s / 9.0, 0.0, 1.0);
        return;
      }
      vec2 uv = vec2(vUv.x, vUv.y * 2.0);
      vec4 w = texture2D(wide, uv);
      float k = max(w.a, 0.004), sky = 0.0, n = 0.0;
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) { vec4 q = texture2D(near, uv + vec2(i, j) * CELL); sky += q.r * q.a; n += q.a; }
      sky = n > 0.0 ? sky / n : w.r / k; // shade gathers near walls, so the sky keeps its finer detail
      gl_FragColor = vec4(sky, w.g / k, min(w.b / k * 2.2, 0.6), texture2D(map, uv).r);
    }`);

  let ready = false;
  /** sunny: sunlight at the ground; whole: the open sky's light on level ground. */
  return function light(renderer, sunDir, sunny, whole, snow) {
    const before = renderer.getRenderTarget();
    if (!ready) { seeSky(renderer, sky); ready = true; }
    sun.value.copy(sunDir);
    seeSun(renderer, lit); across(renderer, wide); along(renderer, merged); join(renderer, field);
    renderer.setRenderTarget(before);
    const albedo = snow ? [0.62, 0.64, 0.67] : [0.235, 0.215, 0.165]; // lawns, paving and brick taken together
    albedo.forEach((a, k) => { bounce[k] = a * sunny[k]; bounce[4 + k] = a * whole[k]; });
  };
}
