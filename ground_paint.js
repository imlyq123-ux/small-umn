import * as THREE from './vendor/three.module.js';

// What covers the ground, painted top-down from the street vectors into nested maps that follow the view.
//
// Each map holds four RGBA layers; streets.js blends real materials by them, so every edge, joint and
// line stays sharp underfoot without splitting the terrain mesh:
//   0  asphalt, concrete, brick, lowered by one kerb
//   1  steel, bare soil, sports turf, ballast
//   2  white paint, yellow paint, green paint, tactile plate
//   3  tar and oil, tyre polish, patch, joint
// Whatever is left over is lawn (or leaf litter, from the macro map).

export const LAYERS = 4;
const NOISE = `
// Integer hash: float ones round differently in neighbouring cells and leave hard edges in the noise.
float gHash(vec2 p) {
  ivec2 i = ivec2(floor(p * 64.0));
  uint n = uint(i.x) * 1597334677u ^ uint(i.y) * 3812015801u;
  n = (n ^ (n >> 15)) * 2654435769u;
  return float((n ^ (n >> 13)) >> 8) / 16777216.0;
}
float gNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1, 0)), f.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), f.x), f.y);
}
float gFbm(vec2 p) { return gNoise(p) * 0.5 + gNoise(p * 2.03 + 7.1) * 0.3 + gNoise(p * 4.1 + 3.7) * 0.2; }`;
export { NOISE };

// Shaders for each brush. st = metres along and across, width = full width, seed is per strip.
// They fill L[0..3]. line() is an anti-aliased stroke that fades when thinner than a texel.
const BRUSHES = {
  fill: 'L[0] = kindA; L[1] = kindB;',
  // Slab joints in the direction of the paving, with a little tone per slab.
  slabs: `L[0] = kindA; L[1] = kindB;
    vec2 q = vec2(cos(st.x) * p.x + sin(st.x) * p.y, cos(st.x) * p.y - sin(st.x) * p.x) / width;
    vec2 c = floor(q), e = (0.5 - abs(fract(q) - 0.5)) * width;
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c), see(width)), joints(e));`,
  // Large plazas: bays of panels between narrow bands, st.y = 1 concrete with paver bands, 2 brick with concrete bands
  field: `vec2 q = vec2(cos(st.x) * p.x + sin(st.x) * p.y, cos(st.x) * p.y - sin(st.x) * p.x);
    vec2 bay = floor(q / 9.0), u = q - bay * 9.0, c = floor((u - 0.6) / 1.4);
    float band = max(1.0 - smoothstep(0.6 - uPx * 0.5, 0.6 + uPx * 0.5, u.x), 1.0 - smoothstep(0.6 - uPx * 0.5, 0.6 + uPx * 0.5, u.y));
    float bricks = st.y > 1.5 ? 1.0 - band : band;
    vec2 e = (0.5 - abs(fract((u - 0.6) / 1.4) - 0.5)) * 1.4;
    if (u.x < 0.6) e.x = min(u.x, 0.6 - u.x);
    if (u.y < 0.6) e.y = min(u.y, 0.6 - u.y);
    float mixin = st.y > 1.5 ? bricks : bricks * 0.4; // bands in tan pavers, whole fields in brick
    L[0] = vec4(0.0, 1.0 - mixin, mixin, 0.0);
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c + bay * 7.0), see(1.4)), joints(e) * (1.0 - bricks * 0.6));`,
  // Course of pavers that frames a plaza
  border: `float q = st.x / 0.6, e = (0.5 - abs(fract(q) - 0.5)) * 0.6;
    L[0] = vec4(0.0, 0.62, 0.38, 0.0);
    L[3] = vec4(0.0, 0.0, tone(vec2(floor(q), 3.0)), max(line(e, 0.003), line(width * 0.5 - abs(st.y), 0.004)));`,
  // Dirt that gathers along walls and kerbs; st.y = 0 at the wall
  grime: `float d = abs(st.y) / (width * 0.5);
    L[3] = vec4(0.26 * pow(1.0 - min(1.0, d), 1.6) * (0.35 + 1.1 * gFbm(p * vec2(1.7, 1.9))), 0.0, 0.0, 0.0);`,
  // Sidewalk flags counted across the path itself; the grid runs on over any paving beside it.
  walkSlabs: `float n = max(1.0, floor(width / 1.35 + 0.35)); vec2 q = vec2(st.x / 1.5, (st.y / width + 0.5) * n);
    vec2 c = floor(q), e = (0.5 - abs(fract(q) - 0.5)) * vec2(1.5, width / n);
    L[3] = vec4(0.0, 0.0, mix(0.45, tone(c + floor(seed * 91.0)), see(1.5)), joints(e));`,
  // Long pours with a sawn joint every 4.5 m and an edge line, for the light rail slab
  trackSlab: `float q = st.x / 4.5, e = (0.5 - abs(fract(q) - 0.5)) * 4.5;
    L[3] = vec4(0.0, 0.35 * exp(-pow((abs(st.y) - 0.72) / 0.3, 2.0)), mix(0.45, tone(vec2(floor(q), seed * 91.0)), see(4.5)), max(line(e, 0.007), line(abs(st.y) - width * 0.5 + 0.02, 0.012)));`,
  // Tree pit: steel edging, then bark mulch
  pit: `float e = width * 0.5 - max(abs(st.x), abs(st.y)); if (e < 0.0) discard;
    float edge = 1.0 - smoothstep(0.035 - uPx * 0.5, 0.035 + uPx * 0.5, e);
    L[0] = vec4(0.0); L[1] = vec4(edge, 1.0 - edge, 0.0, 0.0); L[3] = vec4(0.0);`,
  // Asphalt ages along each lane: wheel paths, oil, sealed cracks and utility cuts.
  lane: `float h = width * 0.5, w = min(0.9, h * 0.5), wob = (gNoise(vec2(st.x * 0.13, seed * 60.0)) - 0.5) * 0.3;
    float path = exp(-pow((abs(st.y + wob) - w) / 0.33, 2.0)) * (0.65 + 0.35 * gNoise(vec2(st.x * 0.08, seed * 17.0)));
    float oil = exp(-pow((st.y + wob) / 0.28, 2.0)) * (0.3 + 0.7 * smoothstep(0.25, 0.75, gFbm(vec2(st.x * 0.3, st.y * 1.7 + seed * 40.0)))) * 0.5;
    float tar = 0.0;
    float k = st.x / 9.5 + seed * 7.0, id = floor(k), g = gHash(vec2(id, seed * 311.0));
    float cut = (fract(k) - 0.2 - 0.6 * g) * 9.5 + (gFbm(vec2(st.y * 0.8, id + seed * 50.0)) - 0.5) * 0.5 + (gNoise(vec2(st.y * 7.0, id)) - 0.5) * 0.07;
    if (gHash(vec2(id + 9.0, seed * 77.0)) < 0.6 * (1.0 - concrete)) tar = line(cut, 0.016 + 0.018 * gNoise(p * 6.0)) * step(0.12, gNoise(p * 1.7));
    float side = st.y - h * (seed > 0.5 ? 1.0 : -1.0) + (gFbm(vec2(st.x * 0.21, seed * 90.0)) - 0.5) * 0.5 + (gNoise(vec2(st.x * 4.0, 3.0)) - 0.5) * 0.08;
    tar = max(tar, line(side, 0.018) * smoothstep(0.42, 0.55, gNoise(vec2(st.x * 0.05, seed * 33.0))) * (1.0 - concrete));
    float pk = st.x / 31.0 + seed * 3.0, pid = floor(pk), pg = gHash(vec2(pid, seed * 700.0));
    vec2 pq = vec2((fract(pk) - 0.5) * 31.0 + (pg - 0.5) * 12.0, st.y - (gHash(vec2(pid, 4.0)) - 0.5) * h);
    vec2 pe = vec2(0.9 + 2.6 * gHash(vec2(pid, 8.0)), 0.6 + 0.8 * gHash(vec2(pid, 5.0))) - abs(pq);
    float inside = min(pe.x, pe.y), patchy = step(0.5, pg) * (1.0 - concrete);
    float cell = concrete * line((0.5 - abs(fract(st.x / 4.5) - 0.5)) * 4.5, 0.008);
    L[3] = vec4(max(oil, max(tar, patchy * line(inside, 0.03))), path, patchy * smoothstep(0.0, uPx + 0.004, inside), cell);`,
  gutter: `L[0] = vec4(0.0, 1.0, 0.0, 1.0);
    L[3] = vec4((1.0 - smoothstep(0.0, 0.16, st.y)) * 0.42 * gFbm(p * 1.3), 0.0, gHash(vec2(floor(st.x / 3.0), seed)) * 0.6,
      max(line((0.5 - abs(fract(st.x / 3.0) - 0.5)) * 3.0, 0.006), line(st.y - width, 0.012)));`,
  paint: `float worn = smoothstep(0.3, 0.6, gFbm(p * vec2(0.9, 0.8)) * 0.45 + gNoise(p * 13.0) * 0.3 + gNoise(p * 47.0) * 0.14 + 0.04);
    L[2] = kindA * mix(0.72, worn, see(0.5) * 0.85);`,
  ballast: `float tie = step(abs(fract(st.x / 0.61) - 0.5), 0.2) * step(abs(st.y), 1.3) * see(0.4);
    L[0] = vec4(0.0, tie, 0.0, 0.0); L[1] = vec4(0.0, 0.0, 0.0, 1.0 - tie);`,
  rail: `L[1] = vec4(line(st.y, 0.036), 0.0, 0.0, 0.0); L[0] = vec4(0.0, 1.0 - L[1].r, 0.0, lowered);
    L[3] = vec4(0.0, 0.0, 0.0, line(abs(st.y) - 0.075, 0.03));`,
  // Trodden soil fading into the lawn.
  halo: `float edge = 1.0 - smoothstep(0.35, 1.0, abs(st.y) / (width * 0.5) + (gFbm(p * 1.9) - 0.5) * 0.9);
    if (edge < 0.02) discard;
    L[1] = vec4(0.0, edge * 0.85, 0.0, 0.0);`,
  disc: `float edge = 1.0 - smoothstep(0.3, 1.0, length(st) / (width * 0.5) + (gFbm(p * 1.7) - 0.5) * 0.8);
    if (edge < 0.02) discard;
    L[1] = vec4(0.0, edge * 0.9, 0.0, 0.0);`,
  // Round iron cover: rim, then a grid of studs. Square ones are street drains with slots.
  cover: `float r = length(st); if (r > 0.42) discard;
    L[0] = vec4(1.0, 0.0, 0.0, 1.0) * step(0.34, r); L[1] = vec4(1.0 - step(0.34, r), 0.0, 0.0, 0.0);
    vec2 s = abs(fract(st / 0.055) - 0.5);
    L[3] = vec4(step(0.36, r), 0.0, 0.0, max(line(r - 0.34, 0.012), max(line(r - 0.27, 0.006), step(r, 0.26) * step(0.3, max(s.x, s.y)) * 0.6 * see(0.05))));`,
  drain: `if (abs(st.x) > 0.45 || abs(st.y) > 0.24) discard;
    L[1] = vec4(1.0, 0.0, 0.0, 0.0); L[0] = vec4(0.0, 0.0, 0.0, 1.0);
    vec2 e = vec2(0.45, 0.24) - abs(st);
    float slot = step(abs(fract(st.x / 0.075) - 0.5), 0.27) * step(0.05, min(e.x, e.y)) * step(0.02, abs(st.y));
    L[3] = vec4(slot, 0.0, 0.0, max(slot, line(min(e.x, e.y), 0.01)));`,
  cut: 'L[0] = vec4(0.0, 1.0, 0.0, 1.0); L[3] = vec4(0.0, 0.0, 0.3, 0.0);',
  tactile: 'L[2] = vec4(0.0, 0.0, 0.0, 1.0);'
};

/** Accumulates quads and polygons, split into square chunks so a map only draws what it covers. */
export class Brush {
  constructor(name, layers, { kindA = [0, 0, 0, 0], kindB = [0, 0, 0, 0], replace = layers !== 8 } = {}) {
    Object.assign(this, { name, layers, kindA, kindB, replace, chunks: new Map() });
  }

  chunk(x, z) {
    const key = Math.floor(x / 150) * 1000 + Math.floor(z / 150);
    if (!this.chunks.has(key)) this.chunks.set(key, { pos: [], st: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity });
    return this.chunks.get(key);
  }

  put(c, x, z, s, t, w, seed) {
    c.pos.push(x, z);
    c.st.push(s, t, w, seed);
    c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.z0 = Math.min(c.z0, z); c.z1 = Math.max(c.z1, z);
  }

  polygon(rings, s = 0, w = 1, t = 0) {
    const v = rings.map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
    const all = rings.flat(), c = this.chunk(rings[0][0][0], rings[0][0][1]);
    for (const tri of THREE.ShapeUtils.triangulateShape(v[0], v.slice(1))) for (const i of tri) this.put(c, all[i][0], all[i][1], s, t, w, 0);
  }

  /** Mitred strip along [x0, z0, x1, z1, …], from `lo` to `hi` metres to the right. */
  strip(line, width, seed = 0, lo = -width / 2, hi = width / 2, panel = 0) {
    const n = line.length / 2, P = [];
    let run = 0;
    for (let i = 0; i < n; i++) {
      const x = line[i * 2], z = line[i * 2 + 1];
      let ax = i ? x - line[i * 2 - 2] : 0, az = i ? z - line[i * 2 - 1] : 0;
      let bx = i < n - 1 ? line[i * 2 + 2] - x : 0, bz = i < n - 1 ? line[i * 2 + 3] - z : 0;
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la) { ax /= la; az /= la; run += la; }
      if (lb) { bx /= lb; bz /= lb; }
      let ux = ax + bx, uz = az + bz;
      const l = Math.hypot(ux, uz) || 1;
      ux /= l; uz /= l;
      const k = 1 / Math.max(0.5, la && lb ? ux * bx + uz * bz : 1);
      P.push([x - uz * lo * k, z + ux * lo * k, x - uz * hi * k, z + ux * hi * k, run]);
    }
    // Stretch the measure so that whole panels fit between the ends
    if (panel && run > panel) { const k = (Math.round(run / panel) * panel) / run; for (const q of P) q[4] *= k; }
    for (let i = 0; i < n - 1; i++) {
      const a = P[i], b = P[i + 1], c = this.chunk(a[0], a[1]);
      const v = [[a[0], a[1], a[4], lo], [b[0], b[1], b[4], lo], [b[2], b[3], b[4], hi], [a[2], a[3], a[4], hi]];
      for (const j of [0, 1, 2, 0, 2, 3]) this.put(c, ...v[j], width, seed);
    }
  }

  dashes(line, width, on, off) {
    let phase = 0;
    for (let i = 0; i < line.length - 2; i += 2) {
      const [x0, z0, x1, z1] = line.slice(i, i + 4), L = Math.hypot(x1 - x0, z1 - z0);
      const at = (d) => [x0 + ((x1 - x0) * d) / L, z0 + ((z1 - z0) * d) / L];
      for (let d = -phase; d < L; d += on + off) {
        const s = Math.max(0, d), e = Math.min(L, d + on);
        if (e - s > 0.05) this.strip([...at(s), ...at(e)], width);
      }
      phase = (phase + L) % (on + off);
    }
  }

  /** Rectangle of half-extents hx, hz centred on (x, z), turned by a. */
  stamp(x, z, a, hx, hz, seed = 0) {
    const c = Math.cos(a), s = Math.sin(a), out = this.chunk(x, z);
    const v = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
    for (const j of [0, 1, 2, 0, 2, 3]) this.put(out, x + v[j][0] * c - v[j][1] * s, z + v[j][0] * s + v[j][1] * c, v[j][0], v[j][1], hx * 2, seed);
  }

  /** Outline given in local metres: u forward along a, v to the right. */
  shape(points, x, z, a) {
    const c = Math.cos(a), s = Math.sin(a);
    this.polygon([points.map(([u, v]) => [x + u * c - v * s, z + u * s + v * c])]);
  }
}

const shared = { uView: { value: new THREE.Matrix3() }, uLayer: { value: 0 }, uPx: { value: 0.01 } };

function brushMaterial(b) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, kindA: { value: new THREE.Vector4(...b.kindA) }, kindB: { value: new THREE.Vector4(...b.kindB) } },
    depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    // Wear on layer 3 keeps the strongest mark instead of erasing what is under it.
    ...(!b.replace ? { blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } : { blending: THREE.NoBlending }),
    vertexShader: `uniform mat3 uView; attribute vec2 at; attribute vec4 data; varying vec2 p; varying vec4 vData;
      void main() { p = at; vData = data; gl_Position = vec4((uView * vec3(at, 1.0)).xy, 0.0, 1.0); }`,
    fragmentShader: `uniform int uLayer; uniform float uPx; uniform vec4 kindA, kindB; varying vec2 p; varying vec4 vData;
      ${NOISE}
      float see(float size) { return 1.0 - smoothstep(size * 0.25, size * 0.9, uPx); }
      // Lines thinner than a texel are spread over two, or they turn into stairs.
      float line(float d, float w) { float k = w < uPx ? 1.0 : 0.5; return (1.0 - smoothstep(max(0.0, w - uPx * k), w + uPx * k, abs(d))) * min(1.0, 2.0 * w / uPx); }
      float joints(vec2 e) { return max(line(e.x, 0.0034), line(e.y, 0.0034)); }
      // Most flags are alike; a few are recent replacements (0), a few old and dark (1).
      float tone(vec2 c) { float h = gHash(c + 0.31), k = gHash(c * 1.7 + 5.2); return k > 0.95 ? 0.95 : k < 0.05 ? 0.0 : 0.2 + 0.5 * h; }
      void main() {
        vec2 st = vData.xy; float width = vData.z, seed = fract(vData.w), concrete = step(1.0, vData.w), lowered = concrete;
        vec4 L[4]; L[0] = L[1] = L[2] = L[3] = vec4(0.0);
        ${BRUSHES[b.name]}
        gl_FragColor = uLayer == 0 ? L[0] : uLayer == 1 ? L[1] : uLayer == 2 ? L[2] : L[3];
      }`
  });
}

/** Brushes in painting order, ready to be drawn into any map. */
export class Painting {
  constructor(brushes) {
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.camera = new THREE.Camera();
    brushes.filter((b) => b.chunks.size).forEach((b, order) => {
      const material = brushMaterial(b);
      for (const c of b.chunks.values()) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', g.setAttribute('at', new THREE.Float32BufferAttribute(c.pos, 2)).getAttribute('at'));
        g.setAttribute('data', new THREE.Float32BufferAttribute(c.st, 4));
        g.boundingSphere = new THREE.Sphere(); // two-component positions; culling is done in draw()
        const mesh = new THREE.Mesh(g, material);
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        mesh.userData = { layers: b.layers, x0: c.x0, x1: c.x1, z0: c.z0, z1: c.z1 };
        this.scene.add(mesh);
      }
    });
  }

  /** Paint one layer of the window into the current render target. */
  draw(renderer, layer, map) {
    shared.uLayer.value = layer;
    shared.uPx.value = map.px;
    shared.uView.value.copy(map.view);
    const { cx, cz, reach } = map;
    for (const m of this.scene.children) {
      const u = m.userData;
      m.visible = ((u.layers >> layer) & 1) === 1 && u.x1 > cx - reach && u.x0 < cx + reach && u.z1 > cz - reach && u.z0 < cz + reach;
    }
    renderer.render(this.scene, this.camera);
  }
}

const copy = new THREE.ShaderMaterial({
  uniforms: { src: { value: null } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  vertexShader: 'varying vec2 u; void main() { u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'uniform sampler2D src; varying vec2 u; void main() { gl_FragColor = texture2D(src, u); }'
});
const copyScene = new THREE.Scene().add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copy));
copyScene.children[0].frustumCulled = false;
const scratch = new Map(), clear = new THREE.Color();

/** One window on the painting: a four-layer texture with mipmaps. */
export class PaintMap {
  constructor(painting, size) {
    this.painting = painting;
    this.size = size;
    this.target = new THREE.WebGLArrayRenderTarget(size, size, LAYERS);
    this.target.depthBuffer = false;
    Object.assign(this.target.texture, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 8, generateMipmaps: false });
    this.view = new THREE.Matrix3(); // x, z → -1..1
    this.cx = Infinity; this.cz = 0; this.reach = 0; this.px = 1;
  }

  get texture() { return this.target.texture; }

  /** Window centred on (cx, cz) with half-sizes hx, hz, its x axis turned by a. */
  paint(renderer, cx, cz, hx, hz = hx, a = 0) {
    const c = Math.cos(a), s = Math.sin(a);
    Object.assign(this, { cx, cz, hx, hz, a, reach: Math.abs(hx) + (a ? Math.abs(hz) : 0), px: Math.max(hx, hz) * 2 / this.size });
    this.view.set(c / hx, s / hx, -(cx * c + cz * s) / hx, -s / hz, c / hz, (cx * s - cz * c) / hz, 0, 0, 1);
    if (!scratch.has(this.size)) scratch.set(this.size, new THREE.WebGLRenderTarget(this.size, this.size, { samples: 4, depthBuffer: false, generateMipmaps: false }));
    const tmp = scratch.get(this.size);
    const before = renderer.getRenderTarget(), auto = renderer.autoClear, alpha = renderer.getClearAlpha(), xr = renderer.shadowMap.needsUpdate;
    renderer.getClearColor(clear);
    renderer.autoClear = false;
    renderer.shadowMap.needsUpdate = false;
    for (let layer = 0; layer < LAYERS; layer++) {
      renderer.setRenderTarget(tmp);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      this.painting.draw(renderer, layer, this);
      renderer.setRenderTarget(this.target, layer);
      copy.uniforms.src.value = tmp.texture;
      renderer.render(copyScene, this.painting.camera);
    }
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = auto;
    renderer.shadowMap.needsUpdate = xr;
    // three.js r160 builds mipmaps of array targets on the wrong binding point.
    const gl = renderer.getContext();
    renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, renderer.properties.get(this.texture).__webglTexture);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    renderer.state.unbindTexture();
  }
}
