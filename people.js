import { castMore } from './cars.js';
import { quality } from './quality.js';
import * as THREE from './vendor/three.module.js';

// Rigged people made by build_people.py: bodies, clothes, hair and baked movement, drawn as instances.
// Every person carries their own clip, moment, colours and things (backpack, phone).

const inflate = async (url) => new Response((await fetch(url)).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
const here = (f) => new URL(f, import.meta.url);
function drop() { this.array = null; } // a copy on the graphics card is enough
export const crowdUniforms = { uNight: { value: 0 } };

let pending;
export function loadPeople() {
  return (pending ??= Promise.all([fetch(here('people.json')).then((r) => r.json()), inflate(here('people.bin.gz'))]).then(async ([head, bin]) => {
    const read = (Type, at, n, size, Out, k = 1) => { // undo the per-column differences
      const raw = new Type(bin, at, n * size), wide = size === 3 && Out === Int8Array ? 4 : size, out = new Out(n * wide);
      for (let c = 0; c < size; c++) for (let i = 0, v = new Type(1); i < n; i++) { v[0] += raw[c * n + i]; out[i * wide + c] = v[0] * k; }
      return out;
    };
    const rows = head.clips.length * (head.frames + 1), wide = head.bones * 3;
    const people = [];
    for (const p of head.people) { // one at a time, so that the page can draw in between
      await new Promise((r) => { setTimeout(r); });
      const lods = p.lods.map((l) => {
        const g = new THREE.BufferGeometry(), a = (name, array, size, normalized) => g.setAttribute(name, new THREE.BufferAttribute(array, size, normalized).onUpload(drop));
        a('position', read(Int16Array, l.pos, l.v, 3, Float32Array, head.scale), 3); a('normal', read(Int8Array, l.nrm, l.v, 3, Int8Array), 4, true); a('uv', read(Int16Array, l.uv, l.v, 2, Int16Array), 2, true);
        a('boneAt', read(Uint8Array, l.bone, l.v, 4, Uint8Array), 4, true); a('weight', read(Uint8Array, l.weight, l.v, 4, Uint8Array), 4, true);
        const kind = read(Uint8Array, l.kind, l.v, 2, Uint8Array), index = read(Uint16Array, l.idx, l.t * 3, 1, Uint16Array);
        const four = new Uint8Array(l.v * 4);
        for (let i = 0; i < l.v; i++) { four[i * 4] = kind[i * 2]; four[i * 4 + 1] = kind[i * 2 + 1]; }
        a('kindAt', four, 4, true);
        // What only cold or wet weather brings out (coat, hat, scarf, hood, umbrella, boots …) goes last, so that on
        // most days its triangles are not even looked at.
        const spare = (i) => { const k = kind[index[i] * 2 + 1]; return k > 2 && k < 16; }, first = [], last = [];
        for (let i = 0; i < index.length; i += 3) (spare(i) ? last : first).push(index[i], index[i + 1], index[i + 2]);
        g.setIndex(new THREE.BufferAttribute(Uint16Array.from([...first, ...last]), 1));
        g.userData.plain = first.length;
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.3); // nothing is left to work it out from
        return g;
      });
      // Bone transforms as three texels a bone, one row a frame; each clip ends with its first frame again,
      // so the sampler can blend neighbouring frames.
      const F = head.frames, n = head.clips.length * F, anim = read(Int16Array, p.anim, n, head.bones * 7, Float32Array), data = new Uint16Array(wide * rows * 4), half = THREE.DataUtils.toHalfFloat;
      for (let row = 0; row < rows; row++) {
        const clip = Math.floor(row / (F + 1)), f = clip * F + ((row % (F + 1)) % F);
        for (let b = 0; b < head.bones; b++) {
          let [x, y, z, w] = anim.subarray((f * head.bones + b) * 7), o = (f * head.bones + b) * 7;
          const L = Math.hypot(x, y, z, w); x /= L; y /= L; z /= L; w /= L;
          const m = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), anim[o + 4] / 8000, 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), anim[o + 5] / 8000, 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), anim[o + 6] / 8000];
          for (let i = 0; i < 12; i++) data[(row * wide + b * 3) * 4 + i] = half(m[i]);
        }
      }
      const bones = new THREE.DataTexture(data, wide, rows, THREE.RGBAFormat, THREE.HalfFloatType);
      bones.magFilter = bones.minFilter = THREE.LinearFilter;
      bones.needsUpdate = true;
      const map = new THREE.Texture(), small = quality.detail < 0.9, half_ = { resizeWidth: 512, resizeHeight: 512, resizeQuality: 'medium' };
      new THREE.ImageBitmapLoader().setOptions({ colorSpaceConversion: 'none', ...(small ? half_ : {}) }).load(here(`textures/actor_${p.id}.webp`).href, (image) => { map.image = image; map.needsUpdate = true; map.onUpdate = () => { image.close(); map.onUpdate = null; }; });
      map.colorSpace = THREE.SRGBColorSpace; map.flipY = false; map.anisotropy = small ? 1 : 4;
      people.push({ ...p, lods, bones, map });
    }
    return { ...head, clipIndex: Object.fromEntries(head.clips.map(([n], i) => [n, i])), people };
  }));
}

// Everything about each person on show, seven texels each: where they stand (four columns), act, dyeA and dyeB.
// One texture for the whole crowd means one upload a frame; a buffer for every mesh would mean over a hundred.
const ABREAST = 32, ROWS = 32;
export const FOLK = { size: 28, room: ABREAST * ROWS, array: new Float32Array(ABREAST * ROWS * 28) };
const folk = new THREE.DataTexture(FOLK.array, ABREAST * 7, ROWS, THREE.RGBAFormat, THREE.FloatType);
folk.needsUpdate = true;
export const sendFolk = () => { folk.needsUpdate = true; };

// act = clip row, moment 0..1, things worn and carried (bits, see build_people.py), skin tone;
// dyeA = top, legs, hair, bag; dyeB = shoes, coat, hat, and the style: pattern + 8 × coat + 32 × shape of the body.
const SKIN = `
  attribute vec4 boneAt, kindAt, weight;
  #define bone (boneAt * 255.0) // fractions of 255, which graphics cards read directly; plain integers they may not
  #define kind floor(kindAt.xy * 255.0 + 0.5)
  uniform highp sampler2D uBones, uFolk; uniform float uTall; uniform int uFirst;
  vec4 act, dyeA, dyeB; mat4 standing;
  #define instanceMatrix standing
  vec4 about(int k) { int i = uFirst + gl_InstanceID; return texelFetch(uFolk, ivec2((i % ${ABREAST}) * 7 + k, i / ${ABREAST}), 0); }
  void meet() { standing = mat4(about(0), about(1), about(2), about(3)); act = about(4); dyeA = about(5); dyeB = about(6); }
  mat4 skinning() {
    vec2 size = vec2(textureSize(uBones, 0)); float row = (act.x + act.y * CLIP_FRAMES + 0.5) / size.y; mat3x4 m = mat3x4(0.0);
    for (int i = 0; i < BONES_USED; i++) {
      float x = bone[i] * 3.0 + 0.5, w = BONES_USED == 1 ? 1.0 : weight[i];
      m += mat3x4(textureLod(uBones, vec2(x / size.x, row), 0.0), textureLod(uBones, vec2((x + 1.0) / size.x, row), 0.0), textureLod(uBones, vec2((x + 2.0) / size.x, row), 0.0)) * w;
    }
    return transpose(mat4(m[0], m[1], m[2], vec4(0.0, 0.0, 0.0, 1.0)));
  }
  bool has(float bit) { return mod(floor(act.z / exp2(bit - 1.0) + 0.001), 2.0) > 0.5; }
  bool absent() { return kind.y > 15.5 ? has(kind.y - 16.0) : kind.y > 0.5 && !has(kind.y); }
  // No two people alike: builds and heads differ a little from the shared model
  vec3 figure() {
    vec3 p = position; float seed = floor(dyeB.w / 32.0), a = mod(seed, 8.0) / 7.0, b = mod(floor(seed / 8.0), 8.0) / 7.0, c = mod(floor(seed / 64.0), 8.0) / 7.0;
    float head = smoothstep(uTall * 0.855, uTall * 0.885, p.y);
    if (kind.x < 2.5 || kind.x == 9.0) p += normal * (1.0 - head) * mix(-0.008, 0.026, a * a) * (kind.x < 0.5 ? 0.6 : 1.0) * smoothstep(0.05, 0.5, p.y);
    if (kind.x != 11.0 && kind.x != 6.0) p.xyz += head * vec3(p.x * mix(-0.05, 0.05, c), (p.y - uTall * 0.87) * mix(-0.05, 0.05, b), p.z * mix(-0.08, 0.08, a));
    if (kind.x == 5.0 && has(3.0)) p.xz += normalize(p.xz + vec2(0.0001)) * 0.03; // the bag goes over the coat
    return p;
  }`;

export function crowdMaterials(person, frames, far) {
  const share = { uBones: { value: person.bones }, uTall: { value: person.tall }, uFolk: { value: folk }, uFirst: { value: 0 } }, defines = { CLIP_FRAMES: frames.toFixed(1), BONES_USED: far ? 1 : 4, ...(far ? { FAR_OFF: 1 } : {}) };
  const mat = new THREE.MeshStandardMaterial({ map: person.map, roughness: 1, metalness: 0, alphaTest: 0.42, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide });
  mat.defines = { ...mat.defines, ...defines };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, share);
    s.vertexShader = `${SKIN}\nvarying vec3 vWear, vBind; varying float vKind; varying vec2 vStyle;
      vec3 dye(float v) { vec3 c = vec3(floor(v / 65536.0), mod(floor(v / 256.0), 256.0), mod(v, 256.0)) / 255.0; return c * c; }
      ${s.vertexShader}`
      .replace('#include <beginnormal_vertex>', 'meet(); mat4 skin = skinning(); vec3 objectNormal = mat3(skin) * normal;')
      .replace('#include <begin_vertex>', `vec3 transformed = absent() ? vec3(0.0) : (skin * vec4(figure(), 1.0)).xyz; vKind = kind.x; vBind = position; vStyle = vec2(mod(dyeB.w, 8.0), mod(floor(dyeB.w / 8.0), 4.0));
        vWear = kind.x < 0.5 ? vec3(act.w) : kind.x < 1.5 ? dye(dyeA.x) : kind.x < 2.5 ? dye(dyeA.y) : kind.x < 3.5 ? dye(dyeA.z) : kind.x < 4.5 ? dye(dyeB.x) : kind.x < 5.5 ? dye(dyeA.w) : kind.x < 6.5 ? vec3(0.02) : kind.x < 7.5 ? vec3(0.62)
          : kind.x < 8.5 ? (has(10.0) ? vec3(-0.012) : vec3(act.w)) : kind.x < 9.5 ? dye(dyeB.y) : kind.x < 10.5 ? dye(dyeB.z) : dye(dyeA.w);`);
    s.fragmentShader = `varying vec3 vWear, vBind; varying float vKind; varying vec2 vStyle; float umnRelief = 0.0;
      float grain(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec4 h = fract(sin(vec4(0.0, 1.0, 57.0, 58.0) + dot(i, vec3(1.0, 57.0, 113.0))) * 43758.5453), k = fract(sin(vec4(113.0, 114.0, 170.0, 171.0) + dot(i, vec3(1.0, 57.0, 113.0))) * 43758.5453); vec4 m = mix(h, k, f.z); vec2 n = mix(m.xz, m.yw, f.x); return mix(n.x, n.y, f.y); }
      ${s.fragmentShader}`
      .replace('#include <map_fragment>', `vec4 cloth = texture2D(map, vMapUv); int k = int(vKind + 0.5);
        float fine = 1.0 - smoothstep(4.0, 14.0, vViewPosition.z), print = floor(vStyle.x + 0.5);
        // Dyed things are stored grey, middle grey being the colour itself
        diffuseColor.rgb = (k == 1 || k == 2 || k == 3 || k == 5) ? vWear * cloth.g * 4.67 : k == 0 || k == 7 ? cloth.rgb * vWear : vWear;
        if (k == 8) diffuseColor.rgb = vWear.r < 0.0 ? vec3(0.02) : cloth.rgb * vWear;
        if (k == 4) { float lum = dot(cloth.rgb, vec3(0.3, 0.59, 0.11)), sat = max(cloth.r, max(cloth.g, cloth.b)) - min(cloth.r, min(cloth.g, cloth.b)); diffuseColor.rgb = mix(vec3(lum) * 0.9, vWear * (0.55 + lum * 1.6), smoothstep(0.03, 0.12, sat + 0.13 * (1.0 - smoothstep(0.1, 0.35, lum)))); }
        #ifndef FAR_OFF
        if (k == 1) {
          bool body = abs(vBind.z) < 0.19; vec3 light = vec3(0.62, 0.60, 0.55);
          if (print == 1.0) diffuseColor.rgb *= 0.72 + 0.56 * mix(0.5, grain(vBind * vec3(160.0, 420.0, 160.0)), fine);
          else if (print == 2.0) { float t = body ? vBind.y : abs(vBind.z) * 0.72 - vBind.y * 0.70; diffuseColor.rgb = mix(diffuseColor.rgb, light * cloth.g * 2.2, smoothstep(0.46, 0.5, abs(fract(t * 17.0) - 0.5) * 1.35)); }
          else if (print == 3.0) { vec2 g = body ? vec2(vBind.z, vBind.y) : vec2(vBind.x, abs(vBind.z) * 0.72 - vBind.y * 0.70); vec2 q = step(0.55, fract(g * 13.0)), l = step(0.93, fract(g * 13.0 + 0.3)); diffuseColor.rgb *= mix(1.35, 0.35, 0.5 * (q.x + q.y)); diffuseColor.rgb = mix(diffuseColor.rgb, light * 0.7, 0.4 * max(l.x, l.y)); }
          else if (print == 4.0 && vBind.x > 0.0) { // a block M across the chest
            vec2 m = vec2(abs(vBind.z), vBind.y - uChest) / 0.085; float ink = max(step(0.55, m.x) * step(m.x, 0.95), max(step(abs(m.x - 0.75), 0.36) * step(0.6, abs(m.y)), step(abs(m.y + 0.25 - m.x * 1.3), 0.34) * step(m.x, 0.6))) * step(abs(m.y), 0.85);
            diffuseColor.rgb = mix(diffuseColor.rgb, vWear.r > 0.35 ? vec3(0.17, 0.004, 0.014) : vec3(0.86, 0.47, 0.05), ink);
          } else if (print == 5.0 && !body) diffuseColor.rgb = mix(diffuseColor.rgb, light * cloth.g * 2.0, 0.85);
        } else if (k == 2) diffuseColor.rgb *= 0.80 + 0.40 * mix(0.5, grain(vBind * vec3(300.0, 60.0, 300.0)), fine);
        #endif
        umnRelief = (k == 1 || k == 2) ? cloth.g * 0.016 : 0.0;
        if (k == 9) { // quilted down, wool, or a rain shell
          float fold = grain(vBind * vec3(14.0, 7.0, 14.0)), zip = smoothstep(0.012, 0.007, abs(vBind.z)) * step(0.0, vBind.x);
          if (vStyle.y < 0.5) { float t = abs(fract((abs(vBind.z) < 0.2 ? vBind.y : abs(vBind.z) * 0.72 - vBind.y * 0.70) * 14.0) - 0.5) * 2.0; umnRelief = 0.012 * sqrt(1.0 - t * t * 0.98) + fold * 0.012; diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.88, 1.0, t); }
          else { umnRelief = fold * 0.022; if (vStyle.y < 1.5) diffuseColor.rgb *= 0.82 + 0.36 * mix(0.5, grain(vBind * 350.0), fine); }
          diffuseColor.rgb *= (1.0 - 0.6 * zip) * (0.85 + 0.3 * fold);
        } else if (k == 10) { float rib = 0.5 + 0.5 * sin(atan(vBind.z, vBind.x) * 60.0); umnRelief = rib * 0.004 * fine; diffuseColor.rgb *= 0.78 + 0.3 * mix(0.6, rib, fine); }
        diffuseColor.a = k == 3 ? cloth.a : 1.0;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = k == 0 || k == 8 ? 0.58 : k < 3 ? 0.95 : k == 3 ? 0.55 : k == 4 ? 0.7 : k == 5 ? 0.8 : k == 9 ? (vStyle.y > 1.5 ? 0.42 : vStyle.y < 0.5 ? 0.6 : 0.97) : k == 10 ? 0.98 : k == 11 ? 0.5 : 0.14;')
      .replace('#include <normal_fragment_maps>', `#ifndef FAR_OFF
        if (vViewPosition.z < 16.0) { // folds and seams
          vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition), r1 = cross(dy, normal), r2 = cross(normal, dx); float det = dot(dx, r1);
          normal = normalize(abs(det) * normal - sign(det) * (clamp(dFdx(umnRelief), -0.004, 0.004) * r1 + clamp(dFdy(umnRelief), -0.004, 0.004) * r2) * (1.0 - smoothstep(9.0, 16.0, vViewPosition.z)));
        }
        #endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        float edge = pow(1.0 - saturate(dot(normal, geometryViewDir)), 3.0);
        #if NUM_DIR_LIGHTS > 0
        if (k == 0 || k == 8) { // light seeps through skin: a soft, warm edge where the sun leaves it
          float nl = dot(normal, directionalLights[0].direction);
          reflectedLight.directDiffuse += directionalLights[0].color * diffuseColor.rgb * vec3(0.95, 0.34, 0.20) * (max(0.0, nl * 0.62 + 0.38) - max(0.0, nl)) * 0.12;
          reflectedLight.directSpecular *= 0.55; reflectedLight.indirectSpecular *= 0.6;
        }
        #endif
        if (k == 1 || k == 2 || k == 10) { reflectedLight.indirectDiffuse *= 1.0 + 0.5 * edge; reflectedLight.directSpecular *= 0.4; reflectedLight.indirectSpecular *= 0.35; } // lint catches the light`);
    s.uniforms.uChest = { value: person.tall * 0.745 };
    s.fragmentShader = `uniform float uChest;\n${s.fragmentShader}`;
  };
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: person.map, alphaTest: 0.42, side: THREE.DoubleSide });
  depth.defines = { ...depth.defines, ...defines };
  depth.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, share);
    s.vertexShader = `${SKIN}\n${s.vertexShader}`.replace('#include <begin_vertex>', 'meet(); vec3 transformed = absent() ? vec3(0.0) : (skinning() * vec4(figure(), 1.0)).xyz;');
  };
  return [mat, depth, share.uFirst];
}

const anywhere = new THREE.Sphere(new THREE.Vector3(), 1e5); // or three.js would go through every vertex to find out
/** A colour as one number, for the dye attributes. */
export const packed = (c) => (Math.round(Math.sqrt(c.r) * 255) * 256 + Math.round(Math.sqrt(c.g) * 255)) * 256 + Math.round(Math.sqrt(c.b) * 255);
/** Instanced mesh for one person model at one level of detail. After the people it shows may come some who only throw
 *  a shadow with it: because they are behind the camera, or are drawn finer than their shadow needs. */
export function crowdMesh(person, level, frames, room) {
  const [mat, depth, first] = crowdMaterials(person, frames, level > 1), mesh = new THREE.InstancedMesh(person.lods[level], mat, 1);
  mesh.first = first; // where in the texture its people begin
  Object.assign(mesh, { room, shown: [], hidden: [], count: 0, frustumCulled: false, boundingSphere: anywhere, castShadow: level === 1 || level === 2, receiveShadow: true, customDepthMaterial: depth });
  castMore(mesh);
  return mesh;
}
