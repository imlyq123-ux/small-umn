import * as THREE from './vendor/three.module.js';
import * as Streets from './streets.js';
import { CARD, HIGH, HINGE, KINDS, LESS, LOW, SMALL, SMALL_REACH, TURNS, growAll, seeded } from './foliage_grow.js';
import { onQualityChange, quality } from './quality.js';
import { castOnly } from './cars.js';
import { groundAt } from './terrain.js';

// Trees, shrubs and grass. foliage.bin.gz (build_foliage.py) says where every plant stands and how big it is.
// foliage_grow.js grows a few dozen models; plants near the walker use them directly, and everything else uses
// pictures of the same models, taken at start.

const grown = new Promise((done, fail) => { // begins while the page still loads its data
  fetch(new URL('foliage_cards.json', import.meta.url)).then((r) => r.json()).then((cards) => {
    const here = () => done(growAll(cards));
    try {
      const worker = new Worker(new URL('foliage_grow.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => { done(e.data); worker.terminate(); };
      worker.onerror = () => { worker.terminate(); here(); };
      worker.postMessage(cards);
    } catch { here(); }
  }).catch(fail);
});

let plants_;
/**
 * Every plant, a column each: x, z, h (height), r (crown radius), kind, tint (4 bits a channel, 8 is average), lx, lz
 * (lean) and turn (radians, NaN: any). The first `trees` of them are the measured trees.
 */
export const loadPlants = () => (plants_ ??= fetch(new URL('foliage.bin.gz', import.meta.url)).then((r) => new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()).then((bin) => {
  const [trees, shrubs, brush] = new Uint32Array(bin, 0, 3), n = trees + shrubs + brush, raw = new Int16Array(bin, 12);
  const read = (c, Type, k) => { const out = new Type(n); for (let i = 0, v = 0; i < n; i++) { v = (v + raw[c * n + i]) << 16 >> 16; out[i] = k ? v * k : v; } return out; };
  const [x, z, h, r, base, kind, tint, lx, lz, turn] = [[Float32Array, 0.1], [Float32Array, 0.1], [Float32Array, 0.01], [Float32Array, 0.01], [Float32Array, 0.01], [Uint8Array], [Uint16Array], [Float32Array, 0.01], [Float32Array, 0.01], [Float32Array, 0.001]].map((q, c) => read(c, ...q));
  for (let i = 0; i < n; i++) if (turn[i] > 32) turn[i] = NaN;
  return { n, trees, x, z, h, r, base, kind, tint, lx, lz, turn };
}));

/** Metres: full models up to near, light models up to mid, then pictures. quality.detail draws both in. */
const NEAR = 38, MID = 100, FULL = 0.53; // up to FULL x near no spray has been dropped to speak of
const GROW = 1.5; // the sprays of a light model are drawn this much larger

export const foliageUniforms = {
  uEye: { value: new THREE.Vector3() }, uReach: { value: new THREE.Vector2(NEAR, MID) }, uTime: { value: 0 },
  uSun: { value: new THREE.Vector3(0, 1, 0) }, uSnow: { value: 0 },
  uWinter: { value: 0 }, uNight: { value: 0 }, uLeafNormal: { value: null } // uWinter: deciduous trees are bare
};

const anywhere = new THREE.Sphere(new THREE.Vector3(), 1e5); // for what is always gathered around the walker
// Whole numbers reach the shaders as fractions of the largest: graphics cards read those directly, while plain ones
// may be converted again for every draw.
const WHOLE = 32767;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const barkTint = (spec) => new THREE.Color(spec.bark).multiplyScalar(4.1 / 2); // over the sheet's own mid grey
const leafless = (spec, winter) => winter && !spec.conifer && !spec.evergreen;

// --------------------------------------------------------------------------- materials

// No version of a plant is dithered into the next. Close by, sprays drop out one at a time while the others
// grow, until what is left is exactly the light model; further out those go too, in front of the picture.
const LEAF_VERT = `
attribute vec4 hinge, along, aside, card; // hinge: where a spray is fixed (mm) and when it is dropped
uniform vec3 uEye; uniform vec2 uReach; uniform float uTime;
varying float vShade, vSeen; varying vec3 vAlong, vAside, vUp;
vec3 placeLeaf() {
  vec3 fixed_ = hinge.xyz * ${(WHOLE / HINGE).toFixed(6)}, corner = card.xyz * ${(WHOLE / CARD).toFixed(9)};
  vec3 root = instanceMatrix[3].xyz, eye = uEye + vec3(0.0, 1.7, 0.0), at = (instanceMatrix * vec4(fixed_, 1.0)).xyz;
  float far = abs(aside.w) > 0.75 ? 1.0 : ${SMALL_REACH.toFixed(2)}, flip = sign(aside.w), d = distance(root.xz, uEye.xz) / far;
  float less = smoothstep(uReach.x * 0.35, uReach.x - 3.0, d), keep = mix(1.0, ${LESS.toFixed(2)}, less), grow = mix(1.0, ${GROW.toFixed(2)}, less);
  keep *= 1.0 - smoothstep(uReach.y * 0.86, uReach.y - 2.0, d) * 1.1;
  float size = grow * clamp((keep - hinge.w) * 16.0 + step(0.999, keep), 0.0, 1.0);
  if (size <= 0.0) return at;
  mat3 turn = mat3(instanceMatrix);
  vec3 stem = normalize(turn * along.xyz), wide = normalize(turn * aside.xyz);
  size *= pow(abs(determinant(turn)), far < 1.0 ? 0.333 : 0.13); // a tree stretched to its measured size keeps its leaves
  // Low growth parts around the walker instead of filling the view.
  vec3 off = at - eye;
  size *= max(smoothstep(1.5, 2.8, length(off)), smoothstep(1.2, 2.2, off.y));
  // A card seen edge-on would be a streak, so it turns some way towards the eye.
  vec3 toEye = normalize(-off);
  stem = normalize(stem - toEye * dot(stem, toEye) * 0.65);
  vec3 ideal = cross(stem, toEye);
  float span = length(ideal);
  ideal *= (dot(ideal, wide) < 0.0 ? -1.0 : 1.0) / max(span, 0.001);
  float flatOn = abs(dot(cross(wide, stem), toEye));
  wide = normalize(mix(wide, ideal, 0.85 * (1.0 - smoothstep(0.25, 0.8, flatOn)) * smoothstep(0.1, 0.3, span)));
  vec3 face = cross(stem, wide);
  vSeen = abs(dot(face, toEye)); // a card is hidden before it turns into a line
  vShade = along.w; vAlong = mat3(viewMatrix) * stem; vAside = mat3(viewMatrix) * wide * flip; vUp = vec3(wide.y * flip, stem.y, face.y);
  vec3 p = at + (wide * corner.x + stem * corner.y + face * corner.z) * size;
  float gust = sin(uTime * 0.7 + root.x * 0.05) * 0.5 + 0.7;
  return p + vec3(sin(uTime * 1.9 + fixed_.y * 1.7 + root.x), 0.6 * sin(uTime * 2.7 + fixed_.x * 2.3), cos(uTime * 1.6 + fixed_.z * 1.9 + root.z)) * 0.03 * gust * corner.y * far;
}`;
const THIN_LEAF = `
  // Leaves scatter light through: a softer turn away from the sun, a warm glow when seen against it,
  // and a faint waxy sheen that takes the colour of the light rather than of the leaf.
  float facing = dot(geometryNormal, directLight.direction);
  float against = pow(saturate(dot(-geometryViewDir, directLight.direction) * 0.6 + 0.4), 3.0);
  vec3 irradiance = (saturate(facing * 0.85 + 0.15) + (0.16 + 0.62 * against) * saturate(0.75 - facing * 0.6) * vec3(1.12, 1.12, 0.42)) * directLight.color;
  reflectedLight.directSpecular += directLight.color * 0.010 * pow(saturate(dot(geometryNormal, normalize(directLight.direction + geometryViewDir))), 12.0);`;
// Moonlight and lamplight are too dim for the eye to see much green.
const LEAF_TONE = `diffuseColor.rgb = mix(diffuseColor.rgb, dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)) * vec3(0.72, 0.74, 0.78), uNight * 0.7);`;
const patchLeafLight = (s) => {
  s.fragmentShader = s.fragmentShader.replace('#include <lights_lambert_pars_fragment>', THREE.ShaderChunk.lights_lambert_pars_fragment
    .replace(/float dotNL = saturate\( dot\( geometryNormal, directLight\.direction \) \);\s*vec3 irradiance = dotNL \* directLight\.color;/, THIN_LEAF));
};
const share = (s) => Object.assign(s.uniforms, foliageUniforms);

// Leaves lie many deep, and each is dear to light. So their outlines alone are drawn first, into the depth buffer;
// ground and walls are drawn next, saving what is behind leaves; then only the leaf in front is lit in every pixel.
const edges = { value: 1 }; // is each pixel drawn as several samples, so that an outline can cover part of it?
const MASK = `
  if (uEdges > 0.5) a = mix(clamp((a - CUT) / max(fwidth(a), 0.001) + 0.5, 0.0, 1.0), min(1.0, a * THIN), uWinter); // twigs are finer than a pixel
  if (a < mix(mix(CUT, 0.3, uWinter), 0.02, uEdges)) discard;
  gl_FragColor = vec4(1.0, 1.0, 1.0, a);`;
const maskOnly = (map, more) => {
  const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, alphaToCoverage: true, colorWrite: false, uniforms: { ...foliageUniforms, uEdges: edges, map: { value: map } }, ...more });
  mat.onBeforeRender = (renderer) => { edges.value = renderer.getRenderTarget()?.samples > 1 ? 1 : 0; };
  return mat;
};
const leafMask = (map) => maskOnly(map, {
  vertexShader: `${LEAF_VERT}\ninvariant gl_Position; varying vec2 vUv; void main() { vUv = uv; vec4 mvPosition = viewMatrix * vec4(placeLeaf(), 1.0); gl_Position = projectionMatrix * mvPosition;}`,
  fragmentShader: `#define CUT 0.4\n#define THIN 1.25\nuniform sampler2D map; uniform float uWinter, uEdges; varying vec2 vUv; varying float vSeen;
    void main() { float a = texture2D(map, vUv).a; if (a < 0.05) discard; a *= smoothstep(0.16, 0.42, vSeen); ${MASK} }`
});
function leafMaterial(map) {
  const mat = new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide, depthFunc: THREE.EqualDepth, depthWrite: false });
  mat.customProgramCacheKey = () => 'leaf';
  mat.onBeforeCompile = (s) => {
    share(s);
    s.vertexShader = `${LEAF_VERT}\ninvariant gl_Position;\n${s.vertexShader}`
      .replace('#include <project_vertex>', 'vec3 leafAt = placeLeaf();\nvec4 mvPosition = viewMatrix * vec4(leafAt, 1.0);\ngl_Position = projectionMatrix * mvPosition;')
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(leafAt, 1.0);');
    s.fragmentShader = `varying float vShade; varying vec3 vAlong, vAside, vUp; uniform float uSnow, uWinter, uNight; uniform sampler2D uLeafNormal;\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
        vec4 leafTexel = texture2D(map, vMapUv);
        diffuseColor.rgb *= leafTexel.rgb;
        ${LEAF_TONE}
        vec3 leafInfo = texture2D(uLeafNormal, vMapUv).xyz;
        vec2 tilt = leafInfo.xy * 2.0 - 1.0;
        float up = dot(vec3(tilt, mix(0.55, 0.25, uWinter)), vUp);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.76, 0.82), uSnow * 0.8 * smoothstep(0.12, 0.5, up));`)
      // Lit like the crown it belongs to, each leaf tilted its own way; the same for both faces.
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(normalize(vNormal) + (vAside * tilt.x + vAlong * tilt.y) * 0.85); vec3 nonPerturbedNormal = normal;')
      .replace('#include <aomap_fragment>', `float open = mix(vShade, 0.5 + 0.5 * vShade, uWinter) * leafInfo.z;
        reflectedLight.indirectDiffuse *= open * mix(vec3(1.62, 1.66, 1.25), vec3(1.0), uWinter); reflectedLight.directDiffuse *= 0.34 + 0.66 * open; reflectedLight.directSpecular *= open; // indirect light also filters through the leaves`)
      .replace('vec3 outgoingLight = reflectedLight.directDiffuse', 'vec3 outgoingLight = reflectedLight.directSpecular + reflectedLight.directDiffuse');
    patchLeafLight(s);
  };
  return mat;
}
/** Shadows need the same leaves in the same places. */
const leafDepth = (map) => new THREE.ShaderMaterial({
  uniforms: { ...foliageUniforms, map: { value: map } }, side: THREE.DoubleSide,
  vertexShader: `${LEAF_VERT}\nvarying vec2 vUv, vDepth; void main() { vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(placeLeaf(), 1.0); vDepth = gl_Position.zw; }`,
  fragmentShader: '#include <packing>\nuniform sampler2D map; varying vec2 vUv, vDepth; void main() { if (texture2D(map, vUv).a < 0.4) discard; gl_FragColor = packDepthToRGBA(0.5 * vDepth.x / vDepth.y + 0.5); }'
});

function barkMaterial(map, normalMap) {
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.95, metalness: 0 });
  mat.customProgramCacheKey = () => 'bark';
  mat.onBeforeCompile = (s) => {
    share(s);
    s.vertexShader = `varying vec2 vLift;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLift = vec2(normal.y, position.y);');
    s.fragmentShader = `varying vec2 vLift; uniform float uSnow;\n${s.fragmentShader}`.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(-0.05, 0.55, vLift.y)); // damp and dirty at the foot
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.88), uSnow * smoothstep(0.42, 0.62, vLift.x + diffuseColor.g * 0.5));`);
  };
  return mat;
}

// --------------------------------------------------------------------------- pictures of the models

const OVER = 4; // each picture is taken this many times larger, then averaged down, so twigs become haze and not noise
const SHEET = TURNS * 2 * 168; // pixels across: two rows of six pictures of the largest size

/** Pixels across a picture: plants that are always small on screen when their picture takes over need few. */
const tileOf = (m) => (m.h >= 10 ? 168 : m.h > 6 || m.spec.conifer ? 112 : m.h >= 4 ? 84 : 56);

/** Bare crowns need fewer cards: twigs do not hide each other as leaves do. */
const thinned = (m, winter) => (leafless(m.spec, winter) && !m.spec.tuft ? 0.42 : 1);

/** Where each model's two strips of pictures go: [x, y] in pixels at full size, and the height of it all. */
function arrange(models) {
  const strips = models.flatMap((m, i) => [0, 1].map((e) => ({ i, e, t: tileOf(m) }))).sort((a, b) => b.t - a.t), out = models.map(() => []);
  let x = 0, y = 0, row = strips[0].t;
  for (const s of strips) {
    if (x + s.t * TURNS > SHEET || s.t !== row) { x = 0; y += row; row = s.t; }
    out[s.i][s.e] = [x, y];
    x += s.t * TURNS;
  }
  return { spots: out, height: y + row };
}

/**
 * Photographs each model from around and above: colour in one sheet, normals and shading in another half as fine.
 * Its programs are handed to the graphics driver at once, to be ready when the leaves have loaded.
 */
function createDarkroom(renderer, scale) {
  const size = Math.round(168 * scale * OVER);
  const views = { value: Array.from({ length: TURNS }, () => new THREE.Matrix4()) }; // a ring of cameras, side by side in one pass
  const paint = (map, normalMap, leaf, tint, fit) => new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide, defines: leaf ? { LEAF: 1 } : {},
    uniforms: { views, map: { value: map }, normalMap: { value: normalMap }, tint: { value: tint }, fit: { value: new THREE.Vector2(...fit) } },
    vertexShader: `in vec4 hinge, card, along, aside; out vec2 vUv; out vec3 vN, vAlong, vAside; out float vS; uniform vec2 fit; uniform mat4 views[${TURNS}];
      void main() { vUv = uv; vN = normal; vec3 at = position; vS = 0.6;
      #ifdef LEAF
        vec3 c = card.xyz * ${(WHOLE / CARD).toFixed(9)}; vS = along.w; vAlong = along.xyz; vAside = aside.xyz * sign(aside.w);
        at = hinge.xyz * ${(WHOLE / HINGE).toFixed(6)} + (aside.xyz * c.x + along.xyz * c.y + cross(along.xyz, aside.xyz) * c.z) * fit.xyx;
      #endif
      gl_Position = views[gl_InstanceID] * vec4(at, 1.0); }`,
    fragmentShader: `layout(location = 0) out vec4 oColour; layout(location = 1) out vec4 oDetail; uniform sampler2D map, normalMap; uniform vec3 tint; in vec2 vUv; in vec3 vN, vAlong, vAside; in float vS;
      void main() { vec4 c = texture(map, vUv); vec3 q = vec3(0.5, 0.5, 1.0);
      #ifdef LEAF
        if (c.a < 0.4) discard;
        q = texture(normalMap, vUv).xyz;
      #endif
      vec2 t = q.xy * 2.0 - 1.0; oColour = vec4(sqrt(min(c.rgb * tint, 1.0)), 1.0); oDetail = vec4(normalize(normalize(vN) + (vAside * t.x + vAlong * t.y) * 0.85) * 0.5 + 0.5, vS * q.z); }`
  });
  const camera = new THREE.OrthographicCamera(), scene = new THREE.Scene(), clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  const uniforms = { map: { value: null }, cover: { value: null }, part: { value: 1 } }, whole = new THREE.PlaneGeometry(2, 2);
  const vertexShader = 'varying vec2 vUv; uniform float part; void main() { vUv = uv * part; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  // Colour is weighted by how much of a pixel is covered. Normals are not: they run on past the outline instead,
  // so that the coarser sheet needs no mask of its own.
  const [shrink, spread] = [
    `void main() { vec4 c = vec4(0.0); for (int i = 0; i < ${OVER / 2}; i++) for (int j = 0; j < ${OVER / 2}; j++) c += textureLod(map, vUv + (vec2(i, j) - ${(OVER / 4 - 0.5).toFixed(2)}) * vec2(${(2 / size / TURNS).toFixed(9)}, ${(2 / size).toFixed(8)}), 0.0); gl_FragColor = c / ${(OVER * OVER / 4).toFixed(1)}; }`,
    `void main() { gl_FragColor = vec4(0.5, 0.8, 0.5, 0.5); for (float l = 3.0; l < 9.0; l++) { float a = textureLod(cover, vUv, l).a; if (a > 0.04) { gl_FragColor = textureLod(map, vUv, l) / a; break; } } }`
  ].map((main) => { const q = new THREE.Mesh(whole, new THREE.ShaderMaterial({ uniforms, depthTest: false, depthWrite: false, vertexShader, fragmentShader: `uniform sampler2D map, cover; varying vec2 vUv; ${main}` })); q.frustumCulled = false; return new THREE.Scene().add(q); });
  const samples = [paint(null, null, false, new THREE.Color(), [1, 1]), paint(null, null, true, new THREE.Color(), [1, 1])]; // kept, or the programs would go too
  scene.add(...samples.map((mat) => new THREE.Mesh(whole, mat)), shrink.children[0].clone(), spread.children[0].clone());
  const target = new THREE.WebGLRenderTarget(1, 1), was = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.compile(scene, camera);
  renderer.setRenderTarget(was);
  target.dispose();

  return (models, sheet, barkMap, winter) => {
    const { spots, height } = arrange(models), opts = { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter };
    const colour = new THREE.WebGLRenderTarget(SHEET * scale, height * scale, { ...opts, anisotropy: 4 }), detail = new THREE.WebGLRenderTarget((SHEET * scale) / 2, (height * scale) / 2, opts);
    const big = new THREE.WebGLMultipleRenderTargets(size * TURNS, size, 2, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapNearestFilter });
    uniforms.cover.value = big.texture[0];
    renderer.getClearColor(clear);
    const before = renderer.getRenderTarget(), auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    colour.texture.generateMipmaps = detail.texture.generateMipmaps = false;
    models.forEach((m, i) => {
      const bark = barkTint(m.spec), leaf = new THREE.Color(...(leafless(m.spec, winter) ? [1, 1, 1] : m.spec.leaf)), t = tileOf(m) * scale;
      const part = (g, count, mat) => { const own = new THREE.InstancedBufferGeometry(); Object.assign(own.attributes, g.attributes); own.setIndex(g.index); own.setDrawRange(0, count); own.instanceCount = TURNS; const mesh = new THREE.Mesh(own, mat); mesh.frustumCulled = false; return mesh; };
      const parts = [part(m.wood[0], Infinity, paint(barkMap, null, false, bark, m.fit))];
      if (m.leaves) parts.push(part(m.leaves, Math.round(m.sprays * thinned(m, winter)) * 12, paint(sheet.map, sheet.normal, true, leaf, m.fit)));
      scene.clear(); scene.add(...parts);
      big.viewport.set(0, 0, t * OVER * TURNS, t * OVER); uniforms.part.value = (t * OVER) / size;
      for (const e of [0, 1]) {
        const el = e ? HIGH : LOW, f = m.frames[e], [x, y] = spots[i][e].map((v) => v * scale), end = i === models.length - 1 && e;
        Object.assign(camera, { left: -f.w, right: f.w, top: f.h, bottom: -f.h, near: 0.1, far: 200 });
        camera.updateProjectionMatrix();
        for (let c = 0; c < TURNS; c++) {
          const a = (c / TURNS) * Math.PI * 2;
          camera.position.set(Math.cos(a) * Math.cos(el) * 80, m.h / 2 + Math.sin(el) * 80, Math.sin(a) * Math.cos(el) * 80);
          camera.lookAt(0, m.h / 2, 0);
          camera.updateMatrixWorld();
          views.value[c].makeScale(1 / TURNS, 1, 1).setPosition((2 * c + 1) / TURNS - 1, 0, 0).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
        }
        renderer.setRenderTarget(big);
        renderer.clear();
        renderer.render(scene, camera);
        colour.viewport.set(x, y, t * TURNS, t); detail.viewport.set(x / 2, y / 2, (t * TURNS) / 2, t / 2);
        for (const [paper, target, map] of [[shrink, colour, big.texture[0]], [spread, detail, big.texture[1]]]) {
          target.texture.generateMipmaps = !!end;
          uniforms.map.value = map;
          paper.children[0].material.uniformsNeedUpdate = true;
          renderer.setRenderTarget(target);
          renderer.render(paper, camera);
        }
      }
      for (const p of parts) p.material.dispose();
    });
    renderer.autoClear = auto;
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, alpha);
    big.dispose();
    const w = SHEET, h = height;
    return { colour, detail, spots: models.map((m, i) => [spots[i][0][0] / w, spots[i][0][1] / h, spots[i][1][0] / w, spots[i][1][1] / h, tileOf(m) / w, tileOf(m) / h]) };
  };
}

// Plants shown as pictures, by size: how far off a walker still sees them, and how large an area is drawn at once.
const SORTS = [{ reach: 1e9, cell: 560 }, { reach: 460, cell: 400 }, { reach: 230, cell: 280 }];

/** A card per plant that turns to the camera, or to the sun when it is casting a shadow; one mesh for every stretch of land. */
function pictureMeshes(plants, models, tintOf) {
  const { n, x, y, z, h, model, sx, sy, turn } = plants, groups = new Map();
  for (let i = 0; i < n; i++) {
    if (model[i] === 255) continue;
    const sort = i < plants.trees ? 0 : h[i] < 2.2 ? 2 : 1, { cell } = SORTS[sort], key = (sort * 100 + Math.floor((x[i] + 1700) / cell)) * 100 + Math.floor((z[i] + 1500) / cell);
    if (!groups.has(key)) groups.set(key, { sort, list: [] });
    groups.get(key).list.push(i);
  }
  // 16 bytes a plant: x, y, z (5 cm, 1 cm, 5 cm), turn; width and height over the model's, which model, tint
  const total = [...groups.values()].reduce((a, g) => a + g.list.length, 0), all = new Int16Array(total * 8), buffer = new THREE.InstancedInterleavedBuffer(all, 8);
  const position = new THREE.BufferAttribute(new Int8Array([0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) => [k, 0, 0, 0])), 4, true), index = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]), 1);
  const forms = { value: [] };
  const VERT = `
    attribute vec4 place, form; uniform float uWinter; uniform vec4 uForms[${models.length * 4}]; varying vec3 vTint; varying vec2 vA, vB; varying float vMix, vTurn;`;
  const BODY = `
    vec4 at4 = floor(place * ${WHOLE}.0 + 0.5), form4 = floor(form * ${WHOLE}.0 + 0.5);
    vec3 root = at4.xyz * vec3(0.05, 0.01, 0.05); vec2 grown = form4.xy / 4096.0; float turned = at4.w / 5000.0, uneven = form4.w;
    int which = int(form4.z + 0.5) * 4; vec4 sizes = uForms[which], spot = uForms[which + 1], cut = uForms[which + 2], tile = uForms[which + 3];
    vec3 toEye = projectionMatrix[2][3] == 0.0 ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(cameraPosition - root - vec3(0.0, grown.y * tile.z, 0.0));
    float high = step(0.34, toEye.y), el = high > 0.5 ? ${HIGH.toFixed(2)} : ${LOW.toFixed(2)};
    float az = atan(toEye.z, toEye.x);
    vec2 size = high > 0.5 ? sizes.zw : sizes.xy, corner = high > 0.5 ? cut.zw : cut.xy, spotAt = high > 0.5 ? spot.zw : spot.xy;
    // An eight-sided card that leaves out the empty corners
    int k = int(position.x * 127.0 + 0.5); float lift = k < 2 || k > 5 ? -1.0 : 1.0, over = (lift > 0.0 ? corner.x : corner.y) - 1.0;
    vec2 at = (k == 1 || k == 2 || k == 5 || k == 6) ? vec2(k < 4 ? 1.0 : -1.0, lift * over) : vec2(k == 0 || k == 3 ? over : -over, lift);
    vec3 across = vec3(sin(az), 0.0, -cos(az)), upward = vec3(-cos(az) * sin(el), cos(el), -sin(az) * sin(el));
    vec3 offset = across * at.x * size.x + upward * at.y * size.y;
    vec3 transformed = root + vec3(offset.x * grown.x, tile.z * grown.y + offset.y * grown.y, offset.z * grown.x);
    float view = mod((az - turned) / 6.28318530718 * ${TURNS}.0 + ${TURNS * 2}.0, ${TURNS}.0), first = floor(view);
    vMix = smoothstep(0.3, 0.7, view - first); vTurn = turned; vTint = vec3(floor(uneven / 1024.0), mod(floor(uneven / 32.0), 32.0), mod(uneven, 32.0)) / 31.0 + 0.5;
    vTint *= 1.0 + 1.8 * uWinter * (1.0 - step(${SMALL.toFixed(2)}, grown.y * tile.z * 2.0)); // rime on low stalks, or a snowed-in bed is a field of dark specks
    vec2 in01 = at * 0.494 + 0.5;
    vA = spotAt + (vec2(first, 0.0) + in01) * tile.xy;
    vB = spotAt + (vec2(mod(first + 1.0, ${TURNS}.0), 0.0) + in01) * tile.xy;
    // The models take over close by
    transformed *= step(uReach.y * 0.86 * (grown.y * tile.z * 2.0 < ${SMALL.toFixed(2)} ? ${SMALL_REACH.toFixed(2)} : 1.0), distance(root.xz, uEye.xz) + 0.001);`;
  const mat = new THREE.MeshLambertMaterial({ alphaToCoverage: true });
  const sheets = { sheetColour: { value: null }, sheetDetail: { value: null }, uForms: forms };
  const show = (s) => {
    sheets.sheetColour.value = s.colour.texture; sheets.sheetDetail.value = s.detail.texture;
    forms.value = models.flatMap((m, i) => { const [a, b] = m.frames, [x0, y0, x1, y1, w, t] = s.spots[i]; return [new THREE.Vector4(a.w, a.h, b.w, b.h), new THREE.Vector4(x0, y0, x1, y1), new THREE.Vector4(...m.corners), new THREE.Vector4(w, t, m.h / 2, 0)]; });
  };
  const FRAG = 'uniform sampler2D sheetColour, sheetDetail; varying vec3 vTint; varying vec2 vA, vB; varying float vMix, vTurn;';
  mat.customProgramCacheKey = () => 'plant picture';
  mat.onBeforeCompile = (s) => {
    share(s); Object.assign(s.uniforms, sheets, { uEdges: edges });
    s.vertexShader = `${VERT}\nuniform vec3 uEye, uSun; uniform vec2 uReach;\n${s.vertexShader}`
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', BODY)
      // Look up shadows on the sunny side, so a tree is not shaded by its own picture.
      .replace('#include <shadowmap_vertex>', 'worldPosition.xyz += uSun * (sizes.x * grown.x + 0.4);\n#include <shadowmap_vertex>');
    s.fragmentShader = `#undef OPAQUE // three r160 would set alpha to 1 and undo the coverage\n${FRAG}\nuniform float uSnow, uWinter, uNight, uEdges;\n${s.fragmentShader}`
      .replace('#include <map_fragment>', `
        vec4 pic = mix(texture2D(sheetColour, vA), texture2D(sheetColour, vB), vMix);
        if (pic.a < 0.08) discard;
        diffuseColor.a = uEdges > 0.5 ? mix(clamp((pic.a - 0.38) / max(fwidth(pic.a), 0.001) + 0.5, 0.0, 1.0), min(1.0, pic.a * 1.5), uWinter) : 1.0;
        if (diffuseColor.a < 0.02 || (uEdges < 0.5 && pic.a < mix(0.38, 0.3, uWinter))) discard;
        vec4 info = mix(texture2D(sheetDetail, vA), texture2D(sheetDetail, vB), vMix);
        pic.rgb /= pic.a; // empty texels are black
        diffuseColor.rgb = pic.rgb * pic.rgb * vTint;
        ${LEAF_TONE}
        vec3 grown = info.xyz * 2.0 - 1.0;
        float ct = cos(vTurn), st = sin(vTurn);
        grown = normalize(vec3(ct * grown.x - st * grown.z, grown.y, st * grown.x + ct * grown.z));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.8, 0.86), uSnow * 0.7 * smoothstep(0.1, 0.8, grown.y));`)
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize((viewMatrix * vec4(grown, 0.0)).xyz); vec3 nonPerturbedNormal = normal;')
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= info.a; reflectedLight.directDiffuse *= 0.12 + 0.56 * info.a; // stands in for boughs shading each other');
    patchLeafLight(s);
  };
  const depth = new THREE.ShaderMaterial({
    uniforms: { ...sheets, ...foliageUniforms }, side: THREE.DoubleSide,
    vertexShader: `${VERT}\nuniform vec3 uEye; uniform vec2 uReach; varying vec2 vDepth; void main() { ${BODY}\ngl_Position = projectionMatrix * viewMatrix * vec4(transformed, 1.0); vDepth = gl_Position.zw; }`,
    fragmentShader: `#include <packing>\n${FRAG}\nvarying vec2 vDepth;
      void main() { if (mix(texture2D(sheetColour, vA).a, texture2D(sheetColour, vB).a, vMix) < 0.4) discard; gl_FragColor = packDepthToRGBA(0.5 * vDepth.x / vDepth.y + 0.5); }`
  });
  const group = new THREE.Group(), wide = new THREE.Group(); // wide: all of a sort at once, for the map from high up
  let start = 0;
  const lay = (from, count, box, sort, into) => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', position); g.setIndex(index);
    g.setAttribute('place', new THREE.InterleavedBufferAttribute(buffer, 4, from * 8, true)); g.setAttribute('form', new THREE.InterleavedBufferAttribute(buffer, 4, from * 8 + 4, true));
    g.instanceCount = count;
    g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, mat);
    Object.assign(mesh, { castShadow: true, receiveShadow: true, customDepthMaterial: depth, renderOrder: 2 });
    mesh.onBeforeShadow = (r, o, c, sun) => { if (sun.right < 40 && !far.reaches) g.instanceCount = 0; };
    mesh.onAfterShadow = () => { g.instanceCount = count; };
    mesh.userData.sort = sort;
    into.add(mesh);
  };
  const sorts = SORTS.map(() => ({ from: Infinity, count: 0, box: new THREE.Box3() }));
  for (const { sort, list } of [...groups.values()].sort((a, b) => a.sort - b.sort)) {
    const box = new THREE.Box3(), a = V(0, 0, 0);
    list.forEach((i, k) => {
      all.set([x[i] * 20, y[i] * 100, z[i] * 20, (((turn[i] / 6.28318530718) % 1 + 1) % 1) * 31415, sx[i] * 4096, sy[i] * 4096, model[i], tintOf(i)].map(Math.round), (start + k) * 8);
      box.expandByPoint(a.set(x[i], y[i], z[i])); box.expandByPoint(a.setY(y[i] + h[i] * 1.1));
    });
    box.expandByScalar(8);
    lay(start, list.length, box, sort, group);
    const all_ = sorts[sort];
    all_.from = Math.min(all_.from, start); all_.count += list.length; all_.box.union(box);
    start += list.length;
  }
  sorts.forEach(({ from, count, box }, sort) => { if (count) lay(from, count, box, sort, wide); });
  const far = { group, wide, show, reaches: true }; // reaches: is the sun so low that they throw shadows as far as the walker?
  return far;
}

// --------------------------------------------------------------------------- the woods

/**
 * One season's leaves. Loaded as bitmaps, not through a canvas, which would blacken the colour under transparent
 * texels. Simpler graphics do without the largest size.
 */
async function loadSheet(name) {
  const small = quality.detail < 0.9, options = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  const fetched = (tail, more) => new THREE.ImageBitmapLoader().setOptions({ ...options, ...more }).loadAsync(`./textures/foliage_${name}${tail}.webp`);
  const [full, strip, tilt] = await Promise.all([small ? null : fetched(''), fetched('_m'), fetched('_n', small ? { resizeWidth: 640, resizeHeight: 640, resizeQuality: 'medium' } : {})]);
  // The smaller mips come ready made (see build_leaves.py), stacked under each other.
  const levels = full ? [full] : [];
  for (let y = 0, w = strip.width; y + w <= strip.height; y += w, w /= 2) levels.push(createImageBitmap(strip, 0, y, w, w, options));
  const chain = await Promise.all(levels);
  const [map, normal] = [chain[0], tilt].map((image) => {
    const t = new THREE.Texture(image);
    t.flipY = false;
    t.anisotropy = small ? 2 : 8;
    t.needsUpdate = true;
    return t;
  });
  map.mipmaps = chain;
  map.generateMipmaps = false;
  map.colorSpace = THREE.SRGBColorSpace;
  const close = () => { for (const image of [strip, tilt, ...chain]) image.close(); };
  let left = 2;
  map.onUpdate = normal.onUpdate = () => { if (!--left) close(); }; // both are on the graphics card
  return { map, normal, dispose() { map.dispose(); normal.dispose(); close(); } };
}

const ROOMS = [130, 260, 700];

/** The plants close to the walker, as models. What the camera sees and what throws a shadow are listed separately. */
function createStand(plants, models, sheet, barkMap, barkNormal) {
  const group = new THREE.Group(), leaves = leafMaterial(sheet.map), leafShadow = leafDepth(sheet.map), outlines = leafMask(sheet.map), barks = barkMaterial(barkMap, barkNormal);
  const beyond = new THREE.Sphere(V(0, 0, 0), 1); // up towards the sun: inside every shadow map, and nearly never in the picture
  const kinds = models.map((m) => {
    const make = (g, mat, room) => {
      const mesh = new THREE.InstancedMesh(g, mat, room);
      Object.assign(mesh, { frustumCulled: false, boundingSphere: anywhere, receiveShadow: true, count: 0, visible: false });
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(mesh);
      return mesh;
    };
    const part = (range) => { if (!m.leaves) return null; const g = new THREE.BufferGeometry(); Object.assign(g.attributes, m.leaves.attributes); g.setIndex(m.leaves.index); g.userData.range = range; g.boundingSphere = new THREE.Sphere(V(0, m.h / 2, 0), m.h / 2 + m.reach); return g; }; // the leaves' own places are not in metres
    const wood = (l) => m.wood[Math.min(l, m.wood.length - 1)];
    const own = m.spec.shrub || m.spec.stems; // close by their leaves part, so their stems must go as well
    const pair = (w, l, wmat, lmat, room) => {
      const out = [make(w, wmat, room), l && make(l, lmat, room)];
      if (l && !own) out[1].instanceMatrix = out[0].instanceMatrix;
      return out;
    };
    const drawn = [1, 0.94, LESS].map((range, l) => pair(wood(l), part(range), barks, leaves, ROOMS[l]));
    for (const [l, pairs] of drawn.entries()) for (const mesh of pairs) if (mesh) { mesh.setColorAt(0, new THREE.Color()); mesh.instanceColor.setUsage(THREE.DynamicDrawUsage); mesh.renderOrder = mesh === pairs[1] ? 2 : l < 2 ? -2.5 : 1; }
    for (const [l, [, mesh]] of drawn.entries()) if (mesh) { const outline = make(mesh.geometry, outlines, 1); outline.instanceMatrix = mesh.instanceMatrix; outline.renderOrder = -3 + l * 0.1; mesh.userData.outline = outline; }
    // Shadows need no near wood. Each list begins with the plants whose shadow falls into the sharp map.
    const casting = [1, LESS].map((range, l) => pair(wood(l + 1), part(range), barks, leaves, l ? ROOMS[2] : ROOMS[1]));
    for (const pairs of casting) for (const mesh of pairs) if (mesh) {
      Object.assign(mesh, { castShadow: true, receiveShadow: true, frustumCulled: true, boundingSphere: beyond, instanceColor: drawn[0][+(mesh === pairs[1])].instanceColor }); // alike in all that decides which program is used
      if (mesh === pairs[1]) mesh.customDepthMaterial = leafShadow;
      castOnly(mesh, (sun) => (sun.right < 40 ? mesh.userData.close : mesh.userData.all));
    }
    return { m, own, drawn, casting };
  });
  /** Bare crowns also need fewer cards, near and far. */
  const thinOut = (winter) => {
    for (const { m, drawn, casting } of kinds) for (const [, mesh] of [...drawn, ...casting]) if (mesh) {
      const { range } = mesh.geometry.userData, thin = thinned(m, winter);
      mesh.geometry.setDrawRange(0, Math.ceil(m.sprays * (range === LESS ? range * thin : Math.min(range, thin))) * 12);
    }
  };
  thinOut(false);

  // --- who is near
  const at = V(Infinity, 0, 0), ahead = V(0, 0, 0), sun = V(0, 1, 0), dummy = new THREE.Object3D(), axis = V(0, 0, 0), lean = new THREE.Quaternion(), colour = new THREE.Color();
  const bark = models.map((m) => barkTint(m.spec)), green = models.map((m) => m.spec.leaf), twig = [0.9, 0.9, 0.9];
  const limit = 1600, who = new Int32Array(limit), off = new Float32Array(limit), mats = new Float32Array(limit * 16), NOTHING = new Float32Array(16);
  const frustum = new THREE.Frustum(), ball = new THREE.Sphere(), m4 = new THREE.Matrix4(), right = V(0, 0, 0), up = V(0, 0, 0), centre = V(0, 0, 0), look = V(0, 0, 0);
  let found = 0, bare = false, near = 0, mid = 0, fov = 0;
  function search(eye) {
    at.copy(eye);
    const list = [];
    plants.around(eye.x, eye.z, mid + 4, (i) => {
      const d = Math.hypot(plants.x[i] - eye.x, plants.z[i] - eye.z);
      if (d <= mid * models[plants.model[i]].far + 4) list.push([d, i]);
    });
    list.sort((a, b) => a[0] - b[0]);
    found = Math.min(limit, list.length);
    for (let k = 0; k < found; k++) {
      const [d, i] = list[k], { x, y, z, sx, sy, lx, lz, turn } = plants;
      who[k] = i; off[k] = d;
      dummy.position.set(x[i], y[i], z[i]);
      dummy.quaternion.setFromAxisAngle(UP, -turn[i]);
      if (lx[i] || lz[i]) dummy.quaternion.premultiply(lean.setFromAxisAngle(axis.set(lz[i], 0, -lx[i]).normalize(), Math.hypot(lx[i], lz[i]))); // towards (lx, lz)
      dummy.scale.set(sx[i], sy[i], sx[i]);
      dummy.updateMatrix();
      dummy.matrix.toArray(mats, k * 16);
    }
  }
  const put = (pairs, k, room, hidden) => {
    const [wood, foliage] = pairs, n = wood.userData.n;
    if (n >= room) return -1;
    const m = mats.subarray(k * 16, k * 16 + 16);
    wood.instanceMatrix.array.set(hidden ? NOTHING : m, n * 16);
    if (foliage && foliage.instanceMatrix !== wood.instanceMatrix) foliage.instanceMatrix.array.set(m, n * 16);
    wood.userData.n = n + 1;
    return n;
  };
  /** Lists what is in view, with a margin, and what throws shadows into it. */
  function gather(camera, sunDir) {
    camera.getWorldDirection(ahead); sun.copy(sunDir); fov = camera.projectionMatrix.elements[5];
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    right.set(0, 1, 0).cross(sun).normalize(); up.crossVectors(sun, right);
    centre.copy(ahead).setY(0).normalize().multiplyScalar(12.6).add(at);
    beyond.center.copy(at).addScaledVector(sun, 400);
    for (const { drawn, casting } of kinds) for (const [w] of [...drawn, ...casting]) w.userData.n = w.userData.close = 0;
    const late = [];
    for (let k = 0; k < found; k++) {
      const i = who[k], model = plants.model[i], m = models[model], { own, drawn, casting } = kinds[model], d = off[k] / m.far, l = d < near * FULL ? 0 : d < near ? 1 : 2, h = plants.h[i], size = h * 0.5 + m.reach * plants.sx[i];
      const hidden = own && off[k] < 3.4;
      ball.center.set(plants.x[i], plants.y[i] + h * 0.5, plants.z[i]); ball.radius = size + 2.5 + off[k] * 0.1;
      if (frustum.intersectsSphere(ball)) {
        let level = l;
        while (level < 2 && drawn[level][0].userData.n >= ROOMS[level]) level++;
        const [wood, foliage] = drawn[level], n = put(drawn[level], k, ROOMS[level], hidden);
        if (n >= 0) {
          wood.setColorAt(n, bark[model]);
          if (foliage) { const t = plants.tint(i), c = leafless(m.spec, bare) ? twig : green[model]; foliage.setColorAt(n, colour.setRGB(t[0] * c[0], t[1] * c[1], t[2] * c[2])); }
        }
      }
      ball.center.sub(centre);
      const inside = Math.abs(ball.center.dot(right)) < 28 + size && Math.abs(ball.center.dot(up)) < 28 + size;
      if (inside) put(casting[+(l > 1)], k, l > 1 ? ROOMS[2] : ROOMS[1], hidden); else late.push(k);
    }
    for (const { casting } of kinds) for (const [w] of casting) w.userData.close = w.userData.n;
    for (const k of late) { const i = who[k], m = models[plants.model[i]], l = off[k] / m.far < near ? 0 : 1; put(kinds[plants.model[i]].casting[l], k, l ? ROOMS[2] : ROOMS[1], false); }
    for (const { drawn, casting } of kinds) {
      for (const pairs of [...drawn, ...casting]) {
        const { n, close } = pairs[0].userData;
        for (const mesh of pairs) {
          if (!mesh) continue;
          mesh.visible = n > 0 && mesh.geometry.index?.count > 0;
          if (mesh.userData.outline) mesh.userData.outline.visible = mesh.visible;
          if (!n) continue;
          mesh.count = n;
          const { outline } = mesh.userData;
          if (outline) outline.count = n;
          if (mesh.castShadow) Object.assign(mesh.userData, { close, all: n });
          for (const a of [mesh.instanceMatrix, !mesh.castShadow && mesh.instanceColor]) if (a) { // casters borrow the colours of the drawn ones: their count must not cut those short
             a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
        }
      }
    }
  }
  return {
    group,
    season(sheet_, winter) { bare = winter; leaves.map = leafShadow.uniforms.map.value = outlines.uniforms.map.value = sheet_.map; thinOut(winter); at.set(Infinity, 0, 0); },
    /** near and mid: metres. */
    update(eye, camera, sunDir, near_, mid_) {
      const moved = near !== near_ || mid !== mid_;
      near = near_; mid = mid_;
      const far = moved || at.distanceTo(eye) > 2.5;
      if (far) search(eye);
      if (far || look.copy(camera.getWorldDirection(look)).dot(ahead) < 0.9965 || sun.dot(sunDir) < 0.9999 || fov !== camera.projectionMatrix.elements[5]) gather(camera, sunDir);
    }
  };
}

export async function createFoliage(renderer) {
  const t0 = performance.now(), loader = new THREE.TextureLoader(), bake = createDarkroom(renderer, quality.detail < 0.9 ? 2 / 3 : 1);
  const [plants, raw, summer, barkMap, barkNormal] = await Promise.all([loadPlants(), grown, loadSheet('summer'), loader.loadAsync('./textures/foliage_bark.jpg'), loader.loadAsync('./textures/foliage_bark_n.jpg')]);
  const t1 = performance.now();
  for (const t of [barkMap, barkNormal]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; }
  barkMap.colorSpace = THREE.SRGBColorSpace;
  const geometry = (a) => {
    if (!a) return null;
    const g = new THREE.BufferGeometry(), add = (name, size, normalized = false) => a[name]?.length && g.setAttribute(name, new THREE.BufferAttribute(a[name], size, normalized));
    if (a.card) { add('hinge', 4, true); add('card', 4, true); add('normal', 4, true); add('along', 4, true); add('aside', 4, true); add('uv', 2, true); } else { add('position', 3); add('normal', 4, true); add('uv', 2); }
    g.setIndex(new THREE.BufferAttribute(a.index, 1));
    return g;
  };
  const models = raw.map((m) => ({ ...m, spec: KINDS[m.kind], far: m.h < SMALL ? SMALL_REACH : 1, wood: m.wood.map(geometry), sprays: m.leaves ? m.leaves.index.length / 12 : 0, leaves: geometry(m.leaves && { ...m.leaves, hinge: m.leaves.position }) }));

  // Which model stands for each plant, how it is stretched and turned, and what ground it stands on
  const { n, x, z, h, r, kind, turn } = plants, y = new Float32Array(n), sx = new Float32Array(n), sy = new Float32Array(n), model = new Uint8Array(n), tints = new Uint16Array(n);
  const sizesOf = KINDS.map((_, k) => models.map((m, i) => i).filter((i) => models[i].kind === k));
  for (let i = 0; i < n; i++) {
    if (i < plants.trees && h[i] <= 1.5) { model[i] = 255; continue; }
    const rand = Math.abs(Math.sin((Math.round(x[i] * 10) / 10) * 12.9898 + (Math.round(z[i] * 10) / 10) * 78.233) * 43758.5453) % 1; // the same for ever, so not from rounded floats
    const own = sizesOf[kind[i]].reduce((a, b) => (Math.abs(Math.log(models[b].h / h[i])) < Math.abs(Math.log(models[a].h / h[i])) ? b : a)), m = models[own];
    model[i] = own; y[i] = groundAt(x[i], z[i]);
    sx[i] = Math.max(0.35, r[i] / m.r); sy[i] = h[i] / m.h;
    if (Number.isNaN(turn[i])) turn[i] = rand * 6.2832;
    const c = plants.tint[i], k = 0.88 + ((rand * 71) % 1) * 0.22, much = KINDS[kind[i]].shrub ? 0.2 : 0.45;
    const five = (v) => Math.max(0, Math.min(31, Math.round((k * Math.min(1.35, Math.max(0.62, 1 + (v / 8 - 1) * much)) - 0.5) * 31))); // five bits a channel, 0.5 to 1.5
    tints[i] = (five(c >> 8) << 10) | (five((c >> 4) & 15) << 5) | five(c & 15);
  }
  // A grid over the land: the plants of cell c are order[first[c]] up to order[first[c + 1]]
  const CELL = 24, X0 = -1500, Z0 = -1300, W = 130, H = 110, first = new Uint32Array(W * H + 1), order = new Uint32Array(n);
  const cellOf = (i) => Math.max(0, Math.min(H - 1, Math.floor((z[i] - Z0) / CELL))) * W + Math.max(0, Math.min(W - 1, Math.floor((x[i] - X0) / CELL)));
  for (let i = 0; i < n; i++) if (model[i] !== 255) first[cellOf(i) + 1]++;
  for (let c = 0; c < W * H; c++) first[c + 1] += first[c];
  const next = first.slice();
  for (let i = 0; i < n; i++) if (model[i] !== 255) order[next[cellOf(i)]++] = i;
  const around = (px, pz, R, visit) => {
    const i0 = Math.max(0, Math.floor((px - R - X0) / CELL)), i1 = Math.min(W - 1, Math.floor((px + R - X0) / CELL)), j1 = Math.min(H - 1, Math.floor((pz + R - Z0) / CELL));
    for (let j = Math.max(0, Math.floor((pz - R - Z0) / CELL)); j <= j1; j++) for (let k = first[j * W + i0]; k < first[j * W + i1 + 1]; k++) visit(order[k]);
  };
  const shade = [0, 0, 0], tint = (i) => { const t = tints[i]; shade[0] = (t >> 10) / 31 + 0.5; shade[1] = ((t >> 5) & 31) / 31 + 0.5; shade[2] = (t & 31) / 31 + 0.5; return shade; };
  const placed = { n, trees: plants.trees, x, y, z, h, lx: plants.lx, lz: plants.lz, sx, sy, model, turn, around, tint };

  const t2 = performance.now();
  const season = { name: 'summer', sheet: summer, pictures: bake(models, summer, barkMap, false) };
  let wanted = 'summer', turned = false;
  foliageUniforms.uLeafNormal.value = summer.normal;
  const group = new THREE.Group(), pictures = pictureMeshes(placed, models, (i) => tints[i]), stand = createStand(placed, models, summer, barkMap, barkNormal);
  group.add(pictures.group, stand.group, pictures.wide);
  group.userData.models = models;
  group.userData.ms = [t0, t1, t2, performance.now()].map(Math.round);

  pictures.show(season.pictures);
  let changing = Promise.resolve();
  /** Deciduous trees drop their leaves for snow. Only one season's sheets and pictures are kept. */
  function setSeason(name) {
    wanted = name;
    changing = changing.then(async () => { // one after the other, and only the last that was asked for
      if (wanted !== name || season.name === name) return;
      const sheet = await loadSheet(name), winter = name === 'winter', made = bake(models, sheet, barkMap, winter), { sheet: old, pictures: gone } = season;
      Object.assign(season, { name, sheet, pictures: made });
      foliageUniforms.uWinter.value = +winter;
      foliageUniforms.uLeafNormal.value = sheet.normal;
      pictures.show(made);
      stand.season(sheet, winter);
      old.dispose(); gone.colour.dispose(); gone.detail.dispose();
      turned = true;
    });
  }
  onQualityChange(() => { turned = true; });
  let last;
  const seen = V(Infinity, 0, 0);
  function update({ mode, eye, now, sunDir, camera, pxPerMetre }) {
    const walk = mode === 'walk', near = NEAR * quality.detail, mid = MID * (quality.detail < 1 ? quality.detail * 0.85 : 1);
    foliageUniforms.uTime.value = now / 1000;
    if (sunDir) foliageUniforms.uSun.value.copy(sunDir);
    foliageUniforms.uReach.value.set(walk ? near : 0, walk ? mid : 0);
    foliageUniforms.uEye.value.copy(eye);
    stand.group.visible = walk;
    if (walk) stand.update(eye, camera, foliageUniforms.uSun.value, near, mid);
    const changed = mode !== last || turned, high = !walk && pxPerMetre < 2.4;
    pictures.wide.visible = high; pictures.group.visible = !high;
    if (high) for (const mesh of pictures.wide.children) mesh.visible = mesh.userData.sort < 2 || pxPerMetre > 0.9; // the smallest would be less than a pixel
    if (changed || seen.distanceTo(eye) > 5) {
      seen.copy(eye);
      for (const mesh of pictures.group.children) {
        const { boundingSphere: s, boundingBox: b } = mesh.geometry, d = Math.hypot(Math.max(0, b.min.x - eye.x, eye.x - b.max.x), Math.max(0, b.min.z - eye.z, eye.z - b.max.z));
        mesh.visible = !walk || d < SORTS[mesh.userData.sort].reach * quality.reach;
        mesh.renderOrder = 2 + Math.min(0.9, s.center.distanceTo(eye) / 4000); // near ones first: they hide the rest
      }
    }
    const u = foliageUniforms.uSun.value;
    pictures.reaches = (24 * Math.hypot(u.x, u.z)) / Math.max(0.05, u.y) > mid * 0.86 - 38;
    turned = false;
    last = mode;
    return changed;
  }
  /** Is there a trunk within reach of a point? */
  const trunkAt = (px, pz, R) => {
    let hit = false;
    around(px, pz, 1.5, (i) => { if (h[i] > 3.2 && !KINDS[models[model[i]].kind].shrub && Math.hypot(x[i] - px, z[i] - pz) < 0.05 + h[i] * 0.014 + R) hit = true; });
    return hit;
  };
  return { group, update, trunkAt, setNight: (k) => { foliageUniforms.uNight.value = k; }, setWeather: (w) => { foliageUniforms.uSnow.value = w === 'snow' ? 1 : 0; setSeason(w === 'snow' ? 'winter' : 'summer'); } };
}

// --------------------------------------------------------------------------- grass blades

// Two sorts of tuft: fine ones close by, and from there on coarser ones, thinning out with distance while they widen.
const CLOSE = 4.6, THIN_FROM = 12, BLADE_REACH = 26; // metres
const TURF = [{ cell: 0.072, tile: 2.5, room: 1300 }, { cell: 0.115, tile: 6, room: 2900 }]; // spacing of tufts, side of a patch, most tufts in one

/** A tuft of tapering blades that curve over, some stiff and tall, some lying nearly flat. fine: three-sided blades for close by. */
function tuftGeometry(seed, blades, wide, spread, fine) {
  const rand = seeded(seed), position = [], uv = [], index = [];
  for (let i = 0; i < blades; i++) {
    const a = rand() * 6.2832, d = Math.sqrt(rand()) * spread, x = Math.cos(a) * d, z = Math.sin(a) * d, t = rand() * 6.2832, at = position.length / 3, tone = rand();
    const w = wide * (0.7 + rand() * 0.6), h = 0.4 + rand() * rand() * 0.75, lean = 0.012 + rand() * rand() * 0.09;
    const px = Math.cos(t) * w, pz = Math.sin(t) * w, lx = -Math.sin(t) * lean, lz = Math.cos(t) * lean;
    for (const [k, side] of fine ? [[0, 1], [0.55, 0.85]] : [[0, 1]]) {
      for (const s of [-1, 1]) { position.push(x + s * px * side + lx * k * k, h * k, z + s * pz * side + lz * k * k); uv.push(k, tone); }
    }
    position.push(x + lx, h * 0.96, z + lz); uv.push(1, tone);
    index.push(...(fine ? [at, at + 1, at + 2, at + 1, at + 3, at + 2, at + 2, at + 3, at + 4] : [at, at + 1, at + 2]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); // lit like the lawn beneath
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** Grass and fallen leaves around the walker, wherever the ground is that kind of ground. */
export function createGrass() {
  const group = new THREE.Group(), turf = new THREE.Group();
  group.add(turf);
  const blade = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  const span = { value: new THREE.Vector3(BLADE_REACH, 1, CLOSE) }; // how far tufts reach, the share of them that is drawn, how far the fine ones reach
  const cut = (uFine) => (s) => {
    share(s);
    s.uniforms.uSpan = span; s.uniforms.uFine = { value: uFine };
    s.vertexShader = `uniform float uTime; uniform vec3 uEye; uniform vec3 uSpan; uniform float uFine; varying vec2 vBlade; varying vec3 vGrass; attribute vec4 spot, form, lie;\n${s.vertexShader}`
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(lie.x, sqrt(max(0.0, 1.0 - lie.x * lie.x - lie.y * lie.y)), lie.y);')
      .replace('#include <begin_vertex>', `
        vBlade = uv;
        float lit = 1.32 + 0.42 * (lie.w * 0.5 + 0.5), straw = lie.z * 0.5 + 0.5;
        vGrass = vec3(0.060 + 0.055 * straw, 0.108 + 0.022 * straw, 0.031 + 0.01 * straw) * lit;
        // spot: millimetres from the corner of the patch, and an even random number; form: turn, width, height, another
        vec3 stand = spot.xyz * ${(WHOLE / 1000).toFixed(3)}, root = stand + modelMatrix[3].xyz;
        float rank = form.w, away = distance(root.xz, uEye.xz), rim = away + (spot.w - 0.5) * 3.0; // the rings run into each other
        float far = smoothstep(${(THIN_FROM - 1.5).toFixed(1)}, ${(THIN_FROM + 1.5).toFixed(1)}, away);
        float shown = step(uSpan.z, rim) * step(rim, uSpan.x) * step(rank, mix(1.0, 0.3, far) * uSpan.y), wide = mix(1.07, 1.5, far) / sqrt(uSpan.y);
        if (uFine > 0.5) { shown = step(rim, uSpan.z) * step(rank, uSpan.y); wide = 1.0 / sqrt(uSpan.y); }
        float a = form.x * 6.28318530718, ca = cos(a), sa = sin(a);
        vec3 transformed = position * vec3(form.y * 4.0, form.z, form.y * 4.0) * vec3(wide, 1.0, wide);
        float gust = sin(uTime * 1.7 + root.x * 0.6 + root.z * 0.4) + 0.5 * sin(uTime * 3.9 + root.x * 2.1);
        transformed.xz += vec2(0.016, 0.01) * gust * uv.x * uv.x * form.y * 4.0;
        transformed.y *= 1.0 - smoothstep(uSpan.x * 0.35, uSpan.x, away);
        transformed = (vec3(ca * transformed.x + sa * transformed.z, transformed.y, ca * transformed.z - sa * transformed.x) + stand) * shown;`);
    s.fragmentShader = `uniform float uSnow, uNight; varying vec2 vBlade; varying vec3 vGrass;\n${s.fragmentShader}`
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = 0.12; // blades must not shade each other: see atmosphere.js')
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <color_fragment>', `
        // Where a thin blade only grazes a pixel, its values are extrapolated past its ends: black or glaring dots.
        vec2 along = clamp(vBlade, 0.0, 1.0);
        diffuseColor.rgb = vGrass * mix(0.38, 1.3, along.x) * (0.8 + 0.4 * along.y); // dark at the root
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.6, 1.12, 0.8), step(0.9, along.y) * along.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.88), uSnow * 0.85);
        ${LEAF_TONE}`);
    patchLeafLight(s);
  };
  const fine = blade.clone();
  blade.onBeforeCompile = cut(0); fine.onBeforeCompile = cut(1);
  for (const mat of [blade, fine]) mat.customProgramCacheKey = () => 'grass';
  const tufts = [tuftGeometry(11, 16, 0.0027, 0.075, true), tuftGeometry(377, 10, 0.0042, 0.12, false)];

  const litterMap = new THREE.TextureLoader().load('./textures/scene_litter.webp');
  litterMap.colorSpace = THREE.SRGBColorSpace;
  const leafMat = new THREE.MeshLambertMaterial({ map: litterMap, alphaTest: 0.5, side: THREE.DoubleSide });
  leafMat.onBeforeCompile = (s) => {
    s.vertexShader = `attribute float pick;\n${s.vertexShader}`.replace('#include <uv_vertex>', 'vMapUv = (uv + vec2(mod(pick, 4.0), floor(pick / 4.0))) * vec2(0.25, 0.5);');
  };
  const leafCard = new THREE.PlaneGeometry(1, 1, 2, 2).rotateX(-Math.PI / 2);
  for (let i = 0, p = leafCard.attributes.position; i < p.count; i++) p.setY(i, 0.16 * (Math.abs(p.getX(i)) + p.getZ(i) * p.getZ(i))); // curled
  leafCard.computeVertexNormals();
  const LITTER = 1400, litter = new THREE.InstancedMesh(leafCard, leafMat, LITTER);
  litter.setColorAt(0, new THREE.Color());
  Object.assign(litter, { frustumCulled: false, boundingSphere: anywhere, receiveShadow: true, count: 0 });
  leafCard.setAttribute('pick', new THREE.InstancedBufferAttribute(new Float32Array(LITTER), 1));
  group.add(litter);

  const hash = (i, j) => Math.abs(Math.sin(i * 127.1 + j * 311.7) * 43758.5453) % 1;
  const noise = (x, z) => { // smooth 0..1
    const i = Math.floor(x), j = Math.floor(z), f = x - i, g = z - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
    return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
  };

  // --- patches of turf: grown one at a time, a little each frame, and kept while the walker is about
  const patches = new Map(), spare = [[], []], work = TURF.map(({ room }) => ({ order: new Uint32Array(room), spot: new Int16Array(room * 4), form: new Uint8Array(room * 4), lie: new Int8Array(room * 4) }));
  function newPatch(sort) {
    const { room, tile } = TURF[sort], g = new THREE.InstancedBufferGeometry();
    for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, tufts[sort].attributes[k]);
    g.setIndex(tufts[sort].index);
    g.setAttribute('spot', new THREE.InstancedBufferAttribute(new Int16Array(room * 4), 4, true));
    g.setAttribute('form', new THREE.InstancedBufferAttribute(new Uint8Array(room * 4), 4, true));
    g.setAttribute('lie', new THREE.InstancedBufferAttribute(new Int8Array(room * 4), 4, true));
    g.boundingSphere = new THREE.Sphere(V(tile / 2, 0, tile / 2), tile);
    const mesh = new THREE.Mesh(g, sort ? blade : fine);
    Object.assign(mesh, { receiveShadow: true, visible: false });
    turf.add(mesh);
    return mesh;
  }
  /** Plants one patch, a row of candidates between pauses. The spots are a fixed grid, so tufts stay put. */
  function* sow(patch) {
    const { sort, i: ti, j: tj } = patch, { cell, tile, room } = TURF[sort], x0 = ti * tile, z0 = tj * tile, y0 = groundAt(x0 + tile / 2, z0 + tile / 2);
    const near = sort === 0, w = work[sort], i0 = Math.ceil(x0 / cell), i1 = Math.ceil((x0 + tile) / cell), j0 = Math.ceil(z0 / cell), j1 = Math.ceil((z0 + tile) / cell);
    // Slope of the ground, every half metre
    const S = 0.5, side = Math.ceil(tile / S) + 1, slopes = new Float32Array(side * side * 3);
    let n = 0, lawn = false, low = 0, high = 0;
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const h = hash(i, j), h2 = (h * 971.3) % 1, h3 = (h * 7919.7) % 1, x = (i + h) * cell, z = (j + h2) * cell, kind = Streets.surfaceKindAt(x, z);
        if (kind !== 'grass' && kind !== 'woods') continue;
        const wild = kind === 'woods';
        if ((wild && h3 < 0.55) || n >= room) continue;
        if (!lawn) { // something grows here after all
          lawn = true;
          for (let b = 0, k = 0; b < side; b++) for (let a = 0; a < side; a++, k += 3) {
            const px = x0 + a * S, pz = z0 + b * S, y = groundAt(px, pz), gx = (groundAt(px + 0.5, pz) - y) * 2, gz = (groundAt(px, pz + 0.5) - y) * 2, steep = Math.abs(gx) + Math.abs(gz);
            const run = (dx, dz) => { const e = groundAt(px + dx, pz + dz) - y, f = y - groundAt(px - dx, pz - dz); return e * f > 0 ? Math.min(Math.abs(e), Math.abs(f)) / 1.5 : 0; }; // a step beside a wall is no bank
            slopes[k] = gx; slopes[k + 1] = gz; slopes[k + 2] = steep < 0.2 || steep > 1.5 ? 0 : Math.min(1, Math.max(0, (Math.hypot(run(1.5, 0), run(0, 1.5)) - 0.45) * 5)); // mowers manage one in two, nobody mows a steeper bank
          }
        }
        const s = (Math.max(0, Math.min(side - 1, Math.floor((z - z0) / S))) * side + Math.max(0, Math.min(side - 1, Math.floor((x - x0) / S)))) * 3, gx = slopes[s], gz = slopes[s + 1];
        if (Math.abs(gx) + Math.abs(gz) > 1.5) continue; // a wall stands on this step
        const patchy = noise(x * 0.7, z * 0.7), tone = noise(x * 3.1, z * 3.1), rough = wild ? 0 : slopes[s + 2], y = groundAt(x, z) - 0.006 - y0, k = 1 / Math.hypot(gx, 1, gz);
        const tall = wild ? 0.16 + 0.3 * h2 * h2 : 0.036 + 0.026 * h2 + 0.034 * tone * tone + 0.03 * Math.max(0, patchy - 0.6) + rough * (0.12 + 0.26 * h2 * patchy);
        const dry = Math.min(1, (Streets.macroAt?.(x, z)?.dry ?? 0.3) * 0.7 + patchy * 0.35), straw = Math.min(1, dry + rough * 0.18);
        w.spot.set([(x - x0) * 1000, y * 1000, (z - z0) * 1000, h3 * 32767], n * 4);
        w.form.set([((h3 * 40) / 6.28318530718 % 1) * 255, (1 + rough) * 63.75, Math.min(1, tall) * 255, ((h * 3571.9) % 1) * 255], n * 4);
        w.lie.set([-gx * k * 127, -gz * k * 127, straw * 254 - 127, tone * 254 - 127], n * 4);
        low = Math.min(low, y); high = Math.max(high, y + 0.6);
        n++;
      }
      yield;
    }
    patch.count = n;
    if (!n) return;
    const mesh = (patch.mesh = spare[sort].pop() ?? newPatch(sort)), g = mesh.geometry, { spot, form, lie } = g.attributes;
    // Those that go first with distance come last
    const order = w.order.subarray(0, n).map((_, k) => w.form[k * 4 + 3] * 65536 + k).sort();
    patch.ranks = new Uint16Array(17); // how many tufts have a rank up to k / 16
    order.forEach((v, k) => { const o = (v & 65535) * 4; for (const [to, from] of [[spot, w.spot], [form, w.form], [lie, w.lie]]) for (let c = 0; c < 4; c++) to.array[k * 4 + c] = from[o + c]; patch.ranks[Math.min(16, Math.floor((v >>> 16) / 16) + 1)] = k + 1; });
    for (let k = 1; k < 17; k++) patch.ranks[k] = Math.max(patch.ranks[k], patch.ranks[k - 1]);
    for (const a of [spot, form, lie]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    g.boundingSphere.center.y = (low + high) / 2; g.boundingSphere.radius = Math.hypot(tile * 0.71 + 0.2, (high - low) / 2 + 0.1);
    mesh.position.set(x0, y0, z0); mesh.updateMatrixWorld();
  }
  let job = null, queue = [];
  const plan = V(Infinity, 0, 0);
  /** Which patches are wanted here, the nearest first; the rest are put by. */
  function survey(eye) {
    plan.copy(eye);
    const wanted = new Set();
    queue = [];
    TURF.forEach(({ tile }, sort) => {
      const R = (sort ? span.value.x : span.value.z) + 3;
      for (let i = Math.floor((eye.x - R) / tile); i <= (eye.x + R) / tile; i++) for (let j = Math.floor((eye.z - R) / tile); j <= (eye.z + R) / tile; j++) {
        const d = Math.hypot(Math.max(0, i * tile - eye.x, eye.x - (i + 1) * tile), Math.max(0, j * tile - eye.z, eye.z - (j + 1) * tile));
        if (d > R) continue;
        const key = `${sort}_${i}_${j}`;
        wanted.add(key);
        if (!patches.has(key)) queue.push({ key, sort, i, j, d, mesh: null, count: 0 });
      }
    });
    for (const [key, p] of patches) if (!wanted.has(key)) { patches.delete(key); if (p.mesh) { p.mesh.visible = false; spare[p.sort].push(p.mesh); } }
    if (job && !wanted.has(job.patch.key)) job = null;
    queue = queue.filter((p) => p.key !== job?.patch.key).sort((a, b) => a.d - b.d);
  }
  function grow(budget) {
    const until = performance.now() + budget;
    while (job || queue.length) {
      if (!job) { const patch = queue.shift(); job = { patch, steps: sow(patch) }; }
      if (job.steps.next().done) { patches.set(job.patch.key, job.patch); job = null; }
      if (performance.now() > until) break;
    }
  }

  const fallen = V(Infinity, 0, 0), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s3 = new THREE.Vector3(), v3 = new THREE.Vector3(), colour = new THREE.Color();
  /** A few fallen leaves, more under trees. */
  function scatter(eye) {
    fallen.copy(eye);
    litter.count = 0;
    const cell = 0.42, R = 13;
    for (let i = Math.floor((eye.x - R) / cell); i <= (eye.x + R) / cell; i++) {
      for (let j = Math.floor((eye.z - R) / cell); j <= (eye.z + R) / cell; j++) {
        const h = hash(i + 0.5, j - 0.5), n = litter.count;
        if (h > 0.315 || n >= LITTER) continue;
        const h2 = (h * 613.7) % 1, x = (i + h) * cell, z = (j + h2) * cell;
        if (Math.hypot(x - eye.x, z - eye.z) > R || h > 0.015 + (Streets.macroAt?.(x, z)?.litter ?? 0.2) * 0.3) continue;
        const kind = Streets.surfaceKindAt(x, z);
        if (kind === 'water' || kind === 'road') continue;
        const s = 0.055 + 0.05 * h2;
        litter.setMatrixAt(n, m4.compose(v3.set(x, groundAt(x, z) + (kind === 'grass' ? 0.035 : 0.006), z), q.setFromEuler(e.set((h2 - 0.5) * 0.7, h * 900, (((h * 7e4) % 1) - 0.5) * 0.7)), s3.set(s, s, s)));
        litter.setColorAt(n, colour.setRGB(0.42 + 0.3 * h2, 0.4 + 0.3 * h2, 0.36 + 0.25 * h2));
        leafCard.attributes.pick.setX(n, Math.floor((h2 * 8) % 8));
        litter.count = n + 1;
      }
    }
    litter.instanceMatrix.needsUpdate = litter.instanceColor.needsUpdate = leafCard.attributes.pick.needsUpdate = true;
  }
  const update = ({ mode, eye, dt }) => {
    group.visible = mode === 'walk' && eye.y - groundAt(eye.x, eye.z) < 6;
    if (!group.visible) return;
    const reach = BLADE_REACH * Math.sqrt(quality.grass), close = CLOSE * Math.max(0.55, quality.grass), share_ = quality.grass < 1 ? 0.45 + 0.4 * quality.grass : 1;
    const jumped = plan.distanceTo(eye) > 12;
    if (span.value.x !== reach || plan.distanceTo(eye) > 1.5) { span.value.set(reach, share_, close); survey(eye); }
    // More at a time while there is bare ground at the walker's feet, or the frames are slow anyway
    if (job || queue.length) grow(jumped || queue[0]?.d < 9 ? 14 : Math.max(3, Math.min(10, dt * 150)));
    if (fallen.distanceTo(eye) > 1.5) scatter(eye);
    for (const p of patches.values()) if (p.mesh) {
      const { tile } = TURF[p.sort], dx = Math.max(0, p.i * tile - eye.x, eye.x - (p.i + 1) * tile), dz = Math.max(0, p.j * tile - eye.z, eye.z - (p.j + 1) * tile), d = Math.hypot(dx, dz);
      const keep = share_ * (p.sort ? 1 - 0.7 * THREE.MathUtils.smoothstep(d, THIN_FROM - 1.5, THIN_FROM + 1.5) : 1), n = p.ranks[Math.min(16, Math.ceil(keep * 16))];
      p.mesh.visible = n > 0 && d < (p.sort ? reach : close) + 1.5;
      p.mesh.geometry.instanceCount = n;
    }
  };
  return { group, update, setWeather: (w) => { litter.visible = w !== 'snow'; } };
}
